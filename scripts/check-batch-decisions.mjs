// Ephemeral database, local model responses, existing dist. No workers or OS notifications.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const issues = []
const unexpected = async () => {
  throw new Error('不应请求真实模型或标签服务')
}
const desktop = { width: 1366, height: 960 }
const phone = { width: 375, height: 812 }
const compact = { width: 320, height: 700 }
const first = '帮我记两件展览筹备的事，确认展厅档期、联系插画师。'
const second = '再加两项，印制导览手册和预订运输车辆。'
const later = '还要准备开幕致辞。'
const grouped = '新建纸艺工作坊项目，下面加一项寄出材料包。'
const blocked = '再建一项确认展厅档期，把印制导览手册的优先级调高，另建整理展品照片。'
const waiting = '新建夏日市集项目，关联一项制作摊位地图。'
const collaborators = '记录林舟和闻冬是合作伙伴'
const linkedEdit = '新建展品图录项目，把整理展品照片放进这个项目并调高优先级，另建独立待办整理志愿者名单。'
const task = (title, extra = {}) => ({ kind: 'task', changes: { title, ...extra } })
const project = (title, child) => [
  { kind: 'project', changes: { title } },
  { ...task(child), dependsOn: 0 },
]
const model = async ({ text, records }) => {
  const replies = new Map([
    [
      collaborators,
      [
        '请核对两位联系人与合作关系。',
        [
          { kind: 'person', changes: { title: '林舟' } },
          { kind: 'person', changes: { title: '闻冬' } },
          { kind: 'relation', changes: { fromId: '@0', toId: '@1', title: '合作伙伴' } },
        ],
      ],
    ],
    [first, ['我把展览筹备拆成了两项待办，请确认。', [task('确认展厅档期'), task('联系插画师')]]],
    [second, ['还有两项展前准备，请一起核对。', [task('印制导览手册'), task('预订运输车辆')]]],
    [later, ['请核对开幕前的准备事项。', [task('准备开幕致辞')]]],
    [grouped, ['请先创建项目，再关联待办。', project('纸艺工作坊', '寄出材料包')]],
    [waiting, ['新项目与待办等待确认。', project('夏日市集', '制作摊位地图')]],
    [
      linkedEdit,
      [
        '项目、关联待办与独立待办等待确认。',
        [
          { kind: 'project', changes: { title: '展品图录' } },
          {
            kind: 'task',
            op: 'update',
            targetId: records.find((r) => r.title === '整理展品照片')?.id,
            changes: { priority: 'high' },
            dependsOn: 0,
          },
          task('整理志愿者名单'),
        ],
      ],
    ],
    [
      blocked,
      [
        '请核对新建和修改的待办。',
        [
          task('确认展厅档期'),
          {
            kind: 'task',
            op: 'update',
            targetId: records.find((r) => r.title === '印制导览手册')?.id,
            changes: { priority: 'high' },
          },
          task('整理展品照片'),
        ],
      ],
    ],
  ])
  assert.ok(replies.has(text), text)
  const [summary, actions] = replies.get(text)
  return {
    summary,
    actions: actions.map((a) => ({ op: 'create', targetId: null, evidence: text, dependsOn: null, ...a })),
  }
}
let browser, page, server
try {
  server = appFor(pool, {
    model,
    tagger: unexpected,
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const api = async (path, body) => {
    const res = await fetch(
      url + '/api/' + path,
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
            body: JSON.stringify(body),
          }
        : {},
    )
    const result = await res.json()
    assert.equal(res.status, 200, JSON.stringify(result))
    return result
  }
  const state = () => api('state')
  const decisions = async () =>
    (await pool.query('SELECT "proposalId",decision FROM approvals ORDER BY "proposalId"')).rows
  await mkdir('.local', { recursive: true })
  browser = await launchChrome()
  page = await browser.newPage({ viewport: desktop, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  page.setDefaultTimeout(5500)
  page.on('pageerror', (err) => issues.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') issues.push(msg.text())
  })
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const dialog = (name) => page.getByRole('region', { name, exact: true })
  const card = (p) => page.locator('#p-' + p.id)
  const check = (p) => card(p).locator('input[type=checkbox]')
  const all = page.getByLabel('全选', { exact: true })
  const round = (text) =>
    page
      .locator('.turn')
      .filter({ has: page.getByText(text, { exact: true }) })
      .getByLabel('全选本轮', { exact: true })
  const result = page.locator('.chat-page [role=status]')
  const layout = async () => {
    const over = await page.evaluate(() => {
      const selectors =
        'html,main,.chat-page,.chat-title,.transcript,.turn,.agent,.proposal,.actions,[data-page-surface],.dialog-body,.approval-bar,.approval-scope,.approval-buttons,[class*="batch"]'
      const issues = [...document.querySelectorAll(selectors)]
        .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className || el.tagName, el.scrollWidth, el.clientWidth])
      for (const el of document.querySelectorAll(
        '.chat-page button, .chat-page input[type=checkbox],[data-page-surface] button',
      )) {
        const { left, right, width } = el.getBoundingClientRect()
        if (width && (left < -1 || right > innerWidth + 1))
          issues.push([el.outerHTML.slice(0, 75), left, right, innerWidth])
      }
      return issues
    })
    assert.deepEqual(over, [], '横向溢出 ' + page.viewportSize().width + 'px ' + JSON.stringify(over))
  }
  const shot = async (name) => {
    await layout()
    await page.mouse.move(2, 2)
    await page.screenshot({ path: '.local/' + name + '.png', animations: 'disabled' })
  }
  const selected = async (...items) => {
    const ids = await page
      .locator('.proposal:has(input[type=checkbox]:checked)')
      .evaluateAll((cards) => cards.map((el) => el.id))
    assert.deepEqual(ids.sort(), items.map((p) => 'p-' + p.id).sort())
  }
  const send = async (text, external = false) => {
    let turn
    if (external) {
      turn = await api('chat', { text })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    } else {
      await page.getByLabel('对话输入', { exact: true }).fill(text)
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url() === url + '/api/chat'),
        button('发送').click(),
      ])
      turn = await response.json()
    }
    assert.equal(turn.status, 'ready', turn.error)
    const items = (await state()).proposals.filter((p) => p.conversationId === turn.id)
    assert.ok(items.length)
    await card(items.at(-1)).waitFor()
    return items
  }
  const review = async (verb, items) => {
    await button('批量' + verb).click()
    const modal = dialog('批量' + verb)
    await modal.waitFor()
    await layout()
    const titles = await modal.locator('.batch-entry strong').allTextContents()
    assert.deepEqual(titles.sort(), items.map((p) => p.before?.title || p.changes.title).sort())
    return modal
  }
  const cancel = async (modal) => {
    const before = await state(),
      approvals = await decisions()
    await button('取消', modal).click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual(await state(), before)
    assert.deepEqual(await decisions(), approvals)
  }
  const confirm = async (verb, modal) => {
    await button('确认' + verb, modal).click()
    await modal.waitFor({ state: 'hidden' })
    await result.waitFor()
    await layout()
    return state()
  }
  const verify = (data, expected, items) => {
    for (const p of items) {
      const row = data.proposals.find((r) => r.id === p.id)
      assert.equal(row.status, expected, p.before?.title || p.changes.title)
      const receipts = data.receipts.filter((r) => r.proposalId === p.id)
      if (expected === 'executed') {
        assert.equal(receipts.length, 1)
        assert.equal(receipts[0].id, row.receipt.id)
        assert.equal(receipts[0].actor, 'ai')
        assert.ok(receipts[0].approvalId)
        assert.ok(data.records.some((r) => r.id === row.receipt.targetId))
      } else assert.equal(receipts.length, 0)
    }
  }
  await page.goto(url + '/#chat')
  const [a, b] = await send(first)
  const [c, d] = await send(second)
  const initial = await state()
  await check(a).check()
  await selected(a)
  await check(a).uncheck()
  await round(first).check()
  await selected(a, b)
  await round(first).uncheck()
  await selected()
  await round(second).check()
  await check(a).check()
  await selected(a, c, d)
  await cancel(await review('批准', [a, c, d]))
  assert.deepEqual(await state(), initial)
  await selected(a, c, d)
  await button('待审批 4').click()
  await button('返回对话').waitFor()
  await all.waitFor()
  await selected()
  await page.goto(url + '/#today')
  const batch = button('批量审批')
  await batch.waitFor()
  assert.equal(await batch.count(), 1)
  await page.setViewportSize(compact)
  await shot('batch-today-compact')
  await batch.click()
  await page.setViewportSize(desktop)
  await all.waitFor()
  await round(first).check()
  await selected(a, b)
  await round(first).uncheck()
  await all.check()
  await button('取消选择').click()
  await selected()
  await all.check()
  await selected(a, b, c, d)
  // A second tab adds another proposal after the user checked "all".
  const [e] = await send(later, true)
  await selected(a, b, c, d)
  assert.ok(!(await all.isChecked()))
  await check(b).uncheck()
  await check(d).uncheck()
  await selected(a, c)
  await page.locator('.transcript').evaluate((el) => (el.scrollTop = 0))
  await shot('batch-pending')
  const confirmDialog = await review('批准', [a, c])
  await shot('batch-confirm')
  const evidence = confirmDialog.locator('.batch-entry details').first()
  await evidence.locator('summary').click()
  assert.ok([first, second].includes(await evidence.locator('p').innerText()))
  const approved = await confirm('批准', confirmDialog)
  assert.match(await result.innerText(), /已执行 2 项/)
  verify(approved, 'executed', [a, c])
  verify(approved, 'pending', [b, d, e])
  assert.equal(approved.records.length, 2)
  assert.equal((await decisions()).length, 2)
  await selected()

  await page.setViewportSize(phone)
  await all.check()
  await check(d).uncheck()
  await selected(b, e)
  await page.locator('.transcript').evaluate((el) => (el.scrollTop = 0))
  await shot('batch-mobile')
  await cancel(await review('拒绝', [b, e]))
  assert.deepEqual(await state(), approved)
  await page.setViewportSize(compact)
  await layout()
  await check(d).check()
  await selected(b, d, e)
  const rejected = await confirm('拒绝', await review('拒绝', [b, d, e]))
  assert.match(await result.innerText(), /已拒绝 3 项/)
  verify(rejected, 'rejected', [b, d, e])
  assert.deepEqual(rejected.records, approved.records)
  assert.deepEqual(rejected.receipts, approved.receipts)
  assert.equal((await decisions()).length, 5)
  await button('返回对话').click()
  // Open the originating thread. 'later' was sent in a new thread from a different tab.
  await page.waitForURL(url + '/#chat')
  await card(e).locator('.badge.rejected').waitFor()
  const original = initial.conversations.find((turn) => turn.id === a.conversationId).threadId
  await page.goto(url + '/#chat/' + original)
  await card(a).locator('.badge.executed').waitFor()
  assert.match(await card(a).innerText(), /回执/)
  await card(b).locator('.badge.rejected').waitFor()
  await layout()
  await page.setViewportSize(desktop)
  await page.goto(url + '/#history')
  await page.locator('.history-row .record').first().click()
  const receipt = page.locator('main.page-receipt')
  // The route shell mounts before the lazily loaded receipt details.
  await receipt.filter({ hasText: /确认展厅档期|印制导览手册/ }).waitFor()
  assert.match(await receipt.innerText(), /确认展厅档期|印制导览手册/)
  await button('返回', receipt).click()
  await page.goto(url + '/#chat/pending')

  const [parent, child] = await send(grouped, true)
  await all.check()
  const pair = await confirm('批准', await review('批准', [parent, child]))
  verify(pair, 'executed', [parent, child])
  const projectId = pair.records.find((r) => r.title === '纸艺工作坊').id
  assert.equal(pair.records.find((r) => r.title === '寄出材料包').projectId, projectId)
  const [pendingParent, waitingChild] = await send(waiting, true)
  await button('批准', card(waitingChild)).click()
  await card(waitingChild).locator('.badge.waiting').waitFor()
  assert.ok(!(await check(waitingChild).count()) || (await check(waitingChild).isDisabled()))
  await all.check()
  await selected(pendingParent)
  const resumeDialog = await review('批准', [pendingParent])
  assert.match(await resumeDialog.locator('.batch-impact').innerText(), /制作摊位地图/)
  const resumed = await confirm('批准', resumeDialog)
  verify(resumed, 'executed', [pendingParent, waitingChild])
  assert.match(await result.innerText(), /关联 1 项/)

  const [dup, stale, valid] = await send(blocked, true)
  assert.equal(dup.guards.duplicates.length, 1)
  await api('records', {
    kind: 'task',
    op: 'update',
    id: stale.targetId,
    version: stale.before.version,
    changes: { description: '已重新核对数量' },
  })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await card(stale).locator('.warning').waitFor()
  await check(dup).check()
  await check(stale).check()
  const denied = await review('批准', [dup, stale])
  assert.ok(await button('确认批准', denied).isDisabled())
  assert.match(await denied.innerText(), /同名|另建|重复/)
  assert.match(await denied.innerText(), /已变化|过期|已变更/)
  await cancel(denied)
  await check(valid).check()
  const mixed = await confirm('批准', await review('批准', [dup, stale, valid]))
  verify(mixed, 'executed', [valid])
  verify(mixed, 'pending', [dup, stale])
  assert.match(await result.innerText(), /已跳过 2 项/)
  await button('查看详情', page.locator('.batch-result')).click()
  const details = await page.locator('.batch-errors').innerText()
  assert.match(details, /确认展厅档期/)
  assert.match(details, /印制导览手册/)
  assert.equal(mixed.records.filter((r) => r.title === '确认展厅档期').length, 1)
  assert.equal(mixed.records.find((r) => r.id === stale.targetId).priority, stale.before.priority)
  await all.check()
  const dismissed = await confirm('拒绝', await review('拒绝', [dup, stale]))
  verify(dismissed, 'rejected', [dup, stale])
  assert.deepEqual(dismissed.records, mixed.records)

  // A concurrent edit during review must block the selected project together
  // with its stale child. An independent task may still be approved.
  const [blockedParent, blockedChild, independent] = await send(linkedEdit, true)
  await all.check()
  const groupReview = await review('批准', [blockedParent, blockedChild, independent])
  assert.equal(await groupReview.locator('.batch-skip').count(), 0)
  const childReview = groupReview.locator('.batch-entry').filter({
    has: page.locator('strong', { hasText: '整理展品照片' }),
  })
  await childReview.locator('summary').click()
  assert.match(await childReview.locator('.delta').innerText(), /优先级.*高/s)
  await api('records', {
    kind: 'task',
    op: 'update',
    id: blockedChild.targetId,
    version: blockedChild.before.version,
    changes: { description: '已补齐照片' },
  })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await groupReview.locator('.batch-skip').nth(1).waitFor()
  assert.match(await groupReview.innerText(), /同组项目/)
  const partial = await confirm('批准', groupReview)
  verify(partial, 'pending', [blockedParent, blockedChild])
  verify(partial, 'executed', [independent])
  assert.equal(
    partial.records.some((r) => r.title === '展品图录'),
    false,
  )
  assert.equal(partial.records.find((r) => r.id === blockedChild.targetId).projectId, null)
  await all.check()
  const final = await confirm('拒绝', await review('拒绝', [blockedParent, blockedChild]))
  verify(final, 'rejected', [blockedParent, blockedChild])
  assert.equal(final.proposals.filter((p) => p.status === 'pending' || p.status === 'waiting').length, 0)
  // Relationship previews use the same parent index as the individual card.
  // Selecting a relationship alone must never approve unselected contacts.
  const [from, to, link] = await send(collaborators, true)
  await check(link).check()
  const missingPeople = await review('批准', [link])
  assert.match(await missingPeople.innerText(), /请先批准或同时勾选关联的联系人/)
  assert.ok(await button('确认批准', missingPeople).isDisabled())
  await cancel(missingPeople)
  await selected(link)
  await check(to).check()
  await check(from).check()
  const linked = await confirm('批准', await review('批准', [from, to, link]))
  verify(linked, 'executed', [from, to, link])
  const target = (p) => linked.proposals.find((row) => row.id === p.id).receipt.targetId
  const relation = linked.records.find((row) => row.id === target(link))
  assert.deepEqual([relation.fromId, relation.toId], [target(from), target(to)])
  const [visibleA, visibleB] = await send(first, true)
  const [hidden] = await send(later, true)
  const turns = (await state()).conversations
  const sourceThread = turns.find((c) => c.id === visibleA.conversationId).threadId
  await page.goto(url + '/#chat/' + sourceThread)
  await check(visibleA).check()
  await all.check()
  await page.getByText('已选 2 / 2 项', {exact:true}).waitFor()
  await selected(visibleA,visibleB)
  assert.equal(await card(hidden).count(),0)
  await button('待审批 3').click()
  await card(hidden).waitFor()
  await selected()
  await button('返回对话').click()
  await page.waitForURL(url + '/#chat/' + sourceThread)
  await check(visibleA).waitFor()
  await selected()
  assert.deepEqual(issues, [])
  console.log(
    'Chrome 批量审批验证通过。单轮及跨轮选择、刷新保护、确认取消、批准和拒绝、逐项回执、项目与联系人依赖、重复及过期跳过、320 和 375 像素布局均已覆盖。',
  )
} catch (error) {
  if (page)
    console.error(
      '页面状态',
      page.url(),
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-1450),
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
