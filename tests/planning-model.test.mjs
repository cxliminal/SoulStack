import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { suggestSchedule, PlanningModelError } from '../server/planning-model.mjs'
import { scheduleTasks } from '../shared/planning.mjs'

const date = '2027-04-13'
const selection = { provider: 'agy', model: 'sample', effort: 'high' }
const task = {
  kind: 'task',
  status: 'active',
  title: '写脚本',
  id: 'private-id',
  priority: 'high',
  estimateMinutes: 45,
  dueDate: date,
  planDate: null,
  description: 'private details',
  remindAt: '2027-04-13T10:00',
  tags: ['private tag'],
  attachments: [{ text: 'private text' }],
}
const input = {
  tasks: [task, { ...task, id: 'private-2', title: '阅读', estimateMinutes: null }],
  free: [{ date, start: '09:00', end: '12:00', minutes: 180, extra: 'private slot' }],
  hours: { defaultMinutes: 30, workdaysOnly: false, extra: 'private schedule' },
  instruction: '上午先阅读',
  now: date + 'T08:00',
  resolveSelection: async () => selection,
}
const item = { index: 1, date, start: '10:30', reason: '适合专注写作' }
const invalid = (error) => error instanceof PlanningModelError && error.code === 'invalid'

test('日程建议使用默认模型且只发所选待办的最少信息，用序号回填原 ID 和顺序', async () => {
  const suggestions = await suggestSchedule(null, input, {
    infer: async (schema, prompt, data, choice, attachments, signal) => {
      assert.deepEqual(choice, selection)
      assert.deepEqual(attachments, [])
      assert.ok(!signal.aborted)
      assert.match(prompt, /不得调用工具/)
      assert.doesNotThrow(() => z.toJSONSchema(schema))
      assert.deepEqual(data, {
        now: input.now,
        instruction: input.instruction,
        tasks: [
          { index: 1, title: '写脚本', priority: 'high', minutes: 45, dueDate: date, planDate: null },
          { index: 2, title: '阅读', priority: 'high', minutes: 30, dueDate: date, planDate: null },
        ],
        free: [{ date, start: '09:00', end: '12:00' }],
      })
      return { suggestions: [{ ...item, index: 2, start: '09:10', reason: '优先阅读' }, item] }
    },
  })
  assert.deepEqual(suggestions, [
    { taskId: 'private-2', date, start: '09:10', reason: '优先阅读' },
    { taskId: 'private-id', date, start: '10:30', reason: '适合专注写作' },
  ])
  const { scheduled } = scheduleTasks({ ...input, from: date, suggestions })
  assert.deepEqual(
    scheduled.map((t) => [t.title, t.start, t.end, t.reason]),
    [
      ['阅读', '09:10', '09:40', '优先阅读'],
      ['写脚本', '10:30', '11:15', '适合专注写作'],
    ],
  )
})

test('模型设置从现有默认配置读取，模拟执行只读查询且与真实 CLI 隔离', async () => {
  const { resolveSelection, ...payload } = input
  const defaults = { provider: 'codex', model: null, effort: 'low' }
  const calls = []
  const result = await suggestSchedule(
    {
      query: async (sql) => {
        calls.push(sql)
        return { rows: [defaults] }
      },
    },
    payload,
    {
      infer: async (_s, _p, _data, choice) => {
        assert.deepEqual(choice, defaults)
        return { suggestions: [item] }
      },
    },
  )
  assert.equal(result[0].taskId, task.id)
  assert.equal(calls.length, 1)
  assert.match(calls[0], /^SELECT .* FROM model_defaults/)
})

test('拦截疑似凭据和不可见的待办，不进入模型调用', async () => {
  const secret = 'API_KEY=mock_soulstack_secret_token_900'
  let calls = 0
  const check = (change, code) =>
    assert.rejects(suggestSchedule(null, { ...input, ...change }, { infer: () => calls++ }), { code })
  await check({ instruction: secret }, 'private')
  await check({ tasks: [{ ...task, title: secret }] }, 'private')
  for (const change of [{ status: 'completed' }, { deletedAt: date }, { hidden: true }, { kind: 'note' }])
    await check({ tasks: [{ ...task, ...change }] }, 'invalid')
  assert.equal(calls, 0)
})

test('空答复、重复或未知序号、越界日期时间和额外指令均触发安全回退', async () => {
  for (const suggestions of [
    [],
    [item, item],
    [{ ...item, index: 3 }],
    [{ ...item, start: '24:00' }],
    [{ ...item, start: '12:00' }],
    [{ ...item, date: '2027-04-14' }],
    [{ ...item, reason: '  ' }],
    [{ ...item, reason: 'API_KEY=mock_soulstack_secret_token_900' }],
    [{ ...item, command: 'unwanted' }],
  ]) {
    await assert.rejects(suggestSchedule(null, input, { infer: async () => ({ suggestions }) }), invalid)
  }
})

test('设置、模型失败时不泄露诊断信息，超时后中断模型且断开后不发送待办', async () => {
  const failure = async () => {
    throw new Error('private input echoed in provider output')
  }
  const unavailable = (error) => error.code === 'unavailable' && !error.message.includes('private')
  await assert.rejects(suggestSchedule(null, input, { infer: failure }), unavailable)
  await assert.rejects(
    suggestSchedule(null, { ...input, resolveSelection: failure }, { infer: failure }),
    unavailable,
  )
  const abort = new AbortController()
  let called = false
  await assert.rejects(
    suggestSchedule(
      null,
      {
        ...input,
        signal: abort.signal,
        resolveSelection: async () => {
          abort.abort()
          return selection
        },
      },
      { infer: () => (called = true) },
    ),
    { code: 'cancelled' },
  )
  assert.equal(called, false)
  let stopped = false
  await assert.rejects(
    suggestSchedule(null, input, {
      timeoutMs: 10,
      infer: (_s, _p, _d, _c, _a, signal) =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, 1000)
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              stopped = true
            },
            { once: true },
          )
        }),
    }),
    { code: 'timeout' },
  )
  assert.ok(stopped)
})
