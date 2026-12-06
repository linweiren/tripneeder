import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const migration=readFileSync(new URL('../../supabase/migrations/024_line_save_personal_place.sql',import.meta.url),'utf8')
const original=readFileSync(new URL('../../supabase/migrations/020_personal_places_and_shared_trip_journal.sql',import.meta.url),'utf8').split('create or replace function public._shared_trip_exists')[0]
const a='11111111-1111-4111-8111-111111111111', b='22222222-2222-4222-8222-222222222222'
const line='U'+'a'.repeat(32), other='U'+'b'.repeat(32)
async function setup(){
  const db=new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''), nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
    create table public.profiles(id uuid primary key, line_user_id text, points_balance integer not null);
    insert into auth.users values ('${a}'), ('${b}');
    insert into public.profiles values ('${a}','${line}',40), ('${b}','${other}',80);`)
  await db.exec(original); await db.exec(migration)
  return db
}
test('LINE import preserves original limits and rejects stale or wrong binding',async()=>{
  const db=await setup()
  try {
    await db.query('select public.line_save_personal_place($1,$2,$3)',[a,line,'ChIJtest123'])
    await db.query('select public.line_save_personal_place($1,$2,$3)',[a,line,'ChIJtest123'])
    await assert.rejects(db.query('select public.line_save_personal_place($1,$2,$3)',[b,line,'ChIJtest456']))
    assert.equal((await db.query('select count(*)::int as n from user_saved_places where user_id=$1',[a])).rows[0].n,1)
    assert.equal((await db.query('select points_balance from profiles where id=$1',[a])).rows[0].points_balance,40)
    for(const role of ['anon','authenticated','service_role']) {
      const result=await db.query("select has_function_privilege($1,'public.line_save_personal_place(uuid,text,text)','execute') as allowed",[role])
      assert.equal(result.rows[0].allowed,role==='service_role')
    }
    assert.equal((await db.query("select nullif(current_setting('request.jwt.claim.sub',true),'') as sub")).rows[0].sub,null)
  } finally { await db.close() }
})
test('original trigger still rejects browser writes for another user',async()=>{
  const db=await setup()
  try {
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[a])
    await assert.rejects(db.query('insert into user_saved_places(user_id,place_id) values($1,$2)',[b,'ChIJtest123']))
  } finally { await db.close() }
})
test('LINE import honors the existing 500-place limit',async()=>{
  const db=await setup()
  try {
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[a])
    await db.query("insert into user_saved_places(user_id,place_id) select $1,'ChIJ'||i::text from generate_series(1,500) i",[a])
    await assert.rejects(db.query('select public.line_save_personal_place($1,$2,$3)',[a,line,'ChIJnew501']), /limit/)
    assert.equal((await db.query('select count(*)::int as n from user_saved_places where user_id=$1',[a])).rows[0].n,500)
  } finally { await db.close() }
})
