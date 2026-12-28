// Developer command. All the files needed to rebuild the independent page
// are also in the source download available to users of the player.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, copyFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import { checkStageSource, extract, release, stageInputs } from './archive.mjs'

async function collect(directory) {
  const result = {}
  const files = await readdir(directory, { withFileTypes: true, recursive: true })
  for (const file of files) {
    if (!file.isFile() || file.name.startsWith('.')) continue
    const path = join(file.parentPath, file.name)
    const name = relative(directory, path).replaceAll('\\', '/')
    const bytes = await readFile(path)
    result[name] = [bytes, { level: /\.(woff2|zip)$/.test(name) ? 0 : 6 }]
  }
  return Object.fromEntries(
    Object.keys(result)
      .sort()
      .map((key) => [key, result[key]]),
  )
}

const work = await mkdtemp(join(tmpdir(), 'folia-stage-'))
const mtime = new Date(2026, 11, 27)
const pending = new URL('release-' + process.pid + '.tmp', import.meta.url)
try {
  const { 'source.zip': source, ...strokes } = unzipSync(await readFile(release), {
    filter: ({ name }) =>
      name === 'source.zip' || name === 'nebbia-strokes.json' || name.startsWith('licenses/nebbia-strokes/'),
  })
  if (!source) throw new Error('Folia source missing')
  await extract(work, source)
  for (const file of stageInputs) {
    await copyFile(new URL(file, import.meta.url), join(work, file))
  }
  // Preserve the versioned, attributed glyph data. A release rebuild must not
  // depend on the availability of a third-party host for these immutable files.
  await mkdir(join(work, 'public/licenses/nebbia-strokes'), { recursive: true })
  for (const [name, bytes] of Object.entries(strokes)) {
    if (name === 'nebbia-strokes.json' || /^licenses\/nebbia-strokes\/[\w.-]+$/.test(name))
      await writeFile(join(work, 'public', name), bytes)
  }
  const checksum = createHash('sha256')
    .update(await readFile(join(work, 'public/nebbia-strokes.json')))
    .digest('hex')
  if (checksum !== '90c46509adeddec9d7ae6c42282e2121aefb1522e85009f1b45f01513ffebd2c')
    throw new Error('The pinned stroke data have changed')
  const sources = zipSync(await collect(work), { mtime })
  await checkStageSource(sources)
  const run = (...args) =>
    execFileSync('npm', args, {
      cwd: work,
      stdio: 'inherit',
      env: { ...process.env, FOLIA_NEBBIA_STROKES: 'off' },
    })
  run('ci', '--ignore-scripts', '--no-fund', '--no-audit')
  run('run', 'build')
  const output = await collect(join(work, 'dist'))
  if (!output['nebbia-strokes.json']) throw new Error('The pinned stroke data are unavailable')
  output['source.zip'] = [sources, { level: 0 }]
  await writeFile(pending, zipSync(output, { mtime }), { flag: 'wx' })
  await rename(pending, release)
} finally {
  await rm(pending, { force: true })
  await rm(work, { recursive: true, force: true })
}
