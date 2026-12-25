import { randomUUID } from 'node:crypto'
import { check } from '../db.mjs'
import { clean, detail } from './timeline.mjs'

const decisions = { accept: '允许这一次', acceptForSession: '本次会话允许', decline: '拒绝', cancel: '取消' }
function action(id, label = decisions[id], safe = id === 'decline' || id === 'cancel') {
  return { id, label, safe }
}

function formFields(schema) {
  if (schema?.type !== 'object' || !schema.properties) return null
  const fields = []
  for (const [key, spec] of Object.entries(schema.properties)) {
    if (!spec || !['string','integer','number','boolean','array'].includes(spec.type) ||
      /^(?:__proto__|constructor|prototype)$/.test(key) || fields.length >= 30) return null
    const list = spec.type === 'array' ? spec.items : spec
    const options = (list?.oneOf || list?.anyOf)?.map(x => ({ label: x.const, description: x.title })) ||
      list?.enum?.map((name, i) => ({ label: name, description: list.enumNames?.[i] }))
    if (spec.type === 'array' && !options?.length) return null
    fields.push({ key, label: clean(spec.title || key), hint: clean(spec.description), type: spec.type,
      required: schema.required?.includes(key) || false, options, min: spec.minimum, max: spec.maximum,
      maxLength: spec.maxLength, secret: spec.format === 'password' })
  }
  return fields
}
function valuesFor(fields, values = {}) {
  const output = Object.create(null)
  for (const f of fields) {
    const v = Object.hasOwn(values, f.key) ? values[f.key] : undefined
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) {
      check(!f.required, '请先填写「' + f.label + '」。')
      continue
    }
    if (f.type === 'array') {
      check(Array.isArray(v) && v.every(k => f.options.some(o => o.label === k)), '请选择有效的选项。')
      output[f.key] = v
    } else if (f.type === 'boolean') {
      check(['true','false'].includes(v), '请选择是或否。')
      output[f.key] = v === 'true'
    } else if (['integer','number'].includes(f.type)) {
      const n = Number(v)
      check(Number.isFinite(n) && (f.type !== 'integer' || Number.isInteger(n)) &&
        !(n < f.min || n > f.max), '请输入有效的数值。')
      output[f.key] = n
    } else {
      check(typeof v === 'string' && v.length <= (f.maxLength || 32_000) &&
        (!f.options?.length || f.other || f.options.some(o => o.label === v)), '请核对填写内容。')
      output[f.key] = v
    }
  }
  return output
}

// Generate opaque action IDs for approvals. The renderer can choose an existing
// option, never rewrite a command, grant, policy, tool call or provider ID.
function describe(method, p, timeline) {
  const item = timeline.items.get(p.itemId || p.callId)
  const base = { reason: clean(p.reason), cwd: clean(p.cwd), actions: [action('decline'), action('accept')] }
  if (method === 'session/request_permission') {
    const t = p.toolCall || {}
    const options = new Map((p.options || []).map(o => [randomUUID(), o]))
    return { title: detail(t.title || '工具请求确认'), input: detail(t.rawInput || timeline.items.get(t.toolCallId)?.input),
      changes: timeline.items.get(t.toolCallId)?.changes || t.content?.filter(c => c.type === 'diff').map(c => ({
        path: clean(c.path), before: detail(c.oldText), after: detail(c.newText),
      })),
      actions: [action('cancel'), ...[...options].map(([id, o]) => action(id, ({
        allow_once: '允许这一次', allow_always: '始终允许', reject_once: '拒绝这一次', reject_always: '始终拒绝',
      })[o.kind] || clean(o.name), o.kind?.startsWith('reject')))],
      result: id => ({ outcome: options.has(id) ? { outcome: 'selected', optionId: options.get(id).optionId } : { outcome: 'cancelled' } }) }
  }
  if (method === 'item/tool/requestUserInput') {
    const fields = p.questions.map(q => ({
      key: q.id, label: clean(q.question), hint: clean(q.header), type: 'string', required: true,
      secret: !!q.isSecret, other: true, options: q.options?.map(o => ({ label: clean(o.label), description: clean(o.description) })),
    }))
    return { title: '需要你补充信息', fields, actions: [action('cancel','跳过'),action('accept','提交回答')],
      result: (id, values) => ({ answers: id !== 'accept' ? {} :
        Object.fromEntries(Object.entries(valuesFor(fields, values)).map(([k, v]) => [k, { answers: [v] }])) }) }
  }
  if (method === 'mcpServer/elicitation/request') {
    const url = p.mode === 'url' && /^https?:\/\//i.test(p.url) ? p.url : null
    const fields = formFields(p.requestedSchema)
    const supported = !!(url || fields)
    return { ...base, title: '来自 ' + clean(p.serverName) + ' 的请求', url, fields,
      reason: supported ? clean(p.message) : '该服务要求在其官方客户端中完成验证。',
      actions: [action('decline'), ...(supported ? [action('accept',url ? '已完成' : '确认提交')] : [])],
      result: (id, values) => ({ action: id, content: id === 'accept' && fields ? valuesFor(fields, values) : null, _meta: null }) }
  }
  if (method === 'item/permissions/requestApproval') {
    const permissions = Object.fromEntries(Object.entries(p.permissions || {}).filter(([,v]) => v != null))
    return { ...base, title: '申请额外权限', input: detail(permissions),
      actions: [action('decline'),action('accept','仅允许本轮'),action('acceptForSession')],
      result: id => ({ permissions: id.startsWith('accept') ? permissions : {}, scope: id === 'acceptForSession' ? 'session' : 'turn' }) }
  }
  const legacy = method === 'applyPatchApproval' || method === 'execCommandApproval'
  const file = method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval'
  if (!legacy && !file && method !== 'item/commandExecution/requestApproval') return null
  const options = new Map()
  const allowed = p.availableDecisions?.length ? p.availableDecisions : ['decline','accept']
  const actions = []
  for (const choice of allowed) {
    if (typeof choice === 'string' && Object.hasOwn(decisions, choice)) {
      if (choice === 'acceptForSession' && p.kind === 'humanCommand') continue
      options.set(choice, choice)
      actions.push(action(choice))
    } else if (p.kind !== 'humanCommand' && choice && typeof choice === 'object') {
      const policy = choice.acceptWithExecpolicyAmendment?.execpolicy_amendment
      const network = choice.applyNetworkPolicyAmendment?.network_policy_amendment
      if (!(policy || network)) continue
      const key = randomUUID()
      options.set(key, choice)
      actions.push(action(key, '保存规则 · ' + detail(policy || network, 1200)))
    }
  }
  if (!actions.some(o => o.safe)) actions.unshift(action('cancel'))
  const command = Array.isArray(p.command) ? p.command.map(x => JSON.stringify(x)).join(' ') : p.command || item?.input
  return { ...base, title: file ? '允许修改文件？' : p.networkApprovalContext ? '允许网络访问？' : '允许运行此操作？',
    input: [file ? detail(p.fileChanges) : detail(command), detail(p.grantRoot), detail(p.networkApprovalContext), detail(p.additionalPermissions)].filter(Boolean).join('\n'),
    changes: item?.changes, actions: actions.sort((a,b) => Number(b.safe) - Number(a.safe)),
    result: id => ({ decision: legacy ? (id === 'accept' ? 'approved' : 'abort') : options.get(id) || 'cancel' }) }
}

export function pendingQuestions(timeline, changed) {
  const pending = new Map()
  function settle(id, actionId, values) {
    const entry = pending.get(id)
    check(entry && entry.view.expires > Date.now(), '这次确认已处理或过期。', 409)
    const choice = entry.view.actions.find(x => x.id === actionId)
    check(choice, '请选择当前请求中的操作。')
    const result = entry.result(actionId, values)
    entry.finish(result)
    // Record the outcome, never the answers or private approval details.
    timeline.add({ type: 'decision', title: choice.label, state: choice.safe ? 'declined' : 'done' })
  }
  function ask(method, params, rpcId) {
    const spec = describe(method, params, timeline)
    if (!spec) return
    const { result, ...preview } = spec
    const id = randomUUID()
    const ms = Math.min(30 * 60_000, params.autoResolutionMs > 0 ? params.autoResolutionMs : Infinity)
    return new Promise(resolve => {
      const finish = value => {
        clearTimeout(timer)
        pending.delete(id)
        resolve(value)
        changed()
      }
      const timer = setTimeout(() => {
        finish(result('cancel'))
        timeline.add({ type: 'decision', title: '确认已超时，未授权', state: 'declined' })
      }, ms)
      pending.set(id, { view: { id, ...preview, expires: Date.now() + ms }, finish, result, rpcId })
      changed()
    })
  }
  function clear(rpcId) {
    for (const entry of pending.values())
      if (rpcId == null || rpcId === entry.rpcId) entry.finish(undefined)
  }
  return { ask, settle, clear, list: () => [...pending.values()].map(p => p.view) }
}
