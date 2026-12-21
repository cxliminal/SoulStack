import React, { useLayoutEffect, useRef, useState } from 'react'
import { animate, motion, useMotionValue, useReducedMotion } from 'motion/react'
import { LayoutGrid } from 'lucide-react'
import { defaultDock } from '../shared/dock.mjs'
import { spring } from './liquid'

// A drag previews each destination without mounting its page. Normal taps,
// keyboard activation and modified clicks keep their native link behavior.
export function Dock({ buttons, current, drawer, badge, customize, compact }) {
  const pages = buttons.map((b) => b.route)
  const layout = JSON.stringify([compact, ...buttons.map((b) => [b.route, b.label])])
  const [preview, setPreview] = useState(null)
  const track = useRef(null)
  const navBar = useRef(null)
  const preventClick = useRef(false)
  const selected =
    preview && (preview === 'launcher' || pages.includes(preview))
      ? preview
      : drawer || !pages.includes(current)
        ? 'launcher'
        : current
  const still = useReducedMotion()
  const x = useMotionValue(0)
  const width = useMotionValue(0)
  const height = useMotionValue(0)

  // Fit longer labels and extra buttons within the space between the
  // logo and tools. Keep all desktop destinations available as icons.
  useLayoutEffect(() => {
    const dock = navBar.current
    const bar = dock.closest('.workbar')
    const brand = bar.querySelector('.work-origin')
    const tools = bar.querySelector('.work-tools')
    const fit = () => {
      delete dock.dataset.fit
      if (compact || matchMedia('(max-width:860px),(max-height:520px) and (max-width:1000px)').matches) return
      const style = getComputedStyle(bar)
      const side = Math.max(brand.offsetWidth, tools.offsetWidth)
      const available =
        bar.clientWidth - 2 * (side + parseFloat(style.paddingInlineStart) + parseFloat(style.columnGap))
      if (dock.offsetWidth > available) dock.dataset.fit = 'tight'
      if (dock.offsetWidth > available) dock.dataset.fit = 'icons'
    }
    fit()
    const observer = new ResizeObserver(fit)
    for (const el of [bar, brand, tools]) observer.observe(el)
    window.addEventListener('resize', fit)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', fit)
    }
  }, [layout])

  // One piece of glass tracks the pointer continuously, then settles over
  // the chosen icon. Measure unscaled layout boxes, including in compact mode.
  useLayoutEffect(() => {
    const dock = navBar.current
    const port = dock.querySelector('.port.active')
    const align = () => {
      x.jump(port.offsetLeft)
      width.jump(port.offsetWidth)
      height.jump(port.offsetHeight)
    }
    if (preview && !still) return
    if (still || !width.get()) align()
    else {
      animate(x, port.offsetLeft, spring)
      animate(width, port.offsetWidth, spring)
      height.jump(port.offsetHeight)
    }
    let size = [dock.offsetWidth, port.offsetLeft, port.offsetWidth, port.offsetHeight].join('/')
    const observer = new ResizeObserver(() => {
      const next = [dock.offsetWidth, port.offsetLeft, port.offsetWidth, port.offsetHeight].join('/')
      if (size !== next) align()
      size = next
    })
    observer.observe(dock)
    observer.observe(port)
    return () => observer.disconnect()
  }, [selected, preview, still, x, width, height, layout])

  function start(event) {
    preventClick.current = false
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return
    track.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }

  function target(event, gesture) {
    const { clientX: x, clientY: y } = event
    const { top, bottom, left, right } = gesture.box
    if (x < left - 14 || x > right + 14 || y < top - 22 || y > bottom + 22) return null
    return gesture.items.find((item) => item.right >= x)?.button ?? gesture.items.at(-1).button
  }

  function move(event) {
    const gesture = track.current
    if (gesture?.id !== event.pointerId) return
    if (!gesture.box) {
      const dx = Math.abs(event.clientX - gesture.x)
      const dy = Math.abs(event.clientY - gesture.y)
      if (dx < 8 || dx < dy) return
      const dock = event.currentTarget
      dock.setPointerCapture(event.pointerId)
      gesture.box = dock.getBoundingClientRect()
      gesture.items = Array.from(dock.querySelectorAll('.port'), (button) => ({
        button,
        right: button.getBoundingClientRect().right,
      }))
      preventClick.current = true
    }
    const next = target(event, gesture)
    if (next && !still) {
      const span = next.offsetWidth
      const left = event.clientX - gesture.box.left - span / 2 - 1
      width.jump(span)
      x.jump(Math.max(4, Math.min(left, gesture.box.width - span - 6)))
    }
    setPreview(next?.dataset.port ?? null)
  }

  function end(event) {
    const gesture = track.current
    if (gesture?.id !== event.pointerId) return
    track.current = null
    if (gesture.box && event.type === 'pointerup') {
      const chosen = target(event, gesture)
      if (chosen) {
        chosen.focus({ preventScroll: true })
        if (chosen.popoverTargetElement) {
          // The original drag ends outside the popover. Finish its native
          // light-dismiss before opening the menu, particularly in Chromium.
          requestAnimationFrame(() => {
            if (chosen.isConnected && !chosen.closest('[inert]')) chosen.click()
            setPreview(null)
          })
          return
        }
        chosen.click()
      }
    }
    setPreview(null)
  }

  function keys(event) {
    const items = Array.from(event.currentTarget.querySelectorAll('.port'))
    const index = items.indexOf(event.target)
    if (index < 0) return
    const to = {
      ArrowRight: (index + 1) % items.length,
      ArrowLeft: (index + items.length - 1) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key]
    if (to === undefined || event.metaKey || event.altKey || event.ctrlKey) return
    event.preventDefault()
    items[to].focus({ preventScroll: true })
  }

  const portProps = (key) => ({
    'data-port': key,
    className:
      'port ' +
      (key === 'launcher' || defaultDock.includes(key) ? key : 'extra-port') +
      (selected === key ? ' active' : ''),
    whileTap: { scale: 0.92 },
    transition: spring,
  })

  return (
    <nav
      ref={navBar}
      aria-label="主导航"
      className="dock lens"
      data-lens=""
      data-sliding={preview ? '' : undefined}
      onContextMenu={(event) => {
        event.preventDefault()
        track.current = null
        setPreview(null)
        customize()
      }}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onPointerLeave={(event) => {
        if (!track.current?.box) end(event)
      }}
      onLostPointerCapture={(event) => {
        if (event.target === event.currentTarget) end(event)
      }}
      onKeyDown={keys}
      onClickCapture={(event) => {
        // Suppress only the extra pointer-generated click after a drag.
        if (preventClick.current && event.detail > 0) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      <motion.i className="liquid-selection" aria-hidden="true" style={{ x, width, height }} />
      {buttons.map(({ route: key, label, Icon, name }) => {
        return (
          <motion.a
            {...portProps(key)}
            key={key}
            href={'#' + key}
            draggable={false}
            title={name === label ? label : label + ' · ' + name}
            aria-label={label}
            aria-current={key === current ? 'page' : undefined}
          >
            <Icon size={19} strokeWidth={selected === key ? 2.2 : 1.85} />
            <span className="port-label">{label}</span>
            {badge(key)}
          </motion.a>
        )
      })}
      <motion.button
        {...portProps('launcher')}
        title="打开菜单"
        aria-label="更多功能"
        aria-expanded={drawer}
        popoverTarget="workspace-library"
        aria-controls="workspace-library"
      >
        <LayoutGrid size={18} />
        <span className="port-label">更多</span>
      </motion.button>
    </nav>
  )
}
