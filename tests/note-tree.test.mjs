import test from 'node:test'
import assert from 'node:assert/strict'
import { ancestorFolders, buildNoteTree } from '../client/note-tree.mjs'

const paths = (items) => items.map((item) => item.path)

test('祖先路径从顶层到直接父目录，不含根和当前项', () => {
  assert.deepEqual(ancestorFolders(''), [])
  assert.deepEqual(ancestorFolders('收件箱'), [])
  assert.deepEqual(ancestorFolders('工作/项目/计划'), ['工作', '工作/项目'])
  assert.deepEqual(ancestorFolders('工作/项目/资料/图.jpg'), ['工作', '工作/项目', '工作/项目/资料'])
})

test('显式空文件夹与隐式父目录合并，根笔记和同名文件夹互不干扰', () => {
  const note = { id: 'a', path: '工作' }
  const nested = { id: 'b', path: '工作/项目/计划', archived: true }
  const { root, byPath } = buildNoteTree(
    ['工作/空目录/待用', '工作/空目录', '工作/空目录/待用'],
    [note, nested, { path: '已移除/旧稿', deletedAt: '2026-12-01' }],
  )
  assert.equal(root, byPath.get(''))
  assert.equal(root.pages[0], note)
  assert.equal(root.count, 2)
  assert.deepEqual(paths(root.folders), ['工作'])
  assert.equal(byPath.has('已移除'), false)
  assert.equal(byPath.get('工作').count, 1)
  assert.equal(byPath.get('工作').pages.length, 0)
  assert.equal(byPath.get('工作/项目').pages[0], nested)
  assert.equal(byPath.get('工作/空目录').folders.length, 1)
  const empty = byPath.get('工作/空目录/待用')
  assert.equal(empty.name, '待用')
  assert.equal(empty.count, 0)
  assert.equal(empty.assetCount, 0)
})

test('同层按中文数字自然顺序排列，笔记置顶优先，原始目录顺序不变', () => {
  const pages = Object.freeze([
    { path: '分组2/第10章' },
    { path: '分组2/第2章' },
    { path: '分组2/第20章', pinned: true },
    { path: '分组2/第3章', pinned: true },
  ])
  const { root, byPath } = buildNoteTree(Object.freeze(['分组10', '分组2']), pages)
  assert.deepEqual(paths(root.folders), ['分组2', '分组10'])
  assert.deepEqual(paths(byPath.get('分组2').pages), [
    '分组2/第3章',
    '分组2/第20章',
    '分组2/第2章',
    '分组2/第10章',
  ])
})

test('附件能单独构成目录，笔记和附件的递归数量分别统计', () => {
  const cover = { path: '封面.png', asset: true }
  const { root, byPath } = buildNoteTree(
    [],
    [{ path: '书稿/正文' }],
    [cover, { path: '书稿/插图/图10.png', asset: true }, { path: '书稿/插图/图2.png', asset: true }],
  )
  assert.equal(root.assetCount, 3)
  assert.equal(root.count, 1)
  assert.equal(root.assets[0], cover)
  assert.equal(byPath.get('书稿').assetCount, 2)
  assert.equal(byPath.get('书稿').assets.length, 0)
  const images = byPath.get('书稿/插图')
  assert.equal(images.count, 0)
  assert.deepEqual(paths(images.assets), ['书稿/插图/图2.png', '书稿/插图/图10.png'])
})
