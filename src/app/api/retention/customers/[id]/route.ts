import { NextRequest, NextResponse } from 'next/server'
import { supabase } from '@/lib/supabase'
import { readRowsIn, readContactsForCustomers } from '@/lib/retentionData'
import { buildCustomerDetails, contactHistory } from '@/lib/retentionDetails'
import { readOrderSettings } from '@/lib/omsData'
import { sanitizeActions } from '@/lib/retentionQueue'

// On-demand only: called when someone opens a customer's drawer, so the
// retention pages never pay for these reads up front.
export const dynamic = 'force-dynamic'

async function readHistory(id: string) {
  const [contacts, inbound, settings] = await Promise.all([
    readContactsForCustomers([id]),
    supabase.from('cs_call_logs').select('callDate,callTime,loggedBy,inquiry,response')
      .eq('customerId', id).order('callDate', { ascending: false }).order('callTime', { ascending: false }).limit(5),
    readOrderSettings(),
  ])
  return {
    input: { contacts: contacts.rows, actions: sanitizeActions(settings.retention?.actions) },
    extra: { inbound: inbound.data || [], historyError: !!(inbound.error || contacts.error) },
  }
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const id = params.id
    const { searchParams } = new URL(req.url)
    const days = Math.max(0, Math.floor(Number(searchParams.get('days')) || 0))

    if (searchParams.get('history') === '1') {
      const history = await readHistory(id)
      return NextResponse.json({ contacts: contactHistory(history.input), ...history.extra })
    }
    const [customerRes, ordersRead, feedbackRead, complaintsRead, intelRes, history] = await Promise.all([
      supabase.from('customers').select('id,customerName,wallet,status,statusReason,isB2B').eq('id', id).maybeSingle(),
      readRowsIn<{ id: string; createdAt: string; orderTotal: number; orderType: string | null }>(
        'orders', 'customerId', [id], 'id,createdAt,orderTotal,orderType', 'id', (q) => q.neq('orderStatus', 'لاغي'),
      ),
      readRowsIn<Record<string, any>>(
        'order_feedback', 'customerId', [id],
        'id,rating,comment,collectedAt,createdAt,followUpRequired,productQuality,packaging,deliveryTimeliness,customerService,pricingValue,appUsability,recommendToFriends',
        'id',
      ),
      readRowsIn<{ reason: string | null; subject: string | null; status: string; compensationAmount: number | null; openedAt: string | null }>(
        'complaints', 'customerId', [id], 'id,reason,subject,status,compensationAmount,openedAt', 'id',
      ),
      supabase.from('customer_intelligence_scores').select('*').eq('customerId', id).maybeSingle(),
      readHistory(id),
    ])
    if (!customerRes.data) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })

    const orderIds = ordersRead.rows.map((o) => o.id)
    const itemsRead = await readRowsIn<{ orderId: string; productId: string | null; quantity: number; isCustomItem: boolean | null; customItemName: string | null }>(
      'order_items', 'orderId', orderIds, 'id,orderId,productId,quantity,isCustomItem,customItemName', 'id',
    )
    const productIds = Array.from(new Set(itemsRead.rows.map((i) => i.productId).filter(Boolean) as string[]))
    const productsRead = await readRowsIn<{ id: string; productName: string }>('products', 'id', productIds, 'id,productName', 'id')

    const details = buildCustomerDetails({
      name: customerRes.data.customerName || '',
      days,
      customer: customerRes.data,
      orders: ordersRead.rows,
      items: itemsRead.rows,
      productNames: new Map(productsRead.rows.map((p) => [p.id, p.productName])),
      feedback: feedbackRead.rows,
      complaints: complaintsRead.rows,
      intel: intelRes.data || null,
      ...history.input,
    })
    return NextResponse.json({ ...details, ...history.extra })
  } catch (err) {
    console.error('[retention] details failed:', err)
    return NextResponse.json({ error: 'Failed to load customer details' }, { status: 500 })
  }
}
