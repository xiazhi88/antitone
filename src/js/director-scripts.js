/* 导演模式 · 预设问题 + 离线剧本
   AI 不可用（未登录 / 402 / 超时 / 输出无法解析）时，由当前舞台的真实数据「确定性生成」同一套指令 DSL。
   数字只取自行情/宽度/持仓/簇元数据，抽不到就不说；离线剧本只做「同期同向线索」的并置，不断言因果。 */
export const clip=(s,n)=>{ s=String(s||''); return s.length>n?s.slice(0,n-1)+'…':s; };
const f2=v=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(2)+'%';
const money=v=>(v>=0?'+':'−')+Math.abs(Math.round(v)).toLocaleString('en-US');
const sentWord=s=>s==null?'未标注':s>.15?'偏利好':s<-.15?'偏利空':'中性';

/* 行业（东财/申万口径）→ 雷达十扇区 */
const IND_SEC=[
  ['科技',/半导体|电子|软件|计算机|通信|传媒|元件|光学|游戏|互联网|消费电子|IT/],
  ['金融',/银行|证券|保险|多元金融|券商/],
  ['医药',/医|药|生物/],
  ['新能源',/电池|光伏|风电|电网|电力设备|能源金属|储能/],
  ['军工',/军工|航天|航空|国防|船舶/],
  ['地产',/房地产|建筑|建材|装修|物业/],
  ['能源',/石油|煤炭|燃气|油气|石化/],
  ['消费',/酒|食品|饮料|家电|商贸|零售|旅游|美容|纺织|服装|农|牧|渔|餐饮|酒店/],
  ['制造',/机械|汽车|设备|钢|有色|金属|化工|化学|材料|机器人|工程|运输|物流|电力|公用/],
];
export function indSector(name){ for(const [s,rx] of IND_SEC)if(rx.test(name))return s; return '宏观'; }

/* ---- 相关度检索：问题 → 簇（中文双字 + 关键词别名 + 持仓/自选名） ---- */
const ALIAS=[
  [/油|霍尔木兹|伊朗|中东|沙特/,'原油 油价 霍尔木兹 伊朗 布伦特 沙特 以色列'],
  [/美债|加息|降息|美联储|利率|收益率/,'美联储 加息 降息 收益率 美债 通胀 鲍威尔'],
  [/芯片|半导体|AI|算力|科技/,'芯片 半导体 算力 英伟达 存储 人工智能 台积电'],
  [/黄金|有色|金价|白银|铜/,'黄金 金价 白银 有色 铜 紫金'],
  [/中美|关税|贸易|会晤|峰会/,'中美 关税 贸易 谈判 会谈 元首'],
  [/机器人|人形/,'机器人 人形 宇树 特斯拉 Optimus'],
  [/港股|恒生|恒指/,'港股 恒生 恒指 南向'],
  [/美股|纳指|标普|道指/,'美股 纳指 标普 道指 纳斯达克'],
];
export function relevance(S,q){
  let text=String(q||'');
  for(const [rx,add] of ALIAS)if(rx.test(text))text+=' '+add;
  if(/持仓|我的|自选/.test(text))text+=' '+S.holdings.map(h=>h.name).join(' ');
  const grams=new Set();
  for(const w of text.split(/[\s，。？?、/（）()「」：:！!]+/)){
    if(w.length>=2&&w.length<=5)grams.add(w);
    for(let i=0;i+2<=w.length;i++)grams.add(w.slice(i,i+2));
  }
  const stop=new Set(['什么','为什么','意味','对于','哪些','怎么','这条','影响','受什','我的','一个','今天','今日','市场','板块','传导','主线','会怎','么传','导到']);
  const out=[];
  for(const c of S.clusters){
    const hay=c.title+' '+c.items.slice(0,6).map(x=>x.title).join(' ')+' '+c.sec;
    let s=0;
    for(const g of grams)if(!stop.has(g)&&hay.includes(g))s+=g.length>=3?2:1;
    if(s)out.push([c,s+c.score*.08]);
  }
  return out.sort((a,b)=>b[1]-a[1]).map(x=>x[0]);
}

/* ---- 预设：由当前真实舞台动态生成（最多 5 条） ---- */
export function buildPresets(S){
  const P=[], br=S.breadth;
  const idx=S.cnIdx.filter(i=>i.pct!=null).sort((a,b)=>Math.abs(b.pct)-Math.abs(a.pct))[0];
  if(idx)P.push({key:'idx',arg:idx.key,q:`${idx.label}为什么${idx.pct<0?'跌':'涨'} ${Math.abs(idx.pct).toFixed(2)}%？`,
    hint:`${idx.label} ${f2(idx.pct)}`+(br?` · 全A ${br.adv}↑/${br.dec}↓`:'')});
  if(br&&br.inds.length){
    const up=br.inds[0], dn=br.inds[br.inds.length-1];
    const x=Math.abs(dn.mean)>=Math.abs(up.mean)?dn:up;
    P.push({key:'sector',arg:x.name,q:`${x.name}为什么${x.mean<0?'领跌':'领涨'}？`,hint:`行业均幅 ${f2(x.mean)} · ${x.mean<0?'跌':'涨'}幅榜第 1`});
  }
  const sp=chainSeed(S);
  if(sp)P.push({key:'chain',arg:sp.id,q:`「${clip(sp.short,14)}」会怎么传导到 A股？`,hint:`${sp.mkName} → A股 · ${sp.n} 条报道`});
  if(S.holdings.length){
    const hs=S.holdings.slice(0,2);
    P.push({key:'mine',q:`我的${S.holdings[0].held?'持仓':'自选'}（${hs.map(h=>h.name).join(' / ')}）受什么影响？`,
      hint:hs.map(h=>h.name+(h.pct!=null?' '+f2(h.pct):'')).join(' · ')});
  }
  const nItems=S.clusters.reduce((a,c)=>a+c.n,0);
  P.push({key:'main',q:'今天的主线是什么？',hint:`${S.clusters.length} 事件簇 · ${nItems} 条情报`});
  return P.slice(0,5);
}
/* 传导链种子：外盘/宏观原生、服务端判定传导 A股（spill 或 impacts 含 cn）的最高分簇 */
function chainSeed(S){
  return S.clusters.find(c=>c.mk!=='cn'&&c.spill)||null;
}

/* ---- 指令构建器（链式，端点缺失自动跳过） ---- */
function B(){ const L=[]; const api={
  add:o=>{ if(o)L.push(o); return api; },
  dim:l=>api.add({op:'dim',level:l}),
  focus:t=>t?api.add({op:'focus',target:t}):api,
  hl:ids=>{ ids=ids.filter(Boolean); return ids.length?api.add({op:'highlight',ids}):api; },
  link:(a,b,label)=>a&&b&&a!==b?api.add({op:'link',from:a,to:b,label}):api,
  note:(id,text)=>id&&text?api.add({op:'annotate',id,text}):api,
  chart:o=>api.add({op:'chart',...o}),
  cap:t=>t?api.add({op:'caption',text:t}):api,
  verdict:(headline,stance,points)=>api.add({op:'verdict',headline,stance,points:points.filter(Boolean)}),
  list:L }; return api; }
/* 公司名 → 检索词：全名 + 去泛词的两字简称（贵州茅台→茅台、宇树科技-W→宇树） */
const GENERIC=/^(科技|股份|集团|控股|中国|医药|电子|能源|实业|发展|国际|技术|智能|电气|药业|银行|证券|新材|贵州|上海|北京|深圳|广东|江苏|浙江|四川|山东)$/;
function nameStems(name){
  const n=String(name||'').replace(/[-－\s].*$/,'').replace(/^\*?ST/,'');
  const out=[n];
  if(n.length>=4)for(const k of [n.slice(0,2),n.slice(2,4)])if(!GENERIC.test(k))out.push(k);
  return out.filter(k=>k.length>=2);
}
/* 近重复去重：标题二元组 Jaccard ≥ .3 视为同一件事（不同 story 的同题转写），挑下一条时跳过 */
const bi=t=>{ const s=String(t).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g,''), o=new Set(); for(let i=0;i+2<=s.length;i++)o.add(s.slice(i,i+2)); return o; };
function simT(a,b){ const A=bi(a),B=bi(b); let n=0; for(const x of A)if(B.has(x))n++; return n/Math.max(1,A.size+B.size-n); }
function distinct(list,n){ const out=[]; for(const c of list){ if(out.length>=n)break; if(!out.some(o=>simT(o.title,c.title)>=.3))out.push(c); } return out; }
const noteOf=c=>c?`${c.n} 条报道 · 重要度 ${c.impMax} · ${sentWord(c.sent)}`:null;
const avgSent=cs=>{ const v=cs.filter(c=>c&&c.sent!=null); return v.length?v.reduce((a,c)=>a+c.sent,0)/v.length:0; };
const clampS=v=>Math.max(-1,Math.min(1,v));

/* ctx（续演）：{avoid:Set<id>} 上一幕已讲过的簇，通用检索时尽量避开 */
export function offlineScript(S,q,preset,ctx){
  const b=B(), br=S.breadth, key=preset&&preset.key, avoid=(ctx&&ctx.avoid)||new Set();
  const sh=S.idx('sh000001'), cnMain=S.cnIdx.filter(i=>i.pct!=null).sort((a,b2)=>Math.abs(b2.pct)-Math.abs(a.pct))[0]||sh;
  const bwTxt=br?`全 A ${br.adv} 家上涨、${br.dec} 家下跌`:'';
  if(key==='idx'){
    const I=S.idx(preset.arg)||cnMain, dir=I.pct<0?-1:1, word=dir<0?'利空':'利好';
    /* 同向线索：情绪与指数方向一致，按「分量 × 情绪强度」排序；第二条优先换扇区，避免同题重复 */
    const same=S.clusters.filter(c=>c.sent!=null&&c.sent*dir>.12).sort((a,b2)=>(b2.score*Math.abs(b2.sent))-(a.score*Math.abs(a.sent)));
    const dd=distinct(same,6), A=dd[0]||S.clusters[0], C=dd.find(c=>c!==A&&c.sec!==A.sec)||dd[1], third=dd.find(c=>c!==A&&c!==C);
    b.dim(.3).focus(A&&A.id).hl([A&&A.id]).note(A&&A.id,noteOf(A))
      .cap(`舞台上与${I.label}同向的${word}线索，先看「${clip(A.short,16)}」。`);
    if(C)b.hl([C.id]).link(A.id,C.id,dir<0?'同向施压':'同向提振').note(C.id,noteOf(C))
      .cap(`同期还有「${clip(C.short,18)}」，情绪同样${sentWord(C.sent)}。`);
    b.focus(I.id).link((C||A).id,I.id,dir<0?'压制指数':'提振指数').chart({kind:'intraday',code:I.key,anchor:I.id})
      .note(I.id,`收 ${I.price} · ${f2(I.pct)}`)
      .cap(`${I.label}收 ${I.price}，${f2(I.pct)}${bwTxt?'；'+bwTxt:''}。`);
    if(br&&br.inds.length){
      const ends=dir<0?br.inds.slice(-2).reverse():br.inds.slice(0,2);
      b.chart({kind:'bars',series:'boards',anchor:I.id})
        .cap(`行业层面，${ends.map(x=>x.name+' '+f2(x.mean)).join('、')}${dir<0?'跌幅居前':'涨幅居前'}。`);
    }
    if(third&&third!==C&&third!==A)b.hl([third.id]).link(third.id,I.id,'同期线索');
    b.verdict(`${I.label}${dir<0?'承压':'走强'}，${word}线索同向`,clampS(dir*(.2+Math.abs(I.pct)/5)),
      [`${I.label} ${f2(I.pct)}${br?`，全A ${br.adv}↑/${br.dec}↓`:''}`,A?clip('线索：'+A.short,22):null,C?clip('线索：'+C.short,22):null]);
  }else if(key==='sector'){
    const ind=(br&&br.inds.find(x=>x.name===preset.arg))||(br&&br.inds[0]);
    const sec=indSector(ind.name), stem=ind.name.replace(/[ⅠⅡⅢ\s]/g,'').slice(0,2);
    const hits=S.clusters.filter(c=>c.sec===sec||c.title.includes(stem)).slice(0,3);
    const macro=S.clusters.find(c=>c.mk!=='cn'&&!hits.includes(c)&&c.sent!=null&&c.sent*ind.mean>0);
    b.dim(.3).focus('s:'+sec).chart({kind:'bars',series:'boards',anchor:hits[0]?hits[0].id:(cnMain&&cnMain.id)})
      .cap(`${ind.name}行业均幅 ${f2(ind.mean)}，位列行业${ind.mean<0?'跌':'涨'}幅榜${ind===br.inds[0]||ind===br.inds[br.inds.length-1]?'第 1':'前列'}。`);
    if(hits[0])b.focus(hits[0].id).hl([hits[0].id]).note(hits[0].id,noteOf(hits[0]))
      .cap(`雷达「${sec}」扇区里，最重的相关事件是「${clip(hits[0].short,18)}」。`);
    else b.cap(`雷达「${sec}」扇区暂无直接相关的高重要度事件。`);
    if(hits[1])b.hl([hits[1].id]).link(hits[1].id,hits[0].id,'同一扇区').cap(`同一扇区还有「${clip(hits[1].short,18)}」。`);
    if(macro&&hits[0])b.hl([macro.id]).link(macro.id,hits[0].id,ind.mean<0?'外部压力':'外部催化').note(macro.id,noteOf(macro))
      .cap(`外部同向线索：「${clip(macro.short,18)}」。`);
    if(cnMain&&hits[0])b.link(hits[0].id,cnMain.id,'板块→指数').cap(`${cnMain.label} ${f2(cnMain.pct)}${bwTxt?'，'+bwTxt:''}。`);
    b.verdict(`${clip(ind.name,8)}${ind.mean<0?'领跌':'领涨'} ${f2(ind.mean)}`,clampS(ind.mean/3),
      [`行业均幅 ${f2(ind.mean)}`,hits[0]?clip('相关：'+hits[0].short,22):`${sec}扇区无高重要度事件`,macro?clip('外部：'+macro.short,22):null]);
  }else if(key==='chain'){
    const X=S.byId[preset.arg]?S.byId[preset.arg]:chainSeed(S);
    const Y=S.clusters.find(c=>c.mk==='cn'&&c.sec===X.sec)||S.clusters.find(c=>c.mk==='cn');
    const nodes=X.chainNodes.slice(0,3);
    const I=cnMain;
    b.dim(.3).focus(X.id).hl([X.id]).note(X.id,nodes.length?clip('传导：'+nodes.join(' → '),26):noteOf(X))
      .cap(`起点在${X.mkName}：「${clip(X.short,20)}」，服务端判定其影响外溢至 A股。`);
    if(Y)b.hl([Y.id]).link(X.id,Y.id,'跨市场传导').note(Y.id,noteOf(Y))
      .cap(`A股「${Y.sec}」扇区的对应线索：「${clip(Y.short,18)}」。`);
    b.chart({kind:'bars',series:'indices',anchor:X.id})
      .cap(`外盘与 A股指数对照：${S.cnIdx.concat(S.extIdx).filter(i=>i.pct!=null).slice(0,3).map(i=>(i.short||i.label)+' '+f2(i.pct)).join('、')}。`);
    if(I)b.focus(I.id).link((Y||X).id,I.id,'情绪落地').note(I.id,`收 ${I.price} · ${f2(I.pct)}`)
      .cap(`落点看指数：${I.label} ${f2(I.pct)}${bwTxt?'，'+bwTxt:''}。`);
    b.verdict(`${clip(X.short,10)}：外溢至 A股`,clampS(X.sent||0),
      [nodes.length?clip(nodes.join(' → '),22):`${X.mkName} ${X.n} 条报道`,Y?clip('A股线索：'+Y.short,22):null,I?`${I.label} ${f2(I.pct)}`:null]);
  }else if(key==='mine'){
    const hs=S.holdings.slice(0,2), pts=[];
    let beat=0;
    b.dim(.3);
    for(const h of hs){
      const T=S.tickers[h.code]; if(!T)continue;
      const st=nameStems(h.name);
      const rel=S.clusters.filter(c=>c.tk.includes(h.code)||c.items.some(x=>st.some(k=>x.title.includes(k)))).slice(0,2);
      const pl=h.held&&h.price&&h.cost?(h.price-h.cost)*h.shares:null;
      b.focus(T.id).note(T.id,pl!=null?`${pl>=0?'浮盈':'浮亏'} ${money(pl).replace(/^[+−]/,'')} 元`:(h.pct!=null?`当日 ${f2(h.pct)}`:'行情未取到'))
        .chart({kind:beat%2?'intraday':'kline',code:h.code,anchor:T.id});
      b.cap(`${h.name}：${h.price?'收 '+h.price+' 元，':''}${h.pct!=null?'当日 '+f2(h.pct):'行情暂缺'}${pl!=null?`；成本 ${h.cost}，${h.shares} 股${pl>=0?'浮盈':'浮亏'} ${money(pl).replace(/^[+−]/,'')} 元`:''}。`);
      if(rel[0])b.hl([rel[0].id]).link(rel[0].id,T.id,'直接关联').cap(`直接关联的情报：「${clip(rel[0].short,20)}」，${sentWord(rel[0].sent)}。`);
      else b.cap(`舞台上暂无直接提及${h.name}的情报，波动更多来自大盘。`);
      pts.push(`${h.name} ${h.pct!=null?f2(h.pct):'—'}${pl!=null?'，'+(pl>=0?'浮盈 ':'浮亏 ')+money(pl).replace(/^[+−]/,''):''}`);
      beat++;
    }
    const M=[...S.clusters].filter(c=>c.sent!=null).sort((a,b2)=>b2.score*Math.abs(b2.sent)-a.score*Math.abs(a.sent))[0]||S.clusters[0]; /* 共同背景：分量×情绪强度最高的簇 */
    if(M){ b.hl([M.id]); for(const h of hs)if(S.tickers[h.code])b.link(M.id,S.tickers[h.code].id,'大盘β'); b.cap(`共同背景：「${clip(M.short,18)}」，影响的是整体风险偏好。`); pts.push(clip('背景：'+M.short,22)); }
    const st=hs.reduce((a,h)=>a+(h.pct||0),0)/Math.max(hs.length,1);
    b.verdict(hs.length?`${S.holdings[0].held?'持仓':'自选'}${st<0?'小幅承压':st>0?'小幅走强':'基本持平'}`:'暂无持仓',clampS(st/3),pts);
  }else if(key==='main'){
    const top=distinct(S.clusters,4), [a,c2,c3]=top;
    b.dim(.3).focus(a.id).hl([a.id]).note(a.id,noteOf(a))
      .cap(`今天舞台上分量最重的是「${clip(a.short,20)}」。`);
    if(c2)b.hl([c2.id]).link(a.id,c2.id,c2.sec===a.sec?'同一扇区':'同期共振').note(c2.id,noteOf(c2)).cap(`其次是「${clip(c2.short,20)}」（${c2.mkName} · ${c2.sec}）。`);
    if(c3)b.hl([c3.id]).link(c2?c2.id:a.id,c3.id,'同期').cap(`第三条线：「${clip(c3.short,20)}」。`);
    b.chart({kind:'bars',series:'indices',anchor:a.id})
      .cap(`指数层面：${S.cnIdx.concat(S.extIdx).filter(i=>i.pct!=null).slice(0,3).map(i=>(i.short||i.label)+' '+f2(i.pct)).join('、')}${bwTxt?'；'+bwTxt:''}。`);
    if(cnMain)b.link(a.id,cnMain.id,'情绪落地');
    b.verdict(`主线：${clip(a.short,14)}`,clampS(avgSent(top.slice(0,3))),top.slice(0,3).map(c=>clip(c.short,22)));
  }else if((key==='why'||key==='stocks')&&S.byId[preset.arg]){
    pointScript(b,S,key,S.byId[preset.arg],preset.arg2&&S.byId[preset.arg2],cnMain,bwTxt);
  }else{
    const all=relevance(S,q), fresh=all.filter(c=>!avoid.has(c.id));
    const rel=(fresh.length?fresh:all).slice(0,3);
    if(!rel.length)rel.push(...S.clusters.filter(c=>!avoid.has(c.id)).slice(0,3));
    if(!rel.length)rel.push(...S.clusters.slice(0,3));
    const [a,c2,c3]=rel;
    b.dim(.3).focus(a.id).hl([a.id]).note(a.id,noteOf(a))
      .cap(`与你的问题最相关的是「${clip(a.short,22)}」。`);
    if(c2)b.hl([c2.id]).link(a.id,c2.id,'同期').cap(`同一窗口里还有「${clip(c2.short,22)}」。`);
    if(c3)b.hl([c3.id]).cap(`以及「${clip(c3.short,24)}」。`);
    b.chart({kind:'bars',series:'indices',anchor:a.id});
    if(cnMain)b.link(a.id,cnMain.id,'市场映射').cap(`${cnMain.label} ${f2(cnMain.pct||0)}${bwTxt?'，'+bwTxt:''}。`);
    b.verdict(`离线检索 · ${rel.length} 簇相关情报`,clampS(avgSent(rel)),rel.map(c=>clip(c.short,22)));
  }
  return b.list;
}

/* ---- 指着问（续演）：「为什么重要」「影响哪些股」——以被点元素为第一主角 ---- */
const hostOf=(S,code)=>S.clusters.find(c=>c.tk.includes(code))||null;
function pointScript(b,S,key,E,E2,cnMain,bwTxt){
  if(E.kind!=='cluster'){ /* 标的 / 指数 / 扇区：分时 + 宿主簇 */
    const code=E.code||E.key, H=E.kind==='ticker'?hostOf(S,E.code):null, nm=E.name||E.label||code;
    b.dim(.3).focus(E.id).note(E.kind==='sector'?null:E.id,E.pct!=null?`当日 ${f2(E.pct)}`:null);
    if(code&&S.chartable.has(code))b.chart({kind:'intraday',code,anchor:E.id});
    b.cap(`${nm}${E.price?' 收 '+E.price:''}${E.pct!=null?'，当日 '+f2(E.pct):''}。`);
    if(H)b.hl([H.id]).link(H.id,E.id,'直接关联').cap(`直接关联的情报：「${clip(H.short,20)}」，${sentWord(H.sent)}。`);
    else if(cnMain&&E.id!==cnMain.id)b.link(E.id,cnMain.id,'同期').cap(`${cnMain.label} ${f2(cnMain.pct||0)}${bwTxt?'，'+bwTxt:''}。`);
    if(E2)b.link(E.id,E2.id,'传导');
    b.verdict(`${clip(nm,8)}${E.pct!=null?' '+f2(E.pct):''}`,clampS((E.pct||0)/3),
      [E.pct!=null?`当日 ${f2(E.pct)}`:'行情未取到',H?clip('关联：'+H.short,22):'暂无直接关联情报',E2?clip('下游：'+(E2.short||E2.name||E2.label||''),22):null]);
    return;
  }
  const C=E;
  if(key==='why'){
    const nodes=C.chainNodes.slice(0,3);
    const peer=S.clusters.find(c=>c!==C&&c.sec===C.sec&&simT(c.title,C.title)<.3);
    const T=C.tk.map(k=>S.tickers[k]).find(Boolean);
    b.dim(.3).focus(C.id).hl([C.id]).note(C.id,noteOf(C))
      .cap(`「${clip(C.short,16)}」：${C.n} 条报道、${C.srcs.length} 个来源，重要度 ${C.impMax}/5。`);
    if(nodes.length)b.note(C.id,clip('传导：'+nodes.join(' → '),26)).cap(`服务端标注的传导路径：${nodes.join(' → ')}。`);
    if(peer)b.hl([peer.id]).link(C.id,peer.id,'同一扇区').cap(`同在「${C.sec}」扇区：「${clip(peer.short,18)}」。`);
    if(E2)b.link(C.id,E2.id,'传导').cap(`箭头指向「${clip(E2.short||E2.name||E2.label||'',16)}」：同期线索，不断言因果。`);
    if(T)b.link(C.id,T.id,'直接关联').note(T.id,T.pct!=null?`当日 ${f2(T.pct)}`:'关联标的');
    else if(cnMain&&!E2)b.link(C.id,cnMain.id,'情绪落地').cap(`${cnMain.label} ${f2(cnMain.pct||0)}${bwTxt?'，'+bwTxt:''}。`);
    b.verdict(`${clip(C.short,9)}：重要度 ${C.impMax}/5`,clampS(C.sent||0),
      [`${C.n} 条报道 · ${C.srcs.length} 个来源 · ${sentWord(C.sent)}`,nodes.length?clip('传导：'+nodes.join('→'),22):null,
        T?`${T.name} ${T.pct!=null?f2(T.pct):''}`.trim():peer?clip('同扇区：'+peer.short,22):null]);
  }else{
    const Ts=C.tk.map(k=>S.tickers[k]).filter(Boolean).slice(0,3);
    b.dim(.3).focus(C.id).hl([C.id]);
    if(Ts.length){
      b.cap(`「${clip(C.short,16)}」在舞台上直接关联 ${Ts.length} 只标的。`);
      for(const T of Ts)b.link(C.id,T.id,T.pct!=null?f2(T.pct):'关联').note(T.id,T.pct!=null?`当日 ${f2(T.pct)}`:(T.held?'持仓':'关联标的'));
      const ch=Ts.find(T=>S.chartable.has(T.code));
      if(ch)b.chart({kind:'intraday',code:ch.code,anchor:ch.id});
      b.cap(Ts.map(T=>T.name+(T.pct!=null?' '+f2(T.pct):'')).join('、')+'。');
    }else{
      b.cap(`「${clip(C.short,16)}」暂无直接点名的标的节点。`);
      const hs=S.holdings.slice(0,2);
      for(const h of hs)b.link(C.id,h.id,'间接·大盘β');
      if(hs.length)b.cap(`对照你的${hs[0].held?'持仓':'自选'}：${hs.map(h=>h.name+(h.pct!=null?' '+f2(h.pct):'')).join('、')}。`);
      else if(cnMain)b.link(C.id,cnMain.id,'情绪落地').cap(`${cnMain.label} ${f2(cnMain.pct||0)}。`);
    }
    const av=Ts.filter(T=>T.pct!=null), m=av.length?av.reduce((a,T)=>a+T.pct,0)/av.length:0;
    b.verdict(Ts.length?`${clip(C.short,8)}：关联 ${Ts.length} 只`:`${clip(C.short,8)}：无直接点名标的`,clampS(av.length?m/3:(C.sent||0)),
      Ts.length?Ts.map(T=>`${T.name} ${T.pct!=null?f2(T.pct):'—'}`):[`${C.n} 条报道 · ${sentWord(C.sent)}`,'暂无直接点名标的']);
  }
}

/* 指着问 / 推荐追问共用的问句模板（同一元素同一意图 → 同一句，便于去重） */
export function pointQ(intent,t1,t2){
  if(t2)return intent==='stocks'?`「${clip(t1,9)}」这条链影响哪些股？`:`为什么「${clip(t1,6)}」会传导到「${clip(t2,6)}」？`;
  return intent==='stocks'?`「${clip(t1,9)}」影响哪些股？`:`「${clip(t1,9)}」为什么重要？`;
}
/* ---- 推荐追问（确定性）：本幕点亮的簇 → 「为什么重要 / 影响哪些股」+ 持仓 / 行业 / 主线兜底；已问过的跳过 ---- */
export function offlineFollowups(S,lit,asked){
  const seen=new Set(asked||[]), out=[];
  const push=f=>{ if(f&&out.length<3&&!seen.has(f.q)&&!out.some(o=>o.q===f.q))out.push(f); };
  const cs=(lit||[]).map(id=>S.byId[id]).filter(e=>e&&e.kind==='cluster');
  const why=cs.map(c=>({q:pointQ('why',c.short),key:'why',arg:c.id})).find(f=>!seen.has(f.q));
  push(why);
  const sc=[...cs.filter(c=>c.tk.some(k=>S.tickers[k])),...cs].map(c=>({q:pointQ('stocks',c.short),key:'stocks',arg:c.id})).find(f=>!seen.has(f.q));
  push(sc);
  if(S.holdings.length)push({q:`我的${S.holdings[0].held?'持仓':'自选'}受什么影响？`,key:'mine'});
  const br=S.breadth;
  if(br&&br.inds.length){ const x=br.inds[br.inds.length-1]; if(x.mean<0)push({q:`${clip(x.name,6)}为什么领跌？`,key:'sector',arg:x.name}); }
  push({q:'今天的主线是什么？',key:'main'});
  return out;
}
