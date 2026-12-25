import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePair} from './minute-pair.mjs';

// 515330 on Dec 25 had no opening m1 row. The cumulative feed did supply
// 09:30 and the subsequent completed bars. Previous session is a fixture.
function fixture(auction='0930 1.149 0 0.000',date='20261225',prior='20261224'){
 const m1=[
  [prior+'1500','1.149','1.149','1.149','1.149','100.000'],
  [date+'0931','1.147','1.146','1.147','1.146','878.000'],
  [date+'0932','1.146','1.149','1.149','1.146','15.000']
 ];
 const current=[auction,'0931 1.146 878 100677.00','0932 1.149 893 102401.00'];
 const previous=['1459 1.150 12000 1380000.00','1500 1.149 12100 1391490.00'];
 const payload=value=>({code:0,data:{sh515330:value}});
 const frame={date:date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6),asOf:'09:32'};
 const parse=()=>parsePair('515330',frame,payload({m1}),payload({data:[
  {date,data:current},{date:prior,data:previous}
 ]}));
 return {m1,current,previous,parse};
}

test('empty opening auction must be explicitly covered by cumulative turnover',()=>{
 const {parse}=fixture();
 assert.deepEqual(parse().slice(1),[
  ['2026-12-25 09:30',null,null,null,1.149,0,0],
  ['2026-12-25 09:31',1.147,1.147,1.146,1.146,87800,100677],
  ['2026-12-25 09:32',1.146,1.149,1.146,1.149,1500,1724]
 ]);
 const later=fixture('0930 1.149 0.00 0','20261228','20261225');
 assert.equal(later.parse()[1][0],'2026-12-28 09:30');
});

test('do not infer zero when one field, the reference price, or an endpoint is missing',()=>{
 for(const line of ['0930 1.149 1 0','0930 1.149 0 0.01','0930 1.149 1 114.9',
  '0930 1.149 0','0930 1.149 0 -','0930 0 0 0','0930 - 0 0','0929 1.149 0 0']){
  assert.throws(fixture(line).parse);
 }
 for(const mutate of [
  f=>f.current.shift(),
  f=>f.previous.pop(),
  f=>f.m1.shift(),
  f=>f.m1.splice(1,1),
  f=>f.m1.push(['202612250930','1.149']),
  f=>f.m1[1][5]='101',
  f=>f.current.push(f.current[0]),
  f=>{f.current[2]='0932 1.146 878 100677.00';f.m1.pop()}
 ]){
  const input=fixture();
  mutate(input);
  assert.throws(input.parse);
 }
});

test('reported auction OHLC remains subject to the existing reconciliation',()=>{
 const f=fixture('0930 1.149 100 11490.00');
 f.m1.splice(1,0,['202612250930','1.149','1.149','1.149','1.149','100.000']);
 f.current[1]='0931 1.146 978 112167.00';
 f.current[2]='0932 1.149 993 113891.00';
 assert.deepEqual(f.parse()[1],['2026-12-25 09:30',1.149,1.149,1.149,1.149,10000,11490]);
 f.m1[1][5]='150.000';
 assert.throws(f.parse,/volume mismatch/);
});
