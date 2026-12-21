import { buildCategoryTree } from '../shared/project-categories.mjs'

export async function projectCategoryContext(db) {
  const { rows } = await db.query('SELECT id, name, "parentId", ordinal, archived FROM project_categories')
  // Build paths before filtering. Active children retain their complete path
  // even if the parent is no longer available for new assignments.
  return buildCategoryTree(rows)
    .flat.filter((category) => !category.archived)
    .map(({ id, name, parentId, path }) => ({ id, name, parentId, path }))
}

const normalize = (value) =>
  value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[ \t]*[/>→›][ \t]*/g, '/')

// Only explicit category requests qualify. A note or exercise that mentions a
// category name does not grant permission to move a project.
const categoryCue = /(?:归类(?:到|至|为|在)|归入|归到|划入|分类(?:到|至|为|是|设为|改为|设置为|\s*:))\s*(.+)/u
const locationCue = /(?:放在|放到|放入|移动到|移至|移到|挂在)\s*(.+)/u
const beforeProject = /在\s*(.+?)下(?:面)?\s*(?:新建|创建|添加|建立|建).{0,30}项目/u

function categoryPath(clause, categoryId) {
  if (clause.trimStart().startsWith('|')) return null
  const direct = categoryCue.exec(clause)
  const match = direct || beforeProject.exec(clause) || locationCue.exec(clause)
  if (!match || (!direct && !/\D\/|分类/u.test(match[1]))) return null
  const subject = clause.slice(0, match.index)
  if (/(?:待办|任务|文档|文件|笔记|里程碑|附件|邮件|资料)(?!.*项目)/u.test(subject)) return null
  if (/(?:无需|请勿|别|禁止|不)/u.test(subject)) {
    if (categoryId != null)
      throw new ProjectCategoryError(
        'project_category_conflict',
        '原话包含不归类的要求，请核对目标项目和分类。',
      )
    return null
  }
  return match[1].trim()
}

export class ProjectCategoryError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ProjectCategoryError'
    this.code = code
    this.status = 400
  }
}

function byPath(reference, categories) {
  // Try a literal match first: “下” and “分类” may be part of a real name.
  const bare = reference
    .replace(/并(?:且)?(?:安排|创建|制定|添加|生成|列出|设置|设定|新建).+$/u, '')
    .replace(/(?:分类)?下(?:面)?(?:并.*)?$|分类$/u, '')
  for (const part of new Set([reference, bare])) {
    const path = part.replace(/^[\s“「《【"*]+|[\s”」》】"*]+$/gu, '')
    const choices = categories.filter(
      (category) =>
        normalize(category.path) === path || (!path.includes('/') && normalize(category.name) === path),
    )
    if (choices.length > 1)
      throw new ProjectCategoryError(
        'project_category_ambiguous',
        '有同名项目分类，请提供完整路径，例如「生活 / 健康」。',
      )
    if (choices.length === 1) return choices[0]
  }
  throw new ProjectCategoryError('project_category_unknown', '所选项目分类不存在或已停用，请核对完整路径。')
}

function assignmentClauses(action, text, projectCount) {
  const source = normalize(text)
  if (projectCount === 1) return source.split(/[,。;!?\n]/u)

  // Keep the original surrounding words, particularly negations omitted from
  // a model's evidence. Do not share one project's request with its siblings.
  const evidence = normalize(action.evidence || '')
  const start = source.indexOf(evidence)
  if (!evidence || start < 0 || start !== source.lastIndexOf(evidence)) return []
  const clauses = [...source.matchAll(/[^,。;!?\n]+/gu)]
    .filter((m) => m.index < start + evidence.length && m.index + m[0].length > start)
    .map((m) => m[0])
  const title = normalize(action.changes?.title || '')
  if (!title || !source.includes(title)) return clauses.length === 1 ? clauses : []
  if (!evidence.includes(title)) return []
  return clauses.filter(
    (clause, i) => clause.includes(title) || (!clause.includes('项目') && clauses[i - 1]?.includes(title)),
  )
}

export function resolveProjectCategory(action, text, categories = [], projectCount = 1) {
  if (action.kind !== 'project' || !['create', 'update'].includes(action.op)) return action
  const categoryId = action.changes?.categoryId
  if (categoryId != null && !categories.some((category) => category.id === categoryId))
    throw new ProjectCategoryError(
      'project_category_unknown',
      '模型返回了不可用的项目分类编号，请核对后重试。',
    )
  const paths = assignmentClauses(action, text, projectCount)
    .map((clause) => categoryPath(clause, categoryId))
    .filter(Boolean)
  if (!paths.length) return action
  const selected = new Set(paths.map((path) => byPath(path, categories).id))
  if (selected.size !== 1)
    throw new ProjectCategoryError(
      'project_category_ambiguous',
      '检测到多个项目分类，请明确该项目应归入的完整路径。',
    )
  const [choice] = selected
  if (categoryId != null && categoryId !== choice)
    throw new ProjectCategoryError(
      'project_category_conflict',
      '模型选择的项目分类与原话不符，请核对分类路径。',
    )
  return { ...action, changes: { ...action.changes, categoryId: choice } }
}
