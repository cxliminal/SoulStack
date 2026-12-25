import { focusDay } from './learning.mjs'

export const CARD_TYPES = ['concept', 'feynman', 'mistake']
export const SCHEDULE_MODES = ['sm2', 'ebbinghaus']
export const REVIEW_RATINGS = ['again', 'hard', 'good', 'easy']
export const DEFAULT_EBBINGHAUS_STEPS = [1, 2, 4, 7, 15, 30]

export const RESOURCE_TYPES = ['book', 'course', 'video', 'article', 'paper', 'local']
export const RESOURCE_STATUSES = ['planned', 'in_progress', 'completed']
export const BLOCKER_STATUSES = ['open', 'resolved']

export function addDaysIso(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return dt.toISOString().slice(0, 10)
}

export function normalizeEbbinghausSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) return [...DEFAULT_EBBINGHAUS_STEPS]
  const clean = [
    ...new Set(
      steps.map((n) => Math.round(Number(n))).filter((n) => Number.isInteger(n) && n >= 1 && n <= 3650),
    ),
  ]
    .sort((a, b) => a - b)
    .slice(0, 16)
  return clean.length ? clean : [...DEFAULT_EBBINGHAUS_STEPS]
}

/**
 * Compute next spaced repetition state deterministically for either SM-2 or Ebbinghaus curve.
 */
export function computeNextReview(card, rating, today) {
  const mode = card.scheduleMode === 'ebbinghaus' ? 'ebbinghaus' : 'sm2'
  let easeFactor = Number(card.easeFactor ?? 2.5)
  if (!Number.isFinite(easeFactor) || easeFactor < 1.3) easeFactor = 2.5
  let intervalDays = Math.max(0, Math.round(Number(card.intervalDays ?? 0)))
  let repetitions = Math.max(0, Math.round(Number(card.repetitions ?? 0)))
  let lapses = Math.max(0, Math.round(Number(card.lapses ?? 0)))
  const steps = normalizeEbbinghausSteps(card.ebbinghausSteps)
  let ebbinghausIndex = Math.max(0, Math.min(steps.length - 1, Math.round(Number(card.ebbinghausIndex ?? 0))))

  if (mode === 'ebbinghaus') {
    if (rating === 'again') {
      ebbinghausIndex = 0
      intervalDays = steps[0]
      repetitions = 0
      lapses += 1
    } else if (rating === 'hard') {
      intervalDays = steps[ebbinghausIndex]
      repetitions = Math.max(1, repetitions)
    } else if (rating === 'good') {
      const nextIdx =
        repetitions === 0 && card.lastReviewedAt == null ? 0 : Math.min(steps.length - 1, ebbinghausIndex + 1)
      ebbinghausIndex = nextIdx
      intervalDays = steps[ebbinghausIndex]
      repetitions += 1
    } else if (rating === 'easy') {
      const jump = repetitions === 0 && card.lastReviewedAt == null ? 1 : 2
      ebbinghausIndex = Math.min(steps.length - 1, ebbinghausIndex + jump)
      intervalDays = steps[ebbinghausIndex]
      repetitions += 1
    }
  } else {
    // SM-2 adaptive scheduling
    if (rating === 'again') {
      repetitions = 0
      lapses += 1
      intervalDays = 1
      easeFactor = Number(Math.max(1.3, easeFactor - 0.2).toFixed(2))
    } else if (rating === 'hard') {
      intervalDays = repetitions === 0 ? 1 : Math.max(1, Math.round(intervalDays * 1.2))
      repetitions = Math.max(1, repetitions)
      easeFactor = Number(Math.max(1.3, easeFactor - 0.15).toFixed(2))
    } else if (rating === 'good') {
      if (repetitions === 0) intervalDays = 1
      else if (repetitions === 1) intervalDays = 6
      else intervalDays = Math.max(intervalDays + 1, Math.round(intervalDays * easeFactor))
      repetitions += 1
    } else if (rating === 'easy') {
      if (repetitions === 0) intervalDays = 4
      else if (repetitions === 1) intervalDays = 10
      else intervalDays = Math.max(intervalDays + 2, Math.round(intervalDays * easeFactor * 1.3))
      repetitions += 1
      easeFactor = Number(Math.min(3.2, easeFactor + 0.15).toFixed(2))
    }
  }

  return {
    easeFactor,
    intervalDays,
    repetitions,
    lapses,
    ebbinghausIndex,
    nextReviewDate: addDaysIso(today, intervalDays),
  }
}

export function previewIntervals(card, today) {
  return Object.fromEntries(
    REVIEW_RATINGS.map((rating) => [rating, computeNextReview(card, rating, today).intervalDays]),
  )
}

export function isCardDue(card, today) {
  if (!card || card.deletedAt || card.hidden || card.suspended) return false
  return !card.nextReviewDate || card.nextReviewDate <= today
}

export function cardMastery(card) {
  if (!card) return 'new'
  if (card.suspended) return 'suspended'
  if ((card.repetitions || 0) === 0 && !card.lastReviewedAt) return 'new'
  if ((card.intervalDays || 0) >= 14 && (card.repetitions || 0) >= 3) return 'mastered'
  return 'learning'
}

/**
 * Compute real, traceable learning heatmap (last N days), streaks, and review stats.
 */
export function computeLearningAnalytics({
  entries = [],
  focusSessions = [],
  reviewLogs = [],
  today,
  planId = null,
  days = 112,
}) {
  const byDay = new Map()
  const ensure = (iso) => {
    if (!byDay.has(iso)) {
      byDay.set(iso, {
        date: iso,
        minutes: 0,
        entryCount: 0,
        reviewCount: 0,
        focusCount: 0,
        entries: [],
        sessions: [],
        reviews: [],
      })
    }
    return byDay.get(iso)
  }

  const liveEntries = entries.filter((e) => !e.deletedAt && (!planId || e.planId === planId))
  const loggedFocusIds = new Set(liveEntries.map((e) => e.focusSessionId).filter(Boolean))

  for (const e of liveEntries) {
    if (!e.studiedOn) continue
    const bucket = ensure(e.studiedOn)
    bucket.entryCount += 1
    bucket.minutes += e.durationMinutes || 0
    bucket.entries.push(e)
  }

  for (const s of focusSessions) {
    // Unassigned timers, project work and ordinary tasks are not study sessions.
    if (s.status !== 'completed' || !s.planId || (planId && s.planId !== planId)) continue
    if (s.loggedEntryId || loggedFocusIds.has(s.id) || (s.elapsedSeconds || 0) < 60) continue
    const day = focusDay(s)
    if (!day) continue
    const bucket = ensure(day)
    bucket.focusCount += 1
    bucket.minutes += Math.max(1, Math.round(s.elapsedSeconds / 60))
    bucket.sessions.push(s)
  }

  const filteredReviews = reviewLogs.filter((r) => !planId || r.planId === planId)
  for (const r of filteredReviews) {
    if (!r.reviewedOn) continue
    const bucket = ensure(r.reviewedOn)
    bucket.reviewCount += r.count ?? 1
    bucket.reviews.push(r)
  }

  // Build ordered day cells for the heatmap ending on `today`
  const startIso = addDaysIso(today, -(days - 1))
  const cells = []
  for (let i = 0; i < days; i++) {
    const iso = addDaysIso(startIso, i)
    const bucket = byDay.get(iso)
    const score = bucket ? bucket.minutes + bucket.entryCount * 15 + bucket.reviewCount * 3 : 0
    const level = score === 0 ? 0 : score < 20 ? 1 : score < 45 ? 2 : score < 90 ? 3 : 4
    cells.push({
      date: iso,
      level,
      minutes: bucket?.minutes || 0,
      entryCount: bucket?.entryCount || 0,
      reviewCount: bucket?.reviewCount || 0,
      focusCount: bucket?.focusCount || 0,
    })
  }

  // Compute current & longest streak from all active dates up to `today`
  const activeDates = [...byDay.entries()]
    .filter(([date, b]) => date <= today && (b.entryCount > 0 || b.focusCount > 0 || b.reviewCount > 0))
    .map(([date]) => date)
    .sort()
  const activeSet = new Set(activeDates)

  let currentStreak = 0
  let cursor = activeSet.has(today)
    ? today
    : activeSet.has(addDaysIso(today, -1))
      ? addDaysIso(today, -1)
      : null
  while (cursor && activeSet.has(cursor)) {
    currentStreak += 1
    cursor = addDaysIso(cursor, -1)
  }

  let longestStreak = 0
  let run = 0
  let prev = null
  for (const d of activeDates) {
    if (prev && addDaysIso(prev, 1) === d) run += 1
    else run = 1
    if (run > longestStreak) longestStreak = run
    prev = d
  }

  // Last 30 days recall rate
  const cutoff30 = addDaysIso(today, -29)
  const recent30Reviews = filteredReviews.filter((r) => r.reviewedOn >= cutoff30 && r.reviewedOn <= today)
  const total = (list) => list.reduce((n, r) => n + (r.count ?? 1), 0)
  const reviews30Count = total(recent30Reviews)
  const recalled30 = total(recent30Reviews.filter((r) => r.rating !== 'again'))
  const recallRate30 = reviews30Count ? Math.round((recalled30 / reviews30Count) * 100) : null

  return {
    cells,
    byDay,
    currentStreak,
    longestStreak,
    activeDaysCount: activeDates.length,
    reviews30Count,
    recallRate30,
  }
}
