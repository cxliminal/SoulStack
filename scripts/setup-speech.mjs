import { setupPrecision, setupSpeech } from '../server/speech-models.mjs'
const [mode, directory] = process.argv.slice(2)
const info = mode === '--precision'
  ? await setupPrecision(directory)
  : await setupSpeech(mode === '--review' ? directory : mode, mode === '--review')
console.log('本地语音模型已就绪', info.engine)
