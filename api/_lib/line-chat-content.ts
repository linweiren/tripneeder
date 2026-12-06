import type { messagingApi } from '@line/bot-sdk'
import { createGenerationStore } from './trip-generations.js'

type RecordRow = { plan?: unknown; created_at?: unknown }
export async function loadLineRecords(ownerId: string, kind: 'recent' | 'favorite'): Promise<RecordRow[]> {
  const { data, error } = await createGenerationStore().from('trip_records')
    .select('plan,created_at').eq('user_id', ownerId).eq('kind', kind)
    .order('created_at', { ascending: false }).limit(6)
  if (error) throw new Error('Records unavailable')
  return Array.isArray(data) ? data : []
}

export function buildLineRecordsMessage(rows: RecordRow[], kind: 'recent' | 'favorite', origin: string): messagingApi.Message {
  const title = kind === 'recent' ? '最近行程' : '我的收藏'
  const cards: messagingApi.FlexBubble[] = []
  for (const row of rows.slice(0, 6)) {
    if (!row || typeof row.plan !== 'object' || !row.plan || Array.isArray(row.plan)) continue
    const plan = row.plan as Record<string, unknown>
    if (typeof plan.title !== 'string' || !plan.title.trim()) continue
    const names = Array.isArray(plan.stops) ? plan.stops.flatMap(stop =>
      stop && typeof stop === 'object' && typeof stop.name === 'string' && stop.name.trim() ? [stop.name.trim().slice(0, 45)] : []).slice(0, 4) : []
    cards.push({ type: 'bubble', size: 'kilo', header: { type: 'box', layout: 'vertical', backgroundColor: '#426A50', contents: [{ type: 'text', text: title, color: '#FFFFFF', weight: 'bold', size: 'sm' }] },
      body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [
        { type: 'text', text: plan.title.trim().slice(0, 60), weight: 'bold', size: 'lg', color: '#31483A', wrap: true },
        { type: 'text', text: names.length ? names.join(' → ') : '查看完整行程', size: 'sm', color: '#718074', wrap: true },
        ...(typeof row.created_at === 'string' && !Number.isNaN(Date.parse(row.created_at)) ? [{ type: 'text' as const, text: new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(row.created_at)), size: 'xs' as const, color: '#87958A' }] : []),
      ] }, footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'link', color: '#426A50', action: { type: 'uri', label: '查看全部', uri: `${origin}/${kind === 'recent' ? 'recent' : 'favorites'}` } }] } })
  }
  if (!cards.length) return { type: 'text', text: kind === 'recent' ? '目前還沒有最近行程。' : '目前還沒有收藏行程。' }
  return { type: 'flex', altText: `${title}，共 ${cards.length} 筆`, contents: { type: 'carousel', contents: cards } }
}
