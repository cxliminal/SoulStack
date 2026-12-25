import React, { useEffect, useRef } from 'react'
import {
  Clock3,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  Droplets,
  Gauge,
  MapPin,
  LocateFixed,
  RefreshCw,
  Snowflake,
  Sparkles,
  SunMedium,
  Wind,
} from 'lucide-react'
import {
  WEATHER_SCENARIOS,
  applyWeatherRoot,
  getWeatherScenario,
  readWeather,
  useWeather,
} from './weather-state'

const weatherIcons = {
  sun: SunMedium,
  cloud: Cloud,
  drizzle: CloudDrizzle,
  rain: CloudRain,
  storm: CloudLightning,
  snow: Snowflake,
  fog: CloudFog,
}

function WeatherIcon({ type, size = 22 }) {
  const Icon = weatherIcons[type] || Cloud
  return <Icon size={size} strokeWidth={1.7} />
}

function HourlyLineChart({ hourly = [] }) {
  const points = hourly.slice(0, 24).filter((item) => Number.isFinite(Number(item.temperature)))
  if (!points.length) return <span className="weather-forecast-empty">定位后显示逐小时曲线</span>
  const values = points.map((item) => Number(item.temperature))
  const min = Math.min(...values)
  const span = Math.max(1, Math.max(...values) - min)
  const pointAt = (index) => {
    const x = points.length === 1 ? 50 : (index / (points.length - 1)) * 100
    const y = 84 - ((Number(points[index].temperature) - min) / span) * 58
    return [x, y]
  }
  const path = points.reduce((result, _, index) => {
    const [x, y] = pointAt(index)
    if (index === 0) return `M ${x.toFixed(2)} ${y.toFixed(2)}`
    const [previousX, previousY] = pointAt(index - 1)
    const distance = x - previousX
    const control = Math.max(2, distance * 0.42)
    return `${result} C ${(previousX + control).toFixed(2)} ${previousY.toFixed(2)}, ${(x - control).toFixed(2)} ${y.toFixed(2)}, ${x.toFixed(2)} ${y.toFixed(2)}`
  }, '')
  const labels = points.filter((_, index) => index === 0 || index % 4 === 0 || index === points.length - 1)
  return (
    <div className="weather-hourly-chart" aria-label="未来 24 小时温度折线图">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-hidden="true">
        <defs>
          <linearGradient id="weather-line-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity=".24" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[26, 52, 78].map((y) => (
          <line key={y} x1="0" x2="100" y1={y} y2={y} className="weather-chart-gridline" />
        ))}
        <path d={`${path} L 100 90 L 0 90 Z`} className="weather-chart-area" />
        <path d={path} className="weather-chart-line" />
        {points.map((item, index) => {
          if (index !== 0 && index % 4 !== 0 && index !== points.length - 1) return null
          const [x, y] = pointAt(index)
          return <circle key={item.time + index} cx={x} cy={y} r="1.6" className="weather-chart-dot" />
        })}
      </svg>
      <div className="weather-chart-labels">
        {labels.map((item, index) => (
          <span key={item.time + index}>
            <b>{index === 0 ? '现在' : String(item.time || '').slice(11, 16) || '--:--'}</b>
            <strong>{Math.round(item.temperature)}°</strong>
          </span>
        ))}
      </div>
    </div>
  )
}

function seedDrop(drop, width, height, initial = false) {
  const z = 0.18 + Math.random() * 0.82
  drop.x = Math.random() * width
  drop.y = initial ? Math.random() * height : -20 - Math.random() * height * 0.35
  drop.z = z
  drop.length = 7 + z * 26
  drop.speed = 340 + z * 680
  drop.drift = -8 + Math.random() * 18
  drop.alpha = 0.12 + z * 0.55
}

function seedSnowflake(flake, width, height, initial = false) {
  flake.x = Math.random() * width
  flake.y = initial ? Math.random() * height : -12 - Math.random() * height * 0.2
  flake.z = 0.24 + Math.random() * 0.76
  flake.radius = 0.8 + flake.z * 3.3
  flake.speed = 12 + flake.z * 32
  flake.swing = 10 + Math.random() * 20
  flake.phase = Math.random() * Math.PI * 2
  flake.alpha = 0.25 + flake.z * 0.58
}

function startWeatherCanvas(canvas) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return () => {}
  const root = document.documentElement
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const opaque = matchMedia('(forced-colors: active), (prefers-reduced-transparency: reduce)')
  let width = 0
  let height = 0
  let dpr = 1
  let weather = readWeather()
  let scenario = getWeatherScenario(weather.scenario)
  let drops = []
  let flakes = []
  let ripples = []
  let frame = 0
  let last = 0
  let elapsed = 0
  let visible = !document.hidden
  let lightningAt = performance.now() + 6500
  let lightning = 0
  let disposed = false

  const isAnimated = () => !reduced.matches && !opaque.matches && root.dataset.motion !== 'still' && visible
  const countFor = () => {
    if (scenario.kind === 'rain' || scenario.kind === 'storm')
      return scenario.intensity === 'light' ? 55 : scenario.intensity === 'medium' ? 135 : 240
    if (scenario.kind === 'snow') return 86
    return 0
  }
  const resize = () => {
    width = innerWidth
    height = innerHeight
    dpr = Math.min(window.devicePixelRatio || 1, 1.35)
    canvas.width = Math.max(2, Math.round(width * dpr))
    canvas.height = Math.max(2, Math.round(height * dpr))
    canvas.style.width = width + 'px'
    canvas.style.height = height + 'px'
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    resetParticles(true)
  }
  const resetParticles = (initial = false) => {
    const count = countFor()
    drops = Array.from({ length: count }, () => {
      const drop = {}
      seedDrop(drop, width, height, initial)
      return drop
    })
    flakes = Array.from({ length: scenario.kind === 'snow' ? 86 : 0 }, () => {
      const flake = {}
      seedSnowflake(flake, width, height, initial)
      return flake
    })
    ripples = []
  }
  const schedule = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  }
  const drawSun = (time) => {
    const x = width * 0.78 + Math.sin(time * 0.05) * width * 0.025
    const y = height * 0.18 + Math.cos(time * 0.04) * height * 0.012
    const halo = ctx.createRadialGradient(x, y, 0, x, y, Math.max(width, height) * 0.34)
    halo.addColorStop(0, 'rgba(255,239,173,.34)')
    halo.addColorStop(0.24, 'rgba(255,222,136,.12)')
    halo.addColorStop(1, 'rgba(255,222,136,0)')
    ctx.fillStyle = halo
    ctx.fillRect(0, 0, width, height)
  }
  const drawClouds = (time) => {
    ctx.save()
    ctx.globalAlpha = 0.15
    for (let index = 0; index < 3; index++) {
      const drift = ((time * (5 + index * 1.8) + index * width * 0.42) % (width * 1.55)) - width * 0.28
      const y = height * (0.15 + index * 0.12)
      const gradient = ctx.createLinearGradient(drift, y, drift + width * 0.82, y)
      gradient.addColorStop(0, 'rgba(214,230,242,0)')
      gradient.addColorStop(0.28, 'rgba(211,227,239,.85)')
      gradient.addColorStop(0.68, 'rgba(228,239,245,.72)')
      gradient.addColorStop(1, 'rgba(214,230,242,0)')
      ctx.fillStyle = gradient
      ctx.beginPath()
      ctx.ellipse(drift + width * 0.4, y, width * 0.42, height * 0.08, 0, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }
  const drawFog = (time) => {
    ctx.save()
    ctx.globalCompositeOperation = 'screen'
    for (let index = 0; index < 4; index++) {
      const y = height * (0.48 + index * 0.1)
      const drift = Math.sin(time * 0.08 + index) * width * 0.12
      const gradient = ctx.createLinearGradient(0, y, width, y)
      gradient.addColorStop(0, 'rgba(220,242,241,0)')
      gradient.addColorStop(0.25, 'rgba(221,242,239,.08)')
      gradient.addColorStop(0.55, 'rgba(244,249,242,.16)')
      gradient.addColorStop(1, 'rgba(220,242,241,0)')
      ctx.fillStyle = gradient
      ctx.beginPath()
      ctx.ellipse(width * 0.5 + drift, y, width * 0.6, height * 0.055, 0, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }
  const addRipple = (x, y, z) => {
    if (ripples.length > 110) ripples.shift()
    ripples.push({
      x,
      y,
      age: 0,
      life: 0.62 + z * 0.55,
      radius: 2 + z * 3,
      max: 16 + z * 30,
      alpha: 0.16 + z * 0.34,
    })
  }
  const drawRain = (dt, time) => {
    const waterline = height * 0.68
    ctx.save()
    ctx.lineCap = 'round'
    ctx.globalCompositeOperation = 'screen'
    for (const drop of drops) {
      const wind = scenario.wind * 8
      drop.x += (drop.drift + wind) * dt * drop.z
      drop.y += drop.speed * dt * (scenario.kind === 'storm' ? 1.2 : 1)
      if (drop.y > waterline && drop.y - drop.speed * dt <= waterline && Math.random() < 0.78)
        addRipple(drop.x, waterline + Math.random() * height * 0.28, drop.z)
      if (drop.y > height + drop.length || drop.x > width + 30) seedDrop(drop, width, height)
      ctx.strokeStyle = `rgba(218,238,255,${drop.alpha})`
      ctx.lineWidth = 0.55 + drop.z * (scenario.kind === 'storm' ? 1.6 : 1.1)
      ctx.beginPath()
      ctx.moveTo(drop.x, drop.y)
      ctx.lineTo(drop.x - (wind * 0.04 + drop.drift * 0.02), drop.y - drop.length)
      ctx.stroke()
    }
    for (let index = ripples.length - 1; index >= 0; index--) {
      const ripple = ripples[index]
      ripple.age += dt
      const progress = ripple.age / ripple.life
      if (progress >= 1) {
        ripples.splice(index, 1)
        continue
      }
      const fade = 1 - progress
      ctx.strokeStyle = `rgba(195,235,244,${ripple.alpha * fade})`
      ctx.lineWidth = 0.7 + fade * 1.15
      ctx.beginPath()
      ctx.ellipse(
        ripple.x,
        ripple.y,
        ripple.radius + ripple.max * progress,
        (ripple.radius + ripple.max * progress) * 0.26,
        0,
        0,
        Math.PI * 2,
      )
      ctx.stroke()
      if (scenario.kind === 'storm' && progress < 0.28) {
        ctx.fillStyle = `rgba(230,248,255,${fade * 0.18})`
        ctx.beginPath()
        ctx.arc(ripple.x, ripple.y, 1.5 + fade * 3, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    if (scenario.kind === 'storm') {
      const foreground = 10
      for (let index = 0; index < foreground; index++) {
        const x = ((index * 173 + time * 24) % (width + 160)) - 80
        const y = ((index * 83 + time * 58) % (height + 140)) - 70
        const radius = 2 + (index % 4) * 1.7
        const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 3)
        glow.addColorStop(0, 'rgba(238,251,255,.33)')
        glow.addColorStop(1, 'rgba(238,251,255,0)')
        ctx.fillStyle = glow
        ctx.beginPath()
        ctx.arc(x, y, radius * 3, 0, Math.PI * 2)
        ctx.fill()
      }
      if (performance.now() > lightningAt) {
        lightning = 0.75
        lightningAt = performance.now() + 6500 + Math.random() * 10500
      }
      if (lightning > 0.01) {
        ctx.globalAlpha = lightning * 0.17
        ctx.fillStyle = '#e9f6ff'
        ctx.fillRect(0, 0, width, height)
        ctx.globalAlpha = lightning * 0.85
        ctx.strokeStyle = '#e8f5ff'
        ctx.lineWidth = 1.2
        ctx.beginPath()
        let x = width * (0.24 + Math.random() * 0.54)
        let y = height * 0.06
        ctx.moveTo(x, y)
        for (let index = 0; index < 5; index++) {
          x += (Math.random() - 0.5) * 42
          y += height * (0.035 + Math.random() * 0.045)
          ctx.lineTo(x, y)
        }
        ctx.stroke()
        lightning *= 0.84
      }
    }
    ctx.restore()
  }
  const drawSnow = (dt, time) => {
    ctx.save()
    ctx.globalCompositeOperation = 'screen'
    for (const flake of flakes) {
      flake.y += flake.speed * dt
      flake.x += Math.sin(time * 0.7 + flake.phase) * flake.swing * dt
      if (flake.y > height + 10) seedSnowflake(flake, width, height)
      ctx.fillStyle = `rgba(245,251,255,${flake.alpha})`
      ctx.beginPath()
      ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }
  const draw = (now) => {
    if (disposed || !visible) return
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016
    last = now
    elapsed += dt
    ctx.clearRect(0, 0, width, height)
    if (scenario.kind === 'clear') drawSun(elapsed)
    if (scenario.kind === 'cloud') drawClouds(elapsed)
    if (scenario.kind === 'fog') drawFog(elapsed)
    if (scenario.kind === 'rain' || scenario.kind === 'storm') drawRain(dt, elapsed)
    if (scenario.kind === 'snow') drawSnow(dt, elapsed)
    if (isAnimated()) frame = requestAnimationFrame(draw)
  }
  const refresh = () => {
    cancelAnimationFrame(frame)
    last = 0
    if (visible) {
      draw(performance.now())
      if (isAnimated()) frame = requestAnimationFrame(draw)
    }
  }
  const update = (next) => {
    weather = next || readWeather()
    scenario = getWeatherScenario(weather.scenario)
    applyWeatherRoot(weather)
    resetParticles()
    refresh()
  }
  const onWeather = (event) => update(event.detail)
  const onVisibility = () => {
    visible = !document.hidden
    refresh()
  }
  const onMotion = () => refresh()
  const motionObserver = new MutationObserver(onMotion)
  motionObserver.observe(root, { attributes: true, attributeFilter: ['data-motion'] })
  window.addEventListener('soul-weather', onWeather)
  window.addEventListener('resize', resize)
  document.addEventListener('visibilitychange', onVisibility)
  reduced.addEventListener?.('change', onMotion)
  opaque.addEventListener?.('change', onMotion)
  resize()
  update(weather)
  return () => {
    disposed = true
    cancelAnimationFrame(frame)
    window.removeEventListener('soul-weather', onWeather)
    window.removeEventListener('resize', resize)
    document.removeEventListener('visibilitychange', onVisibility)
    reduced.removeEventListener?.('change', onMotion)
    opaque.removeEventListener?.('change', onMotion)
    motionObserver.disconnect()
  }
}

export function WeatherAtmosphere() {
  const ref = useRef(null)
  useEffect(() => startWeatherCanvas(ref.current), [])
  return <canvas ref={ref} className="weather-atmosphere" aria-hidden="true" />
}

export function WeatherCard() {
  const [weather, setWeather, controls] = useWeather()
  const current = getWeatherScenario(weather.scenario)
  const live = weather.mode === 'live' && weather.current
  const locationLabel = live
    ? weather.location?.label || '当前位置'
    : controls.status === 'loading'
      ? '正在获取当前位置'
      : controls.status === 'error'
        ? '定位不可用'
        : '动效预览'
  const display = live
    ? {
        label: current.label,
        icon: current.icon,
        kind: current.kind,
        temp: Math.round(weather.current.temperature),
        feels: Math.round(weather.current.apparentTemperature),
        humidity: Math.round(weather.current.humidity),
        precip: Math.round(weather.current.probability),
        wind: Math.round(weather.current.wind * 10) / 10,
        windLabel: weather.current.windLabel,
        hint: current.hint,
      }
    : current
  const updated = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(weather.updatedAt))
  const formatDay = (value, index) => {
    if (!value) return '--'
    if (index === 0) return '今天'
    const date = new Date(value + 'T12:00:00')
    return `${date.getMonth() + 1}/${date.getDate()}`
  }
  const retry = () => controls.refresh({ forceLocation: true })
  const statusLabel =
    controls.status === 'loading'
      ? '正在更新'
      : controls.status === 'stale'
        ? '离线缓存'
        : controls.status === 'error'
          ? '需要定位'
          : weather.mode === 'demo'
            ? '动效预览'
            : '实时联动'
  return (
    <section className="weather-card lens" data-weather-card="true" aria-label="天气状态">
      <header className="weather-card-header">
        <span className="weather-card-title">
          <Sparkles size={15} />
          天气实况
        </span>
        <span className={'weather-live weather-live-' + controls.status}>
          <i aria-hidden="true" />
          {statusLabel}
        </span>
      </header>
      <div className="weather-summary" aria-controls="weather-details">
        <span className="weather-icon" data-kind={current.kind}>
          <WeatherIcon type={current.icon} size={34} />
        </span>
        <span className="weather-reading">
          <small>
            <MapPin size={12} /> {locationLabel} · 更新于 {updated}
          </small>
          <strong>{display.temp}°</strong>
          <span>
            {display.label} · 体感 {display.feels}°
          </span>
        </span>
      </div>
      <div className="weather-metrics" aria-label="天气指标">
        <span>
          <Droplets size={14} /> 降水 {display.precip}%
        </span>
        <span>
          <Gauge size={14} /> 湿度 {display.humidity}%
        </span>
        <span>
          <Wind size={14} /> {display.windLabel} {display.wind} km/h
        </span>
        <button
          type="button"
          className="weather-refresh"
          onClick={retry}
          disabled={controls.status === 'loading'}
        >
          <LocateFixed size={13} /> 重新定位
        </button>
      </div>
      <div id="weather-details" className="weather-details weather-details-open">
        <div className="weather-detail-head">
          <p>{controls.error || display.hint}</p>
          {controls.error && (
            <button type="button" className="weather-retry" onClick={retry}>
              <RefreshCw size={13} /> 重试
            </button>
          )}
        </div>
        <>
          <section className="weather-forecast-block" aria-labelledby="weather-hourly-label">
            <div className="weather-forecast-label" id="weather-hourly-label">
              <Clock3 size={13} /> 未来 24 小时
            </div>
            <HourlyLineChart hourly={live ? weather.hourly : []} />
          </section>
        </>
        <details className="weather-preview">
          <summary>动效预览</summary>
          <div className="weather-scenarios" role="group" aria-label="天气场景">
            {Object.entries(WEATHER_SCENARIOS).map(([id, item]) => (
              <button
                type="button"
                key={id}
                aria-pressed={id === weather.scenario && weather.mode === 'demo'}
                className={id === weather.scenario && weather.mode === 'demo' ? 'chosen' : ''}
                onClick={() => setWeather(id)}
              >
                <WeatherIcon type={item.icon} size={15} />
                {item.label}
              </button>
            ))}
          </div>
        </details>
        <span className="weather-footnote">
          {live
            ? `天气数据由 Open-Meteo 提供 · ${weather.location?.timezone || '自动时区'}`
            : '场景会同步影响壁纸色温、风向、雨幕和水面涟漪。'}
        </span>
      </div>
    </section>
  )
}
