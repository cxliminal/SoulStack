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
  downpour: {
    label: '大雨',
    icon: 'rain',
    kind: 'rain',
    intensity: 'heavy',
    temp: 16,
    feels: 15,
    humidity: 95,
    precip: 96,
    wind: 7,
    windLabel: '强风',
    hint: '雨线加密，水面荡起密集涟漪',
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

// Waiting for a forecast must never trigger an invented weather effect.
const unavailable = { label: '暂无实况', kind: 'none', intensity: 'none', icon: 'location' }
export const WEATHER_DEFAULT = {
  mode: 'loading',
  scenario: null,
  updatedAt: Date.now(),
}

const storageKey = 'soulstack.weather.v1'
const liveStorageKey = 'soulstack.weather.live.v2'
const eventName = 'soul-weather'

export function getWeatherScenario(id) {
  return Object.hasOwn(WEATHER_SCENARIOS, id) ? WEATHER_SCENARIOS[id] : unavailable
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
  if (current === unavailable) {
    root.style.removeProperty('--weather-temp')
    root.style.removeProperty('--weather-precip')
  } else {
    root.style.setProperty('--weather-temp', (weather.current?.temperature ?? current.temp) + '°')
    const probability = weather.mode === 'live' ? weather.current?.probability : current.precip
    if (Number.isFinite(probability)) root.style.setProperty('--weather-precip', probability + '%')
    else root.style.removeProperty('--weather-precip')
  }
}

export function saveLiveWeather(weather) {
  saveJson(liveStorageKey, weather)
  emitWeather(weather)
}

// The widget and background also follow a refresh from another window.
// A preview selected here takes effect immediately, even in private mode.
export function observeWeather(onChange) {
  const onWeather = (event) => onChange(event.detail || readWeather())
  const onStorage = (event) => {
    if ([storageKey, liveStorageKey, null].includes(event.key)) onChange(readWeather())
  }
  window.addEventListener(eventName, onWeather)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(eventName, onWeather)
    window.removeEventListener('storage', onStorage)
  }
}
