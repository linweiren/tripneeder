import { distanceBetweenCoordinates, type PlaceCoordinates } from '../../../api/_lib/personal-place-ranking.js'
import type { PersonalPlaceRecord, PersonalPlaceSearchResult } from './personalPlaceData.js'

export type PersonalPlaceFolder = { id: string; name: string }
export type PersonalPlaceAssignment = { placeId: string; folderId: string }

const counties = [
  '基隆市', '臺北市', '新北市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '臺中市',
  '彰化縣', '南投縣', '雲林縣', '嘉義市', '嘉義縣', '臺南市', '高雄市', '屏東縣',
  '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣',
]

function normalize(text: string) {
  return text.normalize('NFKC').replaceAll('台', '臺').replace(/\s+/g, '').toLocaleLowerCase('zh-TW')
}

export function placeCounty(address: string) {
  const normalized = normalize(address)
  return counties.find(county => normalized.includes(normalize(county))) ?? ''
}

export function filterPersonalFolder(
  places: PersonalPlaceRecord[],
  details: ReadonlyMap<string, PersonalPlaceSearchResult>,
  options: { county: string; keyword: string; maxDistanceKm: number | null; origin: PlaceCoordinates | null },
) {
  const keyword = normalize(options.keyword.trim())
  return places.flatMap(place => {
    const detail = details.get(place.placeId)
    const county = placeCounty(detail?.address ?? '')
    if (options.county && county !== options.county) return []
    if (keyword && ![detail?.name ?? '', detail?.address ?? ''].some(value => normalize(value).includes(keyword))) return []
    let distanceMeters: number | null = null
    if (options.origin && detail && typeof detail.latitude === 'number' && typeof detail.longitude === 'number') {
      distanceMeters = distanceBetweenCoordinates(options.origin, {
        latitude: detail.latitude, longitude: detail.longitude,
      })
    }
    if (options.maxDistanceKm !== null && (distanceMeters === null || distanceMeters > options.maxDistanceKm * 1000)) return []
    return [{ place, detail, distanceMeters }]
  }).sort((a, b) => options.origin
    ? (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity)
    : 0)
}
