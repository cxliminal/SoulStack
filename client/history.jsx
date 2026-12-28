import React from 'react'
import { Trash2, Undo2, ArrowUpRight } from 'lucide-react'
import { useStack, go, labels, formatDate, Empty } from './common'

export function HistoryPage() {
  const { data, edit } = useStack()
  const latestByTarget = new Map()
  for (const r of data.receipts) {
    if (!latestByTarget.has(r.targetId)) latestByTarget.set(r.targetId, r.id)
  }
  const undoKinds = new Set([
    'task',
    'project',
    'milestone',
    'memory',
    'person',
    'relation',
    'learningPlan',
    'learningStage',
    'learningEntry',
    'learningCard',
    'learningResource',
    'learningBlocker',
  ])
  const undoOps = new Set(['create', 'update', 'complete', 'cancel', 'delete', 'restore'])
  return (
    <>
      <header className="glass-heading lens" data-lens="">
        <h1>操作记录</h1>
      </header>
      <div className="work-sheet" data-lens="">
        {data.receipts.map((r) => {
          const canQuickUndo =
            !r.revertedBy &&
            r.actor !== 'system' &&
            undoKinds.has(r.kind) &&
            undoOps.has(r.op) &&
            latestByTarget.get(r.targetId) === r.id
          return (
            <div className="history-row" key={r.id}>
              <span className="meta">{formatDate(r.createdAt, true)}</span>
              <button className="record" onClick={() => edit({ ...r, special: 'receipt' })}>
                {labels[r.op] || r.op}
                {labels[r.kind] || r.kind}「{r.title}」
                {r.revertedBy && <span className="history-undo-tag">已撤回</span>}
              </button>
              <div className="row">
                {canQuickUndo && (
                  <button
                    type="button"
                    className="outline history-undo-btn"
                    onClick={() => edit({ ...r, special: 'receipt' })}
                  >
                    <Undo2 size={13} />
                    撤回
                  </button>
                )}
                {r.proposalId ? (
                  <button className="link" title={r.approvalId} onClick={() => go('chat/' + r.proposalId)}>
                    {r.automatic ? '自动批准' : 'AI 审批'} · {r.approvalId?.slice(0, 6)}{' '}
                    <ArrowUpRight size={14} />
                  </button>
                ) : (
                  <span className="meta">
                    {r.actor === 'system'
                      ? '自动生成'
                      : r.actor === 'ai'
                        ? 'AI 生成'
                        : r.op === 'undo'
                          ? '已撤回操作'
                          : '手动操作'}
                  </span>
                )}
              </div>
            </div>
          )
        })}
        {!data.receipts.length && (
          <Empty icon={Undo2} title="暂无操作记录">
            保存或审批执行后，可以在这里查看操作回执。
          </Empty>
        )}
      </div>
    </>
  )
}

export function Trash() {
  const { data, act, edit } = useStack()
  const items = data.records.filter((r) => r.deletedAt).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
  return (
    <>
      <header className="glass-heading lens" data-lens="">
        <h1>回收站</h1>
      </header>
      <div className="work-sheet" data-lens="">
        {items.map((r) => (
          <div key={r.id} className="history-row">
            <div>
              <h3>{r.title}</h3>
              <div className="meta">
                {labels[r.kind]} · {formatDate(r.deletedAt, true)} 移入
                {r.kind === 'person' &&
                  ' · ' + [r.organization, r.id.slice(0, 6)].filter(Boolean).join(' · ')}
                {r.kind === 'relation' && ' · ' + r.fromName + ' 与 ' + r.toName}
                {r.hidden && ' · 请先恢复关联的联系人'}
              </div>
            </div>
            <div className="row">
              <button className="outline" disabled={r.hidden} onClick={() => act(r, 'restore')}>
                <Undo2 size={14} />
                恢复
              </button>
              <button
                className="icon danger"
                title="永久删除"
                onClick={() => edit({ ...r, special: 'purge' })}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>
        ))}
        {!items.length && (
          <Empty icon={Trash2} title="回收站是空的">
            已取消的事项仍可在原页面找到。
          </Empty>
        )}
      </div>
    </>
  )
}
