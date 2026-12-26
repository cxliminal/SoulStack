import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ListChecks, X, Zap } from 'lucide-react'
import { approvalGroups, approvalIds as all } from '../shared/approval-policy.mjs'
import { api, Busy, useStack } from './common'
import './approval-settings.css'

function ApprovalGroup({ group, selected, onChange }) {
  const [open, setOpen] = useState(group.id === 'task')
  const keys = group.actions.map(({ id }) => id)
  const count = keys.filter((id) => selected.has(id)).length
  const full = count === keys.length
  return (
    <section>
      <div className="policy-row">
        <label>
          <input
            type="checkbox"
            ref={(node) => {
              if (node) node.indeterminate = count > 0 && !full
            }}
            checked={full}
            onChange={(e) => onChange(keys, e.target.checked)}
          />
          {group.label}
        </label>
        <button
          type="button"
          aria-expanded={open}
          aria-label={group.label + '操作权限'}
          onClick={() => setOpen(!open)}
        >
          {full ? '全部自动' : count ? count + ' / ' + keys.length + ' 自动' : '手动审批'}
          <ChevronDown size={15} />
        </button>
      </div>
      {open && (
        <div className="policy-options" role="group" aria-label={group.label}>
          {group.actions.map(({ id, label }) => (
            <label key={id}>
              <input
                type="checkbox"
                aria-label={group.label + ' · ' + label}
                checked={selected.has(id)}
                onChange={(e) => onChange([id], e.target.checked)}
              />
              {label}
            </label>
          ))}
        </div>
      )}
    </section>
  )
}

function ApprovalSettings({ settings, close }) {
  const { refresh, toast } = useStack()
  const dialog = useRef(null)
  const [draft, setDraft] = useState(settings)
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const stale = draft.revision !== settings.revision
  const selected = new Set(draft.enabled)
  const added = draft.enabled.filter((id) => !settings.enabled.includes(id))
  const changed = added.length > 0 || selected.size !== settings.enabled.length

  useLayoutEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])

  useLayoutEffect(() => {
    if (review) dialog.current.querySelector('h3')?.focus()
  }, [review])

  function toggle(keys, checked) {
    const next = new Set(selected)
    for (const key of keys) checked ? next.add(key) : next.delete(key)
    setError('')
    setDraft({ revision: draft.revision, enabled: all.filter((id) => next.has(id)) })
  }

  async function save() {
    if (stale || busy || !changed) return
    if (added.length && !review) return setReview(true)
    setBusy(true)
    setError('')
    try {
      await api('approval-settings', draft)
      const state = await refresh()
      close()
      toast(state ? '审批设置已保存' : '审批设置已保存，请刷新查看最新权限。')
    } catch (e) {
      if (e.status === 409) await refresh()
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="approval-settings"
      aria-labelledby="policy-title"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <h2 id="policy-title">审批设置</h2>
        <button type="button" className="icon" aria-label="关闭审批设置" disabled={busy} onClick={close}>
          <X size={18} />
        </button>
      </header>
      <div className="policy-content" inert={busy || stale} key={review ? 'review' : 'edit'}>
        {review ? (
          <>
            <h3 tabIndex={-1}>确认新增 {added.length} 项自动审批权限</h3>
            <p>在所有对话和「今天」中，AI 将直接执行下列操作。即使 AI 理解有误，也不会逐项询问。</p>
            {added.some((id) => ['work.write', 'work.command', 'work.mcp'].includes(id)) && (
              <p className="policy-alert">
                工作助手写文件或执行命令可能改写、删除文件。外部 MCP
                可能发送数据或修改外部服务，部分操作无法撤销。
              </p>
            )}
            <dl>
              {approvalGroups.map(({ id, label, actions }) => {
                const items = actions.filter((action) => added.includes(action.id))
                return items.length ? (
                  <div key={id}>
                    <dt>{label}</dt>
                    <dd>{items.map((action) => action.label).join('、')}</dd>
                  </div>
                ) : null
              })}
            </dl>
          </>
        ) : (
          <>
            <p>默认手动审批。勾选整个模块或展开选择单项，允许 AI 自动批准并执行。</p>
            <p>适用于所有对话和「今天」的新文字消息（含附件），不会批准已有待审批项。</p>
            <div className="policy-presets">
              <button type="button" aria-pressed={!selected.size} onClick={() => toggle(all, false)}>
                全部手动
              </button>
              <button
                type="button"
                aria-pressed={selected.size === all.length}
                onClick={() => toggle(all, true)}
              >
                全部自动
              </button>
            </div>
            <div className="policy-groups">
              {approvalGroups.map((group) => (
                <ApprovalGroup key={group.id} group={group} selected={selected} onChange={toggle} />
              ))}
            </div>
            <p>更新并关联附件、新建并安装扩展均需两项授权。疑似重复、冲突或清空扩展数据时仍需手动确认。</p>
            <p>对话中新建或追加笔记始终需要手动批准。语音通话、原生 Agent、定时任务及 MCP、会议沿用各自的审批流程。</p>
          </>
        )}
      </div>
      {stale ? (
        <div className="policy-alert" role="alert">
          其他窗口已更新权限。
          <button
            type="button"
            onClick={() => {
              setDraft(settings)
              setError('')
              setReview(false)
            }}
          >
            载入最新设置
          </button>
        </div>
      ) : (
        error && (
          <div className="policy-alert" role="alert">
            {error}
          </div>
        )
      )}
      <footer className={review ? 'policy-review' : ''}>
        <small aria-live="polite">{selected.size ? selected.size + ' 项自动' : '全部手动'}</small>
        <button
          type="button"
          className="quiet"
          disabled={busy}
          onClick={review ? () => setReview(false) : close}
        >
          {review ? '返回修改' : '取消'}
        </button>
        <button type="button" className="primary" disabled={busy || stale || !changed} onClick={save}>
          {busy && <Busy />}
          {review ? '确认开启' : '保存设置'}
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}

export function ApprovalSettingsButton() {
  const { data } = useStack()
  const [open, setOpen] = useState(false)
  // A direct #chat link renders before the first workspace snapshot arrives.
  // Don't open the editor until the server has provided the permission list.
  const settings = Array.isArray(data.approvalSettings?.enabled) ? data.approvalSettings : null
  const count = settings?.enabled.length || 0
  const state = count === all.length ? '全部自动' : count ? '部分自动' : '手动审批'
  return (
    <>
      <button
        type="button"
        className={'outline policy-trigger' + (count ? ' chosen' : '')}
        aria-label="审批设置"
        aria-description={state}
        aria-haspopup="dialog"
        title={'审批设置 · ' + state}
        disabled={!settings}
        onClick={() => setOpen(true)}
      >
        {count ? <Zap size={16} /> : <ListChecks size={16} />}
        <span>{count ? state : '审批设置'}</span>
      </button>
      {open && settings && <ApprovalSettings settings={settings} close={() => setOpen(false)} />}
    </>
  )
}
