import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const envPath = path.join(root, '.env.local')
const env = Object.fromEntries(
  fs.readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/))
    .filter(Boolean)
    .map(([, key, raw]) => [key, raw.replace(/^(['"])(.*)\1$/, '$2').trim()]),
)

const token = env.LINE_CHANNEL_ACCESS_TOKEN
const appUrl = env.LINE_APP_URL
const imagePath = path.join(root, 'public', 'line-rich-menu.png')
if (!token) throw new Error('LINE_CHANNEL_ACCESS_TOKEN is missing from .env.local')
if (!appUrl) throw new Error('LINE_APP_URL is missing from .env.local')
if (!fs.existsSync(imagePath)) throw new Error('Menu image is missing; run scripts/generate-line-rich-menu.ps1 first')
const app = new URL(appUrl)
if (app.protocol !== 'https:') throw new Error('LINE_APP_URL must use HTTPS')
const base = app.origin
const menuUrl = (route = '') => `${base}${route}`

const rows = [
  { type: 'message', text: '開始排行程', label: '開始排行程' },
  { type: 'message', text: '查詢點數', label: '查詢點數' },
  { type: 'message', text: '最近行程', label: '最近行程' },
  { type: 'message', text: '我的收藏', label: '我的收藏' },
  { route: '/my-places', label: '我的地點' },
  { route: '/community', label: '旅人分享' },
]
const body = {
  size: { width: 2500, height: 1686 },
  selected: true,
  name: `TripNeeder 主選單 ${new Date().toISOString().slice(0, 10)}`,
  chatBarText: '開啟功能選單',
  areas: [
    { bounds: { x: 0, y: 0, width: 2500, height: 422 }, action: { type: 'uri', label: '回到首頁', uri: menuUrl('/') } },
    ...rows.map((item, index) => ({
      bounds: {
        x: Math.floor((index % 3) * 2500 / 3),
        y: 422 + Math.floor(Math.floor(index / 3) * (1686 - 422) / 2),
        width: Math.floor((index % 3) === 2 ? 2500 - 2 * Math.floor(2500 / 3) : 2500 / 3),
        height: Math.floor((1686 - 422) / 2),
      },
      action: item.type === 'message'
        ? { type: 'message', label: item.label, text: item.text }
        : { type: 'uri', label: item.label, uri: menuUrl(item.route) },
    })),
  ],
}

const api = async (url, options = {}) => {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.headers ?? {}) },
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`LINE API ${options.method ?? 'GET'} ${new URL(url).pathname} failed: HTTP ${response.status}${detail ? ` (${detail.slice(0, 300)})` : ''}`)
  }
  return response.status === 204 ? null : response.json().catch(() => null)
}

const image = fs.readFileSync(imagePath)
if (image.length > 1024 * 1024) throw new Error('Menu image exceeds LINE’s 1 MB image limit')
const bot = await api('https://api.line.me/v2/bot/info')
if (!bot?.displayName || !bot?.userId) throw new Error('Could not identify the LINE Official Account for this token')
console.log(`Target Official Account: ${bot.displayName} (${bot.basicId ?? 'no basic ID'})`)
if (bot.basicId !== '@194idhmj') throw new Error('LINE token does not belong to TripNeeder Official Account (@194idhmj)')

let oldMenuId = null
try {
  oldMenuId = (await api('https://api.line.me/v2/bot/user/all/richmenu'))?.richMenuId ?? null
} catch (error) {
  const message = String(error.message)
  // A default menu created in LINE Official Account Manager, or by a sibling
  // channel, may not be readable with this channel's token. Keep it intact and
  // let LINE decide whether the new channel-owned default can replace it.
  if (!message.includes('HTTP 404') && !message.includes('HTTP 403')) throw error
}

await api('https://api.line.me/v2/bot/richmenu/validate', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const created = await api('https://api.line.me/v2/bot/richmenu', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
if (!created?.richMenuId) throw new Error('LINE did not return a richMenuId')

try {
  const upload = await fetch(`https://api-data.line.me/v2/bot/richmenu/${created.richMenuId}/content`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' },
    body: image,
  })
  if (!upload.ok) throw new Error(`Image upload failed: HTTP ${upload.status}`)
  await api(`https://api.line.me/v2/bot/user/all/richmenu/${created.richMenuId}`, { method: 'POST' })
  const current = await api('https://api.line.me/v2/bot/user/all/richmenu')
  if (current?.richMenuId !== created.richMenuId) throw new Error('The new rich menu was not confirmed as the default menu')
} catch (error) {
  await api(`https://api.line.me/v2/bot/richmenu/${created.richMenuId}`, { method: 'DELETE' }).catch(() => {})
  throw error
}

console.log(`Applied menu ${created.richMenuId}; previous default: ${oldMenuId ?? 'none'}`)
console.log(`Menu actions use ${base} and include: 回到首頁、${rows.map(({ label }) => label).join('、')}`)
