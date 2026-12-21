import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { nextDate } from '../shared/recurrence.mjs'
import { nextOccurrence } from '../shared/automations.mjs'
import { queryDates } from '../server/task-query-dates.mjs'
import { BUILTIN_HOLIDAYS, isChineseWorkday, calendarForLookup } from '../shared/holidays.mjs'
const zone = 'Asia/Shanghai'
const start = DateTime.fromISO('2025-01-01T08:30:00', { zone })

test('2025 至 2027 逐日核对法定工作日规则，开关和覆盖设置在对话、待办和自动化中一致', () => {
  const rule = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=30'
  const overrides = [
    { date: '2025-03-12', kind: 'holiday' },
    { date: '2026-10-01', kind: 'makeup' },
    { date: '2027-01-01', kind: 'makeup' },
    { date: '2027-03-02', kind: 'holiday' },
    { date: '2027-03-06', kind: 'makeup' },
  ]
  const profiles = [
    { enabled: true, overrides: [] },
    { enabled: true, overrides },
    { enabled: false, overrides },
    { enabled: false, overrides: [] },
  ]
  for (const config of profiles) {
    const calendar = calendarForLookup(config)
    const working = (dt) => {
      const date = dt.toISODate()
      const kind =
        config.overrides.find((c) => c.date === date)?.kind ||
        (config.enabled && BUILTIN_HOLIDAYS[date]?.kind)
      return kind ? kind === 'makeup' : dt.weekday <= 5
    }
    for (let day = start; day.year <= 2027; day = day.plus({ days: 1 })) {
      const iso = day.toISODate()
      let want = day.plus({ days: 1 })
      while (!working(want)) want = want.plus({ days: 1 })
      assert.equal(isChineseWorkday(iso, calendar), working(day), iso)
      assert.equal(nextDate('cn_workdays', '2024-12-30', iso, calendar), want.toISODate(), iso)
      const next = nextOccurrence(rule, day.toJSDate(), zone, {
        respectHolidays: true,
        holidayConfig: calendar,
      })
      assert.equal(+next, +want, iso)
      assert.equal(queryDates('下一个法定工作日有什么任务', day, calendar).from, want.toISODate(), iso)
      assert.equal(queryDates('明天有哪些任务', day, calendar).from, day.plus({ days: 1 }).toISODate(), iso)
    }
  }
})

test('连续十年按月重复，短月和闰年不会永久改变 29、30 或 31 号的计划日期', () => {
  const months = ['2024-01-29', '2025-01-30', '2026-01-31']
  for (const key of months) {
    const initial = DateTime.fromISO(key, { zone })
    let date = key
    for (let n = 1; n <= 120; n++) {
      date = nextDate('monthly', key, date)
      const expected = initial.plus({ months: n }).toISODate()
      assert.equal(date, expected)
    }
  }
})
