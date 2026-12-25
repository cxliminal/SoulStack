import { z } from 'zod'
import { DateTime } from 'luxon'
import { one, check, tx, zone } from './db.mjs'
import { libraryConfig, manageNotes } from './notes.mjs'
import { noteKey } from '../shared/note-links.mjs'

const group = { task: '完成待办', focus: '专注', meeting: '会议', quick: '速记' }
export async function diaryEntries(db, date) {
  check(z.iso.date().safeParse(date).success, '请选择有效日期。')
  const day = DateTime.fromISO(date, { zone })
  const note = await one(
    db,
    `SELECT id,version,"agentAllowed",path FROM note_pages WHERE ("dailyDate"=$1 OR ("dailyDate" IS NULL AND "pathKey"=$2)) AND "deletedAt" IS NULL ORDER BY "dailyDate" NULLS LAST LIMIT 1`,
    [date, noteKey('日记/' + date)],
  )
  const { rows } = await db.query(
    `SELECT * FROM (
    SELECT id,title,'task' AS kind,"completedAt" AS at,'task/'||id AS route FROM tasks WHERE status='completed' AND "deletedAt" IS NULL
    UNION ALL SELECT id,title,'meeting',"startedAt",'meetings/'||id FROM meetings WHERE status<>'cancelled' AND "deletedAt" IS NULL
    UNION ALL SELECT f.id,coalesce(r.title,nullif(f.label,''),'专注')||' · '||round(f."elapsedSeconds"/60.0,1)||' 分钟',
      'focus',f."endedAt",'focus-settle/'||f.id FROM focus_sessions f
      LEFT JOIN focus_reviews r ON r."sessionId"=f.id WHERE f.status='completed'
    UNION ALL SELECT id,path,'quick',"createdAt",'notes/'||id FROM note_pages WHERE path LIKE '速记/%' AND "deletedAt" IS NULL AND "dailyDate" IS NULL
    ) AS activity WHERE at >= $1 AND at < $2 ORDER BY at,id`,
    [day.toISO(), day.plus({ days: 1 }).toISO()],
  )
  const entries = rows.map((row) => ({
    ...row,
    at: DateTime.fromISO(row.at, { zone }).toFormat('HH:mm'),
    label: group[row.kind],
  }))
  return { note, entries, agentAllowed: note?.agentAllowed ?? (await libraryConfig(db)).allowNew }
}

const snapshot = z.strictObject({
  date: z.iso.date(),
  ids: z.array(z.uuid()).min(1).max(500),
  share: z.boolean(),
  target: z.strictObject({ id: z.uuid(), version: z.int().positive() }).nullable(),
})
export async function writeReview(db, raw) {
  const request = snapshot.safeParse(raw)
  check(request.success, '请选择要写入的活动，最多可选 500 项。')
  const { date, target, ids, share } = request.data
  const { note, entries } = await diaryEntries(db, date)
  check(note?.id === target?.id && note?.version === target?.version, '日记已变化，请重新打开复盘。', 409)
  check(!note?.agentAllowed || share, '日记已授权 Agent，写入前请确认。', 409)
  const selected = new Set(ids)
  const rows = entries.filter((row) => selected.has(row.id))
  check(rows.length === selected.size, '当天活动有更新，请重新选择。', 409)
  const n = (await manageNotes(db, { op: 'daily', date })).note
  check(!n.agentAllowed || share, '日记已授权 Agent，写入前请确认。', 409)
  const lines = rows
    .map((row) => {
      const name = row.title.replace(/[\[\]\r\n\\]/g, ' ')
      return (
        '- ' + row.at + ' · ' + row.label + ' · ' + (row.route ? '[' + name + '](#' + row.route + ')' : name)
      )
    })
    .filter((text) => !n.markdown.includes(text))
  check(lines.length, '这些活动已经写入日记。', 409)
  return manageNotes(db, {
    op: 'update',
    id: n.id,
    epoch: n.epoch,
    version: n.version,
    markdown:
      n.markdown + (n.markdown.endsWith('\n\n') ? '' : '\n\n') + '## 当日复盘\n\n' + lines.join('\n') + '\n',
  })
}

export function mountNoteDiary(app, pool) {
  app.get('/api/notes/day/:date', async (req, res) =>
    res.json(await tx(pool, (db) => diaryEntries(db, req.params.date), false)),
  )
  app.post('/api/notes/day/review', async (req, res) =>
    res.json(await tx(pool, (db) => writeReview(db, req.body))),
  )
}
