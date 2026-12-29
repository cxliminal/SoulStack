import React from 'react'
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
import { WEATHER_SCENARIOS, getWeatherScenario, locationPermissionHint, useWeather } from './weather-state'

const weatherIcons = {
  location: LocateFixed,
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
  const points = hourly.slice(0, 24)
  const values = points.map((item) => item.temperature).filter(Number.isFinite)
  if (!values.length) return <span className="weather-forecast-empty">暂无逐小时预报</span>
  const min = Math.min(...values)
  const span = Math.max(1, Math.max(...values) - min)
  const pointAt = (index) => {
    const x = points.length === 1 ? 50 : (index / (points.length - 1)) * 100
    const y = 84 - ((Number(points[index].temperature) - min) / span) * 58
    return [x, y]
  }
  const path = points.reduce((result, item, index) => {
    if (!Number.isFinite(item.temperature)) return result
    const [x, y] = pointAt(index)
    if (!Number.isFinite(points[index - 1]?.temperature)) return `${result}M ${x.toFixed(2)} ${y.toFixed(2)}`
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
        {values.length === points.length && (
          <path d={`${path} L 100 90 L 0 90 Z`} className="weather-chart-area" />
        )}
        <path d={path} className="weather-chart-line" />
        {points.map((item, index) => {
          if (!Number.isFinite(item.temperature)) return null
          if (
            index % 4 !== 0 &&
            index !== points.length - 1 &&
            Number.isFinite(points[index - 1]?.temperature)
          )
            return null
          const [x, y] = pointAt(index)
          return <circle key={item.time + index} cx={x} cy={y} r="1.6" className="weather-chart-dot" />
        })}
      </svg>
      <div className="weather-chart-labels">
        {labels.map((item, index) => (
          <span key={item.time + index}>
            <b>{index === 0 ? '现在' : String(item.time || '').slice(11, 16) || '--:--'}</b>
            <strong>{Number.isFinite(item.temperature) ? Math.round(item.temperature) + '°' : '—'}</strong>
          </span>
        ))}
      </div>
    </div>
  )
}

function rounded(value, scale = 1) {
  return Number.isFinite(value) ? Math.round(value * scale) / scale : null
}

export function WeatherCard() {
  const [weather, setWeather, controls] = useWeather()
  const current = getWeatherScenario(weather.scenario)
  const live = weather.mode === 'live' && weather.current
  const location = live ? weather.location : controls.pendingLocation
  const locationLabel = location
    ? location.label || location.city || '当前位置'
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
        temp: rounded(weather.current.temperature),
        feels: rounded(weather.current.apparentTemperature),
        humidity: rounded(weather.current.humidity),
        precip: rounded(weather.current.probability),
        wind: rounded(weather.current.wind, 10),
        windLabel: weather.current.windLabel,
        hint: current.hint,
      }
    : current
  const updated = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(weather.updatedAt))
  const hasReading = Boolean(live || weather.mode === 'demo')
  const retry = () => controls.refresh({ forceLocation: true })
  const statusLabel =
    controls.status === 'loading'
      ? '正在更新'
      : controls.status === 'stale'
        ? '离线缓存'
        : controls.status === 'error'
          ? location
            ? '服务不可用'
            : '需要定位'
          : ''
  const estimated = location?.approximate || location?.source === 'ip'
  const stale = controls.status === 'stale'
  const compactStatus = stale ? '缓存' : estimated ? '估算' : ''
  const permissionHint = location?.authorizationRequired ? locationPermissionHint : ''
  const retryLabel = controls.error && location && !permissionHint ? '重试' : '重新定位'
  const summary = [locationLabel, statusLabel, hasReading && display.label, permissionHint, controls.error]
    .filter(Boolean)
    .join(' · ')
  return (
    <section className="weather-card lens" data-weather-card="true" aria-label="天气状态" title={summary}>
      <header className={'weather-card-header' + (controls.status === 'ready' ? ' weather-live-ready' : '')}>
        <span className="weather-card-title">
          <Sparkles size={15} />
          {weather.mode === 'demo' ? '动效预览' : '天气实况'}
        </span>
        {statusLabel && (
          <span className={'weather-live weather-live-' + controls.status}>
            <i aria-hidden="true" />
            {statusLabel}
          </span>
        )}
      </header>
      <div className="weather-summary" aria-controls="weather-details">
        <span className="weather-icon" data-kind={current.kind}>
          <WeatherIcon type={current.icon} size={34} />
        </span>
        <span className="weather-reading">
          <small aria-label={summary}>
            <MapPin size={12} />
            <span className="weather-place" title={locationLabel}>
              {location?.city || locationLabel}
            </span>
            {estimated && <span className="weather-network">网络推测</span>}
            {compactStatus && <span className="weather-short-status">{compactStatus}</span>}
            {hasReading && <time> · 更新于 {updated}</time>}
          </small>
          <strong>{hasReading ? display.temp + '°' : '—'}</strong>
          <span>
            {hasReading ? (
              <>
                {display.label}
                {display.feels != null && <span className="weather-feels"> · 体感 {display.feels}°</span>}
              </>
            ) : controls.status === 'error' ? (
              location ? (
                '暂无实况'
              ) : (
                '定位失败'
              )
            ) : (
              '正在获取实况'
            )}
          </span>
        </span>
      </div>
      <div className="weather-metrics" aria-label="天气指标" data-unavailable={!hasReading || undefined}>
        {display.precip != null && (
          <span>
            <Droplets size={14} /> 降水 {display.precip}%
          </span>
        )}
        {display.humidity != null && (
          <span>
            <Gauge size={14} /> 湿度 {display.humidity}%
          </span>
        )}
        {display.wind != null && (
          <span>
            <Wind size={14} /> {display.windLabel} {display.wind} km/h
          </span>
        )}
        <button
          type="button"
          className="weather-refresh"
          title={permissionHint || controls.error || retryLabel}
          aria-label={retryLabel}
          onClick={retry}
          disabled={controls.status === 'loading'}
        >
          <LocateFixed size={13} /> {retryLabel}
        </button>
      </div>
      <div id="weather-details" className="weather-details weather-details-open">
        <div className="weather-detail-head">
          <p>{controls.error || permissionHint || display.hint}</p>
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
            {live ? (
              <HourlyLineChart hourly={weather.hourly} />
            ) : (
              <span className="weather-forecast-empty">
                {controls.status === 'error'
                  ? '天气暂不可用'
                  : weather.mode === 'demo'
                    ? '重新定位以显示实况'
                    : '正在获取逐小时预报'}
              </span>
            )}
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
