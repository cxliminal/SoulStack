import React, { useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Clapperboard,
  ClipboardCopy,
  Copy,
  Download,
  FileVideo,
  Film,
  Folder,
  FolderOpen,
  ListVideo,
  Play,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  WandSparkles,
} from 'lucide-react'
import { api, Busy, formatDate, go, useStack } from './common'
import { Modal, PageShell } from './page-shell'
import { LiquidTabs } from './liquid'
import { encodingInput, setEncodingInput } from './encoder-handoff.mjs'
import './video-encoder.css'

const defaults = { preset: 'clean', codec: 'force_h264', hwaccel: 'none', workers: 1, fps: '', seed: '' }
const codecs = {
  force_h264: 'H.264 · 兼容优先',
  force_hevc: 'H.265 · HEVC',
  auto_switch: '自动切换 H.264 / H.265',
}
const devices = { none: 'CPU 软编码', videotoolbox: 'Apple VideoToolbox', nvenc: 'NVIDIA NVENC' }
const statuses = {
  queued: '排队中',
  running: '编码中',
  done: '已完成',
  partial: '部分失败',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}
const active = (job) => ['running', 'queued'].includes(job.status)
const basename = (path) => path?.split('/').filter(Boolean).at(-1) || path
const request = (body, signal) => api('video-encoder', body, { signal })

// Keep polling independent of form edits. A manual refresh or a route change
// cancels the previous read, never a running encode.
function useQueue() {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [cycle, setCycle] = useState({ force: false })
  const [checking, setChecking] = useState(false)
  const refresh = () => setCycle({ force: false })
  const recheck = () => {
    setChecking(true)
    setCycle({ force: true })
  }
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer
    async function load(force = false) {
      try {
        const next = await api(force ? 'video-encoder?refresh=1' : 'video-encoder', undefined, { signal })
        if (signal.aborted) return
        setState(next)
        setError('')
        timer = setTimeout(load, next.jobs.some(active) ? 1300 : next.environment.ready ? 20000 : 6000)
      } catch (e) {
        if (signal.aborted) return
        setError(e.message)
        timer = setTimeout(load, 6000)
      } finally {
        if (!signal.aborted) setChecking(false)
      }
    }
    load(cycle.force)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      controller.abort()
      window.removeEventListener('focus', refresh)
    }
  }, [cycle])
  return { state, error, refresh, recheck, checking: checking || (!state && !error) }
}

function Status({ job }) {
  const dry = job.options.dry_run
  const title =
    dry && job.status === 'done'
      ? '预演完成'
      : dry && job.status === 'running'
        ? '预演中'
        : statuses[job.status]
  return (
    <span className={'ve-status ve-' + job.status}>
      {job.status === 'running' ? (
        <Busy />
      ) : job.status === 'done' ? (
        <CheckCircle2 size={15} />
      ) : job.error ? (
        <CircleAlert size={15} />
      ) : null}
      {title}
    </span>
  )
}

function Job({ job, busy, act, open, reuse }) {
  const [removing, setRemoving] = useState(false)
  const { options, total, processed } = job
  return (
    <article className="ve-job" data-testid="encoder-job" data-status={job.status}>
      <div className="ve-row">
        <strong title={job.input}>{basename(job.input)}</strong>
        <Status job={job} />
      </div>
      <p>
        {[
          formatDate(job.createdAt, true).slice(5),
          options.preset === 'clean' ? '纯重编码' : '轻度去重',
          codecs[options.codec]?.split(' ')[0],
          options.dry_run ? '预演' : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {job.status === 'running' && (
        <progress aria-label="处理进度" value={total ? processed : undefined} max={total || 1} />
      )}
      {!!total && (
        <p>
          已处理 {processed} / {total} 个文件{job.failed ? ' · ' + job.failed + ' 个失败' : ''}
        </p>
      )}
      {job.error && <p className="ve-error">{job.error}</p>}
      <div className="ve-actions">
        <button onClick={() => open(job.id)}>
          <ListVideo size={15} />
          查看报告
        </button>
        {active(job) ? (
          <button disabled={busy} onClick={() => act('cancel', job.id)}>
            <Square size={13} />
            取消任务
          </button>
        ) : (
          <>
            {!options.dry_run && !!job.succeeded && (
              <button disabled={busy} onClick={() => act('open', job.id)}>
                <FolderOpen size={15} />
                打开目录
              </button>
            )}
            {job.status !== 'done' && (
              <button disabled={busy} onClick={() => act('retry', job.id)}>
                <RotateCw size={15} />
                重试
              </button>
            )}
            <button disabled={busy} onClick={() => reuse(job)}>
              <Copy size={14} />
              复用设置
            </button>
            <button
              className="ve-remove"
              aria-label="移除记录"
              title="移除记录"
              aria-expanded={removing}
              disabled={busy}
              onClick={() => setRemoving(!removing)}
            >
              <Trash2 size={15} />
            </button>
          </>
        )}
      </div>
      {removing && (
        <div className="ve-actions ve-confirm">
          <span>移除此记录和报告？导出的视频会保留。</span>
          <button disabled={busy} onClick={() => setRemoving(false)}>
            取消
          </button>
          <button className="ve-error" disabled={busy} onClick={() => act('remove', job.id)}>
            确认移除
          </button>
        </div>
      )}
    </article>
  )
}

function size(bytes) {
  if (bytes == null) return '—'
  const unit = Math.min(4, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)))
  return (bytes / 1024 ** unit).toFixed(unit ? 2 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit]
}
const fields = [
  ['封装格式', (v) => v.format],
  ['编码', (v) => v.codec?.toUpperCase()],
  ['分辨率', (v) => (v.width && v.height ? v.width + ' × ' + v.height : null)],
  ['像素格式', (v) => v.pix_fmt],
  ['帧率', (v) => (v.fps ? +Number(v.fps).toFixed(3) + ' fps' : null)],
  ['码率', (v) => (v.bitrate ? Math.round(v.bitrate / 1000) + ' kbps' : null)],
  ['时长', (v) => (v.duration != null ? +Number(v.duration).toFixed(3) + ' 秒' : null)],
  [
    '音轨',
    (v) =>
      v.has_audio == null
        ? null
        : !v.has_audio
          ? '无音轨'
          : [v.audio_codec?.toUpperCase() || '有音轨', v.audio_rate && v.audio_rate + ' Hz']
              .filter(Boolean)
              .join(' · '),
  ],
  ['文件大小', (v) => size(v.size)],
  ['MD5', (v) => v.md5],
]
function Result({ entry }) {
  const { toast } = useStack()
  const { source, result, params, command } = entry
  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      toast('已复制 FFmpeg 命令')
    } catch {
      toast('请选中下方命令后手动复制')
    }
  }
  return (
    <div className="ve-body">
      <p>来源 · {entry.input}</p>
      {entry.output && (
        <p>
          {entry.status === 'ok' ? '输出' : '预计输出'} · {entry.output}
        </p>
      )}
      {entry.error && <p className="warning">{entry.error}</p>}
      {source && (
        <table>
          <thead>
            <tr>
              <th>属性</th>
              <th>原视频</th>
              {result && <th>新视频</th>}
            </tr>
          </thead>
          <tbody>
            {fields.map(([key, value]) => (
              <tr key={key}>
                <th>{key}</th>
                <td>{value(source) ?? '—'}</td>
                {result && <td>{value(result) ?? '—'}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {entry.status === 'ok' && (
        <p className={entry.metadata_clean ? '' : 'warning'}>
          {entry.metadata_clean ? '已清除源文件元数据' : '源文件元数据未通过清理检查'}
        </p>
      )}
      {params && Object.keys(params).length > 0 && (
        <details className="ve-params">
          <summary>
            编码参数
            <span>
              {[
                params.encoder,
                params.fps && params.fps + ' fps',
                params.gop && 'GOP ' + params.gop,
                params.crf != null && 'CRF ' + params.crf,
                params.speed && params.speed + '×',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <ChevronDown size={15} />
          </summary>
          <pre>{JSON.stringify(params, null, 2)}</pre>
        </details>
      )}
      {command && (
        <>
          <div className="ve-row">
            <b>FFmpeg 命令</b>
            <button className="link" onClick={copy}>
              <ClipboardCopy size={15} />
              复制命令
            </button>
          </div>
          <pre>{command}</pre>
        </>
      )}
    </div>
  )
}

function Report({ job, onClose }) {
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState('')
  const [rev, setRev] = useState(0)
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    request({ op: 'detail', id: job.id }, signal)
      .then((next) => {
        if (signal.aborted) return
        setDetail(next)
        setError('')
      })
      .catch((e) => {
        if (!signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [job.id, job.processed, job.status, rev])
  function download() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(detail, null, 2)], { type: 'application/json' }))
    link.download = 'SoulStack-视频编码-' + job.id + '.json'
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  const rows = detail?.results || []
  const results = filter ? rows.filter((r) => r.input.toLowerCase().includes(filter.toLowerCase())) : rows
  const current = selected === null ? results[0]?.input : selected
  return (
    <Modal
      title="处理报告"
      onClose={onClose}
      className="ve-report"
      headerActions={
        <button
          className="outline"
          onClick={download}
          disabled={
            !detail || !!error || detail.job.processed !== job.processed || detail.job.status !== job.status
          }
        >
          <Download size={16} />
          导出 JSON
        </button>
      }
    >
      <div className="ve-row">
        <h2>{basename(job.input)}</h2>
        <Status job={job} />
      </div>
      <p className="ve-caption">{job.options.dry_run ? '预演不写入视频' : '输出目录 · ' + job.output}</p>
      <p className="ve-caption">
        {job.options.preset === 'clean' ? '纯重编码' : '轻度去重'} · {codecs[job.options.codec]} ·{' '}
        {devices[job.options.hwaccel]}
        {job.total ? ' · 已处理 ' + job.processed + ' / ' + job.total + ' 个文件' : ''}
      </p>
      {job.error && <p className="warning">{job.error}</p>}
      {error && (
        <p className="warning" role="alert">
          {error}{' '}
          <button className="link" onClick={() => setRev(rev + 1)}>
            重新加载
          </button>
        </p>
      )}
      {!detail && !error && <Busy />}
      {rows.length > 1 && (
        <input
          type="search"
          value={filter}
          placeholder="搜索文件名或路径"
          aria-label="筛选报告"
          onChange={(e) => {
            setFilter(e.target.value)
            setSelected(null)
          }}
        />
      )}
      {detail && !results.length && (
        <p className="ve-caption">
          {filter ? '没有匹配的文件' : active(job) ? '等待首份文件报告…' : '没有文件报告'}
        </p>
      )}
      {results.map((entry) => {
        const open = current === entry.input
        return (
          <section className="ve-result" key={entry.input}>
            <button
              className="ve-row"
              aria-expanded={open}
              onClick={() => setSelected(open ? '' : entry.input)}
            >
              <strong title={entry.input}>{basename(entry.input)}</strong>
              <span className={entry.status === 'failed' ? 've-error' : ''}>
                {entry.status === 'failed' ? '失败' : entry.status === 'dry_run' ? '预演' : '完成'}
                {entry.elapsed != null && ' · ' + Number(entry.elapsed).toFixed(2) + ' 秒'}
              </span>
              <ChevronDown size={16} />
            </button>
            {open && <Result entry={entry} />}
          </section>
        )
      })}
    </Modal>
  )
}

export function VideoEncoderPage() {
  const { toast } = useStack()
  const { state, error, refresh, recheck, checking } = useQueue()
  const [input, setInput] = useState(encodingInput)
  useEffect(() => setEncodingInput(''), [])
  const [output, setOutput] = useState('')
  const [options, setOptions] = useState(defaults)
  const [busy, setBusy] = useState('')
  const [issue, setIssue] = useState('')
  const [report, setReport] = useState(null)
  const inputRef = useRef(null)
  const environment = state?.environment
  const jobs = state?.jobs || []
  const current = jobs.find((job) => job.id === report)
  const supported = (key) => key === 'none' || environment?.hardware?.includes(key)
  const disabled = !!busy || checking || !environment?.ready || !supported(options.hwaccel)
  function patch(change) {
    setOptions((prev) => ({ ...prev, ...change }))
    setIssue('')
  }
  async function pick(kind) {
    if (busy) return
    setBusy(kind)
    setIssue('')
    try {
      const { path } = await request({ op: 'pick', kind })
      if (path) (kind === 'output' ? setOutput : setInput)(path)
    } catch (e) {
      setIssue(e.message)
    } finally {
      setBusy('')
    }
  }
  function reuse(job) {
    setInput(job.input)
    setOutput(job.outputRoot || '')
    setOptions({ ...defaults, ...job.options, fps: job.options.fps ?? '', seed: job.options.seed ?? '' })
    setIssue('')
    inputRef.current?.focus()
    inputRef.current?.scrollIntoView({ block: 'center' })
    toast('已载入路径和编码设置')
  }
  async function submit(e) {
    e.preventDefault()
    if (disabled) return
    if (!input.trim()) {
      inputRef.current?.focus()
      setIssue('请选择本机视频或文件夹。')
      return
    }
    const dry_run = e.nativeEvent.submitter?.value === 'dry'
    const { preset, codec, hwaccel, fps, seed, workers } = options
    setIssue('')
    setBusy(dry_run ? 'dry' : 'encode')
    try {
      await request({
        op: 'start',
        input,
        output,
        options: {
          preset,
          codec,
          hwaccel,
          workers: Number(workers),
          dry_run,
          ...(fps !== '' && { fps: Number(fps) }),
          ...(seed !== '' && { seed: Number(seed) }),
        },
      })
      toast(dry_run ? '已加入预演队列' : '已加入编码队列')
      refresh()
    } catch (e) {
      if (e.status === 503) {
        toast(e.message)
        recheck()
      } else setIssue(e.message)
    } finally {
      setBusy('')
    }
  }
  async function act(op, id) {
    if (busy) return
    setBusy(id)
    try {
      await request({ op, id })
      if (op === 'open') return
      toast({ cancel: '已请求取消任务', retry: '已重新加入队列', remove: '记录已移除，导出文件已保留' }[op])
      refresh()
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy('')
    }
  }
  return (
    <div className="ve-page" data-testid="video-encoder-workbench">
      <PageShell
        title="视频编码"
        backLabel="扩展中心"
        onBack={() => go('modules')}
        headerActions={
          <button className="outline" onClick={recheck} disabled={checking} title="重新检测本机环境">
            {checking ? (
              <Busy />
            ) : environment?.ready && !error ? (
              <CheckCircle2 size={16} />
            ) : (
              <CircleAlert size={16} />
            )}
            {checking ? '检测环境中' : environment?.ready && !error ? '环境就绪' : '重新检测'}
          </button>
        }
      >
        <div className="sp-two-col">
          <form
            className="soul-page-card ve-form"
            autoComplete="off"
            onSubmit={submit}
            onInvalidCapture={(e) => {
              const d = e.target.closest('details')
              if (d) d.open = true
            }}
          >
            <div className="ve-row">
              <h2>
                <Clapperboard size={19} />
                新建任务
              </h2>
              <button
                type="button"
                className="link"
                onClick={() => {
                  setOptions(defaults)
                  setIssue('')
                }}
              >
                重置参数
              </button>
            </div>
            <div className="ve-source">
              <label htmlFor="ve-input">视频或文件夹路径</label>
              <div className="ve-actions">
                <button type="button" onClick={() => pick('file')} disabled={!!busy}>
                  {busy === 'file' ? <Busy /> : <FileVideo size={15} />}选择视频
                </button>
                <button type="button" onClick={() => pick('directory')} disabled={!!busy}>
                  {busy === 'directory' ? <Busy /> : <Folder size={15} />}选择文件夹
                </button>
              </div>
              <input
                id="ve-input"
                ref={inputRef}
                placeholder="选择本机视频或粘贴绝对路径"
                value={input}
                spellCheck={false}
                onChange={(e) => {
                  setInput(e.target.value)
                  setIssue('')
                }}
              />
            </div>
            <div className="ve-source">
              <label htmlFor="ve-output">输出目录</label>
              <div className="ve-actions">
                <button type="button" onClick={() => pick('output')} disabled={!!busy}>
                  {busy === 'output' ? <Busy /> : <FolderOpen size={15} />}选择输出目录
                </button>
              </div>
              <input
                id="ve-output"
                spellCheck={false}
                placeholder={state?.defaultOutput || '留空使用默认目录'}
                value={output}
                onChange={(e) => {
                  setOutput(e.target.value)
                  setIssue('')
                }}
              />
            </div>
            <div>
              <LiquidTabs className="ve-presets" aria-label="处理模式">
                <button
                  type="button"
                  aria-pressed={options.preset === 'clean'}
                  onClick={() => patch({ preset: 'clean' })}
                >
                  <Film size={16} />
                  纯重编码
                </button>
                <button
                  type="button"
                  aria-pressed={options.preset === 'light_dedup'}
                  onClick={() => patch({ preset: 'light_dedup' })}
                >
                  <WandSparkles size={16} />
                  轻度去重
                </button>
              </LiquidTabs>
              <p className="ve-caption">
                {options.preset === 'clean'
                  ? '清除源标签，重新编码视频和已有音轨，保留画面构图与播放速度。'
                  : '每个视频独立调整速度、构图与色彩，超过 5 秒时轻裁首尾。'}
              </p>
            </div>
            <div className="ve-fields">
              <label>
                视频编码
                <select
                  aria-label="视频编码"
                  value={options.codec}
                  onChange={(e) => patch({ codec: e.target.value })}
                >
                  {Object.entries(codecs).map(([k, title]) => (
                    <option key={k} value={k}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                硬件加速
                <select
                  aria-label="硬件加速"
                  value={options.hwaccel}
                  onChange={(e) => patch({ hwaccel: e.target.value })}
                >
                  {Object.entries(devices).map(([k, title]) => (
                    <option key={k} value={k} disabled={!supported(k)}>
                      {title}
                      {!supported(k) ? ' · 不可用' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {options.codec === 'auto_switch' && (
              <p className="ve-caption">H.264 转为 H.265，其他编码转为 H.264。</p>
            )}
            {!supported(options.hwaccel) && (
              <p className="warning">这台电脑未检测到所选编码器，请改用 CPU 软编码。</p>
            )}
            <details className="ve-more">
              <summary>
                <SlidersHorizontal size={16} />
                高级设置
                <span>
                  {options.fps ? options.fps + ' fps' : '自动帧率'} · {options.workers || 1} 路并行
                </span>
                <ChevronDown size={16} />
              </summary>
              <div className="ve-fields">
                <label>
                  输出帧率
                  <input
                    type="number"
                    min="1"
                    max="120"
                    step="any"
                    placeholder="自动 · fps"
                    value={options.fps}
                    onChange={(e) => patch({ fps: e.target.value })}
                  />
                </label>
                <label>
                  随机种子
                  <input
                    type="number"
                    min="0"
                    max={Number.MAX_SAFE_INTEGER}
                    placeholder="随机"
                    value={options.seed}
                    onChange={(e) => patch({ seed: e.target.value })}
                  />
                </label>
                <label>
                  并行任务数
                  <input
                    type="number"
                    required
                    min="1"
                    max="8"
                    value={options.workers}
                    onChange={(e) => patch({ workers: e.target.value })}
                  />
                </label>
              </div>
              <p className="ve-caption">为同一来源指定相同种子可复现参数。硬件编码可用的参数取决于设备。</p>
            </details>
            {(issue || environment?.error) && (
              <p className="warning" role="alert">
                {environment?.error || issue}
              </p>
            )}
            <div className="ve-row ve-submit">
              <span>本机导出 MP4，保留原文件</span>
              <button
                className="outline"
                disabled={disabled}
                type="submit"
                value="dry"
                title="只生成命令和参数，不写入视频"
              >
                {busy === 'dry' ? <Busy /> : <Terminal size={16} />}预演命令
              </button>
              <button className="primary" disabled={disabled} type="submit" value="encode">
                {busy === 'encode' ? <Busy /> : <Play size={15} />}开始编码
              </button>
            </div>
          </form>
          <aside className="soul-page-card ve-queue" aria-label="处理队列">
            <div className="ve-row">
              <h2>
                <ListVideo size={20} />
                处理队列
              </h2>
              <button className="icon" onClick={refresh} aria-label="刷新队列">
                <RefreshCw size={16} />
              </button>
            </div>
            {error && (
              <p className="warning" role="alert">
                {error}
              </p>
            )}
            {!state && !error && <Busy />}
            {state && !jobs.length && (
              <div className="ve-empty">
                <div className="ve-film" aria-hidden="true">
                  <Play size={23} fill="currentColor" />
                </div>
                <h3>暂无编码任务</h3>
                <p>可先预演命令，在报告里核对参数。选择文件夹可批量处理视频。</p>
              </div>
            )}
            <div className="ve-jobs">
              {jobs.map((job) => (
                <Job key={job.id} job={job} busy={!!busy} act={act} open={setReport} reuse={reuse} />
              ))}
            </div>
            {environment && (
              <p className="ve-tools">
                {['FFmpeg', 'FFprobe', 'Python'].map((name) => (
                  <span key={name}>
                    {name} {environment[name.toLowerCase()] || '未检测到'}
                  </span>
                ))}
              </p>
            )}
          </aside>
        </div>
      </PageShell>
      {current && <Report key={current.id} job={current} onClose={() => setReport(null)} />}
    </div>
  )
}
