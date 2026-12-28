import './material/library.css'
import { LiquidTabs } from './liquid'
import React, { useEffect, useMemo, useState } from 'react'
import {
  Blocks,
  Check,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  Play,
  Plus,
  Plug,
  RefreshCw,
  ScrollText,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react'
import { api, Busy, Empty, formatDate, useStack } from './common'
import { Modal, EditorForm } from './page-shell'
import { buildClientConfigs, MCP_SCOPES, MCP_WRITE_MODES } from '../shared/mcp.mjs'
import './mcp.css'

const transportLabels = {
  stdio: 'Stdio',
  http: 'HTTP',
  playground: '调试台',
}

const statusLabels = {
  ok: '成功',
  denied: '已拒绝',
  error: '失败',
}

function CopyCode({ title, code, hint }) {
  const { toast } = useStack()
  const [copied, setCopied] = useState(false)
  function copy() {
    navigator.clipboard?.writeText(code).then(
      () => {
        setCopied(true)
        toast('已复制 ' + title)
        setTimeout(() => setCopied(false), 1800)
      },
      () => toast('复制失败，请手动选中复制。'),
    )
  }
  return (
    <div className="mcp-snippet">
      <div className="line mcp-snippet-head">
        <div>
          <strong>{title}</strong>
          {hint && <span className="meta"> · {hint}</span>}
        </div>
        <button type="button" className="subtle" onClick={copy}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre tabIndex={0} role="region" aria-label={title + ' 接入示例'}>
        <code>{code}</code>
      </pre>
    </div>
  )
}

function ServerEditorModal({ initial, onClose, onSaved }) {
  const isEdit = Boolean(initial?.id)
  const [name, setName] = useState(initial?.name || '')
  const [transport, setTransport] = useState(initial?.transport || 'stdio')
  const [command, setCommand] = useState(initial?.command || '')
  const [argsText, setArgsText] = useState(
    Array.isArray(initial?.args) ? initial.args.join('\n') : '',
  )
  const [url, setUrl] = useState(initial?.url || '')
  const [headersText, setHeadersText] = useState(
    initial?.headers && Object.keys(initial.headers).length
      ? JSON.stringify(initial.headers, null, 2)
      : '',
  )
  const [envKeysText, setEnvKeysText] = useState(
    Array.isArray(initial?.envKeys) ? initial.envKeys.join(', ') : '',
  )
  const [description, setDescription] = useState(initial?.description || '')
  const [enabled, setEnabled] = useState(Boolean(initial?.enabled))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    if (saving) return
    setError('')
    let headers = {}
    if (transport === 'http' && headersText.trim()) {
      try {
        headers = JSON.parse(headersText)
      } catch {
        setError('自定义请求头需为合法 JSON 对象，例如 {"Authorization": "Bearer ..."}')
        return
      }
    }
    const args = argsText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    const envKeys = envKeysText
      .split(/[\s,，]+/)
      .map((k) => k.trim())
      .filter(Boolean)

    setSaving(true)
    try {
      const server = {
        name: name.trim(),
        transport,
        command: transport === 'stdio' ? command.trim() : '',
        args: transport === 'stdio' ? args : [],
        url: transport === 'http' ? url.trim() : '',
        headers: transport === 'http' ? headers : {},
        envKeys: transport === 'stdio' ? envKeys : [],
        description: description.trim(),
        enabled,
      }
      await api('mcp/servers', isEdit ? { op: 'update', id: initial.id, revision: initial.revision, server } : { op: 'create', server })
      onSaved()
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={isEdit ? '编辑外部 MCP 服务' : '添加外部 MCP 服务'} onClose={() => !saving && onClose()}>
      <EditorForm
        onSubmit={submit}
        error={error}
        actions={
          <>
            <button type="button" className="outline" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button type="submit" className="primary" disabled={saving}>
              {saving && <Busy />}
              {isEdit ? '保存更改' : '添加服务'}
            </button>
          </>
        }
      >
        <label>
          服务名称
          <input
            data-focus
            required
            maxLength={80}
            value={name}
            placeholder="例如：GitHub MCP / 本地知识库"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="field-grid">
          <label>
            传输协议
            <select value={transport} onChange={(e) => setTransport(e.target.value)}>
              <option value="stdio">Stdio（本地子进程）</option>
              <option value="http">HTTP（Streamable HTTP / JSON-RPC）</option>
            </select>
          </label>
          <label>
            状态
            <select value={enabled ? 'on' : 'off'} onChange={(e) => setEnabled(e.target.value === 'on')}>
              <option value="off">已停用（仅登记/探测）</option>
              <option value="on">已启用</option>
            </select>
          </label>
        </div>
        {transport === 'stdio' ? (
          <>
            <label>
              启动命令
              <input
                required
                value={command}
                placeholder="例如：node 或 npx 或 /usr/local/bin/mcp-server"
                onChange={(e) => setCommand(e.target.value)}
              />
            </label>
            <label>
              启动参数 <span className="hint">每行一个参数</span>
              <textarea
                rows={3}
                value={argsText}
                placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/path/to/dir'}
                onChange={(e) => setArgsText(e.target.value)}
              />
            </label>
            <label>
              透传环境变量名 <span className="hint">逗号分隔，仅传递白名单变量名</span>
              <input
                value={envKeysText}
                placeholder="例如：GITHUB_TOKEN, NOTION_API_KEY"
                onChange={(e) => setEnvKeysText(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <label>
              服务地址（URL）
              <input
                required
                value={url}
                placeholder="http://127.0.0.1:4761/mcp"
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <label>
              自定义请求头（JSON，选填）
              <textarea
                rows={3}
                value={headersText}
                placeholder={'{\n  "Authorization": "Bearer ..."\n}'}
                onChange={(e) => setHeadersText(e.target.value)}
              />
            </label>
          </>
        )}
        <label>
          备注说明（选填）
          <input
            maxLength={500}
            value={description}
            placeholder="简述该 MCP 服务提供的能力"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
      </EditorForm>
    </Modal>
  )
}

export function McpPage() {
  const { data, refresh, toast } = useStack()
  const [mcp, setMcp] = useState(null)
  const [readError, setReadError] = useState('')
  const revision = data.mcp?.revision
  useEffect(() => {
    if (!revision) return
    const controller = new AbortController()
    api('mcp', undefined, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return
        setReadError('')
        setMcp(result)
      })
      .catch((error) => {
        if (!controller.signal.aborted) setReadError(error.message)
      })
    return () => controller.abort()
  }, [revision])
  const [tab, setTab] = useState('server')
  const [busy, setBusy] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [clientTab, setClientTab] = useState('agy')

  // Playground state
  const [selectedTool, setSelectedTool] = useState('soulstack_overview')
  const [toolArgsText, setToolArgsText] = useState('{}')
  const [playBusy, setPlayBusy] = useState(false)
  const [playResult, setPlayResult] = useState(null)

  // External servers modal & probe
  const [serverModal, setServerModal] = useState(null)
  const [probingId, setProbingId] = useState(null)

  const configs = useMemo(() => {
    if (!mcp) return {}
    return buildClientConfigs({
      nodePath: mcp.runtime?.nodePath,
      mcpScriptPath: mcp.runtime?.mcpScriptPath,
      httpUrl: mcp.runtime?.httpUrl,
      token: mcp.config?.token,
    })
  }, [mcp?.runtime?.nodePath, mcp?.runtime?.mcpScriptPath, mcp?.runtime?.httpUrl, mcp?.config?.token])

  useEffect(() => setShowToken(false), [mcp?.config?.token])
  if (readError) return <Empty>{readError}</Empty>
  if (!mcp || !revision) return <Empty>正在读取 MCP 配置…</Empty>

  const { config, tools = [], resources = [], prompts = [], servers = [], auditLogs = [], stats = {} } = mcp
  const activeTools = tools.filter(
    (t) => (!t.scope || config.scopes[t.scope]) && (config.writeMode !== 'readonly' || t.category === 'read'),
  )
  const currentTool = tools.find((t) => t.name === selectedTool) || tools[0]

  async function patchConfig(payload, message) {
    if (busy) return
    setBusy(true)
    try {
      setMcp(await api('mcp/config', { ...payload, revision: config.revision }))
      await refresh()
      if (message) toast(message)
    } catch (err) {
      toast(err.message)
    } finally {
      setBusy(false)
    }
  }

  function pickTool(tool) {
    setSelectedTool(tool.name)
    const sample = {}
    const props = tool.inputSchema?.properties || {}
    for (const key of tool.inputSchema?.required || []) {
      const def = props[key]
      sample[key] = def?.type === 'array' ? [] : ''
    }
    setToolArgsText(JSON.stringify(sample, null, 2))
    setPlayResult(null)
  }

  async function runPlayground(method, params) {
    if (playBusy) return
    setPlayBusy(true)
    try {
      const res = await api('mcp/playground', { method, params })
      setPlayResult(res.reply)
      await refresh()
    } catch (err) {
      toast(err.message)
    } finally {
      setPlayBusy(false)
    }
  }

  async function runSelectedTool(e) {
    e.preventDefault()
    let parsed = {}
    if (toolArgsText.trim()) {
      try {
        parsed = JSON.parse(toolArgsText)
      } catch {
        toast('工具参数不是合法的 JSON。')
        return
      }
    }
    await runPlayground('tools/call', { name: selectedTool, arguments: parsed })
  }

  async function probeServer(id) {
    if (probingId) return
    setProbingId(id)
    try {
      const res = await api(`mcp/servers/${id}/probe`, {})
      await refresh()
      if (res.ok) toast(`探测成功 · 发现 ${res.toolCount} 个工具`)
      else toast('探测失败：' + res.error)
    } catch (err) {
      toast(err.message)
    } finally {
      setProbingId(null)
    }
  }

  async function toggleServer(server) {
    try {
      await api('mcp/servers', { op: 'toggle', id: server.id, revision: server.revision, enabled: !server.enabled })
      await refresh()
      toast(server.enabled ? '已停用 ' + server.name : '已启用 ' + server.name)
    } catch (err) {
      toast(err.message)
    }
  }

  async function deleteServer(server) {
    try {
      await api('mcp/servers', { op: 'delete', id: server.id, revision: server.revision })
      await refresh()
      toast('已移除 ' + server.name)
    } catch (err) {
      toast(err.message)
    }
  }

  async function clearAudit() {
    try {
      await api('mcp/audit/clear', {})
      await refresh()
      toast('已清空 MCP 审计日志')
    } catch (err) {
      toast(err.message)
    }
  }

  function copyToken() {
    navigator.clipboard?.writeText(config.token).then(
      () => toast('已复制本机 MCP Token'),
      () => toast('复制失败'),
    )
  }

  return (
    <div className="mcp-page">
      <div className="line page-heading glass-heading lens" data-lens="">
        <div>
          <h1>MCP 模块</h1>
          <p className="meta" style={{ marginTop: 4 }}>
            通过 Model Context Protocol（{mcp.protocolVersion}）将 Soul Stack 安全接入 Antigravity、Codex、Claude Desktop 与 Cursor 等外部 AI 工具，或管理外部 MCP 服务。
          </p>
        </div>
        <button
          type="button"
          className={config.enabled ? 'primary' : 'outline'}
          disabled={busy}
          onClick={() =>
            patchConfig({ enabled: !config.enabled }, config.enabled ? '已暂停 MCP 服务' : '已开启 MCP 服务')
          }
        >
          <Plug size={16} />
          {config.enabled ? 'MCP 服务运行中' : 'MCP 服务已关闭'}
        </button>
      </div>

      <div className="mcp-kpi-grid" data-lens="">
        <div className="mcp-kpi-card">
          <small>服务状态</small>
          <strong className={config.enabled ? 'ok' : 'muted'}>
            {config.enabled ? '已开启' : '已关闭'}
          </strong>
          <span>Stdio + 本机 HTTP /mcp</span>
        </div>
        <div className="mcp-kpi-card">
          <small>写入策略</small>
          <strong>{MCP_WRITE_MODES.find((m) => m.id === config.writeMode)?.label}</strong>
          <span>审批与回执受 Soul Stack 保护</span>
        </div>
        <div className="mcp-kpi-card">
          <small>当前开放能力</small>
          <strong>
            {activeTools.length} 工具 · {resources.length} 资源
          </strong>
          <span>含 {prompts.length} 个预设 Prompt</span>
        </div>
        <div className="mcp-kpi-card">
          <small>近 24 小时调用</small>
          <strong>{stats.last24h || 0} 次</strong>
          <span>累计 {stats.total || 0} 次 · 拒绝 {stats.denied || 0} 次</span>
        </div>
      </div>

      <LiquidTabs className="tabs" data-lens="" aria-label="接入与调试">
        {[
          ['server', '服务与接入', ShieldCheck],
          ['tools', `能力与调试台 (${activeTools.length})`, Wrench],
          ['servers', `外部 MCP 服务 (${servers.length})`, Server],
          ['audit', `调用审计 (${auditLogs.length})`, ScrollText],
        ].map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            className={tab === id ? 'chosen' : ''}
            onClick={() => setTab(id)}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </LiquidTabs>

      {tab === 'server' && (
        <div className="mcp-stack">
          <section className="mcp-card">
            <div className="line mcp-card-head">
              <h2>
                <ShieldCheck size={18} /> 写入安全策略
              </h2>
            </div>
            <div className="mcp-mode-grid">
              {MCP_WRITE_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={busy}
                  className={'mcp-mode-option' + (config.writeMode === m.id ? ' selected' : '')}
                  onClick={() => patchConfig({ writeMode: m.id }, `已切换为「${m.label}」`)}
                >
                  <div className="line">
                    <strong>{m.label}</strong>
                    {config.writeMode === m.id && <Check size={15} />}
                  </div>
                  <p>{m.desc}</p>
                </button>
              ))}
            </div>
          </section>

          <section className="mcp-card">
            <div className="line mcp-card-head">
              <h2>
                <Blocks size={18} /> 数据访问范围
              </h2>
              <span className="meta">即时生效于所有 Stdio 与 HTTP MCP 客户端</span>
            </div>
            <div className="mcp-scope-grid">
              {MCP_SCOPES.map((s) => {
                const checked = Boolean(config.scopes?.[s.key])
                const disabled = busy || (s.key === 'peoplePrivate' && !config.scopes?.people)
                return (
                  <label key={s.key} className={'mcp-scope-row' + (checked ? ' on' : '')}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={(e) =>
                        patchConfig(
                          { scopes: { [s.key]: e.target.checked } },
                          `${e.target.checked ? '已开启' : '已关闭'}「${s.label}」MCP 权限`,
                        )
                      }
                    />
                    <div>
                      <strong>{s.label}</strong>
                      <small>{s.desc}</small>
                    </div>
                  </label>
                )
              })}
            </div>
          </section>

          <section className="mcp-card">
            <div className="line mcp-card-head">
              <h2>
                <Terminal size={18} /> 接入外部客户端（一键复制）
              </h2>
              <div className="mcp-subtabs">
                {[
                  ['agy', 'Antigravity CLI'],
                  ['codex', 'Codex CLI'],
                  ['desktop', 'Claude / Cursor (Stdio)'],
                  ['http', 'HTTP Endpoint'],
                ].map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={clientTab === k ? 'selected' : ''}
                    onClick={() => setClientTab(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {clientTab === 'agy' && (
              <CopyCode
                title="Antigravity CLI 接入命令"
                hint="在终端运行一次即可将 Soul Stack 注册为本机 MCP 工具"
                code={configs.agyCli}
              />
            )}
            {clientTab === 'codex' && (
              <CopyCode
                title="Codex CLI 接入命令"
                hint="在终端运行一次即可注册"
                code={configs.codexCli}
              />
            )}
            {clientTab === 'desktop' && (
              <CopyCode
                title="Stdio MCP 配置（Claude Desktop / Cursor / Windsurf）"
                hint="粘贴到客户端的 mcpServers 配置中"
                code={configs.stdioJson}
              />
            )}
            {clientTab === 'http' && (
              <div className="mcp-http-box">
                <div className="mcp-token-bar">
                  <div>
                    <small>本机 HTTP Bearer Token（仅限 127.0.0.1 / localhost）</small>
                    <code>
                      {showToken
                        ? config.token
                        : config.token.slice(0, 8) + '••••••••••••••••••••••••' + config.token.slice(-6)}
                    </code>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="outline"
                      onClick={() => setShowToken((v) => !v)}
                    >
                      {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
                      {showToken ? '隐藏' : '显示'}
                    </button>
                    <button type="button" className="outline" onClick={copyToken}>
                      <Copy size={14} />
                      复制
                    </button>
                    <button
                      type="button"
                      className="outline"
                      disabled={busy}
                      onClick={() => patchConfig({ op: 'rotate_token' }, '已轮换本机 MCP Token，旧 Token 立即失效')}
                    >
                      <RefreshCw size={14} />
                      轮换 Token
                    </button>
                  </div>
                </div>
                <CopyCode
                  title="Streamable HTTP 配置（JSON）"
                  hint="服务端运行在 http://127.0.0.1:4761/mcp"
                  code={configs.httpJson}
                />
                <CopyCode title="终端 curl 快速测试" code={configs.curlExample} />
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'tools' && (
        <div className="mcp-playground-grid">
          <div className="mcp-catalog">
            <div className="mcp-catalog-group">
              <h3>工具 Tools ({tools.length})</h3>
              {tools.map((t) => {
                const allowed =
                  config.enabled &&
                  (!t.scope || config.scopes[t.scope]) &&
                  (config.writeMode !== 'readonly' || t.category === 'read')
                return (
                  <button
                    key={t.name}
                    type="button"
                    className={
                      'mcp-tool-item' +
                      (selectedTool === t.name ? ' selected' : '') +
                      (!allowed ? ' blocked' : '')
                    }
                    onClick={() => pickTool(t)}
                  >
                    <div className="line">
                      <code>{t.name}</code>
                      <span className={'mcp-tag ' + t.category}>
                        {t.category === 'read' ? '只读' : '写入'}
                      </span>
                    </div>
                    <small>{t.description}</small>
                  </button>
                )
              })}
            </div>

            <div className="mcp-catalog-group">
              <h3>资源 Resources ({resources.length})</h3>
              {resources.map((r) => (
                <button
                  key={r.uri}
                  type="button"
                  className="mcp-tool-item"
                  onClick={() => runPlayground('resources/read', { uri: r.uri })}
                >
                  <div className="line">
                    <code>{r.uri}</code>
                    <span className="mcp-tag read">读取</span>
                  </div>
                  <small>{r.description}</small>
                </button>
              ))}
            </div>

            <div className="mcp-catalog-group">
              <h3>提示词 Prompts ({prompts.length})</h3>
              {prompts.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  className="mcp-tool-item"
                  disabled={p.arguments?.some((a) => a.required)}
                  title={
                    p.arguments?.some((a) => a.required)
                      ? '此 Prompt 需要传 taskId 参数'
                      : '点击预览生成的 Prompt'
                  }
                  onClick={() => runPlayground('prompts/get', { name: p.name, arguments: {} })}
                >
                  <div className="line">
                    <code>{p.name}</code>
                    <span className="mcp-tag prompt">Prompt</span>
                  </div>
                  <small>{p.description}</small>
                </button>
              ))}
            </div>
          </div>

          <div className="mcp-runner">
            <form className="mcp-card" onSubmit={runSelectedTool}>
              <div className="line mcp-card-head">
                <div>
                  <h2>
                    <FileCode2 size={18} /> <code>{currentTool?.name}</code>
                  </h2>
                  <p className="meta" style={{ marginTop: 4 }}>
                    {currentTool?.description}
                  </p>
                </div>
                <button type="submit" className="primary" disabled={playBusy}>
                  {playBusy ? <Busy /> : <Play size={15} />}
                  试调工具
                </button>
              </div>

              <label className="mcp-args-label">
                <span>输入参数（JSON）</span>
                <textarea
                  rows={6}
                  className="mcp-code-input"
                  value={toolArgsText}
                  onChange={(e) => setToolArgsText(e.target.value)}
                />
              </label>

              {currentTool?.inputSchema?.properties &&
                Object.keys(currentTool.inputSchema.properties).length > 0 && (
                  <div className="mcp-schema-hint">
                    <small>可用字段：</small>
                    {Object.entries(currentTool.inputSchema.properties).map(([k, v]) => (
                      <span key={k} className="mcp-field-chip" title={v.description || ''}>
                        {k}
                        {currentTool.inputSchema.required?.includes(k) ? '*' : ''}
                      </span>
                    ))}
                  </div>
                )}
            </form>

            <div className="mcp-card mcp-output-card">
              <div className="line mcp-card-head">
                <h3>
                  <Sparkles size={16} /> MCP JSON-RPC 返回结果
                </h3>
                {playResult && (
                  <span
                    className={
                      'mcp-status-pill ' +
                      (playResult.error || playResult.result?.isError ? 'error' : 'ok')
                    }
                  >
                    {playResult.error || playResult.result?.isError ? '返回错误' : '执行成功'}
                  </span>
                )}
              </div>
              {playResult ? (
                <pre className="mcp-json-output" tabIndex={0} role="region" aria-label="调用结果">
                  <code>{JSON.stringify(playResult, null, 2)}</code>
                </pre>
              ) : (
                <p className="meta">点击「试调工具」或左侧任意 Resource / Prompt，实时查看标准 MCP 返回数据。</p>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'servers' && (
        <div className="mcp-stack">
          <div className="line">
            <p className="meta">
              集中登记并探测外部 MCP 服务（支持 Stdio 子进程与 HTTP 端点），验证连通性与可用工具列表。
            </p>
            <div className="row">
              <button
                type="button"
                className="outline"
                onClick={() =>
                  setServerModal({
                    name: '本机 Soul Stack（自检）',
                    transport: 'stdio',
                    command: mcp.runtime?.nodePath || 'node',
                    args: [mcp.runtime?.mcpScriptPath || 'server/mcp.mjs'],
                    description: '连接本机 Soul Stack Stdio MCP 服务验证协议握手',
                    enabled: true,
                  })
                }
              >
                + 快速添加自检示例
              </button>
              <button type="button" className="primary" onClick={() => setServerModal({})}>
                <Plus size={16} />
                添加外部 MCP
              </button>
            </div>
          </div>

          {!servers.length ? (
            <Empty>
              还没有登记外部 MCP 服务。可点右上角「添加外部 MCP」或「快速添加自检示例」测试实时握手与工具发现。
            </Empty>
          ) : (
            <div className="mcp-server-list">
              {servers.map((s) => (
                <article key={s.id} className="mcp-card mcp-server-card">
                  <div className="line mcp-server-head">
                    <div>
                      <div className="row wrap">
                        <strong>{s.name}</strong>
                        <span className="mcp-tag read">{transportLabels[s.transport]}</span>
                        <span className={'mcp-status-pill ' + (s.lastStatus || 'muted')}>
                          {s.lastStatus === 'online'
                            ? `在线 · ${s.discoveredTools?.length || 0} 工具`
                            : s.lastStatus === 'error'
                              ? '连接异常'
                              : '未探测'}
                        </span>
                        {!s.enabled && <span className="mcp-status-pill muted">已停用</span>}
                      </div>
                      <div className="meta" style={{ marginTop: 4 }}>
                        <code>
                          {s.transport === 'stdio'
                            ? [s.command, ...(s.args || [])].join(' ')
                            : s.url}
                        </code>
                        {s.description ? ' · ' + s.description : ''}
                      </div>
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        className="outline"
                        disabled={probingId === s.id}
                        onClick={() => probeServer(s.id)}
                      >
                        {probingId === s.id ? <Busy /> : <RefreshCw size={14} />}
                        探测工具
                      </button>
                      <button type="button" className="outline" onClick={() => toggleServer(s)}>
                        {s.enabled ? '停用' : '启用'}
                      </button>
                      <button type="button" className="outline" onClick={() => setServerModal(s)}>
                        编辑
                      </button>
                      <button
                        type="button"
                        className="icon"
                        aria-label={'删除 ' + s.name}
                        onClick={() => deleteServer(s)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                  {s.lastError && <div className="warning">{s.lastError}</div>}
                  {s.discoveredTools?.length > 0 && (
                    <div className="mcp-discovered-tools">
                      {s.discoveredTools.map((t) => (
                        <span key={t.name} className="mcp-field-chip" title={t.description || ''}>
                          {t.name}
                        </span>
                      ))}
                    </div>
                  )}
                  {s.lastCheckedAt && (
                    <div className="meta" style={{ marginTop: 8 }}>
                      最近探测：{formatDate(s.lastCheckedAt, true)}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="mcp-stack">
          <div className="line">
            <span className="meta">保留最近 500 条 MCP 调用与权限审计记录。</span>
            {auditLogs.length > 0 && (
              <button type="button" className="outline" onClick={clearAudit}>
                <Trash2 size={14} />
                清空日志
              </button>
            )}
          </div>
          {!auditLogs.length ? (
            <Empty>还没有 MCP 调用记录。可在「能力与调试台」试调一次工具查看审计日志。</Empty>
          ) : (
            <div className="mcp-audit-list">
              {auditLogs.map((log) => (
                <div key={log.id} className="mcp-audit-row">
                  <div className="mcp-audit-main">
                    <div className="row wrap">
                      <span className={'mcp-status-pill ' + log.status}>
                        {statusLabels[log.status] || log.status}
                      </span>
                      <span className="mcp-tag read">{transportLabels[log.transport] || log.transport}</span>
                      <code>{log.toolName || log.method}</code>
                      {log.clientName && <span className="meta">· {log.clientName}</span>}
                    </div>
                    {(log.detail || log.argsSummary) && (
                      <div className="meta mcp-audit-detail">
                        {log.detail}
                        {log.argsSummary && log.argsSummary !== '{}' ? ' · 参数 ' + log.argsSummary : ''}
                      </div>
                    )}
                  </div>
                  <div className="mcp-audit-time">
                    <span>{log.durationMs} ms</span>
                    <small>{formatDate(log.createdAt, true)}</small>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {serverModal && (
        <ServerEditorModal
          initial={serverModal}
          onClose={() => setServerModal(null)}
          onSaved={() => {
            refresh()
            toast(serverModal.id ? '已更新外部 MCP 服务' : '已添加外部 MCP 服务')
          }}
        />
      )}
    </div>
  )
}
