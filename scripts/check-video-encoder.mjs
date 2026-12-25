// Browser and engine acceptance against an isolated workspace. All media is synthetic.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, realpath, rm, readFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, webkit } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { mediaTools } from '../server/media/tools.mjs'
import { inspectEncoder, runEncoder } from '../server/encoder-process.mjs'
import { fixture } from '../tests/fixture.mjs'

const exec = promisify(execFile)
const root = await realpath(await mkdtemp(join(tmpdir(), 'ss-encoder-live-')))
const input = join(root, '旅行片段'),
  output = join(root, '成片')
const engine = process.env.UI_ENGINE || 'chrome'
const tools = await mediaTools()
const ff = async (...args) =>
  exec(join(tools.ffmpegDir, 'ffmpeg'), ['-loglevel', 'error', '-nostdin', ...args])
const probe = async (path) =>
  JSON.parse(
    (
      await exec(join(tools.ffmpegDir, 'ffprobe'), [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_streams',
        '-show_format',
        path,
      ])
    ).stdout,
  )
let browser, page, app, server, close
try {
  const info = await inspectEncoder()
  assert.ok(info.ready, info.error)
  await mkdir(input)
  await mkdir(output)
  const odd = join(input, "画面 01 $(x) 'a'.mkv")
  const music = join(input, '旅行日记.mp4')
  await ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=321x181:rate=23:duration=1.4',
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'yuv444p',
    odd,
  )
  await ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=30:duration=6.1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=6.1',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    '-metadata',
    'title=私人样片',
    '-metadata',
    'comment=comment-test',
    music,
  )
  const encode = async (name, options = {}) =>
    runEncoder({
      input: odd,
      output: join(output, name + '.mp4'),
      folder: output,
      options: { preset: 'clean', codec: 'force_h264', hwaccel: 'none', ...options },
      signal: new AbortController().signal,
    })
  const dry = await encode('预演', { dry_run: true })
  assert.equal(dry.status, 'dry_run', dry.error)
  assert.equal(dry.source.width, 321)
  assert.match(dry.command, /libx264/)
  await assert.rejects(access(join(output, '预演.mp4')))
  for (const hwaccel of info.hardware) {
    const res = await encode(hwaccel, { hwaccel })
    assert.equal(res.status, 'ok', res.error)
    assert.equal(res.result.width, 320)
    assert.equal(res.result.height, 180)
    assert.equal(res.result.has_audio, false)
    assert.equal(res.metadata_clean, true)
    assert.notEqual(res.source.md5, res.result.md5)
    console.log('真实引擎验证通过', hwaccel, res.result.codec)
  }
  if (process.env.ENCODER_PROCESS_ONLY !== '1') {
    const data = await fixture()
    close = data.close
    const opened = []
    app = appFor(data.pool, {
      encoderOptions: {
        pick: async (kind) => (kind === 'file' ? music : kind === 'directory' ? input : output),
        reveal: async (path) => opened.push(path),
      },
    })
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port
    await mkdir('.local', { recursive: true })
    browser =
      engine === 'webkit'
        ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
        : await chromium.launch({ channel: 'chrome' })
    page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 1440, height: 940 },
      reducedMotion: 'reduce',
    })
    page.setDefaultTimeout(20000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const button = (scope, name) => scope.getByRole('button', { name, exact: true })
    const shot = (name) =>
      page.screenshot({
        path: '.local/video-encoder-' + name + '-' + engine + '.png',
        animations: 'disabled',
      })
    await page.goto(url + '/#modules')
    const card = page.locator('[data-module-id="video-encoder"]')
    await button(card, '安装模块').click()
    await button(card, '打开工作台').click()
    await page.waitForURL(url + '/#video-encoder')
    const work = page.getByTestId('video-encoder-workbench')
    const inputBox = work.getByLabel('视频或文件夹路径', { exact: true })
    await button(work, '选择视频').click()
    await page.waitForFunction((file) => document.querySelector('#ve-input')?.value === file, music)
    await button(work, '选择输出目录').click()
    await page.waitForFunction((path) => document.querySelector('#ve-output')?.value === path, output)
    await button(work, '预演命令').click()
    const job = work.getByTestId('encoder-job').first()
    await job.getByText('预演完成', { exact: true }).waitFor()
    await button(job, '查看报告').click()
    const report = page.getByRole('region', { name: '处理报告' })
    await report.locator('pre').filter({ hasText: '-c:v libx264' }).waitFor()
    await page.keyboard.press('Escape')
    await report.waitFor({ state: 'hidden' })
    await button(work, '选择文件夹').click()
    await page.waitForFunction((path) => document.querySelector('#ve-input')?.value === path, input)
    await button(work, '轻度去重').click()
    await work.getByRole('combobox', { name: '视频编码' }).selectOption('auto_switch')
    await work.locator('.ve-more summary').click()
    await work.getByLabel('随机种子').fill('37')
    await work.getByLabel('并行任务数').fill('2')
    let starts = 0
    const trackStart = (req) => {
      if (req.method() !== 'POST' || req.url() !== url + '/api/video-encoder') return
      if (req.postDataJSON()?.op === 'start') starts++
    }
    page.on('request', trackStart)
    const [recheck] = await Promise.all([
      page.waitForResponse(url + '/api/video-encoder?refresh=1'),
      work.getByTitle('重新检测本机环境').click(),
    ])
    assert.equal(recheck.request().method(), 'GET')
    assert.equal((await recheck.json()).environment.ready, true)
    await button(work, '环境就绪').waitFor()
    assert.equal(await inputBox.inputValue(), input)
    assert.equal(await work.locator('#ve-output').inputValue(), output)
    assert.equal(await work.getByRole('combobox', { name: '视频编码' }).inputValue(), 'auto_switch')
    assert.equal(await work.getByLabel('随机种子').inputValue(), '37')
    assert.equal(await work.getByLabel('并行任务数').inputValue(), '2')
    page.off('request', trackStart)
    assert.equal(starts, 0)
    await button(work, '开始编码').click()
    await job.getByText('已完成', { exact: true }).waitFor({ timeout: 60000 })
    await page.reload()
    await job.getByText('已完成', { exact: true }).waitFor()
    await shot('queue')
    await button(job, '打开目录').click()
    await button(job, '查看报告').click()
    await report.locator('table').waitFor()
    await shot('report')
    const [download] = await Promise.all([page.waitForEvent('download'), button(report, '导出 JSON').click()])
    const { job: saved, results } = JSON.parse(await readFile(await download.path(), 'utf8'))
    assert.equal(saved.processed, 2)
    assert.equal(saved.succeeded, 2)
    assert.equal(saved.options.seed, 37)
    assert.deepEqual(opened, [saved.output])
    for (const file of results) {
      const original = file.input === odd
      assert.equal(file.status, 'ok', file.error)
      assert.equal(file.metadata_clean, true)
      assert.notEqual(file.source.md5, file.result.md5)
      assert.equal(file.params.preset, 'light_dedup')
      assert.equal(file.result.has_audio, !original)
      const inspected = await probe(file.output)
      const stream = inspected.streams.find((s) => s.codec_type === 'video')
      assert.equal(stream.codec_name, original ? 'h264' : 'hevc')
      assert.equal(stream.pix_fmt, 'yuv420p')
      assert.equal(stream.width, 320)
      assert.equal(stream.height, 180)
      assert.equal(
        inspected.streams.some((s) => s.codec_name === 'aac'),
        !original,
      )
      if (!original) assert.equal(stream.codec_tag_string, 'hvc1')
      assert.doesNotMatch(JSON.stringify(inspected), /私人样片|comment-test/)
    }
    await page.keyboard.press('Escape')
    await report.waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 375, height: 810 })
    await button(job, '复用设置').click()
    assert.equal(await inputBox.inputValue(), input)
    assert.equal(await work.getByLabel('输出目录', { exact: true }).inputValue(), output)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await shot('narrow')
    assert.deepEqual(errors, [])
    console.log(
      engine,
      '扩展中心、预演、重新检测、目录并发、两种编码、音轨、奇数尺寸、刷新、JSON、复用设置和窄屏通过。',
    )
  }
} catch (error) {
  await page?.screenshot({ path: '.local/encoder-failure-' + engine + '.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close?.()
  await rm(root, { recursive: true, force: true })
}
