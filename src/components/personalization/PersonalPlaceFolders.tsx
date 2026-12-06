import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ExternalLink, Folder, FolderOpen, MapPin, Plus, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useDialog } from '../../contexts/dialog'
import { supabase } from '../../services/auth/supabaseClient'
import { resolvePersonalSearchOrigin } from '../../services/personalPlaces/personalSearchOrigin'
import { buildGoogleMapsSearchUrl, type PersonalPlaceRecord, type PersonalPlaceSearchResult } from '../../services/personalPlaces/personalPlaceData'
import { filterPersonalFolder, placeCounty, type PersonalPlaceAssignment, type PersonalPlaceFolder } from '../../services/personalPlaces/personalPlaceFolders'
import type { PlaceCoordinates } from '../../../api/_lib/personal-place-ranking'
import { writeRequiredPersonalPlaces, writeRequiredPlaceNames } from '../../services/personalPlaces/requiredPersonalPlaces'
import { MAX_REQUIRED_PERSONAL_PLACES } from '../../services/ai/generationInput'

type Props = {
  userId: string
  savedPlaces: PersonalPlaceRecord[]
  details: Map<string, PersonalPlaceSearchResult>
  isLoading: boolean
  isRefreshing: boolean
  searchOrigin: string
  refreshPlaces: (ids: string[], showStatus?: boolean) => Promise<void>
  removePlace: (placeId: string) => Promise<void>
  removePlaces: (placeIds: string[]) => Promise<void>
}

const UNCATEGORIZED = 'uncategorized'
const ALL_PLACES = 'all-places'

export function PersonalPlaceFolders({ userId, savedPlaces, details, isLoading, isRefreshing, searchOrigin, refreshPlaces, removePlace, removePlaces }: Props) {
  const dialog = useDialog()
  const navigate = useNavigate()
  const [folders, setFolders] = useState<PersonalPlaceFolder[]>([])
  const [assignments, setAssignments] = useState<PersonalPlaceAssignment[]>([])
  const [activeFolder, setActiveFolder] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [rename, setRename] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadingFolders, setLoadingFolders] = useState(true)
  const [foldersAvailable, setFoldersAvailable] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [county, setCounty] = useState('')
  const [keyword, setKeyword] = useState('')
  const [distance, setDistance] = useState('')
  const [origin, setOrigin] = useState<PlaceCoordinates | null>(null)
  const [originText, setOriginText] = useState('')
  const [originQuery, setOriginQuery] = useState('')
  const [locating, setLocating] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())
  const [bulkTarget, setBulkTarget] = useState('')
  const locationRequest = useRef(0)

  const loadFolders = useCallback(async () => {
    if (!supabase) return
    setLoadingFolders(true)
    try {
      const [listResult, itemResult] = await Promise.all([
        supabase.from('personal_place_lists').select('id, name').eq('user_id', userId).order('created_at'),
        supabase.from('personal_place_list_items').select('place_id, list_id').eq('user_id', userId),
      ])
      if (listResult.error || itemResult.error) throw new Error('無法載入清單，請確認資料庫已更新或稍後再試。')
      setFolders((listResult.data ?? []).flatMap(row =>
        typeof row.id === 'string' && typeof row.name === 'string' ? [{ id: row.id, name: row.name }] : []))
      setAssignments((itemResult.data ?? []).flatMap(row =>
        typeof row.place_id === 'string' && typeof row.list_id === 'string'
          ? [{ placeId: row.place_id, folderId: row.list_id }] : []))
      setFoldersAvailable(true)
      setActiveFolder(current => current === ALL_PLACES ? null : current)
      setError('')
    } catch (reason) {
      setFoldersAvailable(false)
      setActiveFolder(null)
      setError(reason instanceof Error ? reason.message : '無法讀取清單。')
    } finally {
      setLoadingFolders(false)
    }
  }, [userId])

  useEffect(() => {
    setFolders([])
    setAssignments([])
    setActiveFolder(null)
    void loadFolders()
  }, [loadFolders])

  const folderByPlace = useMemo(() => new Map(assignments.map(item => [item.placeId, item.folderId])), [assignments])
  const folderPlaces = useMemo(() => savedPlaces.filter(place =>
    activeFolder === ALL_PLACES || (activeFolder === UNCATEGORIZED
      ? !folderByPlace.has(place.placeId) : folderByPlace.get(place.placeId) === activeFolder),
  ), [activeFolder, folderByPlace, savedPlaces])
  const counties = useMemo(() => [...new Set(folderPlaces.map(place => placeCounty(details.get(place.placeId)?.address ?? ''))
    .filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-TW')), [details, folderPlaces])
  const activeDistance = originQuery === searchOrigin.trim() ? distance : ''
  const filtered = useMemo(() => filterPersonalFolder(folderPlaces, details, {
    county, keyword, origin: activeDistance ? origin : null,
    maxDistanceKm: activeDistance && activeDistance !== 'nearest' ? Number(activeDistance) : null,
  }), [folderPlaces, details, county, keyword, origin, activeDistance])
  const activeName = activeFolder === ALL_PLACES ? '全部地點' :
    activeFolder === UNCATEGORIZED ? '未分類' : folders.find(folder => folder.id === activeFolder)?.name
  const checkedPlaces = savedPlaces.filter(place => checkedIds.has(place.placeId))

  async function openFolder(folderId: string) {
    if (activeFolder === folderId) {
      locationRequest.current += 1
      setActiveFolder(null)
      setLocating(false)
      return
    }
    locationRequest.current += 1
    setLocating(false)
    setActiveFolder(folderId)
    setRename(folders.find(folder => folder.id === folderId)?.name ?? '')
    setCounty('')
    setKeyword('')
    setDistance('')
    setOrigin(null)
    setOriginText('')
    setStatus('')
    const missing = savedPlaces.filter(place =>
      (folderId === ALL_PLACES || (folderId === UNCATEGORIZED ? !folderByPlace.has(place.placeId) : folderByPlace.get(place.placeId) === folderId)) &&
      !details.has(place.placeId)).map(place => place.placeId)
    if (missing.length) await refreshPlaces(missing, false)
  }

  async function createFolder(event: FormEvent) {
    event.preventDefault()
    const name = newName.trim()
    if (!supabase || !name || name.length > 30 || folders.length >= 2) return
    if (name === '未分類') { setError('「未分類」是預設名稱，請使用其他名稱。'); return }
    setBusy(true)
    setError('')
    try {
      const { error: insertError } = await supabase.from('personal_place_lists').insert({ user_id: userId, name })
      if (insertError) throw insertError
      setNewName('')
      await loadFolders()
      setStatus('清單已建立。')
    } catch {
      setError('無法建立清單，請確認名稱未重複且不超過兩個清單。')
    } finally { setBusy(false) }
  }

  async function renameFolder(event: FormEvent) {
    event.preventDefault()
    const name = rename.trim()
    if (!supabase || !activeFolder || activeFolder === UNCATEGORIZED || !name || name.length > 30) return
    if (name === '未分類') { setError('「未分類」是預設名稱，請使用其他名稱。'); return }
    setBusy(true)
    setError('')
    try {
      const { error: updateError } = await supabase.from('personal_place_lists').update({ name }).eq('user_id', userId).eq('id', activeFolder)
      if (updateError) throw updateError
      setFolders(current => current.map(folder => folder.id === activeFolder ? { ...folder, name } : folder))
      setStatus('名稱已更新。')
    } catch {
      setError('無法更改名稱，請確認名稱未重複。')
    } finally { setBusy(false) }
  }

  async function deleteFolder() {
    if (!supabase || !activeFolder || activeFolder === UNCATEGORIZED) return
    const confirmed = await dialog.confirm({ title: '刪除清單', message: '清單內的地點會移至未分類。', confirmLabel: '刪除清單', cancelLabel: '取消' })
    if (!confirmed) return
    setBusy(true)
    setError('')
    try {
      const { error: deleteError } = await supabase.from('personal_place_lists').delete().eq('user_id', userId).eq('id', activeFolder)
      if (deleteError) throw deleteError
      setFolders(current => current.filter(folder => folder.id !== activeFolder))
      setAssignments(current => current.filter(item => item.folderId !== activeFolder))
      setActiveFolder(null)
      setStatus('清單已刪除，地點已移至未分類。')
    } catch {
      setError('無法刪除清單，請稍後再試。')
    } finally { setBusy(false) }
  }

  async function movePlace(placeId: string, folderId: string) {
    if (!supabase) return
    setBusy(true)
    setError('')
    try {
      const result = folderId === UNCATEGORIZED
        ? await supabase.from('personal_place_list_items').delete().eq('user_id', userId).eq('place_id', placeId)
        : await supabase.from('personal_place_list_items').upsert(
          { user_id: userId, place_id: placeId, list_id: folderId }, { onConflict: 'user_id,place_id' })
      if (result.error) throw result.error
      setAssignments(current => [...current.filter(item => item.placeId !== placeId),
        ...(folderId === UNCATEGORIZED ? [] : [{ placeId, folderId }])])
      setStatus('地點已移動。')
    } catch {
      setError('無法移動地點，請稍後再試。')
    } finally { setBusy(false) }
  }

  function toggleChecked(placeId: string) {
    setCheckedIds(current => {
      const next = new Set(current)
      if (next.has(placeId)) next.delete(placeId)
      else next.add(placeId)
      return next
    })
  }

  async function moveChecked() {
    if (!supabase || !bulkTarget || !checkedPlaces.length) return
    setBusy(true)
    setError('')
    try {
      for (let index = 0; index < checkedPlaces.length; index += 20) {
        const ids = checkedPlaces.slice(index, index + 20).map(place => place.placeId)
        const result = bulkTarget === UNCATEGORIZED
          ? await supabase.from('personal_place_list_items').delete().eq('user_id', userId).in('place_id', ids)
          : await supabase.from('personal_place_list_items').upsert(
            ids.map(placeId => ({ user_id: userId, place_id: placeId, list_id: bulkTarget })),
            { onConflict: 'user_id,place_id' })
        if (result.error) throw result.error
      }
      await loadFolders()
      setCheckedIds(new Set())
      setStatus('所選地點已移動。')
    } catch {
      await loadFolders()
      setError('部分地點無法移動，請確認清單後重試。')
    } finally { setBusy(false) }
  }

  async function deleteChecked() {
    if (!checkedPlaces.length) return
    const confirmed = await dialog.confirm({
      title: '刪除所選地點', message: `確定刪除 ${checkedPlaces.length} 個地點？`,
      confirmLabel: '刪除', cancelLabel: '取消',
    })
    if (!confirmed) return
    setBusy(true)
    setError('')
    try {
      await removePlaces(checkedPlaces.map(place => place.placeId))
      setCheckedIds(new Set())
      setStatus('所選地點已刪除。')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '部分地點未能刪除，請稍後再試。')
    } finally { setBusy(false) }
  }

  function useCheckedForTrip() {
    if (!checkedPlaces.length) return
    if (checkedPlaces.length > MAX_REQUIRED_PERSONAL_PLACES) {
      setError(`行程必去地點最多選擇 ${MAX_REQUIRED_PERSONAL_PLACES} 個，請取消多餘的勾選。`)
      return
    }
    setError('')
    try {
      writeRequiredPersonalPlaces(userId, checkedPlaces.map(place => place.placeId))
      writeRequiredPlaceNames(userId, Object.fromEntries(checkedPlaces.flatMap(place => {
        const name = details.get(place.placeId)?.name
        return name ? [[place.placeId, name]] : []
      })))
      navigate('/')
    } catch {
      setError('無法儲存本次必去地點，請檢查瀏覽器儲存設定。')
    }
  }

  async function selectDistance(value: string) {
    const requestId = ++locationRequest.current
    setError('')
    if (!value) { setDistance(''); setOrigin(null); setOriginText(''); return }
    if (!supabase) return
    setLocating(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const result = await resolvePersonalSearchOrigin(searchOrigin, session?.access_token)
      if (requestId !== locationRequest.current) return
      if (!result.origin) throw new Error('無法取得位置，請在上方輸入搜尋位置。')
      setOrigin({ latitude: result.origin.latitude, longitude: result.origin.longitude })
      setOriginText(result.label || (result.origin.accuracy > 500 ? '目前定位精度較低' : '目前位置'))
      setOriginQuery(searchOrigin.trim())
      setDistance(value)
    } catch (reason) {
      if (requestId === locationRequest.current) setError(reason instanceof Error ? reason.message : '無法取得位置。')
    } finally { if (requestId === locationRequest.current) setLocating(false) }
  }

  return (
    <section className="personal-places-panel" aria-labelledby="personal-place-saved-title">
      <div className="personal-place-list-heading">
        <div><h2 id="personal-place-saved-title">我的清單</h2><p>{foldersAvailable ? `${folders.length}/2 個清單 · ` : ''}{savedPlaces.length} 個地點</p></div>
        {!foldersAvailable && !loadingFolders ? <button className="community-detail-button" type="button" onClick={() => void loadFolders()}>重新載入</button> : null}
      </div>
      {error ? <p className="community-error" role="alert">{error}</p> : null}
      {status ? <p className="personal-place-status" role="status">{status}</p> : null}
      {foldersAvailable && folders.length < 2 ? <form className="personal-folder-create" onSubmit={event => void createFolder(event)}>
        <label className="sr-only" htmlFor="new-personal-folder">清單名稱</label>
        <input id="new-personal-folder" value={newName} onChange={event => setNewName(event.target.value)} maxLength={30} placeholder="輸入清單名稱" />
        <button className="community-hero-share-link" disabled={busy || !newName.trim()} type="submit"><Plus size={16} />新增清單</button>
      </form> : null}
      {isLoading || loadingFolders ? <p className="community-empty" role="status">正在載入清單…</p> : (
        <>
          <div className="personal-folder-grid">
            {foldersAvailable ? folders.map(folder => <button type="button" key={folder.id} className={`personal-folder-button${activeFolder === folder.id ? ' is-active' : ''}`} disabled={isRefreshing}
              aria-expanded={activeFolder === folder.id} onClick={() => void openFolder(folder.id)}>
              {activeFolder === folder.id ? <FolderOpen size={20} /> : <Folder size={20} />}<span>{folder.name}</span>
              <small>{savedPlaces.filter(place => folderByPlace.get(place.placeId) === folder.id).length}</small>
            </button>) : null}
            {foldersAvailable ? (
            <button type="button" className={`personal-folder-button${activeFolder === UNCATEGORIZED ? ' is-active' : ''}`}
              disabled={isRefreshing} aria-expanded={activeFolder === UNCATEGORIZED} onClick={() => void openFolder(UNCATEGORIZED)}>
              {activeFolder === UNCATEGORIZED ? <FolderOpen size={20} /> : <Folder size={20} />}<span>未分類</span>
              <small>{savedPlaces.filter(place => !folderByPlace.has(place.placeId)).length}</small>
            </button>) : <button type="button" className={`personal-folder-button${activeFolder === ALL_PLACES ? ' is-active' : ''}`}
              disabled={isRefreshing} aria-expanded={activeFolder === ALL_PLACES} onClick={() => void openFolder(ALL_PLACES)}>
              <Folder size={20} /><span>全部地點</span><small>{savedPlaces.length}</small>
            </button>}
          </div>
          {activeFolder && activeName ? <>
            <div className="personal-folder-heading"><h3>{activeName}</h3><span>{filtered.length} 個地點</span></div>
            <div className="personal-folder-bulk">
              <button type="button" className="community-detail-button" disabled={busy} onClick={() => {
                setSelecting(current => !current)
                setCheckedIds(new Set())
              }}>{selecting ? '完成勾選' : '勾選地點'}</button>
              {selecting ? <>
                <button type="button" className="community-detail-button" disabled={busy || !filtered.length} onClick={() =>
                  setCheckedIds(current => new Set([...current, ...filtered.map(item => item.place.placeId)]))}>全選顯示地點</button>
                <span>已選 {checkedPlaces.length} 個</span>
                {foldersAvailable ? <><label className="sr-only" htmlFor="personal-bulk-target">移至清單</label>
                  <select id="personal-bulk-target" value={bulkTarget} onChange={event => setBulkTarget(event.target.value)}>
                    <option value="">選擇清單</option><option value={UNCATEGORIZED}>未分類</option>
                    {folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                  </select>
                  <button type="button" className="community-detail-button" disabled={busy || !bulkTarget || !checkedPlaces.length} onClick={() => void moveChecked()}>移動</button></> : null}
                <button type="button" className="community-detail-button" disabled={busy || !checkedPlaces.length} onClick={() => void deleteChecked()}>刪除所選</button>
                <button type="button" className="community-hero-share-link" disabled={busy || !checkedPlaces.length} onClick={useCheckedForTrip}>加入行程必去（最多 2 個）</button>
              </> : null}
            </div>
            {activeFolder !== UNCATEGORIZED && activeFolder !== ALL_PLACES ? <form className="personal-folder-edit" onSubmit={event => void renameFolder(event)}>
              <label className="sr-only" htmlFor="rename-personal-folder">清單名稱</label>
              <input id="rename-personal-folder" value={rename} onChange={event => setRename(event.target.value)} maxLength={30} />
              <button type="submit" className="community-detail-button" disabled={busy || !rename.trim() || rename.trim() === activeName}>更名</button>
              <button type="button" className="community-detail-button" disabled={busy} onClick={() => void deleteFolder()}>刪除清單</button>
            </form> : null}
            <div className="personal-folder-filters">
              <label>地區<select value={county} onChange={event => setCounty(event.target.value)}><option value="">所有地區</option>{counties.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
              <label>距離<select value={activeDistance} disabled={locating} onChange={event => void selectDistance(event.target.value)}>
                <option value="">不限距離</option><option value="nearest">由近到遠</option><option value="1">1 公里內</option><option value="5">5 公里內</option><option value="10">10 公里內</option><option value="25">25 公里內</option><option value="50">50 公里內</option>
              </select></label>
              <label>地區關鍵字<input value={keyword} onChange={event => setKeyword(event.target.value)} maxLength={80} placeholder="例如：左營" /></label>
            </div>
            {originText && activeDistance ? <p className="personal-place-help">距離基準：{originText}（直線距離）</p> : null}
            {isRefreshing ? <p className="personal-place-help" role="status">正在載入地點資料…</p> : null}
            {!filtered.length ? <p className="community-empty">{folderPlaces.length ? '沒有符合條件的地點。' : '這個清單還沒有地點。'}</p> :
              <ul className="personal-place-results personal-place-saved-list">
                {filtered.map(({ place, detail, distanceMeters }) => {
                  const mapsUrl = buildGoogleMapsSearchUrl(place.placeId, detail?.address || detail?.name)
                  return <li key={place.placeId}><div className={`personal-place-result${selecting ? ' is-selecting' : ''}`}>
                    {selecting ? <label className="personal-place-select"><input type="checkbox" checked={checkedIds.has(place.placeId)}
                      disabled={busy} onChange={() => toggleChecked(place.placeId)} /><span className="sr-only">選取 {detail?.name ?? '地點'}</span></label> : null}
                    <span className="personal-place-result-icon"><MapPin size={19} /></span>
                    <span className="personal-place-result-copy"><strong>{detail?.name ?? '已收藏的 Google Maps 地點'}</strong>
                      <small>{[distanceMeters === null ? '' : `約 ${(distanceMeters / 1000).toFixed(1)} 公里`, detail?.address || (isRefreshing ? '載入中…' : '地點資料尚未載入')].filter(Boolean).join(' · ')}</small>
                      {foldersAvailable ? <label className="personal-place-move">移至清單<select aria-label={`移動${detail?.name ?? '地點'}`} value={folderByPlace.get(place.placeId) ?? UNCATEGORIZED} disabled={busy}
                        onChange={event => void movePlace(place.placeId, event.target.value)}>
                        <option value={UNCATEGORIZED}>未分類</option>{folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                      </select></label> : null}
                    </span>
                    {mapsUrl ? <a href={mapsUrl} target="_blank" rel="noreferrer" aria-label={`在 Google Maps 開啟 ${detail?.name ?? '已收藏地點'}`}><ExternalLink size={16} /></a> : null}
                    <button className="personal-place-remove" type="button" aria-label={`移除${detail?.name ?? '已收藏地點'}`} onClick={() => void removePlace(place.placeId)}><Trash2 size={17} /></button>
                  </div></li>
                })}
              </ul>}
            {!isRefreshing && folderPlaces.some(place => !details.has(place.placeId)) ? <button className="community-detail-button" type="button"
              onClick={() => void refreshPlaces(folderPlaces.filter(place => !details.has(place.placeId)).map(place => place.placeId), true)}>重新載入地點</button> : null}
          </> : null}
        </>
      )}
    </section>
  )
}
