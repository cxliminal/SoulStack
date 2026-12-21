import { getModule } from './modules.mjs'

export const dockLimit = 8
export const defaultDock = ['today', 'tasks', 'projects', 'chat']
export const workspacePages = [
  ...defaultDock,
  'notes',
  'learning',
  'voice',
  'meetings',
  'automations',
  'people',
  'memory',
  'modules',
]
export const utilityPages = [
  'history',
  'trash',
  'tools',
  'models',
  'workspaces',
  'notifications',
  'birthdays',
  'categories',
  'person-fields',
  'relation-types',
  'review',
  'review-settings',
  'focus',
]
export const dockIcons = [
  'home',
  'sun',
  'calendar',
  'check',
  'folder',
  'book',
  'bookmark',
  'pen',
  'star',
  'heart',
  'flag',
  'pin',
  'clock',
  'coffee',
  'zap',
  'sparkles',
  'inbox',
  'chat',
  'bell',
  'compass',
]
export const defaultDockItems = () => defaultDock.map((key) => ({ key }))

// A recreated custom extension can reuse the old slug. Keep its shortcuts
// tied to the extension identity, and never use a stored string as a URL.
export function dockExtensions(modules = [], customExtensions = []) {
  return modules.flatMap(({ moduleId }) => {
    const module = getModule(moduleId, customExtensions)
    if (!module?.route) return []
    return [
      {
        key: module.uid ? 'extension:' + module.uid : module.route,
        route: module.route,
        label: module.shortName,
        icon: module.icon,
      },
    ]
  })
}

export function availableButtons(modules, customExtensions) {
  return new Set([
    ...workspacePages,
    ...utilityPages,
    ...dockExtensions(modules, customExtensions).map((e) => e.key),
  ])
}

export function moveButton(items, from, to) {
  if (from < 0 || to < 0 || from >= items.length || to >= items.length || from === to) return items
  const result = items.slice()
  result.splice(to, 0, ...result.splice(from, 1))
  return result
}
