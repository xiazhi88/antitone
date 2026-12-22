import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const yushangModule=await readFile(new URL('../src/js/yushang-astock.js',import.meta.url),'utf8');
const yushangApp=await readFile(new URL('../src/js/app.js',import.meta.url),'utf8');
const yushangAPI=await import('data:text/javascript;base64,'+Buffer.from(yushangModule).toString('base64'));
const {YUSHANG_ASTOCK_PATHS,yushangAstockResult,yushangAstockEmpty,yushangAstockNote,yushangAstockPct,yushangAstockRowNote,yushangAstockGroups,yushangAstockCloseTime,yushangAstockMetric,yushangAstockRate,yushangCreateAstockReader,yushangAstockLatest}=yushangAPI;
const yushangDate='2026-12-14', yushangPrev='2026-12-11';
const yushangAt=yushangTime=>Date.parse(yushangDate+'T'+yushangTime+':00+08:00');
const yushangTyp=yushangParams=>({code:'600519',name:'示例股票',lbc:2,price:null,pct:null,zbc:null,fund:null,fbt:null,...yushangParams});
const yushangPack=(yushangPool=[],yushangParams={})=>({pool:yushangPool,total:yushangPool.length,status:'ok',trade_date:yushangDate,as_of:yushangDate+'T15:00:00+08:00',updated_at:yushangDate+'T15:05:00+08:00',source:'example',stale:false,partial:false,scope:'example_scope',...yushangParams});
const yushangNull=yushangKind=>yushangAstockResult(yushangKind,null);

test('竞价手选限制沪深四只，默认战报与手选请求不混用',async()=>{
  const yushangCodes=yushangAPI.yushangAuctionCodes('600519，000001  600519');
  assert.equal(yushangCodes,'600519,000001');
  for(const yushangBad of ['920000','300750&key=abc','000001,000002,000003,000004,000005'])assert.equal(yushangAPI.yushangAuctionCodes(yushangBad),null);
  const yushangPaths=[];
  const yushangReader=yushangCreateAstockReader(async yushangPath=>{yushangPaths.push(yushangPath);return yushangPack([]);},()=>1);
  await Promise.all([yushangReader.read('qs'),yushangReader.read('qs',0,yushangCodes),yushangReader.read('qs',0,yushangCodes)]);
  assert.deepEqual(yushangPaths,['/v1/astock/auction','/v1/astock/auction?codes=600519%2C000001']);
  assert.equal(await yushangReader.read('zt',0,yushangCodes),null);
});

test('五类固定路由分别消费，缺失/不支持不当空池',async()=>{
  const yushangPaths=[];
  const yushangReader=yushangCreateAstockReader(async yushangPath=>{
    yushangPaths.push(yushangPath);
    if(yushangPath.endsWith('/lhb'))throw new Error('HTTP 404');
    if(yushangPath.endsWith('/zb'))throw new Error('HTTP 403');
    return yushangPack();
  },()=>1,()=>yushangAt('15:05'));
  for(const yushangKind of Object.keys(YUSHANG_ASTOCK_PATHS))await yushangReader.read(yushangKind);
  assert.deepEqual(yushangPaths,['/v1/astock/zt','/v1/astock/zb','/v1/astock/ladder','/v1/astock/lhb','/v1/astock/auction']);
  assert.match(yushangAstockEmpty(yushangReader.peek('lhb')),/接口不可用.*未提供/);
  assert.match(yushangAstockEmpty(yushangReader.peek('zb')),/接口不可用.*权限/);
  assert.equal(yushangAstockEmpty(yushangReader.peek('zt')),'本次快照无结果');
  assert.equal(await yushangReader.read('__proto__'),null);
  assert.match(yushangAstockEmpty(yushangNull('zb')),/接口不可用/);
  assert.match(yushangAstockEmpty(yushangAstockResult('zb',yushangPack([],{status:'unavailable'}))),/接口不可用/);
});

test('龙虎榜历史披露、不合并同股不同披露，缺字段和真零分开',()=>{
  const yushangLhb=yushangAstockResult('lhb',yushangPack([yushangTyp({fund:90,reason:'异动披露'}),yushangTyp({price:'0',pct:0,net_amt:-2.4})],{trade_date:yushangPrev,as_of:null,stale:true,partial:true}));
  assert.equal(yushangLhb.pool.length,2);
  assert.match(yushangAstockNote(yushangLhb,yushangDate),/披露名单（非实时）.*历史快照.*部分覆盖.*行情时刻未提供.*15:05/);
  assert.equal(yushangAstockPct(yushangLhb.pool[0].pct),'—');
  assert.equal(yushangAstockPct(yushangLhb.pool[1].pct),'0.00%');
  assert.equal(yushangLhb.pool[1].price,0);
  assert.doesNotMatch(yushangAstockRowNote('lhb',yushangLhb.pool[0]),/封单|连板/);
  assert.match(yushangAstockRowNote('lhb',yushangLhb.pool[1]),/净买入 -2\.40 亿/);
  const yushangZt=yushangAstockResult('zt',yushangPack([yushangTyp({fbt:92500,fund:0,zbc:0,price:'8.25',pct:'10.04'})]));
  assert.match(yushangAstockRowNote('zt',yushangZt.pool[0]),/8\.25 元.*封单 0\.00 亿.*炸板 0 次.*09:25/);
});

test('竞价 09:25 成交样本不冒充实时榜；等待、未核实、休市有不同提示',()=>{
  const yushangBase={scope:'default_sample',basis:'opening_auction_final',sample_size:4,partial:true,source:'eastmoney_tencent_opening_auction'};
  const yushangPending=yushangAstockResult('qs',yushangPack([],{...yushangBase,status:'pending',trade_date:null,as_of:null}));
  assert.match(yushangAstockEmpty(yushangPending),/09:25/);
  assert.equal(yushangPending.unavailable,false);
  for(const [yushangStatus,yushangExpected] of [['not_started',/尚未到/],['unverified',/未核实/],['closed',/休市/]]){
    const yushangData=yushangAstockResult('qs',yushangPack([],{...yushangBase,status:yushangStatus}));
    assert.match(yushangAstockEmpty(yushangData),yushangExpected);
  }
  const yushangFinal=yushangAstockResult('qs',yushangPack([yushangTyp({price:10,pct:-0.5,fund:20})],{...yushangBase,as_of:yushangDate+'T09:25:03+08:00'}));
  assert.match(yushangAstockNote(yushangFinal,yushangDate),/开盘集合竞价结果.*非全市场.*1\/4.*部分覆盖.*09:25/);
  assert.doesNotMatch(yushangAstockRowNote('qs',yushangFinal.pool[0]),/封单|连板/);
  assert.equal(yushangAstockMetric(yushangFinal,yushangDate,'current',yushangAt('09:25')),null);
});

test('梯队只数来自 ≥2 连板池，历史合同不会把涨停池总数或组对象塞进列表',()=>{
  const yushangRows=[yushangTyp({lbc:1}),yushangTyp({code:'300001',lbc:3}),yushangTyp({code:'600001',lbc:2})];
  for(const [yushangPool,yushangParams] of [[yushangRows,{ladder:[{lbc:99,stocks:[null]}],total_kind:'stocks'}],[yushangRows.slice(1),{}]]){
    const yushangRes=yushangAstockResult('ladder',yushangPack(yushangPool,yushangParams));
    assert.equal(yushangRes.total,2);
    assert.equal(yushangRes.partial,false);
    assert.deepEqual(yushangAstockGroups(yushangRes.pool).map(yushangGroup=>[yushangGroup.lbc,yushangGroup.count]),[[3,1],[2,1]]);
  }
  const yushangPartial=yushangAstockResult('ladder',yushangPack([yushangTyp({lbc:null})],{ladder:[],ladder_partial:true,total_kind:'stocks'}));
  assert.equal(yushangPartial.pool.length,0);
  assert.match(yushangAstockEmpty(yushangPartial),/已覆盖范围/);
});

test('战报和午间提醒只认当日已核验行情时点，不拿采集时间、昨日或盘前补位',()=>{
  const yushangValid=yushangAstockResult('zt',yushangPack());
  const yushangNow=yushangAt('15:05');
  assert.equal(yushangAstockMetric(yushangValid,yushangDate,'close',yushangNow),0);
  for(const yushangOverride of [{trade_date:yushangPrev},{as_of:null},{as_of:yushangDate+'T09:25:00+08:00'},{as_of:yushangPrev+'T15:00:00+08:00'},{as_of:yushangDate+'T11:29:00+08:00'},{as_of:yushangDate+'T15:08:00+08:00'},{stale:true},{stale:null},{partial:true},{basis:'pre_market'},{status:'unverified'},{total:null}]){
    const yushangRes=yushangAstockResult('zt',yushangPack([],yushangOverride));
    assert.equal(yushangAstockMetric(yushangRes,yushangDate,'close',yushangNow),null,JSON.stringify(yushangOverride));
  }
  const yushangAm=yushangAstockResult('zt',yushangPack([],{as_of:yushangDate+'T11:29:00+08:00'}));
  assert.equal(yushangAstockMetric(yushangAm,yushangDate,'morning',yushangAt('11:30')),0);
  assert.equal(yushangAstockMetric(yushangAm,yushangDate,'current',yushangAt('13:15')),null);
  assert.equal(yushangAstockCloseTime(undefined,yushangDate,yushangNow),false);
  assert.equal(yushangAstockCloseTime(yushangDate+'T07:00:00Z',yushangDate,yushangNow),true);
});

test('炸板率要求近时点、同来源族、同口径，不拿成功空分母推断 0%',()=>{
  const yushangZt=yushangAstockResult('zt',yushangPack([yushangTyp()],{source:'eastmoney_zt_pool'}));
  const yushangZb=yushangAstockResult('zb',yushangPack([],{source:'eastmoney_zb_pool'}));
  assert.equal(yushangAstockRate(yushangZt,yushangZb,1,0),0);
  assert.equal(yushangAstockRate(yushangZt,yushangZb,0,0),null);
  for(const yushangChange of [{scope:'other_scope'},{source:'unknown'},{tradeDate:yushangPrev},{snapshotAt:yushangAt('11:30')}])assert.equal(yushangAstockRate(yushangZt,{...yushangZb,...yushangChange},1,0),null);
});

test('同类请求合并；旧主服务的迟到响应与北京跨日缓存均丢弃',async()=>{
  let yushangScope=1,yushangNow=yushangAt('15:05'),yushangFetches=0,yushangRelease;
  const yushangReader=yushangCreateAstockReader(()=>{
    yushangFetches++;
    return yushangScope===1?new Promise(yushangResolve=>{yushangRelease=yushangResolve;}):yushangPack([yushangTyp()]);
  },()=>yushangScope,()=>yushangNow);
  const yushangOldA=yushangReader.read('zt'),yushangOldB=yushangReader.read('zt');
  await Promise.resolve();
  assert.equal(yushangFetches,1);
  yushangScope=2;
  const yushangNew=await yushangReader.read('zt');
  yushangRelease(yushangPack([]));
  assert.deepEqual(await Promise.all([yushangOldA,yushangOldB]),[null,null]);
  assert.equal(yushangReader.peek('zt'),yushangNew);
  assert.equal(await yushangReader.read('zt',280e3),yushangNew);
  yushangNow=Date.parse('2026-12-14T16:00:00Z');
  assert.equal(yushangReader.peek('zt'),null);
  const yushangNewDay=await yushangReader.read('zt');
  assert.equal(yushangAstockMetric(yushangNewDay,'2026-12-15','current',yushangNow),null);
  yushangReader.reset(); assert.equal(yushangReader.peek('zt'),null);
});

test('桌面竞价行使用转义文本、缺值占位，并让个股工作台重新读取现价',()=>{
  const yushangScript=yushangApp.slice(yushangApp.indexOf('function wrAuctionRender('),yushangApp.indexOf('/* ---- c. 我的阵地 ---- */'));
  const yushangEsc=yushangApp.slice(yushangApp.indexOf('function escHtml(v)'),yushangApp.indexOf('/* K8：股票代码白名单'));
  let yushangOpened=null;
  const yushangFn=runInNewContext(yushangEsc+yushangScript+'\nwrAuctionRender;',{
    ...yushangAPI,yushangAstockPreopen:(yushangData,yushangDay)=>yushangAPI.yushangAstockPreopen(yushangData,yushangDay,yushangAt('09:28')),
    reportDateKey:()=>yushangDate,wpHlKey:yushangCode=>yushangCode,wrFindWp:()=>null,
    renderStockFocus:yushangRow=>{yushangOpened=yushangRow;},state:{wpHlMap:new Map()},
  });
  const yushangName='\"<img src=x onerror=alert(1)>',yushangLink={dataset:{code:'600519',name:yushangName}};
  const yushangElement={innerHTML:'',querySelectorAll:()=>[yushangLink]};
  const yushangData=yushangAstockResult('qs',yushangPack([
    yushangTyp({name:yushangName,price:'\"onload=1',reason:'<i>说明</i>',fund:120}),yushangTyp({code:'\"onclick=x'})
  ],{source:'<b>来源</b>',basis:'opening_auction_final',as_of:yushangDate+'T09:25:03+08:00'}));
  yushangFn(yushangElement,yushangData);
  assert.match(yushangElement.innerHTML,/&quot;&lt;img/);
  assert.match(yushangElement.innerHTML,/&lt;b&gt;来源/);
  assert.match(yushangElement.innerHTML,/&lt;i&gt;说明/);
  assert.match(yushangElement.innerHTML,/—.*快照价 —/);
  assert.doesNotMatch(yushangElement.innerHTML,/<img|onclick=x|封单|0\.00%/);
  yushangLink.onclick(); assert.equal(yushangOpened.code,'600519'); assert.equal(yushangOpened.real,false);
  yushangFn(yushangElement,{...yushangData,tradeDate:yushangPrev});
  assert.match(yushangElement.innerHTML,/历史快照.*不作为今日盘前数据/);
  assert.doesNotMatch(yushangElement.innerHTML,/wr-au/);
});

const yushangCloseStamp=(yushangDay,yushangHm)=>yushangDay+'T'+yushangHm+':00+08:00';
function yushangCloseFixture(yushangDay=yushangDate,yushangOverrides={}){
  const yushangTime=yushangCloseStamp(yushangDay,'15:00');
  const yushangPool={total:0,source:'东方财富炸板池',scope:'东方财富专题',as_of:null,digest:'a'.repeat(64)};
  const yushangSector={source:'离线来源',as_of:yushangTime,proxy:null};
  return {trade_date:yushangDay,basis:'post_close',collected_at:yushangCloseStamp(yushangDay,'15:04'),revision:2,status:'ready',issues:[],
    indices:[{code:'sh000001',name:'模拟指数',price:3300,pct:0,source:'离线来源',as_of:yushangTime}],
    breadth:{adv:1,dec:2,flat:0,total:3,scope:'沪深 A 股',source:'离线宽度',as_of:yushangTime,amount:null},
    sectors:[{...yushangSector,code:'semicon',name:'示例行业',pct:2.5},{...yushangSector,code:'energy',name:'能源示例',pct:-1.25}],sector_basis:'industry',
    amount:0,amount_source:'模拟成交额',amount_scope:'沪深合计',zt:{...yushangPool,total:4,source:'东方财富涨停池',leaders:[yushangTyp()]},
    zb:yushangPool,dt:{...yushangPool,source:'东方财富跌停池'},zb_rate:0,...yushangOverrides};
}

test('归档仅接受同日盘后；来源时刻与采集分开，真零、最高板和炸板率保留',()=>{
  const yushangFixture=yushangCloseFixture(),yushangNow=yushangAt('15:05');
  const yushangResult=yushangAPI.yushangCloseResult(yushangFixture,yushangDate,yushangNow);
  assert.equal(yushangResult.status,'ready');assert.equal(yushangResult.collectedAt,yushangAt('15:04'));
  assert.equal(yushangResult.indices[0].asOf,yushangAt('15:00'));assert.equal(yushangResult.indices[0].pct,0);
  assert.equal(yushangResult.breadth.flat,0);assert.equal(yushangResult.amount,0);assert.equal(yushangResult.zt.asOf,null);
  assert.deepEqual(yushangResult.zt.leaders,[{code:'600519',name:'示例股票',lbc:2}]);
  assert.equal(yushangResult.zbRate,0);assert.equal(yushangResult.dt.total,0);
  for(const yushangBad of [{trade_date:yushangPrev},{basis:'current'},{collected_at:yushangCloseStamp(yushangDate,'14:59')},{collected_at:yushangCloseStamp(yushangDate,'15:06')},{revision:null}])assert.equal(yushangAPI.yushangCloseResult({...yushangFixture,...yushangBad},yushangDate,yushangNow),null);
  const yushangPending=yushangAPI.yushangCloseResult({...yushangFixture,status:'pending'},yushangDate,yushangNow);
  assert.equal(yushangPending.zt,null);assert.equal(yushangPending.hasData,false);
  assert.equal(yushangAPI.yushangCloseResult(yushangCloseFixture(yushangPrev),yushangPrev,yushangNow).hasData,true);
  for(const yushangBad of ['2026-02-30','2026-12-15','2026-11-14','2026-12-14&x=1'])assert.equal(yushangAPI.yushangClosePath(yushangBad,yushangNow),null);
});

test('缺项、过早、未复核池、错批炸板率不补零；ETF 必须有代理代码',()=>{
  const yushangFixture=yushangCloseFixture(),yushangNow=yushangAt('15:05');
  const yushangResult=yushangAPI.yushangCloseResult({...yushangFixture,
    indices:[{...yushangFixture.indices[0],as_of:yushangCloseStamp(yushangDate,'14:59')}],
    breadth:{...yushangFixture.breadth,dec:null},amount:null,zt:{...yushangFixture.zt,digest:null},dt:{...yushangFixture.dt,as_of:undefined},
    sector_basis:'etf',sectors:[{...yushangFixture.sectors[0],proxy:'sh512480'},yushangFixture.sectors[1]]},yushangDate,yushangNow);
  assert.equal(yushangResult.status,'partial');assert.equal(yushangResult.hasData,true);
  assert.deepEqual(yushangResult.indices,[]);assert.equal(yushangResult.breadth,null);assert.equal(yushangResult.amount,null);
  assert.equal(yushangResult.dt,null);assert.equal(yushangResult.zt,null);assert.equal(yushangResult.zbRate,null);
  assert.equal(yushangResult.sectorBasis,'etf');assert.deepEqual(yushangResult.sectors.map(yushangRow=>yushangRow.proxy),['sh512480']);
  for(const yushangDelta of [{zb_rate:null},{zb_rate:25},{zb:{...yushangFixture.zb,scope:'不一致'}}])assert.equal(yushangAPI.yushangCloseResult({...yushangFixture,...yushangDelta},yushangDate,yushangNow).zbRate,null);
});

test('主服务归档：空结果可追补、历史并发隔离、切源丢弃迟到旧响应、旧错误不冒充新数据',async()=>{
  let yushangScope=1,yushangRelease,yushangMode='pending';const yushangPaths=[];
  const yushangReader=yushangAPI.yushangCreateCloseReader(async yushangPath=>{
    yushangPaths.push(yushangPath);
    const yushangDay=yushangPath.split('=')[1];
    if(yushangMode==='pending')return yushangCloseFixture(yushangDay,{status:'pending',revision:0});
    if(yushangMode==='late')return new Promise(yushangResolve=>{yushangRelease=yushangResolve;});
    if(yushangMode==='unsupported')throw Object.assign(new Error(),{status:404});
    if(yushangMode==='withdrawn')return yushangCloseFixture(yushangDay,{status:'unavailable',revision:3});
    return yushangCloseFixture(yushangDay);
  },()=>yushangScope,()=>yushangAt('15:05'));
  const [yushangA,yushangB]=await Promise.all([yushangReader.read(yushangDate),yushangReader.read(yushangDate)]);
  assert.equal(yushangA,yushangB);assert.equal(yushangA.data.hasData,false);assert.deepEqual(yushangPaths,['/v1/market/close?date='+yushangDate]);
  yushangMode='ready';assert.equal((await yushangReader.read(yushangDate)).data.hasData,true);
  assert.equal((await yushangReader.read(yushangPrev)).data.date,yushangPrev);
  yushangMode='unsupported';assert.match((await yushangReader.read(yushangDate)).issue,/未提供/);assert.equal(yushangReader.peek(yushangDate).status,'ready');
  yushangMode='withdrawn';assert.equal((await yushangReader.read(yushangDate)).data.hasData,false);assert.equal(yushangReader.peek(yushangDate).zt,null);
  yushangMode='late';const yushangOld=yushangReader.read(yushangDate);
  yushangScope=2;yushangMode='pending';assert.equal((await yushangReader.read(yushangDate)).data.hasData,false);
  yushangRelease(yushangCloseFixture());assert.equal(await yushangOld,null);assert.equal(yushangReader.peek(yushangPrev),null);assert.equal(yushangReader.peek(yushangDate),null);
});

test('旧战报仅迁移同端本机内容，新的归档行情替代旧数字且成交额按元',()=>{
  const yushangStoreCode=yushangApp.slice(yushangApp.indexOf('const REPORT_KEY='),yushangApp.indexOf('/* 明日预告：calFull'));
  const yushangSource='http://sample-a.invalid',yushangRows=new Map(),yushangState={cfg:{newshub:{base_url:yushangSource}}};
  const yushangScope=runInNewContext(yushangStoreCode+'\n({yushangReportSnapshot,yushangReportMarket,yushangReportAmount});',{
    ...yushangAPI,nhGet:()=>{},yushangDataGeneration:0,state:yushangState,Date:class extends Date {static now(){return yushangAt('15:05');}},
    localStorage:{getItem:yushangKey=>yushangRows.get(yushangKey)},
  });
  yushangRows.set('pulse_reports_v1',JSON.stringify({[yushangDate]:{source:yushangSource,date:yushangDate,zt:88,dt:11,zbRate:3,yushangAstockChecked:true,watch:{total:1}}}));
  const yushangLocal=yushangScope.yushangReportSnapshot(yushangDate);
  assert.equal(yushangLocal.zt,undefined);assert.equal(yushangLocal.watch.total,1);
  const yushangFresh=yushangScope.yushangReportMarket(yushangAPI.yushangCloseResult(yushangCloseFixture(),yushangDate,yushangAt('15:05')),yushangLocal);
  assert.equal(yushangFresh.zt,4);assert.equal(yushangFresh.dt,0);assert.equal(yushangFresh.maxLbc.n,2);assert.equal(yushangFresh.watch.total,1);
  assert.equal(yushangScope.yushangReportAmount(123),'123 元');assert.equal(yushangScope.yushangReportAmount(250000),'25 万元');assert.equal(yushangScope.yushangReportAmount(200000000),'2 亿元');assert.equal(yushangScope.yushangReportAmount(null),'—');
  yushangState.cfg.newshub.base_url='http://sample-b.invalid';assert.equal(yushangScope.yushangReportSnapshot(yushangDate),null);
});

test('真实 pkAstock 连续切标签时立即清旧列表，晚返回不会覆盖龙虎榜',async()=>{
  const yushangLabel=yushangApp.match(/^const PK_EVT_LABEL=.*$/m)[0];
  const yushangCode=yushangApp.slice(yushangApp.indexOf('async function pkAstock('),yushangApp.indexOf('/* 梯队分组视图'));
  const yushangPending=new Map(),yushangDrawn=[];
  const yushangCtx=runInNewContext(yushangLabel+'\nlet pkSub,pkEvt,pkTab="c",yushangPkLoading;\n'+yushangCode+'\n({pkAstock,view:()=>[pkSub,pkEvt]});',{
    yushangExperience:{count:yushangEvent=>assert.equal(yushangEvent,'astock_ok')},
    yushangPickerRequest:yushangAstockLatest(),yushangBriefScope:()=>()=>true,
    yushangAstock:{read:yushangKind=>new Promise(yushangDone=>yushangPending.set(yushangKind,yushangDone))},renderPicker:()=>{yushangDrawn.push(yushangCtx.view());},
  });
  const yushangZt=yushangCtx.pkAstock('zt'),yushangLhb=yushangCtx.pkAstock('lhb');
  assert.deepEqual(yushangDrawn.map(yushangFrame=>Array.from(yushangFrame)),[['zt',null],['lhb',null]]);
  yushangPending.get('lhb')(yushangAstockResult('lhb',yushangPack([yushangTyp({name:'龙虎榜披露示例'})])));
  await yushangLhb;
  yushangPending.get('zt')(yushangAstockResult('zt',yushangPack([yushangTyp({name:'迟到的涨停'})])));
  await yushangZt;
  assert.equal(yushangDrawn.length,3);
  assert.equal(yushangCtx.view()[1].pool[0].name,'龙虎榜披露示例');
});
