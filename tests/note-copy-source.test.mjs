import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { listNoteCopyPaths, readNoteCopySource } from '../server/note-copy-source.mjs'
import { noteLimit } from '../server/notes.mjs'
import { readNote } from '../server/workspace-notes.mjs'

async function setup(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ss-note-source-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const setupDir = async (name) => {
    const path = join(base, name)
    await mkdir(path)
    return { path }
  }
  const put = async (dir, path, value) => {
    const file = join(dir.path, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, value)
    return file
  }
  return { a: await setupDir('a'), b: await setupDir('b'), put }
}

test('按对话挂载和精确相对路径复制原文，保留 BOM、换行、首尾空白和完整正文', async (t) => {
  const { a, b, put } = await setup(t)
  const path = '学习/AI/开发工具/Codex 开号教程.md'
  const markdown = '\ufeff---\r\ntags: [教学]\r\n---\r\n# 教程\r\n' + '中文'.repeat(12000) + '  \r\n\r\n'
  await put(a, path, markdown)
  assert.deepEqual(await readNoteCopySource([b, a], path), { path, markdown })
  await assert.rejects(readNoteCopySource([b], path), { status: 404 })
  await assert.rejects(readNoteCopySource([a], 'Codex 开号教程.md'), { status: 404 })
  const file = await put(a, '文本.TXT', '\ufeff  保留空格  ')
  assert.equal((await readNoteCopySource([a], '文本.TXT')).markdown, '\ufeff  保留空格  ')
  assert.equal((await readNote(file)).text, '  保留空格  ')
  assert.deepEqual(await listNoteCopyPaths([]), [])
  await assert.rejects(readNoteCopySource([], path), /挂载/)
})

test('同名来源在多个资料目录时拒绝猜测，单独挂载可以复制', async (t) => {
  const { a, b, put } = await setup(t)
  const path = '原稿/第一篇.markdown'
  await put(a, path, '甲')
  await put(b, path, '乙')
  assert.deepEqual(await listNoteCopyPaths([a, b]), [path, path])
  await assert.rejects(readNoteCopySource([a, b], path), { status: 409, message: /同名/ })
  assert.equal((await readNoteCopySource([b], path)).markdown, '乙')
})

test('仅枚举允许的相对路径，目录穿越、符号链接、硬链接、隐藏文件和凭据均不能导入', async (t) => {
  const { a, b, put } = await setup(t)
  const path = '原稿.md'
  const hidden = [
    '.env.md',
    '.obsidian/secret.md',
    'dist/text.md',
    '私密/api_key=abcdefghijklmnop.md',
    '表格.csv',
  ]
  for (const rel of hidden) await put(a, rel, '不应泄露')
  const target = await put(b, path, '外部不应泄露')
  await symlink(target, join(a.path, '文件.md'))
  await symlink(b.path, join(a.path, '链接'))
  await put(a, path, '允许')
  assert.deepEqual(await listNoteCopyPaths([a]), [path])
  for (const rel of [
    ...hidden,
    '../b/原稿.md',
    '链接/原稿.md',
    '文件.md',
    target,
    '/原稿.md',
    'c:/原稿.md',
    'a\\原稿.md',
    '~/原稿.md',
    '第一层/../原稿.md',
    './原稿.md',
    '原稿\x00.md',
    null,
  ]) {
    await assert.rejects(readNoteCopySource([a], rel), (e) => {
      assert.ok(e.status >= 400)
      assert.doesNotMatch(e.message, /外部|不应泄露|abcdefghijklmnop|ss-note-source/)
      return true
    })
  }
  await link(target, join(a.path, '硬链接.md'))
  await assert.rejects(readNoteCopySource([a], '硬链接.md'), /无法安全读取/)
  const replaced = { path: join(a.path, '链接') }
  await assert.rejects(readNoteCopySource([replaced], path), { status: 409 })
  await assert.rejects(listNoteCopyPaths([replaced]), { status: 409 })
})

test('文件内容须是非空 UTF-8，超出笔记上限不截断，凭据不出现在错误提示中', async (t) => {
  const { a, put } = await setup(t)
  const path = '原稿.md'
  for (const data of [Buffer.from([0xff, 0xfa]), '空\0数据', '   \n']) {
    await put(a, path, data)
    await assert.rejects(readNoteCopySource([a], path), /无法安全读取/)
  }
  await put(a, path, 'x'.repeat(noteLimit + 1))
  await assert.rejects(readNoteCopySource([a], path), /超过/)
  await put(a, path, 'api_key=abcdefghijklmnop')
  await assert.rejects(readNoteCopySource([a], path), (e) => {
    assert.match(e.message, /凭据/)
    assert.doesNotMatch(e.message, /abcdefghijklmnop/)
    return true
  })
})
