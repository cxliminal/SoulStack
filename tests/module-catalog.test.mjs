import assert from 'node:assert/strict'
import test from 'node:test'
import { availableButtons, dockExtensions } from '../shared/dock.mjs'
import {
  EXTENSION_ICON_NAMES,
  getModule,
  isModuleAvailable,
  isValidCustomSlug,
  moduleByRoute,
  normalizeSlugCandidate,
} from '../shared/modules.mjs'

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
  assert.deepEqual(dockExtensions(installed).find((entry) => entry.key === id), {
    key: id,
    route: id,
    label: '视频编码',
    icon: encoder.icon,
  })
  assert.equal(dockExtensions(downloads).some((entry) => entry.route === id), false)
})
