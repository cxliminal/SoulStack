import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { one } from '../server/db.mjs'
import { parseGithubRepoRef } from '../server/github-stars.mjs'

function mockResponse(body, { status = 200, headers = {} } = {}) {
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]))
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => hdrs.get(k.toLowerCase()) ?? null },
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

async function withServer(t, extraOpts = {}) {
  const { pool, close } = await fixture()
  const server = appFor(pool, { listModels: async () => [], ...extraOpts }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await close()
  })
  const req = async (path, body = null, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    const ct = res.headers.get('content-type') || ''
    const data = ct.includes('application/json') ? await res.json() : await res.text()
    return { status: res.status, data }
  }
  return { pool, base, req }
}

test('parseGithubRepoRef 解析 GitHub URL 与 owner/repo 简写并拦截非法输入', () => {
  assert.deepEqual(parseGithubRepoRef('https://github.com/vercel/next.js/'), {
    owner: 'vercel',
    name: 'next.js',
    fullName: 'vercel/next.js',
  })
  assert.deepEqual(parseGithubRepoRef('langchain-ai/langgraph.git'), {
    owner: 'langchain-ai',
    name: 'langgraph',
    fullName: 'langchain-ai/langgraph',
  })
  assert.equal(parseGithubRepoRef('https://evil.example.com/a/b'), null)
  assert.equal(parseGithubRepoRef('not-a-repo'), null)
})

test('GitHub Star 分类管理全流程：安装门禁、加密 PAT、同步保留本地整理、AI 归类、批量操作、README 与彻底卸载', async (t) => {
  const seenHeaders = []
  const githubFetch = async (url, opts) => {
    seenHeaders.push({ url, auth: opts?.headers?.Authorization || null })
    if (url.includes('/users/octocat/starred')) {
      return mockResponse(
        [
          {
            starred_at: '2026-12-10T08:00:00Z',
            repo: {
              id: 1001,
              full_name: 'langchain-ai/langgraph',
              owner: { login: 'langchain-ai' },
              name: 'langgraph',
              html_url: 'https://github.com/langchain-ai/langgraph',
              description: 'Build resilient language agents as graphs.',
              language: 'Python',
              stargazers_count: 18500,
              forks_count: 2400,
              open_issues_count: 85,
              license: { spdx_id: 'MIT' },
              topics: ['ai', 'agents', 'llm'],
              pushed_at: '2026-12-18T10:00:00Z',
            },
          },
          {
            starred_at: '2026-12-12T09:30:00Z',
            repo: {
              id: 1002,
              full_name: 'shadcn-ui/ui',
              owner: { login: 'shadcn-ui' },
              name: 'ui',
              html_url: 'https://github.com/shadcn-ui/ui',
              description: 'Accessible and customizable components you can copy and paste.',
              language: 'TypeScript',
              stargazers_count: 89000,
              forks_count: 6100,
              open_issues_count: 210,
              license: { spdx_id: 'MIT' },
              topics: ['react', 'tailwindcss', 'ui'],
              pushed_at: '2026-12-19T02:00:00Z',
            },
          },
        ],
        { headers: { 'x-ratelimit-remaining': '4998', 'x-ratelimit-reset': '1800000000' } },
      )
    }
    if (url.includes('/repos/astral-sh/uv')) {
      return mockResponse({
        id: 1003,
        full_name: 'astral-sh/uv',
        owner: { login: 'astral-sh' },
        name: 'uv',
        html_url: 'https://github.com/astral-sh/uv',
        description: 'An extremely fast Python package and project manager, written in Rust.',
        language: 'Rust',
        stargazers_count: 52000,
        forks_count: 1400,
        license: { spdx_id: 'Apache-2.0' },
        topics: ['python', 'rust', 'packaging'],
      })
    }
    if (url.includes('/readme')) {
      return mockResponse('# LangGraph\nBuild stateful multi-actor applications with LLMs.')
    }
    return mockResponse({ message: 'Not Found' }, { status: 404 })
  }

  const githubClassifyModel = async (payload) => ({
    items: payload.repos.map((r) =>
      r.fullName.includes('langgraph')
        ? {
            repoId: r.id,
            categoryName: 'AI 与大模型',
            zhSummary: '基于有向状态图构建可编排、可恢复的多 Agent 大模型应用框架。',
            tags: ['Agent编排', '状态图'],
          }
        : r.fullName.includes('shadcn')
          ? {
              repoId: r.id,
              categoryName: '前端与 UI',
              zhSummary: '基于 Radix 与 Tailwind CSS 的可复制粘贴高质量 React 组件集合。',
              tags: ['组件库', 'Tailwind'],
            }
          : {
              repoId: r.id,
              categoryName: 'Rust 生态工具',
              zhSummary: 'Rust 编写的超高速 Python 包管理与虚拟环境一体化工具。',
              tags: ['包管理', '极致性能'],
            },
    ),
  })

  const { pool, req } = await withServer(t, { githubFetch, githubClassifyModel })

  // 1. Gated before installation
  const blocked = await req('/api/github-stars/state')
  assert.equal(blocked.status, 404)
  assert.equal(blocked.data.code, 'MODULE_NOT_INSTALLED')

  // 2. Install module -> starter categories auto-created
  const inst = await req('/api/modules', { op: 'install', moduleId: 'github-stars' })
  assert.equal(inst.status, 200)
  const st0 = await req('/api/github-stars/state')
  assert.equal(st0.status, 200)
  assert.equal(st0.data.categories.length, 5)
  assert.equal(st0.data.config.hasToken, false)

  // 3. Save PAT -> stored encrypted, never leaked
  const pat = 'github_pat_secret_test_123456789'
  const cfgRes = await req('/api/github-stars/config', { username: 'octocat', token: pat })
  assert.equal(cfgRes.status, 200)
  assert.equal(cfgRes.data.config.hasToken, true)
  assert.equal(JSON.stringify(cfgRes.data).includes(pat), false)
  const rawCfg = await one(pool, 'SELECT "tokenEnc" FROM github_stars_config WHERE singleton=true')
  assert.ok(rawCfg.tokenEnc && !rawCfg.tokenEnc.includes(pat))

  // 4. Sync from GitHub API -> populates repos + rateLimitRemaining
  const syncRes = await req('/api/github-stars/sync', {})
  assert.equal(syncRes.status, 200)
  assert.equal(syncRes.data.syncedCount, 2)
  assert.equal(syncRes.data.state.stats.total, 2)
  assert.equal(syncRes.data.state.config.rateLimitRemaining, 4998)
  assert.equal(seenHeaders[0].auth, 'Bearer ' + pat)

  // 5. Manually add repo by URL
  const added = await req('/api/github-stars/repos', {
    repoUrl: 'https://github.com/astral-sh/uv',
    notes: '替代 pip 和 poetry',
  })
  assert.equal(added.status, 200)
  assert.equal(added.data.repo.fullName, 'astral-sh/uv')
  assert.equal(added.data.repo.language, 'Rust')

  // 6. AI Auto-Classify all uncategorized repos (reuses existing categories + creates new Rust category!)
  const aiRes = await req('/api/github-stars/ai-classify', { limit: 10 })
  assert.equal(aiRes.status, 200)
  assert.equal(aiRes.data.classifiedCount, 3)
  assert.equal(aiRes.data.state.stats.uncategorized, 0)
  assert.ok(aiRes.data.state.categories.some((c) => c.name === 'Rust 生态工具'))

  const lgRepo = aiRes.data.state.repos.find((r) => r.fullName === 'langchain-ai/langgraph')
  assert.ok(lgRepo.zhSummary.includes('Agent'))
  assert.ok(lgRepo.customTags.includes('Agent编排'))

  // 7. Re-syncing MUST preserve local categoryId, zhSummary, notes, rating!
  await req(`/api/github-stars/repos/${lgRepo.id}`, { status: 'active', rating: 5, notes: '核心生产框架' })
  await req('/api/github-stars/sync', {})
  const afterResync = await req('/api/github-stars/state')
  const lgAfter = afterResync.data.repos.find((r) => r.fullName === 'langchain-ai/langgraph')
  assert.equal(lgAfter.status, 'active')
  assert.equal(lgAfter.rating, 5)
  assert.equal(lgAfter.notes, '核心生产框架')
  assert.equal(lgAfter.categoryId, lgRepo.categoryId)

  // 8. Fetch README & verify caching
  const r1 = await req(`/api/github-stars/repos/${lgRepo.id}/readme`)
  assert.equal(r1.status, 200)
  assert.equal(r1.data.cached, false)
  assert.ok(r1.data.readme.includes('# LangGraph'))
  const r2 = await req(`/api/github-stars/repos/${lgRepo.id}/readme`)
  assert.equal(r2.data.cached, true)

  // 9. Batch operations + Export Markdown & JSON (zero PAT leak!)
  const batchTags = await req('/api/github-stars/repos/batch', {
    op: 'addTags',
    repoIds: [lgRepo.id],
    tags: ['年度精选'],
  })
  assert.equal(batchTags.status, 200)
  assert.equal(batchTags.data.affected, 1)

  const md = await req('/api/github-stars/export', { format: 'markdown' })
  assert.equal(md.status, 200)
  assert.ok(md.data.includes('## AI 与大模型'))
  assert.ok(md.data.includes('langchain-ai/langgraph'))
  assert.ok(!md.data.includes(pat))

  const jsonExp = await req('/api/github-stars/export', { format: 'json' })
  assert.equal(jsonExp.status, 200)
  assert.ok(!JSON.stringify(jsonExp.data).includes(pat))

  // 10. Uninstall with purgeData: true wipes repos, categories, and encrypted PAT
  await req('/api/modules', { op: 'uninstall', moduleId: 'github-stars', purgeData: true })
  assert.equal((await req('/api/github-stars/state')).status, 404)
  await req('/api/modules', { op: 'install', moduleId: 'github-stars' })
  const fresh = await req('/api/github-stars/state')
  assert.equal(fresh.data.repos.length, 0)
  assert.equal(fresh.data.config.hasToken, false)
  assert.equal(fresh.data.config.username, '')
})

test('同步按远端编号去重，改名沿用本地整理，失败不替换有效配置，清空用户名可切换到当前凭据', async (t) => {
  let fetched
  let batch = []
  let status = 200
  const githubFetch = async (url, opts) => {
    fetched = { url, auth: opts.headers.Authorization }
    return mockResponse(batch, { status })
  }
  const { req } = await withServer(t, { githubFetch })
  await req('/api/modules', { op: 'install', moduleId: 'github-stars' })
  const path = '/api/github-stars'
  const manual = (
    await req(path + '/repos', { fullName: 'Alpha/One', notes: '自己记录', rating: 4, fetchMeta: false })
  ).data.repo
  batch = Array.from({ length: 100 }, () => ({
    id: 41,
    full_name: 'alpha/one',
    stargazers_count: 450,
    description: 'original',
  }))
  const sync = await req(path + '/sync', { username: 'alpha', token: 'local-fixture', maxPages: 1 })
  assert.equal(sync.status, 200)
  assert.equal(sync.data.syncedCount, 1)
  assert.equal(sync.data.truncated, true)
  assert.equal(sync.data.state.repos.length, 1)
  assert.equal(sync.data.state.repos[0].id, manual.id)
  assert.equal(sync.data.state.repos[0].notes, '自己记录')
  status = 401
  const failed = await req(path + '/sync', { username: 'wrong', token: 'expired' })
  assert.equal(failed.status, 401)
  assert.equal((await req(path + '/state')).data.config.username, 'alpha')
  status = 200
  batch = [{ id: 41, full_name: 'Team/renamed', stargazers_count: 491 }]
  const renamed = await req(path + '/sync', { username: '' })
  assert.match(fetched.url, /\/user\/starred/)
  assert.equal(fetched.auth, 'Bearer local-fixture')
  assert.equal(renamed.status, 200)
  assert.equal(renamed.data.state.repos[0].fullName, 'Team/renamed')
  assert.equal(renamed.data.state.repos[0].rating, 4)
  assert.equal(renamed.data.state.repos[0].id, manual.id)
  await req(path + '/repos', { fullName: 'team/renamed', fetchMeta: false })
  const final = (await req(path + '/state')).data
  assert.equal(final.repos.length, 1)
  assert.equal(final.repos[0].stargazersCount, 491)
  assert.equal(final.config.username, '')
  batch = [{ id: 77, full_name: 'Team/renamed' }]
  assert.equal((await req(path + '/sync', {})).status, 409)
  batch = { invalid: true }
  assert.equal((await req(path + '/sync', {})).status, 502)
})

test('AI 分类严格限于所选仓库，忽略错配或重复的结果，不覆盖等待期间的手工编辑，README 能强制刷新', async (t) => {
  let calls = 0
  let read = 0
  const path = '/api/github-stars'
  const githubClassifyModel = async ({ repos }) => {
    calls++
    await req(path + '/repos/' + repos[0].id, { notes: '人工修改', customTags: ['人工'] })
    const items = repos.map((r) => ({
      repoId: r.id,
      categoryName: '原建议',
      zhSummary: '初稿',
      tags: ['模型'],
    }))
    return {
      items: [...items, { ...items[1], zhSummary: '错误重复' }, { repoId: 'missing', categoryName: '其他' }],
    }
  }
  const { req } = await withServer(t, {
    githubClassifyModel,
    githubFetch: async () => mockResponse('版本' + ++read),
  })
  await req('/api/modules', { op: 'install', moduleId: 'github-stars' })
  const ids = []
  for (const name of ['alpha/one', 'alpha/two', 'alpha/three']) {
    ids.push((await req(path + '/repos', { fullName: name, fetchMeta: false })).data.repo.id)
  }
  for (const repoIds of [[], ['bad'], [ids[0], 'bad']]) {
    assert.equal((await req(path + '/ai-classify', { repoIds })).status, 400)
  }
  assert.equal(calls, 0)
  const result = await req(path + '/ai-classify', { repoIds: ids.slice(0, 2) })
  assert.equal(result.status, 200)
  assert.equal(result.data.classifiedCount, 1)
  assert.equal(result.data.skippedCount, 1)
  const repos = result.data.state.repos
  assert.deepEqual(repos.find((r) => r.notes === '人工修改').customTags, ['人工'])
  assert.equal(repos.find((r) => r.id === ids[2]).categoryId, null)
  assert.equal(repos.filter((r) => r.zhSummary === '初稿').length, 1)
  const url = path + '/repos/' + ids[0] + '/readme'
  assert.equal((await req(url)).data.readme, '版本1')
  assert.equal((await req(url)).data.cached, true)
  assert.equal((await req(url + '?refresh=1')).data.readme, '版本2')
  assert.equal((await req(url)).data.readme, '版本2')
})
