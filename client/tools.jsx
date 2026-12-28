import { LiquidTabs } from './liquid'
import { TemporalField } from './temporal-field'
import React, { useEffect, useMemo, useState } from 'react'
import {
  CalendarCheck2,
  DatabaseBackup,
  Download,
  HardDrive,
  Laptop,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Copy,
  Check,
  ShieldAlert,
} from 'lucide-react'
import { listYearHolidays, PREVIEW_YEARS, VERIFIED_YEARS } from '../shared/holidays.mjs'
import { Busy, api, formatDate, useStack } from './common'
import { Modal } from './page-shell'
import './tools.css'

function formatBytes(n) {
  const bytes = Number(n || 0)
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
}

async function triggerPostExport(format, toast) {
  const res = await fetch('/api/export/' + format, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: '{}',
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.error || '导出失败')
  }
  const cd = res.headers.get('Content-Disposition') || ''
  const match = cd.match(/filename="([^"]+)"/)
  const filename = match ? match[1] : `soul-stack-${format}`
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  toast?.(`已导出 ${filename}`)
}

function HolidaysTab() {
  const { data, refresh, toast } = useStack()
  const holidays = data.holidays || { enabled: true, overrides: [] }
  const currentYear = Number((data.today || '2026-01-01').slice(0, 4))
  const [year, setYear] = useState(currentYear)
  const [date, setDate] = useState('')
  const [kind, setKind] = useState('holiday')
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)

  const list = useMemo(() => listYearHolidays(year, holidays), [year, holidays])
  const years = useMemo(
    () =>
      [
        ...new Set([
          ...VERIFIED_YEARS,
          ...PREVIEW_YEARS,
          currentYear,
          year,
          ...(holidays.overrides || []).map((entry) => Number(entry.date.slice(0, 4))),
        ]),
      ].sort((a, b) => a - b),
    [currentYear, year, holidays.overrides],
  )
  const isVerified = VERIFIED_YEARS.includes(year)
  const isPreview = PREVIEW_YEARS.includes(year)

  async function toggleEnabled(next) {
    setSaving(true)
    try {
      const res = await api('holidays', { version: holidays.version, op: 'toggle', enabled: next })
      await refresh()
      const r = res.recalculated
      toast(
        (next ? '已开启中国法定节假日与调休感知' : '已关闭内置法定节假日感知') +
          (r?.updatedSeries || r?.updatedAutomations
            ? `（已重算 ${r.updatedSeries} 条重复系列、${r.updatedAutomations} 条定时任务）`
            : ''),
      )
    } catch (e) {
      if (e.status === 409) await refresh()
      toast(e.message)
    } finally {
      setSaving(false)
    }
  }

  async function addOverride(e) {
    e.preventDefault()
    if (!date) return
    setSaving(true)
    try {
      const res = await api('holidays', {
        version: holidays.version,
        op: 'upsert',
        date,
        kind,
        name: name.trim(),
      })
      await refresh()
      setDate('')
      setName('')
      const r = res.recalculated
      toast(
        `已保存 ${date} 覆盖规则` +
          (r?.updatedSeries || r?.updatedAutomations
            ? `（同步重算 ${r.updatedSeries} 条重复、${r.updatedAutomations} 条定时任务）`
            : ''),
      )
    } catch (e) {
      if (e.status === 409) await refresh()
      toast(e.message)
    } finally {
      setSaving(false)
    }
  }

  async function removeOverride(targetDate) {
    setSaving(true)
    try {
      await api('holidays', { version: holidays.version, op: 'remove', date: targetDate })
      await refresh()
      toast(`已移除 ${targetDate} 的自定义覆盖`)
    } catch (e) {
      if (e.status === 409) await refresh()
      toast(e.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="tools-section">
      <label className="tools-switch">
        <input
          type="checkbox"
          checked={holidays.enabled !== false}
          disabled={saving}
          onChange={(e) => toggleEnabled(e.target.checked)}
        />
        <span>
          <strong>启用中国法定节假日与调休感知</strong>
          <small>联动「中国法定工作日」重复待办、定时任务节假日跳过、偏好观察与日历「休/班」角标</small>
        </span>
      </label>

      <form className="tools-override-form" onSubmit={addOverride}>
        <TemporalField
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          required
          aria-label="覆盖日期"
        />
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="覆盖类型">
          <option value="holiday">休 · 设为假期</option>
          <option value="makeup">班 · 设为调休上班</option>
          <option value="normal">恢复普通工作日/周末</option>
        </select>
        <input
          type="text"
          maxLength={40}
          placeholder="节日或备注（可选，如 公司年假）"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="primary" type="submit" disabled={saving || !date}>
          <Plus size={14} />
          保存覆盖
        </button>
      </form>

      <div className="tools-year-bar">
        <div className="tools-year-tabs">
          {years.map((y) => (
            <button key={y} type="button" className={year === y ? 'active' : ''} onClick={() => setYear(y)}>
              {y} 年
            </button>
          ))}
        </div>
        <span className="meta">
          {isVerified
            ? '已对照国务院办公厅公告核验'
            : isPreview
              ? '法定基准日预览（不含臆测调休，可随时上方添加覆盖）'
              : '自定义年份'}
        </span>
      </div>

      <div className="tools-holiday-list">
        {list.map((item) => (
          <div key={item.date} className="tools-holiday-row">
            <span className="mono">{item.date}</span>
            <span
              className={
                'cal-hbadge ' +
                (item.kind === 'holiday' ? 'is-rest' : item.kind === 'makeup' ? 'is-work' : '')
              }
            >
              {item.kind === 'holiday' ? '休' : item.kind === 'makeup' ? '班' : '普通'}
            </span>
            <span className="truncate">{item.name || '—'}</span>
            {item.custom ? (
              <button
                type="button"
                className="link danger"
                disabled={saving}
                onClick={() => removeOverride(item.date)}
              >
                撤销覆盖
              </button>
            ) : (
              <span className="meta">内置</span>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function BackupsTab() {
  const { refresh, toast } = useStack()
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [restoreTarget, setRestoreTarget] = useState(null)
  const [confirmName, setConfirmName] = useState('')
  const [cfg, setCfg] = useState(null)

  async function load() {
    try {
      const res = await api('backups')
      setState(res)
      setCfg({
        enabled: res.config.enabled,
        schedule: res.config.schedule,
        hour: res.config.hour,
        weekday: res.config.weekday,
        keepCount: res.config.keepCount,
        directory: res.config.directory || '',
        includeAudio: res.config.includeAudio,
      })
    } catch (e) {
      toast(e.message)
    }
  }

  useEffect(() => {
    load()
  }, [])

  async function saveConfig(e) {
    e.preventDefault()
    if (!cfg || busy) return
    setBusy(true)
    try {
      await api('backups/config', {
        ...cfg,
        hour: Number(cfg.hour),
        weekday: Number(cfg.weekday),
        keepCount: Number(cfg.keepCount),
      })
      await load()
      toast('备份配置已保存')
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function runNow() {
    setBusy(true)
    try {
      const run = await api('backups/create', {})
      await load()
      toast(`备份完成：${run.filename}（${formatBytes(run.sizeBytes)}）`)
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function doRestore(e) {
    e.preventDefault()
    if (!restoreTarget || busy) return
    setBusy(true)
    try {
      const res = await api(`backups/${restoreTarget.id}/restore`, { confirmFilename: confirmName.trim() })
      setRestoreTarget(null)
      setConfirmName('')
      await refresh()
      await load()
      const warning = res.unavailableAudio
        ? `。有 ${res.unavailableAudio} 份录音缺失或损坏，请核对其他备份`
        : ''
      toast(`已从 ${res.restoredFilename} 恢复（恢复前已自动保存 ${res.preRestoreFilename}）${warning}`)
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function removeRun(run) {
    setBusy(true)
    try {
      await api(`backups/${run.id}/delete`, {})
      await load()
      toast('已删除备份记录与文件')
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (!state || !cfg) return <Busy />

  return (
    <div className="tools-section">
      <div className="tools-storage-grid">
        <div>
          <span>PostgreSQL 数据库</span>
          <strong>{formatBytes(state.storage.databaseBytes)}</strong>
        </div>
        <div>
          <span>业务附件</span>
          <strong>{formatBytes(state.storage.attachmentsBytes)}</strong>
        </div>
        <div>
          <span>会议音频</span>
          <strong>{formatBytes(state.storage.meetingAudioBytes)}</strong>
        </div>
        <div>
          <span>备份目录</span>
          <strong>{formatBytes(state.storage.backupsBytes)}</strong>
        </div>
      </div>

      <div className="tools-export-box">
        <div className="tools-box-head">
          <strong>可读数据导出（自动脱敏凭据与 Token）</strong>
          <span className="meta">支持 Obsidian / Excel / JSON 迁移</span>
        </div>
        <div className="tools-export-btns">
          {[
            ['json', 'JSON 全量快照'],
            ['markdown', 'Markdown 知识包'],
            ['tasks-csv', '待办 CSV'],
            ['people-csv', '人脉 CSV'],
          ].map(([fmt, label]) => (
            <button
              key={fmt}
              type="button"
              className="outline"
              onClick={() => triggerPostExport(fmt, toast).catch((e) => toast(e.message))}
            >
              <Download size={14} />
              {label}
            </button>
          ))}
        </div>
      </div>

      <form className="tools-backup-form" onSubmit={saveConfig}>
        <div className="tools-box-head">
          <strong>本机定时自动备份（.tar.gz + SHA-256 校验）</strong>
          <button type="button" className="primary" disabled={busy} onClick={runNow}>
            <DatabaseBackup size={14} />
            {busy ? '处理中…' : '立即备份'}
          </button>
        </div>

        <label className="tools-switch compact">
          <input
            type="checkbox"
            checked={cfg.enabled}
            onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })}
          />
          <span>开启后台定时自动备份（仅清理超额自动备份，永不删除手动与恢复前快照）</span>
        </label>

        <div className="tools-grid-3">
          <label>
            频率
            <select value={cfg.schedule} onChange={(e) => setCfg({ ...cfg, schedule: e.target.value })}>
              <option value="daily">每天</option>
              <option value="weekly">每周</option>
            </select>
          </label>
          <label>
            北京时间（时）
            <input
              type="number"
              min="0"
              max="23"
              value={cfg.hour}
              onChange={(e) => setCfg({ ...cfg, hour: e.target.value })}
            />
          </label>
          <label>
            保留份数
            <input
              type="number"
              min="1"
              max="90"
              value={cfg.keepCount}
              onChange={(e) => setCfg({ ...cfg, keepCount: e.target.value })}
            />
          </label>
        </div>

        <label>
          备份存放目录（留空则使用默认路径：{state.config.resolvedDirectory}；可填 iCloud Drive 子目录）
          <input
            type="text"
            placeholder={state.config.resolvedDirectory}
            value={cfg.directory}
            onChange={(e) => setCfg({ ...cfg, directory: e.target.value })}
          />
        </label>

        <div className="tools-form-foot">
          <label className="tools-inline-check">
            <input
              type="checkbox"
              checked={cfg.includeAudio}
              onChange={(e) => setCfg({ ...cfg, includeAudio: e.target.checked })}
            />
            包含会议录音文件
          </label>
          <button type="submit" className="outline" disabled={busy}>
            保存设置
          </button>
        </div>
      </form>

      {restoreTarget && (
        <form className="tools-restore-confirm" onSubmit={doRestore}>
          <div className="tools-restore-warn">
            <ShieldAlert size={16} />
            <div>
              <strong>确认恢复备份「{restoreTarget.filename}」？</strong>
              <p>
                恢复前系统会先做影子库校验，并自动对当前数据打一份 <code>pre_restore</code>{' '}
                安全快照。请输入完整文件名以确认：
              </p>
            </div>
          </div>
          <input
            type="text"
            value={confirmName}
            onChange={(e) => setConfirmName(e.target.value)}
            placeholder={restoreTarget.filename}
          />
          <div className="actions">
            <button type="button" className="outline" onClick={() => setRestoreTarget(null)}>
              取消
            </button>
            <button
              type="submit"
              className="destruct"
              disabled={busy || confirmName.trim() !== restoreTarget.filename}
            >
              确认恢复
            </button>
          </div>
        </form>
      )}

      <div className="tools-runs">
        <div className="tools-box-head">
          <strong>备份与恢复记录（{state.runs.length}）</strong>
          <button type="button" className="link" onClick={load}>
            <RefreshCw size={13} /> 刷新
          </button>
        </div>
        {state.runs.map((r) => (
          <div key={r.id} className="tools-run-row">
            <div className="tools-run-main">
              <div className="tools-run-title">
                <span className={'tools-trigger ' + r.trigger}>
                  {{ manual: '手动', scheduled: '自动', pre_restore: '恢复前快照', restore: '已恢复' }[
                    r.trigger
                  ] || r.trigger}
                </span>
                <strong className="mono truncate">{r.filename}</strong>
              </div>
              <div className="meta">
                {formatDate(r.createdAt, true)} · {formatBytes(r.sizeBytes)}
                {r.sha256 && ` · SHA256 ${r.sha256.slice(0, 8)}`}
                {r.summary?.notePages > 0 && ' · ' + r.summary.notePages + ' 篇笔记'}
                {r.summary?.includeAudio === false && ' · 不含录音'}
                {r.summary?.missingAudio > 0 && ` · 缺少 ${r.summary.missingAudio} 份录音`}
                {r.summary?.damagedAudio > 0 &&
                  ` · ${r.summary.damagedAudio} 份录音损坏，恢复时将保留本机副本`}
                {r.status === 'failed' && ` · 失败：${r.error}`}
              </div>
            </div>
            <div className="row">
              {r.status === 'completed' && r.trigger !== 'restore' && (
                <button
                  type="button"
                  className="outline"
                  disabled={busy}
                  onClick={() => {
                    setRestoreTarget(r)
                    setConfirmName('')
                  }}
                >
                  <RotateCcw size={13} />
                  恢复
                </button>
              )}
              <button
                type="button"
                className="icon danger"
                title="删除备份"
                disabled={busy}
                onClick={() => removeRun(r)}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ))}
        {!state.runs.length && <p className="meta">尚无备份记录，点击上方「立即备份」生成首份完整归档。</p>}
      </div>
    </div>
  )
}

function MenubarTab() {
  const [info, setInfo] = useState(null)
  const [copied, setCopied] = useState('')

  async function load() {
    try {
      setInfo(await api('menubar/status'))
    } catch {
      setInfo({ supported: false, detail: '无法读取菜单栏状态。' })
    }
  }

  useEffect(() => {
    load()
  }, [])

  function copyCmd(cmd) {
    navigator.clipboard?.writeText(cmd)
    setCopied(cmd)
    setTimeout(() => setCopied(''), 2000)
  }

  if (!info) return <Busy />

  return (
    <div className="tools-section">
      <div className="tools-menubar-card">
        <div className="tools-box-head">
          <strong>macOS 原生菜单栏常驻与全局快录助手</strong>
          <span className={'tools-status-pill ' + (info.running ? 'ok' : 'idle')}>
            {info.running ? '运行中' : info.built ? '已编译 · 未启动' : '未编译'}
          </span>
        </div>
        <p>{info.detail}</p>
        <ul className="tools-feature-list">
          <li>
            全局快捷键 <code>{info.defaultHotkey || '⌥⇧ Space'}</code>（无需辅助功能权限，菜单内可切换 ⌥ Space
            / ⌃⌥ Space）
          </li>
          <li>任意应用上方呼出极速悬浮窗：可记待办、发给 AI 助理，或选择「私密速记」直接保存到本机笔记库</li>
          <li>直接在浮窗勾选完成今日待办、实时显示待审批数量与番茄钟倒计时（绕过系统代理直连本机）</li>
          <li>独立于「本机通知助手」运行，不影响任何既有系统通知投递</li>
        </ul>
      </div>

      <div className="tools-cmd-list">
        {[
          ['安装开机常驻并启动', 'npm run menubar -- install'],
          ['临时启动菜单栏助手', 'npm run menubar -- start'],
          ['停止并卸载登录项', 'npm run menubar -- uninstall'],
        ].map(([label, cmd]) => (
          <div key={cmd} className="tools-cmd-row">
            <div>
              <div className="meta">{label}</div>
              <code className="mono">{cmd}</code>
            </div>
            <button type="button" className="outline" onClick={() => copyCmd(cmd)}>
              {copied === cmd ? <Check size={14} /> : <Copy size={14} />}
              {copied === cmd ? '已复制' : '复制'}
            </button>
          </div>
        ))}
      </div>

      <div className="actions">
        <button type="button" className="outline" onClick={load}>
          <RefreshCw size={14} />
          刷新状态
        </button>
      </div>
    </div>
  )
}

export function ToolsDialog({ initialTab = 'holidays', onClose, embedded = false }) {
  const { data, live, toast } = useStack()
  const [tab, setTab] = useState(initialTab)
  const [exportingFmt, setExportingFmt] = useState('')
  const holidayCount = data.holidays?.overrides?.length || 0
  const taskCount = live.filter((r) => r.kind === 'task').length
  const projectCount = live.filter((r) => r.kind === 'project').length
  const peopleCount = live.filter((r) => r.kind === 'person').length
  const memoryCount = live.filter((r) => r.kind === 'memory').length
  const meetingCount = (data.meetings || []).filter((m) => !m.deletedAt).length

  async function quickExport(format) {
    setExportingFmt(format)
    try {
      await triggerPostExport(format, toast)
    } catch (e) {
      toast(e.message || '导出失败')
    } finally {
      setExportingFmt('')
    }
  }

  return (
    <Modal
      title="数据与效率工具中心"
      subtitle="管理中国法定节假日与调休规则、本地自动备份恢复、多格式脱敏导出与 macOS 菜单栏快录助手"
      onClose={onClose}
      embedded={embedded}
      card={false}
    >
      <div className="sp-kpi-grid">
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">
            <CalendarCheck2 size={14} /> 节假日日历
          </span>
          <strong className="sp-kpi-value accent">
            {data.holidays?.enabled !== false ? '已启用' : '已暂停'}
          </strong>
          <span className="sp-kpi-sub">自定义覆盖 {holidayCount} 条</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">
            <HardDrive size={14} /> 核心业务记录
          </span>
          <strong className="sp-kpi-value">{live.length}</strong>
          <span className="sp-kpi-sub">
            {taskCount} 待办 · {projectCount} 项目 · {memoryCount} 记忆
          </span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">
            <Download size={14} /> 人脉与会议档案
          </span>
          <strong className="sp-kpi-value ok">{peopleCount + meetingCount}</strong>
          <span className="sp-kpi-sub">
            {peopleCount} 位人脉 · {meetingCount} 场会议
          </span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">
            <Laptop size={14} /> 全局快录快捷键
          </span>
          <strong className="sp-kpi-value" style={{ fontSize: 20, marginTop: 4 }}>
            ⌥⇧ Space
          </strong>
          <span className="sp-kpi-sub">macOS 菜单栏常驻助手</span>
        </div>
      </div>

      <div className="soul-page-card">
        <div className="tools-dialog">
          <LiquidTabs className="tools-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'holidays'}
              className={tab === 'holidays' ? 'active' : ''}
              onClick={() => setTab('holidays')}
            >
              <CalendarCheck2 size={15} />
              法定节假日与调休
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'backups'}
              className={tab === 'backups' ? 'active' : ''}
              onClick={() => setTab('backups')}
            >
              <HardDrive size={15} />
              自动备份与恢复
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'export'}
              className={tab === 'export' ? 'active' : ''}
              onClick={() => setTab('export')}
            >
              <Download size={15} />
              多格式导出与日历
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'menubar'}
              className={tab === 'menubar' ? 'active' : ''}
              onClick={() => setTab('menubar')}
            >
              <Laptop size={15} />
              菜单栏快录助手
            </button>
          </LiquidTabs>

          {tab === 'holidays' && <HolidaysTab />}
          {tab === 'backups' && <BackupsTab />}
          {tab === 'export' && (
            <div className="tools-section">
              <div className="sp-two-col equal">
                {[
                  [
                    'json',
                    'JSON 结构化全量导出',
                    `导出全部 ${projectCount} 个项目、${taskCount} 条待办、${memoryCount} 条记忆、${peopleCount} 位人脉、学习体系与会议摘要。独立笔记请用下方笔记库导出。`,
                  ],
                  [
                    'markdown',
                    'Markdown 知识库归档',
                    '生成整洁可读的 Markdown 全景报告，可直接放入 Obsidian / Notion / 本地文档库长期留存。',
                  ],
                  [
                    'people-csv',
                    'CSV 人脉通讯录（含自定义字段）',
                    `导出全部 ${peopleCount} 位联系人与自定义字段，内置 UTF-8 BOM 与 Excel 公式注入防护，支持 Excel / Numbers 直接打开。`,
                  ],
                ].map(([fmt, title, desc]) => (
                  <div
                    key={fmt}
                    className="sp-info-row"
                    style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}
                  >
                    <div>
                      <strong>{title}</strong>
                      <p className="meta" style={{ marginTop: 4 }}>
                        {desc}
                      </p>
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        className="primary small"
                        disabled={Boolean(exportingFmt)}
                        onClick={() => quickExport(fmt)}
                      >
                        {exportingFmt === fmt ? <Busy /> : <Download size={14} />}
                        立即导出
                      </button>
                    </div>
                  </div>
                ))}
                <div
                  className="sp-info-row"
                  style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}
                >
                  <div>
                    <strong>笔记库 Markdown 导出 (.zip)</strong>
                    <p className="meta" style={{ marginTop: 4 }}>
                      包含所有在用笔记原文、私密笔记和库内附件。请妥善保管，完整历史和权限请用系统备份。
                    </p>
                  </div>
                  <div className="row">
                    <a className="outline small" href="/api/notes/export" download>
                      <Download size={14} /> 下载笔记库
                    </a>
                  </div>
                </div>
                <div
                  className="sp-info-row"
                  style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}
                >
                  <div>
                    <strong>RFC 5545 日历导出 (.ics)</strong>
                    <p className="meta" style={{ marginTop: 4 }}>
                      将带日期/提醒的待办与会议导出为标准 .ics 文件，一键导入 macOS 日历、Outlook 或 Google
                      Calendar。
                    </p>
                  </div>
                  <div className="row">
                    <a className="outline small" href="/api/calendar.ics" download>
                      <Download size={14} /> 下载日历 .ics
                    </a>
                  </div>
                </div>
              </div>
              <p className="meta" style={{ marginTop: 12 }}>
                安全脱敏承诺：所有可读导出均自动排除 MCP Token、数据库外部连接加密凭据与二进制附件正文。
              </p>
            </div>
          )}
          {tab === 'menubar' && <MenubarTab />}
        </div>
      </div>
    </Modal>
  )
}
