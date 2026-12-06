// A county/city is required so identically named districts cannot match across cities.
// Permit unambiguous short forms such as 高雄左營區. 嘉義 and 新竹 need a suffix.
const cityPrefix = /^(?:(新竹[市縣]|嘉義[市縣])|(臺北|新北|基隆|桃園|臺中|臺南|高雄)市?|(宜蘭|苗栗|彰化|南投|雲林|屏東|花蓮|臺東|澎湖|金門|連江)縣?)/

export function taiwanDistrictKey(value?: string): string | undefined {
  const address = value?.normalize('NFKC').replace(/[\s,，]/g, '').replaceAll('台', '臺')
    .replace(/^(?:(?:臺灣|Taiwan)|\d{3,6})+/i, '')
  if (!address) return
  const match = cityPrefix.exec(address)
  if (!match) return
  const [prefix, explicit, municipality, county] = match
  const city = explicit ?? (municipality ? municipality + '市' : county + '縣')
  const remainder = address.slice(prefix.length)
  const district = (city.endsWith('縣') ? /^([\p{Script=Han}]{1,4}?[鄉鎮市])/u : /^([\p{Script=Han}]{1,4}?區)/u)
    .exec(remainder)?.[1]
  if (district) return city + district
}

// IDs carry no geography. Keep only a short-lived district hint from a previous
// lookup in this process. The current Places response still determines eligibility.
const districtHints = new Map<string, { key: string; expires: number }>()
const hintLifetimeMs = 15 * 60_000

export function rememberPersonalPlaceDistrict(placeId: string, address: string) {
  const key = taiwanDistrictKey(address)
  districtHints.delete(placeId)
  if (!key) return
  if (districtHints.size >= 1000) districtHints.delete(districtHints.keys().next().value!)
  districtHints.set(placeId, { key, expires: Date.now() + hintLifetimeMs })
}

export function prioritizePersonalDetails(ids: string[], district: string | undefined): string[] {
  if (!district) return ids
  const local: string[] = []
  const unknown: string[] = []
  const other: string[] = []
  const now = Date.now()
  for (const id of ids) {
    const hint = districtHints.get(id)
    if (!hint || hint.expires <= now) {
      districtHints.delete(id)
      unknown.push(id)
    } else if (hint.key === district) local.push(id)
    else other.push(id)
  }
  return [...local, ...unknown, ...other]
}
