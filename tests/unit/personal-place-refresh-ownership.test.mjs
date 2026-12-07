import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import { EventEmitter } from 'node:events'

Object.assign(process.env, {
  SUPABASE_URL: 'https://unit-test.supabase.co',
  SUPABASE_ANON_KEY: 'test-anon',
  GOOGLE_PLACES_API_KEY: 'test-key',
})
delete process.env.SUPABASE_SERVICE_ROLE_KEY
const { default: handler } = await import('../../api/user-places.ts')

test('refresh verifies ownership before requesting provider details', async t => {
  const providerIds = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    assert.equal(target.hostname, 'unit-test.supabase.co')
    if (target.pathname === '/auth/v1/user') return Response.json({ id: 'user-one', role: 'authenticated' })
    assert.equal(target.pathname, '/rest/v1/user_saved_places')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer valid-token')
    return Response.json([{ place_id: 'ChIJ-owned-place' }])
  })
  t.mock.method(https, 'request', (url, _options, callback) => {
    const id = decodeURIComponent(new URL(url).pathname.split('/').at(-1))
    providerIds.push(id)
    const request = new EventEmitter()
    request.setTimeout = () => request
    request.write = () => {}
    request.destroy = error => request.emit('error', error)
    request.end = () => queueMicrotask(() => {
      const response = new EventEmitter()
      response.statusCode = 200
      response.headers = {}
      callback(response)
      response.emit('data', Buffer.from(JSON.stringify({ id, displayName: { text: '我的地點' },
        formattedAddress: '高雄市左營區', location: { latitude: 22.6, longitude: 120.3 } })))
      response.emit('end')
    })
    return request
  })
  const response = {
    statusCode: 0, body: null, setHeader() {}, end() {},
    status(code) { this.statusCode = code; return this }, json(value) { this.body = value },
  }
  await handler({ method: 'POST', headers: { authorization: 'Bearer valid-token' },
    body: { action: 'refresh', placeIds: ['ChIJ-owned-place', 'ChIJ-other-place'] } }, response)
  assert.equal(response.statusCode, 200)
  assert.deepEqual(providerIds, ['ChIJ-owned-place'])
  assert.deepEqual(response.body.places.map(place => place.placeId), ['ChIJ-owned-place'])
})
