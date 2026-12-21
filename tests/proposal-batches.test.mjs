import test from 'node:test'
import assert from 'node:assert/strict'
import { planProposalBatches } from '../server/proposal-batches.mjs'

const now = '2026-12-21 15:14'
const request =
  '基于以上，创建一个项目归类到生活/健康下，并按今天开始算第一天，制定对应的待办。并按你理解帮我设定好若干个里程碑。'
const rows = Array.from({ length: 28 }, (_, i) => {
  const day = i + 1
  const subject = day % 7 === 5 ? '完全休息' : '本日训练'
  return `| **Day ${day}** | ${subject} | 编号 [${day}] | 先热身 → 再拉伸 |`
})
const plan = [
  '工作日统一 21:30–22:30，周末任选一小时。',
  '1. 先热身',
  '2. 再拉伸',
  ...[0, 1, 2, 3].flatMap((week) => [
    '',
    `### 第 ${week + 1} 周（Day ${7 * week + 1}–${7 * week + 7}）`,
    `**本周标准**：做 ${week + 2} 组`,
    '| 天数 | 训练主题 | 编号 | 主训顺序 |',
    '| --- | --- | --- | --- |',
    ...rows.slice(week * 7, week * 7 + 7),
  ]),
  '---',
  '额外说明保持不变。',
  request,
].join('\n')

test('28 天表格分批保留原文、组标题、请求和恢复日，项目与全部里程碑只生成一次', () => {
  const batches = planProposalBatches(plan, now)
  assert.deepEqual(
    batches.map((b) => b.dayNumbers.length),
    [12, 12, 4],
  )
  assert.deepEqual(
    batches.flatMap((b) => b.dayNumbers),
    Array.from({ length: 28 }, (_, i) => i + 1),
  )
  assert.deepEqual(
    batches.flatMap((b) => b.text.split('\n').filter((s) => s.startsWith('| **Day '))),
    rows,
  )
  for (const { text, instruction, newProject, dayNumbers } of batches) {
    assert.equal(newProject, true)
    assert.ok(text.includes(request))
    assert.ok(text.includes('工作日统一 21:30–22:30'))
    assert.ok(text.includes('额外说明保持不变。'))
    for (const d of dayNumbers) {
      const week = Math.ceil(d / 7)
      assert.ok(text.includes(`第 ${week} 周`))
      assert.ok(text.includes(`**本周标准**：做 ${week + 1} 组`))
    }
    assert.match(instruction, /28 天/)
    assert.match(instruction, /task 的 evidence.*明细行.*序号/)
  }
  assert.match(batches[0].instruction, /全部里程碑/)
  assert.doesNotMatch(batches[0].instruction, /__batch_project__/)
  for (const batch of batches.slice(1)) {
    assert.match(batch.instruction, /__batch_project__/)
    assert.match(batch.instruction, /不.*项目.*里程碑/)
  }
})

test('跨年时各批使用同一个明确首日。首批获得完整周期和每周末的准确日期', () => {
  const [first, second, third] = planProposalBatches(plan, now)
  assert.equal(first.dayDates[0], '2026-12-21')
  assert.equal(first.dayDates.at(-1), '2027-01-01')
  assert.equal(second.dayDates[0], '2027-01-02')
  assert.equal(second.dayDates.at(-1), '2027-01-13')
  assert.equal(third.dayDates[0], '2027-01-14')
  assert.equal(third.dayDates.at(-1), '2027-01-17')
  for (const date of ['2026-12-27', '2027-01-03', '2027-01-10', '2027-01-17'])
    assert.ok(first.instruction.includes(date))
  for (const batch of [first, second, third]) {
    assert.match(batch.instruction, /Day 1.*2026-12-21/)
    for (const date of batch.dayDates) assert.ok(batch.instruction.includes(date))
  }
  const leapYear = planProposalBatches(plan.replace('按今天开始算第一天', '从2028年2月20日开始'), now)
  assert.equal(leapYear[0].dayDates[9], '2028-02-29')
  assert.equal(leapYear[0].dayDates[10], '2028-03-01')
  const noDate = planProposalBatches(plan.replace('按今天开始算第一天', '依据先后顺序'), now)
  assert.deepEqual(noDate[0].dayDates, [])
  assert.doesNotMatch(noDate[0].instruction, /2026-12-21/)
})

test('不拆分问答、否定、修改、多个项目、已有项目、混合操作或短输入', () => {
  for (const input of [
    '请帮我分析以上课表，能否创建一个项目并安排待办？',
    '我准备创建一个项目，并安排待办，你觉得如何？',
    request + '以上是我的输入，但是模型报错了，怎么回事？',
    '请勿创建项目，也不要安排待办。',
    '不要新建任何待办，只做分析。',
    '根据课表调整已有项目的待办。',
    '帮我把以上任务加入现有项目。',
    '为 4 周分别创建一个项目和待办。',
    '建立 2 个健身项目，按周安排任务。',
    '新建瑜伽项目和运动项目，分别添加待办。',
    '创建一个项目，添加配套待办，同时删除旧项目。',
    '创建一个学习计划，配套待办和学习卡片。',
    '列出以上待办的数量。',
    '帮我重新安排这批待办。',
  ]) {
    assert.equal(planProposalBatches(plan.replace(request, input), now), null, input)
  }
  assert.equal(planProposalBatches(rows.slice(0, 12).join('\n') + '\n' + request, now), null)
  assert.equal(planProposalBatches(null), null)
})

test('Day 表格保留每个原始转义，编号列表里的第 N 天也使用全局 Day 计数', () => {
  const escaped = plan
    .split('\n')
    .map((s) => s.replace(/[|*#.]/g, (c) => '\\' + c) + '\\')
    .join('\r\n')
  const result = planProposalBatches(escaped, now)
  assert.deepEqual(
    result.flatMap((b) => b.dayNumbers),
    Array.from({ length: 28 }, (_, i) => i + 1),
  )
  for (const b of result) for (const s of b.text.split('\r\n')) assert.ok(escaped.includes(s))
  const numbered = Array.from({ length: 20 }, (_, i) => `${i + 1}. 第 ${i + 1} 天：复习单词`).join('\n')
  const tasks = planProposalBatches('从明天开始，按天创建待办。\n' + numbered, now)
  assert.equal(tasks[1].dayDates[0], '2027-01-03')
  assert.equal(tasks[1].newProject, false)
  assert.doesNotMatch(tasks[1].instruction, /__batch_project__/)
  const conflict = numbered.replace('第 13 天', '第 12 天')
  assert.equal(planProposalBatches('从明天开始，按天创建待办。\n' + conflict, now), null)
})

test('独立待办的编号清单、项目符号、日期清单和 Markdown 表格逐条保留，不虚构日期或项目', () => {
  const entries = Array.from({ length: 26 }, (_, i) => `检查事项 [${i + 1}]`)
  const header = '主题 | 说明\n:--- | ---:'
  for (const list of [
    entries.map((s, i) => `${i + 1}. ${s}`),
    entries.map((s, i) => `${i + 1}、${s}`),
    entries.map((s) => `* ${s}`),
    entries.map((s) => `- [ ] ${s}`),
    entries.map((s, i) => `2027-01-${String(i + 1).padStart(2, '0')} ${s}`),
    entries.map((s, i) => `1月${i + 1}日 ${s}`),
    [header, ...entries.map((s) => s + ' | 优先顺序不变')],
  ]) {
    const ask = '请把下面的清单逐项转成待办。'
    const result = planProposalBatches(ask + '\n' + list.join('\n'), now)
    assert.ok(result, list[0])
    assert.equal(result.length, 3)
    assert.deepEqual(
      result.flatMap((b) => b.text.split('\n').filter((v) => v.includes('检查事项'))),
      list.filter((s) => s !== header),
    )
    for (const batch of result) {
      assert.equal(batch.newProject, false)
      assert.deepEqual(batch.dayNumbers, [])
      assert.deepEqual(batch.dayDates, [])
      assert.ok(batch.text.startsWith(ask))
      if (list[0] === header) assert.ok(batch.text.includes(header))
      assert.match(batch.instruction, /26 条/)
      assert.doesNotMatch(batch.instruction, /Day|__batch_project__|undefined/)
    }
  }
})

test('项目名称可以带天数，不改变原文对里程碑的要求', () => {
  const result = planProposalBatches(
    plan.replace(request, '新建一个 28 天运动项目，把以上训练安排成对应待办。'),
    now,
  )
  assert.equal(result[0].newProject, true)
  assert.match(result[0].instruction, /未要求.*里程碑/)
})

test('保留逐条新增而不抢占已有项目、合并多个项目或误用否定语义', () => {
  for (const input of [
    '请根据下面的计划添加待办到健身项目。',
    '请把任务添加到“健身”项目。',
    '请创建一个运动项目并补充待办。\n另建一个阅读项目。',
    '创建10个项目并逐条添加任务。',
    '创建一个项目并列出待办，不要执行。',
    '这些是让你创建待办的范例，不用执行',
    '以下是我要创建待办的示例，请勿实际写入',
    '先不要操作。这里仅演示“创建一个项目和待办”。',
    '这是一份课表模板，例子是“创建一个项目及待办”。想听你的想法。',
    '请把所有待办转入这个项目，并添加里程碑。',
  ])
    assert.equal(planProposalBatches(plan.replace(request, input), now), null, input)
  for (const input of [
    '从第一天到第二十八天，分别创建对应的待办。',
    '请创建一个30天项目，把每周的动作分别添加到待办。',
    '按计划每天生成一个待办。',
    '把以上计划拆解为任务。',
  ])
    assert.ok(planProposalBatches(plan.replace(request, input), now), input)
})

test('无关周的规则和表头不重复发送；首批仍能按全程各周标题规划里程碑', () => {
  const result = planProposalBatches(plan, now)
  assert.deepEqual(
    result.flatMap((b) => b.detailLines),
    rows,
  )
  assert.ok(result[0].text.includes('第 4 周'))
  assert.ok(!result[0].text.includes('做 4 组'))
  assert.ok(!result[1].text.includes('第 1 周'))
  assert.ok(!result[2].text.includes('第 3 周'))
  assert.equal(result[2].text.match(/天数/g).length, 1)
  for (const b of result) {
    for (const [i, line] of b.detailLines.entries()) {
      assert.ok(b.text.includes(line))
      assert.ok(line.includes('Day ' + b.dayNumbers[i] + '**'))
    }
    assert.ok(b.text.includes('额外说明保持不变。'))
    assert.ok(b.text.includes(request))
  }
})
