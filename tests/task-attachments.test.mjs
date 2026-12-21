import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appFor } from '../server/app.mjs'
import { migrate, one } from '../server/db.mjs'
import { fixture } from './fixture.mjs'

const day = { path: '纸鸢展/日场/清单.txt', text: '展台上放蓝色风筝' }
const night = { path: '纸鸢展/夜场/清单.txt', text: '展台上放发光风筝' }
const plan = { path: '布展安排.md', text: '核对场次并联系场地' }
const create = (title) => ({ op: 'create', changes: { title } })
const attach = (targetId) => ({ op: 'attach', targetId, changes: {} })
const update = (targetId, changes) => ({ op: 'update', targetId, changes })
const project = (action) => ({ ...action, kind: 'project' })
const metadata = ({ id, path, size }) => ({ id, path, size })

async function setup(t) {
  const { pool, close } = await fixture()
  let actions
  const inputs = []
  const app = appFor(pool, {
    listModels: async () => [],
    model: async (input) => {
      inputs.push(input)
      return {
        summary: '请核对项目、待办与附件',
        actions: actions.map((a) => ({
          kind: 'task',
          evidence: input.text,
          targetId: null,
          dependsOn: null,
          ...a,
        })),
      }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    try {
      await server[Symbol.asyncDispose]()
    } finally {
      await close()
    }
  })
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + '/api/'
  const request = async (path, body) => {
    const headers = { 'X-Soul-Stack': 'local' }
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(body)
    }
    const response = await fetch(url + path, { method: body ? 'POST' : 'GET', headers, body })
    const value = await response.json()
    assert.equal(response.status, 200, value.error)
    return value
  }
  const state = () => request('state')
  const chat = async (text, files, proposals, reuseFrom) => {
    actions = proposals
    if (!files.length) return request('chat', { text, reuseFrom })
    const body = new FormData()
    body.set('payload', JSON.stringify({ text, paths: files.map((f) => f.path) }))
    for (const file of files)
      body.append('files', new Blob([file.text], { type: 'text/plain' }), file.path.split('/').at(-1))
    return request('chat', body)
  }
  const propose = async (...args) => {
    const turn = await chat(...args)
    assert.equal(turn.status, 'ready', turn.error)
    const snapshot = await state()
    const proposals = snapshot.proposals.filter((p) => p.conversationId === turn.id)
    assert.equal(proposals.length, args[2].length)
    const files = snapshot.conversations.find((c) => c.id === turn.id).attachments
    return { turn, proposals, files }
  }
  const decide = ({ id }, decision = 'approve') => request('decide', { id, decision })
  const approve = async (proposal) => {
    const result = await decide(proposal)
    assert.equal(result.status, 'executed', result.error)
    return result.receipt
  }
  const links = async () => (await pool.query('SELECT "taskId","attachmentId" FROM task_attachments')).rows
  const projectLinks = async () =>
    (await pool.query('SELECT "projectId","attachmentId" FROM project_attachments')).rows
  const checkRecord = async (kind, id, expected) => {
    const record = (await state()).records.find((r) => r.kind === kind && r.id === id)
    assert.ok(record)
    const files = record.attachments ?? []
    assert.equal(files.length, expected.length)
    assert.deepEqual(new Set(files.map(metadata)), new Set(expected.map(metadata)))
    for (const file of files) {
      for (const key of ['bytes', 'content', 'text', 'base64']) assert.equal(Object.hasOwn(file, key), false)
    }
    const rows = kind === 'task' ? await links() : await projectLinks()
    const ids = rows.filter((r) => r[kind + 'Id'] === id).map((r) => r.attachmentId)
    assert.deepEqual(ids.sort(), expected.map((f) => f.id).sort())
    return record
  }
  const checkTask = (id, expected) => checkRecord('task', id, expected)
  const checkProject = (id, expected) => checkRecord('project', id, expected)
  return {
    pool,
    inputs,
    request,
    chat,
    propose,
    state,
    decide,
    approve,
    links,
    projectLinks,
    checkTask,
    checkProject,
    url,
  }
}

test('单个待办默认关联本轮原件，审批前和拒绝后都没有关联，重试批准只产生一份回执', async (t) => {
  const { state, propose, links, decide, approve, checkTask, url } = await setup(t)
  const text = '创建待办布置展台，并附上清单'
  const action = create('布置展台')
  const first = await propose(text, [day, night], [action])
  assert.deepEqual((await state()).records, [])
  assert.deepEqual(await links(), [])
  assert.equal((await decide(first.proposals[0], 'reject')).status, 'rejected')
  assert.deepEqual(await links(), [])
  assert.deepEqual((await state()).records, [])
  const retry = await propose(text, [], [action], first.turn.id)
  assert.deepEqual(retry.files.map(metadata), first.files.map(metadata))
  const proposal = retry.proposals[0]
  const receipts = await Promise.all([approve(proposal), approve(proposal)])
  assert.deepEqual(receipts[0], receipts[1])
  assert.deepEqual(await approve(proposal), receipts[0])
  assert.equal((await state()).receipts.length, 1)
  const task = await checkTask(receipts[0].targetId, first.files)
  for (const original of [day, night]) {
    const file = task.attachments.find((f) => f.path === original.path)
    assert.equal(file.size, Buffer.byteLength(original.text))
    const response = await fetch(url + 'attachments/' + file.id)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), original.text)
  }
})

test('多项待办按模型可见的序号分配，隐藏的敏感文件不占索引，批准顺序互不影响', async (t) => {
  const { propose, inputs, approve, checkTask } = await setup(t)
  const hidden = { path: '纸鸢展/.env.local', text: 'EXAMPLE=local' }
  const masked = { path: '纸鸢展/仅本地.txt', text: 'DEMO_API_KEY=fixture-dummy-value-01234567' }
  const { proposals, files } = await propose(
    '创建夜场和日场待办，各附对应清单，夜场另附布展安排',
    [hidden, day, masked, night, plan],
    [
      { ...create('夜场布展'), attachmentIndexes: [1, 2] },
      { ...create('日场布展'), attachmentIndexes: [0] },
    ],
  )
  assert.deepEqual(
    inputs[0].attachments.map((f) => f.path),
    [day.path, night.path, plan.path],
  )
  const daytime = await approve(proposals[1])
  await checkTask(daytime.targetId, [files[1]])
  const evening = await approve(proposals[0])
  await checkTask(evening.targetId, [files[3], files[4]])
  await checkTask(daytime.targetId, [files[1]])
})

test('给已有待办追加与更新，复用同一原件去重，另一轮同名文件保留独立编号', async (t) => {
  const { propose, request, approve, checkTask, inputs } = await setup(t)
  const { record } = await request('records', { kind: 'task', ...create('核对展台') })
  const first = await propose('给待办核对展台附上文件', [day], [attach(record.id)])
  await checkTask(record.id, [])
  assert.equal((await approve(first.proposals[0])).targetId, record.id)
  const updated = await checkTask(record.id, first.files)
  assert.equal(updated.title, record.title)
  assert.equal(updated.description, record.description)
  const same = await propose(
    '把核对展台的说明改为日场先行，并附上清单',
    [],
    [update(record.id, { description: '日场先行' })],
    first.turn.id,
  )
  await approve(same.proposals[0])
  const revised = await checkTask(record.id, first.files)
  assert.equal(revised.description, '日场先行')
  const second = await propose(
    '给核对展台追加修订版清单',
    [{ ...day, text: '修订后的场次' }],
    [attach(record.id)],
  )
  assert.notEqual(second.files[0].id, first.files[0].id)
  await approve(second.proposals[0])
  await checkTask(record.id, [...first.files, ...second.files])
  const unrelated = await propose('创建待办整理胸牌', [], [create('整理胸牌')])
  assert.deepEqual(inputs.at(-1).attachments ?? [], [])
  const result = await approve(unrelated.proposals[0])
  await checkTask(result.targetId, [])
})

test('待办已被手动修改时附件提案失效，拒绝的文件也不会出现在后续成功的更新中', async (t) => {
  const { request, propose, decide, approve, checkTask } = await setup(t)
  const { record } = await request('records', { kind: 'task', ...create('制作展板') })
  const before = await propose('给制作展板添加日场清单', [day], [attach(record.id)])
  await request('records', {
    kind: 'task',
    id: record.id,
    version: record.version,
    op: 'update',
    changes: { priority: 'high' },
  })
  assert.equal((await decide(before.proposals[0])).status, 'failed')
  const rejected = await propose('给制作展板添加夜场清单', [night], [attach(record.id)])
  assert.equal((await decide(rejected.proposals[0], 'reject')).status, 'rejected')
  await checkTask(record.id, [])
  const approved = await propose(
    '把制作展板改名为安装展板并附上布展安排',
    [plan],
    [update(record.id, { title: '安装展板' })],
  )
  await approve(approved.proposals[0])
  const current = await checkTask(record.id, approved.files)
  assert.equal(current.priority, 'high')
  assert.equal(current.title, '安装展板')
})

test('多项待办中附件序号越界，整轮不生成可执行提案', async (t) => {
  const { chat, state, links } = await setup(t)
  const turn = await chat(
    '创建两个待办，分别附各自的清单',
    [day, night],
    [
      { ...create('校对日场'), attachmentIndexes: [0] },
      { ...create('校对夜场'), attachmentIndexes: [2] },
    ],
  )
  assert.equal(turn.status, 'failed')
  const snapshot = await state()
  assert.deepEqual(snapshot.proposals, [])
  assert.deepEqual(snapshot.records, [])
  assert.deepEqual(await links(), [])
})

test('旧版已执行的创建提案没有分配字段，迁移后仍通过回执与会话回读原件', async (t) => {
  const { pool, checkTask } = await setup(t)
  // Populate only fields present before task attachment assignments were introduced.
  const task = await one(pool, "INSERT INTO tasks(title) VALUES ('归档场地安排') RETURNING *")
  const turn = await one(
    pool,
    "INSERT INTO conversations(text,status) VALUES ('创建待办归档场地安排','ready') RETURNING id",
  )
  const file = await one(
    pool,
    'INSERT INTO attachments(path,content) VALUES ($1,$2) RETURNING id,path,size',
    [plan.path, Buffer.from(plan.text)],
  )
  await pool.query(
    `INSERT INTO conversation_attachments("conversationId","attachmentId",ordinal,mode)
    VALUES ($1,$2,0,'text')`,
    [turn.id, file.id],
  )
  const proposal = await one(
    pool,
    `INSERT INTO proposals(id,"conversationId",kind,op,changes,evidence,guards,status,ordinal)
    VALUES (gen_random_uuid(),$1,'task','create',$2,'创建待办归档场地安排',$3,'executed',0) RETURNING id`,
    [turn.id, { title: task.title }, { duplicates: [], project: null }],
  )
  await pool.query(`INSERT INTO approvals("proposalId",decision) VALUES ($1,'approve')`, [proposal.id])
  const receipt = await one(
    pool,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,"proposalId",after)
    VALUES ('ai','task','create',$1,$2,$3,$4) RETURNING id,actor,kind,op,"targetId",title,"proposalId","createdAt"`,
    [task.id, task.title, proposal.id, task],
  )
  await pool.query('UPDATE proposals SET receipt=$1 WHERE id=$2', [receipt, proposal.id])
  await migrate(pool)
  await checkTask(task.id, [file])
})

test('两条待办可以共用原件，显式空列表不关联，移入回收站再恢复不丢失关联', async (t) => {
  const { propose, approve, request, checkTask } = await setup(t)
  const { proposals, files } = await propose(
    '开场和闭场共用布展安排，签到不用附件',
    [plan],
    [
      { ...create('开场检查'), attachmentIndexes: [0] },
      { ...create('闭场检查'), attachmentIndexes: [0] },
      { ...create('签到'), attachmentIndexes: [] },
    ],
  )
  const [opening, closing, checkIn] = await Promise.all(proposals.map(approve))
  const task = await checkTask(opening.targetId, files)
  await checkTask(closing.targetId, files)
  await checkTask(checkIn.targetId, [])
  const { record: removed } = await request('records', {
    kind: 'task',
    op: 'delete',
    id: task.id,
    version: task.version,
  })
  assert.ok(removed.deletedAt)
  await checkTask(closing.targetId, files)
  await request('records', { kind: 'task', op: 'restore', id: task.id, version: removed.version })
  const restored = await checkTask(task.id, files)
  assert.equal(restored.deletedAt, null)
})

test('给已有待办单独附加文件时不能凭空引用上一轮原件或夹带字段修改', async (t) => {
  const { request, propose, chat, checkTask, state } = await setup(t)
  const { record } = await request('records', { kind: 'task', ...create('整理登记簿') })
  await propose('介绍一下这份材料', [plan], [])
  const text = '给整理登记簿添加附件'
  const missing = await chat(text, [], [attach(record.id)])
  assert.equal(missing.status, 'failed')
  const extra = await chat(text, [day], [{ ...attach(record.id), changes: { title: '重命名' } }])
  assert.equal(extra.status, 'failed')
  assert.deepEqual((await state()).proposals, [])
  const task = await checkTask(record.id, [])
  assert.equal(task.version, record.version)
  assert.equal(task.title, record.title)
})

test('单个项目审批前不建关联，拒绝后重用原会话创建，只关联模型可见的文件', async (t) => {
  const { state, propose, decide, approve, inputs, projectLinks, checkProject, url } = await setup(t)
  const text = '创建项目风铃展，并附上场次材料'
  const hidden = { path: '风铃展/.env.local', text: 'EXAMPLE=local' }
  const action = project(create('风铃展'))
  const first = await propose(text, [day, hidden, night], [action])
  assert.deepEqual(
    inputs[0].attachments.map((f) => f.path),
    [day.path, night.path],
  )
  assert.deepEqual(await projectLinks(), [])
  assert.deepEqual((await state()).records, [])
  assert.equal((await decide(first.proposals[0], 'reject')).status, 'rejected')
  assert.deepEqual(await projectLinks(), [])
  const retry = await propose(text, [], [{ ...action, attachmentIndexes: [] }], first.turn.id)
  const [a, b] = await Promise.all([approve(retry.proposals[0]), approve(retry.proposals[0])])
  assert.deepEqual(a, b)
  assert.equal((await state()).receipts.length, 1)
  const record = await checkProject(a.targetId, [first.files[0], first.files[2]])
  assert.ok(record.attachments.every((f) => f.proposalId === retry.proposals[0].id))
  for (const original of [day, night]) {
    const file = record.attachments.find((f) => f.path === original.path)
    const download = await fetch(url + 'attachments/' + file.id)
    assert.equal(await download.text(), original.text)
  }
})

test('项目附件提案失效、拒绝均无副作用，通过更新一起改名并保留手动编辑', async (t) => {
  const { request, propose, approve, decide, checkProject, state } = await setup(t)
  const { record } = await request('records', project(create('晚风夜市')))
  const pending = await propose('给晚风夜市项目附上夜场清单', [night], [project(attach(record.id))])
  await checkProject(record.id, [])
  await request('records', {
    kind: 'project',
    id: record.id,
    version: record.version,
    op: 'update',
    changes: { goal: '增设灯光区' },
  })
  assert.equal((await decide(pending.proposals[0])).status, 'failed')
  const rejected = await propose('给晚风夜市项目附上日场清单', [day], [project(attach(record.id))])
  assert.equal((await decide(rejected.proposals[0], 'reject')).status, 'rejected')
  await checkProject(record.id, [])
  const fresh = await propose(
    '将晚风夜市项目改名为清风夜市，并附上布展安排',
    [plan],
    [project(update(record.id, { title: '清风夜市' }))],
  )
  await approve(fresh.proposals[0])
  const revised = await checkProject(record.id, fresh.files)
  assert.equal(revised.goal, '增设灯光区')
  assert.equal(revised.title, '清风夜市')
  assert.equal((await state()).receipts.filter((r) => r.actor === 'ai').length, 1)
})

test('项目复用原件按编号去重，同名新原件另存，手动移除后重放旧审批无效，重新审批可恢复关联', async (t) => {
  const { request, propose, approve, checkProject, pool, state } = await setup(t)
  const first = await propose('新建纸船节项目并添加日场清单', [day], [project(create('纸船节'))])
  const { targetId: id } = await approve(first.proposals[0])
  const text = '给纸船节项目附上日场清单'
  const action = project(attach(id))
  const reuse = await propose(text, [], [action], first.turn.id)
  await approve(reuse.proposals[0])
  await checkProject(id, first.files)
  assert.equal((await one(pool, 'SELECT count(*)::integer AS n FROM attachments')).n, 1)
  const second = await propose(text, [{ ...day, text: '更新后的场次' }], [action])
  await approve(second.proposals[0])
  const both = [...first.files, ...second.files]
  assert.notEqual(both[0].id, both[1].id)
  const current = await checkProject(id, both)
  const removed = await request('records', {
    id,
    kind: 'project',
    op: 'update',
    version: current.version,
    changes: {},
    removeAttachmentIds: [both[0].id],
  })
  assert.deepEqual(removed.record.attachments.map(metadata), second.files.map(metadata))
  await migrate(pool)
  for (const old of [first, reuse]) await approve(old.proposals[0])
  await checkProject(id, second.files)
  assert.equal((await state()).conversations[0].attachments[0].id, both[0].id)
  const fresh = await propose(text, [], [action], first.turn.id)
  await checkProject(id, second.files)
  await approve(fresh.proposals[0])
  const restored = await checkProject(id, both)
  assert.equal(restored.attachments.find((f) => f.id === both[0].id).proposalId, fresh.proposals[0].id)
})

test('多项目与依赖待办按过滤后的序号分配文件，先批待办等待创建，拒绝另一个项目不影响关联', async (t) => {
  const { propose, approve, decide, state, links, projectLinks, checkProject, checkTask, inputs } =
    await setup(t)
  const hidden = { path: '风筝节/.ssh/config', text: 'example' }
  const {
    proposals: [parent, child, other],
    files,
  } = await propose(
    '创建日场项目和夜场项目，分别附各自清单，日场项目和里面的签到待办都附布展安排',
    [hidden, day, night, plan],
    [
      { ...project(create('日场')), attachmentIndexes: [0, 2] },
      { ...create('签到'), dependsOn: 0, attachmentIndexes: [2] },
      { ...project(create('夜场')), attachmentIndexes: [1] },
    ],
  )
  assert.deepEqual(
    inputs[0].attachments.map((f) => f.path),
    [day.path, night.path, plan.path],
  )
  assert.equal(child.dependsOn, parent.id)
  assert.equal((await decide(child)).status, 'waiting')
  assert.equal((await decide(other, 'reject')).status, 'rejected')
  assert.deepEqual(await projectLinks(), [])
  assert.deepEqual(await links(), [])
  const created = await approve(parent)
  const task = await approve(child)
  assert.equal((await state()).records.length, 2)
  await checkProject(created.targetId, [files[1], files[3]])
  const saved = await checkTask(task.targetId, [files[3]])
  assert.equal(saved.projectId, created.targetId)
})

test('混合提案中项目或待办显式不选附件时，另一项的附件不会串入', async (t) => {
  const { propose, approve, checkProject, checkTask } = await setup(t)
  for (const forProject of [true, false]) {
    const title = forProject ? '晴空展' : '落日展'
    const { proposals, files } = await propose(
      '新建' + title + '项目和拍摄' + title + '待办，附件仅给' + (forProject ? '项目' : '待办'),
      [plan],
      [
        { ...project(create(title)), attachmentIndexes: forProject ? [0] : [] },
        { ...create('拍摄' + title), attachmentIndexes: forProject ? [] : [0] },
      ],
    )
    const parent = await approve(proposals[0])
    const item = await approve(proposals[1])
    await checkProject(parent.targetId, forProject ? files : [])
    await checkTask(item.targetId, forProject ? [] : files)
  }
})

test('取消与删除项目不会关联本次资料，恢复后仍只有先前批准的原件', async (t) => {
  const { request, propose, approve, checkProject } = await setup(t)
  const first = await propose('创建风车节项目', [plan], [project(create('风车节'))])
  const { targetId: id } = await approve(first.proposals[0])
  for (const op of ['cancel', 'delete']) {
    const text = op === 'cancel' ? '取消风车节项目' : '删除风车节项目'
    const next = await propose(
      text,
      [night],
      [project({ op, targetId: id, changes: {}, attachmentIndexes: [] })],
    )
    await approve(next.proposals[0])
    const current = await checkProject(id, first.files)
    if (op === 'cancel') assert.equal(current.status, 'cancelled')
    else {
      assert.ok(current.deletedAt)
      await request('records', { kind: 'project', id, op: 'restore', version: current.version })
      await checkProject(id, first.files)
    }
  }
})

test('项目附件不能越界、不能凭空引用历史文件，也不能在仅附加操作中夹带修改', async (t) => {
  const { request, chat, checkProject, state } = await setup(t)
  const { record } = await request('records', project(create('绿洲展')))
  const text = '给绿洲展项目附上文档'
  const action = project(attach(record.id))
  for (const [items, overrides] of [
    [[night], { attachmentIndexes: [1] }],
    [[day], { attachmentIndexes: [-1] }],
    [[], {}],
    [[plan], { changes: { title: '不应改名' } }],
  ]) {
    assert.equal((await chat(text, items, [{ ...action, ...overrides }])).status, 'failed')
  }
  assert.deepEqual((await state()).proposals, [])
  assert.deepEqual(await checkProject(record.id, []), record)
})

test('两个获批项目各自保留同名清单，移除共享文件不影响另一项目或对话原件', async (t) => {
  const { propose, approve, request, checkProject, url } = await setup(t)
  const { proposals, files } = await propose(
    '分别创建春季展和秋季展项目，春季展附日场清单，秋季展附夜场清单，两边都附布展安排',
    [day, night, plan],
    [
      { ...project(create('春季展')), attachmentIndexes: [0, 2] },
      { ...project(create('秋季展')), attachmentIndexes: [1, 2] },
    ],
  )
  const autumn = await approve(proposals[1])
  const spring = await approve(proposals[0])
  const left = await checkProject(spring.targetId, [files[0], files[2]])
  const right = await checkProject(autumn.targetId, [files[1], files[2]])
  await request('records', {
    kind: 'project',
    op: 'update',
    id: left.id,
    version: left.version,
    changes: {},
    removeAttachmentIds: [files[2].id],
  })
  await checkProject(left.id, [files[0]])
  assert.deepEqual(await checkProject(right.id, [files[1], files[2]]), right)
  assert.equal(await (await fetch(url + 'attachments/' + files[2].id)).text(), plan.text)
})

test('等待中的子待办写入失败时，刚建项目及两边关联一起回滚，对话原件保留', async (t) => {
  const { pool, propose, decide, projectLinks, links, state, url } = await setup(t)
  const {
    proposals: [parent, child],
    files,
  } = await propose(
    '新建海鸟摄影展项目并附布展安排，里面新建开门待办并附日场清单',
    [plan, day],
    [
      { ...project(create('海鸟摄影展')), attachmentIndexes: [0] },
      { ...create('开门'), attachmentIndexes: [1], dependsOn: 0 },
    ],
  )
  assert.equal((await decide(child)).status, 'waiting')
  await pool.query("ALTER TABLE tasks ADD CONSTRAINT fixture_block_child CHECK (title <> '开门')")
  assert.equal((await decide(parent)).status, 'failed')
  const snapshot = await state()
  assert.deepEqual(snapshot.records, [])
  assert.deepEqual(snapshot.receipts, [])
  assert.deepEqual(
    snapshot.proposals.map((p) => p.status),
    ['failed', 'failed'],
  )
  assert.deepEqual(await projectLinks(), [])
  assert.deepEqual(await links(), [])
  assert.equal(await (await fetch(url + 'attachments/' + files[0].id)).text(), plan.text)
})
