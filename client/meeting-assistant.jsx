import React, { useEffect, useMemo, useState, useRef } from 'react'
import { ArrowUp, Languages, Sparkles, ArrowDown } from 'lucide-react'
import { api, Busy, useStack } from './common'
import { TranslationLanguage } from './speech-tools'
import { NoteClip } from './note-clip'
import { formatTimestampMs } from '../shared/meetings.mjs'
import { localChapters, talkStats } from '../shared/meeting-reading.mjs'
import { Markers } from './meeting-player'

export function LiveLines({ lines, partial, paused }) {
  const ref = useRef(null)
  const [follow, setFollow] = useState(true)
  useEffect(() => {
    const el = ref.current
    if (el && follow) el.scrollTop = el.scrollHeight
  }, [lines.length, partial, follow])
  return (
    <section className="meeting-panel meeting-live-lines">
      <div className="line wrap">
        <h2>实时字幕</h2>
        <button type="button" onClick={() => setFollow((v) => !v)} className="link">
          <ArrowDown size={14} />
          {follow ? '暂停跟随' : '跟随最新'}
        </button>
      </div>
      <p className="meta">本机预览 · 结束后按完整录音核对分句和说话人</p>
      <div
        ref={ref}
        className="meeting-live-list"
        role="log"
        onWheel={(e) => {
          if (e.deltaY < 0) setFollow(false)
        }}
      >
        {!lines.length && !partial && <p>{paused ? '已暂停录制' : '正在听，开口后将在这里显示字幕。'}</p>}
        {lines.slice(-400).map((line) => (
          <div key={line.id}>
            <time>{formatTimestampMs(line.startMs)}</time>
            <span>
              {line.inputChannel && (line.inputChannel === 'mic' ? '麦克风 · ' : '系统声 · ')}
              {line.text}
              {line.reviewReason && <small className="meta"> · {line.reviewReason}</small>}
            </span>
          </div>
        ))}
        {partial && (
          <div className="meeting-provisional">
            <time>识别中</time>
            <span>{partial}</span>
          </div>
        )}
      </div>
    </section>
  )
}

export function LiveAssistant({ lines, meeting, onEdit, elapsedNow, active }) {
  const [recap, setRecap] = useState('')
  const [busy, setBusy] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [target, setTarget] = useState('英语')
  const [translations, setTranslations] = useState([])
  const [fault, setFault] = useState('')
  const { toast } = useStack()
  const cursor = useRef(0)
  const controller = useRef(null)
  const currentLines = useRef(lines)
  currentLines.current = lines
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!active) {
      controller.current?.abort()
      setEnabled(false)
      return
    }
    if (!enabled || cursor.current >= lines.length) return
    if (controller.current) return
    const ac = new AbortController()
    controller.current = ac
    const translate = async () => {
      try {
        while (!ac.signal.aborted && cursor.current < currentLines.current.length) {
          const row = currentLines.current[cursor.current]
          const result = await api(
            'meetings/' + meeting.id + '/assist',
            { role: 'interpret', text: row.text, target },
            { signal: ac.signal },
          )
          if (ac.signal.aborted) return
          cursor.current++
          setTranslations((old) => [...old.slice(-79), { ...row, translation: result.text }])
        }
      } catch (error) {
        if (!ac.signal.aborted) {
          setFault(error.message)
          setEnabled(false)
        }
      } finally {
        if (controller.current === ac) controller.current = null
      }
    }
    void translate()
  }, [enabled, lines.length, target, active, meeting.id])
  function toggle() {
    setFault('')
    if (!enabled) cursor.current = lines.length
    else {
      controller.current?.abort()
      controller.current = null
    }
    setEnabled(!enabled)
  }
  async function summarize() {
    if (busy) return
    setBusy(true)
    try {
      const text = lines
        .map((l) => l.text)
        .join('\n')
        .slice(-13500)
      const result = await api('meetings/' + meeting.id + '/assist', { role: 'recap', text })
      setRecap(result.text)
    } catch (err) {
      toast(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="meeting-panel meeting-live-helper">
      <h2>重点与随记</h2>
      <Markers {...{ meeting, onEdit, elapsedNow }} capturing />
      {active && (
        <>
          <div className="line wrap">
            <h2>会中助手</h2>
            <button type="button" className="outline" disabled={busy || !lines.length} onClick={summarize}>
              {busy ? <Busy /> : <Sparkles size={14} />}回顾最近内容
            </button>
          </div>
          <p className="meta">
            回顾最近约 1.3 万字，或从现在起逐段翻译。启用后将相应字幕发给当前 Agent，可能联网。
          </p>
          {recap && <p className="meeting-recap">{recap}</p>}
          <div className="row wrap">
            <TranslationLanguage value={target} onChange={setTarget} disabled={enabled} />
            <button type="button" className="outline" onClick={toggle}>
              <Languages size={15} />
              {enabled ? '停止翻译' : '开启双向翻译'}
            </button>
          </div>
          {fault && <p className="notice">{fault}</p>}
          <div className="meeting-live-list">
            {[...translations].reverse().map((item) => (
              <div key={item.id}>
                <time>{formatTimestampMs(item.startMs)}</time>
                <span>{item.translation}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

export function ChapterList({ detail, onJump, selectSpeaker }) {
  const ai = !detail.summaryStale && detail.meeting.summary?.chapters?.length
  const chapters = useMemo(() => localChapters(detail), [detail])
  const people = useMemo(() => talkStats(detail), [detail])
  return (
    <div className="meeting-chapters">
      <h3>发言分布</h3>
      {people.map((s) => (
        <button
          type="button"
          className="meeting-chapter-speaker"
          key={s.id}
          onClick={() => selectSpeaker(s.id)}
        >
          <span>{s.displayName}</span>
          <i>
            <b style={{ width: s.share + '%' }} />
          </i>
          <small>
            {formatTimestampMs(s.ms)} · {s.count} 段
          </small>
        </button>
      ))}
      <h3>{ai ? '主题章节' : '时间脉络'}</h3>
      {!ai && <p className="meta">按停顿、时间与标记分段。生成纪要后可查看主题摘要。</p>}
      <div>
        {chapters.map((c, i) => (
          <button type="button" className="meeting-chapter" key={i} onClick={() => onJump(c.segmentIds)}>
            <time>{formatTimestampMs(c.startMs)}</time>
            <span>
              <strong>{c.title}</strong>
              {c.text && <small>{c.text}</small>}
              {c.count && <small>{c.count} 段发言</small>}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function Questions({ detail, onJump }) {
  const { meeting, speakers } = detail
  const [filter, setFilter] = useState('')
  const [turns, setTurns] = useState([])
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const controller = useRef(null)
  useEffect(() => () => controller.current?.abort(), [])
  async function ask(text) {
    if (busy || !text.trim()) return
    setBusy(true)
    setError('')
    const ac = (controller.current = new AbortController())
    try {
      const result = await api(
        'meetings/' + meeting.id + '/ask',
        {
          question: text.trim(),
          speakerId: filter || undefined,
          previous: turns.slice(-4).map(({ question, answer }) => ({ question, answer })),
        },
        { signal: ac.signal },
      )
      if (ac.signal.aborted) return
      setTurns((list) => [...list, { ...result, question: text.trim() }])
      setQuestion('')
    } catch (err) {
      if (!ac.signal.aborted) setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="meeting-questions">
      <h3>问这场会议</h3>
      <p className="meta">仅使用本场逐字稿。提问后将相关文字交给当前 Agent，可能联网。点击引文回看原话。</p>
      {detail.segments.some((s) => s.alternativeText) && (
        <p className="meta">识别有分歧的段落暂不参与回答，校对后即可引用。</p>
      )}
      <select
        aria-label="问答范围"
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value)
          setTurns([])
        }}
        disabled={busy}
      >
        <option value="">全部发言</option>
        {speakers.map((s) => (
          <option key={s.id} value={s.id}>
            {s.displayName}
          </option>
        ))}
      </select>
      <form
        className="meeting-ask-box"
        onSubmit={(e) => {
          e.preventDefault()
          ask(question)
        }}
      >
        <input
          aria-label="向会议提问"
          placeholder="例如，交付时间定了吗？"
          value={question}
          maxLength={1500}
          onChange={(e) => setQuestion(e.target.value)}
          disabled={busy}
        />
        <button
          type="submit"
          className="primary"
          aria-label="发送会议问题"
          disabled={!question.trim() || busy}
        >
          {busy ? <Busy /> : <ArrowUp size={16} />}
        </button>
      </form>
      <div className="row wrap">
        {busy ? (
          <button type="button" className="link" onClick={() => controller.current?.abort()}>
            停止回答
          </button>
        ) : (
          ['最后决定了什么？', '谁负责后续行动？', '还有哪些争议？'].map((text) => (
            <button type="button" className="meeting-pill" key={text} onClick={() => ask(text)}>
              {text}
            </button>
          ))
        )}
      </div>
      {error && <p className="notice">{error}</p>}
      {[...turns].reverse().map((turn, i) => (
        <article key={turns.length - i}>
          <strong>{turn.question}</strong>
          <p>{turn.answer}</p>
          {turn.partial && (
            <small>
              本次选取 {turn.selected} / {turn.total} 段相关发言
            </small>
          )}
          {turn.references.map(({ id, quote }, k) => {
            const seg = detail.segments.find((s) => s.id === id)
            return seg ? (
              <button key={k} type="button" className="meeting-ref" onClick={() => onJump([id])}>
                <time>{formatTimestampMs(seg.startMs)}</time>
                {seg.speakerName}　“{quote}”
              </button>
            ) : null
          })}
          {turn.references.length > 0 && (
            <NoteClip
              folder="会议"
              title={turn.question}
              route={'meetings/' + meeting.id}
              content={
                turn.question +
                '\n\n' +
                turn.answer +
                '\n\n' +
                turn.references.map((r) => '“' + r.quote + '”').join('\n')
              }
              label="回答存为笔记"
            />
          )}
        </article>
      ))}
    </div>
  )
}
