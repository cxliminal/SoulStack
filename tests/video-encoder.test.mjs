import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, mkdir, readFile, writeFile, access, symlink, realpath } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'

const moduleId = 'video-encoder'
const tools = { ready: true, hardware: ['none'], python: '3.14', ffmpeg: '7.1', ffprobe: '7.1' }
async function create(t, options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ss-encode-api-')))
  const input = join(root, "原片 '$(x)"),
    output = join(root, '成品')
  await mkdir(input)
  const { pool, close } = await fixture()
  const app = appFor(pool, { encoderOptions: { inspect: async () => tools, ...options } })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await app.locals.closeAgents()
    await close()
    await rm(root, { recursive: true, force: true })
  })
  async function api(body, status = 200, route = moduleId) {
    const response = await fetch(
      'http://127.0.0.1:' + server.address().port + '/api/' + route,
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
            body: JSON.stringify(body),
          }
        : {},
    )
    const raw = await response.text()
    assert.equal(response.status, status, raw.slice(0, 250))
    return JSON.parse(raw)
  }
  const change = (op, purgeData = false, status = 200) => api({ op, moduleId, purgeData }, status, 'modules')
  async function wait(id, status) {
    for (let i = 0; i < 240; i++) {
      const detail = await api({ op: 'detail', id })
      if (detail.job.status === status) return detail
      if (!['queued', 'running'].includes(detail.job.status)) assert.fail(JSON.stringify(detail))
      await delay(20)
    }
    assert.fail('未等到 ' + status)
  }
  return { api, change, input, output, wait, root }
}

test('视频编码只对已安装的扩展开放，状态可检查工具且不创建目录', async (t) => {
  const { api, change, output } = await create(t)
  assert.equal((await api(null, 404)).code, 'MODULE_NOT_INSTALLED')
  await change('install')
  const state = await api()
  assert.deepEqual(state.environment, tools)
  assert.deepEqual(state.jobs, [])
  await assert.rejects(access(output))
  await change('uninstall')
  await api(null, 404)
})

test('仅手动重新检测时强制刷新编码环境', async (t) => {
  const calls = []
  const { api, change } = await create(t, {
    inspect: async (refresh = false) => {
      calls.push(refresh)
      return tools
    },
  })
  await change('install')
  await api()
  await api(null, 200, 'video-encoder?refresh=1')
  await api()
  assert.deepEqual(calls, [false, true, false])
})

test('目录一次提交，保留层级、保留原件、跳过链接和历史输出，坏文件不阻断其他任务', async (t) => {
  let active = 0,
    peak = 0
  const { api, input, output, change, wait } = await create(t, {
    run: async ({ input, output, options }) => {
      peak = Math.max(++active, peak)
      await delay(35)
      active--
      if (basename(input) === 'bad.mp4') throw Error('不是视频')
      if (!options.dry_run) await writeFile(output, 'new', { flag: 'wx' })
      return {
        status: options.dry_run ? 'dry_run' : 'ok',
        source: { size: 4 },
        result: options.dry_run ? null : { size: 3 },
        params: options,
        metadata_clean: !options.dry_run,
      }
    },
  })
  await change('install')
  const file = join(input, '01 原片.mov')
  await writeFile(file, 'safe')
  await mkdir(join(input, '子目录'))
  await writeFile(join(input, '子目录', '01 原片.mov'), 'safe')
  await writeFile(join(input, '01 原片.mp4'), 'safe')
  await writeFile(join(input, 'bad.mp4'), 'junk')
  await writeFile(join(input, 'ignore.txt'), 'text')
  await symlink(file, join(input, 'link.mp4'))
  const spec = { op: 'start', input, output, options: { workers: 2, dry_run: true } }
  const preview = await wait((await api(spec)).id, 'partial')
  assert.equal(preview.job.total, 4)
  assert.equal(preview.job.succeeded, 3)
  assert.equal(preview.job.failed, 1)
  assert.equal(peak, 2)
  assert.equal(new Set(preview.results.map((v) => v.output)).size, 4)
  assert.ok(preview.results.some((v) => v.output.includes('/子目录/')))
  await assert.rejects(access(output))
  const rendered = await wait((await api({ ...spec, output: input, options: {} })).id, 'partial')
  assert.equal(await readFile(file, 'utf8'), 'safe')
  const result = rendered.results.find((r) => r.status === 'ok').output
  assert.equal(await readFile(result, 'utf8'), 'new')
  const second = await wait((await api({ op: 'retry', id: rendered.job.id })).id, 'partial')
  assert.equal(second.job.total, 4)
  assert.notEqual(second.job.output, rendered.job.output)
  await api({ op: 'remove', id: rendered.job.id })
  await api({ op: 'detail', id: rendered.job.id }, 404)
  await change('uninstall', true)
  await change('install')
  assert.deepEqual((await api()).jobs, [])
  assert.equal(await readFile(result, 'utf8'), 'new')
})

test('运行中和排队中均可取消，卸载与删除不会丢失在途任务；只接受受支持的本地参数', async (t) => {
  let launched = 0
  const { api, input, change, wait, output } = await create(t, {
    run: async ({ signal }) => {
      launched++
      await once(signal, 'abort')
      signal.throwIfAborted()
    },
  })
  await change('install')
  const file = join(input, '样本.mkv')
  await writeFile(file, 'fixture')
  const spec = { op: 'start', input: file, output }
  for (const invalid of [
    { workers: 0 },
    { fps: 999 },
    { seed: -1 },
    { codec: 'copy' },
    { hwaccel: 'nvenc' },
    { path: 'other' },
    { preset: 'bad' },
  ])
    await api({ ...spec, options: invalid }, 400)
  for (const bad of ['https://example.com/1.mp4', '../local.mp4', '/', join(input, 'missing.mp4')])
    await api({ ...spec, input: bad }, 400)
  await api({ op: 'pick', kind: ';touch test' }, 400)
  const first = await api(spec)
  await wait(first.id, 'running')
  const second = await api(spec)
  await api({ op: 'remove', id: first.id }, 409)
  await change('uninstall', true, 409)
  await api({ op: 'cancel', id: second.id })
  await wait(second.id, 'cancelled')
  await api({ op: 'cancel', id: first.id })
  await wait(first.id, 'cancelled')
  assert.equal(launched, 1)
  await change('uninstall')
  await change('install')
  assert.equal((await api()).jobs.length, 2)
})
