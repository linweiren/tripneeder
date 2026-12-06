import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const api = 'https://api.line.me'
const dataApi = 'https://api-data.line.me'
const imagePath = new URL('../docs/line-rich-menu.png', import.meta.url)

export function buildRichMenu(origin) {
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('網站網址必須是 HTTPS 網域，不含路徑或參數。')
  return {
    size: { width: 2500, height: 1686 }, selected: true,
    name: 'TripNeeder 功能選單', chatBarText: '功能選單',
    areas: [
      { bounds: { x: 0, y: 0, width: 2500, height: 450 }, action: { type: 'uri', uri: `${url.origin}/` } },
      ...[
        { type: 'message', text: '開始排行程' }, { type: 'message', text: '查詢點數' },
        { type: 'message', text: '最近行程' }, { type: 'message', text: '我的收藏' },
        { type: 'message', text: '我的地點' }, { type: 'uri', uri: `${url.origin}/community` },
      ].map((action, i) => {
        const column = i % 3
        const x = Math.floor(column * 2500 / 3)
        return { bounds: { x, y: 450 + Math.floor(i / 3) * 618, width: Math.floor((column + 1) * 2500 / 3) - x, height: 618 }, action }
      }),
    ],
  }
}

export async function setupRichMenu({ token, expectedBotId, origin, image, replaceId, apply = false, fetcher = fetch }) {
  if (!token || !/^@[a-zA-Z0-9._-]+$/.test(expectedBotId ?? '')) throw new Error('請設定 LINE token 並指定預期的官方帳號 ID。')
  const menu = buildRichMenu(origin)
  const auth = { Authorization: `Bearer ${token}` }
  const request = async (url, options = {}) => {
    const response = await fetcher(url, { ...options, headers: { ...auth, ...options.headers }, signal: AbortSignal.timeout(15000) })
    return response
  }
  const infoResponse = await request(`${api}/v2/bot/info`)
  if (!infoResponse.ok) throw new Error(`無法驗證 LINE 官方帳號（HTTP ${infoResponse.status}）。`)
  const info = await infoResponse.json()
  if (info.basicId?.toLowerCase() !== expectedBotId.toLowerCase()) throw new Error('LINE token 所屬帳號與指定的測試帳號不符，已停止。')
  const currentResponse = await request(`${api}/v2/bot/user/all/richmenu`)
  if (!currentResponse.ok && currentResponse.status !== 404) throw new Error(`無法檢查現有預設選單（HTTP ${currentResponse.status}）。`)
  const current = currentResponse.ok ? await currentResponse.json() : null
  if (!apply) return { basicId: info.basicId, displayName: info.displayName, existingDefault: current?.richMenuId ?? null, menu }
  if (current?.richMenuId && current.richMenuId !== replaceId) throw new Error('此帳號已有 API 預設選單；需指定目前選單 ID 才能取代。')
  if (replaceId && current?.richMenuId !== replaceId) throw new Error('目前預設選單與指定的 ID 不符，已停止。')
  if (!Buffer.isBuffer(image) || image.length < 24 || image.length > 1048576 || image.readUInt32BE(16) !== 2500 || image.readUInt32BE(20) !== 1686 || !image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('選單圖片必須是 2500 × 1686 且不超過 1 MB 的 PNG。')
  const created = await request(`${api}/v2/bot/richmenu`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(menu) })
  if (!created.ok) throw new Error(`建立選單失敗（HTTP ${created.status}）。`)
  const { richMenuId } = await created.json()
  if (!/^richmenu-[a-z0-9]+$/i.test(richMenuId ?? '')) throw new Error('LINE 未回傳有效選單 ID。')
  const upload = await request(`${dataApi}/v2/bot/richmenu/${richMenuId}/content`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: image })
  if (!upload.ok) throw new Error(`上傳圖片失敗（HTTP ${upload.status}），已建立但未啟用的選單：${richMenuId}`)
  const setDefault = await request(`${api}/v2/bot/user/all/richmenu/${richMenuId}`, { method: 'POST' })
  if (!setDefault.ok) throw new Error(`啟用選單失敗（HTTP ${setDefault.status}），已建立但未啟用的選單：${richMenuId}`)
  const check = await request(`${api}/v2/bot/user/all/richmenu`)
  if (!check.ok || (await check.json()).richMenuId !== richMenuId) throw new Error('選單已送出，但無法確認預設選單狀態，請至 LINE 後台檢查。')
  return { basicId: info.basicId, displayName: info.displayName, richMenuId }
}

async function main() {
  const mode = process.argv[2]
  if (!['inspect', 'apply'].includes(mode)) throw new Error('使用方式：node scripts/line-rich-menu.mjs inspect|apply <LINE 官方帳號 ID> <HTTPS 網站網址>')
  const env = loadEnv('development', process.cwd(), '')
  const result = await setupRichMenu({ token: process.env.LINE_CHANNEL_ACCESS_TOKEN || env.LINE_CHANNEL_ACCESS_TOKEN, expectedBotId: process.argv[3], origin: process.argv[4], replaceId: process.argv[5], image: mode === 'apply' ? await readFile(imagePath) : undefined, apply: mode === 'apply' })
  console.log(JSON.stringify(result, null, 2))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => { console.error(error instanceof Error ? error.message : '選單設定失敗'); process.exitCode = 1 })
}
