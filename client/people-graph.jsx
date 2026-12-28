import React, { useRef, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Focus, UserRound } from 'lucide-react'
import { colorFor, useStack } from './common'
import { Modal } from './page-shell'
import './people-graph.css'

const ME = 'me'
const pageSize = 6

// Only explicit links between the filtered endpoints are shown. Multiple
// relationships to the same person share a line, but retain their own IDs.
function connections(people, relations) {
  const names = new Map()
  const nodes = new Map()
  for (const person of people) {
    names.set(person.title, (names.get(person.title) || 0) + 1)
    nodes.set(person.id, { ...person, links: new Map() })
  }
  const me = { id: ME, title: '我', name: '我', links: new Map() }
  function connect(a, b, link) {
    if (!a.links.has(b.id)) a.links.set(b.id, [])
    a.links.get(b.id).push(link)
  }
  for (const relation of relations) {
    const a = relation.fromId === null ? me : nodes.get(relation.fromId)
    const b = nodes.get(relation.toId)
    if (!a || !b || a === b) continue
    connect(a, b, relation)
    connect(b, a, relation)
  }
  for (const node of nodes.values()) {
    const duplicate = names.get(node.title) > 1 || node.title === '我'
    node.code = duplicate ? node.id.slice(0, 6) : ''
    node.name = duplicate ? node.title + ' · ' + node.code : node.title
    node.info = [node.organization, node.jobTitle].filter(Boolean).join(' · ')
  }
  if (me.links.size) nodes.set(ME, me)
  return nodes
}

// A balanced fan with horizontal tangents at both ends keeps lines away from
// names under the avatars. The label is on the midpoint of the cubic curve.
function point(index, count) {
  if (count === 1) return [73, 44]
  const right = index % 2
  const side = Math.floor((count + 1 - right) / 2)
  const row = Math.floor(index / 2)
  const y = side === 1 ? 44 : side === 2 ? [21, 68][row] : [12, 45, 78][row]
  const x = side === 1 || (side === 3 && row === 1) ? 12 : 20
  return [right ? 100 - x : x, y]
}

function GraphNode({ node, center = false, choose }) {
  const { open } = useStack()
  const self = node.id === ME
  const details = [node.name, node.info].filter(Boolean).join(' · ')
  const icon = (
    <span className="pg-avatar" aria-hidden="true">
      {self ? <UserRound size={25} /> : Array.from(node.title)[0]?.toUpperCase()}
    </span>
  )
  const body = (
    <>
      {icon}
      <span className="pg-bio">
        <strong>{node.title}</strong>
        {(node.code || node.info) && <span>{[node.code, node.info].filter(Boolean).join(' · ')}</span>}
      </span>
    </>
  )
  return (
    <div
      className={'pg-node ' + (center ? 'pg-center' : 'pg-neighbor')}
      data-id={node.id}
      style={{ '--pg-tint': self ? 'var(--purple)' : colorFor(node.id) }}
    >
      {self && center ? (
        <div className="pg-profile">{body}</div>
      ) : (
        <button
          type="button"
          className="pg-profile"
          title={self ? '以我为中心' : details}
          aria-label={self ? '以我为中心' : '查看档案 ' + details}
          onClick={() => (self ? choose(ME) : open(node.id))}
        >
          {body}
        </button>
      )}
      {!self && !center && (
        <button
          type="button"
          className="pg-focus"
          title={'以' + node.name + '为中心'}
          aria-label={'以' + node.name + '为中心'}
          onClick={() => choose(node.id)}
        >
          <Focus size={15} />
        </button>
      )}
    </div>
  )
}

function Edge({ links, center, node }) {
  const { open } = useStack()
  const [expanded, setExpanded] = useState(false)
  const title = links.map((link) => link.title).join('、')
  return (
    <>
      <button
        type="button"
        className="pg-edge"
        title={title}
        aria-label={center.name + '与' + node.name + '的关系：' + title}
        onClick={() => (links.length === 1 ? open(links[0].id) : setExpanded(true))}
      >
        <span>{links[0].title}</span>
        {links.length > 1 && <b>+{links.length - 1}</b>}
      </button>
      {expanded && (
        <Modal title="两人之间的关系" onClose={() => setExpanded(false)}>
          <div className="pg-choices">
            <p>
              {center.name} 与 {node.name}
            </p>
            {links.map((link) => (
              <button
                type="button"
                key={link.id}
                onClick={() => {
                  setExpanded(false)
                  open(link.id)
                }}
              >
                {link.title}
                <ArrowUpRight size={15} />
              </button>
            ))}
          </div>
        </Modal>
      )}
    </>
  )
}

export function PeopleGraph({ people, relations, preferredId, initialSelection, onSelect }) {
  const [selection, setSelection] = useState(initialSelection || {})
  const chooser = useRef(null)
  const nodes = connections(people, relations)
  if (!nodes.size) return <p className="empty">没有可显示的联系人。</p>
  const choices = [...nodes.values()].sort((a, b) =>
    a.id === ME ? -1 : b.id === ME ? 1 : b.links.size - a.links.size,
  )
  const selected = selection.preferredId === preferredId ? nodes.get(selection.id) : null
  const center = selected || nodes.get(preferredId) || choices[0]
  const edges = [...center.links.entries()]
  const pages = Math.ceil(edges.length / pageSize)
  const page = selected ? Math.min(selection.page, Math.max(0, pages - 1)) : 0
  const visible = edges.slice(page * pageSize, (page + 1) * pageSize)
  const choose = (id, page = 0) => {
    if (id !== center.id) chooser.current.focus({ preventScroll: true })
    const next = { id, preferredId, page }
    setSelection(next)
    onSelect?.(next)
  }
  const x = visible.length === 1 ? 27 : 50
  const y = visible.length > 4 ? 45 : 44
  return (
    <section className="people-graph" aria-label="关系图">
      <div className="pg-tools">
        <label>
          <Focus size={17} aria-hidden="true" />
          <span>中心人物</span>
          <select
            ref={chooser}
            aria-label="中心人物"
            value={center.id}
            onChange={(e) => choose(e.target.value)}
          >
            {choices.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.info ? ' · ' + item.info : ''}（{item.links.size}）
              </option>
            ))}
          </select>
        </label>
        <div className="pg-summary" aria-live="polite">
          <span>{edges.length} 位直接联系人</span>
          {pages > 1 && (
            <div className="pg-pages">
              <button
                type="button"
                aria-label="上一页联系人"
                disabled={!page}
                onClick={() => choose(center.id, page - 1)}
              >
                <ChevronLeft size={17} />
              </button>
              {page + 1} / {pages}
              <button
                type="button"
                aria-label="下一页联系人"
                disabled={page + 1 >= pages}
                onClick={() => choose(center.id, page + 1)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="pg-stage" data-count={visible.length} style={{ '--pg-x': x + '%', '--pg-y': y + '%' }}>
        <GraphNode node={center} center choose={choose} />
        {!visible.length && <p className="pg-empty">这位联系人还没有关联关系。</p>}
        {visible.map(([id, links], index) => {
          const [px, py] = point(index, visible.length)
          const node = nodes.get(id)
          const middle = (x + px) / 2
          return (
            <div
              key={center.id + '-' + id}
              className="pg-branch"
              style={{
                '--pg-x': px + '%',
                '--pg-y': py + '%',
                '--pg-label-x': middle + '%',
                '--pg-label-y': (y + py) / 2 + '%',
              }}
            >
              <svg className="pg-wire" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <path
                  d={`M ${x} ${y} C ${middle} ${y} ${middle} ${py} ${px} ${py}`}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              <Edge links={links} node={node} center={center} />
              <GraphNode node={node} choose={choose} />
            </div>
          )
        })}
      </div>
    </section>
  )
}
