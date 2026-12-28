import { promisify } from 'node:util'
import { constants, gzip } from 'node:zlib'
import { approvalSettings } from './approval-settings.mjs'
import { navigationState } from './navigation-settings.mjs'
import { homeLayoutState } from './home-layout.mjs'
import { tx, local, zone, one } from './db.mjs'
import { records } from './store.mjs'
import { fieldDirectory } from './person-fields.mjs'
import { birthdayState } from './birthdays.mjs'
import { relationTypes } from './relation-types.mjs'
import { projectCategories } from './project-categories.mjs'
import { projectOrder } from './project-order.mjs'
import { defaults } from './models.mjs'
import { notificationSettings, notificationHubState } from './notification-channels.mjs'
import { conversationList, withRecordAttachments } from './attachments.mjs'
import { observationState } from './observations.mjs'
import { detectAllMemoryConflicts, listConflictDismissals } from './memory-conflicts.mjs'
import { threadList, archivedThreadList } from './threads.mjs'
import { threadSidebar } from './thread-sidebar.mjs'
import { ensureDefaultWorkspaceDirs, workspaceDirList } from './workspaces.mjs'
import { reviewState } from './learning-review.mjs'
import { focusState } from './focus.mjs'
import { automationsState } from './automations.mjs'
import { meetingsList } from './meetings.mjs'
import { holidayConfig } from './holidays.mjs'
import { timeBlocks, planningPreferences } from './planning.mjs'
import { listInstalledModules, listCustomExtensions } from './modules.mjs'
import { MOBILE_HEADER, mobileStateView } from './mobile-access.mjs'

const compress = promisify(gzip)

// A conditional poll needs just one statement. Only fetch the full graph
// when the caller's version has changed. The read transaction takes its own
// version so a concurrent write can't give the response a stale validator.
async function version(db, { now, paired, localClock }) {
  const { token, seeded, running, ends } = await one(
    db,
    `SELECT v.token, s.seeded, f.id IS NOT NULL AS running, f."phaseEndsAt" AS ends
     FROM workspace_revision v LEFT JOIN workspace_settings s ON s.singleton
     LEFT JOIN focus_sessions f ON f.status='running' WHERE v.singleton`,
  )
  // Web clients advance the focus clock locally. A phase ending can change
  // its virtual status before the worker commits the corresponding write.
  const expired = Boolean(ends && Date.parse(ends) <= +now)
  const stamp = Math.floor(+now / (running && !localClock && !expired ? 1000 : 60_000))
  const tag = `W/"ss-${paired ? 'paired' : 'desktop'}-${token}-${localClock ? 'local' : 'live'}-${stamp}-${Number(expired)}"`
  return { token, tag, seeded }
}

async function snapshot(db, { now, paired, localClock }, token, transcripts) {
  const rows = await records(db, { includeHidden: !paired })
  const allRecords = await withRecordAttachments(db, paired ? rows.filter((row) => !row.deletedAt) : rows)
  const modules = await listInstalledModules(db)
  const customExtensions = paired ? [] : await listCustomExtensions(db)
  const workspace = {
    today: now.toISODate(),
    revision: token,
    zone,
    modules,
    customExtensions,
    approvalSettings: await approvalSettings(db),
    navigation: await navigationState(db, modules, customExtensions),
    homeLayout: await homeLayoutState(db),
    holidays: await holidayConfig(db),
    timeBlocks: await timeBlocks(db),
    planning: await planningPreferences(db),
    defaults: await defaults(db),
    records: allRecords,
    // projectOrder filters both lists against the visible, live project IDs.
    projectOrder: await projectOrder(db, allRecords),
    ...(await birthdayState(db, allRecords, now)),
    focus: await focusState(db, now, { localClock }),
    learningReview: await reviewState(db, now),
    notifications: paired ? { settings: await notificationSettings(db) } : await notificationHubState(db),
  }
  // Pairing excludes local agent, file, meeting and approval data. Do
  // not build their histories just to discard them in the mobile view.
  if (paired) return mobileStateView(workspace)
  const mcp = modules.find((m) => m.moduleId === 'mcp')
  return {
    ...workspace,
    observations: await observationState(db, now),
    memoryConflicts: detectAllMemoryConflicts(allRecords, await listConflictDismissals(db), now.toISODate()),
    personFields: await fieldDirectory(db),
    relationTypes: await relationTypes(db),
    projectCategories: await projectCategories(db),
    automations: await automationsState(db),
    meetings: await meetingsList(db, transcripts.sessionId),
    mcp: mcp ? { revision: mcp.revision } : null,
    workspaceDirs: await workspaceDirList(db),
    threads: await threadList(db),
    threadSidebar: { ...(await threadSidebar(db)), archived: await archivedThreadList(db) },
    conversations: await conversationList(db),
    proposals: (
      await db.query(`SELECT p.id,p."conversationId",p.kind,p.op,p."targetId",p.before,
        CASE WHEN p.status='pending' AND p.kind='note' AND p.guards->'noteSource'->>'directory'='true'
          THEN jsonb_build_object('path',p.changes->'path','markdown',left(p.changes->>'markdown',280),
            'truncated',length(p.changes->>'markdown')>280)
          ELSE p.changes END AS changes,
        p.evidence,p."dependsOn",p.guards,p.status,p.error,p.receipt,p.ordinal,p."createdAt",
        COALESCE(a.automatic,false) AS automatic
      FROM proposals p LEFT JOIN approvals a ON a."proposalId"=p.id ORDER BY p."createdAt",p.ordinal`)
    ).rows,
    receipts: (
      await db.query(`SELECT r.id,r.actor,r.kind,r.op,r."targetId",r.title,r."proposalId",r."revertedBy",r."revertedReceiptId",r."createdAt",a.id AS "approvalId",a.automatic
        FROM receipts r LEFT JOIN approvals a ON a."proposalId"=r."proposalId" ORDER BY r."createdAt" DESC`)
    ).rows,
  }
}

// The desktop talks to loopback. Spend compression time only on substantial
// responses crossing the network, after mobile-only filtering and commit.
async function sendSnapshot(req, res, state, paired) {
  if (!paired || !req.get('Accept-Encoding') || req.acceptsEncodings('gzip', 'identity') !== 'gzip')
    return res.json(state)
  const bytes = Buffer.from(JSON.stringify(state))
  res.type('application/json; charset=utf-8')
  if (bytes.length < 8192) return res.send(bytes)
  const compressed = await compress(bytes, { level: constants.Z_BEST_SPEED })
  if (compressed.length >= bytes.length) return res.send(bytes)
  res.set('Content-Encoding', 'gzip').send(compressed)
}

export function workspaceState(pool, { clock, transcripts }) {
  return async (req, res) => {
    const paired = Boolean(req.soulstackMobile)
    const context = {
      now: clock?.() || local(),
      paired,
      localClock: req.get('X-SoulStack-Clock') === 'local',
    }
    res.vary('X-SoulStack-Clock').vary(MOBILE_HEADER)
    if (paired) res.vary('Accept-Encoding')
    const previous = req.get('If-None-Match')
    const current = previous && (await version(pool, context))
    if (!paired && !current?.seeded) await ensureDefaultWorkspaceDirs(pool)
    else if (current && previous === current.tag) return res.set('ETag', current.tag).status(304).end()

    const result = await tx(
      pool,
      async (db) => {
        const { token, tag } = await version(db, context)
        res.set('ETag', tag)
        if (previous === tag) return null
        return snapshot(db, context, token, transcripts)
      },
      false,
    )
    if (result === null) return res.status(304).end()
    return sendSnapshot(req, res, result, paired)
  }
}
