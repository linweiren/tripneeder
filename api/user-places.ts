import { createClient } from '@supabase/supabase-js'
import { refreshPersonalLibraryPlaces, searchPersonalLibraryPlaces } from './_lib/google-places-replacement.js'
import { handleApiOptions, requireAuthenticatedUser } from './_lib/authenticated-user.js'
import { consumeApiRateLimit, getRequestClientKey, hasValidCoordinatePair, isJsonWithinLimit, isRecord } from './_lib/request-guards.js'

type VercelRequest = {
  method?: string
  body?: unknown
  headers?: {
    authorization?: string
    'x-real-ip'?: string
    'x-forwarded-for'?: string
  }
}

type VercelResponse = {
  status: (code: number) => VercelResponse
  json: (body: unknown) => void
  end: () => void
  setHeader: (name: string, value: string) => void
}

const PLACE_ID_LIMIT = 20

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleApiOptions(req.method, res)) return
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' })
    return
  }

  const authenticated = await requireAuthenticatedUser(req.headers?.authorization, res)
  if (!authenticated) return
  if (!isRecord(req.body) || !isJsonWithinLimit(req.body, 8_000)) {
    res.status(400).json({ error: 'Invalid or oversized place request' })
    return
  }

  const request = req.body
  const clientKey = getRequestClientKey(req)
  const isRefresh = request.action === 'refresh'
  const rateScope = isRefresh ? 'user-places-refresh' : 'user-places'
  const ipLimit = await consumeApiRateLimit(`${rateScope}:${clientKey}`, isRefresh ? 30 : 12, 60_000)
  if (ipLimit !== 'allowed') {
    res.status(429).json({ error: '搜尋請求太頻繁，請稍後再試。' })
    return
  }
  const userLimit = await consumeApiRateLimit(`${rateScope}:user:${authenticated.userId}`, 30, 60_000)
  if (userLimit !== 'allowed') {
    res.status(429).json({ error: '已達地點搜尋使用上限，請稍後再試。' })
    return
  }

  try {
    if (request.action === 'search') {
      const query = typeof request.query === 'string' ? request.query.trim() : ''
      if (!query || query.length > 160 || containsControlCharacters(query)) {
        res.status(400).json({ error: '請輸入 1 至 160 個字元的地點名稱或關鍵字。' })
        return
      }
      const hasLatitude = request.latitude !== undefined
      const hasLongitude = request.longitude !== undefined
      if (hasLatitude !== hasLongitude || (hasLatitude && !hasValidCoordinatePair(request.latitude, request.longitude))) {
        res.status(400).json({ error: '定位座標格式不正確，請重新搜尋。' })
        return
      }
      const origin = hasLatitude
        ? { lat: request.latitude as number, lng: request.longitude as number }
        : undefined
      const places = await searchPersonalLibraryPlaces(query, origin)
      res.status(200).json({ places })
      return
    }

    if (request.action === 'refresh') {
      const placeIds = Array.isArray(request.placeIds) ? request.placeIds : []
      if (placeIds.length < 1 || placeIds.length > PLACE_ID_LIMIT || !placeIds.every(isSafePlaceId)) {
        res.status(400).json({ error: `只能更新 1 至 ${PLACE_ID_LIMIT} 個有效地點。` })
        return
      }
      const uniquePlaceIds = [...new Set(placeIds as string[])]
      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
      const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY
      if (!supabaseUrl || !anonKey) {
        res.status(503).json({ error: '個人地點資料服務尚未設定。' })
        return
      }
      const userClient = createClient(supabaseUrl, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { headers: { Authorization: `Bearer ${authenticated.accessToken}` } },
      })
      const { data, error } = await userClient
        .from('user_saved_places')
        .select('place_id')
        .in('place_id', uniquePlaceIds)
      if (error) {
        console.error('Could not verify saved place ownership.', error)
        res.status(503).json({ error: '目前無法驗證個人地點，請稍後再試。' })
        return
      }
      const ownedPlaceIds = new Set((data ?? []).map((row) => row.place_id))
      const ownedIdsOnly = uniquePlaceIds.filter((placeId) => ownedPlaceIds.has(placeId))
      if (ownedIdsOnly.length === 0) {
        res.status(403).json({ error: '只能更新自己已收藏的地點。' })
        return
      }
      const places = await refreshPersonalLibraryPlaces(ownedIdsOnly)
      res.status(200).json({ places })
      return
    }

    res.status(400).json({ error: '不支援的地點操作。' })
  } catch (error) {
    console.error('Personal place search failed.', error)
    res.status(502).json({ error: '目前無法搜尋地點，請稍後再試。' })
  }
}

function isSafePlaceId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length >= 5 && value.length <= 300 &&
    !value.includes(' ') && !value.includes(',') && !value.includes('(') && !value.includes(')') && !containsControlCharacters(value) && value.trim() === value
}

function containsControlCharacters(value: string) {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code <= 0x1f || code === 0x7f
  })
}
