// Cross-check Tencent OHLC against independently sampled cumulative totals.
import {clock} from './minute-signals.mjs';
import {codes} from './pulse-core.mjs';
const slots=['09:30',...clock];
const marker=(n)=>n.replaceAll('-','').replace(':','');
const symbol=c=>(c.startsWith('5')?'sh':'sz')+c;
function expect(test,why){if(!test)throw Error(why)}
function num(v){
 expect(typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)&&Number.isFinite(+v),'malformed price or volume');
 return +v;
}
function days(d){
 expect(typeof d==='string'&&/^20\d{6}$/.test(d),'invalid date');
 return d.slice(0,4)+'-'+d.slice(4,6)+'-'+d.slice(6);
}
function index(rows,getKey){
 const out=new Map();
 for(const r of rows){
  const stamp=getKey(r);
  expect(!out.has(stamp),'duplicate timestamp');
  out.set(stamp,r);
 }
 return out;
}
export function parsePair(code,frame,m1,totals){
 const key=symbol(code),n=slots.indexOf(frame.asOf);
 expect(n>0&&codes.includes(code)&&m1.code===0&&totals.code===0,'unexpected feed');
 const bars=m1.data[key].m1,[today,previous]=totals.data[key].data;
 expect(Array.isArray(bars)&&bars.length<=350&&today?.data?.length<=280&&previous?.data?.length<=280,'bad feed length');
 const priorDate=days(previous.date);
 expect(days(today.date)===frame.date&&priorDate<frame.date,'unexpected session');
 const byTime=index(bars,x=>x[0]);
 const cumul=d=>index(d.data.map(x=>x.split(' ')),a=>a[0]);
 const current=cumul(today),prior=cumul(previous);
 function parse(d,minute,source,prev){
  const t=marker(minute),s=marker(d)+t;
  const b=byTime.get(s),a=source.get(t),p=prev?source.get(marker(prev)):null;
  // Tencent can omit a non-trading opening auction from m1. The separate
  // 09:30 cumulative record must explicitly confirm zero lots AND zero yuan.
  // Keep its reference price only. Do not invent auction OHLC or infer a
  // missing zero from the subsequent bar (09:31 is still cross-checked).
  if(!b&&minute==='09:30'&&a?.length===4&&/^0+(?:\.0+)?$/.test(a[2])&&/^0+(?:\.0+)?$/.test(a[3])){
   const mark=num(a[1]);
   expect(mark>0,'bad auction reference '+s);
   return [d+' '+minute,null,null,null,mark,0,0];
  }
  expect(b?.length>=6&&a?.length===4&&(!prev||p?.length===4),'missing minute '+s);
  const [o,c,h,l,v]=b.slice(1,6).map(num);
  const volume=num(a[2])-(p?num(p[2]):0);
  const value=Math.round(num(a[3])*100)-(p?Math.round(num(p[3])*100):0);
  expect(c===num(a[1])&&l>0&&l<=Math.min(c,o)&&h>=Math.max(c,o),'inconsistent prices '+s);
  // Individual and cumulative lot counts can differ by one rounded lot.
  expect(Number.isSafeInteger(Math.round(v*100))&&Math.abs(Math.round(v*100)-v*100)<1e-5&&
   Number.isSafeInteger(volume)&&volume>=0&&Math.abs(volume-v)<=1,'volume mismatch '+s);
  expect(Number.isSafeInteger(value)&&value>=0&&(volume===0)===(value===0),'turnover mismatch '+s);
  const shares=volume*100,amount=value/100,tol=h*100+.0015*amount;
  expect(amount>=l*shares-tol&&amount<=h*shares+tol,'turnover outside price range '+s);
  return [d+' '+minute,o,h,l,c,shares,amount];
 }
 // The original aggregator checks the prior close timestamp, then consumes
 // only today's complete minutes. Never manufacture a previous bar.
 const tape=[parse(priorDate,'15:00',prior,'14:59')];
 for(let i=0;i<=n;i++)tape.push(parse(frame.date,slots[i],current,slots[i-1]));
 return tape;
}
async function get(url,signal){
 const r=await fetch(url,{headers:{referer:'https://gu.qq.com/'},signal,redirect:'error',cache:'no-store'});
 expect(r.ok&&Number(r.headers.get('content-length')||0)<300000,'market feed status '+r.status);
 const s=await r.text();
 expect(s.length>0&&s.length<300000,'bad provider response size');
 return JSON.parse(s);
}
export async function pair(code,frame,signal){
 expect(codes.includes(code),'bad fund code');
 const k=symbol(code);
 const [m1,totals]=await Promise.all([
  get('https://ifzq.gtimg.cn/appstock/app/kline/mkline?param='+k+',m1,,320',signal),
  get('https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+k,signal)
 ]);
 return parsePair(code,frame,m1,totals);
}
