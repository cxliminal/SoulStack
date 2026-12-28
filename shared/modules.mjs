// SoulStack Industry Extension Registry — organizes built-in & user-created custom modules by industry.

import { builtinLinks, customLink, moduleIdForRoute } from './module-links.mjs'
import { MODULE_INDUSTRIES, EXTENSION_FIELD_TYPES, INDUSTRY_MAP } from './extension-labels.mjs'

export { MODULE_INDUSTRIES, EXTENSION_FIELD_TYPES, INDUSTRY_MAP }
export { EXTENSION_ICON_NAMES } from './module-links.mjs'

export const EXTENSION_INDUSTRY_IDS = MODULE_INDUSTRIES.map((i) => i.id)

export const EXTENSION_FIELD_TYPE_IDS = EXTENSION_FIELD_TYPES.map((t) => t.id)

export const EXTENSION_SUMMARY_OPS = ['none', 'sum', 'avg', 'count']

export const EXTENSION_VIEW_TYPES = ['table', 'board', 'cards']

export const MODULE_CATALOG = [
  {
    ...builtinLinks.database,
    name: 'Data Studio 数据库工作台',
    industry: 'engineering',
    status: 'available',
    builtin: true,
    version: '1.0',
    summary: '类 JetBrains DataGrip 的多引擎关系型数据库 IDE，内置安全护栏与 AI SQL 副驾驶。',
    highlights: [
      '支持 PostgreSQL、MySQL / MariaDB、SQL Server 与 SQLite 四大引擎',
      '本机 0o600 主密钥 AES-256-GCM 凭证加密、默认拒绝 SQL 风险门禁与生产二次确认',
      'CodeMirror 6 方言补全、暂存式乐观锁数据网格编辑、执行计划树与交互式 ER 图',
      'Schema-Only AI SQL 副驾驶与 SoulStack 项目/待办一键联动',
    ],
    tags: ['PostgreSQL', 'MySQL', 'MSSQL', 'SQLite', 'ER 图', 'AI SQL'],
    dataNote: '卸载时可保留已保存的数据源配置与 SQL 片段，或彻底清除全部连接与查询历史。',
  },
  {
    ...builtinLinks.mcp,
    name: 'MCP 协议与工具中心',
    industry: 'engineering',
    status: 'available',
    builtin: true,
    version: '1.0',
    summary: '通过 Model Context Protocol 将 SoulStack 能力开放给外部 IDE/AI 客户端，并接入第三方 MCP 工具服务。',
    highlights: [
      '内置本机 HTTP 与 Stdio MCP Server，支持 Bearer Token 鉴权与作用域精细控制',
      '外部 MCP Server 探测、注册与健康状态管理',
      '内置交互式 Playground 调试台与全量调用审计日志',
    ],
    tags: ['MCP Server', 'Cursor / IDE', '外部工具', '审计日志'],
    dataNote: '未安装时 /mcp 协议端点自动关闭；卸载可保留服务配置或彻底清空审计与外部服务列表。',
  },
  {
    ...builtinLinks.stars,
    name: 'GitHub Star 分类管理',
    industry: 'engineering',
    status: 'available',
    builtin: true,
    version: '1.0',
    summary: '同步并分类整理你的 GitHub Star 仓库：支持自定义分类夹、多标签、AI 自动分类与中文摘要、README 速览及 Awesome Markdown 导出。',
    highlights: [
      '支持按 GitHub 用户名一键同步公开 Star，或配置 AES-256-GCM 加密 PAT 提升限额并同步私有仓库',
      '自定义分类夹、GitHub Topics 与自定义标签、使用状态、个人笔记与 1-5 星实用评分',
      '一键 AI 智能自动归类与中文一句话摘要，快速消化吃灰仓库',
      '支持按仓库链接手动添加、批量移动分类、README 速览与 Awesome List Markdown 导出',
    ],
    tags: ['GitHub', 'Star 分类', 'AI 归类', '标签库', 'Markdown 导出'],
    dataNote: '卸载时可保留已同步的仓库、分类与个人笔记，或彻底清除全部 GitHub Star 本地数据与加密 Token。',
  },
  {
    ...builtinLinks.downloads,
    name: '媒体下载与归档',
    industry: 'content_ecommerce',
    status: 'available',
    builtin: true,
    version: '1.0',
    summary: '用 yt-dlp 下载影音、直播和片段，用 gallery-dl 批量保存主页、相册与收藏。支持 X 图文和视频联动归档。',
    highlights: [
      '解析分辨率、编码和帧率，合并音画，提取音频，嵌入多语字幕与封面',
      '按日期、尺寸和媒体类型筛选，按作者与月份归档，导出 JSON、TXT、ZIP 或 CBZ',
      'X 媒体、时间线、回复、点赞、书签与搜索，支持增量去重、限流等待和游标续传',
    ],
    tags: ['yt-dlp', 'gallery-dl', 'FFmpeg', 'X / Twitter', '视频下载', '批量归档'],
    dataNote: '卸载将停止下载。保留任务和去重记录后，重装可手动续传。已下载的本机文件始终保留。',
  },
  {
    ...builtinLinks.music,
    name: 'Folia 音乐舞台',
    industry: 'creative_services',
    status: 'available',
    builtin: true,
    version: '1.0',
    summary: '用 Folia 的 20 种歌词动效播放本机音乐和视频。可扫码连接 QQ 音乐与酷狗，批量导入 QQ 音乐歌单。',
    highlights: [
      '一起导入本地音频、视频和同名歌词，或添加有权播放的音频 URL',
      'QQ 音乐、酷狗可直接扫码并保持登录，也可连接自己的 Navidrome 音乐库',
      '查看 QQ 音乐的「我喜欢」、自建和收藏歌单，按原曲序导入或更新',
      '队列、收藏、搜索、单曲循环、音量与键盘快捷键',
      '逐字高亮、双语字幕、点词跳转与时间微调，支持 LRC、TTML、SRT 等格式',
      '与 SoulStack 专注曲库共享安全的本地音频资产，不上传用户导入的文件',
    ],
    tags: ['音乐播放器', '歌词舞台', '视频', '逐字歌词', '本地音乐', '播放队列', 'LRC', 'QQ 音乐', '导入歌单', '酷狗', 'Navidrome'],
    dataNote: '本地文件和舞台设置留在当前浏览器。扫码登录可在本机加密保留最长 30 天，断开连接即可清除。导入的 QQ 歌单按账号保存，只存曲目信息。卸载扩展不会删除原始音视频文件。',
  },
  {
    ...builtinLinks.encoder,
    name: '视频编码处理',
    industry: 'content_ecommerce',
    status: 'available',
    builtin: true,
    version: '1.0',
    summary: '用本机 FFmpeg 将单个视频或整个文件夹重新编码为 MP4，清理原始元数据并保留源文件。',
    highlights: [
      '选择 H.264 或 H.265，也可按原始编码自动切换，支持无音轨视频',
      '选择纯重编码或轻度微调，设置帧率、并发数和随机种子',
      '预演转码命令，核对输出格式、元数据和 MD5，导出 JSON 报告',
    ],
    tags: ['视频转码', 'FFmpeg', 'MP4', 'H264', 'H265', 'HEVC', '批量处理'],
    dataNote: '请先完成或取消排队和运行中的任务。保留记录后可在重装时查看处理报告，原视频和已导出的文件都会保留。',
  },
  {
    id: 'api-workbench',
    name: 'API 接口调试台',
    shortName: 'API 调试',
    route: null,
    industry: 'engineering',
    status: 'planned',
    builtin: true,
    icon: 'Terminal',
    version: '规划中',
    summary: '面向开发者的本机 HTTP / GraphQL 接口调试、环境变量集合与自动化回归断言工具。',
    highlights: ['环境变量与密钥隔离', '接口集合绑定 SoulStack 项目', '一键生成 cURL / TypeScript 请求代码'],
    tags: ['HTTP', 'REST', 'GraphQL'],
    dataNote: '即将推出；也可以现在直接在对话中让 AI 为你创建专属自定义扩展。',
  },
  {
    id: 'ecommerce-ops',
    name: '内容与电商投放复盘台',
    shortName: '电商复盘',
    route: null,
    industry: 'content_ecommerce',
    status: 'planned',
    builtin: true,
    icon: 'TrendingUp',
    version: '规划中',
    summary: '聚合爆款脚本结构拆解、直播八维复盘与商品投放 ROI 追踪的垂直运营工作台。',
    highlights: ['爆款脚本标签库与金句沉淀', '直播间复盘报告归档', '选品与转化数据看板'],
    tags: ['内容脚本', '直播复盘', 'ROI'],
    dataNote: '即将推出；也可以现在直接在对话中让 AI 为你创建专属自定义扩展。',
  },
  {
    id: 'finance-ledger',
    name: '财务账本与资产看板',
    shortName: '财务看板',
    route: null,
    industry: 'finance_business',
    status: 'planned',
    builtin: true,
    icon: 'Landmark',
    version: '规划中',
    summary: '面向商业与个人财务的多账户收支追踪、预算预警、月度现金流与资产配置分析。',
    highlights: ['多币种资产负债概览', '固定支出周期提醒联动', 'CSV 账单导入与分类统计'],
    tags: ['账本', '现金流', '资产配置'],
    dataNote: '即将推出；也可以现在直接在对话中让 AI 为你创建专属自定义扩展。',
  },
  {
    id: 'paper-vault',
    name: '文献阅读与实验记录库',
    shortName: '文献实验',
    route: null,
    industry: 'research_education',
    status: 'planned',
    builtin: true,
    icon: 'BookOpen',
    version: '规划中',
    summary: '专为科研人员设计的 PDF 论文精读笔记、BibTeX 引文管理与结构化实验日志。',
    highlights: ['论文批注一键转复习闪卡', '实验参数与结果对比表', '引用关系图谱'],
    tags: ['论文', 'BibTeX', '实验日志'],
    dataNote: '即将推出；也可以现在直接在对话中让 AI 为你创建专属自定义扩展。',
  },
  {
    id: 'client-crm',
    name: '客户报价与合同台账',
    shortName: '合同报价',
    route: null,
    industry: 'creative_services',
    status: 'planned',
    builtin: true,
    icon: 'Briefcase',
    version: '规划中',
    summary: '面向独立顾问、设计师与专业服务从业者的商机跟进、报价单、合同节点与回款提醒。',
    highlights: ['关联 SoulStack 人脉与项目', '合同到期与回款日历自动提醒', '工时与结算统计'],
    tags: ['报价单', '合同台账', '回款提醒'],
    dataNote: '即将推出；也可以现在直接在对话中让 AI 为你创建专属自定义扩展。',
  },
]

export const MODULE_MAP = new Map(MODULE_CATALOG.map((m) => [m.id, m]))

const RESERVED_MODULE_IDS = new Set([
  ...MODULE_CATALOG.map((m) => m.id),
  'today',
  'calendar',
  'chat',
  'voice',
  'tasks',
  'task',
  'projects',
  'project',
  'learning',
  'automations',
  'meetings',
  'people',
  'memory',
  'modules',
  'ext',
  'db',
  'mcp',
  'history',
  'trash',
  'search',
  'tools',
  'models',
  'workspaces',
  'notifications',
])

export function isValidCustomSlug(slug) {
  return (
    typeof slug === 'string' &&
    /^[a-z][a-z0-9-]{1,40}$/.test(slug) &&
    !RESERVED_MODULE_IDS.has(slug)
  )
}

export function normalizeSlugCandidate(raw) {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 38)
  if (!cleaned) return ''
  const prefixed = /^[a-z]/.test(cleaned) ? cleaned : 'ext-' + cleaned
  if (prefixed.length < 2) return ''
  return RESERVED_MODULE_IDS.has(prefixed) ? 'ext-' + prefixed.slice(0, 34) : prefixed
}

export function normalizeFieldKey(raw, index = 0) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36)
  if (cleaned && /^[a-z]/.test(cleaned)) return cleaned
  return `field_${index + 1}`
}

export function normalizeExtensionField(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const label = String(raw.label || raw.key || '').trim().slice(0, 30)
  if (!label) return null
  const type = EXTENSION_FIELD_TYPE_IDS.includes(raw.type) ? raw.type : 'text'
  const options =
    type === 'select'
      ? [...new Set((Array.isArray(raw.options) ? raw.options : []).map((o) => String(o || '').trim().slice(0, 30)).filter(Boolean))].slice(0, 20)
      : []
  if (type === 'select' && !options.length) {
    options.push('待处理', '进行中', '已完成')
  }
  const summaryOp =
    EXTENSION_SUMMARY_OPS.includes(raw.summaryOp) &&
    (['number', 'currency', 'rating'].includes(type) || raw.summaryOp === 'count' || raw.summaryOp === 'none')
      ? raw.summaryOp
      : type === 'currency'
        ? 'sum'
        : 'none'
  return {
    key: normalizeFieldKey(raw.key || label, index),
    label,
    type,
    required: Boolean(raw.required),
    options,
    unit: String(raw.unit || '').trim().slice(0, 16),
    showInTable: raw.showInTable !== false,
    summaryOp,
  }
}

export function normalizeExtensionSchema(raw = {}) {
  const rawFields = Array.isArray(raw.fields)
    ? raw.fields
    : Array.isArray(raw.extensionFields)
      ? raw.extensionFields
      : []
  const seen = new Set()
  const fields = []
  for (let i = 0; i < rawFields.length && fields.length < 20; i++) {
    const f = normalizeExtensionField(rawFields[i], i)
    if (!f) continue
    let key = f.key
    let suffix = 2
    while (seen.has(key)) {
      key = `${f.key.slice(0, 32)}_${suffix++}`
    }
    seen.add(key)
    fields.push({ ...f, key })
  }
  const selectFields = fields.filter((f) => f.type === 'select')
  const requestedGroup = typeof raw.groupByField === 'string' ? raw.groupByField.trim() : null
  const groupByField =
    requestedGroup && selectFields.some((f) => f.key === requestedGroup)
      ? requestedGroup
      : selectFields[0]?.key || null
  let defaultView = EXTENSION_VIEW_TYPES.includes(raw.defaultView) ? raw.defaultView : 'table'
  if (defaultView === 'board' && !groupByField) defaultView = 'table'
  return { fields, defaultView, groupByField }
}

export function toCatalogEntry(ext) {
  if (!ext) return null
  if (ext.builtin) return ext
  const schema = normalizeExtensionSchema(ext.schema || {})
  const highlights =
    Array.isArray(ext.highlights) && ext.highlights.length
      ? ext.highlights
      : schema.fields.length
        ? [`自定义结构化字段：${schema.fields.map((f) => f.label).slice(0, 6).join('、')}`]
        : ['由你自定义创建的专属行业工作台']
  return {
    ...customLink(ext),
    name: ext.name,
    industry: INDUSTRY_MAP.has(ext.industry) ? ext.industry : 'engineering',
    status: 'available',
    builtin: false,
    schemaVersion: ext.version || 1,
    revision: ext.revision,
    version: `v${ext.version || 1}.0`,
    summary: ext.summary || '在 SoulStack 中创建的自定义行业扩展工作台。',
    highlights,
    tags: Array.isArray(ext.tags) ? ext.tags : [],
    schema,
    createdBy: ext.createdBy || 'chat',
    createdAt: ext.createdAt || null,
    updatedAt: ext.updatedAt || null,
    dataNote: '卸载时可保留已录入的记录，或勾选彻底清空记录；如需彻底移除扩展本身可点击「删除扩展」。',
  }
}

export function mergeCatalog(customExtensions = []) {
  const customs = (customExtensions || []).map(toCatalogEntry).filter(Boolean)
  return [...MODULE_CATALOG, ...customs]
}

export function getModule(id, customExtensions = []) {
  if (!id) return null
  const builtin = MODULE_MAP.get(id)
  if (builtin) return builtin
  const custom = (customExtensions || []).find((e) => e.id === id)
  return custom ? toCatalogEntry(custom) : null
}

export function moduleByRoute(route, arg = '', customExtensions = []) {
  return getModule(moduleIdForRoute(route, arg, customExtensions), customExtensions)
}

export function isModuleAvailable(id, customExtensions = []) {
  const m = getModule(id, customExtensions)
  return Boolean(m && m.status === 'available')
}

export { removesExtensionData } from './approval-policy.mjs'
