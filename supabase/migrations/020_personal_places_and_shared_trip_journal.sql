-- Personal place saves use Google Place IDs and short-lived display metadata.
-- Shared trip journals/photos are additive and cascade only with an explicit share removal.

create table if not exists public.user_saved_places (
  user_id uuid not null references auth.users(id) on delete cascade,
  place_id text not null check (char_length(place_id) between 1 and 300),
  created_at timestamptz not null default now(),
  primary key (user_id, place_id)
);

create index if not exists user_saved_places_user_created_idx
  on public.user_saved_places (user_id, created_at desc);

alter table public.user_saved_places enable row level security;
revoke all on public.user_saved_places from anon, authenticated;
grant select, insert, update, delete on public.user_saved_places to authenticated;

drop policy if exists "Users manage their own saved places" on public.user_saved_places;
create policy "Users manage their own saved places"
  on public.user_saved_places for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create or replace function public._enforce_user_saved_place_limit()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  saved_count integer;
begin
  if auth.uid() is null or new.user_id <> auth.uid() then
    raise exception 'Only the signed-in user can add personal places';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text || ':personal-places', 0));
  if exists (select 1 from public.user_saved_places where user_id = new.user_id and place_id = new.place_id) then
    return new;
  end if;
  select count(*) into saved_count from public.user_saved_places where user_id = new.user_id;
  if saved_count >= 500 then raise exception 'Personal place limit reached'; end if;
  return new;
end;
$$;

revoke all on function public._enforce_user_saved_place_limit() from public;
drop trigger if exists enforce_user_saved_place_limit on public.user_saved_places;
create trigger enforce_user_saved_place_limit
  before insert on public.user_saved_places
  for each row execute function public._enforce_user_saved_place_limit();

create or replace function public._shared_trip_exists(p_shared_trip_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.shared_trips where id = p_shared_trip_id);
$$;

create or replace function public._is_shared_trip_owner(p_shared_trip_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1 from public.shared_trips
    where id = p_shared_trip_id and owner_id = auth.uid()
  );
$$;

create or replace function public._can_read_shared_trip_photo(p_path text)
returns boolean
language plpgsql stable security definer set search_path = public
as $$
begin
  return exists (
    select 1
    from public.shared_trip_photos photo
    join public.shared_trips trip on trip.id = photo.shared_trip_id
    where photo.object_path = p_path
      and (photo.status = 'ready' or trip.owner_id = auth.uid())
  );
end;
$$;

create or replace function public._can_upload_shared_trip_photo(p_path text)
returns boolean
language plpgsql stable security definer set search_path = public
as $$
begin
  return exists (
    select 1 from public.shared_trip_photos photo
    where photo.object_path = p_path
      and photo.status = 'pending'
      and public._is_shared_trip_owner(photo.shared_trip_id)
  );
end;
$$;

create or replace function public._can_delete_shared_trip_photo(p_path text)
returns boolean
language plpgsql stable security definer set search_path = public
as $$
begin
  return exists (
    select 1 from public.shared_trip_photos photo
    where photo.object_path = p_path
      and public._is_shared_trip_owner(photo.shared_trip_id)
  );
end;
$$;

revoke all on function public._shared_trip_exists(uuid) from public;
revoke all on function public._is_shared_trip_owner(uuid) from public;
revoke all on function public._can_read_shared_trip_photo(text) from public;
revoke all on function public._can_upload_shared_trip_photo(text) from public;
revoke all on function public._can_delete_shared_trip_photo(text) from public;
grant execute on function public._shared_trip_exists(uuid) to anon, authenticated;
grant execute on function public._is_shared_trip_owner(uuid) to anon, authenticated;
grant execute on function public._can_read_shared_trip_photo(text) to anon, authenticated;
grant execute on function public._can_upload_shared_trip_photo(text) to authenticated;
grant execute on function public._can_delete_shared_trip_photo(text) to authenticated;

create table if not exists public.shared_trip_journals (
  shared_trip_id uuid primary key references public.shared_trips(id) on delete cascade,
  body text not null check (char_length(body) <= 5000),
  updated_at timestamptz not null default now()
);

alter table public.shared_trip_journals enable row level security;
revoke all on public.shared_trip_journals from anon, authenticated;
grant select on public.shared_trip_journals to anon, authenticated;
grant insert, update, delete on public.shared_trip_journals to authenticated;

drop policy if exists "Readers can view journals for shared trips" on public.shared_trip_journals;
create policy "Readers can view journals for shared trips"
  on public.shared_trip_journals for select to anon, authenticated
  using (public._shared_trip_exists(shared_trip_id));

drop policy if exists "Authors manage their shared trip journal" on public.shared_trip_journals;
create policy "Authors manage their shared trip journal"
  on public.shared_trip_journals for all to authenticated
  using (public._is_shared_trip_owner(shared_trip_id))
  with check (public._is_shared_trip_owner(shared_trip_id));

create or replace function public._enforce_shared_trip_photo_metadata()
returns trigger
language plpgsql security definer set search_path = public, storage
as $$
declare
  photo_count integer;
begin
  if not public._is_shared_trip_owner(new.shared_trip_id) then
    raise exception 'Only the author can manage this album';
  end if;

  if new.object_path <> new.shared_trip_id::text || '/' || new.id::text || '.webp' then
    raise exception 'Invalid photo path';
  end if;
  if char_length(new.caption) > 300 then raise exception 'Photo caption is too long'; end if;

  if tg_op = 'INSERT' then
    if new.status <> 'pending' then raise exception 'New photos must be pending upload'; end if;
    perform pg_advisory_xact_lock(hashtextextended(new.shared_trip_id::text || ':shared-trip-photos', 0));
    select count(*) into photo_count
    from public.shared_trip_photos where shared_trip_id = new.shared_trip_id;
    if photo_count >= 12 then raise exception 'Album photo limit reached'; end if;
    return new;
  end if;

  if new.id <> old.id or new.shared_trip_id <> old.shared_trip_id or
    new.object_path <> old.object_path or new.created_at <> old.created_at then
    raise exception 'Photo identity cannot be changed';
  end if;
  if new.status <> old.status and not (old.status = 'pending' and new.status = 'ready') then
    raise exception 'Invalid photo state transition';
  end if;
  if old.status = 'pending' and new.status = 'ready' and not exists (
    select 1 from storage.objects
    where bucket_id = 'shared-trip-photos' and name = old.object_path
  ) then
    raise exception 'Photo object has not been uploaded';
  end if;
  return new;
end;
$$;

revoke all on function public._enforce_shared_trip_photo_metadata() from public;

create table if not exists public.shared_trip_photos (
  id uuid primary key,
  shared_trip_id uuid not null references public.shared_trips(id) on delete cascade,
  object_path text not null unique,
  caption text not null default '' check (char_length(caption) <= 300),
  sort_order integer not null default 0 check (sort_order between 0 and 11),
  status text not null default 'pending' check (status in ('pending', 'ready')),
  created_at timestamptz not null default now()
);

create index if not exists shared_trip_photos_trip_sort_idx
  on public.shared_trip_photos (shared_trip_id, sort_order, created_at);

alter table public.shared_trip_photos enable row level security;
revoke all on public.shared_trip_photos from anon, authenticated;
grant select on public.shared_trip_photos to anon, authenticated;
grant insert, update, delete on public.shared_trip_photos to authenticated;

drop trigger if exists enforce_shared_trip_photo_metadata on public.shared_trip_photos;
create trigger enforce_shared_trip_photo_metadata
  before insert or update on public.shared_trip_photos
  for each row execute function public._enforce_shared_trip_photo_metadata();

drop policy if exists "Readers can view photos for shared trips" on public.shared_trip_photos;
create policy "Readers can view photos for shared trips"
  on public.shared_trip_photos for select to anon, authenticated
  using (status = 'ready' and public._shared_trip_exists(shared_trip_id)
    or public._is_shared_trip_owner(shared_trip_id));

drop policy if exists "Authors add photos to their shared trip" on public.shared_trip_photos;
create policy "Authors add photos to their shared trip"
  on public.shared_trip_photos for insert to authenticated
  with check (status = 'pending' and public._is_shared_trip_owner(shared_trip_id));

drop policy if exists "Authors update their shared trip photos" on public.shared_trip_photos;
create policy "Authors update their shared trip photos"
  on public.shared_trip_photos for update to authenticated
  using (public._is_shared_trip_owner(shared_trip_id))
  with check (public._is_shared_trip_owner(shared_trip_id));

drop policy if exists "Authors delete their shared trip photos" on public.shared_trip_photos;
create policy "Authors delete their shared trip photos"
  on public.shared_trip_photos for delete to authenticated
  using (public._is_shared_trip_owner(shared_trip_id));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shared-trip-photos', 'shared-trip-photos', false, 8388608, array['image/webp']::text[])
on conflict (id) do update set public = false, file_size_limit = 8388608,
  allowed_mime_types = array['image/webp']::text[];

drop policy if exists "Readers view photos attached to shared trips" on storage.objects;
create policy "Readers view photos attached to shared trips"
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'shared-trip-photos' and public._can_read_shared_trip_photo(name));

drop policy if exists "Authors upload pending shared trip photos" on storage.objects;
create policy "Authors upload pending shared trip photos"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'shared-trip-photos' and public._can_upload_shared_trip_photo(name));

drop policy if exists "Authors delete their shared trip photos" on storage.objects;
create policy "Authors delete their shared trip photos"
  on storage.objects for delete to authenticated
  using (bucket_id = 'shared-trip-photos' and public._can_delete_shared_trip_photo(name));
