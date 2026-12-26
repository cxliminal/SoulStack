import React, { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, RefreshCw, RotateCcw, Check, Search, X, SlidersHorizontal, Terminal, Orbit, Waves, MessageCircle, Braces, Settings2, CircleHelp } from 'lucide-react'
import './model-picker.css'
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

export function TurnModel({ turn }) {
  if (!turn.selection) return null
  const name = selectionName(turn.selection) + (turn.agentMode === 'work' ? ' · 工作助手' : '')
  return <div className="model-history truncate" title={'本轮请求设置 · ' + name}>{name}</div>
}

export function TurnProgress({ turn }) {
  const { data, override } = useStack()
  const provider = providerInfo(turn.selection?.provider || (override || data.defaults)?.provider)
  return (
    <div className="meta" role="status">
      <Busy />{' '}
      {turn.progress != null && turn.progress < 100
        ? '正在上传附件 ' + turn.progress + '%'
        : turn.progress === 100 || turn.attachments?.some((item) => item.mode === 'pending')
          ? '正在读取附件…'
          : provider.shortLabel + ' 正在理解本轮内容…'}
    </div>
  )
}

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

const providerMarks = { codex: Terminal, agy: Orbit, dsh: Waves, doubao: MessageCircle, codebuddy: Braces }
const effortHints = {
  none: '关闭额外推理，直接回答。',
  minimal: '尽快作答，适合简单问答。',
  low: '优先响应速度，适合随手记录和语音对话。',
  medium: '兼顾速度和推理深度，适合日常工作。',
  high: '适合分析和多步规划，回复可能稍慢。',
  xhigh: '适合需要反复推敲的复杂问题，用时更长。',
  max: '更充分地分析细节，适合高难度任务。',
  ultra: '深入处理复杂问题，可能需要较长时间。',
  persistent: '适合长时间连续处理多步任务。',
}

function ProviderMark({ id }) {
  const Mark = providerMarks[id] || Terminal
  return <span className={'provider-mark mark-' + id} aria-hidden="true"><Mark size={19} strokeWidth={2.1}/></span>
}

// Each sheet represents one of the levels actually offered by the chosen model.
function EffortStack({ levels, value, suggested }) {
  const id = useId()
  const options = levels.filter((level) => level !== 'none')
  const count = Math.max(options.length, 1)
  const lit = options.indexOf(value || suggested) + 1
  const step = Math.min(18, 68 / Math.max(1, count - 1))
  const sheet = 'M106 5 Q115 1 124 5 L192 36 Q202 41 192 46 L124 77 Q115 81 106 77 L38 46 Q28 41 38 36 Z'
  return (
    <svg className="effort-stack" viewBox="0 0 230 164" aria-hidden="true">
      <defs>
        <linearGradient id={id+'-sheet'} x2="0.9" y2="1">
          <stop stopColor="var(--accent-2)"/><stop offset="1" stopColor="var(--deep)"/>
        </linearGradient>
        <linearGradient id={id+'-sheen'} x2="0.8" y2="0.5">
          <stop stopColor="white" stopOpacity=".66"/><stop offset=".7" stopColor="white" stopOpacity=".06"/><stop offset="1" stopColor="white" stopOpacity=".23"/>
        </linearGradient>
      </defs>
      {Array.from({length:count},(_,i)=>(
        <g key={i} transform={'translate(0,' + (41 + ((count-1)/2-i)*step) + ')'} className={i<lit?'charged':value===null&&!suggested?'adaptive':''}>
          <path d={sheet} transform="translate(0,4)" fill="var(--deep)" className="stack-depth"/>
          <path d={sheet} fill={'url(#'+id+'-sheet)'} className="stack-sheet"/>
          <path d={sheet} fill={'url(#'+id+'-sheen)'} stroke="white" strokeOpacity=".88" strokeWidth="1.4"/>
        </g>
      ))}
    </svg>
  )
}

const searchable = (text) => text.normalize('NFKC').toLowerCase().replace(/[\s_./-]+/g,'')
export function ModelDialog({ defaultOnly = false, onClose, embedded = false }) {
  const { data, override, setOverride, refresh, toast } = useStack()
  const defaults = normalizeSelection(data.defaults, initial)
  const [value, setValue] = useState(() => normalizeSelection((!defaultOnly && override) || defaults, initial))
  const [catalog, setCatalog] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const latest = useRef(0)
  const [query, setQuery] = useState('')
  const search = useRef(null)
  const list = useRef(null)
  const recent = useRef(new Map())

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
    setQuery('')
    recent.current.set(value.provider, value)
    setCatalog(null)
    setValue(recent.current.get(nextProvider) || { provider: nextProvider, model: null, effort: nextProvider === DEFAULT_PROVIDER ? 'low' : null })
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

  const keyword = searchable(query)
  const choices = [
    { id: '', label: activeProvider.followLabel },
    ...(missing && !loading ? [{id:value.model, label:modelName(value.model, value.provider), missing:true}] : []),
    ...models,
  ].filter((model) => searchable(model.label + ' ' + model.id).includes(keyword))
  const currentName = selected?.label || modelName(value.model, value.provider)
  const description = value.effort
    ? effortHints[value.effort] || '由当前模型决定推理方式。'
    : selected?.defaultEffort
      ? '自动使用此模型推荐的「' + effortName(selected.defaultEffort) + '」档。'
      : levels.length ? '跟随模型推荐的推理强度。' : '当前模型的推理强度由引擎自动控制。'
  useEffect(() => {
    const root = list.current
    if (!root || loading) return
    const target = root.querySelector('input:checked')?.parentElement
    root.scrollTop = keyword || !target ? 0 : target.offsetTop - (root.clientHeight - target.clientHeight) / 2
  }, [keyword, loading, value.provider])

  function reset() {
    if (!defaultOnly) {
      setOverride(null)
      onClose()
      return
    }
    setQuery('')
    setValue(initial)
    recent.current.clear()
    if (value.provider !== initial.provider) {
      setCatalog(null)
      reload(initial.provider)
    }
  }
  function clearQuery() {
    setQuery('')
    search.current?.focus({ preventScroll:true })
  }
  function searchKeys(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape' && query) {
      event.preventDefault()
      event.stopPropagation()
      clearQuery()
    } else if ((event.key === 'Enter' || event.key === 'ArrowDown') && !busy) {
      const first = list.current?.querySelector('input:enabled')
      if (!first) return
      event.preventDefault()
      if (event.key === 'Enter' && keyword) {
        chooseModel(first.value)
        setQuery('')
      }
      first.focus()
    }
  }
  return (
    <Modal
      title={defaultOnly ? 'AI 模型与引擎中心' : '切换本次模型与推理强度'}
      className="model-workspace"
      headerActions={
        <>
          <span className="picker-default" title={selectionName(defaults)}>当前默认　<strong>{selectionName(defaults)}</strong></span>
          <button type="button" className="picker-reset" title={defaultOnly ? "恢复初始选择" : "恢复使用默认"} disabled={saving} onClick={reset}>
            <RotateCcw size={15}/>{defaultOnly ? '恢复初始选择' : '恢复使用默认'}
          </button>
        </>
      }
      embedded={embedded}
      card={false}
      onClose={() => { if (!saving) onClose() }}
    >
      <div className="model-picker">
        <section className="picker-providers" aria-labelledby="engine-heading">
          <h2 id="engine-heading">本机引擎</h2>
          <div className="picker-engines" role="radiogroup" aria-labelledby="engine-heading">
            {providerList.map((item) => (
              <label key={item.id} className="picker-option">
                <input type="radio" name="provider" value={item.id} aria-label={item.label}
                  checked={item.id===value.provider} disabled={saving} onChange={()=>chooseProvider(item.id)} />
                <ProviderMark id={item.id}/>
                <span className="picker-full">{item.shortLabel || item.label}</span>
                <span className="picker-short">{item.id === 'dsh' ? 'DeepSeek' : item.shortLabel || item.label}</span>
                <Check size={16} strokeWidth={2.5} className="picker-check" aria-hidden="true"/>
              </label>
            ))}
          </div>
        </section>
        <section className="picker-models" aria-busy={loading} aria-labelledby="catalog-heading">
          <div className="picker-heading">
            <h2 id="catalog-heading">模型 <small>{catalogMatches && !loading && models.length}</small></h2>
            <button className="picker-refresh" type="button" title="刷新本机目录" aria-label="刷新本机目录" disabled={busy}
              onClick={()=>reload(value.provider,true)}>
              {loading ? <Busy/> : <RefreshCw size={16}/>}
            </button>
          </div>
          <div className="picker-search">
            <Search size={16} aria-hidden="true"/>
            <input type="text" placeholder="搜索模型名称或 ID" aria-label="搜索模型" autoComplete="off" spellCheck={false}
              ref={search} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={searchKeys}/>
            {query && <button type="button" aria-label="清空搜索" onClick={clearQuery}><X size={15}/></button>}
          </div>
          <div className="picker-catalog" role="radiogroup" aria-labelledby="catalog-heading" ref={list}>
            {loading ? <p role="status" className="picker-message">正在读取 {activeProvider.shortLabel} 的模型…</p>
              : choices.map(item=>(
                <label key={item.id} className="picker-option" title={item.id || '使用该引擎当前的默认模型'}>
                  <input type="radio" name="model" value={item.id} aria-label={item.label} checked={item.id===(value.model || '')}
                    disabled={item.missing || saving} onChange={()=>chooseModel(item.id)}/>
                  {!item.id && <Settings2 size={16} aria-hidden="true"/>}
                  <span>{item.label}{item.missing && '（不可用）'}</span>
                  {item.id && defaults.provider===value.provider && defaults.model===item.id && <small>默认</small>}
                  <Check size={16} strokeWidth={2.5} className="picker-check" aria-hidden="true"/>
                </label>
              ))}
            {!loading && !choices.length && <p role="status" className="picker-message">没有匹配的模型<button type="button" onClick={clearQuery}>显示全部</button></p>}
          </div>
        </section>
        <section className="picker-reasoning" aria-labelledby="effort-heading">
          <h2 id="effort-heading">推理强度</h2>
          <div className="picker-display">
            <EffortStack levels={levels} value={value.effort} suggested={selected?.defaultEffort}/>
            <div className="picker-effort-name">{effortName(value.effort)}</div>
          </div>
          <div role="radiogroup" aria-labelledby="effort-heading" className="picker-levels" data-size={levels.length>5?'wide':'normal'}>
            {[null,...levels].map(level=>(
              <label key={level||'auto'} className="picker-option">
                <input type="radio" name="effort" value={level||'auto'} aria-label={effortName(level)}
                  checked={level===value.effort} disabled={busy} onChange={()=>setValue({...value,effort:level})}/>
                <span>{effortName(level)}</span>
              </label>
            ))}
          </div>
          <p className="picker-description" aria-live="polite">{!loading && description}</p>
        </section>
        {(error || (!loading && invalid)) && (
          <div role="alert" className="warning picker-warning">
            {error || '此组合已不可用，请重新选择模型或推理强度。'}
          </div>
        )}
        <footer className="picker-footer">
          <div className="picker-summary" aria-live="polite">
            <ProviderMark id={value.provider}/>
            <div>
              <strong title={selectionName(value)}>{currentName} · {effortName(value.effort)}</strong>
              <small>{defaultOnly ? '仅修改 SoulStack 中的默认设置' : '仅本次使用，发送后恢复默认'}</small>
            </div>
          </div>
          <div className="picker-actions">
            {defaultOnly ? <button type="button" className="outline" disabled={saving} onClick={onClose}>取消</button> : null}
            <button type="button" className={defaultOnly ? 'primary' : 'outline'} disabled={busy||invalid} onClick={save}>
              {saving ? <Busy/> : defaultOnly && <Check size={16}/>}
              {defaultOnly ? '保存默认设置' : '设为全局默认'}
            </button>
            {!defaultOnly && <button type="button" className="primary" disabled={busy||invalid} onClick={applyOnce}>
              <Check size={16} strokeWidth={2.5}/> 仅本次对话使用
            </button>}
          </div>
        </footer>
      </div>
      {defaultOnly && (
        <details className="picker-help">
          <summary><CircleHelp size={16}/> 默认引擎用在哪里？</summary>
          <p>对话与审批提案、实时语音通话、会议纪要、定时任务和 SQL 副驾驶会使用这里的默认配置。每次对话可以单独切换。语音识别模型在语音设置里管理。</p>
          <p>如果读不到模型目录，请在本机终端登录相应的 CLI，再点刷新。保存默认设置只影响 SoulStack。</p>
        </details>
      )}
    </Modal>
  )
}
