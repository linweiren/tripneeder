import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeGenerationInput, sameGenerationInput } from '../../src/services/ai/generationInput.js'
import { classificationInput } from './fixtures/candidate-classification.mjs'

process.env.GOOGLE_PLACES_API_KEY = 'offline-fixture'
const { getDeliveryPlanIssues, applyCandidateGroundingToPlan } = await import('../../api/generate-trip.ts')

test('old selection fields remain only in durable identity for paid-generation recovery', () => {
  const input = { ...classificationInput(), requiredPersonalPlaceIds: ['ChIJ-required'] }
  assert.deepEqual(normalizeGenerationInput(input).requiredPersonalPlaceIds, ['ChIJ-required'])
  assert.equal(sameGenerationInput(input, { ...input, requiredPersonalPlaceIds: ['ChIJ-other'] }), false)
  assert.equal(normalizeGenerationInput({ ...input, requiredPersonalPlaceIds: ['bad id'] }), null)
})

test('old selection fields do not add mandatory-visit errors to delivery', async () => {
  const input = { ...classificationInput(), requiredPersonalPlaceIds: ['ChIJ-required-place'] }
  const plan = { id: 'safe', type: 'safe', stops: [], transportSegments: [], rainBackup: [], rainTransportSegments: [] }
  const issues = await getDeliveryPlanIssues(plan, input, 'fixture', { candidates: {
    allCandidates: [], otherCandidates: [], firstStopCandidates: [],
  } })
  assert.doesNotMatch(issues.join(' '), /必去地點/)
})

test('legacy candidate flags do not force a saved place into a plan', () => {
  const required = { placeId: 'ChIJ-required-place', name: '指定地點', address: '高雄市左營區',
    role: 'main_activity', isRequiredPersonalPlace: true, isPersonalPlace: true }
  const plan = { id: 'safe', stops: [], rainBackup: [], transportSegments: [], rainTransportSegments: [] }
  const grounded = applyCandidateGroundingToPlan(plan, { allCandidates: [required], firstStopCandidates: [], otherCandidates: [required] })
  assert.deepEqual(grounded.stops, [])
})
