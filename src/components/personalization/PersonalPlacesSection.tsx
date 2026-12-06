import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { BookmarkPlus, ExternalLink, LoaderCircle, MapPin, Search } from 'lucide-react'
import { useAuth } from '../../contexts/auth'
import { supabase } from '../../services/auth/supabaseClient'
import { resolvePersonalSearchOrigin } from '../../services/personalPlaces/personalSearchOrigin'
import { PersonalPlaceFolders } from './PersonalPlaceFolders'
import { removeRequiredPersonalPlaces } from '../../services/personalPlaces/requiredPersonalPlaces'
import {
  parsePersonalPlaceSearchResults,
  type PersonalPlaceRecord,
  type PersonalPlaceSearchResult,
} from '../../services/personalPlaces/personalPlaceData'

const MAX_SEARCH_LENGTH = 160

export function PersonalPlacesSection() {
  const { user, isAuthLoading } = useAuth()
  const [query, setQuery] = useState('')
  const [searchOrigin, setSearchOrigin] = useState('')
  const [searchResults, setSearchResults] = useState<PersonalPlaceSearchResult[]>([])
  const [selectedPlaceIds, setSelectedPlaceIds] = useState<Set<string>>(new Set())
  const [savedPlaces, setSavedPlaces] = useState<PersonalPlaceRecord[]>([])
  const [placeDetails, setPlaceDetails] = useState<Map<string, PersonalPlaceSearchResult>>(new Map())
  const [isLoadingSaved, setIsLoadingSaved] = useState(true)
  const [isSearching, setIsSearching] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const refreshingCount = useRef(0)
  const [message, setMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')

  const loadSavedPlaces = useCallback(async (): Promise<PersonalPlaceRecord[]> => {
    if (!supabase || !user) return []
    const { data, error } = await supabase
      .from('user_saved_places')
      .select('place_id, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(500)
    if (error) throw error
    if (!Array.isArray(data)) return []
    return data.flatMap((row): PersonalPlaceRecord[] => {
      if (typeof row.place_id !== 'string' || typeof row.created_at !== 'string') return []
      return [{ placeId: row.place_id, createdAt: row.created_at }]
    })
  }, [user])

  const callPlacesApi = useCallback(async (body: Record<string, unknown>) => {
    if (!supabase) throw new Error('登入服務尚未設定。')
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) throw new Error('登入狀態已過期，請重新登入。')
    const response = await fetch('/api/user-places', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(body),
    })
    const result: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const apiError = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string' ? result.error : ''
      throw new Error(apiError || '地點服務暫時無法使用，請稍後再試。')
    }
    return result
  }, [])

  const refreshPlaceNames = useCallback(async (placeIds: string[], showStatus = true) => {
    if (!user || placeIds.length === 0) return
    refreshingCount.current += 1
    setIsRefreshing(true)
    if (showStatus) {
      setErrorMessage('')
      setMessage('')
    }
    try {
      let loaded = 0
      for (let index = 0; index < placeIds.length; index += 20) {
        const result = await callPlacesApi({ action: 'refresh', placeIds: placeIds.slice(index, index + 20) })
        const places = parsePersonalPlaceSearchResults(result, 20)
        loaded += places.length
        setPlaceDetails((current) => new Map([...current, ...places.map((place) => [place.placeId, place] as const)]))
      }
      if (showStatus) setMessage(`已載入 ${loaded} 個地點。`)
    } catch (error) {
      if (showStatus) setErrorMessage(getErrorMessage(error, '載入地點資訊失敗，請稍後再試。'))
    } finally {
      refreshingCount.current -= 1
      if (refreshingCount.current === 0) setIsRefreshing(false)
    }
  }, [callPlacesApi, user])

  useEffect(() => {
    if (!user || !supabase) return
    let active = true
    setIsLoadingSaved(true)
    void loadSavedPlaces()
      .then((places) => {
        if (!active) return
        setSavedPlaces(places)
      })
      .catch((error: unknown) => { if (active) setErrorMessage(getErrorMessage(error, '無法載入個人地點，請稍後再試。')) })
      .finally(() => { if (active) setIsLoadingSaved(false) })
    return () => { active = false }
  }, [loadSavedPlaces, refreshPlaceNames, user])

  const savedPlaceIds = useMemo(() => new Set(savedPlaces.map((place) => place.placeId)), [savedPlaces])
  const selectedToImport = useMemo(
    () => searchResults.filter((place) => selectedPlaceIds.has(place.placeId) && !savedPlaceIds.has(place.placeId)),
    [savedPlaceIds, searchResults, selectedPlaceIds],
  )

  async function searchPlaces(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const cleanQuery = query.trim()
    setMessage('')
    setErrorMessage('')
    setSelectedPlaceIds(new Set())
    if (!cleanQuery || cleanQuery.length > MAX_SEARCH_LENGTH) {
      setErrorMessage(`請輸入 1 至 ${MAX_SEARCH_LENGTH} 個字元的地點名稱或關鍵字。`)
      return
    }
    setIsSearching(true)
    try {
      if (!supabase) throw new Error('登入服務尚未設定。')
      const { data: { session } } = await supabase.auth.getSession()
      const { origin, label: originLabel } = await resolvePersonalSearchOrigin(searchOrigin, session?.access_token)
      const requestBody: Record<string, unknown> = { action: 'search', query: cleanQuery }
      if (origin) {
        requestBody.latitude = origin.latitude
        requestBody.longitude = origin.longitude
      }
      const places = parsePersonalPlaceSearchResults(await callPlacesApi(requestBody))
      setSearchResults(places)
      if (places.length === 0) setMessage('找不到地點，請試試其他關鍵字。')
      else if (originLabel) setMessage(`依「${originLabel}」的直線距離排序。`)
      else if (origin && origin.accuracy > 500) setMessage('定位不夠精確，可填寫搜尋位置。')
      else if (origin) setMessage('依目前位置的直線距離排序。')
      else setMessage('未取得定位，依搜尋相關度排序。')
    } catch (error) {
      setSearchResults([])
      setErrorMessage(getErrorMessage(error, '地點搜尋失敗，請稍後再試。'))
    } finally {
      setIsSearching(false)
    }
  }

  function toggleSelection(placeId: string) {
    setSelectedPlaceIds((current) => {
      const next = new Set(current)
      if (next.has(placeId)) next.delete(placeId)
      else next.add(placeId)
      return next
    })
  }

  async function importSelectedPlaces() {
    if (!supabase || !user || selectedToImport.length === 0) return
    setIsSaving(true)
    setMessage('')
    setErrorMessage('')
    try {
      const rows = selectedToImport.map((place) => ({
        user_id: user.id,
        place_id: place.placeId,
      }))
      const { data, error } = await supabase.from('user_saved_places')
        .upsert(rows, { onConflict: 'user_id,place_id', ignoreDuplicates: true })
        .select('place_id')
      if (error) throw error
      const addedCount = Array.isArray(data) ? data.length : 0
      setSavedPlaces(await loadSavedPlaces())
      setPlaceDetails((current) => new Map([...current, ...selectedToImport.map((place) => [place.placeId, place] as const)]))
      setSelectedPlaceIds(new Set())
      setMessage(`已匯入 ${addedCount} 個地點${selectedToImport.length > addedCount ? `，${selectedToImport.length - addedCount} 個已存在` : ''}。`)
    } catch (error) {
      setErrorMessage(getErrorMessage(error, '匯入失敗，請稍後再試。'))
    } finally {
      setIsSaving(false)
    }
  }

  async function removeSavedPlace(placeId: string) {
    if (!supabase || !user) return
    const { error } = await supabase.from('user_saved_places').delete().eq('user_id', user.id).eq('place_id', placeId)
    if (error) {
      setErrorMessage(getErrorMessage(error, '移除地點失敗，請稍後再試。'))
      return
    }
    setSavedPlaces((current) => current.filter((place) => place.placeId !== placeId))
    removeRequiredPersonalPlaces(user.id, [placeId])
    setMessage('已從你的個人地點清單移除。')
  }

  async function removeSavedPlaces(placeIds: string[]) {
    if (!supabase || !user) throw new Error('請重新登入。')
    for (let index = 0; index < placeIds.length; index += 20) {
      const batch = placeIds.slice(index, index + 20)
      const { data, error } = await supabase.from('user_saved_places').delete()
        .eq('user_id', user.id).in('place_id', batch).select('place_id')
      if (error) throw new Error('部分地點未能刪除，請稍後再試。')
      const deleted = new Set((data ?? []).map(row => row.place_id))
      setSavedPlaces(current => current.filter(place => !deleted.has(place.placeId)))
      removeRequiredPersonalPlaces(user.id, [...deleted])
      if (deleted.size !== batch.length) throw new Error('部分地點未能刪除，請重新整理後再試。')
    }
  }

  if (isAuthLoading) return <section className="personal-places-section"><p role="status">正在確認登入狀態…</p></section>
  if (!user) return null

  return (
    <section className="personal-places-section" aria-labelledby="personal-places-title">
      <header className="personal-places-heading">
        <p className="persona-section-kicker">PERSONAL PLACES</p>
        <h2 id="personal-places-title">我的地點</h2>
        <p>收藏常去或想去的地點。</p>
      </header>

      <section className="personal-places-panel" aria-labelledby="personal-place-search-title">
        <h2 id="personal-place-search-title">搜尋並匯入地點</h2>
        <form className="personal-place-search-form" onSubmit={(event) => void searchPlaces(event)}>
          <div className="personal-place-search-fields">
            <label className="sr-only" htmlFor="personal-place-query">地點名稱或關鍵字</label>
            <input id="personal-place-query" value={query} onChange={(event) => setQuery(event.target.value.slice(0, MAX_SEARCH_LENGTH))} maxLength={MAX_SEARCH_LENGTH} placeholder="例如：嘉義咖啡廳、故宮博物院" />
            <label htmlFor="personal-place-origin">搜尋位置（選填）</label>
            <input id="personal-place-origin" value={searchOrigin} onChange={(event) => setSearchOrigin(event.target.value.slice(0, 160))} maxLength={160} placeholder="例如：高雄楠梓" />
          </div>
          <button className="community-hero-share-link" type="submit" disabled={isSearching || !query.trim()}><Search size={17} />{isSearching ? '搜尋中…' : '搜尋'}</button>
        </form>
        <p className="personal-place-help">搜尋位置留空時使用目前位置。</p>
        {errorMessage ? <p className="community-error" role="alert">{errorMessage}</p> : null}
        {message ? <p className="personal-place-status" role="status">{message}</p> : null}
        {isSearching ? <p className="community-empty" role="status"><LoaderCircle className="personal-place-spinner" />正在搜尋地點…</p> : null}
        {!isSearching && searchResults.length > 0 ? (
          <>
            <ul className="personal-place-results">
              {searchResults.map((place) => {
                const alreadySaved = savedPlaceIds.has(place.placeId)
                const checked = alreadySaved || selectedPlaceIds.has(place.placeId)
                return (
                  <li key={place.placeId}>
                    <div className={`personal-place-result${alreadySaved ? ' is-saved' : ''}`}>
                      <label className="personal-place-select"><input type="checkbox" checked={checked} disabled={alreadySaved} onChange={() => toggleSelection(place.placeId)} /><span className="sr-only">選取 {place.name}</span></label>
                      <span className="personal-place-result-icon"><MapPin size={19} /></span>
                      <span className="personal-place-result-copy"><strong>{place.name}</strong><small>{[formatPlaceDistance(place.distanceMeters), place.address || place.types.slice(0, 3).join('・') || 'Google Maps 地點'].filter(Boolean).join(' · ')}</small></span>
                      {alreadySaved ? <span className="personal-place-saved-label">已收藏</span> : <a href={place.googleMapsUrl} target="_blank" rel="noreferrer" aria-label={`在 Google Maps 開啟 ${place.name}`}><ExternalLink size={16} /></a>}
                    </div>
                  </li>
                )
              })}
            </ul>
            <div className="personal-place-import-actions"><span>已選 {selectedToImport.length} 個</span><button className="community-modal-submit" type="button" disabled={selectedToImport.length === 0 || isSaving} onClick={() => void importSelectedPlaces()}><BookmarkPlus size={17} />{isSaving ? '匯入中…' : '匯入所選地點'}</button></div>
          </>
        ) : null}
      </section>

      <PersonalPlaceFolders
        userId={user.id}
        savedPlaces={savedPlaces}
        details={placeDetails}
        isLoading={isLoadingSaved}
        isRefreshing={isRefreshing}
        searchOrigin={searchOrigin}
        refreshPlaces={refreshPlaceNames}
        removePlace={removeSavedPlace}
        removePlaces={removeSavedPlaces}
      />
    </section>
  )
}

function getErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error) || !error.message) return fallback
  if (/permission denied|schema cache|postgrest|relation .*does not exist|violates .*constraint|duplicate key|failed to fetch/i.test(error.message)) return fallback
  return error.message
}

function formatPlaceDistance(distanceMeters: number | null | undefined) {
  if (typeof distanceMeters !== 'number' || !Number.isFinite(distanceMeters) || distanceMeters < 0) return ''
  return distanceMeters >= 1000
    ? `約 ${(distanceMeters / 1000).toFixed(1)} 公里`
    : `約 ${Math.round(distanceMeters)} 公尺`
}
