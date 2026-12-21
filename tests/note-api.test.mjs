import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { appFor } from '../server/app.mjs'
import { local } from '../server/db.mjs'
import { fixture } from './fixture.mjs'

async function setup(t, options = {}) {
  const { pool, close } = await fixture()
  const app = appFor(pool, options)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + '/api/notes'
  t.after(async () => {
    await app.locals.closeAgents?.()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
    await close()
  })
  async function request(path = '', body, status = 200, headers = {}) {
    const json = body && !(body instanceof FormData)
    const r = await fetch(url + path, {
      method: body ? 'POST' : 'GET',
      body: json ? JSON.stringify(body) : body,
      headers: { 'X-Soul-Stack': 'local', ...(json && { 'Content-Type': 'application/json' }), ...headers },
    })
    if (r.status !== status) assert.fail(path + ' status ' + r.status + ' ' + (await r.text()).slice(0, 100))
    return r
  }
  const api = async (...args) => (await request(...args)).json()
  const upload = (path, entries, status) => {
    const form = new FormData()
    form.append('payload', JSON.stringify({ paths: Object.keys(entries) }))
    for (const [name, bytes] of Object.entries(entries))
      form.append('files', new Blob([bytes]), name.split('/').at(-1))
    return api('/' + path, form, status)
  }
  return { request, api, upload }
}

test('笔记接口仅返回目录，按版本更新和条件刷新，支持正文搜索、逐篇导出、历史与转待办', async (t) => {
  const { api, request } = await setup(t)
  const index = await request()
  const tag = index.headers.get('etag')
  assert.ok(tag)
  await request('', null, 304, { 'If-None-Match': tag })
  const { note } = await api('', { op: 'create', path: '周记/今天', markdown: '原稿' })
  const before = await api()
  const { note: saved, delta } = await api('', {
    op: 'update',
    id: note.id,
    version: note.version,
    markdown: '# 随记\n- [ ] 去看展览 #旅行',
  })
  await api('', { op: 'update', id: note.id, version: note.version, markdown: '昨天' }, 409)
  const { pages, revision } = await api('', null, 200, { 'If-None-Match': tag })
  assert.equal(delta.base, before.revision)
  assert.equal(delta.revision, revision)
  await request('', null, 304, { 'If-None-Match': delta.etag })
  assert.equal(pages.length, 1)
  assert.ok(!('markdown' in pages[0]))
  assert.equal((await api('/' + saved.id)).markdown, saved.markdown)
  assert.equal((await api('/search', { query: '展览' })).results[0].line, 2)
  assert.equal((await api('/' + saved.id + '/history')).length, 1)
  assert.equal((await api('/' + saved.id + '/history?version=1')).markdown, '原稿')
  const download = await request('/' + saved.id + '/export')
  assert.equal(await download.text(), saved.markdown)
  assert.match(download.headers.get('content-disposition'), /attachment/)
  const { taskId } = await api('/task', { id: saved.id, version: saved.version, line: 2 })
  assert.ok(taskId)
})
test('导入 ZIP 保留文件层级、原文、附件和双链，隐藏配置与无效文本不导入，重导跳过同名项，默认私密', async (t) => {
  const { api, upload, request } = await setup(t)
  const source = '---\ntags: [复盘]\n---\n[[日历]]\n![[附件/图.png]]\n'
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1])
  const zip = zipSync({
    '项目/复盘.md': strToU8(source),
    '日历.md': strToU8('周五'),
    '.obsidian/a.md': strToU8('禁止'),
    '附件/图.png': png,
    '乱码.md': new Uint8Array([255, 255]),
    'a.js': strToU8('bad'),
  })
  const first = await upload('import', { 'Obsidian.zip': zip })
  assert.deepEqual([first.imported, first.attachments, first.skipped], [2, 1, 3])
  const { pages, assets } = await api()
  assert.ok(pages.every((x) => !x.agentAllowed))
  assert.equal(pages.find((x) => x.path === '项目/复盘').links.length, 2)
  assert.deepEqual(
    assets.map((a) => a.path),
    ['附件/图.png'],
  )
  const second = await upload('import', { 'Obsidian.zip': zip })
  assert.deepEqual([second.imported, second.attachments, second.skipped], [0, 0, 6])
  const exported = await request('/export')
  const result = unzipSync(new Uint8Array(await exported.arrayBuffer()))
  assert.equal(strFromU8(result['项目/复盘.md']), source)
  assert.deepEqual(result['附件/图.png'], png)
  const r = await request('/assets/' + assets[0].id)
  assert.equal(r.headers.get('content-type'), 'image/png')
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), png)
})
test('文件导入不写出目录，不接受穿越路径和损坏的压缩包。粘贴的同名图片不覆盖，伪装图片只能下载', async (t) => {
  const { api, upload, request } = await setup(t)
  await upload(
    'import',
    { 'a.zip': zipSync({ '先加入.md': strToU8('ok'), '../逃逸.md': strToU8('bad') }) },
    400,
  )
  await upload('import', { 'a.zip': 'broken' }, 400)
  assert.equal((await api()).pages.length, 0)
  await upload('import', { '一/二/列表.markdown': '🪴笔记' })
  assert.equal((await api()).pages[0].path, '一/二/列表')
  const a = (await upload('assets', { 'image.png': '<script>bad</script>' })).assets[0]
  const b = (await upload('assets', { 'image.png': 'test' })).assets[0]
  assert.notEqual(a.path, b.path)
  const r = await request('/assets/' + a.id)
  assert.equal(r.headers.get('content-type'), 'application/octet-stream')
  assert.match(r.headers.get('content-disposition'), /^attachment/)
})

test('中文问句篇名可完整迁移，引用中的附件和回收站中的引用都受保护', async (t) => {
  const { api, request, upload } = await setup(t)
  const path = '复盘/问题：为什么改版？'
  const source = '正文\n![[附件/草图.png]]'
  const batch = await upload('import', {
    [path + '.md']: source,
    '附件/草图.png': 'example',
    '空白笔记.md': '',
  })
  assert.equal(batch.imported, 2)
  const catalog = await api()
  const note = catalog.pages.find((n) => n.path === path)
  const attach = catalog.assets[0]
  assert.equal((await api('/' + note.id)).markdown, source)
  const remove = async (status, revision) =>
    api(
      '',
      {
        op: 'removeAsset',
        id: attach.id,
        confirm: attach.path,
        revision: revision ?? (await api()).revision,
      },
      status,
    )
  await remove(409)
  const { note: trashed } = await api('', { op: 'trash', id: note.id, version: note.version })
  await remove(409)
  await api('', { op: 'purge', id: note.id, version: trashed.version, confirm: path })
  await remove(409, catalog.revision)
  assert.equal((await remove(200)).removed, attach.id)
  await request('/assets/' + attach.id, null, 404)
})

test('查未链接提及时按标题和别名回到原文，不把已有链接、批注、代码、属性、相似英文或已删除笔记误作提及', async (t) => {
  const { api } = await setup(t)
  const make = async (path, markdown, agentAllowed = false) =>
    (await api('', { op: 'create', path, markdown, agentAllowed })).note
  const subject = await make('研究/星图', '---\naliases: [Nebula, 北斗]\n---\n星图是一个项目')
  const owner = await make('私人/复盘', '%%星图%%\n正文\n看看北斗的发布安排。')
  const common = await make('计划', '明天做 NEBULA 评审')
  const sibling = await make('本周', '[[星图]]\n其他地方仍有星图这个词')
  await make(
    '编程',
    '---\ntags: [星图]\n---\n`北斗`\n~~~\nNebula\n~~~\n%% 星图 %%\n[[星图]]\n[北斗](./研究/星图.md)\nNebulae\nhttps://example.com/Nebula',
  )
  const gone = await make('不要出现', '星图')
  await api('', { op: 'trash', id: gone.id, version: gone.version })
  const path = '/' + subject.id + '/mentions'
  const { items, nextOffset } = await api(path)
  assert.deepEqual(new Set(items.map((n) => n.id)), new Set([owner.id, common.id, sibling.id]))
  assert.equal(items.find((n) => n.id === owner.id).line, 3)
  assert.equal(items.find((n) => n.id === sibling.id).line, 2)
  assert.equal(items.find((n) => n.id === owner.id).snippet, '看看北斗的发布安排。')
  assert.ok(items.every((n) => !('markdown' in n)))
  assert.equal(nextOffset, null)
  await api(path + '?offset=-1', null, 400)
  await api('/' + gone.id + '/mentions', null, 404)
})

test('未链接的提及可以连续翻页，没有重复或漏掉被其他链接夹在中间的正文', async (t) => {
  const { api, upload } = await setup(t)
  const { note } = await api('', { op: 'create', path: '关键词' })
  const entries = Object.fromEntries(
    Array.from({ length: 50 }, (_, i) => ['文章/' + i + '.md', i % 2 === 0 ? '[[关键词]]' : '提到关键词']),
  )
  await upload('import', entries)
  const url = '/' + note.id + '/mentions'
  const first = await api(url)
  assert.equal(first.items.length, 20)
  assert.ok(first.nextOffset >= 20)
  const second = await api(url + '?offset=' + first.nextOffset)
  assert.equal(second.items.length, 5)
  assert.equal(second.nextOffset, null)
  assert.equal(new Set([...first.items, ...second.items].map((r) => r.id)).size, 25)
})

test('大笔记库先按文件夹、标签及回收站筛选再分页，正文命中可超过 150 条，排序涵盖全部结果', async (t) => {
  const { api, upload } = await setup(t)
  const pages = Object.fromEntries(
    Array.from({ length: 202 }, (_, i) => ['发布/记录 ' + i + '.md', '已有发布计划']),
  )
  pages['历史/最早.md'] = '首行\n年终发布 #内部/计划\n- [ ] 复核'
  pages['过去/存档.md'] = '旧文第一行\n过去交接\n归档的发布批次'
  await upload('import', pages)
  const index = await api()
  const old = index.pages.find((n) => n.path === '历史/最早')
  const trash = index.pages.find((n) => n.path === '过去/存档')
  await api('', { op: 'trash', id: trash.id, version: trash.version })
  for (const filter of [{ kind: 'folder', name: '历史' }, { kind: 'tag', name: '内部' }, { kind: 'tasks' }]) {
    const scoped = await api('/search', { query: '发布', filter })
    assert.deepEqual(
      scoped.results.map((p) => p.id),
      [old.id],
    )
    assert.equal(scoped.results[0].line, 2)
    assert.equal(scoped.total, 1)
    assert.equal(scoped.nextOffset, null)
  }
  const deleted = await api('/search', { query: '发布', filter: { kind: 'trash' } })
  assert.deepEqual(
    deleted.results.map((n) => n.id),
    [trash.id],
  )
  assert.equal(deleted.results[0].line, 3)
  assert.doesNotMatch(deleted.results[0].snippet, /首行/)
  const seen = []
  let offset = 0
  do {
    const page = await api('/search', { query: '发布', filter: { kind: 'private' }, sort: 'title', offset })
    assert.equal(page.total, 203)
    assert.ok(page.results.length <= 100)
    assert.ok(page.results.every((p) => !('markdown' in p) && !('searchText' in p)))
    seen.push(...page.results.map((p) => p.id))
    offset = page.nextOffset
  } while (offset !== null)
  assert.equal(seen.length, 203)
  assert.equal(new Set(seen).size, 203)
  assert.ok(!seen.includes(trash.id))
  const paths = seen.map((id) => index.pages.find((n) => n.id === id).path)
  assert.deepEqual(
    paths,
    [...paths].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true })),
  )
  await api('/search', { query: '发布', offset: -1 }, 400)
  await api('/search', { query: '发布', filter: { kind: 'unknown' } }, 400)
})

test('标签单独命中会跳到具体行，回收站按删除而非置顶顺序排', async (t) => {
  // Two rapid deletes may receive the same client-visible millisecond.
  const now = local()
  const { api } = await setup(t, { clock: () => now })
  const first = (
    await api('', { op: 'create', path: '第一篇', markdown: '引言\n\n讨论 #阅读/技术', pinned: true })
  ).note
  const last = (await api('', { op: 'create', path: '第二篇', markdown: '讨论' })).note
  assert.equal((await api('/search', { query: '#阅读' })).results[0].line, 3)
  for (const n of [first, last]) await api('', { op: 'trash', id: n.id, version: n.version })
  const { pages } = await api()
  assert.equal(pages[0].deletedAt, pages[1].deletedAt)
  assert.deepEqual(
    pages.map((p) => p.id),
    [last.id, first.id],
  )
  const trash = await api('/search', { query: '讨论', filter: { kind: 'trash' } })
  assert.deepEqual(
    trash.results.map((p) => p.id),
    [last.id, first.id],
  )
})
