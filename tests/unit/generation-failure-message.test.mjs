import test from 'node:test'
import assert from 'node:assert/strict'
import { getGenerationFailureMessage } from '../../src/services/ai/generationFailure.ts'
import { ProxyTripPlanner } from '../../src/services/ai/proxyTripPlanner.ts'

test('known insufficient candidate and timing errors have actionable user messages', () => {
  assert.match(getGenerationFailureMessage('目前這個時間窗附近沒有可驗證的候選'), /沒有足夠.*景點/)
  assert.match(getGenerationFailureMessage('目前起點 2 公里內沒有可驗證的候選'), /第一站/)
  assert.match(getGenerationFailureMessage('必去地點無法全部安排，請延長行程時間。'), /延長行程時間/)
  assert.match(getGenerationFailureMessage('點數不足。請先儲值。'), /點數不足/)
  assert.equal(getGenerationFailureMessage('internal diagnostic secret'), '這次無法完成行程安排，請稍後再試。')
})

test('after a failed paid-generation status check the known no-plan reason is preserved', async t => {
  const message = '目前無法安排符合條件的行程，請嘗試延長行程時間、調整時段或更換地點。'
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(String(url))
    if (String(url) === '/api/generate-trip') {
      return new Response(JSON.stringify({ event: 'error', code: 'no_feasible_plan', message }) + '\n',
        { headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (String(url).startsWith('/api/trip-generations?')) return Response.json({ status: 'failed' })
    throw new Error('unexpected URL')
  })
  await assert.rejects(new ProxyTripPlanner().generateTripPlans({
    generationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    input: { startTime: '10:00', endTime: '12:00', tags: [], location: { name: '高雄' } },
  }), error => error.message === message)
  assert.equal(calls.length, 2)
  assert.match(calls[1], /^\/api\/trip-generations\?/)
})
