import { DateTime } from 'luxon'

const zone = 'Asia/Shanghai'

// Full year notices from the General Office of the State Council.
export const VERIFIED_YEARS = [2025, 2026, 2027]
export const PREVIEW_YEARS = []
export const HOLIDAY_RELEASE = '2027-gwbfmd-2026-10'

// Built-in China statutory holidays ('holiday') and official makeup workdays ('makeup').
export const BUILTIN_HOLIDAYS = {
  // ===== 2025 年（国务院办公厅 2024 年 11 月公布，已核验） =====
  '2025-01-01': { kind: 'holiday', name: '元旦' },
  '2025-01-26': { kind: 'makeup', name: '春节调休' },
  '2025-01-28': { kind: 'holiday', name: '春节' },
  '2025-01-29': { kind: 'holiday', name: '春节' },
  '2025-01-30': { kind: 'holiday', name: '春节' },
  '2025-01-31': { kind: 'holiday', name: '春节' },
  '2025-02-01': { kind: 'holiday', name: '春节' },
  '2025-02-02': { kind: 'holiday', name: '春节' },
  '2025-02-03': { kind: 'holiday', name: '春节' },
  '2025-02-04': { kind: 'holiday', name: '春节' },
  '2025-02-08': { kind: 'makeup', name: '春节调休' },
  '2025-04-04': { kind: 'holiday', name: '清明节' },
  '2025-04-05': { kind: 'holiday', name: '清明节' },
  '2025-04-06': { kind: 'holiday', name: '清明节' },
  '2025-04-27': { kind: 'makeup', name: '劳动节调休' },
  '2025-05-01': { kind: 'holiday', name: '劳动节' },
  '2025-05-02': { kind: 'holiday', name: '劳动节' },
  '2025-05-03': { kind: 'holiday', name: '劳动节' },
  '2025-05-04': { kind: 'holiday', name: '劳动节' },
  '2025-05-05': { kind: 'holiday', name: '劳动节' },
  '2025-05-31': { kind: 'holiday', name: '端午节' },
  '2025-06-01': { kind: 'holiday', name: '端午节' },
  '2025-06-02': { kind: 'holiday', name: '端午节' },
  '2025-09-28': { kind: 'makeup', name: '国庆调休' },
  '2025-10-01': { kind: 'holiday', name: '国庆节' },
  '2025-10-02': { kind: 'holiday', name: '国庆节' },
  '2025-10-03': { kind: 'holiday', name: '国庆节' },
  '2025-10-04': { kind: 'holiday', name: '国庆节' },
  '2025-10-05': { kind: 'holiday', name: '国庆节' },
  '2025-10-06': { kind: 'holiday', name: '中秋节' },
  '2025-10-07': { kind: 'holiday', name: '国庆节' },
  '2025-10-08': { kind: 'holiday', name: '国庆节' },
  '2025-10-11': { kind: 'makeup', name: '国庆调休' },

  // ===== 2026 年（国务院办公厅 2025 年 11 月公布，已核验） =====
  '2026-01-01': { kind: 'holiday', name: '元旦' },
  '2026-01-02': { kind: 'holiday', name: '元旦' },
  '2026-01-03': { kind: 'holiday', name: '元旦' },
  '2026-01-04': { kind: 'makeup', name: '元旦调休' },
  '2026-02-14': { kind: 'makeup', name: '春节调休' },
  '2026-02-15': { kind: 'holiday', name: '春节' },
  '2026-02-16': { kind: 'holiday', name: '春节' },
  '2026-02-17': { kind: 'holiday', name: '春节' },
  '2026-02-18': { kind: 'holiday', name: '春节' },
  '2026-02-19': { kind: 'holiday', name: '春节' },
  '2026-02-20': { kind: 'holiday', name: '春节' },
  '2026-02-21': { kind: 'holiday', name: '春节' },
  '2026-02-22': { kind: 'holiday', name: '春节' },
  '2026-02-23': { kind: 'holiday', name: '春节' },
  '2026-02-28': { kind: 'makeup', name: '春节调休' },
  '2026-04-04': { kind: 'holiday', name: '清明节' },
  '2026-04-05': { kind: 'holiday', name: '清明节' },
  '2026-04-06': { kind: 'holiday', name: '清明节' },
  '2026-05-01': { kind: 'holiday', name: '劳动节' },
  '2026-05-02': { kind: 'holiday', name: '劳动节' },
  '2026-05-03': { kind: 'holiday', name: '劳动节' },
  '2026-05-04': { kind: 'holiday', name: '劳动节' },
  '2026-05-05': { kind: 'holiday', name: '劳动节' },
  '2026-05-09': { kind: 'makeup', name: '劳动节调休' },
  '2026-06-19': { kind: 'holiday', name: '端午节' },
  '2026-06-20': { kind: 'holiday', name: '端午节' },
  '2026-06-21': { kind: 'holiday', name: '端午节' },
  '2026-09-25': { kind: 'holiday', name: '中秋节' },
  '2026-09-26': { kind: 'holiday', name: '中秋节' },
  '2026-09-27': { kind: 'holiday', name: '中秋节' },
  '2026-09-20': { kind: 'makeup', name: '国庆调休' },
  '2026-10-01': { kind: 'holiday', name: '国庆节' },
  '2026-10-02': { kind: 'holiday', name: '国庆节' },
  '2026-10-03': { kind: 'holiday', name: '国庆节' },
  '2026-10-04': { kind: 'holiday', name: '国庆节' },
  '2026-10-05': { kind: 'holiday', name: '国庆节' },
  '2026-10-06': { kind: 'holiday', name: '国庆节' },
  '2026-10-07': { kind: 'holiday', name: '国庆节' },
  '2026-10-10': { kind: 'makeup', name: '国庆调休' },

  // 2027 年，国办发明电〔2026〕10号
  // https://www.shache.gov.cn/scx/c118335/202611/6dbd74b2ceba40f886c7decc9a81e527.shtml
  '2027-01-01': { kind: 'holiday', name: '元旦' },
  '2027-01-02': { kind: 'holiday', name: '元旦' },
  '2027-01-03': { kind: 'holiday', name: '元旦' },
  '2027-01-31': { kind: 'makeup', name: '春节调休' },
  '2027-02-05': { kind: 'holiday', name: '春节' },
  '2027-02-06': { kind: 'holiday', name: '春节' },
  '2027-02-07': { kind: 'holiday', name: '春节' },
  '2027-02-08': { kind: 'holiday', name: '春节' },
  '2027-02-09': { kind: 'holiday', name: '春节' },
  '2027-02-10': { kind: 'holiday', name: '春节' },
  '2027-02-11': { kind: 'holiday', name: '春节' },
  '2027-02-12': { kind: 'holiday', name: '春节' },
  '2027-02-13': { kind: 'holiday', name: '春节' },
  '2027-02-14': { kind: 'makeup', name: '春节调休' },
  '2027-04-03': { kind: 'holiday', name: '清明节' },
  '2027-04-04': { kind: 'holiday', name: '清明节' },
  '2027-04-05': { kind: 'holiday', name: '清明节' },
  '2027-05-01': { kind: 'holiday', name: '劳动节' },
  '2027-05-02': { kind: 'holiday', name: '劳动节' },
  '2027-05-03': { kind: 'holiday', name: '劳动节' },
  '2027-05-04': { kind: 'holiday', name: '劳动节' },
  '2027-05-05': { kind: 'holiday', name: '劳动节' },
  '2027-05-08': { kind: 'makeup', name: '劳动节调休' },
  '2027-06-09': { kind: 'holiday', name: '端午节' },
  '2027-09-15': { kind: 'holiday', name: '中秋节' },
  '2027-09-26': { kind: 'makeup', name: '国庆调休' },
  '2027-10-01': { kind: 'holiday', name: '国庆节' },
  '2027-10-02': { kind: 'holiday', name: '国庆节' },
  '2027-10-03': { kind: 'holiday', name: '国庆节' },
  '2027-10-04': { kind: 'holiday', name: '国庆节' },
  '2027-10-05': { kind: 'holiday', name: '国庆节' },
  '2027-10-06': { kind: 'holiday', name: '国庆节' },
  '2027-10-07': { kind: 'holiday', name: '国庆节' },
  '2027-10-09': { kind: 'makeup', name: '国庆调休' },
}

export const DEFAULT_HOLIDAY_CONFIG = {
  enabled: true,
  overrides: [],
}

function overrideMap(config) {
  const list = config?.overrides
  if (!list) return null
  if (list instanceof Map) return list
  const map = new Map()
  if (Array.isArray(list)) {
    for (const item of list) {
      if (item && typeof item.date === 'string') map.set(item.date, item)
    }
  } else if (typeof list === 'object') {
    for (const [k, v] of Object.entries(list)) map.set(k, v)
  }
  return map
}

// Build the override index only once while scanning across a holiday period.
export function calendarForLookup(config = DEFAULT_HOLIDAY_CONFIG) {
  if (config?.overrides instanceof Map || !config?.overrides) return config
  return { ...config, overrides: overrideMap(config) }
}

/**
 * Evaluate a single ISO date (YYYY-MM-DD) against user overrides, built-in China holidays,
 * and standard Monday-Friday rules.
 */
export function dayInfo(isoDate, config = DEFAULT_HOLIDAY_CONFIG) {
  if (typeof isoDate !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(isoDate)) return null
  const dt = DateTime.fromISO(isoDate, { zone })
  if (!dt.isValid) return null
  const weekend = dt.weekday > 5
  const enabled = config?.enabled !== false

  const overrides = overrideMap(config)
  const custom = overrides?.get(isoDate)
  if (custom) {
    if (custom.kind === 'holiday') {
      return {
        date: isoDate,
        isWorkday: false,
        kind: 'holiday',
        badge: '休',
        name: custom.name || '自定义假期',
        custom: true,
      }
    }
    if (custom.kind === 'makeup') {
      return {
        date: isoDate,
        isWorkday: true,
        kind: 'makeup',
        badge: '班',
        name: custom.name || '调休上班',
        custom: true,
      }
    }
    // kind === 'normal': force normal weekday/weekend calendar rule ignoring built-in entry
    return {
      date: isoDate,
      isWorkday: !weekend,
      kind: weekend ? 'weekend' : 'workday',
      badge: null,
      name: custom.name || null,
      custom: true,
    }
  }

  if (enabled && Object.hasOwn(BUILTIN_HOLIDAYS, isoDate)) {
    const entry = BUILTIN_HOLIDAYS[isoDate]
    return {
      date: isoDate,
      isWorkday: entry.kind === 'makeup',
      kind: entry.kind,
      badge: entry.kind === 'holiday' ? '休' : '班',
      name: entry.name,
      custom: false,
    }
  }

  return {
    date: isoDate,
    isWorkday: !weekend,
    kind: weekend ? 'weekend' : 'workday',
    badge: null,
    name: null,
    custom: false,
  }
}

export function isChineseWorkday(isoDate, config = DEFAULT_HOLIDAY_CONFIG) {
  const info = dayInfo(isoDate, config)
  return info ? info.isWorkday : false
}

export function isStatutoryHoliday(isoDate, config = DEFAULT_HOLIDAY_CONFIG) {
  const info = dayInfo(isoDate, config)
  return info ? info.kind === 'holiday' : false
}

/**
 * Find the next Chinese workday strictly after `isoDate` (or on/after when inclusive=true).
 * Looks ahead up to `maxSteps` days (default 366) to avoid infinite loops.
 */
export function nextChineseWorkday(isoDate, config = DEFAULT_HOLIDAY_CONFIG, { inclusive = false, maxSteps = 366 } = {}) {
  const start = DateTime.fromISO(isoDate, { zone })
  if (!start.isValid) return null
  const calendar = calendarForLookup(config)
  const firstOffset = inclusive ? 0 : 1
  for (let i = firstOffset; i <= maxSteps; i++) {
    const cand = start.plus({ days: i }).toISODate()
    if (isChineseWorkday(cand, calendar)) return cand
  }
  return null
}

/**
 * List all built-in + custom override entries for a given calendar year.
 */
export function listYearHolidays(year, config = DEFAULT_HOLIDAY_CONFIG) {
  const prefix = String(year) + '-'
  const merged = new Map()
  for (const [date, entry] of Object.entries(BUILTIN_HOLIDAYS)) {
    if (date.startsWith(prefix)) {
      merged.set(date, { date, kind: entry.kind, name: entry.name, custom: false })
    }
  }
  const overrides = overrideMap(config)
  if (overrides) {
    for (const [date, entry] of overrides.entries()) {
      if (date.startsWith(prefix)) {
        merged.set(date, { date, kind: entry.kind, name: entry.name || '', custom: true })
      }
    }
  }
  return [...merged.values()].sort((a, b) => a.date.localeCompare(b.date))
}
