import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const yushangCode=await readFile(new URL('../src/js/yushang-notify-market.js',import.meta.url),'utf8');
const {yushangCreateMarketAlerts}=await import('data:text/javascript;base64,'+Buffer.from(yushangCode).toString('base64'));
const YUSHANG_DAY='2026-12-21', YUSHANG_SYMBOL='sh600519';
const yushangAt=(yushangClock,yushangDay=YUSHANG_DAY)=>Date.parse(yushangDay+'T'+yushangClock+'+08:00');
const yushangIso=(yushangClock,yushangDay=YUSHANG_DAY)=>new Date(yushangAt(yushangClock,yushangDay)).toISOString();
const yushangHoliday=(yushangDiff={})=>({cn_holiday:{status:'ok',from_date:YUSHANG_DAY,to_date:YUSHANG_DAY,
  covered_years:[2026],missing_years:[],closed_dates:[],...yushangDiff}});
const yushangPool=(yushangKind,yushangRows,yushangUpdated='10:00:20',yushangDiff={})=>({source:'eastmoney_'+yushangKind+'_pool',
  trade_date:YUSHANG_DAY,status:yushangRows.length?'ok':'empty',partial:false,stale:false,total:yushangRows.length,pool:yushangRows,
  as_of:null,updated_at:yushangIso(yushangUpdated),...yushangDiff});
const yushangUp=(yushangDiff={})=>({code:'600519',market:'sh',price:110,pct:10,fbt:'100005',lbt:'100010',zbc:0,...yushangDiff});
const yushangBreak=(yushangDiff={})=>({code:'600519',market:'sh',price:108,pct:8,limit_price:110,fbt:'100010',zbc:1,...yushangDiff});
const yushangQuote=(yushangClock,yushangPrice,yushangDiff={})=>({symbol:YUSHANG_SYMBOL,currency:'CNY',name:'公开股票',source:'tencent_quote',
  price_basis:'source_snapshot',prev_close:100,price:yushangPrice,high:Math.max(105,yushangPrice),low:Math.min(95,yushangPrice),
  stale:false,quote_time:yushangIso(yushangClock),updated_at:yushangIso(yushangClock),...yushangDiff});
const yushangCalendar=(yushangDiff={})=>({title:'央行利率决议',importance:5,status:'scheduled',date_only:false,
  actual_at:null,actual_value:null,scheduled_at:YUSHANG_DAY+'T08:15:00+06:00',...yushangDiff});

function yushangFixture(){
  const yushangEnabled=new Set(), yushangEvents=[], yushangPaths=[];
  const yushangFake={now:yushangAt('10:00:25'),valid:true,
    calendar:{items:[]},holiday:yushangHoliday(),up:null,broken:null};
  const yushangCtx={owner:'source-a',prefs:{importance:4,calendarMinutes:15},since:yushangAt('09:59:30'),
    valid:()=>yushangFake.valid,positions:[{code:'600519.SH',name:'私有持仓备注',cost:123456,shares:300}],
    watch:[{code:'600519',name:'自选备注'},{code:'sh000001'},{code:'AAPL'}],quotes:new Map()};
  const yushangArgs={has:yushangKind=>yushangEnabled.has(yushangKind),emit:yushangEvent=>{yushangEvents.push(yushangEvent);},
    now:()=>yushangFake.now,
    get:async yushangPath=>{
      yushangPaths.push(yushangPath);
      assert.match(yushangPath,/^\/v1\/(?:calendar|astock\/(?:zt|zb))\?/);
      if(yushangPath.startsWith('/v1/calendar?event_type='))return yushangFake.holiday;
      if(yushangPath.startsWith('/v1/calendar?'))return yushangFake.calendar;
      return yushangPath.startsWith('/v1/astock/zt?')?yushangFake.up:yushangFake.broken;
    }};
  const yushangAlerts=yushangCreateMarketAlerts(yushangArgs);
  const yushangPut=(yushangClock,yushangRow)=>{yushangFake.now=yushangAt(yushangClock);yushangCtx.quotes.set(yushangRow.symbol,yushangRow);};
  return {yushangEnabled,yushangEvents,yushangPaths,yushangFake,yushangCtx,yushangArgs,yushangAlerts,yushangPut,
    yushangPoll:()=>yushangAlerts.poll(yushangCtx)};
}

test('关闭、失联、无标的或无新报价不读取',async()=>{
  const {yushangEnabled,yushangPaths,yushangFake,yushangCtx,yushangPoll,yushangPut}=yushangFixture();
  await yushangPoll();
  yushangEnabled.add('calendar'); yushangEnabled.add('limit'); yushangFake.valid=false;
  await yushangPoll();
  yushangFake.valid=true; yushangEnabled.delete('calendar');
  await yushangPoll();
  yushangCtx.watch=[{code:'sh000001'},{code:'AAPL'}];yushangCtx.positions=[];
  yushangPut('10:00:25',yushangQuote('10:00:24',110));
  await yushangPoll();
  assert.deepEqual(yushangPaths,[]);
});

test('日历取真实带时区 scheduled_at，按偏好提前、同分钟不重复获取，不泄露链接或原 ID',async()=>{
  const {yushangEnabled,yushangPaths,yushangFake,yushangCtx,yushangEvents,yushangPoll}=yushangFixture();
  yushangEnabled.add('calendar'); yushangCtx.prefs.importance=5;
  yushangFake.calendar={partial:true,items:[yushangCalendar({title:'央行利率决议 https://example.net/a @all',id:'raw-demo-id'}),
    yushangCalendar({scheduled_at:YUSHANG_DAY+'T02:15:00Z'})]};
  yushangFake.now=yushangAt('09:59:50');
  await yushangPoll();assert.equal(yushangEvents.length,0);
  yushangFake.now=yushangAt('10:00:04');
  await Promise.all([yushangPoll(),yushangPoll()]);
  assert.equal(yushangPaths.length,2);assert.equal(yushangEvents.length,1);
  const [yushangEvent]=yushangEvents;
  assert.equal(yushangEvent.at,yushangAt('10:00:00'));
  assert.equal(yushangEvent.expires,yushangAt('10:02:00'));
  assert.match(yushangEvent.notice,/央行利率决议.*2026-12-21 10:15（北京时间）/);
  assert.doesNotMatch(JSON.stringify(yushangEvent),/example|@all|raw-demo-id/);
  assert.equal(new URL(yushangPaths[1],'https://example.invalid').searchParams.get('importance'),'5');
  assert.equal(yushangEvent.guard(),true);
  await yushangPoll();assert.equal(yushangPaths.length,2);assert.equal(yushangEvents.length,1);
  yushangFake.now=yushangAt('10:02:00');assert.equal(yushangEvent.guard(),false);
});

test('日历跳过仅日期、实际发布、缺时区、低等级、失效或启动前应通知的数据',async()=>{
  const {yushangEnabled,yushangFake,yushangCtx,yushangEvents,yushangPoll}=yushangFixture();
  yushangEnabled.add('calendar'); yushangCtx.prefs.calendarMinutes=1; yushangCtx.prefs.catchup=true;
  yushangCtx.since=yushangAt('10:00:05');
  yushangFake.calendar={items:[
    yushangCalendar({scheduled_at:yushangIso('10:01:00')}), // due before since, catchup is only for reports
    yushangCalendar({scheduled_at:yushangIso('09:59:50')}),
    yushangCalendar({scheduled_at:yushangIso('10:01:10'),date_only:true}),
    yushangCalendar({scheduled_at:yushangIso('10:01:10'),date_only:undefined}),
    yushangCalendar({scheduled_at:yushangIso('10:01:10'),actual_at:yushangIso('09:59:00')}),
    yushangCalendar({scheduled_at:yushangIso('10:01:10'),actual_value:'1.2'}),
    yushangCalendar({scheduled_at:yushangIso('10:01:10'),status:'canceled'}),
    yushangCalendar({scheduled_at:yushangIso('10:01:10'),importance:3}),
    yushangCalendar({scheduled_at:yushangIso('10:01:10'),event_type:'event.market_holiday'}),
    yushangCalendar({scheduled_at:YUSHANG_DAY+'T10:01:10'}),
    yushangCalendar({scheduled_at:'2026-11-31T10:01:10+08:00'}),
    yushangCalendar({scheduled_at:YUSHANG_DAY}),
  ]};
  await yushangPoll();assert.equal(yushangEvents.length,0);
  yushangFake.calendar={items:[yushangCalendar({scheduled_at:yushangIso('10:02:15')})]};
  yushangFake.now=yushangAt('10:01:20');await yushangPoll();
  assert.equal(yushangEvents.length,1);assert.equal(yushangEvents[0].expires,yushangAt('10:02:15'));
});

test('涨停：报价与真实最后封板时点互证，报时不用池抓取时间，自选和持仓不重复',async()=>{
  const {yushangEnabled,yushangFake,yushangEvents,yushangPaths,yushangPut,yushangPoll}=yushangFixture();
  yushangEnabled.add('limit');yushangFake.up=yushangPool('zt',[yushangUp()]);
  yushangPut('10:00:25',yushangQuote('10:00:22',110));
  await Promise.all([yushangPoll(),yushangPoll()]);
  assert.deepEqual(yushangPaths,[`/v1/calendar?event_type=event.market_holiday&market=cn&from_at=${YUSHANG_DAY}&to_at=${YUSHANG_DAY}&limit=500`,
    `/v1/astock/zt?date=${YUSHANG_DAY}`,`/v1/astock/zb?date=${YUSHANG_DAY}`]);
  assert.equal(yushangEvents.length,1);
  assert.equal(yushangEvents[0].at,yushangAt('10:00:10'));
  assert.deepEqual(yushangEvents[0].codes,['600519']);
  assert.equal(yushangEvents[0].guard(),true);
  assert.doesNotMatch(JSON.stringify(yushangEvents),/备注|123456/);
  await yushangPoll();assert.equal(yushangPaths.length,3);assert.equal(yushangEvents.length,1);
});

test('只知道池采集时刻、过期或相互矛盾的池、发生于启动前的首次状态不触发',async()=>{
  for(const yushangPoolInput of [yushangPool('zt',[yushangUp({lbt:null,fbt:null})]),
      yushangPool('zt',[yushangUp({lbt:'095925',fbt:'095925'})]),yushangPool('zt',[yushangUp({price:109.99})]),
      yushangPool('zt',[yushangUp({lbt:'100021'})]),yushangPool('zt',[yushangUp()],undefined,{partial:true}),
      yushangPool('zt',[yushangUp()],undefined,{trade_date:'2026-12-18'}),yushangPool('zt',[yushangUp()],'09:57:10'),
      yushangPool('zt',[yushangUp()],undefined,{stale:true})]){
    const {yushangEnabled,yushangFake,yushangEvents,yushangPut,yushangPoll}=yushangFixture();
    yushangEnabled.add('limit');yushangFake.up=yushangPoolInput;
    yushangPut('10:00:25',yushangQuote('10:00:22',110));
    await yushangPoll();assert.equal(yushangEvents.length,0,JSON.stringify(yushangPoolInput));
  }
});

test('炸板由同场次新报价追踪，股票回封使旧炸板 guard 失效，同日每状态不重复',async()=>{
  const {yushangEnabled,yushangFake,yushangEvents,yushangPaths,yushangPut,yushangPoll}=yushangFixture();
  yushangEnabled.add('limit');yushangFake.up=yushangPool('zt',[yushangUp()]);
  yushangPut('10:00:25',yushangQuote('10:00:22',110));await yushangPoll();
  yushangPut('10:00:45',yushangQuote('10:00:44',109.98,{high:110}));await yushangPoll();
  assert.deepEqual(yushangEvents.map(yushangEvent=>yushangEvent.key.split(':').at(-1)),['up','broken']);
  assert.equal(yushangEvents[0].guard(),false);assert.equal(yushangEvents[1].guard(),true);
  assert.equal(yushangEvents[1].at,yushangAt('10:00:44'));
  yushangPut('10:01:03',yushangQuote('10:01:01',110));await yushangPoll();
  assert.equal(yushangEvents[1].guard(),false);
  yushangPut('10:01:20',yushangQuote('10:01:18',109.98,{high:110}));await yushangPoll();
  assert.equal(yushangEvents.length,2);assert.equal(yushangPaths.length,3);
});

test('炸板池仅在启动后新首封、真实新报价低于上限且证据相符时补足未看见的封板',async()=>{
  for(const [yushangOverride,yushangExpected] of [[{},1],[{fbt:'095925'},0],[{fbt:null},0],[{zbc:null},0],[{price:107.98},0],[{limit_price:111},0]]){
    const {yushangEnabled,yushangFake,yushangEvents,yushangPut,yushangPoll}=yushangFixture();
    yushangEnabled.add('limit');yushangFake.broken=yushangPool('zb',[yushangBreak(yushangOverride)]);
    yushangPut('10:00:25',yushangQuote('10:00:24',108,{high:110}));
    await yushangPoll();assert.equal(yushangEvents.length,yushangExpected);
    if(yushangExpected)assert.equal(yushangEvents[0].at,yushangAt('10:00:24'));
  }
});

test('跌停只认同场次向原生限价转换，涨跌幅、旧盘后时间和初始跌停都不猜',async()=>{
  const {yushangEnabled,yushangEvents,yushangPut,yushangPoll}=yushangFixture();
  yushangEnabled.add('limit');
  yushangPut('10:00:25',yushangQuote('10:00:22',98,{limit_down:90}));await yushangPoll();
  yushangPut('10:00:35',yushangQuote('10:00:34',90,{change_percent:-10}));await yushangPoll();
  yushangPut('10:00:45',yushangQuote('10:00:44',90,{limit_down:90}));await yushangPoll();
  assert.equal(yushangEvents.length,0);
  yushangPut('10:01:10',yushangQuote('10:01:09',97,{limit_down:90}));await yushangPoll();
  yushangPut('10:01:22',yushangQuote('10:01:21',90,{limit_down:90}));await yushangPoll();
  assert.equal(yushangEvents.length,1);assert.match(yushangEvents[0].key,/:down$/);
});

test('周末、午休、计划休市及未核实年度不产生行情通知',async()=>{
  for(const [yushangClock,yushangDate,yushangMeta,yushangReads] of [['10:00:25','2026-12-20',yushangHoliday(),0],
    ['12:15:25',YUSHANG_DAY,yushangHoliday(),0],['10:00:25',YUSHANG_DAY,yushangHoliday({closed_dates:[YUSHANG_DAY]}),1],
    ['10:00:25',YUSHANG_DAY,{items:[]},1],['10:00:25',YUSHANG_DAY,yushangHoliday({covered_years:[2025]}),1]]){
    const {yushangEnabled,yushangFake,yushangCtx,yushangEvents,yushangPaths,yushangPoll}=yushangFixture();
    yushangEnabled.add('limit');yushangFake.now=yushangAt(yushangClock,yushangDate);yushangFake.holiday=yushangMeta;
    yushangCtx.since=yushangFake.now-10e3;yushangCtx.quotes.set(YUSHANG_SYMBOL,yushangQuote(yushangClock,110,{quote_time:yushangIso(yushangClock,yushangDate)}));
    await yushangPoll();assert.equal(yushangEvents.length,0);assert.equal(yushangPaths.length,yushangReads);
  }
});

test('不信跨午休、日期不符、延迟、未来、无行情时刻和来源非行情的报价',async()=>{
  for(const yushangOverride of [{stale:true},{quote_time:null},{quote_time:yushangIso('10:00:26')},
    {quote_time:yushangIso('09:58:24')},{quote_time:yushangIso('09:59:25')},{quote_time:yushangIso('10:00:20','2026-12-18')},
    {quote_time:yushangIso('11:29:00')},{price_basis:'previous_day_close'},{simulated:true},{currency:'HKD'},
    {high:109},{prev_close:null}]){
    const {yushangEnabled,yushangEvents,yushangPaths,yushangPut,yushangPoll}=yushangFixture();
    yushangEnabled.add('limit');yushangPut('10:00:25',yushangQuote('10:00:22',110,yushangOverride));
    await yushangPoll();assert.equal(yushangEvents.length,0);assert.equal(yushangPaths.length,0);
  }
});

test('重启不沿用旧转换基线；重现状态交由 dispatcher 按 owner + 稳定日键隔离和持久去重',async()=>{
  const {yushangEnabled,yushangFake,yushangCtx,yushangArgs,yushangEvents,yushangPut,yushangPoll}=yushangFixture();
  yushangEnabled.add('limit');yushangFake.up=yushangPool('zt',[yushangUp()]);
  yushangPut('10:00:25',yushangQuote('10:00:24',110));await yushangPoll();
  assert.equal(yushangEvents.length,1);
  yushangCtx.since=yushangAt('10:00:27');
  const yushangRestart=yushangCreateMarketAlerts(yushangArgs);
  yushangPut('10:00:45',yushangQuote('10:00:44',108,{high:110}));await yushangRestart.poll(yushangCtx);
  assert.equal(yushangEvents.length,1);
  yushangPut('10:00:54',yushangQuote('10:00:53',110,{limit_up:110}));await yushangRestart.poll(yushangCtx);
  assert.equal(yushangEvents.length,2);
  assert.equal(yushangEvents[1].key,yushangEvents[0].key);
  assert.equal(yushangEvents[1].cooldownMs,24*3600e3);
  await yushangRestart.poll({...yushangCtx,owner:'source-b'});
  assert.equal(yushangEvents.length,2);
  yushangFake.now=yushangAt('10:00:56');yushangFake.up=yushangPool('zt',[yushangUp({lbt:'100051'})],'10:00:52');
  yushangCtx.quotes.set(YUSHANG_SYMBOL,yushangQuote('10:00:55',110));
  await yushangRestart.poll({...yushangCtx,owner:'source-b'});
  assert.equal(yushangEvents.length,3);
});

test('代次变化、停用和 reset 丢掉在途取数结果和待发状态',async()=>{
  for(const yushangInvalidation of ['generation','disable','reset']){
    const {yushangEnabled,yushangFake,yushangCtx,yushangArgs,yushangEvents}=yushangFixture();
    yushangEnabled.add('calendar');
    let yushangRelease;
    const yushangNew=yushangCreateMarketAlerts({...yushangArgs,get:()=>new Promise(yushangResolve=>{yushangRelease=yushangResolve;})});
    const yushangRun=yushangNew.poll(yushangCtx);await Promise.resolve();
    if(yushangInvalidation==='generation')yushangFake.valid=false;
    if(yushangInvalidation==='disable')yushangEnabled.delete('calendar');
    if(yushangInvalidation==='reset')yushangNew.reset();
    yushangRelease({items:[yushangCalendar()]});
    await yushangRun;assert.equal(yushangEvents.length,0);
  }
});
