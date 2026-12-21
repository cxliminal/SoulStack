import { assertPeopleLayout } from './people-layout.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { chat } from '../server/chat.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
const unexpected = async () => {
  errors.push('手动操作调用了模型')
  throw new Error('unexpected')
}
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
  const read = async (kind) =>
    (await (await fetch(url + '/api/state')).json()).records.filter((r) => r.kind === kind)
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  page.setDefaultTimeout(5500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const form = page.locator('[data-page-surface] form.people-editor')
  const field = (name) => form.getByLabel(name, { exact: true })
  const rows = page.locator('.person-row')
  const row = (id) => page.locator('.person-row[data-id="' + id + '"]')
  const layout = () => assertPeopleLayout(page, 'html,main,.people-graph,.person-detail,[data-page-surface],.people-editor')
  const shot = async (name) => {
    await layout()
    const toast = page.locator('.toast .toast-text').last()
    if (await toast.isVisible()) await toast.evaluate((el) => el.click(), null, {timeout:500}).catch(() => {})
    const size = page.viewportSize()
    const height = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.setViewportSize({ ...size, height })
    await page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled' })
    await page.setViewportSize(size)
  }
  const submit = async (name = '保存') => {
    await btn(name, form).click()
    await form.waitFor({ state: 'detached' })
  }
  const people = async () => read('person')
  const person = async (title, org, job, extra = {}) => {
    await btn('新建联系人').click()
    for (const [name, value] of Object.entries({ 姓名: title, 组织: org, 职位: job, ...extra }))
      await field(name).fill(value)
    await layout()
    await submit()
    const p = (await people()).find((r) => r.title === title && r.organization === org)
    assert.ok(p)
    await row(p.id).waitFor()
    return p
  }
  const link = async (start, end, title, note = '') => {
    await btn('添加关系').click()
    await field('一方').selectOption(start?.id || '')
    await field('另一方').selectOption(end.id)
    await field('关系名称').fill(title)
    if (note) await field('备注').fill(note)
    await layout()
    await submit()
    const relation = (await read('relation')).find(
      (r) => r.fromId === (start?.id || null) && r.toId === end.id && r.title === title,
    )
    assert.ok(relation)
    return relation
  }
  await page.goto(url + '/#people')
  await btn('新建联系人').waitFor()
  assert.equal(await rows.count(), 0)
  const lin = await person('林舟', '风铃画社', '插画师', {
    电话: '010-00000000',
    邮箱: 'lin@example.invalid',
    微信等: 'test-lin',
    备注: '纸船展的合作插画师。',
  })
  const wen = await person('闻冬', '青鸟设计', '设计师')
  const other = await person('林舟', '点墨编辑部', '主编')
  const zhou = await person('周予', '星河书店', '店长')
  const su = await person('苏浅', '墨色工作室', '摄影师')
  const yao = await person('姚辰', '立春展览', '策展人')
  assert.equal((await read('relation')).length, 0)
  await link(null, lin, '大学同学', '社团认识')
  const pair = await link(lin, wen, '合作伙伴', '共同策划纸船展')
  await link(lin, zhou, '读书会')
  await link(lin, su, '摄影搭档')
  await link(lin, yao, '策展搭档')
  await link(zhou, other, '校友')
  const query = page.getByLabel('搜索联系人', { exact: true })
  const filter = page.getByLabel('筛选关系', { exact: true })
  await query.fill('林舟')
  assert.equal(await rows.count(), 2)
  for (const phone of ['０１０００００００００','(010)0000-0000','010 0000 0000']) {
    await query.fill(phone)
    assert.equal(await rows.count(),1)
    assert.equal(await rows.first().getAttribute('data-id'),lin.id)
  }
  await query.fill('test-lin')
  assert.equal(await rows.count(), 1)
  assert.equal(await rows.first().getAttribute('data-id'), lin.id)
  await query.clear()
  await filter.selectOption('合作伙伴')
  assert.equal(await rows.count(), 2)
  await btn('关系图').click()
  const graph = page.locator('.people-graph')
  await graph.waitFor()
  assert.equal(await graph.locator('.pg-node').count(), 2)
  assert.equal(await graph.locator('.pg-edge').count(), 1)
  await filter.selectOption('')
  const center = page.getByLabel('中心人物', { exact: true })
  await center.selectOption(lin.id)
  assert.equal(await graph.locator('.pg-edge').count(), 5)
  assert.equal(await graph.locator('.pg-node[data-id="' + other.id + '"]').count(), 0)
  await shot('people-graph')
  await page.setViewportSize({ width: 375, height: 820 })
  await shot('people-graph-mobile')
  await graph.locator('.pg-node[data-id="' + wen.id + '"] .pg-profile').click()
  await page.locator('.person-detail h1').waitFor()
  assert.equal(await page.locator('.person-detail h1').innerText(), wen.title)
  await btn('所有联系人').click()
  await graph.waitFor()
  assert.equal(await center.inputValue(), lin.id)
  await graph.locator('.pg-node[data-id="' + wen.id + '"] .pg-profile').click()
  await page.locator('.relation-row[data-id="' + pair.id + '"] .relation-person').click()
  await page.getByText(lin.email, { exact: true }).waitFor()
  await shot('people-profile-mobile')
  await btn('编辑关系 合作伙伴').click()
  await field('关系名称').fill('策划伙伴')
  await submit()
  await btn('编辑关系 策划伙伴').waitFor()
  await btn('编辑联系人').click()
  await field('职位').fill('插画总监')
  await submit()
  await page.reload()
  await page
    .getByText(/风铃画社.*插画总监/)
    .first()
    .waitFor()
  await page.setViewportSize({ width: 1366, height: 900 })
  await shot('people-profile')
  await btn('编辑联系人').click()
  await submit('移入回收站')
  await row(wen.id).waitFor()
  assert.equal(await rows.count(), 5)
  assert.equal((await read('relation')).filter((r) => r.hidden).length, 5)
  await page.goto(url + '/#trash')
  await btn('恢复').click()
  await page.locator('.history-row').waitFor({ state: 'detached' })
  await page.goto(url + '/#people')
  await row(lin.id).waitFor()
  assert.equal((await read('relation')).filter((r) => r.hidden).length, 0)
  await shot('people-list')
  await page.keyboard.press('Control+k')
  await page.getByLabel('全局搜索输入框').fill('lin@example.invalid')
  await page.locator('.sp-result-item').click()
  await btn('打开详情').click()
  await page.waitForURL(url + '/#people/' + lin.id)
  await btn('编辑关系 策划伙伴').click()
  await submit('移入回收站')
  assert.equal((await people()).filter((r) => !r.deletedAt).length, 6)
  assert.equal((await read('relation')).filter((r) => !r.deletedAt).length, 5)
  const text = '请录入人脉，夏禾和纪川是创作搭档。'
  const turn = await chat(pool, { text }, async () => ({
    summary: '拟新建两位联系人，并记录一条创作搭档关系。',
    actions: [
      { kind: 'person', changes: { title: '夏禾' } },
      { kind: 'person', changes: { title: '纪川' } },
      { kind: 'relation', changes: { title: '创作搭档', fromId: '@0', toId: '@1' } },
    ].map((a) => ({
      ...a,
      op: 'create',
      targetId: null,
      dependsOn: null,
      evidence: text,
    })),
  }))
  assert.equal(turn.status, 'ready', turn.error)
  await page.goto(url + '/#chat')
  await page.reload()
  const card = (title) =>
    page.locator('.proposal').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  const proposed = card('创作搭档')
  await proposed.waitFor()
  assert.match(await proposed.innerText(), /夏禾 与 纪川/)
  assert.doesNotMatch(await proposed.innerText(), /@[01]/)
  assert.ok(await btn('批准', proposed).isDisabled())
  for (const name of ['夏禾', '纪川']) {
    await btn('批准', card(name)).click()
    await card(name).getByText('已执行', { exact: true }).waitFor()
    assert.equal(
      (await read('relation')).some((r) => r.title === '创作搭档'),
      false,
    )
  }
  await btn('批准', proposed).click()
  await proposed.getByText('已执行', { exact: true }).waitFor()
  const linked = (await read('relation')).filter((r) => r.title === '创作搭档')
  assert.equal(linked.length, 1)
  assert.equal(linked[0].fromName, '夏禾')
  assert.equal(linked[0].toName, '纪川')
  await btn('查看记录', proposed).click()
  await form.waitFor()
  assert.equal(await field('关系名称').inputValue(), '创作搭档')
  await submit('取消')
  assert.deepEqual(errors, [])
  console.log(
    '联系人新建和编辑、同名区分、本人及他人关系、搜索、筛选、图谱跳转、修改关系、软删除和恢复、375px 验收通过。',
  )
} catch (error) {
  if (page)
    console.log(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-550),
      errors,
    )
  throw error
} finally {
  await browser?.close()
  await server?.[Symbol.asyncDispose]()
  await close()
}
