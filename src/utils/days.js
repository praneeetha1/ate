/**
 * Calendar days, as 'YYYY-MM-DD' strings in the device's own timezone.
 *
 * Strings rather than Dates because a planned meal belongs to a day, not an
 * instant, and they sort and compare as text. Never built with toISOString():
 * that is the UTC day, which in India is still yesterday until 5:30 in the
 * morning.
 */
const pad = n => String(n).padStart(2, '0')

export const ymd = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

export const todayYmd = () => ymd(new Date())

/** Local midnight on that day. */
export function parseYmd(day) {
  const [y, m, d] = String(day).split('-').map(Number)
  return new Date(y, m - 1, d)
}

/**
 * True for a real day in a sane range.
 *
 * A date box hands over whatever is in it while you type ("0002-11-20"), and
 * Date happily rolls "2026-02-31" into March — so round-trip it.
 */
export function isDay(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
    && day >= '2000-01-01' && ymd(parseYmd(day)) === day
}

/** Through the Date, so month ends, leap days and clock changes are its problem. */
export function addDays(day, n) {
  const d = parseYmd(day)
  d.setDate(d.getDate() + n)
  return ymd(d)
}

/** How far ahead a meal can be planned. */
export const lastPlannable = today => addDays(today, 365)

/** "Sat, 21 Nov", in the device's own language and order. */
export const shortDate = day =>
  parseYmd(day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })

/** "Today", "Tomorrow", "Yesterday", or the date. */
export function dayName(day, today) {
  if (day === today) return 'Today'
  if (day === addDays(today, 1)) return 'Tomorrow'
  if (day === addDays(today, -1)) return 'Yesterday'
  return shortDate(day)
}

/**
 * The same, for the middle of a sentence: "planned for tomorrow", "moved to
 * Sat, 28 Nov". Only the relative words lowercase — a weekday never does.
 */
export function dayInSentence(day, today) {
  const n = dayName(day, today)
  return n === shortDate(day) ? n : n.toLowerCase()
}

/** "20 Nov – 26 Nov" for a run of days. */
export function rangeLabel(from, to) {
  const f = d => parseYmd(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  return `${f(from)} – ${f(to)}`
}
