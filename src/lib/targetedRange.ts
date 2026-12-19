// Date window for the targeted-products report: the current month by default,
// or the ?from=&to= the report page is filtered to (Cairo calendar dates).

import { addDays } from '@/lib/cairoTime'

export interface TargetedRange {
  from: string
  to: string
  /** "MM/YYYY" for a whole month (or month so far), else "from → to". */
  label: string
  /** The monthly goal applies once per month the range covers; 0 when the range starts mid-month. */
  goalMonths: number
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_DAYS = 400

const isRealDate = (s: string) => {
  if (!DATE_RE.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}

const dayNumber = (s: string) => {
  const [y, m, d] = s.split('-').map(Number)
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
}

/**
 * `fallback` is the current month (first day, last day). A missing or invalid
 * from/to falls back to it, a reversed range is swapped, and a range longer
 * than ~13 months is cut so one request can never read unbounded history.
 */
export function resolveTargetedRange(
  fromParam: string | null | undefined,
  toParam: string | null | undefined,
  fallback: { from: string; to: string },
): TargetedRange {
  let from = isRealDate(String(fromParam || '')) ? String(fromParam) : fallback.from
  let to = isRealDate(String(toParam || '')) ? String(toParam) : fallback.to
  if (from > to) [from, to] = [to, from]
  if (dayNumber(to) - dayNumber(from) > MAX_DAYS) from = addDays(to, -MAX_DAYS)

  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  const monthsSpanned = (ty - fy) * 12 + (tm - fm) + 1
  const label = monthsSpanned === 1 && fd === 1 ? `${String(fm).padStart(2, '0')}/${fy}` : `${from} → ${to}`
  return { from, to, label, goalMonths: fd === 1 ? monthsSpanned : 0 }
}
