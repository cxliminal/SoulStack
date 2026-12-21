const draftKey = (id) => 'soulstack.note.draft.v1.' + id
function conflict() {
  return Object.assign(
    new Error('其他窗口已保存不同的版本。你的草稿保留在本窗口，可以另存一份或加载最新版本。'),
    { status: 409 },
  )
}
export function readDraft(storage, id) {
  try {
    const raw = storage.getItem(draftKey(id))
    const item = raw && JSON.parse(raw)
    if (
      item &&
      typeof item.markdown === 'string' &&
      Number.isInteger(item.version) &&
      typeof item.token === 'string'
    )
      return item
  } catch {}
  return null
}

// One queue per open document. A draft belongs to a tab, and an ACK may
// clear it only if the tab hasn't started a newer edit in the meantime.
export class NoteSession {
  constructor(note, { write, storage, delay = 650 }) {
    this.write = write
    this.delay = delay
    this.storage = storage
    this.listeners = new Set()
    const draft = readDraft(storage, note.id)
    this.token = draft?.token
    const dirty = !!draft && draft.markdown !== note.markdown
    this.base = dirty ? { version: draft.version, epoch: draft.epoch } : note
    this.state = {
      note,
      text: dirty ? draft.markdown : note.markdown,
      dirty,
      saving: false,
      restored: dirty,
      error:
        dirty && (draft.version !== note.version || draft.epoch !== note.epoch || note.deletedAt)
          ? conflict()
          : null,
    }
    if (draft && !dirty) this.clear()
  }
  snapshot = () => this.state
  subscribe = (listener) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  set(fields) {
    this.state = { ...this.state, ...fields }
    this.listeners.forEach((notify) => notify())
  }
  stop() {
    clearTimeout(this.timer)
  }
  clear() {
    const id = this.state.note.id
    if (this.token && readDraft(this.storage, id)?.token === this.token) {
      try {
        this.storage.removeItem(draftKey(id))
      } catch {}
    }
    this.token = null
  }
  persist(continuing = false) {
    const { note, text, dirty } = this.state
    if (!dirty) return this.clear()
    if (continuing && this.token && readDraft(this.storage, note.id)?.token !== this.token) return
    this.token = crypto.randomUUID()
    try {
      this.storage.setItem(
        draftKey(note.id),
        JSON.stringify({
          token: this.token,
          markdown: text,
          version: this.base.version,
          epoch: this.base.epoch,
          path: note.path,
        }),
      )
    } catch {}
  }
  edit(text) {
    if (text === this.state.text) return
    this.stop()
    const { note, error, saving } = this.state
    const dirty = saving || (text !== note.markdown && (!note.pending || !!text.trim()))
    const blocked = error?.status === 409
    this.set({ text, dirty, restored: false, error: blocked && dirty ? error : null })
    this.persist()
    if (dirty && !blocked) this.timer = setTimeout(() => this.flush(true).catch(() => {}), this.delay)
  }
  sync(note) {
    const current = this.state
    if (
      note.id !== current.note.id ||
      (note.epoch === current.note.epoch && note.version <= current.note.version) ||
      current.saving
    )
      return
    if (current.dirty && note.markdown !== current.text) {
      this.stop()
      this.set({ error: conflict() })
      return
    }
    this.replace(note)
  }
  replace(note) {
    this.stop()
    this.clear()
    this.base = note
    this.set({ note, text: note.markdown, saving: false, dirty: false, error: null, restored: false })
  }
  async flush(auto = false) {
    this.stop()
    if (this.inflight) {
      await this.inflight
      if (this.state.dirty) return this.flush(auto)
      return this.state.note
    }
    if (!this.state.dirty) return this.state.note
    if (this.state.error?.status === 409) throw this.state.error
    this.inflight = this.drain(auto)
    try {
      return await this.inflight
    } finally {
      this.inflight = null
    }
  }
  async drain(auto) {
    this.set({ saving: true, error: null, restored: false })
    try {
      while (this.state.dirty) {
        const { note, text } = this.state
        const saved = await this.write({
          op: 'update',
          id: note.id,
          version: note.version,
          epoch: note.epoch,
          markdown: text,
          auto,
        })
        this.stop()
        this.base = saved
        this.set({ note: saved, dirty: this.state.text !== saved.markdown })
        this.persist(true)
      }
      return this.state.note
    } catch (error) {
      this.stop()
      this.set({ error })
      throw error
    } finally {
      this.set({ saving: false })
    }
  }
}
