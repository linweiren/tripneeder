import type { TripInput } from '../../types/trip'
import { isValidPlaceId } from '../personalPlaces/personalPlaceData.js'

// Only effective trip preferences belong in the durable generation identity.
// Historical requests retain deprecated fields solely so an existing paid generation
// can be recovered with its original identity; the generation pipeline ignores them.
export function normalizeGenerationInput(value: unknown): TripInput | null {
  if (!value || typeof value !== 'object') return null
  const v = value as TripInput
  if (!v.location || typeof v.location.name !== 'string' || !Array.isArray(v.tags)
    || !v.tags.every(tag => typeof tag === 'string')
    || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.startTime)
    || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.endTime)) return null
  if (v.requiredPersonalPlaceIds !== undefined &&
    (!Array.isArray(v.requiredPersonalPlaceIds) || v.requiredPersonalPlaceIds.length > 500 ||
      !v.requiredPersonalPlaceIds.every(id => typeof id === 'string' && isValidPlaceId(id) && !/\s/.test(id)) ||
      new Set(v.requiredPersonalPlaceIds).size !== v.requiredPersonalPlaceIds.length)) return null
  if (v.useRequiredPlacesAsOrigin !== undefined && typeof v.useRequiredPlacesAsOrigin !== 'boolean') return null
  const input = JSON.parse(JSON.stringify({ category: v.category, customCategory: v.customCategory,
    startTime: v.startTime, endTime: v.endTime, transportMode: v.transportMode, budget: v.budget,
    people: v.people, tags: v.tags, location: { name: v.location.name, lat: v.location.lat, lng: v.location.lng },
    ...(v.requiredPersonalPlaceIds?.length ? { requiredPersonalPlaceIds: v.requiredPersonalPlaceIds,
      ...(v.useRequiredPlacesAsOrigin ? { useRequiredPlacesAsOrigin: true } : {}) } : {}) })) as TripInput
  return JSON.stringify(input).length <= 16000 ? input : null
}

export function sameGenerationInput(a: unknown, b: unknown) {
  const left = normalizeGenerationInput(a), right = normalizeGenerationInput(b)
  return left !== null && right !== null && JSON.stringify(left) === JSON.stringify(right)
}
