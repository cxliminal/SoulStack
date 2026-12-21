import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fieldsFor,
  membership,
  collectionRows,
  grouped,
  calendarDays,
  reviewQueue,
  viewFor,
} from '../shared/note-collections.mjs'
import { fixture } from './fixture.mjs'
import { tx } from '../server/db.mjs'
import { updateWorkspace } from '../server/note-workspace.mjs'
import { libraryIndex, manageNotes } from '../server/notes.mjs'
const row = (path, date, attributes = {}) => ({
  path,
  createdAt: date + 'T12:00:00',
  updatedAt: date + 'T12:00:00',
  tags: ['资料/调研'],
  attributes,
})
test('集合共享同一笔记，状态值和自定义属性可复用，移出集合不损失原有数据', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const create = async () =>
    tx(pool, (db) =>
      manageNotes(db, { op: 'create', path: '想法', markdown: '首篇正文', agentAllowed: false }),
    )
  const { note: p } = await create()
  const content = fieldsFor('内容选题库', {})
  const research = fieldsFor('阅读与研究', {})
  const join = membership({ 平台: 'B站,公众号' }, '内容选题库', true, content)
  assert.equal(join.制作阶段, '灵感')
  const both = membership({ ...join, 制作阶段: '验证中' }, '阅读与研究', true, research)
  const save = (version) =>
    tx(pool, (db) =>
      updateWorkspace(db, { op: 'attributes', id: p.id, epoch: p.epoch, version, attributes: both }),
    )
  const { note } = await save(p.version)
  assert.equal(note.markdown, p.markdown)
  assert.equal(note.agentAllowed, false)
  await assert.rejects(save(p.version), /更新/)
  const { pages } = await tx(pool, (db) => libraryIndex(db))
  const view = viewFor('内容选题库', {})
  const rows = collectionRows(pages, view)
  assert.equal(rows[0].id, p.id)
  assert.equal(grouped(rows, content[0]).get('验证中')[0].id, p.id)
  assert.equal(grouped(rows, content[1]).get('公众号').length, 1)
  assert.equal(collectionRows(pages, { ...view, filter: '制作阶段', match: '灵感' }).length, 0)
  assert.equal(collectionRows(pages, viewFor('阅读与研究', {}))[0].id, p.id)
  const single = membership(note.attributes, '内容选题库', false, content)
  assert.equal(single.制作阶段, '验证中')
  assert.equal(single.集合, '阅读与研究')
})
test('回顾遵守日期、目录、标签、归档和每轮数量，延期排除未来日期', () => {
  const pages = [
    row('研究/项目甲', '2026-11-20'),
    row('研究/项目乙', '2026-11-25', { 下次回顾: '2026-12-01' }),
    row('不含/跳过', '2026-11-20'),
    row('速记/未来', '2026-11-21', { 下次回顾: '2027-01-01' }),
    row('已回顾', '2026-11-15', { 上次回顾: '2026-12-01' }),
    { ...row('归档', '2026-11-20'), archived: true },
    row('过早', '2026-07-03'),
  ]
  const rules = { tags: '#资料', exclude: '不含', from: '2026-11-01' }
  assert.deepEqual(
    reviewQueue(pages, rules, '2026-12-01').map((n) => n.path),
    ['研究/项目乙', '研究/项目甲'],
  )
  assert.equal(reviewQueue(pages, { ...rules, count: 1 }, '2026-12-01').length, 1)
  assert.equal(reviewQueue(pages, { ...rules, dueOnly: true }, '2026-12-01')[0].path, '研究/项目乙')
  assert.equal(reviewQueue(pages, { ...rules, through: '2026-11-19' }, '2026-12-01').length, 0)
})
test('排期日历按本地周一开始，支持闰月与跨年', () => {
  const leap = calendarDays('2024-02')
  assert.ok(leap.includes('2024-02-29'))
  assert.equal(leap[0], '2024-01-29')
  assert.equal(leap.length % 7, 0)
  assert.ok(calendarDays('2025-01').includes('2024-12-30'))
})
