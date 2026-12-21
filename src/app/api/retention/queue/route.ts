import { NextResponse } from 'next/server'
import { DEFAULT_RETENTION_CONFIG, readOrderSettings, type RetentionConfig } from '@/lib/omsData'
import { cairoDateString } from '@/lib/cairoTime'
import {
  latestContacts,
  latestNextCall,
  readRowsIn,
  isMissingTable,
  type ContactDbRow,
  readContactsSince,
  readRetentionStaging,
  toCandidates,
} from '@/lib/retentionData'
import {
  bucketEdges,
  bucketIndex,
  buildQueue,
  countBuckets,
  reasonTag,
  sanitizeActions,
  sanitizeMessages,
  sanitizeQueueConfig,
  type QueueCandidate,
} from '@/lib/retentionQueue'
import { overdueRatio } from '@/lib/retentionView'
import { retentionAgentNames } from '@/lib/retentionAgents'

// The CS "Retention" list. Limited on purpose: only what is needed to decide
// who to call and why — no revenue totals, no health breakdowns.
export const dynamic = 'force-dynamic'

// Pool cap: this goes to the browser (not Supabase), it only bounds payload size.
const MAX_POOL = 400

export async function GET() {
  try {
    const settings = await readOrderSettings()
    const retention: RetentionConfig = settings.retention || DEFAULT_RETENTION_CONFIG
    const config = sanitizeQueueConfig(retention.queue)
    const actions = sanitizeActions(retention.actions)
    const messages = sanitizeMessages(retention.messages)
    const edges = bucketEdges(retention)
    const now = Date.now()

    const card = (c: QueueCandidate) => ({
      last: last.get(c.id) ?? null,
      id: c.id,
      name: c.name,
      phone: c.phone,
      days: c.days,
      stage: c.stage,
      bucket: bucketIndex(c.days, edges),
      tag: reasonTag(c),
      orders: c.intel ? Number(c.intel.totalOrders) || 0 : null,
      spend: c.intel ? Math.round(Number(c.intel.totalRevenue) || 0) : null,
      segment: c.intel?.lifecycleStage || null,
      usualGapDays: c.intel?.typicalIntervalDays != null ? Math.round(Number(c.intel.typicalIntervalDays)) : null,
      lateBy: c.intel ? overdueRatio(c.days, c.intel.typicalIntervalDays) : null,
      openComplaints: c.openComplaints,
      complaints: (c.complaints || []).slice(0, 5),
    })

    const staging = await readRetentionStaging(retention)
    const rows = [...staging.byStage[1], ...staging.byStage[2], ...staging.byStage[3]]
    const [contacts, recent, agents] = await Promise.all([
      readRowsIn<Pick<ContactDbRow, 'id' | 'customerId' | 'contactedAt' | 'agent' | 'result' | 'nextCallAt'>>(
        'retention_contacts', 'customerId', rows.map(r => r.id), 'id,customerId,contactedAt,agent,result,nextCallAt', 'id'),
      readContactsSince(new Date(now - 36 * 3_600_000).toISOString()),
      retentionAgentNames(retention.agentIds),
    ])

    const tableReady = !isMissingTable(contacts.error) && !recent.tableMissing
    if (tableReady && (contacts.error || recent.error)) throw new Error(contacts.error || recent.error || 'Contact read failed')
    const last = latestContacts(contacts.rows)
    const candidates = toCandidates(rows, staging.customerById, latestNextCall(contacts.rows))
    const queue = buildQueue(retention.enabled === false ? [] : candidates, config, now)

    const today = cairoDateString()
    const doneToday = recent.rows.filter((c) => agents.includes(c.agent) && cairoDateString(c.contactedAt) === today)
    const byAgent: Record<string, number> = {}
    for (const c of doneToday) byAgent[c.agent] = (byAgent[c.agent] || 0) + 1

    return NextResponse.json({
      tableReady,
      agents,
      paused: retention.enabled === false,
      error: staging.error,
      config,
      actions,
      messages,
      edges,
      // Everyone who still needs a call (both lanes), by days without an order.
      bucketCounts: countBuckets([...queue.service, ...queue.pool], edges),
      service: queue.service.map(card),
      winback: queue.pool.slice(0, MAX_POOL).map(card),
      dailySize: config.dailySize,
      moreWaiting: queue.moreWaiting,
      doneToday: doneToday.length,
      doneTodayByAgent: byAgent,
      instashopExcluded: staging.instashopExcluded,
      scoresUpdatedAt: staging.scoresUpdatedAt || null,
    })
  } catch (err) {
    console.error('[retention] queue failed:', err)
    return NextResponse.json({ error: 'Failed to build the call list' }, { status: 500 })
  }
}
