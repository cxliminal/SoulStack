import test from 'node:test'
import assert from 'node:assert/strict'
import { checkWord, recheckLatin, uncertainPhrase } from '../server/meeting-proof.mjs'
import { recognitionPass } from '../server/speech-reading.mjs'
import { confirmMeetingText } from '../server/meeting-review.mjs'

const options = { language: 'zh-en', precision: true, fireRed: true, review: true }
const samples = new Int16Array(3 * 16000)

test('低分字只提示附近原文，有一遍听到相邻词、索引越界或非汉字就不提示', () => {
  const raw = '上午确认层级安排'
  const quality = { low: [4] }
  const others = ['上午确认分级安排', '上午确认评级安排']
  assert.equal(uncertainPhrase(raw, quality, others), '确认层级安')
  for (const clear of ['汇报层级', '承认层次', raw]) {
    assert.equal(uncertainPhrase(raw, quality, [...others, clear]), undefined)
  }
  assert.equal(uncertainPhrase(raw, quality, others.slice(0, 1)), undefined)
  assert.equal(uncertainPhrase(raw, { low: [-1, 1.1, 99] }, others), undefined)
  assert.equal(uncertainPhrase('上午确认A组安排', quality, others), undefined)
  assert.equal(uncertainPhrase('确认嗯', { low: [2] }, others), undefined)
})

test('局部复核不改字、不生成猜测，提示不会串到下一句或覆盖重要分歧', async () => {
  let quality = { low: [4] }
  const fast = '上午确认评级安排'
  const pass = recognitionPass(
    options,
    async () => ({
      text: '上午确认分级安排。',
      fireRedText: '上午确认层级安排',
      fireRedQuality: quality,
    }),
    false,
    () => '',
  )
  const first = await pass.choose(samples, fast)
  assert.deepEqual(confirmMeetingText(pass, first, fast, '', ''), {
    text: '上午确认层级安排。',
    review: { reason: '「确认层级安」附近待复核', alternativeText: '' },
  })
  const denied = confirmMeetingText(pass, first, fast, '上午不确认层级安排', '')
  assert.equal(denied.review.reason, '否定词待复核')
  quality = undefined
  const next = await pass.choose(samples, fast)
  assert.deepEqual(confirmMeetingText(pass, next, fast, '', ''), { text: first, review: null })
})

test('三个读法在同一位置确认一个词才改用完整读法，保留首遍、标点和数字', async () => {
  const pass = recognitionPass(
    options,
    async () => ({
      text: '周六，上午完成装配。',
      fireRedText: '周六上午完成双倍',
    }),
    false,
    () => '',
  )
  const fast = '周6上午完成装背'
  const initial = await pass.choose(samples, fast)
  assert.equal(initial, '周六，上午完成双倍。')
  assert.deepEqual(confirmMeetingText(pass, initial, fast, '周六上午完成装配'), {
    text: '周六，上午完成装配。',
    review: { reason: '术语待复核', alternativeText: initial },
  })
  assert.equal(pass.summary().spellingRevised, 1)
})

test('避开单字同音、指定写法、数字、否定、错位证据和跨句拼接', () => {
  for (const [initial, other, fast = other, proof = other, terms] of [
    ['我们是一大队', '我们是一大堆'],
    ['本周完成签收', '本周完成验货', '本周完成验货', '本周完成验货', '验货'],
    ['新包装共十二件', '新包装共六十件'],
    ['已经同意请假', '已经拒绝请假', '已经同意请假'],
    ['今天先不发货', '今天先去提货'],
    ['现场完成换装', '现场完成拍摄', '现场完成拍摄', '现场暂停拍摄'],
    ['现场完成换装', '现场完成拍摄', '现场完成拍摄', ''],
    ['现场完成换装', '现场完成拍摄', '现场完成拍摄', '现场完成拍摄，完成拍摄'],
    ['我们需要装。配备', '我们需要检查备'],
  ])
    assert.equal(checkWord(initial, other, fast, proof, terms), initial)
})

test('保留用户的确定性替换和敏感决定，避免用候选词覆盖', async () => {
  const same = '会议已经同意延期'
  const denied = '会议已经拒绝延期'
  assert.equal(checkWord(same, denied, denied, denied), same)
  const pass = recognitionPass(
    { ...options, terms: '双倍=双倍奖励' },
    async () => ({ text: '本周完成装配。', fireRedText: '本周完成双倍' }),
    false,
    () => '',
  )
  const text = await pass.choose(samples, '本周完成装配')
  assert.equal(text, '本周完成双倍。')
  assert.deepEqual(pass.confirm(text, '本周完成装配', '本周完成装配'), { text })
})

test('缩写冲突时回听原声，先去掉全部提示再只给出英文表，不能改其他内容', async () => {
  const initial = '今天检查 DPS 的设置。'
  const heard = []
  const read = async (request) => {
    heard.push([request.context, request.spelling])
    assert.equal(request.pcm, samples)
    if (!request.spelling) return { text: initial, fireRedText: '今天检查地址的设置' }
    return { text: '今天检查DNS的设置' }
  }
  const opts = { ...options, terms: 'DNS\n路由器\nUPS' }
  const pass = recognitionPass(opts, read, false, () => '')
  const fast = '今天检查地址的设置'
  const text = await pass.choose(samples, fast)
  assert.deepEqual(heard, [
    ['DNS、路由器、UPS', undefined],
    ['', true],
    ['DNS UPS', true],
  ])
  assert.deepEqual(confirmMeetingText(pass, text, fast, '', opts.terms), {
    text: '今天检查 DNS 的设置。',
    review: { reason: '术语待复核', alternativeText: initial },
  })
  const next = await pass.choose(samples, '')
  assert.deepEqual(pass.confirm(next, '', ''), { text: '' })
})

test('不能强套词表，非会议输入或不可靠的补听均保留原声识别', async () => {
  const now = '下午我们先研究PDF格式'
  const other = '下午我们先研究PPT格式'
  for (const [input, response, again, fast] of [
    [now, '下午我们先研究PPT资料', other],
    [now, other, '下午我们先研究PRD格式'],
    [now, other, other, now],
    [now, now, other],
    [now, '', other],
    ['下午我们先研究PDF-32格式', other, other],
    ['下午我们先研究PDF格式和CSV表格', other, other],
    ['下午我们先研究PPT格式', now, now],
  ]) {
    const value = await recheckLatin(
      input,
      'CSV、PPT',
      fast || '下午我们先研究文件格式',
      '研究',
      async (s) => (s ? again : response),
    )
    assert.equal(value, undefined)
  }
  const result = await recheckLatin(now, 'CSV、PPT', '没有', '没有', async () => {
    throw Error('unavailable')
  })
  assert.equal(result, undefined)
  for (const mode of [{ review: false }, { preview: true }, { language: 'en' }]) {
    let calls = 0
    const pass = recognitionPass(
      { ...options, terms: 'CSV、PPT', ...mode },
      async () => {
        calls++
        return { text: now, fireRedText: '会后我们再检查' }
      },
      false,
      () => '',
    )
    assert.equal(await pass.choose(samples, '下午我们先研究文件格式'), now)
    assert.equal(calls, 1)
  }
})

test('整句分数持续偏低时，要求移窗再听到同样的整句，原声和首遍读法都保留', async () => {
  const raw = '他们正在检查音箱拍件情况'
  const clean = '他们正在检查音箱配件情况。'
  const fast = '他们正在检查影响配件情况'
  const original = samples.slice()
  for (const answers of [
    [clean, clean],
    ['他们正在检查影响派件情况。', clean, clean],
  ]) {
    const calls = []
    const pass = recognitionPass(
      options,
      async (query) => {
        calls.push(query)
        if (calls.length > 1) return { text: answers[calls.length - 1] }
        return { text: answers[0], fireRedText: raw, fireRedQuality: { poor: true, low: [7] } }
      },
      false,
      () => '',
    )
    const heard = await pass.choose(samples, fast)
    const { text, review } = confirmMeetingText(pass, heard, fast, '', '')
    assert.equal(text, clean)
    assert.equal(pass.summary().reheard, 1)
    assert.deepEqual(review, { reason: '发音待复核', alternativeText: raw + '。' })
    assert.equal(calls.length, answers.length)
    for (const [i, q] of calls.slice(1).entries()) {
      const start = [2880, 5120][i]
      assert.equal(q.context, '')
      assert.deepEqual(q.pcm.subarray(start, start + original.length), original)
    }
    assert.deepEqual(samples, original)
  }
})

test('无法复现的读法不能采纳，变动否定、决定、数量、时间和单位时保持原句', async () => {
  const { recheckUnclear } = await import('../server/meeting-proof.mjs')
  for (const [a, b] of [
    ['今天下午不能发货给他', '今天下午只能发货给他'],
    ['今天下午已经同意发货', '今天下午已经拒绝发货'],
    ['我们实际收到七百台机器', '我们实际收到七百件机器'],
    ['我们实际收到七百台机器', '我们实际收到八百台机器'],
    ['我们安排下午参加测试', '我们安排上午参加测试'],
    ['请厂家准备两台设备', '请厂家准备2台设备'],
    ['正式决定暂停这次活动', '正式决定继续这次活动'],
  ]) {
    assert.equal(await recheckUnclear(a, b, samples, async () => b), undefined)
  }
  const raw = '现在正在检查当天账本'
  const first = '现在正在检查当天成本'
  const answers = ['现在正在检查当天课本', '现在正在检查当天绘本']
  assert.equal(await recheckUnclear(raw, first, samples, async () => answers.shift()), undefined)
  assert.equal(
    await recheckUnclear(raw, first, samples, async () => {
      throw Error('不可用')
    }),
    undefined,
  )
})

test('临时字幕、普通分数、指定术语及关闭复核不能触发额外的句子改写', async () => {
  const text = '他们正在检查音箱配件情况。'
  const raw = '他们正在检查音箱拍件情况'
  for (const mode of [
    { preview: true },
    { terms: '运输' },
    { review: false },
    { quality: { low: [7], poor: false } },
  ]) {
    let n = 0
    const pass = recognitionPass(
      { ...options, ...mode },
      async () => {
        n++
        return { text, fireRedText: raw, fireRedQuality: mode.quality || { poor: true, low: [7] } }
      },
      false,
      () => '',
    )
    const heard = await pass.choose(samples, raw)
    assert.equal(heard, raw + '。')
    assert.equal(n, 1)
    assert.equal(pass.summary().reheard, undefined)
  }
})

test('报号前误听出字母时，需要两遍同意标签和号码，至少一遍确认整句', async () => {
  const first = '新的G四五二三九七，先记录。'
  const raw = '新的机号是五二三九七先记录'
  const fast = '新的机号是52397，先记录。'
  const pass = recognitionPass(
    options,
    async () => ({ text: first, fireRedText: raw }),
    false,
    () => '',
  )
  const initial = await pass.choose(samples, fast)
  const result = confirmMeetingText(pass, initial, fast, '新的机器号五二三九七先记录', '')
  assert.equal(result.text, '新的机号是五二三九七，先记录。')
  assert.deepEqual(result.review, { reason: '编号待复核', alternativeText: first })
  assert.equal(pass.summary().codeRevised, 1)
})

test('量级前的声音只有另一遍听成数字时只提示，不生成数字或改原句', async () => {
  const { disputedScale } = await import('../server/meeting-proof.mjs')
  const original = '工厂每天生产青百套'
  const q = '工厂每天生产青白套',
    s = '工厂每天生产七百套'
  assert.equal(disputedScale(original, [q, s]), '青百套')
  for (const [raw, a, b] of [
    [original, original, s],
    [original, '', s],
    [original, q, '工厂每天生产青白涛'],
    ['工厂每天生产几百套', q, s],
    ['工厂每天生产七百套', q, '工厂每天生产九百套'],
    ['仓库达百分之七十', q, s],
    ['楼下新开了家百货店', q, '几百家店开业了'],
    ['仓库有千百万种货', q, s],
  ])
    assert.equal(disputedScale(raw, [a, b]), undefined)
  const pass = recognitionPass(
    options,
    async () => ({ text: q, fireRedText: original }),
    false,
    () => '',
  )
  const first = await pass.choose(samples, s)
  const result = confirmMeetingText(pass, first, s, q, '')
  assert.equal(result.text, original)
  assert.deepEqual(result.review, { reason: '「青百套」附近数字待复核', alternativeText: '' })
})

test('补回吞掉的量词需要原音候选、三个独立读法和前后原词，保留原文与数字', async () => {
  const raw = '收到三量货车马上卸货'
  const proof = '收到三辆货车马上卸货'
  const first = '收到三辆货车今天要全部卸货。'
  const fast = '收到三辆货车就马上卸货。'
  const pass = recognitionPass(
    options,
    async () => ({
      text: first,
      fireRedText: raw,
      fireRedQuality: { low: [], poor: false, units: [[3, '辆']] },
    }),
    false,
    () => '',
  )
  const heard = await pass.choose(samples, fast)
  const result = confirmMeetingText(pass, heard, fast, proof, '')
  assert.equal(result.text, '收到三辆货车马上卸货。')
  assert.equal(pass.summary().unitRevised, 1)
  assert.deepEqual(result.review, { reason: '数量单位待复核', alternativeText: '收到三量货车马上卸货。' })
})

test('不能替换另一个有效单位、决定、数字和错位的量词候选', async () => {
  const { restoredUnit } = await import('../server/meeting-proof.mjs')
  const f = '收到三辆货车马上卸货'
  const raw = '收到三量货车马上卸货'
  const quality = { units: [[3, '辆']] }
  const heard = [f, f, f]
  assert.equal(restoredUnit(raw, raw, quality, heard), f)
  for (const [text, info, voices] of [
    [raw, {}, heard],
    [raw, quality, [f, f, '']],
    [raw, quality, [f, f, '又多了三辆货车']],
    [raw, quality, [f, f, '收到三辆货车收到三辆']],
    [raw, quality, ['收到三辆货物', '收到三辆汽车', '收到三辆出租']],
    [raw, { units: [[4, '辆']] }, heard],
    [
      raw,
      {
        units: [
          [3, '辆'],
          [7, '人'],
        ],
      },
      heard,
    ],
    [raw, { units: [[3, '四']] }, heard],
    ['收到三台货车马上卸货', quality, heard],
    ['收到三万货车马上卸货', quality, heard],
    ['收到三不货车马上卸货', quality, heard],
    ['收到三，量货车马上卸货', quality, heard],
  ])
    assert.equal(restoredUnit(text, text.replace('，', ''), info, voices), undefined)
})

test('量词前的音节也丢失时只采用有声学和独立读法支持的完整句子', async () => {
  const { restoredCount } = await import('../server/meeting-proof.mjs')
  const result = '计划还要添一台服务器。'
  const raw = '计划还要先立排服务器'
  const proof = '计划还要天一台服务器'
  const q = { counts: [[6, '台']] }
  assert.equal(restoredCount(raw + '。', raw, q, result, proof, '计划还要去开会'), result)
  assert.equal(restoredCount(raw, raw, q, result, '计划还要去开会', proof), result)
  assert.equal(restoredCount(raw, raw, q, result, '没有支持', '没有支持'), undefined)
  for (const reject of [
    '计划还要先四排服务器',
    '计划还要先这台服务器',
    '计划还要不立牌服务器',
    '计划还要先立排显示器',
    '计划还要批一套服务器',
    '计划还要先半台服务器',
  ])
    assert.equal(restoredCount(reject, reject, q, result, proof, '收到'), undefined)
  for (const test of [
    '计划还要添一台新产品',
    '计划还要添三台服务器',
    '计划还要添一元服务器',
    '计划还要添十名服务器',
  ])
    assert.equal(restoredCount(raw, raw, q, test, proof, '收到'), undefined)
  assert.equal(restoredCount(raw, raw, { counts: [[5, '台']] }, result, proof, '收到'), undefined)
  assert.equal(restoredCount(raw, raw, q, result, proof, raw), undefined)
  assert.equal(restoredCount(raw, raw, {}, result, proof, '收到'), undefined)
})

test('漏掉人数时提供整句候选，缺少旁证不能改写原文', async () => {
  const raw = '下午到了石林同事'
  const first = '下午到了十名同事。'
  const fast = '下午到了实领同事'
  const pass = recognitionPass(
    options,
    async () => ({ text: first, fireRedText: raw, fireRedQuality: { low: [4] } }),
    false,
    () => '',
  )
  const initial = await pass.choose(samples, fast)
  const result = confirmMeetingText(pass, initial, fast, '下午到了实领同事', '')
  assert.equal(result.text, raw + '。')
  assert.deepEqual(result.review, { reason: '数量单位待复核', alternativeText: first })
  const { possibleCount } = await import('../server/meeting-proof.mjs')
  assert.equal(possibleCount(raw, first, { low: [4] }), true)
  for (const [t, r, q] of [
    [raw, first, { low: [1] }],
    [raw, first, {}],
    ['下午到了六位同事', first, { low: [4] }],
    [raw, '明天到了十名同事。', { low: [4] }],
    [raw, '下午到了十万同事。', { low: [4] }],
    ['下午到了不了同事', first, { low: [4] }],
  ])
    assert.equal(possibleCount(t, r, q), false)
})
