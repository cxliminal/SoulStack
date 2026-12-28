import { timingSafeEqual } from 'node:crypto'

export const MOBILE_HEADER = 'X-SoulStack-Mobile'

export function mobileTokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) return false
  const left = Buffer.from(provided)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function mobileRequestAllowed(req, expectedToken) {
  if (!expectedToken) return false
  const origin = req.get('Origin')
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('Host')) return false
    } catch {
      return false
    }
  }
  return mobileTokenMatches(req.get(MOBILE_HEADER), expectedToken)
}

export function mobilePathAllowed(path) {
  return ![
    /^\/mcp(?:\/|$)/,
    /^\/api\/(?:agent|db|mcp|backups|export|modules|extensions|media-downloads|video-encoder)(?:\/|$)/,
    /^\/api\/(?:attachments|voice|meetings)(?:\/|$)/,
    /^\/api\/notifications(?:\/|$)/,
    /^\/api\/(?:chat|decide|decide-batch|memories|observations|tags)(?:\/|$)/,
    /^\/api\/notes\/(?:import|assets)(?:\/|$)/,
    /^\/api\/(?:calendar\.ics|quick\/summary|menubar\/status|speech)(?:\/|$)/,
    /^\/api\/github-stars\/.*export/,
  ].some((pattern) => pattern.test(path))
}

export function mobileStateView(result) {
  return {
    ...result,
    records: (result.records || []).filter((record) => !record.hidden && !record.deletedAt),
    proposals: [],
    receipts: [],
    conversations: [],
    threads: [],
    threadSidebar: { archived: [] },
    workspaceDirs: [],
    customExtensions: [],
    // Allow opening the player installed on the Mac. The paired device
    // needs only this identifier and cannot install or remove extensions.
    modules: (result.modules || [])
      .filter((item) => item.moduleId === 'music-player')
      .map(({ moduleId }) => ({ moduleId })),
    observations: { pending: [] },
    memoryConflicts: [],
    personFields: [],
    relationTypes: [],
    projectCategories: [],
    meetings: [],
    automations: { rules: [], unreadCount: 0 },
    mcp: null,
    notifications: { settings: result.notifications?.settings, channels: [], routes: [], deliveries: [] },
  }
}
