import React, { useEffect, useMemo, useRef, useState } from 'react'
import { FilePlus, Pin, ArrowRight, FileWarning } from 'lucide-react'
import { titleOf, linkCandidates } from '../shared/note-catalog.mjs'
import { api } from './common'
import { propertiesOf } from '../shared/note-document.mjs'
import { transferLinks } from '../shared/note-links.mjs'
import { NoteDialog } from './notes-library'
import { templates } from './notes-dialogs'
import { findPages, recoverDrafts } from './note-workbench.mjs'

function Switcher({ catalog, dialog, tabs, pick, create }) {
  const [term, set] = useState(dialog.term || '')
  const [row, select] = useState(0)
  const list = useRef()
  const items = useMemo(
    () => findPages(catalog.pages, term, tabs.recent).filter((p) => !dialog.split || p.id !== tabs.current),
    [catalog.pages, term, tabs.recent],
  )
  useEffect(() => {
    list.current?.children[row]?.scrollIntoView({ block: 'nearest' })
  }, [row])
  return (
    <>
      <input
        type="search"
        data-initial
        aria-label="快速查找笔记"
        placeholder="标题、别名、路径或拼音首字母"
        value={term}
        onChange={(e) => {
          set(e.target.value)
          select(0)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            if (items[row]) pick(items[row].id)
            else if (!dialog.split) create(term.trim())
          }
          if (['ArrowUp', 'ArrowDown'].includes(e.key) && items.length) {
            e.preventDefault()
            select((row + items.length + (e.key === 'ArrowUp' ? -1 : 1)) % items.length)
          }
        }}
      />
      <div className="nt-picker" ref={list}>
        {items.map((p, i) => (
          <button
            key={p.id}
            title={p.path}
            className={'nt-row' + (i === row ? ' marked' : '')}
            onClick={() => pick(p.id)}
          >
            {p.pinned && <Pin size={14} />}
            <span className="nt-clip">{titleOf(p.path)}</span>
            <small className="nt-clip">{p.path}</small>
            <ArrowRight size={13} />
          </button>
        ))}
        {!items.length && <p>没有匹配的笔记。</p>}
      </div>
      {!dialog.split && (
        <button type="button" className="nt-secondary" onClick={() => create(term.trim())}>
          <FilePlus size={14} />
          新建{term.trim() ? '「' + term.trim() + '」' : '笔记'}
        </button>
      )}
    </>
  )
}
function Issues({ index, pick }) {
  const issues = useMemo(() => {
    const rows = []
    for (const p of index.byId.values())
      for (const link of p.links || []) {
        const matches = linkCandidates(index, p.path, link.target, link.syntax)
        if (matches.length !== 1)
          rows.push({ p, link, message: matches.length ? '多个同名目标' : '目标不存在' })
      }
    return rows
  }, [index])
  return (
    <div className="nt-picker">
      {!issues.length && <p>没有发现缺失或重名的文件链接。</p>}
      {issues.map(({ p, link, message }, i) => (
        <button key={i} onClick={() => pick(p.id, link.line)}>
          <FileWarning size={16} />
          {p.path} → {link.target}
          <small>{message}</small>
        </button>
      ))}
    </div>
  )
}
const titles = {
  switch: '快速打开',
  drafts: '恢复未保存的草稿',
  issues: '检查笔记链接',
  merge: '合并到另一篇',
  extract: '摘成新笔记',
  organize: '整理笔记',
  saveTemplate: '保存为个人模板',
  insertTemplate: '插入模板',
}
export const extraDialog = (kind) => Object.hasOwn(titles, kind)
export function WorkbenchDialog({
  catalog,
  dialog,
  tabs,
  index,
  note,
  close,
  action,
  open,
  submit,
  error,
  busy,
}) {
  const d = dialog,
    k = d.kind
  const [path, setPath] = useState(d.path || '')
  const [term, search] = useState('')
  const [tag, setTag] = useState('')
  const [archive, setArchive] = useState(d.archive)
  const [folder, setFolder] = useState(d.folder)
  const [candidate, setCandidate] = useState('')
  const [target, preview] = useState(null)
  const [choices, resolve] = useState({})
  const transfer = useMemo(() => {
    if (k !== 'merge' && k !== 'extract') return null
    const content = k === 'merge' ? d.selection.slice(propertiesOf(d.selection).end) : d.selection
    return transferLinks(content, note.path, target?.path || path || note.path, index, choices)
  }, [k, d, note, target, path, index, choices])
  const [allowed, confirm] = useState(false)
  const [failure, fail] = useState('')
  const custom = useMemo(
    () =>
      k === 'insertTemplate' ? catalog.pages.filter((p) => !p.deletedAt && p.path.startsWith('模板/')) : [],
    [catalog, k],
  )
  const pick = (id, line) => {
    close()
    if (d.split) tabs.side(id)
    else open(id, line)
  }
  const match = useMemo(
    () => (k === 'merge' ? findPages(catalog.pages, term, tabs.recent).filter((p) => p.id !== note.id) : []),
    [k, catalog, term, tabs.recent, note],
  )
  useEffect(() => {
    preview(null)
    confirm(false)
    fail('')
    if (!candidate) return
    const c = new AbortController()
    api('notes/' + candidate, null, { signal: c.signal })
      .then((v) => {
        if (!c.signal.aborted) preview(v)
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message)
      })
    return () => c.abort()
  }, [candidate])
  const risk = k === 'merge' ? target?.agentAllowed : target && !target.agentAllowed && note?.agentAllowed
  const drafts = k === 'drafts' ? recoverDrafts(catalog.epoch) : []
  const fields =
    k === 'merge'
      ? { target, allowed }
      : k === 'organize'
        ? { folder, archive, tag: tag.trim().replace(/^#/, '') }
        : k === 'insertTemplate'
          ? { target, allowed }
          : { path: path.trim() }
  const blocked =
    busy ||
    !!transfer?.unresolved.length ||
    (risk && !allowed) ||
    (['merge', 'insertTemplate'].includes(k) && !target) ||
    (['extract', 'saveTemplate'].includes(k) && !path.trim()) ||
    (k === 'organize' && folder === undefined && archive === undefined && !tag.trim())
  return (
    <NoteDialog title={d.split ? '选择并排笔记' : titles[k]} close={close}>
      {k === 'switch' ? (
        <Switcher {...{ catalog, dialog, tabs, pick }} create={(title) => action('quick', { title })} />
      ) : k === 'issues' ? (
        <Issues {...{ index, pick }} />
      ) : k === 'drafts' ? (
        <>
          <p>草稿保存在本机。恢复会新建私密副本，原笔记保持不变。</p>
          {!drafts.length && <p>没有未保存的草稿。</p>}
          {drafts.map((item) => (
            <details key={item.key}>
              <summary>
                {item.path} · {item.markdown.length} 字符
              </summary>
              <pre>{item.markdown}</pre>
              <button className="nt-secondary" disabled={busy} onClick={() => submit({ item })}>
                恢复为私密副本
              </button>
              <button
                className="nt-secondary nt-danger"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('删除这份本地草稿？')) submit({ item, discard: true })
                }}
              >
                删除草稿
              </button>
            </details>
          ))}
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!blocked) submit({ ...fields, choices })
          }}
        >
          {k === 'organize' && (
            <>
              <p>已选择 {d.ids.length} 篇。移动会同步更新可确定目标的双链。整理后可撤销。</p>
              <label>
                移动到
                <select
                  value={folder ?? '-'}
                  onChange={(e) => setFolder(e.target.value === '-' ? undefined : e.target.value)}
                >
                  <option value="-">保留当前位置</option>
                  <option value="">根目录</option>
                  {catalog.folders.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
              </label>
              <label>
                添加标签
                <input
                  value={tag}
                  maxLength={80}
                  placeholder="例如 研究/待读"
                  onChange={(e) => setTag(e.target.value)}
                />
              </label>
              <label>
                归档
                <select
                  value={String(archive)}
                  onChange={(e) =>
                    setArchive(e.target.value === 'undefined' ? undefined : e.target.value === 'true')
                  }
                >
                  <option value="undefined">保持原状</option>
                  <option value="true">移入归档</option>
                  <option value="false">取消归档</option>
                </select>
              </label>
            </>
          )}
          {['saveTemplate', 'extract'].includes(k) && (
            <>
              <label>
                {k === 'saveTemplate' ? '模板名称' : '名称或路径'}
                <input
                  data-initial
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  required
                  maxLength={640}
                />
              </label>
              <p>
                {k === 'extract'
                  ? '选段将保存为私密笔记，原位置会留下指向新笔记的链接。'
                  : '在「模板」目录下创建独立的私密副本。'}
              </p>
              <pre>{d.selection}</pre>
            </>
          )}
          {k === 'merge' && (
            <>
              <p>
                将《{titleOf(note.path)}
                》追加到目标末尾。原笔记保留历史和跳转链接。原笔记的属性与业务关联保留在原处。
              </p>
              <input
                type="search"
                data-initial
                value={term}
                placeholder="查找目标笔记"
                onChange={(e) => {
                  search(e.target.value)
                  setCandidate('')
                }}
              />
              <select aria-label="目标笔记" value={candidate} onChange={(e) => setCandidate(e.target.value)}>
                <option value="">选择目标</option>
                {match.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.path}
                  </option>
                ))}
              </select>
              {target && (
                <>
                  <p>合并后预览</p>
                  <pre>
                    {target.markdown}
                    <ins>{'\n\n## ' + titleOf(note.path) + '\n\n' + transfer.markdown}</ins>
                  </pre>
                </>
              )}
            </>
          )}
          {k === 'insertTemplate' && (
            <>
              <div className="nt-picker">
                {templates.slice(1).map(([name, markdown]) => (
                  <button type="button" key={name} disabled={busy} onClick={() => submit({ markdown })}>
                    {name}
                  </button>
                ))}
                {custom.map((p) => (
                  <button key={p.id} type="button" onClick={() => setCandidate(p.id)}>
                    {p.path}
                  </button>
                ))}
              </div>
              {target && <pre>{target.markdown}</pre>}
            </>
          )}
          {transfer?.unresolved.map(({ link, matches }) => (
            <label key={link.from}>
              选择「{link.target}」的目标（第 {link.line} 行）
              <select value="" onChange={(e) => resolve({ ...choices, [link.from]: e.target.value })}>
                <option value="">请选择</option>
                {matches.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.path}
                  </option>
                ))}
              </select>
            </label>
          ))}
          {Object.keys(choices).length > 0 && (
            <button type="button" className="nt-secondary" onClick={() => resolve({})}>
              重新选择同名链接目标
            </button>
          )}
          {risk && (
            <label className="nt-row">
              <input type="checkbox" checked={allowed} onChange={(e) => confirm(e.target.checked)} />
              确认将这些内容写入已授权 Agent 查阅的笔记
            </label>
          )}
          <div className="nt-actions">
            <button type="button" className="nt-secondary" onClick={close}>
              取消
            </button>
            <button className="nt-primary" disabled={blocked}>
              {k === 'merge' ? '确认合并' : k === 'insertTemplate' ? '插入所选模板' : '确认'}
            </button>
          </div>
        </form>
      )}
      {(error || failure) && <p role="alert">{error || failure}</p>}
    </NoteDialog>
  )
}
