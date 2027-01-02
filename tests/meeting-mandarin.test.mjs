import test from 'node:test'
import assert from 'node:assert/strict'
import { mandarinReading } from '../server/meeting-mandarin.mjs'

test('逐字稿保留口语和重复，借用另一遍识别的标点，不搬入没有说过的内容', () => {
  assert.equal(
    mandarinReading(
      '我们我们今天讨论一下儿这个方案',
      '我们今天讨论一下，这个方案。',
      '我们今天讨论一下这个方案',
    ),
    '我们我们今天讨论一下儿，这个方案。',
  )
  assert.equal(mandarinReading('周五交付', '周五交付，之后给客户打电话。', '周五交付'), '周五交付。')
  assert.equal(mandarinReading('暂不付款', '暂时付款。', '暂不付款。'), '暂不付款。')
})

test('两个独立读法都听到的连续数字不能被截短，包括中文读法与阿拉伯数字', () => {
  assert.equal(mandarinReading('编号零一九', '编号零一九，二三零。', '编号019230。'), '编号零一九，二三零。')
  assert.equal(mandarinReading('发货三百件', '发货五百件。', '发货300件。'), '发货三百件。')
})

test('保护中英混合输入、用户术语、非语音和没有对应标点的句子', () => {
  assert.equal(
    mandarinReading('下周检查版本', '下周检查 GitHub 版本。', '下周检查版本。'),
    '下周检查 GitHub 版本。',
  )
  assert.equal(
    mandarinReading('请庄老师审核', '请张老师审核。', '请张老师审核。', '张老师'),
    '请张老师审核。',
  )
  assert.equal(
    mandarinReading('没有签署合同', '没有签署合同。', '没有签署合同。', '丁老师'),
    '没有签署合同。',
  )
  assert.equal(mandarinReading('<sil>', '哇。', 'W.'), '')
  assert.equal(mandarinReading('<sil>', '不要。', '不要。'), '不要。')
  assert.equal(mandarinReading('预算已经通过', '', '预算已经通过'), '预算已经通过')
})

test('未安装和安装中断时不会选用残缺的中文模型，其他模型原样保留', async (t) => {
  const { fireRedStatus, installFireRed } = await import('../server/speech-fire-red.mjs')
  const { mkdtemp, rm, writeFile, readFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = await mkdtemp(join(tmpdir(), 'meeting-pack-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'model.int8.onnx'), '原模型')
  await writeFile(join(root, 'encoder.int8.onnx'), '不完整')
  assert.equal((await fireRedStatus(root)).fireRed, false)
  await assert.rejects(installFireRed(root, root), /安装|校验|空间/)
  assert.equal((await fireRedStatus(root)).fireRedInstalled, false)
  assert.equal(await readFile(join(root, 'model.int8.onnx'), 'utf8'), '原模型')
})

test('会议中文精听独立于通话和外语，模型未返回时用已有结果并记录降级', async () => {
  const { recognitionPass } = await import('../server/speech-reading.mjs')
  const samples = new Int16Array(48000)
  const opts = { precision: true, fireRed: true, language: 'zh-en' }
  const read = async () => ({ text: '这里开会。', fireRedText: '这儿开会' })
  const meeting = recognitionPass(opts, read)
  assert.equal(await meeting.choose(samples, '这儿开会。'), '这儿开会。')
  assert.equal(meeting.summary().fireRed, 1)
  const chat = recognitionPass(opts, read, true)
  assert.equal(await chat.choose(samples, '这儿开会。'), '这里开会。')
  const foreign = recognitionPass({ ...opts, language: 'en' }, read)
  assert.equal(await foreign.choose(samples, 'hello there'), '这里开会。')
  const fallback = recognitionPass(opts, async () => ({ text: '这里开会。' }))
  assert.equal(await fallback.choose(samples, '这儿开会。'), '这里开会。')
  assert.equal(fallback.summary().fireRedFallback, 1)
  const cpu = recognitionPass({ ...opts, precision: false }, async () => ({ fireRedText: '这儿开会' }))
  assert.equal(await cpu.choose(samples, '这里开会。'), '这儿开会。')
  assert.equal(cpu.summary().engine, 'FireRedASR2')
})

test('Qwen 没有成功时不能把仅有的中文识别误标为双模型', async () => {
  const { recognitionPass } = await import('../server/speech-reading.mjs')
  const opts = { precision: true, fireRed: true, language: 'zh-en' }
  const pass = recognitionPass(opts, async () => ({ fireRedText: '下周开会' }))
  assert.equal(await pass.choose(new Int16Array(48000), '下周开会。'), '下周开会。')
  assert.equal(pass.summary().engine, 'FireRedASR2')
  assert.equal(pass.summary().fallback, 1)
})

test('本机加速后端仅接收原声，出错时由同一模型的 CPU 路径复听', async () => {
  const { createFireRedService } = await import('../server/speech-runtime.mjs')
  const pcm = new Int16Array(16000)
  const events = []
  const metal = {
    async read(query) {
      assert.deepEqual(query, { pcm })
      events.push('metal')
      if (events.length === 1) return { text: '本机精听' }
      throw Error('设备不可用')
    },
    close() {
      events.push('metal-close')
    },
  }
  const cpu = {
    async submit(input) {
      assert.deepEqual(input, { pcm, readFireRed: true })
      events.push('cpu')
      return { text: '本机回退' }
    },
    close() {
      events.push('cpu-close')
    },
  }
  const service = createFireRedService({ cpu, metal })
  try {
    assert.deepEqual(await service.read(pcm, { accelerate: true }), {
      fireRedText: '本机精听',
      fireRedBackend: 'mlx',
    })
    assert.deepEqual(await service.read(pcm, { accelerate: true }), {
      fireRedText: '本机回退',
      fireRedBackend: 'cpu',
    })
    assert.equal((await service.read(pcm, {})).fireRedBackend, 'cpu')
    assert.equal(await service.read(pcm, { signal: AbortSignal.abort(), accelerate: true }), null)
  } finally {
    service.close()
  }
  assert.deepEqual(events, ['metal', 'metal', 'cpu', 'cpu', 'cpu-close', 'metal-close'])
})

test(
  '已安装的中文会议包能在本机解码，启用 MLX 时不会静默降级到 CPU',
  {
    skip: !process.env.SOULSTACK_TEST_MANDARIN,
  },
  async (t) => {
    const { execFileSync } = await import('node:child_process')
    const { join } = await import('node:path')
    const { speechStatus } = await import('../server/speech-models.mjs')
    const { createFireRedService } = await import('../server/speech-runtime.mjs')
    const status = await speechStatus()
    assert.ok(status.fireRed)
    const service = createFireRedService()
    t.after(() => service.close())
    const bytes = execFileSync(join(process.env.SOULSTACK_FFMPEG_DIR || '', 'ffmpeg'), [
      '-nostdin',
      '-v',
      'error',
      '-i',
      join(process.env.SOULSTACK_TEST_FIXTURES, 'story.wav'),
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      'pipe:1',
    ])
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)
    for (const accelerate of status.precision ? [false, true] : [false]) {
      const result = await service.read(pcm, { accelerate })
      assert.equal(result.fireRedBackend, accelerate ? 'mlx' : 'cpu')
      assert.match(result.fireRedText, /项目会议/u)
    }
  },
)

test('快速字幕和中文精听一致时无需串行等待另一遍，数字、术语和中英混说留给完整复听', async () => {
  const { canUseMandarinAlone } = await import('../server/meeting-mandarin.mjs')
  const fast = '大家好，今天讨论产品设计。'
  assert.equal(canUseMandarinAlone('大家好今天讨论产品设计', fast), true)
  assert.equal(canUseMandarinAlone('大家好今天讨论产平设计', fast), true)
  assert.equal(canUseMandarinAlone('大家好今天讨论产品设计', fast, '产品设计'), false)
  for (const [mandarin, direct] of [
    ['两万元明天付', '两万元明天付。'],
    ['同意通过', '不同意通过。'],
    ['先不要出门', '先不要出门。'],
    ['下周讨论新方案', '下周讨论 API 新方案。'],
    ['下午3点处理', '下午3点处理。'],
    ['<sil>', '嗯。'],
    ['这周安排产品设计', '本月要完成市场调研。'],
  ])
    assert.equal(canUseMandarinAlone(mandarin, direct), false)
})

test('一整段尾句不能因中文精听提前结束而消失，补回需要另一遍听到相同的词', () => {
  const a = '完成以后再导出'
  const b = '完成以后再导出。下周还需进行联调。'
  assert.equal(mandarinReading(a, b, '完成以后再导出，下周还需进行联条'), b)
  assert.equal(mandarinReading(a, b, '完成以后再导出。'), '完成以后再导出。')
  assert.equal(mandarinReading(a, b, '完成以后再导出，接下来继续工作。'), '完成以后再导出。')
})

test('两遍独立识别均支持同一笔完整数量时，优先保留完整读法，不能从两句中拼接', async () => {
  const { canUseMandarinAlone } = await import('../server/meeting-mandarin.mjs')
  assert.equal(
    mandarinReading('仓库先发三见再通知客户', '仓库先发三件，再通知客户。', '仓库先发3件再通知客户'),
    '仓库先发三件，再通知客户。',
  )
  assert.equal(mandarinReading('本月增加一量车', '本月增加一辆车。', '本月增加一辆车'), '本月增加一辆车。')
  assert.equal(mandarinReading('仓库先发三见', '仓库先发三件。', '仓库先发五件'), '仓库先发三见。')
  assert.equal(mandarinReading('仓库先发三见', '仓库先发三件。', '仓库先发三套'), '仓库先发三见。')
  assert.equal(mandarinReading('仓库不发三见', '仓库发三件。', '仓库发三件'), '仓库不发三见。')
  assert.equal(
    mandarinReading('手头工作继续推进', '仓库重新发十件。', '仓库重新发十件'),
    '手头工作继续推进。',
  )
  assert.equal(canUseMandarinAlone('本月增加一辆车', '本月增加一辆车。'), false)
})

test('临时字幕可复用两遍完全一致的数字读法，存在分歧、英文或术语仍用完整精听', async () => {
  const { canPreviewMandarin, canUseMandarinAlone } = await import('../server/meeting-mandarin.mjs')
  assert.equal(canPreviewMandarin('编号零零三', '编号003。'), true)
  assert.equal(canPreviewMandarin('尾号零零三四', '尾号0034。'), true)
  assert.equal(canPreviewMandarin('零零幺零零三', '001003。'), false)
  assert.equal(canPreviewMandarin('零零幺设计零零三研发', '001设计003研发。'), false)
  assert.equal(canPreviewMandarin('零零幺零零三', '零零一零零三。'), false)
  assert.equal(canPreviewMandarin('一二', '1.2。'), false)
  assert.equal(canPreviewMandarin('一二', '1，2。'), false)
  assert.equal(canPreviewMandarin('一二', '-12。'), false)
  assert.equal(canPreviewMandarin('编号零零三', '编号002。'), false)
  assert.equal(canPreviewMandarin('编号零零三', '编号003。', '编号'), false)
  assert.equal(canPreviewMandarin('编号零零三', 'ID 003'), false)
  assert.equal(canPreviewMandarin('预算三百元', '预算30元'), false)
  assert.equal(canPreviewMandarin('讨论方案', '讨论方按。'), true)
  assert.equal(canPreviewMandarin('开会', ''), false)
  assert.equal(canPreviewMandarin('<sil>', '嗯。'), false)
  assert.equal(canUseMandarinAlone('编号零零三', '编号003。'), false)
})

test('补全量词保留原有的其他单位和决定，不能顺带把暂停改成继续', () => {
  const wording = '请大家核对再把仓库这三台样机和五见样品先运到楼下'
  const different = '请大家核对再把仓库这三套样机和五件样品先运到楼下'
  assert.equal(mandarinReading(wording, different, different), wording)
  const pause = '今天通知运输部门先暂停发送这三见样品'
  const proceed = '今天通知运输部门先继续发送这三件样品'
  assert.equal(mandarinReading(pause, proceed, proceed), pause)
})

test('声学重试只向复核环节标出来源，不影响普通读法', async () => {
  const { createFireRedService } = await import('../server/speech-runtime.mjs')
  const service = createFireRedService({
    metal: { read: async () => ({ text: '收到', retried: true }), close() {} },
    cpu: { close() {} },
  })
  try {
    for (const options of [{ check: true }, { passage: true }]) {
      const r = await service.read(new Int16Array(80000), { accelerate: true, ...options })
      assert.equal(r.fireRedBackend, 'mlx')
      assert.equal(r.fireRedText, '收到')
      assert.equal(r.fireRedRetried, true)
    }
  } finally {
    service.close()
  }
})

test('两份长读法只在漏掉的开头限定词上冲突时，不用相同尾句推翻短读法', () => {
  const before = '生产线已经完成试运行'
  const after = '安排下一批工人进场参加培训'
  const full = before + '。' + after + '。'
  for (const qualifier of ['不要', '不可以', '严禁', '取消', '未', '允许', '禁止', '3']) {
    const other = before + '。' + qualifier + after + '。'
    assert.equal(mandarinReading(before, full, other), before + '。', qualifier)
    assert.equal(mandarinReading(before, other, full), before + '。', qualifier)
  }
  assert.equal(mandarinReading(before, full, before + '嗯' + after), full)
})
