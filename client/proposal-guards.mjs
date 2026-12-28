import { fieldKey, defaultFieldType } from '../shared/person-fields.mjs'

// Checked before displaying stale previews or offering a retry. The server
// independently rechecks the same versions at approval time.
export function categoryChanged(p, lookup) {
  if (!p.guards.categoryPath) return false
  const category = lookup(p.changes.categoryId)
  return category?.archived || category?.path !== p.guards.categoryPath
}
export function targetChanged(p, lookup, data, proposalIndex) {
  // Note versions and access permissions are checked by the server at approval time.
  if (p.kind === 'note') return false
  if (categoryChanged(p, lookup)) return true
  if (p.kind === 'extension') {
    if (p.op === 'create') return false
    const current = data.customExtensions?.find((ext) => ext.id === p.changes.moduleId)
    const module = data.modules?.find((m) => m.moduleId === p.changes.moduleId)
    if (
      !p.before?.builtin &&
      (!current || current.uid !== p.before?.uid || current.version !== p.before?.version)
    )
      return true
    if (['delete', 'uninstall'].includes(p.op))
      return !p.before?.revision || (current || module)?.revision !== p.before.revision
    return false
  }
  const record = lookup(p.targetId)
  if (
    p.kind === 'relation' &&
    p.changes.typeId &&
    lookup(p.changes.typeId)?.version !== p.changes.typeVersion
  )
    return true
  if (
    p.changes.customFields?.some((edit, i) => {
      const expected = p.guards.contactFields?.[i]
      const selected = data.personFields?.find((f) => fieldKey(f.name) === fieldKey(edit.name))
      if (
        expected &&
        (expected.type !== (selected?.type || defaultFieldType(edit.name)) ||
          (expected.configVersion && expected.configVersion !== data.birthdaySettings?.version))
      )
        return true
      if (!edit.fieldId) return false
      const field = lookup(edit.fieldId)
      return (
        field?.name !== edit.name ||
        (field.archived && !p.before?.customFields?.some((item) => item.fieldId === field.id))
      )
    })
  )
    return true
  if (
    p.guards.people?.some((endpoint) => {
      const parent = endpoint.proposalId && proposalIndex.byId.get(endpoint.proposalId)
      const id = parent?.receipt?.targetId || endpoint.id
      const person = id && lookup(id)
      return id && (person?.deletedAt || person?.version !== (endpoint.version || 1))
    })
  )
    return true
  if (p.guards.learningPlan && lookup(p.guards.learningPlan.id)?.version !== p.guards.learningPlan.version)
    return true
  if (p.guards.learningStage && lookup(p.guards.learningStage.id)?.version !== p.guards.learningStage.version)
    return true
  return (
    p.before &&
    (record?.version !== p.before.version ||
      (p.changes.seriesVersion != null && record?.seriesVersion !== p.changes.seriesVersion))
  )
}
