import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AtSign, Unlink } from 'lucide-react'
import { useStack, api, go } from './common'
import { boundId, checklistTitle, taskLines } from '../shared/note-relationships.mjs'
import { LinkDialog, connectNote, identity } from './note-relationships-ui'

const labels = {
  project: '项目',
  task: '待办',
  people: '联系人',
  learning: '学习',
  meetings: '会议',
  chat: '对话',
}
const kindMap = {
  project: 'project',
  task: 'task',
  person: 'people',
  learningPlan: 'learning',
  learningStage: 'learning',
}
const empty = { items: [], proposals: [] }

function objectList(live, data) {
  const plans = new Map(live.filter((r) => r.kind === 'learningPlan').map((r) => [r.id, r.title]))
  const rows = []
  for (const r of live) {
    const kind = kindMap[r.kind]
    if (!kind) continue
    const stage = r.kind === 'learningStage'
    const extra = stage
      ? plans.get(r.planId)
      : r.kind === 'person'
        ? [r.organization, r.company, r.position, r.id.slice(0, 8)].filter(Boolean).join(' · ')
        : null
    rows.push({ kind, route: kind + '/' + (stage ? r.planId + '/' : '') + r.id, title: r.title, extra })
  }
  for (const m of data.meetings || [])
    if (!m.deletedAt)
      rows.push({
        kind: 'meetings',
        route: 'meetings/' + m.id,
        title: m.title,
        extra: m.createdAt?.slice(0, 10),
      })
  for (const c of data.conversations || [])
    if (c.threadId && c.text)
      rows.push({
        kind: 'chat',
        route: 'chat/' + c.threadId + '/' + c.id,
        title: c.text.slice(0, 96),
        extra: c.createdAt?.slice(0, 10),
      })
  return rows
}

function ObjectPicker({ state, submit, goTo, initialMention, busy, cursor }) {
  const { live, data } = useStack()
  const rows = useMemo(() => objectList(live, data), [live, data])
  const [kind, filter] = useState('')
  const [query, search] = useState('')
  const [mention, insert] = useState(initialMention)
  const [remove, confirm] = useState('')
  const matches = rows.filter(
    (row) =>
      (!kind || kind === row.kind) &&
      [row.title, row.extra, row.route].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <>
      {state.items.length > 0 && (
        <div className="nr-list" aria-label="已关联">
          {state.items.map((row) => (
            <div className="nr-row" key={row.route}>
              <div className="nr-flex">
                <small>
                  {labels[row.route.split('/')[0]]} {row.label}
                  {row.taskId ? ' · 同步完成状态' : ''}
                  {row.changed ? ' · 来源有更新，请核对原文' : ''}
                </small>
                <div>
                  {row.title ? (
                    <a
                      href={'#' + row.route}
                      onClick={(e) => {
                        e.preventDefault()
                        goTo(row.route)
                      }}
                    >
                      {row.title}
                    </a>
                  ) : (
                    '来源不可用，请重新关联'
                  )}
                </div>
              </div>
              {remove === row.route ? (
                <button
                  disabled={busy}
                  className="link small"
                  onClick={() => submit({ op: 'detach', route: row.route })}
                >
                  确认解绑
                </button>
              ) : (
                <button
                  disabled={busy}
                  className="icon"
                  aria-label={'解除关联 ' + (row.title || '已失效来源')}
                  onClick={() => confirm(row.route)}
                >
                  <Unlink size={15} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {remove && <small>解绑会停止同步并移除两处关联入口。原记录和已摘录的文字都会保留。</small>}
      <div className="nr-row">
        <input
          data-initial
          placeholder="搜索项目、联系人、会议、待办…"
          aria-label="搜索业务记录"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select
          style={{ maxWidth: 116 }}
          aria-label="筛选记录类型"
          value={kind}
          onChange={(e) => filter(e.target.value)}
        >
          <option value="">全部类型</option>
          {Object.entries(labels).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <label className="nr-row">
        <input type="checkbox" checked={mention} onChange={(e) => insert(e.target.checked)} />
        同时在{cursor == null ? '笔记末尾' : '光标处'}插入标题链接
      </label>
      <div className="nr-list">
        {matches.slice(0, 80).map((row) => (
          <button
            type="button"
            key={row.route}
            disabled={busy}
            onClick={() =>
              submit({
                op: 'attach',
                route: row.route,
                ...(mention ? { insert: row.title.slice(0, 100), position: cursor } : {}),
              })
            }
          >
            <small>
              {labels[row.kind]} {row.extra || ''}
            </small>
            {row.title}
          </button>
        ))}
        {matches.length > 80 && <small>已显示前 80 项，输入关键词可缩小范围。</small>}
        {!matches.length && <small>没有匹配的记录</small>}
      </div>
      <small className="nr-muted">点选建立双向关联，笔记权限保持不变。</small>
    </>
  )
}

function TaskPicker({ tasks, initial, state, submit, busy, goTo }) {
  const stack = useStack()
  const [chosen, choose] = useState(() => new Set(initial ? [initial.line] : []))
  const [dates, setDates] = useState({})
  const [edits, change] = useState({})
  const existing = new Set(state.items.map((i) => i.taskId).filter(Boolean))
  const lines = tasks
    .filter((t) => !existing.has(boundId(t)))
    .map((t) => {
      const oldId = boundId(t)
      const proposal = state.proposals.find((p) => p.title === t.text || t.text.startsWith(p.title + ' · '))
      const found = stack.tasks.find((item) => item.status === 'active' && item.title === checklistTitle(t))
      const title = checklistTitle(t)
      const taskId = oldId || proposal?.taskId || found?.id || ''
      return { line: t.line, oldId, proposal, title, taskId, checked: t.checked, ...edits[t.line] }
    })
  const selected = lines.filter((t) => chosen.has(t.line))
  const creating = selected.some((t) => !t.taskId)
  const blocked = selected.some((t) => !t.taskId && (!t.title.trim() || t.checked || t.proposal))
  function edit(line, key, value) {
    change({ ...edits, [line]: { ...edits[line], [key]: value } })
  }
  if (!lines.length) return <p>在笔记中输入「- [ ] 内容」创建普通清单后，可在这里选择并关联正式待办。</p>
  return (
    <>
      <small>勾选要同步的行。只有完成状态会跟随待办，清单文字可以独立编辑。</small>
      <div className="nr-list" style={{ maxHeight: '40dvh' }}>
        {lines.map((t) => (
          <div key={t.line} className="nr-card">
            <label className="nr-row">
              <input
                type="checkbox"
                checked={chosen.has(t.line)}
                onChange={(e) => {
                  const next = new Set(chosen)
                  e.target.checked ? next.add(t.line) : next.delete(t.line)
                  choose(next)
                }}
              />
              第 {t.line} 行 · {checklistTitle(tasks.find((a) => a.line === t.line)) || '无标题'}
            </label>
            {chosen.has(t.line) && (
              <>
                {t.oldId && <small>该行已有待办链接。确认后才会共享完成状态。</small>}
                {t.proposal && !t.proposal.taskId && (
                  <small>
                    已有会议提案，请先处理审批。
                    <button className="link small" onClick={() => goTo('chat/' + t.proposal.id)}>
                      查看提案
                    </button>
                  </small>
                )}
                <select
                  aria-label={'第 ' + t.line + ' 行待办'}
                  value={t.taskId}
                  disabled={!!t.oldId || !!t.proposal?.taskId}
                  onChange={(e) => edit(t.line, 'taskId', e.target.value)}
                >
                  <option value="" disabled={!!t.proposal || t.checked}>
                    {t.checked || t.proposal ? '选择已有待办' : '新建待办'}
                  </option>
                  {stack.tasks.map((task) => (
                    <option key={task.id} value={task.id}>
                      {task.title}
                      {task.status === 'completed'
                        ? ' · 已完成'
                        : task.status === 'cancelled'
                          ? ' · 已取消'
                          : ''}{' '}
                      {task.planDate || ''}
                    </option>
                  ))}
                </select>
                {!t.taskId && !t.proposal && !t.checked && (
                  <input
                    aria-label={'第 ' + t.line + ' 行标题'}
                    maxLength={500}
                    value={t.title}
                    onChange={(e) => edit(t.line, 'title', e.target.value)}
                  />
                )}
              </>
            )}
          </div>
        ))}
      </div>
      {creating && (
        <div className="nr-grid">
          <label className="nr-field">
            新待办所属项目
            <select
              value={dates.projectId || ''}
              onChange={(e) => setDates({ ...dates, projectId: e.target.value || undefined })}
            >
              <option value="">无项目</option>
              {stack.projects
                .filter((r) => r.status === 'active')
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
            </select>
          </label>
          {[
            ['planDate', '计划日期'],
            ['dueDate', '截止日期'],
            ['remindAt', '提醒'],
          ].map(([k, label]) => (
            <label className="nr-field" key={k}>
              {label}
              <input
                type={k === 'remindAt' ? 'datetime-local' : 'date'}
                value={dates[k] || ''}
                onChange={(e) => setDates({ ...dates, [k]: e.target.value || undefined })}
              />
            </label>
          ))}
        </div>
      )}
      <div className="nr-action">
        <small className="nr-flex">已选 {selected.length} 项 · 每次最多 50 项</small>
        <button
          className="primary"
          disabled={busy || !selected.length || selected.length > 50 || blocked}
          onClick={() =>
            submit({
              op: 'bind',
              items: selected.map((t) =>
                t.taskId ? { line: t.line, taskId: t.taskId } : { line: t.line, title: t.title },
              ),
              ...dates,
            })
          }
        >
          {selected.length > 1
            ? '确认关联 ' + selected.length + ' 项'
            : creating
              ? '创建待办'
              : '关联已有待办'}
        </button>
      </div>
    </>
  )
}

function Panel({ state, parsed, initial, session, close }) {
  const stack = useStack()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [tab, setTab] = useState(initial.task ? 'tasks' : 'objects')
  const { text } = session.snapshot()
  const { selection, cursor } = initial
  const excerpt = selection ? text.slice(selection.from, selection.to).trim() : ''
  function goTo(route) {
    close()
    go(route)
  }
  async function submit(operation) {
    if (busy) return
    fail('')
    setBusy(true)
    try {
      const n = await session.flush()
      if (n.pending) throw Error('请先写一点内容，再关联业务记录。')
      if (n.markdown !== text) throw Error('笔记内容已变化，请重新选择。')
      const result = await connectNote({ ...identity(n), ...operation })
      if (operation.op === 'bind') await stack.refresh()
      session.sync(result.note)
      stack.toast(
        operation.op === 'detach'
          ? '已解除关联'
          : operation.op === 'bind'
            ? '已同步 ' + result.taskIds.length + ' 项待办'
            : result.added
              ? '已关联'
              : '已有关联',
      )
      close()
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  async function card() {
    setBusy(true)
    try {
      const n = await session.flush()
      const route = state.items.find((r) => r.route.startsWith('learning/'))?.route.split('/')
      const line = text.slice(0, selection.from).split('\n').length
      const source = '#notes/' + n.id + '/L' + line
      const existing = stack.live.find(
        (r) => r.kind === 'learningCard' && r.back?.includes(source) && r.back.includes(excerpt),
      )
      close()
      stack.edit(
        existing || {
          kind: 'learningCard',
          planId: route?.[1],
          stageId: route?.[2],
          title: n.path.split('/').at(-1),
          back: excerpt + '\n\n[来源笔记](' + source + ')',
        },
      )
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <LinkDialog title="笔记关联" close={close} busy={busy}>
      <div className="nr-choices">
        <button aria-pressed={tab === 'objects'} onClick={() => setTab('objects')}>
          关联记录
        </button>
        <button aria-pressed={tab === 'tasks'} onClick={() => setTab('tasks')}>
          清单转待办
        </button>
        <button aria-pressed={tab === 'card'} onClick={() => setTab('card')}>
          选段转复习卡
        </button>
      </div>
      {tab === 'tasks' ? (
        <TaskPicker tasks={parsed.tasks} initial={initial.task} {...{ state, submit, busy, goTo }} />
      ) : tab === 'card' ? (
        excerpt ? (
          <>
            <div className="nr-list">
              <p>{excerpt}</p>
            </div>
            <small>
              复习卡会保留选段和来源链接，卡片内容在学习模块中可见。下一步可填写问题、选择计划和阶段。
            </small>
            <button disabled={busy} className="primary" onClick={card}>
              编辑复习卡
            </button>
          </>
        ) : (
          <small>请先在编辑器中选中文字，再打开「笔记关联」。</small>
        )
      ) : (
        <ObjectPicker initialMention={initial.mention} {...{ state, submit, busy, goTo, cursor }} />
      )}
      {(error || state.error) && <p role="alert">{error || state.error}</p>}
    </LinkDialog>
  )
}

export function NoteLinkButton({ onClick }) {
  return (
    <button
      type="button"
      className="nt-tool"
      aria-label="笔记关联"
      title="笔记关联 · 记录、待办和复习卡"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      <AtSign size={16} />
    </button>
  )
}

const unbound = { linkedChecks: Object.freeze({}), related: new Map() }
export function useNoteLinks({ note, session, parsed, editor }) {
  const { tasks, act, toast, data } = useStack()
  const [links, set] = useState(empty)
  const [initial, show] = useState(null)
  const lock = useRef(new Set())
  const id = note && !note.pending && !note.deletedAt ? note.id : null
  useEffect(() => {
    if (!id) return
    let request
    function load() {
      request?.abort()
      const controller = new AbortController()
      request = controller
      api('notes/relations/list?id=' + id, null, { signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted) set({ ...result, id })
        })
        .catch((e) => {
          if (!controller.signal.aborted) set({ ...empty, id, error: e.message })
        })
    }
    load()
    window.addEventListener('soulstack:note-links', load)
    window.addEventListener('focus', load)
    return () => {
      request?.abort()
      window.removeEventListener('soulstack:note-links', load)
      window.removeEventListener('focus', load)
    }
  }, [id, data.revision])
  const state = links.id === id ? links : empty
  const result = useMemo(() => {
    if (!state.items.length || !parsed.tasks.length) return { ...unbound, parsed }
    const linkedChecks = {}
    const related = new Map()
    const lines = taskLines(parsed.tasks)
    const byId = new Map(tasks.map((t) => [t.id, t]))
    for (const item of state.items) {
      const line = lines.get(item.taskId)
      if (line && item.taskId) {
        const task = byId.get(item.taskId)
        related.set(line, task)
        if (task) linkedChecks[line] = task.status === 'completed'
      }
    }
    return {
      related,
      linkedChecks,
      parsed: {
        ...parsed,
        tasks: parsed.tasks.map((t) =>
          t.line in linkedChecks ? { ...t, checked: linkedChecks[t.line] } : t,
        ),
      },
    }
  }, [state, parsed, tasks])
  function toggleLinked(item) {
    const line = item?.line ?? item
    if (!result.related.has(line)) return false
    const task = result.related.get(line)
    if (!task || task.status === 'cancelled') {
      toast(task ? '此待办已取消，请先在待办详情恢复。' : '关联待办不可用，请先解除关联。')
      return true
    }
    if (lock.current.has(task.id)) return true
    lock.current.add(task.id)
    const change =
      task.status === 'completed' ? act(task, 'update', { status: 'active' }) : act(task, 'complete')
    Promise.resolve(change).finally(() => lock.current.delete(task.id))
    return true
  }
  function showLinks(task) {
    show({
      id: note.id,
      task: task?.line ? task : null,
      mention: task === 'mention',
      cursor: editor.current?.cursor?.() ?? session.snapshot().text.length,
      selection: editor.current?.selection?.(),
    })
  }
  return {
    ...result,
    toggleLinked,
    showLinks,
    panel:
      initial && initial.id === note.id ? (
        <Panel state={state} parsed={result.parsed} {...{ initial, session }} close={() => show(null)} />
      ) : null,
  }
}
