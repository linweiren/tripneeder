import { geocodeLocation } from '../geocoding.js'

type SearchOrigin = { latitude: number; longitude: number; accuracy: number }
type BrowserLocator = () => Promise<SearchOrigin | null>
type AddressLocator = typeof geocodeLocation

export async function resolvePersonalSearchOrigin(
  address: string,
  accessToken: string | undefined,
  locateBrowser: BrowserLocator = getBrowserSearchOrigin,
  locateAddress: AddressLocator = geocodeLocation,
): Promise<{ origin: SearchOrigin | null; label: string }> {
  const query = address.trim()
  if (!query) return { origin: await locateBrowser(), label: '' }
  let resolved: Awaited<ReturnType<AddressLocator>>
  try {
    resolved = await locateAddress({ address: query }, accessToken)
  } catch {
    throw new Error('搜尋位置暫時無法查詢，請確認地點或稍後再試。')
  }
  if (typeof resolved.lat !== 'number' || typeof resolved.lng !== 'number') {
    throw new Error('找不到搜尋位置，請輸入較完整的縣市、鄉鎮區或地址。')
  }
  return {
    origin: { latitude: resolved.lat, longitude: resolved.lng, accuracy: 0 },
    label: resolved.address || query,
  }
}

function getBrowserSearchOrigin(): Promise<SearchOrigin | null> {
  if (!navigator.geolocation) return Promise.resolve(null)
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: Number.isFinite(coords.accuracy) ? coords.accuracy : Infinity,
      }),
      () => resolve(null),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 },
    )
  })
}
