import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { estimateSegmentDuration, repairTransportSegments } from '../../api/_lib/google-routes.ts'

const stops = [
  { id: 'a', name: '站一', lat: 22.67, lng: 120.3, duration: 60 },
  { id: 'b', name: '站二', lat: 22.68, lng: 120.31, duration: 60 },
  { id: 'c', name: '站三', lat: 22.69, lng: 120.32, duration: 60 },
]

test('remote-main route recomputation uses Google Routes for the current adjacent stops', async t => {
  const old = process.env.GOOGLE_PLACES_API_KEY
  process.env.GOOGLE_PLACES_API_KEY = 'offline-fixture'
  t.after(() => { if (old === undefined) delete process.env.GOOGLE_PLACES_API_KEY; else process.env.GOOGLE_PLACES_API_KEY = old })
  const calls = []
  t.mock.method(https, 'request', (_url, _options, callback) => {
    let body = ''
    const req = new EventEmitter()
    req.write = value => { body += value }
    req.setTimeout = () => req
    req.end = () => queueMicrotask(() => {
      calls.push(JSON.parse(body))
      const res = new EventEmitter()
      res.statusCode = 200
      res.headers = {}
      callback(res)
      res.emit('data', Buffer.from(JSON.stringify({ routes: [{ duration: calls.length === 1 ? '360s' : '540s', distanceMeters: 1500 }] })))
      res.emit('end')
    })
    return req
  })
  const result = await repairTransportSegments([], stops, 'car')
  assert.deepEqual(result.segments.map(segment => segment.duration), [6, 9])
  assert.deepEqual(calls.map(call => [call.origin.location.latLng.latitude, call.destination.location.latLng.latitude]), [[22.67, 22.68], [22.68, 22.69]])
  assert.equal(result.routesFailed, false)
})

test('remote-main fallback marks estimates and retains its original limits', async t => {
  const old = process.env.GOOGLE_PLACES_API_KEY
  delete process.env.GOOGLE_PLACES_API_KEY
  t.after(() => { if (old !== undefined) process.env.GOOGLE_PLACES_API_KEY = old })
  const result = await repairTransportSegments([], stops, 'car')
  assert.equal(result.routesFailed, true)
  assert.ok(result.segments.every(segment => segment.label.includes('估算')))
  assert.equal(estimateSegmentDuration(stops[0], { ...stops[1], lat: 25.017, lng: 121.214 }, 'car'), 45)
})
