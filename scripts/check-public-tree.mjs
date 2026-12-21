// Check the Git index, including files in a pending first commit. This catches
// accidental paths, not all kinds of sensitive data. Also run a secret scanner.
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parse } from 'yaml'

const entries = execFileSync('git', ['ls-files', '--stage', '-z'], { encoding: 'utf8' })
const issues = []
let count = 0
for (const entry of entries.split('\0').filter(Boolean)) {
  const [meta, path] = entry.split('\t')
  const mode = meta.split(' ')[0]
  count++
  if (!['100644', '100755'].includes(mode)) issues.push(path + ' has unexpected mode ' + mode)
  if (
    /(^|\/)(?:\.env(?:\..+)?|\.npmrc|\.local|\.ssh|node_modules|coverage|dist|tmp|output|pg|native\/build|credentials\.json|auth\.json|\.DS_Store|main$)(?:\/|$)/i.test(
      path,
    ) ||
    /\.(?:dump|db|backup|sqlite3?|key|pem|pfx|p12|app|dmg|pkg|mov|webm|log|zip|har)(?:\/|$)/i.test(path)
  )
    issues.push('Local or private artifact: ' + path)
  if (
    /\.(?:png|m4a|jpg)$/i.test(path) &&
    !/^(?:docs\/images\/[\w-]+\.png|public\/focus-audio\/[\w-]+\.m4a|public\/(?:scenes\/(?:samples\/)?)?[\w-]+\.jpg)$/.test(
      path,
    )
  )
    issues.push('Review asset provenance: ' + path)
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
} else console.log('Checked ' + count + ' tracked files, documentation links and GitHub YAML.')
