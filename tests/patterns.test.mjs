import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { findPatterns, matchesActivity, relatedPreferences } from '../server/patterns.mjs'

const now = DateTime.fromISO('2026-12-17T16:00', { zone: 'Asia/Shanghai' })
const weekdays = ['2026-12-21', '2026-12-22', '2026-12-23']
const weekends = ['2026-12-19', '2026-12-20', '2026-12-26']
function move(n, title = '英语学习', day = weekdays[n % 3], time = '20:00') {
  return {
    id: 'receipt-' + n,
    targetId: 'task-' + n,
    createdAt: now.minus({ minutes: n }).toUTC().toISO(),
    before: { title, remindAt: day + 'T17:00' },
    after: { title, remindAt: day + 'T' + time },
  }
}
const english = [move(1, '学英语'), move(2, '练习英语口语'), move(3, '英语听力训练')]

test('三条独立的英语改时记录形成一个可追溯的候选，证据保留原始值', () => {
  const input = [english[2], english[0], english[1]]
  const copy = structuredClone(input)
  const patterns = findPatterns(input, now)
  assert.equal(patterns.length, 1)
  const [pattern] = patterns
  assert.equal(pattern.topic, '英语学习')
  assert.equal(pattern.time, '20:00')
  assert.equal(pattern.scope, '工作日')
  assert.equal(pattern.title, '工作日安排英语学习时，优先建议晚上八点。')
  assert.ok(pattern.tags.includes('英语学习') && pattern.tags.includes('学习'))
  assert.deepEqual(
    pattern.evidence,
    english.map((e) => ({
      id: e.id,
      targetId: e.targetId,
      title: e.after.title,
      from: e.before.remindAt,
      to: e.after.remindAt,
      createdAt: e.createdAt,
    })),
  )
  assert.deepEqual(input, copy)
})

test('同一待办反复调整及请求重试不计次数，乱序输入也只使用最新改时', () => {
  const last = { ...move(0, '英语阅读', weekdays[0], '21:30'), targetId: english[0].targetId }
  const few = [english[0], english[1], ...Array(5).fill(english[0])]
  assert.deepEqual(findPatterns(few, now), [])
  assert.deepEqual(findPatterns([...english, last], now), [])
  assert.deepEqual(findPatterns([last, ...english], now), [])
  const extra = [move(4, '英语阅读', weekdays[1], '21:30'), move(5, '复习英语', weekdays[2], '21:30')]
  const [pattern] = findPatterns([...english, last, ...extra], now)
  assert.equal(pattern.time, '21:30')
  assert.match(pattern.title, /21:30/)
  assert.deepEqual(
    pattern.evidence.map((e) => e.id),
    [last.id, ...extra.map((e) => e.id)],
  )
})

test('近 60 天按修改时刻判断，UTC 和北京时间等价，未来或早于边界一毫秒的记录不计入', () => {
  const cutoff = now.minus({ days: 60 })
  const at = (createdAt) => findPatterns([{ ...english[0], createdAt }, ...english.slice(1)], now)
  assert.equal(at(cutoff.toISO()).length, 1)
  assert.equal(at(cutoff.toUTC().toISO()).length, 1)
  assert.equal(at(now.toISO()).length, 1)
  assert.deepEqual(at(cutoff.minus({ milliseconds: 1 }).toISO()), [])
  assert.deepEqual(at(now.plus({ milliseconds: 1 }).toISO()), [])
  assert.deepEqual(at('非法时间'), [])
})

test('新增、取消、仅改日期、无效日期和未改时间的提醒均不作证据', () => {
  const event = move(4)
  for (const [from, to] of [
    [null, '2026-12-21T20:00'],
    ['2026-12-21T17:00', null],
    ['2026-12-21T20:00', '2026-12-22T20:00'],
    ['2026-12-21T20:00', '2026-12-21T20:00'],
    ['2026-12-00T17:00', '2026-12-21T20:00'],
    ['2026-12-21T17:00', '2026-02-30T20:00'],
    ['2026-12-21T17:00', '2026-12-21T24:00'],
  ]) {
    const altered = {
      ...event,
      before: { ...event.before, remindAt: from },
      after: { ...event.after, remindAt: to },
    }
    assert.deepEqual(findPatterns([...english.slice(0, 2), altered], now), [])
  }
})

test('适用范围来自调整后提醒的北京日期，与编辑日、调整前日期无关，混合场景不限', () => {
  const events = weekends.map((day, i) => ({
    ...move(i, '读书', day, '00:15'),
    before: { title: '读书', remindAt: weekdays[i] + 'T22:00' },
  }))
  const [weekend] = findPatterns(events, now)
  assert.equal(weekend.scope, '周末')
  assert.equal(weekend.time, '00:15')
  const [mixed] = findPatterns([...events, move(4, '读书', weekdays[0], '00:15')], now)
  assert.equal(mixed.scope, '')
  assert.doesNotMatch(mixed.title, /周末|工作日/)
  assert.equal(mixed.evidence.length, 4)
})

test('读书、运动、复盘及任意自定义活动分别识别，日期和序号不产生重复主题', () => {
  const titles = [
    '看书',
    '阅读30分钟',
    '睡前读书',
    '去健身',
    '慢跑',
    '运动半小时',
    '复盘',
    '工作复盘',
    '每日复盘',
    '2026-12-21 校准望远镜',
    '校准望远镜 #2',
    '校准望远镜（第3次）',
  ]
  const patterns = findPatterns(
    titles.map((title, n) => move(n, title)),
    now,
  )
  assert.deepEqual(
    patterns.map((p) => p.topic),
    ['读书', '运动', '复盘', '校准望远镜'],
  )
  assert.ok(patterns.every((p) => p.evidence.length === 3))
})

test('不同学习主题、相邻时刻与描述中提到活动的其他事务不混合', () => {
  const titles = [
    '学习英语',
    '英语学习',
    '学习法语',
    '学习日语',
    '学习数学',
    '打印英语试卷',
    '买英语书',
    '给英语老师打电话',
    '办理健身卡',
    '联系读书会',
    '阅读合同',
  ]
  const events = titles.map((title, n) => move(n, title))
  events.push(move(12, '学英语', weekdays[0], '20:01'))
  assert.deepEqual(findPatterns(events, now), [])
  const topic = move(13, '英语学习')
  const [pattern] = findPatterns([...events, topic], now)
  assert.deepEqual(
    pattern.evidence.map((e) => e.title),
    ['学习英语', '英语学习', '英语学习'],
  )
})

test('相关偏好按明确主题和适用范围匹配，保留冲突时刻供核对，不纳入候选、删除项和其他科目', () => {
  const [pattern] = findPatterns(english, now)
  const saved = [
    { title: '以后英语早上学', status: 'confirmed', scope: '工作日' },
    { title: '晚饭后练习', tags: ['英语', '学习'], status: 'confirmed' },
    { title: '周末晚上英语听力训练', status: 'confirmed' },
    { title: '练习口语', tags: ['英语'], scope: '双休日', status: 'confirmed' },
    { title: '学习数学', tags: ['学习'], status: 'confirmed' },
    { title: '英语改到上午', status: 'candidate' },
    { title: '英语复习', status: 'confirmed', deletedAt: now.toISO() },
    { title: '旅行预算优先留给吃饭', tags: ['旅游'] },
  ]
  assert.deepEqual(relatedPreferences(pattern, saved), saved.slice(0, 2))
  assert.deepEqual(relatedPreferences({ ...pattern, scope: '周末' }, saved), saved.slice(1, 4))
  assert.deepEqual(relatedPreferences({ ...pattern, scope: '' }, saved), saved.slice(0, 4))
  const exact = { title: '晚上校准望远镜' }
  assert.deepEqual(relatedPreferences({ topic: '校准望远镜', scope: '' }, [...saved, exact]), [exact])
})

test('新近清除提醒或仅挪日期不再回用此前的改时证据，普通标题修改不计作改时', () => {
  const prior = english[0]
  const changed = { ...move(0), targetId: prior.targetId, before: prior.after }
  for (const remindAt of [null, '2026-12-28T20:00']) {
    const recent = { ...changed, after: { title: prior.after.title, remindAt } }
    assert.deepEqual(findPatterns([recent, ...english], now), [])
  }
  const adopted = { ...changed, after: { ...prior.after, title: '修改说明' } }
  assert.deepEqual(findPatterns([adopted, ...english], now), findPatterns(english, now))
})

test('带课程序号的活动依然是同一主题，旧回执中原始标题不被去掉序号', () => {
  const events = [1, 2, 3].map((i) => move(i, '学英语 第' + i + '课'))
  const [pattern] = findPatterns(events, now)
  assert.equal(pattern.topic, '英语学习')
  assert.deepEqual(
    pattern.evidence.map((e) => e.title),
    events.map((e) => e.after.title),
  )
})

test('主题过滤复用活动别名，排除其他主题和空值，允许英文自定义标题大小写及全角变化', () => {
  assert.ok(matchesActivity('英语学习', '晚上怎么练英文口语？'))
  assert.ok(matchesActivity('运动', '周末想去跑步'))
  assert.ok(matchesActivity('读书', '帮我安排阅读'))
  assert.ok(matchesActivity('复盘', '下次工作复盘怎么安排？'))
  assert.ok(matchesActivity('Code Review', '周五做 ＣＯＤＥ review'))
  assert.equal(matchesActivity('英语学习', '今天学数学'), false)
  assert.equal(matchesActivity('英语学习', '今天怎么安排学习？'), false)
  assert.equal(matchesActivity('', '随便一个问句'), false)
  assert.equal(matchesActivity('运动', undefined), false)
})

test('自定义英文主题键稳定，提案展示和证据保留原始大小写', () => {
  const names = ['Code Review', 'code review', 'CODE REVIEW']
  const events = names.map((s, n) => move(n + 1, s))
  const [initial] = findPatterns(events, now)
  const [latest] = findPatterns([...events, move(0, 'CoDe Review')], now)
  assert.equal(initial.topic, latest.topic)
  assert.equal(initial.time, latest.time)
  assert.match(initial.title, /Code Review/)
  assert.match(latest.title, /CoDe Review/)
  assert.equal(latest.evidence[0].title, 'CoDe Review')
  assert.ok(matchesActivity(latest.topic, '给我安排一下 Code Review'))
})

test('只跳过生成后超过 500 字的建议，不截断原始标题也不影响其他主题', () => {
  const make = (title) => [4, 5, 6].map((n) => move(n, title))
  const [small] = findPatterns(make('甲'), now)
  const maximum = '甲'.repeat(500 - small.title.length + 1)
  const [boundary] = findPatterns(make(maximum), now)
  assert.equal(boundary.title.length, 500)
  const mixed = findPatterns([...english, ...make(maximum + '乙')], now)
  assert.deepEqual(mixed, findPatterns(english, now))
})
