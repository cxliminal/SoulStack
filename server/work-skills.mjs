import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { check } from './db.mjs'
import { readNote } from './workspace-notes.mjs'

const roots = ['.agents', '.codex'].map((dir) => join(homedir(), dir, 'skills'))

async function installed(skillRoots = roots) {
  const catalog = new Map()
  for (const root of skillRoots) {
    const path = await realpath(root).catch(() => null)
    if (!path) continue
    for (const item of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      if (!item.isDirectory() || item.name.startsWith('.') || catalog.has(item.name)) continue
      const file = join(path, item.name, 'SKILL.md')
      if ((await lstat(file).catch(() => null))?.isFile()) catalog.set(item.name, file)
    }
  }
  return catalog
}

export async function listSkills(skillRoots, query) {
  const names = [...(await installed(skillRoots)).keys()]
  return names
    .filter((name) => name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort()
    .slice(0, 200)
}

export async function planSkill(skillRoots, name) {
  const path = (await installed(skillRoots)).get(name)
  check(path, '未找到此本机技能。')
  const original = await readNote(path)
  check(original.text, original.notice)
  return {
    label: '使用技能 ' + name,
    preview: { path, instructions: original.text },
    async execute() {
      const note = await readNote(path)
      check(note.text === original.text, '确认期间技能说明发生变化，请重新核对。', 409)
      return { name, instructions: note.text }
    },
  }
}
