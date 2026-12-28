import React from 'react'
import { slideFrom, reduceMotion } from './transitions'

// A tab switch removes the old highlight before React runs layout effects.
// Keep just its rectangle for that commit, never a reference to detached DOM.
const origins = new Map()

export function LiquidSelection({ group }) {
  const ref = React.useRef(null)
  React.useLayoutEffect(() => {
    const node = ref.current
    slideFrom(node, origins.get(group))
    origins.delete(group)
    return () => {
      if (reduceMotion()) return
      const origin = node.getBoundingClientRect()
      origins.set(group, origin)
      queueMicrotask(() => {
        if (origins.get(group) === origin) origins.delete(group)
      })
    }
  }, [group])
  return <i ref={ref} className="liquid-selection" aria-hidden="true" />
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
