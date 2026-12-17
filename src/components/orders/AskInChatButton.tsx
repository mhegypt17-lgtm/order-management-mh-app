'use client'

import { ASK_IN_CHAT_EVENT } from '@/lib/chatOrders'

// Opens the chat panel with this order already mentioned in the draft.
// Pure client event: no request is made until the message is sent.
export default function AskInChatButton({
  orderId,
  orderNo,
  customerName,
  className,
}: {
  orderId: string
  orderNo: string
  customerName?: string | null
  className?: string
}) {
  if (!orderId || !orderNo) return null
  return (
    <button
      type="button"
      onClick={() =>
        window.dispatchEvent(
          new CustomEvent(ASK_IN_CHAT_EVENT, { detail: { id: orderId, no: orderNo, name: String(customerName || '').trim() } }),
        )
      }
      className={
        className ||
        'px-3 py-1.5 rounded-lg bg-indigo-50 border border-indigo-300 text-indigo-800 hover:bg-indigo-100 text-sm font-semibold'
      }
      title="افتح المحادثة مع ذكر هذا الطلب"
    >
      💬 اسأل في المحادثة
    </button>
  )
}
