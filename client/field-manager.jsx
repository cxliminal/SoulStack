import React, { useEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, Pencil, Plus, Search, Trash2, SlidersHorizontal } from 'lucide-react'
import {
  defaultFieldType,
  fieldTypes,
  fieldKey,
  fieldNameError,
  normalizeFieldName,
} from '../shared/person-fields.mjs'
import { FieldType, PresetOptions, optionsFrom, isChoice } from './typed-fields'
import { api, Busy, useStack } from './common'
import { Modal } from './page-shell'
import './field-manager.css'

function FieldRow({ field, busy, start, save }) {
  const { name, archived, usageCount, trashedCount } = field
  const toggle = archived ? '启用' : '停用'
  const Icon = archived ? ArchiveRestore : Archive
  return (
    <div className="field-manager-row">
      <div>
        <strong>{name}</strong>
        <p className="meta">
          <span>
            {fieldTypes[field.type] || '文本'}
            {isChoice(field.type) && ' · ' + (field.options?.length || 0) + ' 项'}
          </span>
          {archived && <span>已停用 · </span>}
          {usageCount ? usageCount + ' 人使用' : '未使用'}
          {!!trashedCount && '（含回收站 ' + trashedCount + ' 人）'}
        </p>
      </div>
      <div className="field-manager-tools">
        <button
          className="subtle"
          disabled={busy}
          aria-label={'配置 ' + name}
          title="字段类型与预设选项"
          onClick={() => start('configure', field)}
        >
          <SlidersHorizontal size={16} />
          配置
        </button>
        <button
          className="icon"
          disabled={busy}
          aria-label={'重命名 ' + name}
          title="重命名"
          onClick={() => start('rename', field)}
        >
          <Pencil size={16} />
        </button>
        <button
          className="subtle"
          disabled={busy}
          aria-label={toggle + ' ' + name}
          onClick={() => save(archived ? 'restore' : 'archive', field)}
        >
          <Icon size={16} />
          {toggle}
        </button>
        <button
          className="icon danger"
          disabled={busy || !!usageCount}
          aria-label={'删除 ' + name}
          title={usageCount ? '已有联系人填写，只能停用' : '删除字段'}
          onClick={() => start('delete', field)}
        >
          <Trash2 size={16} />
        </button>
      </div>
    </div>
  )
}

export function FieldManager({ onClose, initialName = '', embedded = false }) {
  const { data, refresh } = useStack()
  const fields = data.personFields || []
  const [query, setQuery] = useState(initialName)
  const [draft, setDraft] = useState('')
  const [choice, setChoice] = useState(null)
  const [presets, setPresets] = useState('')
  const type = choice || defaultFieldType(draft)
  const [editing, setEditing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const createInput = useRef(null)
  const list = useRef(null)
  const term = fieldKey(query)
  const filtered = fields.filter((f) => fieldKey(f.name).includes(term))
  // Another window may change the field while a confirmation is open.
  useEffect(() => {
    if (!editing || busy) return
    const current = fields.find((f) => f.id === editing.field.id)
    if (current?.version !== editing.field.version || (editing.op === 'delete' && current.usageCount)) {
      setEditing(null)
      setError('字段已变化，请核对后重试。')
    }
  }, [fields, editing, busy])
  function start(op, field) {
    setEditing(
      op
        ? {
            op,
            field,
            name: field.name,
            type: field.type || 'text',
            presets: (field.options || []).join('、'),
          }
        : null,
    )
    setMessage('')
    setError('')
  }
  async function save(op, field, input) {
    if (busy) return
    const payload = { op }
    if (field) Object.assign(payload, { id: field.id, version: field.version })
    if (op === 'delete') payload.confirm = field.id
    if (op === 'create' || op === 'configure') {
      payload.type = field ? editing.type : type
      if (isChoice(payload.type)) {
        payload.options = optionsFrom(field ? editing.presets : presets)
        if (payload.options.some((v) => v.length > 80)) return setError('每个选项最多 80 个字符。')
      }
    }
    if (op === 'create' || op === 'rename') {
      const problem = fieldNameError(input)
      if (problem) return setError(problem)
      payload.name = normalizeFieldName(input)
      const duplicate = fields.find((f) => f.id !== field?.id && fieldKey(f.name) === fieldKey(input))
      if (duplicate)
        return setError(
          duplicate.archived ? '同名字段已停用，请直接启用。' : '同名字段已存在，可直接在联系人中使用。',
        )
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await api('person-fields', payload)
      await refresh()
      setEditing(null)
      const action = {
        create: '已新建',
        configure: '已更新',
        rename: '已重命名为',
        archive: '已停用',
        restore: '已启用',
        delete: '已删除',
      }[op]
      setMessage(action + '「' + (payload.name || field.name) + '」')
      if (op === 'create') {
        setDraft('')
        setChoice(null)
        setPresets('')
        setQuery('')
        list.current?.scrollTo(0, 0)
        requestAnimationFrame(() => createInput.current?.focus())
      }
      if (op === 'rename' && query) setQuery(payload.name)
    } catch (err) {
      setError(err.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  const selected = editing?.field
  const renaming = editing?.op === 'rename'
  const configuring = editing?.op === 'configure'
  const allPeople = (data.records || []).filter((r) => r.kind === 'person' && !r.deletedAt)
  const activeFieldCount = fields.filter((f) => !f.archived).length
  const archivedFieldCount = fields.filter((f) => f.archived).length

  return (
    <Modal
      className="field-manager"
      title="人脉自定义字段工作台"
      subtitle="统一设计联系人档案的自定义属性、数据类型与预设选项，停用字段保留历史值"
      embedded={embedded}
      card={false}
      onClose={() => !busy && onClose()}
    >
      <div className="sp-kpi-grid cols-3">
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">启用字段</span>
          <strong className="sp-kpi-value accent">{activeFieldCount}</strong>
          <span className="sp-kpi-sub">已停用 {archivedFieldCount} 个</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">覆盖人脉总量</span>
          <strong className="sp-kpi-value ok">{allPeople.length}</strong>
          <span className="sp-kpi-sub">所有联系人共享字段结构</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">隐私隔离承诺</span>
          <strong className="sp-kpi-value" style={{ fontSize: 16, marginTop: 6 }}>默认不入 AI</strong>
          <span className="sp-kpi-sub">仅点名查询单个属性时回传</span>
        </div>
      </div>

      <div className="sp-two-col">
        <div className="soul-page-card">
          <p className="field-manager-help">所有联系人共用字段名，每个人单独填写内容。停用后保留已有内容。</p>
      {!editing && (
        <form
          className="field-manager-form"
          onSubmit={(e) => {
            e.preventDefault()
            save('create', null, draft)
          }}
        >
          <input
            data-focus
            ref={createInput}
            aria-label="新字段名称"
            placeholder="新字段名称，如生日、家乡"
            disabled={busy || !!editing}
            value={draft}
            maxLength={80}
            onChange={(e) => {
              setDraft(e.target.value)
              setError('')
              setMessage('')
            }}
          />
          <FieldType type={type} disabled={busy} onChange={setChoice} />
          {isChoice(type) && <PresetOptions text={presets} onChange={setPresets} disabled={busy} />}
          <button className="primary" disabled={busy || !!editing || !draft.trim()}>
            <Plus size={16} />
            新建字段
          </button>
        </form>
      )}
      {!!fields.length && (
        <div className="field-manager-filter">
          <div className="searchbox">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索字段"
              placeholder="搜索字段"
              value={query}
              disabled={busy || !!editing}
              onChange={(e) => {
                setQuery(e.target.value)
                setError('')
                setMessage('')
              }}
            />
          </div>
          <span className="meta">
            {query && filtered.length + ' / '}
            {fields.length} 个字段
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
        {filtered.map((field) =>
          field.id !== selected?.id ? (
            <FieldRow key={field.id} field={field} busy={busy || !!editing} start={start} save={save} />
          ) : (
            <form
              key={field.id}
              className="field-manager-edit"
              onSubmit={(e) => {
                e.preventDefault()
                save(editing.op, selected, editing.name)
              }}
            >
              {configuring ? (
                <>
                  <strong>配置「{selected.name}」</strong>
                  <FieldType
                    type={editing.type}
                    disabled={busy}
                    onChange={(value) => {
                      setEditing({ ...editing, type: value })
                      setError('')
                    }}
                  />
                  {isChoice(editing.type) && (
                    <PresetOptions
                      text={editing.presets}
                      disabled={busy}
                      onChange={(text) => {
                        setEditing({ ...editing, presets: text })
                        setError('')
                      }}
                    />
                  )}
                  {!!field.usageCount && (
                    <small>会同步到 {field.usageCount} 位联系人。如果已有内容无法转换，会保留原设置。</small>
                  )}
                  {!!field.usageCount && selected.type === 'birthday' && editing.type !== 'birthday' && (
                    <p className="warning">保存后将停止这个字段的生日提醒，并清除已设的自定义提醒时间。</p>
                  )}
                  {!!field.usageCount && selected.type !== 'birthday' && editing.type === 'birthday' && (
                    <p className="notice">字段启用时，已填写的日期会跟随默认生日提醒设置。</p>
                  )}
                </>
              ) : renaming ? (
                <>
                  <p>
                    重命名「{selected.name}」
                    {field.usageCount ? '将同步到 ' + field.usageCount + ' 位联系人，已填内容保持不变。' : ''}
                  </p>
                  <input
                    aria-label="字段名称"
                    autoFocus
                    disabled={busy}
                    value={editing.name}
                    maxLength={80}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => {
                      setEditing({ ...editing, name: e.target.value })
                      setError('')
                    }}
                  />
                </>
              ) : (
                <p>永久删除未使用的字段「{selected.name}」？此操作无法撤销。</p>
              )}
              <div className="row">
                <button type="button" className="outline" disabled={busy} onClick={() => start(null)}>
                  取消
                </button>
                <button
                  className={renaming || configuring ? 'primary' : 'destruct'}
                  disabled={
                    busy ||
                    (configuring &&
                      editing.type === selected.type &&
                      (!isChoice(editing.type) ||
                        JSON.stringify(optionsFrom(editing.presets)) ===
                          JSON.stringify(selected.options || []))) ||
                    (renaming && (!editing.name.trim() || normalizeFieldName(editing.name) === selected.name))
                  }
                >
                  {busy && <Busy />}
                  {renaming || configuring ? '保存' : '确认删除'}
                </button>
              </div>
            </form>
          ),
        )}
        {!filtered.length && (
          <p className="meta">
            {fields.length ? '没有匹配的字段。' : '也可以在编辑联系人时添加第一个字段。'}
          </p>
        )}
      </div>
        </div>

        <div className="soul-page-card">
          <div className="sp-section-head">
            <h3>字段填写覆盖率</h3>
          </div>
          {fields.length ? (
            <div className="sp-info-list">
              {fields.slice(0, 12).map((f) => {
                const filled = f.usageCount || 0
                const pct = allPeople.length ? Math.round((filled / allPeople.length) * 100) : 0
                return (
                  <div key={f.id} className="sp-info-row">
                    <div>
                      <strong>{f.name}</strong>
                      <div className="meta">已填写 {filled} 人</div>
                    </div>
                    <span className="sp-pill purple">{pct}%</span>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="meta">创建第一个自定义字段（如生日、家乡、行业、偏好）后可在此追踪填写覆盖率。</p>
          )}
        </div>
      </div>
    </Modal>
  )
}
