// Market prices in yuan per share, raw volume in shares. One event can cover
// several large five-minute bars. Sales, fees and dividend reinvestment are not inferred.
export const codes='510300 510310 510330 159919 515330 588000 588080 512100 159845 560010 159629 159633 563360 159338 159352 159361 512050 159915 159952 159949 510500 159922 510050 563300 510210'.split(' ');
export const slots=Array.from({length:48},(_,i)=>{
 const m=(i<24?570:780)+5*(i%24+1);
 return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
});
const positive=x=>Number.isFinite(x)&&x>0;
function check(test,message){if(!test)throw Error(message)}
export function frame(ms=Date.now()){
 // A timestamp on a Sina row is a bar's future end while it is forming.
 const stamp=new Date(ms+8*3600000).toISOString();
 const time=new Date(ms+8*3600000-40000).toISOString().slice(11,16);
 const date=stamp.slice(0,10);
 return {date,asOf:stamp.slice(11,16)<'09:35'?null:slots.filter(t=>t<=time).at(-1)||null};
}
// A missing candle is not evidence of no trading. Reconcile two finished,
// aligned parent intervals before recording a volume-only (unpriced) zero.
export function confirmZeroSlots(date,rows,missing,parents,asOf='15:00'){
 if(!parents||!missing.length)return [];
 const have=new Map(rows.filter(r=>r[0].startsWith(date+' ')).map(r=>[r[0].slice(11,16),r[5]]));
 return missing.filter(t=>slots.includes(t)&&!have.has(t)&&[15,30].every(size=>{
  const width=size/5,i=Math.floor(slots.indexOf(t)/width)*width;
  const range=slots.slice(i,i+width),end=range.at(-1);
  if(end>asOf)return false;
  const samples=parents[size]?.filter(r=>r[0]===date+' '+end);
  if(samples?.length!==1||!Number.isSafeInteger(samples[0][5]))return false;
  const sum=range.reduce((v,s)=>v+(have.get(s)??0),0);
  return sum===samples[0][5];
 }));
}
export function scan(code,date,rows,asOf='15:00',calibrated=false){
 const wanted=slots.slice(0,slots.indexOf(asOf)+1), events=[], seen=new Set();
 let baseline=[],last=-1,cluster=null,price=null,vol=0;
 function flush(){
  if(cluster&&cluster.turnover>=1e9){
   const {turnover,reference,...evt}=cluster;
   events.push(evt);
  }
  cluster=null;
 }
 check(wanted.length&&codes.includes(code),'invalid universe/time');
 for(const [dateTime,o,h,l,p,q] of rows){
  const t=dateTime.slice(11,16);
  if(dateTime.slice(0,10)!==date||t>asOf)continue;
  const k=slots.indexOf(t);
  check(k>=0&&k>last&&[o,h,l,p].every(positive)&&h>=Math.max(o,p)&&l<=Math.min(o,p)&&Number.isSafeInteger(q)&&q>=0,'bad bar '+code+' '+dateTime);
  if(k>=24&&last<24){flush();baseline=[]}
  last=k;seen.add(t);vol+=q;price=p;
  if(k===0)continue;
  const px=(o+h+l+p)/4,amount=px*q;
  const ref=baseline.slice(-12).sort((a,b)=>a-b);
  const rolling=(ref[Math.floor((ref.length-1)/2)]+ref[Math.floor(ref.length/2)])/2;
  if(cluster&&k-slots.indexOf(cluster.time)>2)flush();
  // Freeze normal turnover for this episode only. No date-specific exceptions.
  const mid=calibrated&&cluster?cluster.reference:rolling;
  if(ref.length>=4&&mid>0&&amount>3*mid){
   if(!cluster)cluster={code,from:t,cost:0,qty:0,bars:0,peak:0,turnover:0,reference:mid};
   cluster.time=t;cluster.bars++;cluster.peak=Math.max(cluster.peak,amount/mid);
   const cost=amount-(calibrated ? 0.5 : 1)*mid;
   cluster.turnover+=amount;cluster.cost+=cost;
   // A high-price stress scenario, not an observed fill. Keep an alternative
   // quantity at (high + close)/2 to show sensitivity to execution assumptions.
   cluster.qty+=cost/(calibrated?h:px);
   if(calibrated){
    const buy=(h+p)/2;
    cluster.altQty=(cluster.altQty||0)+cost/buy;
    // Penalize sustained ordinary activity. The ordinal includes this bar
    // only, so later candles cannot change an earlier bar's attribution.
    const normal=cluster.bars*mid/px/1e8;
    const attributed=Math.min(q*buy,Math.max(.2*amount,amount-.1543*mid*normal**2));
    cluster.signalCost=(cluster.signalCost||0)+attributed;
    cluster.signalQty=(cluster.signalQty||0)+attributed/buy;
   }
  }
  baseline.push(amount);
 }
 flush();
 const missing=wanted.filter(t=>!seen.has(t));
 check(positive(price)&&vol>0&&missing.length<=4,'incomplete data '+code+' '+date);
 return {events,price,vol,missing};
}
export function makeDay(date,all,asOf='15:00',daily=null,parents={}){
 const status=daily?'closed':asOf==='15:00'?'provisional':'intraday';
 check(!daily||asOf==='15:00','session not finished');
 const day={date,asOf,status,close:[],misses:[],warnings:[],events:[],calibrated:[],recovered:[]};
 for(const code of codes){
  const r=scan(code,date,all[code],asOf);
  check(!r.missing.includes(asOf),'quote delayed '+code);
  if(daily){
   const d=daily[code]?.find(row=>row[0]===date);
   check(d&&Number(d[2])===r.price&&+d[5]>0,'unmatched daily close '+date+' '+code);
   const err=Math.abs(r.vol/(+d[5]*100)-1);
   check(err<=.03,'volume mismatch '+date+' '+code);
   if(err>.01)day.warnings.push(code);
  }
  day.close.push(r.price);
  const confirmed=confirmZeroSlots(date,all[code],r.missing,parents[code],asOf);
  for(const time of r.missing){
   if(confirmed.includes(time))day.recovered.push({code,time,qty:0,amount:0,price:null});
   else day.misses.push(code);
  }
  day.events.push(...r.events);
  day.calibrated.push(...scan(code,date,all[code],asOf,true).events);
 }
 for(const events of [day.events,day.calibrated])events.sort((a,b)=>a.time.localeCompare(b.time)||a.code.localeCompare(b.code));
 return day;
}
// Historical allocation is fitted only through the video close. Later events
// use the causal signal rule and must not be affected by the fit.
export function pulseScenario(book,choice){
 const labels={legacy:'原版放量模拟',high:'视频校准 · 高成本',offer:'校准对照 · 高收均价',signal:'信号估算 · 仅异常段',replay:'视频回溯 · 同日分配',nav:'视频回溯 · 净值',minute:'视频回溯 · 分钟校准'};
 const label=labels[choice];
 if(!label)throw Error('unknown pulse scenario');
 if(choice==='legacy')return {...book,label};
 const nav=choice==='nav'||choice==='minute';
 const fit=choice==='minute'?book.minuteFit:book.netFit;
 const days=book.days.map(d=>({...d,events:d.calibrated.map(e=>{
  if(choice==='high')return e;
  if(choice==='offer')return {...e,qty:e.altQty};
  if(nav&&d.date<='2026-12-21'){
   const [cost,qty,outside]=fit?.entries?.[[d.date,e.code,e.from].join('-')]||[];
   if(!(Number.isFinite(cost)&&cost>0&&Number.isFinite(qty)&&qty>0&&outside>=0&&outside<cost))throw Error('missing NAV fit');
   return {...e,cost,qty,outside,retrospective:true};
  }
  if(choice==='replay'&&d.date<='2026-12-21'){
   if(!(e.fitCost>0&&e.fitQty>0&&e.outside>=0&&e.outside<e.fitCost))throw Error('missing historical fit');
   return {...e,cost:e.fitCost,qty:e.fitQty,retrospective:true};
  }
  if(!(e.signalCost>0&&e.signalQty>0))throw Error('missing signal estimate');
  return {...e,cost:e.signalCost,qty:e.signalQty};
 })}));
 if(nav)for(const [i,d] of days.entries()){
  if(d.status!=='closed')continue;
  const row=book.marks?.[i];
  if(row?.[0]!==d.date||row.length!==book.codes.length+1||!row.slice(1).every(x=>Number.isSafeInteger(x)&&x>0))throw Error('missing daily NAV');
  d.close=row.slice(1).map(v=>v/10000);
  d.byNav=true;
 }
 return {...book,days,label,replay:choice==='replay'||nav,byNav:nav};
}
// Daily settlement and browser use the same calculation. Dividend units are
// ten-thousandths of a yuan, credited to shares held at the previous close.
export function pulseResult(book,roster,until){
 const days=book.days.filter(d=>d.date<=until);
 if(!days.length||!roster.length)return null;
 const cells=roster.map(([code,name,group])=>({code,name,group,idx:book.codes.indexOf(code),cost:0,qty:0,pnl:0,cash:0,rate:null,count:0,avg:null}));
 const byCode=new Map(cells.map(c=>[c.code,c])),curve=[],events=[];
 const div=new Map(book.dividends.map(([d,c,v])=>[d+c,v/10000]));
 let cost=0,pnl=0,cash=0,rate=null;
 for(const day of days){
  for(const cell of cells)cell.cash+=cell.qty*(div.get(day.date+cell.code)||0);
  for(const event of day.events){
   const c=byCode.get(event.code);if(!c)continue;
   c.qty+=event.qty;c.cost+=event.cost;c.count++;
   events.push({...event,date:day.date,name:c.name,group:c.group});
  }
  cost=pnl=cash=0;
  for(const c of cells){
   c.price=day.close[c.idx];c.pnl=c.qty*c.price+c.cash-c.cost;
   c.avg=c.qty?c.cost/c.qty:null;c.rate=c.cost?100*c.pnl/c.cost:null;
   cost+=c.cost;pnl+=c.pnl;cash+=c.cash;
  }
  rate=cost?100*pnl/cost:null;
  curve.push([day.date,rate]);
 }
 return {cost,pnl,cash,rate,count:events.length,held:cells.filter(c=>c.qty>0).length,cells,curve,events,end:days.at(-1)};
}
