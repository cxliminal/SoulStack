// In-memory only. Pending SQL belongs to this workspace window, even when
// the user visits another page. No SQL is written to browser storage.
const windows = new WeakMap()

export function consoleTabsFor(drafts, write) {
  if (!windows.has(drafts)) windows.set(drafts, createConsoleTabs(drafts, write))
  return windows.get(drafts)
}

function createConsoleTabs(drafts, write) {
  const entries = new Map()
  const listeners = new Set()
  let snapshot = []
  let editorKey = 0

  function add(tab) {
    entries.set(tab.id, { tab, editorKey: ++editorKey, edits: 0, pending: null, issue: null, release: null })
  }

  function verifySaved(tab, content, expectedId) {
    if (
      !tab?.id ||
      (expectedId !== undefined && tab.id !== expectedId) ||
      typeof tab.content !== 'string' ||
      (content !== undefined && tab.content !== content)
    ) {
      throw new Error('控制台未完整保存。')
    }
  }

  function removeCleanTabs() {
    for (const [id, entry] of entries) if (!entry.release && !entry.busy) entries.delete(id)
  }

  // The editor owns text and undo history. Publish the tab strip and toolbar
  // state only when something outside the document has changed.
  function publish() {
    snapshot = [...entries.values()].map(({ tab, editorKey, issue, release, busy }) => ({
      editorKey,
      id: tab.id,
      title: tab.title,
      connectionId: tab.connectionId,
      activeDatabase: tab.activeDatabase,
      activeSchema: tab.activeSchema,
      hasContent: !!tab.content?.trim(),
      unsaved: !!release,
      issue,
      busy,
    }))
    for (const fn of listeners) fn()
  }

  function protect(entry) {
    entry.release ??= drafts.hold()
  }

  function fail(entry, error) {
    const conflict = error.status === 409 || error.status === 404
    entry.issue = {
      conflict,
      message: conflict
        ? '其他窗口已更改标签。本地草稿仍在。'
        : error.status === 400
          ? error.message
          : '保存失败，修改暂留在本窗口。',
    }
    protect(entry)
  }

  async function send(entry) {
    while (entry.pending && !entry.issue) {
      const patch = entry.pending
      entry.pending = null
      try {
        const { id, revision } = entry.tab
        const { tab } = await write({ op: 'update', id, expectedRevision: revision, ...patch })
        verifySaved(tab, patch.content, id)
        // A response can acknowledge an earlier edit. Keep the newer input.
        entry.tab = { ...tab, ...entry.pending }
      } catch (error) {
        entry.pending = { ...patch, ...entry.pending }
        fail(entry, error)
      }
    }
    if (!entry.issue) {
      entry.release?.()
      entry.release = null
    }
    entry.sending = null
    publish()
    return !entry.issue
  }

  function flush(entry) {
    clearTimeout(entry.timer)
    if (entry.sending) return entry.sending
    if (entry.issue || entry.busy || !entry.pending) return Promise.resolve(!entry.issue && !entry.busy)
    const sending = send(entry)
    // A transport can fail synchronously before returning its first promise.
    if (!entry.issue) entry.sending = sending
    return sending
  }

  const flushAll = () => Promise.all([...entries.values()].map(flush))

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: () => snapshot,
    content: (id) => entries.get(id)?.tab.content ?? '',
    flush: flushAll,
    async leave() {
      await flushAll()
      // A quick return may already have mounted a new editor.
      if (!listeners.size) {
        removeCleanTabs()
        publish()
      }
    },
    load(tabs) {
      // A failed save survives navigating away and back. Do not replace that
      // editor with the server's older content or forget its conflict.
      removeCleanTabs()
      for (const tab of tabs) if (!entries.has(tab.id)) add(tab)
      publish()
    },
    append(tab) {
      add(tab)
      publish()
    },
    update(id, patch, debounce = false) {
      const entry = entries.get(id)
      if (!entry) return
      const textOnly = debounce && Object.keys(patch).length === 1 && 'content' in patch
      const refresh = !textOnly || !entry.release || !!entry.tab.content?.trim() !== !!patch.content.trim()
      protect(entry)
      entry.edits++
      entry.tab = { ...entry.tab, ...patch }
      entry.pending = { ...entry.pending, ...patch }
      if (refresh) publish()
      if (entry.issue || entry.busy) return
      if (!debounce) return flush(entry)
      if (entry.sending) return
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => flush(entry), 600)
    },
    retry(id) {
      const entry = entries.get(id)
      if (!entry?.pending || entry.issue?.conflict || entry.busy) return
      entry.issue = null
      publish()
      return flush(entry)
    },
    async restore(id, read) {
      const entry = entries.get(id)
      if (!entry?.issue || entry.busy) return false
      const source = entry.tab
      entry.busy = true
      publish()
      try {
        const latest = await read()
        if (entry.tab !== source) return false
        if (latest?.id !== id || typeof latest.content !== 'string' || !latest.revision)
          throw new Error('未找到已保存版本，草稿仍在。请另存副本。')
        add(latest)
        entry.release()
        return true
      } finally {
        entry.busy = false
        publish()
      }
    },
    async copy(id) {
      const entry = entries.get(id)
      if (!entry?.issue || entry.busy) return
      entry.busy = true
      publish()
      const { title, content, connectionId, activeDatabase, activeSchema } = entry.tab
      const source = entry.tab
      try {
        const { tab } = await write({
          op: 'create',
          title: title.slice(0, 115) + ' · 副本',
          content,
          connectionId,
          activeDatabase,
          activeSchema,
        })
        verifySaved(tab, content)
        if (entries.has(tab.id)) throw new Error('未能创建独立副本。')
        add(tab)
        // If typing continued during the copy, keep the newer draft open.
        if (entry.tab !== source) return
        entries.delete(id)
        entry.release()
        return tab.id
      } finally {
        entry.busy = false
        publish()
      }
    },
    async close(id) {
      const entry = entries.get(id)
      if (!entry || entry.busy) return false
      const edits = entry.edits
      if (!(await flush(entry)) || entry.release || entry.busy || entry.edits !== edits) return false
      const source = entry.tab
      entry.busy = true
      publish()
      try {
        await write({ op: 'delete', id, expectedRevision: source.revision })
        if (entry.tab !== source) {
          fail(entry, { status: 409 })
          return false
        }
        entries.delete(id)
        return true
      } catch (error) {
        if (![404, 409].includes(error.status)) throw error
        fail(entry, error)
        return false
      } finally {
        entry.busy = false
        publish()
        if (entry.pending && !entry.issue) flush(entry)
      }
    },
  }
}
