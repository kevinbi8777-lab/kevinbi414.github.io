import {minuteFrame,liveMinute} from './minute-feed.mjs';
import {pair} from './minute-pair.mjs';
import {codes} from './pulse-core.mjs';
let memo;
// Keep the minute feed independent of the settlement archive. A cached close
// may only fill the exact same session, never the next trading day's opening.
async function published(frame){
 const r=await fetch('https://kevinbi8777-lab.github.io/kevinbi414.github.io/etf/minute-live.json',{
  redirect:'error',cache:'no-store',signal:AbortSignal.timeout(3500)
 });
 if(!r.ok)throw Error('snapshot unavailable');
 const body=await r.text();
 if(body.length>300000||body.includes('<'))throw Error('invalid snapshot');
 return JSON.parse(body);
}
function checkedClose(d,frame){
 const pos=x=>Number.isFinite(x)&&x>0;
 return d?.date===frame.date && d.asOf==='15:00' && d.status==='provisional' && d.marketChecked===true &&
  !d.byNav && /^20\d\d-\d\d-\d\d$/.test(d.priorDate)&&d.priorDate<frame.date &&
  Array.isArray(d.close)&&d.close.length===codes.length&&d.close.every(pos) &&
  [d.misses,d.warnings,d.recovered].every(a=>Array.isArray(a)&&!a.length) &&
  Array.isArray(d.events)&&d.events.every(e=>codes.includes(e.code)&&pos(e.cost)&&pos(e.qty)&&pos(e.peak)&&
    Number.isInteger(e.bars)&&e.bars>0&&!e.retrospective&&e.from<=e.time&&e.time<='15:00');
}
export async function resilientMinute(now,{primary=liveMinute,paired=pair,snapshot=published,reconcile={}}={}){
 const frame=minuteFrame(now);
 try{
  const day=await primary(now,{timeoutMs:14500});
  return {day,source:'eastmoney'};
 }catch(e){
  console.warn('ETF primary unavailable',frame.date,frame.asOf,String(e.message).slice(0,85));
 }
 if(frame.asOf==='15:00'){
  const d=await snapshot(frame).catch(()=>null);
  if(checkedClose(d,frame))return {day:d,source:'published-close'};
 }
 // One complete provider per frame. Apply the same 25-symbol continuity,
 // close price and daily volume checks as the primary, including at 15:00.
 const day=await liveMinute(now,{...reconcile,timeoutMs:17000,minutes:async(code,n,{signal})=>{
  try{return await paired(code,frame,signal)}
  catch(e){
   signal.throwIfAborted();
   if(/status (403|429)/.test(e.message))throw e;
   await new Promise(resolve=>setTimeout(resolve,320));
   signal.throwIfAborted();
   return paired(code,frame,signal);
  }
 }});
 return {day,source:'tencent-paired-minute'};
}
export default async function minute(req,res){
 res.setHeader('Access-Control-Allow-Origin','https://kevinbi8777-lab.github.io');
 res.setHeader('Content-Type','application/json; charset=utf-8');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='GET'||req.url.includes('?')){
  res.statusCode=400;
  return res.end('{}');
 }
 const now=Date.now();
 const id=JSON.stringify(minuteFrame(now));
 // Coalesce concurrent requests. Do not reuse responses past a minute change.
 if(!memo||memo.id!==id||now>=memo.until){
  memo={id,until:now+40000,task:resilientMinute(now)};
 }
 const entry=memo;
 try{
  const {day,source}=await entry.task;
  const done=Date.now();
  const ttl=day?.marketChecked?60:day?15:4;
  entry.until=Math.min(entry.until,done+1000*ttl);
  const toNext=Math.floor((60000-(done+40000)%60000)/1000);
  const age=Math.min(ttl,toNext);
  if(day&&age>0&&JSON.stringify(minuteFrame(done))===id){
   res.setHeader('Vercel-CDN-Cache-Control','public, s-maxage='+age);
  }
  return res.end(JSON.stringify({v:2,day,source}));
 }catch(e){
  console.warn('ETF minute verification failed',id,String(e.message).slice(0,85));
  if(memo===entry)memo=null;
  res.statusCode=503;
  return res.end(JSON.stringify({v:2,day:null,error:'分钟行情暂不可用或收盘复核未通过'}));
 }
}
