import { z } from 'zod'
import { validateChannelIds } from './notification-targets.mjs'
import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import { check, one, tx } from './db.mjs'
import { appUrl, notify as macosNotify } from './notify.mjs'
import { deliverToChannel } from './notification-senders.mjs'
import {
  BUILTIN_MACOS_CHANNEL_ID,
  PROVIDER_MAP,
  SCENARIO_IDS,
  SCENARIO_MAP,
  deriveAccountSummary,
  fieldRequired,
  fieldVisible,
  isInQuietHours,
  isSecretField,
  maskSecretValue,
} from '../shared/notification-channels.mjs'

const zone = 'Asia/Shanghai'

function sanitizeConfigForClient(providerId, rawConfig = {}) {
  const spec = PROVIDER_MAP[providerId]
  const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {}
  const publicConfig = {}
  const maskedSecrets = {}
  const hasSecrets = {}
  if (!spec) return { config: publicConfig, maskedSecrets, hasSecrets }

  for (const f of spec.fields) {
    const val = cfg[f.key]
    if (isSecretField(f)) {
      const present = Boolean(val && String(val).trim())
      hasSecrets[f.key] = present
      maskedSecrets[f.key] = present ? maskSecretValue(val, f.type === 'secret_url') : ''
    } else if (val !== undefined) {
      publicConfig[f.key] = val
    } else if (f.defaultValue !== undefined) {
      publicConfig[f.key] = f.defaultValue
    }
  }
  return { config: publicConfig, maskedSecrets, hasSecrets }
}

function formatChannelRow(row) {
  const { config, maskedSecrets, hasSecrets } = sanitizeConfigForClient(row.provider, row.config)
  return {
    id: row.id,
    revision: row.revision,
    name: row.name,
    provider: row.provider,
    enabled: Boolean(row.enabled),
    isBuiltin: Boolean(row.isBuiltin),
    accountLabel: row.accountLabel || deriveAccountSummary(row.provider, row.config),
    personaTag: row.personaTag || '',
    personId: row.personId || null,
    bypassQuietHours: Boolean(row.bypassQuietHours),
    config,
    maskedSecrets,
    hasSecrets,
    lastTestAt: row.lastTestAt || null,
    lastTestStatus: row.lastTestStatus || null,
    lastTestError: row.lastTestError || null,
    ordinal: Number(row.ordinal || 0),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function validateAndMergeConfig(providerId, incoming = {}, existing = {}) {
  const spec = PROVIDER_MAP[providerId]
  check(Object.hasOwn(PROVIDER_MAP, providerId), '不支持的通知通道类型。')
  check(incoming && typeof incoming === 'object' && !Array.isArray(incoming), '请检查通道配置。')
  const merged = {}
  const src = incoming && typeof incoming === 'object' ? incoming : {}
  const prev = existing && typeof existing === 'object' ? existing : {}

  for (const f of spec.fields) {
    let val = src[f.key]
    check(val == null || ['string', 'number', 'boolean'].includes(typeof val), '请检查通道配置内容。')
    if (isSecretField(f)) {
      if (val === undefined || val === null || String(val).trim() === '') {
        val = prev[f.key] ?? ''
      } else {
        val = String(val).trim()
      }
    } else if (f.type === 'number') {
      if (val === undefined || val === null || val === '') {
        val = prev[f.key] ?? f.defaultValue ?? ''
      } else {
        val = Number(val)
        check(Number.isInteger(val) && val > 0 && val <= 65535, `${f.label}必须是有效端口号。`)
      }
    } else if (f.type === 'boolean') {
      check(val === undefined || typeof val === 'boolean', f.label + '选项无效。')
      val = val === undefined ? (prev[f.key] ?? Boolean(f.defaultValue)) : val
    } else {
      val = val === undefined ? (prev[f.key] ?? f.defaultValue ?? '') : String(val).trim()
    }
    merged[f.key] = val
  }

  // Optional internal apiBase override (used for self-hosted gateways or local tests)
  if (typeof src.apiBase === 'string' && src.apiBase.trim()) {
    merged.apiBase = src.apiBase.trim()
  } else if (prev.apiBase) {
    merged.apiBase = prev.apiBase
  }

  for (const f of spec.fields) {
    if (!fieldVisible(f, merged)) continue
    if (f.type === 'select' && merged[f.key])
      check(
        f.options.some((o) => o.value === merged[f.key]),
        f.label + '选项无效。',
      )
    if (fieldRequired(f, merged)) {
      const v = merged[f.key]
      check(v !== undefined && v !== null && String(v).trim() !== '', `请填写「${f.label}」。`)
    }
    if ((f.type === 'secret_url' || f.key === 'url' || f.key === 'serverUrl') && merged[f.key]) {
      let parsed
      try {
        parsed = new URL(String(merged[f.key]))
      } catch {
        check(false, `「${f.label}」不是合法的网址。`)
      }
      check(['http:', 'https:'].includes(parsed.protocol), `「${f.label}」仅支持 http 或 https 网址。`)
    }
  }
  if (providerId === 'custom_webhook') {
    const { authHeaderName, authHeaderValue } = merged
    check(!authHeaderName || /^[a-z0-9!#$%&'*+.^_|~-]+$/i.test(authHeaderName), '认证 Header 名称无效。')
    check(
      !authHeaderValue || (authHeaderName && !/[\r\n]/.test(authHeaderValue)),
      '请检查认证 Header 名称和值。',
    )
  }
  return merged
}

function safeChannelError(channel, error) {
  let message = String(error?.message || '通知发送失败。')
  for (const f of PROVIDER_MAP[channel.provider]?.fields || []) {
    const value = channel.config?.[f.key]
    if (!isSecretField(f) || !value) continue
    const sensitive = [value, encodeURIComponent(value)]
    if (f.type === 'secret_url' && URL.canParse(value)) {
      const url = new URL(value)
      sensitive.push(url.pathname + url.search, ...url.pathname.split('/'), ...url.searchParams.values())
    }
    if (/^Bearer /i.test(value)) sensitive.push(value.slice(7))
    for (const part of sensitive)
      if (part && (part === value || part.length > 3)) message = message.replaceAll(part, '[已隐藏]')
  }
  return message.slice(0, 500)
}

export async function notificationSettings(db) {
  const settingsRow = await one(
    db,
    'SELECT *, "updatedAt"::text AS revision FROM notification_settings WHERE singleton=true',
  )
  return {
    revision: settingsRow?.revision,
    quietHoursEnabled: Boolean(settingsRow?.quietHoursEnabled),
    quietStart: settingsRow?.quietStart || '22:30',
    quietEnd: settingsRow?.quietEnd || '08:00',
  }
}

export async function notificationHubState(db) {
  const { rows: chanRows } = await db.query(
    'SELECT *, "updatedAt"::text AS revision FROM notification_channels ORDER BY "isBuiltin" DESC, ordinal ASC, "createdAt" ASC',
  )
  const { rows: routeRows } = await db.query(
    'SELECT *, "updatedAt"::text AS revision FROM notification_routes ORDER BY scenario ASC',
  )
  const settings = await notificationSettings(db)
  const { rows: delivRows } = await db.query(
    'SELECT * FROM notification_deliveries ORDER BY "createdAt" DESC LIMIT 60',
  )

  const channels = chanRows.map(formatChannelRow)
  const routeMap = new Map(routeRows.map((r) => [r.scenario, r]))
  const routes = SCENARIO_IDS.map((sc) => {
    const r = routeMap.get(sc)
    return {
      scenario: sc,
      enabled: r ? Boolean(r.enabled) : true,
      channelIds: Array.isArray(r?.channelIds) ? r.channelIds : [BUILTIN_MACOS_CHANNEL_ID],
      updatedAt: r?.updatedAt || null,
      revision: r?.revision,
    }
  })

  return { channels, routes, settings, deliveries: delivRows }
}

export async function manageNotificationChannel(db, body = {}) {
  check(body && typeof body === 'object' && !Array.isArray(body), '通知通道配置无效。')
  for (const flag of ['enabled', 'bypassQuietHours'])
    check(body[flag] === undefined || typeof body[flag] === 'boolean', '启用和免打扰选项应为布尔值。')
  check(!body.personId || z.uuid().safeParse(body.personId).success, '联系人编号无效。')
  check(
    body.attachScenarios === undefined ||
      (Array.isArray(body.attachScenarios) && body.attachScenarios.every((sc) => SCENARIO_IDS.includes(sc))),
    '通知场景无效。',
  )
  const op = String(body.op || '').trim()
  check(['create', 'update', 'toggle', 'delete'].includes(op), '通知通道操作类型无效。')

  if (op === 'create') {
    const provider = String(body.provider || '').trim()
    const spec = PROVIDER_MAP[provider]
    check(Object.hasOwn(PROVIDER_MAP, provider) && !spec.builtinOnly, '请选择有效的外部通知通道类型。')
    const name = String(body.name || '').trim()
    check(name.length >= 1 && name.length <= 80, '通道名称需为 1–80 个字符。')
    const personaTag = String(body.personaTag || '')
      .trim()
      .slice(0, 60)
    const personId = body.personId || null
    if (personId) {
      const p = await one(db, 'SELECT id FROM people WHERE id=$1 AND "deletedAt" IS NULL', [personId])
      check(p, '关联的人脉联系人不存在。')
    }
    const config = validateAndMergeConfig(provider, body.config, {})
    const accountLabel =
      String(body.accountLabel || '')
        .trim()
        .slice(0, 160) || deriveAccountSummary(provider, config)
    const id = randomUUID()
    const maxOrd =
      (await one(db, 'SELECT COALESCE(MAX(ordinal), 0)::int AS m FROM notification_channels'))?.m || 0
    const row = await one(
      db,
      `INSERT INTO notification_channels(
         id, name, provider, enabled, "isBuiltin", "accountLabel", "personaTag", "personId",
         "bypassQuietHours", config, ordinal
       ) VALUES ($1,$2,$3,$4,false,$5,$6,$7,$8,$9,$10) RETURNING *, "updatedAt"::text AS revision`,
      [
        id,
        name,
        provider,
        body.enabled !== false,
        accountLabel,
        personaTag,
        personId,
        Boolean(body.bypassQuietHours),
        JSON.stringify(config),
        maxOrd + 1,
      ],
    )
    // Optional: immediately attach this new channel to selected scenarios on creation
    if (Array.isArray(body.attachScenarios) && body.attachScenarios.length) {
      for (const sc of body.attachScenarios) {
        if (!SCENARIO_MAP[sc]) continue
        await db.query(
          `UPDATE notification_routes
           SET "channelIds" = CASE WHEN $2 = ANY("channelIds") THEN "channelIds" ELSE array_append("channelIds", $2) END,
               "updatedAt" = now()
           WHERE scenario = $1`,
          [sc, id],
        )
      }
    }
    return { channel: formatChannelRow(row), hub: await notificationHubState(db) }
  }

  const id = String(body.id || '').trim()
  check(id, '缺少通知通道编号。')
  const existing = await one(
    db,
    'SELECT *, "updatedAt"::text AS revision FROM notification_channels WHERE id=$1',
    [id],
  )
  check(existing, '未找到该通知通道。', 404)
  check(body.revision === undefined || body.revision === existing.revision, '通道已修改，请刷新后核对。', 409)

  if (op === 'toggle') {
    const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : !existing.enabled
    const row = await one(
      db,
      'UPDATE notification_channels SET enabled=$2, "updatedAt"=now() WHERE id=$1 RETURNING *, "updatedAt"::text AS revision',
      [id, nextEnabled],
    )
    return { channel: formatChannelRow(row), hub: await notificationHubState(db) }
  }

  if (op === 'delete') {
    check(!existing.isBuiltin, '内置 macOS 通知通道不能删除，可停用或在场景路由中取消勾选。')
    await db.query(
      `UPDATE notification_routes SET "channelIds" = array_remove("channelIds", $1), "updatedAt"=now() WHERE $1=ANY("channelIds")`,
      [id],
    )
    await db.query(
      `UPDATE automations SET "channelIds"=array_remove("channelIds", $1), version=version+1, "updatedAt"=now() WHERE $1=ANY("channelIds")`,
      [id],
    )
    await db.query(
      `UPDATE tasks SET "notifyChannelIds"=array_remove("notifyChannelIds", $1), version=version+1, "updatedAt"=now() WHERE $1=ANY("notifyChannelIds")`,
      [id],
    )
    await db.query(
      `UPDATE task_series SET template=jsonb_set(template, '{notifyChannelIds}', (template->'notifyChannelIds') - $1::text),
        version=version+1 WHERE (template->'notifyChannelIds') ? $1`,
      [id],
    )
    await db.query('DELETE FROM notification_channels WHERE id=$1', [id])
    return { deletedId: id, hub: await notificationHubState(db) }
  }

  // update
  const name = body.name !== undefined ? String(body.name).trim() : existing.name
  check(name.length >= 1 && name.length <= 80, '通道名称需为 1–80 个字符。')
  const personaTag =
    body.personaTag !== undefined ? String(body.personaTag).trim().slice(0, 60) : existing.personaTag
  const personId = body.personId !== undefined ? body.personId || null : existing.personId
  if (personId) {
    const p = await one(db, 'SELECT id FROM people WHERE id=$1 AND "deletedAt" IS NULL', [personId])
    check(p, '关联的人脉联系人不存在。')
  }
  const config = existing.isBuiltin
    ? existing.config || {}
    : validateAndMergeConfig(existing.provider, body.config, existing.config || {})
  const accountLabel =
    body.accountLabel !== undefined && String(body.accountLabel).trim()
      ? String(body.accountLabel).trim().slice(0, 160)
      : existing.isBuiltin ||
          (body.accountLabel === undefined &&
            existing.accountLabel !== deriveAccountSummary(existing.provider, existing.config))
        ? existing.accountLabel
        : deriveAccountSummary(existing.provider, config)
  const enabled = body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled
  const bypassQuietHours =
    body.bypassQuietHours !== undefined ? Boolean(body.bypassQuietHours) : existing.bypassQuietHours

  const row = await one(
    db,
    `UPDATE notification_channels
     SET name=$2, enabled=$3, "accountLabel"=$4, "personaTag"=$5, "personId"=$6,
         "bypassQuietHours"=$7, config=$8, "updatedAt"=now(),
         "lastTestStatus"=CASE WHEN config=$8 THEN "lastTestStatus" END,
         "lastTestAt"=CASE WHEN config=$8 THEN "lastTestAt" END,
         "lastTestError"=CASE WHEN config=$8 THEN "lastTestError" END
     WHERE id=$1 RETURNING *, "updatedAt"::text AS revision`,
    [id, name, enabled, accountLabel, personaTag, personId, bypassQuietHours, JSON.stringify(config)],
  )
  return { channel: formatChannelRow(row), hub: await notificationHubState(db) }
}

export async function updateNotificationRoutes(db, body = {}) {
  check(body && typeof body === 'object', '通知路由参数无效。')
  const list = Array.isArray(body.routes) ? body.routes : body.scenario ? [body] : []
  check(list.length > 0, '请提供要更新的场景路由规则。')

  const seen = new Set()
  for (const item of list) {
    check(item && typeof item === 'object' && !Array.isArray(item), '通知场景配置无效。')
    const scenario = String(item.scenario || '').trim()
    check(SCENARIO_IDS.includes(scenario) && !seen.has(scenario), '通知场景无效或重复。')
    seen.add(scenario)
    check(item.enabled === undefined || typeof item.enabled === 'boolean', '静音选项无效。')
    const current = await one(
      db,
      'SELECT *, "updatedAt"::text AS revision FROM notification_routes WHERE scenario=$1',
      [scenario],
    )
    check(
      item.revision === undefined || item.revision === current?.revision,
      '场景路由已更新，请重新核对。',
      409,
    )
    const enabled = item.enabled ?? current?.enabled ?? true
    check(item.channelIds === undefined || Array.isArray(item.channelIds), '通知通道列表无效。')
    const cleanIds = await validateChannelIds(db, item.channelIds ?? current?.channelIds ?? [])
    await db.query(
      `INSERT INTO notification_routes(scenario, enabled, "channelIds", "updatedAt")
       VALUES ($1, $2, $3, now())
       ON CONFLICT (scenario) DO UPDATE
       SET enabled=$2, "channelIds"=$3, "updatedAt"=now()`,
      [scenario, enabled, cleanIds],
    )
  }
  return notificationHubState(db)
}

export async function updateNotificationSettings(db, body = {}) {
  check(
    body && (body.quietHoursEnabled === undefined || typeof body.quietHoursEnabled === 'boolean'),
    '免打扰开关无效。',
  )
  const prev = await one(
    db,
    'SELECT *, "updatedAt"::text AS revision FROM notification_settings WHERE singleton=true',
  )
  check(
    body.revision === undefined || body.revision === prev?.revision,
    '免打扰设置已变更，请重新核对时间。',
    409,
  )
  const quietHoursEnabled =
    body.quietHoursEnabled !== undefined ? Boolean(body.quietHoursEnabled) : Boolean(prev?.quietHoursEnabled)
  const quietStart =
    body.quietStart !== undefined ? String(body.quietStart).trim() : prev?.quietStart || '22:30'
  const quietEnd = body.quietEnd !== undefined ? String(body.quietEnd).trim() : prev?.quietEnd || '08:00'
  const hhmmRe = /^([01]\d|2[0-3]):[0-5]\d$/
  check(hhmmRe.test(quietStart) && hhmmRe.test(quietEnd), '免打扰时间格式须为 HH:mm（如 22:30）。')
  await db.query(
    `UPDATE notification_settings
     SET "quietHoursEnabled"=$1, "quietStart"=$2, "quietEnd"=$3, "updatedAt"=now()
     WHERE singleton=true`,
    [quietHoursEnabled, quietStart, quietEnd],
  )
  return notificationHubState(db)
}

export async function clearNotificationDeliveries(db) {
  await db.query('DELETE FROM notification_deliveries')
  return notificationHubState(db)
}

async function recordDelivery(pool, entry) {
  try {
    await pool.query(
      `INSERT INTO notification_deliveries(
         "eventId", scenario, "channelId", "channelName", provider, title, body, status, error, "latencyMs"
       ) VALUES ($1,$2,(SELECT id FROM notification_channels WHERE id=$3),$4,$5,$6,$7,$8,$9,$10)`,
      [
        String(entry.eventId || ''),
        String(entry.scenario || 'manual'),
        entry.channelId || null,
        String(entry.channelName || ''),
        String(entry.provider || ''),
        String(entry.title || '').slice(0, 300),
        String(entry.body || '').slice(0, 1200),
        entry.status,
        entry.error ? String(entry.error).slice(0, 600) : null,
        Math.max(0, Math.round(entry.latencyMs || 0)),
      ],
    )
  } catch (err) {
    console.error('写入通知投递日志失败', err.code || err.message)
  }
}

export async function testNotificationChannel(pool, channelId, opts = {}) {
  const row = await one(
    pool,
    'SELECT *, "updatedAt"::text AS revision FROM notification_channels WHERE id=$1',
    [channelId],
  )
  check(row, '未找到该通知通道。', 404)
  check(
    opts.revision === undefined || opts.revision === row.revision,
    '通道已修改，请刷新后确认接收者再测试。',
    409,
  )
  const started = Date.now()
  const title = opts.title || `测试通知 · ${row.name}`
  const body =
    opts.body ||
    `这是一条来自 Soul Stack 多通道通知中心的测试消息（通道：${row.name}），看到此消息说明绑定已生效。`
  const msg = {
    id: `test.${row.id}.${Date.now()}`,
    scenario: opts.scenario || 'manual',
    title,
    body,
    url: appUrl('notifications'),
  }
  let status = 'sent',
    error = null,
    detail = ''
  try {
    const res = await deliverToChannel(row, msg, opts)
    detail = res.detail || '测试消息已发送'
  } catch (err) {
    status = err.deliveryUnknown ? 'unknown' : 'failed'
    error = safeChannelError(row, err)
  }
  const latencyMs = Date.now() - started
  const ok = status === 'sent'
  // A test confirms only the exact endpoint that received the request. Keep the log even if it changed.
  return tx(pool, async (db) => {
    const result = await db.query(
      `UPDATE notification_channels SET "lastTestAt"=now(), "lastTestStatus"=$2, "lastTestError"=$3
       WHERE id=$1 AND "updatedAt"=$4::timestamptz`,
      [row.id, ok ? 'ok' : 'error', error, row.revision],
    )
    await recordDelivery(db, {
      eventId: msg.id,
      scenario: msg.scenario,
      channelId: row.id,
      channelName: row.name,
      provider: row.provider,
      title,
      body,
      status,
      error,
      latencyMs,
    })
    return {
      ok,
      status,
      stale: result.rowCount === 0,
      ...(ok ? { detail } : { error }),
      latencyMs,
      hub: await notificationHubState(db),
    }
  })
}

export async function testNotificationRoute(pool, scenario, opts = {}) {
  const sc = SCENARIO_MAP[scenario]
  check(SCENARIO_IDS.includes(scenario), `不支持的通知场景：${scenario}`)
  const dispatch = createNotificationDispatcher(pool, opts)
  const id = `route-test.${scenario}.${Date.now()}`
  try {
    const result = await dispatch({
      id,
      scenario,
      title: sc.sampleTitle,
      body: sc.sampleBody,
      url: appUrl('notifications'),
      ignoreQuietHours: true,
    })
    return {
      ok: true,
      ...result,
      hub: await tx(pool, (db) => notificationHubState(db), false),
    }
  } catch (err) {
    return {
      ok: false,
      error: err.message || '场景测试发送失败。',
      hub: await tx(pool, (db) => notificationHubState(db), false),
    }
  }
}

/**
 * Creates a multi-channel dispatcher compatible with Soul Stack's worker & automation `send(payload)` contract.
 */
export function createNotificationDispatcher(
  pool,
  { macosSend = macosNotify, fetchImpl = fetch, smtpSend = null } = {},
) {
  return async function dispatch({
    id,
    title,
    body,
    url,
    scenario = 'task',
    channelIds = null,
    now = new Date(),
    ignoreQuietHours = false,
  }) {
    // null follows the scenario. An empty override has lost its last recipient.
    // Never route that private message to a different audience.
    check(SCENARIO_IDS.includes(scenario), '通知场景无效。')
    check(channelIds === null || Array.isArray(channelIds), '收件通道无效。')
    const hasExplicitOverride = Array.isArray(channelIds)
    const [allChans, routeRow, settingsRow] = await tx(
      pool,
      async (db) => [
        (await db.query('SELECT * FROM notification_channels')).rows,
        await one(db, 'SELECT * FROM notification_routes WHERE scenario=$1', [scenario]),
        await one(
          db,
          'SELECT *, "updatedAt"::text AS revision FROM notification_settings WHERE singleton=true',
        ),
      ],
      false,
    )

    const chanById = new Map(allChans.map((c) => [c.id, c]))
    let targetIds = []
    if (routeRow && !routeRow.enabled) {
      return { delivered: false, skipped: true, reason: 'scenario_disabled', results: [] }
    }
    if (hasExplicitOverride) {
      targetIds = [...new Set(channelIds)]
    } else if (routeRow) {
      targetIds = Array.isArray(routeRow.channelIds) ? routeRow.channelIds : []
    } else {
      targetIds = [BUILTIN_MACOS_CHANNEL_ID]
    }

    const targets = targetIds.map((cid) => chanById.get(cid)).filter((c) => c && c.enabled)
    if (!targets.length) {
      return { delivered: false, skipped: true, reason: 'no_enabled_channels', results: [] }
    }

    const nowDt =
      now instanceof Date ? DateTime.fromJSDate(now, { zone }) : DateTime.fromISO(String(now), { zone })
    const hhmm = nowDt.toFormat('HH:mm')
    const inQuiet =
      !ignoreQuietHours &&
      Boolean(settingsRow?.quietHoursEnabled) &&
      isInQuietHours(hhmm, settingsRow?.quietStart || '22:30', settingsRow?.quietEnd || '08:00')

    const results = await Promise.all(
      targets.map(async (ch) => {
        if (inQuiet && !ch.bypassQuietHours) {
          await recordDelivery(pool, {
            eventId: id,
            scenario,
            channelId: ch.id,
            channelName: ch.name,
            provider: ch.provider,
            title,
            body,
            status: 'skipped_quiet',
            error: `当前处于免打扰时段 (${settingsRow.quietStart}–${settingsRow.quietEnd})`,
            latencyMs: 0,
          })
          return { channelId: ch.id, channelName: ch.name, status: 'skipped_quiet' }
        }

        const started = Date.now()
        try {
          const res = await deliverToChannel(
            ch,
            { id, title, body, url, scenario },
            { macosSend, fetchImpl, smtpSend },
          )
          const latencyMs = Date.now() - started
          await recordDelivery(pool, {
            eventId: id,
            scenario,
            channelId: ch.id,
            channelName: ch.name,
            provider: ch.provider,
            title,
            body,
            status: 'sent',
            latencyMs,
          })
          return { channelId: ch.id, channelName: ch.name, status: 'sent', detail: res.detail, latencyMs }
        } catch (err) {
          const latencyMs = Date.now() - started
          const status = err.deliveryUnknown ? 'unknown' : 'failed'
          await recordDelivery(pool, {
            eventId: id,
            scenario,
            channelId: ch.id,
            channelName: ch.name,
            provider: ch.provider,
            title,
            body,
            status,
            error: safeChannelError(ch, err),
            latencyMs,
          })
          return {
            channelId: ch.id,
            channelName: ch.name,
            status,
            error: safeChannelError(ch, err),
            deliveryUnknown: Boolean(err.deliveryUnknown),
            latencyMs,
          }
        }
      }),
    )

    const sentCount = results.filter((r) => r.status === 'sent').length
    const skippedCount = results.filter((r) => r.status === 'skipped_quiet').length
    const failed = results.filter((r) => r.status === 'failed' || r.status === 'unknown')

    if (sentCount > 0) {
      return { delivered: true, sentCount, failedCount: failed.length, results }
    }
    if (skippedCount === results.length) {
      return { delivered: false, skipped: true, reason: 'quiet_hours', results }
    }

    const summary = failed.map((f) => `${f.channelName}：${f.error}`).join('；')
    const anyUnknown = failed.some((f) => f.deliveryUnknown)
    throw Object.assign(new Error(summary || '所有通知通道均发送失败。'), {
      deliveryUnknown: anyUnknown,
      results,
    })
  }
}
