import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { buildRichMenu, setupRichMenu } from '../../scripts/line-rich-menu.mjs'

const image = await readFile(new URL('../../docs/line-rich-menu.png', import.meta.url))
const input = { token: 'fake-token', expectedBotId: '@test', origin: 'https://example.com', image }
const response = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('menu divides image without gaps and points to the intended actions', () => {
  const menu = buildRichMenu(input.origin)
  assert.equal(menu.areas.length, 7)
  assert.deepEqual(menu.areas.map(a => a.bounds), [{ x:0, y:0, width:2500, height:450 }, ...Array.from({ length: 6 }, (_, i) => ({ x: Math.floor((i % 3) * 2500 / 3), y: 450 + Math.floor(i / 3) * 618, width: Math.floor(((i % 3) + 1) * 2500 / 3) - Math.floor((i % 3) * 2500 / 3), height: 618 }))])
  assert.deepEqual(menu.areas.map(a => a.action), [
    { type: 'uri', uri: 'https://example.com/' }, { type: 'message', text: '開始排行程' }, { type: 'message', text: '查詢點數' }, { type: 'message', text: '最近行程' }, { type: 'message', text: '我的收藏' },
    { type: 'message', text: '我的地點' }, { type: 'uri', uri: 'https://example.com/community' },
  ])
  for (const bad of ['http://example.com', 'https://example.com/path', 'https://user:pass@example.com']) assert.throws(() => buildRichMenu(bad))
})

test('mismatched account and existing default stop before writes', async () => {
  let calls = 0
  await assert.rejects(setupRichMenu({ ...input, apply: true, fetcher: async () => { calls++; return response({ basicId: '@other' }) } }), /不符/)
  assert.equal(calls, 1)
  const methods = []
  await assert.rejects(setupRichMenu({ ...input, apply: true, fetcher: async (_url, options) => {
    methods.push(options.method ?? 'GET')
    return methods.length === 1 ? response({ basicId: '@test' }) : response({ richMenuId: 'richmenu-existing' })
  } }), /已有 API 預設選單/)
  assert.deepEqual(methods, ['GET', 'GET'])
})

test('apply creates, uploads and verifies the default menu in order', async () => {
  const calls = []
  const result = await setupRichMenu({ ...input, apply: true, fetcher: async (url, options) => {
    calls.push({ url, method: options.method ?? 'GET' })
    switch (calls.length) {
      case 1: return response({ basicId: '@test', displayName: 'Test' })
      case 2: return response(null, 404)
      case 3: return response({ richMenuId: 'richmenu-123abc' })
      case 4: case 5: return response({})
      case 6: return response({ richMenuId: 'richmenu-123abc' })
      default: throw new Error('unexpected request')
    }
  } })
  assert.equal(result.richMenuId, 'richmenu-123abc')
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'POST', 'POST', 'POST', 'GET'])
  assert.match(calls[3].url, /^https:\/\/api-data\.line\.me\//)
  assert.match(calls[4].url, /\/user\/all\/richmenu\/richmenu-123abc$/)
})

test('a failed upload never activates the unfinished menu', async () => {
  let count = 0
  await assert.rejects(setupRichMenu({ ...input, apply: true, fetcher: async () => {
    count++
    return [response({ basicId: '@test' }), response(null, 404), response({ richMenuId: 'richmenu-123abc' }), response({}, 400)][count - 1]
  } }), /上傳圖片失敗/)
  assert.equal(count, 4)
})

test('replacement requires the exact existing menu ID and preserves the old menu', async () => {
  const calls = []
  const fetcher = async (url, options) => {
    calls.push({ url, method: options.method ?? 'GET' })
    if (calls.length === 1) return response({ basicId: '@test' })
    if (calls.length === 2) return response({ richMenuId: 'richmenu-old' })
    if (calls.length === 3) return response({ richMenuId: 'richmenu-new' })
    if (calls.length === 6) return response({ richMenuId: 'richmenu-new' })
    return response({})
  }
  await setupRichMenu({ ...input, apply: true, replaceId: 'richmenu-old', fetcher })
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 0)
  assert.match(calls[4].url, /richmenu-new$/)
})
