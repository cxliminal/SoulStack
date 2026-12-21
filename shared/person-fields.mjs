import { parseContactDate } from './contact-dates.mjs'

const builtIn = new Set(['姓名', '组织', '职位', '电话', '邮箱', '微信等', '备注'])

export const normalizeFieldName = (name) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ')
export const fieldKey = (name) => normalizeFieldName(name).toLowerCase()

export function fieldNameError(name) {
  const normalized = normalizeFieldName(name)
  if (!normalized || !/[^\p{C}\p{Z}]/u.test(normalized)) return '请填写字段名称。'
  if (/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(normalized)) return '字段名称中含有无效字符。'
  if (normalized.length > 80) return '字段名称最多 80 个字符。'
  if (builtIn.has(normalized)) return '档案已有该字段，请直接在基本信息中填写。'
  return ''
}

export const fieldTypes = {
  text: '文本',
  birthday: '生日（每年提醒）',
  date: '日期',
  multi: '多选',
  single: '单选',
  number: '数字',
  url: '网址',
  email: '邮箱',
  phone: '电话',
}
export const defaultFieldType = (name) =>
  ['生日', '出生日期', 'birthday'].includes(fieldKey(name)) ? 'birthday' : 'text'
export const defaultAlerts = [7, 1].map((days) => ({ days, time: '08:00' }))
export const splitOptions = (value) =>
  value
    .split(/[、，,\r\n]+/u)
    .map((s) => s.trim())
    .filter(Boolean)

export function fieldValueError(type, value) {
  if (!value?.trim()) return '请填写内容。'
  if (value.length > 4000 || value.includes('\0')) return '请检查内容，最多 4000 个字符。'
  if (type === 'birthday' || type === 'date')
    return parseContactDate(value) ? '' : '请填写有效的阳历或农历日期。'
  if (type === 'single' || type === 'multi') {
    const choices = splitOptions(value)
    if (!choices.length || choices.some((s) => s.length > 80)) return '每个选项需填写 1 到 80 个字符。'
    if (type === 'single' && choices.length !== 1) return '请选择一项。'
    if (new Set(choices.map(fieldKey)).size !== choices.length) return '不能重复选择同一项。'
  }
  if (type === 'number' && !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) return '请填写数字。'
  if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return '请填写有效的邮箱地址。'
  if (type === 'phone' && (!/^[+()\d\s\-.#转分机]+$/u.test(value) || !/\d/.test(value)))
    return '请填写有效的电话号码。'
  if (type === 'url' && (!/^https?:\/\//i.test(value) || !URL.canParse(value)))
    return '请填写以 https:// 或 http:// 开头的网址。'
  return ''
}

export const alertLabel = (alerts) =>
  alerts.map(({ days, time }) => (days ? '提前' + days + '天' : '当天') + ' ' + time).join('、') || '不提醒'
