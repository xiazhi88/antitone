import {yushangClosePath,yushangCloseResult} from './yushang-astock.js';

const YUSHANG_REPORTS=Object.freeze({pre:['premarket','盘前早报'],midday:['midday','午间复盘'],post:['postmarket','盘后复盘晚报'],close:[null,'盘后战报']});
const YUSHANG_REPORT_INTERVAL=120e3;
const YUSHANG_REPORT_DAY=86400e3;
const YUSHANG_REPORT_OFFSET=8*3600e3;
const YUSHANG_REPORT_HISTORY='/v1/briefing/history?limit=30';
const YUSHANG_REPORT_STORAGE='yushang_notify_reports_active_v1:';
const yushangReportEpoch=yushangValue=>Number.isSafeInteger(yushangValue)&&yushangValue>0&&yushangValue<8.64e15-YUSHANG_REPORT_DAY;
const yushangReportStart=yushangAt=>Math.floor((yushangAt+YUSHANG_REPORT_OFFSET)/YUSHANG_REPORT_DAY)*YUSHANG_REPORT_DAY-YUSHANG_REPORT_OFFSET;
const yushangReportDay=yushangAt=>new Date(yushangAt+YUSHANG_REPORT_OFFSET).toISOString().slice(0,10);
const yushangReportStatus=yushangError=>Number(yushangError?.status??/^HTTP (\d{3})\b/.exec(String(yushangError?.message||''))?.[1]);
function yushangReportStamp(yushangValue){
  const yushangMs=typeof yushangValue==='number'?(yushangValue<1e12?Math.round(yushangValue*1000):yushangValue):
    typeof yushangValue==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(yushangValue)?Date.parse(yushangValue):NaN;
  return yushangReportEpoch(yushangMs)?yushangMs:null;
}

// Outbound plain text only. Keep public prose, not model links, evidence labels or mentions.
function yushangReportPlain(yushangText){
  return yushangText.replace(/\r\n?/g,'\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,'')
    .replace(/\\([!#()*+\-<>@\[\]`_])/g,'$1')
    .replace(/!?\[([^\]\n]*)\](?:\([^\n)]*\)|\[[^\]\n]*\])/g,'$1')
    .replace(/^\s*\[[^\]\n]+\]:[^\n]*/gm,'')
    .replace(/(?:\b(?:[a-z][a-z\d+.-]*:\/\/|news:|mailto:|www\.|https?%3a%2f%2f)|\/\/)[^\s\u3000<>"'，。；、！？）】]+/gi,'')
    .replace(/(?:\b(?:api[-_ ]?key|token|secret|password|webhook|(?:news|internal|report)[-_ ]?id)\b|接口密钥|访问密钥|机器人地址)[\t ]*[：:=][^\n]*/gi,'')
    .replace(/\bBearer[\t ]+[^\s,;，；]+|__pulse_selfhosted_saved_[a-z\d_]+|\b(?:sk|ntk)[-_][a-z\d_-]{8,}/gi,'')
    .replace(/(?:\brss-[a-z\d_-]{6,}\b|\b(?:ysv_|article-)[a-z\d_-]+\b)/gi,'')
    .replace(/[【\[（(]\s*(?:[MN]\d{1,4}(?:[、,，\s]+[MN]\d{1,4})*|(?:来源|证据|参考)\s*\d+(?:[、,，\s]+\d+)*)[^\]】）)\n]*[】\]）)]/gi,'')
    .replace(/(?:来源|证据|参考)\s*\d+(?:[、,，]\s*\d+)*/g,'')
    .replace(/\b[MN]0\d{1,3}\b/g,'')
    .replace(/(?:<[^>\n]*>|&(?:commat|lt|gt|#\d+|#x[\da-f]+);|%40)/gi,'')
    .replace(/[@＠]/g,'').replace(/^(?:\s*#{1,6}\s+|\s*```[^\n]*)/gm,'')
    .replace(/[`*_~]/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
const yushangReportExcerpt=(yushangText,yushangLimit)=>{
  const yushangChars=Array.from(yushangText);
  return yushangChars.length<=yushangLimit?yushangText:yushangChars.slice(0,yushangLimit).join('').trimEnd()+'…';
};

function yushangReadPublicBrief(yushangRow,yushangKind,yushangDay,yushangNow){
  if(yushangRow?.type!==YUSHANG_REPORTS[yushangKind][0]||yushangRow.date!==yushangDay||
    typeof yushangRow.text!=='string'||yushangRow.text.length>100000||
    (yushangRow.status!=null&&!['success','completed','published'].includes(yushangRow.status))||
    (yushangRow.trigger!=null&&yushangRow.trigger!=='auto')||
    ['personal','local','manual','test','simulation'].includes(yushangRow.source)||
    ['draft','partial','evidence_only','personal','simulated','is_test','test'].some(yushangKey=>yushangRow[yushangKey]===true))return null;
  const yushangAt=yushangReportStamp(yushangRow.generated_at);
  if(yushangAt==null||yushangAt>yushangNow||yushangReportDay(yushangAt)!==yushangDay)return null;
  const yushangRaw=yushangRow.text.replace(/\r\n?/g,'\n').trim();
  const yushangLines=yushangRaw.split('\n').map(yushangLine=>yushangLine.trim());
  const yushangContent=yushangLines.filter(Boolean);
  const yushangWriter=!!yushangContent[0]?.startsWith('# ')&&/^(?:观察|新闻)截止[：:]/.test(yushangContent[1]||'');
  if(yushangContent.some(yushangLine=>/^[#>*\-\s]*(?:本期(?:未完成分析|分析未完成|仅存材料|仅保留证据)|仅(?:有|供|保留)?证据稿|未完成分析)(?:$|[。！!，,:：\s])/.test(yushangLine))||
    !yushangWriter&&yushangContent.some(yushangLine=>/^#{1,6}\s*(?:分析缺口|行情证据|报道时间线|证据清单)(?:$|[（(：:])/.test(yushangLine)))return null;
  // A heading or cutoff alone is never a finished article. Keep the cutoffs in full copies.
  const yushangBodyLines=yushangLines[0]?.startsWith('# ')?yushangLines.slice(1):yushangLines;
  const yushangBody=yushangReportPlain(yushangBodyLines.filter(yushangLine=>!/^(?:观察截止|新闻截止|行情补充观察截止)[：:]/.test(yushangLine)).join('\n'));
  if(!/[\p{L}\p{N}]/u.test(yushangBody))return null;
  return {at:yushangAt,raw:yushangRow.text,body:yushangBody,full:yushangReportPlain(yushangBodyLines.join('\n'))};
}

function yushangReadPublicClose(yushangRaw,yushangDay,yushangNow){
  if(yushangRaw?.stale===true||yushangRaw?.simulated===true||yushangRaw?.test===true)return null;
  const yushangData=yushangCloseResult(yushangRaw,yushangDay,yushangNow);
  if(!yushangData?.hasData||yushangData.revision<1)return null;
  const yushangLines=[];
  const yushangLabel=yushangValue=>yushangReportExcerpt(yushangReportPlain(yushangValue).replace(/\s+/g,' '),70);
  const yushangPct=yushangValue=>(yushangValue>0?'+':'')+yushangValue.toFixed(2)+'%';
  const yushangBreadth=yushangData.breadth;
  if(yushangBreadth?.scope.includes('沪深')&&yushangBreadth.total>0){
    const {adv:yushangAdv,dec:yushangDec,flat:yushangFlat,total:yushangTotal,scope:yushangScope}=yushangBreadth;
    yushangLines.push(`${yushangLabel(yushangScope)}：上涨 ${yushangAdv}、下跌 ${yushangDec}、平盘 ${yushangFlat} 家，共 ${yushangTotal} 家。`);
  }
  for(const [yushangKey,yushangName] of [['zt','涨停'],['dt','跌停'],['zb','炸板']]){
    const yushangPool=yushangData[yushangKey];
    if(yushangPool)yushangLines.push(`${yushangName}专题池：${yushangPool.total} 家（${yushangLabel(yushangPool.scope)||'专题样本'}）。`);
  }
  if(yushangData.zbRate!=null)yushangLines.push(`同口径炸板率：${yushangData.zbRate.toFixed(1)}%。`);
  const yushangSectors=[...yushangData.sectors].sort((yushangA,yushangB)=>yushangB.pct-yushangA.pct);
  const yushangSectorLabel=yushangData.sectorBasis==='etf'?'ETF 代理样本':'行业样本';
  const yushangSectorText=yushangSector=>`${yushangLabel(yushangSector.name)} ${yushangPct(yushangSector.pct)}`;
  const yushangUp=yushangSectors.filter(yushangSector=>yushangSector.pct>0&&yushangLabel(yushangSector.name)).slice(0,3);
  const yushangDown=yushangSectors.filter(yushangSector=>yushangSector.pct<0&&yushangLabel(yushangSector.name)).slice(-3).reverse();
  if(yushangUp.length)yushangLines.push(`${yushangSectorLabel}涨幅靠前：${yushangUp.map(yushangSectorText).join('、')}。`);
  if(yushangDown.length)yushangLines.push(`${yushangSectorLabel}跌幅靠前：${yushangDown.map(yushangSectorText).join('、')}。`);
  const yushangFlat=yushangSectors.filter(yushangSector=>yushangSector.pct===0&&yushangLabel(yushangSector.name));
  if(!yushangUp.length&&!yushangDown.length&&yushangFlat.length)yushangLines.push(`${yushangSectorLabel}持平：${yushangFlat.slice(0,3).map(yushangSectorText).join('、')}。`);
  const yushangIndices=yushangData.indices.filter(yushangIndex=>yushangLabel(yushangIndex.name)).slice(0,4).map(yushangIndex=>
    `${yushangLabel(yushangIndex.name)} ${yushangIndex.pct==null?yushangIndex.price.toFixed(2)+' 点':yushangPct(yushangIndex.pct)}`);
  if(yushangIndices.length)yushangLines.push('主要指数样本：'+yushangIndices.join('、')+'。');
  if(yushangData.amount!=null&&yushangData.amountScope.includes('沪深'))
    yushangLines.push(`${yushangLabel(yushangData.amountScope)}：${(yushangData.amount/1e8).toFixed(2)} 亿元。`);
  if(!yushangLines.length)return null;
  const yushangStatus=yushangData.status==='partial'?'部分盘后行情已归档':'盘后行情已归档';
  return {at:yushangData.collectedAt,revision:yushangData.revision,status:yushangStatus,body:yushangLines.join('\n')};
}

/** Main calls poll from its own ticker; no timers, requests or sends at import/creation. */
export function yushangCreateReports({emit:yushangEmit,has:yushangHas,storage:yushangStorage,now:yushangNow=Date.now,get:yushangGet}){
  let yushangScope=null,yushangPending=null;
  const yushangOffered=new Map();
  const yushangStorageKey=(yushangOwner,yushangKind)=>YUSHANG_REPORT_STORAGE+JSON.stringify([yushangOwner,yushangKind]);
  const yushangLoad=(yushangOwner,yushangKind)=>{
    try{return JSON.parse(yushangStorage?.getItem(yushangStorageKey(yushangOwner,yushangKind))||'null');}catch{return null;}
  };
  const yushangSave=(yushangOwner,yushangKind,yushangValue)=>{
    try{yushangStorage?.setItem(yushangStorageKey(yushangOwner,yushangKind),JSON.stringify(yushangValue));}catch{}
  };
  // `briefing` is the existing local/manual category, not a public-period subscription.
  const yushangSubscribed=yushangKind=>{try{return Boolean(yushangHas(yushangKind));}catch{return false;}};
  const yushangReady=yushangValid=>{try{return yushangValid()===true;}catch{return false;}};
  const yushangRemember=(yushangSlot,yushangKind,yushangAt)=>yushangSave(yushangSlot.owner,yushangKind,
    {active:true,catchup:yushangSlot.catchup,enabledAt:yushangSlot.barrier,at:yushangAt});
  function yushangRetire(){
    if(yushangScope)for(const yushangKind of ['pre','midday','post'])yushangSave(yushangScope.owner,yushangKind,{active:false});
    yushangScope=null;
  }
  async function yushangRequest(yushangPath,yushangGuard){
    if(!yushangGuard())return null;
    try{
      const yushangData=await yushangGet(yushangPath);
      return yushangGuard()?{data:yushangData}:null;
    }catch(yushangError){
      return yushangGuard()?{status:yushangReportStatus(yushangError),missing:yushangError?.body?.error==='briefing not generated'}:null;
    }
  }
  function yushangHistoryRow(yushangData,yushangKind,yushangDay){
    const yushangRows=Array.isArray(yushangData?.items)?yushangData.items:Array.isArray(yushangData)?yushangData:[];
    const yushangMatches=yushangRows.filter(yushangRow=>yushangRow?.type===YUSHANG_REPORTS[yushangKind][0]&&yushangRow.date===yushangDay);
    return yushangMatches.length===1?yushangMatches[0]:null;
  }
  async function yushangFindBrief(yushangSlot,yushangKind,yushangDay,yushangGuard,yushangHistory){
    const yushangPath='/v1/briefing?type='+YUSHANG_REPORTS[yushangKind][0]+'&date='+yushangDay;
    const yushangMode=yushangSlot.modes.get(yushangKind);
    if(yushangMode!=='history'){
      const yushangReply=await yushangRequest(yushangPath,yushangGuard);
      if(!yushangReply)return null;
      const yushangData=yushangReply.data;
      if(yushangReply.missing||yushangData?.type===YUSHANG_REPORTS[yushangKind][0]&&yushangData.date===yushangDay){
        yushangSlot.modes.set(yushangKind,'exact');
        return {path:yushangPath,row:yushangData};
      }
      if(yushangMode==='exact'||yushangData==null&&![400,404,405,422,501].includes(yushangReply.status))return null;
      // A not-generated response from this API is authoritative (it also hides unauthorized rows).
      // An old endpoint that ignores date/type, is absent, or rejects the query may use history.
    }
    const yushangReply=await yushangHistory();
    if(!yushangGuard())return null;
    if(!Array.isArray(yushangReply?.data?.items)&&!Array.isArray(yushangReply?.data))return null;
    yushangSlot.modes.set(yushangKind,'history');
    return {path:YUSHANG_REPORT_HISTORY,row:yushangHistoryRow(yushangReply.data,yushangKind,yushangDay)};
  }
  const yushangOffer=(yushangEvent,yushangScopedKey)=>{
    yushangOffered.set(yushangScopedKey,yushangEvent.expires);
    const yushangRetry=()=>yushangOffered.delete(yushangScopedKey);
    try{
      Promise.resolve(yushangEmit(yushangEvent)).then(yushangOutcome=>{
        if(yushangOutcome==null||yushangOutcome===false)yushangRetry();
      },yushangRetry);
    }catch{yushangRetry();}
  };
  async function yushangRun(yushangSlot,yushangAt,yushangValid){
    const yushangDay=yushangReportDay(yushangAt),yushangExpires=yushangReportStart(yushangAt)+YUSHANG_REPORT_DAY;
    const yushangActive=()=>{
      const yushangClock=yushangNow();
      return yushangSlot===yushangScope&&yushangReady(yushangValid)&&yushangReportEpoch(yushangClock)&&
        yushangClock>=yushangAt&&yushangClock<yushangExpires;
    };
    let yushangHistoryPromise;
    const yushangHistory=()=>yushangHistoryPromise??=yushangRequest(YUSHANG_REPORT_HISTORY,yushangActive);
    for(const yushangKind of Object.keys(YUSHANG_REPORTS)){
      if(!yushangActive())break;
      const yushangSubscription=yushangSlot.kinds.get(yushangKind);
      const yushangGuard=()=>yushangActive()&&yushangSubscription?.active===true&&yushangSlot.kinds.get(yushangKind)===yushangSubscription&&yushangSubscribed(yushangKind);
      if(!yushangGuard())continue;
      const yushangClose=yushangKind==='close';
      const yushangKey=(yushangClose?'close:':'brief:')+yushangDay+(yushangClose?'':':'+yushangKind);
      const yushangScopedKey=JSON.stringify([yushangSlot.owner,yushangKey]);
      if(yushangOffered.has(yushangScopedKey)||yushangClose&&yushangAt-yushangReportStart(yushangAt)<15*3600e3)continue;
      const yushangPath=yushangClose?yushangClosePath(yushangDay,yushangAt):null;
      const yushangFound=yushangClose?{path:yushangPath,row:(await yushangRequest(yushangPath,yushangGuard))?.data}:
        await yushangFindBrief(yushangSlot,yushangKind,yushangDay,yushangGuard,yushangHistory);
      if(!yushangFound||!yushangGuard())continue;
      const yushangParse=yushangData=>yushangClose?yushangReadPublicClose(yushangData,yushangDay,yushangNow()):
        yushangReadPublicBrief(yushangData,yushangKind,yushangDay,yushangNow());
      const yushangReport=yushangParse(yushangFound.row);
      // A confirmed read (including authoritative absence) advances the cursor.
      // Failed/unauthorized requests do not consume a possible catch-up interval.
      if(!yushangClose)yushangRemember(yushangSlot,yushangKind,yushangAt);
      if(!yushangReport||yushangReport.at<=yushangSubscription.floor)continue;
      const yushangTitle=YUSHANG_REPORTS[yushangKind][1];
      const yushangNotice=yushangDay+' '+yushangTitle+' · '+(yushangClose?yushangReport.status:'公共简报已发布');
      const yushangBody=yushangNotice+'\n'+yushangReport.body;
      yushangOffer({kind:yushangKind,key:yushangKey,at:yushangReport.at,
        expires:yushangExpires,title:yushangTitle,notice:yushangNotice,
        summary:yushangClose?yushangBody:yushangNotice+'\n'+yushangReportExcerpt(yushangReport.body.replace(/\s+/g,' '),220),
        ...(yushangClose?{detail:yushangBody}:{full:yushangNotice+'\n'+yushangReport.full}),guard:yushangGuard,
        async verify(){
          const yushangReply=await yushangRequest(yushangFound.path,yushangGuard);
          if(!yushangGuard()||!yushangReply)return false;
          const yushangWire=yushangFound.path===YUSHANG_REPORT_HISTORY?yushangHistoryRow(yushangReply.data,yushangKind,yushangDay):yushangReply.data;
          const yushangLatest=yushangParse(yushangWire);
          return yushangGuard()&&!!yushangLatest&&yushangLatest.at===yushangReport.at&&(yushangClose?
            yushangLatest.revision===yushangReport.revision&&yushangLatest.body===yushangReport.body&&yushangLatest.status===yushangReport.status:
            yushangLatest.raw===yushangReport.raw);
        }},yushangScopedKey);
    }
  }
  function yushangPoll({owner:yushangOwner,prefs:yushangPrefs,since:yushangSince,enabledAt:yushangEnabledAt,valid:yushangValid}={}){
    const yushangAt=yushangNow();
    if(typeof yushangOwner!=='string'||!yushangOwner||!yushangReportEpoch(yushangAt)||!yushangReportEpoch(yushangSince)||
      yushangSince>yushangAt||!yushangReady(yushangValid))return Promise.resolve();
    const yushangBarrier=yushangReportEpoch(yushangEnabledAt)&&yushangEnabledAt<=yushangAt?yushangEnabledAt:null;
    const yushangCatchup=yushangPrefs?.catchup===true&&yushangBarrier!==null;
    if(yushangScope&&yushangScope.owner!==yushangOwner)yushangRetire();
    if(!yushangScope||yushangScope.since!==yushangSince||yushangScope.barrier!==yushangBarrier||yushangScope.catchup!==yushangCatchup){
      const yushangModes=yushangScope?.modes||new Map();
      yushangScope={owner:yushangOwner,since:yushangSince,barrier:yushangBarrier,catchup:yushangCatchup,next:0,kinds:new Map(),modes:yushangModes};
    }
    const yushangSlot=yushangScope;
    let yushangEnabled=false;
    for(const yushangKind of Object.keys(YUSHANG_REPORTS)){
      const yushangSub=yushangSlot.kinds.get(yushangKind);
      if(yushangSubscribed(yushangKind)){yushangEnabled=true;continue;}
      if(yushangSub?.active!==false){
        yushangSlot.kinds.set(yushangKind,{active:false});
        if(yushangKind!=='close')yushangSave(yushangOwner,yushangKind,{active:false});
      }
    }
    if(!yushangEnabled)return Promise.resolve();
    for(const yushangKind of Object.keys(YUSHANG_REPORTS)){
      const yushangSub=yushangSlot.kinds.get(yushangKind);
      if(!yushangSubscribed(yushangKind)||yushangSub?.active)continue;
      const yushangSaved=yushangKind==='close'?null:yushangLoad(yushangOwner,yushangKind);
      const yushangContinue=!yushangSub&&yushangCatchup&&yushangSaved?.active===true&&yushangSaved.catchup===true&&
        yushangSaved.enabledAt===yushangBarrier&&yushangReportEpoch(yushangSaved.at)&&yushangSaved.at<yushangSince;
      const yushangFloor=yushangContinue?Math.max(yushangBarrier,yushangSaved.at,yushangReportStart(yushangAt)):
        Math.max(yushangBarrier||0,yushangSince,yushangSub?.active===false?yushangAt:0);
      yushangSlot.kinds.set(yushangKind,{active:true,floor:yushangFloor});
      if(yushangKind!=='close'&&!yushangContinue)yushangRemember(yushangSlot,yushangKind,yushangFloor);
      yushangSlot.next=0;
    }
    if(yushangPending||yushangAt<yushangSlot.next)return yushangPending||Promise.resolve();
    yushangSlot.next=yushangAt+YUSHANG_REPORT_INTERVAL;
    for(const [yushangKey,yushangExpiry] of yushangOffered)if(yushangExpiry<=yushangAt)yushangOffered.delete(yushangKey);
    yushangPending=Promise.resolve().then(()=>yushangRun(yushangSlot,yushangAt,yushangValid)).catch(()=>{}).finally(()=>{yushangPending=null;});
    return yushangPending;
  }
  return {poll:yushangPoll,reset:yushangRetire};
}
