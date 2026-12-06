import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import { EventEmitter } from 'node:events'

process.env.GOOGLE_PLACES_API_KEY = 'offline-test-only'
const { searchPersonalLibraryPlaces, refreshPersonalLibraryPlaces } = await import('../../api/_lib/google-places-replacement.ts')

function mockPlaces(t, responseForRequest) {
  const requests = []
  t.mock.method(https, 'request', (_url, _options, callback) => {
    const request = new EventEmitter()
    let body = ''
    request.setTimeout = () => request
    request.write = value => { body += value }
    request.destroy = error => request.emit('error', error)
    request.end = () => queueMicrotask(() => {
      const payload = JSON.parse(body)
      requests.push(payload)
      const { status = 200, places = [] } = responseForRequest(payload, requests.length)
      const response = new EventEmitter()
      response.statusCode = status
      response.headers = {}
      callback(response)
      response.emit('data', Buffer.from(JSON.stringify({ places })))
      response.emit('end')
    })
    return request
  })
  return requests
}

const place = (id, latitude) => ({
  id, displayName: { text: id }, formattedAddress: '高雄市左營區',
  location: { latitude, longitude: 120.3 }, types: [],
})

test('personal search asks Google for nearby results and returns valid results nearest first', async t => {
  const requests = mockPlaces(t, () => ({ places: [
    place('far', 22.63), place('near', 22.601), place('near', 22.601),
    { id: 'invalid', displayName: { text: '' }, location: { latitude: 22.6, longitude: 120.3 } },
    place('middle', 22.61),
  ] }))
  const results = await searchPersonalLibraryPlaces('餐廳', { lat: 22.6, lng: 120.3 })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].rankPreference, 'DISTANCE')
  assert.deepEqual(requests[0].locationBias.circle.center, { latitude: 22.6, longitude: 120.3 })
  assert.deepEqual(results.map(result => result.placeId), ['near', 'middle', 'far'])
  assert.ok(results[0].distanceMeters < results[1].distanceMeters)
})

test('unsupported distance ranking falls back to ordinary search and sorts returned results', async t => {
  const requests = mockPlaces(t, (_body, count) => count === 1
    ? { status: 400 }
    : { places: [place('far', 22.62), place('near', 22.601)] })
  const results = await searchPersonalLibraryPlaces('地點名稱', { lat: 22.6, lng: 120.3 })
  assert.equal(requests.length, 2)
  assert.equal(requests[0].rankPreference, 'DISTANCE')
  assert.equal(requests[1].rankPreference, undefined)
  assert.deepEqual(results.map(result => result.placeId), ['near', 'far'])
})

test('without location personal search keeps Google relevance order', async t => {
  const requests = mockPlaces(t, () => ({ places: [place('far', 22.62), place('near', 22.601)] }))
  const results = await searchPersonalLibraryPlaces('地點名稱')
  assert.equal(requests[0].rankPreference, undefined)
  assert.deepEqual(results.map(result => result.placeId), ['far', 'near'])
  assert.ok(results.every(result => result.distanceMeters === null))
})

test('saved place details load in bounded batches and an unavailable place does not hide the others', async t => {
  let inFlight = 0
  let peak = 0
  let calls = 0
  t.mock.method(https, 'request', (url, _options, callback) => {
    const request = new EventEmitter()
    request.setTimeout = () => request
    request.write = () => {}
    request.destroy = error => request.emit('error', error)
    request.end = () => {
      calls++
      inFlight++
      peak = Math.max(peak, inFlight)
      queueMicrotask(() => {
        const id = decodeURIComponent(new URL(url).pathname.split('/').at(-1))
        const response = new EventEmitter()
        response.statusCode = id === 'ChIJ-missing' ? 404 : 200
        response.headers = {}
        callback(response)
        response.emit('data', Buffer.from(JSON.stringify(place(id, 22.61))))
        response.emit('end')
        inFlight--
      })
    }
    return request
  })
  const ids = Array.from({ length: 19 }, (_, index) => `ChIJ-place-${index}`).concat('ChIJ-missing')
  const result = await refreshPersonalLibraryPlaces(ids)
  assert.equal(calls, 20)
  assert.ok(peak <= 10)
  assert.equal(result.length, 19)
  assert.equal(result[0].latitude, 22.61)
  assert.equal(result[0].longitude, 120.3)
})
