import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { replaceStopForRouting } from '../../src/services/ai/replaceStopRoutes.ts'

Object.assign(process.env, { GOOGLE_PLACES_API_KEY: 'unit-test-only',
  SUPABASE_URL: 'https://unit-test.supabase.co', SUPABASE_ANON_KEY: 'unit-test-anon',
  SUPABASE_SERVICE_ROLE_KEY: 'unit-test-service' })
const { default: handler } = await import('../../api/recompute-routes.ts')

const original = [
  { id: 'a', placeId: 'place-a', name: '將軍好宅', address: '高雄市左營區明德新村5號', lat: 25, lng: 121, duration: 90 },
  { id: 'b', placeId: 'place-b', name: '舊地點', address: '高雄市左營區孔營路78號', lat: 22.68, lng: 120.3, duration: 60 },
  { id: 'c', placeId: 'place-c', name: '附近景點', address: '高雄市左營區', lat: 22.69, lng: 120.31, duration: 60 },
]
const candidate = { placeId: 'place-new', name: '繫前緣茶咖啡', address: '高雄市左營區孔營路78號',
  googleMapsUrl: 'https://maps.google.com', lat: 26, lng: 122 }
const segments = [
  { fromStopId: 'a', toStopId: 'b', duration: 679, mode: 'car', label: '(估算)舊路線' },
  { fromStopId: 'b', toStopId: 'c', duration: 90, mode: 'scooter', label: '(估算)舊路線' },
]
const details = {
  'place-a': { name: '將軍好宅', lat: 22.681, lng: 120.300, address: '高雄市左營區明德新村5號' },
  'place-new': { name: '繫前緣茶咖啡', lat: 22.685, lng: 120.304, address: '高雄市左營區孔營路78號' },
  'place-c': { name: '附近景點', lat: 22.690, lng: 120.310, address: '高雄市左營區' },
}

function mockNetwork(t, { missing = '', mismatch = '', routesFail = false } = {}) {
  const calls = { details: [], routes: [] }
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname
    if (path === '/auth/v1/user') return Response.json({ id: '11111111-1111-4111-8111-111111111111' })
    if (path.endsWith('/consume_api_rate_limit')) return Response.json(true)
    throw new Error(`Unexpected fetch: ${path}`)
  })
  t.mock.method(https, 'request', (url, _options, callback) => {
    const target = new URL(url)
    let body = ''
    const req = new EventEmitter()
    req.write = value => { body += value }
    req.setTimeout = () => req
    req.destroy = error => req.emit('error', error)
    req.end = () => queueMicrotask(() => {
      let payload, status = 200
      if (target.hostname === 'places.googleapis.com') {
        const id = decodeURIComponent(target.pathname.split('/').at(-1))
        calls.details.push(id)
        const place = details[id]
        if (!place || id === missing) { status = 404; payload = {} } else payload = {
          id, displayName: { text: id === mismatch ? '其他不相干的地點' : place.name },
          formattedAddress: id === mismatch ? '台北市信義區' : place.address,
          location: { latitude: place.lat, longitude: place.lng }, businessStatus: 'OPERATIONAL',
        }
      } else if (target.hostname === 'routes.googleapis.com') {
        calls.routes.push(JSON.parse(body))
        if (routesFail) { status = 503; payload = {} }
        else payload = { routes: [{ duration: calls.routes.length === 1 ? '360s' : '540s', distanceMeters: 1500 }] }
      } else throw new Error(`Unexpected https: ${target.hostname}`)
      const response = new EventEmitter()
      response.statusCode = status
      response.headers = {}
      callback(response)
      response.emit('data', Buffer.from(JSON.stringify(payload)))
      response.emit('end')
    })
    return req
  })
  return calls
}

async function call(updated, transportSegments = segments) {
  const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this },
    json(value) { this.body = value }, setHeader() {}, end() {} }
  await handler({ method: 'POST', headers: { authorization: 'Bearer test-token' }, body: {
    stops: updated, transportMode: 'car', transportSegments, refreshCoordinates: true,
  } }, res)
  return res
}

test('replacing a stop refreshes both stale coordinates and recalculates every leg', async t => {
  const calls = mockNetwork(t)
  const updated = replaceStopForRouting(original, 'b', candidate)
  const res = await call(updated)
  assert.equal(res.statusCode, 200, JSON.stringify(res.body))
  assert.deepEqual(calls.details.sort(), ['place-a', 'place-c', 'place-new'])
  assert.deepEqual(calls.routes.map(route => [
    route.origin.location.latLng.latitude, route.destination.location.latLng.latitude, route.travelMode,
  ]), [[22.681, 22.685, 'DRIVE'], [22.685, 22.690, 'TWO_WHEELER']])
  assert.deepEqual(res.body.transportSegments.map(segment => segment.duration), [6, 9])
  assert.equal(res.body.totalTime, 90 + 60 + 60 + 6 + 9)
  assert.equal(res.body.stops[0].lat, 22.681)
  assert.equal(res.body.stops[1].lat, 22.685)
})

for (const bad of ['missing', 'mismatch']) {
  test(`a ${bad} place cannot silently use stale coordinates`, async t => {
    const calls = mockNetwork(t, { [bad]: 'place-a' })
    const res = await call(replaceStopForRouting(original, 'b', candidate))
    assert.equal(res.statusCode, 422)
    assert.match(res.body.error, /將軍好宅/)
    assert.equal(calls.routes.length, 0)
  })
}

test('route outage produces a fresh estimate using the verified coordinates', async t => {
  const calls = mockNetwork(t, { routesFail: true })
  const res = await call(replaceStopForRouting(original, 'b', candidate))
  assert.equal(res.statusCode, 200)
  assert.equal(calls.routes.length, 2)
  assert.equal(res.body.routesFailed, true)
  assert.ok(res.body.transportSegments.every(segment => segment.label.includes('估算')))
  assert.ok(res.body.transportSegments.every(segment => segment.label.includes('直線距離')))
  assert.ok(res.body.transportSegments.every(segment => segment.duration < 30))
})

test('replace rejects an unknown stop rather than calculating the old route', () => {
  assert.throws(() => replaceStopForRouting(original, 'unknown', candidate), /找不到/)
})
