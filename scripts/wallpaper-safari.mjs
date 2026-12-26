// A loopback page can run the same WebGL checks inside installed Safari
// without enabling remote automation or using accounts, app data or SafariDriver.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { createServer } from 'vite'

export async function withSafari(run) {
  if (process.platform !== 'darwin') throw new Error('The installed Safari check requires macOS')
  const id = randomUUID()
  const path = '/__safari-' + id
  let next, result, origin
  const timeout = 180000
  const page = {
    async measure(payload) {
      next = payload
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Safari wallpaper check timed out')), timeout)
        result = (body) => {
          clearTimeout(timer)
          if (body.error) reject(new Error(body.error))
          else resolve(body.metrics)
        }
      })
    },
  }
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>SoulStack 壁纸自检</title>
<body style="background:#f3f5f3;color:#233d3d;text-align:center;padding-top:5vh;font-family:system-ui">
<h2>SoulStack · Safari 壁纸自检</h2>
<p id="status">正在加载本地自检页面…</p>
<script type="module">
import { collect } from '/scripts/wallpaper-metrics.js'
const status = document.getElementById('status')
const send = (data) => fetch(location.pathname, {
  method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data)
})
try {
  if (!/Version\\/([0-9.]+).* Safari\\//.test(navigator.userAgent)) throw Error('请使用 Safari 打开此页面')
  while (true) {
    const q = await (await fetch(location.pathname + '/next', { cache:'no-store' })).json()
    if (q.done) {
      status.textContent='自检完成。可关闭此页面。'
      if (history.length === 1) window.close()
      break
    }
    if (q.wait) {
      await new Promise(resolve => setTimeout(resolve, 100))
      continue
    }
    status.textContent = q.ids.length + ' 个场景，每个 ' + q.times.length + ' 帧，' + q.width + ' × ' + q.height
    const metrics = await collect(q)
    const response = await send({metrics})
    if (!response.ok) throw Error('自检数据无法保存')
  }
} catch (error) {
  status.textContent = error.message
  await send({error:error.message})
}
</script>`
  let done = false,
    finished
  const completion = new Promise((resolve) => {
    finished = resolve
  })
  const server = await createServer({
    server: { host: '127.0.0.1', port: 0, open: false, hmr: false },
    logLevel: 'error',
    plugins: [
      {
        name: 'wallpaper-safari',
        configureServer(vite) {
          vite.middlewares.use(async (req, res, nextHandler) => {
            if (req.url !== path && req.url !== path + '/next') return nextHandler()
            res.setHeader('Cache-Control', 'no-store')
            if (req.method === 'GET') {
              if (req.url === path) {
                console.log('Safari opened the one-time local probe.')
                res.setHeader('Content-Type', 'text/html; charset=UTF-8')
                res.end(html)
              } else {
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify(next ?? (done ? { done: true } : { wait: true })))
                next = null
                if (done) finished()
              }
              return
            }
            if (req.method !== 'POST' || req.url !== path || req.headers.origin !== origin || !result) {
              res.writeHead(403).end()
              return
            }
            try {
              let input = ''
              for await (const chunk of req) {
                input += chunk
                if (input.length > 1024 * 1024) throw new Error('Payload too large')
              }
              const data = JSON.parse(input)
              if (!data.error && !data.metrics) throw new Error('Invalid measurement')
              res.writeHead(200).end()
              result(data)
              result = null
            } catch {
              res.writeHead(400).end()
            }
          })
        },
      },
    ],
  })
  try {
    await server.listen()
    origin = new URL(server.resolvedUrls.local[0]).origin
    const { stdout } = await promisify(execFile)('/usr/bin/safaridriver', ['--version'])
    await promisify(execFile)('/usr/bin/open', ['-g', '-a', 'Safari', origin + path])
    await run(page, stdout.trim().replace(/^Included with Safari /, ''))
    done = true
    await Promise.race([completion, new Promise((resolve) => setTimeout(resolve, 1500))])
  } finally {
    await server.close()
  }
}
