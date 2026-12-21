// Chrome integration against a disposable database. The app has no notification worker or live model.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'
import { nextBirthday, parseContactDate } from '../shared/contact-dates.mjs'
import { defaultAlerts } from '../shared/person-fields.mjs'

const { pool, close } = await fixture()
const issues = []
const unexpected = async () => {
  throw new Error('手动编辑不应调用模型')
}
const title = '山谷画社的林川'
let browser, page, server
try {
  server = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: unexpected,
    tagger: unexpected,
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const state = async () => {
    const res = await fetch(url + '/api/state')
    assert.equal(res.status, 200)
    return res.json()
  }
  const fields = (s) => s.records.find((p) => p.kind === 'person' && p.title === title).customFields
  const value = (s, key) => fields(s).find((f) => f.name === key)
  const definition = (s, key) => s.personFields.find((f) => f.name === key)
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    viewport: { width: 1320, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  page.setDefaultTimeout(6300)
  page.on('pageerror', (err) => issues.push(err.message))
  const sent = []
  page.on('request', (r) => {
    if (r.url() === url + '/api/records') sent.push(r.postDataJSON())
  })
  const form = page.locator('.people-editor')
  const manager = page.locator('main.page-person-fields')
  const picker = form.locator('.person-field-picker')
  const row = (name) => form.locator('.person-field-row[data-name="' + name + '"]')
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const input = (name, scope = form) => scope.getByLabel(name, { exact: true })
  const layout = async () => {
    const overflow = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          'html,main,[data-page-surface],.field-manager-edit,.person-field-picker,.person-field-row,.birthday-alerts,.birthday-alert,.choice-input,.person-detail,.person-field-value',
        ),
      )
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    )
    assert.deepEqual(overflow, [])
  }
  const save = async () => {
    await layout()
    await btn('保存', form).click()
    await form.waitFor({ state: 'detached' })
  }
  const createField = async (name, type, options) => {
    await btn('添加字段', form).click()
    await input('字段名称', picker).fill(name)
    if (type) await input('字段类型', picker).selectOption(type)
    else assert.equal(await input('字段类型', picker).inputValue(), 'birthday')
    if (options) await input('预设选项', picker).fill(options)
    await layout()
    await btn('新建字段', picker).click()
    await row(name).waitFor()
  }
  await page.goto(url + '/#people')
  await btn('字段管理').click()
  await input('新字段名称', manager).fill('活动偏好')
  await input('字段类型', manager).selectOption('multi')
  await input('预设选项', manager).fill('徒步、观鸟\n绘画')
  await btn('新建字段', manager).click()
  await btn('配置 活动偏好', manager).click()
  assert.equal(await input('字段类型', manager).inputValue(), 'multi')
  await input('预设选项', manager).fill('徒步、观鸟、绘画、水彩')
  await btn('保存', manager).click()
  await btn('配置 活动偏好', manager).waitFor()
  assert.deepEqual(definition(await state(), '活动偏好').options, ['徒步', '观鸟', '绘画', '水彩'])
  await btn('返回', manager).click()
  await btn('新建联系人').click()
  await input('姓名').fill(title)
  await createField('生日')
  await input('历法 生日').selectOption('lunar')
  await input('月份 生日').selectOption('leap:6')
  await input('日期 生日').selectOption('8')
  const lunar = '农历闰六月初八'
  assert.equal(await row('生日').locator('.contact-date-value').innerText(), lunar)
  const expected = nextBirthday(parseContactDate(lunar), (await state()).today)
  assert.equal(await row('生日').locator('.contact-date-preview time').innerText(), expected)
  for (const [i, alert] of defaultAlerts.entries()) {
    assert.equal(await input('提前天数 ' + (i + 1)).inputValue(), String(alert.days))
    assert.equal(await input('提醒时间 ' + (i + 1)).inputValue(), alert.time)
  }
  await input('提前天数 1').fill('1')
  await row('生日')
    .getByText(/同一天不能/)
    .waitFor()
  await input('提前天数 1').fill('7')
  await input('提醒时间 1').fill('09:30')
  await btn('添加提醒', form).click()
  assert.equal(await input('提前天数 3').inputValue(), '0')
  await btn('添加提醒', form).click()
  await input('提前天数 4').fill('3')
  await input('提醒时间 4').fill('10:15')
  await btn('移除提醒 2', form).click()
  await page.setViewportSize({ width: 320, height: 790 })
  await layout()
  await createField('纪念日', 'date')
  await input('月份 纪念日').selectOption('2')
  await input('日期 纪念日').selectOption('30')
  await row('纪念日')
    .getByText(/这个日期不存在/)
    .waitFor()
  await input('日期 纪念日').selectOption('29')
  await btn('添加字段', form).click()
  await btn('使用字段 活动偏好', picker).click()
  await btn('徒步', row('活动偏好')).click()
  await btn('观鸟', row('活动偏好')).click()
  await input('自定义选项 活动偏好').fill('露营')
  await input('自定义选项 活动偏好').press('Enter')
  await createField('日常饮品', 'single', '茶、咖啡')
  await btn('茶', row('日常饮品')).click()
  await btn('咖啡', row('日常饮品')).click()
  assert.equal(await btn('茶', row('日常饮品')).getAttribute('aria-pressed'), 'false')
  await input('自定义选项 日常饮品').fill('温水')
  await btn('添加选项 日常饮品', form).click()
  await createField('评分', 'number')
  await input('字段值 评分').fill('abc')
  await btn('保存', form).click()
  await form.getByText(/请填写数字/).waitFor()
  assert.equal(sent.length, 0)
  await input('字段值 评分').fill('4.75')
  for (const [name, type, valid, invalid, warning] of [
    ['作品集', 'url', 'https://example.invalid/art', 'javascript:void(0)', /请填写以 https/],
    ['工作邮箱', 'email', 'art@example.invalid', 'not-an-email', /请填写有效的邮箱/],
    ['工作电话', 'phone', '+86 010-12345678', '??', /请填写有效的电话/],
  ]) {
    await createField(name, type)
    await input('字段值 ' + name).fill(invalid)
    await btn('保存', form).click()
    await form.getByText(warning).waitFor()
    assert.equal(sent.length, 0)
    await input('字段值 ' + name).fill(valid)
  }
  await save()
  await page.locator('.person-row').filter({ hasText: title }).click()
  await page.locator('.person-detail').waitFor()
  await layout()
  const first = await state()
  const birth = value(first, '生日')
  assert.equal(birth.value, lunar)
  assert.equal(birth.useDefault, false)
  assert.equal(birth.nextBirthday, expected)
  assert.ok(birth.nextAlert)
  assert.deepEqual(birth.alerts.map((a) => a.days + ' ' + a.time).sort(), ['0 08:00', '3 10:15', '7 09:30'])
  assert.equal(value(first, '纪念日').value, '2月29日')
  assert.equal(value(first, '日常饮品').value, '温水')
  assert.equal(value(first, '活动偏好').value, '徒步、观鸟、露营')
  assert.equal(value(first, '评分').value, '4.75')
  assert.equal(value(first, '工作邮箱').value, 'art@example.invalid')
  assert.equal(value(first, '作品集').value, 'https://example.invalid/art')
  assert.equal(value(first, '工作电话').value, '+86 010-12345678')
  assert.ok(definition(first, '活动偏好').options.includes('露营'))
  await page.reload()
  await btn('编辑联系人').click()
  assert.equal(await input('月份 生日').inputValue(), 'leap:6')
  await btn('关闭提醒', form).click()
  await save()
  const off = value(await state(), '生日')
  assert.deepEqual(off.alerts, [])
  assert.equal(off.nextAlert, null)
  assert.deepEqual(sent.at(-1).changes.customFields, [
    { fieldId: birth.fieldId, name: '生日', value: lunar, alerts: [] },
  ])
  await btn('编辑联系人').click()
  await btn('恢复默认', row('生日')).click()
  await input('历法 生日').selectOption('solar')
  await input('年份 生日').fill('2000')
  await input('月份 生日').selectOption('2')
  await input('日期 生日').selectOption('29')
  await btn('水彩', row('活动偏好')).click()
  await save()
  const restored = await state()
  assert.equal(value(restored, '生日').value, '2000年2月29日')
  assert.equal(value(restored, '生日').useDefault, true)
  assert.deepEqual(value(restored, '生日').alerts, defaultAlerts)
  assert.equal(value(restored, '活动偏好').value, '徒步、观鸟、露营、水彩')
  assert.equal(sent.at(-1).changes.customFields.find((f) => f.name === '生日').alerts, null)
  await btn('所有联系人').click()
  await btn('字段管理').click()
  await btn('配置 评分', manager).click()
  await input('字段类型', manager).selectOption('text')
  await layout()
  await btn('保存', manager).click()
  await btn('配置 评分', manager).waitFor()
  const converted = await state()
  assert.equal(definition(converted, '评分').type, 'text')
  assert.equal(value(converted, '评分').value, '4.75')
  await btn('返回', manager).click()
  // Simulate a pre-migration value without changing the stored date or its scheduled notifications.
  await page.route(url + '/api/state', async (route) => {
    const data = await state()
    value(data, '生日').value = '  只知道在冬天  '
    await route.fulfill({ json: data })
  })
  await page.reload()
  await page.locator('.person-row').filter({ hasText: title }).click()
  await btn('编辑联系人').click()
  await row('生日')
    .getByText(/只知道在冬天/)
    .waitFor()
  await input('组织').fill('山谷画社')
  await save()
  assert.deepEqual(sent.at(-1).changes, { organization: '山谷画社' })
  assert.equal(value(await state(), '生日').value, '2000年2月29日')
  assert.deepEqual(issues, [])
  console.log(
    'Chrome 字段类型验收通过。农历闰月、阳历、无年份日期、多条提醒与恢复默认、单选多选、类型转换及 320px 布局均已验证。',
  )
} catch (e) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-650),
      issues,
    )
  throw e
} finally {
  await browser?.close()
  await server?.[Symbol.asyncDispose]()
  await close()
}
