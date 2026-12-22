import {codes,makeDay,frame,slots} from './pulse-core.mjs';
const key=c=>(c.startsWith('5')?'sh':'sz')+c;
async function read(url,referer,validate){
 let why;
 for(let k=0;k<2;k++){
  try{
   const resp=await fetch(url,{headers:referer?{referer}:{},redirect:'error',signal:AbortSignal.timeout(6800)});
   if(!resp.ok)throw Error('source '+resp.status);
   const data=await resp.json();
   if(!validate(data))throw Error('missing '+(referer?'daily quotes':'five-minute bars'));
   return data;
  }catch(e){why=e;if(!k)await new Promise(resolve=>setTimeout(resolve,750))}
 }
 throw why;
}
export async function history(code,n,minutes=5){
 const list=await read('https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol='+key(code)+'&scale='+minutes+'&ma=no&datalen='+n,null,d=>Array.isArray(d)&&d.length);
 return list.map(r=>[r.day.slice(0,16),+r.open,+r.high,+r.low,+r.close,+r.volume]);
}
export async function checkParents(tape,dates,asOf,readBars=history){
 return pool(async c=>{
  const seen=new Set(tape[c].map(r=>r[0]));
  const partial=dates.some(d=>slots.some(t=>t<asOf&&!seen.has(d+' '+t)));
  if(!partial)return null;
  try{
   const [a,b]=await Promise.all([15,30].map(m=>readBars(c,(dates.length+3)*240/m,m)));
   return {15:a,30:b};
  }catch{return null} // Leave unknown intervals flagged if either source is missing.
 });
}
export async function dailyQuotes(code,n){
 const s=key(code);
 const valid=d=>d?.data?.[s]?.day?.length;
 const data=await read('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+s+',day,,,'+n+',','https://gu.qq.com/',valid)
  .catch(()=>read('https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param='+s+',day,,,'+n+',','https://gu.qq.com/',valid));
 const quotes=data.data[s].day;
 if(!Array.isArray(quotes)||!quotes.length)throw Error('missing daily quotes');
 return quotes;
}
export async function pool(task,limit=5){
 const pending=codes.slice(),out={};
 await Promise.all(Array.from({length:limit},async()=>{
  while(pending.length){
   const c=pending.shift();
   out[c]=await task(c);
  }
 }));
 return out;
}
export async function closingSnapshot(date){
 const resp=await fetch('https://qt.gtimg.cn/q='+codes.map(key).join(','),{redirect:'error',signal:AbortSignal.timeout(6800)});
 if(!resp.ok)throw Error('close feed missing');
 const out={};
 for(const s of (await resp.text()).split(';')){
  const f=s.trim().split('~'),stamp=f[30]||'',c=f[2];
  if(!codes.includes(c)||!/^20\d{12}$/.test(stamp)||!stamp.startsWith(date.replaceAll('-',''))||stamp.slice(8,12)<'1500')continue;
  if(+f[3]>0&&+f[6]>0)out[c]=[[date,null,+f[3],null,null,+f[6]]];
 }
 if(!codes.every(c=>out[c]))throw Error('incomplete snapshot');
 return out;
}
export async function live(now=Date.now(),readBars=history,close=closingSnapshot){
 const {date,asOf}=frame(now);
 if(!asOf||[0,6].includes(new Date(date+'T00:00Z').getUTCDay()))return null;
 const tape=await pool(c=>readBars(c,55));
 if(!codes.every(c=>tape[c].at(-1)[0].slice(0,10)===date))return null;
 const priorDate=tape[codes[0]].filter(r=>r[0].slice(0,10)<date).at(-1)?.[0].slice(0,10);
 if(!priorDate)return null;
 const parents=await checkParents(tape,[date],asOf,readBars);
 if(asOf==='15:00'){
  // Quotes may settle several minutes after the final bar. Confirm the close
  // and volume now, and leave dividend certification to the nightly NAV job.
  const daily=await close(date).catch(()=>pool(c=>dailyQuotes(c,10)));
  const checked=makeDay(date,tape,asOf,daily,parents);
  return {...checked,status:'provisional',marketChecked:true,priorDate};
 }
 return {...makeDay(date,tape,asOf,null,parents),priorDate};
}
