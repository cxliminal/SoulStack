import React, { useRef, useState } from 'react'
import { NoteDialog } from './notes-library'
import { Attachment } from './notes-preview'
import { excerptMarkdown, serializeTable, webURL } from './note-writing-data.mjs'

function TableForm({ data, apply, close }) {
  const [rows, setRows] = useState(data.rows)
  const [rules, setRules] = useState(data.rules)
  const [active, setActive] = useState([data.row ?? 0, data.column ?? 0])
  const [r, c] = active
  const columns = rows[0].length
  const grid = useRef(null)
  function focus(y, x) {
    setActive([y, x])
    requestAnimationFrame(() => {
      const input = grid.current?.rows[y]?.cells[x]?.firstElementChild
      input?.focus()
      input?.select()
    })
  }
  function row(remove = false) {
    const next = rows.slice()
    if (remove) next.splice(r, 1)
    else next.splice(r + 1, 0, Array(columns).fill(''))
    setRows(next)
    focus(remove ? Math.min(r, next.length - 1) : r + 1, c)
  }
  function column(remove = false) {
    function update(prev, value) {
      const next = prev.slice()
      if (remove) next.splice(c, 1)
      else next.splice(c + 1, 0, value)
      return next
    }
    setRows(rows.map((cells) => update(cells, '')))
    setRules(update(rules, '---'))
    focus(r, remove ? Math.min(c, columns - 2) : c + 1)
  }
  function paste(event) {
    const source = event.clipboardData.getData('text/plain')
    if (!source.includes('\t')) return
    const cells = source
      .replace(/\r\n?/g, '\n')
      .replace(/\n$/, '')
      .split('\n')
      .map((value) => value.split('\t'))
    const width = cells.reduce((max, line) => Math.max(max, c + line.length), columns)
    const height = Math.max(rows.length, r + cells.length)
    if (width > 40 || width * height > 2000) return
    event.preventDefault()
    setRows(
      Array.from({ length: height }, (_, y) =>
        Array.from({ length: width }, (_, x) => cells[y - r]?.[x - c] ?? rows[y]?.[x] ?? ''),
      ),
    )
    setRules(Array.from({ length: width }, (_, i) => rules[i] || '---'))
  }
  return (
    <div className="nt-form nt-write-table">
      <div className="nt-row">
        <button
          type="button"
          className="nt-secondary"
          disabled={rows.length * (columns + 1) > 2000 || columns >= 40}
          onClick={() => column()}
        >
          加一列
        </button>
        <button
          type="button"
          className="nt-secondary"
          disabled={(rows.length + 1) * columns > 2000}
          onClick={() => row()}
        >
          加一行
        </button>
        <button type="button" className="nt-secondary" disabled={columns < 2} onClick={() => column(true)}>
          删除此列
        </button>
        <button type="button" className="nt-secondary" disabled={!r} onClick={() => row(true)}>
          删除此行
        </button>
      </div>
      <div className="nt-write-grid">
        <table ref={grid}>
          <tbody>
            {rows.map((line, y) => (
              <tr key={y}>
                {line.map((value, x) => (
                  <td key={x}>
                    <input
                      value={value}
                      data-initial={y === (data.row ?? 0) && x === (data.column ?? 0) ? 'true' : undefined}
                      aria-label={(y === 0 ? '表头' : '第 ' + y + ' 行') + ' 第 ' + (x + 1) + ' 列'}
                      onFocus={() => setActive([y, x])}
                      placeholder={y ? '' : '列名'}
                      onPaste={paste}
                      onChange={(e) =>
                        setRows(
                          rows.map((row, i) =>
                            i === y ? row.map((s, j) => (j === x ? e.target.value : s)) : row,
                          ),
                        )
                      }
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.key !== 'Enter') return
                        e.preventDefault()
                        if (e.metaKey || e.ctrlKey) apply(serializeTable(rows, rules))
                        else if (y < rows.length - 1) focus(y + 1, x)
                        else if ((rows.length + 1) * columns <= 2000) row()
                      }}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>Tab 换格，回车到下一行。可直接粘贴表格数据。</small>
      <div className="nt-row">
        <button type="button" className="nt-secondary" onClick={close}>
          取消
        </button>
        <button type="button" className="nt-primary" onClick={() => apply(serializeTable(rows, rules))}>
          {data.create ? '插入表格' : '更新表格'}
        </button>
      </div>
    </div>
  )
}

function ImageForm({ data, apply, close, onInsert }) {
  const [width, setWidth] = useState(data.width || '')
  const [caption, setCaption] = useState(data.caption || '')
  return (
    <form
      className="nt-form nt-write-image"
      onSubmit={(e) => {
        e.preventDefault()
        const suffix = caption.trim() ? ' _' + caption.trim().replace(/[\r\n]/g, ' ') + '_' : ''
        const target = '![[' + data.target + (width ? '|' + width : '') + ']]'
        apply(target + suffix)
      }}
    >
      <Attachment entry={data.entry} embed onInsert={onInsert} />
      <label>
        图片宽度（像素）
        <input
          type="number"
          placeholder="自动适应"
          min="1"
          max="9999"
          value={width}
          onChange={(e) => setWidth(e.target.value)}
        />
      </label>
      <div className="nt-row">
        {[240, 480, 720, ''].map((size) => (
          <button type="button" key={size} className="nt-secondary" onClick={() => setWidth(size)}>
            {size || '自动'}
          </button>
        ))}
      </div>
      <label>
        图片说明
        <input maxLength={240} value={caption} onChange={(e) => setCaption(e.target.value)} />
      </label>
      <div className="nt-row">
        <button type="button" className="nt-secondary" onClick={close}>
          取消
        </button>
        <button type="submit" className="nt-primary">
          更新图片
        </button>
      </div>
    </form>
  )
}

function ExcerptForm({ data, apply, close }) {
  const today = new Date()
  const [date, setDate] = useState(
    new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10),
  )
  const [title, setTitle] = useState(data.title || '')
  const [url, setURL] = useState(data.url || '')
  const [text, setText] = useState(data.text || '')
  const valid = !url.trim() || (webURL(url.trim()) && /^https?:\/\//i.test(url.trim()))
  return (
    <form
      className="nt-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (valid && date && text.trim()) apply(excerptMarkdown({ text, title, url, date }))
      }}
    >
      <label>
        网页标题
        <input autoFocus maxLength={320} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        来源网址
        <input
          type="url"
          maxLength={4096}
          placeholder="https://"
          value={url}
          onChange={(e) => setURL(e.target.value)}
        />
      </label>
      {!valid && <span role="alert">请填写完整网页链接，或暂时留空。</span>}
      <label>
        摘录日期
        <input required type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label>
        摘录内容
        <textarea required rows={6} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <small>仅使用你粘贴或填写的内容。不会访问来源网页。</small>
      <div className="nt-row">
        <button type="button" className="nt-secondary" onClick={close}>
          取消
        </button>
        <button type="submit" className="nt-primary" disabled={!text.trim() || !date || !valid}>
          插入摘录
        </button>
      </div>
    </form>
  )
}

export function WritingDialog({ panel, close, view }) {
  const [problem, setProblem] = useState('')
  const apply = (value, append = false) => {
    if (!view || view.state.doc !== panel.doc) {
      setProblem('原文已有变化，未覆盖笔记。请复制需要保留的内容后重新打开。')
      return
    }
    const { from, to, create } = append ? { from: panel.to, to: panel.to, create: true } : panel
    const before = create && view.state.doc.lineAt(from).from < from ? '\n\n' : ''
    const after = create ? '\n\n' : ''
    const insert = before + value + after
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    })
    close()
  }
  const onInsert = (value) => apply(value, true)
  if (panel.kind === 'attachment')
    return (
      <NoteDialog title="预览附件" close={close}>
        <Attachment entry={panel.entry} anchor={panel.anchor} alias={panel.alias} embed onInsert={onInsert} />
        {problem && <p role="alert">{problem}</p>}
      </NoteDialog>
    )
  const Form = panel.kind === 'table' ? TableForm : panel.kind === 'excerpt' ? ExcerptForm : ImageForm
  return (
    <NoteDialog
      title={
        panel.kind === 'excerpt'
          ? '网页摘录'
          : panel.kind === 'table'
            ? panel.create
              ? '新建表格'
              : '编辑表格'
            : '图片与说明'
      }
      close={close}
    >
      <Form data={panel} apply={apply} close={close} onInsert={onInsert} />
      {problem && <p role="alert">{problem}</p>}
    </NoteDialog>
  )
}
