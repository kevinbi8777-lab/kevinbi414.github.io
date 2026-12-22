// A sensitivity scenario, never a claim about the identity of ETF holders.
// Each day's redemption limit is shared across that fund's minute pulses.
export function saleEvidence(book,flows,seed,partial=false){
 const rows=new Map(flows.rows.map(r=>[r[0],r])),flag=new Set(flows.large.map(([d,c])=>d+c));
 const result={};
 for(const day of book.days){
  const d=day.date,raw=seed[d]??day.pressure??(!day.events.length?[]:null);
  const row=rows.get(d);
  if(!day.byNav||!row||!Array.isArray(raw)||raw.length!==day.events.length)continue;
  const evidence=day.events.map((e,i)=>{
   const [c,from,end,n,q,value,unknown]=raw[i];
   const nav=day.close[book.codes.indexOf(c)],column=flows.codes.indexOf(c)+1;
   if(c!==e.code||e.from!==from||e.time!==end||!column||(!Number.isSafeInteger(row[column])&&!(partial&&row[column]===null))||
      !Number.isSafeInteger(n)||!Number.isSafeInteger(unknown)||unknown<0||n<0||n+unknown>e.bars||
      !Number.isFinite(q)||!Number.isFinite(value)||q<0||value<0||!Number.isFinite(nav)||nav<=0||
      (n===0?(q!==0||value!==0):!(q>0&&value>0)))throw Error('Inconsistent pulse evidence '+d);
   return {code:c,from,end,n,q,value,unknown,net:row[column]===null?null:row[column]/100,flag:flag.has(d+c)};
  });
  result[d]=evidence;
 }
 return result;
}

export function rotationResult(book,roster,until,participation=1){
 if(!(participation>=0&&participation<=1))throw Error('Invalid participation');
 const days=book.days.filter(d=>d.date<=until);
 if(!days.length||!roster.length)return null;
 const cells=roster.map(([code,name,group])=>({code,name,group,idx:book.codes.indexOf(code),through:null,
  qty:0,basis:0,cost:0,realized:0,unrealized:0,sales:0,sold:0,pnl:0,cash:0,rate:null,count:0,avg:null}));
 const byCode=new Map(cells.map(c=>[c.code,c]));
 const div=new Map(book.dividends.map(([d,c,v])=>[d+c,v/10000]));
 const curve=[],events=[],trades=[],partial=[],pending=[],daily=[];
 let cost,pnl,cash,rate,realized,unrealized,sales,basis,through=null,excluded=0,unknown=0;
 for(const day of days){
  const supplement=!day.byNav&&book.interim?.date===day.date&&day.marketChecked?book.interim:null;
  const evidence=supplement?supplement.evidence:day.byNav&&book.salesByDay?.[day.date];
  const ready=Array.isArray(evidence)&&evidence.length===day.events.length;
  const covered=supplement?cells.filter(c=>supplement.covered.includes(c.code)).length:cells.length;
  const incomplete=ready&&supplement&&covered<cells.length;
  if(!ready)pending.push(day.date);
  else if(incomplete)partial.push(day.date+' 已核 '+covered+'/'+cells.length+' 只');
  else through=day.date;
  const available=new Map();
  for(const c of cells){
   if(ready&&(!supplement||supplement.covered.includes(c.code)))c.through=day.date;
   c.cash+=c.qty*(div.get(day.date+c.code)||0);
   available.set(c.code,c.qty);
  }
  // Fix one participation factor per ETF/day. The sum of simulated sales
  // cannot exceed previous holdings, net redemptions or candidate volume.
  const limit=new Map();
  const pulse=day.events.map((e,i)=>{
   const c=byCode.get(e.code);
   if(!c)return null;
   const x=ready?evidence[i]:null;
   if(x&&(x.code!==e.code||x.from!==e.from||x.end!==e.time))throw Error('Unaligned sale inputs');
   let qty=0;
   if(x&&x.net<0){
    if(x.flag)excluded++;
    else{
     unknown+=x.unknown;
     qty=Math.min(x.q,e.qty);
     const s=limit.get(e.code)||{cap:Math.min(available.get(e.code),-x.net/(supplement?supplement.nav:day.close)[c.idx]),total:0};
     s.total+=qty;limit.set(e.code,s);
    }
   }
   return {e,c,x,qty};
  }).filter(Boolean);
  let soldToday=0,boughtToday=0;
  for(const {e,c,x,qty} of pulse){
   const bound=limit.get(e.code);
   const sell=qty?Math.min(c.qty,qty*Math.min(1,bound.cap/bound.total)*participation):0;
   let revenue=0,profit=0;
   if(sell>0){
    revenue=sell*x.value/x.q;
    const avg=c.basis/c.qty;
    profit=revenue-avg*sell;
    c.sold+=sell;c.sales+=revenue;c.realized+=profit;
    c.qty-=sell;c.basis=c.qty*avg;
    soldToday+=revenue;
   }
   // Reclassify part of the original signal, never book it twice.
   const bought=e.qty-sell,spend=e.cost*(bought/e.qty);
   c.qty+=bought;c.basis+=spend;c.cost+=spend;c.count++;
   boughtToday+=spend;
   c.avg=c.qty>0?c.basis/c.qty:null;
   const entry={...e,qty:bought,cost:spend,date:day.date,name:c.name,group:c.group,
    buy:bought?e.cost/e.qty:null,avg:c.avg,sell,revenue,profit,net:x?.net,flag:x?.flag,
    sellPrice:sell?revenue/sell:null,downBars:x?.n,balance:c.qty,remaining:c.basis,unknown:x?.unknown};
   events.push(entry);if(sell>0)trades.push(entry);
  }
  cost=pnl=cash=realized=unrealized=sales=basis=0;
  for(const c of cells){
   c.price=day.close[c.idx];
   c.unrealized=c.qty*c.price-c.basis;c.pnl=c.realized+c.unrealized+c.cash;
   c.rate=c.cost?100*c.pnl/c.cost:null;
   cost+=c.cost;cash+=c.cash;pnl+=c.pnl;realized+=c.realized;unrealized+=c.unrealized;sales+=c.sales;basis+=c.basis;
  }
  rate=cost?100*pnl/cost:null;
  curve.push([day.date,rate]);
  daily.push({date:day.date,bought:boughtToday,sold:ready&&covered?soldToday:null,covered:ready?covered:0,cost,sales,basis,realized,unrealized,cash,pnl,rate});
 }
 return {cost,pnl,cash,rate,realized,unrealized,sales,basis,count:events.length,held:cells.filter(c=>c.qty>0).length,
  cells,curve,events,trades,daily,through,partial,pending,unknown,excluded,end:days.at(-1)};
}
