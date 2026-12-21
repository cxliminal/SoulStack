import { realpath } from 'node:fs/promises'
import { extensions, rgBinary, rgFiles, walk } from './workspace-files.mjs'
import { dirname, join } from 'node:path'
import { localOnly, validPath } from '../shared/attachments.mjs'
import { skipWorkspaceEntry } from './cli-common.mjs'
import { readNote } from './workspace-notes.mjs'
import { containsCredential } from './attachment-privacy.mjs'
import { check } from './db.mjs'

const eligible = new RegExp('\\.(' + extensions.replaceAll(',', '|') + ')$', 'i')
const maxFile = 2 * 1024 * 1024
const fold = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
const allowed = (path) =>
  validPath(path) &&
  !path.split('/').some(skipWorkspaceEntry) &&
  !localOnly(path) &&
  eligible.test(path) &&
  !containsCredential(path)

export async function workspaceTarget(dirs, ref) {
  const match = typeof ref === 'string' && /^(\d+)\/(.+)$/.exec(ref)
  const root = match && dirs[Number(match[1]) - 1]?.path
  check(root && allowed(match[2]), '请输入挂载目录编号和有效的相对文本文件路径，例如 1/笔记/想法.md。')
  const path = join(root, match[2])
  const parent = dirname(path)
  check((await realpath(parent).catch(() => null)) === parent, '上级目录不存在或含有符号链接。')
  return path
}

export async function readWorkspaceText(dirs, ref) {
  const note = await readNote(await workspaceTarget(dirs, ref), maxFile, { allowEmpty: true })
  check(!note.notice, note.notice)
  return note.text
}

export async function searchWorkspace(dirs, raw, { limit = 12 } = {}) {
  const query = raw.trim()
  check(dirs.length, '请先挂载本地资料目录。')
  check(
    query && query.length <= 200 && !/[\x00-\x1f]/.test(query) && !containsCredential(query),
    '请使用 1 到 200 个字符的单行关键词，避免包含凭据。',
  )
  const bin = await rgBinary()
  const state = { deadline: Date.now() + 15_000, partial: false }
  const hits = new Map()
  const nameKey = fold(query)
  const textKey = query.toLowerCase()
  for (const [index, { path: root }] of dirs.entries()) {
    check((await realpath(root).catch(() => null)) === root, '挂载目录已断开或位置发生变化。', 409)
    for (const term of bin ? ['', query] : [null]) {
      const files = bin ? rgFiles(bin, root, term, state) : walk(root, state)
      for await (const relative of files) {
        if (Date.now() > state.deadline) return { hits: [...hits.values()], partial: true }
        const ref = index + 1 + '/' + relative
        if (hits.has(ref)) continue
        const nameMatch = fold(relative).includes(nameKey)
        if ((term === '' && !nameMatch) || !allowed(relative)) continue
        const note = await readNote(join(root, relative), maxFile)
        if (!note.text) continue
        const pos = note.text.toLowerCase().indexOf(textKey)
        if (pos < 0 && !nameMatch) continue
        const line = pos < 0 ? null : note.text.slice(0, pos).split('\n').length
        const excerpt = note.text
          .slice(Math.max(0, pos - 60), Math.max(0, pos) + query.length + 110)
          .replace(/\s+/g, ' ')
          .trim()
        if (hits.size === limit) return { hits: [...hits.values()], partial: true }
        hits.set(ref, { ref, line, excerpt })
      }
    }
  }
  return { hits: [...hits.values()], partial: state.partial || Date.now() > state.deadline }
}

export function localLookup(text) {
  const command =
    /^(?:\/(搜索|读取|search|read)\s+|(?:请)?(?:在(?:本地)?资料(?:库|目录)中)?全文(?:搜索|检索)\s*[:：]?\s*)([^\n]+)$/iu.exec(
      text,
    )
  if (
    !command ||
    (!command[1] && /[,，;；]|然后|并(?:且|将|把|创建|总结|提醒|修改|生成)|顺便/u.test(command[2]))
  )
    return null
  return {
    read: /^(读取|read)$/i.test(command[1]),
    value: command[2].trim().replace(/^[“「《"]|[”」》"]$/gu, ''),
  }
}

export async function answerLocalLookup(dirs, { read, value }) {
  if (read) {
    const text = await readWorkspaceText(dirs, value)
    return (
      '本机读取 · ' +
      value +
      '\n\n' +
      (text.slice(0, 65536) || '（空文件）') +
      (text.length > 65536 ? '\n（仅显示前 65536 个字符）' : '')
    )
  }
  const { hits, partial } = await searchWorkspace(dirs, value)
  const header = hits.length ? '本机检索 · ' + hits.length + ' 份资料' : '没有找到匹配的可读资料。'
  const items = hits.map(
    ({ ref, line, excerpt }) => ref + (line ? ' · 第 ' + line + ' 行' : '') + '\n' + excerpt,
  )
  return [
    header,
    ...items,
    partial && '只显示部分结果，请缩小范围后重试。',
    hits.length && '用 /读取 加上方路径查看原文。',
  ]
    .filter(Boolean)
    .join('\n\n')
}

// Mixed business requests must retain the application's evidence/approval
// pipeline. Explicit /问资料 always means read-only, regardless of its contents.
export function workspaceInquiry(text, { explicitOnly = false } = {}) {
  const question = text.trim()
  if (/^\/问资料\s+\S/u.test(question)) return true
  if (explicitOnly) return false
  if (
    /待办|任务|项目|联系人|日历|提醒|记忆|人脉|学习计划|记下|记住|新增|修改|创建|新建|删除|写入|移除/u.test(
      question,
    )
  )
    return false
  return /^(?:请|麻烦)?(?:帮我|给我|为我)?(?:在|从|查阅|查看|搜索|检索|查找|阅读|总结|解读|根据|结合)(?:我的|本地|本机|已)?(?:挂载(?:的)?(?:目录|文件夹|资料)|资料(?:目录|库)|知识库)/u.test(
    question,
  )
}
