import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { normalizeGenerationInput, sameGenerationInput } from '../../src/services/ai/generationInput.js'
import { readRequiredPersonalPlaces, writeRequiredPersonalPlaces, clearRequiredPersonalPlaces } from '../../src/services/personalPlaces/requiredPersonalPlaces.js'
import { classificationInput, classificationPlace } from './fixtures/candidate-classification.mjs'
import { mockIntegrationNetwork } from './fixtures/candidate-classification-integration.mjs'

process.env.GOOGLE_PLACES_API_KEY = 'offline-fixture'
const { getNearbyPlaceCandidates, formatNearbyRecommendations } = await import('../../api/_lib/google-places.ts')
const { getPersonalTravelFailures, getVerifiedPersonalTravelFailures, getDeliveryPlanIssues,
  applyCandidateGroundingToPlan } = await import('../../api/generate-trip.ts')

test('selected places are isolated by account and part of the durable generation identity', t => {
  const store = new Map()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous)
    else delete globalThis.sessionStorage
  })
  writeRequiredPersonalPlaces('alice', ['ChIJ-required'])
  assert.deepEqual(readRequiredPersonalPlaces('alice'), ['ChIJ-required'])
  assert.deepEqual(readRequiredPersonalPlaces('bob'), [])
  const input = { ...classificationInput(), requiredPersonalPlaceIds: readRequiredPersonalPlaces('alice') }
  assert.deepEqual(normalizeGenerationInput(input).requiredPersonalPlaceIds, ['ChIJ-required'])
  assert.equal(sameGenerationInput(input, { ...input, requiredPersonalPlaceIds: ['ChIJ-other'] }), false)
  assert.equal(normalizeGenerationInput({ ...input, requiredPersonalPlaceIds: ['bad id'] }), null)
  clearRequiredPersonalPlaces('alice')
  assert.deepEqual(readRequiredPersonalPlaces('alice'), [])
})

test('chosen saved places beyond the normal first twelve are loaded as required', async t => {
  const saved = classificationPlace('ChIJ-required-place', '指定收藏餐廳', ['restaurant'], '高雄市左營區')
  const common = classificationPlace('ChIJ-common-place', '一般餐廳', ['restaurant'], '高雄市左營區')
  const fixture = { rawPlaces: [saved, common] }
  const calls = mockIntegrationNetwork(t, fixture)
  fixture.rawPlaces = [common]
  const ids = [...Array.from({ length: 14 }, (_, i) => `ChIJ-other-${i}`), saved.id]
  const input = classificationInput({ location: { name: '高雄市左營區', lat: 22.6, lng: 120.3 } })
  const candidates = await getNearbyPlaceCandidates({ input }, undefined, {
    personalPlaceIds: ids, requiredPersonalPlaceIds: [saved.id],
  })
  assert.equal(calls.details[0], saved.id)
  assert.ok(candidates.allCandidates.some(place => place.placeId === saved.id && place.isRequiredPersonalPlace))
  assert.match(formatNearbyRecommendations(candidates), /REQUIRED_PERSONAL_PLACES/)
})

test('a plan cannot pass delivery without every manually required place', async () => {
  const input = { ...classificationInput(), requiredPersonalPlaceIds: ['ChIJ-required-place'] }
  const plan = { id: 'safe', type: 'safe', stops: [], transportSegments: [], rainBackup: [], rainTransportSegments: [] }
  const issues = await getDeliveryPlanIssues(plan, input, 'fixture', { candidates: {
    allCandidates: [], otherCandidates: [], firstStopCandidates: [],
  } })
  assert.match(issues[0], /必去地點/)
})

test('a required place omitted by AI is added before plan repair', () => {
  const required = { placeId: 'ChIJ-required-place', name: '指定地點', address: '高雄市左營區',
    role: 'main_activity', isRequiredPersonalPlace: true, isPersonalPlace: true }
  const plan = { id: 'safe', stops: [], rainBackup: [], transportSegments: [], rainTransportSegments: [] }
  const grounded = applyCandidateGroundingToPlan(plan, { allCandidates: [required], firstStopCandidates: [], otherCandidates: [required] })
  assert.deepEqual(grounded.stops.map(stop => stop.placeId), [required.placeId])
})

test('optional saved places require all adjacent segments at most ten minutes', () => {
  const plan = { stops: [{ id: 'a' }, { id: 'b', placeId: 'saved' }, { id: 'c' }],
    transportSegments: [
      { fromStopId: 'a', toStopId: 'b', duration: 10, label: '開車' },
      { fromStopId: 'b', toStopId: 'c', duration: 10, label: '開車' },
    ] }
  assert.deepEqual(getPersonalTravelFailures(plan, new Set(['saved'])), [])
  plan.transportSegments[1].duration = 11
  assert.deepEqual(getPersonalTravelFailures(plan, new Set(['saved'])), ['saved'])
  plan.transportSegments[1].duration = 8
  plan.transportSegments[1].label = '（估算）開車'
  assert.deepEqual(getPersonalTravelFailures(plan, new Set(['saved'])), ['saved'])
  plan.transportSegments.pop()
  assert.deepEqual(getPersonalTravelFailures(plan, new Set(['saved'])), ['saved'])
  assert.deepEqual(getPersonalTravelFailures(plan, new Set()), [])
})

test('Google route is rechecked even when saved segment labels claim ten minutes', async t => {
  t.mock.method(https, 'request', (_url, _options, callback) => {
    const req = new EventEmitter()
    req.write = () => {}
    req.setTimeout = () => req
    req.destroy = error => req.emit('error', error)
    req.end = () => queueMicrotask(() => {
      const response = new EventEmitter()
      response.statusCode = 200
      response.headers = {}
      callback(response)
      response.emit('data', Buffer.from(JSON.stringify({ routes: [{ duration: '660s', distanceMeters: 1000 }] })))
      response.emit('end')
    })
    return req
  })
  const plan = { transportMode: 'car', stops: [
    { id: 'a', lat: 22.6, lng: 120.3 }, { id: 'b', placeId: 'saved', lat: 22.61, lng: 120.3 },
  ], transportSegments: [{ fromStopId: 'a', toStopId: 'b', duration: 9, label: '開車' }] }
  const failures = await getVerifiedPersonalTravelFailures(plan, classificationInput(), new Set(['saved']))
  assert.deepEqual(failures, ['saved'])
})

test('a route just over ten minutes is not rounded down to ten', async t => {
  t.mock.method(https, 'request', (_url, _options, callback) => {
    const req = new EventEmitter()
    req.write = () => {}
    req.setTimeout = () => req
    req.destroy = error => req.emit('error', error)
    req.end = () => queueMicrotask(() => {
      const response = new EventEmitter()
      response.statusCode = 200
      response.headers = {}
      callback(response)
      response.emit('data', Buffer.from(JSON.stringify({ routes: [{ duration: '600.1s' }] })))
      response.emit('end')
    })
    return req
  })
  const plan = { transportMode: 'car', stops: [
    { id: 'a', placeId: 'saved', lat: 22.6, lng: 120.3 }, { id: 'b', lat: 22.61, lng: 120.3 },
  ], transportSegments: [{ fromStopId: 'a', toStopId: 'b', duration: 10, label: '開車' }] }
  assert.deepEqual(await getVerifiedPersonalTravelFailures(plan, classificationInput(), new Set(['saved'])), ['saved'])
})
