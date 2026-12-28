import React, { useRef, useState } from 'react'
import { Archive, ArchiveRestore, Check, ChevronDown, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { api, Busy, useStack } from './common'
import { Modal } from './page-shell'
import './field-manager.css'
import './relation-types.css'

const normalize = (s) => s.normalize('NFKC').trim()
const key = (s) => normalize(s).toLowerCase()
export const matchRelationType = (types, text) => types.find((t) => key(t.name) === key(text))

export function RelationPicker({ types, text, select, current, blocked }) {
  const chosen = matchRelationType(types, text)
  const matches = types.filter((t) => !t.archived && (chosen || key(t.name).includes(key(text))))
  return (
    <section className="relation-picker">
      <label>
        关系名称
        <input
          data-focus
          required
          maxLength={60}
          aria-label="关系名称"
          placeholder="选择已有类型，或输入新名称"
          value={text}
          onChange={(e) => select(e.target.value)}
        />
      </label>
      {matches.length > 0 && (
        <div className="relation-choices" role="group" aria-label="已有关系类型">
          {matches.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-label={'使用类型 ' + t.name}
              aria-pressed={chosen === t}
              onClick={() => select(t.name)}
            >
              {chosen === t && <Check size={14} />}
              <span>{t.name}</span>
            </button>
          ))}
        </div>
      )}
      {blocked ? (
        <p className="warning" role="alert">
          该关系类型已停用。请先启用，或选用其他类型。
        </p>
      ) : (
        <p className="hint" role="status">
          {chosen?.archived
            ? '该类型已停用，仍可编辑这条关系的备注。'
            : chosen
              ? current && current !== chosen.id
                ? '只修改这条关系，其他人的关系保持不变。'
                : '将使用已有关系类型。'
              : text.trim()
                ? '保存时将新建此类型，其他联系人也可使用。'
                : '例如夫妻、父子、配偶、同事、合伙人。'}
        </p>
      )}
    </section>
  )
}

export function ExtraContacts({ people, label, selected, change }) {
  const [query, setQuery] = useState('')
  const matching = people.filter((p) => key(label(p)).includes(key(query)))
  return (
    <details className="relation-extra">
      <summary>
        <Plus size={15} />
        继续关联联系人{selected.length > 0 && <b>已加 {selected.length} 位</b>}
        <ChevronDown size={15} />
      </summary>
      {people.length > 5 && (
        <input
          type="search"
          aria-label="查找关联人"
          placeholder="搜索姓名或组织"
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault()
          }}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="relation-options">
        {matching.map((p) => (
          <label key={p.id}>
            <input
              type="checkbox"
              aria-label={'同时关联 ' + label(p)}
              checked={selected.includes(p.id)}
              onChange={(e) =>
                change(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))
              }
            />
            <span>{label(p)}</span>
          </label>
        ))}
        {!matching.length && <p className="hint">没有匹配的联系人。</p>}
      </div>
    </details>
  )
}

export function RelationTypeManager({ onClose, initialName = '', embedded = false }) {
  const { data, refresh } = useStack()
  const types = data.relationTypes || []
  const [query, setQuery] = useState(initialName)
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const list = useRef(null)
  const input = useRef(null)
  const filtered = types.filter((t) => key(t.name).includes(key(query)))
  const renaming = editing?.op === 'rename'
  function reset() {
    setMessage('')
    setError('')
  }
  function start(op, type) {
    reset()
    setEditing(type ? { op, type, name: type.name } : null)
  }
  async function save(op, type, text) {
    if (busy) return
    reset()
    const payload = { op }
    if (type) Object.assign(payload, { id: type.id, version: type.version })
    if (op === 'delete') payload.confirm = type.id
    if (op === 'rename' || op === 'create') {
      const name = normalize(text)
      if (!name || name.length > 60) return setError('请填写 1 到 60 个字符的关系名称。')
      const duplicate = matchRelationType(types, name)
      if (duplicate && duplicate.id !== type?.id)
        return setError(duplicate.archived ? '同名类型已停用，可直接启用。' : '同名关系类型已存在。')
      payload.name = name
    }
    setBusy(true)
    try {
      await api('relation-types', payload)
      await refresh()
      setEditing(null)
      const success = {
        create: '已新建',
        rename: '已重命名为',
        delete: '已删除',
        archive: '已停用',
        restore: '已启用',
      }
      setMessage(success[op] + '「' + (payload.name || type.name) + '」')
      if (op === 'create') {
        setDraft('')
        setQuery('')
        list.current?.scrollTo(0, 0)
        requestAnimationFrame(() => input.current?.focus())
      } else if (op === 'rename' && query) setQuery(payload.name)
    } catch (err) {
      setError(err.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  const locked = busy || !!editing
  const totalLinks = types.reduce((s, t) => s + (t.usageCount || 0), 0)
  const topTypes = [...types].sort((a, b) => (b.usageCount || 0) - (a.usageCount || 0)).slice(0, 8)

  return (
    <Modal
      className="field-manager relation-types"
      title="人脉关系类型工作台"
      subtitle="统一维护人脉图谱中的关系标签，支持停用归档并保留既有关系连线"
      embedded={embedded}
      card={false}
      onClose={() => !busy && onClose()}
    >
      <div className="sp-kpi-grid cols-3">
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">关系类型总数</span>
          <strong className="sp-kpi-value accent">{types.length}</strong>
          <span className="sp-kpi-sub">启用中 {types.filter((t) => !t.archived).length} 个</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">已建立关系连线</span>
          <strong className="sp-kpi-value ok">{totalLinks}</strong>
          <span className="sp-kpi-sub">用于人脉图谱可视化</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">高频关系</span>
          <strong className="sp-kpi-value" style={{ fontSize: 18, marginTop: 4 }}>{topTypes[0]?.name || '—'}</strong>
          <span className="sp-kpi-sub">{topTypes[0] ? `${topTypes[0].usageCount || 0} 条关系` : '暂无记录'}</span>
        </div>
      </div>

      <div className="sp-two-col">
        <div className="soul-page-card">
          <p className="field-manager-help">关系类型可复用，停用后保留已有关系。</p>
      <form
        className="field-manager-form"
        onSubmit={(e) => {
          e.preventDefault()
          save('create', null, draft)
        }}
      >
        <input
          ref={input}
          data-focus
          aria-label="新关系类型"
          placeholder="例如夫妻、父子、同事"
          maxLength={60}
          disabled={locked}
          value={draft}
          onChange={(e) => {
            reset()
            setDraft(e.target.value)
          }}
        />
        <button className="primary" disabled={locked || !draft.trim()}>
          <Plus size={16} />
          新建类型
        </button>
      </form>
      {!!types.length && (
        <div className="field-manager-filter">
          <div className="searchbox">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索关系类型"
              placeholder="搜索关系类型"
              disabled={locked}
              value={query}
              onChange={(e) => {
                reset()
                setQuery(e.target.value)
              }}
            />
          </div>
          <span className="meta">
            {query && filtered.length + ' / '}
            {types.length} 个类型
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="field-manager-success">
          {message}
        </p>
      )}
      <div ref={list} className="field-manager-list">
        {filtered.map((t) => {
          const toggle = t.archived ? '启用' : '停用'
          const Icon = t.archived ? ArchiveRestore : Archive
          if (editing?.type.id === t.id)
            return (
              <form
                className="field-manager-edit"
                key={t.id}
                onSubmit={(e) => {
                  e.preventDefault()
                  save(editing.op, editing.type, editing.name)
                }}
              >
                {renaming ? (
                  <>
                    <p>
                      重命名「{t.name}」
                      {t.usageCount ? '将同步修改 ' + t.usageCount + ' 条关系，历史回执保留原名。' : ''}
                    </p>
                    <input
                      aria-label="关系类型名称"
                      autoFocus
                      maxLength={60}
                      disabled={busy}
                      value={editing.name}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => {
                        reset()
                        setEditing({ ...editing, name: e.target.value })
                      }}
                    />
                  </>
                ) : (
                  <p>永久删除未使用的关系类型「{t.name}」？此操作无法撤销。</p>
                )}
                <div className="row">
                  <button type="button" className="outline" disabled={busy} onClick={() => start()}>
                    取消
                  </button>
                  <button
                    className={renaming ? 'primary' : 'destruct'}
                    disabled={
                      busy ||
                      (renaming && (!editing.name.trim() || normalize(editing.name) === editing.type.name))
                    }
                  >
                    {busy && <Busy />}
                    {renaming ? '保存' : '确认删除'}
                  </button>
                </div>
              </form>
            )
          return (
            <div key={t.id} className="field-manager-row">
              <div>
                <strong>{t.name}</strong>
                <p className="meta">
                  {t.archived && '已停用 · '}
                  {t.usageCount ? t.usageCount + ' 条关系' : '未使用'}
                  {!!t.trashedCount && '（含回收站 ' + t.trashedCount + ' 条）'}
                </p>
              </div>
              <div className="field-manager-tools">
                <button
                  className="icon"
                  aria-label={'重命名 ' + t.name}
                  title="重命名"
                  disabled={locked}
                  onClick={() => start('rename', t)}
                >
                  <Pencil size={16} />
                </button>
                <button
                  className="subtle"
                  aria-label={toggle + ' ' + t.name}
                  disabled={locked}
                  onClick={() => save(t.archived ? 'restore' : 'archive', t)}
                >
                  <Icon size={16} />
                  {toggle}
                </button>
                <button
                  className="icon danger"
                  aria-label={'删除 ' + t.name}
                  title={t.usageCount ? '已有关系使用，只能停用' : '删除类型'}
                  disabled={locked || !!t.usageCount}
                  onClick={() => start('delete', t)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          )
        })}
        {!filtered.length && (
          <p className="meta">
            {types.length ? '没有匹配的关系类型。' : '也可以在添加关系时直接输入新名称。'}
          </p>
        )}
      </div>
        </div>

        <div className="soul-page-card">
          <div className="sp-section-head">
            <h3>高频关系分布</h3>
          </div>
          {topTypes.length ? (
            <div className="sp-info-list">
              {topTypes.map((t) => (
                <div key={t.id} className="sp-info-row">
                  <strong>{t.name}</strong>
                  <span className="sp-pill purple">{t.usageCount || 0} 条连线</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="meta">添加联系人关系后可在此查看高频分布。</p>
          )}
        </div>
      </div>
    </Modal>
  )
}
