import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// Exercise the released, sandboxed page, not a second copy of its parser.
// All text and timings are synthetic. The parent player uses silent audio.
export async function checkFoliaStage(page, stage, button, screenshot) {
  if (await button('暂停', stage).isVisible()) await button('暂停', stage).click()
  await button('本机标记 B', stage).click()
  await button('歌词样式', stage).click()
  const panel = stage.locator('.mp-stage-panel')
  const modes = panel.locator('.mp-stage-modes')
  assert.equal(await modes.locator('button').count(), 20)
  assert.equal(await stage.locator('.mp-stage-frame').getAttribute('sandbox'), 'allow-scripts')
  const frame = page.frameLocator('.mp-stage-frame')
  // The fixture starts with system reduced motion, so no animation should
  // run until explicitly enabled. The selected default must still be Partita.
  await frame.locator('html[data-mode="partita"]').waitFor()
  await button('云阶', modes).click()
  await frame.locator('html[data-mode="partita"][data-line="1"][data-paused="true"]').waitFor()
  await panel.getByText('云阶排版', { exact: true }).click()
  const overlap = panel.getByRole('group', { name: '文字避让' })
  assert.equal(await button('窄屏开启', overlap).getAttribute('aria-pressed'), 'true')
  await button('始终开启', overlap).click()
  const fitted = frame.locator('[data-overlap-fit-row]').first()
  await fitted.waitFor({ state: 'attached' })
  await button('关闭', overlap).click()
  await fitted.waitFor({ state: 'detached' })
  await button('窄屏开启', overlap).click()
  const { width, height } = page.viewportSize()
  await fitted.waitFor({ state: width <= 600 || height <= 490 ? 'attached' : 'detached' })
  await button('恢复云阶默认排版', panel).click()
  assert.equal(await button('窄屏开启', overlap).getAttribute('aria-pressed'), 'true')
  assert.equal(await frame.locator('html').getAttribute('data-backdrop'), 'latent')
  const original = frame.locator('.native-panel')
  const back = original.getByRole('button', { name: '返回样式' })
  const reset = original.getByRole('button', { name: '恢复默认参数' })
  await button('文字参数', panel).click()
  const size = original.getByRole('slider', { name: '字号', exact: true })
  await size.fill('1.1')
  await original.getByRole('radio', { name: '衬线', exact: true }).click()
  await back.click()
  assert.equal(await panel.getByLabel('歌词字号').inputValue(), '110')
  await button('字幕参数', panel).click()
  await original.getByRole('button', { name: '双行' }).click()
  await original.getByRole('combobox', { name: /副字幕内容/ }).click()
  await frame.getByRole('option', { name: '罗马音 + 翻译' }).click()
  await original.getByRole('combobox', { name: /副字幕内容 罗马音/ }).waitFor()
  await original.getByRole('switch', { name: '下一句歌词添加模糊效果' }).click()
  await back.click()
  await button('文字参数', panel).click()
  await original.getByRole('radio', { name: '衬线', exact: true, checked: true }).waitFor()
  await reset.click()
  await back.click()
  assert.equal(await panel.getByLabel('歌词字号').inputValue(), '100')
  await button('字幕参数', panel).click()
  await original.getByRole('button', { name: '双行', pressed: true }).waitFor()
  const blur = original.getByRole('switch', { name: '下一句歌词添加模糊效果' })
  assert.equal(await blur.getAttribute('aria-checked'), 'false')
  await reset.click()
  await original.getByRole('button', { name: '单行', pressed: true }).waitFor()
  assert.equal(await blur.getAttribute('aria-checked'), 'true')
  await back.click()
  await button('云阶参数', panel).click()
  await original.getByText('语义排列', { exact: true }).waitFor()
  const guide = original.getByRole('switch').first()
  assert.equal(await guide.getAttribute('aria-checked'), 'true')
  await guide.click()
  assert.equal(await guide.getAttribute('aria-checked'), 'false')
  await original.getByRole('button', { name: '返回样式' }).click()
  await panel.getByText('云阶排版', { exact: true }).click()
  assert.equal(await panel.getByLabel('引导线').isChecked(), false)
  await button('恢复云阶默认排版', panel).click()
  await button('流光', modes).click()
  const paused = frame.locator('html[data-mode="classic"][data-paused="true"]')
  await paused.locator('body').waitFor()
  assert.equal(await paused.getAttribute('data-line'), '1')
  await frame.getByText('标', { exact: true }).first().waitFor()
  // The sandbox may still display a fallback line when fetch() is blocked.
  // Verify the actual requests as well as the selected mode and its canvas.
  for (const [label, id, path] of [
    ['调谐', 'tune', /\/folia-stage\/assets\/fusion-pixel-[\w-]+\.fpx$/],
    ['雾笺', 'nebbia', /\/folia-stage\/nebbia-strokes\.json$/],
  ]) {
    const [response] = await Promise.all([
      page.waitForResponse((r) => path.test(r.url())),
      button(label, modes).click(),
    ])
    assert.ok(response.ok(), label + ' 资源读取失败')
    assert.equal(response.headers()['access-control-allow-origin'], '*')
    assert.equal(await response.finished(), null)
    await frame
      .locator('[data-visualizer-style="' + id + '"]:not([inert]) canvas')
      .first()
      .waitFor()
  }
  // Smart beat must be opt-in, including after a switch from a canvas style.
  // Cache-only on this new file never needs a model, a provider or a GPU.
  const smart = panel.locator('.mp-smart-beat')
  assert.equal(await button('关闭', smart).getAttribute('aria-pressed'), 'true')
  const modelRequests = []
  const observe = (request) => {
    if (request.url().includes('/api/music/folia-model/')) modelRequests.push(request.url())
  }
  page.on('request', observe)
  await button('花火', modes).click()
  await button('花火参数', panel).click()
  await original.getByText('随拍开花', { exact: true }).waitFor()
  await button('智能动感', original).click()
  await button('仅缓存', smart).click()
  await smart.getByText(/本曲尚无相关缓存/).waitFor()
  await button('花火参数', panel).click()
  await original.getByText('随拍推镜', { exact: true }).waitFor()
  await button('返回样式', original).click()
  await button('关闭', smart).click()
  page.off('request', observe)
  assert.deepEqual(modelRequests, [])
  await button('米偌', modes).click()
  await frame.locator('[data-visualizer-style="miro"]:not([inert]) canvas').first().waitFor()
  await button('心象', modes).click()
  await frame.locator('html[data-mode="cadenza"] canvas').first().waitFor()
  await button('流光', modes).click()
  await button('歌词', panel).click()

  async function checkText(ext, body, line, label) {
    await panel.locator('input[type=file]').setInputFiles({
      name: '文字样本.' + ext,
      mimeType: 'text/plain',
      buffer: Buffer.from(body),
    })
    await panel.locator('.mp-stage-lyrics p').filter({ hasText: line }).first().waitFor()
    await panel.getByText(label, { exact: true }).waitFor()
  }
  for (const [format, text, line] of [
    ['krc', '[0,2500]<0,800,0>山<800,1700,0>林', '山林'],
    ['qrc', '[0,2500]山(0,800)川(800,1700)', '山川'],
    ['yrc', '[0,2500](0,800,0)山(800,1700,0)海', '山海'],
    [
      'ttml',
      '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:00:00.000" end="00:00:02.500"><span begin="00:00:00.000" end="00:00:00.800">山</span><span begin="00:00:00.800" end="00:00:02.500">风</span></p></div></body></tt>',
      '山风',
    ],
  ])
    await checkText(format, text, line, '逐字歌词')
  // Mix a keyed line and an unkeyed one. The browser XML parser must
  // preserve both and decode the entity without interpreting HTML.
  await checkText(
    'ttml',
    '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal">' +
      '<body><div><p itunes:key="L1" begin="00:00:00.000" end="00:00:02.500">甲 &amp; 乙</p>' +
      '<p begin="00:00:02.500" end="00:00:04.500">下一行</p></div></body></tt>',
    '甲 & 乙',
    '逐行歌词 · 字时估算',
  )
  await panel.locator('.mp-stage-lyrics p').filter({ hasText: '下一行' }).waitFor()
  assert.equal(await panel.locator('.mp-stage-lyrics p').count(), 2)
  await checkText('srt', '1\n00:00:00,500 --> 00:00:02,500\n远山', '远山', '逐行歌词 · 字时估算')
  await checkText('vtt', 'WEBVTT\n\n00:00:00.500 --> 00:00:02.500\n近水', '近水', '逐行歌词 · 字时估算')
  await checkText('txt', '清风\n微光', '清风', '纯文本 · 时间估算')
  await checkText('lrc', '[offset:+100]\n[0:00][0:04]枫叶', '枫叶', '逐行歌词 · 字时估算')
  const repeated = panel.locator('.mp-stage-lyrics p')
  assert.equal(await repeated.count(), 2)
  await repeated.last().locator('button').click()
  await page.waitForFunction(() => Math.abs(document.querySelector('audio').currentTime - 4.1) < 0.01)
  await checkText(
    'elrc',
    '[00:00.00]<00:00.00>明<00:01.00>天<00:02.00>\n[00:00.00]Tomorrow\n[00:04.10]清晨',
    '明天',
    '逐字歌词',
  )
  await panel.getByText('Tomorrow', { exact: true }).waitFor()
  await button('歌词延后 0.1 秒', panel).click()
  // The first vocal ends at 2s. During the rest, no word should stay lit.
  await frame.locator('html[data-line="-1"]').waitFor()
  await button('重置歌词时间', panel).click()
  await frame.locator('html[data-line="1"]').waitFor()
  await button('关闭面板', panel).click()
  await screenshot('folia-classic')
  assert.equal(await page.locator('audio').evaluate((el) => el.paused), true)
  await button('歌词样式', stage).click()
  await button('云阶', modes).click()
  await button('关闭面板', panel).click()
  await frame.locator('html[data-mode="partita"][data-paused="true"]').waitFor()
}

export async function checkFoliaVideo(page, stage, button, screenshot) {
  // A solid 64×36 frame for 60s, with no audio stream. Recreate with
  // ffmpeg -f lavfi -i color=c=0x1d3644:s=64x36:r=2:d=60 -an -c:v libx264 -profile:v baseline -pix_fmt yuv420p -movflags +faststart folia-silent.mp4
  const buffer = await readFile(new URL('../tests/fixtures/folia-silent.mp4', import.meta.url))
  await page.locator('.mp-upload input').setInputFiles([
    { name: '样本画面.mp4', mimeType: 'video/mp4', buffer },
    {
      name: '样本画面.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from('1\n00:00:00,000 --> 00:00:10,000\n街角\n\n2\n00:00:12,000 --> 00:00:18,000\n晚风'),
    },
  ])
  const video = page.locator('video.mp-stage-video')
  await stage.waitFor()
  await page.waitForFunction(() => document.querySelector('video.mp-stage-video')?.currentTime > 0)
  assert.equal(await page.locator('.mp-page audio').count(), 0)
  await video.evaluate((el) => el.pause())
  const frame = page.frameLocator('.mp-stage-frame')
  await frame.locator('html[data-mode="partita"][data-paused="true"] body.video').waitFor()
  await button('歌词列表', stage).click()
  await button('晚风', stage).click()
  await frame.locator('html[data-line="1"]').waitFor()
  await button('动效', stage).click()
  await stage.getByText('原视频画面', { exact: true }).waitFor()
  // Use a real pointer. Firefox's native picture-in-picture toggle can
  // intercept a click through the panel even when the button is hovered.
  const sizing = stage.getByRole('group', { name: '视频画面大小' })
  const fit = () => video.evaluate((el) => getComputedStyle(el).objectFit)
  assert.equal(await fit(), 'cover')
  for (const [label, value] of [
    ['完整', 'contain'],
    ['铺满', 'cover'],
  ]) {
    await button(label, sizing).click()
    assert.equal(await fit(), value)
    assert.equal(await sizing.getByRole('button', { pressed: true }).innerText(), label)
  }
  await stage.getByLabel('歌词图层不透明度').fill('75')
  assert.equal(
    await stage
      .locator('.mp-stage-frame')
      .evaluate((el) => el.parentElement.style.getPropertyValue('--lyrics-opacity')),
    '0.75',
  )
  await button('文字参数', stage.locator('.mp-stage-panel')).click()
  const original = frame.locator('.native-panel')
  const opacity = original.getByRole('slider', { name: '整体透明度' })
  assert.equal(Number(await opacity.inputValue()), 0.75)
  await opacity.fill('0.8')
  await original.getByRole('button', { name: '返回样式' }).click()
  assert.equal(await stage.getByLabel('歌词图层不透明度').inputValue(), '80')
  await button('关闭面板', stage).click()
  await screenshot('folia-video')
  const element = await video.elementHandle()
  await button('播放', stage).click()
  await frame.locator('html[data-paused="false"]').waitFor()
  // Clicking into the picture after using the transport should keep it
  // out of the way, including after its own pointerleave and CSS fade.
  const { width, height } = page.viewportSize()
  await page.mouse.click(Math.round(width * 0.13), Math.round(height * 0.56))
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.mp-stage-bar')).opacity === '0')
  await page.mouse.move(Math.round(width * 0.27), Math.round(height * 0.51), { steps: 3 })
  await stage.locator('.mp-stage-content:not(.is-hidden)').waitFor()
  await button('收起舞台', stage).click()
  await stage.waitFor({ state: 'hidden' })
  await page.waitForFunction((el) => el.currentTime > 12.1 && !el.paused, element)
  await button('歌词舞台', page.locator('.mp-hero')).click()
  await stage.waitFor()
  assert.ok(await video.evaluate((el, original) => el === original && el.currentTime > 12, element))
  await element.dispose()
  await video.evaluate((el) => el.pause())
}

export async function checkFoliaDefaults(page, stage, button) {
  const open = button('歌词舞台', page.locator('.mp-hero'))
  const close = button('收起舞台', stage)
  const frame = page.frameLocator('.mp-stage-frame')
  const key = 'soulstack.music-stage.v1'
  await close.click()
  await stage.waitFor({ state: 'hidden' })
  await page.evaluate((key) => {
    localStorage.setItem(key, JSON.stringify({ mode: 'classic', scale: 0.85, reduced: false }))
  }, key)
  await open.click()
  await frame.locator('html[data-mode="partita"] body.video').waitFor()
  await button('歌词样式', stage).click()
  assert.equal(await stage.getByLabel('歌词字号').inputValue(), '85')
  const lead = stage.getByRole('slider', { name: '动效提前' })
  assert.equal(await lead.inputValue(), '100')
  await lead.press('ArrowRight')
  assert.equal(await lead.inputValue(), '110')
  await button('流光', stage.locator('.mp-stage-modes')).click()
  await frame.locator('html[data-mode="classic"]').waitFor()
  await close.click()
  await stage.waitFor({ state: 'hidden' })
  await open.click()
  await frame.locator('html[data-mode="classic"] body.video').waitFor()
  assert.equal(await stage.locator('.mp-stage-design').innerText(), '流光')
  await button('歌词样式', stage).click()
  assert.equal(await lead.inputValue(), '110')
  await button('重置动效提前量', stage).click()
  assert.equal(await lead.inputValue(), '100')
  await close.click()
}
