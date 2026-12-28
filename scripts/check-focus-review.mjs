// Exercise the real timer, review form, upload and history against disposable data.
// The only clock adjustment is made on sessions created inside this fixture.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { engine, launchUiBrowser } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { one, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { computePlanSummary, focusHistory } from '../shared/learning.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
let app, server, page, browser
try {
  const create = async (kind, changes) =>
    (await tx(pool, (db) => mutate(db, { kind, op: 'create', changes }))).record
  const personal = await create('task', { title: '整理桌面' })
  const project = await create('project', { title: '年度提案' })
  const work = await create('task', { title: 'PPT美化', projectId: project.id })

  app = appFor(pool, { permissions: async () => ({ status: 'granted' }), listModels: async () => [] })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  await mkdir('.local', { recursive: true })
  browser = await launchUiBrowser()
  const desktop = { width: 1440, height: 960 }
  page = await browser.newPage({
    viewport: desktop,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().startsWith(url + '/api/')) errors.push(r.status() + ' ' + r.url())
  })
  const go = (route) => page.goto(url + '/#' + route)
  const get = async (path) => {
    const r = await fetch(url + '/api/' + path)
    assert.ok(r.ok, path + ' ' + r.status)
    return r.json()
  }
  const state = () => get('state')
  const review = async (id) => (await get('focus/review/' + id)).review
  const session = async (id) => focusHistory((await state()).focus).find((s) => s.id === id)
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const history = (id) => page.locator('.focus-history button[data-session-id="' + id + '"]')
  const launcher = page.locator('main.page-focus')
  const form = page.locator('.focus-review-form')
  const field = (name) => form.locator('[name="' + name + '"]')
  const source = form.locator('.focus-review-source')
  const copy = form.getByRole('checkbox', { name: /另存一份学习记录/ })
  const saveNew = '保存为专注记录'
  const shot = async (name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    assert.ok(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.screenshot({
      path: '.local/focus-review-' + name + '-' + engine + '.png',
      animations: 'disabled',
    })
  }
  async function finish(route, { strict = false, stopwatch = false } = {}) {
    await go(route)
    await button(
      route === 'today' ? '开始专注' : '开启专注',
      page.locator('main.page-' + route.split('/')[0]),
    ).click()
    await launcher.waitFor()
    if (strict) await button('严格', launcher).click()
    if (stopwatch) {
      await button('自由正计时', launcher).click()
      // Today offers to continue the last session. A new independent timer
      // should explicitly discard that association without losing user edits.
      const projectPicker = launcher.getByLabel('关联项目')
      assert.equal(await projectPicker.inputValue(), project.id)
      const topic = launcher.getByLabel('专注主题（选填）')
      await topic.fill('自由创作')
      await button('改为独立专注', launcher).click()
      assert.equal(await projectPicker.inputValue(), '')
      assert.equal(await topic.inputValue(), '自由创作')
    }
    await button('开始专注', launcher).click()
    await launcher.waitFor({ state: 'detached' })
    const timer = page.locator(strict ? '.focus-overlay' : '.focus-corner')
    await timer.waitFor()
    const active = await one(
      pool,
      `UPDATE focus_sessions SET "resumedAt"=now()-interval '26 minutes',
      "startedAt"=now()-interval '26 minutes',
      "phaseEndsAt"=CASE WHEN mode='pomodoro' THEN now()-interval '1 minute' ELSE NULL END
      WHERE status='running' RETURNING *`,
    )
    assert.equal(active.mode, stopwatch ? 'stopwatch' : 'pomodoro')
    if (!strict) await button('展开专注面板', timer).click()
    await button('结束并结算', timer).click()
    await button(saveNew, form).waitFor()
    const completed = await session(active.id)
    if (stopwatch) assert.ok(completed.elapsedSeconds >= 26 * 60)
    else {
      assert.equal(completed.elapsedSeconds, 25 * 60)
      assert.equal(completed.completedRounds, 1)
    }
    return completed
  }
  async function save(edit = false) {
    const [r] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/focus/review',
      ),
      button(edit ? '保存修改' : saveNew, form).click(),
    ])
    assert.ok(r.ok(), await r.text())
    await form.waitFor({ state: 'detached' })
  }

  // An empty learning library cannot prevent a task review.
  const plain = await finish('task/' + personal.id)
  assert.equal(plain.taskId, personal.id)
  assert.equal(plain.planId, null)
  assert.match(await source.innerText(), /整理桌面/)
  await field('evidenceText').fill('清空收件箱')
  await save()
  assert.equal((await review(plain.id)).evidenceText, '清空收件箱')
  assert.equal((await session(plain.id)).loggedEntryId, null)

  // Seed an unrelated plan. The ordinary project task must never inherit it.
  const plan = await create('learningPlan', { title: '《小王子》', goal: '每天精读一章' })
  const stage = await create('learningStage', { planId: plan.id, title: '第一章' })
  const reading = await create('task', {
    title: '精读原文',
    learningPlanId: plan.id,
    learningStageId: stage.id,
  })
  await page.reload()
  await page.locator('main.page-task').waitFor()
  const taskSession = await finish('task/' + work.id, { strict: true })
  assert.equal(taskSession.taskId, work.id)
  assert.equal(taskSession.projectId, project.id)
  assert.equal(taskSession.planId, null)
  assert.equal(new URL(page.url()).hash, '#focus-settle/' + taskSession.id)
  await page.reload()
  await button(saveNew, form).waitFor()
  assert.match(await source.innerText(), /PPT美化/)
  assert.doesNotMatch(await field('title').inputValue(), /学习|小王子/)
  assert.equal(await copy.count(), 0)
  assert.equal(await form.getByText('归入学习计划', { exact: true }).count(), 0)
  await field('title').fill('PPT美化')
  await field('evidenceText').fill('完成封面和目录的排版，统一了标题字号。')
  await field('reflection').fill('先整理母版，再逐页核对。')
  await field('nextStep').fill('补齐第 5 页的图表')
  await shot('task')
  await form.locator('input[type=file][aria-label="多选文件"]').setInputFiles({
    name: '提案说明.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('封面和目录'),
  })
  await form.getByText('提案说明.txt', { exact: true }).first().waitFor()
  await save()
  const saved = await review(taskSession.id)
  assert.equal(saved.title, 'PPT美化')
  assert.equal(saved.reflection, '先整理母版，再逐页核对。')
  assert.equal(saved.attachments.length, 1)
  assert.equal(saved.attachments[0].path, '提案说明.txt')
  const summary = await session(taskSession.id)
  assert.equal(summary.reviewTitle, saved.title)
  assert.equal(summary.reviewVersion, saved.version)
  assert.equal(summary.loggedEntryId, null)
  assert.equal((await state()).records.filter((r) => r.kind === 'learningEntry').length, 0)
  assert.equal((await one(pool, 'SELECT status FROM tasks WHERE id=$1', [work.id])).status, 'active')
  await go('task/' + work.id)
  await history(taskSession.id).filter({ hasText: '查看复盘' }).click()
  await button('保存修改', form).waitFor()
  assert.equal(await field('nextStep').inputValue(), '补齐第 5 页的图表')
  await field('nextStep').fill('约同事校对')
  await save(true)
  const updated = await review(taskSession.id)
  assert.ok(updated.version > saved.version)
  assert.equal(updated.nextStep, '约同事校对')
  assert.equal(updated.attachments[0].id, saved.attachments[0].id)
  assert.equal((await session(taskSession.id)).elapsedSeconds, 1500)
  console.log(engine, '✓ 无学习计划和已有无关计划的待办均能独立复盘，保留原待办、项目和附件')

  // A project can own time even if no task was selected.
  const projectSession = await finish('project/' + project.id)
  assert.equal(projectSession.projectId, project.id)
  assert.equal(projectSession.taskId, null)
  assert.equal(projectSession.planId, null)
  assert.match(await source.innerText(), /年度提案/)
  await field('evidenceText').fill('完成选题讨论')
  await save()
  await history(projectSession.id).filter({ hasText: '查看复盘' }).waitFor()

  // The stopwatch can be settled as time alone and reviewed later from history.
  const free = await finish('today', { stopwatch: true })
  assert.equal(free.taskId, null)
  assert.equal(free.projectId, null)
  assert.equal(free.planId, null)
  await button('仅保留时长，暂不写记录', form).click()
  await form.waitFor({ state: 'detached' })
  assert.equal(await review(free.id), null)
  await go('focus')
  await history(free.id).filter({ hasText: '补写复盘' }).click()
  await button(saveNew, form).waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await field('title').fill('自由创作')
  await field('reflection').fill('保留三个写作方向')
  await shot('mobile')
  assert.ok(
    await field('reflection').evaluate(
      (node) =>
        node.getBoundingClientRect().bottom <=
        node.form.querySelector('footer.actions').getBoundingClientRect().top,
    ),
    '编辑中的复盘内容不能被保存按钮遮住',
  )
  assert.ok(
    await button(saveNew, form).evaluate((node) => {
      const dock = document.querySelector('.shell .dock')?.getBoundingClientRect()
      const rect = node.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= (dock?.height ? dock.top : innerHeight)
    }),
    '底部导航不能遮挡保存按钮',
  )
  await save()
  await page.setViewportSize(desktop)
  const independent = await session(free.id)
  assert.equal(independent.reviewTitle, '自由创作')
  assert.equal(independent.elapsedSeconds, free.elapsedSeconds)
  assert.equal(independent.planId, null)
  assert.equal(independent.loggedEntryId, null)
  await go('focus-settle/' + free.id)
  await form.getByLabel('本次归属').selectOption('task')
  await form.locator('select').nth(1).selectOption(work.id)
  assert.match(await source.innerText(), /PPT美化/)
  assert.match(await source.innerText(), /年度提案/)
  assert.equal(await copy.count(), 0)
  await save(true)
  const assigned = await session(free.id)
  assert.equal(assigned.taskId, work.id)
  assert.equal(assigned.projectId, project.id)
  assert.equal(assigned.planId, null)
  assert.equal(assigned.elapsedSeconds, free.elapsedSeconds)
  console.log(engine, '✓ 项目单独计时、自由正计时、暂不填写、最近专注补写及窄屏布局')

  const study = await finish('task/' + reading.id)
  assert.equal(study.planId, plan.id)
  assert.equal(study.stageId, stage.id)
  assert.equal(study.taskId, reading.id)
  await field('reflection').fill('逐段整理阅读笔记')
  await copy.check()
  await source.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('learning')
  await save()
  const checkMinutes = async (expected) => {
    const data = await state()
    const entries = data.records.filter((r) => r.kind === 'learningEntry')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].taskId, reading.id)
    assert.equal(entries[0].focusSessionId, study.id)
    assert.equal(entries[0].durationMinutes, 25)
    assert.equal(entries[0].stageId, stage.id)
    assert.equal((await session(study.id)).loggedEntryId, entries[0].id)
    const total = computePlanSummary(plan, [stage], [reading], entries, focusHistory(data.focus), data.today)
    assert.equal(total.totalMinutes, expected)
  }
  await checkMinutes(25)
  await go('focus-settle/' + study.id)
  await button('保存修改', form).waitFor()
  await field('nextStep').fill('继续精读')
  await save(true)
  await checkMinutes(25)
  const onlyFocus = await finish('task/' + reading.id)
  await copy.uncheck()
  await field('evidenceText').fill('补充摘录')
  await save()
  assert.equal((await session(onlyFocus.id)).loggedEntryId, null)
  assert.equal((await review(onlyFocus.id)).evidenceText, '补充摘录')
  await checkMinutes(50)
  assert.deepEqual(errors, [])
  console.log(engine, '✓ 学习待办自动关联计划和阶段，另存学习记录可选，修改与另存均未重复统计')
} catch (error) {
  await page
    ?.screenshot({ path: '.local/focus-review-failed-' + engine + '.png', animations: 'disabled' })
    .catch(() => {})
  throw error
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close()
}
