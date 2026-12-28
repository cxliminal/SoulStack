import { LiquidTabs } from './liquid'
import { TemporalField } from './temporal-field'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bell,
  BellOff,
  BellRing,
  Cake,
  Check,
  CheckCircle2,
  Clock,
  GraduationCap,
  Moon,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from 'lucide-react'
import { Busy, api, formatDate, go, useStack } from './common'
import { PageShell } from './page-shell'
import {
  CHANNEL_CATEGORIES,
  EMAIL_SMTP_PRESETS,
  NOTIFICATION_PROVIDERS,
  NOTIFICATION_SCENARIOS,
  PERSONA_PRESETS,
  PROVIDER_MAP,
  SCENARIO_MAP,
  WECHAT_PUSH_MODES,
  fieldRequired,
  fieldVisible,
  isSecretField,
} from '../shared/notification-channels.mjs'
import { workspaceReminders } from '../shared/reminder-views.mjs'
import './notifications.css'

const reminderKinds = { task: '待办', project: '项目', milestone: '里程碑', block: '时间块', birthday: '生日' }

function beijingNowString() {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .format(new Date())
    .replaceAll('/', '-')
}

function defaultConfigFor(providerId) {
  const spec = PROVIDER_MAP[providerId]
  const cfg = {}
  for (const f of spec?.fields || []) {
    if (f.defaultValue !== undefined) cfg[f.key] = f.defaultValue
    else if (f.type === 'boolean') cfg[f.key] = false
    else cfg[f.key] = ''
  }
  return cfg
}

function ProviderBadge({ providerId }) {
  const spec = PROVIDER_MAP[providerId]
  if (!spec) return null
  return (
    <span
      className="notif-provider-pill"
      style={{ background: spec.badgeBg, color: spec.ink }}
    >
      <span className="notif-provider-dot" style={{ background: spec.color }} />
      {spec.shortName}
    </span>
  )
}

function ChannelEditorPanel({ editing, people, onSaved, onCancel }) {
  const isEdit = Boolean(editing?.id)
  const isBuiltin = Boolean(editing?.isBuiltin)
  const [provider, setProvider] = useState(editing?.provider || 'wechat_push')
  const [name, setName] = useState(editing?.name || '')
  const [personaTag, setPersonaTag] = useState(editing?.personaTag || '')
  const [personId, setPersonId] = useState(editing?.personId || '')
  const [accountLabel, setAccountLabel] = useState(editing?.accountLabel || '')
  const [bypassQuietHours, setBypassQuietHours] = useState(Boolean(editing?.bypassQuietHours))
  const [config, setConfig] = useState(() =>
    isEdit ? { ...defaultConfigFor(editing.provider), ...(editing.config || {}) } : defaultConfigFor('wechat_push'),
  )
  const [attachScenarios, setAttachScenarios] = useState(() => (isEdit ? [] : ['task', 'automation']))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const spec = PROVIDER_MAP[provider] || PROVIDER_MAP.wechat_push

  function switchProvider(nextId) {
    if (isEdit) return
    setProvider(nextId)
    setConfig(defaultConfigFor(nextId))
    setError('')
  }

  function applySmtpPreset(preset) {
    setConfig((prev) => ({
      ...prev,
      host: preset.host || prev.host,
      port: preset.port,
      secure: preset.secure,
    }))
  }

  function toggleAttachScenario(scId) {
    setAttachScenarios((prev) => (prev.includes(scId) ? prev.filter((x) => x !== scId) : [...prev, scId]))
  }

  async function submit(e) {
    e.preventDefault()
    if (saving) return
    setError('')
    setSaving(true)
    try {
      const payload = isEdit
        ? {
            op: 'update',
            id: editing.id,
            revision: editing.revision,
            name: name.trim(),
            personaTag: personaTag.trim(),
            personId: personId || null,
            accountLabel: accountLabel.trim(),
            bypassQuietHours,
            ...(isBuiltin ? {} : { config }),
          }
        : {
            op: 'create',
            provider,
            name: name.trim() || `${spec.name}`,
            personaTag: personaTag.trim(),
            personId: personId || null,
            accountLabel: accountLabel.trim(),
            bypassQuietHours,
            config,
            attachScenarios,
          }
      const res = await api('notifications/channels', payload)
      onSaved(res)
    } catch (err) {
      setError(err.message || '保存失败，请检查配置。')
    } finally {
      setSaving(false)
    }
  }

  const selectableProviders = NOTIFICATION_PROVIDERS.filter((p) => !p.builtinOnly)
  const wechatModeMeta =
    provider === 'wechat_push'
      ? WECHAT_PUSH_MODES.find((m) => m.id === (config.mode || 'wxpusher'))
      : null

  return (
    <form className="notif-editor-panel" onSubmit={submit} aria-label={isEdit ? '编辑通知通道' : '绑定新通知账号'}>
      <div className="line">
        <div>
          <h3 style={{ margin: '0 0 2px' }}>
            {isEdit ? `编辑通知账号 · ${editing.name}` : '绑定新的消息通知方式与账号'}
          </h3>
          <p className="meta" style={{ margin: 0 }}>
            {isEdit
              ? '密钥与授权码字段留空即可保持已保存凭据不变。'
              : '支持同一平台绑定多个不同账号（如工作飞书、生活微信、家人邮箱），再按场景自由组合路由。'}
          </p>
        </div>
        <button type="button" className="icon" aria-label="关闭绑定面板" onClick={onCancel}>
          <X size={18} />
        </button>
      </div>

      {!isEdit && (
        <div className="notif-provider-groups">
          {CHANNEL_CATEGORIES.filter((c) => c.id !== 'desktop').map((cat) => {
            const list = selectableProviders.filter((p) => p.category === cat.id)
            if (!list.length) return null
            return (
              <div key={cat.id}>
                <div className="notif-provider-group-label">{cat.label}</div>
                <div className="notif-provider-grid">
                  {list.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={'notif-provider-card' + (provider === p.id ? ' selected' : '')}
                      onClick={() => switchProvider(p.id)}
                    >
                      <div className="notif-provider-card-title">
                        <span className="row" style={{ gap: 6 }}>
                          <span className="notif-provider-dot" style={{ background: p.color }} />
                          {p.name}
                        </span>
                        {p.directToPerson && <span className="notif-chip">直推个人</span>}
                      </div>
                      <span className="notif-provider-card-desc">{p.summary}</span>
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className="notif-guide-box">
        <strong>{spec.name} · 接入说明：</strong>
        {wechatModeMeta ? wechatModeMeta.hint : spec.guide}
      </div>

      <div className="notif-form-grid">
        <label className="notif-field">
          账号 / 通道名称 *
          <input
            data-focus
            required
            maxLength={80}
            aria-label="通道名称"
            value={name}
            placeholder={`例如：我的${spec.shortName} / 赢销通工作群`}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <label className="notif-field">
          账号备注摘要（可选）
          <input
            maxLength={160}
            aria-label="账号备注摘要"
            value={accountLabel}
            placeholder="留空自动生成，如：张三的企业微信 / 私人邮箱"
            onChange={(e) => setAccountLabel(e.target.value)}
          />
        </label>

        <div className="notif-field">
          <span>适用人群 / 场景角色标签（可选）</span>
          <input
            maxLength={60}
            aria-label="适用人群标签"
            value={personaTag}
            placeholder="如：本人 · 工作、本人 · 生活、家人"
            onChange={(e) => setPersonaTag(e.target.value)}
          />
          <div className="notif-preset-bar" style={{ marginTop: 2 }}>
            {PERSONA_PRESETS.map((tag) => (
              <button
                key={tag}
                type="button"
                className={'notif-preset-btn' + (personaTag === tag ? ' active' : '')}
                onClick={() => setPersonaTag(personaTag === tag ? '' : tag)}
              >
                {tag}
              </button>
            ))}
          </div>
        </div>

        <label className="notif-field">
          关联人脉人物（可选）
          <select aria-label="关联人脉人物" value={personId} onChange={(e) => setPersonId(e.target.value)}>
            <option value="">不限定具体联系人（本人或群组）</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
                {p.organization ? ` · ${p.organization}` : ''}
              </option>
            ))}
          </select>
          <small>绑定后可一眼识别该账号对应哪位人脉或协作者。</small>
        </label>

        {!isBuiltin && provider === 'email_smtp' && (
          <div className="notif-field full">
            <span>常用邮箱快捷预设</span>
            <div className="notif-preset-bar">
              {EMAIL_SMTP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={'notif-preset-btn' + (config.host === preset.host && preset.host ? ' active' : '')}
                  title={preset.hint}
                  onClick={() => applySmtpPreset(preset)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {!isBuiltin &&
          spec.fields.map((f) => {
            if (!fieldVisible(f, config)) return null
            const req = fieldRequired(f, config) && !(isEdit && isSecretField(f) && editing?.hasSecrets?.[f.key])
            const maskedHint = isEdit && isSecretField(f) ? editing?.maskedSecrets?.[f.key] : ''

            if (f.type === 'select') {
              return (
                <label key={f.key} className="notif-field">
                  {f.label}
                  {req ? ' *' : ''}
                  <select
                    aria-label={f.label}
                    value={config[f.key] ?? f.defaultValue ?? ''}
                    onChange={(e) => setConfig((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  >
                    {f.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              )
            }
            if (f.type === 'boolean') {
              return (
                <div key={f.key} className="notif-field" style={{ justifyContent: 'center' }}>
                  <label className="notif-check-row">
                    <input
                      type="checkbox"
                      checked={Boolean(config[f.key])}
                      onChange={(e) => setConfig((prev) => ({ ...prev, [f.key]: e.target.checked }))}
                    />
                    {f.label}
                  </label>
                </div>
              )
            }
            return (
              <label key={f.key} className={'notif-field' + (f.type === 'secret_url' || f.key === 'url' ? ' full' : '')}>
                {f.label}
                {req ? ' *' : ''}
                <input
                  type={isSecretField(f) ? 'password' : f.type === 'number' ? 'number' : 'text'}
                  required={req}
                  aria-label={f.label}
                  autoComplete="off"
                  value={config[f.key] ?? ''}
                  placeholder={maskedHint ? `已保存 (${maskedHint})，留空保持不变` : f.placeholder || ''}
                  onChange={(e) => setConfig((prev) => ({ ...prev, [f.key]: e.target.value }))}
                />
              </label>
            )
          })}

        {!isEdit && (
          <div className="notif-field full">
            <span>绑定成功后自动接入以下通知场景</span>
            <div className="notif-preset-bar">
              {NOTIFICATION_SCENARIOS.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  className={'notif-preset-btn' + (attachScenarios.includes(sc.id) ? ' active' : '')}
                  onClick={() => toggleAttachScenario(sc.id)}
                >
                  {attachScenarios.includes(sc.id) && <Check size={12} style={{ marginRight: 3 }} />}
                  {sc.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="notif-field full">
          <label className="notif-check-row">
            <input
              type="checkbox"
              checked={bypassQuietHours}
              onChange={(e) => setBypassQuietHours(e.target.checked)}
            />
            允许在免打扰时段穿透发送（适合静默邮件或紧急强提醒账号）
          </label>
        </div>
      </div>

      {error && <div className="warning">{error}</div>}

      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="outline" disabled={saving} onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="primary" disabled={saving}>
          {saving ? <Busy /> : <Check size={15} />}
          {isEdit ? '保存通道设置' : '确认绑定账号'}
        </button>
      </div>
    </form>
  )
}

export function NotificationsPage({ onBack, refreshPermission, initialTab }) {
  const { data, permission, open, refresh, toast } = useStack()
  const [clockText, setClockText] = useState(beijingNowString)
  const [tab, setTab] = useState(initialTab === 'upcoming' ? 'upcoming' : 'channels')
  const [hub, setHub] = useState(data.notifications || null)
  const routeWrites = useRef({ tail: Promise.resolve(), routes: null, count: 0 })
  const [checking, setChecking] = useState(false)
  const [editorState, setEditorState] = useState(null) // null | { mode: 'create' } | channelObj
  const [testingId, setTestingId] = useState(null)
  const [testingRoute, setTestingRoute] = useState(null)
  const [logFilter, setLogFilter] = useState('all')
  const [quietDraft, setQuietDraft] = useState(null)
  const quiet = quietDraft || hub?.settings || data.notifications?.settings || {}
  const { quietHoursEnabled: quietEnabled = false, quietStart = '22:30', quietEnd = '08:00' } = quiet
  const [savingQuiet, setSavingQuiet] = useState(false)

  useEffect(() => {
    if (data.notifications) setHub(data.notifications)
  }, [data.notifications])

  useEffect(() => {
    const t = setInterval(() => setClockText(beijingNowString()), 1000)
    return () => clearInterval(t)
  }, [])

  const channels = hub?.channels || data.notifications?.channels || []
  const routes = hub?.routes || data.notifications?.routes || []
  const deliveries = hub?.deliveries || data.notifications?.deliveries || []

  const people = useMemo(
    () => (data.records || []).filter((r) => r.kind === 'person' && !r.deletedAt),
    [data.records],
  )
  const personById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people])
  const channelById = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels])
  const routeByScenario = useMemo(() => new Map(routes.map((r) => [r.scenario, r])), [routes])

  const upcoming = useMemo(
    () => workspaceReminders(data).filter((r) => r.status === 'pending'),
    [data],
  )

  const kpis = useMemo(() => {
    const enabledCount = channels.filter((c) => c.enabled).length
    const externalCount = channels.filter((c) => !c.isBuiltin).length
    const activeScenarios = routes.filter((r) => r.enabled && r.channelIds.some((cid) => channelById.get(cid)?.enabled)).length
    const attempted = deliveries.filter((d) => d.status !== 'skipped_quiet')
    const sent = attempted.filter((d) => d.status === 'sent').length
    const rate = attempted.length ? Math.round((sent / attempted.length) * 100) + '%' : '—'
    return { enabledCount, totalCount: channels.length, externalCount, activeScenarios, sent, attempted: attempted.length, rate }
  }, [channels, routes, deliveries, channelById])

  const filteredDeliveries = useMemo(() => {
    if (logFilter === 'all') return deliveries
    return deliveries.filter((d) => d.status === logFilter)
  }, [deliveries, logFilter])

  async function handleCheckPermission() {
    setChecking(true)
    try {
      await refreshPermission?.(true)
    } finally {
      setChecking(false)
    }
  }

  async function handleToggleChannel(ch) {
    try {
      const res = await api('notifications/channels', { op: 'toggle', id: ch.id, revision: ch.revision, enabled: !ch.enabled })
      setHub((prev) => ({ ...prev, ...res.hub }))
      await refresh()
      toast(ch.enabled ? `已停用「${ch.name}」` : `已启用「${ch.name}」`)
    } catch (err) {
      toast(err.message)
    }
  }

  async function handleDeleteChannel(ch) {
    try {
      const res = await api('notifications/channels', { op: 'delete', id: ch.id, revision: ch.revision })
      setHub((prev) => ({ ...prev, ...res.hub }))
      await refresh()
      toast(`已移除通道「${ch.name}」`)
    } catch (err) {
      toast(err.message)
    }
  }

  async function handleTestChannel(ch) {
    setTestingId(ch.id)
    try {
      const res = await api(`notifications/channels/${encodeURIComponent(ch.id)}/test`, { revision: ch.revision })
      if (res.hub) setHub((prev) => ({ ...prev, ...res.hub }))
      if (res.stale) toast('通道已变更，测试结果仅适用于原配置，请确认新配置后再测。')
      else if (res.status === 'unknown') toast('测试送达状态未知，请先核对接收端。')
      else if (res.ok) toast(`测试成功 · ${res.detail} (${res.latencyMs}ms)`)
      else toast(`测试失败 · ${res.error}`)
    } catch (err) {
      toast(err.message || '发送测试失败')
    } finally {
      setTestingId(null)
    }
  }

  function handleRouteChange(scenario, change) {
    const queue = routeWrites.current
    if (!queue.count) queue.routes = new Map(routeByScenario)
    queue.count++
    queue.tail = queue.tail.then(async () => {
      const cur = queue.routes.get(scenario) || { scenario, enabled: true, channelIds: [] }
      const patch = change(cur)
      const nextHub = await api('notifications/routes', { scenario, revision: cur.revision, ...patch })
      queue.routes = new Map(nextHub.routes.map(r => [r.scenario, r]))
      setHub(nextHub)
      await refresh()
    }).catch(async (err) => {
      toast(err.message || '保存场景路由失败')
      await refresh()
    }).finally(() => { queue.count-- })
    return queue.tail
  }

  async function handleTestRoute(scenario) {
    setTestingRoute(scenario)
    try {
      await routeWrites.current.tail
      const res = await api(`notifications/routes/${encodeURIComponent(scenario)}/test`, {})
      if (res.hub) setHub((prev) => ({ ...prev, ...res.hub }))
      if (res.ok) {
        if (res.skipped) toast('该场景当前未开启或没有已启用通道')
        else toast(`场景测试已发送：成功 ${res.sentCount} 个通道${res.failedCount ? `，失败 ${res.failedCount} 个` : ''}`)
      } else {
        toast(`场景测试失败：${res.error}`)
      }
    } catch (err) {
      toast(err.message || '场景测试失败')
    } finally {
      setTestingRoute(null)
    }
  }

  async function handleSaveQuietHours(e) {
    e.preventDefault()
    setSavingQuiet(true)
    try {
      const nextHub = await api('notifications/settings', {
        revision: quiet.revision,
        quietHoursEnabled: quietEnabled,
        quietStart,
        quietEnd,
      })
      setHub((prev) => ({ ...prev, ...nextHub }))
      setQuietDraft(null)
      toast('免打扰时段设置已保存')
      await refresh()
    } catch (err) {
      if (err.status === 409) {
        await refresh()
        setQuietDraft(null)
      }
      toast(err.message || '保存免打扰设置失败')
    } finally {
      setSavingQuiet(false)
    }
  }

  async function handleClearLogs() {
    try {
      const nextHub = await api('notifications/deliveries/clear', {})
      setHub((prev) => ({ ...prev, ...nextHub }))
      toast('投递日志已清空')
    } catch (err) {
      toast(err.message)
    }
  }

  return (
    <PageShell
      title="多通道消息通知中心"
      subtitle="支持微信、企业微信、飞书、钉钉、邮件、Bark、Telegram 与 macOS 桌面端，按不同场景与人群自由绑定多个账号并分流推送"
      badge={
        <span className={'sp-pill ' + (kpis.enabledCount > 0 ? 'ok' : 'warn')}>
          已启用 {kpis.enabledCount} 个通道
        </span>
      }
      onBack={onBack}
      headerActions={
        <div className="row wrap">
          <button type="button" className="outline" onClick={() => go('birthdays')}>
            <Cake size={15} /> 生日提醒
          </button>
          <button type="button" className="outline" onClick={() => go('review-settings')}>
            <GraduationCap size={15} /> 复习提醒
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              setTab('channels')
              setEditorState({ mode: 'create' })
            }}
          >
            <Plus size={15} /> 绑定新账号 / 通道
          </button>
        </div>
      }
    >
      {/* Top KPI Summary */}
      <div className="sp-kpi-grid">
        <div className="sp-kpi-card">
          <span className="sp-kpi-label"><BellRing size={14} /> 已绑定通道</span>
          <strong className="sp-kpi-value accent">{kpis.enabledCount} / {kpis.totalCount}</strong>
          <span className="sp-kpi-sub">含 {kpis.externalCount} 个外部平台账号</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label"><Sparkles size={14} /> 场景路由覆盖</span>
          <strong className="sp-kpi-value ok">{kpis.activeScenarios} / {NOTIFICATION_SCENARIOS.length}</strong>
          <span className="sp-kpi-sub">待办 · 生日 · 专注 · 复习 · 自动化</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label"><CheckCircle2 size={14} /> 近期投递成功率</span>
          <strong className="sp-kpi-value">{kpis.rate}</strong>
          <span className="sp-kpi-sub">最近 {kpis.attempted} 次实发成功 {kpis.sent} 次</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label"><Clock size={14} /> 北京时间校准</span>
          <strong className="sp-kpi-value" style={{ fontSize: 18, marginTop: 4 }}>{clockText.slice(11)}</strong>
          <span className="sp-kpi-sub">待触发提醒 {upcoming.length} 条</span>
        </div>
      </div>

      {/* Main Navigation Tabs */}
      <LiquidTabs className="notif-tabs" role="tablist" aria-label="通知中心分页">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'channels'}
          className={tab === 'channels' ? 'active' : ''}
          onClick={() => setTab('channels')}
        >
          通道与账号 ({channels.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'routes'}
          className={tab === 'routes' ? 'active' : ''}
          onClick={() => setTab('routes')}
        >
          场景路由与免打扰
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'logs'}
          className={tab === 'logs' ? 'active' : ''}
          onClick={() => setTab('logs')}
        >
          投递日志 ({deliveries.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'upcoming'}
          className={tab === 'upcoming' ? 'active' : ''}
          onClick={() => setTab('upcoming')}
        >
          即将触发 ({upcoming.length})
        </button>
      </LiquidTabs>

      {/* TAB 1: CHANNELS & ACCOUNTS */}
      {tab === 'channels' && (
        <div>
          {editorState && (
            <ChannelEditorPanel
              key={editorState.id || 'new'}
              editing={editorState.id ? editorState : null}
              people={people}
              onCancel={() => setEditorState(null)}
              onSaved={async (res) => {
                setEditorState(null)
                if (res.hub) setHub((prev) => ({ ...prev, ...res.hub }))
                await refresh()
                toast(editorState.id ? `已更新「${res.channel?.name}」` : `已绑定新通知账号「${res.channel?.name}」`)
              }}
            />
          )}

          <div className="notif-channels-grid" data-view="notification-channels">
            {channels.map((ch) => {
              const spec = PROVIDER_MAP[ch.provider] || {}
              const person = ch.personId ? personById.get(ch.personId) : null
              const boundScenarios = routes
                .filter((r) => r.enabled && r.channelIds.includes(ch.id))
                .map((r) => SCENARIO_MAP[r.scenario]?.label)
                .filter(Boolean)

              return (
                <article
                  key={ch.id}
                  className={'notif-chan-card' + (!ch.enabled ? ' is-disabled' : '')}
                  style={{ '--chan-color': spec.color || '#5b9bd5' }}
                >
                  <div className="line">
                    <ProviderBadge providerId={ch.provider} />
                    <span className={'notif-chip ' + (ch.enabled ? 'ok' : '')}>
                      {ch.enabled ? '已启用' : '已停用'}
                    </span>
                  </div>

                  <div>
                    <h3 className="notif-chan-name">{ch.name}</h3>
                    <div className="notif-chan-account">{ch.accountLabel}</div>
                  </div>

                  <div className="notif-chan-tags">
                    {ch.personaTag && <span className="notif-chip">{ch.personaTag}</span>}
                    {person && (
                      <span className="notif-chip">
                        <UserRound size={11} /> {person.title}
                      </span>
                    )}
                    {ch.bypassQuietHours && (
                      <span className="notif-chip warn">
                        <Moon size={11} /> 穿透免打扰
                      </span>
                    )}
                    {ch.isBuiltin && (
                      <span className={'notif-chip ' + (permission?.status === 'granted' ? 'ok' : 'warn')}>
                        <ShieldCheck size={11} />
                        {permission?.status === 'granted' ? 'macOS 已授权' : '待检查 macOS 权限'}
                      </span>
                    )}
                  </div>

                  <div className="meta" style={{ fontSize: 12 }}>
                    {boundScenarios.length
                      ? `已接入场景：${boundScenarios.join('、')}`
                      : '尚未分配到默认场景（可在「场景路由」勾选）'}
                  </div>

                  {ch.lastTestStatus && (
                    <div className={'notif-chip ' + (ch.lastTestStatus === 'ok' ? 'ok' : 'err')} style={{ width: 'fit-content' }}>
                      {ch.lastTestStatus === 'ok' ? (
                        <>
                          <CheckCircle2 size={12} /> 最近测试通过 · {formatDate(ch.lastTestAt, true)}
                        </>
                      ) : (
                        <>
                          <AlertTriangle size={12} /> {ch.lastTestError || '最近测试失败'}
                        </>
                      )}
                    </div>
                  )}

                  <div className="notif-chan-foot">
                    <div className="notif-chan-actions">
                      <button
                        type="button"
                        className="notif-btn-sm"
                        disabled={testingId === ch.id}
                        onClick={() => handleTestChannel(ch)}
                      >
                        {testingId === ch.id ? <Busy /> : <Send size={13} />}
                        发送测试
                      </button>
                      {ch.isBuiltin && (
                        <button
                          type="button"
                          className="notif-btn-sm"
                          disabled={checking}
                          onClick={handleCheckPermission}
                        >
                          <RefreshCw size={13} className={checking ? 'spin' : ''} />
                          系统授权
                        </button>
                      )}
                    </div>
                    <div className="notif-chan-actions">
                      <button
                        type="button"
                        className="notif-btn-sm"
                        aria-label={'编辑 ' + ch.name}
                        onClick={() => setEditorState(ch)}
                      >
                        <Pencil size={13} />
                        编辑
                      </button>
                      <button
                        type="button"
                        className="notif-btn-sm"
                        aria-label={(ch.enabled ? '停用 ' : '启用 ') + ch.name}
                        onClick={() => handleToggleChannel(ch)}
                      >
                        <Power size={13} />
                        {ch.enabled ? '停用' : '启用'}
                      </button>
                      {!ch.isBuiltin && (
                        <button
                          type="button"
                          className="notif-btn-sm danger"
                          aria-label={'删除 ' + ch.name}
                          onClick={() => handleDeleteChannel(ch)}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        </div>
      )}

      {/* TAB 2: SCENARIO ROUTING & QUIET HOURS */}
      {tab === 'routes' && (
        <div data-view="notification-routes">
          <div className="notif-routes-list">
            {NOTIFICATION_SCENARIOS.map((sc) => {
              const route = routeByScenario.get(sc.id) || { scenario: sc.id, enabled: true, channelIds: [] }
              const toggleChan = (cid) => {
                handleRouteChange(sc.id, (current) => ({
                  channelIds: current.channelIds.includes(cid)
                    ? current.channelIds.filter((x) => x !== cid)
                    : [...current.channelIds, cid],
                }))
              }
              return (
                <section key={sc.id} className={'notif-route-card' + (!route.enabled ? ' muted' : '')}>
                  <div className="line wrap">
                    <div>
                      <div className="row" style={{ gap: 8 }}>
                        <strong style={{ fontSize: 15 }}>{sc.label}</strong>
                        <span className={'notif-chip ' + (route.enabled ? 'ok' : '')}>
                          {route.enabled ? `已选 ${route.channelIds.length} 个通道` : '已静音'}
                        </span>
                      </div>
                      <div className="meta" style={{ fontSize: 12.5 }}>{sc.description}</div>
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="notif-btn-sm"
                        disabled={!route.enabled || testingRoute === sc.id}
                        onClick={() => handleTestRoute(sc.id)}
                      >
                        {testingRoute === sc.id ? <Busy /> : <Send size={13} />}
                        测试本场景
                      </button>
                      <button
                        type="button"
                        className="notif-btn-sm"
                        onClick={() => handleRouteChange(sc.id, (current) => ({ enabled: !current.enabled }))}
                      >
                        {route.enabled ? <BellOff size={13} /> : <Bell size={13} />}
                        {route.enabled ? '静音此场景' : '开启此场景'}
                      </button>
                    </div>
                  </div>

                  <div className="notif-route-chips" role="group" aria-label={sc.label + '推送通道'}>
                    {channels.map((ch) => {
                      const spec = PROVIDER_MAP[ch.provider] || {}
                      const selected = route.channelIds.includes(ch.id)
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          aria-pressed={selected}
                          className={
                            'notif-route-chip' +
                            (selected ? ' selected' : '') +
                            (!ch.enabled ? ' disabled-chan' : '')
                          }
                          style={{
                            '--chan-color': spec.color || '#5b9bd5',
                            '--chan-bg': spec.badgeBg || '#e7f2fd',
                            '--chan-ink': spec.ink || '#2f699f',
                          }}
                          onClick={() => toggleChan(ch.id)}
                        >
                          <span className="notif-provider-dot" style={{ background: spec.color || '#5b9bd5' }} />
                          <span>{ch.name}</span>
                          {ch.personaTag && <small style={{ opacity: 0.75 }}>({ch.personaTag})</small>}
                          {!ch.enabled && <small>· 已停用</small>}
                          {selected && <Check size={13} />}
                        </button>
                      )
                    })}
                    <button
                      type="button"
                      className="notif-route-chip"
                      style={{ borderStyle: 'dashed', color: 'var(--purple)' }}
                      onClick={() => {
                        setTab('channels')
                        setEditorState({ mode: 'create' })
                      }}
                    >
                      <Plus size={13} /> 绑定更多账号
                    </button>
                  </div>
                </section>
              )
            })}
          </div>

          <form className="notif-quiet-card" onSubmit={handleSaveQuietHours}>
            <div className="line wrap">
              <div className="row" style={{ gap: 8 }}>
                <Moon size={18} color="var(--st-active-ink)" />
                <div>
                  <strong style={{ color: 'var(--st-active-ink)' }}>免打扰时段（Quiet Hours）</strong>
                  <div className="meta" style={{ fontSize: 12.5 }}>
                    开启后，在此时段内普通通道会自动静默跳过，仅勾选了「穿透免打扰」的通道正常推送（北京时间）。
                  </div>
                </div>
              </div>
              <label className="notif-check-row">
                <input
                  type="checkbox"
                  checked={quietEnabled}
                  disabled={savingQuiet}
                  onChange={(e) => setQuietDraft({ ...quiet, quietHoursEnabled: e.target.checked })}
                />
                启用免打扰
              </label>
            </div>
            <div className="notif-quiet-inputs">
              <label className="row" style={{ gap: 6, fontSize: 13 }}>
                开始时间
                <TemporalField
                  type="time"
                  aria-label="免打扰开始时间"
                  value={quietStart}
                  disabled={savingQuiet}
                  onChange={(e) => setQuietDraft({ ...quiet, quietStart: e.target.value })}
                />
              </label>
              <span className="meta">至</span>
              <label className="row" style={{ gap: 6, fontSize: 13 }}>
                结束时间
                <TemporalField
                  type="time"
                  aria-label="免打扰结束时间"
                  value={quietEnd}
                  disabled={savingQuiet}
                  onChange={(e) => setQuietDraft({ ...quiet, quietEnd: e.target.value })}
                />
              </label>
              <button type="submit" className="primary" style={{ minHeight: 34 }} disabled={savingQuiet}>
                {savingQuiet ? <Busy /> : <Check size={14} />}
                保存免打扰设置
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 3: DELIVERY AUDIT LOGS */}
      {tab === 'logs' && (
        <div className="soul-page-card" data-view="notification-logs">
          <div className="line wrap" style={{ marginBottom: 14 }}>
            <div className="notif-preset-bar">
              {[
                ['all', '全部'],
                ['sent', '已送达'],
                ['failed', '发送失败'],
                ['skipped_quiet', '免打扰跳过'],
              ].map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={'notif-preset-btn' + (logFilter === k ? ' active' : '')}
                  onClick={() => setLogFilter(k)}
                >
                  {label}
                </button>
              ))}
            </div>
            {deliveries.length > 0 && (
              <button type="button" className="notif-btn-sm danger" onClick={handleClearLogs}>
                <Trash2 size={13} /> 清空日志
              </button>
            )}
          </div>

          {filteredDeliveries.length ? (
            <div className="notif-log-list">
              {filteredDeliveries.map((d) => (
                <div key={d.id} className={'notif-log-row ' + d.status}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="row wrap" style={{ gap: 6, marginBottom: 4 }}>
                      <ProviderBadge providerId={d.provider} />
                      <strong>{d.channelName || '已删除通道'}</strong>
                      <span className="notif-chip">
                        {SCENARIO_MAP[d.scenario]?.label || (d.scenario === 'manual' ? '手动测试' : d.scenario)}
                      </span>
                      <span className="meta" style={{ fontSize: 12 }}>
                        {formatDate(d.createdAt, true)}
                        {d.latencyMs > 0 ? ` · ${d.latencyMs}ms` : ''}
                      </span>
                    </div>
                    <div style={{ fontSize: 13.5, fontWeight: 500 }}>{d.title}</div>
                    {d.error && (
                      <div className="meta" style={{ fontSize: 12, color: 'var(--st-overdue-ink)' }}>
                        原因：{d.error}
                      </div>
                    )}
                  </div>
                  <span
                    className={
                      'notif-chip ' +
                      (d.status === 'sent' ? 'ok' : d.status === 'failed' ? 'err' : d.status === 'unknown' ? 'warn' : '')
                    }
                  >
                    {d.status === 'sent'
                      ? '已送达'
                      : d.status === 'failed'
                        ? '发送失败'
                        : d.status === 'unknown'
                          ? '未核实'
                          : '免打扰跳过'}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="meta">暂无符合条件的投递记录。点击通道卡片上的「发送测试」即可验证并在此查看详细回执。</p>
          )}
        </div>
      )}

      {/* TAB 4: UPCOMING SCHEDULED REMINDERS */}
      {tab === 'upcoming' && (
        <div className="soul-page-card" data-view="notification-upcoming">
          <div className="sp-section-head">
            <h3>
              <Bell size={16} color="var(--purple)" /> 即将触发的提醒时间线 ({upcoming.length})
            </h3>
          </div>
          {upcoming.length ? (
            <div className="sp-info-list">
              {upcoming.map((item) => {
                const route = routeByScenario.get(item.kind === 'birthday' ? 'birthday' : 'task')
                const effectiveIds = route?.enabled ? item.channelIds ?? route.channelIds : []
                const targetNames = effectiveIds
                  .map((cid) => channelById.get(cid))
                  .filter((c) => c && c.enabled)
                  .map((c) => c.name)
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="sp-info-row clickable"
                    onClick={() => (item.kind === 'block' ? go('tasks/calendar/' + item.date) : open(item.id))}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div className="row" style={{ marginBottom: 2 }}>
                        <span className={'sp-pill ' + (item.kind === 'birthday' ? 'warn' : 'purple')}>
                          {reminderKinds[item.kind]}
                        </span>
                        <strong className="truncate">{item.title}</strong>
                      </div>
                      <div className="meta">
                        {item.time.replace('T', ' ')}{item.label && ' · ' + item.label} · 推送至{' '}
                        {targetNames.length ? targetNames.join('、') : '未配置启用通道'}
                      </div>
                    </div>
                    <span className="sp-pill">待提醒</span>
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="meta">当前没有排期中的未来提醒。给待办设置提醒时间或为联系人添加生日后将自动在此排程。</p>
          )}
        </div>
      )}
    </PageShell>
  )
}
