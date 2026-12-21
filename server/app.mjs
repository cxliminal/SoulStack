import { approvalSettings, saveApprovalSettings } from './approval-settings.mjs'
import { mountMedia } from './media/queue.mjs'
import { findRecordRequest, writeRecordRequest } from './record-requests.mjs'
import { navigationState, saveNavigation } from './navigation-settings.mjs'
import { mountNoteAssist } from './note-assist.mjs'
import { mountNoteRelationships } from './note-relationships.mjs'
import {mountNoteMedia} from './note-media.mjs'
import { mountNotes } from './note-api.mjs'
import { searchDetails } from './search.mjs'
import express from 'express'
import { fileURLToPath } from 'node:url'
import { check, tx, local, zone, one } from './db.mjs'
import { mutate, records, list, normalizeTags } from './store.mjs'
import { fieldDirectory, manageField } from './person-fields.mjs'
import { birthdayState, setBirthdayDefaults } from './birthdays.mjs'
import { relationTypes, createRelations, manageRelationType } from './relation-types.mjs'
import { projectCategories, manageProjectCategory } from './project-categories.mjs'
import { chat, decide, decideBatch } from './chat.mjs'
import { localLookup } from './workspace-search.mjs'
import { nativeSessions } from './native-agent.mjs'
import { createWorkAgent } from './work-agent.mjs'
import {
  suggestTags,
  CodexError,
  listModels as codexModels,
  runAutomation,
  summarizeMeeting,
  assistSql,
  classifyGithubStars,
} from './codex.mjs'
import { defaults, modelSettings } from './models.mjs'
import { notificationStatus, requestPermission } from './notify.mjs'
import {
  clearNotificationDeliveries,
  createNotificationDispatcher,
  manageNotificationChannel,
  notificationHubState,
  testNotificationChannel,
  testNotificationRoute,
  updateNotificationRoutes,
  updateNotificationSettings,
} from './notification-channels.mjs'
import {
  readChat,
  readRecord,
  multipart,
  conversationList,
  download,
  withRecordAttachments,
} from './attachments.mjs'
import { preview, previewDraft } from './preview.mjs'
import { observationState, decideObservation } from './observations.mjs'
import {
  detectAllMemoryConflicts,
  detectConflictsForCandidate,
  parseConflictDraft,
  dismissMemoryConflict,
  listConflictDismissals,
} from './memory-conflicts.mjs'
import { hybridRetrieveMemories, selectCoreMemories } from './memory-retrieval.mjs'
import { threadList, archivedThreadList, createThread, manageThread } from './threads.mjs'
import { threadSidebar, manageThreadSidebar } from './thread-sidebar.mjs'
import {
  ensureDefaultWorkspaceDirs,
  workspaceDirList,
  manageWorkspaceDir,
  pickLocalFolder,
} from './workspaces.mjs'
import { taskDetails, manageSubtask, manageNote, manageLink, manageTaskPerson } from './task-details.mjs'
import { reorderStages, createPlanWithTemplate } from './learning.mjs'
import { reviewState, reviewCard, updateReviewConfig, convertBlockerToCard } from './learning-review.mjs'
import { focusState, startFocus, controlFocus } from './focus.mjs'
import { automationsState, manageAutomation, manageAutomationRun, executeAutomation } from './automations.mjs'
import {
  mcpState,
  updateMcpConfig,
  manageMcpServer,
  clearMcpAuditLogs,
  handleMcpRequest,
} from './mcp-core.mjs'
import { probeExternalMcpServer } from './mcp-client.mjs'
import { receiveMeetingAudio, removeAudioFile, streamMeetingAudio } from './meeting-audio.mjs'
import {
  meetingsList,
  meetingDetail,
  manageMeeting,
  attachMeetingAudio,
  getMeetingAudio,
  manageMeetingSpeaker,
  manageMeetingSegment,
  generateMeetingSummary,
  enqueueMeetingProposals,
} from './meetings.mjs'
import { noteIntent } from './note-agent.mjs'
import { holidayConfig, manageHolidays } from './holidays.mjs'
import { inspectReceipt, undoReceipt } from './undo.mjs'
import {
  backupState,
  updateBackupConfig,
  createBackup,
  restoreBackup,
  deleteBackupRun,
  exportReadable,
} from './backup.mjs'
import { quickSummary, menubarStatus } from './quick.mjs'
import { mountPlanning, timeBlocks, planningPreferences } from './planning.mjs'
import { buildIcsFeed } from '../shared/calendar.mjs'
import {
  voiceConfig,
  updateVoiceConfig,
  listMacVoices,
  voicePermission,
  speakText,
  readVoiceUpload,
  transcribeWav,
} from './voice.mjs'
import {
  dbStudioState,
  manageConnection,
  testUnsavedConnection,
  testSavedConnection,
  getConnectionSchema,
  getTableDetail,
  executeStudioQuery,
  cancelStudioQuery,
  getTableRows,
  mutateTableRows,
  importTableRows,
  explainStudioQuery,
  exportStudioData,
  manageConsoleTab,
  manageSavedQuery,
  queryHistoryList,
  assistDbSql,
} from './dbstudio.mjs'
import {
  listInstalledModules,
  listCustomExtensions,
  manageModule,
  manageCustomExtension,
  requireInstalledModule,
  listExtensionItems,
  mutateExtensionItem,
  exportExtensionItemsCsv,
} from './modules.mjs'
import {
  githubStarsState,
  saveGithubStarsConfig,
  syncGithubStars,
  addGithubRepoByUrl,
  manageGithubCategory,
  updateGithubRepo,
  batchUpdateGithubRepos,
  deleteGithubRepo,
  fetchGithubReadme,
  aiClassifyGithubRepos,
  exportGithubStars,
} from './github-stars.mjs'

export function appFor(
  pool,
  {
    model,
    agentModel,
    skillRoots,
    automationModel = runAutomation,
    meetingModel = summarizeMeeting,
    planningModel,
    clock,
    permissions = notificationStatus,
    listModels = codexModels,
    tagger = suggestTags,
    workerControl = null,
    voiceSpeak = speakText,
    voiceTranscribe = transcribeWav,
    voicePermissions = voicePermission,
    voiceList = listMacVoices,
    sqlAssistModel = assistSql,
    mediaOptions,
    githubFetch = fetch,
    githubClassifyModel = classifyGithubStars,
  } = {},
) {
  const app = express()
  const settings = modelSettings(pool, listModels)
  const workAgent = createWorkAgent(pool, { agentModel, skillRoots })
  let maintenanceMode = false
  const activeWrites = new Set()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    const port = req.socket.localPort
    const allowed = ['127.0.0.1', 'localhost'].map((name) => name + ':' + port)
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
    })
    check(
      allowed.includes(req.headers.host) &&
        (!req.headers.origin || req.headers.origin === 'http://' + req.headers.host),
      '仅限本机同源访问',
      403,
    )
    if (maintenanceMode) {
      return res.status(503).json({ error: '系统正在执行备份恢复，请稍候几秒后自动刷新。' })
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      const mcpHttp = req.method === 'POST' && req.path === '/mcp'
      const upload =
        req.method === 'POST' &&
        ([
          '/api/notes/import',
          '/api/notes/assets',
          '/api/chat',
          '/api/records',
          '/api/attachments/preview',
          '/api/voice/transcribe',
        ].includes(req.path) ||
          /^\/api\/meetings\/[0-9a-f-]{36}\/audio$/i.test(req.path) ||
          /^\/api\/tasks\/[0-9a-f-]{36}\/notes$/i.test(req.path)) &&
        req.is('multipart/form-data')
      check(
        mcpHttp
          ? req.is('application/json')
          : (upload || req.is('application/json')) && req.get('X-Soul-Stack') === 'local',
        '请求来源无效',
        403,
      )
      activeWrites.add(req)
      res.once('close', () => activeWrites.delete(req))
    }
    next()
  })
  app.use('/api/notes', express.json({ limit: '8mb' }))
  app.use('/api/records', express.json({ limit: '8mb' }))
  app.use('/api/thread-sidebar', express.json({ limit: '2mb' }))
  app.use('/api/decide-batch', express.json({ limit: '2mb' }))
  app.use('/api/meetings', express.json({ limit: '2mb' }))
  app.use('/api/db/connections', express.json({ limit: '16mb' }))
  app.use('/api/db', express.json({ limit: '2mb' }))
  app.use('/mcp', express.json({ limit: '512kb' }))
  app.use(express.json({ limit: '64kb' }))
  mountNoteAssist(app,pool,{settings,model,clock})
  mountNoteRelationships(app,pool)
  mountNoteMedia(app,pool)
  mountNotes(app, pool, clock)
  mountPlanning(app, pool, { clock, planningModel, resolveSelection: () => settings.resolve() })
  app.post('/api/approval-settings', async (req, res) => {
    res.json(await saveApprovalSettings(pool, req.body))
  })
  app.post('/api/navigation', async (req, res) => {
    res.json({ navigation: await saveNavigation(pool, req.body) })
  })
  // Identify this loopback service before loading it in the desktop window.
  // This probe never returns workspace content or triggers recovery work.
  app.get('/api/desktop/health', (_req, res) => res.json({ service: 'soulstack', desktop: 1 }))
  app.get('/api/state', async (req, res) => {
    const now = clock?.() || local()
    await ensureDefaultWorkspaceDirs(pool)
    const result = await tx(
      pool,
      async (db) => {
        const localClock = req.get('X-SoulStack-Clock') === 'local'
        res.vary('X-SoulStack-Clock')
        const { token, running, ends } = await one(
          db,
          `SELECT token, f.id IS NOT NULL AS running, f."phaseEndsAt" AS ends
           FROM workspace_revision LEFT JOIN focus_sessions f ON f.status='running' WHERE singleton`,
        )
        // The browser computes elapsed time locally. A phase ending changes
        // status even if the worker hasn't committed the transition yet.
        const expired = Boolean(ends && Date.parse(ends) <= +now)
        const stamp = Math.floor(+now / (running && !localClock && !expired ? 1000 : 60_000))
        const tag = `W/"ss-${token}-${localClock ? 'local' : 'live'}-${stamp}-${Number(expired)}"`
        res.set('ETag', tag)
        if (req.get('If-None-Match') === tag) return null
        const allRecords = await withRecordAttachments(db, await records(db, { includeHidden: true }))
        const modules = await listInstalledModules(db)
        const customExtensions = await listCustomExtensions(db)
        const mcp = modules.find((m) => m.moduleId === 'mcp')
        return {
          today: now.toISODate(),
          revision: token,
          zone,
          modules,
          customExtensions,
          approvalSettings: await approvalSettings(db),
          navigation: await navigationState(db,modules,customExtensions),
          holidays: await holidayConfig(db),
          timeBlocks: await timeBlocks(db),
          planning: await planningPreferences(db),
          observations: await observationState(db, now),
          memoryConflicts: detectAllMemoryConflicts(
            allRecords,
            await listConflictDismissals(db),
            now.toISODate(),
          ),
          defaults: await defaults(db),
          personFields: await fieldDirectory(db),
          records: allRecords,
          relationTypes: await relationTypes(db),
          projectCategories: await projectCategories(db),
          ...(await birthdayState(db, allRecords, now)),
          focus: await focusState(db, now, { localClock }),
          learningReview: await reviewState(db, now),
          automations: await automationsState(db),
          notifications: await notificationHubState(db),
          meetings: await meetingsList(db),
          mcp: mcp ? { revision: mcp.revision } : null,
          workspaceDirs: await workspaceDirList(db),
          threads: await threadList(db),
          threadSidebar: { ...(await threadSidebar(db)), archived: await archivedThreadList(db) },
          conversations: await conversationList(db),
          proposals: (await db.query(`SELECT p.*,COALESCE(a.automatic,false) AS automatic
            FROM proposals p LEFT JOIN approvals a ON a."proposalId"=p.id ORDER BY p."createdAt",p.ordinal`)).rows,
          receipts: (
            await db.query(`SELECT r.id,r.actor,r.kind,r.op,r."targetId",r.title,r."proposalId",r."revertedBy",r."revertedReceiptId",r."createdAt",a.id AS "approvalId",a.automatic
      FROM receipts r LEFT JOIN approvals a ON a."proposalId"=r."proposalId" ORDER BY r."createdAt" DESC`)
          ).rows,
        }
      },
      false,
    )
    if (result === null) return res.status(304).end()
    res.json(result)
  })
  app.post('/api/search/details', async (req, res) => {
    res.json(await tx(pool, (db) => searchDetails(db, req.body), false))
  })
  app.post('/api/observations', async (req, res) => {
    res.json(await decideObservation(pool, req.body, clock?.() || local()))
  })
  app.post('/api/memories/search', async (req, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : ''
    check(query.length >= 1 && query.length <= 500, '请输入 1 至 500 字的测试问题或关键词。')
    const now = clock?.() || local()
    res.json(
      await tx(
        pool,
        async (db) => {
          const [all, holidays] = await Promise.all([list(db, 'memory'), holidayConfig(db)])
          const today = now.toISODate()
          const eligible = all.filter(
            (r) =>
              r.kind === 'memory' &&
              !r.deletedAt &&
              r.status === 'confirmed' &&
              (!r.validFrom || r.validFrom <= today) &&
              (!r.validUntil || r.validUntil >= today),
          )
          const coreMemories = selectCoreMemories(eligible, 10)
          const { diagnostics } = hybridRetrieveMemories(eligible, query, now, holidays, { limit: 8 })
          return { query, coreMemories, results: diagnostics }
        },
        false,
      ),
    )
  })
  app.post('/api/memories/check-conflicts', async (req, res) => {
    const draft = parseConflictDraft(req.body)
    const now = clock?.() || local()
    res.json(
      await tx(
        pool,
        async (db) => {
          const all = await list(db, 'memory')
          return { conflicts: detectConflictsForCandidate(draft, all, now.toISODate()) }
        },
        false,
      ),
    )
  })
  app.post('/api/memories/conflicts/dismiss', async (req, res) => {
    res.json(await tx(pool, (db) => dismissMemoryConflict(db, req.body)))
  })
  app.post('/api/records', async (req, res) => {
    const { requestId, ...record } = await readRecord(req)
    res.json(await writeRecordRequest(pool, record, requestId))
  })
  app.get('/api/record-requests/:id', async (req, res) => {
    res.json(await findRecordRequest(pool, req.params.id))
  })
  app.post('/api/person-fields', async (req, res) => {
    res.json(await tx(pool, (db) => manageField(db, req.body)))
  })
  app.post('/api/birthday-settings', async (req, res) => {
    res.json(await tx(pool, (db) => setBirthdayDefaults(db, req.body)))
  })
  app.post('/api/relation-types', async (req, res) => {
    res.json(await tx(pool, (db) => manageRelationType(db, req.body)))
  })
  app.post('/api/project-categories', async (req, res) => {
    res.json(await tx(pool, (db) => manageProjectCategory(db, req.body)))
  })
  app.post('/api/relations', async (req, res) => {
    res.json(await tx(pool, (db) => createRelations(db, req.body, mutate)))
  })
  app.post('/api/learning/reorder-stages', async (req, res) => {
    res.json(await tx(pool, (db) => reorderStages(db, req.body)))
  })
  app.post('/api/learning/plan-from-template', async (req, res) => {
    res.json(await tx(pool, (db) => createPlanWithTemplate(db, req.body, mutate)))
  })
  app.post('/api/learning/review-card', async (req, res) => {
    res.json(await tx(pool, (db) => reviewCard(db, req.body, clock?.() || local())))
  })
  app.post('/api/learning/review-settings', async (req, res) => {
    res.json(await tx(pool, (db) => updateReviewConfig(db, req.body, clock?.() || local())))
  })
  app.post('/api/learning/blocker-to-card', async (req, res) => {
    res.json(await tx(pool, (db) => convertBlockerToCard(db, req.body, mutate, clock?.() || local())))
  })
  app.post('/api/focus/start', async (req, res) => {
    res.json(await tx(pool, (db) => startFocus(db, req.body, clock?.() || local())))
  })
  app.post('/api/focus/control', async (req, res) => {
    res.json(await tx(pool, (db) => controlFocus(db, req.body, clock?.() || local())))
  })
  app.post('/api/automations', async (req, res) => {
    res.json(await tx(pool, (db) => manageAutomation(db, req.body, clock?.() || local())))
  })
  app.post('/api/automations/:id/run', async (req, res) => {
    const dispatch = createNotificationDispatcher(pool)
    res.json(
      await executeAutomation(pool, req.params.id, {
        trigger: 'manual',
        now: clock?.() || local(),
        model: automationModel,
        send: dispatch,
        resolveSelection: (sel) => settings.resolve(sel),
      }),
    )
  })
  app.post('/api/automations/runs/:id', async (req, res) => {
    res.json(await tx(pool, (db) => manageAutomationRun(db, req.params.id, req.body)))
  })
  app.get('/api/meetings/:id', async (req, res) => {
    res.json(await tx(pool, (db) => meetingDetail(db, req.params.id), false))
  })
  app.post('/api/meetings', async (req, res) => {
    res.json(await tx(pool, (db) => manageMeeting(db, req.body, clock?.() || local())))
  })
  app.post('/api/meetings/:id/audio', async (req, res) => {
    const meta = await receiveMeetingAudio(req)
    const saved = await tx(pool, (db) => attachMeetingAudio(db, req.params.id, meta, req.query)).catch(
      async (err) => {
        await removeAudioFile(meta.storageKey)
        throw err
      },
    )
    res.json(saved)
  })
  app.get('/api/meetings/:id/audio/:audioId', async (req, res) => {
    const row = await tx(pool, (db) => getMeetingAudio(db, req.params.id, req.params.audioId), false)
    await streamMeetingAudio(row, req, res)
  })
  app.post('/api/meetings/:id/speakers', async (req, res) => {
    res.json(await tx(pool, (db) => manageMeetingSpeaker(db, req.params.id, req.body)))
  })
  app.post('/api/meetings/:id/segments', async (req, res) => {
    res.json(await tx(pool, (db) => manageMeetingSegment(db, req.params.id, req.body)))
  })
  app.post('/api/meetings/:id/summarize', async (req, res) => {
    res.json(
      await generateMeetingSummary(pool, req.params.id, {
        model: meetingModel,
        resolveSelection: () => settings.resolve(),
        now: clock?.() || local(),
      }),
    )
  })
  app.post('/api/meetings/:id/proposals', async (req, res) => {
    res.json(await tx(pool, (db) => enqueueMeetingProposals(db, req.params.id, req.body)))
  })
  app.get('/api/receipts/:id', async (req, res) => {
    res.json(await tx(pool, (db) => inspectReceipt(db, req.params.id), false))
  })
  app.post('/api/receipts/:id/undo', async (req, res) => {
    res.json(await tx(pool, (db) => undoReceipt(db, req.params.id, req.body || {}, clock?.() || local())))
  })
  app.get('/api/holidays', async (req, res) => {
    res.json(await tx(pool, (db) => holidayConfig(db), false))
  })
  app.post('/api/holidays', async (req, res) => {
    res.json(await tx(pool, (db) => manageHolidays(db, req.body, clock?.() || local())))
  })
  app.get('/api/backups', async (req, res) => {
    res.json(await backupState(pool))
  })
  app.post('/api/backups/config', async (req, res) => {
    res.json(await tx(pool, (db) => updateBackupConfig(db, req.body)))
  })
  app.post('/api/backups/create', async (req, res) => {
    res.json(await createBackup(pool, { trigger: 'manual', now: clock?.() || local() }))
  })
  app.post('/api/backups/:id/restore', async (req, res) => {
    res.json(
      await restoreBackup(pool, req.params.id, {
        confirmFilename: req.body?.confirmFilename,
        setMaintenance: (flag) => {
          if (flag)
            check(![...activeWrites].some((other) => other !== req), '仍有操作在处理中，请稍后再恢复。', 409)
          maintenanceMode = flag
        },
        pauseWorker: workerControl?.pause || null,
        resumeWorker: workerControl?.resume || null,
      }),
    )
  })
  app.post('/api/backups/:id/delete', async (req, res) => {
    res.json(await deleteBackupRun(pool, req.params.id))
  })
  app.post('/api/export/:format', async (req, res) => {
    const file = await exportReadable(pool, req.params.format)
    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.filename}"`,
    })
    res.send(file.body)
  })
  app.get('/api/calendar.ics', async (req, res) => {
    const fetchSite = req.get('Sec-Fetch-Site')
    check(!fetchSite || fetchSite === 'same-origin' || fetchSite === 'none', '禁止跨站下载日历。', 403)
    const now = clock?.() || local()
    const payload = await tx(
      pool,
      async (db) => ({
        records: await records(db),
        timeBlocks: await timeBlocks(db),
        meetings: await meetingsList(db),
        automations: (
          await db.query(`SELECT id,name,status,"nextRunAt" FROM automations
          WHERE "deletedAt" IS NULL AND status='active'`)
        ).rows,
        today: now.toISODate(),
      }),
      false,
    )
    const ics = buildIcsFeed(payload)
    res.set({
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="soul-stack-${payload.today}.ics"`,
    })
    res.send(ics)
  })
  app.get('/api/quick/summary', async (req, res) => {
    res.json(await quickSummary(pool, clock?.() || local()))
  })
  app.get('/api/menubar/status', async (req, res) => {
    res.json(await menubarStatus())
  })
  app.get('/api/voice/config', async (req, res) => {
    const config = await tx(pool, (db) => voiceConfig(db), false)
    const [voices, permission] = await Promise.all([
      voiceList(req.query.refresh === '1'),
      voicePermissions('status', config.language),
    ])
    res.json({ config, voices, permission })
  })
  app.post('/api/voice/config', async (req, res) => {
    const config = await tx(pool, (db) => updateVoiceConfig(db, req.body))
    res.json({ config })
  })
  app.post('/api/voice/permission', async (req, res) => {
    const lang = req.body?.language || 'zh-CN'
    res.json(await voicePermissions('request', lang))
  })
  app.post('/api/voice/speak', async (req, res) => {
    const ac = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) ac.abort()
    })
    try {
      const result = await voiceSpeak(req.body, { signal: ac.signal })
      if (ac.signal.aborted || res.writableEnded) return
      res.set({ 'Content-Type': result.contentType || 'audio/mp4' })
      res.send(result.audio)
    } catch (err) {
      if (err?.aborted || ac.signal.aborted || res.writableEnded) return
      throw err
    }
  })
  app.post('/api/voice/transcribe', async (req, res) => {
    const upload = await readVoiceUpload(req)
    res.json(await voiceTranscribe(upload))
  })
  // ===== Industry Extension Modules (/api/modules & /api/extensions) =====
  app.get('/api/modules', async (req, res) => {
    res.json(
      await tx(
        pool,
        async (db) => ({
          installed: await listInstalledModules(db),
          customExtensions: await listCustomExtensions(db),
        }),
        false,
      ),
    )
  })
  app.post('/api/modules', async (req, res) => {
    res.json(await manageModule(pool, req.body))
  })
  app.post('/api/extensions', async (req, res) => {
    res.json(await manageCustomExtension(pool, req.body))
  })
  app.use(
    '/api/extensions/:id',
    requireInstalledModule(pool, (req) => req.params.id),
  )
  app.get('/api/extensions/:id/items', async (req, res) => {
    res.json(
      await tx(
        pool,
        (db) =>
          listExtensionItems(db, req.params.id, {
            cursor: req.query.cursor,
            q: typeof req.query.q === 'string' ? req.query.q : '',
            limit: req.query.limit,
          }),
        false,
      ),
    )
  })
  app.post('/api/extensions/:id/items', async (req, res) => {
    res.json(await tx(pool, (db) => mutateExtensionItem(db, req.params.id, req.body)))
  })
  app.post('/api/extensions/:id/export', async (req, res) => {
    const file = await tx(pool, (db) => exportExtensionItemsCsv(db, req.params.id), false)
    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.filename}"`,
    })
    res.send(file.body)
  })
  app.use('/api/media-downloads', requireInstalledModule(pool, 'media-downloads'))
  const mediaQueue = mountMedia(app, pool, mediaOptions)

  // ===== GitHub Star Classification Extension (/api/github-stars/*) =====
  app.use('/api/github-stars', requireInstalledModule(pool, 'github-stars'))
  app.get('/api/github-stars/state', async (req, res) => {
    res.json(await githubStarsState(pool))
  })
  app.post('/api/github-stars/config', async (req, res) => {
    res.json(await saveGithubStarsConfig(pool, req.body))
  })
  app.post('/api/github-stars/sync', async (req, res) => {
    res.json(await syncGithubStars(pool, req.body, { fetchImpl: githubFetch }))
  })
  app.post('/api/github-stars/repos', async (req, res) => {
    res.json(await addGithubRepoByUrl(pool, req.body, { fetchImpl: githubFetch }))
  })
  app.post('/api/github-stars/repos/batch', async (req, res) => {
    res.json(await batchUpdateGithubRepos(pool, req.body))
  })
  app.post('/api/github-stars/repos/:id', async (req, res) => {
    if (req.body?.op === 'delete')
      return res.json(await deleteGithubRepo(pool, req.params.id, req.body.revision))
    res.json(await updateGithubRepo(pool, req.params.id, req.body))
  })
  app.get('/api/github-stars/repos/:id/readme', async (req, res) => {
    res.json(
      await fetchGithubReadme(pool, req.params.id, {
        fetchImpl: githubFetch,
        refresh: req.query.refresh === '1',
      }),
    )
  })
  app.post('/api/github-stars/categories', async (req, res) => {
    res.json(await manageGithubCategory(pool, req.body))
  })
  app.post('/api/github-stars/ai-classify', async (req, res) => {
    res.json(
      await aiClassifyGithubRepos(pool, req.body, {
        model: githubClassifyModel,
        resolveSelection: () => settings.resolve(),
      }),
    )
  })
  app.post('/api/github-stars/export', async (req, res) => {
    const file = await exportGithubStars(pool, req.body?.format || 'markdown')
    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.filename}"`,
    })
    res.send(file.body)
  })
  // ===== SoulStack Data Studio (/api/db/*) =====
  app.use('/api/db', requireInstalledModule(pool, 'db-studio'))
  app.get('/api/db/state', async (req, res) => {
    res.json(await dbStudioState(pool))
  })
  app.post('/api/db/connections', async (req, res) => {
    res.json(await manageConnection(pool, req.body))
  })
  app.post('/api/db/connections/test', async (req, res) => {
    res.json(await testUnsavedConnection(pool, req.body))
  })
  app.post('/api/db/connections/:id/test', async (req, res) => {
    res.json(await testSavedConnection(pool, req.params.id, req.body || {}))
  })
  app.get('/api/db/connections/:id/schema', async (req, res) => {
    res.json(
      await getConnectionSchema(pool, req.params.id, {
        database: typeof req.query.database === 'string' ? req.query.database : '',
        schema: typeof req.query.schema === 'string' ? req.query.schema : '',
        refresh: req.query.refresh === '1',
      }),
    )
  })
  app.get('/api/db/connections/:id/table', async (req, res) => {
    res.json(
      await getTableDetail(pool, req.params.id, {
        database: typeof req.query.database === 'string' ? req.query.database : '',
        schema: typeof req.query.schema === 'string' ? req.query.schema : '',
        table: typeof req.query.table === 'string' ? req.query.table : '',
        refresh: req.query.refresh === '1',
      }),
    )
  })
  app.post('/api/db/connections/:id/rows', async (req, res) => {
    res.json(await getTableRows(pool, req.params.id, req.body))
  })
  app.post('/api/db/connections/:id/mutate', async (req, res) => {
    const result = await mutateTableRows(pool, req.params.id, req.body)
    if (result?.requiresConfirmation) return res.status(409).json(result)
    res.json(result)
  })
  app.post('/api/db/connections/:id/import', async (req, res) => {
    const result = await importTableRows(pool, req.params.id, req.body)
    if (result?.requiresConfirmation) return res.status(409).json(result)
    res.json(result)
  })
  app.post('/api/db/query', async (req, res) => {
    const result = await executeStudioQuery(pool, req.body)
    if (result?.requiresConfirmation) return res.status(409).json(result)
    res.json(result)
  })
  app.post('/api/db/query/cancel', async (req, res) => {
    res.json(await cancelStudioQuery(req.body?.queryId))
  })
  app.post('/api/db/explain', async (req, res) => {
    res.json(await explainStudioQuery(pool, req.body))
  })
  app.post('/api/db/export', async (req, res) => {
    const file = await exportStudioData(pool, req.body)
    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.filename}"`,
    })
    res.send(file.body)
  })
  app.post('/api/db/tabs', async (req, res) => {
    res.json(await manageConsoleTab(pool, req.body))
  })
  app.post('/api/db/saved-queries', async (req, res) => {
    res.json(await manageSavedQuery(pool, req.body))
  })
  app.get('/api/db/history', async (req, res) => {
    res.json(
      await queryHistoryList(pool, {
        connectionId: typeof req.query.connectionId === 'string' ? req.query.connectionId : '',
        status: typeof req.query.status === 'string' ? req.query.status : '',
        q: typeof req.query.q === 'string' ? req.query.q : '',
        limit: req.query.limit,
      }),
    )
  })
  app.post('/api/db/ai', async (req, res) => {
    res.json(
      await assistDbSql(pool, req.body, {
        model: sqlAssistModel,
        resolveSelection: () => settings.resolve(),
      }),
    )
  })
  app.get('/api/models', async (req, res) => {
    const currentDefaults = await defaults(pool)
    const provider =
      typeof req.query.provider === 'string' && req.query.provider
        ? req.query.provider
        : currentDefaults.provider
    const catalog = await settings.available(provider, req.query.refresh === '1')
    res.json({ ...catalog, defaults: currentDefaults })
  })
  app.post('/api/models', async (req, res) => res.json(await settings.save(req.body)))
  app.get('/api/attachments/:id', async (req, res) => download(pool, req.params.id, res))
  app.get('/api/attachments/:id/preview', async (req, res) => preview(pool, req.params.id, req, res))
  app.post('/api/attachments/preview', async (req, res) => {
    const { files } = await multipart(req, true)
    await previewDraft(files[0], res)
  })
  app.get('/api/tasks/:id/details', async (req, res) => {
    res.json(await tx(pool, (db) => taskDetails(db, req.params.id), false))
  })
  app.post('/api/tasks/:id/subtasks', async (req, res) => {
    res.json(await tx(pool, (db) => manageSubtask(db, req.params.id, req.body)))
  })
  app.post('/api/tasks/:id/notes', async (req, res) => {
    const { payload, files } = req.is('multipart/form-data')
      ? await multipart(req)
      : { payload: req.body, files: [] }
    check(payload && typeof payload === 'object' && !Array.isArray(payload), '进展记录参数无效。')
    res.json(await tx(pool, (db) => manageNote(db, req.params.id, { ...payload, files })))
  })
  app.post('/api/tasks/:id/links', async (req, res) => {
    res.json(await tx(pool, (db) => manageLink(db, req.params.id, req.body)))
  })
  app.post('/api/tasks/:id/people', async (req, res) => {
    res.json(await tx(pool, (db) => manageTaskPerson(db, req.params.id, req.body)))
  })
  app.get('/api/workspaces', async (req, res) => {
    await ensureDefaultWorkspaceDirs(pool)
    res.json({ workspaceDirs: await tx(pool, (db) => workspaceDirList(db), false) })
  })
  app.post('/api/workspaces', async (req, res) => {
    await ensureDefaultWorkspaceDirs(pool)
    res.json(await tx(pool, (db) => manageWorkspaceDir(db, req.body)))
  })
  app.post('/api/workspaces/pick', async (req, res) => {
    res.json(await pickLocalFolder())
  })
  app.post('/api/thread-sidebar', async (req, res) => {
    res.json(await tx(pool, async (db) => {
      const body = req.body || {}
      if (body.op !== 'createProject') return manageThreadSidebar(db, body)
      // Use the regular project validation and receipt, and enroll it atomically.
      const { record } = await mutate(db, {
        kind: 'project', op: 'create', changes: { title: body.title, goal: body.goal || '' },
      })
      await manageThreadSidebar(db, { op: 'addProject', id: record.id })
      return { id: record.id, title: record.title }
    }))
  })
  app.post('/api/threads', async (req, res) => {
    res.json(await tx(pool, (db) => createThread(db, req.body)))
  })
  app.post('/api/threads/:id', async (req, res) => {
    res.json(await tx(pool, (db) => manageThread(db, req.params.id, req.body)))
  })
  const native = nativeSessions(pool, settings)
  app.locals.closeAgents = () => {
    workAgent.close()
    return Promise.all([native.close(), mediaQueue.close()])
  }
  app.use('/api/agent', (req, res, next) => {
    check(
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
        req.headers.origin === 'http://' + req.headers.host,
      '仅限本机对话页面操作。',
      403,
    )
    next()
  })
  app.post('/api/agent/native/start', async (req, res) => res.json(await native.start(req.body)))
  app.post('/api/agent/native/:action', async (req, res) =>
    res.json(await native.perform(req.params.action, req.body)),
  )
  app.post('/api/agent/status', (req, res) => res.json(workAgent.status(req.body)))
  app.post('/api/agent/decision', (req, res) => res.json(workAgent.decide(req.body)))
  app.post('/api/agent/cancel', (req, res) => res.json(workAgent.cancel(req.body)))
  app.post('/api/chat', async (req, res) => {
    const payload = await readChat(req)
    const localOnly =
      payload.channel === 'text' &&
      !payload.focusId &&
      !payload.files.length &&
      !payload.reuseFrom &&
      typeof payload.text === 'string' &&
      ((!payload.noteId && localLookup(payload.text.trim())) ||
        ['find', 'read'].includes(noteIntent(payload.text.trim(), payload.noteId, payload.agentMode)?.kind))
    const selection = localOnly ? await defaults(pool) : await settings.resolve(payload.selection)
    res.json(await chat(pool, { ...payload, selection }, model, clock?.(), workAgent))
  })
  app.post('/api/decide', async (req, res) => res.json(await decide(pool, req.body)))
  app.post('/api/decide-batch', async (req, res) => res.json(await decideBatch(pool, req.body)))
  app.post('/api/tags', async (req, res) => {
    const { title } = req.body
    check(typeof title === 'string' && title.trim() && title.length <= 500, '请先写下记忆内容。')
    const { rows } = await pool.query(
      `SELECT DISTINCT g.name FROM tags g JOIN memory_tags mt ON mt."tagId"=g.id
      JOIN memories m ON m.id=mt."memoryId" WHERE m."deletedAt" IS NULL AND m.status='confirmed'
      AND (m."validUntil" IS NULL OR m."validUntil">=CURRENT_DATE) AND (m."validFrom" IS NULL OR m."validFrom"<=CURRENT_DATE)
      AND position(g.name in $1)>0 LIMIT 12`,
      [title],
    )
    const selection = await settings.resolve()
    res.json(normalizeTags(await tagger({ title, tags: rows.map((r) => r.name) }, selection)))
  })
  app.use('/mcp', requireInstalledModule(pool, 'mcp'))
  app.use('/api/mcp', requireInstalledModule(pool, 'mcp'))
  app.post('/mcp', async (req, res) => {
    const clientName = req.get('X-MCP-Client') || req.get('User-Agent') || 'http-client'
    const reply = await handleMcpRequest(pool, req.body, {
      transport: 'http',
      authorization: req.get('Authorization'),
      clientName,
      now: clock?.() || local(),
    })
    if (reply?.error?.code === -32001) return res.status(401).json(reply)
    if (reply === null) return res.status(202).end()
    res.json(reply)
  })
  app.get('/api/mcp', async (req, res) => {
    res.json(await tx(pool, (db) => mcpState(db), false))
  })
  app.post('/api/mcp/config', async (req, res) => {
    res.json(await tx(pool, (db) => updateMcpConfig(db, req.body)))
  })
  app.post('/api/mcp/playground', async (req, res) => {
    const { method = 'tools/call', params = {} } = req.body || {}
    const reply = await handleMcpRequest(
      pool,
      { jsonrpc: '2.0', id: 1, method, params },
      { transport: 'playground', clientName: 'Soul Stack 调试台', now: clock?.() || local() },
    )
    res.json({ reply, state: await tx(pool, (db) => mcpState(db), false) })
  })
  app.post('/api/mcp/servers', async (req, res) => {
    res.json(await tx(pool, (db) => manageMcpServer(db, req.body)))
  })
  app.post('/api/mcp/servers/:id/probe', async (req, res) => {
    res.json(await probeExternalMcpServer(pool, req.params.id))
  })
  app.post('/api/mcp/audit/clear', async (req, res) => {
    res.json(await tx(pool, (db) => clearMcpAuditLogs(db)))
  })
  app.get('/api/notifications', async (req, res) => res.json(await permissions()))
  app.post('/api/notifications', async (req, res) => res.json(await requestPermission()))
  app.get('/api/notifications/hub', async (req, res) => {
    const [permission, hub] = await Promise.all([
      permissions(),
      tx(pool, (db) => notificationHubState(db), false),
    ])
    res.json({ permission, ...hub })
  })
  app.post('/api/notifications/channels', async (req, res) => {
    res.json(await tx(pool, (db) => manageNotificationChannel(db, req.body)))
  })
  app.post('/api/notifications/channels/:id/test', async (req, res) => {
    res.json(await testNotificationChannel(pool, req.params.id, req.body || {}))
  })
  app.post('/api/notifications/routes', async (req, res) => {
    res.json(await tx(pool, (db) => updateNotificationRoutes(db, req.body)))
  })
  app.post('/api/notifications/routes/:scenario/test', async (req, res) => {
    res.json(await testNotificationRoute(pool, req.params.scenario))
  })
  app.post('/api/notifications/settings', async (req, res) => {
    res.json(await tx(pool, (db) => updateNotificationSettings(db, req.body)))
  })
  app.post('/api/notifications/deliveries/clear', async (req, res) => {
    res.json(await tx(pool, (db) => clearNotificationDeliveries(db)))
  })
  app.use(express.static(fileURLToPath(new URL('../dist', import.meta.url))))
  app.use((err, req, res, next) => {
    if (!err.status && !(err instanceof CodexError)) console.error(err.code || err.name)
    res.status(err.status || 500).json({
      error: err.status || err instanceof CodexError ? err.message : '本机服务暂时不可用，请稍后重试。',
    })
  })
  return app
}
