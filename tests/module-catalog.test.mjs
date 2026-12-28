import assert from 'node:assert/strict'
import test from 'node:test'
import { availableButtons, dockExtensions } from '../shared/dock.mjs'
import { installedLinks, moduleIdForRoute } from '../shared/module-links.mjs'
import {
  EXTENSION_ICON_NAMES,
  MODULE_CATALOG,
  getModule,
  isModuleAvailable,
  isValidCustomSlug,
  moduleByRoute,
  normalizeSlugCandidate,
} from '../shared/modules.mjs'

test('启动导航和扩展目录的已发布路由一致，未开放的模块不能加入导航', () => {
  const installed = MODULE_CATALOG.map(({ id }) => ({ moduleId: id }))
  const links = installedLinks(installed)
  const available = MODULE_CATALOG.filter((item) => item.status === 'available')
  assert.deepEqual(
    links,
    available.map(({ id, shortName, route, icon }) => ({ id, shortName, route, icon })),
  )
  for (const item of available) {
    assert.ok(item.id && item.route)
    assert.equal(moduleIdForRoute(item.route), item.id)
    assert.equal(moduleByRoute(item.route), item)
    assert.equal(moduleIdForRoute('ext', item.id), null)
  }
  assert.equal(moduleIdForRoute('projects'), null)
  assert.equal(moduleIdForRoute('ext', 'missing'), null)
})

test('自定义扩展的导航保持安装顺序和独立身份，读取快捷方式无需展开字段', () => {
  const ext = {
    id: 'client-notes',
    uid: 'instance-1',
    name: '客户记录',
    icon: 'unknown',
    route: 'untrusted',
    get schema() {
      throw new Error('导航不应读取扩展结构')
    },
  }
  const modules = [{ moduleId: ext.id }, { moduleId: 'missing' }, { moduleId: 'db-studio' }]
  assert.equal(moduleIdForRoute('ext', ext.id, [ext]), ext.id)
  assert.deepEqual(dockExtensions(modules, [ext]), [
    { key: 'extension:instance-1', route: 'ext/client-notes', label: '客户记录', icon: 'Blocks' },
    { key: 'db', route: 'db', label: '数据库', icon: 'Database' },
  ])
  const recreated = { id: ext.id, uid: 'instance-2', name: ext.name, shortName: '记录', icon: 'Star' }
  const buttons = availableButtons(modules, [recreated])
  assert.ok(buttons.has('extension:instance-2'))
  assert.ok(!buttons.has('extension:instance-1'))
  const full = moduleByRoute('ext', recreated.id, [recreated])
  const [link] = installedLinks(modules, [recreated])
  for (const key of Object.keys(link)) assert.equal(link[key], full[key])
})

test('视频编码工作台有独立路由，安装后才能添加到导航，卸载后移除', () => {
  const id = 'video-encoder'
  const encoder = getModule(id)
  assert.equal(isModuleAvailable(id), true)
  assert.equal(encoder.builtin, true)
  assert.equal(encoder.industry, 'content_ecommerce')
  assert.equal(encoder.route, id)
  assert.equal(moduleByRoute(id), encoder)
  assert.ok(EXTENSION_ICON_NAMES.includes(encoder.icon))
  assert.equal(isValidCustomSlug(id), false)
  assert.notEqual(normalizeSlugCandidate('Video Encoder'), id)

  const downloads = [{ moduleId: 'media-downloads', pinned: true }]
  const installed = [...downloads, { moduleId: id, pinned: true }]
  assert.equal(availableButtons(downloads).has(id), false)
  assert.equal(availableButtons(installed).has(id), true)
  assert.deepEqual(
    dockExtensions(installed).find((entry) => entry.key === id),
    {
      key: id,
      route: id,
      label: '视频编码',
      icon: encoder.icon,
    },
  )
  assert.equal(
    dockExtensions(downloads).some((entry) => entry.route === id),
    false,
  )
})
