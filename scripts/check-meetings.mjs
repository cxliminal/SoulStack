import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

function makeMinimalWav(durationMs = 800) {
  const sampleRate = 8000
  const numSamples = Math.floor((sampleRate * durationMs) / 1000)
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

const { pool, close } = await fixture()
const audioDir = await mkdtemp(join(tmpdir(), 'ss-meetings-e2e-audio-'))
const sampleWavPath = join(audioDir, 'q2-sync-recording.wav')
const prevAudioDir = process.env.SOULSTACK_MEETING_AUDIO_DIR
process.env.SOULSTACK_MEETING_AUDIO_DIR = audioDir
await writeFile(sampleWavPath, makeMinimalWav(800))

const errors = []
let browser, page, server, app
try {
  // Seed a real contact so user can manually link a neutral speaker
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'person',
      op: 'create',
      changes: { title: '林远', organization: '产品架构组' },
    }),
  )

  const meetingModel = async ({ segments }) => {
    const s0 = segments[0]?.id
    const s1 = segments[1]?.id
    const s2 = segments[2]?.id
    const s3 = segments[3]?.id
    return {
      overview:
        '本次双语评审会拍板 Soul Stack 会议助手本地版按四段式总结交付；确认两项明确落地动作（编写压测脚本、新建语音底座项目），桌面悬浮想法仅作讨论未拍板。',
      chapters: [{ title: '架构评审', text: '介绍范围并确认交付。', segmentIds: [s0, s1] }],
      information: [{ text: '本次评审覆盖本地版会议助手。', segmentIds: [s0] }],
      discussions: [
        {
          topic: '桌面悬浮小组件构想（仅讨论，未立项）',
          points: ['会上提到后续可探讨桌面悬浮条，当前阶段不进入排期。'],
          segmentIds: s0 ? [s0] : [],
        },
      ],
      decisions: [
        {
          title: '会议助手本地版严格遵循「先审批再落库」原则',
          detail: '所有行动项必须通过 Soul Stack 待审批队列确认后才会写入待办或项目。',
          quote: 'We agree: meeting actions must go through approval proposals before writing.',
          segmentIds: s1 ? [s1] : [],
        },
      ],
      actionItems: [
        {
          kind: 'task',
          title: '补充会议音频 Range 播放压测脚本',
          detail: '验证大音频文件拖拽与下载稳定性',
          ownerSpeaker: '林远',
          planDate: '2026-12-20',
          dueDate: '2026-12-22',
          quote: '我周五前补一份会议音频 Range 播放压测脚本。',
          segmentIds: s2 ? [s2] : [],
        },
        {
          kind: 'project',
          title: '本地离线语音转写底座',
          detail: '评估本地 Whisper / Apple Speech 离线模型方案',
          ownerSpeaker: '说话人 B',
          planDate: null,
          dueDate: null,
          quote: '我们正式开一个项目「本地离线语音转写底座」。',
          segmentIds: s3 ? [s3] : [],
        },
      ],
      openQuestions: [
        {
          question: '离线转写模型默认支持中英混合时的内存上限标准？',
          context: '需在下周立项评审前确认 8GB / 16GB 设备的运行策略。',
          segmentIds: s3 ? [s3] : [],
        },
      ],
      provider: 'mock',
    }
  }

  app = appFor(pool, {
    clientRoot: process.env.SS_TEST_DIST || undefined,
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    meetingModel,
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port

  browser = await launchChrome()
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  // 1. A nearby meeting can be prepared but never starts recording by itself.
  const reserved=await pool.query(`INSERT INTO tasks(title,"planDate","planTime") VALUES(
    '设计周会',(now() at time zone 'Asia/Shanghai')::date,to_char(now() at time zone 'Asia/Shanghai','HH24:MI')
  ) RETURNING id, "planDate"::text AS day, "planTime" AS clock`)
  await page.goto(url + '/#meetings')
  await page.getByRole('heading', { name: '会议助手' }).waitFor()

  const reminder=page.getByLabel('会议录音提示')
  await reminder.getByText('设计周会').waitFor()
  await page.getByRole('button',{name:'录音提示已开启'}).click()
  await reminder.waitFor({state:'detached'})
  await page.getByRole('button',{name:'录音提示已关闭'}).click()
  await reminder.getByRole('button',{name:'准备录音'}).click()
  const setup=page.locator('[data-page-surface]')
  assert.equal(await setup.getByLabel('会议主题').inputValue(),'设计周会')
  assert.equal(await setup.getByLabel('关联待办（可选）').inputValue(),reserved.rows[0].id)
  assert.ok(await setup.getByRole('button',{name:'进入会议并准备录音'}).isDisabled())
  await setup.getByRole('button',{name:'取消',exact:true}).click()
  await reminder.getByLabel('本次不再提示').click()
  await page.reload()
  await page.getByRole('heading',{name:'会议助手'}).waitFor()
  assert.equal(await reminder.count(),0)
  console.log('✓ 定时会议提示、停用与恢复、记住忽略、预填关联待办且不会自动授权')

  // A fresh tab stays open across all three transitions without user input.
  const timed = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'Asia/Shanghai' })
  try {
    const { day, clock } = reserved.rows[0]
    const at = Date.parse(day + 'T' + clock + '+08:00')
    const minute = 60_000
    await timed.clock.install({ time: new Date(at - 6 * minute) })
    // The page shell can render before the first workspace request finishes.
    // Advancing a minute during that request trips its 30-second abort signal.
    const loaded = timed.waitForResponse(url + '/api/state')
    await timed.goto(url + '/#meetings')
    await (await loaded).finished()
    await timed.getByText(/本机连接已中断/).waitFor({ state: 'detached' })
    await timed.getByRole('heading', { name: '会议助手' }).waitFor()
    const notice = timed.getByLabel('会议录音提示')
    await timed.clock.pauseAt(new Date(at - 5 * minute - 500))
    assert.equal(await notice.count(), 0)
    await timed.clock.runFor(510)
    await notice.getByText(/会议即将开始/).waitFor({ timeout: 5000 })
    await timed.clock.fastForward(5 * minute)
    await notice.getByText(/会议已到时间/).waitFor({ timeout: 5000 })
    await timed.clock.fastForward(15 * minute)
    await notice.waitFor({ state: 'detached', timeout: 5000 })
    console.log('✓ 会前五分钟提示、开始时切换状态、十五分钟后自动收起')
  } finally {
    await timed.close()
  }

  // 2. Start a recording meeting -> consent checkbox gates submit
  await page.getByRole('button', { name: '开始会议录音' }).click()
  const dialog = page.locator('[data-page-surface]')
  await dialog.getByLabel('会议主题').fill('Q2 架构与双语产品评审')
  const submitBtn = dialog.getByRole('button', { name: '进入会议并准备录音' })
  assert.equal(await submitBtn.isDisabled(), true, '未勾选知情确认时不可开启录音')
  assert.ok(await dialog.getByLabel('仅在本机处理这场会议').isChecked())
  await dialog.getByLabel('仅在本机处理这场会议').uncheck()
  assert.equal(await dialog.getByLabel(/自动生成纪要和待审提案/).isChecked(), false)
  await dialog.locator('.meeting-advanced summary').click()
  await dialog.getByLabel('保存录音后自动转写并区分说话人').uncheck()
  await dialog.getByLabel(/我已获准录制/).check()
  assert.equal(await submitBtn.isDisabled(), false)
  await submitBtn.click()

  // 3. Inside Meeting Studio: prominent recording bar visible
  await page.getByRole('heading', { name: 'Q2 架构与双语产品评审' }).waitFor()
  await page.locator('.meeting-rec-bar').waitFor()
  assert.ok(await page.locator('[data-speaker-label="说话人 A"]').isVisible())
  assert.ok(await page.locator('[data-speaker-label="说话人 B"]').isVisible())

  // 4. Stop recording cleanly & upload a real WAV audio file
  await page.getByRole('button', { name: '停止并保存录音' }).click()
  await page.locator('.meeting-rec-bar').waitFor({ state: 'detached' })

  await page.locator('input[type="file"]').setInputFiles(sampleWavPath)
  await page.locator('audio.meeting-audio-player').waitFor()
  await page.getByRole('link', { name: '下载原音频' }).waitFor()

  // 5. Paste bilingual transcript with timestamps
  await page.getByRole('button', { name: '粘贴导入逐字稿' }).click()
  const importDlg = page.locator('[data-page-surface]')
  await importDlg.getByLabel('逐字稿内容').fill(
    [
      '[00:05] 说话人 A: 之后也许可以考虑做一个桌面悬浮条，今天先不排期。',
      '[00:18] 说话人 B: We agree: meeting actions must go through approval proposals before writing.',
      '[00:42] 说话人 A: 我周五前补一份会议音频 Range 播放压测脚本（错字测试）。',
      '[01:10] 说话人 B: 我们正式开一个项目「本地离线语音转写底座」。',
    ].join('\n'),
  )
  await importDlg.getByRole('button', { name: '解析并导入' }).click()
  await importDlg.waitFor({ state: 'detached' })
  await page.locator('.segment-row').nth(3).waitFor()
  assert.equal(await page.locator('.segment-row').count(), 4)

  // 6. Manually rename speaker A & bind to contact 林远
  await page.getByRole('button', { name: '编辑说话人 说话人 A' }).click()
  const spkDlg = page.locator('[data-page-surface]')
  await spkDlg.getByLabel('显示名称').fill('林远')
  await spkDlg.getByLabel('手动关联人脉联系人（可选）').selectOption({ label: '林远 · 产品架构组' })
  await spkDlg.getByRole('button', { name: '保存' }).click()
  await page.locator('.meeting-speaker-chip .person-tag', { hasText: '联系人：林远' }).waitFor()

  // 7. Manually correct typo in segment 00:42 -> shows 已校对 badge
  await page.getByRole('button', { name: '校对发言 00:42' }).click()
  await page.getByLabel('编辑发言文本').fill('我周五前补一份会议音频 Range 播放压测脚本。')
  await page.getByRole('button', { name: '保存校对' }).click()
  await page.locator('.segment-edited', { hasText: '已校对' }).waitFor()

  // 8. Generate 4-part AI summary & verify strict separation
  await page.getByRole('button', { name: 'AI 生成总结' }).click()
  await page.locator('[data-summary-section="decisions"] .summary-item').waitFor()
  await page.getByRole('button', { name: '打开会议对话' }).waitFor()
  await page.getByRole('button', { name: /打开同步笔记：会议\// }).waitFor()
  await page.locator('[data-summary-section="information"] .summary-item').getByText('本次评审覆盖本地版会议助手。').waitFor()
  const turns = await pool.query(`SELECT text,summary FROM conversations WHERE selection->>'kind'='meeting-summary'`)
  assert.equal(turns.rowCount, 1)
  assert.match(turns.rows[0].text, /林远：我周五前补一份会议音频/)
  assert.match(turns.rows[0].summary, /主题章节/)
  assert.match(turns.rows[0].summary, /信息同步/)
  assert.equal(await page.locator('[data-summary-section="decisions"] .summary-item').count(), 1)
  assert.equal(await page.locator('[data-summary-section="actionItems"] .summary-item').count(), 2)
  assert.equal(await page.locator('[data-summary-section="discussions"] .summary-item').count(), 1)
  assert.equal(await page.locator('[data-summary-section="openQuestions"] .summary-item').count(), 1)

  // Click 回看发言 on first action item -> highlights segment 00:42
  await page
    .locator('[data-summary-section="actionItems"] .summary-item')
    .first()
    .getByRole('button', { name: '回看发言' })
    .click()
  assert.equal(await page.locator('.segment-row.is-highlighted').count(), 1)

  // Capture desktop screenshot of Meeting Studio
  await mkdir('.local', { recursive: true })
  await page.screenshot({ path: '.local/meetings-desktop.png', fullPage: true })

  // 9. The report automatically queues both proposals in the summary turn.
  assert.equal(await page.locator('[data-meeting-proposal]').count(), 2)
  assert.equal((await pool.query('SELECT count(*) FROM approvals')).rows[0].count, '0')
  const goApproveBtn = page
    .locator('[data-summary-section="actionItems"] .summary-item')
    .first()
    .getByRole('button', { name: '在对话中审查' })
  await goApproveBtn.waitFor()
  await goApproveBtn.click()

  // On chat proposal card: back-reference button is visible and jumps straight back to highlighted segment
  const backRefBtn = page.locator('.meeting-backref-btn').first()
  await backRefBtn.waitFor()
  await page.locator('.proposal').first().getByRole('button', { name: '批准并创建' }).click()
  await page.locator('.proposal.executed').first().waitFor()

  // Jump back from approved proposal to exact meeting utterance
  await backRefBtn.click()
  await page.getByRole('heading', { name: 'Q2 架构与双语产品评审' }).waitFor()
  await page.locator('.segment-row.is-highlighted').waitFor()

  // 10. Mobile viewport check + screenshot
  await page.setViewportSize({ width: 375, height: 812 })
  await page.waitForTimeout(150)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(overflow, false, '移动端 375px 不应出现水平溢出')
  await page.screenshot({ path: '.local/meetings-mobile.png', fullPage: false })

  assert.deepEqual(errors, [], '浏览器不应有控制台或未捕获异常：' + errors.join('; '))
  console.log('✓ Meeting Assistant Chrome E2E verification passed (desktop + mobile)')
} finally {
  if (browser) await browser.close()
  if (server) {
    await app.locals.closeAgents()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  }
  if (prevAudioDir === undefined) delete process.env.SOULSTACK_MEETING_AUDIO_DIR
  else process.env.SOULSTACK_MEETING_AUDIO_DIR = prevAudioDir
  await rm(audioDir, { recursive: true, force: true })
  await close()
}
