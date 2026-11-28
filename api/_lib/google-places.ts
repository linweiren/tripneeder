/// <reference types="node" />
import { recordCoverageSearch, type SearchObservation } from './trip-coverage-v2.js'

import https from 'node:https'
import { observeGoogleEvidenceCall, recordEvidenceCache } from './trip-acceptance-evidence.js'
import type { PlanType, TripPlan, Stop, TripInput } from '../../src/types/trip.js'
import type { GenerateTripPlansRequest, Persona } from '../../src/services/ai/types.js'
import type { PreferenceProfile } from '../../src/services/personalization/preferenceProfile.js'
import { getMealSuitability } from '../../src/services/ai/mealSuitability.js'
import { CANDIDATE_TYPES_PROMPT_GUIDANCE, getCandidateTypesPromptEvidence } from './candidate-types-prompt-evidence.js'
import { resolveCandidateRankingContext, type CandidateRankingContext } from './candidate-ranking-context.js'
import { getRequiredMealWindows } from './trip-planning-rules.js'
import { buildTdxPlaceSearchQueries } from './tdx-place-seeds.js'
import {
  getPersonalizedCandidateScore,
  type PersonalizationCandidateBoost,
} from './personalization-candidate-boost.js'

const GOOGLE_PLACES_API_KEY = process.env.GOOGLE_PLACES_API_KEY
const SEARCH_TEXT_URL = 'https://places.googleapis.com/v1/places:searchText'
const PLACE_DETAILS_URL = 'https://places.googleapis.com/v1/places'
export const FIRST_STOP_MAX_DISTANCE_KM = 2
const MAIN_CANDIDATE_MAX_DISTANCE_KM = 5
const MIN_FIRST_STOP_CANDIDATES = 4
const MIN_ACTIVITY_CANDIDATES = 12
const MIN_MAIN_ACTIVITY_GAP_CANDIDATES = 9
const MIN_MEAL_GAP_CANDIDATES = 6
const MIN_CAFE_DESSERT_GAP_CANDIDATES = 4
const MAX_REGION_CACHE_HYDRATION = 8
const MAX_REGION_CACHE_PLACE_IDS = 100
const REGION_CACHE_TIMEOUT_MS = 2_000
const MIN_INDOOR_CANDIDATES = 8
const MAX_INITIAL_SEARCH_QUERIES = 17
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
  focusDistanceKm?: number
  rating?: number
  reviewCount?: number
  types?: string[]
  role?: 'food' | 'main_activity' | 'open_space' | 'shopping' | 'short_visit'
  foodSubtype?: 'cafe' | 'dessert' | 'restaurant' | 'snack'
  score?: number
  openingHours?: OpeningHoursMetadata
  openingHoursSummary?: string
  availabilitySlots?: string[]
  planScores?: Partial<Record<PlanType, number>>
  lat?: number
  lng?: number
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
  needsCafeDessert: boolean
  needsMainActivity: boolean
  needsIndoor: boolean
  needsEvening: boolean
}

export type NearbyPlaceCandidates = {
  firstStopCandidates: VerifiedPlaceCandidate[]
  otherCandidates: VerifiedPlaceCandidate[]
  allCandidates: VerifiedPlaceCandidate[]
  choiceTargetCount?: number
  parksRequested?: boolean
  featuredPlaceId?: string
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
  recentPlaceIds?: ReadonlySet<string>
  diversitySeed?: string
  regionPlaceIdCache?: {
    load: (regionKey: string) => Promise<string[]>
    save: (regionKey: string, placeIds: string[]) => Promise<void>
  }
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
    relax: 'peaceful teahouses cafes spas wellness',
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
    no_full_meals: 'light food snacks',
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
  const effectiveOptions: CandidatePersonalizationOptions = {
    ...options,
    recentPlaceIds: options.recentPlaceIds ?? new Set(request.recentPlaceIds ?? []),
    diversitySeed: options.diversitySeed ?? request.generationId ?? `${Date.now()}`,
  }
  const pool = await getNearbyPlaceCandidatesCore(request, debugSink, effectiveOptions, observations)
  const regionKey = getRegionPlaceCacheKey(request.input)
  if (regionKey && effectiveOptions.regionPlaceIdCache) {
    const placeIds = pool.allCandidates
      .filter((candidate) => candidate.openingHours?.isKnown && !candidate.openingHours.isNeverOpen)
      .map((candidate) => candidate.placeId)
      .filter(Boolean)
      .slice(0, MAX_REGION_CACHE_PLACE_IDS)
    if (placeIds.length) {
      try {
        await withRegionCacheTimeout(effectiveOptions.regionPlaceIdCache.save(regionKey, placeIds))
      } catch (error) {
        console.warn('Regional place ID cache write failed:', error)
      }
    }
  }
  recordCoverageSearch(pool, observations)
  return pool
}

function withRegionCacheTimeout<T>(operation: Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => reject(new Error('Regional place ID cache timed out')), REGION_CACHE_TIMEOUT_MS)
    operation.then(
      (value) => { clearTimeout(timeoutId); resolve(value) },
      (error) => { clearTimeout(timeoutId); reject(error) },
    )
  })
}

function withOptionalSourceTimeout<T>(operation: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timeoutId = setTimeout(() => resolve(fallback), timeoutMs)
    operation.then(
      (value) => { clearTimeout(timeoutId); resolve(value) },
      () => { clearTimeout(timeoutId); resolve(fallback) },
    )
  })
}

function getRegionPlaceCacheKey(input: TripInput) {
  const { lat, lng } = input.location
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null
  }
  return `${lat.toFixed(2)},${lng.toFixed(2)}`
}

async function loadCachedRegionPlaces(
  input: TripInput,
  options: CandidatePersonalizationOptions,
  excludedPlaceIds: Set<string>,
) {
  const regionKey = getRegionPlaceCacheKey(input)
  if (!regionKey || !options.regionPlaceIdCache) return []

  try {
    const cachedIds = await withRegionCacheTimeout(options.regionPlaceIdCache.load(regionKey))
    const placeIds = Array.from(new Set(cachedIds
      .filter((placeId): placeId is string => typeof placeId === 'string')
      .map((placeId) => placeId.trim())
      .filter((placeId) => placeId.length > 0 && placeId.length <= 180 && !excludedPlaceIds.has(placeId))))
      .slice(0, MAX_REGION_CACHE_HYDRATION)
    const settled = await Promise.allSettled(placeIds.map((placeId) => getPlaceById(placeId)))
    return settled.flatMap((result) => {
      if (result.status !== 'fulfilled' || !result.value || !isOperationalPlace(result.value) || !isTaiwanPlace(result.value)) {
        return []
      }
      return [result.value]
    })
  } catch (error) {
    console.warn('Regional place ID cache read failed:', error)
    return []
  }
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
  const searchScope = getSearchScopeForInput(input)
  const queryPlan = buildCandidateSearchQueryPlan(input, request.persona)
  const queries = queryPlan.queries
  const calls = { initial: 0, gap: 0, firstStop: 0, supplement: 0 }
  const executedQueries = new Set<string>()
  const searchMetrics = { rawResults: 0, uniquePlaces: 0, eligibleCandidates: 0 }
  let supplementDecision = 'not_considered'
  const queryKey = (query: string, radius: number, bias = lat && lng ? { lat, lng } : undefined) =>
    JSON.stringify([query, bias?.lat, bias?.lng, radius])
  const searchCandidates = (
    query: string,
    radius: number,
    stage: keyof typeof calls,
    bias = lat && lng ? { lat, lng } : undefined,
  ) => {
    calls[stage]++
    executedQueries.add(queryKey(query, radius, bias))
    return searchPlaces(query, {
      bias,
      maxResultCount: 20,
      radiusMeters: radius,
      cacheResults: stage !== 'supplement',
      onOutcome: (status, count, placeIds) => {
        searchMetrics.rawResults += count
        observations.push({ stage, query, radiusMeters: radius, status, count, placeIds })
      },
    })
  }
  debugSink?.recordQueryPlan({ phase: 'initial', ...queryPlan })

  try {
    const results = await Promise.all(
      queries.map(async (textQuery) => {
        const queryPlaces = await searchCandidates(textQuery, searchScope.primaryRadiusKm * 1000, 'initial')
        debugSink?.recordQueryResult({
          phase: 'initial',
          query: textQuery,
          rawPlaceCount: queryPlaces.length,
        })
        return queryPlaces
      }),
    )
    let places = dedupePlaces(results.flat())
    searchMetrics.uniquePlaces = places.length

    if (places.length === 0) {
      const cachedPlaces = await loadCachedRegionPlaces(input, options, new Set())
      places = dedupePlaces(cachedPlaces)
      searchMetrics.uniquePlaces = places.length
      if (places.length === 0) {
        supplementDecision = 'empty_baseline'
        return { firstStopCandidates: [], otherCandidates: [], allCandidates: [] }
      }
    }

    const tripWindow = buildTripWindow(input)
    let candidates = prepareCandidates(places, input, tripWindow, lat, lng, debugSink, options)
    searchMetrics.eligibleCandidates = candidates.length
    let candidateGaps = getCandidateGaps(candidates, input)
    if (Object.values(candidateGaps).some(Boolean)) {
      const knownPlaceIds = new Set(places.map((place) => place.id).filter(Boolean))
      const cachedPlaces = await loadCachedRegionPlaces(input, options, knownPlaceIds)
      if (cachedPlaces.length) {
        places = dedupePlaces([...places, ...cachedPlaces])
        searchMetrics.uniquePlaces = places.length
        candidates = prepareCandidates(places, input, tripWindow, lat, lng, debugSink, options)
        searchMetrics.eligibleCandidates = candidates.length
        candidateGaps = getCandidateGaps(candidates, input)
      }
    }
    const generalGapQueries = buildCandidateGapSearchQueries(input, request.persona, candidateGaps)
    const featuredCandidate = input.featuredPlaceName
      ? findFeaturedPlaceCandidate(candidates, input.featuredPlaceName)
      : null
    const featuredNearbyQueries = featuredCandidate && typeof featuredCandidate.lat === 'number' &&
      typeof featuredCandidate.lng === 'number'
      ? [
          `${featuredCandidate.name} 附近 體驗活動 博物館 展覽 商圈 景點`,
          `${featuredCandidate.name} 附近 餐廳 特色料理 美食`,
          `${featuredCandidate.name} 附近 咖啡廳 甜點店 烘焙坊`,
        ]
      : []
    const tdxGapQueriesPromise = candidateGaps.needsMainActivity || candidateGaps.needsFood || candidateGaps.needsCafeDessert
      ? withOptionalSourceTimeout(buildTdxPlaceSearchQueries(input, searchScope.expandedRadiusKm, {
          includeAttractions: candidateGaps.needsMainActivity,
          includeRestaurants: candidateGaps.needsFood || candidateGaps.needsCafeDessert,
          includeOutdoor: shouldIncludeOutdoorPlaces(input),
          excludedNames: places.map((place) => place.displayName.text),
          diversitySeed: request.generationId,
        }), 3_500, [])
      : Promise.resolve([] as string[])
    const expansionQueries = buildCandidatePoolExpansionQueries(input, candidates, executedQueries)
    const generalAndExpansionQueries = Array.from(new Set([...generalGapQueries, ...expansionQueries]))
    const knownPlaceIds = new Set(places.map((place) => place.id).filter(Boolean))
    const searchQueryPlaces = async (textQuery: string) => {
      const queryPlaces = await searchCandidates(textQuery, searchScope.expandedRadiusKm * 1000, 'gap')
      debugSink?.recordQueryResult({ phase: 'gap', query: textQuery, rawPlaceCount: queryPlaces.length })
      return queryPlaces
    }
    const featuredGapResultsPromise = featuredCandidate && typeof featuredCandidate.lat === 'number' &&
      typeof featuredCandidate.lng === 'number'
      ? Promise.all(featuredNearbyQueries.map(async query => {
          const queryPlaces = await searchCandidates(query, Math.min(searchScope.expandedRadiusKm, 8) * 1000,
            'gap', { lat: featuredCandidate.lat!, lng: featuredCandidate.lng! })
          debugSink?.recordQueryResult({ phase: 'gap', query, rawPlaceCount: queryPlaces.length })
          return queryPlaces
        }))
      : Promise.resolve([] as GooglePlace[][])
    const [tdxGapQueries, generalGapResults, featuredGapResults] = await Promise.all([
      tdxGapQueriesPromise,
      Promise.all(generalAndExpansionQueries.map(searchQueryPlaces)),
      featuredGapResultsPromise,
    ])
    const generalQuerySet = new Set(generalAndExpansionQueries)
    const tdxOnlyQueries = tdxGapQueries.filter(query => !generalQuerySet.has(query))
    const tdxGapResults = await Promise.all(tdxOnlyQueries.map(searchQueryPlaces))
    const gapQueries = Array.from(new Set([...tdxGapQueries, ...generalAndExpansionQueries, ...featuredNearbyQueries]))

    if (gapQueries.length > 0) {
      debugSink?.recordQueryPlan({
        phase: 'gap',
        queries: gapQueries,
        requestedQueryCount: gapQueries.length,
        queryLimit: null,
        truncated: false,
      })
      const newPlaces = dedupePlaces([...generalGapResults, ...tdxGapResults, ...featuredGapResults].flat()).filter(
        (place) => place.id && !knownPlaceIds.has(place.id),
      )

      if (newPlaces.length > 0) {
        places = dedupePlaces([...places, ...newPlaces])
        searchMetrics.uniquePlaces = places.length
        candidates = prepareCandidates(places, input, tripWindow, lat, lng, debugSink, options)
        searchMetrics.eligibleCandidates = candidates.length
      }
    }

    let expansionQueryCount = expansionQueries.length
    while (getPromptEligibleCandidateCount(candidates, input) < getCandidateChoiceTarget(input) &&
      expansionQueryCount < searchScope.maxExpansionQueries) {
      const nextQueries = buildCandidatePoolExpansionQueries(input, candidates, executedQueries)
        .slice(0, Math.min(3, searchScope.maxExpansionQueries - expansionQueryCount))
      if (!nextQueries.length) break
      expansionQueryCount += nextQueries.length
      const knownPlaceIds = new Set(places.map((place) => place.id).filter(Boolean))
      const expansionResults = await Promise.all(nextQueries.map(async (textQuery) => {
        const queryPlaces = await searchCandidates(textQuery, searchScope.expandedRadiusKm * 1000, 'gap')
        debugSink?.recordQueryResult({ phase: 'gap', query: textQuery, rawPlaceCount: queryPlaces.length })
        return queryPlaces
      }))
      const newPlaces = dedupePlaces(expansionResults.flat()).filter(
        (place) => place.id && !knownPlaceIds.has(place.id),
      )
      if (!newPlaces.length) continue
      places = dedupePlaces([...places, ...newPlaces])
      searchMetrics.uniquePlaces = places.length
      candidates = prepareCandidates(places, input, tripWindow, lat, lng, debugSink, options)
      searchMetrics.eligibleCandidates = candidates.length
    }
    const availablePromptCandidates = getPromptEligibleCandidateCount(candidates, input)
    const promptCandidateTarget = getCandidateChoiceTarget(input)
    console.info('[candidate-pool-capacity]', {
      available: availablePromptCandidates,
      target: promptCandidateTarget,
      targetReached: availablePromptCandidates >= promptCandidateTarget,
    })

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
          searchMetrics.uniquePlaces = places.length
          candidates = prepareCandidates(places, input, tripWindow, lat, lng, debugSink, options)
          searchMetrics.eligibleCandidates = candidates.length
        }
      }
    }

    logCandidatePoolSummary(input, candidates, candidateGaps, gapQueries.length)
    if (input.featuredPlaceName) {
      const featured = findFeaturedPlaceCandidate(candidates, input.featuredPlaceName)
      if (featured && typeof featured.lat === 'number' && typeof featured.lng === 'number') {
        candidates = candidates.map(candidate => {
          if (typeof candidate.lat !== 'number' || typeof candidate.lng !== 'number') return candidate
          const focusDistanceKm = calculateDistance(featured.lat!, featured.lng!, candidate.lat, candidate.lng)
          return {
            ...candidate,
            focusDistanceKm,
            score: (candidate.score ?? 0) - Math.min(36, focusDistanceKm * 4),
          }
        }).sort(compareCandidates)
      }
    }

    const baseline = buildNearbyCandidatePools(candidates, input)
    const decision = getCandidateSupplementPlan(baseline, input)
    supplementDecision = decision.reason
    if (!decision.plan) return baseline
    const plan = decision.plan
    const query = plan.theme === 'culture'
      ? buildSearchQuery(input, request.persona).replace(`${input.location.name} attractions`.trim(),
        `${input.location.name} 博物館 美術館 museum art gallery`.trim())
      : plan.theme === 'coffee' ? '咖啡廳 cafe' : '公園 步道 park trail'
    const radius = searchScope.primaryRadiusKm * 1000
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
      }, options)
      searchMetrics.uniquePlaces = places.length + added.length
      searchMetrics.eligibleCandidates = proposed.length
      const supplemented = buildNearbyCandidatePools(proposed, input)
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
      total: calls.initial + calls.gap + calls.firstStop + calls.supplement, supplementDecision,
      ...searchMetrics,
      filteredOut: Math.max(0, searchMetrics.uniquePlaces - searchMetrics.eligibleCandidates),
    })
  }
}

function buildNearbyCandidatePools(candidates: VerifiedPlaceCandidate[], input: TripInput): NearbyPlaceCandidates {
  const firstStopCandidates = getFirstStopCandidates(candidates, input)
  const searchScope = getSearchScopeForInput(input)
  const backupCandidates = candidates.filter(
    (candidate) =>
      typeof candidate.distanceKm !== 'number' ||
      candidate.distanceKm <= searchScope.expandedRadiusKm,
  )
  const otherCandidates = backupCandidates
  const featuredPlaceId = input.featuredPlaceName
    ? findFeaturedPlaceCandidate(candidates, input.featuredPlaceName)?.placeId
    : undefined

  return {
    firstStopCandidates,
    otherCandidates,
    allCandidates: candidates,
    choiceTargetCount: getCandidateChoiceTarget(input),
    parksRequested: shouldIncludeOutdoorPlaces(input),
    featuredPlaceId,
  }
}

function findFeaturedPlaceCandidate(candidates: VerifiedPlaceCandidate[], requestedName: string) {
  const requested = normalizeFeaturedPlaceName(requestedName)
  if (requested.length < 2) return null
  return candidates
    .filter(candidate => {
      const name = normalizeFeaturedPlaceName(candidate.name)
      return name === requested || name.includes(requested) || requested.includes(name)
    })
    .sort((left, right) => {
      const leftName = normalizeFeaturedPlaceName(left.name)
      const rightName = normalizeFeaturedPlaceName(right.name)
      return Number(rightName === requested) - Number(leftName === requested) ||
        (right.score ?? 0) - (left.score ?? 0)
    })[0] ?? null
}

function normalizeFeaturedPlaceName(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase('zh-TW').replace(/[\s\p{P}\p{S}]/gu, '')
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
) {
  const rankingContext = resolveCandidateRankingContext(input)
  const debugCandidates: CandidateDebugPlace[] = []
  const candidates = places.flatMap((place) => {
    const candidate = toVerifiedPlaceCandidate(place, lat, lng)
    if (!candidate) {
      debugCandidates.push(toExcludedDebugPlace(place, lat, lng))
      return []
    }

    if (isDrinkShopCandidate(candidate)) {
      debugCandidates.push(toCandidateDebugPlace(candidate, true, 'drink_shop_category_removed', tripWindow))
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
      options,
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
  const preferredPlans = buildPreferredPlanLabels(selection)
  const nearStops = selection.nearStops.map((candidate) => formatCandidateForPrompt(candidate, {
    preferredPlan: 'Shared',
  }))
  const foodStops = selection.foodStops.map((candidate) => formatCandidateForPrompt(candidate, {
    preferredPlan: preferredPlans.get(candidate.placeId) ?? 'Shared',
  }))
  const mainStops = selection.mainStops.map((candidate) => formatCandidateForPrompt(candidate, {
    preferredPlan: preferredPlans.get(candidate.placeId) ?? 'Shared',
  }))
  const fallbackStops = selection.fallbackStops.map((candidate) => formatCandidateForPrompt(candidate, {
    preferredPlan: 'Shared',
  }))

  const sections: string[] = []
  sections.push(
    `候選地點池：本次提供 ${selection.promptCandidates.length} 個已確認可在行程時段使用的地點，目標至少 ${candidates.choiceTargetCount ?? 31} 個；僅能從下列候選中安排，並依類型、營業時間與路線挑選。`,
  )
  if (nearStops.length > 0) {
    sections.push(
      `FIRST_STOP_CANDIDATES_WITHIN_${FIRST_STOP_MAX_DISTANCE_KM}KM:\n${JSON.stringify(nearStops, null, 2)}`,
    )
  }
  if (foodStops.length > 0) {
    sections.push(`FOOD_CANDIDATES:\n${JSON.stringify(foodStops, null, 2)}`)
  }
  if (mainStops.length > 0) {
    sections.push(`MAIN_ACTIVITY_CANDIDATES:\n${JSON.stringify(mainStops, null, 2)}`)
  } else if (fallbackStops.length > 0) {
    sections.push(`MAIN_ACTIVITY_CANDIDATES:\n${JSON.stringify(fallbackStops, null, 2)}`)
  }

  if (selection.promptCandidates.some(candidate => getCandidateTypesPromptEvidence(candidate.types).length)) {
    sections.push(CANDIDATE_TYPES_PROMPT_GUIDANCE)
  }
  return sections.join('\n\n')
}

export function getPromptCandidateSelection(
  candidates: NearbyPlaceCandidates,
): PromptCandidateSelection {
  const usedPlaceIds = new Set<string>()
  const choiceTarget = Math.max(31, candidates.choiceTargetCount ?? PROMPT_NEAR_CANDIDATE_LIMIT +
    PROMPT_FOOD_CANDIDATE_LIMIT + PROMPT_ACTIVITY_CANDIDATE_LIMIT)
  const nearLimit = Math.min(PROMPT_NEAR_CANDIDATE_LIMIT, Math.max(4, Math.round(choiceTarget * 0.18)))
  const foodLimit = Math.max(PROMPT_FOOD_CANDIDATE_LIMIT, Math.round(choiceTarget * 0.32))
  const activityLimit = Math.max(PROMPT_ACTIVITY_CANDIDATE_LIMIT, choiceTarget - nearLimit - foodLimit)
  const nearStops = uniqueEligiblePromptCandidates(candidates.firstStopCandidates, usedPlaceIds)
    .slice(0, nearLimit)
  addPromptCandidateIds(usedPlaceIds, nearStops)

  const foodPool = uniqueEligiblePromptCandidates(
    candidates.otherCandidates.filter((candidate) => candidate.role === 'food'),
    usedPlaceIds,
  )
  const foodStops = selectBucketedPromptCandidates(foodPool, {
    limit: foodLimit,
    cafeDessertLimit: Math.max(PROMPT_FOOD_CAFE_DESSERT_LIMIT, Math.ceil(foodLimit * 0.55)),
    bucketMinimums: [
      { matches: isNonCafeFoodCandidate, minimum: 3 },
      { matches: isCafeDessertCandidate, minimum: 1 },
      { matches: isLocalLifestylePromptCandidate, minimum: 1 },
    ],
  })
  addPromptCandidateIds(usedPlaceIds, foodStops)

  const selectedBeforeActivities = [...nearStops, ...foodStops]
  const activityPool = uniqueEligiblePromptCandidates(
    candidates.otherCandidates.filter((candidate) =>
      ['main_activity', 'open_space', 'shopping'].includes(candidate.role ?? ''),
    ),
    usedPlaceIds,
  )
  if (!candidates.parksRequested) {
    activityPool.sort((left, right) => Number(isParkLikeCandidate(left)) - Number(isParkLikeCandidate(right)))
  }
  const activityBuckets: PromptBucketMinimum[] = [
    {
      matches: isLocalLifestylePromptCandidate,
      minimum: getRemainingBucketMinimum(
        selectedBeforeActivities,
        isLocalLifestylePromptCandidate,
        PROMPT_LOCAL_CANDIDATE_MINIMUM,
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
    {
      matches: isPlayPromptCandidate,
      minimum: getRemainingBucketMinimum(
        selectedBeforeActivities,
        isPlayPromptCandidate,
        1,
      ),
    },
  ]
  if (candidates.parksRequested) {
    activityBuckets.push({
      matches: isOutdoorPromptCandidate,
      minimum: getRemainingBucketMinimum(
        selectedBeforeActivities,
        isOutdoorPromptCandidate,
        PROMPT_ACTIVITY_BUCKET_MINIMUM,
      ),
    })
  }
  const mainStops = selectBucketedPromptCandidates(activityPool, {
    limit: activityLimit,
    cafeDessertLimit: Math.max(PROMPT_ACTIVITY_CAFE_DESSERT_LIMIT, Math.ceil(activityLimit * 0.08)),
    bucketMinimums: activityBuckets,
  })
  addPromptCandidateIds(usedPlaceIds, mainStops)

  const fallbackStops =
    mainStops.length > 0
      ? []
      : selectBucketedPromptCandidates(
          uniqueEligiblePromptCandidates(
            candidates.otherCandidates.filter(
              (candidate) => !['food', 'short_visit'].includes(candidate.role ?? ''),
            ),
            usedPlaceIds,
          ),
          {
            limit: activityLimit,
            cafeDessertLimit: PROMPT_ACTIVITY_CAFE_DESSERT_LIMIT,
            bucketMinimums: [],
          },
        )
  const activityStops = mainStops.length > 0 ? mainStops : fallbackStops
  const selectedIds = new Set([...nearStops, ...foodStops, ...activityStops].map((candidate) => candidate.placeId))
  const featuredCandidate = candidates.featuredPlaceId
    ? candidates.allCandidates.find(candidate => candidate.placeId === candidates.featuredPlaceId)
    : undefined
  if (featuredCandidate && !selectedIds.has(featuredCandidate.placeId)) {
    selectedIds.add(featuredCandidate.placeId)
    if (featuredCandidate.role === 'food') foodStops.push(featuredCandidate)
    else activityStops.push(featuredCandidate)
  }
  const additionalCandidates = uniqueEligiblePromptCandidates(
    candidates.otherCandidates.filter((candidate) =>
      ['food', 'main_activity', 'open_space', 'shopping'].includes(candidate.role ?? ''),
    ),
    selectedIds,
  )
  const activityDestination = mainStops.length > 0 ? mainStops : fallbackStops
  for (const candidate of additionalCandidates) {
    if (selectedIds.size >= choiceTarget) break
    selectedIds.add(candidate.placeId)
    if (candidate.role === 'food') foodStops.push(candidate)
    else activityDestination.push(candidate)
  }

  return {
    nearStops,
    foodStops,
    mainStops,
    fallbackStops,
    promptCandidates: [...nearStops, ...foodStops, ...activityStops],
  }
}

function buildPreferredPlanLabels(selection: PromptCandidateSelection) {
  const labels = new Map<string, string>()
  const planOrder = ['Safe', 'Balanced', 'Explore']
  ;[selection.foodStops, selection.mainStops].forEach((group) => {
    group.forEach((candidate, index) => {
      if (index < 9) labels.set(candidate.placeId, planOrder[index % planOrder.length])
    })
  })
  return labels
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
    ['market', 'book_store', 'community_center', 'cultural_center', 'shopping_mall'].some((type) =>
      types.has(type),
    ) || /(商圈|購物街|購物中心|百貨|老街|夜市|市場|市集|文創|眷村|文化|生活)/.test(text)
  )
}

export function isDrinkShopCandidate(candidate: Pick<VerifiedPlaceCandidate, 'name' | 'types'>) {
  const types = candidate.types ?? []
  return types.some((type) => ['bubble_tea_store', 'tea_house', 'juice_shop'].includes(type)) ||
    /(飲料|飲品|手搖|珍珠|奶茶|茶飲|紅茶|綠茶|青茶|果汁|果茶|檸檬|冰沙|bubble tea|boba|milk tea|juice bar|tea shop|可不可|五十嵐|清心福全|麻古|大苑子|龜記|茶湯會|迷客夏|一沐日|得正|再睡五分鐘|珍煮丹|烏弄)/i.test(candidate.name)
}

function isPlayPromptCandidate(candidate: VerifiedPlaceCandidate) {
  const types = candidate.types ?? []
  return types.some((type) => [
    'amusement_park', 'bowling_alley', 'movie_theater', 'aquarium', 'zoo', 'arcade',
  ].includes(type)) ||
    /(遊樂園|遊戲場|密室逃脫|保齡球|電玩|電子遊戲|VR|攀岩|桌遊|卡丁車|展演)/i.test(candidate.name)
}

function isParkLikeCandidate(candidate: VerifiedPlaceCandidate) {
  const types = candidate.types ?? []
  return types.some((type) => ['park', 'national_park', 'hiking_area', 'campground'].includes(type)) ||
    /(公園|步道|森林遊樂區|河濱|綠地|trail|\bpark\b)/i.test(candidate.name)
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
    types.some((type) => ['shopping_mall', 'department_store', 'market', 'book_store', 'gift_shop',
      'clothing_store', 'shoe_store', 'jewelry_store', 'florist', 'electronics_store', 'home_goods_store',
      'sporting_goods_store', 'toy_store', 'furniture_store'].includes(type)) ||
    /(商圈|購物街|購物中心|百貨|市集|老街)/.test(candidate.name)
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
    choiceTargetCount: candidates.choiceTargetCount,
    parksRequested: candidates.parksRequested,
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
    sections.push(`FOOD_CANDIDATES:\n${JSON.stringify(foodStops, null, 2)}`)
  }
  if (activityStops.length > 0) {
    sections.push(`MAIN_ACTIVITY_CANDIDATES:\n${JSON.stringify(activityStops, null, 2)}`)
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
  const searchScope = getSearchScopeForInput(input)
  const hasCoords = typeof input.location.lat === 'number' && typeof input.location.lng === 'number'
  const includesEvening = tripOverlapsWindow(input, 17 * 60, 22 * 60)
  const includesLateNight = tripOverlapsWindow(input, 21 * 60, 26 * 60)
  const includesEarlyMorning = tripOverlapsClockWindow(input, 0, EARLY_MORNING_ACTIVE_START_MINUTES)
  const shouldReserveOvernightQueries = isCrossDayTripEndingNearDawn(input)
  const locationPrefix = hasCoords ? '' : `${name} `
  let lateNightQuery = ''
  let earlyMorningQuery = ''
  
  // 若有座標，我們可以使用更廣泛的類別搜尋，而不必在地名後面附加關鍵字
  // 這能避免當起點是特定景點（如「境園農場」）時，搜尋結果被侷限在該景點內
  const queries = [
    buildSearchQuery(input, persona), // 原有的偏好搜尋
  ]
  const featuredPlaceQuery = input.featuredPlaceName?.trim()
  if (featuredPlaceQuery) queries.push(featuredPlaceQuery)

  queries.push(...getBroadPlaceSearchQueries(input, locationPrefix))

  if (includesEvening) {
    queries.push(
      `${locationPrefix}夜間景點 夜市 晚間活動 night market night attractions`.trim(),
      `${locationPrefix}晚間咖啡 甜點 酒吧 夜景 cafe dessert bar night view`.trim(),
    )
  }

  if (includesLateNight) {
    lateNightQuery = `${locationPrefix}24小時 營業 深夜景點 late night 24 hours`.trim()
    queries.push(lateNightQuery)
  }

  if (includesEarlyMorning) {
    earlyMorningQuery = `${locationPrefix}24小時 營業 清晨 凌晨 可停留 places open 24 hours early morning`.trim()
    queries.push(earlyMorningQuery)
  }

  const uniqueQueries = Array.from(new Set(queries.map((query) => query.trim()).filter(Boolean)))
  if (!shouldReserveOvernightQueries) {
    const prioritizedQueries = featuredPlaceQuery
      ? [uniqueQueries[0], featuredPlaceQuery,
        ...uniqueQueries.slice(1).filter(query => query !== featuredPlaceQuery)]
      : uniqueQueries
    return {
      queries: prioritizedQueries.slice(0, searchScope.maxQueries),
      requestedQueryCount: uniqueQueries.length,
      queryLimit: searchScope.maxQueries,
      truncated: prioritizedQueries.length > searchScope.maxQueries,
    }
  }

  const requiredQueries = [lateNightQuery, earlyMorningQuery].filter(Boolean)
  const prioritizedQueries = [
    uniqueQueries[0],
    ...(featuredPlaceQuery ? [featuredPlaceQuery] : []),
    ...requiredQueries,
    ...uniqueQueries.slice(1).filter((query) => query !== featuredPlaceQuery && !requiredQueries.includes(query)),
  ].filter((query): query is string => Boolean(query))

  return {
    queries: prioritizedQueries.slice(0, searchScope.maxQueries),
    requestedQueryCount: prioritizedQueries.length,
    queryLimit: searchScope.maxQueries,
    truncated: prioritizedQueries.length > searchScope.maxQueries,
  }
}

function getSearchScopeForInput(input: TripInput) {
  const startMinutes = parseTimeToMinutes(input.startTime)
  const rawEndMinutes = parseTimeToMinutes(input.endTime)
  let durationMinutes = startMinutes !== null && rawEndMinutes !== null
    ? rawEndMinutes - startMinutes
    : 180
  if (durationMinutes <= 0) durationMinutes += 24 * 60
  const durationHours = durationMinutes / 60
  if (durationHours <= 3) return { primaryRadiusKm: 5, expandedRadiusKm: 10, maxQueries: 9, maxExpansionQueries: 4 }
  if (durationHours <= 5) return { primaryRadiusKm: 7, expandedRadiusKm: 12, maxQueries: 11, maxExpansionQueries: 6 }
  if (durationHours <= 8) return { primaryRadiusKm: 10, expandedRadiusKm: 16, maxQueries: 13, maxExpansionQueries: 8 }
  if (durationHours <= 11) return { primaryRadiusKm: 13, expandedRadiusKm: 20, maxQueries: 15, maxExpansionQueries: 10 }
  return { primaryRadiusKm: 16, expandedRadiusKm: 24, maxQueries: MAX_INITIAL_SEARCH_QUERIES, maxExpansionQueries: 12 }
}

function getCandidateChoiceTarget(input: TripInput) {
  const start = parseTimeToMinutes(input.startTime)
  const rawEnd = parseTimeToMinutes(input.endTime)
  let durationMinutes = start !== null && rawEnd !== null ? rawEnd - start : 180
  if (durationMinutes <= 0) durationMinutes += 24 * 60
  const durationHours = durationMinutes / 60
  return Math.min(120, 31 + Math.ceil(Math.max(0, durationHours - 2) * 6))
}

function getPromptEligibleCandidateCount(candidates: VerifiedPlaceCandidate[], input: TripInput) {
  const expandedRadiusKm = getSearchScopeForInput(input).expandedRadiusKm
  const parksRequested = shouldIncludeOutdoorPlaces(input)
  return candidates.filter((candidate) =>
    isPromptEligibleCandidate(candidate) &&
    ['food', 'main_activity', 'open_space', 'shopping'].includes(candidate.role ?? '') &&
    (parksRequested || !isParkLikeCandidate(candidate)) &&
    (typeof candidate.distanceKm !== 'number' || candidate.distanceKm <= expandedRadiusKm),
  ).length
}

function shouldIncludeOutdoorPlaces(input: TripInput) {
  if (input.category === 'outdoor') return true
  const requestText = (input.customCategory ?? '').normalize('NFKC')
  return /(公園|步道|戶外|自然景點|森林遊樂|登山|爬山|健行|郊遊|海岸景點)/.test(requestText)
}

function getBroadPlaceSearchQueries(input: TripInput, prefix = '') {
  const queries = [
    '博物館 美術館 展覽館 古蹟 藝文 museum art gallery exhibition heritage',
    '遊樂場 密室逃脫 保齡球 電玩 VR 娛樂活動 arcade escape room bowling entertainment',
    '在地餐廳 特色料理 台灣小吃 夜市 local restaurant food night market',
    '商圈 購物街 百貨 購物中心 市集 shopping district mall market',
    '咖啡廳 茶館 咖啡店 cafe coffee shop tea house',
    '甜點店 烘焙坊 麵包店 冰店 dessert bakery bread ice cream',
    '觀光工廠 手作課程 體驗活動 地方文化館 workshop local experience',
    '水族館 動物園 電影院 展演場館 aquarium zoo cinema performance venue',
    '書店 文創店 選物店 特色商店 bookstore boutique local shop',
  ]
  if (shouldIncludeOutdoorPlaces(input)) {
    queries.push('公園 步道 海岸 觀景台 自然景點 parks trail coast viewpoint nature')
  }
  return queries.map((query) => `${prefix}${query}`.trim())
}

function buildCandidatePoolExpansionQueries(
  input: TripInput,
  candidates: VerifiedPlaceCandidate[],
  executedQueries: Set<string>,
) {
  const scope = getSearchScopeForInput(input)
  const availableCount = getPromptEligibleCandidateCount(candidates, input)
  const deficit = getCandidateChoiceTarget(input) - availableCount
  if (deficit <= 0) return []
  const queryBudget = Math.min(scope.maxExpansionQueries, Math.max(1, Math.ceil(deficit / 8)))
  const radiusMeters = scope.expandedRadiusKm * 1000
  const queries = getBroadPlaceSearchQueries(input, typeof input.location.lat === 'number' ? '' : `${input.location.name} `)
  return queries
    .filter((query) => !executedQueries.has(JSON.stringify([
      query,
      input.location.lat,
      input.location.lng,
      radiusMeters,
    ])))
    .slice(0, queryBudget)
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
      `${prefix}附近景點 咖啡 商場 可短程抵達`,
      `${prefix}nearby attractions cafe mall`,
    )
  }

  if (gaps.needsMainActivity) {
    queries.push(
      `${prefix}展覽館 博物館 美術館 藝文空間 展覽 tourist attraction museum gallery`,
      `${prefix}獨立書店 文創店 手作體驗 老街 市集 book store craft market`,
    )
  }

  if (gaps.needsFood) {
    queries.push(
      `${prefix}在地餐廳 台菜 特色料理 午餐 晚餐 local restaurant`,
      `${prefix}特色小吃 在地美食 夜市小吃 snack local food`,
    )
  }

  if (gaps.needsCafeDessert) {
    queries.push(
      `${prefix}獨立咖啡廳 特色咖啡 甜點店 烘焙 cafe dessert bakery`,
      `${prefix}冰品 甜點 手作甜點 茶屋 dessert ice cream tea house`,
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
      `${prefix}open 24 hours early morning cafe attraction`,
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
  const outdoorTerms = shouldIncludeOutdoorPlaces(input) ? ' 公園 步道 park trail' : ''
  return Array.from(new Set([
    `${locationLabel} 深夜 24小時 咖啡 餐廳 宵夜 室內${outdoorTerms}`,
    `${locationLabel} 23:00 營業 咖啡 餐廳 宵夜${outdoorTerms}`,
    `${locationLabel} 24小時 景點 室內 late night${outdoorTerms}`,
    `${locationLabel} late night 24 hours cafe restaurant indoor${outdoorTerms}`,
    personaQuery ? `${locationLabel} ${personaQuery} 深夜 營業中${outdoorTerms}` : '',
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
  const expandedRadiusKm = getSearchScopeForInput(input).expandedRadiusKm
  const inExpandedRange = candidates.filter((candidate) =>
    typeof candidate.distanceKm !== 'number' || candidate.distanceKm <= expandedRadiusKm,
  )
  const mealCount = inExpandedRange.filter((candidate) =>
    candidate.role === 'food' && getMealSuitability(candidate) === 'meal_likely',
  ).length
  const cafeDessertCount = inExpandedRange.filter((candidate) =>
    candidate.role === 'food' && isCafeDessertCandidate(candidate),
  ).length
  const activityCount = inExpandedRange.filter((candidate) =>
    ['main_activity', 'open_space', 'shopping'].includes(candidate.role ?? ''),
  ).length
  const indoorCount = inExpandedRange.filter(isIndoorCandidate).length
  const eveningCount = candidates.filter((candidate) =>
    candidate.availabilitySlots?.includes('late'),
  ).length

  return {
    needsFirstStop: firstStopCount < MIN_FIRST_STOP_CANDIDATES,
    needsFood: mealCount < MIN_MEAL_GAP_CANDIDATES,
    needsCafeDessert: cafeDessertCount < MIN_CAFE_DESSERT_GAP_CANDIDATES,
    needsMainActivity: activityCount < MIN_MAIN_ACTIVITY_GAP_CANDIDATES,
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
  options: { rainBackup?: boolean; preferredPlan?: string } = {},
) {
  const result: Record<string, unknown> = {
    name: candidate.name,
    address: candidate.address,
    placeId: candidate.placeId,
    preferred_plan: options.preferredPlan ?? 'Shared',
  }
  if (candidate.distanceKm !== undefined) result.distanceKm = Number(candidate.distanceKm.toFixed(1))
  if (candidate.focusDistanceKm !== undefined) result.focusDistanceKm = Number(candidate.focusDistanceKm.toFixed(1))
  if (candidate.rating !== undefined) result.rating = candidate.rating
  if (candidate.reviewCount !== undefined) result.reviewCount = candidate.reviewCount
  if (candidate.role) result.role = candidate.role
  if (candidate.foodSubtype) result.foodSubtype = candidate.foodSubtype
  if (candidate.role === 'food' || candidate.foodSubtype) result.mealSuitability = getMealSuitability(candidate)
  if (typeof candidate.score === 'number') result.score = Number(candidate.score.toFixed(1))
  if (candidate.planScores) result.planScores = candidate.planScores
  if (candidate.openingHoursSummary) result.hours = candidate.openingHoursSummary
  if (candidate.availabilitySlots?.length) result.bestSlots = candidate.availabilitySlots
  if (options.rainBackup) {
    if (candidate.types?.length) result.types = candidate.types
    result.indoor = true
    result.rainySuitable = true
  } else {
    const evidenceTypes = getCandidateTypesPromptEvidence(candidate.types)
    if (evidenceTypes.length) result.placeTypes = evidenceTypes
  }
  return result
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
  options: CandidatePersonalizationOptions,
  rankingContext: CandidateRankingContext,
): { candidate: VerifiedPlaceCandidate; personalization: CandidatePersonalizationDebug | null } {
  const baseScore = calculateBaseCandidateScore(candidate, input, rankingContext)
  const personalized = getPersonalizedCandidateScore(baseScore, candidate, options.preferenceProfile)
  const jitter = getCandidateScoreJitter(options.diversitySeed ?? '', candidate.placeId)
  const recentMultiplier = options.recentPlaceIds?.has(candidate.placeId) ? 0.5 : 1
  const balancedScore = personalized.finalScore * jitter * recentMultiplier
  const distanceKm = candidate.distanceKm ?? MAIN_CANDIDATE_MAX_DISTANCE_KM
  const reviewCount = candidate.reviewCount ?? 0
  const safeAdjustment = (reviewCount > 300 ? 8 : 0) + Math.max(0, 5 - distanceKm) * 2
  const exploreAdjustment = candidate.rating !== undefined && candidate.rating >= 4.3 &&
    reviewCount >= 30 && reviewCount <= 300 ? 14 : 0
  const planScores: Partial<Record<PlanType, number>> = {
    safe: roundCandidateScore((personalized.finalScore + safeAdjustment) * jitter * recentMultiplier),
    balanced: roundCandidateScore(balancedScore),
    explore: roundCandidateScore((personalized.finalScore + exploreAdjustment) * jitter * recentMultiplier),
  }
  const personalization = options.preferenceProfile?.sampleCount
    ? buildCandidatePersonalizationDebug(baseScore, personalized.boost, planScores.balanced ?? balancedScore)
    : null

  return {
    candidate: {
      ...candidate,
      score: planScores.balanced,
      planScores,
    },
    personalization,
  }
}

function getCandidateScoreJitter(seed: string, placeId: string) {
  let hash = 2166136261
  const input = `${seed}:${placeId}`
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  const unit = (hash >>> 0) / 0xffffffff
  return 0.92 + unit * 0.16
}

function roundCandidateScore(score: number) {
  return Math.round(score * 10) / 10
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
  const parksRequested = shouldIncludeOutdoorPlaces(input)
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
  if (!parksRequested && role === 'open_space') score -= 14
  if (!parksRequested && isParkLikeCandidate(candidate)) score -= 16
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

  if (isDrinkShopCandidate({ name, types })) {
    return 'snack'
  }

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
  if (isDrinkShopCandidate({ name, types })) {
    return 'food'
  }
  if (/(局|署|所|處|公所|辦公|服務中心|銀行|郵局|醫院|診所|公司|分局)/.test(text)) {
    return 'short_visit'
  }
  if (types.some((type) => ['shopping_mall', 'department_store', 'market', 'book_store', 'gift_shop',
    'clothing_store', 'shoe_store', 'jewelry_store', 'florist', 'electronics_store', 'home_goods_store',
    'sporting_goods_store', 'toy_store', 'furniture_store'].includes(type)) ||
    /(商圈|購物街|購物中心|百貨|市集)/.test(nameText)) {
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
    onOutcome?: (status: 'succeeded' | 'failed', count: number, placeIds?: string[]) => void
  } = {},
): Promise<GooglePlace[]> {
  if (!GOOGLE_PLACES_API_KEY) return []

  let observed = false
  try {
    const response = await googleFetch(SEARCH_TEXT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': GOOGLE_PLACES_API_KEY,
        'X-Goog-FieldMask': `places.${PLACES_FIELD_MASK.replaceAll(',', ',places.')}`,
      },
      body: JSON.stringify({
        textQuery,
        languageCode: 'zh-TW',
        regionCode: 'TW',
        maxResultCount: options.maxResultCount ?? 5,
        locationBias: options.bias
          ? {
              circle: {
                center: { latitude: options.bias.lat, longitude: options.bias.lng },
                radius: options.radiusMeters ?? MAIN_CANDIDATE_MAX_DISTANCE_KM * 1000,
              },
            }
          : undefined,
      }),
    })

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

async function getPlaceById(placeId: string): Promise<GooglePlace | null> {
  if (!GOOGLE_PLACES_API_KEY || !placeId.trim()) return null

  if (placeDetailsCache.has(placeId)) {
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
    placeDetailsCache.set(placeId, null)
    return null
  }

  const place = (await response.json()) as GooglePlace
  placeDetailsCache.set(placeId, place)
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
