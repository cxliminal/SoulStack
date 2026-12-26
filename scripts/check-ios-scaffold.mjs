import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parse } from 'yaml'

const root = 'ios/SoulStackMobile'
const project = parse(await readFile(join(root, 'project.yml'), 'utf8'))
const target = project.targets.SoulStackMobile
assert.equal(target.productName, target.settings.base.PRODUCT_NAME)
const sources = target.sources.map((item) => item.path)
const swift = [
  'SoulStackMobileApp.swift',
  'ContentView.swift',
  'SoulStackWebView.swift',
  'WorkspaceAddress.swift',
]
for (const name of swift) {
  assert.ok(sources.includes(name), name + ' 未加入工程')
  assert.ok((await readFile(join(root, name), 'utf8')).trim(), name + ' 为空')
}
assert.ok(sources.includes('Assets.xcassets'))
const iconRoot = join(root, 'Assets.xcassets/AppIcon.appiconset')
const icons = JSON.parse(await readFile(join(iconRoot, 'Contents.json'), 'utf8')).images
for (const item of icons) {
  const data = await readFile(join(iconRoot, item.filename))
  const size = parseInt(item.size) * parseInt(item.scale)
  assert.equal(data.readUInt32BE(16), size)
  assert.equal(data.readUInt32BE(20), size)
}
const content = await readFile(join(root, 'SoulStackWebView.swift'), 'utf8')
assert.match(content, /WKWebViewConfiguration/)
assert.match(content, /allowsInlineMediaPlayback/)
assert.match(content, /soulstackSettings/)
const uiTests = project.targets.SoulStackMobileUITests
assert.ok(target.scheme.testTargets.includes('SoulStackMobileUITests'))
assert.equal(uiTests.type, 'bundle.ui-testing')
assert.equal(uiTests.settings.base.TEST_TARGET_NAME, 'SoulStackMobile')
const plistPath = join(root, target.settings.base.INFOPLIST_FILE)
const plist = await readFile(plistPath, 'utf8')
for (const key of [
  'NSLocalNetworkUsageDescription',
  'NSMicrophoneUsageDescription',
  'NSLocationWhenInUseUsageDescription',
  'CFBundleExecutable',
])
  assert.ok(plist.includes(key), key)
if (process.platform === 'darwin') {
  const dir = await mkdtemp(join(tmpdir(), 'soulstack-ios-'))
  try {
    const executable = join(dir, 'address-check')
    execFileSync('plutil', ['-lint', plistPath], { stdio: 'inherit' })
    execFileSync('swiftc', ['-parse', ...swift.map((name) => join(root, name))])
    execFileSync('swiftc', ['-parse', ...uiTests.sources.map(({ path }) => join(root, path))])
    execFileSync('swiftc', [
      join(root, 'WorkspaceAddress.swift'),
      'tests/WorkspaceAddressTests.swift',
      '-o',
      executable,
    ])
    execFileSync(executable, [], { stdio: 'inherit' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
console.log('iOS 工程源码、图标和权限配置通过检查')
