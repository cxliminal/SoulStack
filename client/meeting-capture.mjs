// Record the most recent complete chunk before a page can be closed. A successful
// server acknowledgement is the only normal reason to remove pending audio.
const pending = new Map()
const active = new Set()
let database

function openJournal() {
  if (database) return database
  database = new Promise((resolve, reject) => {
    const request = indexedDB.open('soulstack-recording-buffer', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('takes', { keyPath: 'captureId' }).createIndex('meeting', 'meetingId')
      db.createObjectStore('chunks')
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = null
      }
      db.onclose = () => {
        database = null
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('无法打开录音暂存区。'))
  }).catch((err) => {
    database = null
    throw err
  })
  return database
}

async function journal(mode, run) {
  const db = await openJournal()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['takes', 'chunks'], mode)
    tx.onabort = () => reject(tx.error || new Error('录音暂存失败。'))
    const result = run(tx.objectStore('takes'), tx.objectStore('chunks'))
    tx.oncomplete = () => resolve(result?.result)
  })
}

const range = (id) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])

async function drop(id) {
  await journal('readwrite', (takes, chunks) => {
    chunks.delete(range(id))
    takes.delete(id)
  })
  pending.delete(id)
}

async function list(meetingId) {
  const saved = await journal('readonly', (takes) => takes.index('meeting').getAll(meetingId)).catch(() => [])
  const result = new Map(saved.map((t) => [t.captureId, t]))
  for (const [id, item] of pending) if (item.meta.meetingId === meetingId) result.set(id, item.meta)
  return [...result.values()].sort((a, b) => a.offsetMs - b.offsetMs)
}

export async function discardCaptures(meetingId) {
  for (const take of await list(meetingId)) {
    pending.delete(take.captureId)
    await drop(take.captureId)
  }
}

// Web Locks distinguish a crashed tab from one still capturing. A second
// tab cannot recover an unfinished file while the first is appending to it.
export async function acquireCapture(meetingId) {
  if (active.has(meetingId)) return null
  active.add(meetingId)
  const free = () => active.delete(meetingId)
  if (!navigator.locks?.request) return free
  return new Promise((resolve, reject) => {
    navigator.locks
      .request('soulstack-recording-' + meetingId, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          free()
          resolve(null)
          return
        }
        await new Promise((release) =>
          resolve(() => {
            free()
            release()
          }),
        )
      })
      .catch((err) => {
        free()
        reject(err)
      })
  })
}

// A live call and a recording must not pick up one another, even in
// separate tabs or while minimized. Saving/recovering has a per-meeting lock.
export async function acquireAudioSession() {
  const release = await acquireCapture('live-audio')
  if (!release) throw new Error('已有通话或录音正在使用音频，请先结束后再试。')
  return release
}

export function createTake(meetingId, offsetMs, mimeType, onStorageError, separateInputs = false) {
  const captureId = crypto.randomUUID()
  const chunks = []
  const meta = {
    captureId,
    meetingId,
    offsetMs,
    mimeType,
    separateInputs,
    status: 'paused',
    durationSeconds: 0,
    count: 0,
  }
  let stored = Promise.resolve()
  let storageError = false
  let size = 0
  const persist = (blob, elapsed) => {
    const index = chunks.length
    if (blob?.size) {
      chunks.push(blob)
      size += blob.size
    }
    meta.durationSeconds = Math.max(1, Math.ceil((elapsed - offsetMs) / 1000))
    meta.count = chunks.length
    const copy = { ...meta }
    stored = stored.then(async () => {
      if (storageError) return
      try {
        await journal('readwrite', (takes, store) => {
          if (blob?.size) store.put(blob, [captureId, index])
          takes.put(copy)
        })
      } catch {
        storageError = true
        onStorageError()
      }
    })
    return size
  }
  return {
    append: persist,
    async finish(elapsed, status, upload) {
      if (!chunks.length) throw new Error('麦克风没有返回可保存的音频，会议仍保留。')
      meta.status = status
      persist(null, elapsed)
      const blob = new Blob(chunks, { type: mimeType })
      pending.set(captureId, { meta, blob })
      await stored
      return sendTake(meta, blob, upload)
    },
  }
}

async function sendTake(meta, blob, upload) {
  const result = await upload(
    meta.meetingId,
    blob,
    'recording-' + meta.captureId + (blob.type.includes('mp4') ? '.m4a' : '.webm'),
    meta,
  )
  pending.delete(meta.captureId)
  await drop(meta.captureId).catch(() => {})
  return result
}

export async function recoverCaptures(meetingId, audios, upload) {
  const recovered = []
  for (const take of await list(meetingId)) {
    const id = take.captureId
    if (audios.some((a) => a.captureId === id)) {
      pending.delete(id)
      await drop(id).catch(() => {})
      continue
    }
    let blob = pending.get(id)?.blob
    if (!blob) {
      const blocks = await journal('readonly', (_, chunks) => chunks.getAll(range(id)))
      if (!blocks.length || blocks.length !== take.count)
        throw new Error('暂存录音分段不完整，已保留本机缓存。')
      blob = new Blob(blocks, { type: take.mimeType })
    }
    recovered.push(await sendTake(take, blob, upload))
  }
  return recovered
}
