import { LiquidTabs } from './liquid'
import React, { useMemo, useState } from 'react'
import {
  Blocks,
  Database,
  Plug,
  Terminal,
  TrendingUp,
  Landmark,
  BookOpen,
  Briefcase,
  Table2,
  Kanban,
  ShoppingBag,
  Wallet,
  FlaskConical,
  Scale,
  FileSpreadsheet,
  Package,
  ClipboardList,
  Target,
  BarChart3,
  Star,
  Search,
  Download,
  Clapperboard,
  ExternalLink,
  Pin,
  PinOff,
  Trash2,
  CheckCircle2,
  Clock,
  Lock,
  Sparkles,
  ShieldAlert,
  Layers,
  Check,
  MessageSquarePlus,
  Plus,
} from 'lucide-react'
import {
  MODULE_INDUSTRIES,
  INDUSTRY_MAP,
  getModule,
  mergeCatalog,
} from '../shared/modules.mjs'
import { api, go, Modal, PageShell, useStack, formatDate } from './common'
import { CustomExtensionBuilder } from './custom-extension'
import './modules-page.css'

const ICON_MAP = {
  Database,
  Plug,
  Terminal,
  TrendingUp,
  Landmark,
  BookOpen,
  Briefcase,
  Blocks,
  Table2,
  Kanban,
  Sparkles,
  ShoppingBag,
  Wallet,
  FlaskConical,
  Scale,
  FileSpreadsheet,
  Package,
  ClipboardList,
  Target,
  BarChart3,
  Star,
  Download,
  Clapperboard,
}

export function ModuleIcon({ name, size = 19, ...rest }) {
  const Icon = ICON_MAP[name] || Blocks
  return <Icon size={size} {...rest} />
}

function UninstallModuleView({ mod, onClose, onDone }) {
  const { refresh, toast } = useStack()
  const [purgeData, setPurgeData] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const industry = INDUSTRY_MAP.get(mod.industry)

  async function confirmUninstall() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api('modules', { op: 'uninstall', moduleId: mod.id, purgeData, revision: mod.revision })
      await refresh()
      toast(
        purgeData
          ? `已彻底卸载「${mod.name}」并清除全部模块数据`
          : `已卸载「${mod.name}」（本地配置与记录已保留，可随时重新安装）`,
      )
      onDone?.()
      onClose?.()
    } catch (err) {
      if (err.status === 409 || err.status === 404) {
        await refresh()
        toast(err.message || '扩展已变化，请重新确认。')
        onClose?.()
        return
      }
      setError(err.message || '卸载失败，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`卸载「${mod.name}」`}
      subtitle={`所属行业：${industry?.label || '专业扩展'} · 卸载后立即从菜单隐藏并关闭该模块的全部后端接口`}
      onClose={onClose}
      className="narrow"
      card={false}
    >
      <div className="mod-uninstall-stack">
        <div className="soul-page-card mod-uninstall-impact">
          <div className="mod-uninstall-head">
            <div className="mod-icon-badge" style={{ '--mod-color': industry?.color || '#6653df' }}>
              <ModuleIcon name={mod.icon} size={22} />
            </div>
            <div>
              <h3>卸载后的即时生效范围</h3>
              <p className="muted">卸载不会影响 SoulStack 核心的待办、项目、日历、人脉与记忆数据。</p>
            </div>
          </div>
          <ul className="mod-impact-list">
            <li>「更多」的已安装扩展区立刻移除「{mod.shortName}」入口。</li>
            <li>直接访问 <code>#{mod.route}</code> 将被拦截并提示需先安装。</li>
            <li>
              该模块对应的全部本机 API 与协议端点立即关闭并返回未安装状态
              {mod.id === 'db-studio' ? '，同时断开并释放所有外部数据库连接池。' : ''}
              {mod.id === 'mcp' ? '，同时暂停外部 IDE/AI 客户端通过 /mcp 接入。' : '。'}
            </li>
          </ul>
        </div>

        <div className="soul-page-card">
          <h3 className="mod-section-title">选择数据处理方式</h3>
          <div className="mod-choice-grid">
            <button
              type="button"
              className={'mod-choice-card ' + (!purgeData ? 'selected' : '')}
              onClick={() => setPurgeData(false)}
            >
              <div className="mod-choice-top">
                <strong>仅卸载模块，保留本地配置与数据</strong>
                <span className="sp-pill ok">推荐</span>
              </div>
              <p>{mod.dataNote}</p>
            </button>

            <button
              type="button"
              className={'mod-choice-card danger ' + (purgeData ? 'selected' : '')}
              onClick={() => setPurgeData(true)}
            >
              <div className="mod-choice-top">
                <strong>
                  <ShieldAlert size={15} style={{ verticalAlign: '-2px', marginRight: 5 }} />
                  彻底卸载并清除全部模块数据
                </strong>
                <span className="sp-pill err">不可撤回</span>
              </div>
              <p>
                {mod.id === 'db-studio'
                  ? '永久清空已保存的数据源连接、加密凭证、控制台标签页、收藏片段与查询执行历史。'
                  : mod.id === 'mcp'
                    ? '永久清空外部 MCP 服务配置、调用审计日志，并关闭 MCP 服务开关。'
                    : mod.id === 'github-stars'
                      ? '永久清空已同步的 GitHub Star 仓库、自定义分类夹、个人笔记与加密保存的 PAT。'
                      : mod.id === 'media-downloads'
                        ? '停止全部下载，清除任务、来源设置和去重索引。已下载的文件和本机运行环境会保留。'
                        : mod.id === 'video-encoder'
                          ? '请先完成或取消所有任务。永久清空编码任务和处理报告，保留原视频和已导出的文件。'
                          : '永久清空该自定义扩展内已录入的全部业务记录（扩展定义仍保留在扩展中心，可随时重装）。'}
              </p>
            </button>
          </div>

          {error && <div className="mod-error-box">{error}</div>}

          <div className="mod-uninstall-actions">
            <button type="button" className="outline" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className={purgeData ? 'danger' : 'primary'}
              onClick={confirmUninstall}
              disabled={busy}
            >
              <Trash2 size={15} />
              {busy ? '正在卸载…' : purgeData ? '确认彻底卸载并清空数据' : '确认卸载模块'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

function ModuleCard({ mod, installedRow, busyId, onInstall, onTogglePin, onRequestUninstall, onDeleteCustom }) {
  const industry = INDUSTRY_MAP.get(mod.industry)
  const isInstalled = Boolean(installedRow)
  const isAvailable = mod.status === 'available'
  const isCustom = !mod.builtin
  const isBusy = busyId === mod.id

  return (
    <article
      className={
        'mod-card ' +
        (isInstalled ? 'is-installed ' : '') +
        (!isAvailable ? 'is-planned' : '')
      }
      data-module-id={mod.id}
    >
      <div className="mod-card-top">
        <div className="mod-icon-badge" style={{ '--mod-color': industry?.color || '#6653df' }}>
          <ModuleIcon name={mod.icon} size={22} />
        </div>
        <div className="mod-card-heading">
          <div className="mod-card-title-row">
            <h3>{mod.name}</h3>
            {isInstalled ? (
              <span className="sp-pill ok">
                <CheckCircle2 size={12} /> 已安装
              </span>
            ) : isAvailable ? (
              <span className="sp-pill accent">可安装</span>
            ) : (
              <span className="sp-pill">
                <Clock size={12} /> 即将推出
              </span>
            )}
          </div>
          <div className="mod-card-meta">
            <span className="mod-industry-chip" style={{ '--mod-color': industry?.color || '#6653df' }}>
              <span className="mod-industry-dot" />
              {industry?.label}
            </span>
            {isCustom && <span className="sp-pill purple">自定义</span>}
            <span className="mod-version-meta">
              {isCustom
                ? `${mod.schema?.fields?.length || 0} 个字段`
                : mod.status === 'available'
                  ? `v${mod.version}`
                  : mod.version}
            </span>
            {isInstalled && installedRow?.installedAt && (
              <span className="mod-version-meta">
                安装于 {formatDate(installedRow.installedAt, false)}
              </span>
            )}
          </div>
        </div>
      </div>

      <p className="mod-card-summary">{mod.summary}</p>

      <ul className="mod-highlights">
        {(mod.highlights || []).map((item, idx) => (
          <li key={idx}>
            <Check size={13} />
            <span>{item}</span>
          </li>
        ))}
      </ul>

      {mod.tags?.length > 0 && (
        <div className="mod-tags">
          {mod.tags.map((tag) => (
            <span key={tag} className="mod-tag">
              {tag}
            </span>
          ))}
        </div>
      )}

      <div className="mod-card-foot">
        {isInstalled ? (
          <>
            <button
              type="button"
              className="primary mod-btn-main"
              onClick={() => go(mod.route)}
              disabled={isBusy}
            >
              <ExternalLink size={15} />
              打开工作台
            </button>
            <button
              type="button"
              className={'outline mod-btn-pin ' + (installedRow.pinned ? 'is-pinned' : '')}
              onClick={() => onTogglePin(mod, !installedRow.pinned)}
              disabled={isBusy}
              title={installedRow.pinned ? '从「更多」菜单取消固定' : '固定到「更多」菜单'}
            >
              {installedRow.pinned ? <Pin size={14} /> : <PinOff size={14} />}
              {installedRow.pinned ? '已固定入口' : '固定到菜单'}
            </button>
            <button
              type="button"
              className="ghost mod-btn-remove"
              onClick={() => onRequestUninstall({ ...mod, revision: installedRow.revision })}
              disabled={isBusy}
            >
              <Trash2 size={14} />
              卸载
            </button>
          </>
        ) : isAvailable ? (
          <>
            <button
              type="button"
              className="primary mod-btn-main"
              onClick={() => onInstall(mod)}
              disabled={isBusy}
            >
              <Download size={15} />
              {isBusy ? '正在安装…' : '安装模块'}
            </button>
            {isCustom ? (
              <button
                type="button"
                className="ghost mod-btn-remove"
                onClick={() => onDeleteCustom(mod)}
                disabled={isBusy}
              >
                <Trash2 size={14} />
                删除扩展
              </button>
            ) : (
              <span className="mod-foot-hint">未安装时完全不启用接口与菜单</span>
            )}
          </>
        ) : (
          <>
            <button type="button" className="outline mod-btn-main" disabled>
              <Clock size={14} />
              规划建设中
            </button>
            <span className="mod-foot-hint">{industry?.shortLabel}垂直扩展</span>
          </>
        )}
      </div>
    </article>
  )
}

export function ModulesPage() {
  const { data, refresh, toast, startDraft } = useStack()
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState(null)
  const [uninstallTarget, setUninstallTarget] = useState(null)
  const [showBuilder, setShowBuilder] = useState(false)

  const customExtensions = data.customExtensions || []
  const catalog = useMemo(() => mergeCatalog(customExtensions), [customExtensions])
  const installedList = data.modules || []
  const installedMap = useMemo(
    () => new Map(installedList.map((row) => [row.moduleId, row])),
    [installedList],
  )

  const availableCount = catalog.filter((m) => m.status === 'available').length
  const customCount = customExtensions.length
  const installedCount = installedList.filter((r) => Boolean(getModule(r.moduleId, customExtensions))).length
  const pinnedCount = installedList.filter((r) => r.pinned && Boolean(getModule(r.moduleId, customExtensions))).length

  const normalizedQuery = query.trim().toLowerCase()

  const filteredModules = useMemo(() => {
    return catalog.filter((mod) => {
      if (filter === 'installed' && !installedMap.has(mod.id)) return false
      if (filter === 'custom' && mod.builtin) return false
      if (!['all', 'installed', 'custom'].includes(filter) && mod.industry !== filter) return false
      if (!normalizedQuery) return true
      const industry = INDUSTRY_MAP.get(mod.industry)
      const haystack = [
        mod.name,
        mod.shortName,
        mod.summary,
        ...(mod.highlights || []),
        ...(mod.tags || []),
        industry?.label || '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(normalizedQuery)
    })
  }, [catalog, filter, installedMap, normalizedQuery])

  const groupedByIndustry = useMemo(() => {
    const groups = []
    for (const ind of MODULE_INDUSTRIES) {
      const items = filteredModules.filter((m) => m.industry === ind.id)
      if (items.length) groups.push({ industry: ind, items })
    }
    return groups
  }, [filteredModules])

  async function handleInstall(mod) {
    if (busyId) return
    setBusyId(mod.id)
    try {
      await api('modules', { op: 'install', moduleId: mod.id, pinned: true })
      await refresh()
      toast(`已安装「${mod.name}」，已添加到「更多」的已安装扩展区`)
    } catch (err) {
      toast(err.message || '安装失败，请稍后重试。')
    } finally {
      setBusyId(null)
    }
  }

  async function handleTogglePin(mod, nextPinned) {
    if (busyId) return
    setBusyId(mod.id)
    try {
      await api('modules', { op: 'pin', moduleId: mod.id, pinned: nextPinned })
      await refresh()
      toast(nextPinned ? `已将「${mod.shortName}」固定到菜单` : `已取消菜单固定「${mod.shortName}」`)
    } catch (err) {
      toast(err.message || '更新菜单固定状态失败。')
    } finally {
      setBusyId(null)
    }
  }

  async function prepareRemoval(mod, permanent = false) {
    if (busyId) return
    setBusyId(mod.id)
    try {
      const { installed, customExtensions } = await api('modules')
      const extension = customExtensions.find((entry) => entry.id === mod.id)
      const active = installed.find((entry) => entry.moduleId === mod.id)
      const changed = !mod.builtin && (!extension || extension.uid !== mod.uid || extension.version !== mod.schemaVersion)
      if (changed || (permanent ? active : !active)) {
        await refresh()
        toast('扩展或安装状态已变化，请核对最新记录。')
        return
      }
      // Acquire the version when opening confirmation. A change while the
      // confirmation is open is still rejected by the server.
      if (!permanent) {
        setUninstallTarget({ ...mod, revision: active.revision })
        return
      }
      if (!window.confirm(`要永久删除「${mod.name}」及其全部记录吗？此操作无法撤销。`)) return
      await api('extensions', {
        op: 'delete', id: mod.id, version: mod.schemaVersion, uid: mod.uid, revision: extension.revision,
      })
      await refresh()
      toast(`已永久删除自定义扩展「${mod.name}」`)
    } catch (err) {
      if (err.status === 404 || err.status === 409) await refresh()
      toast(err.message || '未能核对扩展状态，请重试。')
    } finally {
      setBusyId(null)
    }
  }

  function createViaChat() {
    startDraft('帮我创建一个自定义行业扩展并安装：名称叫「」，归类到【】，包含以下字段：')
  }

  const activeIndustry = INDUSTRY_MAP.get(filter)

  return (
    <div className="mod-page">
      <PageShell
        title="行业扩展中心"
        subtitle="将专业垂直模块按行业归类、按需安装；也可直接在对话中让 AI 为你创建并安装专属扩展。"
        badge={<span className="sp-pill accent">{installedCount} / {availableCount} 已安装</span>}
        headerActions={
          <>
            <div className="mod-search-box">
              <Search size={15} />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索扩展名、行业或能力…"
                aria-label="搜索行业扩展"
              />
            </div>
            <button type="button" className="outline" onClick={() => setShowBuilder(true)}>
              <Plus size={15} />
              手动创建
            </button>
            <button type="button" className="primary" onClick={createViaChat}>
              <MessageSquarePlus size={15} />
              对话创建扩展
            </button>
          </>
        }
      >
        <div className="sp-kpi-grid">
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <CheckCircle2 size={14} /> 已安装扩展
            </span>
            <strong className="sp-kpi-value ok">{installedCount}</strong>
            <span className="sp-kpi-sub">共 {availableCount} 个现成模块可立即可装</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <Pin size={14} /> 已固定到菜单
            </span>
            <strong className="sp-kpi-value accent">{pinnedCount}</strong>
            <span className="sp-kpi-sub">仅展示你常用的高频垂直入口</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <Layers size={14} /> 覆盖行业分类
            </span>
            <strong className="sp-kpi-value">{MODULE_INDUSTRIES.length}</strong>
            <span className="sp-kpi-sub">按职业场景解耦通用与专业能力</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <Sparkles size={14} /> 自定义扩展
            </span>
            <strong className="sp-kpi-value">{customCount}</strong>
            <span className="sp-kpi-sub">支持在对话里一句话创建并安装</span>
          </div>
        </div>

        <LiquidTabs className="mod-filter-bar" role="tablist" aria-label="按行业筛选扩展模块">
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            className={'mod-filter-pill ' + (filter === 'all' ? 'active' : '')}
            onClick={() => setFilter('all')}
          >
            全部行业
            <span className="mod-pill-count">{catalog.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'installed'}
            className={'mod-filter-pill ' + (filter === 'installed' ? 'active' : '')}
            onClick={() => setFilter('installed')}
          >
            已安装
            <span className="mod-pill-count">{installedCount}</span>
          </button>
          {customCount > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'custom'}
              className={'mod-filter-pill ' + (filter === 'custom' ? 'active' : '')}
              onClick={() => setFilter('custom')}
            >
              我创建的
              <span className="mod-pill-count">{customCount}</span>
            </button>
          )}
          {MODULE_INDUSTRIES.map((ind) => {
            const count = catalog.filter((m) => m.industry === ind.id).length
            return (
              <button
                key={ind.id}
                type="button"
                role="tab"
                aria-selected={filter === ind.id}
                className={'mod-filter-pill ' + (filter === ind.id ? 'active' : '')}
                style={{ '--mod-color': ind.color }}
                onClick={() => setFilter(ind.id)}
              >
                <span className="mod-industry-dot" />
                {ind.label}
                <span className="mod-pill-count">{count}</span>
              </button>
            )
          })}
        </LiquidTabs>

        {activeIndustry && (
          <div className="mod-industry-banner" style={{ '--mod-color': activeIndustry.color }}>
            <span className="mod-industry-dot large" />
            <div>
              <strong>{activeIndustry.label}</strong>
              <p>{activeIndustry.description}</p>
            </div>
          </div>
        )}

        {!filteredModules.length ? (
          <div className="soul-page-card mod-empty">
            <Blocks size={32} />
            <h3>
              {filter === 'installed'
                ? '当前尚未安装任何行业扩展'
                : '未找到匹配的行业扩展模块'}
            </h3>
            <p className="muted">
              {filter === 'installed'
                ? '你可以按所属行业安装内置专业模块，或在对话中让 AI 为你创建专属扩展。'
                : '试试更换行业分类或清空搜索关键词。'}
            </p>
            <div className="row" style={{ gap: 10 }}>
              <button
                type="button"
                className="outline"
                onClick={() => {
                  setFilter('all')
                  setQuery('')
                }}
              >
                查看全部行业扩展
              </button>
              <button type="button" className="primary" onClick={createViaChat}>
                <MessageSquarePlus size={15} /> 对话创建扩展
              </button>
            </div>
          </div>
        ) : filter === 'all' ? (
          <div className="mod-industry-sections">
            {groupedByIndustry.map(({ industry, items }) => (
              <section key={industry.id} className="mod-industry-group">
                <div className="mod-group-head" style={{ '--mod-color': industry.color }}>
                  <div className="mod-group-title">
                    <span className="mod-industry-dot large" />
                    <h2>{industry.label}</h2>
                    <span className="mod-group-count">{items.length} 个模块</span>
                  </div>
                  <p>{industry.description}</p>
                </div>
                <div className="mod-card-grid">
                  {items.map((mod) => (
                    <ModuleCard
                      key={mod.id}
                      mod={mod}
                      installedRow={installedMap.get(mod.id) || null}
                      busyId={busyId}
                      onInstall={handleInstall}
                      onTogglePin={handleTogglePin}
                      onRequestUninstall={prepareRemoval}
                      onDeleteCustom={(mod) => prepareRemoval(mod, true)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="mod-card-grid">
            {filteredModules.map((mod) => (
              <ModuleCard
                key={mod.id}
                mod={mod}
                installedRow={installedMap.get(mod.id) || null}
                busyId={busyId}
                onInstall={handleInstall}
                onTogglePin={handleTogglePin}
                onRequestUninstall={prepareRemoval}
                onDeleteCustom={(mod) => prepareRemoval(mod, true)}
              />
            ))}
          </div>
        )}
      </PageShell>

      {uninstallTarget && (
        <UninstallModuleView
          mod={uninstallTarget}
          onClose={() => setUninstallTarget(null)}
        />
      )}

      {showBuilder && <CustomExtensionBuilder onClose={() => setShowBuilder(false)} />}
    </div>
  )
}

export function ModuleNotInstalledPage({ moduleId }) {
  const { data, refresh, toast } = useStack()
  const [busy, setBusy] = useState(false)
  const mod = getModule(moduleId, data.customExtensions || [])
  const industry = mod ? INDUSTRY_MAP.get(mod.industry) : null

  if (!mod) {
    return (
      <div className="mod-page">
        <PageShell title="扩展不存在" onBack={() => go('modules')} backLabel="扩展中心">
          <div className="soul-page-card mod-empty">
            <Lock size={32} />
            <h3>未找到对应的行业扩展</h3>
            <button type="button" className="primary" onClick={() => go('modules')}>
              前往行业扩展中心
            </button>
          </div>
        </PageShell>
      </div>
    )
  }

  async function installAndEnter() {
    if (busy) return
    setBusy(true)
    try {
      await api('modules', { op: 'install', moduleId: mod.id, pinned: true })
      await refresh()
      toast(`已安装「${mod.name}」`)
    } catch (err) {
      toast(err.message || '安装失败，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mod-page">
      <PageShell
        title={mod.name}
        subtitle={`垂直行业扩展 · ${industry?.label || ''}`}
        badge={<span className="sp-pill">未安装</span>}
        onBack={() => go('modules')}
        backLabel="扩展中心"
      >
        <div className="soul-page-card mod-gate-card">
          <div className="mod-gate-hero">
            <div className="mod-icon-badge large" style={{ '--mod-color': industry?.color || '#6653df' }}>
              <ModuleIcon name={mod.icon} size={28} />
            </div>
            <div>
              <div className="mod-card-meta" style={{ marginBottom: 6 }}>
                <span className="mod-industry-chip" style={{ '--mod-color': industry?.color || '#6653df' }}>
                  <span className="mod-industry-dot" />
                  所属行业：{industry?.label}
                </span>
                <span className="sp-pill">
                  <Lock size={12} /> 接口已关闭
                </span>
              </div>
              <h2>「{mod.name}」尚未安装</h2>
              <p className="muted">
                为了保持通用工作区简洁清爽，行业专业模块默认不随系统启用。在安装之前，本页面及对应后端接口均处于关闭状态。
              </p>
            </div>
          </div>

          <p className="mod-gate-summary">{mod.summary}</p>

          <ul className="mod-highlights">
            {(mod.highlights || []).map((item, idx) => (
              <li key={idx}>
                <Check size={14} />
                <span>{item}</span>
              </li>
            ))}
          </ul>

          <div className="mod-gate-actions">
            <button type="button" className="primary" onClick={installAndEnter} disabled={busy}>
              <Download size={16} />
              {busy ? '正在安装并初始化…' : '立即安装并进入'}
            </button>
            <button type="button" className="outline" onClick={() => go('modules')} disabled={busy}>
              <Blocks size={15} />
              浏览全部行业扩展
            </button>
          </div>
        </div>
      </PageShell>
    </div>
  )
}
