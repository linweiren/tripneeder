import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { buildQuickAccessMessage } from '../../api/_lib/line-flex.ts'

const migration = readFileSync(new URL('../../supabase/migrations/022_line_chat_preferences.sql', import.meta.url), 'utf8')
const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'

test('SQL persists short-lived choices, rejects stale events, and restricts access', async () => {
  const db = new PGlite()
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      insert into auth.users values ('${a}'), ('${b}');`)
    await db.exec(migration)
    await db.exec(migration)
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await db.query("select has_table_privilege($1, 'public.line_chat_preferences', 'select') allowed", [role])).rows[0].allowed, false)
      assert.equal((await db.query("select has_function_privilege($1, 'public.get_line_chat_preference(uuid)', 'execute') allowed", [role])).rows[0].allowed, false)
    }
    assert.equal((await db.query("select has_function_privilege('service_role', 'public.get_line_chat_preference(uuid)', 'execute') allowed")).rows[0].allowed, true)
    await db.query("select public.save_line_chat_preference($1, 360, null, now())", [a])
    await db.query("select public.save_line_chat_preference($1, null, 'scooter', now())", [a])
    await db.query("select public.save_line_chat_preference($1, 120, null, now() - interval '1 minute')", [a])
    let result = (await db.query('select public.get_line_chat_preference($1) as state', [a])).rows[0].state
    assert.equal(result.duration, 360)
    assert.equal(result.transport, 'scooter')
    assert.equal((await db.query('select public.get_line_chat_preference($1) as state', [b])).rows[0].state, null)
    assert.equal((await db.query("select public.save_line_chat_preference($1, 45, null, now()) as accepted", [a])).rows[0].accepted, false)
    assert.equal((await db.query("select public.save_line_chat_preference($1, 120, null, now() - interval '16 minutes') as accepted", [a])).rows[0].accepted, false)
    await db.query("update public.line_chat_preferences set expires_at=now() - interval '1 second' where user_id=$1", [a])
    assert.equal((await db.query('select public.get_line_chat_preference($1) as state', [a])).rows[0].state, null)
    await db.query("select public.save_line_chat_preference($1, 180, null, now())", [a])
    result = (await db.query('select public.get_line_chat_preference($1) as state', [a])).rows[0].state
    assert.equal(result.duration, 180)
    assert.equal(result.transport, null)
    const columns = (await db.query("select column_name from information_schema.columns where table_name='line_chat_preferences'")).rows.map(row => row.column_name)
    assert.ok(!columns.some(name => /lat|lng|location|message/.test(name)))
  } finally { await db.close() }
})

test('chat shortcuts point to real existing routes on the configured origin', () => {
  const items = buildQuickAccessMessage('https://trip.example').quickReply.items
  const uris = items.flatMap(item => item.action.type === 'uri' ? [item.action.uri] : [])
  assert.deepEqual(uris, ['https://trip.example/community'])
  assert.deepEqual(items.filter(item => item.action.type === 'message').map(item => item.action.text),
    ['開始排行程', '查詢點數', '最近行程', '我的收藏', '我的地點'])
})
