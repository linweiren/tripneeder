import test from 'node:test'
import assert from 'node:assert/strict'
import { resolvePersonalSearchOrigin } from '../../src/services/personalPlaces/personalSearchOrigin.ts'

test('a manually selected location is used instead of browser coordinates', async () => {
  let browserCalled = false
  const result = await resolvePersonalSearchOrigin(' 雲林縣東勢鄉 ', 'test-token',
    async () => { browserCalled = true; return { latitude: 99, longitude: 99, accuracy: 5000 } },
    async (query, token) => {
      assert.deepEqual(query, { address: '雲林縣東勢鄉' })
      assert.equal(token, 'test-token')
      return { lat: 23.67, lng: 120.25, address: '雲林縣東勢鄉' }
    })
  assert.equal(browserCalled, false)
  assert.deepEqual(result.origin, { latitude: 23.67, longitude: 120.25, accuracy: 0 })
  assert.equal(result.label, '雲林縣東勢鄉')
})

test('a blank manual location uses the browser and does not geocode an old trip', async () => {
  const browserPosition = { latitude: 23.5, longitude: 120.4, accuracy: 800 }
  const result = await resolvePersonalSearchOrigin('  ', 'test-token',
    async () => browserPosition, async () => { throw new Error('unexpected geocoding') })
  assert.deepEqual(result, { origin: browserPosition, label: '' })
})

test('invalid manual location reports failure without falling back to a different origin', async () => {
  await assert.rejects(resolvePersonalSearchOrigin('不存在的地點', 'test-token',
    async () => { throw new Error('unexpected browser location') }, async () => ({})), /找不到搜尋位置/)
})

test('manual location lookup failures give a readable message instead of a technical error', async () => {
  await assert.rejects(resolvePersonalSearchOrigin('雲林縣東勢鄉', 'test-token',
    async () => null, async () => { throw new Error('Geocoding failed') }), /搜尋位置暫時無法查詢/)
})
