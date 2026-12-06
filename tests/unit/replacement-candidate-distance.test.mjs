import test from 'node:test'
import assert from 'node:assert/strict'
import { selectReplacementCandidates } from '../../src/services/ai/replacementCandidates.ts'

const stops = [
  { id:'a', placeId:'old-a', type:'main_activity', lat:22.670, lng:120.300 },
  { id:'b', placeId:'old-b', type:'food', lat:22.671, lng:120.301 },
  { id:'c', placeId:'old-c', type:'main_activity', lat:22.672, lng:120.302 },
]
const candidate = (id, lat, lng, options = {}) => ({ placeId:id, name:id, address:'高雄市左營區', googleMapsUrl:'https://example.com', lat, lng, types:['restaurant'], distanceKm:1, ...options })
const used = new Set(stops.map(stop => stop.placeId))

test('nearby general and same-district saved places are offered while distant, unknown and already used are excluded', () => {
  const list = [candidate('general',22.672,120.301), candidate('saved',22.672,120.302,{isPersonalPlace:true,isSameDistrictPersonalPlace:true}),
    candidate('far',25.017,121.214), candidate('unknown',undefined,undefined), candidate('other-district',22.672,120.302,{isPersonalPlace:true}),
    candidate('old-a',22.672,120.302)]
  assert.deepEqual(selectReplacementCandidates(list,stops,1,used,false).map(x=>x.placeId),['general','saved'])
})
test('candidate near the replaced stop but too far from an adjacent stop is excluded', () => {
  const distantNeighbor = [stops[0], stops[1], {...stops[2], lat:23.1}]
  assert.deepEqual(selectReplacementCandidates([candidate('near',22.672,120.302)],distantNeighbor,1,used,false),[])
})
test('first stop retains the two-kilometre origin restriction and unknown neighbor cannot be guessed', () => {
  assert.equal(selectReplacementCandidates([candidate('x',22.670,120.300,{distanceKm:2.1})],stops,0,used,true).length,0)
  assert.equal(selectReplacementCandidates([candidate('x',22.670,120.300)], [stops[0],{...stops[1],lat:undefined}],0,used,true).length,0)
})
