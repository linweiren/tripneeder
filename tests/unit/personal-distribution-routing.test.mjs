import test from 'node:test'
import assert from 'node:assert/strict'
import { FIXED_NOW, mockMatrix, fixture } from './fixtures/supplement-quality.mjs'
import { suitabilityFixture } from './fixtures/meal-suitability.mjs'
process.env.GOOGLE_PLACES_API_KEY = 'offline-fixture'
const { getPromptCandidateSelection, formatNearbyRecommendations } = await import('../../api/_lib/google-places.ts')
const { improvePersonalDistributionAndRoute } = await import('../../api/generate-trip.ts')

test('personal shortlist is separate without preferred assignments or bonus', () => {
  const make = (id, personal) => ({
    placeId: id, name: id, address: '高雄市左營區', distanceKm: 1, score: 50, role: 'food',
    openingHours: { isKnown: true, isNeverOpen: false, windows: [] }, availabilitySlots: ['early'],
    isPersonalPlace: personal, isSameDistrictPersonalPlace: personal,
  })
  const personal = [make('saved-1', true), make('saved-2', true), make('saved-3', true)]
  const general = make('general-1', false)
  const pool = { allCandidates: [...personal, general], otherCandidates: [...personal, general], firstStopCandidates: [general] }
  const selection = getPromptCandidateSelection(pool)
  assert.deepEqual(selection.personalStops.map(p => p.placeId), personal.map(p => p.placeId))
  assert.ok(!selection.foodStops.some(p => p.isPersonalPlace))
  const prompt = formatNearbyRecommendations(pool)
  assert.match(prompt, /PERSONAL_PLACE_CANDIDATES/)
  assert.doesNotMatch(prompt, /PERSONAL_PLACE_PREFERRED_BY_PLAN/)
})

test('a suitable optional saved place does not replace a general stop solely for being saved', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW })
  const f = fixture('position')
  const saved = f.candidates.allCandidates.find(candidate => candidate.placeId === 'near')
  saved.isPersonalPlace = true
  saved.isSameDistrictPersonalPlace = true
  mockMatrix(t, f)
  const result = await improvePersonalDistributionAndRoute(f.plan, f.input, f.candidates, new Set())
  assert.ok(!result.stops.some(stop => stop.placeId === 'near'))
})

test('route comparison preserves the original plan when Google Routes is unavailable', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW })
  const fixture = suitabilityFixture('existing')
  const [first, second, third] = fixture.plan.stops
  first.lat = 22.6
  second.lat = 22.63
  third.lat = 22.601
  fixture.failRoutes = true
  const original = structuredClone(fixture.plan)
  mockMatrix(t, fixture)
  const result = await improvePersonalDistributionAndRoute(fixture.plan, fixture.input, fixture.candidates, new Set())
  assert.deepEqual(result, original)
})

test('closer next stop is reordered only after routes and the whole schedule pass', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW })
  const f = fixture('position')
  const [first, second, third] = f.plan.stops
  first.duration = 100
  second.duration = 100
  third.duration = 50
  second.lat = 22.62
  third.lat = 22.61
  Object.assign(f.routes, { 'A>B': 25, 'B>C': 15, 'A>C': 4, 'C>B': 4 })
  f.plan.transportSegments[0].duration = 25
  f.plan.transportSegments[1].duration = 15
  mockMatrix(t, f)
  const result = await improvePersonalDistributionAndRoute(f.plan, f.input, f.candidates, new Set())
  assert.deepEqual(result.stops.map(stop => stop.id), ['A', 'C', 'B'])
  assert.deepEqual(result.transportSegments.map(segment => segment.duration), [4, 4])
})

test('a saved place already used by another plan is replaced by a verified general candidate', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW })
  const f = fixture('position')
  const [first, repeated, third] = f.plan.stops
  first.duration = repeated.duration = 100
  third.duration = 50
  repeated.isPersonalPlace = true
  repeated.isSameDistrictPersonalPlace = true
  f.plan.transportSegments[0].duration = 15
  f.plan.transportSegments[1].duration = 15
  f.routes['near>C'] = 4
  mockMatrix(t, f)
  const result = await improvePersonalDistributionAndRoute(f.plan, f.input, f.candidates, new Set([repeated.placeId]))
  assert.ok(!result.stops.some(stop => stop.placeId === repeated.placeId))
  assert.ok(result.stops.some(stop => stop.placeId === 'near'))
})

test('an excess saved place is replaced when a valid general candidate exists', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW })
  const f = fixture('position')
  const [first, second, third] = f.plan.stops
  first.duration = second.duration = 100
  third.duration = 50
  f.plan.transportSegments[0].duration = f.plan.transportSegments[1].duration = 15
  for (const stop of f.plan.stops) {
    stop.isPersonalPlace = true
    stop.isSameDistrictPersonalPlace = true
  }
  f.routes['B>near'] = 4
  mockMatrix(t, f)
  const result = await improvePersonalDistributionAndRoute(f.plan, f.input, f.candidates, new Set())
  const saved = new Set(f.candidates.allCandidates.filter(candidate => candidate.isPersonalPlace).map(candidate => candidate.placeId))
  assert.equal(result.stops.filter(stop => saved.has(stop.placeId)).length, 2)
  assert.ok(result.stops.some(stop => stop.placeId === 'near'))
})

test('a repeated saved place remains when all replacements fail', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW })
  const f = fixture('position')
  f.plan.stops[1].isPersonalPlace = true
  f.plan.stops[1].isSameDistrictPersonalPlace = true
  f.failRoutes = true
  const original = structuredClone(f.plan)
  mockMatrix(t, f)
  const result = await improvePersonalDistributionAndRoute(f.plan, f.input, f.candidates, new Set([f.plan.stops[1].placeId]))
  assert.deepEqual(result, original)
})
