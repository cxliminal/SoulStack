import React, { useEffect, useRef, useState } from 'react'
import { Radio, X } from 'lucide-react'
import { api } from './common'

const names = { navidrome: 'Navidrome', qq: 'QQ 音乐', kugou: '酷狗' }

// Leave the login challenge in memory. Closing the dialog, changing the
// address, refreshing or switching providers cancels the same operation.
export function MusicSourceDialog({ initialProvider, onConnect, onClose }) {
  const initial = Object.hasOwn(names, initialProvider) ? initialProvider : 'navidrome'
  const [provider, setProvider] = useState(initial)
  const [mode, setMode] = useState(initial === 'navidrome' ? 'token' : 'qr')
  const [baseUrl, setBaseUrl] = useState('')
  const [secret, setSecret] = useState('')
  const [status, setStatus] = useState('')
  const [qr, setQr] = useState(null)
  const [loading, setLoading] = useState(false)
  const dialog = useRef(null)
  const current = useRef(null)
  const isQr = provider !== 'navidrome' && mode === 'qr'
  const cancel = () => {
    current.current?.abort()
    current.current = null
  }
  const reset = () => {
    cancel()
    setQr(null)
    setStatus('')
    setLoading(false)
    setSecret('')
  }
  const close = () => {
    cancel()
    onClose()
  }
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => {
      cancel()
      element.close()
    }
  }, [])

  async function submit(event) {
    event.preventDefault()
    if (loading || !baseUrl.trim()) return
    cancel()
    const operation = new AbortController()
    current.current = operation
    const { signal } = operation
    const send = (path, body) => api('music/' + path, body, { signal })
    const connected = (payload) => {
      if (signal.aborted) return
      if (!payload?.sessionId || payload.server?.type !== provider) throw new Error('音源没有返回有效会话。')
      cancel()
      onConnect({ provider, sessionId: payload.sessionId })
    }
    const expire = () => {
      if (signal.aborted) return
      cancel()
      setQr(null)
      setStatus('二维码已过期，请重新获取。')
    }
    setLoading(true)
    setQr(null)
    setStatus(isQr ? '正在生成二维码…' : '正在连接…')
    try {
      if (!isQr) {
        const nav = provider === 'navidrome'
        const body = nav ? { baseUrl, apiKey: secret } : { baseUrl, provider, token: secret }
        connected(await send(nav ? 'navidrome/session' : 'source/session', body))
        return
      }
      const { loginSessionId, qrCode, expiresIn } = await send('source/qr/start', { provider, baseUrl })
      if (signal.aborted) return
      if (!loginSessionId || !qrCode) throw new Error('网关未返回有效二维码。')
      const endsAt = Date.now() + (expiresIn || 180) * 1000
      const expiry = setTimeout(expire, endsAt - Date.now())
      let timer
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          clearTimeout(expiry)
        },
        { once: true },
      )
      setQr({ image: qrCode, scanned: false })
      setStatus('请使用' + names[provider] + ' App 扫码。')
      const poll = async () => {
        if (signal.aborted) return
        if (Date.now() >= endsAt) return expire()
        try {
          const result = await send('source/qr/poll', { loginSessionId })
          if (signal.aborted) return
          if (result.status === 'expired' || Date.now() >= endsAt) return expire()
          if (result.status === 'success') return connected(result)
          if (result.status === 'scanned') {
            setQr({ image: qrCode, scanned: true })
            setStatus('请在手机上确认登录。')
          }
          timer = setTimeout(poll, 2000)
        } catch (error) {
          if (signal.aborted) return
          if (error.status === 401) return expire()
          cancel()
          setQr(null)
          setStatus(error.message || '扫码状态读取失败，请重新获取二维码。')
        }
      }
      timer = setTimeout(poll, 2000)
    } catch (error) {
      if (!signal.aborted) setStatus(error.message || '连接失败，请检查音源。')
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }

  return (
    <dialog
      className="mp-source-dialog"
      ref={dialog}
      aria-labelledby="music-source-title"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <form className="mp-add-modal mp-source-modal" onSubmit={submit}>
        <div className="mp-card-head">
          <div>
            <span className="mp-eyebrow">FOLIA SOURCES</span>
            <h3 id="music-source-title">连接在线音源</h3>
          </div>
          <button type="button" aria-label="关闭音源设置" className="mp-icon-button" onClick={close}>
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
              onClick={() => {
                if (id === provider) return
                reset()
                setBaseUrl('')
                setProvider(id)
                setMode(id === 'navidrome' ? 'token' : 'qr')
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="mp-muted">
          {provider === 'navidrome'
            ? '连接自己的 Navidrome 音乐库。密钥只用于本次连接。'
            : '需要已获授权的兼容网关。请确认服务地址可信，再用音乐 App 扫码或输入网关令牌。'}
        </p>
        <label>
          服务地址
          <input
            type="url"
            autoComplete="off"
            required
            value={baseUrl}
            placeholder="https://music.example.com"
            onChange={(e) => {
              reset()
              setBaseUrl(e.target.value)
            }}
          />
        </label>
        {provider !== 'navidrome' && (
          <div className="mp-login-mode" role="group" aria-label="音源登录方式">
            {['qr', 'token'].map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                className={mode === key ? 'is-active' : ''}
                onClick={() => {
                  if (mode !== key) {
                    reset()
                    setMode(key)
                  }
                }}
              >
                {key === 'qr' ? '扫码登录' : '网关 Token'}
              </button>
            ))}
          </div>
        )}
        {isQr ? (
          <div className="mp-qr-login">
            <div className="mp-qr-frame">
              {qr ? (
                <img
                  src={qr.image}
                  alt={names[provider] + '扫码二维码'}
                  onError={() => {
                    reset()
                    setStatus('二维码图片无法读取，请重新获取。')
                  }}
                />
              ) : (
                <div className="mp-qr-placeholder">
                  <Radio size={25} />
                  <span>等待获取二维码</span>
                </div>
              )}
            </div>
            <div className="mp-qr-copy">
              <strong>{qr?.scanned ? '已扫码，等待确认' : qr ? '等待扫码' : '扫码登录'}</strong>
              <span role="status">{status || '填写网关地址后获取二维码。'}</span>
            </div>
          </div>
        ) : (
          <label>
            {provider === 'navidrome' ? 'Navidrome API Key' : '网关 Token（可选）'}
            <input
              type="password"
              autoComplete="off"
              required={provider === 'navidrome'}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder="仅用于本次连接"
            />
          </label>
        )}
        <div className="mp-modal-actions">
          {!isQr && (
            <span role="status" className="mp-modal-status">
              {status}
            </span>
          )}
          <button type="button" className="mp-ghost-button" onClick={close}>
            取消
          </button>
          <button type="submit" className="mp-primary-button" disabled={loading || !baseUrl.trim()}>
            <Radio size={16} />
            {loading ? '正在连接…' : isQr ? (qr ? '刷新二维码' : '获取二维码') : '连接'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
