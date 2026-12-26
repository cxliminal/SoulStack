import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import {
  generateMeetingSummary,
  manageMeeting,
  manageMeetingSegment,
  meetingDetail,
} from '../server/meetings.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
let browser
let server
let app
try {
  const project = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'project', op: 'create', changes: { title: '浏览器项目会议回归' } }),
    )
  ).record
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'task',
      op: 'create',
      changes: { title: '已有项目行动项', projectId: project.id },
    }),
  )
  const meeting = (
    await tx(pool, (db) =>
      manageMeeting(db, {
        op: 'create',
        changes: {
          title: '项目会议浏览器回归',
          status: 'completed',
          projectId: project.id,
          language: 'zh',
        },
      }),
    )
  ).meeting
  const initial = await tx(pool, (db) => meetingDetail(db, meeting.id), false)
  const duplicateSegment = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, {
      op: 'append',
      speakerId: initial.speakers[0].id,
      startMs: 1000,
      endMs: 3000,
      text: '继续跟进已有项目行动项。',
    }),
  )
  const createdSegment = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, {
      op: 'append',
      speakerId: initial.speakers[0].id,
      startMs: 4000,
      endMs: 6000,
      text: '新增项目回归测试。',
    }),
  )
  const meetingModel = async () => ({
    overview: '确认项目行动项',
    actionItems: [
      {
        kind: 'task',
        title: '已有项目行动项',
        detail: '继续跟进',
        quote: duplicateSegment.text,
        segmentIds: [duplicateSegment.id],
      },
      {
        kind: 'task',
        title: '新增项目回归测试',
        detail: '验证项目会议直连流程',
        quote: createdSegment.text,
        segmentIds: [createdSegment.id],
      },
    ],
  })
  await generateMeetingSummary(pool, meeting.id, { model: meetingModel })

  app = appFor(pool, {
    meetingModel,
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })

  // The project detail page exposes the meeting created for this project.
  await page.goto(url + '/#project/' + project.id)
  await page.getByRole('heading', { name: '浏览器项目会议回归' }).waitFor()
  const projectMeetings = page.locator('.project-meetings')
  await projectMeetings.getByRole('button', { name: '发起会议' }).waitFor()
  await projectMeetings.getByRole('button', { name: meeting.title }).waitFor()

  // Open the meeting, choose direct project creation, and confirm explicitly.
  await projectMeetings.getByRole('button', { name: meeting.title }).click()
  await page.getByRole('heading', { name: meeting.title }).waitFor()
  await page.getByRole('button', { name: /关联项目：浏览器项目会议回归/ }).waitFor()
  const actionItems = page.locator('[data-summary-section="actionItems"] .summary-item')
  await actionItems.first().waitFor()
  assert.equal(await actionItems.count(), 2)
  await page.getByRole('button', { name: /决定全部行动项去向/ }).click()
  const syncDialog = page.locator('[data-page-surface]')
  await syncDialog.getByText('项目内同名待办会自动跳过').waitFor()
  await syncDialog.getByRole('radio', { name: /直接创建到关联项目/ }).check()
  assert.equal((await pool.query('SELECT id FROM tasks WHERE "projectId"=$1', [project.id])).rowCount, 1)
  await syncDialog.getByRole('button', { name: '确认同步' }).click()

  // The toast confirms one creation and one project-local duplicate skip.
  const toast = page.locator('.toast .toast-text').last()
  await toast.waitFor()
  assert.match(await toast.innerText(), /已创建 1 项，跳过 1 项项目内重复待办/)

  const createdTask = (
    await pool.query('SELECT title,"projectId" FROM tasks WHERE title=$1 AND "deletedAt" IS NULL', [
      '新增项目回归测试',
    ])
  ).rows[0]
  assert.equal(createdTask.projectId, project.id)
  assert.equal(
    (
      await pool.query('SELECT count(*)::int AS count FROM tasks WHERE title=$1 AND "deletedAt" IS NULL', [
        '已有项目行动项',
      ])
    ).rows[0].count,
    1,
  )
  assert.equal(await actionItems.filter({ hasText: '已直接创建到项目' }).count(), 1)
  assert.equal(await actionItems.filter({ hasText: '已跳过项目内重复待办' }).count(), 1)
  assert.equal((await pool.query('SELECT id FROM proposals')).rowCount, 0)
  await page.getByRole('button', { name: '重新生成总结' }).click()
  await page.getByRole('button', { name: '打开会议对话' }).waitFor()
  await actionItems.filter({ hasText: '已直接创建到项目' }).waitFor()
  await actionItems.filter({ hasText: '已跳过项目内重复待办' }).waitFor()
  assert.equal((await pool.query('SELECT id FROM tasks WHERE "projectId"=$1', [project.id])).rowCount, 2)
  assert.equal((await pool.query('SELECT id FROM proposals')).rowCount, 0)
  assert.deepEqual(errors, [], '项目会议回归不应产生浏览器错误：' + errors.join('; '))

  // Return to the project and verify its meeting relationship remains visible.
  await page.goto(url + '/#project/' + project.id)
  await page.getByRole('heading', { name: '浏览器项目会议回归' }).waitFor()
  await page.locator('.project-meetings').getByRole('button', { name: meeting.title }).waitFor()
  console.log('✓ Project meeting direct-sync Chrome regression passed')
} finally {
  await browser?.close()
  if (server) {
    await app.locals.closeAgents()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  }
  await close()
}
