// Canonical definitions for Soul Stack's Multi-Channel Notification Center.
// Shared between server validation/dispatch and client channel binding UI.

export const BUILTIN_MACOS_CHANNEL_ID = 'macos-native'

export const NOTIFICATION_SCENARIOS = [
  {
    id: 'task',
    label: '待办提醒',
    description: '待办事项到达设定提醒时间时推送',
    sampleTitle: '待办提醒 · 准备周会演示材料',
    sampleBody: '计划今天 15:00 开始，点击进入 Soul Stack 查看待办详情。',
  },
  {
    id: 'birthday',
    label: '生日提醒',
    description: '人脉联系人的阳历/农历生日提前及当天提醒',
    sampleTitle: '林舟的生日提醒',
    sampleBody: '12月20日 · 提前 1 天，记得提前准备祝福或礼物。',
  },
  {
    id: 'focus',
    label: '专注计时',
    description: '番茄钟专注完成或休息倒计时结束时提醒',
    sampleTitle: '专注完成 · 25 分钟番茄钟',
    sampleBody: '已完成 25 分钟专注，可以稍作休息或记录本次学习心得。',
  },
  {
    id: 'learning_review',
    label: '学习复习',
    description: '每日定时汇总到期复习卡片的间隔记忆提醒',
    sampleTitle: '今日有 6 张复习卡片到期',
    sampleBody: '打开学习模块开始间隔复习，保持连续学习节奏。',
  },
  {
    id: 'automation',
    label: '定时任务',
    description: '定时日报、周报、巡检有发现或运行失败时推送',
    sampleTitle: '自动化简报 · 每日晚间复盘',
    sampleBody: '今日完成 4 项待办、专注 75 分钟，有 1 条待审批建议等待确认。',
  },
]

export const SCENARIO_IDS = NOTIFICATION_SCENARIOS.map((s) => s.id)
export const SCENARIO_MAP = Object.fromEntries(NOTIFICATION_SCENARIOS.map((s) => [s.id, s]))

export const PERSONA_PRESETS = [
  '本人 · 工作',
  '本人 · 生活',
  '团队协作群',
  '家人 / 亲友',
  '紧急告警',
]

export const EMAIL_SMTP_PRESETS = [
  { id: 'qq', label: 'QQ 邮箱', host: 'smtp.qq.com', port: 465, secure: true, hint: '需使用 QQ 邮箱「设置 → 账户」生成的 16 位授权码' },
  { id: '163', label: '网易 163 邮箱', host: 'smtp.163.com', port: 465, secure: true, hint: '需在 163 邮箱开启 POP3/SMTP 并使用授权密码' },
  { id: 'exmail', label: '腾讯企业邮', host: 'smtp.exmail.qq.com', port: 465, secure: true, hint: '使用企业邮箱账号与客户端专用密码' },
  { id: 'feishu', label: '飞书邮箱', host: 'smtp.feishu.cn', port: 465, secure: true, hint: '需在飞书邮箱设置中开启第三方客户端登录并生成专用密码' },
  { id: 'gmail', label: 'Gmail', host: 'smtp.gmail.com', port: 465, secure: true, hint: '需开启两步验证并使用 Google 应用专用密码' },
  { id: 'custom', label: '自定义 SMTP', host: '', port: 465, secure: true, hint: '填写任意标准 SMTP/SMTPS 服务器信息' },
]

export const WECHAT_PUSH_MODES = [
  {
    id: 'wxpusher',
    label: 'WxPusher（微信服务号）',
    hint: '免费稳定，支持绑定多个微信号（UID），在 wxpusher.zjiecode.com 创建应用并微信扫码获取 UID。',
  },
  {
    id: 'serverchan',
    label: 'Server酱（方糖推送）',
    hint: '在 sct.ftqq.com 微信登录后复制 SendKey（支持 SCT... 与 Server酱³ sctp...），10 秒绑定微信。',
  },
  {
    id: 'pushplus',
    label: 'PushPlus（推送加）',
    hint: '在 pushplus.plus 微信登录获取 Token，可填群组编码实现一对多推送到家人/团队微信。',
  },
]

export const CHANNEL_CATEGORIES = [
  { id: 'desktop', label: '桌面客户端' },
  { id: 'cn_im', label: '微信 / 企微 / 飞书 / 钉钉' },
  { id: 'mobile_mail', label: '邮件与移动端推送' },
  { id: 'global_dev', label: '国际 IM 与开发者通用' },
]

export const NOTIFICATION_PROVIDERS = [
  {
    id: 'macos',
    name: 'macOS 本机通知',
    shortName: 'macOS',
    category: 'desktop',
    color: '#5B9BD5',
    badgeBg: '#E7F2FD',
    ink: '#2F699F',
    builtinOnly: true,
    directToPerson: true,
    summary: 'Mac 桌面右上角横幅与通知中心提醒，离线可用',
    guide: '系统内置通道，无需配置密钥。请确保在「系统设置 → 通知 → Soul Stack」中已允许通知。',
    fields: [],
  },
  {
    id: 'wechat_push',
    name: '微信推送',
    shortName: '微信',
    category: 'cn_im',
    color: '#2EAD67',
    badgeBg: '#E6F7EE',
    ink: '#1E7B48',
    directToPerson: true,
    summary: '直接推到个人微信（内置 WxPusher / Server酱 / PushPlus）',
    guide: '微信个人号无官方直发接口，通过 WxPusher / Server酱 / PushPlus 合法服务号即可秒级直达微信聊天列表，可绑定多个不同微信号。',
    fields: [
      { key: 'mode', label: '微信推送通道', type: 'select', required: true, defaultValue: 'wxpusher', options: WECHAT_PUSH_MODES.map((m) => ({ value: m.id, label: m.label })) },
      { key: 'appToken', label: 'AppToken', type: 'secret', requiredWhen: { mode: 'wxpusher' }, showWhen: { mode: 'wxpusher' }, placeholder: 'AT_xxxxxxxxxxxxxxxx' },
      { key: 'uids', label: '接收人 UID（多个用逗号分隔）', type: 'text', requiredWhen: { mode: 'wxpusher' }, showWhen: { mode: 'wxpusher' }, placeholder: 'UID_xxxx, UID_yyyy' },
      { key: 'sendKey', label: 'Server酱 SendKey', type: 'secret', requiredWhen: { mode: 'serverchan' }, showWhen: { mode: 'serverchan' }, placeholder: 'SCTxxxx 或 sctpxxxx' },
      { key: 'token', label: 'PushPlus Token', type: 'secret', requiredWhen: { mode: 'pushplus' }, showWhen: { mode: 'pushplus' }, placeholder: '在 pushplus.plus 复制的 Token' },
      { key: 'topic', label: '群组编码（可选，留空发给本人）', type: 'text', showWhen: { mode: 'pushplus' }, placeholder: '可选：填写群组编码实现一对多推送' },
    ],
  },
  {
    id: 'wecom_webhook',
    name: '企业微信 · 群机器人',
    shortName: '企微群',
    category: 'cn_im',
    color: '#3B82F6',
    badgeBg: '#E8F1FE',
    ink: '#1E5BBF',
    directToPerson: false,
    summary: '推送到企业微信群聊，支持 Markdown 卡片与 @指定成员',
    guide: '在企业微信群右上角「添加群机器人」获取 Webhook 地址。支持绑定多个不同项目群或个人单人群。',
    fields: [
      { key: 'webhookUrl', label: 'Webhook 地址', type: 'secret_url', required: true, placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...' },
      { key: 'mentionedMobiles', label: '@提醒手机号（可选，逗号分隔或 @all）', type: 'text', placeholder: '例如：13800138000 或 @all' },
    ],
  },
  {
    id: 'wecom_app',
    name: '企业微信 · 应用直推',
    shortName: '企微私信',
    category: 'cn_im',
    color: '#2563EB',
    badgeBg: '#E6EEFD',
    ink: '#1D4ED8',
    directToPerson: true,
    summary: '通过企微自建应用直接发私信给指定成员，无需建群',
    guide: '在企业微信管理后台「应用管理 → 自建应用」获取 CorpID、AgentId 和 Secret，填写接收成员 UserID（多个用 | 分隔，默认 @all）。',
    fields: [
      { key: 'corpId', label: '企业 ID (CorpID)', type: 'text', required: true, placeholder: 'wwxxxxxxxxxxxxxxxx' },
      { key: 'agentId', label: '应用 AgentId', type: 'text', required: true, placeholder: '例如：1000002' },
      { key: 'corpSecret', label: '应用 Secret', type: 'secret', required: true, placeholder: '自建应用的 Secret' },
      { key: 'toUser', label: '接收成员 UserID', type: 'text', required: true, defaultValue: '@all', placeholder: '@all 或 zhangsan|lisi' },
    ],
  },
  {
    id: 'feishu_webhook',
    name: '飞书 · 群机器人',
    shortName: '飞书群',
    category: 'cn_im',
    color: '#00A9B5',
    badgeBg: '#E3F7F9',
    ink: '#0F6F77',
    directToPerson: false,
    summary: '飞书群自定义机器人卡片推送，支持官方 HMAC 签名校验',
    guide: '在飞书群「设置 → 群机器人 → 添加自定义机器人」复制 Webhook；若开启签名校验，一并填入签名密钥。',
    fields: [
      { key: 'webhookUrl', label: 'Webhook 地址', type: 'secret_url', required: true, placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...' },
      { key: 'secret', label: '签名密钥（可选）', type: 'secret', placeholder: '开启签名校验时填写' },
    ],
  },
  {
    id: 'feishu_app',
    name: '飞书 · 应用直推',
    shortName: '飞书私信',
    category: 'cn_im',
    color: '#0D9488',
    badgeBg: '#E3F6F3',
    ink: '#0F6B63',
    directToPerson: true,
    summary: '通过飞书自建应用直接发给指定飞书个人（邮箱 / open_id）或群',
    guide: '在飞书开放平台创建企业自建应用并开通 `im:message:send_as_bot` 权限，可用接收人飞书邮箱、open_id、user_id 或 chat_id 直达对话。',
    fields: [
      { key: 'appId', label: 'App ID', type: 'text', required: true, placeholder: 'cli_xxxxxxxxxxxxxxxx' },
      { key: 'appSecret', label: 'App Secret', type: 'secret', required: true, placeholder: '飞书应用密钥' },
      {
        key: 'receiveIdType',
        label: '接收者标识类型',
        type: 'select',
        required: true,
        defaultValue: 'open_id',
        options: [
          { value: 'open_id', label: 'open_id（推荐）' },
          { value: 'email', label: '飞书邮箱' },
          { value: 'user_id', label: 'user_id' },
          { value: 'chat_id', label: '群聊 chat_id' },
        ],
      },
      { key: 'receiveId', label: '接收者 ID / 邮箱', type: 'text', required: true, placeholder: 'ou_xxxx 或 name@company.com' },
    ],
  },
  {
    id: 'dingtalk_webhook',
    name: '钉钉 · 群机器人',
    shortName: '钉钉',
    category: 'cn_im',
    color: '#3296FA',
    badgeBg: '#E6F2FE',
    ink: '#1769BA',
    directToPerson: false,
    summary: '钉钉自定义机器人 Markdown 推送，支持加签密钥安全验证',
    guide: '在钉钉群「群设置 → 机器人 → 自定义」创建机器人，推荐选择「加签」安全模式并填入 SEC 开头密钥。',
    fields: [
      { key: 'webhookUrl', label: 'Webhook 地址', type: 'secret_url', required: true, placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...' },
      { key: 'secret', label: '加签密钥（可选）', type: 'secret', placeholder: 'SECxxxxxxxxxxxxxxxx' },
      { key: 'atMobiles', label: '@手机号（可选，逗号分隔）', type: 'text', placeholder: '例如：13800138000' },
    ],
  },
  {
    id: 'email_smtp',
    name: '电子邮件（SMTP）',
    shortName: '邮件',
    category: 'mobile_mail',
    color: '#D99B4E',
    badgeBg: '#FDF2DC',
    ink: '#9A6320',
    directToPerson: true,
    summary: '发送精美排版邮件到指定邮箱，内置 QQ/163/Gmail/企微/飞书预设',
    guide: '支持绑定多个发件与收件邮箱（如工作邮箱收日报、私人邮箱收生日提醒）。密码栏请填写邮箱授权码而非登录密码。',
    fields: [
      { key: 'host', label: 'SMTP 服务器', type: 'text', required: true, placeholder: 'smtp.qq.com' },
      { key: 'port', label: '端口', type: 'number', required: true, defaultValue: 465, placeholder: '465' },
      { key: 'secure', label: '启用 SSL/TLS 加密连接', type: 'boolean', defaultValue: true },
      { key: 'username', label: '发件邮箱账号', type: 'text', required: true, placeholder: 'you@example.com' },
      { key: 'password', label: '邮箱密码 / 授权码', type: 'secret', required: true, placeholder: '16 位授权码或应用专用密码' },
      { key: 'from', label: '发件人显示名（可选）', type: 'text', placeholder: 'Soul Stack 提醒助手' },
      { key: 'to', label: '收件人邮箱（多个用逗号分隔）', type: 'text', required: true, placeholder: 'target@example.com' },
    ],
  },
  {
    id: 'bark',
    name: 'Bark（iOS / iPad 推送）',
    shortName: 'Bark',
    category: 'mobile_mail',
    color: '#E07A74',
    badgeBg: '#FDECEB',
    ink: '#B54B45',
    directToPerson: true,
    summary: '毫秒级直达 iPhone / iPad 锁屏推送，支持时效性提醒',
    guide: '在 App Store 安装 Bark，复制设备 Key 即可；支持官方服务器或自建 Bark 私有服务。',
    fields: [
      { key: 'serverUrl', label: 'Bark 服务器地址', type: 'text', required: true, defaultValue: 'https://api.day.app', placeholder: 'https://api.day.app' },
      { key: 'deviceKey', label: '设备 Key', type: 'secret', required: true, placeholder: '在 Bark App 复制的 Key' },
      { key: 'group', label: '通知分组（可选）', type: 'text', defaultValue: 'SoulStack', placeholder: 'SoulStack' },
      {
        key: 'level',
        label: '提醒级别',
        type: 'select',
        defaultValue: 'active',
        options: [
          { value: 'active', label: '普通立即亮屏 (active)' },
          { value: 'timeSensitive', label: '时效性通知，可穿透专注模式 (timeSensitive)' },
          { value: 'passive', label: '静默写入通知列表 (passive)' },
        ],
      },
    ],
  },
  {
    id: 'telegram',
    name: 'Telegram Bot',
    shortName: 'Telegram',
    category: 'global_dev',
    color: '#38A3E0',
    badgeBg: '#E6F5FD',
    ink: '#1B6FA3',
    directToPerson: true,
    summary: '通过 Telegram 机器人直发个人对话或私有频道',
    guide: '通过 @BotFather 创建机器人获取 Bot Token，再向机器人发一条消息并获取你的 Chat ID。',
    fields: [
      { key: 'botToken', label: 'Bot Token', type: 'secret', required: true, placeholder: '123456:ABC-DEF...' },
      { key: 'chatId', label: 'Chat ID', type: 'text', required: true, placeholder: '例如：987654321 或 -1001234567890' },
      { key: 'apiBase', label: 'API 地址（可选反代）', type: 'text', defaultValue: 'https://api.telegram.org', placeholder: 'https://api.telegram.org' },
    ],
  },
  {
    id: 'slack_discord',
    name: 'Slack / Discord',
    shortName: 'Slack/Discord',
    category: 'global_dev',
    color: '#7C6CE0',
    badgeBg: '#F0EEFC',
    ink: '#4F3FB8',
    directToPerson: false,
    summary: '推送到 Slack Channel 或 Discord 频道 Webhook',
    guide: '在 Slack Incoming Webhooks 或 Discord 频道「整合 → Webhook」中复制 URL。',
    fields: [
      {
        key: 'platform',
        label: '目标平台',
        type: 'select',
        required: true,
        defaultValue: 'slack',
        options: [
          { value: 'slack', label: 'Slack Incoming Webhook' },
          { value: 'discord', label: 'Discord Channel Webhook' },
        ],
      },
      { key: 'webhookUrl', label: 'Webhook URL', type: 'secret_url', required: true, placeholder: 'https://hooks.slack.com/services/... 或 https://discord.com/api/webhooks/...' },
    ],
  },
  {
    id: 'custom_webhook',
    name: '通用 Webhook',
    shortName: 'Webhook',
    category: 'global_dev',
    color: '#6D7385',
    badgeBg: '#ECEEF3',
    ink: '#494E5D',
    directToPerson: false,
    summary: '发送标准 JSON POST 到任意自建接口、n8n、Zapier 或 Home Assistant',
    guide: 'Soul Stack 将以 JSON 发送 `{ id, scenario, title, body, url, timestamp, source }`，可配置自定义认证 Header。',
    fields: [
      { key: 'url', label: '接口 URL', type: 'secret_url', required: true, placeholder: 'https://your-service.example.com/hook' },
      {
        key: 'method',
        label: 'HTTP 方法',
        type: 'select',
        defaultValue: 'POST',
        options: [
          { value: 'POST', label: 'POST' },
          { value: 'PUT', label: 'PUT' },
        ],
      },
      { key: 'authHeaderName', label: '认证 Header 名称（可选）', type: 'text', placeholder: 'Authorization 或 X-Webhook-Token' },
      { key: 'authHeaderValue', label: '认证 Header 值（可选）', type: 'secret', placeholder: 'Bearer xxxxxx' },
    ],
  },
]

export const PROVIDER_IDS = NOTIFICATION_PROVIDERS.map((p) => p.id)
export const PROVIDER_MAP = Object.fromEntries(NOTIFICATION_PROVIDERS.map((p) => [p.id, p]))

export function isSecretField(field) {
  return field?.type === 'secret' || field?.type === 'secret_url'
}

export function fieldVisible(field, config = {}) {
  if (!field?.showWhen) return true
  return Object.entries(field.showWhen).every(([k, v]) => config[k] === v)
}

export function fieldRequired(field, config = {}) {
  if (field?.required) return true
  if (field?.requiredWhen) {
    return Object.entries(field.requiredWhen).every(([k, v]) => config[k] === v)
  }
  return false
}

export function maskSecretValue(value, isUrl = false) {
  const s = String(value || '')
  if (!s) return ''
  if (isUrl) {
    try {
      const u = new URL(s)
      return `${u.origin}/••••`
    } catch {
      // fall through
    }
  }
  if (s.length <= 6) return '••••••'
  return `${s.slice(0, 3)}••••${s.slice(-3)}`
}

export function deriveAccountSummary(providerId, config = {}) {
  const c = config || {}
  switch (providerId) {
    case 'macos':
      return '本机 macOS 通知中心'
    case 'wechat_push': {
      const mode = c.mode || 'wxpusher'
      if (mode === 'wxpusher') return `WxPusher · ${c.uids || '已绑定'}`
      if (mode === 'serverchan') return 'Server酱 · 微信直推'
      return `PushPlus${c.topic ? ' · 群组 ' + c.topic : ' · 个人微信'}`
    }
    case 'wecom_webhook':
      return c.mentionedMobiles ? `企微群 · @${c.mentionedMobiles}` : '企微群 Webhook'
    case 'wecom_app':
      return `企微应用 #${c.agentId || '?'} → ${c.toUser || '@all'}`
    case 'feishu_webhook':
      return c.secret ? '飞书群 Webhook（已加签）' : '飞书群 Webhook'
    case 'feishu_app':
      return `飞书应用 → ${c.receiveId || '未指定'}`
    case 'dingtalk_webhook':
      return c.secret ? '钉钉群 Webhook（已加签）' : '钉钉群 Webhook'
    case 'email_smtp':
      return c.to ? `${c.username || ''} → ${c.to}` : c.username || 'SMTP 邮件'
    case 'bark':
      return `Bark (${c.group || 'SoulStack'})`
    case 'telegram':
      return `Telegram Chat ${c.chatId || ''}`.trim()
    case 'slack_discord':
      return c.platform === 'discord' ? 'Discord Webhook' : 'Slack Webhook'
    case 'custom_webhook': {
      try {
        return new URL(c.url).host
      } catch {
        return '自定义 Webhook'
      }
    }
    default:
      return ''
  }
}

export { isInQuietHours } from './quiet-hours.mjs'
