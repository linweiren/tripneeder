-- Google Places permits persistent storage of Place IDs. Store no names,
-- addresses, coordinates, ratings, review counts, or opening-hours content.
create table if not exists public.region_place_id_cache (
  region_key text not null
    check (length(region_key) between 7 and 20
      and region_key ~ '^-?[0-9]{1,2}\.[0-9]{2},-?[0-9]{1,3}\.[0-9]{2}$'),
  place_id text not null
    check (length(place_id) between 1 and 180 and place_id !~ '[[:cntrl:]]'),
  last_seen_at timestamptz not null default now(),
  primary key (region_key, place_id)
);

create index if not exists region_place_id_cache_recent_idx
  on public.region_place_id_cache (region_key, last_seen_at desc);

alter table public.region_place_id_cache enable row level security;
revoke all on public.region_place_id_cache from public, anon, authenticated;
grant select, insert, update on public.region_place_id_cache to service_role;
