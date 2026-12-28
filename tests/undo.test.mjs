import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { tx, one } from '../server/db.mjs'
import { mutate, get } from '../server/store.mjs'
import { inspectReceipt, undoReceipt } from '../server/undo.mjs'
import { manageField } from '../server/person-fields.mjs'

test('待办 create / update / complete / delete 均可安全撤回，且版本冲突与重复撤回被严格拦截', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const futureRemind = DateTime.now().setZone('Asia/Shanghai').plus({ days: 2 }).toFormat("yyyy-MM-dd'T'10:00")

  // 1) Create -> undo soft-deletes and voids pending reminder
  const created = await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '临时测试任务', remindAt: futureRemind } }),
  )
  const info1 = await tx(pool, (db) => inspectReceipt(db, created.receipt.id), false)
  assert.equal(info1.undoable, true)
  const undo1 = await tx(pool, (db) => undoReceipt(db, created.receipt.id, { expectedVersion: created.record.version }))
  assert.equal(undo1.receipt.op, 'undo')
  assert.ok(undo1.record.deletedAt)
  const remAfterCreateUndo = await one(pool, 'SELECT status FROM reminders WHERE "taskId"=$1', [created.record.id])
  assert.equal(remAfterCreateUndo.status, 'void')

  // Chained undo of op='undo' is forbidden
  const infoChained = await tx(pool, (db) => inspectReceipt(db, undo1.receipt.id), false)
  assert.equal(infoChained.undoable, false)
  await assert.rejects(tx(pool, (db) => undoReceipt(db, undo1.receipt.id)), /不可再次撤回/)

  // Re-undoing already reverted receipt is forbidden
  await assert.rejects(tx(pool, (db) => undoReceipt(db, created.receipt.id)), /已撤回/)

  // 2) Update + complete -> undo complete restores active, then version conflict blocks older update undo
  const t2 = await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '写报告', priority: 'low' } }),
  )
  const upd = await tx(pool, (db) =>
    mutate(db, { kind: 'task', id: t2.record.id, version: t2.record.version, op: 'update', changes: { title: '写季度报告', priority: 'high' } }),
  )
  const comp = await tx(pool, (db) =>
    mutate(db, { kind: 'task', id: upd.record.id, version: upd.record.version, op: 'complete' }),
  )

  // Trying to undo `upd` while `comp` is newer must fail with version conflict!
  const staleCheck = await tx(pool, (db) => inspectReceipt(db, upd.receipt.id), false)
  assert.equal(staleCheck.undoable, false)
  await assert.rejects(tx(pool, (db) => undoReceipt(db, upd.receipt.id)), /已有更新修改/)

  // Undo `comp` succeeds -> task back to active
  const undoComp = await tx(pool, (db) => undoReceipt(db, comp.receipt.id))
  assert.equal(undoComp.record.status, 'active')
  assert.equal(undoComp.record.completedAt, null)
})

test('人脉自定义字段撤回正确删除新增字段、保留默认生日提醒，字段被删时优雅拒绝', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)

  const created = await tx(pool, (db) =>
    mutate(db, {
      kind: 'person',
      op: 'create',
      changes: {
        title: '林舟',
        customFields: [{ name: '生日', value: '1995-05-20' }],
      },
    }),
  )
  // Update adds a new field '城市'
  const updated = await tx(pool, (db) =>
    mutate(db, {
      kind: 'person',
      id: created.record.id,
      version: created.record.version,
      op: 'update',
      changes: {
        customFields: [{ name: '城市', value: '杭州' }],
      },
    }),
  )
  assert.equal(updated.record.customFields.length, 2)

  // Undo update -> '城市' MUST be removed, and '生日' keeps useDefault=true
  const undone = await tx(pool, (db) => undoReceipt(db, updated.receipt.id))
  assert.equal(undone.record.customFields.length, 1)
  assert.equal(undone.record.customFields[0].name, '生日')
  assert.equal(undone.record.customFields[0].useDefault, true)

  // Clear '生日' -> delete '生日' field definition -> undo clearing must be rejected cleanly
  const cleared = await tx(pool, (db) =>
    mutate(db, {
      kind: 'person',
      id: undone.record.id,
      version: undone.record.version,
      op: 'update',
      changes: { customFields: [{ fieldId: undone.record.customFields[0].fieldId, name: '生日', value: null }] },
    }),
  )
  const bdayField = await one(pool, `SELECT id, version FROM person_fields WHERE name='生日'`)
  await tx(pool, (db) => manageField(db, { op: 'delete', id: bdayField.id, version: bdayField.version, confirm: bdayField.id }))
  assert.equal(await one(pool, `SELECT id FROM person_fields WHERE name='生日'`), undefined)
  const checkDeletedField = await tx(pool, (db) => inspectReceipt(db, cleared.receipt.id), false)
  assert.equal(checkDeletedField.undoable, false)
  assert.match(checkDeletedField.undoReason, /已被删除/)
})

test('重复待办已推进下一期禁止单条撤回；headIndex=1 创建撤回同时停用系列；含附件修改禁止撤回', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const nextMon = DateTime.now().setZone('Asia/Shanghai').startOf('week').plus({ weeks: 1 }).toISODate()

  // 1) Create recurring task (headIndex=1), then complete -> spawns occurrence #2 (headIndex=2)
  const r1 = await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '每周同步', planDate: nextMon, repeatRule: 'weekly' } }),
  )
  const c1 = await tx(pool, (db) =>
    mutate(db, { kind: 'task', id: r1.record.id, version: r1.record.version, op: 'complete' }),
  )
  const checkComp = await tx(pool, (db) => inspectReceipt(db, c1.receipt.id), false)
  assert.equal(checkComp.undoable, false)
  assert.match(checkComp.undoReason, /后续期次/)

  // 2) Create recurring task (headIndex=1) and undo create -> series becomes active=false
  const r2 = await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '单期测试', planDate: nextMon, repeatRule: 'daily' } }),
  )
  await tx(pool, (db) => undoReceipt(db, r2.receipt.id))
  const series = await one(pool, 'SELECT active FROM task_series WHERE id=$1', [r2.record.seriesId])
  assert.equal(series.active, false)

  // 3) Task created with manual attachment -> undoable=false
  const withFile = await tx(pool, (db) =>
    mutate(db, {
      kind: 'task',
      op: 'create',
      changes: { title: '带附件待办' },
      files: [{ path: 'note.txt', bytes: Buffer.from('hello'), size: 5 }],
    }),
  )
  const checkFile = await tx(pool, (db) => inspectReceipt(db, withFile.receipt.id), false)
  assert.equal(checkFile.undoable, false)
  assert.match(checkFile.undoReason, /附件/)
})

test('记忆标签与人脉关系删除撤回（含唯一冲突 409 拦截）', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)

  const m = await tx(pool, (db) =>
    mutate(db, { kind: 'memory', op: 'create', changes: { title: '优先靠窗座位', tags: ['旅游', '航班'] } }),
  )
  const mUpd = await tx(pool, (db) =>
    mutate(db, {
      kind: 'memory',
      id: m.record.id,
      version: m.record.version,
      op: 'update',
      changes: { title: '优先过道座位', tags: ['出差'] },
    }),
  )
  const mUndone = await tx(pool, (db) => undoReceipt(db, mUpd.receipt.id))
  assert.equal(mUndone.record.title, '优先靠窗座位')
  assert.deepEqual(mUndone.record.tags, ['旅游', '航班'])

  // Relation delete -> recreate duplicate -> undo old delete cleanly returns 409
  const p = await tx(pool, (db) => mutate(db, { kind: 'person', op: 'create', changes: { title: '闻冬' } }))
  const rel = await tx(pool, (db) =>
    mutate(db, { kind: 'relation', op: 'create', changes: { fromId: null, toId: p.record.id, title: '同事' } }),
  )
  const del = await tx(pool, (db) =>
    mutate(db, { kind: 'relation', id: rel.record.id, version: rel.record.version, op: 'delete' }),
  )
  await tx(pool, (db) =>
    mutate(db, { kind: 'relation', op: 'create', changes: { fromId: null, toId: p.record.id, title: '同事' } }),
  )
  await assert.rejects(tx(pool, (db) => undoReceipt(db, del.receipt.id)), (err) => err.status === 409 || /已存在/.test(err.message))
})

test('撤回变更恢复项目分类与开始日、记忆类别与置顶、通知通道且保留未改动的提醒', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { manageProjectCategory } = await import('../server/project-categories.mjs')
  const category = await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '工作事务' }))
  const future = DateTime.now().setZone('Asia/Shanghai').plus({ days: 3 }).toISODate()
  for (const [kind, fields, change] of [
    ['project', { categoryId: category.record.id, startDate: '2027-01-01' }, { categoryId: null, startDate: null }],
    ['memory', { pinned: true, category: 'habit' }, { pinned: false, category: 'context' }],
    ['task', { notifyChannelIds: ['macos-native'], remindAt: future + 'T09:30' }, { notifyChannelIds: null }],
  ]) {
    const { record } = await tx(pool, (db) => mutate(db, { kind, op: 'create', changes: { title: '保留设置', ...fields } }))
    const updated = await tx(pool, (db) => mutate(db, { ...record, op: 'update', changes: change }))
    const restored = await tx(pool, (db) => undoReceipt(db, updated.receipt.id))
    for (const key of Object.keys(fields)) assert.deepEqual(restored.record[key], fields[key], key)
    if (kind === 'task') assert.equal(restored.record.reminder.id, record.reminder.id)
  }
})

test('撤回整系列改期和停用同步恢复下一期模板，不把本期例外写回系列', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const day = DateTime.now().setZone('Asia/Shanghai').plus({ days: 7 }).startOf('day')
  const edit = (record, changes) => tx(pool, (db) => mutate(db, {
    ...record, op: 'update', changes: { repeatScope: 'series', seriesVersion: record.seriesVersion, ...changes },
  }))
  const { record } = await tx(pool, (db) => mutate(db, {
    kind: 'task', op: 'create',
    changes: { title: '原模板', planDate: day.toISODate(), repeatRule: 'weekly', estimateMinutes: 30 },
  }))
  const exception = await edit(record, { title: '仅这次', repeatScope: 'once' })
  const changed = await edit(exception.record, {
    title: '整批误改', planDate: day.plus({ days: 1 }).toISODate(), repeatRule: 'daily', estimateMinutes: 60,
  })
  const restored = await tx(pool, (db) => undoReceipt(db, changed.receipt.id))
  assert.equal(restored.record.title, '仅这次')
  assert.equal(restored.record.repeatRule, 'weekly')
  assert.equal(restored.record.occurrenceDate, day.toISODate())
  assert.ok(restored.record.seriesVersion > changed.record.seriesVersion)
  const stopped = await edit(restored.record, { repeatRule: null })
  const resumed = await tx(pool, (db) => undoReceipt(db, stopped.receipt.id))
  assert.equal(resumed.record.seriesActive, true)
  await tx(pool, (db) => mutate(db, { ...resumed.record, op: 'complete' }))
  const { list } = await import('../server/store.mjs')
  const next = (await list(pool, 'task')).find((task) => task.seriesIndex === 2)
  assert.equal(next.planDate, day.plus({ days: 7 }).toISODate())
  assert.equal(next.title, '原模板')
  assert.equal(next.estimateMinutes, 30)
})

test('撤回小时规则和结束时间后，按原分钟跨日衔接下一期', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const day = DateTime.now().setZone('Asia/Shanghai').plus({ days: 5 })
  const planDate = day.toISODate()
  const nextDay = day.plus({ days: 1 }).toISODate()
  const write = (record, op, changes) => tx(pool, (db) => mutate(db, { ...record, op, changes }))
  const { record } = await write({ kind: 'task' }, 'create', {
    title: '报工记录',
    planDate,
    planTime: '23:25',
    remindAt: planDate + 'T23:25',
    repeatRule: 'hourly:2',
    repeatUntil: nextDay + 'T03:25',
  })
  const edit = await write(record, 'update', {
    repeatScope: 'series',
    seriesVersion: record.seriesVersion,
    repeatRule: 'daily',
  })
  assert.equal(edit.record.repeatUntil, null)
  const restored = await tx(pool, (db) => undoReceipt(db, edit.receipt.id))
  assert.equal(restored.record.occurrenceTime, '23:25')
  assert.equal(restored.record.repeatUntil, nextDay + 'T03:25')
  const row = await one(pool, 'SELECT * FROM task_series WHERE id=$1', [record.seriesId])
  assert.equal(row.nextTime, '01:25')
  assert.equal(row.generateTime, '23:25')
  await write(restored.record, 'complete')
  const next = await one(pool, 'SELECT id FROM tasks WHERE "seriesIndex"=2')
  assert.equal((await get(pool, 'task', next.id)).remindAt, nextDay + 'T01:25')
})

test('回收站恢复与撤销遵循置顶上限，关联目标已清除时不能写回失效关联', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const write = (item, op, changes = {}) => tx(pool, (db) => mutate(db, { ...item, op, changes, confirm: item.id }))
  const pinned = (title) => write({ kind: 'memory' }, 'create', { title, pinned: true })
  const initial = await pinned('临时置顶')
  const removed = await write(initial.record, 'delete')
  for (let i = 0; i < 12; i++) await pinned('置顶' + i)
  await assert.rejects(write(removed.record, 'restore'), /12 条/)
  await assert.rejects(tx(pool, (db) => undoReceipt(db, removed.receipt.id)), /12 条/)
  const project = await write({ kind: 'project' }, 'create', { title: '已清空项目' })
  const task = await write({ kind: 'task' }, 'create', { title: '独立任务', projectId: project.record.id })
  const moved = await write(task.record, 'update', { projectId: null })
  await write((await write(project.record, 'delete')).record, 'purge')
  await assert.rejects(tx(pool, (db) => undoReceipt(db, moved.receipt.id)), { status: 409 })
})

test('撤回更换通知通道时，已移除的账号不会重新出现，系列后续也不改发给默认收件人', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  await pool.query("INSERT INTO notification_channels(id,name,provider) VALUES ('gone','已移除账号','custom_webhook')")
  const day = DateTime.now().setZone('Asia/Shanghai').plus({ days: 2 }).toISODate()
  const { record } = await tx(pool, (db) => mutate(db, {
    kind: 'task', op: 'create',
    changes: { title: '私有安排', notifyChannelIds: ['gone'], planDate: day, repeatRule: 'daily' },
  }))
  const edit = await tx(pool, (db) => mutate(db, {
    ...record, op: 'update',
    changes: { repeatScope: 'series', seriesVersion: record.seriesVersion, notifyChannelIds: null, title: '改回默认' },
  }))
  await pool.query("DELETE FROM notification_channels WHERE id='gone'")
  const result = await tx(pool, (db) => undoReceipt(db, edit.receipt.id))
  assert.equal(result.record.title, '私有安排')
  assert.deepEqual(result.record.notifyChannelIds, [])
  assert.match(result.warnings.join(' '), /通道/)
  const { template } = await one(pool, 'SELECT template FROM task_series WHERE id=$1', [record.seriesId])
  assert.deepEqual(template.notifyChannelIds, [])
})
