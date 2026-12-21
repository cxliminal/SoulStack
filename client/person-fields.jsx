import React, { useImperativeHandle, useRef, useState } from 'react'
import { Copy, Plus, Search, Trash2, Undo2, X } from 'lucide-react'
import {
  defaultFieldType,
  fieldTypes,
  fieldKey,
  fieldNameError,
  fieldValueError,
  normalizeFieldName,
} from '../shared/person-fields.mjs'
import {
  FieldType,
  PresetOptions,
  TypedInput,
  TypedValue,
  typedDraft,
  alertError,
  optionsFrom,
  isChoice,
} from './typed-fields'
import { useStack } from './common'
import './person-fields.css'

function FieldSearch({ label, placeholder, value, onChange }) {
  return (
    <div className="searchbox">
      <Search size={15} />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') e.preventDefault()
          if (e.key === 'Escape' && value) {
            e.preventDefault()
            onChange('')
          }
        }}
      />
    </div>
  )
}

export function PersonFields({ fields, copy }) {
  const [query, setQuery] = useState('')
  if (!fields?.length) return null
  const term = fields.length >= 4 ? fieldKey(query) : ''
  const shown = term ? fields.filter((f) => fieldKey(f.name + ' ' + f.value).includes(term)) : fields
  return (
    <section className="person-fields">
      <h2>
        补充信息 <span className="count">{fields.length}</span>
      </h2>
      {fields.length >= 4 && (
        <FieldSearch label="搜索补充信息" placeholder="查找字段名或内容" value={query} onChange={setQuery} />
      )}
      <div className="person-fields-body">
        {shown.map((field) => (
          <div key={field.fieldId} data-name={field.name} className="person-field-value">
            <div>
              <small>
                {field.name}
                {field.archived && ' · 已停用'}
              </small>
              <TypedValue field={field} />
            </div>
            <button
              className="icon"
              aria-label={'复制' + field.name}
              onClick={() => copy(field.value, field.name)}
            >
              <Copy size={15} />
            </button>
          </div>
        ))}
        {!shown.length && <p className="meta">没有匹配的补充信息。</p>}
      </div>
    </section>
  )
}

function FieldPicker({ query, setQuery, rows, onChoose, onClose, inputRef }) {
  const { data } = useStack()
  const catalog = data.personFields || []
  const name = normalizeFieldName(query)
  const key = fieldKey(name)
  const existing = rows.find((f) => fieldKey(f.name) === key)
  const exact = catalog.find((f) => fieldKey(f.name) === key)
  const used = new Set(rows.map((row) => fieldKey(row.name)))
  const choices = catalog
    .filter((f) => !f.archived && !used.has(fieldKey(f.name)) && fieldKey(f.name).includes(key))
    .sort((a, b) => Number(b === exact) - Number(a === exact) || b.usageCount - a.usageCount)
  const error = query && !existing && !exact ? fieldNameError(query) : ''
  const create = !!name && !error && !existing && !exact
  const [override, setType] = useState(null)
  const [presets, setPresets] = useState('')
  const type = override || defaultFieldType(name)
  const choicesForNew = isChoice(type) ? optionsFrom(presets) : []
  const invalidOption = choicesForNew.some((v) => v.length > 80)
  const addNew = () => !invalidOption && onChoose({ name, type, options: choicesForNew })
  const options = useRef(null)
  function navigate(e) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'Enter' && e.target === inputRef.current) {
      e.preventDefault()
      if (existing) onChoose(existing)
      else if (exact && !exact.archived) onChoose(exact)
      else if (create) addNew()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [inputRef.current, ...options.current.querySelectorAll('button')]
      const index = items.indexOf(e.target)
      if (index < 0) return
      e.preventDefault()
      items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
    }
  }
  return (
    <div className="person-field-picker" onKeyDown={navigate}>
      <div className="row">
        <input
          ref={inputRef}
          autoFocus
          aria-label="字段名称"
          placeholder="搜索或输入新字段名，如生日"
          maxLength={80}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" className="icon" aria-label="取消添加" onClick={onClose}>
          <X size={17} />
        </button>
      </div>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {exact?.archived && !existing && <p className="hint">这个字段已停用，可在字段管理中重新启用。</p>}
      {create && (
        <div className="inline-field-config">
          <label>
            字段类型 <FieldType type={type} onChange={setType} />
          </label>
          {isChoice(type) && <PresetOptions text={presets} onChange={setPresets} />}
          {invalidOption && <p className="warning">每个预设选项最多 80 个字符。</p>}
        </div>
      )}
      <div ref={options} className="person-field-options">
        {existing && (
          <button type="button" onClick={() => onChoose(existing)}>
            <span>{existing.name}</span>
            <small>{existing.removed ? '撤销移除' : '已添加，前往填写'}</small>
          </button>
        )}
        {create && (
          <button
            className="link"
            type="button"
            aria-label="新建字段"
            disabled={invalidOption}
            onClick={addNew}
          >
            <Plus size={15} /> 新建字段「{name}」
          </button>
        )}
        {choices.map((field) => (
          <button
            type="button"
            key={field.id}
            aria-label={'使用字段 ' + field.name}
            onClick={() => onChoose(field)}
          >
            <span>{field.name}</span>
            <small>
              {fieldTypes[field.type] || '文本'}
              {field.usageCount ? ' · ' + field.usageCount + ' 人使用' : ''}
            </small>
          </button>
        ))}
      </div>
      {!query && !choices.length && <p className="hint">输入新的字段名称，保存联系人时会一起新建。</p>}
    </div>
  )
}

export function PersonFieldEditor({ ref, initial = [] }) {
  const { data } = useStack()
  const [rows, setRows] = useState(() => {
    const definitions = new Map((data.personFields || []).map((f) => [f.id, f]))
    return initial.map((field) => {
      const definition = definitions.get(field.fieldId)
      return typedDraft(
        { ...field, type: field.type || definition?.type, options: definition?.options || [] },
        data.birthdayDefaults,
      )
    })
  })
  const [query, setQuery] = useState('')
  const [picker, setPicker] = useState(null)
  const [error, setError] = useState('')
  const inputs = useRef(new Map())
  const addButton = useRef(null)
  const pickerInput = useRef(null)
  const term = rows.length >= 4 ? fieldKey(query) : ''
  const visible = term ? rows.filter((row) => fieldKey(row.name).includes(term)) : rows

  function change(row, patch) {
    setRows((current) => current.map((f) => (f === row ? { ...f, ...patch } : f)))
    setError('')
  }
  function focus(name) {
    setQuery('')
    setPicker(null)
    requestAnimationFrame(() => inputs.current.get(name)?.querySelector('input,select,textarea')?.focus())
  }
  function choose(field) {
    if (rows.includes(field)) {
      if (field.removed) change(field, { removed: false })
    } else {
      const draft = typedDraft(
        { fieldId: field.id, name: field.name, type: field.type, options: field.options || [], value: '' },
        data.birthdayDefaults,
      )
      setRows([draft, ...rows])
    }
    setError('')
    focus(field.name)
  }
  function closePicker() {
    setPicker(null)
    setError('')
    addButton.current?.focus()
  }

  // This draft has no API of its own. Only changes are included in the contact's save.
  useImperativeHandle(ref, () => ({
    changes() {
      if (picker?.trim()) {
        setError('请先添加字段或取消添加。')
        pickerInput.current?.focus()
        return null
      }
      const original = new Map(initial.map((f) => [f.fieldId, f]))
      const updates = []
      for (const row of rows) {
        const { fieldId, name, type, removed, alerts, useDefault } = row
        const value = row.value.trim()
        const old = original.get(fieldId)
        if (removed) {
          if (old) updates.push({ fieldId, name, value: null })
          continue
        }
        const scheduleChanged =
          type === 'birthday' &&
          (!old ||
            useDefault !== (old.useDefault ?? !Array.isArray(old.alerts)) ||
            (!useDefault && JSON.stringify(alerts) !== JSON.stringify(old.alerts)))
        // An unrelated edit must not force old unparseable dates to be rewritten.
        if (old && value === old.value.trim() && !scheduleChanged && !row.choice?.trim()) continue
        const problem = row.choice?.trim()
          ? '请先添加选项或清空输入。'
          : fieldValueError(type, value) || (type === 'birthday' && !useDefault && alertError(alerts))
        if (problem) {
          setError('「' + name + '」' + problem)
          focus(name)
          return null
        }
        const patch = fieldId ? { fieldId, name, value } : { name, type, value }
        if (!fieldId && isChoice(type)) patch.options = row.options
        if (scheduleChanged) patch.alerts = useDefault ? null : alerts
        updates.push(patch)
      }
      return updates
    },
  }))

  return (
    <section className="person-fields-editor">
      <div className="line">
        <span>补充信息</span>
        <button
          type="button"
          className="link"
          aria-expanded={picker !== null}
          ref={addButton}
          onClick={() => (picker === null ? setPicker('') : closePicker())}
        >
          <Plus size={15} /> 添加字段
        </button>
      </div>
      {picker !== null && (
        <FieldPicker
          rows={rows}
          query={picker}
          setQuery={setPicker}
          inputRef={pickerInput}
          onChoose={choose}
          onClose={closePicker}
        />
      )}
      {rows.length >= 4 && (
        <FieldSearch
          label="查找已添加字段"
          placeholder="查找已添加的字段名"
          value={query}
          onChange={setQuery}
        />
      )}
      {error && (
        <div className="warning" role="alert">
          {error}
        </div>
      )}
      {rows.length > 0 && (
        <div className="person-fields-body">
          {!visible.length && <p className="meta">没有匹配的字段。</p>}
          {visible.map((row) => (
            <div key={row.name} className="person-field-row" data-name={row.name}>
              <div className="line">
                <span>
                  {row.name}
                  {row.type !== 'text' && row.type !== 'birthday' && <small> · {fieldTypes[row.type]}</small>}
                  {row.archived && <small> · 已停用</small>}
                  {!row.fieldId && !row.removed && <small> · 保存时新建</small>}
                  {row.removed && <small> · 仅从此联系人移除</small>}
                </span>
                {row.removed ? (
                  <button type="button" className="link" onClick={() => choose(row)}>
                    <Undo2 size={14} /> 撤销移除
                  </button>
                ) : (
                  <button
                    type="button"
                    className="icon"
                    aria-label={'移除字段 ' + row.name}
                    title="仅从此联系人移除"
                    onClick={() => change(row, { removed: true })}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
              {!row.removed && (
                <div
                  ref={(el) => {
                    if (el) inputs.current.set(row.name, el)
                    else inputs.current.delete(row.name)
                  }}
                >
                  <TypedInput row={row} change={(patch) => change(row, patch)} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
