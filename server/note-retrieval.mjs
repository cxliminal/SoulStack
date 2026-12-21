import { z } from 'zod'
import { check, one } from './db.mjs'
import { normalizeSearch, parseSearch } from '../shared/search.mjs'
import { inFilter, titleOf } from '../shared/note-links.mjs'
import { noteProse, propertiesOf, stripComments } from '../shared/note-document.mjs'
import { localOnly } from '../shared/attachments.mjs'
import { containsCredential } from './attachment-privacy.mjs'

// Every Agent entry point, including MCP, must pass the same authorization.
// Recheck the source on read in case detection rules changed since the last edit.
const visible = `"deletedAt" IS NULL AND "agentAllowed" AND NOT sensitive AND
 (SELECT "agentEnabled" FROM note_library WHERE singleton)`
function releasable(row) {
  return !localOnly(row.path) && !containsCredential(row.markdown) && !containsCredential(row.path)
}
export function agentMarkdown(markdown) {
  const { end } = propertiesOf(markdown)
  return markdown.slice(0, end).replace(/[^\n]/g, '') + stripComments(markdown.slice(end))
}
export async function noteReferences(db, q = '') {
  check(typeof q === 'string' && q.length <= 240 && q.isWellFormed() && !q.includes('\0'), '请缩短笔记名。')
  const needle = normalizeSearch(q)
  const { rows } = await db.query(`SELECT id,path,aliases FROM note_pages WHERE ${visible}
   ORDER BY pinned DESC,"updatedAt" DESC,id`)
  return rows
    .filter(
      (r) =>
        !localOnly(r.path) &&
        !containsCredential(r.path) &&
        [r.path, ...r.aliases].some((v) => normalizeSearch(v).includes(needle)),
    )
    .sort(
      (a, b) =>
        Number(normalizeSearch(titleOf(b.path)).startsWith(needle)) -
        Number(normalizeSearch(titleOf(a.path)).startsWith(needle)),
    )
    .slice(0, 12)
    .map(({ id, path }) => ({ id, path }))
}
export async function agentNote(db, id, range = null) {
  const row = await one(
    db,
    `SELECT id,path,version,markdown,tags,"updatedAt" FROM note_pages WHERE ${visible} AND id=$1`,
    [id],
  )
  if (!row || !releasable(row)) return null
  if (range) {
    // CodeMirror positions count UTF-16 code units in a document with LF
    // endings. Mask comments on the full text before slicing across them.
    const source = row.markdown.replace(/\r\n?/g, '\n')
    const { from, to } = range
    check(
      from >= 0 && to > from && to <= source.length && to - from <= 32000,
      '请重新选择最多 32000 个字符的正文。',
    )
    const { end } = propertiesOf(source)
    const body = source.slice(0, end).replace(/[^\n]/g, ' ') + stripComments(source.slice(end), true)
    const selected = body.slice(from, to)
    check(selected.trim() && selected.isWellFormed(), '选区内没有可读取的完整正文。')
    const line = source.slice(0, from).split('\n').length
    return { ...row, markdown: selected, selectionLine: line }
  }
  return { ...row, markdown: agentMarkdown(row.markdown) }
}
function excerpt(markdown, terms) {
  const normalized = markdown.normalize('NFKC')
  const text = normalized.toLowerCase()
  let best = -1,
    score = -1
  for (const term of terms) {
    let index = text.indexOf(term)
    if (index === -1 && term.includes(' ')) {
      const phrase = term
        .split(' ')
        .map((t) => RegExp.escape(t))
        .join('\\s+')
      index = text.search(new RegExp(phrase, 'u'))
    }
    if (index === -1) continue
    const region = text.slice(Math.max(0, index - 48), index + 110)
    const hit = terms.filter((t) => region.includes(t)).length
    if (hit > score) {
      score = hit
      best = index
    }
  }
  const at = best === -1 ? Math.max(0, text.search(/\S/)) : best
  const line = text.slice(0, at).split('\n').length
  const snippet = normalized
    .slice(Math.max(0, at - 48), at + 132)
    .replace(/\s+/g, ' ')
    .trim()
    .toWellFormed()
  return { line, snippet }
}
function relevance(row, terms) {
  const title = normalizeSearch(titleOf(row.path))
  const meta = normalizeSearch([row.path, ...row.aliases, ...row.tags].join(' '))
  return terms.reduce(
    (n, t) => n + (title === t ? 120 : title.includes(t) ? 32 : meta.includes(t) ? 16 : 6),
    0,
  )
}

// Only lightweight metadata is ranked. The owner search index itself never
// leaves the database. All agent reads re-check a reduced source below.
async function candidates(db, query, { agent = false, any = false, recent = false, filter, sort } = {}) {
  check(
    typeof query === 'string' && query.isWellFormed() && !query.includes('\0') && query.length <= 2000,
    '请检查搜索内容，最多 2000 个字。',
  )
  const { terms, tags } = parseSearch(query)
  check(terms.length + tags.length <= 48, '请减少同时检索的关键词。')
  const trash = filter?.kind === 'trash'
  const scope = agent ? visible : trash ? '"deletedAt" IS NOT NULL' : '"deletedAt" IS NULL'
  const order = trash
    ? '"deletedAt" DESC,'
    : recent || sort === 'recent' || (agent && !terms.length && !tags.length)
      ? ''
      : 'pinned DESC,'
  // Reject misses inside Postgres before transferring and sorting catalog rows.
  // Only disjunctions need a per-row list of which terms matched.
  const predicate = terms.map((_, i) => `strpos("searchText",$${i + 1})>0`).join(' AND ')
  const hits = any
    ? ', ARRAY(SELECT term FROM unnest($1::text[]) term WHERE "searchText" IS NULL OR strpos("searchText",term)>0) AS hits'
    : ''
  const scopeFilter =
    {
      archive: ' AND archived',
      inbox: ' AND NOT archived',
      private: ' AND (NOT "agentAllowed" OR sensitive)',
      tasks: ' AND "openTasks">0',
      pinned: ' AND pinned',
    }[filter?.kind] || ''
  const input = await db.query(
    `SELECT id,path,tags,aliases,version,pinned,archived,${filter?.attachments ? 'links,' : ''}"updatedAt","openTasks","agentAllowed",sensitive,"deletedAt"${hits}
    FROM note_pages WHERE ${scope}${scopeFilter}
    ${!any && predicate ? 'AND ("searchText" IS NULL OR (' + predicate + '))' : ''}
    ORDER BY ${order}"updatedAt" DESC,id`,
    any ? [terms] : terms,
  )
  const matches = (hits) => !terms.length || (any ? hits.length > 0 : hits.length === terms.length)
  const options = []
  for (const row of input.rows) {
    if (!matches(row.hits || terms) || (filter && !inFilter(row, filter))) continue
    if (
      tags.length &&
      !tags.every((tag) =>
        row.tags.some((name) => {
          const own = normalizeSearch(name)
          return own === tag || own.startsWith(tag + '/')
        }),
      )
    )
      continue
    options.push({
      id: row.id,
      path: row.path,
      deletedAt: row.deletedAt,
      version: row.version,
      score:
        recent || sort === 'recent' || sort === 'title' || !terms.length
          ? 0
          : relevance(row, row.hits || terms),
    })
  }
  if (sort === 'title') {
    const collator = new Intl.Collator('zh-CN', { numeric: true })
    options.sort((a, b) => collator.compare(a.path, b.path))
  } else if (!trash && sort !== 'recent') options.sort((a, b) => b.score - a.score)
  return { scope, terms, tags, options, matches }
}

// Local picker only. IDs let the client combine text matches with its
// folder, link and time filters without fetching every matching document.
export async function pickerIds(db, query) {
  const { options } = await candidates(db, query, { agent: true, sort: 'recent' })
  return options.map(({ id }) => id)
}

const libraryQuery = z.strictObject({
  query: z.string().max(2000),
  offset: z.int().min(0).max(100000000).default(0),
  filter: z
    .union([
      z.strictObject({ kind: z.enum(['all', 'trash', 'private', 'tasks', 'pinned', 'archive', 'inbox']) }),
      z.strictObject({
        kind: z.literal('advanced'),
        name: z.string().max(60),
        folder: z.string().max(640),
        tag: z.string().max(640),
        days: z.int().min(0).max(365),
        tasks: z.boolean(),
        attachments: z.boolean(),
      }),
      z.strictObject({ kind: z.enum(['folder', 'tag']), name: z.string().min(1).max(640) }),
    ])
    .default({ kind: 'all' }),
  sort: z.enum(['relevance', 'recent', 'title']).default('relevance'),
})

// Apply the scope before pagination. Returning only the current page of
// excerpts keeps common terms cheap even in large imported vaults.
export async function searchLibrary(db, input) {
  const parsed = libraryQuery.safeParse(input)
  check(parsed.success, '请检查搜索范围和查询位置。')
  const { query, offset, filter, sort } = parsed.data
  const { scope, options, terms, tags } = await candidates(db, query, { filter, sort })
  const fragments = terms.length ? terms : tags.map((t) => '#' + t)
  const page = options.slice(offset, offset + 100)
  const results = []
  for (let i = 0; i < page.length; i += 20) {
    const batch = page.slice(i, i + 20)
    const { rows } = await db.query(
      `SELECT id,version,markdown FROM note_pages WHERE id=ANY($1::uuid[]) AND ${scope}`,
      [batch.map((n) => n.id)],
    )
    const byId = new Map(rows.map((r) => [r.id, r]))
    for (const { id, path, version } of batch) {
      const doc = byId.get(id)
      if (doc?.version === version) results.push({ id, path, version, ...excerpt(doc.markdown, fragments) })
    }
  }
  const end = offset + page.length
  return { results, total: options.length, nextOffset: end < options.length ? end : null }
}

export async function searchNotes(
  db,
  query,
  { agent = false, limit = 150, any = false, recent = false } = {},
) {
  const wanted = Math.max(1, Math.min(500, limit))
  const { scope, terms, options, matches } = await candidates(db, query, { agent, any, recent })
  const result = []
  const batch = Math.min(32, wanted)
  for (let i = 0; i < options.length; i += batch) {
    if (result.length >= wanted && result[wanted - 1].score >= options[i].score) break
    const page = options.slice(i, i + batch)
    const { rows } = await db.query(
      `SELECT id,path,tags,aliases,version,pinned,"updatedAt",markdown
     FROM note_pages WHERE id=ANY($1::uuid[]) AND ${scope}`,
      [page.map((p) => p.id)],
    )
    const byId = new Map(rows.map((r) => [r.id, r]))
    for (const option of page) {
      const row = byId.get(option.id)
      if (!row || row.version !== option.version || (agent && !releasable(row))) continue
      const source = agent ? agentMarkdown(row.markdown) : row.markdown
      const meta = normalizeSearch([row.path, ...row.aliases, ...row.tags].join(' '))
      const body = normalizeSearch(source)
      const hits = terms.filter((t) => meta.includes(t) || body.includes(t))
      if (!matches(hits)) continue
      const { markdown, ...info } = row
      result.push({ ...info, ...excerpt(source, hits), score: recent ? 0 : relevance(row, hits) })
    }
    result.sort((a, b) => b.score - a.score)
    if (result.length > wanted) result.length = wanted
  }
  return result
}

// Owner-only, on demand. The first query uses the existing search index and
// the bounded second pass removes Markdown syntax and already linked mentions.
export async function unlinkedMentions(db, note, offset = '0') {
  check(!note.deletedAt, '请先恢复这篇笔记。', 404)
  check(typeof offset === 'string' && /^\d{1,8}$/.test(offset), '请检查查询位置。')
  const terms = [...new Set([titleOf(note.path), ...note.aliases].map(normalizeSearch).filter(Boolean))]
  const word = '[\\p{Script=Latin}\\p{N}_]'
  const patterns = terms.map((term) => {
    const left = new RegExp('^' + word, 'u').test(term) ? '(?<!' + word + ')' : ''
    const right = new RegExp(word + '$', 'u').test(term) ? '(?!' + word + ')' : ''
    return left + RegExp.escape(term) + right
  })
  const pattern = new RegExp(patterns.join('|'), 'u')
  const { rows } = await db.query(
    `SELECT id FROM note_pages WHERE "deletedAt" IS NULL AND id<>$1
    AND ("searchText" IS NULL OR EXISTS(SELECT FROM unnest($2::text[]) term WHERE strpos("searchText",term)>0))
    ORDER BY "updatedAt" DESC,id LIMIT 121 OFFSET $3`,
    [note.id, terms, Number(offset)],
  )
  const items = []
  let scanned = 0
  const end = Math.min(120, rows.length)
  while (scanned < end && items.length < 20) {
    const ids = rows.slice(scanned, Math.min(end, scanned + 12)).map((n) => n.id)
    const docs = await db.query(
      `SELECT id,path,markdown FROM note_pages
      WHERE id=ANY($1::uuid[]) AND "deletedAt" IS NULL`,
      [ids],
    )
    const byId = new Map(docs.rows.map((d) => [d.id, d]))
    for (const id of ids) {
      scanned++
      const row = byId.get(id)
      if (!row) continue
      let line = 0
      for (const prose of noteProse(row.markdown).split('\n')) {
        line++
        const text = prose.normalize('NFKC').replace(/\s+/gu, ' ').trim()
        const pos = text.toLowerCase().search(pattern)
        if (pos < 0) continue
        const snippet = text.slice(Math.max(0, pos - 30), pos + 80).toWellFormed()
        items.push({ id, path: row.path, line, snippet })
        break
      }
      if (items.length === 20) break
    }
  }
  return { items, nextOffset: scanned < rows.length ? Number(offset) + scanned : null }
}
