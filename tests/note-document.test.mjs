import test from 'node:test'
import assert from 'node:assert/strict'
import { parseNote, noteSections, stripComments } from '../shared/note-document.mjs'
import {
  noteIndex,
  resolveLink,
  rewriteLinks,
  notePath,
  noteKey,
  targetPath,
  localLink,
} from '../shared/note-links.mjs'

const page = (path, id = path) => ({ id, path })
test('Markdown 保留原文并正确区分属性、嵌入、标题、块、标签、勾选项与代码示例', () => {
  const source = [
    '---',
    'tags: [项目, 项目/复盘]',
    'aliases:',
    '  - 示例笔记',
    '---',
    '# 成果',
    '[[路线#目标|主要路线]] 和 ![[资料/草图.png|420]]、#研究/中文。',
    '- [ ] 发出结论 ^todo',
    '- [x] 整理',
    '`[[代码]] #不要` %%[[隐藏]] #忽略%% #2027 #2027年',
    '```md',
    '[[忽略]]',
    '- [x] 忽略',
    '# 注释',
    '```',
    '## 资源',
    '[另一篇](../档案/蓝%20图.md#结论) [网站](https://example.com)',
    '%%',
    '[[跨行]]',
    '%%',
    '\\[[不是链接]]',
  ].join('\n')
  const p = parseNote(source)
  assert.deepEqual(p.tags, ['项目', '项目/复盘', '研究/中文', '2027年'])
  assert.deepEqual(p.aliases, ['示例笔记'])
  assert.deepEqual(
    p.headings.map((h) => [h.title, h.line, h.level]),
    [
      ['成果', 6, 1],
      ['资源', 16, 2],
    ],
  )
  assert.deepEqual(
    p.links.map((l) => [l.target, l.anchor, l.alias, l.embed, l.line]),
    [
      ['路线', '目标', '主要路线', false, 7],
      ['资料/草图.png', '', '420', true, 7],
      ['../档案/蓝 图.md', '结论', '另一篇', false, 17],
    ],
  )
  assert.deepEqual(
    p.tasks.map((t) => [t.checked, t.line]),
    [
      [false, 8],
      [true, 9],
    ],
  )
  assert.equal(noteSections(source, '^todo').line, 8)
  assert.ok(noteSections(source, '成果').markdown.includes('## 资源'))
  assert.equal(noteSections(source, '不在文中'), null)
  assert.equal(stripComments('`%%保留%%` %%删去%%'), '`%%保留%%` ')
})
test('同名按明确路径、同目录、唯一名称解析；列表不猜跨目录歧义', () => {
  const rows = ['甲/小结', '乙/小结', '乙/图 稿', '甲/计划', '资料/印章.png'].map((p) => page(p))
  const index = noteIndex(rows)
  assert.equal(resolveLink(index, '甲/计划', '小结').path, '甲/小结')
  assert.equal(resolveLink(index, '根目录', '小结'), null)
  assert.equal(resolveLink(index, '甲/计划', '乙/小结.md').path, '乙/小结')
  assert.equal(resolveLink(index, '甲/计划', '../乙/图 稿.md').path, '乙/图 稿')
  assert.equal(resolveLink(index, '甲/计划', '').path, '甲/计划')
  assert.equal(resolveLink(index, '甲/计划', '../../乙/小结'), null)
  assert.equal(targetPath('A/B/笔记', '../归档/第一篇.md'), 'A/归档/第一篇')
  assert.equal(notePath(' 笔记/小结.md '), '笔记/小结')
  assert.equal(noteKey('ＡＢＣ.md'), noteKey('abc'))
  for (const path of [
    '../a',
    'a//b',
    'a/../b',
    '.obsidian/config',
    'a\\b',
    '/root',
    '空/',
    './',
    'a\u0000b',
    'a#b',
  ])
    assert.equal(notePath(path), null, path)
  assert.equal(localLink('javascript:evil()'), null)
  assert.equal(localLink('https://example.com/p'), null)
})
test('重命名只更新原来解析到目标的真实链接并保留锚点、别名、行尾和代码块', () => {
  const before = noteIndex([page('甲/周记', '1'), page('甲/总结', '2'), page('乙/总结', '3')])
  const after = noteIndex([page('乙/回顾', '1'), page('甲/新 总结', '2'), page('乙/总结', '3')])
  const text = '[[总结#^id|进度]] ![[乙/总结]]\r\n[旧](总结.md) `[[总结]]`\r\n```\r\n[[总结]]\r\n```'
  const changed = rewriteLinks(text, '1', before, after)
  assert.equal(
    changed,
    '[[甲/新 总结#^id|进度]] ![[乙/总结]]\r\n[旧](../甲/新%20总结.md) `[[总结]]`\r\n```\r\n[[总结]]\r\n```',
  )
  assert.equal(rewriteLinks(changed, '1', after, after), changed)
})
test('解析不会把 YAML、代码、注释内的文本当正文或可见标签，行号保持稳定', () => {
  const m = '---\ntags: [一, two]\n---\n# 一\n内容\n## 二\n第二段\n# 三\n第三段'
  assert.deepEqual(noteSections(m, '二'), { line: 6, markdown: '## 二\n第二段' })
  assert.deepEqual(parseNote('---\ntags: [a\n---\n# 标题\n#标签').tags, ['标签'])
  assert.equal(parseNote('[[' + '碎片'.repeat(2000)).links.length, 0)
})
test('带空格的尖括号链接重命名后保留锚点和标题，表格双链保留转义，Markdown 相对路径可返回根目录', () => {
  const before = noteIndex([page('源/条目', '1'), page('源/图 纸', '2')])
  const after = noteIndex([page('源/条目', '1'), page('归档/框 架', '2')])
  const source = '[设计](<图 纸.md#结构> "备注")\n| [[图 纸\\|详情]] |\n|---|'
  const out = rewriteLinks(source, '1', before, after)
  assert.equal(out, '[设计](<../归档/框%20架.md#结构> "备注")\n| [[归档/框 架\\|详情]] |\n|---|')
  assert.equal(parseNote(out).links.length, 2)
  assert.equal(parseNote(out).links[0].anchor, '结构')
})
test('标题末尾的井号和勾选项里的代码不丢失，引用块中的勾选项能定位且不会误收隐藏批注', () => {
  const source = '# C#\n- [ ] 执行 `npm test` %%不要公开%%\n> - [x] 确认结果\n## 总结 ###\n引用正文\n'
  const parsed = parseNote(source)
  assert.deepEqual(
    parsed.headings.map((h) => h.title),
    ['C#', '总结'],
  )
  assert.deepEqual(
    parsed.tasks.map((t) => [t.text, t.line, t.checked]),
    [
      ['执行 `npm test`', 2, false],
      ['确认结果', 3, true],
    ],
  )
  for (const item of parsed.tasks) assert.equal(source[item.position], item.checked ? 'x' : ' ')
  assert.equal(noteSections(source, 'C#').line, 1)
  for (const path of ['.开头/笔记', 'A／B', '目＃录', '中［文］']) assert.equal(notePath(path), null)
})
