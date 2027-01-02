import React, { useState } from 'react'
import { Upload, SlidersHorizontal } from 'lucide-react'
import { api, Busy } from './common'
import { Modal, EditorForm } from './page-shell'
import { InputDevice, SpeechStatus } from './speech-tools'
import { MicrophoneCheck } from './microphone-check'
import { nativeAudio, systemAudioPossible } from './meeting-input.mjs'
import { AUDIO_LIMIT_BYTES, MEETING_LANGUAGE_LABELS } from '../shared/meetings.mjs'

export const initialOptions = {
  speakers: 0,
  terms: '',
  source: 'mic',
  localOnly: true,
  autoSummary: false,
  autoTranscribe: true,
  webCaption: false,
  template: 'meeting',
  autoNoteSync: true,
  includeTranscriptInNote: true,
  noteFolder: '会议',
}
export const templates = {
  meeting: '会议纪要',
  interview: '访谈问答',
  lecture: '课堂笔记',
  brief: '精简摘要',
}
export const sources = { mic: '麦克风', system: '系统声音', both: '麦克风 + 系统声音' }
export const audioAccept = 'audio/*,.mp3,.wav,.aac,.flac,.caf,.m4a,.opus,.ogg,.oga,.aiff,.mp4,.mov,.mkv,.webm'
export const textFile = (file) => /\.(txt|md|srt|vtt)$/i.test(file?.name || '')

export function ImportFile({ file, onFile, onError }) {
  function pick(next) {
    if (!next) return
    if (!next.size) return onError('请选择非空文件。')
    if (textFile(next) && next.size > 850000) return onError('逐字稿最长支持 20 万字。')
    if (next.size > AUDIO_LIMIT_BYTES) return onError('单份音视频不能超过 256 MB。')
    if (
      !textFile(next) &&
      !next.type.startsWith('audio/') &&
      !audioAccept
        .split(',')
        .slice(1)
        .some((ext) => next.name.toLowerCase().endsWith(ext))
    )
      return onError('请选择音频、视频或逐字稿文件。')
    onError('')
    onFile(next)
  }
  return (
    <div
      className="meeting-drop"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        pick(e.dataTransfer.files[0])
      }}
    >
      <label>
        <Upload size={20} />
        <strong>{file?.name || '选择或拖入音视频、逐字稿'}</strong>
        <span className="meta">
          {file ? '点此更换文件' : '支持 MP3、M4A、WAV、MP4、MOV、TXT、SRT、VTT 等'}
        </span>
        <input
          type="file"
          aria-label="导入录音或逐字稿文件"
          accept={audioAccept + ',.txt,.md,.srt,.vtt'}
          onChange={(e) => {
            pick(e.target.files[0])
            e.target.value = ''
          }}
        />
      </label>
      {file && (
        <button type="button" className="link" onClick={() => onFile(null)}>
          移除文件
        </button>
      )}
    </div>
  )
}

export function OptionsPanel({
  options,
  setOptions,
  speech,
  device,
  setDevice,
  recording = false,
  expanded = false,
}) {
  const patch = (next) => setOptions((prev) => ({ ...prev, ...next }))
  return (
    <div className="meeting-options">
      <div className="split">
        {recording && (
          <label>
            录音来源
            <select value={options.source} onChange={(e) => patch({ source: e.target.value })}>
              {Object.entries(sources).map(([key, name]) => (
                <option key={key} value={key} disabled={key !== 'mic' && !systemAudioPossible()}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          区分说话人
          <select value={options.speakers} onChange={(e) => patch({ speakers: Number(e.target.value) })}>
            <option value={0}>自动判断人数</option>
            <option value={1}>单人录音</option>
            {Array.from({ length: 15 }, (_, i) => (
              <option key={i} value={i + 2}>
                {i + 2} 人
              </option>
            ))}
          </select>
        </label>
        {!recording && (
          <TemplateField value={options.template} onChange={(template) => patch({ template })} />
        )}
      </div>
      {recording && options.source !== 'mic' && (
        <p className="meta">
          {nativeAudio()
            ? '会录入这台 Mac 上播放的系统声音，不采集屏幕画面。'
            : '开始时请勾选共享音频。仅使用所选来源的音轨，不会保存画面。'}
          建议佩戴耳机，减少重复收音。
        </p>
      )}
      {recording && options.source === 'both' && (
        <p className="meta">
          设备支持双声道时，左声道存麦克风，右声道存系统声音。
          {options.speakers === 1
            ? '单人模式会合并两路识别。'
            : options.speakers === 2
              ? '双人模式按两端各一人处理。'
              : '两端各自判断说话人，人数选择仅供单路录音参考。'}
        </p>
      )}
      <label className="meeting-toggle">
        <input
          type="checkbox"
          checked={options.localOnly !== false}
          onChange={(e) => patch({ localOnly: e.target.checked, autoSummary: false })}
        />
        仅在本机处理这场会议
      </label>
      {options.localOnly !== false ? (
        <p className="meta">字幕和逐字稿只用本机模型。不会把会议内容发给 Agent，未安装模型时仅保存原音。</p>
      ) : (
        <>
          <label className="meeting-toggle">
            <input
              type="checkbox"
              checked={options.autoTranscribe && options.autoSummary}
              disabled={!options.autoTranscribe}
              onChange={(e) => patch({ autoSummary: e.target.checked })}
            />
            转写并区分说话人后自动生成纪要和待审提案
          </label>
          <p className="meta">
            {!options.autoTranscribe
              ? '开启自动转写后，可自动生成纪要。'
              : options.autoSummary
                ? '当前 Agent 会处理逐字稿、标记和备注，可能使用在线模型。待办和项目需你批准后才会创建。'
                : '录音仍在本机转写。使用纪要、问答或翻译时，当前 Agent 可能将会议文字发送给在线模型。'}
          </p>
        </>
      )}
      <details className="meeting-advanced" open={expanded || undefined}>
        <summary>
          <SlidersHorizontal size={15} /> {recording ? '设备、术语与纪要' : '转写选项与术语'}
        </summary>
        <div className="meeting-advanced-body">
          {recording && (
            <div className="split">
              {options.source !== 'system' && <InputDevice value={device} onChange={setDevice} />}
              <TemplateField value={options.template} onChange={(template) => patch({ template })} />
            </div>
          )}
          {recording && options.source !== 'system' && (
            <MicrophoneCheck device={device} ready={speech?.ready} terms={options.terms} />
          )}
          <label>
            {speech?.precision ? '识别热词与术语纠错' : '术语纠错'}
            <textarea
              rows={2}
              maxLength={2400}
              value={options.terms}
              placeholder={'错词=正确写法，每行一组，例如\n苏尔斯塔克=SoulStack'}
              onChange={(e) => patch({ terms: e.target.value })}
            />
          </label>
          <p className="meta">
            {speech?.precision && '人名、项目名可单独写一行作为识别提示，最多 24 个。'}
            用等号设置的纠错规则按原文精确替换，保留识别原稿。已知参会人数时，可指定人数帮助分组。
          </p>
          <label className="meeting-toggle">
            <input
              type="checkbox"
              checked={options.autoTranscribe}
              onChange={(e) => patch({ autoTranscribe: e.target.checked })}
            />
            保存录音后自动转写并区分说话人
          </label>
          <label className="meeting-toggle">
            <input
              type="checkbox"
              checked={options.autoNoteSync}
              onChange={(e) => patch({ autoNoteSync: e.target.checked })}
            />
            逐字稿与智能纪要自动同步到笔记
          </label>
          {options.autoNoteSync && (
            <>
              <label>
                笔记目录
                <input
                  value={options.noteFolder}
                  maxLength={200}
                  onChange={(e) => patch({ noteFolder: e.target.value })}
                  placeholder="会议"
                />
              </label>
              <label className="meeting-toggle">
                <input
                  type="checkbox"
                  checked={options.includeTranscriptInNote}
                  onChange={(e) => patch({ includeTranscriptInNote: e.target.checked })}
                />
                笔记中包含完整逐字稿
              </label>
            </>
          )}
          {options.localOnly !== false && options.autoNoteSync && (
            <p className="meta">本机会议同步的笔记会关闭 Agent 读取权限。</p>
          )}
          <SpeechStatus meeting speech={speech} />
        </div>
      </details>
    </div>
  )
}

function TemplateField({ value, onChange }) {
  return (
    <label>
      纪要模板
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {Object.entries(templates).map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}

export function MeetingVenue({ venue, setVenue }) {
  return (
    <label>
      会议地点（可选）
      <input
        maxLength={100}
        value={venue}
        onChange={(e) => setVenue(e.target.value)}
        placeholder="会议室、线上平台或地点名称"
      />
    </label>
  )
}

export function OptionsDialog({ meeting, onSaved, speech, device, onClose }) {
  const [venue, setVenue] = useState(meeting.venue || '')
  const [options, setOptions] = useState({ ...initialOptions, autoSummary: false, ...meeting.speechOptions })
  const [selected, setSelected] = useState(device)
  const [language, setLanguage] = useState(meeting.language)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    try {
      await api('meetings', {
        op: 'update',
        id: meeting.id,
        version: meeting.version,
        changes: { speechOptions: options, language, venue },
      })
      await onSaved(selected)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="转写与纪要设置" onClose={onClose}>
      <EditorForm
        className="form"
        error={error}
        onSubmit={submit}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={busy}>
              {busy && <Busy />}保存设置
            </button>
          </>
        }
      >
        <label>
          识别语言
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            {Object.entries(MEETING_LANGUAGE_LABELS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <MeetingVenue {...{ venue, setVenue }} />
        <OptionsPanel
          {...{ speech, options, setOptions }}
          expanded
          recording={meeting.consentConfirmed && ['recording', 'paused'].includes(meeting.status)}
          device={selected}
          setDevice={setSelected}
        />
        <p className="meta">
          {meeting.status === 'completed' &&
          options.localOnly === false &&
          options.autoSummary &&
          options.autoTranscribe &&
          (!meeting.speechOptions?.autoSummary || meeting.speechOptions.autoTranscribe === false)
            ? '保存后，已转写的录音会用现有逐字稿补生成或更新纪要。'
            : '新设置会在下次录音、转写或生成纪要时生效，不会改动现有逐字稿。'}
        </p>
      </EditorForm>
    </Modal>
  )
}

export function EditTranscriptDialog({ tool, detail, onClose, onEdit }) {
  const merge = tool === 'merge'
  const { speakers, segments } = detail
  const [from, setFrom] = useState(merge ? speakers[1]?.id || '' : '')
  const [to, setTo] = useState(merge ? speakers[0]?.id || '' : '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const source = speakers.find((s) => s.id === from)
  const dest = speakers.find((s) => s.id === to)
  const affected = segments.filter((s) =>
    merge ? s.speakerId === from : from.trim() && s.text.includes(from.trim()),
  )
  const valid = !!from.trim() && !!to.trim() && from.trim() !== to.trim() && (merge || affected.length > 0)
  async function submit(e) {
    e.preventDefault()
    if (!valid || busy) return
    setBusy(true)
    try {
      await onEdit({ op: tool, from, to })
      onClose()
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }
  const field = (value, setValue, label) => (
    <label>
      {label}
      {merge ? (
        <select value={value} onChange={(e) => setValue(e.target.value)}>
          {speakers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.displayName} · {s.label}
            </option>
          ))}
        </select>
      ) : (
        <input maxLength={80} value={value} onChange={(e) => setValue(e.target.value)} />
      )}
    </label>
  )
  return (
    <Modal title={merge ? '合并说话人' : '查找替换'} onClose={onClose}>
      <EditorForm
        className="form"
        onSubmit={submit}
        error={error}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={busy || !valid}>
              {busy && <Busy />}
              {merge ? '确认合并' : '替换全部匹配'}
            </button>
          </>
        }
      >
        {field(from, setFrom, merge ? '将此人' : '查找内容')}
        {field(to, setTo, merge ? '合并至' : '替换为')}
        <p className="notice">
          {merge
            ? '将 ' +
              source?.displayName +
              ' 的 ' +
              affected.length +
              ' 段发言归到 ' +
              dest?.displayName +
              '，并移除前一个说话人标签。只保留后者的人脉关联。'
            : '精确匹配，影响 ' + affected.length + ' 段发言，保留识别原稿。'}
        </p>
        <div className="meeting-example">
          {affected.slice(0, 6).map((s) => (
            <p key={s.id}>{merge ? s.text : s.text.split(from.trim()).join(to.trim())}</p>
          ))}
        </div>
      </EditorForm>
    </Modal>
  )
}
