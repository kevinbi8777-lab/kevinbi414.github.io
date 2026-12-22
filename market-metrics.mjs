// Times refer to completed minute ends, 09:31..11:30 and 13:01..15:00.
export function minuteLabel(i){
 const n=i+(i<120?571:661);
 return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
}
export function checkActivity(day,codes){
 const {activity,asOf,events}=day||{};
 if(activity?.v!==1||!activity.byCode||Object.keys(activity.byCode).length!==codes.length||!Array.isArray(events))return false;
 return codes.every(c=>{
  const row=activity.byCode[c],n=row?.strength?.length;
  if(!Number.isInteger(n)||n<1||n>240||minuteLabel(n-1)!==asOf||!Array.isArray(row.strength)||
     !row.strength.every(v=>v===null||Number.isFinite(v)&&v>=0)||!Array.isArray(row.hits))return false;
  const es=events.filter(e=>e.code===c);
  if(es.reduce((s,e)=>s+e.bars,0)!==row.hits.length)return false;
  if(!row.hits.every((v,i,a)=>Array.isArray(v)&&v.length===2&&Number.isInteger(v[0])&&v[0]>=1&&v[0]<n&&
    row.strength[v[0]]>=1.75&&Number.isFinite(v[1])&&v[1]>0&&(!i||v[0]>a[i-1][0])))return false;
  return es.every(e=>{
   const minutes=row.hits.map(([i])=>minuteLabel(i)).filter(t=>t>=e.from&&t<=e.time);
   return minutes.length===e.bars&&minutes[0]===e.from&&minutes.at(-1)===e.time;
  });
 });
}
export function signalMetrics(byCode,roster,selected){
 const groups=['沪深300','上证50','中证500','中证1000'];
 const universe=new Set(selected);
 const n=byCode[roster[0][0]].strength.length;
 const buckets=Array.from({length:n},()=>[]);
 let total=0,tail=0;
 for(const [c,,g] of roster){
  for(const [i,amount] of byCode[c].hits){
   if(universe.has(c)){total+=amount;if(i>=210)tail+=amount}
   if(groups.includes(g))buckets[i].push([g,amount,c]);
  }
 }
 function peak(size,start){
  let best=null;
  for(let i=start;i<n;i++){
   const first=i-size+1;
   if(first<start||first<120&&i>=120)continue;
   const hit=buckets.slice(first,i+1).flat();
   const names=groups.filter(g=>hit.some(x=>x[0]===g));
   const amount=hit.reduce((s,x)=>s+x[1],0);
   if(!best||names.length>best.count||names.length===best.count&&amount>best.amount){
    best={first,end:i,names,count:names.length,amount,codes:[...new Set(hit.map(x=>x[2]))]};
   }
  }
  return best;
 }
 return {total,tail,ratio:n>210&&total>0?100*tail/total:null,one:peak(1,0),five:peak(5,0),late:peak(5,210),lateOne:peak(1,210)};
}
// A true gap is unknown, not zero. A flagged entry is kept with a warning.
export function seriesStats(rows){
 let streak=0,flagged=0;
 for(let i=rows.length-1;i>=0;i--){
  const r=rows[i];
  if(r.net==null||r.net<=0)break;
  streak++;if(r.flags.length)flagged++;
 }
 const w=rows.slice(-20),valid=w.filter(x=>x.net!=null),clear=valid.filter(x=>!x.flags.length);
 const total=a=>a.length?a.reduce((s,r)=>s+r.net,0):null;
 return {streak:rows.at(-1)?.net==null?null:streak,lower:streak>0&&rows[rows.length-1-streak]?.net==null,flagged,
  sample:w.length,valid:valid.length,net:total(valid),clean:clear.length,subtotal:total(clear),
  flags:w.flatMap(r=>r.flags),missing:w.filter(r=>r.net==null).map(r=>r.date)};
}
