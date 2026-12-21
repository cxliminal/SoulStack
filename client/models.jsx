import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown, RefreshCw, Check, SlidersHorizontal } from 'lucide-react'
import {
  DEFAULT_PROVIDER,
  normalizeSelection,
  providerInfo,
  providers as defaultProviders,
} from '../shared/providers.mjs'
import { api, Busy, Modal, useStack } from './common'

const effortNames = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '极高',
  ultra: '超高',
  persistent: '持久',
}
const effortName = (value) => (value ? effortNames[value] || value : '自动')
const modelName = (id, provider = DEFAULT_PROVIDER) => {
  if (!id) return providerInfo(provider).followLabel
  const base = id.includes('/') ? id.slice(id.indexOf('/') + 1) : id
  return base
    .replace(/^gpt-/, 'GPT-')
    .replace(/^gemini-/, 'Gemini-')
    .replace(/^claude-/, 'Claude-')
    .replace(/^deepseek-/, 'DeepSeek-')
    .replace(/^minimax-/, 'MiniMax-')
    .replace(/^kimi-/, 'Kimi-')
    .replace(/^glm-/, 'GLM-')
    .replace(/^mimo-/, 'MiMo-')
    .replace(/^hy4std$/i, 'Hunyuan 4 Std')
    .replace(/^hy4flash-free$/i, 'Hunyuan 4 Flash (Free)')
    .replace(/^hy4flash$/i, 'Hunyuan 4 Flash')
    .replace(/^seed-/, 'Seed-')
    .replace(/-([a-z])/g, (s) => s.toUpperCase())
}

export const selectionName = (selection) => {
  const current = normalizeSelection(selection, initial)
  const provider = providerInfo(current.provider)
  const base = current.model ? `${provider.shortLabel} · ${modelName(current.model, current.provider)}` : provider.followLabel
  return base + ' · ' + effortName(current.effort)
}

const initial = { provider: DEFAULT_PROVIDER, model: null, effort: 'low' }

export function ModelButton() {
  const { data, override, edit } = useStack()
  const current = normalizeSelection(override || data.defaults, initial)
  const label = (override ? '本次 · ' : '') + selectionName(current)
  return (
    <button
      type="button"
      className={'model-trigger' + (override ? ' temporary' : '')}
      aria-label={label + '，选择模型和推理强度'}
      title={(override ? '仅本次使用' : '默认设置') + ' · ' + selectionName(current)}
      onClick={() => edit({ special: 'models' })}
    >
      <SlidersHorizontal size={14} />
      <span className="truncate">{label}</span>
      <ChevronDown size={13} />
    </button>
  )
}

export function ModelDialog({ defaultOnly = false, onClose, embedded = false }) {
  const { data, override, setOverride, refresh, toast } = useStack()
  const defaults = normalizeSelection(data.defaults, initial)
  const [value, setValue] = useState(() => normalizeSelection((!defaultOnly && override) || defaults, initial))
  const [catalog, setCatalog] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const latest = useRef(0)

  async function reload(provider = value.provider, force = false) {
    const call = ++latest.current
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ provider })
      if (force) params.set('refresh', '1')
      const response = await api('models?' + params.toString())
      if (call === latest.current) setCatalog(response)
    } catch (e) {
      if (call === latest.current) {
        setCatalog(null)
        setError(e.message)
      }
    } finally {
      if (call === latest.current) setLoading(false)
    }
  }

  useEffect(() => {
    reload(value.provider)
    return () => {
      latest.current++
    }
  }, [])

  const providerList = catalog?.providers || defaultProviders
  const activeProvider = providerInfo(value.provider)
  const catalogMatches = catalog?.provider === value.provider
  const models = catalogMatches ? catalog.models || [] : []
  const selected = models.find((m) => m.id === value.model)
  const fallbackEfforts = value.provider === DEFAULT_PROVIDER ? ['low'] : []
  const levels = selected ? selected.efforts : catalogMatches ? catalog.autoEfforts || [] : fallbackEfforts
  const missing = !!value.model && !selected
  const invalid = missing || (value.effort !== null && !levels.includes(value.effort))
  const busy = loading || saving

  function chooseProvider(nextProvider) {
    if (nextProvider === value.provider) return
    setCatalog(null)
    setValue({ provider: nextProvider, model: null, effort: nextProvider === DEFAULT_PROVIDER ? 'low' : null })
    reload(nextProvider)
  }

  function chooseModel(id) {
    const target = models.find((m) => m.id === id)
    const supported = target ? target.efforts : catalogMatches ? catalog.autoEfforts || [] : fallbackEfforts
    setValue({
      ...value,
      model: id || null,
      effort: supported.includes(value.effort) ? value.effort : null,
    })
  }

  function applyOnce() {
    const same =
      value.provider === defaults.provider && value.model === defaults.model && value.effort === defaults.effort
    setOverride(same ? null : value)
    onClose()
  }

  async function save() {
    setSaving(true)
    setError('')
    try {
      const result = await api('models', value)
      setOverride(null)
      await refresh()
      onClose()
      toast('已设为默认 · ' + selectionName(result.defaults))
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={defaultOnly ? 'AI 模型与引擎中心' : '切换本次模型与推理强度'}
      subtitle="配置本机 CLI AI 引擎、模型版本与推理深度，统一驱动对话提案、语音通话、定时任务、会议纪要与 SQL 副驾驶"
      badge={<span className="sp-pill purple">当前默认：{selectionName(defaults)}</span>}
      embedded={embedded}
      card={false}
      onClose={() => {
        if (!saving) onClose()
      }}
    >
      <div className="sp-two-col">
        <div className="soul-page-card">
          <div className="model-form">
            <fieldset disabled={busy} className="provider-field">
              <legend>选择本机 AI 引擎 ({providerList.length} 个已支持)</legend>
              <div className="provider-list">
                {providerList.map((item) => (
                  <label key={item.id} className={value.provider === item.id ? 'selected' : ''}>
                    <input
                      type="radio"
                      name="provider"
                      value={item.id}
                      aria-label={item.label}
                      checked={value.provider === item.id}
                      onChange={() => chooseProvider(item.id)}
                    />
                    <span>{item.label}</span>
                    <small>{item.id}</small>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="line">
              <label htmlFor="model-choices">模型选择（可用 {models.length} 个）</label>
              <button type="button" className="subtle" disabled={busy} onClick={() => reload(value.provider, true)}>
                {loading ? <Busy /> : <RefreshCw size={14} />}
                {loading ? '正在读取' : '刷新本机目录'}
              </button>
            </div>
            <select
              id="model-choices"
              data-focus
              value={value.model || ''}
              disabled={busy}
              onChange={(e) => chooseModel(e.target.value)}
            >
              <option value="">{activeProvider.followLabel}</option>
              {missing && (
                <option value={value.model} disabled>
                  {modelName(value.model, value.provider)}
                  {loading ? '' : '（不可用）'}
                </option>
              )}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <fieldset disabled={busy} className="effort-field">
              <legend>推理强度档位</legend>
              <div className="effort-list">
                {[null, ...levels].map((level) => (
                  <label key={level || 'auto'} className={value.effort === level ? 'selected' : ''}>
                    <input
                      type="radio"
                      name="effort"
                      value={level || 'auto'}
                      aria-label={effortName(level)}
                      checked={value.effort === level}
                      onChange={() => setValue({ ...value, effort: level })}
                    />
                    <span>{effortName(level)}</span>
                    <small>{level || 'auto'}</small>
                  </label>
                ))}
              </div>
              <p className="hint">
                {selected?.defaultEffort
                  ? '选择「自动」时使用该模型的「' + effortName(selected.defaultEffort) + '」档。'
                  : value.model
                    ? levels.length
                      ? '自动使用模型建议的强度。'
                      : '此模型由 CLI 自动控制推理强度。'
                    : levels.length
                      ? '此处显示各模型通用的强度。'
                      : '跟随 CLI 默认模型时由 CLI 决定推理强度。'}
                更高强度通常需要更长时间。
              </p>
            </fieldset>
            <div className="model-info">
              <div className="line">
                <span>当前默认 · {selectionName(defaults)}</span>
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    if (defaultOnly) {
                      setValue(initial)
                      if (value.provider !== initial.provider) {
                        setCatalog(null)
                        reload(initial.provider)
                      }
                    } else {
                      setOverride(null)
                      onClose()
                    }
                  }}
                >
                  {defaultOnly ? '恢复初始选择' : '恢复使用默认'}
                </button>
              </div>
              <p>修改默认设置仅影响 Soul Stack，不会改写各 CLI 工具本身的全局配置文件。</p>
            </div>
            {error && (
              <div role="alert" className="warning">
                {error}
              </div>
            )}
            {!loading && invalid && <div className="warning">此组合已不可用，请重新选择模型或推理强度。</div>}
            <div className="actions">
              {defaultOnly ? (
                <button type="button" className="outline" disabled={saving} onClick={onClose}>
                  取消
                </button>
              ) : (
                <button type="button" className="outline" disabled={busy || invalid} onClick={applyOnce}>
                  仅本次对话使用
                </button>
              )}
              <button type="button" className="primary" disabled={busy || invalid} onClick={save}>
                {saving ? <Busy /> : <Check size={15} />}
                {defaultOnly ? '保存默认设置' : '设为全局默认'}
              </button>
            </div>
          </div>
        </div>

        {/* Right Side: Capabilities & Troubleshooting */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>全站 AI 能力路由说明</h3>
            </div>
            <div className="sp-info-list">
              {[
                ['对话与审批提案', '支持多轮会话，默认手动审批，可在对话中按操作授权自动执行。'],
                ['实时语音通话 (#voice)', '复用默认引擎，建议搭配「低/中」推理强度以获得更快的口语首响。'],
                ['会议纪要提炼 (#meetings)', '自动区分讨论要点、明确决策与拟议行动项，支持一键入队审批。'],
                ['定时任务巡检 (#automations)', '按计划扫描逾期待办与项目进度，只读汇报或生成待批提案。'],
                ['Data Studio SQL 副驾驶 (#db)', '仅传表结构元数据，生成/解释/优化 SQL 并由服务端独立复核风险。'],
              ].map(([title, desc]) => (
                <div key={title} className="sp-info-row">
                  <div>
                    <strong>{title}</strong>
                    <div className="meta">{desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>CLI 排查速查</h3>
            </div>
            <p className="meta">
              若某引擎提示未登录或读取目录失败，请在本机终端运行对应 CLI（如 <code>codex</code> / <code>agy</code> / <code>codebuddy</code>）完成登录认证后，点击上方「刷新本机目录」。
            </p>
          </div>
        </div>
      </div>
    </Modal>
  )
}
