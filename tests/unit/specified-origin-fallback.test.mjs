import test from 'node:test'
import assert from 'node:assert/strict'
import { classificationInput, classificationPlace } from './fixtures/candidate-classification.mjs'
import { mockIntegrationNetwork } from './fixtures/candidate-classification-integration.mjs'

process.env.GOOGLE_PLACES_API_KEY = 'offline-test'
const { getNearbyPlaceCandidates, formatNearbyRecommendations } = await import('../../api/_lib/google-places-replacement.ts')

for (const kind of ['unknown_hours', 'not_open_at_start', 'closed']) {
  test(`a specified venue with ${kind} falls back to verified nearby places`, async t => {
    const venue = classificationPlace('requested-place', '指定餐廳', ['restaurant'], '高雄市左營區',
      { location: { latitude: 22.6, longitude: 120.3 } })
    if (kind === 'unknown_hours') delete venue.currentOpeningHours
    if (kind === 'not_open_at_start') venue.currentOpeningHours.periods[0].open.hour = 12
    if (kind === 'closed') venue.businessStatus = 'CLOSED_TEMPORARILY'
    const nearby = classificationPlace('nearby-place', '附近餐廳', ['restaurant'], '高雄市左營區')
    mockIntegrationNetwork(t, { rawPlaces: [venue, nearby] })
    const input = classificationInput({ location: { name: '高雄市左營區', lat: 22.6, lng: 120.3 } })
    const result = await getNearbyPlaceCandidates({ input }, undefined, { startPlaceQuery: '指定餐廳' })
    assert.equal(result.unavailableStartPlaceName, '指定餐廳')
    assert.equal(result.requiredStartPlaceId, undefined)
    assert.ok(result.firstStopCandidates.some(candidate => candidate.placeId === nearby.id))
    assert.ok(!result.allCandidates.some(candidate => candidate.placeId === venue.id))
    assert.doesNotMatch(formatNearbyRecommendations(result), /REQUIRED_START_PLACE/)
  })
}

test('a valid specified venue stays the required first stop', async t => {
  const venue = classificationPlace('requested-open', '指定餐廳', ['restaurant'], '高雄市左營區',
    { location: { latitude: 22.6, longitude: 120.3 } })
  const nearby = classificationPlace('nearby-open', '附近餐廳', ['restaurant'], '高雄市左營區')
  mockIntegrationNetwork(t, { rawPlaces: [venue, nearby] })
  const input = classificationInput({ location: { name: '高雄市左營區', lat: 22.6, lng: 120.3 } })
  const result = await getNearbyPlaceCandidates({ input }, undefined, { startPlaceQuery: '指定餐廳' })
  assert.equal(result.requiredStartPlaceId, venue.id)
  assert.ok(result.firstStopCandidates.some(candidate => candidate.placeId === venue.id))
  assert.match(formatNearbyRecommendations(result), /REQUIRED_START_PLACE/)
})
