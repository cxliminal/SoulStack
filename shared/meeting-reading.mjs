import { formatTimestampMs } from './meetings.mjs'

// Reading mode is always derived from the saved text. Only omit isolated
// filler sounds followed by punctuation; never change numbers or commitments.
export function readText(row, mode = 'edited') {
  if (mode === 'original') return row.originalText || row.text
  if (mode !== 'clean') return row.text
  return (
    row.text.replace(/(^|[，。！？、\s])(?:嗯+|呃+|唔+|额+|uh+|um+)[,，、\s]+/giu, '$1').trim() || row.text
  )
}
export function talkStats(detail) {
  const groups = new Map(detail.speakers.map((s) => [s.id, { ...s, ms: 0, count: 0 }]))
  let total = 0
  for (const s of detail.segments) {
    const row = groups.get(s.speakerId)
    if (!row) continue
    row.count++
    row.first ??= s
    row.ms += Math.max(0, s.endMs - s.startMs)
    total += Math.max(0, s.endMs - s.startMs)
  }
  return [...groups.values()]
    .filter((s) => s.count)
    .map((s) => ({ ...s, share: total ? Math.round((s.ms * 100) / total) : 0 }))
    .sort((a, b) => b.ms - a.ms)
}

export function localChapters(detail) {
  if (!detail.summaryStale && detail.meeting.summary?.chapters?.length) return detail.meeting.summary.chapters
  const chapters = []
  const marks = detail.meeting.markers || []
  const size = detail.meeting.durationSeconds > 3600 ? 300000 : 120000
  let current = null,
    prev = null
  for (const s of detail.segments) {
    const mark = marks.find(
      (m) => m.time > (prev?.startMs ?? -1) && m.time <= s.startMs && (!m.audioId || m.audioId === s.audioId),
    )
    if (
      !current ||
      mark ||
      s.startMs - current.startMs >= size ||
      s.startMs - prev.endMs >= 45000 ||
      current.count >= 32
    ) {
      const title = mark?.text || s.text.split(/[。！？\n]/)[0] || s.text
      current = {
        startMs: s.startMs,
        title: Array.from(title).slice(0, 32).join('') + (Array.from(title).length > 32 ? '…' : ''),
        count: 0,
        segmentIds: [s.id],
      }
      chapters.push(current)
    }
    current.count++
    prev = s
  }
  return chapters
}

export function meetingDocument(
  detail,
  { mode = 'edited', scope = 'all', stamps = true, speakers = true } = {},
) {
  const { meeting, segments } = detail
  const summary = meeting.summary
  const rows = [{ level: 1, text: meeting.title }]
  const add = (text, level = 0) => rows.push({ text, level })
  if (meeting.venue && scope !== 'transcript') add('会议地点　' + meeting.venue)
  if (meeting.notes && scope !== 'transcript') add(meeting.notes)
  if (scope !== 'transcript') {
    if (summary) {
      if (detail.summaryStale) add('会议已修改，请核对以下纪要。')
      add('会议纪要', 2)
      add(summary.overview)
      for (const [key, label] of Object.entries({
        chapters: '主题章节',
        decisions: '明确决定',
        information: '信息同步',
        actionItems: '行动项',
        discussions: '讨论要点',
        openQuestions: '待确认',
      })) {
        if (!summary[key]?.length) continue
        add(label, 2)
        for (const item of summary[key]) {
          const time = segments.find((s) => s.id === item.segmentIds?.[0])?.startMs
          const title = item.title || item.topic || item.question || item.text
          const body = item.detail || item.context || (item.text !== title ? item.text : '')
          add(
            '• ' +
              [
                stamps && time != null && formatTimestampMs(time),
                title,
                body,
                item.ownerSpeaker,
                item.dueDate,
              ]
                .filter(Boolean)
                .join(' · '),
          )
          if (item.quote) add('“' + item.quote + '”')
        }
      }
    }
    if (meeting.markers?.length) {
      add('标记与随记', 2)
      for (const mark of meeting.markers)
        add([stamps && formatTimestampMs(mark.time), mark.text].filter(Boolean).join(' · '))
    }
  }
  if (scope !== 'summary' && segments.length) {
    add(mode === 'original' ? '识别原稿' : '逐字稿', 2)
    for (const row of segments)
      add(
        [stamps && formatTimestampMs(row.startMs), speakers && row.speakerName, readText(row, mode)]
          .filter(Boolean)
          .join('  '),
      )
  }
  return rows
}

export function meetingText(rows, markdown = false) {
  return rows
    .map((r) => (markdown && r.level ? '#'.repeat(r.level) + ' ' : '') + r.text)
    .join(markdown ? '\n\n' : '\n')
}

function subtitleTime(ms, vtt) {
  const whole = Math.floor(ms / 1000)
  const time = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
  return time + (vtt ? '.' : ',') + String(ms % 1000).padStart(3, '0')
}
export function subtitles(segments, { mode = 'edited', speakers = true, vtt = false } = {}) {
  return (
    (vtt ? 'WEBVTT\n\n' : '') +
    segments
      .map((s, i) => {
        const end =
          s.endMs > s.startMs
            ? s.endMs
            : Math.max(s.startMs + 1, Math.min(s.startMs + 3500, segments[i + 1]?.startMs ?? Infinity))
        const line = readText(s, mode).replace(/\r?\n+/g, ' ')
        return (
          i +
          1 +
          '\n' +
          subtitleTime(s.startMs, vtt) +
          ' --> ' +
          subtitleTime(end, vtt) +
          '\n' +
          (speakers ? s.speakerName + '：' : '') +
          line +
          '\n'
        )
      })
      .join('\n')
  )
}
