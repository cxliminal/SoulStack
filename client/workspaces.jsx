import React, { useState } from 'react'
import { FolderOpen, FolderPlus, ShieldCheck, Trash2, Check, FolderSearch } from 'lucide-react'
import { api, Busy, Modal, useStack } from './common'
import { modeInfo } from '../shared/agent-modes.mjs'
import './workspaces.css'

export function effectiveThreadWorkspaces(workspaceDirs = [], thread = null) {
  if (!Array.isArray(workspaceDirs) || !workspaceDirs.length) return []
  if (!thread || thread.workspaceDirIds === null || thread.workspaceDirIds === undefined) {
    return workspaceDirs.filter((d) => d.isDefault)
  }
  const set = new Set(thread.workspaceDirIds)
  return workspaceDirs.filter((d) => set.has(d.id))
}

export function workspaceSummaryLabel(dirs = []) {
  if (!dirs.length) return '未挂目录'
  if (dirs.length === 1) return dirs[0].label
  return `${dirs[0].label} +${dirs.length - 1}`
}

export function WorkspaceButton({ thread = null }) {
  const { data, edit } = useStack()
  const dirs = data.workspaceDirs || []
  const active = effectiveThreadWorkspaces(dirs, thread)
  const isCustom = Boolean(thread && thread.workspaceDirIds !== null && thread.workspaceDirIds !== undefined)
  const title = active.length
    ? modeInfo(thread?.agentMode).label + ' · ' + active.map((d) => d.displayPath || d.path).join('、') + '（点击管理或切换）'
    : '当前未挂载本地资料目录（点击配置）'
  return (
    <button
      type="button"
      className={'workspace-trigger' + (!active.length ? ' muted' : isCustom ? ' custom' : '')}
      aria-label={workspaceSummaryLabel(active) + '，管理本地资料目录'}
      title={title}
      disabled={thread?.nativeActive}
      onClick={() => edit({ special: 'workspaces', threadId: thread?.id || null })}
    >
      <FolderOpen size={13} />
      <span className="truncate">{workspaceSummaryLabel(active)}</span>
    </button>
  )
}

export function WorkspaceDialog({ threadId = null, onClose, embedded = false }) {
  const { data, refresh, toast, setThreadWorkspaces } = useStack()
  const dirs = data.workspaceDirs || []
  const thread = threadId ? (data.threads || []).find((t) => t.id === threadId) || null : null
  const isFollowDefault = !thread || thread.workspaceDirIds === null || thread.workspaceDirIds === undefined
  const activeDirs = effectiveThreadWorkspaces(dirs, thread)
  const activeIds = new Set(activeDirs.map((d) => d.id))

  const [pathInput, setPathInput] = useState('')
  const [labelInput, setLabelInput] = useState('')
  const [isDefault, setIsDefault] = useState(true)
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')

  async function handlePickFolder() {
    if (picking || busy) return
    setPicking(true)
    setError('')
    try {
      const res = await api('workspaces/pick', {})
      if (!res?.cancelled && res?.path) {
        setPathInput(res.displayPath || res.path)
        if (!labelInput.trim() && res.label) setLabelInput(res.label)
      }
    } catch (e) {
      setError(e.message || '无法打开文件夹选择器，请直接输入路径。')
    } finally {
      setPicking(false)
    }
  }

  async function handleAdd(e) {
    e.preventDefault()
    const cleanPath = pathInput.trim()
    if (!cleanPath || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await api('workspaces', {
        op: 'add',
        path: cleanPath,
        label: labelInput.trim(),
        isDefault,
        ...(thread && !isFollowDefault
          ? { bindThreadId: thread.id, previousWorkspaceDirIds: thread.workspaceDirIds }
          : {}),
      })
      setPathInput('')
      setLabelInput('')
      await refresh()
      toast('已添加本地资料目录 · ' + (res?.item?.label || cleanPath))
    } catch (e) {
      setError(e.message || '添加文件夹失败。')
    } finally {
      setBusy(false)
    }
  }

  async function toggleDefault(dir) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api('workspaces', { op: 'update', id: dir.id, revision: dir.revision, isDefault: !dir.isDefault })
      await refresh()
      toast(dir.isDefault ? `已取消默认挂载 · ${dir.label}` : `已设为新对话默认挂载 · ${dir.label}`)
    } catch (e) {
      setError(e.message || '更新默认设置失败。')
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(dir) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api('workspaces', { op: 'delete', id: dir.id, revision: dir.revision })
      await refresh()
      toast('已移除资料目录 · ' + dir.label)
    } catch (e) {
      setError(e.message || '移除目录失败。')
    } finally {
      setBusy(false)
    }
  }

  async function toggleThreadDir(dirId) {
    if (!thread || busy) return
    setBusy(true)
    setError('')
    try {
      const base = isFollowDefault ? dirs.filter((d) => d.isDefault).map((d) => d.id) : [...thread.workspaceDirIds]
      const next = base.includes(dirId) ? base.filter((id) => id !== dirId) : [...base, dirId]
      await setThreadWorkspaces(thread.id, next)
    } catch (e) {
      setError(e.message || '更新对话挂载目录失败。')
    } finally {
      setBusy(false)
    }
  }

  async function applyThreadPreset(nextIds) {
    if (!thread || busy) return
    setBusy(true)
    setError('')
    try {
      await setThreadWorkspaces(thread.id, nextIds)
    } catch (e) {
      setError(e.message || '更新对话挂载目录失败。')
    } finally {
      setBusy(false)
    }
  }

  const defaultCount = dirs.filter((d) => d.isDefault).length
  const healthyCount = dirs.filter((d) => d.exists !== false).length

  return (
    <Modal
      title="本地资料目录管理中心"
      subtitle="选择对话可用的本地目录。修改挂载范围后会开启新上下文。"
      badge={<span className="sp-pill ok">{modeInfo(thread?.agentMode).label}</span>}
      embedded={embedded}
      card={false}
      onClose={() => !busy && onClose()}
    >
      <div className="sp-kpi-grid cols-3">
        <div className="sp-kpi-card">
          <span className="sp-kpi-label"><FolderOpen size={14} /> 已登记目录</span>
          <strong className="sp-kpi-value accent">{dirs.length}</strong>
          <span className="sp-kpi-sub">本机白名单目录</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label"><Check size={14} /> 新对话默认挂载</span>
          <strong className="sp-kpi-value ok">{defaultCount}</strong>
          <span className="sp-kpi-sub">跟随默认设置的会话自动生效</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label"><ShieldCheck size={14} /> 路径健康状态</span>
          <strong className={'sp-kpi-value ' + (healthyCount < dirs.length ? 'warn' : 'ok')}>
            {healthyCount} / {dirs.length}
          </strong>
          <span className="sp-kpi-sub">{healthyCount < dirs.length ? '存在失效路径请核查' : '全部目录可访问'}</span>
        </div>
      </div>

      <div className="sp-two-col">
        <div className="soul-page-card">
          <div className="workspace-dialog">
            <div className="workspace-banner">
              <ShieldCheck size={16} />
              <span>
                只读助手可搜索和阅读资料。工作助手写文件或运行命令前会请你确认。
                原生 Agent 从选定目录启动，实际访问范围由本机 CLI 控制。使用 <strong>/搜索 关键词</strong> 可在本机检索全文。
              </span>
            </div>

        {thread && (
          <section className="workspace-section">
            <div className="workspace-section-head">
              <h3>
                当前对话挂载（{isFollowDefault ? '跟随默认' : activeDirs.length ? `已选 ${activeDirs.length} 个` : '已关闭'}）
              </h3>
              <div className="workspace-quick-actions">
                <button
                  type="button"
                  className={'workspace-pill-toggle' + (isFollowDefault ? ' active' : '')}
                  disabled={busy}
                  onClick={() => applyThreadPreset(null)}
                >
                  跟随默认
                </button>
                {dirs.length > 0 && (
                  <button
                    type="button"
                    className="workspace-pill-toggle"
                    disabled={busy}
                    onClick={() => applyThreadPreset(dirs.map((d) => d.id))}
                  >
                    全选
                  </button>
                )}
                <button
                  type="button"
                  className={'workspace-pill-toggle' + (!isFollowDefault && !activeDirs.length ? ' active' : '')}
                  disabled={busy}
                  onClick={() => applyThreadPreset([])}
                >
                  本对话不挂载
                </button>
              </div>
            </div>
            {dirs.length > 0 ? (
              <div className="workspace-thread-list">
                {dirs.map((dir) => (
                  <label key={dir.id} className="workspace-check-row">
                    <input
                      type="checkbox"
                      checked={activeIds.has(dir.id)}
                      disabled={busy}
                      onChange={() => toggleThreadDir(dir.id)}
                    />
                    <div className="workspace-dir-info">
                      <div className="workspace-dir-title">
                        <span>{dir.label}</span>
                        {!dir.exists && <span className="workspace-missing-badge">目录不存在</span>}
                      </div>
                      <span className="workspace-dir-path" title={dir.path}>
                        {dir.displayPath || dir.path}
                      </span>
                    </div>
                  </label>
                ))}
              </div>
            ) : (
              <p className="hint">还没有登记任何本地目录，先在下方添加一个文件夹（如 ~/Documents/Research）。</p>
            )}
          </section>
        )}

        <section className="workspace-section">
          <div className="workspace-section-head">
            <h3>
              <FolderOpen size={15} />
              已登记的本地目录 ({dirs.length})
            </h3>
          </div>
          {dirs.length > 0 ? (
            <div className="workspace-dir-list">
              {dirs.map((dir) => (
                <div key={dir.id} className="workspace-dir-row">
                  <div className="workspace-dir-info">
                    <div className="workspace-dir-title">
                      <span>{dir.label}</span>
                      {!dir.exists && <span className="workspace-missing-badge">目录不存在</span>}
                    </div>
                    <span className="workspace-dir-path" title={dir.path}>
                      {dir.displayPath || dir.path}
                    </span>
                  </div>
                  <div className="workspace-dir-actions">
                    <button
                      type="button"
                      className={'workspace-pill-toggle' + (dir.isDefault ? ' active' : '')}
                      disabled={busy}
                      title="新建对话和跟随默认设置的对话是否自动挂载此目录"
                      onClick={() => toggleDefault(dir)}
                    >
                      {dir.isDefault ? (
                        <>
                          <Check size={11} style={{ verticalAlign: -1, marginRight: 2 }} />
                          默认挂载
                        </>
                      ) : (
                        '设为默认'
                      )}
                    </button>
                    <button
                      type="button"
                      className="icon"
                      disabled={busy}
                      title="移除此目录"
                      aria-label={'删除目录 ' + dir.label}
                      onClick={() => handleDelete(dir)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="hint">暂无已登记目录。添加本地文件夹后，可以在对话中搜索和查阅资料。</p>
          )}
        </section>

        <section className="workspace-section">
          <div className="workspace-section-head">
            <h3>
              <FolderPlus size={15} />
              添加本地文件夹
            </h3>
          </div>
          <form className="workspace-add-form" onSubmit={handleAdd}>
            <div className="workspace-path-input-row">
              <input
                type="text"
                aria-label="文件夹路径"
                value={pathInput}
                disabled={busy}
                placeholder="例如：~/Documents/Research 或 ~/Documents/资料库"
                onChange={(e) => setPathInput(e.target.value)}
              />
              <button
                type="button"
                className="outline small"
                disabled={busy || picking}
                onClick={handlePickFolder}
              >
                {picking ? <Busy /> : <FolderSearch size={14} />}
                浏览…
              </button>
            </div>
            <input
              type="text"
              aria-label="目录名称（可选）"
              maxLength={80}
              value={labelInput}
              disabled={busy}
              placeholder="显示名称（可选，留空自动使用文件夹名）"
              onChange={(e) => setLabelInput(e.target.value)}
            />
            <div className="workspace-add-foot">
              <label className="workspace-inline-check">
                <input
                  type="checkbox"
                  checked={isDefault}
                  disabled={busy}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                <span>默认加入新对话</span>
              </label>
              <button type="submit" className="primary small" disabled={busy || !pathInput.trim()}>
                {busy && <Busy />}
                添加目录
              </button>
            </div>
          </form>
        </section>

        {error && (
          <div role="alert" className="warning">
            {error}
          </div>
        )}
          </div>
        </div>

        {/* Right Side: Security & Usage Guidance */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>目录与助手权限</h3>
            </div>
            <div className="sp-info-list">
              <div className="sp-info-row">
                <div>
                  <strong>只读与工作助手</strong>
                  <div className="meta">只读助手可以查阅资料。工作助手写入文件、执行命令或调用外部工具前，会展示操作内容并等你确认。</div>
                </div>
              </div>
              <div className="sp-info-row">
                <div>
                  <strong>本机资料检索</strong>
                  <div className="meta">用 /搜索 加关键词查找文件名和正文，或用 /问资料 让模型根据检索结果回答。检索会跳过隐藏目录和疑似凭据文件，分享前请核对内容。</div>
                </div>
              </div>
              <div className="sp-info-row">
                <div>
                  <strong>原生 Agent</strong>
                  <div className="meta">选中的文件夹是 CLI 的启动位置。它会沿用本机权限，可能访问其他目录、联网或直接修改文件。</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}
