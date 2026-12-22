/* ================= 叙事织机 STORY LOOM · 数据层（纯函数，无 DOM / 无 three） =================
   移植自 prototypes/loom/data.js：把 72h 新闻织成「叙事线」。只做派生计算：归并 / 拆分 / 热度 / 情绪 / 布局，不生成新数字。
   叙事线来源（可信度从高到低）：
    1. 母题线 MOTIF —— 按「标题关键实体」归并：同母题的非公司型 story 整体并入，无 story 的独立快讯命中母题词也并入（Loom 归并）。
    2. 公司线 STORY —— 服务端 story 中有明确个股、非同类事件的，保留为独立线；条目命中母题则与母题线「编织」。
    3. 同类事件 COHORT —— 多家公司各自减持/回购/异动被聚成一个 story：不是叙事，降级为细密平行纤维（每根 = 一家公司）。
    4. 其余 —— 星尘（未成线的单条快讯）。
   主程序新闻对象（mapLiveItem/mapWsEvent 形态）经 prepNews 适配为原型字段（t/mk/sid/st/tk/ch/sp…），原对象挂在 _raw。
   scripts/test-pure.mjs 直接 import 本文件做单测。 */

export const LANES=[
  {key:'policy',name:'政策 · 外交',en:'POLICY'},
  {key:'rates', name:'利率 · 汇率',en:'RATES / FX'},
  {key:'geo',   name:'地缘 · 大宗',en:'GEO / COMMOD'},
  {key:'mkt',   name:'市场 · 资金',en:'MARKETS'},
  {key:'tech',  name:'科技 · AI', en:'TECH / AI'},
  {key:'ind',   name:'产业 · 公司',en:'CORPORATE'},
];
const LANE_IX=Object.fromEntries(LANES.map((l,i)=>[l.key,i]));

/* 母题词表（顺序 = 匹配优先级，越具体越靠前） */
export const MOTIFS=[
  {key:'summit',name:'中美元首会晤',  lane:'policy',re:/国事访问|习近平.{0,14}(美国|华盛顿|白宫|特朗普)|中美(元首|两国|经贸|关系)|白宫.{0,8}习/},
  {key:'hormuz',name:'伊朗 · 霍尔木兹',lane:'geo',re:/伊朗|霍尔木兹|胡塞|也门|佩泽希齐扬/},
  {key:'oil',   name:'国际原油',      lane:'geo',re:/原油|布伦特|WTI|油价|欧佩克|OPEC|成品油|取暖油/},
  {key:'metal', name:'贵金属',        lane:'geo',re:/(?<!真金)白银|黄金|金价|银价|贵金属|伦敦金/},
  {key:'ukr',   name:'俄乌局势',      lane:'geo',re:/乌克兰|俄罗斯|普京|泽连斯基|克里姆林宫/},
  {key:'ship',  name:'航运运价',      lane:'geo',re:/波罗的海|干散货|运价指数|集运/},
  {key:'fed',   name:'美联储',        lane:'rates',re:/美联储|鲍威尔|联储|FOMC|沃什/},
  {key:'bond',  name:'全球债市 · 收益率',lane:'rates',re:/国债收益率|美债|英债|日债|国债期货|(10|30|2|20)年期.{0,8}国债|国库券|国债拍卖/},
  {key:'pboc',  name:'央行流动性',    lane:'rates',re:/逆回购|MLF|LPR|中国人民银行|(?<![印度欧洲日本英国巴西澳洲加拿大韩国瑞士土耳其俄罗斯])央行(：|今日|将|开展|今天)|买断式/},
  {key:'fx',    name:'汇率',          lane:'rates',re:/人民币(汇率|兑|中间价|对美元)|在岸人民币|离岸人民币|美元指数|日元|美元兑|汇率/},
  {key:'capmkt',name:'资本市场制度',  lane:'policy',re:/证监会|资金入市|吴清|募集资金监管|资本市场|中介机构.{0,10}(发行|上市)/},
  {key:'chip',  name:'半导体 · 芯片', lane:'tech',re:/英伟达|黄仁勋|半导体|芯片|台积电|中芯|美光|海力士|光刻|晶圆/},
  {key:'ai',    name:'AI 大模型 · 算力',lane:'tech',re:/OpenAI|DeepSeek|大模型|Anthropic|Gemini|ChatGPT|人工智能|超级智能|算力|(?<![A-Za-z])AI(?![A-Za-z])/}  /* AI 须独立成词：免误吞 AIR.PA / MAIN 等 */,
  {key:'robot', name:'机器人',        lane:'tech',re:/机器人|宇树|具身/},
  {key:'south', name:'南向资金',      lane:'mkt',re:/南向资金|港股通|北向资金/},
  {key:'ashare',name:'A股大盘',       lane:'mkt',re:/上证指数|沪指|创业板指|深证成指|A股.{0,6}(收|跌|涨|成交)|两市成交|沪深两市/,idx:'sh000001'},
  {key:'hk',    name:'港股大盘',      lane:'mkt',re:/恒生指数|恒指|恒生科技/,idx:'hkHSI'},
  {key:'us',    name:'美股大盘',      lane:'mkt',re:/美股(三大|期货|收|开|盘前)|纳指|标普500|道指|纳斯达克指数/},
  {key:'pharma',name:'创新药',        lane:'ind',re:/创新药|GLP|司美格鲁肽|替尔泊肽|减重药|临床/},
  {key:'auto',  name:'汽车 · 智驾',   lane:'ind',re:/比亚迪|小鹏|理想汽车|蔚来|赛力斯|新能源车|汽车销量|智驾|自动驾驶|车企/},
  {key:'holiday',name:'中秋国庆出行', lane:'ind',re:/中秋|国庆|假期|出行人次/},
];
const COHORT_RE=/减持|回购|质押|异常波动|异动|立案|退市风险|预亏|预增|预降|中标|股东会|解禁|增持|问询|处罚|风险提示|溢价/;
const ANN_SRC=/巨潮/;
/* 低价值源 / 历史回填泄漏（2024–25 年报预告被打上当下时间戳）——与原型 build_data.py 同口径 */
const LOW_SRC=new Set(['SEC Latest Filings','PR Newswire Releases','arXiv physics','Independent UK','NY Post']);
const LEAK_RE=/20(1\d|2[0-5])\s*年(度)?.{0,8}(净利|净亏|亏损|盈利|业绩|预亏|预盈|预增|预减|扭亏|营收)/;
const URLD=/(20[12]\d)([01]\d)([0-3]\d)\d{6,}/;

export const BJ=8*3600e3;
/* 线宽（k=1 像素）：对数压缩，让「发酵中」的中等热度也肉眼可见地变粗 */
export function widthOf(h,HM,main){
  const h0=HM*0.04;
  const r=Math.log(1+h/h0)/Math.log(1+HM/h0);
  return main?0.8+15*r:0.5+1.6*r;
}
const p2=v=>String(v).padStart(2,'0');
export const fmtT=t=>{const d=new Date(t+BJ);return p2(d.getUTCHours())+':'+p2(d.getUTCMinutes());};
export const fmtD=t=>{const d=new Date(t+BJ);return (d.getUTCMonth()+1)+'/'+d.getUTCDate();};
const WD='日一二三四五六';
export const fmtW=t=>'周'+WD[new Date(t+BJ).getUTCDay()];
/* 北京时间 0 点（毫秒） */
export const bjDay0=t=>Math.floor((t+BJ)/86400e3)*86400e3-BJ;
export function cleanTitle(t){
  t=String(t||'');
  const m=t.match(/^【([^】]+)】\s*(.*)$/);
  if(m)t=m[1].length>=6||!m[2]?m[1]:m[2];
  return t.replace(/^(财联社|格隆汇|金十数据)?\d+月\d+日(电|讯)[，,]\s*/,'');
}
const baseId=id=>String(id||'').split(':')[0];
const revOf=id=>{const r=+String(id||'').split(':')[1];return r>0?r:1;};

export function hash(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return ((h>>>0)%100000)/100000;}
const clamp=(v,a,b)=>v<a?a:v>b?b:v;

/* ─────────── 0. 数据适配：本机 store ∪ 内存 → 去重 → 原型字段 */
/* 合并：按基准 id 去重，内存版本优先（内存里是追平修订后的最新版）；同为 store 取 revision 高者 */
export function mergeRows(storeRows,memRows){
  const m=new Map();
  for(const r of storeRows||[]){
    if(!r||!r.id)continue;
    const b=baseId(r.id), o=m.get(b);
    if(!o||revOf(r.id)>=revOf(o.id))m.set(b,r);
  }
  for(const r of memRows||[]){ if(r&&r.id)m.set(baseId(r.id),r); }
  return [...m.values()];
}
const titleKey=t=>String(t||'').replace(/[\s【】\[\]（）()：:，,。.！!？?“”"'、]/g,'').slice(0,28);
/* rows：主程序新闻对象（已过 storeSane）。返回原型形态的新闻（升序、窗口内、标题去重计 dup） */
export function prepNews(rows,T0,T1){
  const inWin=(rows||[]).filter(r=>r&&r.title&&r.time>=T0&&r.time<=T1).sort((a,b)=>a.time-b.time);
  const seen=new Map(), out=[];
  let dupN=0, dropped=0, stale=0;
  for(const r of inWin){
    const k=titleKey(r.title);
    if(k&&seen.has(k)){ seen.get(k).dup++; dupN++; continue; }
    if(r.yushangAi?.contentType==='non_finance'||LOW_SRC.has(r.src)||LEAK_RE.test(r.title)){ dropped++; continue; }
    const m=URLD.exec(r.url||'');
    if(m&&Date.UTC(+m[1],+m[2]-1,+m[3])-BJ<r.time-4*86400e3){ stale++; continue; } /* 兜底：URL 发稿日早于条目 3 天以上 */
    if(r.rel!=null&&r.rel<0.45&&(r.imp||3)<4){ dropped++; continue; }
    const n={
      id:baseId(r.id), t:r.time, mk:r.market||'macro', sec:r.sec||'宏观', imp:clamp(Math.round(r.imp||3),1,5),
      sent:r.sentSrv?(r.sentiment!=null?clamp(+r.sentiment,-1,1):r.sent):(r.sent?clamp(+r.sent,-1,1):null), /* 服务端优先，本机 AI 情绪次之，未标注 = null */
      sid:r.storyId||null, st:r.storyTitle||null, th:r.themes||[],
      yushangTopic:(r.yushangAi?.taxonomy||[]).find(v=>String(v).startsWith('topic.'))||'',
      yushangEvent:r.eventType||'', yushangTranslation:r.yushangAi?.translatedTitle||'',
      tk:(r.tickers||[]).map(t=>String(t&&t.code!=null?t.code:t)).filter(Boolean).slice(0,6),
      ent:(r.entities||[]).map(e=>typeof e==='string'?e:(e&&(e.name||e.text))||'').filter(Boolean).slice(0,5),
      ch:(r.chain||[]).slice(0,5).map(c=>({n:c.node,k:c.kind,m:c.market,d:c.direction==='positive'?1:c.direction==='negative'?-1:0,e:String(c.effect||'').slice(0,60),c:c.confidence})),
      sp:!!r.spill, src:r.src||'来源未注明', tier:r.srcTier||null, rel:r.rel,
      title:String(r.title).slice(0,140), sum:r.summary&&r.summary!==r.title?String(r.summary).slice(0,240):'',
      url:r.url||'', dup:0, _raw:r,
    };
    if(k)seen.set(k,n);
    out.push(n);
  }
  return {news:out,dupN,dropped,stale};
}
/* 服务端 story（≥2 条）：标题取 storyTitle，否则最重要那条 */
export function buildStories(news){
  const by=new Map();
  for(const n of news)if(n.sid){ if(!by.has(n.sid))by.set(n.sid,[]); by.get(n.sid).push(n); }
  const out=[];
  for(const [sid,its] of by){
    if(its.length<2)continue;
    const title=(its.find(i=>i.st)||{}).st||its.slice().sort((a,b)=>b.imp-a.imp)[0].title;
    out.push({id:sid,title:String(title).slice(0,80),items:its.map(i=>i.id),impSum:its.reduce((a,i)=>a+i.imp,0)});
  }
  return out.sort((a,b)=>b.impSum-a.impSum);
}
/* 腾讯 5 日分时（appstock/app/day/query）→ [[ts,price]]，按 step 分钟抽稀；HHMM 为交易所当地时间（A/港 = 北京时间） */
export function parseDayQuery(d,sym,step){
  const s=d&&d.data&&d.data[sym];
  const days=s&&Array.isArray(s.data)?s.data:[];
  const out=[];
  step=step||5;
  for(const day of days){
    const ds=String(day.date||'');
    if(!/^\d{8}$/.test(ds)||!Array.isArray(day.data))continue;
    const base=Date.UTC(+ds.slice(0,4),+ds.slice(4,6)-1,+ds.slice(6,8))-BJ;
    day.data.forEach((row,i)=>{
      const f=String(row).split(' '), hm=f[0], px=+f[1];
      if(!(px>0)||!/^\d{4}$/.test(hm))return;
      if(i%step&&i!==day.data.length-1)return;
      out.push([base+(+hm.slice(0,2))*3600e3+(+hm.slice(2))*60e3,px]);
    });
  }
  return out.sort((a,b)=>a[0]-b[0]);
}

/* ─────────── 1. 语义层：线的构建（与画幅无关） */
export function buildThreads(D){
  const {winStart:T0,winEnd:T1}=D.meta;
  const news=D.news.filter(n=>n.t>=T0&&n.t<=T1);
  const byId=new Map(news.map(n=>[n.id,n]));
  for(const n of news){
    n._ms=[];
    // Prefer the original headline. A translation may identify a motif, never a ticker.
    for(const yushangTitle of [n.title,n.yushangTranslation]){
      if(!yushangTitle||n._ms.length)break;
      for(let i=0;i<MOTIFS.length;i++)if(MOTIFS[i].re.test(yushangTitle))n._ms.push(i);
    }
    n._m=n._ms.length?n._ms[0]:-1; n._th=null; n._sig=null; n._att=false;
  }
  const threads=[];
  const motifT=MOTIFS.map((m,i)=>({id:'m:'+m.key,kind:'motif',motif:i,title:m.name,lane:m.lane,items:[],stories:new Set(),attached:0}));
  const used=new Set();
  const cohorts=[];
  for(const s of D.stories){
    const its=s.items.map(id=>byId.get(id)).filter(n=>n&&!used.has(n.id));
    if(its.length<2)continue;
    const prim=its.map(n=>n.tk[0]).filter(Boolean);
    const distinctPrim=new Set(prim).size;
    const routine=its.filter(n=>COHORT_RE.test(n.title)).length/its.length;
    /* 同类事件：每条都是不同公司 + 例行公告措辞 */
    if(its.length>=3&&distinctPrim>=3&&distinctPrim/its.length>=0.6&&routine>=0.4){
      cohorts.push({id:'c:'+s.id,kind:'cohort',title:s.title,items:its,story:s});
      its.forEach(n=>used.add(n.id));
      continue;
    }
    /* 母题投票 */
    const votes={};
    its.forEach(n=>{ if(n._m>=0)votes[n._m]=(votes[n._m]||0)+1; });
    let bm=-1,bv=0;
    for(const k in votes)if(votes[k]>bv){bv=votes[k];bm=+k;}
    const withTk=its.filter(n=>n.tk.length).length/its.length;
    const tkSet=new Set(its.flatMap(n=>n.tk));
    const company=withTk>=0.6&&tkSet.size>=1&&tkSet.size<=3;
    if(!company&&bm>=0&&bv/its.length>=0.34){
      const mt=motifT[bm];
      its.forEach(n=>{mt.items.push(n);used.add(n.id);});
      mt.stories.add(s.id);
      continue;
    }
    const lane=bm>=0?MOTIFS[bm].lane:laneBySec(its);
    threads.push({id:'s:'+s.id,kind:'story',title:s.title,lane,items:its,stories:new Set([s.id]),attached:0,link:bm});
    its.forEach(n=>used.add(n.id));
  }
  /* 独立快讯按母题归并 */
  const dust=[];
  for(const n of news){
    if(used.has(n.id))continue;
    if(n._m>=0&&!ANN_SRC.test(n.src)){ motifT[n._m].items.push(n); motifT[n._m].attached++; n._att=true; used.add(n.id); }
    else dust.push(n);
  }
  for(const mt of motifT){ if(mt.items.length>=3)threads.push(mt); else mt.items.forEach(n=>dust.push(n)); }

  for(const th of threads)finalizeThread(th,D);
  threads.sort((a,b)=>b.score-a.score);
  for(const c of cohorts){
    c.items.sort((a,b)=>a.t-b.t);
    c.t0=c.items[0].t; c.t1=c.items[c.items.length-1].t;
    c.lane='ind';
    const ss=c.items.filter(n=>n.sent!=null);
    c.sent=ss.length?ss.reduce((a,n)=>a+n.sent,0)/ss.length:0;
    c.label=cohortLabel(c.items);
  }
  attachSignals(threads,byId,D.signals||[]);
  links(threads);
  return {threads,cohorts,dust,news,byId,T0,T1};
}
/* 信号验证：优先按 news id 精确挂到结点；其余按 代码∈线的个股 & 时间在线内 挂到线上。口径同 veriStats：T+1d 优先，否则 T+30m */
function sigOf(s){
  const chg=s.chg1d!=null?s.chg1d:s.chg30;
  if(chg==null)return null;
  return {...s,chg,ok:chg===0?0:(Math.sign(chg)===Math.sign(s.dir)?1:-1),basis:s.chg1d!=null?'T+1d':'T+30m'};
}
function attachSignals(threads,byId,signals){
  const hit=new Set();
  for(const s of signals){
    const nid=baseId(s.id), g=sigOf(s);
    if(!g||!byId.has(nid))continue;
    byId.get(nid)._sig=g; hit.add(nid);
  }
  for(const th of threads){
    th.signals=th.items.filter(n=>n._sig).map(n=>({...n._sig,node:n}));
    const tks=new Set(th.items.flatMap(n=>n.tk));
    for(const s of signals){
      if(hit.has(baseId(s.id)))continue;
      if(!tks.has(String(s.code))||s.t0<th.t0-1800e3||s.t0>th.t1+1800e3)continue;
      const g=sigOf(s); if(g)th.signals.push(g);
    }
  }
}
function yushangTopicLane(n){
  const yushangLanes={'topic.geopolitics':'geo','topic.monetary_policy':'rates','topic.regulation':'policy',
    'topic.finance':'mkt','topic.technology':'tech','topic.corporate':'ind','topic.macro':'policy'};
  if(['event.monetary_policy','event.rate_decision'].includes(n.yushangEvent))return 'rates';
  if(n.yushangEvent==='event.geopolitical_risk')return 'geo';
  if(n.yushangEvent==='event.market_move')return 'mkt';
  return yushangLanes[n.yushangTopic]||'';
}
function laneBySec(its){
  const yushangTopics=its.map(yushangTopicLane).filter(Boolean);
  const yushangMajor=yushangTopics.find(v=>yushangTopics.filter(t=>t===v).length>its.length/2);
  if(yushangMajor)return yushangMajor;
  const c={};
  its.forEach(n=>{c[n.sec]=(c[n.sec]||0)+1;});
  const sec=Object.entries(c).sort((a,b)=>b[1]-a[1])[0][0];
  if(sec==='科技')return 'tech';
  if(sec==='金融')return 'mkt';
  if(sec==='宏观'){
    if(its.some(n=>n.tk.length))return 'ind';
    const mk=its[0].mk;
    return mk==='us'||mk==='hk'?'mkt':'policy';
  }
  return 'ind';
}
function cohortLabel(items){
  const kinds=['减持','回购','质押','异常波动','立案','退市风险','预亏','预增','中标','增持','溢价','解禁'];
  const c={};
  items.forEach(n=>kinds.forEach(k=>{ if(n.title.includes(k))c[k]=(c[k]||0)+1; }));
  const top=Object.entries(c).sort((a,b)=>b[1]-a[1])[0];
  return (top?top[0]:'同类公告')+' ×'+items.length;
}
function finalizeThread(th,D){
  th.items.sort((a,b)=>a.t-b.t);
  const its=th.items;
  th.t0=its[0].t; th.t1=its[its.length-1].t;
  th.n=its.length;
  th.srcs=new Set(its.map(n=>n.src));
  th.major=its.filter(n=>n.imp>=4).length;
  const ss=its.filter(n=>n.sent!=null);
  th.sent=ss.length?ss.reduce((a,n)=>a+n.sent*n.imp,0)/ss.reduce((a,n)=>a+n.imp,0):0;
  const tc={};
  its.forEach(n=>n.tk.forEach(t=>{tc[t]=(tc[t]||0)+1;}));
  th.tc=tc;
  th.tk=Object.entries(tc).sort((a,b)=>b[1]-a[1]).map(x=>x[0]);
  const ec={};
  its.forEach(n=>(n.ent||[]).forEach(e=>{ec[e]=(ec[e]||0)+1;}));
  th.ent=ec;
  th.score=its.reduce((a,n)=>a+Math.pow(n.imp,1.6),0)*(1+0.12*Math.min(th.srcs.size-1,4))*(1+0.08*Math.min(th.stories.size,5));
  pickTrail(th,D);
  /* 线的代表标题（母题线：最重要的一条） */
  const pool=(th.kind==='motif'?its.filter(n=>n._m===th.motif):its).filter(n=>n.title.length>=8);
  const best=(pool.length?pool:its).slice().sort((a,b)=>b.imp-a.imp||(b.dup||0)-(a.dup||0)||b.t-a.t)[0];
  th.head=best.title.replace(/^【|】.*$/g,'').slice(0,40);
  its.forEach(n=>{n._th=th;});
}
/* 价格尾迹候选：该线最常提及的票（母题线是「指数」叙事时退指数）。series 异步到位后可重算 */
export function trailWants(th){
  const tc=th.tc||{}, need=Math.max(2,Math.min(6,th.n*0.15));
  const out=th.tk.filter(t=>tc[t]>=need).slice(0,2);
  if(th.kind==='motif'&&MOTIFS[th.motif].idx)out.push(MOTIFS[th.motif].idx);
  return out;
}
export function pickTrail(th,D){
  const S=D.series||{};
  th.trail=trailWants(th).find(t=>S[t]&&S[t].length>10)||null;
  return th.trail;
}
function links(threads){
  /* IDF 加权实体 + 个股 + 母题关联，稀疏两两相似度 */
  const df={};
  const bag=threads.map(th=>{
    const b=new Map();
    for(const [e,c] of Object.entries(th.ent))if(c>=2||th.n<=4)b.set('e:'+e,Math.log(1+c));
    th.tk.slice(0,6).forEach(t=>b.set('t:'+t,1.2));
    if(th.kind==='motif')b.set('m:'+th.motif,2.2);
    else if(th.link>=0)b.set('m:'+th.link,1.6);
    for(const k of b.keys())df[k]=(df[k]||0)+1;
    return b;
  });
  const N=threads.length;
  const vec=bag.map(b=>{
    const v=new Map();let nn=0;
    for(const [k,w] of b){const x=w*Math.log(1+N/df[k]);v.set(k,x);nn+=x*x;}
    return {v,nn:Math.sqrt(nn)||1};
  });
  threads.forEach(t=>{
    t.links=[];
    t.mhit=MOTIFS.map(()=>0);   /* 各母题词命中条数（预计算，免去两两配对时反复跑正则） */
    for(const n of t.items)for(const mi of n._ms)t.mhit[mi]++;
  });
  for(let i=0;i<N;i++)for(let j=i+1;j<N;j++){
    const a=vec[i],b=vec[j];
    let dot=0;
    const [s,l]=a.v.size<b.v.size?[a,b]:[b,a];
    for(const [k,x] of s.v){const y=l.v.get(k);if(y)dot+=x*y;}
    let sim=dot/(a.nn*b.nn);
    /* 母题交叉：A 的条目标题同时命中 B 的母题词（如「原油」线里谈伊朗的那些条） */
    const A=threads[i],B=threads[j];
    if(A.kind==='motif'||B.kind==='motif'){
      const ma=B.kind==='motif'?A.mhit[B.motif]:0;
      const mb=A.kind==='motif'?B.mhit[A.motif]:0;
      const aff=(ma+mb)/Math.min(A.n,B.n);
      if(aff>0.08&&ma+mb>=2)sim=Math.max(sim,Math.min(1,aff*1.6));
    }
    if(sim>0.18){threads[i].links.push({j,sim});threads[j].links.push({j:i,sim});}
  }
}

/* ─────────── 2. 时间轴：按信息密度伸缩 + 近端加宽 */
export function buildTimeWarp(news,T0,T1){
  const BIN=15*60e3, NB=Math.max(1,Math.ceil((T1-T0)/BIN));
  const cnt=new Float32Array(NB);
  news.forEach(n=>{const b=Math.floor((n.t-T0)/BIN);if(b>=0&&b<NB)cnt[b]+=1;});
  const nz=Array.from(cnt).filter(x=>x>0).sort((a,b)=>a-b);
  const med=nz[Math.floor(nz.length/2)]||1;
  const raw=new Float32Array(NB);
  for(let b=0;b<NB;b++){
    const dens=Math.min(1.6,Math.pow(cnt[b]/med,0.55));
    const recency=1+0.55*Math.pow(b/NB,1.6);
    raw[b]=(0.16+0.84*dens)*recency;
  }
  const w=new Float32Array(NB);
  for(let b=0;b<NB;b++){let s=0,ws=0;for(let k=-3;k<=3;k++){const j=b+k;if(j<0||j>=NB)continue;const g=Math.exp(-k*k/5);s+=raw[j]*g;ws+=g;}w[b]=s/ws;}
  const cum=new Float64Array(NB+1);
  for(let b=0;b<NB;b++)cum[b+1]=cum[b]+w[b];
  const tot=cum[NB];
  for(let b=0;b<=NB;b++)cum[b]/=tot;
  const u=t=>{const f=clamp((t-T0)/BIN,0,NB);const b=Math.min(NB-1,Math.floor(f));return cum[b]+(cum[b+1]-cum[b])*(f-b);};
  const inv=x=>{let lo=0,hi=NB;while(hi-lo>1){const m=(lo+hi)>>1;if(cum[m]<=x)lo=m;else hi=m;}const f=(x-cum[lo])/((cum[lo+1]-cum[lo])||1);return T0+(lo+clamp(f,0,1))*BIN;};
  /* 采集空窗（≥ 90 分钟无任何快讯） */
  const gaps=[];let run=-1;
  for(let b=0;b<=NB;b++){
    const empty=b<NB&&cnt[b]===0;
    if(empty&&run<0)run=b;
    if(!empty&&run>=0){if(b-run>=6)gaps.push([T0+run*BIN,T0+b*BIN]);run=-1;}
  }
  return {u,inv,gaps,cnt,BIN,NB};
}

/* ─────────── 3. 几何层：按画幅布局（resize 时重算） */
export function layout(model,warp,W,H,opt={}){
  const {threads,cohorts,dust}=model;
  const NC=opt.nc||520;
  const X=t=>warp.u(t)*W;
  const colT=new Float64Array(NC);
  for(let c=0;c<NC;c++)colT[c]=warp.inv(c/(NC-1));
  const MAIN=opt.main||40;
  const mains=threads.slice(0,MAIN), veils=threads.slice(MAIN);
  mains.forEach(t=>{t.main=true;}); veils.forEach(t=>{t.main=false;});

  /* 热度 / 情绪 / 动量：在「世界 x」上做衰减 —— 采集空窗被压缩，线不会因为没数据而假性熄灭 */
  const TAU=W*0.028,TAU_S=W*0.05;
  for(const th of threads){
    const heat=new Float32Array(NC),sent=new Float32Array(NC),mom=new Float32Array(NC);
    const xs=th.items.map(n=>X(n.t)), ip=th.items.map(n=>Math.pow(n.imp,1.5));
    const FAR=TAU_S*11;   /* exp(-11)≈2e-5：更早的条目对热度/情绪已无贡献，滑动起点跳过 */
    let peak=0,pc=0,i0=0;
    for(let c=0;c<NC;c++){
      const xc=(c/(NC-1))*W;
      let h=0,sw=0,s=0;
      while(i0<xs.length&&xc-xs[i0]>FAR)i0++;
      for(let i=i0;i<xs.length;i++){
        const dx=xc-xs[i];const n=th.items[i];
        if(dx<-TAU*0.35)break;
        const k=dx>=0?Math.exp(-dx/TAU):Math.exp(-(dx*dx)/(2*(TAU*0.12)**2));
        h+=ip[i]*k;
        if(n.sent!=null){const ks=dx>=0?Math.exp(-dx/TAU_S):k;s+=n.sent*n.imp*ks;sw+=n.imp*ks;}
      }
      heat[c]=h;sent[c]=sw>1e-3?s/sw:(c?sent[c-1]:0);
      if(h>peak){peak=h;pc=c;}
    }
    for(let c=0;c<NC;c++){const d=heat[c]-heat[Math.max(0,c-8)];mom[c]=d/(peak||1);}
    th.heat=heat;th.sentC=sent;th.mom=mom;th.peak=peak;th.peakC=pc;
    th.x0=X(th.t0);th.x1=X(th.t1);
    /* 可见区间：首个结点前一点点 → 热度跌到峰值 4% 或到此刻 */
    let c1=Math.min(NC-1,Math.ceil(th.x1/W*(NC-1)));
    while(c1<NC-1&&heat[c1]>peak*0.04)c1++;
    th.c0=Math.max(0,Math.floor(th.x0/W*(NC-1))-3);
    th.c1=c1;
    th.tEnd=colT[c1];
  }
  /* 泳带：主线在带内做区间装箱（不重叠的线共享轨道） */
  const PAD=W*0.012;
  const laneTracks=LANES.map(()=>[]);
  for(const th of mains){
    const L=LANE_IX[th.lane];
    const a=th.c0/(NC-1)*W-PAD,b=th.c1/(NC-1)*W+PAD;
    const tracks=laneTracks[L];
    let ti=tracks.findIndex(tr=>tr.every(([x0,x1])=>b<x0||a>x1));
    if(ti<0){tracks.push([]);ti=tracks.length-1;}
    tracks[ti].push([a,b]);th.track=ti;
  }
  const cohortLane=LANE_IX.ind;
  const weights=LANES.map((l,i)=>Math.max(1,laneTracks[i].length)+0.5+(i===cohortLane&&cohorts.length?1.0:0));
  const tw=weights.reduce((a,b)=>a+b,0);
  let y=0;
  const lanes=LANES.map((l,i)=>{const h=weights[i]/tw*H;const o={...l,y0:y,y1:y+h,tracks:Math.max(1,laneTracks[i].length)};y+=h;return o;});
  /* 轨道 → y：中心向外交替：0→中，1→上，2→下 … */
  for(const th of mains){
    const L=LANE_IX[th.lane], ln=lanes[L];
    const top=ln.y0+(ln.y1-ln.y0)*0.08, bot=(L===cohortLane&&cohorts.length?ln.y0+(ln.y1-ln.y0)*0.7:ln.y1-(ln.y1-ln.y0)*0.08);
    const n=ln.tracks;
    const k=th.track,slot=k===0?0:(k%2?-Math.ceil(k/2):Math.ceil(k/2));
    const step=n>1?(bot-top)/n:0;
    th.baseY=(top+bot)/2+slot*step;
  }
  for(const th of veils){
    const ln=lanes[LANE_IX[th.lane]];
    th.baseY=ln.y0+(ln.y1-ln.y0)*(0.1+0.8*hash(th.id));
  }
  /* 编织：① 热的线被泳带中心吸引；② 共享实体的线在同时活跃时互相靠拢；
     ③ 列内保持最小间距（按线宽），可相贴、交错，不重叠成一根；④ 强平滑，线永远不「折」 */
  const HM=Math.max(1e-6,...mains.map(t=>t.peak));
  const blur=(a,r)=>{const o=new Float32Array(a.length);const k=[];let ks=0;for(let i=-r*3;i<=r*3;i++){const g=Math.exp(-i*i/(2*r*r));k.push(g);ks+=g;}
    for(let c=0;c<a.length;c++){let s=0;for(let i=-r*3;i<=r*3;i++)s+=a[clamp(c+i,0,a.length-1)]*k[i+r*3];o[c]=s/ks;}return o;};
  const act=mains.map(th=>{const a=new Float32Array(NC);for(let c=0;c<NC;c++)a[c]=(c>=th.c0&&c<=th.c1)?Math.min(1,Math.sqrt(th.heat[c]/(th.peak+1e-6))*1.25):0;return blur(a,9);});
  const idx=new Map(mains.map((t,i)=>[t,i]));
  const pairs=[];
  mains.forEach((th,i)=>th.links.forEach(l=>{const o=threads[l.j];const j=idx.get(o);if(j!=null&&j>i&&o.lane===th.lane)pairs.push([i,j,l.sim]);}));
  const Y=mains.map(th=>{const a=new Float32Array(NC);a.fill(th.baseY);return a;});
  const byLane=LANES.map((_,L)=>mains.map((t,i)=>i).filter(i=>LANE_IX[mains[i].lane]===L));
  const laneMid=lanes.map((ln,L)=>L===cohortLane&&cohorts.length?ln.y0+(ln.y1-ln.y0)*0.4:(ln.y0+ln.y1)/2);
  const Wc=mains.map(th=>{const a=new Float32Array(NC);for(let c=0;c<NC;c++)a[c]=widthOf(th.heat[c],HM,true);return a;});
  const liveBy=byLane.map(ids=>{const out=new Array(NC);for(let c=0;c<NC;c++){const l=ids.filter(i=>c>=mains[i].c0-6&&c<=mains[i].c1+6);out[c]=l.length>1?l:null;}return out;});
  const ITER=opt.iter||70;
  for(let it=0;it<ITER;it++){
    for(let i=0;i<mains.length;i++){
      const th=mains[i],A=Y[i],L=LANE_IX[th.lane];
      for(let c=0;c<NC;c++){const tg=th.baseY+(laneMid[L]-th.baseY)*0.32*act[i][c];A[c]+=(tg-A[c])*0.08;}
    }
    for(const [i,j,sim] of pairs){
      const A=Y[i],B=Y[j],k=0.05*Math.min(1,sim*2);
      for(let c=0;c<NC;c++){const co=Math.min(act[i][c],act[j][c]);if(co<=0.02)continue;const d=B[c]-A[c];A[c]+=d*k*co;B[c]-=d*k*co;}
    }
    for(const L of liveBy){
      for(let c=0;c<NC;c++){
        const live=L[c];
        if(!live)continue;
        for(let q=1;q<live.length;q++){ const v=live[q], yv=Y[v][c]; let r=q-1; while(r>=0&&Y[live[r]][c]>yv){live[r+1]=live[r];r--;} live[r+1]=v; } /* 插入排序：上一轮已近乎有序，O(n) */
        for(let q=1;q<live.length;q++){
          const a=live[q-1],b=live[q];
          const need=(Wc[a][c]+Wc[b][c])*0.5*0.7+3.2;
          const gap=Y[b][c]-Y[a][c];
          if(gap<need){const m=(need-gap)*0.5;Y[a][c]-=m;Y[b][c]+=m;}
        }
      }
    }
    for(let i=0;i<mains.length;i++){
      const A=Y[i];const tmp=Float32Array.from(A);
      for(let c=2;c<NC-2;c++)A[c]=(tmp[c-2]+4*tmp[c-1]+6*tmp[c]+4*tmp[c+1]+tmp[c+2])/16;
      const ln=lanes[LANE_IX[mains[i].lane]];
      for(let c=0;c<NC;c++)A[c]=clamp(A[c],ln.y0+6,ln.y1-6);
    }
  }
  /* 辫：强关联且贴近的一对，在共同活跃段做缓慢的反相交错 */
  for(const [i,j,sim] of pairs){
    if(sim<0.28)continue;
    for(let c=0;c<NC;c++){
      const co=Math.min(act[i][c],act[j][c]);if(co<=0.3)continue;
      const gap=Math.abs(Y[j][c]-Y[i][c]);if(gap>16)continue;
      const s=Math.sin(c*0.075+i*1.7)*Math.min(gap*0.55,5)*(co-0.3)/0.7;
      Y[i][c]+=s;Y[j][c]-=s;
    }
  }
  mains.forEach((th,i)=>{th.y=Y[i];th.yS=blur(Y[i],14);});
  for(const th of veils){
    const a=new Float32Array(NC);const ph=hash(th.id+'p')*6.28;
    for(let c=0;c<NC;c++)a[c]=th.baseY+Math.sin(c*0.018+ph)*3;
    th.y=a; th.yS=a;
  }
  const colOf=x=>clamp(x/W*(NC-1),0,NC-1);
  const yAt=(th,x)=>{const f=colOf(x);const c=Math.floor(f),d=f-c;return th.y[c]*(1-d)+th.y[Math.min(NC-1,c+1)]*d;};
  for(const th of threads)for(const n of th.items){n._x=X(n.t);n._y=yAt(th,n._x);}
  /* 同类事件纤维：每家公司一根，平行排布 */
  const cl=lanes[cohortLane];
  const cohortTop=cl.y0+(cl.y1-cl.y0)*0.74,cohortBot=cl.y1-4;
  cohorts.sort((a,b)=>a.t0-b.t0);
  const cTracks=[];
  for(const c of cohorts){
    const a=X(c.t0)-4,b=X(c.t1)+4;
    let ti=cTracks.findIndex(e=>e<a);if(ti<0){cTracks.push(0);ti=cTracks.length-1;}
    cTracks[ti]=b;c.track=ti;
  }
  const nct=Math.max(1,cTracks.length);
  for(const c of cohorts){
    c.y=cohortTop+(cohortBot-cohortTop)*((c.track+0.5)/nct);
    c.x0=X(c.t0);c.x1=X(c.t1);
    const cos=[...new Set(c.items.map(n=>n.tk[0]||n.id))];
    c.fibers=cos.length;
    c.items.forEach(n=>{const f=cos.indexOf(n.tk[0]||n.id);n._x=X(n.t);n._y=c.y+(f-(cos.length-1)/2)*1.9;n._fiber=f;});
  }
  /* 星尘 */
  for(const n of dust){
    let L;
    if(ANN_SRC.test(n.src))L=cohortLane;
    else if(yushangTopicLane(n))L=LANE_IX[yushangTopicLane(n)];
    else if(n.sec==='科技')L=LANE_IX.tech;
    else if(n.sec==='金融')L=LANE_IX.mkt;
    else if(n.sec==='宏观')L=n.mk==='us'||n.mk==='hk'?LANE_IX.mkt:LANE_IX.policy;
    else L=cohortLane;
    const ln=lanes[L];
    n._x=X(n.t);n._y=ln.y0+(ln.y1-ln.y0)*(0.06+0.88*hash(n.id));n._lane=L;
  }
  return {NC,colT,X,lanes,W,H,yAt,colOf,cohortRows:nct,HM};
}

const IDXN={sh000001:'上证指数',hkHSI:'恒生指数',sz399001:'深证成指',sz399006:'创业板指'};
export function buildPriceTrail(th,D,X,T0,T1){
  if(!th.trail)return null;
  const s=D.series[th.trail];
  /* 尾迹只画在「线活着」的区间（首条前 3h → 线熄灭后 2h），不在空处漂浮 */
  const a=Math.max(T0,th.t0-3*3600e3),b=Math.min(T1,(th.tEnd||T1)+2*3600e3);
  const pts=s.filter(p=>p[0]>=a&&p[0]<=b);
  if(pts.length<4)return null;
  const p0=pts[0][1];
  const out=pts.map(p=>({t:p[0],x:X(p[0]),p:p[1],pct:(p[1]/p0-1)*100}));
  /* 断开非交易时段（相邻两点 > 40 分钟视为断点） */
  for(let i=1;i<out.length;i++)out[i].brk=out[i].t-out[i-1].t>40*60e3;
  const mx=Math.max(0.5,...out.map(o=>Math.abs(o.pct)));
  return {code:th.trail,name:((D.tickers||{})[th.trail]||{}).name||IDXN[th.trail]||th.trail,pts:out,mx,last:out[out.length-1],p0};
}
