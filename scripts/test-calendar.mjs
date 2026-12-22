import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const yushangSrc=readFileSync(new URL('../src/js/app.js',import.meta.url),'utf8');
function yushangSlice(yushangFrom,yushangTo){
  const yushangI=yushangSrc.indexOf(yushangFrom), yushangJ=yushangSrc.indexOf(yushangTo,yushangI+1);
  assert.ok(yushangI>=0&&yushangJ>yushangI,`${yushangFrom} → ${yushangTo}`);
  return yushangSrc.slice(yushangI,yushangJ);
}
const yushangCode=[
  yushangSlice('function mapCalItem(','/* ================= 信源四级分级'),
  yushangSlice("let calMarket='', calCache={};","document.addEventListener('click',e=>{\n  const b=e.target.closest('.cal-f');"),
  yushangSlice('const YUSHANG_CN_OFFSET=','function asOfLabel('),
  yushangSlice('let cal=[];','renderCal();setInterval(tickCal,1000);'),
  yushangSlice('function tickClocks(){','setInterval(tickClocks,1000);'),
  yushangSlice('function timeAnchor(){','/* 所有模型入口'),
  yushangSlice('function unwrapItems(','function fmtCnTime('),
  yushangSlice('function yushangCalClock(','function pushNews24('),
].join('\n');
const yushangFixture=(yushangDays=['2026-10-01'])=>({items:[],partial:true,cn_holiday:{status:'partial',covered_years:[2026],
  missing_years:[2025,2027],closed_dates:yushangDays,from_date:'2025-12-25',to_date:'2027-12-31'}});
const yushangEvent=(yushangTitle,yushangMarket='cn',yushangAt='2026-10-09T00:00:00+08:00')=>({title:yushangTitle,market:yushangMarket,
  scheduled_at:yushangAt,status:'scheduled',calendar_category:'equity',event_type:'event.ipo',date_only:true});
function yushangHarness(){
  let yushangNow=Date.parse('2026-10-01T09:29:00+08:00');
  class YushangDate extends Date {static now(){return yushangNow;}}
  const yushangRequests=[], yushangAlerts=[], yushangStore=new Map();
  const yushangClass={toggle(){},add(){},remove(){}};
  const yushangStage={querySelector(){return this.tx;},tx:{},style:{}};
  const yushangBody={innerHTML:''};
  const yushangContext=vm.createContext({Date:YushangDate,
    localStorage:{getItem:yushangKey=>yushangStore.get(yushangKey),setItem:(yushangKey,yushangValue)=>yushangStore.set(yushangKey,yushangValue)},
    state:{live:true,cfg:{newshub:{base_url:'http://first.test'}},phaseOn:false},yushangDataGeneration:0,
    $:yushangSelector=>yushangSelector==='#stageMode'?yushangStage:yushangBody,
    document:{querySelectorAll:()=>[],getElementById:()=>null,body:{classList:yushangClass,dataset:{}}},
    escHtml:String,impClamp:yushangNum=>yushangNum||3,safeTk:String,pad:yushangNum=>String(yushangNum).padStart(2,'0'),
    nhHeaders:()=>({}),httpReq:(yushangMethod,yushangUrl)=>new Promise((yushangResolve,yushangReject)=>yushangRequests.push({url:yushangUrl,resolve:yushangResolve,reject:yushangReject})),
    setTimeout:()=>0,clearTimeout:()=>{},setDiag:()=>{},isTauri:false,
    toast:yushangText=>yushangAlerts.push(yushangText),
    sfx:yushangEvent=>yushangAlerts.push(yushangEvent),warRoomOpen:()=>false,middayToast:()=>yushangAlerts.push('midday'),
    reportMaybeLater:yushangMode=>yushangAlerts.push(yushangMode)});
  vm.runInContext(yushangCode,yushangContext);
  return {requests:yushangRequests,alerts:yushangAlerts,store:yushangStore,stage:yushangStage,body:yushangBody,
    at:yushangIso=>{yushangNow=Date.parse(yushangIso);}, context:yushangContext, run:yushangExp=>vm.runInContext(yushangExp,yushangContext)};
}
async function yushangLoad(yushangH,yushangData){
  const yushangStart=yushangH.requests.length, yushangWork=yushangH.run('loadCnHolidays()');
  await Promise.resolve();
  assert.ok(yushangH.requests[yushangStart]);
  yushangH.requests[yushangStart].resolve(yushangData); await yushangWork;
}

test('partial 年表：确认休市、同年交易、次年未知，保留北京时间午休',async()=>{
  const yushangH=yushangHarness();
  await yushangLoad(yushangH,yushangFixture());
  assert.match(yushangH.requests[0].url,/from_at=2025-12-25&to_at=2027-12-31/);
  assert.equal(yushangH.run("yushangCnDayState(Date.parse('2026-10-01T01:30:00Z'))"),'holiday');
  assert.equal(yushangH.run("yushangCnDayState(Date.parse('2027-01-04T01:30:00Z'))"),'unknown');
  assert.equal(yushangH.run("isCnTradingAt(Date.parse('2026-10-09T01:30:00Z'))"),true);
  assert.equal(yushangH.run("isCnTradingAt(Date.parse('2026-10-09T04:00:00Z'))"),false);
  assert.equal(yushangH.run("nextCnOpenAt(Date.parse('2026-12-31T16:00:00Z'))"),null);
  assert.equal(yushangH.run("dueCnWindow(Date.parse('2027-01-04T01:30:00Z'))"),null);
});

test('旧 items、残缺元数据和被截断年界均不推断交易日',async()=>{
  for(const yushangData of [{items:[]},{items:[],cn_holiday:{...yushangFixture().cn_holiday,covered_years:[2027]}},
    {items:[],cn_holiday:{...yushangFixture([]).cn_holiday,from_date:'2026-10-02',to_date:'2026-12-30'}}]){
    const yushangH=yushangHarness();
    await yushangLoad(yushangH,yushangData);
    assert.equal(yushangH.run('yushangCnDayState(Date.now())'),'unknown');
  }
});

test('节假日、未知与周六均不给模型盘中锚点；节日钟不响',async()=>{
  const yushangH=yushangHarness();
  yushangH.run('tickClocks()');
  assert.match(yushangH.stage.tx.textContent,/覆盖不足/);
  assert.match(yushangH.run('timeAnchor()'),/开休市未知/);
  await yushangLoad(yushangH,yushangFixture());
  yushangH.run('tickClocks()');
  yushangH.at('2026-10-01T09:30:00+08:00');yushangH.run('tickClocks()');
  assert.match(yushangH.run('timeAnchor()'),/休市（节假日）/);
  assert.equal(yushangH.alerts.length,0);
  yushangH.at('2026-12-12T10:01:00+08:00');
  assert.match(yushangH.run('timeAnchor()'),/2026-12-12（周六）10:01.*休市（周末）/);
  yushangH.at('2026-12-14T09:15:00+08:00');
  await yushangLoad(yushangH,yushangFixture());
  assert.match(yushangH.run('timeAnchor()'),/盘前/);
  yushangH.at('2026-12-14T09:31:00+08:00');
  assert.match(yushangH.run('timeAnchor()'),/盘中（早盘）/);
});

test('日级事件不显示虚假 00:00；无效日期不回退现在；partial 保留条目',async()=>{
  const yushangH=yushangHarness();
  yushangH.context.input={items:[yushangEvent('新股申购'),yushangEvent('坏日期','cn','2026-02-30T00:00:00+08:00'),null],
    partial:true,truncated:true,coverage:{cn_holiday:{status:'partial'}},cn_holiday:{missing_years:[2027]}};
  assert.equal(yushangH.run('yushangCalResult(input).items.length'),1);
  assert.match(yushangH.run('yushangCalResult(input).issue'),/覆盖不足.*2027.*仅显示部分结果.*无有效时间/);
  assert.equal(yushangH.run('yushangCalClock(yushangCalResult(input).items[0])'),'10-09（仅日期）');
  assert.equal(yushangH.run("mapCalItem({scheduled_at:'2026-10-01'}).ts"),Date.parse('2026-10-01T00:00:00+08:00'));
  yushangH.run('const out=yushangCalResult(input); renderCalList(out.items,out.issue)');
  assert.match(yushangH.body.innerHTML,/覆盖不足.*新股申购/s);
});

test('日历列表乱序和年表换源均只接收当前响应',async()=>{
  const yushangH=yushangHarness();
  const yushangOld=yushangH.run("calMarket='cn';applyCalFilter(true)");
  const yushangNew=yushangH.run("calMarket='global';applyCalFilter(true)");
  yushangH.requests[1].resolve({items:[yushangEvent('全球日历','global')],coverage:{global_macro:{status:'ok'}}});
  await yushangNew;
  yushangH.requests[0].resolve({items:[yushangEvent('过时A股日历')],coverage:{}}); await yushangOld;
  assert.match(yushangH.body.innerHTML,/全球日历/);assert.doesNotMatch(yushangH.body.innerHTML,/过时/);
  await Promise.resolve();
  assert.match(yushangH.requests[2].url,/first\.test.*market_holiday/);
  const yushangSwitch=yushangH.run("state.cfg.newshub={base_url:'http://second.test'}; yushangDataGeneration++; loadCnHolidays()");
  await Promise.resolve();
  assert.match(yushangH.requests[3].url,/second\.test.*market_holiday/);
  yushangH.requests[3].resolve(yushangFixture([])); await yushangSwitch;
  yushangH.requests[2].resolve(yushangFixture()); await Promise.resolve();
  assert.equal(yushangH.run('yushangCnDayState(Date.now())'),'trade');
});

test('仅日级申购：假日与不明工作日不响，当天已确认日期不误作过期',async()=>{
  const yushangH=yushangHarness();
  await yushangLoad(yushangH,yushangFixture());
  yushangH.context.input=yushangEvent('新股申购','cn','2026-10-01T00:00:00+08:00');
  yushangH.run('checkIpo([mapCalItem(input)])'); assert.equal(yushangH.alerts.length,0);
  yushangH.at('2026-10-09T11:09:00+08:00');yushangH.context.input=yushangEvent('新股申购');
  await yushangLoad(yushangH,yushangFixture());
  yushangH.run('checkIpo([mapCalItem(input)])'); assert.match(yushangH.alerts[0],/10-09（仅日期）/);
  assert.doesNotMatch(yushangH.alerts[0],/00:00/);
  yushangH.at('2027-01-04T09:30:00+08:00');yushangH.context.input=yushangEvent('次年新股申购','cn','2027-01-04');
  yushangH.run('checkIpo([mapCalItem(input)])'); assert.equal(yushangH.alerts.length,1);
});

test('app.js 不保留旧日历引用；同步首 tick 在日历依赖初始化之后',()=>{
  assert.doesNotMatch(yushangSrc,/\bcheckCalPush\b|\bpushNotify\s*\(/);
  assert.doesNotMatch(yushangSrc,/\bcnHolidays\b|\bcnIsHolidayDay\b|state\.cnHoliday\b/);
  for(const yushangSymbol of ['let yushangHolidayState','const YUSHANG_CN_OFFSET','let yushangDataGeneration']){
    assert.ok(yushangSrc.indexOf(yushangSymbol)>=0&&yushangSrc.indexOf(yushangSymbol)<yushangSrc.indexOf('setInterval(tickClocks,1000);tickClocks();'));
  }
});
