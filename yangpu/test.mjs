import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {validate,latest,yangpuPages} from '../yangpu.mjs';

const seed=JSON.parse(await readFile(new URL('seed.json',import.meta.url),'utf8'));
const kv2=seed;
const site='https://example.org/dashboards/';
const version=n=>({...structuredClone(seed),version:'KV-'+n});
const mock=(previous,current)=>async url=>{
  const old=url.startsWith(site+'yangpu/last.json?');
  if(!old)assert.equal(url,'https://kevin-yangpu-close.vercel.app/api/share');
  const data=old?previous:current;
  if(!data)throw Error('offline');
  return data;
};

test('only accept 20 KV-2 days, drop previous versions',()=>{
  const input=structuredClone(seed);
  input.previous=[{modelId:'KV-1'}];
  input.extra=input.note=input.rows[0].other='</script><script>unexpected()</script>';
  assert.deepEqual(validate(input),kv2);
  for(const change of [
    x=>x.rows.pop(),x=>x.rows.reverse(),x=>x.latest=x.rows[0].date,
    x=>x.rows[0].trend='</script>',x=>x.rows[1].signal='秘密金指',
    x=>x.rows[0].modelId='bad',x=>x.rows[0].plot=null,
    x=>x.rows[0].position=101,x=>x.rows[0].date='2026-02-30',x=>x.rows[0].modelId='KV-1',x=>x.version='KV-3',
    x=>x.rows[0].up=-1,x=>x.rows[0].margin='unknown'
  ]){
    const bad=structuredClone(seed);change(bad);assert.throws(()=>validate(bad));
  }
});

test('no network, incomplete and regressing upstream cannot replace checked data',async()=>{
  const older=structuredClone(seed);
  for(const rows of [older.rows]){
    rows.pop();rows.unshift({...rows[0],date:new Date(Date.parse(rows[0].date)-86400000).toISOString().slice(0,10)});
  }
  older.latest=older.rows.at(-1).date;
  assert.equal(validate(older).latest,seed.rows.at(-2).date);
  for(const [previous,live,expected] of [
    [null,null,kv2],[older,older,kv2],[seed,older,kv2],
    [version(3),version(1),kv2],[version(3),{...seed,rows:[]},kv2]
  ]){
    const {data,notice}=await latest(site,mock(previous,live));
    assert.deepEqual(data,expected);assert(notice.includes(expected.latest));
  }
});

test('same-day correction allowed and no private fields inserted in HTML or JSON',async()=>{
  const current=version(2);
  current.rows.at(-1).margin=5.12;
  current.rows[0].privateExample=current.note='</script><img src="https://example.invalid/">';
  const files=await yangpuPages(site,mock(version(3),current));
  const html=files['yangpu/index.html'],raw=files['yangpu/last.json'];
  assert.deepEqual(JSON.parse(raw),validate(current));
  assert(html.includes('id="refreshState"'));
  assert(!/KV-1\b|data\.previous|"previous"\s*:|id="toggle"/.test(html+raw));
  assert.equal(JSON.parse(raw).rows.at(-1).margin,5.12);
  assert(!/example\.invalid|__YANG_DATA__|\.vercel\.app|<script\s+src=/i.test(html+raw));
  assert(html.includes('connect-src https://kevin-radar-gate.netlify.app;'));
  assert(html.includes("credentials:backup?'omit':'same-origin'"));
  assert((await yangpuPages(site,mock(null,null)))['yangpu/index.html'].includes('保留 '+seed.latest+' 的已核快照'));
});
test('an intraday preview is isolated and never added to the close record',async()=>{
  const now=Date.now;
  try {
    const next=new Date(seed.latest);
    do { next.setUTCDate(next.getUTCDate()+1); } while(next.getUTCDay()%6===0);
    const date=next.toISOString().slice(0,10);
    Date.now=()=>Date.parse(date+'T14:30:50+08:00');
    const estimate=()=>({stamp:date+' 14:30',baseDate:seed.latest,phase:'intraday',
      row:{...kv2.rows.at(-1),date,margin:null,high:null,privateExample:'not-for-render'}});
    const page=fn=>yangpuPages(site,mock(null,kv2),{dynamic:true,estimate:fn});
    const rendered=x=>JSON.parse(x['yangpu/index.html'].match(/const data=(\{.*\});/)[1]);
    const success=await page(estimate);
    assert(success['yangpu/index.html'].includes("connect-src 'self';"));
    const result=rendered(success);
    assert.equal(result.trial.row.date,date);
    assert(!('privateExample' in result.trial.row));
    assert.equal(result.rows.at(-1).date,seed.latest);
    assert.deepEqual(JSON.parse(success['yangpu/last.json']),kv2);
    const bad=rendered(await page(()=>{throw Error('no data')}));
    assert.equal(bad.waiting,true);
    assert(!bad.trial);
    assert.deepEqual(bad.rows,kv2.rows);
  }finally{Date.now=now}
});
