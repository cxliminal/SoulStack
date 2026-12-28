import express from 'express'
import { extname, resolve } from 'node:path'

const hashedAsset = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css|woff2)$/
const stageAsset = /^\/folia-stage\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css|woff2|png|fpx)$/
const stageDocument = /^\/api\/music\/stage\/(index\.html|source\.zip|LICENSE\.txt)$/
const strokes = '/folia-stage/nebbia-strokes.json'
const immutable = 'public, max-age=31536000, immutable'
const contentTypes = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.fpx', 'application/octet-stream'],
])

// The renderer lives in an opaque, script-only iframe. Only its public build
// artifacts may be loaded across that boundary. Never grant CORS to the API.
function stagePolicy(req) {
  // WebKit treats fetch() in this sandbox as opaque even for 'self'. Use
  // an explicit scheme and two resource paths for the font and strokes.
  // Do not accept wildcards, extra directives or forwarded host headers.
  const host = req.headers.host || ''
  const origin = /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host)
    ? (req.socket.encrypted ? 'https://' : 'http://') + host
    : null
  const resources = origin ? origin + '/folia-stage/assets/ ' + origin + strokes : "'self'"
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "worker-src 'self' blob:",
    'connect-src ' + resources + ' blob: data:',
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    'sandbox allow-scripts',
  ].join('; ')
}

// The application middleware defaults to no-store. Only content-addressed,
// public Vite scripts, styles and fonts are safe to reuse without consulting the server.
export function clientAssets(root) {
  const stagePage = resolve(root, 'folia-stage/index.html')
  const serve = express.static(root, {
    setHeaders(res, path) {
      if (path === stagePage) res.setHeader('Content-Security-Policy', stagePolicy(res.req))
      if (res.req.path === strokes) res.setHeader('Access-Control-Allow-Origin', '*')
      if (stageAsset.test(res.req.path)) {
        // Tune's pixel font shares its extension with an unrelated image format.
        if (res.req.path.endsWith('.fpx')) res.setHeader('Content-Type', contentTypes.get('.fpx'))
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Cache-Control', immutable)
      }
      if (hashedAsset.test(res.req.path)) res.setHeader('Cache-Control', immutable)
    },
  })
  return (req, res, next) => {
    // The Mac app's document viewer permits local API previews and downloads.
    // Keep these three documents under the normal API access checks. The
    // script-only frame still loads module assets from /folia-stage/.
    const preview = stageDocument.exec(req.path)
    if (preview && !req.soulstackMobile && ['GET', 'HEAD'].includes(req.method)) {
      if (preview[1] === 'index.html') res.setHeader('Content-Security-Policy', stagePolicy(req))
      return res.sendFile('folia-stage/' + preview[1], { root })
    }
    const stage = stageAsset.test(req.path)
    const strokeData = req.path === strokes
    // The analysis worker runs on the host, never in the script-only sandbox.
    const analysis = req.path === '/folia-stage/analysis.js'
    if (
      !['GET', 'HEAD'].includes(req.method) ||
      (!stage && !strokeData && !analysis && !hashedAsset.test(req.path))
    )
      return serve(req, res, next)
    const type = contentTypes.get(extname(req.path))
    if (!type) return serve(req, res, next)
    res.vary('Accept-Encoding')
    if (
      req.get('Range') ||
      !req.get('Accept-Encoding') ||
      req.acceptsEncodings('gzip', 'identity') !== 'gzip'
    )
      return serve(req, res, next)
    res.sendFile(
      req.path.slice(1) + '.gz',
      {
        root,
        headers: {
          'Content-Type': type,
          'Content-Encoding': 'gzip',
          'Cache-Control': strokeData || analysis ? 'no-store' : immutable,
          ...((stage || strokeData) && { 'Access-Control-Allow-Origin': '*' }),
        },
      },
      (error) => {
        if (!error) return
        // A closed tab can reset the socket before the response emits 'close'.
        const disconnected = req.aborted || res.destroyed || req.socket.destroyed
        if (disconnected && ['ECONNABORTED', 'ECONNRESET', 'EPIPE'].includes(error.code)) return
        // Small files and older assets may have no precompressed variant.
        if (!res.headersSent && error.status === 404) return serve(req, res, next)
        next(error)
      },
    )
  }
}
