import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const sql = readFileSync(new URL('../../supabase/migrations/023_line_account_binding.sql', import.meta.url), 'utf8')
const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
const line = `U${'a'.repeat(32)}`

async function setup() {
  const db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.profiles (id uuid primary key, points_balance integer not null, updated_at timestamptz default now());
    insert into public.profiles (id, points_balance) values ('${first}', 40), ('${second}', 80);`)
  return db
}

test('migration binds, checks uniqueness, unbinds, and preserves profile balances', async () => {
  const db = await setup()
  try {
    await db.exec(sql)
    assert.equal((await db.query('select public.get_line_user_profile($1) as profile', [line])).rows[0].profile, null)
    await db.query('select public.bind_line_user($1,$2)', [first, line])
    assert.deepEqual((await db.query('select public.get_line_user_profile($1) as profile', [line])).rows[0].profile, { id: first, points_balance: 40 })
    await assert.rejects(db.query('select public.bind_line_user($1,$2)', [second, line]))
    await assert.rejects(db.query('select public.bind_line_user($1,$2)', [second, 'bad-id']))
    await db.query('select public.unbind_line_user($1)', [first])
    await db.query('select public.bind_line_user($1,$2)', [second, line])
    assert.deepEqual((await db.query('select id,points_balance from public.profiles order by id')).rows,
      [{ id: first, points_balance: 40 }, { id: second, points_balance: 80 }])
    for (const signature of ['bind_line_user(uuid,text)', 'unbind_line_user(uuid)', 'get_line_user_profile(text)']) {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const { rows } = await db.query('select has_function_privilege($1,$2,\'execute\') as allowed', [role, `public.${signature}`])
        assert.equal(rows[0].allowed, role === 'service_role')
      }
    }
  } finally { await db.close() }
})

test('unsafe profile write grants abort and roll back without changing data', async () => {
  const db = await setup()
  try {
    await db.exec('grant update on public.profiles to authenticated')
    await assert.rejects(db.exec(sql), /Unsafe LINE ID write permissions/)
    await db.exec('rollback')
    assert.equal((await db.query("select count(*)::int as n from information_schema.columns where table_name='profiles' and column_name='line_user_id'")).rows[0].n, 0)
    assert.equal((await db.query('select sum(points_balance)::int as n from public.profiles')).rows[0].n, 120)
  } finally { await db.close() }
})

test('duplicate existing bindings abort without removing data', async () => {
  const db = await setup()
  try {
    await db.exec(`alter table public.profiles add column line_user_id text; update public.profiles set line_user_id='${line}'`)
    await assert.rejects(db.exec(sql), /unique/)
    await db.exec('rollback')
    assert.equal((await db.query('select count(*)::int as n from public.profiles where line_user_id=$1', [line])).rows[0].n, 2)
  } finally { await db.close() }
})

test('existing functions are never overwritten', async () => {
  const db = await setup()
  try {
    await db.exec("create function public.get_line_user_profile(text) returns text language sql as $$ select 'original'::text $$")
    await assert.rejects(db.exec(sql), /Existing LINE binding function/)
    await db.exec('rollback')
    assert.equal((await db.query("select public.get_line_user_profile('x') as value")).rows[0].value, 'original')
  } finally { await db.close() }
})
