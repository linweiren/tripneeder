import assert from 'node:assert/strict'
import test from 'node:test'
import { classificationInput, classificationPlace } from './fixtures/candidate-classification.mjs'
import { mockIntegrationNetwork } from './fixtures/candidate-classification-integration.mjs'
import { taiwanDistrictKey, rememberPersonalPlaceDistrict, prioritizePersonalDetails } from '../../api/_lib/personal-place-district.ts'

process.env.GOOGLE_PLACES_API_KEY = 'offline-fixture'
process.env.NODE_ENV = 'production'
const places = await import('../../api/_lib/google-places-replacement.ts')
const { ensureMealStopForTrip } = await import('../../api/generate-trip.ts')

test('district keys compare the city and district using both trip input and postal addresses', () => {
  assert.equal(taiwanDistrictKey('高雄 左營區'), taiwanDistrictKey('813台灣高雄市左營區博愛二路'))
  assert.equal(taiwanDistrictKey('台南新市區'), '臺南市新市區')
  assert.equal(taiwanDistrictKey('台灣 632 雲林縣虎尾鎮'), '雲林縣虎尾鎮')
  assert.equal(taiwanDistrictKey('新竹縣竹北市'), '新竹縣竹北市')
  assert.notEqual(taiwanDistrictKey('新竹市東區'), taiwanDistrictKey('嘉義市東區'))
  for (const input of ['左營區', '高雄市', '海底撈左營店', '高雄市民族一路19號']) {
    assert.equal(taiwanDistrictKey(input), undefined)
  }
})

test('saved details use known local IDs before unknown and nonlocal IDs, and hints expire', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-04') })
  const ids = ['other-id', 'unknown-id', 'local-id']
  rememberPersonalPlaceDistrict('other-id', '高雄市鼓山區')
  rememberPersonalPlaceDistrict('local-id', '高雄市左營區')
  assert.deepEqual(prioritizePersonalDetails(ids, '高雄市左營區'), ['local-id', 'unknown-id', 'other-id'])
  assert.deepEqual(prioritizePersonalDetails(ids, undefined), ids)
  t.mock.timers.tick(16 * 60_000)
  assert.deepEqual(prioritizePersonalDetails(ids, '高雄市左營區'), ids)
})

test('Zuoying trip exposes an older saved restaurant before closer alternatives while keeping first-stop and opening rules', async t => {
  const restaurant = (id, name, address, km, overrides = {}) =>
    classificationPlace(id, name, ['restaurant', 'food'], address, {
      location: { latitude: 22.68 + km / 111.2, longitude: 120.3 }, ...overrides,
    })
  const local = restaurant('saved-hotpot', '海底撈左營測試店', '813台灣高雄市左營區博愛路', 6)
  const nearby = restaurant('saved-nearby', '鄰區餐廳', '高雄市鼓山區明誠路', 2.5)
  const older = restaurant('older-local', '先前收藏餐廳', '高雄市左營區', 4)
  const closed = restaurant('closed-local', '未營業的左營店', '高雄市左營區', 1, { businessStatus: 'CLOSED_TEMPORARILY' })
  const far = restaurant('far-local', '遠處的左營店', '高雄市左營區', 12)
  const publicPlaces = Array.from({ length: 25 }, (_, i) =>
    restaurant('public-' + i, '鄰近餐廳' + i, '高雄市鼓山區', 0.5 + i / 8))
  const fixture = { rawPlaces: [local, nearby, older, closed, far, ...publicPlaces] }
  const calls = mockIntegrationNetwork(t, fixture)
  // Import has seen the local address. Later, this place is absent from nearby Text Search.
  fixture.rawPlaces = [local]
  await places.searchPersonalLibraryPlaces('海底撈')
  fixture.rawPlaces = [nearby, older, closed, far, ...publicPlaces]
  const ids = [nearby.id, ...Array.from({ length: 14 }, (_, i) => 'unknown-saved-' + i), older.id, closed.id, far.id, local.id]
  const input = classificationInput({ location: { name: '813台灣高雄市左營區', lat: 22.68, lng: 120.3 } })
  const pool = await places.getNearbyPlaceCandidates({ input }, undefined, { startPlaceQuery: '高雄左營區', personalPlaceIds: ids })
  assert.equal(calls.details[0], local.id)
  assert.equal(calls.details.length, 12)
  assert.equal(pool.allCandidates.find(p => p.placeId === older.id)?.isSameDistrictPersonalPlace, true)
  assert.ok(!pool.allCandidates.some(p => p.placeId === closed.id))
  assert.ok(pool.firstStopCandidates.length > 0 && pool.firstStopCandidates.every(p => p.distanceKm <= 2))
  assert.ok(!pool.otherCandidates.some(p => p.placeId === far.id))
  assert.ok(pool.otherCandidates.some(p => p.placeId === nearby.id), 'neighboring places remain available')
  const { personalStops } = places.getPromptCandidateSelection(pool)
  assert.ok(personalStops.some(p => p.placeId === local.id), 'eligible local saved place beyond 5 km reaches the personal shortlist')
  assert.match(places.formatNearbyRecommendations(pool), /海底撈左營測試店[^\n]*sameDistrictAsOrigin=true/)
  const firstStop = { id: 'start', name: '展覽', type: 'main_activity', duration: 70 }
  const repaired = ensureMealStopForTrip([firstStop], input, pool, new Set([older.id]))
  assert.ok(repaired.some(stop => stop.type === 'food'))
})
