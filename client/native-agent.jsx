import React, { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, CircleStop, Terminal, ClipboardCopy, FolderOpen } from 'lucide-react'
import { api, Busy, useStack } from './common'
import { ModelButton, selectionName } from './models'
import { effectiveThreadWorkspaces } from './workspaces'
import { providerInfo } from '../shared/providers.mjs'

function closeOnLeave(handle) {
  if (!handle) return
  fetch('/api/agent/native/close', {
    method: 'POST',
    keepalive: true,
    headers: { 'X-Soul-Stack': 'local', 'Content-Type': 'application/json' },
    body: JSON.stringify({ handle }),
  }).catch(() => {})
}

export default function NativeAgent({ thread, onRecords }) {
  const { data, draft, override, setOverride, refresh, toast, attachments } = useStack()
  const selection = override || data.defaults
  const provider = providerInfo(selection.provider)
  const dirs = effectiveThreadWorkspaces(data.workspaceDirs, thread)
  const [chosen, setChosen] = useState(null)
  const dir = dirs.find((d) => d.id === chosen) || dirs[0]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [session, setSession] = useState(null)
  const [ended, setEnded] = useState(false)
  const [web, setWeb] = useState('')
  const terminal = useRef(null)
  const handleRef = useRef(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    function leave() {
      closeOnLeave(handleRef.current)
      handleRef.current = null
    }
    window.addEventListener('pagehide', leave)
    return () => {
      mounted.current = false
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [])

  async function start() {
    if (busy || handleRef.current || thread.nativeActive) return
    setBusy(true)
    setError('')
    try {
      const result = await api('agent/native/start', {
        threadId: thread.id,
        agentEpoch: thread.agentEpoch,
        dirId: dir?.id ?? null,
        selection,
        acknowledge: true,
        cols: 100,
        rows: 26,
      })
      if (!mounted.current) return closeOnLeave(result.handle)
      handleRef.current = result.handle
      setSession({
        ...result,
        label: result.web ? provider.label : selectionName(selection),
        cwd: dir?.displayPath || result.scratch,
      })
      if (override) setOverride(null)
    } catch (e) {
      setError(e.message)
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  async function stop() {
    if (busy) return
    const handle = handleRef.current
    setBusy(true)
    try {
      if (handle)
        await api('agent/native/close', { handle }).catch((e) => {
          if (e.status !== 404) throw e
        })
      handleRef.current = null
      setSession(null)
      setWeb('')
      setEnded(false)
      setError('')
      await refresh()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!session) return
    const { handle } = session
    const controller = new AbortController()
    const { signal } = controller
    let term, observer, frame
    let writes = Promise.resolve()
    const send = (path, body) => {
      writes = writes
        .then(() => {
          if (!signal.aborted && handleRef.current === handle)
            return api('agent/native/' + path, { handle, ...body }, { signal })
        })
        .catch((e) => {
          if (!signal.aborted) setError(e.message)
        })
    }
    async function connect() {
      if (!session.web) {
        const [{ Terminal: Console }, { FitAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
          import('@xterm/xterm/css/xterm.css'),
        ])
        if (signal.aborted) return
        term = new Console({
          cursorBlink: true,
          scrollback: 4000,
          fontSize: innerWidth < 680 ? 12 : 14,
          fontFamily: '"SFMono-Regular", Menlo, monospace',
          lineHeight: 1.24,
          theme: {
            background: '#112329',
            foreground: '#e5f4ef',
            cursor: '#a4f8d4',
            selectionBackground: '#42646d',
          },
        })
        const fit = new FitAddon()
        term.loadAddon(fit)
        term.open(terminal.current)
        term.onResize(({ cols, rows }) =>
          send('resize', { cols: Math.max(20, Math.min(500, cols)), rows: Math.max(5, Math.min(250, rows)) }),
        )
        term.onData((input) => {
          // Bound each JSON request without splitting a UTF-16 surrogate pair.
          while (input.length) {
            const end = /[\ud800-\udbff]/.test(input[7999] || '') ? 7999 : 8000
            send('input', { input: input.slice(0, end) })
            input = input.slice(end)
          }
        })
        observer = new ResizeObserver(() => {
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(() => {
            if (!signal.aborted) fit.fit()
          })
        })
        observer.observe(terminal.current)
        fit.fit()
        term.focus()
      }
      let after = 0
      while (!signal.aborted && handleRef.current === handle) {
        const result = await api('agent/native/read', { handle, after }, { signal })
        if (signal.aborted) return
        after = result.cursor
        if (result.dropped) term?.writeln('\r\n[输出量较大，部分旧内容已省略]')
        if (result.data) term?.write(result.data)
        if (result.url && /^http:\/\/127\.0\.0\.1:\d+\/(?:\?token=[A-Za-z0-9._~%+=-]+)?$/.test(result.url))
          setWeb(result.url)
        if (result.ended) {
          handleRef.current = null
          setEnded(true)
          if (term) term.options.disableStdin = true
          if (session.web && !result.url) setError('DeepSeek 未能提供本机访问地址，请检查 dsh web 是否可用。')
          else if (result.code) setError('CLI 已退出（' + result.code + '），请检查本机登录和配置。')
          await refresh()
          break
        }
      }
    }
    connect().catch((e) => {
      if (signal.aborted) return
      setError(e.message || '原生终端连接中断。')
      setEnded(true)
      closeOnLeave(handleRef.current)
      handleRef.current = null
      refresh()
    })
    return () => {
      controller.abort()
      observer?.disconnect()
      cancelAnimationFrame(frame)
      term?.dispose()
    }
  }, [session])

  return (
    <section className={'native-agent' + (session ? ' connected' : '')} aria-label="原生 Agent">
      {session ? (
        <>
          <div className="native-toolbar">
            <Terminal size={17} />
            <strong className="truncate">{session.label}</strong>
            <span className="truncate" title={session.cwd}>
              {ended ? '已结束' : session.cwd}
            </span>
            <button className="outline" type="button" disabled={busy} onClick={stop}>
              <CircleStop size={15} /> {ended ? '返回' : '结束会话'}
            </button>
          </div>
          {session.web ? (
            <div className="native-web">
              {web && !ended ? (
                <a className="primary" target="_blank" rel="noreferrer" href={web}>
                  打开 DeepSeek Harness <ArrowUpRight size={16} />
                </a>
              ) : (
                !ended && (
                  <span>
                    <Busy /> 正在启动本机界面…
                  </span>
                )
              )}
              <span>保留此页面可继续使用原生界面。结束会话会关闭本次本机服务。</span>
            </div>
          ) : (
            <div className="native-tty" ref={terminal} />
          )}
          {!ended && <small>由本机 CLI 管理权限和历史。离开本对话将结束原生会话。</small>}
          {session.scratch && (
            <small className="native-scratch">
              系统可能清理临时目录，请另存重要文件。当前路径为 {session.scratch}
            </small>
          )}
        </>
      ) : (
        <div className="native-intro">
          <div className="native-icon">
            <Terminal size={25} />
          </div>
          <h2>原生 Agent</h2>
          <p>使用本机 CLI 的工具和审批设置。它可能访问其他目录、联网或直接改写文件，具体取决于本机配置。</p>
          <div className="native-options">
            <div>
              <span>本机引擎</span>
              <ModelButton />
            </div>
            <div>
              <span>启动位置</span>
              {dirs.length > 1 ? (
                <label className="native-directory">
                  <FolderOpen size={15} />
                  <select
                    aria-label="原生启动目录"
                    value={dir.id}
                    onChange={(event) => setChosen(event.target.value)}
                  >
                    {dirs.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.displayPath}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <code className="native-path">{dir?.displayPath || '独立临时目录'}</code>
              )}
            </div>
          </div>
          <small>
            {provider.id === 'dsh'
              ? 'DeepSeek 使用本机 Web 界面，请在其中选择模型和工作目录。'
              : '直接在终端输入，CLI 会按本机配置保存历史。'}
            Soul Stack 不会自动发送已有消息、附件或业务记录。
            {!dir && '未挂载时使用临时目录，请另存重要文件。'}
          </small>
          {draft && (
            <button
              type="button"
              className="link"
              onClick={() =>
                navigator.clipboard
                  .writeText(draft)
                  .then(() => toast('草稿已复制，可手动粘贴到终端'))
                  .catch(() => toast('未能复制，请在记录输入框中手动选择。'))
              }
            >
              <ClipboardCopy size={14} /> 复制草稿
            </button>
          )}
          {attachments.items.length > 0 && (
            <small>已保留 {attachments.items.length} 个附件，原生终端不会自动读取。</small>
          )}
          {thread.nativeActive && <div className="warning">此对话已在另一个页面启动，请先结束该会话。</div>}
          <div className="native-actions">
            <button
              type="button"
              className="outline"
              onClick={onRecords}
              disabled={busy || thread.nativeActive}
            >
              查看对话与记录提案
            </button>
            <button
              type="button"
              className="primary"
              onClick={start}
              disabled={busy || thread.nativeActive || dir?.exists === false}
            >
              {busy ? <Busy /> : <Terminal size={16} />} 启动 {provider.shortLabel}
            </button>
          </div>
        </div>
      )}
      {error && (
        <div role="alert" className="warning">
          {error}
        </div>
      )}
    </section>
  )
}
