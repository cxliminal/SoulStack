import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fetchLiveWeather,
  getWeatherScenario,
  readWeather,
  requestWeatherLocation,
  scenarioFromCode,
} from '../client/weather-state.js'
import { startWeatherCanvas, weatherFps, weatherScale } from '../client/weather-canvas.mjs'

test('天气层按场景和动效设置限帧，超宽屏控制像素开销', () => {
  assert.equal(weatherFps('storm', false), 60)
  assert.equal(weatherFps('rain', true), 30)
  assert.ok(weatherFps('cloud', false) < weatherFps('snow', false))
  assert.ok(weatherFps('clear', true) < weatherFps('clear', false))
  for (const [kind, limit] of [
    ['clear', 1_500_000],
    ['rain', 3_000_000],
  ]) {
    const scale = weatherScale(kind, 3840, 2160, 2)
    assert.ok(3840 * 2160 * scale ** 2 <= limit + 1)
    assert.equal(weatherScale(kind, 1280, 720, 1), 1)
  }
})

test('静止或减少动效只绘制一次，后台和卸载取消绘制，恢复后只有一条动画循环', (t) => {
  const media = Object.assign(new EventTarget(), { matches: false })
  const document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { motion: 'live' } },
    hidden: false,
  })
  let motion,
    draws = 0,
    id = 0
  const pending = new Map()
  const globals = {
    document,
    window: new EventTarget(),
    innerWidth: 1280,
    innerHeight: 720,
    matchMedia: () => media,
    MutationObserver: class {
      constructor(update) {
        motion = update
      }
      observe() {}
      disconnect() {
        motion = null
      }
    },
    requestAnimationFrame(fn) {
      pending.set(++id, fn)
      return id
    },
    cancelAnimationFrame(id) {
      pending.delete(id)
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  const context = {
    clearRect() {
      draws++
    },
    setTransform() {},
    save() {},
    restore() {},
    fill() {},
    beginPath() {},
    arc() {},
  }
  const stop = startWeatherCanvas({ style: {}, getContext: () => context }, getWeatherScenario('snow'))
  assert.equal(draws, 1)
  assert.equal(pending.size, 1)
  media.matches = true
  media.dispatchEvent(new Event('change'))
  assert.equal(pending.size, 0)
  document.documentElement.dataset.motion = 'still'
  media.matches = false
  motion()
  assert.equal(pending.size, 0)
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  const before = draws
  document.documentElement.dataset.motion = 'live'
  motion()
  assert.equal(draws, before)
  assert.equal(pending.size, 0)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(pending.size, 1)
  motion()
  assert.equal(pending.size, 1)
  stop()
  assert.equal(pending.size, 0)
  assert.equal(motion, null)
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(pending.size, 0)
})

test('无定位和缓存时不模拟实况，天气代码区分三种雨量和雷雨', () => {
  const initial = getWeatherScenario(readWeather().scenario)
  assert.equal(initial.kind, 'none')
  assert.equal(initial.temp, undefined)
  for (const [codes, intensity] of [
    [[51, 61, 66, 80], 'light'],
    [[63, 81], 'medium'],
    [[65, 67, 82], 'heavy'],
    [[95, 96, 99], 'storm'],
  ]) {
    for (const code of codes) assert.equal(getWeatherScenario(scenarioFromCode(code)).intensity, intensity)
  }
})

test('保留零度和真实的零值，缺失气象字段不会伪装成零', async (t) => {
  const time = ['2026-12-25T12:00', '2026-12-25T13:00']
  const current = { time: time[0], temperature_2m: 0, weather_code: 61, wind_speed_10m: 0 }
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ current, hourly: { time, temperature_2m: [0, null], precipitation_probability: [0] } }),
  )
  const location = { city: '杭州', label: '杭州', latitude: 30, longitude: 120 }
  const data = await fetchLiveWeather(location)
  assert.equal(data.current.temperature, 0)
  assert.equal(data.current.wind, 0)
  assert.equal(data.current.windLabel, '风速')
  assert.equal(data.current.probability, 0)
  assert.equal(data.current.humidity, null)
  assert.equal(data.current.apparentTemperature, null)
  assert.equal(data.hourly[0].temperature, 0)
  assert.equal(data.hourly[1].temperature, null)
  assert.equal(data.hourly[1].probability, null)
  current.temperature_2m = null
  await assert.rejects(fetchLiveWeather(location), /没有当地实况/)
})

function locationFixture(t, postMessage, userAgent = 'SoulStackDesktop/1') {
  const calls = []
  const globals = {
    window: { webkit: { messageHandlers: { soulLocation: postMessage && { postMessage } } } },
    navigator: {
      userAgent,
      geolocation: {
        getCurrentPosition(success) {
          calls.push('browser')
          success({ coords: { latitude: 30, longitude: 120 } })
        },
      },
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url)
    if (url === '/api/weather/location')
      return Response.json({ city: '估算城市', latitude: 31, longitude: 121 })
    if (url.startsWith('https://api.bigdatacloud.net/')) return Response.json({ city: '测试城市' })
    throw Error('意外请求')
  })
  return calls
}

test('天气组件重挂载或同时刷新时只请求一次定位，结束后允许手动重定位', async (t) => {
  const requests = []
  const calls = locationFixture(t, async (request) => {
    requests.push(request)
    return { latitude: 30, longitude: 120, accuracy: 1000 }
  })
  const results = await Promise.all([requestWeatherLocation(), requestWeatherLocation()])
  assert.equal(requests.length, 1)
  assert.equal(calls.length, 1)
  assert.ok(results.every((location) => location.source === 'native' && location.city === '测试城市'))
  await requestWeatherLocation(true)
  assert.deepEqual(
    requests.map((request) => request.source),
    ['automatic', 'user'],
  )
})

test('桌面定位失败、拒绝、超时或桥接缺失时都不会发起第二次网页授权', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let next
  const calls = locationFixture(t, () => next())
  for (const message of ['定位请求正在进行中', '定位响应超时', '定位权限未开启', '系统定位服务未开启']) {
    next = async () => {
      throw Error(message)
    }
    assert.equal((await requestWeatherLocation()).source, 'ip')
  }
  next = () => new Promise(() => {})
  const pending = requestWeatherLocation()
  t.mock.timers.tick(30_000)
  assert.equal((await pending).source, 'ip')
  delete window.webkit
  assert.equal((await requestWeatherLocation()).source, 'ip')
  assert.deepEqual(calls, Array(6).fill('/api/weather/location'))
})

test('系统清除授权记录时保留再次授权提示，地理编码失败只回退一次', async (t) => {
  const calls = locationFixture(t, async () => ({ authorizationRequired: true }))
  const estimated = await requestWeatherLocation()
  assert.equal(estimated.source, 'ip')
  assert.equal(estimated.authorizationRequired, true)
  window.webkit.messageHandlers.soulLocation.postMessage = async () => ({ latitude: 30, longitude: 120 })
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url)
    throw Error('离线')
  })
  await assert.rejects(requestWeatherLocation(true), /城市名称获取失败/)
  assert.equal(calls.filter((url) => url === '/api/weather/location').length, 2)
  assert.ok(!calls.includes('browser'))
})

test('普通网页继续使用浏览器定位', async (t) => {
  const calls = locationFixture(t, null, 'Mozilla/5.0')
  assert.equal((await requestWeatherLocation()).source, 'browser')
  assert.equal(calls[0], 'browser')
})
