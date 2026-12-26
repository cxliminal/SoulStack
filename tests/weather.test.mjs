import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fetchLiveWeather,
  getWeatherScenario,
  readWeather,
  scenarioFromCode,
} from '../client/weather-state.js'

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
