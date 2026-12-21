import { createHash } from 'node:crypto'
import { z } from 'zod'
import { tx, one, check } from './db.mjs'
import { mutate } from './store.mjs'

// Bind a retry to the complete operation, including file bytes and order.
// Compute outside the write lock. Neither the files nor the request body are
// retained for deduplication, only the digest on the existing receipt.
function fingerprint({ files, ...payload }) {
  const attachments = files.map(({ path, bytes }) => [path, createHash('sha256').update(bytes).digest('hex')])
  const json = JSON.stringify([payload, attachments], (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    )
  })
  return createHash('sha256').update(json).digest('hex')
}

export async function findRecordRequest(db, requestId, expected) {
  check(z.uuid().safeParse(requestId).success, '保存请求编号无效。')
  const row = await one(
    db,
    `SELECT id,actor,kind,op,"targetId",title,"proposalId","createdAt",
      after AS record, "requestDigest", "revertedBy"
    FROM receipts WHERE "requestId"=$1 AND actor='manual'`,
    [requestId],
  )
  if (!row) return null
  const { record, requestDigest, revertedBy, ...receipt } = row
  check(!expected || expected === requestDigest, '这次重试与原提交内容不同，请核对记录后重新提交。', 409)
  check(!revertedBy, '这次保存已撤销，请核对后重新提交。', 409)
  return { record, receipt }
}

export function writeRecordRequest(pool, record, requestId) {
  if (requestId === undefined) return tx(pool, (db) => mutate(db, record))
  check(z.uuid().safeParse(requestId).success, '保存请求编号无效。')
  const signature = fingerprint(record)
  return tx(pool, async (db) => {
    const previous = await findRecordRequest(db, requestId, signature)
    if (previous) return previous
    const result = await mutate(db, record)
    await db.query('UPDATE receipts SET "requestId"=$2,"requestDigest"=$3 WHERE id=$1', [
      result.receipt.id,
      requestId,
      signature,
    ])
    return result
  })
}
