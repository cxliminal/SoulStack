import React, { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  AudioLines,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clapperboard,
  Copy,
  Film,
  FolderOpen,
  Image,
  Images,
  ListVideo,
  PauseCircle,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { api, Busy, formatDate, go, useStack } from '../common'
import { Modal } from '../page-shell'
import { setEncodingInput } from '../encoder-handoff.mjs'
import { videoFile } from '../../shared/video-encoder.mjs'
import { MEDIA_ID } from '../../shared/media-downloads.mjs'
import { browserNames } from './options'

export const apiMedia = (path, body, opts) => api(MEDIA_ID + '/' + path, body, opts)
const statuses = {
  queued: '排队中',
  running: '下载中',
  failed: '失败',
  completed: '已完成',
  interrupted: '已中断',
  cancelled: '已取消',
}
const active = (job) => ['running', 'queued'].includes(job.status)
export function bytes(n) {
  if (!n || n < 1) return '0 B'
  const unit = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)))
  return (n / 1024 ** unit).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit]
}

function State({ job }) {
  const state = job.status
  const Icon = { completed: CheckCircle2, failed: CircleAlert, cancelled: X, interrupted: PauseCircle }[state]
  return (
    <span className={'md-state md-' + state}>
      {Icon && <Icon size={13} />}
      {job.stopping ? '正在停止' : state === 'running' && job.live ? '录制中' : statuses[state]}
    </span>
  )
}

function Progress({ job, detail = false }) {
  const stats = job.stats
  const t = stats.transfer
  const percent = t?.total ? Math.min(100, Math.round((t.bytes * 100) / t.total)) : undefined
  const counts = [
    stats.media ? stats.media + ' 个媒体' : '',
    stats.sidecar ? stats.sidecar + ' 份附加文件' : '',
    stats.bundle ? stats.bundle + ' 个合集' : '',
    stats.skipped ? '跳过 ' + stats.skipped + ' 项' : '',
    stats.filtered ? '筛除 ' + stats.filtered + ' 项' : '',
    !active(job) && stats.size ? bytes(stats.size) : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="md-progress">
      {job.status === 'running' && (
        <>
          <progress aria-label="当前文件进度" max={100} value={percent} />
          <span>
            {t
              ? [
                  percent !== undefined ? percent + '%' : '',
                  bytes(t.bytes),
                  t.speed ? bytes(t.speed) + '/s' : '',
                ]
                  .filter(Boolean)
                  .join(' · ')
              : stats.message || '正在解析或处理文件…'}
          </span>
        </>
      )}
      {counts && <span>{counts}</span>}
      {job.status === 'completed' && !counts && <span>未找到匹配内容，请检查访问权限与筛选条件。</span>}
      {job.error && <span className={job.status === 'failed' ? 'md-error-line' : ''}>{job.error}</span>}
      {detail && job.hasCursor && <span>已记录翻页位置</span>}
    </div>
  )
}

function Actions({ job, act, busy, detail = false }) {
  const stopped = !active(job)
  const disabled = busy || job.stopping
  return (
    <div className="md-actions">
      {!stopped && (
        <>
          {job.live && job.status === 'running' && (
            <button disabled={disabled} type="button" onClick={() => act(job, 'finish')}>
              <Square size={13} />
              结束并保存
            </button>
          )}
          <button disabled={disabled} type="button" onClick={() => act(job, 'cancel')}>
            <X size={14} />
            取消任务
          </button>
        </>
      )}
      {stopped && (
        <>
          {job.status !== 'completed' && (
            <button type="button" disabled={disabled} onClick={() => act(job, 'resume')}>
              <RotateCw size={14} />
              {job.hasCursor ? '从游标续传' : job.status === 'failed' ? '重试' : '继续下载'}
            </button>
          )}
          {(job.status === 'completed' || detail) && (
            <button type="button" disabled={disabled} onClick={() => act(job, 'sync')}>
              <RefreshCw size={14} />
              {job.archive && !job.live ? '增量同步' : '再次下载'}
            </button>
          )}
          <button type="button" disabled={disabled} onClick={() => act(job, 'reuse')}>
            <Copy size={14} />
            复用设置
          </button>
        </>
      )}
      {!detail && job.stats.latest && (
        <button type="button" disabled={disabled} onClick={() => act(job, 'reveal', job.stats.latest)}>
          <FolderOpen size={14} />
          定位
        </button>
      )}
    </div>
  )
}

function Starter({ preset }) {
  return (
    <>
      <div className="md-empty">
        <div className="md-reel" aria-hidden="true">
          <span>
            <Image size={29} />
          </span>
          <span>
            <Clapperboard size={31} />
          </span>
          <span>
            <AudioLines size={26} />
          </span>
        </div>
        <strong>还没有下载任务</strong>
        <p>在这里查看进度、继续下载和定位文件。</p>
      </div>
      <div className="md-presets">
        <h3>快速开始</h3>
        {[
          ['audio', AudioLines, '提取 MP3', '视频或 X Spaces 回放'],
          ['clip', Film, '截取视频片段', '按起止时间保存'],
          ['x', Images, '归档 X 主页', '原图、视频与正文'],
          ['bookmarks', ListVideo, '同步 X 书签', '使用已登录的浏览器'],
        ].map(([id, Icon, title, desc]) => (
          <button type="button" key={id} onClick={() => preset(id)}>
            <span>
              <Icon size={17} />
            </span>
            <b>{title}</b>
            <small>{desc}</small>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </>
  )
}

export function Queue({ state, error, refresh, more, act, busy, preset, open }) {
  const jobs = state?.jobs || []
  const rows = state?.running ? [state.running, ...jobs.filter((j) => j.id !== state.running.id)] : jobs
  return (
    <aside className="md-queue" aria-label="下载队列">
      <div className="md-queue-head">
        <h2>下载队列</h2>
        <span>
          {state?.queued
            ? state.queued + ' 项等待'
            : state?.running
              ? '正在处理'
              : rows.length
                ? '最近任务'
                : ''}
        </span>
        <button aria-label="刷新队列" type="button" onClick={refresh}>
          <RefreshCw size={16} />
        </button>
      </div>
      {error && (
        <p className="md-error" role="alert">
          {error}
        </p>
      )}
      {!state && !error && <Busy />}
      {state && !rows.length && <Starter preset={preset} />}
      <div className="md-list">
        {rows.map((job) => (
          <article key={job.id} className="md-job" data-status={job.status}>
            <button
              type="button"
              className="md-job-link"
              onClick={() => open(job.id)}
              aria-label={'任务详情 ' + job.origin + ' ' + job.ordinal}
            >
              <span>
                <b>{job.origin}</b>
                <small>
                  {job.label} · {formatDate(job.createdAt, true).slice(5)}
                </small>
              </span>
              <State job={job} />
              <ChevronRight size={15} />
            </button>
            <Progress job={job} />
            {job.stats.latest && (
              <p title={job.stats.latest} className="md-file-name">
                {job.stats.latest.split('/').at(-1)}
              </p>
            )}
            {job.browser && <p className="md-login-note">使用 {browserNames[job.browser]} 登录态</p>}
            <Actions job={job} act={act} busy={busy === job.id} />
          </article>
        ))}
        {state?.next && (
          <button className="md-more" type="button" onClick={more}>
            加载更早任务
          </button>
        )}
      </div>
    </aside>
  )
}

export function JobDetails({ id, close, act, busy, directory }) {
  const [entry, setEntry] = useState(null)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const { toast, data } = useStack()
  const encoder = directory && data.modules?.some((m) => m.moduleId === 'video-encoder')
  useEffect(() => {
    let timer,
      disposed = false
    const load = async () => {
      try {
        const data = await apiMedia('jobs/' + id, { op: 'details' })
        if (disposed) return
        setEntry(data)
        setError('')
        if (active(data.job)) timer = setTimeout(load, 1200)
      } catch (e) {
        if (!disposed) setError(e.message)
      }
    }
    load()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [id, busy])
  const job = entry?.job
  const stats = job?.stats
  return (
    <Modal
      title="任务详情"
      subtitle={job ? job.origin + ' · ' + job.label : ''}
      className="md-details narrow"
      onClose={close}
    >
      {error && (
        <p className="md-error" role="alert">
          {error}
        </p>
      )}
      {!job && !error && <Busy />}
      {job && (
        <div className="md-detail-body">
          <div className="md-detail-head">
            <State job={job} />
            <span>{formatDate(job.createdAt, true)}</span>
            {job.browser && <span>{browserNames[job.browser]} 登录态</span>}
          </div>
          <Progress job={job} detail />
          <Actions {...{ job, act }} busy={!!busy} detail />
          {entry.cursor && (
            <>
              <label className="md-field">
                <span>当前翻页游标</span>
                <input readOnly value={entry.cursor} onFocus={(e) => e.target.select()} />
              </label>
              <button
                className="outline"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(entry.cursor)
                    toast('已复制游标')
                  } catch {
                    toast('请选中游标手动复制')
                  }
                }}
              >
                复制游标
              </button>
            </>
          )}
          {stats.files?.length > 0 && (
            <section>
              <h3>
                本机文件 <small>保留最近 60 条定位记录</small>
              </h3>
              {stats.files.map((file, i) => (
                <div className="md-output" key={i}>
                  <button type="button" className="md-result" onClick={() => act(job, 'reveal', file.path)}>
                    <FolderOpen size={16} />
                    <span>{file.path}</span>
                    <small>{bytes(file.size)}</small>
                    <ArrowUpRight size={14} />
                  </button>
                  {encoder &&
                    file.kind === 'media' &&
                    videoFile.test(file.path) &&
                    !file.path.split('/').some((part) => !part || part === '..') && (
                      <button
                        type="button"
                        className="outline"
                        onClick={() => {
                          setEncodingInput(directory + '/' + file.path)
                          close()
                          go('video-encoder')
                        }}
                      >
                        <Clapperboard size={15} />
                        发送到视频编码
                      </button>
                    )}
                </div>
              ))}
            </section>
          )}
          {stats.logs?.length > 0 && (
            <section>
              <h3>处理日志</h3>
              <ol className="md-logs">
                {stats.logs.map((msg, i) => (
                  <li key={i} data-level={msg.level}>
                    {msg.text}
                  </li>
                ))}
              </ol>
            </section>
          )}
          {!active(job) && (
            <div className="md-forget">
              {confirm && <p>只移除本次任务记录。已下载的文件和去重索引会保留。</p>}
              <button
                type="button"
                onClick={() => (confirm ? act(job, 'forget') : setConfirm(true))}
                disabled={!!busy}
              >
                <Trash2 size={14} />
                {confirm ? '确认移除记录' : '移除记录'}
              </button>
              {confirm && (
                <button type="button" onClick={() => setConfirm(false)}>
                  保留
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
