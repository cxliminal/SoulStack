import assert from 'node:assert/strict'
import test from 'node:test'
import { submitApprovals } from '../shared/approval-requests.mjs'

function directory(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'),
    kind: 'note',
    op: 'create',
    guards: { noteSource: { directory: true } },
  }))
}
const idsOf = (rows) => rows.map((row) => row.id)
const reply = ({ ids, decision }) => ({
  results: ids.map((id) => ({ id, status: decision === 'approve' ? 'executed' : 'rejected' })),
  affected: [],
})

test('大目录审批自动分段，不超过请求体上限，只提交勾选项，按原序汇总一次', async () => {
  const proposals = directory(55_001)
  const ids = idsOf(proposals).slice(1).reverse()
  const requests = []
  const progress = []
  const result = await submitApprovals(
    ids,
    'approve',
    proposals,
    async (body) => {
      assert.ok(Buffer.byteLength(JSON.stringify(body)) < 2 * 1024 * 1024)
      assert.equal(body.decision, 'approve')
      requests.push(body.ids)
      return reply(body)
    },
    (done) => progress.push(done),
  )
  assert.equal(progress.length, requests.length)
  assert.equal(progress.at(-1), ids.length)
  assert.ok(progress.every((n, i) => i === 0 || n > progress[i - 1]))
  assert.ok(requests.length > 1)
  assert.deepEqual(requests.flat(), ids)
  assert.deepEqual(idsOf(result.results), ids)
  assert.equal(result.warning, undefined)
})

test('混合拒绝保留普通提案的依赖关系、逐项结果和关联回执', async () => {
  const proposals = [
    { id: 'project', kind: 'project' },
    ...directory(501),
    { id: 'task', kind: 'task', dependsOn: 'project' },
    { id: 'old', kind: 'note', op: 'create', guards: { noteSource: {} } },
  ]
  const ids = idsOf(proposals)
  const requests = []
  const affected = [{ id: 'child', status: 'failed' }]
  const result = await submitApprovals(ids, 'reject', proposals, async (body) => {
    requests.push(body.ids)
    assert.equal(body.decision, 'reject')
    const response = reply(body)
    if (body.ids.includes('project')) {
      assert.ok(['task', 'old'].every((id) => body.ids.includes(id)))
      response.affected = affected
    }
    return response
  })
  assert.ok(requests.length > 1)
  assert.deepEqual(result, { ...reply({ ids, decision: 'reject' }), affected })
})

test('中途断网，保留已收到的回执并区分待核对和未提交项，不重试或继续提交', async () => {
  const proposals = directory(1001)
  const ids = idsOf(proposals)
  const requests = []
  const result = await submitApprovals(ids, 'approve', proposals, async (body) => {
    requests.push(body.ids)
    if (requests.length > 1) throw new Error('offline')
    return reply(body)
  })
  assert.equal(requests.length, 2)
  assert.deepEqual(idsOf(result.results), ids)
  assert.equal(result.results[0].status, 'executed')
  assert.match(result.results[requests[0].length].error, /未确认/)
  assert.match(result.results.at(-1).error, /未提交/)
  assert.match(result.warning, /刷新/)
})

test('没有目录提案时审批调用及错误保持原样', async () => {
  const proposals = directory(501).map(({ id }) => ({ id, kind: 'task' }))
  const ids = idsOf(proposals)
  await assert.rejects(
    submitApprovals(ids, 'approve', proposals, async (body) => {
      assert.deepEqual(body, { ids, decision: 'approve' })
      throw new Error('原始错误')
    }),
    /原始错误/,
  )
})

test('首个请求缺少回执时停止，不把未知状态显示为已写入', async () => {
  const proposals = directory(501)
  let count = 0
  await assert.rejects(
    submitApprovals(idsOf(proposals), 'approve', proposals, async () => {
      count++
      return { results: [] }
    }),
    /未确认/,
  )
  assert.equal(count, 1)
})
