// Run against the built UI and a disposable database. Never start the notification worker.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { DateTime } from 'luxon'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { chat } from '../server/chat.mjs'
import { local, zone } from '../server/db.mjs'
import { fixture } from '../tests/fixture.mjs'

const issues = []
const noAI = async () => {
  issues.push('手动重复待办不应调用 AI')
  throw new Error(issues.at(-1))
}
const { pool, close } = await fixture()
let server, browser, page
try {
  server = appFor(pool, {
    model: noAI,
    tagger: noAI,
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const tasks = async () => {
    const response = await fetch(url + '/api/state')
    assert.equal(response.status, 200)
    return (await response.json()).records.filter((r) => r.kind === 'task')
  }
  const pending = async () =>
    (await pool.query(`SELECT id FROM reminders WHERE status='pending' ORDER BY id`)).rows.map((r) => r.id)

  browser = await launchChrome()
  page = await browser.newPage({
    viewport: { width: 1366, height: 1160 },
    locale: 'zh-CN',
    timezoneId: zone,
  })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text())
  })
  await mkdir('.local', { recursive: true })
  await page.goto(url + '/#tasks')
  const editor = page.locator('[data-page-surface] form.editor')
  const field = (name) => editor.getByLabel(name, { exact: true })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const active = (title) =>
    page.locator('.task-row.active').filter({ has: page.getByText(title, { exact: true }) })
  const scope = (name) => editor.getByRole('radio', { name, exact: true })
  const open = async (title) => {
    await active(title).locator('.task-link').click({button:'right'})
    await page.getByRole('menuitem',{name:'编辑待办'}).click()
    await editor.waitFor()
    assert.equal(await field('标题').inputValue(), title)
  }
  const save = async () => {
    await button('保存').click()
    await editor.waitFor({ state: 'detached' })
  }
  const layout = async () => {
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished)))
    // The action footer extends one padding unit past the form; inspect its
    // controls as well as the actual scroll containers, not decorative borders.
    const overflow = await page.evaluate(() => {
      const overflow = [...document.querySelectorAll('html,[data-page-surface],.recurrence,.repeat-history[open]')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.tagName + '.' + el.className, el.clientWidth, el.scrollWidth])
      const form = document.querySelector('form.editor')
      if (!form) return overflow
      const box = form.getBoundingClientRect()
      for (const el of form.querySelectorAll(':scope > :not(.actions), .actions button')) {
        const r = el.getBoundingClientRect()
        if (r.width && (r.left < box.left - 1 || r.right > box.right + 1))
          overflow.push([el.tagName + '.' + el.className, r.left, r.right])
      }
      return overflow
    })
    assert.deepEqual(overflow, [], '页面或重复设置横向溢出 ' + overflow)
  }
  const capture = async (name) => {
    await editor.locator('.recurrence').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await layout()
    await page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled' })
  }

  const title = '每周核对纸船展物料'
  const exception = '本次改为核对蓝色纸船'
  const anchor = local().plus({ days: 1 })
  const first = anchor.toISODate()
  const postponed = anchor.plus({ days: 1 }).toISODate()
  const following = anchor.plus({ days: 7 }).toISODate()
  await button('新建待办').click()
  await field('标题').fill(title)
  await field('计划日期').fill(first)
  await field('提醒时间（北京）').fill(first + 'T09:00')
  await editor.locator('.recurrence select').selectOption('weekly')
  await editor.locator('.repeat-preview').waitFor()
  await save()
  await active(title).locator('.repeat-mark').waitFor()
  const created = await tasks()
  assert.equal(created.length, 1)
  const [original] = created
  assert.equal(original.repeatRule, 'weekly')
  assert.ok(original.seriesId && original.seriesActive)
  assert.equal(original.occurrenceDate, first)
  assert.equal(original.remindAt, first + 'T09:00')
  assert.deepEqual(await pending(), [original.reminder.id])

  // Move one instance and change both its title and clock time.
  await open(title)
  assert.ok(await scope('仅这次').isChecked())
  await field('标题').fill(exception)
  await field('计划日期').fill(postponed)
  await field('提醒时间（北京）').fill(postponed + 'T21:00')
  await save()
  await active(exception).waitFor()
  const [moved] = await tasks()
  assert.equal(moved.id, original.id)
  assert.equal(moved.occurrenceDate, first)
  assert.equal(moved.planDate, postponed)
  assert.equal(moved.remindAt, postponed + 'T21:00')
  assert.notEqual(moved.reminder.id, original.reminder.id)
  assert.deepEqual(await pending(), [moved.reminder.id])

  await button('完成' + exception).click()
  await active(title).locator('.repeat-mark').waitFor()
  await page.reload()
  await active(title).waitFor()
  const weekly = await tasks()
  assert.equal(weekly.length, 2)
  const done = weekly.find((r) => r.id === original.id)
  const next = weekly.find((r) => r.id !== original.id)
  assert.equal(done.status, 'completed')
  assert.ok(done.completedAt)
  assert.equal(done.title, exception)
  assert.equal(done.planDate, postponed)
  assert.equal(next.seriesId, original.seriesId)
  assert.equal(next.status, 'active')
  assert.equal(next.title, title)
  assert.equal(next.planDate, following)
  assert.equal(next.occurrenceDate, following)
  assert.equal(next.remindAt, following + 'T09:00')
  assert.deepEqual(await pending(), [next.reminder.id])

  await open(title)
  const history = editor.locator('details.repeat-history')
  await history.locator('summary').click()
  assert.equal(await history.locator('li').count(), 2)
  const prior = history.locator('li').filter({ hasText: '已完成' })
  assert.ok((await prior.innerText()).includes(postponed))
  assert.ok((await prior.innerText()).includes('原计划 ' + first))
  assert.equal(await prior.locator('time').last().getAttribute('datetime'), done.completedAt)
  await capture('recurring')
  await page.setViewportSize({ width: 375, height: 824 })
  await capture('recurring-mobile')
  await scope('整个系列').check()
  await editor.getByRole('combobox', { name: '状态', exact: true }).selectOption('cancelled')
  await layout()
  await save()
  const cancelled = await tasks()
  assert.equal(cancelled.length, 2)
  assert.equal(cancelled.find((r) => r.id === next.id).status, 'cancelled')
  assert.equal(cancelled.find((r) => r.id === next.id).seriesActive, false)
  assert.equal(cancelled.find((r) => r.id === done.id).completedAt, done.completedAt)
  assert.deepEqual(await pending(), [])

  // Complete early so a plan-based calculation could not pass this assertion.
  const intervalTitle = '检查纸船展台照明'
  await button('新建待办').click()
  await field('标题').fill(intervalTitle)
  await field('计划日期').fill(postponed)
  await editor.locator('.recurrence select').selectOption('after')
  await field('间隔天数').fill('3')
  await save()
  await active(intervalTitle).waitFor()
  await button('完成' + intervalTitle).click()
  await page.locator('.task-row.completed').filter({ hasText: intervalTitle }).waitFor()
  await active(intervalTitle).waitFor()
  const interval = (await tasks()).filter((r) => r.title === intervalTitle)
  assert.equal(interval.length, 2)
  const completed = interval.find((r) => r.status === 'completed')
  const upcoming = interval.find((r) => r.status === 'active')
  assert.equal(upcoming.seriesId, completed.seriesId)
  assert.equal(upcoming.repeatRule, 'after:3')
  assert.equal(
    upcoming.planDate,
    DateTime.fromISO(completed.completedAt, { zone }).plus({ days: 3 }).toISODate(),
  )
  assert.equal(upcoming.reminder, null)
  await layout()

  // One upcoming hourly task, including a same-series alarm after midnight.
  const hourlyTitle = '夜间值班记录'
  await button('新建待办').click()
  await field('标题').fill(hourlyTitle)
  await field('计划日期').fill(first)
  await field('重复').selectOption('hourly')
  assert.equal(await field('间隔小时数').inputValue(), '2')
  await editor.getByText(/请填写首次计划时间/).waitFor()
  await field('计划时间').fill('23:30')
  await field('结束日期（选填）').fill(first)
  assert.equal(await field('结束时间（北京）').inputValue(), '23:59')
  await field('结束时间（北京）').fill('19:00')
  await editor.getByText('重复结束时间不能早于计划时间。').waitFor()
  await field('结束日期（选填）').fill(postponed)
  await field('结束时间（北京）').fill('03:30')
  assert.match(await editor.locator('.repeat-preview').innerText(), /01:30/)
  assert.match(await editor.locator('.repeat-preview').innerText(), /预计共 3 次/)
  await capture('recurring-hourly-mobile')
  await page.setViewportSize({ width: 320, height: 740 })
  await layout()
  await page.setViewportSize({ width: 1366, height: 960 })
  await capture('recurring-hourly')
  await save()
  await active(hourlyTitle).waitFor()
  const hourly = (await tasks()).find((r) => r.title === hourlyTitle)
  assert.equal(hourly.repeatRule, 'hourly:2')
  assert.equal(hourly.repeatUntil, postponed + 'T03:30')
  assert.deepEqual(
    hourly.autoReminders.map((a) => a.time),
    [first + 'T23:30'],
  )
  await button('完成' + hourlyTitle).click()
  await page.locator('.task-row.completed').filter({ hasText: hourlyTitle }).waitFor()
  await open(hourlyTitle)
  assert.equal(await field('计划时间').inputValue(), '01:30')
  await scope('整个系列').check()
  assert.equal(await field('结束时间（北京）').inputValue(), '03:30')
  await field('间隔小时数').fill('3')
  await scope('仅这次').check()
  await save()
  assert.ok((await tasks()).filter((r) => r.title === hourlyTitle).every((r) => r.repeatRule === 'hourly:2'))

  const secondHourly = (await tasks()).find((r) => r.title === hourlyTitle && r.status === 'active')
  await page.goto(url + '/#task/' + secondHourly.id)
  const details = page.locator('.recurrence-wrap')
  await details.getByRole('radio', { name: '整个系列' }).check()
  await details.getByLabel('间隔小时数').fill('3')
  await details.getByLabel('结束时间（北京）').fill('04:30')
  assert.match(await details.locator('.repeat-preview').innerText(), /04:30/)
  await layout()
  await button('保存重复设置').click()
  await button('保存重复设置').waitFor({ state: 'detached' })
  const changed = (await tasks()).find((r) => r.id === secondHourly.id)
  assert.equal(changed.repeatRule, 'hourly:3')
  assert.equal(changed.repeatUntil, postponed + 'T04:30')
  assert.equal((await tasks()).find((r) => r.id === hourly.id).repeatRule, 'hourly:2')

  // Check the real approval UI. Inject only the model response into the isolated app.
  const propose = async (text, op, targetId, changes) => {
    const turn = await chat(pool, { text }, async () => ({
      summary: '请核对新的安排',
      actions: [{ kind: 'task', op, targetId, changes, evidence: text, dependsOn: null }],
    }))
    assert.equal(turn.status, 'ready', turn.error)
    await page.goto(url + '/#chat')
    await page.reload()
    const card = page.locator('.proposal.pending')
    await card.waitFor()
    await layout()
    return card.innerText()
  }
  const prompt = '从明天起每天早上九点提醒我校对目录'
  const creation = await propose(prompt, 'create', null, {
    title: '校对目录',
    repeatRule: 'daily',
    remindAt: first + 'T09:00',
  })
  assert.match(creation, /重复规则/)
  assert.match(creation, /每天/)
  assert.ok(creation.includes(first))
  assert.equal(
    (await tasks()).some((r) => r.title === '校对目录'),
    false,
  )
  await button('批准').click()
  await page.locator('.proposal.pending').waitFor({ state: 'detached' })
  const target = (await tasks()).find((r) => r.title === '校对目录')
  assert.equal(target.repeatRule, 'daily')
  const cancellation = await propose('取消「校对目录」整个系列', 'cancel', target.id, {
    repeatScope: 'series',
  })
  assert.match(cancellation, /及后续待办/)
  await button('拒绝').click()
  await page.locator('.proposal.rejected').waitFor()
  assert.deepEqual(
    (await tasks()).find((r) => r.id === target.id),
    target,
  )
  const intervalCard = await propose('从今天到明天，每隔两小时提醒我报工记录', 'create', null, {
    title: '报工记录',
    repeatRule: 'hourly:2',
  })
  assert.match(intervalCard, /每 2 小时/)
  assert.match(intervalCard, /重复至/)
  assert.match(intervalCard, /预计共 \d+ 次/)
  assert.ok(intervalCard.includes(first + ' 23:59'))
  await button('批准').click()
  await page.locator('.proposal.pending').waitFor({ state: 'detached' })
  const reports = (await tasks()).filter((r) => r.title === '报工记录')
  assert.equal(reports.length, 1)
  assert.equal(reports[0].repeatUntil, first + 'T23:59')
  assert.equal(reports[0].reminder.status, 'pending')
  assert.deepEqual(reports[0].autoReminders, [])
  assert.deepEqual(issues, [])
  console.log('Chrome 重复待办验收通过。仅这次改期至', moved.remindAt, '下次仍为', next.remindAt)
  console.log('取消整个系列保留完成历史。完成后间隔 3 天的下次计划日期为', upcoming.planDate)
} catch (error) {
  if (page)
    console.error(
      await page
        .locator('body')
        .innerText({ timeout: 1000 })
        .catch(() => ''),
      issues,
    )
  throw error
} finally {
  try {
    await browser?.close()
  } finally {
    try {
      await server?.[Symbol.asyncDispose]()
    } finally {
      await close()
    }
  }
}
