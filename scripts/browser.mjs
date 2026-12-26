import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { local } from '../server/db.mjs'
import { CodexError } from '../server/codex.mjs'
const live = process.env.LIVE_CODEX === '1'
const { pool, close } = await fixture()
// Completion timestamps use the database's real day. Keep reminders in the future even on evening runs.
const now = local()
const reminderDay = now.plus({ days: now.hour >= 19 ? 1 : 0 }).toISODate()
const noteQuestion = '介绍一下我记录的色卡教程'
let noteAttempts = 0
const fake = async ({ text, records }) => {
  if (text === '模拟超时') throw new CodexError('timeout')
  if (text === noteQuestion) {
    if (!noteAttempts++) throw new CodexError('invalid', 'agy')
    return { summary: '色卡教程的第一步是准备蓝色卡片。', actions: [] }
  }
  const action = { kind: 'project', targetId: null, dependsOn: null, op: 'create', evidence: text }
  if (text.includes('麦当劳'))
    return {
      summary: '建议添加待办，并在今晚八点提醒你。',
      actions: [
        { ...action, kind: 'task', changes: { title: '去吃麦当劳', remindAt: reminderDay + 'T20:00' } },
      ],
    }
  return {
    summary: '建议先创建新项目，再取消旧项目。',
    actions: [
      { ...action, changes: { title: '新项目' } },
      {
        ...action,
        op: 'cancel',
        dependsOn: 0,
        targetId: records.find((r) => r.title === '旧项目').id,
        changes: {},
      },
    ],
  }
}
const server = appFor(pool, {
  clock: () => now,
  model: live ? undefined : fake,
  permissions: async () => ({ status: 'granted' }),
}).listen(0, '127.0.0.1')
await once(server, 'listening')
let browser, page
try {
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1366, height: 870 } })
  const issues = []
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text())
  })
  await useCachedWeather(page)
  page.setDefaultTimeout(5000)
  const url = 'http://127.0.0.1:' + server.address().port
  const state = () => fetch(url + '/api/state').then((r) => r.json())
  const shot = (name) =>
    page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled', fullPage: true })
  const label = (name) => page.getByLabel(name, { exact: true })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const nav = async name => {
    const menu=page.locator('.app-library')
    const link=page.locator('.dock').getByRole('link',{name,exact:true})
    if(!(await menu.isVisible()) && await link.isVisible())return link.click()
    if(!(await menu.isVisible()))await click('更多功能')
    await menu.getByRole('link',{name,exact:true}).click()
  }
  const click = async (name) => button(name).first().click()
  const wait = async (name) =>
    page
      .getByText(name, { exact: true })
      .first()
      .waitFor({ timeout: live ? 75000 : 4500 })
  const save = async () => {
    await click('保存')
    await page.locator('[data-page-surface]').waitFor({ state: 'detached' })
  }
  const quick = async (value) => {
    await label('快速添加待办').fill(value)
    await label('快速添加待办').press('Enter')
    await wait(value)
  }
  await page.goto(url)
  await click('更多功能')
  await click('新建项目')
  await label('项目名称').fill('旧项目')
  await label('目标').fill('为月湾小镇筹备春季纸船展')
  await save()
  await click('更多功能')
  await click('旧项目')
  await click('添加里程碑')
  await label('标题').fill('布展完成')
  await save()
  await quick('折一只蓝色的纸船')
  await shot('project')
  await nav('今天')
  await page.locator('.overview').waitFor()
  await quick('去文具店买彩纸')
  await quick('整理明信片')
  await click('完成整理明信片')
  await page.locator('.finished').waitFor()
  await page.getByText('去文具店买彩纸', { exact: true }).click()
  await label('截止日期').fill(now.plus({ days: 1 }).toISODate())
  await label('提醒时间（北京）').fill(reminderDay + 'T21:30')
  await click('保存提醒')
  await button('保存提醒').waitFor({ state: 'detached' })
  await nav('今天')
  await page.locator('.alarm').first().waitFor()
  await shot('filled')
  await nav('待办')
  await click('无计划')
  await wait('折一只蓝色的纸船')
  await page.getByText('折一只蓝色的纸船', { exact: true }).click()
  await click('移入回收站')
  await page.locator('.task-detail-page').waitFor({ state: 'detached' })
  await nav('回收站')
  await click('永久删除')
  await click('取消并返回')
  await click('恢复')
  await wait('回收站是空的')
  await wait('已取消的事项仍可在原页面找到。')
  const restored = await pool.query('SELECT status, "deletedAt" FROM tasks WHERE title=$1', ['折一只蓝色的纸船'])
  assert.deepEqual(restored.rows, [{status:'active',deletedAt:null}])
  await nav('记忆')
  for (const [text, tags] of [
    ['出门优先住在地铁站附近', '交通，住宿，旅游'],
    ['出游多留点预算给吃饭', '出游，预算，餐饮'],
  ]) {
    await click('新建记忆')
    await label('记忆内容').fill(text)
    await page.getByPlaceholder('例如 旅游，住宿').fill(tags)
    await save()
  }
  await click('#旅游 2')
  assert.equal(await page.locator('.mem-item-card').count(), 2)
  await shot('memory')
  await nav('今天')
  await page.locator('.overview').waitFor()
  const meal = (now.hour >= 19 ? '明晚' : '今晚') + '八点提醒我去吃麦当劳'
  await label('对话输入').fill(meal)
  await click('发送')
  await wait('待确认')
  assert.equal((await state()).records.filter((r) => r.title.includes('麦当劳')).length, 0)
  await shot('proposal')
  await click('批准')
  await wait('已执行')
  const food = (await state()).records.filter((r) => r.title.includes('麦当劳'))
  assert.equal(food.length, 1)
  assert.equal(food[0].remindAt, reminderDay + 'T20:00')
  await label('对话输入').fill('取消旧项目并创建新项目')
  await label('对话输入').press('Enter')
  await wait('取消项目')
  await shot('switch')
  if (live) await click('两项一起批准')
  else {
    await page
      .locator('.proposal')
      .filter({ hasText: '取消项目' })
      .getByRole('button', { name: '批准', exact: true })
      .click()
    await wait('等待关联审批')
    await click('批准')
  }
  await page.locator('.executed.proposal').nth(2).waitFor()
  const projects = (await state()).records.filter((r) => r.kind === 'project')
  assert.equal(projects.find((r) => r.title === '旧项目').status, 'cancelled')
  assert.equal(projects.find((r) => r.title !== '旧项目').status, 'active')
  await nav('操作记录')
  await page.locator('.history-row .record').first().click()
  await page.getByText(/操作回执审计/).waitFor()
  await page.locator('.soul-page-back').click()
  await shot('history')
  if (!live) {
    await nav('对话')
    await label('对话输入').fill('模拟超时')
    await click('发送')
    await wait('重新生成提案')
    assert.equal(await label('对话输入').inputValue(), '模拟超时')
    await label('对话输入').fill(noteQuestion)
    await click('发送')
    await wait('重新生成回答')
    const error = await page.locator('.turn').filter({ hasText: noteQuestion }).locator('.warning').innerText()
    assert.match(error, /未返回完整回答/)
    assert.doesNotMatch(error, /提案/)
    await click('重新生成回答')
    await wait('色卡教程的第一步是准备蓝色卡片。')
    assert.equal(noteAttempts, 2)
    assert.equal(await label('对话输入').inputValue(), '')
  }
  await page.setViewportSize({ width: 375, height: 800 })
  await click('更多功能')
  await nav('今天')
  await page.locator('.overview').waitFor()
  await page.locator('.overview').waitFor()
  await shot('phone')
  await page.locator('.task-row').first().locator('.task-link').click()
  await page.locator('.task-detail-page').waitFor()
  await shot('task-detail-mobile')
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth === innerWidth &&
        document.querySelector('.task-detail-page').scrollWidth ===
          document.querySelector('.task-detail-page').clientWidth,
    ),
  )
  assert.deepEqual(issues, [])
  console.log(
    'Chrome 浏览器验收通过',
    live ? '真实 Codex' : '测试提案',
    food[0].remindAt,
    projects.map((p) => p.status),
  )
} catch (e) {
  if (page) {
    console.log(
      await page
        .locator('body')
        .innerText({ timeout: 2000 })
        .catch(() => ''),
    )
    await page.screenshot({ path: '.local/problem.png' }).catch(() => {})
  }
  throw e
} finally {
  await browser?.close()
  server.close()
  await close()
}
