// Erasing a workbench also deletes its records and cannot be undone per item.
// These proposals require a separate confirmation even with an auto grant.
export function removesExtensionData(proposal) {
  return (
    proposal.kind === 'extension' &&
    (proposal.op === 'delete' || (proposal.op === 'uninstall' && proposal.changes?.purgeData === true))
  )
}

// Explicit grants only. Even "全部自动" stores the actions the user actually saw.
const labels = {
  create: '新建',
  update: '更新',
  complete: '完成',
  cancel: '取消',
  delete: '删除',
  attach: '关联附件',
  pause: '暂停',
  resume: '恢复',
  install: '安装',
  uninstall: '卸载并保留数据',
}
function actions(kind, ops, noun = '') {
  return ops.map((op) => ({
    id: kind + '.' + op,
    label: op === 'attach' ? noun + labels[op] : labels[op] + noun,
  }))
}
const basic = ['create', 'update', 'delete']
const completable = ['create', 'update', 'complete', 'delete']
const full = ['create', 'update', 'complete', 'cancel', 'attach', 'delete']

export const approvalGroups = [
  { id: 'task', label: '待办', actions: actions('task', full) },
  {
    id: 'project',
    label: '项目',
    actions: [...actions('project', full, '项目'), ...actions('milestone', completable, '里程碑')],
  },
  { id: 'memory', label: '记忆', actions: actions('memory', basic) },
  {
    id: 'people',
    label: '人脉',
    actions: [...actions('person', basic, '联系人'), ...actions('relation', basic, '关系')],
  },
  {
    id: 'learning',
    label: '学习',
    actions: [
      ...actions('learningPlan', [...full, 'pause', 'resume'], '计划'),
      ...actions('learningStage', completable, '阶段'),
      ...actions('learningEntry', [...basic, 'attach'], '学习记录'),
      ...actions('learningCard', [...basic, 'attach'], '复习卡片'),
      ...actions('learningResource', completable, '学习资料'),
      ...actions('learningBlocker', completable, '卡点'),
    ],
  },
  {
    id: 'extension',
    label: '行业扩展',
    actions: actions('extension', ['create', 'update', 'install', 'uninstall']),
  },
  {
    id: 'work',
    label: '工作助手',
    actions: [
      { id: 'work.write', label: '写入文件' },
      { id: 'work.command', label: '执行命令' },
      { id: 'work.mcp', label: '调用外部 MCP' },
      { id: 'work.skill', label: '读取技能' },
      { id: 'work.delegate', label: '委派只读子助手' },
    ],
  },
]
export const approvalIds = approvalGroups.flatMap((group) => group.actions.map(({ id }) => id))
