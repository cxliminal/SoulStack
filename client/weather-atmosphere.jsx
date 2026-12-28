import React, { useEffect, useRef } from 'react'
import { applyWeatherRoot, getWeatherScenario, observeWeather, readWeather } from './weather-display.mjs'

export function WeatherAtmosphere() {
  const ref = useRef(null)
  useEffect(() => {
    const canvas = ref.current
    const opaque = matchMedia('(forced-colors: active), (prefers-reduced-transparency: reduce)')
    let current = null
    let weather = readWeather()
    let stop
    let revision = 0
    const sync = () => {
      const scenario = getWeatherScenario(weather.scenario)
      const next = opaque.matches || scenario.kind === 'none' ? null : scenario
      if (next === current) return
      current = next
      const version = ++revision
      stop?.()
      stop = null
      if (!next) {
        canvas.width = canvas.height = 2
        return
      }
      import('./weather-canvas.mjs')
        .then(({ startWeatherCanvas }) => {
          if (version === revision) stop = startWeatherCanvas(canvas, next)
        })
        .catch(() => {
          // The CSS backdrop remains available if the optional effect is offline.
          if (version === revision) current = null
        })
    }
    const update = (value) => {
      weather = value
      applyWeatherRoot(weather)
      sync()
    }
    update(weather)
    const unsubscribe = observeWeather(update)
    opaque.addEventListener('change', sync)
    return () => {
      revision++
      unsubscribe()
      opaque.removeEventListener('change', sync)
      stop?.()
    }
  }, [])
  return <canvas ref={ref} width={2} height={2} className="weather-atmosphere" aria-hidden="true" />
}
