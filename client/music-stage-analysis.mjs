// Loaded only when an effect explicitly needs its beat grid or stems.
// Media comes directly from the local library's File/Blob, never a provider
// handle or a remote URL. Cache only the small numerical results.
const names = { beat_this: '节拍', htdemucs: '鼓点和人声' }
const memory = new Map()
const maxEntries = 24

function remember(key, result) {
  memory.set(key, result)
  if (memory.size > maxEntries) memory.delete(memory.keys().next().value)
}

async function cached(key, result) {
  if (!result && memory.has(key)) return memory.get(key)
  if (result) remember(key, result)
  // Playback and analysis must also work with storage denied or full.
  let db
  try {
    db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('soulstack.folia.events', 1)
      request.onupgradeneeded = () =>
        request.result.createObjectStore('tracks').createIndex('created', 'created')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('tracks', result ? 'readwrite' : 'readonly')
      const store = tx.objectStore('tracks')
      const request = result ? store.put({ created: Date.now(), result }, key) : store.get(key)
      if (result) {
        const keys = store.index('created').getAllKeys()
        keys.onsuccess = () => keys.result.slice(0, -maxEntries).forEach((old) => store.delete(old))
      }
      tx.oncomplete = () => resolve(request.result?.result)
      tx.onabort = () => reject(tx.error)
    })
  } catch {
    return undefined
  } finally {
    db?.close()
  }
}

async function resample(samples) {
  const ctx = new OfflineAudioContext(1, Math.ceil(samples.length / 2), 22050)
  const input = ctx.createBuffer(1, samples.length, 44100)
  input.copyToChannel(samples, 0)
  const source = ctx.createBufferSource()
  source.buffer = input
  source.connect(ctx.destination)
  source.start()
  return (await ctx.startRendering()).getChannelData(0).slice()
}

async function decode(file, name, signal) {
  const beats = name === 'beat_this'
  const context = new OfflineAudioContext(2, 1, beats ? 22050 : 44100)
  const data = await file.arrayBuffer()
  signal.throwIfAborted()
  const buffer = await context.decodeAudioData(data)
  const left = buffer.getChannelData(0).slice()
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left
  if (!beats) return { left, right: left === right ? left : right.slice() }
  if (right !== left) for (let i = 0; i < left.length; i++) left[i] = (left[i] + right[i]) / 2
  return { mono: left }
}

async function analyse(file, name, signal, status) {
  const label = names[name]
  const worker = new Worker('/folia-stage/analysis.js')
  let abort
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker.onerror = () => reject(new Error('本机动感分析器启动失败。'))
      worker.onmessage = async ({ data }) => {
        if (signal.aborted) return
        try {
          if (data.type === 'ready') {
            status('正在读取' + label + '模型，首次使用会下载到本机…')
            const response = await fetch('/api/music/folia-model/' + name, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
              body: '{}',
              signal,
            })
            if (!response.ok) throw new Error('未能获取' + label + '模型，请检查网络和可用空间。')
            const weights = await response.arrayBuffer()
            signal.throwIfAborted()
            status('正在分析' + label + '…')
            const audio = await decode(file, name, signal).catch(() => {
              throw new Error('当前设备无法解码此文件的音轨。')
            })
            signal.throwIfAborted()
            const buffers = new Set(Object.values(audio).map((channel) => channel.buffer))
            worker.postMessage({ type: 'analyse', name, weights, ...audio }, [weights, ...buffers])
          } else if (data.type === 'resample') {
            const samples = await resample(data.samples)
            if (!signal.aborted) worker.postMessage({ type: 'resampled', samples }, [samples.buffer])
          } else if (data.type === 'failed')
            reject(
              new Error(data.phase === 'open' ? '设备未提供可用的 WebGPU。' : '本机' + label + '分析失败。'),
            )
          else if (data.type === 'progress') status('正在分析' + label + ' · ' + data.percent + '%')
          else if (data.type === 'result') resolve(data.result)
        } catch (error) {
          reject(error)
        }
      }
      worker.postMessage({ type: 'open' })
    })
  } finally {
    signal.removeEventListener('abort', abort)
    worker.terminate()
  }
}

export async function localEvents({ file, trackId, duration, beats, stems, mode, signal, status, deliver }) {
  if (!(file instanceof Blob) || !trackId?.startsWith('local-') || !['on', 'cached'].includes(mode)) return
  const wanted = [...(beats ? ['beat_this'] : []), ...(stems ? ['htdemucs'] : [])]
  const used = []
  const errors = []
  const missing = []
  for (const name of wanted) {
    signal.throwIfAborted()
    const key = ['0.8.6', trackId, file.size, name].join('/')
    let result = await cached(key)
    signal.throwIfAborted()
    if (!result && mode === 'on') {
      if (!navigator.gpu) {
        errors.push('设备未提供 WebGPU，仍可使用缓存。')
        continue
      }
      // Keep decoded multichannel buffers bounded on memory-limited devices.
      if (file.size > 256 * 1024 * 1024 || !duration || duration > 900) {
        errors.push(duration ? '本机分析支持 15 分钟、256 MB 以内的文件。' : '等待读取文件时长…')
        continue
      }
      try {
        result = await analyse(file, name, signal, status)
      } catch (error) {
        signal.throwIfAborted()
        errors.push(error.message)
        continue
      }
      signal.throwIfAborted()
      void cached(key, result)
    }
    if (result) {
      deliver(result)
      used.push(names[name])
    } else missing.push(names[name])
  }
  const done = used.length ? '已接入' + used.join('、') + '。' : ''
  const unavailable = !used.length
    ? '本曲尚无相关缓存。'
    : missing.length
      ? '还没有' + missing.join('、') + '缓存。'
      : ''
  status(done + (errors[0] || unavailable), errors.length > 0)
}
