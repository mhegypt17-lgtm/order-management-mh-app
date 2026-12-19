// Small client-side filters shared by the Tasks and Call-log pages. Both pages
// already load their rows, so filtering by agent or date needs no extra request.

import { cairoDateString } from '@/lib/cairoTime'

/** Distinct non-empty values, sorted for a dropdown (Arabic-aware). */
export function distinctSorted(values: Array<string | null | undefined>): string[] {
  const set = new Set<string>()
  for (const v of values) {
    const s = String(v ?? '').trim()
    if (s) set.add(s)
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'))
}

/**
 * "YYYY-MM-DD" (Cairo) of a stored date: plain dates pass through, timestamps are
 * converted to their Cairo calendar day. Returns '' when there is nothing usable.
 */
export function cairoDay(value: string | null | undefined): string {
  const s = String(value ?? '').trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const t = new Date(s)
  return Number.isNaN(t.getTime()) ? '' : cairoDateString(t)
}

/** Inclusive date window; an empty from/to leaves that side open. A row without a date fails an active filter. */
export function inDateRange(day: string, from: string, to: string): boolean {
  if (!from && !to) return true
  if (!day) return false
  if (from && day < from) return false
  if (to && day > to) return false
  return true
}
