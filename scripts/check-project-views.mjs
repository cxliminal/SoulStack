import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { launchChrome } from './ui-browser.mjs'
import { DateTime } from 'luxon'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { manageProjectCategory } from '../server/project-categories.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
let browser, page, server
try {
  // Seed hierarchical categories (工作 -> 赢销通, 百度; 生活 -> 旅游, 健康), projects, milestones & tasks
  const catWork = (
    await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '工作', color: '#3b82f6' }))
  ).record
  const catYxt = (
    await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '赢销通', parentId: catWork.id }))
  ).record
  await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '百度', parentId: catWork.id }))
  const catLife = (
    await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '生活', color: '#10b981' }))
  ).record
  const catHealth = (
    await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name: '健康', parentId: catLife.id }))
  ).record

  const p1 = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'project',
        op: 'create',
        changes: {
          title: '直播工厂',
          goal: '打造直播经营监控台与诊断闭环',
          categoryId: catYxt.id,
          startDate: '2026-12-10',
          dueDate: '2027-01-10',
        },
      }),
    )
  ).record
  const p2 = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'project',
        op: 'create',
        changes: {
          title: '课外阅读',
          goal: '按计划完成 52 本书阅读与笔记沉淀',
          categoryId: catHealth.id,
          startDate: '2026-12-03',
          dueDate: '2027-01-20',
        },
      }),
    )
  ).record
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'milestone',
      op: 'create',
      changes: { title: '直播原型验收', projectId: p1.id, dueDate: '2026-12-25' },
    }),
  )

  const nowDt = DateTime.now().setZone('Asia/Shanghai')
  const todayIso = nowDt.toISODate()
  const yestIso = nowDt.minus({ days: 2 }).toISODate()
  const nextWeekIso = nowDt.plus({ days: 7 }).toISODate()
  const nextMonthIso = nowDt.plus({ days: 18 }).toISODate()

  const seedTasks = [
    {
      title: '设计直播经营监控台漏斗模型',
      projectId: p1.id,
      priority: 'high',
      planDate: todayIso,
      dueDate: nextWeekIso,
      inProgress: true,
    },
    {
      title: '协调前后端视频切片接口联调',
      projectId: p1.id,
      priority: 'high',
      planDate: nextWeekIso,
      dueDate: nextMonthIso,
    },
    {
      title: '补齐上周投放异常复盘报告',
      projectId: p1.id,
      priority: 'high',
      planDate: yestIso,
      dueDate: yestIso,
    },
    {
      title: '阅读《原子习惯》',
      projectId: p2.id,
      priority: 'medium',
      planDate: todayIso,
      dueDate: nextMonthIso,
    },
    { title: '整理书单电子书资源', projectId: p2.id, priority: 'low' },
  ]
  for (const t of seedTasks) {
    await tx(pool, (db) => mutate(db, { kind: 'task', op: 'create', changes: t }))
  }
  const doneTask = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'task',
        op: 'create',
        changes: { title: '完成首版数据指标字典', projectId: p1.id, planDate: yestIso, dueDate: todayIso },
      }),
    )
  ).record
  await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'complete', id: doneTask.id, version: doneTask.version }),
  )
  const cancelTask = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'task',
        op: 'create',
        changes: { title: '旧版周报邮件自动导出（已弃用）', projectId: p1.id, planDate: yestIso },
      }),
    )
  ).record
  await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'cancel', id: cancelTask.id, version: cancelTask.version }),
  )

  server = appFor(pool, { permissions: async () => ({ status: 'granted' }) }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port

  browser = await launchChrome()
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  await mkdir('.local', { recursive: true })

  // 1. Open Projects page & test Hierarchical Category Manager + Drag-and-Drop nesting & promotion
  await page.goto(url + '/#projects')
  await page.getByRole('button', { name: '分类管理' }).click()
  const dlg = page.locator('.soul-page-shell')
  await dlg.getByLabel('新建项目分类名称').fill('旅游')
  await dlg.getByRole('button', { name: '新建分类' }).click()
  const travelRow = dlg.locator('.cat-tree-row', { hasText: '旅游' })
  await travelRow.waitFor()
  assert.equal(await travelRow.getAttribute('data-cat-depth'), '0')

  // Drag 旅游 into the middle of 生活 -> becomes 2nd-level child of 生活!
  const lifeRow = dlg.locator('.cat-tree-row', { hasText: '生活' }).first()
  await travelRow.dragTo(lifeRow)
  await dlg.locator('.cat-tree-row[data-cat-depth="1"]', { hasText: '旅游' }).waitFor()
  await page.screenshot({ path: '.local/category-manager-tree.png', fullPage: false })

  // Create a 1st-level 个人产品 category too for right-click switching later
  await dlg.getByLabel('所属上级分类').selectOption('')
  await dlg.getByLabel('新建项目分类名称').fill('个人产品')
  await dlg.getByRole('button', { name: '新建分类' }).click()
  await dlg.locator('.cat-tree-row[data-cat-depth="0"]', { hasText: '个人产品' }).waitFor()
  await dlg.getByRole('button', { name: '返回' }).click()
  await page.locator('.cat-filter-bar').waitFor()

  // Selecting the root includes all descendants. Its disclosure is an independent control.
  await page.locator('.cat-filter-bar button.directory-select').filter({ hasText: '工作' }).click()
  assert.equal(await page.locator('.project-row').count(), 1)
  await page
    .locator('.cat-subfilter-bar')
    .getByRole('button', { name: /赢销通/ })
    .waitFor()
  const addProject = page.getByRole('button', { name: '添加新项目', exact: true })
  async function checkProjectEntry() {
    await addProject.click()
    await page.getByLabel('项目名称', { exact: true }).waitFor()
    assert.equal(await page.locator('#project-category-select').inputValue(), catWork.id)
    await page
      .locator('form:has(#project-category-select)')
      .getByRole('button', { name: '取消', exact: true })
      .last()
      .click()
    await page.locator('#project-category-select').waitFor({ state: 'detached' })
  }
  await checkProjectEntry()
  await page.getByRole('tab', { name: '卡片' }).click()
  await checkProjectEntry()
  await page.getByRole('tab', { name: '列表' }).click()
  await page.locator('.cat-subfilter-bar').getByRole('button', { name: /百度/ }).click()
  await addProject.waitFor()
  assert.equal(await page.locator('.project-row').count(), 0)
  await page
    .locator('.cat-filter-bar')
    .getByRole('button', { name: /全部分类/ })
    .click()
  assert.equal(await page.locator('.project-row').count(), 2)

  await page.setViewportSize({ width: 1500, height: 940 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: '.local/projects-list.png', fullPage: false, animations: 'disabled' })
  // 2. Cycle through all Project views & test right-click context menus
  await page.getByRole('tab', { name: '卡片' }).click()
  await page.locator('[data-view="project-cards"] .entity-card').first().waitFor()
  await addProject.waitFor()
  await page.waitForTimeout(500)
  await page.screenshot({ path: '.local/projects-cards.png', fullPage: false, animations: 'disabled' })
  await page.setViewportSize({ width: 1366, height: 900 })

  // Right-click a project card -> hover "切换分类" -> capture screenshot -> switch category to 个人产品
  const liveCard = page.locator('[data-view="project-cards"] .entity-card', { hasText: '直播工厂' })
  await liveCard.click({ button: 'right' })
  const ctxMenu = page.locator('.ctx-menu')
  await ctxMenu.waitFor()
  await ctxMenu.getByRole('menuitem', { name: /切换分类/ }).hover()
  await ctxMenu.locator('.ctx-submenu').waitFor()
  await page.screenshot({ path: '.local/context-menu.png', fullPage: false })
  await ctxMenu.locator('.ctx-submenu').getByRole('menuitem', { name: '个人产品' }).click()
  await ctxMenu.waitFor({ state: 'detached' })
  await liveCard.locator('.cat-pill', { hasText: '个人产品' }).waitFor()

  // Right-click the project card again -> change status to 已完成 -> verify badge updates, then restore to 进行中
  await liveCard.click({ button: 'right' })
  await ctxMenu.waitFor()
  await ctxMenu.getByRole('menuitem', { name: /修改状态/ }).hover()
  await ctxMenu.locator('.ctx-submenu').getByRole('menuitem', { name: '已完成' }).click()
  await ctxMenu.waitFor({ state: 'detached' })
  await liveCard.locator('.badge.completed').waitFor()
  await liveCard.click({ button: 'right' })
  await ctxMenu.waitFor()
  await ctxMenu.getByRole('menuitem', { name: /修改状态/ }).hover()
  await ctxMenu.locator('.ctx-submenu').getByRole('menuitem', { name: '进行中' }).click()
  await ctxMenu.waitFor({ state: 'detached' })
  await liveCard.locator('.badge.active').waitFor()

  // Right-click a category filter chip -> change color inline
  await page
    .locator('.cat-filter-bar')
    .getByRole('button', { name: /个人产品/ })
    .click({ button: 'right' })
  await ctxMenu.waitFor()
  await ctxMenu.getByRole('menuitem', { name: /切换分类颜色/ }).hover()
  await ctxMenu.locator('.ctx-color-btn').nth(4).click()
  await ctxMenu.waitFor({ state: 'detached' })

  await page.getByRole('tab', { name: '看板' }).click()
  await page.locator('[data-view="project-board"] .kanban-col').first().waitFor()

  await page.getByRole('tab', { name: '甘特图' }).click()
  await page.locator('[data-view="projects-gantt"] .gantt-bar').first().waitFor()
  await page.screenshot({ path: '.local/projects-gantt.png', fullPage: false })
  const desktop = page.viewportSize()
  await page.setViewportSize({ width: 375, height: 740 })
  await page.waitForFunction(() => {
    const pane = document.querySelector('.gantt-scroll')
    const label = pane.querySelector('.gantt-sticky-col').getBoundingClientRect()
    const marker = pane.querySelector('.gantt-header .gantt-today-line').getBoundingClientRect()
    const width = pane.getBoundingClientRect().right - label.right
    return marker.left > label.right && marker.left < label.right + width * 0.6
  })
  const timeline = page.getByRole('region', { name: '甘特图时间轴' })
  await timeline.evaluate((el) => (el.scrollLeft = 420))
  await page.setViewportSize({ width: 430, height: 740 })
  await timeline.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await timeline.evaluate((el) => el.scrollLeft), 420, '调整宽度保留手动定位的日期')
  await page.setViewportSize(desktop)
  await page.getByRole('button', { name: '回到今天', exact: true }).click()

  await page.getByRole('tab', { name: '日历' }).click()
  await page.locator('[data-view="projects-calendar"] .mini-cal-cell').first().waitFor()

  await page.getByRole('tab', { name: '表格' }).click()
  await page.locator('[data-view="project-table"] tbody tr').first().waitFor()

  await page.getByRole('tab', { name: '分类树' }).click()
  await page.locator('[data-view="project-tree"] .cat-tree-group').first().waitFor()

  // 3. Open Tasks page -> verify all 5 unified visual states, test right-click & cycle through all 7 views
  await page.goto(url + '/#tasks')
  const taskStates = ['notStarted', 'inProgress', 'delayed', 'completed', 'cancelled']
  for (const st of taskStates) {
    await page
      .locator('.task-row.state-' + st)
      .first()
      .waitFor()
  }
  await page.locator('.status-legend').waitFor()
  await page.screenshot({ path: '.local/tasks-list-states.png', fullPage: false })

  const firstTaskRow = page.locator('.task-row', { hasText: '整理书单电子书资源' })
  await firstTaskRow.click({ button: 'right' })
  await ctxMenu.getByRole('menuitem', { name: /修改状态/ }).hover()
  await ctxMenu.locator('.ctx-submenu').getByRole('menuitem', { name: '进行中' }).click()
  await page.locator('.task-row.state-inProgress', { hasText: '整理书单电子书资源' }).waitFor()
  await firstTaskRow.click({ button: 'right' })
  await ctxMenu.waitFor()
  await ctxMenu.getByRole('menuitem', { name: /设置优先级/ }).hover()
  await ctxMenu.locator('.ctx-submenu').getByRole('menuitem', { name: '高优先级' }).click()
  await ctxMenu.waitFor({ state: 'detached' })

  // Duplicate task via right-click
  await firstTaskRow.click({ button: 'right' })
  await ctxMenu.waitFor()
  await ctxMenu.getByRole('menuitem', { name: '复制一条新待办' }).click()
  await ctxMenu.waitFor({ state: 'detached' })
  await page.locator('.task-row', { hasText: '整理书单电子书资源（副本）' }).waitFor()

  for (const [tabName, selector, shot] of [
    ['卡片', '[data-view="task-cards"] .entity-card.state-delayed', '.local/tasks-cards-states.png'],
    ['看板', '[data-view="task-board"] .kanban-card.state-delayed', '.local/tasks-board-states.png'],
    ['甘特图', '[data-view="tasks-gantt"] .gantt-bar.is-task-state', '.local/tasks-gantt-states.png'],
    ['日历', '[data-view="tasks-calendar"] .cal-cell[data-cell-date] .cal-pill', null],
    ['表格', '[data-view="task-table"] tbody tr.state-delayed', '.local/tasks-table-states.png'],
    ['四象限', '[data-view="task-matrix"] .matrix-item', '.local/tasks-matrix.png'],
  ]) {
    await page.getByRole('tab', { name: tabName }).click()
    await page.locator(selector).first().waitFor()
    if (tabName === '看板') {
      const board = page.locator('[data-view="task-board"]')
      assert.deepEqual(
        await board.locator('.kanban-cards').evaluateAll((cols) => cols.map((col) => col.dataset.scrollPane)),
        taskStates,
      )
      assert.equal(await board.getByRole('button', { name: '在 已延误 下新建待办' }).count(), 0)
      const move = board.getByLabel('移动待办 补齐上周投放异常复盘报告')
      await move.selectOption('inProgress')
      await board.locator('.kanban-card.state-delayed .badge[title="已延误 2 天 · 进行中"]').waitFor()
      await board.getByRole('button', { name: '补齐上周投放异常复盘报告' }).click()
      const states = page.getByRole('group', { name: '待办状态' })
      await states.getByRole('button', { name: '进行中', pressed: true }).waitFor()
      await states.getByRole('button', { name: '已完成' }).click()
      await page.locator('.task-hero-badges .badge.completed', { hasText: '已完成 · 延误 2 天' }).waitFor()
      await states.getByRole('button', { name: '进行中' }).click()
      await page.locator('.task-hero-badges .badge.delayed', { hasText: '已延误 2 天 · 进行中' }).waitFor()
      await page.getByRole('button', { name: '返回待办', exact: true }).click()
      await board.waitFor()
      await board.getByRole('button', { name: '在 进行中 下新建待办' }).click()
      const editor = page.locator('[data-page-surface] form.editor')
      assert.equal(
        await editor.getByRole('combobox', { name: '状态', exact: true }).inputValue(),
        'inProgress',
      )
      await editor.getByLabel('标题', { exact: true }).fill('整理下一阶段的选题')
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await board.locator('.kanban-card.state-inProgress', { hasText: '整理下一阶段的选题' }).waitFor()
    }
    if (tabName === '表格') {
      const change = page.getByLabel('修改待办状态 补齐上周投放异常复盘报告')
      assert.equal(await change.inputValue(), 'inProgress')
      await change.selectOption('notStarted')
      await page.locator('tr.state-delayed .badge[title="已延误 2 天 · 未开始"]').waitFor()
    }
    if (tabName === '四象限') {
      for (const state of taskStates)
        await page
          .locator('.matrix-item.state-' + state)
          .first()
          .waitFor()
    }
    if (shot) await page.screenshot({ path: shot, fullPage: false, animations: 'disabled' })
  }

  // A crowded month exercises all seven scroll areas with the same records.
  const longName = '摄影集拍摄及出版计划'.repeat(28)
  await pool.query('UPDATE projects SET title = $1 WHERE id = $2', [longName, p2.id])
  await pool.query(
    `INSERT INTO tasks(title, "planDate", priority, "projectId")
     SELECT '滚动测试 ' || i, date_trunc('month', $1::date)::date + (i % 28), 'high', $2
     FROM generate_series(1,112) AS i`,
    [todayIso, p1.id],
  )
  await page.reload()
  await page.locator('.task-panel').waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 375, height: 740 },
  ]) {
    await page.setViewportSize(viewport)
    for (const [name, selector] of [
      ['列表', '.collection-list'],
      ['卡片', '[data-task-view="cards"]'],
      ['看板', '.kanban-cards'],
      ['甘特图', '.gantt-scroll'],
      ['日历', '[data-view="tasks-calendar"] .cal-grid-wrap'],
      ['四象限', viewport.width > 720 ? '.q1 .matrix-items' : '[data-task-view="matrix"]'],
      ['表格', '.data-table-wrap'],
    ]) {
      await page.getByRole('tab', { name, exact: true }).click()
      const area = page.locator(selector).first()
      await area.waitFor()
      if (name === '四象限') {
        const overflow = await page.locator('.q1 .matrix-items').evaluate((el) => getComputedStyle(el).overflowY)
        assert.equal(overflow, viewport.width > 720 ? 'auto' : 'visible', '窄屏四象限应只滚动外层列表')
      }
      const result = await area.evaluate(async (element) => {
        const toolbar = document.querySelector('.task-panel .view-toolbar')
        const start = toolbar.getBoundingClientRect().top
        element.scrollTop = element.scrollHeight
        if (element.matches('.data-table-wrap, .gantt-scroll')) element.scrollLeft = element.scrollWidth
        await new Promise(requestAnimationFrame)
        const doc = document.documentElement
        const header = element.querySelector('thead th, .gantt-header')
        const bounds = element.getBoundingClientRect()
        const headerTop = header?.getBoundingClientRect().top
        return {
          inner: element.scrollTop > 0 || element.scrollHeight <= element.clientHeight,
          overflow: Math.max(doc.scrollWidth - innerWidth, doc.scrollHeight - innerHeight),
          fixed: toolbar.getBoundingClientRect().top === start && scrollY === 0,
          sticky: !header || Math.abs(headerTop - bounds.top) < 3,
          height: element.clientHeight,
        }
      })
      const where = viewport.width + 'px ' + name
      assert.ok(result.inner && result.height > 90, where + ' 内容区域无法滚动或高度不足')
      assert.ok(result.overflow <= 1 && result.fixed, where + ' 页面不应溢出或带动工具栏')
      assert.ok(result.sticky, where + ' 表头应固定')
      if (selector === '.kanban-cards' && viewport.width === 375) {
        // A horizontal trackpad gesture over the vertical list should move the board.
        await area.hover()
        // Test a mid-column reading position, away from the rounded bottom edge.
        const top = await area.evaluate((el) => {
          el.scrollTop = Math.floor(el.scrollTop / 2)
          return el.scrollTop
        })
        for (let i = 0; i < 4; i++) await page.mouse.wheel(100, 0)
        await page.waitForFunction(() => document.querySelector('.kanban-board').scrollLeft > 0, null, {
          timeout: 4000,
        })
        assert.equal(await area.evaluate((el) => el.scrollTop), top, '横滑看板时应保留列内阅读位置')
      }
    }
  }
  const table = page.locator('[data-view="task-table"]')
  const last = table.locator('tbody tr').last()
  const lastTitle = last.locator('.table-task-link')
  // Click the visible sticky cell directly. Locator.click would scroll its
  // original table position into view before dispatching the click.
  const hit = await lastTitle.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const x = rect.x + rect.width / 2
    const y = rect.y + rect.height / 2
    return el.contains(document.elementFromPoint(x, y)) && { x, y }
  })
  assert.ok(hit, '表格双向滚动后末行标题仍可点击')
  const offsets = () => table.evaluate((el) => [el.scrollTop, el.scrollLeft])
  const beforeDetails = await offsets()
  await page.mouse.click(hit.x, hit.y)
  await page.getByRole('button', { name: '返回待办', exact: true }).click()
  await table.waitFor()
  assert.deepEqual(await offsets(), beforeDetails, '返回待办应恢复表格的纵横滚动位置')
  await table.getByRole('button', { name: '计划日期', exact: true }).click()
  await table.locator('th[aria-sort="descending"]').waitFor()
  assert.equal(await table.evaluate((node) => node.scrollTop), 0)
  await table.evaluate((node) => (node.scrollLeft = 0))
  await table.focus()
  for (const header of await table.locator('th button').all()) {
    await page.keyboard.press('Tab')
    assert.ok(
      await header.evaluate((button) => {
        const r = button.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return button === document.activeElement && button.contains(hit)
      }),
      '键盘选中的表头应在可见区域内',
    )
  }
  await page.getByRole('tab', { name: '看板', exact: true }).click()
  await page.getByRole('button', { name: '按项目', exact: true }).click()
  const longColumn = page.locator('.kanban-col').filter({
    has: page.locator('.kanban-col-title').filter({ hasText: longName }),
  })
  assert.ok(
    await longColumn.locator('.kanban-cards').evaluate((node) => node.clientHeight > 90),
    '项目名称很长时也应留出滚动任务的空间',
  )
  await pool.query('UPDATE projects SET title = $1 WHERE id = $2', [p2.title, p2.id])
  await page.goto(url + '/#project/' + p1.id)
  await page.locator('.project-actions').getByRole('tab', { name: '表格' }).click()
  await table.waitFor()
  assert.ok(
    await table.evaluate((node) => node.scrollHeight > node.clientHeight && node.clientHeight < innerHeight),
    '项目下的关联待办也要在面板内滚动',
  )
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  console.log('✓ 待办七种视图独立滚动，固定表头与标题列，桌面和手机均未撑开页面')

  // 4. Mobile 375px overflow check on Projects Cards view
  await page.goto(url + '/#projects')
  await page.getByRole('tab', { name: '卡片' }).click()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.waitForTimeout(150)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(overflow, false, '移动端 375px 不应出现水平溢出')
  await page.screenshot({ path: '.local/projects-mobile.png', fullPage: false })

  assert.deepEqual(errors, [], '浏览器不应有控制台或未捕获异常：' + errors.join('; '))
  console.log('✓ Project Categories & Multi-Views Chrome E2E passed (desktop + mobile)')
} finally {
  if (browser) await browser.close()
  if (server) server.close()
  await close()
}
