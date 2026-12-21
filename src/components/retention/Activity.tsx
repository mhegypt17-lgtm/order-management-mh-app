'use client'

import { useEffect, useState } from 'react'
import { addDays, cairoDateString, formatCairoDateTime } from '@/lib/cairoTime'
import { reasonLabel, resultLabel, type ContactAction, type Outcome } from '@/lib/retentionQueue'
import { matchesQuery } from '@/lib/retentionView'
import CustomerDetails from './CustomerDetails'

type Entry = {
  id: string
  customerId: string
  name: string
  phone: string
  agent: string
  contactedAt: string
  result: string
  note: string
  reason: string | null
  nextCallAt: string | null
  reached: boolean
  outcome: Outcome
  status: string
  delay: number | null
}

const percent = (n: number, total: number) => total ? `${Math.round(100 * n / total)}%` : '—'

function Results({ rows, agent, names }: { rows: Entry[]; agent: string; names: string[] }) {
  const reasons = new Map<string, number>()
  const attempts = new Map<string, number>()
  const delays = new Map<string, number>()
  const daily = new Map<string, number>()
  for (const row of rows) {
    // Newest first, so the earliest selected team contact wins.
    if (row.delay != null) delays.set(row.customerId, row.delay)
    if (row.result !== 'whatsapp_sent') {
      const day = cairoDateString(row.contactedAt)
      daily.set(day, (daily.get(day) || 0) + 1)
    }
    if (row.reason) reasons.set(row.reason, (reasons.get(row.reason) || 0) + 1)
    if (!row.reached && row.result !== 'whatsapp_sent') attempts.set(row.customerId, (attempts.get(row.customerId) || 0) + 1)
  }
  const repeated = Array.from(attempts).filter(([id, n]) => n >= 3 && !rows.some(r => r.customerId === id && (r.reached || r.outcome === 'won')))
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="w-full text-center whitespace-nowrap [&_td]:p-2 [&_th]:p-2">
          <thead className="bg-gray-100"><tr>
            {['الموظف', 'عملاء', 'محاولات اتصال', 'نسبة الرد', 'لم يرد', 'رقم خاطئ', 'واتساب', 'وعد بالطلب', 'عملاء طلبوا', 'قيد القياس', 'نسبة النجاح'].map(h => <th key={h}>{h}</th>)}
          </tr></thead>
          <tbody>{['', ...names].map(name => {
            const group = name ? rows.filter(r => r.agent === name) : rows
            const calls = group.filter(r => r.result !== 'whatsapp_sent')
            const won = group.filter(r => r.outcome === 'won')
            const pending = group.filter(r => r.outcome === 'pending').length
            const count = (result: string) => group.filter(r => r.result === result).length
            return <tr key={name} className={`border-b ${name === agent ? 'bg-emerald-50' : ''}`}>
              <td>{name || 'الفريق'} {name && name === agent && '(أنا)'}</td>
              <td>{new Set(group.map(r => r.customerId)).size}</td><td>{calls.length}</td>
              <td>{percent(calls.filter(r => r.reached).length, calls.length)}</td>
              <td>{count('no_answer')} ({percent(count('no_answer'), calls.length)})</td>
              <td>{count('wrong_number')} ({percent(count('wrong_number'), calls.length)})</td>
              <td>{count('whatsapp_sent')}</td><td>{count('promised')}</td>
              <td>{new Set(won.map(r => r.customerId)).size}</td><td>{pending}</td>
              <td>{percent(won.length, group.length - pending)}</td>
            </tr>
          })}</tbody>
        </table>
      </div>
      <p className="text-xs text-gray-600">نسبة النجاح = الإجراءات التي تبعها طلب غير ملغى خلال ٣٠ يوماً وقبل التواصل التالي ÷ الإجراءات المحسومة. لا تدخل النتائج قيد القياس في النسبة. واتساب منفصل عن محاولات الاتصال.</p>
      <p>متابعات مستحقة من الفترة: {rows.filter(r => r.status === 'مستحق').length} · عملاء لم نصل إليهم بعد ٣ محاولات أو أكثر: {repeated.length}</p>
      {delays.size > 0 && <p>متوسط الأيام من بداية المرحلة الأولى إلى أول إجراء في الفترة: {(Array.from(delays.values()).reduce((a,b) => a + b, 0) / delays.size).toFixed(1)}</p>}
      <details><summary className="cursor-pointer text-indigo-700">محاولات الاتصال اليومية للفريق</summary>
        {Array.from(daily, ([day, count]) => <p key={day}>{day} · {count}</p>)}
      </details>
      {reasons.size > 0 && <p>أسباب الرفض: {Array.from(reasons).sort((a,b) => b[1] - a[1]).map(([key,n]) => `${reasonLabel(key)} (${n})`).join(' · ')}</p>}
    </div>
  )
}

export default function Activity({ agent, agents, actions, report, refresh }: {
  agent: string; agents: string[]; actions: ContactAction[]; report: boolean; refresh: number
}) {
  const [to, setTo] = useState(() => cairoDateString())
  const [from, setFrom] = useState(() => addDays(to, -6))
  const [range, setRange] = useState({ from, to })
  const [employee, setEmployee] = useState('')
  const [action, setAction] = useState('')
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<Entry[] | null>(null)
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(50)
  useEffect(() => {
    let active = true
    setRows(null)
    setError('')
    setLimit(50)
    async function load() {
      try {
        const res = await fetch(`/api/retention/activity?from=${range.from}&to=${range.to}`, { cache: 'no-store' })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error)
        if (active) setRows(data)
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'تعذر تحميل السجل')
      }
    }
    void load()
    return () => { active = false }
  }, [range, refresh])
  const filtered = rows?.filter(r => (!employee || employee === r.agent) && (!action || action === r.result) && matchesQuery(r, query)) || []
  return (
    <section className="bg-white rounded-xl border p-4 space-y-3 text-sm">
      <form className="flex flex-wrap gap-2 items-center" onSubmit={e => {
        e.preventDefault()
        setRange({ from, to })
        setEmployee('')
        setAction('')
      }}>
        <label>من <input className="border rounded p-1" type="date" required value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label>إلى <input className="border rounded p-1" type="date" required value={to} onChange={e => setTo(e.target.value)} /></label>
        <button className="bg-indigo-700 text-white rounded px-3 py-1">عرض الفترة</button>
        <span className="text-gray-500">حتى ٣١ يوماً</span>
      </form>
      <p className="text-gray-600">الفترة المعروضة: {range.from} — {range.to}</p>
      {error ? <p role="alert" className="text-red-700">{error}</p> : !rows ? <p>جاري التحميل...</p> : report ?
        <Results rows={rows.filter(r => agents.includes(r.agent))} agent={agent} names={agents} /> : <>
          <div className="flex flex-wrap gap-2">
            <input className="border rounded p-2" placeholder="اسم العميل أو رقم الهاتف" type="search" value={query} onChange={e => setQuery(e.target.value)} />
            <select aria-label="الموظف" className="border rounded p-2" value={employee} onChange={e => setEmployee(e.target.value)}>
              <option value="">كل السجل</option>
              {agents.map(a => <option key={a}>{a}</option>)}
            </select>
            <select aria-label="الإجراء" className="border rounded p-2" value={action} onChange={e => setAction(e.target.value)}>
              <option value="">كل الإجراءات</option>
              {Array.from(new Set(rows.map(r => r.result))).map(a => <option key={a} value={a}>{resultLabel(a, actions)}</option>)}
            </select>
          </div>
          <p>عدد الإجراءات: {filtered.length}</p>
          {filtered.slice(0, limit).map(r => <article key={r.id} className="border-t pt-3 space-y-1">
            <div className="flex flex-wrap gap-2 items-center">
              <b>{r.name}</b><span dir="ltr">{r.phone}</span>
              <span className={`rounded px-2 ${r.status === 'مستحق' ? 'bg-red-100' : r.status === 'طلب' ? 'bg-green-100' : 'bg-gray-100'}`}>{r.status}</span>
            </div>
            <p>{formatCairoDateTime(r.contactedAt)} · {r.agent} · {resultLabel(r.result, actions)} {reasonLabel(r.reason)}</p>
            {r.note && <p className="break-words">{r.note}</p>}
            {r.nextCallAt && <p className="text-gray-600">الموعد المسجل: {formatCairoDateTime(r.nextCallAt)}</p>}
            <CustomerDetails customerId={r.customerId} name={r.name} days={0} audience="cs" historyOnly />
          </article>)}
          {filtered.length > limit && <button className="text-indigo-700 underline" onClick={() => setLimit(limit + 50)}>عرض المزيد</button>}
        </>}
    </section>
  )
}
