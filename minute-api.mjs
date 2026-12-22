import {minuteFrame,liveMinute} from './minute-feed.mjs';
let memo;
export default async function minute(req,res){
 res.setHeader('Access-Control-Allow-Origin','https://kevinbi8777-lab.github.io');
 res.setHeader('Content-Type','application/json; charset=utf-8');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='GET'||req.url.includes('?')){
  res.statusCode=400;
  return res.end('{}');
 }
 const now=Date.now();
 const id=JSON.stringify(minuteFrame(now));
 // Coalesce concurrent requests. Do not reuse responses past a minute change.
 if(!memo||memo.id!==id||now>=memo.until){
  memo={id,until:now+40000,task:liveMinute(now)};
 }
 const entry=memo;
 try{
  const day=await entry.task;
  const done=Date.now();
  const ttl=day?.marketChecked?60:day?15:4;
  entry.until=Math.min(entry.until,done+1000*ttl);
  const toNext=Math.floor((60000-(done+40000)%60000)/1000);
  const age=Math.min(ttl,toNext);
  if(day&&age>0&&JSON.stringify(minuteFrame(done))===id){
   res.setHeader('Vercel-CDN-Cache-Control','public, s-maxage='+age);
  }
  return res.end(JSON.stringify({v:2,day}));
 }catch{
  if(memo===entry)memo=null;
  res.statusCode=503;
  return res.end(JSON.stringify({v:2,day:null,error:'分钟行情暂不可用或收盘复核未通过'}));
 }
}
