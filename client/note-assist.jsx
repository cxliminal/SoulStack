import { rawOffset } from './note-workbench.mjs'
import React, { useState, useEffect, useMemo } from 'react'
import { ArrowUpRight, LockKeyhole, Send, ShieldAlert } from 'lucide-react'
import { api, useStack } from './common'
import { selectionName } from './model-button'
import { NoteDialog } from './notes-library'
import { assetURL } from './note-writing-data.mjs'
import { folderOf, titleOf, resolveLink } from '../shared/note-catalog.mjs'
import './note-assist.css'

const request = (name, body) => api('notes/assist/' + name, body)
const categories = { note: '笔记', project: '项目', task: '待办', segment: '会议片段', asset: '笔记附件' }
const prompts = {
  总结重点: '请总结重点，并列出还待确认的问题。',
  提取行动项: '按行列出行动项、负责人和日期。标出已有待办，缺失信息留待确认。',
  润色: '保留原意，润色文字。按原段落顺序输出，段落间空一行，直接给出修订稿。',
  精简: '压缩冗余表达，保留关键事实。每段对应原段落，段落间空一行，直接给出修订稿。',
  改结构: '按结论、理由、例证和下一步重组正文，直接返回 Markdown。',
  补标题: '保留原文并添加准确简明的 Markdown 分级标题。',
  整理为表格: '将资料梳理成 Markdown 表格，未提供的信息写待核实。',
  项目周报: '按本周产出、进度差异、阻塞和下周计划写周报，逐条注明证据和存在冲突的说法。',
  会议复盘: '列出议题、不同意见、已定结论和行动项，附对应发言时间或来源。',
  提示词对比: '逐项对比提示词的目标、输入、约束与输出，列出可验证的差异，给出改进建议。',
}
const customKey = 'soulstack.notes.assist.prompts'
const splitParagraphs = (s) => s.split(/\r?\n[ \t]*\r?\n+/)
const thread = (answer) => '#chat/' + answer.threadId + '/' + answer.id
const href = (s) =>
  s.kind === 'asset' ? assetURL(s, true) : s.route ? '#' + s.route : '#notes/' + s.id + '/L' + s.line
const stale = '原文或授权有变化，请核对后重新提问。'
function Sources({ note, extras, setExtras, index, close }) {
  const [kind, type] = useState('note')
  const [query, search] = useState('')
  const [scope, filter] = useState('')
  const [linked, link] = useState([])
  const [page, paginate] = useState(0)
  const [records, set] = useState(null)
  const [error, fail] = useState('')
  const [chosen, choose] = useState(extras)
  const { live } = useStack()
  const local = kind === 'note' || kind === 'asset'
  const base = useMemo(
    () =>
      [...index.byId.values()].filter(
        (p) =>
          p.id !== note.id &&
          !p.deletedAt &&
          (p.asset
            ? /\.(txt|csv|docx|pdf|pptx|xlsx)$/i.test(p.path) && p.size <= 16777216
            : p.agentAllowed && !p.sensitive),
      ),
    [index, note.id],
  )
  const folders = useMemo(
    () =>
      [
        ...new Set(
          base.flatMap((p) => {
            const names = []
            for (let f = folderOf(p.path); f; f = folderOf(f)) names.push(f)
            return names
          }),
        ),
      ].sort(),
    [base],
  )
  useEffect(() => {
    if (!scope.startsWith('project/')) return
    let current = true
    request('choices', { epoch: note.epoch, id: note.id, type: 'linked' })
      .then((r) => {
        if (current) link(r.items)
      })
      .catch((e) => {
        if (current) fail(e.message)
      })
    return () => {
      current = false
    }
  }, [scope, note.id, note.epoch])
  useEffect(() => {
    let current = true
    set(null)
    fail('')
    const timer = setTimeout(
      async () => {
        try {
          const pageSize = 40
          let records
          if (local) {
            let permitted = scope.startsWith('project/')
              ? new Set(linked.filter((p) => p.route === scope).map((p) => p.id))
              : null
            if (scope === 'linked') {
              const target = (p, link) => resolveLink(index, p.path, link.target, link.syntax)?.id
              permitted = new Set((note.links || []).map((l) => target(note, l)))
              for (const p of base) if (p.links?.some((l) => target(p, l) === note.id)) permitted.add(p.id)
            }
            if (scope === 'recent')
              permitted = new Set(
                base.filter((p) => Date.now() - Date.parse(p.updatedAt) < 7 * 86400000).map((p) => p.id),
              )
            let found = null
            if (query.trim() && kind === 'note') {
              const result = await request('choices', {
                epoch: note.epoch,
                id: note.id,
                type: 'matches',
                query: query.trim(),
              })
              found = new Set(result.items)
            }
            const visible = base.filter(
              (p) =>
                !!p.asset === (kind === 'asset') &&
                (!scope || (permitted ? permitted.has(p.id) : p.path.startsWith(scope.slice(2) + '/'))) &&
                (!query.trim() ||
                  found?.has(p.id) ||
                  [p.path, ...(p.aliases || [])]
                    .join(' ')
                    .toLowerCase()
                    .includes(query.trim().toLowerCase())),
            )
            records = {
              items: visible
                .slice(page * pageSize, (page + 1) * pageSize)
                .map(({ path, id, version = 1 }) => ({ path, id, version, kind })),
              more: visible.length > (page + 1) * pageSize,
            }
          } else
            records = await request('choices', {
              epoch: note.epoch,
              id: note.id,
              type: kind,
              query,
              skip: page * pageSize,
            })
          if (current) set(records)
        } catch (e) {
          if (current) fail(e.message)
        }
      },
      query ? 200 : 0,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [note.id, note.epoch, base, local, kind, query, scope, linked, page])
  const drop = (id) => choose((items) => items.filter((n) => n.id !== id))
  return (
    <NoteDialog title="选择本次提问的来源" close={close}>
      <div className="nt-form na-dialog">
        <p>已包含当前笔记。仅发送勾选的资料，不读取工作目录或其他对话的附件。每次最多 12 项，含 3 个附件。</p>
        <div className="na-buttons">
          {Object.entries(categories).map(([value, label]) => (
            <button
              key={value}
              className={kind === value ? 'nt-primary' : 'nt-secondary'}
              onClick={() => {
                type(value)
                search('')
                filter('')
                paginate(0)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          data-initial
          aria-label="查找来源"
          value={query}
          maxLength={160}
          placeholder={kind === 'note' ? '查找标题、别名、正文或 #标签' : '查找' + categories[kind]}
          onChange={(e) => {
            search(e.target.value)
            paginate(0)
          }}
        />
        {local && (
          <select
            aria-label="来源范围"
            value={scope}
            onChange={(e) => {
              filter(e.target.value)
              paginate(0)
            }}
          >
            <option value="">全部可用{categories[kind]}</option>
            {kind === 'note' && (
              <>
                <option value="linked">本文引用或被引用的笔记</option>
                <option value="recent">近 7 天有编辑</option>
              </>
            )}
            {folders.map((f) => (
              <option key={f} value={'f/' + f}>
                文件夹 · {f}
              </option>
            ))}
            {kind === 'note' &&
              live
                .filter((p) => p.kind === 'project')
                .map((p) => (
                  <option key={p.id} value={'project/' + p.id}>
                    关联项目 · {p.title}
                  </option>
                ))}
          </select>
        )}
        {kind === 'asset' && <p>支持 16 MB 以内的 PDF、Office、TXT 和 CSV。勾选即允许本次提取并发送正文。</p>}
        {error && <p role="alert">{error}</p>}
        <div className="na-list">
          {records?.items.map((item) => {
            const selected = chosen.some((n) => n.id === item.id)
            return (
              <label key={item.id}>
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={
                    !selected &&
                    (chosen.length >= 11 ||
                      (item.kind === 'asset' && chosen.filter((n) => n.kind === 'asset').length >= 3))
                  }
                  onChange={() => (selected ? drop(item.id) : choose([...chosen, item]))}
                />
                {item.path}
              </label>
            )
          })}
          {!error && !records?.items.length && (
            <p>{records ? '没有可用来源。私密笔记不会显示在这里。' : '查找中…'}</p>
          )}
        </div>
        <div className="na-buttons">
          {page > 0 && (
            <button className="nt-secondary" onClick={() => paginate(page - 1)}>
              上一页
            </button>
          )}
          {records?.more && (
            <button className="nt-secondary" onClick={() => paginate(page + 1)}>
              下一页
            </button>
          )}
        </div>
        <div className="na-buttons">
          {chosen.map((n) => (
            <button className="nt-secondary" key={n.id} onClick={() => drop(n.id)}>
              {titleOf(n.path)} ×
            </button>
          ))}
        </div>
        <button
          className="nt-primary"
          onClick={() => {
            setExtras(chosen)
            close()
          }}
        >
          确认 {chosen.length + 1} 项来源
        </button>
      </div>
    </NoteDialog>
  )
}

function Review({ answer, note, parsed, getCursor, mode, setMode, run, apply, close, busy, error, canEdit }) {
  const { original, range, summary, noteSources: sources, id: turnId } = answer
  const [edits, update] = useState(() => splitParagraphs(summary.trim()).map((text) => ({ text, on: true })))
  const [target, setTarget] = useState(parsed.headings[0]?.line || 0)
  const [path, setPath] = useState(
    '草稿/' + titleOf(note.path).slice(0, 110).toWellFormed() + ' · ' + new Date().toISOString().slice(0, 10),
  )
  const [destinations, setDestinations] = useState([])
  const [kind, type] = useState('task')
  const [targetId, point] = useState('')
  const [title, name] = useState(summary.split('\n')[0].slice(0, 500))
  const [dueDate, schedule] = useState('')
  const selected = edits.filter((e) => e.on)
  const body = selected.map((e) => e.text).join('\n\n')
  const before = range && original.slice(rawOffset(original, range.from), rawOffset(original, range.to))
  const previous = before ? splitParagraphs(before) : []
  const paired = mode === 'replace' && previous.length === edits.length
  const destination = sources.filter((s) => s.kind === 'note' && s.id !== note.id)
  const proposal = mode === 'propose'
  const other = mode === 'multi'
  const copy = mode === 'copy'
  const modify = (i, patch) => update(edits.map((e, j) => (i === j ? { ...e, ...patch } : e)))
  const submit = () =>
    run(async () => {
      if (proposal) {
        await request('propose', {
          turnId,
          kind,
          targetId: targetId || undefined,
          title,
          dueDate: (kind !== 'memory' && dueDate) || undefined,
        })
        return '提案已送审，请打开对话确认。'
      }
      if (copy) {
        const { note: created } = await request('copy', {
          turnId,
          id: crypto.randomUUID(),
          path,
          markdown: body + '\n\n[打开对话](' + thread(answer) + ')',
        })
        return <a href={'#notes/' + created.id}>打开私密草稿 · {created.path}</a>
      }
      const append = (id, doc) => ({
        id,
        from: doc.length,
        to: doc.length,
        text: (doc ? '\n\n' : '') + body + '\n\n[打开对话](' + thread(answer) + ')\n',
      })
      if (other) {
        const patches = []
        for (const id of destinations) {
          const page = await api('notes/' + id)
          if (page.version !== sources.find((n) => n.id === id)?.version) throw new Error(stale)
          patches.push(append(id, page.markdown))
        }
        return apply(patches)
      }
      let edit = append(note.id, original)
      if (mode === 'replace') {
        const replacement = paired ? edits.map((e, i) => (e.on ? e.text : previous[i])).join('\n\n') : body
        edit = {
          id: note.id,
          from: rawOffset(original, range.from),
          to: rawOffset(original, range.to),
          text: replacement,
        }
      }
      if (mode === 'cursor') {
        const at = rawOffset(original, getCursor?.())
        edit = { id: note.id, from: at, to: at, text: body }
      }
      if (mode === 'heading') {
        const current = parsed.headings.find((h) => h.line === target)
        if (!current) throw new Error(stale)
        const next = parsed.headings.find((h) => h.line > target && h.level <= current.level)
        const pos = next
          ? original
              .split('\n')
              .slice(0, next.line - 1)
              .join('\n').length + 1
          : original.length
        edit = { id: note.id, from: pos, to: pos, text: '\n' + body + '\n\n' }
      }
      return apply([edit])
    })
  return (
    <NoteDialog title="审阅建议" close={close}>
      <div className="nt-form na-dialog">
        <select aria-label="采纳方式" value={mode} onChange={(e) => setMode(e.target.value)}>
          {range && <option value="replace">替换当时的选区</option>}
          <option value="append">追加到本文末尾</option>
          <option value="cursor">插入当前光标处</option>
          {!!parsed.headings.length && <option value="heading">追加到指定章节</option>}
          <option value="copy">另存私密草稿</option>
          {!!destination.length && <option value="multi">追加到其他来源笔记</option>}
          <option value="propose">提交审批</option>
        </select>
        {mode === 'heading' && (
          <select aria-label="目标章节" value={target} onChange={(e) => setTarget(+e.target.value)}>
            {parsed.headings.map((h) => (
              <option key={h.line} value={h.line}>
                {h.title}
              </option>
            ))}
          </select>
        )}
        {copy && <input aria-label="草稿路径" value={path} onChange={(e) => setPath(e.target.value)} />}
        {other && (
          <div className="na-list">
            {destination.map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={destinations.includes(s.id)}
                  onChange={(e) =>
                    setDestinations(
                      e.target.checked ? [...destinations, s.id] : destinations.filter((i) => i !== s.id),
                    )
                  }
                />
                {s.path} v{s.version} · 追加下方选中内容
              </label>
            ))}
          </div>
        )}
        {proposal ? (
          <>
            <p>选择一项，再编辑提案。原有待办可直接从来源打开。审批通过后才会执行。</p>
            <select aria-label="选取建议" value="" onChange={(e) => name(e.target.value.slice(0, 500))}>
              <option value="" disabled>
                从回答中选一行
              </option>
              {summary
                .split('\n')
                .filter(Boolean)
                .map((line, i) => (
                  <option key={i} value={line}>
                    {line}
                  </option>
                ))}
            </select>
            <select
              aria-label="提案类型"
              value={targetId || kind}
              onChange={(e) => {
                const target = sources.find((s) => s.id === e.target.value)
                type(target?.kind || e.target.value)
                point(target?.id || '')
              }}
            >
              {sources
                .filter((s) => ['project', 'task'].includes(s.kind))
                .map((s) => (
                  <option value={s.id} key={s.id}>
                    追加到{categories[s.kind]}说明 · {s.path}
                  </option>
                ))}
              <option value="task">新增待办</option>
              <option value="project">新建项目</option>
              <option value="memory">长期记忆</option>
            </select>
            <textarea
              aria-label="提案内容"
              rows={3}
              value={title}
              maxLength={500}
              onChange={(e) => name(e.target.value)}
            />
            {kind !== 'memory' && (
              <label>
                截止日期（选填）
                <input type="date" value={dueDate} onChange={(e) => schedule(e.target.value)} />
              </label>
            )}
          </>
        ) : (
          <>
            {mode === 'replace' && !paired && (
              <>
                <p>段落数量有变化，确认后将替换完整选区。需要保留原文可另存草稿。</p>
                <pre>{before}</pre>
              </>
            )}
            {paired && <p>逐段核对，取消勾选会保留该段原文。</p>}
            {edits.map((e, i) => (
              <div key={i}>
                <label>
                  <input
                    type="checkbox"
                    checked={e.on}
                    onChange={(event) => modify(i, { on: event.target.checked })}
                  />{' '}
                  采纳第 {i + 1} 段
                </label>
                {paired && <pre>{previous[i]}</pre>}
                <textarea
                  aria-label={'建议 ' + (i + 1)}
                  rows={Math.min(10, 2 + e.text.split('\n').length)}
                  disabled={!e.on}
                  value={e.text}
                  onChange={(event) => modify(i, { text: event.target.value })}
                />
              </div>
            ))}
            {!copy && <p>将写入已允许 Agent 查阅的笔记。可切换到「另存私密草稿」。</p>}
          </>
        )}
        {!canEdit && <p role="alert">{stale}</p>}
        {error && <p role="alert">{error}</p>}
        <button
          className="nt-primary"
          disabled={
            busy ||
            !canEdit ||
            (proposal
              ? !title.trim()
              : !body.trim() || (other && !destinations.length) || (copy && !path.trim()))
          }
          onClick={submit}
        >
          {proposal ? '提交审批' : copy ? '保存私密草稿' : '确认采纳'}
        </button>
      </div>
    </NoteDialog>
  )
}

export function NoteAgent({
  session,
  note,
  enabled,
  action,
  range,
  clearRange,
  text,
  parsed,
  index,
  getCursor,
}) {
  const { refresh, data } = useStack()
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, say] = useState(null)
  const [extras, setExtras] = useState([])
  const [offsets, seek] = useState({})
  const [section, setSection] = useState(null)
  const [modal, show] = useState('')
  const [preview, setPreview] = useState(null)
  const [mode, setMode] = useState('append')
  const [undo, remember] = useState([])
  const [custom, save] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(customKey) || '[]').filter((s) => typeof s === 'string')
    } catch {
      return []
    }
  })
  const provider = selectionName(data.defaults)
  const changed = range ? text !== range.source : section && section.source !== text
  const canEdit = answer && answer.version === note.version && answer.original === text
  useEffect(() => {
    seek({})
    setSection(null)
  }, [range])
  const close = () => {
    if (!busy) show('')
  }
  function store(list) {
    try {
      localStorage.setItem(customKey, JSON.stringify(list))
      save(list)
    } catch {
      setError('无法保存本机指令。')
    }
  }
  async function run(fn) {
    if (busy) return
    setBusy(true)
    setError('')
    say(null)
    try {
      const result = await fn()
      say(result || null)
      show('')
      await refresh(true)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  async function query(showOnly = false, next = offsets) {
    if (busy || (!showOnly && !question.trim())) return
    setBusy(true)
    setError('')
    say(null)
    try {
      const current = await session.flush()
      if (
        !current.agentAllowed ||
        current.sensitive ||
        current.deletedAt ||
        current.markdown !== text ||
        changed
      )
        throw new Error(stale)
      const primary = {
        id: current.id,
        kind: 'note',
        version: current.version,
        selection: range ? { from: range.from, to: range.to } : undefined,
        section: (!range && section?.line) || undefined,
      }
      const plan = {
        epoch: current.epoch,
        sources: [primary, ...extras.map(({ id, kind, version }) => ({ id, kind, version }))].map((s) => ({
          ...s,
          offset: next[s.id],
        })),
      }
      if (showOnly) {
        const result = await request('preview', plan)
        setPreview(result)
        seek(next)
        show('preview')
        return
      }
      const result = await request('ask', { text: question.trim(), plan, selection: data.defaults })
      if (result.status === 'failed' || !result.summary)
        throw new Error(result.error || '没有收到回答，请稍后重试。')
      setAnswer({
        ...result,
        question: question.trim(),
        version: current.version,
        original: text,
        range,
        plan,
      })
      setQuestion('')
      await refresh(true)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  function sync(result) {
    for (const page of result.notes) session.sync(page)
    remember(result.undo || [])
    setExtras([])
    clearRange()
    setSection(null)
    seek({})
  }
  async function apply(edits) {
    const current = await session.flush()
    if (current.version !== answer.version || current.markdown !== answer.original) throw new Error(stale)
    sync(await request('apply', { turnId: answer.id, edits }))
    return '已采纳，原文已保存在版本历史。'
  }
  function review(value) {
    setError('')
    setMode(value)
    show('review')
  }
  if (!enabled || note.sensitive || !note.agentAllowed)
    return (
      <div className="nt-inspect-section">
        <h4>{note.sensitive ? <ShieldAlert size={16} /> : <LockKeyhole size={16} />}当前不可读取</h4>
        <p>
          {!enabled
            ? '全库的 Agent 访问已关闭。'
            : note.sensitive
              ? '检测到疑似凭据或受保护的路径。请先移除敏感信息。'
              : '这篇笔记设为私密，允许访问后才能使用问答。'}
        </p>
        {!enabled ? (
          <button className="nt-secondary" onClick={() => action('settings')}>
            访问设置
          </button>
        ) : (
          !note.sensitive && (
            <button className="nt-secondary" onClick={() => action('access')}>
              允许 Agent 查阅本篇
            </button>
          )
        )}
      </div>
    )

  return (
    <div className="nt-inspect-section nt-agent">
      <h4>{range ? '问选中段落' : '问这篇笔记'}</h4>
      {range ? (
        <div className="nt-selection">
          <strong>仅使用选区 · {range.to - range.from} 字符</strong>
          <p>
            {range.source.replace(/\r\n?/g, '\n').slice(range.from, Math.min(range.to, range.from + 100))}
          </p>
          <button disabled={busy} onClick={clearRange}>
            改问整篇
          </button>
        </div>
      ) : (
        <select
          className="na-select"
          aria-label="本文引用范围"
          disabled={busy}
          value={section?.line || 0}
          onChange={(e) => {
            setSection(+e.target.value ? { line: +e.target.value, source: text } : null)
            seek({})
          }}
        >
          <option value="0">当前整篇</option>
          {parsed.headings.map((h) => (
            <option key={h.line} value={h.line}>
              章节 · {h.title}
            </option>
          ))}
        </select>
      )}
      {changed && <p role="alert">{stale}</p>}
      <div className="nt-row na-buttons">
        {extras.map((s) => (
          <button
            key={s.id}
            disabled={busy}
            onClick={() => {
              setExtras(extras.filter((n) => n.id !== s.id))
              seek({})
            }}
          >
            {categories[s.kind]} · {s.path} ×
          </button>
        ))}
        <button disabled={busy} onClick={() => show('sources')}>
          ＋ 添加来源
        </button>
        <button disabled={busy || changed} onClick={() => query(true)}>
          查看发送内容
        </button>
      </div>
      <p>
        {provider} · 只读使用 {1 + extras.length} 项来源。长文会截取片段，
        {Object.values(offsets).some(Boolean) ? '已选后续片段，' : ''}问答保存在对话里。
      </p>
      <textarea
        aria-label="向 Agent 提问"
        rows={4}
        maxLength={2000}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        placeholder="有哪些结论？下一步做什么？"
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault()
            query()
          }
        }}
        disabled={busy}
      />
      <div className="nt-row na-buttons">
        {Object.keys(prompts)
          .slice(0, 2)
          .map((k) => (
            <button key={k} disabled={busy} onClick={() => setQuestion(prompts[k])}>
              {k}
            </button>
          ))}
        <select
          className="na-select"
          aria-label="使用指令"
          disabled={busy}
          value=""
          onChange={(e) => setQuestion(e.target.value)}
        >
          <option value="" disabled>
            改写与整理 · 个人指令
          </option>
          {Object.entries(prompts)
            .slice(2)
            .map(([k, v]) => (
              <option key={k} value={v}>
                {k}
              </option>
            ))}
          {custom.map((v) => (
            <option key={v} value={v}>
              个人 · {v.slice(0, 44)}
            </option>
          ))}
        </select>
        {question.trim() && (
          <button
            disabled={busy}
            onClick={() =>
              store(
                custom.includes(question.trim())
                  ? custom.filter((q) => q !== question.trim())
                  : [question.trim(), ...custom],
              )
            }
          >
            {custom.includes(question.trim()) ? '移除个人指令' : '存为本机指令'}
          </button>
        )}
      </div>
      <button className="nt-primary" disabled={busy || changed || !question.trim()} onClick={() => query()}>
        <Send size={14} />
        {busy ? '处理中…' : '向 Agent 提问'}
      </button>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!!undo.length && (
        <button
          className="nt-secondary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await session.flush()
              sync(await request('undo', { edits: undo }))
              return '已撤销上次采纳。'
            })
          }
        >
          撤销上次采纳
        </button>
      )}
      {answer && (
        <article>
          <strong>{answer.question}</strong>
          <div>
            {answer.summary.split(/(\[\d{1,2}\])/).map((piece, i) => {
              const source = i % 2 ? answer.noteSources[Number(piece.slice(1, -1)) - 1] : null
              return source ? (
                <a
                  key={i}
                  href={href(source)}
                  title={source.path}
                  download={source.kind === 'asset' || undefined}
                >
                  {piece}
                </a>
              ) : (
                piece
              )
            })}
          </div>
          {answer.noteSources.map((s, i) => {
            const row = index.byId.get(s.id)
            return (
              <a className="na-cite" key={s.id} download={s.kind === 'asset' || undefined} href={href(s)}>
                [{i + 1}] {s.path} · {s.label || '第 ' + s.line + '–' + s.lastLine + ' 行'}
                {s.kind === 'note' &&
                  ' v' +
                    s.version +
                    (!row ? ' · 来源不可用' : row.version !== s.version ? ' → v' + row.version : '')}
                {s.truncated ? ' · 节选' : ''}
              </a>
            )
          })}
          <button
            className="nt-secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              setError('')
              try {
                setPreview(await request('preview', answer.plan))
                show('evidence')
              } catch (e) {
                setError(e.message)
              } finally {
                setBusy(false)
              }
            }}
          >
            核对引用原文
          </button>
          {!canEdit && <p>{stale}</p>}
          <button
            className="nt-secondary"
            disabled={busy || !canEdit}
            onClick={() => review(answer.range ? 'replace' : 'append')}
          >
            逐段审阅与采纳
          </button>
          <button className="nt-secondary" disabled={busy || !canEdit} onClick={() => review('append')}>
            把回答追加到文末
          </button>
          <button className="nt-secondary" disabled={busy || !canEdit} onClick={() => review('propose')}>
            提议待办、项目或记忆
          </button>
          <a href={thread(answer)}>
            打开对话 · 笔记 v{answer.version} <ArrowUpRight size={13} />
          </a>
        </article>
      )}
      <p>
        在对话输入 <code>/笔记 关键词</code> 可本机搜索，输入 <code>/问笔记 问题</code> 可综合多篇笔记。
      </p>
      {modal === 'sources' && (
        <Sources
          note={note}
          extras={extras}
          setExtras={(list) => {
            setExtras(list)
            seek({})
          }}
          index={index}
          close={close}
        />
      )}
      {modal === 'review' && (
        <Review
          {...{ answer, note, parsed, getCursor, mode, setMode, run, apply, close, busy, error, canEdit }}
        />
      )}
      {(modal === 'preview' || modal === 'evidence') && (
        <NoteDialog title={modal === 'evidence' ? '本次问答使用的原文' : '核对发送内容'} close={close}>
          <div className="nt-form na-dialog">
            {modal === 'preview' && (
              <p>模型 · {provider}。仅发送问题、下列来源标识与节选。工作目录和其他对话的附件不在范围内。</p>
            )}
            {preview.sources.map((s, i) => (
              <div key={s.id}>
                <strong>
                  {s.path} · {s.label || '第 ' + s.line + '–' + s.lastLine + ' 行'} · {s.length}/{s.total}{' '}
                  字符
                </strong>
                {s.truncated && (
                  <p>
                    已省略前 {s.offset} 字符和后 {s.total - s.offset - s.length} 字符。{s.extraction}
                  </p>
                )}
                <pre>{preview.notes[i].text}</pre>
                <div className="na-buttons" hidden={modal === 'evidence'}>
                  {!!s.offset && (
                    <button
                      className="nt-secondary"
                      disabled={busy}
                      onClick={() => query(true, { ...offsets, [s.id]: 0 })}
                    >
                      回到开头
                    </button>
                  )}
                  {s.next && (
                    <button
                      className="nt-secondary"
                      disabled={busy}
                      onClick={() => query(true, { ...offsets, [s.id]: s.next })}
                    >
                      改用下一段
                    </button>
                  )}
                </div>
              </div>
            ))}
            {error && <p role="alert">{error}</p>}
            <button className="nt-primary" disabled={busy} onClick={close}>
              返回提问
            </button>
          </div>
        </NoteDialog>
      )}
    </div>
  )
}
