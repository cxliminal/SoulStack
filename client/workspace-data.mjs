import { defaultDockItems } from '../shared/dock.mjs'

// The first request and a disconnected device without a snapshot need a
// complete, renderable shell. Each instance owns its collections.
export function createEmptyWorkspace(today) {
  return {
    records: [],
    threads: [],
    conversations: [],
    proposals: [],
    receipts: [],
    modules: [],
    customExtensions: [],
    homeLayout: { widgets: [], columns: 8, rowHeight: 64, gap: 14, revision: null },
    meetings: [],
    memoryConflicts: [],
    personFields: [],
    relationTypes: [],
    projectCategories: [],
    today,
    defaults: {},
    navigation: { items: defaultDockItems(), revision: null, compact: null },
    observations: { pending: [] },
    notifications: { channels: [] },
    automations: { unreadCount: 0, rules: [] },
    focus: {},
    learningReview: { config: null },
    approvalSettings: {},
  }
}
