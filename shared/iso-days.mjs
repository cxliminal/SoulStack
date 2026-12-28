// These values are already workspace calendar dates (YYYY-MM-DD). Keep
// arithmetic in UTC so the browser's zone and DST changes cannot shift them.
const day = 86_400_000

export function addDaysIso(iso, days) {
  return new Date(Date.parse(iso) + days * day).toISOString().slice(0, 10)
}

export function daysBetween(start, end) {
  return (Date.parse(end) - Date.parse(start)) / day
}
