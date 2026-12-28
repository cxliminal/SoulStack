import { titleOf } from '../shared/note-catalog.mjs'

const prefix = 'soulstack.notes.'
export function readNoteSetting(name, fallback) {
  try {
    return JSON.parse(localStorage.getItem(prefix + name)) ?? fallback
  } catch {
    return fallback
  }
}
export function storeNoteSetting(name, value) {
  try {
    localStorage.setItem(prefix + name, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

// Retain a separate recovery copy per window and note. Never re-apply another
// writer's edits automatically. Old workspaces are isolated by library epoch.
const owner = crypto.randomUUID()
export function draftStorage(epoch, id) {
  const backup = prefix + 'recover.' + epoch + '.' + owner + '.' + id
  return {
    getItem(key) {
      try {
        const scoped = key + '.' + epoch
        const saved = sessionStorage.getItem(scoped)
        if (saved) return saved
        const legacy = sessionStorage.getItem(key)
        if (legacy && JSON.parse(legacy)?.epoch === epoch) {
          sessionStorage.setItem(scoped, legacy)
          sessionStorage.removeItem(key)
          return legacy
        }
        return null
      } catch {
        return null
      }
    },
    setItem(key, value) {
      try {
        sessionStorage.setItem(key + '.' + epoch, value)
      } catch {}
      try {
        localStorage.setItem(backup, value)
      } catch {}
    },
    removeItem(key) {
      const value = this.getItem(key)
      try {
        sessionStorage.removeItem(key + '.' + epoch)
      } catch {}
      try {
        localStorage.removeItem(backup)
        // Re-loading the same tab gives the window a new token.
        const saved = JSON.parse(value)
        for (const item of recoverDrafts(epoch))
          if (item.token === saved?.token) localStorage.removeItem(item.key)
      } catch {}
    },
  }
}
export function recoverDrafts(epoch) {
  const drafts = []
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix + 'recover.' + epoch + '.')) continue
      try {
        const item = JSON.parse(localStorage.getItem(key))
        if (item?.markdown && item.epoch === epoch) drafts.push({ ...item, key })
      } catch {}
    }
  } catch {}
  return drafts
}
export function emptyNote({ id, folder = '', tag = '', agentAllowed, epoch }) {
  return {
    id,
    folder,
    tag,
    agentAllowed,
    epoch,
    version: 0,
    pending: true,
    markdown: '',
    path: (folder ? folder + '/' : '') + '未命名笔记',
    aliases: [],
    tags: [],
    links: [],
    snippet: '',
    updatedAt: new Date().toISOString(),
  }
}
const initials = new Map()
const collator = new Intl.Collator('zh-CN-u-co-pinyin')
const thresholds = Array.from('阿八嚓搭蛾发噶哈击喀垃妈拿哦啪期然撒塌挖昔压匝')
const alphabet = 'abcdefghjklmnopqrstwxyz'
export function initialsOf(text) {
  return Array.from(text.toLowerCase(), (ch) => {
    if (!/\p{Script=Han}/u.test(ch)) return ch
    if (!initials.has(ch)) {
      let lo = 0,
        hi = thresholds.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (collator.compare(ch, thresholds[mid]) >= 0) lo = mid + 1
        else hi = mid
      }
      initials.set(ch, alphabet[Math.max(0, lo - 1)])
    }
    return initials.get(ch)
  }).join('')
}
export function findPages(pages, term, recent = []) {
  const q = term.trim().normalize('NFKC').toLowerCase()
  const order = new Map(recent.map((id, i) => [id, i]))
  const candidates = []
  for (const p of pages) {
    if (p.deletedAt) continue
    const text = titleOf(p.path).normalize('NFKC').toLowerCase()
    const score = !q
      ? 0
      : text === q
        ? 0
        : text.startsWith(q)
          ? 1
          : text.includes(q)
            ? 2
            : p.aliases.some((a) => a.toLowerCase().includes(q))
              ? 3
              : p.path.toLowerCase().includes(q)
                ? 4
                : /^[a-z0-9]+$/.test(q) && initialsOf(text).includes(q)
                  ? 5
                  : -1
    if (score !== -1) candidates.push({ p, score, rank: order.get(p.id) ?? (p.pinned ? 200 : 300) })
  }
  return candidates
    .sort((a, b) => a.score - b.score || a.rank - b.rank)
    .slice(0, 60)
    .map((v) => v.p)
}

// Longest common subsequence on paragraphs. If two very long versions
// diverge entirely, compare their changed range without a quadratic table.
export function paragraphDiff(before, after) {
  const a = before.split(/\n{2,}/),
    b = after.split(/\n{2,}/)
  let first = 0,
    end = a.length,
    stop = b.length
  while (first < end && first < stop && a[first] === b[first]) first++
  while (end > first && stop > first && a[end - 1] === b[stop - 1]) {
    end--
    stop--
  }
  const changes = []
  if ((end - first) * (stop - first) > 250000)
    return [
      ['del', a.slice(first, end).join('\n\n')],
      ['ins', b.slice(first, stop).join('\n\n')],
    ]
  const m = end - first,
    n = stop - first,
    rows = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      rows[i][j] =
        a[i + first] === b[j + first] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1])
  for (let i = 0, j = 0; i < m || j < n;) {
    if (i < m && j < n && a[first + i] === b[first + j]) {
      i++
      j++
      continue
    }
    if (j >= n || (i < m && rows[i + 1][j] >= rows[i][j + 1])) changes.push(['del', a[first + i++]])
    else changes.push(['ins', b[first + j++]])
  }
  return changes
}

export function rawOffset(text, pos) {
  if (!Number.isInteger(pos)) throw new Error('先在编辑器定位光标。')
  const lf = text.replace(/\r\n?/g, '\n')
  if (pos > lf.length) throw new Error('正文已改变，请重新选择。')
  let i = 0
  for (let k = 0; k < pos; k++, i++) if (text[i] === '\r' && text[i + 1] === '\n') i++
  return i
}

export const noteStamp = (value) =>
  new Date(value).toLocaleString('zh-CN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Shanghai',
  })
