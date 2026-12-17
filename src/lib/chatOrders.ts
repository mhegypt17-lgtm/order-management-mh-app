// Order mentions in the in-app chat.
//
// A mention is stored inside the message text as a compact token, so the
// chat_messages table does not change:
//   [[order:<orderId>|<orderNo>|<customerName>]]
// The composer shows the short "#<orderNo>" and swaps it for the token on send.
// A chip is rendered from the token alone (order number + customer name), so
// showing messages never needs a lookup of the orders.

export interface OrderRef {
  id: string
  no: string
  name: string
}

const TOKEN_RE = /\[\[order:([A-Za-z0-9_-]{1,80})\|([^|\]]{0,60})\|([^\]]{0,60})\]\]/g

const cleanPart = (s: unknown, max: number) =>
  String(s ?? '')
    .replace(/[\[\]|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

export function orderToken(ref: OrderRef): string {
  return `[[order:${ref.id}|${cleanPart(ref.no, 40)}|${cleanPart(ref.name, 40)}]]`
}

/** Chip / plain wording: "عماد كار: 121226online1". */
export function orderLabel(ref: { no: string; name: string }): string {
  return ref.name ? `${ref.name}: ${ref.no}` : ref.no
}

export type ChatPart = { type: 'text'; value: string } | { type: 'order'; id: string; no: string; name: string }

export function parseChatText(text: string): ChatPart[] {
  const parts: ChatPart[] = []
  let last = 0
  const src = String(text ?? '')
  for (const m of src.matchAll(TOKEN_RE)) {
    const at = m.index ?? 0
    if (at > last) parts.push({ type: 'text', value: src.slice(last, at) })
    parts.push({ type: 'order', id: m[1], no: m[2].trim(), name: m[3].trim() })
    last = at + m[0].length
  }
  if (last < src.length) parts.push({ type: 'text', value: src.slice(last) })
  return parts
}

/** Message text with every order token turned into its readable label (toasts, reply quotes). */
export function toPlainText(text: string): string {
  return parseChatText(text)
    .map((p) => (p.type === 'text' ? p.value : `📦 ${orderLabel(p)}`))
    .join('')
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Turns the composer's short "#<orderNo>" into tokens for the orders the agent
 * actually picked. A "#..." the agent typed by hand (not picked) stays plain text.
 */
export function encodeMentions(text: string, picked: OrderRef[]): string {
  let out = text
  for (const ref of picked) {
    if (!ref.no) continue
    out = out.replace(new RegExp(`#${escapeRe(ref.no)}(?![A-Za-z0-9])`, 'g'), () => orderToken(ref))
  }
  return out
}

/**
 * The "#query" being typed at the caret (start of text or after whitespace), or null.
 * Spaces are allowed in the query (customer names have them). Once the text after
 * the "#" is an already-picked order number followed by a space, the mention is done.
 */
export function activeMention(text: string, caret: number, pickedNos: string[] = []): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const m = /(^|\s)#([^\n#]{0,30})$/.exec(before)
  if (!m) return null
  const query = m[2]
  if (pickedNos.some((no) => no && query.startsWith(`${no} `))) return null
  return { start: before.length - query.length - 1, query }
}

const digits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))

export function filterOrders<T extends { no: string; name: string }>(orders: T[], query: string, limit = 8): T[] {
  const q = digits(query).trim().toLowerCase()
  const hits = q
    ? orders.filter((o) => digits(o.no).toLowerCase().includes(q) || digits(o.name).toLowerCase().includes(q))
    : orders
  return hits.slice(0, limit)
}

/** Where a chip opens: the branch has its own order screen. */
export function orderHref(role: string, id: string): string {
  return role === 'branch' ? `/branch/${encodeURIComponent(id)}` : `/orders/${encodeURIComponent(id)}`
}

export const ASK_IN_CHAT_EVENT = 'chat:ask-order'
