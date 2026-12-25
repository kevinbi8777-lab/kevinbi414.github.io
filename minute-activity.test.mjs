import test from 'node:test';
import assert from 'node:assert/strict';
import {codes} from './pulse-core.mjs';
import {clock,minuteDay} from './minute-signals.mjs';
import {liveMinute,closedMinutes} from './minute-feed.mjs';
import {checkActivity} from './market-metrics.mjs';

const date='2026-12-22',prior='2026-12-21';
const stamp=t=>Date.parse(date+'T'+t+'+08:00');
const row=(day,t,amount)=>[day+' '+t,2,2,2,2,Math.round(amount/2),amount];
function fixture(){
 const amounts=new Map([[0,2e9],[6,1e7],[7,0],[8,4e6],[9,1e9+.25],[30,5e6],[124,9e8],[125,9e8]]);
 return Object.fromEntries(codes.map(c=>[c,[row(date,'09:30',2e9),
  ...clock.map((time,i)=>row(date,time,c===codes[0]?(amounts.get(i)??1e6):1e6))]]));
}
function source(tape){
 const day=Object.fromEntries(codes.map(c=>[c,[[date,2,2,2,2,tape[c].reduce((n,r)=>n+r[5],0)/100]]]));
 return {
  minutes:c=>[row(prior,'15:00',1e6),...tape[c]],
  snapshot:()=>day,daily:c=>day[c],now:stamp('15:00:20')
 };
}
test('minute intensity matches the nonzero rolling median, omits auctions and resets after lunch',()=>{
 const tape=fixture();
 const {activity,...original}=minuteDay(date,tape,'15:00',true);
 assert.deepEqual(original,minuteDay(date,tape,'15:00'));
 assert.deepEqual(Object.keys(activity).sort(),['byCode','v']);
 assert.equal(activity.v,1);
 assert.deepEqual(Object.keys(activity.byCode).sort(),[...codes].sort());
 for(const c of codes){
  const s=activity.byCode[c];
  assert.deepEqual(Object.keys(s).sort(),['five','hits','strength']);
  assert.equal(s.strength.length,240);
  assert.deepEqual(s.strength.slice(0,6),Array(6).fill(null));
  assert.deepEqual(s.strength.slice(120,125),Array(5).fill(null));
  if(c!==codes[0])assert.deepEqual(s.hits,[]);
 }
 const {strength,hits}=activity.byCode[codes[0]];
 assert.deepEqual(strength.slice(6,10),[10,0,4,1000]);
 assert.equal(strength[125],900);
 assert.deepEqual(hits,[[6,1e7],[9,1e9+.25],[125,9e8]]);
 assert.equal(strength[30],5); // above floor, but rejected by the event score
 assert.equal(original.events.length,2);
 assert.equal(original.events.reduce((a,e)=>a+e.bars,0),hits.length);
});
test('no lookahead in live activity, sparse confirmed amounts only, archive shape unchanged',async()=>{
 const tape=fixture(),s=source(tape);
 const early=await liveMinute(stamp('09:40:19'),s);
 const first=early.activity.byCode[codes[0]];
 assert.equal(early.asOf,'09:39');
 assert.equal(first.strength.length,9);
 assert.deepEqual(first.hits,[]);
 assert(!('five' in first));
 const later=await liveMinute(stamp('09:40:20'),s);
 assert.deepEqual(later.activity.byCode[codes[0]].five,
  {date,t:'0940',bars:[[2,'0940',1015000000.25]],tail:null});
 assert.deepEqual(later.activity.byCode[codes[0]].hits,[[6,1e7],[9,1e9+.25]]);
 assert.deepEqual(later.activity.byCode[codes[0]].strength.slice(0,9),first.strength);
 const close=await liveMinute(stamp('15:00:20'),s);
 const [archive]=await closedMinutes([date],s);
 assert.deepEqual(close.events,archive.events);
 assert.deepEqual(close.close,archive.close);
 assert.deepEqual(close.activity,minuteDay(date,tape,'15:00',true).activity);
 assert(!('activity' in archive));
 assert(!('tape' in close));
});
test('five-minute bars use matched yuan, close before lunch, and exclude partial intervals',async()=>{
 const tape=fixture(),c=codes[0];
 for(let i=11;i<=15;i++)tape[c][i]=row(date,clock[i-1],0);
 const s=source(tape);
 const snapshot=async t=>(await liveMinute(stamp(t),s)).activity.byCode[c].five;
 const am=await snapshot('11:30:20');
 assert.equal(am.t,'1130');
 assert.equal(am.bars.length,23);
 assert.deepEqual(am.bars[1],[3,'0945',0]);
 assert.deepEqual(am.bars.at(-1),[24,'1130',5e6]);
 assert.deepEqual(await snapshot('13:05:19'),am);
 const pm=await snapshot('13:05:20');
 assert.deepEqual(pm.bars.at(-1),[25,'1305',904e6]);
 assert.deepEqual(await snapshot('13:09:59'),pm);
 const pending=await snapshot('15:00:19');
 assert.equal(pending.t,'1455');
 assert.equal(pending.tail,null);
 const close=await liveMinute(stamp('15:00:20'),s);
 assert(checkActivity(close,codes));
 for(const code of codes){
  const {five}=close.activity.byCode[code];
  assert.equal(five.t,'1500');
  assert.equal(five.bars.length,47);
  assert.deepEqual(five.bars.at(-1),[48,'1500',5e6]);
  const turnover=tape[code].reduce((n,r)=>n+r[6],0);
  assert.equal(five.tail,100*30e6/turnover);
  assert.equal(five.bars.reduce((n,v)=>n+v[2],0),turnover-tape[code].slice(0,6).reduce((n,r)=>n+r[6],0));
  delete close.activity.byCode[code].five;
 }
 assert(checkActivity(close,codes)); // A previously published archive can predate five.
});
test('calculation uses full precision even when strength rounds to the same displayed number',()=>{
 const tape=fixture(),c=codes[0];
 for(let i=1;i<7;i++)tape[c][i+1]=row(date,clock[i],4e6);
 tape[c][7]=row(date,clock[6],7e6);
 const equal=minuteDay(date,tape,'15:00',true).activity.byCode[c];
 assert.equal(equal.strength[6],1.75);
 assert(!equal.hits.some(([i])=>i===6));
 tape[c][7]=row(date,clock[6],7e6+1);
 const above=minuteDay(date,tape,'15:00',true).activity.byCode[c];
 assert.equal(above.strength[6],1.75);
 assert(above.hits.some(([i])=>i===6));
});
