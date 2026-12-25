import { encodeWav16k } from '../shared/voice.mjs'

export async function transcribeSamples(
  samples,
  { engine = 'local', language = 'zh-en', signal, details = false, final = details, terms } = {},
) {
  const form = new FormData()
  form.append('audio', new Blob([encodeWav16k(samples)], { type: 'audio/wav' }), 'utterance.wav')
  form.append('language', language)
  if (final && engine === 'local' && terms) form.append('terms', terms)
  const timeout = AbortSignal.timeout(45000)
  const endpoint =
    engine === 'local'
      ? '/api/voice/transcribe?engine=local&language=' +
        encodeURIComponent(language) +
        (final ? '' : '&partial=1')
      : '/api/voice/transcribe'
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'X-Soul-Stack': 'local' },
    body: form,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || '本机语音识别失败。')
  return details ? json : json.text || ''
}
