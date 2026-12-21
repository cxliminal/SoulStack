import assert from 'node:assert/strict'
import test from 'node:test'
import { tx } from '../server/db.mjs'
import { fixture } from './fixture.mjs'
import { getNote, libraryIndex, manageNotes } from '../server/notes.mjs'
import { searchLibrary } from '../server/note-retrieval.mjs'
import { updateWorkspace } from '../server/note-workspace.mjs'
import { findPages, paragraphDiff } from '../client/note-workbench.mjs'
const ref = ({ id, epoch, version }) => ({ id, epoch, version })
async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const epoch = (await libraryIndex(pool)).epoch
  const update = (b) => tx(pool, (db) => updateWorkspace(db, b))
  const op = (b) => tx(pool, (db) => manageNotes(db, b))
  const quick = (markdown, options = {}) =>
    update({
      op: 'quick',
      epoch,
      id: crypto.randomUUID(),
      title: '',
      folder: '',
      agentAllowed: false,
      markdown,
      ...options,
    }).then((r) => r.note)
  const get = (id) => getNote(pool, id)
  return { pool, update, op, quick, get, epoch, library: () => libraryIndex(pool) }
}
test('按第一行拟题，私密新建和重试无副本，日记与名称分离', async (t) => {
  const { quick, library, op } = await setup(t)
  await assert.rejects(quick(' \n '))
  const text = '\n# 项目周报\n\n原文'
  const a = await quick(text)
  assert.equal(a.path, '项目周报')
  assert.equal(a.agentAllowed, false)
  assert.equal((await quick(text, { id: a.id })).id, a.id)
  assert.equal((await quick(text)).path, '项目周报 (2)')
  const date = '2026-12-22'
  const { note } = await op({ op: 'daily', date })
  await op({ op: 'update', ...ref(note), path: '手记/改名' })
  assert.equal((await op({ op: 'daily', date })).note.id, note.id)
  assert.equal(findPages((await library()).pages, 'xmzb')[0].path.startsWith('项目周报'), true)
})
test('批量整理、双链和撤销以库版本为界；属性写入与并发保护', async (t) => {
  const { quick, library, update, get, pool } = await setup(t)
  const a = await quick('计划\n\n- [ ] 确认\n\n![[图片.png]]')
  const b = await quick('引用\n\n[[计划]]')
  const move = (opts) => update({ op: 'organize', ids: [a.id], ...opts })
  const { undo } = await move({ folder: '归类', tag: '话题/项目', revision: (await library()).revision })
  assert.equal((await get(a.id)).path, '归类/计划')
  const filter = {
    kind: 'advanced',
    folder: '归类',
    days: 7,
    attachments: true,
    tasks: true,
    tag: '话题',
    name: '最近',
  }
  assert.equal((await searchLibrary(pool, { filter, query: '确认' })).total, 1)
  await update(undo)
  assert.equal((await get(a.id)).markdown, a.markdown)
  assert.equal((await get(b.id)).markdown, b.markdown)
  const result = await move({ archive: true, revision: (await library()).revision })
  const current = await get(a.id)
  assert.equal(current.archived, true)
  assert.equal(
    (await update({ op: 'attributes', ...ref(current), attributes: { 状态: '验证中' } })).note.attributes
      .状态,
    '验证中',
  )
  await assert.rejects(update(result.undo), (e) => e.status === 409)
  await assert.rejects(update({ op: 'attributes', ...ref(current), attributes: {} }), (e) => e.status === 409)
})
test('摘录、合并必须重新核对目标版本和查阅范围，合并后有原文入口', async (t) => {
  const { quick, update, get } = await setup(t)
  const target = await quick('原文\n\n第二段', { agentAllowed: true })
  const source = await quick('个人\n\n私密信息')
  const extract = await update({ op: 'extract', ...ref(source), from: 4, to: 8, path: '想法/新篇' })
  assert.equal(extract.note.markdown, '私密信息')
  assert.equal(extract.source.markdown, '个人\n\n[[/想法/新篇]]')
  const merge = { op: 'merge', ...ref(extract.note), target: target.id, targetVersion: target.version }
  await assert.rejects(update(merge))
  assert.equal((await get(target.id)).markdown, target.markdown)
  await assert.rejects(update({ ...merge, targetVersion: 12, allowCopy: true }), (e) => e.status === 409)
  const result = await update({ ...merge, allowCopy: true })
  assert.ok(result.note.markdown.endsWith('私密信息'))
  assert.equal(result.source.markdown, '已合并至 [[/原文]]')
  assert.deepEqual(paragraphDiff('甲\n\n乙\n\n丙', '甲\n\n新增\n\n丙'), [
    ['del', '乙'],
    ['ins', '新增'],
  ])
})
test('合并保留来源文首属性，重名引用由用户选择，目标笔记不会收入隐藏属性', async (t) => {
  const { quick, update } = await setup(t)
  const a = await quick('甲', { folder: '甲', title: '同名' })
  await quick('乙', { folder: '乙', title: '同名' })
  const target = await quick('原文', { agentAllowed: true })
  const origin = await quick('---\n内部: 仅源文档\n---\n[[同名]]', { title: '待合并' })
  const body = {
    op: 'merge',
    ...ref(origin),
    target: target.id,
    targetVersion: target.version,
    allowCopy: true,
  }
  await assert.rejects(update(body), (e) => e.status === 409)
  const result = await update({ ...body, choices: { 0: a.id } })
  assert.ok(result.source.markdown.includes('仅源文档'))
  assert.ok(!result.note.markdown.includes('仅源文档'))
  assert.ok(result.note.markdown.includes('[[甲/同名]]'))
})
test('恢复备份后 UUID 相同的笔记，不读旧库草稿', async (t) => {
  const { draftStorage } = await import('../client/note-workbench.mjs')
  class Storage {
    getItem(k) {
      return this[k] ?? null
    }
    setItem(k, v) {
      this[k] = v
    }
    removeItem(k) {
      delete this[k]
    }
  }
  const old = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: new Storage() })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'sessionStorage', old)
    else delete globalThis.sessionStorage
  })
  const a = draftStorage('one', 'note'),
    b = draftStorage('two', 'note')
  const value = JSON.stringify({ token: 'token', epoch: 'one', markdown: '原库草稿' })
  sessionStorage.setItem('k', value)
  assert.equal(b.getItem('k'), null)
  assert.equal(a.getItem('k'), value)
  assert.equal(b.getItem('k'), null)
  a.removeItem('k')
  assert.equal(a.getItem('k'), null)
})

test('摘录 Windows 换行的段落时保留选区两端和原有换行', async (t) => {
  const { quick, update } = await setup(t)
  const { rawOffset } = await import('../client/note-workbench.mjs')
  const text = '序言\r\n\r\n第一行 🐈\r\n第二行\r\n\r\n结尾'
  const n = await quick(text)
  const lf = text.replaceAll('\r\n', '\n')
  const result = await update({
    op: 'extract',
    ...ref(n),
    path: '段落',
    from: rawOffset(text, lf.indexOf('第一行')),
    to: rawOffset(text, lf.indexOf('\n\n结尾')),
  })
  assert.equal(result.note.markdown, '第一行 🐈\r\n第二行')
  assert.equal(result.source.markdown, '序言\r\n\r\n[[/段落]]\r\n\r\n结尾')
})
