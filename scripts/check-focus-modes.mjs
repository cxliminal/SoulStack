import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { one, tx } from '../server/db.mjs'
import { manageNotes } from '../server/notes.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const engine = process.env.UI_ENGINE || 'chrome'
let server, browser, app, page
try {
  app = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  browser =
    engine === 'webkit'
      ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
      : await chromium.launch({ channel: 'chrome' })
  const desktop = { width: 1440, height: 920 }
  page = await browser.newPage({ viewport: desktop, reducedMotion: 'reduce', locale: 'zh-CN' })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const corner = page.locator('.focus-corner')
  const overlay = page.locator('.focus-overlay')
  const handle = corner.locator('.fc-handle')
  const launch = page.locator('main.page-focus')
  const timer = corner.getByRole('timer')
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const click = (name, root = page) => button(name, root).click()
  const shot = (name) =>
    page.screenshot({ path: '.local/focus-' + name + '-' + engine + '.png', animations: 'disabled' })
  const expand = () => click('展开专注面板', corner)
  const cancel = async (root) => {
    await click('取消专注', root)
    await click('确认取消', root)
    await root.waitFor({ state: 'detached' })
  }
  async function start({ strict = false, stopwatch = false } = {}) {
    await click('开始专注')
    await launch.waitFor()
    assert.equal(await button('宽松', launch).getAttribute('aria-pressed'), 'true')
    if (stopwatch) await click('自由正计时', launch)
    if (strict) await click('严格', launch)
    if (!stopwatch && !strict) await shot('launcher-modes')
    await click('开始专注', launch)
    await launch.waitFor({ state: 'detached' })
    await (strict ? overlay : corner).waitFor()
    const active = await pool.query(`SELECT "focusMode", mode FROM focus_sessions WHERE status='running'`)
    assert.deepEqual(active.rows, [
      { focusMode: strict ? 'strict' : 'relaxed', mode: stopwatch ? 'stopwatch' : 'pomodoro' },
    ])
  }
  const docked = async (edge) => {
    await page.waitForFunction((edge) => {
      const box = document.querySelector('.focus-corner')?.getBoundingClientRect()
      if (!box) return false
      const gaps = {
        left: box.left,
        top: box.top,
        right: innerWidth - box.right,
        bottom: innerHeight - box.bottom,
      }
      return Math.min(...Object.values(gaps)) >= 0 && gaps[edge] <= 28
    }, edge)
  }
  const drag = async (x, y, edge) => {
    const rect = await handle.boundingBox()
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await page.mouse.down()
    await page.mouse.move(x, y, { steps: 12 })
    await page.mouse.up()
    await docked(edge)
  }
  await mkdir('.local', { recursive: true })
  await page.goto(url + '/#today')
  await start()
  assert.equal(await overlay.count(), 0)
  assert.equal(await page.locator('main[inert]').count(), 0)
  await docked('bottom')
  await docked('right')
  const first = await timer.innerText()
  await page.waitForFunction(
    (value) => document.querySelector('.fc-time strong')?.textContent !== value,
    first,
  )
  await shot('relaxed')
  const clearOfControls = () =>
    page.waitForFunction(() => {
      const r = document.querySelector('.focus-corner').getBoundingClientRect()
      return [...document.querySelectorAll('.workbar .dock, .composer .send')].every((el) => {
        const b = el.getBoundingClientRect()
        return b.right <= r.left || b.bottom <= r.top || b.left >= r.right || b.top >= r.bottom
      })
    })
  const draft = page.getByLabel('对话输入', { exact: true })
  await page.setViewportSize({ width: 1152, height: 800 })
  await draft.fill('测试\n多行\n草稿')
  await clearOfControls()
  await shot('composer')
  await draft.fill('')
  await page.setViewportSize({ width: 375, height: 750 })
  await clearOfControls()
  await shot('mobile')
  await page.setViewportSize(desktop)
  await docked('bottom')
  await click('暂停', corner)
  await button('继续', corner).waitFor()
  await click('查看当前专注')
  await button('收起专注面板', corner).waitFor()
  assert.equal(await launch.count(), 0)
  await shot('expanded')
  await clearOfControls()
  await click('选择专注音乐', corner)
  await click('完成', page.locator('.fm-library'))
  await click('收起专注面板', corner)
  await page.keyboard.press('Meta+k')
  await page.locator('dialog.search-window[open]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('dialog.search-window[open]').waitFor({ state: 'detached' })
  await page.goto(url + '/#tasks')
  await page.locator('main.page-tasks').waitFor()
  await click('继续', corner)
  await button('暂停', corner).waitFor()
  await drag(720, 130, 'top')
  await drag(1250, 470, 'right')
  await drag(820, 780, 'bottom')
  await drag(155, 430, 'left')
  await page.reload()
  await docked('left')
  await page.setViewportSize({ width: 375, height: 620 })
  await expand()
  await docked('left')
  assert.equal(await corner.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false)
  await shot('narrow')
  await click('收起专注面板', corner)
  await page.setViewportSize(desktop)
  await handle.dblclick()
  await docked('right')
  await docked('bottom')
  await handle.press('ArrowLeft')
  await docked('left')
  await handle.press('Home')
  await docked('right')
  const { note } = await tx(pool, (db) =>
    manageNotes(db, { op: 'create', path: '专注练习', markdown: '沉浸阅读', agentAllowed: false }),
  )
  await page.goto(url + '/#notes/' + note.id)
  const editor = page.locator('.nt-document .cm-content')
  await editor.click()
  await page.keyboard.press('Meta+End')
  await page.keyboard.insertText('随手记录')
  await page.waitForFunction(
    () => document.querySelector('.nt-footer [role=status]')?.textContent === '已保存',
  )
  assert.match(
    (await one(pool, 'SELECT markdown FROM note_pages WHERE id=$1', [note.id])).markdown,
    /随手记录/,
  )
  await button('暂停', corner).waitFor()
  await shot('notes')
  console.log(engine, '✓ 默认宽松、计时、暂停、重复入口、音乐、搜索、多页操作、拖动四边及刷新恢复')
  // Advance the isolated session past the first interval without waiting 25 minutes.
  await pool.query(
    `UPDATE focus_sessions SET "resumedAt"=now()-interval '26 minutes', "phaseEndsAt"=now()-interval '1 minute' WHERE status='running'`,
  )
  await page.reload()
  await click('进入休息', corner)
  await expand()
  await click('跳过休息', corner)
  await corner.getByText(/第 2\/4 轮/).waitFor()
  await click('收起专注面板', corner)
  await page.goto(url + '/#today')
  await draft.fill('这条草稿应当保留')
  const before = page.url()
  await expand()
  await click('结束并结算', corner)
  await button('保存为专注记录', page.locator('.focus-review-form')).waitFor()
  await click('仅保留时长，暂不写记录')
  assert.equal(page.url(), before)
  assert.equal(await draft.inputValue(), '这条草稿应当保留')
  await draft.fill('')
  assert.equal(
    (await pool.query(`SELECT "elapsedSeconds" FROM focus_sessions WHERE status='completed'`)).rows[0]
      .elapsedSeconds >= 1500,
    true,
  )
  console.log(engine, '✓ 到点、休息、下一轮、结算后保留草稿及页面')
  await start({ strict: true })
  await page.reload()
  await overlay.waitFor()
  assert.equal(await corner.count(), 0)
  await page.keyboard.press('Meta+k')
  assert.equal(await page.locator('dialog.search-window[open]').count(), 0)
  await cancel(overlay)
  await start({ stopwatch: true })
  await expand()
  await click('取消专注', corner)
  await click('返回计时器', corner)
  await cancel(corner)
  assert.deepEqual(errors, [])
  console.log(engine, '✓ 严格全屏锁定与恢复、新建仍默认宽松、正计时和取消确认')
} catch (error) {
  await page?.screenshot({ path: '.local/focus-failed-' + engine + '.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close()
}
