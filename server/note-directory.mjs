import { createHash } from 'node:crypto'
import { one, check } from './db.mjs'
import { noteKey, notePath, titleOf } from '../shared/note-links.mjs'
import { listNoteDirectoryPaths, readNoteCopySource } from './note-copy-source.mjs'
import { libraryConfig } from './notes.mjs'

// Only called for an explicit, positive note creation request. A reference to
// a directory in a question or an individual filename must never expand it.
const unquote = (s) =>
  s
    .trim()
    .replace(/^(?:《|「|“|"|`)(.+)(?:》|」|”|"|`)$/u, '$1')
    .trim()
export function directoryIntent(text, instruction) {
  const verb = /复制|拷贝|导入/.exec(instruction)
  if (!verb || !instruction.slice(verb.index + verb[0].length).includes('笔记')) return null
  const prefix = text.slice(0, verb.index).replace(/^(?:(?:请|帮我|麻烦|你|给我|把|将|从)|\s)+/, '')
  const tail = text.slice(verb.index + verb[0].length)
  const before = prefix || tail.split(/(?:到|至|进|为)(?:我们|我|Soul\s*Stack)?的?笔记/i)[0]
  // Keep quoted names intact. Never interpret a specific file inside a
  // directory (e.g. “学习目录里的阅读.md”) as the whole directory.
  const match = /^(.+)(?:文件夹|目录)(.*)$/u.exec(before.trim())
  if (!match) return null
  const after = match[2].replace(/[\s，、,]/gu, '')
  if (
    !/^(?:里|下|中|内)?的?(?:全都|全部的?|所有的?|整个|都|原样|原文|完整|递归|批量|直接|一并|一起|整理|分类|一下|和|然后|再|并且?|后|内容|文件|笔记|资料|文档)*$/u.test(
      after,
    )
  )
    return null
  const src = match[1]
    .trim()
    .replace(/^(?:本地|本机|工作区|资料库|挂载目录|挂载)\s*的?\s*/, '')
    .replace(/^整个\s*/, '')
  const scoped = /^(.+?)(?:下面的|下的|里面的|里的|中的)(.+)$/u.exec(src)
  const mount = scoped ? unquote(scoped[1].trim().replace(/(?:目录|文件夹)$/, '')) : null
  const folder = unquote(scoped ? scoped[2] : src)
  if (!folder || /^(?:这|那|上面|当前|该|指定)(?:个|份)?$/.test(folder) || /[。；;！!？?]/.test(folder))
    return null
  const target = tail.match(
    /笔记(?:库)?(?:里|中|内)?(?:的|下的|\/|到)?\s*(?:\[\[|《|「|“|"|`)(.+?)(?:\]\]|》|」|”|"|`)/u,
  )?.[1]
  return {
    mount,
    folder,
    target,
    organize:
      /重构|重新分类|分类整理|按.{1,6}(?:归类|分类)|整理.{0,6}(?:结构|层级)/.test(instruction) &&
      !/保留.{0,8}(?:结构|层级)|原样/.test(instruction),
  }
}

function topic(name) {
  const label = /^(?:【(.{1,32})】|(.{2,32}?)\s+-\s+)/u.exec(name)
  if (label) return (label[1] || label[2]).trim()
  if (/课表|计划|安排|路线图/.test(name)) return '学习计划'
  if (/练习|习题|作业|实战/.test(name)) return '练习'
  if (/教程|指南|入门|手册/.test(name)) return '教程'
  if (/复盘|总结|回顾/.test(name)) return '复盘'
  return '资料'
}

function destination(source, folder, request) {
  const root = request.target || folder || request.folder
  const relative = folder ? source.slice(folder.length + 1) : source
  const parts = relative.replace(/\.(md|markdown|txt)$/i, '').split('/')
  const title = parts.pop()
  let path = [root]
  // Keep established subject areas, collapse repeated wrappers and only
  // classify loose files when the user explicitly asks to restructure.
  for (const part of parts) {
    if (!request.organize || noteKey(titleOf(path.at(-1))) !== noteKey(part)) path.push(part)
  }
  if (request.organize && path.length === 1) path.push(topic(title))
  return notePath([...path, title].join('/'))
}

// Old conversations may still contain a cursor. Only those need a list hash.
// One request now processes the entire remaining directory, with no new cursor.
export async function readNoteDirectory(pool, dirs, request, thread, text, prior) {
  let start = 0,
    previous
  if (prior) {
    previous = (
      await one(
        pool,
        `SELECT "noteBatch" FROM conversations
      WHERE id=$1 AND "threadId"=$2 AND text=$3 AND status='ready'
      AND NOT EXISTS(SELECT 1 FROM proposals WHERE "conversationId"=$1 AND status IN ('pending','waiting'))`,
        [prior, thread.id, text],
      )
    )?.noteBatch
    check(
      previous?.next &&
        previous.agentEpoch === thread.agentEpoch &&
        previous.noteEpoch === (await libraryConfig(pool)).epoch,
      '请先处理上一批提案。若目录授权或笔记库已变化，请重新发起导入。',
      409,
    )
    start = previous.next
  }
  const { dir, folder, paths, skipped } = await listNoteDirectoryPaths(dirs, request)
  if (previous) {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([dir.id, folder, paths]))
      .digest('hex')
    check(previous.fingerprint === fingerprint, '目录文件列表已变化，请重新核对后发起导入。', 409)
  }
  return {
    dir,
    folder,
    paths,
    request,
    start,
    skipped,
    prior,
    invalid: 0,
    duplicate: 0,
    fingerprint: previous?.fingerprint,
  }
}

// The caller stores each validated snapshot locally before reading more files.
export async function* directoryFiles(directory) {
  const { dir, folder, paths, request, start } = directory
  for (let i = start; i < paths.length; i++) {
    const path = paths[i]
    const target = destination(path, folder, request)
    try {
      check(target, '无法用该文件名创建笔记。')
      const { markdown } = await readNoteCopySource([dir], path)
      yield { path, target, markdown }
    } catch (error) {
      if (![400, 404].includes(error.status)) throw error
      directory.invalid++
    }
  }
}

export function directorySummary(directory, count) {
  const { paths, start, request, skipped, invalid, duplicate } = directory
  const parts = [
    paths.length
      ? '本机检索到 ' +
        paths.length +
        ' 份 Markdown / TXT 文件。' +
        (start ? '已接着处理剩余 ' + (paths.length - start) + ' 份。' : '')
      : '所选目录中没有可复制的 Markdown 或 TXT 文件。',
  ]
  if (count) {
    parts.push(
      '已准备 ' +
        count +
        ' 篇私密笔记，批准后才会写入。' +
        (request.organize
          ? '按已有子目录和文件名分类，原文不变。请核对新路径和相对链接。'
          : '保留目录结构和原文。'),
    )
  } else parts.push('未生成新提案。')
  if (duplicate) parts.push('跳过 ' + duplicate + ' 份已有相同内容的文件。')
  if (skipped) parts.push('目录中已排除 ' + skipped + ' 个不支持或受保护的条目。')
  if (invalid) parts.push('跳过 ' + invalid + ' 份内容敏感、不可读取、空白、路径无效或超过 1 MiB 的文件。')
  return parts.join(' ')
}
