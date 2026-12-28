import React, { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Check, ChevronLeft, LoaderCircle, QrCode, RefreshCw, Settings2, X } from 'lucide-react'
import { api } from './common'

const names = { qq: 'QQ 音乐', kugou: '酷狗', navidrome: 'Navidrome' }

// Each challenge owns its requests and timers. A new provider, a refresh,
// closing the dialog or going to the custom form unmounts the old challenge.
function QrLogin({ provider, baseUrl, remember, onRemember, onConnect, onRefresh, onAdvanced }) {
  const [image, setImage] = useState('')
  const [scanned, setScanned] = useState(false)
  const [error, setError] = useState('')
  const connected = useEffectEvent(onConnect)
  const keepLogin = useEffectEvent(() => !baseUrl && remember)
  const finish = useRef(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let loginSessionId, expiry, timer
    const stop = () => {
      if (signal.aborted) return
      controller.abort()
      clearTimeout(expiry)
      clearTimeout(timer)
      if (loginSessionId) void api('music/source/qr/cancel', { loginSessionId }).catch(() => {})
    }
    const fail = (message) => {
      if (signal.aborted) return
      stop()
      setImage('')
      setScanned(false)
      setError(message)
    }
    finish.current = fail
    const expire = () => fail('二维码已过期，请刷新后重试。')
    const start = async () => {
      try {
        const body = baseUrl ? { provider, baseUrl } : { provider }
        const result = await api('music/source/qr/start', body, { signal })
        if (signal.aborted) return
        loginSessionId = result.loginSessionId
        if (!loginSessionId || !result.qrCode) return fail('未能获取二维码，请刷新后重试。')
        setImage(result.qrCode)
        const endsAt = Date.now() + (result.expiresIn || 180) * 1000
        expiry = setTimeout(expire, endsAt - Date.now())
        const poll = async () => {
          if (signal.aborted) return
          if (Date.now() >= endsAt) return expire()
          try {
            const reply = await api(
              'music/source/qr/poll',
              { loginSessionId, remember: keepLogin() },
              { signal },
            )
            if (signal.aborted) return
            if (reply.status === 'expired' || Date.now() >= endsAt) return expire()
            if (reply.status === 'success') {
              if (!reply.sessionId || reply.server?.type !== provider) return fail('登录未完成，请重新扫码。')
              loginSessionId = null
              stop()
              connected({
                provider,
                sessionId: reply.sessionId,
                rememberUntil: reply.rememberUntil,
                validUntil: reply.validUntil,
              })
              return
            }
            if (reply.status === 'scanned') setScanned(true)
            timer = setTimeout(poll, 2000)
          } catch (err) {
            if (err.status === 401) return expire()
            fail(err.message || '无法读取扫码状态，请刷新二维码。')
          }
        }
        timer = setTimeout(poll, 2000)
      } catch (err) {
        fail(err.message || '二维码获取失败，请检查网络。')
      }
    }
    // Defer one tick so a StrictMode remount doesn't create two logins.
    timer = setTimeout(start, 0)
    return stop
  }, [provider, baseUrl])

  const busy = !image && !error
  const app = provider === 'qq' ? 'QQ 音乐' : '酷狗音乐'
  return (
    <>
      <div className="mp-qr-login">
        <div className={'mp-qr-frame' + (image && !scanned ? ' has-code' : '')} aria-busy={busy}>
          {scanned ? (
            <Check size={48} aria-hidden="true" />
          ) : image ? (
            <img
              src={image}
              alt={names[provider] + '扫码二维码'}
              onError={() => finish.current?.('二维码图片无法读取，请刷新后重试。')}
            />
          ) : busy ? (
            <LoaderCircle className="mp-qr-spinner" size={32} aria-hidden="true" />
          ) : (
            <QrCode size={44} aria-hidden="true" />
          )}
        </div>
        <div className="mp-qr-copy" role="status" aria-live="polite">
          <strong>
            {error
              ? '请重新获取二维码'
              : scanned
                ? '已扫码，等待确认'
                : busy
                  ? '正在获取二维码…'
                  : '使用' + app + '扫码登录'}
          </strong>
          <span>
            {error ||
              (scanned
                ? '请在手机上确认登录。'
                : provider === 'qq' && !baseUrl
                  ? '也可以使用手机 QQ 或微信扫一扫。'
                  : '打开' + app + ' App，使用扫一扫。')}
          </span>
        </div>
      </div>
      {!baseUrl && (
        <button
          type="button"
          role="switch"
          aria-label="在这台设备上保持登录"
          aria-checked={remember}
          className="mp-remember"
          onClick={() => onRemember(!remember)}
        >
          <span>
            <strong>在这台设备上保持登录</strong>
            <small>
              {!remember
                ? '仅本次连接，闲置 30 分钟后失效'
                : provider === 'qq'
                  ? '到期前尝试自动续期，最长 30 天'
                  : '最长保留 30 天，实际以酷狗授权为准'}
            </small>
          </span>
          <i aria-hidden="true" />
        </button>
      )}
      <div className="mp-source-footer">
        <button type="button" className="mp-source-link" onClick={onAdvanced}>
          {baseUrl ? <ChevronLeft size={15} /> : <Settings2 size={15} />}
          {baseUrl ? '更改服务地址' : '高级选项'}
        </button>
        <button type="button" className="mp-ghost-button" disabled={busy} onClick={onRefresh}>
          <RefreshCw size={15} /> 刷新二维码
        </button>
      </div>
    </>
  )
}

function loginDate(ms) {
  const date = new Date(ms)
  return date.toLocaleString('zh-CN', {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function SourceForm({
  provider,
  sessionId,
  connection,
  remember,
  onRemember,
  onConnect,
  onDisconnect,
  onShowPlaylists,
  onClose,
}) {
  const nav = provider === 'navidrome'
  const [mode, setMode] = useState(sessionId ? 'connected' : nav ? 'token' : 'direct')
  const [baseUrl, setBaseUrl] = useState('')
  const [secret, setSecret] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [generation, setGeneration] = useState(0)
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])

  const chooseMode = (next) => {
    setError('')
    setSecret('')
    setMode(next)
  }

  if (mode === 'direct' || mode === 'gateway-qr') {
    return (
      <QrLogin
        key={generation}
        provider={provider}
        remember={remember}
        onRemember={onRemember}
        baseUrl={mode === 'direct' ? '' : baseUrl.trim()}
        onConnect={onConnect}
        onRefresh={() => setGeneration((value) => value + 1)}
        onAdvanced={() => chooseMode('gateway')}
      />
    )
  }

  async function submit(event) {
    event.preventDefault()
    if (loading || !baseUrl.trim()) return
    if (mode === 'gateway') return chooseMode('gateway-qr')
    const operation = new AbortController()
    request.current = operation
    setLoading(true)
    setError('')
    try {
      const body = nav ? { baseUrl, apiKey: secret } : { baseUrl, provider, token: secret }
      const result = await api(nav ? 'music/navidrome/session' : 'music/source/session', body, {
        signal: operation.signal,
      })
      if (operation.signal.aborted) return
      if (!result.sessionId || result.server?.type !== provider)
        throw new Error('未能连接音源，请检查登录信息。')
      onConnect({ provider, sessionId: result.sessionId })
    } catch (err) {
      if (!operation.signal.aborted) setError(err.message || '连接失败，请检查音源。')
    } finally {
      if (!operation.signal.aborted) setLoading(false)
    }
  }

  if (mode === 'connected') {
    return (
      <div className="mp-source-connected">
        <Check size={30} />
        <strong>{names[provider]}已连接</strong>
        <div className="mp-login-duration">
          {connection?.rememberUntil ? (
            <>
              <span>这台设备最长保持登录至 {loginDate(connection.rememberUntil)}</span>
              <small>
                {provider === 'qq' &&
                connection.validUntil &&
                connection.validUntil < connection.rememberUntil
                  ? '当前授权至 ' + loginDate(connection.validUntil) + '，到期前会尝试自动续期。'
                  : '平台授权可能提前失效。断开连接会清除此设备的登录。'}
              </small>
            </>
          ) : (
            <span>仅本次连接，闲置 30 分钟后失效</span>
          )}
        </div>
        {error && (
          <div className="mp-modal-status" role="alert">
            {error}
          </div>
        )}
        {provider === 'qq' && onShowPlaylists && (
          <button type="button" className="mp-primary-button" onClick={onShowPlaylists}>
            查看我的歌单
          </button>
        )}
        <div className="mp-modal-actions">
          <button
            type="button"
            className="mp-ghost-button"
            disabled={loading}
            onClick={async () => {
              setLoading(true)
              try {
                await onDisconnect(provider)
              } catch (err) {
                setError(err.message || '断开失败，请重试。')
                setLoading(false)
              }
            }}
          >
            {loading ? '断开中…' : '断开连接'}
          </button>
          <button
            type="button"
            className="mp-primary-button"
            disabled={loading}
            onClick={() => chooseMode(nav ? 'token' : 'direct')}
          >
            {nav ? '更换音乐库' : '重新扫码'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <form className="mp-source-fields" onSubmit={submit}>
      {!nav && (
        <button
          className="mp-source-link"
          type="button"
          disabled={loading}
          onClick={() => chooseMode('direct')}
        >
          <ChevronLeft size={16} /> 返回直接扫码
        </button>
      )}
      <p className="mp-muted">
        {nav
          ? '连接自己的 Navidrome 音乐库。密钥只用于本次连接。'
          : '仅在使用自建网关时填写，请确认服务地址可信。'}
      </p>
      <label>
        服务地址
        <input
          type="url"
          autoComplete="off"
          required
          value={baseUrl}
          disabled={loading}
          placeholder="https://music.example.com"
          onChange={(e) => {
            setError('')
            setSecret('')
            setBaseUrl(e.target.value)
          }}
        />
      </label>
      {!nav && (
        <div className="mp-login-mode" role="group" aria-label="网关登录方式">
          {['gateway', 'token'].map((key) => (
            <button
              type="button"
              key={key}
              disabled={loading}
              aria-pressed={mode === key}
              className={mode === key ? 'is-active' : ''}
              onClick={() => chooseMode(key)}
            >
              {key === 'gateway' ? '扫码登录' : '网关 Token'}
            </button>
          ))}
        </div>
      )}
      {mode === 'token' && (
        <label>
          {nav ? 'Navidrome API Key' : '网关 Token（可选）'}
          <input
            type="password"
            autoComplete="off"
            required={nav}
            value={secret}
            disabled={loading}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="仅用于本次连接"
          />
        </label>
      )}
      <div className="mp-modal-actions">
        <span role="status" className="mp-modal-status">
          {error}
        </span>
        <button type="button" className="mp-ghost-button" onClick={onClose}>
          取消
        </button>
        <button type="submit" className="mp-primary-button" disabled={loading || !baseUrl.trim()}>
          {loading ? '正在连接…' : mode === 'gateway' ? '获取二维码' : '连接'}
        </button>
      </div>
    </form>
  )
}

export function MusicSourceDialog({
  initialProvider,
  sessions,
  connections,
  onConnect,
  onDisconnect,
  onShowPlaylists,
  onClose,
}) {
  const [provider, setProvider] = useState(Object.hasOwn(names, initialProvider) ? initialProvider : 'qq')
  const [remember, setRemember] = useState(true)
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])
  return (
    <dialog
      className="mp-source-dialog"
      ref={dialog}
      aria-labelledby="music-source-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="mp-add-modal mp-source-modal">
        <div className="mp-card-head">
          <h3 id="music-source-title">连接在线音源</h3>
          <button type="button" aria-label="关闭音源设置" className="mp-icon-button" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="mp-source-picker" role="group" aria-label="选择音源">
          {Object.entries(names).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={provider === id}
              className={provider === id ? 'is-active' : ''}
              onClick={() => setProvider(id)}
            >
              {label}
              {sessions[id] && <Check size={13} aria-hidden="true" />}
            </button>
          ))}
        </div>
        <SourceForm
          key={provider + (sessions[provider] || '')}
          provider={provider}
          sessionId={sessions[provider]}
          connection={connections[provider]}
          remember={remember}
          onRemember={setRemember}
          onConnect={onConnect}
          onDisconnect={onDisconnect}
          onShowPlaylists={onShowPlaylists}
          onClose={onClose}
        />
      </div>
    </dialog>
  )
}
