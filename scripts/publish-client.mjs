import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'

const asset = /^(?:folia-stage\/)?assets\/[\w.-]+-[\w-]{8}\.(?:js|css|woff2|png|fpx)$/
const history = '.vite/asset-history.json'
const compress = promisify(gzip)
const decompress = promisify(gunzip)

function files(dir, directories = []) {
  const names = []
  function visit(prefix) {
    for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
      const name = prefix + entry.name
      if (entry.isFile()) names.push(name)
      else if (entry.isDirectory()) {
        directories.push(name)
        visit(name + '/')
      }
    }
  }
  visit('')
  return names
}

// Keep large files from stalling unrelated work. Drain outstanding writes
// before Vite removes the staging directory, including on a failed build.
async function processFiles(names, handle) {
  let next = 0
  async function worker() {
    try {
      while (next < names.length) await handle(names[next++])
    } catch (error) {
      next = names.length
      throw error
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(8, names.length) }, worker))
  const error = results.find((result) => result.status === 'rejected')
  if (error) throw error.reason
}

export async function compressFiles(stage, names, destination) {
  // Only consider regular files under actual directories. A bundle name
  // alone cannot prove that the cached encoding is complete or current.
  const existing = new Set(
    destination && lstatSync(destination, { throwIfNoEntry: false })?.isDirectory() ? files(destination) : [],
  )
  const reused = []
  await processFiles(names, async (file) => {
    const source = await readFile(join(stage, file))
    if (source.length < 1024) return
    const name = file + '.gz'
    if (existing.has(name)) {
      const encoded = await readFile(join(destination, name))
      const original = await decompress(encoded, { maxOutputLength: source.length }).catch(() => null)
      if (original?.equals(source)) {
        reused.push(name)
        return
      }
    }
    // Compress the large stroke data alongside the small scripts.
    const level = file.endsWith('.json') ? 6 : 9
    await writeFile(join(stage, name), await compress(source, { level }))
  })
  return reused
}

// The local server may be serving dist while a window still holds an older entry.
// Replace modified files by rename, with the HTML and worker last. Keep the
// validators of identical files and never follow an existing destination link.
async function publishFile(stage, dir, file) {
  const source = join(stage, file)
  const target = join(dir, file)
  const old = lstatSync(target, { throwIfNoEntry: false })
  if (old?.isFile()) {
    const content = await readFile(source)
    if (old.size === content.length && content.equals(await readFile(target))) return
  }
  renameSync(source, target)
}

export async function publishClient(stage, dir, reused = []) {
  const directories = []
  const staged = files(stage, directories)
  const current = [...staged, ...reused].sort()
  // Both directories share a parent. On the first build the entire tree can
  // become visible in one operation, including the manifest and offline worker.
  if (!existsSync(dir)) {
    if (reused.length) throw new Error('构建期间原有资源目录被移除。')
    writeFileSync(join(stage, history), JSON.stringify([current]))
    // mkdtemp creates a private directory. Match the normal output mode
    // without widening permissions in an isolated build using umask 077.
    chmodSync(stage, 0o777 & ~process.umask())
    renameSync(stage, dir)
    return
  }
  const output = new Set(current)
  if (!lstatSync(dir).isDirectory()) throw new Error('构建目录无效 ' + dir)
  for (const name of directories) {
    const target = join(dir, name)
    if (!existsSync(target)) mkdirSync(target)
    else if (!lstatSync(target).isDirectory()) throw new Error('构建目录无效 ' + target)
  }
  const previous = files(dir)
  const available = new Set(previous)
  if (reused.some((file) => !available.has(file))) throw new Error('构建期间原有压缩资源被移除。')
  const versions = lstatSync(join(dir, history), { throwIfNoEntry: false })?.isFile()
    ? JSON.parse(readFileSync(join(dir, history), 'utf8'))
    : [previous.filter((file) => asset.test(file))]
  // Track all files we published so removed public files can be retired safely.
  // Older generations need only their immutable URLs. Identical rebuilds do
  // not evict the chunks still in use by another window.
  const managed = new Set(versions.flat())
  const older = versions
    .map((build) => build.filter((file) => asset.test(file)))
    .filter((build) => build.some((file) => !output.has(file)))
    .slice(0, 2)
  const builds = [current, ...older]
  writeFileSync(join(stage, history), JSON.stringify(builds))
  output.add(history)
  const keep = new Set(older.flat())
  const entries = ['folia-stage/index.html', 'index.html', 'sw.js', history]
  await processFiles(
    staged.filter((file) => !entries.includes(file)),
    (file) => publishFile(stage, dir, file),
  )
  for (const file of entries) {
    if (output.has(file)) await publishFile(stage, dir, file)
  }
  for (const file of previous) {
    const original = file.replace(/\.gz$/, '')
    if (output.has(file) || keep.has(original)) continue
    if (managed.has(file) || managed.has(original)) unlinkSync(join(dir, file))
  }
}
