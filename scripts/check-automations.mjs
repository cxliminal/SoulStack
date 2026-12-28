import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { local, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
await pool.query('UPDATE notification_channels SET enabled=false')
const errors = []
const unexpected = async () => {
  errors.push('意外调用了对话模型')
  throw new Error('unexpected')
}
let browser, page, server
try {
  // The completion timestamp and this week's report both use the local day.
  const now = local()
  const today = now.toISODate()
  const overdueDate = now.minus({ days: 3 }).toISODate()
  const nextMonday = now.startOf('week').plus({ weeks: 1 }).toISODate()
  const doneTask = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'task', op: 'create', changes: { title: '发布 Soul Stack 学习模块', planDate: today } }),
    )
  ).record
  await tx(pool, (db) => mutate(db, { kind: 'task', op: 'complete', id: doneTask.id, version: doneTask.version }))

  const overdueTask = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'task', op: 'create', changes: { title: '整理 Q4 技术复盘文档', dueDate: overdueDate } }),
    )
  ).record

  const plan = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: '分布式系统精读' } }),
    )
  ).record
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'learningEntry',
      op: 'create',
      changes: { planId: plan.id, title: '完成 Raft 共识章节笔记', studiedOn: today, durationMinutes: 60 },
    }),
  )

  const automationModel = async ({ automationName, metrics, records }) => {
    const overdue = records.find((r) => r.id === overdueTask.id)
    return {
      inboxTitle: `${automationName} · 本周完成 ${metrics.tasks?.completedInWindow ?? 0} 项，学习 ${metrics.learning?.studyMinutesInWindow ?? 0} 分钟`,
      inboxSummary: '本周按实际完成时间完成 1 项待办、累计学习 60 分钟；另有 1 项逾期待办建议顺延至下周一。',
      hasFindings: true,
      sections: [
        {
          heading: '本周真实产出',
          bullets: [
            `已完成 ${metrics.tasks?.completedInWindow ?? 0} 条待办（含「发布 Soul Stack 学习模块」）`,
            `学习累计投入 ${metrics.learning?.studyMinutesInWindow ?? 0} 分钟，沉淀 ${metrics.learning?.entriesInWindow ?? 0} 条证据与心得`,
          ],
        },
        {
          heading: '需关注的延后项与建议',
          bullets: [`「整理 Q4 技术复盘文档」原截止 ${overdueDate} 尚未完成，已生成下周一顺延提案供你审批。`],
        },
      ],
      actions: overdue
        ? [
            {
              kind: 'task',
              op: 'update',
              targetId: overdue.id,
              evidence: '逾期待办顺延到下周一',
              dependsOn: null,
              changes: { planDate: nextMonday },
            },
          ]
        : [],
    }
  }

  server = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: unexpected,
    automationModel,
    tagger: unexpected,
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  await mkdir('.local', { recursive: true })
  browser = await launchChrome()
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
      [...document.querySelectorAll('html,main,.automations-page,.auto-run-card,.auto-rule-card,[data-page-surface]')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    )
    assert.deepEqual(over, [])
  }
  const shot = async (name) => {
    await layout()
    const toast = page.locator('.toast .toast-text').last()
    if (await toast.isVisible()) await toast.click()
    const size = page.viewportSize()
    const height = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.setViewportSize({ ...size, height })
    await page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled' })
    await page.setViewportSize(size)
  }

  // 1. Go to #automations -> 规则管理 -> pick 「每周复盘周报」 template -> verify RRULE preview -> save
  await page.goto(url + '/#automations')
  await page.getByRole('button', { name: /规则管理/ }).click()
  const dlg = page.locator('[data-page-surface]')
  await page.getByRole('button', { name: /19点动态日报·周报·月报/ }).click()
  await dlg.getByText(/每天 19:00/).first().waitFor()
  assert.equal(await dlg.getByLabel('数据统计时间窗口').inputValue(), 'report_cycle')
  assert.equal(await dlg.getByLabel('动作边界').inputValue(), 'readonly')
  await dlg.getByText(/非月末周六跳过/).waitFor()
  await btn('取消', dlg).click()
  await dlg.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: /每周复盘周报/ }).click()
  await dlg.getByText(/每周日 21:00/).waitFor()
  await btn('保存规则', dlg).click()
  await dlg.waitFor({ state: 'detached' })

  // Verify rule card rendered
  const ruleCard = page.locator('.auto-rule-card', { hasText: '每周复盘周报' })
  await ruleCard.waitFor()
  await ruleCard.getByText('每周日 21:00').waitFor()

  // 2. Click 立即运行 -> auto switches to 收件箱 and opens traceable report!
  await btn('立即运行', ruleCard).click()
  const runCard = page.locator('.auto-run-card').first()
  await runCard.waitFor()
  await runCard.getByText(/本周完成 1 项，学习 1 小时|本周完成 1 项，学习 60 分钟/).waitFor()
  await runCard.getByText('本周真实产出').waitFor()
  await runCard.getByText('整理 Q4 技术复盘文档').first().waitFor()
  await runCard.getByText(/本次任务生成了 1 项待审批提案/).waitFor()
  await shot('automations-desktop')

  // Verify unread items in the actual menu, including a fresh open.
  await btn('更多功能').click()
  const badge = page.locator('.app-library:popover-open a[href="#automations"] .launch-count')
  await badge.waitFor()
  assert.equal(await badge.innerText(), '1')
  await btn('关闭菜单').click()
  await badge.waitFor({ state: 'detached' })

  // 3. Click 前往批量审批 -> approve the automation proposal!
  await btn('前往批量审批', runCard).click()
  await page.getByLabel('全选', { exact: true }).check()
  await btn('批量批准').click()
  const confirm = page.locator('[data-page-surface]')
  await btn('确认批准', confirm).click()
  await confirm.waitFor({ state: 'detached' })

  // 4. Return to #automations -> pause rule & archive run
  await page.goto(url + '/#automations')
  await page.locator('.auto-run-card').first().locator('.auto-run-toggle').click()
  await btn('归档').click()
  await page.getByRole('button', { name: /已归档/ }).click()
  await page.locator('.auto-run-card').first().waitFor()

  await page.getByRole('button', { name: /规则管理/ }).click()
  const ruleCard2 = page.locator('.auto-rule-card', { hasText: '每周复盘周报' })
  await btn('暂停', ruleCard2).click()
  await ruleCard2.getByText('已暂停', { exact: true }).waitFor()

  // 5. Mobile 375px layout check
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(url + '/#automations')
  await page.getByRole('button', { name: /规则管理/ }).click()
  await shot('automations-mobile')

  // Scrolling a long rule must not slide its settings under the action bar.
  await page.locator('.auto-template-btn').first().click()
  const fields = dlg.locator('.record-fields')
  await fields.locator('input[type="time"]').click()
  await page.locator('.temporal-picker:popover-open').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.temporal-picker:popover-open').waitFor({ state: 'hidden' })
  const mode = btn('手动编辑 RRULE', fields)
  assert.ok((await mode.boundingBox()).height >= 24)
  await mode.click()
  await fields.getByLabel('自定义 RRULE').waitFor()
  await fields.evaluate((list) => { list.scrollTop = list.scrollHeight })
  const fits = await fields.evaluate((list) => {
    const actions = list.closest('form').querySelector('footer')
    return list.scrollTop > 0 && list.getBoundingClientRect().bottom <= actions.getBoundingClientRect().top
  })
  assert.ok(fits)
  await layout()
  await btn('取消', dlg).click()
  await dlg.waitFor({ state: 'detached' })

  assert.deepEqual(errors, [])
  console.log('Chrome automations acceptance passed (desktop + mobile, zero overflow, zero errors)')
} finally {
  await browser?.close()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await close()
}
