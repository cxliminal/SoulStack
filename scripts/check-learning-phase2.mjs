import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { engine, launchUiBrowser } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
const unexpected = async () => {
  errors.push('手动操作调用了模型')
  throw new Error('unexpected')
}
let browser, page, server
try {
  // Seed one contact (mentor/recommender) and one learning plan with a stage
  const mentor = (
    await tx(pool, (db) => mutate(db, { kind: 'person', op: 'create', changes: { title: '林舟', organization: '算法组' } }))
  ).record
  const plan = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'learningPlan',
        op: 'create',
        changes: {
          title: '算法与数据结构精进',
          goal: '熟练掌握树、图与动态规划',
          startDate: '2026-12-10',
          targetDate: '2027-01-20',
        },
      }),
    )
  ).record
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'learningStage',
      op: 'create',
      changes: { planId: plan.id, title: '阶段一：树与图基础', startDate: '2026-12-10', targetDate: '2026-12-25' },
    }),
  )

  server = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: unexpected,
    tagger: unexpected,
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  await mkdir('.local', { recursive: true })
  browser = await launchUiBrowser()
  page = await browser.newPage({
    serviceWorkers: 'block',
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
      [...document.querySelectorAll('html,main,.learning-detail,.learning-overview,.heatmap-card,[data-page-surface]')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    )
    assert.deepEqual(over, [])
  }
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

  // 1. Go to plan detail -> 间隔复习 tab -> create 2 cards (SM-2 + Ebbinghaus)
  // A direct link can load the route before the workspace has arrived.
  // Keep the request pending until that exact state has been rendered.
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/state', async (route) => {
    await gate
    await route.continue()
  })
  try {
    await page.goto(url + '/#learning/' + plan.id)
    await page.locator('.learning-detail [role="status"]').waitFor()
    assert.equal(await page.getByText(/未找到该学习计划/).count(), 0)
  } finally {
    release()
  }
  await page.getByRole('button', { name: /间隔复习/ }).click()
  await page.unroute('**/api/state')

  await btn('新建卡片').click()
  let dlg = page.locator('[data-page-surface]')
  await dlg.getByLabel(/卡片标题/).fill('BST 中序遍历性质')
  await dlg.getByLabel(/^正面/).fill('二叉搜索树（BST）中序遍历的结果有什么特点？')
  await dlg.getByLabel(/^背面/).fill('得到严格递增的有序序列。')
  await btn('保存卡片', dlg).click()
  await dlg.waitFor({ state: 'detached' })

  await btn('新建卡片').click()
  dlg = page.locator('[data-page-surface]')
  await dlg.getByLabel(/卡片标题/).fill('Dijkstra 适用前提')
  await dlg.getByLabel('卡片类型').selectOption('mistake')
  await dlg.getByLabel('间隔算法').selectOption('ebbinghaus')
  await dlg.getByLabel(/^正面/).fill('Dijkstra 最短路算法能处理负权边吗？')
  await dlg.getByLabel(/^背面/).fill('不能，需要无负权边；有负权边用 Bellman-Ford 或 SPFA。')
  await btn('保存卡片', dlg).click()
  await dlg.waitFor({ state: 'detached' })

  // Check the badge as the user sees it. The closed menu is unmounted.
  const checkReviewBadge = async (expected) => {
    await btn('更多功能').click()
    const link = page.locator('.app-library:popover-open a[href="#learning"]')
    await link.waitFor()
    const badge = link.locator('.launch-count')
    if (expected) {
      await badge.waitFor()
      assert.equal(await badge.innerText(), String(expected))
    } else assert.equal(await badge.count(), 0)
    await btn('关闭菜单').click()
    await link.waitFor({state:'detached'})
  }
  await checkReviewBadge(2)

  // 2. Run flashcard review queue for both cards
  await page.getByRole('button', { name: /开始复习（2）/ }).click()
  dlg = page.locator('main.page-review')
  await dlg.locator('.review-progress-head strong').filter({hasText:/1 \/ 2/}).waitFor()
  await btn('查看答案（空格）', dlg).click()
  await dlg.getByRole('button', { name: /记住了/ }).click()
  await dlg.locator('.review-progress-head strong').filter({hasText:/2 \/ 2/}).waitFor()
  await btn('查看答案（空格）', dlg).click()
  await dlg.getByRole('button', { name: /很熟练/ }).click()
  await dlg.getByText(/本轮复习完成/).waitFor()
  await dlg.getByText(/回忆正确率 100%/).waitFor()
  await btn('完成并返回', dlg).click()
  await dlg.waitFor({ state: 'detached' })
  await checkReviewBadge(0)

  // 3. Switch to 资料与卡点 tab -> add resource + bump +5 + sync evidence
  await page.getByRole('button', { name: /资料与卡点/ }).click()
  await btn('添加资料').click()
  dlg = page.locator('[data-page-surface]')
  await dlg.getByLabel('资料名称').fill('《算法导论》')
  await dlg.getByLabel('当前进度').fill('40')
  await dlg.getByLabel('总进度（选填）').fill('800')
  await dlg.getByLabel('推荐人 / 导师（人脉）').selectOption(mentor.id)
  await btn('保存资料', dlg).click()
  await dlg.waitFor({ state: 'detached' })

  const resCard = page.locator('.resource-card', { hasText: '《算法导论》' })
  await resCard.waitFor()
  await resCard.getByText('推荐人：林舟').waitFor()
  await btn('+5 页', resCard).click()
  await resCard.getByText(/45 \/ 800 页/).waitFor()

  // Sync progress to evidence entry
  await btn('同步记证据', resCard).click()
  dlg = page.locator('[data-page-surface]')
  await dlg.getByLabel('学习时长（分钟）').fill('50')
  await btn('保存', dlg).click()
  await dlg.waitFor({ state: 'detached' })

  // 4. Add an open blocker linked to mentor -> resolve + auto convert to review card!
  await btn('记录卡点').click()
  dlg = page.locator('[data-page-surface]')
  await dlg.getByLabel('卡点 / 疑问简述').fill('红黑树左旋右旋的触发条件容易混')
  await dlg.getByLabel('请教对象（人脉）').selectOption(mentor.id)
  await btn('保存卡点', dlg).click()
  await dlg.waitFor({ state: 'detached' })

  const blockerCard = page.locator('.blocker-card', { hasText: '红黑树左旋右旋的触发条件容易混' })
  await blockerCard.waitFor()
  await btn('标记已解决', blockerCard).click()
  dlg = page.locator('[data-page-surface]')
  await dlg.getByLabel('我的理解 / 解答').fill('看叔节点颜色：红叔变色向上传导，黑叔按 LL/LR/RR/RL 旋转后染色。')
  await btn('确认解决', dlg).click()
  await dlg.waitFor({ state: 'detached' })

  // Verify the converted mistake card now exists and shows as due (badge 1)
  await checkReviewBadge(1)
  await shot('learning-phase2-desktop')

  // 5. Go to #learning overview -> verify review settings + interactive heatmap click
  await page.goto(url + '/#learning')
  await btn('复习提醒').click()
  dlg = page.locator('main.page-review-settings')
  await dlg.getByLabel('提醒时间（北京时间）').fill('21:30')
  await btn('保存设置', dlg).click()
  await dlg.waitFor({ state: 'detached' })
  await page.getByText('每日 21:30 提醒').waitFor()

  // Click today's active cell in heatmap & verify traceable day details
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
  await page.locator(`.heatmap-cell[data-date="${today}"]`).click()
  await page.locator('.heatmap-day-detail').getByText(/真实学习明细/).waitFor()
  await page.locator('.heatmap-day-detail').getByText(/2 次复习/).waitFor()
  await layout()

  // 6. Mobile 375px layout check
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(url + '/#learning/' + plan.id)
  await page.getByRole('button', { name: /资料与卡点/ }).click()
  await shot('learning-phase2-mobile')

  await page.goto(url + '/#learning/' + mentor.id)
  await page.getByText(/未找到该学习计划/).waitFor()
  assert.equal(await page.locator('.learning-detail').getByText(mentor.title).count(), 0)
  await btn('返回学习列表').click()
  await page.locator('.learning-overview').waitFor()

  assert.deepEqual(errors, [])
  console.log(engine, 'learning Phase 2 acceptance passed (desktop + mobile, zero overflow, zero errors)')
} finally {
  await browser?.close()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await close()
}
