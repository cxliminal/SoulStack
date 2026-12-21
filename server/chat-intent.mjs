import { check } from './db.mjs'
import { documentQuestionTitle } from '../shared/document-question.mjs'

const compact = (value) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s“”「」『』"']/g, '')
const negated =
  /(?:不要|不想|不准|不允许|不能|请勿|不必|无需|别|先不|还不|不需要|不打算|不应该|没(?:有)?|尚未|并未|未曾|未|禁止|不)(?!忘)/
const deletion = /删(?:除|了|掉)?|移除|放入回收站|移入回收站|移到回收站|丢进回收站/
const cancellation = /取消|不(?:再)?做了|不用做了|不做这|停止|关掉|停掉|作废|放弃|跳过|不再继续/
const completion = /完成|做完|搞定|办完|办结|已做|已交付|交付了|弄完|结项|结案|收工|打勾|勾掉|搞好了/
const startTask =
  /(?:标记|标|设定|设置|设|改|切换|调整|更新|置)(?:为|成|到|至|回)?(?:正在)?进行中|(?:现在|已经|已|立即)?开始(?:处理|做|执行|推进|了|\0)/
const resetTask =
  /(?:标记|标|设定|设置|设|改|切换|调整|更新|恢复|重置|置)(?:为|成|到|至|回)?未开始|重置(?:待办|任务)?进度/
const future =
  /准备|计划要|打算|希望|需要|争取|预计|将要|下周|下个|明天|后天|明早|明晚|应该|还要|想要|待完成|以后再/
const detail =
  /(?:的|里的|中的|上的|目标)(?:提醒|通知|闹钟|备注|说明|链接|附件|进展|子步骤|子任务|截止日期|计划日|标签|优先级|关联|重复规则)/

export function readOnlyQuestion(input) {
  if (documentQuestionTitle(input.text)) return true
  const text = compact(input.text)
  if (/(?:请勿|不要|不用|无需|别|禁止|先不|暂不)(?:实际|真的|直接)?(?:执行|写入|落库|保存到系统)/.test(text))
    return true
  if (
    /只读(?:分析|查询|查看|模式|回答|讨论|操作|检查|总结|[,.。;?!]|$)|只(?:是|想)?(?:查|问问|讨论|分析|咨询|看看)|仅(?:供|做|需)?(?:讨论|参考|分析|查询)|(?:不要|别|不需要)(?:进行|做|执行|生成|提出)?(?:任何)?(?:修改|更改|变更|操作|写入|提案|改动)|你觉得|你认为|给我(?:一些|点)?建议/.test(
      text,
    )
  )
    return true
  return (
    Boolean(input.workspace?.taskQuery) &&
    !/(?:之后|然后|同时|再帮我|顺便|并|,)(?:请|把|帮我|将|再|也)*(?:添加|完成|取消|删除|移动|改|标记|设)/.test(
      text,
    )
  )
}

// A valid substring alone is insufficient: it could start immediately after
// “不要”. Inspect the complete user clause and require the correct operation
// and target together. The selected record already disambiguates its title.
function permits(clause, verb) {
  const action = clause.search(verb)
  if (action < 0) return false
  const left = clause.slice(0, action)
  return (
    !negated.test(left) &&
    !/(?:能不能|能否|是否|有没有|怎么|如何|为什么|能|可以)$/.test(left) &&
    !/(?:了吗|了没|了吗呀|没有|吗|么|怎么办|可以吗|行吗)$/.test(clause)
  )
}

export function guardTaskDecision(input, before, { kind, op, evidence, changes }) {
  const progress = kind === 'task' && op === 'update' && Object.hasOwn(changes || {}, 'inProgress')
  if (
    !progress &&
    (!['project', 'task', 'milestone'].includes(kind) || !['delete', 'cancel', 'complete'].includes(op))
  )
    return
  const name = compact(before.title)
  const verb = progress
    ? changes.inProgress
      ? startTask
      : resetTask
    : { delete: deletion, cancel: cancellation, complete: completion }[op]
  const items =
    kind === 'task'
      ? input.workspace?.activeTasks
      : kind === 'project'
        ? input.workspace?.activeProjects
        : null
  const single =
    items?.length === 1 &&
    items[0].id === before.id &&
    /(?:第[一1]|这|那|唯一)(?:件|个|条)(?:事|任务|待办|项目)/.test(input.text)
  const named = input.focusId === before.id || single
  const protectTitles = (text) => {
    for (const item of [...input.records, ...(items || [])]) {
      if (item.kind !== kind || item.id === before.id || !item.title) continue
      const longer = compact(item.title)
      if (longer.length > name.length && longer.includes(name)) text = text.replaceAll(longer, '另一个对象')
    }
    return text.replaceAll(name, '\0')
  }
  const clauses = protectTitles(compact(input.text)).split(
    /[。?!;,]|(?:但是|但|并且|然后|并)(?=别|不要|先|再|取消|完成|删除|移除|保留|标记|暂停|把|将)/,
  )
  const quote = protectTitles(compact(evidence))
  const valid =
    verb.test(quote) &&
    clauses.some((clause) => {
      if (!clause || !(quote.includes(clause) || clause.includes(quote))) return false
      if (!named && !clause.includes('\0')) return false
      const request = progress ? clause.replace(/从未开始/g, '从原状态') : clause.replaceAll('\0', '目标')
      if (!permits(request, verb) || detail.test(request)) return false
      if ((progress || op === 'complete') && future.test(request) && !/标记|标为|设为|勾选/.test(request))
        return false
      if (
        op !== 'complete' &&
        /(?:删除|取消|移除)(?:这条|这个|该)?(?:提醒|通知|闹钟|备注|附件|链接|标签|子步骤|子任务|关联|优先级)/.test(
          request,
        )
      )
        return false
      return true
    })
  check(valid, '请明确说明要处理的完整名称和操作，或先选定对应记录。')
}

export function guardExtensionRemoval(text, action, ext) {
  const { op, evidence, changes } = action
  if (op !== 'delete' && op !== 'uninstall') return
  const names = [ext.id, ext.name, ext.shortName].filter(Boolean).map(compact)
  const quote = compact(evidence)
  const source = compact(text)
  const verb = op === 'delete' ? deletion : /卸载|卸掉/
  const clauses = source.split(/[。?!;,]|(?:但是|但|并且|然后|并)(?=别|不要|先|再|卸载|安装|保留|把|将)/)
  const target = clauses.find(
    (clause) =>
      names.some((n) => clause.includes(n) && quote.includes(n)) && permits(clause, verb) && verb.test(quote),
  )
  check(target, '请在原话中明确写出要卸载或删除的扩展名称。')
  if (op === 'delete' || changes?.purgeData === true) {
    check(
      !/(?:保留|留着|保住|别|不要|无需|不用|不必|不清|不删).{0,14}(?:数据|记录|配置|内容|资料)/.test(source),
      '原话要求保留扩展数据，不能清空。',
    )
    const erase =
      /(?:清空|清除|抹除|删除|清理|删掉)(?:掉|其|它的|所有|全部|本地|相关|该扩展的|历史|工作台的)*(?:数据|记录|配置和数据|内容|资料)/
    const explicit = (part) =>
      erase.test(part) ||
      (op === 'delete' &&
        /(?:扩展|模块|工作台)(?:及|和|以及|连同|包含)(?:其|所有|全部|本地)*(?:数据|内容|记录)/.test(part))
    check(explicit(quote) && explicit(target), '清空扩展内容需要在同一项中明确指定删除数据。')
    if (op === 'delete') check(/扩展|模块|工作台/.test(target), '请明确要删除整个扩展及其数据。')
  }
}
