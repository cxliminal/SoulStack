import './material/library.css'
import { NoteClip, RelatedNotes } from './note-clip'
import { LiquidTabs } from './liquid'
import React, { useRef, useState } from 'react'
import {
  ArrowLeft,
  Cake,
  ChevronRight,
  Copy,
  Link2,
  List,
  Mail,
  MessageCircle,
  Network,
  Pencil,
  Phone,
  Plus,
  Search,
  SlidersHorizontal,
  Tags,
  Trash2,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { api, Busy, Empty, colorFor, go, useStack } from './common'
import { Modal, EditorForm } from './page-shell'
import { PeopleGraph } from './people-graph'
import { PersonFieldEditor, PersonFields } from './person-fields'
import { ExtraContacts, RelationPicker, matchRelationType } from './relation-types'
import { fieldKey } from '../shared/person-fields.mjs'
import { contactNumbers, matchesContactNumber } from '../shared/contact-search.mjs'
import './people.css'

const contactFields = [
  ['phone', '电话', Phone, 'tel'],
  ['email', '邮箱', Mail, 'email'],
  ['handle', '微信等', MessageCircle, 'text'],
]
const personFields = [['organization', '组织'], ['jobTitle', '职位'], ...contactFields]
const work = (p) => [p.organization, p.jobTitle].filter(Boolean).join(' · ')
const displayName = (p) => (p.title === '我' ? '我（联系人）' : p.title)
const sortNames = (a, b) => a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id)
const connected = (edge, id) => edge.fromId === id || edge.toId === id
const counterpart = (edge, id) => (edge.fromId === id ? edge.toId : edge.fromId)

function directory(live) {
  const people = live.filter((r) => r.kind === 'person').sort(sortNames)
  const relations = live.filter((r) => r.kind === 'relation')
  const byId = new Map(people.map((p) => [p.id, p]))
  const names = new Map()
  for (const p of people) names.set(p.title, (names.get(p.title) || 0) + 1)
  const code = (p) => (names.get(p.title) > 1 ? p.id.slice(0, 6) : '')
  const types = [...new Set(relations.map((r) => r.title))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  return { people, relations, byId, code, types }
}

function Portrait({ person }) {
  const ink = person ? colorFor(person.id) : 'var(--purple)'
  return (
    <span className="person-portrait" aria-hidden="true" style={{ '--person-ink': ink }}>
      {person ? Array.from(person.title)[0] : <UserRound size={19} />}
    </span>
  )
}

function Identity({ person, code }) {
  return (
    <span className="person-identity">
      <span className="person-name">
        {person ? displayName(person) : '我'}
        {person && code && <small> · {code}</small>}
      </span>
      {person && work(person) && <small className="truncate">{work(person)}</small>}
    </span>
  )
}

function AddRelation({ id }) {
  const { edit } = useStack()
  return (
    <button className="outline" onClick={() => edit({ kind: 'relation', toId: id })}>
      <Link2 size={16} /> 添加关系
    </button>
  )
}

function PersonList({ people, relations, code }) {
  const { open } = useStack()
  const links = new Map(people.map((p) => [p.id, new Set()]))
  for (const r of relations) {
    links.get(r.fromId)?.add(r.title)
    links.get(r.toId)?.add(r.title)
  }
  return (
    <div className="person-list">
      {people.map((p) => {
        const types = [...links.get(p.id)]
        return (
          <button key={p.id} className="person-row" data-id={p.id} onClick={() => open(p.id)}>
            <Portrait person={p} />
            <Identity person={p} code={code(p)} />
            {types.length > 0 && (
              <span className="person-types">
                {types.slice(0, 2).map((type) => (
                  <span className="tag" key={type}>
                    {type}
                  </span>
                ))}
                {types.length > 2 && <small>+{types.length - 2}</small>}
              </span>
            )}
            <ChevronRight size={17} />
          </button>
        )
      })}
    </div>
  )
}

function PeopleBrowser({ book }) {
  const { edit, data, peopleView, setPeopleView } = useStack()
  const { graph = false, query = '', filter = '' } = peopleView
  const update = (patch) => setPeopleView((view) => ({ ...view, ...patch }))
  const setGraph = (graph) => update({ graph })
  const setQuery = (query) => update({ query })
  const setFilter = (filter) => update({ filter })
  const { people, relations, types } = book
  // Keep a selected type through renames, even if another type later reuses its old name.
  const selected = relations.find((r) => (r.typeId || r.title) === filter)?.title || ''
  const edges = selected ? relations.filter((r) => r.title === selected) : relations
  const endpoints = new Set(edges.flatMap((r) => [r.fromId, r.toId]))
  const words = fieldKey(query).split(' ')
  const matched = people.filter((p) => {
    if (selected && !endpoints.has(p.id)) return false
    if (!words[0]) return true
    const text = fieldKey(
      [
        p.title,
        work(p),
        p.phone,
        p.email,
        p.handle,
        p.description,
        book.code(p),
        ...(p.customFields || []).flatMap((f) => [f.name, f.value]),
      ].join(' '),
    )
    const numbers = contactNumbers(p)
    return words.every((word) => text.includes(word) || matchesContactNumber(numbers, word))
  })
  // Keep the opposite endpoint in the graph without adding non-matches to the search results.
  const ids = new Set(matched.map((p) => p.id))
  const shownEdges = edges.filter((r) => ids.has(r.fromId) || ids.has(r.toId))
  const nodes = new Set([...ids, ...shownEdges.flatMap((r) => [r.fromId, r.toId])])
  return (
    <>
      <div className="line page-heading people-heading glass-heading lens" data-lens="">
        <h1>人脉</h1>
        <div className="row">
          {people.length > 0 && <AddRelation />}
          <button className="primary" onClick={() => edit({ kind: 'person' })}>
            <Plus size={17} /> 新建联系人
          </button>
        </div>
      </div>
      <div className="work-sheet" data-lens="">
      <div className="people-toolbar">
        <LiquidTabs className="tabs people-tabs" role="group" aria-label="人脉视图">
          <button aria-pressed={!graph} className={!graph ? 'chosen' : ''} onClick={() => setGraph(false)}>
            <List size={16} /> 联系人列表
          </button>
          <button aria-pressed={graph} className={graph ? 'chosen' : ''} onClick={() => setGraph(true)}>
            <Network size={16} /> 关系图
          </button>
        </LiquidTabs>
        <div className="people-tools" role="group" aria-label="人脉管理">
          <button onClick={() => edit({ special: 'birthdays' })}>
            <Cake size={15} />
            生日提醒
            {!!data.birthdays?.length && <span className="count">{data.birthdays.length}</span>}
          </button>
          <button onClick={() => edit({ special: 'relationTypes' })}>
            <Tags size={15} /> 关系类型
          </button>
          <button className="people-manage-fields" onClick={() => edit({ special: 'personFields' })}>
            <SlidersHorizontal size={15} /> 字段管理
          </button>
        </div>
      </div>
      {people.length > 0 && (
        <div className="filters people-filters">
          <div className="searchbox">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索联系人"
              value={query}
              placeholder="搜索姓名、组织、联系方式或补充信息"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <select
            aria-label="筛选关系"
            value={selected}
            onChange={(e) => {
              const name = e.target.value
              setFilter(relations.find((r) => r.title === name)?.typeId || name)
            }}
          >
            <option value="">全部关系</option>
            {types.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
          <small aria-live="polite">{matched.length} 位联系人</small>
        </div>
      )}
      <div className="people-view">
        {!people.length ? (
          <Empty>
            <UsersRound size={28} />
            <p>先新建一位联系人，再记录你们的关系。</p>
          </Empty>
        ) : !matched.length ? (
          <Empty>
            <p>没有符合条件的联系人。</p>
            <button
              className="link"
              onClick={() => {
                setFilter('')
                setQuery('')
              }}
            >
              清除筛选
            </button>
          </Empty>
        ) : graph ? (
          <PeopleGraph
            initialSelection={peopleView.selection}
            onSelect={(selection) => update({ selection })}
            people={people.filter((p) => nodes.has(p.id))}
            relations={shownEdges}
            preferredId={matched.length === 1 ? matched[0].id : undefined}
          />
        ) : (
          <PersonList people={matched} relations={shownEdges} code={book.code} />
        )}
      </div>
      </div>
    </>
  )
}

function ContactInfo({ person }) {
  const { toast } = useStack()
  const details = contactFields.filter(([key]) => person[key])
  async function copy(value, label) {
    try {
      await navigator.clipboard.writeText(value)
      toast('已复制' + label)
    } catch {
      toast('无法访问剪贴板，请选中文字复制。')
    }
  }
  return (
    <section className="person-info">
      <h2>联系方式</h2>
      {!details.length && <p className="meta">尚未填写联系方式。</p>}
      {details.map(([key, label, Icon]) => (
        <div key={key} className="person-contact">
          <Icon size={16} />
          <div>
            <small>{label}</small>
            <p>{person[key]}</p>
          </div>
          <button className="icon" aria-label={'复制' + label} onClick={() => copy(person[key], label)}>
            <Copy size={15} />
          </button>
        </div>
      ))}
      <PersonFields key={person.id} fields={person.customFields} copy={copy} />
      {person.description && (
        <>
          <h2>备注</h2>
          <p className="person-notes">{person.description}</p>
        </>
      )}
    </section>
  )
}

function PersonDetail({ id, book }) {
  const { edit, open } = useStack()
  const person = book.byId.get(id)
  const edges = book.relations.filter((r) => connected(r, id))
  return (
    <div className="person-detail">
      <button className="subtle back" onClick={() => go('people')}>
        <ArrowLeft size={15} /> 所有联系人
      </button>
      {!person ? (
        <Empty>找不到这位联系人。已移入回收站的联系人可在回收站中恢复。</Empty>
      ) : (
        <>
          <div className="person-header">
            <Portrait person={person} />
            <div>
              <h1>{person.title}</h1>
              {work(person) && <p>{work(person)}</p>}
              {book.code(person) && <small>联系人编号 · {book.code(person)}</small>}
            </div>
            <button className="outline" onClick={() => edit(person)}>
              <Pencil size={15} /> 编辑联系人
            </button>
          </div>
          <div className="nr-flow">
            <NoteClip
              folder="人脉"
              title={person.title + ' 拜访记录'}
              route={'people/' + id}
              content={'# ' + person.title + ' · 拜访记录\n\n## 交流内容\n\n## 后续跟进\n\n- [ ] '}
              label="写拜访笔记"
            />
            <RelatedNotes route={'people/' + id} />
          </div>
          <div className="person-columns">
            <ContactInfo person={person} />
            <section className="person-relations">
              <div className="line">
                <h2>
                  关系 <span className="count">{edges.length}</span>
                </h2>
                <AddRelation id={id} />
              </div>
              {!edges.length && (
                <p className="meta">可以添加你与这位联系人的关系，也可以关联另一位联系人。</p>
              )}
              {edges.map((r) => {
                const other = book.byId.get(counterpart(r, id))
                const identity = (
                  <>
                    <Portrait person={other} />
                    <Identity person={other} code={other && book.code(other)} />
                  </>
                )
                return (
                  <div className="relation-row" data-id={r.id} key={r.id}>
                    {other ? (
                      <button className="relation-person" onClick={() => open(other.id)}>
                        {identity}
                        <ChevronRight size={15} />
                      </button>
                    ) : (
                      <div className="relation-person">{identity}</div>
                    )}
                    <span className="tag">{r.title}</span>
                    <button className="icon" aria-label={'编辑关系 ' + r.title} onClick={() => open(r.id)}>
                      <Pencil size={16} />
                    </button>
                    {r.description && <p className="person-notes">{r.description}</p>}
                  </div>
                )
              })}
            </section>
          </div>
        </>
      )}
    </div>
  )
}

export function People({ id }) {
  const { live } = useStack()
  const book = directory(live)
  return (
    <>
      {id && <PersonDetail id={id} book={book} />}
      <div hidden={!!id}>
        <PeopleBrowser book={book} />
      </div>
    </>
  )
}

export function PeopleEditor({ record, onClose }) {
  const { live, write, data, refresh, toast } = useStack()
  const { people, code, byId } = directory(live)
  const relation = record.kind === 'relation'
  const keys = relation
    ? ['fromId', 'toId', 'title', 'description']
    : ['title', ...personFields.map(([k]) => k), 'description']
  const [form, setForm] = useState(() => Object.fromEntries(keys.map((k) => [k, record[k] ?? ''])))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [more, setMore] = useState([])
  // Preserve the identity and version the user saw when opening this editor.
  const [types] = useState(() => data.relationTypes || [])
  const selected = relation && matchRelationType(types, form.title)
  const blocked =
    selected?.archived &&
    (record.typeId !== selected.id || (record.fromId || '') !== form.fromId || record.toId !== form.toId)
  const labelFor = (p) => [displayName(p), code(p), work(p)].filter(Boolean).join(' · ')
  const summaryName = (id) => {
    const person = byId.get(id)
    return person ? [displayName(person), code(person)].filter(Boolean).join(' · ') : '未选择'
  }
  const otherPeople = relation && people.filter((p) => p.id !== form.fromId && p.id !== form.toId)
  const fieldDraft = useRef(null)
  const bind = (key) => ({
    value: form[key],
    onChange: (e) => {
      setError('')
      setForm({ ...form, [key]: e.target.value })
    },
  })
  const self = relation && !!form.fromId && form.fromId === form.toId
  const sameName = !relation && people.some((p) => p.title === form.title.trim() && p.id !== record.id)
  const title = relation ? (record.id ? '编辑关系' : '添加关系') : record.id ? '编辑联系人' : '新建联系人'
  async function submit(op) {
    if (saving) return
    const changes = {}
    if (op !== 'delete') {
      if (!form.title.trim()) return setError(relation ? '请填写关系名称。' : '请填写姓名。')
      if (self || blocked) return
      for (const key of keys) {
        const value = key === 'fromId' ? form[key] || null : form[key].trim()
        if (!record.id || value !== record[key]) changes[key] = value
      }
      if (!relation) {
        const updates = fieldDraft.current.changes()
        if (!updates) return
        if (updates.length) changes.customFields = updates
      }
      if (!Object.keys(changes).length) return onClose()
      if (selected) {
        changes.typeId = selected.id
        changes.typeVersion = selected.version
      }
    }
    setSaving(true)
    setError('')
    try {
      if (relation && op === 'create' && more.length) {
        const { toId, ...shared } = changes
        const { records } = await api('relations', { ...shared, toIds: [toId, ...more] })
        await refresh()
        toast('已添加 ' + records.length + ' 条关系')
      } else await write(record, op, changes)
      onClose()
      if (op === 'delete' && !relation) go('people')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal title={title} onClose={() => !saving && onClose()}>
      <EditorForm
        className="editor people-editor"
        onSubmit={(e) => {
          e.preventDefault()
          submit(record.id ? 'update' : 'create')
        }}
        error={error}
        actions={
          <>
            {record.id && (
              <button
                type="button"
                className="danger quiet left"
                disabled={saving}
                onClick={() => submit('delete')}
              >
                <Trash2 size={15} /> 移入回收站
              </button>
            )}
            <button type="button" className="outline" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={saving || self || blocked}>
              {saving && <Busy />}保存
            </button>
          </>
        }
      >
        {relation ? (
          <>
            <div className="field-grid">
              {['fromId', 'toId'].map((key, index) => {
                const label = index ? '另一方' : '一方'
                return (
                  <label key={key}>
                    {label}
                    <select aria-label={label} required={!!index} {...bind(key)}>
                      <option value="">{index ? '请选择联系人' : '我'}</option>
                      {people.map((p) => (
                        <option key={p.id} value={p.id} disabled={more.includes(p.id)}>
                          {labelFor(p)}
                        </option>
                      ))}
                    </select>
                  </label>
                )
              })}
            </div>
            {self && (
              <div role="alert" className="warning">
                请选择两位不同的联系人。
              </div>
            )}
            {!record.id && (form.toId || more.length > 0) && otherPeople.length > 0 && (
              <ExtraContacts
                people={otherPeople}
                label={labelFor}
                selected={more}
                change={(ids) => {
                  setError('')
                  setMore(ids)
                }}
              />
            )}
            {more.length > 0 && (
              <p className="notice relation-summary">
                {form.fromId ? summaryName(form.fromId) : '我'} 分别与{' '}
                {[form.toId, ...more].map(summaryName).join('、')} 建立关系，共 {more.length + 1}{' '}
                条。每条使用相同的类型和备注。
              </p>
            )}
            <RelationPicker
              types={types}
              text={form.title}
              current={record.typeId}
              blocked={blocked}
              select={(name) => {
                setError('')
                setForm({ ...form, title: name })
              }}
            />
          </>
        ) : (
          <>
            <label>
              姓名
              <input data-focus required maxLength={100} {...bind('title')} />
            </label>
            {sameName && <p className="notice">已有同名联系人，可通过组织、职位或联系方式区分。</p>}
            <div className="field-grid">
              {personFields.map(([key, name, , mode]) => (
                <label key={key}>
                  {name}
                  <input inputMode={mode} maxLength={200} {...bind(key)} />
                </label>
              ))}
            </div>
          </>
        )}
        {!relation && <PersonFieldEditor ref={fieldDraft} initial={record.customFields} />}
        <label>
          备注
          <textarea aria-label="备注" rows={3} maxLength={4000} {...bind('description')} />
        </label>
        {record.id && (
          <p className="hint">
            {relation
              ? '移入回收站只移除这条关系，联系人会保留。'
              : '移入回收站会隐藏相关关系，恢复联系人后可重新查看。'}
          </p>
        )}
      </EditorForm>
    </Modal>
  )
}
