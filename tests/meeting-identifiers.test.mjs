import test from 'node:test'
import assert from 'node:assert/strict'
import { recognitionPass } from '../server/speech-reading.mjs'
import { confirmMeetingText } from '../server/meeting-review.mjs'
import {
  corroboratedLabel,
  verifyIdentifier,
  identifierVerb,
  restoredIdentifier,
  hintedIdentifier,
} from '../server/meeting-identifiers.mjs'

test('不能把确有的字母型号或编号直接改掉，保护数字写法、指令和词表', () => {
  const a = '新的G四五二三九七，先记录。',
    b = '新的机号是五二三九七先记录',
    f = '新的机号是52397先记录',
    p = '机号五二三九七'
  for (const values of [
    [a, b, f, 'G452397'],
    [a, b, f, ''],
    [a, b, f, p, '机号'],
    [a, b, '新的机号是51397先记录', p],
    [a, '新的机号是五一三九七先记录', f, p],
    [a.replace('先', '别'), b, f, p],
    [a.replace('G', 'GG'), b, f, p],
    [a.replace('G', 'G-'), b, f, p],
    [a.replace('G四五二三九七', 'G452397'), b, f, p],
    [a, b, '新的G四五二三九七先记录', p],
    ['周末去B七幢开会', '周末去笔尖创开会', '周末去B7幢开会', p],
  ])
    assert.equal(corroboratedLabel(...values), undefined)
})

test('仅在整句双重支持且第三路听到独立数字时恢复分机或批次标签', () => {
  const initial = '请转三七五三二零，谢谢。'
  const first = '请转分机五三二零，谢谢。'
  const han = '请转三七五三二零谢谢'
  const fast = '请转飞机5320，谢谢。'
  const proof = '请转分机五三二零谢谢'
  assert.deepEqual(verifyIdentifier(initial, first, han, fast, proof), {
    text: first,
    reason: '编号待复核',
    previous: initial,
  })
  assert.deepEqual(verifyIdentifier(initial, first, han, proof, fast), {
    text: first,
    reason: '编号待复核',
    previous: initial,
  })
  for (const weaker of ['请转375320谢谢', '请转飞机5321谢谢', '']) {
    assert.notEqual(verifyIdentifier(initial, first, han, weaker, proof)?.text, first)
  }
  assert.equal(verifyIdentifier(initial, first, han, fast, proof, '分机'), undefined)
  assert.equal(verifyIdentifier(initial, first.replace('请', '不'), han, fast, proof), undefined)
  const before = '记下来，一四是八零一五。'
  assert.equal(
    verifyIdentifier(
      before,
      '记下来批次是八零一五。',
      '记下来一四是八零一五',
      '记下来批次是8015',
      '记下来P四是八零一五',
    ).text,
    '记下来，批次是八零一五。',
  )
})

test('编号读法不一致保留原文和备选，有冲突不改字母或截短连续数字', () => {
  const initial = '请查编号是E三零二一。'
  const han = '请查编号是一三零二一'
  assert.deepEqual(verifyIdentifier(initial, initial, han, '请查编号是13021', initial), {
    text: initial,
    reason: '编号待复核',
    previous: han,
  })
  const repeated = '项目编号四零一一一。'
  const shortened = '项目编号四零一一'
  assert.equal(verifyIdentifier(repeated, shortened, '项目编号四零一一一', shortened, shortened), undefined)
  assert.equal(verifyIdentifier(shortened, repeated, shortened, repeated, repeated).text, shortened)
  assert.equal(
    verifyIdentifier(repeated, shortened + '万', '项目编号四零一一一', shortened, shortened),
    undefined,
  )
  assert.equal(verifyIdentifier(initial, initial, han + '元', han, han), undefined)
  assert.equal(verifyIdentifier('温度三五零零度', '温度八五零零度', '温度三五零零度', han, han), undefined)
  assert.equal(
    verifyIdentifier(repeated + '卡号五六七', shortened + '卡号五六七', repeated + '卡号五六七', han, han),
    undefined,
  )
})

test('实时与会后共用的复核接口保留报号分歧以及改动前的整句', async () => {
  const read = async () => ({ text: '麻烦转分机五三二零，谢谢。', fireRedText: '麻烦转三七五三二零谢谢' })
  const fast = '麻烦转飞机5320谢谢'
  const proof = '麻烦转分机五三二零谢谢'
  const pass = recognitionPass(
    { language: 'zh', review: true, precision: true, fireRed: true },
    read,
    false,
    () => proof,
  )
  const given = await pass.choose(new Int16Array(64000), fast)
  assert.equal(given, '麻烦转三七五三二零，谢谢。')
  const result = confirmMeetingText(pass, given, fast, proof, '')
  assert.equal(result.text, '麻烦转分机五三二零，谢谢。')
  assert.deepEqual(result.review, { reason: '编号待复核', alternativeText: given })
  assert.equal(pass.summary().codeRevised, 1)
})

test('仅在明确报号且另有整组证据时改动一个字母位，数字尾串和原读法完整保留', () => {
  const a = '请按这个工号是一二三三四，先等一等。'
  const b = '请核实工号是 E二三三四先别动'
  const vote = '请核实工号是E2334'
  const alt = '请按这个工号是E二三三四，先等一等。'
  assert.deepEqual(verifyIdentifier(a, a, b, vote, '语音不清'), {
    text: alt,
    previous: a,
    reason: '编号待复核',
  })
  assert.deepEqual(verifyIdentifier(alt, alt, a, '这里的工号是12334', a), {
    text: a,
    previous: alt,
    reason: '编号待复核',
  })
  for (const other of ['工号是12334', '工号是B2334'])
    assert.notEqual(verifyIdentifier(a, a, b, vote, other)?.text, alt)
  for (const fail of ['E23345', '百分之十', 'E2334和A0001', 'E2234', 'BE2334', 'E2.334', 'E2、334'])
    assert.notEqual(verifyIdentifier(a, a, b, fail, '收到')?.text, alt)
  assert.equal(verifyIdentifier(a, a, b, vote, a, 'E2334'), undefined)
  const split = '工号是一二三，三四'
  assert.notEqual(verifyIdentifier(split, split, '工号是E二三三四', vote, '收到')?.text, '工号是E二三，三四')
})

test('无关的会议术语不关闭编号核验，含数字、型号或本句读法的词表仍需避让', () => {
  const before = '请转三七五三二零，谢谢。'
  const expected = '请转分机五三二零，谢谢。'
  const readings = [before, expected, '请转三七五三二零谢谢', '请转飞机5320，谢谢。', '请转分机五三二零谢谢']
  const short = [
    '新的G四五二三九七，先记录。',
    '新的机号是五二三九七先记录',
    '新的机号是52397先记录',
    '机号五二三九七',
  ]
  const unrelated = '陈经理、采购合同、SoulStack'
  assert.deepEqual(verifyIdentifier(...readings, unrelated), {
    text: expected,
    reason: '编号待复核',
    previous: before,
  })
  assert.ok(corroboratedLabel(...short, unrelated))
  assert.equal(corroboratedLabel(...short, unrelated), corroboratedLabel(...short))
  for (const term of ['订单A7', '五号楼', 'Y４', '分机', '飞机', '陈经理、谢谢', '零售']) {
    assert.equal(verifyIdentifier(...readings, term), undefined, term)
  }
  for (const term of ['G452397', '机号', '先记录', 'Ａ５', '一号门'])
    assert.equal(corroboratedLabel(...short, term), undefined, term)
})

test('词表里的人名可能覆盖两位编号时，只提示有声学依据的冲突，不补猜数字', () => {
  const first = '仓库边号是林珊。'
  const heard = ['仓库编号是铃声', '仓库编号是0山。', '仓库编号是灵山']
  assert.deepEqual(hintedIdentifier(first, '由总、林珊', heard), {
    text: first,
    phrase: '林珊',
    reason: '编号待复核',
  })
  assert.equal(hintedIdentifier(first, '速记', heard), undefined)
  assert.equal(hintedIdentifier(first, '林珊', heard.slice(1, 2)), undefined)
  assert.equal(
    hintedIdentifier(first, '林珊', ['仓库编号是林珊', '仓库编号是铃声', '仓库编号是灵山']),
    undefined,
  )
  assert.equal(
    hintedIdentifier('请把分机号给林珊。', '林珊', [
      '请把分机号给零三',
      '请把分机号给灵山',
      '请把分机号给林珊',
    ]),
    undefined,
  )
  assert.equal(
    hintedIdentifier('确认房间号的是林珊。', '林珊', [
      '确认房间号的是零三',
      '确认房间号的是03',
      '确认房间号的是灵山',
    ]),
    undefined,
  )
  assert.equal(
    hintedIdentifier('客户编号是林珊，林珊还没回复。', '林珊', [
      '客户编号是零三林珊还没回复',
      '客户编号是03林珊还没回复',
    ]),
    undefined,
  )
  assert.equal(
    hintedIdentifier('转告林珊，工号是七五。', '林珊', ['转告林珊工号是75', '转告灵山工号是75']),
    undefined,
  )
  assert.equal(hintedIdentifier('发给林珊吧', '林珊', ['发给零三吧', '发给03吧']), undefined)
  assert.equal(hintedIdentifier('工号是林珊。', '林珊', ['工号是一号', '工号是你好']), undefined)
})
test('两个无提示的完整读法都明确听到同一编号时才提供备选，保留主文本和前导零', () => {
  const text = '请记住分机号林珊，谢谢。'
  const readings = ['请记住分机号零三谢谢', '请记住分机号03，谢谢。', '请记住分机号灵山谢谢']
  assert.deepEqual(hintedIdentifier(text, '林珊', readings), {
    text,
    previous: '请记住分机号零三，谢谢。',
    reason: '编号待复核',
  })
  const changed = readings.slice()
  for (const newer of [
    '请记住分机号04，谢谢。',
    '请记住分机号0.3，谢谢。',
    '请记住分机号0，3，谢谢。',
    '别记住分机号03，谢谢。',
  ]) {
    changed[1] = newer
    assert.ok(!hintedIdentifier(text, '林珊', changed)?.previous, newer)
  }
  assert.ok(!hintedIdentifier(text, '林珊', [...readings.slice(0, 2), '请记住分机号04谢谢'])?.previous)
  assert.ok(!hintedIdentifier(text, '林珊', [...readings.slice(0, 2), text])?.previous)
  assert.equal(hintedIdentifier('货号是七色。', '七色', ['货号是74', '货号是七四']), undefined)
})

test('词表里的短编号冲突送达校对栏，显式替换、预览及关闭复核时保留用户选择', async () => {
  const hear = async (fast, proof, overrides = {}) => {
    const options = {
      precision: true,
      review: true,
      language: 'zh-en',
      fireRed: true,
      terms: '林珊、采购合同',
      ...overrides,
    }
    const pass = recognitionPass(
      options,
      async () => ({ text: '仓库编号是林珊。', fireRedText: '仓库编号是灵山' }),
      false,
      () => proof,
    )
    const text = await pass.choose(new Int16Array(35000), fast)
    return confirmMeetingText(pass, text, fast, proof, options.terms)
  }
  const fast = '仓库编号是0山。',
    proof = '仓库编号是铃声'
  const result = await hear(fast, proof)
  assert.equal(result.text, '仓库编号是林珊。')
  assert.deepEqual(result.review, { reason: '「林珊」附近编号待复核', alternativeText: '' })
  const pair = await hear('仓库编号是03。', '仓库编号是零三')
  assert.equal(pair.text, result.text)
  assert.deepEqual(pair.review, { reason: '编号待复核', alternativeText: '仓库编号是03。' })
  for (const override of [{ terms: '灵山=林珊' }, { preview: true }, { review: false }]) {
    const r = await hear(fast, proof, override)
    assert.equal(r.text, result.text)
    assert.ok(!r.review)
  }
})
test('短编号丢成普通词时要求两个完整读数和原位置上的编号标记', () => {
  const base = ['请记住分机号名是。', '请记住飞机号零四。', '请记住分机号人士。', '请记住分机号零四']
  assert.equal(restoredIdentifier(...base), '请记住分机号零四。')
  assert.equal(restoredIdentifier(...base, '项目组、北辰'), '请记住分机号零四。')
  assert.equal(
    restoredIdentifier('我报的工号为刘思。', '我报的工号为六四。', '我报的工号为64', '我报的工号为六四'),
    '我报的工号为六四。',
  )
  assert.equal(
    restoredIdentifier(
      '前台说，分机号林珊林。',
      '前台说分机号零三零',
      '前台说分机号030。',
      '前台说分机号灵山林',
    ),
    '前台说，分机号零三零。',
  )
  for (const reject of [
    [base[0], base[1], base[2], ''],
    [base[0], base[1], base[2], '请记住分机号名是'],
    [base[0], base[1], '请记住分机号05', base[3]],
    [base[0], base[1], '请记住分机号004', base[3]],
    [base[0], base[1], base[2], '请记住分机号0，4'],
    [base[0], base[1], base[2], '请记住分机号0.4'],
    [base[0], base[1], base[2], '请记住分机号零四五'],
    [base[0], base[1], base[2], '别记住分机号零四'],
    [base[0], base[1], base[2], '请记住宅机号零四'],
    [base[0], base[1], base[2], '请记住分机号零四', '名是'],
    [base[0], base[1], base[2], '请记住分机号零四', '零四'],
    ['别记住分机号名是。', ...base.slice(1)],
    ['请记住分机号四七。', ...base.slice(1)],
    ['请记住分机号不是。', ...base.slice(1)],
    ['请记住分机号，名，是。', ...base.slice(1)],
    ['会议室里的林珊。', '会议室里的零三。', '会议室里的03', '会议室里的零三'],
    ['请把分机号交给林珊。', '请把分机号交给零三。', '请把分机号交给03', '请把分机号交给零三'],
    ['这是工号林珊元。', '这是工号零三元。', '这是工号03元', '这是工号零三元'],
    ['房间号林珊。', '房间号零三。', '房间号03', '房间号04'],
    ['房间号是林珊。', '房间号是零三。', '房间号是03', '房间号是零三', '林珊、采购'],
  ])
    assert.equal(restoredIdentifier(...reject), undefined, JSON.stringify(reject))
})
test('短编号恢复后原句保留在校对栏，显式纠错及临时字幕不动', async () => {
  const trial = async (more) => {
    const options = { precision: true, review: true, language: 'zh-en', fireRed: true, ...more }
    const pass = recognitionPass(
      options,
      async () => ({ text: '请记住飞机号零四。', fireRedText: '请记住分机号名是' }),
      false,
      () => '请记住分机号零四',
    )
    const fast = '请记住分机号人士。'
    const text = await pass.choose(new Int16Array(42000), fast)
    return confirmMeetingText(pass, text, fast, '请记住分机号零四', options.terms)
  }
  const result = await trial({})
  assert.equal(result.text, '请记住分机号零四。')
  assert.equal(result.review.reason, '编号待复核')
  assert.equal(result.review.alternativeText, '请记住分机号名是。')
  for (const opt of [{ preview: true }, { review: false }, { terms: '名是=铭仕' }]) {
    const x = await trial(opt)
    assert.equal(x.text, '请记住分机号名是。')
    assert.ok(!x.review)
  }
})
test('两位读数不能越过小数点、分隔符或已有的另一个读数', () => {
  const word = '分机号林依。'
  for (const proof of [
    '分机号0.1',
    '分机号0.2',
    '分机号0，2',
    '分机号0比2',
    '分机号02',
    '分机号零一三',
    '分机号零点二',
    '分机号0-1',
    '分机号0:1',
  ]) {
    assert.equal(restoredIdentifier(word, '分机号零一。', '分机号01', proof), undefined, proof)
  }
  assert.equal(restoredIdentifier(word, '无机号零一。', '分机号01', '分机号零一'), undefined)
  assert.equal(
    restoredIdentifier(
      '分机号刘思，房间号零五。',
      '分机号六四，房间号零五。',
      '分机号64房间号05',
      '分机号六四房间号零五',
    ),
    undefined,
  )
})
test('编号前的「十」只有两路逐字确认「是」和完整的编号才更正', () => {
  const text = '一楼的分机号十六四，请记下来。'
  const a = '一楼的分机号是六四请记下来'
  const b = '一楼的分机号是64，请记下来。'
  const result = '一楼的分机号是六四，请记下来。'
  assert.equal(identifierVerb(text, [a, b, text]), result)
  assert.equal(identifierVerb(text, [text, a, b], '采购单'), result)
  for (const z of [
    [text, [text, text, b]],
    [text, [a, b, '一楼的分机号是67，请记下来。']],
    [text, [a, b.replace('64', '6.4'), text]],
    [text, [a, b.replace('64', '6，4'), text]],
    [text, [a, b.replace('64', '640'), text]],
    [text, [a, b.replace('记', '写'), text]],
    [text.replace('六四', '六，四'), [a, b, text]],
    [text, [a, b, text], '分机号'],
    ['房间号十四。', ['房间号是四', '房间号是4', '房间号是四']],
    ['货号十六四元。', ['货号是六四元', '货号是64元', '货号是六四元']],
    ['订单号十六、四。', ['订单号是六四', '订单号是64', '订单号是六四']],
    ['房间号十六四，未确认。', ['房间号是六四，已确认', '房间号是64，已确认', '房间号是六四，已确认']],
  ])
    assert.equal(identifierVerb(...z), undefined, JSON.stringify(z))
})

test('已有整句和第二次同源识别不能单独改动编号、主语或保留字', async () => {
  const trials = [
    ['货物的位号是我溪', '包裹的尾号是五七', '包裹的尾号是5期', '货物的尾号是午期'],
    ['小李的工号是留意', '小吴的工号是六一', '小李的工号是刘一', '小李的工号是留意'],
    ['分机号信息', '分机号一七', '分机号信息', '分机号新机'],
    ['工号是失效', '工号是四七', '工号是私期', '工号是失效'],
    ['工号是无效', '工号是五一', '工号是五一', '工号是五一'],
    ['请按分机号，留意', '请按分机号六一', '请按分机号六一', '请按分机号留意'],
    ['前台编号是临时', '前台编号是零四', '前台编号是04', '前台编号是负零四'],
    ['号码是路易', '号码是六一', '号码是61', '号码是六十一'],
    ['前台分机号是门牌', '前台分机号是零三', '前台分机号是03', '前台分机号是03元'],
    ['前台分机号是门牌', '前台分机号是零三', '前台分机号是03', '前台分机号是03.2'],
    ['请核对订单号是零时', '请核对订单号是零四', '请核对订单号是04', '请核对订单号是A04'],
    ['这份代码是开源的', '这份代码是三五四', '这份代码是开源的', '这份代码是开源的'],
    ['整理室的工号是林珊', '整理室的工号是03', '整理室的工号是03', '整理室的工号是03', '林珊'],
  ]
  const changed = []
  for (const [raw, first, fast, proof, terms = ''] of trials) {
    const options = { precision: true, review: true, language: 'zh-en', terms, fireRed: true }
    const pass = recognitionPass(
      options,
      async () => ({ text: first, fireRedText: raw }),
      false,
      () => proof,
    )
    const text = await pass.choose(new Int16Array(48000), fast)
    const chosen = confirmMeetingText(pass, text, fast, proof, terms)
    if (chosen.text !== text) changed.push([raw, chosen.text])
  }
  assert.deepEqual(changed, [])
})
test('两路完整的短编号有相同的前后文，主语、编号的写法及前导零保留', () => {
  const text = '前台转分机号林柒。'
  const other = '前台转飞机号零七。'
  const fast = '前台转分机号灵气。'
  const proof = '前台转飞机号07'
  assert.equal(restoredIdentifier(text, other, fast, proof), '前台转分机号零七。')
  assert.equal(restoredIdentifier(text, other, proof, fast), '前台转分机号零七。')
  for (const args of [
    [text, other, fast, '前台转飞机号17'],
    [text, other, fast, '前台转飞机号007'],
    [text, other, fast, '前台转飞机号0.7'],
    [text, other, fast, '前台转飞机号07元'],
    [text, other, '前台转飞机号零七。', proof],
    [text, other, '前台转分机号，记成07', proof],
    [text, other, '前台转分机号A07。', proof],
    [text, other, fast.replace('前台', '柜台'), proof],
    [text, other.replace('前台', '平台'), fast, proof],
    [text, other, fast, proof, '林柒'],
    [text, other, fast, proof, '零七'],
    ['前台的联系人是林柒。', '前台的联系人是零七。', '前台的联系人是07。', '前台的联系人是零七'],
    ['前台转分机号留意。', '前台转分机号负六一。', '前台转分机号61。', '前台转分机号六一'],
  ])
    assert.equal(restoredIdentifier(...args), undefined, JSON.stringify(args))
})
test('称呼后面出现短数字只提醒回听，不替人猜姓名，不覆盖明确的手动纠错', async () => {
  const run = async (text, terms = '') => {
    const pass = recognitionPass(
      { precision: true, language: 'zh-en', fireRed: true, review: true, terms },
      async () => ({ text, fireRedText: text.replace(/[^\p{L}\p{N}]/gu, '') }),
      false,
      () => text,
    )
    const initial = await pass.choose(new Int16Array(60000), text)
    const result = confirmMeetingText(pass, initial, text, text, terms)
    assert.equal(result.text, text)
    return result.review
  }
  for (const [text, terms, value] of [
    ['仓库的联系人是零五。', '', '零五'],
    ['收件人叫二三，稍后联系。', '', '二三'],
    ['这次对接的同事是零零。', '', '零零'],
    ['请把号码发给零一。', '凌依', '零一'],
    ['今天的负责人是０３。', '例会', '０３'],
    ['核对分机号的是零七，请确认。', '林琪', '零七'],
  ]) {
    const test = await run(text, terms)
    assert.deepEqual(test, { reason: '「' + value + '」附近人名或编号待复核', alternativeText: '' }, text)
  }
  for (const [text, terms] of [
    ['仓库的联系人是林琪。', '林琪'],
    ['仓库的编号是零五。', '林五'],
    ['收件人的工号是零七。', '林琪'],
    ['收件人是零三。', '零三=林珊'],
    ['经理是八零后。'],
    ['交给03组处理。', '零元'],
    ['把材料发给一二。'],
    ['转给12345。', '王丽'],
    ['联系人是01:23出现的。'],
    ['今天值班的同事是二十六位。'],
    ['核对房间号的是零七号。', '林琪'],
    ['发给2024年入职的同事。', '实习生'],
    ['请报一下你的分机号。'],
  ])
    assert.ok(!(await run(text, terms)), text)
  // Removing punctuation in the independent reading creates 125 instead of 12.5.
  assert.equal((await run('负责人是12.5万元吗。'))?.reason, '数字待复核')
})
