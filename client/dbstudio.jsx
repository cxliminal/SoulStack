import './material/library.css'
import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  Eye,
  FileCode2,
  GitBranch,
  History,
  KeyRound,
  Layers,
  ListTodo,
  Lock,
  Play,
  PlayCircle,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Table2,
  Trash2,
  Unlock,
  Wand2,
  X,
  Zap,
} from 'lucide-react'
import { DB_ENGINES, DB_ENVIRONMENTS } from '../shared/dbstudio.mjs'
import { qualifyTable } from '../shared/dbstudio-sql.mjs'
import { api, Busy, useStack } from './common'
import { Modal } from './page-shell'
import { SqlCodeEditor } from './dbstudio-editor'
import { consoleTabsFor } from './dbstudio-tabs.mjs'
import { DataGridView } from './dbstudio-grid'
import { ConnectionModal, ErDiagramView, ExplainPlanView, ImportModal, RiskConfirmModal } from './dbstudio-visuals'
import './dbstudio.css'
import './material/studio.css'

async function downloadExport(payload) {
  const res = await fetch('/api/db/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.error || '导出失败。')
  }
  const blob = await res.blob()
  const cd = res.headers.get('Content-Disposition') || ''
  const m = cd.match(/filename="([^"]+)"/)
  const filename = m ? m[1] : `export.${payload.format === 'markdown' ? 'md' : payload.format}`
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function formatBytes(b) {
  if (b == null || !Number.isFinite(Number(b))) return '—'
  const n = Number(b)
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

// ===== STRUCTURE & DDL VIEW =====
function StructureView({ tableMeta, engine, onOpenSql, onCopyDdl, onAskAiReview }) {
  if (!tableMeta) {
    return (
      <div className="dbs-empty-pane">
        <p>请选择一张表查看结构与 DDL</p>
      </div>
    )
  }
  return (
    <div className="dbs-struct-wrap">
      <div className="dbs-struct-head">
        <div>
          <h3>
            {tableMeta.schema ? `${tableMeta.schema}.` : ''}
            {tableMeta.name}
            <span className="dbs-pill" style={{ marginLeft: 8 }}>
              {tableMeta.type === 'view' ? '视图' : '数据表'}
            </span>
          </h3>
          <div className="meta">
            列数 {(tableMeta.columns || []).length} · 索引 {(tableMeta.indexes || []).length} · 外键{' '}
            {(tableMeta.foreignKeys || []).length}
            {tableMeta.estimatedRows != null ? ` · 估算行数 ${Number(tableMeta.estimatedRows).toLocaleString()}` : ''}
            {tableMeta.sizeBytes != null ? ` · 体积 ${formatBytes(tableMeta.sizeBytes)}` : ''}
          </div>
        </div>
        <div className="row">
          <button type="button" className="outline small" onClick={() => onCopyDdl(tableMeta.ddl)}>
            <Copy size={13} /> 复制 DDL
          </button>
          <button type="button" className="outline small" onClick={() => onOpenSql(tableMeta.ddl)}>
            <Code2 size={13} /> 在控制台打开
          </button>
          <button type="button" className="primary small" onClick={() => onAskAiReview(tableMeta)}>
            <Sparkles size={13} /> AI 评审结构
          </button>
        </div>
      </div>

      <section className="dbs-struct-sec">
        <h4>列定义 ({(tableMeta.columns || []).length})</h4>
        <div className="dbs-table-wrap">
          <table className="dbs-plan-table">
            <thead>
              <tr>
                <th>列名</th>
                <th>类型</th>
                <th>键</th>
                <th>可空</th>
                <th>默认值</th>
                <th>注释</th>
              </tr>
            </thead>
            <tbody>
              {(tableMeta.columns || []).map((c) => (
                <tr key={c.name}>
                  <td className="mono">
                    <strong>{c.name}</strong>
                  </td>
                  <td className="mono">{c.dataType}</td>
                  <td>
                    {c.isPrimaryKey && <span className="dbs-pill pk">PK</span>}
                    {c.foreignKey && (
                      <span className="dbs-pill fk" title={`${c.foreignKey.toTable}.${c.foreignKey.toColumn}`}>
                        FK → {c.foreignKey.toTable}
                      </span>
                    )}
                  </td>
                  <td>{c.nullable ? 'YES' : 'NO'}</td>
                  <td className="mono">{c.defaultValue ?? '—'}</td>
                  <td>{c.comment || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {(tableMeta.indexes || []).length > 0 && (
        <section className="dbs-struct-sec">
          <h4>索引 ({tableMeta.indexes.length})</h4>
          <div className="dbs-table-wrap">
            <table className="dbs-plan-table">
              <thead>
                <tr>
                  <th>索引名</th>
                  <th>唯一</th>
                  <th>定义 / 列</th>
                </tr>
              </thead>
              <tbody>
                {tableMeta.indexes.map((idx) => (
                  <tr key={idx.name}>
                    <td className="mono">{idx.name}</td>
                    <td>{idx.unique ? 'UNIQUE' : 'NORMAL'}</td>
                    <td className="mono">{idx.definition || (idx.columns || []).join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(tableMeta.foreignKeys || []).length > 0 && (
        <section className="dbs-struct-sec">
          <h4>外键约束 ({tableMeta.foreignKeys.length})</h4>
          <div className="dbs-table-wrap">
            <table className="dbs-plan-table">
              <thead>
                <tr>
                  <th>约束名</th>
                  <th>本表列</th>
                  <th>目标表.列</th>
                </tr>
              </thead>
              <tbody>
                {tableMeta.foreignKeys.map((fk, i) => (
                  <tr key={i}>
                    <td className="mono">{fk.name}</td>
                    <td className="mono">{fk.fromColumn}</td>
                    <td className="mono">
                      {fk.toSchema ? `${fk.toSchema}.` : ''}
                      {fk.toTable}.{fk.toColumn}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="dbs-struct-sec">
        <h4>DDL 语句（{DB_ENGINES[engine]?.label || engine}）</h4>
        <pre className="dbs-code-block">{tableMeta.ddl}</pre>
      </section>
    </div>
  )
}

const compactStudio = '(max-width: 900px)'

// ===== MAIN WORKBENCH PAGE =====
export function DbStudioPage() {
  const { drafts, projects, toast, edit: openSoulDialog } = useStack()
  const [loading, setLoading] = useState(true)
  const [connections, setConnections] = useState([])
  const consoles = consoleTabsFor(drafts, (body) => api('db/tabs', body))
  const consoleTabs = React.useSyncExternalStore(consoles.subscribe, consoles.snapshot)
  const [savedQueries, setSavedQueries] = useState([])
  const [history, setHistory] = useState([])

  // Active workspace tabs (persisted console tabs + ephemeral table/structure/er tabs)
  const [extraTabs, setExtraTabs] = useState([]) // [{ id, kind: 'table'|'structure'|'er', title, connectionId, database, schema, table, ... }]
  const [activeTabId, setActiveTabId] = useState(null)
  const tabBar = useRef(null)

  useEffect(() => {
    const bar = tabBar.current
    const active = bar?.querySelector('[aria-selected="true"]')
    if (!active) return
    const bounds = bar.getBoundingClientRect()
    const tab = active.getBoundingClientRect()
    if (tab.left < bounds.left) bar.scrollLeft += tab.left - bounds.left - 8
    else if (tab.right > bounds.right) bar.scrollLeft += tab.right - bounds.right + 8
  }, [activeTabId])

  // Explorer state
  const [sidebarOpen, setSidebarOpen] = useState(() => !matchMedia(compactStudio).matches)
  const [explorerTab, setExplorerTab] = useState('tree') // 'tree' | 'snippets'
  const [speedSearch, setSpeedSearch] = useState('')
  const searchInputRef = useRef(null)
  const [expandedConns, setExpandedConns] = useState({})
  const [expandedTables, setExpandedTables] = useState({})
  const [schemaMap, setSchemaMap] = useState({}) // `${connId}:${db}:${schema}` -> schemaData
  const [loadingSchema, setLoadingSchema] = useState({})

  // Console execution state per consoleTabId
  const [runState, setRunState] = useState({}) // tabId -> { running, queryId, results, activeResultIdx, explain, error, bottomTab }
  const editorRef = useRef(null)

  // Right Drawer: AI SQL Copilot or Cell Value Inspector
  const [rightDrawer, setRightDrawer] = useState(null) // null | { kind: 'ai' } | { kind: 'cell', column, dataType, value }
  const [aiMode, setAiMode] = useState('generate')
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiResult, setAiResult] = useState(null)
  const [aiError, setAiError] = useState('')

  // Modals
  const [connModal, setConnModal] = useState(null) // null | { initial }
  const [riskGuard, setRiskGuard] = useState(null) // null | { ...409Payload, retryFn }
  const [importModal, setImportModal] = useState(null) // null | { connection, schema, table, columns, onDone }
  const [saveSnippetModal, setSaveSnippetModal] = useState(null) // null | { sql, connectionId, engine }
  const [historyFilter, setHistoryFilter] = useState('')

  const allTabs = useMemo(
    () => [...consoleTabs.map((t) => ({ ...t, kind: 'console' })), ...extraTabs],
    [consoleTabs, extraTabs],
  )

  const activeTab = useMemo(
    () => allTabs.find((t) => t.id === activeTabId) || allTabs[0] || null,
    [allTabs, activeTabId],
  )

  const activeConn = useMemo(
    // A removed connection must never redirect a saved query to another database.
    () => activeTab?.connectionId
      ? connections.find((c) => c.id === activeTab.connectionId) || null
      : connections[0] || null,
    [connections, activeTab],
  )

  const getSchemaFor = useCallback(
    (connId, db = '', schema = '') => {
      if (!connId) return null
      return (
        schemaMap[`${connId}:${db}:${schema}`] ||
        schemaMap[`${connId}::`] ||
        Object.entries(schemaMap).find(([k]) => k.startsWith(`${connId}:`))?.[1] ||
        null
      )
    },
    [schemaMap],
  )

  const activeSchemaMeta = useMemo(
    () =>
      activeConn
        ? getSchemaFor(
            activeConn.id,
            activeTab?.activeDatabase || activeConn.databaseName,
            activeTab?.activeSchema || activeConn.schemaName,
          )
        : null,
    [activeConn, activeTab, getSchemaFor],
  )

  // Initialize the tabs only when opening the studio. A toast or menu update
  // in the shell must not replay an old snapshot over an unsaved selection.
  const loadState = useEffectEvent(async (signal) => {
    setLoading(true)
    try {
      await consoles.flush()
      if (signal.aborted) return
      const data = await api('db/state', null, { signal })
      if (signal.aborted) return
      setConnections(data.connections || [])
      setSavedQueries(data.savedQueries || [])
      setHistory(data.history || [])
      let tabs = data.tabs || []
      if (!tabs.length) {
        const created = await api('db/tabs', {
          op: 'create',
          title: '控制台 1',
          connectionId: data.connections?.[0]?.id || null,
          activeDatabase: data.connections?.[0]?.databaseName || '',
          activeSchema: data.connections?.[0]?.schemaName || '',
          content: '',
        })
        tabs = [created.tab]
      }
      if (signal.aborted) return
      consoles.load(tabs)
      setActiveTabId(consoles.snapshot()[0]?.id || null)
    } catch (err) {
      if (!signal.aborted) toast(err.message || '加载数据库工作台失败。')
    } finally {
      setLoading(false)
    }
  })

  useEffect(() => {
    const controller = new AbortController()
    loadState(controller.signal)
    return () => {
      controller.abort()
      consoles.leave()
    }
  }, [consoles])

  // On narrow screens the editor stays mounted, preserving cursor and undo state.
  useEffect(() => {
    const mq = matchMedia(compactStudio)
    const sync = () => setSidebarOpen(!mq.matches)
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  useEffect(() => {
    if (matchMedia(compactStudio).matches) setSidebarOpen(false)
  }, [activeTabId])
  useEffect(() => {
    if (rightDrawer && matchMedia(compactStudio).matches) setSidebarOpen(false)
  }, [rightDrawer])

  function toggleExplorer() {
    if (matchMedia(compactStudio).matches) setRightDrawer(null)
    setSidebarOpen(!sidebarOpen)
  }

  // Non-conflicting Explorer Speed Search shortcut: Alt+F or '/' (never hijacks SoulStack's Cmd+K!)
  useEffect(() => {
    const onKey = (e) => {
      if (e.altKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault()
        if (matchMedia(compactStudio).matches) setRightDrawer(null)
        setSidebarOpen(true)
        setExplorerTab('tree')
        setTimeout(() => searchInputRef.current?.focus(), 20)
      } else if (
        e.key === '/' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) &&
        !document.activeElement?.closest('.cm-editor')
      ) {
        e.preventDefault()
        if (matchMedia(compactStudio).matches) setRightDrawer(null)
        setSidebarOpen(true)
        setExplorerTab('tree')
        setTimeout(() => searchInputRef.current?.focus(), 20)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const loadSchema = useCallback(
    async (conn, { database = '', schema = '', refresh = false } = {}) => {
      if (!conn) return null
      const dbKey = database || conn.databaseName || ''
      const schKey = schema || conn.schemaName || ''
      const key = `${conn.id}:${dbKey}:${schKey}`
      setLoadingSchema((prev) => ({ ...prev, [conn.id]: true }))
      try {
        const params = new URLSearchParams()
        if (database) params.set('database', database)
        if (schema) params.set('schema', schema)
        if (refresh) params.set('refresh', '1')
        const data = await api(`db/connections/${conn.id}/schema?${params.toString()}`)
        setSchemaMap((prev) => ({
          ...prev,
          [key]: data,
          [`${conn.id}:${data.activeDatabase || ''}:${data.activeSchema || ''}`]: data,
          [`${conn.id}::`]: data,
        }))
        return data
      } catch (err) {
        toast(err.message || `加载「${conn.name}」元数据失败。`)
        return null
      } finally {
        setLoadingSchema((prev) => ({ ...prev, [conn.id]: false }))
      }
    },
    [toast],
  )

  const handleEnsureBuiltin = async () => {
    try {
      const res = await api('db/connections', { op: 'ensure_builtin' })
      const conn = res.connection
      setConnections((prev) => (prev.some((c) => c.id === conn.id) ? prev : [conn, ...prev]))
      setExpandedConns((prev) => ({ ...prev, [conn.id]: true }))
      await loadSchema(conn, { refresh: true })
      if (activeTab?.kind === 'console') {
        await consoles.update(activeTab.id, {
          connectionId: conn.id,
          activeDatabase: conn.databaseName,
          activeSchema: conn.schemaName || 'public',
        })
      }
      toast('已接入 SoulStack 本机库（只读保护）')
    } catch (err) {
      toast(err.message || '接入内置库失败。')
    }
  }

  function clearResults(id) {
    setRunState((prev) => {
      const updated = { ...prev }
      delete updated[id]
      return updated
    })
  }

  async function restoreConsole(tab) {
    if (!window.confirm('用最新保存的版本替换「' + tab.title + '」？本窗口未保存的修改将丢失。')) return
    try {
      const restored = await consoles.restore(tab.id, async () => {
        const state = await api('db/state')
        return state.tabs.find((saved) => saved.id === tab.id)
      })
      if (restored) clearResults(tab.id)
      toast(restored ? '已恢复保存的版本。' : '读取期间有新修改，已保留当前草稿。')
    } catch (error) {
      toast(error.message || '未能读取已保存的版本，草稿仍在。')
    }
  }

  async function saveConsoleCopy(tab) {
    try {
      const id = await consoles.copy(tab.id)
      if (id) setActiveTabId((current) => (current === tab.id ? id : current))
      toast(id ? '已另存副本，原标签未改动。' : '已保留副本，后续输入仍在原标签中。')
    } catch (error) {
      toast(error.message || '未能保存副本。')
    }
  }

  const createNewConsoleTab = async (initialSql = '', connOverride = null) => {
    const conn = connOverride || activeConn
    const title = `控制台 ${consoleTabs.length + 1}`
    try {
      const res = await api('db/tabs', {
        op: 'create',
        title,
        connectionId: conn?.id || null,
        activeDatabase: conn?.databaseName || '',
        activeSchema: conn?.schemaName || '',
        content: initialSql,
      })
      consoles.append(res.tab)
      setActiveTabId(res.tab.id)
    } catch (err) {
      toast(err.message || '新建控制台失败。')
    }
  }

  const closeTab = async (tab) => {
    if (tab.kind === 'console') {
      if (consoleTabs.length <= 1) {
        toast('至少保留一个 SQL 控制台标签。')
        return
      }
      try {
        const closed = await consoles.close(tab.id)
        if (!closed) {
          setActiveTabId(tab.id)
          return
        }
        setActiveTabId((current) => (current === tab.id ? consoles.snapshot()[0]?.id || null : current))
      } catch (error) {
        toast(error.message || '未能关闭控制台。')
      }
    } else {
      const next = extraTabs.filter((t) => t.id !== tab.id)
      setExtraTabs(next)
      if (activeTabId === tab.id) setActiveTabId(next[next.length - 1]?.id || consoleTabs[0]?.id || null)
    }
  }

  const refreshHistory = async () => {
    try {
      const res = await api('db/history?limit=100')
      setHistory(res.history || [])
    } catch {}
  }

  // ===== OPEN TABLE DATA TAB =====
  const fetchTableTabData = async (tabId, connId, params) => {
    setExtraTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, loading: true, error: '' } : t)))
    try {
      const data = await api(`db/connections/${connId}/rows`, params)
      setExtraTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                loading: false,
                data,
                page: params.page || 1,
                pageSize: params.pageSize || 100,
                sort: params.sort ?? null,
                filters: params.filters || [],
                customWhere: params.customWhere || '',
              }
            : t,
        ),
      )
    } catch (err) {
      setExtraTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, loading: false, error: err.message } : t)),
      )
      toast(err.message || '读取表数据失败。')
    }
  }

  const openTableData = async (conn, tableObj, initialFilters = []) => {
    const db = tableObj.database || conn.databaseName || ''
    const sch = tableObj.schema || conn.schemaName || ''
    const id = `table:${conn.id}:${db}:${sch}:${tableObj.name}${initialFilters.length ? ':' + Date.now() : ''}`
    const existing = !initialFilters.length && extraTabs.find((t) => t.id === id)
    if (existing) {
      setActiveTabId(existing.id)
      return
    }
    const newTab = {
      id,
      kind: 'table',
      title: initialFilters.length ? `${tableObj.name} (筛选)` : tableObj.name,
      connectionId: conn.id,
      activeDatabase: db,
      activeSchema: sch,
      tableName: tableObj.name,
      page: 1,
      pageSize: 100,
      sort: null,
      filters: initialFilters,
      customWhere: '',
      loading: true,
      data: null,
      error: '',
    }
    setExtraTabs((prev) => [...prev, newTab])
    setActiveTabId(id)
    await fetchTableTabData(id, conn.id, {
      database: db,
      schema: sch,
      table: tableObj.name,
      page: 1,
      pageSize: 100,
      filters: initialFilters,
      customWhere: '',
    })
  }

  const openTableStructure = async (conn, tableObj) => {
    const db = tableObj.database || conn.databaseName || ''
    const sch = tableObj.schema || conn.schemaName || ''
    const id = `struct:${conn.id}:${db}:${sch}:${tableObj.name}`
    if (!extraTabs.some((t) => t.id === id)) {
      setExtraTabs((prev) => [
        ...prev,
        {
          id,
          kind: 'structure',
          title: `结构 · ${tableObj.name}`,
          connectionId: conn.id,
          activeDatabase: db,
          activeSchema: sch,
          tableMeta: tableObj,
        },
      ])
    }
    setActiveTabId(id)
  }

  const openErDiagram = async (conn, focusTable = '') => {
    if (!conn) return
    let meta = getSchemaFor(conn.id, conn.databaseName, conn.schemaName)
    if (!meta) meta = await loadSchema(conn)
    if (!meta) return
    const id = `er:${conn.id}:${meta.activeDatabase || ''}:${meta.activeSchema || ''}`
    setExtraTabs((prev) => {
      const rest = prev.filter((t) => t.id !== id)
      return [
        ...rest,
        {
          id,
          kind: 'er',
          title: `ER 图 · ${meta.activeSchema || conn.name}`,
          connectionId: conn.id,
          activeDatabase: meta.activeDatabase || '',
          activeSchema: meta.activeSchema || '',
          focusTable,
        },
      ]
    })
    setActiveTabId(id)
  }

  // ===== EXECUTE CONSOLE SQL (WITH GUARDRAIL & CANCELLATION) =====
  const runConsoleSql = async (runAll = false, confirmPayload = null, sqlOverride = null) => {
    if (!activeTab || activeTab.kind !== 'console' || activeTab.busy) return
    if (!activeConn) {
      toast('请先选择或新建一个数据库连接。')
      return
    }
    const targetSql = sqlOverride ?? editorRef.current?.getTargetSql(runAll) ?? consoles.content(activeTab.id)
    if (!targetSql || !targetSql.trim()) {
      toast('请先输入 SQL 语句。')
      return
    }
    const tabId = activeTab.id
    const queryId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    setRunState((prev) => ({
      ...prev,
      [tabId]: { ...(prev[tabId] || {}), running: true, queryId, error: '', bottomTab: 'results' },
    }))
    try {
      const res = await fetch('/api/db/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify({
          connectionId: activeConn.id,
          sql: targetSql,
          database: activeTab.activeDatabase || activeConn.databaseName,
          schema: activeTab.activeSchema || activeConn.schemaName,
          maxRows: activeConn.maxRows,
          queryId,
          ...(confirmPayload || {}),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.status === 409 && json.requiresConfirmation) {
        setRunState((prev) => ({
          ...prev,
          [tabId]: { ...(prev[tabId] || {}), running: false, queryId: null },
        }))
        setRiskGuard({
          ...json,
          sql: targetSql,
          retryFn: (confirmArgs) => runConsoleSql(runAll, confirmArgs, targetSql),
        })
        return
      }
      if (!res.ok) throw new Error(json.error || 'SQL 执行失败。')
      setRunState((prev) => ({
        ...prev,
        [tabId]: {
          ...(prev[tabId] || {}),
          running: false,
          queryId: null,
          results: json.results || [],
          activeResultIdx: 0,
          error: '',
          bottomTab: 'results',
          lastSql: targetSql,
          totalDurationMs: json.totalDurationMs,
        },
      }))
      if (json.risk?.level !== 'READ') {
        loadSchema(activeConn, {
          database: activeTab.activeDatabase,
          schema: activeTab.activeSchema,
          refresh: true,
        })
      }
      refreshHistory()
    } catch (err) {
      setRunState((prev) => ({
        ...prev,
        [tabId]: {
          ...(prev[tabId] || {}),
          running: false,
          queryId: null,
          error: err.message || '执行失败。',
          lastSql: targetSql,
          bottomTab: 'messages',
        },
      }))
      refreshHistory()
    }
  }

  const handleCancelQuery = async () => {
    const st = activeTab ? runState[activeTab.id] : null
    if (!st?.queryId) return
    try {
      await api('db/query/cancel', { queryId: st.queryId })
      toast('已发送取消请求。')
    } catch (err) {
      toast(err.message || '取消失败。')
    }
  }

  const handleExplain = async (analyze = false) => {
    if (!activeTab || activeTab.kind !== 'console' || activeTab.busy || !activeConn) return
    const targetSql = editorRef.current?.getTargetSql(false) ?? consoles.content(activeTab.id)
    if (!targetSql?.trim()) return toast('请先输入需要分析的 SELECT 语句。')
    const tabId = activeTab.id
    setRunState((prev) => ({ ...prev, [tabId]: { ...(prev[tabId] || {}), running: true, error: '' } }))
    try {
      const plan = await api('db/explain', {
        connectionId: activeConn.id,
        sql: targetSql,
        database: activeTab.activeDatabase || activeConn.databaseName,
        schema: activeTab.activeSchema || activeConn.schemaName,
        analyze,
      })
      setRunState((prev) => ({
        ...prev,
        [tabId]: {
          ...(prev[tabId] || {}),
          running: false,
          explain: plan,
          lastSql: targetSql,
          bottomTab: 'explain',
        },
      }))
      refreshHistory()
    } catch (err) {
      setRunState((prev) => ({
        ...prev,
        [tabId]: { ...(prev[tabId] || {}), running: false, error: err.message, bottomTab: 'messages' },
      }))
    }
  }

  // ===== AI SQL COPILOT =====
  const runAiCopilot = async (modeOverride = null, extra = {}) => {
    if (!activeConn) return toast('请先选择数据库连接。')
    const mode = modeOverride || aiMode
    setAiMode(mode)
    setRightDrawer({ kind: 'ai' })
    setAiBusy(true)
    setAiError('')
    setAiResult(null)
    try {
      const curState = activeTab?.kind === 'console' ? runState[activeTab.id] : null
      const res = await api('db/ai', {
        connectionId: activeConn.id,
        mode,
        prompt: extra.prompt ?? aiPrompt,
        currentSql: extra.currentSql ?? (activeTab?.kind === 'console' ? consoles.content(activeTab.id) : ''),
        errorMessage: extra.errorMessage ?? curState?.error ?? '',
        explainPlan: extra.explainPlan ?? curState?.explain?.rawPlan ?? '',
        database: activeTab?.activeDatabase || activeConn.databaseName,
        schema: activeTab?.activeSchema || activeConn.schemaName,
        focusTables: extra.focusTables || (activeTab?.tableName ? [activeTab.tableName] : []),
      })
      setAiResult(res)
    } catch (err) {
      setAiError(err.message || 'AI 副驾驶调用失败。')
    } finally {
      setAiBusy(false)
    }
  }

  const createSoulStackTask = (title, sqlSnippet, detail = '') => {
    openSoulDialog({
      kind: 'task',
      title: String(title || '数据库优化事项').slice(0, 120),
      description: [
        activeConn
          ? `数据源：${activeConn.name} (${DB_ENGINES[activeConn.engine]?.label} · ${activeConn.environment})`
          : '',
        detail,
        sqlSnippet ? `\nSQL:\n${sqlSnippet}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      projectId: activeConn?.projectId || null,
    })
  }

  // ===== TABLE GRID STAGED COMMIT =====
  const submitTableEdits = async (tab, payload, confirmArgs = null) => {
    const conn = connections.find((c) => c.id === tab.connectionId)
    if (!conn) return false
    const res = await fetch(`/api/db/connections/${conn.id}/mutate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify({
        database: tab.activeDatabase,
        schema: tab.activeSchema,
        table: tab.tableName,
        dryRun: false,
        ...payload,
        ...(confirmArgs || {}),
      }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.status === 409 && json.requiresConfirmation) {
      setRiskGuard({
        ...json,
        retryFn: (args) => submitTableEdits(tab, payload, args),
      })
      return false
    }
    if (!res.ok) {
      toast(json.error || '提交失败。')
      return false
    }
    toast(`已提交事务，影响 ${json.affectedRows} 行（${json.durationMs} ms）`)
    await fetchTableTabData(tab.id, conn.id, {
      database: tab.activeDatabase,
      schema: tab.activeSchema,
      table: tab.tableName,
      page: tab.page,
      pageSize: tab.pageSize,
      sort: tab.sort,
      filters: tab.filters,
      customWhere: tab.customWhere,
    })
    refreshHistory()
    return true
  }

  const curConsoleRun = activeTab?.kind === 'console' ? runState[activeTab.id] || {} : {}
  const activeEnv = activeConn ? DB_ENVIRONMENTS[activeConn.environment] || DB_ENVIRONMENTS.local : null
  const filterQ = speedSearch.trim().toLowerCase()

  return (
    <div className={'dbs-shell' + (activeEnv?.id === 'prod' ? ' is-prod' : '')} data-testid="db-studio">
      {/* Top Environment & Connection Toolbar */}
      <header
        className="dbs-topbar"
        style={activeEnv ? { '--env-c': activeEnv.color, '--env-bg': activeEnv.soft } : undefined}
      >
        <div className="dbs-top-left">
          <button
            type="button"
            className="outline small"
            title={sidebarOpen ? '折叠对象树' : '展开对象树'}
            aria-expanded={sidebarOpen}
            aria-label={sidebarOpen ? 'Data Studio 折叠对象树' : 'Data Studio 展开对象树'}
            onClick={toggleExplorer}
          >
            <Database size={15} />
            <span>Data Studio</span>
          </button>

          {connections.length ? (
            <div className="dbs-conn-picker">
              <span className="dbs-dot" style={{ background: activeEnv?.color }} />
              <select
                aria-label="切换当前数据源"
                title={activeConn?.name}
                value={activeConn?.id || ''}
                disabled={activeTab?.kind !== 'console' || curConsoleRun.running}
                onChange={async (e) => {
                  const next = connections.find((c) => c.id === e.target.value)
                  if (!next) return
                  if (activeTab?.kind === 'console') {
                    // Previous results and their export action belong to the old source.
                    clearResults(activeTab.id)
                    await consoles.update(activeTab.id, {
                      connectionId: next.id,
                      activeDatabase: next.databaseName,
                      activeSchema: next.schemaName,
                    })
                  }
                  if (!getSchemaFor(next.id)) loadSchema(next)
                }}
              >
                {!activeConn && <option disabled value="">原数据源不可用，请重新选择</option>}
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({DB_ENGINES[c.engine]?.shortLabel})
                  </option>
                ))}
              </select>
              <span
                className="dbs-env-badge"
                style={{ background: activeEnv?.soft, color: activeEnv?.color }}
              >
                {activeEnv?.shortLabel}
              </span>
              {activeConn && (
                <span
                  className={'dbs-lock-badge ' + (activeConn.readOnly ? 'ro' : 'rw')}
                  title={activeConn.readOnly ? '只读保护已开启' : '允许写操作（受风控保护）'}
                >
                  {activeConn.readOnly ? <Lock size={12} /> : <Unlock size={12} />}
                  {activeConn.readOnly ? '只读' : '可写'}
                </span>
              )}
              {activeSchemaMeta?.schemas?.length > 1 && activeTab?.kind === 'console' && (
                <select
                  aria-label="切换当前 Schema"
                  className="dbs-schema-select"
                  value={activeTab.activeSchema || activeSchemaMeta.activeSchema || ''}
                  onChange={async (e) => {
                    const sch = e.target.value
                    await consoles.update(activeTab.id, { activeSchema: sch })
                    await loadSchema(activeConn, { database: activeTab.activeDatabase, schema: sch })
                  }}
                >
                  {activeSchemaMeta.schemas.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <span className="meta">尚未接入数据源</span>
          )}
        </div>

        <div className="dbs-top-right" role="group" aria-label="数据库操作">
          {!connections.some((c) => c.isBuiltin) && (
            <button
              type="button"
              className="outline small"
              aria-label="接入 SoulStack 本机库"
              onClick={handleEnsureBuiltin}
            >
              <ShieldCheck size={14} />
              <span>
                <span className="dbs-action-prefix">接入 SoulStack </span>本机库
              </span>
            </button>
          )}
          <button type="button" className="outline small" onClick={() => setConnModal({ initial: null })}>
            <Plus size={14} /> 新建连接
          </button>
          <button type="button" className="outline small" onClick={() => createNewConsoleTab('')}>
            <FileCode2 size={14} /> 新控制台
          </button>
          <button
            type="button"
            className="outline small"
            disabled={!activeConn}
            onClick={() => openErDiagram(activeConn)}
          >
            <GitBranch size={14} /> ER 图
          </button>
          <button
            type="button"
            className={'small ' + (rightDrawer?.kind === 'ai' ? 'primary' : 'outline')}
            aria-label="AI 副驾驶"
            onClick={() => setRightDrawer((prev) => (prev?.kind === 'ai' ? null : { kind: 'ai' }))}
          >
            <Sparkles size={14} />
            <span>
              <span className="dbs-action-prefix">AI </span>副驾驶
            </span>
          </button>
        </div>
      </header>

      {/* Main 3-Column IDE Body */}
      <div className="dbs-body">
        {/* Left: Database Explorer & Snippets */}
        {sidebarOpen && (
          <aside className="dbs-explorer" aria-label="数据库对象">
            <button type="button" className="dbs-back outline small" onClick={toggleExplorer}>
              <Code2 size={15} /> 返回控制台
            </button>
            <div className="dbs-explorer-tabs">
              <button
                type="button"
                className={explorerTab === 'tree' ? 'active' : ''}
                onClick={() => setExplorerTab('tree')}
              >
                <Database size={13} /> 对象树
              </button>
              <button
                type="button"
                className={explorerTab === 'snippets' ? 'active' : ''}
                onClick={() => setExplorerTab('snippets')}
              >
                <Bookmark size={13} /> 片段 ({savedQueries.length})
              </button>
            </div>

            {explorerTab === 'tree' ? (
              <>
                <div className="dbs-search-row">
                  <Search size={14} />
                  <input
                    ref={searchInputRef}
                    value={speedSearch}
                    onChange={(e) => setSpeedSearch(e.target.value)}
                    placeholder="过滤表、视图、列… (/ 或 ⌥F)"
                    aria-label="过滤数据库对象"
                  />
                  {speedSearch && (
                    <button type="button" className="dbs-clear-btn" onClick={() => setSpeedSearch('')}>
                      <X size={13} />
                    </button>
                  )}
                </div>

                <div className="dbs-tree-scroll">
                  {loading ? (
                    <div className="dbs-tree-empty">
                      <Busy /> 加载数据源…
                    </div>
                  ) : !connections.length ? (
                    <div className="dbs-tree-empty">
                      <Database size={28} />
                      <p>还没有数据库连接</p>
                      <button type="button" className="primary small" onClick={handleEnsureBuiltin}>
                        一键接入 SoulStack 本机库（只读）
                      </button>
                      <button
                        type="button"
                        className="outline small"
                        onClick={() => setConnModal({ initial: null })}
                      >
                        添加外部 PG / MySQL / MSSQL / SQLite
                      </button>
                    </div>
                  ) : (
                    connections.map((conn) => {
                      const env = DB_ENVIRONMENTS[conn.environment] || DB_ENVIRONMENTS.local
                      const isOpen = Boolean(expandedConns[conn.id])
                      const meta = getSchemaFor(conn.id)
                      const objs = [...(meta?.tables || []), ...(meta?.views || [])].filter((t) => {
                        if (!filterQ) return true
                        return (
                          t.name.toLowerCase().includes(filterQ) ||
                          (t.columns || []).some((c) => c.name.toLowerCase().includes(filterQ))
                        )
                      })

                      return (
                        <div key={conn.id} className="dbs-tree-conn">
                          <div className="dbs-tree-conn-row">
                            <button
                              type="button"
                              className="dbs-tree-main"
                              onClick={async () => {
                                const next = !isOpen
                                setExpandedConns((prev) => ({ ...prev, [conn.id]: next }))
                                if (next && !meta) await loadSchema(conn)
                              }}
                            >
                              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              <span className="dbs-dot" style={{ background: env.color }} />
                              <span className="truncate">{conn.name}</span>
                              {conn.readOnly && <Lock size={11} className="meta" />}
                              {conn.passwordStatus === 'needs_reauth' && (
                                <AlertTriangle
                                  size={12}
                                  color="#d97706"
                                  title="主密钥已变更，请重新输入密码"
                                />
                              )}
                            </button>
                            <div className="dbs-tree-actions">
                              <button
                                type="button"
                                title="刷新元数据"
                                onClick={() => {
                                  setExpandedConns((prev) => ({ ...prev, [conn.id]: true }))
                                  loadSchema(conn, { refresh: true })
                                }}
                              >
                                {loadingSchema[conn.id] ? <Busy /> : <RefreshCw size={12} />}
                              </button>
                              <button
                                type="button"
                                title="编辑连接"
                                onClick={() => setConnModal({ initial: conn })}
                              >
                                <Settings size={12} />
                              </button>
                              {!conn.isBuiltin && (
                                <button
                                  type="button"
                                  title="删除连接"
                                  onClick={async () => {
                                    if (!window.confirm(`确定删除数据源「${conn.name}」吗？`)) return
                                    await api('db/connections', { op: 'delete', id: conn.id })
                                    setConnections((prev) => prev.filter((c) => c.id !== conn.id))
                                    toast('已删除连接。')
                                  }}
                                >
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </div>
                          </div>

                          {isOpen && (
                            <div className="dbs-tree-children">
                              {loadingSchema[conn.id] && !meta ? (
                                <div className="dbs-tree-hint">
                                  <Busy /> 正在内省表结构…
                                </div>
                              ) : !meta ? (
                                <div className="dbs-tree-hint">点击刷新按钮连接并加载元数据</div>
                              ) : (
                                <>
                                  <div className="dbs-tree-schema-bar">
                                    <span>
                                      {meta.activeSchema || meta.activeDatabase || 'main'} · {objs.length} 项
                                    </span>
                                    <button
                                      type="button"
                                      className="link tiny"
                                      onClick={() => openErDiagram(conn)}
                                    >
                                      ER 图
                                    </button>
                                  </div>
                                  {objs.map((t) => {
                                    const tKey = `${conn.id}:${t.schema}:${t.name}`
                                    const tOpen = Boolean(expandedTables[tKey])
                                    return (
                                      <div key={tKey} className="dbs-tree-table">
                                        <div className="dbs-tree-table-row">
                                          <button
                                            type="button"
                                            className="dbs-tree-main"
                                            onClick={() =>
                                              setExpandedTables((prev) => ({ ...prev, [tKey]: !tOpen }))
                                            }
                                            onDoubleClick={() => openTableData(conn, t)}
                                            title="单击展开列 · 双击打开表数据"
                                          >
                                            {tOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                            {t.type === 'view' ? <Eye size={13} /> : <Table2 size={13} />}
                                            <span className="truncate">{t.name}</span>
                                          </button>
                                          <div className="dbs-tree-actions">
                                            <button
                                              type="button"
                                              title="打开表数据"
                                              onClick={() => openTableData(conn, t)}
                                            >
                                              <Table2 size={12} />
                                            </button>
                                            <button
                                              type="button"
                                              title="查看结构与 DDL"
                                              onClick={() => openTableStructure(conn, t)}
                                            >
                                              <Layers size={12} />
                                            </button>
                                            <button
                                              type="button"
                                              title="生成 SELECT 查询"
                                              onClick={() => {
                                                const q = `SELECT *\nFROM ${qualifyTable(t.schema, t.name, conn.engine)}\nLIMIT 100;`
                                                if (activeTab?.kind === 'console') {
                                                  editorRef.current?.insertText(q, false)
                                                } else {
                                                  createNewConsoleTab(q, conn)
                                                }
                                              }}
                                            >
                                              <Code2 size={12} />
                                            </button>
                                          </div>
                                        </div>
                                        {tOpen && (
                                          <div className="dbs-tree-cols">
                                            {(t.columns || []).map((c) => (
                                              <div key={c.name} className="dbs-tree-col">
                                                <span className="mono truncate">
                                                  {c.isPrimaryKey && (
                                                    <KeyRound size={10} className="dbs-pk-icon" />
                                                  )}
                                                  {c.name}
                                                </span>
                                                <span className="dbs-col-type">{c.dataType}</span>
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    )
                                  })}
                                  {!objs.length && <div className="dbs-tree-hint">没有匹配的表或视图</div>}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })
                  )}
                </div>
              </>
            ) : (
              <div className="dbs-tree-scroll">
                {!savedQueries.length ? (
                  <div className="dbs-tree-empty">
                    <Bookmark size={24} />
                    <p>暂无保存的 SQL 片段</p>
                    <span className="meta">在控制台按 ⌘S 或点击「保存片段」沉淀常用查询</span>
                  </div>
                ) : (
                  savedQueries.map((sq) => (
                    <div key={sq.id} className="dbs-snippet-card">
                      <div className="dbs-snippet-head">
                        <strong>{sq.title}</strong>
                        <div className="row">
                          <button
                            type="button"
                            className="dbs-cell-icon-btn"
                            title="打开到控制台"
                            onClick={() => {
                              const targetConn =
                                connections.find((c) => c.id === sq.connectionId) || activeConn
                              createNewConsoleTab(sq.sql, targetConn)
                            }}
                          >
                            <Code2 size={13} />
                          </button>
                          <button
                            type="button"
                            className="dbs-cell-icon-btn"
                            title="删除片段"
                            onClick={async () => {
                              await api('db/saved-queries', { op: 'delete', id: sq.id })
                              setSavedQueries((prev) => prev.filter((x) => x.id !== sq.id))
                              toast('已删除 SQL 片段。')
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      {sq.description && <p className="meta">{sq.description}</p>}
                      <pre className="dbs-snippet-preview">{sq.sql.slice(0, 140)}</pre>
                    </div>
                  ))
                )}
              </div>
            )}
          </aside>
        )}

        {/* Center Multi-Tab Workspace */}
        <section className="dbs-main">
          {/* Tabs Bar */}
          <div ref={tabBar} className="dbs-tabbar">
            <div className="dbs-open-tabs" role="tablist" aria-label="打开的标签">
              {allTabs.map((tab) => {
                const isAct = tab.id === activeTab?.id
                const tabConn = connections.find((c) => c.id === tab.connectionId)
                const tabEnv = tabConn ? DB_ENVIRONMENTS[tabConn.environment] : null
                return (
                  <div
                    key={tab.id}
                    role="tab"
                    aria-selected={isAct}
                    tabIndex={isAct ? 0 : -1}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return
                      const idx = allTabs.indexOf(tab)
                      const next = {
                        ArrowLeft: (idx + allTabs.length - 1) % allTabs.length,
                        ArrowRight: (idx + 1) % allTabs.length,
                        Home: 0,
                        End: allTabs.length - 1,
                      }[e.key]
                      if (next === undefined) return
                      e.preventDefault()
                      setActiveTabId(allTabs[next].id)
                      e.currentTarget.parentElement.querySelectorAll('[role=tab]')[next]?.focus()
                    }}
                    className={'dbs-tab ' + (isAct ? 'active' : '')}
                    onClick={() => setActiveTabId(tab.id)}
                  >
                    {tabEnv && <span className="dbs-dot" style={{ background: tabEnv.color }} />}
                    {tab.kind === 'table' && <Table2 size={13} />}
                    {tab.kind === 'structure' && <Layers size={13} />}
                    {tab.kind === 'er' && <GitBranch size={13} />}
                    {tab.kind === 'console' && (
                      tab.issue ? (
                        <AlertTriangle size={13} role="img" aria-label="保存失败" />
                      ) : tab.unsaved ? (
                        <span className="dbs-draft-mark" role="img" aria-label="待保存" />
                      ) : (
                        <FileCode2 size={13} />
                      )
                    )}
                    <span className="truncate">{tab.title}</span>
                    {(tab.kind !== 'console' || consoleTabs.length > 1) && (
                      <button
                        type="button"
                        className="dbs-tab-close"
                        disabled={tab.busy}
                        aria-label={`关闭 ${tab.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          closeTab(tab)
                        }}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
            <button
              type="button"
              className="dbs-tab-add"
              title="新建 SQL 控制台"
              onClick={() => createNewConsoleTab('')}
            >
              <Plus size={14} />
            </button>
          </div>

          {activeTab?.issue && (
            <div className="dbs-save-issue">
              <span role="alert">{activeTab.issue.message}</span>
              <button
                type="button"
                className="outline small"
                title="恢复已保存版本"
                aria-label="恢复已保存版本"
                disabled={activeTab.busy || curConsoleRun.running}
                onClick={() => restoreConsole(activeTab)}
              >
                恢复
              </button>
              <button
                type="button"
                className="outline small"
                disabled={activeTab.busy || curConsoleRun.running}
                onClick={() =>
                  activeTab.issue.conflict ? saveConsoleCopy(activeTab) : consoles.retry(activeTab.id)
                }
              >
                {activeTab.issue.conflict ? '另存副本' : '重试保存'}
              </button>
            </div>
          )}

          {/* Active Tab Content */}
          {activeTab?.kind === 'console' && (
            <div className="dbs-console-split">
              {/* Editor Toolbar + CodeMirror 6 */}
              <div className="dbs-editor-pane">
                <div className="dbs-editor-bar">
                  <div className="row">
                    {curConsoleRun.running ? (
                      <button type="button" className="primary danger-btn small" onClick={handleCancelQuery}>
                        <Square size={12} /> 停止执行
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="primary small"
                          disabled={!activeConn || activeTab.busy}
                          onClick={() => runConsoleSql(false)}
                        >
                          <Play size={13} /> 运行 <kbd>⌘↵</kbd>
                        </button>
                        <button
                          type="button"
                          className="outline small"
                          disabled={!activeConn || activeTab.busy}
                          onClick={() => runConsoleSql(true)}
                        >
                          <PlayCircle size={13} /> 全部运行
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="outline small"
                      disabled={!activeConn || activeTab.busy || curConsoleRun.running}
                      onClick={() => handleExplain(false)}
                    >
                      <Zap size={13} /> 执行计划
                    </button>
                    {activeConn?.engine === 'postgres' && (
                      <button
                        type="button"
                        className="outline small"
                        disabled={activeTab.busy || curConsoleRun.running}
                        onClick={() => handleExplain(true)}
                        title="EXPLAIN ANALYZE（只读回滚执行，显示真实耗时与行数）"
                      >
                        ANALYZE
                      </button>
                    )}
                    <button
                      type="button"
                      className="outline small"
                      disabled={!activeTab.hasContent}
                      onClick={() => editorRef.current?.format()}
                    >
                      <Wand2 size={13} /> 格式化
                    </button>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="outline small"
                      onClick={() =>
                        setSaveSnippetModal({
                          sql: consoles.content(activeTab.id),
                          connectionId: activeConn?.id || null,
                          engine: activeConn?.engine || null,
                        })
                      }
                    >
                      <Save size={13} /> 保存片段
                    </button>
                    <button
                      type="button"
                      className="outline small"
                      disabled={!activeTab.hasContent}
                      onClick={() => createSoulStackTask(`SQL 待办：${activeTab.title}`, consoles.content(activeTab.id))}
                    >
                      <ListTodo size={13} /> 转为待办
                    </button>
                  </div>
                </div>

                <div className="dbs-editor-body">
                  <SqlCodeEditor
                    ref={editorRef}
                    key={activeTab.editorKey}
                    initialValue={consoles.content(activeTab.id)}
                    connectionId={activeConn?.id}
                    onNotice={toast}
                    onChange={(nextVal) => consoles.update(activeTab.id, { content: nextVal }, true)}
                    engine={activeConn?.engine || 'postgres'}
                    schemaMeta={activeSchemaMeta}
                    onRunCurrent={() => runConsoleSql(false)}
                    onRunAll={() => runConsoleSql(true)}
                    onSaveSnippet={() =>
                      setSaveSnippetModal({
                        sql: consoles.content(activeTab.id),
                        connectionId: activeConn?.id || null,
                        engine: activeConn?.engine || null,
                      })
                    }
                  />
                </div>
              </div>

              {/* Bottom Output / Results / Explain / History Pane */}
              <div className="dbs-output-pane">
                <div className="dbs-output-tabs">
                  <div className="row">
                    {(curConsoleRun.results || []).length > 0 ? (
                      curConsoleRun.results.map((r, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className={
                            (curConsoleRun.bottomTab || 'results') === 'results' &&
                            (curConsoleRun.activeResultIdx || 0) === idx
                              ? 'active'
                              : ''
                          }
                          onClick={() =>
                            setRunState((prev) => ({
                              ...prev,
                              [activeTab.id]: {
                                ...(prev[activeTab.id] || {}),
                                bottomTab: 'results',
                                activeResultIdx: idx,
                              },
                            }))
                          }
                        >
                          结果 {idx + 1} (
                          {r.columns?.length ? `${r.rowCount} 行` : `${r.affectedRows ?? 0} 影响`})
                        </button>
                      ))
                    ) : (
                      <button
                        type="button"
                        className={(curConsoleRun.bottomTab || 'results') === 'results' ? 'active' : ''}
                        onClick={() =>
                          setRunState((prev) => ({
                            ...prev,
                            [activeTab.id]: { ...(prev[activeTab.id] || {}), bottomTab: 'results' },
                          }))
                        }
                      >
                        结果集
                      </button>
                    )}
                    <button
                      type="button"
                      className={curConsoleRun.bottomTab === 'explain' ? 'active' : ''}
                      onClick={() =>
                        setRunState((prev) => ({
                          ...prev,
                          [activeTab.id]: { ...(prev[activeTab.id] || {}), bottomTab: 'explain' },
                        }))
                      }
                    >
                      <Zap size={12} /> 执行计划
                    </button>
                    <button
                      type="button"
                      className={curConsoleRun.bottomTab === 'history' ? 'active' : ''}
                      onClick={() => {
                        refreshHistory()
                        setRunState((prev) => ({
                          ...prev,
                          [activeTab.id]: { ...(prev[activeTab.id] || {}), bottomTab: 'history' },
                        }))
                      }}
                    >
                      <History size={12} /> 执行历史 ({history.length})
                    </button>
                    <button
                      type="button"
                      className={curConsoleRun.bottomTab === 'messages' ? 'active' : ''}
                      onClick={() =>
                        setRunState((prev) => ({
                          ...prev,
                          [activeTab.id]: { ...(prev[activeTab.id] || {}), bottomTab: 'messages' },
                        }))
                      }
                    >
                      消息 {curConsoleRun.error ? '●' : ''}
                    </button>
                  </div>
                  {curConsoleRun.running && (
                    <span className="meta">
                      <Busy /> 正在执行查询…
                    </span>
                  )}
                </div>

                <div className="dbs-output-body">
                  {(curConsoleRun.bottomTab || 'results') === 'results' &&
                    (() => {
                      const resList = curConsoleRun.results || []
                      const curRes = resList[curConsoleRun.activeResultIdx || 0]
                      if (!curRes) {
                        return (
                          <div className="dbs-empty-pane">
                            <Play size={22} />
                            <p>编写 SQL 后按 ⌘↵ 运行，结果集将在此展示</p>
                          </div>
                        )
                      }
                      if (!curRes.columns?.length) {
                        return (
                          <div className="dbs-empty-pane">
                            <p>
                              语句执行成功 · 影响行数：{curRes.affectedRows ?? 0} · 耗时：{curRes.durationMs}{' '}
                              ms
                            </p>
                          </div>
                        )
                      }
                      return (
                        <DataGridView
                          mode="result"
                          columns={curRes.columns}
                          rows={curRes.rows}
                          durationMs={curRes.durationMs}
                          truncated={curRes.truncated}
                          onInspectCell={(cell) => setRightDrawer({ kind: 'cell', ...cell })}
                          onExport={async (fmt) => {
                            if (!activeConn) return toast('原数据源不可用，请重新选择。')
                            try {
                              await downloadExport({
                                connectionId: activeConn.id,
                                mode: 'query',
                                format: fmt,
                                database: activeTab.activeDatabase || activeConn.databaseName,
                                schema: activeTab.activeSchema || activeConn.schemaName,
                                sql: curRes.sql,
                                table: 'query_result',
                              })
                              toast(`已导出 ${fmt.toUpperCase()} 文件`)
                            } catch (err) {
                              toast(err.message)
                            }
                          }}
                        />
                      )
                    })()}

                  {curConsoleRun.bottomTab === 'explain' && (
                    <ExplainPlanView
                      plan={curConsoleRun.explain}
                      onAskAiOptimize={(plan) =>
                        runAiCopilot('optimize', {
                          currentSql: curConsoleRun.lastSql || consoles.content(activeTab.id),
                          explainPlan: plan.rawPlan,
                        })
                      }
                    />
                  )}

                  {curConsoleRun.bottomTab === 'messages' && (
                    <div className="dbs-messages-pane">
                      {curConsoleRun.error ? (
                        <div className="dbs-alert err">
                          <AlertTriangle size={16} />
                          <div style={{ flex: 1 }}>
                            <strong>执行出错</strong>
                            <pre className="dbs-err-pre">{curConsoleRun.error}</pre>
                            <div className="row" style={{ marginTop: 8 }}>
                              <button
                                type="button"
                                className="primary small"
                                onClick={() =>
                                  runAiCopilot('fix', {
                                    currentSql: curConsoleRun.lastSql || consoles.content(activeTab.id),
                                    errorMessage: curConsoleRun.error,
                                  })
                                }
                              >
                                <Sparkles size={13} /> 让 AI 诊断并修复 SQL
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <p className="meta">
                          {curConsoleRun.totalDurationMs != null
                            ? `最近执行完成，总耗时 ${curConsoleRun.totalDurationMs} ms。`
                            : '暂无报错或系统消息。'}
                        </p>
                      )}
                    </div>
                  )}

                  {curConsoleRun.bottomTab === 'history' && (
                    <div className="dbs-history-wrap">
                      <div className="dbs-history-bar">
                        <input
                          value={historyFilter}
                          onChange={(e) => setHistoryFilter(e.target.value)}
                          placeholder="搜索历史 SQL 或连接名…"
                        />
                      </div>
                      <div className="dbs-table-wrap">
                        <table className="dbs-plan-table">
                          <thead>
                            <tr>
                              <th>时间</th>
                              <th>数据源</th>
                              <th>状态</th>
                              <th>耗时</th>
                              <th>SQL</th>
                              <th>操作</th>
                            </tr>
                          </thead>
                          <tbody>
                            {history
                              .filter(
                                (h) =>
                                  !historyFilter.trim() ||
                                  h.sql.toLowerCase().includes(historyFilter.toLowerCase()) ||
                                  h.connectionName.toLowerCase().includes(historyFilter.toLowerCase()),
                              )
                              .map((h) => (
                                <tr key={h.id}>
                                  <td className="mono">
                                    {new Date(h.executedAt).toLocaleString('zh-CN', { hour12: false })}
                                  </td>
                                  <td>{h.connectionName || '—'}</td>
                                  <td>
                                    <span
                                      className={
                                        'dbs-pill ' +
                                        (h.status === 'ok' ? 'ok' : h.status === 'blocked' ? 'warn' : 'err')
                                      }
                                    >
                                      {h.status}
                                    </span>
                                  </td>
                                  <td className="mono">{h.durationMs} ms</td>
                                  <td className="mono dbs-hist-sql" title={h.errorMessage || h.sql}>
                                    {h.sql.slice(0, 120)}
                                  </td>
                                  <td>
                                    <button
                                      type="button"
                                      className="link tiny"
                                      onClick={() => editorRef.current?.insertText(h.sql, false)}
                                    >
                                      插入
                                    </button>
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab?.kind === 'table' &&
            (() => {
              const tabConn = connections.find((c) => c.id === activeTab.connectionId)
              const d = activeTab.data
              return (
                <DataGridView
                  mode="table"
                  columns={d?.columns || []}
                  rows={d?.rows || []}
                  primaryKeys={d?.primaryKeys || []}
                  isView={Boolean(d?.isView)}
                  readOnly={tabConn ? Boolean(tabConn.readOnly) : true}
                  loading={activeTab.loading}
                  durationMs={d?.durationMs}
                  page={activeTab.page}
                  pageSize={activeTab.pageSize}
                  hasNextPage={Boolean(d?.hasNextPage)}
                  estimatedTotal={d?.estimatedTotal}
                  exactTotal={d?.exactTotal}
                  sort={activeTab.sort}
                  filters={activeTab.filters}
                  customWhere={activeTab.customWhere}
                  onRefresh={() =>
                    fetchTableTabData(activeTab.id, activeTab.connectionId, {
                      database: activeTab.activeDatabase,
                      schema: activeTab.activeSchema,
                      table: activeTab.tableName,
                      page: activeTab.page,
                      pageSize: activeTab.pageSize,
                      sort: activeTab.sort,
                      filters: activeTab.filters,
                      customWhere: activeTab.customWhere,
                    })
                  }
                  onPageChange={(nextPage, nextSize) =>
                    fetchTableTabData(activeTab.id, activeTab.connectionId, {
                      database: activeTab.activeDatabase,
                      schema: activeTab.activeSchema,
                      table: activeTab.tableName,
                      page: nextPage,
                      pageSize: nextSize,
                      sort: activeTab.sort,
                      filters: activeTab.filters,
                      customWhere: activeTab.customWhere,
                    })
                  }
                  onChangeSort={(nextSort) =>
                    fetchTableTabData(activeTab.id, activeTab.connectionId, {
                      database: activeTab.activeDatabase,
                      schema: activeTab.activeSchema,
                      table: activeTab.tableName,
                      page: 1,
                      pageSize: activeTab.pageSize,
                      sort: nextSort,
                      filters: activeTab.filters,
                      customWhere: activeTab.customWhere,
                    })
                  }
                  onApplyFilters={(nextFilters, nextWhere) =>
                    fetchTableTabData(activeTab.id, activeTab.connectionId, {
                      database: activeTab.activeDatabase,
                      schema: activeTab.activeSchema,
                      table: activeTab.tableName,
                      page: 1,
                      pageSize: activeTab.pageSize,
                      sort: activeTab.sort,
                      filters: nextFilters,
                      customWhere: nextWhere,
                    })
                  }
                  onCountExact={() =>
                    fetchTableTabData(activeTab.id, activeTab.connectionId, {
                      database: activeTab.activeDatabase,
                      schema: activeTab.activeSchema,
                      table: activeTab.tableName,
                      page: activeTab.page,
                      pageSize: activeTab.pageSize,
                      sort: activeTab.sort,
                      filters: activeTab.filters,
                      customWhere: activeTab.customWhere,
                      countExact: true,
                    })
                  }
                  onPreviewEdits={async (payload) =>
                    api(`db/connections/${activeTab.connectionId}/mutate`, {
                      database: activeTab.activeDatabase,
                      schema: activeTab.activeSchema,
                      table: activeTab.tableName,
                      dryRun: true,
                      ...payload,
                    })
                  }
                  onSubmitEdits={(payload) => submitTableEdits(activeTab, payload)}
                  onJumpForeignKey={(fk, val) => {
                    if (!tabConn) return
                    openTableData(
                      tabConn,
                      {
                        schema: fk.toSchema || activeTab.activeSchema,
                        name: fk.toTable,
                        database: activeTab.activeDatabase,
                      },
                      [{ column: fk.toColumn, op: '=', value: String(val) }],
                    )
                  }}
                  onInspectCell={(cell) => setRightDrawer({ kind: 'cell', ...cell })}
                  onExport={async (fmt) => {
                    try {
                      await downloadExport({
                        connectionId: activeTab.connectionId,
                        mode: 'table',
                        format: fmt,
                        database: activeTab.activeDatabase,
                        schema: activeTab.activeSchema,
                        table: activeTab.tableName,
                        sort: activeTab.sort,
                        filters: activeTab.filters,
                        customWhere: activeTab.customWhere,
                      })
                      toast(`已导出 ${activeTab.tableName} (${fmt.toUpperCase()})`)
                    } catch (err) {
                      toast(err.message)
                    }
                  }}
                  onOpenImport={() => {
                    if (!tabConn) return
                    setImportModal({
                      connection: tabConn,
                      schema: activeTab.activeSchema,
                      table: activeTab.tableName,
                      columns: d?.columns || [],
                      onDone: (res) => {
                        toast(`已导入 ${res.inserted} 行数据`)
                        fetchTableTabData(activeTab.id, activeTab.connectionId, {
                          database: activeTab.activeDatabase,
                          schema: activeTab.activeSchema,
                          table: activeTab.tableName,
                          page: 1,
                          pageSize: activeTab.pageSize,
                          sort: activeTab.sort,
                          filters: activeTab.filters,
                          customWhere: activeTab.customWhere,
                        })
                        refreshHistory()
                      },
                    })
                  }}
                />
              )
            })()}

          {activeTab?.kind === 'structure' && (
            <StructureView
              tableMeta={activeTab.tableMeta}
              engine={connections.find((c) => c.id === activeTab.connectionId)?.engine || 'postgres'}
              onCopyDdl={async (ddl) => {
                await navigator.clipboard?.writeText(ddl || '')
                toast('已复制 DDL 到剪贴板')
              }}
              onOpenSql={(ddl) => {
                const conn = connections.find((c) => c.id === activeTab.connectionId)
                createNewConsoleTab(ddl, conn)
              }}
              onAskAiReview={(tbl) =>
                runAiCopilot('explain', {
                  prompt: `请评审表 ${tbl.name} 的结构设计、主键与索引是否合理，有哪些优化建议？`,
                  currentSql: tbl.ddl,
                  focusTables: [tbl.name],
                })
              }
            />
          )}

          {activeTab?.kind === 'er' && (
            <ErDiagramView
              schemaMeta={getSchemaFor(
                activeTab.connectionId,
                activeTab.activeDatabase,
                activeTab.activeSchema,
              )}
              focusTable={activeTab.focusTable}
              onOpenTable={(tbl) => {
                const conn = connections.find((c) => c.id === activeTab.connectionId)
                if (conn) openTableData(conn, tbl)
              }}
            />
          )}
        </section>

        {/* Right Collapsible Drawer (AI SQL Copilot OR Cell Value Inspector) */}
        {rightDrawer && (
          <aside className="dbs-drawer">
            <div className="dbs-drawer-head">
              <strong>
                {rightDrawer.kind === 'ai' ? (
                  <>
                    <Sparkles size={15} /> AI SQL 副驾驶
                  </>
                ) : (
                  <>
                    <Eye size={15} /> 单元格详情 · {rightDrawer.column}
                  </>
                )}
              </strong>
              <button
                type="button"
                className="dbs-tab-close"
                onClick={() => setRightDrawer(null)}
                aria-label="关闭抽屉"
              >
                <X size={15} />
              </button>
            </div>

            {rightDrawer.kind === 'ai' ? (
              <div className="dbs-ai-body">
                <div className="dbs-privacy-banner">
                  <ShieldCheck size={14} /> 仅发送选中 Schema 的表结构元数据，绝不发送密码或业务行数据；生成
                  SQL 仅插入编辑器，绝不自动执行。
                </div>
                <div className="dbs-ai-modes">
                  {[
                    ['generate', '生成 SQL'],
                    ['explain', '解释 SQL'],
                    ['fix', '纠错诊断'],
                    ['optimize', '优化计划'],
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={aiMode === id ? 'primary small' : 'outline small'}
                      onClick={() => setAiMode(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={4}
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder={
                    aiMode === 'generate'
                      ? '用中文描述你想查什么，例如：统计最近 7 天每个项目下未完成的高优待办数量…'
                      : '可补充上下文说明（留空将直接分析当前控制台 SQL / 报错 / 执行计划）'
                  }
                />
                <button
                  type="button"
                  className="primary"
                  style={{ width: '100%' }}
                  disabled={aiBusy || !activeConn}
                  onClick={() => runAiCopilot()}
                >
                  {aiBusy ? <Busy /> : <Sparkles size={15} />}
                  {aiBusy ? '正在分析表结构…' : '运行 AI SQL 副驾驶'}
                </button>

                {aiError && <div className="dbs-alert err">{aiError}</div>}

                {aiResult && (
                  <div className="dbs-ai-result">
                    <div className="meta">{aiResult.privacyNotice}</div>
                    {aiResult.explanation && <p>{aiResult.explanation}</p>}
                    {aiResult.sql && (
                      <div className="dbs-ai-sql-box">
                        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                          <span
                            className={
                              'dbs-pill ' +
                              (aiResult.riskLevel === 'READ'
                                ? 'ok'
                                : aiResult.riskLevel === 'WRITE_SAFE'
                                  ? 'warn'
                                  : 'err')
                            }
                          >
                            服务端风控判定：{aiResult.riskLevel}
                          </span>
                          <div className="row">
                            <button
                              type="button"
                              className="outline small"
                              onClick={() => {
                                if (activeTab?.kind === 'console')
                                  editorRef.current?.insertText(aiResult.sql, false)
                                else createNewConsoleTab(aiResult.sql)
                              }}
                            >
                              插入
                            </button>
                            <button
                              type="button"
                              className="primary small"
                              onClick={() => {
                                if (activeTab?.kind === 'console')
                                  editorRef.current?.insertText(aiResult.sql, true)
                                else createNewConsoleTab(aiResult.sql)
                              }}
                            >
                              替换编辑器
                            </button>
                          </div>
                        </div>
                        <pre className="dbs-code-block">{aiResult.sql}</pre>
                      </div>
                    )}
                    {aiResult.warnings?.length > 0 && (
                      <div className="dbs-alert warn">
                        <ul className="dbs-ai-list">
                          {aiResult.warnings.map((w, i) => (
                            <li key={i}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {aiResult.suggestions?.length > 0 && (
                      <div className="dbs-ai-sug">
                        <strong>优化与索引建议</strong>
                        <ul className="dbs-ai-list">
                          {aiResult.suggestions.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <button
                      type="button"
                      className="outline small"
                      onClick={() =>
                        createSoulStackTask(
                          `数据库优化：${aiPrompt.slice(0, 40) || activeConn?.name || 'SQL'}`,
                          aiResult.sql,
                          [aiResult.explanation, ...(aiResult.suggestions || [])].join('\n'),
                        )
                      }
                    >
                      <ListTodo size={13} /> 转为 SoulStack 待办
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="dbs-cell-inspector">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="dbs-pill mono">{rightDrawer.dataType || 'unknown'}</span>
                  <button
                    type="button"
                    className="outline small"
                    onClick={async () => {
                      const txt =
                        rightDrawer.value === null
                          ? 'NULL'
                          : typeof rightDrawer.value === 'object'
                            ? JSON.stringify(rightDrawer.value, null, 2)
                            : String(rightDrawer.value)
                      await navigator.clipboard?.writeText(txt)
                      toast('已复制单元格内容')
                    }}
                  >
                    <Copy size={13} /> 复制内容
                  </button>
                </div>
                <pre className="dbs-code-block dbs-inspector-pre">
                  {(() => {
                    const v = rightDrawer.value
                    if (v === null || v === undefined) return 'NULL'
                    if (typeof v === 'object') return JSON.stringify(v, null, 2)
                    if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('['))) {
                      try {
                        return JSON.stringify(JSON.parse(v), null, 2)
                      } catch {}
                    }
                    return String(v)
                  })()}
                </pre>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Modals */}
      {connModal && (
        <ConnectionModal
          initial={connModal.initial}
          projects={projects}
          onSaved={(saved) => {
            setConnections((prev) =>
              prev.some((c) => c.id === saved.id)
                ? prev.map((c) => (c.id === saved.id ? saved : c))
                : [...prev, saved],
            )
            setExpandedConns((prev) => ({ ...prev, [saved.id]: true }))
            loadSchema(saved, { refresh: true })
            toast(`已保存数据源「${saved.name}」`)
          }}
          onClose={() => setConnModal(null)}
        />
      )}

      {riskGuard && (
        <RiskConfirmModal
          guard={riskGuard}
          onConfirm={(args) => riskGuard.retryFn(args)}
          onClose={() => setRiskGuard(null)}
        />
      )}

      {importModal && (
        <ImportModal
          connection={importModal.connection}
          schema={importModal.schema}
          table={importModal.table}
          columns={importModal.columns}
          onImported={importModal.onDone}
          onClose={() => setImportModal(null)}
        />
      )}

      {saveSnippetModal && (
        <SaveSnippetModal
          initial={saveSnippetModal}
          projects={projects}
          onSaved={(sq) => {
            setSavedQueries((prev) => [sq, ...prev])
            toast(`已保存 SQL 片段「${sq.title}」`)
          }}
          onClose={() => setSaveSnippetModal(null)}
        />
      )}
    </div>
  )
}

function SaveSnippetModal({ initial, projects, onSaved, onClose }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [projectId, setProjectId] = useState('')
  const [sql, setSql] = useState(initial.sql || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const handleSave = async (e) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      const res = await api('db/saved-queries', {
        op: 'create',
        title,
        description,
        sql,
        engine: initial.engine,
        connectionId: initial.connectionId,
        projectId: projectId || null,
      })
      onSaved(res.savedQuery)
      onClose()
    } catch (err) {
      setError(err.message || '保存失败。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title="保存常用 SQL 片段" onClose={onClose}>
      <form className="dbs-form" onSubmit={handleSave}>
        <label>
          片段名称 *
          <input required autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：每日逾期任务统计" />
        </label>
        <div className="dbs-form-grid">
          <label>
            备注说明
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="用途说明（可选）" />
          </label>
          <label>
            关联项目
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">不关联</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          SQL 内容 *
          <textarea required rows={6} className="mono" value={sql} onChange={(e) => setSql(e.target.value)} />
        </label>
        {error && <div className="dbs-alert err">{error}</div>}
        <div className="dbs-modal-foot">
          <span />
          <div className="row">
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="primary" disabled={saving}>
              {saving ? <Busy /> : '保存片段'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  )
}
