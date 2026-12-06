-- Temporary chat choices only: no location or message text is stored.
begin;
create table if not exists public.line_chat_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  duration_minutes integer check (duration_minutes in (120, 180, 360, 600)),
  transport_mode text check (transport_mode in ('scooter', 'car', 'public_transit')),
  duration_at timestamptz,
  transport_at timestamptz,
  expires_at timestamptz not null
);
alter table public.line_chat_preferences enable row level security;
revoke all on public.line_chat_preferences from public, anon, authenticated;
grant select, insert, update, delete on public.line_chat_preferences to service_role;

create or replace function public.save_line_chat_preference(
  p_user_id uuid, p_duration integer, p_transport text, p_event_at timestamptz
) returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_user_id is null or p_event_at is null or p_event_at > now() + interval '1 minute'
     or p_event_at < now() - interval '15 minutes'
     or (p_duration is null and p_transport is null)
     or (p_duration is not null and p_duration not in (120,180,360,600))
     or (p_transport is not null and p_transport not in ('scooter','car','public_transit'))
  then return false; end if;

  insert into public.line_chat_preferences as existing
    (user_id, duration_minutes, transport_mode, duration_at, transport_at, expires_at)
  values (p_user_id, p_duration, p_transport,
    case when p_duration is not null then p_event_at end,
    case when p_transport is not null then p_event_at end, now() + interval '15 minutes')
  on conflict (user_id) do update set
    duration_minutes = case
      when existing.expires_at <= now() then excluded.duration_minutes
      when excluded.duration_at is not null and (existing.duration_at is null or excluded.duration_at >= existing.duration_at)
        then excluded.duration_minutes else existing.duration_minutes end,
    duration_at = case
      when existing.expires_at <= now() then excluded.duration_at
      when excluded.duration_at is not null and (existing.duration_at is null or excluded.duration_at >= existing.duration_at)
        then excluded.duration_at else existing.duration_at end,
    transport_mode = case
      when existing.expires_at <= now() then excluded.transport_mode
      when excluded.transport_at is not null and (existing.transport_at is null or excluded.transport_at >= existing.transport_at)
        then excluded.transport_mode else existing.transport_mode end,
    transport_at = case
      when existing.expires_at <= now() then excluded.transport_at
      when excluded.transport_at is not null and (existing.transport_at is null or excluded.transport_at >= existing.transport_at)
        then excluded.transport_at else existing.transport_at end,
    expires_at = case when existing.expires_at <= now()
      or (excluded.duration_at is not null and (existing.duration_at is null or excluded.duration_at >= existing.duration_at))
      or (excluded.transport_at is not null and (existing.transport_at is null or excluded.transport_at >= existing.transport_at))
      then excluded.expires_at else existing.expires_at end;
  return true;
end;
$$;

create or replace function public.get_line_chat_preference(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('duration', duration_minutes, 'transport', transport_mode,
    'duration_at', duration_at, 'transport_at', transport_at)
  from public.line_chat_preferences where user_id = p_user_id and expires_at > now()
$$;
revoke all on function public.save_line_chat_preference(uuid, integer, text, timestamptz) from public, anon, authenticated;
revoke all on function public.get_line_chat_preference(uuid) from public, anon, authenticated;
grant execute on function public.save_line_chat_preference(uuid, integer, text, timestamptz) to service_role;
grant execute on function public.get_line_chat_preference(uuid) to service_role;
commit;
