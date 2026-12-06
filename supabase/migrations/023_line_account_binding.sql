-- Install the LINE binding contract for databases that do not have it yet.
-- Existing implementations are deliberately not replaced.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.bind_line_user(uuid,text)') is not null
     or to_regprocedure('public.unbind_line_user(uuid)') is not null
     or to_regprocedure('public.get_line_user_profile(text)') is not null then
    raise exception 'Existing LINE binding function found; inspect it before applying this migration';
  end if;
end $$;

alter table public.profiles add column if not exists line_user_id text;

-- Never expose account linking to direct browser writes, including table-wide grants.
do $$
begin
  if has_column_privilege('anon', 'public.profiles', 'line_user_id', 'UPDATE')
     or has_column_privilege('authenticated', 'public.profiles', 'line_user_id', 'UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'line_user_id', 'INSERT')
     or has_column_privilege('authenticated', 'public.profiles', 'line_user_id', 'INSERT') then
    raise exception 'Unsafe LINE ID write permissions; resolve profile grants before applying';
  end if;
end $$;

-- Fails atomically on pre-existing duplicates instead of deleting or reassigning data.
create unique index profiles_line_user_id_unique_idx on public.profiles (line_user_id) where line_user_id is not null;

create function public.bind_line_user(p_user_id uuid, p_line_user_id text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_user_id is null or p_line_user_id is null or p_line_user_id !~ '^U[0-9a-f]{32}$' then
    raise exception 'Invalid LINE binding';
  end if;
  update public.profiles set line_user_id = p_line_user_id, updated_at = now() where id = p_user_id;
  if not found then raise exception 'Profile not found'; end if;
  return jsonb_build_object('success', true);
end $$;

create function public.unbind_line_user(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_user_id is null then raise exception 'Invalid user'; end if;
  update public.profiles set line_user_id = null, updated_at = now() where id = p_user_id;
  if not found then raise exception 'Profile not found'; end if;
  return jsonb_build_object('success', true);
end $$;

create function public.get_line_user_profile(p_line_user_id text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare result jsonb;
begin
  if p_line_user_id is null or p_line_user_id !~ '^U[0-9a-f]{32}$' then
    raise exception 'Invalid LINE ID';
  end if;
  select jsonb_build_object('id', id, 'points_balance', points_balance)
    into result from public.profiles where line_user_id = p_line_user_id;
  return result;
end $$;

revoke all on function public.bind_line_user(uuid, text) from public, anon, authenticated;
revoke all on function public.unbind_line_user(uuid) from public, anon, authenticated;
revoke all on function public.get_line_user_profile(text) from public, anon, authenticated;
grant execute on function public.bind_line_user(uuid, text) to service_role;
grant execute on function public.unbind_line_user(uuid) to service_role;
grant execute on function public.get_line_user_profile(text) to service_role;
commit;
