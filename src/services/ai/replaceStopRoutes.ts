import type { Stop, VerifiedPlaceCandidate } from '../../types/trip'

export function replaceStopForRouting(stops: Stop[], stopId: string, candidate: VerifiedPlaceCandidate): Stop[] {
  if (stops.filter(stop => stop.id === stopId).length !== 1) {
    throw new Error('找不到要替換的景點，請重新整理後再試。')
  }
  return stops.map(stop => stop.id !== stopId ? stop : {
    ...stop,
    name: candidate.name,
    address: candidate.address,
    placeId: candidate.placeId,
    googleMapsUrl: candidate.googleMapsUrl,
    lat: candidate.lat,
    lng: candidate.lng,
    googleTypes: candidate.types,
    candidateRole: candidate.role,
    foodSubtype: candidate.foodSubtype,
  })
}
