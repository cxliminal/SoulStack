import assert from 'node:assert/strict'
import test from 'node:test'
import { projectCategoryContext, resolveProjectCategory } from '../server/chat-project-categories.mjs'
import { tx } from '../server/db.mjs'
import { manageProjectCategory } from '../server/project-categories.mjs'
import { fixture } from './fixture.mjs'

test('对话可选择的分类树只包含有效分类的标识、名称、上级和完整路径', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const manage = async (body) => (await tx(pool, (db) => manageProjectCategory(db, body))).record
  const life = await manage({ op: 'create', name: '生活' })
  const health = await manage({ op: 'create', name: '健康', parentId: life.id })
  const archived = await manage({ op: 'create', name: '旧计划', parentId: health.id })
  await manage({ op: 'archive', id: archived.id, version: archived.version })
  assert.deepEqual(await projectCategoryContext(pool), [
    { id: life.id, name: '生活', parentId: null, path: '生活' },
    { id: health.id, name: '健康', parentId: life.id, path: '生活 / 健康' },
  ])
})

const choices = [
  { id: 'life', name: '生活', parentId: null, path: '生活' },
  { id: 'health', name: '健康', parentId: 'life', path: '生活 / 健康' },
  { id: 'work', name: '工作', parentId: null, path: '工作' },
  { id: 'work-health', name: '健康', parentId: 'work', path: '工作 / 健康' },
]
const project = {
  kind: 'project',
  op: 'create',
  evidence: '创建一个项目',
  changes: { title: '28 天训练计划' },
}

test('模型遗漏分类时按用户指定的完整路径归类，区分不同上级下的同名分类', () => {
  const text = '基于以上，创建一个项目归类到生活/健康下，并按今天开始算第一天，制定对应的待办。'
  const resolved = resolveProjectCategory(project, text, choices)
  assert.deepEqual(resolved.changes, { title: project.changes.title, categoryId: 'health' })
  assert.deepEqual(project.changes, { title: '28 天训练计划' })
})

test('模糊的路径、已停用或未知分类、模型选错 ID 均返回可单独处理的分类错误', () => {
  const assign = (phrase, categoryId) =>
    resolveProjectCategory(
      { ...project, changes: { ...project.changes, categoryId } },
      project.evidence + phrase,
      choices,
    )
  assert.throws(() => assign('归类到健康'), {
    name: 'ProjectCategoryError',
    code: 'project_category_ambiguous',
    status: 400,
  })
  assert.throws(() => assign('归类到生活/健康/未启用'), { code: 'project_category_unknown' })
  assert.throws(() => assign('', 'invented'), { code: 'project_category_unknown' })
  assert.throws(() => assign('归类到生活/健康下', 'work-health'), { code: 'project_category_conflict' })
  assert.equal(assign('归类到生活/健康下', 'health').changes.categoryId, 'health')
  assert.equal(assign('归类到生活/健康下', null).changes.categoryId, 'health')
  assert.equal(assign('归类到工作').changes.categoryId, 'work')
  assert.equal(assign('', 'life').changes.categoryId, 'life')
})

test('创建和更新均支持明确指定路径，允许常见中文分隔符、层级和空格', () => {
  const more = [
    ...choices,
    { id: 'cardio', name: '有氧训练', parentId: 'health', path: '生活 / 健康 / 有氧训练' },
  ]
  for (const [text, op, expected] of [
    ['请在「生活 / 健康」下创建一个项目', 'create', 'health'],
    ['新建项目，项目分类：生活／健康。', 'create', 'health'],
    ['建一个项目，放到“生活 > 健康”分类下', 'create', 'health'],
    ['把训练项目归入生活 → 健康 → 有氧训练', 'update', 'cardio'],
    ['把训练项目的分类改为「生活 / 健康」', 'update', 'health'],
    ['把项目归类到有氧训练下', 'update', 'cardio'],
    ['新建项目，归类到 **生活/健康** 下并设置里程碑', 'create', 'health'],
  ]) {
    const changed = resolveProjectCategory({ ...project, op, evidence: text }, text, more)
    assert.equal(changed.changes.categoryId, expected, text)
  }
})

test('忽略否定、资料中其他对象的归类说明及普通安排，不把分类应用到无关项目', () => {
  for (const text of [
    '创建一个项目，暂时不要归类到生活/健康下。',
    '创建一个项目，不用将项目归类到工作/健康。',
    '把这些笔记归类到生活/健康下，另外创建一个项目。',
    '创建一个项目，任务归类到工作/健康下。',
    '创建一个项目，把任务平均分到七天。',
    '创建一个项目，标题是生活/健康。',
    '请先把文件放到资料/生活/健康下。创建一个项目。',
  ]) {
    assert.deepEqual(resolveProjectCategory(project, text, choices), project, text)
  }
  const denied = {
    ...project,
    evidence: '归类到生活/健康',
    changes: { ...project.changes, categoryId: 'health' },
  }
  assert.throws(() => resolveProjectCategory(denied, '创建一个项目，不要归类到生活/健康下。', choices), {
    code: 'project_category_conflict',
  })
  assert.throws(
    () => resolveProjectCategory(project, '创建一个项目，归类到生活/健康，归类到工作/健康。', choices),
    { code: 'project_category_ambiguous' },
  )
})

test('同一轮多个项目各自使用明确依据，不能依据截断后的否定句或其他项目的分类操作', () => {
  const first = '创建晨练项目归类到生活 / 健康下'
  const second = '创建出差项目'
  const text = first + '，' + second + '，不要归类到工作/健康下。'
  const action = (title, evidence) => ({ ...project, changes: { title }, evidence })
  const a = resolveProjectCategory(action('晨练', first), text, choices, 2)
  const b = resolveProjectCategory(action('出差', second), text, choices, 2)
  assert.equal(a.changes.categoryId, 'health')
  assert.equal(b.changes.categoryId, undefined)
  assert.equal(
    resolveProjectCategory(action('出差', '归类到工作/健康下'), text, choices, 2).changes.categoryId,
    undefined,
  )
  assert.equal(resolveProjectCategory(action('出差', text), text, choices, 2).changes.categoryId, undefined)
  assert.equal(resolveProjectCategory(action('出差', first), text, choices, 2).changes.categoryId, undefined)
  assert.equal(
    resolveProjectCategory({ ...project, kind: 'task' }, first, choices).changes.categoryId,
    undefined,
  )
})

test('长资料中的分类列和项目之外的时间表达式不会当作分类指令', () => {
  const note = '| 训练分类：有氧 | 周二 |\n| 笔记 | 把散步归类到轻松 |\n\n'
  const instruction = '基于以上，创建一个项目归类到生活/健康下，并按今天开始算第一天。'
  assert.equal(resolveProjectCategory(project, note + instruction, choices).changes.categoryId, 'health')
  assert.equal(
    resolveProjectCategory(project, note + '创建一个项目，放到12/24开始。', choices).changes.categoryId,
    undefined,
  )
  assert.equal(
    resolveProjectCategory(project, '在「生活」分类下创建一个项目', choices).changes.categoryId,
    'life',
  )
})

test('优先匹配完整分类名，短语中的“下”和“分类”不能截掉真实的名称', () => {
  const choicesWithSuffix = [
    ...choices,
    { id: 'world', name: '天下', path: '天下' },
    { id: 'labels', name: '资料分类', path: '资料分类' },
  ]
  for (const [label, expected] of [
    ['天下', 'world'],
    ['资料分类', 'labels'],
  ]) {
    const resolved = resolveProjectCategory(project, '创建一个项目归类到' + label, choicesWithSuffix)
    assert.equal(resolved.changes.categoryId, expected)
  }
})

test('分类路径与下一条指令之间可以不写标点', () => {
  const instruction = '新建一个项目归类到生活/健康并安排待办'
  assert.equal(resolveProjectCategory(project, instruction, choices).changes.categoryId, 'health')
})
