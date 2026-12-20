import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

// Derived daily changes only. Each column is an ETF, in integer CNY cents.
// The first row uses the 2026-06-30 settled shares as its baseline. Never turn
// a missing settlement into zero or attach a multi-day change to one date.
const seed=JSON.parse(await readFile(new URL('./etf-july.json',import.meta.url),'utf8'));
const iso=d=>/^\d{4}-\d\d-\d\d$/.test(d)&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
export const digest=s=>createHash('sha256').update(s).digest('hex');
export function validateFlow(book,through){
 const {codes,rows,large}=book;
 assert.deepEqual(codes,seed.codes);
 assert.equal(new Set(codes).size,25);
 assert.equal(rows[0][0],'2026-07-01');
 assert.equal(rows.at(-1)[0],through);
 assert(rows.length>=117&&rows.length<=20000);
 const dates=new Set();
 for(const [i,[day,...values]] of rows.entries()){
  assert(iso(day)&&(!i||day>rows[i-1][0]));
  if(i<seed.rows.length)assert.equal(day,seed.rows[i][0]);
  assert(values.length===25&&values.every(Number.isSafeInteger));
  dates.add(day);
 }
 assert(large.every(([d,c])=>dates.has(d)&&codes.includes(c)));
 assert.equal(new Set(large.map(([d,c])=>d+c)).size,large.length);
}
validateFlow(seed,'2026-12-18');
function scale(x,n){
 const v=x*n;
 assert(x>0&&Number.isSafeInteger(Math.round(v))&&Math.abs(Math.round(v)-v)<0.0001);
 return Math.round(v);
}
export function extendFlow(e,r,old=seed){
 const {codes}=seed;
 const past=old.rows.at(-1)[0];
 validateFlow(old,past);
 assert(e.latest>=past);
 const map=new Map(old.rows.map(row=>[row[0],row]));
 const flags=new Map(old.large.map(([d,c])=>[d+c,[d,c]]));
 const observations=new Map();
 for(const [d,c,s,,n] of e.rows){
  if(!observations.has(d))observations.set(d,new Map());
  const day=observations.get(d);
  assert(!day.has(c)&&codes.includes(c));
  day.set(c,[scale(s,100),scale(n,10000)]);
 }
 // Require consecutive exchange sessions even across public holidays.
 // The A-share index calendar is independent of the ETF feed.
 const sessions=r.dates.map(d=>d.slice(0,4)+'-'+d.slice(4,6)+'-'+d.slice(6));
 const anchor=sessions.indexOf(past);
 const timeline=[...map.keys(),...(anchor<0?[]:sessions.slice(anchor+1).filter(d=>d<=e.latest))];
 for(let i=1;i<timeline.length;i++){
  const d=timeline[i],y=timeline[i-1],a=observations.get(y),b=observations.get(d);
  if(a?.size!==codes.length||b?.size!==codes.length){
   if(d>past)break;
   continue;
  }
  const row=[d],marked=[];
  let review=false;
  for(const c of codes){
   const [s,n]=b.get(c),[prev,pn]=a.get(c);
   // 0.01 万份 x 0.0001 元/份 = 0.01 元.
   const v=(s-prev)*n;
   assert(Number.isSafeInteger(v));
   row.push(v);
   if(Math.abs(s-prev)*100>prev*35){
    if(Math.abs(n-pn)*100>pn*25)review=true;
    marked.push([d,c]);
   }
  }
  // A large simultaneous NAV move could be a split. Hold the last
  // complete series for review instead of fabricating a cash flow.
  if(review)break;
  map.set(d,row);
  for(const c of codes)flags.delete(d+c);
  for(const x of marked)flags.set(x.join(''),x);
 }
 const book={codes,rows:[...map.values()],large:[...flags.values()].sort()};
 validateFlow(book,book.rows.at(-1)[0]);
 return book;
}
export async function withFlow(html,e,r,prior,site,current){
 let archive=seed;
 if(prior?.flowHash&&prior.flowHash!==digest(JSON.stringify(seed))){
  assert(/^[a-f0-9]{64}$/.test(prior.flowHash));
  const res=await fetch(site+'etf/flows.json?v='+prior.flowHash,{signal:AbortSignal.timeout(25000)});
  assert(res.ok,'Prior ETF ledger not available');
  const body=await res.text();
  assert.equal(digest(body),prior.flowHash,'Previous release and ledger must agree');
  archive=JSON.parse(body);
  validateFlow(archive,prior.flowThrough);
 }
 const book=extendFlow(e,r,archive);
 if(prior?.flowThrough)assert(book.rows.at(-1)[0]>=prior.flowThrough,'Cumulative ETF history regressed');
 const raw=JSON.stringify(book);
 current.flowHash=digest(raw);
 current.flowThrough=book.rows.at(-1)[0];
 current.flowDays=book.rows.length;
 const panel=await readFile(new URL('./etf-panel.html',import.meta.url),'utf8');
 const [markup,script]=panel.split('<!-- FLOW SCRIPT -->');
 const stats='<div id="stats" class="stats"></div>',start='function render(){',end='renderDetail();renderAudit(fs);';
 const download='<button id="download">导出明细 CSV</button>';
 for(const key of [stats,start,end,download])assert(html.includes(key));
 return {
  raw,
  html:html.replace(stats,()=>stats+'\n'+markup)
    .replace(download,download+'<a href="#july" id="flowLink">7 月以来累计 ↓</a>')
    .replace(start,()=>script.replace('/*FLOW_BOOK*/',()=>raw)+'\n'+start)
    .replace(end,end+'renderFlow();')
    .replaceAll('https://www.sse.com.cn/assortment/fund/etf/list/scale/','https://www.sse.com.cn/market/funddata/volumn/etfvolumn/')
 };
}
