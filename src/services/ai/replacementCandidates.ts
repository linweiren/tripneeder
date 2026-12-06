import type { Stop, VerifiedPlaceCandidate } from '../../types/trip'

const MAX_REPLACEMENT_DISTANCE_KM = 5
const MAX_SAME_DISTRICT_PERSONAL_REPLACEMENT_DISTANCE_KM = 10
const MAX_NEIGHBOR_DISTANCE_KM = 10
const MAX_REPLACEMENT_CANDIDATES = 10
const MAX_PERSONAL_REPLACEMENT_CANDIDATES = 6
const MAX_GENERAL_CANDIDATES_BEFORE_PERSONAL = 2

function distanceKm(a: { lat?: number; lng?: number }, b: { lat?: number; lng?: number }): number | null {
  if (![a.lat, a.lng, b.lat, b.lng].every(v => typeof v === 'number' && Number.isFinite(v))) return null
  if (Math.abs(a.lat!) > 90 || Math.abs(b.lat!) > 90 || Math.abs(a.lng!) > 180 || Math.abs(b.lng!) > 180) return null
  const rad = (n: number) => n * Math.PI / 180
  const dLat = rad(b.lat! - a.lat!), dLng = rad(b.lng! - a.lng!)
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat!)) * Math.cos(rad(b.lat!)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(value)))
}

export function selectReplacementCandidates(candidates: VerifiedPlaceCandidate[], stops: Stop[], index: number,
  usedPlaceIds: Set<string>, firstStop: boolean): VerifiedPlaceCandidate[] {
  const original = stops[index]
  if (!original) return []
  const neighbors = [stops[index - 1], stops[index + 1]].filter((stop): stop is Stop => Boolean(stop))
  const eligible = candidates.filter(candidate => {
    if (!candidate.placeId || usedPlaceIds.has(candidate.placeId) || (candidate.isPersonalPlace && !candidate.isSameDistrictPersonalPlace)) return false
    if (firstStop && !(typeof candidate.distanceKm === 'number' && Number.isFinite(candidate.distanceKm) && candidate.distanceKm <= 2)) return false
    const originDistance = distanceKm(original, candidate)
    const maxDistance = candidate.isPersonalPlace
      ? MAX_SAME_DISTRICT_PERSONAL_REPLACEMENT_DISTANCE_KM
      : MAX_REPLACEMENT_DISTANCE_KM
    if (originDistance === null || originDistance > maxDistance) return false
    return neighbors.every(neighbor => {
      const distance = distanceKm(neighbor, candidate)
      return distance !== null && distance <= MAX_NEIGHBOR_DISTANCE_KM
    })
  })
  const typed = eligible.filter(candidate => {
    const isFood = candidate.role === 'food' || (candidate.types ?? []).some(type => ['restaurant', 'cafe', 'bakery', 'meal_takeaway', 'food'].includes(type))
    return original.type === 'food' ? isFood : !isFood
  })
  const available = typed.length ? typed : eligible
  const sorted = [...available].sort((a, b) => distanceKm(original, a)! - distanceKm(original, b)!)
  const personal = sorted.filter(candidate => candidate.isPersonalPlace).slice(0, MAX_PERSONAL_REPLACEMENT_CANDIDATES)
  const ordinary = sorted.filter(candidate => !candidate.isPersonalPlace)
  const firstGeneral = ordinary.slice(0, Math.min(MAX_GENERAL_CANDIDATES_BEFORE_PERSONAL, MAX_REPLACEMENT_CANDIDATES - personal.length))
  const remainingGeneral = ordinary.slice(firstGeneral.length, MAX_REPLACEMENT_CANDIDATES - firstGeneral.length - personal.length)
  return [...firstGeneral, ...personal, ...remainingGeneral]
}
