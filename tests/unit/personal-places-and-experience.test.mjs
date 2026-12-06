import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

import {
  parsePersonalPlaceSearchResults,
} from '../../src/services/personalPlaces/personalPlaceData.js'
import { isAcceptedSharedPhotoInput } from '../../src/services/community/sharedTripMedia.js'
import { rankPlacesByDistance } from '../../api/_lib/personal-place-ranking.js'

const migration = readFileSync(fileURLToPath(new URL('../../supabase/migrations/020_personal_places_and_shared_trip_journal.sql', import.meta.url)), 'utf8')
const appStyles = readFileSync(fileURLToPath(new URL('../../src/App.css', import.meta.url)), 'utf8')
const personaPage = readFileSync(fileURLToPath(new URL('../../src/pages/PersonaPage.tsx', import.meta.url)), 'utf8')
const placesPage = readFileSync(fileURLToPath(new URL('../../src/pages/MyPlacesPage.tsx', import.meta.url)), 'utf8')
const app = readFileSync(fileURLToPath(new URL('../../src/App.tsx', import.meta.url)), 'utf8')
const router = readFileSync(fileURLToPath(new URL('../../src/router.tsx', import.meta.url)), 'utf8')
const detailPage = readFileSync(fileURLToPath(new URL('../../src/pages/DetailPage.tsx', import.meta.url)), 'utf8')

test('personal places remain a separate page linked from the navigation menu', () => {
  assert.doesNotMatch(personaPage, /<PersonalPlacesSection\s*\/>/)
  assert.match(placesPage, /<PersonalPlacesSection\b[^>]*\/>/)
  assert.match(app, /to:\s*'\/my-places',\s*label:\s*'我的地點'/)
  assert.match(router, /path:\s*'my-places',\s*element:\s*<MyPlacesPage\s*\/>/)
})

test('place results hide assistive labels visually and keep a flexible text column', () => {
  assert.match(appStyles, /\.sr-only\s*\{[^}]*position:\s*absolute[^}]*clip:\s*rect\(/s)
  assert.match(appStyles, /\.personal-place-result\s*\{[^}]*grid-template-columns:\s*26px\s+36px\s+minmax\(0,\s*1fr\)\s+auto/s)
  assert.match(appStyles, /\.personal-place-result\s*\{[^}]*grid-template-columns:\s*24px\s+32px\s+minmax\(0,\s*1fr\)\s+auto/s)
})

test('personal place search parser drops malformed and duplicate Google results', () => {
  const parsed = parsePersonalPlaceSearchResults({ places: [
    { placeId: 'ChIJ-valid-place', name: '  文化中心 ', address: '地址', types: ['museum', { bad: true }, 'art_gallery'], googleMapsUrl: 'javascript:alert(1)' },
    { placeId: 'ChIJ-valid-place', name: 'Duplicate', googleMapsUrl: 'https://www.google.com/maps/place/duplicate' },
    { placeId: 'tiny', name: 'Bad ID', googleMapsUrl: 'https://www.google.com/maps/place/bad' },
    null,
  ] })
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].name, '文化中心')
  assert.deepEqual(parsed[0].types, ['museum', 'art_gallery'])
  assert.match(parsed[0].googleMapsUrl, /^https:\/\/www\.google\.com\/maps\/search\//)
})

test('personal place candidates are ranked nearest-first and keep unknown distances last', () => {
  const ranked = rankPlacesByDistance([
    { id: 'far', location: { latitude: 23.1, longitude: 120.2 } },
    { id: 'near', location: { latitude: 23.01, longitude: 120.2 } },
    { id: 'unknown' },
  ], { latitude: 23, longitude: 120.2 }, (place) => place.location)
  assert.deepEqual(ranked.map((item) => item.place.id), ['near', 'far', 'unknown'])
  assert.ok(ranked[0].distanceMeters < ranked[1].distanceMeters)
  assert.equal(ranked[2].distanceMeters, null)
})

test('traveler shared trip itinerary is expanded by default', () => {
  assert.match(detailPage, /<details className="community-itinerary-collapse" open>/)
})

test('shared album accepts only bounded JPEG, PNG, and WebP image uploads', () => {
  assert.equal(isAcceptedSharedPhotoInput({ type: 'image/jpeg', size: 100 }), true)
  assert.equal(isAcceptedSharedPhotoInput({ type: 'image/png', size: 100 }), true)
  assert.equal(isAcceptedSharedPhotoInput({ type: 'image/webp', size: 100 }), true)
  assert.equal(isAcceptedSharedPhotoInput({ type: 'image/svg+xml', size: 100 }), false)
  assert.equal(isAcceptedSharedPhotoInput({ type: 'image/jpeg', size: 8 * 1024 * 1024 + 1 }), false)
  assert.equal(isAcceptedSharedPhotoInput({ type: 'image/png', size: 0 }), false)
})

test('migration 020 creates isolated personal rows and author-controlled shared journals/photos', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema storage;
      grant usage on schema storage to anon, authenticated;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create table public.profiles (id uuid primary key);
      create table public.shared_trips (
        id uuid primary key,
        owner_id uuid not null references auth.users(id),
        author_display_name text not null,
        plan jsonb not null,
        input jsonb,
        tags text[] not null default '{}',
        like_count integer not null default 0,
        created_at timestamptz not null default now()
      );
      create table storage.buckets (
        id text primary key,
        name text not null,
        public boolean not null default false,
        file_size_limit bigint,
        allowed_mime_types text[]
      );
      create table storage.objects (
        id uuid primary key default gen_random_uuid(),
        bucket_id text not null references storage.buckets(id),
        name text not null,
        unique(bucket_id, name)
      );
      grant select, insert, delete on storage.objects to anon, authenticated;
      alter table storage.objects enable row level security;
      insert into auth.users(id) values
        ('11111111-1111-4111-8111-111111111111'),
        ('22222222-2222-4222-8222-222222222222');
      insert into public.shared_trips(id, owner_id, author_display_name, plan)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'Author', '{}');
    `)
    await db.exec(migration)
    const savedPlaceColumns = await db.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'user_saved_places' order by ordinal_position`)
    assert.deepEqual(savedPlaceColumns.rows.map((row) => row.column_name), ['user_id', 'place_id', 'created_at'])

    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111', false);`)
    await db.query(`insert into public.user_saved_places(user_id, place_id) values ($1, $2)`, [
      '11111111-1111-4111-8111-111111111111', 'ChIJ-personal-place',
    ])
    await db.query(`insert into public.shared_trip_journals(shared_trip_id, body) values ($1, $2)`, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '我最喜歡午後的老街散步。'])
    await db.query(`insert into public.shared_trip_photos(id, shared_trip_id, object_path, caption) values ($1, $2, $3, $4)`, [
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp', '午後風景',
    ])
    await db.query(`insert into storage.objects(bucket_id, name) values ($1, $2)`, ['shared-trip-photos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp'])
    await db.query(`update public.shared_trip_photos set status = 'ready' where id = $1`, ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'])

    await db.exec(`reset role; set role anon; select set_config('request.jwt.claim.sub','', false);`)
    const publicJournal = await db.query(`select body from public.shared_trip_journals where shared_trip_id = $1`, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    const publicPhoto = await db.query(`select object_path from public.shared_trip_photos where shared_trip_id = $1`, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    const publicObject = await db.query(`select name from storage.objects where bucket_id = 'shared-trip-photos'`)
    assert.equal(publicJournal.rows[0].body, '我最喜歡午後的老街散步。')
    assert.equal(publicPhoto.rows.length, 1)
    assert.equal(publicObject.rows.length, 1)

    await db.exec(`reset role; set role authenticated; select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222', false);`)
    const otherUserPlaces = await db.query(`select place_id from public.user_saved_places`)
    const otherUserJournal = await db.query(`update public.shared_trip_journals set body = 'tamper' where shared_trip_id = $1 returning body`, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    assert.equal(otherUserPlaces.rows.length, 0)
    assert.equal(otherUserJournal.rows.length, 0)
  } finally {
    await db.close()
  }
})
