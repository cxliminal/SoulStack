import { z } from 'zod'
import { check, tx } from './db.mjs'

const request = z.strictObject({
  ids: z.array(z.uuid().toLowerCase()).min(1),
  decision: z.enum(['approve', 'reject']),
})

// Group selected children with their topmost selected pending ancestor.
// Order deepest children first so they enter waiting before the root executes.
function groupsFor(ids, decision, before) {
  const pending = new Map(
    ids.filter((id) => before.get(id)?.status === 'pending').map((id) => [id, before.get(id)]),
  )
  const depthOf = (p) => {
    let d = 0
    let cur = p
    while (cur.dependsOn && pending.has(cur.dependsOn) && d < 20) {
      cur = pending.get(cur.dependsOn)
      d++
    }
    return { root: cur, depth: d }
  }
  const groups = new Map()
  for (const p of pending.values()) {
    const { root, depth } = depthOf(p)
    if (!groups.has(root.id)) groups.set(root.id, [])
    groups.get(root.id).push({ p, depth })
  }
  const ordered = [...groups.values()].map((list) =>
    list.sort((a, b) => b.depth - a.depth).map((item) => item.p),
  )
  // On rejection, let selected relations receive their own explicit rejection
  // before a rejected person would otherwise invalidate them.
  const priority = (group) => (group.at(-1).kind === 'relation' ? (decision === 'approve' ? 1 : -1) : 0)
  return ordered.sort((a, b) => priority(a) - priority(b))
}

export async function applyDecisionGroups(db, ids, decision, before, recordDecision) {
  const skipped = new Map()
  for (const group of groupsFor(ids, decision, before)) {
    // This savepoint includes the approvals themselves. An invalid selection
    // must not leave a child's approval behind or abort independent decisions.
    await db.query('SAVEPOINT batch_group')
    try {
      for (const p of group) await recordDecision(db, p.id, decision, null, true)
    } catch (error) {
      await db.query('ROLLBACK TO SAVEPOINT batch_group')
      const reason = error.status ? error.message : '未能保存审批，请稍后重试。'
      for (const p of group)
        skipped.set(p.id, (group.length > 1 ? '关联项目与所选依赖项已一起跳过。' : '') + reason)
    }
    await db.query('RELEASE SAVEPOINT batch_group')
  }
  return skipped
}

export async function batchDecisions(pool, body, recordDecision) {
  const input = request.safeParse(body)
  check(input.success, '请选择待审批的提案，批量操作仅支持批准或拒绝。')
  const { ids, decision } = input.data
  const selected = new Set(ids)
  check(selected.size === ids.length, '提案编号不能重复。')
  return tx(pool, async (db) => {
    // Only statuses of selected proposals and their possible dependents are needed.
    const { rows } = await db.query(
      `
      WITH RECURSIVE scope AS (
        SELECT id,status,kind,"dependsOn","createdAt",ordinal FROM proposals
        WHERE id=ANY($1::uuid[]) OR (status IN ('pending','waiting') AND
          ("dependsOn"=ANY($1::uuid[]) OR (kind='relation' AND "conversationId" IN
            (SELECT "conversationId" FROM proposals WHERE kind='person' AND id=ANY($1::uuid[])))))
        UNION
        SELECT p.id,p.status,p.kind,p."dependsOn",p."createdAt",p.ordinal
        FROM proposals p JOIN scope s ON p."dependsOn"=s.id
        WHERE p.status IN ('pending','waiting')
      )
      SELECT DISTINCT id,status,kind,"dependsOn","createdAt",ordinal FROM scope
      ORDER BY "createdAt",ordinal,id`,
      [ids],
    )
    const before = new Map(rows.map((p) => [p.id, p]))
    const skipped = await applyDecisionGroups(db, ids, decision, before, recordDecision)
    // A waiting child can have executed later in this same transaction. Read its
    // final status and distinguish actual approvals from cascading invalidation.
    const final = await db.query(
      `
      SELECT p.id,p.status,a.id IS NOT NULL AS decided
      FROM proposals p LEFT JOIN approvals a ON a."proposalId"=p.id
      WHERE p.id=ANY($1::uuid[])`,
      [[...before.keys()]],
    )
    const after = new Map(final.rows.map((p) => [p.id, p]))
    const results = ids.map((id) => {
      const initial = before.get(id)?.status
      const { status = 'missing', decided } = after.get(id) || {}
      if (skipped.has(id)) return { id, status, skipped: true, error: skipped.get(id) }
      if (initial !== 'pending' || !decided) {
        const error = !initial
          ? '未找到提案。'
          : initial === 'waiting' && status === 'waiting'
            ? '已批准，正在等待关联项目。'
            : initial === 'pending'
              ? '依赖的提案已失效。'
              : '这条提案已处理。'
        return { id, status, skipped: true, error }
      }
      if (status === 'failed') return { id, status, error: '执行失败，请查看提案中的原因。' }
      return { id, status }
    })
    const affected = rows
      .filter((p) => !selected.has(p.id) && p.status !== after.get(p.id).status)
      .map(({ id }) => ({ id, status: after.get(id).status }))
    return { results, affected }
  })
}
