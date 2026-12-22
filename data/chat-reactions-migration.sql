-- Run once in Supabase SQL Editor after chat_messages and profiles exist.
create table if not exists public.chat_reactions (
  message_id text primary key references public.chat_messages(id) on delete cascade,
  reactions jsonb not null default '{}',
  revision integer not null default 1
);

alter table public.chat_reactions enable row level security;
revoke all on public.chat_reactions from anon, authenticated;
grant select on public.chat_reactions to authenticated;
drop policy if exists chat_reactions_read on public.chat_reactions;
create policy chat_reactions_read on public.chat_reactions for select to authenticated
  using (true);

-- A single atomic update preserves other users' reactions during simultaneous clicks.
create or replace function public.set_chat_reaction(p_message_id text, p_emoji text)
returns public.chat_reactions
language plpgsql security definer set search_path = ''
as $$
declare
  actor text := auth.uid()::text;
  actor_name text;
  entry jsonb;
  saved public.chat_reactions;
begin
  select trim(name) into actor_name from public.profiles
    where id = auth.uid() and "isActive" and role in ('cs', 'admin', 'branch');
  if nullif(actor_name, '') is null then
    raise exception 'Active chat profile required';
  end if;
  if p_emoji is not null and p_emoji not in ('👍', '❤️', '😂', '😮', '🙏', '✅') then
    raise exception 'Invalid reaction';
  end if;
  entry := case when p_emoji is null then '{}'::jsonb
    else jsonb_build_object(actor, jsonb_build_object('name', actor_name, 'emoji', p_emoji)) end;
  insert into public.chat_reactions as r (message_id, reactions)
    values (p_message_id, entry)
    on conflict (message_id) do update set
      reactions = (r.reactions - actor) || excluded.reactions,
      revision = r.revision + 1
    returning * into saved;
  return saved;
end;
$$;

revoke execute on function public.set_chat_reaction(text, text) from public, anon;
grant execute on function public.set_chat_reaction(text, text) to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_reactions') then
    alter publication supabase_realtime add table public.chat_reactions;
  end if;
end;
$$;
notify pgrst, 'reload schema';
