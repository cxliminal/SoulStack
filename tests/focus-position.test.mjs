import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clampPoint,
  defaultDock,
  dockPoint,
  focusBounds,
  nearestDock,
  validDock,
} from '../shared/focus-position.mjs'

test('角落计时器默认右下，四边吸附保留沿边位置', () => {
  const bounds = focusBounds(1400, 900, 190, 58)
  assert.deepEqual(dockPoint(defaultDock, bounds), { left: 1198, top: 830 })
  for (const edge of ['left', 'right', 'top', 'bottom']) {
    const dock = { edge, offset: 0.5 }
    const point = dockPoint(dock, bounds)
    assert.deepEqual(nearestDock({ left: (point.left + 605) / 2, top: (point.top + 421) / 2 }, bounds), dock)
  }
  assert.deepEqual(clampPoint(-500, 10000, bounds), { left: 12, top: 830 })
})
test('展开、窗口缩放与极小尺寸仍在视口内，贴边比例有效', () => {
  for (const [w, h, x, y] of [
    [375, 667, 320, 300],
    [344, 324, 320, 300],
    [320, 300, 320, 300],
    [1280, 824, 190, 58],
  ]) {
    const b = focusBounds(w, h, x, y)
    for (const edge of ['top', 'left', 'right', 'bottom']) {
      for (const offset of [0, 0.3, 0.67, 1]) {
        const p = dockPoint({ edge, offset }, b)
        assert.ok(p.left >= 0 && p.left + x <= w && p.top >= 0 && p.top + y <= h)
        assert.ok(validDock(nearestDock(p, b)))
      }
    }
  }
})
test('损坏或不支持的本地偏好不可用', () => {
  for (const bad of [
    null,
    {},
    { edge: 'top', offset: -1 },
    { edge: 'top', offset: 2 },
    { edge: 'left', offset: '0' },
    { edge: 'bottom', offset: NaN },
    { edge: 'center', offset: 0 },
  ]) {
    assert.equal(validDock(bad), false)
  }
})
