import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  KeyRound,
  Link2,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Upload,
  Zap,
} from 'lucide-react'
import {
  DB_ENGINES,
  DB_ENGINE_IDS,
  DB_ENVIRONMENTS,
  DB_ENV_IDS,
  DB_SSL_MODES,
  parseCsvText,
} from '../shared/dbstudio.mjs'
import { api, Busy } from './common'
import { Modal } from './page-shell'

// ===== 1. VISUAL EXPLAIN PLAN =====
function PlanNodeRow({ node, depth = 0 }) {
  const [open, setOpen] = useState(true)
  const hasChildren = (node.children || []).length > 0
  return (
    <>
      <tr className={node.warning ? 'dbs-plan-warn-row' : ''}>
        <td style={{ paddingLeft: 12 + depth * 20 }}>
          <div className="dbs-plan-node">
            {hasChildren ? (
              <button type="button" className="dbs-plan-toggle" onClick={() => setOpen(!open)}>
                {open ? '▾' : '▸'}
              </button>
            ) : (
              <span className="dbs-plan-dot" />
            )}
            <strong>{node.nodeType}</strong>
            {node.warning && (
              <span className="dbs-pill warn" title={node.warning}>
                <AlertTriangle size={12} /> {node.warning}
              </span>
            )}
          </div>
          {node.filter && <div className="dbs-plan-filter">{node.filter}</div>}
        </td>
        <td className="mono">{node.relation || '—'}</td>
        <td className="mono num">{node.cost != null ? Number(node.cost).toFixed(2) : '—'}</td>
        <td className="mono num">{node.estimatedRows != null ? node.estimatedRows : '—'}</td>
        <td className="mono num">{node.actualRows != null ? node.actualRows : '—'}</td>
        <td className="mono num">{node.actualTimeMs != null ? `${Number(node.actualTimeMs).toFixed(2)} ms` : '—'}</td>
      </tr>
      {open &&
        (node.children || []).map((child, idx) => <PlanNodeRow key={idx} node={child} depth={depth + 1} />)}
    </>
  )
}

export function ExplainPlanView({ plan, onAskAiOptimize }) {
  const [showRaw, setShowRaw] = useState(false)
  if (!plan) {
    return (
      <div className="dbs-empty-pane">
        <Zap size={24} />
        <p>点击工具栏「执行计划」分析当前 SELECT 语句的扫描路径与成本</p>
      </div>
    )
  }
  return (
    <div className="dbs-explain">
      <div className="dbs-explain-head">
        <div className="row">
          <span className="dbs-pill">引擎：{DB_ENGINES[plan.engine]?.label || plan.engine}</span>
          <span className="dbs-pill">{plan.analyzed ? 'EXPLAIN ANALYZE（真实回滚统计）' : 'EXPLAIN（预估计划）'}</span>
          {plan.planningTimeMs != null && <span className="meta">规划 {Number(plan.planningTimeMs).toFixed(2)} ms</span>}
          {plan.executionTimeMs != null && <span className="meta">执行 {Number(plan.executionTimeMs).toFixed(2)} ms</span>}
          <span className="meta">总耗时 {plan.durationMs} ms</span>
        </div>
        <div className="row">
          <button type="button" className="outline small" onClick={() => setShowRaw(!showRaw)}>
            {showRaw ? '树形视图' : '原始计划'}
          </button>
          {onAskAiOptimize && (
            <button type="button" className="primary small" onClick={() => onAskAiOptimize(plan)}>
              <Sparkles size={14} /> AI 优化建议
            </button>
          )}
        </div>
      </div>
      {showRaw ? (
        <pre className="dbs-code-block">{plan.rawPlan}</pre>
      ) : (
        <div className="dbs-table-wrap">
          <table className="dbs-plan-table">
            <thead>
              <tr>
                <th>执行步骤 / 过滤条件</th>
                <th>表 / 索引</th>
                <th className="num">总成本</th>
                <th className="num">预估行数</th>
                <th className="num">实际行数</th>
                <th className="num">耗时</th>
              </tr>
            </thead>
            <tbody>
              {(plan.planTree || []).map((root, idx) => (
                <PlanNodeRow key={idx} node={root} depth={0} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ===== 2. INTERACTIVE SVG ER DIAGRAM =====
export function ErDiagramView({ schemaMeta, focusTable = '', onOpenTable }) {
  const [filterMode, setFilterMode] = useState(focusTable ? 'neighbors' : 'related')
  const [selectedTable, setSelectedTable] = useState(focusTable || '')
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 30, y: 30 })
  const [positions, setPositions] = useState({})
  const draggingRef = useRef(null)
  const svgRef = useRef(null)

  const allTables = schemaMeta?.tables || []
  const allFks = schemaMeta?.foreignKeys || []

  const visibleTables = useMemo(() => {
    if (!allTables.length) return []
    if (filterMode === 'all') return allTables.slice(0, 48)
    if (filterMode === 'neighbors' && selectedTable) {
      const keep = new Set([selectedTable])
      for (const fk of allFks) {
        if (fk.fromTable === selectedTable) keep.add(fk.toTable)
        if (fk.toTable === selectedTable) keep.add(fk.fromTable)
      }
      return allTables.filter((t) => keep.has(t.name))
    }
    const connected = new Set()
    for (const fk of allFks) {
      connected.add(fk.fromTable)
      connected.add(fk.toTable)
    }
    const rel = allTables.filter((t) => connected.has(t.name))
    return rel.length ? rel.slice(0, 40) : allTables.slice(0, 24)
  }, [allTables, allFks, filterMode, selectedTable])

  const visibleNames = useMemo(() => new Set(visibleTables.map((t) => t.name)), [visibleTables])
  const visibleFks = useMemo(
    () => allFks.filter((fk) => visibleNames.has(fk.fromTable) && visibleNames.has(fk.toTable)),
    [allFks, visibleNames],
  )

  // Compute deterministic auto-grid layout for visible tables
  const layout = useMemo(() => {
    const cols = Math.max(2, Math.ceil(Math.sqrt(visibleTables.length || 1)))
    const cardW = 244
    const gapX = 72
    const gapY = 48
    const out = {}
    const colHeights = new Array(cols).fill(20)
    visibleTables.forEach((t, idx) => {
      const col = idx % cols
      const rowCount = Math.min((t.columns || []).length, 12) + ((t.columns || []).length > 12 ? 1 : 0)
      const h = 40 + rowCount * 22 + 12
      const saved = positions[t.name]
      out[t.name] = {
        x: saved ? saved.x : col * (cardW + gapX),
        y: saved ? saved.y : colHeights[col],
        w: cardW,
        h,
      }
      colHeights[col] += h + gapY
    })
    return out
  }, [visibleTables, positions])

  const startDrag = (e, tableName) => {
    e.stopPropagation()
    const box = layout[tableName]
    if (!box) return
    draggingRef.current = {
      kind: 'node',
      tableName,
      startX: e.clientX,
      startY: e.clientY,
      origX: box.x,
      origY: box.y,
    }
  }

  const startPan = (e) => {
    if (e.button !== 0) return
    draggingRef.current = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    }
  }

  useEffect(() => {
    const onMove = (e) => {
      const d = draggingRef.current
      if (!d) return
      if (d.kind === 'node') {
        const dx = (e.clientX - d.startX) / zoom
        const dy = (e.clientY - d.startY) / zoom
        setPositions((prev) => ({ ...prev, [d.tableName]: { x: d.origX + dx, y: d.origY + dy } }))
      } else {
        setPan({ x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) })
      }
    }
    const onUp = () => {
      draggingRef.current = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [zoom])

  const exportSvg = () => {
    if (!svgRef.current) return
    const serialized = new XMLSerializer().serializeToString(svgRef.current)
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `er-${schemaMeta?.activeSchema || 'schema'}.svg`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const exportPng = () => {
    if (!svgRef.current) return
    const serialized = new XMLSerializer().serializeToString(svgRef.current)
    const img = new Image()
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = 1600
      canvas.height = 1000
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fafafe'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0)
      URL.revokeObjectURL(url)
      const a = document.createElement('a')
      a.href = canvas.toDataURL('image/png')
      a.download = `er-${schemaMeta?.activeSchema || 'schema'}.png`
      a.click()
    }
    img.src = url
  }

  if (!allTables.length) {
    return (
      <div className="dbs-empty-pane">
        <Link2 size={24} />
        <p>当前 Schema 下暂无数据表可绘制 ER 关系图</p>
      </div>
    )
  }

  return (
    <div className="dbs-er-wrap">
      <div className="dbs-er-toolbar">
        <div className="row">
          <select value={filterMode} onChange={(e) => setFilterMode(e.target.value)} aria-label="ER 图筛选范围">
            <option value="related">仅有关联的表 ({allFks.length} 条外键)</option>
            <option value="all">全部表（最多 48 张）</option>
            <option value="neighbors" disabled={!selectedTable}>
              选中表 ±1 跳{selectedTable ? ` (${selectedTable})` : ''}
            </option>
          </select>
          <span className="meta">
            显示 {visibleTables.length} 张表 · {visibleFks.length} 条关系 · 拖拽表卡片或空白处平移
          </span>
        </div>
        <div className="row">
          <button type="button" className="outline small" title="缩小" onClick={() => setZoom((z) => Math.max(0.35, +(z - 0.15).toFixed(2)))}>
            <Minus size={14} />
          </button>
          <span className="meta mono">{Math.round(zoom * 100)}%</span>
          <button type="button" className="outline small" title="放大" onClick={() => setZoom((z) => Math.min(2, +(z + 0.15).toFixed(2)))}>
            <Plus size={14} />
          </button>
          <button
            type="button"
            className="outline small"
            title="重置视图"
            onClick={() => {
              setZoom(1)
              setPan({ x: 30, y: 30 })
              setPositions({})
            }}
          >
            <Maximize2 size={13} /> 重置
          </button>
          <button type="button" className="outline small" onClick={exportSvg}>
            <Download size={13} /> SVG
          </button>
          <button type="button" className="outline small" onClick={exportPng}>
            <Download size={13} /> PNG
          </button>
        </div>
      </div>
      <div className="dbs-er-canvas" onPointerDown={startPan}>
        <svg ref={svgRef} className="dbs-er-svg" width="100%" height="100%">
          <defs>
            <marker id="er-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#7c6be6" />
            </marker>
            <marker id="er-arrow-hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#4f3cc9" />
            </marker>
          </defs>
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {/* Relationship Edges */}
            {visibleFks.map((fk, idx) => {
              const a = layout[fk.fromTable]
              const b = layout[fk.toTable]
              if (!a || !b) return null
              const highlighted = selectedTable && (fk.fromTable === selectedTable || fk.toTable === selectedTable)
              const startX = a.x + a.w / 2 < b.x + b.w / 2 ? a.x + a.w : a.x
              const endX = a.x + a.w / 2 < b.x + b.w / 2 ? b.x : b.x + b.w
              const startY = a.y + 36
              const endY = b.y + 36
              const cx = (startX + endX) / 2
              const d =
                fk.fromTable === fk.toTable
                  ? `M ${a.x + a.w} ${a.y + 24} C ${a.x + a.w + 48} ${a.y - 18}, ${a.x + a.w + 48} ${a.y + 66}, ${a.x + a.w} ${a.y + 48}`
                  : `M ${startX} ${startY} C ${cx} ${startY}, ${cx} ${endY}, ${endX} ${endY}`
              return (
                <g key={idx}>
                  <path
                    d={d}
                    fill="none"
                    stroke={highlighted ? '#4f3cc9' : '#9c92e6'}
                    strokeWidth={highlighted ? 2.4 : 1.4}
                    strokeOpacity={selectedTable && !highlighted ? 0.3 : 0.9}
                    markerEnd={highlighted ? 'url(#er-arrow-hi)' : 'url(#er-arrow)'}
                  />
                  <title>{`${fk.fromTable}.${fk.fromColumn} → ${fk.toTable}.${fk.toColumn}`}</title>
                </g>
              )
            })}

            {/* Entity Table Cards */}
            {visibleTables.map((t) => {
              const box = layout[t.name]
              if (!box) return null
              const isSelected = selectedTable === t.name
              const shownCols = (t.columns || []).slice(0, 12)
              const more = (t.columns || []).length - shownCols.length
              return (
                <g
                  key={t.name}
                  transform={`translate(${box.x}, ${box.y})`}
                  className="dbs-er-card"
                  onPointerDown={(e) => startDrag(e, t.name)}
                  onClick={(e) => {
                    e.stopPropagation()
                    setSelectedTable(t.name)
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    onOpenTable?.(t)
                  }}
                >
                  <rect
                    width={box.w}
                    height={box.h}
                    rx="10"
                    fill="#ffffff"
                    stroke={isSelected ? '#6653df' : '#d8d8ea'}
                    strokeWidth={isSelected ? 2.2 : 1.2}
                  />
                  <rect width={box.w} height="34" rx="10" fill={isSelected ? '#efedff' : '#f5f5fb'} />
                  <rect y="24" width={box.w} height="10" fill={isSelected ? '#efedff' : '#f5f5fb'} />
                  <line x1="0" y1="34" x2={box.w} y2="34" stroke="#e5e5f2" />
                  <text x="12" y="22" fontSize="13" fontWeight="600" fill="#252739">
                    {t.name.length > 26 ? t.name.slice(0, 25) + '…' : t.name}
                  </text>
                  {shownCols.map((c, ci) => {
                    const y = 52 + ci * 22
                    const badge = c.isPrimaryKey ? 'PK' : c.foreignKey ? 'FK' : ''
                    return (
                      <g key={c.name}>
                        {badge && (
                          <text x="10" y={y} fontSize="10" fontWeight="700" fill={c.isPrimaryKey ? '#d97706' : '#2563eb'}>
                            {badge}
                          </text>
                        )}
                        <text x={badge ? 32 : 12} y={y} fontSize="12" fill="#2d3047">
                          {c.name.length > 18 ? c.name.slice(0, 17) + '…' : c.name}
                        </text>
                        <text x={box.w - 10} y={y} fontSize="11" fill="#82849b" textAnchor="end">
                          {String(c.dataType || '').slice(0, 12)}
                        </text>
                      </g>
                    )
                  })}
                  {more > 0 && (
                    <text x="12" y={52 + shownCols.length * 22} fontSize="11" fill="#82849b">
                      +{more} 列（双击打开表）
                    </text>
                  )}
                </g>
              )
            })}
          </g>
        </svg>
      </div>
    </div>
  )
}

// ===== 3. CONNECTION EDITOR MODAL =====
export function ConnectionModal({ initial = null, projects = [], onSaved, onClose }) {
  const isEdit = Boolean(initial?.id)
  const [form, setForm] = useState({
    name: initial?.name || '',
    engine: initial?.engine || 'postgres',
    environment: initial?.environment || 'local',
    groupName: initial?.groupName || '',
    projectId: initial?.projectId || '',
    host: initial?.host || '127.0.0.1',
    port: initial?.port ?? DB_ENGINES[initial?.engine || 'postgres'].defaultPort ?? '',
    databaseName: initial?.databaseName || '',
    schemaName: initial?.schemaName || DB_ENGINES[initial?.engine || 'postgres'].defaultSchema,
    username: initial?.username || '',
    password: '',
    clearPassword: false,
    filePath: initial?.filePath || '',
    createIfMissing: false,
    sslMode: initial?.sslMode || 'disable',
    readOnly: initial ? Boolean(initial.readOnly) : true,
    queryTimeoutMs: initial?.queryTimeoutMs || 15000,
    maxRows: initial?.maxRows || 500,
  })
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const setField = (k, v) => {
    setForm((prev) => {
      const next = { ...prev, [k]: v }
      if (k === 'engine') {
        next.port = DB_ENGINES[v].defaultPort ?? ''
        next.schemaName = DB_ENGINES[v].defaultSchema
        if (v === 'sqlite') next.sslMode = 'disable'
      }
      if (k === 'environment' && v === 'prod' && !isEdit) {
        next.readOnly = true
      }
      return next
    })
  }

  const buildPayload = () => ({
    name: form.name.trim(),
    engine: form.engine,
    environment: form.environment,
    groupName: form.groupName.trim(),
    projectId: form.projectId || null,
    host: form.engine === 'sqlite' ? '' : form.host.trim(),
    port: form.engine === 'sqlite' ? null : Number(form.port) || DB_ENGINES[form.engine].defaultPort,
    databaseName: form.databaseName.trim(),
    schemaName: form.schemaName.trim(),
    username: form.username.trim(),
    filePath: form.filePath.trim(),
    createIfMissing: Boolean(form.createIfMissing),
    sslMode: form.engine === 'sqlite' ? 'disable' : form.sslMode,
    readOnly: Boolean(form.readOnly),
    queryTimeoutMs: Number(form.queryTimeoutMs) || 15000,
    maxRows: Number(form.maxRows) || 500,
    ...(form.password ? { password: form.password } : {}),
    ...(form.clearPassword ? { clearPassword: true } : {}),
  })

  const handleTest = async () => {
    setTesting(true)
    setError('')
    setTestResult(null)
    try {
      const payload = buildPayload()
      const useSaved =
        isEdit &&
        !form.password &&
        !form.clearPassword &&
        payload.host === initial.host &&
        payload.port === initial.port &&
        payload.username === initial.username &&
        payload.filePath === initial.filePath &&
        payload.sslMode === initial.sslMode
      const res = useSaved
        ? await api(`db/connections/${initial.id}/test`, {})
        : await api('db/connections/test', payload)
      setTestResult(res)
    } catch (err) {
      setError(err.message || '连接测试失败。')
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async (e) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      const res = await api('db/connections', {
        op: isEdit ? 'update' : 'create',
        ...(isEdit ? { id: initial.id } : {}),
        ...buildPayload(),
      })
      onSaved?.(res.connection)
      onClose()
    } catch (err) {
      setError(err.message || '保存连接失败。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={isEdit ? `编辑数据源 · ${initial.name}` : '新建数据库连接'} onClose={onClose}>
      <form className="dbs-form" onSubmit={handleSave}>
        {initial?.passwordStatus === 'needs_reauth' && (
          <div className="dbs-alert warn">
            <KeyRound size={15} /> 该连接的加密密钥已变更（可能来自跨机备份恢复），请重新输入密码并保存。
          </div>
        )}
        <div className="dbs-form-grid">
          <label>
            连接名称 *
            <input required value={form.name} onChange={(e) => setField('name', e.target.value)} placeholder="例如：订单中心测试库" />
          </label>
          <label>
            数据库引擎
            <select value={form.engine} disabled={initial?.isBuiltin} onChange={(e) => setField('engine', e.target.value)}>
              {DB_ENGINE_IDS.map((id) => (
                <option key={id} value={id}>
                  {DB_ENGINES[id].label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="dbs-form-grid">
          <label>
            环境色标
            <div className="dbs-env-pills">
              {DB_ENV_IDS.map((envId) => {
                const env = DB_ENVIRONMENTS[envId]
                return (
                  <button
                    key={envId}
                    type="button"
                    className={'dbs-env-pill ' + (form.environment === envId ? 'active' : '')}
                    style={{ '--env-c': env.color, '--env-bg': env.soft }}
                    onClick={() => setField('environment', envId)}
                  >
                    <span className="dbs-dot" style={{ background: env.color }} />
                    {env.shortLabel}
                  </button>
                )
              })}
            </div>
          </label>
          <label>
            关联 SoulStack 项目（可选）
            <select value={form.projectId} onChange={(e) => setField('projectId', e.target.value)}>
              <option value="">不关联项目</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
        </div>

        {form.engine === 'sqlite' ? (
          <div className="dbs-form-section">
            <label>
              SQLite 数据库文件绝对路径 *
              <input
                required
                value={form.filePath}
                onChange={(e) => setField('filePath', e.target.value)}
                placeholder="/Users/yourname/data/demo.sqlite"
              />
            </label>
            <label className="dbs-check-row">
              <input
                type="checkbox"
                checked={form.createIfMissing}
                onChange={(e) => setField('createIfMissing', e.target.checked)}
              />
              <span>若文件不存在则创建新的空 SQLite 数据库（仅限当前用户目录内）</span>
            </label>
          </div>
        ) : (
          <>
            <div className="dbs-form-grid three">
              <label style={{ gridColumn: 'span 2' }}>
                主机 / Unix Socket *
                <input
                  required
                  disabled={initial?.isBuiltin}
                  value={form.host}
                  onChange={(e) => setField('host', e.target.value)}
                  placeholder="127.0.0.1 或 db.internal"
                />
              </label>
              <label>
                端口
                <input
                  type="number"
                  disabled={initial?.isBuiltin}
                  value={form.port}
                  onChange={(e) => setField('port', e.target.value)}
                />
              </label>
            </div>
            <div className="dbs-form-grid">
              <label>
                数据库名
                <input
                  disabled={initial?.isBuiltin}
                  value={form.databaseName}
                  onChange={(e) => setField('databaseName', e.target.value)}
                  placeholder={form.engine === 'postgres' ? 'postgres' : '可选'}
                />
              </label>
              <label>
                默认 Schema
                <input value={form.schemaName} onChange={(e) => setField('schemaName', e.target.value)} placeholder="public / dbo" />
              </label>
            </div>
            <div className="dbs-form-grid">
              <label>
                用户名
                <input
                  disabled={initial?.isBuiltin}
                  value={form.username}
                  onChange={(e) => setField('username', e.target.value)}
                  placeholder="例如：readonly_user"
                />
              </label>
              <label>
                密码 {initial?.hasPassword ? '（已加密保存，留空则保持不变）' : '（本机 AES-256-GCM 加密存储）'}
                <input
                  type="password"
                  disabled={initial?.isBuiltin}
                  value={form.password}
                  onChange={(e) => setField('password', e.target.value)}
                  placeholder={initial?.hasPassword ? '••••••••' : '输入密码'}
                  autoComplete="new-password"
                />
              </label>
            </div>
            <div className="dbs-form-grid">
              <label>
                TLS / SSL 模式
                <select value={form.sslMode} onChange={(e) => setField('sslMode', e.target.value)}>
                  {DB_SSL_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m === 'disable' ? 'disable（不加密）' : m === 'verify-full' ? 'verify-full（严格校验证书）' : m}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                分组标签
                <input value={form.groupName} onChange={(e) => setField('groupName', e.target.value)} placeholder="例如：核心业务 / 本地实验" />
              </label>
            </div>
            {form.environment === 'prod' && form.sslMode !== 'verify-full' && (
              <div className="dbs-alert warn">
                <ShieldAlert size={15} /> 提示：生产环境建议启用 TLS `verify-full` 并优先使用数据库只读账号。
              </div>
            )}
          </>
        )}

        <div className="dbs-form-grid three">
          <label className="dbs-check-row" style={{ gridColumn: 'span 1', alignSelf: 'end', paddingBottom: 8 }}>
            <input
              type="checkbox"
              disabled={initial?.isBuiltin}
              checked={form.readOnly}
              onChange={(e) => setField('readOnly', e.target.checked)}
            />
            <span>只读保护模式（推荐）</span>
          </label>
          <label>
            查询超时 (ms)
            <input
              type="number"
              min={1000}
              max={120000}
              value={form.queryTimeoutMs}
              onChange={(e) => setField('queryTimeoutMs', e.target.value)}
            />
          </label>
          <label>
            默认返回上限
            <input type="number" min={10} max={5000} value={form.maxRows} onChange={(e) => setField('maxRows', e.target.value)} />
          </label>
        </div>

        {form.engine === 'mssql' && form.readOnly && (
          <p className="hint">注：MSSQL 除客户端只读拦截外，建议同步为生产只读连接配置数据库侧 db_datareader 权限账号。</p>
        )}

        {testResult && (
          <div className="dbs-alert ok">
            <CheckCircle2 size={15} /> 连接成功 · {testResult.serverVersion}（{testResult.latencyMs} ms）
          </div>
        )}
        {error && (
          <div className="dbs-alert err">
            <AlertTriangle size={15} /> {error}
          </div>
        )}

        <div className="dbs-modal-foot">
          <button type="button" className="outline" disabled={testing || saving} onClick={handleTest}>
            {testing ? <Busy /> : <RefreshCw size={14} />} 测试连接
          </button>
          <div className="row">
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="primary" disabled={saving}>
              {saving ? <Busy /> : isEdit ? '保存更改' : '创建连接'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  )
}

// ===== 4. RISKY OPERATION CONFIRMATION GUARD MODAL =====
export function RiskConfirmModal({ guard, onConfirm, onClose }) {
  const [typedName, setTypedName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  if (!guard) return null
  const env = DB_ENVIRONMENTS[guard.environment] || DB_ENVIRONMENTS.local
  const canSubmit = !guard.requireNameMatch || typedName.trim() === String(guard.connectionName || '').trim()

  const handleConfirm = async () => {
    setSubmitting(true)
    setError('')
    try {
      await onConfirm({
        confirmToken: guard.confirmToken,
        confirmConnectionName: typedName.trim(),
      })
      onClose()
    } catch (err) {
      setError(err.message || '执行失败。')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal title="高危数据库操作安全确认" onClose={onClose}>
      <div className="dbs-guard-modal">
        <div className="dbs-alert err">
          <ShieldAlert size={18} />
          <div>
            <strong>
              目标连接：{guard.connectionName}
              <span className="dbs-env-badge" style={{ background: env.soft, color: env.color, marginLeft: 8 }}>
                {env.shortLabel}
              </span>
            </strong>
            <div>{guard.summary}</div>
          </div>
        </div>

        <div className="dbs-guard-sql">
          <div className="meta" style={{ marginBottom: 6 }}>
            即将执行的语句 / 暂存预览：
          </div>
          <pre className="dbs-code-block">
            {guard.previewSql ? guard.previewSql.join('\n') : guard.sql}
          </pre>
        </div>

        {guard.requireNameMatch && (
          <label className="dbs-guard-input">
            生产环境高危保护：请输入连接名称 <code>{guard.connectionName}</code> 以解锁执行
            <input
              autoFocus
              value={typedName}
              onChange={(e) => setTypedName(e.target.value)}
              placeholder={guard.connectionName}
            />
          </label>
        )}

        {error && <div className="dbs-alert err">{error}</div>}

        <div className="dbs-modal-foot">
          <span className="meta">一次性安全令牌 120 秒内有效</span>
          <div className="row">
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="primary danger-btn"
              disabled={!canSubmit || submitting}
              onClick={handleConfirm}
            >
              {submitting ? <Busy /> : '确认执行'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

// ===== 5. CSV / JSON BATCH IMPORT WIZARD MODAL =====
export function ImportModal({ connection, schema, table, columns = [], onImported, onClose }) {
  const [format, setFormat] = useState('csv')
  const [content, setContent] = useState('')
  const [headers, setHeaders] = useState([])
  const [mapping, setMapping] = useState({})
  const [emptyAsNull, setEmptyAsNull] = useState(true)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const parseSource = (nextFormat, text) => {
    setFormat(nextFormat)
    setContent(text)
    setPreview(null)
    setError('')
    try {
      let cols = []
      if (nextFormat === 'csv') {
        cols = parseCsvText(text, 20).headers
      } else if (text.trim()) {
        const arr = JSON.parse(text)
        if (Array.isArray(arr) && arr[0] && typeof arr[0] === 'object') cols = Object.keys(arr[0])
      }
      setHeaders(cols)
      const colNames = new Set(columns.map((c) => c.name))
      const autoMap = {}
      for (const h of cols) {
        if (colNames.has(h)) autoMap[h] = h
      }
      setMapping(autoMap)
    } catch {
      setHeaders([])
    }
  }

  const handleFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    const nextFormat = file.name.toLowerCase().endsWith('.json') ? 'json' : 'csv'
    parseSource(nextFormat, text)
  }

  const runImport = async (dryRun) => {
    setBusy(true)
    setError('')
    try {
      const res = await api(`db/connections/${connection.id}/import`, {
        schema,
        table,
        format,
        content,
        mapping,
        emptyAsNull,
        dryRun,
      })
      if (dryRun) {
        setPreview(res)
      } else {
        onImported?.(res)
        onClose()
      }
    } catch (err) {
      setError(err.message || '导入失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`批量导入数据 → ${table}`} onClose={onClose}>
      <div className="dbs-form">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="row">
            <button type="button" className={format === 'csv' ? 'primary small' : 'outline small'} onClick={() => parseSource('csv', content)}>
              CSV
            </button>
            <button type="button" className={format === 'json' ? 'primary small' : 'outline small'} onClick={() => parseSource('json', content)}>
              JSON 数组
            </button>
          </div>
          <label className="outline small dbs-file-btn">
            <Upload size={14} /> 选择本地文件
            <input hidden type="file" accept=".csv,.json,.txt" onChange={handleFile} />
          </label>
        </div>

        <textarea
          rows={6}
          value={content}
          onChange={(e) => parseSource(format, e.target.value)}
          placeholder={format === 'csv' ? 'col1,col2\nval1,val2' : '[{"col1":"val1","col2":"val2"}]'}
          className="mono"
        />

        {headers.length > 0 && (
          <div className="dbs-mapping-box">
            <div className="meta" style={{ marginBottom: 6 }}>
              列映射（源字段 → 目标表列）：
            </div>
            <div className="dbs-mapping-grid">
              {headers.map((h) => (
                <div key={h} className="dbs-mapping-row">
                  <span className="mono">{h}</span>
                  <span>→</span>
                  <select
                    value={mapping[h] || ''}
                    onChange={(e) => setMapping((prev) => ({ ...prev, [h]: e.target.value }))}
                  >
                    <option value="">（忽略此列）</option>
                    {columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name} ({c.dataType})
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}

        <label className="dbs-check-row">
          <input type="checkbox" checked={emptyAsNull} onChange={(e) => setEmptyAsNull(e.target.checked)} />
          <span>将空字符串视作 NULL 写入（全量单事务执行，任意行失败自动全部回滚）</span>
        </label>

        {preview && (
          <div className="dbs-alert ok">
            预检通过：共 {preview.rowCount} 行，将写入列 {preview.targetCols.join(', ')}。
          </div>
        )}
        {error && <div className="dbs-alert err">{error}</div>}

        <div className="dbs-modal-foot">
          <button type="button" className="outline" disabled={busy || !content.trim()} onClick={() => runImport(true)}>
            预检预览
          </button>
          <div className="row">
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button type="button" className="primary" disabled={busy || !content.trim()} onClick={() => runImport(false)}>
              {busy ? <Busy /> : '确认事务导入'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
