create table if not exists public.cos_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.cos_state enable row level security;
revoke all on table public.cos_state from public, anon;
grant select, insert, update on table public.cos_state to authenticated;
grant all on table public.cos_state to service_role;

drop policy if exists "cos_state_owner_select" on public.cos_state;
create policy "cos_state_owner_select" on public.cos_state
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "cos_state_owner_insert" on public.cos_state;
create policy "cos_state_owner_insert" on public.cos_state
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "cos_state_owner_update" on public.cos_state;
create policy "cos_state_owner_update" on public.cos_state
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);