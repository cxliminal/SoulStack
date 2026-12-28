import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { engine, launchUiBrowser } from './ui-browser.mjs'
import express from 'express'
import { agentModes } from '../shared/agent-modes.mjs'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { createThread } from '../server/threads.mjs'

const longHistory = process.env.PARITY_HISTORY === '1'
const path = process.env.PARITY_PATH || '.local/chat-parity/' + engine + (longHistory ? '-history' : '')
const turnCount = longHistory ? 6 : 1
const draft = '保留草稿\n第二行\n第三行\n第四行'
const { pool, close } = await fixture()
const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  listModels: async () => [],
  model: async () => {
    throw Error('Unexpected model request')
  },
})
// Serve fixed status replies locally so the fixture also works behind a
// service worker. No real agent or user workspace is involved.
const server = express()
  .post('/api/agent/status', (_req, res) => res.json({ steps: [], turnId: 'work-test' }))
  .post('/api/agent/native/status', (_req, res) =>
    res.json({ version: 1, pending: [], content: { items: [] } }),
  )
  .post('/api/agent/native/git/status', (_req, res) => res.json({ isGit: false }))
  .use(app)
  .listen(0, '127.0.0.1')
const errors = [],
  rows = []
const report = {
  engine,
  turnCount,
  sizes: 0,
  boundsCompared: 0,
  visibleBounds: 0,
  maxOffset: 0,
  rows,
  errors,
}
const sizes = [
  [1440, 900],
  [1366, 768],
  [1280, 720],
  [1161, 761],
  [1100, 760],
  [1041, 800],
  [961, 700],
  [860, 800],
  [530, 810],
  [430, 800],
  [390, 844],
  [375, 667],
  [320, 568],
  [844, 390],
]
let browser
try {
  await mkdir(path, { recursive: true })
  if (!server.listening) await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  for (const stage of ['empty', 'running', 'reply']) {
    for (const mode of ['readonly', 'work', 'native']) {
      const thread = await createThread(pool, { title: '新对话', agentMode: mode })
      for (let index = 1; stage !== 'empty' && index <= turnCount; index++) {
        const last = index === turnCount
        const waiting = last && stage === 'running'
        const summary = waiting
          ? ''
          : last
            ? '已整理项目计划，下一步是确认会议时间。'
            : '整理第' + index + '轮的目标与交付时间。'.repeat(4)
        await pool.query(
          'INSERT INTO conversations ("threadId", "agentMode", "agentEpoch", text, summary, status, selection, "nativeInfo") VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [
            thread.id,
            mode,
            mode === 'readonly' ? null : thread.agentEpoch,
            last ? '整理这周的项目计划' : '第' + index + '轮讨论',
            summary,
            waiting ? 'generating' : 'ready',
            { provider: 'codex', model: 'fixture', effort: 'low' },
            mode === 'native' && !waiting
              ? {
                  content: {
                    items: [{ id: 'reply-' + index, type: 'message', text: summary }],
                  },
                }
              : null,
          ],
        )
      }
      if (mode === 'readonly' && stage === 'reply') {
        await pool.query('UPDATE chat_threads SET "cliSessionId"=$1 WHERE id=$2', ['test-session', thread.id])
      }
      rows.push({ stage, mode, id: thread.id })
    }
  }
  browser = await launchUiBrowser()
  const page = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  // Exercise a deep link before the initial approval settings have arrived.
  await page.route(
    '**/api/state',
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 350))
      await route.continue()
    },
    { times: 1 },
  )
  await page.goto(url + '/#chat/' + rows.find((row) => row.mode === 'native').id)
  await page.locator('button.agent-mode-button.native').waitFor()
  assert.equal(await page.locator('.page-error').count(), 0)
  const input = page.getByLabel('对话输入')
  const settle = () =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  for (const row of rows) {
    const { stage, mode, id } = row
    await page.goto(url + '/#chat/' + id)
    await page.locator('button.agent-mode-button.' + mode).waitFor()
    await page
      .locator(stage === 'empty' ? '.chat-intro' : '.bubble')
      .first()
      .waitFor({ state: 'attached' })
    assert.equal(await page.locator('.chat-page .composer').count(), 1)
    if (stage === 'empty' && mode === 'native') {
      assert.equal(await page.locator('.chat-starters, .chat-policy').count(), 0)
      assert.doesNotMatch(
        await page.locator('.native-chat').innerText(),
        /本机工作目录与变更确认|Codex 新会话|查询技能|查阅资料|梳理目录|检查环境/,
      )
    }
    if (mode === 'native') await page.locator('.codex-actions-menu > summary').waitFor()
    if (longHistory && stage === 'reply') await input.fill(draft)
    if (stage === 'running') {
      await page.locator('.agent [role=status]').waitFor()
      if (mode === 'work') await page.locator('.work-waiting button').waitFor()
    }
    await page.evaluate(async () => {
      await document.fonts.ready
    })
    row.metrics = {}
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height })
      await settle()
      const metrics = await page.evaluate(() => {
        const result = {}
        for (const [name, selector] of Object.entries({
          page: '.chat-page',
          title: '.chat-title',
          mode: '.agent-mode-button',
          workspace: '.chat-title .workspace-trigger',
          pending: '.chat-title-right > button:last-child',
          heading: '.chat-intro h2',
          emblem: '.chat-emblem',
          start: '.chat-bottom',
          composer: '.composer',
          input: '.composer textarea',
          send: '.composer .send',
          media: '.composer-voice-btn',
          model: '.composer .model-trigger',
          attachment: '.composer .attach-trigger',
          transcript: '.transcript',
          bubble: '.turn:last-of-type .bubble',
          speaker: '.turn:last-of-type .agent>.spark',
          selection: '.turn:last-of-type .agent .model-history',
          progress: '.agent [role=status]',
          answer: '.turn:last-of-type :is(.answer,.native-markdown)',
        })) {
          const node = document.querySelector(selector)
          if (!node) continue
          const rect = node.getBoundingClientRect()
          result[name] = ['x', 'y', 'width', 'height'].map((f) => Math.round(rect[f] * 100) / 100)
        }
        result.issues = Array.from(
          document.querySelectorAll(
            '.chat-title button, .chat-title summary, .composer button, .composer textarea',
          ),
        )
          .filter((node) => {
            const rect = node.getBoundingClientRect()
            if (
              !rect.width ||
              !rect.height ||
              (node.closest('details:not([open])') && node.tagName !== 'SUMMARY')
            )
              return false
            const el = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
            return (
              rect.left < -1 ||
              rect.top < -1 ||
              (node.tagName === 'SUMMARY' && rect.width < 30) ||
              rect.right > innerWidth + 1 ||
              rect.bottom > innerHeight + 1 ||
              !node.contains(el)
            )
          })
          .map((e) => e.className || e.getAttribute('aria-label'))
        const pane = document.querySelector('.transcript')
        if (pane && pane.scrollHeight - pane.clientHeight - pane.scrollTop > 1) {
          result.issues.push('last turn not followed')
        }
        return result
      })
      row.metrics[width] = metrics
      report.sizes++
      const tag = [stage, mode, width + 'x' + height].join(' ')
      const expectedFields =
        stage === 'empty'
          ? ['heading', 'emblem']
          : ['transcript', 'bubble', 'speaker', 'selection', stage === 'reply' ? 'answer' : 'progress']
      for (const field of [
        'page',
        'title',
        'mode',
        'workspace',
        'pending',
        'start',
        'composer',
        'input',
        'send',
        'media',
        'model',
        'attachment',
        ...expectedFields,
      ]) {
        if (!metrics[field]) errors.push(tag + ' missing ' + field)
      }
      if (metrics.issues.length) errors.push(tag + ' blocked ' + metrics.issues.join(', '))
      if (mode !== 'readonly') {
        const readOnly = rows.find((sample) => sample.stage === stage && sample.mode === 'readonly').metrics[
          width
        ]
        for (const [field, expected] of Object.entries(readOnly)) {
          if (field === 'issues') continue
          const actual = metrics[field]
          if (!actual) {
            errors.push(tag + ' missing ' + field)
            continue
          }
          report.boundsCompared++
          if (expected[2] > 0 && expected[3] > 0 && actual[2] > 0 && actual[3] > 0) report.visibleBounds++
          const offset = Math.max(...expected.map((value, i) => Math.abs(value - actual[i])))
          report.maxOffset = Math.max(report.maxOffset, offset)
          if (offset > 0.25) errors.push(tag + ' ' + field + ' expected ' + expected + ' got ' + actual)
        }
      }
      if ([1440, 390, 320].includes(width))
        await page.screenshot({
          path: path + '/' + stage + '-' + mode + '-' + width + '.png',
          animations: 'disabled',
        })
    }
    if (longHistory && stage !== 'empty') {
      // Scrolling up is intentional. Resizing must not yank the reader back
      // to the last reply while they are reviewing earlier messages.
      const pane = page.locator('.transcript')
      await pane.evaluate((node) => {
        node.scrollTop = 0
      })
      await settle()
      await page.setViewportSize({ width: 390, height: 760 })
      await settle()
      assert.ok(await pane.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight > 48))
      if (stage === 'reply') assert.equal(await input.inputValue(), draft)
    }
  }
  // Reuse the same nonempty thread, switch all three modes, and make sure
  // neither the previous answer nor a draft disappears.
  await page.setViewportSize({ width: 320, height: 568 })
  await input.fill('/')
  const menu = page.getByRole('listbox', { name: 'Codex 命令' })
  await menu.waitFor()
  const box = await menu.boundingBox()
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 320 && box.y + box.height <= 568)
  await menu.getByRole('option', { name: /\/plan/ }).click()
  await page.getByText('计划模式', { exact: true }).last().waitFor()
  await input.fill('保留这份草稿')
  for (const { id: mode, label } of agentModes) {
    await page.locator('.agent-mode-button').click()
    await page.getByRole('radio', { name: new RegExp(label) }).click()
    await page.locator('button.agent-mode-button.' + mode).waitFor()
    await page.getByText('已整理项目计划，下一步是确认会议时间。', { exact: true }).first().waitFor()
    assert.equal(await input.inputValue(), '保留这份草稿')
  }
  // A draft can wrap without a keystroke when a sidebar or window changes width.
  const reflow = '把今天的讨论整理成会议笔记，标记需要回复的内容和下一步行动。'
  await page.setViewportSize({ width: 1440, height: 900 })
  await settle()
  await input.fill(reflow)
  await settle()
  const height = () => input.evaluate((el) => el.clientHeight)
  const wide = await height()
  await page.setViewportSize({ width: 390, height: 844 })
  await settle()
  const narrow = await height()
  assert.ok(narrow > wide, '缩窄窗口后，草稿应按折行增高')
  assert.ok(await input.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), '短草稿不应被裁切')
  await page.setViewportSize({ width: 1440, height: 900 })
  await settle()
  assert.equal(await height(), wide, '恢复宽屏后应收回多余高度')
  assert.equal(await input.inputValue(), reflow)
  report.draftHeight = { wide, narrow }
  assert.deepEqual(errors, [])
  console.log(
    engine +
      ' ' +
      report.sizes +
      ' 个对话状态通过，比较 ' +
      report.boundsCompared +
      ' 个元素，其中 ' +
      report.visibleBounds +
      ' 个有非零宽高，最大坐标或尺寸偏差 ' +
      report.maxOffset.toFixed(2) +
      ' CSS px。',
  )
} finally {
  await writeFile(path + '/geometry.json', JSON.stringify(report, null, 2))
  await browser?.close()
  await app.locals.closeAgents()
  await server[Symbol.asyncDispose]()
  await close()
}
