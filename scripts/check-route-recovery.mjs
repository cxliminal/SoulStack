// Exercise production dynamic imports. Responses deliberately fail on the
// server side so a controlling worker sees the same failures as the page.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { engine, launchUiBrowser } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'
import { useCachedWeather } from './browser-weather.mjs'

const { pool, close } = await fixture()
const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  listModels: async () => [],
})
let browser, intercept
const server = createServer((req, res) => {
  if (!intercept?.(req, res)) app(req, res)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port + '/'

async function check(name, pattern, fail, run, worker = false) {
  const page = await browser.newPage({
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: worker ? 'allow' : 'block',
  })
  await useCachedWeather(page)
  page.setDefaultTimeout(7000)
  let requests = 0,
    loads = 0
  const errors = []
  page.on('request', (req) => {
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) loads++
  })
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    intercept = (req, res) => {
      if (!pattern.test(req.url)) return false
      const status = fail(++requests, loads)
      if (!status) return false
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'text/javascript')
      res.writeHead(status).end(status === 200 ? 'throw new Error("render fixture")' : '')
      return true
    }
    await page.goto(url + '#today', { waitUntil: 'domcontentloaded' })
    await page.locator('.overview').waitFor()
    if (worker) await page.waitForFunction(() => !!navigator.serviceWorker?.controller)
    const open = (route) =>
      page.evaluate((route) => {
        location.hash = route
      }, route)
    await run(
      page,
      open,
      () => loads,
      () => requests,
    )
    assert.ok(requests > 0, '未触发故障')
    assert.deepEqual(errors, [])
    console.log(engine, name, '通过')
  } catch (error) {
    console.error(name, {
      loads,
      requests,
      errors,
      message: await page.locator('.page-error').allInnerTexts(),
    })
    throw error
  } finally {
    intercept = null
    await page.context().close()
  }
}

const chatScript = /^\/assets\/chat-[\w-]{8}\.js$/
const chatStyle = /^\/assets\/chat-[\w-]{8}\.css$/
// Today also renders a composer. The hash can change before React removes it,
// so only a composer on the destination proves that the chat chunk loaded.
const composer = (page) => page.locator('.chat-page').getByLabel('对话输入', { exact: true })
try {
  browser = await launchUiBrowser()
  await check(
    '外观面板加载失败时保留草稿和当前主题',
    /^\/assets\/appearance-options-[\w-]{8}\.js$/,
    () => 503,
    async (page, _open, loads) => {
      const draft = page.getByLabel('快速添加待办', { exact: true })
      await draft.fill('保留这条草稿')
      const scene = await page.locator('html').getAttribute('data-scene')
      await page.getByRole('button', { name: '外观', exact: true }).click()
      const panel = page.locator('.appearance-panel')
      await panel.getByRole('alert').waitFor()
      await panel.getByRole('button', { name: '关闭外观设置' }).click()
      await panel.waitFor({ state: 'hidden' })
      assert.equal(await draft.inputValue(), '保留这条草稿')
      assert.equal(await page.locator('html').getAttribute('data-scene'), scene)
      assert.equal(loads(), 1)
    },
  )
  await check(
    '附件预览下载失败不丢失编辑中的标题和文件',
    /^\/assets\/attachment-preview-[\w-]{8}\.js$/,
    () => 503,
    async (page, open, loads, requests) => {
      await open('tasks')
      await page.getByRole('button', { name: '新建待办', exact: true }).click()
      const editor = page.locator('form.editor')
      const title = editor.getByLabel('标题', { exact: true })
      await title.fill('保留带附件的待办')
      await editor.getByLabel('多选文件').setInputFiles({
        name: '演示.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('用于测试加载失败'),
      })
      const preview = editor.getByRole('button', { name: '预览 演示.md' })
      await preview.waitFor()
      assert.equal(requests(), 0)
      // Hold the module request across close and reopen. A late rejection
      // belongs to the currently visible preview, not to the parent editor.
      const gate = Promise.withResolvers()
      await page.route('**/assets/attachment-preview-*.js', async (route) => {
        await gate.promise
        await route.continue()
      })
      const notice = page.getByRole('dialog', { name: '附件预览' })
      try {
        await preview.click()
        await notice.getByRole('status').waitFor()
        await notice.getByRole('button', { name: '取消' }).click()
        await notice.waitFor({ state: 'detached' })
        assert.equal(await title.inputValue(), '保留带附件的待办')
        await title.fill('取消后继续编辑')
        await preview.click()
        await notice.getByRole('status').waitFor()
      } finally {
        gate.resolve()
      }
      await notice.getByRole('alert').waitFor()
      await page.keyboard.press('Escape')
      await notice.waitFor({ state: 'detached' })
      assert.equal(await title.inputValue(), '取消后继续编辑')
      assert.ok(await preview.isVisible())
      assert.equal(loads(), 1)
    },
  )
  await check(
    '排程面板下载失败可以关闭并继续使用日历',
    /^\/assets\/calendar-planning-[\w-]{8}\.js$/,
    () => 503,
    async (page, open, loads, requests) => {
      await open('tasks/calendar')
      const capacity = page.getByRole('button', { name: /^空闲时间分析，/ })
      await capacity.waitFor()
      assert.equal(requests(), 0)
      const label = await capacity.getAttribute('aria-label')
      await capacity.click()
      const notice = page.getByRole('dialog', { name: '排程面板' })
      await notice.getByRole('alert').waitFor()
      await notice.getByRole('button', { name: '关闭' }).click()
      await notice.waitFor({ state: 'detached' })
      assert.equal(await capacity.getAttribute('aria-label'), label)
      assert.ok(await capacity.isEnabled())
      assert.equal(loads(), 1)
    },
  )
  if (engine === 'chrome') {
    await check(
      '样式短暂不可用时原地重试',
      chatStyle,
      (n) => (n === 1 ? 503 : 0),
      async (page, open, loads) => {
        await open('chat')
        await composer(page).waitFor()
        assert.equal(loads(), 1)
        assert.ok(
          await page.evaluate(() =>
            [...document.styleSheets].some((sheet) => sheet.href?.includes('/assets/chat-')),
          ),
        )
      },
      true,
    )
  }
  await check(
    '失效的页面脚本仅刷新一次并保留目标',
    chatScript,
    (_, n) => (n === 1 ? 404 : 0),
    async (page, open, loads) => {
      await open('chat/compose')
      await composer(page).waitFor()
      assert.equal(page.url(), url + '#chat/compose')
      assert.equal(loads(), 2)
    },
  )
  await check(
    '持续失败不会循环刷新',
    chatStyle,
    () => 404,
    async (page, open, loads) => {
      await open('chat')
      await page.getByRole('alert').filter({ hasText: '页面资源' }).waitFor()
      assert.equal(loads(), 2)
      await page.getByRole('button', { name: '回到今天' }).click()
      await page.locator('.overview').waitFor()
    },
  )
  await check(
    '保留未提交的待办草稿',
    chatScript,
    () => 404,
    async (page, open, loads) => {
      const quick = page.getByLabel('快速添加待办', { exact: true })
      await quick.fill('保留文字')
      await open('chat')
      await page.locator('.page-error').waitFor()
      await page.getByRole('button', { name: '刷新页面' }).click()
      await page.getByRole('button', { name: '仍要刷新' }).waitFor()
      assert.equal(loads(), 1)
      await page.goBack()
      assert.equal(await quick.inputValue(), '保留文字')
    },
  )
  await check(
    '笔记加载失败时保留对话草稿',
    /^\/assets\/notes-[\w-]{8}\.js$/,
    () => 404,
    async (page, open, loads) => {
      await open('chat/compose')
      await composer(page).fill('未提交')
      await open('notes')
      await page.locator('.page-error').waitFor()
      assert.equal(loads(), 1)
      await page.goBack()
      assert.equal(await composer(page).inputValue(), '未提交')
    },
  )
  if (engine === 'chrome') {
    await check(
      '恢复联网时重新打开未缓存的页面',
      chatScript,
      () => 0,
      async (page, open, loads) => {
        await page.context().setOffline(true)
        await page.waitForFunction(() => !navigator.onLine)
        await open('chat')
        await page.getByText('当前离线，此页面还没有缓存').waitFor()
        assert.equal(loads(), 1)
        await page.context().setOffline(false)
        await composer(page).waitFor()
        assert.equal(loads(), 2)
      },
    )
  }
  await check(
    '代码异常不触发刷新',
    chatScript,
    () => 200,
    async (page, open, loads) => {
      await open('chat')
      await page.getByText('页面暂时没能打开').waitFor()
      assert.equal(loads(), 1)
    },
  )
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await app.locals.closeAgents?.()
  await close()
}
