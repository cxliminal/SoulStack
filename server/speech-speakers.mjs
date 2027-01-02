// Optional meeting speaker verification. The pinned file is numerical
// weights only. Inference shares the already-installed local MLX runtime.
import { constants } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { check } from './db.mjs'
import { verifiedFile, weights } from './speech-precision-pack.mjs'

const folder = 'moss-speakers-bf16-v1'
const name = 'model-00000-of-00001.safetensors'
const asset = {
  size: 1817113576,
  hash: '9a0ceb4ab7330357db3ff583dba8d83625d5b733b00e1d55d6970e11b07026c4',
  rangeKey: true,
}
const url =
  'https://huggingface.co/OpenMOSS-Team/MOSS-Transcribe-Diarize/resolve/10304d926740cf5a5cee05a268086e3265197910/' +
  name
export const speakerWeights = (dir) => join(dir, folder, name)
const disabled = (dir) => join(dir, '.speaker-review-disabled')
const present = (dir) => verifiedFile(speakerWeights(dir), asset)
const exists = (path) =>
  access(path).then(
    () => true,
    (e) => e.code !== 'ENOENT',
  )
let progress = null,
  lastError = ''

export async function speakerReviewStatus(dir) {
  const installed = await present(dir)
  return {
    speakerReviewInstalled: installed,
    speakerReview: installed && !(await exists(disabled(dir))),
    speakerReviewProgress: progress,
    speakerReviewError: lastError,
  }
}

export async function setSpeakerReview(dir, enabled) {
  check(typeof enabled === 'boolean' && (await present(dir)), '请先安装说话人复核模型。')
  if (enabled) await rm(disabled(dir), { force: true })
  else await writeFile(disabled(dir), '', { mode: 0o600 })
}

export async function installSpeakerReview(dir, source) {
  if (await present(dir)) return setSpeakerReview(dir, true)
  const disk = await statfs(dir)
  check(disk.bavail * disk.bsize > (source ? 1850000000 : 3800000000), '磁盘空间不足，请预留 4 GB 后重试。')
  const target = join(dir, folder)
  const cache = join(dir, '.' + folder + '-downloads')
  const stage = await mkdtemp(join(dir, '.speaker-install-'))
  lastError = ''
  progress = 0
  try {
    const path = join(stage, name)
    if (source) {
      const local = join(source, name)
      check(await verifiedFile(local, asset), '说话人复核模型校验失败。')
      await copyFile(local, path, constants.COPYFILE_FICLONE)
    } else {
      await mkdir(cache, { recursive: true, mode: 0o700 })
      const local = join(cache, name)
      let total = 0
      if (!(await verifiedFile(local, asset)))
        await weights(
          url,
          local,
          asset,
          (n) => {
            total += n
            progress = Math.floor((total * 98) / asset.size)
          },
          8,
        )
      await rename(local, path)
    }
    progress = 99
    check(await verifiedFile(path, asset), '说话人复核模型校验失败。', 502)
    const previous = target + '.previous-' + Date.now()
    const replaced = await exists(target)
    if (replaced) await rename(target, previous)
    try {
      await rename(stage, target)
    } catch (e) {
      if (replaced) await rename(previous, target)
      throw e
    }
    await rm(disabled(dir), { force: true })
    if (!source) await rm(cache, { force: true, recursive: true })
  } catch (error) {
    lastError = error.status ? error.message : '说话人复核模型安装失败，请检查网络和磁盘空间后重试。'
    check(false, lastError, error.status || 503)
  } finally {
    progress = null
    await rm(stage, { force: true, recursive: true })
  }
}
