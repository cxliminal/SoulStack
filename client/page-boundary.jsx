import React, { useEffect, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import { Busy, go } from './common'

// Chrome, WebKit, Firefox and Vite's stylesheet preload helper. Ordinary
// render exceptions and failed API calls must never refresh the window.
const assetFailure =
  /^(Failed to fetch dynamically imported module:|Importing a module script failed\.?$|error loading dynamically imported module:|Unable to preload CSS for )/i
const reloadKey = 'soulstack.page-reload.v1'

async function recoverPage(signal) {
  // Both React.lazy and the browser can remember a rejected import for the
  // lifetime of this document. First check that we can get a fresh shell.
  const href = location.href
  try {
    if (Date.now() - Number(sessionStorage.getItem(reloadKey)) < 60_000) return false
    const response = await fetch('/', {
      cache: 'no-store',
      redirect: 'error',
      signal,
    })
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) return false
    if (!/src="\/assets\/index-[\w-]+\.js"/.test(await response.text())) return false
    if (signal.aborted || href !== location.href || !navigator.onLine) return false
    sessionStorage.setItem(reloadKey, String(Date.now()))
    location.reload()
    return true
  } catch {
    // Without session storage there is no way to prevent a reload loop.
    return false
  }
}

function PageFailure({ failure, canReload, offline }) {
  const resource = failure === 'asset'
  const blocked = canReload && !canReload()
  const [confirm, setConfirm] = useState(false)
  const recover = resource && !offline && navigator.onLine && !!canReload && !blocked
  const [checking, setChecking] = useState(!!recover)
  useEffect(() => {
    if (!recover) return
    const controller = new AbortController()
    setChecking(true)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)])
    recoverPage(signal).then((reloading) => {
      if (!reloading && !controller.signal.aborted) setChecking(false)
    })
    return () => controller.abort()
  }, [recover])
  if (recover && checking)
    return (
      <div role="status" className="loading">
        <Busy />
        正在重新打开…
      </div>
    )
  return (
    <div role="alert" className="loading page-error">
      <AlertCircle size={18} aria-hidden="true" />
      <span>
        {!navigator.onLine
          ? '当前离线，此页面还没有缓存'
          : resource
            ? '页面资源未能加载'
            : '页面暂时没能打开'}
      </span>
      {blocked && <span>刷新可能中断当前操作或丢失未保存的内容。</span>}
      {location.hash !== '#today' && (
        <button className="outline" onClick={() => go('today')}>
          回到今天
        </button>
      )}
      <button
        className="outline"
        onClick={() => (blocked && !confirm ? setConfirm(true) : location.reload())}
      >
        {blocked && confirm ? '仍要刷新' : '刷新页面'}
      </button>
    </div>
  )
}

export class PageBoundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError(error) {
    return { failed: assetFailure.test(error?.message) ? 'asset' : 'render' }
  }
  componentDidUpdate(previousProps) {
    if (this.state.failed && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ failed: false })
    }
  }
  render() {
    if (this.state.failed)
      return (
        <PageFailure
          failure={this.state.failed}
          canReload={this.props.canReload}
          offline={this.props.offline}
        />
      )
    return (
      <React.Suspense
        fallback={
          <div role="status" className="loading">
            <Busy />
            正在加载…
          </div>
        }
      >
        {this.props.children}
      </React.Suspense>
    )
  }
}
