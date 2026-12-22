import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '@/lib/supabase'

export const CHAT_EMOJIS = ['👍', '❤️', '😂', '😮', '🙏', '✅'] as const
type Emoji = typeof CHAT_EMOJIS[number]
type ReactionRow = {
  message_id: string
  revision: number
  reactions: Record<string, { name: string; emoji: Emoji }>
}

export function useChatReactions(open: boolean, messages: { id: string }[], userId: string) {
  const [rows, setRows] = useState(() => new Map<string, ReactionRow>())
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const ids = useRef<string[]>([])

  const merge = useCallback((incoming: ReactionRow[]) => {
    setRows(prev => {
      const next = new Map(prev)
      for (const row of incoming) {
        if (row.revision > (next.get(row.message_id)?.revision ?? 0)) next.set(row.message_id, row)
      }
      return next
    })
  }, [])

  useEffect(() => {
    ids.current = messages.map(m => m.id)
    setRows(prev => new Map([...prev].filter(([id]) => ids.current.includes(id))))
  }, [messages])

  const hasMessages = messages.length > 0
  useEffect(() => {
    if (!open || !hasMessages) return
    let active = true
    async function load() {
      const visible = ids.current
      for (let i = 0; i < visible.length; i += 100) {
        const { data, error } = await supabase.from('chat_reactions')
          .select('message_id,revision,reactions').in('message_id', visible.slice(i, i + 100))
        if (!active) return
        if (error) {
          console.error('[chat] reactions load failed', error)
          setError(true)
          return
        }
        merge(data)
      }
      setError(false)
    }
    const channel = supabase.channel('chat-reactions-rt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_reactions' }, payload => {
        if (active && payload.eventType !== 'DELETE') merge([payload.new as ReactionRow])
      })
      .subscribe(status => {
        if (!active) return
        if (status === 'SUBSCRIBED') void load()
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setError(true)
      })
    return () => {
      active = false
      void supabase.removeChannel(channel)
    }
  }, [open, hasMessages, merge])

  async function react(id: string, emoji: Emoji) {
    if (saving) return
    setSaving(id)
    try {
      const current = rows.get(id)?.reactions[userId]?.emoji
      const { data, error } = await supabase.rpc('set_chat_reaction', {
        p_message_id: id, p_emoji: current === emoji ? null : emoji,
      }).single<ReactionRow>()
      if (error) throw error
      merge([data])
    } catch (error) {
      console.error('[chat] reaction failed', error)
      toast.error('تعذر حفظ التفاعل، حاول مرة أخرى')
    } finally {
      setSaving(null)
    }
  }

  return { rows, saving, react, error }
}
