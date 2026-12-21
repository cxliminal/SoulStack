import { z } from 'zod'
import { check, one, tx } from './db.mjs'
import { decryptSecret, encryptSecret, inspectSecretStatus } from './dbstudio-crypto.mjs'

const PAT_AAD = 'github-stars-pat'

const DEFAULT_CATEGORIES = [
  { name: 'AI 与大模型', color: '#6653df', description: 'LLM、Agent、RAG、提示词与 AI 基础设施', ordinal: 1 },
  { name: '前端与 UI', color: '#e11d48', description: 'Web 框架、组件库、可视化与交互设计', ordinal: 2 },
  { name: '后端与架构', color: '#2563eb', description: '服务端框架、数据库、分布式与云原生', ordinal: 3 },
  {
    name: '开发效率工具',
    color: '#19866e',
    description: 'CLI、编辑器插件、脚本自动化与调试利器',
    ordinal: 4,
  },
  {
    name: '学习与参考资料',
    color: '#d97706',
    description: '开源教程、路线图、Awesome 清单与面试资料',
    ordinal: 5,
  },
]

const STATUS_VALUES = ['explore', 'trying', 'active', 'archived']
const COLOR_RE = /^#[0-9a-f]{6}$/i
const USERNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/
const REPO_FULLNAME_RE = /^([a-zA-Z0-9_.-]{1,100})\/([a-zA-Z0-9_.-]{1,100})$/

function cleanTags(arr, max = 12) {
  if (!Array.isArray(arr)) return []
  return [
    ...new Set(
      arr
        .map((t) =>
          String(t || '')
            .trim()
            .slice(0, 32),
        )
        .filter(Boolean),
    ),
  ].slice(0, max)
}

export function parseGithubRepoRef(raw) {
  const s = String(raw || '').trim()
  if (!s) return null
  const urlMatch = s.match(
    /^https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?(?:[/?#].*)?$/i,
  )
  const match = urlMatch || s.replace(/\.git$/i, '').match(REPO_FULLNAME_RE)
  if (match) {
    const [, owner, name] = match
    const fullName = `${owner}/${name}`
    if (
      fullName.length <= 200 &&
      REPO_FULLNAME_RE.test(fullName) &&
      ![owner, name].some((v) => v === '.' || v === '..')
    ) {
      return { owner, name, fullName }
    }
  }
  return null
}

async function ensureDefaultCategories(db) {
  const row = await one(db, 'SELECT count(*)::int AS cnt FROM github_star_categories')
  if (row?.cnt > 0) return
  for (const cat of DEFAULT_CATEGORIES) {
    await db.query(
      `INSERT INTO github_star_categories (name, color, description, ordinal)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [cat.name, cat.color, cat.description, cat.ordinal],
    )
  }
}

async function loadDecryptedToken(db) {
  const cfg = await one(db, 'SELECT username, "tokenEnc" FROM github_stars_config WHERE singleton=true')
  return { username: cfg?.username || '', token: await decodeToken(cfg?.tokenEnc) }
}

async function decodeToken(encrypted) {
  if (!encrypted) return ''
  const dec = await decryptSecret(encrypted, PAT_AAD)
  if (!dec.ok) {
    check(false, '已保存的 GitHub Token 无法解密，请在设置中重新填写。', 400)
  }
  return dec.value || ''
}

function githubHeaders(token, accept = 'application/vnd.github+json') {
  return {
    Accept: accept,
    'User-Agent': 'SoulStack-GitHubStars/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

function normalizeGithubApiRepo(raw, starredAt = null) {
  const fullName = String(raw?.full_name || '').trim()
  const githubId = Number(raw?.id)
  check(
    REPO_FULLNAME_RE.test(fullName) &&
      fullName.length <= 200 &&
      parseGithubRepoRef(fullName) &&
      Number.isSafeInteger(githubId) &&
      githubId > 0,
    'GitHub 返回的仓库数据不完整，未变更本地收藏。',
    502,
  )
  const [owner, name] = fullName.split('/')
  return {
    githubId,
    fullName,
    owner,
    name,
    htmlUrl: `https://github.com/${fullName}`,
    homepage: String(raw.homepage || '')
      .trim()
      .slice(0, 500),
    description: String(raw.description || '')
      .trim()
      .slice(0, 1200),
    language: String(raw.language || '')
      .trim()
      .slice(0, 60),
    stargazersCount: Math.max(0, Number(raw.stargazers_count) || 0),
    forksCount: Math.max(0, Number(raw.forks_count) || 0),
    openIssuesCount: Math.max(0, Number(raw.open_issues_count) || 0),
    license: String(
      raw.license?.spdx_id && raw.license.spdx_id !== 'NOASSERTION'
        ? raw.license.spdx_id
        : raw.license?.name || '',
    ).slice(0, 60),
    archived: Boolean(raw.archived),
    isPrivate: Boolean(raw.private),
    topics: cleanTags(raw.topics, 16),
    starredAt: starredAt || raw.starred_at || null,
    pushedAt: raw.pushed_at || null,
  }
}

async function upsertGithubRepo(db, repo, extras = null) {
  // A GitHub ID survives renames and transfers. A name can be reused by a different repository.
  const { rows: matches } = await db.query(
    'SELECT * FROM github_star_repos WHERE "githubId"=$1 OR lower("fullName")=lower($2) FOR UPDATE',
    [repo.githubId, repo.fullName],
  )
  const prior = matches[0]
  check(
    matches.length < 2 && !(prior?.githubId && repo.githubId && Number(prior.githubId) !== repo.githubId),
    `仓库「${repo.fullName}」与已有收藏的编号冲突。请核对后再同步，原有笔记已保留。`,
    409,
  )
  if (prior && !repo.githubId) return prior

  return one(
    db,
    `INSERT INTO github_star_repos (
       id, "githubId", "fullName", owner, name, "htmlUrl", homepage, description, language,
       "stargazersCount", "forksCount", "openIssuesCount", license, archived, "isPrivate",
       topics, "starredAt", "pushedAt",
       "categoryId", "customTags", status, rating, notes, "zhSummary"
     ) VALUES (
       COALESCE($24::uuid,gen_random_uuid()), $1, $2, $3, $4, $5, $6, $7, $8,
       $9, $10, $11, $12, $13, $14,
       $15::jsonb, $16, $17,
       $18, $19::jsonb, $20, $21, $22, $23
     )
     ON CONFLICT (id) DO UPDATE SET
       "fullName" = EXCLUDED."fullName",
       "readmeExcerpt" = CASE WHEN EXCLUDED."pushedAt" IS NOT NULL AND EXCLUDED."pushedAt" IS DISTINCT FROM github_star_repos."pushedAt"
                           THEN '' ELSE github_star_repos."readmeExcerpt" END,
       "githubId" = COALESCE(EXCLUDED."githubId", github_star_repos."githubId"),
       owner = EXCLUDED.owner,
       name = EXCLUDED.name,
       "htmlUrl" = EXCLUDED."htmlUrl",
       homepage = EXCLUDED.homepage,
       description = EXCLUDED.description,
       language = EXCLUDED.language,
       "stargazersCount" = EXCLUDED."stargazersCount",
       "forksCount" = EXCLUDED."forksCount",
       "openIssuesCount" = EXCLUDED."openIssuesCount",
       license = EXCLUDED.license,
       archived = EXCLUDED.archived,
       "isPrivate" = EXCLUDED."isPrivate",
       topics = EXCLUDED.topics,
       "starredAt" = COALESCE(EXCLUDED."starredAt", github_star_repos."starredAt"),
       "pushedAt" = COALESCE(EXCLUDED."pushedAt", github_star_repos."pushedAt"),
       "updatedAt" = now()
     RETURNING *`,
    [
      repo.githubId,
      repo.fullName,
      repo.owner,
      repo.name,
      repo.htmlUrl,
      repo.homepage,
      repo.description,
      repo.language,
      repo.stargazersCount,
      repo.forksCount,
      repo.openIssuesCount,
      repo.license,
      repo.archived,
      repo.isPrivate,
      JSON.stringify(repo.topics || []),
      repo.starredAt,
      repo.pushedAt,
      extras?.categoryId || null,
      JSON.stringify(extras?.customTags || []),
      extras?.status || 'explore',
      extras?.rating ?? null,
      extras?.notes || '',
      extras?.zhSummary || '',
      prior?.id || null,
    ],
  )
}

export async function githubStarsState(pool) {
  return tx(pool, async (db) => {
    await ensureDefaultCategories(db)
    const rawCfg =
      (await one(
        db,
        `SELECT username, "tokenEnc", "lastSyncedAt", "lastSyncCount", "rateLimitRemaining", "rateLimitResetAt", "updatedAt"
         FROM github_stars_config WHERE singleton=true`,
      )) || {}
    const tokenStatus = rawCfg.tokenEnc ? await inspectSecretStatus(rawCfg.tokenEnc) : 'none'
    const config = {
      username: rawCfg.username || '',
      hasToken: Boolean(rawCfg.tokenEnc),
      tokenStatus,
      lastSyncedAt: rawCfg.lastSyncedAt || null,
      lastSyncCount: Number(rawCfg.lastSyncCount || 0),
      rateLimitRemaining: rawCfg.rateLimitRemaining ?? null,
      rateLimitResetAt: rawCfg.rateLimitResetAt || null,
    }
    const { rows: categories } = await db.query(
      `SELECT c.id, c.name, c.color, c.description, c.ordinal, c."createdAt", c."updatedAt",
              COUNT(r.id)::int AS "repoCount"
       FROM github_star_categories c
       LEFT JOIN github_star_repos r ON r."categoryId" = c.id
       GROUP BY c.id
       ORDER BY c.ordinal ASC, c."createdAt" ASC`,
    )
    const { rows: repos } = await db.query(
      `SELECT id, "githubId", "fullName", owner, name, "htmlUrl", homepage, description, "zhSummary",
              language, "stargazersCount", "forksCount", "openIssuesCount", license, archived, "isPrivate",
              topics, "customTags", "categoryId", status, rating, notes, "starredAt", "pushedAt",
              ("readmeExcerpt" <> '') AS "hasReadme", "createdAt", "updatedAt", "updatedAt"::text AS revision
       FROM github_star_repos
       ORDER BY COALESCE("starredAt", "createdAt") DESC, "stargazersCount" DESC`,
    )
    const langCounts = new Map()
    const tagCounts = new Map()
    let categorized = 0
    let activeCount = 0
    let tryingCount = 0
    for (const r of repos) {
      if (r.categoryId) categorized += 1
      if (r.status === 'active') activeCount += 1
      if (r.status === 'trying') tryingCount += 1
      if (r.language) langCounts.set(r.language, (langCounts.get(r.language) || 0) + 1)
      for (const t of new Set([...(r.customTags || []), ...(r.topics || [])])) {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1)
      }
    }
    const languages = [...langCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([name, count]) => ({ name, count }))
    const topTags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30)
      .map(([name, count]) => ({ name, count }))

    return {
      config,
      categories,
      repos,
      stats: {
        total: repos.length,
        categorized,
        uncategorized: repos.length - categorized,
        activeCount,
        tryingCount,
        languageCount: langCounts.size,
      },
      languages,
      topTags,
    }
  })
}

async function githubConfigPatch(body) {
  check(body && typeof body === 'object' && !Array.isArray(body), '配置参数无效。')
  const username = body.username === undefined ? undefined : String(body.username || '').trim()
  check(!username || USERNAME_RE.test(username), 'GitHub 用户名格式无效。')
  check(body.clearToken === undefined || typeof body.clearToken === 'boolean', '清除凭据选项无效。')
  const token = typeof body.token === 'string' ? body.token.trim() : ''
  check(token.length <= 300, 'GitHub Token 长度超出限制。')
  const tokenEnc = body.clearToken ? null : token ? await encryptSecret(token, PAT_AAD) : undefined
  return { username, tokenEnc }
}

async function writeConfig(db, patch, current) {
  await db.query(
    'UPDATE github_stars_config SET username=$1,"tokenEnc"=$2,"updatedAt"=now() WHERE singleton',
    [patch.username ?? current.username, patch.tokenEnc === undefined ? current.tokenEnc : patch.tokenEnc],
  )
}

export async function saveGithubStarsConfig(pool, body) {
  const patch = await githubConfigPatch(body)
  await tx(pool, async (db) => {
    const current = await one(
      db,
      'SELECT username,"tokenEnc" FROM github_stars_config WHERE singleton FOR UPDATE',
    )
    await writeConfig(db, patch, current)
  })
  return githubStarsState(pool)
}

export async function syncGithubStars(pool, body = {}, { fetchImpl = fetch } = {}) {
  const patch = await githubConfigPatch(body)
  const maxPages = Math.max(1, Math.min(20, Math.trunc(Number(body.maxPages)) || 10))
  const saved = await one(
    pool,
    'SELECT username,"tokenEnc",xmin::text AS revision FROM github_stars_config WHERE singleton',
  )
  const username = patch.username ?? saved.username
  const token = await decodeToken(patch.tokenEnc === undefined ? saved.tokenEnc : patch.tokenEnc)
  check(username || token, '请先填写 GitHub 用户名或配置 Personal Access Token。')
  const collected = new Map()
  let truncated = false
  let rateRemaining = null
  let rateResetAt = null

  for (let page = 1; page <= maxPages; page++) {
    const endpoint =
      !username && token
        ? `https://api.github.com/user/starred?per_page=100&page=${page}`
        : `https://api.github.com/users/${encodeURIComponent(username)}/starred?per_page=100&page=${page}`

    let res
    try {
      res = await fetchImpl(endpoint, {
        headers: githubHeaders(token, 'application/vnd.github.star+json'),
        signal: AbortSignal.timeout(20_000),
      })
    } catch (err) {
      check(false, `连接 GitHub API 失败：${err?.message || '网络超时或不可达'}`, 502)
    }

    const rem = res.headers?.get?.('x-ratelimit-remaining')
    const rst = res.headers?.get?.('x-ratelimit-reset')
    if (rem != null && Number.isFinite(Number(rem))) rateRemaining = Number(rem)
    if (rst != null && Number.isFinite(Number(rst))) rateResetAt = new Date(Number(rst) * 1000).toISOString()

    if (res.status === 401) {
      check(false, 'GitHub Token 无效或已过期，请重新生成 PAT。', 401)
    }
    if (res.status === 429 || (res.status === 403 && rateRemaining === 0)) {
      check(false, 'GitHub API 的请求次数已达上限，请稍后重试。', 429)
    }
    if (res.status === 404) {
      check(false, `未找到 GitHub 用户「${username}」，请检查拼写。`, 404)
    }
    if (!res.ok) {
      check(false, `GitHub API 返回错误（HTTP ${res.status}）。`, 502)
    }

    const batch = await res.json().catch(() => null)
    check(Array.isArray(batch), 'GitHub 同步结果无效，原有数据和配置已保留。', 502)
    for (const entry of batch) {
      const repo = normalizeGithubApiRepo(entry?.repo || entry, entry?.starred_at || null)
      collected.set(repo.githubId, repo)
    }
    const links = res.headers?.get?.('link')
    const more = links ? /rel="next"/i.test(links) : batch.length >= 100
    if (!more) break
    if (page === maxPages) truncated = true
  }

  await tx(pool, async (db) => {
    const current = await one(
      db,
      'SELECT xmin::text AS revision FROM github_stars_config WHERE singleton FOR UPDATE',
    )
    check(current?.revision === saved.revision, '同步期间配置已变更，请重新同步。', 409)
    check(
      await one(db, 'SELECT 1 FROM installed_modules WHERE "moduleId"=$1', ['github-stars']),
      '扩展已卸载，本次同步已取消。',
      409,
    )
    if (body.saveConfig !== false && (patch.username !== undefined || patch.tokenEnc !== undefined)) {
      await writeConfig(db, patch, saved)
    }
    await ensureDefaultCategories(db)
    for (const repo of collected.values()) await upsertGithubRepo(db, repo)
    await db.query(
      `UPDATE github_stars_config
       SET "lastSyncedAt" = now(), "lastSyncCount" = $1,
           "rateLimitRemaining" = COALESCE($2, "rateLimitRemaining"),
           "rateLimitResetAt" = COALESCE($3::timestamptz, "rateLimitResetAt"),
           "updatedAt" = now()
       WHERE singleton = true`,
      [collected.size, rateRemaining, rateResetAt],
    )
  })

  return { syncedCount: collected.size, truncated, state: await githubStarsState(pool) }
}

function repoRating(value) {
  if (value == null || value === '') return null
  check(
    ['string', 'number'].includes(typeof value) &&
      Number.isInteger(Number(value)) &&
      Number(value) >= 1 &&
      Number(value) <= 5,
    '评分需在 1 到 5 之间。',
  )
  return Number(value)
}

export async function addGithubRepoByUrl(pool, body, { fetchImpl = fetch } = {}) {
  check(body && typeof body === 'object' && !Array.isArray(body), '仓库参数无效。')
  const ref = parseGithubRepoRef(body.repoUrl || body.fullName || body.url)
  check(ref, '请输入有效的 GitHub 仓库地址（如 https://github.com/owner/repo 或 owner/repo）。')

  const status = body.status ?? 'explore'
  check(STATUS_VALUES.includes(status), '使用状态无效。')
  const categoryId = body.categoryId || null
  check(!categoryId || z.uuid().safeParse(categoryId).success, '分类编号无效。')
  const customTags = cleanTags(body.customTags, 12)
  const notes = String(body.notes || '')
    .trim()
    .slice(0, 4000)
  const zhSummary = String(body.zhSummary || '')
    .trim()
    .slice(0, 400)
  const rating = repoRating(body.rating)

  let repoData = {
    githubId: null,
    fullName: ref.fullName,
    owner: ref.owner,
    name: ref.name,
    htmlUrl: `https://github.com/${ref.fullName}`,
    homepage: String(body.homepage || '')
      .trim()
      .slice(0, 500),
    description: String(body.description || '')
      .trim()
      .slice(0, 1200),
    language: String(body.language || '')
      .trim()
      .slice(0, 60),
    stargazersCount: Math.max(0, Number(body.stargazersCount) || 0),
    forksCount: Math.max(0, Number(body.forksCount) || 0),
    openIssuesCount: 0,
    license: String(body.license || '')
      .trim()
      .slice(0, 60),
    archived: false,
    isPrivate: false,
    topics: cleanTags(body.topics, 16),
    starredAt: new Date().toISOString(),
    pushedAt: null,
  }

  if (body.fetchMeta !== false) {
    const saved = await tx(pool, (db) => loadDecryptedToken(db), false)
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${ref.owner}/${ref.name}`, {
        headers: githubHeaders(saved.token),
        signal: AbortSignal.timeout(12_000),
      })
      if (res.ok) {
        const remote = await res.json()
        if (remote?.full_name) {
          repoData = normalizeGithubApiRepo(remote, new Date().toISOString())
        }
      }
    } catch {
      // Allow graceful offline fallback with user-provided metadata
    }
  }

  const repo = await tx(pool, async (db) => {
    await ensureDefaultCategories(db)
    if (categoryId)
      check(
        await one(db, 'SELECT 1 FROM github_star_categories WHERE id=$1', [categoryId]),
        '所选分类不存在。',
        404,
      )
    return upsertGithubRepo(db, repoData, { categoryId, customTags, status, rating, notes, zhSummary })
  })
  return { repo }
}

export async function manageGithubCategory(pool, body) {
  check(body && typeof body === 'object' && !Array.isArray(body), '分类参数无效。')
  const { op } = body
  if (op === 'create') {
    const name = String(body.name || '').trim()
    check(name.length >= 1 && name.length <= 50, '分类名称需在 1 至 50 字之间。')
    const color = COLOR_RE.test(String(body.color || '')) ? String(body.color) : '#6653df'
    const description = String(body.description || '')
      .trim()
      .slice(0, 200)
    return tx(pool, async (db) => {
      const dup = await one(
        db,
        'SELECT id FROM github_star_categories WHERE lower(btrim(name)) = lower(btrim($1))',
        [name],
      )
      check(!dup, `分类「${name}」已存在。`, 409)
      const ordRow = await one(
        db,
        'SELECT COALESCE(MAX(ordinal), 0)::int + 1 AS next FROM github_star_categories',
      )
      const category = await one(
        db,
        `INSERT INTO github_star_categories (name, color, description, ordinal)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [name, color, description, ordRow?.next || 1],
      )
      return { category }
    })
  }
  if (op === 'update') {
    check(z.uuid().safeParse(body.id).success, '分类编号无效。')
    return tx(pool, async (db) => {
      const prev = await one(db, 'SELECT * FROM github_star_categories WHERE id = $1', [body.id])
      check(prev, '未找到该分类。', 404)
      const name = body.name !== undefined ? String(body.name).trim() : prev.name
      check(name.length >= 1 && name.length <= 50, '分类名称需在 1 至 50 字之间。')
      const dup = await one(
        db,
        'SELECT id FROM github_star_categories WHERE lower(btrim(name)) = lower(btrim($1)) AND id <> $2',
        [name, body.id],
      )
      check(!dup, `分类「${name}」已存在。`, 409)
      const color =
        body.color !== undefined && COLOR_RE.test(String(body.color)) ? String(body.color) : prev.color
      const description =
        body.description !== undefined
          ? String(body.description || '')
              .trim()
              .slice(0, 200)
          : prev.description
      const category = await one(
        db,
        `UPDATE github_star_categories SET name=$2, color=$3, description=$4, "updatedAt"=now()
         WHERE id=$1 RETURNING *`,
        [body.id, name, color, description],
      )
      return { category }
    })
  }
  if (op === 'delete') {
    check(z.uuid().safeParse(body.id).success, '分类编号无效。')
    return tx(pool, async (db) => {
      const row = await one(db, 'DELETE FROM github_star_categories WHERE id = $1 RETURNING id', [body.id])
      check(row, '未找到该分类。', 404)
      return { deletedId: row.id }
    })
  }
  check(false, '不支持的分类操作。')
}

export async function updateGithubRepo(pool, repoId, body) {
  check(z.uuid().safeParse(repoId).success, '仓库编号无效。')
  check(body && typeof body === 'object' && !Array.isArray(body), '更新参数无效。')
  return tx(pool, async (db) => {
    const prev = await one(
      db,
      'SELECT *, "updatedAt"::text AS revision FROM github_star_repos WHERE id = $1',
      [repoId],
    )
    check(prev, '未找到该仓库记录。', 404)
    check(
      body.revision === undefined || prev.revision === body.revision,
      '仓库信息已变化，请刷新后再保存。',
      409,
    )
    let categoryId = prev.categoryId
    if (body.categoryId !== undefined) {
      if (body.categoryId === null || body.categoryId === '') {
        categoryId = null
      } else {
        check(z.uuid().safeParse(body.categoryId).success, '分类编号无效。')
        const cat = await one(db, 'SELECT id FROM github_star_categories WHERE id = $1', [body.categoryId])
        check(cat, '所选分类不存在。', 404)
        categoryId = cat.id
      }
    }
    const status = body.status !== undefined ? String(body.status) : prev.status
    check(STATUS_VALUES.includes(status), '使用状态无效。')
    const rating = body.rating === undefined ? prev.rating : repoRating(body.rating)
    const customTags = body.customTags !== undefined ? cleanTags(body.customTags, 12) : prev.customTags || []
    const zhSummary =
      body.zhSummary !== undefined
        ? String(body.zhSummary || '')
            .trim()
            .slice(0, 400)
        : prev.zhSummary
    const notes =
      body.notes !== undefined
        ? String(body.notes || '')
            .trim()
            .slice(0, 4000)
        : prev.notes

    const repo = await one(
      db,
      `UPDATE github_star_repos
       SET "categoryId"=$2, status=$3, rating=$4, "customTags"=$5::jsonb, "zhSummary"=$6, notes=$7, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [repoId, categoryId, status, rating, JSON.stringify(customTags), zhSummary, notes],
    )
    return { repo }
  })
}

function selectedRepoIds(raw, max) {
  check(
    Array.isArray(raw) && raw.length && raw.every((id) => z.uuid().safeParse(id).success),
    '请选择有效的仓库。',
  )
  const ids = [...new Set(raw)]
  check(ids.length <= max, `一次最多选择 ${max} 个仓库。`)
  return ids
}

export async function batchUpdateGithubRepos(pool, body) {
  check(body && typeof body === 'object' && !Array.isArray(body), '批量操作参数无效。')
  const ids = selectedRepoIds(body.repoIds, 200)

  return tx(pool, async (db) => {
    if (body.op === 'delete') {
      const { rowCount } = await db.query('DELETE FROM github_star_repos WHERE id = ANY($1::uuid[])', [ids])
      return { affected: rowCount }
    }
    if (body.op === 'categorize') {
      let categoryId = null
      if (body.categoryId) {
        check(z.uuid().safeParse(body.categoryId).success, '分类编号无效。')
        const cat = await one(db, 'SELECT id FROM github_star_categories WHERE id = $1', [body.categoryId])
        check(cat, '所选分类不存在。', 404)
        categoryId = cat.id
      }
      const { rowCount } = await db.query(
        'UPDATE github_star_repos SET "categoryId"=$2, "updatedAt"=now() WHERE id = ANY($1::uuid[])',
        [ids, categoryId],
      )
      return { affected: rowCount }
    }
    if (body.op === 'status') {
      check(STATUS_VALUES.includes(body.status), '状态值无效。')
      const { rowCount } = await db.query(
        'UPDATE github_star_repos SET status=$2, "updatedAt"=now() WHERE id = ANY($1::uuid[])',
        [ids, body.status],
      )
      return { affected: rowCount }
    }
    if (body.op === 'addTags') {
      const add = cleanTags(body.tags, 8)
      check(add.length > 0, '请提供至少一个标签。')
      const { rows } = await db.query(
        'SELECT id, "customTags" FROM github_star_repos WHERE id = ANY($1::uuid[])',
        [ids],
      )
      for (const r of rows) {
        const merged = cleanTags([...(r.customTags || []), ...add], 12)
        await db.query('UPDATE github_star_repos SET "customTags"=$2::jsonb, "updatedAt"=now() WHERE id=$1', [
          r.id,
          JSON.stringify(merged),
        ])
      }
      return { affected: rows.length }
    }
    check(false, '不支持的批量操作。')
  })
}

export async function deleteGithubRepo(pool, repoId, revision) {
  check(z.uuid().safeParse(repoId).success, '仓库编号无效。')
  return tx(pool, async (db) => {
    if (revision !== undefined) {
      const current = await one(
        db,
        'SELECT "updatedAt"::text AS revision FROM github_star_repos WHERE id=$1',
        [repoId],
      )
      check(current?.revision === revision, '仓库信息已变化，请刷新后再删除。', 409)
    }
    const row = await one(db, 'DELETE FROM github_star_repos WHERE id = $1 RETURNING id', [repoId])
    check(row, '未找到该仓库记录。', 404)
    return { deletedId: row.id }
  })
}

export async function fetchGithubReadme(pool, repoId, { fetchImpl = fetch, refresh = false } = {}) {
  check(z.uuid().safeParse(repoId).success, '仓库编号无效。')
  const { repo, token } = await tx(
    pool,
    async (db) => ({
      repo: await one(
        db,
        'SELECT id, "fullName", "readmeExcerpt","pushedAt"::text AS pushed FROM github_star_repos WHERE id = $1',
        [repoId],
      ),
      token: (await loadDecryptedToken(db)).token,
    }),
    false,
  )
  check(repo, '未找到该仓库记录。', 404)
  if (repo.readmeExcerpt && !refresh) {
    return { readme: repo.readmeExcerpt, cached: true }
  }
  let res
  try {
    res = await fetchImpl(`https://api.github.com/repos/${repo.fullName}/readme`, {
      headers: githubHeaders(token, 'application/vnd.github.raw+json'),
      signal: AbortSignal.timeout(15_000),
    })
  } catch (err) {
    check(false, `读取 README 失败：${err?.message || '网络异常'}`, 502)
  }
  if (res.status === 404) {
    return { readme: '该仓库暂无 README 文档。', cached: false }
  }
  check(res.ok, `读取 README 失败（HTTP ${res.status}）。`, 502)
  const text = (await res.text()).slice(0, 16_000)
  await tx(pool, async (db) => {
    const res = await db.query(
      'UPDATE github_star_repos SET "readmeExcerpt"=$2 WHERE id=$1 AND "fullName"=$3 AND "pushedAt"::text IS NOT DISTINCT FROM $4 AND "readmeExcerpt"=$5',
      [repo.id, text, repo.fullName, repo.pushed, repo.readmeExcerpt],
    )
    check(res.rowCount, '仓库已变化，请重新加载 README。', 409)
  })
  return { readme: text, cached: false }
}

export async function aiClassifyGithubRepos(pool, body = {}, { model, resolveSelection } = {}) {
  check(typeof model === 'function', 'AI 分类引擎不可用。', 500)
  const limit = Math.max(1, Math.min(25, Math.trunc(Number(body?.limit)) || 15))
  const explicitIds = body?.repoIds === undefined ? [] : selectedRepoIds(body.repoIds, 25)

  const { categories, targets } = await tx(pool, async (db) => {
    await ensureDefaultCategories(db)
    const { rows: cats } = await db.query(
      'SELECT id, name, description FROM github_star_categories ORDER BY ordinal ASC, "createdAt" ASC',
    )
    const { rows: repos } = explicitIds.length
      ? await db.query(
          `SELECT id, "fullName", description, language, topics, "customTags", xmin::text AS revision
           FROM github_star_repos WHERE id = ANY($1::uuid[])`,
          [explicitIds],
        )
      : await db.query(
          `SELECT id, "fullName", description, language, topics, "customTags", xmin::text AS revision
           FROM github_star_repos WHERE "categoryId" IS NULL
           ORDER BY "stargazersCount" DESC LIMIT $1`,
          [limit],
        )
    check(!explicitIds.length || explicitIds.length === repos.length, '所选仓库发生变化，请重新选择。', 409)
    return { categories: cats, targets: repos }
  })

  if (!targets.length) {
    return { classifiedCount: 0, results: [], message: '当前没有待分类的未归类仓库。' }
  }

  const selection = resolveSelection ? await resolveSelection() : undefined
  const aiResult = await model(
    {
      categories: categories.map((c) => ({ name: c.name, description: c.description })),
      repos: targets.map((r) => ({
        id: r.id,
        fullName: r.fullName,
        description: (r.description || '').slice(0, 300),
        language: r.language || '',
        topics: (r.topics || []).slice(0, 10),
      })),
    },
    selection,
  )

  check(Array.isArray(aiResult?.items), '模型未返回有效的分类结果。', 502)
  const applied = await tx(pool, async (db) => {
    check(
      await one(db, 'SELECT 1 FROM installed_modules WHERE "moduleId"=$1', ['github-stars']),
      '扩展已卸载，本次分类已取消。',
      409,
    )
    const currentCats = (await db.query('SELECT id,name FROM github_star_categories')).rows
    const catByName = new Map(currentCats.map((c) => [c.name.trim().toLowerCase(), c.id]))
    const original = new Map(categories.map((c) => [c.name.trim().toLowerCase(), c.id]))
    const targetMap = new Map(targets.map((r) => [r.id, r]))
    const palette = ['#6653df', '#e11d48', '#2563eb', '#19866e', '#d97706', '#7c3aed', '#0891b2']
    const ids = []

    for (const item of aiResult.items || []) {
      const target = targetMap.get(item?.repoId)
      if (!target) continue
      targetMap.delete(target.id)
      const current = await one(
        db,
        'SELECT xmin::text AS revision FROM github_star_repos WHERE id=$1 FOR UPDATE',
        [target.id],
      )
      if (current?.revision !== target.revision) continue
      const catName = String(item.categoryName || '')
        .trim()
        .slice(0, 50)
      let catId = null
      if (catName) {
        const key = catName.toLowerCase()
        catId = catByName.get(key) || null
        if (original.has(key) && original.get(key) !== catId) continue
        if (!catId && body?.allowNewCategories !== false) {
          const ordRow = await one(
            db,
            'SELECT COALESCE(MAX(ordinal), 0)::int + 1 AS next FROM github_star_categories',
          )
          const color = palette[catByName.size % palette.length]
          const created = await one(
            db,
            `INSERT INTO github_star_categories (name, color, description, ordinal)
             VALUES ($1, $2, '由 AI 自动归类创建', $3)
             ON CONFLICT DO NOTHING RETURNING id`,
            [catName, color, ordRow?.next || 10],
          )
          catId =
            created?.id ||
            (
              await one(
                db,
                'SELECT id FROM github_star_categories WHERE lower(btrim(name))=lower(btrim($1))',
                [catName],
              )
            )?.id ||
            null
          if (catId) catByName.set(key, catId)
        }
      }
      if (!catId) continue
      const mergedTags = cleanTags([...(target.customTags || []), ...cleanTags(item.tags)], 12)
      const zhSummary = String(item.zhSummary || '')
        .trim()
        .slice(0, 400)
      await db.query(
        `UPDATE github_star_repos
         SET "categoryId" = COALESCE($2, "categoryId"),
             "zhSummary" = CASE WHEN $3 <> '' THEN $3 ELSE "zhSummary" END,
             "customTags" = $4::jsonb,
             "updatedAt" = now()
         WHERE id = $1`,
        [target.id, catId, zhSummary, JSON.stringify(mergedTags)],
      )
      ids.push(target.id)
    }
    return ids
  })

  return {
    classifiedCount: applied.length,
    appliedIds: applied,
    skippedCount: targets.length - applied.length,
    state: await githubStarsState(pool),
  }
}

export async function exportGithubStars(pool, format = 'markdown') {
  check(['markdown', 'json'].includes(format), '仅支持导出 markdown 或 json。')
  const state = await githubStarsState(pool)
  const today = new Date().toISOString().slice(0, 10)
  if (format === 'json') {
    return {
      filename: `soul-stack-github-stars-${today}.json`,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(
        {
          format: 'soul-stack-github-stars-v1',
          exportedAt: new Date().toISOString(),
          username: state.config.username,
          categories: state.categories,
          repos: state.repos,
        },
        null,
        2,
      ),
    }
  }

  const lines = [
    `# GitHub Stars 分类清单${state.config.username ? ` (@${state.config.username})` : ''}`,
    '',
    `> 导出自 Soul Stack · 共 ${state.stats.total} 个仓库（已归类 ${state.stats.categorized} 个） · ${today}`,
    '',
  ]
  const groups = [
    ...state.categories.map((c) => ({
      title: c.name,
      desc: c.description,
      repos: state.repos.filter((r) => r.categoryId === c.id),
    })),
    {
      title: '未分类',
      desc: '',
      repos: state.repos.filter((r) => !r.categoryId),
    },
  ].filter((g) => g.repos.length > 0)

  for (const g of groups) {
    lines.push(`## ${g.title} (${g.repos.length})`, '')
    if (g.desc) lines.push(g.desc, '')
    for (const r of g.repos) {
      const meta = [
        r.language || null,
        `★ ${r.stargazersCount.toLocaleString('en-US')}`,
        r.rating ? `${'★'.repeat(r.rating)}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
      const desc = r.zhSummary || r.description || '暂无简介'
      lines.push(`- **[${r.fullName}](${r.htmlUrl})** (${meta}) — ${desc}`)
      if (r.notes) lines.push(`  - 笔记：${r.notes.replace(/\n+/g, ' ')}`)
    }
    lines.push('')
  }
  return {
    filename: `awesome-github-stars-${today}.md`,
    contentType: 'text/markdown; charset=utf-8',
    body: lines.join('\n'),
  }
}
