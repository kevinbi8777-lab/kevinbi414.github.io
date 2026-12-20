// Only the shared sites' public responses go into the static release.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const root=fileURLToPath(new URL('./public/',import.meta.url));
const run=promisify(execFile);
const origin='https://kevin-market-radar.vercel.app';
const project='kevinbi414.github.io';
const base='/'+project+'/';
const owner='kevinbi8777-lab';
const site='https://'+owner+'.github.io'+base;
const projectPaths=html=>html.replace(/\b(href|src)="\/(?!\/)/g,(_,attr)=>attr+'="'+base);
async function get(path,bin=false){
 const {stdout}=await run('curl',['-fsS','--compressed','--retry','2','--connect-timeout','12','--max-time','60',origin+path],
  {encoding:'buffer',maxBuffer:18_000_000,windowsHide:true});
 assert(stdout.length>0);
 return bin?stdout:stdout.toString('utf8');
}
const json=async p=>JSON.parse(await get(p));
const serialize=x=>JSON.stringify(x).replaceAll('<','\\u003c');
const text=(s,t)=>{assert(s.includes(t),'Source format changed: '+t.slice(0,64));return s.indexOf(t)};
function section(s,from,to,replacement=''){
 const i=text(s,from),j=s.indexOf(to,i+from.length);assert(j>i,'Missing '+to);
 return s.slice(0,i)+replacement+s.slice(j);
}
const positive=x=>Number.isFinite(x)&&x>0;
export function check(e,r,last){
 assert(e.format==='marketValueYi'&&e.latestCount===25&&e.rosterCount===25&&e.checked&&e.status!=='cache-unavailable');
 assert(/^\d{4}-\d\d-\d\d$/.test(e.latest)&&e.rows.length>=50);
 const days=new Map();
 for(const [d,c,s,m,n] of e.rows){
  assert(d<=e.latest&&/^\d{6}$/.test(c)&&[s,m,n].every(positive));
  if(!days.has(d))days.set(d,new Set());
  const ids=days.get(d);assert(!ids.has(c));ids.add(c);
 }
 assert(days.has(e.latest)&&Array.from(days.values()).every(set=>set.size===25&&[...set].every(c=>days.get(e.latest).has(c))));
 const ids=Object.keys(r.meta);
 assert(r.shared&&r.checkedAt&&ids.length>=4200&&r.dates.length>=35&&r.dates.at(-1)===r.stamp.slice(0,10).replaceAll('-',''));
 assert(r.dates.every((v,i,a)=>/^\d{8}$/.test(v)&&(!i||v>a[i-1])));
 assert(ids.every(c=>/^\d{6}$/.test(c)&&r.change[c]?.length===r.dates.length-1&&r.last[c]?.length===2));
 assert(['000002.SH','399107.SZ','399102.SZ','000688.SH'].every(c=>r.idx[c]?.length===r.dates.length*2));
 assert(Array.isArray(r.events)&&Array.isArray(r.severe));
 const next={etf:e.latest,etfChecked:e.checked,radar:r.stamp,radarChecked:r.checkedAt,stocks:ids.length};
 if(last)assert(next.etf>=last.etf&&next.radar>=last.radar&&next.etfChecked>=last.etfChecked&&next.radarChecked>=last.radarChecked,'Data regressed, retaining prior live release');
 return next;
}
const reload="location.protocol==='file:'?location.reload():location.replace(location.pathname+'?v='+Date.now())";
const policy='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src \'self\' data: blob:; font-src data:; manifest-src \'self\'; base-uri \'none\'; form-action \'none\'; connect-src \'none\'">';
function secure(html){
 assert(!html.includes('type="password"'));
 assert(!/\bfetch\s*\(/.test(html),'Unexpected online dependency');
 assert(!html.includes('chatgpt.site'));
 return html.replace(/<head\b[^>]*>/i,m=>m+policy);
}
function makeEtf(html,e){
 text(html,'国家队 ETF 观察台');
 html=html.replace(/const initialPublic=.+?;\r?\n/,()=> 'const initialPublic='+serialize(e)+';\n');
 assert(html.includes('const initialPublic='+serialize(e)+';'));
 html=section(html,'<div class="controls"><label>个人 Tushare','<hr>');
 html=html.replaceAll('数据连接与 CSV 导入','CSV 导入').replace('以下个人行情连接和 CSV 导入仅供可选补充。','可另行导入 CSV。');
 html=section(html,'let netBusy=false','function showSnapshot(j)',"$('dataSetupLink').onclick=()=>$('dataSetup').open=true;\n$('pageRefresh').onclick=()=>window.location.reload();\n");
 html=section(html,'async function readPublishedOnce()','</script>',"$('intraday').onclick=()=>window.location.reload();\n");
 return secure(html.replaceAll('window.location.reload()',reload));
}
function makeRadar(page,s,r,notices){
 text(page,'异动查查');text(s,'function decodeRadar');
 page=section(page,'<section class="share" id="connect"','<footer class="credit">');
 page=section(page,'<button class="link" id="data-setup-link"','<div id="radar-app">','</div>\n');
 s=section(s,'async function reloadThemes(','function matchingStocks()', 'async function reloadThemes(){}\n');
 s=s.replace("online?act('refresh-themes','更新概念','link'):",'').replace('个股详情按需补充。','部分标签随后台更新。');
 s=section(s,"  const response=await fetch('/radar/latest'",'  if(job!==jobSerial', "  const data=decodeRadar(JSON.parse($('published-db').textContent));\n");
 s=section(s,'async function checkNewShared(', 'function installSnapshot(', "let jobSerial=0; const hasConnection=()=>false; function loadStatus(){$('no-shared-data').hidden=db.dates.length>0;}\n");
 s=s.replace('if(!recheck&&data.refreshDue)void checkNewShared(job);','');
 s=section(s,'async function request','function dueSlot(n)');
 s=section(s,'function showConnection()','function reloadPage()');
 s=s.replace("$('reload-direct').addEventListener('click',reloadPage);",'');
 s=section(s,'async function restoreOnOpen()', 'void readShared();\nvoid restoreOnOpen();').replace('void restoreOnOpen();','');
 s=section(s,"  const r=await fetch('/public-notices'",'}catch', '  const published='+serialize(notices)+'; if(!published?.list?.length)throw Error();draw(published);\n');
 s=s.slice(0,text(s,"(async()=>{\n const panel=document.getElementById('published-forecast')"));
 s=s.replaceAll('window.location.reload()',reload);
 assert(!s.includes('</script>'));
 const db='<script type="application/json" id="published-db">'+serialize({...r,refreshDue:false})+'</script>';
 page=page.replace('<script src="/app.js" defer></script>',()=>db+'<script>\n'+s+'\n</script>');
 assert(page.includes('id="published-db"'));
 return secure(page);
}
async function previous(){
 if(!process.env.GITHUB_ACTIONS)return null;
 assert.equal(process.env.GITHUB_REPOSITORY?.toLowerCase(),owner+'/'+project);
 const res=await fetch(site+'release.json?ts='+Date.now(),{redirect:'error',signal:AbortSignal.timeout(12000)});
 if(res.status===404)return null;
 assert.equal(res.status,200);return await res.json();
}
async function build(){
 const prior=await previous();
 // Ask the existing public backend to finish its staged update. Never expose its URL to visitors.
 const result=await json('/close-check');
 assert(Array.isArray(result)&&result.length===2&&result[0]?.coverage===25&&result[1]?.total>=4200);
 if(['retained','storage-missing'].includes(result[1]?.status)||result[0]?.status==='failed')throw Error('Update failed, keep previous release');
 const [home,etf,radar,app,e,r,notices]=await Promise.all([get('/'),get('/etf/'),get('/radar/'),get('/app.js'),json('/api/public-snapshot'),json('/radar/latest'),json('/public-notices').catch(()=>null)]);
 const current=check(e,r,prior);
 assert(current.etf>=result[0].latest&&current.radar>=result[1].asOf);
 if(result[1].checkedAt)assert(current.radarChecked>=result[1].checkedAt,'Snapshot write not yet visible');
 const pages={'index.html':projectPaths(home),'etf/index.html':projectPaths(makeEtf(etf,e)),'radar/index.html':projectPaths(makeRadar(radar,app,r,notices)),'release.json':JSON.stringify(current),'robots.txt':'User-agent: *\nDisallow: /\n'};
 for(const section of ['etf','radar']){
  const file=section+'/manifest.webmanifest';
  const manifest=await json('/'+file);
  for(const key of ['id','start_url','scope'])manifest[key]=base+section+'/';
  for(const icon of manifest.icons)icon.src=base+icon.src.replace(/^\/+/, '');
  pages[file]=JSON.stringify(manifest);
  assert(pages['index.html'].includes('href="'+base+section+'/"'));
  assert(pages[section+'/index.html'].includes('href="'+base+file+'"'));
 }
 for(const p of ['icon.svg','icon-192.png','icon-512.png','favicon.ico'])pages[p]=await get('/'+p,true);
 await mkdir(join(root,'etf'),{recursive:true});await mkdir(join(root,'radar'),{recursive:true});
 for(const [p,content] of Object.entries(pages))await writeFile(join(root,p),content);
 console.log(JSON.stringify(current));
}
if(process.argv[1]===fileURLToPath(import.meta.url))await build();
