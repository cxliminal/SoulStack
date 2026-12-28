import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { compressFiles, publishClient } from './publish-client.mjs'
import { installStage } from './folia-stage/archive.mjs'

const run = promisify(execFile)

async function copyPublic(publicDir, dir) {
  // libuv's COPYFILE_FICLONE_FORCE returns ENOSYS on macOS. The system
  // copy tool can clone entire trees on APFS, including large scene media.
  // Use argument arrays so filenames with spaces never pass through a shell.
  const worker = join(publicDir, 'sw.js')
  if (process.platform === 'darwin') {
    const files = (await readdir(publicDir))
      .map((file) => join(publicDir, file))
      .filter((file) => file !== worker)
    if (!files.length) return
    try {
      await run('/bin/cp', ['-cR', ...files, dir])
      return
    } catch {
      // Older systems or external volumes may not support native cloning.
    }
  }
  await cp(publicDir, dir, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (from) => from !== worker,
  })
}

// Every unversioned file cached by the worker contributes to its identity.
// Hashed chunks already change their URLs when their contents change.
export const shellFiles = [
  '/index.html',
  '/compat.js',
  '/mark.svg',
  '/manifest.webmanifest',
  '/icons/soulstack-180.png',
  '/icons/soulstack-192.png',
  '/icons/soulstack-512.png',
  '/tide.jpg',
]

export async function workerConfig(dir, worker, assets) {
  const hash = createHash('sha256').update(worker).update(JSON.stringify(assets))
  const sources = await Promise.all(shellFiles.map((file) => readFile(join(dir, file))))
  sources.forEach((source, i) => hash.update(shellFiles[i]).update(String(source.length)).update(source))
  return { revision: hash.digest('hex').slice(0, 16), shell: shellFiles, assets }
}

// Follow only static imports. A route's transfer cost includes the shell,
// shared vendor chunks and every stylesheet required by the route.
export function routeFiles(manifest, ...routes) {
  const seen = new Set()
  const files = new Set()
  function add(key) {
    if (seen.has(key)) return
    seen.add(key)
    const entry = manifest[key]
    if (!entry) throw new Error('缺少构建入口 ' + key)
    files.add(entry.file)
    for (const file of entry.css || []) files.add(file)
    for (const file of entry.assets || []) {
      if (file.endsWith('.woff2')) files.add(file)
    }
    for (const dependency of entry.imports || []) add(dependency)
  }
  add('index.html')
  for (const route of routes) add(route)
  return [...files].sort()
}

// Public media and the self-contained stage do not depend on the JS graph.
// Build them in the fresh staging directory while Vite bundles the application.
async function prepareMedia(publicDir, dir, previous) {
  const worker = await readFile(join(publicDir, 'sw.js'), 'utf8')
  await copyPublic(publicDir, dir)
  const stageFiles = await installStage(dir)
  const files = [
    'folia-stage/nebbia-strokes.json',
    'folia-stage/analysis.js',
    ...stageFiles
      .filter((file) => /^assets\/.*\.(?:js|css|fpx)$/.test(file))
      .map((file) => 'folia-stage/' + file),
  ]
  return { worker, reused: await compressFiles(dir, files, previous) }
}

export function clientAssets() {
  let publicDir, stage, destination, media, overlap
  // A build may fail before writeBundle. Observe the job immediately and
  // drain it on close, while preserving the error for a successful compile.
  function prepare(dir) {
    return Promise.allSettled([prepareMedia(publicDir, dir, stage && destination)])
  }
  return {
    name: 'soulstack-client-assets',
    apply: 'build',
    async config({ root = '.', build = {} }) {
      media = stage = undefined
      overlap = false
      // Private desktop/test builds already have a fresh, isolated output directory.
      destination = resolve(root, 'dist')
      if (resolve(root, build.outDir || 'dist') !== destination || build.emptyOutDir || build.write === false)
        return
      stage = await mkdtemp(resolve(root, '.soulstack-build-'))
      // Only a private, single-use directory is safe to populate ahead of
      // writeBundle. Vite must not empty it between these two phases.
      overlap = !build.watch && build.copyPublicDir === false
      return { build: { outDir: stage, ...(overlap && { emptyOutDir: false }) } }
    },
    configResolved(config) {
      publicDir = config.publicDir
    },
    buildStart() {
      if (!overlap) return
      media = prepare(stage)
    },
    async closeBundle() {
      // Never remove files while a pending copy or compression still owns them.
      if (media) await media
      if (stage) await rm(stage, { recursive: true, force: true })
    },
    async writeBundle({ dir }, bundle) {
      const manifest = JSON.parse(await readFile(join(dir, '.vite/manifest.json'), 'utf8'))
      const assets = routeFiles(manifest, 'client/today.jsx', 'client/agent-modes.jsx').map(
        (file) => '/' + file,
      )
      const files = Object.keys(bundle).filter((file) => /^assets\/.*\.(?:js|css)$/.test(file))
      const encoded = await compressFiles(dir, files, stage && destination)
      const [prepared] = await (media || prepare(dir))
      if (prepared.status === 'rejected') throw prepared.reason
      const { worker, reused } = prepared.value
      const config =
        'self.SOULSTACK_BUILD = ' + JSON.stringify(await workerConfig(dir, worker, assets)) + '\n'
      await writeFile(join(dir, 'sw.js'), config + worker)
      if (stage) await publishClient(stage, destination, [...encoded, ...reused])
    },
  }
}
