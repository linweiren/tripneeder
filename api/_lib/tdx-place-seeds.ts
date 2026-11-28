import type { TripInput } from '../../src/types/trip.js'

const TDX_TOKEN_URL = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token'
const TDX_TOURISM_API = 'https://tdx.transportdata.tw/api/basic/v2/Tourism'
const TOKEN_REFRESH_SAFETY_MS = 60_000
const CITY_DATA_TTL_MS = 6 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 8_000
const MAX_DATASET_RECORDS = 1_000
const MAX_TDX_NAME_QUERIES = 10

type TdxCity = { code: string; label: string; aliases: string[] }
type TdxDataset = 'ScenicSpot' | 'Restaurant'
type TdxPlace = {
  id: string
  name: string
  lat: number
  lng: number
  classes: string[]
  distanceKm: number
}
type TdxPlaceRecord = Omit<TdxPlace, 'distanceKm'>

const TDX_CITIES: TdxCity[] = [
  { code: 'Taipei', label: '臺北市', aliases: ['臺北市', '台北市', '臺北', '台北'] },
  { code: 'NewTaipei', label: '新北市', aliases: ['新北市', '新北'] },
  { code: 'Taoyuan', label: '桃園市', aliases: ['桃園市', '桃園縣', '桃園'] },
  { code: 'Taichung', label: '臺中市', aliases: ['臺中市', '台中市', '臺中', '台中'] },
  { code: 'Tainan', label: '臺南市', aliases: ['臺南市', '台南市', '臺南', '台南'] },
  { code: 'Kaohsiung', label: '高雄市', aliases: ['高雄市', '高雄'] },
  { code: 'Keelung', label: '基隆市', aliases: ['基隆市', '基隆'] },
  { code: 'Hsinchu', label: '新竹市', aliases: ['新竹市'] },
  { code: 'HsinchuCounty', label: '新竹縣', aliases: ['新竹縣'] },
  { code: 'MiaoliCounty', label: '苗栗縣', aliases: ['苗栗縣', '苗栗'] },
  { code: 'ChanghuaCounty', label: '彰化縣', aliases: ['彰化縣', '彰化'] },
  { code: 'NantouCounty', label: '南投縣', aliases: ['南投縣', '南投'] },
  { code: 'YunlinCounty', label: '雲林縣', aliases: ['雲林縣', '雲林'] },
  { code: 'Chiayi', label: '嘉義市', aliases: ['嘉義市'] },
  { code: 'ChiayiCounty', label: '嘉義縣', aliases: ['嘉義縣'] },
  { code: 'PingtungCounty', label: '屏東縣', aliases: ['屏東縣', '屏東'] },
  { code: 'YilanCounty', label: '宜蘭縣', aliases: ['宜蘭縣', '宜蘭'] },
  { code: 'HualienCounty', label: '花蓮縣', aliases: ['花蓮縣', '花蓮'] },
  { code: 'TaitungCounty', label: '臺東縣', aliases: ['臺東縣', '台東縣', '臺東', '台東'] },
  { code: 'PenghuCounty', label: '澎湖縣', aliases: ['澎湖縣', '澎湖'] },
  { code: 'KinmenCounty', label: '金門縣', aliases: ['金門縣', '金門'] },
  { code: 'LienchiangCounty', label: '連江縣', aliases: ['連江縣', '連江'] },
]

let cachedToken: { value: string; expiresAt: number } | null = null
let tokenRequest: Promise<string> | null = null
const cityDatasetCache = new Map<string, { expiresAt: number; places: TdxPlaceRecord[] }>()
let lastSourceWarningAt = 0

export async function buildTdxPlaceSearchQueries(
  input: TripInput,
  radiusKm: number,
  options: {
    includeAttractions: boolean
    includeRestaurants: boolean
    includeOutdoor?: boolean
    excludedNames?: string[]
    diversitySeed?: string
  },
) {
  const clientId = process.env.TDX_CLIENT_ID?.trim()
  const clientSecret = process.env.TDX_CLIENT_SECRET?.trim()
  const city = findTdxCity(input.location.name)
  if (!clientId || !clientSecret || !city || (!options.includeAttractions && !options.includeRestaurants)) {
    return []
  }
  if (typeof input.location.lat !== 'number' || typeof input.location.lng !== 'number') return []

  try {
    const datasets: TdxDataset[] = []
    if (options.includeAttractions) datasets.push('ScenicSpot')
    if (options.includeRestaurants) datasets.push('Restaurant')
    const loaded = await Promise.all(datasets.map((dataset) => getCityPlaces(dataset, city)))
    const excludedNames = new Set((options.excludedNames ?? []).map(normalizePlaceName).filter(Boolean))
    const seed = options.diversitySeed ?? `${input.location.lat},${input.location.lng}`
    const queries: string[] = []

    loaded.forEach((places, index) => {
      const dataset = datasets[index]
      const nearby = places
        .map((place) => ({
          ...place,
          distanceKm: calculateDistance(input.location.lat!, input.location.lng!, place.lat, place.lng),
        }))
        .filter((place) => place.distanceKm <= radiusKm &&
          (options.includeOutdoor || dataset !== 'ScenicSpot' || !isParkPlace(place)) &&
          !excludedNames.has(normalizePlaceName(place.name)))
      const selected = selectDiverseSeeds(nearby, 5, seed, dataset === 'ScenicSpot')
      selected.forEach((place) => queries.push(`${place.name} ${city.label}`))
    })

    return Array.from(new Set(queries.map((query) => query.trim()).filter(Boolean)))
      .slice(0, MAX_TDX_NAME_QUERIES)
  } catch {
    warnTdxUnavailable()
    return []
  }
}

function findTdxCity(locationName: string) {
  const normalized = locationName.normalize('NFKC').replace(/台/g, '臺')
  // Require an explicit county/city suffix for Hsinchu and Chiayi to avoid
  // mixing the county and city datasets.
  return TDX_CITIES.find((city) => city.aliases.some((alias) =>
    normalized.includes(alias.normalize('NFKC').replace(/台/g, '臺')),
  )) ?? null
}

async function getCityPlaces(dataset: TdxDataset, city: TdxCity): Promise<TdxPlaceRecord[]> {
  const key = `${dataset}:${city.code}`
  const cached = cityDatasetCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.places

  const url = new URL(`${TDX_TOURISM_API}/${dataset}/${city.code}`)
  url.searchParams.set('$top', String(MAX_DATASET_RECORDS))
  url.searchParams.set('$format', 'JSON')
  let response = await fetchTdxDataset(url, await getTdxAccessToken())
  if (response.status === 401) {
    cachedToken = null
    response = await fetchTdxDataset(url, await getTdxAccessToken())
  }
  if (!response.ok) throw new Error(`TDX tourism request failed: ${response.status}`)

  const payload: unknown = await response.json()
  if (!Array.isArray(payload)) throw new Error('TDX tourism response was not a list')
  const places = payload.slice(0, MAX_DATASET_RECORDS).flatMap((record) => {
    const place = normalizeTdxPlace(record, dataset)
    return place && !(dataset === 'Restaurant' && isDrinkShopSeed(place)) ? [place] : []
  })
  cityDatasetCache.set(key, { expiresAt: Date.now() + CITY_DATA_TTL_MS, places })
  return places
}

function fetchTdxDataset(url: URL, token: string) {
  return fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

async function getTdxAccessToken() {
  if (cachedToken && cachedToken.expiresAt - TOKEN_REFRESH_SAFETY_MS > Date.now()) {
    return cachedToken.value
  }
  if (tokenRequest) return tokenRequest

  tokenRequest = (async () => {
    const clientId = process.env.TDX_CLIENT_ID?.trim()
    const clientSecret = process.env.TDX_CLIENT_SECRET?.trim()
    if (!clientId || !clientSecret) throw new Error('TDX credentials are not configured')

    const response = await fetch(TDX_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`TDX token request failed: ${response.status}`)

    const payload: unknown = await response.json()
    if (!isRecord(payload) || typeof payload.access_token !== 'string' ||
      typeof payload.expires_in !== 'number' || payload.expires_in <= 0) {
      throw new Error('TDX token response was invalid')
    }
    cachedToken = {
      value: payload.access_token,
      expiresAt: Date.now() + payload.expires_in * 1000,
    }
    return payload.access_token
  })().finally(() => { tokenRequest = null })

  return tokenRequest
}

function normalizeTdxPlace(value: unknown, dataset: TdxDataset): TdxPlaceRecord | null {
  if (!isRecord(value)) return null
  const position = isRecord(value.Position) ? value.Position : value
  const lat = readNumber(position.PositionLat ?? position.Latitude ?? value.PositionLat ?? value.Latitude)
  const lng = readNumber(position.PositionLon ?? position.Longitude ?? value.PositionLon ?? value.Longitude)
  const name = readText(dataset === 'ScenicSpot'
    ? value.ScenicSpotName ?? value.Name
    : value.RestaurantName ?? value.Name)
  const id = readText(dataset === 'ScenicSpot'
    ? value.ScenicSpotID ?? value.ID
    : value.RestaurantID ?? value.ID)
  if (!name || name.length > 120 || !id || id.length > 180 || lat === null || lng === null ||
    lat < -90 || lat > 90 || lng < -180 || lng > 180) return null

  const classes = [value.Class1, value.Class2, value.Class3]
    .map(readText)
    .filter(Boolean)
  return { id, name, lat, lng, classes }
}

function selectDiverseSeeds(
  places: TdxPlace[],
  limit: number,
  seed: string,
  preferNonPark: boolean,
) {
  const seenNames = new Set<string>()
  const unique = places.filter((place) => {
    const name = normalizePlaceName(place.name)
    if (!name || seenNames.has(name)) return false
    seenNames.add(name)
    return true
  })
  const nonPark = unique.filter((place) => !isParkPlace(place))
  const eligible = preferNonPark && nonPark.length >= limit
    ? nonPark
    : unique
  const buckets = new Map<string, TdxPlace[]>()
  eligible.forEach((place) => {
    const category = place.classes.find(Boolean) || inferPlaceCategory(place.name)
    const bucket = buckets.get(category) ?? []
    bucket.push(place)
    buckets.set(category, bucket)
  })
  buckets.forEach((bucket) => bucket.sort((a, b) =>
    (a.distanceKm + stableJitter(`${seed}:${a.id}`)) - (b.distanceKm + stableJitter(`${seed}:${b.id}`)),
  ))
  const categories = Array.from(buckets.keys()).sort((a, b) =>
    stableJitter(`${seed}:${a}`) - stableJitter(`${seed}:${b}`),
  )
  const selected: TdxPlace[] = []
  for (let round = 0; selected.length < limit; round += 1) {
    let addedThisRound = false
    for (const category of categories) {
      const candidate = buckets.get(category)?.[round]
      if (!candidate) continue
      selected.push(candidate)
      addedThisRound = true
      if (selected.length >= limit) break
    }
    if (!addedThisRound) break
  }
  return selected
}

function isParkPlace(place: TdxPlace) {
  return /(公園|森林遊樂區|國家公園|步道|park|trail)/i.test(`${place.name} ${place.classes.join(' ')}`)
}

function isDrinkShopSeed(place: Pick<TdxPlaceRecord, 'name' | 'classes'>) {
  return /(飲料|飲品|手搖|珍珠|奶茶|茶飲|紅茶|綠茶|青茶|果汁|果茶|檸檬|冰沙|bubble tea|boba|milk tea|juice bar|tea shop|可不可|五十嵐|清心福全|麻古|大苑子|龜記|茶湯會|迷客夏|一沐日|得正|再睡五分鐘|珍煮丹|烏弄)/i
    .test(`${place.name} ${place.classes.join(' ')}`)
}

function inferPlaceCategory(name: string) {
  if (/(博物館|美術館|藝廊|展覽館)/.test(name)) return '文化展覽'
  if (/(古蹟|歷史|紀念館|古厝)/.test(name)) return '歷史文化'
  if (/(海岸|海灘|海洋|漁港)/.test(name)) return '海岸'
  if (/(農場|牧場|觀光工廠)/.test(name)) return '體驗'
  return name.slice(0, 2)
}

function readText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (isRecord(value)) {
    const localized = value.Zh_tw ?? value.zh_tw ?? value.Zh_TW ?? value.En ?? value.en
    if (typeof localized === 'string') return localized.trim()
    const firstString = Object.values(value).find((item): item is string => typeof item === 'string')
    return firstString?.trim() ?? ''
  }
  return ''
}

function readNumber(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

function normalizePlaceName(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase('zh-TW').replace(/[\s\p{P}\p{S}]/gu, '')
}

function stableJitter(value: string) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return ((hash >>> 0) / 0xffffffff) * 1.25
}

function calculateDistance(lat1: number, lng1: number, lat2: number, lng2: number) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = radians(lat2 - lat1)
  const dLng = radians(lng2 - lng1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function warnTdxUnavailable() {
  if (Date.now() - lastSourceWarningAt < 5 * 60 * 1000) return
  lastSourceWarningAt = Date.now()
  console.warn('[tdx-place-seeds] TDX enrichment unavailable; continuing with Google Places candidates')
}
