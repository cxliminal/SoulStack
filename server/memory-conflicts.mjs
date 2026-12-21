// Memory Conflict Detection & Resolution Engine:
// Detects time-slot contradictions, positive/negative preference contradictions, and duplicate overlap,
// while respecting temporary overrides (validUntil) and disjoint scopes (工作日 vs 周末).
import { z } from 'zod'
import { check, one } from './db.mjs'
import { cosineSimilarity, extractConceptVector, extractLexicalTokens } from './memory-retrieval.mjs'

const NEGATIVE_RE = /(?:不喜欢|不要|(?<!特|分|区|个|识|性|级|类)别|避免|拒绝|从不|忌口|讨厌|不再|禁止|千万别|绝不|不喝|不吃|不住|不想|反感|排斥)/
const POSITIVE_RE = /(?:喜欢|优先|总是|习惯|只喝|只吃|只住|一定要|偏向|首选|倾向|爱喝|爱吃|偏好|尽量选|推荐)/

const PERIOD_PATTERNS = [
  { id: 'morning', label: '早晨', re: /清晨|早上|早晨|早起|一大早/ },
  { id: 'forenoon', label: '上午', re: /上午/ },
  { id: 'noon', label: '中午', re: /中午|午间|午休/ },
  { id: 'afternoon', label: '下午', re: /下午|午后/ },
  { id: 'evening', label: '晚上', re: /晚上|晚间|傍晚|睡前|夜里|深夜|夜晚/ },
]

function zhNum(s) {
  if (/^\d+$/.test(s)) return Number(s)
  const map = { 零: 0, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (s === '十') return 10
  if (s.includes('十')) {
    const [a, b] = s.split('十')
    return (a ? map[a] ?? 1 : 1) * 10 + (b ? map[b] ?? 0 : 0)
  }
  return map[s] ?? NaN
}

export function extractTimeSignature(text) {
  const s = String(text || '').normalize('NFKC').replace(/(?:星期|礼拜|周)[一二三四五六日天]/g,' ')
  const hint = PERIOD_PATTERNS.find(p=>p.re.test(s))?.id || null
  const noTime = {period: hint, hour:null, minute:null}
  const clock = s.match(/(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/)
  const chinese = clock ? null : s.match(/([零一两二三四五六七八九十\d]{1,3})[点时](?!间|候|长)(?:钟)?\s*(?:(半|一刻|三刻)|([零一两二三四五六七八九十\d]{1,3})分?)?/)
  if(!clock && !chinese) return noTime
  let hour = clock ? Number(clock[1]) : zhNum(chinese[1])
  let minute=0
  if(clock) minute=Number(clock[2])
  else if(chinese[2]) minute={半:30,一刻:15,三刻:45}[chinese[2]]
  else if(chinese[3]) minute=zhNum(chinese[3].replace(/^零(?=.)/,''))
  if(!Number.isInteger(hour)||hour<0||hour>24||!Number.isInteger(minute)||minute<0||minute>59||(hour===24 && minute)) return noTime
  const before=s.slice(0,(clock||chinese).index).trim()
  const mod=before.match(/(?:清晨|早上|早晨|上午|中午|下午|午后|傍晚|晚上|晚间|夜里|凌晨|深夜)$/)?.[0] || ''
  if(/下午|午后|傍晚|晚上|夜里|晚间|深夜/.test(mod)&&hour>0&&hour<12) hour+=12
  if(mod==='中午' && (hour===1||hour===2)) hour+=12
  if(hour===12 && /凌晨|晚上|夜里|深夜/.test(mod)) hour=0
  hour%=24
  const period = hint || (hour<9?'morning':hour<12?'forenoon':hour<14?'noon':hour<18?'afternoon':'evening')
  return {period,hour,minute}
}

export function extractPolarity(text) {
  const s = String(text || '')
  if (NEGATIVE_RE.test(s)) return 'negative'
  if (POSITIVE_RE.test(s)) return 'positive'
  return 'neutral'
}

// ISO weekday bits allow overlap between ranges such as 周一至周三 and 周三至周五.
function dayMask(text) {
  const s = String(text || '').normalize('NFKC').replaceAll('星期','周').replaceAll('礼拜','周')
  let mask = 0
  if (/(?<!非)工作日/.test(s)) mask |= 31
  if (/非工作日|周末|双休日|休息日/.test(s)) mask |= 96
  const position = name => Number(name) ? Number(name)-1 : '一二三四五六日'.indexOf(name === '天' ? '日' : name)
  for(const match of s.matchAll(/周([一二三四五六日天1-7])(?:\s*(?:至|到|[-~—])\s*(?:次|下)?周?([一二三四五六日天1-7]))?/g)){
    const [,start,end] = match
    let i = position(start)
    const j = position(end || start)
    for(let n=0;n<7;n++) {
      mask |= 1 << i
      if (i===j) break
      i = (i+1)%7
    }
    // 周一、三、五 and 周二四六 omit repeated weekday prefixes. A trailing
    // clock such as 周四五点 must not add Friday to the scope.
    let rest = s.slice(match.index+match[0].length)
    let next
    while ((next = rest.match(/^\s*[、,及和与]?\s*([一二三四五六日天1-7])(?![点时:月号\d])/))) {
      mask |= 1 << position(next[1])
      rest = rest.slice(next[0].length)
    }
  }
  return mask
}

function datesOverlap(a, b) {
  const aStart = a.validFrom || '0000-01-01'
  const aEnd = a.validUntil || '9999-12-31'
  const bStart = b.validFrom || '0000-01-01'
  const bEnd = b.validUntil || '9999-12-31'
  return aStart <= bEnd && bStart <= aEnd
}

function isTemporaryOverride(a, b) {
  const aTemp = Boolean(a.validUntil)
  const bTemp = Boolean(b.validUntil)
  return aTemp !== bTemp
}

function jaccard(setA, setB) {
  if (!setA.size || !setB.size) return 0
  let inter = 0
  for (const x of setA) if (setB.has(x)) inter += 1
  return inter / (setA.size + setB.size - inter)
}

function stripTimeAndPolarityWords(text) {
  return String(text || '')
    .replace(
      /(?:清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|凌晨|工作日|周末|双休日|优先|建议|喜欢|不喜欢|不要|避免|拒绝|习惯|安排|时|点|半|一刻|[0-9:：])/g,
      ' ',
    )
    .trim()
}

export function makeConflictPairKey(idA, idB) {
  return [String(idA), String(idB)].sort().join('::')
}

function profile(memory) {
  const text = [memory.title, ...(memory.tags || [])].join(' ')
  return {
    memory,
    dayMask: dayMask(memory.scope) || dayMask(memory.title) || 127,
    topic: extractLexicalTokens(stripTimeAndPolarityWords(text)),
    full: extractLexicalTokens(text),
    tags: new Set(memory.tags || []),
    concepts: extractConceptVector(text),
    time: extractTimeSignature(memory.title),
    polarity: extractPolarity(memory.title),
    title: String(memory.title || '').trim().toLowerCase(),
  }
}

export function detectPairConflict(a, b) {
  if (!a || !b || (a.id && b.id && a.id === b.id)) return null
  if (a.deletedAt || b.deletedAt) return null
  if ((a.status && a.status !== 'confirmed') || (b.status && b.status !== 'confirmed')) return null
  return compareProfiles(profile(a), profile(b))
}

function compareProfiles(x, y) {
  if (!datesOverlap(x.memory, y.memory) || isTemporaryOverride(x.memory, y.memory)) return null
  if (!(x.dayMask & y.dayMask)) return null
  const topicTokA = x.topic, topicTokB = y.topic
  const fullTokA = x.full, fullTokB = y.full
  const tagSetA = x.tags, tagSetB = y.tags

  const lexJaccard = jaccard(topicTokA, topicTokB)
  const fullJaccard = jaccard(fullTokA, fullTokB)
  const tagOverlap = jaccard(tagSetA, tagSetB)
  const sem = cosineSimilarity(x.concepts, y.concepts)

  const topicSim = Math.max(lexJaccard, tagOverlap * 0.85, sem.score * 0.75)

  // 1. Time-slot conflict on the same topic
  const tA = x.time, tB = y.time
  const bothHaveTime = Boolean(tA.period || tA.hour != null) && Boolean(tB.period || tB.hour != null)
  if (bothHaveTime && (lexJaccard >= 0.25 || (sem.score >= 0.5 && tagOverlap >= 0.33))) {
    const bothPrecise=tA.hour != null && tB.hour != null
    const timeDiff=bothPrecise ? tA.hour!==tB.hour || tA.minute!==tB.minute :
      (tA.period && tB.period && tA.period!==tB.period && !(['morning','forenoon'].includes(tA.period) && ['morning','forenoon'].includes(tB.period)))
    if (timeDiff) {
      return {
        type: 'time_conflict',
        severity: 'high',
        reason: '两条记忆针对相同主题和适用范围，但指定了互相冲突的时间段或时刻。',
      }
    }
  }

  // 2. Polarity conflict (positive preference vs negative avoidance on the same topic)
  const polA = x.polarity, polB = y.polarity
  if (
    ((polA === 'positive' && polB === 'negative') || (polA === 'negative' && polB === 'positive')) &&
    (lexJaccard >= 0.22 || (sem.score >= 0.55 && topicSim >= 0.35))
  ) {
    return {
      type: 'polarity_conflict',
      severity: 'high',
      reason: '两条记忆针对同一主题表达了相反的偏好倾向（一边鼓励/优先，另一边排斥/避免）。',
    }
  }

  // 3. Near-duplicate redundancy
  const cleanA = x.title, cleanB = y.title
  if (cleanA && cleanB && (cleanA === cleanB || fullJaccard >= 0.72)) {
    return {
      type: 'duplicate_overlap',
      severity: 'medium',
      reason: '两条记忆表述高度重复，建议合并或归档其中一条以保持记忆库精炼。',
    }
  }

  return null
}

function compactMemory(m) {
  return {
    id: m.id,
    title: m.title,
    scope: m.scope || '',
    tags: m.tags || [],
    category: m.category || 'preference',
    pinned: Boolean(m.pinned),
    validFrom: m.validFrom || null,
    validUntil: m.validUntil || null,
    version: m.version,
    source: m.source || '',
  }
}

export function detectAllMemoryConflicts(memories, dismissals = [], today = null) {
  const active = (memories || []).filter(
    (m) =>
      m.kind === 'memory' &&
      !m.deletedAt &&
      m.status === 'confirmed' &&
      (!today || ((!m.validFrom || m.validFrom <= today) && (!m.validUntil || m.validUntil >= today))),
  )
  const dismissalMap = new Map((dismissals || []).map((d) => [d.pairKey, d]))
  const conflicts = []
  const profiles = active.map(profile)

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const hit = compareProfiles(profiles[i], profiles[j])
      if (!hit || active[i].id === active[j].id) continue
      const [a, b] = [active[i], active[j]].sort((x, y) => String(x.id).localeCompare(String(y.id)))
      const pairKey = makeConflictPairKey(a.id, b.id)
      const dismissed = dismissalMap.get(pairKey)
      if (dismissed && dismissed.aVersion === a.version && dismissed.bVersion === b.version) {
        continue
      }
      conflicts.push({
        pairKey,
        ...hit,
        a: compactMemory(a),
        b: compactMemory(b),
      })
    }
  }
  return conflicts
}

const draftInput=z.object({
  id:z.uuid().nullish(),title:z.string().trim().min(1).max(500), scope:z.string().max(4000).nullish(),
  tags:z.array(z.string().trim().min(1).max(32)).max(16).nullish(),
  validFrom:z.iso.date().nullish(),validUntil:z.iso.date().nullish(),
}).refine(x=>!x.validFrom || !x.validUntil || x.validFrom<=x.validUntil)
export function parseConflictDraft(input){
  const parsed=draftInput.safeParse(input)
  check(parsed.success,'请检查记忆正文、标签和有效日期。')
  return parsed.data
}

export function detectConflictsForCandidate(candidate, existingMemories, today = null) {
  const draft = {
    id: candidate.id || '__candidate__',
    title: candidate.title || '',
    scope: candidate.scope || '',
    tags: candidate.tags || [],
    validFrom: candidate.validFrom || null,
    validUntil: candidate.validUntil || null,
    status: 'confirmed',
    deletedAt: null,
  }
  if (today && draft.validUntil && draft.validUntil < today) return []
  const active = (existingMemories || []).filter(
    (m) => m.kind === 'memory' && m.id !== draft.id && !m.deletedAt && m.status === 'confirmed' &&
      (!today || !m.validUntil || m.validUntil >= today),
  )
  const hits = []
  const incoming = profile(draft)
  for (const m of active) {
    const hit = compareProfiles(incoming, profile(m))
    if (hit) {
      hits.push({
        ...hit,
        existing: compactMemory(m),
      })
    }
  }
  return hits
}

export async function listConflictDismissals(db) {
  const { rows } = await db.query(
    'SELECT "pairKey", "aId", "bId", "aVersion", "bVersion", "dismissedAt" FROM memory_conflict_dismissals',
  )
  return rows
}

export async function dismissMemoryConflict(db, body) {
  check(body && typeof body === 'object', '冲突忽略参数无效。')
  check(z.uuid().safeParse(body.aId).success && z.uuid().safeParse(body.bId).success, '记忆编号无效。')
  check(body.aId !== body.bId, '不能忽略同一条记忆。')
  const versions=new Map([[body.aId.toLowerCase(),body.aVersion],[body.bId.toLowerCase(),body.bVersion]])
  check(versions.size===2,'不能忽略同一条记忆。')
  const [aId, bId] = [...versions.keys()].sort()
  const aRow = await one(db, 'SELECT id, version FROM memories WHERE id = $1 AND "deletedAt" IS NULL', [aId])
  const bRow = await one(db, 'SELECT id, version FROM memories WHERE id = $1 AND "deletedAt" IS NULL', [bId])
  check(aRow && bRow, '对应记忆已不存在或已移入回收站。', 404)
  for(const row of [aRow,bRow]){
    check(versions.get(row.id)===undefined || versions.get(row.id)===row.version,'记忆已变化，请重新核对冲突。',409)
  }
  const pairKey = makeConflictPairKey(aId, bId)
  return one(
    db,
    `INSERT INTO memory_conflict_dismissals ("pairKey", "aId", "bId", "aVersion", "bVersion")
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ("pairKey") DO UPDATE SET "aVersion" = EXCLUDED."aVersion", "bVersion" = EXCLUDED."bVersion", "dismissedAt" = now()
     RETURNING *`,
    [pairKey, aId, bId, aRow.version, bRow.version],
  )
}
