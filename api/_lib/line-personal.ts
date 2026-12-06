import type { messagingApi } from '@line/bot-sdk'
import { searchPersonalLibraryPlaces, refreshPersonalLibraryPlaces } from './google-places-replacement.js'
import { createGenerationStore } from './trip-generations.js'
import { confirmationSignature } from './line-security.js'

const hasControl = (value: string) => [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
const actions = (labels: string[], actionText: (label: string) => string): messagingApi.QuickReply => ({
  items:labels.map(label => ({ type:'action', action:{ type:'message', label:label.slice(0,20), text:actionText(label) } })),
})

type Folder = { id:string; name:string }
export async function loadLineFolders(owner: string): Promise<Folder[]> {
  const { data, error } = await createGenerationStore().from('personal_place_lists').select('id,name').eq('user_id',owner).order('created_at')
  if (error) throw new Error('Lists unavailable')
  return (data ?? []).filter(item => typeof item.id === 'string' && typeof item.name === 'string' && item.name.length <= 30).slice(0, 2)
}
export function showLineFolders(folders: Folder[]): messagingApi.TextMessage {
  const names = [...folders.map(folder => folder.name), '未分類']
  return { type:'text', text:'我的地點\n選擇清單查看；也可以輸入「搜尋地點 高雄咖啡廳」。', quickReply:{ items:[...(actions(names, name => `地點清單 ${name}`).items ?? []), ...(actions(['搜尋地點'], name => name).items ?? [])] } }
}
export async function loadLineFolder(owner: string, name: string, page: number) {
  const db = createGenerationStore()
  const folders = await loadLineFolders(owner)
  const selected = name === '未分類' ? null : folders.find(folder => folder.name === name)
  if (name !== '未分類' && !selected) throw new Error('List not found')
  const [places, assignments] = await Promise.all([
    db.from('user_saved_places').select('place_id').eq('user_id', owner).order('created_at', { ascending:false }).limit(500),
    db.from('personal_place_list_items').select('place_id,list_id').eq('user_id', owner).limit(500),
  ])
  if (places.error || assignments.error) throw new Error('Places unavailable')
  const map = new Map((assignments.data ?? []).map(row => [row.place_id, row.list_id]))
  const ids = (places.data ?? []).map(row => row.place_id).filter(id => typeof id === 'string' && (selected ? map.get(id) === selected.id : !map.has(id)))
  const offset = (page - 1) * 6
  if (offset >= ids.length) return { places:[], total:ids.length }
  const requested = ids.slice(offset, offset + 6)
  const result = await refreshPersonalLibraryPlaces(requested)
  const byId = new Map(result.map(item => [item.placeId, item]))
  return { places:requested.flatMap(id => byId.has(id) ? [byId.get(id)!] : []), total:ids.length }
}

type Place = { placeId:string; name:string; address:string; googleMapsUrl:string }
function placeBubble(place: Place, action: messagingApi.Action): messagingApi.FlexBubble {
  return { type:'bubble', size:'kilo', body:{ type:'box', layout:'vertical', spacing:'md', contents:[
    { type:'text', text:place.name.slice(0,80), weight:'bold', color:'#31483A', size:'lg', wrap:true },
    { type:'text', text:place.address.slice(0,120) || '地址暫無資料', color:'#718074', size:'sm', wrap:true },
  ] }, footer:{ type:'box', layout:'vertical', contents:[{ type:'button', style:'link', color:'#426A50', action }] } }
}
export function showLineFolder(name: string, places: Place[], page: number, total: number): messagingApi.Message[] {
  const messages: messagingApi.Message[] = []
  if (places.length) messages.push({ type:'flex', altText:`${name}清單，第 ${page} 頁`, contents:{ type:'carousel', contents:places.map(place => placeBubble(place, { type:'uri', label:'開啟地圖', uri:place.googleMapsUrl })) } })
  else messages.push({ type:'text', text:total ? '這一頁目前沒有可顯示的地點，請稍後再試。' : `${name}目前沒有地點。` })
  const nav = [ ...(page > 1 ? ['上一頁'] : []), ...(page * 6 < total ? ['下一頁'] : []), '返回清單' ]
  if (total || nav.length > 1) messages.push({ type:'text', text:`${name} · 第 ${page} 頁，共 ${total} 個地點`, quickReply:actions(nav, label => label === '返回清單' ? '我的地點' : `地點清單 ${name} 頁碼:${label === '上一頁' ? page - 1 : page + 1}`) })
  return messages
}

export async function searchLinePlaces(query: string, lineId: string, owner: string, at: number, search = searchPersonalLibraryPlaces): Promise<messagingApi.Message> {
  if (!query.trim() || query.length > 160 || hasControl(query)) return { type:'text', text:'請輸入「搜尋地點 地點名稱」。' }
  const places = await search(query.trim())
  const bubbles = places.flatMap(place => {
    if (!/^[A-Za-z0-9_-]{5,160}$/.test(place.placeId)) return []
    const sig = confirmationSignature(lineId, owner, `place:${place.placeId}`, String(at))
    const data = new URLSearchParams({ action:'save_personal_place', place:place.placeId, at:String(at), sig }).toString()
    if (data.length > 300) return []
    return [placeBubble(place, { type:'postback', label:'加入我的地點', data, displayText:`加入 ${place.name.slice(0,40)}` })]
  }).slice(0, 10)
  return bubbles.length ? { type:'flex', altText:'搜尋地點，左右滑動選擇', contents:{ type:'carousel', contents:bubbles } } : { type:'text', text:'找不到符合的地點，請換個關鍵字。' }
}
export async function saveLinePlace(owner: string, lineId: string, placeId: string, refresh = refreshPersonalLibraryPlaces): Promise<void> {
  if (!/^[A-Za-z0-9_-]{5,160}$/.test(placeId)) throw new Error('Invalid place')
  const found = await refresh([placeId])
  if (!found.some(place => place.placeId === placeId)) throw new Error('Place unavailable')
  const { data, error } = await createGenerationStore().rpc('line_save_personal_place', { p_user_id:owner, p_line_user_id:lineId, p_place_id:placeId })
  if (error || data !== true) throw new Error('Place save unavailable')
}
