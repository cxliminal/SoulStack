import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Star,
  RefreshCw,
  Plus,
  Sparkles,
  Download,
  Search,
  FolderPlus,
  Folder,
  Tag,
  Code2,
  GitFork,
  ExternalLink,
  BookOpen,
  Pencil,
  Trash2,
  KeyRound,
  CheckCircle2,
  LayoutGrid,
  List,
  ListTodo,
  SlidersHorizontal,
  ShieldCheck,
  Inbox,
  Check,
  X,
} from 'lucide-react'
import { api, Busy, useStack, formatDate } from './common'
import { Modal, EditorForm, PageShell } from './page-shell'
import { LiquidTabs } from './liquid'
import './github-stars.css'

const STATUS_META = {
  explore: { label: '待探索', tone: '' },
  trying: { label: '试用中', tone: 'accent' },
  active: { label: '主力在用', tone: 'ok' },
  archived: { label: '已归档', tone: '' },
}

const COLOR_SWATCHES = ['#6653df', '#e11d48', '#2563eb', '#19866e', '#d97706', '#7c3aed', '#0891b2', '#475569']

const LANG_COLORS = {
  TypeScript: '#3178c6',
  JavaScript: '#f1e05a',
  Python: '#3572a5',
  Go: '#00add8',
  Rust: '#dea584',
  Java: '#b07219',
  'C++': '#f34b7d',
  C: '#555555',
  Swift: '#f05138',
  Kotlin: '#a97bff',
  Vue: '#41b883',
  Shell: '#89e051',
  HTML: '#e34c26',
  CSS: '#563d7c',
}

function fmtCount(n) {
  const num = Number(n) || 0
  if (num >= 10000) return `${(num / 1000).toFixed(1)}k`
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`
  return String(num)
}

function syncMessage({ syncedCount, truncated }) {
  const stats = `已同步 ${syncedCount} 个仓库，保留了本地分类和笔记`
  return truncated ? `${stats}。已达到同步页数上限，可能还有更多收藏。` : stats
}

function SyncSettingsPage({ config, onClose, onSynced }) {
  const { toast } = useStack()
  const [username, setUsername] = useState(config?.username || '')
  const [token, setToken] = useState('')
  const [clearToken, setClearToken] = useState(false)
  const [maxPages, setMaxPages] = useState(5)
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')

  async function saveOnly(e) {
    e.preventDefault()
    if (busy || syncing) return
    setBusy(true)
    setError('')
    try {
      const next = await api('github-stars/config', {
        username: username.trim(),
        ...(token.trim() ? { token: token.trim() } : {}),
        ...(clearToken ? { clearToken: true } : {}),
      })
      toast('已保存 GitHub 同步配置')
      onSynced?.(next)
      onClose?.()
    } catch (err) {
      setError(err.message || '保存配置失败。')
    } finally {
      setBusy(false)
    }
  }

  async function runSync() {
    if (busy || syncing) return
    setSyncing(true)
    setError('')
    try {
      const res = await api('github-stars/sync', {
        username: username.trim(),
        ...(token.trim() ? { token: token.trim() } : {}),
        maxPages,
        clearToken,
        saveConfig: true,
      })
      toast(syncMessage(res))
      onSynced?.(res.state)
      onClose?.()
    } catch (err) {
      setError(err.message || '同步失败，请检查用户名、Token 或网络连接。')
    } finally {
      setSyncing(false)
    }
  }

  return (
    <Modal
      title="GitHub 同步设置"
      subtitle="填写 GitHub 用户名即可同步公开 Star；配置 Personal Access Token 后可突破 60 次/小时限额并同步私有仓库。"
      onClose={onClose}
      className="narrow"
    >
      <EditorForm
        className="ce-form sync-settings"
        onSubmit={saveOnly}
        error={error}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose} disabled={busy || syncing}>
              取消
            </button>
            <button type="submit" className="outline" disabled={busy || syncing}>
              {busy ? '正在保存…' : '仅保存配置'}
            </button>
            <button
              type="button"
              className="primary"
              onClick={runSync}
              disabled={busy || syncing || (!username.trim() && !token.trim() && (clearToken || !config?.hasToken))}
            >
              <RefreshCw size={15} className={syncing ? 'spin' : ''} />
              {syncing ? '正在同步 GitHub Stars…' : '保存并立即同步'}
            </button>
          </>
        }
      >
        <div className="ce-field-grid">
          <label className="ce-field">
            <span>GitHub 用户名</span>
            <input
              data-focus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="例如：torvalds 或你的 GitHub 账号名"
            />
          </label>
          <label className="ce-field">
            <span>单次同步上限</span>
            <select value={maxPages} onChange={(e) => setMaxPages(Number(e.target.value))}>
              <option value={2}>最多 200 个仓库（2 页）</option>
              <option value={5}>最多 500 个仓库（5 页）</option>
              <option value={10}>最多 1,000 个仓库（10 页）</option>
              <option value={20}>最多 2,000 个仓库（20 页）</option>
            </select>
          </label>
          <label className="ce-field span-2">
            <span>
              Personal Access Token（可选，本机 AES-256-GCM 加密存储）
              {config?.hasToken && !clearToken && (
                <span className="sp-pill ok" style={{ marginLeft: 8 }}>
                  <ShieldCheck size={12} /> 已加密保存
                </span>
              )}
            </span>
            <input
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => {
                setToken(e.target.value)
                if (e.target.value) setClearToken(false)
              }}
              placeholder={config?.hasToken ? '留空保持已保存的 Token；输入新值则替换' : 'ghp_xxxx 或 github_pat_xxxx（只需只读权限）'}
            />
          </label>
        </div>

        {config?.hasToken && (
          <label className="ce-checkbox-row">
            <input
              type="checkbox"
              checked={clearToken}
              onChange={(e) => {
                setClearToken(e.target.checked)
                if (e.target.checked) setToken('')
              }}
            />
            <span>清除已保存的 Personal Access Token</span>
          </label>
        )}

        {config?.rateLimitRemaining != null && (
          <div className="ghs-rate-note">
            上次同步剩余 API 配额：<strong>{config.rateLimitRemaining}</strong> 次
            {config.lastSyncedAt ? ` · 上次同步于 ${formatDate(config.lastSyncedAt, true)}` : ''}
          </div>
        )}
      </EditorForm>
    </Modal>
  )
}

function AddRepoPage({ categories, onClose, onAdded }) {
  const { toast } = useStack()
  const [repoUrl, setRepoUrl] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [status, setStatus] = useState('explore')
  const [tagsText, setTagsText] = useState('')
  const [zhSummary, setZhSummary] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const customTags = tagsText
        .split(/[,，、]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const res = await api('github-stars/repos', {
        repoUrl: repoUrl.trim(),
        categoryId: categoryId || null,
        status,
        customTags,
        zhSummary: zhSummary.trim(),
        notes: notes.trim(),
      })
      toast(`已添加仓库「${res.repo.fullName}」`)
      await onAdded?.()
      onClose?.()
    } catch (err) {
      setError(err.message || '添加仓库失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="手动添加 GitHub 仓库"
      subtitle="粘贴 GitHub 链接或 owner/repo，自动抓取星标数、语言与 Topics（离线也可手动录入）。"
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
            <button type="submit" className="primary" disabled={busy || !repoUrl.trim()}>
              <Plus size={15} />
              {busy ? '正在拉取并保存…' : '添加到 Star 库'}
            </button>
          </>
        }
      >
        <label className="ce-field">
          <span>
            仓库地址或全名 <em className="ce-req">*</em>
          </span>
          <input
            data-focus
            required
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            placeholder="例如：https://github.com/vercel/next.js 或 langchain-ai/langgraph"
          />
        </label>
        <div className="ce-field-grid">
          <label className="ce-field">
            <span>归属分类</span>
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">暂不分类（后续可用 AI 自动分类）</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="ce-field">
            <span>使用状态</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              {Object.entries(STATUS_META).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <label className="ce-field span-2">
            <span>自定义标签（逗号分隔）</span>
            <input
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="例如：Agent, 开源框架, 值得源码精读"
            />
          </label>
          <label className="ce-field span-2">
            <span>一句话中文摘要（可选）</span>
            <input
              value={zhSummary}
              onChange={(e) => setZhSummary(e.target.value)}
              placeholder="用一句话记住这个仓库的核心价值…"
            />
          </label>
          <label className="ce-field span-2">
            <span>个人笔记（可选）</span>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="记录应用场景、坑点或后续调研计划…"
            />
          </label>
        </div>
      </EditorForm>
    </Modal>
  )
}

function CategoryEditorPage({ category = null, onClose, onSaved }) {
  const { toast } = useStack()
  const [name, setName] = useState(category?.name || '')
  const [color, setColor] = useState(category?.color || '#6653df')
  const [description, setDescription] = useState(category?.description || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api('github-stars/categories', {
        op: category ? 'update' : 'create',
        ...(category ? { id: category.id } : {}),
        name: name.trim(),
        color,
        description: description.trim(),
      })
      toast(category ? `已更新分类「${name.trim()}」` : `已新建分类「${name.trim()}」`)
      await onSaved?.()
      onClose?.()
    } catch (err) {
      setError(err.message || '保存分类失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={category ? `编辑分类 · ${category.name}` : '新建 Star 分类夹'}
      subtitle="用清晰的分类维度管理 GitHub 仓库，AI 自动分类也会优先复用你的分类体系。"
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
            <button type="submit" className="primary" disabled={busy || !name.trim()}>
              {busy ? '正在保存…' : category ? '保存分类' : '创建分类'}
            </button>
          </>
        }
      >
        <label className="ce-field">
          <span>
            分类名称 <em className="ce-req">*</em>
          </span>
          <input
            data-focus
            required
            maxLength={50}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：Rust 系统编程 / Agent 工作流 / 独立开发模板"
          />
        </label>
        <div className="ce-field">
          <span>标识色</span>
          <div className="ghs-swatch-row">
            {COLOR_SWATCHES.map((sw) => (
              <button
                key={sw}
                type="button"
                className={'ghs-swatch ' + (color.toLowerCase() === sw ? 'selected' : '')}
                style={{ background: sw }}
                onClick={() => setColor(sw)}
                aria-label={sw}
                aria-pressed={color.toLowerCase() === sw}
              >
                {color.toLowerCase() === sw && <Check size={13} color="#fff" />}
              </button>
            ))}
          </div>
        </div>
        <label className="ce-field">
          <span>分类说明（AI 归类时会参考此说明）</span>
          <textarea
            rows={2}
            maxLength={200}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="说明哪些类型的仓库应归入此类…"
          />
        </label>
      </EditorForm>
    </Modal>
  )
}

function RepoDetailPage({ repo, categories, onClose, onUpdated, onDeleted }) {
  const { edit, toast } = useStack()
  const [categoryId, setCategoryId] = useState(repo.categoryId || '')
  const [status, setStatus] = useState(repo.status || 'explore')
  const [rating, setRating] = useState(repo.rating || 0)
  const [tagsText, setTagsText] = useState((repo.customTags || []).join(', '))
  const [zhSummary, setZhSummary] = useState(repo.zhSummary || '')
  const [notes, setNotes] = useState(repo.notes || '')
  const [saving, setSaving] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [readme, setReadme] = useState('')
  const [readmeLoading, setReadmeLoading] = useState(false)
  const [readmeError, setReadmeError] = useState('')

  // Preserve fields being typed when a background refresh or AI classification finishes.
  const baseline = useRef(repo)
  useEffect(() => {
    const prev = baseline.current
    setCategoryId((v) => v === (prev.categoryId || '') ? repo.categoryId || '' : v)
    setStatus((v) => v === (prev.status || 'explore') ? repo.status || 'explore' : v)
    setRating((v) => v === (prev.rating || 0) ? repo.rating || 0 : v)
    setTagsText((v) => v === (prev.customTags || []).join(', ') ? (repo.customTags || []).join(', ') : v)
    setZhSummary((v) => v === (prev.zhSummary || '') ? repo.zhSummary || '' : v)
    setNotes((v) => v === (prev.notes || '') ? repo.notes || '' : v)
    baseline.current = repo
  }, [repo])

  async function save(e) {
    e?.preventDefault?.()
    if (saving) return
    setSaving(true)
    try {
      const customTags = tagsText
        .split(/[,，、]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      await api(`github-stars/repos/${repo.id}`, {
        revision: repo.revision,
        categoryId: categoryId || null,
        status,
        rating: rating || null,
        customTags,
        zhSummary: zhSummary.trim(),
        notes: notes.trim(),
      })
      toast('已保存仓库整理信息')
      await onUpdated?.()
    } catch (err) {
      toast(err.message || '保存失败。')
    } finally {
      setSaving(false)
    }
  }

  async function runSingleAiClassify() {
    if (aiBusy) return
    setAiBusy(true)
    try {
      const res = await api('github-stars/ai-classify', { repoIds: [repo.id] })
      toast(res.classifiedCount ? 'AI 已更新分类、摘要与标签' : '仓库有新更改或未收到有效分类，已保留原内容')
      await onUpdated?.(res.state)
    } catch (err) {
      toast(err.message || 'AI 分类失败。')
    } finally {
      setAiBusy(false)
    }
  }

  async function loadReadme() {
    if (readmeLoading) return
    setReadmeLoading(true)
    setReadmeError('')
    try {
      const res = await api(`github-stars/repos/${repo.id}/readme${readme ? '?refresh=1' : ''}`)
      setReadme(res.readme || '')
    } catch (err) {
      setReadmeError(err.message || '拉取 README 失败。')
    } finally {
      setReadmeLoading(false)
    }
  }

  async function removeRepo() {
    try {
      await api(`github-stars/repos/${repo.id}`, { op: 'delete', revision: repo.revision })
      toast(`已移除「${repo.fullName}」`)
      await onDeleted?.()
      onClose?.()
    } catch (err) {
      toast(err.message || '移除失败。')
    }
  }

  function convertToTask() {
    onClose?.()
    edit({
      kind: 'task',
      title: `研究开源仓库 ${repo.fullName}`,
      description: `${repo.htmlUrl}\n${zhSummary || repo.description || ''}\n${notes ? '\n笔记：' + notes : ''}`.trim(),
    })
  }

  return (
    <Modal
      title={repo.fullName}
      subtitle={repo.description || 'GitHub Star 仓库详情与个人知识整理'}
      badge={
        <span className="sp-pill accent">
          <Star size={12} /> {fmtCount(repo.stargazersCount)}
        </span>
      }
      onClose={onClose}
      card={false}
      headerActions={
        <>
          <button type="button" className="outline" onClick={runSingleAiClassify} disabled={aiBusy}>
            <Sparkles size={14} />
            {aiBusy ? 'AI 归类中…' : 'AI 归类与摘要'}
          </button>
          <button type="button" className="outline" onClick={convertToTask}>
            <ListTodo size={14} />
            转为待办
          </button>
          <a href={repo.htmlUrl} target="_blank" rel="noreferrer" className="button outline">
            <ExternalLink size={14} />
            GitHub 原页
          </a>
        </>
      }
    >
      <div className="sp-two-col">
        <form className="soul-page-card ce-form" onSubmit={save}>
          <div className="ghs-detail-meta">
            {repo.language && (
              <span className="ghs-meta-pill">
                <span className="ghs-lang-dot" style={{ background: LANG_COLORS[repo.language] || '#6653df' }} />
                {repo.language}
              </span>
            )}
            <span className="ghs-meta-pill">
              <Star size={12} /> {repo.stargazersCount.toLocaleString('en-US')} Stars
            </span>
            <span className="ghs-meta-pill">
              <GitFork size={12} /> {repo.forksCount.toLocaleString('en-US')} Forks
            </span>
            {repo.license && <span className="ghs-meta-pill">{repo.license}</span>}
            {repo.pushedAt && <span className="ghs-meta-pill">更新于 {formatDate(repo.pushedAt, false)}</span>}
          </div>

          <div className="ce-field-grid">
            <label className="ce-field">
              <span>分类夹</span>
              <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">未分类</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="ce-field">
              <span>使用状态</span>
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                {Object.entries(STATUS_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="ce-field">
            <span>实用评分</span>
            <div className="ce-rating-row">
              {[1, 2, 3, 4, 5].map((s) => (
                <button
                  key={s}
                  type="button"
                  className={'ce-star ' + (rating >= s ? 'on' : '')}
                  onClick={() => setRating(rating === s ? 0 : s)}
                  aria-label={`${s} 星`}
                >
                  <Star size={18} fill={rating >= s ? 'currentColor' : 'none'} />
                </button>
              ))}
            </div>
          </div>

          <label className="ce-field">
            <span>中文一句话摘要</span>
            <input
              value={zhSummary}
              onChange={(e) => setZhSummary(e.target.value)}
              placeholder="概括这个项目的核心卖点与适用场景…"
            />
          </label>

          <label className="ce-field">
            <span>自定义标签（逗号分隔）</span>
            <input
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="例如：生产可用, CLI, 灵感参考"
            />
          </label>

          {repo.topics?.length > 0 && (
            <div className="ce-field">
              <span>GitHub Topics</span>
              <div className="mod-tags">
                {repo.topics.map((t) => (
                  <span key={t} className="mod-tag">
                    #{t}
                  </span>
                ))}
              </div>
            </div>
          )}

          <label className="ce-field">
            <span>个人笔记与踩坑记录</span>
            <textarea
              rows={5}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="记录安装命令、对比竞品结论或适合用在哪个项目…"
            />
          </label>

          <div className="ce-form-actions" style={{ justifyContent: 'space-between' }}>
            <button type="button" className="ghost mod-btn-remove" style={{ marginLeft: 0 }} onClick={removeRepo}>
              <Trash2 size={14} /> 从本地移除
            </button>
            <button type="submit" className="primary" disabled={saving}>
              {saving ? '正在保存…' : '保存更改'}
            </button>
          </div>
        </form>

        <div className="soul-page-card ghs-readme-card">
          <div className="ce-section-row">
            <h3 className="mod-section-title" style={{ margin: 0 }}>
              <BookOpen size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />
              README 速览
            </h3>
            <button type="button" className="outline" onClick={loadReadme} disabled={readmeLoading}>
              <RefreshCw size={13} className={readmeLoading ? 'spin' : ''} />
              {readmeLoading ? '拉取中…' : readme ? '重新拉取' : '加载 README'}
            </button>
          </div>
          {readmeError && <div className="mod-error-box">{readmeError}</div>}
          {readme ? (
            <pre className="ghs-readme-pre">{readme}</pre>
          ) : (
            <div className="ghs-readme-empty">
              <BookOpen size={28} />
              <p>点击「加载 README」即时从 GitHub 拉取并缓存在本地，方便快速回顾用法。</p>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

export function GithubStarsPage({ id } = {}) {
  const { toast } = useStack()
  const [state, setState] = useState(null)
  const [loading, setLoading] = useState(true)
  const [catFilter, setCatFilter] = useState('all') // 'all' | 'uncategorized' | categoryId
  const [statusFilter, setStatusFilter] = useState('all')
  const [langFilter, setLangFilter] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState('starred') // 'starred' | 'stars' | 'updated' | 'rating'
  const [viewMode, setViewMode] = useState('cards') // 'cards' | 'list'
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [batchCategoryId, setBatchCategoryId] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)

  // Sub-pages (zero <dialog>)
  const [showSync, setShowSync] = useState(false)
  const [showAddRepo, setShowAddRepo] = useState(false)
  const [catEditor, setCatEditor] = useState(null) // null | { category: null | obj }
  const [detailRepoId, setDetailRepoId] = useState(id || null)

  const load = useCallback(async () => {
    try {
      const next = await api('github-stars/state')
      setState(next)
    } catch (err) {
      toast(err.message || '加载 GitHub Star 数据失败。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const categories = state?.categories || []
  const repos = state?.repos || []
  const stats = state?.stats || { total: 0, categorized: 0, uncategorized: 0, activeCount: 0, tryingCount: 0, languageCount: 0 }
  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories])

  const filteredRepos = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = repos.filter((r) => {
      if (catFilter === 'uncategorized' && r.categoryId) return false
      if (catFilter !== 'all' && catFilter !== 'uncategorized' && r.categoryId !== catFilter) return false
      if (statusFilter !== 'all' && r.status !== statusFilter) return false
      if (langFilter && r.language !== langFilter) return false
      if (tagFilter) {
        const allTags = [...(r.customTags || []), ...(r.topics || [])]
        if (!allTags.includes(tagFilter)) return false
      }
      if (!q) return true
      const hay = [
        r.fullName,
        r.description,
        r.zhSummary,
        r.language,
        r.notes,
        ...(r.topics || []),
        ...(r.customTags || []),
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
    return [...list].sort((a, b) => {
      if (sortBy === 'stars') return (b.stargazersCount || 0) - (a.stargazersCount || 0)
      if (sortBy === 'rating') return (b.rating || 0) - (a.rating || 0) || (b.stargazersCount || 0) - (a.stargazersCount || 0)
      if (sortBy === 'updated') return String(b.pushedAt || '').localeCompare(String(a.pushedAt || ''))
      return String(b.starredAt || b.createdAt || '').localeCompare(String(a.starredAt || a.createdAt || ''))
    })
  }, [repos, catFilter, statusFilter, langFilter, tagFilter, query, sortBy])

  const detailRepo = useMemo(() => repos.find((r) => r.id === detailRepoId) || null, [repos, detailRepoId])

  function toggleSelect(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function quickSync() {
    if (!state?.config?.username && !state?.config?.hasToken) {
      setShowSync(true)
      return
    }
    if (syncing) return
    setSyncing(true)
    try {
      const res = await api('github-stars/sync', {})
      setState(res.state)
      toast(syncMessage(res))
    } catch (err) {
      toast(err.message || '同步失败，可在同步设置中检查账号或 Token。')
    } finally {
      setSyncing(false)
    }
  }

  async function runAiClassify() {
    if (aiBusy) return
    setAiBusy(true)
    const ids = [...selectedIds]
    let applied = 0
    let skipped = 0
    try {
      // The model handles 25 entries at a time. Retain selections that still need attention.
      for (let offset = 0; offset < Math.max(ids.length, 1); offset += 25) {
        const body = ids.length ? { repoIds: ids.slice(offset, offset + 25) } : { limit: 15 }
        const res = await api('github-stars/ai-classify', body)
        if (res.state) setState(res.state)
        if (res.appliedIds?.length) {
          const done = new Set(res.appliedIds)
          setSelectedIds((prev) => new Set([...prev].filter((id) => !done.has(id))))
        }
        applied += res.classifiedCount
        skipped += res.skippedCount || 0
      }
      const msg = applied || skipped ? `AI 已分类 ${applied} 个仓库` : '当前没有待分类仓库'
      toast(skipped ? `${msg}，跳过 ${skipped} 个已变更或未收到有效分类的仓库` : msg)
    } catch (err) {
      toast((applied ? `已完成 ${applied} 个仓库，其余仍保留选中。` : '') + (err.message || 'AI 分类失败，请检查默认模型设置。'))
    } finally {
      setAiBusy(false)
    }
  }

  async function quickAssignCategory(repoId, categoryId) {
    try {
      await api(`github-stars/repos/${repoId}`, { categoryId: categoryId || null, revision: repos.find((r) => r.id === repoId)?.revision })
      await load()
    } catch (err) {
      toast(err.message || '更新分类失败。')
    }
  }

  async function applyBatchCategorize() {
    if (!selectedIds.size) return
    try {
      const res = await api('github-stars/repos/batch', {
        op: 'categorize',
        repoIds: [...selectedIds],
        categoryId: batchCategoryId || null,
      })
      toast(`已批量更新 ${res.affected} 个仓库的分类`)
      setSelectedIds(new Set())
      await load()
    } catch (err) {
      toast(err.message || '批量分类失败。')
    }
  }

  async function applyBatchStatus(status) {
    if (!selectedIds.size) return
    try {
      const res = await api('github-stars/repos/batch', {
        op: 'status',
        repoIds: [...selectedIds],
        status,
      })
      toast(`已批量标记 ${res.affected} 个仓库为「${STATUS_META[status]?.label}」`)
      setSelectedIds(new Set())
      await load()
    } catch (err) {
      toast(err.message || '批量更新状态失败。')
    }
  }

  async function deleteCategory(cat) {
    try {
      await api('github-stars/categories', { op: 'delete', id: cat.id })
      if (catFilter === cat.id) setCatFilter('all')
      toast(`已删除分类「${cat.name}」（仓库已移至未分类）`)
      await load()
    } catch (err) {
      toast(err.message || '删除分类失败。')
    }
  }

  async function exportFile(format = 'markdown') {
    try {
      const res = await fetch('/api/github-stars/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify({ format }),
      })
      if (!res.ok) throw new Error('导出失败')
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = format === 'json' ? 'soul-stack-github-stars.json' : 'awesome-github-stars.md'
      a.click()
      URL.revokeObjectURL(url)
      toast(format === 'json' ? '已导出 JSON 备份' : '已导出 Awesome Markdown 清单')
    } catch (err) {
      toast(err.message || '导出失败。')
    }
  }

  const coveragePct = stats.total ? Math.round((stats.categorized / stats.total) * 100) : 0

  return (
    <div className="ghs-page" data-testid="github-stars-workbench">
      <PageShell
        title="GitHub Star 分类管理"
        subtitle={
          state?.config?.username
            ? `已绑定 @${state.config.username}${state.config.lastSyncedAt ? ` · 上次同步 ${formatDate(state.config.lastSyncedAt, true)}` : ''}`
            : '同步并分类管理你的 GitHub Star 仓库，结合 AI 自动归类与个人笔记，告别「收藏即吃灰」。'
        }
        badge={
          state?.config?.hasToken ? (
            <span className="sp-pill ok">
              <ShieldCheck size={12} /> PAT 已加密
            </span>
          ) : null
        }
        headerActions={
          <>
            <button type="button" className="outline" onClick={runAiClassify} disabled={aiBusy || !repos.length}>
              <Sparkles size={15} />
              {aiBusy
                ? 'AI 归类中…'
                : selectedIds.size
                  ? `AI 分类所选 (${selectedIds.size})`
                  : `AI 自动分类${stats.uncategorized ? ` (${stats.uncategorized})` : ''}`}
            </button>
            <button type="button" className="outline" onClick={() => setShowAddRepo(true)}>
              <Plus size={15} />
              添加仓库
            </button>
            <button type="button" className="outline" onClick={() => exportFile('markdown')} disabled={!repos.length}>
              <Download size={15} />
              导出 Markdown
            </button>
            <button type="button" className="outline" onClick={() => setShowSync(true)}>
              <KeyRound size={15} />
              同步设置
            </button>
            <button type="button" className="primary" onClick={quickSync} disabled={syncing}>
              <RefreshCw size={15} className={syncing ? 'spin' : ''} />
              {syncing ? '同步中…' : '同步 Stars'}
            </button>
          </>
        }
      >
        <div className="sp-kpi-grid">
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <Star size={14} /> Star 仓库总数
            </span>
            <strong className="sp-kpi-value accent">{stats.total}</strong>
            <span className="sp-kpi-sub">未分类 {stats.uncategorized} 个待整理</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <CheckCircle2 size={14} /> 分类覆盖率
            </span>
            <strong className="sp-kpi-value ok">{coveragePct}%</strong>
            <span className="sp-kpi-sub">已归类 {stats.categorized} / {stats.total} 个仓库</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <SlidersHorizontal size={14} /> 实战转化
            </span>
            <strong className="sp-kpi-value">{stats.activeCount}</strong>
            <span className="sp-kpi-sub">主力在用 {stats.activeCount} · 试用中 {stats.tryingCount}</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <Code2 size={14} /> 覆盖技术栈
            </span>
            <strong className="sp-kpi-value">{stats.languageCount}</strong>
            <span className="sp-kpi-sub">共 {categories.length} 个自定义分类夹</span>
          </div>
        </div>

        {loading ? (
          <div className="soul-page-card ce-loading">
            <Busy />
          </div>
        ) : (
          <div className="ghs-layout">
            <aside className="ghs-rail">
              <div className="ghs-rail-card">
                <div className="ghs-rail-head">
                  <span>视图与分类夹</span>
                  <button
                    type="button"
                    className="ghs-mini-add"
                    onClick={() => setCatEditor({ category: null })}
                    title="新建分类夹"
                  >
                    <FolderPlus size={14} /> 新建
                  </button>
                </div>
                <div className="ghs-cat-list">
                  <button
                    type="button"
                    className={'ghs-cat-item ' + (catFilter === 'all' ? 'active' : '')}
                    onClick={() => setCatFilter('all')}
                  >
                    <Star size={14} />
                    <span>全部仓库</span>
                    <em>{stats.total}</em>
                  </button>
                  <button
                    type="button"
                    className={'ghs-cat-item ' + (catFilter === 'uncategorized' ? 'active' : '')}
                    onClick={() => setCatFilter('uncategorized')}
                  >
                    <Inbox size={14} />
                    <span>未分类</span>
                    <em>{stats.uncategorized}</em>
                  </button>
                  {categories.map((c) => (
                    <div key={c.id} className={'ghs-cat-row ' + (catFilter === c.id ? 'active' : '')}>
                      <button
                        type="button"
                        className="ghs-cat-item"
                        onClick={() => setCatFilter(c.id)}
                      >
                        <span className="mod-industry-dot" style={{ background: c.color }} />
                        <span className="truncate">{c.name}</span>
                        <em>{c.repoCount}</em>
                      </button>
                      <div className="ghs-cat-ops">
                        <button
                          type="button"
                          className="icon"
                          title="编辑分类"
                          onClick={() => setCatEditor({ category: c })}
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          className="icon danger"
                          title="删除分类"
                          onClick={() => deleteCategory(c)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {(state?.languages || []).length > 0 && (
                <div className="ghs-rail-card">
                  <div className="ghs-rail-head">
                    <span>编程语言</span>
                    {langFilter && (
                      <button type="button" className="ghs-mini-add" onClick={() => setLangFilter('')}>
                        清除
                      </button>
                    )}
                  </div>
                  <div className="ghs-chip-wrap">
                    {state.languages.slice(0, 12).map((l) => (
                      <button
                        key={l.name}
                        type="button"
                        className={'ghs-filter-chip ' + (langFilter === l.name ? 'active' : '')}
                        onClick={() => setLangFilter(langFilter === l.name ? '' : l.name)}
                      >
                        <span className="ghs-lang-dot" style={{ background: LANG_COLORS[l.name] || '#6653df' }} />
                        {l.name}
                        <small>{l.count}</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(state?.topTags || []).length > 0 && (
                <div className="ghs-rail-card">
                  <div className="ghs-rail-head">
                    <span>高频标签</span>
                    {tagFilter && (
                      <button type="button" className="ghs-mini-add" onClick={() => setTagFilter('')}>
                        清除
                      </button>
                    )}
                  </div>
                  <div className="ghs-chip-wrap">
                    {state.topTags.slice(0, 16).map((t) => (
                      <button
                        key={t.name}
                        type="button"
                        className={'ghs-filter-chip ' + (tagFilter === t.name ? 'active' : '')}
                        onClick={() => setTagFilter(tagFilter === t.name ? '' : t.name)}
                      >
                        <Tag size={11} />
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </aside>

            <section className="ghs-main">
              <div className="ghs-toolbar">
                <div className="mod-search-box" style={{ flex: 1 }}>
                  <Search size={15} />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索仓库名、简介、中文摘要、标签或笔记…"
                  />
                </div>
                <select
                  className="ghs-select"
                  aria-label="按使用状态筛选"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="all">全部状态</option>
                  {Object.entries(STATUS_META).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <select
                  className="ghs-select"
                  aria-label="排序方式"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                >
                  <option value="starred">按 Star 时间</option>
                  <option value="stars">按 GitHub Stars</option>
                  <option value="updated">按最近提交</option>
                  <option value="rating">按我的评分</option>
                </select>
                <LiquidTabs className="ce-view-switch" aria-label="切换仓库视图">
                  <button
                    type="button"
                    className={viewMode === 'cards' ? 'active' : ''}
                    onClick={() => setViewMode('cards')}
                    title="卡片视图"
                  >
                    <LayoutGrid size={14} />
                  </button>
                  <button
                    type="button"
                    className={viewMode === 'list' ? 'active' : ''}
                    onClick={() => setViewMode('list')}
                    title="列表视图"
                  >
                    <List size={14} />
                  </button>
                </LiquidTabs>
              </div>

              {selectedIds.size > 0 && (
                <div className="ghs-batch-bar">
                  <strong>已选 {selectedIds.size} 个仓库</strong>
                  <select
                    value={batchCategoryId}
                    onChange={(e) => setBatchCategoryId(e.target.value)}
                    aria-label="选择批量目标分类"
                  >
                    <option value="">移至：未分类</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        移至：{c.name}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="primary" onClick={applyBatchCategorize}>
                    应用分类
                  </button>
                  <button type="button" className="outline" onClick={() => applyBatchStatus('active')}>
                    标为主力在用
                  </button>
                  <button type="button" className="outline" onClick={runAiClassify} disabled={aiBusy}>
                    <Sparkles size={13} /> AI 归类
                  </button>
                  <button type="button" className="ghost" onClick={() => setSelectedIds(new Set())}>
                    <X size={14} /> 取消选择
                  </button>
                </div>
              )}

              {!filteredRepos.length ? (
                <div className="soul-page-card mod-empty">
                  <div className="mod-icon-badge large" style={{ '--mod-color': '#6653df' }}>
                    <Star size={26} />
                  </div>
                  <h3>{repos.length ? '当前筛选条件下没有匹配的仓库' : '开始同步或添加你的 GitHub Star 仓库'}</h3>
                  <p className="muted">
                    {repos.length
                      ? '试试切换左侧分类夹、清空搜索词或重置语言/标签筛选。'
                      : '输入 GitHub 用户名即可一键拉取全部公开 Star（无需 Token），或直接粘贴任意仓库链接手动归档。'}
                  </p>
                  <div className="row" style={{ gap: 10 }}>
                    {!repos.length ? (
                      <>
                        <button type="button" className="primary" onClick={() => setShowSync(true)}>
                          <RefreshCw size={15} /> 配置并同步 GitHub Stars
                        </button>
                        <button type="button" className="outline" onClick={() => setShowAddRepo(true)}>
                          <Plus size={15} /> 手动添加仓库
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="outline"
                        onClick={() => {
                          setCatFilter('all')
                          setStatusFilter('all')
                          setLangFilter('')
                          setTagFilter('')
                          setQuery('')
                        }}
                      >
                        重置全部筛选
                      </button>
                    )}
                  </div>
                </div>
              ) : viewMode === 'cards' ? (
                <div className="ghs-card-grid">
                  {filteredRepos.map((repo) => {
                    const cat = repo.categoryId ? catMap.get(repo.categoryId) : null
                    const st = STATUS_META[repo.status] || STATUS_META.explore
                    const checked = selectedIds.has(repo.id)
                    return (
                      <article
                        key={repo.id}
                        className={'ghs-repo-card ' + (checked ? 'is-selected' : '')}
                        data-repo-fullname={repo.fullName}
                      >
                        <div className="ghs-repo-head">
                          <label className="ghs-check-wrap">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSelect(repo.id)}
                              aria-label={`选择 ${repo.fullName}`}
                            />
                          </label>
                          <div className="ghs-repo-title-box">
                            <button
                              type="button"
                              className="ghs-repo-name"
                              onClick={() => setDetailRepoId(repo.id)}
                            >
                              {repo.fullName}
                            </button>
                            <div className="ghs-repo-submeta">
                              {repo.language && (
                                <span className="ghs-lang">
                                  <span
                                    className="ghs-lang-dot"
                                    style={{ background: LANG_COLORS[repo.language] || '#6653df' }}
                                  />
                                  {repo.language}
                                </span>
                              )}
                              <span>
                                <Star size={12} /> {fmtCount(repo.stargazersCount)}
                              </span>
                              {repo.forksCount > 0 && (
                                <span>
                                  <GitFork size={12} /> {fmtCount(repo.forksCount)}
                                </span>
                              )}
                              {repo.rating ? (
                                <span className="ghs-rating-txt">{'★'.repeat(repo.rating)}</span>
                              ) : null}
                            </div>
                          </div>
                          <a
                            href={repo.htmlUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="icon ghs-ext-link"
                            title="在 GitHub 打开"
                          >
                            <ExternalLink size={14} />
                          </a>
                        </div>

                        {repo.zhSummary && <p className="ghs-zh-summary">{repo.zhSummary}</p>}
                        {repo.description && <p className="ghs-desc">{repo.description}</p>}

                        <div className="mod-tags">
                          {(repo.customTags || []).map((t) => (
                            <span key={'c-' + t} className="mod-tag ghs-custom-tag">
                              {t}
                            </span>
                          ))}
                          {(repo.topics || []).slice(0, 5).map((t) => (
                            <span key={'t-' + t} className="mod-tag">
                              #{t}
                            </span>
                          ))}
                        </div>

                        {repo.notes && <p className="ghs-note-preview">笔记：{repo.notes}</p>}

                        <div className="ghs-repo-foot">
                          <select
                            className="ghs-inline-cat"
                            aria-label={`为 ${repo.fullName} 选择分类`}
                            value={repo.categoryId || ''}
                            style={cat ? { borderColor: cat.color + '55', color: cat.color } : undefined}
                            onChange={(e) => quickAssignCategory(repo.id, e.target.value)}
                          >
                            <option value="">未分类</option>
                            {categories.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                          <span className={'sp-pill ' + st.tone}>{st.label}</span>
                          <button
                            type="button"
                            className="ghost ghs-detail-btn"
                            onClick={() => setDetailRepoId(repo.id)}
                          >
                            详情与 README
                          </button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              ) : (
                <div className="soul-page-card ce-table-wrap">
                  <table className="ce-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }} />
                        <th>仓库</th>
                        <th>分类</th>
                        <th>语言</th>
                        <th>Stars</th>
                        <th>状态</th>
                        <th style={{ width: 80 }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRepos.map((repo) => {
                        const st = STATUS_META[repo.status] || STATUS_META.explore
                        return (
                          <tr key={repo.id}>
                            <td>
                              <input
                                type="checkbox"
                                checked={selectedIds.has(repo.id)}
                                onChange={() => toggleSelect(repo.id)}
                              />
                            </td>
                            <td>
                              <button
                                type="button"
                                className="ghs-repo-name"
                                onClick={() => setDetailRepoId(repo.id)}
                              >
                                {repo.fullName}
                              </button>
                              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                                {repo.zhSummary || repo.description || '—'}
                              </div>
                            </td>
                            <td>
                              <select
                                className="ghs-inline-cat"
                                value={repo.categoryId || ''}
                                onChange={(e) => quickAssignCategory(repo.id, e.target.value)}
                              >
                                <option value="">未分类</option>
                                {categories.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td>{repo.language || '—'}</td>
                            <td>★ {fmtCount(repo.stargazersCount)}</td>
                            <td>
                              <span className={'sp-pill ' + st.tone}>{st.label}</span>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="outline"
                                style={{ minHeight: 28, padding: '0 8px', fontSize: 12 }}
                                onClick={() => setDetailRepoId(repo.id)}
                              >
                                整理
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </PageShell>

      {showSync && (
        <SyncSettingsPage
          config={state?.config}
          onClose={() => setShowSync(false)}
          onSynced={(next) => (next ? setState(next) : load())}
        />
      )}

      {showAddRepo && (
        <AddRepoPage
          categories={categories}
          onClose={() => setShowAddRepo(false)}
          onAdded={load}
        />
      )}

      {catEditor && (
        <CategoryEditorPage
          category={catEditor.category}
          onClose={() => setCatEditor(null)}
          onSaved={load}
        />
      )}

      {detailRepo && (
        <RepoDetailPage
          key={detailRepo.id}
          repo={detailRepo}
          categories={categories}
          onClose={() => setDetailRepoId(null)}
          onUpdated={(next) => (next ? setState(next) : load())}
          onDeleted={load}
        />
      )}
    </div>
  )
}
