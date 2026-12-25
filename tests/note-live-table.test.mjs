import assert from 'node:assert/strict'
import test from 'node:test'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { editTableCell } from '../client/note-live-table.mjs'
import { parseTable } from '../client/note-writing-data.mjs'

function edit(line, column, text) {
  const patch = editTableCell(line, column, text)
  return patch ? line.slice(0, patch.from) + patch.insert + line.slice(patch.to) : line
}

test('即时编辑仅修改当前单元格，保留其他内容、边缘空白和双链别名', () => {
  const line = '  | [[文档\\|标签]] |  旧值  | **重点** |  '
  assert.deepEqual(editTableCell(line, 1, '新值'), {
    from: line.indexOf('旧值'),
    to: line.indexOf('旧值') + 2,
    insert: '新值',
  })
  assert.equal(editTableCell(line, 0, '[[文档|标签]]'), null)
  assert.equal(edit(line, 1, '[[参考|标题]]'), line.replace('旧值', '[[参考\\|标题]]'))
  assert.equal(edit('|    | b |', 0, '中文'), '|  中文  | b |')
  assert.equal(edit('| a | |', 1, '1\r\n2'), '| a | 1 2 |')
})

test('表头清空首尾、输入特殊字符后仍被 Markdown 编辑器解析为表格', () => {
  for (const line of ['a|b', 'a | b', '|a|b|', ' | a | b |']) {
    for (const column of [0, 1]) {
      for (const value of ['', '# 标题', '中文🐟', 'A|B', '\\', 'A\\\\|B']) {
        const source = edit(line, column, value) + '\n| :--- | ---: |\n| 1 | 2 |'
        const node = markdownLanguage.parser.parse(source).topNode.firstChild
        assert.equal(node.name, 'Table', source)
        assert.equal(node.to, source.length, source)
        const table = parseTable(source)
        assert.deepEqual(table.rules, [':---', '---:'])
        assert.deepEqual(table.rows, [column ? ['a', value] : [value, 'b'], ['1', '2']])
      }
    }
  }
})

test('补齐缺列只在输入后发生，跳过的单元格保持空白', () => {
  for (const line of ['| 一 |', '一', '| 一', '一 |']) {
    assert.equal(editTableCell(line, 2, ''), null)
    const source = 'a|b|c\n---|---|---\n' + edit(line, 2, '三|四')
    assert.deepEqual(parseTable(source).rows[1], ['一', '', '三|四'])
  }
})
