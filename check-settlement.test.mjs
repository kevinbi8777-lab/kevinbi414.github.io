import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkSettlement} from './check-settlement.mjs';

const day='2026-12-25',prior='2026-12-24';
const time=s=>Date.parse(s+'+08:00');
const release=(d=prior)=>({etf:d,etfChecked:10,onePending:null,
 flowThrough:d,navThrough:d,oneThrough:d,pulseThrough:d});
const old={latest:prior,coverage:25,checked:20,status:'incomplete',more:false,
 details:{target:day,prices:25,sh:0,sz:0,nav:null}};
const complete={...old,latest:day,status:'checked'};

async function run(published,reports=[],stamp=day+'T15:14'){
 let calls=0;
 const result=await checkSettlement(time(stamp),async(url,timeout)=>{
  assert(timeout>0&&timeout<120000);
  if(calls++===0){
   assert.equal(new URL(url).pathname,'/kevinbi414.github.io/release.json');
   return published;
  }
  assert.equal(url,'https://kevin-market-radar.vercel.app/etf/refresh');
  assert(calls<=reports.length+1,'Unexpected additional collection');
  return reports[calls-2];
 });
 assert.equal(calls,reports.length+1);
 return result.publish;
}

test('first available close publishes once before NAV, then waits for complete settlement',async()=>{
 assert.equal(await run(release(),[old]),true);
 const pending={...release(),onePending:day};
 assert.equal(await run(pending,[old]),false);
 assert.equal(await run(pending,[{more:true},{more:true},{more:true},complete]),true);
 assert.equal(await run(release(day)),false);
});
test('after midnight complete the prior trading day, including Saturday and delayed runs',async()=>{
 for(const stamp of ['2026-12-26T00:14','2026-12-26T08:59','2026-12-28T08:59']){
  assert.equal(await run(release(),[old],stamp),false);
  assert.equal(await run(release(),[complete],stamp),true);
  assert.equal(await run(release(day),[],stamp),false);
 }
 assert.equal(await run(release(),[],day+'T15:12'),false);
 assert.equal(await run(release(),[{...old,details:{target:prior,prices:25}}]),false);
});
test('retry delayed ledgers and collect a new close across multiple pending days',async()=>{
 for(const k of ['flowThrough','navThrough','oneThrough','pulseThrough']){
  assert.equal(await run({...release(day),[k]:prior},[complete]),true);
 }
 const before={...release('2026-12-23'),onePending:prior};
 assert.equal(await run(before,[{...old,latest:before.etf}]),true);
 assert.equal(await run({...before,onePending:day},[{...old,latest:before.etf}]),false);
});
test('busy, incomplete and regressing origin responses cannot replace a published close',async()=>{
 assert.equal(await run(release(),[{busy:true,more:true}]),false);
 assert.equal(await run(release(),Array(4).fill({more:true})),false);
 for(const patch of [{coverage:24},{checked:9},{latest:'2026-12-23'},{latest:'2026-12-26'}]){
  await assert.rejects(run(release(),[{...complete,...patch}]));
 }
});

test('UTC schedules cover every Beijing quarter-hour from 15:14 through next 08:59, without overlaps',()=>{
 const yaml=readFileSync(new URL('./.github/workflows/publish.yml',import.meta.url),'utf8');
 const schedules=Array.from(yaml.matchAll(/- cron: '([^']+)'/g),m=>m[1]);
 const expand=s=>s.split(',').flatMap(piece=>{
  const [a,b=a]=piece.split('-').map(Number);
  return Array.from({length:b-a+1},(_,i)=>a+i);
 });
 const slots=new Set();
 for(const entry of schedules){
  const [min,hour,,,day]=entry.split(' ');
  for(const d of expand(day))for(const h of expand(hour))for(const m of expand(min)){
   const offset=((d-1)*24+h+8)*60+m;
   assert(!slots.has(offset));
   slots.add(offset);
  }
 }
 for(let d=0;d<5;d++){
  for(let m=15*60+14;m<33*60;m+=15)assert(slots.has(d*1440+m));
  for(const h of [9,10,11,13,14,15,18,23])assert(slots.has(d*1440+h*60+44));
 }
 assert.equal(slots.size,5*(72+5));
});
