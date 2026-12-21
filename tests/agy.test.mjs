import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'
import { generate, suggestTags, listModels, CodexError } from '../server/codex.mjs'

const input = {
  text: '今晚八点提醒我去吃麦当劳',
  now: '2026-12-17 16:30',
  timeZone: 'Asia/Shanghai',
  records: [{ id: 'p1', kind: 'project', title: '旧项目', privateNote: 'omit-this' }],
  memories: [{ id: 'm1', title: '偏好短说明', source: 'omit-this' }],
  tags: [],
}
const action = {
  kind: 'task',
  op: 'create',
  targetId: null,
  evidence: input.text,
  dependsOn: null,
  changes: [
    { field: 'title', value: '去吃麦当劳' },
    { field: 'remindAt', value: '2026-12-17T20:00' },
  ],
}

function colorCard(path, rgb) {
  const u32 = (value) => {
    const data = Buffer.alloc(4)
    data.writeUInt32BE(value)
    return data
  }
  const chunk = (name, data) => {
    const packet = Buffer.concat([Buffer.from(name), data])
    return Buffer.concat([u32(data.length), packet, u32(crc32(packet))])
  }
  const row = Buffer.from([0, ...Array(64).fill(rgb).flat()])
  const image = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(64), u32(64), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.concat(Array(64).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return { path, size: image.length, mode: 'image', image, extension: 'png' }
}

async function fakeAgy(t, { reply, run, catalog, timeout = 5000 }) {
  const root = await mkdtemp(join(tmpdir(), 'soulstack-agy-test-'))
  const bin = join(root, 'agy')
  const log = join(root, 'log.json')
  const original = { ...process.env }
  process.env.AGY_BIN = bin
  process.env.AGY_HOME = root
  process.env.AGY_TIMEOUT_MS = String(timeout)
  process.env.DATABASE_URL = process.env.OPENAI_API_KEY = 'omit-this'
  t.after(async () => {
    for (const key of ['AGY_BIN', 'AGY_HOME', 'AGY_TIMEOUT_MS', 'DATABASE_URL', 'OPENAI_API_KEY']) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
    await rm(root, { recursive: true, force: true })
  })
  const output = [
    JSON.stringify({ event: 'init', conversation_id: 'c1', init: { cwd: root } }),
    JSON.stringify({ event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' } }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: JSON.stringify(reply) },
    }),
    JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'finish' } }),
    JSON.stringify({
      event: 'result',
      result: { status: 'SUCCESS', response: JSON.stringify(reply), structured_output: reply },
    }),
  ].join('\n')

  await writeFile(
    bin,
    `#!${process.execPath}
    const fs = require('node:fs')
    const path = require('node:path')
    const args = process.argv.slice(2)
    if (args[0] === 'models') {
      ${catalog || 'process.exit(1)'}
      return
    }
    const schema = JSON.parse(fs.readFileSync(args[args.indexOf('--json-schema') + 1], 'utf8'))
    const settings = JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8'))
    const stdin = fs.readFileSync(0, 'utf8')
    const files = fs.readdirSync(process.cwd()).map((name) => {
      const full = path.join(process.cwd(), name)
      return { name, file: full, mode: fs.statSync(full).mode & 0o777, contents: fs.readFileSync(full, 'base64') }
    })
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({
      args, schema, settings, stdin, files, cwd: process.cwd(), db: process.env.DATABASE_URL, key: process.env.OPENAI_API_KEY
    }))
    ${run || 'console.log(' + JSON.stringify(output) + ')'}
  `,
    { mode: 0o700 },
  )
  return async () => JSON.parse(await readFile(log, 'utf8'))
}

const sampleModelsOutput = [
  '\r⠋ Fetching available models...\r⠙ Fetching available models...\r',
  'gemini-4-neon-high            Gemini 4 Neon (High)',
  'gemini-4-neon-xhigh           Gemini 4 Neon (XHigh)',
  'gemini-4-neon-medium          Gemini 4 Neon (Medium)',
  'gemini-4-neon-low             Gemini 4 Neon (Low)',
  'gemini-pro-orchestrator-neon  Orchestrator (Neon)',
  'claude-opus-5-5-low           Claude Opus 5.5 (Low)',
  'claude-opus-5-5-high          Claude Opus 5.5 (High)',
].join('\n')

const lookup = { ...input, text: '介绍一下我记录的Codex开号教程', readOnly: true }
const neon = { provider: 'agy', model: 'gemini-4-neon', effort: 'high' }

async function notes(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-notes-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const vault = join(root, 'Workspace')
  const folder = join(vault, '资料', '开发', '工具')
  await mkdir(folder, { recursive: true })
  return { root, vault, folder, workspaceDirs: [{ path: vault, label: 'Workspace' }] }
}

test('Antigravity 只读问答按标题命中深层笔记，不必运行命令或委派检索', async (t) => {
  const { folder, workspaceDirs } = await notes(t)
  await writeFile(join(folder, 'Codex 开号教程.md'), '# 练习\n第一步选中测试色卡 GLASS421。')
  await writeFile(join(folder, 'Codex 开号教程补充.md'), '不应自动提供这份内容')
  const inspect = await fakeAgy(t, {
    run: `
      if (!stdin.includes('GLASS421')) {
        console.log(JSON.stringify({ event: 'step_update', step_update: {
          step_type: 'tool', tool_name: 'invoke_subagent', state: 'DONE', tool_info: { parameters: {} }
        }}))
        console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '正在检索资料库，请稍候。' } }))
      } else {
        console.log(JSON.stringify({ event: 'init', conversation_id: 'doc-chat' }))
        console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS',
          structured_output: { summary: '教程第一步选中 GLASS421。', actions: [] } } }))
      }
    `,
  })
  const result = await generate(lookup, neon, { persistSession: true, workspaceDirs })
  assert.match(result.summary, /GLASS421/)
  assert.deepEqual(result.actions, [])
  assert.equal(result.sessionId, 'doc-chat')
  const call = await inspect()
  assert.match(call.stdin, /Codex 开号教程\.md/)
  assert.doesNotMatch(call.stdin, /不应自动提供这份内容|旧项目|偏好短说明/)
  assert.equal(call.schema.properties.actions.maxItems, 0)
  assert.ok(!call.args.join(' ').includes('GLASS421'))
  assert.ok(call.settings.permissions.deny.includes('invoke_subagent(*)'))
  assert.ok(call.settings.permissions.deny.includes('command(*)'))
  assert.ok(call.settings.permissions.deny.includes('read_file(*)'))
  assert.ok(!call.args.includes('--add-dir'))
})

test('Antigravity 查询不会自动附上越界、隐藏或无关笔记的正文', async (t) => {
  const { root, vault, folder, workspaceDirs } = await notes(t)
  const reply = { summary: '请核对资料。', actions: [] }
  const inspect = await fakeAgy(t, { reply })
  const filename = 'Codex 开号教程.md'
  const file = join(folder, filename)
  const hidden = join(vault, '.private')
  await mkdir(hidden)
  await writeFile(join(hidden, filename), 'omit-this')
  await writeFile(join(root, filename), 'omit-this')
  await symlink(join(root, filename), file)
  await symlink(root, join(vault, 'other'), 'dir')
  async function checkNoContent(request = lookup) {
    await generate(request, neon, { workspaceDirs })
    const call = await inspect()
    assert.doesNotMatch(call.stdin, /omit-this/)
  }
  await checkNoContent()
  await rm(file)
  await writeFile(file, 'omit-this')
  await checkNoContent({ ...input, text: '把我记录的Codex开号教程整理成待办' })
  await checkNoContent({ ...lookup, text: '介绍一下我记录的另一篇教程' })
  await checkNoContent({ ...lookup, text: lookup.text + '并修改标题' })
  await checkNoContent({ ...lookup, focusId: 'p1' })
})

test('Antigravity 同名、超限或疑似含凭据的笔记只在本机提示，不启动 CLI', async (t) => {
  const { vault, folder, workspaceDirs } = await notes(t)
  const inspect = await fakeAgy(t, { run: 'process.exit(1)' })
  const file = join(folder, 'Codex 开号教程.md')
  for (const [contents, message] of [
    ['示例\napi_key=abcdefghijklmnopqr', /凭据/],
    [Buffer.alloc(65537, 65), /超过/],
    [Buffer.from([0xff, 0x00, 0xff]), /无法安全读取/],
  ]) {
    await writeFile(file, contents)
    const result = await generate(lookup, neon, { workspaceDirs })
    assert.match(result.summary, message)
    assert.deepEqual(result.actions, [])
  }
  await writeFile(file, '演示内容')
  await writeFile(join(vault, 'CODEX开号教程.txt'), 'omit-this')
  const duplicate = await generate(lookup, neon, { workspaceDirs })
  assert.match(duplicate.summary, /同名/)
  await assert.rejects(inspect(), { code: 'ENOENT' })
})

test('Antigravity 拒绝把子任务的进度文字当成答案，并提示检索未完成', async (t) => {
  const { workspaceDirs } = await notes(t)
  await fakeAgy(t, {
    run: `
      console.log(JSON.stringify({ event: 'step_update', step_update: { subagent_info: { status: 'RUNNING' } } }))
      console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '正在检索资料库，请稍候。' } }))
    `,
  })
  await assert.rejects(generate(lookup, neon, { workspaceDirs }), { code: 'agy_incomplete' })
})

test('Antigravity 不接收只有检索进度的结构化回答', async (t) => {
  const { workspaceDirs } = await notes(t)
  await fakeAgy(t, { reply: { summary: '正在检索本机资料库，请稍候。', actions: [] } })
  await assert.rejects(generate(lookup, neon, { workspaceDirs }), { code: 'agy_incomplete' })
})

test('Antigravity 同名笔记可通过相对位置区分，续聊保留原会话', async (t) => {
  const { vault, folder, workspaceDirs } = await notes(t)
  await writeFile(join(folder, 'Codex 开号教程.md'), 'GLASS421')
  await writeFile(join(vault, 'Codex 开号教程.md'), 'omit-this')
  const inspect = await fakeAgy(t, { reply: { summary: 'GLASS421', actions: [] } })
  const text = '请介绍一下我记录的《资料/开发/工具/Ｃｏｄｅｘ开号教程》。'
  const result = await generate({ ...lookup, text }, neon, { sessionId: 'doc-chat', workspaceDirs })
  assert.deepEqual(result.actions, [])
  const { args, stdin } = await inspect()
  assert.equal(args[args.indexOf('--conversation') + 1], 'doc-chat')
  assert.match(stdin, /GLASS421/)
  assert.doesNotMatch(stdin, /omit-this/)
})

test('Antigravity CLI catalog groups effort variants and keeps standalone models', async (t) => {
  await fakeAgy(t, { catalog: 'console.log(' + JSON.stringify(sampleModelsOutput) + ')' })
  assert.deepEqual(await listModels('agy'), [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: null },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [], defaultEffort: null },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'high'], defaultEffort: null },
  ])
})

test('Antigravity CLI rejects empty or unparseable model catalogs', async (t) => {
  await fakeAgy(t, { catalog: "console.log('Fetching available models...')" })
  await assert.rejects(listModels('agy'), { code: 'agy_catalog' })
})

test('Antigravity CLI receives stdin stream-json, denies tools, isolates env, and cleans temp dir', async (t) => {
  const inspect = await fakeAgy(t, { reply: { summary: '建议添加一个提醒', actions: [action] } })
  const result = await generate(input, { provider: 'agy', model: 'gemini-4-neon', effort: 'low' })
  assert.deepEqual(result.actions[0].changes, { title: '去吃麦当劳', remindAt: '2026-12-17T20:00' })
  const call = await inspect()
  assert.doesNotMatch(JSON.stringify(call), /omit-this/)
  assert.ok(!call.args.join(' ').includes(input.text))
  assert.equal(call.args[call.args.indexOf('--model') + 1], 'gemini-4-neon')
  assert.equal(call.args[call.args.indexOf('--effort') + 1], 'low')
  assert.ok(call.args.includes('--disable-slash-commands'))
  assert.ok(call.args.includes('--sandbox'))
  assert.ok(call.settings.permissions.deny.includes('read_file(*)'))
  assert.ok(call.settings.permissions.deny.includes('command(*)'))
  assert.ok(call.settings.permissions.deny.includes('mcp(*)'))
  assert.equal(call.schema.additionalProperties, false)
  assert.equal(call.files.length, 0)
  const message = JSON.parse(call.stdin.trim())
  assert.equal(message.event, 'user')
  assert.ok(message.message.content.includes(input.text))
  await assert.rejects(readFile(call.cwd), { code: 'ENOENT' })
})

test('Antigravity CLI omits --model and --effort when null and supports tagging', async (t) => {
  const inspect = await fakeAgy(t, { reply: { tags: ['旅游', '住宿', '旅游'] } })
  const tags = await suggestTags({ title: '出行偏好民宿', tags: ['旅游'] }, { provider: 'agy', model: null, effort: null })
  assert.deepEqual(tags, ['旅游', '住宿'])
  const call = await inspect()
  assert.ok(!call.args.includes('--model'))
  assert.ok(!call.args.includes('--effort'))
})

test('Antigravity CLI scopes image attachments to private workDir and allows read_file only on those images', async (t) => {
  const card = colorCard('虚构资料/色卡A.png', [255, 0, 0])
  const reply = { summary: '色卡A是红色', actions: [] }
  const inspect = await fakeAgy(t, {
    run: `
      const imgPath = path.join(process.cwd(), 'image-1.png')
      console.log(JSON.stringify({ event: 'init', conversation_id: 'c1', init: { cwd: process.cwd() } }))
      console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: imgPath } } } }))
      console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', structured_output: ${JSON.stringify(reply)} } }))
    `,
  })
  const res = await generate({ ...input, text: '色卡A是什么颜色？', attachments: [card] }, { provider: 'agy', model: 'gemini-4-neon', effort: 'low' })
  assert.equal(res.summary, '色卡A是红色')
  const call = await inspect()
  assert.equal(call.files.length, 1)
  assert.equal(call.files[0].name, 'image-1.png')
  assert.equal(call.files[0].mode, 0o600)
  assert.deepEqual(call.settings.permissions.allow, [`read_file(${call.cwd}/*)`])
  assert.ok(!call.settings.permissions.deny.includes('read_file(*)'))
  assert.ok(call.settings.permissions.deny.includes('command(*)'))
  await assert.rejects(readFile(call.files[0].file), { code: 'ENOENT' })
})

test('Antigravity CLI rejects read_file outside attached images or any disallowed tool call', async (t) => {
  const card = colorCard('虚构资料/色卡A.png', [255, 0, 0])
  const reply = { summary: '越权读取', actions: [] }
  await fakeAgy(t, {
    run: `
      console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/etc/hosts' } } } }))
      console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', structured_output: ${JSON.stringify(reply)} } }))
    `,
  })
  await assert.rejects(
    generate({ ...input, text: '看图', attachments: [card] }, { provider: 'agy', model: 'gemini-4-neon', effort: 'low' }),
    { code: 'agy_invalid' },
  )

  await fakeAgy(t, {
    run: `
      console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' } } } }))
      console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', structured_output: ${JSON.stringify(reply)} } }))
    `,
  })
  await assert.rejects(
    generate(input, { provider: 'agy', model: 'gemini-4-neon', effort: 'low' }),
    { code: 'agy_invalid' },
  )
})

for (const [name, code, mock] of [
  ['unauthenticated', 'login', { run: "console.error('authentication required'); process.exit(1)" }],
  ['timeout', 'timeout', { timeout: 300, run: 'setTimeout(()=>{}, 30000)' }],
  ['quota', 'quota', { run: "console.error('RESOURCE_EXHAUSTED: quota exceeded'); process.exit(1)" }],
  ['offline', 'offline', { run: "console.error('network disconnected'); process.exit(1)" }],
  [
    'unsupported effort',
    'selection',
    {
      run: `console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'invalid model selection (--model "claude-opus-5-5" --effort "xhigh"): claude-opus-5-5 has no "xhigh" effort' } }))`,
    },
  ],
  ['non-JSON', 'invalid', { run: "console.log('not json')" }],
  ['missing result event', 'invalid', { run: `console.log(JSON.stringify({ event: 'init', init: {} }))` }],
  ['fabricated evidence', 'invalid', { reply: { summary: '提案', actions: [{ ...action, evidence: '虚构证据' }] } }],
]) {
  test('Antigravity CLI fails safely on ' + name, async (t) => {
    await fakeAgy(t, mock)
    await assert.rejects(
      generate(input, { provider: 'agy', model: 'gemini-4-neon', effort: 'low' }),
      (err) => {
        assert.ok(err instanceof CodexError)
        assert.equal(err.code, 'agy_' + code)
        assert.match(err.message, /[\u4e00-\u9fff]/)
        assert.ok(!err.message.includes(input.text))
        return true
      },
    )
  })
}

test('Antigravity 一轮可生成 29 项关联提案，全部使用同一个项目', async (t) => {
  const text = '创建项目，每周设里程碑，除周五外每天安排训练'
  const make = (kind, title, dependsOn = 0) => ({
    kind,
    dependsOn,
    op: 'create',
    targetId: null,
    evidence: text,
    changes: [{ field: 'title', value: title }],
  })
  const actions = [
    make('project', '训练计划', null),
    ...Array.from({ length: 4 }, (_, i) => make('milestone', '第' + (i + 1) + '周')),
    ...Array.from({ length: 24 }, (_, i) => make('task', '第' + (i + 1) + '次训练')),
  ]
  await fakeAgy(t, { reply: { summary: '训练计划', actions } })
  const result = await generate({ ...input, text }, neon)
  assert.equal(result.actions.length, 29)
  assert.ok(result.actions.slice(1).every((a) => a.dependsOn === 0))
})

test('同一回复中逐条校验结构、证据、日期和依赖，保留有效项目与子项', async (t) => {
  const text = '建立阅读项目并列出待办'
  const make = (kind, title, dependsOn = null) => ({
    kind,
    op: 'create',
    targetId: null,
    evidence: text,
    dependsOn,
    changes: [{ field: 'title', value: title }],
  })
  const actions = [
    { kind: 'task', extra: '原始内容不要外泄' },
    make('project', '读书'),
    make('task', '整理目录', 1),
    { ...make('task', '幻觉', 1), evidence: '原话里不存在' },
    {
      ...make('task', '错误日期', 1),
      changes: [
        { field: 'title', value: '错误日期' },
        { field: 'planDate', value: '2027-02-30' },
      ],
    },
    { ...make('project', '无效新项目'), changes: [] },
    make('task', '不要错绑', 5),
    make('milestone', '阶段一', 1),
  ]
  await fakeAgy(t, { reply: { summary: '完整方案', actions } })
  const result = await generate({ ...input, text }, neon)
  assert.deepEqual(
    result.actions.map((a) => [a.changes.title, a.dependsOn]),
    [
      ['读书', null],
      ['整理目录', 0],
      ['阶段一', 0],
    ],
  )
  assert.deepEqual(
    result.proposalIssues.map((i) => i.index),
    [1, 4, 5, 6, 7],
  )
  assert.match(result.proposalIssues[1].reason, /原文/)
  assert.match(result.proposalIssues[2].reason, /计划日期|计划日/)
  assert.match(result.proposalIssues[4].reason, /依赖|前置/)
  assert.doesNotMatch(JSON.stringify(result.proposalIssues), /原始内容不要外泄/)
})

test('续聊也传入分类、分批说明和完整协议，错误只报告缺失字段', async (t) => {
  const inspect = await fakeAgy(t, { reply: { summary: '私密输入', actions: 'not an array' } })
  const projectCategories = [{ id: 'c1', parentId: null, name: '生活', path: '生活' }]
  await assert.rejects(
    generate({ ...input, projectCategories }, neon, {
      sessionId: 'abc',
      batchInstruction: '本批只处理第 1 行。',
    }),
    (e) => e.code === 'agy_invalid' && /提案列表/.test(e.message) && !e.message.includes('私密输入'),
  )
  const { schema, stdin } = await inspect()
  assert.equal(schema.properties.actions.items.additionalProperties, false)
  assert.ok(schema.properties.actions.items.required.includes('dependsOn'))
  const { content } = JSON.parse(stdin).message
  assert.match(content, /本批只处理第 1 行/)
  assert.match(content, /projectCategories 是已有项目分类树/)
  assert.match(content, /"projectCategories":\[\{"id":"c1"/)
})
test('项目切换时前置项目无效，不能保留脱离依赖的取消操作', async (t) => {
  const text = '新建项目后取消旧项目，另外新建买菜待办'
  const actions = [
    { ...action, kind: 'project', evidence: text, changes: [] },
    { ...action, kind: 'project', op: 'cancel', targetId: 'p1', evidence: text, changes: [] },
    { ...action, evidence: text, changes: [{ field: 'title', value: '买菜' }] },
  ]
  await fakeAgy(t, { reply: { summary: '请核对', actions } })
  const result = await generate({ ...input, text }, neon)
  assert.deepEqual(result.actionNumbers, [3])
  assert.match(result.proposalIssues[1].reason, /新项目/)
})
