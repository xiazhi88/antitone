// 展示层只认原生公开目录。真实接入地址、已保存密钥和短会话都留在原生层。
const YUSHANG_ID=/^[a-z][a-z0-9-]{0,31}$/;
const YUSHANG_OFFICIAL='https://antione.cc/';
const YUSHANG_CONTACT='xiazhi888@hotmail.com';
const YUSHANG_PROVIDER_STATES=new Map([
  ['active','可连接'],['maintenance','维护中'],['retired','已下架'],['revoked','已撤销'],
]);
const YUSHANG_CATALOG_STATES=new Map([
  ['closed',['暂未开放','目前可在「自建服务」连接你信任的采集端。']],
  ['offline',['暂时无法加载服务列表','请检查网络后刷新目录；你的自建服务不受影响。']],
  ['unconfigured',['暂未开放','此版本尚未配置官方服务目录，可继续使用自建服务。']],
  ['expired',['服务目录已过期','请刷新目录；过期的目录不能用于连接市场服务。']],
  ['invalid',['服务目录未通过验证','为避免连接错误的服务，请稍后重试。']],
  ['browser',['请在桌面应用中打开市场','浏览器预览不会连接市场目录。']],
  ['loading',['正在检查服务目录','正在读取 Antitone 官方目录，不会发送密钥或持仓。']],
]);
const YUSHANG_SESSION_STATES=new Map([
  ['conflict','另一台设备正在同步'],['expired','服务权益已过期'],['unavailable','暂时无法连接服务'],['idle','本机尚未建立会话'],['ok','本机已连接'],
]);
const YUSHANG_MARKET_DATE=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'});

function yushangSafeProviderLink(yushangValue){
  if(typeof yushangValue!=='string'||yushangValue.length>2048||!/^https:\/\//i.test(yushangValue)||/[\u0000-\u0020\u007f\\]/u.test(yushangValue))return null;
  try{
    const yushangUrl=new URL(yushangValue),yushangHost=yushangUrl.hostname;
    if(yushangUrl.protocol!=='https:'||yushangUrl.username||yushangUrl.password||yushangUrl.port||
        !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(yushangHost)||/^[\d.]+$/.test(yushangHost)||
        /(?:^|\.)(?:localhost|local|internal|lan|antitone-provider\.invalid)$/i.test(yushangHost))return null;
    return yushangUrl;
  }catch{return null;}
}
function yushangProviderText(yushangValue){
  if(typeof yushangValue!=='string')return '';
  return [...yushangValue.replace(/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,'').trim()].slice(0,60).join('');
}
function yushangCanSelectProvider(yushangProvider){
  return yushangProvider?.primary===true&&(!yushangProvider.status||yushangProvider.status==='active');
}
export function yushangProviderDirectory(yushangRows){
  if(!Array.isArray(yushangRows))return [];
  const yushangSeen=new Set();
  return yushangRows.flatMap(yushangRow=>{
    const yushangName=yushangProviderText(yushangRow?.name);
    if(typeof yushangRow?.id!=='string'||!YUSHANG_ID.test(yushangRow.id)||yushangRow.id==='unavailable'||!yushangName||yushangSeen.has(yushangRow.id)||
        (Object.hasOwn(yushangRow,'status')&&!YUSHANG_PROVIDER_STATES.has(yushangRow.status)))return [];
    yushangSeen.add(yushangRow.id);
    const yushangWebsite=yushangSafeProviderLink(yushangRow.website),yushangClaim=yushangSafeProviderLink(yushangRow.claim_url);
    const yushangProviderName=yushangProviderText(yushangRow.provider_name);
    return [{id:yushangRow.id,name:yushangName,primary:yushangRow.primary===true,signals_write:yushangRow.signals_write===true,
      ...(typeof yushangRow.provider_id==='string'&&YUSHANG_ID.test(yushangRow.provider_id)?{provider_id:yushangRow.provider_id}:{}),
      ...(yushangProviderName?{provider_name:yushangProviderName}:{}),
      ...(yushangRow.status?{status:yushangRow.status}:{}),
      ...(yushangWebsite?{website:yushangWebsite.href}:{}),
      ...(yushangWebsite&&yushangClaim?.origin===yushangWebsite.origin?{claim_url:yushangClaim.href}:{})}];
  });
}
export function yushangMarketCatalogView(yushangReply){
  // 仅旧的 QA/桥接会返回 null；明确的目录错误绝不回退到旧的配置目录。
  if(yushangReply==null)return null;
  const yushangStatus=yushangReply.status;
  if(yushangStatus==='ready'||yushangStatus==='offline'){
    if(!Array.isArray(yushangReply.services))return {status:yushangStatus==='offline'?'offline':'invalid',services:[]};
    return {status:yushangStatus,services:yushangProviderDirectory(yushangReply.services)};
  }
  return {status:['closed','unconfigured','expired','invalid'].includes(yushangStatus)?yushangStatus:'invalid',services:[]};
}
export function yushangMarketSessionView(yushangReply){
  if(yushangReply==null)return null;
  const yushangStatus=YUSHANG_SESSION_STATES.has(yushangReply.status)?yushangReply.status:'unavailable';
  const yushangExpiry=yushangReply.expires_at;
  return {status:yushangStatus,expires_at:Number.isSafeInteger(yushangExpiry)&&yushangExpiry>0&&yushangExpiry<=253402300799?yushangExpiry:null};
}
export function yushangEffectivePrimary(yushangPublic,yushangSelf,yushangNative,yushangSaved){
  const yushangProviders=yushangProviderDirectory(yushangNative?yushangPublic?.yushang_providers:null);
  const yushangChoice=yushangNative?yushangPublic?.yushang_provider:null;
  const yushangId=yushangChoice?.id||'';
  const yushangActive=yushangProviders.find(yushangService=>yushangService.id===yushangId&&yushangCanSelectProvider(yushangService));
  const yushangKey=yushangActive&&yushangChoice.api_key===yushangSaved?yushangSaved:'';
  return {yushang_providers:yushangProviders,yushang_provider:{id:yushangId,api_key:yushangKey},
    ...(yushangId?{yushang_self:yushangSelf,newshub:{base_url:'https://'+(yushangActive?yushangId:'unavailable')+'.antitone-provider.invalid',api_key:yushangKey}}:{newshub:yushangSelf})};
}
export function yushangSerializePrimary(yushangConfig){
  const {yushang_providers,yushang_self,yushang_provider,newshub,...yushangOther}=yushangConfig;
  return {...yushangOther,newshub:yushang_self||newshub,...(yushang_provider?.id?{yushang_provider:{id:yushang_provider.id,api_key:yushang_provider.api_key}}:{yushang_provider:{}})};
}
export function yushangPrimaryLabel(yushangConfig){
  const yushangId=yushangConfig.yushang_provider?.id;
  if(!yushangId)return yushangConfig.newshub?.base_url||'未配置';
  return yushangConfig.yushang_providers?.find(yushangRow=>yushangRow.id===yushangId)?.name||'供应商不可用';
}

export function yushangProviderPanel({yushangGetConfig,yushangCanSwitch,yushangSwitch,yushangSaved,
  yushangInvoke,yushangNative=true,yushangOnCatalog,yushangOnHomeRefresh,yushangOnMarketOpen,yushangDocument=globalThis.document}){
  const yushangGet=yushangId=>yushangDocument.getElementById('yushangProvider'+yushangId);
  const yushangMarket=yushangDocument.getElementById('yushangMarketList'),yushangTab=yushangDocument.getElementById('yushangMarketTab');
  const yushangList=yushangGet('Rows'),yushangEmpty=yushangGet('Empty'),yushangForm=yushangGet('Form'),yushangDialog=yushangGet('Dialog');
  const yushangKey=yushangGet('Key'),yushangKeyField=yushangGet('KeyField'),yushangConfirm=yushangGet('Confirm'),yushangCancel=yushangGet('Cancel'),yushangError=yushangGet('Error');
  const yushangBack=yushangGet('Back'),yushangActive=yushangGet('Active'),yushangLocal=yushangGet('Self');
  const yushangNotes=yushangGet('Note');
  const yushangDesktop=Boolean(yushangNative&&typeof yushangInvoke==='function');
  let yushangChoice=null,yushangBusy=false,yushangCatalog=null,yushangCatalogTask=null,yushangSession=null,yushangSessionTask=null,yushangSessionAction='';
  let yushangSelection='',yushangGeneration=0,yushangHomeBusy=false,yushangRowsStamp='',yushangFeedback='',yushangCatalogSynced=true;
  function yushangMake(yushangTag,yushangClass='',yushangText=''){
    const yushangEl=yushangDocument.createElement(yushangTag);
    if(yushangClass)yushangEl.className=yushangClass;
    yushangEl.textContent=yushangText;
    return yushangEl;
  }
  function yushangButton(yushangText,yushangRun,yushangId=''){
    const yushangEl=yushangMake('button','yushang-service-button',yushangText);
    yushangEl.type='button';if(yushangId)yushangEl.id='yushangProvider'+yushangId;
    yushangEl.onclick=yushangRun;
    return yushangEl;
  }
  function yushangSelected(){return yushangGetConfig()?.yushang_provider?.id||'';}
  function yushangTrackSelection(){
    const yushangId=yushangSelected();
    if(yushangSelection!==yushangId){
      yushangSelection=yushangId;++yushangGeneration;yushangSession=null;yushangSessionTask=null;yushangSessionAction='';yushangFeedback='';
    }
    return yushangId;
  }
  function yushangDirectory(){
    return yushangCatalog?.services??yushangProviderDirectory(yushangNative?yushangGetConfig()?.yushang_providers:null);
  }
  function yushangFind(yushangId){return yushangDirectory().find(yushangRow=>yushangRow.id===yushangId);}
  function yushangMayUse(yushangId){
    return yushangCanSelectProvider(yushangFind(yushangId))&&
      (!yushangCatalog||yushangCatalog.status==='ready'||yushangCatalog.status==='offline');
  }
  function yushangHasKey(){const yushangKeyNow=yushangGetConfig()?.yushang_provider?.api_key;return Boolean(yushangKeyNow&&yushangKeyNow===yushangSaved);}
  function yushangCanSession(){
    const yushangId=yushangSelected();
    return Boolean(yushangDesktop&&yushangCatalogSynced&&yushangId&&yushangMayUse(yushangId)&&yushangHasKey());
  }
  function yushangPaintFeedback(){
    yushangFeedbackNode.textContent=yushangActiveFeedback.textContent=yushangFeedback;
  }
  async function yushangOpenLink(yushangUrl){
    yushangFeedback='';
    try{await yushangInvoke('open_url',{url:yushangUrl});}
    catch{yushangFeedback='链接打开失败，请稍后重试。';}
    yushangPaintFeedback();
  }
  yushangTab.parentElement?.setAttribute('title','打开市场时，桌面会检查 Antitone 官方目录。');
  const yushangIntro=yushangMake('p','yushang-service-hint yushang-market-intro','打开市场会检查 Antitone 官方目录。目录展示免费，不收佣金。使用本软件对外托管须事先获得书面授权。');
  const yushangToolbar=yushangMake('div','yushang-market-actions yushang-market-toolbar');
  const yushangFetchButton=yushangButton('刷新目录',()=>void yushangOpenMarket(true),'Refresh');
  const yushangOfficial=yushangDesktop?yushangButton('Antitone 官网',()=>void yushangOpenLink(YUSHANG_OFFICIAL),'Official'):
    yushangMake('a','yushang-service-button','Antitone 官网');
  if(!yushangDesktop){yushangOfficial.href=YUSHANG_OFFICIAL;yushangOfficial.target='_blank';yushangOfficial.rel='noopener noreferrer';}
  const yushangContact=yushangMake('a','yushang-market-contact',YUSHANG_CONTACT);
  yushangContact.href='mailto:'+YUSHANG_CONTACT;
  const yushangJoinNote=yushangMake('p','yushang-service-hint yushang-market-join','服务商入驻仅接受邮件联系，由作者人工审核：');
  yushangJoinNote.append(yushangContact);
  yushangToolbar.append(yushangFetchButton,yushangOfficial);
  const yushangFeedbackNode=yushangMake('p','yushang-service-hint yushang-market-feedback');
  yushangFeedbackNode.setAttribute('role','status');
  yushangMarket.append(yushangJoinNote,yushangFeedbackNode);
  yushangList.before(yushangIntro,yushangToolbar);
  const yushangEmptyTitle=yushangMake('p'),yushangEmptyDetails=yushangMake('p','yushang-service-hint');
  yushangEmpty.replaceChildren(yushangEmptyTitle,yushangEmptyDetails);yushangEmpty.setAttribute('role','status');
  yushangNotes.setAttribute('role','status');

  function yushangSessionTools(yushangWhere){
    const yushangWrap=yushangMake('div','yushang-market-actions');
    const yushangCheck=yushangButton('检查状态',()=>void yushangCheckSelected({refresh:true}),'Check'+yushangWhere);
    const yushangTakeover=yushangButton('切换到本机',()=>yushangOpen('takeover'),'Takeover'+yushangWhere);
    const yushangHome=yushangButton('刷新主页数据',()=>void yushangRefreshHome(),'HomeRefresh'+yushangWhere);
    yushangWrap.append(yushangCheck,yushangTakeover,yushangHome);
    return {yushangWrap,yushangCheck,yushangTakeover,yushangHome};
  }
  const yushangActiveTools=yushangSessionTools('');
  const yushangActiveSite=yushangButton('服务商官网',()=>{
    const yushangProvider=yushangFind(yushangSelected());
    if(yushangProvider?.website&&!['retired','revoked'].includes(yushangProvider.status)&&!yushangCatalogTask)void yushangOpenLink(yushangProvider.website);
  },'CurrentWebsite');
  yushangActiveTools.yushangWrap.append(yushangActiveSite);
  const yushangActiveFeedback=yushangMake('p','yushang-service-hint yushang-market-feedback');
  yushangActiveFeedback.setAttribute('role','status');
  yushangBack.before(yushangActiveTools.yushangWrap,yushangActiveFeedback);
  const yushangMarketCurrent=yushangMake('section','yushang-market-current');
  const yushangMarketCurrentTitle=yushangMake('h3','yushang-market-current-title'),yushangMarketCurrentNote=yushangMake('p','yushang-service-hint');
  yushangMarketCurrentNote.setAttribute('role','status');
  const yushangCurrentTools=yushangSessionTools('Market');
  yushangCurrentTools.yushangWrap.append(yushangButton('切回自建主服务',()=>yushangOpen('self'),'MarketBack'));
  yushangMarketCurrent.append(yushangMarketCurrentTitle,yushangMarketCurrentNote,yushangCurrentTools.yushangWrap);
  yushangList.before(yushangMarketCurrent);

  function yushangStatusText(yushangProvider){
    if(yushangCatalog?.status==='closed')return '采集服务市场暂未开放。原自建连接已保留，可手动切回。';
    if(yushangCatalog?.status==='expired')return '服务目录已过期。请刷新目录或切回自建；不会自动更换连接。';
    if(yushangCatalog?.status==='invalid')return '服务目录未通过验证。请刷新目录，原自建连接已保留。';
    if(yushangCatalog?.status==='unconfigured')return '官方服务目录未配置。可手动切回已保留的自建连接。';
    if(yushangCatalog?.status==='offline'&&!yushangProvider)return '暂时无法加载服务目录。请重试或切回自建。';
    if(!yushangProvider||yushangProvider.status==='retired'||yushangProvider.status==='revoked')
      return (yushangProvider?.status==='revoked'?'此服务已撤销。':'此服务已下架或不在当前目录。')+'原自建连接已保留。';
    if(yushangProvider.status==='maintenance')return '此服务正在维护。可稍后刷新目录或切回自建。';
    if(!yushangProvider.primary)return '此服务已不再具有主服务资格。可重新选择或切回自建。';
    if(!yushangCatalogSynced)return '未能确认本机的主服务设置，请重新检查。';
    if(!yushangHasKey())return '此服务需要重新填写专属密钥。不会重用原密钥或自动切回自建。';
    if(yushangSessionTask&&!yushangSession)return '正在检查市场服务状态…';
    if(!yushangSession)return '当前使用市场主服务。原自建连接已保留。';
    const yushangExpiry=yushangSession.expires_at;
    const yushangStatus=yushangSession.status;
    return YUSHANG_SESSION_STATES.get(yushangStatus)+'。'+
      (yushangExpiry?(yushangStatus==='expired'?'到期时间：':'有效期至：')+YUSHANG_MARKET_DATE.format(yushangExpiry*1000)+'（北京时间）。':'')+
      (yushangStatus==='conflict'?'可手动切换到本机，本应用不会自动抢回。':yushangStatus==='expired'?'请前往服务商官网处理，或切回自建服务。':'');
  }
  function yushangRenderRows(yushangRows,yushangId){
    const yushangStamp=JSON.stringify([yushangRows,yushangId]);
    if(yushangStamp!==yushangRowsStamp){
      yushangRowsStamp=yushangStamp;
      const yushangItems=yushangRows.map(yushangProvider=>{
        const yushangRow=yushangMake('li','yushang-provider-row');yushangRow.dataset.providerId=yushangProvider.id;
        const yushangText=yushangMake('div','yushang-market-identity');
        yushangText.append(yushangMake('strong','yushang-market-service-name',yushangProvider.name));
        if(yushangProvider.provider_name&&yushangProvider.name!==yushangProvider.provider_name)
          yushangText.append(yushangMake('span','yushang-market-provider-name',`服务商：${yushangProvider.provider_name}`));
        const yushangMeta=[YUSHANG_PROVIDER_STATES.get(yushangProvider.status)||'可连接'];
        if(yushangProvider.id===yushangId)yushangMeta.unshift('当前主服务');
        if(yushangCanSelectProvider(yushangProvider))yushangMeta.push(yushangProvider.signals_write?'支持预警写入（需密钥授权）':'预警只读');
        yushangText.append(yushangMake('span','yushang-market-service-meta',yushangMeta.join(' · ')));
        const yushangActions=yushangMake('div','yushang-market-actions');
        const yushangPick=yushangButton(!yushangProvider.primary?'不支持主服务':!yushangCanSelectProvider(yushangProvider)?'暂不可接入':
          yushangProvider.id===yushangId?'更换密钥':'设为主服务',()=>yushangOpen('select',yushangProvider.id));
        yushangActions.append(yushangPick);
        // 在点击的一刻重新核对当前原生目录，不使用 DOM 中的旧 URL 或附加任何参数。
        for(const [yushangField,yushangLabel] of [['website','服务商官网'],['claim_url','免费获取密钥']]){
          if(!yushangDesktop||!yushangProvider[yushangField]||['retired','revoked'].includes(yushangProvider.status)||
              (yushangField==='claim_url'&&yushangProvider.status&&yushangProvider.status!=='active'))continue;
          const yushangLink=yushangButton(yushangLabel,()=>{
            const yushangCurrent=yushangFind(yushangProvider.id);
            if(yushangCurrent?.[yushangField]===yushangProvider[yushangField]&&yushangCurrent.status===yushangProvider.status&&!yushangCatalogTask&&
                (!yushangCatalog||yushangCatalog.status==='ready'||yushangCatalog.status==='offline'))void yushangOpenLink(yushangCurrent[yushangField]);
          });
          yushangLink.title=new URL(yushangProvider[yushangField]).hostname;
          yushangLink.setAttribute('aria-label',`${yushangLabel}：${yushangLink.title}（在浏览器打开）`);
          yushangActions.append(yushangLink);
        }
        yushangRow.append(yushangText,yushangActions);
        return yushangRow;
      });
      yushangList.replaceChildren(...yushangItems);
    }
    yushangRows.forEach((yushangProvider,yushangIndex)=>{
      const yushangRow=yushangList.children[yushangIndex];
      yushangRow.lastElementChild.firstElementChild.disabled=Boolean(yushangCatalogTask||!yushangCanSelectProvider(yushangProvider));
    });
  }
  function yushangRender(){
    const yushangId=yushangTrackSelection(),yushangDirectoryRows=yushangDirectory();
    const yushangSelectedProvider=yushangFind(yushangId);
    const yushangPreviousProvider=yushangGetConfig()?.yushang_providers?.find(yushangRow=>yushangRow.id===yushangId);
    const yushangName=yushangSelectedProvider?.name||yushangProviderText(yushangPreviousProvider?.name)||'市场主服务';
    const yushangEmptyState=!yushangNative?'browser':yushangCatalogTask&&!yushangDirectoryRows.length?'loading':yushangCatalog?.status;
    const [yushangHeading,yushangDetail]=YUSHANG_CATALOG_STATES.get(yushangEmptyState)||YUSHANG_CATALOG_STATES.get('closed');
    yushangEmpty.hidden=Boolean(yushangDirectoryRows.length&&yushangCatalog?.status!=='offline');
    yushangEmptyTitle.textContent=yushangCatalog?.status==='offline'&&yushangDirectoryRows.length?'目录暂时离线 · 使用最近有效清单':yushangHeading;
    yushangEmptyDetails.textContent=yushangCatalog?.status==='offline'&&yushangDirectoryRows.length?
      '正在使用原生层核验过、尚未过期的目录。可稍后刷新检查更新。':yushangDetail;
    yushangFetchButton.hidden=!yushangDesktop;yushangFetchButton.disabled=Boolean(yushangCatalogTask);
    yushangFetchButton.textContent=yushangCatalogTask?'正在刷新…':'刷新目录';
    yushangList.setAttribute('aria-busy',String(Boolean(yushangCatalogTask)));
    yushangPaintFeedback();
    yushangActiveSite.hidden=!yushangDesktop||!yushangSelectedProvider?.website||['retired','revoked'].includes(yushangSelectedProvider.status);
    yushangActiveSite.disabled=Boolean(yushangCatalogTask);
    yushangActiveSite.title=yushangActiveSite.hidden?'':new URL(yushangSelectedProvider.website).hostname;
    yushangActive.hidden=yushangMarketCurrent.hidden=!yushangId;yushangLocal.hidden=!!yushangId;
    yushangGet('Name').textContent=yushangId?yushangName:'';
    yushangMarketCurrentTitle.textContent=yushangId?'当前主服务 · '+yushangName:'';
    yushangNotes.textContent=yushangMarketCurrentNote.textContent=yushangId?yushangStatusText(yushangSelectedProvider):'';
    for(const {yushangWrap,yushangCheck,yushangTakeover,yushangHome} of [yushangActiveTools,yushangCurrentTools]){
      yushangWrap.dataset.status=yushangSession?.status||'';
      yushangCheck.hidden=!yushangDesktop;
      yushangTakeover.hidden=!yushangCanSession()||yushangSession?.status!=='conflict';
      yushangHome.hidden=!yushangDesktop||!yushangOnHomeRefresh;
      yushangCheck.disabled=yushangTakeover.disabled=yushangHome.disabled=Boolean(yushangBusy||yushangCatalogTask||yushangSessionTask||yushangHomeBusy);
    }
    yushangRenderRows(yushangDirectoryRows,yushangId);
  }

  function yushangGetCatalog(yushangRefresh){
    if(!yushangDesktop||yushangDialog.open)return Promise.resolve(yushangCatalog);
    if(yushangCatalogTask)return yushangCatalogTask;
    const yushangJob=(async()=>{
      try{
        const yushangReply=await yushangInvoke('yushang_catalog',{refresh:Boolean(yushangRefresh)});
        yushangCatalog=yushangMarketCatalogView(yushangReply);
      }catch{yushangCatalog={status:'offline',services:[]};}
      try{
        yushangCatalogSynced=!yushangCatalog||!yushangOnCatalog||(await yushangOnCatalog(yushangCatalog))!==false;
      }catch{yushangCatalogSynced=false;}
      return yushangCatalog;
    })();
    yushangCatalogTask=yushangJob.finally(()=>{yushangCatalogTask=null;yushangRender();});
    yushangRender();
    return yushangCatalogTask;
  }
  function yushangRunSession(yushangAction){
    const yushangId=yushangTrackSelection();
    const yushangEpoch=yushangGeneration;
    if(!yushangDesktop||!yushangId||(yushangAction!=='release'&&(yushangCatalogTask||!yushangCanSession())))return Promise.resolve(null);
    if(yushangSessionTask){
      if(yushangAction!=='release'||yushangSessionAction==='release')return yushangSessionTask;
      return yushangSessionTask.then(()=>(yushangSelected()===yushangId&&yushangGeneration===yushangEpoch)?yushangRunSession('release'):null);
    }
    const yushangJob=(async()=>{
      let yushangNext;
      try{yushangNext=yushangMarketSessionView(await yushangInvoke('yushang_market_session',{action:yushangAction}));}
      catch{yushangNext={status:'unavailable',expires_at:null};}
      if(yushangSelected()!==yushangId||yushangGeneration!==yushangEpoch)return null;
      yushangSession=yushangNext;
      return yushangNext;
    })();
    const yushangTask=yushangJob.finally(()=>{
      if(yushangSessionTask===yushangTask){yushangSessionTask=null;yushangSessionAction='';yushangRender();}
    });
    yushangSessionTask=yushangTask;yushangSessionAction=yushangAction;yushangRender();
    return yushangTask;
  }
  async function yushangOpenMarket(yushangRefresh=false){
    if(yushangMarket.hidden||yushangDialog.open)return null;
    if(!yushangRefresh){try{yushangOnMarketOpen?.();}catch{}}
    if(!yushangDesktop){yushangRender();return null;}
    const yushangCatalogResult=await yushangGetCatalog(yushangRefresh);
    if(!yushangMarket.hidden&&yushangSelected())await yushangRunSession('status');
    return yushangCatalogResult;
  }
  async function yushangCheckSelected({refresh:yushangRefresh=false}={}){
    const yushangId=yushangTrackSelection();
    if(!yushangDesktop||!yushangId||yushangDialog.open)return null;
    await yushangGetCatalog(yushangRefresh);
    if(yushangId!==yushangSelected())return null;
    return yushangRunSession('status');
  }
  async function yushangRefreshHome(){
    const yushangId=yushangSelected();
    if(!yushangDesktop||!yushangId||yushangHomeBusy||yushangDialog.open)return false;
    yushangHomeBusy=true;yushangFeedback='';yushangRender();
    try{
      const yushangResult=await yushangCheckSelected({refresh:true});
      if(yushangId!==yushangSelected()||!yushangCanSession()||['expired','conflict'].includes(yushangResult?.status)||!yushangOnHomeRefresh)return false;
      await yushangOnHomeRefresh();return true;
    }catch{yushangFeedback='主页数据刷新失败，请稍后重试。';return false;}
    finally{yushangHomeBusy=false;yushangRender();}
  }

  function yushangClose(){
    if(yushangBusy)return;
    yushangChoice=null;yushangKey.value='';yushangError.textContent='';
    if(yushangDialog.open)yushangDialog.close();
  }
  function yushangOpen(yushangMode,yushangId=yushangSelected()){
    if(yushangBusy||yushangDialog.open)return;
    const yushangSelecting=yushangMode==='select',yushangTaking=yushangMode==='takeover';
    const yushangProvider=yushangFind(yushangId);
    if(yushangSelecting&&(yushangCatalogTask||!yushangMayUse(yushangId)))return;
    if(yushangTaking&&(!yushangCanSession()||yushangCatalogTask||yushangSessionTask||yushangSession?.status!=='conflict'))return;
    if(yushangMode==='self'&&!yushangId)return;
    yushangChoice={yushangMode,yushangId,yushangSelectedBefore:yushangSelected(),yushangProviderId:yushangProvider?.provider_id};
    yushangGet('Title').textContent=yushangSelecting?'使用「'+yushangProvider.name+'」作为主服务？':yushangTaking?'将同步切换到本机？':'切回自建主服务？';
    yushangGet('Details').textContent=yushangSelecting?
      '新闻、行情、简报、日历及预警查询将由这家服务提供。供应商会收到查询的证券代码。'+(yushangProvider.signals_write?'预警写入还需密钥授权。':'仅可读取预警。')+'不会转交原有密钥或预警规则，也不接受供应商推送的软件更新。':yushangTaking?
      '另一台设备正在同步。接管后它将暂停同步；本机不会在以后的冲突中自动抢回。':
      '恢复原来的自建地址和密钥，移除本机保存的市场密钥。不会取消供应商订阅。';
    yushangKey.value='';yushangKey.required=yushangSelecting;yushangKeyField.hidden=!yushangSelecting;
    yushangCancel.textContent=yushangTaking?'暂不切换':'取消';
    yushangConfirm.textContent=yushangSelecting?'设为主服务':yushangTaking?'确认切换到本机':'确认切回';
    const yushangIssue=yushangTaking?'':yushangCanSwitch();
    yushangError.textContent=yushangIssue;yushangConfirm.disabled=!!yushangIssue;
    yushangDialog.showModal();
    (yushangSelecting&&!yushangIssue?yushangKey:yushangCancel).focus();
  }
  yushangTab.addEventListener('change',()=>{if(yushangTab.checked)void yushangOpenMarket();});
  yushangBack.onclick=()=>yushangOpen('self');yushangCancel.onclick=yushangClose;
  yushangDialog.addEventListener('cancel',yushangEvent=>{yushangEvent.preventDefault();yushangClose();});
  yushangDialog.addEventListener('close',()=>{if(!yushangDialog.open)yushangClose();});
  yushangDialog.addEventListener('keydown',yushangEvent=>{
    yushangEvent.stopPropagation();
    if(yushangEvent.key==='Escape'&&!yushangEvent.isComposing){yushangEvent.preventDefault();yushangClose();}
  });
  yushangForm.onsubmit=async yushangEvent=>{
    yushangEvent.preventDefault();if(yushangBusy||!yushangDialog.open||!yushangChoice)return;
    const {yushangMode,yushangId,yushangSelectedBefore,yushangProviderId}=yushangChoice;
    if(yushangSelectedBefore!==yushangSelected()){
      yushangKey.value='';yushangError.textContent='当前主服务已改变。请关闭后重新选择。';return;
    }
    const yushangTaking=yushangMode==='takeover',yushangSelecting=yushangMode==='select';
    const yushangIssue=yushangTaking?'':yushangCanSwitch();
    if(yushangIssue){yushangError.textContent=yushangIssue;return;}
    if(yushangSelecting&&(!yushangMayUse(yushangId)||yushangFind(yushangId)?.provider_id!==yushangProviderId)){
      yushangKey.value='';yushangError.textContent='服务已暂停接入或服务商已变更，请关闭后重新选择。';return;
    }
    if(yushangTaking&&(!yushangCanSession()||yushangSession?.status!=='conflict')){
      yushangError.textContent='会话状态已改变，请关闭后重新检查。';return;
    }
    const yushangValue=yushangSelecting?yushangKey.value.trim():'';
    if(yushangSelecting&&(!/^[!-~]{1,1024}$/.test(yushangValue)||yushangValue===yushangSaved)){
      yushangError.textContent='请填写该供应商签发的专属密钥。';yushangKey.focus();return;
    }
    yushangBusy=true;yushangKey.disabled=yushangConfirm.disabled=yushangCancel.disabled=true;
    yushangError.textContent='';let yushangDone=false;
    try{
      if(yushangTaking){
        const yushangResult=await yushangRunSession('takeover');
        if(yushangResult?.status==='ok')yushangDone=true;
        else yushangError.textContent=yushangResult?.status==='expired'?'服务权益已过期，请前往服务商官网处理。':'本机未取得会话，请重新检查状态后再试。';
      }else{
        ++yushangGeneration;yushangSession=null;yushangSessionTask=null;yushangSessionAction='';
        await yushangSwitch(yushangSelecting?{id:yushangId,api_key:yushangValue}:{id:'',api_key:''});yushangDone=true;
      }
    }catch{yushangError.textContent='未能确认切换。请检查供应商资格、密钥和本机凭据容量。';}
    finally{yushangKey.value='';yushangBusy=false;yushangKey.disabled=yushangCancel.disabled=yushangConfirm.disabled=false;}
    if(yushangDone){
      yushangClose();yushangRender();
      if(yushangTaking){
        try{await yushangOnHomeRefresh?.();}catch{yushangFeedback='本机已接管，主页数据刷新失败，可手动重试。';yushangPaintFeedback();}
      }
      else if(yushangSelecting)void yushangRunSession('status');
    }
  };
  yushangRender();
  return {render:yushangRender,openMarket:yushangOpenMarket,checkSelected:yushangCheckSelected,
    checkSession:()=>yushangDialog.open?Promise.resolve(null):yushangRunSession('status'),
    refreshHome:yushangRefreshHome,release:()=>yushangRunSession('release')};
}
