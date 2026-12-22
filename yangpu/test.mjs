import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {validate,latest,yangpuPages} from '../yangpu.mjs';

const seed=JSON.parse(await readFile(new URL('seed.json',import.meta.url),'utf8'));
const site='https://example.org/dashboards/';
const version=n=>({...structuredClone(seed),version:'KV-'+n});
const mock=(previous,current)=>async url=>{
  const old=url.startsWith(site+'yangpu/last.json?');
  if(!old)assert.equal(url,'https://kevin-yangpu-close.vercel.app/api/share');
  const data=old?previous:current;
  if(!data)throw Error('offline');
  return data;
};

test('sanitize and retain 20 matched days',()=>{
  const input=structuredClone(seed);
  input.extra=input.note=input.rows[0].other='</script><script>unexpected()</script>';
  assert.deepEqual(validate(input),seed);
  for(const change of [
    x=>x.rows.pop(),x=>x.previous.reverse(),x=>x.latest=x.rows[0].date,
    x=>x.rows[0].trend='</script>',x=>x.rows[1].signal='秘密金指',
    x=>x.rows[0].modelId='bad',x=>x.rows[0].plot=null,
    x=>x.rows[0].position=101,x=>x.previous[0].date='2026-02-30',
    x=>x.rows[0].up=-1,x=>x.rows[0].margin='unknown'
  ]){
    const bad=structuredClone(seed);change(bad);assert.throws(()=>validate(bad));
  }
});

test('no network, incomplete and regressing upstream cannot replace checked data',async()=>{
  const older=structuredClone(seed);
  for(const rows of [older.rows,older.previous]){
    rows.pop();rows.unshift({...rows[0],date:'2026-11-24'});
  }
  older.latest=older.rows.at(-1).date;
  assert.equal(validate(older).latest,'2026-12-21');
  for(const [previous,live,expected] of [
    [null,null,seed],[older,older,seed],[seed,older,seed],
    [version(3),seed,version(3)],[version(3),{...seed,rows:[]},version(3)]
  ]){
    const {data,notice}=await latest(site,mock(previous,live));
    assert.deepEqual(data,expected);assert(notice.includes(expected.latest));
  }
});

test('same-day correction allowed and no private fields inserted in HTML or JSON',async()=>{
  const current=version(3);
  current.rows.at(-1).margin=5.12;
  current.rows[0].privateExample=current.note='</script><img src="https://example.invalid/">';
  const files=await yangpuPages(site,mock(version(3),current));
  const html=files['yangpu/index.html'],raw=files['yangpu/last.json'];
  assert.deepEqual(JSON.parse(raw),validate(current));
  assert(html.includes('const data='+raw+';'));
  assert(!/example\.invalid|__YANG_DATA__|\.vercel\.app|<script\s+src=/i.test(html+raw));
  assert(html.includes("connect-src 'none'"));
  assert((await yangpuPages(site,mock(null,null)))['yangpu/index.html'].includes('保留 '+seed.latest+' 的已核快照'));
});
