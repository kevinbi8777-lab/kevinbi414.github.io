import assert from 'node:assert/strict';

// A single client is compiled for the three transports. No credentials or
// external quote requests are added to the access-controlled application.
const loaders={
 pages: String.raw`
 const url=new URL('https://kevin-radar-gate.netlify.app/quotes/radar');
 if(db.stamp && db.checkedAt){url.searchParams.set('stamp',db.stamp);url.searchParams.set('checked',db.checkedAt)}
 const response=await get(url.href);
 return response.status===204?null:await response.json();`,
 member:String.raw`
 const response=await get('/radar/?v='+Date.now());
 if(!response.headers.get('content-type')?.startsWith('text/html'))throw Error('access');
 const html=await response.text();
 const block=html.match(/id="published-db">([^<]+)<\/script>/);
 if(!block)throw Error('snapshot');
 return unpackMarket(JSON.parse(block[1]));`,
 direct:String.raw`
 const latest=async()=>await (await get('/radar/latest')).json();
 const first=await latest();
 if(!first.refreshDue)return first;
 try{
  const report=await (await get('/radar/refresh')).json();
  if(report.status==='ok'||report.status==='cached'||report.asOf>first.stamp){
   const next=await latest();
   if(next.stamp>first.stamp || (next.stamp===first.stamp && next.checkedAt>=first.checkedAt))return next;
  }
 }catch{}
 return first;`
};
const client=String.raw`
const quoteState={busy:false,last:0,result:'',count:0,chosen:false};
function quoteStatus(){
 if(!document.body||!$('state'))return;
 let line=$('quote-check');
 if(!line){
  line=document.createElement('div');line.id='quote-check';line.setAttribute('role','status');
  line.style.cssText='font-size:13px;line-height:1.65;margin:0 0 12px;display:flex;flex-wrap:wrap;gap:2px 12px;color:#595968';
  $('notice').before(line);
 }
 if(!db.stamp){line.textContent='';line.hidden=true;return}
 const now=Date.now(),t=hm(now),today=ymd(now),same=db.dates.at(-1)===today;
 const age=Math.round((now-Date.parse(db.stamp.replace(' ','T')+':00+08:00'))/60000);
 const paused=t>'11:30'&&t<'13:00'&&db.stamp.endsWith('11:30');
 const waiting=tradingDay(today)&&t>='09:31'&&!same;
 const late=db.live&&same&&!paused&&age>=5;
 const flag=waiting?'等待当日行情':late?(t>='15:00'?'收盘行情待核':'行情延迟约 '+age+' 分钟'):db.live?'盘中快照':db.provisional?'收盘初值':'收盘快照';
 const result=quoteState.busy?'正在核对…':quoteState.result;
 $('state').textContent=flag+'　'+db.stamp;
 line.hidden=false;
 line.innerHTML='<strong style="color:'+(waiting||late||service.error?'#945211':'#242430')+'">'+flag+' · '+esc(db.stamp)+'</strong>'+
   (result?'<span>'+esc(result)+'</span>':'')+(db.eventDate?'<span>异动记录截至 '+esc(date(db.eventDate))+'</span>':'');
}
function quoteButtons(busy){
 const b=$('page-reload');if(!b)return;
 b.disabled=busy;b.textContent=busy?'更新中':'刷新';b.dataset.refreshCount=String(quoteState.count);
 for(const x of document.querySelectorAll('[data-act="refresh"]'))x.disabled=busy;
}
function verifiedQuote(raw){
 const dates=raw?.dates,n=dates?.length,ids=Object.keys(raw?.meta||{});
 if(raw?.shared!==true||!Array.isArray(dates)||n<35||n>40||ids.length<4200||ids.length>8000||
   !dates.every((d,i)=>/^\d{8}$/.test(d)&&(!i||d>dates[i-1]))||
   !/^20\d\d-\d\d-\d\d \d\d:\d\d$/.test(raw.stamp)||!/^20\d\d-\d\d-\d\d \d\d:\d\d:\d\d$/.test(raw.checkedAt)||
   raw.stamp.slice(0,10)!==nice(dates.at(-1))||raw.stamp.slice(-5)>'15:00'||raw.live!==(raw.stamp.slice(-5)<'15:00')||
   ![raw.stamp,raw.checkedAt].every(s=>Date.parse(s.replace(' ','T')+'+08:00')<=Date.now()+120000)||
   !Object.keys(BENCH).every(k=>raw.idx?.[k]?.length===n*2&&raw.idx[k].every(x=>Number.isFinite(x)&&x>0))||
   !['events','severe','hot','notice'].every(k=>Array.isArray(raw[k]))||!/^\d{8}$/.test(raw.eventDate)||raw.eventDate>dates.at(-1))throw Error('incomplete');
 let active=0;
 for(const c of ids){
  const prices=raw.last[c],h=raw.change[c];
  if(!/^\d{6}$/.test(c)||!Array.isArray(raw.meta[c])||!Array.isArray(prices)||prices.length!==2||
     !prices.every(x=>Number.isSafeInteger(x)&&x>=0)||!Array.isArray(h)||h.length!==n-1||!h.every(Number.isFinite))throw Error('series');
  if(prices[0]>0&&prices[1]>0)active++;
 }
 if(active<Math.max(4200,ids.length*.94))throw Error('coverage');
 return raw;
}
async function readQuote(signal){
 async function get(url){
  const response=await fetch(url,{cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',credentials:'__CREDENTIALS__',signal});
  if(!response.ok)throw Error('unavailable');
  return response;
 }
 __LOADER__
}
function switchQuotes(raw){
 const next=decodeRadar(raw);
 const keep=quoteState.chosen||document.body.classList.contains('showstock')||!!query;
 const focused=document.activeElement,focusId=focused?.id;
 const editing=['simPrice','simIndex','search'].includes(focusId);
 const pos=focusId==='search'?[focused.selectionStart,focused.selectionEnd]:null;
 const custom={};
 for(const id of ['simPrice','simIndex']){
   const input=$(id);if(input && (input.defaultValue!==input.value||focusId===id))custom[id]=input.value;
 }
 const old={db,all,model,code};
 try{
  for(const [c,tags] of Object.entries(next.tags||{})){
   if(next.meta[c]&&Array.isArray(tags)&&tags.length&&!namesFor(c).length)
    mergeConcept(c,{provider:'同花顺',date:next.tagDate,names:tags});
  }
  installSnapshot(next,!keep||!next.meta[code]);
  if(code===old.code&&Object.keys(custom).length&&$('simPrice')&&$('simIndex')){
   for(const [id,value] of Object.entries(custom))$(id).value=value;
   simulate();
  }
  if(editing&&$(focusId)){
   $(focusId).focus({preventScroll:true});
   if(pos)$(focusId).setSelectionRange(...pos);
  }
 }catch(error){
  db=old.db;all=old.all;model=old.model;code=old.code;render();throw error;
 }
}
async function syncQuote(manual=false){
 if(hasConnection()){__PERSONAL__ return}
 if(quoteState.busy||!document.body||!$('page-reload'))return;
 const job=jobSerial;
 quoteState.busy=true;quoteState.last=Date.now();quoteButtons(true);quoteStatus();
 const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),24000);
 try{
  const data=await readQuote(ctl.signal);
  if(job!==jobSerial||hasConnection()||!document.body||!$('state'))return;
  let changed=false;
  if(data){
   verifiedQuote(data);
   if(db.stamp&&(data.stamp<db.stamp||data.checkedAt<db.checkedAt||data.eventDate<db.eventDate||
      (data.stamp===db.stamp&&!db.provisional&&data.provisional)))throw Error('older snapshot');
   changed=data.stamp!==db.stamp||data.checkedAt!==db.checkedAt||data.eventDate!==db.eventDate||data.provisional!==db.provisional;
   if(changed)switchQuotes(data);
  }else if(!db.stamp)throw Error('no data');
  service={};
  const failed=data?.refreshDue||data?.notice?.some(x=>/本次更新未通过|新一轮行情尚未核准|本次未取得更新/.test(x));
  quoteState.result=(failed?'沿用已核行情':changed?'已更新':'暂无新行情')+' · '+CLOCK(Date.now()).slice(11,19)+' 检查';
 }catch{
  if(job!==jobSerial||hasConnection())return;
  service={error:db.stamp?'暂未取得更新，保留已核行情。请稍后再试。':'行情暂未取得，请稍后刷新。'};
  quoteState.result='刷新失败 · '+CLOCK(Date.now()).slice(11,19);
 }finally{
  clearTimeout(timer);quoteState.busy=false;quoteState.count++;
  if(document.body&&$('state')&&!hasConnection()){
   quoteButtons(false);status();
   if(manual)toast(quoteState.result);
  }
 }
}
function reloadPage(){void syncQuote(true)}
function quoteSchedule(resume=false){
 if(document.hidden||hasConnection()||!document.body||!$('state'))return;
 const now=Date.now(),t=hm(now),today=ymd(now),age=now-quoteState.last;
 const traded=tradingDay(today),inSession=t>='09:30'&&t<='11:32'||t>='13:00'&&t<='15:02';
 const closeDue=t>='15:00'&&t<='19:30'&&(!db.stamp||db.live||db.dates.at(-1)!==today);
 const disclosures=t>='15:05'&&t<='21:30'&&db.eventDate<today;
 quoteStatus();
 if(resume&&age>=30000||traded&&((inSession||closeDue)&&age>=119000||disclosures&&age>=900000))void syncQuote();
}
document.addEventListener('click',e=>{
 if(e.target.closest('[data-act^="stock:"]'))quoteState.chosen=true;
},true);
document.addEventListener('input',e=>{
 if(['simPrice','simIndex'].includes(e.target.id))quoteState.chosen=true;
});
setInterval(quoteSchedule,15000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)quoteSchedule(true)});
window.addEventListener('pageshow',e=>{if(e.persisted)quoteSchedule(true)});
window.addEventListener('online',()=>{if(!document.hidden)void syncQuote()});
`;
export function enhanceQuotes(source,mode){
 assert(Object.hasOwn(loaders,mode));
 if(source.includes('function quoteSchedule('))return source;
 const embedded=mode!=='direct';
 const code=client.replace('__LOADER__',()=>loaders[mode])
  .replace('__CREDENTIALS__',mode==='member'?'same-origin':'omit')
  .replace('__PERSONAL__',embedded?'':"if(manual)await reloadOnline(false);");
 source=source.replaceAll('\r','');
 if(mode==='direct')source=source.replace('void readShared();\nvoid restoreOnOpen();','void syncQuote();\nvoid restoreOnOpen();');
 const start=source.indexOf('function reloadPage(){'),end=source.indexOf("$('page-reload').addEventListener",start);
 assert(start>0&&end>start);
 let out=source.slice(0,start)+code+source.slice(end);
 out=out.replace(/ const info=\$\('quote-check'\);[\s\S]*?(?= \$\('notice'\)\.innerHTML=)/,'')
   .replace(" $('notice').innerHTML=[service.error", " quoteStatus();\n $('notice').innerHTML=[service.error")
   .replace(/停留在页面不会自动更新；点击「刷新」重新加载整个页面。/g,
    '交易时段页面在前台约每 2 分钟核对一次，点击「刷新」可立即检查。行情时间以报价为准，盘后异动记录单独核对。')
   .replace('loadStatus();render();\nvoid readShared();', 'loadStatus();render();\n'+(embedded?'void readShared();\n':'')+(mode==='member'?'quoteState.last=Date.now();quoteState.result="行情核对 "+(db.checkedAt||"");quoteStatus();':'void syncQuote();'));
 assert(out.includes('quoteStatus();\n $(\'notice\')')&&out.includes(mode==='direct'?'void syncQuote();\nvoid restoreOnOpen();':mode==='member'?'quoteState.result="行情核对 "':'loadStatus();render();\n'+(embedded?'void readShared();\n':'')+'void syncQuote();'));
 return out;
}
