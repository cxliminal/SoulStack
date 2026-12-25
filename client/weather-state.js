import React, { useCallback, useEffect, useRef, useState } from 'react'

export const WEATHER_SCENARIOS = {
  clear: {
    label: '晴朗',
    icon: 'sun',
    kind: 'clear',
    intensity: 'clear',
    temp: 24,
    feels: 25,
    humidity: 42,
    precip: 8,
    wind: 2.4,
    windLabel: '微风',
    hint: '光线穿过荷叶，水面保持轻微反光',
  },
  cloudy: {
    label: '多云',
    icon: 'cloud',
    kind: 'cloud',
    intensity: 'light',
    temp: 21,
    feels: 21,
    humidity: 58,
    precip: 24,
    wind: 3.1,
    windLabel: '和风',
    hint: '云影缓慢掠过，场景亮度柔和下来',
  },
  drizzle: {
    label: '小雨',
    icon: 'drizzle',
    kind: 'rain',
    intensity: 'light',
    temp: 18,
    feels: 17,
    humidity: 86,
    precip: 72,
    wind: 3.8,
    windLabel: '东南风',
    hint: '细雨落在水面，溅起一圈圈很轻的涟漪',
  },
  rain: {
    label: '中雨',
    icon: 'rain',
    kind: 'rain',
    intensity: 'medium',
    temp: 17,
    feels: 16,
    humidity: 91,
    precip: 88,
    wind: 5.6,
    windLabel: '偏南风',
    hint: '雨幕更密，近景水滴与水面反射同步增强',
  },
  storm: {
    label: '雷雨',
    icon: 'storm',
    kind: 'storm',
    intensity: 'storm',
    temp: 16,
    feels: 15,
    humidity: 95,
    precip: 96,
    wind: 8.8,
    windLabel: '阵风',
    hint: '风向推动雨线，偶尔有远处雷光划过云层',
  },
  snow: {
    label: '细雪',
    icon: 'snow',
    kind: 'snow',
    intensity: 'light',
    temp: -2,
    feels: -5,
    humidity: 78,
    precip: 64,
    wind: 2.8,
    windLabel: '北风',
    hint: '雪粒有不同景深，落在水面时留下短暂的细纹',
  },
  fog: {
    label: '薄雾',
    icon: 'fog',
    kind: 'fog',
    intensity: 'light',
    temp: 12,
    feels: 12,
    humidity: 97,
    precip: 18,
    wind: 1.2,
    windLabel: '静风',
    hint: '远景被雾气拉开层次，水面反射变得朦胧',
  },
}

export const WEATHER_DEFAULT = {
  mode: 'loading',
  scenario: 'drizzle',
  updatedAt: Date.now(),
}

const storageKey = 'soulstack.weather.v1'
const liveStorageKey = 'soulstack.weather.live.v2'
const eventName = 'soul-weather'
const weatherApi = 'https://api.open-meteo.com/v1/forecast'
const geolocationTimeout = 9000
const nativeLocationTimeout = 24000
const reverseGeocodeTimeout = 6000
const ipLocationTimeout = 8000
const cacheTtl = 15 * 60 * 1000

const numberOr = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback)

export function scenarioFromCode(code, isDay = true) {
  const value = numberOr(code, 2)
  if (value === 0) return 'clear'
  if (value === 1) return isDay ? 'clear' : 'cloudy'
  if (value === 2 || value === 3) return 'cloudy'
  if (value === 45 || value === 48) return 'fog'
  if ([51, 53, 56, 57].includes(value)) return 'drizzle'
  if ([61, 63, 66, 80, 81].includes(value)) return 'rain'
  if ([65, 67, 82, 95, 96, 99].includes(value)) return 'storm'
  if ([71, 73, 75, 77, 85, 86].includes(value)) return 'snow'
  return 'cloudy'
}

export function getWeatherScenario(id) {
  return WEATHER_SCENARIOS[id] || WEATHER_SCENARIOS[WEATHER_DEFAULT.scenario]
}

function emitWeather(value) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(eventName, { detail: value }))
}

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key))
  } catch {
    return null
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* Storage can be disabled in private windows. */
  }
}

function isUsableLiveWeather(value) {
  const label = value?.location?.label
  return Boolean(
    value?.mode === 'live' &&
    value.current &&
    value.location &&
    label &&
    !['定位不可用', '当前位置'].includes(label) &&
    value.location.city,
  )
}

export function readWeather() {
  const live = readJson(liveStorageKey)
  if (isUsableLiveWeather(live)) return live
  const value = readJson(storageKey)
  if (value?.manual && Object.hasOwn(WEATHER_SCENARIOS, value.scenario)) {
    return {
      ...WEATHER_DEFAULT,
      ...value,
      mode: value.mode || 'demo',
      updatedAt: Number(value.updatedAt) || Date.now(),
    }
  }
  return WEATHER_DEFAULT
}

export function readLiveWeather() {
  const value = readJson(liveStorageKey)
  return isUsableLiveWeather(value) ? value : null
}

export function saveWeather(next) {
  const value = {
    ...WEATHER_DEFAULT,
    ...next,
    mode: 'demo',
    manual: true,
    scenario: Object.hasOwn(WEATHER_SCENARIOS, next.scenario) ? next.scenario : WEATHER_DEFAULT.scenario,
    updatedAt: Date.now(),
  }
  saveJson(storageKey, value)
  emitWeather(value)
  return value
}

export function applyWeatherRoot(weather) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const current = getWeatherScenario(weather.scenario)
  root.dataset.weather = current.kind
  root.dataset.weatherIntensity = current.intensity
  root.style.setProperty('--weather-temp', current.temp + '°')
  root.style.setProperty('--weather-precip', current.precip + '%')
}

function normalizeLocation(latitude, longitude, extra = {}) {
  return {
    latitude: Number(Number(latitude).toFixed(4)),
    longitude: Number(Number(longitude).toFixed(4)),
    label: extra.label || '当前位置',
    ...extra,
  }
}

async function getNativeLocation() {
  const handler = typeof window !== 'undefined' ? window.webkit?.messageHandlers?.soulLocation : null
  if (!handler?.postMessage) throw new Error('当前环境不支持原生定位')
  let result
  try {
    result = await Promise.race([
      handler.postMessage({ action: 'request' }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('原生定位响应超时')), nativeLocationTimeout),
      ),
    ])
  } catch (error) {
    if (/权限未开启|系统设置/.test(error?.message || '')) error.code = 'permission-denied'
    throw error
  }
  if (!Number.isFinite(Number(result?.latitude)) || !Number.isFinite(Number(result?.longitude)))
    throw new Error(result?.error || '原生定位失败')
  return normalizeLocation(result.latitude, result.longitude, {
    accuracy: numberOr(result.accuracy),
    source: 'native',
  })
}

function getBrowserCoordinates() {
  if (typeof navigator === 'undefined' || !navigator.geolocation)
    return Promise.reject(new Error('当前环境不支持自动定位'))
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve(
          normalizeLocation(coords.latitude, coords.longitude, {
            accuracy: numberOr(coords.accuracy),
            source: 'browser',
          }),
        ),
      (error) => reject(new Error(error.code === 1 ? '定位权限未开启' : '暂时无法获取位置')),
      { enableHighAccuracy: false, timeout: geolocationTimeout, maximumAge: cacheTtl },
    )
  })
}

async function reverseGeocode(location) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), reverseGeocodeTimeout)
  try {
    const params = new URLSearchParams({
      latitude: location.latitude,
      longitude: location.longitude,
      localityLanguage: 'zh',
    })
    const response = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?${params}`, {
      signal: controller.signal,
    })
    const payload = await response.json()
    if (!response.ok) throw new Error('城市名称获取失败')
    const city = payload.city || payload.locality || payload.principalSubdivision
    return city ? { ...location, label: city, city } : location
  } finally {
    clearTimeout(timer)
  }
}

async function getIpLocation() {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ipLocationTimeout)
  try {
    const endpoints = ['/api/weather/location', 'https://ipwho.is/', 'https://ipapi.co/json/']
    let lastError
    for (const endpoint of endpoints) {
      try {
        const response = await fetch(endpoint, { signal: controller.signal })
        const payload = await response.json()
        if (
          !response.ok ||
          payload.success === false ||
          !Number.isFinite(Number(payload.latitude)) ||
          !Number.isFinite(Number(payload.longitude))
        )
          throw new Error('网络定位失败')
        const city = payload.city || payload.region || payload.country_name
        return normalizeLocation(payload.latitude, payload.longitude, {
          label: payload.label || (city ? `${city} · 网络推测` : '当前位置 · 网络推测'),
          city,
          source: payload.source || 'ip',
          approximate: true,
          timezone: payload.timezone,
        })
      } catch (error) {
        lastError = error
      }
    }
    throw lastError || new Error('网络定位失败')
  } finally {
    clearTimeout(timer)
  }
}

async function getBrowserLocation() {
  const reverseOrApproximate = async (location) => {
    try {
      return await reverseGeocode(location)
    } catch {
      try {
        return await getIpLocation()
      } catch {
        throw new Error('城市名称获取失败')
      }
    }
  }
  let lastError
  try {
    const location = await getNativeLocation()
    return await reverseOrApproximate(location)
  } catch (error) {
    lastError = error
  }
  if (lastError?.code === 'permission-denied') {
    try {
      return await getIpLocation()
    } catch {
      throw lastError
    }
  }
  try {
    const location = await getBrowserCoordinates()
    return await reverseOrApproximate(location)
  } catch (error) {
    lastError = error
  }
  try {
    return await getIpLocation()
  } catch {
    throw lastError || new Error('暂时无法获取位置')
  }
}

function nearestHourIndex(times, currentTime) {
  const currentHour = String(currentTime || '').slice(0, 13) + ':00'
  const exact = times.indexOf(currentHour)
  if (exact >= 0) return exact
  return 0
}

function itemAt(values, index, fallback = null) {
  return Array.isArray(values) && values[index] !== undefined ? values[index] : fallback
}

function windLabel(degrees) {
  const value = numberOr(degrees)
  const labels = ['北风', '东北风', '东风', '东南风', '南风', '西南风', '西风', '西北风']
  return labels[Math.round(value / 45) % 8]
}

function buildForecastUrl(location) {
  const params = new URLSearchParams({
    latitude: location.latitude,
    longitude: location.longitude,
    current:
      'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,weather_code,wind_speed_10m,wind_direction_10m',
    hourly:
      'temperature_2m,apparent_temperature,precipitation_probability,precipitation,rain,weather_code,wind_speed_10m,relative_humidity_2m',
    daily:
      'weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,precipitation_probability_max,precipitation_sum,rain_sum,wind_speed_10m_max,sunrise,sunset',
    temperature_unit: 'celsius',
    wind_speed_unit: 'kmh',
    precipitation_unit: 'mm',
    timezone: 'auto',
    forecast_days: '7',
  })
  return weatherApi + '?' + params
}

export async function fetchLiveWeather(location, signal) {
  const response = await fetch(buildForecastUrl(location), { signal })
  const payload = await response.json()
  if (!response.ok || payload.error) throw new Error(payload.reason || '天气服务暂时不可用')
  const current = payload.current || {}
  const hourly = payload.hourly || {}
  const daily = payload.daily || {}
  const currentIndex = nearestHourIndex(hourly.time || [], current.time)
  const scenario = scenarioFromCode(current.weather_code, Boolean(current.is_day))
  const hourlyForecast = (hourly.time || []).slice(currentIndex, currentIndex + 24).map((time, offset) => {
    const index = currentIndex + offset
    const code = numberOr(itemAt(hourly.weather_code, index), current.weather_code)
    return {
      time,
      temperature: numberOr(itemAt(hourly.temperature_2m, index)),
      apparentTemperature: numberOr(itemAt(hourly.apparent_temperature, index)),
      probability: numberOr(itemAt(hourly.precipitation_probability, index)),
      precipitation: numberOr(itemAt(hourly.precipitation, index)),
      wind: numberOr(itemAt(hourly.wind_speed_10m, index)),
      humidity: numberOr(itemAt(hourly.relative_humidity_2m, index)),
      weatherCode: code,
      scenario: scenarioFromCode(code, true),
    }
  })
  const dailyForecast = (daily.time || []).slice(0, 7).map((date, index) => {
    const code = numberOr(itemAt(daily.weather_code, index), current.weather_code)
    return {
      date,
      temperatureMax: numberOr(itemAt(daily.temperature_2m_max, index)),
      temperatureMin: numberOr(itemAt(daily.temperature_2m_min, index)),
      apparentMax: numberOr(itemAt(daily.apparent_temperature_max, index)),
      probability: numberOr(itemAt(daily.precipitation_probability_max, index)),
      precipitation: numberOr(itemAt(daily.precipitation_sum, index)),
      wind: numberOr(itemAt(daily.wind_speed_10m_max, index)),
      weatherCode: code,
      scenario: scenarioFromCode(code, true),
    }
  })
  const probability = numberOr(hourlyForecast[0]?.probability, numberOr(dailyForecast[0]?.probability))
  const timestamp = Date.now()
  const weather = {
    mode: 'live',
    scenario,
    weatherCode: numberOr(current.weather_code),
    location: {
      ...location,
      timezone: payload.timezone,
      timezoneAbbreviation: payload.timezone_abbreviation,
      label: location.label || '当前位置',
    },
    current: {
      time: current.time,
      temperature: numberOr(current.temperature_2m),
      apparentTemperature: numberOr(current.apparent_temperature),
      humidity: numberOr(current.relative_humidity_2m),
      precipitation: numberOr(current.precipitation),
      rain: numberOr(current.rain),
      probability,
      wind: numberOr(current.wind_speed_10m),
      windDirection: numberOr(current.wind_direction_10m),
      windLabel: windLabel(current.wind_direction_10m),
      isDay: Boolean(current.is_day),
    },
    hourly: hourlyForecast,
    daily: dailyForecast,
    updatedAt: timestamp,
    fetchedAt: timestamp,
    source: 'Open-Meteo',
  }
  saveJson(liveStorageKey, weather)
  emitWeather(weather)
  return weather
}

async function requestLiveWeather(previous) {
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    nativeLocationTimeout + reverseGeocodeTimeout + ipLocationTimeout + 2000,
  )
  try {
    const previousLocation = previous?.location
    const reusable =
      previousLocation?.latitude &&
      previousLocation?.longitude &&
      previousLocation?.label &&
      !['当前位置', '定位不可用'].includes(previousLocation.label)
    const location = reusable ? previousLocation : await getBrowserLocation()
    return await fetchLiveWeather(location, controller.signal)
  } finally {
    clearTimeout(timeout)
  }
}

export function useWeather() {
  const initialWeather = useRef(null)
  if (!initialWeather.current) initialWeather.current = readWeather()
  const [weather, setWeather] = useState(initialWeather.current)
  const [status, setStatus] = useState(() =>
    readLiveWeather() || (initialWeather.current.mode === 'demo' && initialWeather.current.manual)
      ? 'ready'
      : 'loading',
  )
  const [error, setError] = useState('')
  const mounted = useRef(true)
  const inFlight = useRef(null)
  const refresh = useCallback(
    async ({ forceLocation = false } = {}) => {
      if (inFlight.current) return inFlight.current
      const cached = readLiveWeather()
      const previous = forceLocation ? null : cached || (weather.mode === 'live' ? weather : null)
      setStatus('loading')
      setError('')
      const task = requestLiveWeather(previous)
        .then((next) => {
          if (!mounted.current) return next
          setWeather(next)
          setStatus('ready')
          return next
        })
        .catch((reason) => {
          if (mounted.current) {
            setStatus(cached ? 'stale' : 'error')
            setError(reason?.name === 'AbortError' ? '天气服务响应超时' : reason?.message || '天气暂不可用')
          }
          return null
        })
        .finally(() => {
          inFlight.current = null
        })
      inFlight.current = task
      return task
    },
    [weather],
  )

  useEffect(() => {
    mounted.current = true
    const cached = readLiveWeather()
    if (cached) setWeather(cached)
    const missingCity = !cached?.location?.label || ['当前位置', '定位不可用'].includes(cached.location.label)
    const shouldRefresh = !cached || missingCity || Date.now() - Number(cached.fetchedAt || 0) > cacheTtl
    if (shouldRefresh) refresh()
    const onWeather = (event) => setWeather(event.detail || readWeather())
    const onStorage = () => setWeather(readWeather())
    const onVisibility = () => {
      if (!document.hidden && cached && Date.now() - Number(cached.fetchedAt || 0) > cacheTtl) refresh()
    }
    window.addEventListener(eventName, onWeather)
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', onVisibility)
    const timer = setInterval(() => refresh(), cacheTtl)
    return () => {
      mounted.current = false
      window.removeEventListener(eventName, onWeather)
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisibility)
      clearInterval(timer)
    }
  }, [])

  useEffect(() => applyWeatherRoot(weather), [weather])
  return [weather, (scenario) => setWeather(saveWeather({ scenario })), { status, error, refresh }]
}
