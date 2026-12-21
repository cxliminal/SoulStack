// Live opt-in check. Sends exactly two real macOS alerts from a temporary database.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { DateTime } from 'luxon'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { local, zone } from '../server/db.mjs'
import { startWorker } from '../server/worker.mjs'

const { pool, close } = await fixture()
let browser, server, stop
const log = (...args) => console.log(local().toISO(), ...args)
const display = (value) => DateTime.fromISO(value, { zone }).toISO()

async function api(path, body) {
  const origin = 'http://127.0.0.1:' + server.address().port
  const response = await fetch(
    origin + '/api/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
          body: JSON.stringify(body),
        }
      : {},
  )
  const result = await response.json()
  assert.ok(response.ok, result.error)
  return result
}

async function create(title, when) {
  const { record } = await api('records', {
    kind: 'task',
    op: 'create',
    changes: { title, remindAt: when.toFormat("yyyy-MM-dd'T'HH:mm") },
  })
  assert.equal(record.reminder.status, 'pending')
  assert.equal(Date.parse(record.reminder.scheduledAt), +when)
  log(title, '定于', when.toISO(), record.reminder.id)
  return record
}

async function checkDelivery(record) {
  const due = Date.parse(record.reminder.scheduledAt)
  await sleep(Math.max(0, due - Date.now()))
  while (Date.now() < due + 20_000) {
    const { records } = await api('state')
    const r = records.find((item) => item.id === record.id).reminder
    if (!['sending', 'pending'].includes(r.status)) {
      log(
        record.title,
        r.status,
        '投递开始',
        display(r.claimedAt),
        '送达回读',
        display(r.sentAt),
        r.error ?? '',
      )
      assert.equal(r.status, 'sent', r.error)
      assert.ok(Date.parse(r.sentAt) >= due)
      assert.equal(r.delayed, false)
      return
    }
    await sleep(300)
  }
  assert.fail('等待通知回读超时')
}

try {
  server = appFor(pool).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const authorization = await api('notifications')
  assert.equal(authorization.status, 'granted', authorization.detail)
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.getByText('待办', { exact: true }).first().waitFor({ timeout: 10_000 })
  log('已打开测试网页', page.url(), await page.title())

  const when = local().plus({ seconds: 5 }).startOf('minute').plus({ minutes: 1 })
  const first = await create('验收 · 开页提醒', when)
  const second = await create('验收 · 关页提醒', when.plus({ minutes: 1 }))
  stop = startWorker(pool)
  await checkDelivery(first)
  assert.ok(browser.isConnected() && !page.isClosed())
  await browser.close()
  assert.ok(!browser.isConnected() && page.isClosed())
  assert.ok(Date.now() < Date.parse(second.reminder.scheduledAt))
  log('已关闭整个测试浏览器')
  await checkDelivery(second)
  const { records } = await api('state')
  assert.deepEqual(
    records.map((r) => r.reminder.status),
    ['sent', 'sent'],
  )
} finally {
  try {
    await Promise.all([stop?.(), browser?.isConnected() && browser.close()])
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve))
    await close()
    log('已关闭测试服务并清理临时数据库')
  }
}
