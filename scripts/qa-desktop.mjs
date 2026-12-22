import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,mkdir,readdir,copyFile} from 'node:fs/promises';
import {resolve,join,extname,sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const yushangPositionals=process.argv.slice(2).filter(yushangArg=>!yushangArg.startsWith('--'));
const yushangRoot=resolve(yushangPositionals[0]||'src-tauri/frontend');
const yushangAnnotationOnly=process.argv.includes('--annotation-only');
const yushangProviderOnly=process.argv.includes('--provider-only');
const yushangMultiOnly=process.argv.includes('--multi-only');
let yushangDirectoryOpen=false,yushangRetireOnLoad=false,yushangProviderKey='',yushangSeatBusy=false;
const yushangSeatActions=[];
const YUSHANG_QA_PROVIDER='https://alpha.antitone-provider.invalid';
const yushangFixtureOnly=process.argv.includes('--fixture-only');
assert.ok([yushangProviderOnly,yushangAnnotationOnly,yushangMultiOnly,yushangFixtureOnly].filter(Boolean).length<=1,'各专项需独立运行');
const yushangLocalPage=process.argv.includes('--local-page');
const yushangEvidence=resolve(yushangPositionals[1]||(yushangProviderOnly?'verification/desktop/provider':yushangFixtureOnly?'verification/desktop/multi-fixtures':yushangMultiOnly?'verification/desktop/multi':yushangAnnotationOnly?'verification/desktop/annotation':'verification/desktop'));
const yushangCollectorSource=resolve(yushangPositionals[2]||'collector');
const yushangOption=yushangName=>process.argv.find(yushangArg=>yushangArg.startsWith(yushangName+'='))?.slice(yushangName.length+1);
const yushangPythonBin=yushangOption('--python')||(process.platform==='win32'?'python.exe':'python3');
const yushangChromeBin=yushangOption('--chrome')||(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'chromium');
const YUSHANG_DEFAULT_BASE='http://127.0.0.1:8101';
const YUSHANG_PLACEHOLDER='__pulse_selfhosted_saved_key__';
// Synthetic, disposable test credentials; never obtain or print a real Key.
const YUSHANG_FIXTURE_KEY='att_'+'a'.repeat(64),YUSHANG_OTHER_KEY='att_'+'b'.repeat(64),YUSHANG_THIRD_KEY='att_'+'c'.repeat(64);
const YUSHANG_MODEL_KEY='qa-only-placeholder';
const yushangConfig={ai:{annotate:true},newshub:{base_url:YUSHANG_DEFAULT_BASE,api_key:''},yushang_services:[],lowMotion:true};
let yushangServiceKeys=new Map();
const yushangRedact=yushangValue=>[YUSHANG_FIXTURE_KEY,YUSHANG_OTHER_KEY,YUSHANG_THIRD_KEY,YUSHANG_MODEL_KEY].reduce((yushangText,yushangSecret)=>yushangText.replaceAll(yushangSecret,'[redacted]'),String(yushangValue));
await mkdir(yushangEvidence,{recursive:true});
const yushangTmp=await mkdtemp(join(process.env.TMPDIR||'/tmp','pulse-desktop-qa-'));
const yushangFixtureEnv={HOME:yushangTmp,TMPDIR:yushangTmp,TMP:yushangTmp,TEMP:yushangTmp,PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'};
const yushangOldTitle='Historical source facts, offline QA';
const yushangStoreLines=[];
const yushangAnnotationEvidence=[];
const yushangTitle=yushangAnnotationOnly?'上交所上市公司公告：芯片国产化项目获批，半导体订单增长':'贵州茅台（600519）隔离验收：首条本地 RSS 报道';
const yushangSecond='贵州茅台（600519）隔离验收：新增本地 RSS 报道';
const yushangThird='贵州茅台（600519）隔离验收：恢复后本地 RSS 报道';
let yushangSeq=0,yushangChrome,yushangOrigin,yushangSession;
const yushangCollectors=new Map(),yushangChildren=new Set(),yushangOpenedUrls=[];
const yushangMain={label:'main',port:0,db:join(yushangTmp,'local.sqlite'),key:YUSHANG_FIXTURE_KEY};
const yushangOther={label:'east',port:0,db:join(yushangTmp,'other.sqlite'),key:YUSHANG_OTHER_KEY};
const yushangThirdInstance={label:'west',port:0,db:join(yushangTmp,'third.sqlite'),key:YUSHANG_THIRD_KEY};
const yushangMultiInstances=[yushangMain,yushangOther,yushangThirdInstance];
const yushangMultiTitles={shared:'隔离多服务：共享来源原文',main:'隔离多服务主端：贵州茅台公布年度经营摘要',east:'隔离多服务东端：欧洲央行发布政策声明',west:'隔离多服务西端：北美电力项目投入运营'};
const yushangMultiNames={east:'离线附加采集东端',west:'离线附加采集西端'};
const YUSHANG_SHARED_SOURCE='离线同源 RSS';
const YUSHANG_SERVICE_ID=/^[a-f0-9]{32}$/;
const YUSHANG_EXTRA_ROUTE=/^\/v1\/(?:news(?:\/(?!stream$)[a-z0-9_-]+)?|stories\/[a-z0-9_-]+)$/i;
const yushangCollectorCopy=join(yushangTmp,'collector');
await mkdir(yushangCollectorCopy);
for(const yushangName of await readdir(yushangCollectorSource)){
  if(/^yushang_.*\.py$/.test(yushangName)||['yushang_annotation_v3.json','yushang_admin.html','yushang_admin.js','yushang_admin.css'].includes(yushangName))await copyFile(join(yushangCollectorSource,yushangName),join(yushangCollectorCopy,yushangName));
}
let yushangQuoteMode='fresh',yushangStaleWire=null;
const yushangTests=[],yushangErrors=[],yushangExternal=new Set(),yushangCalls=[],yushangUnsupported=[],yushangNetwork=[],yushangMockCalls=[],yushangBridgeDenied=[];
const yushangMime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2','.woff':'font/woff','.webm':'video/webm','.mp4':'video/mp4'};
const yushangServer=createServer(async(yushangReq,yushangRes)=>{
  try{
    const yushangUrl=new URL(yushangReq.url,yushangOrigin);
    const yushangFile=resolve(yushangRoot,'.'+yushangUrl.pathname);
    if(!yushangFile.startsWith(yushangRoot+sep))return yushangRes.writeHead(404).end();
    const yushangBytes=await readFile(yushangFile);
    yushangRes.writeHead(200,{'Content-Type':yushangMime[extname(yushangFile)]||'application/octet-stream'}).end(yushangBytes);
  }catch{yushangRes.writeHead(404).end();}
});
await new Promise(yushangDone=>yushangServer.listen(0,'127.0.0.1',yushangDone));
yushangOrigin='http://127.0.0.1:'+yushangServer.address().port;
const yushangModelBase=yushangOrigin;
function yushangSpawn(yushangCommand,yushangArgs,yushangOptions){return spawn(yushangCommand,yushangArgs,{...yushangOptions,cwd:yushangTmp,env:yushangFixtureEnv});}
function yushangPythonRun(yushangArgs){return spawnSync(yushangPythonBin,['-BI',...yushangArgs],{cwd:yushangTmp,env:yushangFixtureEnv,encoding:'utf8',timeout:5000});}
async function yushangFeed(yushangStage){
  const yushangNow=Date.now();
  const yushangTitles=[yushangTitle,yushangSecond,yushangThird].slice(0,yushangStage);
  if(yushangAnnotationOnly)yushangTitles.push(yushangOldTitle);
  const yushangItems=yushangTitles.map((yushangText,yushangI)=>`<item><title>${yushangText}</title><link>http://127.0.0.1/qa-only/${yushangI}</link><pubDate>${new Date(yushangNow-(yushangText===yushangOldTitle?48*3600000:yushangAnnotationOnly?15*60000:(3-yushangI)*1000)).toUTCString()}</pubDate><description>离线验收素材，不代表真实新闻。</description></item>`).join('');
  await writeFile(join(yushangTmp,'sample.xml'),`<?xml version="1.0"?><rss version="2.0"><channel><title>隔离 RSS</title>${yushangItems}</channel></rss>`);
}
await writeFile(join(yushangTmp,'feeds.json'),JSON.stringify({sources:[{name:'验收 RSS',file:'sample.xml',poll_seconds:1}]}));
await yushangFeed(1);
async function yushangPrepareMultiFeeds(){
  const yushangNow=Date.now();
  for(const yushangInstance of yushangMultiInstances){
    const {label:yushangLabel}=yushangInstance;
    const yushangFile=`multi-${yushangLabel}.xml`;
    // The older east item forces the reader to fetch detail independently of its 24h polling cache.
    const yushangItems=['shared',yushangLabel].map((yushangSlug,yushangI)=>`<item><title>${yushangMultiTitles[yushangSlug]}</title><link>http://127.0.0.1/qa-multi/${yushangSlug}</link><pubDate>${new Date(yushangNow-(yushangSlug==='east'?25*3600000:60000*(yushangI+1))).toUTCString()}</pubDate><description>多服务离线夹具 ${yushangSlug}，不代表真实报道。</description></item>`).join('');
    await writeFile(join(yushangTmp,yushangFile),`<?xml version="1.0"?><rss version="2.0"><channel><title>${YUSHANG_SHARED_SOURCE}</title>${yushangItems}</channel></rss>`);
    yushangInstance.feeds=join(yushangTmp,`multi-${yushangLabel}.json`);
    await writeFile(yushangInstance.feeds,JSON.stringify({sources:[{name:YUSHANG_SHARED_SOURCE,file:yushangFile,poll_seconds:1}]}));
  }
}
function yushangBase(yushangInstance){return 'http://127.0.0.1:'+yushangInstance.port;}
async function yushangStop(yushangInstance){
  const yushangChild=yushangInstance.child;
  if(!yushangChildren.has(yushangInstance)||!yushangChild||yushangChild.exitCode!==null||yushangChild.signalCode!==null||!yushangChild.pid)return;
  const yushangExit=new Promise(yushangDone=>yushangChild.once('exit',yushangDone));
  yushangChild.kill('SIGTERM');
  const yushangKill=setTimeout(()=>yushangChild.kill('SIGKILL'),5000);
  try{await yushangExit;}finally{clearTimeout(yushangKill);}
}
async function yushangStart(yushangInstance,{yushangFeeds=false}={}){
  const yushangFirst=!yushangInstance.port;
  const yushangChild=yushangSpawn(yushangPythonBin,['-BEs',join(yushangCollectorCopy,'yushang_collector.py'),'--local-only','--port',String(yushangInstance.port),'--db',yushangInstance.db,...(yushangInstance.feeds||yushangFeeds?['--config',yushangInstance.feeds||join(yushangTmp,'feeds.json')]:['--start-paused'])],{stdio:['ignore','pipe','pipe']});
  yushangInstance.child=yushangChild;yushangChildren.add(yushangInstance);
  let yushangOutput='';
  await new Promise((yushangDone,yushangReject)=>{
    const yushangWait=setTimeout(()=>yushangReject(Error('采集端启动超时')),8000);
    const yushangParse=yushangChunk=>{
      yushangOutput+=yushangChunk;
      const yushangMatch=yushangOutput.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if(yushangMatch){
        clearTimeout(yushangWait);
        const yushangPort=Number(yushangMatch[1]);
        if(yushangPort===8114||yushangPort===8101||(!yushangFirst&&yushangInstance.port!==yushangPort)){
          yushangReject(Error('隔离采集端未在预期的测试端口启动'));return;
        }
        yushangInstance.port=yushangPort;yushangDone();
      }
    };
    let yushangStderr='';
    yushangChild.stdout.on('data',yushangParse);
    yushangChild.stderr.on('data',yushangChunk=>{yushangStderr=(yushangStderr+yushangChunk).slice(-2000);});
    yushangChild.once('error',yushangE=>{clearTimeout(yushangWait);yushangReject(yushangE);});
    yushangChild.once('close',yushangCode=>{clearTimeout(yushangWait);yushangReject(Error('隔离采集端退出 '+yushangCode+'：'+yushangRedact(yushangStderr)));});
  });
  yushangCollectors.set(yushangBase(yushangInstance),yushangInstance);
  if(yushangFirst){
    const yushangSeed=yushangPythonRun(['-c',`import sqlite3, sys, hashlib
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("INSERT INTO yushang_api_keys VALUES (?,?,?,?,?,datetime('now'),NULL)", ('qa','offline fixture','qa-only',hashlib.sha256(sys.argv[2].encode('ascii')).hexdigest(),'write'))`,yushangInstance.db,yushangInstance.key]);
    assert.equal(yushangSeed.status,0,'隔离库测试凭据初始化失败');
    assert.equal((await yushangBackend('/v1/news?limit=1','GET',null,yushangInstance,'')).status,401);
  }
}
async function yushangBackend(yushangPath,yushangMethod='GET',yushangBody,yushangInstance=yushangMain,yushangKey=yushangInstance.key){
  if(!yushangChildren.has(yushangInstance)||!yushangInstance.child||yushangInstance.child.exitCode!==null||yushangInstance.child.signalCode!==null)throw Error('隔离采集端已停止');
  if(!yushangPath.startsWith('/')||yushangPath.startsWith('//')||yushangCollectors.get(yushangBase(yushangInstance))!==yushangInstance)throw Error('非隔离采集端请求');
  return fetch(yushangBase(yushangInstance)+yushangPath,{method:yushangMethod,headers:{...(yushangBody?{'Content-Type':'application/json'}:{}),...(yushangPath.startsWith('/v1/')&&yushangKey?{'X-API-Key':yushangKey}:{})},body:yushangBody||undefined,redirect:'error',signal:AbortSignal.timeout(6000)});
}
const yushangPending=new Map();let yushangBuf='';
function yushangRpc(yushangMethod,yushangParams={},yushangId=yushangSession){return new Promise((yushangYes,yushangNo)=>{
  const id=++yushangSeq;
  const yushangTime=setTimeout(()=>{yushangPending.delete(id);yushangNo(Error('CDP 超时 '+yushangMethod));},Number(process.env.QA_CDP_TIMEOUT)||(yushangMethod==='Target.createTarget'?45000:14000));
  yushangPending.set(id,{yes:yushangYes,no:yushangNo,t:yushangTime});
  yushangChrome.stdio[3].write(JSON.stringify({id,method:yushangMethod,params:yushangParams,sessionId:yushangId})+'\0');
});}
function yushangRejectBridge(yushangReason){
  yushangBridgeDenied.push(yushangReason);
  throw Error(yushangReason);
}
function yushangPair(yushangService){return yushangService.id+'|'+yushangService.base_url;}
function yushangPublicConfig(){
  return {...yushangConfig,yushang_providers:yushangDirectoryOpen?[{id:'alpha',provider_id:'fixture',name:'模拟供应商 · 行情与情报',website:'https://merchant.example.org/',claim_url:'https://merchant.example.org/free',status:'active',primary:true,signals_write:false},{id:'other',name:'模拟供应商 · 仅新闻',primary:false,signals_write:false}]:[],
    yushang_provider:yushangProviderKey?{id:'alpha',scope:'7'.repeat(32),api_key:yushangDirectoryOpen?YUSHANG_PLACEHOLDER:''}:{},ai:{...yushangConfig.ai,api_key:yushangConfig.ai?.api_key?YUSHANG_PLACEHOLDER:''},newshub:{...yushangConfig.newshub,api_key:yushangConfig.newshub?.api_key?YUSHANG_PLACEHOLDER:''},
    yushang_services:yushangConfig.yushang_services.map(yushangService=>({...yushangService,api_key:yushangServiceKeys.has(yushangPair(yushangService))?YUSHANG_PLACEHOLDER:''}))};
}
function yushangWriteConfig(yushangNext){
  if('yushang_self' in yushangNext||'yushang_providers' in yushangNext||JSON.stringify(yushangNext).includes('antitone-provider.invalid'))yushangRejectBridge('虚拟地址或目录不得落盘');
  if('yushang_provider' in yushangNext){
    const yushangChoice=yushangNext.yushang_provider;
    if(!yushangChoice.id)yushangProviderKey='';
    else if(yushangDirectoryOpen&&yushangChoice.id==='alpha'&&yushangChoice.api_key===yushangOther.key)yushangProviderKey=yushangOther.key;
    else if(!yushangDirectoryOpen||yushangChoice.id!=='alpha'||!yushangProviderKey||yushangChoice.api_key!==YUSHANG_PLACEHOLDER)yushangRejectBridge('供应商凭据错误');
    if(Object.keys(yushangNext).length===1)return;
    delete yushangNext.yushang_provider;
  }
  for(const yushangSection of ['newshub','ai']){
    if(yushangNext[yushangSection]?.api_key!==YUSHANG_PLACEHOLDER)continue;
    if(yushangNext[yushangSection].base_url!==yushangConfig[yushangSection].base_url||!yushangConfig[yushangSection].api_key)yushangRejectBridge('已保存凭据必须绑定原地址');
    yushangNext[yushangSection].api_key=yushangConfig[yushangSection].api_key;
  }
  const yushangServices=yushangNext.yushang_services??[];
  const yushangNextKeys=new Map(),yushangIds=new Set(),yushangBases=new Set([yushangNext.newshub?.base_url]);
  if(!Array.isArray(yushangServices)||yushangServices.length>5)yushangRejectBridge('附加服务配置不是有效列表');
  for(const yushangService of yushangServices){
    if(!yushangService||typeof yushangService.id!=='string'||!YUSHANG_SERVICE_ID.test(yushangService.id)||typeof yushangService.name!=='string'||!yushangService.name.trim()||typeof yushangService.enabled!=='boolean'||typeof yushangService.api_key!=='string'||!yushangCollectors.has(yushangService.base_url))yushangRejectBridge('附加服务配置不符合隔离夹具契约');
    if(yushangIds.has(yushangService.id)||yushangBases.has(yushangService.base_url))yushangRejectBridge('采集服务 ID 或地址重复');
    yushangIds.add(yushangService.id);yushangBases.add(yushangService.base_url);
    const yushangBinding=yushangPair(yushangService);
    const yushangKey=yushangService.api_key===YUSHANG_PLACEHOLDER?yushangServiceKeys.get(yushangBinding):yushangService.api_key;
    if(yushangService.api_key===YUSHANG_PLACEHOLDER&&!yushangKey)yushangRejectBridge('附加凭据必须绑定原 ID 和地址');
    if(yushangKey)yushangNextKeys.set(yushangBinding,yushangKey);
  }
  yushangNext.yushang_services=yushangServices.map(({api_key:_,...yushangService})=>yushangService);
  Object.assign(yushangConfig,yushangNext);yushangServiceKeys=yushangNextKeys;
}
async function yushangInvoke(yushangArgs){
  const [yushangCommand,yushangParams]=yushangArgs;
  yushangCalls.push(yushangCommand);
  if(yushangCommand==='read_config'){
    // Apply the simulated catalog revocation at next boot, not in the previous page.
    if(yushangRetireOnLoad){yushangDirectoryOpen=false;yushangRetireOnLoad=false;}
    return JSON.stringify(yushangPublicConfig());
  }
  if(yushangCommand==='yushang_catalog')return {status:yushangDirectoryOpen?'ready':'closed',services:yushangPublicConfig().yushang_providers};
  if(yushangCommand==='yushang_market_session'){
    const action=yushangParams.action;assert.ok(['status','takeover','release'].includes(action));yushangSeatActions.push(action);
    if(action==='takeover'){assert.ok(yushangSeatBusy);yushangSeatBusy=false;}
    return {status:yushangDirectoryOpen&&yushangProviderKey&&action!=='release'?(yushangSeatBusy?'conflict':'ok'):'idle',expires_at:null};
  }
  if(yushangCommand==='yushang_experience'){
    if(yushangParams.action!=='state')yushangRejectBridge('测试未授权使用统计');
    return {enabled:false,status:'unconfigured'};
  }
  if(yushangCommand==='write_config'){yushangWriteConfig(JSON.parse(yushangParams.json));return null;}
  if(yushangCommand==='yushang_collector_manage')throw Error('独立桌面没有采集管理命令');
  if(yushangCommand==='open_url'){
    // Capture the request, never launch a real browser process or navigate outside the fixture.
    yushangOpenedUrls.push(yushangParams.url);return null;
  }
  if(yushangCommand==='yushang_desktop_update'){
    if(yushangProviderKey)yushangRejectBridge('切换供应商期间不得请求更新');
    const yushangInstance=yushangCollectors.get(yushangConfig.newshub.base_url);
    if(!yushangInstance||!yushangConfig.newshub.api_key||yushangParams.action!=='check')throw Error('未配对或不允许更新操作');
    if(yushangConfig.newshub.api_key!==yushangInstance.key)yushangRejectBridge('更新请求不允许混发实例凭据');
    const yushangReply=await yushangBackend('/v1/system/version','GET',null,yushangInstance,yushangConfig.newshub.api_key);
    yushangNetwork.push(['GET','/v1/system/version',yushangReply.status,yushangInstance.label]);
    if(!yushangReply.ok)throw Error('采集端版本检查失败');
    return {status:'unconfigured'};
  }
  if(yushangCommand==='http_request'){
    const yushangUrl=new URL(yushangParams.url),yushangPath=yushangUrl.pathname+yushangUrl.search;
    if(yushangProviderOnly&&yushangUrl.origin===YUSHANG_QA_PROVIDER){
      if(!yushangDirectoryOpen)yushangRejectBridge('退市后调用供应商');
      if(!yushangProviderKey)yushangRejectBridge('无有效凭据时调用供应商');
      if(yushangParams.method!=='GET'||!yushangUrl.pathname.startsWith('/v1/')||/system|admin|stream|login/.test(yushangPath))yushangRejectBridge('未授权的供应商方法或路径');
      if((yushangParams.headers||[]).some(([yushangName])=>/^(x-api-key|authorization)$/i.test(yushangName)))yushangRejectBridge('凭据不得从页面传递');
      if(yushangUrl.pathname.startsWith('/v1/astock/')){
        const yushangKind=yushangUrl.pathname.split('/').pop();
        const yushangRow={code:'600519',name:'模拟股票',pct:3.45,price:42.1,lbc:3,reason:'演示披露'};
        const yushangData={status:'ok',trade_date:'2026-12-11',partial:false,stale:true,source:'offline_fixture',pool:[yushangRow],total:1};
        if(yushangKind==='auction')Object.assign(yushangData,{basis:'opening_auction_final',sample_size:4,partial:true,pool:[{...yushangRow,volume:200,amount:842000}]});
        yushangNetwork.push(['GET',yushangPath,'mock','market']);return {status:200,body:JSON.stringify(yushangData)};
      }
      if(yushangUrl.pathname==='/v1/market/close'||/^\/v1\/(news|stories|signals|briefing)(?:\/|$)/.test(yushangUrl.pathname)){
        const yushangReply=await yushangBackend(yushangPath,'GET',null,yushangOther,yushangProviderKey);
        yushangNetwork.push(['GET',yushangPath,yushangReply.status,'market']);return {status:yushangReply.status,body:await yushangReply.text()};
      }
      yushangNetwork.push(['GET',yushangPath,'mock','market']);
      return {status:200,body:JSON.stringify({items:[],quotes:[],missing:[],partial:true,stale:true})};
    }
    if(yushangProviderKey&&yushangUrl.origin===yushangConfig.newshub.base_url)yushangRejectBridge('市场主服务运行时不得使用自建主服务');
    if(yushangUrl.hostname!=='127.0.0.1'){yushangExternal.add(yushangUrl.origin);throw Error('隔离验收阻断外部请求');}
    if(yushangUrl.protocol!=='http:'||yushangUrl.port==='8114'||yushangUrl.username||yushangUrl.password||yushangUrl.hash)yushangRejectBridge('非隔离地址或带凭据的请求');
    if(yushangUrl.origin===yushangModelBase){
      if(!yushangConfig.ai?.api_key||!yushangConfig.ai.base_url||new URL(yushangConfig.ai.base_url).origin!==yushangModelBase)yushangRejectBridge('模型未配对到本机替身');
      if(yushangConfig.ai.api_key!==YUSHANG_MODEL_KEY||(yushangParams.headers||[]).some(([yushangName])=>/^(x-api-key|authorization)$/i.test(yushangName)))yushangRejectBridge('模型桥不允许混发实例凭据');
      yushangMockCalls.push(yushangPath);
      const yushangPayload=JSON.parse(yushangParams.body||'{}');
      const yushangPrompt=yushangPayload.messages?.map(yushangMessage=>yushangMessage.content).join('\n')||'';
      let yushangAnswer='qa-pong';
      if(yushangPrompt.includes('前期调研'))yushangAnswer=JSON.stringify({comps:[],notes:[],catalysts:[],excluded:[]});
      else if(yushangPrompt.includes('【待审句子】'))yushangAnswer=JSON.stringify({edits:{},notes:[]});
      else if(yushangPrompt.includes('【已定论点'))yushangAnswer=JSON.stringify({});
      else if(yushangPrompt.includes('【事实表】'))yushangAnswer=JSON.stringify({stance:'隔离验收夹具论点',one_line:'隔离测试研报，不代表真实投资分析。',scenarios:{},pillars:[]});
      const yushangMessage={role:'assistant',content:yushangAnswer};
      return {status:200,body:JSON.stringify(yushangUrl.pathname.endsWith('/models')?{data:[{id:'qa-model'}]}:{choices:[{message:yushangMessage,finish_reason:'stop'}]})};
    }
    if((yushangParams.headers||[]).some(([yushangName])=>/^(x-api-key|authorization)$/i.test(yushangName)))yushangRejectBridge('采集请求不接受 WebView 明文密钥');
    const yushangPrimary=yushangUrl.origin===yushangConfig.newshub.base_url;
    const yushangService=yushangConfig.yushang_services.find(yushangEntry=>yushangEntry.base_url===yushangUrl.origin);
    if(!yushangPrimary&&!yushangService?.enabled)yushangRejectBridge('桌面只读取启用且已保存的配对地址');
    if(!yushangPrimary&&(yushangParams.method!=='GET'||yushangParams.body||!YUSHANG_EXTRA_ROUTE.test(yushangUrl.pathname)))yushangRejectBridge('附加服务只允许 GET 新闻与事件');
    const yushangInstance=yushangCollectors.get(yushangUrl.origin),yushangKey=yushangPrimary?yushangConfig.newshub.api_key:yushangServiceKeys.get(yushangPair(yushangService));
    if(!yushangInstance)yushangRejectBridge('非验收端点');
    if(yushangPath.startsWith('/v1/')&&!yushangKey)return {status:401,body:''};
    if(yushangKey&&yushangKey!==yushangInstance.key)yushangRejectBridge('采集请求不允许混发实例凭据');
    if(/\/(stream|replay)(\/|\?|$)/.test(yushangPath))yushangUnsupported.push(yushangPath);
    if(yushangPath==='/healthz'||yushangUrl.pathname==='/v1/market/close'||/^\/v1\/(news(?:\/|\?|$)|stories\/|briefing(?:\/|\?|$)|signals\/)/.test(yushangPath)){
      let yushangReply;
      try{yushangReply=await yushangBackend(yushangPath,yushangParams.method,yushangParams.body,yushangInstance,yushangKey);}
      catch(yushangError){yushangNetwork.push([yushangParams.method,yushangPath,'offline',yushangInstance.label]);throw yushangError;}
      yushangNetwork.push([yushangParams.method,yushangPath,yushangReply.status,yushangInstance.label]);
      if(yushangStaleWire&&yushangUrl.pathname==='/v1/news'&&yushangReply.ok){
        const yushangList=await yushangReply.json();
        yushangList.items=yushangList.items.map(v=>v.id===yushangStaleWire.id?yushangStaleWire:v);
        return {status:200,body:JSON.stringify(yushangList)};
      }
      return {status:yushangReply.status,body:yushangReply.ok?yushangRedact(await yushangReply.text()):''};
    }
    if(yushangMultiOnly)yushangNetwork.push([yushangParams.method,yushangPath,'mock',yushangInstance.label]);
    if(yushangUrl.pathname==='/v1/market/breadth')return {status:200,body:JSON.stringify({adv:1200,dec:900,flat:100,total:2200,source:'isolated_fixture',scope:'sh_sz_a_shares',partial:true,stale:true,as_of:'2026-12-11T07:00:00Z',up:[],down:[],industries:[]})};
    if(yushangUrl.pathname==='/v1/quotes'){
      if(yushangPath.includes('sz000776'))await delay(350);
      const yushangRows=['sh600519','sh600036','sz000776'].filter(yushangS=>yushangUrl.searchParams.get('symbols')?.split(',').includes(yushangS)).map(yushangS=>({symbol:yushangS,name:yushangS==='sh600519'?'贵州茅台':yushangS==='sz000776'?'广发证券':'招商银行',price:yushangS==='sh600519'?1532.6:yushangS==='sz000776'?19.07:39.8,change_percent:1.78,total_shares:1250000000,quote_time:new Date(Date.now()-(yushangQuoteMode==='stale'?3600000:0)).toISOString(),stale:yushangQuoteMode==='stale'}));
      return {status:200,body:JSON.stringify({quotes:yushangRows})};
    }
    if(yushangUrl.pathname.startsWith('/v1/entities/')&&yushangUrl.pathname.endsWith('/fundamentals'))return {status:200,body:JSON.stringify({periods:[{period_end:'2025-12-31',report_type:'年报',revenue:13000000000,net_profit:2000000000,roe:12},{period_end:'2024-12-31',report_type:'年报',revenue:11000000000,net_profit:1800000000,roe:11}],segments:{},unlocks:[]})};
    if(yushangUrl.pathname==='/v1/calendar')return {status:200,body:'{"items":[]}'};
    if(yushangUrl.pathname==='/v1/company-profile')return {status:200,body:JSON.stringify({name:'离线模拟档案',industry_em:'业务测试',profile:'为浏览器验收构造，非公司真实资料。'})};
    if(yushangUrl.pathname==='/v1/stocks/kline'){
      const yushangRows={};for(const yushangCode of yushangUrl.searchParams.get('codes').split(','))yushangRows[yushangCode]={bars:Array.from({length:12},(_yushangUnused,yushangI)=>({ts:new Date(Date.now()-(12-yushangI)*86400000).toISOString(),open:100+yushangI,close:101+yushangI,high:102+yushangI,low:99+yushangI,volume:1000}))};
      return {status:200,body:JSON.stringify({bars:yushangRows})};
    }
    return {status:503,body:'{"error":"offline QA: no market fixture for this route"}'};
  }
  if(yushangCommand==='app_is_dev')return false;
  if(yushangCommand==='store_meta_read')return yushangAnnotationOnly?JSON.stringify({source:yushangConfig.newshub?.base_url}):'null';
  if(yushangAnnotationOnly&&yushangCommand==='store_append_many'){if(yushangParams.kind==='news')yushangStoreLines.push(...yushangParams.lines);return null;}
  if(yushangAnnotationOnly&&yushangCommand==='store_read_tail'&&yushangParams.kind==='news')return yushangStoreLines.slice(-yushangParams.n);
  if(/^(store_read|data_read|list_)/.test(yushangCommand))return [];
  if(/^(ws_start|sse_start)$/.test(yushangCommand))yushangUnsupported.push(yushangCommand);
  return null;
}
async function yushangEval(yushangExpression,yushangContext){
  const yushangValue=await yushangRpc('Runtime.evaluate',{expression:yushangExpression,awaitPromise:true,returnByValue:true,...(yushangContext&&{contextId:yushangContext})});
  if(yushangValue.exceptionDetails)throw Error(yushangValue.exceptionDetails.exception?.description||yushangValue.exceptionDetails.text);
  return yushangValue.result.value;
}
async function yushangWait(yushangCondition,yushangMs=Number(process.env.QA_WAIT_MS)||7000){
  const yushangUntil=Date.now()+yushangMs;
  do{if(await yushangEval(yushangCondition))return;await delay(130);}while(Date.now()<yushangUntil);
  throw Error('等待超时：'+yushangCondition);
}
async function yushangClick(yushangSelector){
  const yushangSel=JSON.stringify(yushangSelector);
  await yushangWait(`(()=>{const e=document.querySelector(${yushangSel});if(!e||e.disabled||!e.getClientRects().length)return false;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect(),t=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return t===e||e.contains(t);})()`);
  const yushangP=await yushangEval(`(()=>{const r=document.querySelector(${yushangSel}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await yushangRpc('Input.dispatchMouseEvent',{type:'mouseMoved',...yushangP});
  await delay(130);
  const yushangActual=await yushangEval(`(()=>{const r=document.querySelector(${yushangSel}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for(const yushangType of ['mousePressed','mouseReleased'])await yushangRpc('Input.dispatchMouseEvent',{type:yushangType,button:'left',clickCount:1,...yushangActual});
  await delay(320);
}
async function yushangInput(yushangSelector,yushangText){
  await yushangClick(yushangSelector);
  await yushangRpc('Input.insertText',{text:yushangText});
}
async function yushangKey(yushangName,yushangModifiers=0){
  for(const yushangType of ['keyDown','keyUp'])await yushangRpc('Input.dispatchKeyEvent',{type:yushangType,key:yushangName,modifiers:yushangModifiers});
}
async function yushangCommand(yushangWords){
  await yushangKey('k',2);
  await yushangWait(`document.querySelector('#cmdInput').getClientRects().length`);
  await yushangInput('#cmdInput',yushangWords);await yushangKey('Enter');await delay(300);
}
async function yushangShot(yushangName){
  // Do not capture a credential even if a regression echoed it as ordinary page text.
  const yushangText=await yushangEval(`document.documentElement.innerText+'\\n'+[...document.querySelectorAll('input,textarea,[title],[aria-label],canvas')].filter(e=>e.getClientRects().length).map(e=>[e.value,e.title,e.getAttribute('aria-label')].join(' ')).join('\\n')`);
  if(yushangRedact(yushangText)!==yushangText)throw Error('截图已阻止：页面仍含测试凭据');
  const {data:yushangData}=await yushangRpc('Page.captureScreenshot',{format:'png'});
  await writeFile(join(yushangEvidence,yushangName+'.png'),Buffer.from(yushangData,'base64'));
}
async function yushangStep(yushangName,yushangFunction){
  try{await yushangFunction();yushangTests.push({name:yushangName,status:'pass'});console.log('通过',yushangName);}
  catch(yushangE){
    const yushangMessage=yushangRedact(yushangE?.message||yushangE);
    yushangTests.push({name:yushangName,status:'fail',error:yushangMessage});console.log('失败',yushangName,yushangMessage);
    if(yushangSession){await yushangShot('failed-'+(yushangTests.length)).catch(()=>{});await yushangEval(`for(const id of ['wxExit','pageBack3','pageBack8','pageBack10','pageBack11','setClose','coClose']){const e=document.getElementById(id);if(e?.getClientRects().length)e.click();}`).catch(()=>{});}
  }
}
function yushangPutAnnotation(yushangId,yushangSummary,yushangLegacy=false,yushangTrusted=false){
  // 写入临时库中由真实采集器读取的结果；v3 使用采集端生产校验，零模型/密钥请求。
  const yushangItem={id:1,title_zh:'离线模型译题',summary:yushangSummary,importance:5,importance_reason:'离线判级理由',sentiment:-0.4,sentiment_strength:2,finance_relevance:.9,region:'US',content_type:'report',certainty:'reported',story_title:'不是实际事件名',story_digest:'模型事件提炼夹具',keywords:'隔离,验收',
    instruments:[{symbol:'000002',exchange:'XSHE',market_code:'market.cn_equity',role:'subject'},{symbol:'600036',exchange:'XSHG',market_code:'market.cn_equity',role:'analyst'}],
    themes:[{code:'theme.chip_domestic',confidence:.8}],taxonomy_codes:['topic.technology','sector.technology'],
    market_impacts:[{market_code:'market.cn_equity',relation:'spillover',direction:'negative',confidence:.7,rationale:'模型传导夹具'}],
    spillover_chain:[{node:'模拟传导节点',direction:'negative',effect:'<b>纯文本</b>'}]};
  const yushangInput=yushangLegacy?{summary:yushangSummary,importance:2,sentiment:0,tickers:['000002'],sectors:[],keywords:[] }:{items:[yushangItem]};
  const yushangPython=yushangPythonRun(['-c',`import json, sys, sqlite3
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).parent / 'collector'))
from yushang_ai import _yushang_result
out = _yushang_result(sys.argv[3], yushang_v3=sys.argv[4]=='3')
with sqlite3.connect(sys.argv[1]) as db:
    if sys.argv[5]=='yes':
        seq=db.execute('SELECT yushang_seq FROM yushang_news WHERE yushang_id=?',(sys.argv[2],)).fetchone()[0]
        db.execute('INSERT INTO yushang_news_tags(seq,ticker,market,sector) VALUES (?,?,?,?)',(seq,'000002','market.cn_equity',None))
    db.execute("INSERT OR REPLACE INTO yushang_ai_results VALUES (?,?,1,datetime('now'))",(sys.argv[2],json.dumps(out)))`,yushangMain.db,yushangId,JSON.stringify(yushangInput),yushangLegacy?'1':'3',yushangTrusted?'yes':'no']);
  assert.equal(yushangPython.status,0,yushangPython.stderr||String(yushangPython.error));
}
const yushangBody=yushangText=>`document.body.innerText.includes(${JSON.stringify(yushangText)})`;
const yushangTextOf=(yushangSelector,yushangText)=>`document.querySelector(${JSON.stringify(yushangSelector)})?.textContent.includes(${JSON.stringify(yushangText)})`;
const yushangVisible=yushangSelector=>`(()=>{const e=document.querySelector(${JSON.stringify(yushangSelector)});return !!(e?.getClientRects().length&&getComputedStyle(e).visibility==='visible');})()`;
const yushangInputEquals=(yushangSelector,yushangValue)=>`document.querySelector(${JSON.stringify(yushangSelector)})?.value===${JSON.stringify(yushangValue)}`;
const yushangNetworkCount=(yushangLabel,yushangPath,yushangStatus)=>yushangNetwork.filter(([yushangMethod,yushangWire,yushangCode,yushangSource])=>yushangMethod==='GET'&&yushangSource===yushangLabel&&yushangWire.split('?')[0]===yushangPath&&(yushangStatus===undefined||yushangCode===yushangStatus)).length;
const yushangBrowserPaired=()=>yushangWait(`!document.querySelector('#setOverlay').classList.contains('on')`);
async function yushangFixtureItems(yushangInstance){
  for(let yushangI=0;yushangI<25;yushangI++){
    const yushangReply=await yushangBackend('/v1/news?limit=10','GET',null,yushangInstance);
    assert.equal(yushangReply.status,200);
    const {items:yushangItems}=await yushangReply.json();
    if(yushangItems.length===2)return yushangItems;
    await delay(200);
  }
  throw Error('缺少独立 RSS 报道：'+yushangInstance.label);
}
async function yushangVerifyFeeds(){
  const yushangItems=Object.fromEntries(await Promise.all(yushangMultiInstances.map(async yushangInstance=>{
    await yushangFixtureItems(yushangInstance);
    // Seed deterministic model output in the isolated DB; the real collector does the enrichment/REST projection.
    const yushangSeed=yushangPythonRun(['-c',`import json, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    fixture = dict(schema_version=3, importance=3, content_type='report', event_type='event.monetary_policy', taxonomy_codes=['topic.monetary_policy'])
    for (uid,) in db.execute('SELECT yushang_id FROM yushang_news'):
        db.execute("INSERT INTO yushang_ai_results VALUES(?,?,1,datetime('now'))", (uid, json.dumps(fixture)))`,yushangInstance.db]);
    assert.equal(yushangSeed.status,0,'隔离库模拟标注初始化失败');
    return [yushangInstance.label,await yushangFixtureItems(yushangInstance)];
  })));
  let yushangShared;
  assert.equal(new Set(yushangMultiInstances.map(yushangInstance=>yushangInstance.child.pid)).size,yushangMultiInstances.length);
  for(const yushangInstance of yushangMultiInstances){
    const yushangRows=yushangItems[yushangInstance.label];
    assert.deepEqual(yushangRows.map(yushangItem=>yushangItem.title).sort(),[yushangMultiTitles.shared,yushangMultiTitles[yushangInstance.label]].sort());
    assert.ok(yushangRows.every(yushangItem=>yushangItem.classification_status==='classified'&&yushangItem.radar_eligible),'隔离夹具必须通过实时流准入');
    const yushangCommon=yushangRows.find(yushangItem=>yushangItem.title===yushangMultiTitles.shared);
    assert.equal(yushangCommon.source.name,YUSHANG_SHARED_SOURCE);
    assert.equal(yushangCommon.source.url,'http://127.0.0.1/qa-multi/shared');
    if(yushangShared)for(const yushangField of ['id','title','source','published_at'])assert.deepEqual(yushangCommon[yushangField],yushangShared[yushangField]);
    yushangShared=yushangCommon;
    const yushangUnique=yushangRows.find(yushangItem=>yushangItem.title!==yushangMultiTitles.shared);
    assert.ok(yushangUnique.story_id&&yushangUnique.story_id!==yushangCommon.story_id,'独有报道必须有独立事件');
    const [yushangDetail,yushangStory]=await Promise.all(['/v1/news/'+yushangUnique.id,'/v1/stories/'+yushangUnique.story_id].map(async yushangPath=>{
      const yushangReply=await yushangBackend(yushangPath,'GET',null,yushangInstance);
      assert.equal(yushangReply.status,200);
      return yushangReply.json();
    }));
    assert.equal(yushangDetail.title,yushangUnique.title);
    assert.equal(yushangStory.items[0].title,yushangUnique.title);
    assert.equal((await yushangBackend('/v1/news?limit=1','GET',null,yushangInstance,yushangInstance===yushangMain?yushangOther.key:yushangMain.key)).status,401);
  }
  assert.equal(new Set(Object.values(yushangItems).flat().map(yushangItem=>yushangItem.source.url)).size,4);
  return yushangItems;
}
async function yushangVerifyBridge(){
  // Directory metadata comes from native code and is never part of a settings write.
  const yushangWrite=({yushang_providers:_,...yushangValue})=>yushangInvoke(['write_config',{json:JSON.stringify(yushangValue)}]);
  const yushangRead=async()=>JSON.parse(await yushangInvoke(['read_config',{}]));
  const yushangHttp=(yushangInstance,yushangPath,yushangMethod='GET',yushangHeaders=[])=>yushangInvoke(['http_request',{url:yushangBase(yushangInstance)+yushangPath,method:yushangMethod,headers:yushangHeaders}]);
  const yushangSnapshot=await yushangRead();
  await assert.rejects(yushangInvoke(['write_config',{json:JSON.stringify({yushang_providers:[{id:'alpha',primary:true}]})}]),/目录不得落盘/);
  assert.deepEqual(await yushangRead(),yushangSnapshot);
  const yushangServices=[yushangOther,yushangThirdInstance].map((yushangInstance,yushangI)=>({id:String(yushangI+1).repeat(32),name:yushangMultiNames[yushangInstance.label],base_url:yushangBase(yushangInstance),api_key:yushangInstance.key,enabled:true}));
  try{
    await yushangWrite({...yushangSnapshot,newshub:{base_url:yushangBase(yushangMain),api_key:yushangMain.key},yushang_services:yushangServices});
    const yushangPublic=await yushangRead();
    assert.equal(yushangPublic.newshub.api_key,YUSHANG_PLACEHOLDER);
    assert.ok(yushangPublic.yushang_services.every(yushangService=>yushangService.api_key===YUSHANG_PLACEHOLDER));
    await yushangWrite(yushangPublic);
    for(const yushangInstance of yushangMultiInstances)assert.equal((await yushangHttp(yushangInstance,'/v1/news?limit=1')).status,200);
    const yushangChanged=yushangPatch=>({...yushangPublic,yushang_services:[{...yushangPublic.yushang_services[0],...yushangPatch}]});
    const yushangBefore=yushangNetwork.length;
    await assert.rejects(yushangWrite(yushangChanged({id:'f'.repeat(32)})),/绑定原 ID 和地址/);
    await assert.rejects(yushangWrite(yushangChanged({base_url:yushangBase(yushangThirdInstance)})),/绑定原 ID 和地址/);
    assert.deepEqual(await yushangRead(),yushangPublic,'失败的写入不得影响原配置');
    await assert.rejects(yushangHttp(yushangOther,'/v1/news','GET',[['X-API-Key',yushangMain.key]]),/明文密钥/);
    for(const yushangPath of ['/healthz','/v1/news/stream','/v1/quotes','/v1/market/close','/v1/signals/rules','/v1/system/version','/v1/briefing'])await assert.rejects(yushangHttp(yushangOther,yushangPath),/只允许 GET 新闻与事件/);
    await assert.rejects(yushangHttp(yushangOther,'/v1/news','POST'),/只允许 GET 新闻与事件/);
    await yushangWrite(yushangChanged({api_key:yushangMain.key}));
    await assert.rejects(yushangHttp(yushangOther,'/v1/news'),/混发实例凭据/);
    await yushangWrite({...yushangPublic,yushang_services:[{...yushangServices[0],enabled:false}]});
    await assert.rejects(yushangHttp(yushangOther,'/v1/news'),/启用且已保存/);
    assert.equal(yushangNetwork.length,yushangBefore,'拒绝的请求不得进入 HTTP 层');
  }finally{await yushangWrite(yushangSnapshot);}
}
async function yushangAddService(yushangInstance){
  await yushangClick('#yushangServiceAdd');
  await yushangWait(`document.querySelector('#yushangServiceDialog')?.open`);
  if(yushangInstance===yushangOther){
    for(const yushangSelector of ['#yushangServiceName','#yushangServiceBase','#yushangServiceKey'])assert.ok(await yushangEval(yushangInputEquals(yushangSelector,'')),'新建表单应为空');
    await yushangShot('multi-00-add-empty');
  }
  assert.ok(await yushangEval(`document.querySelector('#yushangServiceEnabled')?.type==='checkbox'`));
  if(!await yushangEval(`document.querySelector('#yushangServiceEnabled').checked`))await yushangClick('#yushangServiceEnabled');
  await yushangInput('#yushangServiceName',yushangMultiNames[yushangInstance.label]);
  await yushangInput('#yushangServiceBase',yushangBase(yushangInstance));
  await yushangInput('#yushangServiceKey',yushangInstance.key);
  await yushangClick('#yushangServiceApply');
  await yushangWait(`!document.querySelector('#yushangServiceDialog').open`);
  await yushangWait(yushangTextOf('#yushangServiceList',yushangMultiNames[yushangInstance.label]));
}
function yushangBrowserTitleCount(yushangSelector,yushangTitle,yushangCount=1){
  return `[...document.querySelectorAll(${JSON.stringify(yushangSelector)})].filter(e=>e.textContent.trim()===${JSON.stringify(yushangTitle)}).length===${yushangCount}`;
}
async function yushangClickTitle(yushangSelector,yushangTitle,yushangAttribute){
  const yushangFind=`[...document.querySelectorAll(${JSON.stringify(yushangSelector)})].find(e=>e.querySelector('strong')?.textContent.trim()===${JSON.stringify(yushangTitle)})?.getAttribute(${JSON.stringify(yushangAttribute)})`;
  await yushangWait(yushangFind);
  const yushangId=await yushangEval(yushangFind);
  await yushangClick(`${yushangSelector}[${yushangAttribute}=${JSON.stringify(yushangId)}]`);
}
async function yushangRunMultiBrowser(yushangFixture){
  const yushangServiceIds={};
  const yushangRecentTitles='#feList .yushang-recent-row .yushang-recent-title';
  const yushangStoryTitles='#feList .yushang-story-row .yushang-story-list-title';
  const yushangRecentTitle=(yushangLabel,yushangCount=1)=>yushangBrowserTitleCount(yushangRecentTitles,yushangMultiTitles[yushangLabel],yushangCount);
  const yushangStoryTitle=(yushangLabel,yushangCount=1)=>yushangBrowserTitleCount(yushangStoryTitles,yushangMultiTitles[yushangLabel],yushangCount);
  const yushangRecentReady=()=>yushangWait(`document.querySelector('#yushangFeedRecent').getAttribute('aria-pressed')==='true'&&!document.querySelector('#yushangRecentRefresh').disabled`);
  const yushangOpenSettings=async()=>{await yushangClick('#btnSettings');await yushangClick('.set-tab[data-t="data"]');await yushangWait(yushangVisible('#yushangServiceAdd'));};
  const yushangChecked=yushangId=>`document.querySelector('#yushangServiceList [data-service-id="${yushangId}"] input[type="checkbox"]')?.checked`;
  const yushangCounts=(yushangLabels,yushangStatus)=>yushangLabels.map(yushangLabel=>yushangNetworkCount(yushangLabel,'/v1/news',yushangStatus));
  const yushangRequireNew=(yushangBefore,yushangAfter)=>assert.ok(yushangAfter.every((yushangCount,yushangI)=>yushangCount>yushangBefore[yushangI]),'预期每个指定实例都有新的独立新闻请求');
  const yushangLabels=yushangMultiInstances.map(yushangInstance=>yushangInstance.label);
  await yushangStep('多实例草稿：添加两个启用项，市场往返保持，保存前不读取附加端',async()=>{
    await yushangOpenSettings();
    const yushangWrites=yushangCalls.filter(yushangCommand=>yushangCommand==='write_config').length;
    for(const yushangInstance of [yushangOther,yushangThirdInstance])await yushangAddService(yushangInstance);
    const yushangDraftIds=await yushangEval(`Array.from(document.querySelectorAll('#yushangServiceList [data-service-id] input[type="checkbox"]'),e=>({id:e.closest('[data-service-id]').dataset.serviceId,checked:e.checked}))`);
    assert.equal(yushangDraftIds.length,2);
    assert.ok(yushangDraftIds.every(yushangRow=>YUSHANG_SERVICE_ID.test(yushangRow.id)&&yushangRow.checked));
    await yushangClick('label:has(#yushangMarketTab), button#yushangMarketTab');
    await yushangWait(`${yushangVisible('#yushangMarketList')}&&!${yushangVisible('#yushangServiceList')}`);
    await yushangShot('multi-00-market');
    await yushangClick('label:has(#yushangServicesTab), button#yushangServicesTab');
    await yushangWait(yushangVisible('#yushangServiceList'));
    for(const {id:yushangId} of yushangDraftIds)assert.ok(await yushangEval(yushangChecked(yushangId)));
    assert.equal(yushangCalls.filter(yushangCommand=>yushangCommand==='write_config').length,yushangWrites);
    assert.deepEqual(yushangConfig.yushang_services,[]);assert.deepEqual(yushangCounts(['east','west']),[0,0]);
    await yushangClick('#cfgSave');await yushangBrowserPaired();
    assert.equal(yushangConfig.newshub.base_url,yushangBase(yushangMain));
    assert.equal(yushangConfig.yushang_services.length,2);
    const yushangPublic=yushangPublicConfig();
    for(const yushangInstance of [yushangOther,yushangThirdInstance]){
      const yushangService=yushangPublic.yushang_services.find(yushangRow=>yushangRow.base_url===yushangBase(yushangInstance));
      assert.ok(yushangService&&yushangDraftIds.some(yushangDraft=>yushangDraft.id===yushangService.id)&&yushangService.enabled);
      assert.equal(yushangService.name,yushangMultiNames[yushangInstance.label]);
      assert.equal(yushangService.api_key,YUSHANG_PLACEHOLDER);
      assert.ok(yushangServiceKeys.get(yushangPair(yushangService))===yushangInstance.key,'保存后附加凭据必须按实例隔离');
      yushangServiceIds[yushangInstance.label]=yushangService.id;
    }
  });
  await yushangStep('实时流与最近采集合并多个实例，同源同原文只一条，副端详情路由正确',async()=>{
    await yushangWait(['main','west','shared'].map(yushangLabel=>yushangBrowserTitleCount('#feedList .fp-row > span',yushangMultiTitles[yushangLabel])).join(' && '));
    const yushangBefore=yushangCounts(yushangLabels,200);
    await yushangClick('#yushangRecentOpen');await yushangRecentReady();
    await yushangWait([...yushangLabels,'shared'].map(yushangLabel=>yushangRecentTitle(yushangLabel)).join(' && '));
    assert.equal(await yushangEval(`document.querySelectorAll(${JSON.stringify(yushangRecentTitles)}).length`),4);
    yushangRequireNew(yushangBefore,yushangCounts(yushangLabels,200));
    const yushangDetailId=yushangFixture.east.find(yushangItem=>yushangItem.title===yushangMultiTitles.east).id;
    const yushangDetailPath='/v1/news/'+yushangDetailId;
    const yushangDetailBefore=yushangNetworkCount('east',yushangDetailPath,200);
    await yushangClickTitle('#feList .yushang-recent-row',yushangMultiTitles.east,'data-id');
    await yushangWait(yushangTextOf('#focusBody .f-title',yushangMultiTitles.east));
    for(let yushangI=0;yushangI<40&&yushangNetworkCount('east',yushangDetailPath,200)===yushangDetailBefore;yushangI++)await delay(150);
    assert.ok(yushangNetworkCount('east',yushangDetailPath,200)>yushangDetailBefore,'副端新闻详情必须命中该副端的 REST');
    assert.equal(yushangNetworkCount('main',yushangDetailPath),0,'主端不代读副端新闻详情');
    await yushangShot('multi-01-recent');
  });
  await yushangStep('按事件覆盖三个实例，共用事件去重，副端事件及时间线出自原实例',async()=>{
    await yushangClick('#yushangFeedStories');
    await yushangWait([...yushangLabels,'shared'].map(yushangLabel=>yushangStoryTitle(yushangLabel)).join(' && '));
    const yushangStoryPath='/v1/stories/'+yushangFixture.west.find(yushangItem=>yushangItem.title===yushangMultiTitles.west).story_id;
    const yushangBefore=yushangNetworkCount('west',yushangStoryPath,200);
    await yushangClickTitle('#feList .yushang-story-row',yushangMultiTitles.west,'data-story-id');
    await yushangWait(yushangTextOf('#yushangStoryPanel .yushang-story-member-title',yushangMultiTitles.west));
    assert.ok(yushangNetworkCount('west',yushangStoryPath,200)>yushangBefore);
    assert.equal(yushangNetworkCount('main',yushangStoryPath),0);
    await yushangShot('multi-02-story');await yushangClick('#pageBack3');
  });
  await yushangStep('重载桌面后从原生配置恢复启用和凭据占位，再次分路读取',async()=>{
    const yushangReads=yushangCalls.filter(yushangCommand=>yushangCommand==='read_config').length;
    const yushangBefore=yushangCounts(yushangLabels,200);
    await yushangRpc('Page.reload');
    // Page.reload may resolve while the old document still has a live badge.
    const yushangReloadDeadline=Date.now()+20000;
    while(yushangCalls.filter(yushangCommand=>yushangCommand==='read_config').length===yushangReads&&Date.now()<yushangReloadDeadline)await delay(120);
    assert.ok(yushangCalls.filter(yushangCommand=>yushangCommand==='read_config').length>yushangReads);
    await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
    await yushangOpenSettings();
    for(const yushangId of Object.values(yushangServiceIds))await yushangWait(yushangChecked(yushangId));
    assert.ok(await yushangEval(yushangInputEquals('#cfgNhKey','')),'校验主端凭据未回显');
    await yushangClick(`#yushangServiceList [data-service-id="${yushangServiceIds.east}"] button[aria-label="编辑：${yushangMultiNames.east}"]`);
    await yushangWait(`document.querySelector('#yushangServiceDialog')?.open`);
    assert.ok(await yushangEval(yushangInputEquals('#yushangServiceKey','')),'打开附加端编辑表单也不得回填凭据');
    await yushangClick('#yushangServiceCancel');
    await yushangShot('multi-03-reloaded-settings');await yushangClick('#setClose');
    await yushangClick('#yushangRecentOpen');await yushangRecentReady();
    await yushangWait([...yushangLabels,'shared'].map(yushangLabel=>yushangRecentTitle(yushangLabel)).join(' && '));
    yushangRequireNew(yushangBefore,yushangCounts(yushangLabels,200));
  });
  await yushangStep('只停止隔离东端：西端、主端持续服务，同地址同数据库重启后恢复',async()=>{
    const yushangPort=yushangOther.port;
    await yushangStop(yushangOther);
    const yushangOfflineBefore=yushangNetworkCount('east','/v1/news','offline');
    const yushangBefore=yushangCounts(['main','west'],200);
    await yushangClick('#yushangRecentRefresh');await yushangRecentReady();
    await yushangWait(`${yushangRecentTitle('main')} && ${yushangRecentTitle('west')} && ${yushangRecentTitle('shared')}`);
    yushangRequireNew(yushangBefore,yushangCounts(['main','west'],200));
    assert.ok(yushangNetworkCount('east','/v1/news','offline')>yushangOfflineBefore);
    assert.equal(yushangMain.child.exitCode,null);assert.equal(yushangThirdInstance.child.exitCode,null);
    await yushangShot('multi-04-east-offline');
    await yushangStart(yushangOther);assert.equal(yushangOther.port,yushangPort);
    const yushangRestartBefore=yushangNetworkCount('east','/v1/news',200);
    await yushangClick('#yushangRecentRefresh');await yushangRecentReady();await yushangWait(yushangRecentTitle('east'));
    assert.ok(yushangNetworkCount('east','/v1/news',200)>yushangRestartBefore);
    await yushangClick('#pageBack3');
  });
  await yushangStep('撤选单个附加端，保存后新闻与事件移除该端独有条目，其余继续更新',async()=>{
    assert.ok(YUSHANG_SERVICE_ID.test(yushangServiceIds.east));
    await yushangOpenSettings();
    await yushangClick(`#yushangServiceList [data-service-id="${yushangServiceIds.east}"] input[type="checkbox"]`);
    await yushangWait(`!(${yushangChecked(yushangServiceIds.east)})`);
    assert.ok(yushangConfig.yushang_services.find(yushangEntry=>yushangEntry.id===yushangServiceIds.east)?.enabled,'撤选草稿保存前不得改变启用状态');
    await yushangClick('#cfgSave');await yushangBrowserPaired();
    assert.equal(yushangConfig.yushang_services.find(yushangEntry=>yushangEntry.id===yushangServiceIds.east)?.enabled,false);
    assert.equal(yushangConfig.yushang_services.find(yushangEntry=>yushangEntry.id===yushangServiceIds.west)?.enabled,true);
    const yushangBefore=yushangCounts(['main','west'],200),yushangDisabledBefore=yushangNetwork.filter(yushangRow=>yushangRow[3]==='east').length;
    await yushangClick('#yushangRecentOpen');await yushangRecentReady();
    await yushangWait(`${yushangRecentTitle('east',0)} && ${yushangRecentTitle('main')} && ${yushangRecentTitle('west')} && ${yushangRecentTitle('shared')}`);
    await yushangClick('#yushangFeedStories');
    await yushangWait(`${yushangStoryTitle('east',0)} && ${yushangStoryTitle('main')} && ${yushangStoryTitle('west')} && ${yushangStoryTitle('shared')}`);
    assert.equal(yushangNetwork.filter(yushangRow=>yushangRow[3]==='east').length,yushangDisabledBefore);
    yushangRequireNew(yushangBefore,yushangCounts(['main','west'],200));
    assert.equal(yushangOther.child.exitCode,null,'桌面撤选不能停止采集进程');
    await yushangShot('multi-05-east-disabled');await yushangClick('#pageBack3');
  });
  await yushangStep('附加端没有行情、预警、更新或简报流量；模拟模型无实网请求',async()=>{
    await yushangWait(yushangTextOf('#breadthBody','涨 1200'));
    await yushangClick('#btnWarn');await yushangWait(yushangVisible('#wnBody'));await yushangClick('#pageBack10');
    for(let yushangI=0;yushangI<30&&!yushangNetworkCount('main','/v1/signals/rules',200);yushangI++)await delay(150);
    await yushangEval(`document.querySelector('#btnBrief').click()`);await yushangWait(yushangTextOf('#yushangBriefStatus','暂无公共稿'));
    await yushangClick('#yushangBriefToday [data-brief="pre"]');await yushangWait(yushangTextOf('#bhDetail','采集端暂无'));
    for(const yushangPath of ['/v1/market/breadth','/v1/system/version','/v1/signals/rules','/v1/briefing'])assert.ok(yushangNetworkCount('main',yushangPath)>0,'主端未覆盖 '+yushangPath);
    for(const [yushangMethod,yushangPath,,yushangLabel] of yushangNetwork)if(yushangLabel!=='main')assert.ok(yushangMethod==='GET'&&YUSHANG_EXTRA_ROUTE.test(yushangPath.split('?')[0]),'附加端越权路由');
    assert.deepEqual(yushangBridgeDenied,[]);assert.deepEqual(yushangMockCalls,[]);assert.deepEqual(yushangErrors,[]);assert.deepEqual(yushangUnsupported,[]);
    assert.equal([...yushangExternal].some(yushangUrl=>/antione\.cc|antitone\.cc|desicterminal\.com/.test(yushangUrl)),false);
  });
}
try{
  let yushangMultiItems;
  if(yushangMultiOnly||yushangFixtureOnly||yushangProviderOnly){
    await yushangPrepareMultiFeeds();
    await Promise.all(yushangMultiInstances.map(yushangInstance=>yushangStart(yushangInstance)));
    yushangMultiItems=await yushangVerifyFeeds();
  }else await yushangStart(yushangMain,{yushangFeeds:true});
  if(yushangFixtureOnly){
    await yushangStep('多服务夹具：三个独立进程、共用原文、各自新闻详情与事件',async()=>assert.ok(yushangMultiItems));
    await yushangStep('原生桥替身：占位符绑定、跨实例拒绝、禁用及附加路由白名单',yushangVerifyBridge);
  }else{
  yushangChrome=yushangSpawn(yushangChromeBin,['--headless','--disable-renderer-backgrounding','--disable-background-timer-throttling','--no-first-run','--disable-background-networking','--disable-component-update','--disable-sync','--disable-quic','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-default-browser-check','--no-proxy-server','--remote-debugging-pipe','--user-data-dir='+join(yushangTmp,'chrome'),'--use-angle=swiftshader','--enable-unsafe-swiftshader','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']});
  yushangChrome.on('error',yushangError=>{
    for(const yushangTask of yushangPending.values()){clearTimeout(yushangTask.t);yushangTask.no(yushangError);}
    yushangPending.clear();
  });
  yushangChrome.stdio[4].setEncoding('utf8').on('data',yushangChunk=>{
    yushangBuf+=yushangChunk;let yushangEnd;
    while((yushangEnd=yushangBuf.indexOf('\0'))>=0){
      const yushangEvent=JSON.parse(yushangBuf.slice(0,yushangEnd));yushangBuf=yushangBuf.slice(yushangEnd+1);
      const yushangTask=yushangPending.get(yushangEvent.id);
      if(yushangTask){clearTimeout(yushangTask.t);yushangPending.delete(yushangEvent.id);yushangEvent.error?yushangTask.no(Error(yushangEvent.error.message)):yushangTask.yes(yushangEvent.result);}
      if(yushangEvent.method==='Runtime.exceptionThrown')yushangErrors.push(yushangRedact(yushangEvent.params.exceptionDetails.exception?.description||yushangEvent.params.exceptionDetails.text));
      if(yushangEvent.method==='Fetch.requestPaused'){
        const {request:yushangReq,requestId}=yushangEvent.params;
        const yushangUrl=new URL(yushangReq.url),yushangAllowed=yushangUrl.origin===yushangOrigin;
        if(!yushangAllowed)yushangExternal.add(yushangUrl.origin);
        void yushangRpc(yushangAllowed?'Fetch.continueRequest':'Fetch.failRequest',{requestId,...(!yushangAllowed&&{errorReason:'BlockedByClient'})}).catch(()=>{});
      }
      if(yushangEvent.method==='Runtime.bindingCalled'){
        const {payload:yushangPayload,executionContextId:yushangContext}=yushangEvent.params;
        const [id,...yushangArgs]=JSON.parse(yushangPayload);
        void yushangInvoke(yushangArgs).then(yushangVal=>yushangEval(`globalThis.yushangReply(${id},true,${JSON.stringify(yushangVal)})`,yushangContext),yushangError=>yushangEval(`globalThis.yushangReply(${id},false,${JSON.stringify(yushangRedact(yushangError.message))})`,yushangContext)).catch(()=>{});
      }
    }
  });
  const {targetId}=await yushangRpc('Target.createTarget',{url:'about:blank'});
  yushangSession=(await yushangRpc('Target.attachToTarget',{targetId,flatten:true})).sessionId;
  await yushangRpc('Page.enable');await yushangRpc('Runtime.enable');
  await yushangRpc('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  await yushangRpc('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await yushangRpc('Runtime.addBinding',{name:'yushangBridge'});
  await yushangRpc('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{let seq=0;const pending=new Map();window.yushangReply=(id,ok,value)=>{const p=pending.get(id);pending.delete(id);if(p)(ok?p[0]:p[1])(value);};window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>++seq,unregisterCallback:()=>{},invoke:(cmd,args)=>new Promise((yes,no)=>{const id=++seq;pending.set(id,[yes,no]);yushangBridge(JSON.stringify([id,cmd,args||{}]));})}; const timer=window.setInterval;window.setInterval=(fn,ms,...args)=>timer(fn, ['yushangPollNews','warnPoll'].includes(fn.name)?1800:ms,...args);localStorage.setItem('pulse_coach_v1','1');})();`});
  // Local-page mode loads the same built assets when CDP stalls before the loopback document request.
  // Keep HTTP interception, isolated collectors, bridge validation and all UI assertions enabled.
  await yushangRpc('Page.navigate',{url:yushangLocalPage?pathToFileURL(join(yushangRoot,'index.html')).href:yushangOrigin+'/index.html'});
  await yushangWait(`document.readyState==='complete' && !!document.querySelector('#btnSettings')`);
  await yushangStep('只连接独立实例：默认地址、无管理权限、鉴权后才读数据',async()=>{
    await yushangWait(yushangTextOf('#dataBadge','需要访问密钥'));
    assert.deepEqual(yushangNetwork,[]);
    assert.ok(!yushangCalls.includes('yushang_desktop_update'));
    await yushangClick('#btnSettings');
    assert.equal(await yushangEval(`document.querySelector('#cfgNhBase').value`),YUSHANG_DEFAULT_BASE);
    assert.ok(await yushangEval(`!!document.querySelector('#cfgNhKey').getClientRects().length`));
    assert.ok(await yushangEval(`!document.querySelector('#yushangSavedLocalAdmin').hidden`));
    await yushangClick('#yushangSavedLocalAdmin');
    assert.deepEqual(yushangOpenedUrls,[YUSHANG_DEFAULT_BASE+'/admin']);
    for(const yushangFile of ['index.html','js/bundle.js','css/style.css']){
      assert.doesNotMatch(await readFile(join(yushangRoot,yushangFile),'utf8'),/yushang_collector_manage|yushangLocalOptions|yushangCollector(?:Start|Stop|Pack|Panel)|yushang-collector-pack/);
    }
    await yushangShot('00-address');
    await yushangEval(`document.querySelector('#cfgNhBase').select()`);
    await yushangRpc('Input.insertText',{text:yushangBase(yushangMain)});
    await yushangInput('#cfgNhKey',yushangMain.key);
    // Local-only market placeholder; switching tabs must not save, connect or discard the form.
    assert.ok(await yushangEval(`(()=>{const e=document.querySelector('#yushangMarketTab');return !!(e&&!e.disabled&&!(e.labels?.[0]||e).textContent.includes('暂未开放'));})()`));
    await yushangClick('label:has(#yushangMarketTab), button#yushangMarketTab');
    await yushangWait(`${yushangVisible('#yushangMarketList')} && !${yushangVisible('#cfgNhBase')}`);
    assert.ok(await yushangEval(yushangTextOf('#yushangMarketList','暂未开放')));
    assert.ok(!await yushangEval(yushangTextOf('#yushangMarketList',yushangBase(yushangMain))));
    assert.ok(!await yushangEval(yushangTextOf('#yushangMarketList',YUSHANG_DEFAULT_BASE)));
    await yushangClick('label:has(#yushangServicesTab), button#yushangServicesTab');
    await yushangWait(`${yushangVisible('#cfgNhBase')} && !${yushangVisible('#yushangMarketList')}`);
    assert.ok(await yushangEval(yushangInputEquals('#cfgNhBase',yushangBase(yushangMain))));
    assert.ok(await yushangEval(yushangInputEquals('#cfgNhKey',yushangMain.key)),'切换市场不得丢失密钥草稿');
    assert.deepEqual(yushangNetwork,[]);
    assert.deepEqual(yushangBridgeDenied,[]);
    const yushangIndependentPid=yushangMain.child.pid;
    await yushangClick('#cfgSave');await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
    assert.equal(yushangConfig.newshub.base_url,yushangBase(yushangMain));
    assert.equal(yushangMain.child.pid,yushangIndependentPid);assert.equal(yushangMain.child.exitCode,null);
    await yushangClick('#btnSettings');await yushangClick('#nhTest');
    await yushangWait(yushangTextOf('#nhResult','采集端连接正常'));
    assert.equal(await yushangEval(`document.querySelector('#cfgNhKey').value`),'');
    assert.ok(await yushangEval(`document.querySelector('#yushangUpdateDot').hidden`));
    await yushangShot('01-independent-connection');await yushangClick('#setClose');
  });
  if(yushangProviderOnly){
    const yushangReload=async()=>{
      const yushangN=yushangCalls.filter(yushangCall=>yushangCall==='read_config').length;
      await yushangRpc('Page.reload');
      const yushangEnd=Date.now()+20000;
      while(yushangCalls.filter(yushangCall=>yushangCall==='read_config').length===yushangN&&Date.now()<yushangEnd)await delay(100);
      assert.ok(yushangCalls.filter(yushangCall=>yushangCall==='read_config').length>yushangN);
    };
    const yushangSettings=async()=>{await yushangClick('#btnSettings');await yushangClick('.set-tab[data-t="data"]');};
    await yushangStep('隔离目录：仅获准供应商可设为主服务；取消不写配置',async()=>{
      yushangDirectoryOpen=true;await yushangReload();await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
      await yushangSettings();await yushangClick('label:has(#yushangMarketTab)');
      await yushangWait(yushangVisible('[data-provider-id="alpha"] button'));
      assert.ok(await yushangEval(`document.querySelector('[data-provider-id="other"] button').disabled`));
      assert.ok(!await yushangEval(yushangVisible('#yushangProviderEmpty')));
      assert.doesNotMatch(await yushangEval(`document.querySelector('#yushangMarketList').innerText`),/https?:|invalid|127.0.0.1/);
      await yushangShot('provider-list');
      for(const label of ['服务商官网','免费获取密钥'])await yushangClick(`[data-provider-id="alpha"] [aria-label^="${label}"]`);
      await delay(200);assert.deepEqual(yushangOpenedUrls.slice(-2),['https://merchant.example.org/','https://merchant.example.org/free']);
      await yushangClick('[data-provider-id="alpha"] button');
      await yushangInput('#yushangProviderKey',yushangOther.key);await yushangKey('Escape');
      await yushangWait(`!document.querySelector('#yushangProviderDialog').open`);
      assert.equal(yushangProviderKey,'');assert.ok(await yushangEval(yushangInputEquals('#yushangProviderKey','')));
    });
    await yushangStep('独立密钥接管主服务，保存与重载后仍走供应商，关闭更新',async()=>{
      await yushangClick('[data-provider-id="alpha"] button');await yushangShot('provider-confirm');
      await yushangInput('#yushangProviderKey',yushangOther.key);await yushangClick('#yushangProviderConfirm');
      await yushangWait(yushangVisible('#yushangProviderBack'));await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
      assert.ok(!await yushangEval(yushangVisible('#cfgNhBase')));assert.equal(yushangProviderKey,yushangOther.key);
      assert.equal(yushangConfig.newshub.api_key,yushangMain.key);assert.equal(yushangConfig.newshub.base_url,yushangBase(yushangMain));
      assert.ok(yushangNetwork.some(([,yushangPath,yushangStatus,yushangTarget])=>yushangTarget==='market'&&yushangStatus===200&&yushangPath.startsWith('/v1/news')));
      await yushangShot('provider-active');await yushangClick('#cfgSave');await yushangReload();await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
      assert.equal(yushangProviderKey,yushangOther.key);assert.ok(!await yushangEval(`document.body.innerText.includes('antitone-provider.invalid')`));
    });
    await yushangStep('席位冲突：检查和取消不抢占，确认后仅接管一次',async()=>{
      yushangSeatBusy=true;await yushangSettings();await yushangWait(yushangVisible('#yushangProviderTakeover'));
      await yushangClick('#yushangProviderTakeover');await yushangShot('provider-takeover');await yushangClick('#yushangProviderCancel');
      assert.ok(yushangSeatBusy&&!yushangSeatActions.includes('takeover'));
      await yushangClick('#yushangProviderTakeover');await yushangClick('#yushangProviderConfirm');
      await yushangWait(`!document.querySelector('#yushangProviderDialog').open`);
      assert.equal(yushangSeatActions.filter(a=>a==='takeover').length,1);await yushangKey('Escape');
      await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
    });
    await yushangStep('事件速递：五类模拟行情、披露范围、竞价自选与手数',async()=>{
      await yushangClick('#sessCn');await yushangWait(yushangTextOf('#pkList','历史快照'));
      for(const [yushangTab,yushangExpect] of [['zb','历史快照'],['ladder','3 连板'],['lhb','披露名单'],['qs','限定样本']]){
        await yushangClick(`#pkBar [data-sub="${yushangTab}"]`);await yushangWait(yushangTextOf('#pkList',yushangExpect));
      }
      await yushangInput('#yushangAuctionInput','600519，000001');await yushangClick('#yushangAuctionForm [type="submit"]');
      await yushangWait(yushangTextOf('#pkList','200 手'));await yushangShot('provider-auction');
      for(const yushangType of ['zt','zb','ladder','lhb','auction','auction?codes=600519%2C000001'])assert.ok(yushangNetwork.some(([,yushangPath,,yushangTarget])=>yushangTarget==='market'&&yushangPath==='/v1/astock/'+yushangType));
      await yushangClick('#pageBack7');
    });
    await yushangStep('撤下供应商：不暗中回退，明确确认才恢复自建并清除供应商凭据',async()=>{
      const yushangSince=yushangNetwork.length;yushangRetireOnLoad=true;await yushangReload();
      assert.equal(yushangDirectoryOpen,false);assert.equal(yushangRetireOnLoad,false);
      await yushangWait(yushangTextOf('#dataBadge','需要访问密钥'));await yushangSettings();await yushangWait(yushangVisible('#yushangProviderBack'));
      assert.ok(!yushangNetwork.slice(yushangSince).some(([,yushangPath,,yushangLabel])=>yushangLabel==='main'));
      await yushangClick('#yushangProviderBack');assert.ok(!await yushangEval(yushangVisible('#yushangProviderKey')));
      await yushangClick('#yushangProviderConfirm');await yushangWait(yushangVisible('#cfgNhBase'));await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
      assert.ok(yushangSeatActions.includes('release'));assert.equal(yushangProviderKey,'');assert.ok(await yushangEval(yushangInputEquals('#cfgNhBase',yushangBase(yushangMain))));
      assert.equal(yushangConfig.newshub.api_key,yushangMain.key);assert.deepEqual(yushangBridgeDenied,[]);assert.deepEqual(yushangErrors,[]);
      assert.ok(![...yushangExternal].some(yushangUrl=>yushangUrl.endsWith('.antitone-provider.invalid')));
    });
  }else if(yushangMultiOnly){
    await yushangRunMultiBrowser(yushangMultiItems);
  }else if(yushangAnnotationOnly){
    await yushangStep('同 ID 先无标注后 v3，详情自动更新，不重复或误报警',async()=>{
      await yushangClick('#yushangRecentOpen');await yushangWait(yushangTextOf('#feList',yushangTitle));
      assert.equal(await yushangEval(`document.querySelector('#feedList').textContent.includes(${JSON.stringify(yushangTitle)})`),false);
      const yushangBefore=(await (await yushangBackend('/v1/news?limit=10')).json()).items.find(v=>v.title===yushangTitle);
      assert.equal(yushangBefore.ai_annotation,undefined);
      const yushangId=yushangBefore.id;
      await yushangClick(`.yushang-recent-row[data-id="${yushangId}"]`);await yushangClick('#pageBack3');
      await yushangWait(`!!document.querySelector('#focusBody .yushang-reading')`);await yushangShot('01-unannotated');
      yushangPutAnnotation(yushangId,'真 REST 同 ID 标注结果');
      const yushangAfter=await (await yushangBackend('/v1/news/'+yushangId)).json();
      assert.equal(yushangAfter.id,yushangBefore.id);assert.equal(yushangAfter.ai_annotation.schema_version,3);
      assert.deepEqual(yushangAfter.tickers,['000002']);assert.deepEqual(yushangAfter.source_tickers,[]);
      assert.equal(yushangAfter.ai_annotation.themes[0].code,'theme.chip_domestic');assert.deepEqual(yushangAfter.theme_codes,['theme.chip_domestic']);assert.equal(yushangAfter.sector_codes[0],'sector.technology');
      for(const k of ['title','summary','published_at','story_id','story_title','source'])assert.deepEqual(yushangAfter[k],yushangBefore[k]);
      await yushangWait(yushangTextOf('#focusBody','真 REST 同 ID 标注结果'));
      assert.equal(await yushangEval(`document.querySelectorAll('#feedList [data-id="${yushangId}"]').length`),1);
      assert.equal(await yushangEval(`document.querySelector('#focusBody .f-title').textContent`),yushangBefore.title);
      assert.equal(await yushangEval(`document.querySelector('#focusBody [data-story]').dataset.story`),yushangBefore.story_id);
      assert.equal(await yushangEval(`document.querySelector('#focusBody').innerText.split(${JSON.stringify(yushangBefore.title)}).length-1`),1);
      assert.equal(await yushangEval(`document.querySelectorAll('#focusBody .tk[data-tk="000002"]').length`),0);
      await yushangWait(yushangTextOf('#focusBody','<b>纯文本</b>'));
      await yushangWait(yushangTextOf('#focusBody','芯片国产化'));
      assert.equal(await yushangEval(`document.querySelector('#focusBody').querySelectorAll('script').length`),0);
      assert.equal(yushangCalls.includes('notify'),false);
      await yushangShot('02-same-id-v3');
      await yushangWait(`document.querySelector('#focusBody [title="重要度 ${yushangAfter.importance}/5"]')!==null`);
      assert.equal(yushangAfter.importance_raw,5);
      await delay(5200);
      assert.equal(yushangStoreLines.length,0,'鉴权数据不能保存为按地址共享的缓存');
      yushangAnnotationEvidence.push({type:'v3',before:yushangBefore,after:yushangAfter});
    });
    await yushangStep('超 24 小时旧闻从详情读到简版补标；来源证券优先，旧闻不进实时流',async()=>{
      await yushangClick('#yushangRecentOpen');await yushangWait(yushangTextOf('#feList',yushangOldTitle));
      const yushangBefore=(await (await yushangBackend('/v1/news?limit=10')).json()).items.find(v=>v.title===yushangOldTitle);
      assert.ok(Date.now()-Date.parse(yushangBefore.published_at)>24*3600000);
      await yushangClick(`.yushang-recent-row[data-id="${yushangBefore.id}"]`);
      await yushangWait(`!!document.querySelector('#focusBody .yushang-reading')`);
      yushangPutAnnotation(yushangBefore.id,'历史简版补标到达',true,true);
      const yushangAfter=await (await yushangBackend('/v1/news/'+yushangBefore.id)).json();
      assert.deepEqual(yushangAfter.source_tickers,['000002']);
      await yushangWait(yushangTextOf('#focusBody','历史简版补标到达'));
      assert.equal(await yushangEval(`document.querySelectorAll('#focusBody .tk[data-tk="000002"]').length`),1);
      assert.equal(await yushangEval(`document.querySelectorAll('#feedList [data-id="${yushangBefore.id}"]').length`),0);
      assert.ok(yushangNetwork.some(v=>v[1]==='/v1/news/'+yushangBefore.id&&v[2]===200));
      assert.deepEqual(yushangMockCalls,[]);assert.deepEqual(yushangErrors,[]);
      await yushangShot('03-historical-legacy');
      yushangAnnotationEvidence.push({type:'historical',before:yushangBefore,after:yushangAfter});
    });
    await yushangStep('鉴权重载经 REST 取新结果，不写共享缓存；迟到空标注不会擦除 v3',async()=>{
      const {before:yushangBefore,after:yushangAfter}=yushangAnnotationEvidence.find(v=>v.type==='v3');
      assert.equal(yushangStoreLines.length,0);
      // A slow browser may have created an empty default-address snapshot before pairing.
      // It must contain no news or cursor, and authenticated reload/polling must not write to it.
      const yushangCachedBefore=await yushangEval(`localStorage.getItem('yushang_feed_cache')`);
      if(yushangCachedBefore!==null){
        const yushangSnapshot=JSON.parse(yushangCachedBefore);
        assert.equal(yushangSnapshot.source,YUSHANG_DEFAULT_BASE);
        assert.deepEqual(yushangSnapshot.news,[]);
        assert.equal(yushangSnapshot.lastSeq,null);
      }
      const yushangCount=yushangNetwork.filter(v=>v[1].startsWith('/v1/news?')).length;
      await yushangRpc('Page.reload');
      await yushangWait(yushangTextOf('#feedList',yushangBefore.title));
      await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
      await yushangEval(`document.querySelector('#feedList [data-id="${yushangBefore.id}"]').click()`);
      await yushangWait(yushangTextOf('#focusBody','真 REST 同 ID 标注结果'));
      assert.ok(yushangNetwork.filter(v=>v[1].startsWith('/v1/news?')).length>yushangCount);
      yushangStaleWire=yushangBefore;
      await delay(4300);
      assert.equal(yushangStoreLines.length,0);
      assert.equal(await yushangEval(`localStorage.getItem('yushang_feed_cache')`),yushangCachedBefore);
      assert.equal(await yushangEval(`document.querySelectorAll('#feedList [data-id="${yushangBefore.id}"]').length`),1);
      assert.equal(await yushangEval(`document.querySelector('#focusBody [title="重要度 ${yushangAfter.importance}/5"]')!==null`),true);
      await yushangWait(yushangTextOf('#focusBody','芯片国产化'));
      assert.deepEqual(yushangErrors,[]);
      await yushangShot('04-cache-reload');
    });
  }else{
  await yushangStep('实 RSS 独立采集进程：今日新闻及无标注状态',async()=>{
    await yushangClick('#yushangRecentOpen');await yushangWait(yushangTextOf('#feList',yushangTitle));await yushangClick('#pageBack3');
    assert.equal(await yushangEval(`document.querySelectorAll('#feedList .fp-row').length`),0);
    await yushangWait(yushangTextOf('#sentLabel','暂无标注'));
    assert.equal(await yushangEval(`document.querySelector('#sentVal').textContent`),'—');
    await yushangShot('02-radar');
  });
  await yushangStep('采集端公共简报：缺稿、按日期归档、来源与个人档案隔离',async()=>{
    await yushangEval(`document.querySelector('#btnBrief').click()`);
    await yushangWait(yushangTextOf('#yushangBriefStatus','暂无公共稿'));
    await yushangClick('#yushangBriefToday [data-brief="pre"]');
    await yushangWait(yushangTextOf('#bhDetail','采集端暂无'));
    const yushangSeed=yushangPythonRun(['-c',`import sqlite3,sys,datetime
with sqlite3.connect(sys.argv[1]) as conn:
    uid=conn.execute('select yushang_id from yushang_news order by yushang_seq limit 1').fetchone()[0]
    at=datetime.datetime.now(datetime.timezone.utc);day=at.astimezone(datetime.timezone(datetime.timedelta(hours=8))).date().isoformat()
    body='# 回归测试 · '+day+chr(10)+'## 市场观察'+chr(10)+'- 来自隔离库的早报 [来源1](news:'+uid+') [查看原文](news:'+uid+')'
    conn.execute("INSERT INTO yushang_briefings(date,type,status,text,generated_at,requested_at,trigger,cutoff_at) VALUES(?,?,?,?,?,?,?,?)",(day,'premarket','success',body,at.isoformat(),at.isoformat(),'manual',at.isoformat()))`,yushangMain.db]);
    assert.equal(yushangSeed.status,0);
    await yushangClick('#yushangBriefRefresh');await yushangWait(yushangTextOf('#bhDetail','来自隔离库的早报'));
    assert.equal(await yushangEval(`document.querySelector('#bhDetail').textContent.includes('来源1')`),false);
    assert.equal(await yushangEval(`document.querySelector('#bhDetail .yushang-brief-link').textContent`),'查看原文');
    await yushangShot('02b-brief-reader');await yushangClick('#yushangBriefPersonal');
    assert.equal(await yushangEval(`document.querySelector('#bhDetail').textContent.includes('隔离库')`),false);
    await yushangClick('#yushangBriefPublic');await yushangWait(yushangTextOf('#bhDetail','来自隔离库的早报'));
    await yushangClick('#yushangBriefToday [data-brief="pre"]');await yushangWait(yushangTextOf('#bhDetail','来自隔离库的早报'));
    await yushangClick('#bhDetail .yushang-brief-link');await yushangWait(yushangTextOf('#focusBody',yushangTitle));
    assert.deepEqual(yushangMockCalls,[]);await yushangClick('#pageBack2');
  });
  await yushangStep('实 RSS：新报道轮询出现，一条且无 WS/SSE',async()=>{
    await yushangFeed(2);await delay(1800);await yushangClick('#yushangRecentOpen');await yushangWait(yushangTextOf('#feList',yushangSecond));
    assert.equal(await yushangEval(`document.querySelector('#feList').textContent.split(${JSON.stringify(yushangSecond)}).length-1`),1);await yushangClick('#pageBack3');
    await yushangClick('#yushangStoriesOpen');await yushangWait(`!!document.querySelector('.yushang-story-row')`);
    await yushangClick('.yushang-story-row');await yushangWait(yushangTextOf('#yushangStoryPanel','个来源'));await yushangShot('03-story');
    await yushangClick('#pageBack3');assert.deepEqual(yushangUnsupported,[]);
  });
  await yushangStep('六视图：织机、引力场、气象、放映厅、导演入口（雷达见 02）',async()=>{
    await yushangClick('.ld-btn[data-l="loom"]');await delay(450);await yushangShot('04-loom');
    assert.equal(await yushangEval(`document.querySelector('.ld-btn.on').dataset.l`),'loom');
    await yushangClick('.ld-btn[data-l="gravity"]');await delay(550);await yushangShot('05-gravity');
    assert.equal(await yushangEval(`document.querySelector('.ld-btn.on').dataset.l`),'gravity');
    await yushangCommand('市场气象');await yushangWait(`document.querySelector('#weather').getAttribute('aria-hidden')==='false'`);await yushangShot('06-weather');await yushangEval(`document.querySelector('#wxExit').click()`);await yushangWait(`document.querySelector('#weather').getAttribute('aria-hidden')==='true'`);
    await yushangCommand('放映厅');await yushangWait(`document.querySelector('#pageLayer').classList.contains('on')&&getComputedStyle(document.querySelector('#filmPage')).display!=='none'`);await yushangShot('07-film');await yushangClick('#pageBack11');
    await yushangCommand('导演模式');await yushangWait(`document.querySelector('#coInput').placeholder.includes('导演') || document.querySelector('#coInput').placeholder.includes('舞台')`);await yushangShot('08-director');
    await yushangCommand('导演模式');await yushangKey('Escape');
    await yushangClick('.ld-btn[data-l="radar"]');await yushangWait(`document.querySelector('.ld-btn.on').dataset.l==='radar'`);
  });
  await yushangStep('自选、持仓、分组、工作台及同一报价和新闻（报价/K线/档案隔离夹具）',async()=>{
    await yushangClick('#wAdd');await yushangInput('#wAddInput','600519');await yushangClick('#wAddGo');await yushangWait(yushangTextOf('#watchBody','600519'));
    await yushangClick('.w-tab[data-t="pos"]');await yushangClick('#wAdd');await yushangInput('#wAddInput','600036');await yushangInput('#posCost','37.5');await yushangInput('#posShares','100');await yushangClick('#wAddGo');await yushangWait(yushangTextOf('#watchBody','600036'));
    await yushangClick('.w-tab[data-t="watch"]');await yushangClick('#watchMore');await yushangWait(`!!document.querySelector('.wp-row[data-code="600519"]')`);
    await yushangEval(`(()=>{const e=document.querySelector('.wp-row select');e.value='0';e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await yushangWait(`document.querySelector('.wp-row select')?.value==='0'`);
    await yushangClick('#wpTabs [data-t="chart"]');await yushangWait(`!!document.querySelector('.wp-chart canvas')`);await yushangShot('09-watch-chart');
    await yushangClick('#wpTabs [data-t="news"]');await yushangWait(`!!document.querySelector('.wp-newh')`);await yushangClick('.wp-newh');await yushangWait(yushangBody(yushangTitle));await yushangShot('10-watch-news');
    await yushangClick('.wp-new');await yushangWait(yushangTextOf('#stNews',yushangTitle));await yushangWait(`document.querySelector('#stockK')?.hidden===false`);await yushangShot('11-workbench');
    const yushangHint=await yushangEval(`document.querySelector('#stPx').textContent`);assert.match(yushangHint,/1532\.60/);
    await yushangClick('#stResearch');await yushangWait(yushangBody('请先在设置中填写模型地址、模型名和 API Key'));assert.deepEqual(yushangMockCalls,[]);await yushangShot('12-research-no-model');
    await yushangEval(`for(const e of [document.querySelector('#coClose'),document.querySelector('#pageBack8')])if(e?.getClientRects().length)e.click()`);
  });
  await yushangStep('沪深宽度快照与 000776 异步名称回填，旧版标注开关失效',async()=>{
    assert.equal(await yushangEval(`!!document.querySelector('#cfgAiAnnotate')`),false);
    await yushangWait(yushangTextOf('#breadthAsOf','沪深 A 股 · 快照'));
    await yushangWait(yushangTextOf('#breadthBody','涨 1200'));
    await yushangClick('#wAdd');await yushangInput('#wAddInput','000776');await yushangClick('#wAddGo');
    const yushangRow='#watchBody .w-row[data-code="000776"]';
    await yushangWait(yushangTextOf(yushangRow+' .w-l b','广发证券'));
    await yushangWait(yushangTextOf(yushangRow+' .pr','19.07'));
    await yushangWait(`JSON.parse(localStorage.getItem('pulse_names')||'{}')['000776']==='广发证券'`);
    assert.deepEqual(yushangMockCalls,[]);await yushangShot('12b-breadth-name');
  });
  await yushangStep('实本机预警 HTTP：首次无游标、命中去重、暂停恢复和删除',async()=>{
    await yushangClick('#btnWarn');await yushangClick('[data-tpl="yushangMarketAny"]');await yushangWait(yushangTextOf('#wnBody','不限重要度'));await yushangWait(`!!document.querySelector('.wn-rule')`);
    const yushangRules=await (await yushangBackend('/v1/signals/rules')).json();assert.equal(yushangRules.rules.length,1);
    const yushangRule=yushangRules.rules[0];assert.equal(yushangRule.min_imp,0);assert.equal(yushangRule.direction,'all');assert.equal(yushangRule.min_conf,0);
    await yushangFeed(3);await yushangWait(`JSON.parse(localStorage.getItem('pulse_warn_fires_v1')||'[]').some(x=>x.val.includes(${JSON.stringify(yushangThird)}))`,10000);
    await delay(2200);assert.equal(await yushangEval(`JSON.parse(localStorage.getItem('pulse_warn_fires_v1')).filter(x=>x.val.includes(${JSON.stringify(yushangThird)})).length`),1);
    await yushangShot('13-warn-first-hit');await yushangClick('.wn-sw');await delay(300);assert.equal((await (await yushangBackend('/v1/signals/rules')).json()).rules[0].enabled,false);
    await yushangClick('.wn-sw');await delay(300);assert.equal((await (await yushangBackend('/v1/signals/rules')).json()).rules[0].enabled,true);
    // 删除确认仅有 2.6 秒；不要在两次操作之间等待多轮 CDP 往返或轮询重绘。
    await yushangWait(`!!document.querySelector('.wn-del:not(.ask)')?.getClientRects().length`);
    await yushangEval(`(()=>{const yushangDelete=document.querySelector('.wn-del');yushangDelete.click();
      if(!yushangDelete.matches('.wn-del.ask')||!yushangDelete.textContent.includes('确认'))throw Error('预警删除缺少确认');
      yushangDelete.click();})()`);
    await yushangWait(`!document.querySelector('.wn-rule')`);
    assert.equal((await (await yushangBackend('/v1/signals/rules')).json()).rules.length,0);await yushangClick('#pageBack10');
  });
  await yushangStep('BYOK 填写、保存及测试；模型应答由本机替身提供',async()=>{
    if(!await yushangEval(`document.querySelector('#setOverlay').classList.contains('on')`))await yushangClick('#btnSettings');
    await yushangEval(`document.querySelector('.set-tab[data-t="ai"]').click()`);await yushangWait(`document.querySelector('.set-card[data-c="ai"]').classList.contains('on')`);await yushangEval(`Promise.all(document.querySelector('#setOverlay').getAnimations({subtree:true}).filter(a=>Number.isFinite(a.effect?.getTiming().iterations)).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);await yushangEval(`document.querySelector('#aiTest').click()`);await yushangWait(yushangTextOf('#aiResult','Key'));await yushangShot('14-ai-unconfigured');
    await yushangInput('#cfgBase',yushangModelBase+'/v1');await yushangInput('#cfgKey',YUSHANG_MODEL_KEY);await yushangInput('#cfgModel','qa-model');
    await yushangClick('#cfgSave');await yushangWait(`!document.querySelector('#setOverlay').classList.contains('on')`);
    if(!await yushangEval(`document.querySelector('#setOverlay').classList.contains('on')`))await yushangClick('#btnSettings');
    await yushangEval(`document.querySelector('.set-tab[data-t="ai"]').click()`);await yushangWait(`document.querySelector('.set-card[data-c="ai"]').classList.contains('on')`);await yushangEval(`Promise.all(document.querySelector('#setOverlay').getAnimations({subtree:true}).filter(a=>Number.isFinite(a.effect?.getTiming().iterations)).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);await yushangEval(`document.querySelector('#aiTest').click()`);
    await yushangWait(`document.querySelector('#aiResult').textContent==='模型连通正常'`);assert.ok(yushangMockCalls.some(yushangP=>yushangP.includes('/chat/completions')));await yushangShot('15-ai-connection');await yushangClick('#setClose');
  });
  await yushangStep('研报完整生成（财务与模型本机替身，没有真实费用）',async()=>{
    await yushangClick('#watchBody .w-row[data-code="600519"]');await yushangWait(`!!document.querySelector('#stResearch')`);
    await yushangClick('#stResearch');await yushangWait(yushangBody('隔离验收夹具论点'),15000);
    assert.ok(yushangMockCalls.filter(yushangPath=>yushangPath.includes('/chat/completions')).length>=4);
    await yushangShot('19-research-generated');
    await yushangEval(`document.querySelector('#coClose').click()`);
  });
  await yushangStep('外部停止、桌面提示离线、原地址重启后恢复同源历史',async()=>{
    const yushangOriginalPort=yushangMain.port;
    await yushangStop(yushangMain);
    await yushangWait(yushangTextOf('#dataBadge','连接失败'));await yushangShot('17-disconnected');
    await yushangStart(yushangMain,{yushangFeeds:true});
    assert.equal(yushangMain.port,yushangOriginalPort);
    await yushangClick('#dataBadge');await yushangWait(yushangTextOf('#dataBadge.live','已连接'));
    await yushangClick('#yushangRecentOpen');await yushangWait(yushangTextOf('#feList',yushangThird));await yushangShot('18-recovered');await yushangClick('#pageBack3');
  });
  await yushangStep('旧报价不标实时：重开后两处都显示过期快照',async()=>{
    yushangQuoteMode='stale';
    await yushangRpc('Page.reload');await yushangWait(`document.querySelector('#watchBody .pr')?.title.includes('过期报价')`);
    await yushangWait(yushangTextOf('#watchBody .w-row[data-code="000776"] .w-l b','广发证券'));
    // Reopening rebuilds the rail as each feed settles. Stabilize the stock name away from the bottom ticker.
    const yushangStockName='#watchBody .w-row[data-code="600519"] [data-yushang-stock-name]';
    await yushangEval(`document.querySelector(${JSON.stringify(yushangStockName)}).scrollIntoView({block:'center',behavior:'instant'})`);
    await delay(700);await yushangClick(yushangStockName);
    await yushangWait(`!!document.querySelector('#yushangStockAsOf')`);
    await yushangWait(yushangTextOf('#yushangStockAsOf','过期报价'));
    await yushangShot('20-stale-quote');
  });
  await yushangStep('主服务切换前：两个独立库分别创建同号规则，先认领当前实例规则',async()=>{
    await yushangStart(yushangOther);
    const yushangSeedRule=async(yushangInstance,yushangName)=>{
      const yushangRecord={name:yushangName,window:'1d',min_imp:3,direction:'all',min_conf:0,sessions:[],cooldown_min:5,daily_max:50};
      const yushangReply=await yushangBackend('/v1/signals/rules','POST',JSON.stringify(yushangRecord),yushangInstance);
      assert.ok(yushangReply.ok);return (await yushangReply.json()).id;
    };
    const yushangFirst=await yushangSeedRule(yushangMain,'隔离甲端规则');
    let yushangSecond=await yushangSeedRule(yushangOther,'隔离乙端规则');
    if(yushangSecond<yushangFirst){
      const yushangRemove=await yushangBackend('/v1/signals/rules/'+yushangSecond,'DELETE',null,yushangOther);
      assert.ok(yushangRemove.ok);yushangSecond=await yushangSeedRule(yushangOther,'隔离乙端规则');
    }
    assert.equal(yushangFirst,yushangSecond);assert.ok(Number.isInteger(yushangFirst));
    await yushangClick('#btnWarn');await yushangWait(yushangTextOf('#wnBody','隔离甲端规则'));
    assert.ok(!await yushangEval(yushangTextOf('#wnBody','隔离乙端规则')));await yushangClick('#pageBack10');
  });
  await yushangStep('另一独立实例：清除旧密钥，服务拒绝旧密钥，再以专属密钥配对',async()=>{
    const yushangOtherBase=yushangBase(yushangOther),yushangBad=yushangOtherBase+'/admin#models';
    assert.notEqual(yushangOtherBase,yushangBase(yushangMain));
    assert.equal((await yushangBackend('/v1/news?limit=1','GET',null,yushangOther,yushangMain.key)).status,401);
    await yushangClick('#btnSettings');await yushangEval(`document.querySelector('.set-tab[data-t="data"]').click()`);
    await yushangEval(`document.querySelector('#cfgNhBase').select()`);
    await yushangRpc('Input.insertText',{text:yushangBad});await yushangClick('#cfgSave');
    await yushangWait(yushangTextOf('#nhResult','去掉 /admin'));
    assert.notEqual(yushangConfig.newshub?.base_url,yushangBad);
    await yushangClick('#yushangCollectorRevert');
    await yushangEval(`document.querySelector('#cfgNhBase').select()`);
    await yushangRpc('Input.insertText',{text:yushangOtherBase+'/'});
    await yushangWait(yushangTextOf('#cfgSave','保存并连接'));await yushangShot('21-edit');await yushangClick('#cfgSave');
    await yushangWait(`!document.querySelector('#setOverlay').classList.contains('on')`);
    assert.equal(yushangConfig.newshub.base_url,yushangOtherBase);
    assert.equal(!yushangConfig.newshub.api_key,true);
    await yushangRpc('Page.reload');await yushangWait(`document.querySelector('#cfgNhBase')?.value===${JSON.stringify(yushangOtherBase)}`);
    await yushangClick('#btnSettings');await yushangEval(`document.querySelector('.set-tab[data-t="data"]').click()`);
    await yushangClick('#nhTest');await yushangWait(`document.querySelector('#nhResult').textContent.includes('密钥')||document.querySelector('#nhResult').textContent.includes('Key')`);
    await yushangInput('#cfgNhKey',yushangOther.key);await yushangClick('#cfgSave');await yushangWait(`!document.querySelector('#setOverlay').classList.contains('on')`);
    await yushangClick('#btnSettings');await yushangEval(`document.querySelector('.set-tab[data-t="data"]').click()`);
    await yushangWait(`document.querySelector('#setOverlay').classList.contains('on')&&document.querySelector('#cfgNhKey').dataset.saved==='yes'&&!document.querySelector('#nhTest').disabled`);
    await yushangEval(`Promise.all(document.querySelector('#setOverlay').getAnimations({subtree:true}).filter(a=>Number.isFinite(a.effect?.getTiming().iterations)).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
    await yushangClick('#nhTest');await yushangWait(yushangTextOf('#nhResult','采集端连接正常'));await yushangShot('21-selfhosted-address');
    await yushangClick('#yushangSavedLocalAdmin');assert.ok(yushangOpenedUrls.includes(yushangOtherBase+'/admin'));
    await yushangClick('#setClose');await yushangClick('#btnWarn');
    await yushangWait(yushangTextOf('#wnBody','隔离乙端规则'));
    assert.ok(!await yushangEval(yushangTextOf('#wnBody','隔离甲端规则')));
    await yushangClick('.wn-sw');await delay(350);
    for(const yushangInstance of [yushangMain,yushangOther]){
      const yushangReply=await (await yushangBackend('/v1/signals/rules','GET',null,yushangInstance)).json();
      assert.equal(yushangReply.rules.length,1);assert.equal(yushangReply.rules[0].enabled,yushangInstance===yushangMain);
    }
    assert.equal(await yushangEval(`new Set(JSON.parse(localStorage.getItem('pulse_warn_rules_v1')).filter(r=>r.kind==='intel').map(r=>r.yushangOwner)).size`),2);
    await yushangClick('#pageBack10');await yushangClick('#btnSettings');await yushangClick('.set-tab[data-t="data"]');
    await yushangEval(`document.querySelector('#cfgNhBase').select()`);await yushangRpc('Input.insertText',{text:'http://192.168.50.3:8101'});
    await yushangWait(`!document.querySelector('#yushangLanWarning').hidden`);
    assert.ok(await yushangEval(`document.querySelector('#yushangSavedLocalAdmin').hidden`));
    assert.equal(await yushangEval(`document.querySelector('#cfgNhKey').dataset.saved==='yes'`),false);
    await yushangClick('#yushangCollectorUseLocal');await yushangClick('#cfgSave');
    await yushangWait(`!document.querySelector('#setOverlay').classList.contains('on')`);assert.equal(yushangConfig.newshub.base_url,YUSHANG_DEFAULT_BASE);
    await yushangWait(yushangTextOf('#dataBadge','需要访问密钥'));
    assert.ok(await yushangEval(`document.querySelector('#yushangUpdateDot').hidden`));
  });
  await yushangStep('无前端异常、生产端点和废弃流协议',async()=>{
    assert.deepEqual(yushangErrors,[]);assert.deepEqual(yushangUnsupported,[]);
    assert.equal(await yushangEval(`!!document.querySelector('#errBox')`),false);
    assert.equal([...yushangExternal].some(yushangUrl=>/antione\.cc|antitone\.cc|desicterminal\.com/.test(yushangUrl)),false);
  });
  }
  await yushangStep('通用 HTTP 桥从未调用采集管理命令',async()=>{
    assert.ok(!yushangCalls.includes('yushang_collector_manage'));
    assert.ok(yushangNetwork.some(yushangRow=>yushangRow[1]==='/v1/system/version'&&yushangRow[2]===200));
  });
  }
}catch(yushangError){
  const yushangMessage=yushangRedact(yushangError?.message||yushangError);
  yushangTests.push({name:'隔离 QA 启动或运行',status:'fail',error:yushangMessage});console.log('失败',yushangMessage);
}finally{
  yushangChrome?.kill();await Promise.all([...yushangChildren].map(yushangStop));yushangServer.closeAllConnections();yushangServer.close();
  const yushangResult={tests:yushangTests,errors:yushangErrors,annotationEvidence:yushangAnnotationEvidence,attemptedExternal:[...yushangExternal],unsupportedStreams:yushangUnsupported,mockedModelCalls:yushangMockCalls,nativeBridgeCalls:[...new Set(yushangCalls)],collectorHttp:yushangNetwork,deniedByNativeMock:yushangBridgeDenied,openedUrls:yushangOpenedUrls};
  await writeFile(join(yushangEvidence,'result.json'),yushangRedact(JSON.stringify(yushangResult,null,2))+'\n');
}
process.exitCode=yushangTests.some(yushangT=>yushangT.status==='fail')?1:0;
