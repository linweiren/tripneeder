import test from 'node:test'
import assert from 'node:assert/strict'
import { classificationInput, classificationPlace } from './fixtures/candidate-classification.mjs'
import { mockIntegrationNetwork } from './fixtures/candidate-classification-integration.mjs'

Object.assign(process.env, {
  GOOGLE_PLACES_API_KEY: 'offline-fixture',
  SUPABASE_URL: 'https://unit-test.supabase.co',
  SUPABASE_ANON_KEY: 'offline-anon',
  SUPABASE_SERVICE_ROLE_KEY: 'offline-service',
})
const { default: getCandidates } = await import('../../api/get-candidates.ts')

test('replacement API includes a nearby personal place for the authenticated owner', async t => {
  const owner = '11111111-1111-4111-8111-111111111111'
  const saved = classificationPlace('saved-local-place', '收藏的美術館', ['museum'], '高雄市左營區',
    { location: { latitude: 22.601, longitude: 120.3 } })
  const ordinary = classificationPlace('ordinary-place', '附近博物館', ['museum'], '高雄市左營區',
    { location: { latitude: 22.602, longitude: 120.3 } })
  const fixture = { rawPlaces: [saved, ordinary] }
  const calls = mockIntegrationNetwork(t, fixture)
  fixture.rawPlaces = [ordinary]
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    if (target.pathname === '/auth/v1/user') return Response.json({ id: owner })
    if (target.pathname.endsWith('/consume_api_rate_limit')) return Response.json(true)
    if (target.pathname === '/rest/v1/user_saved_places') {
      assert.equal(target.searchParams.get('user_id'), `eq.${owner}`)
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer signed-in-user')
      return Response.json([{ place_id: saved.id }])
    }
    throw new Error(`Unexpected request: ${target.pathname}`)
  })
  const res = { code: 200, body: null, status(code) { this.code = code; return this },
    json(body) { this.body = body }, setHeader() {} }
  const input = classificationInput({ location: { name: '高雄市左營區', lat: 22.6, lng: 120.3 } })
  await getCandidates({ method: 'POST', headers: { authorization: 'Bearer signed-in-user' }, body: { input } }, res)
  assert.equal(res.code, 200, JSON.stringify(res.body))
  assert.ok(calls.details.includes(saved.id))
  assert.ok(res.body.allCandidates.some(place => place.placeId === saved.id && place.isPersonalPlace))
  assert.ok(res.body.allCandidates.some(place => place.placeId === ordinary.id))
})
