import {codes} from './pulse-core.mjs';

// Fixed after fitting the 2026-10-15 .. 12-21 recording. No quota, per-fund
// exceptions, future minutes or daily normalisation when a new day arrives.
export const threshold=14.64536;
export const clock=Array.from({length:240},(_,i)=>{
 const n=i<120?571+i:661+i;
 return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
});
function check(ok){if(!ok)throw Error('invalid one-minute sample')}
function midpoint(values){
 const sorted=values.filter(v=>v>0).sort((a,b)=>a-b);
 const n=sorted.length;
 return n<5?Infinity:(sorted[(n-1)>>1]+sorted[n>>1])/2;
}
// Input arrays start at 09:31. Exclude the first bar and independent
// opening auction from both the baseline and the event universe.
// The optional collector follows the exact same decisions as the event scan.
// Keep display rounding and the index list out of the valuation records.
export function identify(values,highs,volumes,byCode=null){
 const n=values[0].length;
 check(n>0&&n<=240&&values.length===codes.length);
 const total=Array(n).fill(0),events=[];
 for(const a of values){
  check(a.length===n);
  for(let i=1;i<n;i++){check(Number.isFinite(a[i])&&a[i]>=0);total[i]+=a[i]}
 }
 for(const [j,code] of codes.entries()){
  const a=values[j];
  const series=byCode?(byCode[code]={strength:Array(n).fill(null),hits:[]}):null;
  const pending=series?[]:null;
  let last=-1,ev=null;
  function flush(){
   if(ev&&ev.score>threshold){
    events.push(ev);
    if(series)series.hits.push(...pending);
   }
   if(pending)pending.length=0;
   ev=null;
  }
  for(let i=1;i<n;i++){
   if(i===120||i-last>15)flush();
   if(!series&&a[i]<.05)continue;
   const ref=midpoint(a.slice(Math.max(i<120?1:120,i-30),i));
   if(series&&Number.isFinite(ref))series.strength[i]=Math.round(100*a[i]/ref)/100;
   if(a[i]<.05||!(a[i]>1.75*ref))continue;
   const h=highs[j][i],v=volumes[j][i];
   check(h>0&&Number.isFinite(h)&&Number.isSafeInteger(v)&&v>0);
   if(!ev)ev={code,from:clock[i],time:clock[i],bars:0,peak:0,score:0,cost:0,qty:0};
   if(pending)pending.push(i);
   last=i;ev.time=clock[i];ev.bars++;ev.peak=Math.max(ev.peak,a[i]/ref);
   ev.score+=(a[i]-ref)/(1+ref/.1)*(1+4*Math.min(1,total[i]/15));
   const cap=Math.min(a[i]*1e8,h*v);
   const spend=Math.min(.98*cap,Math.max(.10*cap,(a[i]-ref)*1e8));
   ev.cost+=spend;ev.qty+=spend/h;
  }
  flush();
 }
 return events.sort((a,b)=>a.time.localeCompare(b.time)||a.code.localeCompare(b.code));
}
// The tape has a separate auction at index 0 and no rows for the lunch break.
// As in minuteSummary, omit 09:31-09:35 and only publish complete blocks.
function fiveMinuteSummary(date,rows,n){
 if(n<10)return;
 const bars=[];
 for(let end=10;end<=n;end+=5){
  let amount=0;
  for(let i=end-4;i<=end;i++)amount+=rows[i][6];
  bars.push([end/5,clock[end-1].replace(':',''),Math.round(amount*100)/100]);
 }
 let tail=null;
 if(n===240){
  // Use original turnover (including the auction) rather than rounded bars.
  const total=rows.reduce((sum,r)=>sum+r[6],0);
  const last=rows.slice(211).reduce((sum,r)=>sum+r[6],0);
  if(Number.isFinite(total)&&total>0&&last<=total)tail=100*last/total;
 }
 return {date,t:bars.at(-1)[1],bars,tail};
}
export function minuteDay(date,tape,asOf,withActivity=false){
 const n=clock.indexOf(asOf)+1;
 check(n>0);
 const amounts=[],highs=[],volumes=[],close=[];
 for(const c of codes){
  const rows=tape[c];
  check(rows?.length===n+1&&rows[0][0]===date+' 09:30');
  const a=[],h=[],v=[];
  for(let i=0;i<n;i++){
   const [stamp,,high,low,price,shares,amount]=rows[i+1];
   check(stamp===date+' '+clock[i]&&Number.isFinite(price)&&high>=price&&price>=low&&low>0&&
     Number.isSafeInteger(shares)&&shares>=0&&Number.isFinite(amount)&&amount>=0&&(amount===0)===(shares===0));
   a.push(amount/1e8);h.push(high);v.push(shares);
  }
  amounts.push(a);highs.push(h);volumes.push(v);close.push(rows[n][4]);
 }
 const byCode=withActivity?{}:null;
 const day={date,asOf,events:identify(amounts,highs,volumes,byCode),close,misses:[],warnings:[],recovered:[]};
 if(byCode){
  // Index zero is 09:31. The tape includes a separate auction at position zero.
  for(const code of codes){
   const row=byCode[code],values=tape[code];
   row.hits=row.hits.map(i=>[i,values[i+1][6]]);
   const five=fiveMinuteSummary(date,values,n);
   if(five)row.five=five;
  }
  day.activity={v:1,byCode};
 }
 return day;
}
