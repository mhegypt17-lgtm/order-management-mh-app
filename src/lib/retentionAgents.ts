import { getSupabaseAdmin } from '@/lib/supabase-admin'

export async function activeCsAgents(ids?: string[]): Promise<{ id: string; name: string }[]> {
  if (ids?.length === 0) return []
  const query = getSupabaseAdmin().from('profiles').select('id,name')
    .eq('role', 'cs').eq('isActive', true).order('name')
  if (ids) query.in('id', ids)
  const { data, error } = await query
  if (error) throw new Error(error.message)
  return data.map(({ id, name }) => ({ id, name: name.trim() }))
}

export async function retentionAgentNames(ids: string[] = []) {
  const profiles = await activeCsAgents(ids)
  return Array.from(new Set(profiles.map(p => p.name).filter(Boolean)))
}
