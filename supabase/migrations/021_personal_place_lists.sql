-- Lists contain only user-authored names and saved Place IDs.
create table if not exists public.personal_place_lists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 30 and name = btrim(name) and name <> '未分類'),
  created_at timestamptz not null default now(),
  unique (user_id, id)
);
create unique index if not exists personal_place_lists_user_name_idx
  on public.personal_place_lists (user_id, lower(name));

alter table public.personal_place_lists enable row level security;
revoke all on public.personal_place_lists from anon, authenticated;
grant select, insert, update, delete on public.personal_place_lists to authenticated;
drop policy if exists "Users manage their own place lists" on public.personal_place_lists;
create policy "Users manage their own place lists" on public.personal_place_lists
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create or replace function public._enforce_personal_place_list_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or new.user_id <> auth.uid() then
    raise exception 'Only the signed-in user can create a list';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text || ':place-lists', 0));
  if (select count(*) from public.personal_place_lists where user_id = new.user_id) >= 2 then
    raise exception 'Personal place list limit reached';
  end if;
  return new;
end;
$$;
revoke all on function public._enforce_personal_place_list_limit() from public;
drop trigger if exists enforce_personal_place_list_limit on public.personal_place_lists;
create trigger enforce_personal_place_list_limit before insert on public.personal_place_lists
  for each row execute function public._enforce_personal_place_list_limit();

create table if not exists public.personal_place_list_items (
  user_id uuid not null,
  place_id text not null,
  list_id uuid not null,
  primary key (user_id, place_id),
  foreign key (user_id, place_id) references public.user_saved_places(user_id, place_id) on delete cascade,
  foreign key (user_id, list_id) references public.personal_place_lists(user_id, id) on delete cascade
);
create index if not exists personal_place_list_items_list_idx
  on public.personal_place_list_items(user_id, list_id);
alter table public.personal_place_list_items enable row level security;
revoke all on public.personal_place_list_items from anon, authenticated;
grant select, insert, update, delete on public.personal_place_list_items to authenticated;
drop policy if exists "Users manage their own place list items" on public.personal_place_list_items;
create policy "Users manage their own place list items" on public.personal_place_list_items
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
