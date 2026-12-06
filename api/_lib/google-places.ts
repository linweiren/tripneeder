/// <reference types="node" />
import { recordCoverageSearch, type SearchObservation } from './trip-coverage-v2.js'
import { rankPlacesByDistance } from './personal-place-ranking.js'
import { groupAttractionPlaces, selectDistinctAttractionCandidates } from './attraction-groups.js'
import { MAX_PERSONAL_PLACES_PER_GENERATION, MAX_SAVED_PLACE_IDS } from './personal-place-ids.js'
import { prioritizePersonalDetails, rememberPersonalPlaceDistrict, taiwanDistrictKey } from './personal-place-district.js'

import https from 'node:https'
import { observeGoogleEvidenceCall, recordEvidenceCache } from './trip-acceptance-evidence.js'
import type { TripPlan, Stop, TripInput } from '../../src/types/trip.js'
import type { GenerateTripPlansRequest, Persona } from '../../src/services/ai/types.js'
import type { PreferenceProfile } from '../../src/services/personalization/preferenceProfile.js'
import { getMealSuitability } from '../../src/services/ai/mealSuitability.js'
import { CANDIDATE_TYPES_PROMPT_GUIDANCE, getCandidateTypesPromptEvidence } from './candidate-types-prompt-evidence.js'
import { resolveCandidateRankingContext, type CandidateRankingContext } from './candidate-ranking-context.js'
import { getRequiredMealWindows } from './trip-planning-rules.js'
import {
  getPersonalizedCandidateScore,
  type PersonalizationCandidateBoost,
} from './personalization-candidate-boost.js'

const GOOGLE_PLACES_API_KEY = process.env.GOOGLE_PLACES_API_KEY
const SEARCH_TEXT_URL = 'https://places.googleapis.com/v1/places:searchText'
const PLACE_DETAILS_URL = 'https://places.googleapis.com/v1/places'
export const FIRST_STOP_MAX_DISTANCE_KM = 2
const MAIN_CANDIDATE_MAX_DISTANCE_KM = 5
const BACKUP_CANDIDATE_MAX_DISTANCE_KM = 10
const MIN_MAIN_CANDIDATES = 18
const MIN_FIRST_STOP_CANDIDATES = 4
const MIN_FOOD_CANDIDATES = 6
const MIN_ACTIVITY_CANDIDATES = 12
const MIN_INDOOR_CANDIDATES = 8
const MAX_GAP_SEARCH_QUERIES = 6
const PROMPT_NEAR_CANDIDATE_LIMIT = 12
const PROMPT_FOOD_CANDIDATE_LIMIT = 12
const PROMPT_ACTIVITY_CANDIDATE_LIMIT = 18
const PROMPT_FOOD_CAFE_DESSERT_LIMIT = 7
const PROMPT_ACTIVITY_CAFE_DESSERT_LIMIT = 2
const PROMPT_LOCAL_CANDIDATE_MINIMUM = 2
const PROMPT_ACTIVITY_BUCKET_MINIMUM = 2
const MIN_PLACE_MATCH_SCORE = 0.6
const CLOSING_BUFFER_MINUTES = 30
const MIN_CANDIDATE_VISIT_MINUTES = 40
const MIN_FOOD_CANDIDATE_VISIT_MINUTES = 45
const EARLY_MORNING_ACTIVE_START_MINUTES = 6 * 60
const MIN_EARLY_MORNING_ACTIVE_WINDOW_MINUTES = MIN_CANDIDATE_VISIT_MINUTES * 2 + 18
const TRUSTED_INDOOR_PLACE_TYPES = new Set([
  'museum',
  'art_gallery',
  'shopping_mall',
  'department_store',
  'book_store',
  'movie_theater',
  'aquarium',
  'cafe',
  'restaurant',
])
const OUTDOOR_PLACE_TYPES = new Set([
  'outdoor',
  'park',
  'natural_feature',
  'amusement_park',
  'campground',
  'rv_park',
  'hiking_area',
  'beach',
  'marina',
  'zoo',
])
const PLACES_FIELD_MASK =
  'id,displayName,formattedAddress,location,rating,userRatingCount,types,businessStatus,googleMapsUri,currentOpeningHours,regularOpeningHours,utcOffsetMinutes'

const placeDetailsCache = new Map<string, GooglePlace | null>()

type GoogleOpeningHoursPoint = {
  date?: {
    year?: number
    month?: number
    day?: number
  }
  day?: number
  hour?: number
  minute?: number
}

type GoogleOpeningHoursPeriod = {
  open?: GoogleOpeningHoursPoint
  close?: GoogleOpeningHoursPoint
}

type GoogleOpeningHours = {
  periods?: GoogleOpeningHoursPeriod[]
  weekdayDescriptions?: string[]
  openNow?: boolean
}

interface GooglePlace {
  id: string
  displayName: {
    text: string
    languageCode: string
  }
  formattedAddress: string
  types?: string[]
  rating?: number
  userRatingCount?: number
  businessStatus?: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY'
  googleMapsUri?: string
  currentOpeningHours?: GoogleOpeningHours
  regularOpeningHours?: GoogleOpeningHours
  utcOffsetMinutes?: number
  location?: {
    latitude: number
    longitude: number
  }
}

interface GooglePlacesResponse {
  places?: GooglePlace[]
}

export type PersonalLibraryPlace = {
  placeId: string
  name: string
  address: string
  types: string[]
  googleMapsUrl: string
  distanceMeters?: number | null
  latitude?: number
  longitude?: number
}

type GoogleGeocodeResponse = {
  status?: string
  results?: Array<{
    formatted_address: string
    address_components?: Array<{
      long_name?: string
      short_name?: string
      types?: string[]
    }>
    geometry?: {
      location?: {
        lat: number
        lng: number
      }
    }
  }>
}

export type VerifiedPlaceCandidate = {
  name: string
  address: string
  placeId: string
  googleMapsUrl: string
  distanceKm?: number
  rating?: number
  reviewCount?: number
  types?: string[]
  role?: 'food' | 'main_activity' | 'open_space' | 'shopping' | 'short_visit'
  foodSubtype?: 'cafe' | 'dessert' | 'restaurant' | 'snack'
  score?: number
  openingHours?: OpeningHoursMetadata
  openingHoursSummary?: string
  availabilitySlots?: string[]
  lat?: number
  lng?: number
  isPersonalPlace?: boolean
  isSameDistrictPersonalPlace?: boolean
  isRequiredPersonalPlace?: boolean
  isRequiredStartPlace?: boolean
  venueGroupId?: string
}

type OpeningWindow = {
  openAt: Date
  closeAt: Date
}

type OpeningHoursMetadata = {
  windows: OpeningWindow[]
  source: 'current' | 'regular'
  utcOffsetMinutes?: number
  isKnown: boolean
  isNeverOpen: boolean
}

type CandidateGaps = {
  needsFirstStop: boolean
  needsFood: boolean
  needsMainActivity: boolean
  needsIndoor: boolean
  needsEvening: boolean
}

export type NearbyPlaceCandidates = {
  firstStopCandidates: VerifiedPlaceCandidate[]
  otherCandidates: VerifiedPlaceCandidate[]
  allCandidates: VerifiedPlaceCandidate[]
  requiredStartPlaceId?: string
  requiredStartPlaceName?: string
  unavailableStartPlaceName?: string
}

export type CandidatePersonalizationDebug = {
  baseScore: number
  boost: number
  finalScore: number
  matchedSignals: string[]
}

export type CandidateDebugPlace = {
  name: string
  placeId: string | null
  types: string[]
  role: VerifiedPlaceCandidate['role'] | null
  score: number | null
  distanceKm: number | null
  rating: number | null
  reviewCount: number | null
  openingHoursKnown: boolean
  availabilitySlotCount: number
  availabilitySlots: string[]
  excluded: boolean
  exclusionReason: string | null
  firstStopRejectionReason: string | null
  personalization?: CandidatePersonalizationDebug | null
}

export type CandidatePersonalizationOptions = {
  preferenceProfile?: PreferenceProfile | null
  personalPlaceIds?: string[]
  requiredPersonalPlaceIds?: string[]
  startPlaceQuery?: string
  /** Filled by the server-side Places lookup and carried through candidate filtering. */
  requiredStartPlaceId?: string
  requiredStartPlaceName?: string
}

export type CandidateSearchQueryPlanDebug = {
  phase: 'initial' | 'gap'
  queries: string[]
  requestedQueryCount: number
  queryLimit: number | null
  truncated: boolean
}

export type CandidateSearchDebugSink = {
  recordQueryPlan: (plan: CandidateSearchQueryPlanDebug) => void
  recordQueryResult: (result: {
    phase: 'initial' | 'gap'
    query: string
    rawPlaceCount: number
  }) => void
  recordCandidatePool: (snapshot: {
    rawCandidateCount: number
    usableCandidateCount: number
    candidates: CandidateDebugPlace[]
  }) => void
}

export type PromptCandidateSelection = {
  nearStops: VerifiedPlaceCandidate[]
  foodStops: VerifiedPlaceCandidate[]
  mainStops: VerifiedPlaceCandidate[]
  fallbackStops: VerifiedPlaceCandidate[]
  personalStops: VerifiedPlaceCandidate[]
  promptCandidates: VerifiedPlaceCandidate[]
}

export type PlacesValidationIssue =
  | 'not_found'
  | 'low_similarity'
  | 'generic_name'
  | 'first_stop_too_far'
  | 'closed'
  | 'unknown_opening_hours'
  | 'outside_opening_hours'
  | 'maps_uri_missing'

export interface PlacesValidationResult {
  validatedPlan: TripPlan
  invalidCount: number
  firstStopInvalid: boolean
  validationPerformed: boolean
  issues: Array<{
    stopId: string
    stopName: string
    reason: PlacesValidationIssue
    distanceKm?: number
    arrivalTime?: string
    leaveTime?: string
    openingWindows?: string[]
  }>
}

export type OpeningHoursValidationIssue = {
  stopId: string
  stopName: string
  reason: 'unknown_opening_hours' | 'outside_opening_hours'
  arrivalTime?: string
  leaveTime?: string
  openingWindows?: string[]
}

export type OpeningHoursTimelineResolution = {
  startMinutes: number | null
  issues: OpeningHoursValidationIssue[]
}

type MinuteInterval = {
  start: number
  end: number
}

interface ValidationContext {
  bias?: { lat: number; lng: number }
  enforceFirstStopDistance: boolean
  input?: TripInput
}

function buildSearchQuery(input: TripInput, persona?: Persona): string {
  const city = input.location.name || ''
  const categoryMap: Record<string, string> = {
    date: 'romantic dating spots cafes restaurants',
    relax: 'peaceful parks spas teahouses',
    explore: 'sightseeing attractions museums landmarks',
    food: 'top rated restaurants local snacks famous food',
    outdoor: 'nature parks scenic views outdoor activities',
    indoor: 'museums malls art galleries indoor attractions',
    solo: 'bookstores quiet cafes solo friendly spots',
  }

  const tagMap: Record<string, string> = {
    not_too_tired: 'relaxing',
    indoor_first: 'indoor',
    hidden_gems: 'local favorites unique',
    short_distance: 'nearby',
    food_first: 'gourmet',
    photo_first: 'scenic photo spots',
    no_full_meals: 'light food drinks snacks',
  }

  const personaQuery = !input.category && persona?.companion ? persona.companion : ''
  const baseQuery =
    (input.category ? categoryMap[input.category] : undefined) ||
    [personaQuery, 'attractions'].filter(Boolean).join(' ')
  const tagQuery = input.tags.map((tag) => tagMap[tag]).filter(Boolean).join(' ')

  return `${city} ${baseQuery} ${tagQuery}`.trim()
}

export async function getNearbyRecommendations(request: GenerateTripPlansRequest): Promise<string> {
  return formatNearbyRecommendations(await getNearbyPlaceCandidates(request))
}

export async function getNearbyPlaceCandidates(
  request: GenerateTripPlansRequest,
  debugSink?: CandidateSearchDebugSink,
  options: CandidatePersonalizationOptions = {},
): Promise<NearbyPlaceCandidates> {
  const observations: SearchObservation[] = []
  const pool = await getNearbyPlaceCandidatesCore(request, debugSink, options, observations)
  recordCoverageSearch(pool, observations)
  if (options.requiredStartPlaceId &&
    !pool.firstStopCandidates.some(candidate => candidate.placeId === options.requiredStartPlaceId)) {
    const excludedId = options.requiredStartPlaceId
    return {
      ...pool,
      firstStopCandidates: pool.firstStopCandidates.filter(candidate => candidate.placeId !== excludedId),
      otherCandidates: pool.otherCandidates.filter(candidate => candidate.placeId !== excludedId),
      allCandidates: pool.allCandidates.filter(candidate => candidate.placeId !== excludedId),
      requiredStartPlaceId: undefined,
      requiredStartPlaceName: undefined,
      unavailableStartPlaceName: options.requiredStartPlaceName,
    }
  }
  return options.requiredStartPlaceId
    ? { ...pool, requiredStartPlaceId: options.requiredStartPlaceId,
        requiredStartPlaceName: options.requiredStartPlaceName }
    : pool
}

export async function searchPersonalLibraryPlaces(query: string, origin?: { lat: number; lng: number }): Promise<PersonalLibraryPlace[]> {
  const cleanQuery = query.trim().slice(0, 160)
  if (!cleanQuery || !GOOGLE_PLACES_API_KEY) return []
  const places = await searchPlaces(cleanQuery, {
    bias: origin,
    maxResultCount: origin ? 20 : 10,
    cacheResults: false,
    rankByDistance: Boolean(origin),
  })
  const rankedPlaces = origin
    ? rankPlacesByDistance(places, { latitude: origin.lat, longitude: origin.lng }, (place) => place.location)
    : places.map((place, index) => ({ place, index, distanceMeters: null }))
  const seen = new Set<string>()
  return rankedPlaces.flatMap(({ place, distanceMeters }) => {
    const placeId = typeof place.id === 'string' ? place.id.trim() : ''
    const name = typeof place.displayName?.text === 'string' ? place.displayName.text.trim() : ''
    if (!placeId || placeId.length > 300 || !name || name.length > 160 || seen.has(placeId)) return []
    seen.add(placeId)
    const address = typeof place.formattedAddress === 'string' ? place.formattedAddress.slice(0, 500) : ''
    rememberPersonalPlaceDistrict(placeId, address)
    return [{
      placeId,
      name,
      address,
      types: Array.isArray(place.types) ? place.types.filter((type): type is string => typeof type === 'string').slice(0, 20) : [],
      googleMapsUrl: buildPersonalPlaceMapsUrl(placeId, address || name),
      distanceMeters,
      latitude: place.location?.latitude,
      longitude: place.location?.longitude,
    }]
  }).slice(0, 10)
}

export async function refreshPersonalLibraryPlaces(placeIds: string[]): Promise<PersonalLibraryPlace[]> {
  const uniquePlaceIds = [...new Set(placeIds.map((placeId) => placeId.trim()).filter(Boolean))].slice(0, 20)
  const places: Array<GooglePlace | null> = []
  for (let index = 0; index < uniquePlaceIds.length; index += 10) {
    const batch = await Promise.allSettled(uniquePlaceIds.slice(index, index + 10)
      .map((placeId) => getPlaceById(placeId, { cacheResults: false })))
    places.push(...batch.map(result => result.status === 'fulfilled' ? result.value : null))
  }
  return places.flatMap((place) => {
    const placeId = typeof place?.id === 'string' ? place.id.trim() : ''
    const name = typeof place?.displayName?.text === 'string' ? place.displayName.text.trim() : ''
    if (!place || !placeId || !name || name.length > 160) return []
    const address = typeof place.formattedAddress === 'string' ? place.formattedAddress.slice(0, 500) : ''
    rememberPersonalPlaceDistrict(placeId, address)
    return [{
      placeId,
      name,
      address,
      types: Array.isArray(place.types) ? place.types.filter((type): type is string => typeof type === 'string').slice(0, 20) : [],
      googleMapsUrl: buildPersonalPlaceMapsUrl(placeId, address || name),
      latitude: place.location?.latitude,
      longitude: place.location?.longitude,
    }]
  })
}

/** Resolve routing coordinates from the displayed venue, not stale saved coordinates. */
export async function refreshRouteStopCoordinates(stops: Stop[]): Promise<Stop[]> {
  const verified: Stop[] = []
  for (let index = 0; index < stops.length; index += 10) {
    const batch = await Promise.all(stops.slice(index, index + 10).map(async stop => {
      if (stop.placeId?.trim()) {
        const place = await getPlaceById(stop.placeId, { cacheResults: false }).catch(() => null)
        if (!place || place.id !== stop.placeId || !place.displayName?.text ||
          scorePlaceMatch(stop.name, stop.address ?? '', place) < MIN_PLACE_MATCH_SCORE ||
          !place.location || !Number.isFinite(place.location.latitude) || !Number.isFinite(place.location.longitude) ||
          Math.abs(place.location.latitude) > 90 || Math.abs(place.location.longitude) > 180) {
          throw new Error(`無法確認「${stop.name}」的地點座標，請重新選擇地點後再試。`)
        }
        return { ...stop, lat: place.location.latitude, lng: place.location.longitude }
      }
      const location = stop.address?.trim() ? await resolveLocation(stop.address) : null
      if (!location) throw new Error(`無法確認「${stop.name}」的地點座標，請重新選擇地點後再試。`)
      return { ...stop, lat: location.lat, lng: location.lng }
    }))
    verified.push(...batch)
  }
  return verified
}

export type RequiredPlaceAssessment = {
  placeId: string
  name: string
  lat?: number
  lng?: number
  reason?: string
}

/** Fresh provider data is required; saved IDs and browser labels are not proof of availability. */
export async function assessRequiredPersonalPlaces(placeIds: string[], input: TripInput): Promise<RequiredPlaceAssessment[]> {
  const results: RequiredPlaceAssessment[] = []
  const window = buildTripWindow(input)
  for (let index = 0; index < placeIds.length; index += 10) {
    const batch = await Promise.allSettled(placeIds.slice(index, index + 10)
      .map(placeId => getPlaceById(placeId, { cacheResults: false })))
    batch.forEach((result, offset) => {
      const placeId = placeIds[index + offset]
      const place = result.status === 'fulfilled' ? result.value : null
      const name = place?.displayName?.text?.trim() || `第 ${index + offset + 1} 個地點（名稱無法取得）`
      const lat = place?.location?.latitude
      const lng = place?.location?.longitude
      const position = typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat) <= 90 &&
        typeof lng === 'number' && Number.isFinite(lng) && Math.abs(lng) <= 180 ? { lat, lng } : {}
      let reason: string | undefined
      if (!place) reason = '無法取得地點資料'
      else if (!('lat' in position)) reason = '無法確認地點座標'
      else if (!isOperationalPlace(place)) reason = '地點目前未營業或狀態無法確認'
      else {
        const candidate = toVerifiedPlaceCandidate(place)
        const issue = candidate ? getCandidateExclusionReason(candidate, window) : 'unknown'
        if (issue === 'unknown_opening_hours') reason = '無法確認營業時間'
        else if (issue === 'never_open' || issue === 'no_opening_overlap') reason = '所選時段未營業'
        else if (issue) reason = '所選時段不足以安排停留'
      }
      results.push({ placeId, name, ...position, ...(reason ? { reason } : {}) })
    })
  }
  return results
}

function buildPersonalPlaceMapsUrl(placeId: string, queryText: string) {
  // Keep the address/name as the required Maps search query and retain the
  // Place ID for precise matching.
  const params = new URLSearchParams({ api: '1', query: queryText.trim().slice(0, 500) || placeId, query_place_id: placeId })
  return `https://www.google.com/maps/search/?${params.toString()}`
}

async function getNearbyPlaceCandidatesCore(
  request: GenerateTripPlansRequest,
  debugSink: CandidateSearchDebugSink | undefined,
  options: CandidatePersonalizationOptions,
  observations: SearchObservation[],
): Promise<NearbyPlaceCandidates> {
  if (!GOOGLE_PLACES_API_KEY) {
    observations.push({ stage: 'initial', query: '', radiusMeters: 0, status: 'unavailable', count: 0 })
    return { firstStopCandidates: [], otherCandidates: [], allCandidates: [] }
  }

  const input = request.input
  await ensureSearchableLocationName(input)
  const lat = input.location.lat
  const lng = input.location.lng
  const queryPlan = buildCandidateSearchQueryPlan(input, request.persona)
  const queries = queryPlan.queries
  const calls = { initial: 0, gap: 0, firstStop: 0, supplement: 0, personalDetails: 0, startPlace: 0 }
  const executedQueries = new Set<string>()
  let supplementDecision = 'not_considered'
  const queryKey = (query: string, radius: number) => JSON.stringify([query, lat, lng, radius])
  const searchCandidates = (query: string, radius: number, stage: keyof typeof calls) => {
    calls[stage]++
    executedQueries.add(queryKey(query, radius))
    return searchPlaces(query, {
      bias: lat && lng ? { lat, lng } : undefined,
      maxResultCount: 20,
      radiusMeters: radius,
      cacheResults: stage !== 'supplement',
      onOutcome: (status, count, placeIds) => observations.push({ stage, query, radiusMeters: radius, status, count, placeIds }),
    })
  }
  debugSink?.recordQueryPlan({ phase: 'initial', ...queryPlan })

  try {
    const personalPlaceIds = sanitizePersonalPlaceIds(options.personalPlaceIds)
    const savedPlaces = {
      ids: new Set(personalPlaceIds),
      district: taiwanDistrictKey(input.location.name) ?? taiwanDistrictKey(options.startPlaceQuery),
    }
    const requiredIds = sanitizePersonalPlaceIds(options.requiredPersonalPlaceIds)
    calls.startPlace = options.startPlaceQuery && isSpecificStartPlaceQuery(options.startPlaceQuery) ? 1 : 0
    const [results, requiredStartPlace] = await Promise.all([
      Promise.all(queries.map(async (textQuery) => {
        const queryPlaces = await searchCandidates(textQuery, MAIN_CANDIDATE_MAX_DISTANCE_KM * 1000, 'initial')
        debugSink?.recordQueryResult({ phase: 'initial', query: textQuery, rawPlaceCount: queryPlaces.length })
        return queryPlaces
      })),
      calls.startPlace ? findSpecificStartPlace(options.startPlaceQuery!, { lat: lat!, lng: lng! }) : Promise.resolve(null),
    ])
    const initialPlaces = dedupePlaces(results.flat())
    const initialPlaceIds = new Set(initialPlaces.map(place => place.id))
    const missingRequired = requiredIds.filter(placeId => !initialPlaceIds.has(placeId) && placeId !== requiredStartPlace?.id)
    const missingPersonalPlaceIds = [...missingRequired, ...prioritizePersonalDetails(
      personalPlaceIds.filter(placeId => !requiredIds.includes(placeId) && !initialPlaceIds.has(placeId) && placeId !== requiredStartPlace?.id),
      savedPlaces.district,
    ).slice(0, MAX_PERSONAL_PLACES_PER_GENERATION)]
    calls.personalDetails = missingPersonalPlaceIds.length
    const personalPlaces = await getPersonalGooglePlaces(missingPersonalPlaceIds, lat, lng, new Set(requiredIds))
    if (requiredStartPlace) {
      options.requiredStartPlaceId = requiredStartPlace.id
      options.requiredStartPlaceName = requiredStartPlace.displayName.text
    }
    let places = dedupePlaces([
      ...initialPlaces,
      ...personalPlaces,
      ...(requiredStartPlace ? [requiredStartPlace] : []),
    ])

    if (places.length === 0) {
      supplementDecision = 'empty_baseline'
      return { firstStopCandidates: [], otherCandidates: [], allCandidates: [] }
    }

    const tripWindow = buildTripWindow(input)
    let candidates = prepareCandidates(places, input, tripWindow, lat, lng, debugSink, options, savedPlaces)
    const candidateGaps = getCandidateGaps(candidates, input)
    const gapQueries = buildCandidateGapSearchQueries(input, request.persona, candidateGaps)

    if (gapQueries.length > 0) {
      debugSink?.recordQueryPlan({
        phase: 'gap',
        queries: gapQueries,
        requestedQueryCount: gapQueries.length,
        queryLimit: null,
        truncated: false,
      })
      const knownPlaceIds = new Set(places.map((place) => place.id).filter(Boolean))
      const gapResults = await Promise.all(
        gapQueries.map(async (textQuery) => {
          const queryPlaces = await searchCandidates(textQuery, BACKUP_CANDIDATE_MAX_DISTANCE_KM * 1000, 'gap')
          debugSink?.recordQueryResult({
            phase: 'gap',
            query: textQuery,
            rawPlaceCount: queryPlaces.length,
          })
          return queryPlaces
        }),
      )
      const newPlaces = dedupePlaces(gapResults.flat()).filter(
        (place) => place.id && !knownPlaceIds.has(place.id),
      )

      if (newPlaces.length > 0) {
        places = dedupePlaces([...places, ...newPlaces])
        candidates = prepareCandidates(places, input, tripWindow, lat, lng, debugSink, options, savedPlaces)
      }
    }

    if (getFirstStopCandidates(candidates, input).length === 0) {
      const firstStopGapQueries = buildFirstStopGapSearchQueries(input, request.persona)

      if (firstStopGapQueries.length > 0) {
        debugSink?.recordQueryPlan({
          phase: 'gap',
          queries: firstStopGapQueries,
          requestedQueryCount: firstStopGapQueries.length,
          queryLimit: null,
          truncated: false,
        })
        const knownPlaceIds = new Set(places.map((place) => place.id).filter(Boolean))
        const firstStopGapResults = await Promise.all(
          firstStopGapQueries.map(async (textQuery) => {
            const queryPlaces = await searchCandidates(textQuery, FIRST_STOP_MAX_DISTANCE_KM * 1000, 'firstStop')
            debugSink?.recordQueryResult({
              phase: 'gap',
              query: textQuery,
              rawPlaceCount: queryPlaces.length,
            })
            return queryPlaces
          }),
        )
        const firstStopGapPlaces = dedupePlaces(firstStopGapResults.flat())
          .filter((place) => place.id && !knownPlaceIds.has(place.id))
          .filter((place) => isPlaceWithinFirstStopDistance(place, lat, lng))

        if (firstStopGapPlaces.length > 0) {
          places = dedupePlaces([...places, ...firstStopGapPlaces])
          candidates = prepareCandidates(places, input, tripWindow, lat, lng, debugSink, options, savedPlaces)
        }
      }
    }

    logCandidatePoolSummary(input, candidates, candidateGaps, gapQueries.length)

    const baseline = buildNearbyCandidatePools(candidates, input, options)
    const decision = getCandidateSupplementPlan(baseline, input)
    supplementDecision = decision.reason
    if (!decision.plan) return baseline
    const plan = decision.plan
    const query = plan.theme === 'culture'
      ? buildSearchQuery(input, request.persona).replace(`${input.location.name} attractions`.trim(),
        `${input.location.name} 博物館 美術館 museum art gallery`.trim())
      : plan.theme === 'coffee' ? '咖啡廳 cafe' : '公園 步道 park trail'
    const radius = MAIN_CANDIDATE_MAX_DISTANCE_KM * 1000
    if (executedQueries.has(queryKey(query, radius))) {
      supplementDecision = 'query_already_executed'
      return baseline
    }

    // The legacy initial/gap/first-stop flow is complete. Only this optional
    // request may fail independently; it never starts another supplement/repair.
    try {
      debugSink?.recordQueryPlan({ phase: 'gap', queries: [query], requestedQueryCount: 1, queryLimit: 1, truncated: false })
      const raw = await searchCandidates(query, radius, 'supplement')
      debugSink?.recordQueryResult({ phase: 'gap', query, rawPlaceCount: raw.length })
      const knownIds = new Set(places.map(place => place.id))
      const added = dedupePlaces(raw).filter(place => !knownIds.has(place.id))
      if (!added.length) {
        supplementDecision = 'no_new_candidates'
        return baseline
      }
      let snapshot: Parameters<CandidateSearchDebugSink['recordCandidatePool']>[0] | undefined
      const proposed = prepareCandidates([...places, ...added], input, tripWindow, lat, lng, {
        recordQueryPlan() {}, recordQueryResult() {}, recordCandidatePool(value) { snapshot = value },
      }, options, savedPlaces)
      const supplemented = buildNearbyCandidatePools(proposed, input, options)
      if (!isCandidateSupplementImprovement(baseline, supplemented, plan, input)) {
        supplementDecision = 'shortlist_not_improved_or_protected_candidates_lost'
        return baseline
      }
      const acceptedIds = new Set(supplemented.allCandidates.map(candidate => candidate.placeId))
      added.forEach(place => { if (acceptedIds.has(place.id)) placeDetailsCache.set(place.id, place) })
      if (snapshot) debugSink?.recordCandidatePool(snapshot)
      supplementDecision = 'accepted'
      return supplemented
    } catch (error) {
      supplementDecision = 'supplement_failed'
      console.warn('Optional candidate supplement failed:', error)
      return baseline
    }
  } catch (error) {
    supplementDecision = 'legacy_search_failed'
    console.error('Failed to get nearby recommendations:', error)
    return { firstStopCandidates: [], otherCandidates: [], allCandidates: [] }
  } finally {
    console.info('[candidate-search-cost]', { ...calls,
      legacyTotal: calls.initial + calls.gap + calls.firstStop,
      total: calls.initial + calls.gap + calls.firstStop + calls.supplement + calls.personalDetails + calls.startPlace,
      supplementDecision })
  }
}

function buildNearbyCandidatePools(
  candidates: VerifiedPlaceCandidate[],
  input: TripInput,
  options: CandidatePersonalizationOptions = {},
): NearbyPlaceCandidates {
  const groupedCandidates = groupAttractionPlaces(candidates)
  const firstStopCandidates = getFirstStopCandidates(groupedCandidates, input)
  const mainCandidates = groupedCandidates.filter(
    (candidate) =>
      typeof candidate.distanceKm !== 'number' ||
      candidate.distanceKm <= MAIN_CANDIDATE_MAX_DISTANCE_KM,
  )
  const backupCandidates = groupedCandidates.filter(
    (candidate) =>
      typeof candidate.distanceKm !== 'number' ||
      candidate.distanceKm <= BACKUP_CANDIDATE_MAX_DISTANCE_KM,
  )
  const otherCandidates = mainCandidates.length < MIN_MAIN_CANDIDATES ? backupCandidates :
    backupCandidates.filter(candidate => candidate.isSameDistrictPersonalPlace ||
      typeof candidate.distanceKm !== 'number' || candidate.distanceKm <= MAIN_CANDIDATE_MAX_DISTANCE_KM)
  for (const candidate of groupedCandidates) {
    if (candidate.isRequiredPersonalPlace && !otherCandidates.some(item => item.placeId === candidate.placeId)) otherCandidates.push(candidate)
  }

  return {
    firstStopCandidates,
    otherCandidates,
    allCandidates: groupedCandidates,
    ...(options.requiredStartPlaceId ? {
      requiredStartPlaceId: options.requiredStartPlaceId,
      requiredStartPlaceName: options.requiredStartPlaceName,
    } : {}),
  }
}

function sanitizePersonalPlaceIds(values: unknown) {
  if (!Array.isArray(values)) return []
  const seen = new Set<string>()
  return values.flatMap((value) => {
    if (typeof value !== 'string' || value.length < 5 || value.length > 300 ||
      value.trim() !== value || /[\s,()]/.test(value) || hasControlCharacters(value) || seen.has(value)) return []
    seen.add(value)
    return [value]
  }).slice(0, MAX_SAVED_PLACE_IDS)
}

function hasControlCharacters(value: string) {
  return [...value].some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127
  })
}

async function getPersonalGooglePlaces(placeIds: string[], lat?: number, lng?: number, requiredIds = new Set<string>()) {
  if (typeof lat !== 'number' || typeof lng !== 'number' || placeIds.length === 0) return []
  const results: PromiseSettledResult<GooglePlace | null>[] = []
  for (let index = 0; index < placeIds.length; index += 10) {
    results.push(...await Promise.allSettled(
      placeIds.slice(index, index + 10).map((placeId) => getPlaceById(placeId, { cacheResults: false })),
    ))
  }
  return results.flatMap((result) => {
    if (result.status !== 'fulfilled' || !result.value?.location || !result.value.id) return []
    const place = result.value
    rememberPersonalPlaceDistrict(place.id, place.formattedAddress)
    const location = place.location
    if (!location) return []
    const distanceKm = calculateDistance(lat, lng, location.latitude, location.longitude)
    return requiredIds.has(place.id) || distanceKm <= BACKUP_CANDIDATE_MAX_DISTANCE_KM ? [place] : []
  })
}

const NON_VENUE_START_TYPES = new Set([
  'street_address', 'route', 'intersection', 'locality', 'sublocality', 'administrative_area_level_1',
  'administrative_area_level_2', 'administrative_area_level_3', 'country', 'postal_code', 'geocode',
  'lodging', 'real_estate_agency', 'travel_agency', 'insurance_agency', 'bank', 'post_office',
])
const VENUE_START_TYPES = new Set([
  'restaurant', 'cafe', 'bakery', 'store', 'convenience_store', 'department_store', 'shopping_mall',
  'market', 'museum', 'art_gallery', 'tourist_attraction', 'amusement_park', 'aquarium', 'zoo',
  'park', 'historical_landmark', 'place_of_worship', 'stadium', 'movie_theater', 'library',
  'book_store', 'point_of_interest', 'establishment',
])

export function isSpecificStartPlaceQuery(query: string) {
  const value = query.normalize('NFKC').trim()
  if (value.length < 3 || /附近|周邊|周围|市中心|目前位置|我的位置/.test(value)) return false
  const hasVenueWord = /(店|餐廳|咖啡|博物館|博物院|美術館|夜市|市場|百貨|園區|遊樂園|水族館|動物園|古蹟|景區|景點|車站|機場|商場|寺|廟|館|亭|塔)/.test(value)
  if (!hasVenueWord && /(?:縣|市|區|鄉|鎮|村|里)$/.test(value)) return false
  if (!hasVenueWord && /(?:路|街|大道|巷|弄|段)\s*\d{0,5}\s*(?:號|巷|弄)?$/.test(value)) return false
  return true
}

async function findSpecificStartPlace(query: string, origin: { lat: number; lng: number }) {
  if (!isSpecificStartPlaceQuery(query)) return null
  try {
    const places = await searchPlaces(query, {
      bias: origin,
      maxResultCount: 8,
      radiusMeters: FIRST_STOP_MAX_DISTANCE_KM * 1000,
      cacheResults: false,
    })
    const matching = places
      .filter((place) => isSpecificStartPlaceMatch(query, place, origin))
      .sort((left, right) => {
        const scoreDelta = scorePlaceMatch(query, '', right) - scorePlaceMatch(query, '', left)
        if (scoreDelta) return scoreDelta
        const leftDistance = calculateDistance(origin.lat, origin.lng,
          left.location!.latitude, left.location!.longitude)
        const rightDistance = calculateDistance(origin.lat, origin.lng,
          right.location!.latitude, right.location!.longitude)
        return leftDistance - rightDistance
      })
    return matching[0] ?? null
  } catch (error) {
    console.warn('Specific start place lookup failed; continuing with the resolved origin.', error)
    return null
  }
}

export function isSpecificStartPlaceMatch(
  query: string,
  place: Pick<GooglePlace, 'id' | 'displayName' | 'formattedAddress' | 'types' | 'location'>,
  origin: { lat: number; lng: number },
) {
  const location = place.location
  if (!isSpecificStartPlaceQuery(query) || !place.id || !place.displayName?.text || !location) return false
  const types = place.types ?? []
  if (types.some((type) => NON_VENUE_START_TYPES.has(type))) return false
  if (!types.some((type) => VENUE_START_TYPES.has(type))) return false
  if (calculateDistance(origin.lat, origin.lng, location.latitude, location.longitude) > FIRST_STOP_MAX_DISTANCE_KM) return false
  const normalizedQuery = normalizeText(query)
  const normalizedName = normalizeText(place.displayName.text)
  const containsSpecificName = normalizedQuery.length >= 4 && normalizedName.includes(normalizedQuery)
  return containsSpecificName || scorePlaceMatch(query, '', place as GooglePlace) >= 0.72
}

type SearchSupplementTheme = CandidateRankingContext['themes'][number]
type CandidateSupplementPlan = { themes: SearchSupplementTheme[]; theme: SearchSupplementTheme; scoreFloor: number }

function getCandidateSupplementThemes(input: TripInput): SearchSupplementTheme[] {
  if (input.category !== 'other' || typeof input.location.lat !== 'number' || typeof input.location.lng !== 'number' ||
    !buildTripWindow(input) || tripOverlapsClockWindow(input, 0, 6 * 60) || tripOverlapsClockWindow(input, 21 * 60, 24 * 60)) return []
  const context = resolveCandidateRankingContext(input)
  if (context.customStatus !== 'recognized' || context.avoidCoffee) return []
  const mixed = context.themes.length === 2 && context.themes.includes('culture') && context.themes.includes('coffee')
  if (context.themes.length > 1 && !mixed) return []
  // Reuse recognised visit intent; a second cultural keyword gate can disagree
  // with the shared parser (for example, a cultural-sights and cafe request).
  if (context.themes.includes('culture')) return context.themes
  const text = (input.customCategory ?? '').normalize('NFKC').replace(/\s+/g, '')
  if (/不|別|避開|文化活動|戶外活動/.test(text)) return []
  if (context.themes.includes('coffee')) return /咖啡(?:廳|館|店)/.test(text) ? context.themes : []
  return context.themes.includes('outdoor') && /(公園|步道)/.test(text) && !input.tags.includes('indoor_first') ? context.themes : []
}

function matchesSearchSupplementTheme(candidate: VerifiedPlaceCandidate, theme: SearchSupplementTheme) {
  return theme === 'culture' ? hasConfirmedCulturalPrimaryPurpose(candidate)
    : theme === 'coffee' ? candidate.role === 'food' && candidate.foodSubtype === 'cafe' : isOutdoorPromptCandidate(candidate)
}

function isSearchActivity(candidate: VerifiedPlaceCandidate) {
  return ['main_activity', 'open_space', 'shopping'].includes(candidate.role ?? '')
}

function hasSupplementMealEvidence(candidates: VerifiedPlaceCandidate[], input: TripInput) {
  const window = buildTripWindow(input)
  if (!window) return false
  return getRequiredMealWindows(input).every(meal => candidates.some(candidate => candidate.role === 'food' &&
    getMealSuitability(candidate) === 'meal_likely' && candidate.openingHours &&
    isOpeningHoursUsableForArrivalRange(candidate.openingHours, Math.max(window.startMinutes, meal.start),
      Math.min(window.endMinutes, meal.end), MIN_FOOD_CANDIDATE_VISIT_MINUTES, Math.min(window.endMinutes, meal.end))))
}

function getCandidateSupplementPlan(pool: NearbyPlaceCandidates, input: TripInput): { reason: string; plan: CandidateSupplementPlan | null } {
  const skip = (reason: string) => ({ reason, plan: null })
  const themes = getCandidateSupplementThemes(input)
  if (!themes.length) return skip('unsupported_intent_or_time')
  const selection = getPromptCandidateSelection(pool)
  const activities = selection.promptCandidates.filter(isSearchActivity)
  const otherActivities = activities.filter(candidate => !themes.some(theme => matchesSearchSupplementTheme(candidate, theme)))
  const reference = otherActivities.length ? otherActivities : activities
  if (!reference.length) return skip('no_activity_quality_reference')
  // The grammar identifies a visit, not a desired venue count. One visible
  // option per theme, comparable to this shortlist's activities, is sufficient.
  const scoreFloor = Math.min(...reference.map(candidate => candidate.score ?? -Infinity))
  if (!Number.isFinite(scoreFloor)) return skip('no_activity_quality_reference')
  const theme = themes.find(value => !selection.promptCandidates.some(candidate =>
    matchesSearchSupplementTheme(candidate, value) && (candidate.score ?? -Infinity) >= scoreFloor))
  if (!theme) return skip('already_covered')
  if (Object.values(getCandidateGaps(pool.allCandidates, input)).some(Boolean) || !pool.firstStopCandidates.length ||
    !hasSupplementMealEvidence(selection.promptCandidates, input)) return skip('legacy_safety_gaps_remain')
  return { reason: 'needed', plan: { themes, theme, scoreFloor } }
}

function isCandidateSupplementImprovement(before: NearbyPlaceCandidates, after: NearbyPlaceCandidates,
  plan: CandidateSupplementPlan, input: TripInput) {
  const oldPrompt = getPromptCandidateSelection(before).promptCandidates
  const nextPrompt = getPromptCandidateSelection(after).promptCandidates
  const nextIds = new Set(nextPrompt.map(candidate => candidate.placeId))
  const nextFirst = new Set(after.firstStopCandidates.map(candidate => candidate.placeId))
  if (!before.firstStopCandidates.every(candidate => nextFirst.has(candidate.placeId))) return false
  const matched = (candidates: VerifiedPlaceCandidate[], theme: SearchSupplementTheme) => candidates.filter(candidate =>
    matchesSearchSupplementTheme(candidate, theme) && (candidate.score ?? -Infinity) >= plan.scoreFloor).length
  if (matched(nextPrompt, plan.theme) <= matched(oldPrompt, plan.theme) ||
    plan.themes.some(theme => matched(nextPrompt, theme) < matched(oldPrompt, theme))) return false
  const mealsRequired = getRequiredMealWindows(input).length > 0
  const protectedCandidates = oldPrompt.filter(candidate =>
    isSearchActivity(candidate) && !matchesSearchSupplementTheme(candidate, plan.theme) ||
    mealsRequired && candidate.role === 'food' && getMealSuitability(candidate) === 'meal_likely' ||
    input.tags.includes('food_first') && candidate.role === 'food')
  if (!protectedCandidates.every(candidate => nextIds.has(candidate.placeId))) return false
  const buckets = [isLocalLifestylePromptCandidate, isOutdoorPromptCandidate, isShoppingPromptCandidate,
    isIndoorCulturePromptCandidate, isNonCafeFoodCandidate, isCafeDessertCandidate]
  return hasSupplementMealEvidence(nextPrompt, input) && buckets.every(matches => !oldPrompt.some(matches) || nextPrompt.some(matches))
}

function prepareCandidates(
  places: GooglePlace[],
  input: TripInput,
  tripWindow: ReturnType<typeof buildTripWindow>,
  lat?: number,
  lng?: number,
  debugSink?: CandidateSearchDebugSink,
  options: CandidatePersonalizationOptions = {},
  savedPlaces?: { ids: Set<string>; district?: string },
) {
  const rankingContext = resolveCandidateRankingContext(input)
  const debugCandidates: CandidateDebugPlace[] = []
  const candidates = places.flatMap((place) => {
    const baseCandidate = toVerifiedPlaceCandidate(place, lat, lng)
    const isPersonalPlace = savedPlaces?.ids.has(place.id) ?? false
    const candidate = baseCandidate ? {
      ...baseCandidate,
      isPersonalPlace,
      isRequiredPersonalPlace: options.requiredPersonalPlaceIds?.includes(place.id) ?? false,
      ...(isPersonalPlace && savedPlaces?.district && typeof baseCandidate.distanceKm === 'number' &&
        baseCandidate.distanceKm <= BACKUP_CANDIDATE_MAX_DISTANCE_KM && taiwanDistrictKey(baseCandidate.address) === savedPlaces.district
        ? { isSameDistrictPersonalPlace: true } : {}),
      isRequiredStartPlace: place.id === options.requiredStartPlaceId,
    } : null
    if (!candidate) {
      debugCandidates.push(toExcludedDebugPlace(place, lat, lng))
      return []
    }

    const exclusionReason = getCandidateExclusionReason(candidate, tripWindow)
    if (exclusionReason) {
      debugCandidates.push(toCandidateDebugPlace(candidate, true, exclusionReason, tripWindow))
      return []
    }

    const scored = scoreCandidate(
      addAvailabilitySlots(candidate, tripWindow),
      input,
      options.preferenceProfile,
      rankingContext,
    )
    debugCandidates.push(
      toCandidateDebugPlace(
        scored.candidate,
        false,
        null,
        tripWindow,
        scored.personalization,
      ),
    )
    return [scored.candidate]
  }).sort(compareCandidates)

  debugSink?.recordCandidatePool({
    rawCandidateCount: places.length,
    usableCandidateCount: candidates.length,
    candidates: debugCandidates,
  })

  return candidates
}

function getCandidateExclusionReason(
  candidate: VerifiedPlaceCandidate,
  tripWindow: ReturnType<typeof buildTripWindow>,
) {
  if (isCandidateUsableDuringTrip(candidate, tripWindow)) return null
  if (!candidate.openingHours?.isKnown) return 'unknown_opening_hours'
  if (candidate.openingHours.isNeverOpen) return 'never_open'
  return getOpeningRangeExclusionReason(
    candidate.openingHours,
    tripWindow,
    getMinimumCandidateVisitMinutes(candidate),
  )
}

function toExcludedDebugPlace(
  place: GooglePlace,
  lat?: number,
  lng?: number,
): CandidateDebugPlace {
  const openingHours = buildOpeningHoursMetadata(place)
  const distanceKm =
    lat && lng && place.location
      ? calculateDistance(lat, lng, place.location.latitude, place.location.longitude)
      : null

  return {
    name: place.displayName?.text ?? '(missing display name)',
    placeId: place.id || null,
    types: place.types ?? [],
    role: inferCandidateRole(
      place.types ?? [],
      place.displayName?.text ?? '',
      place.formattedAddress ?? '',
    ),
    score: null,
    distanceKm,
    rating: place.rating ?? null,
    reviewCount: place.userRatingCount ?? null,
    openingHoursKnown: Boolean(openingHours?.isKnown),
    availabilitySlotCount: 0,
    availabilitySlots: [],
    excluded: true,
    exclusionReason: !place.id
      ? 'missing_place_id'
      : `business_status_${(place.businessStatus ?? 'unknown').toLocaleLowerCase()}`,
    firstStopRejectionReason: typeof distanceKm === 'number' && distanceKm > FIRST_STOP_MAX_DISTANCE_KM
      ? 'distance_over_2km'
      : null,
  }
}

function toCandidateDebugPlace(
  candidate: VerifiedPlaceCandidate,
  excluded: boolean,
  exclusionReason: string | null,
  tripWindow?: ReturnType<typeof buildTripWindow>,
  personalization?: CandidatePersonalizationDebug | null,
): CandidateDebugPlace {
  return {
    name: candidate.name,
    placeId: candidate.placeId,
    types: candidate.types ?? [],
    role: candidate.role ?? null,
    score: candidate.score ?? null,
    distanceKm: candidate.distanceKm ?? null,
    rating: candidate.rating ?? null,
    reviewCount: candidate.reviewCount ?? null,
    openingHoursKnown: Boolean(candidate.openingHours?.isKnown),
    availabilitySlotCount: candidate.availabilitySlots?.length ?? 0,
    availabilitySlots: candidate.availabilitySlots ?? [],
    excluded,
    exclusionReason,
    firstStopRejectionReason: getFirstStopRejectionReason(candidate, tripWindow),
    personalization: personalization ?? null,
  }
}

export async function resolveLocation(
  name: string,
): Promise<{ lat: number; lng: number; formattedName: string } | null> {
  if (!GOOGLE_PLACES_API_KEY || !name.trim()) return null
  const query = normalizeTaiwanLocationQuery(name)

  // 策略 1：使用 Geocoding API (對地標與模糊地址辨識度較高)
  try {
    const response = await googleFetch(
      `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&key=${GOOGLE_PLACES_API_KEY}&language=zh-TW&region=tw&components=country:TW`
    )
    const data = (await response.json()) as GoogleGeocodeResponse

    if (data.status === 'OK' && data.results?.[0]?.geometry?.location) {
      const result = data.results[0]
      if (!isTaiwanGeocodeResult(result)) {
        console.warn('[location-geocode-rejected]', {
          reason: 'non-taiwan-result',
          query,
          formattedAddress: result.formatted_address,
        })
        return null
      }
      const location = result.geometry!.location!
      return {
        lat: location.lat,
        lng: location.lng,
        formattedName: result.formatted_address,
      }
    }
  } catch (error) {
    console.error('Geocoding resolution failed:', error)
  }

  // 策略 2：回退到 Places API (若 Geocoding 沒抓到，嘗試 Places Text Search)
  try {
    const places = await searchPlaces(query, { maxResultCount: 3 })
    const taiwanPlaces = places.filter(isTaiwanPlace)
    if (places.length > 0 && taiwanPlaces.length === 0) {
      console.warn('[location-places-rejected]', {
        reason: 'non-taiwan-result',
        query,
        firstAddress: places[0]?.formattedAddress,
      })
      return null
    }
    const place = taiwanPlaces[0]

    if (place && place.location) {
      return {
        lat: place.location.latitude,
        lng: place.location.longitude,
        formattedName: place.displayName.text,
      }
    }
  } catch (error) {
    console.error('Places resolution failed:', error)
  }

  return null
}

async function ensureSearchableLocationName(input: TripInput) {
  if (input.location.name.trim()) return
  if (typeof input.location.lat !== 'number' || typeof input.location.lng !== 'number') return

  const resolvedName = await resolveLocationNameFromCoordinates(
    input.location.lat,
    input.location.lng,
  )
  if (resolvedName) {
    input.location.name = resolvedName
  }
}

export async function resolveLocationNameFromCoordinates(lat: number, lng: number) {
  if (!GOOGLE_PLACES_API_KEY) return null

  try {
    const response = await googleFetch(
      `https://maps.googleapis.com/maps/api/geocode/json?latlng=${encodeURIComponent(
        `${lat},${lng}`,
      )}&key=${GOOGLE_PLACES_API_KEY}&language=zh-TW&region=tw&result_type=administrative_area_level_3|administrative_area_level_2|locality|sublocality|political`,
    )
    const data = (await response.json()) as GoogleGeocodeResponse
    const taiwanResult = data.results?.find(isTaiwanGeocodeResult)
    if (!taiwanResult) return null

    return formatTaiwanDistrictName(taiwanResult) ?? taiwanResult.formatted_address
  } catch (error) {
    console.error('Reverse geocoding location name failed:', error)
    return null
  }
}

function formatTaiwanDistrictName(
  result: NonNullable<GoogleGeocodeResponse['results']>[number],
) {
  const components = result.address_components ?? []
  const city = findAddressComponent(components, [
    'administrative_area_level_1',
    'administrative_area_level_2',
    'locality',
  ])
  const district = findAddressComponent(components, [
    'administrative_area_level_3',
    'sublocality_level_1',
    'sublocality',
  ])

  return [city, district]
    .filter((part, index, parts) => Boolean(part && parts.indexOf(part) === index))
    .join('') || null
}

function findAddressComponent(
  components: NonNullable<GoogleGeocodeResponse['results']>[number]['address_components'],
  expectedTypes: string[],
) {
  return components?.find((component) =>
    expectedTypes.some((type) => component.types?.includes(type)),
  )?.long_name
}

function normalizeTaiwanLocationQuery(name: string) {
  const trimmed = name.trim()
  if (!trimmed) return trimmed
  if (/台灣|臺灣|Taiwan|TW|高雄|Kaohsiung/i.test(trimmed)) return trimmed
  if (/楠梓|Nanzi|Nanzih/i.test(trimmed)) return `台灣 高雄 楠梓 ${trimmed}`

  return `台灣 ${trimmed}`
}

function isTaiwanGeocodeResult(result: NonNullable<GoogleGeocodeResponse['results']>[number]) {
  const components = result.address_components ?? []
  return components.some(
    (component) =>
      component.types?.includes('country') &&
      (/^(TW|Taiwan)$/i.test(component.short_name ?? '') ||
        /台灣|臺灣|Taiwan/i.test(component.long_name ?? '')),
  )
}

function isTaiwanPlace(place: GooglePlace) {
  return /台灣|臺灣|Taiwan/i.test(place.formattedAddress ?? '')
}

export function formatNearbyRecommendations(candidates: NearbyPlaceCandidates): string {
  const selection = getPromptCandidateSelection(candidates)
  const nearStops = selection.nearStops.map((candidate) => formatCandidateForPrompt(candidate))
  const foodStops = selection.foodStops.map((candidate) => formatCandidateForPrompt(candidate))
  const mainStops = selection.mainStops.map((candidate) => formatCandidateForPrompt(candidate))
  const fallbackStops = selection.fallbackStops.map((candidate) => formatCandidateForPrompt(candidate))

  const sections: string[] = []
  const required = candidates.allCandidates.filter(candidate => candidate.isRequiredPersonalPlace)
  if (required.length) {
    sections.push(['REQUIRED_PERSONAL_PLACES:', ...required.map(candidate => formatCandidateForPrompt(candidate))].join('\n'))
  }
  if (nearStops.length > 0) {
    sections.push(
      [`FIRST_STOP_CANDIDATES_WITHIN_${FIRST_STOP_MAX_DISTANCE_KM}KM:`, ...nearStops].join(
        '\n',
      ),
    )
  }
  if (foodStops.length > 0) {
    sections.push(['FOOD_CANDIDATES:', ...foodStops].join('\n'))
  }
  if (mainStops.length > 0) {
    sections.push(['MAIN_ACTIVITY_CANDIDATES:', ...mainStops].join('\n'))
  } else if (fallbackStops.length > 0) {
    sections.push(['MAIN_ACTIVITY_CANDIDATES:', ...fallbackStops].join('\n'))
  }
  if (selection.personalStops.length) {
    sections.push(['PERSONAL_PLACE_CANDIDATES:', ...selection.personalStops.map(candidate => formatCandidateForPrompt(candidate))].join('\n'))
  }

  if (selection.promptCandidates.some(candidate => getCandidateTypesPromptEvidence(candidate.types).length)) {
    sections.push(CANDIDATE_TYPES_PROMPT_GUIDANCE)
  }
  if (candidates.requiredStartPlaceId) {
    const required = candidates.allCandidates.find(candidate => candidate.placeId === candidates.requiredStartPlaceId)
    const label = required?.name ?? candidates.requiredStartPlaceName ?? candidates.requiredStartPlaceId
    sections.unshift(`REQUIRED_START_PLACE: placeId="${candidates.requiredStartPlaceId}", name="${label}"; include this exact place once as stops[0] in every plan.`)
  }
  return sections.join('\n\n')
}

export function getPromptCandidateSelection(
  candidates: NearbyPlaceCandidates,
): PromptCandidateSelection {
  const grouped = groupAttractionPlaces(mergeCandidateLists(candidates))
  const groupedByPlaceId = new Map(grouped.map((candidate) => [candidate.placeId, candidate]))
  const withGroups = (items: VerifiedPlaceCandidate[]) => items.map((candidate) =>
    groupedByPlaceId.get(candidate.placeId) ?? candidate,
  )
  const usedPlaceIds = new Set<string>()
  const distinctVenueGroups = new Set<string>()
  const isGeneral = (candidate: VerifiedPlaceCandidate) => !candidate.isPersonalPlace || candidate.isRequiredStartPlace
  const personalStops = selectDistinctAttractionCandidates(
    uniqueEligiblePromptCandidates(withGroups(candidates.otherCandidates).filter(candidate =>
      candidate.isPersonalPlace && candidate.isSameDistrictPersonalPlace && !candidate.isRequiredStartPlace), new Set()),
  ).slice(0, 12)
  const generalFirstStops = candidates.firstStopCandidates.filter(isGeneral)
  const firstStopPool = withGroups(generalFirstStops.length ? generalFirstStops : candidates.firstStopCandidates).sort((left, right) =>
    Number(Boolean(right.isRequiredStartPlace)) - Number(Boolean(left.isRequiredStartPlace)) ||
    (right.score ?? 0) - (left.score ?? 0),
  )
  const nearStops = selectDistinctAttractionCandidates(
    uniqueEligiblePromptCandidates(firstStopPool, usedPlaceIds), distinctVenueGroups,
  )
    .slice(0, PROMPT_NEAR_CANDIDATE_LIMIT)
  addPromptCandidateIds(usedPlaceIds, nearStops)
  nearStops.forEach((candidate) => {
    if (candidate.venueGroupId) distinctVenueGroups.add(candidate.venueGroupId)
  })

  const foodPool = uniqueEligiblePromptCandidates(
    withGroups(candidates.otherCandidates).filter((candidate) => isGeneral(candidate) && candidate.role === 'food'),
    usedPlaceIds,
  )
  const foodStops = selectBucketedPromptCandidates(foodPool, {
    limit: PROMPT_FOOD_CANDIDATE_LIMIT,
    cafeDessertLimit: PROMPT_FOOD_CAFE_DESSERT_LIMIT,
    bucketMinimums: [
      { matches: isNonCafeFoodCandidate, minimum: 3 },
      { matches: isCafeDessertCandidate, minimum: 1 },
      { matches: isLocalLifestylePromptCandidate, minimum: 1 },
    ],
  })
  addPromptCandidateIds(usedPlaceIds, foodStops)

  const selectedBeforeActivities = [...nearStops, ...foodStops]
  const activityPool = uniqueEligiblePromptCandidates(
    withGroups(candidates.otherCandidates).filter((candidate) =>
      isGeneral(candidate) && ['main_activity', 'open_space', 'shopping'].includes(candidate.role ?? ''),
    ),
    usedPlaceIds,
  )
  const distinctActivityPool = selectDistinctAttractionCandidates(activityPool, distinctVenueGroups)
  const mainStops = selectBucketedPromptCandidates(distinctActivityPool, {
    limit: PROMPT_ACTIVITY_CANDIDATE_LIMIT,
    cafeDessertLimit: PROMPT_ACTIVITY_CAFE_DESSERT_LIMIT,
    bucketMinimums: [
      {
        matches: isLocalLifestylePromptCandidate,
        minimum: getRemainingBucketMinimum(
          selectedBeforeActivities,
          isLocalLifestylePromptCandidate,
          PROMPT_LOCAL_CANDIDATE_MINIMUM,
        ),
      },
      {
        matches: isOutdoorPromptCandidate,
        minimum: getRemainingBucketMinimum(
          selectedBeforeActivities,
          isOutdoorPromptCandidate,
          PROMPT_ACTIVITY_BUCKET_MINIMUM,
        ),
      },
      {
        matches: isShoppingPromptCandidate,
        minimum: getRemainingBucketMinimum(
          selectedBeforeActivities,
          isShoppingPromptCandidate,
          PROMPT_ACTIVITY_BUCKET_MINIMUM,
        ),
      },
      {
        matches: isIndoorCulturePromptCandidate,
        minimum: getRemainingBucketMinimum(
          selectedBeforeActivities,
          isIndoorCulturePromptCandidate,
          PROMPT_ACTIVITY_BUCKET_MINIMUM,
        ),
      },
    ],
  })
  addPromptCandidateIds(usedPlaceIds, mainStops)
  mainStops.forEach((candidate) => {
    if (candidate.venueGroupId) distinctVenueGroups.add(candidate.venueGroupId)
  })

  const fallbackPool = mainStops.length > 0 ? [] : selectDistinctAttractionCandidates(
    uniqueEligiblePromptCandidates(
      withGroups(candidates.otherCandidates).filter(
        (candidate) => isGeneral(candidate) && !['food', 'short_visit'].includes(candidate.role ?? ''),
      ),
      usedPlaceIds,
    ),
    distinctVenueGroups,
  )
  const fallbackStops = mainStops.length > 0 ? [] : selectBucketedPromptCandidates(fallbackPool, {
    limit: PROMPT_ACTIVITY_CANDIDATE_LIMIT,
    cafeDessertLimit: PROMPT_ACTIVITY_CAFE_DESSERT_LIMIT,
    bucketMinimums: [],
  })
  const activityStops = mainStops.length > 0 ? mainStops : fallbackStops

  return {
    nearStops,
    foodStops,
    mainStops,
    fallbackStops,
    personalStops,
    promptCandidates: [...new Map([...nearStops, ...foodStops, ...activityStops, ...personalStops,
      ...withGroups(candidates.allCandidates).filter(candidate => candidate.isRequiredPersonalPlace)]
      .map(candidate => [candidate.placeId, candidate])).values()],
  }
}

function mergeCandidateLists(candidates: NearbyPlaceCandidates) {
  const merged = new Map<string, VerifiedPlaceCandidate>()
  for (const candidate of [...candidates.allCandidates, ...candidates.firstStopCandidates, ...candidates.otherCandidates]) {
    if (candidate.placeId && !merged.has(candidate.placeId)) merged.set(candidate.placeId, candidate)
  }
  return [...merged.values()]
}

type PromptBucketMinimum = {
  matches: (candidate: VerifiedPlaceCandidate) => boolean
  minimum: number
}

function selectBucketedPromptCandidates(
  candidates: VerifiedPlaceCandidate[],
  options: {
    limit: number
    cafeDessertLimit: number
    bucketMinimums: PromptBucketMinimum[]
  },
) {
  const selectedPlaceIds = new Set<string>()
  let cafeDessertCount = 0

  const addCandidate = (candidate: VerifiedPlaceCandidate) => {
    if (selectedPlaceIds.has(candidate.placeId) || selectedPlaceIds.size >= options.limit) {
      return false
    }

    const isCafeDessert = isCafeDessertCandidate(candidate)
    if (isCafeDessert && cafeDessertCount >= options.cafeDessertLimit) return false

    selectedPlaceIds.add(candidate.placeId)
    if (isCafeDessert) cafeDessertCount += 1
    return true
  }

  options.bucketMinimums.forEach(({ matches, minimum }) => {
    if (minimum <= 0) return
    let selectedForBucket = 0
    for (const candidate of candidates) {
      if (!matches(candidate)) continue
      if (selectedPlaceIds.has(candidate.placeId)) {
        selectedForBucket += 1
      } else if (addCandidate(candidate)) {
        selectedForBucket += 1
      }
      if (selectedForBucket >= minimum) break
    }
  })

  for (const candidate of candidates) {
    if (selectedPlaceIds.size >= options.limit) break
    addCandidate(candidate)
  }

  // Candidate pools arrive score-sorted. Bucket representatives are marked first,
  // then emitted in their original relative order so diversity does not replace
  // the existing ranking with a new ranking system.
  return candidates.filter((candidate) => selectedPlaceIds.has(candidate.placeId))
}

function uniqueEligiblePromptCandidates(
  candidates: VerifiedPlaceCandidate[],
  excludedPlaceIds: Set<string>,
) {
  const seenPlaceIds = new Set(excludedPlaceIds)
  return candidates.filter((candidate) => {
    if (!isPromptEligibleCandidate(candidate) || seenPlaceIds.has(candidate.placeId)) return false
    seenPlaceIds.add(candidate.placeId)
    return true
  })
}

function isPromptEligibleCandidate(candidate: VerifiedPlaceCandidate) {
  return (
    Boolean(candidate.placeId) &&
    candidate.openingHours?.isKnown === true &&
    candidate.openingHours.isNeverOpen === false &&
    Boolean(candidate.availabilitySlots?.length)
  )
}

function addPromptCandidateIds(target: Set<string>, candidates: VerifiedPlaceCandidate[]) {
  candidates.forEach((candidate) => target.add(candidate.placeId))
}

function getRemainingBucketMinimum(
  selected: VerifiedPlaceCandidate[],
  matches: (candidate: VerifiedPlaceCandidate) => boolean,
  target: number,
) {
  return Math.max(0, target - selected.filter(matches).length)
}

function isCafeDessertCandidate(candidate: VerifiedPlaceCandidate) {
  // Quotas describe the primary experience, not a cultural venue's ancillary
  // dining metadata. Keep uncertain/default roles on the existing fallback.
  if (hasConfirmedCulturalPrimaryPurpose(candidate)) return false
  const types = candidate.types ?? []
  const text = `${candidate.name} ${candidate.address}`
  return (
    candidate.foodSubtype === 'cafe' ||
    candidate.foodSubtype === 'dessert' ||
    types.some((type) => ['cafe', 'coffee_shop', 'bakery', 'dessert_shop'].includes(type)) ||
    /(咖啡|甜點|蛋糕|烘焙|coffee|cafe|dessert|bakery)/i.test(text)
  )
}

function isNonCafeFoodCandidate(candidate: VerifiedPlaceCandidate) {
  return candidate.role === 'food' && !isCafeDessertCandidate(candidate)
}

function isLocalLifestylePromptCandidate(candidate: VerifiedPlaceCandidate) {
  const types = new Set(candidate.types ?? [])
  const text = `${candidate.name} ${candidate.address}`
  return (
    ['market', 'book_store', 'community_center', 'cultural_center'].some((type) =>
      types.has(type),
    ) || /(老街|夜市|市場|市集|文創|眷村|文化|生活)/.test(text)
  )
}

function isOutdoorPromptCandidate(candidate: VerifiedPlaceCandidate) {
  const types = candidate.types ?? []
  return (
    candidate.role === 'open_space' ||
    types.some(
      (type) =>
        OUTDOOR_PLACE_TYPES.has(type) ||
        ['scenic_spot', 'observation_deck'].includes(type) ||
        type.toLocaleLowerCase().includes('outdoor'),
    )
  )
}

function isShoppingPromptCandidate(candidate: VerifiedPlaceCandidate) {
  const types = candidate.types ?? []
  return (
    candidate.role === 'shopping' ||
    types.some((type) => ['shopping_mall', 'department_store', 'market'].includes(type))
  )
}

function isIndoorCulturePromptCandidate(candidate: VerifiedPlaceCandidate) {
  const types = candidate.types ?? []
  return types.some((type) =>
    [
      'museum',
      'art_gallery',
      'cultural_center',
      'community_center',
      'aquarium',
      'movie_theater',
      'library',
      'book_store',
    ].includes(type),
  )
}

export function getRainBackupCandidatePool(
  candidates: NearbyPlaceCandidates,
): NearbyPlaceCandidates {
  const filterCandidates = (items: VerifiedPlaceCandidate[]) =>
    items.filter(isRainBackupCandidate)

  return {
    firstStopCandidates: filterCandidates(candidates.firstStopCandidates),
    otherCandidates: filterCandidates(candidates.otherCandidates),
    allCandidates: filterCandidates(candidates.allCandidates),
  }
}

export function formatRainBackupRecommendations(candidates: NearbyPlaceCandidates): string {
  const indoorCandidates = getRainBackupCandidatePool(candidates).allCandidates
  const foodStops = indoorCandidates
    .filter((candidate) => candidate.role === 'food')
    .slice(0, 12)
    .map((candidate) => formatCandidateForPrompt(candidate, { rainBackup: true }))
  const activityStops = indoorCandidates
    .filter((candidate) => candidate.role !== 'food')
    .slice(0, 18)
    .map((candidate) => formatCandidateForPrompt(candidate, { rainBackup: true }))
  const sections: string[] = []

  if (foodStops.length > 0) {
    sections.push(['FOOD_CANDIDATES:', ...foodStops].join('\n'))
  }
  if (activityStops.length > 0) {
    sections.push(['MAIN_ACTIVITY_CANDIDATES:', ...activityStops].join('\n'))
  }

  return sections.join('\n\n')
}

export function buildCandidateSearchQueries(input: TripInput, persona?: Persona) {
  return buildCandidateSearchQueryPlan(input, persona).queries
}

export function buildCandidateSearchQueryPlan(
  input: TripInput,
  persona?: Persona,
): Omit<CandidateSearchQueryPlanDebug, 'phase'> {
  const name = input.location.name || ''
  const hasCoords = typeof input.location.lat === 'number' && typeof input.location.lng === 'number'
  const includesEvening = tripOverlapsWindow(input, 17 * 60, 22 * 60)
  const includesLateNight = tripOverlapsWindow(input, 21 * 60, 26 * 60)
  const includesEarlyMorning = tripOverlapsClockWindow(input, 0, EARLY_MORNING_ACTIVE_START_MINUTES)
  const shouldReserveOvernightQueries = isCrossDayTripEndingNearDawn(input)
  let lateNightQuery = ''
  let earlyMorningQuery = ''
  
  // 若有座標，我們可以使用更廣泛的類別搜尋，而不必在地名後面附加關鍵字
  // 這能避免當起點是特定景點（如「境園農場」）時，搜尋結果被侷限在該景點內
  const queries = [
    buildSearchQuery(input, persona), // 原有的偏好搜尋
  ]

  if (hasCoords) {
    // 座標驅動的廣域搜尋
    queries.push(
      '熱門景點 觀光地標 attractions',
      '特色餐廳 當地美食 restaurants food',
      '咖啡廳 甜點店 cafe dessert',
      '公園 戶外休閒 parks outdoor'
    )

    if (includesEvening) {
      queries.push(
        '夜間景點 夜市 晚間活動 night market night attractions',
        '晚間咖啡 甜點 酒吧 夜景 cafe dessert bar night view',
      )
    }

    if (includesLateNight) {
      lateNightQuery = '24小時 營業 深夜景點 late night 24 hours'
      queries.push(lateNightQuery)
    }

    if (includesEarlyMorning) {
      earlyMorningQuery = '24小時 營業 清晨 凌晨 可停留 places open 24 hours early morning'
      queries.push(earlyMorningQuery)
    }
  } else {
    // 缺乏座標時，才依賴地名作為前綴
    queries.push(
      `${name} attractions restaurants cafes`,
      `${name} parks museums landmarks`,
      `${name} local food dessert coffee`
    )

    if (includesEvening) {
      queries.push(
        `${name} 夜間景點 夜市 晚間活動`,
        `${name} 晚間咖啡 甜點 夜景`,
      )
    }

    if (includesLateNight) {
      lateNightQuery = `${name} 24小時 深夜 營業`
      queries.push(lateNightQuery)
    }

    if (includesEarlyMorning) {
      earlyMorningQuery = `${name} 24小時 清晨 凌晨 營業`
      queries.push(earlyMorningQuery)
    }
  }

  const uniqueQueries = Array.from(new Set(queries.map((query) => query.trim()).filter(Boolean)))
  if (!shouldReserveOvernightQueries) {
    return {
      queries: uniqueQueries.slice(0, MAX_GAP_SEARCH_QUERIES),
      requestedQueryCount: uniqueQueries.length,
      queryLimit: MAX_GAP_SEARCH_QUERIES,
      truncated: uniqueQueries.length > MAX_GAP_SEARCH_QUERIES,
    }
  }

  const requiredQueries = [lateNightQuery, earlyMorningQuery].filter(Boolean)
  const prioritizedQueries = [
    uniqueQueries[0],
    ...requiredQueries,
    ...uniqueQueries.slice(1).filter((query) => !requiredQueries.includes(query)),
  ].filter((query): query is string => Boolean(query))

  return {
    queries: prioritizedQueries.slice(0, MAX_GAP_SEARCH_QUERIES),
    requestedQueryCount: prioritizedQueries.length,
    queryLimit: MAX_GAP_SEARCH_QUERIES,
    truncated: prioritizedQueries.length > MAX_GAP_SEARCH_QUERIES,
  }
}

function isCrossDayTripEndingNearDawn(input: TripInput) {
  if (!isCompleteTime(input.startTime) || !isCompleteTime(input.endTime)) return false

  const start = parseTimeToMinutes(input.startTime)
  const end = parseTimeToMinutes(input.endTime)

  return end < start && end <= 7 * 60
}

function buildCandidateGapSearchQueries(
  input: TripInput,
  persona: Persona | undefined,
  gaps: CandidateGaps,
) {
  const locationLabel = getCandidateSearchLocationLabel(input)
  const prefix = locationLabel ? `${locationLabel} ` : ''
  const includesEarlyMorning = tripOverlapsClockWindow(input, 0, EARLY_MORNING_ACTIVE_START_MINUTES)
  const queries: string[] = []

  if (gaps.needsFirstStop) {
    queries.push(
      `${prefix}附近景點 咖啡 公園 商場 可短程抵達`,
      `${prefix}nearby attractions cafe mall park`,
    )
  }

  if (gaps.needsMainActivity) {
    queries.push(
      `${prefix}博物館 展覽 藝文 景點 tourist attraction museum gallery`,
      `${prefix}商場 百貨 老街 市集 觀光景點 mall market attraction`,
    )
  }

  if (gaps.needsFood) {
    queries.push(
      `${prefix}餐廳 咖啡 甜點 營業 restaurant cafe dessert`,
      `${prefix}在地美食 小吃 晚餐 午餐 local food restaurant`,
    )
  }

  if (gaps.needsIndoor) {
    queries.push(
      `${prefix}室內景點 展覽 博物館 商場 indoor attractions museum mall`,
      `${prefix}有遮蔽景點 咖啡 書店 百貨 indoor cafe bookstore`,
    )
  }

  if (gaps.needsEvening) {
    queries.push(
      `${prefix}夜間景點 夜市 晚間咖啡 夜景 night market night view`,
      `${prefix}24小時 深夜 營業 late night 24 hours`,
    )
  }

  if (includesEarlyMorning && (gaps.needsFirstStop || gaps.needsMainActivity || gaps.needsFood)) {
    queries.push(
      `${prefix}24小時 營業 清晨 凌晨 可停留`,
      `${prefix}open 24 hours early morning cafe park attraction`,
    )
  }

  const personaFallback = buildSearchQuery(input, persona)
  if (gaps.needsMainActivity && personaFallback) {
    queries.push(`${personaFallback} 營業中 景點`)
  }

  return Array.from(new Set(queries.map((query) => query.trim()).filter(Boolean)))
}

function buildFirstStopGapSearchQueries(input: TripInput, persona?: Persona) {
  const locationLabel = getCandidateSearchLocationLabel(input)
  if (!locationLabel) return []

  const personaQuery = buildSearchQuery(input, persona)
  return Array.from(new Set([
    `${locationLabel} 深夜 24小時 公園 咖啡 餐廳 宵夜 室內`,
    `${locationLabel} 23:00 營業 公園 咖啡 餐廳 宵夜`,
    `${locationLabel} 24小時 景點 公園 室內 late night`,
    `${locationLabel} late night 24 hours cafe restaurant park indoor`,
    personaQuery ? `${locationLabel} ${personaQuery} 深夜 營業中` : '',
  ].map((query) => query.trim()).filter(Boolean)))
}

function getCandidateSearchLocationLabel(input: TripInput) {
  return input.location.name.trim()
}

function isPlaceWithinFirstStopDistance(
  place: GooglePlace,
  lat?: number,
  lng?: number,
) {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !place.location) return false

  return (
    calculateDistance(lat, lng, place.location.latitude, place.location.longitude) <=
    FIRST_STOP_MAX_DISTANCE_KM
  )
}

function getCandidateGaps(candidates: VerifiedPlaceCandidate[], input: TripInput): CandidateGaps {
  const includesEvening = tripOverlapsWindow(input, 17 * 60, 22 * 60)
  const includesLateNight = tripOverlapsWindow(input, 21 * 60, 26 * 60)
  const firstStopCount = getFirstStopCandidates(candidates, input).length
  const mainDistanceCandidates = candidates.filter(
    (candidate) =>
      typeof candidate.distanceKm !== 'number' ||
      candidate.distanceKm <= MAIN_CANDIDATE_MAX_DISTANCE_KM,
  )
  const foodCount = mainDistanceCandidates.filter((candidate) => candidate.role === 'food').length
  const activityCount = mainDistanceCandidates.filter((candidate) =>
    ['main_activity', 'open_space', 'shopping'].includes(candidate.role ?? ''),
  ).length
  const indoorCount = mainDistanceCandidates.filter(isIndoorCandidate).length
  const eveningCount = candidates.filter((candidate) =>
    candidate.availabilitySlots?.includes('late'),
  ).length

  return {
    needsFirstStop: firstStopCount < MIN_FIRST_STOP_CANDIDATES,
    needsFood: foodCount < MIN_FOOD_CANDIDATES,
    needsMainActivity: activityCount < MIN_ACTIVITY_CANDIDATES,
    needsIndoor: input.tags.includes('indoor_first') && indoorCount < MIN_INDOOR_CANDIDATES,
    needsEvening: (includesEvening || includesLateNight) && eveningCount < MIN_ACTIVITY_CANDIDATES,
  }
}

export function isIndoorCandidate(candidate: VerifiedPlaceCandidate) {
  const types = candidate.types ?? []

  if (
    candidate.role === 'open_space' ||
    types.some(
      (type) => OUTDOOR_PLACE_TYPES.has(type) || type.toLocaleLowerCase().includes('outdoor'),
    )
  ) {
    return false
  }

  // tourist_attraction alone is not evidence that a place is sheltered. Google
  // often adds it to museums too, so a trusted indoor type must also be present.
  return types.some((type) => TRUSTED_INDOOR_PLACE_TYPES.has(type))
}

export function isRainBackupCandidate(candidate: VerifiedPlaceCandidate) {
  return (
    isIndoorCandidate(candidate) &&
    Boolean(candidate.openingHours?.isKnown) &&
    !candidate.openingHours?.isNeverOpen
  )
}

function logCandidatePoolSummary(
  input: TripInput,
  candidates: VerifiedPlaceCandidate[],
  initialGaps: CandidateGaps,
  gapQueryCount: number,
) {
  const firstStopCount = getFirstStopCandidates(candidates, input).length
  const foodCount = candidates.filter((candidate) => candidate.role === 'food').length
  const activityCount = candidates.filter((candidate) =>
    ['main_activity', 'open_space', 'shopping'].includes(candidate.role ?? ''),
  ).length
  const indoorCount = candidates.filter(isIndoorCandidate).length

  console.info('[candidate-pool]', {
    location: input.location.name,
    total: candidates.length,
    firstStopCount,
    foodCount,
    activityCount,
    indoorCount,
    gapQueryCount,
    initialGaps,
  })
}

function tripOverlapsWindow(input: TripInput, windowStartMinutes: number, windowEndMinutes: number) {
  const tripWindow = buildTripWindow(input)
  if (!tripWindow) return false

  return tripWindow.startMinutes < windowEndMinutes && tripWindow.endMinutes > windowStartMinutes
}

function tripOverlapsClockWindow(input: TripInput, windowStartMinutes: number, windowEndMinutes: number) {
  if (!isCompleteTime(input.startTime) || !isCompleteTime(input.endTime)) return false

  const start = parseTimeToMinutes(input.startTime)
  let end = parseTimeToMinutes(input.endTime)
  if (end === start) return false
  if (end < start) end += 24 * 60

  return (
    (start < windowEndMinutes && end > windowStartMinutes) ||
    (start < windowEndMinutes + 24 * 60 && end > windowStartMinutes + 24 * 60)
  )
}

function dedupePlaces(places: GooglePlace[]) {
  const seen = new Set<string>()
  return places.filter((place) => {
    if (!place.id || seen.has(place.id)) return false
    seen.add(place.id)
    return true
  })
}

function toVerifiedPlaceCandidate(
  place: GooglePlace,
  lat?: number,
  lng?: number,
): VerifiedPlaceCandidate | null {
  if (!isOperationalPlace(place) || !place.id) return null

  const distanceKm =
    lat && lng && place.location
      ? calculateDistance(lat, lng, place.location.latitude, place.location.longitude)
      : undefined

  const openingHours = buildOpeningHoursMetadata(place)

  return {
    name: place.displayName.text,
    address: place.formattedAddress,
    placeId: place.id,
    googleMapsUrl: buildGoogleMapsPlaceUrl(place),
    distanceKm,
    rating: place.rating,
    reviewCount: place.userRatingCount,
    types: place.types,
    role: inferCandidateRole(place.types ?? [], place.displayName.text, place.formattedAddress),
    foodSubtype: inferFoodSubtype(place.types ?? [], place.displayName.text, place.formattedAddress),
    openingHours,
    openingHoursSummary: formatOpeningHoursSummary(openingHours),
    lat: place.location?.latitude,
    lng: place.location?.longitude,
  }
}

function formatCandidateForPrompt(
  candidate: VerifiedPlaceCandidate,
  options: { rainBackup?: boolean } = {},
) {
  const distanceText =
    candidate.distanceKm === undefined ? '' : `, distance=${candidate.distanceKm.toFixed(1)}km`
  const ratingText = candidate.rating ? `, rating=${candidate.rating}` : ''
  const roleText = candidate.role ? `, role=${candidate.role}` : ''
  const foodSubtypeText = candidate.foodSubtype ? `, foodSubtype=${candidate.foodSubtype}` : ''
  const mealSuitabilityText = candidate.role === 'food' || candidate.foodSubtype
    ? `, mealSuitability=${getMealSuitability(candidate)}` : ''
  const scoreText = typeof candidate.score === 'number' ? `, score=${candidate.score.toFixed(1)}` : ''
  const hoursText = candidate.openingHoursSummary ? `, hours="${candidate.openingHoursSummary}"` : ''
  const slotsText = candidate.availabilitySlots?.length
    ? `, bestSlots="${candidate.availabilitySlots.join(',')}"`
    : ''
  const typesText =
    options.rainBackup && candidate.types?.length
      ? `, types="${candidate.types.join(',')}"`
      : ''
  const rainyText = options.rainBackup ? ', indoor=true, rainySuitable=true' : ''
  const personalText = candidate.isSameDistrictPersonalPlace ? ', savedInUserPersonalPlaces=true, sameDistrictAsOrigin=true' :
    candidate.isPersonalPlace ? ', savedInUserPersonalPlaces=true' : ''
  const requiredStartText = candidate.isRequiredStartPlace ? ', requiredFirstStop=true' : ''
  const evidenceTypes = options.rainBackup ? [] : getCandidateTypesPromptEvidence(candidate.types)
  const evidenceText = evidenceTypes.length ? `, placeTypes="${evidenceTypes.join(',')}"` : ''

  return `- name="${candidate.name}", address="${candidate.address}", placeId="${candidate.placeId}"${distanceText}${ratingText}${roleText}${foodSubtypeText}${mealSuitabilityText}${scoreText}${hoursText}${slotsText}${typesText}${rainyText}${evidenceText}${personalText}${requiredStartText}`
}

function buildTripWindow(input: TripInput) {
  if (!isCompleteTime(input.startTime) || !isCompleteTime(input.endTime)) return null

  const startMinutes = parseTimeToMinutes(input.startTime)
  let endMinutes = parseTimeToMinutes(input.endTime)
  if (endMinutes === startMinutes) return null
  if (endMinutes < startMinutes) {
    endMinutes += 24 * 60
  }
  const activeStartMinutes = shouldUseEarlyMorningActiveWindow(startMinutes, endMinutes)
    ? EARLY_MORNING_ACTIVE_START_MINUTES
    : startMinutes

  return {
    startMinutes: activeStartMinutes,
    endMinutes,
  }
}

export function getFirstStopCandidates(
  candidates: VerifiedPlaceCandidate[],
  input: TripInput,
) {
  const tripWindow = buildTripWindow(input)
  if (!tripWindow) return []

  return candidates.filter(
    (candidate) =>
      typeof candidate.distanceKm === 'number' &&
      candidate.distanceKm <= FIRST_STOP_MAX_DISTANCE_KM &&
      isCandidateOpenForVisit(
        candidate,
        tripWindow.startMinutes,
        getMinimumCandidateVisitMinutes(candidate),
      ),
  )
}

function shouldUseEarlyMorningActiveWindow(startMinutes: number, endMinutes: number) {
  return (
    startMinutes < EARLY_MORNING_ACTIVE_START_MINUTES &&
    endMinutes > EARLY_MORNING_ACTIVE_START_MINUTES &&
    endMinutes - EARLY_MORNING_ACTIVE_START_MINUTES >= MIN_EARLY_MORNING_ACTIVE_WINDOW_MINUTES
  )
}

function isCandidateUsableDuringTrip(
  candidate: VerifiedPlaceCandidate,
  tripWindow: ReturnType<typeof buildTripWindow>,
) {
  const openingHours = candidate.openingHours
  if (!openingHours || !openingHours.isKnown) return false
  if (!tripWindow) return true
  if (openingHours.isNeverOpen) return false

  const tripStart = buildTripDateAtMinutes(tripWindow.startMinutes, openingHours.utcOffsetMinutes)
  const tripEnd = buildTripDateAtMinutes(tripWindow.endMinutes, openingHours.utcOffsetMinutes)

  return openingHours.windows.some((window) =>
    hasUsableOpeningOverlap(
      window,
      tripStart,
      tripEnd,
      getMinimumCandidateVisitMinutes(candidate),
    ),
  )
}

function addAvailabilitySlots(
  candidate: VerifiedPlaceCandidate,
  tripWindow: ReturnType<typeof buildTripWindow>,
): VerifiedPlaceCandidate {
  return {
    ...candidate,
    availabilitySlots: getCandidateAvailabilitySlots(candidate, tripWindow),
  }
}

function getCandidateAvailabilitySlots(
  candidate: VerifiedPlaceCandidate,
  tripWindow: ReturnType<typeof buildTripWindow>,
) {
  const fallbackSlots = ['early', 'middle', 'late']
  const openingHours = candidate.openingHours
  if (!openingHours || !openingHours.isKnown) return []
  if (!tripWindow) return fallbackSlots
  if (openingHours.isNeverOpen) return []

  const tripDuration = tripWindow.endMinutes - tripWindow.startMinutes
  if (tripDuration <= 0) return fallbackSlots

  const slotLength = Math.max(30, Math.floor(tripDuration / 3))
  const slotStarts = [
    tripWindow.startMinutes,
    Math.min(tripWindow.endMinutes - 30, tripWindow.startMinutes + slotLength),
    Math.min(tripWindow.endMinutes - 30, tripWindow.startMinutes + slotLength * 2),
  ]
  const slotEnds = [
    Math.min(tripWindow.endMinutes, tripWindow.startMinutes + slotLength),
    Math.min(tripWindow.endMinutes, tripWindow.startMinutes + slotLength * 2),
    tripWindow.endMinutes,
  ]
  const slotNames = ['early', 'middle', 'late']

  return slotStarts
    .map((startMinutes, index) => ({
      slot: slotNames[index],
      usable: isOpeningHoursUsableForArrivalRange(
        openingHours,
        startMinutes,
        slotEnds[index],
        getMinimumCandidateVisitMinutes(candidate),
        tripWindow.endMinutes,
      ),
    }))
    .filter((item) => item.usable)
    .map((item) => item.slot)
}

export function isCandidateOpenForVisit(
  candidate: VerifiedPlaceCandidate,
  arrivalMinutes: number,
  durationMinutes: number,
) {
  const openingHours = candidate.openingHours
  if (!openingHours || !openingHours.isKnown) return false
  if (openingHours.isNeverOpen) return false

  return isOpeningHoursUsableForVisit(openingHours, arrivalMinutes, durationMinutes)
}

function scoreCandidate(
  candidate: VerifiedPlaceCandidate,
  input: TripInput,
  preferenceProfile: PreferenceProfile | null | undefined,
  rankingContext: CandidateRankingContext,
): { candidate: VerifiedPlaceCandidate; personalization: CandidatePersonalizationDebug | null } {
  const baseScore = calculateBaseCandidateScore(candidate, input, rankingContext)
  const personalized = getPersonalizedCandidateScore(baseScore, candidate, preferenceProfile)
  const personalization = preferenceProfile?.sampleCount
    ? buildCandidatePersonalizationDebug(baseScore, personalized.boost, personalized.finalScore)
    : null

  return {
    candidate: {
      ...candidate,
      score: personalized.finalScore,
    },
    personalization,
  }
}

function calculateBaseCandidateScore(
  candidate: VerifiedPlaceCandidate,
  input: TripInput,
  rankingContext: CandidateRankingContext,
) {
  const distanceKm = candidate.distanceKm ?? MAIN_CANDIDATE_MAX_DISTANCE_KM
  const rating = candidate.rating ?? 4
  const role = candidate.role ?? 'main_activity'
  const wantsFoodFirst = input.category === 'food' || input.tags.includes('food_first')
  const wantsIndoor = input.category === 'indoor' || input.tags.includes('indoor_first')
  const wantsPhoto = input.tags.includes('photo_first')
  const wantsCulture = rankingContext.themes.includes('culture')
  const wantsOutdoor = rankingContext.themes.includes('outdoor')
  const prefersThisType =
    (!wantsCulture && !wantsOutdoor) ||
    (wantsCulture && hasConfirmedCulturalPrimaryPurpose(candidate)) ||
    (wantsOutdoor && isOutdoorPromptCandidate(candidate)) ||
    (rankingContext.themes.includes('coffee') && role === 'food' && candidate.foodSubtype === 'cafe') ||
    (wantsFoodFirst && role === 'food')

  let score = 50
  score += Math.max(0, 25 - distanceKm * 4)
  score += Math.max(0, (rating - 3.5) * 12)
  score += candidate.openingHours?.isKnown ? 4 : 0
  score += candidate.availabilitySlots?.length ? candidate.availabilitySlots.length * 2 : 4

  if (role === 'short_visit') score -= 35
  if (role === 'food') {
    if (prefersThisType) score += wantsFoodFirst ? 18 : 4
    const subtypeScore = getFoodSubtypeScore(candidate, wantsFoodFirst)
    // Keep all candidates and existing penalties. A visit preference only
    // conditions the existing positive type bonuses; it adds no new bonus.
    score += prefersThisType && !(rankingContext.avoidCoffee && candidate.foodSubtype === 'cafe')
      ? subtypeScore : Math.min(0, subtypeScore)
  }
  if (prefersThisType && role === 'open_space') score += wantsPhoto || wantsOutdoor ? 8 : 2
  if (prefersThisType && role === 'shopping') score += wantsIndoor ? 4 : 3
  if (prefersThisType && role === 'main_activity') score += 10
  if (prefersThisType && wantsIndoor && isIndoorCandidate(candidate)) {
    score += getIndoorTypeScore(candidate.types ?? [])
  }
  if (isShortVisitCandidatePlace(candidate.name, candidate.address)) score -= 30

  return Math.round(score * 10) / 10
}

function buildCandidatePersonalizationDebug(
  baseScore: number,
  boost: PersonalizationCandidateBoost,
  finalScore: number,
): CandidatePersonalizationDebug {
  return {
    baseScore: Math.round(baseScore * 10) / 10,
    boost: boost.bonus,
    finalScore,
    matchedSignals: [...boost.matchedSignals],
  }
}

function getIndoorTypeScore(types: string[]) {
  if (types.some((type) => ['museum', 'art_gallery', 'movie_theater', 'aquarium'].includes(type))) {
    return 12
  }
  if (types.some((type) => ['shopping_mall', 'department_store', 'book_store'].includes(type))) {
    return 10
  }
  if (types.some((type) => ['cafe', 'restaurant'].includes(type))) {
    return 8
  }

  return 0
}

function getFoodSubtypeScore(candidate: VerifiedPlaceCandidate, wantsFoodFirst: boolean) {
  if (candidate.foodSubtype === 'cafe') return wantsFoodFirst ? 4 : 14
  if (candidate.foodSubtype === 'dessert') return wantsFoodFirst ? 4 : 10
  if (candidate.foodSubtype === 'restaurant') return wantsFoodFirst ? 8 : 6
  if (candidate.foodSubtype === 'snack') return wantsFoodFirst ? 10 : -8

  return 0
}

function compareCandidates(left: VerifiedPlaceCandidate, right: VerifiedPlaceCandidate) {
  const startPriority = Number(Boolean(right.isRequiredStartPlace)) - Number(Boolean(left.isRequiredStartPlace))
  if (startPriority) return startPriority
  const scoreDelta = (right.score ?? 0) - (left.score ?? 0)
  if (scoreDelta !== 0) return scoreDelta

  const leftDistance = left.distanceKm ?? Number.POSITIVE_INFINITY
  const rightDistance = right.distanceKm ?? Number.POSITIVE_INFINITY
  if (leftDistance !== rightDistance) return leftDistance - rightDistance

  const ratingDelta = (right.rating ?? 0) - (left.rating ?? 0)
  if (ratingDelta !== 0) return ratingDelta

  const nameDelta = left.name.localeCompare(right.name, 'zh-TW')
  if (nameDelta !== 0) return nameDelta

  return left.placeId.localeCompare(right.placeId)
}

function isShortVisitCandidatePlace(name: string, address: string) {
  const text = `${name} ${address}`.toLocaleLowerCase('zh-TW')
  return /(局|署|所|處|公所|辦公|服務中心|銀行|郵局|醫院|診所|公司|分局)/.test(text)
}

function inferFoodSubtype(
  types: string[],
  name: string,
  address: string,
): VerifiedPlaceCandidate['foodSubtype'] {
  const text = `${name} ${address}`.toLocaleLowerCase('zh-TW')

  if (types.some((type) => ['cafe'].includes(type)) || /(咖啡|coffee|cafe|珈琲)/i.test(text)) {
    return 'cafe'
  }

  if (types.some((type) => ['bakery'].includes(type)) || /(甜點|蛋糕|冰品|烘焙|麵包|dessert|bakery)/i.test(text)) {
    return 'dessert'
  }

  if (/(小吃|傳統美食|夜市|市場|攤|鹽酥|滷味|肉圓|米糕|碗粿|臭豆腐|snack)/i.test(text)) {
    return 'snack'
  }

  if (
    types.some((type) => ['restaurant', 'meal_takeaway', 'food'].includes(type)) ||
    /(餐廳|食堂|料理|早午餐|bistro|restaurant|brunch)/i.test(text)
  ) {
    return 'restaurant'
  }

  return undefined
}

// Shared by candidate classification and delivery consumers. A default activity
// role or ancillary dining types alone cannot establish the venue's purpose.
export function hasConfirmedCulturalPrimaryPurpose(
  candidate: Pick<VerifiedPlaceCandidate, 'types' | 'name'>,
) {
  const types = candidate.types ?? []
  const nameText = candidate.name.toLocaleLowerCase('zh-TW')
  return (
    types.some((type) => ['museum', 'art_gallery'].includes(type)) &&
    !types.some((type) => ['park', 'natural_feature'].includes(type)) &&
    !/(公園|步道|\bpark\b|\btrail\b)/i.test(nameText) &&
    /(博物館|美術館|文物館|藝術館|展覽館|展示館|故事館|\bmuseum\b|\bart (?:centre|center|gallery)\b)/i.test(nameText) &&
    !/(咖啡|珈琲|餐廳|食堂|料理|早午餐|甜點|蛋糕|烘焙|麵包|小吃|caf[eé]|coffee|restaurant|bistro|bakery|dessert|brunch|\bbar\b)/i.test(nameText)
  )
}

function inferCandidateRole(
  types: string[],
  name: string,
  address: string,
): VerifiedPlaceCandidate['role'] {
  const text = `${name} ${address}`.toLocaleLowerCase('zh-TW')
  const nameText = name.toLocaleLowerCase('zh-TW')
  const hasCultureType = types.some((type) => ['museum', 'art_gallery'].includes(type))
  const hasExplicitOutdoorType = types.some((type) => ['park', 'natural_feature'].includes(type))
  const hasOutdoorVenueName = /(公園|步道|\bpark\b|\btrail\b)/i.test(nameText)
  if (hasConfirmedCulturalPrimaryPurpose({ types, name })) {
    return 'main_activity'
  }
  if (types.some((type) => ['restaurant', 'cafe', 'bakery', 'meal_takeaway', 'food', 'bar'].includes(type))) {
    return 'food'
  }
  if (/(局|署|所|處|公所|辦公|服務中心|銀行|郵局|醫院|診所|公司|分局)/.test(text)) {
    return 'short_visit'
  }
  if (types.some((type) => ['shopping_mall', 'department_store', 'market'].includes(type))) {
    return 'shopping'
  }
  if (hasExplicitOutdoorType) return 'open_space'
  if (hasCultureType && !hasOutdoorVenueName) return 'main_activity'
  if (types.some((type) => ['park', 'tourist_attraction', 'natural_feature'].includes(type))) {
    // Administrative districts and street names are not evidence of an outdoor visit.
    return /(公園|步道|海邊|湖|山|森林|河濱|草地|park)/i.test(nameText)
      ? 'open_space'
      : 'main_activity'
  }
  if (types.some((type) => ['museum', 'art_gallery', 'amusement_park', 'zoo', 'aquarium'].includes(type))) {
    return 'main_activity'
  }

  return 'main_activity'
}

function buildOpeningHoursMetadata(place: GooglePlace): OpeningHoursMetadata | undefined {
  const sourceHours = place.currentOpeningHours?.periods
    ? { hours: place.currentOpeningHours, source: 'current' as const }
    : place.regularOpeningHours?.periods
      ? { hours: place.regularOpeningHours, source: 'regular' as const }
      : null

  if (!sourceHours) return undefined

  const periods = sourceHours.hours.periods
  if (!periods) return undefined

  if (periods.length === 0) {
    return {
      windows: [],
      source: sourceHours.source,
      utcOffsetMinutes: place.utcOffsetMinutes,
      isKnown: true,
      isNeverOpen: true,
    }
  }

  const windows = periods
    .map((period) => toOpeningWindow(period, place.utcOffsetMinutes))
    .filter((window): window is OpeningWindow => Boolean(window))

  return {
    windows,
    source: sourceHours.source,
    utcOffsetMinutes: place.utcOffsetMinutes,
    isKnown: windows.length > 0,
    isNeverOpen: false,
  }
}

function toOpeningWindow(
  period: GoogleOpeningHoursPeriod,
  utcOffsetMinutes = 0,
): OpeningWindow | null {
  if (!period.open) return null

  const openAt = openingPointToDate(period.open, utcOffsetMinutes)
  if (!openAt) return null

  const closeAt = period.close
    ? openingPointToDate(period.close, utcOffsetMinutes, openAt)
    : new Date(openAt.getTime() + 7 * 24 * 60 * 60 * 1000)

  if (!closeAt || closeAt <= openAt) return null

  return { openAt, closeAt }
}

function openingPointToDate(
  point: GoogleOpeningHoursPoint,
  utcOffsetMinutes = 0,
  previousPoint?: Date,
) {
  const hour = point.hour ?? 0
  const minute = point.minute ?? 0

  if (point.date?.year && point.date.month && point.date.day) {
    return buildDateFromLocalParts(
      point.date.year,
      point.date.month,
      point.date.day,
      hour,
      minute,
      utcOffsetMinutes,
    )
  }

  if (typeof point.day !== 'number') return null

  const baseLocal = getCurrentLocalDateParts(utcOffsetMinutes)
  const candidate = buildNextDateForGoogleDay(baseLocal, point.day, hour, minute, utcOffsetMinutes)
  if (!previousPoint || candidate > previousPoint) return candidate

  return new Date(candidate.getTime() + 7 * 24 * 60 * 60 * 1000)
}

function buildNextDateForGoogleDay(
  baseLocal: { year: number; month: number; day: number; googleDay: number },
  googleDay: number,
  hour: number,
  minute: number,
  utcOffsetMinutes: number,
) {
  const dayDelta = (googleDay - baseLocal.googleDay + 7) % 7
  const baseUtc = buildDateFromLocalParts(
    baseLocal.year,
    baseLocal.month,
    baseLocal.day,
    hour,
    minute,
    utcOffsetMinutes,
  )
  return new Date(baseUtc.getTime() + dayDelta * 24 * 60 * 60 * 1000)
}

function getCurrentLocalDateParts(utcOffsetMinutes = 0) {
  const localNow = new Date(Date.now() + utcOffsetMinutes * 60 * 1000)
  return {
    year: localNow.getUTCFullYear(),
    month: localNow.getUTCMonth() + 1,
    day: localNow.getUTCDate(),
    googleDay: localNow.getUTCDay(),
  }
}

function buildDateFromLocalParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  utcOffsetMinutes = 0,
) {
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - utcOffsetMinutes * 60 * 1000)
}

function buildTripDateAtMinutes(totalMinutes: number, utcOffsetMinutes = 0) {
  const baseLocal = getCurrentLocalDateParts(utcOffsetMinutes)
  const dayOffset = Math.floor(totalMinutes / (24 * 60))
  const minutesInDay = totalMinutes % (24 * 60)
  const hour = Math.floor(minutesInDay / 60)
  const minute = minutesInDay % 60
  return new Date(
    buildDateFromLocalParts(
      baseLocal.year,
      baseLocal.month,
      baseLocal.day,
      hour,
      minute,
      utcOffsetMinutes,
    ).getTime() +
      dayOffset * 24 * 60 * 60 * 1000,
  )
}

function dateToTripMinutes(date: Date, utcOffsetMinutes = 0) {
  const baseLocal = getCurrentLocalDateParts(utcOffsetMinutes)
  const localDate = new Date(date.getTime() + utcOffsetMinutes * 60 * 1000)
  const baseLocalMidnightMs = Date.UTC(baseLocal.year, baseLocal.month - 1, baseLocal.day)
  const targetLocalMs = Date.UTC(
    localDate.getUTCFullYear(),
    localDate.getUTCMonth(),
    localDate.getUTCDate(),
    localDate.getUTCHours(),
    localDate.getUTCMinutes(),
  )

  return Math.round((targetLocalMs - baseLocalMidnightMs) / (60 * 1000))
}

function getMinimumCandidateVisitMinutes(candidate: VerifiedPlaceCandidate) {
  return candidate.role === 'food'
    ? MIN_FOOD_CANDIDATE_VISIT_MINUTES
    : MIN_CANDIDATE_VISIT_MINUTES
}

function hasUsableOpeningOverlap(
  window: OpeningWindow,
  tripStart: Date,
  tripEnd: Date,
  minimumVisitMinutes: number,
) {
  const comfortableLeaveAt = new Date(window.closeAt.getTime() - CLOSING_BUFFER_MINUTES * 60 * 1000)
  const earliestArrivalAt = new Date(Math.max(window.openAt.getTime(), tripStart.getTime()))
  const latestLeaveAt = new Date(Math.min(comfortableLeaveAt.getTime(), tripEnd.getTime()))

  return latestLeaveAt.getTime() - earliestArrivalAt.getTime() >= minimumVisitMinutes * 60 * 1000
}

function getOpeningRangeExclusionReason(
  openingHours: OpeningHoursMetadata,
  tripWindow: ReturnType<typeof buildTripWindow>,
  minimumVisitMinutes: number,
) {
  if (!tripWindow) return 'no_usable_opening_window_for_minimum_visit_and_closing_buffer'

  const tripStart = buildTripDateAtMinutes(tripWindow.startMinutes, openingHours.utcOffsetMinutes)
  const tripEnd = buildTripDateAtMinutes(tripWindow.endMinutes, openingHours.utcOffsetMinutes)
  const minimumVisitMs = minimumVisitMinutes * 60 * 1000
  const hasOpeningOverlap = openingHours.windows.some((window) =>
    Math.min(window.closeAt.getTime(), tripEnd.getTime()) >
    Math.max(window.openAt.getTime(), tripStart.getTime()),
  )
  if (!hasOpeningOverlap) return 'no_opening_overlap'

  const hasMinimumVisitWithoutBuffer = openingHours.windows.some((window) => {
    const earliestArrivalAt = new Date(Math.max(window.openAt.getTime(), tripStart.getTime()))
    const latestLeaveAt = new Date(Math.min(window.closeAt.getTime(), tripEnd.getTime()))

    return latestLeaveAt.getTime() - earliestArrivalAt.getTime() >= minimumVisitMs
  })
  if (!hasMinimumVisitWithoutBuffer) return 'minimum_visit_duration'

  return 'closing_buffer'
}

function getFirstStopRejectionReason(
  candidate: VerifiedPlaceCandidate,
  tripWindow?: ReturnType<typeof buildTripWindow>,
) {
  if (!tripWindow) return null
  if (typeof candidate.distanceKm !== 'number') return 'distance_unknown'
  if (candidate.distanceKm > FIRST_STOP_MAX_DISTANCE_KM) return 'distance_over_2km'
  if (!candidate.openingHours?.isKnown) return 'unknown_opening_hours'
  if (candidate.openingHours.isNeverOpen) return 'never_open'

  const minimumVisitMinutes = getMinimumCandidateVisitMinutes(candidate)
  if (isCandidateOpenForVisit(candidate, tripWindow.startMinutes, minimumVisitMinutes)) {
    return null
  }

  return getOpeningVisitExclusionReason(
    candidate.openingHours,
    tripWindow.startMinutes,
    minimumVisitMinutes,
  )
}

function getOpeningVisitExclusionReason(
  openingHours: OpeningHoursMetadata,
  arrivalMinutes: number,
  durationMinutes: number,
) {
  const arrivalAt = buildTripDateAtMinutes(arrivalMinutes, openingHours.utcOffsetMinutes)
  const leaveAt = new Date(arrivalAt.getTime() + Math.max(0, durationMinutes) * 60 * 1000)
  const matchingRawWindow = openingHours.windows.find(
    (window) => arrivalAt >= window.openAt && arrivalAt < window.closeAt,
  )

  if (!matchingRawWindow) return 'no_opening_overlap'
  if (leaveAt <= matchingRawWindow.closeAt) return 'closing_buffer'

  return 'minimum_visit_duration'
}

function formatOpeningHoursSummary(openingHours?: OpeningHoursMetadata) {
  if (!openingHours || !openingHours.isKnown) return 'unknown'
  if (openingHours.isNeverOpen) return 'closed'

  const windows = openingHours.windows.slice(0, 3).map((window) => {
    const comfortableLeaveAt = new Date(window.closeAt.getTime() - CLOSING_BUFFER_MINUTES * 60 * 1000)
    return `${formatLocalTime(window.openAt, openingHours.utcOffsetMinutes)}-${formatLocalTime(
      window.closeAt,
      openingHours.utcOffsetMinutes,
    )}, leaveBy=${formatLocalTime(comfortableLeaveAt, openingHours.utcOffsetMinutes)}`
  })

  return windows.join('; ')
}

function formatLocalTime(date: Date, utcOffsetMinutes = 0) {
  const localDate = new Date(date.getTime() + utcOffsetMinutes * 60 * 1000)
  return `${String(localDate.getUTCHours()).padStart(2, '0')}:${String(
    localDate.getUTCMinutes(),
  ).padStart(2, '0')}`
}

async function searchPlaces(
  textQuery: string,
  options: {
    bias?: { lat: number; lng: number }
    maxResultCount?: number
    radiusMeters?: number
    cacheResults?: boolean
    rankByDistance?: boolean
    onOutcome?: (status: 'succeeded' | 'failed', count: number, placeIds?: string[]) => void
  } = {},
): Promise<GooglePlace[]> {
  if (!GOOGLE_PLACES_API_KEY) return []

  let observed = false
  try {
    const requestBody = {
      textQuery,
      languageCode: 'zh-TW',
      regionCode: 'TW',
      maxResultCount: options.maxResultCount ?? 5,
      ...(options.rankByDistance && options.bias ? { rankPreference: 'DISTANCE' } : {}),
      locationBias: options.bias
        ? {
            circle: {
              center: { latitude: options.bias.lat, longitude: options.bias.lng },
              radius: options.radiusMeters ?? MAIN_CANDIDATE_MAX_DISTANCE_KM * 1000,
            },
          }
        : undefined,
    }
    const sendSearch = (body: typeof requestBody) => googleFetch(SEARCH_TEXT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': GOOGLE_PLACES_API_KEY,
        'X-Goog-FieldMask': `places.${PLACES_FIELD_MASK.replaceAll(',', ',places.')}`,
      },
      body: JSON.stringify(body),
    })
    let response = await sendSearch(requestBody)
    if (response.status === 400 && requestBody.rankPreference) {
      response = await sendSearch({ ...requestBody, rankPreference: undefined })
    }

    if (!response.ok) { observed = true; options.onOutcome?.('failed', 0); return [] }

    const data = (await response.json()) as GooglePlacesResponse
    const places = data.places ?? []
    if (options.cacheResults !== false) places.forEach((place) => {
      if (place.id) placeDetailsCache.set(place.id, place)
    })

    observed = true
    options.onOutcome?.('succeeded', places.length, places.map(place => place.id))
    return places
  } finally {
    if (!observed) options.onOutcome?.('failed', 0)
  }
}

async function getPlaceById(placeId: string, options: { cacheResults?: boolean } = {}): Promise<GooglePlace | null> {
  if (!GOOGLE_PLACES_API_KEY || !placeId.trim()) return null

  if (options.cacheResults !== false && placeDetailsCache.has(placeId)) {
    recordEvidenceCache('places_details')
    return placeDetailsCache.get(placeId) ?? null
  }

  const response = await googleFetch(`${PLACE_DETAILS_URL}/${encodeURIComponent(placeId)}?languageCode=zh-TW`, {
    headers: {
      'X-Goog-Api-Key': GOOGLE_PLACES_API_KEY,
      'X-Goog-FieldMask': PLACES_FIELD_MASK,
    },
  })

  if (!response.ok) {
    if (options.cacheResults !== false) placeDetailsCache.set(placeId, null)
    return null
  }

  const place = (await response.json()) as GooglePlace
  if (options.cacheResults !== false) placeDetailsCache.set(placeId, place)
  return place
}

function googleFetch(url: string, init?: RequestInit) {
  return observeGoogleEvidenceCall(url, () => new Promise<Response>((resolve, reject) => {
    const headers = new Headers(init?.headers)
    const body = init?.body
    const req = https.request(
      url,
      {
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(headers.entries()),
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        res.on('end', () => {
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode ?? 500,
              statusText: res.statusMessage ?? '',
              headers: new Headers(
                Object.entries(res.headers).flatMap(([key, value]): [string, string][] =>
                  value === undefined ? [] : [[key, Array.isArray(value) ? value.join(', ') : String(value)]],
                ),
              ),
            }),
          )
        })
      },
    )

    req.setTimeout(15000, () => {
      req.destroy(new Error('Google API request timed out'))
    })
    req.on('error', reject)

    if (typeof body === 'string' || body instanceof Uint8Array) {
      req.write(body)
    } else if (body != null) {
      req.write(String(body))
    }

    req.end()
  }))
}

async function searchPlace(
  name: string,
  address: string,
  bias?: { lat: number; lng: number },
  placeId?: string,
): Promise<{ place: GooglePlace | null; reason?: PlacesValidationIssue }> {
  if (placeId?.trim()) {
    const place = await getPlaceById(placeId)

    if (!place) {
      return { place: null, reason: 'not_found' }
    }

    if (!isOperationalPlace(place)) {
      return { place: null, reason: 'closed' }
    }

    return { place }
  }

  const query = `${name} ${address}`.trim()
  if (!query) return { place: null, reason: 'not_found' }

  const places = await searchPlaces(query, { bias, maxResultCount: 3 })
  return pickBestPlaceMatch(name, address, places)
}

function pickBestPlaceMatch(
  name: string,
  address: string,
  places: GooglePlace[],
): { place: GooglePlace | null; reason?: PlacesValidationIssue } {
  if (places.length === 0) return { place: null, reason: 'not_found' }
  if (isGenericPlaceName(name)) return { place: null, reason: 'generic_name' }

  let best: { place: GooglePlace; score: number } | null = null
  let bestOperational: { place: GooglePlace; score: number } | null = null
  for (const place of places) {
    const score = scorePlaceMatch(name, address, place)
    if (!best || score > best.score) {
      best = { place, score }
    }
    if (isOperationalPlace(place) && (!bestOperational || score > bestOperational.score)) {
      bestOperational = { place, score }
    }
  }

  if (bestOperational && bestOperational.score >= MIN_PLACE_MATCH_SCORE) {
    return { place: bestOperational.place }
  }

  if (best && best.score >= MIN_PLACE_MATCH_SCORE && !isOperationalPlace(best.place)) {
    return { place: null, reason: 'closed' }
  }

  return { place: null, reason: 'low_similarity' }
}

function isOperationalPlace(place: GooglePlace): boolean {
  return !place.businessStatus || place.businessStatus === 'OPERATIONAL'
}

function isPlaceOpenForVisit(place: GooglePlace, arrivalMinutes: number, durationMinutes: number) {
  const openingHours = buildOpeningHoursMetadata(place)
  if (!openingHours || !openingHours.isKnown) return false
  if (openingHours.isNeverOpen) return false

  return isOpeningHoursUsableForVisit(openingHours, arrivalMinutes, durationMinutes)
}

function isOpeningHoursUsableForVisit(
  openingHours: OpeningHoursMetadata,
  arrivalMinutes: number,
  durationMinutes: number,
) {
  const arrivalAt = buildTripDateAtMinutes(arrivalMinutes, openingHours.utcOffsetMinutes)
  const leaveAt = new Date(arrivalAt.getTime() + Math.max(0, durationMinutes) * 60 * 1000)
  return openingHours.windows.some((window) => {
    const comfortableLeaveAt = new Date(window.closeAt.getTime() - CLOSING_BUFFER_MINUTES * 60 * 1000)
    return arrivalAt >= window.openAt && leaveAt <= comfortableLeaveAt
  })
}

function isOpeningHoursUsableForArrivalRange(
  openingHours: OpeningHoursMetadata,
  rangeStartMinutes: number,
  rangeEndMinutes: number,
  durationMinutes: number,
  tripEndMinutes: number,
) {
  const rangeStartAt = buildTripDateAtMinutes(rangeStartMinutes, openingHours.utcOffsetMinutes)
  const rangeEndAt = buildTripDateAtMinutes(rangeEndMinutes, openingHours.utcOffsetMinutes)
  const tripEndAt = buildTripDateAtMinutes(tripEndMinutes, openingHours.utcOffsetMinutes)
  const durationMs = Math.max(0, durationMinutes) * 60 * 1000

  // Slots constrain arrival, not the full visit. Complete the visit within one
  // opening window, its closing buffer and the trip end, even across slot edges.
  return openingHours.windows.some((window) => {
    const comfortableLeaveAt = new Date(window.closeAt.getTime() - CLOSING_BUFFER_MINUTES * 60 * 1000)
    const earliestArrivalAt = new Date(Math.max(window.openAt.getTime(), rangeStartAt.getTime()))
    const latestArrivalAt = new Date(
      Math.min(comfortableLeaveAt.getTime(), tripEndAt.getTime()) - durationMs,
    )

    return earliestArrivalAt < rangeEndAt && latestArrivalAt >= earliestArrivalAt
  })
}

function estimateStopArrivalMinutes(
  stops: Stop[],
  transportSegments: TripPlan['transportSegments'],
  input: TripInput,
) {
  if (!isCompleteTime(input.startTime)) return []

  const arrivals: number[] = []
  let currentMinutes = parseTimeToMinutes(input.startTime)

  stops.forEach((stop, index) => {
    arrivals[index] = currentMinutes

    const nextStop = stops[index + 1]
    if (!nextStop) return

    const segment = findTransportSegmentBetween(transportSegments ?? [], stop.id, nextStop.id, index)
    currentMinutes += Math.max(0, Number(stop.duration) || 0)
    currentMinutes += Math.max(0, Number(segment?.duration) || 0)
  })

  return arrivals
}

function estimateStopOffsetMinutes(
  stops: Stop[],
  transportSegments: TripPlan['transportSegments'],
) {
  const offsets: number[] = []
  let currentMinutes = 0

  stops.forEach((stop, index) => {
    offsets[index] = currentMinutes

    const nextStop = stops[index + 1]
    if (!nextStop) return

    const segment = findTransportSegmentBetween(transportSegments ?? [], stop.id, nextStop.id, index)
    currentMinutes += Math.max(0, Number(stop.duration) || 0)
    currentMinutes += Math.max(0, Number(segment?.duration) || 0)
  })

  return offsets
}

function estimateStopListTotalDuration(
  stops: Stop[],
  transportSegments: TripPlan['transportSegments'],
  offsets = estimateStopOffsetMinutes(stops, transportSegments),
) {
  const lastStop = stops[stops.length - 1]
  if (!lastStop) return 0

  return (offsets[stops.length - 1] ?? 0) + Math.max(0, Number(lastStop.duration) || 0)
}

function findTransportSegmentBetween(
  segments: TripPlan['transportSegments'],
  fromStopId: string,
  toStopId: string,
  index: number,
) {
  return (
    segments.find(
      (segment) => segment.fromStopId === fromStopId && segment.toStopId === toStopId,
    ) ?? segments[index]
  )
}

function scorePlaceMatch(name: string, address: string, place: GooglePlace): number {
  const nameScore = similarityScore(name, place.displayName.text)
  const addressScore =
    address && place.formattedAddress ? similarityScore(address, place.formattedAddress) : 0
  const exactNameBonus = normalizeText(name) === normalizeText(place.displayName.text) ? 0.35 : 0

  return Math.max(nameScore, nameScore * 0.75 + addressScore * 0.25 + exactNameBonus)
}

function isGenericPlaceName(name: string): boolean {
  const normalized = normalizeText(name)
  if (!normalized) return true

  const genericNames = new Set([
    '親民餐廳',
    '特色小吃',
    '在地小吃',
    '當地小吃',
    '附近餐廳',
    '平價餐廳',
    '咖啡廳',
    '甜點店',
    '景點',
    '公園',
    '夜市',
    '餐廳',
    '小吃',
    '美食',
    '午餐',
    '晚餐',
    '早午餐',
    '市集',
    '商圈',
  ].map(normalizeText))

  if (genericNames.has(normalized)) return true

  const genericPatterns = [
    /^(附近|周邊|在地|當地|特色|推薦|熱門|平價|親民|知名|有名).{0,8}(餐廳|小吃|美食|咖啡|甜點|景點|店)$/,
    /^.{0,6}(餐廳|小吃|美食|咖啡廳|甜點店|景點)$/,
  ]

  return genericPatterns.some((pattern) => pattern.test(name.trim()))
}

function similarityScore(a: string, b: string): number {
  const left = tokenizeForSimilarity(a)
  const right = tokenizeForSimilarity(b)
  if (left.size === 0 || right.size === 0) return 0

  let intersection = 0
  left.forEach((token) => {
    if (right.has(token)) intersection++
  })

  return intersection / Math.max(left.size, right.size)
}

function tokenizeForSimilarity(value: string): Set<string> {
  const normalized = normalizeText(value)
  const tokens = new Set<string>()
  const parts = normalized.match(/[a-z0-9]+|[\u4e00-\u9fff]/g) ?? []

  for (const part of parts) {
    tokens.add(part)
  }

  for (let index = 0; index < normalized.length - 1; index++) {
    const pair = normalized.slice(index, index + 2)
    if (/^[\u4e00-\u9fff]{2}$/.test(pair)) {
      tokens.add(pair)
    }
  }

  return tokens
}

function normalizeText(value: string): string {
  return value
    .toLocaleLowerCase('zh-TW')
    .replace(/[()[\]{}（）【】「」『』,，.。:：;；/\\|｜\s_-]+/g, '')
    .trim()
}

export function calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const earthRadiusKm = 6371
  const dLat = toRadians(lat2 - lat1)
  const dLon = toRadians(lon2 - lon1)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return earthRadiusKm * c
}

function isCompleteTime(value?: string) {
  return Boolean(value && /^\d{2}:\d{2}$/.test(value))
}

function parseTimeToMinutes(value: string) {
  const [hour, minute] = value.split(':').map(Number)
  return hour * 60 + minute
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180
}

async function validateStop(
  stop: Stop,
  context: ValidationContext,
  index: number,
  arrivalMinutes?: number,
): Promise<{ stop: Stop; issue?: PlacesValidationResult['issues'][number] }> {
  if (isGenericPlaceName(stop.name)) {
    return {
      stop,
      issue: {
        stopId: stop.id,
        stopName: stop.name,
        reason: 'generic_name',
      },
    }
  }

  const { place: googlePlace, reason } = await searchPlace(
    stop.name,
    stop.address,
    context.bias,
    stop.placeId,
  )
  if (!googlePlace) {
    return {
      stop,
      issue: {
        stopId: stop.id,
        stopName: stop.name,
        reason: reason ?? 'not_found',
      },
    }
  }

  if (context.enforceFirstStopDistance && index === 0 && context.bias && googlePlace.location) {
    const distanceKm = calculateDistance(
      context.bias.lat,
      context.bias.lng,
      googlePlace.location.latitude,
      googlePlace.location.longitude,
    )

    if (distanceKm > FIRST_STOP_MAX_DISTANCE_KM) {
      return {
        stop,
        issue: {
          stopId: stop.id,
          stopName: stop.name,
          reason: 'first_stop_too_far',
          distanceKm,
        },
      }
    }
  }

  if (
    context.input &&
    typeof arrivalMinutes === 'number' &&
    !isPlaceOpenForVisit(googlePlace, arrivalMinutes, Number(stop.duration) || 0)
  ) {
    const openingHours = buildOpeningHoursMetadata(googlePlace)
    return {
      stop,
      issue: {
        stopId: stop.id,
        stopName: stop.name,
        reason: openingHours?.isKnown ? 'outside_opening_hours' : 'unknown_opening_hours',
        ...describeOpeningHoursMismatch(
          googlePlace,
          arrivalMinutes,
          Number(stop.duration) || 0,
        ),
      },
    }
  }

  return {
    stop: {
      ...stop,
      name: googlePlace.displayName.text,
      address: googlePlace.formattedAddress,
      placeId: googlePlace.id,
      googleMapsUrl: buildGoogleMapsPlaceUrl(googlePlace),
      lat: googlePlace.location?.latitude,
      lng: googlePlace.location?.longitude,
    },
  }
}

function buildGoogleMapsPlaceUrl(place: Pick<GooglePlace, 'id' | 'googleMapsUri'>) {
  return place.googleMapsUri || `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(place.id)}`
}

export async function validateStopsWithPlaces(
  plan: TripPlan,
  bias?: { lat: number; lng: number },
  input?: TripInput,
): Promise<PlacesValidationResult> {
  if (!GOOGLE_PLACES_API_KEY) {
    return {
      validatedPlan: plan,
      invalidCount: 0,
      firstStopInvalid: false,
      validationPerformed: false,
      issues: [],
    }
  }

  const mainArrivalMinutes = input ? estimateStopArrivalMinutes(plan.stops, plan.transportSegments, input) : []
  const rainArrivalMinutes = input
    ? estimateStopArrivalMinutes(plan.rainBackup ?? [], plan.rainTransportSegments ?? [], input)
    : []

  const mainResults = await Promise.all(
    plan.stops.map((stop, index) =>
      validateStop(
        stop,
        { bias, enforceFirstStopDistance: true, input },
        index,
        mainArrivalMinutes[index],
      ),
    ),
  )

  const rainResults = await Promise.all(
    (plan.rainBackup ?? []).map((stop, index) =>
      validateStop(
        stop,
        { bias, enforceFirstStopDistance: false, input },
        index,
        rainArrivalMinutes[index],
      ),
    ),
  )

  const issues = [...mainResults, ...rainResults]
    .map((result) => result.issue)
    .filter((issue): issue is PlacesValidationResult['issues'][number] => Boolean(issue))

  const firstStopInvalid = Boolean(mainResults[0]?.issue)

  return {
    validatedPlan: {
      ...plan,
      stops: mainResults.map((result) => result.stop),
      rainBackup: rainResults.map((result) => result.stop),
    },
    invalidCount: issues.length,
    firstStopInvalid,
    validationPerformed: true,
    issues,
  }
}

// Read-only evidence for local duration comparisons. Never fills the cache or fetches.
export function getCachedOpeningHoursForDurationComparison(placeId: string) {
  const place = placeDetailsCache.get(placeId)
  return place ? buildOpeningHoursMetadata(place) : null
}

export async function validatePlanOpeningHours(
  plan: TripPlan,
  input: TripInput,
  options: { includeRainBackup?: boolean } = {},
): Promise<OpeningHoursValidationIssue[]> {
  if (!GOOGLE_PLACES_API_KEY) return []

  const mainIssues = await validateStopListOpeningHours(
    plan.stops ?? [],
    plan.transportSegments ?? [],
    input,
  )

  if (!options.includeRainBackup) {
    return mainIssues
  }

  const rainIssues = await validateStopListOpeningHours(
    plan.rainBackup ?? [],
    plan.rainTransportSegments ?? [],
    input,
  )

  return [...mainIssues, ...rainIssues]
}

export async function resolveOpeningHoursTimelineStart(
  plan: TripPlan,
  input: TripInput,
  options: { earliestStartMinutes?: number; startStepMinutes?: number } = {},
): Promise<OpeningHoursTimelineResolution> {
  if (!GOOGLE_PLACES_API_KEY || !isCompleteTime(input.startTime) || !isCompleteTime(input.endTime)) {
    return { startMinutes: null, issues: [] }
  }

  const originalStart = parseTimeToMinutes(input.startTime)
  let end = parseTimeToMinutes(input.endTime)
  if (end === originalStart) return { startMinutes: null, issues: [] }
  if (end < originalStart) end += 24 * 60

  const earliestStart = options.earliestStartMinutes ?? originalStart
  const startStepMinutes = Math.max(1, options.startStepMinutes ?? 1)
  const stops = plan.stops ?? []
  if (stops.length === 0) {
    return { startMinutes: snapMinutesUp(earliestStart, startStepMinutes), issues: [] }
  }

  const offsets = estimateStopOffsetMinutes(stops, plan.transportSegments ?? [])
  const totalDuration = estimateStopListTotalDuration(
    stops,
    plan.transportSegments ?? [],
    offsets,
  )
  const latestStart = end - totalDuration
  if (latestStart < earliestStart) {
    return { startMinutes: null, issues: [] }
  }

  const entries = await Promise.all(
    stops.map(async (stop, index) => ({
      stop,
      offset: offsets[index] ?? 0,
      place: stop.placeId ? await getPlaceById(stop.placeId) : null,
    })),
  )

  const blockingIssues: OpeningHoursValidationIssue[] = []
  const timelineIntervalSets: MinuteInterval[][] = []

  for (const entry of entries) {
    if (!entry.place) continue

    const openingHours = buildOpeningHoursMetadata(entry.place)
    const duration = Math.max(0, Number(entry.stop.duration) || 0)

    if (!openingHours || !openingHours.isKnown) {
      blockingIssues.push({
        stopId: entry.stop.id,
        stopName: entry.stop.name,
        reason: 'unknown_opening_hours',
        ...describeOpeningHoursMismatch(
          entry.place,
          earliestStart + entry.offset,
          duration,
        ),
      })
      continue
    }

    const startIntervals = getTimelineStartIntervalsForOpeningHours(
      openingHours,
      entry.offset,
      duration,
    )

    if (openingHours.isNeverOpen || startIntervals.length === 0) {
      blockingIssues.push({
        stopId: entry.stop.id,
        stopName: entry.stop.name,
        reason: 'outside_opening_hours',
        ...describeOpeningHoursMismatch(
          entry.place,
          earliestStart + entry.offset,
          duration,
        ),
      })
      continue
    }

    timelineIntervalSets.push(startIntervals)
  }

  if (blockingIssues.length > 0) {
    return { startMinutes: null, issues: blockingIssues }
  }

  let feasibleIntervals: MinuteInterval[] = [{ start: earliestStart, end: latestStart }]
  for (const intervalSet of timelineIntervalSets) {
    feasibleIntervals = intersectMinuteIntervals(feasibleIntervals, intervalSet)
    if (feasibleIntervals.length === 0) break
  }

  if (feasibleIntervals.length === 0) {
    return {
      startMinutes: null,
      issues: buildOpeningHoursIssuesForTimelineStart(entries, earliestStart),
    }
  }

  const snappedStart = findFirstSnappedMinuteInIntervals(feasibleIntervals, startStepMinutes)
  if (snappedStart === null) {
    return {
      startMinutes: null,
      issues: buildOpeningHoursIssuesForTimelineStart(entries, earliestStart),
    }
  }

  return {
    startMinutes: snappedStart,
    issues: [],
  }
}

async function validateStopListOpeningHours(
  stops: Stop[],
  transportSegments: TripPlan['transportSegments'],
  input: TripInput,
) {
  const arrivalMinutes = estimateStopArrivalMinutes(stops, transportSegments, input)
  const issues = await Promise.all(
    stops.map(async (stop, index): Promise<OpeningHoursValidationIssue | null> => {
      if (!stop.placeId || typeof arrivalMinutes[index] !== 'number') return null

      const place = await getPlaceById(stop.placeId)
      if (!place) return null

      const openingHours = buildOpeningHoursMetadata(place)
      if (!openingHours || !openingHours.isKnown) {
        return {
          stopId: stop.id,
          stopName: stop.name,
          reason: 'unknown_opening_hours',
          ...describeOpeningHoursMismatch(place, arrivalMinutes[index], Number(stop.duration) || 0),
        }
      }

      if (isPlaceOpenForVisit(place, arrivalMinutes[index], Number(stop.duration) || 0)) return null

      return {
        stopId: stop.id,
        stopName: stop.name,
        reason: 'outside_opening_hours',
        ...describeOpeningHoursMismatch(place, arrivalMinutes[index], Number(stop.duration) || 0),
      }
    }),
  )

  return issues.filter((issue): issue is OpeningHoursValidationIssue => Boolean(issue))
}

function getTimelineStartIntervalsForOpeningHours(
  openingHours: OpeningHoursMetadata,
  stopOffsetMinutes: number,
  durationMinutes: number,
) {
  const intervals = openingHours.windows
    .map((window) => {
      const openMinutes = dateToTripMinutes(window.openAt, openingHours.utcOffsetMinutes)
      const comfortableLeaveMinutes = dateToTripMinutes(
        new Date(window.closeAt.getTime() - CLOSING_BUFFER_MINUTES * 60 * 1000),
        openingHours.utcOffsetMinutes,
      )

      return {
        start: openMinutes - stopOffsetMinutes,
        end: comfortableLeaveMinutes - Math.max(0, durationMinutes) - stopOffsetMinutes,
      }
    })
    .filter((interval) => interval.end >= interval.start)

  return mergeMinuteIntervals(intervals)
}

function intersectMinuteIntervals(left: MinuteInterval[], right: MinuteInterval[]) {
  const intersections: MinuteInterval[] = []

  for (const leftInterval of left) {
    for (const rightInterval of right) {
      const start = Math.max(leftInterval.start, rightInterval.start)
      const end = Math.min(leftInterval.end, rightInterval.end)
      if (end >= start) intersections.push({ start, end })
    }
  }

  return mergeMinuteIntervals(intersections)
}

function mergeMinuteIntervals(intervals: MinuteInterval[]) {
  const sorted = intervals
    .filter((interval) => Number.isFinite(interval.start) && Number.isFinite(interval.end))
    .sort((left, right) => left.start - right.start)

  const merged: MinuteInterval[] = []
  for (const interval of sorted) {
    const previous = merged[merged.length - 1]
    if (previous && interval.start <= previous.end) {
      previous.end = Math.max(previous.end, interval.end)
    } else {
      merged.push({ ...interval })
    }
  }

  return merged
}

function findFirstSnappedMinuteInIntervals(intervals: MinuteInterval[], stepMinutes: number) {
  for (const interval of intervals) {
    const snapped = snapMinutesUp(interval.start, stepMinutes)
    if (snapped <= interval.end) return snapped
  }

  return null
}

function snapMinutesUp(minutes: number, stepMinutes: number) {
  return Math.ceil(minutes / stepMinutes) * stepMinutes
}

function buildOpeningHoursIssuesForTimelineStart(
  entries: Array<{ stop: Stop; offset: number; place: GooglePlace | null }>,
  timelineStartMinutes: number,
) {
  return entries
    .map((entry) => {
      if (!entry.place) return null
      return buildOpeningHoursIssue(
        entry.stop,
        entry.place,
        timelineStartMinutes + entry.offset,
        Math.max(0, Number(entry.stop.duration) || 0),
      )
    })
    .filter((issue): issue is OpeningHoursValidationIssue => Boolean(issue))
}

function buildOpeningHoursIssue(
  stop: Stop,
  place: GooglePlace,
  arrivalMinutes: number,
  durationMinutes: number,
): OpeningHoursValidationIssue | null {
  const openingHours = buildOpeningHoursMetadata(place)

  if (!openingHours || !openingHours.isKnown) {
    return {
      stopId: stop.id,
      stopName: stop.name,
      reason: 'unknown_opening_hours',
      ...describeOpeningHoursMismatch(place, arrivalMinutes, durationMinutes),
    }
  }

  if (openingHours.isNeverOpen || !isOpeningHoursUsableForVisit(openingHours, arrivalMinutes, durationMinutes)) {
    return {
      stopId: stop.id,
      stopName: stop.name,
      reason: 'outside_opening_hours',
      ...describeOpeningHoursMismatch(place, arrivalMinutes, durationMinutes),
    }
  }

  return null
}

function describeOpeningHoursMismatch(
  place: GooglePlace,
  arrivalMinutes: number,
  durationMinutes: number,
) {
  const openingHours = buildOpeningHoursMetadata(place)
  const utcOffsetMinutes = openingHours?.utcOffsetMinutes ?? place.utcOffsetMinutes
  const arrivalAt = buildTripDateAtMinutes(arrivalMinutes, utcOffsetMinutes)
  const leaveAt = new Date(arrivalAt.getTime() + Math.max(0, durationMinutes) * 60 * 1000)

  return {
    arrivalTime: formatLocalTime(arrivalAt, utcOffsetMinutes),
    leaveTime: formatLocalTime(leaveAt, utcOffsetMinutes),
    openingWindows: openingHours?.windows.slice(0, 4).map((window) => {
      const leaveBy = new Date(window.closeAt.getTime() - CLOSING_BUFFER_MINUTES * 60 * 1000)
      return `${formatLocalTime(window.openAt, utcOffsetMinutes)}-${formatLocalTime(window.closeAt, utcOffsetMinutes)} leaveBy=${formatLocalTime(leaveBy, utcOffsetMinutes)}`
    }),
  }
}
