import {interimPanel} from './interim.mjs';
import {enhanceEtf} from './dashboard.mjs';
// Only the shared sites' public responses go into the static release.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {withFlow} from './flows.mjs';
import {addProfit} from './profit.mjs';
import {addPulse} from './pulse.mjs';
import {enhanceQuotes} from './radar-refresh.mjs';
import {alignRadar} from './radar-windows.mjs';
import {yangpuPages} from './yangpu.mjs';
const root=fileURLToPath(new URL('./public/',import.meta.url));
const run=promisify(execFile);
const origin='https://kevin-market-radar.vercel.app';
const project='kevinbi414.github.io';
const base='/'+project+'/';
const owner='kevinbi8777-lab';
const site='https://'+owner+'.github.io'+base;
const projectPaths=html=>html.replace(/\b(href|src)="\/(?!\/)/g,(_,attr)=>attr+'="'+base);
async function get(path,bin=false){
 const refresh=path==='/close-check';
 const {stdout}=await run('curl',['-fsS','--compressed','--retry',refresh?'0':'2','--connect-timeout','12','--max-time',refresh?'128':'60',origin+path],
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
function secure(html,allowPulse=false,radar=false){
 assert(!html.includes('type="password"'));
 const requests=html.match(/\bfetch\s*\(/g)||[];
 assert.equal(requests.length,allowPulse?2:radar?1:0,'Unexpected online dependency');
 assert(!html.includes('chatgpt.site'));
 if(allowPulse)assert(html.includes("fetch('../release.json?v='+Date.now()"),'Expected the fixed settlement refresh endpoint');
 if(radar)assert(html.includes("new URL('https://kevin-radar-gate.netlify.app/quotes/radar')") && !allowPulse);
 const csp=radar?policy.replace("connect-src 'none'","connect-src https://kevin-radar-gate.netlify.app/quotes/radar"):allowPulse?policy.replace("connect-src 'none'", "connect-src 'self' https://kevin-etf-pulse.vercel.app/api/pulse https://kevin-etf-pulse.vercel.app/api/minute https://kevin-radar-gate.netlify.app/quotes/etf-minute"):policy;
 return html.replace(/<head\b[^>]*>/i,m=>m+csp);
}
function makeEtf(html,e){
 text(html,'国家队 ETF 观察台');
 html=html.replace(/const initialPublic=.+?;\r?\n/,()=> 'const initialPublic='+serialize(e)+';\n');
 assert(html.includes('const initialPublic='+serialize(e)+';'));
 html=section(html,'<div class="controls"><label>个人 Tushare','<hr>');
 html=html.replaceAll('数据连接与 CSV 导入','CSV 导入').replace('以下个人行情连接和 CSV 导入仅供可选补充。','可另行导入 CSV。');
 html=section(html,'let netBusy=false','function showSnapshot(j)',"$('dataSetupLink').onclick=()=>$('dataSetup').open=true;\n$('pageRefresh').onclick=()=>window.location.reload();\n");
 html=section(html,'async function readPublishedOnce()','</script>',"$('intraday').onclick=()=>window.location.reload();\n");
 // Only the ETF view may load the derived same-origin archive and the fixed
 // live pulse endpoint. Reject any other newly introduced network code.
 const etfReload=reload.replace('Date.now()', "Date.now()+(location.hash.startsWith('#pulse')?location.hash:'')");
 return secure(enhanceEtf(html).replace('<div id="stats"',()=>interimPanel(e)+'<div id="stats"').replaceAll('window.location.reload()',etfReload),true);
}
// Daily returns commonly come from two integer prices. Store a small price
// difference only when decoding it yields exactly the same JavaScript number.
// Retain every exception literally, including suspension and corporate actions.
function unpackMarket(db){
 for(const [code,history] of Object.entries(db.change)){
  let close=db.last[code][1];
  for(let j=history.length-1;j>=0;j--){
   const v=history[j];
   if(Array.isArray(v)){
    history[j]=v[0];
    const prior=Math.round(close/Math.abs(v[0]));
    if(Number.isSafeInteger(prior)&&prior>0)close=prior;
   }else{
    const prior=close+v;
    history[j]=close/prior;
    close=prior;
   }
  }
 }
 return db;
}
function packMarket(r){
 const compact=structuredClone(r);
 for(const [code,history] of Object.entries(compact.change)){
  let close=compact.last[code][1];
  for(let j=history.length-1;j>=0;j--){
   const value=history[j],prior=Math.round(close/Math.abs(value));
   const ok=Number.isSafeInteger(prior)&&prior>0;
   history[j]=ok&&Number.isSafeInteger(close)&&close>0&&close/prior===value?prior-close:[value];
   if(ok)close=prior;
  }
 }
 const encoded=serialize(compact);
 assert.deepStrictEqual(unpackMarket(JSON.parse(encoded)),r,'Round-trip mismatch');
 return encoded;
}
export function makeRadar(page,s,r,notices){
 text(page,'异动查查');text(s,'function decodeRadar');
 page=section(page,'<section class="share" id="connect"','<footer class="credit">');
 page=section(page,'<button class="link" id="data-setup-link"','<div id="radar-app">','</div>\n');
 s=section(s,'async function reloadThemes(','function matchingStocks()', 'async function reloadThemes(){}\n');
 s=s.replace("online?act('refresh-themes','更新概念','link'):",'').replace('个股详情按需补充。','部分标签随后台更新。');
 s=section(s,"  const response=await fetch('/radar/latest'",'  if(job!==jobSerial', "  const data=decodeRadar(unpackMarket(JSON.parse($('published-db').textContent)));\n");
 s=section(s,'async function checkNewShared(', 'function installSnapshot(', "let jobSerial=0; const hasConnection=()=>false; function loadStatus(){$('no-shared-data').hidden=db.dates.length>0;}\n");
 s=s.replace('if(!recheck&&data.refreshDue)void checkNewShared(job);','');
 s=section(s,'async function request','function dueSlot(n)');
 s=section(s,'function showConnection()','function reloadPage()');
 s=s.replace("$('reload-direct').addEventListener('click',reloadPage);",'');
 s=section(s,'async function restoreOnOpen()', 'void readShared();\nvoid restoreOnOpen();').replace('void restoreOnOpen();','');
 s=section(s,"  const r=await fetch('/public-notices'",'}catch', '  const published='+serialize(notices)+'; if(!published?.list?.length)throw Error();draw(published);\n');
 s=s.slice(0,text(s,"(async()=>{\n const panel=document.getElementById('published-forecast')"));
 s=enhanceQuotes(alignRadar(s),'pages');
 s=s.replaceAll('window.location.reload()',reload);
 assert(!s.includes('</script>'));
 const db='<script type="application/json" id="published-db">'+packMarket({...r,refreshDue:false})+'</script>';
 page=page.replace('<script src="/app.js" defer></script>',()=>db+'<script>\n'+unpackMarket.toString()+'\n'+s+'\n</script>');
 assert(page.includes('id="published-db"'));
 return secure(page,false,true);
}
async function previous(){
 if(process.env.GITHUB_ACTIONS)assert.equal(process.env.GITHUB_REPOSITORY?.toLowerCase(),owner+'/'+project);
 else if(!process.argv.includes('--read-only'))return null;
 const {stdout}=await run('curl',['-sS','--compressed','--retry','2','--connect-timeout','10','--max-time','25','-w','%{http_code}',site+'release.json?ts='+Date.now()],{windowsHide:true});
 if(stdout.endsWith('404'))return null;
 assert(stdout.endsWith('200'),'Cannot validate previous release');
 return JSON.parse(stdout.slice(0,-3));
}
async function build(){
 const prior=await previous();
 const yangpu=yangpuPages(site);
 // Ask the existing public backend to finish its staged update. Never expose its URL to visitors.
 const result=!process.env.GITHUB_ACTIONS&&process.argv.includes('--read-only')?null:await json('/close-check').catch(()=>{
  console.warn('Update request timed out. Verify the last committed snapshot for each page.');
  return null;
 });
 const [home,etf,radar,app,e,r,notices]=await Promise.all([get('/'),get('/etf/'),get('/radar/'),get('/app.js?format=source'),json('/api/public-snapshot'),json('/radar/latest'),json('/public-notices').catch(()=>null)]);
 const current=check(e,r,prior);
 if(result?.[0]?.latest)assert(current.etf>=result[0].latest);
 if(result?.[1]?.asOf)assert(current.radar>=result[1].asOf);
 if(result?.[1]?.checkedAt)assert(current.radarChecked>=result[1].checkedAt,'Snapshot write not yet visible');
 if(!result?.[0]?.latest||result[0].busy||result[0].more||result[0].status==='incomplete'){
  e.status='incomplete';
 }
 if(!result?.[1]?.total||['retained','storage-missing','busy'].includes(result[1].status)){
  r.notice=['本次重新取数未完成，保留最近通过校验的行情。',...(r.notice||[])];
 }
 const flow=await withFlow(etf,e,r,prior,site,current);
 const profit=await addProfit(flow,e,prior,site,current);
 const pulse=await addPulse(profit,prior,site,current);
 const pages={'index.html':projectPaths(home),'etf/index.html':projectPaths(makeEtf(pulse.html,e)),'etf/flows.json':flow.raw,'etf/nav.json':profit.raw,'etf/pulse.json':pulse.raw,'radar/index.html':projectPaths(makeRadar(radar,app,r,notices)),'release.json':JSON.stringify(current),'robots.txt':'User-agent: *\nDisallow: /\n'};
 pages['etf/pulse-live.json']=pulse.current;
 pages['etf/minute.json']=pulse.full.raw;
 pages['etf/minute-live.json']=pulse.full.current;
 pages['check/index.html']=await readFile(new URL('./check.html',import.meta.url),'utf8');
 for(const section of ['etf','radar']){
  const key=section+'/index.html';
  const label=section==='etf'?'国家队ETF观察台':'异动查查';
  const touch='icons/'+section+'-180.png';
  pages[touch]=await readFile(new URL('./'+touch,import.meta.url));
  const appMeta='<link rel="apple-touch-icon" sizes="180x180" href="'+base+touch+'">'+
    '<meta name="apple-mobile-web-app-title" content="'+label+'">'+
    '<meta name="apple-mobile-web-app-capable" content="yes">'+
    '<meta name="mobile-web-app-capable" content="yes">';
  pages[key]=pages[key].replace(/<link rel="apple-touch-icon"[^>]*>/gi,'').replace('</head>',appMeta+'</head>');
  assert(pages[key].includes(appMeta));
  const checked=section==='etf'?current.etfChecked:current.radarChecked;
  pages[key]=pages[key].replace(/<head\b[^>]*>/i,tag=>tag+'<meta name="market-checked" content="'+String(checked).replace(/[^0-9 :-]/g,'')+'">');
  assert(pages[key].includes('name="market-checked"'));
  const file=section+'/manifest.webmanifest';
  const manifest=await json('/'+file);
  manifest.short_name=label;
  manifest.display='standalone';
  for(const key of ['id','start_url','scope'])manifest[key]=base+section+'/';
  for(const icon of manifest.icons)icon.src=base+icon.src.replace(/^\/+/, '');
  if(section==='etf')for(const size of [192,512]){
   const path='icons/etf-'+size+'.png';
   pages[path]=await readFile(new URL('./'+path,import.meta.url));
   manifest.icons.push({src:base+path,sizes:size+'x'+size,type:'image/png',purpose:'any'});
  }
  pages[file]=JSON.stringify(manifest);
  assert(pages['index.html'].includes('href="'+base+section+'/"'));
  assert(pages[section+'/index.html'].includes('href="'+base+file+'"'));
 }
 for(const p of ['icon.svg','icon-192.png','icon-512.png','favicon.ico'])pages[p]=await get('/'+p,true);
 Object.assign(pages,await yangpu);
 for(const folder of ['etf','radar','check','icons','yangpu'])await mkdir(join(root,folder),{recursive:true});
 for(const [p,content] of Object.entries(pages))await writeFile(join(root,p),content);
 console.log(JSON.stringify(current));
}
if(process.argv[1]===fileURLToPath(import.meta.url))await build();
