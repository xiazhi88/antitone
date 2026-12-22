// Desktop-only coordinator. Inputs are already available on the desktop. No AI, credentials,
// write APIs or server-side subscriptions. A source or configuration change cancels old work.
import { yushangCreateDispatch } from './yushang-notify-dispatch.js';
import { yushangCreateNewsAlerts } from './yushang-notify-news.js';
import { yushangCreateReports } from './yushang-notify-reports.js';
import { yushangCreateRisk } from './yushang-notify-risk.js';
import { yushangCreateMarketAlerts } from './yushang-notify-market.js';

export const YUSHANG_NOTIFY_NAMES=Object.freeze({
  watch:'自选／持仓新闻',price:'价格／涨跌幅预警',research:'研报完成',briefing:'个人简报',flash:'盘中快评',
  pre:'市场早报',midday:'市场午报',post:'市场晚报',close:'盘后战报',major:'重大财经情报',sector:'行业题材异动',
  calendar:'财经日历',holding:'持仓重要新闻',watchlist:'自选重要新闻',industry:'关注行业',chain:'产业链关联',
  intel:'情报规则',pct:'涨跌幅预警',tp:'持仓止盈',sl:'持仓止损',move:'快速异动',limit:'涨跌停与炸板',
  common:'共同风险',weight:'仓位集中',dayloss:'组合日内亏损',drawdown:'组合回撤',taskfail:'AI 任务失败',offline:'离线摘要',
});
const YUSHANG_NOTIFY_PLATFORMS=['wecom','feishu','dingtalk'];
export function yushangNotifySlot(yushangPlatform){
  return YUSHANG_NOTIFY_PLATFORMS.includes(yushangPlatform)?`__pulse_selfhosted_saved_webhook_${yushangPlatform}__`:'';
}
export function yushangNotifyKinds(yushangList){
  return Array.isArray(yushangList)?Object.keys(YUSHANG_NOTIFY_NAMES).filter(yushangName=>yushangList.includes(yushangName)):[];
}
export function yushangNotifyPrefs(yushangRaw){
  const yushangInput=yushangRaw||{},yushangRisk=yushangInput.risk||{};
  const yushangIn=(yushangValue,yushangRange)=>yushangRange.includes(yushangValue)?yushangValue:yushangRange[0];
  const yushangNumber=(yushangValue,yushangDefault,yushangMin=0.1,yushangMax=100)=>Number.isFinite(yushangValue)&&yushangValue>=yushangMin&&yushangValue<=yushangMax?yushangValue:yushangDefault;
  const yushangInterests=Array.isArray(yushangInput.interests)?yushangInput.interests:[];
  return {level:yushangIn(yushangInput.level,['minimal','standard','detail']),
    report:yushangIn(yushangInput.report,['notice','summary','full']),importance:yushangInput.importance===5?5:4,
    offline:yushangInput.offline===true,catchup:yushangInput.catchup===true,
    mergeMinutes:yushangNumber(Number.isInteger(yushangInput.mergeMinutes)?yushangInput.mergeMinutes:null,30,0,240),
    interests:[...new Set(yushangInterests.filter(yushangVal=>typeof yushangVal==='string'&&/^[\p{L}\p{N} ._+&-]{1,32}$/u.test(yushangVal)).map(yushangVal=>yushangVal.trim()).filter(Boolean))].slice(0,20),
    privacy:Object.fromEntries(['cost','shares','pnl','account'].map(yushangField=>[yushangField,yushangInput.privacy?.[yushangField]===true])),
    risk:{mode:yushangIn(yushangRisk.mode,['none','cash','total']),amount:yushangNumber(yushangRisk.amount,0,0,1e12),
      single:yushangNumber(yushangRisk.single,30),sector:yushangNumber(yushangRisk.sector,50),daily:yushangNumber(yushangRisk.daily,5),
      drawdown:yushangNumber(yushangRisk.drawdown,10),move:yushangNumber(yushangRisk.move,3)},
    calendarMinutes:yushangNumber(Number.isInteger(yushangInput.calendarMinutes)?yushangInput.calendarMinutes:null,15,1,1440)};
}
export function yushangNotifyRoutes(yushangList,yushangPrimary,yushangDraft=false){
  if(!Array.isArray(yushangList))return [];
  return YUSHANG_NOTIFY_PLATFORMS.filter(yushangName=>yushangName!==yushangPrimary).flatMap(yushangPlatform=>{
    const yushangMatches=yushangList.filter(yushangRow=>yushangRow?.platform===yushangPlatform);
    if(yushangMatches.length!==1)return [];
    const {url:yushangUrl,kinds:yushangKinds}=yushangMatches[0];
    if(!yushangDraft&&yushangUrl!==yushangNotifySlot(yushangPlatform))return [];
    return [{platform:yushangPlatform,url:yushangUrl,kinds:yushangNotifyKinds(yushangKinds)}];
  });
}
export function yushangNotifyMasked(yushangPush){
  return {...yushangPush,url:yushangPush.url?'__pulse_selfhosted_saved_webhook__':'',
    yushang_routes:yushangPush.yushang_routes.map(yushangItem=>({...yushangItem,url:yushangNotifySlot(yushangItem.platform)}))};
}
export function yushangNotifyDisclosure(yushangCfg){
  const yushangPrefs=yushangCfg.yushang_prefs;
  const yushangWhat={cost:'成本',shares:'数量',pnl:'盈亏金额',account:'账户金额'};
  const yushangPrivate=Object.keys(yushangWhat).filter(yushangKey=>yushangPrefs.privacy[yushangKey]).map(yushangKey=>yushangWhat[yushangKey]);
  const yushangChannels=[yushangCfg,...yushangCfg.yushang_routes].filter(yushangRow=>yushangRow.kinds.length);
  const yushangNames={wecom:'企业微信',feishu:'飞书',dingtalk:'钉钉'};
  const yushangSubscriptions=yushangChannels.map(yushangRow=>yushangNames[yushangRow.platform]+'：'+yushangRow.kinds.map(yushangName=>YUSHANG_NOTIFY_NAMES[yushangName]).join('、'));
  return ['确定启用以下群机器人订阅？群内所有成员均可能看到消息。',...yushangSubscriptions,
    '所有渠道共用隐私设置。可能包含关注或持仓标的、行情、仓位比例及任务状态。',
    yushangPrivate.length?'允许展示：'+yushangPrivate.join('、')+'。':'不展示持仓成本、数量、盈亏金额或账户金额。',
    yushangPrefs.level!=='minimal'?'将按订阅发送新闻及已有分析内容，请仅使用可信群。':'',
    yushangPrefs.report==='full'?'市场报告将按段发送全文，请确认有权分享。':yushangPrefs.report==='summary'?'市场报告将附原文摘录。':'',
    yushangPrefs.catchup||yushangPrefs.offline?'开启的补发仅处理订阅生效后错过的内容。':'',
    '只在桌面运行时发送，不额外调用模型。'].filter(Boolean).join('\n');
}

// Never pass an unstructured model error or an entire private report to a destination.
export function yushangTaskEvent(yushangKind,yushangInfo,yushangNotice,yushangNow,yushangOptions={}){
  if(!yushangNotice)return null;
  const yushangData=yushangInfo||{};
  const yushangEvent={kind:yushangKind,key:yushangKind+':'+(yushangData.eventId||[yushangData.type,yushangData.date,yushangData.code,yushangData.trigger,yushangData.rule,yushangData.value].join(':')),
    title:YUSHANG_NOTIFY_NAMES[yushangKind],notice:yushangNotice,at:yushangNow,expires:yushangOptions.yushangExpires||yushangNow+600000,
    guard:yushangOptions.yushangGuard};
  const yushangExcerpt=(yushangValue,yushangLimit)=>typeof yushangValue==='string'?[...yushangValue.trim()].slice(0,yushangLimit).join(''):'';
  if(yushangKind==='flash'){
    yushangEvent.summary=yushangExcerpt(yushangData.analysis,340);
    yushangEvent.detail=yushangExcerpt(yushangData.analysis,700);
  }else if(yushangKind==='research'){
    const yushangLine=yushangExcerpt(yushangData.thesis,260),yushangRisk=yushangExcerpt(yushangData.risk,140);
    if(yushangLine){
      yushangEvent.summary=yushangData.code+' · '+yushangLine;
      yushangEvent.detail=yushangEvent.summary+(yushangRisk?'\n关注风险：'+yushangRisk:'');
    }
  }else if(yushangKind==='briefing'&&yushangData.analysis){
    yushangEvent.summary=yushangData.date+' · '+yushangExcerpt(yushangData.analysis,200);
    yushangEvent.detail=yushangData.date+' · '+yushangExcerpt(yushangData.analysis,480);
  }else if(yushangKind==='price'&&yushangData.rule==='pct')yushangEvent.kinds=['price','pct'];
  return yushangEvent;
}

export function yushangCreateCenter(yushangDeps){
  const {context:yushangContext,read:yushangRead,record:yushangRecord,storage:yushangStorage,now:yushangNow,send:yushangSend}=yushangDeps;
  const yushangDispatch=yushangCreateDispatch({getContext:yushangContext,send:yushangSend,storage:yushangStorage,now:yushangNow,record:yushangRecord});
  const yushangHas=yushangKind=>yushangDispatch.has(yushangKind);
  const yushangEmit=yushangEvent=>{
    if(!yushangEvent||!yushangEvent.kind)return null;
    const yushangCurrent=yushangContext();
    if(!yushangCurrent.ready||!yushangCurrent.allowed||!yushangCurrent.cfg.enabled)return null;
    try{
      const yushangDelivery=yushangDispatch.emit(yushangEvent);
      if(!yushangDelivery)return null;
      return Promise.resolve(yushangDelivery).then(yushangResult=>{
        if(yushangResult?.routes?.some(yushangRoute=>yushangRoute.outcome==='accepted')&&
          yushangCurrent.owner===yushangContext().owner&&yushangCurrent.version===yushangContext().version){
          try{yushangDeps.inbox?.(yushangEvent.kind,yushangEvent.at);}catch{}
        }
        return yushangResult;
      }).catch(()=>null);
    }catch{return null;}
  };
  const yushangCommon={emit:yushangEmit,has:yushangHas,storage:yushangStorage,now:yushangNow,get:yushangRead,isTradeDay:yushangDeps.isTradeDay};
  const yushangNews=yushangCreateNewsAlerts(yushangCommon),yushangRisk=yushangCreateRisk(yushangCommon);
  const yushangReports=yushangCreateReports(yushangCommon),yushangMarket=yushangCreateMarketAlerts(yushangCommon);
  function yushangSafe(yushangFn){
    try{return Promise.resolve(yushangFn()).catch(()=>null);}catch{return Promise.resolve(null);}
  }
  function yushangEach(yushangCtx,yushangFn){
    if(!yushangCtx?.owner||!yushangCtx.valid())return;
    return yushangSafe(()=>yushangFn(yushangCtx));
  }
  return {
    emit:yushangEmit,has:yushangHas,drain:()=>yushangDispatch.drain(),
    news:(yushangItem,yushangCtx)=>yushangEach(yushangCtx,yushangC=>yushangNews.news(yushangItem,yushangC)),
    hit:(yushangItem,yushangCtx)=>yushangEach(yushangCtx,yushangC=>yushangNews.hit(yushangItem,yushangC)),
    sample:yushangCtx=>yushangEach(yushangCtx,yushangC=>yushangRisk.sample(yushangC)),
    tick:(yushangItems,yushangCtx)=>yushangEach(yushangCtx,yushangC=>Promise.all([
      yushangSafe(()=>yushangReports.poll(yushangC)),yushangSafe(()=>yushangMarket.poll(yushangC)),
      yushangSafe(()=>{if(['sector','intel','offline'].some(yushangHas))yushangNews.pulse(yushangItems,yushangC);}),
    ])),
    reset:()=>{for(const yushangWork of [yushangNews,yushangRisk,yushangReports,yushangMarket])yushangWork.reset();},
  };
}
