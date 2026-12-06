import { useEffect, useMemo, useState, type ChangeEvent } from 'react'
import { ArrowDown, ArrowUp, Camera, LoaderCircle, Save, Trash2, X } from 'lucide-react'
import { useDialog } from '../../contexts/dialog'
import {
  COMMUNITY_JOURNAL_LIMIT,
  COMMUNITY_PHOTO_LIMIT,
  deleteSharedTripPhoto,
  loadSharedTripExperience,
  reorderSharedTripPhoto,
  saveSharedTripJournal,
  updateSharedTripPhotoCaption,
  uploadSharedTripPhoto,
  type SharedTripExperience as SharedTripExperienceData,
  type SharedTripPhoto,
} from '../../services/community/communityService'
import { prepareSharedPhotoFile } from '../../services/community/sharedTripMedia'

export function SharedTripExperience({ tripId }: { tripId: string }) {
  const dialog = useDialog()
  const [experience, setExperience] = useState<SharedTripExperienceData | null>(null)
  const [journalDraft, setJournalDraft] = useState('')
  const [isEditingJournal, setIsEditingJournal] = useState(false)
  const [captionDrafts, setCaptionDrafts] = useState<Record<string, string>>({})
  const [activePhoto, setActivePhoto] = useState<SharedTripPhoto | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSavingJournal, setIsSavingJournal] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [busyPhotoId, setBusyPhotoId] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')

  async function refresh() {
    const next = await loadSharedTripExperience(tripId)
    setExperience(next)
    setJournalDraft(next.journal?.body ?? '')
    setCaptionDrafts(Object.fromEntries(next.photos.map((photo) => [photo.id, photo.caption])))
  }

  useEffect(() => {
    let active = true
    setIsLoading(true)
    setErrorMessage('')
    void loadSharedTripExperience(tripId)
      .then((next) => {
        if (!active) return
        setExperience(next)
        setJournalDraft(next.journal?.body ?? '')
        setCaptionDrafts(Object.fromEntries(next.photos.map((photo) => [photo.id, photo.caption])))
      })
      .catch((error: unknown) => { if (active) setErrorMessage(getErrorMessage(error, '分享心得與相簿載入失敗。')) })
      .finally(() => { if (active) setIsLoading(false) })
    return () => { active = false }
  }, [tripId])

  useEffect(() => {
    if (!activePhoto) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setActivePhoto(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePhoto])

  const photos = useMemo(() => experience?.photos ?? [], [experience])
  const remainingPhotoCount = Math.max(0, COMMUNITY_PHOTO_LIMIT - photos.length)
  const unsavedCaptions = useMemo(() => new Set(photos.filter((photo) => (captionDrafts[photo.id] ?? photo.caption) !== photo.caption).map((photo) => photo.id)), [captionDrafts, photos])

  async function saveJournal() {
    setIsSavingJournal(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      await saveSharedTripJournal(tripId, journalDraft)
      await refresh()
      setIsEditingJournal(false)
      setStatusMessage('心得已儲存並公開在此分享頁。')
    } catch (error) {
      setErrorMessage(getErrorMessage(error, '心得儲存失敗，請稍後再試。'))
    } finally {
      setIsSavingJournal(false)
    }
  }

  async function uploadPhotos(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (!files.length || !experience?.is_owner || remainingPhotoCount === 0) return
    setIsUploading(true)
    setErrorMessage('')
    setStatusMessage('')
    let uploadedCount = 0
    try {
      for (const [index, sourceFile] of files.slice(0, remainingPhotoCount).entries()) {
        const safeFile = await prepareSharedPhotoFile(sourceFile)
        await uploadSharedTripPhoto(tripId, safeFile, '', photos.length + index)
        uploadedCount += 1
      }
      await refresh()
      setStatusMessage(`已上傳 ${uploadedCount} 張相片；圖片已縮小並移除原始相片 metadata。`)
      if (files.length > remainingPhotoCount) setStatusMessage(`已上傳 ${uploadedCount} 張相片；相簿最多 ${COMMUNITY_PHOTO_LIMIT} 張，其餘未上傳。`)
    } catch (error) {
      if (uploadedCount > 0) await refresh().catch(() => undefined)
      setErrorMessage(getErrorMessage(error, uploadedCount ? `已上傳 ${uploadedCount} 張，其餘相片失敗。` : '相片上傳失敗，請稍後再試。'))
    } finally {
      setIsUploading(false)
    }
  }

  async function deletePhoto(photo: SharedTripPhoto) {
    if (!(await dialog.confirm({ title: '刪除相片', message: '確定從這則旅人分享移除相片嗎？', confirmLabel: '刪除相片' }))) return
    setBusyPhotoId(photo.id)
    setErrorMessage('')
    try {
      await deleteSharedTripPhoto(photo)
      setActivePhoto((current) => current?.id === photo.id ? null : current)
      await refresh()
      setStatusMessage('相片已從分享相簿刪除。')
    } catch (error) {
      setErrorMessage(getErrorMessage(error, '相片刪除失敗，請稍後再試。'))
    } finally {
      setBusyPhotoId('')
    }
  }

  async function movePhoto(photo: SharedTripPhoto, direction: -1 | 1) {
    const index = photos.findIndex((item) => item.id === photo.id)
    const target = photos[index + direction]
    if (!target) return
    setBusyPhotoId(photo.id)
    try {
      await Promise.all([
        reorderSharedTripPhoto(photo.id, target.sort_order),
        reorderSharedTripPhoto(target.id, photo.sort_order),
      ])
      await refresh()
    } catch (error) {
      setErrorMessage(getErrorMessage(error, '相片排序更新失敗。'))
    } finally {
      setBusyPhotoId('')
    }
  }

  async function saveCaption(photo: SharedTripPhoto) {
    setBusyPhotoId(photo.id)
    try {
      await updateSharedTripPhotoCaption(photo.id, captionDrafts[photo.id] ?? '')
      await refresh()
      setStatusMessage('相片說明已更新。')
    } catch (error) {
      setErrorMessage(getErrorMessage(error, '相片說明更新失敗。'))
    } finally {
      setBusyPhotoId('')
    }
  }

  return (
    <section className="community-experience" aria-label="分享者心得與相簿">
      {errorMessage ? <p className="community-error" role="alert">{errorMessage}</p> : null}
      {statusMessage ? <p className="personal-place-status" role="status">{statusMessage}</p> : null}

      <section className="community-journal" aria-labelledby="community-journal-title">
        <header className="community-experience-heading">
          <div><p className="community-experience-kicker">TRAVELER'S NOTE</p><h2 id="community-journal-title">旅人心得</h2></div>
          {experience?.is_owner && !isEditingJournal ? <button className="community-detail-button" type="button" onClick={() => setIsEditingJournal(true)}>{experience.journal?.body ? '編輯心得' : '寫下心得'}</button> : null}
        </header>
        {isLoading ? <p className="community-comments-status" role="status">正在載入分享內容…</p> : isEditingJournal && experience?.is_owner ? (
          <div className="community-journal-editor">
            <label className="sr-only" htmlFor="community-journal-draft">旅人心得</label>
            <textarea id="community-journal-draft" value={journalDraft} onChange={(event) => setJournalDraft(event.target.value.slice(0, COMMUNITY_JOURNAL_LIMIT))} maxLength={COMMUNITY_JOURNAL_LIMIT} placeholder="分享旅途中最喜歡的片刻、實際心得或給其他旅人的建議…" />
            <div className="community-journal-actions"><span>{journalDraft.length}/{COMMUNITY_JOURNAL_LIMIT}</span><button className="community-modal-cancel" type="button" onClick={() => { setJournalDraft(experience.journal?.body ?? ''); setIsEditingJournal(false) }} disabled={isSavingJournal}>取消</button><button className="community-modal-submit" type="button" onClick={() => void saveJournal()} disabled={isSavingJournal}>{isSavingJournal ? '儲存中…' : '儲存心得'}</button></div>
            <p className="community-journal-privacy">儲存後，任何能瀏覽這則分享的人都能看見心得。</p>
          </div>
        ) : experience?.journal?.body ? <p className="community-journal-body">{experience.journal.body}</p> : <p className="community-journal-empty">{experience?.is_owner ? '寫下你的真實體驗，讓其他旅人了解這趟行程。' : '分享者尚未撰寫心得。'}</p>}
      </section>

      <section className="community-album" aria-labelledby="community-album-title">
        <header className="community-experience-heading">
          <div><p className="community-experience-kicker">TRIP ALBUM</p><h2 id="community-album-title">行程相簿 <span>{photos.length}/{COMMUNITY_PHOTO_LIMIT}</span></h2></div>
        {experience?.is_owner && remainingPhotoCount > 0 ? <label className={`community-photo-upload${isUploading ? ' is-disabled' : ''}`}><Camera size={17} />{isUploading ? '處理相片中…' : '上傳相片'}<input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={isUploading} onChange={(event) => void uploadPhotos(event)} /></label> : null}
        </header>
        {experience?.is_owner ? <p className="community-journal-privacy">上傳的相片會公開在這則分享頁；請先確認照片未包含住址、車牌或其他私人資訊。</p> : null}
        {isLoading ? <p className="community-comments-status" role="status">正在載入相簿…</p> : photos.length === 0 ? <p className="community-album-empty">{experience?.is_owner ? '上傳旅途照片，為這則分享留下回憶。' : '分享者尚未上傳相片。'}</p> : (
          <div className="community-photo-grid">
            {photos.map((photo, index) => (
              <figure className="community-photo-card" key={photo.id}>
                <button className="community-photo-preview" type="button" onClick={() => setActivePhoto(photo)} aria-label={`放大查看相片 ${index + 1}`}><img src={photo.signed_url} alt={photo.caption || `行程相片 ${index + 1}`} loading="lazy" /></button>
                {experience?.is_owner ? <div className="community-photo-owner-tools">
                  <label className="sr-only" htmlFor={`shared-photo-caption-${photo.id}`}>相片說明</label>
                  <textarea id={`shared-photo-caption-${photo.id}`} rows={2} maxLength={300} value={captionDrafts[photo.id] ?? ''} onChange={(event) => setCaptionDrafts((current) => ({ ...current, [photo.id]: event.target.value.slice(0, 300) }))} placeholder="加入相片說明" />
                  {unsavedCaptions.has(photo.id) ? <button type="button" title="儲存相片說明" aria-label="儲存相片說明" onClick={() => void saveCaption(photo)} disabled={busyPhotoId === photo.id}><Save size={16} /></button> : null}
                  <button type="button" title="往前移" aria-label="相片往前移" onClick={() => void movePhoto(photo, -1)} disabled={index === 0 || busyPhotoId === photo.id}><ArrowUp size={16} /></button>
                  <button type="button" title="往後移" aria-label="相片往後移" onClick={() => void movePhoto(photo, 1)} disabled={index === photos.length - 1 || busyPhotoId === photo.id}><ArrowDown size={16} /></button>
                  <button type="button" title="刪除相片" aria-label="刪除相片" onClick={() => void deletePhoto(photo)} disabled={busyPhotoId === photo.id}><Trash2 size={16} /></button>
                </div> : photo.caption ? <figcaption>{photo.caption}</figcaption> : null}
              </figure>
            ))}
          </div>
        )}
      </section>

      {activePhoto ? <div className="community-photo-lightbox" role="dialog" aria-modal="true" aria-label="相片預覽" onClick={() => setActivePhoto(null)}><div className="community-photo-lightbox-content" onClick={(event) => event.stopPropagation()}><button type="button" aria-label="關閉相片預覽" onClick={() => setActivePhoto(null)}><X size={22} /></button><img src={activePhoto.signed_url} alt={activePhoto.caption || '行程相片'} />{activePhoto.caption ? <p>{activePhoto.caption}</p> : null}</div></div> : null}
      {isUploading ? <p className="community-album-upload-status" role="status"><LoaderCircle />正在壓縮並上傳相片，請保持此頁開啟。</p> : null}
    </section>
  )
}

function getErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error) || !error.message) return fallback
  if (/permission denied|schema cache|postgrest|relation .*does not exist|violates .*constraint|duplicate key|failed to fetch/i.test(error.message)) return fallback
  return error.message
}
