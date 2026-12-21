import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'
import { extractStructuredJson } from '../server/cli-common.mjs'
import { generate, suggestTags, listModels, CodexError } from '../server/codex.mjs'

const input = {
  text: '今晚八点提醒我去买咖啡',
  now: '2026-12-18 16:30',
  timeZone: 'Asia/Shanghai',
  records: [],
  memories: [],
  tags: [],
}

const sampleAction = {
  kind: 'task',
  op: 'create',
  targetId: null,
  evidence: input.text,
  dependsOn: null,
  changes: [
    { field: 'title', value: '去买咖啡' },
    { field: 'remindAt', value: '2026-12-18T20:00' },
  ],
}

function pngAttachment(path = 'card.png') {
  const u32 = (v) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(v)
    return b
  }
  const chunk = (name, data) => {
    const packet = Buffer.concat([Buffer.from(name), data])
    return Buffer.concat([u32(data.length), packet, u32(crc32(packet))])
  }
  const row = Buffer.from([0, ...Array(16).fill([10, 20, 30]).flat()])
  const image = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(16), u32(16), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.concat(Array(16).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return { path, size: image.length, mode: 'image', image, extension: 'png' }
}

test('extractStructuredJson 支持纯 JSON、Markdown 代码块与包裹文本抽取', () => {
  assert.deepEqual(extractStructuredJson('{"ok":true}'), { ok: true })
  assert.deepEqual(extractStructuredJson('好的，结果如下：\n```json\n{"summary":"ok","actions":[]}\n```'), {
    summary: 'ok',
    actions: [],
  })
  assert.deepEqual(extractStructuredJson('前置说明 {"summary":"done","actions":[]} 结束'), {
    summary: 'done',
    actions: [],
  })
  assert.equal(extractStructuredJson('not json at all'), null)
})

async function fakeDsh(t, { profileYaml = '', runScript, timeout = 5000 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'soulstack-dsh-test-'))
  const bin = join(root, 'dsh')
  const dshHome = join(root, 'dsh-home')
  const log = join(root, 'log.json')
  if (profileYaml) {
    await mkdir(join(dshHome, 'profiles', 'desktop'), { recursive: true })
    await writeFile(join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), profileYaml, 'utf8')
  }
  const original = { ...process.env }
  process.env.DSH_BIN = bin
  process.env.DSH_HOME = dshHome
  process.env.DSH_TIMEOUT_MS = String(timeout)
  process.env.DATABASE_URL = process.env.OPENAI_API_KEY = 'secret-omit'
  t.after(async () => {
    for (const k of ['DSH_BIN', 'DSH_HOME', 'DSH_TIMEOUT_MS', 'DATABASE_URL', 'OPENAI_API_KEY']) {
      if (original[k] === undefined) delete process.env[k]
      else process.env[k] = original[k]
    }
    await rm(root, { recursive: true, force: true })
  })
  await writeFile(
    bin,
    `#!${process.execPath}
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    if (args.includes('--version')) {
      console.log('dsh 0.9.0')
      return
    }
    const patchPath = args[args.indexOf('--patch') + 1]
    const patch = patchPath ? fs.readFileSync(patchPath, 'utf8') : ''
    const stdin = fs.readFileSync(0, 'utf8')
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({
      args, patch, stdin, cwd: process.cwd(), db: process.env.DATABASE_URL, key: process.env.OPENAI_API_KEY
    }))
    ${runScript}
    `,
    { mode: 0o700 },
  )
  return async () => JSON.parse(await readFile(log, 'utf8'))
}

test('DeepSeek Harness CLI: 目录解析、工具隔离补丁、会话续聊与错误分类', async (t) => {
  const reply = { summary: '准备创建提醒', actions: [sampleAction] }
  const profileYaml = [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: openai',
    '    model: gpt-6.2-sol',
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      openai:',
    '        models:',
    '          - id: gpt-6.2-sol',
    '            name: GPT-6.2 Sol',
    '            reasoningEfforts:',
    '              low: low',
    '              high: high',
    '      anthropic:',
    '        models:',
    '          - id: claude-opus-5-5',
    '            name: Claude Opus 5.5',
  ].join('\n')

  const readLog = await fakeDsh(t, {
    profileYaml,
    runScript: `
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-abc-123' }))
      console.log(JSON.stringify({ type: 'final', sessionId: 'session-abc-123', text: ${JSON.stringify(JSON.stringify(reply))} }))
    `,
  })

  const models = await listModels('dsh')
  assert.equal(models[0].id, 'openai/gpt-6.2-sol')
  assert.deepEqual(models[0].efforts, ['low', 'high'])
  assert.ok(models.some((m) => m.id === 'anthropic/claude-opus-5-5'))
  assert.ok(models.some((m) => m.id === 'deepseek-account/deepseek-flash'))

  const out = await generate(
    input,
    { provider: 'dsh', model: 'openai/gpt-6.2-sol', effort: 'high' },
    { sessionId: 'session-prev-1' },
  )
  assert.equal(out.summary, reply.summary)
  assert.equal(out.sessionId, 'session-abc-123')
  assert.equal(out.actions.length, 1)

  const call = await readLog()
  assert.equal(call.db, undefined)
  assert.equal(call.key, undefined)
  assert.ok(call.args.includes('--session-id'))
  assert.ok(call.args.includes('session-prev-1'))
  assert.match(call.patch, /provider: "openai"/)
  assert.match(call.patch, /model: "gpt-6\.2-sol"/)
  assert.match(call.patch, /reasoningEffort: "high"/)
  assert.match(call.patch, /- id: tool-bash\n  disabled: true/)
  assert.match(call.patch, /- id: tool-fs\n  disabled: true/)

  // Quota error classification
  await fakeDsh(t, {
    runScript: `
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'error', error: { code: 'ACCOUNT_QUOTA', message: 'Insufficient Balance' } }, text: '' }))
      process.exit(1)
    `,
  })
  await assert.rejects(
    generate(input, { provider: 'dsh', model: null, effort: null }),
    (err) => err instanceof CodexError && err.code === 'dsh_quota',
  )

  // Missing credential classification
  await fakeDsh(t, {
    runScript: `
      console.error('dsh: MISSING_CREDENTIAL: no API key')
      process.exit(1)
    `,
  })
  await assert.rejects(
    generate(input, { provider: 'dsh', model: null, effort: null }),
    (err) => err instanceof CodexError && err.code === 'dsh_login',
  )
})

async function fakeDoubao(t, { catalogJson, runScript, timeout = 5000 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'soulstack-doubao-test-'))
  const bin = join(root, 'doubao')
  const log = join(root, 'log.json')
  const original = { ...process.env }
  process.env.DOUBAO_BIN = bin
  process.env.DOUBAO_HOME = root
  process.env.DOUBAO_TIMEOUT_MS = String(timeout)
  process.env.DATABASE_URL = process.env.OPENAI_API_KEY = 'secret-omit'
  t.after(async () => {
    for (const k of ['DOUBAO_BIN', 'DOUBAO_HOME', 'DOUBAO_TIMEOUT_MS', 'DATABASE_URL', 'OPENAI_API_KEY']) {
      if (original[k] === undefined) delete process.env[k]
      else process.env[k] = original[k]
    }
    await rm(root, { recursive: true, force: true })
  })
  await writeFile(
    bin,
    `#!${process.execPath}
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    if (args[0] === 'model' && args[1] === 'list') {
      console.error('[cli-chat] {"level":"info","eventName":"cli_task_started"}')
      console.log(${JSON.stringify(catalogJson || '{}')})
      return
    }
    const stdin = fs.readFileSync(0, 'utf8')
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({
      args, stdin, cwd: process.cwd(), db: process.env.DATABASE_URL, key: process.env.OPENAI_API_KEY
    }))
    ${runScript || ''}
    `,
    { mode: 0o700 },
  )
  return async () => JSON.parse(await readFile(log, 'utf8'))
}

test('豆包 CLI: 模型目录解析、JSON 输出、会话续聊、禁止未授权工具与错误分类', async (t) => {
  const catalogJson = JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: {
      type: 'model_list',
      models: [
        { id: 'seed-2-2-preview', name: '豆包 2.2 Turbo', efforts: ['low', 'medium', 'high'], default_effort: 'high' },
        { id: 'person-deepseek-v4-pro-ga-260813', name: 'DeepSeek V4 Pro', efforts: ['low', 'high', 'max'], default_effort: 'high' },
      ],
    },
  })
  const reply = { summary: '准备创建买咖啡提醒', actions: [sampleAction] }
  const readLog = await fakeDoubao(t, {
    catalogJson,
    runScript: `
      console.log(JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: '38461134107964674',
        result: { type: 'text', content: ${JSON.stringify('```json\n' + JSON.stringify(reply) + '\n```')} },
        tool_calls: []
      }))
    `,
  })

  const models = await listModels('doubao')
  assert.deepEqual(models, [
    { id: 'seed-2-2-preview', label: '豆包 2.2 Turbo', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
    { id: 'person-deepseek-v4-pro-ga-260813', label: 'DeepSeek V4 Pro', efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
  ])

  const out = await generate(
    input,
    { provider: 'doubao', model: 'seed-2-2-preview', effort: 'medium' },
    { sessionId: '38461134107964674' },
  )
  assert.equal(out.summary, reply.summary)
  assert.equal(out.sessionId, '38461134107964674')

  const call = await readLog()
  assert.equal(call.db, undefined)
  assert.equal(call.key, undefined)
  assert.ok(call.args.includes('--permission-mode'))
  assert.ok(call.args.includes('ask_always'))
  assert.ok(call.args.includes('--resume'))
  assert.ok(call.args.includes('38461134107964674'))
  assert.ok(call.args.includes('--model'))
  assert.ok(call.args.includes('seed-2-2-preview'))
  assert.ok(call.args.includes('--effort'))
  assert.ok(call.args.includes('medium'))

  // Rejects unexpected tool calls
  await fakeDoubao(t, {
    catalogJson,
    runScript: `
      console.log(JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 's1',
        result: { type: 'text', content: ${JSON.stringify(JSON.stringify(reply))} },
        tool_calls: [{ name: 'bash', arguments: { command: 'whoami' } }]
      }))
    `,
  })
  await assert.rejects(
    generate(input, { provider: 'doubao', model: null, effort: null }),
    (err) => err instanceof CodexError && err.code === 'doubao_invalid',
  )

  // Auth error classification
  await fakeDoubao(t, {
    catalogJson,
    runScript: `
      console.error('auth_unavailable: 请运行 doubao login 后重试')
      process.exit(1)
    `,
  })
  await assert.rejects(
    generate(input, { provider: 'doubao', model: null, effort: null }),
    (err) => err instanceof CodexError && err.code === 'doubao_login',
  )
})

async function fakeCodebuddy(t, { helpText, runScript, timeout = 5000 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'soulstack-codebuddy-test-'))
  const bin = join(root, 'codebuddy')
  const log = join(root, 'log.json')
  const original = { ...process.env }
  process.env.CODEBUDDY_BIN = bin
  process.env.CODEBUDDY_HOME = root
  process.env.CODEBUDDY_TIMEOUT_MS = String(timeout)
  process.env.DATABASE_URL = process.env.OPENAI_API_KEY = 'secret-omit'
  t.after(async () => {
    for (const k of ['CODEBUDDY_BIN', 'CODEBUDDY_HOME', 'CODEBUDDY_TIMEOUT_MS', 'DATABASE_URL', 'OPENAI_API_KEY']) {
      if (original[k] === undefined) delete process.env[k]
      else process.env[k] = original[k]
    }
    await rm(root, { recursive: true, force: true })
  })
  await writeFile(
    bin,
    `#!${process.execPath}
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    if (args.includes('--help')) {
      console.log(${JSON.stringify(helpText || '')})
      return
    }
    const stdin = fs.readFileSync(0, 'utf8')
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({
      args, stdin, cwd: process.cwd(), db: process.env.DATABASE_URL, key: process.env.OPENAI_API_KEY
    }))
    ${runScript || ''}
    `,
    { mode: 0o700 },
  )
  return async () => JSON.parse(await readFile(log, 'utf8'))
}

test('CodeBuddy CLI: 模型目录解析、工具受限、图片只读与多轮续聊', async (t) => {
  const helpText = [
    'Usage: codebuddy [options]',
    '  --model <model>   Model for the current session. Currently supported: (hy4flash-free, deepseek-v4-pro, glm-5.4)',
    '  --effort <level>  Reasoning effort level (minimal, low, medium, high, xhigh, max)',
  ].join('\n')
  const reply = { summary: '已生成咖啡提醒提案', actions: [sampleAction] }
  const readLog = await fakeCodebuddy(t, {
    helpText,
    runScript: `
      console.log(JSON.stringify([
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: ${JSON.stringify(JSON.stringify(reply))} }] },
        { type: 'result', subtype: 'success', is_error: false, session_id: 'cb-sess-99', result: ${JSON.stringify(JSON.stringify(reply))} }
      ]))
    `,
  })

  const models = await listModels('codebuddy')
  assert.deepEqual(models, [
    { id: 'hy4flash-free', label: 'Hunyuan 4 Flash (Free)', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: null },
    { id: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: null },
    { id: 'glm-5.4', label: 'GLM-5.4', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: null },
  ])

  const out = await generate(
    input,
    { provider: 'codebuddy', model: 'glm-5.4', effort: 'low' },
    { sessionId: 'cb-sess-01' },
  )
  assert.equal(out.summary, reply.summary)
  assert.equal(out.sessionId, 'cb-sess-99')

  const call = await readLog()
  assert.equal(call.db, undefined)
  assert.equal(call.key, undefined)
  assert.equal(call.args[call.args.indexOf('--tools') + 1], '')
  assert.equal(call.args[call.args.indexOf('--max-turns') + 1], '1')
  assert.ok(call.args.includes('--resume'))
  assert.ok(call.args.includes('cb-sess-01'))

  // With image attachment -> enables Read only and allows reading staged image-1.png
  const imgReply = { summary: '已读取图片', actions: [] }
  const readImgLog = await fakeCodebuddy(t, {
    helpText,
    runScript: `
      console.log(JSON.stringify([
        { type: 'message', role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'image-1.png' } }] },
        { type: 'result', subtype: 'success', is_error: false, session_id: 'cb-img-1', result: ${JSON.stringify(JSON.stringify(imgReply))} }
      ]))
    `,
  })
  const imgOut = await generate(
    { ...input, attachments: [pngAttachment()] },
    { provider: 'codebuddy', model: 'glm-5.4', effort: null },
  )
  assert.equal(imgOut.summary, '已读取图片')
  const imgCall = await readImgLog()
  assert.equal(imgCall.args[imgCall.args.indexOf('--tools') + 1], 'Read')

  // Rejects reading outside staged images
  await fakeCodebuddy(t, {
    helpText,
    runScript: `
      console.log(JSON.stringify([
        { type: 'message', role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/etc/passwd' } }] },
        { type: 'result', subtype: 'success', is_error: false, session_id: 'cb-bad', result: ${JSON.stringify(JSON.stringify(imgReply))} }
      ]))
    `,
  })
  await assert.rejects(
    generate({ ...input, attachments: [pngAttachment()] }, { provider: 'codebuddy', model: null, effort: null }),
    (err) => err instanceof CodexError && err.code === 'codebuddy_invalid',
  )

  // Tagging also works through codebuddy
  await fakeCodebuddy(t, {
    helpText,
    runScript: `
      console.log(JSON.stringify([
        { type: 'result', subtype: 'success', is_error: false, result: '{"tags":["咖啡","日常"]}' }
      ]))
    `,
  })
  assert.deepEqual(
    await suggestTags({ title: '每天早上喝一杯美式咖啡', tags: [] }, { provider: 'codebuddy', model: null, effort: null }),
    ['咖啡', '日常'],
  )
})
