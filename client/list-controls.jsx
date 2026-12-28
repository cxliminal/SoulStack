import React, { useId } from 'react'
import { LiquidSelection } from './liquid'
import { Plus, Search, X } from 'lucide-react'
import { useStack, labels } from './common'

export function Heading({ title, kind, children }) {
  const { edit } = useStack()
  return (
    <div className="line page-heading">
      <h1>{title}</h1>
      {children}
      {kind && (
        <button className="primary" onClick={() => edit({ kind })}>
          <Plus size={17} />
          新建{labels[kind]}
        </button>
      )}
    </div>
  )
}
export function CollectionSearch({ label, placeholder, value, onChange, clearLabel }) {
  const input = React.useRef(null)
  function clear() {
    onChange('')
    input.current?.focus()
  }
  return (
    <div className="searchbox">
      <Search size={16} aria-hidden="true" />
      <input
        ref={input}
        aria-label={label}
        aria-description="多个关键词用空格分开，连续短语可加引号"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || !value) return
          event.preventDefault()
          event.stopPropagation()
          clear()
        }}
      />
      {value && (
        <button type="button" className="icon clear-query" aria-label={clearLabel} onClick={clear}>
          <X size={15} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export function Tabs({ id, options, onChange, current, icons, counts, descriptions }) {
  const group = useId()
  return (
    <div id={id} className="tabs segmented">
      {Object.entries(options).map(([value, label]) => {
        const Icon = icons?.[value]
        const hint = [counts && counts[value] + ' 项', descriptions?.[value]].filter(Boolean).join(' · ')
        return (
          <button
            aria-pressed={current === value}
            aria-description={hint || undefined}
            title={descriptions?.[value]}
            key={value}
            className={current === value ? 'chosen' : ''}
            onClick={(event) => {
              if (icons && matchMedia('(max-width:1000px)').matches)
                event.currentTarget.scrollIntoView({
                  block: 'nearest',
                  inline: 'nearest',
                  behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth',
                })
              onChange(value)
            }}
          >
            {current === value && <LiquidSelection group={group} />}
            {Icon && <Icon size={17} />}
            {label}
            {counts && <small aria-hidden="true">{counts[value]}</small>}
          </button>
        )
      })}
    </div>
  )
}

export function DetailHeading({ icon: Icon, title, count, children }) {
  return (
    <div className="line subhead">
      <h2>
        {Icon && <Icon size={20} />}
        {title}
        {typeof count === 'number' && <span className="count">{count}</span>}
      </h2>
      {children}
    </div>
  )
}
