export const MAX_PERSONAL_PLACES_PER_GENERATION = 12
// Replacement menus can include more of the user's same-district saved places.
// This limit is used only by the explicit "replace a stop" candidate endpoint.
export const MAX_PERSONAL_PLACES_FOR_REPLACEMENT = 36
// Same limit as user_saved_places. Reading IDs does not call Google Places.
export const MAX_SAVED_PLACE_IDS = 500

export type SavedPlaceRowsClient = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => {
        order: (column: string, options: { ascending: boolean }) => {
          limit: (count: number) => Promise<{
            data: Array<Record<string, unknown>> | null
            error: { message: string } | null
          }>
        }
      }
    }
  }
}

/** Match the owner's whole library against places found during nearby search. */
export async function loadUserSavedPlaceIds(
  client: SavedPlaceRowsClient,
  userId: string,
  limit = MAX_SAVED_PLACE_IDS,
): Promise<string[]> {
  if (!userId.trim()) return []
  const boundedLimit = Number.isInteger(limit)
    ? Math.max(0, Math.min(limit, MAX_SAVED_PLACE_IDS))
    : MAX_SAVED_PLACE_IDS
  if (boundedLimit === 0) return []

  const { data, error } = await client
    .from('user_saved_places')
    .select('place_id')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(boundedLimit)

  if (error) {
    console.warn('Saved-place list could not be loaded; generation will use nearby search results.', error.message)
    return []
  }
  if (!Array.isArray(data)) return []

  const seen = new Set<string>()
  return data.flatMap((row) => {
    const placeId = row.place_id
    if (typeof placeId !== 'string' || !isSafeGooglePlaceId(placeId) || seen.has(placeId)) return []
    seen.add(placeId)
    return [placeId]
  }).slice(0, boundedLimit)
}

function isSafeGooglePlaceId(value: string) {
  return value.length >= 5 && value.length <= 300 && value.trim() === value &&
    !/[\s,()]/.test(value) && ![...value].some(character => {
      const code = character.charCodeAt(0)
      return code < 32 || code === 127
    })
}
