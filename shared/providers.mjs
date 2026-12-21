export const DEFAULT_PROVIDER = 'codex'

export const providers = [
  { id: 'codex', label: 'Codex CLI', shortLabel: 'Codex', followLabel: '跟随 Codex' },
  { id: 'agy', label: 'Antigravity CLI', shortLabel: 'Antigravity', followLabel: '跟随 Antigravity' },
  {
    id: 'dsh',
    label: 'DeepSeek Harness CLI',
    shortLabel: 'DeepSeek Harness',
    followLabel: '跟随 DeepSeek Harness',
  },
  { id: 'doubao', label: '豆包 CLI', shortLabel: '豆包', followLabel: '跟随 豆包' },
  { id: 'codebuddy', label: 'CodeBuddy CLI', shortLabel: 'CodeBuddy', followLabel: '跟随 CodeBuddy' },
]

export const providerIds = providers.map((provider) => provider.id)

export function providerInfo(id) {
  return providers.find((provider) => provider.id === id) || providers[0]
}

export function normalizeSelection(selection, fallback = { provider: DEFAULT_PROVIDER, model: null, effort: 'low' }) {
  if (!selection) return fallback
  return {
    provider: providerIds.includes(selection.provider) ? selection.provider : DEFAULT_PROVIDER,
    model: selection.model ?? null,
    effort: selection.effort ?? null,
  }
}
