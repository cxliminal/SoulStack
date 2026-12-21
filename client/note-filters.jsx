import React, { useState } from 'react'
import { Bookmark, Trash2 } from 'lucide-react'
import { readNoteSetting, storeNoteSetting } from './note-workbench.mjs'
import { NoteDialog, Tool } from './notes-library'

export function FilterPicker({ catalog, tags, initial, close, apply }) {
  const key = 'filters.' + catalog.epoch
  const [saved, set] = useState(() => readNoteSetting(key, []))
  const [value, edit] = useState(
    initial.kind === 'advanced'
      ? initial
      : {
          kind: 'advanced',
          name: '',
          folder: initial.kind === 'folder' ? initial.name : '',
          tag: initial.kind === 'tag' ? initial.name : '',
          days: 0,
          tasks: initial.kind === 'tasks',
          attachments: false,
        },
  )
  const [failed, fail] = useState(false)
  const write = (data) => {
    if (!storeNoteSetting(key, data)) return fail(true)
    fail(false)
    set(data)
  }
  const update = (patch) => edit({ ...value, ...patch })
  const choose = (v) => {
    apply({ ...v, name: v.name.trim() || '组合筛选' })
    close()
  }
  return (
    <NoteDialog title="组合筛选" close={close}>
      <form
        className="nt-form"
        onSubmit={(e) => {
          e.preventDefault()
          choose(value)
        }}
      >
        {saved.map((v) => (
          <div className="nt-row" key={v.name}>
            <button type="button" className="nt-secondary nt-grow" onClick={() => choose(v)}>
              <Bookmark size={14} />
              {v.name}
            </button>
            <button type="button" className="nt-link" onClick={() => edit(v)}>
              调整
            </button>
            <Tool
              icon={Trash2}
              label={'删除筛选 ' + v.name}
              onClick={() => write(saved.filter((x) => x.name !== v.name))}
            />
          </div>
        ))}
        <label>
          最近修改
          <select value={value.days} onChange={(e) => update({ days: Number(e.target.value) })}>
            <option value={0}>不限时间</option>
            {[1, 7, 14, 30, 90, 365].map((n) => (
              <option key={n} value={n}>
                {n} 天内
              </option>
            ))}
          </select>
        </label>
        <label>
          文件夹
          <select value={value.folder} onChange={(e) => update({ folder: e.target.value })}>
            <option value="">全部目录</option>
            {catalog.folders.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
        <label>
          标签
          <select value={value.tag} onChange={(e) => update({ tag: e.target.value })}>
            <option value="">全部标签</option>
            {tags.map(([t]) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        {['tasks', 'attachments'].map((name) => (
          <label key={name}>
            <input
              type="checkbox"
              checked={value[name]}
              onChange={(e) => update({ [name]: e.target.checked })}
            />{' '}
            {name === 'tasks' ? '含未完成清单' : '含附件链接'}
          </label>
        ))}
        <input
          aria-label="筛选名称"
          maxLength={60}
          placeholder="命名后可保存筛选"
          value={value.name}
          onChange={(e) => update({ name: e.target.value })}
        />
        {failed && <p role="alert">本机存储不足，无法保存筛选。</p>}
        <div className="nt-actions">
          <button
            type="button"
            className="nt-secondary"
            disabled={!value.name.trim()}
            onClick={() => {
              const name = value.name.trim()
              write([{ ...value, name }, ...saved.filter((x) => x.name !== name)])
            }}
          >
            保存筛选
          </button>
          <button type="submit" className="nt-primary">
            应用筛选
          </button>
        </div>
      </form>
    </NoteDialog>
  )
}
