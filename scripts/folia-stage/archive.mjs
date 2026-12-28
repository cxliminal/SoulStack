// The release and its corresponding source travel together. Normal SoulStack
// builds only unpack local files and never need a second dependency install.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { unzipSync } from 'fflate'

export const release = new URL('release.zip', import.meta.url)
export const stageInputs = [
  'stage.tsx',
  'analysis.ts',
  'beat-clock.ts',
  'beat-settings.ts',
  'analysis-gpu.ts',
  'assets.ts',
  'native-panel.tsx',
  'typography.ts',
  'type-controls.tsx',
  'tunings.ts',
  'strokes.ts',
  'stroke-worker.ts',
  'stage-worker.ts',
  'timing.ts',
  'lyric-clock.ts',
  'icons.ts',
  'pixi.ts',
  'frame-clock.mjs',
  'stage.css',
  'index.html',
  'adapters.mjs',
  'vite.config.mjs',
  'package.json',
  'package-lock.json',
  'LICENSE',
  'README.md',
]

export async function checkStageSource(bytes) {
  const sources = unzipSync(bytes, {
    filter: ({ name }) => stageInputs.includes(name) || name === 'upstream.json' || name.startsWith('src/'),
  })
  const upstream = JSON.parse(Buffer.from(sources['upstream.json']).toString('utf8'))
  const hash = createHash('sha256')
  const files = Object.keys(sources)
    .filter((name) => name.startsWith('src/'))
    .sort()
  if (
    upstream.commit !== '770fe5c925249bd1ae43b91cf067cfd819c777ed' ||
    files.length !== Object.keys(upstream.files).length
  )
    throw new Error('Folia 上游版本或清单不符')
  for (const path of files) {
    const contents = sources[path]
    const blob = createHash('sha1')
      .update('blob ' + contents.length + '\0')
      .update(contents)
      .digest('hex')
    if (blob !== upstream.files[path]) throw new Error('Folia 上游源码校验失败 ' + path)
    hash.update(path + '\0').update(contents)
  }
  // Pin the ordered tree independently of the manifest inside the archive.
  if (hash.digest('hex') !== '066d696bee43136bcd853fb3f86005b622794b74a1579672289a8340df55b50b')
    throw new Error('Folia 0.8.6 原始文件已被更改')
  for (const file of stageInputs) {
    if (!sources[file] || !(await readFile(new URL(file, import.meta.url))).equals(sources[file]))
      throw new Error('Folia 舞台源码与发布包不一致，请运行 npm run build:folia 后重新构建。' + file)
  }
}

export async function extract(destination, archive) {
  const files = unzipSync(archive ?? (await readFile(release)))
  const directories = new Set()
  for (const name of Object.keys(files)) {
    if (name.split('/').some((part) => !/^[\w-][\w.-]*$/.test(part)))
      throw new Error('Invalid Folia file path ' + name)
    const dir = dirname(join(destination, name))
    if (!directories.has(dir)) {
      await mkdir(dir, { recursive: true })
      directories.add(dir)
    }
    await writeFile(join(destination, name), files[name])
  }
  return files
}

export async function installStage(dir) {
  const files = await extract(join(dir, 'folia-stage'))
  for (const asset of [
    'index.html',
    'analysis.js',
    'source.zip',
    'LICENSE.txt',
    'dependencies.txt',
    'glyphs.svg',
    'nebbia-strokes.json',
  ]) {
    if (!files[asset]?.length) throw new Error('Incomplete Folia release, missing ' + asset)
  }
  return Object.keys(files)
}
