import React, { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Plus, LoaderCircle } from 'lucide-react'
import { taskStatusLabels } from '../shared/task-status.mjs'
import './pages-shell.css'
export const AppContext = createContext(null)
export function useStack() {
  return useContext(AppContext)
}
export const proposalTitle = (p) =>
  p.kind === 'note' ? p.changes.path : p.before?.title || p.changes.title
export const labels = {
  focusReview: '专注记录',
  task: '待办',
  project: '项目',
  learningPlan: '学习计划',
  learningStage: '学习阶段',
  learningEntry: '学习记录',
  learningCard: '复习卡片',
  learningResource: '学习资料',
  learningBlocker: '疑问卡点',
  learningReviewSettings: '复习提醒',
  automation: '定时任务',
  meeting: '会议',
  note: '笔记',
  automationRun: '定时任务报告',
  conversation: '对话',
  githubRepo: 'GitHub Stars',
  extension: '行业扩展',
  memory: '记忆',
  person: '联系人',
  personField: '人脉字段',
  relationType: '关系类型',
  projectCategory: '项目分类',
  birthdaySettings: '提醒设置',
  archived: '已停用',
  customFields: '补充信息',
  relation: '关系',
  organization: '组织',
  jobTitle: '职位',
  phone: '电话',
  email: '邮箱',
  handle: '微信等',
  fromId: '一方',
  toId: '另一方',
  milestone: '里程碑',
  create: '新建',
  append: '追加到',
  update: '修改',
  attach: '添加附件到',
  cancel: '取消',
  complete: '完成',
  pause: '暂停',
  resume: '恢复',
  install: '安装',
  uninstall: '卸载',
  delete: '移入回收站',
  restore: '恢复',
  undo: '撤回',
  purge: '永久删除',
  active: '进行中',
  today: '今日',
  overdue: '已逾期',
  paused: '已暂停',
  ...taskStatusLabels,
  candidate: '观察候选',
  confirmed: '正式偏好',
  evidence: '进度证据',
  reflection: '心得体会',
  both: '证据与心得',
  concept: '知识点',
  feynman: '费曼自测',
  mistake: '错题',
  sm2: '自适应 SM-2',
  ebbinghaus: '艾宾浩斯曲线',
  book: '书籍',
  course: '课程',
  video: '视频',
  article: '文章',
  paper: '论文',
  local: '本地资料',
  planned: '想学',
  in_progress: '在学',
  open: '待解决',
  resolved: '已解决',
  goal: '目标',
  description: '说明',
  attachments: '附件',
  status: '状态',
  title: '内容',
  planDate: '计划日期',
  planTime: '计划时间',
  dueDate: '截止日期',
  startDate: '计划开始',
  targetDate: '目标日期',
  studiedOn: '实际学习日',
  durationMinutes: '学习时长',
  weeklyGoalMinutes: '每周目标时长',
  weeklyGoalDays: '每周目标天数',
  entryType: '记录类型',
  evidenceText: '进度证据',
  evidenceUrl: '参考链接',
  ordinal: '阶段顺序',
  planId: '所属学习计划',
  stageId: '所属阶段',
  taskId: '关联待办',
  learningPlanId: '关联学习计划',
  learningStageId: '关联学习阶段',
  cardType: '卡片类型',
  front: '正面（问题 / 概念）',
  back: '背面（答案 / 要点）',
  scheduleMode: '复习算法',
  ebbinghausSteps: '艾宾浩斯间隔（天）',
  nextReviewDate: '下次复习日期',
  suspended: '复习状态',
  resourceType: '资料类型',
  url: '资料链接',
  unit: '进度单位',
  progressCurrent: '当前进度',
  progressTotal: '总进度',
  notes: '评注',
  detail: '详细说明',
  resolution: '我的解答',
  mentorId: '请教对象',
  recommenderId: '推荐人',
  remindAt: '提醒时间',
  autoRemind: '自动提醒',
  projectId: '关联项目',
  categoryId: '项目分类',
  priority: '优先级',
  tags: '标签',
  scope: '适用范围',
  pinned: '常驻核心画像',
  category: '记忆分类',
  persona: '身份画像',
  preference: '通用偏好',
  habit: '作息习惯',
  constraint: '原则红线',
  context: '阶段背景',
  validFrom: '开始日期',
  validUntil: '结束日期',
  pending: '待确认',
  waiting: '等待关联审批',
  executed: '已执行',
  rejected: '已拒绝',
  failed: '失败',
  high: '高',
  low: '低',
  medium: '中',
}
export const reminderNames = {
  pending: '待提醒',
  sending: '投递中',
  sent: '已发出',
  failed: '发送失败',
  unknown: '送达未核实',
  missed: '已错过',
  skipped: '已跳过',
}
// Reuse formatters across long task, chat and history lists.
const dateOptions = { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }
const dateOnly = new Intl.DateTimeFormat('zh-CN', dateOptions)
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  ...dateOptions,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
export const formatDate = (date, time = false) =>
  date ? (time ? dateTime : dateOnly).format(new Date(date)).replaceAll('/', '-') : ''
export const shortDate = (date, today) =>
  date === today ? '今天' : date?.slice(5).replace('-', '月').replace(/^0/, '') + '日'
export const go = (hash) => {
  window.location.hash = hash
}
export async function api(path, body, { signal } = {}) {
  const response = await fetch(
    '/api/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
          body: JSON.stringify(body),
          signal,
        }
      : { signal },
  )
  // A few endpoints may return an empty body or a proxy-generated HTML error
  // page. Parsing through `response.json()` directly turns those failures into
  // an unhelpful SyntaxError and hides the actual HTTP status from the UI.
  // Keep the transport helper predictable by accepting either JSON or text.
  const contentType = response.headers.get('content-type') || ''
  let result = null
  if (response.status !== 204) {
    const text = await response.text()
    if (text) {
      if (contentType.includes('json')) {
        try {
          result = JSON.parse(text)
        } catch {
          if (response.ok) throw new Error('服务响应不完整，请稍后重试。')
          result = { error: text }
        }
      } else {
        result = { error: text }
      }
    }
  }
  if (!response.ok) {
    const message =
      (result && typeof result === 'object' && (result.error || result.message)) ||
      `请求失败（${response.status}）`
    throw Object.assign(new Error(String(message)), { status: response.status, details: result })
  }
  return result
}
let surfaceDepth = 0

export function PageShell({
  title,
  subtitle = '',
  badge = null,
  headerActions = null,
  onBack,
  backLabel = '返回',
  className = '',
  children,
}) {
  const ref = useRef(null)
  useEffect(() => {
    const root = ref.current
    // Keep touch screens clear of the software keyboard until a field is tapped.
    const target = matchMedia('(pointer: coarse)').matches
      ? root.closest('[data-page-surface]')
      : root.querySelector('[data-focus]') || root.closest('[data-page-surface]')
    target?.focus({ preventScroll: true })
  }, [])
  return (
    <div ref={ref} className={'soul-page-shell ' + className} aria-label={title}>
      <header className="soul-page-header">
        <div className="soul-page-header-inner">
          <div className="soul-page-title-group">
            {onBack && (
              <button type="button" className="soul-page-back" onClick={onBack} aria-label={backLabel}>
                <ArrowLeft size={15} />
                {backLabel}
              </button>
            )}
            <div className="soul-page-heading">
              <h1>
                <span>{title}</span>
                {badge}
              </h1>
              {subtitle && <p className="soul-page-subtitle">{subtitle}</p>}
            </div>
          </div>
          {headerActions && <div className="soul-page-actions">{headerActions}</div>}
        </div>
      </header>
      <div className="soul-page-content">{children}</div>
    </div>
  )
}

/**
 * Full-page replacement for legacy Modal dialogs:
 * Renders as a dedicated full-viewport workspace page beneath the main navigation
 * with sticky header, Back navigation, Escape support, and ZERO dimmed popup overlays.
 */
export function Modal({
  title,
  subtitle = '',
  badge = null,
  headerActions = null,
  onClose,
  children,
  className = '',
  embedded = false,
  card = true,
}) {
  const ref = useRef(null)
  const depthRef = useRef(0)
  // Refreshing app state should not move the cursor back to the first field.
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])

  useLayoutEffect(() => {
    if (embedded) return
    const opener = document.activeElement
    return () => {
      queueMicrotask(() => {
        if (opener?.isConnected && document.activeElement === document.body)
          opener.focus({ preventScroll: true })
      })
    }
  }, [embedded])

  useEffect(() => {
    if (!embedded) surfaceDepth += 1
    depthRef.current = embedded ? 0 : surfaceDepth
    const onKey = (e) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        depthRef.current === surfaceDepth &&
        !document.querySelector('.appearance-panel:popover-open,.app-library:popover-open')
      ) {
        e.preventDefault()
        e.stopPropagation()
        closeRef.current?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (!embedded) surfaceDepth = Math.max(0, surfaceDepth - 1)
    }
  }, [embedded])

  const inner = (
    <PageShell
      title={title}
      subtitle={subtitle}
      badge={badge}
      headerActions={headerActions}
      onBack={onClose}
      backLabel="返回"
      className={className}
    >
      {card ? <div className="soul-page-card">{children}</div> : children}
    </PageShell>
  )

  if (embedded) return inner

  return createPortal(
    <section
      ref={ref}
      role="region"
      aria-label={title}
      data-page-surface="true"
      tabIndex={-1}
      className={'soul-subpage ' + (className || '') + (depthRef.current > 1 ? ' is-top' : '')}
    >
      {inner}
    </section>,
    document.body,
  )
}
// Keep validation and actions in view while the fields scroll independently.
export function EditorForm({ className = 'editor', onSubmit, children, error, actions }) {
  return (
    <form className={className + ' sheet-form'} onSubmit={onSubmit}>
      <div className="record-fields">{children}</div>
      {error && (
        <div role="alert" className="warning">
          {error}
        </div>
      )}
      <footer className="actions">{actions}</footer>
    </form>
  )
}

export function SmallAdd({ onClick, label }) {
  return (
    <button className="icon" title={label} aria-label={label} onClick={onClick}>
      <Plus />
    </button>
  )
}
export function Busy() {
  return <LoaderCircle className="spin" size={17} />
}
export function Badge({ status }) {
  return <span className={'badge ' + status}>{labels[status]}</span>
}
export function Empty({ children, icon: Icon, title, action }) {
  if (!Icon) return <div className="empty">{children}</div>
  return (
    <div className="empty illustrated">
      <span className="empty-mark" aria-hidden="true">
        <i />
        <i />
        <span>
          <Icon size={30} strokeWidth={1.6} />
        </span>
      </span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}
export const colorFor = (id) =>
  ['#8774e6', '#e49b5e', '#51a892', '#e07182', '#6499ce'][
    Number.isFinite(Number.parseInt(String(id || '')[0], 16))
      ? Number.parseInt(String(id || '')[0], 16) % 5
      : 0
  ]
export function Dot({ id }) {
  return <span className="dot" style={{ background: colorFor(id) }} />
}
