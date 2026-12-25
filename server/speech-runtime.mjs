import { fork } from 'node:child_process'
import { check } from './db.mjs'
import { validateWav } from './voice.mjs'
import { speechDir, speechStatus } from './speech-models.mjs'
import { audioLanguages } from '../shared/speech.mjs'
import { createPrecisionService } from './speech-precision.mjs'

const failure = (message) => Object.assign(new Error(message), { status: 503 })

// One bounded interactive queue independent of long-running meeting jobs.
// Native model failures cannot take down the HTTP service. No audio on disk.
export function createSpeechWorker(sharedPrecision) {
  const precision = sharedPrecision || createPrecisionService()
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
            const allowed = active.input.precision === true || active.input.options?.precision === true
            const reply = (reading) => {
              if (child === worker && current === active && worker.connected) worker.send({ reading })
            }
            if (!allowed) return reply(null)
            active.inference ??= new AbortController()
            precision.read(message.refine, {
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
  function run(input, { signal, progress } = {}) {
    check(!closed, '语音服务正在退出。', 503)
    check(queue.length < 8, '本机处理队列已满，请稍后再试。', 429)
    return new Promise((resolve, reject) => {
      queue.push({ input, resolve, reject, signal, progress })
      next()
    })
  }
  function close() {
    closed = true
    end()
    const error = failure('语音服务正在退出。')
    finish(error)
    for (const job of queue.splice(0)) job.reject(error)
    if (!sharedPrecision) precision.close()
  }
  return { run, close }
}

export async function transcribeLocal(worker, upload, { signal, language, partial = false } = {}) {
  const { buffer } = upload
  const { tooShort, data } = validateWav(buffer, true)
  if (tooShort) return { text: '', onDevice: true }
  const info = await speechStatus()
  check(info.ready, '本机语音模型未就绪，请在语音设置中安装。', 503)
  const pcm = new Int16Array(Uint8Array.from(data).buffer)
  return worker.run(
    {
      pcm,
      review: !partial && info.review,
      precision: !partial && info.precision,
      terms: upload.terms,
      language: Object.hasOwn(audioLanguages, language) ? language : upload.language,
    },
    { signal },
  )
}
