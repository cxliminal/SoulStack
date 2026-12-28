import React, { useEffect, useMemo, useState } from 'react'
import { api, useStack, go } from './common'
import { NoteDialog } from './notes-library'
import { titleOf } from '../shared/note-catalog.mjs'
import {
  presets,
  fieldsFor,
  types,
  unique,
  namesOf,
  membership,
  viewFor,
  collectionRows,
  grouped,
  calendarDays,
  reviewQueue,
  dayString,
} from '../shared/note-collections.mjs'
import './notes.css'
import './note-collections.css'

const prefix = 'soulstack.notes.collections.'
const optionsChanged = 'soulstack:collections-changed'
const getPrefs = (epoch) => {
  try {
    const data = JSON.parse(localStorage.getItem(prefix + epoch))
    if (data && ['views', 'fields', 'names'].every((k) => Array.isArray(data[k]))) return data
  } catch {}
  return { views: [], fields: [], names: [] }
}
const ref = (p, epoch) => ({ id: p.id, epoch, version: p.version })
const fieldMap = (names, prefs, attrs) => {
  const values = new Map()
  for (const name of [...names, '']) for (const f of fieldsFor(name, prefs)) values.set(f[0], f)
  for (const key of Object.keys(attrs))
    if (!values.has(key) && key !== '集合')
      values.set(key, [key, key.endsWith('日期') || ['上次回顾', '下次回顾'].includes(key) ? '日期' : '文本'])
  return [...values.values()]
}
const available = (catalog, prefs) => [
  ...new Set([
    ...Object.keys(presets),
    ...prefs.names,
    ...catalog.pages.filter((n) => !n.deletedAt).flatMap(namesOf),
  ]),
]
const invalidKey = (value) =>
  !value.trim() ||
  value.length > 48 ||
  ['集合', '__proto__', 'prototype', 'constructor'].includes(value.trim()) ||
  /[,，、\n]/.test(value)
const labelOf = (value, field, objects) =>
  field?.[1] === '对象关联' ? objects.get(value) || '对象已不可用' : value
const optionsFor = (list, value) => [...new Set([...unique(list), ...(value ? [value] : [])])]
const dates = ['上次回顾', '下次回顾']
function Control({ field, value = '', set, objects }) {
  const [key, type, options] = field
  const props = { 'aria-label': key, value, onChange: (e) => set(e.target.value), maxLength: 2000 }
  if (type === '对象关联')
    return (
      <div>
        <select {...props}>
          <option value="">请选择关联对象</option>
          {value && !objects.has(value) && <option value={value}>对象已不可用</option>}
          {[...objects].map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
        {objects.has(value) && <a href={'#' + value}>打开关联对象 ↗</a>}
      </div>
    )
  if (type === '单选' || type === '状态')
    return (
      <select {...props}>
        <option value="">未设置</option>
        {optionsFor(options, value).map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    )
  if (type === '多选') {
    const chosen = unique(value)
    return (
      <div>
        <div className="nc-flex">
          {unique(options).map((o) => (
            <label key={o}>
              <input
                type="checkbox"
                checked={chosen.includes(o)}
                onChange={(e) =>
                  set((e.target.checked ? [...chosen, o] : chosen.filter((k) => k !== o)).join(', '))
                }
              />
              {o}
            </label>
          ))}
        </div>
        <input {...props} placeholder="可补充选项，逗号分隔" />
      </div>
    )
  }
  if (type === '日期') return <input type="date" {...props} />
  if (type === '链接')
    return (
      <div>
        <input {...props} type="url" placeholder="https://" />
        {/^https?:\/\//i.test(value) && (
          <a href={value} target="_blank" rel="noreferrer">
            打开链接 ↗
          </a>
        )}
      </div>
    )
  return <textarea {...props} rows={2} />
}
function Properties({ page, prefs, names, objects, back, commit, setPrefs, busy, startIn }) {
  const [attrs, edit] = useState(() =>
    startIn ? membership(page.attributes, startIn, true, fieldsFor(startIn, prefs)) : page.attributes || {},
  )
  const [key, name] = useState('')
  const [type, choose] = useState('文本')
  const [options, list] = useState('')
  const [scope, assign] = useState(startIn || namesOf(page)[0] || '')
  const selected = unique(attrs.集合)
  const fields = fieldMap(selected, prefs, attrs)
  const known = new Set([
    ...Object.keys(attrs),
    ...prefs.fields.map((f) => f.name),
    ...Object.values(presets)
      .flat()
      .map((f) => f[0]),
    ...dates,
  ])
  const addField = () => {
    const next = key.trim()
    if (!setPrefs({ ...prefs, fields: [...prefs.fields, { name: next, type, options, collection: scope }] }))
      return
    edit({ ...attrs, [next]: type === '状态' ? unique(options)[0] : '' })
    name('')
    list('')
  }
  return (
    <>
      <div className="nc-flex">
        <strong>{page.path}</strong>
        <small>
          v{page.version} · {page.agentAllowed && !page.sensitive ? '正文允许 Agent 查阅' : '私密'}
        </small>
      </div>
      <div className="nc-flex">
        {names.map((collection) => (
          <label key={collection}>
            <input
              type="checkbox"
              checked={selected.includes(collection)}
              onChange={(e) =>
                edit(membership(attrs, collection, e.target.checked, fieldsFor(collection, prefs)))
              }
            />{' '}
            {collection}
          </label>
        ))}
      </div>
      <p>加入集合可复用属性。退出集合会保留原有值。此处的关联和日期只作记录，不改变来源权限或创建提醒。</p>
      <div className="nc-fields">
        {fields.map((f) => (
          <div key={f[0]}>
            <strong>{f[0]}</strong>
            <Control
              field={f}
              value={attrs[f[0]]}
              set={(v) => edit({ ...attrs, [f[0]]: v })}
              objects={objects}
            />
          </div>
        ))}
      </div>
      <details>
        <summary>添加可复用属性</summary>
        <p>属性类型与可选项保存在本机，属性值随笔记保存。</p>
        <div className="nc-flex">
          <input
            maxLength={48}
            placeholder="属性名"
            aria-label="属性名"
            value={key}
            onChange={(e) => name(e.target.value)}
          />
          <select aria-label="属性类型" value={type} onChange={(e) => choose(e.target.value)}>
            {types.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <select aria-label="复用范围" value={scope} onChange={(e) => assign(e.target.value)}>
            <option value="">所有笔记</option>
            {selected.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
        {['状态', '单选', '多选'].includes(type) && (
          <input
            placeholder="可选项，逗号分隔"
            value={options}
            maxLength={500}
            onChange={(e) => list(e.target.value)}
          />
        )}
        {known.has(key.trim()) && <p role="alert">该属性已存在，选择对应集合即可使用。</p>}
        <button
          className="nt-secondary"
          disabled={
            invalidKey(key) ||
            known.has(key.trim()) ||
            (['状态', '单选'].includes(type) && !unique(options).length) ||
            busy
          }
          onClick={addField}
        >
          添加属性
        </button>
      </details>
      <div className="nc-flex nc-footer">
        <button className="nt-secondary" disabled={busy} onClick={back}>
          取消
        </button>
        <button
          className="nt-primary"
          disabled={busy}
          onClick={() =>
            commit(page, Object.fromEntries(Object.entries(attrs).filter(([, v]) => v.trim())), back)
          }
        >
          保存属性
        </button>
      </div>
    </>
  )
}

function Calendar({ pages, field, open, inspect }) {
  const [month, change] = useState(() => dayString().slice(0, 7))
  const events = grouped(pages, [field, '日期'])
  const jump = (amount) => {
    const [y, m] = month.split('-').map(Number)
    change(dayString(new Date(y, m - 1 + amount, 1)).slice(0, 7))
  }
  if (!field) return <p>请先为集合添加一个日期属性。</p>
  return (
    <>
      <div className="nc-flex">
        <button className="nt-secondary" onClick={() => jump(-1)}>
          上月
        </button>
        <input
          aria-label="查看月份"
          type="month"
          value={month}
          onChange={(e) => {
            if (/^\d{4}-\d{2}$/.test(e.target.value)) change(e.target.value)
          }}
        />
        <button className="nt-secondary" onClick={() => jump(1)}>
          下月
        </button>
        <button className="nt-secondary" onClick={() => change(dayString().slice(0, 7))}>
          今天
        </button>
      </div>
      <div className="nc-calendar">
        {[...'一二三四五六日'].map((d) => (
          <strong key={d}>{d}</strong>
        ))}
        {calendarDays(month).map((day) => (
          <section
            key={day}
            className={day === dayString() ? 'nc-today' : day.startsWith(month) ? '' : 'nc-out'}
          >
            {Number(day.slice(-2))}
            {events.get(day)?.map((page) => (
              <button key={page.id} onClick={() => open(page)}>
                {titleOf(page.path)}
              </button>
            ))}
          </section>
        ))}
      </div>
      {events.has('') && (
        <div className="nc-flex">
          未排期
          {events.get('').map((p) => (
            <button className="nt-secondary" key={p.id} onClick={() => inspect(p)}>
              {titleOf(p.path)}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
function Rows({ pages, fields, objects, view, open, inspect, commit, busy }) {
  const group = fields.find((f) => f[0] === view.group)
  const board = view.layout === '看板'
  const gallery = view.layout === '画廊'
  const draggable = board && ['单选', '状态'].includes(group?.[1])
  const move = (p, value) => commit(p, { ...p.attributes, [group[0]]: value })
  if (view.layout === '日历')
    return <Calendar pages={pages} field={view.date} open={open} inspect={inspect} />
  const columns = fields.filter((f) => f[0] !== view.group || view.layout === '表格')
  return (
    <>
      {board && (
        <p>
          {draggable
            ? '将卡片拖到另一列，或通过卡片内的菜单修改属性。'
            : '按状态或单选分组后，可拖动卡片修改分组。'}
        </p>
      )}
      <div className={board ? 'nc-board' : 'nc-groups'}>
        {[...grouped(pages, group)].map(([value, rows]) => (
          <section
            key={value}
            onDragOver={(e) => {
              if (draggable && !busy && e.dataTransfer.types.includes('application/x-soul-note-id'))
                e.preventDefault()
            }}
            onDrop={(e) => {
              if (!draggable || busy) return
              e.preventDefault()
              const p = pages.find((p) => p.id === e.dataTransfer.getData('application/x-soul-note-id'))
              if (p && p.attributes[group[0]] !== value) move(p, value)
            }}
          >
            {group && (
              <h3>
                {value ? labelOf(value, group, objects) : '未设置'} · {rows.length}
              </h3>
            )}
            {view.layout === '表格' ? (
              <div className="nc-table">
                <table>
                  <thead>
                    <tr>
                      <th>笔记</th>
                      {columns.map((f) => (
                        <th key={f[0]}>{f[0]}</th>
                      ))}
                      <th>属性</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <button onClick={() => open(p)}>{p.path}</button>
                        </td>
                        {columns.map((f) => (
                          <td key={f[0]}>
                            <button title={'编辑 ' + f[0]} onClick={() => inspect(p)}>
                              {p.attributes[f[0]] ? labelOf(p.attributes[f[0]], f, objects) : '—'}
                            </button>
                          </td>
                        ))}
                        <td>
                          <button onClick={() => inspect(p)}>编辑</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={gallery ? 'nc-gallery' : 'nc-list'}>
                {rows.map((p) => (
                  <article
                    key={p.id}
                    draggable={draggable && !busy}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-soul-note-id', p.id)
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                  >
                    <button className="nc-title" onClick={() => open(p)}>
                      {p.path}
                    </button>
                    {(gallery || board) && <p>{p.attributes.输出 || p.attributes.摘录 || p.snippet}</p>}
                    {gallery &&
                      columns
                        .filter((f) => !['输出', '摘录'].includes(f[0]) && p.attributes[f[0]])
                        .map((f) => (
                          <small key={f[0]}>
                            {f[0]} · {labelOf(p.attributes[f[0]], f, objects)}
                          </small>
                        ))}
                    {draggable && (
                      <select
                        aria-label={p.path + ' · ' + group[0]}
                        disabled={busy}
                        value={value}
                        onChange={(e) => move(p, e.target.value)}
                      >
                        <option value="">未设置</option>
                        {optionsFor(group[2], value).map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    )}
                    <button className="nt-secondary" onClick={() => inspect(p)}>
                      编辑属性
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  )
}

function ViewSettings({ prefs, setPrefs, view, setView, projects, fields, collections }) {
  const [fresh, name] = useState('')
  const update = (changes) => setView({ ...view, ...changes })
  const save = () => {
    const saved = { ...view, id: view.id || crypto.randomUUID(), name: view.name.trim() }
    if (setPrefs({ ...prefs, views: [...prefs.views.filter((v) => v.id !== saved.id), saved] }))
      setView(saved)
  }
  const remove = () => {
    if (!window.confirm('删除这个视图？原笔记、属性和链接都会保留。')) return
    if (setPrefs({ ...prefs, views: prefs.views.filter((v) => v.id !== view.id) }))
      setView(viewFor(view.collection, prefs))
  }
  return (
    <>
      <div className="nc-flex">
        <label>
          集合
          <select value={view.collection} onChange={(e) => setView(viewFor(e.target.value, prefs))}>
            {collections.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          本机视图
          <select
            value={view.id || ''}
            onChange={(e) =>
              setView(prefs.views.find((v) => v.id === e.target.value) || viewFor(view.collection, prefs))
            }
          >
            <option value="">默认视图</option>
            {prefs.views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.collection} · {v.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          排序
          <select value={view.sort} onChange={(e) => update({ sort: e.target.value })}>
            <option value="">最近编辑</option>
            <option>标题</option>
            {fields.map((f) => (
              <option key={f[0]}>{f[0]}</option>
            ))}
          </select>
        </label>
        {view.layout === '日历' ? (
          <label>
            日期
            <select value={view.date} onChange={(e) => update({ date: e.target.value })}>
              <option value="">请选择日期属性</option>
              {fields
                .filter((f) => f[1] === '日期')
                .map((f) => (
                  <option key={f[0]}>{f[0]}</option>
                ))}
            </select>
          </label>
        ) : (
          <label>
            分组
            <select value={view.group} onChange={(e) => update({ group: e.target.value })}>
              <option value="">不分组</option>
              {fields.map((f) => (
                <option key={f[0]}>{f[0]}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="nc-flex">
        <input
          aria-label="搜索集合"
          placeholder="搜索笔记、标签或属性"
          value={view.query}
          onChange={(e) => update({ query: e.target.value })}
        />
        <select
          aria-label="筛选属性"
          value={view.filter}
          onChange={(e) => update({ filter: e.target.value, match: '' })}
        >
          <option value="">所有属性</option>
          {fields.map((f) => (
            <option key={f[0]}>{f[0]}</option>
          ))}
        </select>
        {view.filter && (
          <input
            aria-label="筛选值"
            placeholder="包含…"
            value={view.match}
            onChange={(e) => update({ match: e.target.value })}
          />
        )}
      </div>
      <details>
        <summary>保存视图、嵌入项目或新建集合</summary>
        <p>筛选、分组和排序仅保存在本机。项目内会显示匹配的笔记标题，不会改变笔记的读取权限。</p>
        <div className="nc-flex">
          <input
            maxLength={60}
            aria-label="视图名称"
            placeholder="视图名称"
            value={view.name}
            onChange={(e) => update({ name: e.target.value })}
          />
          <select
            aria-label="嵌入项目"
            value={view.project}
            onChange={(e) => update({ project: e.target.value })}
          >
            <option value="">不嵌入项目</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <button className="nt-primary" disabled={!view.name.trim()} onClick={save}>
            {view.id ? '更新视图' : '保存视图'}
          </button>
          {view.id && (
            <>
              <button className="nt-secondary" onClick={() => update({ id: '', name: view.name + ' 副本' })}>
                复制配置
              </button>
              <button className="nt-secondary" onClick={remove}>
                删除视图
              </button>
            </>
          )}
        </div>
        <div className="nc-flex">
          <input
            maxLength={48}
            aria-label="新集合名称"
            placeholder="新集合名称"
            value={fresh}
            onChange={(e) => name(e.target.value)}
          />
          <button
            className="nt-secondary"
            disabled={invalidKey(fresh) || collections.includes(fresh.trim())}
            onClick={() => {
              const next = fresh.trim()
              const nextPrefs = {
                ...prefs,
                names: [...prefs.names, next],
                fields: [
                  ...prefs.fields,
                  { name: '进度', type: '状态', options: '待处理,进行中,已完成', collection: next },
                ],
              }
              if (setPrefs(nextPrefs)) {
                setView(viewFor(next, nextPrefs))
                name('')
              }
            }}
          >
            新建集合
          </button>
        </div>
      </details>
    </>
  )
}

export function NoteCollections({ kind, catalog, note, session, open, close, load, start }) {
  const { live, data } = useStack()
  const [prefs, change] = useState(() => getPrefs(catalog.epoch))
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [detail, pick] = useState(kind === 'properties' && note ? { page: note } : null)
  const [view, setView] = useState(
    () => start || viewFor(namesOf(note || {})[0] || Object.keys(presets)[0], prefs),
  )
  const [lookup, search] = useState('')
  const collections = useMemo(() => available(catalog, prefs), [catalog, prefs])
  const projects = useMemo(() => live.filter((p) => p.kind === 'project'), [live])
  const objects = useMemo(() => {
    const route = { project: 'project', task: 'task', person: 'people', learningPlan: 'learning' }
    const label = { project: '项目', task: '待办', person: '联系人', learningPlan: '学习' }
    const choices = new Map()
    for (const o of live)
      if (route[o.kind]) choices.set(route[o.kind] + '/' + o.id, label[o.kind] + ' · ' + o.title)
    for (const m of data.meetings || [])
      if (!m.deletedAt) choices.set('meetings/' + m.id, '会议 · ' + m.title)
    return choices
  }, [live, data.meetings])
  const setPrefs = (value) => {
    try {
      localStorage.setItem(prefix + catalog.epoch, JSON.stringify(value))
      change(value)
      window.dispatchEvent(new Event(optionsChanged))
      return true
    } catch {
      fail('无法保存本机配置，请检查可用空间。')
      return false
    }
  }
  const fields = fieldMap([view.collection], prefs, {})
  const pages = useMemo(() => collectionRows(catalog.pages, view), [catalog, view])
  const eligible = useMemo(() => catalog.pages.filter((p) => !p.deletedAt && !p.archived), [catalog])
  const extras = eligible
    .filter(
      (p) => !namesOf(p).includes(view.collection) && p.path.toLowerCase().includes(lookup.toLowerCase()),
    )
    .slice(0, 60)
  const inspect = (page, startIn) => {
    fail('')
    pick({ page, startIn })
  }
  const back = () => {
    if (kind === 'properties') close()
    else {
      fail('')
      pick(null)
    }
  }
  const visit = async (p) => {
    if ((await open(p.id)) !== false) close()
  }
  const run = async (fn, done) => {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      const current = await session?.flush()
      const result = await fn(current)
      if (result?.note) session?.sync(result.note)
      if (result?.source) session?.sync(result.source)
      await load()
      done?.()
      return true
    } catch (e) {
      fail(e.message)
      if (e.status === 409) await load()
      return false
    } finally {
      setBusy(false)
    }
  }
  const commit = (page, attributes, done) =>
    run(async (current) => {
      let base = page
      if (page.id === current?.id) {
        if (current.pending || !current.version) throw new Error('请先写下正文后再设置属性。')
        if (
          current.epoch !== catalog.epoch ||
          JSON.stringify(page.attributes || {}) !== JSON.stringify(current.attributes || {})
        )
          throw new Error('属性已变化，请重新打开。')
        base = current
      }
      return api('notes/organize', { op: 'attributes', ...ref(base, catalog.epoch), attributes })
    }, done)
  const dismiss = () => {
    if (!busy) close()
  }
  return (
    <NoteDialog title={detail ? '笔记属性' : kind === 'review' ? '回顾笔记' : '笔记集合'} close={dismiss}>
      <div className="nt-form nc-dialog">
        {error && <p role="alert">{error}</p>}
        {detail ? (
          <Properties
            key={detail.page.id}
            {...{
              page: detail.page,
              startIn: detail.startIn,
              prefs,
              names: collections,
              objects,
              back,
              commit,
              setPrefs,
              busy,
            }}
          />
        ) : kind === 'review' ? (
          <Review {...{ catalog, eligible, prefs, setPrefs, busy, commit, run, visit, inspect, projects }} />
        ) : (
          <>
            <ViewSettings {...{ prefs, setPrefs, view, setView, projects, fields, collections }} />
            <div className="nc-flex">
              {['表格', '看板', '日历', '画廊', '列表'].map((layout) => (
                <button
                  key={layout}
                  className={view.layout === layout ? 'nt-primary' : 'nt-secondary'}
                  onClick={() => setView({ ...view, layout })}
                >
                  {layout}
                </button>
              ))}
              <span>{pages.length} 篇</span>
              {note && !note.deletedAt && !note.archived && (
                <button className="nt-secondary" onClick={() => inspect(note, view.collection)}>
                  {namesOf(note).includes(view.collection) ? '编辑当前笔记属性' : '加入当前笔记'}
                </button>
              )}
            </div>
            <details>
              <summary>从笔记库添加</summary>
              <input
                aria-label="查找可添加笔记"
                value={lookup}
                onChange={(e) => search(e.target.value)}
                placeholder="输入路径或篇名查找，最多显示 60 篇"
              />
              <div className="nc-picker">
                {extras.map((p) => (
                  <button className="nt-secondary" key={p.id} onClick={() => inspect(p, view.collection)}>
                    {p.path}
                  </button>
                ))}
                {!extras.length && <p>没有更多可添加的笔记。</p>}
              </div>
            </details>
            {!pages.length && <p>此视图暂无笔记。可将现有笔记加入集合，或调整当前筛选条件。</p>}
            <Rows {...{ pages, fields, objects, view, open: visit, inspect, commit, busy }} />
          </>
        )}
      </div>
    </NoteDialog>
  )
}

function Review({ catalog, eligible, prefs, setPrefs, busy, commit, run, visit, inspect, projects }) {
  const [rules, change] = useState(() => ({
    tags: '',
    exclude: '',
    from: '',
    through: '',
    count: 10,
    inbox: false,
    dueOnly: false,
    ...prefs.review,
  }))
  const [skipped, skip] = useState([])
  const [message, say] = useState('')
  const [when, schedule] = useState('')
  const [target, point] = useState('')
  const [project, assign] = useState('')
  const [initial, start] = useState(null)
  const today = dayString()
  const matches = reviewQueue(eligible, rules, today)
  // Freeze this round after the first action. A ten-card session must not
  // silently refill from the rest of the library after each successful review.
  const queue = initial ? initial.map((id) => eligible.find((n) => n.id === id)).filter(Boolean) : matches
  const remaining = queue.filter((n) => !skipped.includes(n.id))
  const current = remaining[0]
  const merged = eligible.find((n) => n.id === target)
  const picked = (key, value) => {
    change({ ...rules, [key]: value })
    start(null)
    skip([])
    say('')
    point('')
  }
  const next = (label) => {
    if (!initial) start(matches.map((n) => n.id))
    skip((ids) => [...ids, current.id])
    say(label)
    point('')
    assign('')
    schedule('')
  }
  const saveReview = (date) => {
    const attrs = { ...current.attributes, 下次回顾: date }
    if (!date) {
      delete attrs.下次回顾
      attrs.上次回顾 = today
    }
    commit(current, attrs, () => next(date ? '已延至 ' + date : '已记录本次回顾。'))
  }
  const archive = () =>
    run(
      () =>
        api('notes/organize', {
          op: 'organize',
          revision: catalog.revision,
          ids: [current.id],
          archive: true,
        }),
      () => next('已移到归档。'),
    )
  const attach = () =>
    run(
      () =>
        api('notes/relations', { op: 'attach', ...ref(current, catalog.epoch), route: 'project/' + project }),
      () => say('已关联项目，不改变原有权限。'),
    )
  const merge = () => {
    if (!merged || merged.id === current.id) return
    const allowCopy = merged.agentAllowed && (!current.agentAllowed || current.sensitive)
    if (
      !window.confirm(
        '将「' +
          current.path +
          '」的正文追加到「' +
          merged.path +
          '」，原篇保留跳转链接和历史版本。' +
          (allowCopy ? '目标允许 Agent 读取，合并后正文将进入可读取范围。' : '') +
          '确认合并？',
      )
    )
      return
    run(
      () =>
        api('notes/organize', {
          op: 'merge',
          ...ref(current, catalog.epoch),
          target: merged.id,
          targetVersion: merged.version,
          allowCopy,
        }),
      () => next('已合并，原篇仍保留跳转链接。'),
    )
  }
  return (
    <>
      <p>
        回顾只在此处进行，不推送消息，也不占用「今天」。优先列出到期笔记，今天已回顾和延期中的笔记会暂时隐藏。
      </p>
      <details>
        <summary>回顾范围 · 每轮 {rules.count || 10} 篇</summary>
        <div className="nc-flex">
          <label>
            标签
            <input
              aria-label="回顾标签"
              placeholder="任一标签，逗号分隔"
              value={rules.tags}
              onChange={(e) => picked('tags', e.target.value)}
            />
          </label>
          <label>
            排除目录
            <input
              aria-label="排除目录"
              placeholder="例：存档,日记"
              value={rules.exclude}
              onChange={(e) => picked('exclude', e.target.value)}
            />
          </label>
          <label>
            每轮数量
            <input
              type="number"
              min="1"
              max="100"
              value={rules.count}
              onChange={(e) => picked('count', e.target.value)}
            />
          </label>
        </div>
        <div className="nc-flex">
          <label>
            创建于
            <input type="date" value={rules.from} onChange={(e) => picked('from', e.target.value)} />
          </label>
          <label>
            至<input type="date" value={rules.through} onChange={(e) => picked('through', e.target.value)} />
          </label>
          <label>
            <input
              type="checkbox"
              checked={rules.inbox}
              onChange={(e) => picked('inbox', e.target.checked)}
            />{' '}
            只看收件箱
          </label>
          <label>
            <input
              type="checkbox"
              checked={rules.dueOnly}
              onChange={(e) => picked('dueOnly', e.target.checked)}
            />{' '}
            只看到期笔记
          </label>
          <button
            className="nt-secondary"
            onClick={() => {
              if (setPrefs({ ...prefs, review: rules })) say('回顾范围已保存在本机。')
            }}
          >
            记住范围
          </button>
        </div>
      </details>
      {message && <p role="status">{message}</p>}
      {current ? (
        <section className="nc-review" key={current.id}>
          <small>
            本轮剩余 {remaining.length} 篇 · {dayString(new Date(current.createdAt))} ·{' '}
            {current.agentAllowed && !current.sensitive ? '允许 Agent 查阅' : '私密'}
          </small>
          <h3>
            <button onClick={() => visit(current)}>{current.path}</button>
          </h3>
          <p>{current.snippet || '这篇笔记还没有正文。'}</p>
          <p>{current.tags.map((t) => '#' + t).join(' ')}</p>
          <div className="nc-flex">
            <button className="nt-primary" disabled={busy} onClick={() => saveReview('')}>
              完成回顾
            </button>
            <button className="nt-secondary" onClick={() => visit(current)}>
              阅读原文
            </button>
            <button className="nt-secondary" disabled={busy} onClick={() => next('本轮已跳过。')}>
              本轮跳过
            </button>
            <button className="nt-secondary" disabled={busy} onClick={() => inspect(current)}>
              整理属性
            </button>
            <button className="nt-secondary" disabled={busy} onClick={archive}>
              归档
            </button>
          </div>
          <div className="nc-flex">
            {[1, 7, 30].map((n) => (
              <button
                className="nt-secondary"
                disabled={busy}
                key={n}
                onClick={() => {
                  const d = new Date()
                  d.setDate(d.getDate() + n)
                  saveReview(dayString(d))
                }}
              >
                {n === 1 ? '明天' : n + ' 天后'}再看
              </button>
            ))}
            <input
              type="date"
              aria-label="下次回顾日期"
              value={when}
              min={today}
              onChange={(e) => schedule(e.target.value)}
            />
            <button
              className="nt-secondary"
              disabled={busy || when <= today}
              onClick={() => saveReview(when)}
            >
              稍后回看
            </button>
          </div>
          <details>
            <summary>关联项目或合并到其他笔记</summary>
            <div className="nc-flex">
              <select aria-label="关联项目" value={project} onChange={(e) => assign(e.target.value)}>
                <option value="">选择项目</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
              <button className="nt-secondary" disabled={busy || !project} onClick={attach}>
                关联项目
              </button>
            </div>
            <div className="nc-flex">
              <select aria-label="合并目标" value={target} onChange={(e) => point(e.target.value)}>
                <option value="">选择目标笔记</option>
                {eligible
                  .filter((p) => p.id !== current.id)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.path}
                    </option>
                  ))}
              </select>
              <button className="nt-secondary" disabled={busy || !merged} onClick={merge}>
                合并…
              </button>
            </div>
          </details>
        </section>
      ) : (
        <div className="nc-flex">
          <strong>{skipped.length ? '本轮回顾完成。' : '当前范围内没有待回顾的笔记。'}</strong>
          {skipped.length > 0 && (
            <button
              className="nt-secondary"
              onClick={() => {
                start(null)
                skip([])
                say('')
              }}
            >
              开始下一轮
            </button>
          )}
        </div>
      )}
    </>
  )
}

export function ProjectNoteCollections({ projectId }) {
  const [catalog, show] = useState(null)
  const [opened, select] = useState(null)
  const [views, update] = useState([])
  const load = async () => {
    let selected = false
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (
          key?.startsWith(prefix) &&
          getPrefs(key.slice(prefix.length)).views.some((v) => v.project === projectId)
        ) {
          selected = true
          break
        }
      }
    } catch {}
    if (!selected) {
      update([])
      return
    }
    const result = await api('notes')
    show(result)
    update(getPrefs(result.epoch).views.filter((v) => v.project === projectId))
  }
  useEffect(() => {
    const refresh = () => load().catch(() => update([]))
    refresh()
    window.addEventListener('storage', refresh)
    window.addEventListener(optionsChanged, refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener(optionsChanged, refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [projectId])
  if (!catalog) return null
  return (
    <>
      {views
        .filter((view) => view.project === projectId)
        .map((view) => {
          const rows = collectionRows(catalog.pages, view)
          return (
            <section key={view.id} className="nc-embed">
              <button onClick={() => select(view)}>
                {view.name} · {view.layout} · {rows.length} 篇 ↗
              </button>
              {rows.slice(0, 4).map((page) => (
                <a key={page.id} href={'#notes/' + page.id}>
                  {page.path}
                </a>
              ))}
            </section>
          )
        })}
      {opened && (
        <NoteCollections
          catalog={catalog}
          kind="collections"
          start={opened}
          open={(id) => go('notes/' + id)}
          close={() => select(null)}
          load={load}
        />
      )}
    </>
  )
}
