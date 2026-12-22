/* Desktop notification candidates only. Data reads are injected by the main service. */
const YUSHANG_MINUTE=60e3, YUSHANG_QUOTE_AGE=120e3, YUSHANG_POOL_INTERVAL=75e3;
const YUSHANG_ZONE=8*3600e3, YUSHANG_DAY=24*3600e3;
const YUSHANG_STATES={up:'涨停',down:'跌停',broken:'炸板'};

function yushangDateKey(yushangValue){
  if(typeof yushangValue!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(yushangValue))return false;
  const yushangTime=Date.parse(yushangValue+'T00:00:00Z');
  return Number.isFinite(yushangTime)&&new Date(yushangTime).toISOString().slice(0,10)===yushangValue;
}
function yushangTime(yushangValue){
  if(typeof yushangValue!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(yushangValue)
      ||!yushangDateKey(yushangValue.slice(0,10)))return NaN;
  return Date.parse(yushangValue);
}
function yushangCn(yushangAt){
  const yushangDate=new Date(yushangAt+YUSHANG_ZONE);
  const yushangDayOfWeek=yushangDate.getUTCDay();
  const yushangMinute=yushangDate.getUTCHours()*60+yushangDate.getUTCMinutes();
  return {date:yushangDate.toISOString().slice(0,10), day:yushangDayOfWeek,
    session:yushangDayOfWeek===0||yushangDayOfWeek===6?0:
      yushangMinute>=570&&yushangMinute<690?1:yushangMinute>=780&&yushangMinute<900?2:0};
}
function yushangSameSession(yushangAt,yushangCnNow){
  if(!Number.isFinite(yushangAt))return false;
  const yushangStamp=yushangCn(yushangAt);
  return !!yushangCnNow.session&&yushangStamp.date===yushangCnNow.date&&yushangStamp.session===yushangCnNow.session;
}
function yushangFresh(yushangAt,yushangNow,yushangCnNow){
  return yushangAt<=yushangNow&&yushangAt>=yushangNow-YUSHANG_QUOTE_AGE&&yushangSameSession(yushangAt,yushangCnNow);
}
function yushangClockText(yushangAt){
  const yushangDisplay=new Date(yushangAt+YUSHANG_ZONE).toISOString();
  return yushangDisplay.slice(0,10)+' '+yushangDisplay.slice(11,16)+'（北京时间）';
}
function yushangPublicTitle(yushangValue){
  if(typeof yushangValue!=='string')return '';
  return yushangValue.slice(0,300).normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu,' ')
    .replace(/(?:[a-z][a-z\d+.-]*:\/\/|www\.)\S+/gi,' ')
    .replace(/\b(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/:?#]\S*)?/gi,' ')
    .replace(/(?:\S+@|@)\S*/g,' ')
    .replace(/(?:\b(?:authorization|bearer|(?:x[-_ ]?)?api[-_ ]?key|token|secret|password|webhook)\b|访问密钥|密钥|口令|密码|凭证)\s*[:：=]\s*\S+/giu,' ')
    .replace(/[^\p{L}\p{N} \-—、，,.。；;：:（）()％%+]/gu,' ')
    .replace(/\s+/g,' ').trim().slice(0,100);
}
function yushangFingerprint(yushangText){
  let yushangHash=2166136261;
  for(let yushangI=0;yushangI<yushangText.length;yushangI++)
    yushangHash=Math.imul(yushangHash^yushangText.charCodeAt(yushangI),16777619);
  return (yushangHash>>>0).toString(36);
}
function yushangSymbol(yushangValue){
  if(typeof yushangValue!=='string')return null;
  const yushangMatch=/^(?:(sh|sz|bj))?([0-9]{6})(?:\.(sh|ss|sz|bj))?$/i.exec(yushangValue.trim());
  if(!yushangMatch||yushangMatch[1]&&yushangMatch[3])return null;
  const yushangCode=yushangMatch[2];
  const yushangExchange=/^(?:600|601|603|605|688|689)/.test(yushangCode)?'sh':
    /^(?:000|001|002|003|300|301)/.test(yushangCode)?'sz':/^(?:4|8|920)/.test(yushangCode)?'bj':null;
  const yushangExplicit=(yushangMatch[1]||yushangMatch[3]||'').toLowerCase().replace(/^ss$/,'sh');
  return yushangExchange&&(!yushangExplicit||yushangExplicit===yushangExchange)?yushangExchange+yushangCode:null;
}
function yushangTargets(yushangCtx){
  const yushangResult=new Set();
  for(const yushangList of [yushangCtx.positions,yushangCtx.watch])for(const yushangRow of Array.isArray(yushangList)?yushangList:[]){
    const yushangSym=yushangSymbol(typeof yushangRow==='string'?yushangRow:yushangRow?.code);
    if(yushangSym)yushangResult.add(yushangSym);
  }
  return yushangResult;
}
function yushangCents(yushangValue){
  if(!Number.isFinite(yushangValue)||yushangValue<=0||yushangValue>1e7)return null;
  const yushangCent=Math.round(yushangValue*100);
  return yushangCent>0&&Math.abs(yushangValue*100-yushangCent)<1e-6?yushangCent:null;
}
function yushangReadQuote(yushangQuotes,yushangSym,yushangSince,yushangNow,yushangCnNow){
  const yushangRow=yushangQuotes?.get?.(yushangSym);
  if(yushangSymbol(yushangRow?.symbol)!==yushangSym||yushangRow.currency!=='CNY'||yushangRow.price_basis!=='source_snapshot'
      ||yushangRow.stale!==false||yushangRow.simulated||yushangRow.halted||yushangRow.suspended||yushangRow.tradable===false
      ||yushangRow.is_trading===false||yushangRow.volume!=null&&!(yushangRow.volume>0))return null;
  const yushangAt=yushangTime(yushangRow.quote_time);
  const yushangPrice=yushangCents(yushangRow.price), yushangPrev=yushangCents(yushangRow.prev_close);
  const yushangHigh=yushangCents(yushangRow.high), yushangLow=yushangCents(yushangRow.low);
  if(yushangAt<yushangSince||!yushangFresh(yushangAt,yushangNow,yushangCnNow)||!yushangPrice||!yushangPrev
      ||!yushangHigh||!yushangLow||yushangPrice>yushangHigh||yushangPrice<yushangLow)return null;
  const yushangUp=yushangCents(yushangRow.limit_up), yushangDown=yushangCents(yushangRow.limit_down);
  return {at:yushangAt,price:yushangPrice,prev:yushangPrev,high:yushangHigh,
    up:yushangUp>yushangPrev&&yushangUp>=yushangHigh?yushangUp:null,
    down:yushangDown>0&&yushangDown<yushangPrev&&yushangDown<=yushangLow?yushangDown:null,
    name:yushangPublicTitle(yushangRow.name)};
}
function yushangHolidayOpen(yushangMeta,yushangDate){
  const yushangYear=+yushangDate.slice(0,4);
  return ['ok','partial'].includes(yushangMeta?.status)&&yushangDateKey(yushangMeta.from_date)&&yushangDateKey(yushangMeta.to_date)
    &&yushangMeta.from_date<=yushangDate&&yushangDate<=yushangMeta.to_date
    &&Array.isArray(yushangMeta.covered_years)&&Array.isArray(yushangMeta.missing_years)
    &&[...yushangMeta.covered_years,...yushangMeta.missing_years].every(Number.isInteger)
    &&!yushangMeta.covered_years.some(yushangCovered=>yushangMeta.missing_years.includes(yushangCovered))
    &&(yushangMeta.status!=='ok'||!yushangMeta.missing_years.length)&&yushangMeta.covered_years.includes(yushangYear)
    &&Array.isArray(yushangMeta.closed_dates)&&yushangMeta.closed_dates.every(yushangClosed=>yushangDateKey(yushangClosed)
      &&yushangClosed>=yushangMeta.from_date&&yushangClosed<=yushangMeta.to_date&&yushangMeta.covered_years.includes(+yushangClosed.slice(0,4)))
    &&!yushangMeta.closed_dates.includes(yushangDate);
}
function yushangPoolRows(yushangData,yushangKind,yushangCnNow,yushangNow){
  // Fetch time can expire a pool, but it is never used as a market observation/event time.
  if(yushangData?.source!=='eastmoney_'+yushangKind+'_pool'||yushangData.trade_date!==yushangCnNow.date
      ||yushangData.stale!==false||yushangData.partial!==false||yushangData.status!=='ok'
      ||!yushangFresh(yushangTime(yushangData.updated_at),yushangNow,yushangCnNow)
      ||!Array.isArray(yushangData.pool)||yushangData.pool.length!==yushangData.total)return new Map();
  const yushangRows=new Map(), yushangFetched=yushangTime(yushangData.updated_at);
  const yushangFirstTrade=Date.parse(yushangCnNow.date+'T09:25:00+08:00');
  for(const yushangRow of yushangData.pool){
    const yushangSym=yushangSymbol(yushangRow?.code);
    if(!yushangSym||yushangRow.market!==yushangSym.slice(0,2)||yushangRows.has(yushangSym))return new Map();
    const yushangSourceClock=yushangKind==='zb'?yushangRow.fbt:yushangRow.lbt??(yushangRow.zbc===0?yushangRow.fbt:null);
    const yushangAt=typeof yushangSourceClock==='string'&&/^\d{6}$/.test(yushangSourceClock)?
      yushangTime(yushangCnNow.date+'T'+yushangSourceClock.replace(/(..)(..)(..)/,'$1:$2:$3')+'+08:00'):NaN;
    yushangRows.set(yushangSym,{row:yushangRow,at:yushangAt>=yushangFirstTrade&&yushangAt<=yushangFetched?yushangAt:NaN});
  }
  return yushangRows;
}
function yushangSliceEnd(yushangCnNow){
  return Date.parse(yushangCnNow.date+'T'+(yushangCnNow.session===1?'11:30':'15:00')+':00+08:00');
}

// The shared factory options may include storage; only the dispatcher persists delivery keys.
export function yushangCreateMarketAlerts({emit,has,now=Date.now,get}){
  let yushangActive=null;
  const yushangReset=()=>{yushangActive=null;};
  const yushangValid=(yushangScope,yushangCtx,yushangKind)=>yushangActive===yushangScope
    &&yushangCtx.valid()===true&&has(yushangKind);
  const yushangGet=async yushangPath=>{try{return await get(yushangPath);}catch{return null;}};
  function yushangLoadDay(yushangScope,yushangDate){
    if(yushangScope.date===yushangDate)return;
    yushangScope.date=yushangDate;
    yushangScope.holiday=null; yushangScope.pools=null;
    // Persisting send dedupe (not holdings/quote observations) is the dispatcher's responsibility.
    yushangScope.rows=new Map();
  }
  function yushangEmit(yushangEvent){
    try{ Promise.resolve(emit(yushangEvent)).catch(()=>{}); }catch{ /* Delivery and retries belong to the dispatcher. */ }
  }
  async function yushangCalendar(yushangScope,yushangCtx,yushangNow){
    const yushangLead=yushangCtx.prefs?.calendarMinutes;
    const yushangAhead=(Number.isInteger(yushangLead)&&yushangLead>=1&&yushangLead<=1440?yushangLead:15)*YUSHANG_MINUTE;
    const yushangMin=yushangCtx.prefs?.importance===5?5:4;
    if(!yushangScope.calendar||yushangScope.calendar.ahead!==yushangAhead||yushangScope.calendar.min!==yushangMin
        ||yushangNow>=yushangScope.calendar.next){
      const yushangStart=Math.floor(yushangNow/YUSHANG_MINUTE)*YUSHANG_MINUTE;
      const yushangEntry={ahead:yushangAhead,min:yushangMin,next:yushangStart+YUSHANG_MINUTE,items:[]};
      yushangScope.calendar=yushangEntry;
      const yushangParams=new URLSearchParams({from_at:new Date(yushangStart).toISOString(),
        to_at:new Date(yushangStart+yushangAhead+2*YUSHANG_MINUTE).toISOString(),importance:String(yushangMin),limit:'100'});
      const yushangData=await yushangGet('/v1/calendar?'+yushangParams);
      if(!yushangValid(yushangScope,yushangCtx,'calendar'))return;
      if(Array.isArray(yushangData?.items))yushangEntry.items=yushangData.items;
    }
    const yushangCheck=now();
    for(const [yushangKey,yushangExpiry] of yushangScope.calendarSent)if(yushangExpiry<=yushangCheck)yushangScope.calendarSent.delete(yushangKey);
    for(const yushangRow of yushangScope.calendar.items){
      if(!yushangValid(yushangScope,yushangCtx,'calendar'))return;
      if(yushangRow?.status!=='scheduled'||yushangRow.date_only!==false||yushangRow.actual_at!=null||yushangRow.actual_value!=null
          ||yushangRow.stale===true||yushangRow.simulated===true
          ||yushangRow.calendar_category==='holiday'||yushangRow.event_type==='event.market_holiday'
          ||!Number.isInteger(yushangRow.importance)||yushangRow.importance<yushangMin||yushangRow.importance>5)continue;
      const yushangAt=yushangTime(yushangRow.scheduled_at), yushangDue=yushangAt-yushangAhead;
      const yushangExpires=Math.min(yushangDue+2*YUSHANG_MINUTE,yushangAt);
      const yushangTitle=yushangPublicTitle(yushangRow.title);
      if(!yushangTitle||!Number.isFinite(yushangAt)||yushangDue<yushangCtx.since||yushangCheck<yushangDue||yushangCheck>=yushangExpires)continue;
      const yushangKey='calendar:'+yushangAt+':'+yushangFingerprint(yushangTitle+'|'+yushangPublicTitle(yushangRow.currency));
      if(yushangScope.calendarSent.has(yushangKey))continue;
      const yushangGuard=()=>yushangValid(yushangScope,yushangCtx,'calendar')&&now()<yushangExpires;
      yushangScope.calendarSent.set(yushangKey,yushangExpires);
      const yushangText=yushangTitle+' 计划于 '+yushangClockText(yushangAt)+' 发布或举行。';
      yushangEmit({kind:'calendar',key:yushangKey,at:yushangDue,expires:yushangExpires,title:'重要财经日历预告',
        notice:yushangText,summary:yushangText+' 以原日程临时调整为准。',guard:yushangGuard});
    }
  }
  async function yushangLimits(yushangScope,yushangCtx,yushangNow){
    const yushangStart=yushangCn(yushangNow), yushangSyms=yushangTargets(yushangCtx);
    if(!yushangStart.session||!yushangSyms.size)return;
    if(![...yushangSyms].some(yushangSym=>yushangReadQuote(yushangCtx.quotes,yushangSym,yushangCtx.since,yushangNow,yushangStart)))return;
    yushangLoadDay(yushangScope,yushangStart.date);
    if(!yushangScope.holiday||yushangNow>=yushangScope.holiday.next){
      const yushangUrl='/v1/calendar?event_type=event.market_holiday&market=cn&from_at='+yushangStart.date+'&to_at='+yushangStart.date+'&limit=500';
      const yushangData=await yushangGet(yushangUrl);
      if(!yushangValid(yushangScope,yushangCtx,'limit'))return;
      const yushangOpen=yushangHolidayOpen(yushangData?.cn_holiday,yushangStart.date);
      yushangScope.holiday={open:yushangOpen,next:now()+(yushangOpen?3600e3:5*YUSHANG_MINUTE)};
    }
    if(!yushangScope.holiday.open||!yushangSameSession(now(),yushangStart))return;
    const yushangPoolAt=now();
    const yushangQuotes=[...yushangTargets(yushangCtx)].filter(yushangSym=>yushangSyms.has(yushangSym))
      .map(yushangSym=>yushangReadQuote(yushangCtx.quotes,yushangSym,yushangCtx.since,yushangPoolAt,yushangStart)).filter(Boolean);
    if(!yushangQuotes.length)return;
    if(yushangQuotes.some(yushangQuote=>!yushangQuote.up)
        &&(yushangScope.pools?.session!==yushangStart.session||yushangPoolAt>=yushangScope.pools.next)){
      const [yushangUp,yushangBreak]=await Promise.all([yushangGet('/v1/astock/zt?date='+yushangStart.date),yushangGet('/v1/astock/zb?date='+yushangStart.date)]);
      if(!yushangValid(yushangScope,yushangCtx,'limit'))return;
      yushangScope.pools={session:yushangStart.session,next:yushangPoolAt+YUSHANG_POOL_INTERVAL,up:yushangUp,broken:yushangBreak};
    }
    const yushangCheck=now();
    if(!yushangSameSession(yushangCheck,yushangStart))return;
    const yushangUpRows=yushangPoolRows(yushangScope.pools?.up,'zt',yushangStart,yushangCheck);
    const yushangBrokenRows=yushangPoolRows(yushangScope.pools?.broken,'zb',yushangStart,yushangCheck);
    const yushangStillWatched=yushangTargets(yushangCtx);
    for(const yushangSym of yushangSyms){
      if(!yushangValid(yushangScope,yushangCtx,'limit'))return;
      if(!yushangStillWatched.has(yushangSym))continue;
      const yushangQuote=yushangReadQuote(yushangCtx.quotes,yushangSym,yushangCtx.since,yushangCheck,yushangStart);
      if(!yushangQuote)continue;
      const yushangPrevious=yushangScope.rows.get(yushangSym);
      if(yushangPrevious?.price&&(yushangPrevious.at>yushangQuote.at
          ||yushangPrevious.at===yushangQuote.at&&yushangPrevious.price!==yushangQuote.price))continue;
      const yushangPrior=yushangPrevious?.price&&yushangPrevious.at<yushangQuote.at
        &&yushangPrevious.at>=yushangCtx.since&&yushangFresh(yushangPrevious.at,yushangCheck,yushangStart)?yushangPrevious:null;
      const {row:yushangZt,at:yushangSeal}=yushangUpRows.get(yushangSym)||{};
      const {row:yushangZb,at:yushangFirst}=yushangBrokenRows.get(yushangSym)||{};
      const yushangZtPrice=yushangCents(yushangZt?.price), yushangZbLimit=yushangCents(yushangZb?.limit_price);
      const yushangZbPrice=yushangCents(yushangZb?.price);
      const yushangZtEvidence=yushangZtPrice===yushangQuote.price&&yushangZtPrice===yushangQuote.high
        &&yushangZtPrice>yushangQuote.prev&&yushangSeal<=yushangQuote.at?yushangZtPrice:null;
      const yushangZbEvidence=yushangZbLimit===yushangQuote.high&&yushangZbLimit>yushangQuote.prev
        &&yushangZbPrice>0&&yushangZbPrice<yushangZbLimit&&Number.isInteger(yushangZb?.zbc)&&yushangZb.zbc>0
        &&yushangFirst<=yushangQuote.at?yushangZbLimit:null;
      const yushangBounds=new Set([yushangQuote.up,yushangZtEvidence,yushangZbEvidence,
        yushangPrevious?.upper>=yushangQuote.high?yushangPrevious.upper:null].filter(Boolean));
      const yushangUpper=yushangBounds.size===1?[...yushangBounds][0]:null;
      let yushangKind=null, yushangAt=yushangQuote.at;
      if(yushangBounds.size<=1&&yushangQuote.down===yushangQuote.price&&yushangPrior?.price>yushangQuote.price)yushangKind='down';
      else if(yushangUpper===yushangQuote.price){
        if(yushangZtEvidence&&yushangSeal>=yushangCtx.since&&yushangFresh(yushangSeal,yushangCheck,yushangStart)){
          yushangKind='up'; yushangAt=yushangSeal;
        }else if(yushangPrior?.price<yushangUpper)yushangKind='up';
      }else if(yushangUpper&&yushangQuote.price<yushangUpper){
        const yushangTransition=yushangPrior?.price===yushangUpper
          &&(yushangQuote.up||yushangPrior.upper===yushangUpper||yushangZbEvidence&&yushangFirst<=yushangPrior.at);
        // First seal isn't the breaking timestamp. If both it and the corroborating under-limit quote
        // are new, the latter is the observation time, not a claim of the exact moment the seal broke.
        const yushangNewBreak=yushangZbEvidence&&yushangFirst>=yushangCtx.since
          &&yushangFresh(yushangFirst,yushangCheck,yushangStart)&&yushangZbPrice===yushangQuote.price;
        if(yushangTransition||yushangNewBreak)yushangKind='broken';
      }
      const yushangSent=yushangPrevious?.sent||[];
      const yushangAfter={at:yushangQuote.at,price:yushangQuote.price,upper:yushangUpper,sent:yushangSent};
      yushangScope.rows.set(yushangSym,yushangAfter);
      if(!yushangKind||yushangSent.includes(yushangKind))continue;
      const yushangExpires=Math.min(yushangAt+YUSHANG_QUOTE_AGE,yushangSliceEnd(yushangStart));
      if(yushangCheck>=yushangExpires)continue;
      yushangAfter.sent=[...yushangSent,yushangKind];
      const yushangCode=yushangSym.slice(2), yushangLabel=YUSHANG_STATES[yushangKind];
      const yushangSubject=yushangQuote.name&&yushangQuote.name!==yushangCode?yushangQuote.name+'（'+yushangCode+'）':yushangCode;
      const yushangText=yushangSubject+' '+yushangLabel+' · '+yushangClockText(yushangQuote.at)+'报价';
      const yushangGuard=()=>{
        const yushangCurrent=now();
        if(!yushangValid(yushangScope,yushangCtx,'limit')||yushangCurrent>=yushangExpires
            ||!yushangTargets(yushangCtx).has(yushangSym))return false;
        const yushangLatest=yushangReadQuote(yushangCtx.quotes,yushangSym,yushangCtx.since,yushangCurrent,yushangStart);
        if(!yushangLatest||yushangLatest.at<yushangQuote.at)return false;
        if(yushangKind==='broken')return yushangLatest.price<yushangUpper&&yushangLatest.high===yushangUpper;
        return yushangLatest.price===yushangQuote.price&&(yushangKind==='down'?
          yushangLatest.down===yushangQuote.price:yushangLatest.high===yushangUpper);
      };
      yushangEmit({kind:'limit',key:'limit:'+yushangStart.date+':'+yushangSym+':'+yushangKind,at:yushangAt,expires:yushangExpires,
        title:'盘中'+yushangLabel+'提醒',notice:yushangText,summary:yushangText,detail:yushangText+' · '+(yushangQuote.price/100).toFixed(2)+' 元',
        codes:[yushangCode],guard:yushangGuard,cooldownMs:YUSHANG_DAY});
    }
  }
  function yushangPoll(yushangCtx){
    const yushangNow=now();
    if(typeof yushangCtx?.owner!=='string'||!yushangCtx.owner||yushangCtx.owner.length>256||!Number.isFinite(yushangCtx.since)
        ||yushangCtx.since<0||yushangCtx.since>yushangNow||!Number.isFinite(yushangNow)||yushangCtx.valid?.()!==true)return Promise.resolve();
    if(!has('calendar')&&!has('limit')){yushangReset();return Promise.resolve();}
    if(yushangActive?.owner!==yushangCtx.owner||yushangActive.since!==yushangCtx.since)
      yushangActive={owner:yushangCtx.owner,since:yushangCtx.since,calendarSent:new Map(),rows:new Map()};
    const yushangScope=yushangActive, yushangTasks=[];
    for(const [yushangKind,yushangWork] of [['calendar',yushangCalendar],['limit',yushangLimits]]){
      if(!has(yushangKind))continue;
      const yushangRunKey='run_'+yushangKind;
      if(!yushangScope[yushangRunKey]){
        yushangScope[yushangRunKey]=Promise.resolve().then(()=>{
          if(yushangValid(yushangScope,yushangCtx,yushangKind))return yushangWork(yushangScope,yushangCtx,yushangNow);
        }).finally(()=>{yushangScope[yushangRunKey]=null;});
      }
      yushangTasks.push(yushangScope[yushangRunKey]);
    }
    return Promise.all(yushangTasks);
  }
  return {poll:yushangPoll,reset:yushangReset};
}
