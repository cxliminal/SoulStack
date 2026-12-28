import { createHash, randomUUID } from 'node:crypto'
import { playbackFiles } from './playback-files.mjs'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const week = 7 * 24 * 60 * 60 * 1000
const maxTrackBytes = 96 * 1024 * 1024

function freshUntil(headers, now) {
  const policy = headers.get('cache-control') || ''
  if (/\b(no-store|no-cache)\b/i.test(policy) || /no-cache/i.test(headers.get('pragma') || '')) return 0
  const age = Number(headers.get('age') || 0)
  const maxAge = policy.match(/\bmax-age\s*=\s*"?(\d+)/i)
  const expires = maxAge ? now + (Number(maxAge[1]) - age) * 1000 : Date.parse(headers.get('expires'))
  return Number.isFinite(expires) ? Math.min(now + week, expires) : now + week
}

function describe(response, url, type, now, limit) {
  const { headers, status } = response
  if (status !== 200 && status !== 206) return
  if (!/^(identity)?$/i.test(headers.get('content-encoding') || '')) return
  const until = freshUntil(headers, now)
  if (until <= now) return
  const length = headers.has('content-length') ? Number(headers.get('content-length')) : null
  if (length !== null && (!Number.isSafeInteger(length) || length <= 0 || length > limit)) return
  const token = randomUUID()
  if (status === 200) {
    // Do not freeze an open-ended live stream into a replayable file.
    if (length === null || headers.has('content-range')) return
    return { type, until, token, length }
  }
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(headers.get('content-range') || '')
  if (!range) return
  const [, start, end, total] = range.map(Number)
  if (start > end || end >= total || total > limit || (length !== null && length !== end - start + 1)) return
  if (end - start + 1 === total) return { type, until, token, length: total }
  // Only join ranges of the same representation. When there is no entity
  // tag the exact source address must also match. Keep only a digest.
  const etag = headers.get('etag')
  const validator = etag && !etag.startsWith('W/') ? etag : url
  const version = hash(JSON.stringify([validator, headers.get('last-modified'), type, total]))
  return { type, until, token, length: end - start + 1, start, total, version }
}

// Keep a sparse set of completed HTTP ranges. Do not preallocate an entire
// song for WebKit's initial bytes=0-1 probe. Overlaps must agree byte for byte.
function merge(previous, part) {
  if (!part.version) return part
  const same = previous?.version === part.version
  const end = part.start + part.bytes.length
  let cursor = part.start
  const segments = []
  function addUntil(stop) {
    if (cursor >= stop) return
    const bytes =
      cursor === part.start && stop === end
        ? part.bytes
        : Buffer.from(part.bytes.subarray(cursor - part.start, stop - part.start))
    segments.push({ start: cursor, bytes })
    cursor = stop
  }
  // Store adjacent segments separately until the file is complete. A stream
  // of small range reads should never recopy a growing prefix on every read.
  if (same) {
    for (const saved of previous.segments) {
      addUntil(Math.min(saved.start, end))
      const stop = Math.min(saved.start + saved.bytes.length, end)
      if (cursor < stop) {
        const old = saved.bytes.subarray(cursor - saved.start, stop - saved.start)
        if (!old.equals(part.bytes.subarray(cursor - part.start, stop - part.start))) return
        cursor = stop
      }
      segments.push(saved)
    }
  }
  addUntil(end)
  const until = same ? Math.min(previous.until, part.until) : part.until
  const size = segments.reduce((sum, seg) => sum + seg.bytes.length, 0)
  if (size === part.total) {
    const bytes = Buffer.concat(
      segments.map((seg) => seg.bytes),
      size,
    )
    return { bytes, type: part.type, token: part.token, until }
  }
  if (segments.length <= 4096) return { version: part.version, until, segments, size }
}

export function createPlaybackCache({
  limit = 128 * 1024 * 1024,
  now = Date.now,
  files = playbackFiles(),
} = {}) {
  const entries = new Map()
  const maxBytes = Math.min(limit, maxTrackBytes)
  let used = 0
  let receiving = 0
  function remove(name) {
    const entry = entries.get(name)
    if (!entry) return
    used -= entry.size
    entries.delete(name)
  }
  function remember(name, entry) {
    remove(name)
    if (!entry) return
    entry.size ??= entry.bytes.length
    entries.set(name, entry)
    used += entry.size
    while (used > limit || entries.size > 256) remove(entries.keys().next().value)
  }
  function current(name) {
    const entry = entries.get(name)
    if (entry?.until > now()) return entry
    remove(name)
  }
  function track(owner, identity, deviceKey, active) {
    const name = hash(owner) + '-' + hash(JSON.stringify(identity))
    return {
      read() {
        const hit = (entry) => {
          if (!active() || !entry?.bytes || entry.until <= now()) return
          remember(name, entry)
          return entry
        }
        const entry = current(name)
        if (!entry && deviceKey) return files.load(name, deviceKey, maxBytes).then(hit)
        return hit(entry)
      },
      // Tee the bytes already accepted by the streaming proxy. Playback and
      // backpressure never wait for a second download or a disk write.
      capture(response, url, type) {
        const part = describe(response, url, type, now(), maxBytes)
        if (!part || !active()) return
        const chunks = []
        let size = 0
        let stopped = false
        function cancel() {
          if (stopped) return
          stopped = true
          receiving -= size
          chunks.length = 0
        }
        return {
          token: part.version ? undefined : part.token,
          append(chunk) {
            if (stopped) return
            if (size + chunk.length > part.length || receiving + chunk.length > limit) return cancel()
            chunks.push(Buffer.from(chunk))
            size += chunk.length
            receiving += chunk.length
          },
          finish() {
            if (stopped || !size || !active() || part.length !== size) return cancel()
            const bytes = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size)
            cancel()
            const previous = current(name)
            if (previous?.bytes && part.version) return
            const entry = merge(previous, { ...part, bytes })
            remember(name, entry)
            if (entry?.bytes && deviceKey) void files.save(name, deviceKey, entry)
          },
          cancel,
        }
      },
    }
  }
  function clear(owner, persistent = false) {
    const prefix = owner ? hash(owner) + '-' : ''
    for (const name of entries.keys()) if (name.startsWith(prefix)) remove(name)
    if (persistent && prefix) return files.clear(prefix)
    return files.flush()
  }
  return { track, clear }
}

export const playbackCache = createPlaybackCache()

// A repeat request still goes through module, device and session checks.
// A paired phone with the same in-memory Blob needs only confirmation.
export function sendCachedTrack(entry, req, res) {
  const { bytes, type, token } = entry
  const total = bytes.length
  const range = req.headers.range
  if (req.soulstackMobile) {
    res.setHeader('x-folia-replay', token)
    if (!range && req.headers['x-folia-replay'] === token) {
      res.status(204)
      return res.end()
    }
  }
  let start = 0,
    end = total - 1
  res.setHeader('accept-ranges', 'bytes')
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim())
    if (match?.[1]) {
      start = Number(match[1])
      if (match[2]) end = Math.min(end, Number(match[2]))
    } else if (match?.[2]) start = Math.max(0, total - Number(match[2]))
    else start = total
    if (start > end) {
      res.status(416)
      res.setHeader('content-range', 'bytes */' + total)
      return res.end()
    }
    res.setHeader('content-range', 'bytes ' + start + '-' + end + '/' + total)
  }
  res.status(range ? 206 : 200)
  res.setHeader('content-type', type)
  res.setHeader('content-length', String(end - start + 1))
  if (req.method !== 'HEAD') res.write(bytes.subarray(start, end + 1))
  res.end()
}
