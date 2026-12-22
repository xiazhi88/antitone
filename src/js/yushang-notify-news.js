// Desktop-only news candidates. The dispatcher owns credentials, route selection and delivery.
const YUSHANG_MINUTE=60e3;
const YUSHANG_FRESH=10*YUSHANG_MINUTE, YUSHANG_OFFLINE_LIMIT=24*60*YUSHANG_MINUTE;
const YUSHANG_RULE_GRACE=65e3,YUSHANG_ARTICLE_GRACE=35e3; // Existing rule/news polls: 60s/30s.
const YUSHANG_ONLINE_STORE='yushang_notify_news_online_v1';
const YUSHANG_KINDS=['major','holding','watchlist','industry','chain','intel','common','watch'];
const YUSHANG_SECTORS={materials:'制造',industrials:'制造',manufacturing:'制造',industrial:'制造',technology:'科技',semiconductor:'科技',tech:'科技',financials:'金融',finance:'金融',banking:'金融',healthcare:'医药',pharma:'医药',biotech:'医药',consumer:'消费',consumer_discretionary:'消费',consumer_staples:'消费',energy:'能源',new_energy:'新能源',auto:'新能源',defense:'军工',aerospace:'军工',realestate:'地产',real_estate:'地产',property:'地产',macro:'宏观',macro_economy:'宏观',可选消费:'消费',必选消费:'消费',医疗健康:'医药',工业:'制造',房地产:'地产',原材料:'制造',宏观经济:'宏观'};
const YUSHANG_THEMES={ai_app:'AI 应用',ai_device:'AI 终端',autonomous_driving:'智能驾驶',brain_computer:'脑机接口',chip_domestic:'芯片国产化',commercial_space:'商业航天',computing:'算力',energy_storage:'储能',innovative_drug:'创新药',low_altitude:'低空经济',merger:'并购重组',nuclear:'核电与可控核聚变',quantum:'量子科技',rare_metals:'稀土与战略金属',rate_cut:'降息降准',rate_hike:'加息缩表',robot:'机器人',solid_battery:'固态电池',stablecoin:'稳定币与数字资产'};
const yushangList=yushangValue=>Array.isArray(yushangValue)?yushangValue:[];
// Opaque deterministic dedup labels, not authentication or a security hash.
function yushangFingerprint(yushangValue){
  let yushangA=2166136261,yushangB=5381;
  for(let yushangI=0;yushangI<yushangValue.length;yushangI++){
    const yushangChar=yushangValue.charCodeAt(yushangI);
    yushangA=Math.imul(yushangA^yushangChar,16777619); yushangB=Math.imul(yushangB^yushangChar,2246822519);
  }
  return (yushangA>>>0).toString(36)+'-'+(yushangB>>>0).toString(36);
}
function yushangText(yushangValue,yushangMax=96){
  if(typeof yushangValue!=='string')return '';
  return yushangValue.slice(0,1500).normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/<[^<>]*>/g,' ')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>，。；]+/gi,' ')
    .replace(/(?:\b|\/\/)(?:[a-z0-9-]+\.)+[a-z]{2,}(?=[:/?#\s,，。；]|$)[^\s<>，。；]*/gi,' ')
    .replace(/\b(?:Bearer|(?:api[-_ ]?key|access[-_ ]?token|token|password|secret|authorization|cookie)\s*[:=]?)\s+[\w./+=%-]+|\b(?:api[-_ ]?key|access[-_ ]?token|token|password|secret|authorization|cookie)\s*[:=]\s*[^\s，。；]+/gi,' ')
    .replace(/@[\p{L}\p{N}_.-]+|(?:\+?\d[. -]?){11,}|\b[a-z0-9_=+/-]{20,}\b/giu,' ')
    .replace(/[<>@`#\[\]{}|\\*_~&]/g,' ').replace(/\s+/g,' ').trim().slice(0,yushangMax);
}
function yushangAt(yushangValue){
  if(Number.isFinite(yushangValue))return yushangValue>0?yushangValue:NaN;
  if(typeof yushangValue!=='string'||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(yushangValue))return NaN;
  const yushangDay=Date.parse(yushangValue.slice(0,10)+'T00:00:00Z');
  return Number.isFinite(yushangDay)&&new Date(yushangDay).toISOString().slice(0,10)===yushangValue.slice(0,10)?Date.parse(yushangValue):NaN;
}
function yushangCode(yushangValue){
  const yushangRaw=typeof yushangValue==='string'?yushangValue:yushangValue?.code;
  return typeof yushangRaw==='string'&&/^[A-Za-z0-9][A-Za-z0-9.\-_]{0,15}$/.test(yushangRaw)?yushangRaw.toUpperCase():'';
}
function yushangSymbol(yushangRaw){
  const yushangCodeRaw=yushangCode(yushangRaw);
  const yushangCn=/^(?:(SH|SZ|BJ))?(\d{6})(?:\.(SH|SS|SZ|BJ))?$/.exec(yushangCodeRaw);
  if(yushangCn){
    const [,yushangPre,yushangDigits,yushangPost]=yushangCn;
    const yushangBoard=yushangPre||yushangPost||(/^[569]/.test(yushangDigits)?'SH':/^[48]/.test(yushangDigits)?'BJ':'SZ');
    return (yushangBoard==='SS'?'SH':yushangBoard)+yushangDigits;
  }
  const yushangHk=/^(?:HK)?(\d{4,5})(?:\.HK)?$/.exec(yushangCodeRaw);
  if(yushangHk)return 'HK'+yushangHk[1].padStart(5,'0');
  return yushangCodeRaw.replace(/^US(?=[A-Z])/,'').replace(/\.(O|N|A|Q)$/,'');
}
function yushangCodes(yushangRows){
  const yushangResult=new Map();
  for(const yushangRow of yushangList(yushangRows)){
    if(yushangRow?.sim===true||yushangRow?.simulated===true)continue;
    const yushangCanonical=yushangSymbol(yushangRow),yushangDisplay=yushangCode(yushangRow);
    if(yushangCanonical&&!yushangResult.has(yushangCanonical))yushangResult.set(yushangCanonical,yushangDisplay);
  }
  return yushangResult;
}
function yushangId(yushangValue){
  const yushangRaw=typeof yushangValue==='string'||Number.isSafeInteger(yushangValue)?String(yushangValue):'';
  return /^[A-Za-z0-9_-]{1,160}(?::\d{1,9})?$/.test(yushangRaw)?yushangRaw.replace(/:\d+$/,''):'';
}
function yushangArticleUrl(yushangValue){
  if(typeof yushangValue!=='string'||yushangValue.length>3000)return '';
  try{
    const yushangUrl=new URL(yushangValue);
    if(!['http:','https:'].includes(yushangUrl.protocol)||yushangUrl.username||yushangUrl.password)return '';
    if(!yushangUrl.hash.startsWith('#/'))yushangUrl.hash='';
    for(const yushangParam of yushangUrl.searchParams.keys())if(yushangParam.length>100)return '';
    for(const yushangParam of [...yushangUrl.searchParams.keys()]){
      if(/^(?:utm_.+|gclid|fbclid|api[-_]?key|access[-_]?token|token|key|signature|auth)$/i.test(yushangParam))yushangUrl.searchParams.delete(yushangParam);
    }
    if(yushangUrl.pathname==='/'&&!yushangUrl.search&&!yushangUrl.hash)return '';
    yushangUrl.searchParams.sort();
    return yushangUrl.href;
  }catch{return '';}
}
function yushangAliases(yushangItem){
  const yushangOrigin=yushangId(yushangItem.yushangOriginId),yushangBase=yushangId(yushangItem.id);
  const yushangStory=yushangId(yushangItem.storyId),yushangUrl=yushangArticleUrl(yushangItem.url);
  return [...new Set([yushangStory&&'s:'+yushangFingerprint(yushangStory),yushangBase&&'n:'+yushangFingerprint(yushangBase),
    yushangOrigin&&'n:'+yushangFingerprint(yushangOrigin),yushangUrl&&'u:'+yushangFingerprint(yushangUrl)].filter(Boolean))];
}
function yushangClasses(yushangItem){
  const yushangResult=new Map();
  for(const [yushangClass,yushangIsTheme] of [...[...yushangList(yushangItem.sectors),...yushangList(yushangItem.sectorCodes),yushangItem.sec].map(yushangValue=>[yushangValue,false]),
    ...yushangList(yushangItem.themes).map(yushangValue=>[yushangValue,true])].slice(0,48)){
    if(typeof yushangClass!=='string'||!/^[\p{L}\p{N} ._+&-]{1,32}$/u.test(yushangClass))continue;
    const yushangKey=yushangClass.toLowerCase();
    const yushangTheme=yushangIsTheme||yushangKey.startsWith('theme.');
    const yushangDict=yushangTheme?YUSHANG_THEMES:YUSHANG_SECTORS,yushangLookup=yushangKey.replace(/^(?:theme|sector)\./,'');
    const yushangLabel=Object.hasOwn(yushangDict,yushangLookup)?yushangDict[yushangLookup]:yushangClass;
    if(yushangLabel==='行业未判定')continue;
    yushangResult.set((yushangTheme?'t:':'s:')+yushangLabel.toLowerCase().replace(/\s+/g,''),yushangLabel);
  }
  return yushangResult;
}
function yushangIssue(yushangItem,yushangCtx,yushangNow,yushangFloor,yushangMin){
  if(!yushangItem||yushangItem.sim||yushangItem.simulated||yushangItem.stale||yushangItem.invalid||yushangItem.pending||
    !['classified','unclassified'].includes(yushangItem.classificationStatus)||yushangItem.yushangAi?.contentType==='non_finance'||
    (Number.isFinite(yushangItem.rel)&&yushangItem.rel<0.25)||yushangItem.yushangHasImportance===false)return null;
  const yushangTime=yushangAt(yushangItem.time),yushangImportance=yushangItem.importance??yushangItem.imp;
  if(!(yushangTime>yushangFloor&&yushangTime<=yushangNow)||!Number.isInteger(yushangImportance)||yushangImportance<yushangMin||yushangImportance>5)return null;
  if(Number.isFinite(yushangItem.yushangAnnotationAt)&&yushangItem.yushangAnnotationAt>yushangNow)return null;
  try{if(yushangCtx.staleByUrl?.(yushangItem))return null;}catch{return null;}
  const yushangIds=yushangAliases(yushangItem);
  if(!yushangIds.length)return null;
  return {item:yushangItem,time:yushangTime,importance:yushangImportance,aliases:yushangIds,level:yushangCtx.prefs?.level};
}
function yushangValid(yushangCtx){
  try{return typeof yushangCtx?.owner==='string'&&!!yushangCtx.owner&&yushangCtx.owner.length<=512&&yushangCtx.valid?.()===true;}catch{return false;}
}
const yushangExtra=yushangItem=>[yushangId(yushangItem.yushangOriginId),yushangId(yushangItem.id),yushangId(yushangItem.storyId)].some(yushangValue=>yushangValue.startsWith('ysv_'));
const yushangFloor=yushangCtx=>Math.max(yushangCtx.since,Number.isFinite(yushangCtx.enabledAt)?yushangCtx.enabledAt:0);
const yushangImportanceFloor=yushangCtx=>yushangCtx.prefs?.importance===5?5:4;
const yushangMergeMs=yushangCtx=>Number.isInteger(yushangCtx.prefs?.mergeMinutes)?Math.min(240,Math.max(0,yushangCtx.prefs.mergeMinutes))*YUSHANG_MINUTE:30*YUSHANG_MINUTE;
const yushangUnique=yushangRows=>[...new Set(yushangRows)].slice(0,8);
function yushangChainNodes(yushangItem){
  return [...new Set(yushangList(yushangItem.chain).flatMap(yushangNode=>{
    if(Number.isFinite(yushangNode?.confidence)&&yushangNode.confidence<0.6)return [];
    const yushangName=typeof yushangNode==='string'?yushangNode:yushangNode?.node||yushangNode?.label||yushangNode?.title||yushangNode?.name||yushangNode?.text;
    const yushangSafe=yushangText(yushangName,32);
    return yushangSafe?[yushangSafe]:[];
  }))].slice(0,5);
}
function yushangDetails(yushangEntry){
  const {item:yushangItem,time:yushangWhen}=yushangEntry;
  const yushangSource=yushangText(yushangItem.src,48),yushangPath=yushangChainNodes(yushangItem);
  const yushangTimeLabel=new Date(yushangWhen+8*3600e3).toISOString().slice(0,16).replace('T',' ')+' 北京时间';
  const yushangSent=yushangItem.sentiment??(yushangItem.sentSrv===true?yushangItem.sent:null);
  const yushangConf=yushangItem.directionConfidence??yushangItem.yushangAi?.confidence;
  const yushangImpactLabels={positive:'偏正',negative:'偏负',neutral:'中性',mixed:'影响分化'};
  const yushangMarkets={'market.cn_equity':'A股','market.hk_equity':'港股','market.us_equity':'美股','market.macro':'宏观','market.cn_macro':'中国宏观','market.global_macro':'全球宏观','market.us_treasury':'美债','market.cn_bond':'中国债券','market.usd':'美元','market.gold':'黄金','market.oil':'原油','market.crypto':'加密资产'};
  const yushangImpacts=yushangUnique(yushangList(yushangItem.marketImpacts).flatMap(yushangEdge=>{
    if(!yushangEdge||!Object.hasOwn(yushangMarkets,yushangEdge.market_code)||!Object.hasOwn(yushangImpactLabels,yushangEdge.direction)||
      !['direct','spillover'].includes(yushangEdge.relation)||!Number.isFinite(yushangEdge.confidence)||yushangEdge.confidence<0.65||yushangEdge.confidence>1)return [];
    return [yushangMarkets[yushangEdge.market_code]+' '+yushangImpactLabels[yushangEdge.direction]];
  })).slice(0,3).join('、');
  const yushangDirection=yushangImpacts||(Number.isFinite(yushangSent)&&Math.abs(yushangSent)<=1&&Number.isFinite(yushangConf)&&yushangConf>=0.65&&yushangConf<=1?
    (yushangSent>=0.15?'偏正':yushangSent<=-0.15?'偏负':'中性'):'');
  return [yushangSource?'来源：'+yushangSource:'','发布时间：'+yushangTimeLabel,
    yushangDirection?'影响方向（标注推断）：'+yushangDirection:'',yushangPath.length>=2?'传导路径（标注推断）：'+yushangPath.join(' → '):''].filter(Boolean).join('\n');
}
function yushangVariant(yushangKind,yushangEntry,yushangCodeList=[],yushangNote=''){
  const {item:yushangItem,importance:yushangScore}=yushangEntry;
  const yushangCodesOut=yushangUnique(yushangCodeList),yushangRating='（'+yushangScore+'/5）';
  const yushangGeneric={'major':'市场重大新闻','industry':'关注行业有重要新闻','chain':'产业传导线索','intel':'自定义情报规则命中','common':'多标的关联事件'};
  if(yushangKind==='watch'){
    const yushangNotice='关注标的 '+yushangCodesOut.join('、')+' 有重要新闻'+yushangRating+'。请在桌面查看详情。';
    if(yushangEntry.level==='standard'||yushangEntry.level==='detail'){
      const yushangTitle=yushangText(yushangItem.title,100),yushangAbstract=yushangText(yushangItem.yushangAi?.summary||yushangItem.summary,180);
      if(yushangTitle)return {title:'关注标的',notice:yushangNotice,summary:yushangTitle+yushangRating,
        detail:[yushangTitle+yushangRating,yushangDetails(yushangEntry),yushangAbstract].filter(Boolean).join('\n'),codes:yushangCodesOut};
    }
    return {title:'关注标的',notice:yushangNotice,summary:yushangNotice,detail:yushangNotice,codes:yushangCodesOut};
  }
  const yushangPrivate=yushangKind==='holding'||yushangKind==='watchlist';
  const yushangTitle=yushangPrivate?'关注标的':yushangGeneric[yushangKind];
  const yushangHeading=yushangPrivate?(yushangKind==='holding'?'持仓新闻':'自选新闻'):yushangTitle;
  const yushangCodeText=yushangCodesOut.length?' · '+yushangCodesOut.join('、'):'';
  const yushangNotice=(yushangPrivate?'关注标的 '+yushangCodesOut.join('、')+' 有重要新闻':yushangTitle)+yushangRating+'。请在桌面查看详情。';
  if(yushangEntry.level!=='standard'&&yushangEntry.level!=='detail')return {title:yushangTitle,notice:yushangNotice,summary:yushangNotice,detail:yushangNotice,codes:yushangCodesOut};
  // Summary/detail are opt-in at the dispatcher, never concatenate all variants.
  const yushangHeadline=yushangText(yushangItem.title,100),yushangExcerpt=yushangText(yushangItem.yushangAi?.summary||yushangItem.summary,180);
  const yushangSummary=yushangHeading+yushangCodeText+yushangRating+(yushangNote?' · '+yushangNote:'')+(yushangHeadline?'\n'+yushangHeadline:'\n请在桌面查看详情。');
  const yushangDetail=yushangSummary+'\n'+yushangDetails(yushangEntry)+(yushangExcerpt&&yushangExcerpt!==yushangHeadline?'\n'+yushangExcerpt:'');
  return {title:yushangTitle,notice:yushangNotice,summary:yushangSummary,detail:yushangDetail,codes:yushangCodesOut};
}
function yushangClassify(yushangEntry,yushangCtx,yushangHas){
  const {item:yushangItem,importance:yushangImportance}=yushangEntry,yushangVariants={};
  const yushangNewsCodes=yushangCodes(yushangItem.tickers);
  const yushangWatch=yushangCodes(yushangCtx.watch),yushangPositions=yushangCodes(yushangCtx.positions);
  const yushangHold=[],yushangWatchHits=[];
  for(const [yushangCodeKey,yushangDisplay] of yushangWatch)if(yushangNewsCodes.has(yushangCodeKey))yushangWatchHits.push(yushangDisplay);
  for(const [yushangCodeKey,yushangDisplay] of yushangPositions)if(yushangNewsCodes.has(yushangCodeKey))yushangHold.push(yushangDisplay);
  const yushangAdd=(yushangKind,yushangCodeList=[],yushangNote='')=>{
    if(yushangHas(yushangKind))yushangVariants[yushangKind]=yushangVariant(yushangKind,yushangEntry,yushangCodeList,yushangNote);
  };
  if(yushangImportance===5)yushangAdd('major');
  if(yushangHold.length)yushangAdd('holding',yushangHold);
  if(yushangWatchHits.length)yushangAdd('watchlist',yushangWatchHits);
  if(yushangHold.length>=2)yushangAdd('common',yushangHold);
  if(yushangHold.length||yushangWatchHits.length)yushangAdd('watch',[...yushangWatchHits,...yushangHold]);
  if(!yushangHas('industry')&&!yushangHas('chain'))return yushangVariants;
  const yushangCategories=yushangClasses(yushangItem),yushangInterest=new Set();
  const yushangInterestRaw=yushangList(yushangCtx.prefs?.interests).slice(0,20);
  for(const yushangEntryRaw of yushangInterestRaw){
    for(const yushangKey of ['sector','theme']){
      const yushangValues=yushangClasses(yushangKey==='sector'?{sectors:[yushangEntryRaw]}:{themes:[yushangEntryRaw]});
      for(const yushangTag of yushangValues.keys())yushangInterest.add(yushangTag);
    }
  }
  // A mapped app sector is evidence; no new quote or sector requests here.
  for(const yushangCodeRaw of [...yushangWatch.values(),...yushangPositions.values()]){
    let yushangSector;
    try{yushangSector=yushangCtx.sectorOf?.(yushangCodeRaw);}catch{continue;}
    for(const yushangTag of yushangClasses({sectors:[yushangSector]}).keys())yushangInterest.add(yushangTag);
  }
  const yushangMatched=[...yushangCategories].filter(([yushangTag])=>yushangInterest.has(yushangTag));
  if(yushangMatched.length)yushangAdd('industry',[],yushangMatched.map(([,yushangLabel])=>yushangText(yushangLabel,32)).slice(0,3).join('、'));
  const yushangNodes=yushangChainNodes(yushangItem);
  const yushangSpill=yushangList(yushangItem.marketImpacts).some(yushangEdge=>yushangEdge?.relation==='spillover'&&
    /^market\.[a-z_]+$/.test(yushangEdge.market_code||'')&&!(Number.isFinite(yushangEdge.confidence)&&yushangEdge.confidence<0.6));
  if(yushangNodes.length>=2||(yushangNodes.length&&yushangSpill))yushangAdd('chain',[],yushangSpill?'标注显示可能跨市场传导，尚非实际结果':'标注提供产业上下游线索，尚非实际结果');
  return yushangVariants;
}

/** Pure with injected context, apart from the in-memory coalescer and one optional timestamp checkpoint. */
export function yushangCreateNewsAlerts({emit:yushangEmit,has:yushangHas,storage:yushangStorage,now:yushangNow=Date.now}){
  const yushangOpen=new Map(),yushangGroups=new Set(),yushangKnown=new Map(),yushangWaiting=new Map();
  let yushangOwner='',yushangCurrentBarrier=-Infinity,yushangEpoch=0,yushangPending=false,yushangTimer=null,yushangPulseAt=null;
  function yushangReset(){
    yushangEpoch++;yushangOwner='';yushangCurrentBarrier=-Infinity;yushangPending=false;yushangPulseAt=null;
    clearTimeout(yushangTimer);yushangTimer=null;
    yushangOpen.clear();yushangGroups.clear();yushangKnown.clear();yushangWaiting.clear();
  }
  function yushangScope(yushangCtx){
    if(!yushangValid(yushangCtx)||!Number.isFinite(yushangCtx.since)||!Number.isFinite(yushangNow()))return false;
    const yushangBarrier=yushangFloor(yushangCtx);
    if(yushangOwner!==yushangCtx.owner||yushangBarrier!==yushangCurrentBarrier){
      yushangReset();yushangOwner=yushangCtx.owner;yushangCurrentBarrier=yushangBarrier;
    }
    return true;
  }
  function yushangDispatch(yushangEvent,yushangCtx,yushangEvidence=[],yushangEvidenceFloor=-Infinity){
    const yushangGeneration=yushangEpoch,yushangBarrier=yushangFloor(yushangCtx);
    const yushangGuard=()=>yushangGeneration===yushangEpoch&&yushangCtx.owner===yushangOwner&&yushangValid(yushangCtx)&&
      yushangFloor(yushangCtx)===yushangBarrier&&yushangNow()<yushangEvent.expires&&yushangEvidence.every(yushangItem=>
        yushangIssue(yushangItem,yushangCtx,yushangNow(),yushangEvidenceFloor,yushangImportanceFloor(yushangCtx))!==null);
    if(!yushangGuard())return;
    const yushangVerify=yushangEvidence.length&&typeof yushangCtx.verifyNews==='function'?async()=>{
      try{
        // A feed pulse may cover more than one article; bound concurrent verify calls.
        for(let yushangI=0;yushangI<yushangEvidence.length;yushangI+=4){
          if(!yushangGuard()||!(await Promise.all(yushangEvidence.slice(yushangI,yushangI+4).map(yushangItem=>yushangCtx.verifyNews(yushangItem)))).every(yushangOk=>yushangOk===true))return false;
        }
        return yushangGuard();
      }catch{return false;}
    }:undefined;
    try{void yushangEmit({...yushangEvent,guard:yushangGuard,...(yushangVerify?{verify:yushangVerify}:{})})?.catch?.(()=>{});}catch{}
  }
  function yushangRemember(yushangEntry){
    const yushangItem=yushangEntry.item;
    for(const yushangIdValue of [yushangItem.id,yushangItem.yushangOriginId].map(yushangId).filter(Boolean)){
      // Hit IDs are from the primary feed only; the winning annotation may be from an extra service.
      if(!yushangExtra(yushangItem)&&!yushangIdValue.startsWith('ysv_'))yushangKnown.set(yushangFingerprint(yushangIdValue),yushangEntry);
    }
  }
  function yushangDrop(yushangGroup){
    yushangGroups.delete(yushangGroup);
    for(const yushangAlias of yushangGroup.aliases)if(yushangOpen.get(yushangAlias)===yushangGroup)yushangOpen.delete(yushangAlias);
  }
  function yushangPrune(yushangClock){
    for(const yushangGroup of yushangGroups)if(yushangClock>yushangGroup.until)yushangDrop(yushangGroup);
    for(const [yushangKey,yushangEntry] of yushangKnown)if(yushangClock-yushangEntry.time>YUSHANG_FRESH)yushangKnown.delete(yushangKey);
    for(const [yushangKey,yushangEntry] of yushangWaiting)if(yushangClock-yushangEntry.at>YUSHANG_FRESH)yushangWaiting.delete(yushangKey);
    for(const [yushangMap,yushangCap] of [[yushangKnown,4000],[yushangWaiting,512]])while(yushangMap.size>yushangCap)yushangMap.delete(yushangMap.keys().next().value);
    while(yushangGroups.size>4000)yushangDrop(yushangGroups.values().next().value);
  }
  const yushangConfirmed=yushangItem=>yushangItem.yushangAi?.certainty==='confirmed';
  function yushangQueue(yushangEntry,yushangVariants,yushangCtx,yushangHasRule=false){
    const yushangTickers=yushangCodes(yushangEntry.item.tickers);
    const yushangHeld=yushangHas('common')?[...yushangCodes(yushangCtx.positions)].filter(([yushangKey])=>yushangTickers.has(yushangKey)):[];
    if(!Object.keys(yushangVariants).length&&!yushangHeld.length)return;
    const yushangClock=yushangNow(),yushangKey=yushangEntry.aliases[0];
    const yushangMatches=[...new Set(yushangEntry.aliases.map(yushangAlias=>yushangOpen.get(yushangAlias)).filter(Boolean))];
    const yushangSameBarrier=yushangGroup=>yushangGroup.floor===yushangFloor(yushangCtx);
    let yushangGroup=yushangMatches.find(yushangSameBarrier);
    if(!yushangGroup){
      yushangGroup={key:yushangKey,aliases:new Set(),ctx:yushangCtx,floor:yushangFloor(yushangCtx),sent:new Map(),pending:new Map(),holds:new Map(),
        until:yushangEntry.time+Math.max(YUSHANG_FRESH,yushangMergeMs(yushangCtx)),due:yushangClock,hasRule:false};
      yushangGroups.add(yushangGroup);
      if(!yushangHasRule&&!yushangExtra(yushangEntry.item)&&yushangHas('intel'))yushangGroup.due=Math.min(yushangClock+YUSHANG_RULE_GRACE,yushangEntry.time+YUSHANG_FRESH-1000);
    }
    for(const yushangOther of yushangMatches){
      if(yushangOther===yushangGroup||!yushangSameBarrier(yushangOther))continue;
      for(const [yushangKind,yushangPrior] of yushangOther.sent)if(!yushangGroup.sent.has(yushangKind)||yushangGroup.sent.get(yushangKind).at<yushangPrior.at)yushangGroup.sent.set(yushangKind,yushangPrior);
      for(const [yushangKind,yushangPrior] of yushangOther.pending)if(!yushangGroup.pending.has(yushangKind))yushangGroup.pending.set(yushangKind,yushangPrior);
      for(const [yushangCodeKey,yushangPrior] of yushangOther.holds)if(!yushangGroup.holds.has(yushangCodeKey))yushangGroup.holds.set(yushangCodeKey,yushangPrior);
      for(const yushangAlias of yushangOther.aliases)yushangGroup.aliases.add(yushangAlias);
      yushangGroup.due=Math.min(yushangGroup.due,yushangOther.due);
      yushangGroup.hasRule||=yushangOther.hasRule;
      yushangDrop(yushangOther);
    }
    for(const yushangAlias of yushangEntry.aliases)yushangGroup.aliases.add(yushangAlias);
    for(const yushangAlias of yushangGroup.aliases)yushangOpen.set(yushangAlias,yushangGroup);
    yushangGroup.until=Math.max(yushangGroup.until,yushangEntry.time+Math.max(YUSHANG_FRESH,yushangMergeMs(yushangCtx)));
    yushangGroup.ctx=yushangCtx;
    if(yushangHasRule){
      const yushangFirstRule=!yushangGroup.hasRule;
      yushangGroup.hasRule=true;
      if(!yushangEntry.item.yushangFromRule)yushangGroup.due=yushangClock;
      else if(yushangFirstRule&&!yushangGroup.sent.size&&!yushangGroup.pending.size&&YUSHANG_KINDS.some(yushangKind=>yushangKind!=='intel'&&yushangHas(yushangKind)))
        yushangGroup.due=Math.min(yushangClock+YUSHANG_ARTICLE_GRACE,yushangEntry.time+YUSHANG_FRESH-1000);
    }else if(yushangGroup.hasRule){
      yushangGroup.due=yushangClock;
      const yushangPendingRule=yushangGroup.pending.get('intel');
      if(yushangPendingRule?.entry.item.yushangFromRule&&yushangId(yushangPendingRule.entry.item.id)===yushangId(yushangEntry.item.id)){
        yushangGroup.pending.set('intel',{...yushangPendingRule,entry:yushangEntry,
          variant:yushangVariant('intel',yushangEntry,yushangPendingRule.variant.codes),refs:[yushangEntry.item]});
      }
    }
    for(const [yushangHeldKey,yushangHeldCode] of yushangHeld)yushangGroup.holds.set(yushangHeldKey,{entry:yushangEntry,code:yushangHeldCode});
    const yushangCurrentHeld=yushangCodes(yushangCtx.positions);
    const yushangMatchedHeld=[...yushangGroup.holds].flatMap(([yushangHeldKey,yushangPrior])=>
      yushangCurrentHeld.has(yushangHeldKey)&&yushangCodes(yushangPrior.entry.item.tickers).has(yushangHeldKey)&&
      yushangIssue(yushangPrior.entry.item,yushangCtx,yushangClock,Math.max(yushangGroup.floor,yushangClock-YUSHANG_FRESH),yushangImportanceFloor(yushangCtx))?[yushangPrior]:[]).slice(0,8);
    if(yushangHeld.length&&yushangMatchedHeld.length>=2)yushangVariants.common=yushangVariant('common',yushangEntry,yushangMatchedHeld.map(yushangRow=>yushangRow.code));
    const yushangCert=yushangConfirmed(yushangEntry.item);
    for(const [yushangKind,yushangValue] of Object.entries(yushangVariants)){
      const yushangSent=yushangGroup.sent.get(yushangKind);
      const yushangUpgrade=!!yushangSent&&yushangKind!=='watch'&&yushangKind!=='intel'&&
        ((!yushangSent.confirmed&&yushangCert)||(yushangEntry.importance===5&&yushangSent.importance<5))&&
        Math.max(yushangEntry.time,yushangEntry.item.yushangAnnotationAt||0)>yushangSent.at;
      if(yushangSent&&!yushangUpgrade)continue;
      const yushangPrior=yushangGroup.pending.get(yushangKind);
      if(yushangPrior&&yushangPrior.entry.importance>yushangEntry.importance&&!yushangCert)continue;
      const yushangCanCombine=yushangPrior&&(yushangKind!=='common'||yushangPrior.entry.item.id===yushangEntry.item.id);
      const yushangMergedCodes=yushangUnique([...yushangValue.codes,...(yushangCanCombine?yushangPrior.variant.codes:[])]);
      const yushangMerged=yushangMergedCodes.length!==yushangValue.codes.length?yushangVariant(yushangKind,yushangEntry,yushangMergedCodes):yushangValue;
      const yushangRefs=yushangKind==='common'?[...new Set(yushangMatchedHeld.map(yushangRow=>yushangRow.entry.item))]:
        yushangCanCombine&&yushangMerged!==yushangValue?[yushangEntry.item,...yushangPrior.refs].slice(0,8):[yushangEntry.item];
      yushangGroup.pending.set(yushangKind,{entry:yushangEntry,variant:yushangMerged,refs:yushangRefs,confirmed:yushangCert,upgrade:yushangUpgrade});
    }
    yushangSchedule();
  }
  function yushangSchedule(){
    if(yushangPending)return;
    yushangPending=true;
    const yushangGeneration=yushangEpoch;
    queueMicrotask(()=>{
      if(yushangGeneration!==yushangEpoch)return;
      yushangPending=false;yushangFlush();
    });
  }
  function yushangFlush(){
    clearTimeout(yushangTimer);yushangTimer=null;
    const yushangClock=yushangNow();let yushangNext=Infinity;
    yushangPrune(yushangClock);
    for(const yushangGroup of yushangGroups){
      if(!yushangGroup.pending.size)continue;
      const yushangCtx=yushangGroup.ctx;
      if(!yushangValid(yushangCtx)||yushangFloor(yushangCtx)!==yushangGroup.floor){yushangGroup.pending.clear();continue;}
      if(yushangGroup.due>yushangClock){yushangNext=Math.min(yushangNext,yushangGroup.due);continue;}
      const yushangEntries=YUSHANG_KINDS.flatMap(yushangKind=>{
        const yushangRow=yushangGroup.pending.get(yushangKind);
        if(!yushangRow||!yushangHas(yushangKind)||yushangGroup.sent.has(yushangKind)&&!yushangRow.upgrade)return [];
        return yushangRow.refs.every(yushangRef=>yushangIssue(yushangRef,yushangCtx,yushangClock,Math.max(yushangGroup.floor,yushangClock-YUSHANG_FRESH),yushangImportanceFloor(yushangCtx)))?[[yushangKind,yushangRow]]:[];
      });
      yushangGroup.pending.clear();
      if(!yushangEntries.length)continue;
      const yushangKinds=yushangEntries.map(([yushangKind])=>yushangKind), yushangKind=yushangKinds[0];
      const yushangVariants=Object.fromEntries(yushangEntries.map(([yushangName,yushangRow])=>[yushangName,yushangRow.variant]));
      // Generic fields are a safe fallback, never the union of private variants.
      const yushangDefault=yushangKinds.length===1?yushangVariants[yushangKind]:yushangVariants.major||
        {title:'Antitone 情报提醒',notice:'有新的情报提醒，请在桌面查看详情。'};
      const yushangEvidence=[...new Set(yushangEntries.flatMap(([,yushangRow])=>yushangRow.refs))];
      const yushangExpires=Math.min(...yushangEvidence.map(yushangRef=>yushangAt(yushangRef.time)+YUSHANG_FRESH));
      const yushangProgress=yushangGroup.sent.size?':update:'+yushangFingerprint(yushangEntries.map(([yushangName,yushangRow])=>
        [yushangName,yushangRow.entry.importance,yushangRow.confirmed?'confirmed':'open'].join(':')).join('|')):'';
      for(const [yushangName,yushangRow] of yushangEntries)yushangGroup.sent.set(yushangName,{at:yushangClock,confirmed:yushangRow.confirmed,importance:yushangRow.entry.importance});
      yushangDispatch({...yushangDefault,kind:yushangKind,kinds:yushangKinds,key:'news:'+yushangGroup.key+yushangProgress,at:yushangClock,
        expires:yushangExpires,variants:yushangVariants},yushangCtx,yushangEvidence,yushangGroup.floor);
    }
    if(Number.isFinite(yushangNext)){
      yushangTimer=setTimeout(yushangFlush,Math.max(1,yushangNext-yushangClock));
      yushangTimer?.unref?.();
    }
  }

  function yushangApplyHit(yushangHint,yushangEntry,yushangCtx){
    const yushangClock=yushangNow(), yushangMin=yushangImportanceFloor(yushangCtx);
    if(yushangHint.at<=yushangFloor(yushangCtx)||yushangHint.at>yushangClock||yushangClock-yushangHint.at>=YUSHANG_FRESH)return;
    const yushangChecked=yushangIssue(yushangEntry.item,yushangCtx,yushangClock,Math.max(yushangFloor(yushangCtx),yushangClock-YUSHANG_FRESH),yushangMin);
    if(!yushangChecked||yushangExtra(yushangEntry.item))return;
    if(yushangHint.published!==yushangChecked.time)return;
    const yushangTicker=yushangHint.code;
    const yushangVariants=yushangEntry.item.yushangFromRule?{}:yushangClassify(yushangChecked,yushangCtx,yushangHas);
    yushangVariants.intel=yushangVariant('intel',yushangChecked,yushangTicker?[yushangTicker]:[]);
    yushangQueue(yushangChecked,yushangVariants,yushangCtx,true);
  }
  function yushangNews(yushangItem,yushangCtx){
    if(!yushangScope(yushangCtx))return;
    const yushangClock=yushangNow();
    const yushangEntry=yushangIssue(yushangItem,yushangCtx,yushangClock,Math.max(yushangFloor(yushangCtx),yushangClock-YUSHANG_FRESH),yushangImportanceFloor(yushangCtx));
    if(!yushangEntry)return;
    yushangRemember(yushangEntry);
    yushangQueue(yushangEntry,yushangClassify(yushangEntry,yushangCtx,yushangHas),yushangCtx);
    yushangResolveHits(yushangCtx);
  }
  function yushangResolveHits(yushangCtx){
    if(!yushangHas('intel')){yushangWaiting.clear();return;}
    for(const [yushangKey,yushangHint] of yushangWaiting){
      const yushangEntry=yushangKnown.get(yushangHint.id);
      if(yushangEntry){yushangWaiting.delete(yushangKey);yushangApplyHit(yushangHint,yushangEntry,yushangCtx);}
    }
  }
  function yushangHit(yushangRaw,yushangCtx){
    if(!yushangScope(yushangCtx)||!yushangHas('intel')||!yushangRaw||yushangRaw.sim||yushangRaw.simulated||yushangRaw.invalid||yushangRaw.stale||
      yushangRaw.pending_annotation||['unannotated','non_finance'].includes(yushangRaw.classification_status))return;
    const yushangIdValue=yushangId(yushangRaw.news_id??yushangRaw.event_id??yushangRaw.news?.id);
    const yushangTime=yushangAt(yushangRaw.triggered_at),yushangPublished=yushangAt(yushangRaw.published_at),yushangClock=yushangNow();
    const yushangMin=yushangImportanceFloor(yushangCtx),yushangMinTime=Math.max(yushangFloor(yushangCtx),yushangClock-YUSHANG_FRESH);
    if(!yushangIdValue||yushangIdValue.startsWith('ysv_')||!(yushangTime>yushangMinTime&&yushangTime<=yushangClock)||
      !(yushangPublished>yushangMinTime&&yushangPublished<=yushangTime)||!Number.isInteger(yushangRaw.importance)||yushangRaw.importance<yushangMin||yushangRaw.importance>5)return;
    const yushangHint={at:yushangTime,published:yushangPublished,id:yushangFingerprint(yushangIdValue),code:yushangCode(yushangRaw.ticker)};
    const yushangKnownEntry=yushangKnown.get(yushangHint.id);
    if(yushangKnownEntry){yushangApplyHit(yushangHint,yushangKnownEntry,yushangCtx);return;}
    let yushangFound;
    try{yushangFound=yushangCtx.findNews?.(yushangIdValue);}catch{return;}
    if(yushangFound){
      const yushangChecked=yushangId(yushangFound.id)===yushangIdValue&&yushangIssue(yushangFound,yushangCtx,yushangClock,yushangMinTime,yushangMin);
      if(yushangChecked){yushangApplyHit(yushangHint,yushangChecked,yushangCtx);return;}
    }else if(typeof yushangCtx.verifyNews==='function'){
      // Current /v1/signals/rules/hits snapshots are derived from the collector's
      // enriched article: pending → null importance; non-finance → <=2; low relevance → <=3.
      // Its native wire uses event_id and excludes classification_status. A standalone
      // hit can use that vetted score plus a live same-ID access check, but ONLY for intel.
      const yushangSource=yushangRaw.source;
      const yushangRuleItem={id:yushangIdValue,storyId:yushangId(yushangRaw.story_id),time:yushangPublished,
        url:yushangSource?.url,src:yushangSource?.name,title:yushangRaw.title,classificationStatus:'unclassified',
        importance:yushangRaw.importance,sentiment:yushangRaw.sentiment,directionConfidence:yushangRaw.confidence,yushangFromRule:true};
      const yushangSourceEvidence=(typeof yushangSource?.name==='string'&&yushangSource.name.trim())||yushangArticleUrl(yushangSource?.url);
      const yushangWireShape=!!yushangId(yushangRaw.event_id)&&yushangId(yushangRaw.event_id)===yushangIdValue&&
        (typeof yushangRaw.rule_id==='string'||Number.isSafeInteger(yushangRaw.rule_id))&&typeof yushangRaw.title==='string'&&yushangRaw.title.trim()&&yushangSourceEvidence;
      const yushangChecked=yushangWireShape&&yushangIssue(yushangRuleItem,yushangCtx,yushangClock,yushangMinTime,yushangMin);
      if(yushangChecked){yushangApplyHit(yushangHint,yushangChecked,yushangCtx);return;}
    }
    yushangWaiting.set(yushangHint.id+':'+yushangFingerprint(yushangHint.code),yushangHint);
    yushangPrune(yushangClock);
  }

  function yushangOffline(yushangItems,yushangCtx,yushangClock){
    const yushangOwnerKey=yushangFingerprint(yushangCtx.owner),yushangEligible=yushangCtx.prefs?.offline===true&&yushangHas('offline');
    try{
      const yushangOld=JSON.parse(yushangStorage?.getItem(YUSHANG_ONLINE_STORE)||'null');
      if(!yushangEligible||!Number.isFinite(yushangCtx.enabledAt)||yushangCtx.enabledAt>yushangClock){
        if(yushangOld)yushangStorage?.setItem(YUSHANG_ONLINE_STORE,'null');
        return;
      }
      // Only a successful, valid feed pulse records a previously enabled online moment.
      // Use a single owner record: A → B → A never resurrects the first A checkpoint.
      if(yushangOld?.owner===yushangOwnerKey&&yushangOld.since===yushangCtx.since&&yushangOld.enabledAt===yushangCtx.enabledAt&&
        yushangClock>=yushangOld.at&&yushangClock-yushangOld.at<YUSHANG_MINUTE)return;
      yushangStorage?.setItem(YUSHANG_ONLINE_STORE,JSON.stringify({owner:yushangOwnerKey,at:yushangClock,since:yushangCtx.since,enabledAt:yushangCtx.enabledAt}));
      if(yushangOld?.owner!==yushangOwnerKey||yushangOld.enabledAt!==yushangCtx.enabledAt||!Number.isFinite(yushangOld.at)||
        yushangOld.at<yushangCtx.enabledAt||yushangOld.at>=yushangCtx.since||yushangOld.since===yushangCtx.since||
        yushangCtx.since>yushangClock||yushangCtx.since-yushangOld.at<YUSHANG_MINUTE)return;
      const yushangEvidence=[],yushangSeen=new Set();
      const yushangGapFrom=Math.max(yushangOld.at,yushangCtx.enabledAt,yushangClock-YUSHANG_OFFLINE_LIMIT);
      const yushangCap=12;
      for(const yushangItem of yushangItems){
        if(yushangAt(yushangItem?.time)>yushangCtx.since||yushangExtra(yushangItem||{}))continue;
        const yushangEntry=yushangIssue(yushangItem,yushangCtx,yushangClock,yushangGapFrom,yushangImportanceFloor(yushangCtx));
        if(!yushangEntry)continue;
        const yushangDuplicate=yushangEntry.aliases.some(yushangAlt=>yushangSeen.has(yushangAlt));
        for(const yushangAlt of yushangEntry.aliases)yushangSeen.add(yushangAlt);
        if(!yushangDuplicate)yushangEvidence.push(yushangItem);
        if(yushangEvidence.length>yushangCap)break;
      }
      if(!yushangEvidence.length)return;
      const yushangCount=yushangEvidence.length>yushangCap?`${yushangCap}+`:String(yushangEvidence.length);
      const yushangTitle='离线情报摘要',yushangNotice=`离线期间有 ${yushangCount} 条重要财经事件。请在桌面查看详情。`;
      yushangDispatch({kind:'offline',key:'news-offline:'+yushangOld.at+':'+yushangCtx.since,at:yushangClock,expires:yushangClock+YUSHANG_FRESH,
        title:yushangTitle,notice:yushangNotice,
        summary:yushangNotice+'\n'+yushangEvidence.slice(0,3).map(yushangIt=>yushangText(yushangIt.title,70)).filter(Boolean).join('\n'),
        detail:yushangNotice+'\n'+yushangEvidence.slice(0,5).map(yushangIt=>yushangText(yushangIt.title,85)).filter(Boolean).join('\n')},yushangCtx,yushangEvidence,yushangGapFrom);
    }catch{}
  }
  function yushangSector(yushangItems,yushangCtx,yushangClock){
    if(!yushangHas('sector'))return;
    const yushangPeriod=15*YUSHANG_MINUTE,yushangPrev=new Map(),yushangCur=new Map();
    for(const yushangItem of yushangItems){
      const yushangEntry=yushangIssue(yushangItem,yushangCtx,yushangClock,yushangClock-2*yushangPeriod,yushangImportanceFloor(yushangCtx));
      if(!yushangEntry)continue;
      const yushangCurrent=yushangEntry.time>yushangClock-yushangPeriod;
      if(yushangCurrent&&yushangEntry.time<=yushangFloor(yushangCtx))continue;
      for(const [yushangTag,yushangLabel] of yushangClasses(yushangItem)){
        const yushangBucket=yushangCurrent?yushangCur:yushangPrev;
        if(!yushangBucket.has(yushangTag))yushangBucket.set(yushangTag,{label:yushangLabel,seen:new Set(),entries:[]});
        const yushangSeries=yushangBucket.get(yushangTag),yushangDup=yushangEntry.aliases.some(yushangAlias=>yushangSeries.seen.has(yushangAlias));
        for(const yushangAlias of yushangEntry.aliases)yushangSeries.seen.add(yushangAlias);
        if(!yushangDup&&yushangSeries.entries.length<6)yushangSeries.entries.push(yushangEntry);
      }
    }
    function yushangAverage(yushangEntries){
      const yushangValues=yushangEntries.map(({item:yushangItem})=>yushangItem.sentiment??(yushangItem.sentSrv===true?yushangItem.sent:null))
        .filter(yushangValue=>Number.isFinite(yushangValue)&&Math.abs(yushangValue)<=1);
      return yushangValues.length>=3?yushangValues.reduce((yushangSum,yushangValue)=>yushangSum+yushangValue,0)/yushangValues.length:null;
    }
    const yushangChanges=[];
    for(const [yushangTag,yushangSeries] of yushangCur){
      const yushangBefore=yushangPrev.get(yushangTag),yushangEntries=yushangSeries.entries.filter(yushangEntry=>!yushangEntry.aliases.some(yushangAlias=>yushangBefore?.seen.has(yushangAlias)));
      const yushangPrior=yushangBefore?.entries||[],yushangN=yushangEntries.length,yushangB=yushangPrior.length;
      if(yushangN<3||!yushangEntries.some(yushangRow=>yushangRow.time>Math.max(yushangFloor(yushangCtx),yushangClock-YUSHANG_FRESH)))continue;
      const yushangNewMean=yushangAverage(yushangEntries),yushangOldMean=yushangAverage(yushangPrior);
      const yushangSwing=yushangNewMean!=null&&yushangOldMean!=null&&Math.abs(yushangNewMean-yushangOldMean)>=0.45;
      const yushangHeat=yushangN-yushangB>=3&&yushangN>=yushangB*2;
      if(yushangHeat||yushangSwing)yushangChanges.push({tag:yushangTag,label:yushangSeries.label,entries:yushangEntries,prior:yushangPrior,
        heat:yushangHeat,swing:yushangSwing?(yushangNewMean>yushangOldMean?'偏正':'偏负'):''});
    }
    // One public pulse per configured window; include only the evidence that contributes to the selected changes.
    const yushangWindow=Math.max(yushangPeriod,yushangMergeMs(yushangCtx)),yushangBucket=Math.floor(yushangClock/yushangWindow);
    if(!yushangChanges.length||yushangPulseAt!=null&&yushangClock-yushangPulseAt<yushangWindow)return;
    const yushangSelected=yushangChanges.sort((yushangA,yushangB)=>yushangB.entries.length-yushangA.entries.length||yushangA.tag.localeCompare(yushangB.tag)).slice(0,3);
    const yushangEvidence=[...new Set(yushangSelected.flatMap(yushangRow=>[...yushangRow.entries,...yushangRow.prior].map(yushangEntry=>yushangEntry.item)))];
    const yushangTitle='行业与题材动态';
    const yushangDetails=yushangSelected.map(yushangRow=>yushangText(yushangRow.label,32)+' · '+[yushangRow.heat?'近15分钟样本 '+yushangRow.entries.length+' 起（前15分钟 '+yushangRow.prior.length+' 起）':'',yushangRow.swing?'新闻情绪转向'+yushangRow.swing:''].filter(Boolean).join('；')).join('\n');
    yushangPulseAt=yushangClock;
    yushangDispatch({kind:'sector',key:'news-sector:'+yushangBucket,at:yushangClock,expires:yushangClock+YUSHANG_FRESH,
      title:yushangTitle,notice:'行业或题材的新闻热度、情绪有变化。请在桌面查看。',summary:yushangDetails,detail:yushangDetails+'\n依据已标注财经新闻事件，不是行情涨跌或投资信号。',cooldownMs:yushangWindow},yushangCtx,yushangEvidence);
  }
  function yushangPulse(yushangItems,yushangCtx){
    if(!Array.isArray(yushangItems)||!yushangScope(yushangCtx))return;
    const yushangClock=yushangNow();
    if(yushangCtx.since>yushangClock)return;
    for(const yushangItem of yushangItems){
      const yushangEntry=yushangIssue(yushangItem,yushangCtx,yushangClock,Math.max(yushangFloor(yushangCtx),yushangClock-YUSHANG_FRESH),yushangImportanceFloor(yushangCtx));
      if(yushangEntry)yushangRemember(yushangEntry);
    }
    yushangPrune(yushangClock);
    // Pulse never calls news() for historical rows; pending rule hits and aggregates have separate gates.
    yushangResolveHits(yushangCtx);yushangSchedule();
    yushangOffline(yushangItems,yushangCtx,yushangClock);
    yushangSector(yushangItems,yushangCtx,yushangClock);
  }
  return {news:yushangNews,hit:yushangHit,pulse:yushangPulse,reset:yushangReset};
}
