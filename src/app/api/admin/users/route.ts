import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase-admin'
import { requireAdmin, isValidRole } from '@/lib/admin-guard'
import { activeCsAgents } from '@/lib/retentionAgents'
import { readOrderSettings } from '@/lib/omsData'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** GET /api/admin/users — list all profiles. */
export async function GET(request: NextRequest) {
  try {
    const guard = await requireAdmin(request)
    if (guard instanceof NextResponse) return guard

    if (request.nextUrl.searchParams.get('retention') === '1') {
      const [agents, settings] = await Promise.all([activeCsAgents(), readOrderSettings()])
      const selected = settings.retention?.agentIds || []
      return NextResponse.json({ agents, selected: agents.filter(a => selected.includes(a.id)).map(a => a.id) })
    }

    const supabaseAdmin = getSupabaseAdmin()

    const { data, error } = await supabaseAdmin
      .from('profiles')
      .select('id,email,name,role,"isActive","createdAt","updatedAt"')
      .order('createdAt', { ascending: true })

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ users: data ?? [] })
  } catch (err) {
    console.error('[api/admin/users GET] unhandled:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 },
    )
  }
}

/** POST /api/admin/users — create a new user. */
export async function POST(request: NextRequest) {
  try {
    const guard = await requireAdmin(request)
    if (guard instanceof NextResponse) return guard

    let body: {
      email?: string
      password?: string
      name?: string
      role?: string
    }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const email = (body.email || '').trim().toLowerCase()
    const password = body.password || ''
    const name = (body.name || '').trim()
    const role = body.role

    if (!email || !password || !name || !role) {
      return NextResponse.json(
        { error: 'email, password, name and role are required' },
        { status: 400 },
      )
    }
    if (!isValidRole(role)) {
      return NextResponse.json(
        { error: 'role must be one of: cs, branch, admin' },
        { status: 400 },
      )
    }
    if (password.length < 8) {
      return NextResponse.json(
        { error: 'password must be at least 8 characters' },
        { status: 400 },
      )
    }

    const supabaseAdmin = getSupabaseAdmin()

    // Create the auth user (auto-confirmed so they can log in immediately).
    const { data: created, error: createError } =
      await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { name, role },
      })

    if (createError || !created.user) {
      return NextResponse.json(
        { error: createError?.message || 'Failed to create auth user' },
        { status: 400 },
      )
    }

    // Upsert so this works whether or not the on_auth_user_created trigger
    // fired first. Guarantees a profile row exists with the admin-supplied
    // name/role.
    const { error: profileError } = await supabaseAdmin
      .from('profiles')
      .upsert(
        {
          id: created.user.id,
          email,
          name,
          role,
          isActive: true,
          updatedAt: new Date().toISOString(),
        },
        { onConflict: 'id' },
      )

    if (profileError) {
      // Roll back auth user so we don't leave an orphan.
      await supabaseAdmin.auth.admin.deleteUser(created.user.id)
      return NextResponse.json(
        { error: `Profile creation failed: ${profileError.message}` },
        { status: 500 },
      )
    }

    return NextResponse.json(
      {
        user: {
          id: created.user.id,
          email,
          name,
          role,
          isActive: true,
        },
      },
      { status: 201 },
    )
  } catch (err) {
    console.error('[api/admin/users POST] unhandled:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 },
    )
  }
}
