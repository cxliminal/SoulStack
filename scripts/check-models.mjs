import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

const live = process.env.LIVE_CODEX === '1'
const { pool, close } = await fixture()
const server = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  ...(live
    ? {}
    : {
        listModels: async (provider = 'codex') =>
          ({
            agy: [
              { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: null },
              { id: 'gemini-pro-orchestrator', label: 'Orchestrator', efforts: [], defaultEffort: null },
            ],
            dsh: [
              { id: 'deepseek-account/deepseek-flash', label: 'DeepSeek Flash (Account)', efforts: ['low', 'medium', 'high'], defaultEffort: null },
              { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol (openai)', efforts: ['low', 'high'], defaultEffort: null },
            ],
            doubao: [
              { id: 'seed-2-2-preview', label: '豆包 2.2 Turbo', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
            ],
            codebuddy: [
              { id: 'hy4flash-free', label: 'Hunyuan 4 Flash (Free)', efforts: ['low', 'medium', 'high'], defaultEffort: null },
              { id: 'glm-5.4', label: 'GLM-5.4', efforts: ['low', 'medium', 'high'], defaultEffort: null },
            ],
          })[provider] || [
            {
              id: 'custom-a',
              label: 'Custom A',
              efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
              defaultEffort: 'medium',
            },
            { id: 'custom-b', label: 'Custom B', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
          ],
        model: async () => ({ summary: '本轮没有待办。', actions: [] }),
      }),
}).listen(0, '127.0.0.1')
await once(server, 'listening')
let browser, page
try {
  await mkdir('.local', { recursive: true })
  const url = 'http://127.0.0.1:' + server.address().port
  const state = () => fetch(url + '/api/state').then((r) => r.json())
  const { models } = await fetch(url + '/api/models').then((r) => r.json())
  const first = models.find((m) => m.efforts.includes('ultra') && m.efforts.includes('medium'))
  const alternate = models.find(
    (m) => m.id !== first.id && m.efforts.includes('high') && !m.efforts.includes('ultra'),
  )
  assert.ok(alternate)
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1366, height: 860 }, locale: 'zh-CN' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const option = (level) => page.getByRole('radio', { name: level, exact: true })
  const picker = page.getByRole('radiogroup', { name: /^模型/ })
  const model = (id) => picker.locator('input[value=' + JSON.stringify(id) + ']')
  const choose = async (id) => model(id).check()
  const shot = (key) => page.screenshot({ path: '.local/' + key + '.png', animations: 'disabled' })
  const closeDialog = () => page.locator('.page-models').waitFor({ state: 'detached' })
  const send = async (text) => {
    await page.getByLabel('对话输入').fill(text)
    const pending = page.waitForResponse((r) => r.url() === url + '/api/chat', { timeout: 200_000 })
    await click('发送')
    const turn = await (await pending).json()
    assert.equal(turn.status, 'ready', turn.error)
    await page.locator('.answer').last().waitFor()
    console.log(live ? '真实 CLI' : '测试提案', turn.selection, turn.summary)
    return turn.selection
  }
  await page.goto(url)
  await click('更多功能')
  await click('模型设置')
  await page.waitForURL('**/#models')
  await choose(first.id)
  await option('中').check()
  await shot('models-default')
  await click('保存默认设置')
  await closeDialog()
  const saved = { provider: 'codex', model: first.id, effort: 'medium' }
  assert.deepEqual((await state()).defaults, saved)
  await page.reload()
  await page.locator('.model-trigger').waitFor()
  await shot('models-home')
  await page.locator('.model-trigger').click()
  assert.equal(await picker.locator('input:checked').inputValue(), first.id)
  assert.equal(await option('中').isChecked(), true)
  await option('超高').check()
  const search = page.getByRole('textbox', { name: '搜索模型' })
  await search.fill('not-in-catalog-12921')
  await page.getByText('没有匹配的模型').waitFor()
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  await search.fill(alternate.id.toUpperCase())
  await search.press('Enter')
  assert.ok(await model(alternate.id).isChecked())
  assert.equal(await search.inputValue(), '')
  assert.equal(await option('超高').count(), 0)
  assert.equal(await option('自动').isChecked(), true)
  await option('高').check()
  await shot('models-once')
  await click('仅本次对话使用')
  await closeDialog()
  await page.locator('.model-trigger.temporary').waitFor()
  assert.equal(await send('要不我们关掉这个项目？'), null)
  await page.locator('.model-trigger.temporary').waitFor()
  assert.deepEqual(await send('我今天有哪些待办？'), { provider: 'codex', model: alternate.id, effort: 'high' })
  await page.locator('.model-trigger.temporary').waitFor({ state: 'detached' })
  assert.deepEqual(await send('目前有哪些在进行的项目？'), saved)
  assert.deepEqual((await state()).defaults, saved)
  await page.setViewportSize({ width: 375, height: 820 })
  await page.locator('.model-trigger').click()
  await choose(first.id)
  await option('高').check()
  await shot('models-phone')
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth === innerWidth &&
        document.querySelector('.page-models').scrollWidth === document.querySelector('.page-models').clientWidth,
    ),
  )
  await click('设为全局默认')
  await closeDialog()
  assert.deepEqual((await state()).defaults, { provider: 'codex', model: first.id, effort: 'high' })
  await page.reload()
  await page.locator('.model-trigger').waitFor()
  await page.locator('.model-trigger').click()
  await page.getByRole('radio', { name: 'Antigravity CLI', exact: true }).check()
  await model('gemini-4-neon').waitFor({ state: 'attached' })
  await choose('gemini-pro-orchestrator')
  assert.equal(await page.locator('.picker-levels input').count(),1)
  assert.ok(await option('自动').isChecked())
  await choose('gemini-4-neon')
  await option('低').check()
  await option('Codex CLI').check()
  await model(first.id).waitFor({state:'attached'})
  await option('Antigravity CLI').check()
  await model('gemini-4-neon').waitFor({state:'attached'})
  assert.ok(await model('gemini-4-neon').isChecked())
  assert.ok(await option('低').isChecked())
  await click('设为全局默认')
  await closeDialog()
  assert.deepEqual((await state()).defaults, { provider: 'agy', model: 'gemini-4-neon', effort: 'low' })
  await page.locator('.model-trigger').click()
  await page.getByRole('radio', { name: 'DeepSeek Harness CLI', exact: true }).check()
  await model('deepseek-account/deepseek-flash').waitFor({ state: 'attached' })
  await page.getByRole('radio', { name: '豆包 CLI', exact: true }).check()
  await model('seed-2-2-preview').waitFor({ state: 'attached' })
  await page.getByRole('radio', { name: 'CodeBuddy CLI', exact: true }).check()
  await model('glm-5.4').waitFor({ state: 'attached' })
  await choose('glm-5.4')
  await option('中').check()
  await click('设为全局默认')
  await closeDialog()
  assert.deepEqual((await state()).defaults, { provider: 'codebuddy', model: 'glm-5.4', effort: 'medium' })
  await shot('models-chat')
  assert.deepEqual(errors, [])
  console.log('模型切换、默认值、刷新、强度联动与窄屏交互通过')
} catch (e) {
  if (page) await page.screenshot({ path: '.local/models-error.png' }).catch(() => {})
  throw e
} finally {
  await browser?.close()
  server.close()
  await close()
}
