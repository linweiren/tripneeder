import { isValidPlaceId } from './personalPlaceData.js'

const KEY_PREFIX = 'tripneeder.required-personal-places.'
const NAME_PREFIX = 'tripneeder.required-personal-place-names.'

export function readRequiredPersonalPlaces(userId: string): string[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(KEY_PREFIX + userId) ?? '[]')
    if (!Array.isArray(value)) return []
    return [...new Set(value.filter((item): item is string =>
      typeof item === 'string' && isValidPlaceId(item) && !/\s/.test(item)))].slice(0, 500)
  } catch {
    return []
  }
}

export function writeRequiredPersonalPlaces(userId: string, ids: string[]) {
  sessionStorage.setItem(KEY_PREFIX + userId, JSON.stringify(ids))
}

export function clearRequiredPersonalPlaces(userId: string) {
  sessionStorage.removeItem(KEY_PREFIX + userId)
  sessionStorage.removeItem(NAME_PREFIX + userId)
}

export function readRequiredPlaceNames(userId: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(NAME_PREFIX + userId) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([id, name]) =>
      isValidPlaceId(id) && typeof name === 'string' && name.length > 0 && name.length <= 160))
  } catch { return {} }
}

export function writeRequiredPlaceNames(userId: string, names: Record<string, string>) {
  sessionStorage.setItem(NAME_PREFIX + userId, JSON.stringify(names))
}

export function removeRequiredPersonalPlaces(userId: string, ids: readonly string[]) {
  const deleted = new Set(ids)
  const remaining = readRequiredPersonalPlaces(userId).filter(id => !deleted.has(id))
  try {
    if (remaining.length) writeRequiredPersonalPlaces(userId, remaining)
    else clearRequiredPersonalPlaces(userId)
  } catch {
    // The server checks ownership if browser storage is unavailable.
  }
}
