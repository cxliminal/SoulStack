import React, { useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { faces, scenes } from './scenes/catalog'
import { LiquidSelection } from './liquid'
import { SoundSettings } from './sound-settings'
import './appearance-options.css'

const families = [
  { id: 'classic', label: '经典' },
  { id: 'cinema', label: '电影', title: '电影风景' },
  { id: 'zodiac', label: '生肖', title: '十二生肖 · 玉雕与琥珀' },
  { id: 'pets', label: '伙伴', title: '插画伙伴' },
]
const filters = [{ id: 'all', label: '全部' }, ...families]
const entries = Object.entries(scenes).map(([id, scene]) => ({
  id,
  ...scene,
  family: scene.pet ? 'pets' : scene.shader === 'zodiac3d' ? 'zodiac' : scene.params ? 'cinema' : 'classic',
}))

function usePreviewImages(grid, filter) {
  useEffect(() => {
    const tiles = grid.current.querySelectorAll('[data-sample]')
    const reveal = (tile) => tile.style.setProperty('--preview', 'url("' + tile.dataset.sample + '")')
    if (typeof IntersectionObserver === 'undefined') {
      tiles.forEach(reveal)
      return
    }
    // Include the next row on either side of the scroll port. A fast scroll
    // shows each scene's own tint until its small local image arrives.
    const observer = new IntersectionObserver(
      (records) => {
        for (const { target, isIntersecting } of records) {
          if (!isIntersecting) continue
          observer.unobserve(target)
          reveal(target)
        }
      },
      { root: grid.current.closest('.appearance-panel'), rootMargin: '115px 0px' },
    )
    tiles.forEach((tile) => observer.observe(tile))
    return () => observer.disconnect()
  }, [grid, filter])
}

function moveFocus(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (!['Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
  const buttons = [...event.currentTarget.querySelectorAll('button')]
  const current = event.target
  const index = buttons.indexOf(current)
  if (index < 0) return
  event.preventDefault()
  if (event.key === 'Home') return buttons[0].focus()
  if (event.key === 'End') return buttons.at(-1).focus()
  if (event.key === 'ArrowLeft') return buttons[index - 1]?.focus()
  if (event.key === 'ArrowRight') return buttons[index + 1]?.focus()
  // Group headings and short final rows make a fixed column count unreliable.
  const candidates = event.key === 'ArrowUp' ? buttons.slice(0, index).reverse() : buttons.slice(index + 1)
  const row = candidates.find((button) => button.offsetTop !== current.offsetTop)
  if (!row) return
  const distance = (button) => Math.abs(button.offsetLeft - current.offsetLeft)
  candidates
    .filter((button) => button.offsetTop === row.offsetTop)
    .reduce((nearest, button) => (distance(button) < distance(nearest) ? button : nearest))
    .focus()
}

function ThemeGallery({ scene, update }) {
  const grid = useRef(null)
  const [filter, select] = useState('all')
  const [cursor, focus] = useState(scene)
  const visible = filter === 'all' ? entries : entries.filter((item) => item.family === filter)
  const entry = visible.some((item) => item.id === cursor) ? cursor : visible[0].id
  usePreviewImages(grid, filter)
  return (
    <>
      <div className="appearance-choices scene-filters" role="group" aria-label="主题分类">
        {filters.map(({ id, label }) => (
          <button
            type="button"
            key={id}
            aria-pressed={id === filter}
            onClick={() => {
              select(id)
              focus(scene)
            }}
          >
            {id === filter && <LiquidSelection group="scene-filter" />}
            {label}
          </button>
        ))}
      </div>
      <div
        ref={grid}
        className="scene-options"
        data-family={filter}
        role="group"
        aria-label="外观主题"
        onKeyDown={moveFocus}
      >
        {visible.map(({ id, name, movement, sample, family, color }, index) => {
          const heading =
            filter === 'all' && family !== visible[index - 1]?.family
              ? families.find((item) => item.id === family)?.title
              : null
          return (
            <React.Fragment key={id}>
              {heading && <div className="scene-set-label">{heading}</div>}
              <button
                type="button"
                title={movement}
                tabIndex={entry === id ? 0 : -1}
                aria-pressed={id === scene}
                onFocus={() => focus(id)}
                onClick={() => update('scene', id)}
              >
                <span data-sample={sample} style={{ backgroundColor: color }} aria-hidden="true">
                  {id === scene && <Check size={16} />}
                </span>
                {name}
              </button>
            </React.Fragment>
          )
        })}
      </div>
    </>
  )
}

function AppearanceRange({ field, value, onChange, ranges }) {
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

export function SceneDescription({ scene }) {
  return (
    <span className="scene-description" title={scenes[scene].movement} aria-live="polite">
      当前 · {scenes[scene].name}
    </span>
  )
}

export function AppearanceOptions({ soundPage, settings, speeds, ranges, update }) {
  const { scene, motion, face, transparency, blur } = settings
  return (
    <>
      {soundPage && <SoundSettings />}
      <div hidden={soundPage}>
        <ThemeGallery scene={scene} update={update} />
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
          <AppearanceRange ranges={ranges} field="transparency" value={transparency} onChange={update} />
          <AppearanceRange ranges={ranges} field="blur" value={blur} onChange={update} />
        </div>
        <p className="transparency-note">系统显示设置已暂停背景和玻璃效果，仍可切换主题与时钟。</p>
      </div>
    </>
  )
}
