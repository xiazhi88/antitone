import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const yushangURL=import.meta.resolve('../src/js/yushang-notify-reports.js');
const yushangDataUrl=yushangSource=>'data:text/javascript;base64,'+Buffer.from(yushangSource).toString('base64');
const yushangAstock=yushangDataUrl(await readFile(new URL('./yushang-astock.js',yushangURL),'utf8'));
const {yushangCreateReports}=await import(yushangDataUrl((await readFile(new URL(yushangURL),'utf8')).replace('./yushang-astock.js',yushangAstock)));
const yushangDay='2026-12-18';
const yushangSyntheticTime=yushangTime=>yushangDay+'T'+yushangTime+':00+08:00';
const yushangSyntheticPool=(yushangTotal,yushangDigest)=>({total:yushangTotal,scope:'沪深专题样本',source:'合成专题池',digest:yushangDigest.repeat(64),as_of:null});
const yushangSyntheticIndustry=(yushangIndex,yushangName,yushangPct,yushangAsOf)=>({code:'sample_0'+yushangIndex,name:yushangName,source:'内部来源'+yushangIndex,pct:yushangPct,as_of:yushangAsOf});
// Fully synthetic responses; no local feed, account or saved reports required.
const yushangWire={brief:{type:'premarket',date:yushangDay,generated_at:yushangSyntheticTime('08:05'),
    text:'# 合成早报 · 2026-12-18\n\n观察截止：2026-12-18 07:40:00（北京时间）。\n\n合成市场例句：观察样本出现分化。 [来源1](news:article-fixture) 【M01 证据】\n\n第二段：[链接说明](https://fixture.invalid/not-real) @所有人'},
    close:{trade_date:yushangDay,status:'partial',basis:'post_close',revision:2,collected_at:yushangSyntheticTime('15:10'),
      breadth:{adv:7,dec:2,flat:1,total:10,scope:'沪深A股（不含北交所、停牌）',as_of:yushangSyntheticTime('15:01'),source:'合成宽度'},
      zt:yushangSyntheticPool(3,'0'),zb:yushangSyntheticPool(1,'1'),dt:null,zb_rate:25,sector_basis:'industry',
      sectors:[yushangSyntheticIndustry(1,'合成行业一',2.31,yushangSyntheticTime('15:02')),yushangSyntheticIndustry(2,'合成行业二',-1.15,yushangSyntheticTime('15:03')),
        yushangSyntheticIndustry(3,'过期行业',8,'2026-12-17T15:01:00+08:00')]}};
const yushangAt=yushangTime=>Date.parse(yushangDay+'T'+yushangTime+':00+08:00');
const yushangExact=yushangType=>'/v1/briefing?type='+yushangType+'&date='+yushangDay;
const yushangHistory='/v1/briefing/history?limit=30';
const yushangClose='/v1/market/close?date='+yushangDay;
const yushangError=(yushangStatus,yushangBody)=>Object.assign(new Error('HTTP '+yushangStatus),{status:yushangStatus,body:yushangBody});
function yushangHarness({kinds:yushangKinds=['pre'],start:yushangTime=yushangAt('08:06'),load:yushangLoad,store:yushangStore=new Map(),emit:yushangEmit}={}){
  let yushangClock=yushangTime,yushangValid=true,yushangPull=yushangLoad||(()=>structuredClone(yushangWire.brief));
  const yushangEvents=[],yushangPaths=[],yushangSubs=new Set(yushangKinds);
  const yushangDeps={now:()=>yushangClock,has:yushangKind=>yushangSubs.has(yushangKind),
    storage:{getItem:yushangKey=>yushangStore.get(yushangKey),setItem:(yushangKey,yushangValue)=>yushangStore.set(yushangKey,yushangValue)},
    emit:yushangEvent=>{yushangEvents.push(yushangEvent);return yushangEmit?yushangEmit(yushangEvent):Promise.resolve({outcome:'accepted'});},
    get:yushangPath=>{assert.match(yushangPath,/^\/v1\/(?:briefing|market\/close)(?:[/?]|$)/);yushangPaths.push(yushangPath);return yushangPull(yushangPath);}};
  const yushangReports=yushangCreateReports(yushangDeps);
  return {events:yushangEvents,paths:yushangPaths,store:yushangStore,subs:yushangSubs,reports:yushangReports,
    restart:()=>yushangCreateReports(yushangDeps),change:yushangLoad=>{yushangPull=yushangLoad;},
    at:yushangValue=>{yushangClock=typeof yushangValue==='string'?yushangAt(yushangValue):yushangValue;},
    invalidate:()=>{yushangValid=false;},ctx:yushangOptions=>({owner:'synthetic-primary',prefs:{catchup:false},since:yushangAt('08:00'),enabledAt:yushangAt('07:50'),valid:()=>yushangValid,...yushangOptions})};
}

await test('只读已订阅公共期次，简讯无正文，摘要与全文仅含清理过的公开正文',async()=>{
  const yushangH=yushangHarness({kinds:['pre','briefing']});
  assert.deepEqual(yushangH.paths,[]);
  await yushangH.reports.poll(yushangH.ctx());
  assert.deepEqual(yushangH.paths,[yushangExact('premarket')]);
  const [yushangEvent]=yushangH.events;
  assert.equal(yushangEvent.key,'brief:2026-12-18:pre');
  assert.equal(yushangEvent.kind,'pre');
  assert.equal(yushangEvent.at,yushangAt('08:05'));
  assert.equal(yushangEvent.expires,Date.parse('2026-12-19T00:00:00+08:00'));
  assert.doesNotMatch(yushangEvent.notice,/观察样本/);
  assert.match(yushangEvent.summary,/观察样本出现分化/);
  assert.match(yushangEvent.full,/观察截止：2026-12-18 07:40:00.*\n\n合成市场例句/);
  assert.doesNotMatch(yushangEvent.full,/来源1|M01|article-fixture|https?:|@/);
  assert.equal(await yushangEvent.verify(),true);
  assert.deepEqual(yushangH.paths,[yushangExact('premarket'),yushangExact('premarket')]);
  yushangH.at('08:09');
  await yushangH.reports.poll(yushangH.ctx());
  assert.equal(yushangH.events.length,1);
  assert.equal(yushangH.paths.length,2);
});

await test('静默排除旧日、时间不明、未完成、证据稿、个人手动和模拟稿',async()=>{
  for(const yushangPatch of [{date:'2026-12-17'},{generated_at:'2026-12-17T17:00:00+08:00'},{generated_at:null},{generated_at:yushangAt('08:08')},
    {text:'# 早报\n\n观察截止：07:40\n\n本期未完成分析。'},{text:'# 早报\n\n观察截止：07:40'},{text:'# 早报\n\n## 行情证据\n\n- 旧材料'},{evidence_only:true},{status:'running'},
    {source:'personal'},{trigger:'manual'},{trigger:'regenerate'},{simulated:true},{is_test:true}]){
    const yushangH=yushangHarness({load:()=>({...yushangWire.brief,...yushangPatch})});
    await yushangH.reports.poll(yushangH.ctx());
    assert.deepEqual(yushangH.events,[],JSON.stringify(yushangPatch));
  }
  const yushangManual=yushangHarness({kinds:['briefing']});
  await yushangManual.reports.poll(yushangManual.ctx());
  assert.deepEqual(yushangManual.paths,[]);
});

await test('旧端仅有历史可兼容；同轮合并历史请求，验证重读同一入口',async()=>{
  const yushangH=yushangHarness({kinds:['pre','midday'],load:yushangPath=>{
    if(yushangPath!==yushangHistory)throw yushangError(404,{error:'not found'});
    return {items:[yushangWire.brief,{...yushangWire.brief,type:'midday'},{...yushangWire.brief,date:'2026-12-17'}]};
  }});
  await yushangH.reports.poll(yushangH.ctx());
  assert.deepEqual(yushangH.paths,[yushangExact('premarket'),yushangHistory,yushangExact('midday')]);
  assert.deepEqual(yushangH.events.map(yushangEvent=>yushangEvent.kind),['pre','midday']);
  assert.equal(await yushangH.events[1].verify(),true);
  assert.equal(yushangH.paths.at(-1),yushangHistory);
  yushangH.change(()=>({items:[]}));
  assert.equal(await yushangH.events[0].verify(),false);
});

await test('旧端忽略按日查询时不采用错日返回，改用同日期同类型的历史入口',async()=>{
  const yushangH=yushangHarness({load:yushangPath=>yushangPath===yushangHistory?[yushangWire.brief]:{...yushangWire.brief,date:'2026-12-17'}});
  await yushangH.reports.poll(yushangH.ctx());
  assert.deepEqual(yushangH.paths,[yushangExact('premarket'),yushangHistory]);
  assert.equal(yushangH.events.length,1);
});

await test('401、403、服务故障和采集端原生未生成 404 不回退绕行',async()=>{
  for(const yushangGetError of [yushangError(401),yushangError(403),yushangError(503),new Error('offline'),yushangError(404,{error:'briefing not generated'})]){
    const yushangH=yushangHarness({load:()=>{throw yushangGetError;}});
    await yushangH.reports.poll(yushangH.ctx());
    assert.deepEqual(yushangH.paths,[yushangExact('premarket')]);
    assert.deepEqual(yushangH.events,[]);
  }
});

await test('启动默认不补发，首次订阅即便开启补发也只收新稿',async()=>{
  const yushangPrefs={catchup:true};
  for(const yushangMode of [yushangPrefs,{catchup:false}]){
    const yushangH=yushangHarness();
    await yushangH.reports.poll(yushangH.ctx({since:yushangAt('08:06'),prefs:yushangMode}));
    assert.deepEqual(yushangH.events,[]);
    yushangH.at('08:09');
    yushangH.change(()=>({...yushangWire.brief,generated_at:yushangAt('08:07')}));
    await yushangH.reports.poll(yushangH.ctx({since:yushangAt('08:06'),prefs:yushangMode}));
    assert.equal(yushangH.events.length,1);
  }
});

await test('明确补发仅续同主服务、同类别、同一配置时期的当日错过稿',async()=>{
  const yushangPrefs={catchup:true};
  for(const [yushangScenario,yushangOptions,yushangTotal] of [
    ['普通重启',{},1],['换主服务',{owner:'synthetic-other-primary'},0],['改过配置',{enabledAt:yushangAt('08:01')},0],
    ['屏障缺失',{enabledAt:undefined},0],['关闭补发',{prefs:{catchup:false}},0]]){
    const yushangH=yushangHarness({start:yushangAt('08:00'),load:()=>{throw yushangError(404,{error:'briefing not generated'});}});
    await yushangH.reports.poll(yushangH.ctx({prefs:yushangPrefs}));
    yushangH.at('08:12');
    yushangH.change(()=>yushangWire.brief);
    await yushangH.restart().poll(yushangH.ctx({prefs:yushangPrefs,since:yushangAt('08:12'),...yushangOptions}));
    assert.equal(yushangH.events.length,yushangTotal,yushangScenario);
  }
  const yushangH=yushangHarness({start:yushangAt('08:00'),load:()=>null});
  await yushangH.reports.poll(yushangH.ctx({prefs:yushangPrefs}));
  yushangH.subs.add('midday');
  yushangH.at('08:12');
  yushangH.change(yushangPath=>yushangPath===yushangExact('midday')?{...yushangWire.brief,type:'midday'}:null);
  await yushangH.restart().poll(yushangH.ctx({prefs:yushangPrefs,since:yushangAt('08:12')}));
  assert.deepEqual(yushangH.events,[]);
});

await test('配置屏障也约束同驻留进程补发，读取失败保留未观察区间',async()=>{
  const yushangPrefs={catchup:true};
  const yushangH=yushangHarness({start:yushangAt('08:00'),load:()=>{throw yushangError(404,{error:'briefing not generated'});}});
  await yushangH.reports.poll(yushangH.ctx({prefs:yushangPrefs}));
  yushangH.at('08:08');
  yushangH.change(()=>{throw yushangError(503);});
  await yushangH.reports.poll(yushangH.ctx({prefs:yushangPrefs}));
  yushangH.at('08:12');
  yushangH.change(()=>yushangWire.brief);
  await yushangH.reports.poll(yushangH.ctx({prefs:yushangPrefs,since:yushangAt('08:12')}));
  assert.equal(yushangH.events.length,1);
  const yushangFresh=yushangHarness();
  await yushangFresh.reports.poll(yushangFresh.ctx({prefs:yushangPrefs,enabledAt:yushangAt('08:05')}));
  assert.deepEqual(yushangFresh.events,[]);
});

await test('主动关类别、reset 和重启有区别；关闭后再打开不补旧稿',async()=>{
  const yushangPrefs={catchup:true};
  for(const yushangMethod of ['reset','unsubscribe']){
    const yushangH=yushangHarness({start:yushangAt('08:00')});
    await yushangH.reports.poll(yushangH.ctx({prefs:yushangPrefs}));
    if(yushangMethod==='reset')yushangH.reports.reset();
    else{
      yushangH.subs.delete('pre');
      await yushangH.reports.poll(yushangH.ctx({prefs:yushangPrefs}));
      yushangH.subs.add('pre');
    }
    yushangH.at('08:10');
    await yushangH.restart().poll(yushangH.ctx({prefs:yushangPrefs,since:yushangAt('08:10')}));
    assert.deepEqual(yushangH.events,[]);
  }
});

await test('按 120 秒节流并禁止重叠；切服务时旧响应丢弃',async()=>{
  let yushangResolve;
  const yushangH=yushangHarness({load:()=>new Promise(yushangDone=>{yushangResolve=yushangDone;})});
  const yushangPoll=yushangH.reports.poll(yushangH.ctx());
  await Promise.resolve();
  assert.equal(yushangH.reports.poll(yushangH.ctx()),yushangPoll);
  assert.equal(yushangH.paths.length,1);
  const yushangCtx=yushangH.ctx({owner:'synthetic-other-primary'});
  assert.equal(yushangH.reports.poll(yushangCtx),yushangPoll);
  yushangResolve(yushangWire.brief);
  await yushangPoll;
  assert.deepEqual(yushangH.events,[]);
  yushangH.change(()=>null);
  await yushangH.reports.poll(yushangCtx);
  yushangH.at('08:07');
  await yushangH.reports.poll(yushangCtx);
  assert.equal(yushangH.paths.length,2);
  yushangH.at('08:08');
  await yushangH.reports.poll(yushangCtx);
  assert.equal(yushangH.paths.length,3);
});

await test('每次发送前重读；同时间改文、撤权、过期和切换均失败',async()=>{
  const yushangH=yushangHarness();
  await yushangH.reports.poll(yushangH.ctx());
  const [yushangEvent]=yushangH.events;
  yushangH.change(()=>({...yushangWire.brief,text:yushangWire.brief.text+'改写。'}));
  assert.equal(await yushangEvent.verify(),false);
  yushangH.change(()=>{throw yushangError(403);});
  assert.equal(await yushangEvent.verify(),false);
  yushangH.change(()=>yushangWire.brief);
  yushangH.invalidate();
  const yushangCount=yushangH.paths.length;
  assert.equal(await yushangEvent.verify(),false);
  assert.equal(yushangH.paths.length,yushangCount);
  const yushangOver=yushangHarness();
  await yushangOver.reports.poll(yushangOver.ctx());
  yushangOver.at(yushangOver.events[0].expires);
  assert.equal(await yushangOver.events[0].verify(),false);
  assert.equal(yushangOver.paths.length,1);
});

await test('盘后战报仅发真实可核口径，缺项不造数、不发来源号；权限复核检查修订',async()=>{
  const yushangH=yushangHarness({kinds:['close'],start:yushangAt('14:59'),load:()=>yushangWire.close});
  const yushangCtx=yushangH.ctx({since:yushangAt('14:55')});
  await yushangH.reports.poll(yushangCtx);
  assert.deepEqual(yushangH.paths,[]);
  yushangH.at('15:12');
  await yushangH.reports.poll(yushangCtx);
  assert.deepEqual(yushangH.paths,[yushangClose]);
  const [yushangEvent]=yushangH.events;
  assert.equal(yushangEvent.key,'close:2026-12-18');
  assert.match(yushangEvent.summary,/部分盘后行情已归档/);
  assert.match(yushangEvent.summary,/沪深A股（不含北交所、停牌）：上涨 7、下跌 2、平盘 1 家，共 10 家/);
  assert.match(yushangEvent.summary,/涨停专题池：3 家[\s\S]*炸板专题池：1 家[\s\S]*同口径炸板率：25.0%/);
  assert.match(yushangEvent.summary,/行业样本涨幅靠前：合成行业一 \+2.31%[\s\S]*跌幅靠前：合成行业二 -1.15%/);
  assert.doesNotMatch(yushangEvent.summary,/跌停|过期行业|来源|sample_|0 亿元/);
  assert.equal(await yushangEvent.verify(),true);
  yushangH.change(()=>({...yushangWire.close,revision:3}));
  assert.equal(await yushangEvent.verify(),false);
  yushangH.at('15:15');
  await yushangH.reports.poll(yushangCtx);
  assert.equal(yushangH.events.length,1);
});

await test('盘后归档 pending、日期不一致无推送；真零保留；战报不参与补发',async()=>{
  for(const yushangPatch of [{status:'pending'},{trade_date:'2026-12-17'},{collected_at:'2026-12-18T14:59:00+08:00'},{stale:true}]){
    const yushangH=yushangHarness({kinds:['close'],start:yushangAt('15:12'),load:()=>({...yushangWire.close,...yushangPatch})});
    await yushangH.reports.poll(yushangH.ctx({since:yushangAt('15:06')}));
    assert.deepEqual(yushangH.events,[],JSON.stringify(yushangPatch));
  }
  const yushangH=yushangHarness({kinds:['close'],start:yushangAt('15:12'),load:()=>({...yushangWire.close,dt:{...yushangWire.close.zt,total:0}})});
  const yushangPrefs={catchup:true};
  await yushangH.reports.poll(yushangH.ctx({since:yushangAt('15:12'),prefs:yushangPrefs}));
  assert.deepEqual(yushangH.events,[]);
  yushangH.at('15:15');
  await yushangH.restart().poll(yushangH.ctx({since:yushangAt('15:08'),prefs:yushangPrefs}));
  assert.match(yushangH.events[0].summary,/跌停专题池：0 家/);
});
