import { stripVTControlCharacters } from 'node:util'
import { randomUUID } from 'node:crypto'
import { containsCredential } from '../attachment-privacy.mjs'

// Never mirror an RPC envelope. In particular, omit private reasoning, tool
// metadata, login links, binary blobs and the engine's copy of the user prompt.
export const clean = (value, max = 8000) => {
  if (typeof value !== 'string') return ''
  const text = stripVTControlCharacters(value).replaceAll('\0', '').toWellFormed()
  return text.length <= max ? text : text.slice(0, max).toWellFormed() + '\n…（内容过长，已截取）'
}
export function detail(value, max = 32_000) {
  const text = clean(typeof value === 'string' ? value : JSON.stringify(value, null, 2), max)
  return containsCredential(text) || /[?&](?:access_token|token|auth|key|signature)=/i.test(text)
    ? '内容可能包含隐私信息，已隐藏。' : text
}
export const stateOf = (status) =>
  ({ failed: 'failed', declined: 'declined', rejected: 'declined', cancelled: 'cancelled', interrupted: 'cancelled',
    inProgress: 'running', pending: 'running', in_progress: 'running', running: 'running' })[status] || 'done'

function changes(values) {
  return (values || []).slice(0, 100).map(({ path, diff, kind }) => ({
    path: clean(path, 2000), diff: detail(diff, 96_000), kind: kind?.type || 'update',
    ...(kind?.move_path ? { to: clean(kind.move_path, 2000) } : {}),
  }))
}

export function timeline(onChange = () => {}) {
  const content = { items: [] }
  const assets = new Map()
  const items = new Map()
  let acpText = null
  let truncated = false
  function upsert(id, patch) {
    let entry = items.get(id)
    if (!entry) {
      if (content.items.length >= 400 && !['message','plan','steer'].includes(patch.type)) {
        content.omitted = true
        return
      }
      entry = { id: clean(String(id), 250) }
      items.set(id, entry)
      content.items.push(entry)
    }
    for (const [key, value] of Object.entries(patch)) if (value != null) entry[key] = value
    onChange()
    return entry
  }
  const add = (patch) => upsert(randomUUID(), patch)
  function append(id, type, key, text, max = 512_000) {
    if (!text) return
    const prev = items.get(id)
    const current = prev?.[key] || ''
    if (current.length > max) return
    upsert(id, { type: prev?.type || type, [key]: clean(current + text, max) })
  }
  function image(id, data, alt) {
    if (!data || assets.has(id) || assets.size >= 8 || data.length > 22_000_000) return assets.get(id)?.id
    const bytes = Buffer.from(data.replace(/^data:image\/[a-z]+;base64,/i, ''), 'base64')
    const mime = bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' ? 'image/png' :
      bytes.toString('hex', 0, 3) === 'ffd8ff' ? 'image/jpeg' :
      bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null
    if (!mime) return
    const asset = { id: randomUUID(), mime, bytes }
    assets.set(id, asset)
    upsert(id, { type: 'image', asset: asset.id, title: clean(alt || '生成的图片', 256) })
    return asset.id
  }
  function codexItem(item, finished = true) {
    if (!item?.id) return
    const id = item.id
    const state = finished ? stateOf(item.status) : 'running'
    const base = { state, duration: item.durationMs }
    const old = items.get(id)
    switch (item.type) {
      case 'agentMessage': {
        const blocked = item.moderation?.moderated || ['hide','block'].includes(item.moderation?.display?.mode)
        return upsert(id, { type: 'message', phase: item.phase, ...base,
          text: blocked ? '引擎隐藏了这条回复。' : clean(item.text || old?.text, 512_000),
          questions: blocked ? [] : item.questions?.slice(0, 12).map(q => ({
            title: clean(q.title), options: q.options?.map(label => clean(label, 1000)),
          })),
        })
      }
      case 'plan': return upsert(id, { type: 'plan', text: clean(item.text || old?.text, 128_000), ...base })
      case 'reasoning':
        // Only the public summary may be displayed. Do not collect content or textDelta.
        if (item.summary?.length || old?.text)
          return upsert(id, { type: 'summary', text: clean(item.summary?.join('\n\n') || old.text, 16_000), ...base })
        return
      case 'commandExecution': {
        const action = item.commandActions?.[0]
        const title = action?.type === 'read' ? '读取 ' + (action.name || action.path) :
          action?.type === 'search' ? '搜索 ' + (action.query || '文件内容') :
          action?.type === 'listFiles' ? '查看目录 ' + (action.path || '') : '执行命令'
        return upsert(id, { type: 'command', title: detail(title, 384), ...base,
          input: detail(item.command || old?.input), cwd: clean(item.cwd, 2000), code: item.exitCode,
          output: detail(item.aggregatedOutput || old?.output) })
      }
      case 'fileChange': {
        const paths = item.changes?.slice(0, 2).map(change => clean(change.path, 180)).filter(Boolean)
        const title = paths?.length ? '编辑文件 · ' + paths.join('、') : '编辑文件'
        return upsert(id, { type: 'file', title, ...base,
          changes: item.changes?.length ? changes(item.changes) : old?.changes })
      }
      case 'mcpToolCall':
      case 'dynamicToolCall': {
        const output = item.result?.content || item.contentItems
        if (Array.isArray(output)) {
          output.forEach((entry, i) => {
            if (entry?.type === 'image') image(id + ':' + i, entry.data, item.tool)
          })
        }
        const body = Array.isArray(output) ? output.map(x => x?.text || '').filter(Boolean).join('\n') : ''
        return upsert(id, { type: 'tool', ...base, title: clean([item.server || item.namespace, item.tool].filter(Boolean).join(' · '), 250),
          input: detail(item.arguments), output: detail(item.error?.message || body || item.result?.structuredContent || old?.output) })
      }
      case 'webSearch': return upsert(id, { type: 'web', ...base, title: '搜索网页',
        input: clean(item.query || item.action?.query || item.action?.url), links: item.results?.filter(x => typeof x?.url === 'string').slice(0, 30).map(x => ({ url: clean(x.url, 2000), title: clean(x.title, 256) })) })
      case 'imageView': return upsert(id, { type: 'tool', title: '查看图片', input: clean(item.path), ...base })
      case 'imageGeneration': {
        const asset = item.result && image(id, item.result, item.revisedPrompt)
        return upsert(id, { type: 'image', title: '生成图片', ...base, asset: asset || undefined, path: clean(item.savedPath) })
      }
      case 'subAgentActivity': return upsert(id, { type: 'agent', title: '子助手 · ' + clean(item.agentPath), ...base })
      case 'collabAgentToolCall': return upsert(id, { type: 'agent', title: '子助手 · ' + clean(item.tool), ...base,
        input: detail(item.prompt), output: detail(Object.values(item.agentsStates || {}).map(x => x.message || x.status).join('\n')) })
      case 'contextCompaction': return upsert(id, { type: 'info', title: '压缩上下文', ...base })
      case 'sleep': return upsert(id, { type: 'info', title: '等待 ' + Math.ceil(item.durationMs / 1000) + ' 秒', ...base })
      case 'enteredReviewMode': return upsert(id, { type: 'info', title: '开始审查', ...base, input: clean(item.review) })
      case 'exitedReviewMode': return upsert(id, { type: 'message', phase: 'final_answer', text: clean(item.review, 256_000), ...base })
      case 'functionCallOutput': {
        const output = typeof item.output === 'string' ? item.output : item.output?.map(x => x.text).join('\n')
        return upsert(id, { type: 'tool', ...base, title: clean(item.name, 250), output: detail(output) })
      }
    }
  }
  function codex(method, p) {
    const id = p.itemId
    switch (method) {
      case 'item/started':
      case 'item/completed': return codexItem(p.item, method === 'item/completed')
      case 'item/agentMessage/delta': return append(id, 'message', 'text', p.delta)
      case 'item/plan/delta': return append(id, 'plan', 'text', p.delta, 128_000)
      case 'item/reasoning/summaryPartAdded':
        if (items.get(id)?.text) append(id, 'summary', 'text', '\n\n')
        return
      case 'item/reasoning/summaryTextDelta': return append(id, 'summary', 'text', p.delta, 16_000)
      case 'item/mcpToolCall/progress': return upsert(id, { type: 'tool', output: detail(p.message) })
      case 'item/fileChange/patchUpdated': {
        const paths = p.changes?.slice(0, 2).map(change => clean(change.path, 180)).filter(Boolean)
        return upsert(id, { type: 'file', title: paths?.length ? '编辑文件 · ' + paths.join('、') : '编辑文件', changes: changes(p.changes) })
      }
      case 'item/commandExecution/outputDelta':
      case 'item/fileChange/outputDelta': {
        const output = items.get(id)?.output || ''
        if (output.length < 32_000)
          upsert(id, { type: items.get(id)?.type || 'command', output: detail(output + (p.delta || '')) })
        return
      }
      case 'thread/tokenUsage/updated': content.usage = p.tokenUsage; break
      case 'turn/plan/updated':
        content.plan = (p.plan || []).slice(0, 150).map(x => ({ step: clean(x.step, 2000), status: x.status }))
        content.explanation = clean(p.explanation)
        break
      case 'turn/diff/updated': content.diff = detail(p.diff, 512_000); break
      case 'thread/goal/updated': content.goal = p.goal; break
      case 'thread/goal/cleared': content.goal = null; break
      case 'model/rerouted': return add({ type: 'info', title: '已切换至 ' + clean(p.toModel, 128) })
      case 'warning':
      case 'guardianWarning': return add({ type: 'notice', title: detail(p.message, 1000) || '引擎发出了提醒' })
      case 'error': if (p.willRetry) return upsert('retry', { type: 'info', title: '连接暂时中断，引擎正在重试…' }); return
      case 'hook/started':
      case 'hook/completed':
        if (p.run?.id) return upsert('hook-' + p.run.id, { type: 'tool', title: '运行钩子 · ' + clean(p.run.eventName), state: method.endsWith('started') ? 'running' : stateOf(p.run.status) })
        return
      default: return
    }
    onChange()
  }
  function acp(u) {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        if (u.content?.type === 'image') { acpText = null; image(randomUUID(), u.content.data); return }
        if (u.content?.type !== 'text') return
        acpText ||= randomUUID()
        return append(acpText, 'message', 'text', u.content.text)
      }
      case 'tool_call':
      case 'tool_call_update': {
        acpText = null
        const id = u.toolCallId
        const prev = items.get(id)
        const diffs = u.content?.filter(e => e.type === 'diff') || []
        const texts = u.content?.map(e => e.content?.text).filter(Boolean)
        const type = diffs.length ? 'file' : u.kind === 'execute' ? 'command' : prev?.type || 'tool'
        return upsert(id, {
          type, title: detail(u.title || prev?.title || '调用工具', 320),
          input: u.rawInput != null ? detail(u.rawInput) : undefined,
          output: texts?.length ? detail(texts.join('\n')) : u.rawOutput != null ? detail(u.rawOutput) : undefined,
          changes: diffs.length ? diffs.slice(0, 100).map(d => ({
            path: clean(d.path, 2000), before: detail(d.oldText), after: detail(d.newText), kind: d.oldText == null ? 'add' : 'update',
          })) : undefined,
          state: u.status ? stateOf(u.status) : prev?.state || 'running',
        })
      }
      case 'plan':
        content.plan = (u.entries || []).map(x => ({ step: clean(x.content, 2000), status: x.status === 'in_progress' ? 'inProgress' : x.status }))
        break
      case 'usage_update': content.usage = { last: { totalTokens: u.used }, modelContextWindow: u.size }; break
      case 'available_commands_update':
        content.commands = (u.availableCommands || []).slice(0, 200).map(c => ({ name: clean(c.name, 80), description: clean(c.description, 240) }))
        break
      default: return
    }
    onChange()
  }
  // Drop oversized tool bodies before dropping any user-visible answers.
  function limit() {
    let bytes = 0
    for (const x of content.items) {
      if (['message','plan','steer'].includes(x.type)) continue
      bytes += JSON.stringify(x).length
      if (bytes > 1_000_000) {
        delete x.changes
        delete x.output
        delete x.input
        truncated = true
      }
    }
    if (truncated) content.omitted = true
    return content
  }
  function finish(interrupted = false) {
    for (const item of content.items) {
      if (item.state === 'running') item.state = interrupted ? 'cancelled' : 'done'
    }
    const messages = content.items.filter(x => x.type === 'message' && x.text)
    const final = messages.filter(x => x.phase === 'final_answer')
    const plan = content.items.findLast(x => x.type === 'plan')?.text
    const answer = (final.length ? final : messages.filter(x => x.phase !== 'commentary')).map(x => x.text).join('\n\n')
    return answer || plan || messages.at(-1)?.text || ''
  }
  return { content, items, assets, codex, codexItem, acp, add, upsert, limit, finish }
}
