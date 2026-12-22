import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {digest} from './flows.mjs';
const seed=JSON.parse(await readFile(new URL('./etf-nav.json',import.meta.url),'utf8'));
const day=d=>/^\d{4}-\d\d-\d\d$/.test(d)&&new Date(d+'T00:00:00Z').toISOString().startsWith(d);
const last=b=>b.rows.at(-1)[0];
const units=x=>Math.round(Number(x)*10000);
export function checkNav(b,through){
 assert.deepEqual(b.codes,seed.codes);
 assert.equal(b.codes.length,25);
 assert.equal(new Set(b.codes).size,25);
 assert.equal(b.rows[0][0],'2025-12-31');
 assert.equal(last(b),through);
 assert(b.rows.length>=seed.rows.length&&b.rows.length<20000);
 assert.deepEqual(b.splits,[]);
 const days=new Set();
 for(const [i,[d,...nav]] of b.rows.entries()){
  assert(day(d)&&(!i||b.rows[i-1][0]<d));
  assert(nav.length===25&&nav.every(n=>Number.isSafeInteger(n)&&n>0));
  if(i<seed.rows.length)assert.deepEqual(b.rows[i],seed.rows[i]);
  days.add(d);
 }
 const seen=new Set();
 for(const [d,c,n] of b.dividends){
  assert(days.has(d)&&b.codes.includes(c)&&Number.isSafeInteger(n)&&n>0&&!seen.has(d+c));
  seen.add(d+c);
 }
 assert.deepEqual(b.dividends.filter(x=>x[0]<=last(seed)),seed.dividends);
 return b;
}
checkNav(seed,last(seed));
async function getSeries(code,n){
 const url='https://api.fund.eastmoney.com/f10/lsjz?fundCode='+code+'&pageSize='+n+'&pageIndex=1';
 for(let i=0;i<2;i++){
  try{
   const res=await fetch(url,{headers:{Referer:'https://fundf10.eastmoney.com/'},redirect:'error',signal:AbortSignal.timeout(7500)});
   assert(res.ok);
   const j=await res.json();
   assert(j.ErrCode===0&&j.Data.LSJZList?.length);
   return j.Data.LSJZList;
  }catch{if(i)throw Error('NAV unavailable: '+code)}
 }
}
export function cash(row){
 if(![row.FHFCZ,row.FHFCZ10,row.FHFCBZ,row.FHSP].some(Boolean))return 0;
 assert(row.FHFCBZ==='0'&&row.FHSP?.includes('派现金')&&Number(row.FHFCZ)>0&&
  Math.abs(Number(row.FHFCZ10)/10-Number(row.FHFCZ))<1e-8&&Math.abs(units(row.FHFCZ)-Number(row.FHFCZ)*10000)<1e-7,'Corporate action requires review');
 return units(row.FHFCZ);
}
// Append one complete trading day at a time. Validate the vendor's dividend metadata,
// total daily return and the already checked settlement NAV before accepting an update.
export async function extendNav(old,flow,e,load=getSeries){
 const through=last(old);
 const next=flow.rows.map(r=>r[0]).filter(d=>d>through&&d<=e.latest);
 if(!next.length)return old;
 assert.deepEqual(flow.codes,old.codes);
 assert(flow.rows.findIndex(r=>r[0]===through)>=0);
 const prices=new Map(e.rows.map(([d,c,,,n])=>[d+c,units(n)]));
 const series=new Map(),queue=old.codes.slice();
 async function worker(){
  while(queue.length){
   const c=queue.shift();
   const rows=await load(c,Math.max(10,next.length+3));
   const data=new Map(rows.map(r=>[r.FSRQ,r]));
   assert.equal(rows.length,data.size);
   series.set(c,data);
  }
 }
 await Promise.all([worker(),worker(),worker()]);
 const book=structuredClone(old);
 for(const d of next){
  const row=[d],events=[];
  for(const [i,c] of book.codes.entries()){
   const value=series.get(c).get(d);
   if(!value||!prices.has(d+c))return book;
   const n=units(value.DWJZ),div=cash(value),prev=book.rows.at(-1)[i+1];
   assert(/^\d+\.\d{4}$/.test(value.DWJZ)&&n===prices.get(d+c)&&n>0);
   assert(value.JZZZL!=null&&value.JZZZL!==''&&Math.abs(100*((n+div)/prev-1)-Number(value.JZZZL))<.025);
   if(div)events.push([d,c,div]);
   row.push(n);
  }
  book.rows.push(row);book.dividends.push(...events);
 }
 return book;
}
// Shared by the browser and tests. Percent rates are weighted by starting value,
// never by exchange-wide flows. Dividend on a closing entry date is excluded.
export function simulate(book,roster,reports,start,end){
 const days=book.rows.filter(row=>row[0]>=start&&row[0]<=end);
 if(!days.length||days[0][0]!==start||days.at(-1)[0]!==end)return null;
 const dividends=new Map(book.dividends.map(([d,c,v])=>[d+c,v]));
 const cells=roster.map(([code,name,group])=>{
  const col=book.codes.indexOf(code)+1,base=days[0][col];
  if(!col||!(base>0))throw Error('Unknown ETF');
  const a=(reports[code]||[]).find(a=>a.d==='2025-12-31'&&a.pub<=end&&a.parts?.length);
  const qty=a?.parts.reduce((v,p)=>v+p[1],0)||0;
  return {code,name,group,col,base,qty,div:0,report:a?.url||'',weight:null,contribution:null};
 });
 const initial=cells.reduce((v,c)=>v+c.base*c.qty,0);
 const total=cells.filter(c=>c.qty>0).length;
 const curve=[];
 for(const row of days){
  let net=0;
  for(const c of cells){
   if(row[0]>start)c.div+=dividends.get(row[0]+c.code)||0;
   c.nav=row[c.col];
   const change=c.nav+c.div-c.base;
   c.rate=100*change/c.base;
   net+=c.qty*change;
   if(c.qty>0){
    c.weight=100*c.qty*c.base/initial;
    c.contribution=100*c.qty*change/initial;
   }
  }
  curve.push([row[0],cells.length===1?cells[0].rate:initial?net/initial*100:null]);
 }
 return {total,cells,curve,rate:curve.at(-1)[1],start,end};
}
export async function addProfit(flow,e,prior,site,current){
 const flows=JSON.parse(flow.raw);
 assert.deepEqual(seed.codes,flows.codes);
 let archive=seed;
 if(prior?.navHash&&prior.navHash!==digest(JSON.stringify(seed))){
  assert(/^[a-f0-9]{64}$/.test(prior.navHash));
  const res=await fetch(site+'etf/nav.json?v='+prior.navHash,{signal:AbortSignal.timeout(25000)});
  assert(res.ok);
  const raw=await res.text();
  assert.equal(digest(raw),prior.navHash);
  archive=checkNav(JSON.parse(raw),prior.navThrough);
 }
 let nav=archive;
 try{
  const next=await extendNav(archive,flows,e);
  nav=checkNav(next,last(next));
 }catch{
  console.warn('ETF performance: retaining last verified NAV and distributions, through '+last(nav));
 }
 assert(!prior?.navThrough||last(nav)>=prior.navThrough);
 const raw=JSON.stringify(nav);
 current.navHash=digest(raw);current.navThrough=last(nav);
 const [markup,script]=(await readFile(new URL('./profit-panel.html',import.meta.url),'utf8')).split('<!-- PROFIT SCRIPT -->');
 let html=flow.html;
 const before='<section class="card" id="july"',start='const renderFlow=(()=>{',end='renderAudit(fs);renderFlow();';
 for(const s of [before,start,end])assert(html.includes(s));
 html=html.replace(before,()=>markup+before)
  .replace(start,()=>simulate.toString()+'\n'+script.replace('/*NAV_BOOK*/',()=>raw)+'\n'+start)
  .replace(end,end+'renderProfit();');
 return {html,raw};
}
