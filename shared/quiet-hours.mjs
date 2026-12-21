export function isInQuietHours(hhmm, start, end) {
  if (!hhmm || !start || !end || start === end) return false
  if (start < end) return hhmm >= start && hhmm < end
  // Overnight span (e.g. 22:30 -> 08:00)
  return hhmm >= start || hhmm < end
}
