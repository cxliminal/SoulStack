export { resolveTime } from './reminder-time.mjs'
import { local, zone, check } from './db.mjs'
import { autoReminderSummary, queryTasks, remindersFor } from './task-query.mjs'
import { TASK_STATE_ORDER, taskStatus, taskStatusInfo } from '../shared/task-status.mjs'
import { hybridRetrieveMemories, selectCoreMemories } from './memory-retrieval.mjs'

const canonical = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/旅行|出游/g, '旅游')
    .replace(/旅馆|酒店/g, '住宿')
    .replace(/学英语|英语练习/g, '英语学习')
function tokens(t) {
  const result = new Set(t.match(/[a-z0-9]{2,}/g) || [])
  for (const [, pair] of t.matchAll(/(?=([\p{Script=Han}]{2}))/gu))
    if (
      pair &&
      !/^(以后|优先|我想|喜欢|今天|今晚|明天|早上|晚上|请问|以后|这个|要把|习惯|提醒|怎么|时候|每天|这周|本周|什么|下次|如何|希望|偏好|尽量|安排|可以|帮我|附近|记住|更喜|我更)$/.test(
        pair,
      )
    )
      result.add(pair)
  return result
}
// Lexical ranking is only for ordinary records. Memory ranking and its
// date-sensitive preference matching are handled by hybridRetrieveMemories.
function rankRecords(list, text) {
  const query = canonical(text)
  const queryWords = tokens(query)
  const ranked = []
  for (const record of list) {
    const title = canonical(record.title)
    const haystack =
      record.tags?.length || record.scope
        ? canonical([record.title, ...(record.tags || []), record.scope].filter(Boolean).join(' '))
        : title
    let score = title && query.includes(title) ? 100 : 0
    for (const word of tokens(haystack)) if (queryWords.has(word)) score++
    if (score) ranked.push({ record, score })
  }
  return ranked.sort((a, b) => b.score - a.score).map(({ record }) => record)
}

const contact = (r) => r.kind === 'person' || r.kind === 'relation'
const comparable = (value) => value.normalize('NFKC').toLowerCase().replace(/\s/g, '')

// Require the entire request to be a lookup of one named attribute. In particular,
// reminders, writes and "show this contact's profile" do not disclose field values.
export function requestedPersonField(r, text) {
  if (r.kind !== 'person' || !r.customFields?.length) return
  const query = comparable(text).replace(/[「」『』“”"']/g, '')
  const who = RegExp.escape(comparable(r.title))
  const prefix =
    '^(?:请问|请|麻烦)?(?:帮我|给我|我想|想要)?(?:查一下|查询|查查|查|看一下|看看|查看|告诉我|显示|知道|问一下)?(?:联系人|人脉里的)?' +
    who +
    '的?(?:(?:自定义)?字段[:,]?)?'
  const suffix =
    '(?:的?值|的?内容)?(?:(?:是|为|在)?(?:多少|什么|哪天|哪一天|哪年|哪一年|什么时候|几月几号|几月几日|几号|几月|哪里|哪儿|哪个|谁|啥|怎样))?(?:呢|吗)?[?.。!]*$'
  const matches = r.customFields.filter((item) => {
    if (item.archived) return false
    const name = comparable(item.name)
    return query.includes(name) && new RegExp(prefix + RegExp.escape(name) + suffix).test(query)
  })
  if (matches.length !== 1) return
  const { name, value } = matches[0]
  return { name, value }
}

// Leave homonyms together for disambiguation. Short names contained inside a
// longer name do not identify a second person unless explicitly mentioned too.
function namedPeople(people, query, selected) {
  const matches = new Set()
  const titles = new Set(
    people.map((p) => comparable(p.title)).filter((name) => name && query.includes(name)),
  )
  const used = new Uint8Array(query.length)
  for (const name of [...titles].sort((a, b) => b.length - a.length)) {
    if (name === '我' && !/联系人我|名叫我|叫做我/.test(query)) continue
    for (let at = query.indexOf(name); at >= 0; at = query.indexOf(name, at + name.length)) {
      const end = at + name.length
      if (used[at] || used[end - 1]) continue
      matches.add(name)
      used.fill(1, at, end)
    }
  }
  return people.filter((p) => p.id === selected?.id || matches.has(comparable(p.title)))
}

const contactDetails = {
  phone: /电话号码|联系电话|手机号码|手机号|电话|手机|号码|座机|联系方式/,
  email: /邮箱地址|电子邮箱|邮箱|邮件地址|电邮|email|联系方式/,
  handle: /微信号|微信|社交账号|联系方式|账号|qq号?/,
  description: /备注|说明/,
  organization: /工作单位|所在公司|所属公司|所属组织|公司|单位|组织|企业/,
  jobTitle: /工作岗位|职务|职位|岗位|职称|头衔/,
}
const detailName = new RegExp(
  '^(?:' +
    Object.values(contactDetails)
      .map((pattern) => pattern.source)
      .join('|') +
    ')',
)
const deniedDetails =
  /不要|不用|不必|无需|不需要|不想|请别|别给|别发|别说|别告诉|别显示|隐藏|不公开|不显示|禁止|不要公开|别提供|不提供|不允许/
function requestedContactDetails(person, query, selected) {
  const fields = new Set()
  const excluded = new Set()
  const name = comparable(person.title)
  for (const part of query.split(/[。;!?,]/)) {
    if (deniedDetails.test(part)) {
      for (const [key, pattern] of Object.entries(contactDetails)) {
        if (pattern.test(part)) excluded.add(key)
      }
      continue
    }
    const start = part.indexOf(name)
    let rest
    if (start >= 0) rest = part.slice(start + name.length).replace(/^的/, '')
    else if (selected?.id === person.id)
      rest = part.replace(/^(?:请)?(?:查询|查看|显示|告诉我|查一下)?(?:他|她|这位联系人)?的?/, '')
    else continue
    if (
      /^(?:是|在|就职于|任职于)?(?:哪|什么)(?:一?家|个)?(?:公司|单位|企业|组织)(?:上班|工作|的|任职)?(?:呢|呀)?$/.test(
        rest,
      )
    ) {
      fields.add('organization')
    }
    if (/^(?:担任|是|任)(?:什么|哪个)(?:职位|职务|岗位)(?:呢|呀)?$/.test(rest)) fields.add('jobTitle')
    while (rest) {
      const token = rest.match(detailName)?.[0]
      if (!token) break
      rest = rest.slice(token.length)
      const separator = rest.match(/^(?:和|与|以及|、|及)/)?.[0]
      if (
        !separator &&
        !/^(?:的?内容|的?信息|的?值)?(?:是|为|有|写的|写了|记的|记了)?(?:多少|什么|啥|哪个|哪些|几个|吗|有没有|怎么写)?(?:呢|吗|呀|啊)?$/.test(
          rest,
        )
      )
        break
      for (const [key, pattern] of Object.entries(contactDetails)) {
        if (pattern.test(token)) fields.add(key)
      }
      if (!separator) break
      rest = rest.slice(separator.length)
    }
  }
  return fields.difference(excluded)
}

// Contacts never enter the general word-overlap ranking. Build a fresh minimal
// object for the model, so adding new local fields cannot expose them by default.
function peopleContext(live, text, selected, filesOnly) {
  const query = comparable(text)
  const names = (s) => s && query.includes(comparable(s))
  const people = live.filter((r) => r.kind === 'person')
  const byId = new Map(people.map((r) => [r.id, r]))
  const links = live.filter(
    (r) => r.kind === 'relation' && (!r.fromId || byId.has(r.fromId)) && byId.has(r.toId),
  )
  const directory = /人脉|联系人|通讯录|名片|我认识的?人/.test(query)
  const question = /谁|哪些|什么|多少|查询|查一下|查找|看看|列[出下]|有哪些|显示|找出|有没有|[?？]/.test(
    query,
  )
  const named = namedPeople(people, query, selected)
  const label = links.some((r) => names(r.title))
  const linkIntent =
    selected?.kind === 'relation' ||
    /关系|谁认识|认识谁|认识哪些/.test(query) ||
    (label && (question || directory || named.length))
  if (
    !directory &&
    !named.length &&
    !selected &&
    !(question && ((label && /我|谁/.test(query)) || /我认识谁|谁认识我|我有[哪些什么]+关系/.test(query)))
  )
    return { records: [], choices: [] }
  const distinct = []
  for (const group of Map.groupBy(named, (r) => comparable(r.title)).values()) {
    if (group.length === 1) {
      distinct.push(group[0])
      continue
    }
    const exact = group.filter((r) => [r.organization, r.jobTitle, r.phone, r.email, r.handle].some(names))
    const chosen = group.find((r) => r.id === selected?.id) || (exact.length === 1 && exact[0])
    if (!chosen) return { records: [], choices: group }
    distinct.push(chosen)
  }
  const matches = people.filter((r) => names(r.organization) || names(r.jobTitle))
  const targets = distinct.length ? distinct : matches
  const ids = new Set(targets.map((r) => r.id))
  const related = links.filter((r) => {
    if (selected?.kind === 'relation') return r.id === selected.id
    if (!linkIntent || (label && !names(r.title))) return false
    if (ids.size) return ids.has(r.fromId) || ids.has(r.toId)
    return question || directory
  })
  const self = /我和|我与|和我|与我|我跟|跟我|我的|我是|谁是我/.test(query)
  const found = related.filter((r) => {
    if (selected?.kind === 'relation') return true
    if (distinct.length >= 2) return ids.has(r.fromId) && ids.has(r.toId)
    if (self && (distinct.length || label)) return r.fromId === null
    return true
  })
  if (!selected && found.length > 1 && /删除|删掉|移除|修改|改为|改成|更改|更新/.test(query) && linkIntent)
    return { records: [], choices: found }
  const broad = directory && question && !linkIntent && !targets.length
  const recipients = new Set(broad ? people : targets)
  for (const r of found) {
    if (r.fromId) recipients.add(byId.get(r.fromId))
    recipients.add(byId.get(r.toId))
  }
  const ask =
    !filesOnly &&
    !/新建|新增|修改|改为|改成|更新|清空|删除|移除|提醒|待办|给.+打电话|发邮件|加微信|发微信|联系一下|记下|记录|保存|添加|备注为|关系备注|关系说明/.test(
      query,
    )
  const records = [...recipients].map((r) => {
    const item = { kind: r.kind, id: r.id, title: r.title }
    if (!filesOnly && distinct.length === 1 && r === distinct[0]) {
      const field = requestedPersonField(r, text)
      if (field) return { ...item, customFields: [field] }
    }
    const mentionsField = /自定义字段/.test(query) || r.customFields?.some((f) => names(f.name))
    // A profile field is only needed to answer a request about that field.
    // A directory filter may also need the matching organization or role.
    if (ask && !mentionsField && directory && !deniedDetails.test(query)) {
      for (const key of ['organization', 'jobTitle']) {
        if (names(r[key]) || (broad && contactDetails[key].test(query))) item[key] = r[key]
      }
    }
    if (ask && !mentionsField && distinct.includes(r)) {
      for (const key of requestedContactDetails(r, query, selected)) item[key] = r[key]?.slice(0, 240)
    }
    return item
  })
  const relations = found.map((r) => ({
    kind: r.kind,
    id: r.id,
    title: r.title,
    fromId: r.fromId,
    toId: r.toId,
    fromName: byId.get(r.fromId)?.title || '我',
    toName: byId.get(r.toId).title,
    ...(!filesOnly &&
    !deniedDetails.test(query) &&
    question &&
    /关系备注|关系说明/.test(query) &&
    found.length === 1
      ? { description: r.description?.slice(0, 240) }
      : {}),
  }))
  return {
    records: [...records.slice(0, targets.length), ...relations, ...records.slice(targets.length)],
    choices: [],
  }
}

function agentRecord(record) {
  const { notifyChannelIds, autoReminders, reminder, ...item } = record
  if (reminder) item.reminder = { status: reminder.status }
  if (autoReminders) item.autoReminders = autoReminderSummary(record)
  return item
}

export function contextFor(
  rows,
  text,
  focusId = null,
  now = local(),
  { hasFiles = false, holidayCfg = null, channel = 'text' } = {},
) {
  now = now.setZone(zone)
  // Questions like “附件里有哪些待办” are scoped to the files. Include other local
  // records only for a named/selected target or an explicit request to consult local data.
  const filesOnly =
    hasFiles &&
    !/(已有|现有|本机|本地|已保存|已记录|我之前的|我记过的|我的|已创建|Soul\s*Stack)(?:里|中|的|上|所有|全部|今天|今日|当前|有效|\s)*(待办|任务|项目|里程碑|提醒|日程|安排|偏好|记忆|记录|清单|人脉|联系人|通讯录|学习|计划|阶段|心得|证据|卡片|闪卡|错题|复习|资料|卡点|疑问)/i.test(
      text,
    )
  const live = rows.filter(
    (r) =>
      r.kind !== 'personField' &&
      !r.deletedAt &&
      !r.hidden &&
      (!filesOnly || r.id === focusId || (r.title && text.includes(r.title))),
  )
  const today = now.toISODate()
  const eligible = live.filter(
    (r) =>
      r.kind === 'memory' &&
      r.status === 'confirmed' &&
      (!r.validFrom || r.validFrom <= today) &&
      (!r.validUntil || r.validUntil >= today),
  )
  const coreMemories = filesOnly ? [] : selectCoreMemories(eligible, 10)
  const { memories } = hybridRetrieveMemories(eligible, text, now, holidayCfg, { limit: 4 })
  const tags = [...new Set(memories.flatMap((r) => r.tags))]
  const candidates = live.filter((r) => r.kind !== 'memory' && !contact(r))
  const selected = focusId && live.find((r) => r.id === focusId)
  if (focusId) check(selected && selected.kind !== 'memory', '所选记录已不可用，请重新确认。')
  const matched = rankRecords(candidates, text)
  const normalized = comparable(text)
  const named = (r) => r.title && normalized.includes(comparable(r.title))
  const projects = candidates.filter((r) => r.kind === 'project' && r.status === 'active')
  const oldTarget = /旧项目|这个项目|原来的项目/.test(text) && /取消|停掉|不做|关闭|关掉|删除/.test(text)
  const choices = projects.filter(named)
  const needsChoice = oldTarget && !selected && !choices.length
  // Check the full set, even when more than twelve records share a name.
  // Match the same normalization used by the operation guard.
  const grouped = new Map()
  if (!selected)
    for (const r of matched) {
      if (!named(r)) continue
      const key = r.kind + ':' + comparable(r.title)
      const group = grouped.get(key) || []
      group.push(r)
      grouped.set(key, group)
    }
  const same = [...grouped.values()].filter((group) => group.length > 1).flat()
  const network =
    selected && !contact(selected)
      ? { records: [], choices: [] }
      : peopleContext(live, text, selected, filesOnly)
  const taskQuery =
    !selected && !filesOnly && !network.choices.length && !network.records.length
      ? queryTasks(candidates, text, now, holidayCfg, matched)
      : null
  const ambiguous = taskQuery ? [] : network.choices.length ? network.choices : needsChoice ? projects : same
  const query =
    /哪些|列出|查询|查一下|查查|有什么|看看|帮我看|多少|什么安排|有哪些|进度|下一步|抽查|考考|讲解|解答/.test(
      text,
    )
  const asksForRecords =
    /(待办|任务|提醒|项目|里程碑|日程|安排|学习|阶段|心得|证据|课程|备考|复习|卡片|闪卡|错题|资料|卡点|疑问)/.test(
      text,
    )
  const links = /待办|任务|里程碑/.test(text) && matched.filter((r) => r.kind === 'project' && named(r))
  const learningMatched = matched.filter((r) => r.kind === 'learningPlan' && named(r))
  const learningSelected = selected?.kind === 'learningPlan' ? [selected] : learningMatched
  const learningExtras = learningSelected.length
    ? candidates.filter(
        (r) =>
          learningSelected.some((p) => p.id === r.planId || p.id === r.learningPlanId) &&
          [
            'learningStage',
            'task',
            'learningEntry',
            'learningBlocker',
            'learningResource',
            'learningCard',
          ].includes(r.kind),
      )
    : /学习|课程|阶段|心得|证据|复习|备考|卡片|错题|资料|卡点|疑问/.test(text) && query
      ? candidates.filter(
          (r) =>
            (r.kind === 'learningPlan' && r.status !== 'cancelled') ||
            (/卡点|疑问/.test(text) && r.kind === 'learningBlocker' && r.status === 'open') ||
            (/卡片|闪卡|错题|复习|抽查/.test(text) && r.kind === 'learningCard' && !r.suspended),
        )
      : []
  const tomorrow = now.plus({ days: 1 }).toISODate()
  const asksForReminders = /提醒/.test(text)
  const extra = links?.length
    ? candidates.filter((r) => links.some((p) => p.id === r.projectId))
    : learningExtras.length
      ? learningExtras
      : query && asksForRecords
        ? candidates.filter((r) => {
            if (/项目/.test(text) && !/待办|任务/.test(text)) return r.kind === 'project'
            if (r.kind !== 'task') return false
            if (!/已完成|取消|结束|全部|所有/.test(text) && r.status !== 'active') return false
            if (asksForReminders) {
              const date = /明天/.test(text) ? tomorrow : /今天|今日/.test(text) ? today : null
              return remindersFor(r).some((entry) => !date || entry.time.slice(0, 10) === date)
            }
            if (/明天/.test(text)) return [r.planDate, r.dueDate, r.remindAt?.slice(0, 10)].includes(tomorrow)
            return (
              !/今天|今日/.test(text) ||
              [r.planDate, r.dueDate].some((d) => d && d <= today) ||
              r.remindAt?.slice(0, 10) === today
            )
          })
        : []

  // Always-on lightweight workspace snapshot (non-contact, non-filesOnly, non-disambiguation)
  // kept separate from query-matched `records` so the model relies on semantic understanding
  // across arbitrary phrasing or ASR typos without polluting exact query-retrieved records.
  const activeTasks = candidates.filter((r) => r.kind === 'task' && r.status === 'active')
  const taskStatusCounts = Object.fromEntries(TASK_STATE_ORDER.map((state) => [state, 0]))
  for (const r of candidates) if (r.kind === 'task') taskStatusCounts[taskStatus(r, today)]++
  const taskUrgency = (r) => {
    const overdueOrToday =
      (r.planDate && r.planDate <= today) ||
      (r.dueDate && r.dueDate <= today) ||
      r.remindAt?.slice(0, 10) === today
    if (overdueOrToday) return 0
    const isTomorrow =
      r.planDate === tomorrow || r.dueDate === tomorrow || r.remindAt?.slice(0, 10) === tomorrow
    if (isTomorrow) return 1
    if (r.remindAt) return 2
    if (r.priority === 'high') return 3
    if (r.planDate || r.dueDate) return 4
    return 5
  }
  const rankedActiveTasks = [...activeTasks].sort((a, b) => {
    const diff = taskUrgency(a) - taskUrgency(b)
    if (diff !== 0) return diff
    return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
  })
  const activeLearningPlans = candidates.filter((r) => r.kind === 'learningPlan' && r.status === 'active')
  const dueReviewCards = candidates.filter(
    (r) => r.kind === 'learningCard' && !r.suspended && r.nextReviewDate && r.nextReviewDate <= today,
  ).length

  const compactWorkspaceItem = (r) => {
    const item = { id: r.id, kind: r.kind, title: r.title, status: r.status }
    if (r.autoRemind === false) item.autoRemind = false
    if (asksForReminders && r.autoReminders?.length) item.autoReminders = autoReminderSummary(r)
    if (r.kind === 'task') {
      Object.assign(item, taskStatusInfo(r, today), { inProgress: !!r.inProgress })
      if (r.priority) item.priority = r.priority
      if (r.planDate) item.planDate = r.planDate
      if (r.planTime) item.planTime = r.planTime
      if (r.dueDate) item.dueDate = r.dueDate
      if (r.remindAt) item.remindAt = r.remindAt
      if (r.projectId) item.projectId = r.projectId
      if (r.learningPlanId) item.learningPlanId = r.learningPlanId
      if (r.repeatRule) item.repeatRule = r.repeatRule
      if (r.repeatUntil) item.repeatUntil = r.repeatUntil
      if (r.seriesActive) item.seriesActive = true
    } else if (r.kind === 'project') {
      if (r.goal) item.goal = r.goal.slice(0, 120)
      if (r.dueDate) item.dueDate = r.dueDate
    } else if (r.kind === 'learningPlan') {
      if (r.goal) item.goal = r.goal.slice(0, 120)
      if (r.targetDate) item.targetDate = r.targetDate
    }
    return item
  }

  const workspace =
    filesOnly || selected
      ? null
      : {
          ...(taskQuery && { taskQuery: taskQuery.filter }),
          overview: {
            activeTasks: activeTasks.length,
            taskStatusCounts,
            todayOrOverdueTasks: activeTasks.filter((r) => taskUrgency(r) === 0).length,
            activeProjects: projects.length,
            activeLearningPlans: activeLearningPlans.length,
            dueReviewCards,
          },
          activeTasks: rankedActiveTasks.slice(0, 20).map(compactWorkspaceItem),
          activeProjects: projects.slice(0, 8).map(compactWorkspaceItem),
          activeLearningPlans: activeLearningPlans.slice(0, 4).map(compactWorkspaceItem),
        }

  const limit = 12
  const found = taskQuery
    ? taskQuery.records
    : selected
      ? contact(selected)
        ? network.records
        : [selected, ...learningExtras.filter((r) => r.id !== selected.id)]
      : [...new Set([...network.records, ...matched, ...(needsChoice ? projects : []), ...extra])]
  const records = found.slice(0, limit).map((r) =>
    contact(r)
      ? r
      : {
          ...agentRecord(r),
          ...(r.kind === 'task' && taskStatusInfo(r, today)),
          description: r.description?.slice(0, 240),
          goal: r.goal?.slice(0, 160),
          ...(r.evidenceText !== undefined ? { evidenceText: r.evidenceText?.slice(0, 240) } : {}),
          ...(r.reflection !== undefined ? { reflection: r.reflection?.slice(0, 240) } : {}),
          ...(r.front !== undefined ? { front: r.front?.slice(0, 240) } : {}),
          ...(r.back !== undefined ? { back: r.back?.slice(0, 240) } : {}),
          ...(r.detail !== undefined ? { detail: r.detail?.slice(0, 240) } : {}),
          ...(r.resolution !== undefined ? { resolution: r.resolution?.slice(0, 240) } : {}),
          ...(r.notes !== undefined ? { notes: r.notes?.slice(0, 240) } : {}),
        },
  )
  return {
    text,
    focusId,
    now: now.toFormat('yyyy-MM-dd HH:mm'),
    timeZone: zone,
    records,
    ...(workspace ? { workspace } : {}),
    ...(coreMemories.length ? { coreMemories } : {}),
    memories,
    tags,
    truncated: found.length > limit,
    candidates: ambiguous.length > 1 ? ambiguous.map((r) => r.id) : [],
  }
}
