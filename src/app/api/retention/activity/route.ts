import { NextRequest, NextResponse } from 'next/server'
import { addDays, cairoDateString } from '@/lib/cairoTime'
import { DEFAULT_RETENTION_CONFIG, readOrderSettings } from '@/lib/omsData'
import { latestContacts, readContactsSince, readRowsIn } from '@/lib/retentionData'
import { evaluateContacts, sanitizeActions, WIN_WINDOW_DAYS } from '@/lib/retentionQueue'

export const dynamic = 'force-dynamic'

function validDay(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)
}

export async function GET(req: NextRequest) {
  const from = req.nextUrl.searchParams.get('from') || ''
  const to = req.nextUrl.searchParams.get('to') || ''
  if (!validDay(from) || !validDay(to) || from > to || to > addDays(from, 30)) {
    return NextResponse.json({ error: 'اختر فترة صحيحة لا تتجاوز ٣١ يوماً' }, { status: 400 })
  }
  try {
    // Cairo midnight can be UTC+2 or UTC+3. Trim the boundary hour locally.
    const start = `${addDays(from, -1)}T21:00:00.000Z`
    const end = `${to}T22:00:00.000Z`
    const read = await readContactsSince(start, end)
    if (read.error) throw new Error(read.error)
    const selected = read.rows.filter(c => {
      const day = cairoDateString(c.contactedAt)
      return day >= from && day <= to
    })
    if (!selected.length) return NextResponse.json([])
    const ids = selected.map(c => c.customerId)
    const cutoff = `${addDays(to, WIN_WINDOW_DAYS)}T22:00:00.000Z`
    const [customers, orders, later, settings] = await Promise.all([
      readRowsIn<{ id: string; customerName: string; phone: string; doNotFollowUp: boolean; followUpSnoozeUntil: string | null }>(
        'customers', 'id', ids, 'id,customerName,phone,doNotFollowUp,followUpSnoozeUntil', 'id'),
      readRowsIn<{ customerId: string; createdAt: string }>('orders', 'customerId', ids, 'customerId,createdAt', 'id',
        q => q.neq('orderStatus', 'لاغي').gte('createdAt', start).lt('createdAt', cutoff)),
      readRowsIn<{ id: string; customerId: string; contactedAt: string }>('retention_contacts', 'customerId', ids,
        'id,customerId,contactedAt', 'id', q => q.gte('contactedAt', end).lt('contactedAt', cutoff)),
      readOrderSettings(),
    ])
    const error = customers.error || orders.error || later.error
    if (error) throw new Error(error)
    const names = new Map(customers.rows.map(c => [c.id, c]))
    const threshold = (settings.retention || DEFAULT_RETENTION_CONFIG).stage1.days
    const first = new Map<string, number>()
    for (const c of selected) {
      if (c.daysInactive != null && c.daysInactive >= threshold && !first.has(c.customerId)) {
        first.set(c.customerId, c.daysInactive - threshold)
      }
    }
    // A later agent's action ends attribution even outside the selected dates.
    const contacts = [...read.rows, ...later.rows.map(c => ({ ...c, result: '', agent: '', reason: null,
      offer: null, stage: null, segment: null, spendAtContact: null }))]
    const last = latestContacts(contacts)
    const now = Date.now()
    const outcomes = evaluateContacts(contacts, orders.rows.map(o => ({ ...o, orderTotal: 0 })), now,
      WIN_WINDOW_DAYS, sanitizeActions(settings.retention?.actions))
    const results = new Map(outcomes.map(o => [o.id, o]))
    return NextResponse.json(selected.reverse().map(c => {
      const customer = names.get(c.customerId)
      const { outcome, reached } = results.get(c.id)!
      const due = Math.max(Date.parse(c.nextCallAt || '') || 0, Date.parse(customer?.followUpSnoozeUntil || '') || 0)
      const status = outcome === 'won' ? 'طلب' : last.get(c.customerId)?.id !== c.id ? 'تواصل لاحق'
        : customer?.doNotFollowUp || !due ? 'متوقف' : now >= Date.parse(cutoff) ? 'انتهت فترة القياس'
        : due > now ? 'انتظار' : 'مستحق'
      return { id: c.id, customerId: c.customerId, name: customer?.customerName || '', phone: customer?.phone || '',
        agent: c.agent, contactedAt: c.contactedAt, result: c.result, reason: c.reason, note: c.note,
        firstInPeriodDelay: first.get(c.customerId), nextCallAt: c.nextCallAt, status, reached, outcome }
    }))
  } catch (error) {
    console.error('[retention] activity', error)
    return NextResponse.json({ error: 'تعذر تحميل سجل المتابعة' }, { status: 500 })
  }
}
