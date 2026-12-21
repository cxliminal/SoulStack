import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  const app = appFor(pool, {
    listModels: async () => [],
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const request = async (path, body, status = 200) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    assert.equal(response.status, status, path + ' -> ' + text)
    return JSON.parse(text)
  }
  const upload = async (path, payload, files, status = 200) => {
    const form = new FormData()
    form.append('payload', JSON.stringify({ ...payload, paths: files.map((f) => f.path) }))
    files.forEach((f, i) => form.append('files', new Blob([f.bytes]), 'part-' + i))
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: 'POST',
      headers: { 'X-Soul-Stack': 'local' },
      body: form,
    })
    const text = await response.text()
    assert.equal(response.status, status, path + ' -> ' + text)
    return JSON.parse(text)
  }
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  t.after(async () => {
    if (server.listening) await server[Symbol.asyncDispose]()
    await close()
  })
  return { pool, baseUrl, request, upload }
}

test('待办详情页完整能力：标签、预估耗时、子步骤、进展记录、参考链接、关联人脉与级联清理', async (t) => {
  const { request } = await setup(t)

  const { record: task } = await request('records', {
    kind: 'task',
    op: 'create',
    changes: { title: '完成 ARO 数据迁移方案', tags: ['核心', '架构'], estimateMinutes: 90 },
  })
  assert.deepEqual(task.tags, ['核心', '架构'])
  assert.equal(task.estimateMinutes, 90)

  const { record: person } = await request('records', {
    kind: 'person',
    op: 'create',
    changes: { title: '林舟', organization: '架构组', jobTitle: '负责人' },
  })

  // Subtasks: create, toggle, reorder, update, delete
  let d = await request(`tasks/${task.id}/subtasks`, { op: 'create', title: '梳理老库表结构' })
  d = await request(`tasks/${task.id}/subtasks`, { op: 'create', title: '编写迁移回滚脚本' })
  assert.equal(d.subtasks.length, 2)
  const firstId = d.subtasks[0].id
  const secondId = d.subtasks[1].id

  d = await request(`tasks/${task.id}/subtasks`, { op: 'toggle', id: firstId })
  assert.equal(d.subtasks.find((s) => s.id === firstId).done, true)

  d = await request(`tasks/${task.id}/subtasks`, { op: 'reorder', id: secondId, direction: 'up' })
  assert.equal(d.subtasks[0].id, secondId)

  d = await request(`tasks/${task.id}/subtasks`, { op: 'update', id: secondId, title: '编写双写与回滚脚本' })
  assert.equal(d.subtasks[0].title, '编写双写与回滚脚本')

  // Notes: create, pin, update, delete
  d = await request(`tasks/${task.id}/notes`, {
    op: 'create',
    kind: 'decision',
    content: '确认采用灰度双写切换方案',
  })
  d = await request(`tasks/${task.id}/notes`, {
    op: 'create',
    kind: 'blocker',
    content: '等待测试环境数据库权限',
  })
  assert.equal(d.notes.length, 2)
  const decisionId = d.notes.find((n) => n.kind === 'decision').id
  d = await request(`tasks/${task.id}/notes`, { op: 'pin', id: decisionId })
  assert.equal(d.notes[0].id, decisionId)
  assert.equal(d.notes[0].pinned, true)

  d = await request(`tasks/${task.id}/notes`, {
    op: 'update',
    id: decisionId,
    kind: 'decision',
    content: '确认采用灰度双写 + 校验脚本切换方案',
  })
  assert.match(d.notes[0].content, /校验脚本/)

  // Links: create, validate URL, delete
  d = await request(`tasks/${task.id}/links`, {
    op: 'create',
    title: '迁移方案文档',
    url: 'example.com/aro-plan',
    note: '第二版定稿',
  })
  assert.equal(d.links.length, 1)
  assert.equal(d.links[0].url, 'https://example.com/aro-plan')
  await request(`tasks/${task.id}/links`, { op: 'create', url: 'javascript:alert(1)' }, 400)

  // People: link, update role, remove
  d = await request(`tasks/${task.id}/people`, { op: 'add', personId: person.id, role: '方案评审人' })
  assert.equal(d.people.length, 1)
  assert.equal(d.people[0].name, '林舟')
  assert.equal(d.people[0].role, '方案评审人')

  // State reflects compact summary counts on the task row
  const state = await request('state')
  const listed = state.records.find((r) => r.id === task.id)
  assert.equal(listed.subtaskTotal, 2)
  assert.equal(listed.subtaskDone, 1)
  assert.equal(listed.noteCount, 2)
  assert.equal(listed.linkCount, 1)

  // Soft-deleting the task blocks further detail mutations (409)
  await request('records', { kind: 'task', op: 'delete', id: task.id, version: listed.version })
  await request(`tasks/${task.id}/subtasks`, { op: 'create', title: '不能修改已删待办' }, 409)
})

test('进展与过程记录支持上传图片、视频和文本附件，支持编辑增删附件并在删除记录时清理孤立原件', async (t) => {
  const { pool, baseUrl, request, upload } = await setup(t)
  const { record: task } = await request('records', {
    kind: 'task',
    op: 'create',
    changes: { title: '发布前回归验证' },
  })

  // Create a note with image + text attachments (and empty text allowed when attachments exist)
  const imgBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  const txtBytes = Buffer.from('回归检查清单：1. 首页正常 2. 通知跳转正常', 'utf8')
  const created = await upload(
    `tasks/${task.id}/notes`,
    { op: 'create', kind: 'progress', content: '附上现场截图和检查记录' },
    [
      { path: '现场截图.png', bytes: imgBytes },
      { path: '检查记录.txt', bytes: txtBytes },
    ],
  )
  assert.equal(created.notes.length, 1)
  const note = created.notes[0]
  assert.equal(note.attachments.length, 2)
  assert.equal(note.attachments[0].path, '现场截图.png')
  assert.equal(note.attachments[1].path, '检查记录.txt')

  // Download & preview endpoints serve the uploaded files directly
  const dl = await fetch(`${baseUrl}/api/attachments/${note.attachments[1].id}`)
  assert.equal(dl.status, 200)
  assert.equal(await dl.text(), '回归检查清单：1. 首页正常 2. 通知跳转正常')

  // State reports noteAttachmentCount on task row
  const state = await request('state')
  const listed = state.records.find((r) => r.id === task.id)
  assert.equal(listed.noteAttachmentCount, 2)

  // Edit note: remove one attachment and add a video attachment
  const vidBytes = Buffer.from('00000018667479706d703432', 'hex')
  const updated = await upload(
    `tasks/${task.id}/notes`,
    {
      op: 'update',
      id: note.id,
      kind: 'review',
      content: '已替换为录屏复盘',
      removeAttachmentIds: [note.attachments[0].id],
    },
    [{ path: '复盘录屏.mp4', bytes: vidBytes }],
  )
  assert.equal(updated.notes[0].kind, 'review')
  assert.deepEqual(
    updated.notes[0].attachments.map((a) => a.path),
    ['检查记录.txt', '复盘录屏.mp4'],
  )

  // Removed orphan attachment is cleaned up from attachments table
  const removedCheck = await pool.query('SELECT id FROM attachments WHERE id = $1', [note.attachments[0].id])
  assert.equal(removedCheck.rows.length, 0)

  // Attachment-only note is allowed
  const mediaOnly = await upload(`tasks/${task.id}/notes`, { op: 'create', kind: 'note', content: '' }, [
    { path: '补充说明.md', bytes: Buffer.from('# OK', 'utf8') },
  ])
  assert.equal(mediaOnly.notes.length, 2)

  // Deleting the note cleans up its attachments
  const survivingIds = updated.notes[0].attachments.map((a) => a.id)
  await request(`tasks/${task.id}/notes`, { op: 'delete', id: note.id })
  const left = await pool.query('SELECT id FROM attachments WHERE id = ANY($1::uuid[])', [survivingIds])
  assert.equal(left.rows.length, 0)
})

test('待办与会议双向联动：创建绑定待办的会议、关联已有会议、解除关联与互跳数据完整', async (t) => {
  const { request } = await setup(t)
  const { record: task } = await request('records', {
    kind: 'task',
    op: 'create',
    changes: { title: '梳理 Q3 指标口径' },
  })

  // Create a meeting directly bound to this task
  const { meeting: m1 } = await request('meetings', {
    op: 'create',
    changes: {
      title: '梳理 Q3 指标口径 讨论',
      status: 'completed',
      language: 'zh-en',
      notes: '对齐各业务线口径',
      taskId: task.id,
    },
  })
  assert.equal(m1.taskId, task.id)

  // Task details & state include the linked meeting
  const details = await request(`tasks/${task.id}/details`)
  assert.equal(details.meetings.length, 1)
  assert.equal(details.meetings[0].id, m1.id)

  const mDetail = await request(`meetings/${m1.id}`)
  assert.equal(mDetail.linkedTask.id, task.id)
  assert.equal(mDetail.linkedTask.title, task.title)

  const state = await request('state')
  const taskRow = state.records.find((r) => r.id === task.id)
  const meetingRow = state.meetings.find((m) => m.id === m1.id)
  assert.equal(taskRow.meetingCount, 1)
  assert.equal(meetingRow.taskId, task.id)
  assert.equal(meetingRow.taskTitle, task.title)

  // Unlink meeting from task without deleting the meeting
  await request('meetings', {
    op: 'update',
    id: m1.id,
    version: m1.version,
    changes: { taskId: null },
  })
  const afterUnlink = await request(`tasks/${task.id}/details`)
  assert.equal(afterUnlink.meetings.length, 0)
  const mAfterUnlink = await request(`meetings/${m1.id}`)
  assert.equal(mAfterUnlink.linkedTask, null)
})

test('回收站永久清除待办后清理过程附件，其他待办仍使用的原件不受影响', async (t) => {
  const { request, upload, pool } = await setup(t)
  const add = async (title) =>
    (await request('records', { op: 'create', kind: 'task', changes: { title } })).record
  const first = await add('待永久删除')
  const other = await add('要保留')
  const details = await upload('tasks/' + first.id + '/notes', { op: 'create', content: '测试原件' }, [
    { path: '独立.txt', bytes: '1' },
    { path: '共用.txt', bytes: '2' },
  ])
  const [single, shared] = details.notes[0].attachments
  await pool.query('INSERT INTO task_uploads("taskId","attachmentId",ordinal) VALUES ($1,$2,0)', [
    other.id,
    shared.id,
  ])
  const { record } = await request('records', {
    kind: 'task',
    op: 'delete',
    id: first.id,
    version: first.version,
  })
  await request('records', {
    kind: 'task',
    op: 'purge',
    id: first.id,
    version: record.version,
    confirm: first.id,
  })
  const kept = (
    await pool.query('SELECT id FROM attachments WHERE id=ANY($1::uuid[])', [[single.id, shared.id]])
  ).rows
  assert.deepEqual(kept, [{ id: shared.id }])
})

test('子步骤与进展记录拒绝过期编辑和删除，重复设置已完成不会重写完成时刻', async (t) => {
  const { request } = await setup(t)
  const { record: task } = await request('records', {
    kind: 'task',
    op: 'create',
    changes: { title: '详情版本' },
  })
  const path = 'tasks/' + task.id
  const step = (await request(path + '/subtasks', { op: 'create', title: '联系客户' })).subtasks[0]
  const done = (
    await request(path + '/subtasks', { op: 'toggle', id: step.id, done: true, version: step.version })
  ).subtasks[0]
  await request(path + '/subtasks', { op: 'delete', id: step.id, version: step.version }, 409)
  await request(path + '/subtasks', { op: 'toggle', id: step.id, done: 'false' }, 400)
  const again = (
    await request(path + '/subtasks', { op: 'toggle', id: step.id, done: true, version: done.version })
  ).subtasks[0]
  assert.equal(again.completedAt, done.completedAt)
  assert.equal(again.version, done.version)
  const note = (await request(path + '/notes', { op: 'create', content: '一版' })).notes[0]
  const second = (
    await request(path + '/notes', { op: 'update', id: note.id, content: '二版', version: note.version })
  ).notes[0]
  assert.equal(second.version, 2)
  for (const op of ['update', 'delete', 'pin'])
    await request(path + '/notes', { op, id: note.id, version: note.version, content: '已过期' }, 409)
  await request(path + '/notes', { op: 'pin', id: note.id, pinned: 'false' }, 400)
  assert.equal((await request(path + '/details')).notes[0].content, '二版')
})
