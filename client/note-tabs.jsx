import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Columns2, Pin, PinOff, Plus, Search, Undo2, X } from 'lucide-react'
import { titleOf } from '../shared/note-catalog.mjs'
import { Tool } from './notes-library'
import { readNoteSetting, storeNoteSetting } from './note-workbench.mjs'

const initial = { ids: [], pins: [], recent: [], closed: [], other: null }
export function useNoteTabs({ active, catalog, index, fresh, open, action }) {
  const key = catalog ? 'tabs.' + catalog.epoch : null
  const [local, set] = useState(null)
  const value = useMemo(
    () => (!key ? initial : local?.key === key ? local : { ...initial, ...readNoteSetting(key, {}), key }),
    [key, local],
  )
  const { ids, pins, closed, recent, other } = value
  const valid = (id) => {
    const p = index?.byId.get(id)
    return p && !p.deletedAt && !p.asset
  }
  const current = active && (valid(active) || active === fresh?.id) ? active : null
  const commit = (patch) => {
    const next = { ...value, ...patch }
    storeNoteSetting(key, next)
    set(next)
  }
  useEffect(() => {
    if (!key) return
    const next = ids.filter((id) => valid(id) || id === current)
    if (current && !next.includes(current)) next.push(current)
    commit({
      ids: next,
      pins: pins.filter(valid),
      recent: current
        ? [current, ...recent.filter((id) => id !== current && valid(id))].slice(0, 100)
        : recent.filter(valid),
      closed: closed.filter(valid),
      other: other === current || !valid(other) ? null : other,
    })
  }, [key, current])
  const [wide, resize] = useState(() => window.innerWidth >= 1020)
  useEffect(() => {
    const fn = () => resize(window.innerWidth >= 1020)
    window.addEventListener('resize', fn)
    return () => window.removeEventListener('resize', fn)
  }, [])
  const list = ids.filter((id) => valid(id) || id === current)
  const split = wide && other !== current && valid(other) ? other : null
  const close = async (id) => {
    const next = list.filter((x) => x !== id)
    if (id === current) {
      if (!next.length) return
      if (!(await open(next[Math.min(list.indexOf(id), next.length - 1)]))) return
    }
    commit({
      ids: next,
      pins: pins.filter((x) => x !== id),
      other: other === id ? null : other,
      closed: [id, ...closed.filter((x) => x !== id)].slice(0, 20),
    })
  }
  const reopen = () => {
    const last = closed.find((x) => valid(x) && !list.includes(x))
    if (last) {
      commit({ closed: closed.filter((x) => x !== last) })
      open(last)
    }
  }
  const side = (id) => commit({ other: id, ids: id && !list.includes(id) ? [...list, id] : list })
  const pin = (id) => commit({ pins: pins.includes(id) ? pins.filter((x) => x !== id) : [...pins, id] })
  const reorder = (from, to) => {
    if (!list.includes(from) || from === to) return
    const next = list.filter((x) => x !== from)
    next.splice(list.indexOf(to), 0, from)
    commit({ ids: next })
  }
  useEffect(() => {
    const keydown = (e) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector('dialog[open],.search-window,.app-library:popover-open')
      )
        return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        action('switch')
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault()
        reopen()
      }
      if (e.ctrlKey && e.key === 'Tab' && list.length) {
        e.preventDefault()
        open(list[(list.indexOf(active) + (e.shiftKey ? -1 : 1) + list.length) % list.length])
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })
  return {
    list,
    pins,
    current,
    split,
    wide,
    side,
    close,
    pin,
    reorder,
    reopen,
    recent,
    canReopen: closed.some((x) => !list.includes(x) && valid(x)),
  }
}
export function TabBar({ tabs, index, open, action, children }) {
  const { list, pins, current, split, wide, side, close, pin, reorder, reopen, canReopen } = tabs
  const strip = useRef(null)
  useLayoutEffect(() => {
    const el = strip.current.querySelector('[aria-current]')
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current, list.length])
  return (
    <div className="nt-tabs nt-row">
      <div className="nt-tab-list" role="group" aria-label="打开的笔记" ref={strip}>
        {list.map((id) => {
          const title = titleOf(index.byId.get(id)?.path || '未命名笔记')
          const pinned = pins.includes(id)
          return (
            <div
              key={id}
              className="nt-tab nt-row"
              data-current={current === id}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('application/x-soul-tab', id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                reorder(e.dataTransfer.getData('application/x-soul-tab'), id)
              }}
            >
              <button
                className="nt-clip"
                aria-current={current === id ? 'page' : undefined}
                title={title}
                onClick={() => open(id)}
                onKeyDown={(e) => {
                  if (e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                    e.preventDefault()
                    const to = list[list.indexOf(id) + (e.key === 'ArrowLeft' ? -1 : 1)]
                    if (to) reorder(id, to)
                  }
                }}
              >
                {title}
              </button>
              <Tool
                size={12}
                label={(pinned ? '取消固定 ' : '固定标签 ') + title}
                icon={pinned ? PinOff : Pin}
                active={pinned}
                onClick={() => pin(id)}
              />
              {!pinned && list.length > 1 && (
                <Tool size={13} label={'关闭标签 ' + title} icon={X} onClick={() => close(id)} />
              )}
            </div>
          )
        })}
      </div>
      <Tool icon={Plus} label="新建空白标签" onClick={() => action('quick')} />
      {canReopen && <Tool icon={Undo2} label="重新打开关闭的笔记" onClick={reopen} />}
      <Tool icon={Search} label="快速打开 ⌘O" onClick={() => action('switch')} />
      {wide && current && (
        <Tool
          icon={Columns2}
          active={!!split}
          label={split ? '关闭并排' : '并排打开笔记'}
          onClick={() => (split ? side(null) : action('switch', { split: true }))}
        />
      )}
      {children}
    </div>
  )
}
