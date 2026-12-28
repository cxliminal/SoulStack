import React, { useMemo, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  ChevronRight,
  FilePlus2,
  Link2,
  List,
  ListPlus,
  X,
} from 'lucide-react'
import { api } from './common'
import { lazyRoute } from './lazy-route.mjs'
import { Backlinks, QuoteDialog, Retarget } from './note-quotes'
import { propertiesOf } from '../shared/note-document.mjs'
import { resolveLink, titleOf } from '../shared/note-catalog.mjs'
import { Tool } from './notes-library'
import { assetURL } from './note-writing-data.mjs'

const NoteAgent = lazyRoute(() => import('./note-assist'), 'NoteAgent')

export function linkedPages(index, targetId) {
  const links = []
  for (const p of index.byId.values()) {
    if (p.id === targetId || p.asset) continue
    const points = []
    for (const link of p.links) {
      if (resolveLink(index, p.path, link.target, link.syntax)?.id === targetId) {
        if (points.at(-1)?.line !== link.line) points.push({ line: link.line, target: link.target })
      }
    }
    if (points.length) links.push({ id: p.id, path: p.path, line: points[0].line, points })
  }
  return links
}

function Connections({ note, incoming, outgoing, open }) {
  const entries = new Map()
  for (const row of incoming) entries.set(row.id, { ...row, incoming: true })
  for (const { entry } of outgoing)
    if (entry && !entry.asset && entry.id !== note.id)
      entries.set(entry.id, { ...entries.get(entry.id), id: entry.id, path: entry.path, outgoing: true })
  const nodes = [...entries.values()].slice(0, 12)
  if (!nodes.length) return null
  return (
    <svg className="nt-graph" viewBox="0 0 238 163" role="group" aria-label="当前笔记关系图">
      {nodes.map((entry, i) => {
        const angle = (i * 2 * Math.PI) / nodes.length + (nodes.length % 2 === 0 ? 0.1 : -0.45)
        const x = 119 + Math.cos(angle) * 83,
          y = 76 + Math.sin(angle) * 55
        const label = titleOf(entry.path)
        return (
          <g
            key={entry.id}
            role="button"
            aria-label={'打开 ' + entry.path}
            tabIndex={0}
            onClick={() => open(entry.id, entry.line)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') open(entry.id, entry.line)
            }}
          >
            <title>{entry.path}</title>
            <line
              x1={119}
              y1={76}
              x2={x}
              y2={y}
              stroke="var(--accent-line-strong)"
              strokeWidth={1}
              strokeDasharray={entry.incoming && !entry.outgoing ? '3 3' : undefined}
            />
            <circle cx={x} cy={y} r={6} fill={entry.outgoing ? 'var(--accent)' : 'var(--green)'} />
            <text x={x} y={y + 18} textAnchor="middle">
              {[...label].length > 5 ? [...label].slice(0, 4).join('') + '…' : label}
            </text>
          </g>
        )
      })}
      <circle cx={119} cy={76} r={13} fill="var(--soft)" stroke="var(--accent)" />
      <circle cx={119} cy={76} r={7} fill="var(--accent)" />
    </svg>
  )
}

function Mentions({ note, open }) {
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  async function lookup() {
    if (busy) return
    const offset = result?.nextOffset ?? 0
    setBusy(true)
    fail('')
    try {
      const page = await api('notes/' + note.id + '/mentions?offset=' + offset)
      const rows = offset ? [...result.items, ...page.items] : page.items
      setResult({ ...page, items: [...new Map(rows.map((r) => [r.id, r])).values()] })
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <h4>未链接的提及{result ? ' · ' + result.items.length : ''}</h4>
      {result?.items.map((p) => (
        <button className="nt-rail-link nt-mention" key={p.id} onClick={() => open(p.id, p.line)}>
          <span className="nt-clip">
            {p.path} · 第 {p.line} 行
          </span>
          <small>{p.snippet}</small>
        </button>
      ))}
      {result && !result.items.length && result.nextOffset === null && (
        <p>暂时没找到提及这篇笔记的其他正文。</p>
      )}
      {!result && <p>按篇名和别名查找其他笔记中的文字。</p>}
      {error && <p role="alert">{error}</p>}
      <button className="nt-link" type="button" onClick={lookup} disabled={busy}>
        {busy
          ? '查找中…'
          : !result
            ? '查找未链接的提及'
            : result.nextOffset !== null
              ? '继续查找'
              : '重新查找'}
      </button>
    </>
  )
}

function Links({ index, note, parsed, open, onOpen, revision, session, getCursor, text }) {
  const [source, select] = useState(null)
  const [broken, repair] = useState(null)
  const incoming = useMemo(() => linkedPages(index, note.id), [index, note.id])
  const outgoing = useMemo(() => {
    const seen = new Set(),
      result = []
    for (const link of parsed.links) {
      if (!link.target) continue
      const entry = resolveLink(index, note.path, link.target, link.syntax)
      const key = (entry?.id || link.target) + '#' + link.anchor
      if (seen.has(key)) continue
      seen.add(key)
      result.push({ entry, link, key })
    }
    return result
  }, [parsed, index, note.path])
  return (
    <div className="nt-inspect-section">
      {!note.deletedAt && !note.pending && (
        <button
          className="nt-secondary"
          onClick={() => {
            const cursor = getCursor?.()
            select({
              id: note.id,
              line: Number.isInteger(cursor)
                ? text.replace(/\r\n?/g, '\n').slice(0, cursor).split('\n').length
                : parsed.headings[0]?.line || 1,
            })
          }}
        >
          复制段落链接或快照
        </button>
      )}
      <h4>
        <ArrowDownLeft size={14} />
        反向链接 · {incoming.length}
      </h4>
      <Backlinks {...{ incoming, open, note, index, select }} />
      {!incoming.length && <p>其他笔记引用本篇后，会出现在这里。</p>}
      <h4>
        <ArrowUpRight size={14} />
        本篇引用 · {outgoing.length}
      </h4>
      {outgoing.map(({ entry, link, key }) =>
        entry?.asset ? (
          <a className="nt-rail-link" key={key} download href={assetURL(entry, true)}>
            {entry.path}
          </a>
        ) : (
          <div key={key}>
            <button className="nt-rail-link" onClick={() => onOpen(link)}>
              <span className="nt-clip">
                {link.target}
                {link.anchor && '#' + link.anchor}
              </span>
              {entry ? <ChevronRight size={14} /> : <FilePlus2 size={14} />}
            </button>
            {!entry && !note.deletedAt && (
              <button className="nq-repair" onClick={() => repair(link)}>
                未解析 · 重新指向…
              </button>
            )}
          </div>
        ),
      )}
      {!outgoing.length && (
        <p>
          输入 <code>[[笔记名]]</code> 连接两篇笔记，也可以引用 <code>[[笔记名#章节]]</code>。
        </p>
      )}
      <Mentions key={note.id + revision} note={note} open={open} />
      {(incoming.length > 0 || outgoing.some((o) => o.entry && !o.entry.asset && o.entry.id !== note.id)) && (
        <details>
          <summary>关系图</summary>
          <Connections note={note} incoming={incoming} outgoing={outgoing} open={open} />
        </details>
      )}
      {source && <QuoteDialog {...{ source, note, session, index }} close={() => select(null)} />}
      {broken && <Retarget {...{ index, session }} link={broken} close={() => repair(null)} />}
    </div>
  )
}

function Outline({ parsed, text, jump, onCheck, onTask, setTag, note, action }) {
  const properties = useMemo(
    () =>
      Object.entries(propertiesOf(text).fields).filter(
        ([name]) => !['tag', 'tags', 'aliases', 'alias'].includes(name),
      ),
    [text],
  )
  return (
    <div className="nt-inspect-section">
      {parsed.tags.length > 0 && (
        <div className="nt-tags">
          {parsed.tags.map((tag) => (
            <button key={tag} onClick={() => setTag(tag)}>
              #{tag}
            </button>
          ))}
        </div>
      )}
      {parsed.aliases.length > 0 && <p>别名 · {parsed.aliases.join('、')}</p>}
      {Object.keys(note.attributes || {}).length > 0 && (
        <details open>
          <summary>集合属性</summary>
          <dl>
            {Object.entries(note.attributes).map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {!note.deletedAt && (
            <button className="nt-link" onClick={() => action('properties')}>
              编辑集合属性
            </button>
          )}
        </details>
      )}
      {properties.length > 0 && (
        <details>
          <summary>属性 · {properties.length}</summary>
          <dl>
            {properties.map(([name, v]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      <h4>章节 · {parsed.headings.length}</h4>
      {parsed.headings.length === 0 && (
        <p>
          输入 <code>## 标题</code> 划分章节，点击大纲可跳到正文。
        </p>
      )}
      {parsed.headings.map((h) => (
        <button
          className="nt-rail-link"
          key={h.line}
          onClick={() => jump(h.line)}
          style={{ paddingLeft: 6 + Math.max(0, h.level - 1) * 11 }}
        >
          {h.title}
        </button>
      ))}
      {parsed.tasks.length > 0 && (
        <>
          <h4>
            清单 · {parsed.tasks.filter((t) => t.checked).length}/{parsed.tasks.length}
          </h4>
          {parsed.tasks.map((task) => (
            <div key={task.line} className="nt-row nt-rail-task">
              <input
                aria-label={'完成 ' + task.text}
                type="checkbox"
                checked={task.checked}
                onChange={() => onCheck(task)}
                disabled={!onCheck}
              />
              <button className="nt-rail-link nt-grow" onClick={() => jump(task.line)}>
                {task.text.replace(/\s*\[打开待办\]\(#task\/[^)]+\)/, '')}
              </button>
              {!task.checked && onTask && !/\]\(#task\//.test(task.text) && (
                <Tool icon={ListPlus} label={'转为待办 ' + task.text} onClick={() => onTask(task)} />
              )}
            </div>
          ))}
        </>
      )}
    </div>
  )
}

export function Inspector(props) {
  const { tab, setTab } = props
  // Keep the conversation mounted across inspector tabs after first use.
  const [visited, setVisited] = useState(tab === 'agent')
  React.useEffect(() => {
    if (tab === 'agent') setVisited(true)
  }, [tab])
  return (
    <aside className="nt-inspector" aria-label="笔记信息">
      <div className="nt-row nt-tabs">
        {[
          ['outline', '大纲', List],
          ['links', '双链', Link2],
          ['agent', 'Agent', Bot],
        ].map(([key, label, Icon]) => (
          <button
            key={key}
            className={tab === key ? 'selected' : ''}
            onClick={() => setTab(key)}
            aria-pressed={tab === key}
          >
            <Icon size={14} />
            {label}
          </button>
        ))}
        <span className="nt-grow" />
        <Tool icon={X} label="收起信息栏" onClick={() => setTab('')} />
      </div>
      {tab === 'outline' && <Outline {...props} />}
      {tab === 'links' && <Links {...props} />}
      <div className="nt-agent-wrap" hidden={tab !== 'agent'}>
        {(visited || tab === 'agent') && (
          <React.Suspense fallback={<span role="status">正在加载笔记助手…</span>}>
            <NoteAgent key={props.note.id} {...props} />
          </React.Suspense>
        )}
      </div>
    </aside>
  )
}
