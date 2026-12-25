import assert from 'node:assert/strict'
import test from 'node:test'
import { EditorState } from '@codemirror/state'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { createLiveBlocks } from '../client/note-live-blocks.mjs'
import { frontmatterEnd } from '../client/note-formatting.mjs'

function render(source, cursor, visible = { from: 0, to: source.length }) {
  const state = EditorState.create({ doc: source, selection: { anchor: cursor ?? 0 } })
  const classes = new Map(),
    tokens = [],
    protectedRanges = []
  const visitor = createLiveBlocks({
    view: { state, hasFocus: cursor != null },
    frontmatterEnd: frontmatterEnd(state.doc),
    line(from, name) {
      const n = state.doc.lineAt(from).number
      classes.set(n, [...(classes.get(n) || []), name])
    },
    replace(from, to, widget) {
      const text = state.sliceDoc(from, to)
      assert.ok(text && !text.includes('\n'))
      assert.ok(!tokens.some((t) => t.to > from && t.from < to))
      tokens.push({ from, to, text, widget })
    },
    skip(from, to) {
      protectedRanges.push(state.sliceDoc(from, to))
    },
  })
  markdownLanguage.parser.parse(source).iterate({
    ...visible,
    enter(node) {
      if (node.name !== 'Document') return visitor(node, visible)
    },
  })
  assert.equal(state.sliceDoc(), source)
  return { classes, tokens, protectedRanges, hidden: tokens.map((t) => t.text) }
}

test('不同层级的标题只收起标记，光标进入标记时可编辑源码', () => {
  const source = '## 计划\n\n原型\n====\n\n###### 进度'
  const { hidden, classes } = render(source, 4)
  assert.deepEqual(hidden, ['## ', '====', '###### '])
  assert.deepEqual(classes.get(1), ['heading nt-live-h2'])
  assert.deepEqual(classes.get(3), ['heading nt-live-h1'])
  assert.deepEqual(classes.get(6), ['heading nt-live-h6'])
  assert.deepEqual(render(source, 1).hidden, ['====', '###### '])
  assert.deepEqual(render('****', 2).hidden, [])
  assert.deepEqual(render('~~~~', 2).hidden, [])
})

test('列表保留任务框，自定义标记不会覆盖引用内的链接或正文', () => {
  const source = '- 物品\n  - 帽子\n- [ ] 地图\n\n2. 读书\n3. [x] 写作\n\n***'
  const { tokens } = render(source)
  assert.deepEqual(
    tokens.map((t) => t.widget.kind),
    ['bullet', 'bullet', 'list-number', 'divider'],
  )
  const quote = render('> [!tip]+ 提醒\n> 正文\n\n> [!test](https://example.com)')
  assert.deepEqual(
    quote.tokens.filter((t) => t.widget).map((t) => t.widget.label),
    ['TIP'],
  )
  assert.ok(quote.classes.get(2).some((c) => c.includes('nt-live-green')))
  assert.deepEqual(quote.classes.get(4), ['quote'])
})

test('属性和代码中的 Markdown 标记保持原样，代码块按可见区处理', () => {
  const source = '---\nkey: 1\n---\n\n```js\n# 保留\n---\n- [ ] 保留\n```'
  const { tokens, protectedRanges } = render(source)
  assert.deepEqual(
    tokens.map((t) => t.text),
    ['```js', '```'],
  )
  assert.equal(tokens[0].widget.label, 'js')
  assert.deepEqual(protectedRanges, [source.slice(source.indexOf('```'))])
  const limited = render(source, null, { from: source.indexOf('#'), to: source.indexOf('#') + 1 })
  assert.deepEqual([...limited.classes.keys()], [6])
  assert.deepEqual(limited.hidden, [])
  assert.deepEqual(render('> ```js\n> > 保留\n> ```').hidden, ['> ', '```js', '```', '> ', '> '])
})
