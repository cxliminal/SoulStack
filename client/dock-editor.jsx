import React, { useRef, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  GripVertical,
  LayoutGrid,
  Minus,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react'
import { defaultDockItems, dockLimit, moveButton } from '../shared/dock.mjs'
import { dockArt, dockButton } from './dock-targets'
import { useStack } from './common'
import './dock-editor.css'

export default function DockEditor({ targets, settings, compact, capacity, saveNavigation, close }) {
  const modal = useRef(null)
  const drag = useRef(null)
  const { toast } = useStack()
  const [draft, setDraft] = useState(() => ({ ...settings, compact }))
  const [editing, edit] = useState(null)
  const [phrase, search] = useState('')
  const [error, fail] = useState('')
  const [busy, working] = useState(false)
  const [moving, mark] = useState('')
  const [announcement, say] = useState('')
  const { items } = draft
  const stale = draft.revision !== settings.revision
  const selected = new Set(items.map((d) => d.key))
  const query = phrase.trim().normalize('NFKC').toLowerCase()
  const matches = [...targets.values()].filter((d) =>
    [d.name, d.route, d.group].some((n) => n.normalize('NFKC').toLowerCase().includes(query)),
  )
  const max = items.length === dockLimit
  useLayoutEffect(() => {
    const dialog = modal.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  function revise(patch) {
    setDraft((d) => ({ ...d, ...patch }))
    fail('')
  }
  function toggle(key) {
    const target = targets.get(key)
    if (selected.has(key)) {
      revise({ items: items.filter((d) => d.key !== key) })
      if (editing === key) edit(null)
      say('已移除' + (target?.name || '按钮'))
    } else if (!max) {
      revise({ items: [...items, { key }] })
      say('已添加' + target.name)
      if (innerWidth > 680)
        requestAnimationFrame(() => {
          modal.current?.querySelector('.de-picked li:last-child')?.scrollIntoView({ block: 'nearest' })
        })
    }
  }
  function change(key, field, value) {
    revise({
      items: items.map((entry) => (entry.key === key ? { ...entry, [field]: value || undefined } : entry)),
    })
  }
  function move(from, to) {
    if (from < 0 || to < 0 || to >= items.length || from === to) return
    revise({ items: moveButton(items, from, to) })
    say((targets.get(items[from].key)?.name || '按钮') + '已移到第 ' + (to + 1) + ' 位')
  }
  function keyMove(e, index) {
    if (!e.altKey || e.ctrlKey || e.metaKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    const node = e.currentTarget
    move(index, index + (e.key === 'ArrowUp' ? -1 : 1))
    requestAnimationFrame(() => {
      if (!node.isConnected) return
      node.focus({ preventScroll: true })
      node.scrollIntoView({ block: 'nearest' })
    })
  }
  function start(e, key) {
    if (drag.current || !e.isPrimary || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.closest('ol').setPointerCapture(e.pointerId)
    drag.current = { id: e.pointerId, key, origin: items }
    mark(key)
  }
  function slide(e) {
    const g = drag.current
    if (!g || g.id !== e.pointerId) return
    const nodes = [...modal.current.querySelectorAll('[data-dock-item]')]
    const row = nodes.findIndex((node) => {
      const box = node.getBoundingClientRect()
      return e.clientY >= box.top && e.clientY <= box.bottom
    })
    if (row !== -1)
      move(
        items.findIndex((d) => d.key === g.key),
        row,
      )
  }
  function end(e) {
    if (!drag.current || drag.current.id !== e.pointerId) return
    if (e.type === 'pointercancel') revise({ items: drag.current.origin })
    drag.current = null
    mark('')
  }
  function openItem(key) {
    edit(editing === key ? null : key)
    requestAnimationFrame(() =>
      modal.current?.querySelector('[data-customize]')?.scrollIntoView({ block: 'nearest' }),
    )
  }
  async function submit(e) {
    e.preventDefault()
    if (busy || stale || drag.current) return
    working(true)
    fail('')
    try {
      await saveNavigation({
        ...draft,
        items: items.map((d) => ({ ...d, label: d.label?.trim() || undefined })),
      })
      close()
      toast('顶部导航已保存')
    } catch (e) {
      fail(e.message)
      working(false)
    }
  }
  function dismiss() {
    if (!busy) close()
  }
  return createPortal(
    <dialog
      ref={modal}
      className="dock-editor"
      aria-labelledby="dock-editor-title"
      onCancel={(e) => {
        e.preventDefault()
        dismiss()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form onSubmit={submit} aria-busy={busy}>
        <header>
          <div>
            <h2 id="dock-editor-title">自定义导航</h2>
            <p>拖动调整顺序，点名称修改文字和图标。</p>
          </div>
          <button type="button" className="de-action" onClick={dismiss} aria-label="关闭自定义导航">
            <X size={19} />
          </button>
        </header>
        <div className="de-preview-wrap" inert={busy}>
          <div
            className={'de-preview' + (draft.compact ? ' de-mini' : '')}
            role="group"
            aria-label="导航预览"
          >
            {items.map((d) => {
              const t = dockButton(targets, d)
              if (!t) return null
              return (
                <button
                  type="button"
                  key={d.key}
                  title={t.label}
                  className={editing === d.key ? 'chosen' : ''}
                  onClick={() => openItem(d.key)}
                  aria-label={'编辑按钮 ' + t.name}
                >
                  <t.Icon size={17} />
                  <span>{t.label}</span>
                </button>
              )
            })}
            <span className="de-more" title="始终保留更多功能">
              <LayoutGrid size={16} />
              <span>更多</span>
            </span>
          </div>
        </div>
        {stale && (
          <div className="de-banner" role="alert">
            另一个窗口更新了导航。请载入最新设置后再编辑。
            <button
              type="button"
              onClick={() => {
                setDraft({ ...settings, compact })
                edit(null)
                fail('')
              }}
            >
              载入最新设置
            </button>
          </div>
        )}
        {error && !stale && (
          <div role="alert" className="de-banner">
            {error}
          </div>
        )}
        <div className="de-content" inert={busy}>
          <section className="de-picked">
            <div className="de-section-header">
              <h3>
                已固定{' '}
                <small>
                  {items.length} / {dockLimit}
                </small>
              </h3>
              <label>
                <input
                  type="checkbox"
                  checked={draft.compact}
                  onChange={(e) => revise({ compact: e.target.checked })}
                />
                只显示图标
              </label>
            </div>
            {items.length > capacity && <p>窗口较窄，其余固定按钮会显示在「更多」中。</p>}
            {!items.length && <p className="de-hint">当前仅保留「更多」。从可选功能添加常用按钮。</p>}
            <ol onPointerMove={slide} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
              {items.map((item, i) => {
                const t = dockButton(targets, item)
                const name = t?.name || '已停用的扩展'
                const key = item.key
                return (
                  <li key={key} data-dock-item={key} className={moving === key ? 'moving' : ''}>
                    <div className="de-line">
                      <span
                        className="de-grip"
                        aria-hidden="true"
                        title="拖动排序"
                        onPointerDown={(e) => start(e, key)}
                      >
                        <GripVertical size={17} />
                      </span>
                      <button
                        type="button"
                        className="de-name"
                        aria-label={'编辑 ' + name}
                        disabled={!t}
                        aria-expanded={editing === key}
                        title="编辑名称和图标 · 按 Option / Alt 加上下方向键排序"
                        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                        onKeyDown={(e) => keyMove(e, i)}
                        onClick={() => openItem(key)}
                      >
                        {t && <t.Icon size={17} />}
                        <span>{t?.label || name}</span>
                        <ChevronDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="de-action"
                        aria-label={'上移 ' + name}
                        title="上移"
                        disabled={i === 0}
                        onClick={() => move(i, i - 1)}
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        className="de-action"
                        aria-label={'下移 ' + name}
                        title="下移"
                        disabled={i === items.length - 1}
                        onClick={() => move(i, i + 1)}
                      >
                        <ArrowDown size={15} />
                      </button>
                      <button
                        type="button"
                        className="de-action remove"
                        aria-label={'移除 ' + name}
                        title="从导航移除"
                        onClick={() => toggle(key)}
                      >
                        <Minus size={16} />
                      </button>
                    </div>
                    {t && editing === key && (
                      <div data-customize="">
                        <label>
                          显示名称
                          <input
                            value={item.label ?? ''}
                            placeholder={name}
                            maxLength={12}
                            onChange={(e) => change(key, 'label', e.target.value)}
                          />
                        </label>
                        <div className="de-symbols" role="group" aria-label="按钮图标">
                          {[[undefined, [targets.get(key).Icon, '原始图标']], ...Object.entries(dockArt)].map(
                            ([code, [Icon, label]]) => (
                              <button
                                type="button"
                                key={code || 'original'}
                                title={label}
                                aria-label={'图标 ' + label}
                                aria-pressed={item.icon === code}
                                onClick={() => change(key, 'icon', code)}
                              >
                                <Icon size={17} />
                              </button>
                            ),
                          )}
                        </div>
                        <div className="de-symbol-footer">
                          <small>打开{name}</small>
                          <button
                            type="button"
                            onClick={() => revise({ items: items.map((d) => (d.key === key ? { key } : d)) })}
                          >
                            还原此按钮
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
            <div className="de-fixed">
              <LayoutGrid size={16} /> 更多 <small>始终保留</small>
            </div>
            {max && <p>已固定 {dockLimit} 个，移除一个后可以换入其他功能。</p>}
          </section>
          <section className="de-options">
            <h3>可选功能</h3>
            <label className="de-search">
              <Search size={16} />
              <input
                type="search"
                aria-label="搜索可选功能"
                placeholder="搜索功能"
                value={phrase}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (!e.nativeEvent.isComposing && e.key === 'Enter') {
                    e.preventDefault()
                    if (matches.length === 1 && !selected.has(matches[0].key)) toggle(matches[0].key)
                  }
                }}
              />
            </label>
            {!matches.length && <p>未找到匹配的功能</p>}
            {['工作区', '已安装扩展', '工具与设置'].map((group) => {
              const options = matches.filter((d) => d.group === group)
              return options.length ? (
                <div key={group}>
                  <h4>{group}</h4>
                  {options.map(({ key, name, Icon }) => {
                    const picked = selected.has(key)
                    return (
                      <button
                        type="button"
                        key={key}
                        disabled={!picked && max}
                        aria-label={(picked ? '取消固定 ' : '固定 ') + name}
                        aria-pressed={picked}
                        onClick={() => toggle(key)}
                      >
                        <Icon size={17} />
                        <span>{name}</span>
                        {picked ? <Check size={16} /> : <Plus size={16} />}
                      </button>
                    )
                  })}
                </div>
              ) : null
            })}
          </section>
        </div>
        <span className="de-status" role="status">
          {announcement}
        </span>
        <footer>
          <button
            type="button"
            className="de-reset"
            disabled={busy}
            onClick={() => {
              revise({ items: defaultDockItems(), compact: false })
              edit(null)
              search('')
            }}
          >
            <RotateCcw size={14} />
            恢复默认
          </button>
          <button type="button" className="de-cancel" disabled={busy} onClick={dismiss}>
            取消
          </button>
          <button
            type="submit"
            className="de-save"
            disabled={busy || stale || items.some((d) => !targets.has(d.key))}
          >
            {busy ? '正在保存…' : '保存导航'}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
