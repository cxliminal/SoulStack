import React from 'react'
import { motion, useReducedMotion } from 'motion/react'

export const spring = { type: 'spring', stiffness: 440, damping: 31, mass: 0.84 }

export function LiquidSelection({ group }) {
  const still = useReducedMotion()
  return (
    <motion.i
      className="liquid-selection"
      aria-hidden="true"
      layoutId={group}
      initial={false}
      transition={still ? { duration: 0 } : spring}
    />
  )
}

// A shared selection can move between tabs of different widths. Keep the
// original button handlers and semantics (including form submit behaviour).
export function LiquidTabs({ children, className = '', role = 'group', ...rest }) {
  const id = React.useId()
  const isTabList = role === 'tablist'
  function navigate(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
    const items = Array.from(event.currentTarget.querySelectorAll(':scope > button:not(:disabled)'))
    const index = items.indexOf(event.target)
    if (index === -1) return
    const next = { Home: 0, End: items.length - 1, ArrowRight: index + 1, ArrowLeft: index - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const item = items[(next + items.length) % items.length]
    item.focus()
    item.click()
  }
  return (
    <div {...rest} role={role} className={className + ' sliding-tabs'} onKeyDown={navigate}>
      {React.Children.map(children, (child) => {
        if (!React.isValidElement(child) || child.type !== 'button') return child
        const selected =
          child.props['aria-selected'] ??
          child.props['aria-pressed'] ??
          /(^| )(active|chosen)( |$)/.test(child.props.className || '')
        const state = isTabList
          ? { role: 'tab', 'aria-selected': selected, tabIndex: selected ? 0 : -1 }
          : { 'aria-pressed': selected }
        return React.cloneElement(
          child,
          state,
          <>
            {selected && <LiquidSelection group={id} />}
            {child.props.children}
          </>,
        )
      })}
    </div>
  )
}
