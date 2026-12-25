import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TTSPlayer, systemVoice } from '../client/voice-player.mjs'

const local = { name: 'Tingting', localService: true, lang: 'zh-CN', voiceURI: 'compact' }
const system = { id: 'Tingting (Chinese (China mainland))', shortName: 'Tingting', locale: 'zh_CN' }

test('Mac 直接播报只匹配同一个本地音色和语言，忽略网络音色与不同口音', () => {
  const other = [
    { ...local, localService: false },
    { ...local, lang: 'zh-TW' },
    { ...local, name: 'Eddy' },
  ]
  assert.equal(systemVoice(other, [system], system.id, 'zh-CN'), undefined)
  assert.equal(
    systemVoice([...other, { ...local, voiceURI: 'super-compact' }, local], [system], system.id, 'zh-CN'),
    local,
  )
  assert.equal(systemVoice([local], [], 'Tingting', 'zh-CN'), local)
  assert.equal(systemVoice([local], [], 'Tingting', 'zh-HK'), undefined)
})

function speechFixture(t) {
  const calls = [],
    files = []
  const synth = {
    getVoices: () => [local],
    cancel() {},
    speak(u) {
      calls.push(u)
    },
  }
  const overrides = {
    window: { speechSynthesis: synth },
    SpeechSynthesisUtterance: class {
      constructor(text) {
        this.text = text
      }
    },
    Audio: class {
      async play() {
        queueMicrotask(() => this.onended?.())
      }
    },
    fetch: async (url, opts) => {
      assert.equal(url, '/api/voice/speak')
      files.push(JSON.parse(opts.body).text)
      return new Response('local audio')
    },
  }
  for (const [key, value] of Object.entries(overrides)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  const player = new TTSPlayer(true)
  t.after(() => player.stop())
  return { player, synth, calls, files }
}

test('Mac 本机直接播报，被打断后不念排队文字也不再请求文件', async (t) => {
  const { player, calls, files } = speechFixture(t)
  const answer = player.speak('项目一。'.repeat(45))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].voice, local)
  assert.equal(calls[0].lang, 'zh-CN')
  calls[0].onstart()
  const late = calls[0].onend
  player.stop()
  late()
  assert.equal((await answer).interrupted, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(files, [])
})

test('直接播报第二段未启动时，仅为未说出的内容生成音频', async (t) => {
  const { player, synth, files } = speechFixture(t)
  const first = '先做第一件事情'.repeat(10) + '。',
    second = '再做第二件事情'.repeat(6) + '。'
  const spoken = []
  synth.speak = (u) => {
    if (u.text === first) {
      u.onstart()
      u.onend()
    } else u.onerror()
  }
  const result = await player.speak(first + second, { onStartChunk: (text, i) => spoken.push([text, i]) })
  assert.equal(result.interrupted, false)
  assert.deepEqual(files, [second])
  assert.deepEqual(spoken.at(-1), [second, 1])
  assert.equal(player.urls.size, 0)
})

test('没有可用的本机音色时保留系统文件播报，挂断不会启动迟到的请求', async (t) => {
  const { player, calls, files } = speechFixture(t)
  assert.equal((await player.speak('切换音色。', { voice: 'Sinji', language: 'zh-HK' })).interrupted, false)
  assert.deepEqual(files, ['切换音色。'])
  assert.equal(calls.length, 0)
  const queued = player.speak('挂断后不播放。')
  player.stop()
  assert.equal((await queued).interrupted, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(files, ['切换音色。'])
})
