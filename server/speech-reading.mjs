import { restoreSpeech } from './meeting-omissions.mjs'
import { mandarinReading, toneReading } from './meeting-mandarin.mjs'
import { reviewIdentifier } from './meeting-identifiers.mjs'
import {
  checkWord,
  recheckLatin,
  recheckConnector,
  uncertainPhrase,
  recheckUnclear,
  disputedScale,
  restoredUnit,
  restoredCount,
  possibleCount,
} from './meeting-proof.mjs'
import { audioLanguages, speechTerms } from '../shared/speech.mjs'
import { voiceDirective } from '../shared/voice-activity.mjs'

const languages = {
  zh: 'Chinese',
  auto: 'Chinese',
  en: 'English',
  yue: 'Cantonese',
  ja: 'Japanese',
  ko: 'Korean',
}

function readingLanguage(language, fast) {
  if (language !== 'zh-en') return languages[audioLanguages[language]]
  // A lone initial or word is unreliable on a hesitation or background noise.
  const english = /[a-z]+[\s,]+[a-z]+/i.test(fast)
  const chinese = /\p{Script=Han}/u.test(fast)
  // Automatic language selection can translate a mixed utterance. Keep
  // Chinese as the anchor for code-switching, English for English turns.
  return english && !chinese ? 'English' : 'Chinese'
}

// A recognizer may use explicitly supplied spellings, never the conversation,
// other notes, meeting title, action items, identities or expected numbers.
export function vocabulary(terms = '') {
  const spellings = [
    ...speechTerms(terms).map(([, to]) => to),
    ...terms.split(/[\n;；,，、]/u).filter((line) => !/[=→]/u.test(line)),
  ]
  const names = new Set()
  let length = 0
  for (const item of spellings) {
    const name = item.trim()
    if (!/^[\p{L}][\p{L}\p{M}\p{N}. +&_-]{1,28}$/u.test(name) || names.has(name)) continue
    if (length + name.length > 180 || names.size >= 24) break
    names.add(name)
    length += name.length
  }
  return [...names].join('、')
}

const words = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{N}\p{L}]/gu, '')

// A token limit can cut off the last item of a copied glossary. Look
// for a run of four consecutive entries missing from the fast reading,
// including a run embedded in a sentence. A real roll call can still
// be confirmed by re-reading the same audio without any hints.
function copiedVocabulary(clean, context, fast) {
  if (!context || !clean) return false
  const direct = words(fast)
  if (clean === direct) return false
  const terms = context.split('、').map(words)
  if (clean === terms.join('')) return true
  for (let i = 0; i + 4 <= terms.length; i++) {
    const sequence = terms.slice(i, i + 4).join('')
    if (clean.includes(sequence) && !direct.includes(sequence)) return true
  }
  return false
}

// Generative decoders can occasionally copy a hint or loop on short or
// noisy signals. Do not promote these to commands or meeting evidence.
export function preciseText(value, duration, context, fast) {
  if (typeof value !== 'string' || value.length > 3000 || /<\||\|>/u.test(value)) return ''
  const text = value.trim()
  const clean = words(text)
  if (!clean || clean.length > 26 * duration + 12) return ''
  if (/(.{1,14})\1{6,}/u.test(clean)) return ''
  if (copiedVocabulary(clean, context, fast)) return ''
  return text
}

// Very short replies have little context. For plain Mandarin, keep the
// original only when an independent decoder hears the same words. Never
// use this vote for quantities, commands in calls or user-supplied terms.
function plainReply(value) {
  const clean = words(value)
  return /^\p{Script=Han}{1,4}$/u.test(clean) && !/[零〇一二两三四五六七八九十百千万亿]/u.test(clean)
}

export function recognitionPass(
  { precision, language, terms, review, fireRed, preview },
  read,
  interactive = false,
  verifyReply,
) {
  const stats = { refined: 0, fast: 0, fallback: 0 }
  let heardQwen = false
  let readings = []
  let quality
  let revision
  const useMandarin = fireRed && (!preview || precision) && !interactive && ['zh', 'zh-en'].includes(language)
  if (useMandarin) Object.assign(stats, { fireRed: 0, fireRedFallback: 0 })
  const context = precision ? vocabulary(terms) : ''
  const canReview = verifyReply && review && !interactive && ['zh', 'zh-en'].includes(language)
  const checkReply = canReview && !context
  const manual = canReview && terms ? speechTerms(terms).flat() : []
  const reserved = (s) => manual.some((word) => s.includes(word))
  async function confirmedReply(samples, fast, text) {
    if (
      !checkReply ||
      samples.length > 24000 ||
      !plainReply(fast) ||
      !plainReply(text) ||
      words(fast) === words(text)
    )
      return false
    try {
      return words(await verifyReply(samples)) === words(fast)
    } catch {
      // Optional verification should never discard a usable transcript.
      return false
    }
  }
  async function choose(samples, fast, { speech = false, wordClock } = {}) {
    // Only a confirmed speech event that also passed VAD can rescue a blank.
    // Never supply hints for a missing phrase. Require both independent
    // decoders to agree exactly, including negations and every digit.
    readings = []
    quality = undefined
    revision = undefined
    let proof = ''
    if (!fast) {
      if (
        !speech ||
        !canReview ||
        !(precision || useMandarin) ||
        samples.length < 4800 ||
        samples.length > 480000
      )
        return ''
      try {
        proof = words(await verifyReply(samples))
      } catch {
        return ''
      }
      if (proof.length < 2 || /^(.)\1+$/u.test(proof)) return ''
    }
    if ((precision || useMandarin) && samples.length <= 480000 && !(interactive && voiceDirective(fast))) {
      const pcm =
        samples instanceof Int16Array
          ? samples
          : Int16Array.from(samples, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32768))))
      let hints = proof ? '' : context
      const locale = interactive ? languages[audioLanguages[language]] : readingLanguage(language, fast)
      const result = await read({ pcm, language: locale, context: hints })
      const duration = samples.length / 16000
      let first = preciseText(result?.text, duration, hints, fast)
      if (
        !first &&
        precision &&
        !interactive &&
        !preview &&
        hints.includes('、') &&
        typeof result?.text === 'string' &&
        result.text.length <= 3000 &&
        copiedVocabulary(words(result.text), hints, fast)
      ) {
        stats.vocabularyRetries = (stats.vocabularyRetries || 0) + 1
        hints = ''
        try {
          const retry = await read({ pcm, language: locale, context: '', spelling: true })
          first = preciseText(retry?.text, duration, '', fast)
        } catch {
          // The independent Mandarin and fast readings remain available.
        }
      }
      if (first) heardQwen = true
      else if (precision && !result?.fireRedOnly) stats.fallback++
      let text = first
      if (
        first &&
        locale === 'English' &&
        language === 'zh-en' &&
        precision &&
        checkReply &&
        !terms &&
        !preview
      ) {
        const replacement = await recheckConnector(
          first,
          fast,
          () => verifyReply(samples),
          async () => {
            const context = '中英混合对话'
            const retry = await read({ pcm, language: 'Chinese', context, spelling: true })
            return preciseText(retry?.text, duration, context, fast)
          },
        )
        if (replacement) {
          revision = { previous: first, reason: '中英切换待复核' }
          text = replacement
          stats.languageRevised = (stats.languageRevised || 0) + 1
        }
      }
      if (useMandarin && locale === 'Chinese') {
        const raw = result?.fireRedText
        const other = raw === '<sil>' ? raw : preciseText(raw, duration, '', fast)
        // A padded retry is provisional. Require another pass to hear
        // the entire answer before letting it replace normal speech.
        const supported =
          !result?.fireRedRetried ||
          [first, fast, proof].some((candidate) => candidate && words(candidate) === words(other))
        if (other && supported) {
          stats.fireRed++
          if (result.fireRedBackend === 'mlx') stats.fireRedMlx = (stats.fireRedMlx || 0) + 1
          text = mandarinReading(other, first, fast, hints)
          if (first && other !== '<sil>' && canReview) {
            readings = [first, other]
            quality = result.fireRedQuality
          }
          if (quality?.poor && !hints && !preview && !reserved(text) && words(text) === other) {
            const stable = await recheckUnclear(other, first, pcm, async (shifted) => {
              const retry = await read({ pcm: shifted, language: locale, context: '', spelling: true })
              return preciseText(retry?.text, duration, '', fast)
            })
            if (stable && !reserved(stable)) {
              revision = { previous: text, reason: '发音待复核' }
              text = stable
              stats.reheard = (stats.reheard || 0) + 1
            }
          }
          if (readings.length && !revision && text === first && hints && !preview && !reserved(first)) {
            const spelling = await recheckLatin(first, hints, fast, other, async (context) => {
              const retry = await read({ pcm, language: locale, context, spelling: true })
              return preciseText(retry?.text, duration, context, fast)
            })
            if (spelling && !reserved(spelling)) {
              revision = { previous: first, reason: '术语待复核' }
              text = spelling
              stats.spellingRevised = (stats.spellingRevised || 0) + 1
            }
          }
          if (
            !revision &&
            canReview &&
            !context &&
            !preview &&
            result.fireRedBackend === 'mlx' &&
            words(text) === other &&
            !reserved(text) &&
            !reserved(first)
          ) {
            const restored = await restoreSpeech({
              text,
              first,
              fast,
              pcm,
              wordClock,
              verify: () => verifyReply(samples),
              listen: async (slice, second) => {
                const retry = await read({
                  pcm: slice,
                  language: locale,
                  context: '',
                  ...(second ? { spelling: true } : { passage: true }),
                })
                return preciseText(second ? retry?.text : retry?.fireRedText, slice.length / 16000, '', '')
              },
              lastWordMs: quality?.lastWordMs,
            })
            if (restored && !reserved(restored)) {
              revision = { previous: text, reason: '漏句待复核' }
              text = restored
              stats.restoredSpeech = (stats.restoredSpeech || 0) + 1
            }
          }
          if (text && canReview && result.numberReading && words(text) === words(other)) {
            const alternate = toneReading(text, result.numberReading.text)
            if (alternate) {
              readings = [first, other, alternate]
              if (result.numberReading.prefer === true) {
                text = alternate
                stats.toneRevised = (stats.toneRevised || 0) + 1
              }
            }
          }
          if (!text) return ''
        } else stats.fireRedFallback++
      }
      if (proof && words(text) !== proof) return ''
      const lostChinese =
        !interactive &&
        language === 'zh-en' &&
        /\p{Script=Han}{3}/u.test(fast) &&
        !/\p{Script=Han}/u.test(text)
      if (text && !lostChinese) {
        if (await confirmedReply(samples, fast, text)) {
          stats.fast++
          return fast
        }
        stats.refined++
        return text
      }
    }
    stats.fast++
    return fast
  }
  function summary() {
    const engine = stats.fireRed
      ? heardQwen
        ? 'FireRedASR2 + Qwen3-ASR 1.7B'
        : 'FireRedASR2'
      : stats.refined
        ? 'Qwen3-ASR 1.7B'
        : 'SenseVoice Small'
    return { ...stats, engine }
  }
  function noteSpeakers(accepted) {
    const key = accepted ? 'speakerReviews' : 'speakerReviewFallback'
    stats[key] = (stats[key] || 0) + 1
  }
  function noteContext(revised) {
    stats.contextRevised = (stats.contextRevised || 0) + revised
  }
  // The CPU verifier runs concurrently with a caption. Use it once it
  // arrives, without delaying the next fast preview or re-decoding it.
  function confirm(text, fast, proof) {
    if (revision) return { text, ...revision }
    if (readings.length !== 2 || preview) return { text }
    const [first, raw] = readings
    const code = reviewIdentifier(
      { text, first, raw, fast, proof, context, fromMandarin: words(text) === raw },
      reserved,
    )
    if (code) {
      if (code.text !== text) stats.codeRevised = (stats.codeRevised || 0) + 1
      return code
    }
    const checked = checkWord(text, first, fast, proof, context)
    if (reserved(text) || reserved(checked)) return { text }
    if (checked === text) {
      if (words(text) !== raw) return { text }
      const witnesses = [first, fast, proof]
      const unit = !context && restoredUnit(text, raw, quality, witnesses)
      if (unit && !reserved(unit)) {
        stats.unitRevised = (stats.unitRevised || 0) + 1
        return { text: unit, previous: text, reason: '数量单位待复核' }
      }
      const count = !context && restoredCount(text, raw, quality, first, fast, proof)
      if (count && !reserved(count)) {
        stats.unitRevised = (stats.unitRevised || 0) + 1
        return { text: count, previous: text, reason: '数量单位待复核' }
      }
      if (!context && !reserved(first) && possibleCount(raw, first, quality))
        return { text, previous: first, reason: '数量单位待复核' }
      const scale = disputedScale(raw, witnesses)
      if (scale) return { text, phrase: scale, reason: '数字待复核' }
      const phrase = quality && uncertainPhrase(raw, quality, witnesses)
      return phrase ? { text, phrase } : { text }
    }
    stats.spellingRevised = (stats.spellingRevised || 0) + 1
    return { text: checked, previous: text }
  }
  return { choose, confirm, summary, noteSpeakers, noteContext, readings: () => readings }
}
