import { DateTime } from 'luxon'

const batchSize = 12
const zone = 'Asia/Shanghai'

function firstDay(request, now) {
  const phrase = /今天|今日|明天|明日|后天|\d{4}[-./年]\d{1,2}[-./月]\d{1,2}日?/g
  const source = request.replace(/\s+/g, '')
  const matches = [...source.matchAll(phrase)].filter(
    (m) =>
      /^(?:开始|起算|起|算作|算|当作|作为|设为|为|是|做)?(?:第一天|第1天|Day1(?!\d))|^(?:开始|起)/i.test(
        source.slice(m.index + m[0].length),
      ) ||
      /(?:第一天|第1天|Day1|起始日|开始日期)(?:设为|为|是|定在|从|[:=])$/i.test(source.slice(0, m.index)),
  )
  if (!matches.length || new Set(matches.map((m) => m[0])).size !== 1) return null
  const anchor = matches[0][0]
  const date = anchor.match(/^(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})/)
  if (date) {
    const [, year, month, day] = date.map(Number)
    const explicit = DateTime.fromObject({ year, month, day }, { zone })
    return explicit.isValid ? explicit : null
  }
  const relative = DateTime.isDateTime(now)
    ? now.setZone(zone)
    : DateTime.fromISO(String(now).replace(' ', 'T'), { zone })
  return relative.isValid
    ? relative.plus({ days: anchor === '后天' ? 2 : anchor.startsWith('明') ? 1 : 0 })
    : null
}

function detailRows(lines) {
  const days = []
  const table = []
  const dates = []
  const list = []
  let inTable = false
  for (const [index, line] of lines.entries()) {
    const match =
      /^(?:\||[-+•*]|\d+[.)、])?\s*(?:day\s*(\d{1,4})(?!\d)|第\s*(\d{1,4})\s*天)(?!\s*[-–—~至]\s*\d)/i.exec(
        line,
      )
    if (match) days.push({ index, day: Number(match[1] || match[2]) })
    if (
      line.includes('|') &&
      line
        .replace(/^\||\|$/g, '')
        .split('|')
        .every((cell) => /^:?-+:?$/.test(cell.trim()))
    ) {
      inTable = true
      continue
    }
    if (!line.includes('|')) inTable = false
    if (inTable) table.push({ index })
    if (/^\|?\s*(?:\d{4}[-./年])?\d{1,2}[-./月]\d{1,2}日?(?:[\s|:：]|$)/.test(line)) dates.push({ index })
    if (/^(?:[-*+•]\s+|\(?\d{1,4}[.)、]\s*|第\s*\d+\s*[项条]\s*)\S/.test(line)) list.push({ index })
  }
  if (days.some(({ day }, i) => day !== i + 1)) return []
  if (days.length) return days
  if (table.length > batchSize) return table
  return dates.length > batchSize ? dates : list
}

// Associate each group's heading, instructions and table header with its
// detail rows, leaving the introduction and final user request global.
function groupsOf(lines, details) {
  const groups = new Map()
  const heading =
    /^#{0,6}\s*(?:第\s*[\d一二三四五六七八九十]+\s*(?:周|阶段|组|部分)|(?:week|phase|group|stage)\s*\d+)/i
  let group = null
  let inHeader = false
  for (const [i, line] of lines.entries()) {
    if (details.has(i)) {
      if (group !== null) groups.set(i, group)
      inHeader = false
    } else if (heading.test(line)) {
      group = i
      groups.set(i, group)
      inHeader = true
    } else if (inHeader && !/创建|新建|添加|生成|制定|里程碑/.test(line)) {
      groups.set(i, group)
    }
  }
  return groups
}

// A split is optional. Ambiguous or mixed intents stay on the ordinary
// single-message route so a quoted plan cannot turn a question into a write.
function creationIntent(request) {
  const text = request.replace(/[ \t]/g, '')
  if (!/待办|任务/.test(text)) return null
  if (
    /[?？]\s*$|只读|只(?:想|做|问|分析)|仅供|是否|能否|可否|能不能|可不可以|要不要|该不该|如何|怎么|为什么|你觉得|假如|仅演示|例子是/.test(
      text,
    )
  )
    return null
  if (
    /(?:不要|请勿|不用|不想|不需要|不必|无需|先不|(?<!分)别|禁止|不再|暂不|不能).{0,10}(?:建|生成|设|列|添加|安排|待办|任务|项目|操作|执行|写入|落库)/.test(
      text,
    )
  )
    return null
  if (
    /(?:已有|现有|当前|原有|之前|删除|修改|更改|更新|调整|取消|重排|重新安排|标记|移除|迁移|完成|暂停|恢复).{0,15}(?:项目|任务|待办)|学习计划|学习卡片/.test(
      text,
    )
  )
    return null
  if (text.includes('项目')) {
    if (
      /(?:多个|几个|不同|分别|各自|(?:[两二三四五六七八九十2-9]|\d{2,})个|每(?:天|周|阶段|组)).{0,10}项目/.test(
        text,
      )
    )
      return null
    if (
      text.indexOf('项目') !== text.lastIndexOf('项目') ||
      /(?:任务到|待办到|添加到|加到|建到|转入|放入|加入|关联到|录入到|归入|导入到).{0,28}项目/.test(text)
    )
      return null
    return /(?:创建|新建|建立|新增|建|添加|生成|设立|做成|建成)[^,。;!?]{0,32}项目/.test(text)
      ? { newProject: true }
      : null
  }
  if (/里程碑/.test(text)) return null
  return /(?:创建|新建|建立|新增|建|添加|生成|设为|做成|拆(?:解|分)?[成为]|制定|转成|转为|录入|导入|列为)[^,。;!?]{0,32}(?:任务|待办)/.test(
    text,
  )
    ? { newProject: false }
    : null
}

function instructions(newProject, first) {
  if (!newProject) return '本批只生成独立 task 创建提案，dependsOn 为 null，不填写 projectId。'
  if (first)
    return '首项创建一个覆盖完整计划的 project。仅在用户要求时，本批为整个计划一次生成全部里程碑。未要求时不生成里程碑。每个 task 和 milestone 的 dependsOn 均为 0，不填写 projectId。'
  return '本批只能创建 task，不再生成项目、里程碑或其他操作。每项 dependsOn 为 null，changes 中添加 {"field":"projectId","value":"__batch_project__"}，关联首批新建的总项目。'
}

// Only normalize for pattern matching. The model must quote the original
// spelling, punctuation and Markdown markers as evidence.
export function planProposalBatches(text, now) {
  if (typeof text !== 'string') return null
  const raw = text.split('\n')
  const lines = raw.map((s) =>
    s
      .normalize('NFKC')
      .replace(/\\/g, '')
      .trim()
      .replace(/^\*\s+/, '- ')
      .replace(/[*_]/g, ''),
  )
  const entries = detailRows(lines)
  if (entries.length <= batchSize) return null
  const details = new Set(entries.map((entry) => entry.index))
  const request = lines.filter((_, i) => !details.has(i)).join('\n')
  const intent = creationIntent(request)
  if (!intent) return null
  const { newProject } = intent
  const groups = groupsOf(lines, details)
  const span = entries.at(-1).day
  const start = span && firstDay(request, now)
  const dateOf = (day) => start.plus({ days: day - 1 }).toISODate()
  const weekEnds = start
    ? entries.filter((e) => e.day % 7 === 0 || e.day === span).map((e) => `Day ${e.day}=${dateOf(e.day)}`)
    : []
  const count = Math.ceil(entries.length / batchSize)
  return Array.from({ length: count }, (_, index) => {
    const items = entries.slice(index * batchSize, (index + 1) * batchSize)
    const selected = new Set(items.map((entry) => entry.index))
    const presentGroups = new Set(items.map((entry) => groups.get(entry.index)))
    const dayNumbers = span ? items.map((entry) => entry.day) : []
    const dayDates = start ? dayNumbers.map(dateOf) : []
    return {
      text: raw
        .filter((_, i) => {
          if (details.has(i)) return selected.has(i)
          const group = groups.get(i)
          return group === undefined || presentGroups.has(group) || (index === 0 && newProject && group === i)
        })
        .join('\n'),
      detailLines: items.map((entry) => raw[entry.index].replace(/\r$/, '')),
      instruction: [
        `第 ${index + 1}/${count} 批，仅处理本批明细，其他组的标题与规则只作全局背景。`,
        span
          ? `本轮共有 ${span} 天，本批为 Day ${dayNumbers.join('、')}。以原文指定的首日为 Day 1，今天统一按 now 和 timeZone 计算。Day N 为首日后 N-1 个自然日，休息日计入天数。不得从本批首日或周一重新起算。原文未指定首日时不得臆造日期。`
          : `计划共有 ${entries.length} 条，本批为第 ${index * batchSize + 1} 至 ${index * batchSize + items.length} 条。每条使用原文时间，未指定时不得臆造日期。`,
        ...(start
          ? [`Day 1=${dateOf(1)}，Day ${span}=${dateOf(span)}。本批计划日依次为 ${dayDates.join('、')}。`]
          : []),
        ...(index === 0 && newProject && weekEnds.length ? [`全程各周末日为 ${weekEnds.join('、')}。`] : []),
        instructions(newProject, index === 0),
        '保持全局顺序，仅生成用户明确要求的操作。每项 evidence 必须逐字连续摘自 text 的同一行，保留原文符号。task 的 evidence 必须取自对应明细行，包含原有序号或能唯一识别此行的文字。',
      ].join('\n'),
      newProject,
      dayNumbers,
      dayDates,
    }
  })
}
