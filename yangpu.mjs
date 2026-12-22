// The browser gets a complete offline document. Only the build reads the public feed.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const feed = 'https://kevin-yangpu-close.vercel.app/api/share';
const note = '收盘后更新，指标为 Kevin 独立模型的测算结果。';
const file = name => readFile(new URL('./yangpu/'+name,import.meta.url),'utf8');
const flags = ['gold','bull','highProxy','limitProxy'];
const model = value => typeof value==='string' && /^KV-[1-9]\d{0,5}$/.test(value);
const date = value => typeof value==='string' && /^20\d\d-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
const number = (v,min,max) => Number.isFinite(v) && v>=min && v<=max;
const count = (v,min=0) => Number.isInteger(v) && number(v,min,100000);

// Reconstruct the public contract. Never serialize private keys or upstream messages.
function clean(row) {
  assert(date(row?.date));
  assert(typeof row.signal==='string' && /^(处于|触发)[金银]指$/.test(row.signal));
  assert(typeof row.trend==='string' && /^(处于|进入)[多空]头$/.test(row.trend));
  assert(flags.every(key => typeof row[key]==='boolean'));
  assert(row.gold===row.signal.endsWith('金指') && row.bull===row.trend.endsWith('多头'));
  assert(number(row.yang,0,100) && number(row.yin,-100,100) && row.plot===(row.gold?row.yang:row.yin));
  assert(number(row.position,0,100) && number(row.breadth,0,100));
  assert(count(row.valid,1) && count(row.active,1) && count(row.up) && count(row.down));
  assert(row.up+row.down>0 && row.up+row.down<=row.active && row.valid<=row.active);
  for(const key of ['high','upLimit','downLimit'])assert(row[key]===null || count(row[key]));
  assert(row.margin===null || number(row.margin,-1000000,1000000));
  const result = {date:row.date,signal:row.signal,trend:row.trend};
  for(const key of ['yang','yin','plot','position','breadth','valid','active','up','down','high','margin','upLimit','downLimit',...flags])result[key]=row[key];
  if(row.modelId!==undefined){assert(model(row.modelId));result.modelId=row.modelId}
  return result;
}

export function validate(value) {
  assert(model(value?.version) && date(value.latest));
  assert(value.latest<=new Date(Date.now()+8*3600000).toISOString().slice(0,10));
  for(const list of [value.rows,value.previous])assert(Array.isArray(list) && list.length===20);
  const rows=value.rows.map(clean),previous=value.previous.map(clean);
  assert(rows.at(-1).date===value.latest);
  assert(rows.every((r,i)=>r.date===previous[i].date && (!i || r.date>rows[i-1].date)));
  return {latest:value.latest,version:value.version,rows,previous,note};
}

async function request(url) {
  const r=await fetch(url,{headers:{accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(11000)});
  if(!r.ok || !/^application\/json\b/i.test(r.headers.get('content-type') || ''))throw Error('No publishable result');
  const raw=await r.text();
  assert(raw.length>0 && raw.length<64000);
  return JSON.parse(raw);
}

export async function latest(site,read=request) {
  const load=async url=>{
    try{return validate(await read(url))}catch{return null}
  };
  const [seed,prior,live]=await Promise.all([
    file('seed.json').then(JSON.parse).then(validate),
    load(new URL('yangpu/last.json?v='+Date.now(),site).href), load(feed)
  ]);
  // In a tie prefer the live result so financing figures can be filled in later.
  const best=[live,prior,seed].filter(Boolean).sort((a,b)=>
    b.latest.localeCompare(a.latest) || Number(b.version.slice(3))-Number(a.version.slice(3)))[0];
  let notice='';
  if(best!==live)notice=live?'新一轮数据早于已发布结果。':'本轮未取得完整数据。';
  if(notice)notice+='保留 '+best.latest+' 的已核快照。';
  return {data:best,notice};
}

export async function yangpuPages(site,read=request) {
  const [{data,notice},template]=await Promise.all([latest(site,read),file('page.html')]);
  const marker='__YANG_DATA__';
  assert(template.split(marker).length===2 && template.includes('const data='+marker+';'));
  assert(template.includes("connect-src 'none'") && !/<script\b[^>]*\bsrc\s*=|\.vercel\.app|127\.0\.0\.1|localhost/i.test(template));
  const render={...data,note:notice+note};
  const encoded=JSON.stringify(render).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  const html=template.replace(marker,()=>encoded);
  console.log('Yangpu',data.latest,data.version,notice || 'validated');
  return {'yangpu/index.html':html,'yangpu/last.json':JSON.stringify(data)};
}
