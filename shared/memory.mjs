// Shared Memory 2.0 metadata: categories, conflict labels, and behavioral observation dimensions.

export const MEMORY_CATEGORIES = [
  {
    id: 'persona',
    label: '身份画像',
    description: '你的职业、角色、长期目标与身份定位',
    color: '#6653df',
  },
  {
    id: 'preference',
    label: '通用偏好',
    description: '出行、沟通风格、饮食、工具与体验偏好',
    color: '#2563eb',
  },
  {
    id: 'habit',
    label: '作息习惯',
    description: '学习、深度专注、运动与日常固定节奏',
    color: '#19866e',
  },
  {
    id: 'constraint',
    label: '原则红线',
    description: '忌口、不可打破的时间边界或明确排斥项',
    color: '#dc2626',
  },
  {
    id: 'context',
    label: '阶段背景',
    description: '本周出差、备考冲刺等带有效期的阶段状态',
    color: '#d97706',
  },
]

export const MEMORY_CATEGORY_IDS = MEMORY_CATEGORIES.map((c) => c.id)
export const MEMORY_CATEGORY_MAP = new Map(MEMORY_CATEGORIES.map((c) => [c.id, c]))

export const CONFLICT_TYPES = {
  time_conflict: { label: '时段冲突', color: '#d97706' },
  polarity_conflict: { label: '正反偏好冲突', color: '#dc2626' },
  duplicate_overlap: { label: '重复冗余', color: '#6653df' },
}

export const OBSERVATION_DIMENSIONS = {
  'reminder-time': { label: '提醒时刻习惯', color: '#6653df' },
  'focus-window': { label: '深度专注黄金时段', color: '#19866e' },
  'task-cadence': { label: '高频核心工作重心', color: '#2563eb' },
  'learning-rhythm': { label: '学习投入节律', color: '#d97706' },
}
