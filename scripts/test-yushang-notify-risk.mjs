import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

// Only synthetic fixtures: no browser, Tauri, transport, account, or remote feed.
const yushangSrc = readFileSync(new URL('../src/js/yushang-notify-risk.js',import.meta.url),'utf8');
const {yushangCreateRisk} = await import('data:text/javascript;base64,' + Buffer.from(yushangSrc).toString('base64'));
const YUSHANG_FIRST = 'sh600001', YUSHANG_SECOND = 'sz000001';
const YUSHANG_DAY = Date.parse('2026-12-21T10:00:00+08:00');
const YUSHANG_POS = [{code:'600001',shares:10,cost:17.75},{code:'000001',shares:10,cost:22.33}];
const yushangKinds = yushangEvents => yushangEvents.map(yushangEvent => yushangEvent.kind);
const yushangNear = (yushangActual,yushangExpected) => assert.ok(Math.abs(yushangActual-yushangExpected) < 1e-8,`${yushangActual} vs ${yushangExpected}`);
function yushangFixture(yushangOpts = {}){
  let yushangTime = yushangOpts.at ?? YUSHANG_DAY;
  const yushangDisk = new Map(), yushangEvents = [], yushangQuotes = new Map();
  const yushangEnabled = new Set(yushangOpts.kinds || ['weight','dayloss','drawdown','move']);
  const yushangPrefs = {level:'detail',privacy:{cost:true,shares:true,pnl:true,account:true},risk:{mode:'cash',amount:1000,single:30,sector:50,daily:5,drawdown:10,move:3}};
  const yushangStorage = yushangOpts.storage || {getItem:yushangKey => yushangDisk.get(yushangKey),
    setItem:(yushangKey,yushangValue) => yushangDisk.set(yushangKey,yushangValue),removeItem:yushangKey => yushangDisk.delete(yushangKey)};
  const yushangMake = () => yushangCreateRisk({storage:yushangStorage,now:() => yushangTime,
    has:yushangKind => yushangEnabled.has(yushangKind),emit:yushangEvent => {
      yushangEvents.push(yushangEvent); return yushangOpts.emit?.(yushangEvent);
    },
    sectorOf:yushangOpts.sectorOf || (() => '银行'),isTradeDay:yushangOpts.isTradeDay});
  const yushangQuote = (yushangSymbol,yushangPrice,yushangPatch = {}) => yushangQuotes.set(yushangSymbol,{
    symbol:yushangSymbol,price:yushangPrice,prev_close:100,quote_time:new Date(yushangTime).toISOString(),
    source:'tencent_quote',stale:false,currency:'CNY',price_basis:'source_snapshot',trading_status:'trading',...yushangPatch,
  });
  const yushangBook = (yushangFirst = 100,yushangSecond = 100,yushangPatch = {}) => {
    yushangQuote(YUSHANG_FIRST,yushangFirst,yushangPatch); yushangQuote(YUSHANG_SECOND,yushangSecond,yushangPatch);
  };
  let yushangRisk = yushangMake();
  const yushangSample = (yushangPatch = {}) => yushangRisk.sample({owner:'public-opaque-owner-fixture',prefs:yushangPrefs,
    positions:YUSHANG_POS,watch:[],quotes:yushangQuotes,...yushangPatch});
  return {events:yushangEvents,quotes:yushangQuotes,disk:yushangDisk,prefs:yushangPrefs,enabled:yushangEnabled,
    quote:yushangQuote,book:yushangBook,sample:yushangSample,advance:yushangMs => {yushangTime += yushangMs;},
    setTime:yushangValue => {yushangTime = yushangValue;},at:() => yushangTime,
    restart:() => {yushangRisk = yushangMake();},reset:() => yushangRisk.reset()};
}

test('cash denominator, both concentration reasons, drawdown/dayloss, and private field isolation',() => {
  const yushangF = yushangFixture({kinds:['weight','dayloss','drawdown']});
  yushangF.book();
  const yushangInitial = yushangF.sample();
  assert.equal(yushangInitial.status,'complete');
  yushangNear(yushangInitial.single,100/3); yushangNear(yushangInitial.sector,200/3);
  assert.equal(yushangInitial.daylossBasis,'first-comparable-snapshot');
  assert.deepEqual(yushangKinds(yushangF.events),['weight']);
  assert.deepEqual(yushangF.events[0].reasons,['个股集中度达到阈值','行业集中度达到阈值']);
  assert.match(yushangF.events[0].summary,/最高个股 600001：当前 33\.33%，阈值 30\.00%/);
  assert.match(yushangF.events[0].summary,/最高行业 银行：当前 66\.67%，阈值 50\.00%/);
  assert.match(yushangF.events[0].detail,/所填现金与全部登记持仓市值之和/);
  assert.doesNotMatch(yushangF.events[0].notice,/600001|银行|33\.33/);
  yushangF.advance(15_000); yushangF.book(115,115); yushangF.sample();
  yushangF.advance(15_000); yushangF.book(80,80);
  const yushangLoss = yushangF.sample();
  yushangNear(yushangLoss.dayloss,400/30); yushangNear(yushangLoss.drawdown,700/33);
  assert.deepEqual(yushangKinds(yushangF.events),['weight','dayloss','drawdown']);
  assert.deepEqual(yushangF.events[1].private,{account:'¥2600.00',pnl:'-¥400.00'});
  assert.deepEqual(yushangF.events[2].private,{account:'¥2600.00',pnl:'-¥700.00'});
  assert.match(yushangF.events[1].summary,/较当日首个完整快照下跌：当前 13\.33%，阈值 5\.00%/);
  assert.match(yushangF.events[2].summary,/较本交易日可比快照高水位回撤：当前 21\.21%，阈值 10\.00%/);
  for(const {private:yushangPrivate,...yushangEvent} of yushangF.events){
    assert.doesNotMatch(JSON.stringify(yushangEvent),/¥|2600|3000\.00|17\.75|22\.33|public-opaque|000001/);
    if(yushangEvent.kind!=='weight') assert.doesNotMatch(JSON.stringify(yushangEvent),/600001|银行/);
    assert.ok(yushangEvent.expires > yushangEvent.at);
  }
  for(const [yushangKey,yushangValue] of yushangF.disk){
    assert.doesNotMatch(yushangKey+yushangValue,/public-opaque|600001|000001|17\.75|22\.33|tencent_quote|"shares"|"cost"/);
  }
  yushangF.restart(); yushangF.sample();
  yushangF.advance(15_000); yushangF.book(75,75); yushangF.sample();
  assert.deepEqual(yushangKinds(yushangF.events),['weight','dayloss','drawdown']);
});

test('manual total gives concentration only; unknown sector does not count as a sector',() => {
  const yushangF = yushangFixture({sectorOf:yushangCode => yushangCode === '600001' ? '银行' : '未知'});
  yushangF.prefs.risk.mode = 'total'; yushangF.prefs.risk.amount = 2500;
  yushangF.prefs.level = 'minimal';
  yushangF.book();
  const yushangFirst = yushangF.sample();
  assert.equal(yushangFirst.status,'manual-total-weight-only');
  yushangNear(yushangFirst.single,40);
  assert.equal(yushangFirst.sector,null);
  assert.deepEqual(yushangF.events[0].reasons,['个股集中度达到阈值']);
  assert.match(yushangF.events[0].detail,/手填账户总资产；只反映已登记仓位/);
  assert.doesNotMatch(yushangF.events[0].detail,/银行|最高行业|000001|¥/);
  assert.equal('private' in yushangF.events[0],false);
  yushangF.advance(15_000); yushangF.book(70,80);
  const yushangSecond = yushangF.sample();
  assert.equal(yushangSecond.dayloss,null); assert.equal(yushangSecond.drawdown,null);
  assert.equal(yushangKinds(yushangF.events).some(yushangKind => ['dayloss','drawdown'].includes(yushangKind)),false);
  yushangF.prefs.risk.amount = 100;
  assert.equal(yushangF.sample().status,'unavailable');
  yushangF.prefs.risk.mode = 'cash'; yushangF.prefs.risk.amount = 0;
  assert.equal(yushangF.sample().status,'unavailable');
  yushangF.prefs.risk.amount = '1000';
  assert.equal(yushangF.sample().status,'unavailable');
});

test('missing, old, future, false provenance, suspended, duplicate or incompatible snapshots never produce a portfolio event',() => {
  const yushangCases = [
    {stale:true}, {stale:undefined}, {quote_time:null,updated_at:new Date(YUSHANG_DAY).toISOString()},
    {quote_time:new Date(YUSHANG_DAY+1000).toISOString()}, {quote_time:new Date(YUSHANG_DAY-121_000).toISOString()},
    {currency:'USD'}, {symbol:'sh600001'}, {price_basis:'previous_day_close'}, {price_basis:undefined},
    {source:'simulated_quote'}, {source:'source_fixture'}, {mock:true}, {simulated:true}, {synthetic:true},
    {source:''}, {price:'100'}, {price:Infinity}, {price:0}, {trading_status:'suspended'}, {status:'停牌'},
    {suspended:true}, {halted:true}, {tradable:false}, {volume:0}, {source:'authorized_alt',trading_status:undefined},
    {quote_time:new Date(YUSHANG_DAY-61_000).toISOString()}, {source:'authorized_alt'},
  ];
  for(const yushangPatch of yushangCases){
    const yushangF = yushangFixture(); yushangF.book(); yushangF.quote(YUSHANG_SECOND,100,yushangPatch);
    assert.equal(yushangF.sample().status,'unavailable',JSON.stringify(yushangPatch));
    assert.equal(yushangF.events.length,0);
  }
  const yushangF = yushangFixture(); yushangF.book();
  for(const yushangPositions of [[YUSHANG_POS[0],{code:'AAPL',shares:10}], [YUSHANG_POS[0],{code:'600001.SH',shares:10}],
    [{code:'600001',shares:'10'}], [{code:'600001',shares:10.1}], [{code:'600001',shares:-10}], [{code:'sh000001',shares:10}]]){
    assert.equal(yushangF.sample({positions:yushangPositions}).status,'unavailable');
  }
  assert.equal(yushangF.sample({quoteFrame:new Set([YUSHANG_FIRST])}).status,'unavailable');
  yushangF.quotes.delete(YUSHANG_SECOND);
  assert.equal(yushangF.sample().status,'unavailable');
  assert.equal(yushangF.events.length,0);
});

test('actual Tencent schema requires price progression rather than an advancing clock on a flat/suspended symbol',() => {
  const yushangF = yushangFixture({kinds:['weight']});
  const yushangWire = {trading_status:undefined,open:100,low:90,high:120};
  yushangF.book(100,100,yushangWire);
  assert.equal(yushangF.sample().status,'unavailable');
  yushangF.advance(15_000); yushangF.book(101,100,yushangWire);
  assert.equal(yushangF.sample().status,'unavailable');
  yushangF.advance(15_000); yushangF.book(102,101,yushangWire);
  assert.equal(yushangF.sample().status,'complete');
  yushangF.advance(15_000); yushangF.book(102,101,yushangWire);
  assert.equal(yushangF.sample().status,'unavailable');
  assert.deepEqual(yushangKinds(yushangF.events),['weight']);
  assert.equal(yushangF.events[0].guard(),false);
});

test('move uses unique quotes from both watch and positions, deduplicates and protects restart',() => {
  const yushangF = yushangFixture({kinds:['move']});
  const yushangArg = {positions:[YUSHANG_POS[0]],watch:[{code:'000001'},{code:'600001.SH'}]};
  yushangF.prefs.risk.mode = 'none';
  yushangF.book(); yushangF.sample(yushangArg); yushangF.sample(yushangArg);
  assert.equal(yushangF.events.length,0);
  yushangF.advance(15_000); yushangF.book(104,96);
  const yushangMove = yushangF.sample(yushangArg);
  assert.deepEqual(yushangMove.moves.map(yushangRow => yushangRow.code),['600001','000001']);
  yushangNear(yushangMove.moves[0].pct,4); yushangNear(yushangMove.moves[1].pct,-4);
  assert.deepEqual(yushangKinds(yushangF.events),['move','move']);
  assert.match(yushangF.events[0].notice,/上涨/); assert.match(yushangF.events[1].notice,/下跌/);
  assert.match(yushangF.events[0].detail,/600001 快速上涨：当前 4\.00%，阈值 3\.00%\n以相隔 15 秒/);
  assert.doesNotMatch(yushangF.events[0].notice,/600001|4\.00/);
  assert.equal('private' in yushangF.events[1],false);
  yushangF.sample(yushangArg);
  yushangF.restart(); yushangF.sample(yushangArg);
  yushangF.advance(15_000); yushangF.book(110,90); yushangF.sample(yushangArg);
  assert.equal(yushangF.events.length,2);
  for(const yushangValue of yushangF.disk.values()) assert.doesNotMatch(yushangValue,/600001|000001/);
});

test('move refuses stale, identical stamp mutation, gap, missing frame, newly enabled routes, source switch and lunch',() => {
  for(const yushangCase of ['same-stamp','missing','gap','source','disabled','lunch','low-duration']){
    const yushangF = yushangFixture({kinds:yushangCase === 'disabled' ? [] : ['move'],
      at:yushangCase === 'lunch' ? Date.parse('2026-12-21T11:29:50+08:00') : YUSHANG_DAY});
    const yushangArg = {positions:[],watch:[{code:'600001'}]};
    yushangF.quote(YUSHANG_FIRST,100); yushangF.sample(yushangArg);
    if(yushangCase === 'missing') yushangF.sample({...yushangArg,quoteFrame:new Set()});
    if(yushangCase === 'disabled') yushangF.enabled.add('move');
    const yushangInterval = {gap:121_000,lunch:5_420_000,'same-stamp':0,'low-duration':1000}[yushangCase] ?? 15_000;
    yushangF.advance(yushangInterval);
    yushangF.quote(YUSHANG_FIRST,110,yushangCase === 'source' ? {source:'verified_feed'} : {});
    yushangF.sample(yushangArg);
    assert.equal(yushangF.events.length,0,yushangCase);
  }
});

test('drawdown survives same-day restart, resets with holdings/cash/source/owner, and never crosses trading dates',() => {
  for(const yushangCase of ['reboot','holdings','cost','cash','source','owner','day']){
    const yushangF = yushangFixture({kinds:['drawdown']});
    yushangF.book(120,120); yushangF.sample();
    yushangF.advance(yushangCase === 'day' ? 86_400_000 : 15_000);
    let yushangArg = {}, yushangPatch = {};
    if(yushangCase === 'reboot') yushangF.restart();
    if(yushangCase === 'holdings') yushangArg = {positions:[{...YUSHANG_POS[0],shares:15},YUSHANG_POS[1]]};
    if(yushangCase === 'cost') yushangArg = {positions:[{...YUSHANG_POS[0],cost:45},YUSHANG_POS[1]]};
    if(yushangCase === 'cash') yushangF.prefs.risk.amount += 500;
    if(yushangCase === 'source') yushangPatch = {source:'verified_feed'};
    if(yushangCase === 'owner') yushangArg = {owner:'another-opaque-owner'};
    yushangF.book(75,75,yushangPatch);
    yushangF.sample(yushangArg);
    assert.equal(yushangF.events.length,yushangCase === 'reboot' ? 1 : 0,yushangCase);
  }
});

test('cash portfolio compares to yesterday only with matched prior scope and complete prev_close; overnight reboot retains protection',() => {
  const yushangF = yushangFixture({kinds:['dayloss']});
  yushangF.book(100,100); yushangF.sample();
  yushangF.setTime(YUSHANG_DAY+86_400_000-7_200_000); yushangF.sample(); // before the new session
  yushangF.restart();
  yushangF.setTime(YUSHANG_DAY+86_400_000); yushangF.book(85,85);
  const yushangOpening = yushangF.sample({positions:[...YUSHANG_POS].reverse()});
  assert.equal(yushangOpening.daylossBasis,'previous-close'); yushangNear(yushangOpening.dayloss,10);
  assert.equal(yushangOpening.drawdown,0);
  assert.deepEqual(yushangKinds(yushangF.events),['dayloss']);
  yushangF.advance(15_000); yushangF.book(80,80,{prev_close:null});
  assert.equal(yushangF.sample().dayloss,null);
  const yushangG = yushangFixture({kinds:['dayloss']});
  yushangG.book(100,100); yushangG.sample();
  yushangG.advance(86_400_000); yushangG.book(75,75,{prev_close:null});
  assert.equal(yushangG.sample().daylossBasis,'first-comparable-snapshot');
  assert.equal(yushangG.events.length,0);
});

test('disallowed route, explicit simulation gate, non-trading day, privacy revoke and reset invalidate pending events',() => {
  const yushangF = yushangFixture({kinds:[]});
  yushangF.book(); yushangF.sample(); assert.equal(yushangF.events.length,0);
  yushangF.enabled.add('weight');
  assert.equal(yushangF.sample({eligible:false}).status,'unavailable');
  assert.equal(yushangF.events.length,0);
  yushangF.sample();
  const yushangEvt = yushangF.events[0]; assert.equal(yushangEvt.guard(),true);
  yushangF.enabled.delete('weight'); assert.equal(yushangEvt.guard(),false);
  yushangF.enabled.add('weight'); yushangF.prefs.privacy.account=false; yushangF.sample();
  assert.equal(yushangEvt.guard(),false);
  yushangF.reset(); assert.equal(yushangEvt.guard(),false); assert.equal(yushangF.disk.size,0);
  yushangF.sample(); assert.equal('private' in yushangF.events[1],false);
  const yushangHoliday = yushangFixture({isTradeDay:() => false});
  yushangHoliday.book(); yushangHoliday.sample(); assert.equal(yushangHoliday.events.length,0);
  const yushangWeekend = yushangFixture({at:YUSHANG_DAY-86_400_000});
  yushangWeekend.book(); yushangWeekend.sample(); assert.equal(yushangWeekend.events.length,0);
});

test('classification arrives later, emits independent industry reason and filters untrusted labels',() => {
  let yushangLabel = 'https://fake.invalid/secret';
  const yushangF = yushangFixture({kinds:['weight'],sectorOf:() => yushangLabel});
  yushangF.book(); yushangF.sample();
  assert.deepEqual(yushangF.events[0].reasons,['个股集中度达到阈值']);
  assert.doesNotMatch(yushangF.events[0].detail,/fake|secret/);
  yushangLabel = '银行'; yushangF.sample();
  assert.deepEqual(yushangF.events[1].reasons,['行业集中度达到阈值']);
  assert.match(yushangF.events[1].summary,/最高行业 银行/);
  assert.doesNotMatch(yushangF.events[1].summary,/600001|000001/);
  assert.equal(yushangF.events[0].guard(),true);
  yushangF.restart(); yushangF.sample(); assert.equal(yushangF.events.length,2);
});

test('dispatcher null does not consume concentration trigger before an eligible window',() => {
  let yushangDeliverable = false;
  const yushangF = yushangFixture({kinds:['weight'],emit:() => yushangDeliverable ? Promise.resolve('fixture') : null});
  yushangF.book(); yushangF.sample();
  yushangDeliverable = true;
  yushangF.advance(15_000); yushangF.book(); yushangF.sample();
  yushangF.advance(15_000); yushangF.book(); yushangF.sample();
  assert.deepEqual(yushangKinds(yushangF.events),['weight','weight']);
  assert.equal(yushangF.events[0].key,yushangF.events[1].key);
});

test('bad or inaccessible storage stays local and restarts cold',() => {
  const yushangF = yushangFixture({storage:{getItem:() => 'malformed',setItem:() => {throw new Error('quota');},
    removeItem:() => {throw new Error('quota');}}});
  yushangF.book(); assert.equal(yushangF.sample().status,'complete');
  yushangF.reset(); yushangF.restart();
  yushangF.book(70,70); assert.equal(yushangF.sample().drawdown,0);
});
