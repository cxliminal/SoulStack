import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const dir = await mkdtemp(join(tmpdir(), 'ss-meeting-auto-'))
const previous = process.env.SOULSTACK_MEETING_AUDIO_DIR
process.env.SOULSTACK_MEETING_AUDIO_DIR = dir
let browser, app, server, page
const transcript = Promise.withResolvers()
const report = Promise.withResolvers()
try {
  const projectId = (await pool.query("INSERT INTO projects(title) VALUES ('内容运营') RETURNING id")).rows[0]
    .id
  const taskId = (
    await pool.query(`INSERT INTO tasks(title,"projectId") VALUES ('直播筹备',$1) RETURNING id`, [projectId])
  ).rows[0].id
  await pool.query(`INSERT INTO tasks(title,"projectId") VALUES ('核对预算',$1)`, [projectId])
  await pool.query(
    `INSERT INTO approval_settings(singleton,enabled) VALUES(true,ARRAY['task.create','project.create'])`,
  )
  const titles = ['整理排期', '确认直播间', '内容调研', '订购支架', '记得核对 预算']
  let calls = 0
  let recognized = false
  const sources = []
  app = appFor(pool, {
    clientRoot: process.env.SS_TEST_DIST || undefined,
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
    speechTestingOptions: {
      ready: async () => ({ ready: true }),
      run: async ({ options }) => {
        assert.equal(options.speakers, 0)
        await transcript.promise
        recognized = true
        return {
          durationMs: 5000,
          segments: titles.map((title, i) => ({
            speaker: i % 2,
            text: '我来' + title + '。',
            originalText: '我来' + title + '。',
            startMs: i * 1000,
            endMs: i * 1000 + 900,
            reviewReason: '',
          })),
        }
      },
    },
    meetingModel: async ({ segments }) => {
      calls++
      assert.ok(recognized)
      sources.push(...segments)
      await report.promise
      return {
        overview: '确认直播筹备事项，按分工跟进。',
        actionItems: segments.map((s, i) => ({
          kind: 'task',
          title: titles[i],
          detail: '会后跟进',
          ownerSpeaker: s.speakerName,
          dueDate: '2027-01-20',
          planDate: null,
          quote: s.text,
          segmentIds: [s.id],
        })),
      }
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  browser = await launchChrome({ args: ['--autoplay-policy=no-user-gesture-required'] })
  page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  let manualRequests = 0
  page.on('request', (req) => {
    if (req.url().endsWith('/summarize')) manualRequests++
  })
  await page.addInitScript(() => {
    // A synthetic MediaStream exercises the actual browser recorder without using a microphone.
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext()
      const oscillator = ctx.createOscillator()
      const destination = ctx.createMediaStreamDestination()
      oscillator.connect(destination)
      oscillator.start()
      await ctx.resume()
      return destination.stream
    }
  })
  await page.goto(url + '/#project/' + projectId)
  await page.locator('.project-meetings').getByRole('button', { name: '发起会议' }).click()
  const dialog = page.locator('[data-page-surface]')
  assert.equal(await dialog.getByLabel('关联项目（可选）').inputValue(), projectId)
  assert.ok(await dialog.getByLabel('仅在本机处理这场会议').isChecked())
  await dialog.getByLabel('仅在本机处理这场会议').uncheck()
  await dialog.getByLabel(/自动生成纪要和待审提案/).check()
  await dialog.getByLabel('关联待办（可选）').selectOption(taskId)
  await dialog.getByLabel('会议主题').fill('运营筹备会议')
  await dialog.getByLabel(/我已获准录制/).check()
  await dialog.getByRole('button', { name: '进入会议并准备录音' }).click()
  await page
    .locator('.meeting-rec-status')
    .getByText(/正在录制/)
    .waitFor()
  await page
    .locator('.meeting-timer')
    .getByText(/00:0[1-9]/)
    .waitFor()
  await page.getByRole('button', { name: '停止并保存录音' }).click()
  await page.getByText('正在转写并区分说话人', { exact: true }).waitFor()
  assert.equal(calls, 0)
  transcript.resolve()
  await page.getByRole('button', { name: '正在生成纪要和提案' }).waitFor()
  assert.deepEqual(
    sources.map((s) => s.speakerName),
    ['说话人 A', '说话人 B', '说话人 A', '说话人 B', '说话人 A'],
  )
  assert.equal((await pool.query('SELECT * FROM proposals')).rowCount, 0)
  await page.getByRole('button', { name: '会议列表', exact: true }).click()
  await page.getByLabel('筛选会议').selectOption('pending')
  assert.equal(await page.locator('.meeting-card').count(), 0)
  report.resolve()
  await page.locator('.meeting-card').getByText('待审提案 5').click()
  await page.getByRole('button', { name: '审查 5 项行动提案' }).click()
  assert.equal(manualRequests, 0)
  assert.equal(calls, 1)
  assert.equal((await pool.query('SELECT * FROM tasks')).rowCount, 2)
  assert.equal((await pool.query('SELECT * FROM approvals')).rowCount, 0)
  const { id, summary } = (await pool.query('SELECT * FROM meetings')).rows[0]
  assert.equal(
    (
      await pool.query(`SELECT * FROM proposals WHERE "conversationId"=$1 AND status='pending'`, [
        summary.conversationId,
      ])
    ).rowCount,
    5,
  )
  assert.match(
    (await pool.query('SELECT markdown FROM note_pages WHERE id=$1', [summary.noteId])).rows[0].markdown,
    /确认直播筹备事项/,
  )
  const action = (index) => page.locator('[data-action-id="' + summary.actionItems[index].id + '"]')
  const review = (index) =>
    page.locator('[data-meeting-proposal="' + summary.actionItems[index].proposalId + '"]')
  async function approve(index, mode) {
    const row = review(index)
    await row.getByRole('combobox').selectOption(mode)
    await row.getByRole('button', { name: '批准并创建' }).click()
    await row.waitFor({ state: 'detached' })
  }
  assert.equal(await review(0).getByRole('combobox').inputValue(), 'subtask/' + taskId)
  await approve(0, 'project/' + projectId)
  await action(0).getByText('已加入项目待办').waitFor()
  await approve(1, 'subtask/' + taskId)
  await action(1).getByText('已加入原待办子项').waitFor()
  await approve(2, 'newProject')
  await action(2).getByText('已新建项目').waitFor()
  await review(4)
    .getByRole('combobox')
    .selectOption('project/' + projectId)
  await review(4)
    .getByText(/已有同名记录/)
    .waitFor()
  assert.ok(await review(4).getByRole('button', { name: '批准并创建' }).isDisabled())
  await review(4).getByRole('button', { name: '拒绝' }).click()
  await action(4)
    .getByText(/已拒绝/)
    .waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await review(3).scrollIntoViewIfNeeded()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
  await action(3)
    .getByRole('button', { name: '在对话中审查' })
    .click()
  await page.locator('.proposal.pending .meeting-backref-btn').waitFor()
  await approve(3, 'task')
  await page.locator('.proposal.executed').filter({ hasText: '已新建独立待办' }).waitFor()
  await page.goto(url + '/#meetings/' + id)
  await action(3).getByText('已新建独立待办').waitFor()
  assert.equal(await page.locator('[data-meeting-proposal]').count(), 0)
  assert.equal((await pool.query('SELECT * FROM tasks')).rowCount, 4)
  assert.equal(
    (await pool.query('SELECT * FROM tasks WHERE "projectId"=$1 AND title=$2', [projectId, titles[0]]))
      .rowCount,
    1,
  )
  assert.equal(
    (await pool.query('SELECT * FROM task_subtasks WHERE "taskId"=$1 AND title=$2', [taskId, titles[1]]))
      .rowCount,
    1,
  )
  assert.equal((await pool.query('SELECT * FROM projects WHERE title=$1', [titles[2]])).rowCount, 1)
  assert.equal(
    (await pool.query('SELECT * FROM tasks WHERE "projectId" IS NULL AND title=$1', [titles[3]])).rowCount,
    1,
  )
  assert.equal((await pool.query('SELECT * FROM approvals WHERE NOT automatic')).rowCount, 5)
  await page.setViewportSize({ width: 1366, height: 900 })
  for (const [index, label] of [[0, '已加入项目待办'], [2, '已新建项目'], [3, '已新建独立待办']]) {
    await action(index).getByRole('button', { name: label }).click()
    await page.getByRole('button', { name: /来源会议 · 运营筹备会议/ }).click()
    const segment = summary.actionItems[index].segmentIds[0]
    await page.locator('.segment-row.is-highlighted[data-segment-id="' + segment + '"]').waitFor()
  }
  await page.goto(url + '/#project/' + projectId)
  await page.locator('.project-meetings').getByRole('button', { name: '运营筹备会议' }).waitFor()
  assert.deepEqual(errors, [])
  console.log('✓ 从项目录音到最终转写、自动纪要、提案审查、四种去向、查重拒绝与项目回查')
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(-850))
  throw error
} finally {
  transcript.resolve()
  report.resolve()
  await browser?.close()
  if (server) {
    await app.locals.closeAgents()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  }
  if (previous === undefined) delete process.env.SOULSTACK_MEETING_AUDIO_DIR
  else process.env.SOULSTACK_MEETING_AUDIO_DIR = previous
  await rm(dir, { recursive: true, force: true })
  await close()
}
