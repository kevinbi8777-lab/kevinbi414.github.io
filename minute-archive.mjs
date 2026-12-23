import {checkActivity} from './market-metrics.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {digest} from './flows.mjs';
import {codes,pulseResult} from './pulse-core.mjs';
import {liveMinute,closedMinutes,minuteFrame} from './minute-feed.mjs';
const seed=JSON.parse(await readFile(new URL('./minute-seed.json',import.meta.url),'utf8'));
const end=book=>book.days.at(-1).date;
const cutoff='2026-12-21';
const afterStart=d=>d>='2026-10-15';
const settled=(day,row)=>{
 assert.equal(row?.[0],day.date);
 assert(row.length===26&&row.slice(1).every(v=>Number.isSafeInteger(v)&&v>0));
 return {...day,status:'closed',asOf:'15:00',close:row.slice(1).map(v=>v/10000),
  byNav:true,marketChecked:false,warnings:[],misses:[],recovered:[]};
};
// Checked closes are carried across midnight even when NAV publication lags.
// Never treat a partial intraday estimate as an archived close.
export function carry(book,d){
 const pending=book.pending||[];
 const prior=pending.at(-1)?.date||end(book);
 assert(d.status==='provisional'&&d.marketChecked===true&&d.asOf==='15:00');
 assert(d.priorDate===prior&&/^20\d\d-\d\d-\d\d$/.test(d.date)&&d.date>prior);
 assert(d.close.length===25&&d.close.every(x=>Number.isFinite(x)&&x>0)&&!d.byNav);
 assert([d.misses,d.recovered,d.warnings].every(a=>Array.isArray(a)&&!a.length));
 assert(Array.isArray(d.events)&&d.events.every(e=>codes.includes(e.code)&&!e.retrospective&&
  e.from>='09:32'&&e.from<=e.time&&e.time<='15:00'&&Number.isInteger(e.bars)&&e.bars>0&&e.peak>1.75&&
  e.cost>0&&Number.isFinite(e.cost)&&e.qty>0&&Number.isFinite(e.qty)&&e.outside===undefined));
 assert.equal(new Set(d.events.map(e=>e.code+e.time)).size,d.events.length);
 return {...book,pending:pending.concat(d)};
}
export function validateFull(b,nav){
 assert.deepEqual(b.codes,codes);
 const dates=nav.rows.filter(r=>afterStart(r[0]));
 assert.deepEqual(b.stats,seed.stats);
 let checked={...b,pending:[]};
 for(const d of b.pending||[])checked=carry(checked,d);
 assert(b.days.length>=48&&b.days.length<=dates.length);
 for(const [i,d] of b.days.entries()){
  assert.deepEqual(d,settled(d,dates[i]));
  if(i<48)assert.deepEqual(d.events,seed.days[i].events);
  const seen=new Set();
  for(const e of d.events){
   assert(codes.includes(e.code)&&e.from<=e.time&&e.time<='15:00'&&e.from>='09:32');
   assert(e.cost>0&&Number.isFinite(e.cost)&&e.qty>0&&Number.isFinite(e.qty)&&e.peak>1.75&&Number.isInteger(e.bars)&&e.bars>0);
   assert(!seen.has(e.code+e.time));seen.add(e.code+e.time);
   if(i<48)assert(e.retrospective&&e.outside>=0&&e.outside<e.cost);
   else assert(!e.retrospective&&e.outside===undefined);
  }
 }
 assert.deepEqual(b.dividends,nav.dividends.filter(([d])=>afterStart(d)&&d<=end(b)));
 const r=pulseResult(b,codes.map(c=>[c]),cutoff);
 assert(r.count===203&&Math.abs(r.cost/1e8-6208.6)<1e-6);
 return b;
}
export function initialFull(nav){
 assert.deepEqual(nav.codes,codes);
 const dates=nav.rows.filter(r=>afterStart(r[0]));
 return validateFull({codes,stats:seed.stats,days:seed.days.map((d,i)=>settled(d,dates[i])),
  dividends:nav.dividends.filter(([d])=>afterStart(d)&&d<=cutoff)},nav);
}
export async function extendFull(book,nav,read=closedMinutes){
 const next=nav.rows.filter(r=>r[0]>end(book));
 if(!next.length)return book;
 const pending=book.pending||[];
 const k=Math.min(next.length,pending.length);
 assert.deepEqual(pending.slice(0,k).map(d=>d.date),next.slice(0,k).map(r=>r[0]));
 const rows=pending.slice(0,k).map(d=>({...d,status:'closed'}));
 if(next.length>k)rows.push(...await read(next.slice(k).map(r=>r[0])));
 assert.equal(rows.length,next.length);
 const days=rows.map((d,i)=>{
  assert(d.marketChecked&&d.status==='closed'&&d.asOf==='15:00');
  return settled({date:d.date,events:d.events,...(d.pressure?{pressure:d.pressure}:{})},next[i]);
 });
 // Store only the last settled signal panel. Never change a daily NAV mark.
 const settledSignal=pending[k-1];
 if(settledSignal?.activity&&checkActivity(settledSignal,codes)){
  book={...book,lastSignal:{date:settledSignal.date,asOf:settledSignal.asOf,activity:settledSignal.activity}};
 }
 const until=days.at(-1).date;
 return validateFull({...book,pending:pending.slice(k),days:book.days.concat(days),dividends:nav.dividends.filter(([d])=>afterStart(d)&&d<=until)},nav);
}
// A Pages runner can miss a fund while our API has a complete snapshot.
// Only accept an aligned, checked close for the expected fund universe.
async function serviceClose(){
 const res=await fetch('https://kevin-etf-pulse.vercel.app/api/minute',
  {redirect:'error',signal:AbortSignal.timeout(42000)});
 assert(res.ok);
 const r=await res.json();
 // Never promote an alternate feed's estimates to the permanent ledger.
 assert(r.v===2&&!r.error&&(!r.source||r.source==='eastmoney')&&!JSON.stringify(r.day).includes('<'));
 return r.day;
}
export async function updateFull(book,frame,primary=liveMinute,secondary=serviceClose){
 const saved=book.pending?.at(-1)||null;
 const last=saved?.date||end(book);
 if(frame.date<=last||!frame.asOf)return {archive:book,latest:saved};
 const readers=frame.asOf==='15:00'?[primary,secondary]:[primary];
 for(const read of readers){
  try{
   const candidate=await read();
   if(!candidate)continue;
   assert(candidate.date===frame.date&&candidate.priorDate===last);
   if(frame.asOf==='15:00'||candidate.marketChecked){
    return {archive:carry(book,candidate),latest:candidate};
   }
   assert(candidate.status==='intraday');
   return {archive:book,latest:candidate};
  }catch{console.warn('Minute snapshot missing or incomplete',read===primary?'primary':'secondary')}
 }
 return {archive:book,latest:saved};
}
export async function addFull(nav,prior,site,current){
 let archive=initialFull(nav);
 if(prior?.oneHash&&(prior.oneThrough>cutoff||prior.onePending)){
  assert(/^[a-f0-9]{64}$/.test(prior.oneHash));
  const res=await fetch(site+'etf/minute.json?v='+prior.oneHash,{signal:AbortSignal.timeout(18000)});
  assert(res.ok);
  const text=await res.text();
  assert.equal(digest(text),prior.oneHash);
  archive=validateFull(JSON.parse(text),nav);
  assert.equal(end(archive),prior.oneThrough);
  assert.equal(archive.pending?.at(-1)?.date||null,prior.onePending||null);
 }
 try{archive=await extendFull(archive,nav)}catch(e){console.warn('One-minute settlement withheld',String(e.message).slice(0,90))}
 assert(!prior?.oneThrough||end(archive)>=prior.oneThrough);
 // Before the first activity-aware build, upgrade only the last checked
 // quote. All prior event records and settled values stay immutable.
 const frame=minuteFrame(),held=archive.pending?.at(-1);
 if(held&&held.date===frame.date&&!held.activity){
  for(const read of [liveMinute,serviceClose]){
   try{
    const d=await read();
    if(!d?.marketChecked||d.date!==held.date||d.priorDate!==held.priorDate||!checkActivity(d,codes))continue;
    assert.deepEqual(d.close,held.close);
    assert.deepEqual(d.events,held.events);
    held.activity=d.activity;
    break;
   }catch{console.warn('Minute activity upgrade not available')}
  }
 }
 const update=await updateFull(archive,frame);
 archive=update.archive;
 let latest=update.latest;
 if(latest?.marketChecked&&nav.rows.at(-1)[0]===latest.date){
  archive=await extendFull(archive,nav);
  latest=null;
 }
 if(archive.lastSignal?.date!==end(archive))delete archive.lastSignal;
 const raw=JSON.stringify(archive);
 current.oneHash=digest(raw);
 current.oneThrough=end(archive);
 current.onePending=archive.pending?.at(-1)?.date||null;
 current.oneEstimate=latest?latest.date+' '+latest.asOf:null;
 return {raw,current:JSON.stringify(latest)};
}
