import {frame} from './pulse-core.mjs';
import {live} from './pulse-feed.mjs';
let memo;
export default async function pulse(req,res){
 res.setHeader('Access-Control-Allow-Origin','https://kevinbi8777-lab.github.io');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Content-Type','application/json; charset=utf-8');
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='GET'||req.url.includes('?')){res.statusCode=400;return res.end('{}')}
 try{
  const now=Date.now(),id=JSON.stringify(frame(now));
  if(memo?.id!==id||now-memo.at>300000)memo={id,at:now,task:live(now)};
  const day=await memo.task;
  res.setHeader('Vercel-CDN-Cache-Control','public, s-maxage='+(day?.marketChecked?300:40));
  return res.end(JSON.stringify({v:1,day}));
 }catch(err){
  console.warn('ETF live withheld',String(err.message).replace(/https?:\S+/g,'').slice(0,100));
  memo=null;
  res.statusCode=503;
  return res.end(JSON.stringify({error:'行情不完整或收盘价不一致'}));
 }
}
