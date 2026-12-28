import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  Check,
  ChevronRight,
  CircleCheck,
  CircleAlert,
  ClipboardPaste,
  FolderOpen,
  Images,
  Link2,
  ListVideo,
  MonitorPlay,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import { Busy, useStack } from './common'
import { Modal, PageShell } from './page-shell'
import { LiquidTabs } from './liquid'
import { mediaDefaults, sourceMode, sourceUrl, xHost, xSources } from '../shared/media-downloads.mjs'
import { ArchiveToggle, Form, GalleryOptions, SharedOptions, VideoOptions } from './media/options'
import { apiMedia, bytes, JobDetails, Queue } from './media/queue'
import './media-downloads.css'

function Probe({ result, o, patch }) {
  const [all, setAll] = useState(false)
  const list = result.formats.filter((f) => (o.type === 'audio' ? f.acodec !== 'none' : f.vcodec !== 'none'))
  const subs = result.subtitles.slice(0, 10).join('、')
  return (
    <div className="md-probe">
      <div className="md-probe-heading">
        <MonitorPlay size={17} />
        <b>{result.title}</b>
        <span>{result.live ? '直播' : result.duration ? Math.round(result.duration) + ' 秒' : ''}</span>
      </div>
      <p>
        {result.playlist ? '展示第一项的格式。' : ''}
        {list.length} 种可用格式
        {subs ? '，字幕 ' + subs : ''}
        {result.automatic.length ? '，另有自动字幕' : ''}
      </p>
      <div className="md-formats">
        {(all ? list : list.slice(0, 4)).map((f) => {
          const id = f.format_id
          const resolution = f.height
            ? f.width
              ? f.width + ' × ' + f.height
              : f.height + 'p'
            : f.vcodec === 'none'
              ? '纯音频'
              : f.ext?.toUpperCase() || id
          const codecs = [f.vcodec !== 'none' ? f.vcodec : '', f.acodec !== 'none' ? f.acodec : ''].filter(
            Boolean,
          )
          const size = f.filesize || f.filesize_approx
          return (
            <button
              type="button"
              key={id}
              aria-pressed={o.formatId === id}
              onClick={() => patch({ formatId: o.formatId === id ? '' : id })}
            >
              <span>
                <strong>{resolution}</strong>
                {f.fps ? ' · ' + f.fps + ' fps' : ''} {f.height && f.ext?.toUpperCase()}
                <small>
                  {[codecs.join(' + '), f.acodec === 'none' ? '自动配音轨' : '', f.language, '#' + id]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <small>{size ? bytes(size) : f.tbr ? Math.round(f.tbr) + ' kbps' : '大小未知'}</small>
              {o.formatId === id ? <Check size={16} /> : <ChevronRight size={15} />}
            </button>
          )
        })}
      </div>
      {list.length > 4 && (
        <button className="md-inline" type="button" onClick={() => setAll(!all)}>
          {all ? '收起格式' : '查看全部 ' + list.length + ' 种格式'}
        </button>
      )}
      {o.formatId && (
        <button type="button" className="md-inline" onClick={() => patch({ formatId: '' })}>
          恢复自动选择
        </button>
      )}
    </div>
  )
}

function Environment({ tools, check, busy, onClose }) {
  const [installing, setInstalling] = useState(false)
  const [failure, setFailure] = useState('')
  async function setup() {
    setFailure('')
    setInstalling(true)
    try {
      await apiMedia('tools', { op: 'install-downloaders' })
      await check()
    } catch (error) {
      setFailure(error.message)
    } finally {
      setInstalling(false)
    }
  }
  return (
    <Modal
      title="运行环境"
      subtitle="下载和处理都在这台电脑上进行"
      className="narrow md-details"
      onClose={onClose}
    >
      <div className="md-detail-body">
        {Object.entries({
          python: 'Python',
          ytdlp: 'yt-dlp',
          gallery: 'gallery-dl',
          ffmpeg: 'FFmpeg',
          ffprobe: 'FFprobe',
        }).map(([key, name]) => (
          <div className="md-version" key={key}>
            {tools?.versions[key] ? <CircleCheck size={17} /> : <CircleAlert size={17} />}
            <strong>{name}</strong>
            <span>{tools?.versions[key] || '未就绪'}</span>
          </div>
        ))}
        <p className="md-path">默认下载目录　{tools?.directory}</p>
        {tools?.canSetup && (
          <>
            <p>
              使用 Python 3.10 或更新版本，从 PyPI 下载 yt-dlp、gallery-dl 和相关依赖，安装到 SoulStack
              独立环境。此操作需要联网，可能耗时几分钟。
            </p>
            <button type="button" className="primary" onClick={setup} disabled={busy || installing}>
              {installing ? <Busy /> : <ArrowDownToLine size={16} />}
              {installing ? '正在安装下载器' : '安装下载器'}
            </button>
          </>
        )}
        {tools && !tools.canSetup && !tools.versions.python && (
          <p className="md-error">请在自定义 Python 环境中安装 yt-dlp、gallery-dl 和 PySocks。</p>
        )}
        {tools && (!tools.versions.ffmpeg || !tools.versions.ffprobe) && (
          <p className="md-error">
            请安装 FFmpeg 和 FFprobe。使用 Homebrew 时可执行 <code>brew install ffmpeg</code>，然后重新检查。
          </p>
        )}
        {failure && (
          <p className="md-error" role="alert">
            {failure}
          </p>
        )}
        <button type="button" className="outline" onClick={check} disabled={busy || installing}>
          <RefreshCw size={15} />
          重新检查
        </button>
        <h3>如何选择下载方式</h3>
        <p>
          影音下载适合单条、多视频帖、播放列表、直播和
          Spaces。先解析画质可以查看来源提供的编码、帧率和音轨，选中分离的视频流后会自动匹配音轨。
        </p>
        <p>
          批量归档可保存图文、主页、收藏夹和搜索结果。X 图片优先原图，视频可由 gallery-dl
          直接保存最高码率版本，或交给 yt-dlp 处理。页面是否可读、历史深度和限流时间由站点决定。
        </p>
        <p>
          <ShieldCheck size={15} />{' '}
          任务来源和翻页游标在本机加密保存。启用浏览器登录后，重试和同步也会使用该浏览器。退出桌面版时若本机服务一并停止，可以在重新启动后手动续传。
        </p>
      </div>
    </Modal>
  )
}

function requestSpec(form) {
  const o = { ...form }
  for (const key of [
    'height',
    'fps',
    'delay',
    'rate',
    'retries',
    'threads',
    'minWidth',
    'minHeight',
    'stopAfter',
    'limit',
  ]) {
    if (o[key] === '') o[key] = mediaDefaults[key]
  }
  if (o.mode === 'gallery') {
    o.formatId = ''
    if (o.kind === 'text') o.textPosts = true
  } else {
    o.cursor = ''
    if (o.subs === 'none' || o.type === 'audio') o.embedSubs = false
  }
  return o
}

export function MediaDownloadsPage() {
  const { toast } = useStack()
  const [o, setOptions] = useState({ ...mediaDefaults })
  const [tools, setTools] = useState(null)
  const [checking, setChecking] = useState(false)
  const [panel, setPanel] = useState('')
  const [state, setState] = useState(null)
  const [queueError, setQueueError] = useState('')
  const [error, setError] = useState('')
  const [probe, setProbe] = useState(null)
  const [probing, setProbing] = useState(false)
  const [busy, setBusy] = useState('')
  const [sending, setSending] = useState(false)
  const lockedMode = useRef(false)
  const autoType = useRef(false)
  const resetVersion = useRef(0)
  const request = useRef(null)
  const poll = useRef(null)
  const generation = useRef(0)
  const form = useRef(null)
  const source = useRef(null)
  const gallery = o.mode === 'gallery'
  const bookmark = o.source === 'bookmarks'
  const lines = o.input
    .trim()
    .split(/\r?\n/)
    .filter((s) => s.trim())
  const count = bookmark ? 1 : lines.length
  const resolved = sourceUrl(o.source, lines[0] || '')
  let isX = o.source !== 'link'
  try {
    isX = xHost(new URL(resolved).hostname)
  } catch {}

  async function checkTools(refresh = false) {
    setChecking(true)
    try {
      setTools(await apiMedia('tools' + (refresh ? '?refresh=1' : '')))
    } catch (e) {
      setError(e.message)
    } finally {
      setChecking(false)
    }
  }

  const load = useCallback(async (before = '') => {
    const version = ++generation.current
    clearTimeout(poll.current)
    let delay = 6500
    try {
      const data = await apiMedia('state' + (before ? '?before=' + encodeURIComponent(before) : ''))
      if (version !== generation.current) return
      setQueueError('')
      setState((prev) => {
        if (!prev) return data
        const finished = (job) => job.status !== 'running' && job.status !== 'queued'
        const existing = prev.jobs.filter(finished)
        if (before)
          return {
            ...data,
            jobs: [...data.jobs.filter((job) => !finished(job)), ...existing, ...data.jobs.filter(finished)],
          }
        if (existing.length <= 50 || !data.next) return data
        const keep = existing.filter((job) => BigInt(job.ordinal) < BigInt(data.next))
        return keep.length ? { ...data, jobs: [...data.jobs, ...keep], next: prev.next } : data
      })
      if (data.running || data.queued) delay = 1100
    } catch (e) {
      if (version === generation.current) setQueueError(e.message)
    } finally {
      if (version === generation.current) poll.current = setTimeout(() => load(), delay)
    }
  }, [])
  useEffect(() => {
    load()
    checkTools()
    return () => {
      generation.current++
      clearTimeout(poll.current)
      request.current?.abort()
    }
  }, [load])

  function clearProbe() {
    request.current?.abort()
    request.current = null
    setProbing(false)
    setProbe(null)
  }
  function patch(values) {
    if ('type' in values) autoType.current = false
    if (['input', 'source', 'browser', 'direct', 'proxy', 'mode', 'playlist'].some((key) => key in values)) {
      clearProbe()
      values = { ...values, formatId: '' }
    }
    setOptions((prev) => ({ ...prev, ...values }))
    setError('')
  }
  function switchMode(mode, extra = {}) {
    lockedMode.current = true
    if (mode === o.mode) return
    patch({
      mode,
      source: 'link',
      template: '',
      cursor: '',
      input: o.source === 'link' ? o.input : resolved,
      ...extra,
    })
  }
  function readInput(value) {
    const next = { input: value }
    let suggestedType = false
    if (!lockedMode.current && o.source === 'link' && value.trim()) {
      const first = value.trim().split(/\r?\n/)[0]
      if (/^https?:\/\//i.test(first)) {
        const mode = sourceMode(first)
        if (mode !== o.mode) Object.assign(next, { mode, template: '' })
        if (/^https?:\/\/(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com\/i\/spaces\//i.test(first))
          next.type = 'audio'
        if (/^https?:\/\/(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com\/i\/broadcasts\//i.test(first))
          next.type = 'live'
        suggestedType = Boolean(next.type)
        if (!next.type && autoType.current) next.type = 'video'
      }
    }
    patch(next)
    if (suggestedType) autoType.current = true
  }
  function chooseSource(key) {
    lockedMode.current = true
    const clear = ['search', 'bookmarks'].includes(o.source) || ['search', 'bookmarks'].includes(key)
    patch({ source: key, cursor: '', input: clear ? '' : key === 'link' ? resolved : o.input })
    if (key === 'bookmarks') showSection('network')
  }
  function showSection(key) {
    requestAnimationFrame(() => {
      const fold = form.current?.querySelector('[data-section="' + key + '"]')
      if (fold) fold.open = true
    })
  }
  function reset(next = {}) {
    clearProbe()
    resetVersion.current++
    autoType.current = false
    setOptions({ ...mediaDefaults, ...next })
    setError('')
    form.current?.querySelectorAll('details[open]').forEach((d) => (d.open = false))
    lockedMode.current = !!next.mode
  }
  function preset(key) {
    const common = { input: o.source === 'link' ? o.input : '', mode: 'video' }
    if (key === 'clip') {
      reset(common)
      showSection('clip')
    }
    if (key === 'audio') reset({ ...common, type: 'audio' })
    if (key === 'x') reset({ mode: 'gallery', source: 'media', txt: true })
    if (key === 'bookmarks') {
      reset({ mode: 'gallery', source: 'bookmarks' })
      showSection('network')
    }
    requestAnimationFrame(() => {
      source.current?.focus()
      form.current?.scrollIntoView({ block: 'nearest' })
    })
  }
  async function inspect() {
    if (probing) {
      clearProbe()
      return
    }
    const controller = new AbortController()
    request.current = controller
    setError('')
    setProbing(true)
    try {
      const result = await apiMedia('probe', requestSpec(o), { signal: controller.signal })
      if (request.current === controller) setProbe(result)
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message)
    } finally {
      if (request.current === controller) setProbing(false)
    }
  }
  async function submit(e) {
    e.preventDefault()
    if (sending) return
    setError('')
    if (!count) {
      setError('请先填写来源。')
      source.current?.focus()
      return
    }
    setSending(true)
    try {
      const { ids } = await apiMedia('jobs', requestSpec(o))
      toast('已加入 ' + ids.length + ' 个下载任务')
      clearProbe()
      setOptions((prev) => ({ ...prev, input: '', formatId: '', cursor: '', browser: '' }))
      load()
    } catch (e) {
      setError(e.message)
    } finally {
      setSending(false)
    }
  }
  async function act(job, op, path) {
    if (busy) return
    setBusy(job?.id || 'directory')
    try {
      const result = await apiMedia(job ? 'jobs/' + job.id : 'reveal', { op, path })
      if (op === 'reuse') {
        reset(result.options)
        setPanel('')
        toast('已载入来源和设置，可编辑后再次下载')
        requestAnimationFrame(() => form.current?.scrollIntoView({ block: 'nearest' }))
      } else if (op === 'sync' || op === 'resume') {
        setPanel('')
        toast('已加入下载队列')
      } else if (op === 'forget') {
        setPanel('')
        setState(null)
        toast('任务记录已移除，文件和去重索引已保留')
      }
      if (op !== 'reveal') load()
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy('')
    }
  }
  const inputLabel =
    o.source === 'search' ? 'X 搜索关键词' : o.source === 'link' ? '媒体链接' : 'X 用户名或主页链接'
  return (
    <div className="md-page" data-testid="media-downloads-workbench">
      <PageShell
        title="媒体下载与归档"
        onBack={() => {
          location.hash = 'modules'
        }}
        backLabel="扩展中心"
        headerActions={
          <>
            <button type="button" className="md-tools" onClick={() => setPanel('tools')}>
              {checking ? <Busy /> : tools?.ready ? <CircleCheck size={15} /> : <CircleAlert size={15} />}
              {checking ? '检查组件' : tools?.ready ? '组件就绪' : '检查环境'}
            </button>
            <button type="button" className="outline" onClick={() => act(null, 'reveal')}>
              <FolderOpen size={16} />
              打开下载目录
            </button>
          </>
        }
      >
        <div className="md-layout">
          <Form.Provider value={{ o, patch, tools }}>
            <form
              ref={form}
              className="md-compose"
              onSubmit={submit}
              autoComplete="off"
              onInvalidCapture={(e) => {
                const fold = e.target.closest('details')
                if (fold) fold.open = true
              }}
            >
              <div className="md-top">
                <LiquidTabs className="md-modes" aria-label="下载模式">
                  <button type="button" aria-pressed={!gallery} onClick={() => switchMode('video')}>
                    <ListVideo size={18} />
                    影音下载
                  </button>
                  <button type="button" aria-pressed={gallery} onClick={() => switchMode('gallery')}>
                    <Images size={18} />
                    批量归档
                  </button>
                </LiquidTabs>
                <button className="md-reset" type="button" onClick={() => reset()}>
                  重置
                </button>
              </div>
              {gallery && (
                <div className="md-xline">
                  <label className="md-field">
                    <span>来源</span>
                    <select name="source" value={o.source} onChange={(e) => chooseSource(e.target.value)}>
                      {Object.entries(xSources).map(([key, title]) => (
                        <option key={key} value={key}>
                          {key === 'link' ? '任意支持的链接' : 'X / ' + title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    {o.source === 'link'
                      ? '支持主页、单帖、相册、收藏夹、标签及搜索结果。'
                      : o.source === 'search'
                        ? '支持 X 搜索语法，每行一个查询。'
                        : bookmark
                          ? '仅访问所选浏览器中当前账号的书签。'
                          : '可输入 @用户名，每行一个。'}
                  </p>
                </div>
              )}
              <div className="md-link-box">
                <Link2 size={18} aria-hidden="true" />
                {bookmark ? (
                  <div className="md-bookmarks">{resolved}</div>
                ) : (
                  <textarea
                    ref={source}
                    name="input"
                    aria-label={inputLabel}
                    spellCheck={false}
                    autoCapitalize="off"
                    rows={2}
                    onChange={(e) => readInput(e.target.value)}
                    value={o.input}
                    placeholder={
                      o.source === 'search'
                        ? '例如 旅行 filter:images'
                        : o.source !== 'link'
                          ? '@用户名 或 https://x.com/用户名'
                          : gallery
                            ? '粘贴主页、相册或帖子链接，每行一个'
                            : '粘贴视频、音频或直播链接，每行一个'
                    }
                  />
                )}
                {o.input && (
                  <button
                    type="button"
                    className="md-clear"
                    aria-label="清空输入"
                    onClick={() => patch({ input: '' })}
                  >
                    <X size={15} />
                  </button>
                )}
                <div className="md-input-footer">
                  {!bookmark && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const text = await navigator.clipboard.readText()
                          if (text) readInput(o.input ? o.input.trimEnd() + '\n' + text : text)
                        } catch {
                          source.current?.focus()
                          toast('请在输入框内粘贴链接')
                        }
                      }}
                    >
                      <ClipboardPaste size={14} />
                      粘贴
                    </button>
                  )}
                  <span>
                    {count
                      ? count + ' 个来源'
                      : gallery
                        ? o.videoEngine === 'ytdl'
                          ? 'gallery-dl + yt-dlp'
                          : 'gallery-dl'
                        : 'yt-dlp + FFmpeg'}
                  </span>
                  {!gallery && (
                    <button
                      type="button"
                      disabled={count !== 1 || sending || !tools?.ready}
                      className="md-inline"
                      onClick={inspect}
                    >
                      {probing ? <Busy /> : <Search size={14} />}
                      {probing ? '取消解析' : '解析画质'}
                    </button>
                  )}
                </div>
              </div>
              {gallery && o.source !== 'link' && !bookmark && resolved && (
                <p className="md-path md-hint">{resolved}</p>
              )}
              {isX && !o.browser && (
                <p className="md-hint md-xhint">
                  X 的书签、搜索和受限页面通常需要登录。
                  <button
                    type="button"
                    className="md-inline"
                    onClick={() => {
                      showSection('network')
                      requestAnimationFrame(() => form.current?.elements.browser?.focus())
                    }}
                  >
                    选择浏览器
                  </button>
                </p>
              )}
              {!gallery && probe && <Probe result={probe} o={o} patch={patch} />}
              {!gallery && o.formatId && !probe && (
                <button className="md-inline" type="button" onClick={() => patch({ formatId: '' })}>
                  已指定格式 {o.formatId}，点此清除
                </button>
              )}
              {gallery ? <GalleryOptions /> : <VideoOptions />}
              <SharedOptions key={o.mode + resetVersion.current} />
              {error && (
                <p role="alert" className="md-error">
                  {error}
                </p>
              )}
              {tools && !tools.ready && (
                <button type="button" className="md-error" onClick={() => setPanel('tools')}>
                  运行环境未就绪，查看安装方法 <ChevronRight size={14} />
                </button>
              )}
              <div className="md-submit">
                <ArchiveToggle />
                <button disabled={sending || probing || !tools?.ready} type="submit" className="primary">
                  {sending ? <Busy /> : <ArrowDownToLine size={17} />}
                  {sending
                    ? '加入队列中'
                    : count > 1
                      ? '加入 ' + count + ' 个任务'
                      : gallery
                        ? '开始归档'
                        : o.type === 'live'
                          ? '开始录制'
                          : '开始下载'}
                </button>
              </div>
            </form>
          </Form.Provider>
          <Queue
            state={state}
            error={queueError}
            refresh={() => load()}
            more={() => load(state.next)}
            act={act}
            busy={busy}
            preset={preset}
            open={setPanel}
          />
        </div>
      </PageShell>
      {panel === 'tools' ? (
        <Environment
          tools={tools}
          busy={checking}
          check={() => checkTools(true)}
          onClose={() => setPanel('')}
        />
      ) : (
        panel && (
          <JobDetails
            id={panel}
            act={act}
            busy={busy}
            close={() => setPanel('')}
            directory={tools?.directory}
          />
        )
      )}
    </div>
  )
}
