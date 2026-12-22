// The same entry points called by app.js and the real dispatcher. All transports are inert.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {buildSync} from 'esbuild';
import {webcrypto} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const yushangApp=readFileSync(new URL('../src/js/app.js',import.meta.url),'utf8');
const yushangBundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/js/yushang-notify-center.js',import.meta.url))],format:'iife',globalName:'YushangCenter',bundle:true,write:false}).outputFiles[0].text;
function yushangSlice(yushangStart,yushangEnd){
  const yushangI=yushangApp.indexOf(yushangStart),yushangJ=yushangApp.indexOf(yushangEnd,yushangI+1);assert(yushangI>0&&yushangJ>yushangI);return yushangApp.slice(yushangI,yushangJ);
}
const yushangHarness=`${yushangBundle}
const {YUSHANG_NOTIFY_NAMES,yushangCreateCenter,yushangNotifyPrefs,yushangNotifySlot,yushangNotifyRoutes,yushangTaskEvent}=YushangCenter;
const window={localStorage},isTauri=true,GRAV=null;
const YUSHANG_SAVED_WEBHOOK='__pulse_selfhosted_saved_webhook__';
let yushangConfigReady=true,yushangSavingConfig=false,yushangDataGeneration=1;
const yushangQuoteBook=new Map(),yushangCnDayState=()=> 'trade',isCnTradingAt=()=>true;
const $=()=>({replaceChildren(){}}),document={createElement:()=>({dataset:{}})},fmtCnTime=()=>'',toast=()=>{},nameOf=()=>'',staleByUrl=()=>false;
const yushangEndpoints=()=>[{id:'primary'}],yushangRouteId=raw=>({raw,service:'primary'}),baseIdOf=v=>String(v).split(':')[0];
const yushangFeedRequest=(_service,path)=>nhGet(path);
${yushangSlice('const YUSHANG_CN_OFFSET=','function yushangIsDateKey(')}
${yushangSlice('const YUSHANG_QUOTE_MAX_AGE=', 'function yushangSyncStockQuote(')}
${yushangSlice('function posAlertHits(', '/* 大图 K 线')}
${yushangSlice('/* yushang-personal-core:start','/* ================= 盘中快评')}
yushangPushSince=Date.now()-300000;
state.cfg.push=yushangPushConfig(state.cfg.push);
yushangStartCenter();yushangNotifyBarrier(false);
({tick:()=>yushangPushCenter.tick(state.news,yushangNotifyInputs()),notify:yushangPersonalPush,news:yushangMaybePushWatch,check:checkPosAlerts,
  sample:(frame)=>yushangNotifySample(frame),book:yushangQuoteBook,drain:async()=>{await Promise.resolve();await yushangPushCenter.drain()},
  change:()=>{++yushangDataGeneration},failure:yushangNotifyFailed})`;
const yushangStart=Date.parse('2026-12-18T10:00:00+08:00');
const yushangWecom='__pulse_selfhosted_saved_webhook__',yushangFeishu='__pulse_selfhosted_saved_webhook_feishu__',yushangDing='__pulse_selfhosted_saved_webhook_dingtalk__';
function yushangFixture(yushangMain,yushangExtra=[],yushangPrefs={}){
  let yushangAt=yushangStart;const yushangRequests=[],yushangPushes=[],yushangData=new Map(),yushangInbox=[];
  const yushangState={cfg:{yushang_notify_scope:'a'.repeat(32),push:{enabled:true,url:yushangWecom,platform:'wecom',kinds:yushangMain,
    yushang_routes:yushangExtra.map(([platform,kinds])=>({platform,url:`__pulse_selfhosted_saved_webhook_${platform}__`,kinds})),
    yushang_prefs:{level:'detail',...yushangPrefs}}},live:true,diag:{rest:'ok'},positions:[],watch:[],news:[],byBaseId:new Map(),_industryFull:{'600001':'金融'}};
  const yushangResult={requests:yushangRequests,pushes:yushangPushes,ls:yushangData,inbox:yushangInbox,state:yushangState,
    advance:ms=>yushangAt+=ms,stamp:()=>new Date(yushangAt).toISOString(),read:async path=>({id:path.split('/').pop()})};
  const yushangAPI=runInNewContext(yushangHarness,{
    URL,URLSearchParams,TextEncoder,crypto:webcrypto,state:yushangState,queueMicrotask,clearTimeout,setInterval:()=>{},
    Date:class extends Date{static now(){return yushangAt}},setTimeout:(f,t)=>{yushangAt+=t;queueMicrotask(f)},
    localStorage:{getItem:k=>yushangData.get(k)??null,setItem:(k,v)=>yushangData.set(k,v),removeItem:k=>yushangData.delete(k)},
    navigator:{locks:{request:async(_name,run)=>run()}},inboxAdd:o=>yushangInbox.push(o),
    nhGet:async path=>{yushangRequests.push(path);return yushangResult.read(path)},
    invoke:async (cmd,args)=>{yushangPushes.push({cmd,...args});return {status:200,body:JSON.stringify({accepted:true,code:'ok',retryable:false})}},
  });
  yushangResult.api=yushangAPI;yushangResult.advance(65000);return yushangResult;
}
const yushangMessage=yushangRequest=>{const b=JSON.parse(yushangRequest.body);return b.content?.text||b.text?.content||''};
const yushangReport=(f,extra='')=>({type:'premarket',date:'2026-12-18',generated_at:f.stamp(),text:'# 盘前早报 · 2026-12-18\n\n观察截止：2026-12-18 07:40:00（北京时间）。\n\n原报告正文'+extra});

test('公共早报仅在订阅渠道消费，同一正文不重复，私有标记不外发',async()=>{
  const f=yushangFixture(['pre'],[['feishu',['pre']],['dingtalk',['midday']]],{report:'summary'});
  const r=yushangReport(f,'（N01） https://example.invalid/path @all');
  f.read=async path=>path.includes('type=premarket')?r:null;
  await f.api.tick();await f.api.drain();f.advance(180000);await f.api.tick();await f.api.drain();
  assert.deepEqual(f.pushes.map(a=>a.url).sort(),[yushangWecom,yushangFeishu].sort());
  for(const p of f.pushes){assert.equal(p.cmd,'http_request');assert.equal(p.method,'POST');assert.match(yushangMessage(p),/原报告正文/);assert.doesNotMatch(p.body,/N01|@all|https:/)}
  assert(f.requests.every(p=>p.startsWith('/v1/briefing')));assert.equal(f.inbox.length,1);
  assert(!JSON.stringify([...f.ls]).includes('原报告正文'));
});
test('发前撤权、正文换版或换服务时不发，且不触发写入或 AI',async()=>{
  for(const mode of ['revoke','revise','change']){
    const f=yushangFixture(['pre'],[],{report:'full'}),r=yushangReport(f);let n=0;
    f.read=async()=>{if(!n++)return r;if(mode==='change')f.api.change();if(mode==='revoke')throw Object.assign(Error(),{status:403});return mode==='revise'?{...r,text:r.text+'新版'}:r};
    await f.api.tick();await f.api.drain();assert.equal(f.pushes.length,0);assert.equal(n,2);
  }
});
test('新闻多命中：自选、持仓和公共路分开，不混发私人标记',async()=>{
  const f=yushangFixture(['major'],[['feishu',['holding']],['dingtalk',['watchlist']]]);
  f.state.positions=[{code:'600001',shares:399123,cost:888.12}];f.state.watch=[{code:'600002'}];
  const item={id:'rss-'+'3'.repeat(64),time:Date.parse(f.stamp()),importance:5,imp:5,title:'例子：公司更新',summary:'更新摘要',src:'样例新闻',url:'https://example.invalid/n1',tickers:[{code:'600001'},{code:'600002'}],classificationStatus:'classified'};
  f.api.news(item);f.api.news({...item,id:'rss-'+'4'.repeat(64)});await f.api.drain();
  const routes=Object.fromEntries(f.pushes.map(p=>[p.url,yushangMessage(p)]));assert.equal(f.pushes.length,3);
  assert.match(routes[yushangWecom],/更新摘要/);assert.doesNotMatch(routes[yushangWecom],/持仓|600001|600002|399123/);
  assert.match(routes[yushangFeishu],/600001/);assert.doesNotMatch(routes[yushangFeishu],/600002|888\.12/);
  assert.match(routes[yushangDing],/600002/);assert.doesNotMatch(routes[yushangDing],/600001|399123/);
  assert(f.requests.every(p=>/^\/v1\/news\/rss-[34]{64}$/.test(p)));
});
test('止盈止损：仅允许的私有字段可出现在对应消息，行情过时不发',async()=>{
  for(const stale of [true,false]){
    const f=yushangFixture(['sl'],[['feishu',['tp']]],{privacy:{cost:false,shares:false,pnl:true,account:false}});
    f.state.positions=[{code:'600001',real:true,realPx:90,cost:100,shares:1234,yushangQuote:{symbol:'sh600001',quote_time:f.stamp(),stale,price:90}}];
    f.api.check();await f.api.drain();f.api.check();await f.api.drain();
    assert.equal(f.pushes.length,stale?0:1);if(stale)continue;
    assert.equal(f.pushes[0].url,yushangWecom);assert.match(f.pushes[0].body,/持仓盈亏：-12340.00/);assert.doesNotMatch(f.pushes[0].body,/持仓数量|持仓成本|账户金额/);
    assert.doesNotMatch(JSON.stringify([...f.ls]),/12340|600001/);
  }
});
test('组合：仅使用同帧可交易报价计算，群通知不含账户金额，私有数据不发往采集端',async()=>{
  const f=yushangFixture(['weight'],[],{risk:{mode:'cash',amount:13579,single:30,sector:50}});
  f.state.positions=[{code:'600001',shares:1000,cost:123}];
  f.api.book.set('sh600001',{symbol:'sh600001',source:'tencent_quote',price:100,prev_close:100,stale:false,quote_time:f.stamp(),currency:'CNY',price_basis:'source_snapshot',is_trading:true});
  f.api.sample(new Set());await f.api.drain();assert.equal(f.pushes.length,0);
  f.api.sample(new Set(['sh600001']));await f.api.drain();assert.equal(f.pushes.length,1);
  assert.match(f.pushes[0].body,/最高个股 600001/);assert.doesNotMatch(f.pushes[0].body,/13579|113579|账户金额|持仓数量/);assert.equal(f.requests.length,0);
});
test('已生成快评和研报内容仅发各自订阅渠道，失败不外发原始错误',async()=>{
  const f=yushangFixture(['flash'],[['feishu',['research']],['dingtalk',['taskfail']]]);
  await f.api.notify('flash',{trigger:'cluster',analysis:'能源成本影响下游交付'});
  await f.api.notify('research',{code:'600001',eventId:'report-01',thesis:'订单正在兑现',risk:'原料上涨'});
  f.api.failure('深度研报');await f.api.drain();assert.equal(f.pushes.length,3);assert.equal(f.requests.length,0);
  const routes=Object.fromEntries(f.pushes.map(p=>[p.url,yushangMessage(p)]));assert.match(routes[yushangWecom],/影响下游/);assert.match(routes[yushangFeishu],/订单正在兑现.*\n关注风险：原料上涨/);assert.match(routes[yushangDing],/未完成/);
});
