import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

const yushangCode=readFileSync(new URL('../src/js/yushang-notify-news.js',import.meta.url),'utf8');
const {yushangCreateNewsAlerts}=await import('data:text/javascript;base64,'+Buffer.from(yushangCode).toString('base64'));
const YUSHANG_START=Date.parse('2026-12-20T10:00:00+08:00'),YUSHANG_M=60e3;
const yushangIso=yushangAt=>new Date(yushangAt).toISOString();
const yushangDrain=()=>new Promise(yushangDone=>queueMicrotask(yushangDone));
const yushangItem=(yushangPatch={})=>({id:'fixture-news',time:YUSHANG_START-5000,importance:4,imp:4,
  classificationStatus:'classified',yushangHasImportance:true,title:'测试电池产能消息',src:'样例财经',
  summary:'电芯配套速览',tickers:[{code:'600001'}],...yushangPatch});
const yushangRawHit=(yushangPatch={})=>({id:1,rule_id:2,rule:'不可外发的规则名',ticker:'600001',title:'样例规则命中',
  triggered_at:yushangIso(YUSHANG_START-1000),published_at:yushangIso(YUSHANG_START-5000),event_id:'fixture-news',story_id:'fixture-story',
  source:{name:'样例财经',url:'https://press.invalid/articles/news-1'},session:'intra',direction:1,sentiment:0.8,confidence:0.8,importance:4,price_at:1234,...yushangPatch});
function yushangRig(yushangKinds,yushangOptions={}){
  const yushangEvents=[],yushangRoutes=new Set(yushangKinds),yushangStorage=yushangOptions.storage||new Map();
  let yushangNow=yushangOptions.now??YUSHANG_START,yushangReady=true;
  const yushangAlerts=yushangCreateNewsAlerts({emit:yushangEvent=>yushangEvents.push(yushangEvent),
    has:yushangKind=>yushangRoutes.has(yushangKind)||(yushangRoutes.has('watch')&&['holding','watchlist'].includes(yushangKind)),
    now:()=>yushangNow,storage:{getItem:yushangKey=>yushangStorage.get(yushangKey),setItem:(yushangKey,yushangVal)=>yushangStorage.set(yushangKey,yushangVal)}});
  const yushangCtx={owner:'owner-fixture',since:yushangNow-10000,enabledAt:yushangNow-86400000,valid:()=>yushangReady,
    prefs:{level:'minimal',importance:4,offline:false,mergeMinutes:30,interests:[]},
    watch:[{code:'600001'}],positions:[{code:'000001',cost:9999999,shares:8181818}],staleByUrl:yushangRow=>yushangRow.url?.includes('old-historical')===true};
  return {alerts:yushangAlerts,ctx:yushangCtx,events:yushangEvents,storage:yushangStorage,routes:yushangRoutes,
    advance:yushangDelta=>{yushangNow+=yushangDelta;return yushangNow;},valid:yushangBool=>{yushangReady=yushangBool;}};
}

test('旧 watch 只含兼容短句与实际标的代码，分值和阈值按配置',async()=>{
  const yushangR=yushangRig(['watch']);
  yushangR.alerts.news(yushangItem({tickers:[{code:'SH600001'},{code:'000001.SZ'},{code:'600003'}]}),yushangR.ctx);
  await yushangDrain();
  const [yushangEvent]=yushangR.events;
  assert.equal(yushangEvent.variants.watch.notice,'关注标的 600001、000001 有重要新闻（4/5）。请在桌面查看详情。');
  assert.equal(yushangEvent.variants.watch.detail,yushangEvent.variants.watch.notice);
  assert.doesNotMatch(JSON.stringify(yushangEvent),/持仓|电池产能|配套速览|9999999|8181818|fixture-news/);
  yushangR.ctx.prefs.importance=5;
  yushangR.alerts.news(yushangItem({id:'fixture-low'}),yushangR.ctx);
  yushangR.alerts.news(yushangItem({id:'fixture-high',imp:5,importance:5}),yushangR.ctx);
  await yushangDrain();
  assert.equal(yushangR.events.length,2);
  assert.match(yushangR.events[1].variants.watch.notice,/（5\/5）/);
});

test('大级别、持仓、自选、行业、传导、共同事件按路由隔离并脱敏',async()=>{
  const yushangR=yushangRig(['major','holding','watchlist','industry','chain','common']);
  yushangR.ctx.prefs.level='detail';yushangR.ctx.prefs.interests=['新能源','AI应用'];
  yushangR.ctx.positions.push({code:'002594'});
  let yushangCheckIds=[];
  yushangR.ctx.verifyNews=async yushangRef=>{yushangCheckIds.push(yushangRef.id);return true;};
  yushangR.alerts.news(yushangItem({id:'fixture-with-story',storyId:'story-8',importance:5,imp:5,
    title:'公告（样例） @all https://bad.invalid/abc?apikey=secretFixture',summary:'例子 <at> @someone api_key: secretPass',
    tickers:[{code:'600001'},{code:'000001'},{code:'002594'}],sectorCodes:['sector.new_energy'],themes:['theme.ai_app'],
    sentiment:-0.65,directionConfidence:0.8,chain:[{node:'电池',confidence:0.8},{node:'整车',confidence:0.85},{node:'低置信节点',confidence:0.05}]}),yushangR.ctx);
  await yushangDrain();
  assert.equal(yushangR.events.length,1);
  const [yushangEvent]=yushangR.events;
  assert.deepEqual(yushangEvent.kinds,['major','holding','watchlist','industry','chain','common']);
  assert.deepEqual(yushangEvent.variants.holding.codes,['000001','002594']);
  assert.deepEqual(yushangEvent.variants.watchlist.codes,['600001']);
  assert.deepEqual(yushangEvent.variants.major.codes,[]);
  assert.match(yushangEvent.variants.industry.summary,/新能源.*AI 应用/);
  assert.match(yushangEvent.variants.chain.detail,/5\/5.*[\s\S]*来源：样例财经[\s\S]*发布时间：2026-12-20 09:59 北京时间[\s\S]*影响方向（标注推断）：偏负[\s\S]*电池 → 整车/);
  assert.doesNotMatch(JSON.stringify(yushangEvent.variants.major),/持仓|000001|002594|secret|http|@|低置信节点/);
  assert.equal(await yushangEvent.verify(),true);
  assert.deepEqual(yushangCheckIds,['fixture-with-story']);
  yushangR.alerts.reset();assert.equal(yushangEvent.guard(),false);assert.equal(await yushangEvent.verify(),false);
});

test('乱序晚到标注、旧闻、未知时间、低关联、无权限与模拟一律挡住',async()=>{
  const yushangR=yushangRig(['holding','watchlist','major']);
  for(const yushangPatch of [{time:null},{time:YUSHANG_START+1},{time:yushangR.ctx.since},{time:YUSHANG_START-24*YUSHANG_M},
    {sim:true},{pending:true},{classificationStatus:'non_finance'},{classificationStatus:undefined},{classificationStatus:'unannotated'},
    {rel:0.1},{url:'https://press.invalid/old-historical'},{yushangHasImportance:false},{importance:4.8},{importance:3},
    {yushangAnnotationAt:YUSHANG_START+1}])yushangR.alerts.news(yushangItem(yushangPatch),yushangR.ctx);
  yushangR.valid(false);yushangR.alerts.news(yushangItem(),yushangR.ctx);yushangR.valid(true);
  await yushangDrain();assert.equal(yushangR.events.length,0);
  yushangR.alerts.news(yushangItem({id:'fixture-late:1',pending:true,classificationStatus:'unannotated'}),yushangR.ctx);
  yushangR.alerts.news(yushangItem({id:'fixture-late:2',yushangAnnotationAt:YUSHANG_START-1}),yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,1);
  yushangR.alerts.news(yushangItem({id:'fixture-late:2',yushangAnnotationAt:YUSHANG_START-1}),yushangR.ctx);
  yushangR.ctx.verifyNews=async()=>false;
  yushangR.alerts.news(yushangItem({id:'fixture-no-access'}),yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,2);assert.equal(await yushangR.events[1].verify(),false);
});

test('事件 ID、稳定稿件 ID、原文 URL 合并，并仅接受实质性进展更新',async()=>{
  const yushangR=yushangRig(['watchlist','major']);
  yushangR.alerts.news(yushangItem({storyId:'event-a',id:'wire-id:1',url:'https://press.invalid/p?id=123&utm_source=one'}),yushangR.ctx);
  yushangR.alerts.news(yushangItem({id:'different-id',url:'https://press.invalid/p?utm_source=two&id=123#footer'}),yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,1);
  yushangR.alerts.news(yushangItem({storyId:'event-a',id:'another-copy'}),yushangR.ctx);
  yushangR.alerts.news(yushangItem({storyId:'event-a',id:'wire-id:2',title:'只调整措辞'}),yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,1);
  const yushangTime=yushangR.advance(2000);
  yushangR.alerts.news(yushangItem({storyId:'event-a',id:'wire-id:3',importance:5,yushangAi:{certainty:'confirmed'},yushangAnnotationAt:yushangTime-1}),yushangR.ctx);
  await yushangDrain();
  assert.equal(yushangR.events.length,2);assert.match(yushangR.events[1].key,/^news:.*:update:/);
  assert.deepEqual(yushangR.events[1].kinds,['major','watchlist']);
  yushangR.alerts.news(yushangItem({storyId:'event-a',id:'wire-id:4',importance:5,yushangAi:{certainty:'confirmed'},yushangAnnotationAt:yushangTime}),yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,2);
});

test('同一事件不同报道关联两只实际持仓，只发一条共同事件并验证两篇',async()=>{
  const yushangR=yushangRig(['common']);yushangR.ctx.positions.push({code:'002594'},{code:'600001',sim:true});
  const yushangSeen=[];yushangR.ctx.verifyNews=async yushangRef=>{yushangSeen.push(yushangRef.id);return true;};
  yushangR.alerts.news(yushangItem({storyId:'event-common',id:'related-a',tickers:[{code:'000001'}]}),yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,0);
  yushangR.alerts.news(yushangItem({storyId:'event-common',id:'related-b',tickers:[{code:'002594'}]}),yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,1);
  assert.deepEqual(yushangR.events[0].variants.common.codes,['000001','002594']);
  assert.equal(await yushangR.events[0].verify(),true);
  assert.deepEqual(yushangSeen.sort(),['related-a','related-b']);
});

test('按实际 rule hit wire：联合一条、缺新闻仍可核验单独触发、未知证据关闭',async()=>{
  const yushangR=yushangRig(['intel','watchlist']);
  yushangR.ctx.prefs.level='detail';
  yushangR.alerts.news(yushangItem({storyId:'fixture-story',id:'fixture-news:1'}),yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,0,'给规则轮询留合并时间');
  yushangR.alerts.hit(yushangRawHit(),yushangR.ctx);
  yushangR.alerts.hit(yushangRawHit({id:2,ticker:'002594'}),yushangR.ctx);
  await yushangDrain();
  assert.deepEqual(yushangR.events[0].kinds,['watchlist','intel']);
  assert.deepEqual(yushangR.events[0].variants.intel.codes,['002594','600001']);
  assert.doesNotMatch(JSON.stringify(yushangR.events[0]),/不可外发的规则名|1234/);
  const yushangSolo=yushangRig(['intel']);
  const yushangSeen=[];yushangSolo.ctx.verifyNews=async yushangRef=>{yushangSeen.push(yushangRef.id);return true;};
  yushangSolo.alerts.hit(yushangRawHit({importance:5}),yushangSolo.ctx);
  await yushangDrain();assert.equal(yushangSolo.events.length,1);assert.deepEqual(yushangSolo.events[0].kinds,['intel']);
  assert.equal(await yushangSolo.events[0].verify(),true);assert.deepEqual(yushangSeen,['fixture-news']);
  const yushangHitFirst=yushangRig(['intel','watchlist']);
  yushangHitFirst.ctx.verifyNews=async()=>true;
  yushangHitFirst.alerts.hit(yushangRawHit(),yushangHitFirst.ctx);
  await yushangDrain();assert.equal(yushangHitFirst.events.length,0,'先有命中时给已有新闻轮询留合并时间');
  yushangHitFirst.advance(5000);
  yushangHitFirst.alerts.news(yushangItem({storyId:'fixture-story'}),yushangHitFirst.ctx);
  await yushangDrain();assert.equal(yushangHitFirst.events.length,1);
  assert.deepEqual(yushangHitFirst.events[0].kinds,['watchlist','intel']);
  const yushangClosed=yushangRig(['intel']);
  yushangClosed.alerts.hit(yushangRawHit(),yushangClosed.ctx);
  await yushangDrain();assert.equal(yushangClosed.events.length,0);
  for(const yushangPatch of [{triggered_at:'2026-12-20'},{published_at:null},{published_at:yushangIso(YUSHANG_START-2*YUSHANG_M)},
    {importance:null},{importance:3},{classification_status:'non_finance'},{pending_annotation:true},{event_id:'ysv_1111_xyz'}]){
    yushangSolo.alerts.hit(yushangRawHit(yushangPatch),yushangSolo.ctx);
  }
  await yushangDrain();assert.equal(yushangSolo.events.length,1);
  yushangClosed.alerts.pulse([yushangItem()],yushangClosed.ctx);
  await yushangDrain();assert.equal(yushangClosed.events.length,1,'单独订阅规则也可从实际新稿证明命中');
});

test('离线：明确选择、同 owner 同启用屏障、只合并主服务、首次与复连不补普通消息',async()=>{
  const yushangR=yushangRig(['offline','watchlist']);
  yushangR.ctx.prefs.offline=true;
  const yushangOld=yushangItem({time:YUSHANG_START-15000,id:'offline-first'});
  yushangR.alerts.pulse([yushangOld],yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,0);
  const yushangResume=yushangR.advance(6*YUSHANG_M),yushangOldCtx=yushangR.ctx;
  const yushangNewCtx={...yushangOldCtx,since:yushangResume-1000};
  const yushangGap=[yushangItem({id:'offline-valid',time:yushangResume-2*YUSHANG_M,storyId:'offline-story'}),
    yushangItem({id:'offline-copy',time:yushangResume-2*YUSHANG_M+1,storyId:'offline-story'}),
    yushangItem({id:'ysv_0123456789abcdef0123456789abcdef_extra',time:yushangResume-3*YUSHANG_M}),
    yushangItem({id:'offline-pending',time:yushangResume-3*YUSHANG_M,pending:true})];
  yushangR.alerts.reset();
  yushangR.alerts.pulse(yushangGap,yushangNewCtx);
  yushangR.alerts.pulse(yushangGap,yushangNewCtx);
  for(const yushangRef of yushangGap)yushangR.alerts.news(yushangRef,yushangNewCtx);
  await yushangDrain();
  assert.deepEqual(yushangR.events.map(yushangEvent=>yushangEvent.kind),['offline']);
  assert.match(yushangR.events[0].notice,/1 条重要财经事件/);
  assert.doesNotMatch(JSON.stringify([...yushangR.storage]),/owner-fixture|offline-valid|测试电池|600001|https:/);
  const yushangClock=yushangR.advance(5*YUSHANG_M);
  yushangR.alerts.pulse([yushangItem({time:yushangClock-2*YUSHANG_M})],{...yushangNewCtx,owner:'other-owner',since:yushangClock-1000});
  yushangR.alerts.pulse([yushangItem({time:yushangClock-2*YUSHANG_M})],{...yushangNewCtx,enabledAt:yushangClock-1000,since:yushangClock-1000});
  await yushangDrain();assert.equal(yushangR.events.length,1);
});

test('行业/题材脉冲：不同事件、阈值、情绪、冷却、许可验证',async()=>{
  const yushangR=yushangRig(['sector']);yushangR.ctx.since=YUSHANG_START-14*YUSHANG_M;
  yushangR.ctx.verifyNews=async yushangRef=>!yushangRef.id.endsWith('2');
  const yushangSnap=[0,1,2].flatMap(yushangI=>[
    yushangItem({id:'before-'+yushangI,time:YUSHANG_START-(20+yushangI)*YUSHANG_M,themes:['theme.robot'],sentiment:-0.65}),
    yushangItem({id:'current-'+yushangI,time:YUSHANG_START-(5+yushangI)*YUSHANG_M,themes:['theme.robot'],sentiment:0.65})]);
  for(const yushangI of [0,1,2,3])yushangSnap.push(yushangItem({id:'heat-'+yushangI,time:YUSHANG_START-(2+yushangI)*YUSHANG_M,sectorCodes:['sector.new_energy'],storyId:'heat-story-'+yushangI}));
  yushangSnap.push(yushangItem({id:'heat-copy',time:YUSHANG_START-4000,sectorCodes:['sector.new_energy'],storyId:'heat-story-1'}));
  yushangR.alerts.pulse(yushangSnap,yushangR.ctx);yushangR.alerts.pulse(yushangSnap,yushangR.ctx);
  await yushangDrain();assert.equal(yushangR.events.length,1);
  const [yushangEvent]=yushangR.events;
  assert.match(yushangEvent.summary,/新能源.*4 起/);assert.match(yushangEvent.summary,/机器人.*新闻情绪转向偏正/);
  assert.equal(await yushangEvent.verify(),false);
  yushangR.advance(5*YUSHANG_M);yushangR.alerts.pulse(yushangSnap,yushangR.ctx);assert.equal(yushangR.events.length,1);
});
