// Hybrid Memory Retrieval Engine: Lexical BM25-style N-gram + Local Semantic Concept Vectors + RRF Fusion.
import { observationMatch } from './patterns.mjs'

const STOP_BIGRAMS =
  /^(以后|优先|我想|喜欢|今天|今晚|明天|早上|晚上|请问|这个|要把|习惯|提醒|怎么|时候|每天|这周|本周|什么|下次|如何|希望|偏好|尽量|安排|可以|帮我|附近|记住|更喜|我更|一下|一个|比较|合适|建议|什么|哪些|一点|需要|进行|如果|平时|通常|一般|一直|经常|总是|最好|尽量)$/

// Curated local semantic concept axes for zero-latency Chinese/English paraphrase recall.
// Each concept maps domain synonyms/paraphrases to a semantic dimension (no external API required).
export const SEMANTIC_CONCEPTS = [
  {
    id: 'travel_lodging',
    label: '出行住宿',
    terms: ['酒店', '旅馆', '民宿', '住宿', '订房', '宾馆', '住处', '住哪里', '入住', '房型', '大床', '安静', 'hotel', 'stay', 'lodging'],
  },
  {
    id: 'travel_transport',
    label: '交通出行',
    terms: ['旅行', '旅游', '出游', '出差', '地铁', '地铁站', '火车', '高铁', '动车', '飞机', '航班', '靠窗', '过道', '打车', '通勤', '出行', '交通', 'flight', 'train', 'subway', 'travel'],
  },
  {
    id: 'food_dining',
    label: '餐饮饮食',
    terms: ['吃饭', '餐饮', '美食', '餐厅', '外卖', '早餐', '午餐', '晚餐', '夜宵', '聚餐', '点菜', '口味', '清淡', '辣', '忌口', '素食', '海鲜', '过敏', '吃啥', '吃什么', 'food', 'dinner', 'lunch', 'restaurant'],
  },
  {
    id: 'beverage_caffeine',
    label: '饮品咖啡茶',
    terms: ['咖啡', '美式', '拿铁', '茶', '奶茶', '饮品', '饮料', '提神', '喝点', '喝啥', '无糖', '少糖', '去冰', '热饮', '脱因', 'coffee', 'latte', 'tea', 'drink'],
  },
  {
    id: 'sleep_schedule',
    label: '作息睡眠',
    terms: ['睡觉', '早睡', '熬夜', '起床', '早起', '午休', '午睡', '作息', '失眠', '睡眠', '夜猫子', '早鸟', 'sleep', 'wake'],
  },
  {
    id: 'english_language',
    label: '英语语言学习',
    terms: ['英语', '英文', '口语', '听力', '背单词', '词汇', '语法', '雅思', '托福', '外语', '双语', 'english', 'ielts', 'toefl'],
  },
  {
    id: 'reading_books',
    label: '阅读书籍',
    terms: ['读书', '看书', '阅读', '书籍', '小说', '电子书', 'kindle', '微信读书', '论文', '精读', '书单', 'reading', 'book'],
  },
  {
    id: 'fitness_sport',
    label: '运动健身',
    terms: ['运动', '健身', '锻炼', '跑步', '慢跑', '晨跑', '夜跑', '游泳', '骑行', '瑜伽', '力量', '有氧', '打球', '羽毛球', '篮球', '散步', 'workout', 'gym', 'run', 'fitness'],
  },
  {
    id: 'review_reflection',
    label: '复盘总结',
    terms: ['复盘', '总结', '周报', '日报', '月报', '回顾', '反思', '反思日志', 'retrospective', 'summary', 'review'],
  },
  {
    id: 'focus_deepwork',
    label: '深度专注效率',
    terms: ['专注', '番茄钟', '心流', '深度学习', '深度工作', '高效', '黄金时段', '勿扰', '静默', '精力', '效率', 'focus', 'deepwork', 'pomodoro'],
  },
  {
    id: 'writing_communication',
    label: '沟通表达风格',
    terms: ['回复', '回答', '简洁', '简短', '直接', '结论', '要点', '列表', '语气', '正式', '口语', '文风', '写作', '排版', '表达', '汇报', 'concise', 'tone', 'style'],
  },
  {
    id: 'coding_engineering',
    label: '软件研发技术',
    terms: ['代码', '编程', '开发', '架构', '后端', '前端', '全栈', '数据库', 'sql', 'git', 'github', '接口', 'api', '调试', '部署', '运维', '测试', 'typescript', 'python', 'rust', 'go', 'node', 'react'],
  },
  {
    id: 'ai_llm',
    label: 'AI 与大模型',
    terms: ['ai', 'llm', '大模型', '提示词', 'prompt', 'agent', '智能体', '模型', 'rag', '向量', '微调', 'claude', 'gpt', 'gemini', 'codex'],
  },
  {
    id: 'meeting_calendar',
    label: '会议与日程',
    terms: ['会议', '开会', '例会', '约会', '日程', '排期', '日历', '预约', '参会', '纪要', 'meeting', 'calendar', 'schedule'],
  },
  {
    id: 'finance_budget',
    label: '财务预算投资',
    terms: ['预算', '花钱', '省钱', '性价比', '报销', '记账', '财务', '理财', '投资', '股票', '基金', '费用', '价格', '成本', 'budget', 'finance'],
  },
  {
    id: 'content_ecommerce',
    label: '内容与电商运营',
    terms: ['短视频', '抖音', '小红书', 'b站', '直播', '带货', '脚本', '口播', '选品', '投放', 'roi', 'gmv', '种草', '爆款', '电商', '达人'],
  },
  {
    id: 'health_medical',
    label: '健康医疗',
    terms: ['体检', '看病', '医生', '吃药', '保健', '颈椎', '腰椎', '眼睛', '护眼', '久坐', '喝水', '健康', 'health', 'medical'],
  },
  {
    id: 'family_social',
    label: '家庭与社交',
    terms: ['家人', '父母', '伴侣', '孩子', '朋友', '同事', '客户', '领导', '社交', '聚会', '送礼', '生日', '纪念日', 'family', 'social'],
  },
  {
    id: 'tools_software',
    label: '工具与软件环境',
    terms: ['mac', 'macos', 'windows', 'ios', 'iphone', '终端', '编辑器', 'vscode', 'cursor', 'obsidian', 'notion', '飞书', '钉钉', '微信', '快捷键', '软件'],
  },
  {
    id: 'privacy_security',
    label: '隐私与安全红线',
    terms: ['隐私', '密码', '密钥', 'token', '保密', '脱敏', '权限', '安全', '备份', '加密', '本地', 'privacy', 'security'],
  },
  {
    id: 'creative_art',
    label: '艺术摄影与设计',
    terms: ['画画', '水彩', '写生', '设计', '摄影', '拍照', '配色', '审美', '音乐', '吉他', '钢琴', '电影', 'design', 'art', 'music'],
  },
]

const CONCEPT_LABEL_MAP = new Map(SEMANTIC_CONCEPTS.map((c) => [c.id, c.label]))

export function canonicalText(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/旅行|出游/g, '旅游')
    .replace(/旅馆|酒店|宾馆/g, '住宿')
    .replace(/学英语|英语练习|练英语|练英文/g, '英语学习')
    .replace(/喝点啥|喝什么|提神饮料/g, '饮品')
}

export function extractLexicalTokens(text) {
  const c = canonicalText(text)
  const result = new Set(c.match(/[a-z0-9]{2,}/g) || [])
  for (const [, pair] of c.matchAll(/(?=([\p{Script=Han}]{2}))/gu)) {
    if (pair && !STOP_BIGRAMS.test(pair)) result.add(pair)
  }
  return result
}

export function extractConceptVector(text) {
  const raw = String(text || '').normalize('NFKC').toLowerCase()
  const vec = new Map()
  const words=new Set(raw.match(/[a-z0-9]+/g) || [])
  for (const concept of SEMANTIC_CONCEPTS) {
    let hits = 0
    for (const term of concept.terms) {
      if (/^[a-z0-9]+$/.test(term)) {
        if (words.has(term) || words.has(term+'s')) hits += 1
      } else if (raw.includes(term)) {
        hits += 1
      }
    }
    if (hits > 0) {
      // Dampened TF weight so repeating one concept doesn't drown out others
      vec.set(concept.id, 1 + Math.log2(hits))
    }
  }
  return vec
}

export function cosineSimilarity(vecA, vecB) {
  if (!vecA.size || !vecB.size) return { score: 0, shared: [] }
  let dot = 0
  let normA = 0
  let normB = 0
  const shared = []
  for (const [k, v] of vecA) {
    normA += v * v
    if (vecB.has(k)) {
      dot += v * vecB.get(k)
      shared.push(k)
    }
  }
  for (const v of vecB.values()) normB += v * v
  if (!dot || !normA || !normB) return { score: 0, shared: [] }
  return { score: dot / (Math.sqrt(normA) * Math.sqrt(normB)), shared }
}

function lexicalScoreFor(queryText, queryTokens, record) {
  const titleTokens = extractLexicalTokens(record.title || '')
  const tagTokens = extractLexicalTokens((record.tags || []).join(' '))
  const scopeTokens = extractLexicalTokens(record.scope || '')

  let score = 0
  const matchedTerms = []
  for (const token of queryTokens) {
    let hit = 0
    if (tagTokens.has(token)) hit += 1.8
    if (titleTokens.has(token)) hit += 1.5
    if (scopeTokens.has(token)) hit += 0.9
    if (hit > 0) {
      score += hit
      matchedTerms.push(token)
    }
  }
  const normQuery = canonicalText(queryText)
  const normTitle = canonicalText(record.title || '')
  if (normTitle && normQuery.includes(normTitle)) {
    score += 100
  }
  return { score, matchedTerms }
}

export function hybridRetrieveMemories(eligible, text, now, holidayCfg = null, { limit = 8 } = {}) {
  if (!eligible?.length || !String(text || '').trim()) {
    return { memories: [], diagnostics: [] }
  }
  const queryTokens = extractLexicalTokens(text)
  const queryVec = extractConceptVector(text)

  const candidates = []
  for (const record of eligible) {
    const obs = observationMatch(record, text, now, holidayCfg)
    if (obs === false) continue

    const lex = lexicalScoreFor(text, queryTokens, record)
    const memText = [record.title, ...(record.tags || []), record.scope].filter(Boolean).join(' ')
    const memVec = extractConceptVector(memText)
    const sem = cosineSimilarity(queryVec, memVec)

    const lexicalHit = lex.score > 0 || obs === true
    // Semantic-only recall requires a confident cosine match (>= 0.32) to prevent noisy false positives.
    const semanticHit = sem.score >= 0.32 && sem.shared.length >= 1

    if (!lexicalHit && !semanticHit) continue

    candidates.push({
      record,
      lexicalScore: lex.score + (obs ? 1.5 : 0),
      semanticScore: semanticHit ? sem.score : 0,
      matchedTerms: lex.matchedTerms,
      matchedConcepts: sem.shared.map((id) => CONCEPT_LABEL_MAP.get(id) || id),
      lexicalHit,
      semanticHit,
    })
  }

  if (!candidates.length) return { memories: [], diagnostics: [] }

  // Assign lexical ranks & semantic ranks independently for Reciprocal Rank Fusion (RRF)
  const lexSorted = [...candidates]
    .filter((c) => c.lexicalHit)
    .sort((a, b) => b.lexicalScore - a.lexicalScore)
  const semSorted = [...candidates]
    .filter((c) => c.semanticHit)
    .sort((a, b) => b.semanticScore - a.semanticScore)

  const lexRankMap = new Map(lexSorted.map((c, idx) => [c.record.id, idx + 1]))
  const semRankMap = new Map(semSorted.map((c, idx) => [c.record.id, idx + 1]))

  const K = 20
  for (const c of candidates) {
    const lr = lexRankMap.get(c.record.id)
    const sr = semRankMap.get(c.record.id)
    let rrf = (lr ? 1.2 / (K + lr) : 0) + (sr ? 0.9 / (K + sr) : 0)
    // Exact title hit stays cleanly at the top
    if (c.lexicalScore >= 100) rrf += 0.5
    // Active temporary override gets a gentle tie-break priority over long-term memories
    if (c.record.validUntil) rrf += 0.006
    c.rrfScore = Number(rrf.toFixed(4))
    c.matchType = c.lexicalHit && c.semanticHit ? 'hybrid' : c.lexicalHit ? 'lexical' : 'semantic'
  }

  candidates.sort((a, b) => b.rrfScore - a.rrfScore || b.lexicalScore - a.lexicalScore)
  const top = candidates.slice(0, limit)

  return {
    memories: top.map((c) => c.record),
    diagnostics: top.map((c) => ({
      id: c.record.id,
      title: c.record.title,
      category: c.record.category || 'preference',
      pinned: Boolean(c.record.pinned),
      scope: c.record.scope || '',
      tags: c.record.tags || [],
      matchType: c.matchType,
      lexicalScore: Number(c.lexicalScore.toFixed(2)),
      semanticScore: Number(c.semanticScore.toFixed(2)),
      rrfScore: c.rrfScore,
      matchedTerms: c.matchedTerms,
      matchedConcepts: c.matchedConcepts,
    })),
  }
}

const CATEGORY_ORDER = { persona: 0, constraint: 1, preference: 2, habit: 3, context: 4 }

export function selectCoreMemories(eligible, limit = 10) {
  return (eligible || [])
    .filter((m) => m.pinned === true)
    .sort((a, b) => {
      const ca = CATEGORY_ORDER[a.category] ?? 9
      const cb = CATEGORY_ORDER[b.category] ?? 9
      if (ca !== cb) return ca - cb
      return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
    })
    .slice(0, limit)
}
