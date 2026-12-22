import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const yushangSource=await readFile(new URL('../src/js/yushang-notify-dispatch.js',import.meta.url));
const {yushangCreateDispatch}=await import('data:text/javascript;base64,'+yushangSource.toString('base64'));
const YUSHANG_SAVED='__pulse_selfhosted_saved_webhook__';
const YUSHANG_T0=Date.parse('2026-12-20T10:00:00+08:00');
const YUSHANG_OK={outcome:'accepted',status:200,attempts:1};
const YUSHANG_SKIP={outcome:'skipped',status:null,attempts:0};
const yushangExtra=(yushangPlatform,yushangKinds)=>({platform:yushangPlatform,url:`__pulse_selfhosted_saved_webhook_${yushangPlatform}__`,kinds:yushangKinds});
const yushangTick=()=>new Promise(yushangResolve=>setImmediate(yushangResolve));
const yushangDeferred=()=>{
  let yushangResolve;
  const yushangPromise=new Promise(yushangDone=>{yushangResolve=yushangDone;});
  return {promise:yushangPromise,resolve:yushangResolve};
};
function yushangHarness(yushangOptions={}){
  let yushangClock=YUSHANG_T0;
  const yushangMap=new Map(),yushangCalls=[],yushangReceipts=[];
  const yushangStorage=yushangOptions.storage??{
    getItem:yushangKey=>yushangMap.get(yushangKey)??null,
    setItem:(yushangKey,yushangValue)=>yushangMap.set(yushangKey,yushangValue),
  };
  const yushangContext={cfg:{enabled:true,platform:'wecom',url:YUSHANG_SAVED,kinds:['major'],start:'00:00',end:'00:00',...yushangOptions.cfg},
    owner:'anon_serviceA_subjectA',version:1,allowed:true,ready:true};
  const yushangSend=yushangOptions.send??(async yushangArgs=>{
    if(!yushangArgs.active()||!await yushangArgs.verify()||!yushangArgs.active())return YUSHANG_SKIP;
    yushangCalls.push(yushangArgs);yushangClock+=4000;return YUSHANG_OK;
  });
  const yushangCreate=()=>yushangCreateDispatch({getContext:()=>yushangContext,storage:yushangStorage,
    now:()=>yushangClock,send:yushangSend,record:(...yushangArgs)=>yushangReceipts.push(yushangArgs)});
  const yushangEvent=(yushangPatch={})=>({kind:'major',key:'fixture:event:opaque-id-37',at:yushangClock,expires:yushangClock+600000,
    title:'模拟标题',notice:'模拟通知，请在桌面查看。',summary:'模拟摘要',detail:'模拟详细字段',...yushangPatch});
  return {dispatcher:yushangCreate(),create:yushangCreate,ctx:yushangContext,calls:yushangCalls,event:yushangEvent,map:yushangMap,receipts:yushangReceipts,
    clock:()=>yushangClock,advance:(yushangMs=4000)=>{yushangClock+=yushangMs;}};
}

test('全局开关、空列表、逐路占位符、跨夜及等时全天沿用北京时间',async()=>{
  const yushangH=yushangHarness({cfg:{url:'https://fixture.invalid/not-a-placeholder',kinds:['major'],
    yushang_routes:[yushangExtra('feishu',['major']),{...yushangExtra('dingtalk',['major']),url:YUSHANG_SAVED}],start:'22:00',end:'06:00'}});
  assert.equal(yushangH.dispatcher.has('major'),true);
  assert.equal(yushangH.dispatcher.emit(yushangH.event()),null);
  yushangH.advance(14*3600000); // 00:00 Beijing
  assert.equal((await yushangH.dispatcher.emit(yushangH.event())).outcome,'accepted');
  assert.deepEqual(yushangH.calls.map(({platform,url})=>[platform,url]),[['feishu',yushangExtra('feishu',[]).url]]);
  yushangH.advance(6*3600000-4000); // end is exclusive
  assert.equal(yushangH.dispatcher.emit(yushangH.event({key:'at-end'})),null);
  Object.assign(yushangH.ctx.cfg,{start:'09:00',end:'09:00',kinds:[],url:YUSHANG_SAVED,yushang_routes:[]});
  assert.equal(yushangH.dispatcher.has('major'),false);
  assert.equal(yushangH.dispatcher.emit(yushangH.event({key:'empty'})),null);
  yushangH.ctx.cfg.kinds=['major'];yushangH.ctx.ready=false;
  assert.equal(yushangH.dispatcher.has('major'),true,'has is subscription discovery, not timing/transport readiness');
  assert.equal(yushangH.dispatcher.emit(yushangH.event({key:'not-ready'})),null);
  yushangH.ctx.ready=true;yushangH.ctx.allowed=false;
  assert.equal(yushangH.dispatcher.emit(yushangH.event({key:'not-allowed'})),null);
  yushangH.ctx.allowed=true;yushangH.ctx.cfg.start='bad';
  assert.equal(yushangH.dispatcher.emit(yushangH.event({key:'malformed-time'})),null);
  yushangH.ctx.cfg.start='09:00';yushangH.ctx.cfg.enabled=false;
  assert.equal(yushangH.dispatcher.has('major'),false);
  assert.equal(yushangH.dispatcher.emit(yushangH.event({key:'disabled'})),null);
  Object.assign(yushangH.ctx.cfg,{enabled:true,yushang_routes:[yushangExtra('wecom',['major'])]});
  assert.equal(yushangH.dispatcher.emit(yushangH.event({key:'duplicate-platform'})),null);
});

test('旧 watch 与 price 别名、缺省旧分类、离线双开关',async()=>{
  const yushangH=yushangHarness({cfg:{yushang_routes:[yushangExtra('feishu',['pct','offline'])]}});
  delete yushangH.ctx.cfg.kinds;
  assert.equal(yushangH.dispatcher.has('watchlist'),true);
  assert.equal(yushangH.dispatcher.has('holding'),true);
  assert.equal(yushangH.dispatcher.has('briefing'),true);
  assert.equal(yushangH.dispatcher.has('offline'),false);
  await yushangH.dispatcher.emit(yushangH.event({kind:'holding',notice:'持仓命中（5/5）',codes:['600000'],summary:'新内容不发'}));
  assert.match(yushangH.calls[0].text,/自选／持仓新闻.*\n关注标的 600000 有重要新闻（5\/5）/u);
  assert.doesNotMatch(yushangH.calls[0].text,/持仓命中|新内容/u);
  yushangH.ctx.cfg.kinds=['price'];
  assert.equal(yushangH.dispatcher.has('pct'),true);
  assert.equal(yushangH.dispatcher.has('px'),false);
  await yushangH.dispatcher.emit(yushangH.event({kind:'price',key:'legacy-pct',kinds:['price','pct'],notice:'模拟涨跌幅触发'}));
  assert.deepEqual(yushangH.calls.slice(1).map(({platform,kind})=>[platform,kind]),[['wecom','pct'],['feishu','pct']]);
  await yushangH.dispatcher.emit(yushangH.event({kind:'price',key:'legacy-px'}));
  assert.deepEqual(yushangH.calls.slice(3).map(({platform,kind})=>[platform,kind]),[['wecom','price']]);
  assert.equal(yushangH.dispatcher.emit(yushangH.event({kind:'offline',key:'offline'})),null);
  yushangH.ctx.cfg.yushang_prefs={offline:true};
  assert.equal(yushangH.dispatcher.has('offline'),true);
  await yushangH.dispatcher.emit(yushangH.event({kind:'offline',key:'offline'}));
  assert.equal(yushangH.calls.at(-1).platform,'feishu');
});

test('多重命中按渠道挑 variant，major 不复用持仓或未分流字段，安全记录只含结果',async()=>{
  const yushangH=yushangHarness({cfg:{kinds:['major'],yushang_routes:[yushangExtra('feishu',['holding']),yushangExtra('dingtalk',['watchlist'])],
    yushang_prefs:{level:'detail',privacy:{cost:true,shares:false,pnl:true,account:true}}}});
  const yushangEvent=yushangH.event({kind:'holding',kinds:['holding','major','watchlist'],codes:['600999'],summary:'未分流总摘要',
    variants:{major:{notice:'公共通知',title:'公共标题',detail:'公开详情',codes:['600000']},
      holding:{notice:'持仓通知',title:'持仓标题',summary:'持仓摘要',detail:'持仓详情',codes:['600111']},
      watchlist:{notice:'自选通知',title:'自选标题',detail:'自选详情',codes:['600222']}},
    reasons:['任意原因不要进入消息'],private:{cost:'¥17.25/股',shares:'999999股',pnl:'+300 CNY',account:'https://credential.fake/'}});
  const yushangResult=await yushangH.dispatcher.emit(yushangEvent);
  assert.equal(yushangResult.outcome,'accepted');
  const yushangByPlatform=Object.fromEntries(yushangH.calls.map(({platform,text})=>[platform,text]));
  assert.match(yushangByPlatform.wecom,/公共标题.*\n公开详情.*\n相关标的：600000/u);
  assert.doesNotMatch(yushangByPlatform.wecom,/持仓|自选|600111|600222|600999|17\.25|300 CNY|任意原因/u);
  assert.match(yushangByPlatform.feishu,/持仓详情[\s\S]*600111[\s\S]*持仓盈亏：\+300 CNY/u);
  assert.doesNotMatch(yushangByPlatform.feishu,/999999|credential|600999|任意原因/u);
  assert.match(yushangByPlatform.dingtalk,/自选详情/u);
  assert.doesNotMatch(yushangByPlatform.dingtalk,/持仓|账户|\+300/u);
  assert.equal(yushangH.dispatcher.emit({...yushangEvent,key:'unscoped',variants:undefined}),null);
  yushangH.receipts.forEach(([, ,yushangReceipt])=>assert.deepEqual(yushangReceipt,YUSHANG_OK));
  const yushangStored=[...yushangH.map.values()].join();
  assert.doesNotMatch(yushangStored,/opaque-id|anon_service|公共详情|600111|credential|webhook/u);
  assert.equal(Object.keys(JSON.parse(yushangStored).keys).length,3);
});

test('旧 watch 聚合两组代码，新分类只显示本路授权的命中标签',async()=>{
  const yushangH=yushangHarness({cfg:{kinds:['watch'],yushang_routes:[yushangExtra('feishu',['holding','watchlist','major']),yushangExtra('dingtalk',['major','watchlist'])]}});
  const yushangEvent=yushangH.event({kind:'holding',kinds:['holding','watchlist','major'],variants:{
    watch:{notice:'关注标的命中（5/5）',summary:'两组关注标的',codes:['600001','600002']},
    holding:{notice:'持仓通知（5/5）',summary:'持仓摘要',codes:['600001']},
    watchlist:{notice:'自选通知（5/5）',summary:'自选摘要',codes:['600002']},
    major:{notice:'重大新闻',summary:'公共摘要',codes:['600003']}}});
  await yushangH.dispatcher.emit(yushangEvent);
  assert.match(yushangH.calls.find(({platform})=>platform==='wecom').text,/关注标的 600001、600002 有重要新闻（5\/5）/u);
  assert.doesNotMatch(yushangH.calls.find(({platform})=>platform==='feishu').text,/命中：|摘要/u);
  yushangH.ctx.cfg.yushang_prefs={level:'standard'};
  await yushangH.dispatcher.emit({...yushangEvent,key:'rich'});
  const yushangByPlatform=Object.fromEntries(yushangH.calls.map(({platform,text})=>[platform,text]));
  assert.match(yushangByPlatform.wecom,/两组关注标的\n命中：持仓、自选\n相关标的：600001、600002/u);
  assert.match(yushangByPlatform.feishu,/命中：持仓、自选、重大情报/u);
  assert.match(yushangByPlatform.dingtalk,/命中：自选、重大情报/u);
  assert.doesNotMatch(yushangByPlatform.dingtalk,/持仓|600001/u);
  yushangH.ctx.cfg.yushang_prefs={level:'minimal'};
  const yushangCodes=Array.from({length:16},(_,yushangIndex)=>String(601000+yushangIndex));
  await yushangH.dispatcher.emit({...yushangEvent,key:'all-watch-codes',variants:{...yushangEvent.variants,
    watch:{...yushangEvent.variants.watch,codes:yushangCodes}}});
  const yushangWatch=yushangH.calls.filter(({platform})=>platform==='wecom').at(-1).text;
  assert.ok(yushangWatch.includes(yushangCodes.join('、')));
});

test('最小、标准、详细均不转发任意字段；防御已知地址、凭证、敏感键和群提醒',async()=>{
  const yushangH=yushangHarness({cfg:{kinds:['holding'],yushang_prefs:{level:'minimal',report:'full',privacy:{shares:true,cost:true}}}});
  const yushangEvent=yushangH.event({kind:'holding',notice:'旧版通知',title:'详细标题',summary:'标准摘要',detail:
    '10:35:12 模拟详情 @all ＠所有人 ＠ａｌｌ &commat;everyone <at user_id="all">全员</at>\n内网 127.0.0.1:8101/admin\n[fd00::9]:1234 \napi_key: magic_secret\n持仓成本：999999\ninternal_id: test-trace\nkey sk-fictionxx92721\nhttps://open.feishu.cn/open-apis/bot/v2/hook/test-token\nedgebox.internal/v1',
    codes:['600000','<at>','127.0.0.1','localhost'],private:{shares:'15股',cost:'12.34元/股',account:'111元'},
    full:'个人全文不外发',reasons:['原因不外发'],anything:'任意字段不外发'});
  await yushangH.dispatcher.emit(yushangEvent);
  assert.equal(yushangH.calls.at(-1).text,'【ANTITONE · 持仓情报】\n旧版通知');
  yushangH.ctx.cfg.yushang_prefs={level:'standard',privacy:{shares:true}};
  await yushangH.dispatcher.emit({...yushangEvent,key:'standard'});
  assert.match(yushangH.calls.at(-1).text,/标准摘要[\s\S]*持仓数量：15股/u);
  assert.doesNotMatch(yushangH.calls.at(-1).text,/模拟详情|12\.34|111元|localhost|127\.0\.0\.1|不外发/u);
  yushangH.ctx.cfg.yushang_prefs.level='detail';
  await yushangH.dispatcher.emit({...yushangEvent,key:'detail'});
  const yushangText=yushangH.calls.at(-1).text;
  assert.match(yushangText,/10:35:12 模拟详情/u);
  assert.doesNotMatch(yushangText,/@|＠|<at|全员|fd00|127\.0\.0\.1|magic_secret|999999|test-trace|fictionxx|feishu|test-token|edgebox|不外发|标准摘要/u);
});

test('公开简报优先级 notice/summary/full，三个平台的中文及 emoji 全文无损拆分，超限正文降级',async()=>{
  const yushangH=yushangHarness({cfg:{kinds:['pre','briefing'],yushang_routes:[yushangExtra('feishu',['pre']),yushangExtra('dingtalk',['pre'])],
    yushang_prefs:{level:'detail',report:'full'}}});
  const yushangBody='\n  '+('段落📊👩‍💻简报，中文空格  \n').repeat(97)+'  \n';
  const yushangEvent=yushangH.event({kind:'pre',notice:'查看桌面简报',title:'模拟公开报',summary:'模拟简报摘要',detail:'公开简报未授权详细层',full:yushangBody});
  const yushangDelivery=await yushangH.dispatcher.emit(yushangEvent);
  assert.equal(yushangDelivery.outcome,'accepted');
  for(const yushangPlatform of ['wecom','feishu','dingtalk']){
    const yushangSent=yushangH.calls.filter(yushangCall=>yushangCall.platform===yushangPlatform);
    assert.ok(yushangSent.length>1&&yushangSent.length<=8);
    const yushangText=yushangSent.map(({text},yushangIndex)=>{
      assert.ok(Buffer.byteLength(text,'utf8')<=1800);
      assert.equal(text.toWellFormed(),text);
      assert.ok(text.startsWith(`【ANTITONE · 盘前早报】（${yushangIndex+1}/${yushangSent.length}）\n`));
      return text.slice(text.indexOf('\n')+1);
    }).join('');
    assert.equal(yushangText,'模拟公开报\n'+yushangBody);
    assert.deepEqual(yushangH.receipts.find(([,yushangP])=>yushangP===yushangPlatform)?.[2],
      {outcome:'accepted',status:200,attempts:yushangSent.length,parts:yushangSent.length,acceptedParts:yushangSent.length});
  }
  const yushangStart=yushangH.calls.length;
  await yushangH.dispatcher.emit({...yushangEvent,key:'too-long',full:'超'.repeat(6000)});
  assert.equal(yushangH.calls.length-yushangStart,3);
  yushangH.calls.slice(yushangStart).forEach(({text})=>assert.match(text,/模拟简报摘要[\s\S]*全文未分段发送/u));
  yushangH.ctx.cfg.yushang_prefs.report='notice';
  await yushangH.dispatcher.emit({...yushangEvent,key:'notice'});
  assert.equal(yushangH.calls.at(-1).text,'【ANTITONE · 盘前早报】\n查看桌面简报');
  yushangH.ctx.cfg.yushang_prefs.report='summary';
  await yushangH.dispatcher.emit({...yushangEvent,key:'summary'});
  assert.match(yushangH.calls.at(-1).text,/模拟简报摘要/u);
  assert.doesNotMatch(yushangH.calls.at(-1).text,/段落|未授权详细层/u);
  yushangH.ctx.cfg.yushang_prefs.report='full';
  await yushangH.dispatcher.emit({...yushangEvent,kind:'briefing',key:'private-full',full:'个人全文禁止外发'});
  assert.doesNotMatch(yushangH.calls.at(-1).text,/个人全文/u);
});

test('全文优先按空行段落分段，只有过长行才按 Unicode 字符切分',async()=>{
  const yushangH=yushangHarness({cfg:{kinds:['midday'],yushang_prefs:{level:'standard',report:'full'}}});
  const yushangA='甲'.repeat(410)+'\n  \n',yushangB='乙'.repeat(420)+'\n\n',yushangC='尾声📊  \n';
  await yushangH.dispatcher.emit(yushangH.event({kind:'midday',full:yushangA+yushangB+yushangC,title:''}));
  const yushangParts=()=>yushangH.calls.map(({text})=>text.slice(text.indexOf('\n')+1));
  assert.deepEqual(yushangParts(),[yushangA,yushangB+yushangC]);
  yushangH.calls.length=0;
  const yushangLong='丙🚀'.repeat(370)+'\n\n';
  await yushangH.dispatcher.emit(yushangH.event({kind:'midday',key:'overlong-paragraph',full:yushangA+yushangLong+yushangC,title:''}));
  assert.equal(yushangParts()[0],yushangA);
  assert.equal(yushangParts().join(''),yushangA+yushangLong+yushangC);
  assert.ok(yushangH.calls.every(({text})=>Buffer.byteLength(text,'utf8')<=1800&&text===text.toWellFormed()));
});

test('跨分发器并发和重启去重，配置代次不清除预占，服务身份与渠道隔离，冷却到期可处理新事件',async()=>{
  const yushangEnter=yushangDeferred(),yushangPermit=yushangDeferred();
  let yushangH,yushangCalls=0;
  yushangH=yushangHarness({send:async yushangArgs=>{
    assert.ok(await yushangArgs.verify());
    if(++yushangCalls===1){yushangEnter.resolve();await yushangPermit.promise;}
    yushangH.advance();return YUSHANG_OK;
  }});
  const yushangEvent=yushangH.event({expires:YUSHANG_T0+20000,cooldownMs:50000});
  const yushangFirst=yushangH.dispatcher.emit(yushangEvent);
  await yushangEnter.promise;
  const yushangSecond=yushangH.create().emit(yushangEvent);
  yushangPermit.resolve();
  assert.equal((await yushangFirst).outcome,'accepted');
  assert.equal(await yushangSecond,null);
  yushangH.ctx.version++;
  assert.equal(await yushangH.create().emit(yushangEvent),null);
  yushangH.ctx.cfg.yushang_routes=[yushangExtra('feishu',['major'])];
  assert.deepEqual((await yushangH.dispatcher.emit(yushangEvent)).routes.map(({platform})=>platform),['feishu']);
  yushangH.ctx.cfg.yushang_routes=[];
  yushangH.ctx.owner='anon_serviceA_subjectB';
  assert.equal((await yushangH.dispatcher.emit(yushangEvent)).outcome,'accepted');
  yushangH.ctx.owner='anon_serviceB_subjectA';
  assert.equal((await yushangH.dispatcher.emit(yushangEvent)).outcome,'accepted');
  yushangH.ctx.owner='anon_serviceA_subjectA';
  yushangH.advance(10000);
  assert.equal(await yushangH.dispatcher.emit({...yushangEvent,expires:YUSHANG_T0+90000}),null);
  yushangH.advance(30000);
  assert.equal((await yushangH.dispatcher.emit({...yushangEvent,expires:YUSHANG_T0+90000})).outcome,'accepted');
  assert.equal(yushangCalls,5);
});

test('部分成功和未知回执不重放全文，重试只由注入的传输处理',async()=>{
  let yushangH,yushangCount=0,yushangVerified=0;
  yushangH=yushangHarness({cfg:{kinds:['post'],yushang_prefs:{level:'detail',report:'full'}},send:async yushangArgs=>{
    const yushangBefore=yushangVerified;
    assert.ok(await yushangArgs.verify());
    assert.equal(yushangVerified,yushangBefore+1);
    yushangH.advance();
    if(++yushangCount===2)throw new Error('private fixture error with credentials');
    return yushangCount===1?{...YUSHANG_OK,attempts:2}:YUSHANG_OK;
  }});
  const yushangEvent=yushangH.event({kind:'post',full:'测试🚀\n'.repeat(660),verify:async()=>{yushangVerified++;return true;}});
  const yushangResult=await yushangH.dispatcher.emit(yushangEvent);
  assert.equal(yushangVerified,2,'the dispatcher did not independently call transport verify');
  assert.equal(yushangResult.outcome,'unknown');
  assert.equal(yushangResult.routes[0].acceptedParts,1);
  assert.ok(yushangResult.routes[0].parts>2);
  assert.deepEqual(yushangH.receipts[0][2],{outcome:'unknown',status:null,attempts:2,parts:yushangResult.routes[0].parts,acceptedParts:1});
  assert.equal(await yushangH.create().emit(yushangEvent),null);
  assert.equal(yushangCount,2);
});

test('单路明确失败不影响其他订阅，同 key 不在分发层重试',async()=>{
  let yushangH;
  const yushangCalls=[];
  yushangH=yushangHarness({cfg:{yushang_routes:[yushangExtra('feishu',['major'])]},send:async yushangArgs=>{
    assert.ok(await yushangArgs.verify());
    yushangCalls.push(yushangArgs.platform);
    yushangH.advance();
    return yushangArgs.platform==='wecom'?{outcome:'failed',status:429,attempts:3,detail:'fixture credential'}:YUSHANG_OK;
  }});
  const yushangEvent=yushangH.event();
  const yushangResult=await yushangH.dispatcher.emit(yushangEvent);
  assert.equal(yushangResult.outcome,'failed');
  assert.equal(yushangResult.status,429);
  assert.equal(yushangResult.attempts,4);
  assert.deepEqual(yushangResult.routes.map(({platform,outcome})=>[platform,outcome]),[['wecom','failed'],['feishu','accepted']]);
  assert.doesNotMatch(JSON.stringify(yushangH.receipts),/credential/);
  assert.equal(await yushangH.dispatcher.emit(yushangEvent),null);
  assert.equal(yushangCalls.length,2);
});

test('异步授权前后复查生命周期；过期、未来、身份缺失、守卫失败均不外发',async()=>{
  const yushangH=yushangHarness();
  for(const yushangPatch of [{at:YUSHANG_T0+1},{expires:YUSHANG_T0},{guard:()=>false},{guard:()=>{throw new Error('ignored');}}])
    assert.equal(yushangH.dispatcher.emit(yushangH.event(yushangPatch)),null);
  yushangH.ctx.owner='http://fixture.invalid';
  assert.equal(yushangH.dispatcher.emit(yushangH.event()),null);
  yushangH.ctx.owner='anon';
  assert.equal((await yushangH.dispatcher.emit(yushangH.event({key:'permission-denied',verify:async()=>false}))).outcome,'skipped');
  yushangH.advance();
  assert.equal((await yushangH.dispatcher.emit(yushangH.event({key:'permission-throws',verify:async()=>{throw new Error('ignored');}}))).outcome,'skipped');
  yushangH.advance();
  const yushangEntered=yushangDeferred(),yushangPermit=yushangDeferred();
  const yushangPending=yushangH.dispatcher.emit(yushangH.event({key:'save-race',verify:async()=>{yushangEntered.resolve();return yushangPermit.promise;}}));
  await yushangEntered.promise;
  yushangH.ctx.version++;
  yushangPermit.resolve(true);
  assert.equal((await yushangPending).outcome,'skipped');
  assert.equal(yushangH.calls.length,0);
});

test('同渠道严格串行及发送间隔，其他渠道不阻塞，drain 等候未完成任务',async()=>{
  const yushangEntered=yushangDeferred(),yushangOther=yushangDeferred(),yushangPermit=yushangDeferred();
  const yushangTimers=[],yushangTimeline=[];
  const yushangRealTimeout=globalThis.setTimeout;
  let yushangH;
  yushangH=yushangHarness({cfg:{kinds:['major'],yushang_routes:[yushangExtra('feishu',['calendar'])]},send:async yushangArgs=>{
    assert.ok(await yushangArgs.verify());
    yushangTimeline.push([yushangArgs.platform,yushangH.clock()]);
    if(yushangArgs.platform==='feishu')yushangOther.resolve();
    if(yushangTimeline.length===1){yushangEntered.resolve();await yushangPermit.promise;}
    return YUSHANG_OK;
  }});
  const yushangFirst=yushangH.dispatcher.emit(yushangH.event());
  await yushangEntered.promise;
  const yushangSecond=yushangH.dispatcher.emit(yushangH.event({key:'second'}));
  const yushangThird=yushangH.dispatcher.emit(yushangH.event({kind:'calendar',key:'other-platform'}));
  let yushangDrained=false;
  const yushangDrain=yushangH.dispatcher.drain().then(()=>{yushangDrained=true;});
  await yushangOther.promise;
  assert.equal(yushangDrained,false);
  assert.deepEqual(yushangTimeline,[['wecom',YUSHANG_T0],['feishu',YUSHANG_T0]]);
  globalThis.setTimeout=(yushangFn,yushangMs)=>{
    yushangTimers.push(yushangMs);queueMicrotask(()=>{yushangH.advance(yushangMs);yushangFn();});
  };
  try{
    yushangPermit.resolve();
    await Promise.all([yushangFirst,yushangSecond,yushangThird,yushangDrain]);
  }finally{globalThis.setTimeout=yushangRealTimeout;}
  assert.ok(yushangDrained);
  assert.deepEqual(yushangTimers,[3200]);
  assert.deepEqual(yushangTimeline.at(-1),['wecom',YUSHANG_T0+3200]);
});

test('持久化异常、被清除的预占、损坏记录及缺失哈希/跨窗口互斥均失败即停',async()=>{
  for(const yushangStorage of [{getItem:()=>null,setItem:()=>{throw new Error('quota');}},
    {getItem:()=>null,setItem:()=>{}},{getItem:()=>'{damaged',setItem:()=>{}},
    {getItem:()=>{throw new Error('denied');},setItem:()=>{}}]){
    const yushangH=yushangHarness({storage:yushangStorage});
    assert.equal((await yushangH.dispatcher.emit(yushangH.event())).outcome,'skipped');
    assert.equal(yushangH.dispatcher.emit(yushangH.event({key:'after-failure'})),null);
    assert.equal(yushangH.calls.length,0);
  }
  let yushangH,yushangDelivered=false;
  yushangH=yushangHarness({send:async yushangArgs=>{
    yushangH.map.clear();
    if(!await yushangArgs.verify())return YUSHANG_SKIP;
    yushangDelivered=true;return YUSHANG_OK;
  }});
  assert.equal((await yushangH.dispatcher.emit(yushangH.event())).outcome,'skipped');
  assert.equal(yushangDelivered,false);
  for(const [yushangProp,yushangReplacement] of [['navigator',{}],['crypto',{}]]){
    const yushangOriginal=Object.getOwnPropertyDescriptor(globalThis,yushangProp);
    Object.defineProperty(globalThis,yushangProp,{value:yushangReplacement,configurable:true});
    try{
      const yushangNew=yushangHarness();
      assert.equal(yushangNew.dispatcher.emit(yushangNew.event()),null);
      assert.equal(yushangNew.calls.length,0);
    }finally{Object.defineProperty(globalThis,yushangProp,yushangOriginal);}
  }
  await yushangTick();
});
