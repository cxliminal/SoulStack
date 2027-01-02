import { canUseMandarinAlone, canPreviewMandarin } from './meeting-mandarin.mjs'
import { recognitionPass } from './speech-reading.mjs'
import { confirmMeetingText } from './meeting-review.mjs'
import { meetingGate } from '../shared/voice-activity.mjs'
import { fork } from 'node:child_process'
import { check } from './db.mjs'
import { validateWav } from './voice.mjs'
import { speechDir, speechStatus } from './speech-models.mjs'
import { audioLanguages } from '../shared/speech.mjs'
import { createPrecisionService, launchMandarin, launchSpeakerReview } from './speech-precision.mjs'

const failure = (message) => Object.assign(new Error(message), { status: 503 })

// One bounded interactive queue independent of long-running meeting jobs.
// Native model failures cannot take down the HTTP service. No audio on disk.
function createCpuWorker(refine) {
  let child,
    idle,
    current,
    closed = false
  const queue = []
  function end() {
    clearTimeout(idle)
    const previous = child
    child = null
    previous?.kill()
  }
  function next() {
    if (closed || current) return
    clearTimeout(idle)
    if (!queue.length) {
      idle = setTimeout(end, 90000)
      idle.unref()
      return
    }
    const job = (current = queue.shift())
    if (job.signal?.aborted) return finish(failure('已停止识别。'))
    try {
      if (!child) {
        const worker = (child = fork(new URL('./speech-engine.mjs', import.meta.url), [], {
          execArgv: [],
          serialization: 'advanced',
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          env: { SOULSTACK_SPEECH_DIR: speechDir(), LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin' },
        }))
        const gone = () => {
          if (child !== worker) return
          end()
          finish(failure('离线语音进程已停止，请重新检测语音模型。'))
        }
        worker.once('exit', gone)
        worker.once('error', gone)
        worker.on('message', (message) => {
          if (child !== worker || !current) return
          if (message.refine) {
            const active = current
            const options = active.input.options || active.input
            const reply = (reading) => {
              if (child === worker && current === active && worker.connected) worker.send({ reading })
            }
            if (!refine || !(options.precision || options.fireRed)) return reply(null)
            active.inference ??= new AbortController()
            refine(message.refine, options, {
              interactive: !active.input.input,
              signal: active.inference.signal,
            }).then(reply, () => reply(null))
            return
          }
          if (message.progress) {
            current.progress?.(message.progress)
            return
          }
          finish(message.error ? failure(message.error) : null, message.result)
        })
      }
      job.abort = () => {
        if (job !== current) return
        end()
        finish(failure(job.signal?.aborted ? '已取消转写。' : '本机识别超时，请重试。'))
      }
      job.signal?.addEventListener('abort', job.abort, { once: true })
      job.timer = setTimeout(job.abort, job.input.input ? 6 * 3600 * 1000 : 35000)
      child.send(job.input)
    } catch {
      end()
      finish(failure('无法启动离线语音进程。'))
    }
  }
  function finish(error, value) {
    const job = current
    if (!job) return
    current = null
    clearTimeout(job.timer)
    job.inference?.abort()
    if (job.abort) job.signal?.removeEventListener('abort', job.abort)
    if (error) job.reject(error)
    else job.resolve(value)
    next()
  }
  function submit(input, { signal, progress, interactive } = {}) {
    check(!closed, '语音服务正在退出。', 503)
    check(queue.length < 8, '本机处理队列已满，请稍后再试。', 429)
    return new Promise((resolve, reject) => {
      const job = { input, resolve, reject, signal, progress }
      if (interactive) queue.unshift(job)
      else queue.push(job)
      next()
    })
  }
  function close() {
    closed = true
    end()
    const error = failure('语音服务正在退出。')
    finish(error)
    for (const job of queue.splice(0)) job.reject(error)
  }
  return { submit, close }
}

// Only one copy of the large Mandarin model is needed. Load lazily in a
// separate process, so an optional native decoder cannot take down capture.
export function createFireRedService({
  cpu = createCpuWorker(),
  metal = createPrecisionService(launchMandarin),
} = {}) {
  let retryAt = 0
  async function read(pcm, config) {
    if (config.signal?.aborted) return null
    if (config.accelerate) {
      const query = config.preview ? { pcm, preview: true } : config.check ? { pcm, check: true } : { pcm }
      if (config.stream) query.stream = config.stream
      const accelerated = await metal.read(query, config).catch(() => null)
      if (config.signal?.aborted) return null
      if (accelerated) return {
        fireRedText: accelerated.text,
        fireRedBackend: 'mlx',
        ...(accelerated.retried && { fireRedRetried: true }),
        ...(accelerated.number && { numberReading: accelerated.number }),
        ...(config.check && !config.preview && accelerated.quality && { fireRedQuality: accelerated.quality }),
      }
    }
    if (config.preview || config.passage || Date.now() < retryAt) return null
    try {
      const result = await cpu.submit({ pcm, readFireRed: true }, config)
      return { fireRedText: result.text, fireRedBackend: 'cpu' }
    } catch {
      if (!config.signal?.aborted) retryAt = Date.now() + 30000
      return null
    }
  }
  function warm() {
    if (process.env.SOULSTACK_MANDARIN_CPU !== '1') return metal.read({ warm: true }, { interactive: true })
  }
  function close() {
    cpu.close()
    metal.close()
  }
  return { read, warm, close }
}

export function createSpeechWorker(sharedPrecision, sharedFireRed) {
  const precision = sharedPrecision || createPrecisionService()
  const fireRed = sharedFireRed || createFireRedService()
  const cpu = createCpuWorker(refine)
  const captions = new Set()
  // Loaded only on demand, independently of the live caption queue.
  let speakerReview
  async function refine(query, options, config, fast = '') {
    if (query.speakerReview) {
      if (!options.speakerReview || !options.precision || config.interactive || options.caption) return null
      speakerReview ??= createPrecisionService(launchSpeakerReview, 180000)
      return speakerReview.read({ pcm: query.pcm }, config)
    }
    const accelerate = options.precision && process.env.SOULSTACK_MANDARIN_CPU !== '1'
    const mandarin = options.fireRed && query.language === 'Chinese' &&
      ['zh-en', 'zh'].includes(options.language) && (!query.preview || accelerate)
    // Optional saved-audio context is a Mandarin-only pass. A missing
    // accelerator leaves the complete primary transcript untouched.
    if (query.passage)
      return mandarin && accelerate ? fireRed.read(query.pcm, { ...config, accelerate, passage: true }) : null
    const contextual = async () => options.precision ? precision.read(query, config) : null
    const chinese = () => fireRed.read(query.pcm, {
      ...config,
      accelerate,
      stream: query.stream,
      preview: !!query.preview,
      check: options.review,
    })
    if (!mandarin || query.spelling) return contextual().catch(() => null)
    if (accelerate && options.caption && !query.context) {
      const direct = fast.replace(/[\p{P}\s]/gu, '')
      if (query.preview || canUseMandarinAlone(direct, fast)) {
        const extra = await chinese()
        const text = extra?.fireRedText
        if (text && (query.preview
          ? canPreviewMandarin(text, fast)
          : canUseMandarinAlone(text, fast))) return { ...extra, fireRedOnly: true }
        const result = await contextual().catch(() => null)
        return extra ? { ...result, ...extra } : result
      }
    }
    const [result, extra] = await Promise.all([contextual().catch(() => null), chinese()])
    return extra ? { ...result, ...extra } : result
  }
  // Release the CPU worker as soon as it has checked speech and prepared
  // the independent readings. The shared MLX model can then finish this
  // phrase while the next phrase is already showing a fast preview.
  async function caption(input, config) {
    check(captions.size < 8, '本机字幕处理队列已满。', 429)
    const controller = new AbortController()
    const signal = config?.signal
      ? AbortSignal.any([controller.signal, config.signal])
      : controller.signal
    captions.add(controller)
    try {
      const result = await cpu.submit({ ...input, parallelReview: true }, { signal })
      if (!result.fast) return result
      const { fast } = result
      const reviewText = result.parallelReview
        ? cpu.submit({ pcm: input.pcm, readMandarin: true }, { signal }).then((r) => r.text, () => '')
        : result.proof
      const read = (query) => refine(
        input.captionStream
          ? { ...query, stream: input.captionStream, preview: input.preview }
          : query,
        input,
        { interactive: true, signal },
        fast.text,
      )
      const pass = recognitionPass(input, read, false, () => reviewText)
      const initial = await pass.choose(input.pcm, fast.text, fast)
      const proof = await reviewText
      if (signal.aborted) throw failure('已停止识别。')
      const { text, review } = input.review && /\p{Script=Han}/u.test(initial) && !/[\u3040-\u30ff\uac00-\ud7af]/u.test(initial)
        ? confirmMeetingText(pass, initial, fast.text, proof, input.terms)
        : { text: initial }
      return {
        text, onDevice: true, recognition: pass.summary(),
        ...(fast.leadingMs && { leadingMs: fast.leadingMs }),
        ...(review && { reviewReason: review.reason, alternativeText: review.alternativeText }),
        ...(fast.proof && !review && { reviewReason: '背景声待核对' }),
      }
    } finally {
      captions.delete(controller)
    }
  }
  function run(input, config) {
    if (input.caption && input.pcm?.length <= meetingGate.maximum * 16) return caption(input, config)
    return cpu.submit(input, config)
  }
  function close() {
    for (const controller of captions) controller.abort()
    cpu.close()
    if (!sharedPrecision) precision.close()
    if (!sharedFireRed) fireRed.close()
    speakerReview?.close()
  }
  return { run, close }
}

export async function transcribeLocal(worker, upload, { signal, language, partial = false, caption = false, stream } = {}) {
  const { buffer } = upload
  const { tooShort, data } = validateWav(buffer, true)
  if (tooShort) return { text: '', onDevice: true }
  const info = await speechStatus({ interactive: true })
  check(info.ready, '本机语音模型未就绪，请在语音设置中安装。', 503)
  const pcm = new Int16Array(Uint8Array.from(data).buffer)
  const captionStream = caption && typeof stream === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(stream) && pcm.length <= meetingGate.maximum * 16 ? stream : null
  const preview = partial && !!captionStream && pcm.length >= 1.6 * 16000
  return worker.run(
    {
      pcm,
      caption,
      events: caption && info.events,
      fireRed: caption && (!partial || (preview && info.precision)) && info.fireRed,
      review: !partial && info.review,
      precision: (!partial || preview) && info.precision,
      ...(captionStream && { captionStream, preview }),
      ...(preview && info.review && { checkBackground: true }),
      terms: upload.terms,
      language: Object.hasOwn(audioLanguages, language) ? language : upload.language,
    },
    { signal },
  )
}
