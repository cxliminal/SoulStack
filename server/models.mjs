import { DEFAULT_PROVIDER, providerIds, providerInfo, providers } from '../shared/providers.mjs'
import { selectionSchema } from './codex.mjs'
import { check, one } from './db.mjs'

export function defaults(db) {
  return one(db, 'SELECT provider, model, effort FROM model_defaults WHERE singleton')
}

export function modelSettings(db, listModels) {
  // Only public catalog entries are cached per provider. The current choice always lives in PostgreSQL.
  const caches = new Map()
  const entryFor = (provider) => {
    let entry = caches.get(provider)
    if (!entry) {
      entry = { catalog: null, inFlight: null, expires: 0 }
      caches.set(provider, entry)
    }
    return entry
  }

  async function available(provider = DEFAULT_PROVIDER, force = false) {
    check(providerIds.includes(provider), '请选择有效的 AI 引擎。')
    const entry = entryFor(provider)
    if (!force && entry.catalog && Date.now() < entry.expires) return entry.catalog
    if (!entry.inFlight) {
      entry.inFlight = Promise.resolve()
        .then(() => listModels(provider))
        .then((models) => {
          check(models.length, `${providerInfo(provider).shortLabel} 未返回可选模型。请检查登录状态后刷新。`, 503)
          const autoEfforts = models[0].efforts.filter((e) => models.every((m) => m.efforts.includes(e)))
          entry.catalog = { provider, providers, models, autoEfforts }
          entry.expires = Date.now() + 300_000
          return entry.catalog
        })
        .finally(() => {
          entry.inFlight = null
        })
    }
    return entry.inFlight
  }

  async function resolve(value) {
    const parsed = selectionSchema.safeParse(value === undefined ? await defaults(db) : value)
    check(parsed.success, '请选择有效的引擎、模型和推理强度。')
    const { provider, model, effort } = parsed.data
    // Keep the CLI-default setting available even if catalog discovery is offline.
    if (provider === DEFAULT_PROVIDER && model === null && (effort === null || effort === 'low')) return parsed.data
    if (provider !== DEFAULT_PROVIDER && model === null && effort === null) return parsed.data
    const { models, autoEfforts } = await available(provider)
    const target = model === null ? { efforts: autoEfforts } : models.find((m) => m.id === model)
    check(target, '所选模型已不可用，请刷新模型列表并重新选择。')
    check(effort === null || target.efforts.includes(effort), '此模型不支持所选推理强度，请重新选择。')
    return parsed.data
  }

  async function save(value) {
    check(value !== undefined, '请先选择引擎、模型和推理强度。')
    const { provider, model, effort } = await resolve(value)
    const saved = await one(
      db,
      'UPDATE model_defaults SET provider=$1,model=$2,effort=$3 WHERE singleton RETURNING provider,model,effort',
      [provider, model, effort],
    )
    return { provider, providers, ...(caches.get(provider)?.catalog || {}), defaults: saved }
  }
  return { available, resolve, save }
}
