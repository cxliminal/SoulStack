// Run against a disposable local database. No model calls, system reminders or live records.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { engine, launchUiBrowser } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { fixture } from '../tests/fixture.mjs'
import { local, tx } from '../server/db.mjs'
import { manageProjectCategory } from '../server/project-categories.mjs'
import { mutate } from '../server/store.mjs'
import { faces, scenes } from '../client/scenes/catalog.js'

const { pool, close } = await fixture()
const errors = []
let app, browser, server
try {
  const start = local()
  const tomorrow = start.plus({ days: 1 }).toISODate()
  async function category(name, parentId) {
    return (await tx(pool, (db) => manageProjectCategory(db, { op: 'create', name, parentId }))).record.id
  }
  async function add(kind, changes) {
    return (await tx(pool, (db) => mutate(db, { op: 'create', kind, changes }))).record
  }
  const art = await category('创作')
  const travel = await category('旅行', art)
  const summer = await category('夏天', travel)
  await category('冬天', travel)
  await category('阅读')
  const project = await add('project', { title: '海岸摄影集', categoryId: summer, goal: '选出第一版样片' })
  await add('project', { title: '冬日手记' })
  await add('milestone', { title: '寄出样张', projectId: project.id, dueDate: tomorrow })
  for (const title of ['上门取件', '确认样张'])
    await add('task', { title, projectId: project.id, planDate: tomorrow, remindAt: tomorrow + 'T11:15' })
  app = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: async () => {
      throw new Error('Unexpected external model call')
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  browser = await launchUiBrowser()
  const page = await browser.newPage({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1370, height: 890 },
  })
  await useCachedWeather(page)
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (entry) => {
    if (/WebGL.*(?:INVALID_|bad image data)/i.test(entry.text())) errors.push(entry.text())
  })
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + r.url())
  })
  const el = (selector) => page.locator(selector)
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const tab = (name) => page.getByRole('tab', { name, exact: true })
  const goto = async (route) => {
    await page.evaluate((next) => {
      location.hash = next
    }, route)
    await el(
      route.split('/')[0] === 'calendar'
        ? 'main.page-tasks [data-task-view=calendar] .cal-grid'
        : 'main.page-' + route.split('/')[0],
    ).waitFor()
  }
  const fits = async (label) =>
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, label)
  // Sample the canvas immediately after a draw. WebGL discards its drawing
  // buffer after compositing. A screenshot of the *page* could change solely
  // because the clock ticked, even with a broken or static background.
  await page.addInitScript(() => {
    window.painted = {}
    if (!window.WebGL2RenderingContext) return
    const proto = WebGL2RenderingContext.prototype
    for (const method of ['drawArrays', 'drawElements']) {
      const original = proto[method]
      proto[method] = function (...args) {
        original.apply(this, args)
        if (!this.canvas.classList.contains('living-scene')) return
        const id = document.documentElement.dataset.scene
        const log = (window.painted[id] ??= { count: 0 })
        log.count++
        if (method === 'drawElements') log.meshIndices = args[1]
        if (log.changed || log.count % 4 !== 1) return
        const row = new Uint8Array(4 * this.drawingBufferWidth)
        const pixels = []
        for (const y of [0.1, 0.4, 0.65, 0.8]) {
          this.readPixels(
            0,
            Math.floor(y * this.drawingBufferHeight),
            this.drawingBufferWidth,
            1,
            this.RGBA,
            this.UNSIGNED_BYTE,
            row,
          )
          for (let i = 0; i < row.length; i += 20) pixels.push(row[i], row[i + 1], row[i + 2])
        }
        if (!log.pixels) log.pixels = pixels
        else log.changed = pixels.some((x, i) => Math.abs(x - log.pixels[i]) > 1)
      }
    }
  })
  await page.goto(base + '/#today')
  await el('.clock-face').waitFor()
  await page.waitForFunction(() => ['live', 'drift'].includes(document.documentElement.dataset.background))
  const gpu = await page.evaluate(() => document.documentElement.dataset.background === 'live')
  const sampled = await page.evaluate(
    () => !!getComputedStyle(document.documentElement).getPropertyValue('--sample-scene').trim(),
  )
  if (gpu) await el('.optical-edges[data-ready]').waitFor({ state: 'attached' })
  const panel = el('.appearance-panel')
  assert.equal(await panel.locator('.scene-options button').count(), 0, '未打开外观时不创建壁纸预览')
  await btn('外观').click()
  await panel.getByRole('group', { name: '外观主题' }).waitFor()
  assert.equal(await panel.locator('.scene-options button').count(), Object.keys(scenes).length)
  for (const [key, { name, clock }] of Object.entries(scenes)) {
    await btn(name, panel).click()
    await el('html[data-scene="' + key + '"] .clock-' + clock).waitFor()
    if (scenes[key].pet) {
      const layer = el('.living-scene[data-scene="' + key + '"]')
      await layer.waitFor()
      // Read actual animation frames. A fixed wall-clock delay can expire
      // before the next draw when the compositor is busy or throttled.
      const changed = await layer.evaluate(async (canvas) => {
        const sample = document.createElement('canvas')
        sample.width = 220
        sample.height = 140
        const pen = sample.getContext('2d', { willReadFrequently: true })
        const capture = () => {
          pen.clearRect(0, 0, 220, 140)
          pen.drawImage(canvas, 0, 0, 220, 140)
          return pen.getImageData(0, 0, 220, 140).data
        }
        const first = capture()
        const until = performance.now() + 5000
        while (performance.now() < until) {
          await new Promise(requestAnimationFrame)
          const next = capture()
          if (next.some((channel, i) => Math.abs(channel - first[i]) > 1)) return true
        }
        return false
      })
      assert.ok(changed, key + ' must animate')
      await btn('预览壁纸', panel).click()
      await el('.scene-preview[open]').waitFor()
      await page.keyboard.press('Escape')
      await panel.waitFor()
    } else if (gpu) {
      await page.waitForFunction((id) => window.painted[id]?.changed, key)
      if (scenes[key].shader === 'zodiac3d') {
        const indices = await page.evaluate((id) => window.painted[id]?.meshIndices, key)
        assert.ok(indices > 70000, key + ' did not draw a depth mesh')
      }
    } else await el('html[data-background="drift"]').waitFor({ state: 'attached' })
    if (sampled) {
      // A successful image load can still yield an empty canvas in WebKit.
      // Check the actual glass composite every time its source changes.
      await page.waitForFunction(() => {
        const next = document.documentElement.style.getPropertyValue('--sample')
        if (!next || next === window.lastFrost) return false
        window.lastFrost = next
        return true
      })
      const alpha = await page.evaluate(async () => {
        const image = new Image()
        image.src = window.lastFrost.match(/data:image[^"')]+/)[0]
        await image.decode()
        const ctx = document.createElement('canvas').getContext('2d')
        ctx.drawImage(image, 0, 0, 1, 1)
        return ctx.getImageData(0, 0, 1, 1).data[3]
      })
      assert.ok(alpha > 0, key + ' glass composite is empty')
    }
    await fits(key)
  }
  const subject = 'zodiac_dragon'
  await btn(scenes[subject].name, panel).click()
  await btn('预览壁纸', panel).click()
  await el('.scene-preview[open]').waitFor()
  for (const [width, height, folder] of [
    [390, 844, 'portrait/'],
    [1370, 890, ''],
  ]) {
    await page.setViewportSize({ width, height })
    const src = '/scenes/atlas/' + folder + subject + '.jpg'
    await page.waitForFunction(
      ([src, live]) => {
        const root = document.documentElement
        return (
          root.dataset.sceneSource === src &&
          root.style.getPropertyValue('--scene').includes(src) &&
          (!live || document.querySelector('.living-scene').dataset.source === src)
        )
      },
      [src, gpu],
    )
    if (gpu) await el('.optical-edges[data-ready]').waitFor({ state: 'attached' })
    await fits('wallpaper preview at ' + width)
  }
  await btn('退出预览').click()
  await panel.waitFor()
  await btn(scenes.prism.name, panel).click()
  await el('html[data-scene=prism]').waitFor()
  if (engine === 'chrome' && gpu) {
    // Simulate a visibility event without foregrounding another browser tab.
    await page.waitForFunction(() => document.querySelector('.living-scene')?.dataset.scene === 'prism')
    const paused = await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      return window.painted.prism.count
    })
    await page.waitForTimeout(300)
    assert.equal(await page.evaluate(() => window.painted.prism.count), paused, 'hidden canvas still drawing')
    await page.evaluate(() => {
      delete document.hidden
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.waitForFunction((count) => window.painted.prism.count > count, paused)
    const canLoseContext = await page.evaluate(() => {
      const gl = document.querySelector('.living-scene').getContext('webgl2')
      const extension = gl.getExtension('WEBGL_lose_context')
      if (!extension) return false
      window.restoreWallpaper = () => extension.restoreContext()
      extension.loseContext()
      return true
    })
    if (canLoseContext) {
      await el('html[data-background="drift"]').waitFor()
      await page.evaluate(() => {
        window.restoreWallpaper()
        delete window.restoreWallpaper
      })
      await el('html[data-background="live"] .living-scene[data-scene="prism"]').waitFor()
    }
    console.log(
      'Visibility suspension and resume verified.',
      canLoseContext ? 'WebGL loss and restore verified.' : 'WebGL loss extension unavailable.',
    )
  }
  for (const [key, name] of Object.entries(faces)) {
    await btn(name, panel).click()
    await el('.clock-' + (key === 'auto' ? 'glass' : key)).waitFor()
  }
  await btn('静止', panel).click()
  await el('html[data-background="still"]').waitFor()
  const count = () => page.evaluate(() => window.painted.prism?.count)
  const before = await count()
  await page.waitForTimeout(280)
  assert.equal(await count(), before)
  await btn('轻柔', panel).click()
  await btn('完成', panel).click()
  await page.reload()
  await el('html[data-scene=prism][data-motion=gentle] .clock-orbit').waitFor()
  if (engine === 'chrome') {
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    })
    await el('html[data-background=still]').waitFor()
    await el('.optical-edges[data-ready]').waitFor({ state: 'detached' })
    await btn('外观').click()
    await panel.locator('.transparency-note').waitFor()
    assert.equal(await panel.locator('.material-ranges').isVisible(), false)
    assert.equal(await panel.getByRole('group', { name: '动态背景' }).isVisible(), false)
    await btn('晨湖', panel).click()
    await el('html[data-scene=lake][data-background=still]').waitFor()
    await btn('完成', panel).click()
    await session.send('Emulation.setEmulatedMedia', { media: '', features: [] })
    await session.detach()
    await page.waitForFunction(() => ['live', 'drift'].includes(document.documentElement.dataset.background))
    if (gpu) await el('.optical-edges[data-ready]').waitFor({ state: 'attached' })
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await el('html[data-background=still]').waitFor()
  await btn('外观').click()
  await btn('恢复默认', panel).click()
  await btn('完成', panel).click()
  console.log(
    Object.keys(scenes).length + ' themes, four clocks, persistence, pause and reduced motion passed.',
    gpu ? 'WebGL frames verified.' : 'CSS fallback verified.',
  )

  if (engine === 'chrome') {
    await page.evaluate(() => {
      Object.defineProperty(document.documentElement, 'requestFullscreen', {
        value: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
        configurable: true,
      })
    })
    await btn('进入全屏').click()
    await el('.fullscreen-help').click()
    await page.evaluate(() => {
      delete document.documentElement.requestFullscreen
    })
    await btn('进入全屏').click()
    await btn('退出全屏').waitFor()
    await goto('projects')
    assert.ok(await page.evaluate(() => document.fullscreenElement === document.documentElement))
    await btn('退出全屏').click()
    await btn('进入全屏').click()
    await btn('退出全屏').waitFor()
    await page.evaluate(() => document.exitFullscreen())
    await btn('进入全屏').waitFor()
    console.log('Native fullscreen and both exit paths passed.')
  }
  await goto('projects')
  await tab('分类树').click()
  await btn('全部收起').click()
  const root = el('.directory-select').filter({ hasText: '创作' })
  await root.press('ArrowRight')
  await btn('收起分支 创作').waitFor()
  await root.press('ArrowRight')
  assert.match(await el(':focus').textContent(), /旅行/)
  await el(':focus').press('ArrowLeft')
  await btn('展开分支 旅行').waitFor()
  await btn('全部收起').click()
  await btn('全部展开').click()
  const projectLeaf = el('.directory-project').filter({ hasText: '海岸摄影集' })
  await projectLeaf.click()
  await el('.inspector-title').getByText('海岸摄影集').waitFor()
  assert.match(await el('.inspector-work').innerText(), /寄出样张/)
  const search = page.getByLabel('搜索项目', { exact: true })
  await search.fill('第一版样片')
  assert.equal(await el('.directory-project').count(), 1)
  await root.waitFor()
  await el('.inspector-title button').click()
  await btn('所有项目').click()
  await projectLeaf.waitFor()
  assert.equal(await search.inputValue(), '第一版样片')
  assert.equal(await projectLeaf.getAttribute('aria-pressed'), 'true')
  await search.fill('冬日手记')
  await btn('查看其他分类的 1 个结果').click()
  await el('.inspector-title').getByText('冬日手记').waitFor()
  await search.fill('')
  await btn('收起分支 创作').click()
  await btn('分类管理').click()
  await el('.port.projects.active').waitFor()
  await el('.soul-page-back[aria-label="返回"]').click()
  await btn('展开分支 创作').waitFor()
  await btn('分类管理').click()
  const first = el('[data-cat-id="' + art + '"]')
  await first.press('ArrowRight')
  assert.equal(await el('[role=treeitem]:focus').getAttribute('data-cat-id'), travel)
  await el(':focus').press('ArrowRight')
  assert.equal(await el('[role=treeitem]:focus').getAttribute('data-cat-id'), summer)
  await el(':focus').press('Alt+ArrowDown')
  await page.waitForFunction(
    () => document.querySelector('[data-cat-depth="2"] .category-title')?.textContent === '冬天',
  )
  await page.getByLabel('搜索项目分类', { exact: true }).fill('夏天')
  await first.waitFor()
  assert.equal(await el('[role=treeitem]').count(), 3)
  await el('[data-cat-id="' + summer + '"]').click()
  await btn('编辑分类 夏天').click()
  await page.getByLabel('编辑分类名称').fill('未保存的草稿')
  await page.keyboard.press('Escape')
  await el('[role=treeitem][data-cat-id="' + summer + '"]:focus').waitFor()
  await btn('添加下级分类 夏天').click()
  await page.getByLabel('在 夏天 下新建下级分类').fill('样片')
  await btn('添加', el('.cat-inline-child-form')).click()
  await el('[data-cat-depth="3"]').getByText('样片').waitFor()
  await fits('classification')
  console.log('Keyboard navigation, reorder and filtered ancestry passed.')
  await goto('calendar')
  await tab('日视图').click()
  assert.equal(await el('.time-track .half-hour').count(), 48)
  await btn('下一周期').click()
  const day = el('.day-week [aria-pressed=true]')
  assert.equal(await day.getAttribute('data-date'), tomorrow)
  await el('.time-entry').filter({ hasText: '确认样张' }).first().waitFor()
  assert.equal(await el('[data-slot="22"] .time-entry').count(), 2)
  await btn('09:30 添加待办').click()
  const editor = el('[data-page-surface] form.editor')
  const field = (name) => editor.getByLabel(name, { exact: true })
  const at = editor.locator('input[type=datetime-local]')
  const date = field('计划日期')
  const picker = el('.temporal-picker:popover-open')
  await editor.waitFor()
  assert.equal(await date.inputValue(), tomorrow)
  assert.equal(await field('计划时间').inputValue(), '09:30')
  assert.equal(await at.inputValue(), '')
  await date.click()
  await picker.locator('.picker-month button').first().click()
  await picker.locator('.picker-month button').first().click()
  const year = Number(tomorrow.slice(0, 4))
  await btn('上十年', picker).click()
  await btn(String(year - 10), picker).click()
  await btn('3 月', picker).click()
  await picker.locator('[data-date="' + (year - 10) + '-03-12"]').click()
  assert.equal(await date.inputValue(), year - 10 + '-03-12')
  await date.press('Enter')
  await btn('明天', picker).click()
  assert.equal(await date.inputValue(), tomorrow)
  await at.click()
  await btn('明早 9 点', picker).click()
  const wheel = (name) => picker.getByRole('spinbutton', { name })
  const hour = wheel('小时'),
    minute = wheel('分钟')
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.time-wheel')).every(
      (node) =>
        Math.round(node.scrollTop / node.firstElementChild.offsetHeight) ===
        Number(node.getAttribute('aria-valuenow')),
    ),
  )
  await hour.locator('span').filter({ hasText: '10' }).click()
  assert.equal(await hour.getAttribute('aria-valuenow'), '10')
  await minute.press('ArrowDown')
  assert.equal(await minute.getAttribute('aria-valuenow'), '1')
  await minute.press('2')
  await minute.press('8')
  await minute.press('Enter')
  await picker.waitFor({ state: 'detached' })
  assert.equal(await at.inputValue(), tomorrow + 'T10:28')
  await at.click()
  await btn('1 小时后', picker).click()
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
  assert.equal(await at.inputValue(), tomorrow + 'T10:28')
  await field('标题').fill('去书店取画册')
  await btn('保存', editor).click()
  await editor.waitFor({ state: 'detached' })
  const record = (await (await fetch(base + '/api/state')).json()).records.find(
    (r) => r.title === '去书店取画册',
  )
  assert.equal(record.planDate, tomorrow)
  assert.equal(record.remindAt, tomorrow + 'T10:28')
  const savedEvent = el('[data-slot="20"] .time-entry').filter({ hasText: record.title })
  await savedEvent.waitFor()
  const track = el('.time-track')
  await savedEvent.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
  const offset = await track.evaluate((node) => node.scrollTop)
  await savedEvent.click()
  await btn('返回日历').click()
  await savedEvent.waitFor()
  assert.equal(await day.getAttribute('data-date'), tomorrow)
  assert.ok(Math.abs((await track.evaluate((node) => node.scrollTop)) - offset) < 2)
  await fits('day')
  console.log('Calendar day, concurrent reminders, year selection, wheels and save passed.')

  for (const route of ['projects', 'tasks', 'project/' + project.id]) {
    await goto(route)
    await tab('日历').click()
    await (route === 'projects' ? btn('日视图') : tab('日视图')).click()
    await btn('下一周期').click()
    assert.equal(await day.getAttribute('data-date'), tomorrow)
    if (route !== 'projects') {
      await btn('09:30 添加待办').click()
      await editor.waitFor()
      if (route.startsWith('project/')) assert.equal(await field('关联项目').inputValue(), project.id)
      assert.equal(await field('计划时间').inputValue(), '09:30')
      assert.equal(await at.inputValue(), '')
      await page.keyboard.press('Escape')
      await editor.waitFor({ state: 'detached' })
    }
    await fits(route)
  }
  console.log('Inline project and task calendars passed.')
  await page.setViewportSize({ width: 320, height: 650 })
  await goto('today')
  await btn('外观').click()
  await panel.waitFor()
  assert.equal(await panel.evaluate((e) => e.scrollWidth - e.clientWidth), 0)
  await btn('完成', panel).click()
  await goto('projects')
  await tab('分类树').click()
  await el('.directory-trigger').click()
  await projectLeaf.click()
  await el('.inspector-title').getByText('海岸摄影集').waitFor()
  await fits('mobile tree')
  await btn('更多操作 海岸摄影集').click()
  const menu = el('.ctx-menu')
  await menu.waitFor()
  await page.keyboard.press('End')
  const focused = await el(':focus').getAttribute('role')
  assert.equal(focused, 'menuitem')
  async function withinScreen() {
    const box = await menu.boundingBox()
    assert.ok(
      box.x >= 0 && box.x + box.width <= 321 && box.y >= 0 && box.y + box.height <= 651,
      JSON.stringify(box),
    )
  }
  await withinScreen()
  const opener = menu.locator('[aria-haspopup=menu]').first()
  await opener.press('ArrowRight')
  await menu.locator('.ctx-submenu').waitFor()
  await withinScreen()
  await page.keyboard.press('Escape')
  await menu.locator('.ctx-submenu').waitFor({ state: 'hidden' })
  await withinScreen()
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await goto('tasks')
  await btn('新建待办').click()
  await at.click()
  await btn('明早 9 点', picker).click()
  await minute.press('4')
  await minute.press('5')
  assert.equal(await picker.evaluate((e) => e.scrollWidth - e.clientWidth), 0)
  await btn('确定', picker).click()
  assert.equal(await at.inputValue(), tomorrow + 'T09:45')
  await at.click()
  await btn('清除', picker).click()
  assert.equal(await at.inputValue(), '')
  await page.keyboard.press('Escape')
  await editor.waitFor({ state: 'detached' })
  await goto('calendar')
  await tab('月视图').click()
  await el('.cal-range-btn').click()
  await picker.waitFor()
  const bounds = await picker.boundingBox()
  assert.ok(
    bounds.x >= 0 && bounds.x + bounds.width <= 321 && bounds.y >= 0 && bounds.y + bounds.height <= 651,
    JSON.stringify(bounds),
  )
  await btn('下周一', picker).click()
  const monday = start.plus({ weeks: 1 }).startOf('week').toISODate()
  assert.equal(await el('.cal-cell button.cal-day-num[aria-pressed=true]').getAttribute('data-date'), monday)
  if (engine === 'chrome') {
    // The timeline scrolls independently. A swipe beginning inside its
    // scrollport needs to work on a touchscreen as well as with a mouse.
    await tab('日视图').click()
    const timeline = el('.time-track').first()
    await timeline.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    try {
      const { x, y, width, height } = await timeline.boundingBox()
      const touch = (type, i) =>
        session.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: type === 'touchEnd' ? [] : [{ x: x + width * 0.8 - i * 12, y: y + height * 0.5 }],
        })
      await touch('touchStart', 0)
      for (let i = 1; i <= 12; i++) await touch('touchMove', i)
      await touch('touchEnd')
      await el(
        '.day-week [aria-pressed=true][data-date="' +
          start.plus({ weeks: 1 }).startOf('week').plus({ days: 1 }).toISODate() +
          '"]',
      ).waitFor()
    } finally {
      await session.send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await session.detach()
    }
  }
  await goto('chat')
  await btn('对话列表').click()
  await el('.thread-new').waitFor()
  await page.keyboard.press('Escape')
  await el('.thread-new').waitFor({ state: 'hidden' })
  await el('.chat-starters button').first().click()
  assert.equal(await el('.composer textarea').inputValue(), '明天上午十点提醒我给植物浇水')
  await fits('mobile chat')
  console.log('320px gallery, tree, menu, time picker and chat passed.')
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  if (server) await server[Symbol.asyncDispose]()
  await app?.locals.closeAgents()
  await close()
}
