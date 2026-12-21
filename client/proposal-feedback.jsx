import React from 'react'
import { CircleAlert } from 'lucide-react'
import './proposal-feedback.css'

export function ProposalFeedback({ turn, count, title }) {
  const { proposalIssues: issues, proposalBatchCount: batches } = turn
  if (!issues?.length) {
    return count > 0 ? (
      <div role="status" className="proposal-feedback meta">
        已分 {batches} 批生成 {count} 项提案
      </div>
    ) : null
  }
  return (
    <section className="proposal-feedback has-issues" aria-label="提案生成结果">
      <div role="status">
        <CircleAlert size={17} aria-hidden="true" />
        <strong>{title || (count ? `已保留 ${count} 项有效提案` : '未生成有效提案')}</strong>
        {batches > 1 && <span>共 {batches} 批</span>}
      </div>
      <p>有问题的操作未执行。{count > 0 && '请只补充缺失项，避免重复创建。'}</p>
      <details open={!count}>
        <summary>查看 {issues.length} 条问题</summary>
        <ul>
          {issues.map(({ batch, index, reason }, i) => (
            <li key={i}>
              <strong>
                {[batch && `第 ${batch} 批`, index && `第 ${index} 项`].filter(Boolean).join(' · ') || '本轮'}
              </strong>
              <span>{reason}</span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  )
}
