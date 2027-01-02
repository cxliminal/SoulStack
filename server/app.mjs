import { workspaceState } from './workspace-state.mjs'
import { saveApprovalSettings } from './approval-settings.mjs'
import { mountVideoEncoder } from './video-encoder.mjs'
import { mountMedia } from './media/queue.mjs'
import { findRecordRequest, writeRecordRequest } from './record-requests.mjs'
import { saveNavigation } from './navigation-settings.mjs'
import { saveHomeLayout } from './home-layout.mjs'
import { mountNoteAssist } from './note-assist.mjs'
import { mountNoteRelationships } from './note-relationships.mjs'
import {mountNoteMedia} from './note-media.mjs'
import { mountNotes } from './note-api.mjs'
import { searchDetails } from './search.mjs'
import express from 'express'
import { z } from 'zod'
import { fileURLToPath } from 'node:url'
import { clientAssets } from './client-assets.mjs'
import { foliaModel } from './music/folia-models.mjs'
import { check, tx, local, one } from './db.mjs'
import { mutate, records, list, normalizeTags } from './store.mjs'
import { manageField } from './person-fields.mjs'
import { setBirthdayDefaults } from './birthdays.mjs'
import { createRelations, manageRelationType } from './relation-types.mjs'
import { manageProjectCategory } from './project-categories.mjs'
import { saveProjectOrder } from './project-order.mjs'
import { chat, decide, decideBatch } from './chat.mjs'
import { localLookup } from './workspace-search.mjs'
import { mountNativeChat } from './native-agent.mjs'
import { nativeSessions } from './native-tty.mjs'
import { createWorkAgent } from './work-agent.mjs'
import {
  suggestTags,
  CodexError,
  listModels as codexModels,
  runAutomation,
  summarizeMeeting,
  assistSql,
  classifyGithubStars,
  runAgentStep,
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
  download,
} from './attachments.mjs'
import { preview, previewDraft } from './preview.mjs'
import { decideObservation } from './observations.mjs'
import {
  detectConflictsForCandidate,
  parseConflictDraft,
  dismissMemoryConflict,
} from './memory-conflicts.mjs'
import { hybridRetrieveMemories, selectCoreMemories } from './memory-retrieval.mjs'
import { createThread, manageThread } from './threads.mjs'
import { manageThreadSidebar } from './thread-sidebar.mjs'
import {
  ensureDefaultWorkspaceDirs,
  workspaceDirList,
  manageWorkspaceDir,
  pickLocalFolder,
} from './workspaces.mjs'
import { taskDetails, manageSubtask, manageNote, manageLink, manageTaskPerson } from './task-details.mjs'
import { reorderStages, createPlanWithTemplate } from './learning.mjs'
import { reviewCard, updateReviewConfig, convertBlockerToCard } from './learning-review.mjs'
import { startFocus, controlFocus } from './focus.mjs'
import { getFocusReview, saveFocusReview } from './focus-review.mjs'
import { manageAutomation, manageAutomationRun, executeAutomation } from './automations.mjs'
import {
  mcpState,
  updateMcpConfig,
  manageMcpServer,
  clearMcpAuditLogs,
  handleMcpRequest,
} from './mcp-core.mjs'
import { probeExternalMcpServer } from './mcp-client.mjs'
import { askMeeting, assistMeeting, searchMeetings, speechAssist } from './speech-assist.mjs'
import { mediaTools } from './media/tools.mjs'
import { speechStatus, setupSpeech, setupPrecision, configurePrecision, setupFireRed, configureFireRed, setupMeetingSounds, configureMeetingSounds, setupSpeakerReview, configureSpeakerReview } from './speech-models.mjs'
import { createPrecisionService } from './speech-precision.mjs'
import { transcribeLocal, createSpeechWorker, createFireRedService } from './speech-runtime.mjs'
import { changeTranscript } from './meeting-controls.mjs'
import { meetingTranscriber } from './meeting-transcript.mjs'
import { inspectSentence } from './meeting-clip.mjs'
import { probeAudio, preparePreview, closePreviews } from './speech-media.mjs'
import { receiveMeetingAudio, removeAudioFile, streamMeetingAudio, audioPathFor } from './meeting-audio.mjs'
import {
  meetingsList,
  manageMeeting,
  attachMeetingAudio,
  getMeetingAudio,
  manageMeetingSpeaker,
  manageMeetingSegment,
  generateMeetingSummary,
  enqueueMeetingProposals,
  syncMeetingActions,
} from './meetings.mjs'
import { syncMeetingTranscriptNote } from './meeting-integrations.mjs'
import { noteWriteIntent, noteProposalBody } from './chat-notes.mjs'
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
import { mountPlanning, timeBlocks } from './planning.mjs'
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
import { MOBILE_HEADER, mobilePathAllowed, mobileRequestAllowed } from './mobile-access.mjs'
import {
  searchMusic,
  connectNavidrome,
  searchNavidrome,
  navidromeLyrics,
  navidromeStream,
  navidromeCover,
  connectGateway,
  startGatewayQrLogin,
  pollGatewayQrLogin,
  cancelQrLogin,
  musicDevices,
  closeMusicSessions,
  musicLibrary,
  searchGateway,
  streamSource,
  sourcePlaybackInfo,
  sourceCover,
  getGatewayLyrics,
  sessionInfo,
  fallbackTheme,
  matchLyrics,
} from './music.mjs'

const musicThemeSchema = z.strictObject({
  gradientA: z.string().max(80),
  gradientB: z.string().max(80),
  accent: z.string().max(80),
  orbMotion: z.enum(['slow-drift', 'breathing', 'orbit']),
  grain: z.enum(['soft', 'clear']),
  summary: z.string().max(180),
})

export function appFor(
  pool,
  {
    model,
    agentModel,
    skillRoots,
    automationModel = runAutomation,
    meetingModel = summarizeMeeting,
    speechTestingOptions,
    speechAgent,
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
    musicProviders,
    musicStreamFetch,
    encoderOptions,
    githubFetch = fetch,
    githubClassifyModel = classifyGithubStars,
    clientRoot = fileURLToPath(new URL('../dist', import.meta.url)),
    mobileToken = process.env.SOULSTACK_MOBILE_TOKEN || '',
  } = {},
) {
  const app = express()
  const settings = modelSettings(pool, listModels)
  const workAgent = createWorkAgent(pool, { agentModel, skillRoots })
  let maintenanceMode = false
  const activeWrites = new Set()
  const precision = createPrecisionService()
  const fireRed = createFireRedService()
  const voiceWorker = createSpeechWorker(precision, fireRed)
  let precisionWarm = false
  const summarize = (id, automatic) =>
    generateMeetingSummary(pool, id, {
      automatic,
      model: meetingModel,
      withConversation: true,
      resolveSelection: () => settings.resolve(),
      now: clock?.() || local(),
    })
  const transcripts = meetingTranscriber(pool, { activeWrites, precision, fireRed, summary: summarize, ...speechTestingOptions })
  async function speechInfo() {
    const [speech, tools] = await Promise.all([speechStatus(), mediaTools()])
    if (speech.precision && !precisionWarm) {
      precisionWarm = true
      void precision.read({ warm: true }, { interactive: true })
    }
    return { ...speech, decoder: !!tools.ffmpegDir }
  }
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    const port = req.socket.localPort
    const allowed = ['127.0.0.1', 'localhost'].map((name) => name + ':' + port)
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'self'; connect-src 'self' https://api.open-meteo.com https://api.bigdatacloud.net https://ipwho.is https://ipapi.co; img-src 'self' data: blob: https://is1-ssl.mzstatic.com; media-src 'self' blob: https:; frame-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    const localRequest =
      allowed.includes(req.headers.host) &&
      (!req.headers.origin || req.headers.origin === 'http://' + req.headers.host)
    const staticRequest = !req.path.startsWith('/api/') && !req.path.startsWith('/mcp')
    const mobileRequest = !localRequest && (staticRequest || mobileRequestAllowed(req, mobileToken))
    check(localRequest || mobileRequest, '仅限本机或已配对的移动设备访问', 403)
    if (mobileRequest && !staticRequest) {
      check(req.get(MOBILE_HEADER) === mobileToken, '移动设备未配对或授权已失效', 403)
      check(mobilePathAllowed(req.path), '此功能暂不开放到移动设备', 403)
      req.soulstackMobile = true
    }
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
          '/api/agent/native/send',
          '/api/records',
          '/api/focus/review',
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
  app.use('/api/home-layout', express.json({ limit: '2mb' }))
  app.use('/api/notes', express.json({ limit: '8mb' }))
  app.use('/api/agent/native', express.json({ limit: '1mb' }))
  app.use('/api/records', express.json({ limit: '8mb' }))
  app.use('/api/focus/review', express.json({ limit: '256kb' }))
  app.use('/api/thread-sidebar', express.json({ limit: '2mb' }))
  app.use('/api/project-order', express.json({ limit: '2mb' }))
  app.use('/api/decide', express.json({ limit: '8mb' }))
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
  app.post('/api/home-layout', async (req, res) => {
    res.json({ homeLayout: await saveHomeLayout(pool, req.body) })
  })
  // Identify this loopback service before loading it in the desktop window.
  // This probe never returns workspace content or triggers recovery work.
  app.get('/api/desktop/health', (_req, res) => res.json({ service: 'soulstack', desktop: 1 }))
  // Browser geolocation can be unavailable in a loopback window or when the
  // user has declined the native permission. Keep the fallback same-origin so
  // CORS policy does not turn an otherwise usable network estimate into an
  // empty weather card.
  app.get('/api/weather/location', async (_req, res) => {
    const providers = [
      async () => {
        const response = await fetch('https://ipwho.is/')
        const payload = await response.json()
        if (!response.ok || payload.success === false) throw new Error('ipwho failed')
        return {
          latitude: payload.latitude,
          longitude: payload.longitude,
          city: payload.city || payload.region || payload.country_name,
          timezone: payload.timezone,
        }
      },
      async () => {
        const response = await fetch('https://ipapi.co/json/')
        const payload = await response.json()
        if (!response.ok || payload.error) throw new Error('ipapi failed')
        return {
          latitude: payload.latitude,
          longitude: payload.longitude,
          city: payload.city || payload.region || payload.country_name,
          timezone: payload.timezone,
        }
      },
    ]
    for (const provider of providers) {
      try {
        const location = await provider()
        if (Number.isFinite(Number(location.latitude)) && Number.isFinite(Number(location.longitude))) {
          return res.json({
            ...location,
            label: location.city ? `${location.city} · 网络推测` : '当前位置 · 网络推测',
            source: 'ip',
            approximate: true,
          })
        }
      } catch {
        /* Try the next provider before returning a clear error. */
      }
    }
    return res.status(503).json({ error: '网络定位暂时不可用' })
  })
  app.get('/api/state', workspaceState(pool, { clock, transcripts }))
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
    if (req.soulstackMobile) {
      check(['task', 'project', 'milestone'].includes(req.body?.kind), '移动端只能修改待办和项目。', 403)
      check(['create', 'update', 'complete', 'cancel'].includes(req.body?.op), '移动端不支持此项操作。', 403)
    }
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
  app.post('/api/project-order', async (req, res) => {
    res.json(await tx(pool, (db) => saveProjectOrder(db, req.body)))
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
  app.get('/api/focus/review/:id', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await tx(pool, (db) => getFocusReview(db, req.params.id), false))
  })
  app.post('/api/focus/review', async (req, res) => {
    const { payload, files } = req.is('multipart/form-data') ? await multipart(req) : { payload: req.body, files: [] }
    if (files.length) delete payload.paths
    res.json(await tx(pool, (db) => saveFocusReview(db, payload, files)))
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
  function assistOptions(res) {
    const ac = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) ac.abort()
    })
    return { selection: (value) => settings.resolve(value), agent: speechAgent, signal: ac.signal }
  }
  app.post('/api/meetings/search', async (req, res) => res.json(await searchMeetings(pool, req.body?.query)))
  app.post('/api/meetings/:id/ask', async (req, res) =>
    res.json(await askMeeting(pool, req.params.id, req.body, assistOptions(res))),
  )
  app.post('/api/meetings/:id/assist', async (req, res) =>
    res.json(await assistMeeting(pool, req.params.id, req.body, assistOptions(res))),
  )
  app.post('/api/voice/assist', async (req, res) =>
    res.json(await speechAssist(req.body, assistOptions(res))),
  )
  app.get('/api/meetings/:id', async (req, res) => {
    res.json(await transcripts.readDetail(req.params.id))
  })
  async function refreshMeetingNote(id) {
    // A separate transaction keeps a note conflict from undoing transcript edits.
    try {
      await syncMeetingTranscriptNote(pool, id)
    } catch (error) {
      console.warn('会议笔记同步未完成，逐字稿已保存。', error.code || error.status || error.name)
    }
  }
  app.post('/api/meetings', async (req, res) => {
    const result = await tx(pool, (db) =>
      manageMeeting(db, req.body, clock?.() || local(), transcripts.scheduleSummary),
    )
    if (req.body?.op === 'update' &&
        ['title', 'taskId', 'projectId', 'speechOptions'].some((key) => key in (req.body.changes || {})))
      await refreshMeetingNote(result.meeting.id)
    res.json(result)
  })
  app.post('/api/meetings/:id/audio', async (req, res) => {
    const meta = await receiveMeetingAudio(req)
    if ((!meta.durationSeconds && !req.query.captureId) || req.query.separateInputs === '1') {
      const info = await probeAudio(audioPathFor(meta.storageKey))
      meta.durationSeconds ||= info.duration || 0
      meta.channels = info.channels
    }
    const saved = await tx(pool, (db) => attachMeetingAudio(db, req.params.id, meta, req.query)).catch(
      async (err) => {
        await removeAudioFile(meta.storageKey)
        throw err
      },
    )
    if (!saved.transcription) {
      const meeting = await one(pool, 'SELECT "speechOptions",status FROM meetings WHERE id=$1', [
        req.params.id,
      ])
      if (
        meeting &&
        meeting.status !== 'cancelled' &&
        (meeting.speechOptions?.autoTranscribe ?? (await speechStatus()).ready)
      ) {
        try {
          saved.transcription = await transcripts.change(req.params.id, saved.id, { op: 'start' })
        } catch (error) {
          saved.transcriptionError = error.status ? error.message : '录音已保存，转写启动失败，可稍后重试。'
        }
      }
    }
    res.json(saved)
  })
  app.post('/api/meetings/:id/audio/:audioId/transcribe', async (req, res) => {
    const result = await transcripts.change(req.params.id, req.params.audioId, req.body)
    if (req.body?.op === 'apply') await refreshMeetingNote(req.params.id)
    if (['apply', 'discard'].includes(req.body?.op) && !result.skipSummary)
      transcripts.scheduleSummary(req.params.id)
    res.json(result)
  })
  app.post('/api/meetings/:id/transcript', async (req, res) => {
    const result = await tx(pool, (db) => changeTranscript(db, req.params.id, req.body))
    if (['merge', 'split', 'replace'].includes(req.body?.op)) await refreshMeetingNote(req.params.id)
    res.json(result)
  })
  app.post('/api/meetings/:id/audio/:audioId/preview', async (req, res) => {
    const row = await tx(pool, (db) => getMeetingAudio(db, req.params.id, req.params.audioId), false)
    await preparePreview(row.storageKey, audioPathFor(row.storageKey))
    res.json({ ready: true })
  })
  app.get('/api/meetings/:id/audio/:audioId', async (req, res) => {
    const row = await tx(pool, (db) => getMeetingAudio(db, req.params.id, req.params.audioId), false)
    await streamMeetingAudio(row, req, res)
  })
  app.post('/api/meetings/:id/speakers', async (req, res) => {
    const result = await tx(pool, (db) => manageMeetingSpeaker(db, req.params.id, req.body))
    if (req.body?.op === 'update') await refreshMeetingNote(req.params.id)
    res.json(result)
  })
  app.post('/api/meetings/:id/segments/:segmentId/check', async (req, res) => {
    const result = await inspectSentence(pool, voiceWorker, req.params, req.body, assistOptions(res).signal)
    res.set('Cache-Control', 'no-store')
    if (Buffer.isBuffer(result)) return res.type('audio/wav').send(result)
    res.json(result)
  })
  app.post('/api/meetings/:id/segments', async (req, res) => {
    const result = await tx(pool, (db) => manageMeetingSegment(db, req.params.id, req.body))
    const shouldSync =
      ['import', 'update', 'delete'].includes(req.body?.op) ||
      (req.body?.op === 'append' && (!req.body?.source || req.body.source === 'manual'))
    if (shouldSync) await refreshMeetingNote(req.params.id)
    res.json(result)
  })
  app.post('/api/meetings/:id/summarize', async (req, res) => {
    const result = await transcripts.summarize(req.params.id)
    check(result, '会议内容或设置已变化，请刷新后重试。', 409)
    res.json(result)
  })
  app.post('/api/meetings/:id/sync-note', async (req, res) => {
    const result = await syncMeetingTranscriptNote(pool, req.params.id)
    check(result, '这场会议未开启笔记同步，或没有可同步的内容。', 409)
    res.json({ id: result.note.id, path: result.path })
  })
  app.post('/api/meetings/:id/proposals', async (req, res) => {
    res.json(await tx(pool, (db) => enqueueMeetingProposals(db, req.params.id, req.body)))
  })
  app.post('/api/meetings/:id/action-sync', async (req, res) => {
    res.json(await tx(pool, (db) => syncMeetingActions(db, req.params.id, req.body)))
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
    const devicesBeforeRestore = await pool.query('SELECT device_key FROM music_source_logins')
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
    await closeMusicSessions(devicesBeforeRestore.rows.map((row) => row.device_key))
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
        meetings: await meetingsList(db, transcripts.sessionId),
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
  app.get('/api/speech', async (req, res) => res.json(await speechInfo()))
  app.post('/api/speech', async (req, res) => {
    if (req.body?.op === 'sounds') {
      await setupMeetingSounds()
      return res.json(await speechInfo())
    }
    if (req.body?.op === 'sounds-mode') {
      await configureMeetingSounds(req.body.enabled)
      return res.json(await speechInfo())
    }
    if (req.body?.op === 'speaker-review') {
      await setupSpeakerReview()
      return res.json(await speechInfo())
    }
    if (req.body?.op === 'speaker-review-mode') {
      await configureSpeakerReview(req.body.enabled)
      return res.json(await speechInfo())
    }
    if (req.body?.op === 'fire-red') {
      await setupFireRed()
      return res.json(await speechInfo())
    }
    if (req.body?.op === 'fire-red-mode') {
      await configureFireRed(req.body.enabled)
      return res.json(await speechInfo())
    }
    if (req.body?.op === 'precision') {
      await setupPrecision()
      return res.json(await speechInfo())
    }
    if (req.body?.op === 'precision-mode') {
      await configurePrecision(req.body.enabled)
      return res.json(await speechInfo())
    }
    if (['install', 'review'].includes(req.body?.op)) {
      await setupSpeech(undefined, req.body.op === 'review')
      return res.json(await speechInfo())
    }
    check(req.body?.op === 'warm', '语音操作无效。')
    const status = await speechStatus({ interactive: true })
    check(status.ready, '本机语音模型未就绪。', 503)
    if (status.precision) void precision.read({ warm: true }, { interactive: true })
    const caption = req.body.caption === true
    if (caption && status.precision && status.fireRed && ['zh', 'zh-en'].includes(req.body.language))
      void fireRed.warm()
    res.json(
      await voiceWorker.run({
        review: status.review && !caption,
        language: typeof req.body.language === 'string' ? req.body.language : 'zh-en',
      }),
    )
  })
  app.get('/api/voice/config', async (req, res) => {
    const config = await tx(pool, (db) => voiceConfig(db), false)
    const [voices, permission, speech] = await Promise.all([
      voiceList(req.query.refresh === '1'),
      voicePermissions('status', config.language),
      speechInfo(),
    ])
    res.json({ config, voices, permission, speech })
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
    if (req.query.engine !== 'local' && req.query.caption !== '1') return res.json(await voiceTranscribe(upload))
    const controller = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    const result = await transcribeLocal(voiceWorker, upload, {
      signal: controller.signal,
      language: req.query.language,
      partial: req.query.partial === '1',
      caption: req.query.caption === '1',
      stream: req.query.stream,
    })
    if (!controller.signal.aborted) res.json(result)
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
  app.use('/api/video-encoder', requireInstalledModule(pool, 'video-encoder'))
  const encoder = mountVideoEncoder(app, pool, encoderOptions)

  // ===== Music Player Extension (/api/music/*) =====
  const devices = musicDevices(pool, musicProviders)
  app.use('/api/music', requireInstalledModule(pool, 'music-player'), (req, _res, next) => {
    devices.authorize(req, req.body?.sessionId)
    next()
  })
  app.param('sessionId', (req, _res, next, id) => {
    devices.authorize(req, id)
    next()
  })
  app.post('/api/music/folia-model/:name', async (req, res) => {
    const path = await foliaModel(req.params.name)
    if (!res.destroyed) res.type('application/octet-stream').sendFile(path)
  })
  app.post('/api/music/source/restore', async (req, res) => {
    res.json(await devices.restore(req))
  })
  app.get('/api/music/search', async (req, res) => {
    res.json(await searchMusic(req.query.term))
  })
  app.post('/api/music/navidrome/session', async (req, res) => {
    res.json(await connectNavidrome(req.body || {}))
  })
  app.post('/api/music/navidrome/search', async (req, res) => {
    res.json(await searchNavidrome(req.body?.sessionId, req.body?.query))
  })
  app.get('/api/music/navidrome/session/:sessionId', async (req, res) => {
    res.json(sessionInfo(req.params.sessionId))
  })
  app.get('/api/music/navidrome/stream/:sessionId/:songId', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    await navidromeStream(req.params.sessionId, req.params.songId, req, res)
  })
  app.get('/api/music/navidrome/cover/:sessionId/:coverId', async (req, res) => {
    await navidromeCover(req.params.sessionId, req.params.coverId, res)
  })
  app.post('/api/music/navidrome/lyrics', async (req, res) => {
    res.json(await navidromeLyrics(req.body?.sessionId, req.body?.songId))
  })
  app.post('/api/music/source/session', async (req, res) => {
    res.json(await devices.finish(req, res, await connectGateway(req.body || {})))
  })
  app.post('/api/music/source/qr/start', async (req, res) => {
    const controller = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) controller.abort()
    })
    const result = await startGatewayQrLogin(req.body || {}, { musicProviders, signal: controller.signal })
    if (controller.signal.aborted) return cancelQrLogin(result.loginSessionId)
    res.set('Cache-Control', 'no-store').json(result)
  })
  app.post('/api/music/source/qr/poll', async (req, res) => {
    const result = await pollGatewayQrLogin(req.body?.loginSessionId)
    res.json(result.status === 'success' ? await devices.finish(req, res, result) : result)
  })
  app.post('/api/music/source/qr/cancel', (req, res) => {
    cancelQrLogin(req.body?.loginSessionId)
    res.sendStatus(204)
  })
  app.post('/api/music/source/disconnect', async (req, res) => {
    await devices.disconnect(req, res)
    res.sendStatus(204)
  })
  app.post('/api/music/source/status', (req, res) => {
    res.set('Cache-Control', 'no-store').json(sessionInfo(req.body?.sessionId))
  })
  for (const action of ['playlists', 'playlist', 'playlist/import', 'playlist/remove', 'library']) {
    app.post('/api/music/source/' + action, async (req, res) => {
      const controller = new AbortController()
      res.once('close', () => {
        if (!res.writableFinished) controller.abort()
      })
      const result = await musicLibrary(pool, action, req.body || {}, controller.signal)
      if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(result)
    })
  }
  app.get('/api/music/source/playlist-cover/:sessionId/:playlistId', async (req, res) => {
    await sourceCover(req.params.sessionId, req.params.playlistId, res, { playlist: true })
  })
  app.post('/api/music/source/search', async (req, res) => {
    res.json(await searchGateway(req.body?.sessionId, req.body?.query))
  })
  app.get('/api/music/source/stream/:sessionId/:trackId', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    await streamSource(req.params.sessionId, req.params.trackId, req, res, { fetchImpl: musicStreamFetch })
  })
  app.post('/api/music/source/playback', (req, res) => {
    const { sessionId, trackId, play } = req.body || {}
    res.set('Cache-Control', 'private, no-store').json(sourcePlaybackInfo(sessionId, trackId, play))
  })
  app.get('/api/music/source/cover/:sessionId/:trackId', async (req, res) => {
    await sourceCover(req.params.sessionId, req.params.trackId, res)
  })
  app.post('/api/music/source/lyrics', async (req, res) => {
    res.json(await getGatewayLyrics(req.body?.sessionId, req.body?.trackId))
  })
  app.post('/api/music/theme', async (req, res) => {
    const input = {
      title: String(req.body?.title || '').slice(0, 160),
      artist: String(req.body?.artist || '').slice(0, 160),
      category: String(req.body?.category || '').slice(0, 100),
    }
    try {
      const selection = await settings.resolve()
      const generated = await runAgentStep(
        musicThemeSchema,
        '为音乐播放器生成一组受控视觉设计令牌。只返回 JSON。不要输出 CSS、JS、URL 或歌词正文。根据 title、artist、category 选择低饱和、适合长时间聆听的渐变色，orbMotion 只能是 slow-drift、breathing、orbit，grain 只能是 soft、clear。',
        input,
        selection,
        [],
        AbortSignal.timeout(5000),
      )
      return res.json(generated)
    } catch {
      return res.json(fallbackTheme(input))
    }
  })
  app.post('/api/music/lyrics/match', async (req, res) => {
    res.json(await matchLyrics(req.body || {}))
  })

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
  // Kept as a private compatibility surface for existing automation clients.
  // The renderer never opens this PTY API. New graphical native conversations
  // use the structured routes mounted below.
  const nativeTTY = nativeSessions(pool, settings)
  app.locals.closeAgents = () => {
    const musicClosed = closeMusicSessions()
    workAgent.close()
    voiceWorker.close()
    precision.close()
    fireRed.close()
    return Promise.all([
      musicClosed,
      native.close(),
      nativeTTY.close(),
      mediaQueue.close(),
      encoder.close(),
      transcripts.close(),
      closePreviews(),
    ])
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
  app.post('/api/agent/native/start', async (req, res) => res.json(await nativeTTY.start(req.body)))
  for (const action of ['read', 'input', 'resize', 'close'])
    app.post('/api/agent/native/' + action, async (req, res) =>
      res.json(await nativeTTY.perform(action, req.body)),
    )
  const native = mountNativeChat(app, pool, settings)
  app.post('/api/agent/status', (req, res) => res.json(workAgent.status(req.body)))
  app.post('/api/agent/decision', (req, res) => res.json(workAgent.decide(req.body)))
  app.post('/api/agent/cancel', (req, res) => res.json(workAgent.cancel(req.body)))
  app.post('/api/chat', async (req, res) => {
    const payload = await readChat(req)
    const text = typeof payload.text === 'string' ? payload.text.trim() : ''
    const hasFiles = !!(payload.files.length || payload.reuseFrom)
    const localOnly =
      payload.channel === 'text' &&
      !payload.focusId &&
      ((!payload.noteId && noteWriteIntent(text, hasFiles)?.copy) ||
        (!hasFiles &&
          ((!payload.noteId && localLookup(text)) ||
            ['find', 'read'].includes(noteIntent(text, payload.noteId, payload.agentMode)?.kind))))
    const selection = localOnly ? await defaults(pool) : await settings.resolve(payload.selection)
    res.json(await chat(pool, { ...payload, selection }, model, clock?.(), workAgent))
  })
  app.post('/api/note-proposal', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await noteProposalBody(pool, req.body?.id))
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
  app.use(clientAssets(clientRoot))
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err)
    if (!err.status && !(err instanceof CodexError)) console.error(err.code || err.name)
    res.status(err.status || 500).json({
      error: err.status || err instanceof CodexError ? err.message : '本机服务暂时不可用，请稍后重试。',
    })
  })
  return app
}
