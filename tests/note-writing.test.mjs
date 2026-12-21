import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import {
  parseTable,
  serializeTable,
  paragraphMove,
  pastedMarkdown,
  webURL,
} from '../client/note-writing-data.mjs'
import { richHTML } from '../client/note-writing-export.mjs'
import { noteIndex } from '../shared/note-links.mjs'

test('可视表格保留对齐、空单元格和有别名的双链，表格粘贴保留中文', () => {
  const text = '| 标题 | 来源 |\n| :--- | ---: |\n| 中文 | [[参考\\|标题]] |\n| 末行 |  |'
  const table = parseTable(text)
  assert.deepEqual(table.rows, [
    ['标题', '来源'],
    ['中文', '[[参考|标题]]'],
    ['末行', ''],
  ])
  assert.equal(serializeTable(table.rows, table.rules), text)
  assert.equal(parseTable('正文\n段落'), null)
  assert.equal(parseTable('a|b\n---|---\n' + 'a|b\n'.repeat(1300)), null)
  assert.equal(
    pastedMarkdown({ getData: (key) => (key === 'text/plain' ? '标题\t来源\n中文\t链接' : '') }),
    '| 标题 | 来源 |\n| --- | --- |\n| 中文 | 链接 |',
  )
})

test('拖动多段和文末空行只移动目标文本并保留光标', () => {
  const state = EditorState.create({ doc: '甲\n乙\n🐟\n丁\n' })
  const up = state.update(paragraphMove(state.doc, 2, 3, 1)).state
  assert.equal(up.doc.toString(), '乙\n🐟\n甲\n丁\n')
  const end = state.update(paragraphMove(state.doc, 2, 3, 6)).state
  assert.equal(end.doc.toString(), '甲\n丁\n\n乙\n🐟')
  assert.equal(end.doc.lineAt(end.selection.main.head).text, '乙')
  assert.equal(paragraphMove(state.doc, 2, 3, 4), null)
})

test('复制和打印只展开正文格式。批注、属性、远程图片和原始 HTML 不会被加载', () => {
  const source =
    '---\nkey: 私有属性\n---\n# 标题\n\n- [x] 事项\n\n%%批注%% ==摘录==\n\n<script>no()</script>\n\n![[插图.png|200]]\n\n![](https://example.invalid/tracker.jpg)\n\n[危险](javascript:alert)'
  const options = { index: noteIndex([{ id: 'abc', asset: true, path: '插图.png' }]), path: '笔记' }
  const rich = richHTML(source, options)
  assert.doesNotMatch(rich, /私有属性|批注|<script>|<img|<a |tracker\.jpg/)
  assert.match(rich, /<h1>标题<\/h1>/)
  assert.match(rich, /<mark>摘录<\/mark>/)
  assert.match(rich, /☑/)
  const paper = richHTML(source, { ...options, printing: true })
  assert.match(paper, /<img src="\/api\/notes\/assets\/abc" alt="插图\.png" width="200">/)
  assert.equal(webURL('javascript:alert(1)'), false)
})
