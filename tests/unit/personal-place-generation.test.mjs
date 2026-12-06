import test from 'node:test'
import assert from 'node:assert/strict'

import { loadUserSavedPlaceIds } from '../../api/_lib/personal-place-ids.ts'
import { groupAttractionPlaces, repairRepeatedAttractionStops } from '../../api/_lib/attraction-groups.ts'
import { isSpecificStartPlaceMatch, isSpecificStartPlaceQuery, getPromptCandidateSelection, formatNearbyRecommendations } from '../../api/_lib/google-places.ts'
import { applyCandidateGroundingToPlan } from '../../api/generate-trip.ts'
import { filterDemandCandidates, isForbiddenStop } from '../../api/_lib/trip-demand-compliance.ts'

function candidate(placeId, name, lat, lng, overrides = {}) {
  return {
    placeId, name, address: '高雄市左營區蓮池潭周邊', lat, lng, distanceKm: 0.4,
    googleMapsUrl: `https://www.google.com/maps/search/?api=1&query_place_id=${placeId}`,
    role: 'main_activity', types: ['tourist_attraction'], score: 80,
    openingHours: { windows: [], source: 'current', isKnown: true, isNeverOpen: false },
    openingHoursSummary: '09:00-18:00', availabilitySlots: ['early', 'middle', 'late'],
    ...overrides,
  }
}

test('saved place IDs are fetched for the signed-in owner, bounded, validated, and deduplicated', async () => {
  const calls = []
  const client = {
    from(table) {
      calls.push(['from', table])
      return { select(columns) {
        calls.push(['select', columns])
        return { eq(column, value) {
          calls.push(['eq', column, value])
          return { order(columnName, options) {
            calls.push(['order', columnName, options])
            return { async limit(count) {
              calls.push(['limit', count])
              return { error: null, data: [
                { place_id: 'ChIJ-personal-001' }, { place_id: 'ChIJ-personal-001' },
                { place_id: 'bad place id' }, { place_id: 'ChIJ-personal-002' },
              ] }
            } }
          } }
        } }
      } }
    },
  }
  const ids = await loadUserSavedPlaceIds(client, 'owner-123')
  assert.deepEqual(ids, ['ChIJ-personal-001', 'ChIJ-personal-002'])
  assert.deepEqual(calls[0], ['from', 'user_saved_places'])
  assert.deepEqual(calls[2], ['eq', 'user_id', 'owner-123'])
  assert.deepEqual(calls[3], ['order', 'created_at', { ascending: false }])
  assert.deepEqual(calls[4], ['limit', 500])
})

test('personal places are eligible prompt candidates and identified as saved', () => {
  const saved = candidate('ChIJ-saved-venue', '使用者收藏手作館', 22.7, 120.3, { isPersonalPlace: true, isSameDistrictPersonalPlace: true })
  const pool = { firstStopCandidates: [], otherCandidates: [saved], allCandidates: [saved] }
  const selected = getPromptCandidateSelection(pool)
  assert.ok(selected.promptCandidates.some((item) => item.placeId === saved.placeId))
  assert.match(formatNearbyRecommendations(pool), /savedInUserPersonalPlaces=true/)
})

test('an explicitly selected start venue survives a conflicting soft coffee filter', () => {
  const requiredCafe = candidate('required-cafe', '指定咖啡店', 22.7, 120.3, {
    isRequiredStartPlace: true, role: 'food', foodSubtype: 'cafe', types: ['cafe'],
  })
  const pool = {
    firstStopCandidates: [requiredCafe], otherCandidates: [requiredCafe], allCandidates: [requiredCafe],
    requiredStartPlaceId: requiredCafe.placeId, requiredStartPlaceName: requiredCafe.name,
  }
  const input = {
    category: 'other', customCategory: '不要咖啡廳', startTime: '10:00', endTime: '15:00',
    tags: [], location: { name: '指定咖啡店', lat: 22.7, lng: 120.3 },
  }
  const filtered = filterDemandCandidates(pool, input)
  assert.equal(filtered.requiredStartPlaceId, requiredCafe.placeId)
  assert.ok(filtered.allCandidates.some((place) => place.placeId === requiredCafe.placeId))
  assert.equal(isForbiddenStop({ placeId: requiredCafe.placeId, name: requiredCafe.name, type: 'food' }, input, filtered), false)
})

test('specific shop or attraction start is detected, but districts and street addresses stay as origins', () => {
  assert.equal(isSpecificStartPlaceQuery('雲林縣斗六市'), false)
  assert.equal(isSpecificStartPlaceQuery('斗六市中山路 123 號'), false)
  assert.equal(isSpecificStartPlaceQuery('叁記斗六創始店'), true)

  const origin = { lat: 23.7, lng: 120.5 }
  assert.equal(isSpecificStartPlaceMatch('叁記斗六創始店', {
    id: 'ChIJ-food-shop', displayName: { text: '叁記斗六創始店' }, formattedAddress: '雲林縣斗六市',
    types: ['restaurant', 'establishment'], location: { latitude: 23.7005, longitude: 120.5 },
  }, origin), true)
  assert.equal(isSpecificStartPlaceMatch('雲林縣斗六市', {
    id: 'ChIJ-district', displayName: { text: '斗六市' }, formattedAddress: '雲林縣斗六市',
    types: ['locality', 'political'], location: { latitude: 23.7, longitude: 120.5 },
  }, origin), false)
})

test('a parent attraction and an internal pavilion/exhibit are grouped, while unrelated places stay distinct', () => {
  const places = [
    candidate('lotus-pond', '蓮池潭', 22.68, 120.29),
    candidate('five-tigers', '五虎亭', 22.681, 120.29),
    candidate('palace-museum', '國立故宮博物院', 25.1, 121.55, { address: '台北市士林區至善路二段221號' }),
    candidate('jadeite-room', '故宮翠玉白菜展區', 25.1005, 121.55, { address: '台北市士林區至善路二段221號' }),
    candidate('unrelated', '駁二藝術特區', 22.62, 120.28, { address: '高雄市鹽埕區大勇路1號' }),
  ]
  const grouped = groupAttractionPlaces(places)
  const groups = Object.fromEntries(grouped.map((place) => [place.placeId, place.venueGroupId]))
  assert.equal(groups['lotus-pond'], groups['five-tigers'])
  assert.equal(groups['palace-museum'], groups['jadeite-room'])
  assert.notEqual(groups['lotus-pond'], groups.unrelated)
  assert.notEqual(groups['palace-museum'], groups.unrelated)
})

test('grounding keeps a specified shop first and replaces a nested sub-site with a distinct attraction', () => {
  const required = candidate('start-shop', '叁記斗六創始店', 23.7, 120.5, {
    role: 'food', types: ['restaurant'], isRequiredStartPlace: true,
  })
  const parent = candidate('lotus-pond', '蓮池潭', 22.68, 120.29)
  const subsite = candidate('five-tigers', '五虎亭', 22.681, 120.29)
  const alternate = candidate('different-attraction', '獨立美術館', 22.68, 120.32,
    { address: '高雄市鹽埕區大勇路1號' })
  const candidates = [required, parent, subsite, alternate]
  const pool = {
    firstStopCandidates: [required],
    otherCandidates: candidates,
    allCandidates: candidates,
    requiredStartPlaceId: required.placeId,
    requiredStartPlaceName: required.name,
  }
  const plan = {
    id: 'safe', type: 'safe', title: '行程', subtitle: '', summary: '', totalTime: 240, budget: 0,
    transportMode: 'car', stops: [
      { id: 's1', name: '五虎亭', type: 'main_activity', description: '亭子', address: subsite.address, duration: 60, placeId: subsite.placeId },
      { id: 's2', name: '蓮池潭', type: 'main_activity', description: '景區', address: parent.address, duration: 60, placeId: parent.placeId },
    ], transportSegments: [], rainBackup: [], rainTransportSegments: [],
  }
  const grounded = applyCandidateGroundingToPlan(plan, pool)
  assert.equal(grounded.stops[0].placeId, required.placeId)
  assert.equal(new Set(grounded.stops.map((stop) => stop.placeId)).size, grounded.stops.length)
  assert.ok(grounded.stops.some((stop) => stop.placeId === alternate.placeId), JSON.stringify(grounded.stops.map(stop => stop.placeId)))
  assert.equal(grounded.transportSegments.length, 0)
})

test('duplicate venue repair does not schedule two children from the same complex', () => {
  const parent = candidate('area', '蓮池潭', 22.68, 120.29)
  const pavilion = candidate('pavilion', '五虎亭', 22.681, 120.29)
  const other = candidate('other', '獨立美術館', 22.7, 120.32)
  const stops = [
    { id: '1', placeId: 'area', type: 'main_activity' },
    { id: '2', placeId: 'pavilion', type: 'main_activity' },
  ]
  const repaired = repairRepeatedAttractionStops(stops, [parent, pavilion, other], (stop, next) => ({ ...stop, placeId: next.placeId }))
  assert.equal(repaired.length, 2)
  assert.equal(repaired[0].placeId, 'area')
  assert.equal(repaired[1].placeId, 'other')
})
