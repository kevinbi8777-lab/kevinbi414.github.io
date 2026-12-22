import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {extendNav,checkNav,simulate,cash} from './profit.mjs';
const data=JSON.parse(readFileSync(new URL('./etf-nav.json',import.meta.url)));
const a='2026-10-15',b='2026-12-21',c='2026-12-22';
const funds=[['510050'],['510300'],['588000']];
const anchor=(qty,pub='2026-03-31')=>[{pub,d:'2025-12-31',parts:[['A',qty],['B',qty]]}];
test('不同期初净值与份额按市值加权，未点名只算基金本身',()=>{
 const z=simulate(data,funds,{'510050':anchor(3),'510300':anchor(1)},a,b);
 const [first,second,third]=z.cells;
 assert.equal(z.total,2);assert.equal(z.curve.length,48);assert.equal(first.div,520);
 assert.equal(first.rate.toFixed(2),'0.65');assert.equal(third.weight,null);assert.equal(third.contribution,null);
 assert.equal(z.curve[0][1],0);
 assert(Math.abs(z.rate-100*((3*(first.nav+520)+second.nav)/(3*first.base+second.base)-1))<1e-10);
 assert(Math.abs(z.rate-first.contribution-second.contribution)<1e-10);
 assert.equal(simulate(data,funds,{},a,b).rate,null);
 assert.equal(simulate(data,[funds[0]],{},a,b).rate,first.rate);
 assert.equal(simulate(data,funds,{'510050':anchor(1,c)},a,b).rate,null);
});
test('除息前持有纳入分红，除息日收盘才买入不重复计息',()=>{
 const one=start=>simulate(data,[funds[0]],{},start,b).cells[0];
 assert.equal(one('2026-12-01').div,520);
 assert.equal(one('2026-12-02').div,0);
 assert.equal(one(b).rate,0);
 assert.equal(simulate(data,funds,{},b,a),null);
});
test('下一交易日完整入账、重复刷新幂等、缺值保留旧日、异常折算拒绝',async()=>{
 const flow={codes:data.codes,rows:[[b],[c]]};
 const e={latest:c,rows:data.codes.map((k,i)=>[c,k,0,0,data.rows.at(-1)[i+1]/10000])};
 const quote=k=>[{FSRQ:c,JZZZL:'0.00',DWJZ:e.rows.find(r=>r[1]===k)[4].toFixed(4)}];
 const next=await extendNav(data,flow,e,quote);
 checkNav(next,c);assert.equal(next.rows.length,data.rows.length+1);
 assert.deepEqual(await extendNav(next,flow,e,quote),next);
 assert.deepEqual(await extendNav(data,flow,e,k=>k==='510300'?[]:quote(k)),data);
 await assert.rejects(extendNav(data,flow,e,k=>[{...quote(k)[0],JZZZL:'25'}]));
 assert.throws(()=>cash({FHFCBZ:'1',FHSP:'拆分'}));
 assert.equal(cash({FHFCBZ:'0',FHSP:'每10份派现金0.5200元',FHFCZ:'0.052',FHFCZ10:'0.52'}),520);
});
