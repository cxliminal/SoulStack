import { searchNotes } from './note-retrieval.mjs'
import { check } from './db.mjs'
import { normalizeSearch, parseSearch } from '../shared/search.mjs'

// Query large text only on demand. Match each term independently so a task title,
// a subtask and a journal entry can satisfy one query together. Return at most one
// excerpt per owner and never copy whole transcripts into the workspace snapshot.
export async function searchDetails(db, body) {
  check(
    typeof body?.query === 'string' && body.query.length <= 500 && !body.query.includes('\0'),
    '搜索内容最多 500 个字符。',
  )
  const { terms, tags } = parseSearch(body.query)
  check(terms.length + tags.length <= 40, '搜索词过多，请缩短搜索内容。')
  if (!terms.length && !tags.length) return { matches: [] }
  const { rows } = await db.query(
    `
    WITH task_text AS (
      SELECT "taskId", id, content AS body FROM task_notes
      UNION ALL SELECT "taskId", id, title FROM task_subtasks
      UNION ALL SELECT "taskId", id, concat_ws(' ',title,url,note) FROM task_links
      UNION ALL SELECT n."taskId", n.id, a.path FROM task_notes n
        JOIN task_note_attachments na ON na."noteId"=n.id JOIN attachments a ON a.id=na."attachmentId"
      UNION ALL SELECT tp."taskId", tp."personId", concat_ws(' ',p.title,tp.role) FROM task_people tp
        JOIN people p ON p.id=tp."personId" AND p."deletedAt" IS NULL
    ), docs AS (
      SELECT t.id,'task' AS kind, x.id AS segment, x.body, 0 AS pos, NULL::jsonb AS extra
        FROM task_text x JOIN tasks t ON t.id=x."taskId" WHERE t."deletedAt" IS NULL
      UNION ALL
      SELECT m.id,'meeting',s.id,concat_ws(' ',sp."displayName",s.text),s."startMs",NULL
        FROM meeting_segments s JOIN meetings m ON s."meetingId"=m.id
        JOIN meeting_speakers sp ON sp.id=s."speakerId" WHERE m."deletedAt" IS NULL
      UNION ALL
      SELECT m.id,'meeting',NULL,a."originalName",2147483647,NULL
        FROM meeting_audios a JOIN meetings m ON m.id=a."meetingId" WHERE m."deletedAt" IS NULL
      UNION ALL
      SELECT i.id,'extension',NULL,concat_ws(' ',e.name,i.title,
        (SELECT string_agg(value,' ') FROM jsonb_each_text(i.data)
         WHERE key IN (SELECT f->>'key' FROM jsonb_array_elements(e.schema->'fields') f))),0,
        jsonb_build_object('title',i.title,'extensionId',e.id,'updatedAt',i."updatedAt",
          'tags', ARRAY(
            SELECT DISTINCT tag FROM jsonb_array_elements(e.schema->'fields') f
            CROSS JOIN LATERAL jsonb_array_elements_text(
              CASE WHEN f->>'type'='tags' AND jsonb_typeof(i.data->(f->>'key'))='array'
              THEN i.data->(f->>'key') ELSE '[]'::jsonb END
            ) AS tag
          ))
        FROM custom_extension_items i JOIN custom_extensions e ON e.id=i."extensionId"
        JOIN installed_modules im ON im."moduleId"=e.id
      UNION ALL
      SELECT r.id,'githubRepo',NULL,concat_ws(' ',r."fullName",r.description,r."zhSummary",
        r.notes,r.language,r.topics::text,r."customTags"::text,c.name),0,
        jsonb_build_object('title',r."fullName",'updatedAt',r."updatedAt",'tags',r."customTags" || r.topics)
        FROM github_star_repos r LEFT JOIN github_star_categories c ON c.id=r."categoryId"
        WHERE EXISTS(SELECT 1 FROM installed_modules WHERE "moduleId"='github-stars')
    ), normalized AS (
      SELECT *,regexp_replace(normalize(body,NFKC),'[[:space:]]+',' ','g') AS content FROM docs
    ), hits AS (
      SELECT *,ARRAY(SELECT term FROM unnest($1::text[]) term WHERE strpos(lower(content),term)>0) AS terms
      FROM normalized
    ), ranked AS (
      SELECT id,kind,extra,segment,terms,
        substring(content FROM greatest(1,strpos(lower(content),terms[1])-35) FOR 125) AS excerpt,
        row_number() OVER (PARTITION BY id ORDER BY cardinality(terms) DESC,pos,segment,body) AS rn
      FROM hits WHERE cardinality(terms)>0 OR ($2 AND kind IN ('githubRepo','extension'))
    )
    SELECT id,kind,extra,segment,terms,excerpt FROM ranked WHERE rn=1 OR cardinality($1::text[])>1
    ORDER BY id,rn`,
    [terms, !terms.length && tags.length > 0],
  )
  const result = new Map()
  for (const row of rows) {
    if (!result.has(row.id))
      result.set(row.id, {
        id: row.id,
        kind: row.kind,
        segmentId: row.segment,
        snippet: row.excerpt,
        ...row.extra,
        terms: [],
      })
    const owner = result.get(row.id)
    for (const term of row.terms) if (!owner.terms.includes(term)) owner.terms.push(term)
  }
  const notes = await searchNotes(db, body.query)
  return {
    matches: [...result.values()]
      .filter(
        (r) =>
          !r.title ||
          (terms.every((t) => r.terms.includes(t)) &&
            tags.every((t) => r.tags?.some((tag) => typeof tag === 'string' && normalizeSearch(tag) === t))),
      )
      .concat(
        notes.map((note) => ({
          id: note.id,
          kind: 'note',
          title: note.path,
          updatedAt: note.updatedAt,
          tags: note.tags,
          terms,
          snippet: note.snippet,
          segmentId: 'L' + note.line,
        })),
      ),
  }
}
