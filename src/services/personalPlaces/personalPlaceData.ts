export type PersonalPlaceSearchResult = {
  placeId: string
  name: string
  address: string
  types: string[]
  googleMapsUrl: string
  distanceMeters?: number | null
  latitude?: number
  longitude?: number
}

export type PersonalPlaceRecord = {
  placeId: string
  createdAt: string
}

export const PERSONAL_PLACE_SEARCH_LIMIT = 10

export function parsePersonalPlaceSearchResults(value: unknown, limit = PERSONAL_PLACE_SEARCH_LIMIT): PersonalPlaceSearchResult[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const rawPlaces = (value as Record<string, unknown>).places
  if (!Array.isArray(rawPlaces)) return []
  const seen = new Set<string>()
  const parsed: PersonalPlaceSearchResult[] = []
  const boundedLimit = Math.max(0, Math.min(100, Number.isInteger(limit) ? limit : PERSONAL_PLACE_SEARCH_LIMIT))
  for (const rawPlace of rawPlaces.slice(0, boundedLimit * 2)) {
    if (!rawPlace || typeof rawPlace !== 'object' || Array.isArray(rawPlace)) continue
    const place = rawPlace as Record<string, unknown>
    const placeId = typeof place.placeId === 'string' ? place.placeId.trim() : ''
    const name = typeof place.name === 'string' ? place.name.trim() : ''
    if (!isValidPlaceId(placeId) || !name || name.length > 160 || seen.has(placeId)) continue
    const address = typeof place.address === 'string' ? place.address.trim().slice(0, 500) : ''
    const googleMapsUrl = buildGoogleMapsSearchUrl(placeId, address || name)
    if (!googleMapsUrl) continue
    seen.add(placeId)
    parsed.push({
      placeId,
      name,
      address,
      types: Array.isArray(place.types)
        ? place.types.filter((item): item is string => typeof item === 'string' && /^[a-z0-9_]{1,50}$/i.test(item)).slice(0, 20)
        : [],
      googleMapsUrl,
      distanceMeters: typeof place.distanceMeters === 'number' && Number.isFinite(place.distanceMeters) && place.distanceMeters >= 0
        ? place.distanceMeters
        : null,
      latitude: typeof place.latitude === 'number' && Number.isFinite(place.latitude) && Math.abs(place.latitude) <= 90 ? place.latitude : undefined,
      longitude: typeof place.longitude === 'number' && Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180 ? place.longitude : undefined,
    })
    if (parsed.length >= boundedLimit) break
  }
  return parsed
}

export function buildGoogleMapsSearchUrl(placeId: string, queryText = ''): string | null {
  if (!isValidPlaceId(placeId)) return null
  // Always include the required Maps search query and keep the Place ID for
  // precise matching; never let a provider URI drop the address/name query.
  const query = typeof queryText === 'string' ? queryText.trim().slice(0, 500) : ''
  const params = new URLSearchParams({ api: '1', query: query || placeId, query_place_id: placeId })
  return `https://www.google.com/maps/search/?${params.toString()}`
}

export function isValidPlaceId(value: string) {
  return value.length >= 5 && value.length <= 300 && value.trim() === value &&
    !value.includes(' ') && !value.includes(',') && !value.includes('(') && !value.includes(')') &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0)
      return code <= 0x1f || code === 0x7f
    })
}
