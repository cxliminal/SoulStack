// Keep only uncertain writes in this tab. An intentional identical save after
// success gets a fresh id. A replaced file is always a different request.
export function recordWriter(lookup) {
  const pending = new Map()
  const uncertain = new Map()
  const fileKeys = new WeakMap()
  function fileKey({ path, file }) {
    if (!fileKeys.has(file)) fileKeys.set(file, crypto.randomUUID())
    return [path, fileKeys.get(file)]
  }
  return function write(payload, files, send) {
    const key = JSON.stringify([payload, files.map(fileKey)])
    if (pending.has(key)) return pending.get(key)
    const now = Date.now()
    for (const [k, v] of uncertain) if (v.until < now) uncertain.delete(k)
    const requestId = uncertain.get(key)?.requestId || crypto.randomUUID()
    uncertain.delete(key)
    const attempt = async () => {
      try {
        const result = await send({ ...payload, requestId })
        // A proxy can return an empty document or a partial response with HTTP 200.
        if (!result?.receipt?.id) throw new Error('保存回执不完整。')
        return result
      } catch (error) {
        if (error.status && error.status < 500) throw error
        // A lost response is not permission to perform a second write.
        let result
        try {
          result = await lookup(requestId)
        } catch (lookupError) {
          if (lookupError.status === 409) throw lookupError
        }
        if (result?.receipt?.id) return result
        if (uncertain.size >= 32) uncertain.delete(uncertain.keys().next().value)
        uncertain.set(key, { requestId, until: Date.now() + 10 * 60_000 })
        throw new Error('尚未收到保存回执。请检查记录，或在此页重试原提交。', { cause: error })
      }
    }
    const promise = attempt().finally(() => pending.delete(key))
    pending.set(key, promise)
    return promise
  }
}
