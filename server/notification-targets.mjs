import { check } from './db.mjs'

// null means inherit, while [] is an explicit empty audience. Never replace
// a deleted or misspelled recipient with the scenario's default audience.
export async function validateChannelIds(db, ids, { dropMissing = false } = {}) {
  if (ids == null) return ids
  check(
    Array.isArray(ids) && ids.every((v) => typeof v === 'string' && v.trim() && v.length <= 80),
    '通知通道列表无效。',
  )
  const unique = [...new Set(ids.map((id) => id.trim()))]
  if (!unique.length) return []
  const { rows } = await db.query('SELECT id FROM notification_channels WHERE id=ANY($1::text[])', [unique])
  if (dropMissing) {
    const available = new Set(rows.map(({ id }) => id))
    return unique.filter((id) => available.has(id))
  }
  check(rows.length === unique.length, '所选通知通道已删除或不存在，请重新选择。', 409)
  return unique
}
