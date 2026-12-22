/* ================= 导演模式 AI DIRECTOR =================
   AI 的回答不是字墙，而是编排【真实雷达舞台】：推镜头到事件簇、压暗其余、紫色光笔画因果链、
   就地生长小图、下三分之一宋体字幕，最后定格观点卡。
   流水线：提问 → 舞台清单 prompt → 用户模型流（JSONL 指令）→ 严格校验（id 必须在清单里）→ 编排器（节奏由编排器定）→ 舞台。
   AI 不可用 / 402 / 超时 → 同一套 DSL 的离线剧本（director-scripts.js，真实数据确定性生成）。
   主程序内部对象经 initDirector(deps) 注入（避免循环依赖）：state、P、clusterSize、sectAngNow、用户模型流、收件箱等。yushangAiReady/yushangAiChat 须由主程序接到仅用用户 Key 的网关。
   续演式追问：一「场」session = 多「幕」act。定格后再问 = 同场下一幕：不回全景、上一幕淡为残影、
   AI 只收前 ≤3 幕的结构化摘要（问题 / 结论 / 点亮簇 / 因果链 / 关键数字），token 基本不随幕数增长。 */
import { drawChart, chartSize } from './director-charts.js';
import { buildPresets, offlineScript, offlineFollowups, pointQ, relevance, clip } from './director-scripts.js';

/* ---------- 纯函数（scripts/test-pure.mjs 按名抽取单测） ---------- */
const DIR_OPS=new Set(['dim','focus','highlight','link','annotate','chart','caption','verdict','reset']);
export function cleanTitle(s){
  s=String(s||'').replace(/\s+/g,' ').trim();
  const br=s.match(/^【([^】]{4,})】/);
  if(br)s=br[1];
  s=s.replace(/^(财联社|格隆汇|金十数据)?\d+月\d+日(电|讯)[，,]\s*/,'').replace(/^市场消息[：:]\s*/,'').replace(/^据报道[，,]?\s*/,'');
  return s.trim();
}
/* 模型给的 id 容错归一：c7→c07、sh600519→t:600519、裸代码补前缀、t:/i: 互换 */
export function normId(S,id){
  if(typeof id!=='string')return null;
  id=id.trim();
  if(S.byId[id])return id;
  const tries=['t:'+id,'i:'+id,'s:'+id,'m:'+id,id.replace(/^(sh|sz|bj)(\d{6})$/,'t:$2'),id.replace(/^t:/,'i:'),id.replace(/^i:/,'t:'),
    id.replace(/^[ti]:(sh|sz|bj)(\d{6})$/,'t:$2')];
  if(/^c\d$/.test(id))tries.push('c0'+id.slice(1));
  for(const t of tries)if(S.byId[t])return t;
  return null;
}
/* 严格校验：返回 {cmd} 或 {err}。清单外 id、未知指令、不可画图的代码一律丢弃 */
export function validate(S,c){
  if(!c||typeof c!=='object'||!DIR_OPS.has(c.op))return {err:'未知指令 '+(c&&c.op)};
  const o={op:c.op};
  switch(c.op){
    case 'dim': o.level=Math.max(.12,Math.min(1,+c.level||.3)); break;
    case 'reset': break;
    case 'focus':{ const id=normId(S,c.target||c.id); if(!id)return {err:'focus 目标不存在 '+(c.target||c.id)}; o.target=id; break; }
    case 'highlight':{
      const raw=Array.isArray(c.ids)?c.ids:[c.ids||c.id];
      const ids=[...new Set(raw.map(x=>normId(S,x)).filter(x=>x&&S.byId[x].kind!=='all'))].slice(0,4);
      if(!ids.length)return {err:'highlight 无有效 id '+JSON.stringify(raw)};
      o.ids=ids; break;
    }
    case 'link':{
      const a=normId(S,c.from), b=normId(S,c.to);
      if(!a||!b)return {err:'link 端点不存在 '+c.from+'→'+c.to};
      if(a===b)return {err:'link 自环'};
      if(S.byId[a].kind==='all'||S.byId[b].kind==='all')return {err:'link 端点不可为 all'};
      o.from=a; o.to=b; o.label=clip(String(c.label||''),10); break;
    }
    case 'annotate':{
      const id=normId(S,c.id||c.target);
      if(!id||S.byId[id].kind==='all')return {err:'annotate 目标不存在 '+(c.id||c.target)};
      if(!c.text)return {err:'annotate 无文本'};
      o.id=id; o.text=clip(String(c.text),26); break;
    }
    case 'chart':{
      const kind=c.kind==='line'||c.kind==='series'||c.kind==='minute'?'intraday':c.kind==='candle'?'kline':c.kind;
      if(!['intraday','kline','bars'].includes(kind))return {err:'chart 类型不支持 '+c.kind};
      o.kind=kind;
      if(kind==='bars'){
        const s=c.series||c.code;
        if(!['boards','breadth','indices'].includes(s))return {err:'bars 数据集不存在 '+s};
        if(s!=='indices'&&!S.hasBreadth)return {err:'宽度数据未就绪'};
        o.series=s;
      }else{
        let code=String(c.code||c.series||'').trim().replace(/^[ti]:/,'');
        if(!S.chartable.has(code)){ const m=code.match(/^(sh|sz|bj)(\d{6})$/i); if(m&&S.chartable.has(m[2]))code=m[2]; }
        if(!S.chartable.has(code))return {err:'不可画图 '+code};
        o.code=code;
      }
      o.anchor=normId(S,c.anchor)||null; break;
    }
    case 'caption':{ const t=String(c.text||'').trim(); if(!t)return {err:'空字幕'}; o.text=clip(t,60); break; }
    case 'verdict':{
      o.headline=clip(String(c.headline||c.title||'').trim(),22);
      o.stance=Math.max(-1,Math.min(1,+c.stance||0));
      o.points=(Array.isArray(c.points)?c.points:[]).map(x=>clip(String(x),30)).filter(Boolean).slice(0,3);
      if(!o.headline)return {err:'verdict 无结论'};
      o.followups=cleanFollowups(c.followups||c.next,S.hay||'',[]);
      o.evidence=[...new Set((Array.isArray(c.evidence)?c.evidence:[]).map(x=>normId(S,x)).filter(x=>x&&S.byId[x].kind==='cluster'))].slice(0,4);
      break;
    }
  }
  return {cmd:o};
}
/* 各指令占用的时间轴（ms）：镜头给足弹簧时间、字幕按阅读时长驻留；低动效整体提速 */
export function holdOf(c,reduced){
  const f=reduced?.6:1;
  switch(c.op){
    case 'dim': return 380;
    case 'reset': return 900;
    case 'focus': return 1500*f;
    case 'highlight': return (850+c.ids.length*260)*f;
    case 'link': return 1350*f;
    case 'annotate': return (650+c.text.length*34)*f;
    case 'chart': return 1600*f;
    case 'caption': return Math.max(2300,Math.min(5600,900+c.text.length*118));
    default: return 0;
  }
}
/* 一行文本 → 0..n 个指令对象（容忍代码块围栏、行内多对象、前后杂字） */
export function parseLine(line){
  const s=String(line||'').trim().replace(/^```(json|jsonl)?/,'').replace(/```$/,'').trim();
  if(!s)return [];
  const out=[];
  let depth=0,st=-1,inStr=false,esc=false;
  for(let i=0;i<s.length;i++){
    const ch=s[i];
    if(inStr){ if(esc)esc=false; else if(ch==='\\')esc=true; else if(ch==='"')inStr=false; continue; }
    if(ch==='"')inStr=true;
    else if(ch==='{'){ if(depth===0)st=i; depth++; }
    else if(ch==='}'){ depth--; if(depth===0&&st>=0){ try{out.push(JSON.parse(s.slice(st,i+1)));}catch(e){} st=-1; } if(depth<0)depth=0; }
  }
  return out;
}
/* 推荐追问严格校验：问句（？结尾或含疑问词）、5~24 字、与舞台相关（市场词 / 与舞台文本共享双字）、无裸 id/标记、去重，最多 3 条 */
const FU_Q=/为什么|为何|怎么|怎样|如何|哪些|哪个|哪只|哪里|多少|是否|会不会|能不能|能否|有没有|要不要|还会|吗|呢|什么/;
const FU_MKT=/A股|港股|美股|指数|板块|行业|扇区|持仓|自选|个股|股价|龙头|涨|跌|利好|利空|传导|影响|行情|估值|政策|风险|主线|市场|情绪|外盘|汇率|原油|油价|黄金|美债|利率|降息|加息|关税/;
export function cleanFollowups(list,hay,asked){
  const norm=x=>String(x).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g,'');
  const seen=new Set((asked||[]).map(norm)), out=[];
  for(let s of (Array.isArray(list)?list:[])){
    if(s&&typeof s==='object')s=s.q||s.text;
    if(typeof s!=='string')continue;
    s=s.replace(/\s+/g,'').replace(/^(\d+|[一二三])[.、．)）:：]/,'').replace(/^[-•·*"'“‘]+|["'”’]+$/g,'').replace(/\?$/,'？');
    if(/[{}<>\[\]\\|]|https?:|(^|[^A-Za-z])[ctiCTI]:?\d{2}/.test(s))continue;
    if(!/？$/.test(s)){ if(!FU_Q.test(s))continue; s+='？'; }
    if(s.length<5||s.length>24)continue;
    const core=norm(s).replace(new RegExp(FU_Q.source,'g'),'');
    let rel=FU_MKT.test(s);
    for(let i=0;!rel&&hay&&i+2<=core.length;i++)if(hay.includes(core.slice(i,i+2)))rel=true;
    if(!rel)continue;
    const k=norm(s); if(seen.has(k))continue; seen.add(k);
    out.push(s); if(out.length>=3)break;
  }
  return out;
}
/* 幕摘要：关键数字（带 % 或小数、或 ≥2 位数） */
export function keyNums(texts){
  const out=[];
  for(const t of texts)for(const m of String(t||'').matchAll(/[+\-−]?\d+(?:\.\d+)?%?/g)){
    const x=m[0]; if(!/[%.]/.test(x)&&x.replace(/\D/g,'').length<2)continue;
    if(!out.includes(x))out.push(x);
  }
  return out;
}
/* 一幕 → 一行结构化摘要（≤440 字）：问题 / 结论 / 要点 / 点亮簇 / 因果链 / 关键数字 */
export function actSummary(a,n){
  const v=a.verdict||{}, st=+v.stance||0;
  const lit=(a.lit||[]).slice(0,4).map(x=>x.id+'「'+clip(x.title,12)+'」').join(' ');
  const lk=(a.links||[]).slice(0,4).map(l=>l.from+'→'+l.to+(l.label?'「'+l.label+'」':'')).join('；');
  const nums=keyNums([v.headline,...(v.points||[]),...(a.captions||[])]).slice(0,6).join(' ');
  return clip('第'+n+'幕｜问：'+clip(a.q,40)+'｜结论：'+(v.headline||'—')+'（stance '+(st>0?'+':'')+st.toFixed(2)+'）｜要点：'+((v.points||[]).map(p=>clip(p,24)).join('；')||'—')+
    '｜点亮：'+(lit||'—')+'｜因果：'+(lk||'—')+'｜数字：'+(nums||'—'),440);
}
/* 续演上下文：只取最近 max（默认 3）幕的摘要 → 上下文长度有上界 */
export function buildContext(acts,max){
  const A=acts||[], L=A.slice(-(max||3)), base=A.length-L.length;
  return L.map((a,i)=>actSummary(a,base+i+1)).join('\n');
}
/* 标签候选位：锚点四周（右/右上/右下/左…/上/下）× 近中远三圈；锚点在画面右侧时左侧优先 */
export function candsAround(ax,ay,r,w,h,gap,left){
  const out=[];
  for(const m of [1,2.3,4]){
    const G=r*m+gap, g7=G*.7;
    const R={x:ax+G,y:ay-h/2}, RU={x:ax+g7,y:ay-h-g7}, RD={x:ax+g7,y:ay+g7};
    const L={x:ax-G-w,y:ay-h/2}, LU={x:ax-g7-w,y:ay-h-g7}, LD={x:ax-g7-w,y:ay+g7};
    out.push(...(left?[L,LU,LD,R,RU,RD]:[R,RU,RD,L,LU,LD]),{x:ax-w/2,y:ay-G-h},{x:ax-w/2,y:ay+G});
  }
  return out;
}
/* 贪心摆放：按优先级逐个取第一个「在边界内且不碰已占矩形」的候选（上一帧的候选优先 → 防抖动）；全不行 → 折叠 */
export function placeLabels(boxes,fixed,bounds,pad){
  pad=pad||0;
  const placed=(fixed||[]).slice(), res=new Map();
  const hit=r=>{ for(const o of placed)if(r.x<o.x+o.w&&r.x+r.w>o.x&&r.y<o.y+o.h&&r.y+r.h>o.y)return true; return false; };
  const inB=(x,y,w,h)=>!bounds||(x>=bounds.x&&y>=bounds.y&&x+w<=bounds.x+bounds.w&&y+h<=bounds.y+bounds.h);
  for(const b of boxes){
    const n=b.cands.length, order=[];
    if(b.prev!=null&&b.prev>=0&&b.prev<n)order.push(b.prev);
    for(let i=0;i<n;i++)if(i!==b.prev)order.push(i);
    let pick=-1;
    for(const i of order){
      const c=b.cands[i], r={x:c.x-pad,y:c.y-pad,w:b.w+pad*2,h:b.h+pad*2};
      if(inB(c.x,c.y,b.w,b.h)&&!hit(r)){ pick=i; placed.push(r); break; }
    }
    res.set(b.id,pick<0?{fold:true}:{x:b.cands[pick].x,y:b.cands[pick].y,cand:pick});
  }
  return res;
}
/* 定格构图可用区：观点卡左侧（卡片实际矩形 vr），上避状态胶囊、下避输入条 */
export function freeArea(w,h,vr,m){
  const R=vr?Math.min(w-m.r,vr.x-m.gap):w-m.r;
  return {x:m.l,y:m.t,w:Math.max(R-m.l,160),h:Math.max(h-m.b-m.t,160)};
}
/* 把 world 包围盒放进屏幕区域 area：返回相机中心（world）与缩放 */
export function fitCam(box,area,w,h,kMin,kMax,fill){
  const bw=Math.max(box.x1-box.x0,1), bh=Math.max(box.y1-box.y0,1);
  const k=Math.max(kMin,Math.min(kMax,Math.min(area.w/bw,area.h/bh)*(fill||.85)));
  const cx=(box.x0+box.x1)/2, cy=(box.y0+box.y1)/2, sx=area.x+area.w/2, sy=area.y+area.h/2;
  return {x:cx-(sx-w/2)/k,y:cy-(sy-h/2)/k,k};
}

/* ---------- 常量 / 小工具 ---------- */
const TAU=Math.PI*2, VIOLET='167,155,250', GOLD='217,179,108', STEEL=[150,176,214], REDA=[242,96,107], GREENA=[62,211,163];
const cl=(v,a,b)=>Math.max(a,Math.min(b,v)), lp=(a,b,t)=>a+(b-a)*t;
const easeOut=t=>1-Math.pow(1-cl(t,0,1),3);
const easeInOut=t=>{ t=cl(t,0,1); return t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2; };
const f2=v=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(2)+'%';
const sgn=v=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(2);
const MKNAME={cn:'A股核心',outer:'外盘',macro:'全球宏观'};
const IDX_SHORT={sh000001:'上证',sz399001:'深成指',sz399006:'创业板',hkHSI:'恒指',hkHSTECH:'恒生科技',usIXIC:'纳指',usINX:'标普'};
/* 指数节点在盘心的固定席位（world 半径占比 f × 角度）：A股内圈上半、港美外圈两侧，避开盘心状态读数 */
const IDX_SEAT={sh000001:[.11,-150],sz399001:[.11,-90],sz399006:[.11,-30],hkHSI:[.148,165],hkHSTECH:[.148,130],usIXIC:[.148,50],usINX:[.148,15]};
const ORBIT=.18;
function sentRGB(s){
  if(s==null||Math.abs(s)<.1)return STEEL.join(',');
  const k=cl(Math.abs(s)*1.5,.35,1), to=s>0?REDA:GREENA;
  return STEEL.map((v,i)=>Math.round(lp(v,to[i],k))).join(',');
}
const pctRGB=p=>p==null||Math.abs(p)<.005?'154,169,192':p>0?REDA.join(','):GREENA.join(',');
function hash01(str){ let h=2166136261; for(let i=0;i<str.length;i++){ h^=str.charCodeAt(i); h=Math.imul(h,16777619); } return (h>>>0)/4294967295; }
/* 临界阻尼弹簧（解析步进，任意 dt 稳定） */
function spring(s,target,omega,dt){
  const x=s.v0-target,v=s.vel,e=Math.exp(-omega*dt),c=v+omega*x;
  s.v0=target+(x+c*dt)*e; s.vel=(v-omega*c*dt)*e;
}
const bjNow=()=>{ const d=new Date(Date.now()+8*3600e3); return d.toISOString().slice(0,16).replace('T',' '); };
const fmtT=t=>{ const d=new Date(t+8*3600e3); return d.toISOString().slice(5,16).replace('T',' '); };

let X=null;           /* 注入的主程序依赖 */
const $=s=>document.querySelector(s);
const low=()=>!!(X&&X.lowMotion());

/* ================= 真实行情取数（腾讯：批量快照 / 5 日分时 / 日 K；5 分钟缓存） ================= */
const DC={q:{},m:{},k:{}};
const symFor=code=>/^(sh|sz|bj|hk|us)/.test(code)?code:X.symOf(code);
async function fetchQt(syms){
  syms=[...new Set(syms.filter(Boolean))].filter(s=>!DC.q[s]||Date.now()-DC.q[s].at>300e3);
  for(let i=0;i<syms.length;i+=60){
    const txt=await X.httpText('GET','https://qt.gtimg.cn/q='+syms.slice(i,i+60).join(','),{});
    for(const m of String(txt).matchAll(/v_(\w+)="([^"]*)"/g)){
      const f=m[2].split('~');
      if(f.length>32&&+f[3]>0)DC.q[m[1]]={name:String(f[1]).replace(/[<>"'`\u0000-\u001f]/g,'').slice(0,40),price:+f[3],prev:+f[4],time:String(f[30]).replace(/\D/g,'').slice(0,14),pct:+f[32],at:Date.now()}; /* K6：第三方字段净化 */
    }
  }
}
function qtOf(code){ const q=DC.q[symFor(code)]; return q||null; }
function fetchMin5(code){
  const c=DC.m[code];
  if(c&&Date.now()-c.at<300e3)return c.p;
  const sym=symFor(code);
  const p=X.httpText('GET','https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+sym,{}).then(txt=>{
    const d=JSON.parse(txt), x=d&&d.data&&d.data[sym];
    const days=(x&&Array.isArray(x.data)?x.data:[]).filter(e=>e&&e.data&&e.data.length).slice(0,5).reverse();
    if(!days.length)throw new Error('无分时');
    const pts=[],breaks=[];
    for(const e of days){
      breaks.push({i:pts.length,label:String(e.date).slice(4,6)+'/'+String(e.date).slice(6,8)});
      for(const r of e.data){ const v=+String(r).split(' ')[1]; if(v>0)pts.push(v); }
    }
    const q=x.qt&&x.qt[sym];
    if(q&&q.length>32)DC.q[sym]={name:q[1],price:+q[3],prev:+q[4],time:q[30],pct:+q[32],at:Date.now()};
    const last=days[days.length-1];
    return {pts,breaks,prev:+last.prec||null,pct:q?+q[32]:null,name:q?q[1]:code,d0:breaks[0].label,d1:breaks[breaks.length-1].label};
  });
  DC.m[code]={at:Date.now(),p};
  p.catch(()=>{ delete DC.m[code]; });
  return p;
}
function fetchK(code){
  const c=DC.k[code];
  if(c&&Date.now()-c.at<300e3)return c.p;
  const sym=symFor(code);
  const p=X.httpText('GET','https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+sym+',day,,,60,qfq',{}).then(txt=>{
    const d=JSON.parse(txt), x=d&&d.data&&d.data[sym];
    const arr=x&&(x.qfqday||x.day);
    if(!arr||arr.length<5)throw new Error('无K线');
    const q=x.qt&&x.qt[sym];
    return {rows:arr.map(r=>[r[0],+r[1],+r[2],+r[3],+r[4]]),name:q&&q[1]||code,pct:q&&q.length>32?+q[32]:null};
  });
  DC.k[code]={at:Date.now(),p};
  p.catch(()=>{ delete DC.k[code]; });
  return p;
}

/* ================= 舞台清单：主程序真实状态 → 可寻址对象（簇 cNN / 标的 t: / 指数 i: / 扇区 s: / 市场环 m:） ================= */
function breadthNorm(){
  const d=X.breadth(); if(!d||!d.total)return null;
  const src=(d.industries&&d.industries.length?d.industries:[...(d.up||[]),...(d.down||[])]).filter(x=>x&&x.name&&x.mean!=null&&(x.count==null||x.count>=5));
  const seen=new Set(), inds=src.filter(x=>!seen.has(x.name)&&seen.add(x.name)).map(x=>({name:x.name,mean:+x.mean})).sort((a,b)=>b.mean-a.mean);
  return {adv:d.adv,dec:d.dec,flat:d.flat,total:d.total,asOf:d.asOf,inds};
}
function buildStage(){
  const st=X.state;
  const vote=n=>n==='cn'?'cn':(n==='hk'||n==='us')?'outer':'macro';
  let ents=st.clusters.filter(c=>c.fa>.5&&c.items&&c.items.some(x=>x&&!x.sim)).map(c=>{
    const items=c.items.filter(x=>x&&!x.sim).sort((a,b)=>b.imp-a.imp||b.time-a.time), top=items[0];
    const ss=items.filter(x=>x.sentSrv), w=ss.reduce((a,x)=>a+x.imp,0);
    const sent=w?ss.reduce((a,x)=>a+x.sent*x.imp,0)/w:null;
    const tkc={};
    for(const x of items)for(const t of (x.tickers||[]))if(t&&t.code)tkc[t.code]=(tkc[t.code]||0)+1;
    const tk=Object.entries(tkc).sort((a,b)=>b[1]-a[1]).map(e=>e[0]).slice(0,4);
    const title=cleanTitle(items.map(i=>i.storyTitle).find(Boolean)||top.title);
    const chainNodes=[];
    for(const x of items)for(const h of (x.chain||[])){ const nm=typeof h==='string'?h:(h&&(h.n||h.name||h.node||h.label)); if(nm&&chainNodes.length<4&&!chainNodes.includes(nm))chainNodes.push(String(nm)); }
    const mk=vote(c.market), srcs=[...new Set(items.map(x=>x.src).filter(Boolean))];
    const yushangImp=Math.max(...items.map(x=>x.imp)), yushangLatest=Math.max(...items.map(x=>x.time));
    const score=yushangImp*2.2+Math.log2(items.length+1)*1.1+(sent!=null?Math.abs(sent)*1.2:0)+Math.min(srcs.length,4)*.35+(Date.now()-yushangLatest<6*3600e3?.6:0);
    return {kind:'cluster',c,key:c.key,items,top,title,short:clip(title,22),sent,n:items.length,impMax:yushangImp,mk,mkName:MKNAME[mk],sec:c.sec,tk,srcs,t1:yushangLatest,
      chainNodes,spill:mk!=='cn'&&items.some(i=>i.spill||(i.impacts||[]).indexOf('market.cn_equity')>=0),score};
  });
  ents.sort((a,b)=>b.score-a.score||b.t1-a.t1);
  const seen=new Set();
  ents=ents.filter(e=>{ const k=e.title.replace(/[^\u4e00-\u9fa5\w]/g,'').slice(0,12); if(seen.has(k))return false; seen.add(k); return true; }).slice(0,90);
  const S={byId:{},clusters:ents,tickers:{},indices:[],chartable:new Set(),hasBreadth:false};
  ents.forEach((e,i)=>{ e.id='c'+String(i+1).padStart(2,'0'); e.rank=i; S.byId[e.id]=e; });
  /* 指数：跑马灯里带腾讯代码的指数（美股指数腾讯分时不可取，只作节点不作图） */
  for(const q of st.quotes){
    if(!q.tx||!IDX_SEAT[q.tx])continue;
    const [f,deg]=IDX_SEAT[q.tx];
    const e={kind:'index',id:'i:'+q.tx,key:q.tx,label:q.name,short:IDX_SHORT[q.tx]||q.name,price:q.real?q.v:null,pct:q.real&&q.chg!=null?+q.chg:null,a:deg*Math.PI/180,f,cn:/^s[hz]/.test(q.tx)};
    S.indices.push(e); S.byId[e.id]=e;
    if(!/^us/.test(q.tx))S.chartable.add(q.tx);
  }
  S.cnIdx=S.indices.filter(i=>i.cn); S.extIdx=S.indices.filter(i=>!i.cn);
  S.idx=k=>S.byId['i:'+k]||null;
  /* 标的：持仓 + 自选（自选轨道，按关联簇的扇区摆角）+ 簇内高频标的（卫星，挂在宿主簇外侧） */
  const held=new Set(st.positions.map(p=>p.code));
  const orbitL=[...st.positions,...st.watch.filter(w=>!held.has(w.code))].slice(0,14);
  const secOf=code=>{ const e=ents.find(e=>e.tk.includes(code)); return e?e.sec:null; };
  const bySec={};
  for(const w of orbitL){ const s=secOf(w.code)||'#'+Math.floor(hash01(w.code)*10); (bySec[s]=bySec[s]||[]).push(w); }
  for(const s in bySec){
    const L=bySec[s], a0=s[0]==='#'?(+s.slice(1))*TAU/10:X.sectAngNow(s);
    L.forEach((w,i)=>{
      const e={kind:'ticker',id:'t:'+w.code,code:w.code,name:String(w.name||w.code).replace(/\s+/g,''),held:held.has(w.code),orbit:true,
        a:a0+(i-(L.length-1)/2)*.16,pct:w.real&&w.chg!=null?w.chg*100:null,price:w.realPx||null,cost:w.cost,shares:w.shares};
      S.tickers[w.code]=e; S.byId[e.id]=e;
    });
  }
  const satN={};
  for(const c of ents.slice(0,60))for(const code of c.tk){
    if(S.tickers[code]||!/^(\d{6}|\d{5}|[A-Z]{1,5})$/.test(code))continue;
    const k=(satN[c.id]=(satN[c.id]||0)+1); if(k>2)continue;
    const e={kind:'ticker',id:'t:'+code,code,name:code,orbit:false,host:c.id,da:(k-1.5)*.08,df:.075+k*.012,pct:null};
    S.tickers[code]=e; S.byId[e.id]=e;
  }
  for(const code in S.tickers)if(/^(\d{6}|\d{5})$/.test(code))S.chartable.add(code);
  for(const s of Object.keys(st.sectT||{}))S.byId['s:'+s]={kind:'sector',id:'s:'+s,name:s};
  for(const m of ['cn','outer','macro'])S.byId['m:'+m]={kind:'ring',id:'m:'+m,mk:m,label:MKNAME[m]};
  S.byId.all={kind:'all',id:'all'};
  S.breadth=breadthNorm(); S.hasBreadth=!!(S.breadth&&S.breadth.inds.length);
  S.holdings=(st.positions.length?st.positions:st.watch).slice(0,4).map(w=>S.tickers[w.code]).filter(Boolean);
  S.hay=stageHay(S);
  return S;
}
/* 舞台文本（推荐追问「与舞台相关」校验用）：簇标题 + 标的名 + 指数 / 扇区名 */
function stageHay(S){
  return [...S.clusters.slice(0,60).map(e=>e.title+' '+e.sec),...Object.values(S.tickers).map(t=>t.name),...S.indices.map(i=>i.label+' '+i.short),
    ...Object.keys(S.byId).filter(k=>k.startsWith('s:')).map(k=>k.slice(2))].join(' ');
}
/* 快照回填：清单里标的/指数的名称、价格、涨跌幅（腾讯批量快照，2.5s 超时即放弃） */
async function enrichQuotes(S){
  const syms=[...Object.keys(S.tickers).map(c=>X.symOf(c)),...S.indices.map(i=>i.key)];
  try{ await Promise.race([fetchQt(syms),new Promise(r=>setTimeout(r,2500))]); }catch(e){}
  for(const code in S.tickers){
    const t=S.tickers[code], q=qtOf(code); if(!q)continue;
    if(!t.orbit||t.name===t.code)t.name=q.name.replace(/\s+/g,'');
    if(t.pct==null)t.pct=q.pct; if(!t.price)t.price=q.price;
  }
  for(const i of S.indices){ const q=DC.q[i.key]; if(q){ if(i.pct==null)i.pct=q.pct; if(i.price==null)i.price=q.price; } }
  S.hay=stageHay(S);
  const q0=DC.q.sh000001;
  S.lastTrade=q0&&q0.time?String(q0.time).slice(4,6).replace(/^0/,'')+'/'+String(q0.time).slice(6,8).replace(/^0/,''):null;
}

/* ================= 舞台（驱动主程序雷达：相机 / 压暗 / 光笔 / 就地卡片与小图） ================= */
const bez=(G,t)=>{ const u=1-t; return {x:u*u*G.A.x+2*u*t*G.C.x+t*t*G.B.x,y:u*u*G.A.y+2*u*t*G.C.y+t*t*G.B.y}; };
class Show{
  constructor(S){
    this.S=S; this.hl=new Map(); this.links=[]; this.notes=new Map(); this.items=new Map(); this.charts=[];
    this.focusId=null; this.follow=null; this.beatIds=new Set(); this.sectorGlow=new Map(); this.beat=0; this.cands=null;
    this.dimT=1; this.dim={v0:1,vel:0}; this.showT=1; this.show={v0:0,vel:0}; this.pull=0; this.camFree=false; this.freeze=false;
    /* 残影：上一幕的点亮 / 光笔 / 标的节点 + 簇卡（仅保留上一幕，更早的清掉） */
    this.gItems=new Map(); this.ghost={hl:new Set(),links:[],nodes:new Set(),t0:0};
    this.vRect=null; this.barRect=null; this.obstAt=0; this.hot=[]; this.labCand=new Map(); this.mouse=null;
    this.w=X.stage.clientWidth; this.h=X.stage.clientHeight;
    this.syncCam();
  }
  /* 相机弹簧从主程序当前视角起步（开场 / 用户拖拽接管后续演） */
  syncCam(){
    const v=X.state.view;
    this.cam={x:{v0:-v.tx/v.k,vel:0},y:{v0:-v.ty/v.k,vel:0},z:{v0:Math.log(v.k),vel:0}};
    this.tgt={x:this.cam.x.v0,y:this.cam.y.v0,z:this.cam.z.v0}; this.pull=0; this.camFree=false;
  }
  /* ---- 坐标：world（雷达 px，盘心原点）→ stage 屏幕 ---- */
  posOf(id){
    const e=this.S.byId[id], R=X.state.R; if(!e)return null;
    switch(e.kind){
      case 'cluster': return X.P(e.c.a,e.c.f,R);
      case 'ticker': if(e.host){ const h=this.S.byId[e.host].c; return X.P(h.a+e.da,Math.min(h.f+e.df,.99),R); } return X.P(e.a,ORBIT,R);
      case 'index': return X.P(e.a,e.f,R);
      case 'sector': return X.P(X.sectAngNow(e.name),.64,R);
      case 'ring': return X.P(-1.95,X.state.ringF[e.mk],R);
      default: return {x:0,y:0};
    }
  }
  ws(p){ const v=X.state.view; return {x:this.w/2+v.tx+p.x*v.k,y:this.h/2+v.ty+p.y*v.k}; }
  sizeOf(id){ const e=this.S.byId[id]; return (e&&e.kind==='cluster'?X.clusterSize(e.c):4.5)*X.state.view.k; }
  /* ---- 相机：world 中心 (x,y) + log 缩放；远距离先拉后推 ---- */
  aim(x,y,k,snap){
    const d=Math.hypot(x-this.tgt.x,y-this.tgt.y)/X.state.R;
    this.tgt={x,y,z:Math.log(cl(k,.8,3.2))};
    if(!low()&&!snap&&d>.25&&Math.exp(this.cam.z.v0)>1.4)this.pull=Math.min(.5,d*.6);
    if(snap||low()){ this.cam.x.v0=x; this.cam.y.v0=y; this.cam.z.v0=this.tgt.z; this.cam.x.vel=this.cam.y.vel=this.cam.z.vel=0; this.pull=0; }
  }
  focus(id){
    const e=this.S.byId[id]; if(!e)return;
    this.focusId=id; this.follow=null;
    if(e.kind==='all')return this.frameAll();
    if(e.kind==='ring'){ this.aim(0,0,1); return; }
    const z=e.kind==='cluster'?1.9:e.kind==='index'?2.7:e.kind==='ticker'?2.25:1.3;
    if(e.kind==='sector')this.sectorGlow.set(id,performance.now());
    this.follow={id,z};
    const t=this.followTgt(); this.aim(t.x,t.y,z);
  }
  /* 主体落在画面左侧 40%，右侧留给卡片与小图（簇会漂移：每帧重算） */
  followTgt(){ const p=this.posOf(this.follow.id), k=this.follow.z; return {x:p.x+(this.w*.10)/k,y:p.y+(this.h*.03)/k}; }
  frameAll(){ this.follow=null; this.aim(0,0,1); }
  safeRect(){ return {L:56,R:this.w-(this.freeze?420:290),T:74,B:this.h-160}; }
  /* 观点卡 / 输入条的实际矩形（stage 坐标）：构图可用区与标签避让的障碍物 */
  measure(){
    const el=X.el.verdict;
    this.vRect=el.classList.contains('on')?{x:el.offsetLeft,y:el.offsetTop-el.offsetHeight/2,w:el.offsetWidth,h:el.offsetHeight}:null;
    const sr=X.stage.getBoundingClientRect(), br=X.el.bar.getBoundingClientRect(), bl=sr.left+X.stage.clientLeft, bt=sr.top+X.stage.clientTop;
    this.barRect=br.width?{x:br.left-bl,y:br.top-bt,w:br.width,h:br.height}:null;
    this.obstAt=performance.now();
  }
  /* 定格构图：本幕参与者的包围盒放进观点卡左侧空白区（右侧再留一列给标签） */
  frameInvolved(){
    this.follow=null;
    const pts=[...this.involved()].map(id=>this.posOf(id)).filter(Boolean);
    if(!pts.length)return this.frameAll();
    let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;
    for(const p of pts){ x0=Math.min(x0,p.x); y0=Math.min(y0,p.y); x1=Math.max(x1,p.x); y1=Math.max(y1,p.y); }
    const m=X.state.R*.07, cx=(x0+x1)/2, cy=(y0+y1)/2;
    const box={x0:Math.min(x0,cx-m),y0:Math.min(y0,cy-m),x1:Math.max(x1,cx+m),y1:Math.max(y1,cy+m)};
    const bb=this.barRect?this.h-this.barRect.y+10:110;
    const A=freeArea(this.w,this.h,this.vRect,{l:36,t:60,r:24,b:bb,gap:26});
    const inner={x:A.x+24,y:A.y+26,w:Math.max(A.w-250,A.w*.5),h:A.h-52};
    const c=fitCam(box,inner,this.w,this.h,.85,2.2,.9);
    this.aim(c.x,c.y,c.k);
  }
  /* 镜头跟随：新登场对象落在安全画幅外 → 平滑重构图把「本拍主角 + 新对象」一起框进来 */
  keepInView(ids){
    for(const id of ids)this.beatIds.add(id);
    const pts=[...new Set([...this.beatIds,this.focusId])].filter(id=>id&&this.S.byId[id]&&this.S.byId[id].kind!=='all').map(id=>this.posOf(id)).filter(Boolean);
    if(!pts.length)return;
    const k=Math.exp(this.tgt.z), sr=this.safeRect();
    const toS=p=>({x:this.w/2+(p.x-this.tgt.x)*k,y:this.h/2+(p.y-this.tgt.y)*k});
    if(pts.every(p=>{ const s=toS(p); return s.x>sr.L&&s.x<sr.R&&s.y>sr.T&&s.y<sr.B; }))return;
    this.follow=null;
    let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;
    for(const p of pts){ x0=Math.min(x0,p.x); y0=Math.min(y0,p.y); x1=Math.max(x1,p.x); y1=Math.max(y1,p.y); }
    const bw=Math.max(x1-x0,20), bh=Math.max(y1-y0,20);
    const kk=cl(Math.min(k,(sr.R-sr.L)*.8/bw,(sr.B-sr.T)*.8/bh),.85,3);
    const sx=(sr.L+sr.R)/2, sy=(sr.T+sr.B)/2;
    this.aim((x0+x1)/2-(sx-this.w/2)/kk,(y0+y1)/2-(sy-this.h/2)/kk,kk);
  }
  setDim(l){ this.dimT=cl(l,.12,1); }
  involved(){
    const s=new Set(this.hl.keys());
    for(const l of this.links){ s.add(l.from); s.add(l.to); }
    for(const k of this.notes.keys())s.add(k);
    for(const c of this.charts)if(c.anchor)s.add(c.anchor);
    const fe=this.focusId&&this.S.byId[this.focusId];
    if(fe&&/cluster|ticker|index/.test(fe.kind))s.add(this.focusId);
    return s;
  }
  /* ---- 指令执行（由编排器调用） ---- */
  highlight(ids){
    const now=performance.now();
    ids.forEach((id,i)=>{
      if(!this.hl.has(id))this.hl.set(id,now+i*220);
      const e=this.S.byId[id];
      if(e.kind==='cluster')setTimeout(()=>{ if(sh===this)this.cardFor(id); },i*220+160);
      else if(e.kind==='sector')this.sectorGlow.set(id,now);
    });
  }
  link(from,to,label){
    const n=this.links.length, dur=low()?1:1150;
    for(const [id,dl] of [[from,0],[to,dur]]){
      const k=this.S.byId[id].kind;
      if(k==='cluster'&&!this.hl.has(id))setTimeout(()=>{ if(sh===this&&this.links.some(l=>l.from===id||l.to===id))this.highlight([id]); },dl);
      if(k==='sector')this.sectorGlow.set(id,performance.now());
    }
    this.links.push({from,to,label:clip(label||'',10),t0:performance.now(),dur,curv:(n%2?-1:1)*.22});
  }
  annotate(id,text,instant){
    const e=this.S.byId[id];
    if(!this.notes.has(id))this.notes.set(id,[]);
    this.notes.get(id).push(text);
    if(e.kind==='cluster'){ this.appendNote(this.cardFor(id,instant),text,instant); return; }
    let it=this.items.get('tag:'+id);
    if(!it){
      const el=document.createElement('div'); el.className='dir-tag';
      const name=e.kind==='ticker'?X.esc(e.name)+(e.name!==e.code?'<i>'+X.esc(e.code)+'</i>':''):e.kind==='index'?X.esc(e.label):e.kind==='sector'?X.esc(e.name)+' 扇区':X.esc(e.label||'');
      const pv=e.pct;
      el.innerHTML='<div class="tg-h"><b>'+name+'</b>'+(pv!=null?'<span class="pc" style="color:rgb('+pctRGB(pv)+')">'+(pv>0?'+':'')+pv.toFixed(2)+'%</span>':'')+'</div><div class="notes"></div>';
      it=this.addItem('tag:'+id,id,el,'tag',instant);
    }
    this.appendNote(it,text,instant);
  }
  appendNote(it,text,instant){
    const n=document.createElement('div'); n.className='note';
    n.innerHTML='<span class="pen">✦</span><span class="nt"></span>';
    it.el.querySelector('.notes').appendChild(n);
    const nt=n.querySelector('.nt');
    if(low()||instant)nt.textContent=text;
    else{ let k=0; const step=()=>{ nt.textContent=text.slice(0,++k); if(k<text.length)setTimeout(step,34); }; step(); } /* 光笔逐字书写 */
    it.h=0;
  }
  cardFor(id,instant){
    const key='card:'+id;
    if(this.items.has(key))return this.items.get(key);
    const g=this.gItems.get(key); if(g){ this.gItems.delete(key); g.el.remove(); } /* 残影簇在新一幕再登场：残影卡让位 */
    const c=this.S.byId[id];
    const el=document.createElement('div');
    el.className='dir-card '+(c.sent==null?'':c.sent>.1?'pos':c.sent<-.1?'neg':'');
    const src=c.srcs.length>1?clip(c.srcs[0],9)+' 等 '+c.srcs.length+' 源':clip(c.srcs[0]||'',12);
    const sentTxt=c.sent==null?'未标注':(c.sent>.1?'利好 ':c.sent<-.1?'利空 ':'中性 ')+sgn(c.sent);
    const imp=Math.max(0,Math.min(5,Math.round(c.impMax)));
    el.innerHTML='<div class="k"><span>'+c.mkName+' · '+X.esc(c.sec)+'</span><span>'+fmtT(c.t1)+'</span></div>'+
      '<div class="ttl">'+X.esc(clip(c.title,40))+'</div>'+
      '<div class="meta"><span class="imp">'+'▮'.repeat(imp)+'<i>'+'▮'.repeat(5-imp)+'</i></span><span>'+X.esc(src)+'</span><span>'+c.n+' 条</span><span class="st">'+sentTxt+'</span></div>'+
      '<div class="notes"></div>';
    return this.addItem(key,id,el,'card',instant);
  }
  chart(spec){
    const el=document.createElement('div'); el.className='dir-chart';
    el.innerHTML='<div class="ch-h"><b></b><span></span><em></em></div><canvas></canvas><div class="ch-f"></div>';
    const it=this.addItem('chart:'+this.charts.length+':'+Date.now(),spec.anchor,el,'chart');
    const rec={...spec,it,cv:el.querySelector('canvas'),t0:performance.now(),data:null,done:false};
    this.charts.push(rec);
    this.sizeChart(rec);
    chartData(this.S,spec).then(d=>{ rec.data=d; rec.t0=performance.now(); rec.done=false; this.metaChart(rec); this.sizeChart(rec); it.h=0; })
      .catch(()=>{ rec.data={err:'行情暂不可用'}; rec.done=false; this.metaChart(rec); });
    this.metaChart(rec);
    return rec;
  }
  sizeChart(rec){
    const {W,H}=chartSize(rec,rec.data), dpr=Math.min(devicePixelRatio||1,2);
    if(rec.cv.width!==W*dpr||rec.cv.height!==H*dpr){ rec.cv.width=W*dpr; rec.cv.height=H*dpr; rec.cv.style.width=W+'px'; rec.cv.style.height=H+'px'; }
    rec.dpr=dpr;
  }
  metaChart(rec){
    const m=chartMeta(this.S,rec,rec.data), el=rec.it.el;
    el.querySelector('.ch-h b').textContent=m.title;
    el.querySelector('.ch-h span').textContent=m.sub;
    const em=el.querySelector('.ch-h em');
    em.textContent=m.pct!=null?(m.pct>0?'+':'')+m.pct.toFixed(2)+'%':''; em.style.color=m.pct!=null?'rgb('+pctRGB(m.pct)+')':'';
    el.querySelector('.ch-f').textContent=m.foot;
  }
  addItem(key,anchor,el,kind,instant){
    el.classList.add('dir-ov'); if(!instant)el.classList.add('enter');
    X.layer.appendChild(el);
    const now=performance.now();
    const it={key,anchor,el,kind,x:null,y:null,w:el.offsetWidth,h:el.offsetHeight,born:instant?now-1e3:now,beat:this.beat||0,cand:null};
    el._it=it;
    this.items.set(key,it);
    if(!instant)requestAnimationFrame(()=>requestAnimationFrame(()=>el.classList.remove('enter')));
    return it;
  }
  /* 节拍老化：上一拍的卡片收成紧凑标题签、小图退场——画面永远只有「此刻」的主角 */
  collapsePast(beat){
    this.beat=beat; this.beatIds=new Set();
    for(const [key,it] of [...this.items]){
      if(it.beat>=beat)continue;
      if(it.past){ if(it.beat<beat-1&&beat<1e8&&!it.old){ it.old=true; it.el.classList.add('old'); } continue; }
      it.past=true;
      if(it.kind==='chart'){
        it.el.classList.add('leave'); setTimeout(()=>it.el.remove(),420);
        this.items.delete(key); this.charts=this.charts.filter(c=>c.it!==it);
      }else{ it.el.classList.add('past'); it.h=0; }
    }
  }
  revealPast(){ for(const it of this.items.values())if(it.old){ it.old=false; it.el.classList.remove('old'); it.h=0; it.x=null; } }
  dropEl(el){ el.classList.add('leave'); setTimeout(()=>el.remove(),420); }
  clearOverlays(){
    for(const it of [...this.items.values(),...this.gItems.values()])this.dropEl(it.el);
    this.items.clear(); this.gItems.clear(); this.charts=[];
  }
  /* 清本幕（保留残影与镜头）：续演中 AI 失败降级离线剧本时用 */
  clearAct(){
    for(const it of this.items.values())this.dropEl(it.el);
    this.items.clear(); this.charts=[]; this.hl.clear(); this.links=[]; this.notes.clear(); this.sectorGlow.clear();
    this.beat=0; this.beatIds=new Set(); this.focusId=null; this.cands=null;
  }
  reset(){
    this.cands=null; this.beatIds=new Set(); this.hl.clear(); this.links=[]; this.notes.clear(); this.sectorGlow.clear();
    this.focusId=null; this.beat=0; this.clearOverlays(); this.setGhost(null); this.setDim(1); this.frameAll();
  }
  /* ---- 多幕：定格快照 / 恢复（翻页直接跳终态，不重播）/ 当前幕 → 残影 ---- */
  snapshot(){
    return {hl:[...this.hl.keys()],links:this.links.map(l=>({from:l.from,to:l.to,label:l.label,curv:l.curv})),
      notes:[...this.notes].map(([k,v])=>[k,v.slice()]),sectors:[...this.sectorGlow.keys()],focusId:this.focusId,
      cam:{x:this.tgt.x,y:this.tgt.y,z:this.tgt.z},dim:this.dimT};
  }
  setGhost(s){
    const ok=id=>this.S.byId[id];
    const ids=s?[...s.hl,...s.links.flatMap(l=>[l.from,l.to]),...s.notes.map(n=>n[0])]:[];
    this.ghost={hl:new Set(s?s.hl.filter(id=>ok(id)&&ok(id).kind==='cluster'):[]),links:s?s.links.filter(l=>ok(l.from)&&ok(l.to)).map(l=>({...l})):[],
      nodes:new Set(ids.filter(id=>ok(id)&&(ok(id).kind==='index'||ok(id).kind==='ticker'))),t0:performance.now()};
  }
  toGhost(){
    const s=this.snapshot();
    for(const it of this.gItems.values())this.dropEl(it.el);
    this.gItems=new Map();
    for(const [key,it] of this.items){
      if(it.kind==='card'){ Object.assign(it,{ghost:true,past:true,old:false,h:0,cand:null}); it.el.classList.remove('old','fold','peek'); it.el.classList.add('past','ghost'); this.gItems.set(key,it); }
      else this.dropEl(it.el);
    }
    this.items=new Map(); this.charts=[];
    this.hl.clear(); this.links=[]; this.notes.clear(); this.sectorGlow.clear();
    this.beat=0; this.beatIds=new Set(); this.focusId=null; this.follow=null; this.cands=null; this.freeze=false;
    this.setGhost(s);
  }
  restore(s,gs){
    for(const it of [...this.items.values(),...this.gItems.values()])it.el.remove();
    this.items=new Map(); this.gItems=new Map(); this.charts=[];
    this.hl.clear(); this.links=[]; this.notes.clear(); this.sectorGlow.clear(); this.beatIds=new Set(); this.cands=null;
    const t=performance.now()-8000;
    this.setGhost(gs); this.ghost.t0=t;
    for(const id of this.ghost.hl)if(!s.hl.includes(id)){
      const it=this.cardFor(id,true); this.items.delete(it.key);
      Object.assign(it,{ghost:true,past:true}); it.el.classList.add('past','ghost'); this.gItems.set(it.key,it);
    }
    for(const id of s.hl){ if(!this.S.byId[id])continue; this.hl.set(id,t); if(this.S.byId[id].kind==='cluster')this.cardFor(id,true); }
    for(const l of s.links)if(this.S.byId[l.from]&&this.S.byId[l.to])this.links.push({...l,t0:t,dur:1});
    for(const [id,txts] of s.notes)if(this.S.byId[id])for(const x of txts)this.annotate(id,x,true);
    for(const id of s.sectors)if(this.S.byId[id])this.sectorGlow.set(id,t);
    this.focusId=s.focusId; this.follow=null; this.beat=1e9;
    for(const it of this.items.values()){ it.past=true; it.el.classList.add('past'); it.h=0; }
    this.freeze=true;
    this.aim(s.cam.x,s.cam.y,Math.exp(s.cam.z),true);
    this.dimT=s.dim; this.dim.v0=s.dim; this.dim.vel=0;
  }
  /* ---- 每帧：弹簧 → 写主程序相机；压暗集合 → drawClusters ---- */
  step(now,dt,w,h){
    if(this.freeze&&(w!==this.w||h!==this.h||now-this.obstAt>600))this.measure();
    this.w=w; this.h=h; dt=Math.min(dt,.05);
    if(this.follow){ const t=this.followTgt(); this.tgt.x=t.x; this.tgt.y=t.y; }
    this.pull*=Math.exp(-dt/.55);
    const om=3.4;
    spring(this.cam.x,this.tgt.x,om,dt); spring(this.cam.y,this.tgt.y,om,dt); spring(this.cam.z,this.tgt.z-this.pull,om*.92,dt);
    spring(this.dim,this.dimT,3.2,dt); spring(this.show,this.showT,2.6,dt);
    if(!this.camFree){
      const k=Math.exp(this.cam.z.v0), v=X.state.view, tv=X.state.tview;
      v.k=tv.k=k; v.tx=tv.tx=-this.cam.x.v0*k; v.ty=tv.ty=-this.cam.y.v0*k;
    }
    const keys=new Set(), gk=new Set();
    for(const id of this.involved()){ const e=this.S.byId[id]; if(e&&e.kind==='cluster')keys.add(e.key); }
    for(const id of this.ghost.hl){ const e=this.S.byId[id]; if(e&&!keys.has(e.key))gk.add(e.key); }
    X.state.dirHi=keys; X.state.dirGhost=gk.size?gk:null; X.state.dirDim=this.dim.v0;
  }
  /* ---- 屏幕坐标绘制（雷达帧末尾、setTransform(dpr) 之后） ---- */
  draw(g,w,h,now){
    const sh0=this.show.v0;
    if(sh0>.01){ /* AI 紫色舞台底光 */
      const n3=g.createRadialGradient(w*.5,h*.5,0,w*.5,h*.5,Math.max(w,h)*.62);
      n3.addColorStop(0,'rgba('+VIOLET+','+(.05*sh0)+')'); n3.addColorStop(1,'rgba('+VIOLET+',0)'); g.fillStyle=n3; g.fillRect(0,0,w,h);
    }
    this.drawSectors(g,now);
    this.drawCands(g,now);
    this.drawGhost(g,now);
    this.drawLinks(g,now);
    this.drawLit(g,now);
    this.drawNodes(g,now);
    this.layoutAll(g,now);
    for(const c of this.charts){
      if(c.done||!c.data)continue;
      const k=low()?1:cl((now-c.t0-200)/1300,0,1);
      if(c.data.err){ drawChart(c.cv,c,c.data,1,c.dpr); c.done=true; continue; }
      drawChart(c.cv,c,c.data,easeInOut(k),c.dpr);
      if(k>=1)c.done=true;
    }
    for(const c of this.charts)if(!c.data&&!c._sk){ drawChart(c.cv,c,null,0,c.dpr); c._sk=1; }
  }
  drawSectors(g,now){
    if(!this.sectorGlow.size)return;
    const o=this.ws({x:0,y:0}), R=X.state.R*X.state.view.k;
    for(const [id,t0] of this.sectorGlow){
      const T=X.state.sectT[this.S.byId[id].name]; if(!T)continue;
      const k=easeOut((now-t0)/900);
      const gr=g.createRadialGradient(o.x,o.y,R*.2,o.x,o.y,R);
      gr.addColorStop(0,'rgba('+VIOLET+',0)'); gr.addColorStop(1,'rgba('+VIOLET+','+(.075*k)+')');
      g.fillStyle=gr; g.beginPath(); g.moveTo(o.x,o.y); g.arc(o.x,o.y,R,T.a0,T.a0+T.w); g.closePath(); g.fill();
      g.strokeStyle='rgba('+VIOLET+','+(.55*k)+')'; g.lineWidth=1.5; g.beginPath(); g.arc(o.x,o.y,R+1,T.a0,T.a0+T.w); g.stroke(); g.lineWidth=1;
    }
  }
  drawCands(g,now){ /* 思考中：AI 在舞台上检索候选簇（紫色微光依次闪烁） */
    if(!this.cands||low())return;
    this.cands.forEach((e,i)=>{
      const p=this.ws(this.posOf(e.id)), ph=((now-this.candT0)/1000*1.3+i*.37)%1.6;
      if(ph>1)return;
      g.strokeStyle='rgba('+VIOLET+','+((1-ph)*.75)+')'; g.lineWidth=1;
      g.beginPath(); g.arc(p.x,p.y,this.sizeOf(e.id)+4+ph*16,0,TAU); g.stroke();
    });
  }
  /* 残影：上一幕的光笔（虚线 + 小箭头）、准星括号、标的菱形，0.7s 淡到 30%（低动效直接到位） */
  drawGhost(g,now){
    const G=this.ghost; if(!G.hl.size&&!G.links.length&&!G.nodes.size)return;
    const a=low()?.3:lp(1,.3,easeOut((now-G.t0)/700));
    g.setLineDash([4,5]);
    for(const l of G.links){
      const Gm=this.linkGeom(l), t0=Gm.ra/(Gm.d*1.08), t1=1-Gm.rb/(Gm.d*1.08);
      g.strokeStyle='rgba('+VIOLET+','+(.85*a)+')'; g.lineWidth=1.4; g.beginPath();
      for(let i=0;i<=32;i++){ const p=bez(Gm,lp(t0,t1,i/32)); i?g.lineTo(p.x,p.y):g.moveTo(p.x,p.y); }
      g.stroke();
      const p1=bez(Gm,t1), p0=bez(Gm,t1-.02), an=Math.atan2(p1.y-p0.y,p1.x-p0.x);
      g.fillStyle='rgba('+VIOLET+','+(.85*a)+')'; g.beginPath(); g.moveTo(p1.x,p1.y);
      g.lineTo(p1.x-Math.cos(an-.45)*8,p1.y-Math.sin(an-.45)*8); g.lineTo(p1.x-Math.cos(an+.45)*8,p1.y-Math.sin(an+.45)*8); g.closePath(); g.fill();
    }
    g.setLineDash([]); g.lineWidth=1;
    for(const id of G.hl){
      if(this.hl.has(id))continue;
      const p=this.ws(this.posOf(id)), rr=this.sizeOf(id)+8;
      g.strokeStyle='rgba('+VIOLET+','+(.7*a)+')';
      for(let i=0;i<4;i++){ g.beginPath(); g.arc(p.x,p.y,rr,i*Math.PI/2+.35,i*Math.PI/2+1.2); g.stroke(); }
    }
    const inv=this.involved();
    for(const id of G.nodes){
      if(inv.has(id))continue;
      const e=this.S.byId[id], p=this.ws(this.posOf(id)), s=3.2;
      g.fillStyle='rgba('+(e.held?GOLD:pctRGB(e.pct))+','+(.8*a)+')'; g.beginPath(); g.moveTo(p.x,p.y-s); g.lineTo(p.x+s,p.y); g.lineTo(p.x,p.y+s); g.lineTo(p.x-s,p.y); g.closePath(); g.fill();
    }
  }
  drawLit(g,now){ /* 点亮：一次涟漪 + 常驻紫色准星括号 */
    const t=low()?0:now/1000;
    for(const [id,t0] of this.hl){
      const e=this.S.byId[id]; if(!e||e.kind!=='cluster')continue;
      const k=(now-t0)/1000; if(k<=0)continue;
      const p=this.ws(this.posOf(id)), r=this.sizeOf(id);
      if(k<1.4&&!low()){ const rk=easeOut(k/1.4); g.strokeStyle='rgba('+VIOLET+','+((1-rk)*.8)+')'; g.lineWidth=1.5; g.beginPath(); g.arc(p.x,p.y,r+6+rk*40,0,TAU); g.stroke(); }
      const rr=r+8, sp=t*.6;
      g.strokeStyle='rgba('+VIOLET+','+(.9*cl(k*2,0,1))+')'; g.lineWidth=1.3;
      for(let i=0;i<4;i++){ g.beginPath(); g.arc(p.x,p.y,rr,sp+i*Math.PI/2+.25,sp+i*Math.PI/2+1.3); g.stroke(); }
      g.lineWidth=1;
    }
  }
  /* 指数/标的：主雷达不常驻，被点名时才现身（菱形 + 紫环；名称小牌由 layoutAll 统一避让摆放） */
  drawNodes(g,now){
    for(const id of this.involved()){
      const e=this.S.byId[id]; if(!e||(e.kind!=='index'&&e.kind!=='ticker'))continue;
      const p=this.ws(this.posOf(id)), rgb=e.held?GOLD:pctRGB(e.pct), s=e.kind==='index'?3.6:e.held?4.4:3.2;
      if(e.host){ const q=this.ws(this.posOf(e.host)); g.strokeStyle='rgba(154,169,192,.3)'; g.setLineDash([2,3]); g.beginPath(); g.moveTo(q.x,q.y); g.lineTo(p.x,p.y); g.stroke(); g.setLineDash([]); }
      if(e.held){ g.globalAlpha=.5; g.drawImage(X.glow(GOLD),p.x-13,p.y-13,26,26); g.globalAlpha=1; }
      g.fillStyle='rgba('+rgb+',.95)'; g.beginPath(); g.moveTo(p.x,p.y-s); g.lineTo(p.x+s,p.y); g.lineTo(p.x,p.y+s); g.lineTo(p.x-s,p.y); g.closePath(); g.fill();
      g.strokeStyle='rgba('+VIOLET+',.9)'; g.lineWidth=1.2; g.beginPath(); g.arc(p.x,p.y,8,0,TAU); g.stroke(); g.lineWidth=1;
    }
  }
  /* AI 光笔：二次贝塞尔因果箭头（笔尖书写 → 箭头 → 传导流光；标签由 layoutAll 避让摆放） */
  linkGeom(l){
    const A=this.ws(this.posOf(l.from)), B=this.ws(this.posOf(l.to));
    const dx=B.x-A.x, dy=B.y-A.y, d=Math.hypot(dx,dy)||1;
    const C={x:(A.x+B.x)/2-dy*l.curv,y:(A.y+B.y)/2+dx*l.curv};
    return {A,B,C,d,ra:Math.min(this.sizeOf(l.from)+9,d*.3),rb:Math.min(this.sizeOf(l.to)+11,d*.3)};
  }
  drawLinks(g,now){
    for(const l of this.links){
      const G=this.linkGeom(l), q=t=>bez(G,t);
      const t0=G.ra/(G.d*1.08), t1=1-G.rb/(G.d*1.08);
      const k=easeInOut((now-l.t0)/l.dur), te=lp(t0,t1,k), N=48;
      for(const [lw,al] of [[7,.10],[3,.28],[1.4,.95]]){
        g.strokeStyle='rgba('+VIOLET+','+al+')'; g.lineWidth=lw; g.lineCap='round'; g.beginPath();
        for(let i=0;i<=N;i++){ const p=q(lp(t0,te,i/N)); i?g.lineTo(p.x,p.y):g.moveTo(p.x,p.y); }
        g.stroke();
      }
      g.lineCap='butt'; g.lineWidth=1;
      const tip=q(te);
      if(k<1){
        g.drawImage(X.glow('200,190,255'),tip.x-14,tip.y-14,28,28);
        g.fillStyle='#fff'; g.beginPath(); g.arc(tip.x,tip.y,2.2,0,TAU); g.fill();
        continue;
      }
      const p1=q(t1), p0=q(t1-.02), an=Math.atan2(p1.y-p0.y,p1.x-p0.x), ak=easeOut((now-l.t0-l.dur)/300);
      g.fillStyle='rgba('+VIOLET+','+ak+')'; g.beginPath();
      g.moveTo(p1.x+Math.cos(an)*3,p1.y+Math.sin(an)*3);
      g.lineTo(p1.x-Math.cos(an-.42)*11,p1.y-Math.sin(an-.42)*11);
      g.lineTo(p1.x-Math.cos(an)*6,p1.y-Math.sin(an)*6);
      g.lineTo(p1.x-Math.cos(an+.42)*11,p1.y-Math.sin(an+.42)*11); g.closePath(); g.fill();
      if(!low())for(let j=0;j<3;j++){
        const ph=((now-l.t0)/1800+j/3)%1, p=q(lp(t0,t1,ph));
        g.globalAlpha=Math.sin(ph*Math.PI)*.9; g.drawImage(X.glow('210,200,255'),p.x-6,p.y-6,12,12); g.globalAlpha=1;
      }
    }
  }
  /* 统一避让：DOM 卡片（小图 > 当前卡 > 老化签）> 指数/标的小牌 > 箭头标签（沿曲线候选多，后摆）> 扇区名 > 残影卡 → 候选位贪心摆放；
     障碍 = 状态胶囊 / 观点卡 / 输入条 / 全部锚点；放不下的折叠为小圆点，悬停展开 */
  layoutAll(g,now){
    const W=this.w, H=this.h, fz=this.freeze, M=this.mouse;
    const fixed=[{x:W/2-200,y:0,w:400,h:40}];
    if(fz&&this.vRect)fixed.push({x:this.vRect.x-10,y:this.vRect.y-10,w:this.vRect.w+20,h:this.vRect.h+20});
    if(fz&&this.barRect)fixed.push({x:this.barRect.x-8,y:this.barRect.y-8,w:this.barRect.w+16,h:this.barRect.h+16});
    const inv=this.involved();
    for(const id of new Set([...inv,...this.ghost.hl])){
      const e=this.S.byId[id]; if(!e||!/cluster|index|ticker/.test(e.kind))continue;
      const p=this.ws(this.posOf(id)), r=(e.kind==='cluster'?this.sizeOf(id):7)+4;
      fixed.push({x:p.x-r,y:p.y-r,w:r*2,h:r*2});
    }
    const bounds={x:8,y:34,w:W-16,h:H-34-(fz?8:150)};
    const boxes=[];
    for(const it of [...this.items.values(),...this.gItems.values()]){
      if(it.old||!it.anchor)continue;
      const p=this.posOf(it.anchor); if(!p)continue;
      const a=this.ws(p);
      if(!it.h){ it.w=it.el.offsetWidth; it.h=it.el.offsetHeight; }
      const r=(this.S.byId[it.anchor].kind==='cluster'?this.sizeOf(it.anchor):8)+(it.kind==='chart'?14:8);
      boxes.push({id:it.key,type:'dom',it,a,r,w:it.w,h:it.h,prio:it.ghost?6:it.kind==='chart'?0:it.past?2:1,prev:it.cand,
        cands:candsAround(a.x,a.y,r,it.w,it.h,8,a.x>W*.58)});
    }
    g.font='500 11px "PingFang SC"';
    this.links.forEach((l,i)=>{
      if(!l.label)return;
      const la=easeOut((now-l.t0-l.dur*.7)/400); if(la<=0)return;
      const G=this.linkGeom(l); if(G.d<70)return;
      const tw=g.measureText(l.label).width+18, th=22, t0=G.ra/(G.d*1.08), t1=1-G.rb/(G.d*1.08), cands=[];
      for(const tt of [.5,.4,.6,.3,.7,.22,.78])for(const off of [0,-17,17]){ const c=bez(G,lp(t0,t1,tt)); cands.push({x:c.x-tw/2,y:c.y-th/2+off}); }
      boxes.push({id:'lk'+i,type:'link',l,la,w:tw,h:th,prio:4,prev:l.cand,cands,a:bez(G,lp(t0,t1,.5)),r:0});
    });
    for(const id of inv){
      const e=this.S.byId[id]; if(!e||(e.kind!=='index'&&e.kind!=='ticker')||this.items.has('tag:'+id))continue;
      const nm=e.kind==='index'?e.short:e.name.replace(/-W$/,''), pc=e.pct!=null?(e.pct>0?'+':'')+e.pct.toFixed(2)+'%':'';
      g.font='500 10.5px "PingFang SC","IBM Plex Mono"'; const w1=g.measureText(nm).width;
      g.font='500 9.5px "IBM Plex Mono"'; const w2=pc?g.measureText(pc).width+5:0;
      const p=this.ws(this.posOf(id)), w=w1+w2+12, h=17;
      boxes.push({id:'nd:'+id,type:'node',e,nm,pc,w1,a:p,r:8,w,h,prio:3,prev:this.labCand.get('nd:'+id),cands:candsAround(p.x,p.y,8,w,h,3,p.x>W*.58)});
    }
    for(const [id,t0] of this.sectorGlow){
      const e=this.S.byId[id]; if(!e||this.items.has('tag:'+id))continue;
      const nm=e.name+' 扇区'; g.font='600 11px "PingFang SC"';
      const p=this.ws(this.posOf(id)), w=g.measureText(nm).width+6, h=16;
      boxes.push({id:'sc:'+id,type:'sec',nm,k:easeOut((now-t0)/900),a:p,r:6,w,h,prio:5,prev:this.labCand.get('sc:'+id),cands:candsAround(p.x,p.y,6,w,h,4,false)});
    }
    boxes.sort((a,b)=>a.prio-b.prio);
    const res=placeLabels(boxes,fixed,bounds,3);
    this.hot=[];
    let hotOn=false;
    for(const b of boxes){
      const r=res.get(b.id);
      let fold=!!r.fold, x=r.x, y=r.y, peek=false;
      const dot=b.type==='link'?b.a:{x:b.a.x+b.r*.72+4,y:b.a.y-b.r*.72-4};
      if(fold){ /* 悬停圆点（或正悬停在展开的卡片上）→ 在首选位展开，压在最上层 */
        const near=M&&Math.hypot(M.x-dot.x,M.y-dot.y)<11;
        if(near||(b.type==='dom'&&b.it.peek&&b.it.el.matches(':hover'))){ peek=true; fold=false; x=b.cands[0].x; y=b.cands[0].y; }
        if(near)hotOn=true;
      }else if(b.type==='link')b.l.cand=r.cand;
      else if(b.type!=='dom')this.labCand.set(b.id,r.cand);
      if(b.type==='dom'){ this.applyDom(b,fold,peek,x,y,r.cand,dot,now,g); continue; }
      if(fold){ drawFoldDot(g,dot,b.type==='link'?b.la:1); if(b.type==='link')this.hot.push({kind:'link',l:b.l,x:dot.x-9,y:dot.y-9,w:18,h:18}); continue; }
      if(b.type==='link'){
        g.globalAlpha=b.la; g.fillStyle='rgba(14,12,30,.92)'; g.strokeStyle='rgba('+VIOLET+',.55)';
        g.beginPath(); g.roundRect(x,y,b.w,b.h,11); g.fill(); g.stroke();
        g.font='500 11px "PingFang SC"'; g.fillStyle='rgba(222,216,255,1)'; g.textAlign='center'; g.fillText(b.l.label,x+b.w/2,y+15);
        g.globalAlpha=1; g.textAlign='left';
        this.hot.push({kind:'link',l:b.l,x,y,w:b.w,h:b.h});
        if(M&&M.x>=x&&M.x<=x+b.w&&M.y>=y&&M.y<=y+b.h)hotOn=true;
      }else if(b.type==='node'){ /* 指数/标的小牌：半透明底 + 名称 + 涨跌幅；被挤到外圈时补一根细引线 */
        const ex=cl(b.a.x,x,x+b.w), ey=cl(b.a.y,y,y+b.h);
        if(Math.hypot(ex-b.a.x,ey-b.a.y)>14){ g.strokeStyle='rgba('+VIOLET+',.4)'; g.lineWidth=1; g.beginPath(); g.moveTo(b.a.x,b.a.y); g.lineTo(ex,ey); g.stroke(); }
        g.fillStyle='rgba(6,9,18,.74)'; g.beginPath(); g.roundRect(x,y,b.w,b.h,5); g.fill();
        g.font='500 10.5px "PingFang SC","IBM Plex Mono"'; g.textAlign='left'; g.fillStyle='rgba(233,239,248,.96)'; g.fillText(b.nm,x+6,y+12.5);
        if(b.pc){ g.font='500 9.5px "IBM Plex Mono"'; g.fillStyle='rgba('+pctRGB(b.e.pct)+',1)'; g.fillText(b.pc,x+11+b.w1,y+12.5); }
      }else{
        g.font='600 11px "PingFang SC"'; g.textAlign='left'; g.fillStyle='rgba(222,216,255,'+(.95*b.k)+')'; g.fillText(b.nm,x+3,y+12);
      }
    }
    document.body.classList.toggle('dir-hot',!!(fz&&hotOn));
  }
  applyDom(b,fold,peek,x,y,cand,dot,now,g){
    const it=b.it;
    it.peek=peek;
    it.el.classList.toggle('fold',fold); it.el.classList.toggle('peek',peek);
    if(fold){ it.x=null; drawFoldDot(g,dot,it.ghost?.4:1); this.hot.push({kind:'item',it,x:dot.x-9,y:dot.y-9,w:18,h:18}); return; }
    if(!peek&&cand!=null)it.cand=cand;
    if(it.x==null){ it.x=x; it.y=y; }
    const k=low()||peek?1:.2;
    it.x=lp(it.x,x,k); it.y=lp(it.y,y,k);
    it.el.style.transform='translate3d('+it.x.toFixed(1)+'px,'+it.y.toFixed(1)+'px,0)';
    const a=b.a, ex=cl(a.x,it.x,it.x+it.w), ey=cl(a.y,it.y+6,it.y+it.h-6), dd=Math.hypot(ex-a.x,ey-a.y);
    if(dd<b.r+2)return;
    const vis=cl((now-it.born)/400,0,1)*(it.ghost?.3:it.past?.6:1), ux=(ex-a.x)/dd, uy=(ey-a.y)/dd, sx=a.x+ux*(b.r-4), sy=a.y+uy*(b.r-4);
    g.strokeStyle=it.kind==='card'?'rgba(233,239,248,'+(.28*vis)+')':'rgba('+VIOLET+','+(.45*vis)+')'; g.lineWidth=1;
    g.beginPath(); g.moveTo(sx,sy); g.lineTo(ex,ey); g.stroke();
    g.fillStyle='rgba(233,239,248,'+(.6*vis)+')'; g.beginPath(); g.arc(ex,ey,1.6,0,TAU); g.fill();
  }
}
/* 折叠圆点：紫心 + 细环（悬停展开） */
function drawFoldDot(g,p,a){
  g.fillStyle='rgba('+VIOLET+','+(.9*a)+')'; g.beginPath(); g.arc(p.x,p.y,3.2,0,TAU); g.fill();
  g.strokeStyle='rgba(220,214,255,'+(.7*a)+')'; g.lineWidth=1; g.beginPath(); g.arc(p.x,p.y,6.5,0,TAU); g.stroke();
}
/* ---- 小图数据：真实行情 → 统一结构 ---- */
function chartData(S,spec){
  if(spec.kind==='intraday')return fetchMin5(spec.code);
  if(spec.kind==='kline')return fetchK(spec.code);
  const b=S.breadth;
  if(spec.series==='breadth')return Promise.resolve({up:b.adv,down:b.dec,flat:b.flat});
  if(spec.series==='boards'){
    const up=b.inds.slice(0,5), dn=b.inds.slice(-5).filter(x=>!up.includes(x));
    const rows=[...up.map(x=>({name:x.name,v:x.mean})),...dn.map(x=>({name:x.name,v:x.mean}))];
    if(up.length&&dn.length)rows[up.length-1].sep=true;
    return Promise.resolve({rows});
  }
  const rows=X.state.quotes.filter(q=>q.real&&q.chg!=null).map(q=>({name:IDX_SHORT[q.tx]||q.name,v:+q.chg}));
  return rows.length?Promise.resolve({rows}):Promise.reject(new Error('无指数行情'));
}
function chartMeta(S,spec,d){
  const asOf=S.lastTrade?S.lastTrade+' 收盘':'最新';
  if(spec.kind==='bars'){
    if(spec.series==='boards')return {title:'行业涨跌榜',sub:'全 A 行业均幅 · '+asOf,pct:null,foot:'领涨 / 领跌各 5'};
    if(spec.series==='breadth'){ const b=S.breadth; return {title:'全 A 涨跌家数',sub:asOf,pct:null,foot:'上涨占比 '+(b.adv/Math.max(b.total,1)*100).toFixed(1)+'%'}; }
    return {title:'指数与大类资产',sub:asOf,pct:null,foot:'A股 · 港股 · 美股 · 汇率商品'};
  }
  const e=S.byId['i:'+spec.code]||S.tickers[spec.code];
  const name=(e&&(e.label||e.name))||(d&&d.name)||spec.code;
  const pct=d&&d.pct!=null?d.pct:(e?e.pct:null);
  if(!d||d.err)return {title:name,sub:spec.code+(spec.kind==='kline'?' · 日K':' · 分时'),pct,foot:d&&d.err?d.err:'取数中…'};
  if(spec.kind==='kline'){ const ks=d.rows.slice(-40); return {title:name,sub:spec.code+' · 日K '+ks.length+' 根',pct,foot:ks[0][0]+' → '+ks[ks.length-1][0]}; }
  return {title:name,sub:spec.code+' · 分时 · '+d.breaks.length+' 日',pct,foot:d.d0+' → '+d.d1+' · 虚线=昨收'};
}

/* ================= 编排器 Sequencer：流式指令 → 校验 → 时间轴（节奏由编排器决定，不由模型） ================= */
class Seq{
  constructor(S,show,hooks,cont){ this.S=S; this.st=show; this.hooks=hooks; this.cont=!!cont; this.q=[]; this.accepted=[]; this.gate=0; this.streamDone=false; this.finished=false;
    this.verdict=null; this.captions=[]; this.curBeat=0; this.lastAnchor=null; this.dropped=0; this.executed=0; this.beatFocused=false; }
  push(raw){
    const r=validate(this.S,raw);
    if(!r.err&&this.cont&&(r.cmd.op==='reset'||r.cmd.op==='focus'&&/all|ring/.test(this.S.byId[r.cmd.target].kind)))r.err='续演不回全景 '+r.cmd.op; /* 续演：从当前画面出发（all / 市场环 = 全景） */
    if(r.err){ this.dropped++; console.info('[导演] 丢弃指令：',r.err); return; }
    const c=r.cmd;
    if(c.op==='chart'&&c.kind!=='bars')(c.kind==='kline'?fetchK:fetchMin5)(c.code).catch(()=>{}); /* 校验通过即预取，执行时多半已到 */
    this.accepted.push(c); this.q.push(c);
  }
  end(){ this.streamDone=true; }
  get pending(){ return this.q.length; }
  tick(now){
    if(this.finished||now<this.gate)return;
    if(!this.q.length){
      if(this.streamDone){ this.finished=true; this.hooks.onFinish(this.verdict,this.captions); }
      else this.hooks.onWaiting();
      return;
    }
    let c=this.q.shift();
    /* 合并：相邻 focus 只保留最后一个；相邻 highlight 合并 */
    while(c.op==='focus'&&this.q[0]&&this.q[0].op==='focus')c=this.q.shift();
    if(c.op==='highlight')while(this.q[0]&&this.q[0].op==='highlight')c={op:'highlight',ids:[...new Set([...c.ids,...this.q.shift().ids])].slice(0,4)};
    this.exec(c); this.executed++;
    this.gate=now+holdOf(c,low());
  }
  exec(c){
    const st=this.st, S=this.S;
    if(st.cands)st.cands=null;
    /* 新节拍：字幕之后的第一条视觉指令 → 上一拍卡片老化 */
    if(c.op!=='caption'&&c.op!=='verdict'&&c.op!=='dim'&&this.captions.length!==this.curBeat){
      this.curBeat=this.captions.length; st.collapsePast(this.curBeat); this.beatFocused=false;
    }
    if(c.op==='focus')this.beatFocused=true;
    /* 本拍没有显式镜头：第一个被点亮的簇就是主角 */
    if(c.op==='highlight'&&!this.beatFocused&&S.byId[c.ids[0]].kind==='cluster'){ st.focus(c.ids[0]); this.lastAnchor=c.ids[0]; this.beatFocused=true; }
    switch(c.op){
      case 'dim': st.setDim(c.level); break;
      case 'reset': st.reset(); break;
      case 'focus': st.focus(c.target); this.lastAnchor=c.target; if(S.byId[c.target].kind==='cluster')st.highlight([c.target]); break;
      case 'highlight': st.highlight(c.ids); st.keepInView(c.ids); this.lastAnchor=this.lastAnchor||c.ids[0]; break;
      case 'link': st.link(c.from,c.to,c.label); st.keepInView([c.from,c.to]); break;
      case 'annotate': st.annotate(c.id,c.text); st.keepInView([c.id]); break;
      case 'chart':{
        let a=c.anchor||this.lastAnchor||[...st.involved()][0]||(S.cnIdx[0]&&S.cnIdx[0].id);
        if(!a||!S.byId[a]||/all|ring/.test(S.byId[a].kind))a=S.cnIdx[0]?S.cnIdx[0].id:S.clusters[0].id;
        st.chart({...c,anchor:a}); st.keepInView([a]); break;
      }
      case 'caption': this.captions.push(c.text); this.hooks.onCaption(c.text,this.captions.length); break;
      case 'verdict': this.verdict=c; break;
    }
  }
}

/* ================= AI：舞台清单 system prompt + JSONL 输出 =================
   ctx（可选）：{acts} 续演 → 前 ≤3 幕结构化摘要 + 续演规则；{focus} 指着问的元素；{chat} 副驾文字问答（在舞台上演示） */
function buildMessages(S,q,ctx){
  ctx=ctx||{};
  const pct=v=>v==null?'—':(v>0?'+':'')+Number(v).toFixed(2)+'%';
  const acts=ctx.acts||[], cont=acts.length>0;
  const prevIds=new Set(acts.slice(-3).flatMap(a=>[...(a.lit||[]).map(x=>x.id),...(a.links||[]).flatMap(l=>[l.from,l.to])]));
  if(ctx.focus){ prevIds.add(ctx.focus.id); if(ctx.focus.id2)prevIds.add(ctx.focus.id2); }
  const rel=relevance(S,q+(ctx.chat?' '+ctx.chat.a:'')).slice(0,18);
  const keep=[...prevIds].map(id=>S.byId[id]).filter(e=>e&&e.kind==='cluster'); /* 已在场的簇必须留在清单里（AI 要能引用） */
  const pick=[...new Set([...keep,...rel,...S.clusters.slice(0,36)])].slice(0,50).sort((a,b)=>a.rank-b.rank);
  const clusterLines=pick.map(c=>{
    const head=cleanTitle(c.top.title), extra=(head!==c.title&&/\d/.test(head))?' ▸'+clip(head,34):'';
    return [c.id,c.mk,c.sec,c.sent==null?'0':sgn(c.sent),c.n,c.impMax,fmtT(c.t1),clip(c.title,32)+extra,
      c.tk.slice(0,3).map(k=>S.tickers[k]?'t:'+k:k).join(' ')].join('|');
  }).join('\n');
  const tickerLines=Object.values(S.tickers).map(t=>t.id+' '+t.name+' '+pct(t.pct)+(t.held?' [持仓]':t.orbit?' [自选]':'')+(t.host?' ←'+t.host:'')).join('；');
  const idx=S.indices.map(i=>i.id+' '+i.label+' '+(i.price!=null?i.price:'—')+' '+pct(i.pct)).join('；');
  const macro=X.state.quotes.filter(x=>!x.tx&&x.real).map(x=>x.name+' '+x.v+' '+pct(x.chg)).join('；');
  const b=S.breadth;
  const bLine=b?'全A 宽度：涨 '+b.adv+' / 跌 '+b.dec+' / 平 '+b.flat+'\n行业均幅前5：'+b.inds.slice(0,5).map(x=>x.name+pct(x.mean)).join('、')+'\n行业均幅后5：'+b.inds.slice(-5).reverse().map(x=>x.name+pct(x.mean)).join('、'):'（宽度数据未就绪：不要使用 bars boards/breadth）';
  const pos=X.state.positions.map(p=>{
    const t=S.tickers[p.code]; const px=t&&t.price;
    return 't:'+p.code+' '+(t?t.name:p.name)+' '+p.shares+'股 成本'+p.cost+(px?' 现价'+px+' 当日'+pct(t.pct)+' 浮动盈亏'+((px-p.cost)*p.shares>=0?'+':'')+Math.round((px-p.cost)*p.shares)+'元':'');
  }).join('；')||'（无持仓）';
  const intr=[...S.chartable].join(' ');
  const F=ctx.focus;
  const fLine=F?`\n【指着问】用户在舞台上点了「${F.title}」（id ${F.id}${F.id2?' → '+F.id2:''}），问「${F.intent==='stocks'?'影响哪些股':'为什么重要'}」。本幕第一主角必须是 ${F.id}：`+
    (F.intent==='stocks'?'用 link 从它画到清单里相关的标的 t: 节点（带涨跌幅标签），并 annotate 数字；清单里没有关联标的就如实说。':'讲清它的分量（报道数 / 重要度 / 情绪）、传导路径，以及落到哪个指数或板块。'):'';
  const contBlock=cont?`

【本场前情 · 续演】这是同一场演示的第 ${acts.length+1} 幕。舞台保持上一幕定格画面：上一幕的光笔与点亮以残影留在台上，镜头就在上一幕的位置。前几幕摘要（id 仍然有效）：
${buildContext(acts,3)}
续演规则：
a. 从当前画面续演：禁止 reset、禁止 focus all；第 1 行 dim 0.3，第 2 行直接 focus 本幕主角（可以是已在场的 id）。
b. 可以引用已在场的 id 继续画新的因果箭头，把新线索接到旧链上；但不要重复上一幕已经讲过的结论、要点与数字（对比时除外）。
c. 本幕 2~3 拍、10~16 条；verdict 只回答本幕的追问。${fLine}`:fLine;
  const chatBlock=ctx.chat?`

【副驾文字对话 · 待演示】用户刚在文字对话里问过：「${clip(ctx.chat.q,80)}」，AI 文字回答摘要：
${clip(ctx.chat.a,700)}
请把这段文字回答在舞台上演示出来：只挑其中与舞台清单能对上的事件 / 标的 / 数字，对不上的不要演。`:'';
  const sys=`你是 Antitone「导演模式」的 AI 导演。用户提问后，你不写文章，而是在一块金融情报雷达舞台上编排一场约 30 秒的演出：推镜头、点亮事件簇、用光笔画因果箭头、就地生长图表，并用电影字幕讲解。

【输出格式 · 严格】
只输出 JSONL：每行一个 JSON 对象 = 一条指令。禁止 markdown、代码块、解释文字、思考过程。所有 id 必须逐字取自下方清单，清单外的 id 会被丢弃。

【指令】
{"op":"dim","level":0.3}  压暗舞台（0.15~1）
{"op":"focus","target":"<id>"}  镜头飞到簇 cNN / 扇区 s:板块名 / 标的 t:代码 / 指数 i:代码 / 市场环 m:cn|m:outer|m:macro / all
{"op":"highlight","ids":["<簇id>",...]}  点亮 1~3 个簇（自动浮出标题卡）
{"op":"link","from":"<id>","to":"<id>","label":"≤8字"}  光笔因果箭头 from→to；端点可为 cNN、t:代码、i:指数、s:扇区
{"op":"annotate","id":"<id>","text":"≤18字数据批注"}
{"op":"chart","kind":"intraday","code":"<代码>","anchor":"<id>"}  近5日分时；kind 也可为 "kline"（60日K）或 "bars"（此时用 "series":"boards"=行业涨跌榜 | "breadth"=涨跌家数 | "indices"=指数与大类资产，不需要 code）
{"op":"caption","text":"一句解说，≤34字"}  下三分之一字幕
{"op":"verdict","headline":"≤16字结论","stance":-1~1,"points":["≤22字","≤22字","≤22字"],"evidence":["<簇id>",...],"followups":["≤20字追问？","≤20字追问？"]}  最后一条，定格观点卡

【编排规则】
1. 第 1 行 dim 0.3；第 2 行 focus 到第一个主角。
2. 以「节拍」组织：每拍 = focus/highlight → link/annotate/chart → caption。共 3~4 拍，全场 14~22 条。
3. 至少 3 条 link，尽量首尾相接成一条传导链（原因簇 → 中间簇 → 标的/指数）。至少 1 个 chart，至少 2 个 annotate。
4. 字幕讲因果、带真实数字；只能使用本提示里出现的数字与事实，严禁编造。数字原样照抄（-4.30% 就写 -4.30%，禁止改写成「几成」「近半」）。清单里没有的信息一律不说：禁止「放量/缩量/成交额/资金流入流出/主力/北向」等字眼。因果不确定时用「同期」「或」等措辞。
5. 语义：利好/上涨 stance>0，利空/下跌 stance<0，一般 |stance|≤0.8。A股配色：红涨绿跌。
6. 主角优先用事件簇 cNN（带标题卡）；扇区 s: 只作辅助。
7. 最后一行必须是 verdict。evidence = 支撑结论的 1~3 个簇 id；followups = 2~3 条用户看完最可能接着问的问题：问句、≤20 字、以「？」结尾、围绕本幕舞台上的事件/标的，不写 id，不重复已问过的问题。${contBlock}${chatBlock}

【当前环境】北京时间 ${bjNow()}；A股 ${X.cnCoreLabel()}${S.lastTrade?'，最近交易日 '+S.lastTrade+'（休市/盘前时行情为该日收盘快照）':''}。事件簇是雷达上最近的真实情报（已剔除历史回填旧闻）。

【行情】
指数：${idx}
${macro?'大类资产：'+macro+'\n':''}${bLine}
用户持仓：${pos}

【可画图代码】intraday / kline：${intr}

【舞台清单 · 事件簇】id|市场环|板块|情绪(-1利空~1利好)|报道数|重要度|最近时间|标题|关联标的
${clusterLines}

【舞台清单 · 标的节点】${tickerLines||'（无）'}
【舞台清单 · 指数】${S.indices.map(i=>i.id).join(' ')}
【舞台清单 · 扇区】${Object.keys(S.byId).filter(k=>k.startsWith('s:')).join(' ')}`;
  return [{role:'system',content:sys},{role:'user',content:q+(cont?'\n（续问：基于本场，从当前画面续演；请直接输出 JSONL 指令）':'\n（请直接输出 JSONL 指令）')}];
}

/* ================= 演出流程 =================
   sess = {id, acts:[act], view}：一场多幕；act = {q, verdict{headline,stance,points,evidence[],followups[]}, lit[], focusKeys[], links[], at, offline, snap, shot…}
   arch = 收件箱回看（只有观点卡，无舞台） */
let S=null, sh=null, seq=null, run=null, sess=null, arch=null, dirMode=false, presetsOpen=false, presetCache=null, lastT=0;
function status(s,t,m,tip){ const el=X.el.status; el.dataset.s=s; el.querySelector('.st-t').textContent=t; el.querySelector('.st-m').textContent=m||''; el.title=tip||''; }
function body(cls,on){ document.body.classList.toggle(cls,!!on); }
const frozen=()=>!!(sh&&sess&&run&&run.phase==='freeze'&&!arch);
/* 字幕：逐句淡入，逐字点亮（低动效直接整句）；续演幕的节拍号带幕序 */
function caption(text,n){
  const cap=X.el.cap;
  cap.querySelectorAll('.cap').forEach(c=>{ c.classList.add('out'); setTimeout(()=>c.remove(),900); });
  const d=document.createElement('div'); d.className='cap in';
  d.innerHTML='<div class="beat">'+(run&&run.actNo>1?'第 '+run.actNo+' 幕 · ':'')+String(n).padStart(2,'0')+'</div><div class="tx"></div>';
  const tx=d.querySelector('.tx');
  for(const ch of text){ const s=document.createElement('span'); s.className='w'; s.textContent=ch; tx.appendChild(s); }
  cap.appendChild(d);
  requestAnimationFrame(()=>requestAnimationFrame(()=>d.classList.remove('in')));
  const ws=tx.querySelectorAll('.w');
  if(low())ws.forEach(w=>w.classList.add('on'));
  else ws.forEach((w,i)=>setTimeout(()=>w.classList.add('on'),120+i*38));
}
/* 场记板：思考期间字幕位先亮出问题（首条字幕到来即被替换） */
function slate(q,actNo){
  const d=document.createElement('div'); d.className='cap slate in';
  d.innerHTML='<div class="beat">'+(actNo>1?'AI 导演 · 第 '+actNo+' 幕 · 续演编排中':'AI 导演 · 编排中')+'</div><div class="tx"></div><div class="sub"></div>';
  d.querySelector('.tx').textContent=(actNo>1?'接着问：':'问：')+q;
  d.querySelector('.sub').textContent=actNo>1?'基于本场前 '+Math.min(actNo-1,3)+' 幕摘要 · 上一幕留作残影 · 只用清单内真实数据'
    :'读取舞台 · '+S.clusters.length+' 事件簇 · '+S.indices.length+' 指数 · '+Object.keys(S.tickers).length+' 标的 · 只用清单内真实数据';
  X.el.cap.appendChild(d);
  requestAnimationFrame(()=>requestAnimationFrame(()=>d.classList.remove('in')));
}
function clearCaption(){ X.el.cap.querySelectorAll('.cap').forEach(c=>{ c.classList.add('out'); setTimeout(()=>c.remove(),900); }); }
function makeSeq(){
  seq=new Seq(S,sh,{
    onCaption:caption,
    onWaiting:()=>{ if(run&&run.phase==='directing')status('directing','编排中','等待模型 · 已执行 '+seq.executed); },
    onFinish:finish,
  },run&&run.cont);
  return seq;
}
/* 开场。mode：new=新一场（重建清单、回全景轻推）/ cont=同场下一幕（不回全景，上一幕 → 残影）/ replay=重播本幕 */
function begin(q,mode){
  const cont=mode==='cont', keep=mode!=='new';
  hideMenu();
  if(keep){
    if(run){ run.aborted=true; try{ run.ctrl.abort(); }catch(e){} } run=null; if(seq)seq.finished=true;
    X.prepare();
    if(cont){ if(sh.camFree)sh.syncCam(); sh.toGhost(); }
  }else{
    const old=sh; abort(true); if(old)old.clearOverlays();
    X.prepare(); /* 主程序侧：回雷达层、停导播、收起副驾卡、清选中 */
    S=buildStage();
    if(!S.clusters.length){ X.toast('暂无真实事件簇，请连接采集端后重试','alert'); S=null; sh=null; return false; }
    sh=new Show(S); sess={id:'ds'+Date.now().toString(36),acts:[],view:0};
  }
  arch=null;
  body('dir-on',1); body('dir-play',1); body('dir-freeze',0); body('dir-archive',0);
  X.el.verdict.classList.remove('on'); sh.vRect=null;
  presetsOpen=false; syncPresets();
  const actNo=cont?sess.acts.length+1:mode==='replay'?sess.view+1:1;
  if(cont)sh.setDim(.4);
  else if(mode==='new'){ sh.setDim(.5); sh.aim(0,0,1.06); } /* 开场：回全景轻推，掩护首包延迟 */
  clearCaption(); slate(q,actNo);
  run={q,t0:performance.now(),phase:'thinking',ctrl:new AbortController(),offline:false,firstAt:null,why:null,cont,actNo};
  makeSeq();
  return true;
}
async function ask(q,preset,opt){
  q=String(q||'').trim(); if(!q)return;
  opt=opt||{};
  if(devOpt.offline)opt={...opt,offline:true}; /* 开发版离线脚本（then= + offline=1）：界面触发的演出也走离线 */
  const cont=!!(opt.cont&&sess&&sh&&S&&sess.acts.length&&!arch);
  if(cont&&sess.view!==sess.acts.length-1)pageTo(sess.acts.length-1); /* 翻看旧幕时追问：先回到最新幕再续演 */
  if(!begin(q,cont?'cont':'new'))return;
  const my=run;
  my.preset=preset||null; my.focus=opt.focus||null; my.chat=opt.chat||null;
  status('thinking',cont?'续演思考中':'思考中','');
  const avoid=new Set(cont?(sess.acts[sess.acts.length-1].lit||[]).map(x=>x.id):[]);
  sh.cands=relevance(S,q).filter(c=>!avoid.has(c.id)).slice(0,14); sh.candT0=performance.now();
  if(!X.state.dirBreadthTried&&!S.breadth){ X.state.dirBreadthTried=1; try{ await Promise.race([X.fetchBreadth(),new Promise(r=>setTimeout(r,2500))]); }catch(e){} if(run!==my)return; S.breadth=breadthNorm(); S.hasBreadth=!!(S.breadth&&S.breadth.inds.length); }
  await enrichQuotes(S);
  if(run!==my)return;
  if(opt.hold){ await new Promise(r=>setTimeout(r,opt.hold)); if(run!==my)return; } /* 调试：模拟首包等待 */
  if(opt.offline)return playOffline(q,preset,'手动离线');
  if(typeof X.yushangAiChat!=='function'||!X.yushangAiReady?.())return playOffline(q,preset,'未配置自有模型：请在设置填写模型地址、名称和 API Key');
  if(opt.fail)return playOffline(q,preset,'演练：AI 请求失败');
  /* 首包看门狗：推理心跳（非 content 事件）到达可延长等待 */
  let fto=100000;
  const arm=()=>setTimeout(()=>{ if(!my.firstAt){ my.timeout=true; my.ctrl.abort(); } },fto);
  let firstTimer=arm();
  my.raw={};
  let buf='';
  const onLine=ln=>{ if(run!==my)return; for(const c of parseLine(ln))seq.push(c); };
  const msgs=buildMessages(S,q,cont?{acts:sess.acts,focus:my.focus}:{focus:my.focus,chat:my.chat});
  my.inChars=msgs.reduce((a,m)=>a+m.content.length,0);
  my.ctxChars=cont?buildContext(sess.acts,3).length:0;
  my.tReq=performance.now();
  let r;
  try{ r=await X.yushangAiChat({messages:msgs,depth:'off',signal:my.ctrl.signal,
    onRaw:o=>{
      const k=o.type||(o.content?'content':Object.keys(o).slice(0,3).join(','));
      my.raw[k]=(my.raw[k]||0)+1;
      if(o.type==='done'&&o.usage)my.tok={in:+o.usage.input_tokens||0,out:+o.usage.output_tokens||0};
      if(!my.rawAt){ my.rawAt=performance.now(); if(!my.firstAt&&fto<130000){ clearTimeout(firstTimer); fto=130000; firstTimer=arm(); } }
      if(!my.firstAt&&run===my&&k!=='content')status('thinking','模型推理中',((performance.now()-my.t0)/1000).toFixed(1)+'s');
    },
    onDelta:chunk=>{
      if(run!==my)return;
      if(!my.firstAt){ my.firstAt=performance.now(); my.phase='directing'; status('directing','编排中','首包 '+((my.firstAt-my.t0)/1000).toFixed(1)+'s'); }
      buf+=chunk; let i;
      while((i=buf.indexOf('\n'))>=0){ const ln=buf.slice(0,i); buf=buf.slice(i+1); if(ln.trim())onLine(ln); }
    }});
  }catch(e){ r={err:'自有模型调用失败',aborted:e&&e.name==='AbortError'}; }
  finally{ clearTimeout(firstTimer); }
  if(run!==my)return;
  r=r||{err:'自有模型未返回结果'};
  if(my.ctrl.signal.aborted&&!my.timeout)return;
  if(my.timeout)r={...r,aborted:true};
  if(!buf&&r.text&&!my.firstAt&&!r.err&&!r.aborted)buf=r.text; /* 网关可在非流式兼容模式下只返回成功的全文 */
  if(buf.trim())onLine(buf);
  my.doneAt=performance.now(); my.text=r.text;
  console.info('[导演] 第 '+my.actNo+' 幕 · 输入 '+my.inChars+' 字（前情摘要 '+my.ctxChars+' 字）'+(my.tok?' · usage in '+my.tok.in+' / out '+my.tok.out+' tok':''));
  if(r.aborted&&!my.timeout)return;
  if(r.err||r.aborted||r.streamErr&&!seq.accepted.length){
    console.info('[导演] AI 失败，降级离线剧本：',r.err||r.streamErr||'timeout');
    if(seq.accepted.length>4){ seq.end(); return; } /* 已演了大半：收尾即可 */
    return playOffline(q,preset,my.timeout?'首包超时':my.firstAt?'AI 流中断':'AI 请求失败');
  }
  if(!seq.accepted.length)return playOffline(q,preset,'模型输出无法解析');
  seq.end();
}
function playOffline(q,preset,why){
  const my=run; if(!my)return;
  my.offline=true; my.why=why; my.phase='directing';
  status('offline','离线剧本',why||'');
  if(my.cont)sh.clearAct(); else sh.reset(); /* 续演：只清本幕，残影与镜头保留 */
  makeSeq();
  const last=my.cont&&sess.acts[sess.acts.length-1];
  const avoid=new Set(last?(last.lit||[]).map(x=>x.id):[]);
  if(!preset&&my.focus)preset={key:my.focus.intent,arg:my.focus.id,arg2:my.focus.id2};
  let list;
  try{ list=offlineScript(S,q,preset,{avoid}); }catch(e){ console.warn('[导演] 离线剧本生成失败',e); list=offlineScript(S,q,null,{avoid}); }
  /* 离线也走同一条流水：模拟流式到达（每条 90ms），编排器照常节流 */
  let i=0;
  const feed=()=>{ if(run!==my)return; if(i<list.length){ seq.push(list[i++]); setTimeout(feed,90); } else seq.end(); };
  setTimeout(feed,400);
}
function byLine(my){
  return my.offline?'<span class="offline-chip">离线剧本</span> 真实数据确定性生成 · '+X.esc(my.why||'')
    :'自有模型 · 首包 '+(my.firstAt?((my.firstAt-my.t0)/1000).toFixed(1)+'s':'—')+' · 全程 '+my.dur+'s'+(my.tok?' · 输入 '+my.tok.in+' tok':'');
}
function finish(verdict,captions){
  const my=run; if(!my)return;
  my.phase='freeze';
  my.dur=((performance.now()-my.t0)/1000).toFixed(1);
  if(!verdict){ /* 模型漏了 verdict：由字幕与点亮簇的情绪合成 */
    const inv=[...sh.involved()].map(id=>S.byId[id]).filter(e=>e&&e.kind==='cluster'&&e.sent!=null);
    const st=inv.length?inv.reduce((a,e)=>a+e.sent,0)/inv.length:0;
    verdict={headline:clip(captions[captions.length-1]||my.q,18),stance:st,points:captions.slice(0,3).map(c=>clip(c,26)),followups:[],evidence:[]};
  }
  my.verdict=verdict; my.captions=captions;
  const nAct=my.cont?sess.acts.length+1:my.replayIdx!=null?my.replayIdx+1:1;
  status('freeze','定格',seq.executed+' 条指令 · '+my.dur+'s'+(my.offline?' · 离线':'')+(nAct>1?' · 第 '+nAct+' 幕':''),
    seq.dropped?'已丢弃 '+seq.dropped+' 条无效指令（清单外 id / 格式不符 / 续演回全景）':'');
  setTimeout(()=>{
    if(run!==my)return;
    clearCaption();
    sh.freeze=true;
    sh.collapsePast(1e9); sh.revealPast();
    body('dir-play',0); body('dir-freeze',1);
    const act=makeAct(my,verdict,captions);
    if(my.by0)act.by=my.by0; /* 重播：署名沿用原演出（首包 / 消耗） */
    if(my.replayIdx!=null&&sess.acts[my.replayIdx])sess.acts[my.replayIdx]=act; else sess.acts.push(act);
    sess.view=sess.acts.indexOf(act);
    renderVerdict(sess);
    sh.measure(); sh.frameInvolved(); sh.setDim(.26);
    act.snap=sh.snapshot();
    X.el.input.placeholder='接着问…（基于本场）';
    archive();
    const idx=sess.view;
    setTimeout(()=>{ if(sess&&sess.acts[idx]===act&&sess.view===idx&&frozen()&&!act.shot)try{ act.shot=shrink(composeAct(act,idx),1600); }catch(e){} },low()?600:2200); /* 长图素材：构图落定后抓一帧 */
    devNext();
  },1400);
}
function makeAct(my,v,captions){
  const lit=[...sh.hl.keys()].map(id=>S.byId[id]).filter(e=>e&&e.kind==='cluster');
  const asked=sess.acts.map(a=>a.q).concat(my.q);
  let fu=(v.followups||[]).filter(q=>!asked.includes(q)).map(q=>({q,src:'ai'}));
  if(fu.length<2)fu=fu.concat(offlineFollowups(S,lit.map(e=>e.id),asked.concat(fu.map(f=>f.q)))).slice(0,3); /* AI 没给够 / 离线：确定性推荐 */
  const pk=f=>f.key?f.key+':'+(f.arg||''):null, done=new Set([my.preset,...sess.acts.map(a=>a.preset)].map(p=>p&&pk(p)).filter(Boolean));
  fu=fu.filter(f=>!pk(f)||!done.has(pk(f))); /* 同元素同意图已问过 → 不再推荐 */
  const evIds=(v.evidence&&v.evidence.length?v.evidence:lit.map(e=>e.id)).slice(0,4);
  const evidence=evIds.map(id=>S.byId[id]).filter(Boolean).map(e=>({id:e.id,key:e.key,title:e.short,sent:e.sent}));
  const verdict={headline:v.headline,stance:+v.stance||0,points:v.points||[],evidence,followups:fu};
  return {q:my.q,verdict,captions,lit:lit.map(e=>({id:e.id,key:e.key,title:e.short})),focusKeys:lit.map(e=>e.key),
    links:sh.links.map(l=>({from:l.from,to:l.to,label:l.label})),tok:my.tok||null,inChars:my.inChars||0,ctxChars:my.ctxChars||0,
    at:Date.now(),when:bjNow(),lastTrade:S.lastTrade,offline:my.offline,why:my.why,by:byLine(my),cmds:seq.accepted.slice(),focus:my.focus||null,
    preset:my.preset&&my.preset.key?{key:my.preset.key,arg:my.preset.arg}:null};
}
function stanceTxt(v){ return v>.15?'偏多':v<-.15?'偏空':'中性'; }
/* 观点卡：多幕翻页（第 n/N 幕）· 证据 chip 可点 · 推荐追问 chip（仅最新幕）· 展开成文字 / 新话题 / 导出（当前幕 | 整场长图） */
function renderVerdict(src){
  const acts=src.acts, i=src.view, a=acts[i], v=a.verdict, N=acts.length, live=!src.archived, latest=i===N-1;
  const pos=(v.stance+1)/2*100, stCol=v.stance>.15?'var(--red)':v.stance<-.15?'var(--green)':'var(--tx2)';
  const pager=N>1?'<span class="vc-pg"><button data-a="prev"'+(i?'':' disabled')+' title="上一幕">‹</button><b>第 '+(i+1)+'/'+N+' 幕</b><button data-a="next"'+(latest?' disabled':'')+' title="下一幕">›</button></span>':'<span>观点卡 · VERDICT</span>';
  const ev=v.evidence||[], fu=live&&latest?(v.followups||[]):[];
  X.el.verdict.innerHTML='<div class="vc">'+
    '<div class="vc-k">'+pager+'<span>'+X.esc(a.when||'')+(a.lastTrade?' · 行情 '+X.esc(a.lastTrade):'')+'</span></div>'+
    '<div class="vc-q">'+(i?'接着问：':'问：')+X.esc(a.q)+'</div>'+
    '<div class="vc-h'+(v.headline.length>12?' long':'')+'">'+X.esc(v.headline)+'</div>'+
    '<div class="meter"><div class="rail"><span class="knob" style="left:'+(src._pos!=null?src._pos:50)+'%"></span></div>'+
      '<div class="lab"><span>利空</span><b style="color:'+stCol+'">'+stanceTxt(v.stance)+' '+(v.stance>0?'+':'')+v.stance.toFixed(2)+'</b><span>利好</span></div></div>'+
    '<ol class="vc-p">'+v.points.map(p=>'<li>'+X.esc(p)+'</li>').join('')+'</ol>'+
    (ev.length?'<div class="vc-ev">'+ev.map((e,k)=>'<button data-ev="'+k+'" title="在左侧焦点面板打开'+(src.archived?'（按事件键回查）':'')+'"><i style="background:rgb('+sentRGB(e.sent)+')"></i>'+X.esc(clip(e.title,14))+'</button>').join('')+'</div>':'')+
    (fu.length?'<div class="vc-fu"><em>接着问</em>'+fu.map((f,k)=>'<button data-fu="'+k+'"'+(f.src==='ai'?' class="ai"':'')+'>'+X.esc(f.q)+'</button>').join('')+'</div>':'')+
    '<div class="vc-f"><span class="by">'+(src.archived?X.esc(a.byTxt||a.by||''):a.by||'')+'</span>'+
      (src.archived?'<span class="vc-b"><button data-a="again" class="pri">重新演示</button><button data-a="close">关闭</button></span>'
        :'<span class="vc-b"><button data-a="png" class="pri">导出 PNG</button><button data-a="text" title="打开副驾，以本场摘要为上下文展开文字分析">展开成文字</button>'+
          (latest?'<button data-a="replay">重播</button>':'')+'<button data-a="new" title="清场重开一个新话题">新话题</button><button data-a="home" class="x" title="回全景（结束本场）">✕</button></span>'+
          '<div class="vc-exp"><button data-x="act">当前幕 PNG</button><button data-x="all">整场长图 · '+N+' 幕</button></div>')+
    '</div><div class="vc-disc">AI 生成 · 不构成投资建议'+(src.archived?' · 收件箱回看（本场 '+N+' 幕）':' · 已归档收件箱'+(N>1?'（本场 '+N+' 幕）':''))+'</div></div>';
  X.el.verdict.classList.add('on');
  src._pos=pos;
  requestAnimationFrame(()=>setTimeout(()=>{ const k=X.el.verdict.querySelector('.knob'); if(k)k.style.left=pos+'%'; },low()?0:220));
}
/* 收件箱：一场一条（同 session 更新同一条记录），点开恢复多幕观点卡 */
function archive(){
  if(!sess||!sess.acts.length)return;
  const acts=sess.acts.map(a=>({q:a.q,headline:a.verdict.headline,stance:a.verdict.stance,points:a.verdict.points,
    evidence:a.verdict.evidence.map(e=>({key:e.key,title:e.title,sent:e.sent})),when:a.when,lastTrade:a.lastTrade,
    by:a.offline?'离线剧本 · '+(a.why||''):'AI 导演 · 历史演出'}));
  const L=acts[acts.length-1], N=acts.length;
  try{
    X.inboxAdd({type:'director',key:'dir:'+sess.id,title:'导演 · '+L.headline+(N>1?'（'+N+' 幕）':''),
      body:acts.map((a,i)=>(N>1?(i+1)+'. ':'')+'问：'+a.q).join(' ｜ ')+' ｜ '+L.points.join('；'),silent:true,
      action:{kind:'director',v:{sid:sess.id,acts}}});
  }catch(e){}
}
/* 收件箱回看：只弹观点卡（多幕可翻页；不重演，重演需再次提问）。兼容旧格式（单幕平铺） */
function showArchived(v){
  if(run||sh)abort();
  const L=Array.isArray(v.acts)&&v.acts.length?v.acts:[v];
  arch={archived:true,acts:L.map(a=>({q:a.q,when:a.when,lastTrade:a.lastTrade,byTxt:a.by,
    verdict:{headline:a.headline,stance:+a.stance||0,points:a.points||[],evidence:a.evidence||[],followups:[]}})),view:L.length-1};
  body('dir-archive',1);
  renderVerdict(arch);
}
/* 翻页：舞台直接恢复到该幕定格终态（上一幕作残影），不重播；翻回最新幕可继续追问 */
function pageTo(i){
  const src=arch||sess; if(!src)return;
  i=cl(i,0,src.acts.length-1); if(i===src.view)return;
  src.view=i;
  if(!arch&&sh){
    hideMenu();
    const a=sess.acts[i];
    if(a.snap){ sh.restore(a.snap,i>0?sess.acts[i-1].snap:null); X.state.dirDim=sh.dim.v0; }
    renderVerdict(sess); sh.measure();
    status('freeze','定格','第 '+(i+1)+'/'+sess.acts.length+' 幕'+(i<sess.acts.length-1?' · 回看':''));
  }else renderVerdict(src);
}
function replay(){
  if(!frozen()||sess.view!==sess.acts.length-1)return;
  const i=sess.view, a=sess.acts[i], list=a.cmds.slice();
  if(i>0){ sh.restore(sess.acts[i-1].snap,i>1?sess.acts[i-2].snap:null); }
  else{ sh.clearOverlays(); sh.setGhost(null); sh.hl.clear(); sh.links=[]; sh.notes.clear(); sh.sectorGlow.clear(); sh.focusId=null; sh.beat=0; }
  sh.freeze=false;
  if(!begin(a.q,i>0?'cont':'replay'))return;
  if(i===0){ sh.setDim(.5); sh.aim(0,0,1.06); }
  Object.assign(run,{phase:'directing',offline:a.offline,why:a.why,tok:a.tok,firstAt:performance.now(),replayIdx:i,cont:false,focus:a.focus,actNo:i+1,by0:a.by});
  run.inChars=a.inChars; run.ctxChars=a.ctxChars;
  makeSeq();
  status('directing','重播',list.length+' 条指令');
  for(const c of list)seq.push(c);
  seq.end();
}
/* 中断：silent=内部重开不收尾；keepView=保持当前镜头（用户拖拽/滚轮接管时） */
function abort(silent,keepView){
  if(run){ run.aborted=true; try{ run.ctrl.abort(); }catch(e){} }
  run=null; if(seq)seq.finished=true;
  if(silent)return;
  hideMenu();
  if(sh){ sh.clearOverlays(); sh=null; }
  seq=null; S=null; sess=null; arch=null;
  X.state.dirHi=null; X.state.dirGhost=null; X.state.dirDim=1;
  body('dir-on',0); body('dir-play',0); body('dir-freeze',0); body('dir-archive',0); body('dir-hot',0);
  X.el.verdict.classList.remove('on');
  clearCaption();
  if(!keepView){ const tv=X.state.tview; tv.k=1; tv.tx=0; tv.ty=0; }
  status('idle','导演待命','');
  syncPlaceholder();
  syncPresets();
}
/* 新话题：结束本场、清场，输入条回到导演提问（预设弹出） */
function newTopic(){
  abort();
  if(!dirMode)setMode(true,true,true); /* 本次会话内打开舞台开关（不改用户的持久偏好） */
  presetsOpen=true; syncPresets();
  X.el.input.focus();
}

/* ---------- 指着问：定格态点舞台上的簇 / 箭头标签 / 标注卡 → 小菜单 ---------- */
const titleOf=id=>{ const e=S&&S.byId[id]; if(!e)return id; return e.kind==='cluster'?e.short:e.kind==='ticker'?e.name:e.kind==='index'?e.label:e.kind==='sector'?e.name+' 扇区':(e.label||id); };
function targetOf(id,id2,label){
  const e=S&&S.byId[id]; if(!e||/all|ring/.test(e.kind))return null;
  return {id,id2:id2||null,kind:e.kind,title:id2?titleOf(id)+' → '+titleOf(id2):titleOf(id),label:label||''};
}
function hitTest(x,y){
  for(const h of sh.hot){
    if(x<h.x||x>h.x+h.w||y<h.y||y>h.y+h.h)continue;
    if(h.kind==='link')return targetOf(h.l.from,h.l.to,h.l.label);
    if(h.kind==='item')return targetOf(h.it.anchor);
  }
  let best=null, bd=1e9;
  for(const id of new Set([...sh.hl.keys(),...sh.ghost.hl,...sh.involved()])){
    const e=S.byId[id]; if(!e||!/cluster|index|ticker/.test(e.kind))continue;
    const p=sh.ws(sh.posOf(id)), d=Math.hypot(x-p.x,y-p.y), r=e.kind==='cluster'?sh.sizeOf(id)+10:12;
    if(d<r&&d<bd){ bd=d; best=id; }
  }
  return best?targetOf(best):null;
}
function openMenu(t,x,y){
  const m=X.el.menu; if(!m||!t)return;
  m._t=t;
  const srcOk=t.kind==='cluster'||t.kind==='ticker'||(t.id2&&S.byId[t.id2]&&S.byId[t.id2].kind==='cluster');
  m.innerHTML='<div class="dm-h"><i></i><span>'+X.esc(clip(t.title,26))+'</span></div>'+
    '<button data-m="why"><b>为什么重要</b><em>以它为主角续演</em></button>'+
    '<button data-m="stocks"><b>影响哪些股</b><em>光笔画到关联标的</em></button>'+
    '<button data-m="src"'+(srcOk?'':' disabled')+'><b>看原始报道</b><em>'+(srcOk?'左侧焦点面板打开':'指数 / 扇区无原始报道')+'</em></button>';
  m.classList.add('on');
  const W=sh.w, H=sh.h, mw=m.offsetWidth||200, mh=m.offsetHeight||150;
  let px=x+14, py=y+10;
  if(px+mw>W-10)px=x-14-mw;
  if(py+mh>H-10)py=H-10-mh;
  m.style.left=Math.max(10,px)+'px'; m.style.top=Math.max(40,py)+'px';
}
function hideMenu(){ const m=X.el&&X.el.menu; if(m&&m.classList.contains('on')){ m.classList.remove('on'); m._t=null; } }
function pointAsk(t,intent,opt){
  if(!t||!frozen())return;
  hideMenu();
  if(intent==='src'){ openSource(t); return 'src'; }
  const q=pointQ(intent,t.id2?titleOf(t.id):t.title,t.id2?titleOf(t.id2):null);
  const arg=intent==='stocks'&&t.id2&&S.byId[t.id].kind!=='cluster'&&S.byId[t.id2].kind==='cluster'?t.id2:t.id;
  ask(q,{key:intent,arg,arg2:intent==='why'?t.id2:null},{...(opt||{}),cont:true,focus:{id:t.id,id2:t.id2,title:t.title,intent,kind:t.kind}});
}
/* 看原始报道：左侧焦点面板打开簇（时间线）/ 个股工作台；舞台保持定格、观点卡不关 */
function openSource(t){
  const ids=[t.id,t.id2].filter(Boolean).map(id=>S.byId[id]);
  const c=ids.find(e=>e&&e.kind==='cluster'), tk=ids.find(e=>e&&e.kind==='ticker');
  if(c){ if(!X.openCluster(c.key))X.toast('该事件簇已不在雷达上','alert'); }
  else if(tk)X.openStock(tk.code);
}
function openEvidence(k){
  const src=arch||sess; if(!src)return;
  const e=(src.acts[src.view].verdict.evidence||[])[k]; if(!e)return;
  if(!X.openCluster(e.key))X.toast('该事件簇已不在雷达上（可能已过期）','alert');
}
function askFollow(k,opt){
  if(!frozen()||sess.view!==sess.acts.length-1)return;
  const f=sess.acts[sess.acts.length-1].verdict.followups[k]; if(!f)return;
  ask(f.q,f.key?{key:f.key,arg:f.arg}:matchPreset(f.q),{...(opt||{}),cont:true});
}
/* 与副驾互通：展开成文字（本场摘要作隐藏上下文，走普通文字对话，默认思考）/ 文字回答 → 舞台演示（新一场） */
function expandText(){
  const src=sess; if(!src||!src.acts.length)return;
  const a=src.acts[src.view];
  const ctx='【舞台演示上下文 · 导演模式本场摘要（id 为舞台内部编号，回答时用名称）】\n'+buildContext(src.acts.slice(0,src.view+1),3)+
    '\n请基于以上舞台演示的结论，用文字把最后一幕的问题展开讲透：逻辑链、关键数据、需要跟踪的风险点（可调用工具查证）。';
  if(!X.yushangAiReady?.()||typeof X.yushangCoText!=='function'){ X.toast('文字展开需要自有模型，请先在设置中配置','alert'); return; }
  X.yushangCoText('展开：'+a.q,ctx);
}
function stageFrom(q,a,opt){
  q=clip(String(q||'').split(/问题：/).pop().replace(/附：导演模式本场摘要\s*$/,'').replace(/^\s*展开：/,'').replace(/\s+/g,' ').trim(),60); if(!q)return;
  ask(q,matchPreset(q),{...(opt||{}),chat:{q,a:String(a||'')}});
}

/* ---------- 导出 PNG：雷达帧 + 卡片/小图 + 观点卡（canvas 合成）→ 下载；可选「当前幕」或「整场长图」 ---------- */
function composeAct(act,i){
  const src=X.cv, W=src.width, H=src.height, k=W/Math.max(sh.w,1);
  const c=document.createElement('canvas'); c.width=W; c.height=H;
  const g=c.getContext('2d');
  g.fillStyle='#04060C'; g.fillRect(0,0,W,H);
  g.drawImage(src,0,0);
  g.scale(k,k);
  const w=sh.w, h=sh.h;
  /* 就地卡片（老化签 / 标注签 / 小图 / 残影；折叠的已由雷达帧画成圆点） */
  for(const it of [...sh.items.values(),...sh.gItems.values()]){
    if(it.old||it.x==null||it.el.classList.contains('fold'))continue;
    const el=it.el, x=it.x, y=it.y, iw=el.offsetWidth, ih=el.offsetHeight;
    g.globalAlpha=it.ghost?.35:1;
    g.fillStyle='rgba(9,12,22,.9)'; g.strokeStyle=it.kind==='card'?'rgba(148,180,230,.2)':'rgba(167,155,250,.4)';
    g.beginPath(); g.roundRect(x,y,iw,ih,it.kind==='card'&&it.past?6:9); g.fill(); g.stroke();
    if(it.kind==='chart'){
      const rec=sh.charts.find(r=>r.it===it);
      g.fillStyle='#E9EFF8'; g.font='600 12px "PingFang SC"'; g.fillText(el.querySelector('.ch-h b').textContent,x+12,y+20);
      if(rec)g.drawImage(rec.cv,x+12,y+28,rec.cv.width/rec.dpr,rec.cv.height/rec.dpr);
    }else{
      const hb=el.querySelector('.tg-h b'), pc=el.querySelector('.tg-h .pc');
      const t=el.querySelector('.ttl')?el.querySelector('.ttl').textContent:hb?hb.textContent+(pc?' '+pc.textContent:''):el.textContent;
      g.fillStyle='#E9EFF8'; g.font=(it.past?'500 10.5px':'600 12px')+' "PingFang SC"';
      g.fillText(clip(t,it.past?18:22),x+12,y+(it.past?16:22));
      const nts=[...el.querySelectorAll('.nt')].map(n=>n.textContent);
      if(!it.past)nts.forEach((n,i)=>{ g.fillStyle='#DCD6FF'; g.font='500 11px "PingFang SC"'; g.fillText('✦ '+n,x+12,y+42+i*17); });
    }
    g.globalAlpha=1;
  }
  /* 观点卡 */
  const v=act.verdict, cw=372, x=w-cw-22, N=sess?sess.acts.length:1;
  const ph=196+v.points.length*32, y=Math.max(40,h/2-ph/2);
  const grd=g.createLinearGradient(0,y,0,y+ph); grd.addColorStop(0,'rgba(20,15,42,.95)'); grd.addColorStop(1,'rgba(9,11,21,.96)');
  g.fillStyle=grd; g.strokeStyle='rgba(167,155,250,.4)'; g.lineWidth=1; g.beginPath(); g.roundRect(x,y,cw,ph,14); g.fill(); g.stroke();
  g.fillStyle='rgba(167,155,250,.9)'; g.font='500 9.5px "IBM Plex Mono"'; g.textAlign='left'; g.fillText('ANTITONE · 观点卡 VERDICT'+(N>1||i>0?' · 第 '+(i+1)+' 幕':''),x+22,y+28);
  g.textAlign='right'; g.fillStyle='rgba(102,118,143,1)'; g.fillText(act.when||bjNow(),x+cw-22,y+28); g.textAlign='left';
  g.fillStyle='rgba(154,169,192,1)'; g.font='400 12px "PingFang SC"'; g.fillText((i?'接着问：':'问：')+clip(act.q,26),x+22,y+54);
  let fs=v.headline.length>12?22:26; /* 标题超宽：逐级缩字号（≥15px）再截断，不溢出卡片 */
  const hf=()=>'600 '+fs+'px "Songti SC","STSong",serif';
  g.font=hf(); while(fs>15&&g.measureText(v.headline).width>cw-44){ fs--; g.font=hf(); }
  let hl=v.headline; while(hl.length>4&&g.measureText(hl).width>cw-44)hl=hl.slice(0,-2)+'…';
  g.fillStyle='#F4F2FF'; g.fillText(hl,x+22,y+92);
  const ry=y+112, rx0=x+22, rw=cw-44;
  const rg=g.createLinearGradient(rx0,0,rx0+rw,0); rg.addColorStop(0,'#3ED3A3'); rg.addColorStop(.5,'rgba(150,176,214,.5)'); rg.addColorStop(1,'#F2606B');
  g.fillStyle=rg; g.beginPath(); g.roundRect(rx0,ry,rw,6,3); g.fill();
  const kx=rx0+(v.stance+1)/2*rw; g.fillStyle='#fff'; g.beginPath(); g.arc(kx,ry+3,6,0,TAU); g.fill(); g.strokeStyle='rgba(167,155,250,.7)'; g.lineWidth=3; g.stroke(); g.lineWidth=1;
  g.font='500 10.5px "IBM Plex Mono","PingFang SC"'; g.textAlign='center';
  g.fillStyle=v.stance>.15?'#F2606B':v.stance<-.15?'#3ED3A3':'#9AA9C0'; g.fillText(stanceTxt(v.stance)+' '+(v.stance>0?'+':'')+v.stance.toFixed(2),rx0+rw/2,ry+22);
  g.fillStyle='rgba(102,118,143,1)'; g.textAlign='left'; g.fillText('利空',rx0,ry+22); g.textAlign='right'; g.fillText('利好',rx0+rw,ry+22); g.textAlign='left';
  v.points.forEach((p,j)=>{
    const yy=ry+56+j*32;
    g.strokeStyle='rgba(148,180,230,.1)'; g.beginPath(); g.moveTo(x+22,yy-20); g.lineTo(x+cw-22,yy-20); g.stroke();
    g.fillStyle='#A79BFA'; g.font='500 10px "IBM Plex Mono"'; g.fillText(String(j+1).padStart(2,'0'),x+22,yy);
    g.fillStyle='#E9EFF8'; g.font='500 12.5px "PingFang SC"'; g.fillText(p,x+46,yy);
  });
  g.fillStyle='rgba(70,83,107,1)'; g.font='400 9.5px "IBM Plex Mono","PingFang SC"';
  g.fillText((act.offline?'离线剧本 · 真实数据确定性生成':'AI 导演')+' · 不构成投资建议',x+22,y+ph-16);
  g.fillStyle='rgba(233,239,248,.85)'; g.font='500 11px "Space Grotesk","PingFang SC"'; g.fillText('ANTITONE  导演模式',18,24);
  return c;
}
function shrink(c,maxW){
  if(c.width<=maxW)return c;
  const k=maxW/c.width, o=document.createElement('canvas'); o.width=maxW; o.height=Math.round(c.height*k);
  const g=o.getContext('2d'); g.imageSmoothingQuality='high'; g.drawImage(c,0,0,o.width,o.height); return o;
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
/* 整场长图：每幕 = 幕序条 + 舞台快照（含观点卡）纵向拼接；缺快照的幕临时翻过去现抓 */
async function composeLong(){
  const N=sess.acts.length, cur=sess.view, shots=[];
  for(let i=0;i<N;i++){
    let s=sess.acts[i].shot;
    if(!s){ pageTo(i); await sleep(low()?350:1300); if(!sh)return null; s=sess.acts[i].shot=shrink(composeAct(sess.acts[i],i),1600); }
    shots.push(s);
  }
  if(sess.view!==cur)pageTo(cur);
  const W=Math.max(...shots.map(s=>s.width)), sc=W/Math.max(sh.w,1), head=Math.round(64*sc), band=Math.round(40*sc), foot=Math.round(34*sc);
  const H=head+shots.reduce((a,s)=>a+band+s.height,0)+foot;
  const c=document.createElement('canvas'); c.width=W; c.height=H;
  const g=c.getContext('2d');
  g.fillStyle='#04060C'; g.fillRect(0,0,W,H);
  const T=(t,x,y,font,col,al)=>{ g.font=font.replace(/(\d+(?:\.\d+)?)px/,(m,n)=>(n*sc).toFixed(1)+'px'); g.fillStyle=col; g.textAlign=al||'left'; g.fillText(t,x*sc,y*sc); };
  T('ANTITONE · 导演模式 · 整场 '+N+' 幕',22,30,'600 15px "Space Grotesk","PingFang SC"','#E9EFF8');
  T('问：'+clip(sess.acts[0].q,40),22,50,'400 12px "PingFang SC"','#9AA9C0');
  T(sess.acts[N-1].when||bjNow(),W/sc-22,30,'500 11px "IBM Plex Mono"','#66768F','right');
  let y=head;
  shots.forEach((s,i)=>{
    const a=sess.acts[i], v=a.verdict;
    g.fillStyle='rgba(167,155,250,.08)'; g.fillRect(0,y,W,band);
    g.fillStyle='rgba(167,155,250,.55)'; g.fillRect(0,y,Math.round(3*sc),band);
    T('第 '+(i+1)+' 幕',22,y/sc+25,'600 12px "IBM Plex Mono","PingFang SC"','#A79BFA');
    T((i?'接着问：':'问：')+clip(a.q,34)+'  →  '+v.headline,80,y/sc+25,'500 12.5px "PingFang SC"','#E9EFF8');
    T(stanceTxt(v.stance)+' '+(v.stance>0?'+':'')+v.stance.toFixed(2),W/sc-22,y/sc+25,'500 11px "IBM Plex Mono"',v.stance>.15?'#F2606B':v.stance<-.15?'#3ED3A3':'#9AA9C0','right');
    y+=band; g.drawImage(s,0,y); y+=s.height;
  });
  T('AI 生成 · 不构成投资建议 · 数据来自 Antitone 雷达真实情报与行情快照',22,y/sc+22,'400 10px "PingFang SC"','#46536B');
  return c;
}
async function exportPNG(mode){
  if(!sess||!sh||!sess.acts.length)return;
  const all=mode==='all'&&sess.acts.length>1;
  let c;
  try{
    if(all){ X.toast('正在拼接整场长图（'+sess.acts.length+' 幕）…','ok'); c=await composeLong(); }
    else c=composeAct(sess.acts[sess.view],sess.view);
  }catch(e){ console.warn('[导演] 合成失败',e); }
  if(!c){ X.toast('导出失败','alert'); return; }
  const blob=await new Promise(r=>c.toBlob(r,'image/png'));
  X.state._dirPng=c; /* 调试钩子读取 */
  /* 落盘到「下载」：Rust save_download（原始字节 IPC，文件名净化 + 重名加序号）；非 Tauri 退回 <a download>。
     另尽力复制到剪贴板（WebView 需用户手势，调试钩子触发时会失败） */
  let saved=false, copied=false, path='';
  const name='antitone-director-'+(all?'session-':'')+Date.now()+'.png';
  try{ if(X.saveDownload){ path=await X.saveDownload(new Uint8Array(await blob.arrayBuffer()),name); saved=true; } }catch(e){ console.warn('[导演] 保存 PNG 失败',e); }
  if(!saved)try{ const a=document.createElement('a'); a.download=name; a.href=URL.createObjectURL(blob); a.click(); saved=true; setTimeout(()=>URL.revokeObjectURL(a.href),30e3); }catch(e){}
  try{ await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]); copied=true; }catch(e){}
  X.state._dirPngPath=path;
  X.toast(saved||copied?(all?'整场长图':'观点卡')+' PNG 已'+(saved?'保存到「下载」'+(path?'/'+String(path).split(/[\\/]/).pop():''):'')+(saved&&copied?'，并':'')+(copied?'复制到剪贴板':''):'导出失败',saved||copied?'ok':'alert',
    path?7000:0,path&&X.reveal?{label:'在访达中显示',fn:()=>X.reveal(path)}:null);
}

/* ================= 入口：副驾输入条「舞台演示」开关 + 预设 + 命令面板 ================= */
function presets(){
  if(presetCache&&Date.now()-presetCache.at<30e3)return presetCache.list;
  let list=[];
  try{ const S0=buildStage(); if(S0.clusters.length)list=buildPresets(S0); }catch(e){ console.warn('[导演] 预设生成失败',e); }
  if(list.length)presetCache={at:Date.now(),list}; /* 空舞台不缓存（启动早期簇还没落地） */
  if(!X.state.dirBreadthTried&&!X.breadth()){ /* 宽度未就绪：拉一次后重排预设（补上「某行业为什么领跌」） */
    X.state.dirBreadthTried=1;
    Promise.resolve(X.fetchBreadth()).then(d=>{ if(d){ presetCache=null; syncPresets(); } }).catch(()=>{});
  }
  return list;
}
function syncPresets(){
  const box=X.el.pre;
  const on=dirMode&&presetsOpen&&!run&&!document.body.classList.contains('dir-archive');
  if(on){
    const list=presets();
    box.innerHTML='<div class="dp-h"><span class="dp-spark">✦</span><b>舞台演示 · 今日可问</b><em>基于当前雷达真实情报 · Esc 回全景</em></div>'+
      (list.length?list.map((p,i)=>'<button class="dp" data-i="'+i+'"><span class="pn">0'+(i+1)+'</span><span class="pq">'+X.esc(p.q)+'</span><span class="ph">'+X.esc(p.hint)+'</span></button>').join('')
        :'<div class="dp-empty">雷达上还没有足够的事件簇</div>');
  }
  box.classList.toggle('on',on);
}
const PH_DIR='问导演：某板块为什么跌 / 传导链怎么走 / 我的持仓受什么影响（AI 在雷达上演示）';
function syncPlaceholder(){
  const inp=X.el.input;
  if(!inp._ph0)inp._ph0=inp.placeholder;
  inp.placeholder=frozen()?'接着问…（基于本场）':dirMode?PH_DIR:inp._ph0;
}
function setMode(on,quiet,noSave){
  dirMode=!!on;
  if(!noSave)try{ localStorage.setItem('pulse_dir_mode',dirMode?'1':'0'); }catch(e){}
  X.el.btn.classList.toggle('on',dirMode);
  X.el.bar.classList.toggle('dir',dirMode);
  syncPlaceholder();
  presetsOpen=dirMode&&!quiet; presetCache=null; /* 启动恢复开关时不主动弹预设，聚焦输入条再弹 */
  syncPresets();
}
function runPreset(i){
  const p=presets()[i]; if(!p)return;
  presetsOpen=false; X.el.input.blur();
  ask(p.q,p);
}
function matchPreset(q){ return presets().find(p=>p.q===q)||null; }
/* 演示入口：#director:auto=N / key= / ask=（仅读 location.hash，无网络轮询）
   开发版另有脚本队列 then=步骤|步骤…（每步在上一幕定格后执行）：fu0 推荐追问 · q:文本 续问 · pt:cNN:why|stocks|src 指着问 ·
   menu:cNN 只弹菜单 · page:N 翻页（-1=最新）· ev:N 证据 · exp:act|all 导出 · text 展开成文字 · costage 副驾回答→舞台 · new · esc · wait:ms */
let devQ=[], devOpt={}, devGap=3500;
function devCmd(s){
  const P=new URLSearchParams(s);
  if(P.has('mode'))setMode(P.get('mode')!=='0');
  if(P.has('lowmotion'))X.setLowMotion(P.get('lowmotion')==='1');
  const opt={offline:P.get('offline')==='1',fail:P.get('fail')==='1',hold:+P.get('hold')||0};
  if(P.has('then')){ devQ=P.get('then').split('|').filter(Boolean); devOpt={offline:opt.offline}; devGap=+P.get('gap')||3500;
    if(!P.has('auto')&&!P.has('key')&&!P.has('ask'))devNext(); } /* 无开场提问：脚本直接开跑 */
  if(P.has('auto')||P.has('key'))waitStage(()=>{ const L=presets(), p=P.has('key')?L.find(x=>x.key===P.get('key')):L[+P.get('auto')]; if(p)ask(p.q,p,opt); else X.toast('无此预设','alert'); });
  if(P.has('ask'))ask(P.get('ask'),null,opt);
  if(P.has('abort'))abort();
  if(P.has('esc'))escape();
  if(P.has('replay'))replay();
  if(P.has('png'))exportPNG(P.get('png'));
  if(P.has('coask')&&X.yushangAiReady?.()&&X.yushangCoText)X.yushangCoText(P.get('coask'));
  if(P.has('costop'))X.coStop();
  if(P.has('drag')){ interrupt(); }
}
function devNext(){ if(devQ.length)setTimeout(devStep,devGap); }
/* @N = 当前幕第 N 个点亮簇；@LN = 当前画面第 N 个可点的箭头标签（返回 [target, 屏幕点]） */
function devTarget(arg){
  const a=sess&&sess.acts[sess.view]; if(!a||!sh)return [targetOf(arg),null];
  let m=arg.match(/^@L(\d+)$/);
  if(m){ const hs=sh.hot.filter(x=>x.kind==='link'), h=hs[+m[1]]||hs[0]; if(!h)return [null,null]; return [targetOf(h.l.from,h.l.to,h.l.label),{x:h.x+h.w/2,y:h.y+h.h/2}]; }
  m=arg.match(/^@(\d+)$/);
  const id=m?(a.lit[+m[1]]||{}).id:arg;
  return [targetOf(id),id&&sh.posOf(id)?sh.ws(sh.posOf(id)):null];
}
function devStep(){
  const s=devQ.shift(); if(!s)return;
  const i=s.indexOf(':'), k=i<0?s:s.slice(0,i), arg=i<0?'':s.slice(i+1);
  console.info('[导演·dev] 步骤',s);
  const wait=['q','pt','costage','auto','ask','cpstage'].includes(k)&&!(k==='pt'&&/:src$/.test(arg)); /* 会开新一幕 / 新一场的步骤：等定格后再续 */
  try{
    if(/^fu\d$/.test(s))return askFollow(+s.slice(2),devOpt);
    switch(k){
      case 'q': ask(arg,null,{...devOpt,cont:true}); break;
      case 'pt':{ const [id,intent]=arg.split(':'); const r=pointAsk(devTarget(id)[0],intent||'why',devOpt); if(r==='src')break; return; }
      case 'menu':{ const [t,p]=devTarget(arg); if(t&&p)openMenu(t,p.x,p.y); break; }
      case 'hide': hideMenu(); break;
      case 'page': pageTo(+arg<0?(arch||sess).acts.length-1:+arg); break;
      case 'ev': openEvidence(+arg||0); break;
      case 'exp': exportPNG(arg||'act'); break;
      case 'text': expandText(); break;
      case 'costage':{ /* 等副驾回答出现「在舞台上演示」后触发（沿用 devOpt 的离线开关） */
        let n=0; const poll=()=>{ const b=[...document.querySelectorAll('#coBody .co-stage')].pop(), t=b&&b.closest('.co-turn');
          if(t)stageFrom(t.querySelector('.co-q-b').textContent,t.querySelector('.co-a').innerText,devOpt); else if(++n<300)setTimeout(poll,1000); }; poll(); return; }
      case 'off': devOpt.offline=arg!=='0'; break;
      case 'chats': document.querySelectorAll('#briefOverlay.on,#reportOverlay.on').forEach(o=>o.classList.remove('on')); if(X.openChats)X.openChats(); break; /* 先收起启动时自动弹出的早/午报 */
      case 'cpstage':{ const b=[...document.querySelectorAll('#chatDetail .ch-ops button[data-op="stage"]')].pop(); if(b){ b.click(); return; } break; }
      case 'auto':{ const p=presets()[+arg||0]; if(p){ ask(p.q,p,devOpt); return; } break; }
      case 'ask': ask(arg,null,devOpt); return;
      case 'new': newTopic(); break;
      case 'esc': escape(); break;
      case 'wait': setTimeout(devStep,+arg||1000); return;
      case 'arch':{ const it=X.inboxLatest&&X.inboxLatest('director')[+arg||0]; if(it&&it.action)showArchived(it.action.v); break; }
    }
  }catch(e){ console.warn('[导演·dev] 步骤失败',s,e); }
  if(!wait)devNext();
}
function waitStage(fn,tries){
  const n=X.state.clusters.filter(c=>c.fa>.5).length;
  if(n>=6||tries>60)return fn();
  setTimeout(()=>waitStage(fn,(tries||0)+1),1000);
}

/* ---------- 对主程序暴露 ---------- */
function frame(now,w,h){
  const dt=lastT?(now-lastT)/1000:.016; lastT=now;
  if(!sh)return;
  if(X.state.layer!=='radar'&&run){ abort(); return; }
  /* 思考期预演：镜头在候选簇间缓慢巡游（等待首包约 50s，舞台不能是死的）；续演幕保持当前画面不巡游 */
  if(run&&run.phase==='thinking'&&!run.cont&&sh.cands&&sh.cands.length&&!low()){
    const i=Math.floor((now-run.t0-3000)/6500);
    if(i>=0&&i!==run.preIdx){ run.preIdx=i; const e=sh.cands[i%Math.min(4,sh.cands.length)]; sh.follow={id:e.id,z:1.3}; sh.focusId=null; }
  }
  sh.step(now,dt,w,h);
  if(seq&&run){
    seq.tick(now);
    if(run.phase==='thinking')status('thinking',run.cont?'续演思考中':'思考中',((now-run.t0)/1000).toFixed(1)+'s');
    else if(run.phase==='directing'&&seq.pending)status(run.offline?'offline':'directing',run.offline?'离线剧本':'编排中','已执行 '+seq.executed+' · 排队 '+seq.pending+(run.offline&&run.why?' · '+run.why:''));
  }
}
function draw(g,w,h,now){ if(sh)sh.draw(g,w,h,now); }
/* 用户拖拽/滚轮：演出中 → 中断并保持当前镜头；定格后 → 释放镜头给用户（续演时从这里接回） */
function interrupt(){
  if(!sh)return;
  hideMenu();
  if(run&&run.phase!=='freeze'){ abort(false,true); X.toast('已中断舞台演示','ok'); }
  else sh.camFree=true;
}
/* 雷达 mousedown（主程序在拖拽/选中之前先问导演）：定格态命中簇 / 箭头标签 / 标的节点 → 弹「指着问」菜单并吞掉本次点击 */
function pointDown(e){
  if(!frozen())return false;
  const r=X.stage.getBoundingClientRect(), x=e.clientX-r.left-X.stage.clientLeft, y=e.clientY-r.top-X.stage.clientTop;
  const t=hitTest(x,y);
  if(!t){ hideMenu(); return false; }
  openMenu(t,x,y); return true;
}
/* Esc：菜单 → 演出/定格/收件箱回看 → 回全景（结束本场）；返回 true 表示已处理 */
function escape(){
  if(X.el.menu&&X.el.menu.classList.contains('on')){ hideMenu(); return true; }
  if(run||sh){ abort(); return true; }
  if(document.body.classList.contains('dir-archive')){ abort(); return true; }
  if(presetsOpen&&dirMode){ presetsOpen=false; syncPresets(); return true; }
  return false;
}
/* 副驾输入条回车：舞台演示开启 → 新一场；定格中（任何入口开的场）→ 同场续演 */
function routeAsk(){
  const fz=frozen();
  if(!dirMode&&!fz)return false;
  const q=X.el.input.value.trim(); if(!q)return true;
  X.el.input.value=''; X.el.input.blur(); presetsOpen=false;
  ask(q,matchPreset(q),{cont:fz});
  return true;
}
function commands(){
  const L=[{k:'导演模式：舞台演示 开/关（AI 在雷达上编排演出）',run:()=>{ setMode(!dirMode); X.el.input.focus(); }}];
  if(frozen())L.push({k:'导演：新话题（结束本场、清场重开）',run:newTopic});
  presets().forEach((p,i)=>L.push({k:'导演：'+p.q,run:()=>runPreset(i)}));
  return L;
}

export function initDirector(deps){
  X=deps;
  X.el={status:$('#dirStatus'),cap:$('#dirCap'),verdict:$('#dirVerdict'),pre:$('#dirPre'),btn:$('#coDir'),bar:$('#coBar'),input:$('#coInput'),menu:$('#dirMenu'),newBtn:$('#coNewTopic')};
  X.layer=$('#dirLayer');
  X.state.dirHi=null; X.state.dirGhost=null; X.state.dirDim=1;
  X.el.btn.onclick=()=>{ setMode(!dirMode); X.el.input.focus(); };
  if(X.el.newBtn)X.el.newBtn.onclick=()=>newTopic();
  X.el.input.addEventListener('focus',()=>{ if(dirMode&&!run){ presetsOpen=true; syncPresets(); } });
  X.el.input.addEventListener('blur',()=>setTimeout(()=>{ if(document.activeElement!==X.el.input&&!X.el.pre.matches(':hover')){ presetsOpen=false; syncPresets(); } },180));
  X.el.pre.addEventListener('mousedown',e=>e.preventDefault()); /* 点预设不夺输入框焦点 */
  X.el.pre.addEventListener('click',e=>{ const b=e.target.closest('.dp'); if(b)runPreset(+b.dataset.i); });
  X.el.status.querySelector('.st-esc').onclick=()=>abort();
  X.el.verdict.addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b||b.disabled)return;
    if(b.dataset.fu!=null)return askFollow(+b.dataset.fu);
    if(b.dataset.ev!=null)return openEvidence(+b.dataset.ev);
    if(b.dataset.x){ X.el.verdict.classList.remove('exp'); return exportPNG(b.dataset.x); }
    const k=b.dataset.a;
    if(k==='png'){ if(sess&&sess.acts.length>1)X.el.verdict.classList.toggle('exp'); else exportPNG('act'); }
    else if(k==='text')expandText();
    else if(k==='replay')replay();
    else if(k==='new')newTopic();
    else if(k==='prev'||k==='next'){ const src=arch||sess; if(src)pageTo(src.view+(k==='next'?1:-1)); }
    else if(k==='home'||k==='close')abort();
    else if(k==='again'){ const a=arch&&arch.acts[arch.view]; abort(); if(a)ask(a.q,matchPreset(a.q)); }
  });
  /* 指着问：定格态点就地卡片 / 标注签（DOM）→ 菜单；菜单项 → 续演 / 看原始报道 */
  X.layer.addEventListener('click',e=>{
    const el=e.target.closest('.dir-ov'); if(!el||!el._it||!frozen())return;
    const t=targetOf(el._it.anchor); if(!t)return;
    const r=X.stage.getBoundingClientRect();
    openMenu(t,e.clientX-r.left-X.stage.clientLeft,e.clientY-r.top-X.stage.clientTop);
  });
  if(X.el.menu)X.el.menu.addEventListener('click',e=>{ const b=e.target.closest('button[data-m]'); if(b&&!b.disabled&&X.el.menu._t)pointAsk(X.el.menu._t,b.dataset.m); });
  X.stage.addEventListener('mousemove',e=>{ if(!sh)return; const r=X.stage.getBoundingClientRect(); sh.mouse={x:e.clientX-r.left-X.stage.clientLeft,y:e.clientY-r.top-X.stage.clientTop}; });
  X.stage.addEventListener('mouseleave',()=>{ if(sh)sh.mouse=null; });
  try{ if(localStorage.getItem('pulse_dir_mode')==='1')setMode(true,true); }catch(e){}
  /* 自动演示：#director:auto=N（仿原型 ?auto=N），可加 &offline=1；脚本队列 then= 仅开发版生效 */
  const hm=location.hash.match(/^#director:(.+)$/);
  if(hm)waitStage(()=>setTimeout(()=>{
    let h=hm[1];
    if(/(^|&)then=/.test(h))Promise.resolve(X.isDev?X.isDev():false).then(d=>{ if(!d)h=h.replace(/(^|&)then=[^&]*/,''); devCmd(h); });
    else devCmd(h);
  },1500));
  const api={frame,draw,interrupt,escape,routeAsk,commands,showArchived,ask,abort,exportPNG,setMode,pointDown,newTopic,stageFrom,
    get active(){ return !!sh; }, get modeOn(){ return dirMode; }, get frozen(){ return frozen(); }, get run(){ return run; }, get seq(){ return seq; }, get S(){ return S; }, get sess(){ return sess; }};
  return api;
}
