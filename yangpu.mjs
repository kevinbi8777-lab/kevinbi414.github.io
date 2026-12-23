// The browser gets a complete offline document. Only the build reads the public feed.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const feed = 'https://kevin-yangpu-close.vercel.app/api/share';
const note = '收盘后更新，指标为 Kevin 独立模型的测算结果。';
const file = name => readFile(new URL('./yangpu/'+name,import.meta.url),'utf8');
const flags = ['gold','bull','highProxy','limitProxy'];
const model = value => value==='KV-2';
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
  assert(model(row.modelId));result.modelId=row.modelId;
  return result;
}

export function validate(value) {
  assert(model(value?.version) && date(value.latest));
  assert(value.latest<=new Date(Date.now()+8*3600000).toISOString().slice(0,10));
  assert(Array.isArray(value.rows) && value.rows.length===20);
  const rows=value.rows.map(clean);
  assert(rows.at(-1).date===value.latest);
  assert(rows.every((r,i)=>!i || r.date>rows[i-1].date));
  return {latest:value.latest,version:value.version,rows,note};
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
  const best=[live,prior,seed].filter(Boolean).sort((a,b)=>b.latest.localeCompare(a.latest))[0];
  let notice='';
  if(best!==live)notice=live?'新一轮数据早于已发布结果。':'本轮未取得完整数据。';
  if(notice)notice+='保留 '+best.latest+' 的已核快照。';
  return {data:best,notice};
}

export async function yangpuPages(site,read=request,options={}) {
  const [{data,notice},raw,quote]=await Promise.all([latest(site,read),file('page.html'),options.quote]);
  let template=raw;
  assert(!/KV-1\b|#toggle|data\.previous|id="toggle"/.test(template) && template.includes('id="refreshState"'));
  if(options.dynamic)template=template.replace('以下是独立模型的盘后估算，仓位标签仅供复盘。','正式数据盘后更新，盘中试算仅供参考。')
    .replace('点击刷新可获取最新已发布的数据。页面顶部标明数据截止日。','点击刷新会核对云端收盘数据，并在行情齐备时试算当日指标。盘中试算和收盘待核结果均不写入历史。');
  const marker='__YANG_DATA__';
  assert(template.split(marker).length===2 && template.includes('const data='+marker+';'));
  assert(template.includes("connect-src 'none'") && !/<script\b[^>]*\bsrc\s*=|\.vercel\.app|127\.0\.0\.1|localhost/i.test(template));
  const now=Date.now();
  const render={...data,notice,...(options.dynamic?{checkedAt:now}:{publishedAt:now})};
  if(options.estimate && options.dynamic && !notice && data.latest<new Date(now+28800000).toISOString().slice(0,10)){
    try{
      const {stamp,phase,baseDate,row}=options.estimate(quote,data,now);
      assert(baseDate===data.latest && row.date>baseDate && /^20\d\d-\d\d-\d\d \d\d:\d\d$/.test(stamp) && stamp.slice(0,10)===row.date);
      assert(['intraday','close-preview'].includes(phase));
      const age=now-Date.parse(stamp.replace(' ','T')+':00+08:00');
      const delayed=phase==='intraday' && age>5*60000 && !(stamp.endsWith('11:30') && age<=90*60000);
      render.trial={stamp,phase,delayed,row:clean(row)};
    }catch{render.waiting=true}
  }
  render.revision=createHash('sha256').update(JSON.stringify([data.rows,render.trial?.stamp,render.trial?.row])).digest('hex').slice(0,20);
  const encoded=JSON.stringify(render).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  const html=template.replace(marker,()=>encoded);
  console.log('Yangpu',data.latest,data.version,notice || 'validated');
  return {'yangpu/index.html':html,'yangpu/last.json':JSON.stringify(data)};
}
