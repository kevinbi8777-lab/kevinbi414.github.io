import {clock} from './minute-signals.mjs';

// Only the exact triggered minutes enter this scenario. Unusual volume is
// not signed market order flow. A lower close is a proxy for direction.
export function sellInputs(events,tape){
 return events.map(({code,from,time,bars})=>{
  const rows=tape[code],first=clock.indexOf(from),last=clock.indexOf(time);
  if(!rows||first<1||last<first)throw Error('Invalid minute window');
  let quantity=0,value=0,count=0,hits=0,unknown=0;
  for(let i=first;i<=last;i++){
   const history=rows.slice(Math.max(i<120?1:120,i-30)+1,i+1)
    .map(r=>r[6]).filter(v=>v>0).sort((a,b)=>a-b);
   if(history.length<5)continue;
   const ref=(history[(history.length-1)>>1]+history[history.length>>1])/2;
   const [, , , ,close,v,a]=rows[i+1];
   if(a<5e6||a<=1.75*ref)continue;
   hits++;
   if(!(rows[i][4]>0)){unknown++;continue}
   if(!(close>0&&v>0))throw Error('Missing price or size');
   if(close>=rows[i][4])continue;
   const excess=a-ref;
   value+=excess;quantity+=v*(excess/a);count++;
  }
  if(hits!==bars)throw Error('Minute hits differ from archived pulse '+code+' '+from);
  return [code,from,time,count,quantity,value,unknown];
 });
}
