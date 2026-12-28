// A slow halo moves a fraction of a pixel per frame. Keep rain responsive
// while capping the work and backing-store size on high-refresh, Retina and 4K displays.
export function weatherFps(kind, gentle) {
  const live = kind === 'clear' ? 8 : kind === 'cloud' || kind === 'fog' ? 12 : kind === 'snow' ? 30 : 60
  return gentle ? live / 2 : live
}

export function weatherScale(kind, width, height, dpr) {
  const soft = ['clear', 'cloud', 'fog'].includes(kind)
  const pixels = soft ? 1_500_000 : 3_000_000
  return Math.min(dpr, soft ? 1 : 1.35, Math.sqrt(pixels / Math.max(1, width * height)))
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

export function startWeatherCanvas(canvas, scenario) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return () => {}
  const root = document.documentElement
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let width = 0
  let height = 0
  let dpr = 1
  let drops = []
  let flakes = []
  let ripples = []
  let timer = 0
  let frame = 0
  let last = 0
  let elapsed = 0
  let visible = !document.hidden
  let lightningAt = performance.now() + 6500
  let lightning = 0
  let disposed = false

  const isAnimated = () => !reduced.matches && root.dataset.motion !== 'still' && visible
  const countFor = () => {
    if (scenario.kind !== 'rain' && scenario.kind !== 'storm') return 0
    return scenario.intensity === 'light' ? 55 : scenario.intensity === 'medium' ? 135 : 240
  }
  const resize = () => {
    width = innerWidth
    height = innerHeight
    dpr = weatherScale(scenario.kind, width, height, window.devicePixelRatio || 1)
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
    const wind = scenario.wind * 8
    ctx.save()
    ctx.lineCap = 'round'
    ctx.globalCompositeOperation = 'screen'
    for (const drop of drops) {
      const previousY = drop.y
      drop.x += (drop.drift + wind) * dt * drop.z
      drop.y += drop.speed * dt * (scenario.kind === 'storm' || scenario.intensity === 'heavy' ? 1.2 : 1)
      if (drop.y > waterline && previousY <= waterline && Math.random() < 0.78)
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
      if (isAnimated() && performance.now() > lightningAt) {
        lightning = 0.75
        lightningAt = performance.now() + 6500 + Math.random() * 10500
      }
      if (isAnimated() && lightning > 0.01) {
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
        lightning *= Math.pow(0.84, dt * 60)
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
    const gentle = root.dataset.motion === 'gentle'
    const interval = 1000 / weatherFps(scenario.kind, gentle)
    if (last && now - last < interval - 2) {
      frame = requestAnimationFrame(draw)
      return
    }
    const dt = (last ? Math.min(0.3, (now - last) / 1000) : 0.016) * (gentle ? 0.55 : 1)
    last = now
    elapsed += dt
    ctx.clearRect(0, 0, width, height)
    if (scenario.kind === 'clear') drawSun(elapsed)
    if (scenario.kind === 'cloud') drawClouds(elapsed)
    if (scenario.kind === 'fog') drawFog(elapsed)
    if (scenario.kind === 'rain' || scenario.kind === 'storm') drawRain(dt, elapsed)
    if (scenario.kind === 'snow') drawSnow(dt, elapsed)
    if (!isAnimated()) return
    // For slow gradients, skip waking the main thread at display frequency.
    if (interval > 45) {
      timer = setTimeout(() => {
        frame = requestAnimationFrame(draw)
      }, interval - 10)
    } else frame = requestAnimationFrame(draw)
  }
  const refresh = () => {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    last = 0
    // draw owns the next frame, including after resizing and theme changes.
    if (visible) draw(performance.now())
  }
  const onVisibility = () => {
    visible = !document.hidden
    refresh()
  }
  const onMotion = () => refresh()
  const motionObserver = new MutationObserver(onMotion)
  motionObserver.observe(root, { attributes: true, attributeFilter: ['data-motion'] })
  const onResize = () => {
    resize()
    refresh()
  }
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onVisibility)
  reduced.addEventListener?.('change', onMotion)
  resize()
  refresh()
  return () => {
    disposed = true
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    window.removeEventListener('resize', onResize)
    document.removeEventListener('visibilitychange', onVisibility)
    reduced.removeEventListener?.('change', onMotion)
    motionObserver.disconnect()
  }
}
