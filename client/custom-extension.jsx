import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import {
  Plus,
  Search,
  Table2,
  Kanban,
  LayoutGrid,
  Download,
  SlidersHorizontal,
  MessageSquarePlus,
  Pencil,
  Trash2,
  ExternalLink,
  Star,
  Check,
  X,
  ArrowRight,
  Sparkles,
} from 'lucide-react'
import {
  EXTENSION_FIELD_TYPES,
  EXTENSION_ICON_NAMES,
  MODULE_INDUSTRIES,
  INDUSTRY_MAP,
  normalizeExtensionSchema,
  toCatalogEntry,
} from '../shared/modules.mjs'
import { api, go, Busy, useStack, formatDate } from './common'
import { Modal, EditorForm, PageShell } from './page-shell'
import { TemporalField } from './temporal-field'
import { LiquidTabs } from './liquid'
import { ModuleIcon } from './module-icon'
import './custom-extension.css'

const FIELD_TYPE_LABEL = Object.fromEntries(EXTENSION_FIELD_TYPES.map((t) => [t.id, t.label]))

function formatFieldDisplay(field, value) {
  if (value === null || value === undefined || value === '') return '—'
  if (field.type === 'boolean') return value ? '是' : '否'
  if (field.type === 'currency') {
    const num = Number(value)
    return Number.isFinite(num)
      ? `¥${num.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
      : String(value)
  }
  if (field.type === 'number') {
    const num = Number(value)
    const formatted = Number.isFinite(num) ? num.toLocaleString('zh-CN', { maximumFractionDigits: 4 }) : String(value)
    return field.unit ? `${formatted} ${field.unit}` : formatted
  }
  if (field.type === 'rating') {
    const n = Math.max(0, Math.min(5, Math.round(Number(value) || 0)))
    return '★'.repeat(n) + '☆'.repeat(5 - n)
  }
  if (field.type === 'tags') {
    return Array.isArray(value) && value.length ? value.join(' · ') : '—'
  }
  return String(value)
}

function ItemEditorPage({ ext, item, onClose, onSaved }) {
  const { toast } = useStack()
  const [initialExt] = useState(ext)
  const fields = initialExt.schema?.fields || []
  const [title, setTitle] = useState(item?.title || '')
  const [values, setValues] = useState(() => {
    const init = {}
    for (const f of fields) {
      const raw = item?.data?.[f.key]
      if (f.type === 'tags') init[f.key] = Array.isArray(raw) ? raw.join(', ') : ''
      else if (f.type === 'boolean') init[f.key] = Boolean(raw)
      else init[f.key] = raw ?? ''
    }
    return init
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function setVal(key, v) {
    setValues((prev) => ({ ...prev, [key]: v }))
  }

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const payloadData = {}
      for (const f of fields) {
        const v = values[f.key]
        if (f.type === 'tags') {
          payloadData[f.key] = String(v || '')
            .split(/[,，、]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        } else if (f.type === 'boolean') {
          payloadData[f.key] = Boolean(v)
        } else {
          payloadData[f.key] = v === '' ? null : v
        }
      }
      await api(`extensions/${ext.id}/items`, {
        op: item ? 'update' : 'create',
        uid: initialExt.uid,
        schemaVersion: initialExt.schemaVersion,
        ...(item ? { id: item.id, version: item.version } : {}),
        title: title.trim(),
        data: payloadData,
      })
      toast(item ? '已保存更改' : '已添加记录')
      await onSaved?.()
      onClose?.()
    } catch (err) {
      setError(err.message || '保存失败，请检查输入项。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={item ? `编辑记录 · ${ext.shortName}` : `新建记录 · ${ext.shortName}`}
      subtitle={ext.summary}
      onClose={onClose}
      className="narrow"
    >
      <EditorForm
        className="ce-form"
        onSubmit={submit}
        error={error}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" className="primary" disabled={busy || !title.trim()}>
              {busy ? '正在保存…' : item ? '保存修改' : '确认添加'}
            </button>
          </>
        }
      >
        <label className="ce-field">
          <span>
            标题 <em className="ce-req">*</em>
          </span>
          <input
            data-focus
            required
            maxLength={240}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="请输入本条记录的核心标题…"
          />
        </label>

        <div className="ce-field-grid">
          {fields.map((f) => (
            <label key={f.key} className={'ce-field ' + (f.type === 'textarea' ? 'span-2' : '')}>
              <span>
                {f.label}
                {f.unit ? `（${f.unit}）` : ''}
                {f.required && <em className="ce-req"> *</em>}
              </span>

              {f.type === 'textarea' ? (
                <textarea
                  rows={3}
                  value={values[f.key] ?? ''}
                  onChange={(e) => setVal(f.key, e.target.value)}
                  required={f.required}
                  placeholder={`填写${f.label}…`}
                />
              ) : f.type === 'select' ? (
                <select
                  value={values[f.key] ?? ''}
                  onChange={(e) => setVal(f.key, e.target.value)}
                  required={f.required}
                >
                  <option value="">请选择…</option>
                  {(f.options || []).map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : f.type === 'boolean' ? (
                <button
                  type="button"
                  className={'ce-toggle-btn ' + (values[f.key] ? 'on' : '')}
                  aria-pressed={!!values[f.key]}
                  onClick={() => setVal(f.key, !values[f.key])}
                >
                  {values[f.key] ? <Check size={14} /> : <X size={14} />}
                  {values[f.key] ? '是（已开启）' : '否（未开启）'}
                </button>
              ) : f.type === 'rating' ? (
                <div className="ce-rating-row">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      className={'ce-star ' + (Number(values[f.key]) >= star ? 'on' : '')}
                      onClick={() => setVal(f.key, Number(values[f.key]) === star ? '' : star)}
                      aria-label={`${star} 星`}
                      aria-pressed={Number(values[f.key]) === star}
                    >
                      <Star size={17} fill={Number(values[f.key]) >= star ? 'currentColor' : 'none'} />
                    </button>
                  ))}
                </div>
              ) : f.type === 'date' ? (
                <TemporalField
                  type="date"
                  value={values[f.key] ?? ''}
                  onChange={(e) => setVal(f.key, e.target.value)}
                  required={f.required}
                />
              ) : (
                <input
                  type={f.type === 'number' || f.type === 'currency' ? 'number' : f.type === 'url' ? 'url' : 'text'}
                  step={f.type === 'number' || f.type === 'currency' ? 'any' : undefined}
                  value={values[f.key] ?? ''}
                  onChange={(e) => setVal(f.key, e.target.value)}
                  required={f.required}
                  placeholder={
                    f.type === 'tags'
                      ? '多个标签用逗号分隔'
                      : f.type === 'url'
                        ? 'https://...'
                        : f.type === 'currency'
                          ? '输入金额'
                          : `填写${f.label}…`
                  }
                />
              )}
            </label>
          ))}
        </div>
      </EditorForm>
    </Modal>
  )
}

export function CustomExtensionBuilder({ ext = null, onClose, onSaved }) {
  const { refresh, toast } = useStack()
  const isEdit = Boolean(ext)
  const [initialExt] = useState(ext)
  const initialSchema = normalizeExtensionSchema(ext?.schema || {})
  const [name, setName] = useState(ext?.name || '')
  const [shortName, setShortName] = useState(ext?.shortName || '')
  const [industry, setIndustry] = useState(ext?.industry || 'engineering')
  const [icon, setIcon] = useState(ext?.icon || 'Blocks')
  const [summary, setSummary] = useState(ext?.summary || '')
  const [defaultView, setDefaultView] = useState(initialSchema.defaultView || 'table')
  const [autoInstall, setAutoInstall] = useState(true)
  const [fields, setFields] = useState(() =>
    initialSchema.fields.length
      ? initialSchema.fields.map((f) => ({ ...f, optionsText: (f.options || []).join(', ') }))
      : [
          {
            key: 'status',
            label: '状态',
            type: 'select',
            required: false,
            optionsText: '待处理, 进行中, 已完成',
            unit: '',
            showInTable: true,
            summaryOp: 'none',
          },
          {
            key: 'amount',
            label: '金额',
            type: 'currency',
            required: false,
            optionsText: '',
            unit: '元',
            showInTable: true,
            summaryOp: 'sum',
          },
          {
            key: 'notes',
            label: '备注',
            type: 'textarea',
            required: false,
            optionsText: '',
            unit: '',
            showInTable: false,
            summaryOp: 'none',
          },
        ],
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const nextField = useRef(1)
  function addField() {
    if (fields.length >= 20) return
    // A removed column can still have values on existing records.
    while (initialSchema.fields.some((field) => field.key === 'field_' + nextField.current)) nextField.current++
    const key = 'field_' + nextField.current++
    setFields((prev) => [
      ...prev,
      {
        key,
        added: true,
        label: '',
        type: 'text',
        required: false,
        optionsText: '',
        unit: '',
        showInTable: true,
        summaryOp: 'none',
      },
    ])
  }

  function updateField(idx, patch) {
    setFields((prev) => prev.map((f, i) => (i === idx ? { ...f, ...patch } : f)))
  }

  function removeField(idx) {
    setFields((prev) => prev.filter((_, i) => i !== idx))
  }

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const normalizedFields = fields
        .filter((f) => f.label.trim())
        .map((f, i) => ({
          key: f.key || `field_${i + 1}`,
          label: f.label.trim(),
          type: f.type,
          required: Boolean(f.required),
          options:
            f.type === 'select'
              ? String(f.optionsText || '')
                  .split(/[,，、]+/)
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
          unit: f.unit || '',
          showInTable: f.showInTable !== false,
          summaryOp: f.summaryOp || 'none',
        }))
      const res = await api('extensions', {
        op: isEdit ? 'update' : 'create',
        ...(isEdit ? { id: initialExt.id, version: initialExt.schemaVersion ?? initialExt.version, uid: initialExt.uid } : { autoInstall, pinned: true, createdBy: 'manual' }),
        name: name.trim(),
        shortName: (shortName.trim() || name.trim()).slice(0, 20),
        industry,
        icon,
        summary: summary.trim(),
        extensionFields: normalizedFields,
        defaultView,
      })
      await refresh()
      toast(isEdit ? `已更新扩展「${res.extension.name}」` : `已创建${res.installed ? '并安装' : ''}扩展「${res.extension.name}」`)
      await onSaved?.(res)
      onClose?.()
      if (!isEdit && res.installed) go('ext/' + res.extension.id)
    } catch (err) {
      setError(err.message || '保存扩展失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={isEdit ? `编辑扩展结构 · ${ext.name}` : '创建自定义行业扩展'}
      subtitle="自由定义所属行业、图标与结构化字段；也可以直接在对话中告诉 AI 帮你设计并安装。"
      onClose={onClose}
    >
      <EditorForm
        className="ce-builder-stack"
        onSubmit={submit}
        error={error}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" className="primary" disabled={busy || !name.trim()}>
              {busy ? '正在保存…' : isEdit ? '保存字段结构' : autoInstall ? '创建并安装扩展' : '创建扩展'}
            </button>
          </>
        }
      >
        <h3 className="mod-section-title">基础信息与行业归类</h3>
        <div className="ce-field-grid">
          <label className="ce-field">
            <span>
              扩展名称 <em className="ce-req">*</em>
            </span>
            <input
              data-focus
              required
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：直播选品与投放复盘台"
            />
          </label>
          <label className="ce-field">
            <span>菜单短名（建议 2-6 字）</span>
            <input
              maxLength={20}
              value={shortName}
              onChange={(e) => setShortName(e.target.value)}
              placeholder="例如：选品复盘"
            />
          </label>
          <label className="ce-field">
            <span>所属行业</span>
            <select value={industry} onChange={(e) => setIndustry(e.target.value)}>
              {MODULE_INDUSTRIES.map((ind) => (
                <option key={ind.id} value={ind.id}>
                  {ind.label}
                </option>
              ))}
            </select>
          </label>
          <label className="ce-field">
            <span>默认视图</span>
            <select value={defaultView} onChange={(e) => setDefaultView(e.target.value)}>
              <option value="table">表格视图</option>
              <option value="board">看板视图（需含单选字段）</option>
              <option value="cards">卡片视图</option>
            </select>
          </label>
          <label className="ce-field span-2">
            <span>一句话简介</span>
            <input
              maxLength={300}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="说明这个行业工作台用来沉淀和管理什么数据…"
            />
          </label>
        </div>

        <div className="ce-icon-picker-wrap">
          <span className="ce-picker-label">图标</span>
          <div className="ce-icon-picker">
            {EXTENSION_ICON_NAMES.map((ic) => (
              <button
                key={ic}
                type="button"
                className={'ce-icon-opt ' + (icon === ic ? 'selected' : '')}
                aria-pressed={icon === ic}
                onClick={() => setIcon(ic)}
                title={ic}
              >
                <ModuleIcon name={ic} size={17} />
              </button>
            ))}
          </div>
        </div>

        {!isEdit && (
          <label className="ce-checkbox-row">
            <input type="checkbox" checked={autoInstall} onChange={(e) => setAutoInstall(e.target.checked)} />
            <span>创建后立即安装并固定到「更多」中的「已安装扩展」</span>
          </label>
        )}
        <hr className="ce-divider" />
        <div className="ce-section-row">
          <div>
            <h3 className="mod-section-title" style={{ marginBottom: 2 }}>
              结构化字段设计（除默认「标题」外的自定义列）
            </h3>
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              单选字段可自动开启看板分组；数值/金额字段可配置 KPI 求和或均值统计。
            </p>
          </div>
          <button type="button" className="outline" onClick={addField} disabled={fields.length >= 20}>
            <Plus size={14} /> 添加字段
          </button>
        </div>

        <div className="ce-builder-fields">
          {fields.map((f, idx) => (
            <div key={f.key} className="ce-builder-field-row">
              <input
                autoFocus={f.added}
                aria-label={`第 ${idx + 1} 个字段名称`}
                value={f.label}
                onChange={(e) => updateField(idx, { label: e.target.value })}
                placeholder="字段名，如：佣金率"
              />
              <select
                aria-label={`第 ${idx + 1} 个字段类型`}
                value={f.type}
                onChange={(e) => updateField(idx, { type: e.target.value })}
              >
                {EXTENSION_FIELD_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              {f.type === 'select' ? (
                <input
                  aria-label={`第 ${idx + 1} 个字段选项`}
                  value={f.optionsText || ''}
                  onChange={(e) => updateField(idx, { optionsText: e.target.value })}
                  placeholder="选项，逗号分隔"
                />
              ) : f.type === 'number' || f.type === 'currency' ? (
                <select
                  aria-label={`第 ${idx + 1} 个字段汇总方式`}
                  value={f.summaryOp || 'none'}
                  onChange={(e) => updateField(idx, { summaryOp: e.target.value })}
                >
                  <option value="none">不聚合 KPI</option>
                  <option value="sum">KPI 求和</option>
                  <option value="avg">KPI 均值</option>
                </select>
              ) : (
                <input
                  aria-label={`第 ${idx + 1} 个字段单位`}
                  value={f.unit || ''}
                  onChange={(e) => updateField(idx, { unit: e.target.value })}
                  placeholder="单位（可选）"
                />
              )}
              <button
                type="button"
                className="ghost ce-del-field"
                onClick={() => removeField(idx)}
                aria-label="删除字段"
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      </EditorForm>
    </Modal>
  )
}

export function CustomExtensionPage({ id, segmentId }) {
  const { data, startDraft, toast, refresh } = useStack()
  const rawExt = (data.customExtensions || []).find((e) => e.id === id)
  const ext = useMemo(() => (rawExt ? toCatalogEntry(rawExt) : null), [rawExt])
  const industry = ext ? INDUSTRY_MAP.get(ext.industry) : null
  const fields = ext?.schema?.fields || []
  const groupField = useMemo(
    () => fields.find((f) => f.key === ext?.schema?.groupByField && f.type === 'select') || fields.find((f) => f.type === 'select') || null,
    [fields, ext?.schema?.groupByField],
  )

  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState(ext?.schema?.defaultView || 'table')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [editorState, setEditorState] = useState(null) // null | { item: null | obj }
  const [showSchemaEditor, setShowSchemaEditor] = useState(false)

  useEffect(() => {
    setView(ext?.schema?.defaultView || 'table')
    setStatusFilter('all')
    setQuery('')
  }, [id, ext?.schema?.defaultView])

  const activeLoad = useRef(null)
  const loadedRevision = useRef(null)
  const loadItems = useCallback(async () => {
    activeLoad.current?.abort()
    if (!id) return
    const controller = new AbortController()
    activeLoad.current = controller
    const { signal } = controller
    setLoading(true)
    try {
      // Pages read in separate transactions must describe the same snapshot.
      // Restart a changing collection once, never publish a mixed result.
      for (let attempt = 0; attempt < 2; attempt++) {
        const all = []
        let cursor = '', revision
        do {
          const path = `extensions/${id}/items?limit=1000&cursor=${encodeURIComponent(cursor)}`
          const res = await api(path, null, { signal })
          if (signal.aborted) return
          if (res.extension.uid !== ext.uid || res.extension.schemaVersion !== ext.schemaVersion) {
            setItems([])
            void refresh(true)
            return
          }
          if (cursor && revision !== res.extension.revision) break
          revision = res.extension.revision
          all.push(...res.items)
          cursor = res.nextCursor
        } while (cursor)
        if (cursor) continue
        loadedRevision.current = revision
        setItems(all)
        if (revision !== ext.revision) void refresh(true)
        return
      }
      throw new Error('记录在加载时多次变化，请重新读取。')
    } catch (err) {
      if (!signal.aborted) toast(err.message || '加载扩展记录失败。')
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [id, ext?.schemaVersion, ext?.uid, ext?.revision])

  useEffect(() => {
    loadedRevision.current = null
    setItems([])
    setEditorState(null)
    setShowSchemaEditor(false)
  }, [id, ext?.uid])

  useEffect(() => {
    if (!ext?.revision || loadedRevision.current !== ext.revision) loadItems()
    return () => activeLoad.current?.abort()
  }, [loadItems])

  const openedFromSearch = useRef(null)
  useEffect(() => {
    if (!segmentId) { openedFromSearch.current = null; return }
    if (loading || openedFromSearch.current === segmentId) return
    openedFromSearch.current = segmentId
    const found = items.find((item) => item.id === segmentId)
    if (found) setEditorState({ item: found })
    else toast('记录已移除，请重新搜索。')
  }, [items, loading, segmentId])

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((item) => {
      if (statusFilter !== 'all' && groupField) {
        if ((item.data?.[groupField.key] || '') !== statusFilter) return false
      }
      if (!q) return true
      const hay = [item.title, ...Object.values(item.data || {}).map((v) => (Array.isArray(v) ? v.join(' ') : String(v ?? '')))]
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [items, query, statusFilter, groupField])

  const kpiMetrics = useMemo(() => {
    const cards = [
      {
        label: '全部记录',
        value: String(items.length),
        sub: filteredItems.length !== items.length ? `当前筛选 ${filteredItems.length} 条` : '已持久化至本机库',
        tone: 'accent',
      },
    ]
    for (const f of fields) {
      if (cards.length >= 4) break
      if (f.summaryOp === 'sum' || f.summaryOp === 'avg') {
        const nums = filteredItems
          .map((item) => item.data?.[f.key])
          .filter((value) => value != null && value !== '')
          .map(Number)
          .filter((n) => Number.isFinite(n))
        const sum = nums.reduce((acc, n) => acc + n, 0)
        const val = f.summaryOp === 'avg' ? (nums.length ? sum / nums.length : 0) : sum
        cards.push({
          label: `${f.label}（${f.summaryOp === 'avg' ? '均值' : '合计'}）`,
          value:
            f.type === 'currency'
              ? `¥${val.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
              : `${val.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}${f.unit ? ' ' + f.unit : ''}`,
          sub: `基于 ${nums.length} 条有效数值`,
          tone: 'ok',
        })
      }
    }
    if (groupField && cards.length < 4) {
      for (const opt of (groupField.options || []).slice(0, 4 - cards.length)) {
        const count = items.filter((item) => item.data?.[groupField.key] === opt).length
        cards.push({
          label: `${groupField.label} · ${opt}`,
          value: String(count),
          sub: items.length ? `占比 ${Math.round((count / items.length) * 100)}%` : '暂无数据',
          tone: '',
        })
      }
    }
    return cards
  }, [items, filteredItems, fields, groupField])

  async function handleDeleteItem(item) {
    try {
      await api(`extensions/${id}/items`, { op: 'delete', id: item.id, version: item.version, schemaVersion: ext.schemaVersion, uid: ext.uid })
      toast(`已删除「${item.title}」`)
      await loadItems()
    } catch (err) {
      toast(err.message || '删除失败。')
    }
  }

  async function handleQuickMove(item, nextStatus) {
    if (!groupField) return
    try {
      await api(`extensions/${id}/items`, {
        op: 'update',
        id: item.id,
        version: item.version,
        schemaVersion: ext.schemaVersion,
        uid: ext.uid,
        data: { [groupField.key]: nextStatus },
      })
      await loadItems()
    } catch (err) {
      toast(err.message || '更新状态失败。')
    }
  }

  async function handleExportCsv() {
    try {
      const res = await fetch(`/api/extensions/${id}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: '{}',
      })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        throw new Error(j.error || '导出失败。')
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `soul-stack-${id}.csv`
      a.click()
      URL.revokeObjectURL(url)
      toast('已导出 CSV 文件')
    } catch (err) {
      toast(err.message || '导出失败。')
    }
  }

  function iterateInChat() {
    startDraft(`请帮我优化自定义扩展「${ext.name}」：`)
  }

  if (!ext) {
    return (
      <PageShell title="未找到扩展" onBack={() => go('modules')} backLabel="扩展中心">
        <div className="soul-page-card mod-empty">
          <h3>该自定义扩展不存在或已被删除</h3>
          <button type="button" className="primary" onClick={() => go('modules')}>
            返回行业扩展中心
          </button>
        </div>
      </PageShell>
    )
  }

  const tableFields = fields.filter((f) => f.showInTable !== false).slice(0, 7)

  return (
    <div className="ce-page" data-testid="custom-extension-workbench" data-extension-id={ext.id}>
      <PageShell
        title={ext.name}
        subtitle={ext.summary || `${industry?.label || '行业扩展'} · 自定义工作台`}
        badge={
          <span className="mod-industry-chip" style={{ '--mod-color': industry?.color || '#6653df' }}>
            <span className="mod-industry-dot" />
            {industry?.label}
          </span>
        }
        headerActions={
          <>
            <button type="button" className="outline" onClick={iterateInChat} title="回到对话让 AI 增加字段或调整结构">
              <MessageSquarePlus size={15} />
              对话完善
            </button>
            <button type="button" className="outline" onClick={() => setShowSchemaEditor(true)}>
              <SlidersHorizontal size={15} />
              字段结构
            </button>
            <button type="button" className="outline" onClick={handleExportCsv} disabled={!items.length}>
              <Download size={15} />
              导出 CSV
            </button>
            <button type="button" className="primary" onClick={() => setEditorState({ item: null })}>
              <Plus size={15} />
              新建记录
            </button>
          </>
        }
      >
        <div className={`sp-kpi-grid ${kpiMetrics.length === 3 ? 'cols-3' : ''}`}>
          {kpiMetrics.map((m, idx) => (
            <div key={idx} className="sp-kpi-card">
              <span className="sp-kpi-label">{m.label}</span>
              <strong className={'sp-kpi-value ' + m.tone}>{m.value}</strong>
              <span className="sp-kpi-sub">{m.sub}</span>
            </div>
          ))}
        </div>

        <div className="soul-page-card ce-toolbar" data-lens="">
          <div className="mod-search-box">
            <Search size={15} />
            <input
              type="search"
              aria-label={`搜索${ext.shortName}记录`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`搜索${ext.shortName}记录…`}
            />
          </div>

          {groupField && (
            <LiquidTabs className="ce-filter-pills" aria-label={`按${groupField.label}筛选`}>
              <button
                type="button"
                className={'mod-filter-pill ' + (statusFilter === 'all' ? 'active' : '')}
                onClick={() => setStatusFilter('all')}
              >
                全部
              </button>
              {(groupField.options || []).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className={'mod-filter-pill ' + (statusFilter === opt ? 'active' : '')}
                  onClick={() => setStatusFilter(opt)}
                >
                  {opt}
                </button>
              ))}
            </LiquidTabs>
          )}

          <LiquidTabs className="ce-view-switch" aria-label="切换视图">
            <button
              type="button"
              className={view === 'table' ? 'active' : ''}
              onClick={() => setView('table')}
              title="表格视图"
            >
              <Table2 size={15} /> 表格
            </button>
            {groupField && (
              <button
                type="button"
                className={view === 'board' ? 'active' : ''}
                onClick={() => setView('board')}
                title="看板视图"
              >
                <Kanban size={15} /> 看板
              </button>
            )}
            <button
              type="button"
              className={view === 'cards' ? 'active' : ''}
              onClick={() => setView('cards')}
              title="卡片视图"
            >
              <LayoutGrid size={15} /> 卡片
            </button>
          </LiquidTabs>
        </div>

        {loading ? (
          <div className="soul-page-card ce-loading">
            <Busy />
          </div>
        ) : !filteredItems.length ? (
          <div className="soul-page-card mod-empty">
            <div className="mod-icon-badge large" style={{ '--mod-color': industry?.color || '#6653df' }}>
              <ModuleIcon name={ext.icon} size={26} />
            </div>
            <h3>{items.length ? '没有匹配筛选条件的记录' : `开始在「${ext.name}」录入第一条记录`}</h3>
            <p className="muted">
              {items.length
                ? '可以清空搜索词或切换筛选状态。'
                : `已就绪 ${fields.length} 个结构化字段（${fields.map((f) => f.label).join('、') || '标题'}），支持表格、看板与 CSV 导出。`}
            </p>
            <div className="row" style={{ gap: 10 }}>
              <button type="button" className="primary" onClick={() => setEditorState({ item: null })}>
                <Plus size={15} /> 新建记录
              </button>
              {!items.length && (
                <button type="button" className="outline" onClick={iterateInChat}>
                  <Sparkles size={15} /> 在对话中继续完善字段
                </button>
              )}
            </div>
          </div>
        ) : view === 'table' ? (
          <div className="soul-page-card ce-table-pane" data-lens="">
            <div className="ce-table-wrap" tabIndex={0} role="region" aria-label={ext.name + '记录表'}>
              <table className="ce-table">
                <thead>
                  <tr>
                    <th>标题</th>
                    {tableFields.map((f) => (
                      <th key={f.key}>
                        {f.label}
                        {f.unit ? ` (${f.unit})` : ''}
                      </th>
                    ))}
                    <th>创建时间</th>
                    <th style={{ width: 92 }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((item) => (
                    <tr key={item.id}>
                      <td className="ce-title-cell">
                        <strong>{item.title}</strong>
                      </td>
                      {tableFields.map((f) => {
                        const val = item.data?.[f.key]
                        return (
                          <td key={f.key}>
                            {f.type === 'select' && val ? (
                              <span className="sp-pill accent">{val}</span>
                            ) : f.type === 'url' && val ? (
                              <a href={val} target="_blank" rel="noreferrer" className="ce-link">
                                打开链接 <ExternalLink size={12} />
                              </a>
                            ) : (
                              formatFieldDisplay(f, val)
                            )}
                          </td>
                        )
                      })}
                      <td className="muted">{formatDate(item.createdAt, false)}</td>
                      <td>
                        <div className="ce-row-actions">
                          <button
                            type="button"
                            className="icon"
                            title="编辑"
                            aria-label="编辑"
                            onClick={() => setEditorState({ item })}
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon danger"
                            title="删除"
                            aria-label="删除"
                            onClick={() => handleDeleteItem(item)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : view === 'board' && groupField ? (
          <div className="ce-board">
            {[...(groupField.options || []), '未分类'].map((col) => {
              const colItems = filteredItems.filter((item) =>
                col === '未分类'
                  ? !item.data?.[groupField.key] || !(groupField.options || []).includes(item.data[groupField.key])
                  : item.data?.[groupField.key] === col,
              )
              if (col === '未分类' && !colItems.length) return null
              const optIdx = (groupField.options || []).indexOf(col)
              const nextOpt =
                optIdx >= 0 && optIdx < (groupField.options || []).length - 1
                  ? groupField.options[optIdx + 1]
                  : null
              return (
                <div key={col} className="ce-board-col" data-lens="">
                  <div className="ce-board-col-head">
                    <strong>{col}</strong>
                    <span className="mod-pill-count">{colItems.length}</span>
                  </div>
                  <div className="ce-board-cards">
                    {colItems.map((item) => (
                      <div key={item.id} className="ce-board-card">
                        <div className="ce-board-card-top">
                          <strong>{item.title}</strong>
                          <button type="button" className="icon" aria-label={'编辑 ' + item.title} onClick={() => setEditorState({ item })}>
                            <Pencil size={13} />
                          </button>
                        </div>
                        <div className="ce-board-meta">
                          {tableFields
                            .filter((f) => f.key !== groupField.key)
                            .slice(0, 3)
                            .map((f) => {
                              const val = item.data?.[f.key]
                              if (val === null || val === undefined || val === '') return null
                              return (
                                <span key={f.key} className="ce-meta-chip">
                                  {f.label}: {formatFieldDisplay(f, val)}
                                </span>
                              )
                            })}
                        </div>
                        {nextOpt && (
                          <button
                            type="button"
                            className="ce-move-btn"
                            onClick={() => handleQuickMove(item, nextOpt)}
                          >
                            推进到「{nextOpt}」 <ArrowRight size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="ce-cards-grid">
            {filteredItems.map((item) => (
              <article key={item.id} className="soul-page-card ce-item-card">
                <div className="ce-board-card-top">
                  <h3>{item.title}</h3>
                  <div className="ce-row-actions">
                    <button type="button" className="icon" aria-label={'编辑 ' + item.title} onClick={() => setEditorState({ item })}>
                      <Pencil size={14} />
                    </button>
                    <button type="button" className="icon danger" aria-label={'删除 ' + item.title} onClick={() => handleDeleteItem(item)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
                <dl className="ce-kv-list">
                  {fields.map((f) => (
                    <div key={f.key} className="ce-kv-row">
                      <dt>{f.label}</dt>
                      <dd>{formatFieldDisplay(f, item.data?.[f.key])}</dd>
                    </div>
                  ))}
                </dl>
              </article>
            ))}
          </div>
        )}
      </PageShell>

      {editorState && (
        <ItemEditorPage
          ext={ext}
          item={editorState.item}
          onClose={() => setEditorState(null)}
          onSaved={loadItems}
        />
      )}

      {showSchemaEditor && (
        <CustomExtensionBuilder
          ext={ext}
          onClose={() => setShowSchemaEditor(false)}
          onSaved={loadItems}
        />
      )}
    </div>
  )
}
