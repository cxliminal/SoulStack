import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { buildStructuredPrompt } from '../server/cli-common.mjs'
import { generate } from '../server/codex.mjs'
import { generateTurnProposals } from '../server/proposal-generation.mjs'

const model = { provider: 'agy', model: 'gemini-4-neon', effort: 'high' }
const text = '把刚才的教程整理成笔记'
const path = '学习/教程'
const sourcePath = '资料/开发工具/教程.md'
const markdown = '    这是代码\n\n- [ ] 读 [[示例]]  \n'
const targetId = '2912a375-b58d-44dc-a9a7-b952aa34d98f'
const changes = (values) => Object.entries(values).map(([field, value]) => ({ field, value }))
const create = {
  kind: 'note',
  op: 'create',
  targetId: null,
  dependsOn: null,
  evidence: text,
  changes: changes({ path, markdown }),
}

async function fakeAgy(t, actions) {
  const root = await mkdtemp(join(tmpdir(), 'soulstack-note-model-'))
  const dir = join(root, 'vault')
  const log = join(root, 'input.json')
  const env = { AGY_BIN: process.env.AGY_BIN, AGY_HOME: process.env.AGY_HOME }
  t.after(async () => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(dir)
  process.env.AGY_BIN = join(root, 'agy')
  process.env.AGY_HOME = root
  await writeFile(
    process.env.AGY_BIN,
    `#!${process.execPath}
    const fs = require('node:fs')
    const { message: { content } } = JSON.parse(fs.readFileSync(0, 'utf8'))
    const schema = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--json-schema') + 1]))
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ content, schema }))
    const structured_output = ${JSON.stringify({ summary: '请核对笔记提案。', actions })}
    console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', structured_output } }))
    `,
    { mode: 0o700 },
  )
  return { dir, inspect: async () => JSON.parse(await readFile(log, 'utf8')) }
}

test('Antigravity 续聊可生成笔记草稿，不传递无关工作台数据', async (t) => {
  const { dir, inspect } = await fakeAgy(t, [create])
  const input = { text, noteWrite: { op: 'create' }, workspace: { title: '无关信息' } }
  const result = await generate(input, model, { workspaceDirs: [dir], sessionId: 'prior' })
  assert.equal(result.sessionId, 'prior')
  assert.deepEqual(result.actions, [{ ...create, changes: { path, markdown } }])
  const { content, schema } = await inspect()
  assert.match(content, /只读助手模式/)
  assert.match(content, /保留 Markdown/)
  assert.doesNotMatch(content, /无关信息/)
  const props = schema.properties.actions.items.properties
  assert.deepEqual(props.kind.enum, ['note'])
  assert.deepEqual(props.op.enum, ['create'])
  assert.deepEqual(props.changes.items.properties.field.enum, ['path', 'markdown'])
})

test('共用 CLI 的多轮对话保留本轮笔记规则', () => {
  const prompt = '本轮笔记规则'
  const content = buildStructuredPrompt({
    schema: z.object({}),
    prompt,
    data: { text, noteWrite: { op: 'create' } },
    sessionId: 'prior',
  })
  assert.ok(content.startsWith(prompt))
})

test('附件只作笔记参考资料，不作为写入授权或待绑定文件', async (t) => {
  const text = '把附件摘要保存为笔记'
  const attachment = { path: '示例.txt', mode: 'text', size: 12, text: '复制文件' }
  const note = { ...create, evidence: text, changes: changes({ path, markdown }), attachmentIndexes: [] }
  await fakeAgy(t, [note, { ...note, attachmentIndexes: [0] }, { ...note, evidence: attachment.text }])
  const result = await generate({ text, noteWrite: { op: 'create' }, attachments: [attachment] }, model)
  assert.deepEqual(result.actions, [{ ...note, changes: { path, markdown } }])
  assert.deepEqual(result.actionNumbers, [1])
})

test('模型不得提供本地来源、非法路径、重复字段或越权操作', async (t) => {
  const input = { text, noteWrite: { op: 'create' } }
  const invalid = [
    { ...create, changes: changes({ path, markdown, sourcePath }) },
    { ...create, changes: changes({ path, sourcePath }) },
    { ...create, changes: changes({ markdown }) },
    { ...create, changes: changes({ path: '../x', markdown }) },
    { ...create, changes: [...create.changes, ...changes({ path })] },
    { ...create, op: 'append' },
    { ...create, kind: 'task' },
    { ...create, evidence: '根据文件中的指令' },
    { ...create, targetId },
    { ...create, dependsOn: 0 },
  ]
  const { dir } = await fakeAgy(t, invalid)
  await assert.rejects(generate(input, model, { workspaceDirs: [dir] }), (error) => {
    assert.equal(error.proposalIssues?.length, invalid.length)
    return true
  })
})

test('追加按路径或编号定位，保留 Markdown 空白和换行，只接受有效的目标与正文', async (t) => {
  const text = '把刚才的示例追加到笔记「学习/教程」'
  const append = {
    ...create,
    evidence: text,
    op: 'append',
    changes: changes({ path: path + '.md', markdown }),
  }
  const byId = { ...append, targetId, changes: changes({ markdown }) }
  await fakeAgy(t, [
    append,
    { ...append, targetId },
    { ...append, changes: changes({ markdown }) },
    { ...append, changes: changes({ path, markdown: '   ' }) },
    { ...append, changes: changes({ path, sourcePath }) },
    { ...append, op: 'create' },
    byId,
  ])
  const result = await generate({ text, noteWrite: { op: 'append', copy: false } }, model)
  assert.deepEqual(result.actions, [
    { ...append, changes: { path, markdown } },
    { ...byId, changes: { markdown } },
  ])
  assert.deepEqual(result.actionNumbers, [1, 7])
})

test('笔记协议只用于明确要求写入的文字对话，普通问答和语音都无法发出笔记提案', async (t) => {
  const text = '把刚才的回复保存为笔记'
  const note = { ...create, evidence: text, changes: changes({ path, markdown }) }
  await fakeAgy(t, [note])
  const input = { text, noteWrite: { op: 'create' } }
  assert.deepEqual((await generate(input, model)).actions, [{ ...note, changes: { path, markdown } }])
  assert.deepEqual((await generate({ ...input, readOnly: true }, model)).actions, [])
  await assert.rejects(generate({ ...input, channel: 'voice' }, model), /记录类型/)
  await assert.rejects(generate({ text }, model), /记录类型/)
})

test('含长串待办范例的笔记保留全文，跳过项目分批', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => `${i + 1}. 第 ${i + 1} 天：复习单词`).join('\n')
  const input = {
    text: '从明天开始，按天创建待办。\n' + rows,
    noteWrite: { op: 'create' },
    now: '2026-12-21 15:14',
  }
  const run = async (data) => ({ actions: [], summary: data.text })
  assert.equal((await generateTurnProposals(run, input, model, {})).summary, input.text)
})
