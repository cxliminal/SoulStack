import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { tx } from '../server/db.mjs'
import { mutate, records } from '../server/store.mjs'
import { manageProjectCategory, projectCategories } from '../server/project-categories.mjs'

test('项目分类支持新建、改名改色、防重、停用/启用、引用保护与永久删除', async () => {
  const { pool, close } = await fixture()
  try {
    const c1 = (
      await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '工作业务', color: '#3b82f6' }))
    ).record
    assert.equal(c1.title, '工作业务')
    assert.equal(c1.color, '#3b82f6')

    // Case/whitespace duplicate rejected
    await assert.rejects(
      tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '  工作业务 ' })),
      /已存在/,
    )

    // Assign to project with startDate + dueDate
    const p1 = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'project',
          op: 'create',
          changes: {
            title: '直播工厂',
            categoryId: c1.id,
            startDate: '2026-12-01',
            dueDate: '2026-12-31',
          },
        }),
      )
    ).record
    assert.equal(p1.categoryId, c1.id)
    assert.equal(p1.categoryName, '工作业务')
    assert.equal(p1.categoryColor, '#3b82f6')
    assert.equal(p1.startDate, '2026-12-01')

    // Reject dueDate earlier than startDate
    await assert.rejects(
      tx(pool, (db) =>
        mutate(db, {
          kind: 'project',
          op: 'create',
          changes: { title: '非法日期项目', startDate: '2026-12-20', dueDate: '2026-12-10' },
        }),
      ),
      /不能早于开始日期/,
    )

    // Rename & recolor propagates to projects immediately
    const renamed = (
      await tx(pool, (db) =>
        manageProjectCategory(db, {
          op: 'update',
          id: c1.id,
          version: c1.version,
          name: '核心业务',
          color: '#10b981',
        }),
      )
    ).record
    const listed = await tx(pool, (db) => records(db), false)
    assert.equal(listed.find((r) => r.id === p1.id).categoryName, '核心业务')
    assert.equal(listed.find((r) => r.id === p1.id).categoryColor, '#10b981')

    // Cannot delete category while used by a project
    await assert.rejects(
      tx(pool, (db) =>
        manageProjectCategory(db, { op: 'delete', id: c1.id, version: renamed.version, confirm: c1.id }),
      ),
      /仍有项目使用/,
    )

    // Archive blocks assigning to new projects, while existing project can still edit its goal
    const archived = (
      await tx(pool, (db) =>
        manageProjectCategory(db, { op: 'archive', id: c1.id, version: renamed.version }),
      )
    ).record
    assert.equal(archived.archived, true)

    await assert.rejects(
      tx(pool, (db) =>
        mutate(db, { kind: 'project', op: 'create', changes: { title: '新项目', categoryId: c1.id } }),
      ),
      /已停用/,
    )
    const editedExisting = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'project', op: 'update', id: p1.id, version: p1.version, changes: { goal: '验证新目标' } }),
      )
    ).record
    assert.equal(editedExisting.goal, '验证新目标')
    assert.equal(editedExisting.categoryId, c1.id)

    // Unlink project then delete category cleanly
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'project',
        op: 'update',
        id: p1.id,
        version: editedExisting.version,
        changes: { categoryId: null },
      }),
    )
    await tx(pool, (db) =>
      manageProjectCategory(db, { op: 'delete', id: c1.id, version: archived.version, confirm: c1.id }),
    )
    const cats = await tx(pool, (db) => projectCategories(db), false)
    assert.equal(cats.length, 0)
  } finally {
    await close()
  }
})

test('多级项目分类：支持一级/二级/三级嵌套、同级去重、拖拽移动升降级、防成环与删除子级保护', async () => {
  const { pool, close } = await fixture()
  try {
    const work = (await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '工作', color: '#3b82f6' }))).record
    const life = (await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '生活', color: '#10b981' }))).record
    const yxt = (
      await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '赢销通', parentId: work.id }))
    ).record
    const baidu = (
      await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '百度', parentId: work.id }))
    ).record
    const travel = (
      await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '旅游', parentId: life.id }))
    ).record

    // Sibling duplicate rejected, but same name under different parent is allowed
    await assert.rejects(
      tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '赢销通', parentId: work.id })),
      /同级下已存在/,
    )
    const subSameName1 = (
      await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '专项复盘', parentId: yxt.id }))
    ).record
    const subSameName2 = (
      await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '专项复盘', parentId: baidu.id }))
    ).record
    assert.notEqual(subSameName1.id, subSameName2.id)

    // Assign project to 2nd-level category 赢销通 -> project carries full categoryPath
    const p = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'project', op: 'create', changes: { title: '直播工厂', categoryId: yxt.id } }),
      )
    ).record
    assert.equal(p.categoryName, '赢销通')
    assert.equal(p.categoryPath, '工作 / 赢销通')
    assert.equal(p.categoryDepth, 1)

    // Tree metadata: depth, path, childCount, totalUsageCount
    const list1 = await tx(pool, (db) => projectCategories(db), false)
    const workRow = list1.find((c) => c.id === work.id)
    const yxtRow = list1.find((c) => c.id === yxt.id)
    const sub1Row = list1.find((c) => c.id === subSameName1.id)
    assert.equal(workRow.depth, 0)
    assert.equal(workRow.childCount, 2)
    assert.equal(workRow.totalUsageCount, 1)
    assert.equal(yxtRow.depth, 1)
    assert.equal(yxtRow.path, '工作 / 赢销通')
    assert.equal(sub1Row.depth, 2)
    assert.equal(sub1Row.path, '工作 / 赢销通 / 专项复盘')

    // Cycle protection: cannot move 工作 under its own descendant 赢销通 or 专项复盘
    await assert.rejects(
      tx(pool, (db) =>
        manageProjectCategory(db, { op: 'move', id: work.id, version: workRow.version, parentId: yxt.id }),
      ),
      /自身或其下级/,
    )
    await assert.rejects(
      tx(pool, (db) =>
        manageProjectCategory(db, { op: 'move', id: work.id, version: workRow.version, parentId: subSameName1.id }),
      ),
      /自身或其下级/,
    )

    // Cannot delete a parent that still has child categories
    await assert.rejects(
      tx(pool, (db) =>
        manageProjectCategory(db, { op: 'delete', id: life.id, version: life.version, confirm: life.id }),
      ),
      /仍有下级分类/,
    )

    // Move 旅游 from 生活 up to 1st-level root (parentId: null), then reorder 百度 before 赢销通
    const promoted = (
      await tx(pool, (db) =>
        manageProjectCategory(db, { op: 'move', id: travel.id, version: travel.version, parentId: null, ordinal: 0 }),
      )
    ).record
    assert.equal(promoted.parentId, null)

    const baiduMoved = (
      await tx(pool, (db) =>
        manageProjectCategory(db, { op: 'move', id: baidu.id, version: baidu.version, parentId: work.id, ordinal: 0 }),
      )
    ).record
    assert.equal(baiduMoved.ordinal, 0)

    const list2 = await tx(pool, (db) => projectCategories(db), false)
    const workChildren = list2.filter((c) => c.parentId === work.id).map((c) => c.name)
    assert.deepEqual(workChildren, ['百度', '赢销通'])
    assert.equal(list2.find((c) => c.id === travel.id).depth, 0)
  } finally {
    await close()
  }
})
