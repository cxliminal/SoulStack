import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ArchiveRestore, ArrowDownToLine, FileText, Folder, LockKeyhole, Trash2 } from 'lucide-react'
import { api } from './common'
import { paragraphDiff } from './note-workbench.mjs'
import { NoteDialog } from './notes-library'
import { linkedPages } from './notes-inspector'
import { assetURL, Attachment } from './notes-preview'
import { upload } from './note-upload.mjs'

const titles = {
  batchAccess: '管理 Agent 权限',
  compare: '对照并合并笔记',
  new: '新建笔记',
  rename: '重命名或移动笔记',
  copy: '另存为新笔记',
  folder: '新建文件夹',
  moveFolder: '管理文件夹',
  settings: '笔记库设置',
  trash: '移入回收站',
  restore: '恢复笔记',
  purge: '永久删除笔记',
  history: '历史版本',
  import: '导入笔记库',
  report: '导入完成',
  choose: '选择要打开的笔记',
  discard: '加载最新版本',
  assets: '附件管理',
  help: '用法与快捷键',
  convert: '转为 SoulStack 待办',
  allow: '允许 Agent 访问',
  export: '导出笔记库',
}
const submitLabels = {
  new: '创建笔记',
  rename: '保存位置',
  copy: '保存副本',
  folder: '创建文件夹',
  moveFolder: '保存位置',
  trash: '移入回收站',
  restore: '恢复笔记',
  purge: '永久删除',
  discard: '放弃草稿并加载',
  convert: '创建待办',
  allow: '允许读取',
  settings: '保存设置',
  import: '开始导入',
  report: '完成',
  export: '下载 ZIP',
}
export const templates = [
  ['空白笔记', ''],
  ['会议记录', '## 参会与议题\n\n\n## 关键决定\n\n\n## 下一步\n\n- [ ] '],
  ['阅读摘录', '## 出处\n\n\n## 摘录\n\n> \n\n## 我的想法\n\n\n## 相关笔记\n\n'],
  ['项目复盘', '## 目标\n\n\n## 实际结果\n\n\n## 学到什么\n\n\n## 下一步\n\n- [ ] '],
  ['项目周报', '## 本周进展\n\n\n## 关键决策与依据\n\n\n## 风险与阻碍\n\n\n## 下周计划\n\n- [ ] '],
  ['内容选题', '## 目标读者\n\n\n## 核心观点\n\n\n## 参考素材\n\n\n## 发布计划\n\n- [ ] '],
  ['提示词实验', '## 模型与参数\n\n\n## 输入样本\n\n\n## 提示词\n\n\n## 输出对比\n\n\n## 验证结论\n\n'],
  ['日复盘', '## 今天完成了什么\n\n\n## 学到了什么\n\n\n## 明天先做什么\n\n- [ ] '],
]
export const noteStamp = (value) =>
  new Date(value).toLocaleString('zh-CN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Shanghai',
  })

function History({ note, submit, busy }) {
  const [items, setItems] = useState(null)
  const [selected, select] = useState(null)
  const [prior, setPrior] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api('notes/' + note.id + '/history', null, { signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted) {
          setItems(list)
          select(list[0]?.version)
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [note.id, note.version])
  useEffect(() => {
    if (!selected) return
    const c = new AbortController()
    setPrior(null)
    api('notes/' + note.id + '/history?version=' + selected, null, { signal: c.signal })
      .then((v) => {
        if (!c.signal.aborted) setPrior(v)
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message)
      })
    return () => c.abort()
  }, [selected, note.id])
  if (error) return <p role="alert">{error}</p>
  if (!items) return <p>读取中…</p>
  if (!items.length) return <p>这篇笔记还没有早期版本。修改正文时会自动保留一份。</p>
  return (
    <div className="nt-history">
      <select
        aria-label="选择历史版本"
        value={selected || ''}
        onChange={(e) => select(Number(e.target.value))}
      >
        {items.map((v) => (
          <option key={v.version} value={v.version}>
            v{v.version} · {noteStamp(v.savedAt)} · {v.reason} · {v.length} 字符
          </option>
        ))}
      </select>
      {prior && (
        <>
          <p>
            {prior.path} · v{prior.version}
          </p>
          <pre>{prior.markdown || '（空白笔记）'}</pre>
          <details>
            <summary>逐段比较 · 红色为旧版，绿色为当前</summary>
            <pre>
              {paragraphDiff(prior.markdown, note.markdown).map(([Tag, body], i) => (
                <Tag key={i}>{body}</Tag>
              ))}
            </pre>
          </details>
          <p>恢复前会保留当前正文。标题、文件夹和访问权限保持不变。</p>
          <div className="nt-actions">
            <button
              type="button"
              className="nt-secondary"
              onClick={() => submit({ copy: prior.markdown })}
              disabled={busy}
            >
              另存副本
            </button>
            <button
              type="button"
              className="nt-primary"
              disabled={busy || prior.version !== selected || prior.markdown === note.markdown}
              onClick={() => submit({ historyVersion: prior.version })}
            >
              <ArchiveRestore size={16} />
              恢复此版本
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function CompareDrafts({ note, source, submit, busy }) {
  const [merged, edit] = useState(source)
  const [remote, receive] = useState(null)
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    receive(null)
    fail('')
    api('notes/' + note.id, null, { signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) receive(next)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
    return () => controller.abort()
  }, [note.id, revision])
  return (
    <div className="nt-compare">
      <p>
        上方为已保存的正文，下方保留了本窗口草稿。可以复制需要的部分到下方，再确认合并。保存前将保留上一个版本。
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="nt-row">
        <strong className="nt-grow">
          {remote ? remote.path + ' · v' + remote.version : '读取最新版本…'}
        </strong>
        <button type="button" className="nt-link" onClick={() => refresh((v) => v + 1)} disabled={busy}>
          重读最新版本
        </button>
      </div>
      <textarea aria-label="已保存的版本" rows={6} readOnly value={remote?.markdown || ''} />
      <label>
        合并后的正文
        <textarea aria-label="合并后的正文" rows={7} value={merged} onChange={(e) => edit(e.target.value)} />
      </label>
      {remote?.deletedAt && <p role="alert">原文已移入回收站。请先恢复，或选择另存副本。</p>}
      <div className="nt-actions">
        <button
          className="nt-primary"
          type="button"
          disabled={busy || !remote || remote.deletedAt}
          onClick={() => submit({ remote, merged })}
        >
          保存合并结果
        </button>
      </div>
    </div>
  )
}

function Assets({ catalog, index, submit, busy, assetId }) {
  const [chosen, setChosen] = useState(assetId ?? null)
  const [query, setQuery] = useState('')
  const matches = useMemo(
    () => catalog.assets.filter((a) => a.path.toLowerCase().includes(query.toLowerCase())),
    [catalog, query],
  )
  const item = chosen && index.byId.get(chosen)
  const [duplicates, setDuplicates] = useState(null)
  const counts = useMemo(() => {
    const sizes = new Map()
    for (const file of catalog.assets) sizes.set(file.size, (sizes.get(file.size) || 0) + 1)
    return sizes
  }, [catalog.assets])
  useEffect(() => {
    setDuplicates(null)
    if (!item || counts.get(item.size) < 2) return
    const controller = new AbortController()
    api('notes/assets/' + item.id + '/duplicates', null, { signal: controller.signal }).then(
      (result) => {
        if (!controller.signal.aborted) setDuplicates(result)
      },
      () => {
        if (!controller.signal.aborted) setDuplicates({ error: true })
      },
    )
    return () => controller.abort()
  }, [item, counts])
  const linked = useMemo(() => (item ? linkedPages(index, item.id) : []), [item, index])
  if (!catalog.assets.length) return <p>还没有附件。可以把图片或 PDF 直接拖入编辑器。</p>
  return (
    <>
      <input
        aria-label="搜索附件"
        value={query}
        placeholder="搜索附件"
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="nt-asset-list">
        {matches.map((a) => (
          <div className="nt-row" key={a.id}>
            <button
              type="button"
              className={'nt-grow nt-clip' + (chosen === a.id ? ' selected' : '')}
              onClick={() => setChosen(a.id)}
            >
              {a.path}
            </button>
            <small>
              {counts.get(a.size) > 1 && <span title="选择附件以核对文件内容">同大小 · </span>}
              {Math.ceil(a.size / 1024)} KB
            </small>
            <a download href={assetURL(a, true)} aria-label={'下载 ' + a.path}>
              <ArrowDownToLine size={15} />
            </a>
          </div>
        ))}
      </div>
      {item && (
        <>
          <p>
            {item.path} · {linked.length} 篇引用
          </p>
          <Attachment key={item.id} entry={item} embed />
          {counts.get(item.size) > 1 &&
            (!duplicates ? (
              <small>正在核对同大小文件…</small>
            ) : duplicates.error ? (
              <small>暂时无法核对同大小文件。</small>
            ) : duplicates.items.length ? (
              <>
                <small>内容完全相同的附件{duplicates.more ? '（前 100 个）' : ''}，点击查看各自的引用</small>
                {duplicates.items.map((a) => (
                  <button type="button" key={a.id} className="nt-rail-link" onClick={() => setChosen(a.id)}>
                    {a.path}
                  </button>
                ))}
              </>
            ) : (
              <small>同大小文件的内容不同。</small>
            ))}
          {linked.length ? (
            linked.map((p) => (
              <a
                className="nt-rail-link"
                href={'#notes/' + p.id + '/L' + p.line}
                key={p.id}
                onClick={() => submit({ leave: true })}
              >
                {p.path}
              </a>
            ))
          ) : (
            <>
              <p>删除后无法恢复。请先确认历史版本和导出的副本是否还需要此文件。</p>
              <button
                type="button"
                className="nt-secondary nt-danger"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('永久删除「' + item.path + '」？这会影响历史版本，无法撤销。'))
                    submit({ asset: item })
                }}
              >
                <Trash2 size={14} />
                永久删除这个附件
              </button>
            </>
          )}
        </>
      )}
    </>
  )
}

function AccessList({ catalog, importedIds, busy, submit }) {
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState('')
  const [selected, select] = useState(new Set())
  const [intent, confirm] = useState(null)
  const [limit, more] = useState(100)
  const pages = useMemo(() => {
    const imported = importedIds && new Set(importedIds)
    return catalog.pages.filter((p) => !p.deletedAt && (!imported || imported.has(p.id)))
  }, [catalog, importedIds])
  const visible = pages.filter(
    (p) =>
      (!folder || p.path.startsWith(folder + '/')) &&
      p.path.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const eligible = visible.filter((p) => !p.sensitive)
  const picked = eligible.filter((p) => selected.has(p.id))
  const all = !!eligible.length && eligible.length === picked.length
  const reset = () => {
    select(new Set())
    confirm(null)
    more(100)
  }
  const affected = picked.filter((p) => p.agentAllowed !== intent)
  if (intent !== null)
    return (
      <>
        <p>
          即将把以下 {affected.length} 篇笔记{intent ? '设为允许 Agent 查阅' : '设为私密'}
          。仅影响当前选中的笔记，不会改变这个位置以后新建笔记的默认权限。
        </p>
        <div className="nt-asset-list">
          {affected.map((p) => (
            <p key={p.id}>{p.path}</p>
          ))}
        </div>
        {intent && <p>在你发起笔记问答时，相关正文可能交给所选模型。已授权的 MCP 客户端也可读取这些笔记。</p>}
        {!catalog.agentEnabled && <p>全库访问处于关闭状态。这些设置会在全库访问重新开启后生效。</p>}
        <div className="nt-actions">
          <button type="button" className="nt-secondary" disabled={busy} onClick={() => confirm(null)}>
            返回选择
          </button>
          <button
            type="button"
            className="nt-primary"
            disabled={busy || !affected.length}
            onClick={() => submit({ ids: affected.map((p) => p.id), agentAllowed: intent })}
          >
            {intent ? '确认允许读取' : '确认设为私密'} {affected.length} 篇
          </button>
        </div>
      </>
    )
  return (
    <>
      <p>
        {importedIds ? '仅显示本次导入的笔记。' : '勾选要调整的笔记。'}当前范围内共 {pages.length} 篇，
        {pages.filter((p) => p.agentAllowed && !p.sensitive).length} 篇已授权。受保护的笔记无法授权。
      </p>
      <select
        aria-label="按文件夹筛选权限"
        value={folder}
        onChange={(e) => {
          setFolder(e.target.value)
          reset()
        }}
      >
        <option value="">所有文件夹</option>
        {catalog.folders.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
      </select>
      <input
        aria-label="按标题筛选权限"
        value={query}
        placeholder="筛选笔记名称"
        onChange={(e) => {
          setQuery(e.target.value)
          reset()
        }}
      />
      <label className="nt-toggle">
        <input
          type="checkbox"
          checked={all}
          disabled={!eligible.length || eligible.length > 5000 || busy}
          onChange={() => select(all ? new Set() : new Set(eligible.map((p) => p.id)))}
        />
        {eligible.length > 5000 ? '超过 5,000 篇，请先筛选' : '选择筛选结果中的 ' + eligible.length + ' 篇'}
      </label>
      <div className="nt-asset-list nt-access-list">
        {visible.slice(0, limit).map((page) => (
          <label className="nt-toggle" key={page.id}>
            <input
              type="checkbox"
              aria-label={'选择 ' + page.path}
              disabled={busy || page.sensitive}
              checked={selected.has(page.id)}
              onChange={() => {
                const next = new Set(selected)
                if (!next.delete(page.id)) next.add(page.id)
                select(next)
              }}
            />
            <span className="nt-grow">{page.path}</span>
            <small>{page.sensitive ? '受保护' : page.agentAllowed ? '已授权' : '私密'}</small>
          </label>
        ))}
        {!visible.length && <p>没有符合条件的笔记。</p>}
        {visible.length > limit && (
          <button type="button" className="nt-link" onClick={() => more(limit + 100)}>
            显示更多
          </button>
        )}
      </div>
      <div className="nt-actions">
        <small className="nt-grow">已选 {picked.length} 篇</small>
        <button
          type="button"
          className="nt-secondary"
          disabled={busy || !picked.some((p) => p.agentAllowed) || picked.length > 5000}
          onClick={() => confirm(false)}
        >
          设为私密
        </button>
        <button
          type="button"
          className="nt-primary"
          disabled={busy || !picked.some((p) => !p.agentAllowed) || picked.length > 5000}
          onClick={() => confirm(true)}
        >
          允许 Agent 查阅
        </button>
      </div>
    </>
  )
}

export function NotesDialog({ dialog: d, catalog, note, index, close, submit, busy, error }) {
  const { kind } = d
  const [path, setPath] = useState(d.path || '')
  const [choice, pick] = useState({ value: 0 })
  const template = choice.value
  const [enabled, enable] = useState(catalog.agentEnabled)
  const [allow, setAllow] = useState(kind === 'new' ? (d.agentAllowed ?? catalog.allowNew) : catalog.allowNew)
  const [files, setFiles] = useState([])
  const [preview, setPreview] = useState(null)
  useEffect(() => {
    if (!files.length || kind !== 'import') return
    const controller = new AbortController()
    upload('import?preview=1', files, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setPreview({ ...result, files })
      },
      (err) => {
        if (!controller.signal.aborted) setPreview({ files, error: err.message })
      },
    )
    return () => controller.abort()
  }, [files, kind])
  const file = useRef(null),
    folder = useRef(null)
  const isNew = kind === 'new',
    isFolder = ['folder', 'moveFolder'].includes(kind)
  const needPath = isFolder || ['new', 'copy', 'rename', 'restore', 'purge'].includes(kind)
  const custom = kind === 'new' ? catalog.pages.filter((p) => !p.deletedAt && /^模板\//.test(p.path)) : []
  const canSubmit =
    (!needPath || path.trim()) &&
    (kind !== 'purge' || path === note.path) &&
    (kind !== 'import' ||
      (preview?.files === files && !preview.error && (preview.imported || preview.attachments)))
  const confirm = async (e) => {
    e.preventDefault()
    if (busy || !canSubmit) return
    await submit({
      path: path.trim(),
      agentEnabled: enabled,
      allow,
      files,
      markdown: templates[template]?.[1] ?? '',
      templateSource: templates[template] ? null : choice,
    })
  }
  const canRemove =
    kind === 'moveFolder' &&
    ![...catalog.pages, ...catalog.assets, ...catalog.folders.map((path) => ({ path }))].some(
      (p) => !p.deletedAt && p.path.startsWith(d.path + '/'),
    )
  return (
    <NoteDialog title={titles[kind]} close={close}>
      <form onSubmit={confirm} className="nt-form">
        {kind === 'purge' && (
          <p>
            笔记和历史版本将永久删除。输入完整路径 <strong>{note.path}</strong> 确认。
          </p>
        )}
        {needPath && (
          <label>
            {kind === 'purge' ? '确认完整路径' : isFolder ? '文件夹路径' : '笔记名称或路径'}
            <input
              data-initial
              data-append={kind === 'folder' && path.endsWith('/') ? true : undefined}
              aria-label={isFolder ? '文件夹路径' : '笔记名称或路径'}
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder={isFolder ? '例如 项目/研究' : '例如 阅读/春天的书单'}
              maxLength={640}
              autoComplete="off"
              required
            />
          </label>
        )}
        {needPath && kind !== 'purge' && (
          <p>
            用 / 区分文件夹。
            {isFolder || kind === 'rename'
              ? '移动时会同步更新能确定目标的内部链接。'
              : '支持自动创建多级目录。'}
          </p>
        )}
        {isNew && (
          <>
            <label>
              使用模板
              <select
                value={template}
                onChange={(e) => {
                  const chosen = custom.find((p) => p.id === e.target.value)
                  pick({ value: e.target.value, version: chosen?.version, epoch: catalog.epoch })
                  if (chosen && (!chosen.agentAllowed || chosen.sensitive)) setAllow(false)
                }}
              >
                {templates.map(([label], i) => (
                  <option key={i} value={i}>
                    {label}
                  </option>
                ))}
                {custom.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.path}
                  </option>
                ))}
              </select>
            </label>
            <label className="nt-toggle">
              <input type="checkbox" checked={allow} onChange={(e) => setAllow(e.target.checked)} />
              允许 Agent 在明确请求时查阅
            </label>
            {(!enabled || Number(template) !== 0) && (
              <p>
                {!enabled
                  ? '全库访问已关闭，重新开启后单篇授权才会生效。'
                  : '模板会复制到当前笔记，之后可独立修改。'}
              </p>
            )}
          </>
        )}
        {kind === 'batchAccess' && (
          <AccessList
            key={catalog.revision}
            catalog={catalog}
            importedIds={d.importedIds}
            busy={busy}
            submit={submit}
          />
        )}
        {kind === 'settings' && (
          <>
            <strong>Agent 访问</strong>
            <label className="nt-toggle">
              <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
              允许 Agent 查阅已授权的笔记
            </label>
            <label className="nt-toggle">
              <input type="checkbox" checked={allow} onChange={(e) => setAllow(e.target.checked)} />
              新建笔记和日记默认允许访问
            </label>
            <p>
              可为每篇单独设为私密。导入的笔记与对话摘录默认私密。关闭全库开关会同时阻止笔记问答和 MCP
              读取，保留已有的单篇设置。
            </p>
            <p>
              搜索和直接阅读在本机完成。提问时，相关文字会发给所选模型，回答会留在对话里。已保存的对话不会随权限变更删除。
            </p>
            <p>外部 MCP 访问还需单独授权。请留意拥有独立文件和终端权限的外部工具。</p>
            <strong>本地笔记库</strong>
            <p>
              {catalog.pages.filter((p) => !p.deletedAt).length} 篇笔记 · {catalog.assets.length} 个附件 ·
              存储在本机 SoulStack 数据库。
            </p>
          </>
        )}
        {kind === 'allow' && (
          <p>允许 Agent 在你指定这篇笔记或检索相关主题时查阅正文。已获笔记授权的 MCP 客户端也能读取本篇。</p>
        )}
        {kind === 'trash' && <p>将《{note.path}》移入回收站，Agent 会立即失去访问权限。之后可以恢复。</p>}
        {kind === 'discard' && (
          <p>当前窗口未保存的内容会被最新版本替换。要同时保留两份内容，请取消后选择另存副本。</p>
        )}
        {kind === 'convert' && (
          <>
            <p>以下文字会进入待办，附带指向原笔记的链接。待办使用独立的访问权限。</p>
            <blockquote>{d.task.text}</blockquote>
          </>
        )}
        {kind === 'compare' && <CompareDrafts note={note} source={d.source} submit={submit} busy={busy} />}
        {kind === 'history' && <History note={note} submit={submit} busy={busy} />}
        {kind === 'assets' && (
          <Assets assetId={d.assetId} catalog={catalog} index={index} submit={submit} busy={busy} />
        )}
        {kind === 'choose' &&
          d.matches.map((p) => (
            <button key={p.id} type="button" className="nt-secondary" onClick={() => submit({ entry: p })}>
              {p.path}
            </button>
          ))}
        {kind === 'import' && (
          <>
            <p>
              选择 Markdown 文件、整个 Obsidian 库目录或
              ZIP。保留文件夹、原文和支持的附件。原始文件不会被修改。
            </p>
            <input
              ref={file}
              hidden
              type="file"
              multiple
              accept=".md,.markdown,.zip"
              aria-label="选择笔记文件"
              disabled={busy}
              onChange={(e) => {
                setFiles([...e.target.files])
                e.target.value = ''
              }}
            />
            <input
              ref={folder}
              hidden
              type="file"
              multiple
              webkitdirectory=""
              aria-label="选择笔记文件夹"
              disabled={busy}
              onChange={(e) => {
                setFiles([...e.target.files])
                e.target.value = ''
              }}
            />
            <div className="nt-row">
              <button type="button" className="nt-secondary" onClick={() => file.current.click()}>
                <FileText size={15} />
                选择文件或 ZIP
              </button>
              <button type="button" className="nt-secondary" onClick={() => folder.current.click()}>
                <Folder size={15} />
                选择文件夹
              </button>
            </div>
            {!!files.length && (
              <strong>
                已选 {files.length} 项 · {(files.reduce((n, f) => n + f.size, 0) / 1048576).toFixed(1)} MB
              </strong>
            )}
            {!!files.length &&
              (preview?.files !== files ? (
                <p role="status">正在本机预检文件和附件引用，尚未写入笔记库…</p>
              ) : preview.error ? (
                <p role="alert">{preview.error}</p>
              ) : (
                <>
                  <strong role="status">
                    预检完成 · 可导入 {preview.imported} 篇笔记、{preview.attachments} 个附件
                  </strong>
                  {!!preview.skipped && (
                    <details open>
                      <summary>
                        跳过 {preview.skipped} 项 · 其中 {preview.duplicates} 项重名
                        {preview.skipped > 40 ? '（显示前 40 项）' : ''}
                      </summary>
                      <ol className="nt-asset-list">
                        {preview.issues.map(({ path, reason }, i) => (
                          <li key={i}>
                            {path} · {reason}
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                  {!!preview.missing && (
                    <details open>
                      <summary>
                        需核对 {preview.missing} 处附件引用{preview.missing > 40 ? '（显示前 40 处）' : ''}
                      </summary>
                      <ol className="nt-asset-list">
                        {preview.missingFiles.map(({ path, line, target, reason }, i) => (
                          <li key={i}>
                            {path} 第 {line} 行 · {reason}「{target}」
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                </>
              ))}
            <p>
              导入后默认私密。同名文件会跳过。单篇最多 1 MB，一次可选 500 个文件，更多文件可用 ZIP
              分批导入，解压后每批最多 128 MB。
            </p>
          </>
        )}
        {kind === 'export' && (
          <>
            <p>将全部在用笔记以 Markdown 原文导出，包括私密笔记和库内附件。</p>
            <p>压缩包不包含回收站正文、权限设置或历史版本。请妥善存放。</p>
          </>
        )}
        {kind === 'report' && (
          <>
            <strong>
              导入 {d.imported} 篇笔记和 {d.attachments} 个附件，跳过 {d.skipped} 项。
            </strong>
            <p>
              <LockKeyhole size={13} /> 导入的笔记已设为私密。可以选择需要授权的笔记。
            </p>
            {d.importedIds?.length > 0 && (
              <button type="button" className="nt-secondary" onClick={() => submit({ manage: true })}>
                管理本次导入的权限
              </button>
            )}
            {d.issues?.length > 0 && (
              <details>
                <summary>查看跳过原因{d.skipped > d.issues.length ? '（前 40 项）' : ''}</summary>
                {d.issues.map((r, i) => (
                  <p key={i}>
                    {r.path} · {r.reason}
                  </p>
                ))}
              </details>
            )}
          </>
        )}
        {kind === 'help' && (
          <>
            <strong>记录与连接</strong>
            <p>
              输入 <code>[[笔记名]]</code> 或 <code>[[目录/标题#章节|别名]]</code>。编辑时按住 ⌘ 或 Ctrl
              点击链接，预览时直接点击。以 ! 开头可引用原文或图片。
            </p>
            <p>
              输入 <code>#项目/进展</code> 添加标签。输入 <code>- [ ] 发周报</code>{' '}
              后可在大纲或预览里勾选或转为待办。
            </p>
            <p>
              在「模板」文件夹创建笔记，新建时即可选用。模板支持 <code>{'{{date}}'}</code>、
              <code>{'{{time}}'}</code> 和 <code>{'{{title}}'}</code>。
            </p>
            <strong>全屏与专注写作</strong>
            <p>
              「应用内全屏」隐藏 SoulStack 导航，「窗口全屏」让整个窗口占满屏幕，两项可以同时使用。
              「专注写作」只保留正文，按 Esc 或把鼠标移到右上角即可退出，原来的布局会恢复。
            </p>
            <strong>快捷键</strong>
            <p>
              ⌘ S 保存　⌘ E 编辑 / 预览　⌘ F 文内查找　⌘ K 全局搜索　⌘ B 加粗　⌘ I 斜体　⌘ ⇧ X
              清单。其他平台用 Ctrl 代替 ⌘。
            </p>
            <strong>在对话中使用</strong>
            <p>
              <code>/笔记 关键词</code> 和 <code>/读笔记 完整路径</code> 在本机执行。输入{' '}
              <code>/问笔记 [[读书]] 有哪些关键观点</code> 请模型结合笔记回答。
            </p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {submitLabels[kind] && (
          <div className="nt-actions">
            {canRemove && (
              <button
                className="nt-danger"
                type="button"
                disabled={busy}
                onClick={() => submit({ remove: true })}
              >
                删除空文件夹
              </button>
            )}
            {kind !== 'report' && (
              <button type="button" className="nt-secondary" disabled={busy} onClick={close}>
                取消
              </button>
            )}
            <button
              className={'nt-primary' + (['purge', 'discard'].includes(kind) ? ' nt-red' : '')}
              type="submit"
              disabled={busy || !canSubmit}
            >
              {busy ? '处理中…' : submitLabels[kind]}
            </button>
          </div>
        )}
      </form>
    </NoteDialog>
  )
}
