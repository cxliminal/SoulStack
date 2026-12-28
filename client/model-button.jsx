import React from 'react'
import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { DEFAULT_PROVIDER, normalizeSelection, providerInfo } from '../shared/providers.mjs'
import { Busy, useStack } from './common'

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
export const effortName = (value) => (value ? effortNames[value] || value : '自动')
export const modelName = (id, provider = DEFAULT_PROVIDER) => {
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
  const base = current.model
    ? `${provider.shortLabel} · ${modelName(current.model, current.provider)}`
    : provider.followLabel
  return base + ' · ' + effortName(current.effort)
}

export const initial = { provider: DEFAULT_PROVIDER, model: null, effort: 'low' }

export function TurnModel({ turn }) {
  if (!turn.selection) return null
  const name = selectionName(turn.selection) + (turn.agentMode === 'work' ? ' · 工作助手' : '')
  return (
    <div className="model-history truncate" title={'本轮请求设置 · ' + name}>
      {name}
    </div>
  )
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
