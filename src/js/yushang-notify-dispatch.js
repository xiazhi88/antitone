// Desktop notifications only. Native transport owns retries and must call active()/verify()
// before every attempt. This module never resolves a webhook or calls a network API.
const YUSHANG_NOTIFY_PLATFORMS=['wecom','feishu','dingtalk'];
const YUSHANG_NOTIFY_NAMES={watch:'自选／持仓新闻',price:'价格／涨跌幅预警',research:'研报完成',briefing:'手动简报',flash:'盘中快评',
  pre:'盘前早报',midday:'午间复盘',post:'盘后复盘晚报',close:'盘后行情',major:'重大情报',sector:'题材异动',calendar:'重要日历',
  holding:'持仓情报',watchlist:'自选情报',industry:'行业关注',chain:'传导链',intel:'情报提醒',pct:'涨跌幅预警',tp:'止盈提醒',sl:'止损提醒',
  move:'行情异动',limit:'涨跌停提醒',common:'多持仓关联事件',weight:'集中度提醒',dayloss:'日内亏损提醒',drawdown:'日内回撤提醒',taskfail:'任务失败',offline:'离线情报摘要'};
const YUSHANG_NOTIFY_PUBLIC_REPORTS=new Set(['pre','midday','post']);
const YUSHANG_NOTIFY_MATCH_NAMES={holding:'持仓',watchlist:'自选',watch:'自选／持仓',major:'重大情报',industry:'行业',chain:'传导链'};
const YUSHANG_NOTIFY_PRIVATE_KINDS=new Set(['holding','price','pct','tp','sl','move','limit','common','weight','dayloss','drawdown']);
const YUSHANG_NOTIFY_PRIVATE={cost:'持仓成本',shares:'持仓数量',pnl:'持仓盈亏',account:'账户金额'};
const YUSHANG_NOTIFY_LEGACY=['watch','briefing','flash'];
const YUSHANG_NOTIFY_SAVED='__pulse_selfhosted_saved_webhook__';
const YUSHANG_NOTIFY_LEDGER='yushang_personal_notify_dispatch_v2';
// A conservative platform interval between new messages; transport owns retry pacing.
const YUSHANG_NOTIFY_LIMIT=1800,YUSHANG_NOTIFY_MAX_PARTS=8,YUSHANG_NOTIFY_GAP=3200;
const YUSHANG_NOTIFY_MAX_ROWS=4096,YUSHANG_NOTIFY_MAX_QUEUE=64;
const YUSHANG_NOTIFY_CLOCK=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const YUSHANG_NOTIFY_OPAQUE=/^[a-zA-Z0-9_-]{1,128}$/;
const YUSHANG_NOTIFY_HASH=/^[0-9a-f]{64}$/;
const YUSHANG_NOTIFY_CODE=/^[0-9A-Za-z][0-9A-Za-z._-]{0,15}$/;
const YUSHANG_NOTIFY_AMOUNT=/^(?:[+-]?[¥￥$€]?|[¥￥$€][+-]?)(?:\d{1,16}|\d{1,3}(?:,\d{3}){1,5})(?:\.\d{1,8})?\s*(?:万亿|万|亿)?(?:元(?:\/股)?|人民币|港元|美元|CNY|HKD|USD|股|手|份|%|％)?$/u;
const yushangNotifyKind=yushangKind=>typeof yushangKind==='string'&&Object.hasOwn(YUSHANG_NOTIFY_NAMES,yushangKind);
const yushangNotifyOwn=(yushangValue,yushangKey)=>yushangValue!=null&&Object.hasOwn(yushangValue,yushangKey)?yushangValue[yushangKey]:undefined;
const yushangNotifyRecord=yushangValue=>yushangValue!==null&&typeof yushangValue==='object'&&!Array.isArray(yushangValue);
const yushangNotifyEpoch=yushangValue=>Number.isSafeInteger(yushangValue)&&yushangValue>=0;

function yushangNotifyRoute(yushangSlot,yushangPrimary){
  const yushangPlatform=yushangSlot?.platform;
  if(!YUSHANG_NOTIFY_PLATFORMS.includes(yushangPlatform))return null;
  const yushangUrl=yushangPrimary?YUSHANG_NOTIFY_SAVED:`__pulse_selfhosted_saved_webhook_${yushangPlatform}__`;
  if(yushangSlot.url!==yushangUrl)return null;
  const yushangRawKinds=yushangPrimary&&!Object.hasOwn(yushangSlot,'kinds')?YUSHANG_NOTIFY_LEGACY:yushangSlot.kinds;
  const yushangKinds=new Set(Array.isArray(yushangRawKinds)?yushangRawKinds.filter(yushangNotifyKind).sort():[]);
  return {platform:yushangPlatform,url:yushangUrl,kinds:yushangKinds};
}
function yushangNotifyConfig(yushangCfg){
  if(yushangCfg?.enabled!==true)return null;
  const yushangPlatform=yushangCfg.platform===undefined?'wecom':yushangCfg.platform;
  if(!YUSHANG_NOTIFY_PLATFORMS.includes(yushangPlatform))return null;
  const yushangStart=yushangNotifyOwn(yushangCfg,'start')===undefined?'00:00':yushangCfg.start;
  const yushangEnd=yushangNotifyOwn(yushangCfg,'end')===undefined?'00:00':yushangCfg.end;
  if(typeof yushangStart!=='string'||typeof yushangEnd!=='string'||!YUSHANG_NOTIFY_CLOCK.test(yushangStart)||!YUSHANG_NOTIFY_CLOCK.test(yushangEnd))return null;
  const yushangExtras=yushangCfg.yushang_routes===undefined?[]:yushangCfg.yushang_routes;
  if(!Array.isArray(yushangExtras)||yushangExtras.length>2)return null;
  const yushangPrimary=yushangNotifyRoute({...yushangCfg,platform:yushangPlatform},true);
  const yushangSeen=new Set([yushangPlatform]);
  for(const yushangExtra of yushangExtras){
    if(!YUSHANG_NOTIFY_PLATFORMS.includes(yushangExtra?.platform)||yushangSeen.has(yushangExtra.platform))return null;
    yushangSeen.add(yushangExtra.platform);
  }
  const yushangRoutes=[yushangPrimary,...YUSHANG_NOTIFY_PLATFORMS.map(yushangTarget=>
    yushangNotifyRoute(yushangExtras.find(yushangExtra=>yushangExtra.platform===yushangTarget),false))].filter(Boolean);
  const yushangPrefs=yushangCfg.yushang_prefs;
  const yushangLevel=['standard','detail'].includes(yushangPrefs?.level)?yushangPrefs.level:'minimal';
  const yushangReport=yushangLevel!=='minimal'&&['summary','full'].includes(yushangPrefs?.report)?yushangPrefs.report:'notice';
  const yushangOffline=yushangPrefs?.offline===true;
  const yushangPrivacy=Object.keys(YUSHANG_NOTIFY_PRIVATE).filter(yushangKey=>yushangNotifyOwn(yushangPrefs?.privacy,yushangKey)===true);
  const yushangAsMinute=yushangTime=>Number(yushangTime.slice(0,2))*60+Number(yushangTime.slice(3));
  return {routes:yushangRoutes,level:yushangLevel,report:yushangReport,offline:yushangOffline,privacy:yushangPrivacy,
    start:yushangAsMinute(yushangStart),end:yushangAsMinute(yushangEnd)};
}
function yushangNotifyWindow({start:yushangStart,end:yushangEnd},yushangTime){
  const yushangMinute=(Math.floor(yushangTime/60000)+480)%1440;
  return yushangStart===yushangEnd||(yushangStart<yushangEnd?yushangMinute>=yushangStart&&yushangMinute<yushangEnd:
    yushangMinute>=yushangStart||yushangMinute<yushangEnd);
}
function yushangNotifyMatch(yushangCfg,yushangRoute,yushangKind){
  const yushangKinds=yushangRoute.kinds;
  return (yushangKind!=='offline'||yushangCfg.offline)&&(yushangKinds.has(yushangKind)||
    (yushangKind==='pct'&&yushangKinds.has('price'))||(['holding','watchlist'].includes(yushangKind)&&yushangKinds.has('watch')));
}
function yushangNotifyRouteSignature(yushangCfg,yushangRoute){
  return JSON.stringify([yushangRoute.url,[...yushangRoute.kinds],yushangCfg.level,yushangCfg.report,yushangCfg.privacy,
    yushangCfg.offline,yushangCfg.start,yushangCfg.end]);
}

// The producer supplies opt-in, already scoped text (not raw records). Strip known
// address, credential, private-field and mention shapes again before formatting.
function yushangNotifyText(yushangValue,yushangLimit,yushangKeepSpace=false){
  if(typeof yushangValue!=='string'||yushangValue.length>yushangLimit)return '';
  const yushangClean=yushangValue.replace(/\r\n?/gu,'\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu,'')
    .replace(/&(?:commat|#0*64|#x0*40);|%40/giu,'@')
    .replace(/&lt;\s*\/?at\b[^\n]*?&gt;/giu,'[提及已移除]')
    .replace(/<\s*at\b[^>]*>[^<]*(?:<\s*\/\s*at\s*>)?|<\s*\/\s*at\s*>|<\s*[@＠][^>\n]*>/giu,'[提及已移除]')
    .replace(/[@＠][\s\u200d]*(?:[aａ][\u200d]*[lｌ][\u200d]*[lｌ](?![a-zａ-ｚ])|everyone\b|here\b|所[\u200d]*有[\u200d]*人|全体(?:成员)?)/giu,'[群提醒已移除]')
    .replace(/(?:\b(?:authorization|bearer|(?:x[-_ ]?)?api[-_ ]?key|(?:access|refresh)[-_ ]?token|token|secret|password|webhook|sign(?:ature)?|base[-_ ]?url|cost(?:_price)?|shares|pnl|account(?:_id|_balance|_number)?|(?:event|news|cluster|report|internal|raw)[-_ ]?id)\b|内部编号|原始编号|访问密钥|接口密钥|密钥|口令|密码|凭证|机器人地址|内网地址|内部地址|持仓成本|持仓数量|持仓股数|持仓盈亏|浮动盈亏|成本价|账户金额|账户余额|账户号码|账户号|账号)[\t ]*["']?[\t ]*[:：=][^\n]*/giu,'[敏感字段已移除]')
    .replace(/\bBearer[\t ]+[^\s,;，；]+|__pulse_selfhosted_saved_[A-Za-z0-9_]+|\b(?:sk|ntk|github_pat|gh[pousr]|xox[baprs])[-_][\w-]{8,}|\beyJ[\w-]{5,}\.[\w-]{6,}\.[\w-]{6,}/giu,'[凭证已移除]')
    .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/giu,'[标识已移除]')
    .replace(/(?:\b[a-z][a-z0-9+.-]{1,20}:\/\/|(?:^|[\s(])\/\/|\bhttps?%3a%2f%2f|\bwww\.)[^\s<>，。！？；、）】]+/giu,'[链接已移除]')
    .replace(/\b(?:qyapi\.weixin\.qq\.com|open\.feishu\.cn|oapi\.dingtalk\.com)\b[^\s<>，。！？；、）】]*|\/(?:cgi-bin\/webhook\/send|open-apis\/bot\/v2\/hook\/|robot\/send)[^\s<>，。！？；、）】]*/giu,'[机器人地址已移除]')
    .replace(/\b(?:localhost|(?:[\w-]+\.)+(?:localhost|local|internal|intranet|lan|test|invalid)|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?(?:[/?#][^\s<>，。！？；、）】]*)?|\[[\da-f:.%]+:[\da-f:.%]+\](?::\d{1,5})?(?:[/?#][^\s<>，。！？；、）】]*)?|(?<![\w:])(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?:[\da-f]{1,4}:){0,6}[\da-f]{0,4}::(?:[\da-f]{1,4}:){0,6}[\da-f]{0,4})(?![\w:])/giu,'[地址已移除]');
  return yushangKeepSpace&&yushangClean.trim()?yushangClean:yushangClean.trim();
}
function yushangNotifyChunks(yushangHeading,yushangBody,yushangFull,yushangEncoder){
  const yushangBytes=yushangText=>yushangEncoder.encode(yushangText).length;
  const yushangPrefix=yushangHeading+'\n';
  if(yushangBytes(yushangPrefix+yushangBody)<=YUSHANG_NOTIFY_LIMIT)return [yushangPrefix+yushangBody];
  if(!yushangFull)return [];
  const yushangCap=YUSHANG_NOTIFY_LIMIT-yushangBytes(`${yushangHeading}（${YUSHANG_NOTIFY_MAX_PARTS}/${YUSHANG_NOTIFY_MAX_PARTS}）\n`);
  const yushangParts=[];
  let yushangPart='',yushangLength=0;
  const yushangFlush=()=>{
    if(yushangPart)yushangParts.push(yushangPart);
    yushangPart='';yushangLength=0;
    return yushangParts.length<YUSHANG_NOTIFY_MAX_PARTS;
  };
  const yushangAppend=(yushangText,yushangSize)=>{
    if(yushangLength+yushangSize>yushangCap&&!yushangFlush())return false;
    yushangPart+=yushangText;yushangLength+=yushangSize;
    return true;
  };
  // Prefer blank-line paragraph boundaries, then line boundaries, then Unicode
  // characters for overlong lines. Keep every separator in the emitted body.
  const yushangSegmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh',{granularity:'grapheme'}):null;
  for(const [yushangParagraph] of yushangBody.matchAll(/[\s\S]+?(?:\n(?:[\t ]*\n)+|$)/gu)){
    const yushangSize=yushangBytes(yushangParagraph);
    if(yushangSize<=yushangCap){if(!yushangAppend(yushangParagraph,yushangSize))return [];continue;}
    if(!yushangFlush())return [];
    for(const [yushangLine] of yushangParagraph.matchAll(/[^\n]*\n|[^\n]+$/gu)){
      const yushangLineSize=yushangBytes(yushangLine);
      if(yushangLineSize<=yushangCap){if(!yushangAppend(yushangLine,yushangLineSize))return [];continue;}
      if(!yushangFlush())return [];
      const yushangChars=yushangSegmenter?Array.from(yushangSegmenter.segment(yushangLine),({segment:yushangChar})=>yushangChar):yushangLine;
      for(const yushangChar of yushangChars){
        const yushangCharSize=yushangBytes(yushangChar);
        if(yushangCharSize<=yushangCap){if(!yushangAppend(yushangChar,yushangCharSize))return [];}
        else for(const yushangPoint of yushangChar)if(!yushangAppend(yushangPoint,yushangBytes(yushangPoint)))return [];
      }
    }
  }
  if(yushangPart)yushangParts.push(yushangPart);
  return yushangParts.map((yushangChunk,yushangIndex)=>`${yushangHeading}（${yushangIndex+1}/${yushangParts.length}）\n${yushangChunk}`);
}
function yushangNotifyJob(yushangCfg,yushangRoute,yushangEvent,yushangKinds,yushangEncoder){
  const yushangMatches=yushangKinds.filter(yushangKind=>yushangNotifyMatch(yushangCfg,yushangRoute,yushangKind));
  if(!yushangMatches.length)return null;
  const yushangVariants=yushangEvent.variants;
  const yushangWatchKinds=['watch','holding','watchlist'];
  const yushangScopedWatch=yushangMatches.filter(yushangKind=>yushangWatchKinds.includes(yushangKind));
  const yushangAggregateWatch=yushangRoute.kinds.has('watch')&&!yushangRoute.kinds.has('holding')&&!yushangRoute.kinds.has('watchlist')&&
    yushangScopedWatch.length>0&&yushangNotifyRecord(yushangNotifyOwn(yushangVariants,'watch'));
  const yushangSelected=yushangAggregateWatch?['watch',...yushangMatches.filter(yushangKind=>yushangKind!=='watch')]:yushangMatches;
  const yushangHits=yushangMatches.length>1?'命中：'+yushangMatches.filter(yushangKind=>yushangKind!=='watch'||
    !yushangMatches.some(yushangHit=>['holding','watchlist'].includes(yushangHit)))
    .map(yushangKind=>YUSHANG_NOTIFY_MATCH_NAMES[yushangKind]??YUSHANG_NOTIFY_NAMES[yushangKind]).join('、'):'';
  for(const yushangKind of yushangSelected){
    // Never reuse an unscoped combined payload on a subset of its audience.
    const yushangPriceAlias=yushangKind==='pct'&&(yushangEvent.kind==='price'||yushangEvent.kinds?.includes('price'));
    const yushangVariant=yushangNotifyOwn(yushangVariants,yushangKind)??(yushangPriceAlias?yushangNotifyOwn(yushangVariants,'price'):undefined);
    const yushangBase=yushangVariant===undefined&&yushangMatches.length===yushangKinds.length&&
      (yushangVariants===undefined||yushangKinds.length===1);
    const yushangBody=yushangBase?yushangEvent:yushangVariant;
    if(!yushangNotifyRecord(yushangBody))continue;
    const yushangNotice=yushangNotifyText(yushangNotifyOwn(yushangBody,'notice'),1400);
    if(!yushangNotice)continue;
    const yushangLegacyWatch=yushangCfg.level==='minimal'&&((yushangKind==='watch'&&yushangAggregateWatch)||
      (['holding','watchlist'].includes(yushangKind)&&!yushangRoute.kinds.has(yushangKind)&&yushangRoute.kinds.has('watch')));
    const yushangChannelKind=yushangLegacyWatch?'watch':yushangKind;
    const yushangHeading=`【ANTITONE · ${YUSHANG_NOTIFY_NAMES[yushangChannelKind]}】`;
    const yushangPublic=YUSHANG_NOTIFY_PUBLIC_REPORTS.has(yushangKind);
    const yushangRich=yushangCfg.level!=='minimal'&&(!yushangPublic||yushangCfg.report!=='notice');
    const yushangTitle=yushangRich?yushangNotifyText(yushangNotifyOwn(yushangBody,'title'),120).replace(/\s+/gu,' '):'';
    const yushangSummary=yushangRich?yushangNotifyText(yushangNotifyOwn(yushangBody,'summary'),1700):'';
    const yushangDetail=yushangRich&&!yushangPublic&&yushangCfg.level==='detail'?yushangNotifyText(yushangNotifyOwn(yushangBody,'detail'),1700):'';
    const yushangRawCodes=yushangNotifyOwn(yushangBody,'codes');
    const yushangAvailableCodes=yushangLegacyWatch&&!yushangAggregateWatch&&yushangScopedWatch.length>1?
      yushangScopedWatch.flatMap(yushangHit=>{
        const yushangCodesForHit=yushangNotifyOwn(yushangNotifyOwn(yushangVariants,yushangHit),'codes');
        return Array.isArray(yushangCodesForHit)?yushangCodesForHit.slice(0,32):[];
      }):yushangRawCodes;
    const yushangCodes=(yushangRich||yushangLegacyWatch)&&Array.isArray(yushangAvailableCodes)?[...new Set(yushangAvailableCodes.slice(0,32)
      .filter(yushangCode=>typeof yushangCode==='string'&&YUSHANG_NOTIFY_CODE.test(yushangCode)&&
        yushangNotifyText(yushangCode,16)===yushangCode))].slice(0,yushangAggregateWatch||yushangLegacyWatch?16:8):[];
    if(yushangLegacyWatch){
      const yushangImportance=yushangNotice.match(/[（(]([45])\/5[）)]/u)?.[1];
      const yushangLegacy=yushangCodes.length?'关注标的 '+yushangCodes.join('、')+' 有重要新闻'+(yushangImportance?'（'+yushangImportance+'/5）':''):'关注标的有重要新闻';
      return {kind:yushangChannelKind,texts:[yushangHeading+'\n'+yushangLegacy+'。请在桌面查看详情。']};
    }
    const yushangPrivate=[];
    if(yushangRich&&(yushangKind===yushangEvent.kind||(yushangPriceAlias&&yushangEvent.kind==='price'))&&YUSHANG_NOTIFY_PRIVATE_KINDS.has(yushangKind)){
      for(const yushangField of yushangCfg.privacy){
        const yushangValue=yushangNotifyOwn(yushangNotifyOwn(yushangEvent,'private'),yushangField);
        if(typeof yushangValue==='string'&&yushangValue.length<=48&&YUSHANG_NOTIFY_AMOUNT.test(yushangValue))
          yushangPrivate.push(`${YUSHANG_NOTIFY_PRIVATE[yushangField]}：${yushangValue}`);
      }
    }
    let yushangFullOmitted=false;
    if(yushangPublic&&yushangKinds.length===1&&yushangCfg.report==='full'){
      const yushangRaw=yushangNotifyOwn(yushangEvent,'full');
      const yushangFull=yushangNotifyText(yushangRaw,YUSHANG_NOTIFY_LIMIT*YUSHANG_NOTIFY_MAX_PARTS,true);
      if(yushangFull){
        const yushangTexts=yushangNotifyChunks(yushangHeading,[yushangTitle,yushangFull].filter(Boolean).join('\n'),true,yushangEncoder);
        if(yushangTexts.length)return {kind:yushangKind,texts:yushangTexts};
      }
      yushangFullOmitted=typeof yushangRaw==='string'&&yushangRaw.length>0;
    }
    const yushangExtra=[yushangRich?yushangHits:'',yushangFullOmitted?'全文未分段发送，请在桌面查看。':'',
      yushangCodes.length?'相关标的：'+yushangCodes.join('、'):'',...yushangPrivate];
    // Long optional fields may fall back to a less detailed authorized field; one
    // oversized ordinary notice becomes a generic notice without event data.
    for(const yushangCandidate of [yushangDetail,yushangSummary,yushangNotice].filter(Boolean)){
      const yushangMessage=[yushangTitle,yushangCandidate,...yushangExtra].filter(Boolean).join('\n');
      if(yushangEncoder.encode(yushangHeading+'\n'+yushangMessage).length<=YUSHANG_NOTIFY_LIMIT)
        return {kind:yushangKind,texts:[yushangHeading+'\n'+yushangMessage]};
    }
    const yushangTexts=yushangNotifyChunks(yushangHeading,yushangNotice,false,yushangEncoder);
    return {kind:yushangKind,texts:yushangTexts.length?yushangTexts:[yushangHeading+'\n有一条提醒，请在桌面查看。']};
  }
  return null;
}

function yushangNotifyLedger(yushangStorage){
  const yushangRaw=yushangStorage.getItem(YUSHANG_NOTIFY_LEDGER);
  if(yushangRaw===null)return {keys:Object.create(null),next:Object.create(null)};
  if(typeof yushangRaw!=='string'||yushangRaw.length>YUSHANG_NOTIFY_MAX_ROWS*100+512)throw new Error('notify ledger invalid');
  const yushangLedger=JSON.parse(yushangRaw);
  if(!yushangNotifyRecord(yushangLedger)||Object.keys(yushangLedger).length!==2||!yushangNotifyRecord(yushangLedger.keys)||
    !yushangNotifyRecord(yushangLedger.next)||Object.keys(yushangLedger.keys).length>YUSHANG_NOTIFY_MAX_ROWS||
    !Object.entries(yushangLedger.keys).every(([yushangKey,yushangUntil])=>YUSHANG_NOTIFY_HASH.test(yushangKey)&&yushangNotifyEpoch(yushangUntil))||
    !Object.entries(yushangLedger.next).every(([yushangPlatform,yushangAt])=>YUSHANG_NOTIFY_PLATFORMS.includes(yushangPlatform)&&yushangNotifyEpoch(yushangAt)))
    throw new Error('notify ledger invalid');
  return yushangLedger;
}
function yushangNotifyResult(yushangRaw){
  return {outcome:['accepted','failed','unknown','skipped'].includes(yushangRaw?.outcome)?yushangRaw.outcome:'unknown',
    status:Number.isInteger(yushangRaw?.status)&&yushangRaw.status>=100&&yushangRaw.status<=599?yushangRaw.status:null,
    attempts:Number.isInteger(yushangRaw?.attempts)&&yushangRaw.attempts>=0&&yushangRaw.attempts<=3?yushangRaw.attempts:0};
}
const yushangNotifySkipped=()=>({outcome:'skipped',status:null,attempts:0});

export function yushangCreateDispatch({getContext:yushangGetContext,send:yushangSend,storage:yushangStorage,now:yushangNow=Date.now,record:yushangRecord}={}){
  const yushangOutstanding=new Set(),yushangDepth=new Map();
  let yushangIsolationFailed=false;
  const yushangHas=yushangKind=>{
    if(!yushangNotifyKind(yushangKind))return false;
    try{
      const yushangCfg=yushangNotifyConfig(yushangGetContext()?.cfg);
      return !!yushangCfg?.routes.some(yushangRoute=>yushangNotifyMatch(yushangCfg,yushangRoute,yushangKind));
    }catch{return false;}
  };
  function yushangEmit(yushangEvent){
    try{
      const yushangAt=yushangEvent?.at,yushangExpires=yushangEvent?.expires,yushangTime=yushangNow();
      const yushangKind=yushangEvent?.kind,yushangKey=yushangEvent?.key;
      if(yushangIsolationFailed||typeof yushangSend!=='function'||!yushangNotifyKind(yushangKind)||typeof yushangKey!=='string'||!yushangKey.trim()||yushangKey.length>512||
        !yushangNotifyEpoch(yushangTime)||!yushangNotifyEpoch(yushangAt)||!yushangNotifyEpoch(yushangExpires)||yushangTime<yushangAt||yushangTime>=yushangExpires||
        (yushangEvent.guard!==undefined&&typeof yushangEvent.guard!=='function')||(yushangEvent.verify!==undefined&&typeof yushangEvent.verify!=='function'))return null;
      const yushangContext=yushangGetContext(),yushangCfg=yushangNotifyConfig(yushangContext?.cfg);
      const yushangOwner=yushangContext?.owner,yushangVersion=yushangContext?.version;
      if(!yushangCfg||yushangContext.ready!==true||yushangContext.allowed!==true||!yushangNotifyWindow(yushangCfg,yushangTime)||
        typeof yushangOwner!=='string'||!YUSHANG_NOTIFY_OPAQUE.test(yushangOwner)||
        !(yushangNotifyEpoch(yushangVersion)||(typeof yushangVersion==='string'&&YUSHANG_NOTIFY_OPAQUE.test(yushangVersion))))return null;
      const yushangExtraKinds=yushangEvent.kinds===undefined?[]:yushangEvent.kinds;
      if(!Array.isArray(yushangExtraKinds)||yushangExtraKinds.length>Object.keys(YUSHANG_NOTIFY_NAMES).length||!yushangExtraKinds.every(yushangNotifyKind))return null;
      const yushangKinds=[...new Set([yushangKind,...yushangExtraKinds])];
      // When both are listed the event is a pct trigger, not two disclosures.
      if(yushangKinds.includes('pct')&&yushangKinds.includes('price'))yushangKinds.splice(yushangKinds.indexOf('price'),1);
      const yushangGuard=yushangEvent.guard,yushangVerify=yushangEvent.verify;
      if(yushangGuard&&yushangGuard()!==true)return null;
      const yushangCooldown=yushangNotifyEpoch(yushangEvent.cooldownMs)?yushangEvent.cooldownMs:0;
      // localStorage has no cross-window compare-and-set. Use same-origin Web Locks;
      // do not silently downgrade to an isolation scheme with race windows.
      const yushangLocks=globalThis.navigator?.locks,yushangSubtle=globalThis.crypto?.subtle;
      const yushangStore=yushangStorage===undefined?globalThis.localStorage:yushangStorage;
      if(typeof yushangSubtle?.digest!=='function'||typeof yushangLocks?.request!=='function'||
        typeof yushangStore?.getItem!=='function'||typeof yushangStore?.setItem!=='function')return null;
      const yushangEncoder=new TextEncoder();
      const yushangPlans=yushangCfg.routes.map(yushangRoute=>[yushangRoute,yushangNotifyJob(yushangCfg,yushangRoute,yushangEvent,yushangKinds,yushangEncoder)])
        .filter(([,yushangJob])=>yushangJob);
      if(!yushangPlans.length)return null;
      const yushangWork=Promise.all(yushangPlans.map(([yushangRoute,{kind:yushangRouteKind,texts:yushangTexts}])=>{
        const {platform:yushangPlatform,url:yushangUrl}=yushangRoute;
        const yushangSignature=yushangNotifyRouteSignature(yushangCfg,yushangRoute);
        const yushangActive=()=>{
          try{
            const yushangCurrent=yushangGetContext(),yushangClock=yushangNow();
            if(yushangIsolationFailed||yushangCurrent?.ready!==true||yushangCurrent.allowed!==true||yushangCurrent.owner!==yushangOwner||yushangCurrent.version!==yushangVersion||
              !yushangNotifyEpoch(yushangClock)||yushangClock<yushangAt||yushangClock>=yushangExpires)return false;
            const yushangCurrentCfg=yushangNotifyConfig(yushangCurrent.cfg);
            const yushangCurrentRoute=yushangCurrentCfg?.routes.find(yushangSlot=>yushangSlot.platform===yushangPlatform);
            return !!yushangCurrentRoute&&yushangNotifyWindow(yushangCurrentCfg,yushangClock)&&
              yushangSignature===yushangNotifyRouteSignature(yushangCurrentCfg,yushangCurrentRoute)&&(!yushangGuard||yushangGuard()===true);
          }catch{return false;}
        };
        const yushangQueued=yushangDepth.get(yushangPlatform)||0;
        if(yushangQueued>=YUSHANG_NOTIFY_MAX_QUEUE)return null;
        yushangDepth.set(yushangPlatform,yushangQueued+1);
        const yushangRun=async()=>{
          let yushangResult=yushangNotifySkipped(),yushangAttempts=0,yushangAccepted=0;
          const yushangDone=()=>({platform:yushangPlatform,kind:yushangRouteKind,...yushangResult,
            attempts:yushangAttempts,acceptedParts:yushangAccepted,parts:yushangTexts.length});
          try{
            if(!yushangActive())return yushangDone();
            const yushangHashed=await yushangSubtle.digest('SHA-256',yushangEncoder.encode(JSON.stringify([yushangOwner,yushangPlatform,yushangKey])));
            const yushangDigest=Array.from(new Uint8Array(yushangHashed),yushangByte=>yushangByte.toString(16).padStart(2,'0')).join('');
            if(!YUSHANG_NOTIFY_HASH.test(yushangDigest))throw new Error('notify digest invalid');
            if(!yushangActive())return yushangDone();
            let yushangReservedUntil=0;
            const yushangCheck=async()=>{
              try{if(!yushangActive()||(yushangVerify&&await yushangVerify()!==true)||!yushangActive())return false;}
              catch{return false;}
              try{
                return await yushangLocks.request(YUSHANG_NOTIFY_LEDGER+':ledger',async()=>{
                  if(!yushangActive())return false;
                  const yushangLedger=yushangNotifyLedger(yushangStore);
                  if(yushangLedger.keys[yushangDigest]!==yushangReservedUntil)throw new Error('notify reservation missing');
                  const yushangNext=yushangNow()+YUSHANG_NOTIFY_GAP;
                  if(!yushangNotifyEpoch(yushangNext))throw new Error('notify clock invalid');
                  if(yushangNext>yushangLedger.next[yushangPlatform]){
                    yushangLedger.next[yushangPlatform]=yushangNext;
                    const yushangSerialized=JSON.stringify(yushangLedger);
                    yushangStore.setItem(YUSHANG_NOTIFY_LEDGER,yushangSerialized);
                    if(yushangStore.getItem(YUSHANG_NOTIFY_LEDGER)!==yushangSerialized)throw new Error('notify rate gate not persisted');
                  }
                  return yushangActive();
                })&&yushangActive();
              }catch{yushangIsolationFailed=true;return false;}
            };
            for(const yushangText of yushangTexts){
              yushangResult=yushangNotifySkipped();
              for(;;){
                const yushangPermit=await yushangLocks.request(YUSHANG_NOTIFY_LEDGER+':ledger',async()=>{
                  if(!yushangActive())return null;
                  const yushangClock=yushangNow(),yushangLedger=yushangNotifyLedger(yushangStore);
                  const yushangStored=yushangLedger.keys[yushangDigest];
                  if(!yushangReservedUntil&&yushangStored>yushangClock)return {duplicate:true};
                  if(yushangReservedUntil&&yushangStored!==yushangReservedUntil)throw new Error('notify reservation missing');
                  const yushangDelay=(yushangLedger.next[yushangPlatform]||0)-yushangClock;
                  if(yushangDelay>0)return yushangDelay<=YUSHANG_NOTIFY_GAP&&yushangClock+yushangDelay<yushangExpires?{delay:yushangDelay}:null;
                  if(!yushangReservedUntil){
                    for(const [yushangHash,yushangUntil] of Object.entries(yushangLedger.keys))
                      if(yushangUntil<=yushangClock)delete yushangLedger.keys[yushangHash];
                    const yushangUntil=Math.max(yushangExpires,yushangClock+yushangCooldown);
                    if(Object.keys(yushangLedger.keys).length>=YUSHANG_NOTIFY_MAX_ROWS||!yushangNotifyEpoch(yushangUntil))return null;
                    yushangLedger.keys[yushangDigest]=yushangUntil;
                  }
                  const yushangNext=yushangClock+YUSHANG_NOTIFY_GAP;
                  if(!yushangNotifyEpoch(yushangNext))throw new Error('notify clock invalid');
                  yushangLedger.next[yushangPlatform]=yushangNext;
                  const yushangSerialized=JSON.stringify(yushangLedger);
                  yushangStore.setItem(YUSHANG_NOTIFY_LEDGER,yushangSerialized);
                  if(yushangStore.getItem(YUSHANG_NOTIFY_LEDGER)!==yushangSerialized)throw new Error('notify reservation not persisted');
                  yushangReservedUntil=yushangLedger.keys[yushangDigest];
                  return {ready:true};
                });
                if(yushangPermit?.duplicate)return null;
                if(!yushangPermit||!yushangActive())return yushangDone();
                if(yushangPermit.ready)break;
                const yushangBeforeWait=yushangNow();
                await new Promise(yushangResolve=>setTimeout(yushangResolve,yushangPermit.delay));
                if(yushangNow()<=yushangBeforeWait)return yushangDone(); // unavailable/frozen clock
              }
              try{
                yushangResult=yushangNotifyResult(await yushangSend({platform:yushangPlatform,url:yushangUrl,kind:yushangRouteKind,text:yushangText,
                  active:yushangActive,verify:yushangCheck}));
              }catch{ yushangResult={outcome:'unknown',status:null,attempts:0}; }
              yushangAttempts+=yushangResult.attempts;
              if(yushangResult.outcome!=='accepted')return yushangDone();
              yushangAccepted++;
            }
            return yushangDone();
          }catch{yushangIsolationFailed=true;return yushangDone();}
        };
        return Promise.resolve().then(()=>yushangLocks.request(YUSHANG_NOTIFY_LEDGER+':'+yushangPlatform,yushangRun))
          .catch(()=>{
            yushangIsolationFailed=true;
            return {platform:yushangPlatform,kind:yushangRouteKind,...yushangNotifySkipped(),acceptedParts:0,parts:yushangTexts.length};
          })
          .then(yushangDelivery=>{
            if(yushangDelivery){
              try{ yushangRecord?.(yushangRouteKind,yushangPlatform,{outcome:yushangDelivery.outcome,status:yushangDelivery.status,attempts:yushangDelivery.attempts,
                ...(yushangDelivery.parts>1?{parts:yushangDelivery.parts,acceptedParts:yushangDelivery.acceptedParts}:{})}); }
              catch{}
            }
            return yushangDelivery;
          }).finally(()=>{
            const yushangCount=yushangDepth.get(yushangPlatform)-1;
            if(yushangCount)yushangDepth.set(yushangPlatform,yushangCount);else yushangDepth.delete(yushangPlatform);
          });
      })).then(yushangDeliveries=>{
        const yushangRoutes=yushangDeliveries.filter(Boolean);
        if(!yushangRoutes.length)return null;
        const yushangTop=['unknown','failed','skipped','accepted'].map(yushangOutcome=>yushangRoutes.find(yushangRoute=>yushangRoute.outcome===yushangOutcome)).find(Boolean);
        return {outcome:yushangTop.outcome,status:yushangTop.status,attempts:yushangRoutes.reduce((yushangTotal,yushangRoute)=>yushangTotal+yushangRoute.attempts,0),routes:yushangRoutes};
      });
      yushangOutstanding.add(yushangWork);
      void yushangWork.then(()=>yushangOutstanding.delete(yushangWork),()=>yushangOutstanding.delete(yushangWork));
      return yushangWork;
    }catch{return null;}
  }
  return {emit:yushangEmit,has:yushangHas,drain:async()=>{
    while(yushangOutstanding.size)await Promise.allSettled([...yushangOutstanding]);
  }};
}
