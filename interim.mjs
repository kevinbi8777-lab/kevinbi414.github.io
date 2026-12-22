import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {saleEvidence} from './rotation.mjs';
import {codes} from './pulse-core.mjs';

// Supplemental closes never enter the all-25 settlement or July totals.
// Stop using a supplement automatically once the normal archive catches up.
const {date,rows}=JSON.parse(readFileSync(new URL('./closing-20261222.json',import.meta.url),'utf8'));
assert.equal(date,'2026-12-22');
assert.deepEqual(rows.map(r=>r[0]),codes);
const known=rows.filter(r=>r[4]!=null);
const cents=rows.map(([c,price,nav,prev,now])=>{
 assert(price>0&&nav>0&&prev>0&&(now===null||now>0));
 if(now===null)return null;
 const amount=(Math.round(now*100)-Math.round(prev*100))*Math.round(nav*10000);
 assert(Number.isSafeInteger(amount));
 return amount;
});
export function supplement(ledger,seed){
 delete ledger.interim;
 const d=ledger.pending?.find(d=>d.date===date);
 if(!d)return;
 assert(d.marketChecked&&d.asOf==='15:00');
 assert.deepEqual(d.close,rows.map(r=>r[1]));
 const nav=rows.map(r=>r[2]);
 const large=known.filter(r=>Math.abs(r[4]/r[3]-1)>.35).map(r=>[date,r[0]]);
 const flows={codes,rows:[[date,...cents]],large};
 const day={...d,byNav:true,close:nav};
 const evidence=saleEvidence({days:[day],codes},flows,seed,true)[date];
 assert(evidence);
 ledger.interim={date,nav,evidence,covered:known.map(r=>r[0])};
}
export function interimPanel(e){
 if(!e||e.latest>=date)return '';
 const yi=v=>v==null?'待清算':(v>0?'+':'')+(v/1e10).toFixed(2);
 const total=cents.filter(x=>x!==null).reduce((a,b)=>a+b,0);
 return '<details class="card" id="closeSupplement"><summary>'+date+' 收盘 · 25 只收盘价与净值已核 · 沪市 '+known.length+' 只净申赎 '+yi(total)+' 亿元 · 深市 '+(25-known.length)+' 只待清算</summary>'+
 '<p class="muted">全部 25 只的收盘明细，暂不计入下方截至 '+e.latest+' 的完整清算统计。数据来自沪市清算份额、天天基金单位净值和盘后收盘行情。</p>'+
 '<div class="tbl" tabindex="0"><table><thead><tr><th>基金代码</th><th>收盘价（元）</th><th>单位净值（元）</th><th>净申赎（亿元）</th></tr></thead><tbody>'+
 rows.map(([c,p,n],i)=>'<tr><td>'+c+'</td><td>'+p.toFixed(3)+'</td><td>'+n.toFixed(4)+'</td><td>'+yi(cents[i])+'</td></tr>').join('')+'</tbody></table></div></details>';
}
