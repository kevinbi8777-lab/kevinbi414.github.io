// The extra quarter-hour slots only query ETF settlement. The normal Pages
// builder still owns all validation, publication and last-good-data checks.
import assert from 'node:assert/strict';
import {appendFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const releaseURL='https://kevinbi8777-lab.github.io/kevinbi414.github.io/release.json';
const refreshURL='https://kevin-market-radar.vercel.app/etf/refresh';
const books=['flowThrough','navThrough','oneThrough','pulseThrough'];
const day=s=>typeof s==='string'&&/^20\d\d-\d\d-\d\d$/.test(s)&&
 Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;

// Only a scheduling upper bound. Holidays and actual trading days come
// from the dated upstream reports, never from this wall clock.
function sessionLimit(now){
 const t=new Date(now+8*3600000-(15*60+13)*60000);
 while([0,6].includes(t.getUTCDay()))t.setUTCDate(t.getUTCDate()-1);
 return t.toISOString().slice(0,10);
}

async function json(url,timeout){
 const r=await fetch(url,{signal:AbortSignal.timeout(timeout),cache:'no-store',redirect:'error'});
 assert(r.ok,'ETF check failed with HTTP '+r.status);
 return r.json();
}

export async function checkSettlement(now=Date.now(),read=json){
 const published=await read(releaseURL+'?v='+now,18000);
 const today=new Date(now+8*3600000).toISOString().slice(0,10);
 const target=sessionLimit(now);
 const {etf,etfChecked,onePending}=published;
 assert(day(etf)&&etf<=today&&Number.isSafeInteger(etfChecked),'Invalid published ETF snapshot');
 assert(!onePending||day(onePending)&&onePending<=today,'Invalid pending close');
 const lag=books.filter(k=>!day(published[k])||published[k]<etf);
 if(etf>=target&&!lag.length)return {publish:false,etf,reason:'all ledgers settled'};

 // Start, then finish each stage under the backend's existing lock. A busy
 // writer or an unfinished round can be retried safely on the next tick.
 const deadline=Date.now()+185000;
 let report;
 for(let stage=0;stage<4;stage++){
  const ms=Math.min(118000,deadline-Date.now());
  if(ms<=0)throw Error('ETF check exceeded its time budget');
  report=await read(refreshURL,ms);
  if(report.busy||!report.more)break;
 }
 if(report.busy||report.more)return {publish:false,etf,reason:'another check in progress'};
 const {latest,coverage,checked,details}=report;
 assert(day(latest)&&latest<=today&&coverage===25&&Number.isSafeInteger(checked),'Invalid ETF report');
 assert(latest>=etf&&checked>=etfChecked,'ETF report fell behind the public release');
 if(latest>etf)return {publish:true,etf,latest,reason:'new complete settlement'};
 if(lag.length)return {publish:true,etf,reason:'retry incomplete '+lag.join(', ')};
 // Capture a verified 15:00 frame while we can still request today's
 // minutes. No NAV/share data is inferred from a provisional quote.
 if(today===target&&details?.target===today&&details.prices>0&&today>(onePending||etf)){
  return {publish:true,etf,reason:'collect missing provisional close'};
 }
 return {publish:false,etf,reason:'awaiting exchange shares or NAV'};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 assert(process.env.GITHUB_ACTIONS==='true'&&process.env.GITHUB_EVENT_NAME==='schedule'&&
  process.env.GITHUB_REPOSITORY?.toLowerCase()==='kevinbi8777-lab/kevinbi414.github.io'&&
  process.env.GITHUB_OUTPUT,'Expected the scheduled Pages workflow');
 const decision=await checkSettlement();
 console.log('ETF settlement:',decision);
 await appendFile(process.env.GITHUB_OUTPUT,'publish='+decision.publish+'\n');
}
