// Browser check with a disposable workspace, real Web Audio and no external notifications.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { engine, launchUiBrowser } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { local, tx } from '../server/db.mjs'
import { manageMeeting } from '../server/meetings.mjs'
import { createNotificationDispatcher, updateNotificationSettings } from '../server/notification-channels.mjs'
import { mutate } from '../server/store.mjs'
import { tick } from '../server/worker.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const app = appFor(pool, {
  permissions: async () => ({ status: 'denied' }),
  listModels: async () => [],
  model: async ({ text }) => ({
    summary: '请确认新增待办',
    actions: ['插花', '修剪花枝', '清洗花瓶'].map((title) => ({
      kind: 'task',
      op: 'create',
      targetId: null,
      changes: { title },
      evidence: text,
      dependsOn: null,
    })),
  }),
})
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  browser = await launchUiBrowser()
  const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  // Observe clips scheduled on the audio device without replacing the audio engine.
  await page.addInitScript(() => {
    window.clips = []
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.ended = new Promise((resolve) =>
        this.addEventListener('ended', () => resolve(true), { once: true }),
      )
      const result = start.apply(this, args)
      if (this.buffer) window.clips.push(Math.round(this.buffer.duration * 1000))
      return result
    }
  })
  const clips = () => page.evaluate(() => window.clips.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const nextSound = () => page.waitForFunction(() => window.clips.length > 0)
  const base = 'http://127.0.0.1:' + server.address().port
  await page.goto(base)
  await page.locator('.clock-face').waitFor()
  assert.deepEqual(await clips(), [], '打开页面应保持安静')
  await button('外观').click()
  await nextSound()
  const [tap] = await clips()
  assert.ok(tap > 0 && tap < 90, '按钮轻触音')
  await page.evaluate(() => window.ended)
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: '待办', exact: true }).click()
  await page.locator('.page-tasks').waitFor()
  await nextSound()
  assert.deepEqual(await clips(), [tap], '导航只响一次')
  const quick = page.getByLabel('快速添加待办')
  await quick.pressSequentially('买花')
  assert.deepEqual(await clips(), [], '输入文字不发声')
  await quick.press('Enter')
  const complete = button('完成买花')
  const reopen = button('重新开启买花')
  await complete.waitFor()
  const created = await clips()
  assert.ok(created.length === 1 && created[0] > tap, '新建待办有确认音')
  await complete.click()
  await reopen.waitFor()
  const finished = await clips()
  assert.ok(finished.length === 1 && finished[0] > created[0], '完成后只有一个上行提示')
  await reopen.click()
  await complete.waitFor()
  const reopened = await clips()
  assert.ok(reopened.length === 1 && reopened[0] !== finished[0] && reopened[0] > tap)
  await page.locator('.task-link').click()
  await page.getByLabel('待办标题', { exact: true }).waitFor()
  const subtask = page.getByLabel('添加子步骤')
  await subtask.fill('准备花瓶')
  await subtask.press('Enter')
  await button('完成子步骤 准备花瓶').waitFor()
  await clips()
  await button('完成子步骤 准备花瓶').click()
  await button('取消完成子步骤 准备花瓶').waitFor()
  const step = await clips()
  assert.ok(step.length === 1 && step[0] > tap && step[0] < finished[0], '子步骤有较短的确认音')
  await page.locator('#task-remind-at').fill(local().plus({ days: 1 }).toFormat("yyyy-MM-dd'T'HH:mm"))
  await button('保存提醒').click()
  await button('取消提醒').waitFor()
  const scheduled = await clips()
  assert.ok(scheduled.length === 1 && scheduled[0] > tap && scheduled[0] !== created[0], '设置提醒只响一声')
  await button('取消提醒').click()
  await button('取消提醒').waitFor({ state: 'detached' })
  const unscheduled = await clips()
  assert.ok(
    unscheduled.length === 1 && unscheduled[0] > tap && unscheduled[0] !== scheduled[0],
    '取消提醒有独立的反馈',
  )
  await button('已取消').click()
  await reopen.waitFor()
  const cancelled = await clips()
  assert.ok(cancelled.length === 1 && cancelled[0] !== reopened[0] && cancelled[0] > tap)
  await page.route(
    '**/api/records',
    (route) => route.fulfill({ status: 409, json: { error: '待办已变更' } }),
    { times: 1 },
  )
  await reopen.click()
  await page.getByText('待办已变更').waitFor()
  assert.deepEqual(await clips(), [], '失败写入不响成功提示')
  async function soundPanel() {
    await button('外观').click()
    await button('音效').click()
    await page.getByRole('heading', { name: '音效' }).waitFor()
    await clips()
  }
  const toggle = (name) => page.getByRole('switch', { name, exact: true })
  const volume = page.getByRole('slider', { name: '音效音量' })
  await soundPanel()
  // Opening the panel queues tap feedback on a timer so a write can claim it.
  // Separate that gesture from the preview, before installing the virtual clock.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)))
  assert.ok(
    (await clips()).every((ms) => ms === tap),
    '进入音效面板只触发轻触音',
  )
  await button('试听到点提醒').click()
  await nextSound()
  const preview = await clips()
  assert.ok(
    preview.length === 1 && preview[0] > 1000,
    '试听能单独播放提醒铃声，实际时长（ms）' + JSON.stringify(preview),
  )
  await volume.press('ArrowLeft')
  assert.equal(await volume.inputValue(), '54')
  await toggle('点击反馈').click()
  await toggle('网页音效').click()
  await button('完成').click()
  await page.reload()
  await soundPanel()
  assert.equal(await volume.inputValue(), '54')
  assert.equal(await toggle('网页音效').isChecked(), false)
  assert.equal(await toggle('点击反馈').isChecked(), false)
  assert.equal(await button('试听到点提醒').isDisabled(), true)
  await button('完成').click()
  await reopen.click()
  await complete.waitFor()
  assert.deepEqual(await clips(), [], '关闭网页音效后导航和保存均不发声')
  await soundPanel()
  await toggle('网页音效').click()
  await button('完成').click()
  await complete.click()
  await reopen.waitFor()
  assert.deepEqual(await clips(), finished, '关闭点击反馈仍可独立听到任务完成音')
  await button('撤回').last().click()
  await complete.waitFor()
  assert.deepEqual(await clips(), reopened, '撤回操作有恢复音')
  await complete.click()
  await reopen.waitFor()
  await clips()
  await page.goto(base + '/#focus')
  await button('开始专注').click()
  await button('暂停').waitFor()
  const start = await clips()
  assert.ok(start.length === 1 && start[0] > tap)
  await button('暂停').click()
  await button('继续').waitFor()
  const pause = await clips()
  assert.ok(pause.length === 1 && pause[0] !== start[0])
  await button('继续').click()
  await button('暂停').waitFor()
  assert.deepEqual(await clips(), start)
  const { focus } = await (await page.request.get(base + '/api/state')).json()
  const failed = createNotificationDispatcher(pool, {
    macosSend: async () => {
      throw new Error('模拟未授权')
    },
  })
  assert.equal((await tick(pool, failed, new Date(focus.active.phaseEndsAt))).status, 'failed')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await button('进入休息').waitFor()
  await nextSound()
  const phase = await clips()
  assert.ok(phase.length === 1 && phase[0] > 1000 && phase[0] !== preview[0], '番茄钟到点和待办使用不同铃声')
  // Relaxed focus keeps settlement inside the expandable timer.
  await button('展开专注面板').click()
  await button('结束并结算').click()
  await page.locator('.focus-review-form').waitFor()
  assert.deepEqual(await clips(), finished)
  await button('仅保留时长，暂不写记录').click()
  // Advance the real worker with a fake macOS boundary. A failed local
  // delivery may ring once. Success and uncertain delivery stay silent.
  await page.getByRole('link', { name: '待办', exact: true }).click()
  await page.locator('.page-tasks').waitFor()
  const at = local().plus({ minutes: 2 }).startOf('minute')
  async function due(status) {
    const title = '投递 ' + status
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'task',
        op: 'create',
        changes: { title, remindAt: at.toFormat("yyyy-MM-dd'T'HH:mm") },
      }),
    )
    const dispatch = createNotificationDispatcher(pool, {
      macosSend: async () => {
        if (status !== 'sent')
          throw Object.assign(new Error('测试未送达'), { deliveryUnknown: status === 'unknown' })
        return { delivered: true }
      },
    })
    assert.equal((await tick(pool, dispatch, at.toJSDate())).status, status)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await button('完成' + title).waitFor()
  }
  await due('failed')
  await nextSound()
  assert.deepEqual(await clips(), preview)
  await due('sent')
  await due('unknown')
  assert.deepEqual(await clips(), [], '送达、未核实和再次刷新都不补响')
  await tx(pool, (db) =>
    updateNotificationSettings(db, {
      quietHoursEnabled: true,
      quietStart: at.minus({ minutes: 1 }).toFormat('HH:mm'),
      quietEnd: at.plus({ minutes: 1 }).toFormat('HH:mm'),
    }),
  )
  await due('skipped')
  assert.deepEqual(await clips(), [], '免打扰时段内不会补响')
  await tx(pool, (db) => updateNotificationSettings(db, { quietHoursEnabled: false }))
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'create',
      changes: { title: '录音免打扰测试', consentConfirmed: true, status: 'recording' },
    }),
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.locator('.recording-status').waitFor()
  await reopen.click()
  await complete.waitFor()
  assert.deepEqual(await clips(), [], '会议录制中不打扰麦克风')
  await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'update',
      id: meeting.id,
      version: meeting.version,
      changes: { status: 'completed' },
    }),
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.locator('.recording-status').waitFor({ state: 'detached' })
  await complete.click()
  await reopen.waitFor()
  assert.deepEqual(await clips(), finished, '会议结束后恢复之前的设置')
  await page.goto(base + '/#chat')
  await page.getByLabel('对话输入', { exact: true }).fill('添加待办，插花、修剪花枝和清洗花瓶')
  await button('发送').click()
  await button('批准').first().waitFor()
  assert.deepEqual(await clips(), [], '生成提案不会播放已保存提示')
  await button('批准').first().click()
  await page.locator('.proposal .badge.executed').waitFor()
  assert.deepEqual(await clips(), created, '批准新增待办与手动新增的提示一致')
  await page.locator('.proposal input[type=checkbox]:enabled').first().check()
  await page.locator('.proposal input[type=checkbox]:enabled').last().check()
  await button('批量批准').click()
  await button('确认批准').click()
  await page.locator('.proposal .badge.executed').nth(2).waitFor()
  assert.equal((await clips()).length, 1, '批量批准只播放一声确认')
  await page.clock.install({ time: new Date('2026-06-08T13:59:40+08:00') })
  await page.goto(base)
  await page.locator('.clock-face').waitFor()
  await soundPanel()
  await button('试听任务与操作').click()
  await nextSound()
  await clips()
  await page.keyboard.press('Escape')
  await page.clock.pauseAt(new Date('2026-06-08T13:59:58+08:00'))
  await page.clock.runFor(2050)
  const hour = await clips()
  assert.ok(hour.length === 1 && hour[0] > 500, '整点只播放一次报时')
  await page.clock.fastForward(3605000)
  assert.deepEqual(await clips(), [], '休眠跨过整点不补报')
  await soundPanel()
  await button('秒针').click()
  await button('完成').click()
  await page.clock.runFor(2010)
  const seconds = await clips()
  assert.ok(seconds.length === 2 && seconds.every((ms) => ms < 60), '秒针与真实秒数对齐')
  await page.getByRole('link', { name: '待办', exact: true }).click()
  await page.locator('.page-tasks').waitFor()
  await page.clock.runFor(2010)
  assert.deepEqual(await clips(), [], '离开首页停止秒针声')
  await page.clock.resume()
  await page.addInitScript(() => {
    Object.defineProperty(window, 'AudioContext', { value: undefined })
    Object.defineProperty(window, 'webkitAudioContext', { value: undefined })
  })
  await page.reload()
  await reopen.click()
  await complete.waitFor()
  assert.deepEqual(await clips(), [], '设备不支持 Web Audio 也能正常操作')
  await soundPanel()
  assert.equal(await button('试听到点提醒').isDisabled(), true, '没有音频设备时不显示可用的试听按钮')
  assert.deepEqual(errors, [])
  console.log(engine + ' 网页音效检查通过')
} finally {
  await browser?.close()
  await server[Symbol.asyncDispose]()
  await app.locals.closeAgents()
  await close()
}
