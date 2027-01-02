import { access, copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { check } from './db.mjs'
import { installSpeakerReview, speakerReviewStatus, setSpeakerReview } from './speech-speakers.mjs'
import { fireRedStatus, installFireRed, setFireRedMode } from './speech-fire-red.mjs'
import {
  installPrecision,
  precisionStatus,
  setPrecisionMode,
  verifiedFile,
} from './speech-precision-pack.mjs'

const exec = promisify(execFile)
const files = {
  'model.int8.onnx': 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
  'tokens.txt': 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
  'segmentation.onnx': '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079',
  'silero.onnx': '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
  'speaker.onnx': '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b',
}
const reviewFiles = {
  'model.int8.onnx': '53813ee1d41722cc6370a571c887e6d0b391d25b8312cf714a31af85ea603812',
  'tokens.txt': '59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6',
}
const soundFiles = {
  'model.int8.onnx': '69304b8a1b96bbe6b7d16c24079f0732c65faf3568a14cb82a8238c709afe76c',
  'class_labels_indices.csv': 'cdd1049833c4b86127c2773ac0d14a2754b6a6d0d1798002ed5c66e699708429',
}
const soundUrl =
  'https://huggingface.co/k2-fsa/sherpa-onnx-zipformer-small-audio-tagging-2024-04-15/resolve/c24f9d0fdf7d0b8c0c4f9733aa0cac51fda10c95/'
const soundsDisabled = () => join(speechDir(), '.meeting-sounds-disabled')
const secondary = 'sherpa-onnx-paraformer-zh-int8-2025-10-07'
const asr = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'
const segment = 'sherpa-onnx-pyannote-segmentation-3-0'
const url = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/'
const base = () => join(process.env.SOUL_HOME || join(homedir(), '.local/share/soulstack'), 'speech-models')
export const speechDir = () => process.env.SOULSTACK_SPEECH_DIR || join(base(), 'v1')
async function verify(path, expected) {
  const s = await stat(path)
  if (!s.isFile() || s.size > 280 * 1024 * 1024) return false
  // Concurrent requests at launch must share the same digest check.
  return verifiedFile(path, { size: s.size, hash: expected })
}
async function valid(dir, manifest = files) {
  return (
    await Promise.all(
      Object.entries(manifest).map(([file, digest]) => verify(join(dir, file), digest).catch(() => false)),
    )
  ).every(Boolean)
}
let installing
export async function speechStatus({ interactive = false } = {}) {
  const ready = await valid(speechDir())
  const review = ready && (await valid(join(speechDir(), 'zh-review'), reviewFiles))
  const [extra, meeting, eventsInstalled, speakers] = await Promise.all([
    precisionStatus(speechDir()),
    fireRedStatus(speechDir()),
    valid(join(speechDir(), 'meeting-sounds-v1'), soundFiles),
    // Neither warm-up nor live captions read the offline speaker model.
    interactive ? { speakerReview: false } : speakerReviewStatus(speechDir()),
  ])
  const events =
    ready &&
    eventsInstalled &&
    (await access(soundsDisabled()).then(
      () => false,
      (e) => e.code === 'ENOENT',
    ))
  return {
    ...extra,
    ...meeting,
    ...speakers,
    speakerReview: ready && extra.precision && speakers.speakerReview,
    eventsInstalled,
    events,
    fireRed: ready && meeting.fireRed,
    precision: ready && extra.precision,
    ready,
    review,
    installing: !!installing,
    canInstall: !process.env.SOULSTACK_SPEECH_DIR,
    engine:
      (meeting.fireRed && ready ? 'FireRedASR2 · ' : '') +
      (extra.precision && ready ? 'Qwen3-ASR 1.7B · ' : '') +
      'SenseVoice · Silero · pyannote · 3D-Speaker' +
      (review ? ' · Paraformer' : '') +
      (events ? ' · Zipformer' : '') +
      (ready && extra.precision && speakers.speakerReview ? ' · MOSS' : ''),
  }
}

async function install(source, pack) {
  check(!process.env.SOULSTACK_SPEECH_DIR, '请在自定义语音模型目录内完成安装。')
  if (pack !== 'base') check(await valid(speechDir()), '请先安装基础语音模型。')
  const [target, manifest] = {
    base: [speechDir(), files],
    review: [join(speechDir(), 'zh-review'), reviewFiles],
    events: [join(speechDir(), 'meeting-sounds-v1'), soundFiles],
  }[pack]
  if (await valid(target, manifest)) return
  await mkdir(base(), { recursive: true, mode: 0o700 })
  const tmp = await mkdtemp(join(base(), 'install-'))
  const folder = join(tmp, 'verified')
  await mkdir(folder, { mode: 0o700 })
  async function download(relative, name, digest) {
    const path = join(tmp, name)
    await exec(
      '/usr/bin/curl',
      [
        '-q',
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '-fsSL',
        '--max-filesize',
        '240000000',
        '--retry',
        '2',
        '--connect-timeout',
        '15',
        '--max-time',
        '600',
        (pack === 'events' ? soundUrl : url) + relative,
        '-o',
        path,
      ],
      { timeout: 900000 },
    )
    check(await verify(path, digest), '语音模型校验失败，未启用该文件。', 502)
    return path
  }
  try {
    if (source) {
      for (const name of Object.keys(manifest)) await copyFile(join(source, name), join(folder, name))
    } else if (pack === 'events') {
      for (const [name, hash] of Object.entries(soundFiles)) {
        const file = await download(name + '?download=true', name, hash)
        await rename(file, join(folder, name))
      }
    } else if (pack === 'review') {
      const file = await download(
        'asr-models/' + secondary + '.tar.bz2',
        'para.tar.bz2',
        'a071ee5419e14adb34d7f970ab98105a45e6608018b168f023ca2e4810744abe',
      )
      await exec(
        '/usr/bin/tar',
        [
          '-xf',
          file,
          '-C',
          folder,
          '--strip-components',
          '1',
          secondary + '/model.int8.onnx',
          secondary + '/tokens.txt',
        ],
        { timeout: 120000 },
      )
    } else {
      const voice = await download(
        'asr-models/' + asr + '.tar.bz2',
        'asr.tar.bz2',
        '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e',
      )
      await exec(
        '/usr/bin/tar',
        [
          '-xf',
          voice,
          '-C',
          folder,
          '--strip-components',
          '1',
          asr + '/model.int8.onnx',
          asr + '/tokens.txt',
        ],
        { timeout: 120000 },
      )
      const seg = await download(
        'speaker-segmentation-models/' + segment + '.tar.bz2',
        'speaker.tar.bz2',
        '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488',
      )
      await exec('/usr/bin/tar', ['-xf', seg, '-C', tmp, segment + '/model.onnx'], { timeout: 30000 })
      await rename(join(tmp, segment, 'model.onnx'), join(folder, 'segmentation.onnx'))
      for (const [name, relative] of [
        ['silero.onnx', 'asr-models/silero_vad.onnx'],
        [
          'speaker.onnx',
          'speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
        ],
      ]) {
        const path = await download(relative, name, files[name])
        await rename(path, join(folder, name))
      }
    }
    check(await valid(folder, manifest), '本机语音模型不完整或版本不符，未启用。', 502)
    if (await valid(target, manifest)) return
    const previous = join(base(), 'previous-' + Date.now())
    const replaced = await rename(target, previous).then(
      () => true,
      (e) => {
        if (e.code !== 'ENOENT') throw e
        return false
      },
    )
    try {
      await rename(folder, target)
    } catch (e) {
      if (replaced) await rename(previous, target)
      throw e
    }
  } catch (error) {
    if (error.status) throw error
    check(false, '没有安装成功，请检查网络与可用空间后重试。原有录音已保留。', 503)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
export async function configureMeetingSounds(enabled) {
  check(!process.env.SOULSTACK_SPEECH_DIR, '请在自定义语音模型目录内管理环境声复核。')
  check(
    typeof enabled === 'boolean' && (await valid(join(speechDir(), 'meeting-sounds-v1'), soundFiles)),
    '请先安装环境声复核。',
  )
  if (enabled) await rm(soundsDisabled(), { force: true })
  else await writeFile(soundsDisabled(), '', { mode: 0o600 })
  return speechStatus()
}

export async function setupMeetingSounds(source) {
  await runInstall(async () => {
    await install(source, 'events')
    await rm(soundsDisabled(), { force: true })
  })
  return speechStatus()
}

export async function configureFireRed(enabled) {
  check(!process.env.SOULSTACK_SPEECH_DIR, '请在自定义语音模型目录内管理中文识别。')
  await setFireRedMode(speechDir(), enabled)
  return speechStatus()
}

export async function setupFireRed(source) {
  check(!process.env.SOULSTACK_SPEECH_DIR, '请在自定义语音模型目录内完成安装。')
  await runInstall(async () => {
    check(await valid(speechDir()), '请先安装基础语音模型。')
    await installFireRed(speechDir(), source)
  })
  return speechStatus()
}

export async function configureSpeakerReview(enabled) {
  check(!process.env.SOULSTACK_SPEECH_DIR, '请在自定义语音模型目录内管理说话人复核。')
  if (enabled) check((await precisionStatus(speechDir())).precision, '请先开启高精度识别。')
  await setSpeakerReview(speechDir(), enabled)
  return speechStatus()
}

export async function setupSpeakerReview(source) {
  check(!process.env.SOULSTACK_SPEECH_DIR, '请在自定义语音模型目录内完成安装。')
  await runInstall(async () => {
    check(await valid(speechDir()), '请先安装基础语音模型。')
    check((await precisionStatus(speechDir())).precision, '请先开启高精度识别。')
    await installSpeakerReview(speechDir(), source)
  })
  return speechStatus()
}

export async function configurePrecision(enabled) {
  check(!process.env.SOULSTACK_SPEECH_DIR, '请在自定义语音模型目录内管理精度。')
  await setPrecisionMode(speechDir(), enabled)
  return speechStatus()
}

export async function setupPrecision(source) {
  check(!process.env.SOULSTACK_SPEECH_DIR, '请在自定义语音模型目录内完成安装。')
  await runInstall(async () => {
    check(await valid(speechDir()), '请先安装基础语音模型。')
    await installPrecision(speechDir(), source)
  })
  return speechStatus()
}

// Requests for different optional packs can arrive together. Each one
// must actually check its own files after the previous install has finished.
async function runInstall(task) {
  while (installing) await installing.catch(() => {})
  installing = task().finally(() => {
    installing = null
  })
  return installing
}

export async function setupSpeech(source, review = false) {
  await runInstall(() => install(source, review ? 'review' : 'base'))
  return speechStatus()
}
