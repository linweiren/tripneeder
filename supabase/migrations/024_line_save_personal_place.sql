-- The existing saved-place trigger requires auth.uid(). Only the trusted server
-- may invoke this function, after verifying the LINE-to-website binding.
begin;
create function public.line_save_personal_place(p_user_id uuid, p_line_user_id text, p_place_id text)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare previous_claims text; previous_sub text;
begin
  if p_user_id is null or p_line_user_id is null or p_line_user_id !~ '^U[0-9a-f]{32}$'
     or p_place_id is null or length(p_place_id) < 5 or length(p_place_id) > 160
     or p_place_id !~ '^[A-Za-z0-9_-]+$' then raise exception 'Invalid place'; end if;
  perform 1 from public.profiles where id = p_user_id and line_user_id = p_line_user_id for update;
  if not found then raise exception 'LINE binding changed'; end if;
  previous_claims := current_setting('request.jwt.claims', true);
  previous_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
  insert into public.user_saved_places (user_id, place_id) values (p_user_id, p_place_id)
    on conflict (user_id, place_id) do nothing;
  perform set_config('request.jwt.claims', coalesce(previous_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(previous_sub, ''), true);
  return true;
end $$;
revoke all on function public.line_save_personal_place(uuid, text, text) from public, anon, authenticated;
grant execute on function public.line_save_personal_place(uuid, text, text) to service_role;
commit;
