'use client'

import { useState } from 'react'
import { firstName, renderMessage, whatsappUrl, type RetentionMessages } from '@/lib/retentionQueue'
import { formatCairoDateTime } from '@/lib/cairoTime'

type Details = {
  favourites: Array<{ name: string; quantity: number }>
  lastOrder: { date: string; total: number; type: string | null; items: Array<{ name: string; quantity: number }> } | null
  isB2B: boolean
  wallet: number
  status: string
  statusReason: string | null
  survey: {
    count: number
    avg: number | null
    lastRating: number | null
    lastComment: string | null
    lastDate: string | null
    dimensions: Array<{ label: string; score: number }>
    weakDimension: { label: string; score: number } | null
    recommend: string | null
    followUpRequired: boolean
  } | null
  complaints: {
    count: number
    open: number
    totalCompensation: number
    last: { reason: string | null; subject: string | null; status: string; date: string | null }
    list: Array<{ date: string | null; title: string; status: string }>
  } | null
  intel: {
    lifecycleStage: string | null
    r: number | null
    f: number | null
    m: number | null
    healthScore: number | null
    healthBreakdown: Record<string, number | null> | null
    totalOrders: number
    typicalIntervalDays: number | null
    retentionPct: number | null
    cohortMonth: string | null
    isReactivated: boolean
    isSpendingUp: boolean
  } | null
  contacts: Array<{ at: string; agent: string; result: string; reason: string | null; note: string | null }>
  historyError: boolean
  inbound: Array<{ callDate: string; callTime: string; loggedBy: string; inquiry: string; response: string }>
  opening: string
}

const date = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('ar-EG', { timeZone: 'Africa/Cairo' }) : '—')

const HEALTH_LABELS: Record<string, string> = {
  recency: 'الحداثة', frequency: 'التكرار', monetary: 'الإنفاق', retention: 'الالتزام بإيقاعه', complaints: 'الشكاوى', survey: 'الاستبيان',
}

export default function CustomerDetails({
  customerId,
  name,
  phone,
  days,
  audience,
  messages,
  agent,
  historyOnly,
  onWhatsApp,
}: {
  customerId: string
  name: string
  phone?: string
  days: number
  /** CS sees talking points only; admin also sees scores and health breakdown. */
  audience: 'admin' | 'cs'
  /** When given, the drawer offers a ready WhatsApp message built from these templates. */
  messages?: RetentionMessages
  agent?: string
  historyOnly?: boolean
  onWhatsApp?: (url: string) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<Details | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [draft, setDraft] = useState<string | null>(null)

  // Template choice + placeholders resolved from the loaded details; the agent can edit before sending.
  const suggested = (() => {
    if (!messages || !data) return ''
    const openComplaint = data.complaints?.list.find((c) => c.status !== 'closed')
    const template = openComplaint ? messages.complaint : messages.winback
    return renderMessage(template, {
      name: firstName(name),
      agent: agent || '',
      days,
      product: data.favourites[0]?.name || '',
      complaint: openComplaint?.title || data.complaints?.list[0]?.title || '',
    })
  })()
  const messageText = draft ?? suggested
  const waLink = phone ? whatsappUrl(phone, messageText) : null

  const load = async () => {
    setState('loading')
    try {
      const query = historyOnly ? 'history=1' : `days=${days}`
      const res = await fetch(`/api/retention/customers/${encodeURIComponent(customerId)}?${query}`, { cache: 'no-store' })
      if (!res.ok) throw new Error('failed')
      setData(await res.json())
      setState('idle')
    } catch {
      setState('error')
    }
  }

  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next && state !== 'loading') {
      setData(null)
      void load()
    }
  }

  return (
    <>
      <button type="button" onClick={toggle} className="mt-1 text-xs text-indigo-700 underline hover:text-indigo-900">
        {historyOnly ? '📋 سجل العميل' : '📋 تفاصيل وما يُقال في المكالمة'}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex" dir="rtl">
          <div className="flex-1 bg-black/30" onClick={() => setOpen(false)} />
          <aside className="w-full max-w-md bg-white shadow-2xl overflow-y-auto p-4 space-y-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-bold text-gray-900 text-base">{name || '—'}</div>
                {!historyOnly && <div className="text-xs text-gray-500">{days} يوم بدون طلب</div>}
              </div>
              <button type="button" onClick={() => setOpen(false)} className="text-gray-500 hover:text-gray-800 text-lg leading-none">✕</button>
            </div>

            {state === 'loading' && <div className="text-gray-500">⏳ جاري التحميل...</div>}
            {state === 'error' && (
              <div className="text-red-700">
                تعذر التحميل. <button type="button" className="underline" onClick={load}>إعادة المحاولة</button>
              </div>
            )}

            {data && (
              <>
                {data.historyError && <p role="alert" className="text-red-700">تعذر تحميل جزء من السجل. تحقق قبل التواصل.</p>}
                {data.contacts[0] && <p className="bg-amber-50 p-2">آخر تواصل: {formatCairoDateTime(data.contacts[0].at)} · {data.contacts[0].agent} · {data.contacts[0].result}</p>}
                {data.inbound.length > 0 && <section className="bg-blue-50 rounded p-2">
                  <b>آخر المكالمات الواردة</b>
                  {data.inbound.map((call, i) => <p key={i}>{call.callDate} {call.callTime} · {call.loggedBy} · {call.inquiry} — {call.response}</p>)}
                </section>}
                {!historyOnly && <>
                <section className="rounded-lg bg-emerald-50 border border-emerald-200 p-3">
                  <div className="text-xs font-bold text-emerald-800 mb-1">💬 جملة افتتاحية مقترحة</div>
                  <div className="text-gray-900">{data.opening}</div>
                </section>

                {messages && (
                  <section className="rounded-lg bg-green-50 border border-green-200 p-3 space-y-2">
                    <div className="text-xs font-bold text-green-800">📲 رسالة واتساب جاهزة (يمكن تعديلها قبل الإرسال)</div>
                    <textarea
                      value={messageText}
                      onChange={(e) => setDraft(e.target.value)}
                      rows={7}
                      className="w-full px-2 py-1.5 border border-green-200 rounded-lg bg-white text-sm"
                      dir="rtl"
                    />
                    <div className="flex flex-wrap gap-2">
                      {waLink ? (
                        <a href={waLink} target="_blank" rel="noreferrer" onClick={async e => {
                          if (!onWhatsApp) return
                          e.preventDefault()
                          if (await onWhatsApp(waLink)) setOpen(false)
                        }} className="px-3 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold">
                          📲 فتح واتساب
                        </a>
                      ) : (
                        <span className="text-xs text-red-700">لا يوجد رقم هاتف</span>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(messageText)
                          } catch {
                            /* clipboard blocked: the text is selectable above */
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-white border border-green-300 text-green-800 text-sm font-semibold"
                      >
                        📋 نسخ
                      </button>
                      {draft != null && draft !== suggested && (
                        <button type="button" onClick={() => setDraft(null)} className="text-xs text-green-800 underline">استعادة النص الأصلي</button>
                      )}
                    </div>
                    <div className="text-[11px] text-gray-500">بعد الإرسال سجّل الإجراء «أُرسلت رسالة واتساب» من البطاقة.</div>
                  </section>
                )}

                {(data.status !== 'active' || data.isB2B || data.wallet > 0) && (
                  <section className="flex flex-wrap gap-1.5">
                    {data.status !== 'active' && (
                      <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 text-xs">
                        ⛔ {data.status === 'suspended' ? 'موقوف' : 'تحذير'}{data.statusReason ? `: ${data.statusReason}` : ''}
                      </span>
                    )}
                    {data.isB2B && <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-800 text-xs">🏢 عميل B2B</span>}
                    {data.wallet > 0 && (
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-xs">💳 رصيد محفظة {Math.round(data.wallet)} ج.م</span>
                    )}
                  </section>
                )}

                <section>
                  <div className="text-xs font-bold text-gray-700 mb-1">🥩 الأكثر طلباً</div>
                  {data.favourites.length === 0 ? (
                    <div className="text-gray-400">—</div>
                  ) : (
                    <ul className="space-y-0.5">
                      {data.favourites.map((f) => (
                        <li key={f.name}>{f.name} <span className="text-gray-500">({f.quantity})</span></li>
                      ))}
                    </ul>
                  )}
                </section>

                {data.lastOrder && (
                  <section>
                    <div className="text-xs font-bold text-gray-700 mb-1">🧾 آخر طلب — {date(data.lastOrder.date)} · {Math.round(data.lastOrder.total)} ج.م{data.lastOrder.type ? ` · ${data.lastOrder.type}` : ''}</div>
                    <div className="text-gray-700">{data.lastOrder.items.map((i) => `${i.name} (${i.quantity})`).join('، ') || '—'}</div>
                  </section>
                )}

                {data.complaints && (
                  <section className={`rounded-lg border p-2 ${data.complaints.open > 0 ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-200'}`}>
                    <div className="text-xs font-bold text-gray-700 mb-1">
                      🎫 الشكاوى: {data.complaints.count}{data.complaints.open > 0 ? ` (مفتوحة ${data.complaints.open})` : ''}
                      {data.complaints.totalCompensation > 0 ? ` · تعويضات ${Math.round(data.complaints.totalCompensation)} ج.م` : ''}
                    </div>
                    <ul className="space-y-0.5 text-gray-700">
                      {data.complaints.list.map((c, i) => (
                        <li key={i}>
                          <span dir="ltr" className="text-gray-500">{date(c.date)}</span> — {c.title}{' '}
                          <span className={c.status === 'closed' ? 'text-gray-500' : 'text-red-700 font-semibold'}>
                            ({c.status === 'closed' ? 'مغلقة' : 'مفتوحة'})
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {data.survey && (
                  <section>
                    <div className="text-xs font-bold text-gray-700 mb-1">
                      ⭐ الاستبيان: متوسط {data.survey.avg ?? '—'} ({data.survey.count}) · آخر تقييم {data.survey.lastRating ?? '—'} · {date(data.survey.lastDate)}
                    </div>
                    {data.survey.dimensions.length > 0 && (
                      <div className="flex flex-wrap gap-1 mb-1">
                        {data.survey.dimensions.map((d) => (
                          <span key={d.label} className={`px-1.5 py-0.5 rounded text-[11px] ${d.score <= 2 ? 'bg-red-100 text-red-800' : d.score >= 4 ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-700'}`}>
                            {d.label} {d.score}/5
                          </span>
                        ))}
                      </div>
                    )}
                    {data.survey.lastComment && <div className="text-gray-700">«{data.survey.lastComment}»</div>}
                    {data.survey.recommend && <div className="text-gray-600 text-xs mt-0.5">هيرشحنا لأصحابه؟ {data.survey.recommend}</div>}
                    {data.survey.followUpRequired && <div className="text-amber-700 text-xs mt-0.5">⚠️ طلب متابعة في الاستبيان</div>}
                  </section>
                )}

                {data.intel && (data.intel.isReactivated || data.intel.isSpendingUp) && (
                  <section className="flex flex-wrap gap-1.5">
                    {data.intel.isSpendingUp && <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-xs">📈 إنفاقه في ازدياد</span>}
                    {data.intel.isReactivated && <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 text-xs">🔄 عاد للنشاط مؤخراً</span>}
                  </section>
                )}

                {audience === 'admin' && data.intel && (
                  <section>
                    <div className="text-xs font-bold text-gray-700 mb-1">
                      📊 RFM {data.intel.r ?? '–'}-{data.intel.f ?? '–'}-{data.intel.m ?? '–'} · صحة {data.intel.healthScore != null ? Math.round(Number(data.intel.healthScore)) : '—'}
                      {data.intel.typicalIntervalDays != null
                        ? ` · يطلب كل ${Math.round(data.intel.typicalIntervalDays)} يوم${data.intel.retentionPct != null ? ` (التزام ${Math.round(Number(data.intel.retentionPct))}%)` : ''}`
                        : ` · ${data.intel.totalOrders <= 1 ? 'طلب واحد فقط، لا يوجد إيقاع بعد' : 'لا يوجد إيقاع طلب'}`}
                      {data.intel.cohortMonth ? ` · أول طلب ${data.intel.cohortMonth}` : ''}
                    </div>
                    {data.intel.healthBreakdown && (
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(data.intel.healthBreakdown).map(([k, v]) => (
                          <span key={k} className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 text-[11px]">
                            {HEALTH_LABELS[k] || k} {v == null ? '—' : Math.round(Number(v))}
                          </span>
                        ))}
                      </div>
                    )}
                  </section>
                )}

                </>}
                <section>
                  <div className="text-xs font-bold text-gray-700 mb-1">📞 مكالمات المتابعة السابقة</div>
                  {data.contacts.length === 0 ? (
                    <div className="text-gray-400">لا توجد مكالمات سابقة</div>
                  ) : (
                    <ul className="space-y-1">
                      {data.contacts.map((c, i) => (
                        <li key={i} className="text-gray-700">
                          {formatCairoDateTime(c.at)} · {c.agent} · <b>{c.result}</b>{c.reason ? ` (${c.reason})` : ''}{c.note ? ` — ${c.note}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </aside>
        </div>
      )}
    </>
  )
}
