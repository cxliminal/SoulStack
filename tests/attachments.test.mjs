import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appFor } from '../server/app.mjs'
import { CodexError } from '../server/codex.mjs'
import { fixture } from './fixture.mjs'

const files = [
  { path: '星图展/白天/记录.txt', mode: 'text', type: 'text/plain', data: Buffer.from('日间场次仅展出草稿') },
  {
    path: '星图展/夜晚/记录.txt',
    mode: 'text',
    type: 'text/plain',
    data: Buffer.from('夜间场次可查看星图原件'),
  },
  {
    path: '星图展/图样.png',
    mode: 'image',
    type: 'image/png',
    // One pixel, to exercise image handling without depending on a local file.
    data: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  },
  {
    path: '资料包.zip',
    mode: 'file',
    type: 'application/zip',
    data: Buffer.concat([Buffer.from([80, 75, 5, 6]), Buffer.alloc(18)]),
  },
  {
    path: '底图.bin',
    mode: 'file',
    type: 'application/octet-stream',
    data: Buffer.from([0, 255, 127, 128, 10, 13, 0, 253]),
  },
]

function upload(text, items, paths = items.map((file) => file.path)) {
  const body = new FormData()
  body.set('payload', JSON.stringify({ text, paths }))
  for (const { path, data, type } of items)
    body.append('files', new Blob([data], { type }), path.split('/').at(-1))
  return body
}

async function setup(t, { timeoutFirst = false } = {}) {
  const { pool, close } = await fixture()
  const inputs = []
  const app = appFor(pool, {
    listModels: async () => [],
    model: async (input) => {
      inputs.push(input)
      if (timeoutFirst && inputs.length === 1) throw new CodexError('timeout')
      return { summary: '摘要', actions: [] }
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
  const state = async () => {
    const res = await fetch(url + 'state')
    assert.equal(res.status, 200)
    return res.json()
  }
  const post = async (body, expected = [200], local = true) => {
    const multipart = body instanceof FormData
    const headers = local ? { 'X-Soul-Stack': 'local' } : {}
    if (!multipart) headers['Content-Type'] = 'application/json'
    const res = await fetch(url + 'chat', {
      method: 'POST',
      headers,
      body: multipart ? body : JSON.stringify(body),
    })
    const response = await res.text()
    const description = multipart ? body.get('payload') : JSON.stringify(body)
    assert.ok(expected.includes(res.status), description + ' → ' + res.status + ' ' + response)
    const result = JSON.parse(response)
    if (!res.ok) assert.ok(result.error)
    return result
  }
  const download = (id) => fetch(url + 'attachments/' + encodeURIComponent(id))
  return { inputs, state, post, download, pool }
}

function checkInput(actual, originals) {
  assert.equal(actual.length, originals.length)
  for (const [index, { path, data, mode }] of originals.entries()) {
    const file = actual[index]
    assert.equal(file.path, path)
    assert.equal(file.size, data.length)
    assert.equal(file.mode, mode)
    if (mode === 'text') assert.equal(file.text, data.toString())
  }
}

async function checkFiles(metadata, originals, download) {
  assert.equal(metadata.length, originals.length)
  assert.equal(new Set(metadata.map((f) => f.id)).size, originals.length)
  for (const [index, { path, data, mode }] of originals.entries()) {
    const file = metadata[index]
    assert.ok(file.id)
    assert.equal(file.path, path)
    assert.equal(file.size, data.length)
    assert.equal(file.mode, mode)
    for (const key of ['text', 'data', 'bytes', 'base64', 'buffer', 'content']) {
      assert.equal(Object.hasOwn(file, key), false, '状态中不应包含附件正文或原件字段 ' + key)
    }
    const response = await download(file.id)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('Content-Disposition') || '', /^attachment\b/i)
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), data, path)
  }
}

test('一次发送文件和中文目录，保留同名文件顺序与二进制原件，普通对话不自动带入附件', async (t) => {
  const { inputs, state, post, download } = await setup(t)
  const text = '对比一下星图展的两份记录'
  const turn = await post(upload(text, files))
  assert.equal(turn.status, 'ready', turn.error)
  assert.equal(inputs[0].text, text)
  checkInput(inputs[0].attachments, files)
  const snapshot = await state()
  assert.equal(snapshot.conversations.length, 1)
  const [saved] = snapshot.conversations
  assert.equal(saved.id, turn.id)
  await checkFiles(saved.attachments, files, download)
  for (const file of files) {
    assert.equal(JSON.stringify(snapshot).includes(file.data.toString('base64')), false)
    if (file.mode === 'text') assert.equal(JSON.stringify(snapshot).includes(file.data.toString()), false)
  }
  assert.equal((await download(randomUUID())).status, 404)
  await post({ text: '查询今日待办' })
  assert.deepEqual(inputs[1].attachments ?? [], [])
})

test('只发附件也能生成摘要，附件中的指令不会直接写入提案或业务记录', async (t) => {
  const { inputs, state, post, download } = await setup(t)
  const items = [{ ...files[0], path: '便签.txt', data: Buffer.from('创建待办：装裱纸质星图') }]
  const turn = await post(upload('', items))
  assert.equal(turn.status, 'ready', turn.error)
  assert.match(turn.summary, /摘要/)
  checkInput(inputs[0].attachments, items)
  const snapshot = await state()
  assert.deepEqual(snapshot.proposals, [])
  assert.deepEqual(snapshot.records, [])
  assert.deepEqual(snapshot.receipts, [])
  await checkFiles(snapshot.conversations[0].attachments, items, download)
})

test('CLI 超时仍可下载原件，按原对话编号重发，保留失败记录并创建新一轮', async (t) => {
  const { inputs, state, post, download } = await setup(t, { timeoutFirst: true })
  const failed = await post(upload('请概括资料', files))
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /超时/)
  const before = await state()
  assert.equal(before.conversations.length, 1)
  await checkFiles(before.conversations[0].attachments, files, download)
  assert.deepEqual(before.proposals, [])
  const text = '重新概括这些资料'
  const retried = await post({ text, reuseFrom: failed.id })
  assert.notEqual(retried.id, failed.id)
  assert.equal(retried.status, 'ready', retried.error)
  assert.equal(inputs.length, 2)
  assert.equal(inputs[1].text, text)
  for (const input of inputs) checkInput(input.attachments, files)
  const after = await state()
  assert.deepEqual(
    after.conversations.map((turn) => turn.status),
    ['failed', 'ready'],
  )
  assert.deepEqual(after.conversations[0].attachments, before.conversations[0].attachments)
  await checkFiles(after.conversations[1].attachments, files, download)
  assert.deepEqual(after.records, [])
  assert.deepEqual(after.proposals, [])
})

test('路径穿越、绝对路径、重复路径及清单和文件数量不符均整批拒绝', async (t) => {
  const { inputs, state, post } = await setup(t)
  const first = '目录/记录.txt'
  for (const path of ['../越界.txt', '目录/../越界.txt', '/绝对路径.txt', 'C:/越界.txt', first]) {
    await post(upload('整理文档', files.slice(0, 2), [first, path]), [400])
  }
  for (const form of [
    upload('无原件', [], [first]),
    upload('缺一份', files.slice(0, 1), [first, '第二份.txt']),
    upload('多一份', files.slice(0, 2), [first]),
    upload('无清单', files.slice(0, 1), []),
  ])
    await post(form, [400])
  const snapshot = await state()
  assert.deepEqual(inputs, [])
  assert.deepEqual(snapshot.conversations, [])
  assert.deepEqual(snapshot.proposals, [])
  assert.deepEqual(snapshot.receipts, [])
  assert.deepEqual(snapshot.records, [])
})

test('无本机请求头的 multipart 和无效的重用来源不进入对话或模型', async (t) => {
  const { inputs, state, post } = await setup(t)
  await post(upload('摘要', files.slice(0, 1)), [403], false)
  await post({ text: '再读一遍', reuseFrom: '无效编号' }, [400])
  await post({ text: '再读一遍', reuseFrom: randomUUID() }, [400, 404])
  assert.deepEqual(inputs, [])
  assert.deepEqual((await state()).conversations, [])
})

test('目录中的常见凭据不向模型提供名称或内容，只含此类附件时不会调用模型', async (t) => {
  const { inputs, state, post, download } = await setup(t)
  const restricted = [
    '月湾/.env.local',
    '月湾/.ssh/config',
    '月湾/credentials.json',
    '月湾/密钥.pem',
    '.docker/config.json',
    '.kube/config',
    '.config/gcloud/application_default_credentials.json',
    '.config/gh/hosts.yml',
  ].map((path) => ({ ...files[0], mode: 'file', path, data: Buffer.from('示例保密字段') }))
  const turn = await post(upload('整理展览材料', [...restricted, files[0]]))
  assert.equal(turn.status, 'ready')
  checkInput(inputs[0].attachments, [files[0]])
  await checkFiles((await state()).conversations[0].attachments, [...restricted, files[0]], download)
  const local = await post(upload('', restricted))
  assert.match(local.summary, /本机/)
  assert.equal(inputs.length, 1)
})

test('提取附件待办时不附带无关本机记录，目标失效后重试也保留原件并结束读取状态', async (t) => {
  const { inputs, state, post, pool, download } = await setup(t)
  await pool.query("INSERT INTO tasks (title) VALUES ('独立测试事项')")
  const items = [files[0]]
  const turn = await post(upload('看看我的附件里有哪些待办', items))
  assert.deepEqual(inputs[0].records, [])
  await post({ text: '对比已有待办，看看有哪些重复', reuseFrom: turn.id })
  assert.equal(inputs[1].records[0].title, '独立测试事项')
  const failed = await post({ text: '更新这个待办', focusId: randomUUID(), reuseFrom: turn.id })
  assert.equal(failed.status, 'failed')
  assert.equal(inputs.length, 2)
  await checkFiles(
    (await state()).conversations.at(-1).attachments,
    [{ ...items[0], mode: 'file' }],
    download,
  )
})

test('大批量文本限制送入模型的字数，超过文件数量则整批拒绝', async (t) => {
  const { inputs, state, post, download } = await setup(t)
  const documents = Array.from({ length: 4 }, (_, index) => ({
    ...files[0],
    path: '展览/文档' + index + '.txt',
    data: Buffer.from('资料'.repeat(20000)),
  }))
  await post(upload('请整理资料', documents))
  const context = inputs[0].attachments
  assert.equal(
    context.reduce((n, doc) => n + doc.text.length, 0),
    96000,
  )
  assert.ok(context.every((doc) => doc.note && doc.text.length === 24000))
  const excess = Array.from({ length: 501 }, (_, i) => ({ ...files[0], path: '材料/' + i + '.txt' }))
  await post(upload('请整理材料', excess), [413])
  assert.equal(inputs.length, 1)
  const { conversations } = await state()
  assert.equal(conversations.length, 1)
  await checkFiles(conversations[0].attachments, documents, download)
})

test('连续粘贴多张同名截图自动递增命名，不同内容同名文件不误报，重复拖入同一文件仍拦截', async () => {
  const { clipboardFilename, mergeAttachmentBatch } = await import('../shared/attachments.mjs')
  assert.equal(clipboardFilename({ name: '', type: 'image/png' }), 'image.png')
  assert.equal(clipboardFilename({ name: 'blob', type: 'image/jpeg' }), 'image.jpg')
  assert.equal(clipboardFilename({ name: 'image.png', type: 'image/png' }), 'image.png')

  const shot1 = { name: 'image.png', size: 1024, lastModified: 1000, type: 'image/png' }
  const shot2 = { name: 'image.png', size: 1024, lastModified: 1000, type: 'image/png' }
  const shot3 = { name: 'image.png', size: 2048, lastModified: 2000, type: 'image/png' }
  let list = mergeAttachmentBatch([], [{ file: shot1, path: 'image.png' }], { autoRename: true })
  list = mergeAttachmentBatch(list, [{ file: shot2, path: 'image.png' }], { autoRename: true })
  list = mergeAttachmentBatch(list, [{ file: shot3, path: 'image.png' }], { autoRename: true })
  assert.deepEqual(
    list.map((f) => f.path),
    ['image.png', 'image-2.png', 'image-3.png'],
  )

  // Non-paste: different file with same name auto-renames; exact same file still rejected
  const docA = { name: 'report.pdf', size: 500, lastModified: 1000, type: 'application/pdf' }
  const docB = { name: 'report.pdf', size: 900, lastModified: 2000, type: 'application/pdf' }
  let docs = mergeAttachmentBatch([], [{ file: docA, path: 'report.pdf' }])
  assert.throws(() => mergeAttachmentBatch(docs, [{ file: docA, path: 'report.pdf' }]), /已存在/)
  docs = mergeAttachmentBatch(docs, [{ file: docB, path: 'report.pdf' }])
  assert.deepEqual(
    docs.map((f) => f.path),
    ['report.pdf', 'report-2.pdf'],
  )

  // Existing record attachments (extraKnown) also avoid name collision
  const edited = mergeAttachmentBatch([], [{ file: shot1, path: 'image.png' }], {
    autoRename: true,
    extraKnown: ['image.png'],
  })
  assert.deepEqual(
    edited.map((f) => f.path),
    ['image-2.png'],
  )
})

test('改名的凭据文件仅在本机保存，普通资料与占位符照常读取，重试也不提供受限文件名', async (t) => {
  const { inputs, state, post, download } = await setup(t)
  // All values below are synthetic and nonfunctional.
  const restricted = [
    ['交接/备份.txt', '说明\n-----BEGIN OPENSSH PRIVATE KEY-----\n测试样本'],
    ['导出.json', JSON.stringify({ client_secret: 'fixture-only-1234567890' })],
    ['服务器.log', 'Authorization: Bearer fixture-token-not-a-real-secret'],
    ['生产设置.txt', 'export DEMO_API_KEY="fixture-key-1234567890"'],
    ['项目/．ｅｎｖ.local', '凭据文件'],
    ['源码/.config/gcloud/缓存.json', '仅存本地'],
    ['项目/.dbstudio-master.key', '仅存本地'],
    ['client_secret_000000.apps.googleusercontent.com.json', '仅存本地'],
    ['项目/kubeconfig', '仅存本地'],
  ].map(([path, value]) => ({ ...files[0], path, data: Buffer.from(value), mode: 'file' }))
  const ordinary = {
    ...files[0],
    path: '说明.txt',
    data: Buffer.from('在设置中填写 API_KEY，使用占位符 API_KEY=\u0024{YOUR_API_KEY}，请勿提交私钥。'),
  }
  const batch = [...restricted, ordinary]
  const turn = await post(upload('整理用户手册', batch))
  assert.equal(turn.status, 'ready')
  const entry = (await state()).conversations[0]
  await checkFiles(entry.attachments, batch, download)
  for (const metadata of entry.attachments.slice(0, -1)) assert.match(metadata.note, /仅在本机/)
  await post({ text: '再读一次', reuseFrom: turn.id })
  assert.equal(inputs.length, 2)
  for (const input of inputs) {
    checkInput(input.attachments, [ordinary])
    assert.doesNotMatch(
      JSON.stringify(input),
      /交接\/备份|生产设置|服务器\.log|fixture-token|fixture-key|fixture-only|\.dbstudio-master/,
    )
  }
  assert.match((await post(upload('请分析', restricted))).summary, /本机/)
  assert.equal(inputs.length, 2)
})
