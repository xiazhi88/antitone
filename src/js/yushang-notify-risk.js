// Desktop-only calculations. No network, timers, account/position storage, or app globals.
const YUSHANG_STORE = 'pulse_yushang_risk_v1';
const YUSHANG_AGE = 120_000;
const YUSHANG_WINDOW = 300_000;
const YUSHANG_MIN_MOVE = 15_000;
const YUSHANG_DAY = 86_400_000;
const YUSHANG_OFFSET = 8 * 3_600_000;
const YUSHANG_LIMIT = 200;
const YUSHANG_QUOTE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const yushangPositive = yushangValue => Number.isFinite(yushangValue) && yushangValue > 0;
const yushangClampThreshold = (yushangValue, yushangDefault) => Number.isFinite(yushangValue) && yushangValue >= 0.1 && yushangValue <= 100 ? yushangValue : yushangDefault;
const yushangAtLimit = (yushangValue, yushangLimit) => yushangValue != null && yushangValue + 1e-9 >= yushangLimit;
const yushangLocalDay = yushangAt => Math.floor((yushangAt + YUSHANG_OFFSET) / YUSHANG_DAY);
const yushangValidStamp = yushangAt => Number.isSafeInteger(yushangAt) && yushangAt > 0 && yushangAt < 8e15;

function yushangSession(yushangAt){
  const yushangLocal = yushangAt + YUSHANG_OFFSET;
  const yushangWeekday = new Date(yushangLocal).getUTCDay();
  if(yushangWeekday < 1 || yushangWeekday > 5) return 0;
  const yushangMinute = (yushangLocal % YUSHANG_DAY) / 60_000;
  return yushangMinute >= 570 && yushangMinute < 690 ? 1 : yushangMinute >= 780 && yushangMinute < 900 ? 2 : 0;
}

// Local equality marker, not security or anonymization. Never persist its raw input.
function yushangMark(yushangInput){
  const yushangText = JSON.stringify(yushangInput);
  let yushangA = 2166136261, yushangB = 0x9e3779b9;
  for(let yushangI = 0; yushangI < yushangText.length; yushangI++){
    const yushangChar = yushangText.charCodeAt(yushangI);
    yushangA = Math.imul(yushangA ^ yushangChar, 16777619);
    yushangB = Math.imul(yushangB ^ yushangChar, 2246822519);
    yushangB ^= yushangB >>> 13;
  }
  return [yushangA, yushangB].map(yushangPart => (yushangPart >>> 0).toString(16).padStart(8,'0')).join('');
}
const yushangIsMark = yushangValue => typeof yushangValue === 'string' && /^[a-f0-9]{16}$/.test(yushangValue);

function yushangDomesticSymbol(yushangCode){
  if(typeof yushangCode !== 'string') return null;
  const yushangParsed = /^(?:(sh|sz|bj))?(\d{6})(?:\.(sh|ss|sz|bj))?$/i.exec(yushangCode);
  if(!yushangParsed || (yushangParsed[1] && yushangParsed[3])) return null;
  const yushangNumber = yushangParsed[2];
  const yushangMarket = /^(?:600|601|603|605|688|689|5)/.test(yushangNumber) ? 'sh'
    : /^(?:000|001|002|003|300|301|1)/.test(yushangNumber) ? 'sz'
    : /^(?:4|8|920)/.test(yushangNumber) ? 'bj' : null;
  const yushangSpecified = (yushangParsed[1] || yushangParsed[3] || '').toLowerCase().replace(/^ss$/,'sh');
  return yushangMarket && (!yushangSpecified || yushangSpecified === yushangMarket) ? yushangMarket + yushangNumber : null;
}

function yushangReadQuote(yushangQuote, yushangSymbol, yushangAt, yushangDay, yushangTradingSession){
  if(typeof yushangQuote?.symbol !== 'string' || yushangQuote.symbol.toLowerCase() !== yushangSymbol ||
      yushangQuote.stale !== false || yushangQuote.currency !== 'CNY' || yushangQuote.price_basis !== 'source_snapshot' ||
      !yushangPositive(yushangQuote.price) || typeof yushangQuote.source !== 'string' ||
      !/^[a-z][a-z0-9_-]{0,47}$/i.test(yushangQuote.source) || /mock|fake|simulat|demo|fixture|test|synthetic|replay|delayed/i.test(yushangQuote.source) ||
      typeof yushangQuote.quote_time !== 'string' || !YUSHANG_QUOTE_TIME.test(yushangQuote.quote_time) ||
      yushangQuote.simulated || yushangQuote.synthetic || yushangQuote.mock || yushangQuote.demo || yushangQuote.delayed ||
      yushangQuote.suspended || yushangQuote.halted || yushangQuote.tradable === false || yushangQuote.is_trading === false ||
      (yushangQuote.volume != null && !yushangPositive(yushangQuote.volume))) return null;
  const yushangStamp = Date.parse(yushangQuote.quote_time);
  if(!yushangValidStamp(yushangStamp) || yushangStamp > yushangAt || yushangAt - yushangStamp > YUSHANG_AGE ||
      yushangLocalDay(yushangStamp) !== yushangDay || yushangSession(yushangStamp) !== yushangTradingSession) return null;
  const yushangStatuses = [yushangQuote.trading_status,yushangQuote.status].filter(yushangStatus => yushangStatus != null);
  if(yushangStatuses.some(yushangStatus => typeof yushangStatus !== 'string' || !/^(?:trading|open|active|normal)$/i.test(yushangStatus))) return null;
  const yushangActive = yushangStatuses.length > 0 || yushangQuote.is_trading === true;
  // Legacy Tencent has no explicit trading status or last-trade stamp. A fresh source
  // clock alone proves nothing: require coherent OHLC and observed price progression.
  if(!yushangActive && (yushangQuote.source !== 'tencent_quote' ||
      ![yushangQuote.open,yushangQuote.high,yushangQuote.low].every(yushangPositive) ||
      yushangQuote.high < Math.max(yushangQuote.open,yushangQuote.price) ||
      yushangQuote.low > Math.min(yushangQuote.open,yushangQuote.price))) return null;
  return {at:yushangStamp, price:yushangQuote.price, source:yushangQuote.source, active:yushangActive};
}

function yushangRestore(yushangStorage, yushangOwner, yushangDay, yushangAt){
  try{
    const yushangRaw = yushangStorage?.getItem(YUSHANG_STORE);
    if(typeof yushangRaw !== 'string' || yushangRaw.length > 30_000) return null;
    const yushangSaved = JSON.parse(yushangRaw);
    if(yushangSaved?.owner !== yushangOwner || !Number.isSafeInteger(yushangSaved.day) ||
        yushangSaved.day > yushangDay || yushangDay - yushangSaved.day > 7) return null;
    const yushangOld = yushangSaved.port;
    const yushangPrior = yushangSaved.prior;
    const yushangPort = yushangIsMark(yushangOld?.scope) && yushangIsMark(yushangOld.config) && yushangValidStamp(yushangOld.firstAt) &&
      yushangValidStamp(yushangOld.lastAt) && yushangOld.firstAt <= yushangOld.lastAt && yushangOld.lastAt <= yushangAt &&
      yushangLocalDay(yushangOld.firstAt) === yushangSaved.day && yushangLocalDay(yushangOld.lastAt) === yushangSaved.day &&
      (yushangOld.base === null && yushangOld.peak === null || yushangPositive(yushangOld.base) && yushangPositive(yushangOld.peak)) ? {
      scope:yushangOld.scope, config:yushangOld.config, firstAt:yushangOld.firstAt, lastAt:yushangOld.lastAt,
      base:yushangOld.base, peak:yushangOld.peak, previousClose:yushangOld.previousClose === true,
      sent:['single','sector','dayloss','drawdown'].filter(yushangKind => Array.isArray(yushangOld.sent) && yushangOld.sent.includes(yushangKind)),
    } : null;
    const yushangPriorPort = yushangIsMark(yushangPrior?.scope) && yushangIsMark(yushangPrior.config) &&
      Number.isSafeInteger(yushangPrior.day) && yushangPrior.day < yushangDay && yushangDay - yushangPrior.day <= 7 ?
      {scope:yushangPrior.scope,config:yushangPrior.config,day:yushangPrior.day} : null;
    const yushangMoves = new Map();
    if(yushangSaved.day === yushangDay && Array.isArray(yushangSaved.moves)){
      for(const yushangEntry of yushangSaved.moves.slice(0,YUSHANG_LIMIT)){
        if(Array.isArray(yushangEntry) && yushangIsMark(yushangEntry[0]) && yushangValidStamp(yushangEntry[1]) &&
            yushangAt - YUSHANG_WINDOW < yushangEntry[1] && yushangEntry[1] <= yushangAt) yushangMoves.set(...yushangEntry.slice(0,2));
      }
    }
    return {day:yushangSaved.day, port:yushangPort, prior:yushangSaved.day < yushangDay && yushangPort ?
      {scope:yushangPort.scope,config:yushangPort.config,day:yushangSaved.day} : yushangPriorPort, moves:yushangMoves};
  }catch{ return null; }
}

function yushangAmountText(yushangValue){ return '¥' + yushangValue.toFixed(2); }
function yushangPctText(yushangValue,yushangLimit){
  return `当前 ${yushangValue.toFixed(2)}%，阈值 ${yushangLimit.toFixed(2)}%`;
}
function yushangSectorName(yushangValue){
  if(typeof yushangValue !== 'string') return null;
  const yushangTrimmed = yushangValue.trim().replace(/ +/g,' ');
  return /^[\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9 +&-]{0,31}$/u.test(yushangTrimmed) &&
    !/^(?:未知|未分类|其他|unknown|na)$/i.test(yushangTrimmed) ? yushangTrimmed : null;
}

/** sectorOf(code) / isTradeDay(at) are optional synchronous local lookups. */
export function yushangCreateRisk({emit:yushangEmit,has:yushangHas,storage:yushangStorage,now:yushangNow = Date.now,
  sectorOf:yushangSectorOf,isTradeDay:yushangIsTradeDay} = {}){
  let yushangOwner = null, yushangDay = null, yushangTradingSession = 0, yushangPort = null, yushangPriorPort = null;
  let yushangLastSample = 0, yushangVersion = 0, yushangSerialized = null;
  const yushangTicks = new Map(), yushangMoves = new Map(), yushangGuards = new Map();
  const yushangCan = yushangKind => {
    try{ return typeof yushangEmit === 'function' && yushangHas?.(yushangKind) === true; }catch{ return false; }
  };
  function yushangSave(){
    if(!yushangOwner) return;
    const yushangText = JSON.stringify({owner:yushangOwner,day:yushangDay,port:yushangPort,prior:yushangPriorPort,moves:[...yushangMoves]});
    if(yushangText === yushangSerialized) return;
    yushangSerialized = yushangText;
    try{ yushangStorage?.setItem(YUSHANG_STORE,yushangText); }catch{ /* private mode / no quota */ }
  }
  function yushangClearSession(){
    yushangVersion++;
    yushangTicks.clear();
    yushangGuards.clear();
  }
  function yushangReset(){
    yushangClearSession();
    yushangOwner = yushangDay = yushangPort = yushangPriorPort = yushangSerialized = null;
    yushangLastSample = yushangTradingSession = 0;
    yushangMoves.clear();
    try{ yushangStorage?.removeItem(YUSHANG_STORE); }catch{ /* private mode / no quota */ }
  }
  function yushangDispatch(yushangEvent, yushangSlot, yushangToken, yushangTime, yushangExpires){
    const yushangEpoch = yushangVersion;
    const yushangGuard = () => {
      const yushangCheck = yushangNow();
      const yushangCurrent = yushangGuards.get(yushangSlot);
      return yushangVersion === yushangEpoch && yushangCurrent?.token === yushangToken && yushangCan(yushangEvent.kind) &&
        yushangValidStamp(yushangCheck) && yushangCheck >= yushangTime && yushangCheck < Math.min(yushangExpires,yushangCurrent.expires) &&
        yushangLocalDay(yushangCheck) === yushangDay && yushangSession(yushangCheck) === yushangTradingSession;
    };
    if(!yushangGuard()) return false;
    try{
      const yushangResult = yushangEmit({...yushangEvent,at:yushangTime,expires:yushangExpires,guard:yushangGuard});
      if(yushangResult === null) return false;
      Promise.resolve(yushangResult).catch(() => {});
      return true;
    }catch{ return false; }
  }
  function yushangSample({owner:yushangIdentifier,prefs:yushangPrefs,positions:yushangPositions,watch:yushangWatch,
    quotes:yushangQuotes,sectorOf:yushangSampleSector,quoteFrame:yushangFrame,eligible:yushangAllowed = true} = {}){
    const yushangPreview = {status:'unavailable', single:null,sector:null,dayloss:null,drawdown:null,moves:[]};
    const yushangAt = yushangNow();
    if(yushangAllowed !== true || typeof yushangIdentifier !== 'string' || !yushangIdentifier.trim() || yushangIdentifier.length > 256 || !yushangValidStamp(yushangAt)){
      yushangClearSession(); return yushangPreview;
    }
    if(yushangAt < yushangLastSample){ yushangReset(); return yushangPreview; }
    const yushangScopeOwner = yushangMark(yushangIdentifier), yushangDate = yushangLocalDay(yushangAt);
    if(yushangScopeOwner !== yushangOwner){
      const yushangSaved = yushangOwner === null ? yushangRestore(yushangStorage,yushangScopeOwner,yushangDate,yushangAt) : null;
      yushangClearSession();
      yushangOwner = yushangScopeOwner; yushangDay = yushangDate;
      yushangPort = yushangSaved?.day === yushangDate ? yushangSaved.port : null;
      yushangPriorPort = yushangSaved?.prior || null;
      yushangMoves.clear();
      for(const [yushangId,yushangTime] of yushangSaved?.moves || []) yushangMoves.set(yushangId,yushangTime);
    }else if(yushangDate !== yushangDay){
      yushangClearSession();
      if(yushangPort) yushangPriorPort = {scope:yushangPort.scope,config:yushangPort.config,day:yushangDay};
      if(yushangPriorPort && yushangDate - yushangPriorPort.day > 7) yushangPriorPort = null;
      yushangPort = null; yushangDay = yushangDate; yushangMoves.clear();
    }
    yushangLastSample = yushangAt;
    let yushangSessionNow = yushangSession(yushangAt);
    try{ if(yushangIsTradeDay && yushangIsTradeDay(yushangAt) !== true) yushangSessionNow = 0; }catch{ yushangSessionNow = 0; }
    if(yushangTradingSession !== yushangSessionNow){ yushangClearSession(); yushangTradingSession = yushangSessionNow; }
    yushangGuards.clear();
    for(const [yushangId,yushangSentAt] of yushangMoves) if(yushangAt - yushangSentAt >= YUSHANG_WINDOW) yushangMoves.delete(yushangId);
    const yushangRisk = yushangPrefs?.risk;
    const yushangMode = yushangRisk?.mode;
    // The wire defaults amount=0; without a distinct "confirmed zero" sentinel it is unset.
    const yushangAmount = yushangRisk?.amount;
    const yushangRows = [], yushangSymbols = new Set();
    let yushangComplete = Array.isArray(yushangPositions) && yushangPositions.length > 0 && yushangPositions.length <= YUSHANG_LIMIT;
    for(const yushangPosition of Array.isArray(yushangPositions) ? yushangPositions.slice(0,YUSHANG_LIMIT) : []){
      const yushangSymbol = yushangDomesticSymbol(yushangPosition?.code);
      if(!yushangSymbol || yushangSymbols.has(yushangSymbol) || !Number.isSafeInteger(yushangPosition.shares) || yushangPosition.shares <= 0){
        yushangComplete = false; continue;
      }
      yushangSymbols.add(yushangSymbol);
      yushangRows.push({symbol:yushangSymbol,position:yushangPosition});
    }
    yushangRows.sort((yushangLeft,yushangRight) => yushangLeft.symbol.localeCompare(yushangRight.symbol));
    const yushangConfig = yushangComplete && ['cash','total'].includes(yushangMode) && yushangPositive(yushangAmount) && yushangAmount <= 1e12
      ? yushangMark([yushangMode,yushangAmount,yushangRows.map(({symbol:yushangSymbol,position:yushangPosition}) =>
        [yushangSymbol,yushangPosition.shares,Number.isFinite(yushangPosition.cost) ? yushangPosition.cost : null])]) : null;
    if(yushangPort && yushangConfig !== yushangPort.config) yushangPort = yushangPriorPort = null;
    if(yushangPriorPort && yushangPriorPort.config !== yushangConfig) yushangPriorPort = null;

    if(!yushangTradingSession || !(yushangQuotes instanceof Map)){
      yushangTicks.clear(); yushangSave(); return yushangPreview;
    }
    const yushangCanMove = yushangCan('move');
    const yushangTargets = new Set(yushangConfig || yushangCanMove ? yushangSymbols : []);
    if(yushangCanMove){
      for(const yushangWatchRow of Array.isArray(yushangWatch) ? yushangWatch.slice(0,YUSHANG_LIMIT) : []){
        const yushangSymbol = yushangDomesticSymbol(yushangWatchRow?.code);
        if(yushangSymbol) yushangTargets.add(yushangSymbol);
      }
    }
    for(const yushangSymbol of yushangTicks.keys()) if(!yushangTargets.has(yushangSymbol)) yushangTicks.delete(yushangSymbol);
    const yushangEligible = new Map();
    for(const yushangSymbol of yushangTargets){
      const yushangRaw = yushangFrame == null || yushangFrame.has?.(yushangSymbol) === true ? yushangQuotes.get(yushangSymbol) : null;
      const yushangQuote = yushangReadQuote(yushangRaw,yushangSymbol,yushangAt,yushangDay,yushangTradingSession);
      if(!yushangQuote){ yushangTicks.delete(yushangSymbol); continue; }
      if(yushangConfig && yushangSymbols.has(yushangSymbol)){
        const yushangQuoteScope = yushangMark([yushangConfig,yushangQuote.source]);
        if(yushangPort && yushangPort.scope !== yushangQuoteScope) yushangPort = yushangPriorPort = null;
        if(yushangPriorPort && yushangPriorPort.scope !== yushangQuoteScope) yushangPriorPort = null;
      }
      let yushangTrack = yushangTicks.get(yushangSymbol);
      if(!yushangTrack || yushangTrack.source !== yushangQuote.source || yushangQuote.at - yushangTrack.at > YUSHANG_AGE){
        yushangTrack = {source:yushangQuote.source,at:0,price:0,proven:false,samples:[],latch:false};
        yushangTicks.set(yushangSymbol,yushangTrack);
      }
      if(yushangTrack.at > yushangQuote.at || yushangTrack.at === yushangQuote.at && yushangTrack.price !== yushangQuote.price){
        yushangTicks.delete(yushangSymbol); continue;
      }
      const yushangNewTick = yushangQuote.at > yushangTrack.at;
      if(yushangNewTick){
        yushangTrack.proven = yushangQuote.active || (yushangTrack.at > 0 && yushangTrack.price !== yushangQuote.price);
        yushangTrack.at = yushangQuote.at; yushangTrack.price = yushangQuote.price;
      }else if(yushangQuote.active) yushangTrack.proven = true;
      if(!yushangTrack.proven) continue; // A flat legacy frame is not a new usable sample.
      yushangEligible.set(yushangSymbol,{...yushangQuote,prevClose:yushangRaw.prev_close});
      if(!yushangCanMove){ yushangTrack.samples = []; yushangTrack.latch = false; continue; }
      yushangTrack.samples = yushangTrack.samples.filter(yushangPoint => yushangQuote.at - yushangPoint.at <= YUSHANG_WINDOW);
      const yushangStart = yushangTrack.samples[0];
      if(!yushangStart || yushangQuote.at - yushangStart.at < YUSHANG_MIN_MOVE){
        if(yushangNewTick || !yushangStart) yushangTrack.samples.push(yushangQuote);
        continue;
      }
      const yushangDelta = 100 * (yushangQuote.price / yushangStart.price - 1);
      const yushangMoveLimit = yushangClampThreshold(yushangRisk?.move,3);
      if(yushangNewTick) yushangTrack.samples.push(yushangQuote);
      if(yushangTrack.samples.length > 300) yushangTrack.samples.splice(0,yushangTrack.samples.length - 300);
      if(!Number.isFinite(yushangDelta) || !yushangAtLimit(Math.abs(yushangDelta),yushangMoveLimit)){
        yushangTrack.latch = false; continue;
      }
      const yushangCode = yushangSymbol.slice(2), yushangDirection = yushangDelta > 0 ? '上涨' : '下跌';
      const yushangId = yushangMark([yushangSymbol]);
      const yushangToken = `${yushangStart.source}:${yushangStart.at}:${yushangDirection}`;
      yushangPreview.moves.push({code:yushangCode,pct:yushangDelta});
      yushangGuards.set(yushangSymbol,{token:yushangToken,expires:yushangQuote.at + YUSHANG_AGE});
      if(!yushangNewTick || yushangTrack.latch || yushangMoves.has(yushangId)) continue;
      const yushangNotice = `监测标的快速${yushangDirection}`;
      const yushangSummary = `${yushangCode} 快速${yushangDirection}：${yushangPctText(Math.abs(yushangDelta),yushangMoveLimit)}`;
      const yushangSeconds = Math.round((yushangQuote.at-yushangStart.at) / 1000);
      if(yushangDispatch({kind:'move',key:`move:${yushangDay}:${yushangId}:${Math.floor(yushangQuote.at / YUSHANG_WINDOW)}`,
        title:'行情快速异动',notice:yushangNotice,summary:yushangSummary,cooldownMs:YUSHANG_WINDOW,
        detail:`${yushangSummary}\n以相隔 ${yushangSeconds} 秒的两次同源盘中报价比较。`},
      yushangSymbol,yushangToken,yushangAt,yushangQuote.at + YUSHANG_AGE)){
        yushangTrack.latch = true;
        yushangMoves.set(yushangId,yushangAt);
        if(yushangMoves.size > YUSHANG_LIMIT) yushangMoves.delete(yushangMoves.keys().next().value);
      }
    }
    if(yushangConfig) yushangPortfolio();
    yushangSave();
    return yushangPreview;

    function yushangPortfolio(){
      let yushangMarketValue = 0, yushangPrevTotal = 0, yushangLargest = 0, yushangLargestSymbol = null;
      let yushangOldest = Infinity, yushangNewest = 0, yushangSource = null, yushangSectorsKnown = true;
      const yushangSectors = new Map();
      const yushangSectorLookup = yushangSampleSector || yushangSectorOf;
      for(const {symbol:yushangSymbol,position:yushangPosition} of yushangRows){
        const yushangCurrent = yushangEligible.get(yushangSymbol);
        if(!yushangCurrent || yushangSource && yushangCurrent.source !== yushangSource) return;
        yushangSource = yushangCurrent.source;
        const yushangValue = yushangCurrent.price * yushangPosition.shares;
        if(!yushangPositive(yushangValue)) return;
        yushangMarketValue += yushangValue;
        yushangPrevTotal += yushangPositive(yushangCurrent.prevClose) ? yushangCurrent.prevClose * yushangPosition.shares : NaN;
        if(yushangValue > yushangLargest){ yushangLargest = yushangValue; yushangLargestSymbol = yushangSymbol; }
        yushangOldest = Math.min(yushangOldest,yushangCurrent.at); yushangNewest = Math.max(yushangNewest,yushangCurrent.at);
        let yushangSector = yushangSectorName(yushangPosition.sector) || yushangSectorName(yushangPosition.industry);
        try{ if(!yushangSector) yushangSector = yushangSectorName(yushangSectorLookup?.(yushangPosition.code)); }catch{ /* classification unavailable */ }
        if(!yushangSector) yushangSectorsKnown = false;
        else yushangSectors.set(yushangSector,(yushangSectors.get(yushangSector) || 0) + yushangValue);
      }
      if(yushangNewest - yushangOldest > 60_000) return;
      const yushangCash = yushangMode === 'cash';
      const yushangTotal = yushangCash ? yushangAmount + yushangMarketValue : yushangAmount;
      if(!yushangPositive(yushangTotal) || yushangMarketValue - yushangTotal > 0.01) return;
      const yushangPortfolioScope = yushangMark([yushangConfig,yushangSource]);
      if(!yushangPort || yushangPort.scope !== yushangPortfolioScope){
        const yushangContinuity = !yushangPort && yushangPriorPort?.scope === yushangPortfolioScope &&
          yushangPositive(yushangPrevTotal+yushangAmount);
        yushangPort = {scope:yushangPortfolioScope,config:yushangConfig,firstAt:yushangNewest,lastAt:yushangNewest,
          base:yushangCash ? yushangContinuity ? yushangPrevTotal+yushangAmount : yushangTotal : null,
          peak:yushangCash ? yushangTotal : null,previousClose:yushangCash && yushangContinuity,sent:[]};
        yushangPriorPort = null;
      }else if(yushangNewest < yushangPort.lastAt) return;
      const yushangAdvanced = yushangNewest > yushangPort.lastAt;
      if(yushangAdvanced){
        yushangPort.lastAt = yushangNewest;
        if(yushangCash) yushangPort.peak = Math.max(yushangPort.peak,yushangTotal);
      }
      yushangPreview.status = yushangCash ? 'complete' : 'manual-total-weight-only';
      yushangPreview.single = 100 * (yushangLargest / yushangTotal);
      const yushangLargestCode = yushangLargestSymbol.slice(2);
      let yushangLargestSector, yushangSectorValue = 0;
      if(yushangSectorsKnown){
        for(const [yushangName,yushangValue] of yushangSectors){
          if(yushangValue > yushangSectorValue){ yushangLargestSector = yushangName; yushangSectorValue = yushangValue; }
        }
        yushangPreview.sector = 100 * (yushangSectorValue / yushangTotal);
      }
      if(yushangCash){
        if(!yushangPort.previousClose || yushangPositive(yushangPrevTotal) && Math.abs(yushangPrevTotal+yushangAmount-yushangPort.base) < 0.01){
          yushangPreview.dayloss = Math.max(0,100 * (1 - yushangTotal/yushangPort.base));
          yushangPreview.daylossBasis = yushangPort.previousClose ? 'previous-close' : 'first-comparable-snapshot';
        }
        yushangPreview.drawdown = Math.max(0,100 * (1 - yushangTotal/yushangPort.peak));
      }
      const yushangSingleLimit = yushangClampThreshold(yushangRisk.single,30), yushangSectorLimit = yushangClampThreshold(yushangRisk.sector,50);
      const yushangDailyLimit = yushangClampThreshold(yushangRisk.daily,5), yushangDrawLimit = yushangClampThreshold(yushangRisk.drawdown,10);
      const yushangSingle = yushangAtLimit(yushangPreview.single,yushangSingleLimit);
      const yushangSector = yushangAtLimit(yushangPreview.sector,yushangSectorLimit);
      const yushangDaily = yushangAtLimit(yushangPreview.dayloss,yushangDailyLimit);
      const yushangDrawdown = yushangAtLimit(yushangPreview.drawdown,yushangDrawLimit);
      const yushangPrivateAllowed = ['standard','detail'].includes(yushangPrefs?.level);
      const yushangWeightReasons = [
        yushangSingle && ['single','个股集中度达到阈值',`最高个股 ${yushangLargestCode}：${yushangPctText(yushangPreview.single,yushangSingleLimit)}`,yushangLargestCode],
        yushangSector && ['sector','行业集中度达到阈值',`最高行业 ${yushangLargestSector}：${yushangPctText(yushangPreview.sector,yushangSectorLimit)}`,yushangLargestSector],
      ].filter(Boolean);
      const yushangLossAmount = yushangCash ? Math.max(0,yushangPort.base-yushangTotal) : 0;
      const yushangDrawAmount = yushangCash ? Math.max(0,yushangPort.peak-yushangTotal) : 0;
      yushangRiskEvent('weight',yushangWeightReasons,'持仓集中度达到阈值',yushangCash ?
        '占比按该股或该行业登记持仓市值除以所填现金与全部登记持仓市值之和。' :
        '占比按该股或该行业登记持仓市值除以手填账户总资产；只反映已登记仓位。');
      const yushangDailyTitle = yushangPort.previousClose ? '组合日内亏损达到阈值' : '组合较当日首个完整快照下跌达到阈值';
      const yushangDailyText = yushangPort.previousClose ? '较昨收估值下跌' : '较当日首个完整快照下跌';
      yushangRiskEvent('dayloss',yushangDaily ? [['dayloss',yushangDailyTitle,`${yushangDailyText}：${yushangPctText(yushangPreview.dayloss,yushangDailyLimit)}`]] : [],
        yushangDailyTitle,yushangPort.previousClose ? '以同一登记仓位和现金对比昨收估值；非券商结算损益。' :
          '以同一登记仓位和现金对比；不是全天结算损益。',yushangLossAmount);
      yushangRiskEvent('drawdown',yushangDrawdown ? [['drawdown','组合回撤达到阈值',
        `较本交易日可比快照高水位回撤：${yushangPctText(yushangPreview.drawdown,yushangDrawLimit)}`]] : [],
        '组合回撤达到阈值','高水位来自同一登记仓位与现金口径的完整快照。',yushangDrawAmount);

      function yushangRiskEvent(yushangKind,yushangReasons,yushangTitle,yushangSummary,yushangLoss){
        if(!yushangReasons.length || !yushangCan(yushangKind)) return;
        const yushangExpires = yushangOldest + YUSHANG_AGE;
        const yushangShareAccount = yushangPrivateAllowed && yushangPrefs.privacy?.account === true;
        const yushangSharePnl = yushangPrivateAllowed && yushangPrefs.privacy?.pnl === true;
        // Keep the validity of each reason independent so a queued single-stock notice
        // is not dropped merely because a sector becomes concentrated in the next frame.
        const yushangToken = `${yushangPortfolioScope}:${yushangPort.firstAt}:${yushangShareAccount}:${yushangSharePnl}`;
        const yushangTokens = new Map(yushangReasons.map(([yushangReason,,,yushangSubject]) =>
          [yushangReason,`${yushangToken}:${yushangSubject || ''}`]));
        if(yushangReasons.length === 2) yushangTokens.set('single-sector',`${yushangTokens.get('single')}:${yushangTokens.get('sector')}`);
        for(const [yushangReason,yushangReasonToken] of yushangTokens)
          yushangGuards.set(yushangReason,{token:yushangReasonToken,expires:yushangExpires});
        if(!yushangAdvanced && yushangKind !== 'weight' && !(yushangKind === 'dayloss' && yushangPort.previousClose)) return;
        const yushangNew = yushangReasons.filter(([yushangReason]) => !yushangPort.sent.includes(yushangReason));
        if(!yushangNew.length) return;
        const yushangReasonKeys = yushangNew.map(([yushangReason]) => yushangReason);
        const yushangEventSlot = yushangReasonKeys.join('-');
        const yushangBoth = yushangEventSlot === 'single-sector';
        const yushangPrivate = {};
        if(yushangShareAccount) yushangPrivate.account = yushangAmountText(yushangTotal);
        if(yushangSharePnl && yushangPositive(yushangLoss)) yushangPrivate.pnl = '-' + yushangAmountText(yushangLoss);
        const yushangDescription = yushangNew.map(([,yushangReason]) => yushangReason);
        const yushangNotice = yushangKind === 'weight' && !yushangBoth ? yushangDescription[0] : yushangTitle;
        const yushangNumbers = yushangNew.map(([,,yushangText]) => yushangText).join('\n');
        if(yushangDispatch({kind:yushangKind,key:`risk:${yushangEventSlot}:${yushangDay}:${yushangPort.firstAt}`,
          title:yushangTitle,notice:yushangNotice,summary:yushangNumbers,detail:`${yushangNumbers}\n${yushangSummary}`,reasons:yushangDescription,
          ...(Object.keys(yushangPrivate).length ? {private:yushangPrivate} : {})},yushangEventSlot,yushangTokens.get(yushangEventSlot),yushangAt,yushangExpires)) yushangPort.sent.push(...yushangReasonKeys);
      }
    }
  }
  return {sample:yushangSample,reset:yushangReset};
}
