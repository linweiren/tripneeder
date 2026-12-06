import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { filterPersonalFolder, placeCounty } from '../../src/services/personalPlaces/personalPlaceFolders.js'
import { parsePersonalPlaceSearchResults } from '../../src/services/personalPlaces/personalPlaceData.js'

const migration = readFileSync(new URL('../../supabase/migrations/021_personal_place_lists.sql', import.meta.url), 'utf8')
const alice = '11111111-1111-4111-8111-111111111111'
const bob = '22222222-2222-4222-8222-222222222222'
const folderA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const folderB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const bobFolder = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

test('list migration preserves saved places, enforces two lists, isolates users, and unclassifies on deletion', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create table public.user_saved_places (
        user_id uuid not null references auth.users(id), place_id text not null,
        created_at timestamptz not null default now(), primary key(user_id, place_id)
      );
      insert into auth.users values ('${alice}'), ('${bob}');
      insert into public.user_saved_places(user_id, place_id) values ('${alice}', 'old-place'), ('${bob}', 'bob-place');
    `)
    await db.exec(migration)
    await db.exec(migration)
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${alice}', false)`)
    assert.equal((await db.query('select count(*)::int as count from public.personal_place_list_items')).rows[0].count, 0)
    await assert.rejects(db.query('insert into public.personal_place_lists(user_id,name) values ($1,$2)', [alice, '未分類']), /check constraint/)
    await db.query('insert into public.personal_place_lists(id,user_id,name) values ($1,$2,$3),($4,$2,$5)',
      [folderA, alice, '美食', folderB, '景點'])
    await assert.rejects(db.query('insert into public.personal_place_lists(user_id,name) values ($1,$2)', [alice, '第三個']), /limit/)
    await assert.rejects(db.query('insert into public.personal_place_lists(user_id,name) values ($1,$2)', [bob, '冒用']), /signed-in|row-level/)
    await db.query('insert into public.personal_place_list_items(user_id,place_id,list_id) values ($1,$2,$3)', [alice, 'old-place', folderA])
    await db.query('update public.personal_place_list_items set list_id=$1 where place_id=$2', [folderB, 'old-place'])
    assert.equal((await db.query('select list_id from public.personal_place_list_items where place_id=$1', ['old-place'])).rows[0].list_id, folderB)
    await db.query('update public.personal_place_list_items set list_id=$1 where place_id=$2', [folderA, 'old-place'])
    await db.exec(`reset role; set role authenticated; select set_config('request.jwt.claim.sub','${bob}', false)`)
    assert.equal((await db.query('select count(*)::int as count from public.personal_place_lists')).rows[0].count, 0)
    await db.query('insert into public.personal_place_lists(id,user_id,name) values ($1,$2,$3)', [bobFolder, bob, '私人'])
    await assert.rejects(db.query('insert into public.personal_place_list_items(user_id,place_id,list_id) values ($1,$2,$3)',
      [bob, 'bob-place', folderA]), /foreign key/)
    await db.exec(`reset role; set role authenticated; select set_config('request.jwt.claim.sub','${alice}', false)`)
    await db.query('delete from public.personal_place_lists where id=$1', [folderA])
    assert.equal((await db.query('select count(*)::int as count from public.personal_place_list_items')).rows[0].count, 0)
    await db.exec('reset role')
    assert.equal((await db.query('select count(*)::int as count from public.user_saved_places where user_id=$1', [alice])).rows[0].count, 1)
  } finally { await db.close() }
})

test('folder filters use county, address keyword, and distance, keeping unknown locations out of radius', () => {
  const records = ['near', 'far', 'unknown'].map(placeId => ({ placeId, createdAt: '' }))
  const details = new Map([
    ['near', { placeId: 'near', address: '高雄市左營區', latitude: 22.601, longitude: 120.3 }],
    ['far', { placeId: 'far', address: '台南市東區', latitude: 22.7, longitude: 120.3 }],
    ['unknown', { placeId: 'unknown', address: '高雄市楠梓區' }],
  ])
  assert.equal(placeCounty('台南市東區'), '臺南市')
  const opts = { county: '', keyword: '', maxDistanceKm: null, origin: null }
  assert.deepEqual(filterPersonalFolder(records, details, { ...opts, county: '高雄市', keyword: '左營' }).map(x => x.place.placeId), ['near'])
  assert.deepEqual(filterPersonalFolder(records, details, { ...opts, origin: { latitude: 22.6, longitude: 120.3 }, maxDistanceKm: 5 }).map(x => x.place.placeId), ['near'])
  assert.deepEqual(filterPersonalFolder(records.reverse(), details, { ...opts, origin: { latitude: 22.6, longitude: 120.3 } }).map(x => x.place.placeId), ['near', 'far', 'unknown'])
})

test('refresh parsing supports up to 100 results and checks coordinates', () => {
  const items = Array.from({ length: 30 }, (_, index) => ({
    placeId: `ChIJ-place-${index}`, name: `地點${index}`, latitude: index === 0 ? 999 : 22.6, longitude: 120.3,
  }))
  const results = parsePersonalPlaceSearchResults({ places: items }, 100)
  assert.equal(results.length, 30)
  assert.equal(results[0].latitude, undefined)
  assert.equal(results[1].latitude, 22.6)
})
