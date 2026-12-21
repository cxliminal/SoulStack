export const MCP_PROTOCOL_VERSION = '2025-03-26'

export const MCP_WRITE_MODES = [
  {
    id: 'proposal',
    label: '提案审批制',
    desc: '外部 AI 发起的新建、修改、完成操作进入 Soul Stack「待审批」队列，由你批准后才写入数据（推荐）。',
  },
  {
    id: 'direct',
    label: '直接写入',
    desc: '允许外部 MCP 客户端直接读写待办、项目、记忆与子步骤，每次写入仍保留完整操作回执与审计日志。',
  },
  {
    id: 'readonly',
    label: '仅只读',
    desc: '只允许查询和检索数据，拒绝所有写入与提案工具调用。',
  },
]

export const MCP_SCOPES = [
  { key: 'tasks', label: '待办与详情', desc: '读写待办、子步骤、进展记录、参考链接与提醒' },
  { key: 'projects', label: '项目与里程碑', desc: '查询或创建项目及里程碑进度' },
  {
    key: 'notes',
    label: '笔记库（只读）',
    desc: '仅搜索、读取已允许 Agent 查阅的笔记。关闭后外部客户端无法使用笔记工具',
  },
  { key: 'memories', label: '记忆与偏好', desc: '读取或新增已确认的长期偏好与习惯' },
  { key: 'learning', label: '学习与专注', desc: '读取学习计划、复习卡片到期情况与专注记录' },
  { key: 'people', label: '人脉基础信息', desc: '查询联系人姓名、单位、职位与关系网络' },
  { key: 'peoplePrivate', label: '人脉私密联系方式', desc: '允许读取电话、邮箱、微信号与备注（默认关闭）' },
]

export const DEFAULT_MCP_SCOPES = {
  tasks: true,
  projects: true,
  memories: true,
  notes: false,
  learning: true,
  people: true,
  peoplePrivate: false,
}

export function buildClientConfigs({ nodePath, mcpScriptPath, httpUrl, token }) {
  const safeNode = nodePath || 'node'
  const safeScript = mcpScriptPath || '/path/to/SoulStack/server/mcp.mjs'
  const safeHttp = httpUrl || 'http://127.0.0.1:4761/mcp'
  const safeToken = token || '<YOUR_MCP_TOKEN>'

  return {
    agyCli: `agy mcp add soul-stack -- ${safeNode} ${safeScript}`,
    codexCli: `codex mcp add soul-stack -- ${safeNode} ${safeScript}`,
    stdioJson: JSON.stringify(
      {
        mcpServers: {
          'soul-stack': {
            command: safeNode,
            args: [safeScript],
          },
        },
      },
      null,
      2,
    ),
    httpJson: JSON.stringify(
      {
        mcpServers: {
          'soul-stack': {
            url: safeHttp,
            headers: {
              Authorization: `Bearer ${safeToken}`,
            },
          },
        },
      },
      null,
      2,
    ),
    curlExample: `curl -sS -X POST ${safeHttp} \\\n  -H 'Content-Type: application/json' \\\n  -H 'Authorization: Bearer ${safeToken}' \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"soulstack_overview","arguments":{}}}'`,
  }
}
