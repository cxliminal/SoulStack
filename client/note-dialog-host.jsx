import React from 'react'
import { NoteCollections } from './note-collections'
import { NotesDialog } from './notes-dialogs'
import { WorkbenchDialog, extraDialog } from './note-actions'

export default function NoteDialogHost({ dialog, ...props }) {
  if (['properties', 'collections', 'review'].includes(dialog.kind))
    return <NoteCollections kind={dialog.kind} {...props} />
  const Dialog = extraDialog(dialog.kind) ? WorkbenchDialog : NotesDialog
  return <Dialog dialog={dialog} {...props} />
}
