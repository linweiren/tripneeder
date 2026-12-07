import { supabase } from '../auth/supabaseClient'
import type { TripInput, TripPlan } from '../../types/trip'
import { deduplicateAndValidateSharedTrips, getSharedPlanSignature, isShareablePlan, sanitizeSharedPlan, validateSharedTripComments } from './communityData'
export type { SharedTripComment } from './communityData'
export { deduplicateAndValidateSharedTrips, getSharedPlanSignature, isShareablePlan, sanitizeSharedPlan } from './communityData'

export const COMMUNITY_TAG_LIMIT = 2
export const COMMUNITY_COMMENT_LIMIT = 500
export const COMMUNITY_JOURNAL_LIMIT = 5000
export const COMMUNITY_PHOTO_LIMIT = 12
export const COMMUNITY_PHOTO_MAX_BYTES = 8 * 1024 * 1024
export const COMMUNITY_PHOTO_BUCKET = 'shared-trip-photos'
export const COMMUNITY_PAGE_SIZE = 30
export const COMMUNITY_COMMENT_PAGE_SIZE = 50

export type SharedTripJournal = { body: string; updated_at: string | null }
export type SharedTripPhoto = { id: string; object_path: string; caption: string; sort_order: number; created_at: string; signed_url: string }
export type SharedTripExperience = { journal: SharedTripJournal | null; photos: SharedTripPhoto[]; is_owner: boolean }

let ownSharedPlanSignaturesRequest: Promise<Set<string>> | null = null
let ownSharedPlanOwnerId: string | null = null

export type SharedTrip = {
  id: string
  plan: TripPlan
  input: TripInput | null
  tags: string[]
  author_display_name: string
  created_at: string
  like_count: number
  comment_count: number
  view_count: number
  liked_by_me: boolean
  is_owner: boolean
}

export async function loadSharedTrips(
  tripId?: string,
  ownerOnly = false,
  page: { limit?: number; offset?: number; sort?: 'newest' | 'likes' | 'discussion' } = {},
): Promise<SharedTrip[]> {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { data, error } = await supabase.rpc('shared_trip_feed', {
    p_trip_id: tripId ?? null,
    p_owner_only: ownerOnly,
    p_limit: Math.min(100, Math.max(1, page.limit ?? COMMUNITY_PAGE_SIZE)),
    p_offset: Math.max(0, page.offset ?? 0),
    p_sort: page.sort ?? 'newest',
  })
  if (error) throw error
  if (!Array.isArray(data)) throw new Error('分享平台回傳格式不正確。')
  return deduplicateAndValidateSharedTrips(data)
}

export async function hasSharedPlan(planSignature: string): Promise<boolean> {
  const session = await supabase?.auth.getSession()
  const ownerId = session?.data.session?.user.id ?? null
  if (ownerId !== ownSharedPlanOwnerId) {
    ownSharedPlanOwnerId = ownerId
    ownSharedPlanSignaturesRequest = null
  }
  if (!ownerId) return false
  if (!ownSharedPlanSignaturesRequest) {
    ownSharedPlanSignaturesRequest = (async () => {
      const signatures = new Set<string>()
      for (let offset = 0; ; offset += COMMUNITY_PAGE_SIZE) {
        const trips = await loadSharedTrips(undefined, true, { offset })
        for (const trip of trips) signatures.add(getSharedPlanSignature(trip.plan))
        if (trips.length < COMMUNITY_PAGE_SIZE) break
      }
      return signatures
    })()
      .catch((error: unknown) => {
        ownSharedPlanSignaturesRequest = null
        throw error
      })
  }
  const planSignatures = await ownSharedPlanSignaturesRequest
  return planSignatures.has(planSignature)
}

export async function shareTrip(plan: TripPlan, tags: string[] = []) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  if (!isShareablePlan(plan)) throw new Error('行程詳情尚未完成或資料格式不完整，請完成行程後再分享。')
  const publicPlan = sanitizeSharedPlan(plan)
  const serialized = JSON.stringify(publicPlan)
  if (serialized.length > 200_000) throw new Error('行程資料過大，請精簡行程後再分享。')
  const { data, error } = await supabase.rpc('share_trip', {
    p_plan: publicPlan,
    p_input: null,
    p_tags: tags.slice(0, COMMUNITY_TAG_LIMIT),
  })
  if (error) throw error
  ownSharedPlanSignaturesRequest = null
  return data as string
}

export async function unshareTrip(tripId: string) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { data: photos, error: photoQueryError } = await supabase
    .from('shared_trip_photos')
    .select('object_path')
    .eq('shared_trip_id', tripId)
  if (photoQueryError && !isMissingPhotoTable(photoQueryError)) throw new Error('分享相簿暫時無法讀取，尚未取消分享，請稍後再試。')
  const paths = Array.isArray(photos) ? photos.map((photo) => photo.object_path).filter((path): path is string => typeof path === 'string') : []
  if (paths.length > 0) {
    const { error: storageError } = await supabase.storage.from(COMMUNITY_PHOTO_BUCKET).remove(paths)
    if (storageError) throw new Error('相簿相片清理失敗，尚未取消分享，請稍後再試。')
  }
  const { error } = await supabase.rpc('unshare_trip', { p_trip_id: tripId })
  if (error) throw error
  ownSharedPlanSignaturesRequest = null
}

export async function loadSharedTripExperience(tripId: string): Promise<SharedTripExperience> {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const client = supabase
  const [{ data: journal, error: journalError }, { data: photoRows, error: photoError }, shares] = await Promise.all([
    client.from('shared_trip_journals').select('body, updated_at').eq('shared_trip_id', tripId).maybeSingle(),
    client.from('shared_trip_photos').select('id, object_path, caption, sort_order, created_at').eq('shared_trip_id', tripId).eq('status', 'ready').order('sort_order', { ascending: true }).order('created_at', { ascending: true }).limit(COMMUNITY_PHOTO_LIMIT),
    loadSharedTrips(tripId, false, { limit: 1 }),
  ])
  if (journalError || photoError) throw new Error('分享心得與相簿暫時無法載入，請稍後再試。')
  const photos = await Promise.all((photoRows ?? []).flatMap((row): Promise<SharedTripPhoto | null>[] => {
    if (typeof row.id !== 'string' || typeof row.object_path !== 'string' || typeof row.caption !== 'string' || !Number.isInteger(row.sort_order) || typeof row.created_at !== 'string') return []
    return [client.storage.from(COMMUNITY_PHOTO_BUCKET).createSignedUrl(row.object_path, 600).then(({ data, error }) => {
      if (error || !data?.signedUrl) return null
      return { id: row.id, object_path: row.object_path, caption: row.caption, sort_order: row.sort_order, created_at: row.created_at, signed_url: data.signedUrl }
    })]
  }))
  return {
    journal: journal && typeof journal.body === 'string' ? { body: journal.body, updated_at: typeof journal.updated_at === 'string' ? journal.updated_at : null } : null,
    photos: photos.filter((photo): photo is SharedTripPhoto => photo !== null),
    is_owner: shares[0]?.is_owner === true,
  }
}

function isMissingPhotoTable(error: { code?: string; message?: string }) {
  return error.code === 'PGRST205' || error.code === '42P01' || /shared_trip_photos.*(not found|does not exist|schema cache)/i.test(error.message ?? '')
}

export async function saveSharedTripJournal(tripId: string, body: string) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const cleanBody = body.trim()
  if (cleanBody.length > COMMUNITY_JOURNAL_LIMIT) throw new Error(`心得最多 ${COMMUNITY_JOURNAL_LIMIT} 個字元。`)
  if (!cleanBody) {
    const { error } = await supabase.from('shared_trip_journals').delete().eq('shared_trip_id', tripId)
    if (error) throw error
    return
  }
  const { error } = await supabase.from('shared_trip_journals').upsert({
    shared_trip_id: tripId,
    body: cleanBody,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'shared_trip_id' })
  if (error) throw error
}

export async function uploadSharedTripPhoto(tripId: string, file: File, caption: string, sortOrder: number) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  if (file.type !== 'image/webp' || file.size > COMMUNITY_PHOTO_MAX_BYTES || file.size <= 0) throw new Error('相片格式或大小不符合限制。')
  if (caption.length > 300) throw new Error('相片說明最多 300 個字元。')
  const photoId = crypto.randomUUID()
  const objectPath = `${tripId}/${photoId}.webp`
  const { error: rowError } = await supabase.from('shared_trip_photos').insert({
    id: photoId,
    shared_trip_id: tripId,
    object_path: objectPath,
    caption: caption.trim(),
    sort_order: Math.min(COMMUNITY_PHOTO_LIMIT - 1, Math.max(0, sortOrder)),
    status: 'pending',
  })
  if (rowError) throw rowError

  const { error: uploadError } = await supabase.storage.from(COMMUNITY_PHOTO_BUCKET).upload(objectPath, file, {
    contentType: 'image/webp',
    cacheControl: '60',
    upsert: false,
  })
  if (uploadError) {
    await supabase.storage.from(COMMUNITY_PHOTO_BUCKET).remove([objectPath])
    await supabase.from('shared_trip_photos').delete().eq('id', photoId)
    throw uploadError
  }

  const { error: readyError } = await supabase.from('shared_trip_photos').update({ status: 'ready' }).eq('id', photoId)
  if (readyError) {
    await supabase.storage.from(COMMUNITY_PHOTO_BUCKET).remove([objectPath])
    await supabase.from('shared_trip_photos').delete().eq('id', photoId)
    throw readyError
  }
}

export async function deleteSharedTripPhoto(photo: Pick<SharedTripPhoto, 'id' | 'object_path'>) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { error: storageError } = await supabase.storage.from(COMMUNITY_PHOTO_BUCKET).remove([photo.object_path])
  if (storageError) throw storageError
  const { error } = await supabase.from('shared_trip_photos').delete().eq('id', photo.id)
  if (error) throw error
}

export async function reorderSharedTripPhoto(photoId: string, sortOrder: number) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { error } = await supabase.from('shared_trip_photos').update({ sort_order: sortOrder }).eq('id', photoId)
  if (error) throw error
}

export async function updateSharedTripPhotoCaption(photoId: string, caption: string) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  if (caption.length > 300) throw new Error('相片說明最多 300 個字元。')
  const { error } = await supabase.from('shared_trip_photos').update({ caption: caption.trim() }).eq('id', photoId)
  if (error) throw error
}

export async function loadSharedTripComments(tripId: string, offset = 0) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { data, error } = await supabase.rpc('shared_trip_comments_feed', {
    p_trip_id: tripId,
    p_limit: COMMUNITY_COMMENT_PAGE_SIZE + 1,
    p_offset: Math.max(0, offset),
  })
  if (error) throw error
  const rows = Array.isArray(data) ? data : []
  return { comments: validateSharedTripComments(rows.slice(0, COMMUNITY_COMMENT_PAGE_SIZE)), hasMore: rows.length > COMMUNITY_COMMENT_PAGE_SIZE }
}

export async function reportSharedTripComment(commentId: string, reason: 'spam' | 'harassment' | 'private_info' | 'other') {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { error } = await supabase.rpc('report_shared_trip_comment', { p_comment_id: commentId, p_reason: reason })
  if (error) throw error
}

export async function addSharedTripComment(tripId: string, body: string) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { error } = await supabase.rpc('add_shared_trip_comment', {
    p_trip_id: tripId,
    p_body: body,
  })
  if (error) throw error
}

export async function deleteSharedTripComment(commentId: string) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { error } = await supabase.rpc('delete_shared_trip_comment', {
    p_comment_id: commentId,
  })
  if (error) throw error
}

export async function recordSharedTripView(tripId: string) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { data, error } = await supabase.rpc('record_shared_trip_view', {
    p_trip_id: tripId,
  })
  if (error) throw error
  return data as number
}

export async function toggleSharedTripLike(tripId: string) {
  if (!supabase) throw new Error('分享平台尚未連接 Supabase。')
  const { data, error } = await supabase.rpc('toggle_shared_trip_like', {
    p_trip_id: tripId,
  })
  if (error) throw error
  const result = Array.isArray(data) ? data[0] : data
  if (!result) throw new Error('喜歡狀態更新失敗，請稍後再試。')
  return result as {
    liked: boolean
    like_count: number
  }
}
