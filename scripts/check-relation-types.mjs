import { assertPeopleLayout } from './people-layout.mjs'
// Chrome against an isolated database and temporary loopback app. No model or worker.
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'

const { pool, close } = await fixture()
const issues = []
const unexpected = async () => {
  issues.push('管理关系不应调用模型')
  throw new Error(issues.at(-1))
}
const desktop = { width: 1366, height: 920 }
const mobile = { width: 375, height: 820 }
let server, browser, page
try {
  const [a, b, c, d] = await tx(pool, async (db) => {
    const people = []
    for (const title of ['林舟', '闻冬', '苏浅', '叶辰'])
      people.push((await mutate(db, { kind: 'person', op: 'create', changes: { title } })).record)
    return people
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
  const edges = (data) => data.records.filter((r) => r.kind === 'relation')
  const type = (data, name) => data.relationTypes.find((t) => t.name === name)
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: desktop, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  page.setDefaultTimeout(5000)
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text())
  })
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const input = (name, scope = page) => scope.getByLabel(name, { exact: true })
  const manager = page.locator('main.page-relation-types')
  const form = page.locator('[data-page-surface] form.people-editor')
  const layout = () => assertPeopleLayout(page, 'html,main,.people-toolbar,.people-tools,[data-page-surface],.people-editor,.relation-choices,.relation-options,.field-manager-row')
  const shot = async (name) => {
    await layout()
    await page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled' })
  }
  const open = async () => {
    await btn('关系类型').click()
    await manager.waitFor()
  }
  const closeManager = async () => {
    await btn('返回', manager).click()
    await manager.waitFor({ state: 'detached' })
  }
  const start = async (from, to) => {
    await btn('添加关系').click()
    await input('一方', form).selectOption(from?.id || '')
    await input('另一方', form).selectOption(to.id)
  }
  const save = async (button = '保存') => {
    await layout()
    await btn(button, form).click()
    await form.waitFor({ state: 'detached' })
  }
  await page.goto(url + '/#people')
  assert.deepEqual((await state()).relationTypes, [])
  await open()
  for (const label of ['夫妻', '父子', '配偶', '合伙人', '同事']) {
    await input('新关系类型', manager).fill(label)
    await btn('新建类型', manager).click()
    await btn('重命名 ' + label, manager).waitFor()
  }
  await closeManager()
  await start(a, b)
  await btn('使用类型 同事', form).click()
  assert.equal(await input('关系名称', form).inputValue(), '同事')
  await form.locator('.relation-extra summary').click()
  await input('同时关联 ' + c.title, form).check()
  await input('同时关联 ' + d.title, form).check()
  await input('备注', form).fill('同一届工作坊的策展团队。')
  assert.match(await form.locator('.relation-summary').innerText(), /3 条/)
  assert.equal(edges(await state()).length, 0)
  await shot('relation-batch')
  await page.setViewportSize(mobile)
  await layout()
  await save()
  const created = await state()
  const initial = type(created, '同事')
  assert.equal(initial.usageCount, 3)
  const all = edges(created)
  assert.equal(all.length, 3)
  assert.deepEqual(all.map((r) => r.toId).sort(), [b.id, c.id, d.id].sort())
  assert.ok(all.every((r) => r.fromId === a.id && r.typeId === initial.id))
  assert.deepEqual(
    created.receipts
      .filter((r) => r.kind === 'relation')
      .map((r) => r.targetId)
      .sort(),
    all.map((r) => r.id).sort(),
  )
  await input('筛选关系').selectOption('同事')
  await btn('关系图').click()
  await input('中心人物').selectOption(a.id)
  assert.equal(await page.locator('.pg-edge').count(), 3)
  await layout()
  const toast = page.locator('.toast .toast-text').last()
  if (await toast.isVisible()) await toast.evaluate((el) => el.click(), null, {timeout:500}).catch(() => {})
  await open()
  assert.ok(await btn('删除 同事', manager).isDisabled())
  await shot('relation-types-mobile')
  await page.setViewportSize(desktop)
  await shot('relation-types')
  await input('搜索关系类型', manager).fill('同事')
  await btn('重命名 同事', manager).click()
  await input('关系类型名称', manager).fill('策展同事')
  await btn('保存', manager).click()
  await btn('停用 策展同事', manager).click()
  await btn('启用 策展同事', manager).waitFor()
  await closeManager()
  const archived = await state()
  assert.equal(type(archived, '策展同事').id, initial.id)
  assert.ok(edges(archived).every((r) => r.title === '策展同事' && r.typeArchived))
  assert.equal(await input('筛选关系').inputValue(), '策展同事')
  assert.equal(await input('中心人物').inputValue(), a.id)
  await start(null, b)
  assert.equal(await btn('使用类型 策展同事', form).count(), 0)
  await input('关系名称', form).fill('策展同事')
  await form.getByRole('alert').filter({ hasText: '已停用' }).waitFor()
  assert.ok(await btn('保存', form).isDisabled())
  await input('关系名称', form).fill('大学同学')
  await save()
  assert.equal(type(await state(), '大学同学').usageCount, 1)
  await open()
  await btn('启用 策展同事', manager).click()
  await btn('停用 策展同事', manager).waitFor()
  await btn('删除 配偶', manager).click()
  await btn('取消', manager).click()
  await btn('删除 配偶', manager).click()
  await btn('确认删除', manager).click()
  await manager.getByRole('status').filter({ hasText: '已删除' }).waitFor()
  await closeManager()
  assert.equal(type(await state(), '配偶'), undefined)
  await btn('联系人列表').click()
  await page.locator('.person-row[data-id="' + b.id + '"]').click()
  await btn('编辑关系 大学同学').click()
  await btn('使用类型 策展同事', form).click()
  await save()
  assert.equal(type(await state(), '策展同事').usageCount, 4)
  await page.goto(url + '/#history')
  const change = page.locator('.history-row .record').filter({ hasText: '修改关系类型「策展同事」' })
  await change.last().click()
  const receipt = page.locator('main.page-receipt')
  const delta = receipt.locator('.sp-diff-table tbody tr').filter({ hasText: '类型名称' })
  assert.equal(await delta.locator('.sp-diff-old').innerText(), '同事')
  assert.match(await delta.innerText(), /策展同事/)
  await btn('打开目标记录', receipt).click()
  assert.equal(await input('搜索关系类型', manager).inputValue(), '策展同事')
  assert.deepEqual(issues, [])
  console.log(
    'Chrome 关系类型验收通过。已验证多人单独关联、筛选图谱、编辑复用、级联改名和回执、停启用、占用保护、删除确认及 375px 布局。',
  )
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-1000),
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
