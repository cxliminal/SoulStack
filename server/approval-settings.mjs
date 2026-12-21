import { z } from 'zod'
import { approvalIds } from '../shared/approval-policy.mjs'
import { removesExtensionData } from '../shared/modules.mjs'
import { check, one, tx } from './db.mjs'

const grants = z
  .array(z.enum(approvalIds))
  .max(approvalIds.length)
  .refine((ids) => new Set(ids).size === ids.length)
const update = z.strictObject({ revision: z.uuid().nullable(), enabled: grants })

export async function approvalSettings(db) {
  const row = await one(db, 'SELECT revision,enabled FROM approval_settings WHERE singleton')
  if (!row) return { revision: null, enabled: [] }
  // Never interpret invalid data, or an action retired in a newer version, as permission.
  return { revision: row.revision, enabled: grants.safeParse(row.enabled).success ? row.enabled : [] }
}

export function permitsProposal(enabled, p) {
  if (!enabled.includes(p.kind + '.' + p.op)) return false
  if (removesExtensionData(p) || p.guards.duplicates.length || p.guards.conflicts?.length) return false
  if (p.guards.attachmentIds?.length && !enabled.includes(p.kind + '.attach')) return false
  if (p.kind === 'extension' && p.op === 'create' && p.changes.autoInstall !== false)
    return enabled.includes('extension.install')
  return true
}

export async function saveApprovalSettings(pool, raw) {
  const parsed = update.safeParse(raw)
  check(parsed.success, '请检查审批设置中的模块与操作。')
  const { revision, enabled } = parsed.data
  return tx(pool, async (db) => {
    const current = await approvalSettings(db)
    check(revision === current.revision, '其他窗口已修改审批设置，请重新打开后核对。', 409)
    // A child may have been approved before its parent. Withdraw unused grants on revocation.
    const waiting = await db.query(`SELECT p.* FROM proposals p JOIN approvals a ON a."proposalId"=p.id
      WHERE p.status='waiting' AND a.automatic`)
    const revoked = waiting.rows.filter((p) => !permitsProposal(enabled, p)).map((p) => p.id)
    if (revoked.length) {
      await db.query('DELETE FROM approvals WHERE "proposalId"=ANY($1::uuid[])', [revoked])
      await db.query("UPDATE proposals SET status='pending' WHERE id=ANY($1::uuid[])", [revoked])
    }
    return one(
      db,
      `INSERT INTO approval_settings(singleton,enabled) VALUES(true,$1)
      ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled,revision=gen_random_uuid()
      RETURNING revision,enabled`,
      [enabled],
    )
  })
}
