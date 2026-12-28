// Run after vite build. Count the complete JS + CSS graph, including the app
// shell. Optional dialogs, user-selected views and media are separate loads.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import { routeFiles, workerConfig } from './client-assets.mjs'
import { checkStageSource, release } from './folia-stage/archive.mjs'

const dir = process.argv[2] || 'dist'
const manifest = JSON.parse(readFileSync(join(dir, '.vite/manifest.json')))
const read = (file) => readFileSync(join(dir, file))
const checked = new Map()

function size(file) {
  if (!checked.has(file)) {
    const source = read(file)
    const sent = source.length >= 1024 ? read(file + '.gz') : source
    if (sent !== source) assert.ok(gunzipSync(sent).equals(source), file + ' 压缩版本不一致')
    checked.set(file, { raw: source.length, sent: sent.length })
  }
  return checked.get(file)
}

const entry = manifest['index.html']
// These animations are referenced by the shell before any optional editor
// or directory opens. A definition in a later stylesheet can start a new
// entrance animation on components that were already visible.
const shellStyles = routeFiles(manifest)
  .filter((file) => file.endsWith('.css'))
  .map((file) => read(file))
  .join('\n')
const keyframes = new Set(Array.from(shellStyles.matchAll(/@keyframes\s+([\w-]+)/g), ([, name]) => name))
for (const name of ['pane-arrive', 'menu-arrive', 'unfold-detail', 'time-pulse']) {
  assert.ok(keyframes.has(name), '基础样式缺少共用动画 ' + name)
}
assert.ok(size(entry.file).raw <= 135_000, '入口脚本超过 135 kB')
assert.ok((entry.css || []).reduce((n, file) => n + size(file).raw, 0) <= 185_000, '入口样式超过 185 kB')

// The sandboxed renderer has its own Vite output. Use the release inventory
// instead of counting old chunks retained for windows opened before a rebuild.
function checkStage(files) {
  let largest = 0
  for (const [name, bytes] of Object.entries(files)) {
    const file = 'folia-stage/' + name
    assert.ok(read(file).equals(bytes), file + ' 与发布包不一致')
    if (name !== 'nebbia-strokes.json' && !/\.(?:js|css|fpx)$/.test(name)) continue
    const { raw, sent } = size(file)
    if (name.endsWith('.js')) largest = Math.max(largest, raw)
    if (name === 'nebbia-strokes.json') assert.ok(sent < 1_800_000, '笔顺数据超过 1.8 MB')
    if (name.endsWith('.fpx')) assert.ok(sent < 250_000, '像素字体超过 250 kB')
  }
  const html = Buffer.from(files['index.html']).toString()
  const paths = new Set(
    Array.from(html.matchAll(/(?:src|href)="\/(folia-stage\/assets\/[\w.-]+\.(?:js|css))"/g), (m) => m[1]),
  )
  assert.ok(paths.size && largest, '歌词舞台缺少入口资源')
  assert.ok(paths.size <= 10, '歌词舞台入口及预加载请求超过 10 个')
  for (const file of paths) {
    assert.ok(!/\/(?:three(?:-core|\.module)|pixi)-/.test(file), file + ' 应在切换样式时才加载')
  }
  const startup = [...paths].reduce((total, file) => total + size(file).sent, 0)
  console.log(
    '歌词舞台最大脚本',
    (largest / 1000).toFixed(1),
    'kB，入口及预加载传输',
    (startup / 1000).toFixed(1),
    'kB',
  )
  assert.ok(largest <= 410_000, '歌词舞台单个脚本超过 410 kB')
  assert.ok(startup <= 300_000, '歌词舞台入口及预加载资源超过 300 kB')
}

const stageFiles = unzipSync(readFileSync(release))
await checkStageSource(stageFiles['source.zip'])
checkStage(stageFiles)

const budgets = [
  // Route, JavaScript kB, CSS kB, gzip transfer kB.
  [null, 390, 185, 175],
  ['today', 715, 345, 320],
  ['lists', 620, 255, 265],
  ['projects', 580, 255, 255],
  ['project-detail', 690, 275, 305],
  ['task-detail', 640, 265, 280],
  ['dbstudio', 1000, 270, 390],
  ['learning', 550, 225, 235],
  ['learning-plan', 610, 255, 268],
  ['history', 465, 215, 205],
  ['people', 610, 280, 270],
  ['chat', 585, 270, 265],
  ['chat-actions', 745, 270, 320, ['chat', 'chat-actions']],
  ['notes', 530, 228, 230],
  ['notes-desk', 1440, 265, 555, ['notes', 'notes-desk', 'note-reference']],
]
// Smaller chunks can increase network cost. Bound the number of scripts in
// the most frequently used graphs as well as their combined byte size.
const scriptLimits = {
  index: 5, today: 30, lists: 24, projects: 23, chat: 24, 'chat-actions': 37, notes: 12, dbstudio: 9,
  learning: 17, 'learning-plan': 29,
}
console.log('构建体积（kB）  脚本 / 样式 / gzip 传输  JS 文件数')
for (const [page, js, css, wire, routes = page ? [page] : []] of budgets) {
  const name = page || 'index'
  const graph = routeFiles(manifest, ...routes.map((route) => 'client/' + route + '.jsx'))
  const totals = [0, 0, 0]
  for (const file of graph) {
    if (!/\.(?:js|css)$/.test(file)) continue
    const { raw, sent } = size(file)
    totals[file.endsWith('.js') ? 0 : 1] += raw
    totals[2] += sent
  }
  const count = graph.filter((file) => file.endsWith('.js')).length
  console.log(name.padEnd(16), totals.map((n) => (n / 1000).toFixed(1)).join(' / '), ' ', count)
  if (scriptLimits[name]) assert.ok(count <= scriptLimits[name], name + ' 的脚本文件过多')
  for (const [i, limit] of [js, css, wire].entries()) {
    assert.ok(
      totals[i] <= limit * 1000,
      name + ' 的 ' + ['脚本', '样式', '传输'][i] + ' 超过 ' + limit + ' kB',
    )
  }
}
for (const entry of Object.values(manifest)) {
  if (entry.file.endsWith('.js')) assert.ok(size(entry.file).raw <= 500_000, entry.file + ' 过大')
  for (const file of entry.css || []) size(file)
}
const offline = JSON.parse(read('sw.js').toString().split('\n')[0].slice('self.SOULSTACK_BUILD = '.length))
assert.deepEqual(offline, await workerConfig(dir, readFileSync('public/sw.js'), offline.assets))
assert.deepEqual(
  offline.assets,
  routeFiles(manifest, 'client/today.jsx', 'client/agent-modes.jsx').map((path) => '/' + path),
)
// Additional transfer in kB on the first switch from a default list.
const viewBudgets = [
  ['lists', 'calendar', 43],
  ['lists', 'collection-board', 11],
  ['lists', 'collection-cards', 9],
  ['lists', 'collection-gantt', 8],
  ['lists', 'collection-table', 12],
  ['lists', 'task-matrix', 6],
  ['projects', 'project-calendar', 26],
]
const optionalViews = viewBudgets.map(([, name]) => 'client/' + name + '.jsx')
for (const key of [
  ...optionalViews,
  'client/editor.jsx',
  'client/dbstudio.jsx',
  'client/appearance-options.jsx',
  'client/scenes/stage.js',
  'client/scenes/pets/stage.js',
  'client/modules-page.jsx',
  'client/optics.js',
  'client/search-results.jsx',
  'client/weather-canvas.mjs',
]) {
  assert.ok(manifest[key] && !offline.assets.includes('/' + manifest[key].file), key + ' 应按需加载')
}
// A view may share helpers and styles with its siblings, but opening it must
// never download their implementations. The default lists stay independent too.
for (const key of [
  'client/lists.jsx',
  'client/projects.jsx',
  'client/project-detail.jsx',
  ...optionalViews,
]) {
  const files = new Set(routeFiles(manifest, key))
  for (const view of optionalViews) {
    if (key !== view) assert.ok(!files.has(manifest[view].file), view + ' 不应随 ' + key + ' 提前加载')
  }
}
// Native chat sits inside chat. Deduct both layers before measuring review.
const incrementalBudgets = [
  ...viewBudgets,
  ['chat', 'native-agent', 30],
  [['chat', 'native-agent'], 'native-commit', 4.5],
]
for (const [page, view, limit] of incrementalBudgets) {
  const parents = Array.isArray(page) ? page : [page]
  const loaded = new Set(routeFiles(manifest, ...parents.map((name) => 'client/' + name + '.jsx')))
  const extra = routeFiles(manifest, 'client/' + view + '.jsx').filter(
    (file) => !loaded.has(file) && /\.(?:js|css)$/.test(file),
  )
  const bytes = extra.reduce((sum, file) => sum + size(file).sent, 0)
  console.log(view.padEnd(16), '切换新增', (bytes / 1000).toFixed(1), 'kB')
  assert.ok(bytes <= limit * 1000, view + ' 的新增传输超过 ' + limit + ' kB')
}
for (const [page, feature] of [
  ['learning', 'page-shell'],
  ['learning', 'learning-editor'],
  ['learning', 'learning-plan'],
  ['learning', 'learning-review'],
  ['learning', 'learning-extras'],
  ['learning-plan', 'learning-editor'],
  ['learning-plan', 'learning-review'],
  ['learning-plan', 'learning-extras'],
  ['today', 'page-shell'],
  ['today', 'attachment-preview'],
  ['task-detail', 'attachment-preview'],
  ['calendar', 'calendar-planning'],
  ['calendar', 'page-shell'],
  ['chat', 'page-shell'],
  ['chat', 'native-agent'],
  ['native-agent', 'native-commit'],
  ['chat', 'chat-actions'],
  ['chat', 'calendar-planning'],
  ['chat-actions', 'modules-page'],
  ['notes', 'note-dialog-host'],
  ['notes', 'note-assist'],
  ['notes', 'notes-desk'],
  ['notes', 'note-reference'],
]) {
  const files = routeFiles(manifest, 'client/' + page + '.jsx')
  const entry = manifest['client/' + feature + '.jsx']
  assert.ok(entry && !files.includes(entry.file), feature + ' 不应随 ' + page + ' 提前加载')
}

// SQL highlighting ships with the editor. Formatting is a separate command,
// including only the four supported dialects and their shared helpers.
const formatter = manifest['client/sql-format.mjs']
assert.ok(formatter?.isDynamicEntry, '缺少 SQL 格式化工具的独立入口')
const studio = new Set(routeFiles(manifest, 'client/dbstudio.jsx'))
assert.ok(!studio.has(formatter.file), '数据库工作台不应提前下载 SQL 格式化工具')
const formatFiles = routeFiles(manifest, 'client/sql-format.mjs').filter(
  (file) => !studio.has(file) && /\.(?:js|css)$/.test(file),
)
assert.equal(formatFiles.length, 1, 'SQL 格式化工具应只请求一个脚本')
assert.ok(size(formatter.file).sent <= 33000, 'SQL 格式化工具传输超过 33 kB')

// Today's focus summary should not fetch the full history component.
const focusHistory = Object.values(manifest).find(
  (item) => item.name === 'focus-history' && item.file.endsWith('.js'),
)
assert.ok(
  focusHistory && routeFiles(manifest, 'client/focus.jsx').includes(focusHistory.file),
  '专注记录组件未正确构建',
)
assert.ok(!routeFiles(manifest, 'client/today.jsx').includes(focusHistory.file), '今天页不应提前下载专注记录')

// Title lookup and path resolution should not pull in Markdown and YAML.
// Vite can emit the document parser as either a shared chunk or a dynamic entry.
const parser = Object.values(manifest).find(
  (item) => item.name === 'note-document' && item.file.endsWith('.js'),
)
assert.ok(
  parser && routeFiles(manifest, 'client/notes-desk.jsx').includes(parser.file),
  '笔记编辑器缺少解析模块',
)
for (const page of ['notes', 'project-detail', 'chat', 'chat-actions', 'voice']) {
  const files = routeFiles(manifest, 'client/' + page + '.jsx')
  assert.ok(!files.includes(parser.file), '笔记解析不应随 ' + page + ' 提前加载')
}

// Project media and icons live outside the JS graph. Check their bytes too.
const assets = readdirSync('public', { recursive: true, withFileTypes: true }).filter((file) => file.isFile())
for (const file of assets) {
  const from = join(file.parentPath, file.name)
  const target = from.slice('public/'.length)
  const original = readFileSync(from)
  const output = read(target)
  const copy = target === 'sw.js' ? output.subarray(output.indexOf(10) + 1) : output
  assert.ok(copy.equals(original), from + ' 与构建产物不一致')
}
console.log('公共资源逐字节校验通过，共 ' + assets.length + ' 个文件')
