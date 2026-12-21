import assert from 'node:assert/strict';

// The public page estimates each deviation window independently. The
// exchange event list itself stays intact for the historical records tab.
// Bits 1 and 2 mark 10- and 30-session deviations respectively.
export function deviationWindows(reason,period,dates,end){
 const text=String(reason||'').normalize('NFKC').replace(/[\s,]/g,'').replace(/[−–]/g,'-')
  .replaceAll('三十','30').replaceAll('十','10');
 if(/同向(?:交易)?(?:异常波动|异动)|[34三四]次(?:出现|[正负]向异动)/.test(text)&&!/偏离值累计达到/.test(text))return 0;
 const ten=/(?:^|\D)10个?(?:交易)?日/.test(text);
 const thirty=/(?:^|\D)30个?(?:交易)?日/.test(text);
 if(ten||thirty)return (ten?1:0)|(thirty?2:0);
 // Some feeds only supply the period and the observed percentage. A
 // span longer than ten sessions cannot belong to the short window.
 const begin=dates.indexOf(String(period||'').slice(0,10).replaceAll('-',''));
 if(begin>=0&&end-begin>=10)return 2;
 const m=/([+-]?\d+(?:\.\d+)?)%/.exec(text);
 if(m){
  const n=Math.abs(+m[1]),down=+m[1]<0||/跌幅偏离|下跌|负向/.test(text);
  if(n>=(down?70:200))return 2;
  if(n>=(down?50:100))return 1;
 }
 // With insufficient evidence keep the prior conservative cutoff.
 return 3;
}
export function resetStart(list,last,start,mask){
 const event=list.find(x=>x.k<last&&(x.windows&mask)!==0);
 return Math.max(start,(event?.k??-1)+1);
}
export function alignRadar(client){
 // Fail a changed upstream template at build time instead of silently
 // publishing the old calculation in just one of the views.
 function edit(from,to){
  assert.equal(client.split(from).length,2,'Unexpected radar template near '+from.slice(0,54));
  client=client.replace(from,()=>to);
 }
 edit('function universe(db){',deviationWindows.toString()+'\n'+resetStart.toString()+'\nfunction universe(db){');
 edit('a.sev.push({k,date,why,period})','a.sev.push({k,date,why,period,windows:deviationWindows(why,period,dates,k)})');
 // Leave the 3-day trigger and same-direction count unchanged.
 edit('const specs=[{w:10,h:1,first:severe},{w:30,h:2,first:severe},',
      'const specs=[{w:10,h:1,first:resetStart(sev,last,start,1)},{w:30,h:2,first:resetStart(sev,last,start,2)},');
 edit('db=next;model=result;all=result.all;loadStatus();render();',
      "db=next;model=result;all=result.all;\n if(changeCode){const top=alerts(db.live?'today':'next')[0];if(top)code=top.code;}\n loadStatus();render();");
 edit("达线涨幅（按分）</small></div></div>'+tagRow(a.code)+", "触发涨跌幅</small></div></div>'+(home?'':tagRow(a.code))+");
 edit("box(yuan(t.tick),'最低达线价')", "box(yuan(t.tick),'触发价格')");
 edit("触发规则 · '+rule(a,t)", "触发规则 · '+rule(a,t)+(!home?' · 触发价格 '+yuan(t.tick)+' 元':'')");
 edit("+'最低达线价</b>", "+'触发价格（估算）</b>");
 edit('达线涨幅（按分）　','触发涨跌幅　');
 edit('达线价按最小报价单位向上取整','触发价按分向上取整，10 日与 30 日分别测算');
 edit('依据普通及严重异动记录日期分别重算，同向次数按事件结束日估算。','分享版按小程序示例分开测算 10 日和 30 日偏离。已识别的 10 日严重异动只重算 10 日偏离，30 日记录只重算 30 日偏离。记录缺少窗口时参考披露区间和偏离幅度，无法区分时同时重算。普通异动另计，同向次数按事件结束日估算。预警只表示在假设条件下可能触及阈值，监管认定以交易所公告为准。');
 return client;
}
