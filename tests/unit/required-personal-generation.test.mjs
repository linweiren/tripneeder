import test from 'node:test'
import assert from 'node:assert/strict'
import { identityFixture, mockGeneration, runHandler } from './fixtures/plan-identity.mjs'
import { normalizeGenerationInput } from '../../src/services/ai/generationInput.ts'

process.env.GOOGLE_PLACES_API_KEY = 'unit-test-only'
process.env.OPENAI_API_KEY = 'unit-test-only'
process.env.SUPABASE_URL = 'https://unit-test.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'unit-test-only'
process.env.NODE_ENV = 'production'
process.env.ENABLE_LOCAL_FALLBACK_REFILL = 'false'
process.env.TRIP_CANDIDATE_DEBUG = 'false'

const { default: handler } = await import('../../api/generate-trip.ts')

test('complete generation retains required saved place in every delivered plan', async t => {
  const fixture = identityFixture()
  const required = fixture.plans[0].stops[0].placeId
  fixture.input.requiredPersonalPlaceIds = [required]
  const calls = mockGeneration(t, fixture, fixture.plans, undefined, { personalPlaceIds: [required] })
  t.mock.method(console, 'info', () => {})
  const result = await runHandler(handler, fixture)
  assert.ok(result.response, JSON.stringify(result.events))
  assert.ok(result.response.plans.length > 0)
  for (const plan of result.response.plans) assert.ok(plan.stops.some(stop => stop.placeId === required))
  if (result.response.plans.length < 3) assert.match(result.response.warnings.join(' '), /部分方案無法安排/)
  assert.equal(calls.points, 1)
})

test('a new generation rejects more than two selected places before provider calls or charging', async t => {
  const fixture = identityFixture()
  fixture.input.requiredPersonalPlaceIds = fixture.candidates.allCandidates.slice(0, 3).map(place => place.placeId)
  const calls = mockGeneration(t, fixture, fixture.plans)
  t.mock.method(console, 'info', () => {})
  const result = await runHandler(handler, fixture)
  assert.equal(result.statusCode, 422)
  assert.match(result.events[0].error, /最多選擇 2 個/)
  assert.equal(calls.places, 0)
  assert.equal(calls.ai.length, 0)
  assert.equal(calls.points, 0)
})

test('an already completed legacy generation with three places remains recoverable', async t => {
  const fixture = identityFixture()
  fixture.input.requiredPersonalPlaceIds = fixture.candidates.allCandidates.slice(0, 3).map(place => place.placeId)
  const calls = mockGeneration(t, fixture, fixture.plans)
  const response = { plans: fixture.plans, warnings: [] }
  calls.generations.set('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', {
    status: 'completed', input: normalizeGenerationInput(fixture.input), response,
  })
  const result = await runHandler(handler, fixture)
  assert.equal(result.statusCode, 200)
  assert.equal(result.events[0].plans.length, 3)
  assert.equal(calls.ai.length, 0)
  assert.equal(calls.points, 0)
})

test('an empty generation reports that no itinerary could be arranged without charging', async t => {
  const fixture = identityFixture()
  const calls = mockGeneration(t, fixture, [], () => [])
  for (const key of ['info', 'warn', 'error', 'debug']) t.mock.method(console, key, () => {})
  const result = await runHandler(handler, fixture)
  assert.equal(result.response, undefined)
  assert.equal(calls.points, 0)
  const error = result.events.find(event => event.event === 'error')
  assert.ok(error, JSON.stringify(result.events))
  assert.equal(error.code, 'no_feasible_plan')
  assert.match(error.message, /目前無法安排符合條件的行程/)
})

test('generation rejects required places outside the account without charging', async t => {
  const fixture = identityFixture()
  fixture.input.requiredPersonalPlaceIds = [fixture.plans[0].stops[0].placeId]
  const calls = mockGeneration(t, fixture, fixture.plans)
  t.mock.method(console, 'info', () => {})
  const result = await runHandler(handler, fixture)
  assert.equal(result.statusCode, 422)
  assert.match(result.events[0].error, /必去地點/)
  assert.equal(calls.points, 0)
  assert.equal(calls.ai.length, 0)
})

test('an unavailable selected place is omitted with its reason while other selected places remain', async t => {
  const fixture = identityFixture()
  const [required, closed] = fixture.plans[0].stops.map(stop => stop.placeId)
  fixture.input.requiredPersonalPlaceIds = [required, closed]
  const calls = mockGeneration(t, fixture, fixture.plans, undefined, {
    personalPlaceIds: [required, closed],
    placeOverrides: { [closed]: { businessStatus: 'CLOSED_TEMPORARILY' } },
  })
  t.mock.method(console, 'info', () => {})
  const result = await runHandler(handler, fixture)
  assert.ok(result.response, JSON.stringify(result.events))
  assert.ok(result.response.plans.every(plan => plan.stops.some(stop => stop.placeId === required)))
  assert.ok(result.response.plans.every(plan => !plan.stops.some(stop => stop.placeId === closed)))
  assert.match(result.response.warnings.join(' '), /未加入本次行程.*未營業/)
  assert.equal(calls.points, 1)
  assert.deepEqual(calls.generations.values().next().value.input.requiredPersonalPlaceIds, [required, closed])
})

test('without a manual origin, nearby search is centered on the closest selected place', async t => {
  const fixture = identityFixture()
  const selected = fixture.plans[0].stops.slice(0, 2)
  fixture.input.requiredPersonalPlaceIds = selected.map(stop => stop.placeId)
  fixture.input.useRequiredPlacesAsOrigin = true
  fixture.input.location = { name: '', lat: selected[1].lat, lng: selected[1].lng }
  const calls = mockGeneration(t, fixture, fixture.plans, undefined, { personalPlaceIds: fixture.input.requiredPersonalPlaceIds })
  t.mock.method(console, 'info', () => {})
  const result = await runHandler(handler, fixture)
  assert.ok(result.response, JSON.stringify(result.events))
  assert.ok(result.response.plans.every(plan => selected.every(place => plan.stops.some(stop => stop.placeId === place.placeId))))
  assert.ok(calls.searchOrigins.length)
  assert.deepEqual(calls.searchOrigins[0], { latitude: selected[1].lat, longitude: selected[1].lng })
})

test('one selected place anchors nearby search without needing GPS', async t => {
  const fixture = identityFixture()
  const selected = fixture.plans[0].stops[0]
  fixture.input.requiredPersonalPlaceIds = [selected.placeId]
  fixture.input.useRequiredPlacesAsOrigin = true
  fixture.input.location = { name: '必去地點' }
  const calls = mockGeneration(t, fixture, fixture.plans, undefined, { personalPlaceIds: [selected.placeId] })
  t.mock.method(console, 'info', () => {})
  await runHandler(handler, fixture)
  assert.deepEqual(calls.searchOrigins[0], { latitude: selected.lat, longitude: selected.lng })
})

test('a manually specified origin remains the search center', async t => {
  const fixture = identityFixture()
  const selected = fixture.plans[0].stops[1]
  const original = { ...fixture.input.location }
  fixture.input.requiredPersonalPlaceIds = [selected.placeId]
  const calls = mockGeneration(t, fixture, fixture.plans, undefined, { personalPlaceIds: [selected.placeId] })
  t.mock.method(console, 'info', () => {})
  await runHandler(handler, fixture)
  assert.deepEqual(calls.searchOrigins[0], { latitude: original.lat, longitude: original.lng })
})
