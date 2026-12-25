import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { activeFormats, frontmatterEnd, inlineFormat } from '../client/note-formatting.mjs'

function edit(doc, anchor = 0, head = doc.length) {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [markdown({ base: markdownLanguage })],
  })
}

function toggle(state, key) {
  const spec = inlineFormat(state, key)
  assert.ok(spec)
  return state.update(spec).state
}

for (const [key, mark] of Object.entries({
  bold: '**',
  italic: '*',
  strike: '~~',
  highlight: '==',
  code: '`',
})) {
  test(key + ' toggles at a caret and on selection with or without delimiters', () => {
    const raw = '我的笔记'
    const formatted = mark + raw + mark
    const state = toggle(edit(raw, raw.length, 0), key)
    assert.equal(state.doc.toString(), formatted)
    assert.deepEqual([...activeFormats(state)], [key])
    const restored = toggle(state, key)
    assert.equal(restored.doc.toString(), raw)
    assert.equal(restored.selection.main.anchor, raw.length)
    assert.equal(restored.selection.main.head, 0)
    assert.equal(toggle(edit(formatted), key).doc.toString(), raw)
    const pos = mark.length + 1
    const withCaret = toggle(edit(formatted, pos, pos), key)
    assert.equal(withCaret.doc.toString(), raw)
    assert.equal(withCaret.selection.main.head, 1)
  })
  test(key + ' supports typing between empty marks and toggling them off', () => {
    const pair = toggle(edit(''), key)
    assert.equal(pair.doc.toString(), mark + mark)
    assert.equal(pair.selection.main.head, mark.length)
    assert.deepEqual([...activeFormats(pair)], [key])
    assert.equal(toggle(pair, key).doc.toString(), '')
    const typed = pair.update(pair.replaceSelection('正文')).state
    assert.equal(typed.doc.toString(), mark + '正文' + mark)
    assert.deepEqual([...activeFormats(typed)], [key])
  })
}

test('emphasis and strong emphasis toggle independently', () => {
  for (const state of [edit('***粗斜***'), edit('***粗斜***', 4, 4), edit('***粗斜***', 3, 5)]) {
    assert.deepEqual(activeFormats(state), new Set(['bold', 'italic']))
    assert.equal(toggle(state, 'bold').doc.toString(), '*粗斜*')
    assert.equal(toggle(state, 'italic').doc.toString(), '**粗斜**')
  }
  assert.equal(toggle(edit('__加粗__'), 'bold').doc.toString(), '加粗')
  assert.equal(toggle(edit('_斜体_'), 'italic').doc.toString(), '斜体')
  assert.equal(toggle(toggle(edit('文字'), 'bold'), 'italic').doc.toString(), '***文字***')
  assert.equal(toggle(edit('**局部** 加粗'), 'bold').doc.toString(), '**局部 加粗**')
})

test('multiline ranges keep structural marks and whitespace outside each format', () => {
  const doc = '# 标题\n- 事项  \n\n> 引用\n1. [ ] 进度'
  const state = toggle(edit(doc), 'bold')
  assert.equal(state.doc.toString(), '# **标题**\n- **事项**  \n\n> **引用**\n1. [ ] **进度**')
  assert.deepEqual(activeFormats(state), new Set(['bold']))
  assert.equal(toggle(state, 'bold').doc.toString(), doc)
  assert.equal(toggle(edit('**甲**\n乙'), 'bold').doc.toString(), '**甲**\n**乙**')
})

test('frontmatter remains unchanged with and without a final newline', () => {
  const header = '---\nx: y\n---'
  assert.equal(frontmatterEnd(edit(header).doc), header.length)
  assert.equal(frontmatterEnd(edit('---').doc), 0)
  assert.equal(frontmatterEnd(edit(header + '\n正文').doc), header.length + 1)
  assert.equal(toggle(edit(header + '\n正文'), 'bold').doc.toString(), header + '\n**正文**')
})

test('skip code blocks, tables, link destinations, wiki links, and literal Markdown in code', () => {
  for (const [doc, pos] of [
    ['```js\n**x**\n```', 8],
    ['    **x**', 6],
    ['[link](https://example.com)', 9],
    ['[[笔记]]', 3],
    ['|a|b|\n|-|-|\n|c|d|', 2],
    ['`**x**`', 4],
  ]) {
    assert.equal(inlineFormat(edit(doc, pos, pos), 'bold'), null, doc)
  }
  assert.equal(toggle(edit('甲\n```\n代码\n```\n乙'), 'italic').doc.toString(), '*甲*\n```\n代码\n```\n*乙*')
})

test('inline code uses a safe delimiter and reversible padding around literal backticks', () => {
  const doc = '`x` + y'
  const formatted = toggle(edit(doc), 'code')
  assert.equal(formatted.doc.toString(), '`` `x` + y ``')
  assert.equal(toggle(formatted, 'code').doc.toString(), doc)
})

test('closing heading markers and SoulStack block references stay addressable', () => {
  const doc = '## 标题 ##\n内容 ^block-1\n^quoted'
  const state = toggle(edit(doc), 'bold')
  assert.equal(state.doc.toString(), '## **标题** ##\n**内容** ^block-1\n^quoted')
  assert.equal(toggle(state, 'bold').doc.toString(), doc)
})

test('commands preserve fences at the end of a long, partially parsed document', () => {
  const doc = '# 长文\n\n'.repeat(12000) + '```txt\n**字**\n```'
  const pos = doc.lastIndexOf('字')
  assert.equal(inlineFormat(edit(doc, pos, pos), 'bold'), null)
})
