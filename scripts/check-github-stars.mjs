import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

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

const { pool, close } = await fixture()
const errors = []
let browser, server

try {
  const githubFetch = async (url) => {
    if (url.includes('/starred')) {
      return mockResponse(
        [
          {
            starred_at: '2026-12-15T10:00:00Z',
            repo: {
              id: 2001,
              full_name: 'langchain-ai/langgraph',
              owner: { login: 'langchain-ai' },
              name: 'langgraph',
              html_url: 'https://github.com/langchain-ai/langgraph',
              description: 'Build resilient language agents as graphs.',
              language: 'Python',
              stargazers_count: 19200,
              forks_count: 2500,
              license: { spdx_id: 'MIT' },
              topics: ['ai', 'agents', 'llm'],
              pushed_at: '2026-12-18T12:00:00Z',
            },
          },
          {
            starred_at: '2026-12-16T08:00:00Z',
            repo: {
              id: 2002,
              full_name: 'shadcn-ui/ui',
              owner: { login: 'shadcn-ui' },
              name: 'ui',
              html_url: 'https://github.com/shadcn-ui/ui',
              description: 'Beautifully designed components built with Radix UI and Tailwind CSS.',
              language: 'TypeScript',
              stargazers_count: 89400,
              forks_count: 6200,
              license: { spdx_id: 'MIT' },
              topics: ['react', 'tailwindcss', 'design-system'],
              pushed_at: '2026-12-19T01:00:00Z',
            },
          },
          {
            starred_at: '2026-12-17T06:00:00Z',
            repo: {
              id: 2003,
              full_name: 'astral-sh/uv',
              owner: { login: 'astral-sh' },
              name: 'uv',
              html_url: 'https://github.com/astral-sh/uv',
              description: 'An extremely fast Python package and project manager, written in Rust.',
              language: 'Rust',
              stargazers_count: 53400,
              forks_count: 1450,
              license: { spdx_id: 'Apache-2.0' },
              topics: ['python', 'rust', 'cli'],
              pushed_at: '2026-12-19T03:00:00Z',
            },
          },
        ],
        { headers: { 'x-ratelimit-remaining': '57' } },
      )
    }
    if (url.includes('/readme')) {
      return mockResponse('# LangGraph\n\nBuild stateful, multi-actor applications with LLMs.\n\n```bash\npip install -U langgraph\n```')
    }
    return mockResponse({}, { status: 404 })
  }

  const githubClassifyModel = async (payload) => ({
    items: payload.repos.map((r) => ({
      repoId: r.id,
      categoryName: r.fullName.includes('langgraph')
        ? 'AI 与大模型'
        : r.fullName.includes('shadcn')
          ? '前端与 UI'
          : '开发效率工具',
      zhSummary: r.fullName.includes('langgraph')
        ? '基于状态图构建可控、可恢复的多 Agent 工作流引擎。'
        : r.fullName.includes('shadcn')
          ? '开箱即用且源码可完全掌控的 React + Tailwind UI 组件体系。'
          : 'Rust 编写的超高速 Python 包管理与项目环境工具。',
      tags: r.fullName.includes('langgraph')
        ? ['Agent', '工作流']
        : r.fullName.includes('shadcn')
          ? ['组件库', '高颜值']
          : ['效率工具', 'Rust'],
    })),
  })

  server = appFor(pool, {
    githubFetch,
    githubClassifyModel,
    permissions: async () => ({ status: 'granted', detail: '已授权' }),
    listModels: async () => [],
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`

  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run'] })
  const context = await browser.newContext({ viewport: { width: 1380, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })

  await mkdir('tmp', { recursive: true })

  // 1. Visiting #github-stars while uninstalled shows gate page -> install & enter
  await page.goto(`${url}/#github-stars`, { waitUntil: 'networkidle' })
  await page.waitForSelector('.mod-gate-card')
  await page.getByRole('button', { name: /立即安装并进入/ }).click()
  await page.waitForSelector('[data-testid="github-stars-workbench"]')
  await page.getByRole('button',{name:'更多功能'}).click()
  await page.waitForSelector('.extension-links a[href="#github-stars"]')
  await page.getByRole('button',{name:'关闭菜单'}).click()

  // 2. Sync GitHub Stars via Sync Settings page (zero <dialog>)
  await page.getByRole('button', { name: /配置并同步 GitHub Stars/ }).click()
  await page.waitForSelector('.soul-subpage')
  assert.equal(await page.locator('dialog').count(), 0)
  await page.getByPlaceholder(/例如：torvalds/).fill('octocat')
  await page.getByRole('button', { name: /保存并立即同步/ }).click()
  await page.waitForSelector('.ghs-repo-card')
  assert.equal(await page.locator('.ghs-repo-card').count(), 3)

  // 3. Run AI Auto-Classify
  await page.getByRole('button', { name: /AI 自动分类/ }).click()
  await page.waitForSelector('.ghs-zh-summary')
  assert.equal(await page.locator('.ghs-zh-summary').count(), 3)
  await page.screenshot({ path: 'tmp/github-stars.png' })

  // 4. Open Repo Detail page & load README
  await page.locator('[data-repo-fullname="langchain-ai/langgraph"]').getByRole('button', { name: '详情与 README' }).click()
  await page.waitForSelector('.ghs-readme-card')
  assert.equal(await page.locator('dialog').count(), 0)
  await page.getByRole('button', { name: '加载 README' }).click()
  await page.waitForSelector('.ghs-readme-pre')
  assert.ok((await page.locator('.ghs-readme-pre').textContent()).includes('pip install -U langgraph'))
  await page.screenshot({ path: 'tmp/github-stars-detail.png' })
  await page.locator('.soul-subpage .soul-page-back').click()

  // 5. Verify zero horizontal overflow
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(overflow, false, '#github-stars must not overflow horizontally')

  assert.deepEqual(errors, [], 'Unexpected browser errors: ' + errors.join('\n'))
  console.log('ALL GITHUB STARS E2E CHECKS PASSED')
} finally {
  await browser?.close().catch(() => {})
  server?.closeAllConnections?.()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await close()
}
