import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {codes,slots,frame,scan,makeDay,pulseResult,pulseScenario,confirmZeroSlots} from './pulse-core.mjs';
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
test('same-day reconstruction retains 203 triggers and improves both November checks and all twelve group errors',()=>{
 const roster=codes.map(c=>[c]),cut='2026-12-21';
 const old=pulseScenario(seed,'high'),fit=pulseScenario(seed,'replay'),signal=pulseScenario(seed,'signal');
 const result=(b,t=cut)=>pulseResult(b,roster,t);
 const pnl=(b,t)=>result(b,t).pnl/1e8;
 const before=result(old),after=result(fit);
 const times=r=>r.events.map(e=>[e.code,e.date,e.from,e.time,e.bars]);
 assert.deepEqual(times(before),times(after));
 assert.deepEqual(times(before),times(result(signal)));
 assert.equal(after.count,203);
 assert.equal((after.cost/1e8).toFixed(2),'6208.60');
 assert.equal(after.rate.toFixed(4),'0.7532');
 assert.equal(result(signal).rate.toFixed(4),'0.7548');
 assert.equal((result(signal).cost/1e8).toFixed(2),'6208.62');
 assert.equal((100*after.events.reduce((s,e)=>s+e.outside,0)/after.cost).toFixed(2),'17.95');
 assert.equal(result(fit,'2026-11-26').rate.toFixed(2),'-3.61');
 for(const b of [fit,signal]){
  const a=pnl(b,'2026-11-26'),delta=pnl(b,'2026-11-27')-a;
  assert(Math.abs(a+171)<41.61&&Math.abs(delta-260)<84.90);
  if(b===fit){assert.equal(a.toFixed(2),'-170.96');assert.equal(delta.toFixed(2),'283.04')}
 }
 const groups=[['510300 510310 510330 159919 515330',52.3,-.70],['510500 159922',10.7,4.26],['512100 159845 560010 159629 159633',8.3,3.70],['588000 588080',11,2.27],['510050',9.6,.30],['159915 159952 159949',5.6,2.09]];
 for(const [list,w,r] of groups){
  const group=b=>pulseResult(b,list.split(' ').map(c=>[c]),cut);
  assert(Math.abs(group(fit).rate-r)<Math.abs(group(old).rate-r));
  assert(Math.abs(group(fit).cost/after.cost*100-w)<Math.abs(group(old).cost/before.cost*100-w));
 }
});
test('new pulses use only completed signals, with no future allocation or duplicate purchases',()=>{
 const rows=normal.slice();for(let i=5;i<12;i++)rows[i]=bar(slots[i],300000000);
 const a=makeDay(date,{...all,[codes[0]]:rows},slots[6]);
 const b=makeDay(date,{...all,[codes[0]]:rows},slots[11]);
 for(const d of [a,b]){
  const book={...seed,days:seed.days.concat(d)};
  const live=pulseScenario(book,'replay').days.at(-1).events;
  assert.deepEqual(live,pulseScenario(book,'signal').days.at(-1).events);
  assert.equal(live.length,1);
  assert(live[0].qty<=live[0].bars*300000000);
  assert(!live[0].retrospective);
 }
 const changed=rows.slice();changed[8]=bar(slots[8],200000000);
 assert.deepEqual(a,makeDay(date,{...all,[codes[0]]:changed},slots[6]));
 const bad=structuredClone(seed);delete bad.days[0].calibrated[0].fitCost;
 assert.throws(()=>pulseScenario(bad,'replay'),/missing historical/);
 assert.throws(()=>validatePulse(bad,nav));
});

test('NAV valuation keeps signal times and reproduces the dated historical checkpoints',()=>{
 const book={...seed,marks:nav.rows.filter(r=>r[0]>=seed.days[0].date&&r[0]<='2026-12-21'),netFit:file('./pulse-nav-fit.json')};
 const fit=pulseScenario(book,'nav'),prev=pulseScenario(book,'replay');
 const value=(b,d='2026-12-21')=>pulseResult(b,codes.map(c=>[c]),d);
 const ids=b=>value(b).events.map(e=>[e.code,e.date,e.from,e.time,e.bars]);
 assert.deepEqual(ids(fit),ids(prev));
 assert.deepEqual(book.days,file('./pulse-seed.json').days);
 assert.equal(value(fit).count,203);
 assert.equal((value(fit).cost/1e8).toFixed(2),'6208.60');
 assert.equal(value(fit).rate.toFixed(4),'0.7527');
 const a=value(fit,'2026-11-26'),b=value(fit,'2026-11-27');
 assert.equal((a.pnl/1e8).toFixed(2),'-170.98');
 assert.equal(((b.pnl-a.pnl)/1e8).toFixed(2),'260.42');
 const day=value(fit,'2026-12-04');
 assert.equal((day.cost/1e8).toFixed(2),'5462.93');
 const amount=code=>day.end.events.reduce((y,e)=>y+(!code||e.code===code?e.cost/1e8:0),0);
 assert.equal(amount().toFixed(2),'304.51');
 assert.deepEqual(['510300','510310','588080'].map(c=>amount(c).toFixed(2)),['114.06','69.04','62.03']);
 assert.deepEqual(book.netFit.windows.map(x=>x.toFixed(2)),['46.97','48.62','188.62']);
 assert.throws(()=>pulseScenario({...book,marks:book.marks.slice(1)},'nav'),/missing daily NAV/);
 assert.throws(()=>pulseScenario({...book,netFit:null},'nav'),/missing NAV fit/);
 const rows=normal.slice();rows[5]=bar(slots[5],800000000);
 const quote=makeDay(date,{...all,[codes[0]]:rows},slots[6]);
 const live={...book,days:book.days.concat(quote)};
 const now=pulseScenario(live,'nav').days.at(-1);
 assert(now.events.length>0);
 assert.deepEqual(now.events,pulseScenario(live,'signal').days.at(-1).events);
 assert(!now.byNav);assert.deepEqual(now.close,quote.close);
 const closed={...live,days:book.days.concat({...quote,status:'closed'}),marks:book.marks.concat([[date,...codes.map(()=>19999)]])};
 const end=pulseScenario(closed,'nav').days.at(-1);
 assert(end.byNav);assert.equal(end.close[0],1.9999);assert.deepEqual(end.events,now.events);
});

test('minute replay improves the video checkpoints without moving any of the 203 signals',()=>{
 const minuteFit=file('./pulse-minute-fit.json'),netFit=file('./pulse-nav-fit.json');
 const source={...seed,minuteFit,netFit,marks:nav.rows.filter(r=>r[0]>='2026-10-15'&&r[0]<='2026-12-21')};
 const now=pulseScenario(source,'minute'),previous=pulseScenario(source,'nav');
 const result=(b,c=codes,d='2026-12-21')=>pulseResult(b,c.map(k=>[k]),d);
 const row=b=>result(b).events.map(e=>[e.date,e.code,e.from,e.time,e.bars]);
 assert.deepEqual(row(now),row(previous));
 const a=result(now),p=result(previous);
 assert.equal(a.count,203);assert(Math.abs(a.cost/1e8-6208.60)<1e-8);
 assert(a.pnl/1e8>=46.50&&a.pnl/1e8<46.87493);
 assert(Math.abs(a.pnl/1e8-47)<Math.abs(p.pnl/1e8-47));
 assert.equal(a.rate.toFixed(2),'0.75');
 const groups=['510300 510310 510330 159919 515330','510500 159922','512100 159845 560010 159629 159633','588000 588080','510050','159915 159952 159949'];
 const series=b=>groups.map(g=>result(b,g.split(' ')));
 const w=b=>series(b).map(y=>y.cost/result(b).cost*100),r=b=>series(b).map(y=>y.rate);
 const error=(x,y)=>x.reduce((s,v,i)=>s+Math.abs(v-y[i]),0)/x.length;
 for(const [fn,reference] of [[w,[52.3,10.7,8.3,11,9.6,5.6]],[r,[-.7,4.26,3.7,2.27,.3,2.09]]]){
  assert(error(fn(now),reference)<error(fn(previous),reference));
  assert.equal(fn(now).at(-1).toFixed(2),reference.at(-1).toFixed(2));
 }
 const day=result(now,codes,'2026-12-04'),spent=day.end.events.reduce((y,e)=>y+e.cost,0)/1e8;
 assert.equal(spent.toFixed(2),'304.50');
 assert.equal(day.end.events.filter(e=>e.code==='159915').length,1);
 assert.deepEqual(minuteFit.windows.map(v=>v.toFixed(2)),['47.50','49.00','189.00']);
 assert(minuteFit.windows.reduce((a,b)=>a+b)<spent);
 assert(minuteFit.at1454<36&&minuteFit.at1454<minuteFit.windows[2]);
 assert(minuteFit.excludingFirst[1]<43);
 assert(error(minuteFit.withoutWaves,[47.5,49,189])<1.5);
 assert(minuteFit.withoutChinext[0]>7);
 const newer={...source,days:source.days.concat(makeDay(date,all,slots[10]))};
 assert.deepEqual(pulseScenario(newer,'minute').days.at(-1),pulseScenario(newer,'nav').days.at(-1));
 assert.throws(()=>pulseScenario({...source,minuteFit:null},'minute'),/missing NAV fit/);
 assert.deepEqual(seed.days,file('./pulse-seed.json').days);
});
