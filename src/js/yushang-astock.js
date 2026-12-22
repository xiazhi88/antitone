export const YUSHANG_ASTOCK_PATHS=Object.freeze({zt:'/v1/astock/zt',zb:'/v1/astock/zb',ladder:'/v1/astock/ladder',lhb:'/v1/astock/lhb',qs:'/v1/astock/auction'});
export function yushangAuctionCodes(yushangInput){
  if(!yushangInput.trim())return '';
  const yushangValues=[...new Set(yushangInput.trim().split(/[,，、\s]+/))];
  if(yushangValues.length>4||!yushangValues.every(yushangCode=>/^(?:60[0135]|68[89]|00[0-3]|30[01])\d{3}$/.test(yushangCode)))return null;
  return yushangValues.join(',');
}
const YUSHANG_CN_OFFSET=8*3600e3;
const YUSHANG_USABLE=new Set(['ok','empty','partial','stale','historical','cached']);
const YUSHANG_WAIT=Object.freeze({not_started:'尚未到竞价时段',pending:'竞价申报中 · 等待 09:25 成交结果',not_ready:'尚未发布',not_yet:'尚未发布',closed:'休市 · 暂无当日快照',unverified:'未核实当日快照',no_data:'暂无可核实记录',no_snapshot:'暂无可核实快照'});
const yushangText=(yushangValue,yushangLimit=200)=>typeof yushangValue==='string'?yushangValue.trim().slice(0,yushangLimit):'';
const yushangNumber=yushangValue=>{
  if(typeof yushangValue!=='number'&&!(typeof yushangValue==='string'&&/^[+-]?\d+(?:\.\d+)?$/.test(yushangValue.trim())))return null;
  const yushangNum=Number(yushangValue);
  return Number.isFinite(yushangNum)?yushangNum:null;
};
const yushangCount=yushangValue=>{
  const yushangNum=yushangNumber(yushangValue);
  return Number.isSafeInteger(yushangNum)&&yushangNum>=0?yushangNum:null;
};
const yushangDate=yushangValue=>{
  if(typeof yushangValue!=='string'||!/^\d{4}-\d\d-\d\d$/.test(yushangValue))return null;
  const yushangMs=Date.parse(yushangValue+'T00:00:00Z');
  return Number.isFinite(yushangMs)&&new Date(yushangMs).toISOString().slice(0,10)===yushangValue?yushangValue:null;
};
const yushangStamp=yushangValue=>{
  if(typeof yushangValue!=='string'||!yushangDate(yushangValue.slice(0,10))||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-][0-2]\d:[0-5]\d)$/.test(yushangValue))return null;
  const yushangMs=Date.parse(yushangValue);
  return Number.isFinite(yushangMs)?yushangMs:null;
};
export const yushangAstockDay=(yushangNow=Date.now())=>new Date(yushangNow+YUSHANG_CN_OFFSET).toISOString().slice(0,10);
const yushangClock=yushangMs=>new Date(yushangMs+YUSHANG_CN_OFFSET).toISOString().slice(0,16).replace('T',' ');
function yushangRow(yushangRaw){
  const yushangCode=yushangText(yushangRaw?.code,32).toUpperCase().match(/^(?:(?:SH|SZ|BJ)(\d{6})|(\d{6})(?:\.(?:SH|SS|SZ|BJ))?)$/);
  const yushangName=yushangText(yushangRaw?.name,80);
  if(!yushangCode||!yushangName)return null;
  const yushangRawFbt=yushangText(yushangRaw.fbt==null?'':String(yushangRaw.fbt),18);
  const yushangFbt=/^\d{5,6}$/.test(yushangRawFbt)?yushangRawFbt.padStart(6,'0'):yushangRawFbt.replace(/:/g,'').padEnd(6,'0');
  return {code:yushangCode[1]||yushangCode[2],name:yushangName,price:yushangNumber(yushangRaw.price),pct:yushangNumber(yushangRaw.pct),
    amount:yushangNumber(yushangRaw.amount),volume:yushangCount(yushangRaw.volume),
    hybk:yushangText(yushangRaw.hybk,80),reason:yushangText(yushangRaw.reason),lbc:yushangCount(yushangRaw.lbc),
    zbc:yushangCount(yushangRaw.zbc),fund:yushangNumber(yushangRaw.fund),net:yushangNumber(yushangRaw.net_amt),
    fbt:/^(?:\d{5,6}|\d\d:\d\d(?::\d\d)?)$/.test(yushangRawFbt)&&yushangFbt!=='000000'&&/^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(yushangFbt)?yushangFbt.slice(0,2)+':'+yushangFbt.slice(2,4):''};
}
export function yushangAstockGroups(yushangPool){
  const yushangGroups=new Map();
  for(const yushangStock of yushangPool){
    if(yushangStock.lbc==null||yushangStock.lbc<2)continue;
    if(!yushangGroups.has(yushangStock.lbc))yushangGroups.set(yushangStock.lbc,new Map());
    yushangGroups.get(yushangStock.lbc).set(yushangStock.code,yushangStock);
  }
  return [...yushangGroups].sort((yushangA,yushangB)=>yushangB[0]-yushangA[0]).map(([yushangLbc,yushangStocks])=>({lbc:yushangLbc,count:yushangStocks.size,stocks:[...yushangStocks.values()]}));
}
function yushangClusters(yushangRaw,yushangPool){
  if(!Array.isArray(yushangRaw))return [];
  const yushangCodes=new Set(yushangPool.map(yushangRow=>yushangRow.code));
  return yushangRaw.flatMap(yushangItem=>{
    const yushangChar=yushangText(yushangItem?.char,12);
    const yushangMembers=Array.isArray(yushangItem?.members)?yushangItem.members.map(yushangRow).filter(yushangMember=>yushangMember&&yushangCodes.has(yushangMember.code)):[];
    return yushangChar&&yushangMembers.length>=3?[{char:yushangChar,members:yushangMembers}]:[];
  });
}
export function yushangAstockResult(yushangKind,yushangRaw,yushangIssue=''){
  const yushangRows=Array.isArray(yushangRaw?.pool)?yushangRaw.pool:null;
  const yushangUnfiltered=(yushangRows||[]).map(yushangRow).filter(Boolean);
  const yushangParsed=yushangKind==='lhb'?yushangUnfiltered:[...new Map(yushangUnfiltered.map(yushangStock=>[yushangStock.code,yushangStock])).values()];
  const yushangPool=yushangKind==='ladder'?yushangParsed.filter(yushangStock=>yushangStock.lbc>=2):yushangParsed;
  const yushangTotal=yushangCount(yushangRaw?.total);
  const yushangStatus=yushangText(yushangRaw?.status,32).toLowerCase()||'ok';
  const yushangMode=[yushangRaw?.basis,yushangRaw?.snapshot_kind,yushangRaw?.snapshot_type,yushangRaw?.market_phase,yushangRaw?.mode,yushangRaw?.phase,yushangRaw?.scope].map(yushangValue=>yushangText(yushangValue,80).toLowerCase()).join(' ');
  const yushangWaiting=Object.hasOwn(YUSHANG_WAIT,yushangStatus);
  const yushangUnavailable=!!yushangIssue||!yushangRows||(!YUSHANG_USABLE.has(yushangStatus)&&!yushangWaiting)||yushangStatus==='empty'&&yushangRows.length>0;
  // 早期采集端的 /ladder 仍返回涨停池总数和 ladder_partial，不能把涨停池总数当梯队总数。
  const yushangLegacyLadder=yushangKind==='ladder'&&Array.isArray(yushangRaw?.ladder)&&yushangRaw?.total_kind==='stocks'&&yushangTotal!==yushangPool.length;
  const yushangPartial=yushangRaw?.partial===true||yushangStatus==='partial'||(yushangRows&&yushangRows.length!==yushangParsed.length)||
    (yushangKind==='ladder'&&(yushangRaw?.ladder_partial===true||yushangParsed.some(yushangStock=>yushangStock.lbc==null)))||
    (yushangTotal!=null&&yushangTotal!==(yushangLegacyLadder?yushangParsed:yushangPool).length);
  const yushangStale=['stale','historical','cached'].includes(yushangStatus)||yushangRaw?.stale===true?true:yushangRaw?.stale===false?false:null;
  return {kind:yushangKind,pool:yushangUnavailable||yushangWaiting?[]:yushangPool,total:yushangLegacyLadder?(yushangPartial?null:yushangPool.length):yushangTotal,status:yushangStatus,tradeDate:yushangDate(yushangRaw?.trade_date),
    source:yushangText(yushangRaw?.source,80),scope:yushangText(yushangRaw?.scope,80),updatedAt:yushangStamp(yushangRaw?.updated_at),
    snapshotAt:yushangStamp(yushangRaw?.snapshot_at)??yushangStamp(yushangRaw?.as_of)??yushangStamp(yushangRaw?.quote_time),
    sampleSize:yushangCount(yushangRaw?.sample_size),stale:yushangStale,partial:!!yushangPartial,unavailable:yushangUnavailable,waiting:yushangWaiting,
    issue:yushangIssue||(yushangStatus==='disabled'||yushangStatus==='unsupported'?'当前采集端未启用该接口':'采集端未提供可用快照'),
    opening:/\b(?:opening(?:_result|_snapshot|_auction_final)?|open_result|open_snapshot|auction_result|open_proxy)\b/.test(yushangMode),
    preopen:/\b(?:pre_market|preopen|pre_open|pre|auction_live|opening_auction|call_auction)\b/.test(yushangMode),
    nameCluster:yushangClusters(yushangRaw?.name_cluster,yushangPool)};
}
export function yushangAstockNote(yushangData,yushangDay){
  const {kind:yushangKind,tradeDate:yushangTradeDate,source:yushangSource,snapshotAt:yushangSnapshot,updatedAt:yushangUpdated,stale:yushangStale,partial:yushangPartial,opening:yushangOpening,preopen:yushangPreopen}=yushangData;
  const yushangBits=[];
  if(yushangKind==='lhb')yushangBits.push('披露名单（非实时）');
  if(['zt','zb','ladder'].includes(yushangKind)&&yushangData.scope==='eastmoney_ztb_topic_sample')yushangBits.push('东方财富专题口径');
  if(yushangKind==='qs'){
    const yushangHm=yushangSnapshot==null?'':yushangClock(yushangSnapshot).slice(11);
    const yushangAfterOpen=yushangHm&&yushangHm>='09:30';
    const yushangAuctionWindow=yushangHm>='09:15'&&yushangHm<'09:25';
    yushangBits.push((yushangOpening?'开盘集合竞价结果':yushangAfterOpen?'开盘后快照':yushangPreopen||yushangAuctionWindow?'盘前竞价快照':'竞价口径未确认')+' · 限定样本（非全市场）');
    if(yushangData.sampleSize>0)yushangBits.push('已核实 '+yushangData.pool.length+'/'+yushangData.sampleSize+' 只');
  }
  yushangBits.push(yushangTradeDate?'交易日 '+yushangTradeDate:'交易日未确认');
  if(yushangTradeDate&&yushangTradeDate<yushangDay)yushangBits.push('历史快照');
  else if(yushangTradeDate&&yushangTradeDate>yushangDay)yushangBits.push('日期异常');
  if(yushangStale===true)yushangBits.push('已过期或延迟');
  else if(yushangStale==null)yushangBits.push('新鲜度未核实');
  if(yushangPartial)yushangBits.push('部分覆盖');
  yushangBits.push(yushangSnapshot!=null?'行情 '+yushangClock(yushangSnapshot)+'（北京）':'行情时刻未提供');
  if(yushangUpdated!=null)yushangBits.push('采集 '+yushangClock(yushangUpdated)+'（北京）');
  if(yushangSource)yushangBits.push('来源 '+yushangSource);
  return yushangBits.join(' · ');
}
export function yushangAstockEmpty(yushangData){
  if(yushangData.unavailable)return '接口不可用 · '+yushangData.issue;
  if(yushangData.waiting)return YUSHANG_WAIT[yushangData.status];
  if(yushangData.partial)return '已覆盖范围暂无可展示记录';
  if(!yushangData.tradeDate||yushangData.total!==0)return '暂无可核实记录';
  return '本次快照无结果';
}
export function yushangAstockPct(yushangPct){return yushangPct==null?'—':(yushangPct>0?'+':'')+yushangPct.toFixed(2)+'%';}
export function yushangAstockRowNote(yushangKind,yushangRow){
  const yushangBits=[];
  if(yushangKind!=='hot')yushangBits.push((yushangKind==='qs'?'快照价':yushangKind==='lhb'?'披露收盘价':'价格')+' '+(yushangRow.price==null?'—':yushangRow.price.toFixed(2)+' 元'));
  if(yushangKind==='qs'){
    if(yushangRow.volume!=null)yushangBits.push('成交 '+yushangRow.volume+' 手');
    if(yushangRow.amount!=null)yushangBits.push((yushangRow.amount/1e4).toFixed(2)+' 万元');
  }
  if(yushangKind==='lhb'&&yushangRow.net!=null)yushangBits.push('龙虎榜净买入 '+yushangRow.net.toFixed(2)+' 亿');
  if(yushangKind==='zt'||yushangKind==='zb'){
    if(yushangRow.lbc>0)yushangBits.push(yushangRow.lbc+' 连板');
    if(yushangRow.fund!=null)yushangBits.push('封单 '+yushangRow.fund.toFixed(2)+' 亿');
    if(yushangRow.zbc!=null)yushangBits.push('炸板 '+yushangRow.zbc+' 次');
    if(yushangRow.fbt)yushangBits.push('首封 '+yushangRow.fbt);
  }
  if(yushangRow.hybk)yushangBits.push(yushangRow.hybk);
  if(yushangRow.reason&&yushangRow.reason!==yushangRow.hybk)yushangBits.push(yushangRow.reason);
  return yushangBits.join(' · ');
}
export function yushangAstockPreopen(yushangData,yushangDay,yushangNow=Date.now()){
  const yushangAt=yushangData.snapshotAt;
  if(yushangData.tradeDate!==yushangDay||yushangData.stale!==false||!Number.isFinite(yushangAt)||yushangAt>yushangNow||yushangAstockDay(yushangAt)!==yushangDay)return false;
  const yushangHm=yushangClock(yushangAt).slice(11);
  return yushangHm>='09:15'&&yushangHm<'09:30';
}
export function yushangAstockCloseTime(yushangAt,yushangDay,yushangNow=Date.now()){
  const yushangMs=typeof yushangAt==='number'?yushangAt:yushangStamp(yushangAt);
  return Number.isFinite(yushangMs)&&yushangMs<=yushangNow&&yushangAstockDay(yushangMs)===yushangDay&&yushangClock(yushangMs).slice(11)>='15:00';
}
/* 取数时间不是行情时刻。当日聚合只接受已核验日期/范围，并且不使用盘前或未来行情。 */
export function yushangAstockMetric(yushangData,yushangDay,yushangMode='current',yushangNow=Date.now()){
  if(!yushangData||!['zt','zb'].includes(yushangData.kind)||yushangData.unavailable||yushangData.waiting||
    yushangData.tradeDate!==yushangDay||yushangData.partial||yushangData.stale!==false||yushangData.total==null||
    yushangData.preopen||yushangData.opening||yushangData.snapshotAt==null||yushangData.snapshotAt>yushangNow||
    yushangAstockDay(yushangData.snapshotAt)!==yushangDay)return null;
  const yushangHm=yushangClock(yushangData.snapshotAt).slice(11);
  const yushangValid=yushangMode==='close'?yushangAstockCloseTime(yushangData.snapshotAt,yushangDay,yushangNow):yushangMode==='morning'?yushangHm>='11:25'&&yushangHm<='11:30':
    yushangHm>='09:30'&&yushangNow-yushangData.snapshotAt<=5*60e3;
  return yushangValid?yushangData.total:null;
}
const yushangFamily=yushangSource=>/^eastmoney_(?:zt|zb)_pool$/.test(yushangSource)?'eastmoney_ztb_pool':yushangSource;
export function yushangAstockRate(yushangZt,yushangZb,yushangZtTotal,yushangZbTotal){
  return yushangZtTotal!=null&&yushangZbTotal!=null&&yushangZtTotal+yushangZbTotal>0&&
    yushangZt.source&&yushangZt.tradeDate===yushangZb.tradeDate&&yushangFamily(yushangZt.source)===yushangFamily(yushangZb.source)&&yushangZt.scope===yushangZb.scope&&
    Math.abs(yushangZt.snapshotAt-yushangZb.snapshotAt)<=5*60e3?yushangZbTotal/(yushangZtTotal+yushangZbTotal)*100:null;
}
/* 独立主服务代次 + 北京交易日窗口；同一路径的并发读取复用，不回灌旧窗口。 */
export function yushangCreateAstockReader(yushangFetch,yushangScope,yushangNow=Date.now){
  let yushangState=null;
  const yushangCurrent=()=>{
    const yushangKey=yushangScope()+'|'+yushangAstockDay(yushangNow());
    if(yushangState?.key!==yushangKey)yushangState={key:yushangKey,cache:new Map(),pending:new Map()};
    return yushangState;
  };
  return {reset:()=>{yushangState=null;},peek:yushangKind=>yushangCurrent().cache.get(yushangKind)?.data??null,
    async read(yushangKind,yushangAge=0,yushangCodes=''){
      if(!Object.hasOwn(YUSHANG_ASTOCK_PATHS,yushangKind))return null;
      if(yushangCodes&&(yushangKind!=='qs'||yushangAuctionCodes(yushangCodes)!==yushangCodes))return null;
      const yushangQuery=yushangCodes?'?codes='+encodeURIComponent(yushangCodes):'';
      const yushangKey=yushangKind+yushangQuery;
      const yushangSlot=yushangCurrent(),yushangOld=yushangSlot.cache.get(yushangKey);
      if(yushangOld&&yushangNow()-yushangOld.at<yushangAge)return yushangOld.data;
      if(yushangSlot.pending.has(yushangKey))return yushangSlot.pending.get(yushangKey);
      const yushangPromise=Promise.resolve().then(()=>yushangSlot===yushangCurrent()?yushangFetch(YUSHANG_ASTOCK_PATHS[yushangKind]+yushangQuery):null).then(
        yushangRaw=>yushangAstockResult(yushangKind,yushangRaw),yushangError=>{
          const yushangHttp=Number(yushangError?.status??/^HTTP (\d{3})\b/.exec(String(yushangError?.message||''))?.[1]);
          const yushangIssue=[404,405,501].includes(yushangHttp)?'当前采集端未提供该接口':[401,403].includes(yushangHttp)?'请检查主服务的访问权限':'请求失败，请稍后重试';
          return yushangAstockResult(yushangKind,null,yushangIssue);
        }).then(yushangData=>{
          if(yushangSlot!==yushangCurrent())return null;
          if(!yushangCodes)yushangSlot.cache.set(yushangKey,{data:yushangData,at:yushangNow()});
          return yushangData;
        }).finally(()=>yushangSlot.pending.delete(yushangKey));
      yushangSlot.pending.set(yushangKey,yushangPromise);
      return yushangPromise;
    }};
}
export const YUSHANG_CLOSE_PATH='/v1/market/close';
const YUSHANG_CLOSE_STATUSES=new Set(['ready','partial','pending','unavailable']);
export function yushangClosePath(yushangDay,yushangNow=Date.now()){
  const yushangToday=yushangAstockDay(yushangNow);
  return yushangDate(yushangDay)&&yushangDay<=yushangToday&&Date.parse(yushangDay)>=Date.parse(yushangToday)-29*86400e3
    ? YUSHANG_CLOSE_PATH+'?date='+yushangDay : null;
}
/* 只把归档接口确认过的盘后项纳入战报。盘中接口仍按各自的实时口径运行。 */
export function yushangCloseResult(yushangRaw,yushangDay,yushangNow=Date.now()){
  if(!yushangClosePath(yushangDay,yushangNow)||yushangRaw?.trade_date!==yushangDay||!YUSHANG_CLOSE_STATUSES.has(yushangRaw.status))return null;
  const yushangCollected=yushangStamp(yushangRaw.collected_at), yushangRevision=yushangCount(yushangRaw.revision);
  const yushangPublished=yushangRaw.status==='ready'||yushangRaw.status==='partial';
  if(yushangRevision==null||yushangPublished&&(yushangRaw.basis!=='post_close'||!yushangAstockCloseTime(yushangCollected,yushangDay,yushangNow)))return null;
  const yushangResult={date:yushangDay,status:yushangRaw.status,revision:yushangRevision,collectedAt:yushangPublished?yushangCollected:null,
    indices:[],breadth:null,sectors:[],sectorBasis:null,zt:null,zb:null,dt:null,zbRate:null,amount:null,amountScope:'',amountSource:'',
    issues:(Array.isArray(yushangRaw.issues)?yushangRaw.issues:[]).slice(0,10).map(yushangIssue=>yushangText(yushangIssue,160)).filter(Boolean),hasData:false};
  if(!yushangPublished)return yushangResult;
  const yushangTime=yushangWire=>{
    const yushangAt=yushangStamp(yushangWire);
    return yushangAstockCloseTime(yushangAt,yushangDay,yushangCollected)?yushangAt:null;
  };
  const yushangNonnegative=yushangValue=>{
    const yushangNum=yushangNumber(yushangValue);
    return yushangNum!=null&&yushangNum>=0?yushangNum:null;
  };
  const yushangRows=(yushangRawRows,yushangParse,yushangLimit)=>{
    const yushangUnique=new Map();
    for(const yushangRow of (Array.isArray(yushangRawRows)?yushangRawRows.slice(0,yushangLimit):[])){
      const yushangParsed=yushangParse(yushangRow);
      if(yushangParsed&&!yushangUnique.has(yushangParsed.code))yushangUnique.set(yushangParsed.code,yushangParsed);
    }
    return [...yushangUnique.values()];
  };
  yushangResult.indices=yushangRows(yushangRaw.indices,yushangItem=>{
    const yushangCode=yushangText(yushangItem?.code,32),yushangName=yushangText(yushangItem?.name,80),yushangSource=yushangText(yushangItem?.source,80);
    const yushangAt=yushangTime(yushangItem?.as_of),yushangPrice=yushangNonnegative(yushangItem?.price),yushangPct=yushangNumber(yushangItem?.pct);
    return yushangCode&&yushangName&&yushangSource&&yushangAt&&(yushangPrice!=null||yushangPct!=null)
      ? {code:yushangCode,name:yushangName,source:yushangSource,asOf:yushangAt,price:yushangPrice,pct:yushangPct}:null;
  },20);
  const yushangBreadth=yushangRaw.breadth;
  const [yushangAdv,yushangDec,yushangFlat,yushangTotal]=['adv','dec','flat','total'].map(yushangKey=>yushangCount(yushangBreadth?.[yushangKey]));
  const yushangBreadthAt=yushangTime(yushangBreadth?.as_of),yushangBreadthScope=yushangText(yushangBreadth?.scope,100),yushangBreadthSource=yushangText(yushangBreadth?.source,80);
  if([yushangAdv,yushangDec,yushangFlat,yushangTotal].every(yushangN=>yushangN!=null)&&yushangAdv+yushangDec+yushangFlat===yushangTotal&&yushangBreadthAt&&yushangBreadthScope&&yushangBreadthSource)
    yushangResult.breadth={adv:yushangAdv,dec:yushangDec,flat:yushangFlat,total:yushangTotal,asOf:yushangBreadthAt,scope:yushangBreadthScope,source:yushangBreadthSource};
  const yushangAmountScope=yushangText(yushangRaw.amount_scope,100),yushangAmountSource=yushangText(yushangRaw.amount_source,80);
  if(yushangAmountScope&&yushangAmountSource&&yushangNonnegative(yushangRaw.amount)!=null){
    yushangResult.amount=yushangNonnegative(yushangRaw.amount);yushangResult.amountScope=yushangAmountScope;yushangResult.amountSource=yushangAmountSource;
  }else if(yushangResult.breadth&&yushangNonnegative(yushangBreadth.amount)!=null){
    yushangResult.amount=yushangNonnegative(yushangBreadth.amount);yushangResult.amountScope=yushangBreadthScope;yushangResult.amountSource=yushangBreadthSource;
  }
  const yushangBasis=yushangRaw.sector_basis;
  if(yushangBasis==='industry'||yushangBasis==='etf'){
    yushangResult.sectors=yushangRows(yushangRaw.sectors,yushangItem=>{
      const yushangCode=yushangText(yushangItem?.code,32),yushangName=yushangText(yushangItem?.name,80),yushangSource=yushangText(yushangItem?.source,80);
      const yushangAt=yushangTime(yushangItem?.as_of),yushangPct=yushangNumber(yushangItem?.pct),yushangProxy=yushangText(yushangItem?.proxy,32);
      return yushangCode&&yushangName&&yushangSource&&yushangAt&&yushangPct!=null&&(yushangBasis==='etf'?yushangProxy:!yushangProxy)
        ? {code:yushangCode,name:yushangName,source:yushangSource,asOf:yushangAt,pct:yushangPct,proxy:yushangProxy}:null;
    },300);
    if(yushangResult.sectors.length)yushangResult.sectorBasis=yushangBasis;
  }
  for(const yushangKey of ['zt','zb','dt']){
    const yushangPool=yushangRaw[yushangKey],yushangTotal=yushangCount(yushangPool?.total);
    const yushangScope=yushangText(yushangPool?.scope,100),yushangSource=yushangText(yushangPool?.source,80),yushangAt=yushangTime(yushangPool?.as_of);
    if(yushangTotal==null||!yushangScope||!yushangSource||!(/^[a-f0-9]{64}$/i.test(yushangPool?.digest||''))||yushangPool.as_of!==null&&yushangAt==null)continue;
    // as_of=null 只表示源未提供行情时刻；带摘要的归档响应是服务端跨缓存复采之后的结果。
    const yushangLeaders=yushangRows(yushangPool.leaders,yushangItem=>{
      const yushangRowData=yushangRow(yushangItem);
      return yushangRowData?.lbc>0?{code:yushangRowData.code,name:yushangRowData.name,lbc:yushangRowData.lbc}:null;
    },300);
    const yushangHighest=yushangLeaders[0]?.lbc;
    yushangResult[yushangKey]={total:yushangTotal,scope:yushangScope,source:yushangSource,asOf:yushangAt,
      leaders:yushangLeaders.length<=yushangTotal&&yushangLeaders.every(yushangItem=>yushangItem.lbc===yushangHighest)?yushangLeaders:[]};
  }
  const yushangRate=yushangNumber(yushangRaw.zb_rate),{zt:yushangZt,zb:yushangZb}=yushangResult;
  // 同批次由归档服务验证；两个池的来源名称不必相同，也不能由客户端自行推定融合。
  if(yushangRate!=null&&yushangRate>=0&&yushangRate<=100&&yushangZt&&yushangZb&&yushangZt.total+yushangZb.total>0&&
    yushangZt.scope===yushangZb.scope&&
    Math.abs(yushangRate-100*yushangZb.total/(yushangZt.total+yushangZb.total))<.051)yushangResult.zbRate=yushangRate;
  yushangResult.hasData=!!(yushangResult.indices.length||yushangResult.breadth||yushangResult.amount!=null||yushangResult.sectors.length||yushangResult.zt||yushangResult.zb||yushangResult.dt);
  if(yushangResult.status==='ready'&&(!yushangResult.indices.length||!yushangResult.breadth||yushangResult.amount==null||!yushangResult.sectors.length||
    !yushangZt||!yushangZb||!yushangResult.dt||yushangZt.total>0&&!yushangZt.leaders.length||yushangZt.total+yushangZb.total>0&&yushangResult.zbRate==null))
    yushangResult.status='partial';
  return yushangResult;
}
export function yushangCreateCloseReader(yushangFetch,yushangScope,yushangNow=Date.now){
  let yushangState=null;
  const yushangCurrent=()=>{
    const yushangKey=yushangScope();
    if(yushangState?.key!==yushangKey)yushangState={key:yushangKey,data:new Map(),pending:new Map()};
    return yushangState;
  };
  return {reset:()=>{yushangState=null;},peek:yushangDay=>yushangClosePath(yushangDay,yushangNow())?yushangCurrent().data.get(yushangDay)??null:null,
    async read(yushangDay){
      const yushangPath=yushangClosePath(yushangDay,yushangNow());
      if(!yushangPath)return {data:null,issue:'仅可查看最近 30 个自然日的战报。'};
      const yushangSlot=yushangCurrent();
      if(yushangSlot.pending.has(yushangDay))return yushangSlot.pending.get(yushangDay);
      const yushangPromise=(async()=>{
        let yushangData=null,yushangIssue='';
        if(yushangSlot!==yushangCurrent())return null;
        try{
          yushangData=yushangCloseResult(await yushangFetch(yushangPath),yushangDay,yushangNow());
          if(!yushangData)yushangIssue='主服务未返回该日可核实的盘后快照。';
        }catch(yushangError){
          const yushangStatus=Number(yushangError?.status??/^HTTP (\d{3})\b/.exec(String(yushangError?.message||''))?.[1]);
          yushangIssue=[404,405,501].includes(yushangStatus)?'当前主服务未提供盘后归档。':[401,403].includes(yushangStatus)?'请检查主服务的访问权限。':'盘后归档暂时读不到，请稍后重试。';
        }
        if(yushangSlot!==yushangCurrent()||!yushangClosePath(yushangDay,yushangNow()))return null;
        const yushangOld=yushangSlot.data.get(yushangDay);
        if(yushangData&&(!yushangOld||yushangData.revision>yushangOld.revision||
          yushangData.revision===yushangOld.revision&&yushangData.hasData&&yushangData.collectedAt>=yushangOld.collectedAt)){
          for(const yushangCachedDay of yushangSlot.data.keys())if(!yushangClosePath(yushangCachedDay,yushangNow()))yushangSlot.data.delete(yushangCachedDay);
          // 更高修订可以撤回已被后续观察推翻的数字；网络失败不把旧数据标为过期。
          if(yushangData.hasData||yushangData.revision>0)yushangSlot.data.set(yushangDay,yushangData);
          return {data:yushangData,issue:''};
        }
        return {data:yushangOld||yushangData,issue:yushangIssue||(yushangOld?.hasData&&!yushangData?.hasData?'主服务暂未返回新的可核实快照。':'')};
      })().finally(()=>yushangSlot.pending.delete(yushangDay));
      yushangSlot.pending.set(yushangDay,yushangPromise);
      return yushangPromise;
    }};
}
export function yushangAstockLatest(){
  let yushangSequence=0;
  return {invalidate:()=>{++yushangSequence;},start:()=>{
    const yushangId=++yushangSequence;
    return ()=>yushangId===yushangSequence;
  }};
}
