import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Blend, RotateCcw, X, Pause, Play, Wind, Volume2 } from 'lucide-react'
import { inMacApp } from './desktop'
import { useOptics } from './optics'
import { useKeyboardInset } from './viewport'

import { scenes, faces, decodedPoster, poster, scenePosition, portraitQuery } from './scenes/catalog'
import { useWallpaper } from './scenes/wallpaper'
import { LiquidSelection } from './liquid'
import { SoundSettings } from './sound-settings'
import { defaultSounds, updateSounds } from './sounds.mjs'
import { WeatherAtmosphere } from './weather-atmosphere'

const speeds = { still: ['静止', Pause], gentle: ['轻柔', Wind], live: ['流动', Play] }
const defaults = {
  scene: inMacApp ? 'lake' : 'tide',
  transparency: 56,
  blur: 14,
  motion: 'live',
  face: 'auto',
}
const ranges = {
  transparency: { min: 25, max: 64, label: '玻璃通透度', unit: '%' },
  blur: { min: 8, max: 40, label: '磨砂强度', unit: ' px' },
}
const storageKey = 'soulstack.appearance.v1'
const panelId = 'workspace-appearance'

function readSettings() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey))
    if (
      value &&
      Object.hasOwn(scenes, value.scene) &&
      Object.entries(ranges).every(
        ([key, { min, max }]) => Number.isInteger(value[key]) && value[key] >= min && value[key] <= max,
      )
    )
      return {
        scene: value.scene,
        transparency: value.transparency,
        blur: value.blur,
        motion: Object.hasOwn(speeds, value.motion) ? value.motion : defaults.motion,
        face: Object.hasOwn(faces, value.face) ? value.face : defaults.face,
      }
  } catch {
    /* Storage may be disabled in private windows. */
  }
  return defaults
}

function wallpaperStyle(scene) {
  const [x, y] = scenePosition(scene)
  return {
    '--scene': 'url("' + poster(scene) + '")',
    '--scene-position': x + '% ' + y + '%',
    '--scene-size': 'cover',
  }
}
function applyAppearance({ scene, transparency, blur, face, motion }) {
  const root = document.documentElement
  const item = scenes[scene]
  const source = poster(scene)
  if (root.dataset.scene !== scene || root.dataset.sceneSource !== source) {
    root.dataset.sceneSource = source
    for (const [key, value] of Object.entries(wallpaperStyle(scene))) root.style.setProperty(key, value)
    root.dataset.tone = item.tone
    root.dataset.scene = scene
    const chrome = document.querySelector('meta[name="theme-color"]')
    if (chrome) chrome.content = item.color
  }
  const choice = face === 'auto' ? item.clock : face
  if (root.dataset.face !== choice) {
    root.dataset.face = choice
    window.dispatchEvent(new Event('soul-clock'))
  }
  root.dataset.motion = motion
  root.style.setProperty('--frost-alpha', String(1 - transparency / 100))
  root.style.setProperty('--frost-blur', blur + 'px')
}

// Pick the saved landscape while the workspace is still loading.
const initialAppearance = readSettings()
applyAppearance(initialAppearance)

// A very small sample of the local wallpaper keeps the light diffused even
// in software compositors. Reuse it while scrolling instead of filtering a
// viewport-sized image for every pane on each frame.
function useFrostSample(scene, blur, source) {
  useEffect(() => {
    const root = document.documentElement
    if (!getComputedStyle(root).getPropertyValue('--sample-scene').trim()) return
    let image,
      frame,
      disposed = false
    const draw = () => {
      if (!image?.naturalWidth || disposed) return
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const aspect = image.naturalWidth / image.naturalHeight
      const span = Math.max(innerWidth, innerHeight * aspect)
      const filter = 'filter' in ctx
      canvas.width = Math.min(224, Math.max(20, Math.round(span / (blur * (filter ? 0.55 : 1.75)))))
      canvas.height = Math.round(canvas.width / aspect)
      ctx.imageSmoothingQuality = 'high'
      ctx.globalAlpha = 0.92
      if (filter) ctx.filter = 'blur(1.8px) saturate(110%)'
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      // Upscale once before handing the sample to compositors that use
      // nearest-neighbour scaling for small, fixed background images.
      const diffuse = document.createElement('canvas')
      diffuse.width = Math.max(432, canvas.width * 3)
      diffuse.height = Math.round(diffuse.width / aspect)
      const output = diffuse.getContext('2d')
      if (!output) return
      output.imageSmoothingEnabled = true
      output.imageSmoothingQuality = 'high'
      output.drawImage(canvas, 0, 0, diffuse.width, diffuse.height)
      root.style.setProperty('--sample', 'url("' + diffuse.toDataURL() + '")')
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(draw)
    }
    decodedPoster(scene).then(
      (photo) => {
        image = photo
        draw()
      },
      () => {
        if (!disposed) root.style.removeProperty('--sample')
      },
    )
    window.addEventListener('resize', schedule)
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
    }
  }, [scene, blur, source])
}

// In Firefox, continuously compositing a backdrop as tall as a task list
// is costly. During a scroll, draw only its visible part plus the corners.
function useViewportFrost() {
  useEffect(() => {
    if (!CSS.supports('-moz-appearance', 'none')) return
    const root = document.documentElement
    let timer, pane
    function rest() {
      clearTimeout(timer)
      delete root.dataset.scrolling
      pane?.style.removeProperty('--glass-frame')
      pane = null
    }
    function move() {
      if (!root.style.getPropertyValue('--sample')) return
      const main = document.querySelector('.shell main:not(.page-today,.page-chat)')
      if (main) {
        const box = main.getBoundingClientRect()
        const frame = [box.top, root.clientWidth - box.right, root.clientHeight - box.bottom, box.left]
          .map((n) => Math.max(-32, n) + 'px')
          .join(' ')
        if (main.style.getPropertyValue('--glass-frame') !== frame)
          main.style.setProperty('--glass-frame', frame)
      }
      pane = main
      if (!root.dataset.scrolling) root.dataset.scrolling = 'true'
      clearTimeout(timer)
      timer = setTimeout(rest, 140)
    }
    window.addEventListener('scroll', move, { passive: true })
    window.addEventListener('resize', rest)
    return () => {
      rest()
      window.removeEventListener('scroll', move)
      window.removeEventListener('resize', rest)
    }
  }, [])
}

function AppearanceRange({ field, value, onChange }) {
  const { min, max, label, unit } = ranges[field]
  const id = 'appearance-' + field
  return (
    <>
      <label htmlFor={id}>
        {label}
        <output htmlFor={id}>
          {value}
          {unit}
        </output>
      </label>
      <input
        type="range"
        id={id}
        aria-label={label}
        min={min}
        max={max}
        value={value}
        aria-valuetext={value + unit}
        style={{ '--position': ((value - min) / (max - min)) * 100 + '%' }}
        onChange={(e) => onChange(field, e.target.valueAsNumber)}
      />
    </>
  )
}

export function AppearanceButton({ onClick }) {
  return (
    <button
      className="appearance-trigger lens"
      data-lens=""
      type="button"
      aria-label="外观"
      title="外观与音效"
      popoverTarget={panelId}
      onClick={onClick}
    >
      <Blend size={21} />
    </button>
  )
}

export function Appearance({ locked }) {
  const [settings, setSettings] = useState(initialAppearance)
  const [soundPage, setSoundPage] = useState(false)
  const [outgoing, setOutgoing] = useState(null)
  const panel = useRef(null)
  const { scene, transparency, blur, motion, face } = settings
  const [preview, setPreview] = useState(false)
  const previewDialog = useRef(null)
  const illustrated = scenes[scene].pet
  const [portrait, setPortrait] = useState(() => matchMedia(portraitQuery).matches)
  useEffect(() => {
    const media = matchMedia(portraitQuery)
    const update = () => setPortrait(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const source = poster(scene, portrait ? 0.5 : 1)
  const wall = useWallpaper(scene, motion, preview, source)
  useLayoutEffect(() => {
    if (preview && !previewDialog.current?.open) previewDialog.current?.showModal()
  }, [preview])
  useEffect(() => {
    if (preview && locked) previewDialog.current?.close()
  }, [locked, preview])
  useKeyboardInset()
  const glass = useOptics()
  useFrostSample(scene, blur, source)
  useViewportFrost()

  useLayoutEffect(() => {
    applyAppearance(settings)
  }, [settings, source])
  useEffect(() => {
    if (locked && panel.current?.matches(':popover-open')) panel.current.hidePopover()
  }, [locked])
  useEffect(() => {
    function sync(event) {
      if (event.key === storageKey || event.key === null) setSettings(readSettings())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  function save(next) {
    if (next.scene !== scene && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setOutgoing(scene)
    }
    setSettings(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      /* Session only. */
    }
  }
  function update(field, value) {
    save({ ...settings, [field]: value })
  }
  return (
    <>
      <canvas
        key={illustrated ? 'pets' : 'gl'}
        ref={wall}
        className="living-scene"
        data-pet={illustrated}
        aria-hidden="true"
      />
      <WeatherAtmosphere />
      {preview && (
        <dialog
          className="scene-preview"
          ref={previewDialog}
          aria-label="壁纸预览"
          onClick={() => previewDialog.current.close()}
          onClose={() => {
            setPreview(false)
            if (!locked) panel.current?.showPopover()
          }}
        >
          <button type="button" className="subtle" autoFocus>
            <X size={16} />
            退出预览
          </button>
        </dialog>
      )}
      <canvas ref={glass} className="optical-edges" aria-hidden="true" />
      {outgoing && (
        <div
          key={outgoing}
          className="outgoing-scene"
          data-scene={outgoing}
          style={wallpaperStyle(outgoing)}
          aria-hidden="true"
          onAnimationEnd={() => setOutgoing(null)}
        />
      )}
      <section
        ref={panel}
        popover="auto"
        id={panelId}
        className="appearance-panel"
        aria-label={soundPage ? '音效设置' : '外观设置'}
        onBeforeToggle={(event) => {
          if (event.newState === 'open') setSoundPage(false)
        }}
      >
        <header className="line">
          <h2>{soundPage ? '音效' : '外观'}</h2>
          {!soundPage && (
            <span className="scene-description" key={scene}>
              {scenes[scene].movement}
            </span>
          )}
          <button type="button" className="sound-page-button" onClick={() => setSoundPage(!soundPage)}>
            {soundPage ? <Blend size={16} /> : <Volume2 size={16} />}
            {soundPage ? '返回外观' : '音效'}
          </button>
          <button
            type="button"
            className="icon"
            aria-label={soundPage ? '关闭音效设置' : '关闭外观设置'}
            popoverTarget={panelId}
            popoverTargetAction="hide"
          >
            <X size={18} />
          </button>
        </header>
        {soundPage && <SoundSettings />}
        <div hidden={soundPage}>
          <div className="scene-options" role="group" aria-label="外观主题">
            {Object.entries(scenes).map(([id, { name, movement }]) => (
              <React.Fragment key={id}>
                {id === 'aurora' && <div className="scene-set-label">电影风景</div>}
                {id === 'zodiac_rat' && <div className="scene-set-label">十二生肖 · 玉雕与琥珀</div>}
                {id === 'lamb' && <div className="scene-set-label">插画伙伴</div>}
                <button
                  type="button"
                  title={movement}
                  aria-pressed={id === scene}
                  onClick={() => update('scene', id)}
                >
                  <span style={{ '--preview': 'url(' + (scenes[id].sample || poster(id)) + ')' }}>
                    {id === scene && <Check size={16} />}
                  </span>
                  {name}
                </button>
              </React.Fragment>
            ))}
          </div>
          <div className="appearance-row">
            <strong>动态背景</strong>
            <div role="group" aria-label="动态背景" className="appearance-choices">
              {Object.entries(speeds).map(([id, [name, Icon]]) => (
                <button key={id} aria-pressed={id === motion} onClick={() => update('motion', id)}>
                  {id === motion && <LiquidSelection group="background-speed" />}
                  <Icon size={13} />
                  {name}
                </button>
              ))}
            </div>
          </div>
          <p className="motion-note">系统已开启减少动态效果，背景已静止。</p>
          <div className="appearance-row">
            <strong>时钟</strong>
            <div role="group" aria-label="时钟样式" className="appearance-choices">
              {Object.entries(faces).map(([id, name]) => (
                <button key={id} aria-pressed={id === face} onClick={() => update('face', id)}>
                  {id === face && <LiquidSelection group="clock-face" />}
                  {name}
                </button>
              ))}
            </div>
          </div>
          <div className="material-ranges">
            <AppearanceRange field="transparency" value={transparency} onChange={update} />
            <AppearanceRange field="blur" value={blur} onChange={update} />
          </div>
          <p className="transparency-note">系统显示设置已暂停背景和玻璃效果，仍可切换主题与时钟。</p>
        </div>
        <footer className="line">
          <button
            type="button"
            className="subtle"
            onClick={() => (soundPage ? updateSounds(defaultSounds) : save(defaults))}
          >
            <RotateCcw size={14} />
            恢复默认
          </button>
          {!soundPage && (
            <button
              type="button"
              className="subtle pet-preview-action"
              onClick={() => {
                panel.current.hidePopover()
                setPreview(true)
              }}
            >
              预览壁纸
            </button>
          )}
          <button type="button" className="primary" popoverTarget={panelId} popoverTargetAction="hide">
            完成
          </button>
        </footer>
      </section>
    </>
  )
}
