import { setupMedia } from '../server/media/tools.mjs'
console.log('正在为媒体下载扩展配置独立 Python 环境…')
try {
  const result = await setupMedia()
  console.table(result.versions)
  if (!result.ready) {
    console.error('还需要可用的 ffmpeg 与 ffprobe。可执行 brew install ffmpeg 或设置 SOULSTACK_FFMPEG_DIR。')
    process.exitCode = 1
  } else console.log('媒体下载组件就绪。保存目录为 ' + result.directory)
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
