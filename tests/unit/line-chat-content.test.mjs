import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLineRecordsMessage, loadLineRecords } from '../../api/_lib/line-chat-content.ts'

test('records are queried only for the authenticated owner, kind and six most recent', async t => {
  const oldUrl = process.env.SUPABASE_URL, oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.SUPABASE_URL = 'https://unit-test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'unit-service'
  t.after(() => { if (oldUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = oldUrl; if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey })
  t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(url)
    assert.equal(u.pathname, '/rest/v1/trip_records')
    assert.equal(u.searchParams.get('user_id'), 'eq.owner-a')
    assert.equal(u.searchParams.get('kind'), 'eq.recent')
    assert.equal(u.searchParams.get('order'), 'created_at.desc')
    assert.equal(u.searchParams.get('limit'), '6')
    return Response.json([{ plan: { title: '旅程' }, created_at: '2026-12-06T00:00:00Z' }])
  })
  assert.equal((await loadLineRecords('owner-a', 'recent')).length, 1)
})

test('records carousel is capped at six and skips malformed records', () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ plan: { title: `旅程${i}`, stops: [{ name: `景點${i}` }] }, created_at: '2026-12-06T00:00:00Z' }))
  const message = buildLineRecordsMessage(rows, 'favorite', 'https://example.com')
  assert.equal(message.type, 'flex'); assert.equal(message.contents.type, 'carousel'); assert.equal(message.contents.contents.length, 6)
  assert.match(JSON.stringify(message), /景點0/)
  assert.equal(buildLineRecordsMessage([{ plan: null }], 'recent', 'https://example.com').type, 'text')
})

