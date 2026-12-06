export type AttractionPlaceSignal = {
  placeId: string
  name: string
  address?: string
  lat?: number
  lng?: number
  distanceKm?: number
  types?: string[]
  role?: string
  isRequiredStartPlace?: boolean
  isPersonalPlace?: boolean
  isRequiredPersonalPlace?: boolean
  isSameDistrictPersonalPlace?: boolean
  score?: number
  rating?: number
  reviewCount?: number
}

export type GroupedAttractionPlace<T extends AttractionPlaceSignal> = T & { venueGroupId: string }

const COMPLEX_MARKERS = [
  '蓮池潭', '故宮', '園區', '園', '風景區', '景區', '博物館', '博物院', '美術館', '動物園',
  '植物園', '水族館', '遊樂園', '森林遊樂區', '文化中心', '紀念館', '古蹟', '古城', '寺', '廟', '潭',
]
const SUBSITE_MARKERS = [
  '展區', '展廳', '展館', '設施', '五虎亭', '亭', '閣', '觀景台', '遊客中心', '紀念碑', '塔',
  '牌樓', '廣場', '步道', '池', '橋', '樓', '殿', '堂', '門',
]
const COMPLEX_TYPES = new Set([
  'museum', 'art_gallery', 'aquarium', 'zoo', 'amusement_park', 'national_park', 'park',
  'tourist_attraction', 'historical_landmark', 'cultural_center',
])
const NON_ATTRACTION_TYPES = new Set([
  'restaurant', 'cafe', 'bakery', 'bar', 'food', 'meal_takeaway', 'meal_delivery',
])
const GENERIC_AREA_NAME_TOKENS = new Set([
  '仁武', '左營', '士林', '鼓山', '鹽埕', '信義', '大安', '中正', '板橋', '三重', '永和', '新莊',
  '桃園', '中壢', '斗六', '東勢', '埔里', '竹北', '竹東', '嘉義', '新竹', '台北', '臺北', '台中',
  '臺中', '台南', '臺南', '高雄', '雲林', '彰化', '花蓮', '台東', '臺東', '屏東', '苗栗', '宜蘭',
  '基隆', '南投', '澎湖', '台灣', '臺灣', '生活', '熱門', '高分', '景點', '地方', '文化', '藝文',
])
const GENERIC_ATTRACTION_WORDS = /國立|熱門|高分|知名|特色|在地|地方|景點|景區|風景區|博物館|博物院|美術館|展覽館|展覽|公園|園區|文化館|文化中心|生活館|藝術館|館|寺廟|古蹟/g

/** Assigns stable group IDs to parent attractions and nearby named sub-sites. */
export function groupAttractionPlaces<T extends AttractionPlaceSignal>(
  places: readonly T[],
): Array<GroupedAttractionPlace<T>> {
  const parents = places.map((_place, index) => index)
  const find = (index: number): number => {
    if (parents[index] !== index) parents[index] = find(parents[index])
    return parents[index]
  }
  const union = (left: number, right: number) => {
    const leftRoot = find(left)
    const rightRoot = find(right)
    if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot
  }

  for (let left = 0; left < places.length; left++) {
    for (let right = left + 1; right < places.length; right++) {
      if (areSameAttractionComplex(places[left], places[right])) union(left, right)
    }
  }

  const roots = new Map<number, string>()
  return places.map((place, index) => {
    const root = find(index)
    let venueGroupId = roots.get(root)
    if (!venueGroupId) {
      const rootPlaceId = places[root]?.placeId || place.placeId || `candidate-${root}`
      venueGroupId = `venue:${rootPlaceId}`
      roots.set(root, venueGroupId)
    }
    return { ...place, venueGroupId }
  })
}

export function selectDistinctAttractionCandidates<T extends AttractionPlaceSignal>(
  places: readonly T[],
  alreadySelectedGroups: Set<string> = new Set(),
): T[] {
  const ordered = [...places].sort(compareAttractionRepresentative)
  const selectedGroups = new Set(alreadySelectedGroups)
  const selectedPlaceIds = new Set<string>()
  const result: T[] = []

  for (const place of ordered) {
    if (selectedPlaceIds.has(place.placeId)) continue
    const groupId = 'venueGroupId' in place && typeof place.venueGroupId === 'string'
      ? place.venueGroupId
      : null
    if (groupId && selectedGroups.has(groupId)) continue
    selectedPlaceIds.add(place.placeId)
    if (groupId) selectedGroups.add(groupId)
    result.push(place)
  }
  return result
}

export function removeRepeatedAttractionStops<T extends { placeId?: string }>(
  stops: readonly T[],
  places: readonly AttractionPlaceSignal[],
): T[] {
  const groupedPlaces = groupAttractionPlaces(places)
  const groupByPlaceId = new Map(groupedPlaces.map((place) => [place.placeId, place.venueGroupId]))
  const seenGroups = new Set<string>()
  const seenPlaceIds = new Set<string>()
  return stops.filter((stop) => {
    const placeId = stop.placeId?.trim()
    if (!placeId) return true
    if (seenPlaceIds.has(placeId)) return false
    seenPlaceIds.add(placeId)
    const groupId = groupByPlaceId.get(placeId)
    if (!groupId) return true
    if (seenGroups.has(groupId)) return false
    seenGroups.add(groupId)
    return true
  })
}

/** Replace an in-plan parent/sub-site repeat with a nearby candidate of the same broad role. */
export function repairRepeatedAttractionStops<
  TStop extends { placeId?: string; type?: string; lat?: number; lng?: number },
  TCandidate extends AttractionPlaceSignal,
>(
  stops: readonly TStop[],
  places: readonly TCandidate[],
  replace: (stop: TStop, candidate: TCandidate) => TStop,
  isReplacementAllowed: (stop: TStop, candidate: TCandidate, index: number) => boolean = () => true,
): TStop[] {
  const groupedPlaces = groupAttractionPlaces(places)
  const candidateByPlaceId = new Map(groupedPlaces.map((place) => [place.placeId, place]))
  const seenGroups = new Set<string>()
  const usedPlaceIds = new Set<string>()
  const result: TStop[] = []

  for (const [index, stop] of stops.entries()) {
    const original = stop.placeId ? candidateByPlaceId.get(stop.placeId) : undefined
    const groupId = original?.venueGroupId
    if (!groupId || !seenGroups.has(groupId)) {
      result.push(stop)
      if (stop.placeId) usedPlaceIds.add(stop.placeId)
      if (groupId) seenGroups.add(groupId)
      continue
    }

    const replacement = groupedPlaces
      .filter((candidate) => candidate.placeId !== stop.placeId &&
        !usedPlaceIds.has(candidate.placeId) && !seenGroups.has(candidate.venueGroupId) &&
        (stop.type === 'food' ? candidate.role === 'food' : candidate.role !== 'food' && candidate.role !== 'short_visit') &&
        isNearbyReplacement(original, candidate) && isReplacementAllowed(stop, candidate, index))
      .sort(compareAttractionRepresentative)[0]

    if (!replacement) continue
    const nextStop = replace(stop, replacement)
    result.push(nextStop)
    usedPlaceIds.add(replacement.placeId)
    seenGroups.add(replacement.venueGroupId)
  }
  return result
}

function areSameAttractionComplex(left: AttractionPlaceSignal, right: AttractionPlaceSignal) {
  if (left.placeId === right.placeId || isFoodPlace(left) || isFoodPlace(right)) return false
  const distance = getDistanceKm(left, right)
  const sameAddress = normalizeAddress(left.address) !== '' &&
    normalizeAddress(left.address) === normalizeAddress(right.address)
  if (distance === null && !sameAddress) return false
  const leftName = normalizeVenueName(left.name)
  const rightName = normalizeVenueName(right.name)
  const distinctiveNameOverlap = hasDistinctiveNameOverlap(leftName, rightName)
  // In Google results an address can be a whole street or district. If coordinates
  // are missing, require the names themselves to identify the same attraction.
  if (distance === null && !distinctiveNameOverlap) return false
  if (distance !== null && distance > 1.2) return false

  const relatedName = distinctiveNameOverlap &&
    (hasComplexEvidence(left) || hasSubsiteEvidence(left) || hasComplexEvidence(right) || hasSubsiteEvidence(right))
  const parentAndSubsite =
    (hasComplexEvidence(left) && hasSubsiteEvidence(right)) ||
    (hasComplexEvidence(right) && hasSubsiteEvidence(left))
  return relatedName || (distance !== null && parentAndSubsite)
}

function isFoodPlace(place: AttractionPlaceSignal) {
  return place.role === 'food' || (place.types ?? []).some((type) => NON_ATTRACTION_TYPES.has(type))
}

function hasComplexEvidence(place: AttractionPlaceSignal) {
  const name = normalizeVenueName(place.name)
  return COMPLEX_MARKERS.some((marker) => name.includes(normalizeVenueName(marker))) ||
    (place.types ?? []).some((type) => COMPLEX_TYPES.has(type))
}

function hasSubsiteEvidence(place: AttractionPlaceSignal) {
  const name = normalizeVenueName(place.name)
  return SUBSITE_MARKERS.some((marker) => name.includes(normalizeVenueName(marker)))
}

function hasDistinctiveNameOverlap(left: string, right: string) {
  const distinctiveLeft = left.replace(GENERIC_ATTRACTION_WORDS, '')
  const distinctiveRight = right.replace(GENERIC_ATTRACTION_WORDS, '')
  const shorter = distinctiveLeft.length <= distinctiveRight.length ? distinctiveLeft : distinctiveRight
  const longer = distinctiveLeft.length <= distinctiveRight.length ? distinctiveRight : distinctiveLeft
  if (!shorter || !longer) return false
  if (shorter.length >= 4 && longer.includes(shorter)) return true
  for (let length = Math.min(shorter.length, 8); length >= 2; length--) {
    for (let index = 0; index <= shorter.length - length; index++) {
      const piece = shorter.slice(index, index + length)
      if (GENERIC_AREA_NAME_TOKENS.has(piece)) continue
      if (longer.includes(piece) && /[\u4e00-\u9fff]{2,}|[a-z0-9]{4,}/i.test(piece)) return true
    }
  }
  return false
}

function getDistanceKm(left: AttractionPlaceSignal, right: AttractionPlaceSignal) {
  if (![left.lat, left.lng, right.lat, right.lng].every((value) => typeof value === 'number' && Number.isFinite(value))) return null
  const radians = (value: number) => (value * Math.PI) / 180
  const dLat = radians((right.lat as number) - (left.lat as number))
  const dLng = radians((right.lng as number) - (left.lng as number))
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(left.lat as number)) * Math.cos(radians(right.lat as number)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function isNearbyReplacement(original: AttractionPlaceSignal | undefined, candidate: AttractionPlaceSignal) {
  if (!original) return typeof candidate.distanceKm !== 'number' || candidate.distanceKm <= 5
  const distance = getDistanceKm(original, candidate)
  return distance === null ? typeof candidate.distanceKm !== 'number' || candidate.distanceKm <= 5 : distance <= 5
}

function normalizeVenueName(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase('zh-TW').replace(/[\s\p{P}\p{S}]/gu, '')
}

function normalizeAddress(value = '') {
  return normalizeVenueName(value).replace(/[0-9０-９]/g, '')
}

function compareAttractionRepresentative(left: AttractionPlaceSignal, right: AttractionPlaceSignal) {
  for (const flag of ['isRequiredStartPlace', 'isRequiredPersonalPlace'] as const) {
    const priority = Number(Boolean(right[flag])) - Number(Boolean(left[flag]))
    if (priority) return priority
  }
  const parentPriority = Number(hasComplexEvidence(right) && !hasSubsiteEvidence(right)) -
    Number(hasComplexEvidence(left) && !hasSubsiteEvidence(left))
  if (parentPriority) return parentPriority
  const scoreDelta = (right.score ?? 0) - (left.score ?? 0)
  if (scoreDelta) return scoreDelta
  const reviewDelta = (right.reviewCount ?? 0) - (left.reviewCount ?? 0)
  if (reviewDelta) return reviewDelta
  return left.placeId.localeCompare(right.placeId)
}
