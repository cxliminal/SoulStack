import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { tx, one } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { manageHolidays, holidayConfig } from '../server/holidays.mjs'
import { manageAutomation } from '../server/automations.mjs'
import { dayInfo, isChineseWorkday, nextChineseWorkday } from '../shared/holidays.mjs'
import { nextDate, validRule } from '../shared/recurrence.mjs'
import { nextOccurrence } from '../shared/automations.mjs'
import { findPatterns, observationMatch, observationSource } from '../server/patterns.mjs'

test('内置 2025/2026 法定节假日与调休补班准确识别，覆盖规则优先级最高', () => {
  // 2026 国庆放假 10-01..10-07，调休 09-20(周日)、10-10(周六)
  assert.equal(dayInfo('2026-10-01').badge, '休')
  assert.equal(dayInfo('2026-10-01').isWorkday, false)
  assert.equal(dayInfo('2026-10-10').badge, '班')
  assert.equal(dayInfo('2026-10-10').isWorkday, true)
  assert.equal(isChineseWorkday('2026-09-30'), true)
  assert.equal(nextChineseWorkday('2026-09-30'), '2026-10-08')
  assert.equal(nextChineseWorkday('2026-10-09'), '2026-10-10') // 周六调休班

  // 自定义覆盖高于内置
  const custom = {
    enabled: true,
    overrides: [
      { date: '2026-10-08', kind: 'holiday', name: '公司年假' },
      { date: '2026-10-10', kind: 'normal', name: '免调休' },
    ],
  }
  assert.equal(isChineseWorkday('2026-10-08', custom), false)
  assert.equal(dayInfo('2026-10-08', custom).name, '公司年假')
  assert.equal(isChineseWorkday('2026-10-10', custom), false)
  assert.equal(nextChineseWorkday('2026-09-30', custom), '2026-10-09')
})

test('cn_workdays 重复待办与自动化 respectHolidays 精准遵循节假日与调休，不误伤每周一三五', () => {
  assert.equal(validRule('cn_workdays'), true)
  // 2026-09-30 (Wed) -> next cn_workdays skips Oct 1-7 -> Oct 8 (Thu)
  assert.equal(nextDate('cn_workdays', '2026-09-30', '2026-09-30'), '2026-10-08')
  // 2026-10-09 (Fri) -> next cn_workdays lands on Oct 10 (Sat makeup workday)
  assert.equal(nextDate('cn_workdays', '2026-09-30', '2026-10-09'), '2026-10-10')

  // WEEKLY MO-FR with respectHolidays=true: from 2026-10-09 09:00 -> 2026-10-10 08:30 (makeup Saturday!)
  const afterFri = DateTime.fromISO('2026-10-09T09:00', { zone: 'Asia/Shanghai' }).toJSDate()
  const nextWorkdayRun = nextOccurrence(
    'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=30',
    afterFri,
    'Asia/Shanghai',
    { respectHolidays: true },
  )
  assert.equal(DateTime.fromJSDate(nextWorkdayRun, { zone: 'Asia/Shanghai' }).toFormat('yyyy-MM-dd HH:mm'), '2026-10-10 08:30')

  // WEEKLY MO,WE,FR with respectHolidays=true: must NOT trigger on Saturday makeup day 2026-10-10!
  const nextMwf = nextOccurrence(
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0',
    afterFri,
    'Asia/Shanghai',
    { respectHolidays: true },
  )
  assert.equal(DateTime.fromJSDate(nextMwf, { zone: 'Asia/Shanghai' }).toFormat('yyyy-MM-dd HH:mm'), '2026-10-12 09:00')

  // WEEKLY MO,WE,FR skips Oct 2 (Fri, National Day holiday) -> lands on Oct 9 (Fri)
  const beforeHoliday = DateTime.fromISO('2026-09-30T10:00', { zone: 'Asia/Shanghai' }).toJSDate()
  const nextAfterNat = nextOccurrence(
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0',
    beforeHoliday,
    'Asia/Shanghai',
    { respectHolidays: true },
  )
  assert.equal(DateTime.fromJSDate(nextAfterNat, { zone: 'Asia/Shanghai' }).toFormat('yyyy-MM-dd HH:mm'), '2026-10-09 09:00')
})

test('修改节假日覆盖时，数据库自动重算 cn_workdays 重复系列与 respectHolidays 自动化调度', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const now = DateTime.fromISO('2026-09-30T08:00', { zone: 'Asia/Shanghai' })

  // Create a cn_workdays task starting 2026-09-30
  const { record: task } = await tx(pool, (db) =>
    mutate(db, {
      kind: 'task',
      op: 'create',
      changes: { title: '日报检查', planDate: '2026-09-30', repeatRule: 'cn_workdays' },
    }),
  )
  const s1 = await one(pool, 'SELECT * FROM task_series WHERE id=$1', [task.seriesId])
  assert.ok(s1.nextDate)

  // Create a respectHolidays automation
  const { automation } = await tx(pool, (db) =>
    manageAutomation(
      db,
      {
        op: 'create',
        changes: {
          name: '法定工作日晨报',
          prompt: '汇总今天待办',
          rrule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=30',
          respectHolidays: true,
        },
      },
      now,
    ),
  )
  assert.equal(DateTime.fromJSDate(new Date(automation.nextRunAt), { zone: 'Asia/Shanghai' }).toISODate(), '2026-09-30')

  // Mark 2026-09-30 as a custom holiday -> automation nextRunAt must shift to 2026-10-08!
  const res = await tx(pool, (db) =>
    manageHolidays(db, { op: 'upsert', date: '2026-09-30', kind: 'holiday', name: '提前放假' }, now),
  )
  assert.ok(res.recalculated.updatedAutomations >= 1)
  const autoAfter = await one(pool, 'SELECT "nextRunAt" FROM automations WHERE id=$1', [automation.id])
  assert.equal(DateTime.fromJSDate(new Date(autoAfter.nextRunAt), { zone: 'Asia/Shanghai' }).toISODate(), '2026-10-08')

  const cfg = await tx(pool, (db) => holidayConfig(db), false)
  assert.equal(cfg.overrides.length, 1)
  assert.equal(cfg.overrides[0].date, '2026-09-30')
})

test('行为观察 findPatterns 与 observationMatch 在启用节假日配置时按法定工作日/休息日判定', () => {
  const now = DateTime.fromISO('2026-10-12T10:00', { zone: 'Asia/Shanghai' })
  const cfg = { enabled: true, overrides: [] }
  // 2026-10-10 is Saturday makeup workday; 2026-10-08 & 2026-10-09 are Thu/Fri workdays
  const events = ['2026-10-08', '2026-10-09', '2026-10-10'].map((d, i) => ({
    id: 'r-' + i,
    targetId: 't-' + i,
    createdAt: now.minus({ hours: i + 1 }).toUTC().toISO(),
    before: { title: '学英语', remindAt: d + 'T09:00' },
    after: { title: '学英语', remindAt: d + 'T20:00' },
  }))
  // Without holiday config, 2026-10-10 is Saturday -> mixed scope ''
  assert.equal(findPatterns(events, now)[0].scope, '')
  // With holiday config, 2026-10-10 is makeup workday -> scope '工作日'
  assert.equal(findPatterns(events, now, cfg)[0].scope, '工作日')

  const mem = {
    kind: 'memory',
    source: observationSource,
    title: '工作日安排英语学习时，优先建议晚上八点。',
    scope: '工作日',
  }
  const onMakeupSat = DateTime.fromISO('2026-10-10T10:00', { zone: 'Asia/Shanghai' })
  assert.equal(observationMatch(mem, '今天怎么学英语', onMakeupSat, cfg), true)
  const onNationalDay = DateTime.fromISO('2026-10-01T10:00', { zone: 'Asia/Shanghai' })
  assert.equal(observationMatch(mem, '今天怎么学英语', onNationalDay, cfg), false)
})

test('国务院办公厅 2027 年安排覆盖全年休班，按法定工作日生成待办和自动化，个人校历优先',async()=>{
  const {VERIFIED_YEARS,PREVIEW_YEARS,listYearHolidays}=await import('../shared/holidays.mjs')
  assert.ok(VERIFIED_YEARS.includes(2027))
  assert.ok(!PREVIEW_YEARS.includes(2027))
  const days=listYearHolidays(2027)
  assert.equal(days.filter(d=>d.kind==='holiday').length,29)
  assert.deepEqual(days.filter(d=>d.kind==='makeup').map(d=>d.date),['2027-01-31','2027-02-14','2027-05-08','2027-09-26','2027-10-09'])
  for (const [base,expected] of [
    ['2026-12-31','2027-01-04'],['2027-01-29','2027-01-31'],['2027-02-04','2027-02-14'],
    ['2027-04-02','2027-04-06'],['2027-04-30','2027-05-06'],['2027-05-07','2027-05-08'],
    ['2027-06-08','2027-06-10'],['2027-09-14','2027-09-16'],['2027-09-24','2027-09-26'],
    ['2027-09-30','2027-10-08'],['2027-10-08','2027-10-09']
  ]) {
    assert.equal(nextDate('cn_workdays',base,base),expected)
    const run=nextOccurrence('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8',base+'T09:00','Asia/Shanghai',{respectHolidays:true})
    assert.equal(DateTime.fromJSDate(run,{zone:'Asia/Shanghai'}).toISODate(),expected)
  }
  assert.equal(nextChineseWorkday('2027-02-04',{enabled:true,overrides:[{date:'2027-02-14',kind:'normal'}]}),'2027-02-15')
})

test('启用跳过假期后，分、时、月、年规则按原周期跨过假期；手动日期独立于内置开关',()=>{
  const zone='Asia/Shanghai'
  const next=(spec,base,options={})=>DateTime.fromJSDate(nextOccurrence(spec,base,zone,{respectHolidays:true,...options}),{zone}).toFormat('yyyy-MM-dd HH:mm')
  assert.equal(next('FREQ=MINUTELY;INTERVAL=15','2027-02-04T23:59'),'2027-02-14 00:00')
  assert.equal(next('FREQ=HOURLY;INTERVAL=5;BYMINUTE=10','2027-02-04T23:11',{anchor:'2027-02-04T23:10'}),'2027-02-14 03:10')
  assert.equal(next('FREQ=MONTHLY;BYMONTHDAY=8','2027-02-03T10:00'),'2027-03-08 09:00')
  assert.equal(next('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=10','2027-02-03T10:00'),'2028-02-10 09:00')
  assert.equal(next('FREQ=DAILY','2027-02-04T10:00',{holidayConfig:{enabled:false,overrides:[{date:'2027-02-05',kind:'holiday'}]}}),'2027-02-06 09:00')
})

test('工作日调整同步未生成的未来排期，保留到点未处理的工作和多周周期，过期编辑和重复导入被拒绝',async t=>{
  const {pool,close}=await fixture()
  t.after(close)
  const zone='Asia/Shanghai'
  const now=DateTime.fromISO('2027-02-04T12:00',{zone})
  await pool.query(`INSERT INTO automations(name,prompt,rrule,"nextRunAt","respectHolidays") VALUES
    ('已到点','a','FREQ=DAILY;BYHOUR=8','2027-02-04 08:00+08',true),
    ('隔周一','b','FREQ=WEEKLY;INTERVAL=2;BYDAY=MO','2027-02-22 09:00+08',true),
    ('旧预估','c','FREQ=DAILY;BYHOUR=9','2027-02-10 09:00+08',true);
    INSERT INTO task_series(rule,anchor,template,"nextDate","generateOn")
      VALUES ('cn_workdays','2027-02-04','{"reminderOffset":-1}','2027-02-10','2027-02-09');`)
  const {syncBuiltinHolidays}=await import('../server/holidays.mjs')
  const sync=()=>tx(pool,db=>syncBuiltinHolidays(db,now))
  await sync()
  const read=async name=>DateTime.fromISO((await one(pool,'SELECT "nextRunAt" FROM automations WHERE name=$1',[name])).nextRunAt,{zone}).toFormat('yyyy-MM-dd HH:mm')
  assert.equal(await read('隔周一'),'2027-02-22 09:00')
  assert.equal(await read('已到点'),'2027-02-04 08:00')
  assert.equal(await read('旧预估'),'2027-02-14 09:00')
  const s = await one(pool,'SELECT * FROM task_series')
  assert.equal(s.nextDate,'2027-02-14')
  assert.equal(s.generateOn,'2027-02-13')
  const {version}=await holidayConfig(pool)
  await sync()
  assert.equal((await holidayConfig(pool)).version,version)
  const save=body=>tx(pool,db=>manageHolidays(db,body,now))
  await save({op:'upsert',version,date:'2027-02-14',kind:'holiday'})
  assert.equal(await read('旧预估'),'2027-02-15 09:00')
  await assert.rejects(save({op:'remove',version,date:'2027-02-14'}),{status:409})
  await assert.rejects(save({op:'import',entries:[{date:'2027-02-15',kind:'makeup'},{date:'2027-02-15',kind:'normal'}]}),{status:400})
  assert.equal((await holidayConfig(pool)).overrides.length,1)
})

test('行为建议按问题里的具体日历日取用，区分补班周日、法定休假、非工作日及关闭内置后的自定义班次',()=>{
  const now=DateTime.fromISO('2027-02-08T12:00',{zone:'Asia/Shanghai'})
  const record=(scope)=>({kind:'memory',source:observationSource,title:scope+'安排英语学习时，优先建议晚上八点。',scope})
  const match=(text,cfg={enabled:true})=>observationMatch(record('工作日'),text,now,cfg)
  assert.equal(match('这周日怎么学英语？'),true)
  assert.equal(match('2027-02-14几点学英语？'),true)
  assert.equal(match('2月11日几点学英语？'),false)
  assert.equal(match('周三怎么学英语？'),false)
  assert.equal(match('非工作日英语怎么练？'),false)
  assert.equal(match('明天怎么学英语？',{enabled:false,overrides:[{date:'2027-02-09',kind:'holiday'}]}),false)
  assert.equal(match('周末怎么学英语？'),false)
  assert.equal(match('工作日怎么学英语？'),true)
  assert.equal(observationMatch(record('休息日'),'这周日几点学英语？',now,{enabled:true}),false)
  const study={kind:'memory',source:observationSource,title:'我习惯在工作日集中进行深度学习，单次投入约 45 分钟。',scope:'工作日'}
  assert.equal(observationMatch(study,'明天安排学习',now,{enabled:true}),false)
  assert.equal(observationMatch(study,'这周日安排学习',now,{enabled:true}),true)
  assert.equal(observationMatch(study,'这周日去买菜',now,{enabled:true}),false)
})
