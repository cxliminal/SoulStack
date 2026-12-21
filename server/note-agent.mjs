import { check, local, one, zone } from './db.mjs'
import { agentNote, searchNotes } from './note-retrieval.mjs'
import { prepareAssist, verifyAssist } from './note-assist-data.mjs'
import { noteKey, titleOf } from '../shared/note-links.mjs'
import { noteSections, wikiParts } from '../shared/note-document.mjs'

const noMatch = '没有找到可供 Agent 查阅的笔记。请核对关键词、笔记路径和访问设置。'
const unavailable = '笔记内容或访问权限已变化，请重新打开笔记后再提问。'

const journal = /(今天|昨天|前天|今日|昨日|前日)的?日记|(今日|昨日)笔记/
const daysAgo = { 今天: 0, 今日: 0, 昨天: 1, 昨日: 1, 前天: 2, 前日: 2 }

function journals(query, now) {
  const paths = new Set()
  for (const [, date, shortcut] of query.matchAll(new RegExp(journal.source, 'g'))) {
    const day = now.setZone(zone).minus({ days: daysAgo[date || shortcut] })
    paths.add('日记/' + day.toISODate())
  }
  return Array.from(paths, (target) => ({ target }))
}

export function noteIntent(text, noteId = null, mode = 'readonly') {
  if (noteId) return { kind: 'ask', query: text, id: noteId }
  const command = text.match(/^\/(问笔记|读笔记|搜笔记|搜索笔记|笔记)(?:\s+([\s\S]*))?$/)
  if (command)
    return {
      kind: command[1] === '问笔记' ? 'ask' : command[1] === '读笔记' ? 'read' : 'find',
      query: command[2]?.trim() || '',
    }
  if (/^\/|挂载|资料目录|外部目录/.test(text)) return null
  const mentions =
    /我的笔记|笔记库|笔记[里中内]|笔记中的|笔记[《「“"]|(?:查阅|整理|搜索|查找|总结|分析|解读|阅读|查看|找一下|查一下|根据|参照|对比|结合|看看|检索)(?:一下)?(?:我的|这篇|这份|那篇)?笔记/.test(
      text,
    )
  const named = /\[\[[^\]]+\]\]/.test(text)
  const recent = /(?:最近|最新|刚写|刚刚写)[^。，！？\n]{0,16}笔记/.test(text)
  const daily = journal.test(text)
  if (!mentions && !named && !recent && !daily) return null
  if (named && /^(?:\s*\[\[[^\[\]\n]+\]\]\s*)+$/.test(text)) return { kind: 'read', query: text }
  // In work mode a generic "organize notes" request refers to the user's
  // mounted files. Only a clear library reference changes that workflow.
  if (mode === 'work' && !named && !recent && !daily && !/笔记库|我的笔记|笔记[里中内《「“"]/.test(text))
    return null
  if (
    /(?:写|存|保存|创建|新建|添加|追加|删除|清空|修改|改写|移动)(?:入|到|为|成|进|一篇|一条|我的|这篇|这条|一下)*笔记/.test(
      text,
    )
  )
    return null
  if (
    !named &&
    !/什么|哪些|多少|怎么|为何|为什么|有没|记得|提到|[?？]|查阅|整理|搜索|查找|总结|分析|解读|阅读|查看|找一下|查一下|根据|参照|对比|结合|看看|检索|概括|列出|回顾|解释|说了/.test(
      text,
    )
  )
    return null
  const kind =
    /^(?:请|帮我|请帮我)?(?:搜[索寻]|检索|找一下|查找|列出)/.test(text) &&
    !/回答|总结|分析|解释|整理/.test(text)
      ? 'find'
      : 'ask'
  return { kind, query: text }
}

function recentScope(query) {
  const recent =
    /(?:最近|最新|刚刚写|刚写)(?:编辑|更新|修改|写|新建|保存)?(?:了|过)?的?\s*(?:([0-9]{1,3}|[一二两三四五六七八九十几])\s*篇(?:的)?)?/
  const match = query.normalize('NFKC').match(recent)
  if (!match) return null
  const number = match[1]
  const count =
    !number || number === '几'
      ? null
      : number === '两'
        ? 2
        : Number(number) || '零一二三四五六七八九十'.indexOf(number)
  return { count, remaining: match.input.replace(recent, ' ') }
}

function keywords(query) {
  const text = query
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^(?:请|帮我|请帮我|麻烦|给我|试着)*/, '')
    .replace(
      /(?:我的|这篇|这份|那篇|所有|全部|最近|最新|几篇|几份|笔记库|笔记|里面|里边|里有|中有|中的|里的|关于|有关于|有关|记录的|相关的|相关|查阅|查一下|找一下|搜索|查找|看看|查看|阅读|结合|从中|结合|检索|资料|参照|总结|解读|概括|说了|提到|写了|整理|根据|回顾|分析|提取|一下|列出|介绍|内容|是什么|怎么样|什么时候|哪些|什么|怎么|如何|有没有|能否|告诉我|记得|里面|多少|详细|一下|问题)/g,
      ' ',
    )
    .replace(/[，,。?!：:；;、“”《》「」()]/g, ' ')
    .replace(/(^|\s)[在里中有的了把从为我吗呢]+(?=\s|$)/g, ' ')
    .trim()
  const words = text
    .split(/\s+/)
    .map((s) => s.replace(/^[里的中]/, '').replace(/[的呢吗]$/, ''))
    .filter(Boolean)
  const terms = new Set(words.slice(0, 8))
  for (const word of words)
    if (!word.startsWith('#')) {
      for (const size of [3, 2])
        for (let i = 0; i <= word.length - size && terms.size < 28; i++) {
          const part = word.slice(i, i + size)
          if (/^\p{Script=Han}+$/u.test(part) && !/(哪个|的事|可以|需要|之前|我们|这个|那个)/.test(part))
            terms.add(part)
        }
    }
  return { text: words.join(' '), expanded: [...terms].join(' ') }
}

const ref = (row, line = row.line || 1) => ({ id: row.id, path: row.path, version: row.version, line })
const names = (query) => {
  const direct = [...query.matchAll(/\[\[([^\[\]\n]{1,640})\]\]/g)].map((m) => wikiParts(m[0]))
  if (direct.length) return direct
  return [...query.matchAll(/《([^《》\n]{1,640})》|笔记[「“"]([^」”"\n]{1,640})[」”"]/g)].map((m) => ({
    target: m[1] || m[2],
  }))
}

async function byName(db, target) {
  const key = noteKey(target.replace(/^\//, ''))
  const { rows } = await db.query(
    `SELECT id,path,version,aliases FROM note_pages WHERE "deletedAt" IS NULL AND "agentAllowed" AND NOT sensitive ORDER BY path`,
  )
  const exact = rows.filter((n) => noteKey(n.path) === key)
  const file = rows.filter((n) => noteKey(titleOf(n.path)) === key)
  const matches = target.includes('/')
    ? exact
    : file.length
      ? file
      : rows.filter((n) => n.aliases.some((a) => noteKey(a) === key))
  const result = []
  for (const row of matches.slice(0, 12)) {
    const document = await agentNote(db, row.id)
    if (document) result.push(document)
  }
  return result
}

export async function prepareNoteAnswer(db, intent, noteVersion, noteRange, now = local()) {
  // Only the dedicated inspector endpoint may supply a validated source plan.
  // readChat rejects extra fields in the public chat range.
  if (noteRange?.plan) return prepareAssist(db, noteRange.plan)
  const config = await one(db, 'SELECT "agentEnabled" FROM note_library WHERE singleton')
  if (!config.agentEnabled)
    return { summary: '笔记库已关闭 Agent 访问，可在笔记的访问设置中重新开启。', sources: [] }
  const query = intent.query
  if (!query && intent.kind !== 'find')
    return { summary: '请在命令后写出笔记路径或需要回答的问题。', sources: [] }
  const chosen = names(query)
  const plainRead = intent.kind === 'read' && query.match(journal)?.[0] !== query
  const selected =
    chosen.length || intent.kind === 'find' || intent.id || plainRead ? chosen : journals(query, now)
  const wanted = []
  if (intent.id) {
    const doc = await agentNote(db, intent.id, noteRange)
    check(doc && doc.version === noteVersion, unavailable, 409)
    wanted.push({ doc })
  } else if (intent.kind === 'read' || selected.length) {
    const targets = selected.length ? selected : [wikiParts('[[' + query + ']]')]
    check(targets.length <= 6, '一次最多指定 6 篇笔记。')
    for (const { target, anchor } of targets) {
      const matches = await byName(db, target)
      if (!matches.length) return { summary: noMatch, sources: [] }
      if (matches.length > 1)
        return {
          summary: '发现同名笔记，请指定完整路径，例如 [[' + matches[0].path + ']]。',
          sources: matches.map((m) => ref(m)),
        }
      wanted.push({ doc: matches[0], anchor })
    }
  } else {
    const local = intent.kind === 'find'
    const literal = local && /^\/(?:笔记|搜笔记|搜索笔记)/.test(intent.original || '')
    const recent = literal ? null : recentScope(query)
    const terms = keywords(recent?.remaining ?? query)
    const raw = literal ? query : terms.text
    if (!local && !raw && !recent)
      return {
        summary: '请给一个具体关键词或用 [[笔记名]] 指定范围，也可以让我总结最近的笔记。',
        sources: [],
      }
    const maximum = local ? 20 : 5
    const limit = recent?.count ?? maximum
    if (limit < 1 || limit > maximum) return { summary: `请指定 1 到 ${maximum} 篇最近的笔记。`, sources: [] }
    let hits = await searchNotes(db, raw, { agent: true, limit, recent: !!recent })
    if (!hits.length && !local && terms.expanded) {
      hits = await searchNotes(db, terms.expanded, { agent: true, limit, any: true, recent: !!recent })
    }
    if (!hits.length) return { summary: noMatch, sources: [] }
    if (local)
      return {
        summary:
          (raw ? '笔记检索' : '最近的笔记') +
          ' · ' +
          hits.length +
          ' 篇\n\n' +
          hits.map((n, i) => `[${i + 1}] ${n.path} · 第 ${n.line} 行\n${n.snippet}`).join('\n\n'),
        sources: hits.map((n) => ref(n)),
      }
    for (const hit of hits) {
      const doc = await agentNote(db, hit.id)
      if (doc) wanted.push({ doc, line: hit.line })
    }
  }
  const notes = [],
    sources = []
  const limit =
    intent.kind === 'read' ? 65536 : Math.min(32000, Math.floor(60000 / Math.max(1, wanted.length)))
  for (const { doc, anchor, line = 1 } of wanted) {
    const section = noteSections(doc.markdown, anchor)
    if (!section) return { summary: '没有在本篇笔记中找到所指标题或块，请核对链接。', sources: [ref(doc)] }
    const body = section.markdown
    const index =
      !anchor && line > 1
        ? body
            .split('\n')
            .slice(0, line - 1)
            .join('\n').length + 1
        : 0
    const start = Math.max(0, Math.min(index - Math.floor(limit / 4), body.length - limit))
    const text = body.slice(start, start + limit).toWellFormed()
    const source = ref(doc, doc.selectionLine || (anchor ? section.line : line))
    sources.push(source)
    notes.push({
      ...source,
      text,
      firstLine: (doc.selectionLine || section.line) + body.slice(0, start).split('\n').length - 1,
      truncated: body.length > limit,
    })
  }
  if (!notes.length) return { summary: noMatch, sources: [] }
  if (intent.kind !== 'ask')
    return {
      summary: notes
        .map(
          (n, i) =>
            `[${i + 1}] ${n.path}\n\n${n.text.trim() || '（空笔记）'}${n.truncated ? '\n（已截取部分内容，点击来源查看完整笔记）' : ''}`,
        )
        .join('\n\n'),
      sources,
    }
  return { notes, sources }
}

export async function verifyNoteSources(db, sources) {
  if (!sources.length) return
  if (sources[0]?.kind === 'note') return verifyAssist(db, sources)
  const { rows } = await db.query(
    `SELECT id,version FROM note_pages WHERE id=ANY($1::uuid[]) AND "agentAllowed"
   AND "deletedAt" IS NULL AND NOT sensitive AND (SELECT "agentEnabled" FROM note_library WHERE singleton)`,
    [sources.map((n) => n.id)],
  )
  const versions = new Map(rows.map((n) => [n.id, n.version]))
  check(
    sources.every((n) => versions.get(n.id) === n.version),
    unavailable,
    409,
  )
}
