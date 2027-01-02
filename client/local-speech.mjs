import { encodeWav16k } from '../shared/voice.mjs'

export async function transcribeSamples(
  samples,
  {
    engine = 'local',
    language = 'zh-en',
    caption = false,
    stream = null,
    signal,
    details = false,
    final = details,
    terms,
  } = {},
) {
  const form = new FormData()
  form.append('audio', new Blob([encodeWav16k(samples)], { type: 'audio/wav' }), 'utterance.wav')
  form.append('language', language)
  if (caption) engine = 'local'
  if ((final || (caption && stream)) && engine === 'local' && terms) form.append('terms', terms)
  const timeout = AbortSignal.timeout(45000)
  const endpoint =
    engine === 'local'
      ? '/api/voice/transcribe?engine=local&language=' +
        encodeURIComponent(language) +
        (caption ? '&caption=1' : '') +
        (caption && stream ? '&stream=' + encodeURIComponent(stream) : '') +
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
