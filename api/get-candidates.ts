import { getNearbyPlaceCandidates, resolveLocation } from './_lib/google-places-replacement.js'
import { createClient } from '@supabase/supabase-js'
import { loadUserSavedPlaceIds, MAX_PERSONAL_PLACES_FOR_REPLACEMENT, type SavedPlaceRowsClient } from './_lib/personal-place-ids.js'
import { handleApiOptions, requireAuthenticatedUser } from './_lib/authenticated-user.js'
import { consumeApiRateLimit, getRequestClientKey, isFiniteCoordinate, isJsonWithinLimit, isRecord } from './_lib/request-guards.js'
import type { GenerateTripPlansRequest } from '../src/services/ai/types.js'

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

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (handleApiOptions(req.method, res)) return
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' })
    return
  }

  const authenticated = await requireAuthenticatedUser(req.headers?.authorization, res)
  if (!authenticated) return
  const requestBody = req.body
  if (!isRecord(requestBody) || !isRecord(requestBody.input) || !isRecord(requestBody.input.location) ||
    !isJsonWithinLimit(requestBody, 32_000)) {
    res.status(400).json({ error: 'Invalid or oversized candidate request' })
    return
  }
  const location = requestBody.input.location
  const hasCoordinates = isFiniteCoordinate(location.lat, -90, 90) && isFiniteCoordinate(location.lng, -180, 180)
  const hasName = typeof location.name === 'string' && location.name.trim().length > 0 && location.name.length <= 200
  if (!hasCoordinates && !hasName) {
    res.status(400).json({ error: '無法確認起點位置。' })
    return
  }

  const clientKey = getRequestClientKey(req)
  const ipLimit = await consumeApiRateLimit(`candidate:${clientKey}`, 12, 60_000)
  if (ipLimit !== 'allowed') {
    res.status(ipLimit === 'limited' ? 429 : 503).json({ error: ipLimit === 'limited' ? '請求過於頻繁，請稍後再試。' : '服務保護機制暫時無法使用，請稍後再試。' })
    return
  }

  const userLimit = await consumeApiRateLimit(`candidate:user:${authenticated.userId}`, 20, 60_000)
  if (userLimit !== 'allowed') {
    res.status(userLimit === 'limited' ? 429 : 503).json({ error: userLimit === 'limited' ? '候選地點請求已達使用上限，請稍後再試。' : '服務保護機制暫時無法使用，請稍後再試。' })
    return
  }

  try {
    const resolved = hasCoordinates ? null : await resolveLocation(location.name as string)
    if (!hasCoordinates && !resolved) {
      res.status(422).json({ error: '無法解析起點位置。' })
      return
    }
    const request = {
      ...requestBody,
      input: { ...requestBody.input, location: resolved
        ? { ...location, name: resolved.formattedName, lat: resolved.lat, lng: resolved.lng }
        : location },
    } as unknown as GenerateTripPlansRequest
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
    const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY
    let personalPlaceIds: string[] = []
    if (supabaseUrl && supabaseKey) {
      const client = createClient(supabaseUrl, supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { headers: { Authorization: `Bearer ${authenticated.accessToken}` } },
      })
      try {
        personalPlaceIds = await loadUserSavedPlaceIds(client as unknown as SavedPlaceRowsClient, authenticated.userId)
      } catch (error) {
        console.warn('Personal places are unavailable for replacement.', error)
      }
    }
    const candidates = await getNearbyPlaceCandidates(request, undefined, {
      personalPlaceIds,
      personalPlaceDetailsLimit: MAX_PERSONAL_PLACES_FOR_REPLACEMENT,
      startPlaceQuery: typeof requestBody.input.location.name === 'string' ? requestBody.input.location.name : undefined,
    })
    res.status(200).json(candidates)
  } catch (error) {
    console.error('Failed to get candidates:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
}
