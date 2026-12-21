import test from 'node:test'
import assert from 'node:assert/strict'
import { NoteSession, readDraft } from '../client/note-session.mjs'

const note = { id: 'a', path: '项目/速记', markdown: '零', version: 1 }
function storage() {
  const map = new Map()
  return { setItem: (k, v) => map.set(k, v), getItem: (k) => map.get(k), removeItem: (k) => map.delete(k) }
}
const server = (body) => ({ ...note, version: body.version + 1, markdown: body.markdown })
function create(write, cache = storage(), original = note) {
  return new NoteSession(original, { write, storage: cache, delay: 30000 })
}
test('首个请求尚未落盘仍然可以继续输入，保存串行且按最新版本提交，成功后清理仅属于自己的草稿', async () => {
  const cache = storage(),
    sent = []
  const pause = Promise.withResolvers()
  const draft = create(async (body) => {
    sent.push(body)
    if (sent.length === 1) await pause.promise
    return server(body)
  }, cache)
  draft.edit('一')
  const a = draft.flush()
  assert.equal(sent.length, 1)
  draft.edit('一二')
  draft.edit('一二三')
  const b = draft.flush()
  assert.equal(sent.length, 1)
  assert.equal(readDraft(cache, note.id).markdown, '一二三')
  pause.resolve()
  await Promise.all([a, b])
  assert.deepEqual(
    sent.map((s) => [s.version, s.markdown]),
    [
      [1, '一'],
      [2, '一二三'],
    ],
  )
  assert.equal(draft.snapshot().note.version, 3)
  assert.equal(draft.snapshot().dirty, false)
  assert.equal(readDraft(cache, note.id), null)
})
test('在途撤销也可保存，切走之后旧请求返回不会删除新会话产生的草稿', async () => {
  const cache = storage(),
    sent = []
  const pause = Promise.withResolvers()
  const first = create(async (b) => {
    sent.push(b)
    await pause.promise
    return server(b)
  }, cache)
  first.edit('一')
  const saving = first.flush()
  first.edit(note.markdown)
  const another = create(server, cache)
  another.edit('新输入')
  another.stop()
  pause.resolve()
  await saving
  assert.deepEqual(
    sent.map((s) => s.markdown),
    ['一', note.markdown],
  )
  assert.equal(readDraft(cache, note.id).markdown, '新输入')
})
test('断线写入失败保留草稿并可重试，重载时不静默覆盖另一窗口已保存的改动', async () => {
  const cache = storage()
  const draft = create(async () => {
    throw new Error('网络中断')
  }, cache)
  draft.edit('仅本地')
  await assert.rejects(draft.flush(), /网络中断/)
  const again = create(server, cache)
  assert.equal(again.snapshot().text, '仅本地')
  assert.equal(again.snapshot().dirty, true)
  const remote = { ...note, version: 2, markdown: '远端' }
  const other = create(() => assert.fail('本地旧稿不能覆盖远端'), cache, remote)
  assert.equal(other.snapshot().text, '仅本地')
  assert.equal(other.snapshot().error.status, 409)
  await assert.rejects(other.flush(), (e) => e.status === 409)
  other.replace(remote)
  assert.equal(other.snapshot().text, '远端')
  assert.equal(readDraft(cache, 'a'), null)
})
test('同一窗口多次轮询跳过旧版本，冲突时可继续编辑但要求人工选择', async () => {
  let count = 0
  const draft = create(async () => {
    count++
    throw Object.assign(new Error('版本冲突'), { status: 409 })
  })
  draft.sync({ ...note, version: 3, markdown: '最新' })
  draft.sync(note)
  assert.equal(draft.snapshot().text, '最新')
  draft.edit('新草稿')
  await assert.rejects(draft.flush())
  draft.edit('新草稿继续写')
  draft.sync({ ...note, version: 4, markdown: '另一位作者' })
  await assert.rejects(draft.flush())
  draft.stop()
  assert.equal(count, 1)
  assert.equal(draft.snapshot().text, '新草稿继续写')
})
test('恢复备份后即便序号回退也刷新干净窗口，旧窗口保留的冲突跨重载继续有效', async () => {
  const cache = storage()
  const current = { ...note, version: 4, epoch: 'before' }
  const archived = { ...note, epoch: 'after', version: 1, markdown: '备份' }
  const idle = create(server, storage(), current)
  idle.sync(archived)
  assert.equal(idle.snapshot().text, '备份')
  const live = create(server, cache, current)
  live.edit('刚才的本地编辑')
  live.stop()
  const reload = create(server, cache, archived)
  assert.equal(reload.snapshot().error.status, 409)
  reload.edit('继续修改')
  reload.stop()
  const twice = create(server, cache, archived)
  await assert.rejects(twice.flush(), (e) => e.status === 409)
  assert.equal(twice.snapshot().text, '继续修改')
})
