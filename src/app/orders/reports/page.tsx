'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { calculateComplaintAnalytics, type ComplaintAnalyticsRecord } from '@/lib/complaintAnalytics'
import { cairoDateString, cairoFirstDayOfMonth } from '@/lib/cairoTime'
import { useCatalogues } from '@/lib/useCatalogues'
import { resolveCatalogueKey } from '@/lib/catalogue'
import { useAuthStore } from '@/lib/auth'
type OrderItem = {
  id: string
  productName: string
  quantity: number
}

type OrderRecord = {
  id: string
  appOrderNo: string
  orderDate: string
  createdAt: string
  orderStatus: 'تم' | 'مؤجل' | 'لاغي' | 'حجز'
  orderMethod: 'FB' | 'Call' | 'App' | 'WhatsApp' | 'B2B' | 'W.S'
  orderType?: string
  orderReceiver?: string
  paymentMethod?: string
  customerType: 'جديد' | 'قديم' | 'عائد' | 'استكمال' | 'استرجاع' | 'استبدال' | 'تسويق' | 'تعويض' | 'فحص' | 'تحصيل'
  orderTotal: number
  items: OrderItem[]
  delivery?: {
    deliveryStatus: 'لم يخرج بعد' | 'جاهز' | 'في الطريق' | 'تم التوصيل'
    acceptedAt?: string | null
    readyAt?: string | null
    outForDeliveryAt?: string | null
    deliveredAt?: string | null
  }
}

type ReportComplaint = ComplaintAnalyticsRecord

// Average time-to-deliver: measured from the moment the branch first
// acknowledges the order (acceptedAt) to the moment it is marked
// delivered. We deliberately exclude orders missing either timestamp
// (e.g. older orders predating the timing-columns migration) instead
// of treating them as zero — that would skew the average downward.
function durationMinutes(from?: string | null, to?: string | null): number | null {
  if (!from || !to) return null
  const a = new Date(from).getTime()
  const b = new Date(to).getTime()
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null
  return (b - a) / 60000
}

function formatDurationMinutes(mins: number | null): string {
  if (mins === null || !Number.isFinite(mins)) return '—'
  const total = Math.max(0, Math.round(mins))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m} دقيقة`
  if (m === 0) return `${h} ساعة`
  return `${h} ساعة ${m} دقيقة`
}

function countBy<T extends string>(list: T[]) {
  const map = new Map<T, number>()
  for (const item of list) {
    map.set(item, (map.get(item) || 0) + 1)
  }
  return Array.from(map.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
}

export default function ReportsPage() {
  const { user } = useAuthStore()
  const role = user?.role
  const [isLoading, setIsLoading] = useState(true)
  const [orders, setOrders] = useState<OrderRecord[]>([])
  const [complaints, setComplaints] = useState<ReportComplaint[]>([])
  const [productLookup, setProductLookup] = useState<{ id: string; productName: string }[]>([])
  const [monthlyCompensationBudget, setMonthlyCompensationBudget] = useState(0)
  const [targetedStats, setTargetedStats] = useState<{
    monthLabel: string
    totalUnits: number
    branchUnits: number
    bySource: { orderType: string; units: number }[]
    productCount: number
    targetedProducts: { id: string; productName: string }[]
    perAgent: { agent: string; units: number }[]
    monthlyGoal: number
    achievementPct: number
  }>({ monthLabel: '', totalUnits: 0, branchUnits: 0, bySource: [], productCount: 0, targetedProducts: [], perAgent: [], monthlyGoal: 0, achievementPct: 0 })
  const [megaOrders, setMegaOrders] = useState<{
    threshold: number
    currentMonth: { label: string; rows: { agent: string; count: number }[] }
    previousMonth: { label: string; rows: { agent: string; count: number }[] }
  } | null>(null)
  const [megaOrdersLoading, setMegaOrdersLoading] = useState(false)
  const [megaOrdersError, setMegaOrdersError] = useState(false)

  const calculateMegaOrders = async () => {
    setMegaOrdersLoading(true)
    setMegaOrdersError(false)
    try {
      const res = await fetch('/api/reports/mega-orders')
      if (!res.ok) throw new Error()
      const data = await res.json()
      setMegaOrders(data)
    } catch {
      setMegaOrdersError(true)
    } finally {
      setMegaOrdersLoading(false)
    }
  }

  const today = cairoDateString()
  const firstDayOfMonth = cairoFirstDayOfMonth()

  const [dateFrom, setDateFrom] = useState(firstDayOfMonth)
  const [dateTo, setDateTo] = useState(today)
  // LOB (catalogue) filter — client-side only, over the same already-fetched
  // /api/orders response. 'all' means no filtering (existing behavior).
  const { catalogues, activeCatalogues } = useCatalogues()
  const [catalogueFilter, setCatalogueFilter] = useState<string>('all')

  const fetchOrders = async () => {
    setIsLoading(true)
    try {
      // Pass the report's date range to /api/orders so the server only
      // returns rows inside the window (default would be 90 days otherwise).
      const params = new URLSearchParams()
      if (dateFrom) params.set('from', dateFrom)
      if (dateTo) params.set('to', dateTo)
      const ordersUrl = params.toString() ? `/api/orders?${params.toString()}` : '/api/orders'

      const [ordersRes, complaintsRes, settingsRes, productsRes] = await Promise.all([
        fetch(ordersUrl),
        fetch('/api/complaints'),
        fetch('/api/order-settings'),
        fetch('/api/products'),
      ])

      const ordersData = await ordersRes.json()
      const complaintsData = await complaintsRes.json()
      const settingsData = await settingsRes.json()
      const productsData = await productsRes.json()

      setOrders(ordersData.orders || [])
      setComplaints(Array.isArray(complaintsData) ? complaintsData : [])
      const productsList = Array.isArray(productsData) ? productsData : (productsData.products || [])
      setProductLookup(
        productsList
          .filter((p: any) => p && p.id && p.productName)
          .map((p: any) => ({ id: p.id, productName: p.productName }))
      )
      setMonthlyCompensationBudget(Number(settingsData?.settings?.monthlyCompensationBudget) || 0)
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    fetchOrders()
    // Re-fetch from the server when the report's date window changes so
    // we only pull rows in range (instead of relying on a client-side filter).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo])

  // Targeted products follow the page's date filter (by delivery date). A month
  // picked from the first day gets its monthly goal; other windows show units only.
  useEffect(() => {
    let cancelled = false
    const loadTargeted = async () => {
      try {
        const qs = new URLSearchParams({ scope: 'admin' })
        if (dateFrom) qs.set('from', dateFrom)
        if (dateTo) qs.set('to', dateTo)
        const res = await fetch(`/api/products/targeted-stats?${qs.toString()}`)
        if (!res.ok || cancelled) return
        const data = await res.json()
        if (cancelled) return
        setTargetedStats({
          monthLabel: data.monthLabel || '',
          totalUnits: Number(data.totalUnits) || 0,
          branchUnits: Number(data.branchUnits) || 0,
          bySource: Array.isArray(data.bySource) ? data.bySource : [],
          productCount: Number(data.productCount) || 0,
          targetedProducts: Array.isArray(data.targetedProducts) ? data.targetedProducts : [],
          perAgent: Array.isArray(data.perAgent) ? data.perAgent : [],
          monthlyGoal: Number(data.monthlyGoal) || 0,
          achievementPct: Number(data.achievementPct) || 0,
        })
      } catch {
        /* ignore */
      }
    }
    loadTargeted()
    return () => {
      cancelled = true
    }
  }, [dateFrom, dateTo])

  const catalogueFilteredOrders = useMemo(() => {
    if (catalogueFilter === 'all') return orders
    if (catalogueFilter === 'exclude_instashop') {
      return orders.filter((o) => resolveCatalogueKey(o.orderType, catalogues) !== 'instashop')
    }
    return orders.filter((o) => resolveCatalogueKey(o.orderType, catalogues) === catalogueFilter)
  }, [orders, catalogueFilter, catalogues])

  const thisMonthOrders = useMemo(() => {
    return catalogueFilteredOrders.filter((o) => o.orderDate >= firstDayOfMonth && o.orderDate <= today)
  }, [catalogueFilteredOrders, firstDayOfMonth, today])

  const todayOrders = useMemo(() => {
    return catalogueFilteredOrders.filter((o) => o.orderDate === today)
  }, [catalogueFilteredOrders, today])

  const rangeOrders = useMemo(() => {
    return catalogueFilteredOrders.filter((o) => {
      if (dateFrom && o.orderDate < dateFrom) return false
      if (dateTo && o.orderDate > dateTo) return false
      return true
    })
  }, [catalogueFilteredOrders, dateFrom, dateTo])

  const monthStatus = useMemo(() => countBy(thisMonthOrders.map((o) => o.orderStatus)), [thisMonthOrders])
  const todayStatus = useMemo(() => countBy(todayOrders.map((o) => o.orderStatus)), [todayOrders])
  const sourceStats = useMemo(() => countBy(rangeOrders.map((o) => o.orderMethod)), [rangeOrders])
  const customerTypeStats = useMemo(() => countBy(rangeOrders.map((o) => o.customerType)), [rangeOrders])
  const deliveryStats = useMemo(() => countBy(rangeOrders.map((o) => o.delivery?.deliveryStatus || 'لم يخرج بعد')), [rangeOrders])

  // Revenue by نوع الطلب (order type): B2B, Online, Instashop, App, …
  // Only delivered ("تم") orders count toward revenue; other statuses are shown as count-only.
  const orderTypeRevenue = useMemo(() => {
    const map = new Map<string, { count: number; revenue: number; delivered: number }>()
    for (const o of rangeOrders) {
      const key = o.orderType || 'غير محدد'
      const entry = map.get(key) || { count: 0, revenue: 0, delivered: 0 }
      entry.count += 1
      if (o.orderStatus === 'تم') {
        entry.delivered += 1
        entry.revenue += Number(o.orderTotal || 0)
      }
      map.set(key, entry)
    }
    const rows = Array.from(map.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => (role === 'admin' ? b.revenue - a.revenue : b.count - a.count))
    const totalRevenue = rows.reduce((s, r) => s + r.revenue, 0)
    const totalCount = rows.reduce((s, r) => s + r.count, 0)
    const totalDelivered = rows.reduce((s, r) => s + r.delivered, 0)
    return { rows, totalRevenue, totalCount, totalDelivered }
  }, [rangeOrders, role])

  // Payment method mix. Cancelled orders are excluded (nothing was collected);
  // revenue (admin only) counts delivered orders, same rule as the revenue table.
  const paymentStats = useMemo(() => {
    const map = new Map<string, { count: number; revenue: number }>()
    for (const o of rangeOrders) {
      if (o.orderStatus === 'لاغي') continue
      const key = String(o.paymentMethod || '').trim() || 'غير محدد'
      const entry = map.get(key) || { count: 0, revenue: 0 }
      entry.count += 1
      if (o.orderStatus === 'تم') entry.revenue += Number(o.orderTotal || 0)
      map.set(key, entry)
    }
    const rows = Array.from(map.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.count - a.count)
    return {
      rows,
      total: rows.reduce((s, r) => s + r.count, 0),
      totalRevenue: rows.reduce((s, r) => s + r.revenue, 0),
    }
  }, [rangeOrders])

  // Orders per CS agent (orderReceiver). الفرع (branch / Instashop) is kept
  // out of the agent list and shown separately, same separation as the
  // targeted-products team total.
  const agentOrders = useMemo(() => {
    const map = new Map<string, { count: number; delivered: number }>()
    let branchCount = 0
    for (const o of rangeOrders) {
      const name = String(o.orderReceiver || '').trim() || 'غير محدد'
      if (name === 'الفرع') {
        branchCount += 1
        continue
      }
      const entry = map.get(name) || { count: 0, delivered: 0 }
      entry.count += 1
      if (o.orderStatus === 'تم') entry.delivered += 1
      map.set(name, entry)
    }
    const rows = Array.from(map.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.count - a.count)
    return {
      rows,
      total: rows.reduce((s, r) => s + r.count, 0),
      totalDelivered: rows.reduce((s, r) => s + r.delivered, 0),
      branchCount,
    }
  }, [rangeOrders])

  const deliveryDurationStats = useMemo(() => {
    // Primary signal is acceptedAt → deliveredAt. For orders that pre-date
    // the timing-columns migration we fall back to createdAt → deliveredAt
    // (less precise — includes any CS preparation delay before the order
    // was handed off to the branch) so the average stays meaningful for
    // historical date ranges instead of showing "—".
    const exact: number[] = []
    const fallback: number[] = []
    for (const o of rangeOrders) {
      if (o.delivery?.deliveryStatus !== 'تم التوصيل') continue
      const end = o.delivery?.deliveredAt
      if (!end) continue
      const ex = durationMinutes(o.delivery?.acceptedAt, end)
      if (ex !== null) {
        exact.push(ex)
      } else {
        const approx = durationMinutes(o.createdAt, end)
        if (approx !== null) fallback.push(approx)
      }
    }
    const all = [...exact, ...fallback]
    if (all.length === 0) {
      return {
        avgMinutes: null as number | null,
        count: 0,
        exactCount: 0,
        fallbackCount: 0,
        fastest: null as number | null,
        slowest: null as number | null,
      }
    }
    const sorted = [...all].sort((a, b) => a - b)
    return {
      avgMinutes: all.reduce((a, b) => a + b, 0) / all.length,
      count: all.length,
      exactCount: exact.length,
      fallbackCount: fallback.length,
      fastest: sorted[0],
      slowest: sorted[sorted.length - 1],
    }
  }, [rangeOrders])

  const topProducts = useMemo(() => {
    const map = new Map<string, number>()
    rangeOrders.forEach((order) => {
      order.items.forEach((item) => {
        map.set(item.productName, (map.get(item.productName) || 0) + Number(item.quantity || 0))
      })
    })

    return Array.from(map.entries())
      .map(([productName, soldCount]) => ({ productName, soldCount }))
      .sort((a, b) => b.soldCount - a.soldCount)
      .slice(0, 12)
  }, [rangeOrders])

  const complaintAnalytics = useMemo(() => {
    return calculateComplaintAnalytics(complaints, dateFrom, dateTo, new Date(), productLookup)
  }, [complaints, dateFrom, dateTo, productLookup])

  const isCompensationBudgetExceeded =
    monthlyCompensationBudget > 0 && complaintAnalytics.monthlyCompensation > monthlyCompensationBudget

  const resetToMonth = () => {
    setDateFrom(firstDayOfMonth)
    setDateTo(today)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">📈 تقارير خدمة العملاء</h1>
          <p className="text-gray-600 mt-1">متابعة الأداء اليومي والشهري وتحليل الطلبات</p>
        </div>
        <button
          onClick={fetchOrders}
          className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
        >
          تحديث البيانات
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <StatCard label="طلبات هذا الشهر" value={thisMonthOrders.length.toLocaleString()} />
        <StatCard label="طلبات اليوم" value={todayOrders.length.toLocaleString()} />
      </div>

      {/* 🎯 Targeted products report */}
      <section className="bg-white rounded-lg border-2 border-amber-200 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="font-bold text-gray-900">🎯 المنتجات المستهدفة</h2>
            <p className="text-xs text-gray-500">وحدات مباعة في الفترة المحددة (فلتر التاريخ أدناه) · تُحتسب بتاريخ التوصيل (تم التوصيل)</p>
          </div>
          <span className="px-3 py-1 rounded-full text-sm font-bold bg-amber-500 text-white">
            {targetedStats.monthlyGoal > 0
              ? `${targetedStats.totalUnits.toLocaleString()} / ${targetedStats.monthlyGoal.toLocaleString()} وحدة · ${targetedStats.achievementPct.toFixed(1)}% · ${targetedStats.monthLabel}`
              : `${targetedStats.totalUnits.toLocaleString()} وحدة · ${targetedStats.monthLabel}`}
          </span>
        </div>

        {targetedStats.monthlyGoal > 0 && (
          <div>
            <div className="h-2 w-full bg-amber-100 rounded-full overflow-hidden">
              <div
                className={`h-full ${targetedStats.achievementPct >= 100 ? 'bg-emerald-500' : 'bg-amber-500'}`}
                style={{ width: `${Math.min(100, targetedStats.achievementPct)}%` }}
              />
            </div>
            <div className="text-[11px] text-amber-800 mt-1 text-right">
              {targetedStats.achievementPct >= 100
                ? `🎉 تحقيق الهدف! (${targetedStats.achievementPct.toFixed(1)}%)`
                : `إنجاز الفريق الشهري (إجمالي جميع الوكيلات)`}
            </div>
          </div>
        )}

        {targetedStats.productCount === 0 ? (
          <div className="text-sm text-gray-500">لا توجد منتجات مستهدفة حالياً</div>
        ) : (
          <>
            <div className="text-xs text-gray-700">
              <span className="font-semibold">المنتجات المستهدفة ({targetedStats.productCount}):</span>{' '}
              {targetedStats.targetedProducts.map((p) => p.productName).join(' · ')}
            </div>
            {targetedStats.perAgent.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-amber-50 border-b border-amber-200">
                    <tr>
                      <th className="px-3 py-2 text-right font-semibold text-amber-900">الوكيل</th>
                      <th className="px-3 py-2 text-right font-semibold text-amber-900">الوحدات المباعة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {targetedStats.perAgent.map((row) => (
                      <tr key={row.agent} className="border-b border-gray-100">
                        <td className="px-3 py-2 text-gray-800">{row.agent}</td>
                        <td className="px-3 py-2 text-gray-900 font-bold">{row.units.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-amber-100 border-t-2 border-amber-300">
                    <tr>
                      <td className="px-3 py-2 font-bold text-amber-900">
                        الإجمالي
                        {targetedStats.monthlyGoal > 0 ? (
                          <span
                            className={`mr-2 inline-block px-2 py-0.5 rounded-full text-[11px] font-bold text-white ${
                              targetedStats.achievementPct >= 100 ? 'bg-emerald-600' : 'bg-amber-600'
                            }`}
                          >
                            {targetedStats.achievementPct.toFixed(1)}% من الهدف
                          </span>
                        ) : (
                          <span className="mr-2 inline-block px-2 py-0.5 rounded-full text-[11px] bg-gray-300 text-gray-700">
                            لم يتم تحديد هدف
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-bold text-amber-900">
                        {targetedStats.totalUnits.toLocaleString()}
                        <span className="text-amber-700 font-normal">
                          {' '}
                          / {targetedStats.monthlyGoal > 0 ? targetedStats.monthlyGoal.toLocaleString() : '—'}
                        </span>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {/* Segmentation by source — admin-only, never folded into the team
                goal above. branchUnits covers الفرع (Branch-type walk-ins +
                Instashop, which is always auto-received by الفرع). */}
            {role === 'admin' && (targetedStats.bySource.length > 0 || targetedStats.branchUnits > 0) && (
              <div className="pt-2 border-t border-amber-100 text-xs text-gray-600 space-y-1">
                {targetedStats.bySource.length > 0 && (
                  <div>
                    <span className="font-semibold">حسب المصدر:</span>{' '}
                    {targetedStats.bySource.map((s) => `${s.orderType}: ${s.units.toLocaleString()}`).join(' · ')}
                  </div>
                )}
                {targetedStats.branchUnits > 0 && (
                  <div className="text-gray-500">
                    وحدات الفرع (Instashop + طلبات الفرع المباشرة، غير محسوبة ضمن هدف الفريق): {targetedStats.branchUnits.toLocaleString()}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* Date range + order counts (right under targeted products) */}
      <section className="bg-white rounded-lg border border-gray-200 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1 text-right">من تاريخ</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg"
              dir="ltr"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1 text-right">إلى تاريخ</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg"
              dir="ltr"
            />
          </div>
          <button
            onClick={resetToMonth}
            className="px-4 py-2 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 font-semibold"
          >
            هذا الشهر
          </button>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1 text-right">قناة البيع (LOB)</label>
            <select
              value={catalogueFilter}
              onChange={(e) => setCatalogueFilter(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg"
            >
              <option value="all">كل القنوات</option>
              <option value="exclude_instashop">كل القنوات عدا إنستاشوب (Online/App/B2B)</option>
              {activeCatalogues.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </div>
          <div className="text-sm text-gray-600">عدد الطلبات في النطاق: {rangeOrders.length}</div>
        </div>
      </section>

      {!isLoading && (
        <>
          <section className="bg-white rounded-lg border border-gray-200 p-4 overflow-x-auto">
            <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
              <h2 className="font-bold text-gray-900">
                {role === 'admin' ? '💰' : '📦'} {role === 'admin' ? 'الطلبات والإيراد' : 'عدد الطلبات'} حسب نوع الطلب (B2B / Online / Instashop / App)
              </h2>
              {role === 'admin' && (
                <span className="text-xs text-gray-500">
                  إجمالي الإيراد المسلَّم: {orderTypeRevenue.totalRevenue.toLocaleString()} ج.م
                </span>
              )}
            </div>
            {orderTypeRevenue.rows.length === 0 ? (
              <div className="p-6 text-center text-gray-500">لا توجد بيانات في هذا النطاق</div>
            ) : (
              <table className="w-full min-w-[460px] text-sm">
                <thead className="bg-gray-100 border-b border-gray-200">
                  <tr>
                    <th className="px-3 py-2 text-right">نوع الطلب</th>
                    <th className="px-3 py-2 text-center">إجمالي الطلبات</th>
                    <th className="px-3 py-2 text-center">المسلَّم</th>
                    {role === 'admin' && <th className="px-3 py-2 text-right">الإيراد المسلَّم</th>}
                    <th className="px-3 py-2 text-center">{role === 'admin' ? 'النسبة من الإيراد' : 'النسبة من الطلبات'}</th>
                  </tr>
                </thead>
                <tbody>
                  {orderTypeRevenue.rows.map((row) => {
                    const share = role === 'admin'
                      ? orderTypeRevenue.totalRevenue > 0
                        ? Math.round((row.revenue / orderTypeRevenue.totalRevenue) * 100)
                        : 0
                      : orderTypeRevenue.totalCount > 0
                        ? Math.round((row.count / orderTypeRevenue.totalCount) * 100)
                        : 0
                    return (
                      <tr key={row.name} className="border-b border-gray-100">
                        <td className="px-3 py-2 font-semibold text-gray-900">{row.name}</td>
                        <td className="px-3 py-2 text-center text-gray-900">{row.count}</td>
                        <td className="px-3 py-2 text-center text-emerald-700 font-semibold">{row.delivered}</td>
                        {role === 'admin' && (
                          <td className="px-3 py-2 text-right font-bold text-emerald-800">
                            {row.revenue.toLocaleString()} ج.م
                          </td>
                        )}
                        <td className="px-3 py-2 text-center text-gray-700">{share}%</td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot className="bg-gray-50 border-t-2 border-gray-200 font-bold">
                  <tr>
                    <td className="px-3 py-2 text-gray-900">الإجمالي</td>
                    <td className="px-3 py-2 text-center text-gray-900">{orderTypeRevenue.totalCount}</td>
                    <td className="px-3 py-2 text-center text-emerald-700">{orderTypeRevenue.totalDelivered}</td>
                    {role === 'admin' && (
                      <td className="px-3 py-2 text-right text-emerald-800">
                        {orderTypeRevenue.totalRevenue.toLocaleString()} ج.م
                      </td>
                    )}
                    <td className="px-3 py-2 text-center text-gray-700">100%</td>
                  </tr>
                </tfoot>
              </table>
            )}
          </section>

          <section className="bg-white rounded-lg border border-gray-200 p-4 overflow-x-auto">
            <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
              <h2 className="font-bold text-gray-900">👥 عدد الطلبات لكل وكيل</h2>
              {agentOrders.branchCount > 0 && (
                <span className="text-xs text-gray-500">
                  طلبات الفرع (Instashop + الطلبات المباشرة) غير محسوبة هنا: {agentOrders.branchCount}
                </span>
              )}
            </div>
            {agentOrders.rows.length === 0 ? (
              <div className="p-6 text-center text-gray-500">لا توجد بيانات في هذا النطاق</div>
            ) : (
              <table className="w-full min-w-[420px] text-sm">
                <thead className="bg-gray-100 border-b border-gray-200">
                  <tr>
                    <th className="px-3 py-2 text-right">الوكيل</th>
                    <th className="px-3 py-2 text-center">إجمالي الطلبات</th>
                    <th className="px-3 py-2 text-center">المسلَّم</th>
                    <th className="px-3 py-2 text-center">النسبة من طلبات الوكلاء</th>
                  </tr>
                </thead>
                <tbody>
                  {agentOrders.rows.map((row) => (
                    <tr key={row.name} className="border-b border-gray-100">
                      <td className="px-3 py-2 font-semibold text-gray-900">{row.name}</td>
                      <td className="px-3 py-2 text-center text-gray-900">{row.count}</td>
                      <td className="px-3 py-2 text-center text-emerald-700 font-semibold">{row.delivered}</td>
                      <td className="px-3 py-2 text-center text-gray-700">
                        {agentOrders.total > 0 ? Math.round((row.count / agentOrders.total) * 100) : 0}%
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-gray-50 border-t-2 border-gray-200 font-bold">
                  <tr>
                    <td className="px-3 py-2 text-gray-900">الإجمالي</td>
                    <td className="px-3 py-2 text-center text-gray-900">{agentOrders.total}</td>
                    <td className="px-3 py-2 text-center text-emerald-700">{agentOrders.totalDelivered}</td>
                    <td className="px-3 py-2 text-center text-gray-700">100%</td>
                  </tr>
                </tfoot>
              </table>
            )}
          </section>

          <section className="bg-white rounded-lg border border-gray-200 p-4 overflow-x-auto">
            <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
              <h2 className="font-bold text-gray-900">💳 طرق الدفع</h2>
              <span className="text-xs text-gray-500">النسبة من الطلبات غير الملغاة في النطاق المحدد</span>
            </div>
            {paymentStats.rows.length === 0 ? (
              <div className="p-6 text-center text-gray-500">لا توجد بيانات في هذا النطاق</div>
            ) : (
              <table className="w-full min-w-[420px] text-sm">
                <thead className="bg-gray-100 border-b border-gray-200">
                  <tr>
                    <th className="px-3 py-2 text-right">طريقة الدفع</th>
                    <th className="px-3 py-2 text-center">عدد الطلبات</th>
                    <th className="px-3 py-2 text-center">النسبة</th>
                    {role === 'admin' && <th className="px-3 py-2 text-right">الإيراد المسلَّم</th>}
                  </tr>
                </thead>
                <tbody>
                  {paymentStats.rows.map((row) => {
                    const share = paymentStats.total > 0 ? (row.count / paymentStats.total) * 100 : 0
                    return (
                      <tr key={row.name} className="border-b border-gray-100">
                        <td className="px-3 py-2 font-semibold text-gray-900">{row.name}</td>
                        <td className="px-3 py-2 text-center text-gray-900">{row.count}</td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2 justify-center">
                            <div className="h-2 w-24 bg-gray-100 rounded-full overflow-hidden">
                              <div className="h-full bg-sky-500" style={{ width: `${share}%` }} />
                            </div>
                            <span className="text-gray-700 w-12 text-left">{share.toFixed(1)}%</span>
                          </div>
                        </td>
                        {role === 'admin' && (
                          <td className="px-3 py-2 text-right font-bold text-emerald-800">
                            {row.revenue.toLocaleString()} ج.م
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot className="bg-gray-50 border-t-2 border-gray-200 font-bold">
                  <tr>
                    <td className="px-3 py-2 text-gray-900">الإجمالي</td>
                    <td className="px-3 py-2 text-center text-gray-900">{paymentStats.total}</td>
                    <td className="px-3 py-2 text-center text-gray-700">100%</td>
                    {role === 'admin' && (
                      <td className="px-3 py-2 text-right text-emerald-800">
                        {paymentStats.totalRevenue.toLocaleString()} ج.م
                      </td>
                    )}
                  </tr>
                </tfoot>
              </table>
            )}
          </section>
        </>
      )}

      <section className="bg-white rounded-lg border border-gray-200 p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-bold text-gray-900">مؤشرات الشكاوى</h2>
          <span className="text-xs text-gray-500">إجمالي التعويض الشهري ثابت على شهر {complaintAnalytics.monthLabel}</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          <StatCard label="عدد التذاكر" value={complaintAnalytics.totalTickets.toLocaleString()} />
          <StatCard label="التذاكر المحلولة" value={complaintAnalytics.resolvedTickets.toLocaleString()} />
          <StatCard label="نسبة الحل" value={`${complaintAnalytics.resolutionRate}%`} />
          <StatCard label="متوسط SLA" value={complaintAnalytics.averageSlaLabel} />
          <StatCard label="تعويضات الشهر" value={`${complaintAnalytics.monthlyCompensation.toLocaleString()} ج.م`} />
        </div>

        <p className={`text-xs ${isCompensationBudgetExceeded ? 'text-red-700 font-semibold' : 'text-gray-500'}`}>
          الميزانية الشهرية: {monthlyCompensationBudget.toLocaleString()} ج.م
          {isCompensationBudgetExceeded
            ? ` | تم تجاوزها بمقدار ${(complaintAnalytics.monthlyCompensation - monthlyCompensationBudget).toLocaleString()} ج.م`
            : ' | ضمن الحد'}
        </p>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <section className="bg-gray-50 rounded-lg border border-gray-200 p-4 overflow-x-auto">
            <h3 className="font-bold text-gray-900 mb-3">أعلى أسباب الشكاوى</h3>
            <table className="w-full min-w-[460px] text-sm">
              <thead className="bg-gray-100 border-b border-gray-200">
                <tr>
                  <th className="px-3 py-2 text-center">الترتيب</th>
                  <th className="px-3 py-2 text-right">السبب</th>
                  <th className="px-3 py-2 text-center">العدد</th>
                  <th className="px-3 py-2 text-center">النسبة</th>
                </tr>
              </thead>
              <tbody>
                {complaintAnalytics.topReasons.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-6 text-center text-gray-500">لا توجد شكاوى في هذا النطاق</td>
                  </tr>
                ) : (
                  complaintAnalytics.topReasons.slice(0, 8).map((reason, index) => (
                    <tr key={reason.name} className="border-b border-gray-100">
                      <td className="px-3 py-2 text-center font-semibold">#{index + 1}</td>
                      <td className="px-3 py-2 text-gray-900">{reason.name}</td>
                      <td className="px-3 py-2 text-center">{reason.count}</td>
                      <td className="px-3 py-2 text-center">{reason.share}%</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>

          <section className="bg-gray-50 rounded-lg border border-gray-200 p-4 overflow-x-auto">
            <h3 className="font-bold text-gray-900 mb-3">ترتيب قنوات الشكاوى</h3>
            <table className="w-full min-w-[460px] text-sm">
              <thead className="bg-gray-100 border-b border-gray-200">
                <tr>
                  <th className="px-3 py-2 text-center">الترتيب</th>
                  <th className="px-3 py-2 text-right">القناة</th>
                  <th className="px-3 py-2 text-center">العدد</th>
                  <th className="px-3 py-2 text-center">النسبة</th>
                </tr>
              </thead>
              <tbody>
                {complaintAnalytics.topChannels.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-6 text-center text-gray-500">لا توجد شكاوى في هذا النطاق</td>
                  </tr>
                ) : (
                  complaintAnalytics.topChannels.slice(0, 8).map((channel, index) => (
                    <tr key={channel.name} className="border-b border-gray-100">
                      <td className="px-3 py-2 text-center font-semibold">#{index + 1}</td>
                      <td className="px-3 py-2 text-gray-900">{channel.name}</td>
                      <td className="px-3 py-2 text-center">{channel.count}</td>
                      <td className="px-3 py-2 text-center">{channel.share}%</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>
        </div>

        {/* Two-level Reason → Sub-reason breakdown (nested table). Shared
            shape with the admin dashboard; see complaintAnalytics.ts for
            the grouping logic. Parent rows are shaded red, sub-reasons
            indented underneath. */}
        <section className="bg-gray-50 rounded-lg border border-gray-200 p-4 overflow-x-auto mt-4">
          <h3 className="font-bold text-gray-900 mb-3">تفصيل الأسباب الفرعية</h3>
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-gray-100 border-b border-gray-200">
              <tr>
                <th className="px-3 py-2 text-right">السبب / السبب الفرعي</th>
                <th className="px-3 py-2 text-center">العدد</th>
                <th className="px-3 py-2 text-center">النسبة داخل السبب</th>
                <th className="px-3 py-2 text-center">النسبة من الإجمالي</th>
              </tr>
            </thead>
            <tbody>
              {complaintAnalytics.reasonBreakdown.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center text-gray-500">لا توجد شكاوى في هذا النطاق</td>
                </tr>
              ) : (
                complaintAnalytics.reasonBreakdown.map((parent) => (
                  <Fragment key={parent.name}>
                    <tr className="bg-red-50 border-b border-red-100">
                      <td className="px-3 py-2 font-bold text-red-900">{parent.name}</td>
                      <td className="px-3 py-2 text-center font-bold text-red-900">{parent.count}</td>
                      <td className="px-3 py-2 text-center text-red-900">—</td>
                      <td className="px-3 py-2 text-center font-bold text-red-900">{parent.share}%</td>
                    </tr>
                    {parent.subReasons.map((sub) => (
                      <tr key={`${parent.name}::${sub.name}`} className="border-b border-gray-100">
                        <td className="px-3 py-2 text-gray-700 pr-8">└ {sub.name}</td>
                        <td className="px-3 py-2 text-center">{sub.count}</td>
                        <td className="px-3 py-2 text-center">{sub.share}%</td>
                        <td className="px-3 py-2 text-center text-gray-500">{sub.shareOfTotal}%</td>
                      </tr>
                    ))}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
        </section>

        {/* Top problem products */}
        <section className="bg-gradient-to-br from-amber-50 to-orange-50 rounded-lg border-2 border-amber-200 p-4 mt-4 overflow-x-auto">
          <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
            <h3 className="font-bold text-gray-900">🛒 أعلى المنتجات إثارة للشكاوى</h3>
            <span className="text-xs text-gray-600">
              {complaintAnalytics.complaintsWithProducts} شكوى مرتبطة بمنتجات من إجمالي {complaintAnalytics.totalTickets}
            </span>
          </div>
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-amber-100 border-b border-amber-200">
              <tr>
                <th className="px-3 py-2 text-center">الترتيب</th>
                <th className="px-3 py-2 text-right">المنتج</th>
                <th className="px-3 py-2 text-center">عدد الشكاوى</th>
                <th className="px-3 py-2 text-right">أبرز سبب</th>
                <th className="px-3 py-2 text-center">إجمالي التعويض</th>
                <th className="px-3 py-2 text-center">% من شكاوى المنتجات</th>
              </tr>
            </thead>
            <tbody>
              {complaintAnalytics.topProducts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                    لا توجد شكاوى مرتبطة بمنتجات في هذا النطاق
                  </td>
                </tr>
              ) : (
                complaintAnalytics.topProducts.slice(0, 10).map((product, index) => (
                  <tr key={product.name} className="border-b border-amber-100 hover:bg-amber-50/60">
                    <td className="px-3 py-2 text-center font-semibold">#{index + 1}</td>
                    <td className="px-3 py-2 text-gray-900 font-medium">{product.name}</td>
                    <td className="px-3 py-2 text-center font-bold text-red-700">{product.count}</td>
                    <td className="px-3 py-2 text-gray-700 text-xs">{product.topReason}</td>
                    <td className="px-3 py-2 text-center text-gray-800">
                      {product.compensation.toLocaleString()} ج.م
                    </td>
                    <td className="px-3 py-2 text-center">{product.share}%</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      </section>

      {isLoading ? (
        <div className="p-8 text-center text-gray-500">⏳ جاري تحميل التقارير...</div>
      ) : (
        <>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <ReportTable title="حالة الطلبات اليوم" rows={todayStatus.map((s) => ({ name: s.name, value: s.count }))} emptyLabel="لا توجد طلبات اليوم" />
            <ReportTable title="حالة الطلبات هذا الشهر" rows={monthStatus.map((s) => ({ name: s.name, value: s.count }))} emptyLabel="لا توجد طلبات هذا الشهر" />
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <ReportTable title="مصدر الطلبات (Call / App / FB ...)" rows={sourceStats.map((s) => ({ name: s.name, value: s.count }))} emptyLabel="لا توجد بيانات" />
            <ReportTable title="نوع العميل (جديد / قديم / عائد ...)" rows={customerTypeStats.map((s) => ({ name: s.name, value: s.count }))} emptyLabel="لا توجد بيانات" />
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <ReportTable title="حالة التوصيل" rows={deliveryStats.map((s) => ({ name: s.name, value: s.count }))} emptyLabel="لا توجد بيانات" />

            <section className="bg-white rounded-lg border border-gray-200 p-4">
              <h2 className="font-bold text-gray-900 mb-3">⏱️ متوسط مدة التوصيل</h2>
              <p className="text-3xl font-bold text-blue-700">
                {formatDurationMinutes(deliveryDurationStats.avgMinutes)}
              </p>
              <p className="text-xs text-gray-500 mt-1">
                {deliveryDurationStats.count > 0
                  ? `محسوبة من ${deliveryDurationStats.count} طلب موصل — من وقت قبول الفرع حتى التسليم`
                  : 'لا توجد بيانات كافية في هذا النطاق لحساب متوسط مدة التوصيل'}
              </p>
              {deliveryDurationStats.fallbackCount > 0 && (
                <p className="text-xs text-amber-700 mt-1">
                  ⚠️ {deliveryDurationStats.fallbackCount} من الطلبات تم حساب وقتها تقريبياً من وقت إنشاء الطلب لأنها سابقة لـ migration التوقيتات
                </p>
              )}
              {deliveryDurationStats.count > 0 && (
                <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                  <div className="bg-green-50 rounded p-2 border border-green-100">
                    <p className="text-xs text-gray-600">أسرع توصيل</p>
                    <p className="font-bold text-green-700">{formatDurationMinutes(deliveryDurationStats.fastest)}</p>
                  </div>
                  <div className="bg-red-50 rounded p-2 border border-red-100">
                    <p className="text-xs text-gray-600">أبطأ توصيل</p>
                    <p className="font-bold text-red-700">{formatDurationMinutes(deliveryDurationStats.slowest)}</p>
                  </div>
                </div>
              )}
            </section>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <section className="bg-white rounded-lg border border-gray-200 p-4 overflow-x-auto">
              <h2 className="font-bold text-gray-900 mb-3">المنتجات المباعة بالكمية (حسب النطاق)</h2>
              {topProducts.length === 0 ? (
                <div className="p-6 text-center text-gray-500">لا توجد بيانات منتجات في هذا النطاق</div>
              ) : (
                <table className="w-full min-w-[480px] text-sm">
                  <thead className="bg-gray-100 border-b border-gray-200">
                    <tr>
                      <th className="px-3 py-2 text-right">المنتج</th>
                      <th className="px-3 py-2 text-center">الكمية المباعة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topProducts.map((p) => (
                      <tr key={p.productName} className="border-b border-gray-100">
                        <td className="px-3 py-2 text-gray-900">{p.productName}</td>
                        <td className="px-3 py-2 text-center font-semibold text-gray-900">{p.soldCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>

          <section className="bg-white rounded-lg border border-gray-200 p-4">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 mb-3">
              <div>
                <h2 className="font-bold text-gray-900">💎 طلبات ميجا (Mega Orders)</h2>
                <p className="text-xs text-gray-500">
                  عدد الطلبات المُوصّلة لكل وكيل تجاوزت قيمتها (بعد الخصومات، بدون رصيد المحفظة، وبدون رسوم
                  التوصيل) الحد المحدد في الإعدادات{megaOrders ? ` (${megaOrders.threshold.toLocaleString()} ج.م)` : ''}.
                  يعرض الشهر الحالي حتى اليوم والشهر السابق بالكامل فقط — بدون سجل تاريخي.
                </p>
              </div>
              <button
                type="button"
                onClick={calculateMegaOrders}
                disabled={megaOrdersLoading}
                className="px-4 py-2 rounded-lg bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50 font-semibold whitespace-nowrap"
              >
                {megaOrdersLoading ? 'جاري الحساب...' : '📐 احسب طلبات ميجا'}
              </button>
            </div>

            {megaOrdersError && (
              <div className="p-3 text-center text-red-600 text-sm">تعذر حساب طلبات ميجا، حاول مرة أخرى</div>
            )}

            {megaOrders && !megaOrdersError && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <ReportTable
                  title={`الشهر الحالي — ${megaOrders.currentMonth.label}`}
                  rows={megaOrders.currentMonth.rows.map((r) => ({ name: r.agent, value: r.count }))}
                  emptyLabel="لا توجد طلبات ميجا هذا الشهر"
                />
                <ReportTable
                  title={`الشهر السابق — ${megaOrders.previousMonth.label}`}
                  rows={megaOrders.previousMonth.rows.map((r) => ({ name: r.agent, value: r.count }))}
                  emptyLabel="لا توجد طلبات ميجا الشهر السابق"
                />
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white rounded-lg border border-gray-200 p-4">
      <p className="text-sm text-gray-500">{label}</p>
      <p className="text-2xl font-bold text-gray-900 mt-1">{value}</p>
    </div>
  )
}

function ReportTable({
  title,
  rows,
  emptyLabel,
}: {
  title: string
  rows: Array<{ name: string; value: number }>
  emptyLabel: string
}) {
  return (
    <section className="bg-white rounded-lg border border-gray-200 p-4 overflow-x-auto">
      <h2 className="font-bold text-gray-900 mb-3">{title}</h2>
      {rows.length === 0 ? (
        <div className="p-6 text-center text-gray-500">{emptyLabel}</div>
      ) : (
        <table className="w-full min-w-[420px] text-sm">
          <thead className="bg-gray-100 border-b border-gray-200">
            <tr>
              <th className="px-3 py-2 text-right">التصنيف</th>
              <th className="px-3 py-2 text-center">العدد</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name} className="border-b border-gray-100">
                <td className="px-3 py-2 text-gray-900">{row.name}</td>
                <td className="px-3 py-2 text-center font-semibold text-gray-900">{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
