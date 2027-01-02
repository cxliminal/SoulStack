import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewMeetingText } from '../server/meeting-review.mjs'

test('疑似漏掉否定词时，只显示独立复听建议，保留原句语气和标点', () => {
  for (const [text, other, expected] of [
    ['这次批准。', '这次不批准', '这次不批准。'],
    ['今天，不能发货！', '今天能发货', '今天，能发货！'],
    ['没有确认。', '确认', '确认。'],
    ['会上说，暂时发货。', '会上说暂时别发货', '会上说，暂时别发货。'],
  ]) {
    assert.deepEqual(reviewMeetingText(text, other), { reason: '否定词待复核', alternativeText: expected })
  }
  assert.equal(reviewMeetingText('今天可以发货', '明天不能发货'), null)
  assert.equal(reviewMeetingText('不能调整', '不能调整'), null)
  assert.equal(reviewMeetingText('没问题', '都可以'), null)
})

test('只提示明确填写且被独立引擎听到的相近术语，保护数字和同名歧义', () => {
  const text = '会后发给庄老师，预算改成八万元。'
  const other = '会后发给张老师预算改成八万元'
  assert.deepEqual(reviewMeetingText(text, other, '张老师\n项目会议'), {
    reason: '术语待复核',
    alternativeText: '会后发给张老师，预算改成八万元。',
  })
  for (const [primary, proof, words] of [
    [text, other, '会议纪要'],
    [text, '发给周老师', '张老师'],
    [text, other, '庄老师\n张老师'],
    ['测试一组', '测试二组', '测试二组'],
    ['张工', '王工', '王工'],
    ['建议尽快发布', '最好不要发布', '立即发布'],
  ])
    assert.equal(reviewMeetingText(primary, proof, words), null)
})

test('保留数字交叉复核规则，不能动数字以外的词', () => {
  assert.deepEqual(reviewMeetingText('上午三点交付。', '明天上午十点送货'), {
    reason: '数字待复核',
    alternativeText: '上午10点交付。',
  })
})

test('对照两遍中文精听，含型号和数字的否定词也标出，不能替换其他内容', () => {
  assert.deepEqual(reviewMeetingText('周五交付 12 台。', '周五交付12台', '', ['周五不交付12台']), {
    reason: '否定词待复核',
    alternativeText: '周五不交付 12 台。',
  })
  assert.deepEqual(reviewMeetingText('先不要更新 API。', '先更新API'), {
    reason: '否定词待复核',
    alternativeText: '先更新 API。',
  })
  assert.equal(reviewMeetingText('周五交付12台。', '周五不交付20台')?.reason, '数字待复核')
  assert.equal(reviewMeetingText('客户收到12台。', '', '', ['项目不交付12台']), null)
})

test('金额小数、千分位和百分比按整个数值复核，不截断小数或改掉单位', () => {
  for (const [text, proof, expected] of [
    ['上限 3.5 万元。', '上限四点五万元', '上限 4.5 万元。'],
    ['合计 1,250 元。', '合计一千两百六十元', '合计 1260 元。'],
    ['增长率 12.5%。', '增长率百分之十二点八', '增长率 12.8%。'],
    ['下午三点五分。', '下午四点五分', '下午4点五分。'],
  ])
    assert.deepEqual(reviewMeetingText(text, proof), { reason: '数字待复核', alternativeText: expected })
  for (const [text, proof] of [
    ['上限 3.50 万元。', '上限三点五万元'],
    ['进度 15％。', '进度百分之十五'],
    ['合计 1,250 元。', '合计一千两百五十元'],
    ['上午 10 点 15 分到。', '上午十点十五分到'],
  ])
    assert.equal(reviewMeetingText(text, proof), null)
})

test('付款同音词只能提示确认，不代替发言人选择含义或生成替换建议', () => {
  for (const text of ['收到订金一千元。', '定金明天付。']) {
    assert.deepEqual(reviewMeetingText(text, text), {
      reason: '同音词待核对（定金 / 订金）',
      alternativeText: '',
    })
  }
  assert.equal(reviewMeetingText('下周确定金额。', '下周确定金额'), null)
})

test('复核时区分时刻、分钟数和分数，保留数字时间的两位格式', async () => {
  const { compareNumbers, measuredQuantities } = await import('../shared/speech-numbers.mjs')
  assert.equal(compareNumbers('周一 09:05 到。', '星期一九点零五分到'), '')
  assert.equal(compareNumbers('周一 09:05 到。', '周一八点七分到'), '周一 08:07 到。')
  assert.equal(compareNumbers('改为下午三点半。', '改为下午三点十五分'), '改为下午三点15分。')
  assert.equal(compareNumbers('十点十五分开始。', '10：30 开始'), '十点30分开始。')
  assert.equal(compareNumbers('上午 10:30 开始。', '今天考了九十分'), '')
  assert.equal(compareNumbers('上午 10:30 开始。', '上午十点九十分开始'), '')
  assert.equal(compareNumbers('开始比例是 1:2。', '一点十二分'), '')
  assert.deepEqual(measuredQuantities('周一 09:05 到，周五 10:30 走'), [
    'weekday=1',
    '点=9',
    '分=5',
    'weekday=5',
    '点=10',
    '分=30',
  ])
})

test('时刻的小时和分钟必须对应，不能拼出两遍都没有听到的时间', async () => {
  const { compareNumbers } = await import('../shared/speech-numbers.mjs')
  for (const [a, b, suggestion] of [
    ['明天三点半开会。', '明天四点开会', '明天四点开会。'],
    ['上午九点见。', '上午九点半见', '上午九点半见。'],
    ['上午 09:30 见。', '上午九点见', '上午 九点 见。'],
    ['先九点半再十点。', '先九点再十点十五分', '先九点再十点十五分。'],
    ['先九点再十点半。', '先九点半再十点', '先九点半再十点。'],
    ['上午九点见。', '上午09:00见', ''],
    ['上午九点见。', '上午九点，十分钟结束', ''],
    ['会议定在九点半和十点。', '今天九点十五分', ''],
  ])
    assert.equal(compareNumbers(a, b), suggestion)
})

test('金额经过万、亿的复合写法以完整数值核对，不能把改动接到原金额后面', async () => {
  const { compareNumbers, measuredQuantities } = await import('../shared/speech-numbers.mjs')
  assert.equal(compareNumbers('剩下一万零五百元。', '剩下10500元'), '')
  assert.equal(compareNumbers('剩下一万零五百元。', '剩下11500元'), '剩下11500元。')
  assert.equal(
    compareNumbers('首款三万八千元，尾款六千元。', '首款三万五千元尾款五千元'),
    '首款35000元，尾款5000元。',
  )
  assert.deepEqual(measuredQuantities('一亿两千三百万零七十元、十万零五百件'), ['元=123000070', '件=100500'])
  assert.equal(compareNumbers('预计 25.3 小时。', '预计24.2小时'), '预计 24.2 小时。')
  assert.equal(compareNumbers('原料三点五公斤。', '原料四点八公斤'), '原料4.8公斤。')
  assert.equal(compareNumbers('请领八台。', '请领八套'), '')
  assert.equal(compareNumbers('价格是一万五元。', '价格是一万五千元'), '')
})

test('两遍听到的数值相同但单位不同，仅提示核对，不自动推荐跨单位替换', () => {
  assert.deepEqual(reviewMeetingText('先交付十二件设备。', '先交付十二台设备'), {
    reason: '数量单位待复核',
    alternativeText: '',
  })
  assert.equal(reviewMeetingText('周五交付十二件。', '星期五交付12件'), null)
  assert.equal(reviewMeetingText('明天开会五分钟。', '上周有五人参加'), null)
})

test('首款和尾款使用不同量级时不能按相同单位跨位置调换数字', async () => {
  const { compareNumbers } = await import('../shared/speech-numbers.mjs')
  for (const [a, b] of [
    ['首款五万元，余款三千元。', '首款六千元，余款四万元'],
    ['首款五万元，余款三千元。', '首款六千元，余款三千元'],
    ['退款三万五千元。', '退款十万元'],
    ['预计进货十五件。', '预计进货五十套'],
  ]) {
    assert.equal(compareNumbers(a, b), '')
    assert.deepEqual(reviewMeetingText(a, b), { reason: '数量单位待复核', alternativeText: '' })
  }
  assert.equal(reviewMeetingText('退款 1.5 万元。', '退款一万五千元'), null)
  assert.equal(reviewMeetingText('预算十一万元。', '预算110000元'), null)
})

test('上午和下午有分歧，不能只从另一遍提取数字错配时段', async () => {
  const { compareNumbers } = await import('../shared/speech-numbers.mjs')
  for (const [a, b] of [
    ['上午九点半开会。', '下午九点半开会'],
    ['上午九点半开会。', '下午三点开会'],
  ]) {
    assert.equal(compareNumbers(a, b), '')
    assert.deepEqual(reviewMeetingText(a, b), { reason: '时间待复核', alternativeText: '' })
  }
  assert.equal(compareNumbers('九点半开会。', '九点过十五分钟开会'), '')
})

test('口语中的约数、语气词和不成数的口误不会成为复核数字', async () => {
  const { compareNumbers, measuredQuantities } = await import('../shared/speech-numbers.mjs')
  for (const phrase of [
    '两三辆车',
    '三四台设备',
    '五六点过来',
    '晚一点儿',
    '大家到一块儿',
    '同一分类的商品',
    '一一一点半',
    '一一一点',
    '总共十四百件',
    '补贴十七千元',
    '三百百元',
    '三十五号',
    '二十月',
  ])
    assert.deepEqual(measuredQuantities(phrase), [], phrase)
  assert.equal(compareNumbers('一块儿去，预算三元。', '预算四元'), '一块儿去，预算4元。')
  assert.equal(compareNumbers('付七千元。', '付十七千元'), '')
  assert.deepEqual(measuredQuantities('一块钱一斤，下午一点到，二零二六年十二月三十一号。'), [
    '元=1',
    '斤=1',
    '点=1',
    '年=2026',
    '月=12',
    '日=31',
  ])
  assert.deepEqual(measuredQuantities('剩余五千六百零二元，订购二十三台，质量提升百分之三点五。'), [
    '元=5602',
    '台=23',
    '%=3.5',
  ])
})

test('口语重复、程度和区域词不会被复核当成钱、数量或会议时间', async () => {
  const { compareNumbers, measuredQuantities } = await import('../shared/speech-numbers.mjs')
  assert.deepEqual(measuredQuantities('一一件事，一一一个都没有。这一块稍微大一点，近一点点。'), [])
  assert.equal(compareNumbers('先做一件，下午一点交付。', '先做一一件稍微早一点交付'), '')
  assert.deepEqual(measuredQuantities('先做十一件，11个都要。下午一点都可以，这一块钱记账。'), [
    '件=11',
    '个=11',
    '点=1',
    '元=1',
  ])
  assert.deepEqual(measuredQuantities('二零二二年十二月二十二号。'), ['年=2022', '月=12', '日=22'])
})

test('同一原句的许可、拒绝和中止等决定有冲突时提示回听，其他句子的决定不触发', () => {
  for (const [a, b] of [
    ['财务同意延期。', '财务拒绝延期'],
    ['会议批准申请。', '会议驳回申请'],
    ['明天继续供货。', '明天暂停供货'],
  ])
    assert.deepEqual(reviewMeetingText(a, b), { reason: '关键词待复核', alternativeText: b })
  assert.equal(reviewMeetingText('财务同意延期。', '对方拒绝跟进'), null)
  assert.equal(reviewMeetingText('昨天已经同意。', '昨天已经'), null)
})

test('确数与约数对不上时提示回听，不能把几十误读成十，也不猜一个精确数', async () => {
  const { measuredQuantities } = await import('../shared/speech-numbers.mjs')
  for (const [a, b] of [
    ['公司经营十几年后搬迁。', '这家公司经营十九年后搬迁'],
    ['现场有几十人。', '现场有七十人'],
    ['这次采购三十多台。', '这次采购三十五台'],
    ['还是要几百万元。', '还是要七百万元'],
    ['准备十来件样品。', '准备十二件样品'],
    ['准备几百份材料。', '准备七百份材料'],
  ]) {
    assert.deepEqual(measuredQuantities(a), [])
    for (const [text, proof] of [
      [a, b],
      [b, a],
    ])
      assert.deepEqual(reviewMeetingText(text, proof), { reason: '数字待复核', alternativeText: '' })
  }
  assert.equal(reviewMeetingText('现场有几十个人', '现场有几十个人'), null)
  assert.equal(reviewMeetingText('已经住了十几年', '项目计划五年'), null)
  assert.equal(reviewMeetingText('哪个团队有几个人', '这个团队有七个人'), null)
})

test('列举和程度词中的点不能挤占真正的交付时间', async () => {
  const { compareNumbers, measuredQuantities } = await import('../shared/speech-numbers.mjs')
  for (const words of [
    '第一点，第二点',
    '多弄一点，少说一点，再留一点时间',
    '讲详细一点',
    '今天一点也不贵',
    '再往前一点',
  ]) {
    assert.deepEqual(measuredQuantities(words), [])
  }
  assert.deepEqual(measuredQuantities('第一点，多用一点，下午一点交。'), ['点=1'])
  assert.equal(compareNumbers('多用一点，下午三点交。', '多用点下午五点交'), '多用一点，下午5点交。')
  assert.equal(compareNumbers('第一点是验收。', '第二点是验收。'), '')
  assert.deepEqual(measuredQuantities('下午一点都可以，或者一点半。'), ['点=1', '点=1', '分=30'])
})

test('同一时刻的十二和二十四小时写法不算冲突，时段不同也不能拼在一起', async () => {
  const { compareNumbers } = await import('../shared/speech-numbers.mjs')
  for (const [left, right, mismatch] of [
    ['下午三点半开会。', '15:30开会', false],
    ['十四点零五分开会。', '下午两点零五分开会', false],
    ['晚上八点见。', '20:00见', false],
    ['凌晨十二点出发。', '00:00出发', false],
    ['开会定在下午一点。', '开会定在十三点', false],
    ['下午两点开会。', '14:30开会', true],
    ['晚上八点半开会。', '19:30开会', true],
    ['上午九点半到。', '21:30到', true],
    ['晚上八点半见。', '08:30见', true],
    ['下午一点试车。', '上午一点试车', true],
  ]) {
    for (const [a, b] of [
      [left, right],
      [right, left],
    ]) {
      assert.equal(compareNumbers(a, b), '', a)
      assert.deepEqual(
        reviewMeetingText(a, b),
        mismatch ? { reason: '时间待复核', alternativeText: '' } : null,
        a,
      )
    }
  }
  assert.equal(compareNumbers('下午三点半，交付七台。', '15:30，交付六台'), '下午三点半，交付6台。')
})

test('一块表示同行或协作时不能套用价格，真正的金额仍独立校验', async () => {
  const { compareNumbers, measuredQuantities } = await import('../shared/speech-numbers.mjs')
  for (const words of ['大家都一块研究', '明天一块去', '可以一块讨论', '跟他一块来', '我们一块儿走']) {
    assert.deepEqual(measuredQuantities(words), [])
    assert.equal(compareNumbers(words, '成本两元'), '')
  }
  assert.equal(
    compareNumbers('大家都一块去，费用三元。', '大家都一块儿去，费用五元'),
    '大家都一块去，费用5元。',
  )
  assert.deepEqual(measuredQuantities('我们都一块人民币，每人一块五毛。'), ['元=1', '元=1'])
  assert.deepEqual(measuredQuantities('运费一块，押金一块钱，每人都一块钱。'), ['元=1', '元=1', '元=1'])
})

test('三种读法在相同短语内分歧，只提示回听有争议的星期，不给出猜测的日期', async () => {
  const { disputedWeekday, confirmMeetingText } = await import('../server/meeting-review.mjs')
  const now = '客户选了周四周五来培训，第二批改成礼拜六到场签到。'
  const fast = '客户选了周四周五来培训，第二批改成周日到场签到。'
  const elsewhere = '客户选了周四周五来培训，第二批改成提前到场签到。'
  const pass = { confirm: (text) => ({ text }), readings: () => [elsewhere, now] }
  assert.equal(disputedWeekday(now, fast, [elsewhere, now]), '礼拜六')
  assert.deepEqual(confirmMeetingText(pass, now, fast, '', ''), {
    text: now,
    review: { reason: '「礼拜六」时间待复核', alternativeText: '' },
  })
  assert.equal(disputedWeekday(now, fast, [now, fast]), undefined)
  for (const other of ['周六', '星期六', '星期６', '周6']) {
    assert.equal(disputedWeekday(now, fast.replace('周日', other), [elsewhere]), undefined)
    assert.equal(disputedWeekday(now, fast, [elsewhere, now.replace('礼拜六', other)]), undefined)
  }
  for (const v of [
    fast.replace('第二批', '第三批'),
    fast.replace('签到', '签约'),
    fast.replace('周日', '星期天和星期二'),
    fast.replace('周四', '周二'),
    fast.replace('周日', '提前'),
    fast + '第二批改成其他时间。',
    '',
  ])
    assert.equal(disputedWeekday(now, v, [elsewhere]), undefined, v)
  assert.equal(
    disputedWeekday('大家准备本周23号开会', '大家准备本周13号开会', ['大家准备今天3号开会']),
    undefined,
  )
  const low = '周日见'
  assert.equal(disputedWeekday(low, '周二见', ['今天见']), undefined)
  const ref = '这个星期天可以过来'
  assert.equal(disputedWeekday(ref, '这个星期日可以过来', ['这个人可以过来']), undefined)
})

test('星期异写不会互相覆盖，七天的前后文逐一对照，重复日程不影响定位', async () => {
  const { disputedWeekday } = await import('../server/meeting-review.mjs')
  const line = (name) => '周一已经通知，今天约定' + name + '完成交割。'
  const match = '一二三四五六日'
  for (const style of ['星期', '礼拜', '周'])
    for (let i = 0; i < 7; i++)
      for (let j = 0; j < 7; j++) {
        const original = style + match[i]
        const other = j === 6 ? '礼拜天' : '周' + (j + 1)
        assert.equal(
          disputedWeekday(line(original), line(other), [line('尽快')]),
          i === j ? undefined : original,
        )
      }
})

test('零件表示物品时不作为零件数参与比对，带明确零值的计数仍保留', async () => {
  const { measuredQuantities, compareNumbers } = await import('../shared/speech-numbers.mjs')
  for (const [input, expected] of [
    ['明天把这批零件运到车间。', []],
    ['一共运走两件备用零件。', ['件=2']],
    ['两吨零件，另外三件样品。', ['吨=2', '件=3']],
    ['零件库存为零件，系统显示0件。', ['件=0', '件=0']],
    ['损坏零件三十件，退回 0 件。', ['件=30', '件=0']],
    ['本月丢失零件，发货十件。', ['件=10']],
    ['本月退货为零件，赔偿零元。', ['件=0', '元=0']],
  ])
    assert.deepEqual(measuredQuantities(input), expected, input)
  assert.equal(compareNumbers('仓库有零件，另外要三件。', '仓库有零件另外要五件'), '仓库有零件，另外要5件。')
})

test('多处金额、件数或星期被听成普通词时只标记回听，决不补金额或改日期', async () => {
  const { confirmMeetingText } = await import('../server/meeting-review.mjs')
  for (const [text, direct, fast, independent, reason] of [
    [
      '预付款单位是万元，尾款是千元。',
      '预付款单位十万元，尾款十千元。',
      '预付款单位10万元，尾款1000元。',
      '预付款单位十万元尾款十千元',
      '数字待复核',
    ],
    [
      '首款是千元，中款是万元。',
      '首款四千元中款四万元',
      '首款4000元中款4万元',
      '首款四千元中款四万元',
      '数字待复核',
    ],
    [
      '复合通过的是事件，先别发货。',
      '复核通过的是四件，先别发货。',
      '符合通过的14件先别发货',
      '符核通货者是四件先别发货',
      '数字待复核',
    ],
    [
      '运作量建立后，仓库还剩一百二十件。',
      '运作两件以后，仓库还剩一百二十件。',
      '运作2件以后仓库还剩120件',
      '运作量建立以后仓库还剩一百二十件',
      '数字待复核',
    ],
    [
      '仓库还剩两吨原料，周身入库。',
      '仓库还剩两吨原料周三入库',
      '仓库还剩两吨原料，周三入库。',
      '仓库还剩两酸原料周酸入库',
      '时间待复核',
    ],
  ]) {
    const pass = { confirm: (text) => ({ text }), readings: () => [direct, text] }
    assert.deepEqual(
      confirmMeetingText(pass, text, fast, independent, ''),
      { text, review: { reason, alternativeText: '' } },
      text,
    )
  }
})

test('同一引擎重复、无锚点的数字、估计值、无关单位和局部原词不触发缺数警告', async () => {
  const { confirmMeetingText } = await import('../server/meeting-review.mjs')
  for (const [text, other, fast, proof] of [
    ['运作量建立后关闭仓库。', '运作两件以后关闭仓库。', '运作量建立后关闭仓库。', ''],
    ['这是几件样品。', '这是四件样品。', '这是4件样品。', ''],
    ['上周末大家在前台志愿服务。', '上周三大家在前台志愿服务。', '上周三大家在前台志愿服务。', ''],
    ['设备装好后先别发货。', '装配四件后先别发货。', '装配四件后先别发货。', ''],
    ['这批货不要确认收货。', '这批货需要四件收货。', '这批货需要四件收货。', ''],
    ['这个项目比较合适。', '一个项目比较合适。', '一个项目比较合适。', ''],
    ['另外，亮亮说要保养。', '另外两辆车要保养。', '另外两辆车要保养。', ''],
    ['那件事已经办妥了。', '四件事已经办妥了。', '四件事已经办妥了。', ''],
    ['预算单位是万元，别写错了。', '预算单位十万元，别写错了。', '预算单位是万元，别写错了。', ''],
  ]) {
    const pass = { confirm: (text) => ({ text }), readings: () => [other, text, other] }
    assert.deepEqual(confirmMeetingText(pass, text, fast, proof, ''), { text, review: null }, text)
  }
})

test('带有量词的会议时长、人数和工作日各自核对，不把月数当作小时数', async () => {
  const { compareNumbers, measuredQuantities, disputedUnit } = await import('../shared/speech-numbers.mjs')
  assert.equal(compareNumbers('预计十个月。', '预计二十个小时。'), '')
  assert.equal(disputedUnit('预计十个月。', '预计二十个小时。'), true)
  assert.equal(compareNumbers('预计两个小时，三个月内。', '预计三小时，六月内。'), '预计3个小时，三个月内。')
  assert.equal(compareNumbers('预算三个月', '预算五个工作日'), '')
  assert.equal(compareNumbers('预算三个工作日', '预算五工作日'), '预算5个工作日')
  assert.equal(compareNumbers('安排二十个人出差。', '安排四十人出差'), '安排40个人出差。')
  assert.equal(compareNumbers('安排二十个人出差。', '安排四十个活动'), '')
  assert.equal(compareNumbers('一个人物', '两个人'), '')
  assert.deepEqual(
    measuredQuantities('八个人，三个人名，四个人选，两个小时，三个月，四月，五个星期，六个工作日。'),
    ['人=8', '个=3', '个=4', '小时=2', '个月=3', '月=4', '周=5', '工作日=6'],
  )
})

test('年级和年份分开处理，不将连续口述的年级组合为数十年', async () => {
  const { compareNumbers, measuredQuantities } = await import('../shared/speech-numbers.mjs')
  assert.equal(compareNumbers('一二年级的学生', '三年级的学生'), '')
  assert.equal(compareNumbers('四五年级的学生', '六年级的学生'), '')
  assert.equal(compareNumbers('一年级要报名', '两年后再报名'), '')
  assert.equal(compareNumbers('一年级要报名', '二年级要报名'), '2年级要报名')
  assert.deepEqual(
    measuredQuantities('一年轻人带着一二年级、四五年级、十二年级的同学参观。二零二六年入学。'),
    ['年级=12', '年=2026'],
  )
  assert.deepEqual(measuredQuantities('八九年，我花了三年时间。三年级学习。二零二三年轻松增长。'), [
    '年=89',
    '年=3',
    '年级=3',
    '年=2023',
  ])
})

test('口述的半小时和半月不丢失小数，给出的复核读法不会重复加半', async () => {
  const { compareNumbers, measuredQuantities, disputedUnit } = await import('../shared/speech-numbers.mjs')
  assert.equal(compareNumbers('需要两个半小时', '需要三个半月'), '')
  assert.equal(disputedUnit('需要两个半小时', '需要三个半月'), true)
  assert.equal(compareNumbers('请在四个 工作日内', '请在五个 小时内'), '')
  assert.equal(compareNumbers('预计一个半小时。', '预计1.5小时。'), '')
  assert.equal(compareNumbers('预计两个月。', '预计两个半月。'), '预计两个半月。')
  assert.equal(compareNumbers('预计一个半小时。', '预计三小时。'), '预计三小时。')
  assert.equal(compareNumbers('三五年级的学生', '六年级的学生'), '')
  assert.deepEqual(measuredQuantities('请留出一个半月和 2 个 半 小时，周五有两个工作日的任务。'), [
    '个月=1.5',
    '小时=2.5',
    'weekday=5',
    '工作日=2',
  ])
  assert.deepEqual(measuredQuantities('需要两个半，还有 1.5 个半小时，有三个人物的描述。'), ['个=3'])
})
