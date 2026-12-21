import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deviationWindows,resetStart} from './radar-windows.mjs';

const dates=['20261126','20261127','20261130','20261201','20261202','20261203','20261204','20261207','20261208','20261209','20261210','20261211','20261214','20261215'];
const classify=(why,period='',k=13)=>deviationWindows(why,period,dates,k);

test('a 10-day event cannot remove the 11/26 start of a longer estimate',()=>{
 const events=[{k:6,windows:classify('10日内累计涨幅偏离值达100%','2026-11-30至2026-12-04',6)}];
 assert.equal(resetStart(events,14,0,1),7);
 assert.equal(resetStart(events,14,0,2),0);
 assert.equal(resetStart(events,6,0,1),0);
 assert.equal(resetStart(events,14,9,2),9);
});
test('separate events on one date, an older matching event and future records',()=>{
 const events=[{k:13,windows:1},{k:11,windows:2},{k:8,windows:1}];
 assert.equal(resetStart(events,12,0,1),9);
 assert.equal(resetStart(events,12,0,2),12);
 events.unshift({k:13,windows:2});
 for(const mask of [1,2])assert.equal(resetStart(events,14,0,mask),14);
});
test('explicit windows, cumulative percentages and unknown records',()=>{
 assert.equal(classify('连续三十个交易日内收盘价涨幅偏离值累计达到＋２００％'),2);
 assert.equal(classify('连续十个交易日内收盘价跌幅偏离值累计达到-50%'),1);
 assert.equal(classify('10日、30日均满足条件'),3);
 assert.equal(classify('10日内3次正向异动'),0);
 assert.equal(classify('10个交易日内4次出现同向异常波动'),0);
 assert.equal(classify('严重异常期间日收盘价格涨幅偏离值累计达到111.52%'),1);
 assert.equal(classify('严重异常期间日收盘价格跌幅偏离值累计达到−51.73%'),1);
 assert.equal(classify('严重异常期间收盘价格偏离值累计 -70.14%'),2);
 assert.equal(classify('严重异常','2026-11-30至2026-12-15'),2);
 assert.equal(classify('严重异常','起始日待交易所复核'),3);
});
