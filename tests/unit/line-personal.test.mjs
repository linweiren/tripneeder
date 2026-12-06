import test from 'node:test'
import assert from 'node:assert/strict'
import { showLineFolders, showLineFolder, searchLinePlaces, saveLinePlace } from '../../api/_lib/line-personal.ts'
import { confirmationSignature } from '../../api/_lib/line-security.ts'

test('personal place lists expose folders, pagination and map cards', () => {
  const folders=showLineFolders([{id:'id',name:'旅行'}])
  assert.deepEqual(folders.quickReply.items.map(x=>x.action.text), ['地點清單 旅行','地點清單 未分類','搜尋地點'])
  const messages=showLineFolder('旅行',[{name:'景點',address:'地址',placeId:'ChIJabc',googleMapsUrl:'https://www.google.com/maps/search/?api=1&query=x'}],1,9)
  assert.equal(messages[0].contents.type,'carousel'); assert.match(JSON.stringify(messages),/地點清單 旅行 頁碼:2/)
})
test('place search signs each explicit selection for its bound owner', async t => {
  for (const [key,value] of Object.entries({LINE_CHANNEL_SECRET:'test-secret',LINE_CHANNEL_ACCESS_TOKEN:'test-token',LINE_APP_URL:'https://example.com',SUPABASE_URL:'https://db.example',SUPABASE_SERVICE_ROLE_KEY:'test-service'})) {
    const old=process.env[key]; process.env[key]=value; t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
  }
  const line='U'+'a'.repeat(32), owner='11111111-1111-4111-8111-111111111111', at=Date.now()
  const message=await searchLinePlaces('咖啡廳',line,owner,at,async ()=>[{placeId:'ChIJtest123',name:'咖啡館',address:'高雄',googleMapsUrl:'https://maps.google.com/',types:[]}])
  const button=message.contents.contents[0].footer.contents[0].action
  const params=new URLSearchParams(button.data)
  assert.equal(params.get('place'),'ChIJtest123')
  assert.equal(params.get('sig'),confirmationSignature(line,owner,'place:ChIJtest123',String(at)))
  assert.notEqual(params.get('sig'),confirmationSignature(line,'22222222-2222-4222-8222-222222222222','place:ChIJtest123',String(at)))
})
test('save verifies the Google result and calls the bound-user RPC', async t => {
  const oldUrl=process.env.SUPABASE_URL, oldKey=process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.SUPABASE_URL='https://unit-test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY='unit-service'
  t.after(()=>{if(oldUrl===undefined)delete process.env.SUPABASE_URL;else process.env.SUPABASE_URL=oldUrl;if(oldKey===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=oldKey})
  let requests=0
  t.mock.method(globalThis,'fetch',async (url, init)=>{
    requests++; assert.equal(new URL(url).pathname,'/rest/v1/rpc/line_save_personal_place')
    assert.deepEqual(JSON.parse(init.body),{p_user_id:'owner-a',p_line_user_id:'Uabc',p_place_id:'ChIJtest123'})
    return Response.json(true)
  })
  await assert.rejects(saveLinePlace('owner-a','Uabc','ChIJtest123',async()=>[]))
  assert.equal(requests,0)
  await saveLinePlace('owner-a','Uabc','ChIJtest123',async()=>[{placeId:'ChIJtest123',name:'x',address:'',googleMapsUrl:'https://maps.google.com/',types:[]}])
  assert.equal(requests,1)
})
