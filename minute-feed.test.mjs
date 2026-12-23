import test from 'node:test';
import assert from 'node:assert/strict';
import {codes} from './pulse-core.mjs';
import {parseMinutes,fetchMinutes} from './minute-source.mjs';
import {minuteFrame,liveMinute,closedMinutes} from './minute-feed.mjs';
import minute,{resilientMinute} from './minute-api.mjs';

const latest='2026-12-22',previous='2026-12-21',prior='2026-12-18';
const when=(t,date=latest)=>Date.parse(date+'T'+t+'+08:00');
const times=Array.from({length:241},(_,i)=>{
 const v=i>120?660+i:570+i;
 return String(Math.floor(v/60)).padStart(2,'0')+':'+String(v%60).padStart(2,'0');
});
function fixture(code,days=[previous,latest]){
 const trends=days.flatMap(date=>times.map(t=>{
  const volume=t==='14:59'?0:1000;
  return [date+' '+t,date===latest?2:0,2,2,2,volume,volume*200,2].join(',');
 }));
 return {rc:0,data:{code,market:+code.startsWith('5'),trends}};
}
const rows=(code,days)=>parseMinutes(fixture(code,days),code,days.length);
const bar=(d,price=2,lots=240000)=>[d,2,price,2,2,lots];
const snap=async d=>Object.fromEntries(codes.map(c=>[c,[bar(d)]]));
test('a failed primary can switch to a complete paired frame without inventing bars or settlement',async()=>{
 const primary=async()=>{throw Error('provider down')};
 const paired=async c=>rows(c,[previous,latest]);
 const snapshot=async()=>null;
 const options={primary,paired,snapshot,reconcile:{snapshot:snap,daily:async()=>[bar(latest)]}};
 const live=await resilientMinute(when('10:32:20'),options);
 assert.equal(live.source,'tencent-paired-minute');
 assert.equal(live.day.asOf,'10:32');
 assert.equal(live.day.marketChecked,false);
 const close=await resilientMinute(when('15:02:00'),options);
 assert.equal(close.day.status,'provisional');
 assert.equal(close.day.marketChecked,true);
 assert.equal(close.day.close.length,25);
 const cached=await resilientMinute(when('15:05:00'),{...options,snapshot:async()=>close.day});
 assert.equal(cached.source,'published-close');
 const broken={...options,paired:async c=>(await paired(c)).slice(0,-1)};
 for(const change of [{date:previous},{marketChecked:false},{close:[2]},{misses:['x']}]){
  await assert.rejects(resilientMinute(when('15:02:00'),{...broken,snapshot:async()=>({...close.day,...change})}),/incomplete minutes/);
 }
 await assert.rejects(resilientMinute(when('15:02:00'),{...options,reconcile:{
  snapshot:async()=>({}),daily:async()=>[bar(latest,1)]}}),/different daily close/);
 assert.equal((await resilientMinute(when('15:02:00'),{primary:async()=>null})).day,null);
});
function provider(overrides={}){
 return {
  minutes:async(c,n)=>rows(c,n===2?[previous,latest]:[prior,previous,latest]),
  snapshot:snap,daily:async()=>[bar(prior),bar(previous),bar(latest)],
  now:when('15:02:00'),...overrides
 };
}
test('minute cutoff includes the 20-second grace period, lunch and midnight',()=>{
 for(const [t,want] of [['00:00:01',null],['09:31:19',null],['09:31:20','09:31'],
   ['11:30:19','11:29'],['11:30:20','11:30'],['12:59:59','11:30'],['13:01:19','11:30'],
   ['13:01:20','13:01'],['15:00:19','14:59'],['15:00:20','15:00'],['23:59:59','15:00']]){
  assert.deepEqual(minuteFrame(when(t)),{date:latest,asOf:want});
 }
});
test('no requests before opening, at weekends or for empty archives',async()=>{
 const source={minutes:async()=>assert.fail('unexpected request')};
 assert.equal(await liveMinute(when('09:31:19'),source),null);
 assert.equal(await liveMinute(when('10:00:20','2026-12-20'),source),null);
 assert.deepEqual(await closedMinutes([],source),[]);
});
test('minute source checks units, zeros, bad codes, gaps and duplicates',async()=>{
 const c=codes[0];
 const fixtureRows=rows(c,[previous,latest]);
 assert.deepEqual(fixtureRows[0],[previous+' 09:30',null,2,2,2,100000,200000]);
 assert.deepEqual(fixtureRows.at(-2).slice(5),[0,0]);
 for(const mutate of [
  x=>x.trends.splice(33,1),x=>x.trends[2]=x.trends[1],x=>x.trends[3]=x.trends[3].replace(',200000,',',1,'),
  x=>x.code='000000',x=>x.trends[60]=x.trends[60].replace(',1000,',',-1000,')
 ]){
  const f=fixture(c);mutate(f.data);assert.throws(()=>parseMinutes(f,c,2));
 }
 await assert.rejects(fetchMinutes(c+'?test',1));
 await assert.rejects(fetchMinutes(c,6));
});
test('only the current completed prefix is passed to the signal calculator',async()=>{
 let calls=0;
 const source=provider({compute(date,tape,asOf){
  calls++;
  assert.equal(date,latest);assert.equal(asOf,'13:01');
  assert.equal(Object.keys(tape).length,25);
  for(const c of codes){
   assert.equal(tape[c].length,122);
   assert.equal(tape[c][0][0],date+' 09:30');
   assert.equal(tape[c].at(-1)[0],date+' 13:01');
  }
  return {date,asOf,close:codes.map(()=>2),events:[],misses:[],warnings:[],recovered:[],tape};
 }});
 const day=await liveMinute(when('13:01:21'),source);
 assert.equal(day.priorDate,previous);assert.equal(day.status,'intraday');assert.equal(day.marketChecked,false);
 assert(!('tape' in day));assert.equal(calls,1);
});
test('stale, mixed or incomplete minute feeds never produce a new estimate',async()=>{
 const ms=when('14:00:20');
 const old=c=>rows(c,[prior,previous]);
 assert.equal(await liveMinute(ms,provider({minutes:old})),null);
 for(const list of [old,c=>rows(c,[prior,latest]),c=>rows(c,[previous,latest]).slice(0,-80)]){
  const source=provider({minutes:c=>c===codes[0]?list(c):rows(c,[previous,latest])});
  await assert.rejects(liveMinute(ms,source));
 }
});
test('post-close validates daily price and rounded lots, checks fallback, rejects wrong units',async()=>{
 const ms=when('15:05:00');
 const snapshot=async()=>{throw Error('unavailable')};
 const fallback=provider({snapshot,daily:async()=>[bar(latest,2,240001)]});
 const day=await liveMinute(ms,fallback);
 assert.equal(day.marketChecked,true);assert.equal(day.status,'provisional');
 assert.equal(day.asOf,'15:00');assert.equal(day.priorDate,previous);
 for(const bad of [[],[bar(latest),bar(latest)],[bar(latest,1.999)],[bar(latest,2,24000000)],[bar(latest,2,240013)]]){
  await assert.rejects(liveMinute(ms,provider({snapshot,daily:async()=>bad})));
 }
});
test('archive verifies every requested date and rejects incomplete sessions before returning',async()=>{
 const closed=await closedMinutes([prior,previous,latest],provider());
 assert.deepEqual(closed.map(x=>x.date),[prior,previous,latest]);
 assert(closed.every(x=>x.status==='closed'&&x.marketChecked&&x.close.length===25));
 for(const dates of [[previous,previous],[latest,previous],['2026-12-20'],['2026-12-23'],['2026-12-17']]){
  await assert.rejects(closedMinutes(dates,provider()));
 }
 await assert.rejects(closedMinutes([latest],provider({now:when('15:00:19')})));
 await assert.rejects(closedMinutes([previous,latest],provider({daily:async()=>[bar(previous),bar(latest,1.8)]})));
});
test('overall feed timeout also stops an unresponsive provider',async()=>{
 await assert.rejects(liveMinute(when('10:31:20'),provider({timeoutMs:20,minutes:()=>new Promise(()=>{})})),/timeout/);
});
test('public minute API coalesces simultaneous requests, refreshes on frame changes and excludes raw bars',async()=>{
 const savedNow=Date.now, savedFetch=globalThis.fetch;
 let stamp=when('10:31:59'),count=0,reject=false;
 Date.now=()=>stamp;
 globalThis.fetch=async url=>{
  count++;
  if(reject)return new Response('',{status:429});
  const code=new URL(url).searchParams.get('secid').slice(2);
  return Response.json(fixture(code));
 };
 async function run(url='/api/minute'){
  const headers={};
  const res={statusCode:200,setHeader:(k,v)=>headers[k]=v,end:body=>({status:res.statusCode,headers,body:JSON.parse(body)})};
  return minute({method:'GET',url},res);
 }
 try{
  assert.equal((await run('/api/minute?source=x')).status,400);
  const [a,b]=await Promise.all([run(),run()]);
  assert.equal(count,25);assert.equal(a.status,200);assert.equal(a.body.v,2);
  assert.equal(a.body.day.asOf,'10:31');assert.deepEqual(a.body,b.body);
  assert(!('tape' in a.body.day)&&!('trends' in a.body.day));
  assert.equal(a.headers['Cache-Control'],'no-store');
  stamp=when('10:32:20');
  assert.equal((await run()).body.day.asOf,'10:32');
  assert.equal(count,50);
  stamp=when('10:33:20');reject=true;
  const failed=await run();
  assert.equal(failed.status,503);assert.equal(failed.body.day,null);
  assert(!('Vercel-CDN-Cache-Control' in failed.headers));
  reject=false;
  assert.equal((await run()).body.day.asOf,'10:33');
 }finally{Date.now=savedNow;globalThis.fetch=savedFetch}
});
