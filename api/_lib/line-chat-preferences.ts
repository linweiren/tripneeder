import { createGenerationStore } from './trip-generations.js'

type Mode = 'scooter' | 'car' | 'public_transit'
type State = { duration?: number; transport?: Mode; durationAt?: number; transportAt?: number; expires: number }
const local = new Map<string, State>()
const TTL = 15 * 60_000

export async function saveLineChatPreference(userId: string, change: { duration?: number; transport?: Mode }, at: number) {
  if (!Number.isFinite(at) || at > Date.now() + 60_000 || at < Date.now() - TTL) return
  if (local.size > 5000) {
    for (const [key, value] of local) if (value.expires <= Date.now()) local.delete(key)
    if (local.size > 5000) local.delete(local.keys().next().value!)
  }
  const previous = local.get(userId)
  const state: State = previous && previous.expires > Date.now() ? { ...previous } : { expires: 0 }
  if (change.duration !== undefined && (state.durationAt === undefined || at >= state.durationAt)) {
    state.duration = change.duration; state.durationAt = at; state.expires = Date.now() + TTL
  }
  if (change.transport !== undefined && (state.transportAt === undefined || at >= state.transportAt)) {
    state.transport = change.transport; state.transportAt = at; state.expires = Date.now() + TTL
  }
  local.set(userId, state)
  try {
    const { error } = await createGenerationStore().rpc('save_line_chat_preference', {
      p_user_id: userId, p_duration: change.duration ?? null, p_transport: change.transport ?? null,
      p_event_at: new Date(at).toISOString(),
    })
    if (error) throw error
  } catch {
    // Migration not yet applied or database unavailable: retain existing local fallback.
  }
}

export async function readLineChatPreference(userId: string): Promise<{ duration?: number; transport?: Mode }> {
  const cached = local.get(userId)
  if (cached && cached.expires <= Date.now()) local.delete(userId)
  const fallback = local.get(userId)
  try {
    const { data, error } = await createGenerationStore().rpc('get_line_chat_preference', { p_user_id: userId })
    if (error) throw error
    if (data && typeof data === 'object') {
      const duration = [120, 180, 360, 600].includes(data.duration) ? data.duration as number : undefined
      const transport = ['scooter', 'car', 'public_transit'].includes(data.transport) ? data.transport as Mode : undefined
      const durationAt = typeof data.duration_at === 'string' ? Date.parse(data.duration_at) : 0
      const transportAt = typeof data.transport_at === 'string' ? Date.parse(data.transport_at) : 0
      return {
        duration: fallback?.durationAt && fallback.durationAt > (durationAt || 0) ? fallback.duration : duration,
        transport: fallback?.transportAt && fallback.transportAt > (transportAt || 0) ? fallback.transport : transport,
      }
    }
  } catch {
    // Confirmation still shows the actual selected or default values.
  }
  return fallback && fallback.expires > Date.now()
    ? { duration: fallback.duration, transport: fallback.transport } : {}
}
