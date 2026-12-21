export const agentModes = [
  {
    id: 'readonly',
    label: '只读助手',
    description: '查阅挂载目录、搜索全文、回答问题。修改记录会先生成提案。',
  },
  {
    id: 'work',
    label: '工作助手',
    description: '可用本机技能、外部 MCP 和只读子助手。写文件或执行命令默认逐次确认。',
  },
  {
    id: 'native',
    label: '原生 Agent',
    description: '启动本机 CLI，使用其工具、权限和审批设置。实际访问范围可能超出挂载目录。',
  },
]

export const agentModeIds = agentModes.map(({ id }) => id)
export const modeInfo = (id) => agentModes.find((mode) => mode.id === id) || agentModes[0]
