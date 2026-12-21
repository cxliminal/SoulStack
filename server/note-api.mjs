import { updateWorkspace } from './note-workspace.mjs'
import { noteReferences, searchLibrary, unlinkedMentions } from './note-retrieval.mjs'
import { tx } from './db.mjs'
import { multipart } from './attachments.mjs'
import { libraryConfig, libraryIndex, getNote, manageNotes, noteHistory, noteToTask } from './notes.mjs'
import {
  importNotes,
  prepareImport,
  previewImport,
  attachToLibrary,
  exportNotes,
  sendMarkdown,
  sendAsset,
} from './note-files.mjs'

const noteETag = (revision) => 'W/"notes-' + revision + '"'

export function mountNotes(app, pool, clock) {
  const read = (fn) => tx(pool, fn, false)
  app.get('/api/notes', async (req, res) => {
    const { etag, index } = await read(async (db) => {
      const config = await libraryConfig(db)
      const etag = noteETag(config.revision)
      return { etag, index: req.get('If-None-Match') === etag ? null : await libraryIndex(db, config) }
    })
    res.set('ETag', etag)
    if (!index) return res.status(304).end()
    res.json(index)
  })
  app.post('/api/notes', async (req, res) =>
    res.json(
      await tx(pool, async (db) => {
        // Only patch in place if no other note, folder or asset can have changed.
        const single = req.body?.op === 'update' && req.body.path === undefined
        const base = single ? (await libraryConfig(db)).revision : null
        const result = await manageNotes(db, req.body, clock?.())
        if (!single) return result
        const { revision } = await libraryConfig(db)
        return { ...result, delta: { base, revision, etag: noteETag(revision) } }
      }),
    ),
  )
  app.post('/api/notes/organize', async (req, res) =>
    res.json(await tx(pool, (db) => updateWorkspace(db, req.body))),
  )
  app.post('/api/notes/search', async (req, res) => res.json(await read((db) => searchLibrary(db, req.body))))
  app.post('/api/notes/task', async (req, res) => res.json(await tx(pool, (db) => noteToTask(db, req.body))))
  app.post('/api/notes/import', async (req, res) => {
    const { files } = await multipart(req)
    const batch = await prepareImport(files)
    if (req.query.preview === '1') return res.json(await read((db) => previewImport(db, batch)))
    res.json(await tx(pool, (db) => importNotes(db, batch)))
  })
  app.post('/api/notes/assets', async (req, res) => {
    const { files } = await multipart(req)
    res.json(await tx(pool, (db) => attachToLibrary(db, files)))
  })
  app.get('/api/notes/references', async (req, res) =>
    res.json({ items: await read((db) => noteReferences(db, req.query.q)) }),
  )
  app.get('/api/notes/export', async (req, res) => read((db) => exportNotes(db, res)))
  app.get('/api/notes/assets/:id', async (req, res) =>
    read((db) => sendAsset(db, req.params.id, res, 'download' in req.query)),
  )
  app.get('/api/notes/:id/export', async (req, res) =>
    sendMarkdown(res, await read((db) => getNote(db, req.params.id))),
  )
  app.get('/api/notes/:id/mentions', async (req, res) =>
    res.json(
      await read(async (db) => unlinkedMentions(db, await getNote(db, req.params.id), req.query.offset)),
    ),
  )
  app.get('/api/notes/:id/history', async (req, res) =>
    res.json(await read((db) => noteHistory(db, req.params.id, req.query.version))),
  )
  app.get('/api/notes/:id', async (req, res) => res.json(await read((db) => getNote(db, req.params.id))))
}
