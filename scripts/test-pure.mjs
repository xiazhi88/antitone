#!/usr/bin/env node
/* ============================================================
 * Antitone 纯函数单测（node scripts/test-pure.mjs）
 * 策略：从 src/js/app.js 源码按名抽取纯函数与常量（括号配对），
 *       注入最小 stub 后 eval —— 不改生产代码，测试随源码自动跟进。
 * 覆盖：symOf / clusterKey / mapSector / admit / parseQuery / decorateQuote / staleByUrl / storeSane
 *      导演模式（src/js/director.js）：validate / normId / parseLine / holdOf / cleanTitle / 推荐追问 / 幕摘要 / 标签避让 / 定格构图
 *      叙事织机（src/js/loom-data.js）：mergeRows / prepNews / buildThreads / parseDayQuery / buildTimeWarp / cleanTitle
 *      放映厅（src/js/film-data.js）：retime / holdLayout / 涨跌配色措辞 / holdCaption / 持仓拼装 / normalizeScript / voicePlan / 分时解析
 *      引力场（src/js/gravity-model.js）：行业映射 / 简称 / 命中去误报 / 强度·净情绪·潮汐 / 视图；app.js posAlertHits（止盈止损）
 *      修订版路由 / 缺口补拉（app.js）：titleDupOther / staleRevision / replayPage / cursorRestorable
 *      市场气象（src/js/weather-model.js）：气团归属 / 风源推断 / 配色 / 分时波动 / 宽度气压
 *      历史会话 v2（src/js/chat-memo.js）：问答轮 / 过程摘要 / 会话类型 / 产出物 / 简报转义
 *      深度研报（src/js/research-facts.js）：单季拆分 / TTM / 异常检测 / 反向 DCF / 情景估值 / 文稿校验；mdLite ```chart 抽取
 * ============================================================ */
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const SRC = readFileSync(new URL('../src/js/app.js', import.meta.url), 'utf8');

/* --- 括号配对抽取 --- */
function extractFn(name){
  const i = SRC.indexOf(`function ${name}(`);
  if(i < 0) throw new Error(`function ${name} not found`);
  let d = 0, started = false;
  for(let j = i; j < SRC.length; j++){
    if(SRC[j] === '{'){ d++; started = true; }
    else if(SRC[j] === '}'){ d--; if(started && d === 0) return SRC.slice(i, j + 1); }
  }
  throw new Error(`function ${name} unbalanced`);
}
function extractLine(name){                  /* 正则等无花括号初始化的 const：整行截取 */
  const i = SRC.indexOf('const '+name+'=');
  if(i < 0) throw new Error('const '+name+' not found');
  const j = SRC.indexOf('\n', i);
  return SRC.slice(i, j);
}
function extractConst(name){
  const i = SRC.indexOf(`const ${name}=`);
  if(i < 0) throw new Error(`const ${name} not found`);
  let d = 0, started = false, openCh = '', closeCh = '';
  for(let j = i; j < SRC.length; j++){
    const ch = SRC[j];
    if(!started && (ch === '{' || ch === '[')){ openCh = ch; closeCh = ch === '{' ? '}' : ']'; d = 1; started = true; continue; }
    if(started){
      if(ch === openCh) d++;
      else if(ch === closeCh){ d--; if(d === 0) return SRC.slice(i, j + 1); }
    }
  }
  throw new Error(`const ${name} unbalanced`);
}

/* --- 沙盒：stub decorateQuote 依赖 + 抽取的常量与函数 --- */
const sandbox = `
const state = {seq:0};
const themeNames = new Map();              /* 运行时题材注册表：沙盒置空即可 */
let __mktOpen = false;                     /* 日历与市场时段另有集成单测 */
function yushangCnDayState(){ return 'trade'; }
function isCnTradingAt(){ return __mktOpen; }
function fmtCnTime(d){                       /* 简化人话化时间：仅用于断言包含 */
  const p = n => String(n).padStart(2,'0');
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());
}
${extractConst('SECT_ANG')}
${extractConst('SECTOR_MAP')}
${['YUSHANG_SECTOR_ALIASES','YUSHANG_MARKET_LABELS','YUSHANG_TOPIC_LABELS','YUSHANG_THEME_LABELS'].map(extractConst).join('\n')}
${extractConst('THEME_ALIAS')}
${extractConst('WATCH')}
${extractLine('MACRO_FIN')}
${extractLine('SEC_LOW_VALUE_FORM')}
${extractFn('symOf')}
${extractFn('clusterKey')}
${extractFn('mapSector')}
${extractFn('staleByUrl')}
${extractFn('storeSane')}
${extractFn('admit')}
${extractFn('parseQuery')}
${extractFn('decorateQuote')}
${extractFn('impClamp')}
${extractFn('yushangNumber')}
${extractFn('safeId')}
${extractFn('safeTk')}
${extractFn('qNum')}
${extractFn('cleanName')}
${extractFn('cleanNewsFields')}
${extractFn('validCode')}
${extractFn('safeLinkUrl')}
${extractFn('mdLink')}
${extractFn('escHtml')}
const chartHtml=b=>'<div class="co-chart" data-n="'+String(b).length+'"></div>', CHART_PENDING='<div class="co-chart pending"></div>'; /* chat-charts.js 桩 */
${extractFn('mdLite')}
${extractFn('pollBackoffMs')}
${extractFn('jitterMs')}
return {symOf,clusterKey,mapSector,admit,staleByUrl,storeSane,parseQuery,decorateQuote,setMktOpen:v=>{__mktOpen=v;},
  impClamp,safeId,safeTk,qNum,cleanName,cleanNewsFields,validCode,safeLinkUrl,mdLink,mdLite,pollBackoffMs,jitterMs};
`;
const api = new Function(sandbox)();

/* --- 微型运行器 --- */
let pass = 0, fail = 0; const failures = [];
function T(name, fn){
  try{ fn(); pass++; console.log('  ✓ ' + name); }
  catch(e){ fail++; failures.push({name, e}); console.log('  ✗ ' + name + '\n    ' + e.message); }
}

/* ================= symOf：代码 → 标准符号 ================= */
console.log('\nsymOf');
T('沪市主板 600519.SH → sh600519', () => assert.equal(api.symOf('600519.SH'), 'sh600519'));
T('深市 000001.SZ → sz000001', () => assert.equal(api.symOf('000001.SZ'), 'sz000001'));
T('北交所 830799.BJ → bj830799', () => assert.equal(api.symOf('830799.BJ'), 'bj830799'));
T('港股后缀 00700.HK → hk00700', () => assert.equal(api.symOf('00700.HK'), 'hk00700'));
T('港股裸码 0700 → hk0700（4 位）', () => assert.equal(api.symOf('0700'), 'hk0700'));
T('美股后缀 NVDA.O → usNVDA', () => assert.equal(api.symOf('NVDA.O'), 'usNVDA'));
T('美股裸码 AAPL → usAAPL', () => assert.equal(api.symOf('AAPL'), 'usAAPL'));
T('沪市基金 5 开头 513100 → sh513100', () => assert.equal(api.symOf('513100'), 'sh513100'));
T('北交所裸码 4 开头 430047 → bj430047', () => assert.equal(api.symOf('430047'), 'bj430047'));
T('沪市 688 科创板 → sh688981', () => assert.equal(api.symOf('688981'), 'sh688981'));
T('深市创业板 3 开头 300750 → sz300750', () => assert.equal(api.symOf('300750'), 'sz300750'));
T('小写输入归一 600519.sh → sh600519', () => assert.equal(api.symOf('600519.sh'), 'sh600519'));

/* ================= clusterKey：聚簇键 ================= */
console.log('\nclusterKey');
T('storyId 权威聚簇', () => assert.equal(api.clusterKey({storyId:'st-9'}), 'story|st-9'));
T('有 tickers → market|sec|code', () =>
  assert.equal(api.clusterKey({market:'cn', sec:'科技', tickers:[{code:'600519', name:'贵州茅台'}], title:'任意', entities:['白酒']}), 'cn|科技|600519'));
T('无 tickers 落 entities', () =>
  assert.equal(api.clusterKey({market:'us', sec:'宏观', tickers:[], entities:['Federal Reserve'], title:'x'}), 'us|宏观|Federal Reserve'));
T('无 tickers/entities 落标题前 6 个连续字符（去标点）', () =>
  assert.equal(api.clusterKey({market:'macro', sec:'宏观', tickers:[], entities:[], title:'美联储，宣布加息！25bp'}), 'macro|宏观|美联储宣布加'));

/* ================= mapSector ================= */
console.log('\nmapSector');
T('受控码映射（服务端英文码 → 中文板块）', () => { assert.equal(api.mapSector('sector.technology'), '科技'); assert.equal(api.mapSector('sector.semiconductor'), '科技'); });
T('未知/空 → 行业未判定，与真实宏观分开', () => { assert.equal(api.mapSector('神秘板块'), '行业未判定'); assert.equal(api.mapSector(null), '行业未判定'); assert.equal(api.mapSector(''), '行业未判定'); assert.equal(api.mapSector('sector.macro'), '宏观'); });

/* ================= admit：准入分层 ================= */
const N = o => Object.assign({market:'us', sec:'科技', imp:3, title:'', summary:'', tickers:[], spill:false, eventType:'', rel:null}, o);
console.log('\nadmit');
T('A股全收', () => assert.equal(api.admit(N({market:'cn'})), true));
T('港股全收', () => assert.equal(api.admit(N({market:'hk'})), true));
T('跨市场传导必收', () => assert.equal(api.admit(N({spill:true})), true));
T('宏观低相关(rel<0.25)不收', () => assert.equal(api.admit(N({market:'macro', rel:0.2})), false));
T('宏观高相关照常走后规则', () => assert.equal(api.admit(N({market:'macro', rel:0.9, sec:'科技'})), true));
T('SEC 披露 imp≤3 不收', () => assert.equal(api.admit(N({eventType:'event.filing', imp:2, market:'us'})), false));
T('SEC 披露 imp≥4 收', () => assert.equal(api.admit(N({eventType:'event.filing', imp:4, market:'us'})), true));
T('宏观无个股 imp4 + 命中财经词(联储) → 收', () => assert.equal(api.admit(N({market:'macro', sec:'宏观', imp:4, title:'美联储议息会议纪要', summary:''})), true));
T('宏观无个股 imp4 无财经词 → 不收', () => assert.equal(api.admit(N({market:'macro', sec:'宏观', imp:4, title:'某国举行文化节', summary:''})), false));
T('宏观有个股锚点 imp≥3 → 收', () => assert.equal(api.admit(N({market:'macro', sec:'宏观', imp:3, tickers:[{code:'AAPL'}]})), true));
T('宏观有个股锚点 imp<3 → 不收', () => assert.equal(api.admit(N({market:'macro', sec:'宏观', imp:2, tickers:[{code:'AAPL'}]})), false));
T('美股 imp≥3 收', () => assert.equal(api.admit(N({market:'us', imp:3, sec:'科技'})), true));
T('美股 imp<3 不收', () => assert.equal(api.admit(N({market:'us', imp:2, sec:'科技'})), false));

/* ================= parseQuery：自然语言过滤 ================= */
console.log('\nparseQuery');
T('A股+利好', () => {
  const {f, chips} = api.parseQuery('a股 利好');
  assert.equal(f.market, 'cn'); assert.equal(f.sent, 1);
  assert.ok(chips.includes('market=cn_equity') && chips.includes('sentiment=利好'));
});
T('美股+利空', () => {
  const {f} = api.parseQuery('美股 下跌');
  assert.equal(f.market, 'us'); assert.equal(f.sent, -1);
});
T('板块词命中（科技）', () => {
  const {f} = api.parseQuery('科技板块近况');
  assert.equal(f.sec, '科技');
});
T('自选股代码优先命中', () => {
  const w = api.parseQuery('600519 怎么看');
  assert.ok(w.f.ticker);
});
T('空语义 → 兜底关键词', () => {
  const {f} = api.parseQuery('随便看看');
  assert.equal(f.q, '随便看看');
});

/* ================= decorateQuote：行情口径人话化（信任层） ================= */
console.log('\ndecorateQuote');
T('无价格 → null（不编造）', () => assert.equal(api.decorateQuote(null), null));
T('price 缺失 → null', () => assert.equal(api.decorateQuote({symbol:'sh600519'}), null));
T('休市 A 股提示最近交易日行情', () => {
  api.setMktOpen(false);
  const s = api.decorateQuote({symbol:'sh600519', name:'贵州茅台', price:1700, change_percent:-1.2});
  assert.ok(s.includes('休市'), s);
  assert.ok(s.includes('贵州茅台(sh600519)'), s);
  assert.ok(s.includes('较昨收 -1.2%'), s);
});
T('stale 标注数据可能过期', () => {
  api.setMktOpen(true);
  const s = api.decorateQuote({symbol:'sz000001', price:10.5, change_percent:0, stale:true});
  assert.ok(s.includes('数据可能过期'), s);
  assert.ok(!s.includes('休市'), s);
});
T('quote_time 优先于 updated_at 且不说教', () => {
  api.setMktOpen(true);
  const s = api.decorateQuote({symbol:'sh600519', price:1700, quote_time:'2026-08-30T10:30:00+08:00', updated_at:'2026-08-30T09:00:00+08:00'});
  assert.ok(s.includes('行情时间 2026-08-30 10:30'), s);
  assert.ok(!s.includes('非交易所行情时间'), s);
});
T('仅 updated_at → 诚实标注非交易所行情时间', () => {
  api.setMktOpen(true);
  const s = api.decorateQuote({symbol:'sh600519', price:1700, updated_at:'2026-08-30T09:00:00+08:00'});
  assert.ok(s.includes('数据获取时间') && s.includes('非交易所行情时间'), s);
});
T('时间全缺 → 时间未知（不猜）', () => {
  api.setMktOpen(true);
  const s = api.decorateQuote({symbol:'sh600519', price:1700});
  assert.ok(s.includes('时间未知'), s);
});
T('美股无休市提示', () => {
  api.setMktOpen(false);
  const s = api.decorateQuote({symbol:'usAAPL', price:180, change_percent:2});
  assert.ok(!s.includes('休市'), s);
});

/* ================= staleByUrl / storeSane：旧闻换新时间戳 + 演示数据兜底 ================= */
console.log('\nstaleByUrl / storeSane');
const T0924 = Date.parse('2026-09-24T15:16:00+08:00');
const EM = d => 'https://finance.eastmoney.com/a/' + d + '1234567890.html';
T('东财 2025-01 旧闻打上 9/24 时间 → 旧闻', () => assert.equal(api.staleByUrl({url:EM('20250122'), time:T0924}), true));
T('当日发稿 → 非旧闻', () => assert.equal(api.staleByUrl({url:EM('20260924'), time:T0924}), false));
T('3 天前发稿（宽限内）→ 非旧闻', () => assert.equal(api.staleByUrl({url:EM('20260921'), time:T0924}), false));
T('5 天前发稿 → 旧闻', () => assert.equal(api.staleByUrl({url:EM('20260919'), time:T0924}), true));
T('URL 无日期 / 缺 url → 不判', () => { assert.equal(api.staleByUrl({url:'https://news.10jqka.com.cn/c680287123.shtml', time:T0924}), false); assert.equal(api.staleByUrl({time:T0924}), false); });
T('storeSane：模拟演示数据丢弃', () => assert.equal(api.storeSane({id:'n45', sim:true, title:'x', url:'#', time:T0924}), false));
T('storeSane：真实新闻缺源链接（url=#）保留', () => assert.equal(api.storeSane({id:'a:1', title:'x', url:'#', time:T0924}), true));
T('storeSane：旧闻丢弃 / 无标题丢弃', () => { assert.equal(api.storeSane({title:'x', url:EM('20250122'), time:T0924}), false); assert.equal(api.storeSane({url:EM('20260924'), time:T0924}), false); });
T('admit：旧闻不上雷达（即便 A股）', () =>
  assert.equal(api.admit({market:'cn', sec:'宏观', imp:5, tickers:[], url:EM('20250122'), time:T0924}), false));

/* ================= 导演模式：指令校验 / id 归一 / JSONL 容错解析（src/js/director.js） ================= */
console.log('\ndirector · validate / normId / parseLine / holdOf');
const DSRC = readFileSync(new URL('../src/js/director.js', import.meta.url), 'utf8');
const DSC = readFileSync(new URL('../src/js/director-scripts.js', import.meta.url), 'utf8');
function dExtract(src, name, fn){                /* 同款括号配对 / 整行截取，只是换了源文件 */
  const key = fn ? 'function '+name+'(' : 'const '+name+'=';
  const i = src.indexOf(key);
  if(i < 0) throw new Error(key+' not found');
  if(!fn) return src.slice(i, src.indexOf('\n', i));
  let d = 0, started = false;
  for(let j = i; j < src.length; j++){
    if(src[j] === '{'){ d++; started = true; }
    else if(src[j] === '}'){ d--; if(started && d === 0) return src.slice(i, j + 1); }
  }
  throw new Error(name+' unbalanced');
}
const dir = new Function(`
${dExtract(DSC,'clip')}
${dExtract(DSRC,'DIR_OPS')}
${dExtract(DSRC,'cleanTitle',1)}
${dExtract(DSRC,'normId',1)}
${dExtract(DSRC,'validate',1)}
${dExtract(DSRC,'holdOf',1)}
${dExtract(DSRC,'parseLine',1)}
${dExtract(DSRC,'FU_Q')}
${dExtract(DSRC,'FU_MKT')}
${dExtract(DSRC,'cleanFollowups',1)}
${dExtract(DSRC,'keyNums',1)}
${dExtract(DSRC,'actSummary',1)}
${dExtract(DSRC,'buildContext',1)}
${dExtract(DSRC,'candsAround',1)}
${dExtract(DSRC,'placeLabels',1)}
${dExtract(DSRC,'freeArea',1)}
${dExtract(DSRC,'fitCam',1)}
return {cleanTitle,normId,validate,holdOf,parseLine,cleanFollowups,keyNums,actSummary,buildContext,candsAround,placeLabels,freeArea,fitCam};`)();
/* 最小舞台：两个簇、一个标的、一个指数、一个扇区 */
const DS = {byId:{c01:{kind:'cluster'},c07:{kind:'cluster'},'t:600519':{kind:'ticker'},'i:sz399006':{kind:'index'},'s:科技':{kind:'sector'},all:{kind:'all'}},
  chartable:new Set(['600519','sz399006']), hasBreadth:false};
T('normId：原样 / c7→c07 / sh600519→t:600519 / 裸代码补前缀', () => {
  assert.equal(dir.normId(DS,'c01'),'c01'); assert.equal(dir.normId(DS,'c7'),'c07');
  assert.equal(dir.normId(DS,'sh600519'),'t:600519'); assert.equal(dir.normId(DS,'600519'),'t:600519');
  assert.equal(dir.normId(DS,'sz399006'),'i:sz399006'); assert.equal(dir.normId(DS,'科技'),'s:科技');
});
T('normId：清单外 / 非字符串 → null', () => { assert.equal(dir.normId(DS,'c99'),null); assert.equal(dir.normId(DS,null),null); });
T('validate：未知指令丢弃', () => assert.ok(dir.validate(DS,{op:'explode'}).err));
T('validate：focus 清单外目标丢弃', () => assert.ok(dir.validate(DS,{op:'focus',target:'c42'}).err));
T('validate：highlight 过滤无效 id、去重、最多 4 个', () => {
  const r = dir.validate(DS,{op:'highlight',ids:['c01','c01','c42','c7']});
  assert.deepEqual(r.cmd.ids,['c01','c07']);
});
T('validate：link 自环 / all 端点丢弃，标签截断', () => {
  assert.ok(dir.validate(DS,{op:'link',from:'c01',to:'c01'}).err);
  assert.ok(dir.validate(DS,{op:'link',from:'all',to:'c01'}).err);
  const r = dir.validate(DS,{op:'link',from:'c01',to:'t:600519',label:'一二三四五六七八九十十一'});
  assert.equal(r.cmd.to,'t:600519'); assert.ok(r.cmd.label.length<=10);
});
T('validate：chart 只允许可画图代码；line→intraday；宽度未就绪拒 bars boards', () => {
  assert.equal(dir.validate(DS,{op:'chart',kind:'line',code:'sz399006'}).cmd.kind,'intraday');
  assert.equal(dir.validate(DS,{op:'chart',kind:'kline',code:'sh600519'}).cmd.code,'600519');
  assert.ok(dir.validate(DS,{op:'chart',kind:'intraday',code:'000001'}).err);
  assert.ok(dir.validate(DS,{op:'chart',kind:'bars',series:'boards'}).err);
  assert.equal(dir.validate(DS,{op:'chart',kind:'bars',series:'indices'}).cmd.series,'indices');
});
T('validate：dim 夹紧 / verdict 必须有结论、stance 夹紧、要点 ≤3', () => {
  assert.equal(dir.validate(DS,{op:'dim',level:0}).cmd.level,.3);
  assert.equal(dir.validate(DS,{op:'dim',level:0.01}).cmd.level,.12);
  assert.ok(dir.validate(DS,{op:'verdict',stance:1}).err);
  const v = dir.validate(DS,{op:'verdict',headline:'结论',stance:-3,points:['a','b','c','d']}).cmd;
  assert.equal(v.stance,-1); assert.equal(v.points.length,3);
});
T('parseLine：代码块围栏 / 一行多对象 / 字符串内花括号 / 半包丢弃', () => {
  assert.deepEqual(dir.parseLine('```json'),[]);
  assert.equal(dir.parseLine('{"op":"dim","level":0.3}{"op":"focus","target":"c01"}').length,2);
  assert.equal(dir.parseLine('{"op":"caption","text":"括号 {不是} 对象"}')[0].text,'括号 {不是} 对象');
  assert.deepEqual(dir.parseLine('{"op":"focus","tar'),[]);
  assert.equal(dir.parseLine('好的，以下是指令：{"op":"reset"}')[0].op,'reset');
});
T('holdOf：字幕按字数驻留（2.3s~5.6s），低动效镜头提速', () => {
  assert.equal(dir.holdOf({op:'caption',text:'短'}),2300);
  assert.equal(dir.holdOf({op:'caption',text:'长'.repeat(80)}),5600);
  assert.ok(dir.holdOf({op:'focus'},true) < dir.holdOf({op:'focus'},false));
});
T('cleanTitle：去【】外壳与电头', () => {
  assert.equal(dir.cleanTitle('【美伊谈判陷入僵局】'),'美伊谈判陷入僵局');
  assert.equal(dir.cleanTitle('财联社9月27日电，伊朗称…'),'伊朗称…');
});

/* ================= 导演 · 续演式追问：推荐追问校验 / 幕摘要 / 标签避让 / 定格构图（src/js/director.js） ================= */
console.log('\ndirector · followups / actSummary / placeLabels / freeArea·fitCam');
const HAY = '美伊谈判陷入僵局 宏观 贵州茅台 宁德时代 上证指数 创业板指 科技';
T('cleanFollowups：问句补「？」、去编号/引号、≤24 字、最多 3 条', () => {
  const r = dir.cleanFollowups(['1. 茅台为什么跌', '"创业板还会跌吗？"', '宁德时代影响哪些股？', '美伊谈判怎么影响原油？'], HAY, []);
  assert.deepEqual(r, ['茅台为什么跌？', '创业板还会跌吗？', '宁德时代影响哪些股？']);
});
T('cleanFollowups：非问句 / 超长 / 裸 id / 标记 / 与舞台无关 → 丢弃', () => {
  const r = dir.cleanFollowups(['茅台基本面很好。', '这是一个非常非常非常长的而且与市场毫无关系的问题吗为什么呢', '看看 c07 为什么涨？', '{"op":"x"}',
    '你今天晚饭吃什么？', 42, null, {q:'宁德时代怎么了？'}], HAY, []);
  assert.deepEqual(r, ['宁德时代怎么了？']);
});
T('cleanFollowups：与已问问题 / 彼此重复 → 去重', () => {
  const r = dir.cleanFollowups(['茅台为什么跌？', '茅台为什么跌?', '创业板为什么跌？'], HAY, ['创业板为什么跌？']);
  assert.deepEqual(r, ['茅台为什么跌？']);
});
T('validate：verdict 带 followups（严格清洗）与 evidence（仅簇 id）', () => {
  const v = dir.validate({...DS, hay:HAY}, {op:'verdict', headline:'结论', stance:.2, points:['a'], followups:['茅台为什么跌', 'c01 呢？', '随便说说'], evidence:['c7', 't:600519', 'c42']}).cmd;
  assert.deepEqual(v.followups, ['茅台为什么跌？']); assert.deepEqual(v.evidence, ['c07']);
  assert.deepEqual(dir.validate(DS, {op:'verdict', headline:'x'}).cmd.followups, []);
});
const ACT = n => ({q:'第'+n+'问：创业板为什么跌 1.23%？', captions:['创业板收 3120.5，−1.23%'],
  verdict:{headline:'成长股承压', stance:-.4, points:['全A 1200↑/3900↓', '半导体 −2.10%', '要点三']},
  lit:[{id:'c03', title:'美伊谈判陷入僵局'}, {id:'c07', title:'半导体出口管制'}], links:[{from:'c03', to:'i:sz399006', label:'压制指数'}]});
T('keyNums：保留 %/小数/多位数，去重；单个位数丢弃', () =>
  assert.deepEqual(dir.keyNums(['跌 1.23%，收 3120.5', '全A 1200↑/3900↓', '第 3 拍', '1.23%']), ['1.23%', '3120.5', '1200', '3900']));
T('actSummary：一行含问题 / 结论 / 点亮 id / 因果链 / 关键数字，≤440 字', () => {
  const s = dir.actSummary(ACT(1), 1);
  for(const k of ['第1幕', '成长股承压', 'stance -0.40', 'c03「美伊谈判陷入僵局」', 'c03→i:sz399006「压制指数」', '−1.23%']) assert.ok(s.includes(k), k);
  assert.ok(s.length <= 440);
});
T('buildContext：只取最近 3 幕（幕号连续），长度有上界 → token 不随幕数增长', () => {
  const acts = Array.from({length:9}, (_, i) => ACT(i + 1));
  const c3 = dir.buildContext(acts.slice(0, 3)), c9 = dir.buildContext(acts);
  assert.equal(c9.split('\n').length, 3);
  assert.ok(c9.startsWith('第7幕') && c9.includes('第9幕') && !c9.includes('第6幕'));
  assert.ok(Math.abs(c9.length - c3.length) <= 3 && c9.length <= 3 * 440 + 2);
  assert.equal(dir.buildContext([]), '');
});
T('candsAround：首选锚点右侧（画面右侧时首选左侧），三圈 24 个候选', () => {
  const R = dir.candsAround(100, 100, 10, 50, 20, 8, false), L = dir.candsAround(100, 100, 10, 50, 20, 8, true);
  assert.equal(R.length, 24); assert.ok(R[0].x > 100 && R[0].y === 90); assert.ok(L[0].x + 50 < 100);
});
const ov = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
T('placeLabels：同一锚点周围 4 个标签互不重叠、不压障碍；放不下的折叠', () => {
  const mk = (id, prio) => ({id, w:60, h:18, prio, cands:dir.candsAround(200, 200, 8, 60, 18, 4, false)});
  const fixed = [{x:192, y:192, w:16, h:16}];
  const res = dir.placeLabels([mk('a'), mk('b'), mk('c'), mk('d')], fixed, {x:0, y:0, w:600, h:400}, 2);
  const rs = [...res.values()].map(r => ({x:r.x, y:r.y, w:60, h:18}));
  assert.ok([...res.values()].every(r => !r.fold));
  for(let i = 0; i < rs.length; i++){ assert.ok(!ov(rs[i], fixed[0])); for(let j = i + 1; j < rs.length; j++) assert.ok(!ov(rs[i], rs[j]), i + '×' + j); }
  const tight = dir.placeLabels([mk('a'), mk('b')], [], {x:205, y:185, w:75, h:30}, 0);   /* 边界只容得下一个 */
  assert.ok(!tight.get('a').fold && tight.get('b').fold);
});
T('placeLabels：上一帧候选仍可用 → 保持（防抖动）；被占 → 换位', () => {
  const b = prev => ({id:'x', w:40, h:14, prev, cands:[{x:0, y:0}, {x:100, y:0}]});
  assert.equal(dir.placeLabels([b(1)], [], null).get('x').cand, 1);
  assert.equal(dir.placeLabels([b(1)], [{x:95, y:0, w:50, h:20}], null).get('x').cand, 0);
});
T('placeLabels：用户截图那团重叠（标注卡 / 箭头标签 / 指数小牌挤在左侧）→ 两两不重叠、不压锚点，至多折叠一个低优先级标签', () => {
  /* 三个锚点相距 30px：上证、创业板（指数小牌 70×17）、一个簇（标注卡 150×40）+ 两条箭头标签（62×22） */
  const A = [[120, 300], [150, 318], [135, 340]], boxes = [];
  boxes.push({id:'card', w:150, h:40, prio:1, cands:dir.candsAround(135, 340, 12, 150, 40, 8, false)});
  const along = (a, b, w, h) => [.5, .4, .6, .3, .7, .22, .78].flatMap(t => [0, -17, 17].map(o => ({x:a[0] + (b[0] - a[0]) * t - w / 2, y:a[1] + (b[1] - a[1]) * t - h / 2 + o})));
  boxes.push({id:'i1', w:70, h:17, prio:3, cands:dir.candsAround(120, 300, 8, 70, 17, 3, false)});
  boxes.push({id:'i2', w:70, h:17, prio:3, cands:dir.candsAround(150, 318, 8, 70, 17, 3, false)});
  boxes.push({id:'lk1', w:62, h:22, prio:4, cands:along([135, 340], [420, 262], 62, 22)});   /* 两条光笔从这团出发，标签沿曲线找空位（候选多 → 后摆） */
  boxes.push({id:'lk2', w:62, h:22, prio:4, cands:along([120, 300], [300, 380], 62, 22)});
  const fixed = A.map(([x, y]) => ({x:x - 9, y:y - 9, w:18, h:18}));
  const res = dir.placeLabels(boxes, fixed, {x:8, y:34, w:1000, h:700}, 3);
  const placed = boxes.filter(b => !res.get(b.id).fold).map(b => ({...res.get(b.id), w:b.w, h:b.h}));
  assert.ok(placed.length >= 4 && !res.get('card').fold && !res.get('i1').fold && !res.get('i2').fold);   /* 实在放不下的只可能是低优先级的箭头标签（折叠为圆点） */
  for(let i = 0; i < placed.length; i++){ for(const f of fixed) assert.ok(!ov(placed[i], f)); for(let j = i + 1; j < placed.length; j++) assert.ok(!ov(placed[i], placed[j])); }
});
T('freeArea：可用区止于观点卡左缘（留缝），无卡片时到右边距', () => {
  const m = {l:36, t:60, r:24, b:110, gap:26};
  const a = dir.freeArea(1500, 900, {x:1106, y:220, w:372, h:460}, m);
  assert.equal(a.x, 36); assert.equal(a.x + a.w, 1080); assert.equal(a.y + a.h, 790);
  assert.equal(dir.freeArea(1500, 900, null, m).w, 1500 - 24 - 36);
});
T('fitCam：包围盒投影后居中且完整落在可用区内（避开观点卡）', () => {
  const W = 1500, H = 900, area = {x:60, y:86, w:770, h:650}, box = {x0:-300, y0:-120, x1:-80, y1:60};
  const c = dir.fitCam(box, area, W, H, .85, 2.2, .9);
  const scr = (x, y) => ({x:W / 2 + (x - c.x) * c.k, y:H / 2 + (y - c.y) * c.k});
  const p0 = scr(box.x0, box.y0), p1 = scr(box.x1, box.y1);
  assert.ok(p0.x >= area.x && p1.x <= area.x + area.w && p0.y >= area.y && p1.y <= area.y + area.h);
  assert.ok(Math.abs((p0.x + p1.x) / 2 - (area.x + area.w / 2)) < 1e-6);
  assert.ok(p1.x < 1106);
  assert.equal(dir.fitCam({x0:0, y0:0, x1:1, y1:1}, area, W, H, .85, 2.2, .9).k, 2.2);
});

/* ================= 叙事织机：数据层纯函数（src/js/loom-data.js，无 DOM / three 依赖，整模块导入） ================= */
console.log('\nloom · mergeRows / prepNews / buildThreads / parseDayQuery / timeWarp');
const LSRC = readFileSync(new URL('../src/js/loom-data.js', import.meta.url), 'utf8');
const LM = await import('data:text/javascript,' + encodeURIComponent(LSRC));   /* data URL：免 package type 告警 */
const LT0 = Date.UTC(2026,8,24,9)-8*3600e3, LT1 = LT0 + 72*3600e3;          /* 9/24 09:00 BJT 起 72h */
const row = (o) => Object.assign({id:'n'+Math.random().toString(36).slice(2)+':1', time:LT0+3600e3, market:'cn', sec:'宏观', imp:3,
  sentiment:null, sent:0, sentSrv:false, storyId:null, storyTitle:null, themes:[], chain:[], title:'标题', summary:'', tickers:[], entities:[],
  spill:false, src:'财联社电报', url:'https://www.cls.cn/detail/1', rel:0.9}, o);
T('mergeRows：同基准 id 内存版本优先；store 内取 revision 高者', () => {
  const m = LM.mergeRows([row({id:'a:1',title:'旧'}),row({id:'a:3',title:'新修订'}),row({id:'b:1',title:'B'})],[row({id:'b:2',title:'内存B'})]);
  assert.equal(m.length,2);
  assert.equal(m.find(r=>r.id.startsWith('a:')).title,'新修订');
  assert.equal(m.find(r=>r.id.startsWith('b:')).title,'内存B');
});
T('prepNews：窗口外 / 低价值源 / 低相关丢弃；标题去重计 dup；未标注情绪 = null', () => {
  const P = LM.prepNews([
    row({id:'x1:1',title:'【伊朗称霍尔木兹海峡将继续开放】',time:LT0+1e5}),
    row({id:'x2:1',title:'伊朗称霍尔木兹海峡将继续开放',time:LT0+2e5,src:'新浪财经'}),
    row({id:'x3:1',title:'窗口外',time:LT0-1e5}),
    row({id:'x4:1',title:'424B2 filing',src:'SEC Latest Filings'}),
    row({id:'x5:1',title:'低相关八卦',rel:0.2,imp:2}),
    row({id:'x6:1',title:'服务端情绪',sentSrv:true,sentiment:-0.6,time:LT0+3e5}),
  ],LT0,LT1);
  assert.equal(P.news.length,2); assert.equal(P.news[0].dup,1); assert.equal(P.dupN,1);
  assert.equal(P.news[0].sent,null); assert.equal(P.news[1].sent,-0.6);
  assert.equal(P.news[0].id,'x1'); assert.ok(P.news[0]._raw);
});
T('prepNews：URL 发稿日早于条目 3 天以上 = 旧闻剔除', () => {
  const P = LM.prepNews([row({title:'旧闻',url:'https://finance.eastmoney.com/a/202501223884451783.html'})],LT0,LT1);
  assert.equal(P.news.length,0); assert.equal(P.stale,1);
});
T('buildThreads：同类事件降为纤维；独立快讯按母题归并；公司 story 保留成线', () => {
  const rows = [
    ...['000001','000002','000003','000004'].map((c,i)=>row({title:'公司'+i+'：股东拟减持不超过1%股份',tickers:[{code:c}],storyId:'S1',storyTitle:'股东减持',time:LT0+(i+1)*3600e3})),
    ...[0,1,2,3].map(i=>row({title:'伊朗外长就霍尔木兹海峡表态'+i,time:LT0+(i+2)*3600e3})),
    ...[0,1,2].map(i=>row({title:'贵州茅台签订重大合同进展'+i,tickers:[{code:'600519'}],storyId:'S2',storyTitle:'茅台合同',time:LT0+(i+5)*3600e3})),
  ];
  const P = LM.prepNews(rows,LT0,LT1);
  const M = LM.buildThreads({meta:{winStart:LT0,winEnd:LT1},news:P.news,stories:LM.buildStories(P.news),signals:[],series:{},tickers:{}});
  assert.equal(M.cohorts.length,1); assert.match(M.cohorts[0].label,/减持 ×4/);
  const iran = M.threads.find(t=>t.id==='m:hormuz'); assert.ok(iran); assert.equal(iran.n,4);
  const mt = M.threads.find(t=>t.id==='s:S2'); assert.ok(mt); assert.equal(mt.kind,'story'); assert.equal(mt.tk[0],'600519');
});
T('buildThreads：信号验证按 news id 挂结点（T+1d 优先，方向一致 = ✓）', () => {
  const r = row({id:'sig1:2',title:'伊朗外长就霍尔木兹海峡表态',time:LT0+3600e3});
  const P = LM.prepNews([r,row({title:'伊朗再表态霍尔木兹A'}),row({title:'伊朗再表态霍尔木兹B'})],LT0,LT1);
  const M = LM.buildThreads({meta:{winStart:LT0,winEnd:LT1},news:P.news,stories:[],signals:[{id:'sig1:2',t0:LT0,dir:-1,code:'600519',chg30:0.5,chg1d:-1.2}],series:{},tickers:{}});
  const n = M.byId.get('sig1'); assert.equal(n._sig.ok,1); assert.equal(n._sig.basis,'T+1d');
});
T('parseDayQuery：5 日分时 HHMM（北京时间）→ 毫秒时间戳，按步长抽稀', () => {
  const d = {data:{sh600519:{data:[{date:'20260924',data:['0930 1250.01 1 1','0931 1249.99 1 1','0932 1247.28 1 1','1500 1237.00 1 1']}]}}};
  const pts = LM.parseDayQuery(d,'sh600519',2);
  assert.equal(pts[0][0],Date.UTC(2026,8,24,1,30)); assert.equal(pts[0][1],1250.01);
  assert.equal(pts.length,3); assert.equal(pts[pts.length-1][1],1237);
});
T('buildTimeWarp：u 单调、inv(u(t))≈t、≥90 分钟空窗识别', () => {
  const news = []; for(let t=LT0;t<LT1;t+=10*60e3){ if(t>LT0+10*3600e3&&t<LT0+13*3600e3)continue; news.push({t}); }
  const w = LM.buildTimeWarp(news,LT0,LT1);
  assert.ok(w.u(LT0+5*3600e3)<w.u(LT0+6*3600e3));
  assert.ok(Math.abs(w.inv(w.u(LT0+30*3600e3))-(LT0+30*3600e3))<60e3);
  assert.equal(w.gaps.length,1);
});
T('cleanTitle：去【】外壳与电头', () => {
  assert.equal(LM.cleanTitle('【美伊谈判陷入僵局】'),'美伊谈判陷入僵局');
  assert.equal(LM.cleanTitle('财联社9月27日电，伊朗称将开放海峡'),'伊朗称将开放海峡');
});


/* ================= 放映厅 DAILY CUT：数据层纯函数（src/js/film-data.js，无 DOM / 无 import，整模块导入） ================= */
console.log('\nfilm · retime / holdLayout / 配色措辞 / holdCaption / 持仓 / normalizeScript / voicePlan');
const FSRC = readFileSync(new URL('../src/js/film-data.js', import.meta.url), 'utf8');
const FD = await import('data:text/javascript,' + encodeURIComponent(FSRC));
const BAR = 2.4;
const SH = [['cold',2],['line0',2],['line1',2],['line2',2],['breadth',3],['ladder',3],['hold',2],['horizon',2],['end',1]];
const mkShots = L => { let a = 0; return L.map(([id, b]) => { const s = { id, t0: a, t1: a + b * BAR }; a += b * BAR; return s; }); };
const onGrid = shots => shots.every((s, i) => Math.abs(s.t0 / BAR - Math.round(s.t0 / BAR)) < 1e-6 && (i === 0 ? s.t0 === 0 : Math.abs(s.t0 - shots[i - 1].t1) < 1e-9));
T('retime：无持仓删 hold，其后镜头前移、仍落在 100BPM 小节线上、总长少 2 小节', () => {
  const r = FD.retime(mkShots(SH), { bar: BAR, hold: false });
  assert.ok(!r.some(s => s.id === 'hold'));
  assert.ok(onGrid(r));
  assert.equal(r.find(s => s.id === 'horizon').t0, 33.6);
  assert.equal(+r[r.length - 1].t1.toFixed(4), +(45.6 - 2 * BAR).toFixed(4));
});
T('retime：有持仓但脚本缺 hold → 补 2 小节于 horizon 前；end 恒在最后；未知 id / 重复 id 丢弃；时长量化到小节', () => {
  const src = mkShots([['cold',2],['end',1],['line0',2],['bogus',2],['line0',2],['horizon',2]]); src[2].t1 += .7;   /* line0 实长 5.5s → 2 小节 */
  const r = FD.retime(src, { bar: BAR, hold: true });
  assert.deepEqual(r.map(s => s.id), ['cold','line0','hold','horizon','end']);
  assert.equal(r[1].bars, 2); assert.ok(onGrid(r));
  assert.equal(r[r.length - 1].id, 'end');
});
T('retime：空 / 非法输入不崩，至少有片尾', () => {
  assert.deepEqual(FD.retime(null, { bar: BAR, hold: false }).map(s => s.id), ['end']);
});
T('涨跌配色/符号：0 与四舍五入到 0 都是持平（无 +/−），红涨绿跌', () => {
  assert.equal(FD.fmtPct(0), '0.00%'); assert.equal(FD.fmtPct(-0.001), '0.00%'); assert.equal(FD.fmtPct(1), '+1.00%'); assert.equal(FD.fmtPct(-1.224), '−1.22%');
  assert.equal(FD.fmtPct(null), '—');
  assert.equal(FD.tone(0.004), 'flat'); assert.equal(FD.tone(0.2), 'up'); assert.equal(FD.tone(-0.2), 'down');
  assert.equal(FD.moveWord(0), '持平'); assert.equal(FD.moveWord(-0.6), '跌0.6%'); assert.equal(FD.moveWord(1.14), '涨1.14%'); assert.equal(FD.moveWord(2), '涨2%');
  assert.equal(FD.fmtChg(-48.15), '−48.15'); assert.equal(FD.fmtChg(0), '0.00');
});
const POS = [{code:'600519',name:'贵州茅台',cost:1000,shares:200,realPx:1237,chg:-0.0114,real:true},{code:'688836',name:'宇树科技-W',cost:600,shares:67,realPx:488,chg:-0.006,real:true},
  {code:'300750',name:'宁德时代',cost:260,shares:300,realPx:290,chg:0.012,real:true},{code:'601899',name:'紫金矿业',cost:30,shares:3000,realPx:28,chg:-0.0446,real:true},
  {code:'000001',name:'平安银行',cost:11,shares:100,realPx:11,chg:0,real:true},{code:'002594',name:'比亚迪',cost:90,shares:0,realPx:100,chg:0,real:true}];
T('pickHoldings：按市值取前 4，份额 0 剔除，total 为有效持仓数', () => {
  const pk = FD.pickHoldings(POS, 4);
  assert.deepEqual(pk.list.map(p => p.code), ['600519','300750','601899','688836']);
  assert.equal(pk.total, 5);
});
T('buildHoldings：行情优先、缺则回落实时价/涨跌（chg 小数）；组合涨跌按昨收市值加权', () => {
  const pk = FD.pickHoldings(POS.slice(0, 2), 4);
  const { holdings, portfolio } = FD.buildHoldings(pk.list, { '600519': { price: 1237, prev: 1251.24, pct: -1.14, pts: [[1, 2], [2, 3]] } }, pk.total);
  assert.equal(holdings.length, 2); assert.equal(holdings[0].pts.length, 2);
  assert.equal(holdings[1].name, '宇树科技'); assert.ok(Math.abs(holdings[1].pct - (-0.6)) < 1e-9);
  assert.ok(Math.abs(holdings[0].dayPnl - (1237 - 1251.24) * 200) < 1e-6);
  assert.ok(portfolio.dayPct < 0 && portfolio.dayPct > -1.2);
  const { holdings: h2 } = FD.buildHoldings([{ code: 'x', name: 'X', shares: 10, realPx: null }], {}, 1);
  assert.equal(h2.length, 0);   /* 无价可用 → 不上镜 */
});
T('holdCaption：1 只点名、2 只逐只列举、4 只组合 + 波动最大者；≤28 字', () => {
  const H = (n, pct) => ({ name: n, pct });
  assert.equal(FD.holdCaption([H('贵州茅台', -1.14)], { dayPct: -1.14 }), '你的持仓：贵州茅台今日跌1.14%');
  assert.equal(FD.holdCaption([H('贵州茅台', -1.14), H('宇树科技', -0.6)], { dayPct: -1.08 }), '你的持仓：贵州茅台跌1.14%，宇树科技跌0.6%');
  const c4 = FD.holdCaption([H('贵州茅台', -1.14), H('紫金矿业', -4.46), H('宁德时代', 1.2), H('宇树科技', 0)], { dayPct: -2.03 });
  assert.equal(c4, '你的持仓今日跌2.03%，紫金矿业跌4.46%');
  assert.equal(FD.holdCaption([H('平安银行', 0)], { dayPct: 0 }), '你的持仓：平安银行今日持平');
  for (const c of [c4, FD.holdCaption([H('很长很长的名字股份有限公司', 3.33), H('另一个很长很长的名字', -2.22), H('第三个名字也很长', 1)], { dayPct: .5 })]) assert.ok([...c].length <= 28, c);
  assert.equal(FD.holdCaption([], null), '');
});
T('holdLayout：1–4 只 × 横竖屏，坐标有限、标注在画内；≥3 只行星按 x 递增（引线不交叉）', () => {
  for (const P of [false, true]) for (let n = 1; n <= 4; n++) {
    const L = FD.holdLayout(n, P), W = P ? 1080 : 1920, H = P ? 1920 : 1080;
    assert.equal(L.planets.length, n); assert.equal(L.labels.length, n);
    const xy = L.planets.map(p => FD.planetXY(L, p, p.a));
    for (const [x, y] of xy) { assert.ok(Number.isFinite(x) && Number.isFinite(y)); assert.ok(x > 0 && x < W && y > 0 && y < H, `n=${n} P=${P} ${x},${y}`); }
    for (const lb of L.labels) if (lb.mode !== 'adjacent') assert.ok(lb.x >= 0 && lb.x <= W && lb.y > 0 && lb.y < H - 250);
    if (n >= 3) for (let i = 1; i < n; i++) assert.ok(xy[i][0] > xy[i - 1][0]);
  }
});
T('flashCount / flashPick：快剪不超镜头 45%，连板优先，结果按首封时间', () => {
  assert.equal(FD.flashCount(20, 7.2, .6), 20); assert.equal(FD.flashCount(40, 7.2, .6), 21); assert.equal(FD.flashCount(40, 4.8, .6), 14);
  const fl = [{ n: 'a', lbc: 1, fbt: '092500' }, { n: 'b', lbc: 1, fbt: '093000' }, { n: 'c', lbc: 3, fbt: '100000' }, { n: 'd', lbc: 1, fbt: '094500' }];
  assert.deepEqual(FD.flashPick(fl, 2).map(z => z.n), ['a', 'c']);
  assert.equal(FD.sealPct(.839), 83.9); assert.equal(FD.sealPct(83.9), 83.9); assert.equal(FD.sealPct(null), null);
  assert.equal(FD.ratioText(1084, 4001), '涨跌比  1 : 3.7'); assert.equal(FD.ratioText(3000, 1000), '涨跌比  3.0 : 1'); assert.equal(FD.ratioText(0, 0), '');
});
const RAW = { date: '2026-09-24', meta: { day_kind: 'pre_holiday', next_open: '2026-09-28', bpm: 100 },
  indices: [{ key: 'sh000001', label: '上证指数', price: 3888.37, prev: 3936.52, chg: -48.15, pct: -1.22 }, { key: 'sz399001', label: '深证成指', pct: -2.34 }],
  lines: [{ tag: '全球债市', head: '10年期美债收益率升至5.04%', key: { raw: '5.04%', in_head: true }, stock: { code: '601995', name: '中金公司', is_index: false, why: '券商' }, times: [1], rep_t: 1 }],
  breadth: { up: 1084, down: 4001, flat: 137, top: [{ name: '教育', pct: .96 }], bot: [] }, ladder: null,
  horizon: { reopen: { t: Date.parse('2026-09-28T09:30:00+08:00'), title: 'A股节后复市 · 当日解禁 611.5 亿' }, items: [] },
  shots: mkShots(SH), captions: [{ shot: 'cold', text: '节前最后一日，上证收跌1.22%', src: 'tpl' }, { shot: 'line0', text: '美债收益率升至5.04%', src: 'ai' }, { shot: 'ladder', text: '涨停', src: 'ai' }],
  tagline: '今天，市场在担心什么', tts: [{ shot: 'cold', i: 0, url: '/v1/film/audio/2026-09-24/0', dur: 3.44 }, { shot: 'line0', i: 1, url: '/a/1', dur: 6.5 }, { shot: 'ladder', i: 5, url: '/a/5', dur: 3 }] };
T('normalizeScript：缺素材的镜头剔除（line1/2、ladder），无持仓删 hold，时间线重排；节前 → 节后航标', () => {
  const S = FD.normalizeScript(RAW, {});
  assert.deepEqual(S.shots.map(s => s.id), ['cold','line0','breadth','horizon','end']);
  assert.ok(onGrid(S.shots)); assert.equal(S.dur, S.shots[S.shots.length - 1].t1);
  assert.equal(S.horizon.title, '节后航标'); assert.equal(S.horizon.events[0].title, 'A股复市'); assert.equal(S.horizon.events[0].sub, '当日解禁 611.5 亿');
  assert.equal(S.cold.chips.length, 1); assert.equal(S.lineN, 1);
  assert.ok(!S.tts.some(v => v.shot === 'ladder'));   /* 镜头已删，配音随之丢弃 */
  assert.equal(S.dayLabel, '2026.09.24 周四');
});
T('normalizeScript：有持仓 → hold 镜头 + 本机字幕（capSrc=local），持仓数据只在本地模型', () => {
  const pk = FD.pickHoldings(POS.slice(0, 1), 4), { holdings, portfolio } = FD.buildHoldings(pk.list, {}, pk.total);
  const S = FD.normalizeScript(RAW, { holdings, portfolio });
  assert.ok(S.shots.some(s => s.id === 'hold'));
  assert.equal(S.capSrc.hold, 'local'); assert.ok(S.captions.hold.startsWith('你的持仓'));
  const S2 = FD.normalizeScript({ ...RAW, meta: { bpm: 100 } }, {}); assert.equal(S2.horizon.title, '明日航标');
});
T('normalizeScript：空脚本不崩（只剩冷开场 + 片尾）', () => {
  const S = FD.normalizeScript({ date: '2026-09-24', shots: [] }, {});
  assert.deepEqual(S.shots.map(s => s.id), ['cold', 'end']); assert.equal(S.cold.main, null); assert.equal(S.breadth, null);
});
T('voicePlan：配音起点 = 字幕起点（冷开场 +1.6s / 其余 +0.3s），上一句未完则顺延、不重叠', () => {
  const S = FD.normalizeScript(RAW, {}); const vp = FD.voicePlan(S);
  assert.equal(vp[0].shot, 'cold'); assert.equal(vp[0].t, 1.6);
  const l0 = vp.find(v => v.shot === 'line0'); assert.ok(Math.abs(l0.t - (1.6 + 3.44 + .08)) < 1e-9);   /* 冷开场句 3.44s 念到 5.04s → 主线句顺延到 5.12s（原定 5.1s） */
  const RAW2 = { ...RAW, tts: [{ shot: 'line0', i: 1, url: '/a/1', dur: 2 }] }; assert.equal(FD.voicePlan(FD.normalizeScript(RAW2, {})).find(v => v.shot === 'line0').t, 4.8 + .3);
  for (let i = 1; i < vp.length; i++) if (vp[i - 1].dur && vp[i].dur) assert.ok(vp[i].t >= vp[i - 1].t + vp[i - 1].dur - 1e-9);
});
T('parseMinute / parseDay：日期对不上返回 null（回看旧片不串用今日分时）；qt 取价/昨收/涨幅', () => {
  const d = { data: { sh000001: { data: { date: '20260924', data: ['0930 3925.32 1 1', '0931 3921.49 1 1'] }, qt: { sh000001: ['1', '上证指数', '000001', '3888.37', '3936.52'].concat(Array(27).fill('0'), ['-1.22']) } } } };
  const r = FD.parseMinute(d, 'sh000001', '2026-09-24');
  assert.equal(r.pts.length, 2); assert.equal(r.prev, 3936.52); assert.equal(r.pct, -1.22);
  assert.equal(r.pts[0][0], Date.parse('2026-09-24T09:30:00+08:00'));
  assert.equal(FD.parseMinute(d, 'sh000001', '2026-09-23'), null);
  const dq = { data: { sh601995: { data: [{ date: '20260922', prec: '31.80', data: ['0930 31.80 1', '1500 32.10 1'] }] } } };
  const r2 = FD.parseDay(dq, 'sh601995', '2026-09-22'); assert.equal(r2.price, 32.1); assert.ok(Math.abs(r2.pct - (32.1 / 31.8 - 1) * 100) < 1e-9);
  assert.equal(FD.parseDay(dq, 'sh601995', '2026-09-24'), null);
});
T('filmSym / exportName：指数裸码按 000→沪 399→深；文件名 antitone-dailycut-YYYYMMDD-16x9[-private].mp4', () => {
  assert.equal(FD.filmSym('sh000001', true), 'sh000001'); assert.equal(FD.filmSym('000001', true), 'sh000001'); assert.equal(FD.filmSym('399006', true), 'sz399006');
  assert.equal(FD.filmSym('601995', false, c => 'sh' + c), 'sh601995');
  assert.equal(FD.exportName('2026-09-24', '16:9', false), 'antitone-dailycut-20260924-16x9.mp4');
  assert.equal(FD.exportName('2026-09-24', '9:16', true, 'webm'), 'antitone-dailycut-20260924-9x16-private.webm');
});

/* ================= 放映厅 DAILY CUT v2（src/js/film-v2.js：import film-data.js → esbuild 打包成单模块后 data URL 导入；导入时不触 DOM） ================= */
console.log('\nfilm v2 · normalizeV2 / 配音清单 / beat·lag·flat / 无持仓删镜重排 / 配乐事件');
const { buildSync: esbuildSync } = await import('esbuild');
const { fileURLToPath } = await import('node:url');
const FV2SRC = esbuildSync({ entryPoints: [fileURLToPath(new URL('../src/js/film-v2.js', import.meta.url))], bundle: true, format: 'esm', write: false, platform: 'neutral', logLevel: 'silent' }).outputFiles[0].text;
const FV = await import('data:text/javascript,' + encodeURIComponent(FV2SRC));
/* 2026-09-28 出片样片（prototypes/film-v2/days/2026-09-28-final/v2/script.json）的镜头表 + 精简 data */
const V2SH = [['question', [], 5.13, 6], ['index', ['IDX'], 7.73, 8.4], ['trend', ['TREND'], 5.79, 7.2], ['global', ['GLB'], 7.32, 8.4], ['breadth', ['BRD'], 7.74, 8.4], ['sectors', ['SEC'], 7.66, 8.4],
  ['story', ['S5'], 7.66, 8.4], ['stock', ['S6'], 7.35, 8.4], ['portfolio', [], 1.54, 4.8], ['horizon', ['HZN'], 6.48, 7.2], ['close', [], 5.01, 6], ['end', [], null, 2.4]];
const RAW2 = (() => { let a = 0; return { date: '2026-09-28', ver: 2, day_kind: 'post_holiday', title: '节后补跌，硬科技退潮', question: '外盘平稳，A股为何补跌？', mood: 'tense', voice: 'Ethan', tempo: 1.2, duration: 84, published: true,
  shots: V2SH.map(([type, bind, audio, dur], i) => { const s = { type, bind, onscreen: type === 'end' ? '' : type + '屏', narration: type === 'end' || type === 'portfolio' ? '' : '旁白' + i, src: type === 'end' ? 'fixed' : 'ai', audio, dur, t0: a, t1: a + dur }; a += dur; return s; }),
  portfolio_variants: { beat: '你的持仓跑在指数前面。', lag: '你的持仓跌得比指数更重。', flat: '你的持仓与指数步调接近。' },
  data: { indices: [{ key: 'sh000001', label: '上证指数', price: 3823.62, prev: 3888.37, chg: -64.75, pct: -1.67 }, { key: 'sz399006', label: '创业板指', pct: -4.53 }],
    stories: { S5: { tag: '全球债市', head: '全球债券平均收益率创2007年以来最高', imp: 5, t: 1790265224000, stock: { code: '601995', name: '中金公司', is_index: false, pct: -1.68 } } },
    events: [{ t: 1790771400000, title: '美国核心PCE·GDP', imp: 5 }, { t: 1790656200000, title: '澳洲联储利率决议', imp: 5 }], next_open: '2026-09-29' } }; })();
const HS = pcts => pcts.map((pct, k) => ({ code: '60000' + k, name: '股' + k, rawName: '股' + k, pct, price: 10, prev: 10 / (1 + pct / 100), shares: 100 }));
T('normalizeV2：ver/日期/片名/题眼；镜头 id = 类型+原序号（唯一）、中文名；时间线连续、dur = 84', () => {
  const S = FV.normalizeV2(RAW2, { holdings: HS([-1]), portfolio: { dayPct: -1, total: 5 } });
  assert.equal(S.ver, 2); assert.equal(S.day, '2026-09-28'); assert.equal(S.dayLabel, '2026.09.28 周一'); assert.equal(S.BEAT, .6);
  assert.equal(S.title, '节后补跌，硬科技退潮'); assert.equal(S.tagline, '外盘平稳，A股为何补跌？'); assert.equal(S.dayKindZh, '节后首日');
  assert.deepEqual(S.shots.map(s => s.id), ['question0','index1','trend2','global3','breadth4','sectors5','story6','stock7','portfolio8','horizon9','close10','end11']);
  assert.equal(new Set(S.shots.map(s => s.id)).size, S.shots.length);
  assert.deepEqual(S.shots.map(s => s.name).slice(0, 3), ['题眼', '收盘', '走势']); assert.equal(S.shots[8].name, '你的持仓'); assert.equal(S.shots[11].name, '片尾');
  S.shots.forEach((s, k) => { assert.equal(s.type, V2SH[k][0]); if (k) assert.ok(Math.abs(s.t0 - S.shots[k - 1].t1) < 1e-9); });
  assert.equal(S.dur, 84); assert.equal(S.shots[0].act, 1); assert.equal(S.shots[11].act, 0);
  assert.equal(S.EV[0].title, '澳洲联储利率决议');   /* 事件按时间排序 */
});
T('normalizeV2：配音清单 = 有旁白的镜头 cap-<原序号> + 持仓镜头按组合选的 pv-*；不生成远程音频 URL', () => {
  const S = FV.normalizeV2(RAW2, { holdings: HS([-1]), portfolio: { dayPct: -1 } });
  assert.deepEqual(S.tts.map(v => v.name), ['cap-0','cap-1','cap-2','cap-3','cap-4','cap-5','cap-6','cap-7','pv-beat','cap-9','cap-10']);
  assert.ok(S.tts.every(v => v.url == null), '整个旁白时间表不带远程音频地址'); assert.equal(S.tts[8].shot, 'portfolio8');
  assert.equal(S.tts[1].dur, 7.73); assert.equal(S.captions.portfolio8, '你的持仓跑在指数前面。'); assert.equal(S.capSrc.portfolio8, 'pv'); assert.equal(S.captions.index1, '旁白1');
  assert.ok(!S.tts.some(v => v.shot === 'end11'));
  const vp = FV.voicePlanV2(S);   /* 旁白起点 = t0 + 0.3；时长先用脚本 audio，解码后用 buf */
  assert.equal(vp.length, 11); assert.equal(vp[1].t, 6.3); assert.ok(Math.abs(vp[2].t1 - (14.7 + 5.79 + .35)) < 1e-9); assert.equal(vp[1].t1, 14.4 - .05);
  S.tts[2].buf = { duration: 9.9 }; assert.equal(FV.voicePlanV2(S)[2].t1, 21.6 - .05);   /* 解码后按真实时长，但不越过镜头末尾 */
});
T('pickPv / normalizeV2：组合 vs 上证 差 >0.3 跑赢、<−0.3 跑输、其余相近（边界按 2 位小数）；无组合涨跌 → 等权兜底', () => {
  assert.equal(FV.pickPv(-1.36, -1.67), 'beat'); assert.equal(FV.pickPv(-1.37, -1.67), 'flat'); assert.equal(FV.pickPv(-1.97, -1.67), 'flat'); assert.equal(FV.pickPv(-1.98, -1.67), 'lag');
  assert.equal(FV.pickPv(null, -1.67), 'flat'); assert.equal(FV.pickPv(1, null), 'flat');
  assert.equal(FV.normalizeV2(RAW2, { holdings: HS([-3]), portfolio: { dayPct: -3 } }).pv, 'lag');
  assert.equal(FV.normalizeV2(RAW2, { holdings: HS([-1.5]), portfolio: { dayPct: -1.5 } }).pv, 'flat');
  const S = FV.normalizeV2(RAW2, { holdings: HS([1, -4]), portfolio: { dayPct: null } });
  assert.equal(S.pf, -1.5); assert.equal(S.pv, 'flat'); assert.equal(S.tts.find(v => v.shot === 'portfolio8').name, 'pv-flat');
});
T('normalizeV2：无持仓 → 删持仓镜头，其后镜头前移 4.8s、总长 79.2；pv 配音不出现；配音序号仍对应原镜头', () => {
  const S = FV.normalizeV2(RAW2, {});
  assert.ok(!S.shots.some(s => s.type === 'portfolio')); assert.equal(S.shots.length, 11);
  assert.equal(S.shots.find(s => s.type === 'horizon').t0, 63.6); assert.equal(S.shots.find(s => s.type === 'horizon').id, 'horizon9');
  assert.equal(S.dur, 79.2); assert.equal(S.shots[S.shots.length - 1].t1, 79.2);
  assert.ok(!S.tts.some(v => v.name.startsWith('pv-'))); assert.equal(S.tts.find(v => v.shot === 'close10').name, 'cap-10');
  assert.ok(Math.abs(FV.voicePlanV2(S).find(v => v.shot === 'close10').t - (70.8 + .3)) < 1e-9);
});
T('normalizeV2：未知镜头类型丢弃、缺 dur 用 t1−t0；空脚本不崩', () => {
  const S = FV.normalizeV2({ date: '2026-09-28', ver: 2, shots: [{ type: 'bogus', dur: 3 }, { type: 'question', t0: 0, t1: 5, narration: 'x' }, { type: 'end', dur: 2.4 }] }, {});
  assert.deepEqual(S.shots.map(s => s.id), ['question1', 'end2']); assert.equal(S.dur, 7.4); assert.equal(S.tts[0].name, 'cap-1');
  const E = FV.normalizeV2({ date: '2026-09-28', ver: 2 }, {}); assert.equal(E.shots.length, 0); assert.equal(E.dur, 0);
});
T('buildEventsV2：按时间排序；每镜 pad；指数镜砸下 impact；持仓镜每只一声 thud；片尾钟声', () => {
  const S = FV.normalizeV2(RAW2, { holdings: HS([-1, 2, .5]), portfolio: { dayPct: .2 } }), ev = FV.buildEventsV2(S);
  for (let k = 1; k < ev.length; k++) assert.ok(ev[k].t >= ev[k - 1].t);
  assert.equal(ev.filter(e => e.type === 'pad').length, 12);
  assert.equal(ev.find(e => e.type === 'impact').t, 7);
  assert.equal(ev.filter(e => e.type === 'thud').length, 3);
  assert.ok(ev.some(e => e.type === 'bell' && e.t === 81.6));
});
T('v1 脚本仍走 normalizeScript（渲染模型 ver 恒为 1，不误入 v2 分支）', () => {
  const S = FD.normalizeScript({ ...RAW, ver: 1 }, {});
  assert.equal(S.ver, 1); assert.deepEqual(S.shots.map(s => s.id), ['cold','line0','breadth','horizon','end']);
  assert.equal(FD.chapterName(S, 'line0'), '今日主线');
  const S2 = FV.normalizeV2(RAW2, {}); assert.equal(FD.chapterName(S2, 'story6'), '主线'); assert.equal(FD.chapterNo(S2, 3), 4);
});

/* ================= 引力场 MY GRAVITY：数据模型（src/js/gravity-model.js，无 DOM / 无 import，整模块导入） ================= */
console.log('\ngravity · 行业映射 / 简称 / 命中去误报 / 强度·净情绪·潮汐 / 视图');
const GSRC = readFileSync(new URL('../src/js/gravity-model.js', import.meta.url), 'utf8');
const GM = await import('data:text/javascript,' + encodeURIComponent(GSRC));
const GT = Date.UTC(2026,8,24,2);
let gid = 0;
const gn = (o) => Object.assign({id:'g'+(++gid), t:GT+gid*60e3, mk:'cn', sec:'宏观', imp:3, sent:0.4, tk:[], ent:[], ch:[], title:'', sum:'', src:'财联社', url:'', dup:0}, o);
const prof = (code, name, path, news) => GM.profileOf(code, name, path, news || []);
T('industryInfo：东财行业 → 板块（按行业维护，非按个股）；末级作展示；空/不识别 → null', () => {
  const m = p => (GM.industryInfo(p) || {}).sec;
  assert.equal(m('食品饮料-饮料-白酒'), '消费'); assert.equal(GM.industryInfo('食品饮料-饮料-白酒').ind, '白酒');
  assert.equal(m('机械设备-机器人-服务机器人'), '科技');
  assert.equal(m('电气设备-电源设备-储能设备'), '新能源');
  assert.equal(m('交运设备-汽车-乘用车'), '新能源'); assert.equal(m('交运设备-汽车-汽车零部件'), '制造');
  assert.equal(m('有色金属-贵金属-黄金'), '能源'); assert.equal(m('有色金属-基本金属-铜'), '能源');
  assert.equal(m('公用事业-环保-环保'), '能源'); assert.equal(m('信息技术-计算机硬件-专用计算机设备'), '科技');
  assert.equal(m('医药生物-医药商业-医药商业'), '医药'); assert.equal(m('非银金融-证券-证券'), '金融');
  assert.equal(m('社会服务-酒店餐饮-酒店'), '消费');   /* 「酒店」不能落进白酒规则 */
  assert.equal(GM.industryInfo(''), null); assert.equal(GM.industryInfo('火星产业'), null);
});
T('aliasesOf：去 -W/股份/科技后缀、去省份前缀；地名/后缀剥完只剩行业泛词的不作简称；美股加代码', () => {
  assert.deepEqual(GM.aliasesOf('贵州茅台', '600519'), ['贵州茅台', '茅台']);
  assert.deepEqual(GM.aliasesOf('宇树科技-W', '688836'), ['宇树科技-W', '宇树科技', '宇树']);
  assert.deepEqual(GM.aliasesOf('五 粮 液', '000858'), ['五粮液']);
  assert.ok(!GM.aliasesOf('上海机场', '600009').includes('机场'));
  assert.deepEqual(GM.aliasesOf('苹果', 'AAPL'), ['苹果', 'AAPL']);
  assert.equal(GM.normCode('600519.SH'), '600519'); assert.equal(GM.normCode('00700'), '700'); assert.equal(GM.normCode('0700.HK'), '700'); assert.equal(GM.normCode('AAPL.O'), 'AAPL');
});
T('直接命中：tk≤3 可信；多票汇总稿（tk>3）未点名 → 降权 ×0.35；点名则满权', () => {
  const P = prof('600519', '贵州茅台', '食品饮料-饮料-白酒');
  assert.equal(GM.hitOne(gn({tk:['600519'], title:'白酒板块午后走强'}), '600519', P).w, 1);
  const r = GM.hitOne(gn({tk:['600519','000858','000568','600809','002304'], title:'北向资金今日净买入前五'}), '600519', P);
  assert.equal(r.kind, 'direct'); assert.equal(r.w, GM.ROUNDUP_W); assert.equal(r.via, '汇总');
  assert.equal(GM.hitOne(gn({tk:['600519','000858','000568','600809'], title:'茅台批价企稳，名酒普涨'}), '600519', P).w, 1);
  const byName = GM.hitOne(gn({title:'茅台1935今年销售收入达120亿元'}), '600519', P);
  assert.equal(byName.kind, 'direct'); assert.ok(byName.via.includes('茅台'));
});
T('歧义简称：「苹果期货」即使服务端标了 AAPL 也不算；「苹果发布 iPhone」算；无金融语境不算', () => {
  const P = prof('AAPL', '苹果', '');
  assert.equal(GM.hitOne(gn({tk:['AAPL'], title:'郑商所苹果期货主力合约大涨3%'}), 'AAPL', P), null);
  assert.equal(GM.hitOne(gn({title:'红富士苹果收购价上调，果农惜售'}), 'AAPL', P), null);
  assert.equal(GM.hitOne(gn({title:'苹果发布会：iPhone 18 首销超预期'}), 'AAPL', P).kind, 'direct');
  assert.equal(GM.hitOne(gn({title:'今天吃了一个苹果'}), 'AAPL', P), null);
  assert.equal(GM.hitOne(gn({title:'AAPL盘后涨2%'}), 'AAPL', P).kind, 'direct');
});
T('传导命中：行业专属词满权；泛词（算力/黄金）×0.35 且须节点方向非 0、板块/商品级；排除词生效', () => {
  const P = prof('600519', '贵州茅台', '食品饮料-饮料-白酒');
  const c1 = GM.hitOne(gn({ch:[{n:'美联储降息',d:1,c:.6,k:'macro'},{n:'高端白酒需求',d:1,c:.7,k:'sector_index'}]}), '600519', P);
  assert.equal(c1.kind, 'chain'); assert.equal(c1.node, 1); assert.equal(c1.w, 1); assert.ok(Math.abs(c1.s - .7) < 1e-9);
  const g = GM.hitOne(gn({ch:[{n:'节假日消费需求',d:1,c:.6,k:'sector_index'}]}), '600519', P);
  assert.equal(g.w, GM.GEN_W); assert.ok(g.gen);
  assert.equal(GM.hitOne(gn({ch:[{n:'节假日消费需求',d:0,c:.6,k:'sector_index'}]}), '600519', P), null);   /* 泛词方向为 0 不算 */
  assert.equal(GM.hitOne(gn({ch:[{n:'消费电子需求',d:1,c:.6,k:'sector_index'}]}), '600519', P), null);       /* 排除词 */
  const S = prof('603019', '中科曙光', '信息技术-计算机硬件-专用计算机设备');
  assert.equal(GM.hitOne(gn({ch:[{n:'AI算力资本开支',d:1,c:.5,k:'stock'}]}), '603019', S), null);        /* 个股节点上的泛词不算 */
  assert.equal(GM.hitOne(gn({ch:[{n:'A股算力板块',d:1,c:.5,k:'sector_index'}]}), '603019', S).w, GM.GEN_W);
  assert.equal(GM.hitOne(gn({ch:[{n:'AI服务器出货',d:1,c:.5,k:'stock'}]}), '603019', S).w, 1);
  const R = prof('688836', '宇树科技-W', '机械设备-机器人-服务机器人');
  assert.equal(GM.hitOne(gn({ch:[{n:'AI算力需求',d:1,c:.8,k:'sector_index'}]}), '688836', R), null);    /* 算力 ≠ 机器人 */
  assert.equal(GM.hitOne(gn({ch:[{n:'人形机器人板块',d:1,c:.8,k:'sector_index'}]}), '688836', R).w, 1);
});
T('强度 = Σimp·w(直接) + 0.35×Σimp·w(传导)；净情绪去重键 id|code（原型 id+code 无分隔符会串键）', () => {
  const P = prof('600519', '贵州茅台', '食品饮料-饮料-白酒');
  const h = GM.hitsOf('600519', P, [gn({tk:['600519'], imp:4, sent:.5}), gn({imp:2, ch:[{n:'白酒动销',d:-1,c:1,k:'sector_index'}]})]);
  assert.ok(Math.abs(h.intensity - (4 + .35 * 2)) < 1e-9);
  const mk = (id, code, s) => ({n:{id, imp:1}, code, kind:'direct', s, w:1});
  const hold = [{hits:{all:[mk('a1','23',1)]}}, {hits:{all:[mk('a12','3',-1)]}}];
  const ns = GM.netSent(hold);
  assert.equal(ns.n, 2); assert.equal(ns.net, 0);   /* 两条不同命中都计入（原型会把 'a1'+'23' 与 'a12'+'3' 当成同一条） */
});
const GP = (o) => Object.assign({real:true, chg:0}, o);
T('buildView 持仓：市值=现价×股数；昨收=现价/(1+chg)；潮汐朝最大仓位板块（茅台 → 消费）；自选作卫星', () => {
  const V = GM.buildView({positions:[GP({code:'600519',name:'贵州茅台',cost:1000,shares:200,realPx:1237,chg:-.0114}), GP({code:'688836',name:'宇树科技-W',cost:600,shares:67,realPx:488,chg:-.006})],
    watch:[{code:'600519',name:'贵州茅台'},{code:'300750',name:'宁德时代',real:true,realPx:290,chg:.01}], industry:{'600519':'食品饮料-饮料-白酒','688836':'机械设备-机器人-服务机器人'}, news:[]});
  assert.equal(V.mode, 'hold'); assert.equal(V.hold[0].value, 247400); assert.ok(Math.abs(V.hold[0].prev - 1237/(1-.0114)) < 1e-9);
  assert.equal(V.sats.length, 1); assert.equal(V.sats[0].code, '300750');
  assert.equal(V.stats.tide.sec, '消费'); assert.ok(V.stats.tide.secW > .88);
  assert.ok(Math.abs(V.stats.tide.dir * 180 / Math.PI - 108) < 25);   /* 方向靠近 SECT_ANG 消费 108° */
});
T('buildView 无持仓 → 自选等权行星（名义 1 万/只，标 wl）；都无 → empty；行星超 28 截断并计数', () => {
  const W = [{code:'600519',name:'贵州茅台',base:1000,real:true,realPx:1250,chg:0}, {code:'000858',name:'五粮液',base:130,real:true,realPx:117,chg:0}];
  const V = GM.buildView({positions:[], watch:W, industry:{}, news:[]});
  assert.equal(V.mode, 'watch'); assert.ok(V.hold.every(h => h.wl && Math.abs(h.value - 10000) < 1e-6 && Math.abs(h.w - .5) < 1e-9));
  assert.ok(Math.abs(V.hold.find(h => h.code === '600519').pnlPct - 25) < 1e-9);
  assert.equal(GM.buildView({positions:[], watch:[], news:[]}).mode, 'empty');
  assert.ok(GM.buildView({positions:[], watch:[], news:[]}).stats.empty);
  const many = Array.from({length:31}, (_, i) => GP({code:String(600000+i), name:'股'+i, cost:10, shares:100+i, realPx:10}));
  const V2 = GM.buildView({positions:many, watch:[], news:[]});
  assert.equal(V2.hold.length, GM.MAXP); assert.equal(V2.cut.hold, 3); assert.equal(V2.hold[0].code, '600030');   /* 按市值保留前 28 */
});

/* ================= 止盈止损：posAlertHits（app.js 抽取；修 state.quotes 数组被当字典用 → 从未触发） ================= */
console.log('\nposAlertHits · 止盈止损');
const PA = new Function(extractFn('posAlertHits') + '\nreturn posAlertHits;')();
T('现价取持仓行 realPx：茅台成本 1000 现价 1237（+23.7%）→ 止盈；当日去重；次日再提醒', () => {
  const fired = {}, al = {on:true, tp:.2, sl:.08};
  const pos = [{code:'600519', cost:1000, shares:200, realPx:1237, real:true}, {code:'688836', cost:600, shares:67, realPx:488, real:true}];
  const r = PA(pos, al, '2026-09-24', fired);
  assert.deepEqual(r.map(x => x.p.code + ':' + x.kind), ['600519:tp', '688836:sl']);
  assert.equal(PA(pos, al, '2026-09-24', fired).length, 0);
  assert.equal(PA(pos, al, '2026-09-25', fired).length, 2);
});
T('无实时行情（real=false）/ 关闭 / 缺成本 → 不提醒', () => {
  const al = {on:true, tp:.2, sl:.08};
  assert.equal(PA([{code:'1', cost:10, shares:1, realPx:20, real:false}], al, 'd', {}).length, 0);
  assert.equal(PA([{code:'1', cost:10, shares:1, realPx:20, real:true}], {on:false, tp:.2, sl:.08}, 'd', {}).length, 0);
  assert.equal(PA([{code:'1', cost:0, shares:1, realPx:20, real:true}], al, 'd', {}).length, 0);
});

/* ================= 修订版路由 / 缺口补拉（app.js 抽取；2026-09-28 修「约 22% 条目从未收到已标注修订版」） ================= */
console.log('\n修订版路由 · titleDupOther / staleRevision / replayPage / cursorRestorable');
const RV = new Function(['baseIdOf','revOf','titleDupOther','staleRevision','replayPage','cursorRestorable'].map(extractFn).join('\n') +
  '\nconst CURSOR_MAX_AGE=24*3600e3;\nreturn {baseIdOf,revOf,titleDupOther,staleRevision,replayPage,cursorRestorable};')();
T('baseIdOf / revOf：WS 稳定 id + 修订号；REST 无后缀 → 0', () => {
  assert.equal(RV.baseIdOf('56f2-a:2'), '56f2-a'); assert.equal(RV.revOf('56f2-a:2'), 2);
  assert.equal(RV.baseIdOf('56f2-a'), '56f2-a'); assert.equal(RV.revOf('56f2-a'), 0);
  assert.equal(RV.baseIdOf(null), ''); assert.equal(RV.revOf(undefined), 0);
});
T('9/25 复现：同一事件、标题未变的标注版 3 分钟后到达 → 不再误判为「另一条同标题新闻」', () => {
  const now = Date.now(), tp = {id:'56f2-a', at:now - 3*60e3};          /* byTitle 登记的是 rev1 的基准 id */
  const rev2 = {id:'56f2-a:2'};
  assert.equal(tp.id !== rev2.id, true);                                   /* 旧判定：基准 id 对比带修订号 id —— 恒真（bug） */
  assert.equal(RV.titleDupOther(tp, RV.baseIdOf(rev2.id), now), false);   /* 新判定：走完整追平路径（落盘 + 板块/传导链/题材） */
  assert.equal(RV.titleDupOther(tp, 'other-event', now), true);           /* 真正的跨事件同标题仍合并 */
  assert.equal(RV.titleDupOther({id:'x', at:now - 11*60e3}, 'y', now), false); /* 10 分钟窗外 */
  assert.equal(RV.titleDupOther(undefined, 'y', now), false);
});
T('staleRevision：旧修订 / 未标注版迟到不回写；新修订照常追平', () => {
  assert.equal(RV.staleRevision({id:'X:1', _rev:2, pending:false}, {id:'X:1', pending:true}), true);   /* after_seq 重放 rev1 */
  assert.equal(RV.staleRevision({id:'X:2', pending:false}, {id:'X:1', pending:false}), true);
  assert.equal(RV.staleRevision({id:'X:1', pending:true}, {id:'X:2', pending:false}), false);          /* 标注版到达 */
  assert.equal(RV.staleRevision({id:'X:2', pending:false}, {id:'X:3', pending:false}), false);         /* 故事线更新 */
  assert.equal(RV.staleRevision({id:'X', pending:false}, {id:'X:1', pending:true}), true);             /* REST 首载（已标注）后 WS 重放未标注 rev1 */
  assert.equal(RV.staleRevision({id:'X', pending:true}, {id:'X:2', pending:false}), false);
});
T('replayPage：服务端 {events,next_cursor,has_more}（旧实现读 items → 恒空）', () => {
  const p = RV.replayPage({events:[{sequence:5},{sequence:7}], next_cursor:'7', has_more:true}, 3);
  assert.equal(p.evs.length, 2); assert.equal(p.next, 7); assert.equal(p.more, true);
  const q = RV.replayPage({events:[{sequence:8}], next_cursor:'8', has_more:false}, 7);
  assert.equal(q.next, 8); assert.equal(q.more, false);
  assert.equal(RV.replayPage({items:[{sequence:4}]}, 3).evs.length, 1);                 /* 旧 items 形态兼容 */
  assert.equal(RV.replayPage([{sequence:4}], 3).more, false);                              /* 裸数组 <200 → 无更多 */
  assert.equal(RV.replayPage({events:[], next_cursor:'9', has_more:true}, 9).more, false); /* 游标不前进 → 防死循环 */
  assert.equal(RV.replayPage(null, 9).evs.length, 0);
});
T('cursorRestorable：24h 内的本机游标续传；过旧 / 空值不续', () => {
  const now = Date.now();
  assert.equal(RV.cursorRestorable({lastSeq:1065081, at:now - 3600e3}, now), 1065081);
  assert.equal(RV.cursorRestorable({lastSeq:1065081, at:now - 25*3600e3}, now), 0);
  assert.equal(RV.cursorRestorable({lastSeq:null, at:now}, now), 0);
  assert.equal(RV.cursorRestorable(null, now), 0);
  assert.equal(RV.cursorRestorable({lastSeq:5}, now), 0);                                  /* 无时间戳 = 来历不明 */
});

/* ================= 市场气象：数据模型（src/js/weather-model.js，无 DOM / 无 import，整模块导入；prepNews 用织机同一实现） ================= */
console.log('\nweather · 气团归属 / 风源推断 / 配色 / 分时波动 / 宽度气压');
const WSRC = readFileSync(new URL('../src/js/weather-model.js', import.meta.url), 'utf8');
const WX = await import('data:text/javascript,' + encodeURIComponent(WSRC));
const wr = (o) => Object.assign({id:'w'+Math.random().toString(36).slice(2)+':1', time:Date.UTC(2026,8,25,8), market:'cn', sec:'宏观', imp:3,
  sent:0, sentSrv:false, sentiment:null, title:'测试情报标题', summary:'', tickers:[], entities:[], chain:[], impacts:[], spill:false, src:'财联社', url:''}, o);
const conv = (o) => WX.wxConv(wr(o), LM.prepNews);
T('A股本土情报 → A股气团；未标注 = 情绪 null + 冷灰半浓度', () => {
  const n = conv({});
  assert.equal(n._g, 0); assert.equal(n._o, -1); assert.equal(n.sent, null);
  const g = WX.sentLin(null).map(v => v * .5); n._c.forEach((v, i) => assert.ok(Math.abs(v - g[i]) < 1e-9));
});
T('本机 ~98% 为 cn：传导条目的风源取传导链首个海外节点，其次 impact_markets', () => {
  const a = conv({spill:true, chain:[{node:'基建', market:null}, {node:'纳指', market:'market.us_equity'}, {node:'原油', market:'market.oil'}]});
  assert.equal(a._o, 1); assert.equal(a._g, 1);                                              /* 港美气团吹向 A股 */
  const b = conv({spill:true, impacts:['market.cn_equity','market.gold']});
  assert.equal(b._o, 2); assert.equal(b._g, 2);                                              /* 宏观气团 */
  const c = conv({spill:true, chain:[{node:'基建', market:'market.cn_bond'}]});
  assert.equal(c._o, -1); assert.equal(c._g, 0);                                             /* 无海外节点 → 不起风 */
  const d = conv({market:'hk', impacts:['market.cn_equity']});
  assert.equal(d._o, 1);                                                                     /* 港股原生 + 影响 A股 = 风 */
  assert.equal(conv({market:'macro'})._g, 2); assert.equal(conv({market:'us'})._g, 1);
});
T('情绪上色：服务端情绪优先；利好偏红、利空偏绿（全站同一语义）', () => {
  const up = conv({sentSrv:true, sentiment:.6, sent:.6}), dn = conv({sentSrv:true, sentiment:-.6, sent:-.6});
  assert.equal(up.sent, .6); assert.equal(dn.sent, -.6);
  assert.ok(up._c[0] > up._c[1]); assert.ok(dn._c[1] > dn._c[0]);
  assert.match(WX.sentCss(.6), /^oklch\(/);
});
T('低相关 / 旧闻（URL 发稿日早 3 天以上）不注入', () => {
  assert.equal(conv({rel:.3, imp:3}), null);
  assert.equal(conv({url:'https://finance.eastmoney.com/a/202501221234567890.html'}), null);
  assert.ok(conv({rel:.3, imp:4}));
});
T('mkSeries：按北京日分组、跨日不计收益；波动 > 0；prevToday 透传', () => {
  const d0 = Date.UTC(2026,8,24,1,30), pts = [];
  for (let i = 0; i < 20; i++) pts.push([d0 + i * 300e3, 3800 + (i % 2 ? 6 : -6)]);
  pts.push([d0 + 86400e3, 3900]);
  const S = WX.mkSeries(pts, 3790);
  assert.equal(S.days.length, 2); assert.equal(S.prevToday, 3790);
  assert.ok(S.vol[10] > 0); assert.ok(S.vol[20] < S.vol[19] * 1.5);   /* 隔夜跳空 +2.6% 不计入湍流 */
  assert.equal(S.dayLast.get(WX.bjDay0(d0)), pts[19][1]);
});
T('sinkOf：跌多下沉 / 涨多上扬，仅交易日交易时段生效', () => {
  const d0 = WX.bjDay0(Date.UTC(2026,8,24,4)), mid = d0 + 11 * 3600e3, night = d0 + 20 * 3600e3;
  const weak = {adv:1200, dec:3900, flat:100, total:5200}, strong = {adv:4000, dec:1000, flat:200, total:5200};
  assert.ok(WX.sinkOf(weak, mid, true) > .4); assert.ok(WX.sinkOf(strong, mid, true) < 0);
  assert.equal(WX.sinkOf(weak, night, true), 0); assert.equal(WX.sinkOf(weak, mid, false), 0); assert.equal(WX.sinkOf(null, mid, true), 0);
  assert.equal(WX.moodWord(72), '亢奋'); assert.equal(WX.moodWord(50), '中性'); assert.equal(WX.moodWord(30), '恐慌');
});

/* ================= 安全加固（2026-09-29 · K7/K8/K10/C5） ================= */
console.log('\nsecurity helpers');
T('validCode：A 股裸码 / 后缀保留，sh/sz/bj 前缀归一为裸码', () => {
  assert.equal(api.validCode('600519'), '600519'); assert.equal(api.validCode(' 600519.sh '), '600519.SH');
  assert.equal(api.validCode('sh600519'), '600519'); assert.equal(api.validCode('SZ000001'), '000001'); assert.equal(api.validCode('bj830799'), '830799');
});
T('validCode：港股 4–5 位 / hk 前缀 / 5 位 .HK；美股字母 + 交易所后缀', () => {
  assert.equal(api.validCode('0700'), '0700'); assert.equal(api.validCode('hk00700'), '00700'); assert.equal(api.validCode('00700.HK'), '00700.HK');
  assert.equal(api.validCode('aapl'), 'AAPL'); assert.equal(api.validCode('BRK.B'), 'BRK.B'); assert.equal(api.validCode('aapl.oq'), 'AAPL.OQ');
  assert.equal(api.validCode('brk.b.n'), 'BRK.B.N'); assert.equal(api.validCode('USB'), 'USB');
});
T('validCode：拒绝注入 / 畸形代码', () => {
  for (const bad of ['', null, '600519"><img src=x onerror=1>', '6005190', '12', 'TOOLONGX', 'AAPL.OQX', '../etc', 'sh60051', 'hk123456', '600519.HK', '<b>']) assert.equal(api.validCode(bad), '', String(bad));
});
T('impClamp：整数化并夹到 1..5；非数 / 0 → 默认 3', () => {
  assert.equal(api.impClamp(4.4), 4); assert.equal(api.impClamp(9), 5); assert.equal(api.impClamp(-2), 1);
  assert.equal(api.impClamp('5'), 5); assert.equal(api.impClamp('x"><b>'), 3); assert.equal(api.impClamp(0), 3); assert.equal(api.impClamp(undefined), 3);
});
T('safeId / safeTk / cleanName：去掉可闭合属性或标签的字符', () => {
  assert.equal(api.safeId('evt_1a2b:3'), 'evt_1a2b:3'); assert.equal(api.safeId('a" onmouseover="x'), 'aonmouseover=x');
  assert.equal(api.safeTk('600519.SH'), '600519.SH'); assert.equal(api.safeTk('60<0519>'), '600519');
  assert.equal(api.cleanName('贵州茅台'), '贵州茅台'); assert.equal(api.cleanName('AT&T'), 'AT&T');
  assert.equal(api.cleanName('<img src=x onerror="alert(1)">茅台'), 'img src=x onerror=alert(1)茅台');
  assert.equal(api.qNum('12.5'), '12.5'); assert.equal(api.qNum('1<b>'), '--'); assert.equal(api.qNum(''), '--');
});
T('cleanNewsFields：映射层统一净化 id / imp / impRaw / storyId / tickers', () => {
  const n = api.cleanNewsFields({id:'n1"><x', imp:'7', impRaw:'4.26x', storyId:'st"1', tickers:[{code:'600519"', name:'茅"台'}, {code:'<>', name:'x'}], themes:['theme.ai', 'theme."x']});
  assert.equal(n.id, 'n1x'); assert.equal(n.imp, 5); assert.equal(n.impRaw, null); assert.equal(n.storyId, 'st1');
  assert.deepEqual(n.tickers, [{code:'600519', name:'茅台'}]); assert.deepEqual(n.themes, ['theme.ai', 'theme.x']);
  assert.equal(api.cleanNewsFields({id:'', imp:3}).id.startsWith('x'), true);
});
T('safeLinkUrl：只放行 http(s)', () => {
  assert.equal(api.safeLinkUrl('https://a.com/x?y=1&z=2'), 'https://a.com/x?y=1&z=2');
  assert.equal(api.safeLinkUrl('javascript:alert(1)'), ''); assert.equal(api.safeLinkUrl('data:text/html,1'), ''); assert.equal(api.safeLinkUrl('not a url'), '');
});
T('mdLink：stock 过代码白名单、news 过 id 字符集，属性值转义', () => {
  assert.equal(api.mdLink('茅台', 'stock', 'sh600519'), '<a class="co-lnk" data-kind="stock" data-id="600519">茅台</a>');
  assert.equal(api.mdLink('x', 'stock', '600519"onclick="1'), 'x');
  assert.equal(api.mdLink('n', 'news', 'evt_1:2'), '<a class="co-lnk" data-kind="news" data-id="evt_1:2">n</a>');
  assert.equal(api.mdLink('n', 'news', 'a"b'), 'n');
});
T('mdLite：链接捕获组不能闭合属性（引号注入 / javascript: / 非法代码）', () => {
  const h1 = api.mdLite('[点我](https://evil.com/"onmouseover="alert(1))');
  assert.ok(!h1.includes('"onmouseover')); assert.ok(h1.includes('data-url="https://evil.com/%22onmouseover=%22alert(1"'));
  const h2 = api.mdLite('[x](news:a"onclick="1)'); assert.ok(!h2.includes('data-id="a"'));
  const h3 = api.mdLite('[茅台](sh600519) [腾讯](hk00700) [苹果](usAAPL)');
  assert.ok(h3.includes('data-id="600519"') && h3.includes('data-id="00700"') && h3.includes('data-id="AAPL"'));
  const h4 = api.mdLite('[原文](https://a.com/?q=1&x=2)'); assert.ok(h4.includes('data-url="https://a.com/?q=1&amp;x=2"'));
  const h5 = api.mdLite('<script>alert(1)</script>'); assert.ok(!h5.includes('<script>'));
});
T('pollBackoffMs：30s 起指数退避、封顶 5min、±25% 抖动', () => {
  assert.equal(api.pollBackoffMs(1, .5), 30e3); assert.equal(api.pollBackoffMs(2, .5), 60e3); assert.equal(api.pollBackoffMs(9, .5), 300e3);
  assert.equal(api.pollBackoffMs(1, 0), 22500); assert.equal(api.pollBackoffMs(9, 1), 375e3);
});
T('jitterMs：±50% 且不超过上限', () => {
  assert.equal(api.jitterMs(1000, 0, 0), 500); assert.equal(api.jitterMs(1000, 0, 1), 1500);
  assert.equal(api.jitterMs(30000, 30000, 1), 30000); assert.equal(api.jitterMs(30000, 30000, 0), 15000);
});

/* ================= 深度研报：事实表纯函数（src/js/research-facts.js，无 DOM / 无 import，整模块导入） ================= */
console.log('\nresearch · 单季拆分 / TTM / 异常检测 / 反向 DCF / 情景估值 / 文稿校验');
const RF = await import('data:text/javascript,' + encodeURIComponent(readFileSync(new URL('../src/js/research-facts.js', import.meta.url), 'utf8')));
/* 夹具：宇树科技 688836 东财 F10 主要指标（2026-10-03 实测，字段裁剪） */
const ZY = (d,t,rev,np,kf,ry,ny,ky,gm,nm,roe,extra) => ({REPORT_DATE:d+' 00:00:00',REPORT_TYPE:t,TOTALOPERATEREVE:rev,PARENTNETPROFIT:np,KCFJCXSYJLR:kf,
  TOTALOPERATEREVETZ:ry,PARENTNETPROFITTZ:ny,KCFJCXSYJLRTZ:ky,XSMLL:gm,XSJLL:nm,ROEJQ:roe,...(extra||{})});
const UNI = [
  ZY('2026-06-30','中报',1152245550.58,273999911.92,243930300,48.54,955.59,-19.34,56.01,23.78,9.99,{JYXJLYYSR:0.2009,BPS:7.91}),
  ZY('2026-03-31','一季报',422840542.29,50013826.62,40253600,68.5,-47.7,null,58.4,11.8,1.9),
  ZY('2025-12-31','年报',1699269304.88,278210460.61,590752769.5,332.64,191.4,null,60.4,16.4,13.52,{JYXJLYYSR:0.394}),
  ZY('2025-09-30','三季报',1167490082.7,105331420.43,430612300,null,null,null,null,null,null),
  ZY('2025-06-30','中报',775719212.64,-32024502.89,302433500,null,null,null,60.15,null,null),  /* 毛利率由东财 XSMLL_TB −6.89%（相对）反推 */
  ZY('2025-03-31','一季报',250958706.94,95602511.45,84836500,null,null,null,null,null,null),
  ZY('2024-12-31','年报',392770657.05,95474703.69,78476500,146.8,956.6,null,57.2,24.3,10.5),
];
const UNI_RAW = {code:'688836',name:'宇树科技',quote:{price:450.4,totalShares:404464340,floatShares:30087720,date:'2026-09-30'},zyzb:UNI,
  lifts:[{FREE_DATE:'2027-02-19 00:00:00',CURRENT_FREE_SHARES:226.9428,TOTAL_RATIO:0.005611,FREE_SHARES_TYPE:'首发机构配售股份',BATCH_HOLDER_NUM:1},
         {FREE_DATE:'2027-08-19 00:00:00',CURRENT_FREE_SHARES:22874.5132,TOTAL_RATIO:0.565551,FREE_SHARES_TYPE:'首发原股东限售股份',BATCH_HOLDER_NUM:42},
         {FREE_DATE:'2026-08-19 00:00:00',CURRENT_FREE_SHARES:100,TOTAL_RATIO:0.01,FREE_SHARES_TYPE:'已解禁',BATCH_HOLDER_NUM:1}],
  peers:{gzbj:[{CORRE_SECURITY_CODE:'行业中值',PE_TTM:53.14,PS_TTM:5.56},{CORRE_SECURITY_CODE:'002008',CORRE_SECURITY_NAME:'大族激光',PE_TTM:41.4,PS_TTM:3.36},
    {CORRE_SECURITY_CODE:'688836',CORRE_SECURITY_NAME:'宇树科技',PE_1Y:270.52,PE_2Y:164.92,PE_3Y:110.64}]},
  kline:[{ts:'2026-08-19',close:900,high:1100,low:850},{ts:'2026-09-30',close:450.4,high:460,low:440}]};
const UF = RF.buildFacts(UNI_RAW);
T('单季拆分：累计相减，2025Q2 归母倒推为负（原报告漏掉的点）', () => {
  const q2 = UF.quarters.find(q => q.label === '2025Q2');
  assert.equal(RF.yi(q2.np), -1.28); assert.equal(RF.yi(q2.kf), 2.18); assert.equal(q2.derived, true);
  assert.equal(RF.yi(UF.quarters.find(q => q.label === '2026Q2').np), 2.24);
  assert.ok(!UF.quarters.some(q => q.y === 2024)); /* 2024 只有年报：不猜单季 */
});
T('TTM：最新累计 + 上年年报 − 上年同期', () => {
  assert.equal(UF.facts.rev_ttm.value, 20.76); assert.equal(UF.facts.np_ttm.value, 5.84); assert.equal(UF.facts.kf_ttm.value, 5.32);
  assert.match(UF.facts.np_ttm.formula, /2026中报 \+ 2025年报 − 2025中报/);
});
T('口径：半年 ROE 标「未年化」，年化单列；市值 = 价 × 总股本（不是原报告的 2025 亿）', () => {
  assert.equal(UF.facts.roe_latest.basis, '累计·未年化'); assert.equal(UF.facts.roe_latest_ann.value, 20);
  assert.equal(UF.facts.cap.value, 1821.71); assert.equal(UF.facts.float_ratio.value, 7.4);
  assert.equal(UF.facts.pe_ttm_kf.value, 342.3); assert.equal(UF.facts.ps_ttm.value, 87.8);
  assert.equal(UF.facts.cons_np_2026.value, 6.73); /* 东财预测 PE 反推的隐含一致预期 */
});
T('异常检测：单季为负 / 归母扣非增速背离 / 增收降利率 / 毛利率下滑 / 12 个月内大额解禁 / 低流通盘', () => {
  const t = UF.anomalies.map(a => a.title).join('|');
  for (const k of ['2025Q2 单季归母净利为负', '归母净利与扣非净利增速方向相反', '营收高增但净利率下降', '毛利率同比下滑', '2027-08-19 解禁 56.6% 总股本', '流通盘极小'])
    assert.ok(t.includes(k), '缺异常：' + k);
  assert.ok(!t.includes('2027-02-19'), '0.6% 的小额解禁不应报异常');
  assert.equal(UF.lockups.length, 2, '已过期批次不计入');
});
T('反向 DCF / 消化年数：可解释的极简公式', () => {
  const r = RF.reverseDcf({cap: 1e11, base: 1e9, r: 0.1, years: 10, exitPe: 25});
  assert.ok(Math.abs(r.needProfit - 1e11 * Math.pow(1.1, 10) / 25) < 1);
  assert.ok(Math.abs(r.cagr - (Math.pow(r.needProfit / 1e9, 0.1) - 1)) < 1e-12);
  assert.equal(RF.reverseDcf({cap: 1e11, base: -1}), null);
  assert.ok(Math.abs(RF.yearsToDigest(300, 30, 0.3) - Math.log(10) / Math.log(1.3)) < 1e-9);
  assert.equal(RF.yearsToDigest(20, 30, 0.3), 0);
  assert.equal(UF.facts.rdcf_cagr.value, 42.9);
});
T('情景估值：代码算每股价值，概率和≠100 / 熊>牛 / 参数越界 报错', () => {
  const ok = RF.valueScenarios({bear:{prob:30,rev_cagr:15,net_margin:12,pe:35},base:{prob:50,rev_cagr:35,net_margin:18,pe:50},bull:{prob:20,rev_cagr:60,net_margin:22,pe:70}}, UF);
  assert.deepEqual(ok.errs, []); assert.equal(ok.T, 2028);
  const b = ok.out.base; assert.ok(Math.abs(b.rev - 1699269304.88 * Math.pow(1.35, 3)) < 1);
  assert.ok(Math.abs(b.perShare - b.np * 50 / Math.pow(1.1, ok.discountYears) / 404464340) < 1e-6);
  assert.ok(ok.out.bear.perShare < b.perShare && b.perShare < ok.out.bull.perShare);
  const bad = RF.valueScenarios({bear:{prob:50,rev_cagr:60,net_margin:30,pe:90},base:{prob:40,rev_cagr:10,net_margin:10,pe:20},bull:{prob:20,rev_cagr:500,net_margin:10,pe:20}}, UF);
  assert.ok(bad.errs.some(e => /概率之和为 110/.test(e))); assert.ok(bad.errs.some(e => /熊 ≤ 基 ≤ 牛/.test(e))); assert.ok(bad.errs.some(e => /超出合理范围/.test(e)));
});
T('文稿校验：禁投资建议用语 / 未知 key / 手写数字回溯事实表', () => {
  const iss = RF.validateText('营收 {{rev_ttm}}，{{nope}}，PE 高达 999 倍，PS 87.8 倍，给予买入评级，目标价 600 元，阈值 3 倍', UF);
  const ty = iss.map(i => i.type + ':' + i.text);
  assert.ok(ty.includes('banned:给予买入评级') && ty.includes('banned:目标价') && ty.includes('unknown_key:nope'));
  assert.ok(ty.includes('unverified_number:999 倍') && ty.includes('unverified_number:600 元'));
  assert.ok(!ty.some(t => /87\.8|3 倍/.test(t)), '事实表里有的数 / 小整数阈值不报');
  assert.deepEqual(RF.validateText('北向资金买入 {{cap}}', UF), [], '「北向资金买入」不是投资建议');
  assert.ok(!RF.scrubBanned('维持增持评级，目标价 500').includes('增持'));
});
T('fillFacts：{{key}} → 带单位与期间；未知 key 保留供校验', () => {
  assert.equal(RF.fillFacts('扣非 {{kf_latest_yoy}}', UF), '扣非 -19.3%（2026中报）');
  assert.equal(RF.fillFacts('市值 {{cap}}', UF), '市值 1,821.7 亿元');
  assert.equal(RF.fillFacts('{{kf_latest_yoy}}', UF, {period: false}), '-19.3%');
  assert.equal(RF.fillFacts('{{nope}}', UF), '{{nope}}');
});
T('fillFacts：模型在 {{key}} 后多写的单位被吞掉（不出现「53.1 倍（东财行业）倍」）', () => {
  assert.equal(RF.fillFacts('{{pe_ttm}}倍PE', UF), '311.8 倍PE');
  assert.equal(RF.fillFacts('{{cap}}亿，扣非 {{kf_latest_yoy}}%下滑', UF), '1,821.7 亿元，扣非 -19.3%（2026中报）下滑');
  assert.equal(RF.fillFacts('{{gm_latest_yoy_pt}}个百分点', UF, {period: false}), '-4.1 个百分点');
  assert.equal(RF.fillFacts('{{cap}}元', UF), '1,821.7 亿元', '亿元 后的「元」同样吞掉');
  assert.equal(RF.fillFacts('{{cap}}年', UF), '1,821.7 亿元', '不同单位也吞（校验阶段已按 unit_mismatch 送修）');
});
T('validateText：阈值类句子（skipNumbers）只查禁词与 key，不做数字回溯', () => {
  assert.deepEqual(RF.validateText('竞品降价超 15%', UF, [], {skipNumbers: true}), []);
  assert.equal(RF.validateText('竞品降价超 15%', UF).length, 1);
  assert.equal(RF.validateText('目标价 15 元', UF, [], {skipNumbers: true})[0].type, 'banned');
});
T('宁德研报回归：负号 / 双重否定 / 单位用错 / 方向判断矛盾 / 合规标记不进正文', () => {
  assert.equal(RF.fillFacts('相对现价 -{{kf_latest_yoy}}', UF), '相对现价 -19.3%（2026中报）', '不出现「--19.3%」');
  assert.equal(RF.fillFacts('毛利率下滑 {{gm_latest_yoy_pt}}', UF), '毛利率下滑 4.1 个百分点（2026中报）', '不出现「下滑 -4.1」');
  assert.equal(RF.fillFacts('扣非同比 {{kf_latest_yoy}}', UF), '扣非同比 -19.3%（2026中报）', '中性动词保留符号');
  assert.ok(RF.validateText('经营现金流净额 {{float_ratio}} 亿元', UF).some(i => i.type === 'unit_mismatch'));
  assert.ok(!RF.validateText('流通占比 {{float_ratio}}%', UF).some(i => i.type === 'unit_mismatch'));
  const UFC = RF.addComps(structuredClone(UF), [{verified:true,name:'甲',code:'1',role:'核心',pe:53,ps:5.6},{verified:true,name:'乙',code:'2',role:'核心',pe:40,ps:4}]);
  assert.equal(RF.claimConflicts('当前 PE、PS 均低于行业平均水平', UFC).length, 2, 'PE 342 / PS 87.8 都高于可比');
  assert.equal(RF.claimConflicts('{{ps_ttm}} 显著高于可比公司', UFC).length, 0);
  assert.equal(RF.claimConflicts('PE 很低', UF).length, 0, '没提行业不比');
  const sc = RF.scrubBanned('基准情景目标价 350.5 元，相对现价有 20% 上行空间，牛市空间巨大');
  assert.ok(!/〔|目标价|上行空间|空间巨大/.test(sc), sc);
  assert.ok(RF.validateText('相对现价有 23.7% 上行空间', UF).some(i => i.type === 'banned'));
});
T('可比公司：AI 选、代码核实；指标与本公司同口径；中位数剔除亏损；参考公司不进中位数', () => {
  const m = RF.compMetrics(UNI, 1821.71);
  assert.equal(m.pe, UF.facts.pe_ttm.value, '同一套 TTM 口径'); assert.equal(m.ps, UF.facts.ps_ttm.value); assert.equal(m.rev_yoy, 48.5);
  const fs = RF.addComps(structuredClone(UF), [
    {verified:true,name:'甲',code:'1',role:'核心',pe:30,ps:3},{verified:true,name:'乙',code:'2',role:'核心',pe:-20,ps:5},
    {verified:true,name:'丙',code:'3',role:'核心',pe:50,ps:7},{verified:true,name:'参',code:'4',role:'参考',pe:999,ps:99},
    {verified:false,name:'未核实',code:'5',role:'核心',pe:1,ps:1}]);
  assert.equal(fs.comps.length, 4, '未核实的不入表');
  assert.equal(fs.facts.comp_pe_med.value, 40, '30 / 50 取中位，亏损与参考不计');
  assert.equal(fs.facts.comp_ps_med.value, 5, '3 / 5 / 7');
  assert.ok(fs.anomalies.some(a => a.key === 'val_extreme'), 'PE 342 > 3×40');
  assert.ok(RF.chartSpecs(fs).peers.x.includes('可比中位数'));
});
T('网页来源：域名分级 / 外部数字入表须有来源 / [Wn] 引用检查', () => {
  assert.equal(RF.gradeSource('https://www.szse.cn/disclosure/x.pdf'), 'A');
  assert.equal(RF.gradeSource('https://www.cls.cn/detail/1'), 'B');
  assert.equal(RF.gradeSource('https://guba.eastmoney.com/news,300750,1.html'), 'D', '东财股吧是论坛，不因 eastmoney.com 升级');
  assert.equal(RF.gradeSource('https://mp.weixin.qq.com/s/abc'), 'D');
  assert.equal(RF.gradeSource('not a url'), 'C');
  const fs = structuredClone(UF); fs.sources = [{id:'W1',grade:'B',site:'财联社'},{id:'W2',grade:'D',site:'雪球'}];
  assert.equal(RF.addExtFacts(fs, [{claim:'全球动力电池市占率',value:37.9,unit:'%',period:'2026H1',sources:['W1']},{claim:'无来源',value:1,sources:[]},{claim:'来源不存在',value:2,sources:['W9']}]), 1);
  assert.equal(fs.facts.ext_1.basis, '外部来源 W1'); assert.equal(RF.fillFacts('{{ext_1}}', fs), '37.9%（2026H1）');
  assert.deepEqual(RF.citeIssues('市占率第一 [W1][W9]', fs).map(i => i.type), ['unknown_source']);
  assert.equal(RF.citeIssues('如果…那么… [W2]', fs, {pillar:true})[0].type, 'weak_source', 'D 级不能撑支柱');
  assert.equal(RF.citeIssues('背景 [W2]', fs).length, 0, '非支柱可引用 D 级作背景');
});
T('宁德研报二次回归：无出处的事实性说法 / 更多双重否定词', () => {
  assert.deepEqual(RF.unsourcedClaims('前五大客户包括吉利、长安。动力电池收入占比 {{mix_p1_share}}。全球份额第一 [W1]。'), ['前五大客户包括吉利、长安。']);
  assert.deepEqual(RF.unsourcedClaims('如果份额维持，那么估值修复。机构持仓变动频繁'), ['机构持仓变动频繁']);
  assert.equal(RF.unsourcedClaims('公司 2026-10-20 召开董事会审议三季报 [E3]').length, 0, '证据编号也算出处');
  assert.equal(RF.fillFacts('较现价跌 {{kf_latest_yoy}}', UF), '较现价跌 19.3%（2026中报）');
  assert.equal(RF.fillFacts('距高点回撤 {{kf_latest_yoy}}', UF), '距高点回撤 19.3%（2026中报）');
  assert.equal(RF.fillFacts('相对现价折价 -{{kf_latest_yoy}}', UF), '相对现价折价 19.3%（2026中报）', '「折价」已表方向，不再带负号');
});
T('宁德研报三次回归：数字含义错配 / 高毛利业务说成拖累 / 内部用语外泄 / 审稿读法', () => {
  const UF2 = RF.buildFacts({...UNI_RAW, mainop: [
    {REPORT_DATE:'2025-12-31 00:00:00',REPORT_NAME:'2025年报',MAINOP_TYPE:'2',ITEM_NAME:'人形机器人',MAIN_BUSINESS_INCOME:8.68e8,MBI_RATIO:0.511,GROSS_RPOFIT_RATIO:0.632},
    {REPORT_DATE:'2025-12-31 00:00:00',REPORT_NAME:'2025年报',MAINOP_TYPE:'2',ITEM_NAME:'四足机器人',MAIN_BUSINESS_INCOME:6.98e8,MBI_RATIO:0.411,GROSS_RPOFIT_RATIO:0.567}]});
  assert.equal(RF.claimConflicts('市占率稳在 {{mix_p1_share}} 基本盘', UF2).length, 1);
  assert.equal(RF.claimConflicts('收入占比 {{mix_p1_share}}', UF2).length, 0);
  assert.equal(RF.claimConflicts('人形机器人业务拖累整体毛利', UF2).length, 1, '63.2% > 60.4%');
  assert.equal(RF.claimConflicts('四足机器人拉低毛利', UF2).length, 0, '56.7% < 60.4%');
  assert.equal(RF.claimConflicts('对标仅限【可比公司】表内企业', UF2).length, 1);
  assert.equal(RF.claimConflicts('低于可比中位数 {{comp_pe_med}}，外部数据 {{ext_1}}', UF2).filter(x=>/内部用语/.test(x)).length, 0, '合法 {{key}} 不算外泄');
  assert.equal(RF.claimConflicts('参见 comp_pe_med 字段', UF2).filter(x=>/内部用语/.test(x)).length, 1);
  assert.equal(RF.fillFacts('份额 {{mix_p1_share}}', UF2, {label:true}), '份额 51.1%〔人形机器人 收入占比·2025年报〕');
});
T('证据分级：公告 A / 经营数据 B / 媒体 C / 会见表态 D', () => {
  assert.equal(RF.gradeEvidence({kind:'ann',title:'2026年半年度报告'}), 'A');
  assert.equal(RF.gradeEvidence({kind:'news',title:'宇树科技中标电网巡检机器人项目，合同金额 1.2 亿元'}), 'B');
  assert.equal(RF.gradeEvidence({kind:'news',title:'宇树科技与南方电网签署战略合作框架协议'}), 'C', '框架协议无金额、不是订单');
  assert.equal(RF.gradeEvidence({kind:'news',title:'孟凡利会见王兴兴'}), 'D');
  assert.equal(RF.gradeEvidence({kind:'news',title:'具身智能企业密集发布模型'}), 'C');
});
T('图表 spec：单季组合图 / 情景柱（现价高亮）', () => {
  const sp = RF.chartSpecs(UF);
  assert.equal(sp.quarterly.type, 'combo'); assert.deepEqual(sp.quarterly.x.slice(-2), ['2026Q1', '2026Q2']);
  assert.equal(sp.lockup.x.length, 2);
  const v = RF.valueScenarios({bear:{prob:30,rev_cagr:15,net_margin:12,pe:35},base:{prob:50,rev_cagr:35,net_margin:18,pe:50},bull:{prob:20,rev_cagr:60,net_margin:22,pe:70}}, UF);
  const sc = RF.scenarioChart(v, 450.4); assert.equal(sc.highlight, 3); assert.equal(sc.series[0].data[3], 450.4);
});
T('mdLite：```chart 围栏抽成占位，不露 JSON、不被读数等宽化；未闭合围栏显示生成中', () => {
  const h = api.mdLite('前文\n\n```chart\n{"src":"kline","code":"600519","days":120}\n```\n\n后文 12');
  assert.ok(h.includes('<div class="co-chart" data-n="42"></div>')); assert.ok(!h.includes('kline'));
  assert.ok(h.includes('<span class="num">12</span>'));
  const p = api.mdLite('前文\n```chart\n{"src":"kli'); assert.ok(p.includes('co-chart pending') && !p.includes('kli'));
  assert.ok(!api.mdLite('ab').includes('co-chart'), '输入里的私用区字符先剥掉，不能伪造占位');
});
/* research.js（import research-facts.js）→ esbuild 打成单模块；只测纯路由，不触网 */
const RSB = esbuildSync({entryPoints:[fileURLToPath(new URL('../src/js/research.js', import.meta.url))],bundle:true,format:'esm',write:false}).outputFiles[0].text;
const RS = await import('data:text/javascript,' + encodeURIComponent(RSB));
T('研报意图路由：口语化说法切出干净标的名；问券商研报不进研报流程', () => {
  const R = RS.initResearch({});
  const c = q => (R.match(q) || {}).cands;
  assert.deepEqual(c('帮我分析下宇树科技，给我一份研究报告'), ['宇树科技']);
  assert.deepEqual(c('研究一下贵州茅台这家公司，写一份深度研报'), ['贵州茅台']);
  assert.deepEqual(c('来伊份深度研究报告'), ['来伊份'], '名称首字「来」不能被当动词剥掉');
  assert.equal(R.match('深度研报：宇树科技（688836）').code, '688836');
  assert.equal(R.match('最近有哪些券商研报提到宁德'), null);
  assert.equal(R.match('宁德时代研报怎么看'), null);
  assert.equal(R.match('今天盘面怎么样'), null);
});
T('mdLink：research 链接只认 rs_ 前缀 id', () => {
  assert.equal(api.mdLink('导出', 'research', 'rs_mg8x1abc'), '<a class="co-lnk" data-kind="research" data-id="rs_mg8x1abc">导出</a>');
  assert.equal(api.mdLink('导出', 'research', 'x"onclick'), '导出');
  assert.ok(api.mdLite('[⤓ 导出](research:rs_abc123)').includes('data-kind="research"'));
});

/* ================= 历史会话 v2：纯函数层（src/js/chat-memo.js，无 DOM / 无 import） ================= */
console.log('\nchat v2 · 问答轮 / 过程摘要 / 会话类型 / 产出物 / 简报');
const CM = await import('data:text/javascript,' + encodeURIComponent(readFileSync(new URL('../src/js/chat-memo.js', import.meta.url), 'utf8')));
const T0 = Date.UTC(2026, 9, 3, 8, 59, 0);
const RS_MSGS = [
  {role:'user',content:'帮我分析下宇树科技，给我一份研究报告',at:T0},
  {role:'tool',content:'◦ 深度研报 · 688836：代码取数 → 事实表 → 论点 → 情景估值 → 核验（约 1–3 分钟）',at:T0+400},
  ...[1,2,3,4,5,6,7,8,9].map(i=>({role:'tool',content:'◦ 取数 '+i+'/9 · '+(i===6?'行情快照 ✕':'公司公告 ✓'),at:T0+400+i*300})),
  {role:'tool',content:'◦ 事实表 64 项 · 检出 5 处异常：2025Q2 单季归母净利为负',at:T0+3600},
  {role:'tool',content:'◦ 论点：高增难掩盈利承压',at:T0+62000},
  {role:'tool',content:'◦ 核验完成 · 3 处保留「未核验」标注',at:T0+130000},
  {role:'assistant',content:'# 宇树科技\n\n```chart\n{"type":"combo","title":"单季营收与利润（亿元）","x":["a"],"series":[]}\n```\n\n[宇树科技](stock:688836) [⤓ 导出](research:rs_abc123)',at:T0+133000},
  {role:'user',content:'解禁前有哪些风险信号？',at:T0+300000},
  {role:'tool',content:'◦ 公司公告 · 688836 → 30 条',at:T0+301000},
  {role:'tool',content:'◦ 搜索情报 · 宇树 → 失败：timeout',at:T0+303000},
  {role:'assistant',content:'盯三类信号。[汉海信息](stock:688836)',at:T0+314000},
];
T('groupTurns：提问 → 工具行 → 回答 归成一轮；开头无提问也成轮', () => {
  const t = CM.groupTurns(RS_MSGS);
  assert.equal(t.length, 2); assert.equal(t[0].tools.length, 13); assert.equal(t[1].tools.length, 2);
  assert.equal(CM.groupTurns([{role:'assistant',content:'x'},{role:'user',content:'q'}]).length, 2);
});
T('procSummary：研报流程概括为 数据源 / 事实 / 异常 / 耗时；取数 9 行折成 1 步并列出缺口', () => {
  const ps = CM.procSummary(CM.groupTurns(RS_MSGS)[0]);
  assert.equal(ps.research, true); assert.equal(ps.head, '已核验');
  assert.deepEqual(ps.parts, ['8 个数据源', '64 项事实', '5 处异常', '2:13']);
  assert.equal(ps.steps.filter(x => /^取数/.test(x.text)).length, 1);
  assert.match(ps.steps.find(x => /^取数/.test(x.text)).text, /取数 8\/9 · 缺：行情快照/);
  assert.equal(ps.warn, true);
  assert.ok(ps.steps.some(x => x.text.startsWith('识别标的 · 688836')));
});
T('procSummary：普通工具「查了 n 次工具 · 名称」，失败步标 warn', () => {
  const ps = CM.procSummary(CM.groupTurns(RS_MSGS)[1]);
  assert.equal(ps.head, '查了 2 次工具'); assert.deepEqual(ps.parts, ['公司公告、搜索情报', '14s']);
  assert.equal(ps.steps[1].cls, 'warn'); assert.equal(Math.round(ps.steps[0].dt), 1);
  assert.equal(CM.procSummary({q:{at:1},tools:[],a:null}), null);
});
T('sessKind：研报 / 个股 / 盘面', () => {
  assert.equal(CM.sessKind({msgs:RS_MSGS}), '研报');
  assert.equal(CM.sessKind({msgs:[{role:'user',content:'宁德时代最近有什么消息'},{role:'assistant',content:'[宁德时代](stock:300750) 发布…'}]}), '个股');
  assert.equal(CM.sessKind({msgs:[{role:'user',content:'600519 怎么样'}]}), '个股');
  assert.equal(CM.sessKind({msgs:[{role:'user',content:'今天盘面怎么样'},{role:'assistant',content:'[宁德时代](stock:300750) 领涨'}]}), '盘面');
});
T('sessOutputs：研报 / 图表 / 个股去重', () => {
  const o = CM.sessOutputs({msgs:RS_MSGS}, id => id==='rs_abc123'?{name:'宇树科技'}:null);
  assert.deepEqual(o.map(x => x.type + ':' + x.label), ['report:研报 · 宇树科技', 'chart:单季营收与利润', 'stock:宇树科技']);
});
T('heuristicTitle / shortTime / fmtDur', () => {
  assert.equal(CM.heuristicTitle('帮我分析下宇树科技，给我一份研究报告'), '宇树科技');
  assert.equal(CM.heuristicTitle('如何看待 飞南资源，最近走势'), '如何看待 飞南资源');
  assert.equal(CM.heuristicTitle('【舞台演示上下文】……问题：节后哪些板块承接资金？'), '节后哪些板块承接资金');
  const now = Date.UTC(2026, 9, 3, 10, 0);
  assert.equal(CM.shortTime(Date.UTC(2026, 9, 3, 9, 1), now), '17:01');
  assert.equal(CM.shortTime(Date.UTC(2026, 8, 28, 5, 8), now), '09-28 13:08');
  assert.equal(CM.fmtDur(133), '2:13'); assert.equal(CM.fmtDur(14.2), '14s');
});
T('memoHtml：[Wn] 渲染为角标链接（不存在的编号去掉）；可比表与来源列表', () => {
  const rep = {id:'rs_abc123',code:'300750',name:'宁德',asOf:'2026-09-30',fs:{facts:{comp_pe_med:{value:18.6}},anomalies:[],lockups:[],
    comps:[{name:'亿纬锂能',code:'300014',role:'核心',reason:'动力 + 储能电池',pe:18.6,ps:1.4,rev_yoy:62.2,gm:14.3,cap_yi:1083,currency:'CNY',sources:['W1']}],
    sources:[{id:'W1',title:'动力电池装机排名',url:'https://www.cls.cn/detail/1',site:'财联社',date:'2026-09-30',grade:'B'}]},
    thesis:{one_line:'份额领先 [W1]，传闻 [W7]'},slides:{},val:{out:{}},specs:{},research:{excluded:[{name:'LG新能源',reason:'韩国上市，无法取数'}]}};
  const esc = v => String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const h = CM.memoHtml(rep, {esc, chartHtml: () => ''});
  assert.ok(h.includes('<sup class="m-cite"><a class="co-lnk" data-url="https://www.cls.cn/detail/1">W1</a></sup>'));
  assert.ok(!h.includes('[W7]') && !h.includes('W7'), '不存在的来源编号直接去掉');
  assert.ok(h.includes('亿纬锂能') && h.includes('核心可比中位数') && h.includes('LG新能源（韩国上市，无法取数）'));
  assert.ok(h.includes('可比 19x'), '读数条副标签用可比中位数');
});
T('memoHtml：外部文本一律转义；读数缺失显示 —；导出按钮带报告 id', () => {
  const rep = {id:'rs_abc123',code:'688836',name:'宇树',asOf:'2026-09-30',fs:{facts:{cap:{value:1821.71},kf_latest_yoy:{value:-19.3,period:'2026中报'}},anomalies:[{level:'high',title:'t',detail:'<img src=x onerror=1>'}],lockups:[]},
    thesis:{stance:'<b>偏空</b>',one_line:'x',pillars:[{if_then:'"q"',falsified_if:'y'}]},slides:{summary:{title:'标题<script>'}},val:{out:{}},specs:{}};
  const esc = v => String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const h = CM.memoHtml(rep, {esc, chartHtml: () => ''});
  assert.ok(!h.includes('<script>') && !h.includes('<img') && !h.includes('<b>偏空'));
  assert.ok(h.includes('1,821.7<small>亿</small>') && h.includes('−19.3<small>%</small>') && h.includes('class="dn"'));
  assert.ok(h.includes('<b>—</b>'), 'PE 缺失显示 —'); assert.ok(h.includes('data-export="rs_abc123"'));
});

/* ================= 深度研报：本站基本面接口 → 东财同构行（fromFund） ================= */
console.log('\nresearch · 本站基本面接口映射');
T('fromFund：% ↔ 小数换回东财口径；单季 / TTM / 收入构成 / 解禁与直连结果同构', () => {
  const f = {periods: [
    {period:'2026一季报', period_end:'2026-03-31', report_type:'一季报', notice_date:'2026-04-20', revenue:120e8, revenue_yoy:20, net_profit:12e8, net_profit_yoy:10,
     deduct_profit:11e8, deduct_profit_yoy:9, gross_margin:25.1234, gross_margin_yoy_pt:1.5, net_margin:10, roe:4, roe_deduct:3.8, eps:0.5, bps:10,
     debt_ratio:60, inventory_days:80, receivable_days:30, ocf_to_revenue:12.5},
    {period:'2025年报', period_end:'2025-12-31', report_type:'年报', revenue:400e8, net_profit:40e8, deduct_profit:38e8, gross_margin:24, roe:15, ocf_to_revenue:null},
    {period:'2025一季报', period_end:'2025-03-31', report_type:'一季报', revenue:100e8, net_profit:11e8, deduct_profit:10e8, gross_margin:23},
  ],
  segments: {report:'2025年报', period_end:'2025-12-31', by_product:[{name:'动力电池', revenue:300e8, share:75, gross_margin:23.84, revenue_yoy:25.08}],
             by_region:[{name:'境内', revenue:280e8, share:70, gross_margin:null, revenue_yoy:null}]},
  unlocks: [{date:'2099-02-19', shares:2269428, ratio_of_total:0.561, type:'首发机构配售股份', holders:1}]};
  const m = RF.fromFund(f);
  const ps = RF.parsePeriods(m.rows);
  assert.equal(ps[0].label, '2026一季报'); assert.equal(ps[0].notice, '2026-04-20');
  assert.equal(ps[0].gm, 25.1234, '比率不再二次舍入');
  assert.ok(Math.abs(ps[0].ocf - 120e8 * 0.125) < 1, '经营现金流 / 营收：12.5% → 0.125');
  assert.equal(ps[1].ocf, null, '缺项保持 null，不变成 0');
  assert.equal(RF.ttm(ps, 'rev').value, 420e8, 'TTM = 120 + 400 − 100');
  const p0 = m.mix.product[0];
  assert.ok(p0.name === '动力电池' && p0.income === 300e8 && p0.share === 0.75 && Math.abs(p0.gm - 0.2384) < 1e-9 && Math.abs(p0.yoy - 0.2508) < 1e-9);
  assert.equal(m.mix.region[0].yoy, null); assert.equal(m.mix.label, '2025年报');
  assert.equal(m.lifts[0].CURRENT_FREE_SHARES, 226.9428, '股 → 万股'); assert.ok(Math.abs(m.lifts[0].TOTAL_RATIO - 0.00561) < 1e-9);
  const fs = RF.buildFacts({code:'300750', name:'测试', asOf:'2026-05-01', quote:{price:100, totalShares:1e9}, zyzb:m.rows, mainop:null, mix:m.mix, lifts:m.lifts, kline:[], industry:null});
  assert.equal(fs.facts.mix_p1_share.value, 75, '收入构成走接口给的 mix'); assert.equal(fs.facts.mix_p1_yoy.value, 25.1);
  assert.ok(fs.facts.lift_1_ratio, '解禁入表');
});

/* ================= 副驾工具循环：写操作防线（app.js coIsWrite / coWriteGuard） ================= */
console.log('\ncopilot · 读过网页后写操作须确认');
const WG = new Function(extractFn('coIsWrite') + '\n' + extractFn('coWriteGuard') + '\nreturn {coIsWrite, coWriteGuard};')();
T('写操作防线：没读网页照常执行；读过网页后加自选 / 录持仓 / 改规则被拦下，只读查询不受影响', () => {
  const t1 = {web:false};
  assert.equal(WG.coWriteGuard(t1, 'add_to_watchlist', {code:'600519'}), null, '未读网页：放行');
  const t2 = {web:false};
  assert.equal(WG.coWriteGuard(t2, 'web_search', {query:'x'}), null); assert.equal(t2.web, true);
  assert.equal(WG.coWriteGuard(t2, 'add_to_watchlist', {code:'600519'}).needs_confirm, true);
  assert.equal(WG.coWriteGuard(t2, 'record_position', {code:'1',cost:1,shares:1}).needs_confirm, true);
  assert.equal(WG.coWriteGuard(t2, 'signal_rules', {action:'create'}).needs_confirm, true);
  assert.equal(WG.coWriteGuard(t2, 'signal_rules', {action:'list'}), null, '规则查询是只读');
  assert.equal(WG.coWriteGuard(t2, 'get_quotes', {symbols:['sh600519']}), null);
  const t3 = {web:false}; WG.coWriteGuard(t3, 'web_fetch', {url:'https://a.com/x'});
  assert.equal(WG.coWriteGuard(t3, 'signal_rules', {action:'DELETE', id:3}).needs_confirm, true, '大小写不绕过');
});

/* 自托管契约：直接执行产品代码，网络由测试替身拦截。 */
const decl = name => { const m=SRC.match(new RegExp('^(?:async )?function '+name+'\\([^]*?^\\}', 'm')); assert.ok(m,'missing '+name); return m[0]; };
const calls=[];
const yushangReplySource=readFileSync(new URL('../src/js/yushang-ai-reply.js',import.meta.url),'utf8');
const {yushangChatReply,yushangResearchChat}=await import('data:text/javascript,'+encodeURIComponent(yushangReplySource));
const model=new Function('httpReqCore','yushangChatReply',decl('yushangHttpBase')+'\n'+decl('yushangAiRequest')+'\nreturn yushangAiRequest;')(async (...args)=>{calls.push(args);return {choices:[{message:{content:'pong'}}]};},yushangChatReply);
const cfg={base_url:'https://model.example.test/v1',api_key:'fixture-only',model:'fixture-model'};
await assert.rejects(model({...cfg,api_key:''},[])); assert.equal(calls.length,0);
await assert.rejects(model({...cfg,base_url:'https://api.antione.cc'},[])); assert.equal(calls.length,0);
assert.equal((await model(cfg,[{role:'user',content:'test'}],{depth:'high'})).content,'pong');
T('模型：无 Key 和旧官方地址均零请求；自配端点只收到一次指定模型请求',()=>{assert.equal(calls.length,1);assert.equal(calls[0][1],cfg.base_url+'/chat/completions');assert.equal(calls[0][2].Authorization,'Bearer '+cfg.api_key);assert.equal(JSON.parse(calls[0][3]).model,cfg.model);assert.equal(JSON.parse(calls[0][3]).reasoning_effort,'high');});
/* Real desktop adapter + research retry path, no connection or wall-clock backoff. */
const yushangFixtureReply=(yushangContent,yushangFinish='stop',yushangExtra={})=>({choices:[{
  message:{role:'assistant',content:yushangContent,...yushangExtra},finish_reason:yushangFinish,
}]});
const yushangNoOutputLimit=yushangBody=>{
  for(const yushangKey of ['max_tokens','max_completion_tokens','max_output_tokens','maxTokens','maxOutputTokens']){
    assert.ok(!Object.hasOwn(yushangBody,yushangKey),'意外携带输出上限：'+yushangKey);
  }
};
T('桌面模型请求默认省略输出上限',()=>yushangNoOutputLimit(JSON.parse(calls[0][3])));
const yushangValidText='{"stance":"测试"}';
const yushangGood=yushangFixtureReply(yushangValidText);
const yushangSecret='fixture-must-not-be-displayed';
const yushangParts=yushangFixtureReply([{type:'reasoning',text:yushangSecret},
  {type:'text',text:'{"stance":"测'},{type:'output_text',text:'试"}'}]);
const yushangTruncated=yushangFixtureReply(null,'length',{reasoning_content:yushangSecret});
const yushangTool={id:'tool-1',type:'function',function:{name:'stock_lookup',arguments:'{"query":"测试"}'}};
const yushangModelHarness=new Function('httpReqCore','state','yushangChatReply','timeAnchor',
  ['yushangHttpBase','yushangAiRequest','yushangModelChat','aiComplete'].map(decl).join('\n')+'\nreturn {yushangModelChat,aiComplete}');
function yushangScenario(yushangResponses,yushangDepth='off'){
  const yushangBodies=[],yushangDelays=[],yushangEvents=[];
  const yushangState={cfg:{ai:{...cfg,depth:yushangDepth}}};
  const yushangHarness=yushangModelHarness(async(yushangVerb,yushangUrl,yushangHeaders,yushangRaw)=>{
    yushangBodies.push(JSON.parse(yushangRaw));
    const yushangWire=yushangResponses.shift();
    if(yushangWire instanceof Error)throw yushangWire;
    return yushangWire;
  },yushangState,yushangChatReply,()=> 'fixture-clock');
  const yushangDeps={yushangAiReady:()=>true,yushangAiConfig:()=>yushangState.cfg.ai,yushangAiChat:yushangHarness.yushangModelChat};
  const yushangRun=(yushangOpts={},yushangOptions={})=>yushangResearchChat(yushangDeps,{
    messages:[{role:'user',content:'测试'}],onDelta:yushangText=>yushangEvents.push(yushangText),...yushangOpts,
  },null,'撰写论点',{yushangWait:async yushangMs=>{yushangDelays.push(yushangMs);},...yushangOptions});
  return {yushangRun,yushangBodies,yushangDelays,yushangEvents,yushangState,...yushangHarness};
}
T('AI 响应：兼容字符串、分块正文，不把推理当回答',()=>{
  assert.equal(yushangChatReply(yushangGood).content,yushangValidText);
  assert.equal(yushangChatReply(yushangParts).content,yushangValidText);
  assert.throws(()=>yushangChatReply(yushangFixtureReply(null,'stop',{reasoning_content:yushangSecret})),/只有推理|只返回了推理/);
  assert.throws(()=>yushangChatReply({...yushangFixtureReply(null),usage:{completion_tokens:4000,completion_tokens_details:{reasoning_tokens:4000}}}),/只返回了推理/);
});
T('AI 工具：允许无正文工具轮，但不执行截断、格式错误或未开放的调用',()=>{
  const yushangCalls=yushangFixtureReply(null,'tool_calls',{tool_calls:[yushangTool]});
  assert.deepEqual(yushangChatReply(yushangCalls,true).tool_calls,[yushangTool]);
  assert.throws(()=>yushangChatReply(yushangCalls),/工具调用/);
  assert.throws(()=>yushangChatReply(yushangFixtureReply(null,'length',{tool_calls:[yushangTool]}),true),/长度截断/);
  assert.throws(()=>yushangChatReply(yushangFixtureReply(null,'tool_calls',{tool_calls:[{function:{name:'stock_lookup',arguments:'{'}}]}),true),/工具调用/);
});
{
  const yushangCase=yushangScenario([yushangParts,yushangParts]);
  const yushangAnswer=await yushangCase.yushangRun({},{yushangParse:JSON.parse});
  const yushangPlain=await yushangCase.aiComplete([]);
  T('研报与通用分析：分块直接成功，关闭思考时不强制 medium',()=>{
    assert.deepEqual(yushangAnswer.json,{stance:'测试'});assert.equal(yushangPlain,yushangValidText);
    assert.deepEqual(yushangCase.yushangEvents,[yushangValidText]);assert.equal(yushangCase.yushangBodies.length,2);
    assert.ok(yushangCase.yushangBodies.every(yushangItem=>!('reasoning_effort' in yushangItem)));
    yushangCase.yushangBodies.forEach(yushangNoOutputLimit);
  });
}
{
  const yushangLong='长篇论点'.repeat(5000)+'结束';
  const yushangCase=yushangScenario([yushangFixtureReply(JSON.stringify({stance:yushangLong}))],'high');
  const yushangAnswer=await yushangCase.yushangRun({},{yushangParse:JSON.parse});
  T('研报：长正文保留至末尾，不设输出上限，不修改思考深度',()=>{
    assert.equal(yushangAnswer.json.stance,yushangLong);
    assert.equal(yushangCase.yushangBodies.length,1);
    assert.equal(yushangCase.yushangBodies[0].reasoning_effort,'high');
    yushangCase.yushangBodies.forEach(yushangNoOutputLimit);
  });
}
{
  const yushangCase=yushangScenario([yushangFixtureReply(null,'tool_calls',{tool_calls:[yushangTool]}),yushangGood]);
  const yushangTools=[{type:'function',function:{name:'stock_lookup'}}];
  const yushangAnswer=await yushangCase.yushangModelChat({messages:[],tools:yushangTools,maxTokens:2400});
  await yushangCase.aiComplete([],{max_tokens:1200,temperature:0.2});
  T('工具和通用调用：不透传旧长度选项，工具和采样设置不变',()=>{
    assert.equal(yushangAnswer.toolCalls.length,1);assert.deepEqual(yushangCase.yushangBodies[0].tools,yushangTools);
    assert.equal(yushangCase.yushangBodies[1].temperature,0.2);yushangCase.yushangBodies.forEach(yushangNoOutputLimit);
  });
}
for(const [yushangLabel,yushangResponses,yushangExpected,yushangPattern] of [
  ['空白',Array(3).fill(yushangFixtureReply('  ')),3,/共请求 3 次/],
  ['服务商截断推理',[yushangTruncated,yushangGood],1,/只有推理、没有正文\n下一步：桌面端未设置输出上限/],
  ['推理无正文',[yushangFixtureReply(null,'stop',{reasoning_content:yushangSecret})],1,/只返回了推理/],
  ['过滤',[yushangFixtureReply(null,'content_filter')],1,/内容过滤/],
  ['明确未答',[yushangFixtureReply(null,'stop',{refusal:yushangSecret})],1,/未作答/],
  ['响应协议错误',[{choices:[]}],1,/对话结果/],
  ['服务商错误',[{error:{message:yushangSecret}}],1,/模型服务返回错误/],
  ['余额不足',[Object.assign(Error(yushangSecret),{status:402})],1,/HTTP 402/],
  ['服务商截断正文',[yushangFixtureReply(yushangValidText,'length'),yushangGood],1,/模型服务报告长度截断/],
  ['服务商截断信号兼容',[yushangFixtureReply(null,'max_tokens'),yushangGood],1,/模型服务报告长度截断/],
  ['先空白后截断',[yushangFixtureReply(''),yushangFixtureReply('片段','max_output_tokens'),yushangGood],2,/长度截断.*共请求 2 次/],
  ['格式错误和空白共用次数',[yushangFixtureReply(''),yushangFixtureReply('not JSON'),yushangFixtureReply('')],3,/共请求 3 次/],
]){
  const yushangCase=yushangScenario(yushangResponses);
  const yushangNotices=[];
  const yushangAsk=new Function('RES','yushangBriefScope','yushangNotifyFailed','let yushangPushSettingsVersion=1;\n'+decl('researchAsk')+'\nreturn researchAsk;')(
    {run:()=>yushangCase.yushangRun({},{yushangParse:JSON.parse})},()=>()=>true,yushangLabel=>yushangNotices.push(yushangLabel));
  const yushangResult=await yushangAsk({},{},{});
  T('研报诊断：'+yushangLabel,()=>{
    assert.deepEqual(yushangNotices,['深度研报']);
    assert.equal(yushangResult.ok,false);assert.match(yushangResult.err,/研报未完成 · 撰写论点\n原因：.*\n下一步：.+/);
    assert.match(yushangResult.err,yushangPattern);assert.ok(!yushangResult.err.includes(yushangSecret));
    assert.equal(yushangCase.yushangBodies.length,yushangExpected);
    yushangCase.yushangBodies.forEach(yushangNoOutputLimit);
    if(yushangLabel.includes('服务商截断')){
      assert.deepEqual(yushangCase.yushangDelays,[]);assert.deepEqual(yushangCase.yushangEvents,[]);
    }
    if(yushangLabel==='空白')assert.deepEqual(yushangCase.yushangDelays,[1500,4000]);
  });
}
{
  const yushangCase=yushangScenario([Object.assign(Error('temporary'),{status:429}),Object.assign(Error('temporary'),{status:502}),yushangGood]);
  assert.equal((await yushangCase.yushangRun()).text,yushangValidText);
  const yushangStopped=yushangScenario([yushangFixtureReply(''),yushangGood]);const yushangController=new AbortController();
  await assert.rejects(yushangStopped.yushangRun({signal:yushangController.signal},{yushangWait:async()=>yushangController.abort()}),{name:'AbortError'});
  const yushangChanged=yushangScenario([yushangFixtureReply(''),yushangGood]);
  await assert.rejects(yushangChanged.yushangRun({},{yushangWait:async()=>{yushangChanged.yushangState.cfg.ai={...cfg,model:'other'};}}),/模型设置已更改/);
  T('研报：暂时故障可以恢复，停止或切换配置后不再重发',()=>{
    assert.deepEqual(yushangCase.yushangDelays,[1500,4000]);assert.equal(yushangStopped.yushangBodies.length,1);assert.equal(yushangChanged.yushangBodies.length,1);
    yushangCase.yushangBodies.forEach(yushangNoOutputLimit);
  });
}
/* ================= 汇总 ================= */
console.log('\n采集端新闻标注 · 来源口径与缓存');
const yushangAnnotationTest = new Function([
  'const state={seq:0,ringF:{cn:.38,outer:.62,macro:.90},cfg:{newshub:{base_url:"https://one.invalid"}}}; const themeNames=new Map(); const YUSHANG_QUOTE_MAX_AGE=300000,YUSHANG_CN_OFFSET=28800000,YUSHANG_DAY_MS=86400000; const fmtCnTime=t=>new Date(t).toISOString(); const clamp=(x,a,b)=>Math.min(Math.max(x,a),b);',
  ...['MK','SECT_ANG','SECTOR_MAP','YUSHANG_SECTOR_ALIASES','YUSHANG_MARKET_LABELS','YUSHANG_TOPIC_LABELS','YUSHANG_THEME_LABELS','THEME_ALIAS','WATCH','LC','TH_TREND'].map(extractConst),
  ...['yushangMarketCode','mapMarket','mapSector','impClamp','safeId','safeTk','cleanName','cleanNewsFields','staleByUrl','storeSane','yushangText','yushangNumber','yushangNewsTime','yushangNewsTitle','yushangTaxonomyCodes','yushangIsDateKey','yushangCnParts','yushangAnnotation','yushangTickerCodes','yushangCollectorTickers','yushangClassification','mapLiveItem','yushangMergeAnnotation','yushangDedupCachedNews','yushangNormalizeCachedNews','yushangNewsFromCurrentSource','baseIdOf','revOf','staleRevision','parseQuery','matchFilter','themeNameOf','bandOf','bandF','yushangOverviewRows','yushangStoryId','yushangSectorQuote','yushangSectorQuoteView','yushangSentText','themeStage','themeTrend','themeWinBarsHtml','escHtml','yushangClassificationHtml','yushangChainHtml'].map(decl),
  'return {mapLiveItem,yushangMergeAnnotation,yushangDedupCachedNews,yushangNormalizeCachedNews,yushangNewsFromCurrentSource,parseQuery,matchFilter,bandF,yushangOverviewRows,yushangSectorQuote,yushangSectorQuoteView,themeStage,themeWinBarsHtml,yushangClassificationHtml,yushangChainHtml,SECT_ANG,switchSource:(base_url,api_key)=>{state.cfg.newshub={base_url,api_key};}};'
].join('\n'))();
const yushangWire={id:'rss-'+'a'.repeat(64),title:'原文标题',summary:'订阅原始摘要',published_at:'2026-12-01T03:00:00Z',story_id:'rss-'+'b'.repeat(64),story_title:'原事件',source:{name:'隔离来源',url:'https://news.invalid/item'}};
const yushangMarked={...yushangWire,annotation_source:'collector_ai',ai_summary:'模型摘要',sentiment:0,importance:5,tickers:['000002','600519'],ai_tickers:['000002','600519'],sectors:['科技'],ai_sectors:['科技'],ai_annotation:{schema_version:3,title_zh:'模型译名',story_title:'模型事件名',finance_relevance:0,themes:[{code:'theme.ai_app',confidence:.8}],market_impacts:[{market_code:'market.cn_equity',relation:'spillover'}]}};
T('来源股票与来源行业优先，确证代码同名重叠也保留；空数组不能回退到建议',()=>{
  const yushangTrusted=yushangAnnotationTest.mapLiveItem({...yushangMarked,source_tickers:['000002','000002',1,'[bad]'],source_sectors:['科技']});
  assert.deepEqual(yushangTrusted.tickers.map(v=>v.code),['000002']);
  assert.equal(yushangTrusted.sec,'科技');assert.equal(yushangTrusted.market,'unknown');assert.equal(yushangTrusted.spill,true);
  assert.equal(yushangTrusted.title,yushangWire.title);assert.equal(yushangTrusted.storyTitle,yushangWire.story_title);
  assert.deepEqual(yushangTrusted.themes,['theme.ai_app']);assert.equal(yushangTrusted.yushangAi.themes[0].code,'theme.ai_app');
  const yushangEmpty=yushangAnnotationTest.mapLiveItem({...yushangMarked,source_tickers:[],source_sectors:[]});
  assert.deepEqual(yushangEmpty.tickers,[]);assert.equal(yushangEmpty.sec,'行业未判定');
});
T('旧服务仅保留来源独有代码或原文确切六位代码；长数字不误判',()=>{
  const yushangLegacy=yushangAnnotationTest.mapLiveItem({...yushangMarked,summary:'000002 600519，另外 10230001。',tickers:['000002','600519','230001','600036'],ai_tickers:['000002','600519','230001','(?']});
  assert.deepEqual(yushangLegacy.tickers.map(v=>v.code),['000002','600519','600036']);assert.equal(yushangLegacy.sec,'行业未判定');
});
T('同 ID 缓存保留一次 v3，旧响应不能抹掉模型结果或来源锚点',()=>{
  const yushangA=yushangAnnotationTest.mapLiveItem(yushangWire);
  const yushangB=yushangAnnotationTest.mapLiveItem({...yushangMarked,source_tickers:['000002'],source_sectors:['科技']});
  const yushangC=yushangAnnotationTest.mapLiveItem({...yushangWire,title:'不应覆盖的晚到版本'});
  const yushangRestored=yushangAnnotationTest.yushangDedupCachedNews(JSON.parse(JSON.stringify([yushangA,yushangB,yushangC])));
  assert.equal(yushangRestored.length,1);assert.equal(yushangRestored[0].title,yushangWire.title);
  assert.equal(yushangRestored[0].sentSrv,true);assert.equal(yushangRestored[0].sent,0);
  assert.deepEqual(yushangRestored[0].tickers,yushangB.tickers);assert.equal(yushangRestored[0].sec,'科技');
  assert.equal(yushangRestored[0].yushangAi.version,3);
  assert.equal(yushangAnnotationTest.yushangMergeAnnotation(yushangRestored[0],yushangB),false);
});
const yw=yushangAnnotationTest;
const normalizedWire={...yushangWire,title:'US chipmaker opens a plant',title_zh:'美国芯片公司开设工厂',classification_status:'classified',
  classification_flags:['suspect <bad>'],taxonomy_codes:['topic.technology','sector.technology','theme.chip_domestic'],
  topic_codes:['topic.technology'],sector_codes:['sector.technology'],theme_codes:['theme.chip_domestic'],
  sectors:['科技'],source_sectors:['工业'],origin_market:'market.us_equity',markets:['market.us_equity'],market_basis:'source',
  impact_markets:['market.cn_equity'],impact_relations:['spillover'],market_impacts:[{market_code:'market.cn_equity',relation:'spillover',confidence:.7,rationale:'设备需求'}],
  entities:['芯片公司'],instruments:[{symbol:'AMD',role:'mentioned',market_code:'market.us_equity'}],
  spillover_chain:[{node:'设备<需求>',kind:'variable',market:'market.cn_equity',direction:'positive',effect:'观察设备订单',confidence:0}],
  source_tickers:['000001'],verified_tickers:['000002'],tickers:['600519'],finance_relevance:.82,importance:4,importance_raw:5,direction_confidence:.55,sentiment:0,
  ai_annotation:{schema_version:3,taxonomy_codes:['topic.finance','sector.macro'],themes:[{code:'theme.robot',confidence:.8}]}};
T('新版分类：顶层受控码胜出，来源行业优先，证券建议不污染确证或来源，原题和译题并存',()=>{
  const n=yw.mapLiveItem(normalizedWire);
  assert.equal(n.sec,'制造'); assert.deepEqual(n.sectors,['制造','科技']); assert.deepEqual(n.topics,['topic.technology']); assert.deepEqual(n.themes,['theme.chip_domestic']);
  assert.deepEqual(n.verifiedTickers,['000002']); assert.deepEqual(n.sourceTickers,['000001']);assert.deepEqual(n.tickers.map(t=>t.code),['000001','000002']);
  assert.equal(n.title,normalizedWire.title_zh); assert.equal(n.originalTitle,normalizedWire.title);assert.equal(n.storyId,normalizedWire.story_id);
  assert.equal(n.market,'us'); assert.equal(n.marketBasis,'source');assert.equal(n.yushangCnSpill,true);assert.equal(n.chain[0].confidence,0);
  assert.equal(n.directionConfidence,.55); assert.equal(n.rel,.82); assert.equal(n.impRaw,5);assert.equal(n.imp,4);assert.equal(n.sentSrv,true);
  assert.doesNotMatch(yw.yushangClassificationHtml(n),/suspect|异常标记|原生市场未判定|topic\./);assert.match(yw.yushangChainHtml(n),/设备&lt;需求&gt;/);
});
T('兼容旧接口仅返回嵌套 v3：受控码/中文行业可用，模型市场影响不能伪造归属',()=>{
  const v=yw.mapLiveItem({...yushangWire,ai_annotation:{taxonomy_codes:['topic.energy','sector.energy','theme.bogus'],themes:[{code:'theme.robot',confidence:.8},{code:'theme.merger',confidence:.4}],market_impacts:[{market_code:'market.us_equity',relation:'direct'}]}});
  assert.equal(v.classificationStatus,'classified');assert.deepEqual(v.themes,['theme.robot']);assert.equal(v.sec,'能源');assert.equal(v.market,'unknown');assert.equal(v.originCode,null);
  assert.equal(yw.mapLiveItem({...yushangWire,sectors:['医疗健康']}).sec,'医药');
});
T('题材、主题、产业不互相代替；未知市场、原油与 US 股市分别落环',()=>{
  const w=yw.mapLiveItem({...normalizedWire,origin_market:'market.oil',sector_codes:[],source_sectors:[],topic_codes:['topic.macro'],theme_codes:['theme.robot','theme.fake']});
  assert.equal(w.market,'macro');assert.equal(w.marketCode,'market.oil');assert.equal(w.sec,'行业未判定');assert.deepEqual(w.themes,['theme.robot']);
  assert.equal(Object.keys(yw.SECT_ANG).length,10);assert.equal(Object.hasOwn(yw.SECT_ANG,'行业未判定'),false);
  const u=yw.mapLiveItem({...normalizedWire,origin_market:null,markets:['market.us_equity','market.cn_equity'],market_basis:'source_multiple'});
  assert.equal(u.market,'unknown');assert.equal(api.admit(u),false);
  assert.equal(yw.mapLiveItem({...normalizedWire,origin_market:'market.australia'}).market,'unknown');
});
T('非财经、未归类和未标注分别保留；空不是 0，真实发布日期不取本机或入库时刻',()=>{
  for(const k of ['unclassified','non_finance','unannotated']){
    const n=yw.mapLiveItem({...normalizedWire,classification_status:k,sector_codes:[],source_sectors:[],theme_codes:[],importance:null,sentiment:null,
      finance_relevance:null,direction_confidence:null,importance_raw:null,ai_annotation:{...normalizedWire.ai_annotation,importance:5,finance_relevance:0,sentiment:0}});
    assert.equal(n.classificationStatus,k); assert.equal(api.admit(n),false);assert.equal(n.sec,'行业未判定');assert.equal(n.importance,null);
    assert.equal(n.rel,null);assert.equal(n.sentiment,null);assert.equal(n.directionConfidence,null);assert.equal(n.impRaw,null);
  }
  for(const t of ['2026-02-29T10:00:00Z','2026-12-03T24:00:00Z','2026-12-03T10:00:00','',null])assert.equal(yw.mapLiveItem({...yushangWire,published_at:t,created_at:'2026-12-13T00:00:00Z'}).time,null);
  assert.equal(yw.mapLiveItem({...yushangWire,published_at:'2026-12-03T14:00:00+08:00'}).time,Date.parse('2026-12-03T06:00:00Z'));
});
T('三环路由不更改交易市场，未标注和缺少归属的新闻不进入正式雷达',()=>{
  const target={...normalizedWire,sector_codes:['sector.macro'],source_sectors:[],markets:[],origin_market:null,radar_market:'macro',radar_sector:'sector.macro',radar_eligible:true};
  const news=yw.mapLiveItem(target);assert.equal(news.market,'macro');assert.equal(news.originCode,null);assert.equal(api.admit(news),true);
  assert.equal(extractConst('RINGS').match(/dyn:/g).length,3);assert.ok(!extractConst('RINGS').includes('未判定'));
  for(const bad of [{radar_eligible:false},{radar_market:null},{radar_sector:'sector.unknown'},{classification_status:'unannotated'}])assert.equal(api.admit(yw.mapLiveItem({...target,...bad})),false);
  const draft=yw.mapLiveItem({...target,classification_status:'unannotated',radar_eligible:false});assert.equal(api.admit(draft),false);
  assert.ok(yw.yushangMergeAnnotation(draft,news));assert.equal(api.admit(draft),true);
});
T('晚到新版：刷新译题/分类/原生市场/通路/可信证券，同条 ID 的原文和事件事实不改',()=>{
  const n=yw.mapLiveItem({...yushangWire,title:normalizedWire.title,classification_status:'unannotated',origin_market:null});
  assert.equal(yw.yushangMergeAnnotation(n,yw.mapLiveItem({...normalizedWire,story_id:'other',summary:'bad',published_at:'2026-12-13T00:00:00Z'})),true);
  assert.equal(n.title,normalizedWire.title_zh);assert.equal(n.src,yushangWire.source.name);assert.equal(n.summary,yushangWire.summary);
  assert.equal(n.time,Date.parse(yushangWire.published_at));assert.equal(n.storyId,yushangWire.story_id);assert.equal(n.market,'us');assert.equal(n.yushangCnSpill,true);assert.equal(n.pending,false);
  assert.equal(yw.yushangMergeAnnotation(n,yw.mapLiveItem({...yushangWire,title:'同 ID 的其他标题',classification_status:'unannotated',verified_tickers:[],origin_market:null})),false);
  assert.equal(yw.yushangMergeAnnotation(n,yw.mapLiveItem({...normalizedWire,classification_status:'non_finance',theme_codes:[],market_impacts:[],impact_markets:[],impact_relations:[]})),true);
  assert.equal(n.classificationStatus,'non_finance');assert.deepEqual(n.themes,[]);assert.equal(n.yushangCnSpill,false);
});
T('缓存：旧的宏观兜底不复活；按采集地址和凭据隔离，并保留新版字段',()=>{
  const legacy={...yw.mapLiveItem(yushangWire),yushangSource:'https://one.invalid',market:'macro',sec:'宏观'}; delete legacy.classificationStatus;
  const now={...yw.mapLiveItem(normalizedWire),yushangSource:'https://one.invalid'};
  assert.equal(yw.yushangNewsFromCurrentSource(legacy),true);assert.equal(legacy.market,'unknown');assert.equal(legacy.sec,'行业未判定');
  assert.equal(yw.yushangNewsFromCurrentSource(now),true);assert.deepEqual(now.themes,['theme.chip_domestic']);
  yw.switchSource('https://two.invalid'); assert.equal(yw.yushangNewsFromCurrentSource(now),false);
  yw.switchSource('https://one.invalid','fixture'); assert.equal(yw.yushangNewsFromCurrentSource(now),false);
  yw.switchSource('https://one.invalid');
});
T('主搜索：受控题材、主题与行业独立；别名加自由词、实体和原译题均检索，AI代码不作证券锚点',()=>{
  const n=yw.mapLiveItem(normalizedWire);
  const m=q=>yw.matchFilter(n,yw.parseQuery(q).f);
  assert.equal(m('theme.chip_domestic 美股 美国'),true);assert.equal(m('topic.technology sector.technology'),true);
  assert.equal(m('theme.robot'),false);assert.equal(m('宏观'),false);assert.equal(m('600519'),false);assert.equal(m('000002'),true);
  assert.equal(m('US CHIPMAKER 芯片公司'),true);assert.equal(m('美股 不存在'),false);assert.equal(m('sector.technology 火星'),false);
  assert.equal(yw.parseQuery('chair').f.theme,undefined);assert.equal(yw.parseQuery('降息').f.sec,undefined);
});
T('板块行情与题材数据：代理身份、stale、零和缺值严格区分',()=>{
  const rows=yw.yushangOverviewRows({sectors:[{code:'sector.technology',weighted:null,news_count:0},{code:'sector.macro',weighted:0},{code:'theme.robot'}]},'sector');
  assert.equal(rows.length,2);assert.equal(rows[0].sentiment_weighted,null);assert.equal(rows[0].news_count,0);assert.equal(rows[1].sentiment_weighted,0);assert.equal(rows[1].news_count,null);
  const at='2026-12-12T10:00:00Z', now=Date.parse(at)+60000;
  const q={symbol:'sh512480',proxy:'sh512480',is_proxy:true,price:10,change_percent:null,quote_time:at,stale:true};
  assert.equal(yw.yushangSectorQuote({quotes:[{...q,is_proxy:false}]},'sector.technology'),null);
  const v=yw.yushangSectorQuoteView(yw.yushangSectorQuote({quotes:[q]},'sector.technology'),now);
  assert.equal(v.stale,true);assert.equal(v.text,'ETF — · 过期');assert.equal(v.cls,'');assert.match(v.title,/非板块指数/);
  assert.equal(yw.yushangSectorQuoteView(yw.yushangSectorQuote({quotes:[{...q,change_percent:0,stale:false}]},'sector.technology'),now).text,'ETF +0.00%');
  assert.match(yw.themeWinBarsHtml(10,null,500),/不可用/);assert.equal(yw.themeStage({h2:20,h24:null,h7:1000,zt:20}), '');
  assert.equal(yw.themeStage({h2:20,h24:100,h7:1000,head:150,zt:null}),'main');
});
console.log(`\n==== ${pass} passed, ${fail} failed ====`);
if(fail){
  failures.forEach(f => console.error('FAIL: ' + f.name + '\n  ' + (f.e.stack || f.e.message).split('\n').slice(0,3).join('\n  ')));
  process.exit(1);
}
