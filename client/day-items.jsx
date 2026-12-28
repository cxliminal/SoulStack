import React from 'react'
import { TaskRow } from './task-row'
import { reduceMotion } from './transitions'

function DepartingTask({ entry, finished }) {
  const ref = React.useRef(null)
  React.useLayoutEffect(() => {
    const node = ref.current
    const exit = node.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(18px) scale(.975)' }], {
      delay: 130,
      duration: 150,
      fill: 'forwards',
    })
    exit.onfinish = exit.oncancel = () => finished(entry)
    return () => {
      exit.onfinish = exit.oncancel = null
      exit.cancel()
    }
  }, [entry, finished])
  return (
    <div ref={ref} className="day-entry" data-exiting="" style={{ top: entry.top }} aria-hidden="true">
      <TaskRow r={entry.record} daily leaving />
    </div>
  )
}

// Only changes in membership or order need layout snapshots. Read positions
// together before the commit and animate transforms only on rows that moved.
export class DayItems extends React.Component {
  frame = React.createRef()
  state = { leaving: [] }
  finished = (entry) =>
    this.setState(({ leaving }) => ({ leaving: leaving.filter((item) => item !== entry) }))

  getSnapshotBeforeUpdate({ items: previous }) {
    const { items } = this.props
    if (items === previous || reduceMotion()) return null
    if (previous.length === items.length && items.every((item, i) => item.id === previous[i].id)) return null
    const frame = this.frame.current
    const viewport = frame.parentElement
    const start = viewport.scrollTop
    const end = start + viewport.clientHeight
    const positions = new Map()
    for (let i = 0; i < previous.length; i++) {
      const row = frame.children[i]
      const top = row.offsetTop
      if (top >= end) break
      if (top + row.offsetHeight > start) positions.set(previous[i].id, top)
    }
    return positions
  }

  componentDidUpdate({ items: previous }, _, before) {
    if (!before) return
    const { children } = this.frame.current
    const rows = []
    for (const [i, item] of this.props.items.entries()) {
      if (!before.has(item.id)) continue
      const node = children[i]
      const delta = before.get(item.id) - node.offsetTop
      before.delete(item.id)
      if (delta) rows.push({ node, delta })
    }
    for (const { node, delta } of rows) {
      node.animate([{ transform: 'translateY(' + delta + 'px)' }, { transform: 'none' }], {
        delay: before.size ? 120 : 0,
        duration: 320,
        easing: 'cubic-bezier(.2,.9,.25,1.05)',
        fill: 'backwards',
      })
    }
    if (!before.size && !this.state.leaving.length) return
    const removed = previous
      .filter((r) => before.has(r.id))
      .map((record) => ({ record, top: before.get(record.id) }))
    // A fast Undo must retire the old copy immediately.
    const live = new Set(this.props.items.map((record) => record.id))
    this.setState(({ leaving }) => ({
      leaving: [
        ...leaving.filter(({ record }) => !live.has(record.id) && !before.has(record.id)),
        ...removed,
      ],
    }))
  }

  render() {
    const { items, children } = this.props
    return (
      <div ref={this.frame} className="day-items" style={{ '--entries': Math.max(1, items.length) }}>
        {items.map((r) => (
          <div key={r.id} className="day-entry">
            <TaskRow r={r} daily />
          </div>
        ))}
        {this.state.leaving.map((entry) => (
          <DepartingTask key={'leaving-' + entry.record.id} entry={entry} finished={this.finished} />
        ))}
        {children}
      </div>
    )
  }
}
