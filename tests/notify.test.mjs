import assert from 'node:assert/strict'
import { test } from 'node:test'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { appUrl, notificationStatus, notify } from '../server/notify.mjs'

const example = {
  title: 'Soul Stack · 通知测试',
  body: '虚构事项「领取云朵明信片」的测试提醒。',
  id: 'test.postcard.' + Date.now(),
}

test('系统通知状态可查询，无需请求授权', async () => {
  const result = await notificationStatus()
  assert.ok(['granted', 'denied', 'unknown', 'unavailable'].includes(result.status))
  assert.ok(result.detail.length > 0)
})

test('无唯一编号的提醒不能发送，且跳转地址仅允许本机 Soul Stack 页面', async () => {
  await assert.rejects(notify({ ...example, id: '' }), /编号/)
  await assert.rejects(notify({ ...example, url: 'https://example.com/' }), /本机/)
  await assert.rejects(notify({ ...example, url: 'file:///etc/passwd' }), /本机/)
  assert.equal(appUrl('task/123'), 'http://127.0.0.1:4761/#task/123')
})

const built =
  process.platform === 'darwin' &&
  existsSync(new URL('../native/build/Soul Stack.app/Contents/MacOS/Reminders', import.meta.url))

test('本机提醒助手声明并携带与桌面版同名的有效图标', { skip: !built }, () => {
  const contents = new URL('../native/build/Soul Stack.app/Contents/', import.meta.url)
  const iconName = (url) =>
    childProcess
      .execFileSync(
        '/usr/bin/plutil',
        ['-extract', 'CFBundleIconFile', 'raw', '-o', '-', fileURLToPath(url)],
        { encoding: 'utf8' },
      )
      .trim()
  const name = iconName(new URL('Info.plist', contents))
  assert.equal(name, iconName(new URL('../native/desktop/Info.plist', import.meta.url)))
  const icon = readFileSync(new URL('Resources/' + name, contents))
  assert.equal(icon.toString('ascii', 0, 4), 'icns')
  assert.equal(icon.readUInt32BE(4), icon.length)
})

test('模拟拒绝通知权限和送达未确认，不能误报为成功', { skip: !built }, async (t) => {
  const task = { ...example, scenario: 'task' }
  const replies = [
    { status: 'denied', detail: '未授权' },
    { status: 'unavailable', detail: 'macOS 已接收请求，未能核实送达。' },
    { status: 'granted', detail: '未核实送达', delivered: false },
    { status: 'granted', detail: '已核实送达', delivered: true },
  ]
  const files = []
  // execFile exposes a custom util.promisify implementation, so use a plain
  // replacement instead of a mock proxy that inherits its real launcher.
  const original = childProcess.execFile
  childProcess.execFile = (path, args, _options, callback) => {
    assert.equal(path, '/usr/bin/open')
    const request = args[args.indexOf('-i') + 1]
    const result = args[args.indexOf('-o') + 1]
    files.push(request, result)
    assert.deepEqual(JSON.parse(readFileSync(request, 'utf8')), { action: 'notify', ...task })
    assert.ok(!args.join(' ').includes(example.body))
    writeFileSync(result, JSON.stringify(replies.shift()))
    callback(null, '', '')
  }
  syncBuiltinESMExports()
  t.after(() => {
    childProcess.execFile = original
    syncBuiltinESMExports()
  })
  const { promisify } = await import('node:util')
  const { execFile } = await import('node:child_process')
  assert.equal(execFile, childProcess.execFile)
  assert.equal(execFile[promisify.custom], undefined)
  const mocked = await import('../server/notify.mjs?mock')
  await assert.rejects(mocked.notify(task), { message: '未授权', deliveryUnknown: false })
  await assert.rejects(mocked.notify(task), { deliveryUnknown: true })
  await assert.rejects(mocked.notify(task), { message: '未核实送达', deliveryUnknown: true })
  assert.equal((await mocked.notify(task)).delivered, true)
  assert.equal(files.length, 8)
  assert.equal(
    files.some((path) => existsSync(path)),
    false,
  )
})

test(
  '实际发送并用通知中心回读，重复 ID 仅复用已投递提醒',
  {
    skip: process.env.SOULSTACK_TEST_NOTIFY !== '1',
  },
  async () => {
    assert.equal((await notificationStatus()).status, 'granted')
    assert.equal((await notify(example)).delivered, true)
    assert.match((await notify(example)).detail, /已在通知中心/)
  },
)

test('待办和番茄钟到点时，本机通知保留场景供系统选择不同铃声', async () => {
  const { deliverToChannel } = await import('../server/notification-senders.mjs')
  const inbox = []
  for (const scenario of ['task', 'focus']) {
    await deliverToChannel(
      { provider: 'macos' },
      { ...example, scenario },
      {
        macosSend: async (msg) => inbox.push(msg),
      },
    )
  }
  assert.deepEqual(
    inbox.map((msg) => msg.scenario),
    ['task', 'focus'],
  )
})
