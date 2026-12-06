import test from 'node:test'
import assert from 'node:assert/strict'
import { getPromptCandidateSelection, formatNearbyRecommendations } from '../../api/_lib/google-places.ts'
import { selectReplacementCandidates } from '../../src/services/ai/replacementCandidates.ts'

const candidate = (id, personal = false) => ({
  placeId: id, name: id, address: '高雄市左營區', lat: 22.601, lng: 120.3,
  distanceKm: 1, score: 50, role: 'food', types: ['restaurant'],
  openingHours: { isKnown: true, isNeverOpen: false, windows: [] }, availabilitySlots: ['early'],
  ...(personal ? { isPersonalPlace: true, isSameDistrictPersonalPlace: true } : {}),
})

test('saved-place flags do not alter the remote-main planning shortlist or prompt', () => {
  const ordinary = [candidate('venue-a'), candidate('venue-b')]
  const annotated = [candidate('venue-a', true), candidate('venue-b')]
  const pool = places => ({ allCandidates: places, otherCandidates: places, firstStopCandidates: places })
  assert.deepEqual(getPromptCandidateSelection(pool(annotated)).promptCandidates.map(p => p.placeId),
    getPromptCandidateSelection(pool(ordinary)).promptCandidates.map(p => p.placeId))
  assert.equal(formatNearbyRecommendations(pool(annotated)), formatNearbyRecommendations(pool(ordinary)))
  assert.doesNotMatch(formatNearbyRecommendations(pool(annotated)), /PERSONAL_PLACE|savedInUserPersonalPlaces/)
})

test('replacement selection still offers eligible nearby saved places and ordinary places', () => {
  const saved = candidate('saved-local', true), ordinary = candidate('ordinary')
  const stops = [{ id: 'a', placeId: 'old', type: 'food', lat: 22.6, lng: 120.3 }]
  const result = selectReplacementCandidates([saved, ordinary], stops, 0, new Set(['old']), false)
  assert.deepEqual(new Set(result.map(place => place.placeId)), new Set(['saved-local', 'ordinary']))
})
