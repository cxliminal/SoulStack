// In-memory only. A store can live for a conversation or a navigation visit.
// A snapshot's identity distinguishes a new draft with identical text from
// the version submitted before an asynchronous write.
const empty = Object.freeze({ text: '', saving: false })

export function createDraftStore() {
  const drafts = new Map()
  const listeners = new Map()
  const snapshot = (key) => drafts.get(key) || empty

  function notify(...keys) {
    for (const key of [undefined, ...keys]) {
      for (const listener of listeners.get(key) || []) listener()
    }
  }

  function put(key, text, saving, unconfirmed = snapshot(key).unconfirmed) {
    if (unconfirmed?.length) drafts.set(key, { text, saving, unconfirmed })
    else if (text || saving) drafts.set(key, { text, saving })
    else drafts.delete(key)
  }

  function set(key, value) {
    const before = snapshot(key)
    const text = typeof value === 'function' ? value(before.text) : value
    if (text === before.text) return
    put(key, text, before.saving)
    notify(key)
  }

  return {
    snapshot,
    read: (key) => snapshot(key).text,
    isSaving: (key) => snapshot(key).saving,
    hasDrafts: () => drafts.size > 0,
    // Keep a window with an unsaved external editor open without putting
    // its content into a chat or quick-entry draft.
    hold() {
      const key = Symbol()
      put(key, '', true)
      notify(key)
      return () => {
        if (drafts.delete(key)) notify(key)
      }
    },
    // The window's close guard observes the whole store. Input fields only
    // subscribe to their own date, project or conversation.
    subscribe(listener, key) {
      if (!listeners.has(key)) listeners.set(key, new Set())
      const group = listeners.get(key)
      group.add(listener)
      return () => {
        if (group.delete(listener) && !group.size) listeners.delete(key)
      }
    },
    set,
    clearSubmitted(key, submitted) {
      if (snapshot(key) === submitted) set(key, '')
    },
    // An interrupted response can still mean the server accepted the turn.
    // Preserve both texts, but never concatenate them or initiate a resend.
    recover(key, text) {
      const current = snapshot(key)
      if (!text || current.text === text || current.unconfirmed?.includes(text)) return
      if (!current.text && !current.saving) return set(key, text)
      put(key, current.text, current.saving, [text, ...(current.unconfirmed || [])])
      notify(key)
    },
    restore(key, text) {
      const current = snapshot(key)
      if (current.text || current.saving || !current.unconfirmed?.includes(text)) return false
      put(
        key,
        text,
        false,
        current.unconfirmed.filter((value) => value !== text),
      )
      notify(key)
      return true
    },
    dismiss(key, text) {
      const current = snapshot(key)
      if (!current.unconfirmed?.includes(text)) return
      put(
        key,
        current.text,
        current.saving,
        current.unconfirmed.filter((value) => value !== text),
      )
      notify(key)
    },
    forget(key) {
      if (drafts.delete(key)) notify(key)
    },
    async save(key, write) {
      const { text, saving } = snapshot(key)
      if (!text.trim() || saving) return
      put(key, text, true)
      const pending = snapshot(key)
      notify(key)
      try {
        const result = await write(text)
        if (snapshot(key) === pending) put(key, '', false)
        return result
      } finally {
        put(key, snapshot(key).text, false)
        notify(key)
      }
    },
    move(from, to) {
      const origin = snapshot(from)
      if (!origin.text || from === to) return
      // The pending write still owns its original key, even after navigation.
      put(to, origin.text, snapshot(to).saving)
      put(from, '', origin.saving)
      notify(from, to)
    },
  }
}
