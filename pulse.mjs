import {supplement} from './interim.mjs';
import {rotationResult,saleEvidence} from './rotation.mjs';
import {closedMinutes} from './minute-feed.mjs';
import {addFull} from './minute-archive.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {digest} from './flows.mjs';
import {codes,slots,makeDay,pulseResult,pulseScenario,frame} from './pulse-core.mjs';
import {history,dailyQuotes,pool,live,checkParents} from './pulse-feed.mjs';
const src=p=>readFile(new URL('./'+p,import.meta.url),'utf8');
const seed=JSON.parse(await src('pulse-seed.json'));
const last=b=>b.days.at(-1).date;
const positive=n=>Number.isFinite(n)&&n>0;
export function validatePulse(b,nav){
 assert.deepEqual(b.codes,codes);
 assert.deepEqual(nav.codes,codes);
 const dates=nav.rows.map(r=>r[0]).filter(d=>d>='2026-10-15');
 assert(b.days.length>=48&&b.days.length<=dates.length);
 for(const [i,d] of b.days.entries()){
  assert(d.date===dates[i]&&d.status==='closed'&&d.asOf==='15:00');
  assert(d.close.length===25&&d.close.every(positive));
  assert([...d.misses,...d.warnings].every(c=>codes.includes(c)));
  const zeros=new Set();
  for(const x of d.recovered){
   assert(codes.includes(x.code)&&slots.includes(x.time)&&x.qty===0&&x.amount===0&&x.price===null);
   assert(!zeros.has(x.code+x.time));zeros.add(x.code+x.time);
  }
  for(const events of [d.events,d.calibrated]){
   const ids=new Set();
   for(const x of events){
   assert(codes.includes(x.code)&&slots.includes(x.from)&&slots.includes(x.time)&&x.time>=x.from);
   assert(!ids.has(x.code+x.time));ids.add(x.code+x.time);
   assert(positive(x.cost)&&positive(x.qty)&&x.peak>3&&Number.isInteger(x.bars)&&x.bars>0);
   if(events===d.calibrated){
    assert(positive(x.altQty)&&x.altQty>=x.qty&&positive(x.signalCost)&&positive(x.signalQty));
    if(d.date<='2026-12-21')assert(positive(x.fitCost)&&positive(x.fitQty)&&x.outside>=0&&x.outside<x.fitCost);
    else assert(x.fitCost==null&&x.fitQty==null&&x.outside==null);
   }
   }
  }
 }
 assert.deepEqual(b.days.slice(0,48),seed.days);
 assert.deepEqual(b.dividends,nav.dividends.filter(([d])=>d>=dates[0]&&d<=last(b)));
 return b;
}
export async function extendPulse(b,nav,feed={history,dailyQuotes}){
 const dates=nav.rows.map(r=>r[0]).filter(d=>d>last(b));
 if(!dates.length)return b;
 // Full day recomputation, never increment an archived position from a live response.
 const n=dates.length+3;
 const bars=await pool(c=>feed.history(c,Math.min(5000,48*n)));
 const daily=await pool(c=>feed.dailyQuotes(c,Math.max(10,n)));
 const parents=await checkParents(bars,dates,'15:00',feed.history);
 const next=structuredClone(b);
 for(const d of dates){
  try{next.days.push(makeDay(d,bars,'15:00',daily,parents))}
  catch(err){console.warn('ETF pulse day held for review',err.message);break}
 }
 next.dividends=nav.dividends.filter(([d])=>d>=seed.days[0].date&&d<=last(next));
 return validatePulse(next,nav);
}
async function previous(prior,site,nav){
 if(!prior?.pulseHash)return validatePulse(seed,nav);
 assert(/^[a-f0-9]{64}$/.test(prior.pulseHash));
 // The new seed contains the identical legacy events plus a separately
 // calibrated series. Replay any later sessions from market data on migration.
 if(!prior.pulseSchema||prior.pulseSchema===2)return validatePulse(seed,nav);
 assert.equal(prior.pulseSchema,3);
 if(prior.pulseThrough===last(seed)&&prior.pulseHash===digest(JSON.stringify(seed)))return validatePulse(seed,nav);
 const res=await fetch(site+'etf/pulse.json?v='+prior.pulseHash,{signal:AbortSignal.timeout(18000)});
 assert(res.ok);
 const raw=await res.text();
 assert.equal(digest(raw),prior.pulseHash);
 const b=validatePulse(JSON.parse(raw),nav);
 assert.equal(last(b),prior.pulseThrough);
 return b;
}
export async function addPulse(profit,prior,site,current){
 const nav=JSON.parse(profit.raw);
 const full=await addFull(nav,prior,site,current);
 const ledger=JSON.parse(full.raw);
 const seedSales=JSON.parse(await src('sell-seed.json'));
 // Recover derived pressure when the live fallback published only the old format.
 const missing=ledger.days.filter(d=>!seedSales[d.date]&&!d.pressure&&d.events.length).slice(-5);
 if(missing.length){
  try{
   const checked=await closedMinutes(missing.map(d=>d.date));
   checked.forEach((d,i)=>{
    assert.deepEqual(missing[i].events,d.events);
    missing[i].pressure=d.pressure;
   });
  }catch{console.warn('Reduction evidence incomplete, hold unverified sessions.')}
 }
 ledger.salesByDay=saleEvidence(ledger,profit.flows,seedSales);
 supplement(ledger,seedSales);
 full.raw=JSON.stringify(ledger);
 current.oneHash=digest(full.raw);
 const old=await previous(prior,site,nav);
 let archive=old,latest=null;
 try{archive=await extendPulse(old,nav)}catch{console.warn('ETF pulse: no new verified close')}
 // Refresh the parallel valuation series without rewriting any price or trigger.
 const netFit=JSON.parse(await src('pulse-nav-fit.json'));
 assert.equal(Object.keys(netFit.entries).length,203);
 assert(netFit.windows.length===3&&netFit.windows.every(positive));
 const marks=nav.rows.filter(r=>r[0]>=seed.days[0].date&&r[0]<=last(archive));
 const minuteFit=JSON.parse(await src('pulse-minute-fit.json'));
 assert.deepEqual(Object.keys(minuteFit.entries).sort(),Object.keys(netFit.entries).sort());
 for(const field of ['windows','excludingFirst','withoutWaves','withoutFunds']){
  assert(minuteFit[field].length===3&&minuteFit[field].every(positive));
 }
 assert(positive(minuteFit.at1454)&&minuteFit.at1454<=minuteFit.windows[2]);
 assert(positive(minuteFit.withoutProfit)&&minuteFit.withoutChinext.length===2&&minuteFit.withoutChinext.every(positive));
 const marked={...archive,netFit,marks,minuteFit};
 pulseScenario(marked,'minute');
 assert.equal(marks.length,archive.days.length);
 pulseScenario(marked,'nav');
 const raw=JSON.stringify(marked);
 assert(!prior?.pulseThrough||last(archive)>=prior.pulseThrough,'Pulse archive regression');
 current.pulseSchema=3;
 current.pulseHash=digest(raw);
 current.pulseThrough=last(archive);
 const stamp=frame();
 if(stamp.date>last(archive)&&stamp.asOf){
  try{
   const candidate=await live();
   if(candidate?.priorDate===last(archive))latest=candidate;
  }catch{console.warn('ETF pulse: incomplete intraday response')}
 }
 current.pulseEstimate=latest?latest.date+' '+latest.asOf:null;
 const [panel,client]=await Promise.all([src('pulse-panel.html'),src('pulse-client.html')]);
 const [body,draw]=panel.split('<!-- PULSE SCRIPT -->'),[navBar,js]=client.split('<!-- PULSE CLIENT -->');
 const marker='<!-- PULSE VIEW -->',start='const renderFlow=(()=>{',hook='renderAudit(fs);renderFlow();';
 assert(profit.html.includes(marker)&&profit.html.includes(start)&&profit.html.includes(hook)&&js&&draw);
 const inject=[rotationResult.toString(),pulseResult.toString(),pulseScenario.toString(),draw,js.replace('/*CLOSED*/',()=>raw).replace('/*CURRENT*/',()=>JSON.stringify(latest)).replace('/*FULL*/',()=>full.raw).replace('/*FAST*/',()=>full.current)].join('\n');
 const html=profit.html.replace(marker,()=>navBar+body)
  .replace(start,()=>inject+'\n'+start)
  .replace(hook,hook+'renderPulse();');
 return {raw,html,current:JSON.stringify(latest),full};
}
