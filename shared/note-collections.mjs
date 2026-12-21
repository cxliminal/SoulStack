// Values are plain strings in the note. View preferences never own a document.
export const presets = {
  内容选题库: [
    ['制作阶段', '状态', '灵感,验证中,制作中,已发布'],
    ['平台', '多选', '小红书,抖音,公众号,B站'],
    ['发布日期', '日期'],
    ['素材', '链接'],
    ['对应项目', '对象关联'],
  ],
  提示词实验库: [
    ['模型', '单选', 'GPT,Claude,Gemini,其他'],
    ['样本', '文本'],
    ['输出', '文本'],
    ['验证结论', '状态', '未验证,验证中,通过,需调整'],
    ['实验日期', '日期'],
    ['原始对话', '对象关联'],
  ],
  阅读与研究: [
    ['阅读状态', '状态', '未读,阅读中,已消化'],
    ['来源', '链接'],
    ['作者', '文本'],
    ['主题', '多选', '写作,产品,技术,研究'],
    ['摘录', '文本'],
    ['复习日期', '日期'],
  ],
}
export const types = ['文本', '日期', '状态', '单选', '多选', '链接', '对象关联']
export const unique = (s) => [
  ...new Set(
    (s || '')
      .split(/[,，、\n]/)
      .map((v) => v.trim())
      .filter(Boolean),
  ),
]
export const namesOf = (page) => unique(page.attributes?.集合)
export function fieldsFor(name, config) {
  return [
    ...(Object.hasOwn(presets, name) ? presets[name] : []),
    ...(config.fields || []).filter((f) => f.collection === name).map((f) => [f.name, f.type, f.options]),
  ]
}
export function membership(attributes, collection, join, fields) {
  const out = { ...attributes }
  const names = new Set(unique(out.集合))
  if (join) {
    names.add(collection)
    for (const [field, type, options] of fields) {
      if (type === '状态' && !Object.hasOwn(out, field)) out[field] = unique(options)[0] || ''
    }
  } else names.delete(collection)
  if (names.size) out.集合 = [...names].join(', ')
  else delete out.集合
  return out
}
export function viewFor(name, config) {
  const fields = fieldsFor(name, config)
  return {
    collection: name,
    layout: name === '内容选题库' ? '看板' : '表格',
    group: name === '阅读与研究' ? '主题' : fields.find((f) => f[1] === '状态')?.[0] || '',
    date: fields.find((f) => f[1] === '日期')?.[0] || '',
    sort: '',
    query: '',
    filter: '',
    match: '',
    project: '',
    name: '',
  }
}
const compare = new Intl.Collator('zh-CN', { numeric: true })
const fold = (s) => s.normalize('NFKC').trim().toLowerCase()
export function collectionRows(pages, view) {
  const { collection, query, sort, filter, match } = view
  const result = pages.filter(
    (page) =>
      !page.deletedAt &&
      !page.archived &&
      namesOf(page).includes(collection) &&
      (!query ||
        fold([page.path, page.snippet, ...page.tags, ...Object.values(page.attributes)].join(' ')).includes(
          fold(query),
        )) &&
      (!filter || !match || fold(page.attributes[filter] || '').includes(fold(match))),
  )
  return result.sort((a, b) => {
    const left = sort === '标题' ? a.path : sort ? a.attributes[sort] : null
    const right = sort === '标题' ? b.path : sort ? b.attributes[sort] : null
    return (
      Number(!left) - Number(!right) ||
      compare.compare(left || '', right || '') ||
      b.updatedAt.localeCompare(a.updatedAt)
    )
  })
}
export function grouped(rows, field) {
  if (!field) return new Map([['', rows]])
  const [key, type, options] = field
  const groups = new Map(unique(options).map((option) => [option, []]))
  for (const page of rows) {
    const value = page.attributes[key]
    const list = type === '多选' ? unique(value) : value ? [value] : []
    for (const name of list.length ? list : ['']) {
      if (!groups.has(name)) groups.set(name, [])
      groups.get(name).push(page)
    }
  }
  return groups
}
export function dayString(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}
export function calendarDays(month) {
  const [year, m] = month.split('-').map(Number)
  const leading = (new Date(year, m - 1, 1).getDay() + 6) % 7
  const count = new Date(year, m, 0).getDate()
  return Array.from({ length: Math.ceil((leading + count) / 7) * 7 }, (_, i) =>
    dayString(new Date(year, m - 1, i - leading + 1)),
  )
}
export function reviewQueue(pages, options = {}, today = dayString()) {
  const { tags, exclude, from, through, count = 10, inbox = false, dueOnly = false } = options
  const wanted = unique(tags).map((t) => t.replace(/^#/, ''))
  const skipped = unique(exclude).map((p) => p.replace(/\/+$/, ''))
  const due = (p) => p.attributes?.下次回顾 || p.attributes?.复习日期
  const last = (p) => p.attributes?.上次回顾 || ''
  return pages
    .filter((p) => {
      if (p.deletedAt || p.archived || due(p) > today || last(p) === today) return false
      if (dueOnly && !due(p)) return false
      if (inbox && p.path.includes('/') && !/^(速记|对话|会议|待办|摘录)\//.test(p.path)) return false
      if (skipped.some((folder) => p.path.startsWith(folder + '/'))) return false
      const day = dayString(new Date(p.createdAt))
      if ((from && day < from) || (through && day > through)) return false
      return !wanted.length || p.tags.some((tag) => wanted.some((t) => tag === t || tag.startsWith(t + '/')))
    })
    .sort(
      (a, b) =>
        (due(a) || '9999').localeCompare(due(b) || '9999') ||
        last(a).localeCompare(last(b)) ||
        a.createdAt.localeCompare(b.createdAt),
    )
    .slice(0, Math.min(100, Math.max(1, Number(count) || 10)))
}
