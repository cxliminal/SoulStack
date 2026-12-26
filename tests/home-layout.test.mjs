import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  const app = appFor(pool, {})
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await app.locals.closeAgents?.()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
    await close()
  })
  return `http://127.0.0.1:${server.address().port}/api/`
}

test('首页组件布局支持跨设备保存、自定义卡片和 revision 冲突保护', async (t) => {
  const base = await setup(t)
  const read = async () => (await fetch(base + 'state')).json()
  const write = async (body) => {
    const response = await fetch(base + 'home-layout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  const initial = await read()
  assert.deepEqual(initial.homeLayout.widgets, [])
  const widgets = [
    {
      id: 'custom-note',
      kind: 'custom',
      type: 'custom-card',
      label: '灵感',
      hint: '自定义内容卡片',
      frame: { x: 0, y: 0, w: 1, h: 1 },
      size: '1x1',
      visible: true,
      locked: false,
      custom: {
        title: '灵感',
        body: '把今天最重要的一句话放在这里。\n**重点**',
        accent: '#0b8f87',
        link: null,
        image: 'https://images.unsplash.com/photo-1500534623283-312aade485b7',
        imageAlt: '山间湖面',
        actions: [{ label: '打开待办', url: '#tasks' }],
      },
      children: [],
    },
  ]
  const saved = await write({ revision: null, widgets, columns: 4, rowHeight: 64, gap: 14 })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.homeLayout.widgets[0].custom.title, '灵感')
  assert.equal(saved.body.homeLayout.widgets[0].size, '1x1')
  assert.equal(saved.body.homeLayout.widgets[0].custom.actions[0].url, '#tasks')
  assert.equal(saved.body.homeLayout.widgets[0].custom.imageAlt, '山间湖面')
  assert.ok(saved.body.homeLayout.revision)
  const fresh = await read()
  assert.equal(fresh.homeLayout.widgets[0].id, 'custom-note')
  const secondDeviceWidgets = [
    {
      ...widgets[0],
      frame: { x: 2, y: 1, w: 2, h: 1 },
      size: '2x1',
      custom: { ...widgets[0].custom, body: '第二台设备同步后的内容。' },
    },
  ]
  const secondDevice = await write({
    revision: saved.body.homeLayout.revision,
    widgets: secondDeviceWidgets,
    columns: 4,
    rowHeight: 64,
    gap: 14,
  })
  assert.equal(secondDevice.status, 200)
  assert.equal(secondDevice.body.homeLayout.widgets[0].frame.x, 2)
  assert.equal(secondDevice.body.homeLayout.widgets[0].custom.body, '第二台设备同步后的内容。')
  const afterSecondDevice = await read()
  assert.equal(afterSecondDevice.homeLayout.widgets[0].frame.x, 2)
  assert.equal(afterSecondDevice.homeLayout.widgets[0].custom.body, '第二台设备同步后的内容。')
  const stale = await write({ revision: null, widgets, columns: 4, rowHeight: 64, gap: 14 })
  assert.equal(stale.status, 409)
  const invalid = await write({
    revision: secondDevice.body.homeLayout.revision,
    widgets: [{ ...widgets[0], frame: { x: 10, y: 0, w: 4, h: 5 } }],
    columns: 4,
    rowHeight: 64,
    gap: 14,
  })
  assert.equal(invalid.status, 400)

  const fitted = await write({
    revision: secondDevice.body.homeLayout.revision,
    widgets: [
      { ...widgets[0], id: 'weather', label: '天气', type: 'weather', kind: 'builtin', size: '2x2', frame: { x: 0, y: 1, w: 2, h: 2 }, custom: null, fit: null },
      { ...widgets[0], id: 'tasks', label: '今日待办', type: 'tasks', kind: 'builtin', size: 'task-standard', frame: { x: 4, y: 0, w: 4, h: 6 }, custom: null, fit: 'weather' },
    ],
    columns: 8,
    rowHeight: 64,
    gap: 14,
  })
  assert.equal(fitted.status, 200)
  assert.equal(fitted.body.homeLayout.widgets.find((item) => item.id === 'tasks').fit, 'weather')

  const fittedNeighbor = await write({
    revision: fitted.body.homeLayout.revision,
    widgets: [
      { ...widgets[0], id: 'weather', label: '天气', type: 'weather', kind: 'builtin', size: '2x2', frame: { x: 0, y: 1, w: 2, h: 2 }, custom: null, fit: null },
      { ...widgets[0], id: 'tasks', label: '今日待办', type: 'tasks', kind: 'builtin', size: 'task-standard', frame: { x: 4, y: 0, w: 4, h: 6 }, custom: null, fit: 'weather' },
      { ...widgets[0], id: 'neighbor', label: '邻接卡片', type: 'neighbor', kind: 'builtin', size: '2x1', frame: { x: 4, y: 3, w: 2, h: 1 }, custom: null, fit: null },
    ],
    columns: 8,
    rowHeight: 64,
    gap: 14,
  })
  assert.equal(fittedNeighbor.status, 200, '天气贴合后的可见底部允许紧接卡片放置')

  const overlap = await write({
    revision: fittedNeighbor.body.homeLayout.revision,
    widgets: [
      { ...widgets[0], id: 'one', label: '一', type: 'one', size: '2x2', frame: { x: 0, y: 0, w: 2, h: 2 } },
      { ...widgets[0], id: 'two', label: '二', type: 'two', size: '2x2', frame: { x: 1, y: 1, w: 2, h: 2 } },
    ],
    columns: 4,
    rowHeight: 64,
    gap: 14,
  })
  assert.equal(overlap.status, 400, '服务端拒绝重叠布局，避免污染首页状态')
})


test('自定义卡片在受限的布局请求中保存小图，拒绝脚本、伪造格式和超限文件', async (t) => {
  const base = await setup(t)
  const write = (image) => fetch(base + 'home-layout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify({
      revision: null, columns: 8,
      widgets: [{
        kind: 'custom', id: 'photo', type: 'custom-card', size: '1x1',
        label: '小图', visible: true, frame: { x: 0, y: 0, w: 1, h: 1 },
        custom: { title: '小图', image },
      }],
    }),
  })
  const { readFile } = await import('node:fs/promises')
  const png = await readFile(new URL('../public/icons/soulstack-192.png', import.meta.url))
  const data = (bytes) => 'data:image/png;base64,' + bytes.toString('base64')
  for (const invalid of ['data:image/svg+xml;base64,PHN2Zy8+', data(Buffer.from('abc')),
    data(Buffer.concat([png, Buffer.alloc(150 * 1024)]))]) {
    assert.equal((await write(invalid)).status, 400)
  }
  // More than the global request limit, still within the layout upload budget.
  const allowed = data(Buffer.concat([png, Buffer.alloc(74 * 1024)]))
  const response = await write(allowed)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).homeLayout.widgets[0].custom.image, allowed)
})
