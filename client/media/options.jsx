import React, { createContext, useContext, useRef } from 'react'
import {
  AudioLines,
  ChevronDown,
  FileJson,
  FolderTree,
  Globe2,
  Images,
  ListFilter,
  Radio,
  Scissors,
  Settings2,
  Subtitles,
  Video,
} from 'lucide-react'
import { TemporalField } from '../temporal-field'
import { LiquidTabs } from '../liquid'
import {
  audioFormats,
  browsers,
  mediaTemplates,
  pathTokens,
  sponsorLabels,
} from '../../shared/media-downloads.mjs'

export const Form = createContext(null)

function Field({ name, label, options, type = 'text', ...props }) {
  const { o, patch } = useContext(Form)
  function change(event) {
    const raw = event.target.value
    const value = type === 'number' ? (raw === '' ? '' : Number(raw)) : raw
    const changes = { [name]: value }
    if (name === 'subs' && value === 'none') changes.embedSubs = false
    if (name === 'kind' && value === 'text') Object.assign(changes, { json: o.json || !o.txt, pack: '' })
    patch(changes)
  }
  const input = { name, value: o[name], onChange: change, ...props }
  return (
    <label className="md-field">
      <span>{label}</span>
      {options ? (
        <select {...input}>
          {Object.entries(options).map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </select>
      ) : type === 'date' ? (
        <TemporalField {...input} />
      ) : (
        <input type={type} {...input} />
      )}
    </label>
  )
}

function Toggle({ name, children, disabled }) {
  const { o, patch } = useContext(Form)
  return (
    <label className="md-toggle">
      <input
        name={name}
        type="checkbox"
        checked={!!o[name] || (name === 'textPosts' && o.kind === 'text')}
        disabled={disabled}
        onChange={(e) =>
          patch({
            [name]: e.target.checked,
            ...(name === 'textPosts' && e.target.checked && !o.txt ? { json: true } : {}),
          })
        }
      />
      {children}
    </label>
  )
}

function Fold({ icon: Icon, title, summary, children, section }) {
  return (
    <details className="md-fold" data-section={section}>
      <summary>
        <Icon size={17} />
        <b>{title}</b>
        <span>{summary}</span>
        <ChevronDown size={15} />
      </summary>
      <div className="md-inner">{children}</div>
    </details>
  )
}

function Dates() {
  const { o } = useContext(Form)
  return (
    <div className="md-fields">
      <Field label="发布日期从" name="after" type="date" max={o.before} />
      <Field label="至（含当天）" name="before" type="date" min={o.after} />
    </div>
  )
}

function Choice({ name, items, label }) {
  const { o, patch } = useContext(Form)
  return (
    <LiquidTabs className="md-choice" aria-label={label}>
      {items.map(([key, Icon, title]) => (
        <button
          key={key}
          type="button"
          aria-pressed={o[name] === key}
          onClick={() =>
            patch({
              [name]: key,
              ...(name === 'type' ? { formatId: '', embedSubs: key !== 'audio' && o.embedSubs } : {}),
            })
          }
        >
          <Icon size={16} />
          {title}
        </button>
      ))}
    </LiquidTabs>
  )
}

export function VideoOptions() {
  const { o, patch } = useContext(Form)
  const audio = o.type === 'audio',
    live = o.type === 'live'
  return (
    <>
      <Choice
        name="type"
        label="保存类型"
        items={[
          ['video', Video, '视频'],
          ['audio', AudioLines, '音频'],
          ['live', Radio, '直播'],
        ]}
      />
      <div className="md-fields">
        {audio ? (
          <>
            <Field
              label="音频格式"
              name="audio"
              options={Object.fromEntries(audioFormats.map((k) => [k, k.toUpperCase()]))}
            />
            <Field
              label="音质"
              name="audioQuality"
              options={{
                0: '最佳音质',
                '128K': '128 kbps',
                '192K': '192 kbps',
                '256K': '256 kbps',
                '320K': '320 kbps',
              }}
              disabled={['wav', 'flac'].includes(o.audio)}
            />
          </>
        ) : (
          <>
            <Field
              label="视频格式"
              name="container"
              options={{ mp4: 'MP4', mkv: 'MKV', auto: '保留源格式', webm: 'WebM' }}
            />
            <Field
              label="画质上限"
              name="height"
              type="number"
              disabled={!!o.formatId}
              options={{
                0: '最佳画质',
                4320: '8K · 4320p',
                2160: '4K · 2160p',
                1440: '2K · 1440p',
                1080: '1080p',
                720: '720p',
                480: '480p',
                360: '360p',
              }}
            />
          </>
        )}
      </div>
      {live && (
        <div className="md-inner md-live">
          <Toggle name="fromStart">尽量从直播开头录制</Toggle>
          <p>支持直播链接与 X Broadcasts。录制中可在队列点「结束并保存」。部分站点只能从当前时间录制。</p>
        </div>
      )}
      {audio && (
        <p className="md-hint">
          支持 X Spaces 回放。转换为无损格式会保留源音质，无法恢复源文件已丢失的细节。
        </p>
      )}
      <div className="md-folds">
        <Fold
          title="画质与范围"
          section="quality"
          icon={Settings2}
          summary={
            o.formatId
              ? '格式 ' + o.formatId
              : [o.codec.toUpperCase(), o.fps ? o.fps + ' fps' : '', o.playlist ? '含播放列表' : '单条']
                  .filter(Boolean)
                  .join(' · ')
          }
        >
          {!audio && (
            <div className="md-fields">
              <Field
                label="源视频编码"
                name="codec"
                disabled={!!o.formatId}
                options={{
                  '': '不限编码',
                  h264: 'H.264 / AVC',
                  h265: 'H.265 / HEVC',
                  av1: 'AV1',
                  vp9: 'VP9',
                }}
              />
              <Field
                label="帧率上限"
                name="fps"
                type="number"
                disabled={!!o.formatId}
                options={{
                  0: '不限帧率',
                  24: '24 fps',
                  30: '30 fps',
                  50: '50 fps',
                  60: '60 fps',
                  120: '120 fps',
                }}
              />
            </div>
          )}
          <Dates />
          <Toggle name="playlist">同时下载链接所在的播放列表</Toggle>
          <p>同一条 X 帖文里的多个视频会一起处理。指定某个视频的链接可以单独下载。</p>
        </Fold>
        <Fold
          icon={Scissors}
          section="clip"
          title="片段与去广告"
          summary={[
            o.clipFrom || o.clipTo ? (o.clipFrom || 0) + ' – ' + (o.clipTo || '结束') : '完整时长',
            o.sponsors.length ? '移除 ' + o.sponsors.length + ' 类片段' : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        >
          <div className="md-fields">
            <Field label="起点" name="clipFrom" placeholder="00:01:00" inputMode="text" />
            <Field label="终点" name="clipTo" placeholder="00:03:00" inputMode="text" />
          </div>
          <p>填秒数或时:分:秒，留空表示不限制。能否只传输指定区间取决于来源。</p>
          <Toggle name="precise" disabled={!o.clipFrom && !o.clipTo}>
            精确剪辑（重编码关键帧，耗时较长）
          </Toggle>
          <strong>用 SponsorBlock 移除 YouTube 片段</strong>
          <div className="md-checks">
            {Object.entries(sponsorLabels).map(([key, title]) => (
              <label key={key} className="md-toggle">
                <input
                  type="checkbox"
                  checked={o.sponsors.includes(key)}
                  onChange={(e) =>
                    patch({
                      sponsors: e.target.checked ? [...o.sponsors, key] : o.sponsors.filter((x) => x !== key),
                    })
                  }
                />
                {title}
              </label>
            ))}
          </div>
          <p>勾选后会查询 SponsorBlock 的社区标记，未标记的片段会保留。</p>
        </Fold>
        <Fold
          icon={Subtitles}
          section="subtitles"
          title="字幕与附加文件"
          summary={
            [
              o.subs !== 'none' ? (o.subs === 'original' ? '原字幕' : o.subs.toUpperCase()) : '',
              o.embedMetadata ? '元数据' : '',
              o.thumbnail || o.embedThumbnail ? '封面' : '',
              o.info ? 'JSON' : '',
            ]
              .filter(Boolean)
              .join(' · ') || '未开启'
          }
        >
          <div className="md-fields">
            <Field
              name="subs"
              label="字幕文件"
              options={{ none: '不下载', srt: 'SRT', ass: 'ASS', vtt: 'WebVTT', original: '原字幕格式' }}
            />
            <Field name="languages" label="字幕语言" disabled={o.subs === 'none'} placeholder="zh.*,en.*" />
          </div>
          {o.subs !== 'none' && (
            <p>多语种用逗号分隔，all 表示全部。MP4 会转换字幕样式，保留 ASS 样式建议选 MKV。</p>
          )}
          <div className="md-checks">
            <Toggle name="autoSubs" disabled={o.subs === 'none'}>
              含自动生成字幕
            </Toggle>
            <Toggle name="embedSubs" disabled={audio || o.subs === 'none'}>
              内嵌字幕
            </Toggle>
            <Toggle name="thumbnail">保存封面图</Toggle>
            <Toggle name="embedThumbnail">嵌入封面</Toggle>
            <Toggle name="info">导出 JSON</Toggle>
            <Toggle name="description">保存简介</Toggle>
            <Toggle name="embedMetadata">写入日期、简介与章节</Toggle>
          </div>
          <p>可用字幕、封面和章节以来源为准。原始 JSON 可能包含有时效的媒体地址，请仅在本机保管。</p>
        </Fold>
      </div>
    </>
  )
}

export function GalleryOptions() {
  const { o, patch } = useContext(Form)
  const text = o.kind === 'text'
  return (
    <>
      <div className="md-fields">
        <Field
          label="保存内容"
          name="kind"
          options={{ all: '图片和视频', images: '仅图片', videos: '仅视频和动图', text: '仅正文与元数据' }}
        />
        <Field
          label="X 视频处理"
          name="videoEngine"
          disabled={text || o.kind === 'images'}
          options={{ ytdl: '联动 yt-dlp', direct: '原生最高码率' }}
        />
      </div>
      <div className="md-checks md-exports">
        <Toggle name="json">JSON 数据</Toggle>
        <Toggle name="txt">TXT 正文</Toggle>
        <Toggle name="textPosts" disabled={text}>
          含 X 纯文字帖
        </Toggle>
      </div>
      <div className="md-folds">
        <Fold
          icon={ListFilter}
          title="筛选与数量"
          section="filter"
          summary={
            [
              o.after || o.before ? '按日期' : '',
              o.minWidth || o.minHeight ? '按尺寸' : '',
              o.filter ? '自定义条件' : '',
              o.limit ? '最多 ' + o.limit + ' 项' : '',
            ]
              .filter(Boolean)
              .join(' · ') || '不限制'
          }
        >
          <Dates />
          <div className="md-fields">
            <Field label="最小宽度（px）" name="minWidth" type="number" min="0" max="65535" />
            <Field label="最小高度（px）" name="minHeight" type="number" min="0" max="65535" />
          </div>
          <Field
            label="每个来源最多处理多少项（0 表示不限）"
            name="limit"
            type="number"
            min="0"
            max="1000000"
          />
          <Field
            label="自定义筛选"
            name="filter"
            placeholder="height >= 1080 and extension == 'mp4'"
            spellCheck={false}
          />
          <div className="md-samples">
            {["extension in ('jpg', 'png')", 'height >= 1080', 'favorite_count > 100'].map((expr) => (
              <button key={expr} type="button" onClick={() => patch({ filter: expr })}>
                {expr}
              </button>
            ))}
          </div>
          <p>支持比较、in、and、or、not 和字段下标。设置日期或尺寸后，缺少对应数据的内容会被跳过。</p>
        </Fold>
        <Fold
          icon={Images}
          title="X 帖文范围"
          section="twitter"
          summary={['优先原图', o.retweets ? '转帖' : '', o.quoted ? '引用' : '', o.cards ? '卡片' : '']
            .filter(Boolean)
            .join(' · ')}
        >
          <Field
            label="回复"
            name="replies"
            options={{ all: '包含所有回复', self: '仅作者自回复', none: '排除回复' }}
          />
          <div className="md-checks">
            <Toggle name="retweets">包含转帖</Toggle>
            <Toggle name="quoted">抓取被引用原帖</Toggle>
            <Toggle name="cards">外链卡片图</Toggle>
          </div>
          <p>
            媒体页只列出带媒体的帖文。要保存纯文字帖，请选择全部时间线或含回复。部分页面由 X 决定可见范围。
          </p>
        </Fold>
        <Fold
          icon={FileJson}
          title="归档与续传"
          section="archive"
          summary={[o.pack ? o.pack.toUpperCase() : '独立文件', o.wait ? '遇限流等待' : '遇限流停止'].join(
            ' · ',
          )}
        >
          <div className="md-fields">
            <Field
              label="按目录打包"
              name="pack"
              disabled={text}
              options={{ '': '不打包', zip: 'ZIP · 媒体文件', cbz: 'CBZ · 图片' }}
            />
            <Field label="连续跳过多少项后停止" name="stopAfter" type="number" min="0" max="100000" />
          </div>
          <p>打包保留原文件。连续跳过设为 0 时会检查所有可见内容。</p>
          <Field
            label="翻页游标（可选）"
            name="cursor"
            placeholder="从任务详情复制 cursor"
            spellCheck={false}
          />
          <Toggle name="wait">X 触发限流时等待额度恢复</Toggle>
          <p>支持游标的来源中断时，会记录最近的翻页位置。增量同步会从最新内容开始检查。</p>
        </Fold>
      </div>
    </>
  )
}

const fieldsText = {
  platform: '平台',
  author: '作者',
  year: '年份',
  month: '月份',
  date: '日期',
  id: '内容 ID',
  num: '序号',
  title: '标题',
  ext: '后缀',
}
export const browserNames = {
  chrome: 'Chrome',
  firefox: 'Firefox',
  safari: 'Safari',
  edge: 'Edge',
  brave: 'Brave',
  chromium: 'Chromium',
  opera: 'Opera',
  vivaldi: 'Vivaldi',
}

export function SharedOptions() {
  const { o, patch, tools } = useContext(Form)
  const template = useRef(null)
  const [customProxy, setCustomProxy] = React.useState(Boolean(o.proxy))
  const useProxy = !!o.proxy || customProxy
  const preview = (o.template || mediaTemplates[o.mode]).replace(
    /\{([a-z]+)\}/g,
    (_, v) =>
      ({
        platform: o.mode === 'gallery' ? 'twitter' : 'Youtube',
        author: '作者',
        year: '2026',
        month: '12',
        date: '20261201',
        title: '标题',
        id: '12345',
        num: '1',
        ext:
          o.mode === 'gallery'
            ? 'jpg'
            : o.type === 'audio'
              ? o.audio
              : o.container === 'auto'
                ? 'mp4'
                : o.container,
      })[v] || '?',
  )
  function insert(token) {
    const el = template.current
    const next = '{' + token + '}'
    const at = el.selectionStart
    patch({ template: el.value.slice(0, at) + next + el.value.slice(el.selectionEnd) })
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(at + next.length, at + next.length)
    })
  }
  return (
    <div className="md-folds">
      <Fold
        icon={Globe2}
        title="网络与登录"
        section="network"
        summary={[
          browserNames[o.browser] || '未登录',
          useProxy ? '指定代理' : o.direct ? '直连' : '系统网络',
        ].join(' · ')}
      >
        <div className="md-fields">
          <Field
            name="browser"
            label="浏览器 Cookie"
            options={{ '': '不读取', ...Object.fromEntries(browsers.map((k) => [k, browserNames[k]])) }}
          />
          <label className="md-field">
            <span>网络连接</span>
            <select
              value={useProxy ? 'custom' : o.direct ? 'direct' : 'system'}
              onChange={(e) => {
                setCustomProxy(e.target.value === 'custom')
                patch({ direct: e.target.value === 'direct', proxy: '' })
              }}
            >
              <option value="system">系统网络</option>
              <option value="direct">直接连接</option>
              <option value="custom">指定代理</option>
            </select>
          </label>
        </div>
        {useProxy && (
          <Field name="proxy" label="代理地址（不含登录凭据）" placeholder="http://127.0.0.1:7890" required />
        )}
        <p>
          选择浏览器后，下载器会在解析和执行任务时读取本机登录态。请仅使用你有权访问和保存的内容。Cookie
          不会写入任务记录。
        </p>
        <div className="md-fields">
          <Field name="delay" type="number" label="请求间隔（秒）" min="0" max="600" step="0.1" />
          <Field name="threads" type="number" label="并发分片数" min="1" max="32" />
          <Field name="retries" type="number" label="重试次数" min="0" max="100" />
          <Field name="rate" type="number" label="限速（KiB/s，0 不限）" min="0" max="1048576" />
        </div>
      </Fold>
      <Fold icon={FolderTree} title="保存与命名" section="naming" summary={o.folder || '下载 / SoulStack'}>
        <p className="md-path">{tools?.directory}</p>
        <Field name="folder" label="子目录" placeholder="可留空，例如 选题/参考素材" />
        <label className="md-field">
          <span>目录与文件名模板</span>
          <input
            ref={template}
            name="template"
            spellCheck={false}
            value={o.template}
            onChange={(e) => patch({ template: e.target.value })}
            placeholder={mediaTemplates[o.mode]}
          />
        </label>
        <div className="md-samples">
          {pathTokens.map((k) => (
            <button key={k} type="button" title={'{' + k + '}'} onClick={() => insert(k)}>
              {fieldsText[k]}
            </button>
          ))}
          <button type="button" onClick={() => patch({ template: mediaTemplates[o.mode] })}>
            恢复默认
          </button>
        </div>
        <p className="md-path">
          预览　{o.folder && o.folder + '/'}
          {preview}
        </p>
        <p>
          保留 {'{id}'} 和 {'{num}'} 可区分同帖的多份媒体。没有发布日期或作者时，使用来源域名等可用信息。
        </p>
      </Fold>
    </div>
  )
}

export function ArchiveToggle() {
  const { o } = useContext(Form)
  return o.type === 'live' && o.mode === 'video' ? (
    <span className="md-hint">每场直播分别保存</span>
  ) : (
    <Toggle name="archive">增量去重</Toggle>
  )
}
