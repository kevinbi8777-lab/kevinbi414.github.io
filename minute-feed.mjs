import {sellInputs} from './sell-input.mjs';
import {codes} from './pulse-core.mjs';
import {pool,closingSnapshot,dailyQuotes} from './pulse-feed.mjs';
import {fetchMinutes} from './minute-source.mjs';
import {minuteDay} from './minute-signals.mjs';

const pad=n=>String(n).padStart(2,'0');
const ends=Array.from({length:241},(_,i)=>{
 const t=i<=120?570+i:660+i;
 return pad(Math.floor(t/60))+':'+pad(t%60);
});
const validDay=d=>typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&
 Number.isFinite(Date.parse(d+'T00:00Z'))&&new Date(d+'T00:00Z').toISOString().startsWith(d)&&
 ![0,6].includes(new Date(d+'T00:00Z').getUTCDay());
function check(ok,message){if(!ok)throw Error(message)}
export function minuteFrame(ms=Date.now()){
 const shanghai=Number(ms)+8*3600000;
 const date=new Date(shanghai).toISOString().slice(0,10);
 const settled=new Date(shanghai-20000).toISOString();
 const t=settled.slice(11,16);
 const asOf=settled.slice(0,10)!==date||t<'09:31'?null:t<='11:30'?t:t<'13:01'?'11:30':t<'15:00'?t:'15:00';
 return {date,asOf};
}

// Bound the entire fan-out as well as individual network requests. A slow
// quote request must never replace the last complete snapshot with half a day.
async function bounded(job,ms){
 const controller=new AbortController();
 let timer;
 try{
  const limit=new Promise((_,reject)=>{
   timer=setTimeout(()=>{controller.abort();reject(Error('minute feed timeout'))},ms);
  });
  return await Promise.race([job(controller.signal),limit]);
 }finally{
  clearTimeout(timer);
  controller.abort();
 }
}
function load(days,source,signal){
 return pool(c=>{
  signal.throwIfAborted();
  return (source.minutes||fetchMinutes)(c,days,{signal});
 });
}
function quotes(source,signal){
 return pool(c=>{
  signal.throwIfAborted();
  return (source.daily||dailyQuotes)(c,10);
 });
}
function session(rows,date,asOf){
 const stop=ends.indexOf(asOf)+1;
 const tape={};
 check(stop>=2,'bad minute cutoff');
 for(const c of codes){
  const slice=rows[c].filter(([stamp])=>stamp.startsWith(date+' ')&&stamp.slice(11)<=asOf);
  check(slice.length===stop&&slice.every(([stamp],i)=>stamp===date+' '+ends[i]),'incomplete minutes '+c+' '+date);
  tape[c]=slice;
 }
 return tape;
}
function verify(tape,date,daily){
 for(const c of codes){
  const matches=daily[c]?.filter(r=>r[0]===date);
  check(matches?.length===1,'missing daily settlement '+c);
  const [,,price,,,lots]=matches[0];
  const sum=tape[c].reduce((v,r)=>v+r[5],0);
  check(Number(price)>0&&Number(price)===tape[c].at(-1)[4],'different daily close '+c);
  // Tencent day volume is in lots; the minute tape is in ETF shares.
  // Both limits apply. Per-minute lot rounding can move the total by a few lots.
  const volume=Number(lots)*100;
  check(Number.isSafeInteger(volume)&&volume>0&&Number.isSafeInteger(sum)&&sum>0&&
   Math.abs(sum-volume)<=Math.min(1200,volume*.0001),'different daily volume '+c);
 }
}
function result(date,tape,asOf,status,source){
 const withActivity=status!=='closed'&&!source.compute;
 const day=source.compute?source.compute(date,tape,asOf):minuteDay(date,tape,asOf,withActivity);
 check(day.date===date&&day.asOf===asOf&&day.close?.length===codes.length&&
  codes.every((c,i)=>day.close[i]===tape[c].at(-1)[4]),'inconsistent minute marks');
 check(Array.isArray(day.events)&&Array.isArray(day.misses)&&day.misses.length===0&&
  Array.isArray(day.warnings)&&Array.isArray(day.recovered),'incomplete minute result');
 // Missing direction evidence should never interrupt price or buy-only updates.
 let pressure;
 if(!source.compute&&asOf==='15:00'){
  try{pressure=sellInputs(day.events,tape)}catch{console.warn('Minute direction needs review',date)}
 }
 // Never attach the raw tape or the archived source responses.
 return {date,asOf,close:day.close,events:day.events,
  ...(pressure?{pressure}:{}),misses:day.misses,warnings:day.warnings,
  recovered:day.recovered,status,marketChecked:status!=='intraday',...(withActivity?{activity:day.activity}:{})};
}

export async function liveMinute(ms=Date.now(),source={}){
 const {date,asOf}=minuteFrame(ms);
 if(!asOf||!validDay(date))return null;
 return bounded(async signal=>{
  const rows=await load(2,source,signal);
  const latest=codes.map(c=>rows[c].at(-1)?.[0].slice(0,10));
  if(latest.every(d=>validDay(d)&&d===latest[0]&&d<date))return null;
  check(latest.every(d=>d===date),'inconsistent minute session');
  const prior=codes.map(c=>rows[c].findLast(([dt])=>dt.slice(0,10)<date)?.[0]);
  const priorDate=prior[0]?.slice(0,10);
  check(validDay(priorDate)&&prior.every(t=>t===priorDate+' 15:00'),'prior session mismatch');
  const tape=session(rows,date,asOf);
  if(asOf==='15:00'){
   try{
    const snapshot=await (source.snapshot||closingSnapshot)(date);
    verify(tape,date,snapshot);
   }catch{
    signal.throwIfAborted();
    verify(tape,date,await quotes(source,signal));
   }
  }
  signal.throwIfAborted();
  return {...result(date,tape,asOf,asOf==='15:00'?'provisional':'intraday',source),priorDate};
 },source.timeoutMs??38000);
}

// Exactly the requested completed dates, all verified before returning any.
// A gaps-in-history failure must be handled by the caller, never by interpolation.
export async function closedMinutes(dates,source={}){
 check(Array.isArray(dates)&&dates.length<=5,'need at most five session dates');
 if(!dates.length)return [];
 const frame=minuteFrame(source.now??Date.now());
 check(dates.every((d,i)=>validDay(d)&&(!i||dates[i-1]<d)&&
   (d<frame.date||d===frame.date&&frame.asOf==='15:00')),'invalid or unclosed minute date');
 return bounded(async signal=>{
  const [rows,daily]=await Promise.all([load(5,source,signal),quotes(source,signal)]);
  signal.throwIfAborted();
  const complete=dates.map(date=>{
   const tape=session(rows,date,'15:00');
   verify(tape,date,daily);
   return tape;
  });
  return dates.map((date,i)=>result(date,complete[i],'15:00','closed',source));
 },source.timeoutMs??45000);
}
