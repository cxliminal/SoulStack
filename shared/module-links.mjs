// Only the fields required by the shell live here. Catalog descriptions,
// feature previews and custom schemas load with the modules that use them.
export const builtinLinks = {
  database: { id: 'db-studio', shortName: '数据库', route: 'db', icon: 'Database' },
  mcp: { id: 'mcp', shortName: 'MCP', route: 'mcp', icon: 'Plug' },
  stars: { id: 'github-stars', shortName: 'GitHub Stars', route: 'github-stars', icon: 'Star' },
  downloads: { id: 'media-downloads', shortName: '媒体下载', route: 'media-downloads', icon: 'Download' },
  music: { id: 'music-player', shortName: '音乐舞台', route: 'music', icon: 'Music2' },
  encoder: { id: 'video-encoder', shortName: '视频编码', route: 'video-encoder', icon: 'Clapperboard' },
}

export const EXTENSION_ICON_NAMES = [
  'Blocks',
  'Database',
  'Plug',
  'Terminal',
  'TrendingUp',
  'Landmark',
  'BookOpen',
  'Briefcase',
  'Table2',
  'Kanban',
  'Sparkles',
  'ShoppingBag',
  'Wallet',
  'FlaskConical',
  'Scale',
  'FileSpreadsheet',
  'Package',
  'ClipboardList',
  'Target',
  'BarChart3',
  'Star',
  'Download',
  'Clapperboard',
  'Music2',
]

const byId = new Map(Object.values(builtinLinks).map((link) => [link.id, link]))
const byRoute = new Map(Object.values(builtinLinks).map((link) => [link.route, link.id]))

export function customLink(ext) {
  return {
    id: ext.id,
    uid: ext.uid || null,
    shortName: ext.shortName || ext.name.slice(0, 12),
    route: 'ext/' + ext.id,
    icon: EXTENSION_ICON_NAMES.includes(ext.icon) ? ext.icon : 'Blocks',
  }
}

export function moduleIdForRoute(page, arg, extensions = []) {
  if (page !== 'ext') return byRoute.get(page) ?? null
  return arg && !byId.has(arg) && extensions?.some((ext) => ext.id === arg) ? arg : null
}

export function installedLinks(modules, extensions) {
  const custom = new Map((extensions || []).map((ext) => [ext.id, ext]))
  const links = []
  for (const { moduleId } of modules) {
    const builtin = byId.get(moduleId)
    if (builtin) links.push(builtin)
    else if (custom.has(moduleId)) links.push(customLink(custom.get(moduleId)))
  }
  return links
}
