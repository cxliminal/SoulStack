import assert from 'node:assert/strict'
import { Dir } from 'node:fs'
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { listNoteDirectoryPaths, readNoteCopySource } from '../server/note-copy-source.mjs'

async function setup(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ss-note-directory-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  async function mount(label) {
    const path = join(base, label)
    await mkdir(path)
    return { label, path }
  }
  async function put(dir, relative, text = '正文') {
    const file = join(dir.path, relative)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
    return file
  }
  return { a: await mount('XiLin'), b: await mount('其他'), put }
}

test('按挂载名和相对路径逐层匹配，返回原始拼写、递归结果和稳定的自然顺序', async (t) => {
  const { a, b, put } = await setup(t)
  const folder = '学习/AI 课程'
  const paths = ['第02篇.md', '第2篇.md', '第10篇.MARKDOWN', '第11篇/练习.TXT'].map(
    (name) => folder + '/' + name,
  )
  for (const path of paths.toReversed()) await put(a, path)
  await put(a, '学习/其他课程.md')
  await put(a, '学习笔记/AI 课程/第一篇.md')
  await put(b, paths[0], '其他挂载')
  const query = { mount: 'xilin', folder: '学习/ai 课程' }
  const result = await listNoteDirectoryPaths([b, a], query)
  assert.deepEqual(result, { dir: a, folder, paths, skipped: 0 })
  assert.equal((await readNoteCopySource([result.dir], paths[0])).markdown, '正文')
  await assert.rejects(listNoteDirectoryPaths([a, b], { folder }), { status: 409, message: /同名/ })
  await assert.rejects(listNoteDirectoryPaths([a, { ...b, label: 'xilin' }], query), { status: 409 })
  await assert.rejects(listNoteDirectoryPaths([b], query), { status: 404, message: /挂载/ })
  await assert.rejects(listNoteDirectoryPaths([a], { folder: 'AI 课程' }), { status: 404 })
  await assert.rejects(listNoteDirectoryPaths([], query), /挂载/)
})

test('只枚举名称，排除无效路径、链接和不支持的文件，不读取正文或进入被排除的子树', async (t) => {
  const { a, b, put } = await setup(t)
  const folder = '学习'
  const safe = '学习/待校验.md'
  await put(a, safe, Buffer.from([0xff]))
  for (const name of [
    '图片.png',
    '附件.zip',
    '.隐藏.md',
    '.obsidian/配置.md',
    '.obsidian/模板.md',
    'NODE_MODULES/README.md',
    'dist/资料.md',
    'api_key=abcdefghijklmnop.md',
    'api_key=abcdefghijklmnop/资料.md',
    'credentials/资料.md',
  ])
    await put(a, folder + '/' + name)
  const target = await put(b, '外部.md')
  await symlink(target, join(a.path, folder, '链接.md'))
  await symlink(b.path, join(a.path, folder, '链接目录'))
  await link(target, join(a.path, folder, '硬链接.md'))
  assert.deepEqual(await listNoteDirectoryPaths([a], { folder }), {
    dir: a,
    folder,
    paths: [safe],
    skipped: 12,
  })
  await assert.rejects(readNoteCopySource([a], safe), /无法安全读取/)
})

test('仅明确指定挂载名且无同名子目录时允许整个挂载，找不到子目录时不能扩大范围', async (t) => {
  const { a, b, put } = await setup(t)
  await put(a, '原稿.md')
  await put(b, '外部.md')
  const query = { mount: null, folder: 'XiLin' }
  assert.deepEqual(await listNoteDirectoryPaths([a, b], query), {
    dir: a,
    folder: '',
    paths: ['原稿.md'],
    skipped: 0,
  })
  await assert.rejects(listNoteDirectoryPaths([a], { mount: 'XiLin', folder: 'XiLin' }), { status: 404 })
  await assert.rejects(listNoteDirectoryPaths([a, { ...b, label: 'XiLin' }], query), { status: 409 })
  await mkdir(join(a.path, 'XiLin'))
  assert.deepEqual(await listNoteDirectoryPaths([a, b], query), {
    dir: a,
    folder: 'XiLin',
    paths: [],
    skipped: 0,
  })
})

test('拒绝无效参数、符号链接和被替换的挂载，错误不泄露绝对路径或敏感名称', async (t) => {
  const { a, b, put } = await setup(t)
  await put(b, '学习/外部.md')
  await symlink(b.path, join(a.path, 'XiLin'))
  const safeError = (error) => {
    assert.ok(error.status >= 400 && error.status < 500)
    assert.match(error.message, /目录|文件夹/)
    assert.doesNotMatch(error.message, /ss-note-directory|外部|abcdefghijklmnop/)
    return true
  }
  for (const folder of [
    null,
    '',
    ' ',
    '.',
    '..',
    '~',
    '~/学习',
    '/学习',
    'C:/学习',
    'a\\学习',
    '学习//其他',
    '学习/..',
    '学习/./其他',
    '学习/\0',
    '.ssh',
    'build',
    'dist/学习',
    'api_key=abcdefghijklmnop',
    'XiLin',
    'XiLin/学习',
  ])
    await assert.rejects(listNoteDirectoryPaths([a], { folder }), safeError)
  for (const mount of ['', '.', '../XiLin', 'XiLin/学习', b.path, 42])
    await assert.rejects(listNoteDirectoryPaths([a], { mount, folder: '学习' }), safeError)
  const changed = { ...b, path: join(a.path, 'XiLin') }
  await assert.rejects(listNoteDirectoryPaths([changed], { folder: '学习' }), { status: 409 })
})

test('扫描时间超过 15 秒仍逐层核对完整目录并拒绝重名来源', async (t) => {
  const { a, b, put } = await setup(t)
  await put(a, '学习/教程.md')
  await put(b, '学习/教程.md')
  let now = 0
  t.mock.method(Date, 'now', () => (now += 16_000))
  const query = { folder: '学习' }
  assert.deepEqual((await listNoteDirectoryPaths([a], query)).paths, ['学习/教程.md'])
  await assert.rejects(listNoteDirectoryPaths([a, b], query), { status: 409, message: /同名/ })
})

test('逐条遍历超过五万个目录项，末尾的笔记仍然可见', async (t) => {
  const { a, put } = await setup(t)
  await put(a, '学习/教程.md')
  const entries = Dir.prototype[Symbol.asyncIterator]
  t.mock.method(Dir.prototype, Symbol.asyncIterator, async function* () {
    // Simulate a large directory without creating thousands of temporary files.
    for await (const entry of entries.call(this)) {
      if (entry.name === '教程.md') {
        for (let i = 0; i < 50_001; i++)
          yield { name: i + '.png', isDirectory: () => false, isFile: () => true }
      }
      yield entry
    }
  })
  const result = await listNoteDirectoryPaths([a], { folder: '学习' })
  assert.deepEqual(result.paths, ['学习/教程.md'])
  assert.equal(result.skipped, 50_001)
})

test('目录中途失联时整次扫描失败，不返回残缺清单或本机路径', async (t) => {
  const { a, put } = await setup(t)
  const file = await put(a, '学习/教程.md')
  const entries = Dir.prototype[Symbol.asyncIterator]
  t.mock.method(Dir.prototype, Symbol.asyncIterator, async function* () {
    for await (const entry of entries.call(this)) {
      yield entry
      if (entry.name === '教程.md') throw new Error(file)
    }
  })
  await assert.rejects(listNoteDirectoryPaths([a], { folder: '学习' }), {
    status: 409,
    message: '无法完整核对来源目录，请检查目录位置和读取权限。',
  })
})
