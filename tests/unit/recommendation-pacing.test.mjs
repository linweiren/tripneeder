import test from 'node:test'
import assert from 'node:assert/strict'
import { getMinimumRecommendedStopCount, getRecommendedStopCountRange } from '../../src/services/ai/recommendationPacing.ts'

test('soft stop-count target scales with usable trip time', () => {
  assert.deepEqual(getRecommendedStopCountRange(60), { minimum: 1, maximum: 1 })
  assert.deepEqual(getRecommendedStopCountRange(120), { minimum: 2, maximum: 3 })
  assert.deepEqual(getRecommendedStopCountRange(240), { minimum: 2, maximum: 3 })
  assert.deepEqual(getRecommendedStopCountRange(241), { minimum: 3, maximum: 5 })
  assert.deepEqual(getRecommendedStopCountRange(300), { minimum: 3, maximum: 5 })
  assert.deepEqual(getRecommendedStopCountRange(360), { minimum: 3, maximum: 5 })
  assert.deepEqual(getRecommendedStopCountRange(600), { minimum: 4, maximum: 6 })
  assert.deepEqual(getRecommendedStopCountRange(900), { minimum: 5, maximum: 7 })
  assert.deepEqual(getRecommendedStopCountRange(1080), { minimum: 6, maximum: 8 })
})

test('unknown duration remains a soft default and keeps the existing minimum diagnostic compatible', () => {
  assert.deepEqual(getRecommendedStopCountRange(null), { minimum: 2, maximum: 3 })
  assert.equal(getMinimumRecommendedStopCount(null), 2)
  assert.equal(getMinimumRecommendedStopCount(60), 1)
  assert.equal(getMinimumRecommendedStopCount(600), 4)
})
