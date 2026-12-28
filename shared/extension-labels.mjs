// Proposal previews need industry and field labels without mounting the module catalog.
export const MODULE_INDUSTRIES = [
  {
    id: 'engineering',
    label: '计算机与研发',
    shortLabel: '研发技术',
    description: '面向软件工程师、数据工程师与技术团队的数据库、协议工具与研发工作台',
    color: '#6653df',
  },
  {
    id: 'content_ecommerce',
    label: '内容与电商运营',
    shortLabel: '内容电商',
    description: '面向短视频创作、直播运营与品牌增长的脚本、素材与投放分析模块',
    color: '#e11d48',
  },
  {
    id: 'finance_business',
    label: '商业与金融分析',
    shortLabel: '商业金融',
    description: '面向商业分析、投资研究与个人财务的账本、指标与复盘工具',
    color: '#d97706',
  },
  {
    id: 'research_education',
    label: '学术与教育研究',
    shortLabel: '学术教研',
    description: '面向高校科研、论文阅读与教研工作者的文献库与实验记录模块',
    color: '#19866e',
  },
  {
    id: 'creative_services',
    label: '设计、法务与顾问',
    shortLabel: '专业服务',
    description: '面向独立设计师、顾问与律师的客户报价、合同台账与交付工时模块',
    color: '#2563eb',
  },
]

export const EXTENSION_FIELD_TYPES = [
  { id: 'text', label: '单行文本' },
  { id: 'textarea', label: '多行备注' },
  { id: 'number', label: '数值' },
  { id: 'currency', label: '金额 (¥)' },
  { id: 'select', label: '单选状态/分类' },
  { id: 'date', label: '日期' },
  { id: 'url', label: '链接' },
  { id: 'boolean', label: '开关/是否' },
  { id: 'rating', label: '评分 (1-5)' },
  { id: 'tags', label: '标签组' },
]

export const INDUSTRY_MAP = new Map(MODULE_INDUSTRIES.map((i) => [i.id, i]))
