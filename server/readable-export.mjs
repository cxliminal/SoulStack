import { csvCell } from '../shared/dbstudio.mjs'
import { taskStatusText, taskStatus, taskStatusLabels, delayDays } from '../shared/task-status.mjs'
import { check, local, tx } from './db.mjs'
import { list, records } from './store.mjs'
import { withRecordAttachments } from './attachments.mjs'

// Use the same live records and attachment links as the app. Never fetch attachment
// bytes, chat turns, provider settings, connection strings, or delivery error payloads.
const rows = async (db, sql, args) => (await db.query(sql, args)).rows

async function taskDetailsForExport(db, tasks) {
  const steps = Object.groupBy(
    await rows(
      db,
      `SELECT s.* FROM task_subtasks s JOIN tasks t ON t.id=s."taskId"
    WHERE t."deletedAt" IS NULL ORDER BY s.ordinal,s."createdAt",s.id`,
    ),
    (s) => s.taskId,
  )
  const notes = Object.groupBy(
    await rows(
      db,
      `SELECT n.*,coalesce((
    SELECT json_agg(json_build_object('id',a.id,'path',a.path,'size',a.size) ORDER BY f.ordinal)
    FROM task_note_attachments f JOIN attachments a ON a.id=f."attachmentId" WHERE f."noteId"=n.id
  ),'[]') AS attachments FROM task_notes n JOIN tasks t ON t.id=n."taskId"
    WHERE t."deletedAt" IS NULL ORDER BY n.pinned DESC,n."createdAt",n.id`,
    ),
    (n) => n.taskId,
  )
  const links = Object.groupBy(
    await rows(
      db,
      `SELECT l.* FROM task_links l JOIN tasks t ON t.id=l."taskId"
    WHERE t."deletedAt" IS NULL ORDER BY l."createdAt",l.id`,
    ),
    (l) => l.taskId,
  )
  const people = Object.groupBy(
    await rows(
      db,
      `SELECT tp.*, p.title AS name FROM task_people tp
    JOIN tasks t ON t.id=tp."taskId" JOIN people p ON p.id=tp."personId"
    WHERE t."deletedAt" IS NULL AND p."deletedAt" IS NULL ORDER BY tp."createdAt",p.id`,
    ),
    (p) => p.taskId,
  )
  for (const t of tasks) {
    t.subtasks = steps[t.id] || []
    t.notes = notes[t.id] || []
    t.links = links[t.id] || []
    t.people = people[t.id] || []
    if (t.reminder) {
      const { id, scheduledAt, zone, status, sentAt, delayed } = t.reminder
      t.reminder = { id, scheduledAt, zone, status, sentAt, delayed }
    }
  }
  return tasks
}

function csv(filename, header, lines) {
  return {
    filename,
    contentType: 'text/csv; charset=utf-8',
    body: '\uFEFF' + [header, ...lines].map((row) => row.map(csvCell).join(',')).join('\r\n'),
  }
}

async function taskCsv(db, today) {
  const tasks = await taskDetailsForExport(
    db,
    (await list(db, 'task')).filter((t) => !t.deletedAt),
  )
  const projects = new Map(
    (await rows(db, 'SELECT id,title FROM projects WHERE "deletedAt" IS NULL')).map((p) => [p.id, p.title]),
  )
  return csv(
    `soul-stack-tasks-${today}.csv`,
    [
      '标题',
      '状态',
      '优先级',
      '计划日期',
      '截止日期',
      '实际完成时间',
      '所属项目',
      '标签',
      '预估分钟',
      '重复规则',
      '说明',
      '创建时间',
      '提醒时间（上海）',
      '提醒状态',
      '子步骤',
      '进展记录',
      '参考链接',
      '关联人脉',
      '待办编号',
      '原始状态',
      '延误天数',
      '计划时间（北京）',
      '重复结束时间（北京）',
    ],
    tasks.map((t) => [
      t.title,
      taskStatusLabels[taskStatus(t, today)],
      t.priority,
      t.planDate,
      t.dueDate,
      t.completedAt,
      projects.get(t.projectId),
      t.tags.join(' / '),
      t.estimateMinutes,
      t.repeatRule,
      t.description,
      t.createdAt,
      t.remindAt,
      t.reminder?.status,
      t.subtasks.map((st) => `[${st.done ? 'x' : ' '}] ${st.title}`).join('\n'),
      t.notes
        .map((n) => [n.createdAt, n.content, ...n.attachments.map((a) => a.path)].filter(Boolean).join(' '))
        .join('\n'),
      t.links.map((l) => [l.title, l.url, l.note].filter(Boolean).join(' ')).join('\n'),
      t.people.map((p) => [p.name, p.role].filter(Boolean).join(' ')).join(' / '),
      t.id,
      t.status,
      delayDays(t, today),
      t.planTime,
      t.repeatUntil,
    ]),
  )
}

async function peopleCsv(db, today) {
  const fields = await rows(db, 'SELECT id,name FROM person_fields ORDER BY name,id')
  const people = (await list(db, 'person'))
    .filter((p) => !p.deletedAt)
    .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
  return csv(
    `soul-stack-people-${today}.csv`,
    ['姓名', '组织', '职位', '电话', '邮箱', '微信等', '备注', ...fields.map((f) => f.name)],
    people.map((p) => {
      const values = new Map(p.customFields?.map((f) => [f.fieldId, f.value]))
      return [
        p.title,
        p.organization,
        p.jobTitle,
        p.phone,
        p.email,
        p.handle,
        p.description,
        ...fields.map((f) => values.get(f.id)),
      ]
    }),
  )
}

async function snapshot(db) {
  const live = await withRecordAttachments(
    db,
    (await records(db)).filter((r) => !r.deletedAt),
  )
  const grouped = Object.groupBy(live, (r) => r.kind)
  const tasks = await taskDetailsForExport(db, grouped.task || [])
  const files = new Set()
  for (const r of live) {
    for (const f of r.attachments || []) files.add(f.id)
    if (r.kind !== 'task') continue
    for (const n of r.notes) {
      for (const f of n.attachments || []) files.add(f.id)
    }
  }
  const focusSessions = await rows(
    db,
    `SELECT f.*, CASE WHEN r."sessionId" IS NOT NULL THEN to_jsonb(r) || jsonb_build_object(
        'attachments',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'path',a.path,'size',a.size)
          ORDER BY u."linkedAt",u.ordinal)
          FROM focus_review_uploads u JOIN attachments a ON a.id=u."attachmentId"
          WHERE u."sessionId"=f.id),'[]')) END AS review
    FROM focus_sessions f LEFT JOIN focus_reviews r ON r."sessionId"=f.id
    LEFT JOIN tasks t ON t.id=f."taskId" LEFT JOIN learning_plans p ON p.id=f."planId"
    LEFT JOIN projects j ON j.id=f."projectId"
    WHERE t."deletedAt" IS NULL AND p."deletedAt" IS NULL AND j."deletedAt" IS NULL
    ORDER BY f."startedAt",f.id`,
  )
  for (const session of focusSessions) {
    for (const file of session.review?.attachments || []) files.add(file.id)
  }
  const attachmentsMeta = await rows(
    db,
    'SELECT id,path,size,"createdAt" FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY "createdAt" DESC,id',
    [[...files]],
  )
  const reviews = await rows(
    db,
    `SELECT r.* FROM learning_card_reviews r
    JOIN learning_cards c ON c.id=r."cardId" JOIN learning_plans p ON p.id=c."planId"
    WHERE c."deletedAt" IS NULL AND p."deletedAt" IS NULL ORDER BY r."reviewedAt",r.id`,
  )
  const automations = await rows(
    db,
    `SELECT id,name,kind,status,rrule,"actionMode","dataScopes","timeWindow","respectHolidays",
    "notificationPolicy","nextRunAt","lastRunAt","createdAt" FROM automations WHERE "deletedAt" IS NULL ORDER BY "createdAt" DESC,id`,
  )
  const meetings = await rows(
    db,
    `SELECT id,title,status,language,"taskId","projectId","startedAt","endedAt","durationSeconds",notes,summary
    FROM meetings WHERE "deletedAt" IS NULL ORDER BY "startedAt" DESC,id`,
  )
  const taskSeries = await rows(
    db,
    `SELECT s.* FROM task_series s WHERE s.active OR EXISTS
    (SELECT 1 FROM tasks t WHERE t."seriesId"=s.id AND t."deletedAt" IS NULL) ORDER BY s.id`,
  )
  return {
    format: 'soul-stack-export-v1',
    exportedAt: new Date().toISOString(),
    note: '包含当前可见的业务记录和关联附件清单。排除回收站、对话、会议逐字稿、二进制正文和服务凭据。用户填写的文本可能含有私人信息，请妥善保管。恢复工作区请使用完整备份。',
    projects: grouped.project || [],
    projectCategories: await rows(db, 'SELECT * FROM project_categories ORDER BY ordinal,id'),
    tasks,
    taskSeries,
    milestones: grouped.milestone || [],
    memories: grouped.memory || [],
    people: (grouped.person || []).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN')),
    personFields: await rows(db, 'SELECT id,name,type,options,archived FROM person_fields ORDER BY name,id'),
    relations: grouped.relation || [],
    relationTypes: await rows(db, 'SELECT id,name,archived FROM relation_types ORDER BY name,id'),
    focusSessions,
    learning: {
      plans: grouped.learningPlan || [],
      stages: grouped.learningStage || [],
      entries: grouped.learningEntry || [],
      cards: grouped.learningCard || [],
      resources: grouped.learningResource || [],
      blockers: grouped.learningBlocker || [],
      reviews,
      focusSessions: focusSessions.filter((s) => s.planId || s.loggedEntryId),
    },
    automations,
    meetings,
    attachmentsMeta,
  }
}

async function extensionSnapshot(db) {
  // Only installed modules with user-managed content are part of the readable export.
  const extensions = await rows(
    db,
    `SELECT e.id,e.uid,e.name,e."shortName",e.industry,e.summary,e.schema,e.tags,e.version
    FROM custom_extensions e JOIN installed_modules i ON i."moduleId"=e.id ORDER BY e.id`,
  )
  const known = new Map(extensions.map((e) => [e.id, new Set((e.schema?.fields || []).map((f) => f.key))]))
  const items = await rows(
    db,
    `SELECT id,"extensionId",title,data,"createdAt","updatedAt"
    FROM custom_extension_items WHERE "extensionId"=ANY($1::text[]) ORDER BY "createdAt",id`,
    [[...known.keys()]],
  )
  for (const item of items) {
    const keys = known.get(item.extensionId)
    item.data = Object.fromEntries(Object.entries(item.data).filter(([k]) => keys.has(k)))
  }
  const byExtension = Object.groupBy(items, (i) => i.extensionId)
  for (const ext of extensions) ext.items = byExtension[ext.id] || []
  const data = { extensions }
  if ((await rows(db, `SELECT 1 FROM installed_modules WHERE "moduleId"='github-stars'`)).length) {
    data.githubStars = {
      categories: await rows(
        db,
        'SELECT id,name,description,ordinal FROM github_star_categories ORDER BY ordinal,id',
      ),
      repos: await rows(
        db,
        `SELECT id,"githubId","fullName","htmlUrl",description,language,topics,"customTags","categoryId",
        status,rating,notes,"zhSummary","starredAt","pushedAt","isPrivate" FROM github_star_repos ORDER BY "fullName"`,
      ),
    }
  }
  return data
}

const labels = {
  active: '进行中',
  completed: '已完成',
  cancelled: '已取消',
  paused: '已暂停',
  planned: '计划中',
  in_progress: '进行中',
  open: '待解决',
  resolved: '已解决',
  recording: '录制中',
}
const status = (r) => labels[r.status] || r.status
const nested = (text) =>
  String(text || '')
    .trim()
    .replace(/\n/g, '\n    ')
const box = (done) => (done ? '[x]' : '[ ]')
const tags = (r) => (r.tags?.length ? ' ' + r.tags.map((g) => '#' + g).join(' ') : '')
const due = (r) => (r.dueDate ? ' · 截止 ' + r.dueDate : '')

function markdown(data, today) {
  const { projects, tasks, milestones, memories, people, relations, learning, meetings } = data
  const byProject = Object.groupBy(milestones, (m) => m.projectId)
  const projectNames = new Map(projects.map((p) => [p.id, p.title]))
  const plans = new Map(learning.plans.map((p) => [p.id, p.title]))
  const md = [
    '---',
    `title: Soul Stack 个人数据快照 (${today})`,
    `exported_at: ${data.exportedAt}`,
    'tags: [soul-stack, export]',
    '---',
    '',
    `# Soul Stack 个人数据导出（${today}）`,
    '',
    data.note,
  ]
  const section = (label, items) => md.push('', `## ${label}（${items.length}）`, '')
  const detail = (label, value) => {
    if (value) md.push(`  - ${label} · ${nested(value)}`)
  }
  section('项目', projects)
  for (const p of projects) {
    md.push(`- **${p.title}**（${status(p)}）${due(p)}`)
    detail('分类', p.categoryPath)
    detail('目标', p.goal)
    detail('说明', p.description)
    for (const m of byProject[p.id] || []) md.push(`  - ${box(m.status === 'completed')} ${m.title}${due(m)}`)
  }
  section('待办清单', tasks)
  for (const t of tasks) {
    const mark = t.status === 'cancelled' ? '已取消 ·' : box(t.status === 'completed')
    md.push(`- ${mark} ${t.title}${tags(t)}${t.planDate ? ' · 计划 ' + t.planDate : ''}${due(t)}`)
    if (t.status !== 'cancelled') detail('状态', taskStatusText(t, today))
    detail('所属项目', projectNames.get(t.projectId))
    detail('说明', t.description)
    detail('计划时间', t.planTime)
    detail('提醒', t.remindAt?.replace('T', ' '))
    detail('自动提醒', t.autoReminders?.filter((a) => a.status === 'pending').map((a) => a.time.replace('T', ' ')).join('、'))
    detail('重复', t.repeatRule)
    detail('重复结束时间（北京）', t.repeatUntil?.replace('T', ' '))
    for (const st of t.subtasks) md.push(`  - ${box(st.done)} ${st.title}`)
    for (const n of t.notes) {
      detail('进展 ' + n.createdAt.slice(0, 10), n.content)
      for (const f of n.attachments) detail('进展附件', f.path)
    }
    for (const l of t.links) detail(l.title, [l.url, l.note].filter(Boolean).join(' · '))
    for (const p of t.people) detail(p.role || '关联人', p.name)
    for (const f of t.attachments || []) detail('附件', f.path)
  }
  const completed = data.focusSessions.filter((s) => s.status === 'completed')
  if (completed.length) {
    section('专注记录', completed)
    const taskNames = new Map(tasks.map((t) => [t.id, t.title]))
    for (const s of completed) {
      const r = s.review
      md.push(`- **${r?.title || s.label || taskNames.get(s.taskId) || '专注时段'}** · ${s.startedAt} · ${s.elapsedSeconds} 秒`)
      detail('待办', taskNames.get(s.taskId))
      detail('项目', projectNames.get(s.projectId))
      detail('学习计划', plans.get(s.planId))
      detail('成果', r?.evidenceText)
      detail('参考链接', r?.evidenceUrl)
      detail('复盘', r?.reflection)
      detail('下一步', r?.nextStep)
      for (const file of r?.attachments || []) detail('附件', file.path)
    }
  }
  section('学习计划', learning.plans)
  for (const p of learning.plans) {
    md.push(`- **${p.title}**（${status(p)}）`)
    detail('目标', p.goal)
    detail('说明', p.description)
  }
  for (const [label, items] of [
    ['学习阶段', learning.stages],
    ['学习记录', learning.entries],
    ['复习卡', learning.cards],
    ['学习资源', learning.resources],
    ['学习障碍', learning.blockers],
  ]) {
    if (!items.length) continue
    section(label, items)
    for (const r of items) {
      md.push(
        `- **${r.title}** · ${plans.get(r.planId) || ''}${r.studiedOn ? ' · ' + r.studiedOn : ''}${r.durationMinutes ? ' · ' + r.durationMinutes + ' 分钟' : ''}`,
      )
      for (const [name, key] of [
        ['目标', 'goal'],
        ['成果', 'evidenceText'],
        ['链接', 'evidenceUrl'],
        ['反思', 'reflection'],
        ['问题', 'front'],
        ['答案', 'back'],
        ['下次复习', 'nextReviewDate'],
        ['资源', 'url'],
        ['备注', 'notes'],
        ['障碍', 'detail'],
        ['解决方案', 'resolution'],
      ])
        detail(name, r[key])
    }
  }
  for (const [label, state] of [
    ['已确认偏好与记忆', 'confirmed'],
    ['候选记忆', 'candidate'],
  ]) {
    const subset = memories.filter((m) => m.status === state)
    section(label, subset)
    for (const m of subset) md.push(`- ${m.title}${tags(m)}${m.scope ? ' · ' + m.scope : ''}`)
  }
  section('人脉名录', people)
  for (const p of people) {
    md.push(
      '- **' +
        p.title +
        '**' +
        [p.organization, p.jobTitle]
          .filter(Boolean)
          .map((t) => ' · ' + t)
          .join(''),
    )
    for (const f of p.customFields || []) detail(f.name, f.value)
    detail('备注', p.description)
  }
  if (relations.length) {
    section('人脉关系', relations)
    for (const r of relations) md.push(`- ${r.fromName} → ${r.toName} · ${r.title}`)
  }
  section('会议纪要', meetings)
  for (const m of meetings) {
    md.push(`- **${m.title}**（${status(m)}）`)
    detail('备注', m.notes)
    detail('摘要', m.summary?.overview)
    for (const [label, key] of [
      ['决定', 'decisions'],
      ['信息同步', 'information'],
      ['拟议行动', 'actionItems'],
      ['讨论', 'discussions'],
      ['待确认', 'openQuestions'],
    ]) {
      for (const item of m.summary?.[key] || [])
        detail(label, item.title || item.topic || item.question || item.text || item.action)
    }
  }
  return md.join('\n') + '\n'
}

export async function exportReadable(pool, format) {
  // Earlier clients sent the reversed name from the quick-export entry point.
  if (format === 'csv-people') format = 'people-csv'
  check(['json', 'markdown', 'tasks-csv', 'people-csv'].includes(format), '不支持的导出格式。')
  return tx(
    pool,
    async (db) => {
      const today = local().toISODate()
      if (format === 'tasks-csv') return taskCsv(db, today)
      if (format === 'people-csv') return peopleCsv(db, today)
      const data = await snapshot(db)
      if (format === 'json')
        return {
          filename: `soul-stack-export-${today}.json`,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ ...data, ...(await extensionSnapshot(db)) }, null, 2),
        }
      return {
        filename: `soul-stack-export-${today}.md`,
        contentType: 'text/markdown; charset=utf-8',
        body: markdown(data, today),
      }
    },
    false,
  )
}
