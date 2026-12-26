import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DateTime } from 'luxon'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { one } from '../server/db.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
let browser, server, app
// The synthetic oscillator checks WAV capture and the macOS callback after
// two browser disconnects. A real local model cannot transcribe a pure tone.
const emptyModels = await mkdtemp(join(tmpdir(), 'ss-voice-browser-'))
const originalModels = process.env.SOULSTACK_SPEECH_DIR
process.env.SOULSTACK_SPEECH_DIR = emptyModels

try {
  const now = DateTime.now().setZone('Asia/Shanghai').plus({days:1}).startOf('day').plus({hours:14})
  const fixedNow = () => now

  const inputs = []
  const mockModel = async (input) => {
    inputs.push(input.text)
    if (input.text.includes('借书')) {
      const items = input.text.includes('两件') ? ['借书','买牛奶'] : ['借书']
      return {
        summary: '请核对所列事项。',
        actions: items.map(title=>({kind:'task',op:'create',changes:{title},evidence:input.text,targetId:null,dependsOn:null})),
      }
    }
    if (input.text.includes('买牛奶')) {
      return {
        summary: '好的，为你准备了今晚八点提醒去买牛奶的提案，请在屏幕核对确认。',
        actions: [
          {
            op: 'create',
            kind: 'task',
            targetId: null,
            dependsOn: null,
            evidence: '今晚八点提醒我去买牛奶',
            changes: { title: '买牛奶', planDate: now.toISODate(), remindAt: now.toISODate()+'T20:00' },
          },
        ],
      }
    }
    return {
      summary: '你今天目前还没有待办，随时可以告诉我需要安排的事项。',
      actions: [],
    }
  }

  let macTranscriptions = 0
  app = appFor(pool, {
    clock: fixedNow,
    model: mockModel,
    voiceTranscribe: async ({buffer}) => {
      assert.equal(buffer.subarray(0,4).toString(),'RIFF')
      assert.ok(buffer.length>5000)
      macTranscriptions++
      return {text:'本机识别的语句'}
    },
    permissions: async () => ({ status: 'granted', detail: '测试授权' }),
    voicePermissions: async () => ({ status: 'granted', detail: '已授权离线中文识别', onDeviceAvailable: true }),
    voiceList: async () => [{ id: 'Tingting', shortName: 'Tingting', locale: 'zh_CN', label: 'Tingting · 中文（普通话）' }],
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`

  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--no-first-run',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  })

  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })

  // Inject deterministic Fake SpeechRecognition + SpeechSynthesis for full state-machine testing
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (document.querySelector('.voice-hangup-btn')) window.__mockVoice.soundsDuringCall++
      return start.apply(this, args)
    }
    window.__mockVoice = {
      activeRec: null,
      soundsDuringCall: 0,
      recStarted: 0,
      recAborted: 0,
      spoken: [],
      emit(transcript) {
        const rec = this.activeRec
        if (!rec || !rec.onresult) return
        const evt = {
          results: {
            length: 1,
            0: { isFinal: true, 0: { transcript } },
          },
        }
        rec.onresult(evt)
      },
    }
    class FakeSpeechRecognition {
      start() {
        window.__mockVoice.activeRec = this
        window.__mockVoice.recStarted++
        setTimeout(() => this.onstart?.(), 10)
      }
      abort() {
        window.__mockVoice.recAborted++
        if (window.__mockVoice.activeRec === this) window.__mockVoice.activeRec = null
      }
      stop() {
        const ending=window.__mockVoice.trailing
        window.__mockVoice.trailing=''
        setTimeout(()=>{
          if(ending && window.__mockVoice.activeRec===this) window.__mockVoice.emit(ending)
          this.abort()
          this.onend?.()
        },90)
      }
    }
    window.SpeechRecognition = FakeSpeechRecognition
    window.webkitSpeechRecognition = FakeSpeechRecognition
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        cancel() {},
        speak(u) {
          window.__mockVoice.spoken.push(u.text)
          setTimeout(() => u.onend?.(), 80)
        },
      },
    })
    window.SpeechSynthesisUtterance = class {
      constructor(text) {
        this.text = text
      }
    }
  })

  // 1) Navigate to #voice & configure browser TTS + fast silenceMs for deterministic E2E
  await page.goto(url + '/#voice')
  await page.waitForSelector('.voice-orb')

  await page.getByRole('button', { name: '语音设置' }).click()
  await page.waitForSelector('.voice-settings-form')
  await page.locator('.voice-settings-form select').nth(3).selectOption('browser')
  await page.locator('.voice-settings-form input[type="range"]').first().fill('600')
  await page.locator('.voice-settings-form input[type="checkbox"]').nth(1).check()
  await page.getByRole('button', { name: '保存语音设置' }).click()

  // Opening the microphone must not create a thread before a complete utterance.
  const voiceThreads = async () => (await one(pool, 'SELECT count(*)::int AS n FROM chat_threads')).n
  const beforeCall = await voiceThreads()
  await page.getByRole('button', { name: '开始语音通话' }).click()
  await page.waitForSelector('.voice-orb.state-listening')

  assert.equal(await voiceThreads(), beforeCall)
  await page.evaluate(() => window.__mockVoice.emit('今天有什么待办'))
  await page.locator('.voice-caption.ai').getByText(/今天目前还没有待办/).waitFor()
  assert.equal(await voiceThreads(), beforeCall + 1)

  // 3) Wait past the 300ms echo-cooldown, then speak an actionable command -> proposal card + visual confirmation code!
  await page.waitForSelector('.voice-orb.state-listening')
  await page.waitForTimeout(400)
  await page.evaluate(() => window.__mockVoice.emit('今晚八点提醒我去买牛奶'))
  await page.waitForSelector('.voice-proposal-card')
  await page.waitForSelector('.voice-code-banner')

  assert.equal(await voiceThreads(), beforeCall + 1)
  // Verify DB has NOT written task before approval!
  assert.equal(await one(pool, `SELECT id FROM tasks WHERE title='买牛奶'`), undefined)

  await mkdir('.local', { recursive: true })
  await page.screenshot({ path: '.local/voice-approval-desktop.png', fullPage: false })

  // Approve via button -> verify task persisted in PostgreSQL!
  await page.locator('.voice-proposal-card').getByRole('button', { name: '批准' }).click()
  await page.locator('.voice-mini-prop.executed').waitFor()
  const savedTask = await one(pool, `SELECT title, status FROM tasks WHERE title='买牛奶'`)
  assert.equal(savedTask?.status, 'active')

  await page.waitForSelector('.voice-orb.state-listening')
  await page.waitForTimeout(400)
  await page.evaluate(() => window.__mockVoice.emit('请添加借书'))
  const codeText=await page.locator('.voice-code-banner strong').innerText()
  const code=codeText.match(/\d{2}/)[0]
  const wrong=code==='45'?'46':'45'
  await page.waitForFunction(()=>window.__mockVoice.activeRec!==null)
  await page.evaluate(value=>window.__mockVoice.emit('确认'+value),wrong)
  await page.waitForTimeout(850)
  assert.equal(inputs.length,3,'错误确认码不能作为聊天内容发送')
  assert.equal(await page.locator('.voice-code-banner strong').innerText(),codeText)
  assert.equal(await one(pool,`SELECT id FROM tasks WHERE title='借书'`),undefined)
  await page.waitForFunction(()=>window.__mockVoice.activeRec!==null)
  await page.evaluate(value=>window.__mockVoice.emit('确认'+value),code)
  await page.waitForSelector('.voice-orb.state-listening')
  assert.ok(await one(pool,`SELECT id FROM tasks WHERE title='借书'`))
  assert.equal(inputs.length,3)
  console.log('✓ 错码留在待审批状态且不发模型，正确码只执行当前提案')
  await page.waitForTimeout(400)
  await page.evaluate(() => window.__mockVoice.emit('创建两件待办，图书馆借书和预订鲜奶'))
  await page.getByRole('button',{name:'全部批准'}).click()
  await page.locator('.voice-caption.ai').getByText(/跳过/).waitFor()
  assert.equal((await one(pool,`SELECT count(*)::int AS n FROM tasks WHERE title='借书'`)).n,1)
  console.log('✓ 语音批量审批如实说明跳过项')

  // 4) A corner timer must not interrupt a call. A strict lock must hang up.
  const relaxed = await page.evaluate(async () => {
    const response = await fetch('/api/focus/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify({ mode: 'stopwatch' }),
    })
    return response.json()
  })
  assert.equal(relaxed.focusMode, 'relaxed')
  await page.waitForSelector('.focus-corner')
  await page.waitForSelector('.voice-hangup-btn')
  await page.evaluate(({id, version}) => fetch('/api/focus/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify({ id, version, action: 'abandon' }),
  }).then(r => r.json()), relaxed)
  await page.locator('.focus-corner').waitFor({state:'detached'})
  await page.evaluate(async () => {
    await fetch('/api/focus/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify({ mode: 'pomodoro', focusMinutes: 25, focusMode: 'strict', label: '锁屏测试' }),
    })
  })
  await page.waitForSelector('.focus-overlay')
  await page.getByRole('button', { name: '取消专注' }).click()
  await page.getByRole('button', { name: '确认取消' }).click()
  await page.waitForSelector('.voice-orb.state-idle')

  // A permission prompt may resolve after the call has already ended.
  await page.evaluate(()=>{
    const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    window.releasePermission=Promise.withResolvers()
    navigator.mediaDevices.getUserMedia=async constraints=>{
      const stream=await get(constraints)
      window.lateMic=stream
      await window.releasePermission.promise
      return stream
    }
  })
  await page.getByRole('button',{name:'开始语音通话'}).click()
  await page.waitForFunction(()=>window.lateMic?.active)
  await page.locator('.voice-hangup-btn').click()
  await page.evaluate(()=>window.releasePermission.resolve())
  await page.waitForTimeout(250)
  assert.equal(await page.evaluate(()=>window.lateMic.active),false,'挂断后才获准的音轨必须立即释放')
  await page.getByRole('button',{name:'开始语音通话'}).click()
  await page.waitForSelector('.voice-orb.state-listening')
  await page.waitForFunction(()=>window.__mockVoice.activeRec)
  const beforeMute=inputs.length
  const mute = page.getByRole('button', { name: '静音', exact: true })
  await mute.click({ trial: true })
  // Deliver both events before the silence deadline, even on a busy test host.
  await mute.evaluate((button) => {
    window.__mockVoice.emit('请勿发送这条未完成的口述')
    button.click()
  })
  await page.getByRole('button', { name: '已静音', exact: true }).waitFor()
  await page.waitForTimeout(850)
  assert.equal(inputs.length,beforeMute)
  assert.equal(await page.evaluate(()=>window.__mockVoice.activeRec),null)
  await page.getByRole('button',{name:'已静音',exact:true}).click()
  await page.waitForFunction(()=>window.__mockVoice.activeRec)
  await page.locator('.voice-hangup-btn').click()
  console.log('✓ 挂断后授权立即释放音轨，静音取消未送出的语音并停止识别，解除静音可继续')
  await page.getByRole('button',{name:'开始语音通话'}).click()
  await page.waitForSelector('.voice-orb.state-listening')
  // Exercise the shipped worklet, with a deterministic utterance followed by silence.
  await page.evaluate(()=>{
    const ctx=new AudioContext()
    const source=ctx.createOscillator()
    const output=ctx.createMediaStreamDestination()
    source.connect(output)
    window.regularMic=navigator.mediaDevices.getUserMedia
    window.syntheticAudio=ctx
    navigator.mediaDevices.getUserMedia=async()=>{
      await ctx.resume()
      source.start(ctx.currentTime+0.5)
      source.stop(ctx.currentTime+1.2)
      window.lateMic=output.stream
      return output.stream
    }
  })
  for(let i=0;i<2;i++){
    await page.waitForFunction(()=>window.__mockVoice.activeRec!==null)
    await page.waitForTimeout(50)
    await page.evaluate(()=>{
      const rec=window.__mockVoice.activeRec
      window.__mockVoice.activeRec=null
      rec.onerror?.({error:'network'})
      rec.onend?.()
    })
  }
  await page.locator('.voice-history-panel').getByText('本机识别的语句',{exact:true}).first().waitFor({timeout:10000})
  await page.waitForSelector('.voice-orb.state-listening')
  assert.equal(inputs.at(-1),'本机识别的语句')
  assert.equal(macTranscriptions, 1, '一次断线恢复只应提交一次音频')
  await page.locator('.voice-hangup-btn').click()
  assert.equal(await page.evaluate(()=>window.lateMic.active),false)
  await page.evaluate(()=>window.syntheticAudio.close())
  console.log('✓ 连续断线后重新接入本机音频采集，生成有效 WAV 并恢复对话')
  await page.evaluate(()=>{navigator.mediaDevices.getUserMedia=window.regularMic})
  await page.getByRole('button',{name:'语音设置'}).click()
  const settings=page.locator('.voice-settings-form select')
  await settings.nth(0).selectOption('browser')
  await settings.nth(2).selectOption('ptt')
  await page.getByRole('button',{name:'保存语音设置'}).click()
  await page.getByRole('button',{name:'开始语音通话'}).click()
  await page.waitForSelector('.voice-orb.state-listening')
  const ptt=page.locator('.voice-ptt-btn')
  const beforePTT=inputs.length
  for(const text of ['松开后首句完整内容','松开后第二句完整内容']){
    await ptt.hover()
    await page.mouse.down()
    await page.waitForFunction(()=>window.__mockVoice.activeRec)
    const held = await ptt.evaluate((el) => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.classList.contains('holding'))))
    }))
    assert.equal(held, true, '新增字幕把按钮推离鼠标时，应继续录音直到用户真正松开')
    await page.evaluate(text=>{ window.__mockVoice.trailing=text },text)
    await page.mouse.up()
    await page.locator('.voice-turn-user').filter({hasText:text}).first().waitFor({timeout:4000})
    await page.waitForSelector('.voice-orb.state-listening')
  }
  assert.deepEqual(inputs.slice(beforePTT),['松开后首句完整内容','松开后第二句完整内容'])
  await ptt.hover()
  await page.mouse.down()
  await page.evaluate(()=>{window.__mockVoice.trailing='不应该带到下一条线程'})
  await page.mouse.up()
  await page.getByRole('button',{name:'新通话',exact:true}).click()
  await page.waitForSelector('.voice-orb.state-idle')
  await page.waitForTimeout(350)
  assert.equal(inputs.length,beforePTT+2)
  assert.equal(await page.evaluate(()=>window.lateMic.active),false)
  assert.equal(await page.locator('.voice-turn-user').count(),0)
  assert.equal(await page.evaluate(() => window.__mockVoice.soundsDuringCall), 0, '通话中应暂停网页操作音效')
  console.log('✓ 按住说话可接收松开后的最终结果，连续两轮完整发送，切换线程撤回未完成的口述')
  // 5) Check 375px narrow screen on BOTH #voice and #today (Composer width & zero overflow)
  const mobileCtx = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const mPage = await mobileCtx.newPage()
  mPage.on('pageerror', (e) => errors.push('mobile pageerror: ' + e.message))
  await mPage.goto(url + '/#voice')
  await mPage.waitForSelector('.voice-orb')
  const voiceOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(voiceOverflow, false, '375px 语音页出现横向溢出')
  await mPage.screenshot({ path: '.local/voice-mobile.png', fullPage: false })

  await mPage.goto(url + '/#today')
  await mPage.waitForSelector('.composer-voice-btn')
  const todayOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(todayOverflow, false, '375px 首页 Composer 出现横向溢出')
  await mobileCtx.close()

  assert.deepEqual(errors, [])
  console.log('Chrome 实时语音验收通过：全双工状态机、提案审批红线、一次性视觉确认码、专注锁屏自动挂断与 375px 窄屏均正常。')
} finally {
  if (browser) await browser.close()
  await app?.locals.closeAgents()
  if (server) {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
  await close()
  if (originalModels === undefined) delete process.env.SOULSTACK_SPEECH_DIR
  else process.env.SOULSTACK_SPEECH_DIR = originalModels
  await rm(emptyModels, { recursive: true, force: true })
}
