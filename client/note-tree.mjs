import { folderOf, titleOf } from '../shared/note-catalog.mjs'

const collator = new Intl.Collator('zh-CN', { numeric: true })
// Siblings share the same prefix. Break numeric ties (e.g. 1 and 01)
// consistently even when saving a note changes the catalog order.
function byName(a, b) {
  return collator.compare(a.path, b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

export function ancestorFolders(path) {
  const parents = []
  for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
    parents.push(path.slice(0, i))
  }
  return parents
}

export function buildNoteTree(folders, pages, assets = []) {
  const byPath = new Map()
  function folder(path) {
    if (!byPath.has(path)) {
      const node = { path, name: titleOf(path), folders: [], pages: [], assets: [], count: 0, assetCount: 0 }
      byPath.set(path, node)
      if (path) folder(folderOf(path)).folders.push(node)
    }
    return byPath.get(path)
  }

  const root = folder('')
  for (const path of folders) folder(path)
  for (const page of pages) {
    if (!page.deletedAt) folder(folderOf(page.path)).pages.push(page)
  }
  for (const asset of assets) folder(folderOf(asset.path)).assets.push(asset)

  function finish(node) {
    node.folders.sort(byName)
    node.pages.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || byName(a, b))
    node.assets.sort(byName)
    node.count = node.pages.length
    node.assetCount = node.assets.length
    for (const child of node.folders) {
      finish(child)
      node.count += child.count
      node.assetCount += child.assetCount
    }
  }
  finish(root)
  return { root, byPath }
}
