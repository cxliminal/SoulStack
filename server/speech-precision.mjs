import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { precisionDir } from './speech-precision-pack.mjs'
import { speakerWeights } from './speech-speakers.mjs'
import { fireRedFolder } from './meeting-mandarin.mjs'
import { speechDir } from './speech-models.mjs'

function launch(script = './speech-precision.py', ...args) {
  const root = precisionDir(speechDir())
  return spawn(
    join(root, 'python/bin/python3.13'),
    ['-I', '-B', '-S', fileURLToPath(new URL(script, import.meta.url)), root, ...args],
    {
      env: { LANG:'en_US.UTF-8', PATH:'/usr/bin:/bin', HF_HUB_OFFLINE:'1', HF_HUB_DISABLE_TELEMETRY:'1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  )
}

export function launchMandarin() {
  return launch('./speech-mandarin.py', join(speechDir(), fireRedFolder))
}

export function launchSpeakerReview() {
  return launch('./speech-speakers.py', speakerWeights(speechDir()))
}

// The two CPU workers share one instance per GPU model. Calls can take the next slot
// between meeting phrases. All failure paths return null to the fast model.
export function createPrecisionService(start = launch, timeoutMs = 90000) {
  let child, idle, current, retryAt = 0, closed = false
  const queue = []
  function stop() {
    clearTimeout(idle)
    const old = child
    child = null
    old?.kill()
  }
  function finish(result) {
    if (!current) return
    const job = current
    current = null
    clearTimeout(job.timeout)
    job.signal?.removeEventListener('abort', job.cancel)
    job.resolve(result)
    next()
  }
  function fail() {
    retryAt = Date.now() + 30000
    stop()
    finish(null)
  }
  function next() {
    if (current || closed) return
    clearTimeout(idle)
    if (!queue.length) {
      if (child) idle = setTimeout(stop, 90000).unref()
      return
    }
    const job = current = queue.shift()
    if (job.signal?.aborted || Date.now() < retryAt) return finish(null)
    try {
      if (!child) {
        const process = child = start()
        const gone = () => { if (child === process) fail() }
        process.once('error', gone)
        process.once('exit', gone)
        process.stdin.on('error', gone)
        process.stdout.on('error', gone)
        const output = createInterface({input:process.stdout})
        output.on('line', line => {
          if (child !== process || !current) return
          try {
            const result = JSON.parse(line)
            if (result?.ready === true || typeof result?.text === 'string') finish(result)
            else fail()
          } catch {
            fail()
          }
        })
      }
      job.cancel = () => {
        if (current !== job) return
        stop()
        finish(null)
      }
      job.signal?.addEventListener('abort', job.cancel, {once:true})
      // MLX may compile Metal kernels on its first request. Give that cold
      // start enough room on slower Apple Silicon before falling back.
      job.timeout = setTimeout(fail, timeoutMs)
      child.stdin.write(JSON.stringify(job.payload) + '\n')
    } catch {
      fail()
    }
  }
  function read(request, { interactive = false, signal } = {}) {
    if (closed || signal?.aborted || Date.now() < retryAt || queue.length >= 4) return Promise.resolve(null)
    // A speculative caption should never queue behind a long recording.
    // Its fast reading is already available on the CPU.
    if (request.preview && (current || queue.length)) return Promise.resolve(null)
    const payload = request.warm ? {warm:true} : {
      pcm:Buffer.from(request.pcm.buffer, request.pcm.byteOffset, request.pcm.byteLength).toString('base64'),
      language:request.language,
      ...(request.check && { check: true }),
      context:request.context,
      ...(request.stream && {stream: request.stream, preview: !!request.preview}),
    }
    return new Promise(resolve=>{
      const job = {payload, signal, resolve}
      if (interactive) queue.unshift(job)
      else queue.push(job)
      next()
    })
  }
  function close() {
    closed = true
    stop()
    finish(null)
    for (const job of queue.splice(0)) job.resolve(null)
  }
  return { read, close }
}
