import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const yushangModule=await readFile(new URL('../src/js/yushang-provider-primary.js',import.meta.url));
const {yushangProviderDirectory,yushangMarketCatalogView,yushangMarketSessionView,yushangEffectivePrimary,yushangSerializePrimary,yushangProviderPanel}=await import('data:text/javascript;base64,'+yushangModule.toString('base64'));
const YUSHANG_SAVED='__qa_saved__';
const YUSHANG_SELF={base_url:'http://127.0.0.1:8101',api_key:YUSHANG_SAVED};
const YUSHANG_ALPHA={id:'alpha',name:'行情精简版',provider_name:'测试服务方',primary:true,signals_write:false,status:'active',
  root:'https://ingest.example.invalid/',api_key:'internal-secret',website:'https://market.example.invalid/',claim_url:'https://market.example.invalid/claim'};
const YUSHANG_OTHER={id:'other',name:'仅新闻',primary:false};

// Minimal, dependency-free settings DOM: the suite exercises real handlers, not a native browser or network.
class YushangElement extends EventTarget{
  constructor(yushangTag){super();this.tagName=yushangTag.toUpperCase();this.children=[];this.attributes=new Map();this.dataset={};this.parentNode=null;this.hidden=false;this.open=false;this.value='';this.yushangText='';}
  get firstElementChild(){return this.children[0];}
  get lastElementChild(){return this.children.at(-1);}
  get textContent(){return this.yushangText+this.children.map(yushangEl=>yushangEl.textContent).join('');}
  set textContent(yushangText){this.yushangText=String(yushangText??'');this.children=[];}
  before(...yushangEls){for(const yushangEl of yushangEls)yushangEl.parentNode=this.parentNode;this.parentNode.children.splice(this.parentNode.children.indexOf(this),0,...yushangEls);}
  append(...yushangEls){for(const yushangEl of yushangEls)yushangEl.parentNode=this;this.children.push(...yushangEls);}
  replaceChildren(...yushangEls){for(const yushangOld of this.children)yushangOld.parentNode=null;this.textContent='';this.append(...yushangEls);}
  setAttribute(yushangName,yushangValue){this.attributes.set(yushangName,yushangValue);}
  click(){return this.disabled?undefined:this.onclick?.();}
  focus(){this.focused=true;}
  showModal(){this.open=true;}
  close(){this.open=false;this.dispatchEvent(new Event('close'));}
}
function yushangHarness({yushangNative=true,yushangCatalog=null,yushangRows=[],yushangSelected='',yushangStatus={status:'idle'},yushangTakeover={status:'ok'},yushangCatalogReadback}={}){
  const yushangNodes=new Map();
  function yushangMake(yushangName,yushangTag='div',yushangParent){
    const yushangEl=new YushangElement(yushangTag);yushangEl.id=yushangName;yushangNodes.set(yushangName,yushangEl);yushangParent?.append(yushangEl);return yushangEl;
  }
  const yushangRoot=yushangMake('settings');
  const yushangMarket=yushangMake('yushangMarketList','section',yushangRoot);yushangMarket.hidden=true;
  const yushangTab=yushangMake('yushangMarketTab','input',yushangRoot);
  const yushangActive=yushangMake('yushangProviderActive','section',yushangRoot);
  const yushangDialog=yushangMake('yushangProviderDialog','dialog',yushangRoot);
  const yushangForm=yushangMake('yushangProviderForm','form',yushangDialog);
  for(const [yushangName,yushangTag,yushangParent] of [
    ['Rows','ul',yushangMarket],['Empty','div',yushangMarket],['Self','div',yushangRoot],
    ['Name','h3',yushangActive],['Note','p',yushangActive],['Back','button',yushangActive],
    ['Title','h2',yushangForm],['Details','p',yushangForm],['KeyField','label',yushangForm],['Key','input',yushangForm],
    ['Confirm','button',yushangForm],['Cancel','button',yushangForm],['Error','p',yushangForm],
  ])yushangMake('yushangProvider'+yushangName,yushangTag,yushangParent);
  const yushangFind=(yushangNode,yushangPredicate)=>yushangPredicate(yushangNode)?yushangNode:
    yushangNode.children.map(yushangChild=>yushangFind(yushangChild,yushangPredicate)).find(Boolean);
  const yushangGet=yushangSuffix=>yushangFind(yushangRoot,yushangEl=>yushangEl.id==='yushangProvider'+yushangSuffix);
  let yushangCatalogReply=yushangCatalog,yushangSessionReply=yushangStatus,yushangTakeoverReply=yushangTakeover,yushangIssue='';
  let yushangConfig={yushang_providers:yushangRows,yushang_provider:{id:yushangSelected,api_key:yushangSelected?YUSHANG_SAVED:''}};
  const yushangCalls=[],yushangSwitches=[],yushangCatalogs=[];
  const yushangApp={yushangRefreshed:0,yushangOpened:0};
  const yushangPanel=yushangProviderPanel({yushangDocument:{getElementById:yushangId=>yushangNodes.get(yushangId),createElement:yushangTag=>new YushangElement(yushangTag)},
    yushangNative,yushangGetConfig:()=>yushangConfig,yushangCanSwitch:()=>yushangIssue,yushangSaved:YUSHANG_SAVED,
    yushangSwitch:async yushangNext=>{yushangSwitches.push(yushangNext);yushangConfig={...yushangConfig,yushang_provider:{id:yushangNext.id,api_key:yushangNext.id?YUSHANG_SAVED:''}};},
    yushangInvoke:async (yushangCommand,yushangParams)=>{
      yushangCalls.push([yushangCommand,yushangParams]);
      return yushangCommand==='yushang_catalog'?yushangCatalogReply:yushangCommand==='yushang_market_session'?
        yushangParams.action==='takeover'?yushangTakeoverReply:yushangParams.action==='release'?{status:'idle'}:yushangSessionReply:null;
    },
    yushangOnCatalog:yushangPage=>{yushangCatalogs.push(yushangPage);return yushangCatalogReadback?.();},
    yushangOnHomeRefresh:()=>{++yushangApp.yushangRefreshed;},yushangOnMarketOpen:()=>{++yushangApp.yushangOpened;},
  });
  return {yushangPanel,yushangGet,yushangCalls,yushangSwitches,yushangCatalogs,yushangApp,yushangMarket,
    yushangButton:yushangText=>yushangFind(yushangRoot,yushangEl=>yushangEl.tagName==='BUTTON'&&!yushangEl.hidden&&yushangEl.textContent===yushangText),
    yushangLink:yushangText=>yushangFind(yushangRoot,yushangEl=>yushangEl.tagName==='A'&&yushangEl.textContent===yushangText),
    yushangOpen:()=>{yushangTab.checked=true;yushangMarket.hidden=false;yushangTab.dispatchEvent(new Event('change'));},
    yushangShow:()=>{yushangMarket.hidden=false;},yushangHide:()=>{yushangMarket.hidden=true;},
    yushangSubmit:()=>yushangForm.onsubmit(new Event('submit')),
    yushangSetConfig:yushangNew=>{yushangConfig={...yushangConfig,...yushangNew};},
    yushangSetCatalog:yushangNew=>{yushangCatalogReply=yushangNew;},yushangSetStatus:yushangNew=>{yushangSessionReply=yushangNew;},
    yushangSetTakeover:yushangNew=>{yushangTakeoverReply=yushangNew;},yushangSetIssue:yushangNew=>{yushangIssue=yushangNew;},
  };
}
const yushangTick=()=>new Promise(yushangResolve=>setImmediate(yushangResolve));

test('公开目录白名单去重，官网和同域领取链接不携带真实接入地址或内部密钥',()=>{
  const [yushangFirst,yushangSecond,yushangThird]=yushangProviderDirectory([
    YUSHANG_ALPHA,{...YUSHANG_ALPHA,name:'重复'},{...YUSHANG_ALPHA,id:'with-user',website:'https://admin@market.example.invalid',claim_url:'https://market.example.invalid/'},
    {...YUSHANG_ALPHA,id:'with-other-claim',claim_url:'https://other.example.invalid/'},{...YUSHANG_ALPHA,id:'future',status:'unknown'},{...YUSHANG_ALPHA,id:'a/b'},
  ]);
  assert.deepEqual(yushangFirst,{id:'alpha',name:'行情精简版',primary:true,signals_write:false,provider_name:'测试服务方',status:'active',website:YUSHANG_ALPHA.website,claim_url:YUSHANG_ALPHA.claim_url});
  assert.equal(yushangSecond.website,undefined);assert.equal(yushangSecond.claim_url,undefined);assert.equal(yushangThird.claim_url,undefined);
  assert.equal(yushangProviderDirectory([{...YUSHANG_ALPHA,website:'https://127.0.0.1/' }])[0].website,undefined);
  assert.equal(yushangProviderDirectory([YUSHANG_OTHER])[0].status,undefined);
  for(const yushangStatus of ['closed','expired','invalid','unconfigured'])assert.deepEqual(yushangMarketCatalogView({status:yushangStatus,services:[YUSHANG_ALPHA]}),{status:yushangStatus,services:[]});
  assert.deepEqual(yushangMarketCatalogView({status:'offline'}),{status:'offline',services:[]});
  assert.equal(yushangMarketCatalogView({status:'offline',services:[YUSHANG_ALPHA]}).services[0].id,'alpha');
  assert.deepEqual(yushangMarketSessionView({status:'ok',expires_at:1893456000,token:'no',customer_id:'none'}),{status:'ok',expires_at:1893456000});
  assert.deepEqual(yushangMarketSessionView({status:'unknown',expires_at:'123'}),{status:'unavailable',expires_at:null});
});

test('下架、维护、撤销和换地址后缺少占位符：保留市场选择、阻断有效密钥、不回退自建',()=>{
  for(const [yushangStatus,yushangKey] of [['active',''],['maintenance',YUSHANG_SAVED],['retired',YUSHANG_SAVED],['revoked',YUSHANG_SAVED]]){
    const yushangCfg=yushangEffectivePrimary({yushang_providers:[{...YUSHANG_ALPHA,status:yushangStatus}],yushang_provider:{id:'alpha',api_key:yushangKey}},YUSHANG_SELF,true,YUSHANG_SAVED);
    assert.equal(yushangCfg.newshub.api_key,'');assert.notEqual(yushangCfg.newshub.base_url,YUSHANG_SELF.base_url);
    assert.deepEqual(yushangSerializePrimary(yushangCfg),{newshub:YUSHANG_SELF,yushang_provider:{id:'alpha',api_key:''}});
  }
});

test('未进入市场不调原生目录，用户打开和手动刷新才读取；官网、免费领钥和入驻入口不传密钥、地址不入 DOM',async()=>{
  const yushangUi=yushangHarness({yushangCatalog:{status:'ready',services:[YUSHANG_ALPHA,YUSHANG_OTHER]}});
  yushangUi.yushangPanel.render();await yushangUi.yushangPanel.openMarket();await yushangUi.yushangPanel.checkSelected();
  assert.deepEqual(yushangUi.yushangCalls,[]);
  yushangUi.yushangOpen();await yushangTick();
  assert.deepEqual(yushangUi.yushangCalls,[['yushang_catalog',{refresh:false}]]);
  assert.equal(yushangUi.yushangApp.yushangOpened,1);assert.equal(yushangUi.yushangCatalogs[0].services.length,2);
  assert.match(yushangUi.yushangMarket.textContent,/测试服务方/);
  assert.doesNotMatch(yushangUi.yushangMarket.textContent,/https?:|ingest|internal-secret/);
  assert.equal(yushangUi.yushangButton('不支持主服务').disabled,true);
  assert.equal(yushangUi.yushangButton('免费获取密钥').title,'market.example.invalid');
  assert.equal(yushangUi.yushangLink('xiazhi888@hotmail.com').href,'mailto:xiazhi888@hotmail.com');
  await yushangUi.yushangButton('Antitone 官网').click();await yushangUi.yushangButton('服务商官网').click();await yushangUi.yushangButton('免费获取密钥').click();
  assert.deepEqual(yushangUi.yushangCalls.slice(1),[['open_url',{url:'https://antione.cc/'}],['open_url',{url:YUSHANG_ALPHA.website}],['open_url',{url:YUSHANG_ALPHA.claim_url}]]);
  const yushangOldClaim=yushangUi.yushangButton('免费获取密钥');
  yushangUi.yushangSetCatalog({status:'ready',services:[{...YUSHANG_ALPHA,status:'revoked'}]});
  yushangUi.yushangGet('Refresh').click();await yushangTick();
  assert.deepEqual(yushangUi.yushangCalls.at(-1),['yushang_catalog',{refresh:true}]);
  assert.match(yushangUi.yushangMarket.textContent,/已撤销/);assert.equal(yushangUi.yushangButton('免费获取密钥'),undefined);
  yushangOldClaim.click();assert.deepEqual(yushangUi.yushangCalls.at(-1),['yushang_catalog',{refresh:true}]);
});

test('渲染不丢市场密钥草稿；占位符、失效目录行和取消不会提交；成功时只提交新填密钥',async()=>{
  const yushangUi=yushangHarness({yushangRows:[YUSHANG_ALPHA,YUSHANG_OTHER]});
  yushangUi.yushangOpen();await yushangTick(); // 老 QA 的目录命令返回 null，仍使用 read_config 公开行。
  yushangUi.yushangButton('设为主服务').click();
  const yushangKey=yushangUi.yushangGet('Key');
  yushangKey.value='draft-only';yushangUi.yushangPanel.render();assert.equal(yushangKey.value,'draft-only');
  yushangUi.yushangGet('Cancel').click();assert.equal(yushangKey.value,'');assert.deepEqual(yushangUi.yushangSwitches,[]);
  yushangUi.yushangButton('设为主服务').click();yushangKey.value=YUSHANG_SAVED;await yushangUi.yushangSubmit();
  assert.deepEqual(yushangUi.yushangSwitches,[]);assert.match(yushangUi.yushangGet('Error').textContent,/专属密钥/);
  yushangKey.value='previous-draft';yushangUi.yushangSetConfig({yushang_providers:[{...YUSHANG_ALPHA,status:'maintenance'}]});
  yushangUi.yushangPanel.render();await yushangUi.yushangSubmit();
  assert.deepEqual(yushangUi.yushangSwitches,[]);assert.equal(yushangKey.value,'');
  yushangUi.yushangGet('Cancel').click();yushangUi.yushangSetConfig({yushang_providers:[YUSHANG_ALPHA]});yushangUi.yushangPanel.render();
  yushangUi.yushangButton('设为主服务').click();yushangKey.value='new-market-key';await yushangUi.yushangSubmit();
  assert.deepEqual(yushangUi.yushangSwitches,[{id:'alpha',api_key:'new-market-key'}]);assert.equal(yushangKey.value,'');
  assert.doesNotMatch(JSON.stringify(yushangUi.yushangCalls),/new-market-key|ingest/);
  assert.equal(yushangUi.yushangGet('Back').hidden,false);
});

test('已选用户可在自建标签内检查会话；只有确认才接管，成功刷新主页；过期/下架后禁用请求，切回走原保存流程',async()=>{
  const yushangUi=yushangHarness({yushangRows:[YUSHANG_ALPHA],yushangSelected:'alpha',yushangCatalog:{status:'ready',services:[YUSHANG_ALPHA]},yushangStatus:{status:'conflict'}});
  await yushangUi.yushangPanel.checkSelected();
  assert.deepEqual(yushangUi.yushangCalls,[['yushang_catalog',{refresh:false}],['yushang_market_session',{action:'status'}]]);
  assert.equal(yushangUi.yushangGet('Takeover').hidden,false);assert.match(yushangUi.yushangGet('Note').textContent,/另一台设备/);
  yushangUi.yushangGet('Takeover').click();
  assert.match(yushangUi.yushangGet('Details').textContent,/它将暂停同步/);
  assert.equal(yushangUi.yushangGet('KeyField').hidden,true);assert.equal(yushangUi.yushangCalls.length,2);
  yushangUi.yushangGet('Cancel').click();assert.equal(yushangUi.yushangCalls.length,2);
  yushangUi.yushangGet('Takeover').click();await yushangUi.yushangSubmit();
  assert.deepEqual(yushangUi.yushangCalls.at(-1),['yushang_market_session',{action:'takeover'}]);
  assert.equal(yushangUi.yushangApp.yushangRefreshed,1);assert.equal(yushangUi.yushangGet('Takeover').hidden,true);
  yushangUi.yushangSetStatus({status:'ok',expires_at:1893456000});
  assert.equal(await yushangUi.yushangPanel.refreshHome(),true);assert.equal(yushangUi.yushangApp.yushangRefreshed,2);
  assert.match(yushangUi.yushangGet('Note').textContent,/有效期至.*北京时间/);
  yushangUi.yushangSetStatus({status:'expired',expires_at:1893456000});
  assert.equal(await yushangUi.yushangPanel.refreshHome(),false);assert.match(yushangUi.yushangGet('Note').textContent,/服务权益已过期/);
  yushangUi.yushangSetCatalog({status:'expired',services:[YUSHANG_ALPHA]});
  await yushangUi.yushangPanel.checkSelected({refresh:true});assert.match(yushangUi.yushangGet('Note').textContent,/服务目录已过期/);
  assert.deepEqual(yushangUi.yushangCalls.at(-1),['yushang_catalog',{refresh:true}]);
  yushangUi.yushangSetCatalog({status:'ready',services:[{...YUSHANG_ALPHA,status:'retired'}]});
  await yushangUi.yushangPanel.checkSelected();assert.match(yushangUi.yushangGet('Note').textContent,/已下架/);
  yushangUi.yushangGet('Back').click();yushangUi.yushangSetIssue('存在待保存草稿');await yushangUi.yushangSubmit();
  assert.deepEqual(yushangUi.yushangSwitches,[]);assert.match(yushangUi.yushangGet('Error').textContent,/待保存/);
  yushangUi.yushangSetIssue('');await yushangUi.yushangSubmit();
  assert.deepEqual(yushangUi.yushangSwitches,[{id:'',api_key:''}]);assert.equal(yushangUi.yushangGet('Active').hidden,true);
  assert.equal(await yushangUi.yushangPanel.release(),null);
});

test('离线有缓存和无缓存不同；失效目录不恢复旧行；浏览器不触发 IPC',async()=>{
  const yushangUi=yushangHarness({yushangRows:[YUSHANG_ALPHA],yushangCatalog:{status:'offline',services:[YUSHANG_ALPHA]}});
  yushangUi.yushangShow();await yushangUi.yushangPanel.openMarket();
  assert.match(yushangUi.yushangGet('Empty').textContent,/最近有效清单/);
  yushangUi.yushangSetCatalog({status:'offline',services:[]});await yushangUi.yushangPanel.openMarket(true);
  assert.equal(yushangUi.yushangGet('Rows').children.length,0);assert.match(yushangUi.yushangGet('Empty').textContent,/暂时无法加载/);
  yushangUi.yushangSetCatalog({status:'invalid',services:[YUSHANG_ALPHA]});await yushangUi.yushangPanel.openMarket(true);
  assert.equal(yushangUi.yushangGet('Rows').children.length,0);assert.match(yushangUi.yushangGet('Empty').textContent,/未通过验证/);
  const yushangBrowser=yushangHarness({yushangNative:false,yushangRows:[YUSHANG_ALPHA]});yushangBrowser.yushangOpen();await yushangTick();
  assert.deepEqual(yushangBrowser.yushangCalls,[]);assert.match(yushangBrowser.yushangGet('Empty').textContent,/桌面应用/);
});

test('目录刷新复用在途请求；已切换主服务时忽略旧会话返回',async()=>{
  let yushangResolveCatalog,yushangResolveSession;
  const yushangDelayedCatalog=new Promise(yushangResolve=>{yushangResolveCatalog=yushangResolve;});
  const yushangDelayedSession=new Promise(yushangResolve=>{yushangResolveSession=yushangResolve;});
  const yushangUi=yushangHarness({yushangRows:[YUSHANG_ALPHA],yushangSelected:'alpha',yushangCatalog:yushangDelayedCatalog,yushangStatus:yushangDelayedSession});
  yushangUi.yushangShow();
  const yushangOpen=yushangUi.yushangPanel.openMarket();const yushangCheck=yushangUi.yushangPanel.checkSelected({refresh:true});
  assert.deepEqual(yushangUi.yushangCalls,[['yushang_catalog',{refresh:false}]]);
  yushangResolveCatalog({status:'ready',services:[YUSHANG_ALPHA]});await yushangTick();
  assert.equal(yushangUi.yushangCalls.length,2);
  yushangUi.yushangSetConfig({yushang_provider:{id:'',api_key:''}});yushangUi.yushangPanel.render();
  yushangResolveSession({status:'conflict'});await Promise.all([yushangOpen,yushangCheck]);
  assert.equal(yushangUi.yushangGet('Takeover').hidden,true);assert.equal(yushangUi.yushangGet('Note').textContent,'');
});

test('配置回读未确认时不使用旧占位符；显式释放等待在途状态检查并只通过原生完成',async()=>{
  const yushangUnable=yushangHarness({yushangRows:[YUSHANG_ALPHA],yushangSelected:'alpha',yushangCatalog:{status:'ready',services:[YUSHANG_ALPHA]},yushangCatalogReadback:()=>false});
  assert.equal(await yushangUnable.yushangPanel.refreshHome(),false);
  assert.deepEqual(yushangUnable.yushangCalls,[['yushang_catalog',{refresh:true}]]);
  assert.match(yushangUnable.yushangGet('Note').textContent,/未能确认/);
  let yushangResolveStatus;
  const yushangStatus=new Promise(yushangResolve=>{yushangResolveStatus=yushangResolve;});
  const yushangUi=yushangHarness({yushangSelected:'alpha',yushangRows:[YUSHANG_ALPHA],yushangStatus});
  const yushangPending=yushangUi.yushangPanel.checkSession();
  const yushangRelease=yushangUi.yushangPanel.release();
  assert.deepEqual(yushangUi.yushangCalls,[['yushang_market_session',{action:'status'}]]);
  yushangResolveStatus({status:'ok'});await yushangPending;
  assert.deepEqual(await yushangRelease,{status:'idle',expires_at:null});
  assert.deepEqual(yushangUi.yushangCalls.at(-1),['yushang_market_session',{action:'release'}]);
});
