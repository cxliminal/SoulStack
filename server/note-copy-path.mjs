import { localOnly, validPath } from '../shared/attachments.mjs'
import { containsCredential } from './attachment-privacy.mjs'
import { skipWorkspaceEntry } from './cli-common.mjs'

export function validNoteCopyPath(path) {
  return (
    validPath(path) &&
    /\.(?:md|markdown|txt)$/i.test(path) &&
    !path.startsWith('~/') &&
    !path.split('/').some((name) => skipWorkspaceEntry(name.toLowerCase()) || containsCredential(name)) &&
    !localOnly(path) &&
    !containsCredential(path)
  )
}
