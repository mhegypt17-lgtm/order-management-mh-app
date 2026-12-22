'use client'

import { useEffect, useState } from 'react'
import type { CatalogueEntry } from '@/lib/catalogue'
import { addDays, cairoLastDayOfMonth } from '@/lib/cairoTime'
import { supabase } from '@/lib/supabase'

type Point = {
  start: string
  end: string
  orders: number
  delivered: number
  cancelled: number
  complaints: number
  active: number
  identified: number
  buyerRevenue: number
  revenue: number
  channels: Record<string, number>
  units: number
}
type Trends = {
  grain: 'day' | 'week' | 'month'
  points: Point[]
  total: Point
  cohorts: { month: string; base: number; retained: number }[]
}

const palette = ['#2dd4bf', '#818cf8', '#fbbf24', '#fb7185', '#38bdf8', '#d8b4fe']
const fmt = (n: number | null, precision = 1) =>
  n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: precision })
const ratio = (a: number, b: number, scale = 1) => b ? a / b * scale : null
const label = (p: Point) => p.start === p.end ? p.start : `${p.start} → ${p.end}`
const monthName = (day: string) => new Date(day).toLocaleDateString('ar-EG', { month: 'short', year: '2-digit', timeZone: 'UTC' })

function Axis({ labels }: { labels: string[] }) {
  const step = Math.ceil(labels.length / 5)
  return <div dir="ltr" className={`mt-2 flex ${labels.length === 1 ? 'justify-center' : 'justify-between'} text-[10px] tabular-nums`}>
    {labels.map((text, i) => i === labels.length - 1 || (i % step === 0 && i <= labels.length - 1 - step)
      ? <span key={i}>{text}</span> : null)}
  </div>
}

function Revenue({ data, labels }: { data: Trends; labels: string[] }) {
  const [channel, setChannel] = useState('')
  const [index, setIndex] = useState<number | null>(null)
  const { points, total } = data
  const channels = Object.keys(total.channels).sort((a, b) => total.channels[b] - total.channels[a])
  const value = (p: Point) => channel ? p.channels[channel] ?? 0 : p.revenue
  const max = Math.max(1, ...points.map(value))
  const current = index == null ? total : points[index]
  return (
    <div className="rounded-2xl bg-gradient-to-bl from-slate-900 via-slate-900 to-indigo-950 p-4 sm:p-6 text-white grid lg:grid-cols-[1fr_260px] gap-6">
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-sm text-slate-200">{channel || 'إجمالي المبيعات'} · ج.م</h3>
            <div dir="ltr" className="text-right text-3xl sm:text-4xl font-bold tabular-nums mt-1">{fmt(value(current), 2)}</div>
          </div>
          <span dir="ltr" className="text-xs tabular-nums bg-white/10 rounded-lg px-2 py-1.5">{label(current)}</span>
        </div>
        <div dir="ltr" className="flex gap-2 mt-6">
          <div className="h-48 flex flex-col justify-between text-slate-400 text-[10px] text-right">
            {[max, max / 2, 0].map(n => <span key={n}>{n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })}</span>)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="relative flex h-48 border-y border-white/15" onMouseLeave={() => setIndex(null)}>
              <div className="absolute top-1/2 inset-x-0 border-t border-dashed border-white/15 pointer-events-none" />
              {points.map((p, i) => (
                <button type="button" key={p.start} aria-label={`${label(p)}: ${fmt(value(p), 2)} ج.م`}
                  onFocus={() => setIndex(i)} onBlur={() => setIndex(null)} onMouseEnter={() => setIndex(i)}
                  onClick={() => setIndex(i)}
                  className={`flex-1 flex flex-col-reverse items-center min-w-0 hover:bg-white/10 focus-visible:ring-2 ${index != null && index !== i ? 'opacity-50' : ''}`}>
                  {channels.map((name, j) => (!channel || name === channel) && p.channels[name] > 0 ?
                    <span key={name} className="w-[76%] max-w-16 last:rounded-t-sm"
                      style={{ backgroundColor: palette[j % palette.length], height: `${100 * p.channels[name] / max}%` }} /> : null)}
                </button>
              ))}
            </div>
            <div className="text-slate-300"><Axis labels={labels} /></div>
          </div>
        </div>
      </div>
      <div className="space-y-2">
        <div className="flex justify-between items-center mb-3">
          <h3 className="font-bold text-sm">المبيعات حسب القناة</h3>
          <button type="button" onClick={() => { setChannel(''); setIndex(null) }} className="text-xs text-teal-300 underline">عرض الكل</button>
        </div>
        {channels.map((name, i) => {
          const amount = current.channels[name] || 0
          const share = ratio(amount, current.revenue, 100)
          const color = palette[i % palette.length]
          return <button type="button" key={name} aria-pressed={channel === name}
            onClick={() => { setChannel(channel === name ? '' : name); setIndex(null) }}
            className={`w-full rounded-xl border p-3 text-xs hover:bg-white/10 ${channel === name ? 'border-teal-300 bg-white/10' : 'border-white/10'}`}>
            <span className="flex gap-2 items-center">
              <span className="rounded-full h-2 w-2 shrink-0" style={{ backgroundColor: color }} />
              <b className="break-words">{name}</b>
              <span className="mr-auto tabular-nums">{fmt(amount, 2)}</span>
              <span className="text-slate-300">{share == null ? '—' : `${fmt(share)}%`}</span>
            </span>
            <span className="block bg-white/10 mt-2 h-1 rounded-full"><span className="block h-full rounded-full" style={{ backgroundColor: color, width: `${share || 0}%` }} /></span>
          </button>
        })}
        <p className="text-xs text-slate-300">{channels.length ? 'اختر قناة لعزل مبيعاتها، ومرّر أو اضغط على أي عمود لعرض التفاصيل.' : 'لا توجد طلبات مسلّمة في الفترة.'}</p>
      </div>
    </div>
  )
}

type Series = { title: string; unit?: string; value: (p: Point) => number | null; color: string }
const panels: Series[][] = [
  [
    { title: 'العملاء النشطون', value: p => p.active, color: '#0f766e' },
    { title: 'إجمالي الطلبات', value: p => p.orders, color: '#4f46e5' },
  ],
  [
    { title: 'المبيعات لكل عميل', unit: 'ج.م', value: p => ratio(p.buyerRevenue, p.active), color: '#0369a1' },
    { title: 'الطلبات لكل عميل', value: p => ratio(p.identified, p.active), color: '#7c3aed' },
  ],
  [
    { title: 'المنتجات المستهدفة', unit: 'وحدة', value: p => p.units, color: '#b45309' },
    { title: 'متوسط قيمة الطلب', unit: 'ج.م', value: p => ratio(p.revenue, p.delivered), color: '#0f766e' },
  ],
  [
    { title: 'طلبات عليها شكاوى', unit: '%', value: p => ratio(p.complaints, p.delivered, 100), color: '#be123c' },
    { title: 'نسبة الإلغاء', unit: '%', value: p => ratio(p.cancelled, p.orders, 100), color: '#c2410c' },
  ],
]

function MetricPair({ series, data, labels }: { series: Series[]; data: Trends; labels: string[] }) {
  const [index, setIndex] = useState<number | null>(null)
  const { points, total } = data
  const current = index == null ? total : points[index]
  return (
    <div className="min-w-0 bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
      <div className="flex justify-between text-xs text-slate-500 mb-3">
        <span>{index == null ? 'الفترة المحددة' : 'تفاصيل الفترة'}</span><span dir="ltr">{label(current)}</span>
      </div>
      <div className="relative" onMouseLeave={() => setIndex(null)}>
        {series.map(s => {
          const values = points.map(s.value)
          const max = Math.max(0.01, ...values.map(v => v ?? 0))
          const value = s.value(current)
          return <div key={s.title} className="flex items-center gap-3 py-2 border-t border-slate-100">
            <div className="w-32 sm:w-40 shrink-0">
              <h3 className="text-xs sm:text-sm font-medium text-slate-600">{s.title}</h3>
              <div className="flex gap-1 items-baseline flex-wrap" style={{ color: s.color }}>
                <b className="text-xl sm:text-2xl tabular-nums" dir="ltr">{fmt(value, 2)}</b>
                {value != null && <span className="text-xs">{s.unit}</span>}
              </div>
            </div>
            <div dir="ltr" className="flex flex-1 min-w-0 items-end h-16 border-b border-slate-200">
              {values.map((v, i) => (
                <button key={points[i].start} type="button" aria-label={`${s.title} ${label(points[i])}: ${fmt(v, 2)} ${s.unit || ''}`}
                  className={`h-full min-w-0 flex-1 flex justify-center items-end ${index === i ? 'bg-slate-100' : ''}`}
                  onMouseEnter={() => setIndex(i)} onClick={() => setIndex(i)} onFocus={() => setIndex(i)} onBlur={() => setIndex(null)}>
                  {v == null ? <span className="text-slate-300 text-[9px]">·</span> :
                    <span className="rounded-t-sm w-[74%] max-w-10" style={{
                      backgroundColor: s.color, opacity: index == null || index === i ? 1 : 0.4,
                      height: v === 0 ? '1px' : `${100 * v / max}%`,
                    }} />}
                </button>
              ))}
            </div>
          </div>
        })}
      </div>
      <div className="mr-[140px] sm:mr-[172px] text-slate-500"><Axis labels={labels} /></div>
    </div>
  )
}

function Retention({ data }: { data: Trends }) {
  const { total, cohorts } = data
  return <section className="bg-white rounded-2xl border p-4 sm:p-5">
    <h3 className="font-bold text-slate-900">الاحتفاظ الشهري بالعملاء</h3>
    <p className="text-xs text-slate-500 mt-1">من عملاء الشهر السابق بالكامل، كم منهم اشترى مرة أخرى خلال الأيام المحددة من هذا الشهر؟</p>
    <div className="mt-4 overflow-x-auto" dir="ltr">
      <div className="flex gap-3">
        {cohorts.map(c => {
          const pct = ratio(c.retained, c.base, 100)
          const partial = total.start > c.month || total.end < cairoLastDayOfMonth(c.month)
          if (cohorts.length === 1) return <div key={c.month} className="w-full bg-teal-50 rounded-xl p-4" dir="rtl">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <b className="text-sm text-teal-900">{monthName(c.month)} {partial && ' · فترة جزئية'}</b>
                <p className="text-sm text-teal-800 mt-1">{c.base ? `عاد ${fmt(c.retained)} من ${fmt(c.base)} عميل` : 'لا يوجد عملاء في الشهر السابق للمقارنة'}</p>
              </div>
              <b dir="ltr" className="text-3xl text-teal-800">{pct == null ? '—' : `${fmt(pct)}%`}</b>
            </div>
            <div className="bg-teal-100 h-3 rounded-full mt-3 overflow-hidden">
              <div className="bg-gradient-to-l from-teal-700 to-teal-400 h-full rounded-full" style={{ width: `${pct ?? 0}%` }} />
            </div>
          </div>
          return <div key={c.month} className="min-w-[84px] flex-1 text-center">
            <b className="text-lg text-teal-800">{pct == null ? '—' : `${fmt(pct)}%`}</b>
            <div className="h-20 rounded-md bg-slate-100 my-2 flex items-end mx-auto max-w-24 overflow-hidden">
              <div className="bg-gradient-to-t from-teal-700 to-teal-400 w-full" style={{ height: `${pct ?? 0}%` }} />
            </div>
            <p className="text-xs tabular-nums">{fmt(c.retained)} / {fmt(c.base)}</p>
            <p className="text-sm font-semibold mt-1" dir="rtl">{monthName(c.month)} {partial && <span className="text-xs text-amber-700">جزئي</span>}</p>
          </div>
        })}
      </div>
    </div>
  </section>
}

export default function DashboardTrends({ from, to, filter, catalogues, loading, refresh }: {
  from: string; to: string; filter: string; catalogues: CatalogueEntry[]; loading: boolean; refresh: Date | null
}) {
  const [data, setData] = useState<Trends | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setData(null)
    setError('')
    if (loading) return
    if (!from || !to || from > to || to > addDays(from, 400)) {
      setError('اختر تاريخ بداية ونهاية صالحين بفارق لا يتجاوز ٤٠٠ يوم لعرض المؤشرات.')
      return
    }
    let active = true
    async function load() {
      try {
        const { data, error } = await supabase.rpc('dashboard_trends', {
          p_from: from, p_to: to, p_filter: filter,
          p_catalogues: catalogues.map(({ key, orderTypes }) => ({ key, orderTypes })),
        }).single<Trends>()
        if (error) throw error
        if (active) setData(data)
      } catch (err) {
        console.error('[dashboard] trends', err)
        if (active) setError('تعذر تحميل المؤشرات. تحقق من إعداد dashboard_trends في Supabase ثم اضغط تحديث البيانات.')
      }
    }
    void load()
    return () => { active = false }
  }, [from, to, filter, catalogues, loading, refresh])

  if (error) return <p role="alert" className="bg-amber-50 p-4 rounded-lg text-amber-900">{error}</p>
  if (!data || loading) return <div className="p-6 bg-slate-100 rounded-2xl text-slate-600" role="status">جاري تحميل اتجاهات الأداء...</div>
  const labels = data.points.map(p => data.grain === 'month' ? monthName(p.start) : `${p.start.slice(8)}/${p.start.slice(5, 7)}`)
  return (
    <section dir="rtl" className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="font-bold text-xl text-slate-900">اتجاهات الأداء</h2>
        <span className="rounded-full px-3 py-1 bg-indigo-50 text-indigo-800 text-xs font-semibold">
          {{ day: 'يومي', week: 'أسبوعي', month: 'شهري' }[data.grain]}
        </span>
        <span className="text-xs text-slate-500">مرّر أو اضغط لمقارنة المؤشرات في نفس الفترة</span>
      </div>
      <Revenue data={data} labels={labels} />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {panels.map(pair => <MetricPair key={pair[0].title} series={pair} data={data} labels={labels} />)}
      </div>
      <Retention data={data} />
      <details className="text-xs text-slate-600 leading-6">
        <summary className="cursor-pointer font-bold">كيف تُحسب المؤشرات؟</summary>
        <p>المبيعات حسب تاريخ الطلب للطلبات المسلّمة فقط. إجمالي الطلبات يشمل كل الحالات. نسبة الإلغاء من الإجمالي.</p>
        <p>العميل النشط استلم طلباً واحداً على الأقل. نحسب كل عميل مرة واحدة في الفترة. المتوسطات لكل عميل تستبعد الطلبات بلا معرّف عميل.</p>
        <p>الشكاوى هي نسبة الطلبات المسلّمة المرتبطة بشكوى واحدة على الأقل، حتى لو سُجّلت لاحقاً. لا نعدّ الشكوى غير المرتبطة بطلب.</p>
        <p>الوحدات المستهدفة لفريق خدمة العملاء حسب تاريخ التسليم بتوقيت القاهرة، دون طلبات الفرع. لكل رسم مقياسه المستقل، والشرطة تعني عدم وجود أساس لحساب النسبة.</p>
      </details>
    </section>
  )
}
