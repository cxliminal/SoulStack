import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { one } from '../server/db.mjs'
import {
  sanitizeSpeechText,
  splitSpeechSentences,
  normalizeVoiceTranscript,
  canVoiceConfirmProposals,
  matchVoiceDecision,
  encodeWav16k,
} from '../shared/voice.mjs'
import { parseSayVoices, validateWav, speakText, transcribeWav } from '../server/voice.mjs'

test('口语文本清洗彻底剥离 macOS say 控制指令、Markdown 与空字节，中文口述时间规整', () => {
  const dirty = '-flag [[slnc 600000]] [[inpt PHON]] **今晚 8 点**提醒我 `npm test` https://example.com/a\u0000'
  const clean = sanitizeSpeechText(dirty)
  assert.equal(clean.includes('[['), false)
  assert.equal(clean.includes('slnc'), false)
  assert.equal(clean.includes('\u0000'), false)
  assert.equal(clean.includes('https://'), false)
  assert.ok(clean.includes('今晚 8 点提醒我'))

  const chunks = splitSpeechSentences('第一句测试。第二句测试！第三句测试？')
  assert.ok(chunks.length >= 1)
  assert.equal(normalizeVoiceTranscript('明天晚上 8 点 提醒我买牛奶'), '明天晚上8点提醒我买牛奶')
  assert.equal(normalizeVoiceTranscript('帮我 代办 签证'), '帮我代办签证')
})

test('始终在线的活跃工作台与真实概览：即使完全不提关键词或出现任意同音误字，也能准确提供活跃待办且不污染 records 或泄露隐私人脉', async () => {
  const { contextFor } = await import('../server/context.mjs')
  const { DateTime } = await import('luxon')
  const now = DateTime.fromISO('2026-12-18T15:50', { zone: 'Asia/Shanghai' })
  const rows = [
    { id: 't1', kind: 'task', title: '与斌哥对接，了解详细情况', status: 'active', planDate: '2026-12-18' },
    { id: 't2', kind: 'task', title: '给文忠提抖音百应平台的爬虫需求', status: 'active', planDate: null },
    { id: 't3', kind: 'task', title: '已完成任务', status: 'completed', planDate: '2026-12-18' },
    { id: 'p1', kind: 'project', title: '直播工厂', status: 'active' },
    { id: 'u1', kind: 'person', title: '隐私联系人', phone: '13800000000' },
  ]
  // Arbitrary colloquial/garbled phrasing with zero keywords
  for (const phrase of ['现在哪些代办喔', '现在哪些大班喔', '我下午有空吗', '接下来要忙啥', '我是不是忘了点什么']) {
    const res = contextFor(rows, phrase, null, now, { channel: 'voice' })
    // Query-matched records stay clean (not polluted by unrelated tasks)
    assert.deepEqual(res.records, [], phrase)
    // Always-on workspace snapshot has live active tasks, projects & true counts
    assert.ok(res.workspace, phrase)
    assert.equal(res.workspace.activeTasks.some((r) => r.id === 't1'), true, phrase)
    assert.equal(res.workspace.activeTasks.some((r) => r.id === 't2'), true, phrase)
    assert.equal(res.workspace.activeTasks.some((r) => r.id === 't3'), false, phrase)
    assert.equal(res.workspace.activeProjects.some((r) => r.id === 'p1'), true, phrase)
    assert.equal(res.workspace.overview.activeTasks, 2)
    assert.equal(res.workspace.overview.todayOrOverdueTasks, 1)
    assert.equal(res.workspace.overview.activeProjects, 1)
    // Private person must NEVER leak into records or workspace!
    assert.equal(JSON.stringify(res.workspace).includes('隐私联系人'), false, phrase)
    assert.equal(JSON.stringify(res.workspace).includes('13800000000'), false, phrase)
  }
  // Pure attachment query must omit workspace and keep records empty!
  const filesOnlyRes = contextFor(rows, '看看附件里写了什么', null, now, { hasFiles: true })
  assert.deepEqual(filesOnlyRes.records, [])
  assert.equal(filesOnlyRes.workspace, undefined)
})

test('语音确认码安全护栏：严格限定单条低风险 create/complete，防回声自批准与误触', () => {
  const okTask = { id: '1', kind: 'task', op: 'create', status: 'pending', dependsOn: null, guards: { duplicates: [] } }
  assert.equal(canVoiceConfirmProposals([okTask]).eligible, true)
  // Multiple proposals rejected
  assert.equal(canVoiceConfirmProposals([okTask, { ...okTask, id: '2' }]).eligible, false)
  // Destructive / update / person / duplicate / dependent proposals rejected
  assert.equal(canVoiceConfirmProposals([{ ...okTask, op: 'delete' }]).eligible, false)
  assert.equal(canVoiceConfirmProposals([{ ...okTask, op: 'cancel' }]).eligible, false)
  assert.equal(canVoiceConfirmProposals([{ ...okTask, op: 'update' }]).eligible, false)
  assert.equal(canVoiceConfirmProposals([{ ...okTask, kind: 'person' }]).eligible, false)
  assert.equal(canVoiceConfirmProposals([{ ...okTask, dependsOn: 'p0' }]).eligible, false)
  assert.equal(canVoiceConfirmProposals([{ ...okTask, guards: { duplicates: [{ id: 'x' }] } }]).eligible, false)

  // Visual confirmation code matching (echo cannot self-approve!)
  assert.equal(matchVoiceDecision('确认 48', '48'), 'approve')
  assert.equal(matchVoiceDecision('确认四八', '48'), 'approve')
  assert.equal(matchVoiceDecision('确认 99', '48'), null)
  assert.equal(matchVoiceDecision('请在屏幕上核对后确认', '48'), null)
  assert.equal(matchVoiceDecision('拒绝提案', '48'), 'reject')
})

test('macOS say 音色解析去重与 RIFF/WAVE 头严格校验（含扩展 chunk 与过短/超长拦截）', () => {
  const sample = `
Albert              en_US    # Hello!
Tingting (Chinese (China mainland)) zh_CN    # 你好！我叫婷婷。
Tingting (Chinese (China mainland)) zh_CN    # 你好！我叫婷婷。
Meijia (Chinese (Taiwan)) zh_TW    # 你好，我叫美佳。
Samantha            en_US    # Hello!
`
  const voices = parseSayVoices(sample)
  assert.equal(voices.filter((v) => v.shortName === 'Tingting').length, 1)
  assert.equal(voices.some((v) => v.shortName === 'Albert'), false)
  assert.equal(voices[0].shortName, 'Tingting')

  // Valid 0.5s 16kHz mono WAV
  const pcm = new Int16Array(8000)
  const wav = Buffer.from(encodeWav16k(pcm))
  const vOk = validateWav(wav)
  assert.equal(vOk.valid, true)
  assert.equal(vOk.tooShort, false)

  // Too short (< 0.15s) returns tooShort=true cleanly
  const tinyWav = Buffer.from(encodeWav16k(new Int16Array(800)))
  assert.equal(validateWav(tinyWav).tooShort, true)

  // Bad magic rejected
  assert.throws(() => validateWav(Buffer.from('NOT_A_WAV_FILE_PADDING_1234567890123456789012345')), /RIFF\/WAVE/)

  // Stereo (numChannels=2) rejected
  const stereo = Buffer.from(wav)
  stereo.writeUInt16LE(2, 22)
  assert.throws(() => validateWav(stereo), /单声道/)

  // 44.1kHz sample rate rejected
  const rate44 = Buffer.from(wav)
  rate44.writeUInt32LE(44100, 24)
  assert.throws(() => validateWav(rate44), /16000/)
})

test('speakText 仅通过 0o600 私有文件 (-f) 传入清洗后文本，不在 argv 暴露隐私内容并清理临时目录', async () => {
  let capturedArgs = null
  let capturedFileContent = null
  let capturedMode = null
  let capturedDir = null
  const fakeRunner = (cmd, args, opts, cb) => {
    capturedArgs = args
    const fIdx = args.indexOf('-f')
    const oIdx = args.indexOf('-o')
    const inPath = args[fIdx + 1]
    const outPath = args[oIdx + 1]
    capturedDir = inPath.slice(0, inPath.lastIndexOf('/'))
    Promise.all([readFile(inPath, 'utf8'), stat(inPath), writeFile(outPath, Buffer.from('0000ftypM4A '))])
      .then(([txt, st]) => {
        capturedFileContent = txt
        capturedMode = st.mode & 0o777
        cb(null, '', '')
      })
      .catch(cb)
    return { kill() {} }
  }

  const res = await speakText(
    { text: '-secret [[slnc 99999]] 今晚八点买牛奶', voice: 'Tingting', rate: 200 },
    { runner: fakeRunner, voices: [{ id: 'Tingting', shortName: 'Tingting', locale: 'zh_CN', label: 'Tingting' }] },
  )
  assert.ok(capturedArgs.includes('-f'))
  assert.equal(capturedArgs.some((a) => a.includes('买牛奶')), false)
  assert.equal(capturedFileContent.includes('[['), false)
  assert.ok(capturedFileContent.includes('今晚八点买牛奶'))
  assert.equal(capturedMode, 0o600)
  assert.ok(res.audio.toString('ascii').includes('ftyp'))
  // Temp dir must be cleaned up
  await assert.rejects(stat(capturedDir))
})

test(
  'macOS 真实 say 合成可产出合法 M4A 音频流',
  { skip: process.platform !== 'darwin' },
  async () => {
    const res = await speakText({ text: '测试语音播报', voice: 'Tingting', rate: 200 })
    assert.equal(res.contentType, 'audio/mp4')
    assert.ok(res.audio.length > 500)
    assert.ok(res.audio.subarray(0, 16).toString('ascii').includes('ftyp'))
  },
)

test('HTTP 语音接口闭环：配置保存、multipart WAV 上传白名单、语音播报与 channel=voice 对话落库', async (t) => {
  const { pool, close } = await fixture()
  let receivedChannel = null
  const mockModel = async (input) => {
    receivedChannel = input.channel
    return {
      summary: '好的，我为你准备了今晚八点买牛奶的提醒提案，请在屏幕核对确认。',
      actions: [
        {
          op: 'create',
          kind: 'task',
          targetId: null,
          dependsOn: null,
          evidence: '今晚八点提醒我去买牛奶',
          changes: { title: '买牛奶', remindAt: '2026-12-18T20:00' },
        },
      ],
    }
  }
  const app = appFor(pool, {
    model: mockModel,
    voiceSpeak: async () => ({ audio: Buffer.from('0000ftypM4A '), contentType: 'audio/mp4' }),
    voiceTranscribe: async ({ buffer, language }) => transcribeWav({ buffer, language }),
    voicePermissions: async () => ({ status: 'granted', detail: '测试授权', onDeviceAvailable: true }),
    voiceList: async () => [{ id: 'Tingting', shortName: 'Tingting', locale: 'zh_CN', label: 'Tingting · 中文' }],
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    await app.locals.closeAgents()
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await close()
  })

  // 1) GET & POST /api/voice/config
  const cfgRes = await fetch(`${base}/api/voice/config`)
  assert.equal(cfgRes.status, 200)
  const cfgJson = await cfgRes.json()
  assert.equal(cfgJson.config.sttEngine, 'browser')
  assert.equal(cfgJson.voices.length, 1)

  const saveRes = await fetch(`${base}/api/voice/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify({ version:cfgJson.config.version,ttsRate: 210, voiceApproveLowRisk: true }),
  })
  assert.equal(saveRes.status, 200)
  assert.equal((await saveRes.json()).config.ttsRate, 210)

  const outdated = await fetch(`${base}/api/voice/config`,{
    method:'POST',headers:{ 'Content-Type':'application/json','X-Soul-Stack':'local' },
    body: JSON.stringify({ version:cfgJson.config.version,ttsRate:220,voiceApproveLowRisk:false }),
  })
  assert.equal(outdated.status,409)
  const current = (await (await fetch(`${base}/api/voice/config`)).json()).config
  assert.equal(current.ttsRate,210)
  assert.equal(current.voiceApproveLowRisk,true)

  // 2) POST /api/voice/transcribe multipart upload (too-short valid WAV -> returns empty text cleanly without 403!)
  const form = new FormData()
  form.append('language', 'zh-CN')
  form.append('audio', new Blob([encodeWav16k(new Int16Array(800))], { type: 'audio/wav' }), 'tiny.wav')
  const trRes = await fetch(`${base}/api/voice/transcribe`, {
    method: 'POST',
    headers: { 'X-Soul-Stack': 'local' },
    body: form,
  })
  assert.equal(trRes.status, 200)
  assert.equal((await trRes.json()).text, '')

  // 3) POST /api/voice/speak returns audio/mp4
  const spRes = await fetch(`${base}/api/voice/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify({ text: '你好' }),
  })
  assert.equal(spRes.status, 200)
  assert.equal(spRes.headers.get('content-type'), 'audio/mp4')

  // 4) POST /api/chat with channel='voice' stores channel='voice' and forwards channel to model
  const chatRes = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify({ text: '今晚八点提醒我去买牛奶', channel: 'voice' }),
  })
  assert.equal(chatRes.status, 200)
  const turn = await chatRes.json()
  assert.equal(receivedChannel, 'voice')
  const row = await one(pool, 'SELECT channel FROM conversations WHERE id=$1', [turn.id])
  assert.equal(row.channel, 'voice')

  // 5) Proposal targeting a task surfaced via always-on workspace (even when records is empty!)
  const { mutate } = await import('../server/store.mjs')
  const { chat } = await import('../server/chat.mjs')
  const created = await mutate(pool, {
    kind: 'task',
    op: 'create',
    actor: 'manual',
    changes: { title: '与斌哥对接，了解详细情况' },
  })
  const wsTurn = await chat(pool, { text: '把第一件事标为完成', channel: 'voice' }, async (input) => {
    assert.deepEqual(input.records, [])
    assert.equal(input.workspace.activeTasks.length, 1)
    assert.equal(input.workspace.activeTasks[0].id, created.record.id)
    return {
      summary: '准备将「与斌哥对接，了解详细情况」标为完成，请在屏幕确认。',
      actions: [
        {
          kind: 'task',
          op: 'complete',
          targetId: input.workspace.activeTasks[0].id,
          evidence: '把第一件事标为完成',
          dependsOn: null,
          changes: {},
        },
      ],
    }
  })
  assert.equal(wsTurn.status, 'ready')
  const prop = await one(pool, 'SELECT kind, op, "targetId" FROM proposals WHERE "conversationId"=$1', [wsTurn.id])
  assert.equal(prop.kind, 'task')
  assert.equal(prop.op, 'complete')
  assert.equal(prop.targetId, created.record.id)
})

test('确认码只用于独立的低风险提案，中文读数可核对，批量播报以逐条最终状态为准',async()=>{
  const { describeVoiceDecisions, resemblesVoiceDecision }=await import('../shared/voice.mjs')
  const sample={id:'sample',kind:'task',op:'create',status:'pending',guards:{duplicates:[]}}
  for (const extra of [{kind:'extension'},{kind:'memory'},{kind:'unknown'},{changes:{repeatRule:'weekly'}},
    {guards:{attachmentIds:['test']}},{guards:{conflicts:[{}]}},{op:'complete',before:{seriesId:'test'}}]){
    assert.equal(canVoiceConfirmProposals([{...sample,...extra}]).eligible,false, JSON.stringify(extra))
  }
  assert.equal(matchVoiceDecision('确认四十八','48'),'approve')
  assert.equal(matchVoiceDecision('确认十七','17'),'approve')
  assert.equal(matchVoiceDecision('确认六十','60'),'approve')
  assert.equal(matchVoiceDecision('确认五十六','65'),null)
  for(const attempt of ['确认 5','确认 ５６','确认码五六','５６','确认九十三','确认']) assert.equal(resemblesVoiceDecision(attempt),true)
  assert.equal(resemblesVoiceDecision('确认下周安排'),false)
  const message=describeVoiceDecisions([{status:'waiting'},{status:'pending',skipped:true},{status:'executed'},{status:'failed'}])
  for (const word of ['等待','跳过','执行','失败']) assert.match(message,new RegExp(word))
  assert.ok(!describeVoiceDecisions([{status:'failed'}]).includes('已执行'))
})

test('语音快捷审批在服务端同步核实开关、最新会话、挂起提案数与目标',async t=>{
  const {pool,close}=await fixture()
  t.after(close)
  const {chat,decide}=await import('../server/chat.mjs')
  const create=async(channel,threadId,items)=>{
    const turn=await chat(pool,{channel,threadId,text:items.join('和')},async()=>({
      summary:'需审批',actions:items.map(title=>({kind:'task',op:'create',evidence:title,changes:{title}})),
    }))
    const {rows}=await pool.query('SELECT id FROM proposals WHERE "conversationId"=$1',[turn.id])
    assert.equal(rows.length,items.length)
    return {id:rows[0].id,threadId:turn.threadId}
  }
  const run=p=>decide(pool,{id:p.id,decision:'approve',voice:true})
  const oneItem=await create('voice',null,['打卡'])
  await assert.rejects(run(oneItem),{status:409})
  await pool.query('UPDATE voice_config SET "voiceApproveLowRisk"=true')
  const two=await create('voice',oneItem.threadId,['打扫','洒水'])
  await assert.rejects(run(oneItem),{status:409})
  await assert.rejects(run(two),{status:409})
  await assert.rejects(run(await create('text',null,['书面提案'])),{status:409})
  assert.equal((await one(pool,'SELECT count(*)::int AS n FROM approvals')).n,0)
  const current=await create('voice',null,['当前单项'])
  await pool.query(`INSERT INTO focus_sessions(mode,status,"focusMode") VALUES('stopwatch','paused','strict')`)
  await assert.rejects(run(current),{status:409})
  await pool.query(`UPDATE focus_sessions SET status='abandoned';
    INSERT INTO focus_sessions(mode,status,"focusMode") VALUES('stopwatch','running','relaxed')`)
  assert.equal((await run(current)).status,'executed')
})
