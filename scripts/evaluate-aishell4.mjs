// Reproduce the checked-in public benchmark with local files. No network,
// user workspace, transcript output, training, or reference-assisted cuts.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { mediaTools } from '../server/media/tools.mjs'
import { audioInputFlags } from '../server/speech-formats.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'
import { pcmFrames, replayCaptions } from './evaluate-captions.mjs'
import { measuredQuantities } from '../shared/speech-numbers.mjs'
import {
  characters,
  referenceTurns,
  orderedTexts,
  scoreSpeakers,
  scoreSpeakerText,
  scoreText,
} from './evaluate-meeting.mjs'

const exec = promisify(execFile)

// These excerpts start in a gap. Keep the same onset convention as the
// scorer and clip speaker coverage at both edges of a longer recording.
export function excerptLabels(grid, rttm, start, end) {
  const rows = grid.matchAll(/xmin\s*=\s*([\d.]+)\s+xmax\s*=\s*([\d.]+)\s+text\s*=\s*"([^"\n]*)"/g)
  const labels = []
  for (const [, a, b, text] of rows) {
    if (!text.trim() || Number(a) < start || Number(a) >= end) continue
    labels.push(`xmin = ${(+a - start).toFixed(7)}\nxmax = ${(+b - start).toFixed(7)}\ntext = "${text}"`)
  }
  const speakers = []
  for (const row of rttm.trim().split(/\r?\n/u)) {
    const fields = row.trim().split(/\s+/u)
    if (fields[0] !== 'SPEAKER') continue
    const a = +fields[3]
    const b = a + Number(fields[4])
    if (a >= end || b <= start) continue
    fields[3] = (Math.max(start, a) - start).toFixed(6)
    fields[4] = (Math.min(end, b) - Math.max(start, a)).toFixed(6)
    speakers.push(fields.join(' '))
  }
  return { grid: labels.join('\n'), rttm: speakers.join('\n') }
}

// Evaluation-only vocabulary, frozen before scoring the held-out rooms.
// Match the longest name at a position once. Never prompt the recognizer.
const glossary = `营业额 销售 销售额 销售目标 销售金额 销售主管 市场 预算 开支 业务 费用 订单 合同 营销 服务 方案 项目 价格
业绩 货架 品牌 产品 计划 安全 生产 超市 商场 经理 主任 主管 总经理 厂长 部门 公司 董事长 顾客
客户 领导 负责人 供应商 员工 人员 开发 设计 维护 司机 运营 管理 教师 教育 学校 招生 学费 家长
学生 校长 幼儿园 食堂 伙食 老师 交通 交警 事故 道路 执法 交警队 责任 警察 车主 车辆 安保 家电
生鲜 服装 水果 电子 采购 质量 营业 经营 库存 压力 社区 活动 资金 服务员 任务 卫生 消防 技术
维修 设备 报表 制度 建议 消费者 物业 装修 工程 问题 处理 解决 信息 广告 保险 培训 政策 奖金
工资 招聘 团队 通知 工作人员 人力资源 合作 进度 发展 措施 要求`
export const evaluationWords = glossary.split(/\s+/u)
const lexicon = new RegExp(
  evaluationWords
    .slice()
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gu',
)

// One-to-one matches in order. Retain both denominators so repeating the
// same term or quantity cannot inflate precision and recall together.
function orderedHits(reference, predicted) {
  const row = new Uint32Array(predicted.length + 1)
  for (const key of reference) {
    let diag = 0
    for (let i = 1; i < row.length; i++) {
      const old = row[i]
      row[i] = key === predicted[i - 1] ? diag + 1 : Math.max(old, row[i - 1])
      diag = old
    }
  }
  return { matched: row.at(-1), reference: reference.length, predicted: predicted.length }
}

// Supplemental recall by reference turn. CER still scores the full text
// in onset order. Count adjacent characters within one utterance, near
// the same time. Never reuse one prediction for two simultaneous voices.
export function pairCoverage({ durationMs, segments }, grid) {
  const refs = referenceTurns(grid).filter((r) => r.startMs < durationMs && characters(r.text).length)
  const bins = { solo: { matched: 0, reference: 0 }, overlapping: { matched: 0, reference: 0 } }
  const heard = new Map()
  function pairs(text) {
    const chars = characters(text)
    return chars.slice(1).map((c, i) => chars[i] + c)
  }
  for (const row of segments.toSorted((a, b) => a.endMs - b.endMs)) {
    if (row.startMs >= durationMs) continue
    for (const key of pairs(row.text)) {
      if (!heard.has(key)) heard.set(key, [])
      heard.get(key).push(row)
    }
  }
  const overlap = (a, b) => Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs)
  for (const row of refs.sort((a, b) => a.endMs - b.endMs)) {
    const shared = refs.some((r) => row !== r && overlap(r, row) >= 300)
    const count = shared ? bins.overlapping : bins.solo
    for (const key of pairs(row.text)) {
      count.reference++
      const remaining = heard.get(key)
      if (!remaining?.length) continue
      const index = remaining.findIndex((r) => overlap(row, r) > -250)
      if (index < 0) continue
      remaining.splice(index, 1)
      count.matched++
    }
  }
  return bins
}

export function scoreFields(data, grid) {
  return { ...scoreWords(...orderedTexts(data, grid, '，')), pairs: pairCoverage(data, grid) }
}

export function scoreWords(reference, predicted, termsPattern = lexicon) {
  // Keep a boundary between turns so adjacent numbers never fuse.
  const texts = [reference, predicted].map((s) => s.normalize('NFKC').replace(/<[^>]*>/gu, ''))
  const terms = termsPattern && orderedHits(...texts.map((s) => s.match(termsPattern) || []))
  const facts = texts.map(measuredQuantities)
  const quantities = orderedHits(...facts)
  // Preserve the full metric. Also separate the very frequent indefinite
  // “一个” from explicit amounts, dates and other unit counts.
  const excludingYiGe = orderedHits(...facts.map((items) => items.filter((k) => k !== '个=1')))
  return { ...(terms && { terms }), quantities, excludingYiGe }
}

async function* checkedFrames(clip, input, ffmpeg) {
  const hash = createHash('sha256')
  for await (const pcm of pcmFrames(input, ffmpeg)) {
    hash.update(pcm)
    yield pcm
  }
  if (hash.digest('hex') !== clip.sha256PCM)
    throw Error(clip.key + ' 解码结果有差异，请检查来源和 FFmpeg 版本。')
}

// AliMeeting Eval has one tier per speaker, no separate RTTM in the
// far-field folder. Flatten by onset, then end and tier. Don't use any
// of this information for cutting speech or choosing a model.
export function farFieldLabels(key, text, end) {
  const rows = []
  const tiers = text.split(/item\s*\[\s*\d+\s*\]\s*:/u).slice(1)
  for (const [speaker, tier] of tiers.entries()) {
    for (const turn of referenceTurns(tier)) {
      const a = turn.startMs / 1000
      const b = turn.endMs / 1000
      const value = turn.text.replaceAll('""', '').trim()
      if (a >= end || !value) continue
      if (!(a >= 0 && a < b && b <= end)) throw Error(key + ' 的时间标注有误或跨过片段终点。')
      rows.push({ a, b, speaker, value })
    }
  }
  if (!rows.length) throw Error(key + ' 未发现有效的标注。')
  rows.sort((x, y) => x.a - y.a || x.b - y.b || x.speaker - y.speaker)
  return {
    grid: rows
      .map(({ a, b, value }) => `xmin = ${a.toFixed(7)}\nxmax = ${b.toFixed(7)}\ntext = "${value}"`)
      .join('\n'),
    rttm: rows
      .map(
        ({ a, b, speaker }) =>
          `SPEAKER ${key} 1 ${a.toFixed(7)} ${(b - a).toFixed(7)} <NA> <NA> speaker${speaker} <NA> <NA>`,
      )
      .join('\n'),
  }
}

// Bind the transcript AND the timed speaker labels to the same excerpt as
// the audio. Score the canonical form for raw and pre-cut files alike.
export function checkedLabels(clip, labels) {
  const digest = createHash('sha256')
    .update(labels.grid + '\n\n' + labels.rttm)
    .digest('hex')
  if (digest !== clip.sha256Labels) throw Error(clip.key + ' 标注校验失败，请核对时间范围和版本。')
  return labels
}

async function labelsFor(source, clip, prepared) {
  const { key, name, start, end } = clip
  if (!prepared && clip.group === 'external') {
    const raw = await readFile(resolve(source, 'textgrid_dir', clip.labelFile))
    if (createHash('sha256').update(raw).digest('hex') !== clip.sha256Grid)
      throw Error(key + ' 标注校验失败。')
    const { grid, rttm } = farFieldLabels(key, new TextDecoder('utf-8', { fatal: true }).decode(raw), end)
    return checkedLabels(clip, excerptLabels(grid, rttm, 0, end))
  }
  const stem = prepared ? resolve(source, key) : resolve(source, 'TextGrid', name)
  return checkedLabels(
    clip,
    excerptLabels(
      await readFile(stem + '.TextGrid', 'utf8'),
      await readFile(stem + '.rttm', 'utf8'),
      prepared ? 0 : start,
      prepared ? end - start : end,
    ),
  )
}

if (import.meta.main) {
  const [source, subset = 'all', ...flags] = process.argv.slice(2)
  const prepared = flags.includes('--prepared')
  const verify = flags.includes('--verify')
  const group = subset.split('-', 1)[0]
  const external = group === 'external' || group === 'ali'
  const independent = group === 'independent'
  let catalog = 'meeting-samples.json'
  if (independent) catalog = 'meeting-independent-samples.json'
  else if (group === 'dense') catalog = 'meeting-overlap-samples.json'
  else if (external || group === 'archive' || group === 'middle') catalog = 'meeting-additional-samples.json'
  const records = JSON.parse(await readFile(new URL('../docs/' + catalog, import.meta.url), 'utf8'))
  const selected = records.filter(
    (c) =>
      subset === 'all' ||
      (subset === 'base' && c.group !== 'cross') ||
      c.group === subset ||
      c.key === subset,
  )
  if (!source || !selected.length || flags.some((f) => !['--prepared', '--verify'].includes(f)))
    throw Error(
      '用法 npm run speech:corpus -- 测试目录 [all|base|dev|long|blind|cross|archive|middle|external|independent|dense|片段编号] [--verify] [--prepared]',
    )
  const { ffmpegDir } = await mediaTools()
  if (!ffmpegDir) throw Error('请先安装本机 FFmpeg。')
  const ffmpeg = join(ffmpegDir, 'ffmpeg')
  const status = verify ? null : await speechStatus()
  if (!verify && !status.ready) throw Error('请先安装本机语音模型。')
  const options = !verify && {
    language: 'zh-en',
    speakers: 0,
    review: status.review,
    precision: status.precision,
    events: status.events,
    fireRed: status.fireRed,
    speakerReview: status.speakerReview,
  }
  const directory = await mkdtemp(join(tmpdir(), 'soulstack-evaluation-'))
  const worker = verify ? null : createSpeechWorker()
  let chars = 0,
    live = 0,
    saved = 0,
    attributed = 0,
    attributedChars = 0
  try {
    for (const clip of selected) {
      const { name, key, start, end } = clip
      // Additional sessions are stratified across three room sizes.
      // Use only channel zero of each original microphone array.
      let root = source
      if (independent && !prepared) {
        const room = /^\d{8}_([LMS])_R\d+S\d+C01$/u.exec(name)?.[1]
        if (!room) throw Error('无效的会议样本编号。')
        root = resolve(source, 'train_' + room)
      }
      const input = prepared ? resolve(source, key + '.wav') : join(directory, 'clip.wav')
      if (!prepared)
        await exec(ffmpeg, [
          '-nostdin',
          '-v',
          'error',
          ...audioInputFlags,
          '-i',
          external ? resolve(source, 'audio_dir', name + '.wav') : resolve(root, 'wav', name + '.flac'),
          ...(external || independent ? ['-af', 'pan=mono|c0=c0'] : []),
          '-ss',
          String(start),
          '-t',
          (end - start).toFixed(4),
          '-ac',
          '1',
          '-ar',
          '16000',
          '-y',
          input,
        ])
      const audio = checkedFrames(clip, input, ffmpeg)
      if (verify) {
        for await (const _ of audio) {
          /* digest only */
        }
        const labels = await labelsFor(root, clip, prepared)
        if (!referenceTurns(labels.grid).length || !labels.rttm.trim()) throw Error(key + ' 缺少标注。')
        console.log(key, 'PCM 和标注校验通过')
        continue
      }
      const captions = await replayCaptions(audio, worker, options)
      const began = performance.now()
      const final = await worker.run({ input, ffmpeg, options })
      const elapsedMs = Math.round(performance.now() - began)
      // Open labels only after both recognizers have completed.
      const { grid, rttm } = await labelsFor(root, clip, prepared)
      const a = scoreText(captions, grid)
      const b = scoreText(final, grid)
      const bySpeaker = scoreSpeakerText(final, grid, rttm)
      if (bySpeaker) {
        attributed += bySpeaker.speakerTextErrors
        attributedChars += b.referenceChars
      }
      chars += a.referenceChars
      live += a.errors
      saved += b.errors
      console.log(
        JSON.stringify({
          key,
          live: { ...a, ...scoreFields(captions, grid), ...captions.metrics },
          saved: {
            ...b,
            ...scoreFields(final, grid),
            ...scoreSpeakers(final, rttm),
            ...bySpeaker,
            elapsedMs,
            recognition: final.recognition,
          },
        }),
      )
    }
    if (chars)
      console.log(
        JSON.stringify({
          chars,
          live,
          saved,
          liveCER: +((100 * live) / chars).toFixed(2),
          savedCER: +((100 * saved) / chars).toFixed(2),
          attributedChars,
          cpCER: attributedChars === chars ? +((100 * attributed) / chars).toFixed(2) : null,
        }),
      )
  } finally {
    worker?.close()
    await rm(directory, { recursive: true, force: true })
  }
}
