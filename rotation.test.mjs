import test from 'node:test';
import assert from 'node:assert/strict';
import {saleEvidence,rotationResult} from './rotation.mjs';
import {sellInputs} from './sell-input.mjs';
import {pulseResult} from './pulse-core.mjs';
import {supplement,interimPanel} from './interim.mjs';
const code='510300',roster=[[code]],one='2026-12-21',two='2026-12-22';
function sample(){
 const event=(qty,price,from)=>({code,qty,cost:price*qty,from,time:from,bars:1});
 const book={codes:[code],days:[
  {date:one,byNav:true,close:[10],events:[event(10,10,'10:00')]},
  {date:two,byNav:true,close:[12],events:[event(2,11,'10:00'),event(6,12,'14:45')]}],dividends:[[two,code,1000]]};
 const flows={codes:[code],rows:[[one,-10000],[two,-4800]],large:[]};
 const seed=Object.fromEntries(book.days.map(d=>[d.date,d.events.map(e=>[code,e.from,e.time,1,10,130,0])]));
 book.salesByDay=saleEvidence(book,flows,seed);
 return {book,flows,seed};
}
const near=(a,b)=>assert(Math.abs(a-b)<1e-9,a+' != '+b);
test('zero participation preserves the buy-only return, cost and dividends',()=>{
 const {book}=sample(),a=rotationResult(book,roster,two,0),b=pulseResult(book,roster,two);
 for(const f of ['rate','cost','cash','pnl','count','held'])near(a[f],b[f]);
 assert.throws(()=>rotationResult(book,roster,two,1.1));
});
test('split one daily cap among events and realize cost at the current average',()=>{
 const {book}=sample(),r=rotationResult(book,roster,two,1);
 assert.equal(r.trades.length,2);
 assert.deepEqual(r.trades.map(e=>e.sell),[1,3]);
 near(r.cash,1);near(r.sales,52);near(r.cost,147);
 near(r.realized,3+(13-10.1)*3);
 near(r.basis,10.1*7+36);near(r.cells[0].avg,r.basis/10);
 near(r.pnl,10*12+52+1-147);
 for(const t of r.events)near(t.sell+t.qty,book.days.find(d=>d.date===t.date).events.find(e=>e.from===t.from).qty);
 near(rotationResult(book,roster,two,.5).sales,26);
 near(rotationResult(book,roster,one,1).sales,0);
});
test('no shorts, no use of same-day proceeds as inventory and no cost after liquidation',()=>{
 const {book}=sample(),a=book.days[1].events[0];a.qty=10;a.cost=120;
 book.days[1].events.length=1;book.salesByDay[two].length=1;
 const x=book.salesByDay[two][0];x.net=-999;x.q=20;x.value=260;
 const r=rotationResult(book,roster,two,1);
 near(r.sales,130);near(r.cells[0].qty,0);near(r.basis,0);near(r.pnl,31);
 assert.equal(r.cells[0].avg,null);assert.equal(r.held,0);
});
test('positive, flagged and incomplete redemptions cannot manufacture sales',()=>{
 const {book,flows,seed}=sample();
 flows.large.push([two,code]);book.salesByDay=saleEvidence(book,flows,seed);
 let r=rotationResult(book,roster,two);assert.equal(r.excluded,2);near(r.sales,0);
 flows.large=[];flows.rows[1][1]=100;book.salesByDay=saleEvidence(book,flows,seed);
 near(rotationResult(book,roster,two).sales,0);
 flows.rows[1][1]=null;assert.throws(()=>saleEvidence(book,flows,seed));
 book.days[1].byNav=false;book.salesByDay=saleEvidence(book,flows,seed);
 r=rotationResult(book,roster,two);assert.deepEqual(r.pending,[two]);assert.equal(r.daily.at(-1).sold,null);
 assert.equal(r.through,one);near(r.sales,0);
});
test('unknown prior quote is skipped and time misalignment rejected',()=>{
 const tape={[code]:Array.from({length:9},(_,i)=>['',0,0,0,i===6?0:i===8?8:9,2000000,i>=7?10000000:2000000])};
 const event={code,from:'09:37',time:'09:38',bars:2};
 const [r]=sellInputs([event],tape);
 assert.deepEqual(r.slice(3),[1,1600000,8000000,1]);
 assert.throws(()=>sellInputs([{...event,bars:1}],tape));
 const {book,flows,seed}=sample();seed[two][0][1]='09:45';
 assert.throws(()=>saleEvidence(book,flows,seed));
});
test('supplement caps by NAV even with a market price mark, then expires',()=>{
 const {book}=sample();book.days[1].byNav=false;book.days[1].marketChecked=true;
 book.interim={date:two,nav:[24],covered:[code],evidence:book.salesByDay[two]};
 near(rotationResult(book,roster,two).sales,26);
 assert.equal(rotationResult(book,roster,two).cells[0].through,two);
 book.interim.covered=[];book.interim.evidence=book.interim.evidence.map(x=>({...x,net:null}));
 const waiting=rotationResult(book,roster,two);
 assert.equal(waiting.cells[0].through,one);assert.equal(waiting.daily.at(-1).sold,null);
 near(waiting.sales,0);
 supplement(book,{});assert.equal(book.interim,undefined);
 assert.equal(interimPanel({latest:two}),'');assert.match(interimPanel({latest:one}),/123\.31/);
});
