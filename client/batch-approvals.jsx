import React, { useEffect, useRef, useState } from 'react'
import { Check, CircleCheck, CircleAlert, X } from 'lucide-react'
import { Busy, Modal, go, labels, proposalTitle as title, useStack } from './common'
import { removesExtensionData } from '../shared/modules.mjs'
import './batch-approvals.css'

const action = (p) =>
  p.kind === 'extension' && p.op === 'create' && p.changes?.autoInstall !== false
    ? '创建并安装行业扩展'
    : labels[p.op] + labels[p.kind]
const peopleDeps = (p) => (p.guards.people || []).map((e) => e.proposalId).filter(Boolean)

export function useApprovals(conversations) {
  const { pending, deciding } = useStack()
  const [checked, setChecked] = useState(new Set())
  const [report, setReport] = useState(null)
  const [draft, setDraft] = useState(null)
  // Keep explicit IDs, never a "select future items" flag. Waiting approvals
  // already have a decision; they stay visible but cannot be decided again.
  const visible = new Set(conversations.map((turn) => turn.id))
  const available = pending.filter((p) => p.status === 'pending' && visible.has(p.conversationId))
  const selected = available.filter((p) => checked.has(p.id))
  const ids = new Set(selected.map((p) => p.id))
  function toggle(group, on) {
    const next = new Set(ids)
    for (const p of group) {
      if (on) next.add(p.id)
      else next.delete(p.id)
    }
    setChecked(next)
    setReport(null)
  }
  return { ids, available, selected, toggle, report, setReport, draft, setDraft, locked: !!deciding }
}

function Checkbox({ group, selection, name, children }) {
  const ref = useRef(null)
  const count = group.filter((p) => selection.ids.has(p.id)).length
  const mixed = count > 0 && count < group.length
  useEffect(() => {
    ref.current.indeterminate = mixed
  }, [mixed])
  return (
    <label className="approval-check">
      <input
        type="checkbox"
        aria-label={name}
        ref={ref}
        checked={!!group.length && count === group.length}
        disabled={selection.locked || !group.length}
        onChange={(e) => selection.toggle(group, e.target.checked)}
      />
      {children}
    </label>
  )
}

export function ApprovalCheck({ proposal: p, selection }) {
  return (
    <Checkbox group={[p]} selection={selection} name={'选择' + action(p) + '「' + title(p) + '」'}>
      <span className="action-name">{action(p)}</span>
    </Checkbox>
  )
}

export function TurnSelection({ items, selection }) {
  const group = items.filter((p) => p.status === 'pending')
  if (group.length < 2) return null
  return (
    <div className="turn-select">
      <Checkbox group={group} selection={selection} name="全选本轮">
        全选本轮
      </Checkbox>
      <small>{group.length} 项</small>
      {group.every((p) => p.guards?.noteSource?.directory) && (
        <button
          type="button"
          disabled={selection.locked}
          className="outline"
          onClick={() => selection.setDraft({ decision: 'approve', items: group, wholeDirectory: true })}
        >
          全部导入
        </button>
      )}
    </div>
  )
}

// Delay mounting offscreen cards only. Selection and approval always use the
// entire immutable set of IDs, even if the user never scrolls down.
export function DirectoryRows({ items, focusId, children }) {
  const marker = useRef(null)
  const [size, setSize] = useState(24)
  const end =
    items.length <= size ||
    typeof IntersectionObserver === 'undefined' ||
    !items.some((p) => p.guards?.noteSource?.directory)
      ? items.length
      : Math.max(size, focusId ? 1 + items.findIndex((p) => p.id === focusId) : 0)
  useEffect(() => {
    if (!marker.current) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setSize(end + 24)
      },
      { rootMargin: '800px' },
    )
    observer.observe(marker.current)
    return () => observer.disconnect()
  }, [end, items.length])
  return (
    <>
      {items.slice(0, end).map(children)}
      {end < items.length && <div ref={marker} aria-hidden="true" style={{ height: 1 }} />}
    </>
  )
}

function preview(selected, data, decision, lookup, targetChanged) {
  const approving = decision === 'approve'
  const proposals = new Map(data.proposals.map((p) => [p.id, p]))
  const ids = new Set(selected.map((p) => p.id))
  const skip = new Map()
  const notes = new Map()
  if (approving) {
    for (const p of selected) {
      if (targetChanged(p, lookup, data)) skip.set(p.id, '目标已变化，请重新生成提案')
      else if (removesExtensionData(p)) skip.set(p.id, '清空扩展数据不可撤销，请单独确认')
      else if (p.guards.duplicates?.length) skip.set(p.id, '有同名同时间待办，请单独确认是否另建')
      else if (p.guards.project && lookup(p.guards.project.id)?.version !== p.guards.project.version)
        skip.set(p.id, '关联项目已变化')
      else if (
        p.guards.learningPlan &&
        lookup(p.guards.learningPlan.id)?.version !== p.guards.learningPlan.version
      )
        skip.set(p.id, '关联学习计划已变化')
      else if (
        p.guards.learningStage &&
        lookup(p.guards.learningStage.id)?.version !== p.guards.learningStage.version
      )
        skip.set(p.id, '关联学习阶段已变化')
    }
    const rootOf = (p) => {
      let cur = p
      let steps = 0
      while (cur.dependsOn && ids.has(cur.dependsOn) && steps < 20) {
        cur = proposals.get(cur.dependsOn)
        steps++
      }
      return cur.id
    }
    for (const p of selected) {
      if (
        peopleDeps(p).some((id) => proposals.get(id)?.status !== 'executed' && (!ids.has(id) || skip.has(id)))
      )
        skip.set(p.id, '请先批准或同时勾选关联的联系人')
      const parent = proposals.get(p.dependsOn)
      if (parent?.status === 'pending' && !ids.has(parent.id))
        notes.set(p.id, '批准后等待「' + title(parent) + '」获批')
    }
    const blockedGroups = new Set(selected.filter((p) => skip.has(p.id)).map((p) => rootOf(p)))
    for (const p of selected) {
      const root = rootOf(p)
      if (ids.has(root) && blockedGroups.has(root) && !skip.has(p.id)) {
        const rootKind = proposals.get(root)?.kind
        skip.set(
          p.id,
          (rootKind === 'learningPlan' || rootKind === 'learningStage' ? '同组学习计划' : '同组项目') +
            '有提案需要单独核对',
        )
      }
    }
  }
  const dependsSelected = (p) => {
    let cur = p
    let steps = 0
    while (cur?.dependsOn && steps < 20) {
      if (ids.has(cur.dependsOn) && !skip.has(cur.dependsOn)) return true
      cur = proposals.get(cur.dependsOn)
      steps++
    }
    return false
  }
  const affected = data.proposals.filter((p) => {
    if (ids.has(p.id)) return false
    const depends = (id) => ids.has(id) && !skip.has(id)
    if (approving) return p.status === 'waiting' && dependsSelected(p)
    return ['waiting', 'pending'].includes(p.status) && (dependsSelected(p) || peopleDeps(p).some(depends))
  })
  return { skip, notes, affected }
}

function Review({ draft, selection, targetChanged, Changes, close }) {
  const { data, lookup, decideBatch } = useStack()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [processed, setProcessed] = useState(0)
  const { items, decision } = draft
  const approve = decision === 'approve'
  const { skip, notes, affected } = preview(items, data, decision, lookup, targetChanged)
  const availableIds = draft.wholeDirectory ? new Set(selection.available.map((p) => p.id)) : selection.ids
  const changed = items.some((p) => !availableIds.has(p.id))
  const count = items.length - skip.size
  async function confirm() {
    if (busy || changed || !count) return
    setBusy(true)
    setProcessed(0)
    try {
      const result = await decideBatch(
        items.filter((p) => !skip.has(p.id)).map((p) => p.id),
        decision,
        setProcessed,
      )
      for (const [id, error] of skip) result.results.push({ id, status: 'pending', skipped: true, error })
      selection.toggle(items, false)
      selection.setReport(result)
      close()
    } catch (e) {
      setError(e.message || '未能核实审批结果，请刷新后重试。')
      setBusy(false)
    }
  }
  return (
    <Modal
      title={approve ? '批量批准' : '批量拒绝'}
      className="batch-review"
      onClose={() => !busy && close()}
    >
      <p className="batch-lead">
        已选 {items.length} 项，{approve ? '将批准' : '将拒绝'} {count} 项
        {skip.size > 0 && '，跳过 ' + skip.size + ' 项'}。
      </p>
      <div className="batch-entries">
        <DirectoryRows items={items}>
          {(p) => (
            <div key={p.id} className="batch-entry">
              <span className="action-name">{action(p)}</span>
              <div>
                <strong>{title(p)}</strong>
                {p.kind === 'relation' && (
                  <small>
                    {p.before?.fromName || p.guards.people?.find((e) => e.key === 'fromId')?.title || '我'} 与{' '}
                    {p.before?.toName || p.guards.people?.find((e) => e.key === 'toId')?.title}
                  </small>
                )}
                {p.changes.remindAt && <small>提醒 {p.changes.remindAt.replace('T', ' ')}</small>}
                {p.before && p.changes.title && <small>更名为「{p.changes.title}」</small>}
                {p.changes.repeatScope === 'series' && <small>影响本次及后续待办</small>}
                <details open={p.kind === 'note' && approve}>
                  <summary>查看原话与改动</summary>
                  <p>{p.evidence}</p>
                  <Changes p={p} showPath={false} />
                </details>
                {skip.has(p.id) ? (
                  <span className="batch-skip">跳过 · {skip.get(p.id)}</span>
                ) : (
                  notes.has(p.id) && <small>{notes.get(p.id)}</small>
                )}
              </div>
            </div>
          )}
        </DirectoryRows>
        {affected.length > 0 && (
          <p className="batch-impact">
            {approve ? '以下已获批的关联项也将执行' : '以下关联项将因依赖被拒绝而无法执行'}（{affected.length}{' '}
            项）
            {affected.map((p) => (
              <span key={p.id}>
                {action(p)}「{title(p)}」
              </span>
            ))}
          </p>
        )}
      </div>
      {(error || (changed && !busy)) && (
        <p className="warning" role="alert">
          {error || '审批状态已变化，请取消并重新核对。'}
        </p>
      )}
      <div className="actions">
        <button className="outline" disabled={busy} onClick={close}>
          取消
        </button>
        <button
          className={approve ? 'primary' : 'destruct'}
          disabled={!count || changed || selection.locked || busy}
          onClick={confirm}
        >
          {busy ? (
            <>
              <Busy />
              {processed ? '已处理 ' + processed + ' / ' + count : '处理中'}
            </>
          ) : approve ? (
            '确认批准'
          ) : (
            '确认拒绝'
          )}
        </button>
      </div>
    </Modal>
  )
}

function Result({ report, clear }) {
  const { data } = useStack()
  const [expanded, setExpanded] = useState(false)
  const { results, affected = [] } = report
  const counts = new Map()
  for (const result of results) {
    const status = result.skipped ? 'skipped' : result.status
    counts.set(status, (counts.get(status) || 0) + 1)
  }
  const summary = [...counts]
    .map(([key, n]) => (key === 'skipped' ? '已跳过' : labels[key]) + ' ' + n + ' 项')
    .join(' · ')
  const problems = results.filter((r) => r.skipped || r.status === 'failed')
  const Icon = problems.length ? CircleAlert : CircleCheck
  const proposals = new Map(data.proposals.map((p) => [p.id, p]))
  const notes = results.filter(
    (r) => !r.skipped && r.status === 'executed' && proposals.get(r.id)?.kind === 'note',
  )
  const details = [...problems, ...affected, ...notes]
  return (
    <div className="batch-result">
      <div className="batch-status">
        <Icon size={16} />
        <span role="status">
          {summary}
          {affected.length > 0 && ' · 关联 ' + affected.length + ' 项'}
        </span>
        {details.length > 0 && (
          <button className="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起' : '查看详情'}
          </button>
        )}
        <button className="icon" aria-label="关闭审批结果" onClick={clear}>
          <X size={16} />
        </button>
      </div>
      {expanded && (
        <div className="batch-errors">
          {details.map((item) => {
            const p = proposals.get(item.id)
            return (
              <p key={item.id}>
                {p ? action(p) + '「' + title(p) + '」' : '提案'} ·{' '}
                {item.error || p?.error || labels[item.status] || '请重新核对'}
                {p?.kind === 'note' && p.receipt?.targetId && (
                  <button className="link" onClick={() => go('notes/' + p.receipt.targetId)}>
                    打开笔记
                  </button>
                )}
              </p>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function ApprovalBar({ selection, only, targetChanged, Changes }) {
  const { draft, setDraft, ids, available, selected, toggle, locked, report, setReport } = selection
  const start = (decision) => setDraft({ decision, items: selected })
  return (
    <>
      {available.length > 0 && (only || !!ids.size) && (
        <div className="approval-bar">
          <div className="approval-scope">
            <Checkbox group={available} selection={selection} name="全选">
              {only ? '全选' : '全选待审批'}
            </Checkbox>
            <span aria-live="polite">
              已选 {ids.size} / {available.length} 项
            </span>
            {!!ids.size && (
              <button className="link" disabled={locked} onClick={() => toggle(selected, false)}>
                取消选择
              </button>
            )}
          </div>
          <div className="approval-buttons">
            <button className="outline" disabled={locked || !ids.size} onClick={() => start('reject')}>
              批量拒绝
            </button>
            <button className="primary" disabled={locked || !ids.size} onClick={() => start('approve')}>
              <Check size={16} />
              批量批准
            </button>
          </div>
        </div>
      )}
      {report && <Result report={report} clear={() => setReport(null)} />}
      {draft && (
        <Review
          draft={draft}
          selection={selection}
          targetChanged={targetChanged}
          Changes={Changes}
          close={() => setDraft(null)}
        />
      )}
    </>
  )
}
