import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { engine, launchUiBrowser } from './ui-browser.mjs'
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
  const state = async () => (await fetch(url + '/api/state')).json()
  await mkdir('.local', { recursive: true })
  browser = await launchUiBrowser()
  page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  page.setDefaultTimeout(6500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const layout = async () => {
    const over = await page.evaluate(() =>
      [...document.querySelectorAll('html,main,.learning-detail,.learning-overview,.focus-overlay,.focus-card,[data-page-surface]')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    )
    assert.deepEqual(over, [])
  }
  const shot = async (name) => {
    await layout()
    const toast = page.locator('.toast .toast-text').last()
    if ((await toast.isVisible()) && (await page.locator('.focus-overlay').count()) === 0)
      await toast.evaluateAll((nodes) => nodes[0]?.click())
    const size = page.viewportSize()
    const height = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.setViewportSize({ ...size, height })
    await page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled' })
    await page.setViewportSize(size)
  }

  // 1. Navigate to Learning page & create plan from template
  await page.goto(url + '/#learning')
  await btn('新建学习计划').click()
  const dialog = page.locator('[data-page-surface]')
  await dialog.getByRole('button', { name: /技能实战/ }).click()
  await dialog.getByLabel('学习计划名称').fill('Rust 系统编程实战')
  await dialog.getByLabel('学习目标').fill('四周掌握所有权并完成一个本机 CLI 工具')
  await dialog.getByLabel('计划开始日期').fill('2026-12-18')
  await dialog.getByLabel('目标完成日期').fill('2027-01-18')
  await dialog.getByLabel('每周目标时长（分钟）').fill('300')
  await dialog.getByLabel('每周目标天数').fill('4')
  await btn('保存', dialog).click()
  await dialog.waitFor({ state: 'detached' })

  // Verify navigated to plan detail with 3 template stages
  await page.getByRole('heading', { name: 'Rust 系统编程实战' }).waitFor()
  const stageCards = page.locator('.stage-card[data-stage-id]')
  assert.equal(await stageCards.count(), 3)

  // 2. Add a learning task inside Stage 1
  const firstStage = stageCards.first()
  const quickInput = firstStage.locator('input[placeholder*="添加学习待办"]')
  await quickInput.fill('完成所有权与借用 10 道练习')
  // Starting the next task while a write is pending must not erase it when
  // the first request resolves. Pause just the save, not the refresh.
  const pendingWrite = Promise.withResolvers()
  await page.route('**/api/records', async (route) => {
    await pendingWrite.promise
    await route.continue()
  }, { times: 1 })
  const sent = page.waitForRequest('**/api/records')
  try {
    await quickInput.press('Enter')
    await sent
    await quickInput.fill('下一条待办草稿')
  } finally {
    pendingWrite.resolve()
  }
  await firstStage.getByText('完成所有权与借用 10 道练习').waitFor()
  await page.waitForFunction(() => !document.querySelector('.stage-card .quick button.link:disabled'))
  assert.equal(await quickInput.inputValue(), '下一条待办草稿')
  const detailTabs = page.getByRole('group', { name: '学习计划内容' })
  await detailTabs.getByRole('button', { name: /^证据与心得/ }).click()
  await quickInput.waitFor({ state: 'detached' })
  await detailTabs.getByRole('button', { name: /^路线图/ }).click()
  assert.equal(await quickInput.inputValue(), '下一条待办草稿')
  assert.equal(await stageCards.nth(1).locator('.quick input').inputValue(), '')
  await quickInput.fill('')

  // Verify the task also appears in #tasks with learning plan badge
  await page.goto(url + '/#tasks')
  const taskRow = page.locator('.task-row', { hasText: '完成所有权与借用 10 道练习' })
  await taskRow.waitFor()
  await taskRow.getByText('Rust 系统编程实战').waitFor()

  // Return to plan detail
  const s1 = await state()
  const plan = s1.records.find((r) => r.kind === 'learningPlan')
  await page.goto(url + '/#learning/' + plan.id)
  await page.getByRole('heading', { name: 'Rust 系统编程实战' }).waitFor()

  // 3. Soft completion guard on Stage 1 (has open task & 0 evidence)
  await firstStage.locator('.stage-head button.check').click()
  const guardDialog = page.locator('[data-page-surface]')
  await guardDialog.getByText(/尚未记录进度证据/).waitFor()
  await btn('先补记证据 / 心得', guardDialog).click()

  // Entry editor opens pre-bound to plan & stage
  const entryDialog = page.locator('[data-page-surface]')
  await entryDialog.getByLabel('记录标题').fill('第 1 天所有权练习与复盘')
  await entryDialog.getByLabel('学习时长（分钟）').fill('45')
  await entryDialog.getByRole('textbox', { name: /进度证据/ }).fill('完成官方 Rustlings ownership 全部 6 题，编译一次通过')
  await entryDialog.getByRole('button', { name: '插入复盘模板' }).click()
  await btn('保存', entryDialog).click()
  await entryDialog.waitFor({ state: 'detached' })

  // Switch to Entries tab & verify entry rendered
  await page.getByRole('button', { name: /证据与心得/ }).click()
  const entryCard = page.locator('.entry-card', { hasText: '第 1 天所有权练习与复盘' })
  await entryCard.waitFor()
  await entryCard.getByText('完成官方 Rustlings ownership 全部 6 题，编译一次通过').waitFor()

  // Switch back to Roadmap tab
  await page.getByRole('button', { name: /路线图/ }).click()

  // 4. Launch Pomodoro timer & verify fullscreen FocusOverlay blocks ALL pages until manual Stop/Cancel
  await btn('开启专注').click()
  const focusDialog = page.locator('main.page-focus')
  await btn('严格', focusDialog).click()
  await btn('开始专注', focusDialog).click()
  await focusDialog.waitFor({ state: 'detached' })

  const focusOverlay = page.locator('.focus-overlay')
  await focusOverlay.waitFor()
  await focusOverlay.getByText(/番茄专注/).waitFor()
  await focusOverlay.getByText(/专注期间已锁定 Soul Stack 其他页面/).waitFor()
  await shot('focus-fullscreen')

  // Verify navigating to #today, #tasks, #people STILL shows fullscreen focus card & Cmd+K is blocked
  for (const hash of ['#today', '#tasks', '#people']) {
    await page.goto(url + '/' + hash)
    await focusOverlay.waitFor()
    const box = await focusOverlay.boundingBox()
    assert.ok(box && box.width >= 1360 && box.height >= 890, `Fullscreen focus overlay must cover ${hash}`)
  }
  await page.keyboard.press('Meta+k')
  assert.equal(await page.locator('[data-page-surface], dialog.search-window').count(), 0)

  await btn('暂停', focusOverlay).click()
  await focusOverlay.getByText(/已暂停/).waitFor()
  // Seed real elapsed time in this isolated session so the plan can count it.
  await pool.query(
    `UPDATE focus_sessions SET "elapsedSeconds"=120,"phaseElapsedSeconds"=120 WHERE status='paused'`,
  )
  await btn('继续', focusOverlay).click()
  await btn('结束并结算', focusOverlay).click()

  // Settlement modal appears and fullscreen lock is lifted
  const settleDialog = page.locator('main.page-focus-settle')
  await settleDialog.locator('.focus-review-source').filter({ hasText: plan.title }).waitFor()
  const settlementURL = page.url()
  assert.match(settlementURL, /#focus-settle\/[0-9a-f-]{36}$/)
  await page.reload()
  await settleDialog.locator('.focus-review-source').filter({ hasText: plan.title }).waitFor()
  await settleDialog.locator('[name="evidenceText"]').fill('完成第二组所有权练习')
  await settleDialog.getByRole('checkbox', { name: /另存一份学习记录/ }).check()
  await btn('保存为专注记录', settleDialog).click()
  await settleDialog.waitFor({ state: 'detached' })
  assert.equal(await focusOverlay.count(), 0)
  const settled = (await state()).focus.recent.find((s) => settlementURL.endsWith(s.id))
  assert.ok(settled.reviewTitle && settled.loggedEntryId)
  assert.equal(settled.planId, plan.id)

  await page.goto(settlementURL)
  await btn('保存修改', settleDialog).waitFor()
  assert.equal(await settleDialog.locator('[name="evidenceText"]').inputValue(), '完成第二组所有权练习')
  assert.equal(await btn('保存为专注记录', settleDialog).count(), 0)
  await page.goto(url+'/#focus-settle/00000000-0000-0000-0000-000000000000')
  await settleDialog.getByText('找不到这次已结束的专注。',{exact:true}).waitFor()
  assert.equal(await btn('保存为专注记录', settleDialog).count(), 0)
  // Also test manual cancel flow (取消专注 -> 确认取消 unlocks cleanly)
  await page.goto(url + '/#learning/' + plan.id)
  await btn('开启专注').click()
  await btn('严格', page.locator('main.page-focus')).click()
  await btn('开始专注', page.locator('main.page-focus')).click()
  await focusOverlay.waitFor()
  await btn('取消专注', focusOverlay).click()
  await btn('确认取消', focusOverlay).click()
  await focusOverlay.waitFor({ state: 'detached' })

  // 5. Simulate AI chat creating a 3-level learning plan chain & batch approve in UI
  await chat(
    pool,
    { text: '建一个英语口语学习计划，第一阶段跟读播客，明天早起跟读 20 分钟' },
    async () => ({
      summary: '已生成英语口语学习计划、阶段与待办提案，请批量或逐项确认。',
      actions: [
        {
          kind: 'learningPlan',
          op: 'create',
          targetId: null,
          evidence: '建一个英语口语学习计划',
          dependsOn: null,
          changes: { title: '英语口语进阶计划', goal: '30 天流利日常表达' },
        },
        {
          kind: 'learningStage',
          op: 'create',
          targetId: null,
          evidence: '第一阶段跟读播客',
          dependsOn: 0,
          changes: { title: '阶段一：播客跟读' },
        },
        {
          kind: 'task',
          op: 'create',
          targetId: null,
          evidence: '明天早起跟读 20 分钟',
          dependsOn: 1,
          changes: { title: '跟读播客 20 分钟', planDate: '2026-12-19' },
        },
      ],
    }),
  )
  await page.goto(url + '/#chat/pending')
  await page.getByLabel('全选', { exact: true }).check()
  await btn('批量批准').click()
  const confirmBatch = page.locator('[data-page-surface]')
  await confirmBatch.getByRole('button', { name: '确认批准' }).click()
  await confirmBatch.waitFor({ state: 'detached' })

  // Verify the AI-created plan appears on #learning
  await page.goto(url + '/#learning')
  await page.getByText('英语口语进阶计划').waitFor()
  await layout()

  // Plan and stage words can be combined. Both the detail back button and
  // browser history should return to the same search and status filter.
  const list = page.locator('.learning-plans')
  const search = list.getByLabel('搜索学习计划')
  const allPlans = btn('全部', list)
  await allPlans.click()
  await search.fill('英语  播客')
  const match = list.locator('.learning-card')
  await match.getByText('定位阶段 · 阶段一：播客跟读').waitFor()
  assert.equal(await match.count(), 1)
  await match.click()
  const selected = page.locator('.stage-card:focus')
  await selected.waitFor()
  assert.equal(await selected.getAttribute('aria-label'), '阶段一：播客跟读')
  assert.equal(await selected.getAttribute('data-stage-id'), new URL(page.url()).hash.split('/').at(-1))
  await btn('返回学习列表').click()
  await list.waitFor()
  assert.equal(await search.inputValue(), '英语  播客')
  assert.equal(await allPlans.getAttribute('aria-pressed'), 'true')
  await search.fill('ＲＵＳＴ　cli')
  await match.click()
  await page.getByRole('heading', { name: 'Rust 系统编程实战' }).waitFor()
  await page.goBack()
  await list.waitFor()
  assert.equal(await search.inputValue(), 'ＲＵＳＴ　cli')
  assert.equal(await allPlans.getAttribute('aria-pressed'), 'true')
  await layout()

  // 6. Mobile 375px layout check
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(url + '/#learning/' + plan.id)
  await page.getByRole('heading', { name: 'Rust 系统编程实战' }).waitFor()
  await shot('learning-mobile')

  assert.deepEqual(errors, [])
  console.log(engine, 'learning acceptance passed (desktop + mobile, zero overflow, zero errors)')
} finally {
  await browser?.close()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await close()
}
