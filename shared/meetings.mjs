// Older records did not store an explicit choice. Protect every recording,
// including resumed sessions and imported audio. A typed legacy transcript
// without a recording can still be used for a manually requested summary.
export function meetingLocalOnly(meeting, hasAudio = true) {
  return meeting.speechOptions?.localOnly ?? (hasAudio || ['recording', 'paused'].includes(meeting.status))
}

export const MEETING_STATUSES = ['recording', 'paused', 'completed', 'cancelled']
export const MEETING_LANGUAGES = ['zh-en', 'zh', 'en', 'yue', 'ja', 'ko']
export const MEETING_ACTION_KINDS = ['task', 'project', 'learningPlan', 'person', 'relation']

export const MEETING_LANGUAGE_LABELS = {
  'zh-en': '中英混合',
  yue: '粤语',
  ja: '日语',
  ko: '韩语',
  zh: '中文',
  en: 'English',
}

export { MEETING_STATUS_LABELS } from './meeting-status.mjs'

export const AUDIO_LIMIT_BYTES = 256 * 1024 * 1024 // 256 MB per audio file

const normalizeActionTitle = (value) =>
  String(value || '').normalize('NFKC').trim().replace(/^(去|要|记得)/, '').replace(/\s+/g, '').toLocaleLowerCase()

export function sameActionTitle(a, b) {
  return normalizeActionTitle(a) === normalizeActionTitle(b)
}

// Follow the creation receipt without rebinding the original meeting. Adding a
// subtask points at its parent, but did not create that parent.
export function meetingOrigin({ proposals, meetings }, recordId) {
  const source = proposals?.find((p) =>
    p.guards?.meeting && p.status === 'executed' &&
    p.receipt?.op === 'create' && p.receipt.targetId === recordId,
  )?.guards.meeting
  if (!source) return null
  const meeting = meetings?.find((m) => m.id === source.meetingId && !m.deletedAt)
  if (!meeting) return null
  return {
    id: meeting.id,
    title: meeting.title,
    route: 'meetings/' + meeting.id + (source.segmentId ? '/' + source.segmentId : ''),
  }
}

export function speakerLabelFor(index) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  if (index < letters.length) return '说话人 ' + letters[index]
  return '说话人 ' + (index + 1)
}

export function formatTimestampMs(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

export function parseTimestampToMs(raw) {
  if (!raw || typeof raw !== 'string') return null
  const clean = raw.trim().replace(',', '.')
  const m = clean.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?$/)
  if (!m) return null
  const h = m[1] ? Number(m[1]) : 0
  const min = Number(m[2])
  const sec = Number(m[3])
  if (sec >= 60 || (m[1] && min >= 60)) return null
  const frac = m[4] ? Number(m[4].padEnd(3, '0')) : 0
  return ((h * 60 + min) * 60 + sec) * 1000 + frac
}

/**
 * Parse pasted transcript text (supports "[00:12] 说话人 A: 内容", "00:01:10 张三：内容",
 * SRT/VTT-like timestamp blocks, or plain lines).
 */
export function parseTranscriptText(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const rawLines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
  const rangePattern =
    /^(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)(?:\s+.*)?$/
  const lines = []
  const isVtt = /^WEBVTT(?:\s|$)/i.test(rawLines[0])
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    if (!line || /^WEBVTT(?:\s|$)/i.test(line)) continue
    if (isVtt && /^(NOTE(?:\s|$)|STYLE$|REGION$)/.test(line)) {
      while (rawLines[i + 1]) i++
      continue
    }
    if ((/^\d+$/.test(line) || isVtt) && rangePattern.test(rawLines[i + 1])) continue
    lines.push(line)
    if (!rangePattern.test(line)) continue
    const cue = []
    while (rawLines[i + 1] && !rangePattern.test(rawLines[i + 1])) {
      if (/^\d+$/.test(rawLines[i + 1]) && rangePattern.test(rawLines[i + 2])) break
      cue.push(rawLines[++i])
    }
    if (cue.length)
      lines.push(
        cue
          .join('\n')
          .replace(/^<v(?:\.\S+)?\s+([^>]+)>/i, '$1: ')
          .replace(/<\/v>$/i, ''),
      )
  }

  const result = []
  let cursorMs = 0
  let pendingRange = null

  for (const line of lines) {
    // SRT / VTT time range line: 00:00:05,000 --> 00:00:10,500
    const rangeMatch = line.match(rangePattern)
    if (rangeMatch) {
      const startMs = parseTimestampToMs(rangeMatch[1])
      const endMs = parseTimestampToMs(rangeMatch[2])
      if (startMs != null) {
        pendingRange = { startMs, endMs: endMs != null && endMs >= startMs ? endMs : startMs + 5000 }
      }
      continue
    }

    let startMs = pendingRange ? pendingRange.startMs : cursorMs
    let endMs = pendingRange ? pendingRange.endMs : cursorMs + 5000
    pendingRange = null

    let rest = line
    // Optional leading timestamp: [01:23] or 01:23 or 00:01:23
    const tsMatch = rest.match(/^[\[(]?(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)[\])]?\s+(.*)$/)
    if (tsMatch) {
      const parsed = parseTimestampToMs(tsMatch[1])
      if (parsed != null) {
        startMs = parsed
        endMs = parsed + 5000
        rest = tsMatch[2].trim()
      }
    }

    // Optional speaker prefix: "说话人 A：..." or "张三: ..." or "Speaker 1: ..."
    let speaker = '说话人 A'
    const spkMatch = !/^https?:\/\//i.test(rest) && rest.match(/^([^:：\n]{1,24})[:：]\s*(.+)$/s)
    if (spkMatch) {
      speaker = spkMatch[1].trim()
      rest = spkMatch[2].trim()
    }

    if (!rest) continue
    result.push({
      speaker,
      startMs,
      endMs: Math.max(startMs, endMs),
      text: rest,
    })
    cursorMs = Math.max(cursorMs + 5000, endMs)
  }

  // Adjust endMs of each segment so it doesn't overlap next segment's startMs when inferred
  for (let i = 0; i < result.length - 1; i++) {
    if (result[i + 1].startMs > result[i].startMs && result[i].endMs > result[i + 1].startMs) {
      result[i].endMs = result[i + 1].startMs
    }
  }
  return result
}

// Manual imports can be alternate recordings of the same meeting. Live takes
// have an explicit offset, so a transcript timestamp also selects the take.
export function meetingAudioAt(audios, activeId, ms) {
  const elapsed = Math.max(0, Number(ms) || 0)
  const current = audios.find((a) => a.id === activeId)
  let chosen = current || audios[0]
  if (!chosen) return null
  if (!current || current.captureId) {
    let latest = null
    for (const a of audios) {
      if (!a.captureId || a.offsetMs > elapsed) continue
      if (!latest || a.offsetMs >= latest.offsetMs) latest = a
    }
    chosen = latest || chosen
  }
  return { id: chosen.id, time: Math.max(0, elapsed - (chosen.offsetMs || 0)) / 1000 }
}
