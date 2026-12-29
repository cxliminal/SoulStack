import { useCallback, useEffect, useRef, useState } from 'react'
import {
  observeWeather,
  readWeather,
  readLiveWeather,
  saveLiveWeather,
  saveWeather,
} from './weather-display.mjs'

export {
  WEATHER_SCENARIOS,
  WEATHER_DEFAULT,
  getWeatherScenario,
  readWeather,
  readLiveWeather,
  saveWeather,
  applyWeatherRoot,
} from './weather-display.mjs'

const weatherApi = 'https://api.open-meteo.com/v1/forecast'
const geolocationTimeout = 9000
// Leave time for the two 12 s native phases and the WebKit reply.
const nativeLocationTimeout = 26000
const reverseGeocodeTimeout = 6000
const ipLocationTimeout = 8000
const cacheTtl = 15 * 60 * 1000
export const locationPermissionHint =
  'macOS 未确认上次的定位权限，可能是授权超时或权限已重置。点「重新定位」可再次申请。'

const numberOr = (value, fallback = 0) =>
  value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback
const reading = (value) => (Number.isFinite(value) ? value : null)

export function scenarioFromCode(code, isDay = true) {
  const value = numberOr(code, 2)
  if (value === 0) return 'clear'
  if (value === 1) return isDay ? 'clear' : 'cloudy'
  if (value === 2 || value === 3) return 'cloudy'
  if (value === 45 || value === 48) return 'fog'
  if ([51, 53, 55, 56, 57, 61, 66, 80].includes(value)) return 'drizzle'
  if ([63, 81].includes(value)) return 'rain'
  if ([65, 67, 82].includes(value)) return 'downpour'
  if ([95, 96, 99].includes(value)) return 'storm'
  if ([71, 73, 75, 77, 85, 86].includes(value)) return 'snow'
  return 'cloudy'
}

function normalizeLocation(latitude, longitude, extra = {}) {
  return {
    latitude: Number(Number(latitude).toFixed(4)),
    longitude: Number(Number(longitude).toFixed(4)),
    label: extra.label || '当前位置',
    ...extra,
  }
}

function usesNativeLocation() {
  return (
    typeof globalThis.window?.webkit?.messageHandlers?.soulLocation?.postMessage === 'function' ||
    globalThis.navigator?.userAgent?.includes('SoulStackDesktop/')
  )
}

async function getNativeLocation(userInitiated) {
  const handler = globalThis.window?.webkit?.messageHandlers?.soulLocation
  if (!handler?.postMessage) throw new Error('当前环境不支持原生定位')
  let result, timer
  try {
    result = await Promise.race([
      handler.postMessage({ action: 'request', source: userInitiated ? 'user' : 'automatic' }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('原生定位响应超时')), nativeLocationTimeout)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
  if (result?.authorizationRequired)
    throw Object.assign(new Error(locationPermissionHint), { authorizationRequired: true })
  if (!Number.isFinite(result?.latitude) || !Number.isFinite(result?.longitude))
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
    const city = [payload.city, payload.locality, payload.principalSubdivision]
      .find((value) => typeof value === 'string' && value.trim())
      ?.trim()
    if (!city) throw new Error('城市名称获取失败')
    return { ...location, label: city, city }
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
          payload.latitude == null ||
          payload.longitude == null ||
          Math.abs(Number(payload.latitude)) > 90 ||
          Math.abs(Number(payload.longitude)) > 180 ||
          !Number.isFinite(Number(payload.latitude)) ||
          !Number.isFinite(Number(payload.longitude))
        )
          throw new Error('网络定位失败')
        const city = [payload.city, payload.region, payload.country_name]
          .find((value) => typeof value === 'string' && value.trim())
          ?.trim()
        if (!city) throw new Error('网络定位未返回城市')
        return normalizeLocation(payload.latitude, payload.longitude, {
          label: payload.label || `${city} · 网络推测`,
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

async function resolveWeatherLocation(userInitiated) {
  // A native failure must never start a second permission flow in WKWebView.
  let coordinates
  try {
    coordinates = usesNativeLocation()
      ? await getNativeLocation(userInitiated)
      : await getBrowserCoordinates()
    return await reverseGeocode(coordinates)
  } catch (error) {
    try {
      const estimate = await getIpLocation()
      if (error?.authorizationRequired) estimate.authorizationRequired = true
      return estimate
    } catch {
      if (coordinates) throw new Error('城市名称获取失败')
      throw error
    }
  }
}

// A card may remount while the system permission sheet is still visible.
let locationInFlight
export function requestWeatherLocation(userInitiated = false) {
  locationInFlight ??= resolveWeatherLocation(userInitiated).finally(() => {
    locationInFlight = null
  })
  return locationInFlight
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
    temperature_unit: 'celsius',
    wind_speed_unit: 'kmh',
    precipitation_unit: 'mm',
    timezone: 'auto',
    forecast_hours: '24',
  })
  return weatherApi + '?' + params
}

export async function fetchLiveWeather(location, signal) {
  const response = await fetch(buildForecastUrl(location), { signal })
  const payload = await response.json()
  if (!response.ok || payload.error) throw new Error(payload.reason || '天气服务暂时不可用')
  const current = payload.current || {}
  const hourly = payload.hourly || {}
  if (!Number.isFinite(current.temperature_2m) || !Number.isFinite(current.weather_code))
    throw new Error('暂时没有当地实况数据，请稍后重试。')
  const currentIndex = nearestHourIndex(hourly.time || [], current.time)
  const scenario = scenarioFromCode(current.weather_code, Boolean(current.is_day))
  const hourlyForecast = (hourly.time || []).slice(currentIndex, currentIndex + 24).map((time, offset) => {
    const index = currentIndex + offset
    const code = reading(itemAt(hourly.weather_code, index))
    return {
      time,
      temperature: reading(itemAt(hourly.temperature_2m, index)),
      apparentTemperature: reading(itemAt(hourly.apparent_temperature, index)),
      probability: reading(itemAt(hourly.precipitation_probability, index)),
      precipitation: reading(itemAt(hourly.precipitation, index)),
      wind: reading(itemAt(hourly.wind_speed_10m, index)),
      humidity: reading(itemAt(hourly.relative_humidity_2m, index)),
      weatherCode: code,
      scenario: code == null ? null : scenarioFromCode(code, true),
    }
  })
  const probability = hourlyForecast[0]?.probability ?? null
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
      temperature: reading(current.temperature_2m),
      apparentTemperature: reading(current.apparent_temperature),
      humidity: reading(current.relative_humidity_2m),
      precipitation: reading(current.precipitation),
      rain: reading(current.rain),
      probability,
      wind: reading(current.wind_speed_10m),
      windDirection: reading(current.wind_direction_10m),
      windLabel: Number.isFinite(current.wind_direction_10m) ? windLabel(current.wind_direction_10m) : '风速',
      isDay: Boolean(current.is_day),
    },
    hourly: hourlyForecast,
    updatedAt: timestamp,
    fetchedAt: timestamp,
    source: 'Open-Meteo',
  }
  saveLiveWeather(weather)
  return weather
}

async function requestLiveWeather(previous, forceLocation) {
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    nativeLocationTimeout + reverseGeocodeTimeout + ipLocationTimeout + 2000,
  )
  try {
    const previousLocation = previous?.location
    const reusable =
      Number.isFinite(previousLocation?.latitude) &&
      Number.isFinite(previousLocation?.longitude) &&
      previousLocation?.label &&
      // A grant may arrive after a timeout. At the next weather update, check
      // native status again instead of keeping the approximate city forever.
      !(previousLocation.approximate && usesNativeLocation()) &&
      !['当前位置', '定位不可用'].includes(previousLocation.label)
    const location = reusable ? previousLocation : await requestWeatherLocation(forceLocation)
    try {
      return await fetchLiveWeather(location, controller.signal)
    } catch (cause) {
      const error = new Error(controller.signal.aborted ? '天气服务响应超时' : '天气服务暂不可用', { cause })
      error.location = location
      throw error
    }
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
  const [pendingLocation, setPendingLocation] = useState(null)
  const mounted = useRef(true)
  const inFlight = useRef(null)
  const refresh = useCallback(
    async ({ forceLocation = false } = {}) => {
      if (inFlight.current) return inFlight.current
      const cached = readLiveWeather()
      const previous = forceLocation ? null : cached || (weather.mode === 'live' ? weather : null)
      setStatus('loading')
      setError('')
      setPendingLocation(null)
      const task = requestLiveWeather(previous, forceLocation)
        .then((next) => {
          if (!mounted.current) return next
          setWeather(next)
          setStatus('ready')
          return next
        })
        .catch((reason) => {
          if (mounted.current) {
            if (cached) setWeather(cached)
            setPendingLocation(reason?.location || null)
            setStatus(cached ? 'stale' : 'error')
            setError(reason?.name === 'AbortError' ? '获取位置超时' : reason?.message || '天气暂不可用')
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
    const stopObserving = observeWeather((next) => {
      setWeather(next)
      if (next.mode === 'live' || next.mode === 'demo') {
        setPendingLocation(null)
        setStatus('ready')
        setError('')
      }
    })
    const onVisibility = () => {
      const latest = readLiveWeather()
      if (!document.hidden && Date.now() - Number(latest?.fetchedAt || 0) > cacheTtl) refresh()
    }
    window.addEventListener('online', onVisibility)
    document.addEventListener('visibilitychange', onVisibility)
    const timer = setInterval(onVisibility, cacheTtl)
    return () => {
      mounted.current = false
      stopObserving()
      window.removeEventListener('online', onVisibility)
      document.removeEventListener('visibilitychange', onVisibility)
      clearInterval(timer)
    }
  }, [])

  return [
    weather,
    (scenario) => setWeather(saveWeather({ scenario })),
    { status, error, pendingLocation, refresh },
  ]
}
