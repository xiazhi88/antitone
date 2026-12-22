import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {webcrypto} from 'node:crypto';

// 只提取生产代码片段。没有浏览器、Tauri、fetch、密钥库、真实地址或联网权限。
const yushangRead=yushangPath=>readFileSync(new URL(yushangPath,import.meta.url),'utf8');
const yushangApp=yushangRead('../src/js/app.js');
const yushangHtml=yushangRead('../src/index.html');
const yushangResearch=yushangRead('../src/js/research.js');
const yushangSlice=(yushangFrom,yushangTo)=>{
  const yushangStart=yushangApp.indexOf(yushangFrom),yushangEnd=yushangApp.indexOf(yushangTo,yushangStart+1);
  assert.ok(yushangStart>=0&&yushangEnd>yushangStart);
  return yushangApp.slice(yushangStart,yushangEnd);
};
const YUSHANG_HOOK='__pulse_selfhosted_saved_webhook__';
const YUSHANG_OK={status:200,body:'{"accepted":true,"retryable":false,"code":"ok"}'};
const YUSHANG_TEMP={status:429,body:'{"accepted":false,"retryable":true,"code":"busy"}'};
const YUSHANG_REJECTED={status:200,body:'{"accepted":false,"retryable":false,"code":"platform_rejected"}'};
const yushangCopy=yushangValue=>JSON.parse(JSON.stringify(yushangValue));
const yushangCalls=[],yushangResponses=[],yushangTimers=[],yushangStore=new Map(),yushangElements=new Map();
let yushangNow=Date.parse('2026-01-05T10:00:00+08:00');
const yushangState={cfg:{push:null,yushang_notify_scope:'ab'.repeat(16)},live:true,watch:[{code:'600001'}],positions:[{code:'000001',shares:999999,cost:888888}],byBaseId:new Map()};
const yushangModule=buildSync({entryPoints:[fileURLToPath(new URL('../src/js/yushang-notify-center.js',import.meta.url))],bundle:true,write:false,format:'iife',globalName:'YushangCenter'}).outputFiles[0].text;
const yushangCore=runInNewContext(`
${yushangModule}
const {YUSHANG_NOTIFY_NAMES,yushangNotifyRoutes,yushangNotifySlot,yushangNotifyPrefs,yushangTaskEvent,yushangCreateCenter}=YushangCenter;
const yushangQuoteBook=new Map(),yushangRouteId=id=>({service:'primary',raw:id});
const yushangEndpoints=()=>[{id:'primary'}],yushangFeedRequest=async(_s,path)=>({id:path.split('/').pop()});
const nhGet=()=>{throw new Error('only subscribed events should read')};
const window={localStorage};
const YUSHANG_SAVED_WEBHOOK=yushangHook;
let yushangConfigReady=true,yushangSavingConfig=false,yushangDataGeneration=1,isTauri=true;
const YUSHANG_CN_OFFSET=8*3600e3,YUSHANG_DAY_MS=86400e3;
${yushangSlice('function yushangCnParts(', 'function yushangIsDateKey(')}
${yushangSlice('function baseIdOf(', 'function revOf(')}
${yushangSlice('function yushangMergeAnnotation(', '  const baseId=baseIdOf(n.id);')}
  throw new Error('mock only exercises the known-news revision branch');
}
${yushangSlice('/* yushang-personal-core:start', '/* ================= 盘中快评')}
yushangStartCenter();
({yushangPushConfig,yushangPushWindow,yushangPushValidTarget,yushangPushReceipt,yushangPushDeliver,
  yushangPushWatchCandidate,yushangPushPayload,yushangPersonalPush,yushangMaybePushWatch,addNews,
  yushangPushRecent,yushangCnParts,yushangCanPush,yushangBarrier:yushangAt=>{yushangPushSince=yushangAt;},
  yushangSetNative:yushangNative=>{isTauri=yushangNative;},yushangDrain:async()=>{await Promise.resolve();await yushangPushCenter.drain();}})`,{
  yushangHook:YUSHANG_HOOK,state:yushangState,URL,URLSearchParams,TextEncoder,crypto:webcrypto,
  navigator:{locks:{request:async(yushangName,yushangFn)=>yushangFn()}},queueMicrotask,clearTimeout,setInterval:()=>{},
  Date:class extends Date{static now(){return yushangNow;}},
  setTimeout:(yushangFn,yushangDelay)=>{yushangTimers.push(yushangDelay);queueMicrotask(yushangFn);},
  invoke:async(yushangCommand,yushangArgs)=>{
    assert.equal(yushangCommand,'http_request');
    assert.equal(yushangArgs.method,'POST');
    assert.equal(yushangArgs.url,YUSHANG_HOOK);
    yushangCalls.push(JSON.parse(yushangArgs.body));
    const yushangReply=yushangResponses.shift()??YUSHANG_OK;
    if(yushangReply instanceof Error)throw yushangReply;
    return yushangReply;
  },
  fetch:()=>{throw new Error('network disabled');},
  localStorage:{getItem:yushangKey=>yushangStore.get(yushangKey)??null,setItem:(yushangKey,yushangValue)=>yushangStore.set(yushangKey,yushangValue),removeItem:yushangKey=>yushangStore.delete(yushangKey)},
  $:yushangSelector=>{
    if(!yushangElements.has(yushangSelector))yushangElements.set(yushangSelector,{replaceChildren(){}});
    return yushangElements.get(yushangSelector);
  },
  document:{createElement:()=>({dataset:{}})},fmtCnTime:yushangAt=>String(yushangAt),staleByUrl:yushangNews=>!!yushangNews.stale,
  storeNews:()=>{},yushangRefreshAnnotations:()=>{},yushangNewsTitle:(yushangTitle,yushangZh)=>yushangZh||yushangTitle,
});
const {yushangPushConfig,yushangPushWindow,yushangPushValidTarget,yushangPushReceipt,yushangPushDeliver,
  yushangPushWatchCandidate,yushangPushPayload,yushangPersonalPush,yushangMaybePushWatch,addNews,
  yushangPushRecent,yushangCnParts,yushangCanPush,yushangBarrier,yushangSetNative,yushangDrain}=yushangCore;
const yushangLegacy=yushangPushConfig({enabled:true,url:YUSHANG_HOOK,platform:'wecom'});
assert.deepEqual(yushangCopy(yushangLegacy.kinds),['watch','briefing','flash']);
assert.deepEqual(yushangCopy(yushangPushConfig({enabled:false,url:YUSHANG_HOOK}).kinds),[]);
assert.deepEqual(yushangCopy(yushangPushConfig().kinds),[]);
assert.deepEqual(yushangCopy(yushangPushConfig({...yushangLegacy,kinds:[]}).kinds),[]);
assert.deepEqual(yushangCopy(yushangPushConfig({...yushangLegacy,kinds:['watch','theme','watch','unknown']}).kinds),['watch']);
assert.equal(yushangPushConfig({...yushangLegacy,start:'25:00'}).enabled,false);
assert.equal(yushangPushConfig({...yushangLegacy,url:'https://example.invalid/'}).url,'');
assert.equal(yushangPushValidTarget('wecom','https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture'),true);
assert.equal(yushangPushValidTarget('feishu','https://open.feishu.cn/open-apis/bot/v2/hook/fixture'),true);
assert.equal(yushangPushValidTarget('dingtalk','https://oapi.dingtalk.com/robot/send?access_token=fixture'),true);
for(const yushangTarget of ['http://qyapi.weixin.qq.com/cgi-bin/webhook/send','https://qyapi.weixin.qq.com.example.invalid/cgi-bin/webhook/send','https://example.invalid/hook','https://user@qyapi.weixin.qq.com/cgi-bin/webhook/send','https://qyapi.weixin.qq.com:8443/cgi-bin/webhook/send'])assert.equal(yushangPushValidTarget('wecom',yushangTarget),false);
assert.equal(yushangPushValidTarget('wecom','https://open.feishu.cn/open-apis/bot/v2/hook/fixture'),false);
assert.equal(yushangCnParts(yushangNow).minute,600);
assert.equal(yushangPushWindow({start:'10:00',end:'11:00'},600),true);
assert.equal(yushangPushWindow({start:'10:00',end:'11:00'},660),false);
for(const yushangMinute of [0,60,1439])assert.equal(yushangPushWindow({start:'23:00',end:'02:00'},yushangMinute),true);
assert.equal(yushangPushWindow({start:'23:00',end:'02:00'},120),false);
assert.equal(yushangPushWindow({start:'12:34',end:'12:34'},60),true);

assert.equal(yushangPushReceipt(YUSHANG_OK).outcome,'accepted');
assert.equal(yushangPushReceipt(YUSHANG_REJECTED).outcome,'failed');
assert.equal(yushangPushReceipt({status:200,body:'{"errcode":0}'}).outcome,'unknown');
assert.equal(yushangPushReceipt({status:502,body:'not json'}).retry,false);
assert.equal(yushangPushReceipt({...YUSHANG_OK,status:401}).outcome,'unknown');
assert.equal(yushangPushReceipt({...YUSHANG_TEMP,status:401}).retry,false);
assert.equal(yushangPushReceipt({status:200,body:'{"accepted":false,"retryable":true}'}).retry,false);
let yushangAttempts=0;
assert.equal((await yushangPushDeliver({yushangSend:async()=>{yushangAttempts++;throw YUSHANG_TEMP;},
  yushangActive:()=>true,yushangWait:async()=>{}})).attempts,3);
assert.equal(yushangAttempts,3);
yushangAttempts=0;
assert.equal((await yushangPushDeliver({yushangSend:async()=>{yushangAttempts++;throw new Error('private info');},
  yushangActive:()=>true,yushangWait:async()=>assert.fail('unknown must not retry')})).outcome,'unknown');
assert.equal(yushangAttempts,1);
let yushangActive=true;
assert.equal((await yushangPushDeliver({yushangSend:async()=>YUSHANG_TEMP,yushangActive:()=>yushangActive,
  yushangWait:async()=>{yushangActive=false;}})).attempts,1);

const yushangEvent={id:'news-fixture:1',time:yushangNow-2000,imp:4,pending:false,classificationStatus:'classified',
  yushangHasImportance:true,tickers:[{code:'600001'},{code:'000001'},{code:'600099'}],title:'不外发原始正文和 Key',yushangCollector:true};
const yushangCheck=(yushangNews,yushangSince=yushangNow-3000)=>yushangCopy(yushangPushWatchCandidate(yushangNews,yushangSince,yushangNow,yushangState.watch,yushangState.positions));
assert.deepEqual(yushangCheck(yushangEvent),['600001','000001']);
for(const yushangPatch of [{time:yushangNow+1},{time:yushangNow-600001},{classificationStatus:'non_finance'},
  {sim:true},{pending:true},{imp:3},{yushangHasImportance:false},{tickers:[{code:'600099'}]}])
  assert.deepEqual(yushangCheck({...yushangEvent,...yushangPatch},yushangNow-900000),[]);
assert.deepEqual(yushangCheck(yushangEvent,yushangNow-2000),[]);
yushangState.cfg.push=yushangLegacy;
yushangMaybePushWatch(yushangEvent);
assert.equal(yushangCalls.length,0,'startup history must not send');
yushangBarrier(yushangNow-3000);
const yushangUnannotated={...yushangEvent,classificationStatus:'unannotated',pending:true,imp:3,tickers:[]};
yushangState.byBaseId.set(yushangEvent.id,yushangUnannotated);
yushangMaybePushWatch(yushangUnannotated);
assert.equal(yushangCalls.length,0);
addNews(yushangEvent,false,new Set());
yushangMaybePushWatch({...yushangEvent,id:'news-fixture:2'});
await yushangDrain();
assert.equal(yushangCalls.length,1,'late annotation sends just once for the stable article ID');
assert.match(yushangCalls[0].text.content,/600001、000001/);
assert.doesNotMatch(yushangCalls[0].text.content,/999999|888888|Key|原始正文/);
for(const yushangCode of ['delivery_unknown','invalid_receipt']){
  const yushangReceipt={status:502,body:JSON.stringify({accepted:false,retryable:true,code:yushangCode})};
  assert.equal(yushangPushReceipt(yushangReceipt).outcome,'unknown');
  assert.equal(yushangPushReceipt(yushangReceipt).retry,false);
}

// 新旧开关、真实回执与隐私边界；所有响应都由上方 invoke 替身提供。
assert.equal(yushangPersonalPush('price',{code:'600001',rule:'px',value:21.5}),null);
assert.equal(yushangPersonalPush('research',{code:'600001'}),null);
assert.equal(yushangPersonalPush('alert',{}),null);
assert.equal(yushangPersonalPush('theme',{}),null);
assert.equal(yushangPersonalPush('cal',{}),null);
assert.equal(yushangPersonalPush('sentiment',{}),null);
yushangState.cfg.push=yushangPushConfig({enabled:false,platform:'wecom',url:YUSHANG_HOOK});
assert.equal(yushangPersonalPush('flash',{trigger:'watch'}),null);
assert.equal(yushangCanPush('test'),true);
yushangSetNative(false);
assert.equal(yushangCanPush('test'),false);
assert.equal(yushangPersonalPush('test',{}),null);
yushangSetNative(true);
yushangState.cfg.push=yushangPushConfig({...yushangLegacy,kinds:['price','research','briefing','flash'],start:'09:30',end:'11:00'});
yushangNow+=5000;
yushangResponses.push(YUSHANG_TEMP,YUSHANG_OK);
assert.equal((await yushangPersonalPush('price',{code:'600001',rule:'px',value:21.5,cost:888888,shares:999999})).outcome,'accepted');
assert.deepEqual(yushangTimers,[1500]);
assert.match(yushangCalls.at(-1).text.content,/21.50/);
assert.doesNotMatch(yushangCalls.at(-1).text.content,/888888|999999/);
yushangNow+=5000;
yushangResponses.push(YUSHANG_REJECTED);
assert.equal((await yushangPersonalPush('research',{code:'600001',text:'fixture-secret'})).outcome,'failed');
yushangNow+=5000;
yushangResponses.push({status:502,body:'{"accepted":false,"retryable":true,"code":"delivery_unknown"}'});
assert.equal((await yushangPersonalPush('flash',{trigger:'watch',code:'600001',move:2.8,text:'fixture-secret'})).outcome,'unknown');
assert.deepEqual(yushangTimers,[1500]);
yushangNow+=5000;
assert.equal((await yushangPersonalPush('briefing',{type:'post',date:'2026-01-05',hotCount:3,text:'fixture-secret'})).outcome,'accepted');
assert.match(yushangCalls.at(-1).text.content,/热点 3 项/);
yushangNow+=3600000;
assert.equal(yushangPersonalPush('research',{code:'600001'}),null);
assert.equal(yushangPersonalPush('flash',{trigger:'index'}),null);
assert.ok(yushangPushPayload('feishu','research',{code:'600001'}).content.text);
assert.equal(yushangPushPayload('dingtalk','flash',{trigger:'index'}).msgtype,'text');
assert.equal(yushangPushPayload('wecom','alert',{}),null);
assert.doesNotMatch(JSON.stringify(yushangCalls),/fixture-secret/);
const yushangLog=yushangCopy(yushangPushRecent());
assert.ok(yushangLog.some(yushangRow=>yushangRow.outcome==='unknown'));
assert.ok(yushangLog.some(yushangRow=>yushangRow.outcome==='failed'));
assert.doesNotMatch(JSON.stringify(yushangLog),/600001|000001|http:\/\/|https:\/\/|fixture-secret|busy|delivery_unknown|invalid_receipt/);
assert.match(yushangApp,/showBriefing[\s\S]*if\(yushangPublic\)return \{public:true/);
for(const yushangKind of ['price','research','briefing','flash']){
  assert.ok(yushangApp.includes(`yushangPersonalPush('${yushangKind}'`));
  assert.ok(yushangHtml.includes(`data-yushang-push-kind="${yushangKind}"`));
}
assert.match(yushangResearch,/if\(signal\?\.aborted\)throw[\s\S]*return \{ok:true,text:yushangText,reportId:rep\.id,yushangReportCode:rep\.code\}/);
assert.match(yushangApp,/if\(!window\.confirm\('向已保存的[\s\S]*yushangPersonalPush\('test'/);
console.log('PASS 个人推送：默认与旧配置、三平台白名单、北京时间时段、补标与去重、脱敏、回执与有限重试（纯模拟，无网络）');
