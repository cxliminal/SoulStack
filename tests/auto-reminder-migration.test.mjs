import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { migrate, tx } from '../server/db.mjs'
import { mutate, list } from '../server/store.mjs'

test('升级旧库只补未来有效排期，沿用手动提醒与联系人生日偏好，重启不重复排队', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'person',
      op: 'create',
      changes: { title: '林舟', customFields: [{ name: '生日', value: '3月19日', alerts: [] }] },
    }),
  )
  await pool.query(`
    DELETE FROM auto_reminder_migrations;
    INSERT INTO tasks(title,"planDate",tags,status) VALUES
      ('祝林舟生日快乐','2099-03-19','{生日祝福}','active'),
      ('核对账单','2099-03-20','{}','active'),
      ('手动时间','2099-03-21','{}','active'),
      ('未安排',NULL,'{}','active'),
      ('已经过去','2001-01-01','{}','active'),
      ('已经完成','2099-03-21','{}','completed');
    INSERT INTO reminders ("taskId","scheduledAt",zone)
      SELECT id,'2099-03-21T11:00:00+08:00','Asia/Shanghai' FROM tasks WHERE title='手动时间'
  `)
  await migrate(pool)
  const first = await list(pool, 'task')
  const task = (name) => first.find((r) => r.title === name)
  assert.equal(task('祝林舟生日快乐').autoRemind, false)
  assert.deepEqual(
    task('核对账单').autoReminders.map((r) => r.time),
    ['2099-03-19T09:00', '2099-03-20T08:45'],
  )
  assert.equal(task('手动时间').remindAt, '2099-03-21T11:00')
  assert.equal(task('手动时间').autoReminders[1].time, '2099-03-21T10:45')
  assert.equal(first.flatMap((r) => r.autoReminders).length, 4)
  await migrate(pool)
  assert.deepEqual(await list(pool, 'task'), first)
})
