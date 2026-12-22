import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {seriesStats,signalMetrics,minuteLabel,checkActivity} from './market-metrics.mjs';
const source=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const ratios=JSON.parse(source('anchor-ratios.json'));
for(const entries of Object.values(ratios))for(const r of Object.values(entries)){
 assert(r.shares>0&&r.total>=r.shares&&Math.abs(r.ratio-r.shares/r.total*100)<1e-6);
 assert(/^https:\/\//.test(r.url));
}
const ui=source('dashboard.html');
const [panels,code]=ui.split('<!-- DASHBOARD JS -->');
const script=[seriesStats,minuteLabel,checkActivity,signalMetrics].map(f=>f.toString()).join('\n')+
 '\nconst ownership='+JSON.stringify(ratios).replaceAll('<','\\u003c')+';\n'+code;
export function enhanceEtf(input){
 let html=input.replace(/\r\n/g,'\n');
 function sub(a,b){
  assert(html.includes(a),'Missing ETF hook '+a.substring(0,66));
  html=html.replace(a,()=>b);
 }
 function cut(a,b,replacement=''){
  const i=html.indexOf(a),j=html.indexOf(b,i+a.length);
  assert(i>=0&&j>i,'Missing ETF section '+a);
  const part=html.slice(i,j);html=html.slice(0,i)+replacement+html.slice(j);
  return part;
 }
 const july=cut('<section class="card" id="july"','<div class="split"><section class="card"><div class="sect"><h2>逐日净申购');
 const audit=cut('<section class="card"><div class="sect"><div><h2>交易日盘后校验','<section class="card"><div class="sect"><div><h2>ETF 持仓');
 const sourceInfo=cut('<section class="card"><details><summary>数据来源与计算口径','<footer>');
 const video=cut('<details id="pulseGaps"','<div class="sect pulseTools">');
 const oldDetails=cut('<div class="split"><section class="card" id="detail"','<footer>');
 const legacy=oldDetails.slice(oldDetails.indexOf('<section class="card"><div class="sect"><h2>盘中成交信号'),oldDetails.lastIndexOf('</section>')+10);
 const stats='<div id="stats" class="stats"></div>';
 cut('<p class="muted"><a href="#dataSetup"',stats,'<p id="publicSnapshotState" class="muted"></p>');
 sub(stats,stats+'<section id="inspectDays" class="card" hidden></section>');
 sub('<div class="note"><strong>公开数据看不到国家队账户的逐日持仓。</strong> ETF 份额增减反映所有投资者合计的净申赎，盘中放量也不能识别买家。两类信号不加到披露持仓上。</div>',
 '<div class="note">份额变化反映全市场净申赎。盘中放量无法识别买方，模拟结果不代表国家队实际持仓。</div>');
 sub('<button class="primary" id="refresh">刷新整页</button>','<a href="#holdings">持仓与增减 ↓</a><a href="#signals">盘中信号 ↓</a>');
 cut("$('refresh').onclick=", "$('intraday').onclick=");
 sub('口径与上方默认柱图一致。','按净申赎从大到小排列。');
 sub('<div id="groups"','<div class="groupAxis"><span>净赎回</span><span>0</span><span>净申购</span></div><div id="groups"');
 sub('<section class="card"><div class="sect"><div><h2>ETF 持仓','<section id="holdings" class="card"><div class="sect"><div><h2>ETF 持仓');
 sub('<option value="total">场内市值估算</option>','<option value="total">场内市值估算</option><option value="streak">连续净申购天数</option>');
 sub('<div class="tbl"><table><thead><tr><th>ETF（点击看逐日明细）</th><th>指数</th><th>场内市值估算<br>亿元</th><th>净申赎折算金额<br>亿元</th><th>汇金披露持仓估值<br>亿元</th>',
 '<p class="muted">场内市值按所选日收盘价计算。汇金持仓按报告期末净值估算，占比按同期基金总份额计算，不能直接与今天的市值比较。</p><div class="tbl" tabindex="0" role="region" aria-label="ETF 持仓及申赎"><table><thead><tr><th>ETF / 指数</th><th>当日净申赎<br>亿元</th><th>连续净申购<br>交易日</th><th>场内市值估算<br>亿元 · 所选日</th><th>汇金历史估值<br>亿元 · 报告期末</th><th>汇金历史占比<br>占期末总份额</th>');
 sub('<div class="sect" id="pnTools">','<details class="holdFold"><summary>逐只 ETF 盈亏与权重</summary><div class="sect" id="pnTools">');
 sub('<details class="muted" id="pnExplain">','</details><details class="muted" id="pnExplain">');
 sub('<div class="sect pulseTools">','<div class="videoJump"><a href="#pulseCompare" id="videoJump">查看视频对照</a></div><div class="sect pulseTools">');
 sub('<div class="sect pulseTools">\n   <h3 id="pulseEventTitle">','<details class="holdFold"><summary>逐笔脉冲与导出</summary><div class="sect pulseTools">\n   <h3 id="pulseEventTitle">');
 sub('<p class="muted" id="pulseEventNote"></p>','<p class="muted" id="pulseEventNote"></p></details>');
 sub('<footer>',panels.replace('<!-- FIVE -->',()=>legacy)+july+
  '<details class="card" id="reviewData"><summary>校验详情与数据管理</summary><p class="muted">盘后校验、视频对照、数据来源及 <a href="#dataSetup" id="dataSetupLink">CSV 导入</a></p>'+
  audit+video+sourceInfo+'</details><footer>');
 sub(" $('barhint').textContent=", " if($('bars').clientWidth<$('bars').scrollWidth)$('bars').scrollLeft=$('bars').scrollWidth;\n $('barhint').textContent=");
 sub('const renderPulse=(()=>{',script+'\nconst renderPulse=(()=>{');
 sub("if(Math.abs(now-prev)/prev>.35)return {n:null,why:'份额大变动待核'};","if(Math.abs(now-prev)/prev>.35)return {n:now-prev,flag:true,why:'份额变动超过 35%，待核'};");
 sub("const diffs=days.filter(d=>d<=current).slice(-20).map(d=>state(d,fs,'nav').net);","dashboard.prepare(fs);");
 cut(' const full=diffs.filter',' renderBars(fs);',` $('stats').innerHTML=record('汇金历史披露持仓估值',fmt(anch),historyNote)+record('场内市值估算',fmt(market.length===fs.length&&fs.length?sum(market):null),'亿元 · 收盘价折算 · '+market.length+'/'+fs.length+' 只')+record('当日净申赎折算金额',signed(st.net),'亿元 · 净值折算 · '+st.count+'/'+st.n+' 只'+(fs.some(f=>delta(current,f[0]).flag)?' · 含待核项':''),color(st.net))+dashboard.kpi();
 dashboard.bindDays();
`);
 cut('function renderGroups(fs){','function match(f)',"function renderGroups(fs){dashboard.groups(fs)}\n");
 cut('function renderRows(fs){','function detailCode()', "function renderRows(fs){dashboard.table(fs)}\n");
 cut('function renderDetail(){','function minuteChart(', "function renderDetail(){dashboard.detail()}\n");
 sub('const pass=st.count===st.n', 'const warn=fs.some(f=>delta(current,f[0]).flag);const pass=st.count===st.n');
 sub("pass?'盘后数据已校验'", "pass?(warn?'加总一致 · 大幅变动待核':'盘后数据已校验')");
 sub("const data=x.net==null?", "const flagged=fs.some(f=>delta(d,f[0]).flag);const data=x.net==null?");
 sub("esc(label)+'</title><rect", "esc(label+(flagged?' · 大幅变动待核':''))+'</title><rect");
 sub("'+data+((i%", "'+data+(flagged?'<circle cx=\"'+cx+'\" cy=\"218\" r=\"4.5\" fill=\"#b38732\"/>':'')+((i%");
 sub("覆盖不足</span></div><div id=\"bars\">",'覆盖不足</span><span style="--c:#b38732">大幅变动待核</span></div><div id="bars">');
 sub("绝对变动超过前一日 35% 的记录标为待核，先排查拆并份额。","变动幅度超过 35% 的记录按原始份额纳入并标黄，需排查拆并份额等因素。");
 sub("'historical_disclosure_status'","'historical_disclosure_status','reported_huijin_pct','net_subscription_streak_days'");
 sub("'暂无可用披露，不代表持仓为零']);","'暂无可用披露，不代表持仓为零',dashboard.ratio(f[0],h)?.ratio,dashboard.stats([f],d).streak]);");
 sub("$('intraday').onclick=()=>window.location.reload();","$('intraday').onclick=()=>{dashboard.remember();window.location.reload()};dashboard.restore();");
 sub('<footer>', '<style>'+source('dashboard.css')+'</style><footer>');
 return html;
}
