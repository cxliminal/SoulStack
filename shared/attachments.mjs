export const limits = {
  count: 500,
  single: 64 * 1024 * 1024,
  total: 128 * 1024 * 1024,
  path: 1024,
  text: 96_000,
  images: 8,
}

// Both the approval card and the server must agree on which proposals can own files.
export function canLinkAttachments({ kind, op }) {
  if (['project', 'learningPlan', 'learningEntry', 'learningCard'].includes(kind))
    return ['create', 'update', 'attach'].includes(op)
  return kind === 'task' && ['create', 'update', 'attach', 'complete', 'cancel'].includes(op)
}
export function validPath(path) {
  return (
    typeof path === 'string' &&
    path.length <= limits.path &&
    path.trim().length > 0 &&
    !/^[A-Za-z]:|[\\\u0000-\u001f\u007f]/.test(path) &&
    path.isWellFormed() &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  )
}

// Common secret files may be attached for safekeeping, but are never sent to the online model.
export function localOnly(path) {
  path = path.normalize('NFKC').trim()
  return (
    /(?:^|\/)(?:\.git|\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.azure|\.config\/(?:gcloud|gh)|\.codex|\.gemini|\.secrets)(?:\/|$)/i.test(
      path,
    ) ||
    /(?:^|\/)(?:\.env(?:\..*|rc)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|id_(?:rsa|dsa|ed25519|ecdsa)|credentials(?:\.json)?|auth\.json|application_default_credentials\.json|kubeconfig|client_secret[^/]*\.json|service[-_]account\.json|\.dbstudio-master\.key)$/i.test(
      path,
    ) ||
    /\.(?:pem|p12|pfx|key|kdbx)$/i.test(path)
  )
}

export function sizeOf(files) {
  return files.reduce((sum, item) => sum + Number(item.size ?? item.file?.size ?? 0), 0)
}

export function fileSize(size) {
  if (size < 1024) return size + ' B'
  if (size < 1024 * 1024) return Number((size / 1024).toFixed(1)) + ' KB'
  return Number((size / 1024 / 1024).toFixed(1)) + ' MB'
}

export function clipboardFilename(file) {
  const raw = typeof file?.name === 'string' ? file.name.trim() : ''
  if (raw && raw.toLowerCase() !== 'blob') return raw
  const type = String(file?.type || '').toLowerCase()
  const extMap = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/bmp': 'bmp',
    'image/svg+xml': 'svg',
    'application/pdf': 'pdf',
    'text/plain': 'txt',
  }
  const ext = extMap[type] || (type.startsWith('image/') ? 'png' : 'bin')
  return (type.startsWith('image/') ? 'image.' : 'clipboard.') + ext
}

export function uniqueAttachmentPath(path, known) {
  if (!known.has(path)) return path
  const slash = path.lastIndexOf('/')
  const dir = slash >= 0 ? path.slice(0, slash + 1) : ''
  const name = slash >= 0 ? path.slice(slash + 1) : path
  const dot = name.lastIndexOf('.')
  const hasExt = dot > 0
  const stem = hasExt ? name.slice(0, dot) : name
  const ext = hasExt ? name.slice(dot) : ''
  for (let n = 2; ; n++) {
    const suffix = `-${n}${ext}`
    const maxStem = Math.max(1, limits.path - dir.length - suffix.length)
    const candidate = `${dir}${stem.slice(0, maxStem)}${suffix}`
    if (!known.has(candidate)) return candidate
  }
}

export function mergeAttachmentBatch(current, incoming, { autoRename = false, extraKnown = [] } = {}) {
  const byPath = new Map(current.map((f) => [f.path, f]))
  const known = new Set([...extraKnown, ...byPath.keys()])
  const next = current.slice()
  let size = sizeOf(current)
  if (!incoming.length) throw new Error('没有找到文件。空文件夹无法单独上传。')
  for (const item of incoming) {
    const { file } = item
    let path = item.path
    if (!validPath(path)) throw new Error('请检查文件名或目录长度。')
    if (known.has(path)) {
      const existing = byPath.get(path)
      const sameFile =
        !autoRename &&
        existing?.file &&
        file &&
        existing.file.size === file.size &&
        existing.file.lastModified === file.lastModified &&
        existing.file.type === file.type
      if (sameFile) throw new Error('「' + path + '」已存在。本批未添加，请移除重复项后再试。')
      path = uniqueAttachmentPath(path, known)
      if (!validPath(path)) throw new Error('请检查文件名或目录长度。')
    }
    if (next.length >= limits.count) throw new Error('每次最多添加 500 个文件，请分批添加。')
    if (file.size > limits.single) throw new Error('「' + path + '」超过单文件 64 MB 限制。')
    size += file.size
    if (size > limits.total) throw new Error('单次附件总大小不能超过 128 MB，请分批添加。')
    const entry = { file, path, size: file.size }
    next.push(entry)
    byPath.set(path, entry)
    known.add(path)
  }
  return next
}
