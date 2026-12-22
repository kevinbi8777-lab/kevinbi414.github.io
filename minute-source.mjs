// Node 20+ server-side. No credentials, environment variables or raw data.
const stamp=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const ends=Array.from({length:241},(_,i)=>stamp(i<=120?570+i:660+i));
function check(ok,message){if(!ok)throw Error(message)}
function instrument(code,days){
 check(typeof code==='string'&&/^(5\d{5}|15\d{4})$/.test(code),'bad fund code');
 check(Number.isInteger(days)&&days>=1&&days<=5,'minute history: days must be 1 to 5');
 return code.startsWith('5')?1:0;
}
function value(s){
 check(typeof s==='string'&&/^\d+(?:\.\d+)?$/.test(s)&&Number.isFinite(+s),'bad minute value');
 return Number(s);
}
// Rows are [Shanghai end timestamp, open|null, high, low, close, shares, CNY].
// Opening auction at 09:30 is separate. Older sessions may not report open.
// Keep explicit zero turnover bars; never synthesize missing quotes.
export function parseMinutes(payload,code,days=5){
 const market=instrument(code,days);
 const d=payload?.data;
 check(payload?.rc===0&&d?.code===code&&d.market===market,'unexpected minute response');
 check(Array.isArray(d.trends)&&d.trends.length>0&&d.trends.length<=days*241,'bad minute count');
 const list=[];
 let prev='',pos=0,sessions=0;
 for(const row of d.trends){
  const [dt,o,c,h,l,v,a]=row.split(',');
  check(/^20\d\d-\d\d-\d\d \d\d:\d\d$/.test(dt),'bad minute timestamp');
  const day=dt.slice(0,10);
  if(prev!==day){
   check(day>prev&&(!prev||pos===241),'minute history interrupted');
   check(new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day,'invalid minute date');
   prev=day;pos=0;sessions++;
  }
  check(dt.slice(11)===ends[pos++],'missing, duplicate or unordered minute');
  const [open,close,high,low,lots,amount]=[o,c,h,l,v,a].map(value);
  const shares=lots*100;
  check(low>0&&low<=close&&close<=high&&(!open||low<=open&&open<=high),'bad minute prices');
  check(Number.isSafeInteger(lots)&&Number.isSafeInteger(shares)&&(shares===0)===(amount===0),'bad minute volume');
  // Rounded lots and intraminute OHLC sampling cause small discrepancies.
  // Budgeting users should cap allocations at min(amount, shares*high).
  const tolerance=high*100+amount*.0015;
  check(amount>=low*shares-tolerance&&amount<=high*shares+tolerance,'inconsistent minute units');
  list.push([dt,open||null,high,low,close,shares,amount]);
 }
 check(sessions===days,'minute history too short');
 return list;
}
// The last row during live trading may still be forming. Callers must check
// the required date, completed bar cutoff and existing settlement controls.
// At most two tries and a single 7-second deadline per fund, including body.
export async function fetchMinutes(code,days=5,{signal,timeoutMs=7000}={}){
 const market=instrument(code,days);
 check(Number.isInteger(timeoutMs)&&timeoutMs>=100&&timeoutMs<=30000,'bad minute timeout');
 const url='https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid='+market+'.'+code+
  '&ndays='+days+'&iscr=0&iscca=0&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13&fields2=f51,f52,f53,f54,f55,f56,f57,f58';
 const deadline=AbortSignal.timeout(timeoutMs);
 const stop=signal?AbortSignal.any([deadline,signal]):deadline;
 for(let i=0;i<2;i++){
  stop.throwIfAborted();
  const attempt=AbortSignal.timeout(i?timeoutMs:Math.ceil(.58*timeoutMs));
  let retry=true;
  try{
   const r=await fetch(url,{headers:{referer:'https://quote.eastmoney.com/'},redirect:'error',signal:AbortSignal.any([stop,attempt])});
   if(!r.ok){
    retry=r.status>=500||r.status===408;
    await r.body?.cancel();
    throw Error('minute source HTTP '+r.status);
   }
   const parsed=parseMinutes(await r.json(),code,days);
   stop.throwIfAborted();
   return parsed;
  }catch(e){
   if(i||!retry||stop.aborted)throw e;
   await new Promise(resolve=>setTimeout(resolve,Math.min(300,Math.floor(timeoutMs/10))));
  }
 }
}
