import { DateTime } from 'luxon'
import { taskDelayDate, taskStatus } from './task-status.mjs'

export function focusDay(session) {
  const when = session.endedAt || session.startedAt
  return when ? DateTime.fromISO(when, { zone: 'Asia/Shanghai' }).toISODate() : null
}

export function focusHistory(focus) {
  return [...(focus?.recent || []), ...(focus?.older || [])]
}

export const LEARNING_PLAN_STATUSES = ['active', 'paused', 'completed', 'cancelled']
export const LEARNING_STAGE_STATUSES = ['active', 'completed']
export const LEARNING_ENTRY_TYPES = ['evidence', 'reflection', 'both']

export const learningTemplates = [
  {
    id: 'blank',
    name: '空白计划',
    hint: '自己从零组织阶段和待办',
    stages: [],
  },
  {
    id: 'skill',
    name: '技能实战',
    hint: '基础概念 → 动手练习 → 综合小项目',
    stages: [
      { title: '阶段一：核心概念打底', goal: '掌握核心语法、术语与基本心智模型' },
      { title: '阶段二：刻意练习与拆解', goal: '完成关键场景的动手练习并记录常见踩坑' },
      { title: '阶段三：独立实战输出', goal: '交付一个可验证的完整作品或复盘总结' },
    ],
  },
  {
    id: 'book',
    name: '精读一本书',
    hint: '通览框架 → 分章精读 → 费曼输出',
    stages: [
      { title: '阶段一：搭建全书框架', goal: '梳理目录、核心问题与阅读重点' },
      { title: '阶段二：分章精读与批注', goal: '逐章沉淀关键论点、案例与质疑' },
      { title: '阶段三：复盘与实践迁移', goal: '用自己的话复述核心思想并落到实际行动' },
    ],
  },
  {
    id: 'exam',
    name: '备考冲刺',
    hint: '考纲梳理 → 专题刷题 → 模拟复盘',
    stages: [
      { title: '阶段一：考纲与知识扫盲', goal: '覆盖核心考点，标出薄弱模块' },
      { title: '阶段二：真题训练与错题归因', goal: '按专题练题并整理高频失分点' },
      { title: '阶段三：限时模拟与查漏补缺', goal: '按考试节奏完成模拟并复盘薄弱项' },
    ],
  },
  {
    id: 'language',
    name: '语言日常积累',
    hint: '高频输入 → 模仿跟读 → 主题输出',
    stages: [
      { title: '阶段一：词汇与基础语感', goal: '建立每日输入习惯与高频表达积累' },
      { title: '阶段二：精听精读与跟读', goal: '拆解真实语料并记录易混表达' },
      { title: '阶段三：实战表达与复盘', goal: '完成口语/写作输出并留存练习证据' },
    ],
  },
]

export const focusPresets = [
  { id: 'classic', label: '经典 25 / 5', focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsPerCycle: 4 },
  { id: 'deep', label: '深度 45 / 10', focusMinutes: 45, shortBreakMinutes: 10, longBreakMinutes: 20, roundsPerCycle: 3 },
  { id: 'long', label: '长专注 50 / 10', focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 20, roundsPerCycle: 3 },
]

export const reflectionTemplate = `【今天学了什么】
-\x20

【费曼一句话复述】
-\x20

【遇到的卡点 / 疑问】
-\x20

【下次行动】
- `

export function hasEvidence(entry) {
  if (!entry || entry.deletedAt) return false
  if (entry.entryType === 'evidence' || entry.entryType === 'both') return true
  return Boolean(entry.evidenceText?.trim() || entry.evidenceUrl?.trim() || entry.attachments?.length)
}

export function hasReflection(entry) {
  if (!entry || entry.deletedAt) return false
  if (entry.entryType === 'reflection' || entry.entryType === 'both') return true
  return Boolean(entry.reflection?.trim())
}

export function formatDuration(minutes) {
  const mins = Math.max(0, Math.round(Number(minutes) || 0))
  if (mins < 60) return `${mins} 分钟`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
}

export function formatTimer(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

function isoDateDiff(earlierIso, laterIso) {
  if (!earlierIso || !laterIso) return null
  const [y1, m1, d1] = earlierIso.split('-').map(Number)
  const [y2, m2, d2] = laterIso.split('-').map(Number)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000)
}

function mondayOf(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const offset = (dt.getUTCDay() + 6) % 7
  dt.setUTCDate(dt.getUTCDate() - offset)
  return dt.toISOString().slice(0, 10)
}

export function computePlanSummary(
  plan,
  stages = [],
  tasks = [],
  entries = [],
  focusSessions = [],
  today,
  { cards = [], blockers = [] } = {},
) {
  const liveStages = stages
    .filter((s) => !s.deletedAt && s.planId === plan.id)
    .sort((a, b) => a.ordinal - b.ordinal || String(a.createdAt).localeCompare(String(b.createdAt)))
  const liveTasks = tasks.filter((t) => !t.deletedAt && t.learningPlanId === plan.id)
  const liveEntries = entries
    .filter((e) => !e.deletedAt && e.planId === plan.id)
    .sort((a, b) => String(b.studiedOn).localeCompare(String(a.studiedOn)) || String(b.createdAt).localeCompare(String(a.createdAt)))
  const liveCards = cards.filter((c) => !c.deletedAt && c.planId === plan.id)
  const dueCards = liveCards.filter((c) => !c.suspended && (!c.nextReviewDate || c.nextReviewDate <= today))
  const openBlockers = blockers.filter((b) => !b.deletedAt && b.planId === plan.id && b.status === 'open')
  const loggedSessionIds = new Set(liveEntries.map((e) => e.focusSessionId).filter(Boolean))
  const unloggedSessions = (focusSessions || []).filter(
    (s) => s.planId === plan.id && s.status === 'completed' && !s.loggedEntryId && !loggedSessionIds.has(s.id) && s.elapsedSeconds >= 60,
  )

  const totalStages = liveStages.length
  const completedStages = liveStages.filter((s) => s.status === 'completed').length
  const activeStage = liveStages.find((s) => s.status === 'active') || null

  const openTasks = liveTasks.filter((t) => t.status === 'active')
  const completedTasks = liveTasks.filter((t) => t.status === 'completed').length
  const totalTasks = liveTasks.filter((t) => t.status !== 'cancelled').length
  const overdueTasks = openTasks
    .filter((t) => taskStatus(t, today) === 'delayed')
    .sort((a, b) => taskDelayDate(a).localeCompare(taskDelayDate(b)))

  const evidenceCount = liveEntries.filter(hasEvidence).length
  const reflectionCount = liveEntries.filter(hasReflection).length

  const weekStart = today ? mondayOf(today) : null
  let totalMinutes = 0
  let weekMinutes = 0
  const activeDays = new Set()
  const weekDays = new Set()

  for (const e of liveEntries) {
    const mins = e.durationMinutes || 0
    totalMinutes += mins
    if (e.studiedOn) activeDays.add(e.studiedOn)
    if (weekStart && e.studiedOn >= weekStart && e.studiedOn <= today) {
      weekMinutes += mins
      weekDays.add(e.studiedOn)
    }
  }
  for (const s of unloggedSessions) {
    const mins = Math.max(1, Math.round(s.elapsedSeconds / 60))
    const day = focusDay(s)
    totalMinutes += mins
    if (day) activeDays.add(day)
    if (weekStart && day >= weekStart && day <= today) {
      weekMinutes += mins
      weekDays.add(day)
    }
  }

  const sortedDays = [...activeDays].sort()
  const lastStudiedOn = sortedDays.at(-1) || null
  const stalledDays = lastStudiedOn && today ? Math.max(0, isoDateDiff(lastStudiedOn, today)) : null

  const nextSteps = []
  if (plan.status === 'active') {
    if (overdueTasks.length) {
      const first = overdueTasks[0]
      nextSteps.push({
        kind: 'overdue_task',
        title: `优先处理逾期待办：${first.title}`,
        detail: `${taskDelayDate(first) === first.planDate ? '原计划' : '截止日'} ${taskDelayDate(first)}，当前共有 ${overdueTasks.length} 条延误的学习待办。`,
        taskId: first.id,
        stageId: first.learningStageId || null,
      })
    } else if (openTasks.length) {
      const stageTasks = activeStage
        ? openTasks.filter((t) => t.learningStageId === activeStage.id)
        : []
      const pool = stageTasks.length ? stageTasks : openTasks
      const pick = [...pool].sort((a, b) => {
        const da = a.planDate || a.dueDate || '9999-12-31'
        const db = b.planDate || b.dueDate || '9999-12-31'
        return da.localeCompare(db)
      })[0]
      nextSteps.push({
        kind: 'next_task',
        title: `继续下一步：${pick.title}`,
        detail: activeStage && pick.learningStageId === activeStage.id
          ? `属于「${activeStage.title}」${pick.planDate ? ` · 计划 ${pick.planDate}` : ''}`
          : pick.planDate
            ? `计划日期 ${pick.planDate}`
            : '可以开启一个番茄钟直接推进这条待办。',
        taskId: pick.id,
        stageId: pick.learningStageId || null,
      })
    } else if (totalStages === 0) {
      nextSteps.push({
        kind: 'add_stage',
        title: '拆分学习阶段与首批待办',
        detail: '先列出 2–3 个清晰阶段，或直接去对话让 AI 按你的习惯生成计划。',
      })
    } else {
      nextSteps.push({
        kind: 'add_task',
        title: activeStage ? `为「${activeStage.title}」安排下一步待办` : '安排下一条学习待办',
        detail: '目前没有进行中的学习待办，补充下一步具体行动即可继续推进。',
        stageId: activeStage?.id || null,
      })
    }

    if (dueCards.length > 0) {
      nextSteps.push({
        kind: 'review_cards',
        title: `今日有 ${dueCards.length} 张待复习卡片`,
        detail: '按间隔复习节奏及时巩固，防止遗忘。',
      })
    }
    if (openBlockers.length > 0) {
      nextSteps.push({
        kind: 'resolve_blocker',
        title: `攻克卡点：${openBlockers[0].title}`,
        detail: `当前有 ${openBlockers.length} 个未解决疑问，可向 AI 提问或在解决后转为复习卡。`,
        blockerId: openBlockers[0].id,
      })
    }
    if (completedTasks > 0 && evidenceCount === 0) {
      nextSteps.push({
        kind: 'add_evidence',
        title: '补记一条进度证据或学习心得',
        detail: `已完成 ${completedTasks} 条学习待办，但尚未留存进度证据或复盘心得。`,
        stageId: activeStage?.id || null,
      })
    } else if (stalledDays != null && stalledDays >= 3) {
      nextSteps.push({
        kind: 'resume_focus',
        title: `已间隔 ${stalledDays} 天未记录学习，开启一次短专注`,
        detail: `上次记录日期为 ${lastStudiedOn}，建议先用 25 分钟番茄钟找回手感。`,
        stageId: activeStage?.id || null,
      })
    }
  } else if (plan.status === 'paused') {
    nextSteps.push({
      kind: 'resume_plan',
      title: '该学习计划当前已暂停',
      detail: '准备好后可恢复为「进行中」，原有阶段、待办与学习记录均已保留。',
    })
  }

  return {
    totalStages,
    completedStages,
    activeStage,
    totalTasks,
    completedTasks,
    openTasksCount: openTasks.length,
    overdueCount: overdueTasks.length,
    entryCount: liveEntries.length,
    evidenceCount,
    reflectionCount,
    cardCount: liveCards.length,
    dueCardsCount: dueCards.length,
    openBlockersCount: openBlockers.length,
    totalMinutes,
    weekMinutes,
    weekDays: weekDays.size,
    lastStudiedOn,
    stalledDays,
    nextSteps: nextSteps.slice(0, 3),
  }
}
