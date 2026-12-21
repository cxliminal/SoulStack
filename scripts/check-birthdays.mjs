// Run only against the existing client bundle and an ephemeral test database.
// No worker, local notification helper, user profile or live model is started.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { local, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { nextBirthday, parseContactDate } from '../shared/contact-dates.mjs'
import { defaultAlerts, alertLabel } from '../shared/person-fields.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const issues = []
const unexpected = async () => {
  issues.push('生日提醒不应请求模型')
  throw new Error(issues.at(-1))
}
const desktop = { width: 1366, height: 940 }
const phone = { width: 375, height: 812 }
const compact = { width: 320, height: 700 }
const now = local()
const solar = (days) => now.plus({ days }).toFormat('M月d日')
const individual = [
  { days: 3, time: '11:30' },
  { days: 0, time: '09:15' },
]
const examples = [
  ['林舟', '风铃画社', solar(14)],
  ['闻冬', '山川书店', solar(21), individual],
  ['江禾', '白露设计', solar(32), []],
  ['周予', '知行工作室', '农历正月初五'],
  ['季澄', '月光剧社', '农历八月十五', null],
  ['苏叶', '南风茶室', '农历腊月初八'],
]
let server, browser, page
try {
  await tx(pool, async (db) => {
    for (const [title, organization, value, alerts] of examples) {
      const birthday = { name: '生日', value, type: 'birthday' }
      if (alerts !== undefined) birthday.alerts = alerts
      await mutate(db, {
        kind: 'person',
        op: 'create',
        changes: { title, organization, customFields: [birthday] },
      })
    }
  })
  server = appFor(pool, {
    model: unexpected,
    tagger: unexpected,
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const state = async () => {
    const response = await fetch(url + '/api/state')
    assert.equal(response.status, 200)
    return response.json()
  }
  const initial = await state()
  const person = (s, title) => s.records.find((r) => r.kind === 'person' && r.title === title)
  const birthday = (s, title) => s.birthdays.find((b) => b.personId === person(s, title).id)
  const settingsReceipts = (s) => s.receipts.filter((r) => r.kind === 'birthdaySettings')
  const verify = (s, alerts, version) => {
    assert.deepEqual(s.birthdayDefaults, alerts)
    assert.equal(s.birthdaySettings.version, initial.birthdaySettings.version + version)
    assert.equal(settingsReceipts(s).length, version)
    assert.equal(s.birthdays.length, examples.length)
    const dates = s.birthdays.map((b) => b.nextBirthday)
    assert.deepEqual(dates, [...dates].sort())
    for (const [title, , value, override] of examples) {
      const p = person(s, title),
        field = p.customFields[0],
        entry = birthday(s, title)
      assert.equal(entry.nextBirthday, nextBirthday(parseContactDate(value), s.today), title)
      assert.equal(field.useDefault, override == null, title)
      assert.deepEqual(field.alerts, override ?? alerts, title)
      if (override != null) {
        assert.deepEqual(p, person(initial, title), title)
        assert.deepEqual(entry, birthday(initial, title), title)
      } else {
        assert.equal(p.version, person(initial, title).version + version, title)
      }
      if (!field.alerts.length) {
        assert.equal(entry.nextAlert, null, title)
        assert.deepEqual(entry.upcoming, [], title)
      }
    }
    if (alerts.length) {
      // The first contact has enough lead time for every configured event.
      const day = now.plus({ days: 14 })
      const upcoming = alerts.map(({ days, time }) => ({
        days,
        time: day.minus({ days }).toISODate() + 'T' + time,
      }))
      assert.deepEqual(birthday(s, '林舟').upcoming, upcoming)
      assert.equal(birthday(s, '林舟').nextAlert, upcoming[0].time)
    }
    assert.equal(birthday(s, '闻冬').nextAlert, now.plus({ days: 18 }).toISODate() + 'T11:30')
  }
  verify(initial, defaultAlerts, 0)
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: desktop, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  page.setDefaultTimeout(5500)
  page.on('pageerror', (err) => issues.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') issues.push(msg.text())
  })
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const list = page.locator('.soul-page-shell[aria-label="生日提醒与农历纪念日中心"]'),
    settings = page.locator('.soul-page-shell[aria-label="默认生日提醒策略"]'),
    receipt = page.locator('main.page-receipt')
  const rows = list.locator('.birthday-item')
  const row = (title) => rows.filter({ hasText: title })
  const input = (name) => settings.getByLabel(name, { exact: true })
  const search = list.getByLabel('搜索生日')
  const layout = async () => {
    const errors = await page.evaluate(() => {
      const selectors =
        'html,main,[data-page-surface],.dialog-body,.birthday-settings,.birthday-list,.birthday-item,.birthday-copy,.birthday-alerts,.birthday-alert-list,.birthday-alert,.birthday-summary,.people-toolbar,.delta'
      const over = [...document.querySelectorAll(selectors)]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className || el.tagName, el.scrollWidth, el.clientWidth])
      for (const el of document.querySelectorAll('[data-page-surface] input,[data-page-surface] button')) {
        const { left, right } = el.getBoundingClientRect()
        if (left < -1 || right > innerWidth + 1)
          over.push([el.outerHTML.slice(0, 70), left, right, innerWidth])
      }
      return over
    })
    assert.deepEqual(errors, [], '横向溢出 ' + page.viewportSize().width + 'px ' + JSON.stringify(errors))
  }
  const shot = async (name) => {
    await layout()
    await page.mouse.move(2, 2)
    await page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled' })
  }
  const openEditor = async () => {
    await button('修改默认', list).click()
    await settings.waitFor()
    await layout()
  }
  const save = async (expected, version) => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) => res.url() === url + '/api/birthday-settings' && res.request().method() === 'POST',
      ),
      button('保存默认提醒', settings).click(),
    ])
    assert.equal(response.status(), 200)
    await list.waitFor()
    assert.equal(await list.locator('.birthday-settings p').innerText(), alertLabel(expected))
    const saved = await state()
    verify(saved, expected, version)
    const latest = settingsReceipts(saved)[0]
    assert.equal(latest.actor, 'manual')
    assert.equal(latest.op, 'update')
    assert.equal(latest.targetId, saved.birthdaySettings.id)
    assert.equal(latest.id, (await response.json()).receipt.id)
    return saved
  }
  await page.goto(url + '/#people')
  const trigger = page.getByRole('button', { name: /^生日提醒/ })
  assert.equal(await trigger.locator('.count').innerText(), String(examples.length))
  await trigger.click()
  await list.waitFor()
  assert.equal(await rows.count(), examples.length)
  const order = initial.birthdays.map((b) => initial.records.find((r) => r.id === b.personId).title)
  for (const [index, title] of order.entries()) {
    const entry = birthday(initial, title)
    const text = await rows.nth(index).innerText()
    assert.ok(text.includes(title) && text.includes(person(initial, title).customFields[0].value))
    assert.ok(text.includes('下次生日 ' + entry.nextBirthday))
    assert.ok(text.includes(entry.nextAlert ? '下次提醒 ' + entry.nextAlert.replace('T', ' ') : '不提醒'))
  }
  await shot('birthdays')
  await search.fill('周予')
  assert.equal(await rows.count(), 1)
  assert.match(await row('周予').innerText(), /农历正月初五/)
  await search.fill('未匹配')
  await list.getByText('没有找到这位联系人。').waitFor()
  await search.clear()
  await openEditor()
  await button('添加提醒', settings).click()
  await input('提前天数 3').fill('1')
  assert.ok(await button('保存默认提醒', settings).isDisabled())
  await settings.getByRole('alert').waitFor()
  await button('移除提醒 3', settings).click()
  await input('提醒时间 1').fill('07:45')
  await button('取消', settings).click()
  await list.waitFor()
  assert.deepEqual(await state(), initial)
  for (const viewport of [compact, phone]) {
    await page.setViewportSize(viewport)
    await layout()
    await openEditor()
    assert.equal(await input('提醒时间 1').inputValue(), '08:00')
    if (viewport === compact) await button('返回', settings).click()
    else await shot('birthday-settings-mobile')
  }
  await input('提前天数 1').fill('5')
  await input('提醒时间 1').fill('07:45')
  const updated = [{ days: 5, time: '07:45' }, ...defaultAlerts.slice(1)]
  const changed = await save(updated, 1)
  assert.ok((await row('林舟').innerText()).includes(birthday(changed, '林舟').nextAlert.replace('T', ' ')))
  await openEditor()
  await button('关闭提醒', settings).click()
  await settings.getByText(/所有跟随默认设置的生日将停止提醒/).waitFor()
  await save([], 2)
  assert.match(await row('林舟').innerText(), /不提醒/)
  assert.match(await row('闻冬').innerText(), /11:30/)
  assert.match(await row('江禾').innerText(), /不提醒/)
  await openEditor()
  await button('恢复初始设置', settings).click()
  assert.equal(await input('提前天数 1').inputValue(), '7')
  assert.equal(await input('提前天数 2').inputValue(), '1')
  assert.equal(await settings.locator('.birthday-alert').count(), 2)
  assert.equal(await input('提醒时间 1').inputValue(), '08:00')
  await save(defaultAlerts, 3)

  await page.setViewportSize(desktop)
  await button('返回', list).click()
  await page.goto(url + '/#history')
  const records = page.locator('.history-row .record').filter({ hasText: '默认生日提醒' })
  await records.first().waitFor()
  assert.equal(await records.count(), 3)
  await records.first().click()
  const diff = receipt.locator('.sp-diff-table tbody tr').filter({ hasText: '每年提醒' })
  assert.equal(await diff.locator('.sp-diff-old').innerText(), '不提醒')
  assert.ok((await diff.innerText()).includes(alertLabel(defaultAlerts)))
  await layout()
  await button('打开目标记录', receipt).click()
  await list.waitFor()
  await page.setViewportSize(compact)
  await search.fill('闻冬')
  await row('闻冬').click()
  const details = page.locator('.person-detail')
  await details.waitFor()
  assert.equal(new URL(page.url()).hash, '#people/' + person(initial, '闻冬').id)
  assert.match(await details.locator('.birthday-summary').innerText(), /自定义.*11:30/)
  await layout()
  assert.deepEqual(issues, [])
  console.log(
    'Chrome 生日提醒验证通过。阳历、农历、搜索、默认与独立提醒、取消、关闭、初始设置、回执和档案跳转已覆盖，桌面和 375、320 像素布局无横向溢出。',
  )
} catch (error) {
  if (page)
    console.error(
      '页面状态',
      page.url(),
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-850),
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
