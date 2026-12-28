// Exercise the real manual API, observation logic and UI in a disposable database.
// No worker is started. AI calls triggered by the UI fail this test.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { chat } from '../server/chat.mjs'
import { local } from '../server/db.mjs'
import { nextChineseWorkday } from '../shared/holidays.mjs'
import { fixture } from '../tests/fixture.mjs'

const issues = []
const unexpected = async () => {
  issues.push('观察建议不应调用 AI')
  throw new Error(issues.at(-1))
}
const { pool, close } = await fixture()
const live = process.env.LIVE_CODEX === '1'
async function askAboutEnglish() {
  const turn = await chat(pool, {
    text: '根据我已确认的偏好，工作日几点学英语比较好？如果没有确认过相关偏好就说没有，不要根据具体待办猜测。只需简短回答，不要创建或修改任何记录。',
    selection: { model: null, effort: 'low' },
  })
  assert.equal(turn.status, 'ready', turn.error)
  assert.equal((await pool.query('SELECT id FROM proposals')).rowCount, 0)
  console.log(turn.summary)
  return turn.summary.replace(/\s/g, '')
}
let server, browser, page
try {
  server = appFor(pool, {
    model: unexpected,
    tagger: unexpected,
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const api = async (path, payload) => {
    const response = await fetch(
      url + '/api/' + path,
      payload && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify(payload),
      },
    )
    const result = await response.json()
    assert.ok(response.ok, result.error)
    return result
  }
  const state = () => api('state')
  const tasks = (data) => data.records.filter((r) => r.kind === 'task')
  const memories = (data) => data.records.filter((r) => r.kind === 'memory')
  const reminders = async () => (await pool.query('SELECT * FROM reminders ORDER BY id')).rows
  const names = ['学英语 第1课', '学英语 第2课', '学英语 第3课']
  let date = local().toISODate()
  for (const title of names) {
    date = nextChineseWorkday(date)
    assert.ok(date)
    const { record } = await api('records', {
      kind: 'task',
      op: 'create',
      changes: { title, planDate: date, remindAt: date + 'T09:00' },
    })
    assert.equal((await state()).observations.pending.length, 0)
    await api('records', {
      kind: 'task',
      op: 'update',
      id: record.id,
      version: record.version,
      changes: { remindAt: date + 'T20:00' },
    })
  }
  const before = await state()
  const schedules = await reminders()
  assert.equal(tasks(before).length, 3)
  assert.equal(schedules.filter((r) => r.status === 'pending').length, 3)
  assert.equal(schedules.filter((r) => r.status === 'void').length, 3)
  assert.equal(before.observations.pending.length, 1)
  const suggestion = before.observations.pending[0]
  assert.equal(suggestion.topic, '英语学习')
  assert.equal(suggestion.scope, '工作日')
  assert.equal(suggestion.time, '20:00')
  assert.match(suggestion.title, /晚上八点|20:00/)
  assert.deepEqual(
    suggestion.evidence.map((e) => e.targetId).sort(),
    tasks(before)
      .map((t) => t.id)
      .sort(),
  )
  assert.equal(before.observations.ignored.length, 0)
  assert.deepEqual(memories(before), [])
  if (live) assert.match(await askAboutEnglish(), /没有|暂无|还没|未.*确认|没找到|尚无/)

  browser = await launchChrome()
  page = await browser.newPage({
    viewport: { width: 1366, height: 870 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') issues.push(msg.text())
  })
  await mkdir('.local', { recursive: true })
  const shot = (name) =>
    page.screenshot({ path: '.local/' + name + '.png', fullPage: true, animations: 'disabled' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const checkLayout = async () => {
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          Array.from(document.querySelectorAll('[data-page-surface]')).every((d) => d.scrollWidth <= d.clientWidth),
      ),
      '页面或弹窗出现横向溢出',
    )
  }
  const pending = page.locator('.observation.pending')
  const ignored = page.locator('.observation.ignored')
  const checkEvidence = async (container) => {
    const evidence = container.locator('.observation-evidence')
    await evidence.waitFor()
    for (const name of names) {
      const source = evidence.getByRole('button', { name: '查看待办 ' + name, exact: true })
      await source.waitFor()
    }
    const times = await evidence.locator('time').allInnerTexts()
    for (const time of ['09:00', '20:00'])
      assert.equal(times.filter((value) => value.includes(time)).length, 3, JSON.stringify(times))
  }

  await page.goto(url + '/#memory')
  await pending.waitFor()
  assert.match(await pending.innerText(), /英语学习/)
  assert.equal(await pending.locator('h3').innerText(), suggestion.title)
  await button('查看依据').click()
  await checkEvidence(pending)
  await checkLayout()
  await shot('observations')
  await page.setViewportSize({ width: 375, height: 800 })
  await checkLayout()
  await checkEvidence(pending)
  await shot('observations-mobile')

  // Verify that evidence points to the original editable record.
  await button('查看待办 ' + names[0]).click()
  const taskDetail = page.locator('main.page-task')
  await taskDetail.waitFor()
  assert.equal(await taskDetail.getByLabel('待办标题', {exact:true}).inputValue(),names[0])
  assert.match(await taskDetail.locator('#task-remind-at, input[type="datetime-local"]').first().inputValue(), /T20:00$/)
  await checkLayout()
  await page.goBack()
  await taskDetail.waitFor({state:'detached'})
  const dialog = page.locator('[data-page-surface]')

  await button('忽略').click()
  await pending.waitFor({ state: 'detached' })
  await page.reload()
  const toggle = page.locator('.observation-ignored-toggle')
  await toggle.waitFor()
  assert.equal(await pending.count(), 0)
  const dismissed = await state()
  assert.equal(dismissed.observations.ignored.length, 1)
  assert.equal(dismissed.observations.pending.length, 0)
  assert.deepEqual(memories(dismissed), [])
  await toggle.click()
  await ignored.waitFor()
  await checkLayout()
  await button('恢复建议').click()
  await pending.waitFor()
  const restored = await state()
  assert.equal(restored.observations.pending.length, 1)
  assert.equal(restored.observations.ignored.length, 0)
  assert.deepEqual(memories(restored), [])

  await button('确认记住').click()
  const row = page.locator('.mem-item-card')
  await row.waitFor()
  await page.reload()
  await row.waitFor()
  assert.equal(await row.count(), 1)
  assert.equal(await pending.count(), 0)
  assert.match(await row.innerText(), /正式偏好/)
  await row.click()
  await dialog.waitFor()
  await checkEvidence(dialog)
  await checkLayout()
  const after = await state()
  const saved = memories(after)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].status, 'confirmed')
  assert.equal(saved[0].title, suggestion.title)
  assert.equal(saved[0].scope, suggestion.scope)
  assert.deepEqual(saved[0].tags.toSorted(), suggestion.tags.toSorted())
  assert.deepEqual(
    after.observations.sources[saved[0].id].map((e) => e.id),
    suggestion.evidence.map((e) => e.id),
  )
  assert.equal(after.observations.pending.length, 0)
  assert.equal(after.observations.ignored.length, 0)
  if (live) {
    assert.match(await askAboutEnglish(), /晚上?[八8]点|20[:：]00|20点/)
    assert.deepEqual(tasks(await state()), tasks(before))
  }
  assert.deepEqual(tasks(after), tasks(before))
  assert.deepEqual(await reminders(), schedules)
  assert.deepEqual(issues, [])
  console.log(
    '观察建议浏览器验收通过。三条独立调整、来源核对、忽略与恢复、确认偏好、详情回查及 375px 布局均符合预期。',
  )
  console.log('保留 3 条原待办与原提醒计划。已确认的记忆为', saved[0].title)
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
