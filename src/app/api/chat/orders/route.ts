import { NextResponse } from 'next/server'
import { supabase } from '@/lib/supabase'
import { cairoDateString, addDays } from '@/lib/cairoTime'
import { fetchRowsIn } from '@/lib/omsData'

// Orders the chat "#" picker offers: placed today or yesterday (Cairo).
// Narrow columns only; called the first time someone types "#", never on a timer.
export const dynamic = 'force-dynamic'
export const revalidate = 0

const MAX_ORDERS = 300
// Yesterday 00:00 Cairo is at most ~52h ago; the exact Cairo-date cut is applied below.
const LOOKBACK_MS = 54 * 3_600_000

export async function GET() {
  try {
    const sinceISO = new Date(Date.now() - LOOKBACK_MS).toISOString()
    const { data, error } = await supabase
      .from('orders')
      .select('id,appOrderNo,customerId,createdAt')
      .gte('createdAt', sinceISO)
      .order('createdAt', { ascending: false })
      .limit(MAX_ORDERS)
    if (error) {
      console.error('[chat orders] read failed:', error)
      return NextResponse.json({ error: 'Failed to load orders' }, { status: 500 })
    }

    const cutoffDay = addDays(cairoDateString(), -1)
    const recent = (data || []).filter((o: any) => cairoDateString(o.createdAt) >= cutoffDay)
    const customers = await fetchRowsIn<{ id: string; customerName: string | null }>(
      'customers',
      'id',
      recent.map((o: any) => o.customerId).filter(Boolean),
      'id,customerName',
    )
    const nameById = new Map(customers.map((c) => [c.id, c.customerName || '']))

    return NextResponse.json({
      orders: recent.map((o: any) => ({
        id: o.id as string,
        no: String(o.appOrderNo || ''),
        name: String(nameById.get(o.customerId) || '').trim(),
      })),
    })
  } catch (err) {
    console.error('[chat orders] failed:', err)
    return NextResponse.json({ error: 'Failed to load orders' }, { status: 500 })
  }
}
