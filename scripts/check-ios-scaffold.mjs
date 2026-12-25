import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const files = [
  'ios/SoulStackMobile/SoulStackMobileApp.swift',
  'ios/SoulStackMobile/ContentView.swift',
  'ios/SoulStackMobile/SoulStackWebView.swift',
  'ios/SoulStackMobile/Info.plist',
  'ios/SoulStackMobile/project.yml',
]
for (const file of files) {
  const text = await readFile(file, 'utf8')
  assert.ok(text.trim(), file + ' 为空')
}
const content = await readFile('ios/SoulStackMobile/SoulStackWebView.swift', 'utf8')
assert.match(content, /WKWebViewConfiguration/)
assert.match(content, /allowsInlineMediaPlayback/)
assert.match(content, /soulstackSettings/)
const plist = await readFile('ios/SoulStackMobile/Info.plist', 'utf8')
assert.match(plist, /NSLocalNetworkUsageDescription/)
assert.match(plist, /NSMicrophoneUsageDescription/)
console.log('iOS 外壳源文件检查通过')
