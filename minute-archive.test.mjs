import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initialFull,extendFull,validateFull,carry,updateFull} from './minute-archive.mjs';
import {pulseResult,codes} from './pulse-core.mjs';
import {identify,clock} from './minute-signals.mjs';

const nav=JSON.parse(readFileSync(new URL('./etf-nav.json',import.meta.url)));
const roster=codes.map(c=>[c]);
const near=(n,target,tol=.00001)=>assert(Math.abs(n-target)<tol,n+' vs '+target);
test('video period: matched totals, day-level checks and group estimates',()=>{
 const b=initialFull(nav),res=day=>pulseResult(b,roster,day);
 const r=res('2026-12-21');
 assert.equal(r.count,203);
 assert.equal(r.events.reduce((s,e)=>s+e.bars,0),4667);
 near(r.cost/1e8,6208.6);
 near(r.pnl/1e8,46.861101);
 near(res('2026-11-26').pnl/1e8,-171,.001);
 near((res('2026-11-27').pnl-res('2026-11-26').pnl)/1e8,260.02,.001);
 const d=res('2026-12-04');
 near(d.cost/1e8,5463,.001);
 const today=d.events.filter(e=>e.date==='2026-12-04');
 near(today.reduce((s,e)=>s+e.cost/1e8,0),304.5,.001);
 const cy=['159915','159952','159949'];
 assert(!today.some(e=>cy.includes(e.code)));
 assert.equal(Math.round(b.stats.gross1454),36);
 assert(b.stats.at1454>32.69&&b.stats.at1454<b.stats.gross1454);
 for(const [i,n] of [47.5,49,189].entries())near(b.stats.windows[i],n,.001);
 for(const [list,w,rate] of [[codes.slice(0,5),52.3,-.7],[codes.slice(5,7),11,2.27],[codes.slice(7,12),8.3,3.70],[cy,5.6,2.09],[codes.slice(20,22),10.7,4.26],[['510050'],9.6,.30]]){
  const g=pulseResult(b,list.map(c=>[c]),'2026-12-21');
  near(g.cost*100/r.cost,w,.05);near(g.rate,rate,.005);
 }
});
test('fail closed on incomplete settlement, changed history, mismatched dates or duplicated signals',async()=>{
 const b=initialFull(nav);
 const n={...nav,rows:[...nav.rows,['2026-12-22',...nav.rows.at(-1).slice(1)]]};
 const fake={asOf:'15:00',date:'2026-12-22',status:'closed',marketChecked:true,events:[]};
 for(const rows of [[],[{...fake,marketChecked:false}],[{...fake,date:'2026-12-23'}],[{...fake,asOf:'14:59'}]]){
  await assert.rejects(extendFull(b,n,async()=>rows));
 }
 const next=await extendFull(b,n,async()=>[fake]);
 assert.equal(next.days.length,49);assert.equal(b.days.length,48);
 assert.equal(next.days.at(-1).byNav,true);
 assert.equal(pulseResult(next,roster,'2026-12-22').count,203);
 const e={code:codes[0],from:'13:21',time:'13:26',bars:2,peak:5,cost:1,qty:1};
 await assert.rejects(extendFull(b,n,async()=>[{...fake,events:[e,e]}]));
 const altered=structuredClone(b);
 altered.days.find(d=>d.events.length).events[0].qty++;
 assert.throws(()=>validateFull(altered,nav));
});
test('one-minute rule excludes first bar, separates sessions and merges same-session hits up to 15 minutes apart',()=>{
 const make=x=>codes.map(()=>Array(240).fill(x));
 const amounts=make(.01),prices=make(1),qty=make(2e9);
 for(const i of [0,8,23,39,119,125,126])amounts[0][i]=10;
 const events=identify(amounts,prices,qty);
 assert.deepEqual(events.map(e=>[e.from,e.time,e.bars]),[[8,23,2],[39,39,1],[119,119,1],[125,126,2]].map(([a,b,k])=>[clock[a],clock[b],k]));
 near(events[0].cost/1e8,19.6);
 assert.equal(events[0].qty,events[0].cost);
});

test('checked closes stay available over a delayed NAV and settle once, in order',async()=>{
 const b=initialFull(nav);
 const part=(priorDate,date)=>({priorDate,date,status:'provisional',marketChecked:true,asOf:'15:00',
  events:[{code:codes[0],from:'10:00',time:'10:05',bars:3,cost:100,qty:50,peak:5}],
  close:codes.map(()=>2),warnings:[],misses:[],recovered:[]});
 const d1=part('2026-12-21','2026-12-22'),d2=part(d1.date,'2026-12-23');
 assert.throws(()=>carry(b,d2));assert.throws(()=>carry(b,{...d1,marketChecked:false}));
 const c=carry(carry(b,d1),d2);validateFull(c,nav);
 assert.throws(()=>carry(c,d2));
 const n=structuredClone(nav);
 const count=x=>pulseResult({...x,days:x.days.concat(x.pending||[])},roster,d2.date).count;
 assert.equal(count(c),205);
 let book=c;
 for(const [i,d] of [d1,d2].entries()){
  n.rows.push([d.date,...nav.rows.at(-1).slice(1)]);
  book=await extendFull(book,n,()=>assert.fail('unexpected download'));
  assert.equal(book.pending.length,1-i);
  assert.equal(count(book),205);
  assert.equal(book.days.at(-1).byNav,true);
 }
 assert.equal(await extendFull(book,n),book);
});

test('runner outage falls back to a checked close only and subsequent builds retain it',async()=>{
 const b=initialFull(nav);
 const frame={date:'2026-12-22',asOf:'15:00'};
 const d={...frame,priorDate:'2026-12-21',marketChecked:true,status:'provisional',close:codes.map(()=>2),
  events:[],misses:[],recovered:[],warnings:[]};
 const fail=async()=>{throw Error('temporary outage')};
 const {archive,latest}=await updateFull(b,frame,fail,async()=>d);
 assert.equal(archive.pending.length,1);
 assert.equal(latest,d);
 assert.equal((await updateFull(archive,frame,fail,fail)).latest,d);
 for(const x of [{...d,priorDate:'2026-12-18'},{...d,date:'2026-12-23'},{...d,marketChecked:false},{...d,close:[]}]){
  assert.equal((await updateFull(b,frame,async()=>null,async()=>x)).latest,null);
 }
 assert.equal((await updateFull(b,{...frame,asOf:'14:59'},async()=>null,async()=>d)).latest,null);
});
