import { z } from 'zod'
import { check } from './db.mjs'
import { quoteContext } from '../shared/note-quotes.mjs'

const input = z.strictObject({
  epoch: z.uuid(),
  refs: z
    .array(
      z.strictObject({
        id: z.uuid(),
        version: z.int().positive(),
        points: z
          .array(z.strictObject({ line: z.int().positive(), target: z.string().max(1024) }))
          .min(1)
          .max(10),
      }),
    )
    .min(1)
    .max(12),
})
// Owner-only, like GET /notes/:id. Never send backlinks or their excerpts
// automatically to a model, the global state, or the MCP server.
export async function noteContext(db, body) {
  const request = input.safeParse(body)
  check(request.success, '请重新加载引用段落。')
  const { refs, epoch } = request.data
  const { rows } = await db.query(
    `SELECT id,version,markdown FROM note_pages WHERE "deletedAt" IS NULL AND id=ANY($1::uuid[]) AND (SELECT epoch FROM note_library WHERE singleton)=$2`,
    [refs.map((r) => r.id), epoch],
  )
  const docs = new Map(rows.map((r) => [r.id, r]))
  return Object.fromEntries(
    refs.map((r) => {
      const doc = docs.get(r.id)
      return [r.id, doc?.version === r.version ? quoteContext(doc.markdown, r.points) : null]
    }),
  )
}
