import { assertPeopleLayout } from './people-layout.mjs'
// Headless Chrome, an ephemeral loopback server and an isolated PostgreSQL fixture.
// Only a local model stub is used. No online service or notification worker participates.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'
import { parseContactDate, nextBirthday } from '../shared/contact-dates.mjs'

const { pool, close } = await fixture()
const issues = []
const unexpected = async () => {
  issues.push('编辑联系人不应调用模型')
  throw new Error(issues.at(-1))
}
const first = '林舟'
const second = '闻冬'
const birthday = '2000年12月12日'
const otherBirthday = '1998年3月6日'
const changed = '1998年3月8日'
const renamed = '出生日期'
const proposed = '1999年1月1日'
const message = '请把' + first + '的' + renamed + '改为' + proposed
const modelRequests = []
const draftOnly = '临时草稿字段'
const desktop = { width: 1366, height: 920 }
const mobile = { width: 375, height: 820 }
let page, browser, server
try {
  server = appFor(pool, {
    model: async ({ text, records }) => {
      if (text !== message) return unexpected()
      modelRequests.push(records)
      return {
        summary: '拟修改一位联系人的出生日期。',
        actions: [
          {
            kind: 'person',
            op: 'update',
            targetId: records.find((r) => r.kind === 'person' && r.title === first)?.id,
            changes: { customFields: [{ name: renamed, value: proposed }] },
            evidence: text,
            dependsOn: null,
          },
        ],
      }
    },
    tagger: unexpected,
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const state = async () => {
    const r = await fetch(url + '/api/state')
    assert.equal(r.status, 200)
    return r.json()
  }
  const person = (data, title) => data.records.find((r) => r.kind === 'person' && r.title === title)
  const definition = (data, name) => data.personFields.find((f) => f.name === name)
  const value = (data, title, name) => person(data, title)?.customFields?.find((f) => f.name === name)
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: desktop, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text())
  })
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const input = (name, scope = page) => scope.getByLabel(name, { exact: true })
  const form = page.locator('[data-page-surface] form.people-editor')
  const picker = form.locator('.person-field-picker')
  const manager = page.locator('main.page-person-fields')
  const fieldSearch = input('搜索字段', manager)
  const receipt = page.locator('main.page-receipt')
  const checkChange = async (scope, label, before, after) => {
    if (scope === receipt && label === '字段名称') {
      const row = scope.locator('.sp-diff-table tbody tr').filter({hasText:label})
      assert.equal(await row.locator('.sp-diff-old').innerText(),before)
      assert.equal(await row.locator('.sp-diff-new').innerText(),after)
      return
    }
    const delta = scope.locator('.delta').filter({ has: page.getByText(label, { exact: true }) })
    assert.equal(await delta.locator('s').innerText(), before)
    assert.equal((await delta.locator(':scope > div').innerText()).replace(/\s+/g, ''), before + '→' + after)
  }
  const row = (title) => page.locator('.person-row').filter({ hasText: title })
  const details = page.locator('.person-detail')
  const shown = (name) => details.locator('.person-field-value[data-name="' + name + '"]')
  const layout = () => assertPeopleLayout(page, 'html,main,[data-page-surface],.people-editor,.person-fields-editor,.person-field-row,.person-detail,.person-fields,.person-field-value')
  const shot = async (name) => {
    await layout()
    const toast = page.locator('.toast .toast-text').last()
    if (!(await manager.isVisible()) && (await toast.isVisible())) await toast.evaluate((el) => el.click(), null, {timeout:500}).catch(() => {})
    const viewport = page.viewportSize()
    const height = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.setViewportSize({ ...viewport, height })
    await page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled' })
    await page.setViewportSize(viewport)
  }
  const start = async (title) => {
    await btn('新建联系人').click()
    await input('姓名', form).fill(title)
  }
  const submit = async (name = '保存') => {
    await layout()
    await btn(name, form).click()
    await form.waitFor({ state: 'detached' })
  }
  const setDate = async (name, text) => {
    const { year, month, day } = parseContactDate(text)
    await input('年份 ' + name, form).fill(String(year))
    await input('月份 ' + name, form).selectOption(String(month))
    await input('日期 ' + name, form).selectOption(String(day))
  }
  const addField = async (name, text, reuse = false) => {
    await btn('添加字段', form).click()
    await input('字段名称', picker).fill(name)
    await btn(reuse ? '使用字段 ' + name : '新建字段', picker).click()
    if (name === '生日') await setDate(name, text)
    else await input('字段值 ' + name, form).fill(text)
  }
  const openManager = async () => {
    await btn('字段管理').click()
    await manager.waitFor()
  }
  const closeManager = async () => {
    await btn('返回', manager).click()
    await manager.waitFor({ state: 'detached' })
  }
  const back = async () => {
    await btn('所有联系人').click()
    await row(first).waitFor()
  }

  await page.goto(url + '/#people')
  const empty = await state()
  await start('未保存的联系人')
  await addField(draftOnly, '取消后不保留')
  await submit('取消')
  assert.deepEqual(await state(), empty)

  await start(first)
  for (const [key, text] of Object.entries({
    组织: '风铃画社',
    职位: '插画师',
    邮箱: 'lin@example.invalid',
    微信等: 'paper-boat-demo',
    备注: '在月湾纸船展认识，合作过两期自然观察手册。',
  }))
    await input(key, form).fill(text)
  await addField('生日', birthday)
  await addField('常住城市', '月湾')
  await addField('兴趣', '植物绘图、观鸟')
  await addField('饮品偏好', '热拿铁，不加糖')
  const filter = input('查找已添加字段', form)
  await filter.fill('生日')
  assert.equal(await form.locator('.contact-date-value').innerText(), birthday)
  assert.ok(!(await input('字段值 兴趣', form).isVisible()))
  await filter.clear()
  await submit()
  const saved = await state()
  const birthdayId = definition(saved, '生日').id
  assert.equal(definition(saved, '生日').usageCount, 1)
  assert.equal(value(saved, first, '生日').value, birthday)
  await start(second)
  await input('组织', form).fill('青鸟设计')
  await addField('生日', otherBirthday, true)
  await submit()
  const reused = await state()
  assert.equal(reused.personFields.filter((f) => f.name === '生日').length, 1)
  assert.equal(definition(reused, '生日').usageCount, 2)
  assert.equal(value(reused, second, '生日').fieldId, birthdayId)
  assert.equal(value(reused, second, '生日').value, otherBirthday)
  assert.equal(value(reused, first, '生日').value, birthday)

  await btn('添加关系').click()
  await input('一方', form).selectOption(person(reused, first).id)
  await input('另一方', form).selectOption(person(reused, second).id)
  await input('关系名称', form).fill('合作伙伴')
  await input('备注', form).fill('共同策划月湾纸船展。')
  await submit()

  const query = input('搜索联系人')
  await query.fill('生日')
  assert.equal(await page.locator('.person-row').count(), 2)
  await query.fill(birthday)
  assert.equal(await page.locator('.person-row').count(), 1)
  await row(first).waitFor()
  await query.clear()
  await row(first).click()
  await shown('生日').getByText(birthday, { exact: true }).waitFor()
  const search = input('搜索补充信息', details)
  await search.fill('观鸟')
  assert.ok(await shown('兴趣').isVisible())
  assert.ok(!(await shown('生日').isVisible()))
  await search.clear()
  await shot('person-fields')
  await page.setViewportSize(mobile)
  await shot('person-fields-mobile')
  await back()

  await row(second).click()
  await btn('编辑联系人').click()
  await setDate('生日', changed)
  await submit()
  await page.reload()
  await shown('生日').getByText(changed, { exact: true }).waitFor()
  await back()
  assert.equal(value(await state(), first, '生日').value, birthday)

  // Changing a definition never transfers the value of one contact to another.
  await page.setViewportSize(desktop)
  await openManager()
  assert.ok(await btn('删除 生日', manager).isDisabled())
  const protectedField = definition(await state(), '生日')
  const refused = await fetch(url + '/api/person-fields', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify({
      op: 'delete',
      id: birthdayId,
      version: protectedField.version,
      confirm: birthdayId,
    }),
  })
  assert.equal(refused.status, 409)
  assert.match((await refused.json()).error, /使用/)
  assert.deepEqual(definition(await state(), '生日'), protectedField)
  assert.equal(await btn('重命名 ' + draftOnly, manager).count(), 0)
  await input('新字段名称', manager).fill('常用称呼')
  await btn('新建字段', manager).click()
  await btn('重命名 常用称呼', manager).waitFor()
  assert.ok(await btn('删除 常用称呼', manager).isEnabled())
  await shot('field-manager')
  const unused = definition(await state(), '常用称呼')
  await fieldSearch.fill('称呼')
  assert.equal(await manager.locator('.field-manager-row').count(), 1)
  await btn('删除 常用称呼', manager).click()
  await btn('确认删除', manager).waitFor()
  assert.deepEqual(definition(await state(), '常用称呼'), unused)
  await btn('取消', manager).click()
  await btn('删除 常用称呼', manager).waitFor()
  assert.deepEqual(definition(await state(), '常用称呼'), unused)
  await btn('删除 常用称呼', manager).click()
  await btn('确认删除', manager).click()
  await manager.getByRole('status').filter({ hasText: '已删除' }).waitFor()
  assert.equal(definition(await state(), '常用称呼'), undefined)
  assert.equal(await manager.locator('.field-manager-row').count(), 0)
  await fieldSearch.clear()
  await btn('重命名 生日', manager).click()
  await input('字段名称', manager).fill(renamed)
  await btn('保存', manager).click()
  await btn('停用 ' + renamed, manager).waitFor()
  await closeManager()
  await page.goto(url + '/#history')
  await btn('修改人脉字段「' + renamed + '」').click()
  await checkChange(receipt, '字段名称', '生日', renamed)
  await btn('打开目标记录', receipt).click()
  assert.equal(await fieldSearch.inputValue(), renamed)
  assert.equal(await manager.locator('.field-manager-row').count(), 1)
  await btn('停用 ' + renamed, manager).click()
  await btn('启用 ' + renamed, manager).waitFor()
  await closeManager()
  const archived = await state()
  assert.equal(definition(archived, '生日'), undefined)
  assert.equal(definition(archived, renamed).id, birthdayId)
  assert.equal(definition(archived, renamed).archived, true)
  assert.equal(value(archived, first, renamed).value, birthday)
  assert.equal(value(archived, second, renamed).value, changed)
  await page.goto(url + '/#people')
  await start('未保存的试用联系人')
  await btn('添加字段', form).click()
  await input('字段名称', picker).fill(renamed)
  await picker
    .getByText(/已停用/)
    .first()
    .waitFor()
  assert.equal(await btn('新建字段', picker).count(), 0)
  assert.equal(await btn('使用字段 ' + renamed, picker).count(), 0)
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
  await submit('取消')

  await page.setViewportSize(mobile)
  await openManager()
  await layout()
  await btn('启用 ' + renamed, manager).click()
  await btn('停用 ' + renamed, manager).waitFor()
  await closeManager()
  const restored = await state()
  assert.equal(definition(restored, renamed).archived, false)

  // The model receives only the named contact's identity. The UI gets the old value locally.
  assert.deepEqual(modelRequests, [])
  await page.goto(url + '/#chat')
  await input('对话输入').fill(message)
  await btn('发送').click()
  const card = page
    .locator('.proposal')
    .filter({ has: page.getByRole('heading', { name: first, exact: true }) })
  await checkChange(card, renamed, birthday, proposed)
  const target = person(restored, first)
  assert.deepEqual(modelRequests, [[{ id: target.id, kind: 'person', title: first }]])
  const pending = await state()
  assert.equal(pending.proposals.length, 1)
  assert.equal(pending.proposals[0].status, 'pending')
  assert.deepEqual(pending.records, restored.records)
  assert.deepEqual(pending.receipts, restored.receipts)
  await btn('批准', card).click()
  await card.getByText('已执行', { exact: true }).waitFor()
  const approved = await state()
  assert.equal(value(approved, first, renamed).value, proposed)
  assert.deepEqual(person(approved, second), person(restored, second))
  assert.deepEqual(approved.personFields, restored.personFields)
  assert.deepEqual(
    person(approved, first).customFields,
    target.customFields.map((f) =>
      f.fieldId === birthdayId
        ? {
            ...f,
            value: proposed,
            nextBirthday: nextBirthday(parseContactDate(proposed), approved.today),
            nextAlert: approved.birthdays.find((b) => b.personId === target.id).nextAlert,
          }
        : f,
    ),
  )
  await btn('查看记录', card).click()
  await shown(renamed).getByText(proposed, { exact: true }).waitFor()
  await page.goto(url + '/#history')
  await page.locator('.history-row').filter({ hasText: 'AI 审批' }).locator('.record').click()
  await checkChange(receipt, renamed, birthday, proposed)
  await btn('打开目标记录', receipt).click()
  await shown(renamed).getByText(proposed, { exact: true }).waitFor()
  assert.equal(new URL(page.url()).hash, '#people/' + target.id)
  await back()
  await row(second).click()
  await btn('编辑联系人').click()
  await btn('移除字段 ' + renamed, form).click()
  await btn('撤销移除', form).click()
  assert.equal(await form.locator('.contact-date-value').innerText(), changed)
  await btn('移除字段 ' + renamed, form).click()
  await submit()
  await back()
  await page.reload()
  await row(first).click()
  await shown(renamed).getByText(proposed, { exact: true }).waitFor()
  const final = await state()
  assert.equal(value(final, second, renamed), undefined)
  assert.equal(value(final, first, renamed).fieldId, birthdayId)
  assert.equal(definition(final, renamed).usageCount, 1)
  assert.equal(final.records.filter((r) => r.kind === 'person').length, 2)
  assert.deepEqual(issues, [])
  console.log(
    'Chrome 联系人字段验收通过。草稿取消、生日复用、字段与值搜索、重命名回执、停用与启用、占用保护、删除确认与取消、模拟对话审批及回执、仅一人移除和 375px 布局均已验证。',
  )
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-950),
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
