import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {codes,slots,frame,scan,makeDay,pulseResult,confirmZeroSlots} from './pulse-core.mjs';
import {live} from './pulse-feed.mjs';
import {validatePulse,extendPulse} from './pulse.mjs';
const file=s=>JSON.parse(readFileSync(new URL(s,import.meta.url)));
const seed=file('./pulse-seed.json'),nav=file('./etf-nav.json');
const date='2026-12-22';
const bar=(t,v=1000000,p=2)=>[date+' '+t,p,p,p,p,v];
const normal=slots.map(t=>bar(t));
const all=Object.fromEntries(codes.map(c=>[c,normal]));
const daily=Object.fromEntries(codes.map(c=>[c,[[date,2,2,2,2,480000]]]));
const stamp=t=>Date.parse(date+'T'+t+'+08:00');
test('last completed interval only, 40 second settlement buffer, lunch and overnight',()=>{
 for(const [t,slot] of [['00:00:10',null],['09:35:20',null],['09:35:41','09:35'],['12:15:00','11:30'],['13:05:00','11:30'],['14:59:59','14:55'],['15:00:39','14:55'],['15:00:40','15:00']]){
  assert.equal(frame(stamp(t)).asOf,slot);
 }
});
test('exclude opening auction, merge two bursts, exclude the intervening bar and normal volume',()=>{
 const a=normal.slice();a[0]=bar(slots[0],2e9);a[5]=bar(slots[5],3e8);a[7]=bar(slots[7],2e8);
 const e=scan(codes[0],date,a).events;
 assert.equal(e.length,1);assert.equal(e[0].cost,996000000);assert.equal(e[0].qty,498000000);
 assert.equal(e[0].bars,2);assert.equal(e[0].time,slots[7]);
 assert.equal(scan(codes[0],date,a,slots[6]).events.length,0);
 assert.throws(()=>scan(codes[0],date,[a[0],...a]));
});
test('require 25 closes, reject stale/missing closing bar even when price matches, flag volume drift',()=>{
 const a=structuredClone(all);
 a[codes[1]]=normal.slice(0,-1);
 assert.throws(()=>makeDay(date,a,'15:00',daily),/delayed/);
 const bad=structuredClone(daily);
 bad[codes[0]][0][2]=2.01;assert.throws(()=>makeDay(date,all,'15:00',bad),/close/);
 bad[codes[0]][0][2]=2;bad[codes[0]][0][5]=400000;
 assert.throws(()=>makeDay(date,all,'15:00',bad),/volume/);
 bad[codes[0]][0][5]=490000;assert.deepEqual(makeDay(date,all,'15:00',bad).warnings,[codes[0]]);
});
test('repeated intra-day polls never add duplicate events, skip weekends and stale feeds',async()=>{
 const rows=[bar('15:00'),...normal];rows[0][0]='2026-12-21 15:00';
 const read=async()=>rows;
 const a=await live(stamp('14:56:00'),read);
 assert.equal(a.asOf,'14:55');assert.equal(a.priorDate,'2026-12-21');
 assert.deepEqual(a,await live(stamp('14:56:20'),read));
 const close=await live(stamp('15:06:00'),read,async()=>daily);
 assert(close.marketChecked);assert.equal(close.status,'provisional');
 assert.equal(await live(stamp('14:56:00'),async()=>[rows[0]]),null);
 assert.equal(await live(Date.parse('2026-12-26T10:00:00+08:00'),read),null);
});
test('weighted purchases and dividend only on previous holdings, no invented return without events',()=>{
 const base={codes:['510050','510300'],days:[['2026-12-01',200,100],['2026-12-02',300,100]].map(([date,cost,qty])=>({date,close:[3,3],events:[{code:'510050',cost,qty}]})),dividends:[['2026-12-02','510050',520]]};
 const p=pulseResult(base,base.codes.map(x=>[x]),'2026-12-02');
 assert.equal(p.cells[0].avg,2.5);assert.equal(p.cells[1].rate,null);
 assert(Math.abs(p.cash-5.2)<1e-9);assert(Math.abs(p.rate-21.04)<1e-9);
});
test('video window backfill, independent calculation and day append idempotence',async()=>{
 validatePulse(seed,nav);
 const r=pulseResult(seed,codes.map(c=>[c]),'2026-12-21');
 assert.equal(r.count,198);assert.equal(r.held,15);assert.equal(r.rate.toFixed(6),'0.990504');
 assert.equal((r.cost/1e8).toFixed(2),'5585.43');assert.equal((r.cash/1e8).toFixed(2),'8.76');
 assert.equal(seed.days.flatMap(d=>d.misses).length,0);
 const rec=seed.days.flatMap(d=>d.recovered);
 assert.equal(rec.length,31);
 assert(rec.every(e=>e.code==='515330'&&e.qty===0&&e.amount===0&&e.price===null));
 const later={...nav,rows:[...nav.rows,[date,...nav.rows.at(-1).slice(1)]]};
 const fresh=await extendPulse(seed,later,{history:async c=>all[c],dailyQuotes:async c=>daily[c]});
 assert.equal(fresh.days.length,49);
 assert.deepEqual(await extendPulse(fresh,later,{}),fresh);
});
test('zero recovery requires two complete aligned parents, never imputes prices',()=>{
 const rows=normal.filter(r=>!['09:40','09:45'].includes(r[0].slice(11,16)));
 const p={15:[bar('09:45')],30:[bar('10:00',4e6)]};
 const gaps=['09:40','09:45'];
 assert.deepEqual(confirmZeroSlots(date,rows,gaps,p),gaps);
 assert.deepEqual(confirmZeroSlots(date,rows,gaps,p,'09:55'),[]);
 assert.deepEqual(confirmZeroSlots(date,rows,gaps,{15:p[15]}),[]);
 p[30][0][5]++;
 assert.deepEqual(confirmZeroSlots(date,rows,gaps,p),[]);
});
test('freeze only within the same episode and half-day, no forward pricing',()=>{
 const a=normal.slice();
 for(let i=5;i<=11;i++)a[i]=bar(slots[i],200000000);
 const e=scan(codes[0],date,a,'15:00',true).events;
 assert.equal(e.length,1);assert.equal(e[0].bars,7);
 assert.equal(e[0].cost,7*399000000);
 assert.equal(e[0].qty,e[0].altQty);
 assert.equal(scan(codes[0],date,a,slots[5],true).events.length,0);
 assert(scan(codes[0],date,a).events[0].bars<7);
});
test('calibration improves the three headline absolute errors but not daily checkpoints',()=>{
 const roster=codes.map(c=>[c]),day='2026-12-21';
 const calib=alt=>({...seed,days:seed.days.map(d=>({...d,events:d.calibrated.map(e=>({...e,qty:alt?e.altQty:e.qty}))}))});
 const summary=(s,t=day)=>pulseResult(s,roster,t);
 const err=r=>[Math.abs(r.count-203),Math.abs(r.cost/1e8-6208.6),Math.abs(r.rate-.75)];
 const a=summary(seed),b=summary(calib(false));
 assert(err(b).every((n,i)=>n<err(a)[i]));
 assert.equal(b.count,203);assert.equal((b.cost/1e8).toFixed(2),'6206.70');
 assert.equal(b.rate.toFixed(4),'0.7563');assert.equal(summary(calib(true)).rate.toFixed(4),'0.8709');
 const early=s=>summary(s,'2026-11-26').pnl/1e8;
 assert(Math.abs(early(calib(false))+171)>Math.abs(early(seed)+171));
});
