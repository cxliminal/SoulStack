import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseContactDate,
  formatContactDate,
  isContactDate,
  lunarMonths,
  lunarDayName,
  birthdayInYear,
  nextBirthday,
  MIN_YEAR,
  MAX_YEAR,
} from '../shared/contact-dates.mjs'

const solar = (year, month, day) => ({ calendar: 'solar', year, month, day, leap: false })
const lunar = (year, month, day, leap = false) => ({ calendar: 'lunar', year, month, day, leap })

test('阳历与旧字段文字兼容，阳历和农历可省略年份，始终按完整日期解析', () => {
  for (const [value, expected, display] of [
    ['2000年12月12日', solar(2000, 12, 12), '2000年12月12日'],
    ['二〇二四年二月二十九日', solar(2024, 2, 29), '2024年2月29日'],
    ['2020-01-01', solar(2020, 1, 1), '2020年1月1日'],
    ['2024/2/29', solar(2024, 2, 29), '2024年2月29日'],
    ['公历十二月十二', solar(null, 12, 12), '12月12日'],
    ['十二月十二日', solar(null, 12, 12), '12月12日'],
    ['三月三日', solar(null, 3, 3), '3月3日'],
    ['12月12日', solar(null, 12, 12), '12月12日'],
    [' 阳历 ２ 月 ２９ 号 ', solar(null, 2, 29), '2月29日'],
    ['农历2000年腊月初一', lunar(2000, 12, 1), '农历2000年腊月初一'],
    ['农历八月十五', lunar(null, 8, 15), '农历八月十五'],
    ['五月初五', lunar(null, 5, 5), '农历五月初五'],
    ['农历冬月十二', lunar(null, 11, 12), '农历冬月十二'],
    ['阴历11月12日', lunar(null, 11, 12), '农历冬月十二'],
    ['正月初十', lunar(null, 1, 10), '农历正月初十'],
    ['農曆二〇二五年閏六月廿九', lunar(2025, 6, 29, true), '农历2025年闰六月廿九'],
    ['农历2025年6月30日', lunar(2025, 6, 30), '农历2025年六月三十'],
    ['农历闰六月二十一', lunar(null, 6, 21, true), '农历闰六月廿一'],
    ['农历2033年闰十一月初一', lunar(2033, 11, 1, true), '农历2033年闰冬月初一'],
  ]) {
    const parsed = parseContactDate(value)
    assert.deepEqual(parsed, expected, value)
    assert.ok(isContactDate(parsed))
    assert.equal(formatContactDate(parsed), display)
    assert.deepEqual(parseContactDate(display), expected)
  }
})

test('歧义、混用历法、不存在的日期和不完整的数据不进入提醒计划', () => {
  for (const value of [
    null,
    undefined,
    0,
    {},
    [],
    '生日',
    '八月十五',
    '2/3',
    '02-03',
    '12/12/2000',
    '2000/01-01',
    '00年12月1日',
    '2000-01-01T00:00:00Z',
    '林舟的生日是12月12日',
    '12月12日或13日',
    '2000年生日',
    '农历2000年',
    '明年正月初一',
    '1900年2月29日',
    '2100年2月29日',
    '1899-12-31',
    '2101-01-01',
    '2000-00-20',
    '1月0号',
    '4月31号',
    '13月1日',
    '阳历五月初五',
    '公历腊月初八',
    '阳历闰六月十五',
    '农历2024年闰六月十六',
    '农历2025年闰五月初一',
    '农历2025年闰六月三十',
    '农历2000年腊月三十',
    '农历十三月十五',
    '农历一月三十一',
    '正月初十一',
    '十十月初一',
    '农历十二月廿十',
  ])
    assert.equal(parseContactDate(value), null, String(value))
  for (const date of [
    null,
    {},
    undefined,
    {},
    '2020-01-01',
    solar(undefined, 1, 1),
    solar(null, 1.5, 2),
    solar(null, 1, '2'),
    solar('2024', 1, 2),
    { ...solar(null, 2, 1), leap: true },
    lunar(2024, 2, 1, true),
    lunar(null, 5, 0),
    lunar(null, 5, 31),
    lunar(2025, 6, 1, 'false'),
  ]) {
    assert.equal(isContactDate(date), false)
    assert.equal(formatContactDate(date), '')
    assert.equal(nextBirthday(date, '2026-01-01'), null)
    assert.equal(birthdayInYear(date, 2026), null)
  }
  for (const today of [
    '2026-2-1',
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-00-00',
    '2026-01-00',
    null,
    {},
  ])
    assert.equal(nextBirthday(lunar(null, 1, 1), today), null)
})

test('月份选项区分闰月与同名平月的大小月，未知年不凭空提供闰月日', () => {
  assert.equal(lunarMonths(2024).length, 12)
  assert.equal(lunarMonths(2025).length, 13)
  assert.deepEqual(lunarMonths(2025).slice(5, 7), [
    { month: 6, leap: false, label: '六月', days: 30 },
    { month: 6, leap: true, label: '闰六月', days: 29 },
  ])
  assert.deepEqual(
    lunarMonths(2017)
      .slice(5, 7)
      .map((m) => m.days),
    [29, 30],
  )
  assert.deepEqual(lunarMonths(2101), [])
  const unknown = lunarMonths(null)
  assert.equal(unknown.filter((m) => !m.leap).length, 12)
  assert.ok(unknown.some((m) => m.month === 6 && m.leap && m.days === 30))
  assert.equal(unknown.find((m) => m.month === 2 && m.leap).days, 29)
  for (const month of unknown) assert.ok(isContactDate(lunar(null, month.month, month.days, month.leap)))
  assert.deepEqual([0, 1, 10, 15, 20, 21, 30, 31].map(lunarDayName), [
    '',
    '初一',
    '初十',
    '十五',
    '二十',
    '廿一',
    '三十',
    '',
  ])
})

// Verified against the Hong Kong Observatory conversion tables for the
// respective Gregorian year. https://www.hko.gov.hk/sc/gts/time/conversion1_text.htm
test('香港天文台对照表中的春节、端午、中秋及易错闰月、边界日期', () => {
  for (const [value, expected] of [
    ['农历1933年闰五月三十', '1933-07-22'],
    ['农历1933年六月初一', '1933-07-23'],
    ['农历2000年腊月初一', '2000-12-26'],
    ['农历2017年闰六月三十', '2017-08-21'],
    ['农历2025年正月初一', '2025-01-29'],
    ['农历2025年五月初五', '2025-05-31'],
    ['农历2025年闰六月初一', '2025-07-25'],
    ['农历2025年八月十五', '2025-10-06'],
    ['农历2025年腊月初一', '2026-01-19'],
    ['农历2026年正月初一', '2026-02-17'],
    ['农历2026年五月初五', '2026-06-19'],
    ['农历2026年八月十五', '2026-09-25'],
    ['农历2033年闰十一月初一', '2033-12-22'],
    ['农历2097年六月廿九', '2097-08-06'],
    ['农历2097年七月初一', '2097-08-07'],
  ]) {
    const date = parseContactDate(value)
    assert.equal(birthdayInYear(date, date.year), expected, value)
  }
})

test('生日包含今天，跨年不漏农历腊月，闰日取月末，无同名闰月回落平月，不在出生前触发', () => {
  const feb = solar(2000, 2, 29)
  assert.equal(birthdayInYear(feb, 1999), null)
  assert.equal(nextBirthday(feb, '1998-05-12'), '2000-02-29')
  assert.equal(nextBirthday(feb, '2023-02-28'), '2023-02-28')
  assert.equal(nextBirthday(feb, '2023-03-01'), '2024-02-29')
  assert.equal(nextBirthday(solar(null, 2, 29), '2026-02-14'), '2026-02-28')
  assert.equal(nextBirthday(solar(null, 12, 31), '2026-12-31'), '2026-12-31')
  assert.equal(nextBirthday(lunar(null, 12, 1), '2026-01-01'), '2026-01-19')
  assert.equal(nextBirthday(lunar(2025, 12, 1), '2026-01-19'), '2026-01-19')
  assert.equal(nextBirthday(lunar(2025, 12, 1), '2026-01-20'), '2027-01-08')
  assert.equal(nextBirthday(lunar(2025, 12, 1), '2024-01-20'), '2026-01-19')
  assert.equal(birthdayInYear(lunar(2025, 12, 1), 2024), null)
  assert.equal(nextBirthday(lunar(2017, 6, 30, true), '2025-01-01'), '2025-08-22')
  assert.equal(nextBirthday(lunar(2017, 6, 30, true), '2026-01-01'), '2026-08-12')
  assert.equal(nextBirthday(lunar(2025, 6, 1, true), '2026-01-01'), '2026-07-14')
  assert.equal(nextBirthday(lunar(null, 6, 1), '2025-06-26'), '2026-07-14')
  assert.equal(nextBirthday(lunar(2025, 6, 1, true), '2025-06-26'), '2025-07-25')
  assert.equal(nextBirthday(lunar(2025, 6, 30), '2027-01-01'), '2027-08-01')
  assert.equal(nextBirthday(solar(null, 2, 1), '2100-02-02'), null)
  assert.equal(nextBirthday(lunar(null, 12, 29), '2101-01-28'), '2101-01-28')
  assert.equal(nextBirthday(lunar(null, 12, 29), '2101-01-29'), null)
})

test('整个支持区间每个农历日期均能格式化、解析和连续换算，不跳日不重复', () => {
  let cursor = Date.UTC(1900, 0, 31)
  for (let year = MIN_YEAR; year <= MAX_YEAR; year++)
    for (const { month, leap, days } of lunarMonths(year)) {
      for (let day = 1; day <= days; day++) {
        const date = lunar(year, month, day, leap)
        const text = formatContactDate(date)
        assert.deepEqual(parseContactDate(text), date, text)
        assert.equal(birthdayInYear(date, year), new Date(cursor).toISOString().slice(0, 10), text)
        cursor += 86400000
      }
    }
  assert.equal(new Date(cursor).toISOString().slice(0, 10), '2101-01-29')
})
