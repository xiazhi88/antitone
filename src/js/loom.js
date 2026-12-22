/* ================= 叙事织机 STORY LOOM —— 替换原「时间河」图层 =================
   72h 新闻织成叙事线：线宽 = 滚动热度，颜色 = 情绪（红利好/绿利空），纤维流速 = 动量，虚线萌芽 / 灰色退潮；
   时间轴按信息密度伸缩；三档语义缩放（织锦 / 叙事 / 字幕）；点结点就地展开卡片；R 回放 72h。
   移植自 prototypes/loom/main.js。主程序经 initLoom(deps) 注入依赖（不 import app.js，避免循环依赖）：
     数据：readRange（本机 store 72h）、memNews（内存 state.news）、fetchRange（服务端缺口补拉）、signals（state.sig）
     行情：httpText + symOf（腾讯 5 日分时 → 价格尾迹）、nameOf / pctOf
     联动：showDetail（左栏 renderFocus）、openUrl、radial（右键径向菜单）、quality（qualTier）、lowMotion
   渲染由主程序 frame() 驱动：图层可见（含淡入淡出期）才调用 LOOM.frame；窗口隐藏时跳过 WebGL。 */
import {LANES,MOTIFS,BJ,widthOf as WOF,fmtT,fmtD,fmtW,bjDay0,cleanTitle,mergeRows,prepNews,buildStories,buildThreads,
  buildTimeWarp,layout,buildPriceTrail,pickTrail,trailWants,parseDayQuery} from './loom-data.js';
import {LoomGL,ribbonGeometry,pointGeometry} from './loom-gl.js';

const WIN_H=72;                 /* 时间窗：小时 */
const REPLAY_S=18;              /* 回放时长：秒 */
const STALE_MS=90e3;            /* 数据超过 90s 重新装线 */
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const lerp=(a,b,t)=>a+(b-a)*t;
const fract=v=>v-Math.floor(v);
const F_SANS='"PingFang SC","Hiragino Sans GB",system-ui,sans-serif';
const F_NUM='"IBM Plex Mono",ui-monospace,monospace';
const COL={tx:'#E9EFF8',tx2:'#9AA9C0',tx3:'#66768F',tx4:'#46536B',cy:'#7FD8FF',gold:'#D9B36C',red:'#F2606B',green:'#3ED3A3',amber:'#D9A05B'};
const fmtPct=p=>(p>0?'+':p<0?'−':'±')+Math.abs(p).toFixed(2)+'%';
const cls=p=>p>0.001?'up':p<-0.001?'dn':'flat';
const sentTxt=s=>(s>0?'+':s<0?'−':'')+Math.abs(s).toFixed(2);
const sentCss=s=>Math.abs(s)<0.05?'#7F95B8':(s>0?'var(--red)':'var(--green)');
function sentHex(s){
  const a=clamp((Math.abs(s)-0.04)/0.5,0,1);
  const n=[0x8F,0xA3,0xC2],t=s>0?[0xF2,0x60,0x6B]:[0x3E,0xD3,0xA3];
  return 'rgb('+n.map((v,i)=>Math.round(v+(t[i]-v)*a)).join(',')+')';
}
const rectsHit=(rs,r)=>{for(const q of rs)if(r.x<q.x+q.w&&r.x+r.w>q.x&&r.y<q.y+q.h&&r.y+r.h>q.y)return true;return false;};

export function initLoom(X){
  const $=id=>document.getElementById(id);
  const root=$('loom'), glCv=$('loomGL'), ov=$('loomOv'), ctx=ov.getContext('2d');
  const card=$('lmCard'), hud=$('loomHud');
  const esc=X.esc;
  const low=()=>!!X.lowMotion();

  /* ───────── 状态 */
  let gl=null, shown=false, M=null, D=null, warp=null, L=null, threads=[];
  let W=0,H=0,Wp=0,Hp=0, PL=118,PR=34,PT=74,PB=100, LX=54, DPR=1;
  let nodes=[], trails=new Map(), HMAX=1, byNewsId=new Map(), XS=new Float64Array(0);
  let loading=null, builtAt=0, meta={}, extraRows=[], seriesCache=new Map(), gapTried=new Set();
  let keep=null, openAt=0, needBuild=false, sizeKey='', rzKey='', rzT=0;
  /* 相机：sx = PL + wx*k + tx ; sy = PT + wy*ky + ty ; ky = k^0.72 */
  const cam={k:1,tx:0,ty:0}, tgt={k:1,tx:0,ty:0};
  let vel={x:0,y:0}, inertia=null, anim=null;
  const KY=k=>Math.pow(k,0.72);
  const offK=()=>Math.pow(cam.k,0.3);
  const sx=x=>PL+x*cam.k+cam.tx;
  const sy=y=>PT+y*KY(cam.k)+cam.ty;
  const wxOf=s=>(s-PL-cam.tx)/cam.k;
  let drag=null, hover=null, hoverNode=null, sel=null, pin=null, dirty=true;
  let mouse={x:-1,y:-1};
  const perf={gl:0,ov:0,n:0,ng:0,no:0,t0:performance.now()};
  let replay=null, nowX=1e9, intro=null, introDone=false, lastT=0, lastOv=0, qApplied=-1;

  /* ───────── 数据：本机 store 72h ∪ 内存 ∪ 服务端缺口 */
  async function load(reason){
    if(loading)return loading;
    loading=(async()=>{
      const t1=Date.now(), t0=t1-WIN_H*3600e3, tA=performance.now();
      let store=null;
      try{ store=await X.readRange(t0,t1); }catch(e){ store=null; }
      const mem=X.memNews()||[];
      const rows=mergeRows((store||[]).concat(extraRows),mem);
      const m0={store:store?store.length:null,mem:mem.length,rows:rows.length,readMs:Math.round(performance.now()-tA),T0:t0,T1:t1,gapAdd:meta.gapAdd||0,openMs:meta.openMs};
      await new Promise(r=>setTimeout(r,0));
      model(rows,t0,t1,m0);
      builtAt=Date.now();
      /* 可见时同步重排：model→build 之间不留帧，避免静默刷新时闪一帧「装线中」骨架 */
      if(gl&&shown)build(); else requestBuild();
      if(openAt){ meta.openT0=openAt; openAt=0; }
      if(!introDone&&!low()){ intro={t0:performance.now()+120,dur:1700}; nowX=-1; }
      introDone=true;
      loadSeries();
      if(reason!=='gap')fillGaps(rows,t0,t1);
    })().catch(e=>{ console.warn('[loom] load',e); meta.err=String(e&&e.message||e); }).finally(()=>{ loading=null; dirty=true; });
    return loading;
  }
  function model(rows,t0,t1,m0){
    const tB=performance.now();
    const P=prepNews(rows,t0,t1);
    const tickers={};
    for(const n of P.news)for(const t of (n._raw.tickers||[])){ const c=String(t.code); if(!tickers[c])tickers[c]={name:X.nameOf(t)||c,q:null}; }
    for(const c in tickers){ const p=X.pctOf(c); if(p!=null)tickers[c].q={pct:p}; }
    const S={};
    for(const [c,v] of seriesCache)if(v&&v.pts&&v.pts.length){ S[c]=v.pts; if(v.name&&tickers[c])tickers[c].name=v.name; if(v.pct!=null)(tickers[c]||(tickers[c]={name:v.name||c}), tickers[c].q={pct:v.pct}); }
    D={meta:{winStart:t0,winEnd:t1},news:P.news,stories:buildStories(P.news),signals:X.signals()||[],series:S,tickers};
    M=buildThreads(D);
    warp=buildTimeWarp(M.news,t0,t1);
    threads=M.threads;
    threads.forEach((t,i)=>{t.idx=Math.min(i,399);});
    M.cohorts.forEach((c,i)=>{c.idx=400+Math.min(i,110);});
    meta=Object.assign(m0||{},{news:P.news.length,dup:P.dupN,dropped:P.dropped,stale:P.stale,buildMs:Math.round(performance.now()-tB)});
    /* 增量重装（缺口补拉 / 过期刷新）：记住选中结点与聚焦线，几何重建后按 id 复原 */
    keep={sel:sel?sel.n.id:null,pin:pin?pin.id:null};
    sel=null; pin=null; hover=null; hoverNode=null; card.hidden=true; card._lead=null;
    /* 新线在 build() 布局前没有 y：旧布局必须同时作废，否则 pick/绘制按旧 L 访问新线 th.y[c] 崩溃
       （缺口补拉 / 5 分钟静默刷新后鼠标一动即报 undefined is not an object） */
    L=null;
  }
  /* 价格尾迹：主线最常提及的票 / 指数叙事的指数 → 腾讯 5 日分时（A股/港股；美股无多日分时，诚实缺席） */
  async function loadSeries(){
    if(!M)return;
    const want=new Set();
    threads.slice(0,40).forEach(t=>trailWants(t).forEach(c=>want.add(c)));   /* layout 前 main 未定：按得分前 40 */
    const todo=[...want].filter(c=>{ const v=seriesCache.get(c); return !v||Date.now()-v.at>10*60e3; }).slice(0,18);
    if(!todo.length)return;
    let i=0;
    const worker=async()=>{ while(i<todo.length){ const c=todo[i++]; seriesCache.set(c,await fetchSeries(c).catch(()=>({at:Date.now(),pts:[]}))); } };
    await Promise.all([worker(),worker(),worker(),worker()]);
    if(!M)return;
    let got=0;
    for(const c of want){ const v=seriesCache.get(c); if(v&&v.pts.length){ D.series[c]=v.pts; got++; if(v.name)(D.tickers[c]||(D.tickers[c]={})).name=v.name; if(v.pct!=null)(D.tickers[c]||(D.tickers[c]={})).q={pct:v.pct}; } }
    if(!got)return;
    threads.forEach(t=>pickTrail(t,D));
    if(L)buildGeo();
  }
  async function fetchSeries(code){
    const sym=/^(sh|sz|bj|hk)/i.test(code)?code:X.symOf(code);
    const out={at:Date.now(),pts:[],name:null,pct:null};
    if(!/^(sh|sz|bj|hk)/.test(sym))return out;
    const txt=await X.httpText('https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+sym);
    const d=typeof txt==='string'?JSON.parse(txt):txt;
    out.pts=parseDayQuery(d,sym,5);
    const q=d&&d.data&&d.data[sym]&&d.data[sym].qt&&d.data[sym].qt[sym];
    if(q){ out.name=q[1]||null; const p=parseFloat(q[32]); out.pct=isFinite(p)?p:null; }
    return out;
  }
  /* 缺口补拉：本机 store 在窗口内 ≥2h 无任何条目（应用未运行）→ /v1/news 分页补（限 3 段、每段 4 页） */
  async function fillGaps(rows,t0,t1){
    if(!X.fetchRange)return;
    const ts=rows.map(r=>r.time).filter(t=>t>=t0&&t<=t1).sort((a,b)=>a-b);
    const gaps=[]; let prev=t0;
    for(const t of ts.concat([t1])){ if(t-prev>=2*3600e3)gaps.push([prev,t]); prev=t; }
    const todo=gaps.filter(g=>!gapTried.has(Math.round(g[0]/600e3))).slice(0,3);
    if(!todo.length)return;
    let add=0;
    for(const [a,b] of todo){
      gapTried.add(Math.round(a/600e3));
      try{ const got=await X.fetchRange(a,b); if(got&&got.length){ extraRows.push(...got); add+=got.length; } }catch(e){}
    }
    meta.gapAdd=(meta.gapAdd||0)+add; meta.gaps=todo.length;
    if(add>=10&&shown)load('gap');
    else dirty=true;
  }

  /* ───────── 画幅 / 几何 */
  function measure(){
    /* 画幅 = 舞台内边距盒（clientWidth，不含 1px 边框）：与主程序 frame 传入的 w/h 同口径，否则每帧误判尺寸变化而反复重排 */
    const r0=X.stage.getBoundingClientRect(), st={left:r0.left+X.stage.clientLeft,top:r0.top+X.stage.clientTop};
    W=X.stage.clientWidth; H=X.stage.clientHeight; st.bottom=st.top+H;
    const dock=document.getElementById('layerDock');
    const dr=dock&&dock.offsetParent?dock.getBoundingClientRect():null;
    LX=dr?Math.round(dr.right-st.left+12):54;
    PL=LX+72;
    PR=34; PT=hud?Math.round(hud.getBoundingClientRect().bottom-st.top+36):80;
    if(PT<40||PT>140)PT=74;
    /* 底部让出副驾输入条（z30 常驻）：轴线 + 刻度 + 日期 ≈ 40px 置于其上 */
    const bar=document.getElementById('coBar');
    const br=bar&&bar.offsetParent?bar.getBoundingClientRect():null;
    PB=br&&br.top>st.top?Math.round(st.bottom-br.top+46):100;
    PB=clamp(PB,56,150);
    Wp=Math.max(120,W-PL-PR); Hp=Math.max(120,H-PT-PB);
  }
  function applyQuality(){
    const q=X.quality()|0;
    if(q===qApplied||!gl)return;
    qApplied=q;
    gl.setBloom(q<2);   /* Q0 满 DPR + bloom；Q1 降 DPR 保 bloom；Q2 关 bloom、纤维静止 */
    if(gl.setDpr(q===0?2:q===1?1.25:1))gl.uniforms.uClip.value.set((PB-3)*gl.dpr,(H-PT+22)*gl.dpr);
  }
  function build(){
    if(!gl||!M)return;
    measure();
    ov.width=Math.round(W*DPR); ov.height=Math.round(H*DPR);
    gl.resize(W,H);
    gl.uniforms.uClip.value.set((PB-3)*gl.dpr,(H-PT+22)*gl.dpr);
    const nMain=clamp(Math.round(Wp/26),16,40);
    L=layout(M,warp,Wp,Hp,{main:nMain});
    HMAX=L.HM;
    buildGeo();
    clampCam(cam); clampCam(tgt);
    sizeKey=W+'x'+H;
    if(meta.openT0){ meta.openMs=Math.round(performance.now()-meta.openT0); meta.openT0=0; } /* 打开 → 首帧织好（读盘 + 构建 + 布局） */
    dirty=true;
  }
  function requestBuild(){ needBuild=true; }
  function buildGeo(){
    const mains=threads.filter(t=>t.main);
    const NC=L.NC, cx=c=>c/(NC-1)*Wp;
    const strips=[];
    const widthOf=(h,main)=>WOF(h,HMAX,main);
    /* 背景纱先画，主线后画 */
    for(const th of [...threads].reverse()){
      const pts=[];
      const tail=Math.max(1,th.c1-Math.ceil(th.x1/Wp*(NC-1)));
      const cLast=th.x1/Wp*(NC-1);
      let reachedPeak=false;
      for(let c=th.c0;c<=th.c1;c++){
        const h=th.heat[c],r=h/(th.peak||1);
        if(r>0.3)reachedPeak=true;
        const ebb=c>cLast?clamp((c-cLast)/tail,0,1):0;
        const taper=Math.min(1,(c-th.c0)/5,(th.c1-c)/4+0.15);
        pts.push({x:cx(c),y:th.y[c],w:widthOf(h,th.main)*(1-ebb*0.4)*(0.35+0.65*taper),s:th.sentC[c],m:Math.max(0,th.mom[c]),
          glow:th.main?clamp((r-0.7)/0.3,0,1):0,ebb,sprout:th.main&&!reachedPeak&&r<0.07?1:0,a:Math.min(1,taper*1.4)});
      }
      strips.push({id:th.idx,kind:th.main?0:1,seed:(th.idx*0.137)%1,alpha:1,pts});
    }
    /* 同类事件：每家公司一根短纤维（事件点起、向右拖出 ~2h 余迹），整组平行排布成「公告雨」 */
    for(const c of M.cohorts){
      for(const n of c.items){
        const a=n._x-2,b=Math.min(Wp,warp.u(n.t+2.2*3600e3)*Wp+6);
        const pts=[];for(let i=0;i<=6;i++)pts.push({x:lerp(a,b,i/6),y:n._y,w:0.9,s:c.sent,a:i===0?0.2:1-i/6});
        strips.push({id:c.idx,kind:2,seed:0,alpha:1,pts});
      }
    }
    /* 价格尾迹：贴在线下方固定像素处的发丝 */
    trails=new Map();
    for(const th of mains){
      const tr=buildPriceTrail(th,D,t=>warp.u(t)*Wp,M.T0,M.T1);
      if(!tr)continue;
      trails.set(th,tr);
      const off=5+widthOf(th.peak,true)*0.5, amp=6;
      tr.off=off; tr.amp=amp;
      let seg=[];
      const flush=()=>{ if(seg.length>1)strips.push({id:th.idx,kind:3,seed:0,alpha:1,pts:seg}); seg=[]; };
      const ySm=x=>{const f=clamp(x/Wp*(L.NC-1),0,L.NC-1),c=Math.floor(f),d=f-c;return th.yS[c]*(1-d)+th.yS[Math.min(L.NC-1,c+1)]*d;};
      for(const p of tr.pts){
        if(p.brk)flush();
        p.base=ySm(p.x);
        p.o=off-(p.pct/tr.mx)*amp;
        seg.push({x:p.x,y:p.base,o:p.o,w:0.85,s:clamp(p.pct/tr.mx*1.4,-1,1)});
      }
      flush();
    }
    gl.setRibbons(ribbonGeometry(strips));
    nodes=[];
    for(const th of threads)for(const n of th.items)nodes.push({n,th,x:n._x,y:n._y,imp:n.imp,sent:n.sent,kind:th.main?0:1,ann:/巨潮|证监会|交易所/.test(n.src),id:th.idx});
    for(const c of M.cohorts)for(const n of c.items)nodes.push({n,co:c,x:n._x,y:n._y,imp:n.imp,sent:n.sent,kind:3,ann:/巨潮/.test(n.src),id:c.idx});
    for(const n of M.dust)nodes.push({n,x:n._x,y:n._y,imp:n.imp,sent:n.sent,kind:2,ann:false,id:511});
    nodes.forEach((o,i)=>{o.idx=i;});
    gl.setPoints(pointGeometry(nodes));
    byNewsId=new Map(nodes.map(o=>[o.n.id,o]));
    XS=Float64Array.from(nodes.map(o=>o.x)).sort();
    gl.uniforms.uSel.value=-1;
    updateHighlight();
    renderCounts();
    dirty=true;
    if(keep){
      const k0=keep; keep=null;
      if(k0.pin){ const th=threads.find(t=>t.id===k0.pin); if(th){ pin=th; updateHighlight(); } }
      if(k0.sel){ const o=byNewsId.get(k0.sel); if(o)openCard(o,true); }
    }
  }

  /* ───────── 相机 */
  function clampCam(c){
    c.k=clamp(c.k,1,48);
    const ky=KY(c.k);
    c.tx=clamp(c.tx,Wp-Wp*c.k,0);
    c.ty=clamp(c.ty,Hp-Hp*ky,0);
  }
  const level=()=>cam.k<1.9?0:cam.k<5?1:2;
  function zoomAt(mx,my,k2){
    k2=clamp(k2,1,48);
    const wx=(mx-PL-tgt.tx)/tgt.k,wy=(my-PT-tgt.ty)/KY(tgt.k);
    tgt.k=k2;tgt.tx=mx-PL-wx*k2;tgt.ty=my-PT-wy*KY(k2);
    clampCam(tgt);
  }
  function animTo(to,dur){
    if(low()){ Object.assign(tgt,to); clampCam(tgt); Object.assign(cam,tgt); dirty=true; return; }
    anim={from:{...cam},to:{...to},t0:performance.now(),dur:dur||900};
    clampCam(anim.to);
  }
  function zoomAnim(k2,mx,my){ const save={...tgt}; zoomAt(mx,my,k2); const to={...tgt}; Object.assign(tgt,save); animTo(to,700); }
  function viewFor(x0,x1,yc){
    const k=clamp(Wp/Math.max(20,x1-x0)*0.86,1,48);
    const c={k,tx:Wp*0.07-x0*k,ty:Hp/2-yc*KY(k)};
    clampCam(c); return c;
  }
  function home(){ closeCard(); pin=null; updateHighlight(); renderReadout(); animTo({k:1,tx:0,ty:0}); }
  function focusThread(th){
    pin=th; updateHighlight(); if(!hover)renderReadout();
    const c0=th.c0/(L.NC-1)*Wp;
    /* 长线：聚焦到热度峰值前后 ±9h；短线：整条 */
    if(th.t1-th.t0>30*3600e3){
      const tp=L.colT[th.peakC];
      const a=warp.u(Math.max(M.T0,tp-9*3600e3))*Wp,b=warp.u(Math.min(M.T1,tp+9*3600e3))*Wp;
      animTo(viewFor(a,b,th.y[th.peakC]));
    }else animTo(viewFor(Math.max(0,th.x0-12),Math.min(Wp,Math.max(th.x1+12,c0+60)),th.baseY));
  }

  /* ───────── 交互（只在织机画布上；雷达 state.tview 不受影响） */
  const local=e=>{ const r=glCv.getBoundingClientRect(); return {x:e.clientX-r.left,y:e.clientY-r.top}; };
  glCv.addEventListener('wheel',e=>{
    e.preventDefault();
    if(replay||!L)return;
    anim=null;
    const p=local(e);
    if(Math.abs(e.deltaX)>Math.abs(e.deltaY)&&!e.ctrlKey){ tgt.tx-=e.deltaX; clampCam(tgt); return; }
    const f=Math.exp(-e.deltaY*(e.ctrlKey?0.012:0.0022));
    zoomAt(p.x,p.y,tgt.k*f);
  },{passive:false});
  glCv.addEventListener('pointerdown',e=>{
    if(e.button!==0||!L)return;
    const p=local(e);
    drag={x:p.x,y:p.y,tx:tgt.tx,ty:tgt.ty,moved:0,lx:p.x,ly:p.y};
    vel={x:0,y:0}; anim=null; inertia=null;
    try{ glCv.setPointerCapture(e.pointerId); }catch(_){}
  });
  glCv.addEventListener('pointermove',e=>{
    const p=local(e);
    mouse=p;
    if(drag){
      const dx=p.x-drag.x,dy=p.y-drag.y;
      drag.moved=Math.max(drag.moved,Math.hypot(dx,dy));
      if(drag.moved>3&&!replay){
        root.classList.add('drag');
        tgt.tx=drag.tx+dx;tgt.ty=drag.ty+dy;clampCam(tgt);
        cam.tx=tgt.tx;cam.ty=tgt.ty;clampCam(cam);
        vel={x:p.x-drag.lx,y:p.y-drag.ly};
        drag.lx=p.x;drag.ly=p.y;dirty=true;
      }
      return;
    }
    pick();
  });
  glCv.addEventListener('pointerup',e=>{
    root.classList.remove('drag');
    if(drag&&drag.moved<=3)click();
    else if(drag&&!low())inertia={x:vel.x,y:vel.y};
    drag=null;
  });
  glCv.addEventListener('pointerleave',()=>{ if(drag)return; mouse={x:-1,y:-1}; setHover(null,null); });
  glCv.addEventListener('dblclick',e=>{
    if(!L)return;
    const p=local(e);
    if(hover)focusThread(hover); else zoomAnim(tgt.k*2.4,p.x,p.y);
  });
  glCv.addEventListener('contextmenu',e=>{ e.preventDefault(); X.radial(e); });
  window.addEventListener('keydown',e=>{
    if(!shown||e.metaKey||e.ctrlKey||e.altKey)return;
    const t=e.target, tag=t&&t.tagName;
    if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT'||(t&&t.isContentEditable))return;
    if(e.key==='0'){ e.preventDefault(); home(); }
    else if(e.key==='r'||e.key==='R'){ e.preventDefault(); replay?stopReplay():startReplay(); }
  });
  $('lmHome').onclick=home;
  $('lmReplay').onclick=()=>(replay?stopReplay():startReplay());

  /* 命中测试：结点优先，其次线 */
  function pick(){
    if(!L||mouse.x<PL-4||mouse.y<PT-10||mouse.y>H-PB+6){ setHover(null,null); return; }
    const lv=level(),pk=Math.pow(cam.k,0.42);
    let best=null,bd=1e9;
    for(const o of nodes){
      if(o.kind===2&&lv<1)continue;
      if((replay||intro)&&o.x>nowX)continue;
      const dx=sx(o.x)-mouse.x;if(dx>14||dx<-14)continue;
      const dy=sy(o.y)-mouse.y;if(dy>14||dy<-14)continue;
      const r=(0.5+o.imp*o.imp*0.09)*pk;
      const d=Math.hypot(dx,dy)-(o.kind===0?r+2:0);
      const pri=d+(o.kind===0?0:o.kind===1?3:5);
      if(d<7&&pri<bd){bd=pri;best=o;}
    }
    let th=best&&best.th?best.th:null;
    if(!best){
      const wx=wxOf(mouse.x);
      if(wx>=0&&wx<=Wp){
        const c=Math.round(clamp(wx/Wp*(L.NC-1),0,L.NC-1));
        let dmin=1e9;
        for(const t of threads){
          if(!t.y||c<t.c0||c>t.c1)continue;
          const d=Math.abs(sy(t.y[c])-mouse.y);
          const half=(t.main?WOF(t.heat[c],HMAX,true):1.5)*(t.main?Math.pow(cam.k,0.3):1)/2;
          const tol=half+(t.main?5:2.5);
          const dd=d-half+(t.main?0:4);
          if(d<tol&&dd<dmin){dmin=dd;th=t;}
        }
      }
    }
    setHover(th,best);
  }
  function setHover(th,node){
    const changed=th!==hover||node!==hoverNode;
    hover=th;hoverNode=node;
    root.classList.toggle('hot',!!(th||node));
    if(changed){updateHighlight();renderReadout();dirty=true;}
  }
  function updateHighlight(){
    if(!gl)return;
    const m=new Map();
    const focus=hover||pin||(sel&&sel.th)||null;
    if(focus){ m.set(focus.idx,1); (focus.links||[]).forEach(l=>{ const o=threads[l.j]; if(o&&!m.has(o.idx))m.set(o.idx,0.55); }); }
    else if(hoverNode&&hoverNode.co)m.set(hoverNode.co.idx,1);
    gl.setHighlight(m);
  }
  function click(){
    if(hoverNode)openCard(hoverNode);
    else if(hover){ closeCard(); focusThread(hover); }
    else{ closeCard(); if(pin){ pin=null; updateHighlight(); renderReadout(); dirty=true; } }
  }

  /* ───────── HUD */
  function renderReadout(){
    const th=hover||pin;
    const box=$('lmHover');
    hud.classList.toggle('hovering',!!th);
    if(!th){ box.hidden=true; $('lmIdle').hidden=false; return; }
    $('lmIdle').hidden=true; box.hidden=false;
    const kind=th.kind==='motif'?(th.stories.size?'母题 · '+th.stories.size+' story':'母题'):'STORY';
    const tks=th.tk.filter(c=>th.tc[c]>=Math.max(1,Math.min(3,th.n*0.04))&&D.tickers[c]&&D.tickers[c].q&&D.tickers[c].q.pct!=null).slice(0,3)
      .map(c=>'<span class="tk">'+esc(D.tickers[c].name||c)+'<b class="'+cls(D.tickers[c].q.pct)+'">'+fmtPct(D.tickers[c].q.pct)+'</b></span>').join('');
    const s=th.sent,w=Math.min(50,Math.abs(s)*50);
    box.innerHTML='<i class="dot" style="color:'+sentCss(s)+'"></i><span class="ttl">'+esc(th.title)+'</span><span class="kind">'+kind+'</span>'+
      '<span class="m"><b>'+th.n+'</b>条</span>'+
      '<span class="m">情绪 <span class="sbar"><i style="left:'+(s>=0?50:50-w)+'%;width:'+w+'%;background:'+sentCss(s)+'"></i><i style="left:50%;width:1px;background:var(--tx4)"></i></span><b style="color:'+sentCss(s)+'">'+sentTxt(s)+'</b></span>'+
      '<span class="m">重大 <b>'+th.major+'</b></span><span class="m">来源 <b>'+th.srcs.size+'</b></span>'+(tks?'<span class="m">'+tks+'</span>':'');
  }
  function renderCounts(){
    if(!M||meta.news==null)return;
    const mains=threads.filter(t=>t.main).length;
    const src=meta.store!=null?'本机 72h '+meta.store.toLocaleString()+' 条':'内存 '+meta.mem.toLocaleString()+' 条';
    $('lmCounts').innerHTML='主线 <b>'+mains+'</b> · 背景纱 <b>'+(threads.length-mains)+'</b> · 同类事件 <b>'+M.cohorts.length+'</b> · 星尘 <b>'+M.dust.length.toLocaleString()+'</b>';
    $('lmSrc').innerHTML=src+(meta.gapAdd?' + 补拉 '+meta.gapAdd:'')+' → 入织 <b>'+meta.news.toLocaleString()+'</b> 条'+
      (meta.stale?' · 剔除旧闻 '+meta.stale:'')+(meta.dup?' · 合并转载 '+meta.dup:'');
    $('lmSrc').title='数据：本机 store（'+(meta.store==null?'不可用':meta.store+' 行')+'）∪ 内存 '+meta.mem+' 条'+(meta.gapAdd?' ∪ 服务端补拉 '+meta.gapAdd+' 条':'')+
      '；低相关/低价值源过滤 '+(meta.dropped||0)+'；读 '+meta.readMs+'ms · 构建 '+meta.buildMs+'ms';
  }

  /* ───────── 就地详情卡 */
  function openCard(o,quiet){
    sel=o; gl.uniforms.uSel.value=o.idx; updateHighlight();
    const n=o.n;
    const imp='<span class="imp '+(n.imp>=4?'major':'')+'">'+[1,2,3,4,5].map(i=>'<i class="'+(i<=n.imp?'on':'')+'"></i>').join('')+'</span>';
    const sent=n.sent==null?'<span style="color:var(--tx4)">情绪 未标注</span>':'<span style="color:'+sentCss(n.sent)+'">情绪 '+sentTxt(n.sent)+'</span>';
    const tks=n.tk.map(c=>{
      const tk=D.tickers[c],q=tk&&tk.q;
      return '<span class="chip">'+esc(tk&&tk.name||c)+(tk&&tk.name&&tk.name!==c?'<s>'+esc(c)+'</s>':'')+(q&&q.pct!=null?'<b class="'+cls(q.pct)+'">'+fmtPct(q.pct)+'</b>':'')+'</span>';
    }).join('');
    const ch=(n.ch||[]).map(h=>'<div class="hop"><div class="h1"><span>'+esc(h.n||'')+'</span><span class="ar '+(h.d>0?'up':h.d<0?'dn':'flat')+'">'+(h.d>0?'↑':h.d<0?'↓':'→')+'</span><span class="cf">'+esc(h.k||'')+' · 置信 '+Math.round((h.c||0)*100)+'%</span></div>'+(h.e?'<div class="h2">'+esc(h.e)+'</div>':'')+'</div>').join('');
    const g=n._sig;
    const sig=g?'<div class="sec">信号验证</div><div class="sig"><span class="g '+(g.ok>0?'ok':g.ok<0?'no':'eq')+'">'+(g.ok>0?'✓':g.ok<0?'✗':'–')+'</span>'+
      '<span>'+(g.dir>0?'判利好':'判利空')+' '+esc((D.tickers[g.code]||{}).name||g.code)+' · '+g.basis+' <b class="num '+cls(g.chg)+'">'+fmtPct(g.chg)+'</b>'+(g.ok>0?' · 市场认了':g.ok<0?' · 市场没认':' · 无波动')+'</span></div>':'';
    const owner=o.th?'<span class="tag '+(o.th.kind==='motif'?'m':'s')+'">'+(o.th.kind==='motif'?'母题':'STORY')+'</span><span class="th">所属 <b>'+esc(o.th.title)+'</b>'+(o.th.kind==='motif'?(n._att?' · 关键实体归并':' · 服务端 story 并入'):'')+'</span>'
      :o.co?'<span class="tag a">同类事件</span><span class="th">'+esc(o.co.label)+' · 非叙事</span>':'<span class="tag a">星尘</span><span class="th">未成线的独立快讯</span>';
    /* 快讯常见格式「【标题】正文」：标题作 h3，正文作摘要 */
    const mm=n.title.match(/^【([^】]{4,})】\s*(.*)$/);
    let title=mm?mm[1]:n.title,body=mm?mm[2]:'';
    if(!mm&&title.length>64){ const cut=title.search(/[，。；]/); if(cut>12&&cut<60){ body=title.slice(cut+1); title=title.slice(0,cut); } }
    let sumTxt=n.sum||body;
    if(sumTxt.length>200)sumTxt=sumTxt.slice(0,200)+'…';
    card.innerHTML='<div class="c-top"><span>'+fmtD(n.t)+' '+fmtW(n.t)+' '+fmtT(n.t)+'</span><span>·</span><span class="c-src">'+esc(n.src)+'</span>'+imp+(n.dup?'<span>+'+n.dup+' 转载</span>':'')+'<button class="c-x" aria-label="关闭">✕</button></div>'+
      '<h3>'+esc(title.length>90?title.slice(0,90)+'…':title)+'</h3>'+
      (sumTxt?'<div class="sum">'+esc(sumTxt)+'</div>':'')+
      '<div class="c-top c-meta">'+sent+'<span>·</span><span>'+esc(n.sec)+' · '+esc(String(n.mk).toUpperCase())+'</span></div>'+
      (tks?'<div class="chips">'+tks+'</div>':'')+
      (ch?'<div class="sec">传导链 · '+n.ch.length+' 跳</div><div class="chain">'+ch+'</div>':'')+sig+
      '<div class="foot">'+owner+'</div>'+
      '<div class="c-act"><button class="c-more">查看详情 ›</button>'+(/^https?:/.test(n.url)?'<button class="c-url">原文 ↗</button>':'')+'</div>';
    card.hidden=false;
    if(!quiet){ card.style.animation='none'; card.offsetHeight; card.style.animation=''; }
    card.querySelector('.c-x').onclick=closeCard;
    card.querySelector('.c-more').onclick=()=>X.showDetail(n._raw);
    const u=card.querySelector('.c-url'); if(u)u.onclick=()=>X.openUrl(n.url);
    /* 结点太靠右：轻推相机给卡片让位 */
    const px=sx(o.x), cw=card.offsetWidth||336;
    if(!quiet&&px>W-cw-60&&px-cw-40<PL&&!replay){ const save={...tgt}; tgt.tx-=(px-(W-cw-80)); clampCam(tgt); const to={...tgt}; Object.assign(tgt,save); animTo(to,600); }
    placeCard();
    dirty=true;
  }
  function closeCard(){ if(!sel)return; sel=null; if(gl)gl.uniforms.uSel.value=-1; card.hidden=true; card._lead=null; updateHighlight(); dirty=true; }
  function placeCard(){
    if(!sel)return;
    const cw=card.offsetWidth||336, ch=card.offsetHeight;
    const px=sx(sel.x),py=sy(sel.y);
    let left=px+22,top=py-40;
    if(left+cw>W-10)left=px-22-cw;
    left=clamp(left,8,Math.max(8,W-cw-8));
    top=clamp(top,PT-18,Math.max(PT-18,H-PB-ch+30));
    card.style.left=left+'px'; card.style.top=top+'px';
    card.style.setProperty('--ox',(px-left)+'px'); card.style.setProperty('--oy',(py-top)+'px');
    card._lead={px,py,left,top,cw,ch};
  }

  /* ───────── 回放 */
  function startReplay(){
    if(!L)return;
    closeCard();
    if(low()){ X.toast('低动效模式下回放已关闭','ok'); return; }
    intro=null;
    Object.assign(tgt,{k:1,tx:0,ty:0}); Object.assign(cam,tgt); anim=null; inertia=null;
    replay={t0:performance.now()+250,speed:Wp/REPLAY_S};
    gl.uniforms.uReplay.value=1;
    gl.uniforms.uFly.value=replay.speed*0.75;
    gl.uniforms.uRip.value=replay.speed*1.1;
    nowX=-1;
    const b=$('lmReplay'); b.classList.add('on'); b.querySelector('span').textContent='停止'; b.querySelector('path').setAttribute('d','M2 2h6v6H2z');
    root.classList.add('replaying');
  }
  function stopReplay(){
    replay=null; nowX=1e9; if(gl)gl.uniforms.uReplay.value=0;
    const b=$('lmReplay'); b.classList.remove('on'); b.querySelector('span').textContent='回放 72h'; b.querySelector('path').setAttribute('d','M2 1.2v7.6L8.6 5z');
    root.classList.remove('replaying');
    dirty=true;
  }

  /* ───────── 覆盖层 */
  function trunc(s,maxW){
    if(ctx.measureText(s).width<=maxW)return s;
    let lo=0,hi=s.length;
    while(hi-lo>1){const m=(lo+hi)>>1;if(ctx.measureText(s.slice(0,m)+'…').width<=maxW)lo=m;else hi=m;}
    return s.slice(0,lo)+'…';
  }
  function roundRect(x,y,w,h,r){ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();}
  function drawLanes(){
    /* 左侧栏遮罩：舞台内容在栏下淡出，栏内文字始终可读 */
    const gm=ctx.createLinearGradient(0,0,PL,0);
    gm.addColorStop(0,'rgba(4,6,12,0.96)');gm.addColorStop(0.72,'rgba(4,6,12,0.88)');gm.addColorStop(1,'rgba(4,6,12,0)');
    ctx.fillStyle=gm;ctx.fillRect(0,0,PL,H);
    const lanes=L?L.lanes:LANES.map((l,i)=>({...l,y0:i*Hp/6,y1:(i+1)*Hp/6}));
    const kk=L?cam.k:1;
    lanes.forEach((ln,i)=>{
      const ya=L?sy(ln.y0):PT+ln.y0,yb=L?sy(ln.y1):PT+ln.y1;
      if(i>0&&ya>PT-2&&ya<H-PB){
        ctx.strokeStyle='rgba(148,180,230,0.07)';ctx.lineWidth=1;ctx.setLineDash([2,5]);
        ctx.beginPath();ctx.moveTo(LX,Math.round(ya)+.5);ctx.lineTo(W-PR+20,Math.round(ya)+.5);ctx.stroke();ctx.setLineDash([]);
      }
      const yc=clamp((Math.max(ya,PT)+Math.min(yb,H-PB))/2,Math.max(ya,PT)+10,Math.min(yb,H-PB)-10);
      if(Math.min(yb,H-PB)-Math.max(ya,PT)<26)return;
      ctx.font='500 11.5px '+F_SANS;ctx.fillStyle=COL.tx2;ctx.textAlign='left';
      ctx.fillText(ln.name,LX+8,yc-1);
      ctx.font='500 8px '+F_NUM;ctx.fillStyle=COL.tx4;
      ctx.fillText(ln.en,LX+8,yc+12);
      ctx.fillStyle='rgba(127,216,255,0.35)';ctx.fillRect(LX,yc-9,1.5,24);
    });
    return kk;
  }
  function drawOverlay(now){
    ctx.setTransform(DPR,0,0,DPR,0,0);
    ctx.clearRect(0,0,W,H);
    if(!L){ drawLanes(); drawLoading(now); return; }
    const k=cam.k,ky=KY(k),lv=level();
    const x0v=PL,x1v=W-PR;
    const rects=[];
    /* 采集空窗 */
    ctx.save();
    ctx.beginPath();ctx.rect(PL,PT-8,Wp,Hp+8);ctx.clip();
    for(const [a,b] of warp.gaps){
      const xa=sx(warp.u(a)*Wp),xb=sx(warp.u(b)*Wp);
      if(xb<x0v||xa>x1v)continue;
      ctx.fillStyle='rgba(148,180,230,0.018)';ctx.fillRect(xa,PT-8,xb-xa,Hp+8);
      ctx.strokeStyle='rgba(148,180,230,0.05)';ctx.lineWidth=1;
      ctx.save();ctx.beginPath();ctx.rect(xa,PT-8,xb-xa,Hp+8);ctx.clip();
      ctx.beginPath();for(let x=xa-Hp;x<xb;x+=7){ctx.moveTo(x,H-PB);ctx.lineTo(x+Hp,PT-8);}ctx.stroke();ctx.restore();
      if(xb-xa>34){
        ctx.font='500 9px '+F_NUM;ctx.fillStyle=COL.tx4;ctx.textAlign='center';
        ctx.fillText('采集空窗',(xa+xb)/2,H-PB-8);
        ctx.fillText(fmtT(a)+'–'+fmtT(b),(xa+xb)/2,H-PB-20);
        ctx.textAlign='left';
      }
    }
    ctx.restore();
    drawLanes();
    drawAxis();

    ctx.save();ctx.beginPath();ctx.rect(PL-2,PT-16,Wp+PR,Hp+18);ctx.clip();
    const mains=threads.filter(t=>t.main);
    const vis=x=>x>=x0v-2&&x<=x1v+40;
    const pk=Math.pow(k,0.42);
    const focus=hover||pin||(sel&&sel.th);
    /* 价格尾迹标签 + 起点基线 */
    for(const [th,tr] of trails){
      if(!(lv>=1||th===focus))continue;
      const pts=tr.pts.filter(p=>sx(p.x)>=x0v&&sx(p.x)<=x1v&&p.x<=nowX);
      if(!pts.length)continue;
      const b=pts[pts.length-1];
      ctx.font='400 9.5px '+F_NUM;
      const OK=offK();
      const lx=sx(b.x)+6,lyy=sy(b.base)+b.o*OK+3;
      const txt=tr.name+' '+fmtPct(b.pct);
      const w=ctx.measureText(txt).width;
      const r={x:lx,y:lyy-9,w,h:12};
      if(!rectsHit(rects,r)&&lx+w<W-4){
        ctx.fillStyle=COL.tx4;ctx.fillText(tr.name,lx,lyy);
        ctx.fillStyle=b.pct>0?COL.red:b.pct<0?COL.green:COL.tx3;ctx.fillText(' '+fmtPct(b.pct),lx+ctx.measureText(tr.name).width,lyy);
        rects.push(r);
      }
      ctx.strokeStyle='rgba(148,180,230,0.16)';ctx.setLineDash([1,3]);ctx.beginPath();
      pts.forEach((p,i)=>{const X2=sx(p.x),Y2=sy(p.base)+tr.off*OK;if(i===0||p.brk)ctx.moveTo(X2,Y2);else ctx.lineTo(X2,Y2);});
      ctx.stroke();ctx.setLineDash([]);
    }
    /* 信号验证 ✓ / ✗ */
    for(const th of mains){
      if(!(lv>=1||th===focus))continue;
      for(const s of th.signals||[]){
        if(!s.ok)continue;
        const n=s.node;const x=n?n._x:warp.u(s.t0)*Wp;if(x>nowX)continue;
        const px=sx(x);if(!vis(px))continue;
        const tr=trails.get(th);
        let py;
        if(tr&&tr.code===String(s.code)){
          const p=tr.pts.reduce((m,q)=>Math.abs(q.x-x)<Math.abs(m.x-x)?q:m,tr.pts[0]);
          py=sy(p.base)+p.o*offK()-7;
        }else py=sy(n?n._y:L.yAt(th,x))-(n?(0.5+n.imp*n.imp*0.09)*pk+8:9);
        ctx.font='600 10px '+F_NUM;ctx.textAlign='center';
        ctx.fillStyle=s.ok>0?COL.cy:COL.amber;
        ctx.fillText(s.ok>0?'✓':'✗',px,py);
        ctx.textAlign='left';
      }
    }
    /* 远景：编辑式批注 —— 最重的几条主线，在热度峰值处标出「主线名 + 峰值那条新闻」 */
    const annotated=new Set();
    if(lv===0){
      const tops=mains.slice(0,Wp>900?7:5);
      for(const th of tops){
        const lo=th.peakC-14,hi=th.peakC+14;
        const pool=th.items.filter(n=>{const c=n._x/Wp*(L.NC-1);return c>=lo&&c<=hi&&n._x<=nowX&&n.title.length>=8&&(th.kind!=='motif'||n._m===th.motif);});
        if(!pool.length)continue;
        const pn=pool.slice().sort((a,b)=>b.imp-a.imp||(b.sid?1:0)-(a.sid?1:0)||(b.dup||0)-(a.dup||0))[0];
        const ax=sx(pn._x),ay=sy(pn._y);
        if(ax<x0v+20||ax>x1v-10)continue;
        ctx.font='500 12px '+F_SANS;
        const t1=th.title,w1=ctx.measureText(t1).width;
        ctx.font='400 10.5px '+F_SANS;
        const t2=trunc(cleanTitle(pn.title),Math.min(230,Wp*0.34)),w2=ctx.measureText(t2).width;
        ctx.font='400 9.5px '+F_NUM;
        const tm=fmtT(pn.t),tmw=ctx.measureText(tm).width;
        const bw=Math.max(w1+30,tmw+6+w2)+8,bh=30;
        let placed=null;
        for(const dy of [-34,22,-52,40]){
          for(const dxs of [1,-1]){
            const bx=dxs>0?ax+8:ax-8-bw;
            const by=dy<0?ay+dy-bh+12:ay+dy;
            const r={x:bx-2,y:by-2,w:bw+4,h:bh+4};
            if(r.y<PT-12||r.y+r.h>H-PB-4||r.x<PL+4||r.x+r.w>W-6)continue;
            if(!rectsHit(rects,r)){placed={r,bx,by,dxs,dy};break;}
          }
          if(placed)break;
        }
        if(!placed)continue;
        annotated.add(th);rects.push(placed.r);
        ctx.globalAlpha=focus&&focus!==th?0.3:1;
        const lx=placed.dxs>0?placed.bx-1:placed.bx+bw+1;
        const ly=placed.dy<0?placed.by+bh-4:placed.by+6;
        ctx.strokeStyle='rgba(233,239,248,0.35)';ctx.lineWidth=1;
        ctx.beginPath();ctx.moveTo(ax+.5,ay+(placed.dy<0?-5:5));ctx.lineTo(ax+.5,ly);ctx.lineTo(lx,ly);ctx.stroke();
        ctx.strokeStyle='rgba(233,239,248,0.55)';
        ctx.beginPath();ctx.arc(ax,ay,4.5,0,7);ctx.stroke();
        const tx0=placed.dxs>0?placed.bx+6:placed.bx+2;
        ctx.lineWidth=3;ctx.strokeStyle='rgba(4,6,12,0.85)';ctx.lineJoin='round';
        ctx.font='500 12px '+F_SANS;ctx.fillStyle=COL.tx;
        ctx.strokeText(t1,tx0,placed.by+11);ctx.fillText(t1,tx0,placed.by+11);
        ctx.font='400 9.5px '+F_NUM;ctx.fillStyle=sentHex(th.sent);
        ctx.fillText(String(th.n),tx0+w1+7,placed.by+11);
        ctx.fillStyle=COL.tx4;ctx.strokeText(tm,tx0,placed.by+26);ctx.fillText(tm,tx0,placed.by+26);
        ctx.font='400 10.5px '+F_SANS;ctx.fillStyle=COL.tx2;
        ctx.strokeText(t2,tx0+tmw+6,placed.by+26);ctx.fillText(t2,tx0+tmw+6,placed.by+26);
        ctx.globalAlpha=1;
      }
    }
    /* 线的标题 */
    const cand=[];
    const nShow=lv===0?(Wp>900?13:10):99;
    mains.forEach((th,i)=>{
      if(i>=nShow&&th!==focus)return;
      if(annotated.has(th))return;
      const cA=th.c0/(L.NC-1)*Wp,cB=th.c1/(L.NC-1)*Wp;
      const xa=Math.max(sx(cA),x0v+6),xb=Math.min(sx(Math.min(cB,nowX)),x1v);
      if(xb-xa<40)return;
      let x;
      if(lv===0){const xp=th.peakC/(L.NC-1)*Wp;x=clamp(sx(xp)-40,xa,xb-40);}
      else x=xa+4;
      cand.push({th,x,pri:th===focus?-1:i});
    });
    if(lv>=1)threads.filter(t=>!t.main).forEach((th,i)=>{
      const xa=Math.max(sx(th.x0),x0v+6),xb=Math.min(sx(th.c1/(L.NC-1)*Wp),x1v);
      if(xb-xa<50||(lv<2&&i>30))return;
      cand.push({th,x:xa+2,pri:200+i,veil:true});
    });
    cand.sort((a,b)=>a.pri-b.pri);
    for(const c of cand){
      const th=c.th;
      const cc=Math.round(clamp(wxOf(c.x)/Wp*(L.NC-1),0,L.NC-1));
      const yl=sy(th.y[cc]);
      const half=th.main?WOF(th.heat[cc],HMAX,true)*Math.pow(k,0.3)/2:1;
      const big=!c.veil&&(lv>=1||c.pri<5);
      const fs=c.veil?10.5:(big?12:11.5);
      ctx.font=(c.veil?400:500)+' '+fs+'px '+F_SANS;
      const title=c.veil?cleanTitle(th.title):th.title;
      const t=trunc(title,lv===0?170:240);
      const tw=ctx.measureText(t).width;
      ctx.font='400 9.5px '+F_NUM;
      const meta2=c.veil?'':String(th.n);
      const mw=meta2?ctx.measureText(meta2).width+7:0;
      const wAll=tw+mw+10;
      let placed=null;
      for(const dy of [-(half+6),half+14+fs*0.2]){
        const r={x:c.x-2,y:yl+dy-fs+1,w:wAll,h:fs+3};
        if(r.y<PT-14||r.y+r.h>H-PB)continue;
        if(!rectsHit(rects,r)){placed={r,y:yl+dy};break;}
      }
      if(!placed)continue;
      rects.push(placed.r);
      ctx.globalAlpha=(focus&&focus!==th?0.35:1)*(c.veil?0.62:1);
      ctx.font=(c.veil?400:500)+' '+fs+'px '+F_SANS;
      ctx.lineWidth=3;ctx.strokeStyle='rgba(4,6,12,0.85)';ctx.lineJoin='round';
      ctx.strokeText(t,c.x+8,placed.y);
      ctx.fillStyle=c.veil?COL.tx3:(th===focus?COL.tx:'#D5DEEB');
      ctx.fillText(t,c.x+8,placed.y);
      ctx.fillStyle=sentHex(th.sent);
      ctx.beginPath();ctx.arc(c.x+2,placed.y-fs*0.33,c.veil?1.5:2.2,0,7);ctx.fill();
      if(meta2){
        ctx.font='400 9.5px '+F_NUM;ctx.fillStyle=COL.tx4;
        ctx.strokeText(meta2,c.x+8+tw+7,placed.y);ctx.fillText(meta2,c.x+8+tw+7,placed.y);
      }
      ctx.globalAlpha=1;
    }
    /* 同类事件标签 */
    if(lv>=1||k>1.4)for(const c of M.cohorts){
      const xa=sx(c.x0),xb=sx(c.x1);if(xb<x0v||xa>x1v||c.x0>nowX)continue;
      const y=sy(c.y)-c.fibers*0.55*ky-5;
      ctx.font='400 9.5px '+F_SANS;
      const t=c.label+' · 同类事件';
      const r={x:Math.max(xa,x0v),y:y-10,w:ctx.measureText(t).width+4,h:12};
      if(rectsHit(rects,r))continue;
      rects.push(r);
      ctx.fillStyle=COL.tx4;ctx.fillText(t,r.x,y);
    }
    /* 结点字幕（近景）/ 时间（中景） */
    if(lv>=1){
      const list=[];
      for(const o of nodes){
        if((o.kind===2||o.kind===3)&&lv<2)continue;
        if(o.x>nowX)continue;
        const px=sx(o.x);if(px<x0v||px>x1v)continue;
        const py=sy(o.y);if(py<PT-6||py>H-PB)continue;
        if(lv===1&&(o.kind!==0||o.imp<4))continue;
        const focusBoost=focus&&o.th===focus?10:0;
        list.push({o,px,py,pri:o.imp*2+(o.kind===0?3:o.kind===1?1:0)+Math.min(3,(o.n.dup||0))*0.3+focusBoost+(o===sel?50:0)});
      }
      list.sort((a,b)=>b.pri-a.pri);
      let shown2=0;
      const maxN=lv===1?40:90;
      for(const it of list){
        if(shown2>=maxN)break;
        const {o,px,py}=it;
        const r0=(0.5+o.imp*o.imp*0.09)*pk;
        ctx.font='400 9.5px '+F_NUM;
        const tm=fmtT(o.n.t);const tmw=ctx.measureText(tm).width;
        if(lv===1){
          const r={x:px-tmw/2-1,y:py-r0-15,w:tmw+2,h:11};
          if(rectsHit(rects,r))continue;
          rects.push(r);shown2++;
          ctx.fillStyle='rgba(154,169,192,0.75)';ctx.textAlign='center';ctx.fillText(tm,px,py-r0-6);ctx.textAlign='left';
          continue;
        }
        ctx.font='400 11.5px '+F_SANS;
        const maxW=Math.min(o.kind===0?300:220,Wp*0.42);
        const t=trunc(cleanTitle(o.n.title),maxW);
        const tw=ctx.measureText(t).width;
        const wAll=tmw+8+tw;
        let placed=null;
        for(const [dx,dy] of [[r0+7,-r0-7],[r0+7,r0+15],[r0+7,-r0-22],[r0+7,r0+30]]){
          const r={x:px+dx-2,y:py+dy-11,w:wAll+4,h:15};
          if(r.y<PT-10||r.y+r.h>H-PB||r.x+r.w>W-6)continue;
          if(!rectsHit(rects,r)){placed={r,x:px+dx,y:py+dy};break;}
        }
        if(!placed)continue;
        rects.push(placed.r);shown2++;
        ctx.globalAlpha=focus&&o.th!==focus?0.3:(o.kind===0?1:0.7);
        ctx.strokeStyle='rgba(148,180,230,0.22)';ctx.lineWidth=1;
        ctx.beginPath();ctx.moveTo(px+r0*0.7,py+(placed.y<py?-r0*0.7:r0*0.7));ctx.lineTo(placed.x-2,placed.y-4);ctx.stroke();
        ctx.font='400 9.5px '+F_NUM;ctx.fillStyle=COL.tx3;
        ctx.lineWidth=3;ctx.strokeStyle='rgba(4,6,12,0.85)';
        ctx.strokeText(tm,placed.x,placed.y);ctx.fillText(tm,placed.x,placed.y);
        ctx.font=(o.imp>=4?500:400)+' 11.5px '+F_SANS;
        ctx.fillStyle=o.imp>=4?COL.tx:(o.kind===0?'#C3CEDD':COL.tx2);
        ctx.strokeText(t,placed.x+tmw+8,placed.y);ctx.fillText(t,placed.x+tmw+8,placed.y);
        ctx.globalAlpha=1;
      }
    }
    /* 悬停结点：即时标题 */
    if(hoverNode&&hoverNode!==sel){
      const o=hoverNode,px=sx(o.x),py=sy(o.y);
      ctx.font='500 12px '+F_SANS;
      const t=trunc(cleanTitle(o.n.title),Math.min(380,W-PL-120)),tw=ctx.measureText(t).width;
      ctx.font='400 9.5px '+F_NUM;const tm=fmtD(o.n.t)+' '+fmtT(o.n.t),tmw=ctx.measureText(tm).width;
      let bx=px+14,by=py-34;const bw=tw+tmw+30,bh=26;
      if(bx+bw>W-8)bx=Math.max(8,px-14-bw);
      if(by<PT-10)by=py+12;
      ctx.fillStyle='rgba(10,15,26,0.92)';ctx.strokeStyle='rgba(148,180,230,0.22)';ctx.lineWidth=1;
      roundRect(bx,by,bw,bh,7);ctx.fill();ctx.stroke();
      ctx.fillStyle=COL.tx3;ctx.fillText(tm,bx+10,by+17);
      ctx.font='500 12px '+F_SANS;ctx.fillStyle=COL.tx;ctx.fillText(t,bx+20+tmw,by+17.5);
    }
    ctx.restore();
    /* 此刻 */
    const xNow=sx(Math.min(Wp,nowX));
    if(xNow>=PL-1&&xNow<=W-PR+2){
      const g=ctx.createLinearGradient(0,PT-10,0,H-PB);
      g.addColorStop(0,'rgba(127,216,255,0.0)');g.addColorStop(0.08,'rgba(127,216,255,0.55)');g.addColorStop(1,'rgba(127,216,255,0.12)');
      ctx.fillStyle=g;ctx.fillRect(Math.round(xNow)-0.5,PT-10,1,Hp+10);
      const g2=ctx.createLinearGradient(xNow-40,0,xNow,0);
      g2.addColorStop(0,'rgba(127,216,255,0)');g2.addColorStop(1,'rgba(127,216,255,0.05)');
      ctx.fillStyle=g2;ctx.fillRect(xNow-40,PT-10,40,Hp+10);
      const pulse=low()?1:0.6+0.4*Math.sin(now/520);
      ctx.fillStyle='rgba(127,216,255,'+(0.5+0.5*pulse)+')';
      ctx.beginPath();ctx.arc(xNow,PT-10,2.5,0,7);ctx.fill();
      ctx.fillStyle='rgba(127,216,255,'+(0.12*pulse)+')';
      ctx.beginPath();ctx.arc(xNow,PT-10,7,0,7);ctx.fill();
      ctx.font='500 9.5px '+F_NUM;ctx.fillStyle=COL.cy;
      const tt=replay?warp.inv(clamp(nowX/Wp,0,1)):M.T1;
      const lab=replay?fmtD(tt)+' '+fmtT(tt):'此刻';
      const lw=Math.max(ctx.measureText(lab).width,ctx.measureText(fmtD(M.T1)+' '+fmtT(M.T1)).width);
      const right=xNow+8+lw>W-4;
      ctx.textAlign=right?'right':'left';
      ctx.fillText(lab,right?xNow-8:xNow+8,PT-7);
      if(!replay){ ctx.fillStyle=COL.tx4; ctx.fillText(fmtD(M.T1)+' '+fmtT(M.T1),right?xNow-8:xNow+8,PT+5); }
      ctx.textAlign='left';
    }
    /* 回放：飞入的尾迹（重大结点） */
    if(replay){
      const fly=gl.uniforms.uFly.value;
      ctx.save();ctx.beginPath();ctx.rect(PL,PT-10,W-PL,Hp+10);ctx.clip();
      for(const o of nodes){
        if(o.kind!==0||o.imp<4)continue;
        const age=nowX-o.x;if(age>=0||age<-fly)continue;
        const p=1+age/fly,e=1-Math.pow(1-p,3),e2=1-Math.pow(1-Math.max(0,p-0.12),3);
        const tx=sx(o.x),ty=sy(o.y);
        const h=fract(Math.sin(o.idx*12.9898)*43758.5453);
        const stx=W+24,sty=ty+(h-0.5)*160;
        const ax=lerp(stx,tx,e2),ay=lerp(sty,ty,e2),bx=lerp(stx,tx,e),by=lerp(sty,ty,e);
        const g=ctx.createLinearGradient(ax,ay,bx,by);
        g.addColorStop(0,'rgba(0,0,0,0)');g.addColorStop(1,sentHex(o.sent||0));
        ctx.strokeStyle=g;ctx.lineWidth=1.2;ctx.globalAlpha=0.8;
        ctx.beginPath();ctx.moveTo(ax,ay);ctx.lineTo(bx,by);ctx.stroke();
      }
      ctx.globalAlpha=1;ctx.restore();
    }
    /* 卡片引线 */
    if(sel&&card._lead){
      const {px,py,left,top,cw}=card._lead;
      const ex=left>px?left:left+cw,ey=clamp(py,top+16,top+60);
      ctx.strokeStyle='rgba(127,216,255,0.45)';ctx.lineWidth=1;
      ctx.beginPath();ctx.moveTo(px+(ex>px?9:-9),py);ctx.lineTo(ex,ey);ctx.stroke();
      ctx.fillStyle='rgba(127,216,255,0.8)';ctx.beginPath();ctx.arc(ex,ey,1.8,0,7);ctx.fill();
    }
  }
  function drawLoading(now){
    const t=(now/1000)%1.6/1.6;
    const y=PT+Hp/2, x0=PL, x1=W-PR;
    const g=ctx.createLinearGradient(x0,0,x1,0);
    const p=clamp(t,0,1);
    g.addColorStop(0,'rgba(127,216,255,0)');g.addColorStop(Math.max(0,p-0.15),'rgba(127,216,255,0)');g.addColorStop(p,'rgba(127,216,255,0.55)');g.addColorStop(Math.min(1,p+0.001),'rgba(127,216,255,0)');g.addColorStop(1,'rgba(127,216,255,0)');
    ctx.fillStyle=g;ctx.fillRect(x0,y,x1-x0,1);
    ctx.font='500 10px '+F_NUM;ctx.fillStyle=COL.tx3;ctx.textAlign='center';
    ctx.fillText(meta.err?'织机装线失败 · '+meta.err:'装线中 · 读取本机 '+WIN_H+'h 情报…',(x0+x1)/2,y-12);
    ctx.textAlign='left';
  }
  function drawAxis(){
    const yA=H-PB+4;
    ctx.save();
    ctx.beginPath();ctx.rect(PL-4,PT-20,Wp+PR,H);ctx.clip();
    ctx.strokeStyle='rgba(148,180,230,0.14)';ctx.lineWidth=1;
    ctx.beginPath();ctx.moveTo(PL,yA+0.5);ctx.lineTo(W-PR,yA+0.5);ctx.stroke();
    const tA=warp.inv(clamp(wxOf(PL)/Wp,0,1)),tB=warp.inv(clamp(wxOf(W-PR)/Wp,0,1));
    const spanH=(tB-tA)/3600e3;
    const steps=[0.25,0.5,1,2,3,6,12];
    const step=steps.find(s=>spanH/s<=Wp/70)||12;
    const d0=bjDay0(M.T0);
    /* A股交易时段（交易日 9:30–11:30 / 13:00–15:00） */
    for(let d=d0;d<M.T1;d+=86400e3){
      if(!X.isTradeDay(d))continue;
      for(const [h0,h1] of [[9.5,11.5],[13,15]]){
        const a=d+h0*3600e3,b=d+h1*3600e3;
        if(b<M.T0||a>M.T1)continue;
        const xa=sx(warp.u(a)*Wp),xb=sx(warp.u(b)*Wp);
        ctx.fillStyle='rgba(217,179,108,0.55)';ctx.fillRect(xa,yA-1,xb-xa,2);
      }
    }
    /* 小时刻度 */
    const first=Math.ceil((tA+BJ)/(step*3600e3))*step*3600e3-BJ;
    let lastX=-1e9;
    ctx.font='400 9.5px '+F_NUM;
    for(let t=first;t<=tB;t+=step*3600e3){
      const x=sx(warp.u(t)*Wp);
      const dd=new Date(t+BJ), isDay=dd.getUTCHours()===0&&dd.getUTCMinutes()===0;
      ctx.strokeStyle=isDay?'rgba(148,180,230,0.3)':'rgba(148,180,230,0.14)';
      ctx.beginPath();ctx.moveTo(x+.5,yA);ctx.lineTo(x+.5,yA+(isDay?8:4));ctx.stroke();
      ctx.strokeStyle=isDay?'rgba(148,180,230,0.07)':'rgba(148,180,230,0.028)';
      ctx.beginPath();ctx.moveTo(x+.5,PT-6);ctx.lineTo(x+.5,yA);ctx.stroke();
      if(x-lastX>40&&!isDay&&x>PL+14){ctx.fillStyle=COL.tx4;ctx.textAlign='center';ctx.fillText(fmtT(t),x,yA+15);lastX=x;ctx.textAlign='left';}
    }
    /* 日期（非交易工作日标注休市） */
    for(let t=d0;t<=M.T1;t+=86400e3){
      const xs=Math.max(sx(warp.u(Math.max(t,M.T0))*Wp),PL);
      const xe=sx(warp.u(Math.min(t+86400e3,M.T1))*Wp);
      if(xe<PL+30||xs>W-PR)continue;
      const wd=new Date(t+BJ+3600e3).getUTCDay();
      const hol=wd!==0&&wd!==6&&!X.isTradeDay(t);
      const lab=fmtD(t+3600e3)+' '+fmtW(t+3600e3)+(hol?' · 休市':'');
      ctx.font='500 10px '+F_NUM;
      const w=ctx.measureText(lab).width;
      const x=clamp(xs+6,PL+4,Math.max(PL+4,xe-w-8));
      ctx.fillStyle='rgba(4,6,12,0.9)';ctx.fillRect(x-3,yA+20,w+6,13);
      ctx.fillStyle=hol||wd===0||wd===6?COL.tx3:COL.tx2;ctx.fillText(lab,x,yA+30);
    }
    ctx.restore();
    ctx.font='500 8.5px '+F_NUM;ctx.fillStyle='rgba(217,179,108,0.6)';
    ctx.fillText('▬ A股交易时段',LX,yA+3);
    ctx.fillStyle=COL.tx4;ctx.fillText('时间按密度伸缩',LX,yA+16);
  }

  /* ───────── 主循环（由主程序 frame 调用） */
  function ensureGL(){
    if(gl)return true;
    try{ gl=new LoomGL(glCv); }
    catch(e){ console.warn('[loom] WebGL 不可用',e); meta.err='WebGL 不可用'; return false; }
    DPR=Math.min(window.devicePixelRatio||1,2);
    measure(); ov.width=Math.round(W*DPR); ov.height=Math.round(H*DPR); gl.resize(W,H);
    return true;
  }
  function frame(now,w,h){
    if(!shown&&!root.classList.contains('on'))return;
    if(document.hidden)return;
    if(!gl)return;
    const dt=Math.min(0.05,(now-(lastT||now))/1000); lastT=now;
    applyQuality();
    const key=w+'x'+h;
    /* 尺寸变化：稳定 140ms 后再重排（拖窗时不逐帧重算布局） */
    if(key!==sizeKey&&L){ if(key!==rzKey){ rzKey=key; rzT=now; } else if(now-rzT>140)needBuild=true; }
    if(M&&needBuild){ needBuild=false; build(); }
    if(!L){ /* 装线中：清屏 + 泳带骨架 */
      if(W!==w||H!==h){ measure(); ov.width=Math.round(W*DPR); ov.height=Math.round(H*DPR); gl.resize(W,H); }
      gl.render(); drawOverlay(now); return;
    }
    /* 相机插值 / 惯性 / 动画 */
    if(anim){
      const p=clamp((now-anim.t0)/anim.dur,0,1),e=1-Math.pow(1-p,4);
      cam.k=Math.exp(lerp(Math.log(anim.from.k),Math.log(anim.to.k),e));
      const kyA=KY(anim.from.k),kyB=KY(anim.to.k),kyC=KY(cam.k);
      const cxA=(Wp/2-anim.from.tx)/anim.from.k,cxB=(Wp/2-anim.to.tx)/anim.to.k;
      const cyA=(Hp/2-anim.from.ty)/kyA,cyB=(Hp/2-anim.to.ty)/kyB;
      cam.tx=Wp/2-lerp(cxA,cxB,e)*cam.k;cam.ty=Hp/2-lerp(cyA,cyB,e)*kyC;
      clampCam(cam);Object.assign(tgt,cam);
      if(p>=1)anim=null;
      dirty=true;
    }else{
      if(inertia&&!drag){
        tgt.tx+=inertia.x;tgt.ty+=inertia.y;clampCam(tgt);
        inertia.x*=0.9;inertia.y*=0.9;
        if(Math.abs(inertia.x)+Math.abs(inertia.y)<0.1)inertia=null;
      }
      const a=low()?1:1-Math.pow(0.0001,dt);
      const kOld=cam.k;
      if(Math.abs(tgt.k-cam.k)>1e-4||Math.abs(tgt.tx-cam.tx)>0.05||Math.abs(tgt.ty-cam.ty)>0.05){
        cam.k=Math.exp(lerp(Math.log(cam.k),Math.log(tgt.k),a));
        cam.tx=lerp(cam.tx,tgt.tx,a);cam.ty=lerp(cam.ty,tgt.ty,a);
        clampCam(cam);dirty=true;
      }
      if(kOld!==cam.k&&mouse.x>0)pick();
    }
    if(intro){
      const p=clamp((now-intro.t0)/intro.dur,0,1);
      nowX=p<=0?-1:(p>=1?1e9:Wp*(1-Math.pow(1-p,2.2)));
      if(p>=1)intro=null;
      dirty=true;
    }
    if(replay){
      nowX=Math.max(-1,(now-replay.t0)/1000*replay.speed);
      if(nowX>Wp+replay.speed*1.2)stopReplay();
      dirty=true;
    }
    /* 开着不动也保持「此刻」新鲜：5 分钟静默增量重装（回放 / 拖拽中不打扰；选中结点与聚焦线按 id 复原） */
    if(!loading&&!replay&&!drag&&!anim&&Date.now()-builtAt>5*60e3)load('refresh');
    const q=X.quality()|0, still=low()||q>=2;
    const u=gl.uniforms;
    u.uO.value.set(PL,PT);u.uK.value.set(cam.k,KY(cam.k));u.uTr.value.set(cam.tx,cam.ty);
    u.uWk.value=Math.pow(cam.k,0.3);u.uOffK.value=offK();u.uPk.value=Math.pow(cam.k,0.42);
    u.uNowX.value=nowX;u.uTime.value=still?0:now/1000;
    u.uEdgeX.value=Wp-1;u.uZoomA.value=clamp((cam.k-1)/3,0,1);u.uTrailOn.value=clamp((cam.k-1.5)/0.6,0,1);
    /* 低动效 / 低档：纤维不流动，画面静止时不重绘 GPU */
    const tg=performance.now();
    if(!still||dirty||gl._lastK!==cam.k){ gl.render(); perf.gl+=performance.now()-tg; perf.ng++; }
    gl._lastK=cam.k;
    perf.n++;
    if(dirty||hoverNode||sel||replay){
      const to=performance.now();
      drawOverlay(now); perf.ov+=performance.now()-to; perf.no++;
      if(sel)placeCard();
      updateWinText();
      dirty=false; lastOv=now;
    }else if(!low()&&now-lastOv>50){ drawOverlay(now); lastOv=now; } /* 「此刻」脉动：节流 ~20fps */
  }
  function updateWinText(){
    const el=$('lmWin');
    if(replay){
      let lo=0,hi=XS.length;while(lo<hi){const m=(lo+hi)>>1;if(XS[m]<=nowX)lo=m+1;else hi=m;}
      const tt=warp.inv(clamp(nowX/Wp,0,1));
      el.textContent='回放 '+fmtD(tt)+' '+fmtW(tt)+' '+fmtT(tt)+' · 已织入 '+lo.toLocaleString()+' / '+XS.length.toLocaleString();
    }else{
      const tA=warp.inv(clamp(wxOf(PL)/Wp,0,1)),tB=warp.inv(clamp(wxOf(W-PR)/Wp,0,1));
      el.textContent=fmtD(tA)+' '+fmtT(tA)+' → '+fmtD(tB)+' '+fmtT(tB)+' · '+((tB-tA)/3600e3).toFixed(1)+'h · ×'+cam.k.toFixed(1);
    }
    const lv=level();
    document.querySelectorAll('#lmLvl em').forEach(e=>e.classList.toggle('on',+e.dataset.l===lv));
  }

  /* ───────── 显隐（主程序每帧调用 sync(state.layer==='loom')；CSS opacity 过渡 ~500ms） */
  function sync(on){
    if(on===shown)return;
    shown=on;
    root.classList.toggle('on',on);
    root.setAttribute('aria-hidden',on?'false':'true');
    document.body.classList.toggle('layer-loom',on);
    if(on){
      if(!ensureGL())return;
      qApplied=-1; applyQuality();
      gl.render(); /* 首帧立即清屏为深空色，淡入不闪黑 */
      if(!M||Date.now()-builtAt>STALE_MS){ openAt=performance.now(); load('open'); }
      else if(W!==X.stage.clientWidth||H!==X.stage.clientHeight)requestBuild();
      dirty=true;
    }else{
      if(replay)stopReplay();
      closeCard(); setHover(null,null); drag=null; inertia=null;
    }
  }
  function escape(){
    if(!shown)return false;
    if(sel){ closeCard(); return true; }
    if(replay){ stopReplay(); return true; }
    if(pin){ pin=null; updateHighlight(); renderReadout(); dirty=true; return true; }
    if(cam.k>1.05){ home(); return true; }
    return false;
  }
  /* 图例浮层 */
  const lg=$('lmLegBtn'); if(lg)lg.onclick=()=>root.classList.toggle('legend-on');

  /* ───────── 指令入口：命令面板（回放等）与 #loom:… hash 共用，无网络轮询 */
  function cmd(s){
    const P=new URLSearchParams(s);
    if(P.has('layer')&&X.setLayer)X.setLayer(P.get('layer'));
    if(P.has('lowmotion')&&X.setLowMotion)X.setLowMotion(P.get('lowmotion')==='1');
    if(!M&&!loading)return;
    const run=()=>{
      if(P.has('instant')){ intro=null; nowX=1e9; dirty=true; }
      if(P.has('home')){ Object.assign(tgt,{k:1,tx:0,ty:0}); Object.assign(cam,tgt); anim=null; closeCard(); pin=null; updateHighlight(); dirty=true; }
      if(P.has('zoom')){ /* zoom=k,距此刻小时数,泳带key：以该时刻为中心、按倍率直接置镜 */
        const [kk,hh,lk]=P.get('zoom').split(',');
        const k2=+kk||2, xc=warp.u(M.T1-(+hh||0)*3600e3)*Wp;
        const ln=lk?L.lanes.find(l=>l.key===lk):null, yc=ln?(ln.y0+ln.y1)/2:Hp/2;
        const c={k:k2,tx:Wp/2-xc*k2,ty:Hp/2-yc*KY(k2)}; clampCam(c);
        Object.assign(tgt,c); Object.assign(cam,c); anim=null; inertia=null; dirty=true;
      }
      if(P.has('k')){ const k2=+P.get('k'); zoomAt(PL+Wp*(+P.get('fx')||0.5),PT+Hp*(+P.get('fy')||0.5),k2); Object.assign(cam,tgt); dirty=true; }
      if(P.has('focus')){ const th=threads.find(t=>t.title.includes(P.get('focus'))); if(th)focusThread(th); }
      if(P.has('open')){ const m2=P.get('open'); const o=nodes.find(o=>o.n.title.includes(m2)&&o.kind===0)||nodes.find(o=>o.n.title.includes(m2)); if(o)openCard(o); }
      if(P.has('openBig')){ /* 打开当前视窗内最重要、带传导链的主线结点 */
        const vis=nodes.filter(o=>o.kind===0&&sx(o.x)>PL+40&&sx(o.x)<W-PR-60&&sy(o.y)>PT&&sy(o.y)<H-PB).sort((a,b)=>(b.n.ch.length?1:0)-(a.n.ch.length?1:0)||b.imp-a.imp);
        if(vis[0])openCard(vis[0]);
      }
      if(P.has('hover')){ const [hx,hy]=P.get('hover').split(',').map(Number); mouse={x:hx,y:hy}; pick(); }
      if(P.has('replay')){ startReplay(); const f=+P.get('replay'); if(replay&&f>0)replay.t0=performance.now()-f*REPLAY_S*1000; }
      if(P.has('stop'))stopReplay();
      if(P.has('esc'))escape();
      if(P.has('reload'))load('open');
    };
    if(loading)loading.then(()=>setTimeout(run,60)); else run();
  }

  const api={sync,frame,escape,cmd,home,startReplay,stopReplay,reload:()=>load('open'),
    get shown(){ return shown; }, get meta(){ return meta; }, get M(){ return M; }};
  window.__loom=api; /* 调试钩子 */
  return api;
}
