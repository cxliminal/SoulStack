import { planProposalBatches } from './proposal-batches.mjs'
import { CodexError } from './codex.mjs'

// Match against detail rows, not shared section headings. Repeated excerpts
// need the model's plan date to identify a unique day.
function rowFor(action, batch) {
  const { evidence } = action
  // Do not match a partial number (e.g. "Day 1" inside "Day 13").
  const boundary = new RegExp(
    (/^[0-9０-９]/.test(evidence) ? '(?<![0-9０-９])' : '') +
      RegExp.escape(evidence) +
      (/[0-9０-９]$/.test(evidence) ? '(?![0-9０-９])' : ''),
  )
  const rows = batch.detailLines.flatMap((line, i) => (boundary.test(line) ? [i] : []))
  if (rows.length === 1) return rows[0]
  // "1. 校对 1" is also a substring of "11. 校对 11". Prefer an exact row.
  const exact = rows.filter((i) => batch.detailLines[i].trim() === action.evidence.trim())
  if (exact.length === 1) return exact[0]
  return rows.find((i) => batch.dayDates[i] && batch.dayDates[i] === action.changes.planDate)
}

function mergeBatch(result, response, batch, number, text) {
  const { actions, origins, proposalIssues } = result
  const first = number === 1
  const issue = (reason, index = null) => proposalIssues.push({ batch: number, index, reason })
  for (const error of response.proposalIssues || []) issue(error.reason, error.index)
  const projects = response.actions.filter((a) => a.kind === 'project' && a.op === 'create')
  const localParent = response.actions.indexOf(projects[0])
  if (batch.newProject && first && projects.length !== 1) {
    issue('未能确定唯一的新项目，无法将各批次待办关联到同一个项目。')
    return
  }
  const covered = new Set()
  for (const [i, a] of response.actions.entries()) {
    const index = response.actionNumbers?.[i] ?? i + 1
    const allowed =
      a.kind === 'task' ||
      (first &&
        batch.newProject &&
        (a.kind === 'project' || (a.kind === 'milestone' && text.includes('里程碑'))))
    if (!allowed || a.op !== 'create' || a.targetId != null) {
      issue('本批包含计划范围外的操作，已跳过。', index)
      continue
    }
    if (!a.evidence?.trim() || !batch.text.includes(a.evidence) || !text.includes(a.evidence)) {
      issue('无法在本批原文中核对操作依据。', index)
      continue
    }
    const changes = { ...a.changes }
    const child = batch.newProject && a.kind !== 'project'
    const dependency = child ? actions.findIndex((p) => p.kind === 'project') : null
    if (
      (child && dependency < 0) ||
      (a.dependsOn != null && !(child && first && a.dependsOn === localParent)) ||
      (changes.projectId != null && !(child && !first && changes.projectId === '__batch_project__'))
    ) {
      issue('无法确认此项与计划所属项目的依赖关系。', index)
      continue
    }
    delete changes.projectId
    if (a.kind === 'task') {
      const row = rowFor(a, batch)
      if (row === undefined) {
        issue('无法用原文依据唯一定位本批待办，请保留对应的行号或天数。', index)
        continue
      }
      // An explicit start date and day number determine the calendar day,
      // including rest days. Never reset the day counter between batches.
      if (batch.dayDates[row]) changes.planDate = batch.dayDates[row]
      if (
        covered.has(row) &&
        actions.some(
          (p) =>
            p.kind === 'task' &&
            p.evidence === a.evidence &&
            p.changes.title === changes.title &&
            p.changes.planDate === changes.planDate,
        )
      ) {
        issue('同一条明细重复生成了相同待办，已跳过重复项。', index)
        continue
      }
      covered.add(row)
    }
    actions.push({ ...a, changes, dependsOn: dependency })
    origins.push({ batch: number, index })
  }
  if (first && batch.newProject && text.includes('里程碑') && !actions.some((a) => a.kind === 'milestone'))
    issue('未匹配到里程碑，请核对是否需要补充。')
  const missed = batch.detailLines.flatMap((line, i) =>
    covered.has(i) || /完全休息/.test(line) ? [] : [batch.dayNumbers[i] ?? i + 1],
  )
  if (missed.length)
    issue(
      (batch.dayNumbers.length
        ? '第 ' + missed.join('、') + ' 天'
        : '本批第 ' + missed.join('、') + ' 条明细') + '未匹配到待办，请核对。',
    )
}

export async function generateTurnProposals(model, input, selection, options) {
  const batches =
    !input.readOnly &&
    !input.noteWrite &&
    !input.focusId &&
    !input.attachments?.length &&
    input.channel !== 'voice'
      ? planProposalBatches(input.text, input.now)
      : null
  if (!batches) return model(input, selection, options)
  const result = { actions: [], origins: [], proposalIssues: [], proposalBatchCount: 0 }
  for (const [i, batch] of batches.entries()) {
    result.proposalBatchCount++
    let response
    try {
      response = await model({ ...input, text: batch.text }, selection, {
        ...options,
        ...(i ? { sessionId: null, persistSession: false } : {}),
        batchInstruction: batch.instruction,
        batchProject: batch.newProject && i > 0,
      })
    } catch (error) {
      if (error.workspaceUnavailable || options.signal?.aborted) throw error
      const errors = error.proposalIssues || [
        {
          index: null,
          reason: error instanceof CodexError ? error.message : '此批生成失败，请单独重试本批内容。',
        },
      ]
      result.proposalIssues.push(...errors.map((e) => ({ ...e, batch: i + 1 })))
      if (i === 0 && batch.newProject) break
      continue
    }
    if (!i && response.sessionId) result.sessionId = response.sessionId
    mergeBatch(result, response, batch, i + 1, input.text)
    if (!i && batch.newProject && !result.actions.some((a) => a.kind === 'project')) break
  }
  return result
}
