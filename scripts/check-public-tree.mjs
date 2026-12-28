// Check the Git index, including files in a pending first commit. This catches
// accidental paths, not all kinds of sensitive data. Also run a secret scanner.
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, lstatSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { parse } from 'yaml'
import { checkStageSource } from './folia-stage/archive.mjs'

const includeNew = process.argv.includes('--include-untracked')
const flags = includeNew ? ['--others', '--exclude-standard', '--cached'] : []
const entries = execFileSync('git', ['ls-files', '--stage', '-z', ...flags], { encoding: 'utf8' })
const issues = []
let count = 0
for (const entry of entries.split('\0').filter(Boolean)) {
  const tracked = /^([0-7]{6}) [a-f0-9]+ \d\t/.exec(entry)
  const path = entry.slice(tracked?.[0].length || 0)
  count++
  if (tracked ? !['100644', '100755'].includes(tracked[1]) : !lstatSync(path).isFile())
    issues.push(path + ' is not a regular file')
  if (path === 'scripts/folia-stage/release.zip') {
    // This one intentional archive ships with the offline desktop build.
    // Review its payload too, including the nested source distribution.
    const files = unzipSync(readFileSync(path))
    await checkStageSource(files['source.zip'])
    for (const name of [...Object.keys(files), ...Object.keys(unzipSync(files['source.zip']))]) {
      if (
        !name.split('/').every((part) => /^[\w-][\w.-]*$/.test(part)) ||
        !(name === 'LICENSE' || name === 'source.zip' || /\.(?:[mt]?js|tsx?|css|json|md|html|txt|svg|png|woff2|fpx)$/i.test(name))
      )
        issues.push('Unexpected archive member: ' + name)
    }
    continue
  }
  if (
    /(^|\/)(?:\.env(?:\..+)?|\.npmrc|\.local|\.ssh|node_modules|coverage|dist|tmp|output|pg|native\/build|credentials\.json|auth\.json|\.DS_Store|main$)(?:\/|$)/i.test(
      path,
    ) ||
    /\.(?:dump|db|backup|sqlite3?|key|pem|pfx|p12|app|dmg|pkg|mov|webm|log|zip|har)(?:\/|$)/i.test(path)
  )
    issues.push('Local or private artifact: ' + path)
  if (/\.(?:png|m4a|jpg|jpeg|webp|bin|mp4)$/i.test(path)) {
    const approved = [
      /^docs\/images\/[\w-]+\.(?:png|webp)$/,
      /^docs\/voice-screens\/(?:projects-(?:cards|list)|speech-(?:answer|import|interpreter|listening|mic-check|recording|result|review|speakers|two-inputs|video))\.png$/,
      /^ios\/SoulStackMobile\/Assets\.xcassets\/AppIcon\.appiconset\/icon-(?:40|58|60|80|87|120|180|1024)\.png$/,
      /^public\/icons\/soulstack-(?:180|192|512)\.png$/,
      /^public\/focus-audio\/[\w-]+\.m4a$/,
      /^tests\/fixtures\/folia-silent\.mp4$/,
      /^public\/(?:scenes\/(?:samples\/)?)?[\w-]+\.jpg$/,
      /^public\/scenes\/koi-top\.png$/,
      /^public\/scenes\/atlas\/[a-z]+\.jpg$/,
      /^public\/scenes\/atlas\/(?:portrait\/)?zodiac_(?:rat|ox|tiger|rabbit|dragon|snake|horse|goat|monkey|rooster|dog|pig)\.(?:jpg|bin)$/,
    ]
    if (!approved.some((pattern) => pattern.test(path))) issues.push('Review asset provenance: ' + path)
    if (path.endsWith('.bin') && readFileSync(path).length !== 256 * 144 * 2)
      issues.push('Unexpected relief grid size: ' + path)
  }
  if (/\.md$/.test(path) && !path.includes('/notes-example/')) {
    const md = readFileSync(path, 'utf8')
    for (const [, ref] of md.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:[a-z]+:|#|\/)/i.test(ref)) continue
      const dest = decodeURIComponent(ref.split('#')[0])
      if (!existsSync(resolve(dirname(path), dest))) issues.push('Missing link in ' + path + ' → ' + dest)
    }
  }
  if (path.startsWith('.github/') && /\.ya?ml$/.test(path)) parse(readFileSync(path, 'utf8'))
}
if (!count) throw new Error('No files in the Git index')
if (issues.length) {
  console.error(issues.join('\n'))
  process.exitCode = 1
} else console.log('Checked ' + count + (includeNew ? ' working tree' : ' tracked') + ' files, documentation links and GitHub YAML.')
