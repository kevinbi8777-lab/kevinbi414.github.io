import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {seriesStats,signalMetrics,minuteLabel,checkActivity} from './market-metrics.mjs';
const inputs=(...xs)=>xs.map((net,i)=>({date:String(i),net,flags:[]}));
test('consecutive positive days stop at zero, negative or missing. A flag is disclosed and included',()=>{
 const rows=inputs(8,0,1,2,3);
 rows[3].flags.push({code:'A'});
 const a=seriesStats(rows);
 assert.equal(a.streak,3);assert.equal(a.flagged,1);assert.equal(a.net,14);assert.equal(a.subtotal,12);
 assert.equal(seriesStats(inputs(3,null)).streak,null);
 assert.equal(seriesStats(inputs(1,-1)).streak,0);
 assert.equal(seriesStats(inputs(1,null,2)).lower,true);
 const long=seriesStats(inputs(...Array(23).fill(2)));
 assert.equal(long.net,40);assert.equal(long.streak,23);assert(long.lower);
});
test('streak and last 20 data agree with the original audited ledger at the December 18 archive cutoff',()=>{
 const book=JSON.parse(readFileSync(new URL('etf-july.json',import.meta.url)));
 const row=book.rows.filter(([d])=>d<='2026-12-18').map(([date,...values])=>({date,net:values.reduce((s,x)=>s+x,0)/1e10,flags:book.large.filter(([d])=>date===d)}));
 const result=seriesStats(row);
 assert.equal(result.streak,12);assert.equal(result.clean,17);assert.equal(result.flags.length,5);
 assert.equal(result.net.toFixed(2),'1876.32');assert.equal(result.subtotal.toFixed(2),'1216.92');
});
const funds=[['A',0,'沪深300'],['B',0,'沪深300'],['C',0,'中证500'],['D',0,'创业板']];
function calc(times,n=240,selection=['A','B','C','D']){
 return signalMetrics(Object.fromEntries(funds.map(([c],i)=>[c,{strength:Array(n),hits:times[i]||[]} ])),funds,selection);
}
test('the final thirty minutes start at 14:31 and include the closing minute. Zero turnover is not 0 percent',()=>{
 assert.equal(minuteLabel(209),'14:30');assert.equal(minuteLabel(210),'14:31');
 const m=calc([[[209,8],[210,2],[239,2]],[],[],[[232,4]]]);
 assert.equal(m.ratio,50);assert.equal(m.total,16);assert.equal(m.tail,8);
 assert.equal(calc([]).ratio,null);assert.equal(calc([[[5,2]]],210).ratio,null);
 assert.equal(calc([[[5,2]]],211).ratio,0);
});
test('count distinct indices and break at lunch, independently of the fund filter',()=>{
 const m=calc([[[119,3],[215,7]],[[215,2]],[[120,4],[219,8]],[[215,7]]],240,['D']);
 assert.equal(m.ratio,100);assert.equal(m.tail,7);assert.equal(m.one.count,1);
 assert.equal(m.late.count,2);assert.equal(m.late.first,215);assert.equal(m.late.amount,17);
 assert.equal(calc([[[119,3]],[],[[120,4]]]).five.count,1);
});
test('minute input must align with events and all instrument codes',()=>{
 const row={v:1,byCode:{A:{strength:[null,3],hits:[[1,200]]}}};
 const day={activity:row,asOf:'09:32',events:[{code:'A',bars:1,from:'09:32',time:'09:32'}]};
 assert(checkActivity(day,['A']));assert(!checkActivity(day,['B']));
 assert(!checkActivity({...day,asOf:'09:33'},['A']));
 row.byCode.A.hits.push([1,100]);assert(!checkActivity(day,['A']));
});
