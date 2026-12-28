import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  CheckCheck,
  ChevronRight,
  Heart,
  ListPlus,
  LoaderCircle,
  Music2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import './music-playlists.css'

const kinds = { liked: '我喜欢', created: '自建', collected: '收藏' }
const countLabel = (item) => (item.count == null ? '' : item.count + ' 首')

function ShelfArt({ list, cover: Cover }) {
  return (
    <span className={'mp-sleeve is-' + list.kind} aria-hidden="true">
      <span>
        {list.kind === 'liked' ? <Heart size={20} fill="currentColor" /> : <Music2 size={19} />}
        {list.artworkUrl && <Cover src={list.artworkUrl} />}
      </span>
    </span>
  )
}

function Status({ library, savedOnly }) {
  const { progress, failure, notice, libraryError } = library
  return (
    <>
      {progress && (
        <div className="mp-shelf-status" role="status">
          <LoaderCircle className="mp-qr-spinner" size={15} />
          <span>
            正在导入 {progress.position}/{progress.total} · {progress.title}
          </span>
          <button type="button" onClick={library.stop}>
            停止
          </button>
        </div>
      )}
      {libraryError && (
        <div className="mp-shelf-status is-error" role="alert">
          <span>未能恢复已导入歌单。{libraryError}</span>
          <button type="button" onClick={library.restore}>
            重试
          </button>
        </div>
      )}
      {(failure || notice) && (
        <div className={'mp-shelf-status' + (failure ? ' is-error' : '')} role={failure ? 'alert' : 'status'}>
          <span>{[notice, failure].filter(Boolean).join('。')}</span>
          {failure && !library.lists.length && !savedOnly && (
            <button type="button" onClick={() => library.load()}>
              重试
            </button>
          )}
          <button type="button" aria-label="关闭歌单提示" onClick={library.clear}>
            <X size={15} />
          </button>
        </div>
      )}
    </>
  )
}

function PlaylistDetails({ library, item, savedOnly, onBack, onPlayAll, onQueueAll, cover, renderTrack }) {
  const local = library.saved.find((entry) => entry.id === item.id)
  const remote = library.lists.find((entry) => entry.id === item.id)
  const [details, setDetails] = useState(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [confirm, setConfirm] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [limit, setLimit] = useState(60)
  const [queued, setQueued] = useState(false)
  const [filter, setFilter] = useState('')
  const [initialCopy] = useState(local)
  const list = savedOnly || (local && local !== initialCopy) ? local : details
  const busy = library.progress || library.restoring || removing || confirm
  useEffect(() => {
    if (savedOnly) return
    const controller = new AbortController()
    setError('')
    library
      .preview(item.id, controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setDetails(list)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => controller.abort()
  }, [item.id, savedOnly, retry])

  const tracks = list?.tracks || []
  const text = filter.trim().toLowerCase()
  const visible = text
    ? tracks.filter((song) => [song.title, song.artist, song.album].join(' ').toLowerCase().includes(text))
    : tracks
  return (
    <>
      <div className="mp-shelf-back">
        <button type="button" onClick={onBack}>
          <ArrowLeft size={16} /> 返回歌单
        </button>
        {local && (
          <button type="button" disabled={Boolean(busy)} onClick={() => setConfirm(true)}>
            <Trash2 size={14} /> 移除本机歌单
          </button>
        )}
      </div>
      {confirm && (
        <div className="mp-shelf-status" role="group" aria-label="确认移除歌单">
          <span>只移除 Folia 里的这张歌单，QQ 音乐原歌单不变。</span>
          <button type="button" disabled={removing} onClick={() => setConfirm(false)}>
            取消
          </button>
          <button
            type="button"
            disabled={removing}
            onClick={async () => {
              setRemoving(true)
              if (await library.remove(item)) onBack()
              else setRemoving(false)
            }}
          >
            确认移除
          </button>
        </div>
      )}
      <div className="mp-shelf-info">
        <ShelfArt list={remote || local || item} cover={cover} />
        <div>
          <strong>{(list || item).title}</strong>
          <small>
            {[kinds[item.kind], countLabel(list || item), local && '已导入'].filter(Boolean).join(' · ')}
          </small>
        </div>
      </div>
      {error && (
        <div className="mp-shelf-status is-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            重试
          </button>
        </div>
      )}
      {!error && !list && (
        <div className="mp-shelf-pending" role="status">
          正在读取歌单曲目…
        </div>
      )}
      {list && (
        <>
          <div className="mp-shelf-actions">
            <button
              type="button"
              className="mp-primary-button"
              disabled={!tracks.length}
              onClick={() => onPlayAll(tracks)}
            >
              <Play size={14} fill="currentColor" /> 播放全部
            </button>
            <button
              type="button"
              className="mp-ghost-button"
              disabled={!tracks.length}
              onClick={() => {
                onQueueAll(tracks)
                setQueued(true)
              }}
            >
              {queued ? <Check size={15} /> : <ListPlus size={15} />} {queued ? '已加入队列' : '加入队列'}
            </button>
            {remote && (
              <button
                type="button"
                className="mp-ghost-button"
                disabled={Boolean(busy)}
                onClick={() => library.importLists([remote])}
              >
                {local ? <RefreshCw size={14} /> : <Plus size={15} />} {local ? '更新歌单' : '导入歌单'}
              </button>
            )}
          </div>
          {Boolean(list.unavailable) && (
            <p className="mp-shelf-hint">跳过 {list.unavailable} 首暂不可用的曲目。</p>
          )}
          {tracks.length > 12 && (
            <label className="mp-search">
              <Search size={15} />
              <input
                aria-label="搜索歌单内曲目"
                placeholder="在这张歌单里搜索"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value)
                  setLimit(60)
                }}
              />
            </label>
          )}
          {visible.slice(0, limit).map(renderTrack)}
          {!visible.length && (
            <p className="mp-shelf-hint">{tracks.length ? '没有匹配的曲目。' : '这张歌单还没有曲目。'}</p>
          )}
          {visible.length > limit && (
            <button type="button" className="mp-shelf-more" onClick={() => setLimit((n) => n + 100)}>
              显示更多曲目 · {limit} / {visible.length}
            </button>
          )}
        </>
      )}
    </>
  )
}

export function QQPlaylists({ library, savedOnly, openSaved, openQQ, query, ...props }) {
  const [item, setItem] = useState(null)
  const [group, setGroup] = useState('all')
  const [filter, setFilter] = useState('')
  const [searching, setSearching] = useState(false)
  const [selection, setSelection] = useState(null)
  const [limit, setLimit] = useState(24)
  const root = useRef(null)
  const saved = new Map(library.saved.map((list) => [list.id, list]))
  const remote = new Map(library.lists.map((list) => [list.id, list]))
  const lists = savedOnly ? library.saved : library.lists
  const text = (savedOnly ? query : filter).trim().toLowerCase()
  const visible = lists.filter((list) => {
    if (group !== 'all' && (list.kind === 'liked' ? 'created' : list.kind) !== group) return false
    return !text || list.title.toLowerCase().includes(text)
  })
  const allSelected = visible.length > 0 && visible.every((list) => selection?.has(list.id))
  const selecting = selection !== null
  const busy = Boolean(library.progress || library.restoring || library.loading)
  const change = (list) => {
    const next = new Set(selection)
    if (next.has(list.id)) next.delete(list.id)
    else next.add(list.id)
    setSelection(next)
  }
  function navigate(next, showCopy = false) {
    if (next) library.clear()
    setItem(next && { ...next, showCopy })
    requestAnimationFrame(() => {
      const el = root.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.top < 0 || rect.top > innerHeight * 0.55) el.scrollIntoView({ block: 'start' })
      el.querySelector('.mp-shelf-back button, .mp-shelf-heading')?.focus({ preventScroll: true })
    })
  }
  const created = lists.filter((list) => list.kind !== 'collected').length
  return (
    <section className="mp-shelf" ref={root} aria-label={savedOnly ? '已导入歌单' : 'QQ 音乐歌单'}>
      <Status library={library} savedOnly={savedOnly} />
      {item ? (
        <PlaylistDetails
          library={library}
          item={item}
          savedOnly={savedOnly || item.showCopy}
          onBack={() => navigate(null)}
          {...props}
        />
      ) : (
        <>
          <header className="mp-shelf-head">
            <div className="mp-shelf-heading" tabIndex={-1}>
              <h4>{savedOnly ? '已导入歌单' : '我的歌单'}</h4>
              <small>
                <i className="mp-live-dot" />
                QQ 音乐已连接
              </small>
            </div>
            <div>
              {savedOnly ? (
                <button type="button" onClick={openQQ}>
                  从 QQ 音乐导入 <ChevronRight size={15} />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy || selecting}
                    aria-label="刷新 QQ 音乐歌单"
                    title="刷新歌单"
                    onClick={() => library.load()}
                  >
                    <RefreshCw className={library.loading ? 'mp-qr-spinner' : ''} size={15} />
                  </button>
                  <button
                    type="button"
                    disabled={busy || !lists.length}
                    onClick={() => setSelection(selecting ? null : new Set())}
                  >
                    {selecting ? '取消选择' : '批量导入'}
                  </button>
                </>
              )}
            </div>
          </header>
          {!savedOnly && lists.length > 0 && (
            <div className="mp-shelf-filters" role="group" aria-label="歌单分类">
              {[
                ['all', '全部', lists.length],
                ['created', '自建', created],
                ['collected', '收藏', lists.length - created],
              ].map(([id, label, n]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={group === id}
                  onClick={() => {
                    setGroup(id)
                    setLimit(24)
                  }}
                >
                  {label} <span>{n}</span>
                </button>
              ))}
              {saved.size > 0 && !selecting && (
                <button type="button" onClick={openSaved}>
                  已导入 <span>{saved.size}</span>
                </button>
              )}
              <button
                type="button"
                aria-label="筛选歌单名称"
                aria-pressed={searching}
                onClick={() => {
                  setSearching(!searching)
                  setFilter('')
                  setLimit(24)
                }}
              >
                <Search size={15} />
              </button>
            </div>
          )}
          {searching && (
            <label className="mp-search">
              <Search size={15} />
              <input
                autoFocus
                aria-label="搜索歌单名称"
                placeholder="搜索歌单名称"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value)
                  setLimit(24)
                }}
              />
            </label>
          )}
          {selecting && (
            <div className="mp-shelf-selection">
              <button
                type="button"
                disabled={!visible.length}
                onClick={() => {
                  const next = new Set(selection)
                  for (const list of visible) {
                    if (allSelected) next.delete(list.id)
                    else next.add(list.id)
                  }
                  setSelection(next)
                }}
              >
                <CheckCheck size={16} /> {allSelected ? '取消全选' : '全选'} {visible.length}
              </button>
              <button
                type="button"
                className="mp-primary-button"
                disabled={!selection.size || busy}
                onClick={() => {
                  const chosen = lists.filter((list) => selection.has(list.id))
                  setSelection(null)
                  navigate(null)
                  void library.importLists(chosen)
                }}
              >
                导入 {selection.size} 张
              </button>
            </div>
          )}
          {visible.slice(0, limit).map((list) => {
            const imported = saved.has(list.id)
            const checked = selection?.has(list.id)
            const description = [list.kind === 'liked' ? '自建' : kinds[list.kind], countLabel(list)]
              .filter(Boolean)
              .join(' · ')
            return (
              <article key={list.id} className={'mp-shelf-row' + (checked ? ' is-checked' : '')}>
                <button
                  type="button"
                  className="mp-shelf-open"
                  aria-label={(selecting ? '选择歌单 ' : '查看歌单 ') + list.title + ' ' + description}
                  aria-pressed={selecting ? checked : undefined}
                  onClick={() => (selecting ? change(list) : navigate(list))}
                >
                  {selecting && <span className="mp-shelf-check">{checked && <Check size={14} />}</span>}
                  <ShelfArt
                    list={remote.get(list.id)?.artworkUrl ? remote.get(list.id) : list}
                    cover={props.cover}
                  />
                  <span className="mp-shelf-name">
                    <strong>{list.title}</strong>
                    <small>{description}</small>
                  </span>
                  {savedOnly && <ChevronRight size={17} />}
                </button>
                {!selecting &&
                  !savedOnly &&
                  (imported ? (
                    <button
                      type="button"
                      className="mp-shelf-import is-saved"
                      aria-label={'查看已导入的歌单 ' + list.title}
                      onClick={() => navigate(list, true)}
                    >
                      <Check size={15} /> 已导入
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="mp-shelf-import"
                      aria-label={'导入歌单 ' + list.title}
                      disabled={busy}
                      onClick={() => library.importLists([list])}
                    >
                      <Plus size={15} /> 导入
                    </button>
                  ))}
              </article>
            )
          })}
          {library.loading && !savedOnly && (
            <p className="mp-shelf-pending" role="status">
              正在读取 QQ 音乐歌单…
            </p>
          )}
          {!library.loading &&
            !library.restoring &&
            library.started &&
            !visible.length &&
            !library.failure && (
              <p className="mp-shelf-hint">
                {text || group !== 'all'
                  ? '没有匹配的歌单。'
                  : savedOnly
                    ? '还没有导入歌单，可以从 QQ 音乐选择。'
                    : 'QQ 音乐没有返回歌单，请刷新后重试。'}
              </p>
            )}
          {visible.length > limit ? (
            <button type="button" className="mp-shelf-more" onClick={() => setLimit((n) => n + 48)}>
              显示更多歌单 · {limit} / {visible.length}
            </button>
          ) : (
            !savedOnly &&
            library.nextOffset && (
              <button
                type="button"
                disabled={busy}
                className="mp-shelf-more"
                onClick={() => library.load(library.nextOffset)}
              >
                继续读取 QQ 音乐歌单
              </button>
            )
          )}
          {!savedOnly && library.incomplete && (
            <p className="mp-shelf-hint">QQ 音乐只返回了部分歌单，请稍后刷新。</p>
          )}
          <p className="mp-shelf-hint">只保存歌单和曲目信息。播放时使用当前 QQ 音乐账号的权限。</p>
        </>
      )}
    </section>
  )
}
