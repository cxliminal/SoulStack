import React, { useId, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight, Check, ChevronDown, Lightbulb, RefreshCw } from 'lucide-react'
import { useStack, api, Busy, formatDate } from './common'
import { OBSERVATION_DIMENSIONS } from '../shared/memory.mjs'
import './observations.css'

// The reminder values are local wall times. Only the audit timestamp is UTC.
export function ObservationEvidence({ evidence = [] }) {
  const { open } = useStack()
  if (!evidence?.length) return null
  return (
    <ul className="observation-evidence" aria-label="行为观察依据记录">
      {evidence.map(({ id, targetId, title, from, to, createdAt }) => (
        <li key={id || title}>
          <div>
            {targetId ? (
              <button
                type="button"
                className="observation-source"
                aria-label={'查看待办 ' + title}
                onClick={() => open(targetId)}
              >
                {title}
                <ArrowUpRight size={14} />
              </button>
            ) : (
              <span className="observation-source">{title}</span>
            )}
            {createdAt && <small>{from && to ? '调整于 ' : '记录于 '}{formatDate(createdAt, Boolean(from && to))}</small>}
          </div>
          {from && to && (
            <div className="observation-time">
              <time dateTime={from} aria-label={'调整前 ' + from.replace('T', ' ')}>
                {from.replace('T', ' ')}
              </time>
              <ArrowRight size={14} aria-hidden />
              <time dateTime={to} aria-label={'调整后 ' + to.replace('T', ' ')}>
                {from.slice(0, 10) === to.slice(0, 10) ? to.slice(11) : to.replace('T', ' ')}
              </time>
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

function Observation({ pattern, ignored, busy, decide }) {
  const { open } = useStack()
  const [expanded, setExpanded] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const evidenceId = useId()
  const { title, tags, evidence, related = [], dimension = 'reminder-time', summary = '' } = pattern
  const dimMeta = OBSERVATION_DIMENSIONS[dimension] || OBSERVATION_DIMENSIONS['reminder-time']
  const sources = new Set(evidence.map((item) => item.targetId || item.id)).size
  const submit = (decision) => {
    setReviewing(false)
    decide(decision, pattern)
  }
  const hasRelated = !ignored && related.length > 0
  return (
    <article className={'observation ' + (ignored ? 'ignored' : 'pending')}>
      <div className="observation-body">
        <div className="row wrap" style={{ gap: 8, marginBottom: 4 }}>
          <span
            className="mod-industry-chip"
            style={{ '--mod-color': dimMeta.color }}
          >
            <span className="mod-industry-dot" />
            {dimMeta.label}
          </span>
          {summary && <small className="muted">{summary}</small>}
        </div>
        <h3>{title}</h3>
        <div className="observation-info">
          <span>来自 {sources} 条行为依据</span>
          <button
            type="button"
            className="link"
            aria-expanded={expanded}
            aria-controls={evidenceId}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? '收起依据' : '查看依据'} <ChevronDown size={14} />
          </button>
          {tags.map((tag) => (
            <span key={tag}>#{tag}</span>
          ))}
        </div>
      </div>
      <div id={evidenceId} hidden={!expanded}>
        {expanded && <ObservationEvidence evidence={evidence} />}
      </div>
      {hasRelated && (
        <div className="observation-related">
          <p>已有相关偏好。确认后会另存一条，不会覆盖原偏好。</p>
          {related.map((item) => (
            <button key={item.id} type="button" onClick={() => open(item.id)}>
              {item.title}
              {item.scope && ' · ' + item.scope} <ArrowUpRight size={14} />
            </button>
          ))}
        </div>
      )}
      {reviewing && hasRelated ? (
        <div className="observation-review" role="group" aria-label="核对相关偏好">
          <p>保留原偏好，同时新增这条建议吗？</p>
          <div className="observation-actions">
            <button type="button" className="outline" disabled={busy} onClick={() => setReviewing(false)}>
              取消
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => submit('confirm')}>
              仍然新增
            </button>
          </div>
        </div>
      ) : (
        <div className="observation-actions">
          {ignored ? (
            <button type="button" className="outline" disabled={busy} onClick={() => submit('restore')}>
              恢复建议
            </button>
          ) : (
            <>
              <button type="button" className="subtle" disabled={busy} onClick={() => submit('ignore')}>
                忽略
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => (hasRelated ? setReviewing(true) : submit('confirm'))}
              >
                <Check size={15} /> 确认记住
              </button>
            </>
          )}
        </div>
      )}
    </article>
  )
}

const messages = {
  confirm: '已记为正式偏好，原有待办和提醒保持不变。',
  ignore: '已忽略这条建议，可在「已忽略」中恢复。',
  restore: '已恢复建议，等待确认。',
}

export function Observations() {
  const { data, refresh, toast } = useStack()
  const { pending = [], ignored = [] } = data.observations ?? {}
  const [showIgnored, setShowIgnored] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const locked = useRef(false)
  const ignoredId = useId()

  async function decide(decision, pattern) {
    if (locked.current) return
    locked.current = true
    setBusy(decision)
    setError('')
    let outcome = ''
    try {
      if (pattern) {
        const { key, revision } = pattern
        await api('observations', { key, revision, decision })
        outcome = messages[decision]
      }
      const result = await refresh()
      if (result === null) throw new Error('列表刷新失败，请稍后重新检查。')
      const count = result?.observations?.pending?.length
      toast(
        outcome ||
          (count == null
            ? '已检查偏好建议。'
            : count
              ? '有 ' + count + ' 条建议待确认。'
              : '暂时没有新的偏好建议。'),
      )
      if (decision === 'restore' && ignored.length === 1) setShowIgnored(false)
    } catch (err) {
      const reason =
        err instanceof TypeError || err instanceof SyntaxError
          ? '未能读取本机服务的响应，请先检查最新建议。'
          : err.message
      setError(outcome + reason)
    } finally {
      locked.current = false
      setBusy('')
    }
  }

  // A changed evidence set must invalidate an in-progress confirmation.
  const card = (pattern, ignored) => (
    <Observation
      key={JSON.stringify([pattern.key, pattern.revision])}
      pattern={pattern}
      ignored={ignored}
      busy={!!busy}
      decide={decide}
    />
  )
  return (
    <section className="observations" aria-label="偏好建议" aria-busy={!!busy}>
      <div className="observation-heading">
        <Lightbulb size={18} />
        <h2>偏好建议{pending.length > 0 && <span className="count">{pending.length}</span>}</h2>
        <p>
          {pending.length
            ? '确认后才会记住，不会更改现有待办。'
            : '近 60 天内，至少 3 条同类待办的提醒改到同一时刻时，这里会显示建议。'}
        </p>
        <button type="button" className="link" disabled={!!busy} onClick={() => decide('check')}>
          {busy === 'check' ? <Busy /> : <RefreshCw size={14} />} 检查建议
        </button>
      </div>
      {error && (
        <div role="alert" className="warning">
          {error}
        </div>
      )}
      {pending.map((pattern) => card(pattern, false))}
      {ignored.length > 0 && (
        <div className="observation-ignored">
          <button
            type="button"
            className="subtle observation-ignored-toggle"
            aria-expanded={showIgnored}
            aria-controls={ignoredId}
            onClick={() => setShowIgnored(!showIgnored)}
          >
            <ChevronDown size={14} /> 已忽略 {ignored.length}
          </button>
          <div id={ignoredId} hidden={!showIgnored}>
            {showIgnored && ignored.map((pattern) => card(pattern, true))}
          </div>
        </div>
      )}
    </section>
  )
}
