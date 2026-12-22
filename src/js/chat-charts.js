/* 副驾对话内图表：```chart 围栏 → .co-chart 占位 → canvas 手绘（无图表库，风格同 director-charts.js）。
   spec 两种：
   · 内联数据 {"type":"bar|hbar|line|combo","title","x":[...],"series":[{"name","data":[...],"kind":"bar|line"}],"unit"}
     （研报由代码从事实表生成，模型不抄数字）
   · 数据源引用 {"src":"kline","code":"688836","days":120} / {"src":"financials","code":"688836","view":"quarterly|annual|margins"}
     （渲染器自己取真实数据，模型只给代码——杜绝编造）
   流式 90ms 重渲染会反复替换 innerHTML：已画好的图按 spec 缓存成 dataURL，mdLite 直接输出 <img>，不闪烁。
   交互（2026-10-04）：图片上叠一层透明交互层——悬停十字线 + 数值浮窗、点图例显隐系列、长折线拖选放大 / 双击还原。 */

const PAL=['#7FD8FF','#D9A05B','#A79BFA','#3ED3A3','#F2606B'];
const NEG='#3ED3A3'; /* A 股口径：负值 = 绿 */
const GRID='rgba(148,180,230,.13)', AX='rgba(154,169,192,.85)', TX='#C9D4E5', HL='#F2606B';
const SANS='"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif', MONO='"IBM Plex Mono","PingFang SC",monospace';
const W=560, H=250, DPR=2;
const ZOOM_MIN=20; /* 点数 ≥20 的折线 / 组合图才允许拖选放大 */
const imgCache=new Map(); /* specKey → {url,title,spec,layout} */

const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
export function specKey(raw){ return String(raw).replace(/\s+/g,''); }

/* mdLite 用：围栏正文 → 占位 HTML（已缓存则直接给图，并带缓存键供挂交互） */
export function chartHtml(raw){
  const key=specKey(raw);
  let spec=null; try{ spec=JSON.parse(raw); }catch(e){}
  if(!spec||typeof spec!=='object')return '<div class="co-chart bad">图表格式无法解析</div>';
  const hit=imgCache.get(key);
  const tt=(hit&&hit.title)||spec.title, title=tt?'<div class="co-chart-t">'+esc(tt)+'</div>':'';
  if(hit)return '<div class="co-chart" data-ok="1" data-ck="'+esc(key)+'">'+title+'<div class="co-chart-box"><img alt="" src="'+hit.url+'"></div></div>';
  return '<div class="co-chart" data-spec="'+esc(raw)+'">'+title+'<div class="co-chart-ph">图表加载中…</div></div>';
}
/* 未闭合围栏（流式中途）占位 */
export const CHART_PENDING='<div class="co-chart"><div class="co-chart-ph">图表生成中…</div></div>';

function render(spec,opt){
  const cv=document.createElement('canvas'); cv.width=W*DPR; cv.height=H*DPR;
  const layout=drawSpec(cv,spec,DPR,opt);
  return {url:cv.toDataURL('image/png'),layout};
}

/* 挂载：未绘制的占位 → 取数（src 型）→ 画 → 缓存；已绘制但未挂交互的 → 挂交互 */
export function hydrateCharts(root,{fetchSrc}={}){
  const scope=root||document;
  scope.querySelectorAll('.co-chart[data-spec]:not([data-ok])').forEach(async el=>{
    el.dataset.ok='1';
    const raw=el.dataset.spec, key=specKey(raw);
    let spec; try{ spec=JSON.parse(raw); }catch(e){ return; }
    const ph=el.querySelector('.co-chart-ph');
    try{
      if(spec.src){
        if(!fetchSrc)throw new Error('数据源不可用');
        const got=await fetchSrc(spec);
        if(!got)throw new Error('无数据');
        spec={...got,...(spec.title?{title:spec.title}:{})};
        if(!el.querySelector('.co-chart-t')&&spec.title){ const t=document.createElement('div'); t.className='co-chart-t'; t.textContent=spec.title; el.insertBefore(t,el.firstChild); }
      }
      const {url,layout}=render(spec);
      imgCache.set(key,{url,title:spec.title||'',spec,layout});
      if(imgCache.size>60)imgCache.delete(imgCache.keys().next().value);
      const box=document.createElement('div'); box.className='co-chart-box';
      const img=document.createElement('img'); img.alt=spec.title||''; img.src=url; box.appendChild(img);
      if(ph)ph.replaceWith(box); else el.appendChild(box);
      el.dataset.ck=key;
      attach(el);
    }catch(e){
      if(ph)ph.textContent='图表不可用：'+String(e.message||e).slice(0,60);
    }
  });
  scope.querySelectorAll('.co-chart[data-ck]:not([data-ix])').forEach(attach);
}

/* ---------------- 交互层 ---------------- */
function viewSpec(spec,st){
  if(!st.range)return spec;
  const [a,b]=st.range;
  return {...spec,x:spec.x.slice(a,b+1),series:spec.series.map(s=>({...s,data:s.data.slice(a,b+1)})),highlight:undefined};
}
function attach(el){
  const hit=imgCache.get(el.dataset.ck); const box=el.querySelector('.co-chart-box'); const img=box&&box.querySelector('img');
  if(!hit||!hit.spec||!img){ el.dataset.ix='0'; return; }
  el.dataset.ix='1';
  img.draggable=false; /* 否则按住拖动会触发图片原生拖放，吞掉 pointerup（拖选放大失效的根因） */
  const st={hidden:new Set(),range:null,layout:hit.layout,drag:null};
  const ov=document.createElement('canvas'); ov.className='co-chart-ov'; ov.width=W*DPR; ov.height=H*DPR; box.appendChild(ov);
  const tip=document.createElement('div'); tip.className='co-chart-tip'; box.appendChild(tip);
  const badge=document.createElement('button'); badge.className='co-chart-reset'; badge.textContent='已放大 · 双击或点此还原'; box.appendChild(badge);
  const og=ov.getContext('2d');
  const zoomable=()=>hit.spec.type!=='hbar'&&hit.spec.type!=='bar'&&(hit.spec.x||[]).length>=ZOOM_MIN;
  if(zoomable())box.title='拖选一段放大，双击还原';
  const redraw=()=>{ const {url,layout}=render(viewSpec(hit.spec,st),{hidden:st.hidden}); img.src=url; st.layout=layout; badge.style.display=st.range?'':'none'; clear(); };
  const clear=()=>{ og.setTransform(1,0,0,1,0,0); og.clearRect(0,0,ov.width,ov.height); tip.style.opacity='0'; };
  const pos=e=>{ const r=img.getBoundingClientRect(); return {x:(e.clientX-r.left)/r.width*W,y:(e.clientY-r.top)/r.height*H,rw:r.width,rh:r.height}; };
  const idxAt=(lx)=>{ const L=st.layout; return Math.max(0,Math.min(L.n-1,Math.floor((lx-L.L)/L.slot))); };
  const fmtTip=v=>v==null||!isFinite(v)?'—':(Math.abs(v)>=1000?v.toLocaleString('en-US',{maximumFractionDigits:2}):String(+(+v).toFixed(2)));
  const unit=hit.spec.unit?(hit.spec.unit==='%'?'%':' '+hit.spec.unit):'';
  const showTip=(html,px,py,p)=>{
    tip.innerHTML=html; tip.style.opacity='1';
    const left=px/W*p.rw, top=py/H*p.rh, tw=tip.offsetWidth;
    tip.style.left=Math.max(4,Math.min(p.rw-tw-4,left+(left>p.rw*0.6?-tw-12:12)))+'px';
    tip.style.top=Math.max(4,top-10)+'px';
  };
  const hover=e=>{
    const p=pos(e), L=st.layout; if(!L||!L.n)return;
    clear(); og.setTransform(DPR,0,0,DPR,0,0);
    if(L.legend.some(r=>p.x>=r.x0&&p.x<=r.x1&&p.y>=r.y0&&p.y<=r.y1)){ box.style.cursor='pointer'; return; }
    box.style.cursor=zoomable()?'crosshair':'default';
    if(L.type==='hbar'){
      const i=Math.floor((p.y-L.T)/L.row); if(i<0||i>=L.n)return;
      og.fillStyle='rgba(148,180,230,.08)'; og.fillRect(0,L.T+L.row*i,W,L.row);
      showTip('<b>'+esc(L.x[i])+'</b><span>'+esc(L.series[0].name||'')+' <i>'+fmtTip(L.series[0].data[i])+unit+'</i></span>',L.L+40,L.T+L.row*i,p);
      return;
    }
    if(p.x<L.L||p.x>W-L.R||p.y<L.T||p.y>H-L.B)return;
    if(st.drag){ /* 拖选区间 */
      const a=Math.min(st.drag.i0,idxAt(p.x)), b=Math.max(st.drag.i0,idxAt(p.x));
      og.fillStyle='rgba(127,216,255,.12)'; og.fillRect(L.L+L.slot*a,L.T,L.slot*(b-a+1),H-L.T-L.B);
      return;
    }
    const i=idxAt(p.x), cx=L.L+L.slot*(i+.5);
    og.strokeStyle='rgba(201,212,229,.35)'; og.lineWidth=1; og.setLineDash([3,3]); og.beginPath(); og.moveTo(cx+.5,L.T); og.lineTo(cx+.5,H-L.B); og.stroke(); og.setLineDash([]);
    const rows=[];
    L.series.forEach((s,si)=>{
      if(s.hidden)return; const v=s.data[i]; rows.push('<span><em style="background:'+PAL[si%PAL.length]+'"></em>'+esc(s.name||'')+' <i>'+fmtTip(v)+unit+'</i></span>');
      if(s.kind==='line'&&v!=null&&isFinite(v)){ og.fillStyle=PAL[si%PAL.length]; og.beginPath(); og.arc(cx,L.Y(v),4,0,Math.PI*2); og.fill(); og.strokeStyle='#04060C'; og.lineWidth=1.5; og.stroke(); }
    });
    showTip('<b>'+esc(L.x[i])+'</b>'+rows.join(''),cx,L.T+10,p);
  };
  box.addEventListener('pointermove',hover);
  box.addEventListener('pointerleave',()=>{ if(!st.drag)clear(); box.style.cursor=''; });
  box.addEventListener('pointerdown',e=>{
    const p=pos(e), L=st.layout;
    const lg=L.legend.find(r=>p.x>=r.x0&&p.x<=r.x1&&p.y>=r.y0&&p.y<=r.y1);
    if(lg){ /* 图例显隐：至少保留一个系列 */
      if(st.hidden.has(lg.i))st.hidden.delete(lg.i); else if(st.hidden.size<hit.spec.series.length-1)st.hidden.add(lg.i);
      redraw(); return;
    }
    if(zoomable()&&p.x>=L.L&&p.x<=W-L.R&&p.y>=L.T&&p.y<=H-L.B){
      e.preventDefault(); st.drag={i0:idxAt(p.x)};
      /* 松开在窗口级收：鼠标拖出图外松开也能结束（不依赖指针捕获） */
      const end=ev=>{ window.removeEventListener('pointerup',end); window.removeEventListener('mouseup',end); if(!st.drag)return;
        const i1=idxAt(pos(ev).x), a=Math.min(st.drag.i0,i1), b=Math.max(st.drag.i0,i1); st.drag=null;
        if(b-a>=4){ const off=st.range?st.range[0]:0; st.range=[off+a,off+b]; redraw(); } else clear(); };
      window.addEventListener('pointerup',end); window.addEventListener('mouseup',end);
    }
  });
  const reset=()=>{ if(st.range){ st.range=null; redraw(); } };
  box.addEventListener('dblclick',reset);
  badge.addEventListener('click',e=>{ e.stopPropagation(); reset(); });
  badge.style.display='none';
}

/* ---------------- 绘制 ---------------- */
function niceTicks(lo,hi,n){
  if(lo===hi){ hi=lo+1; }
  const span=hi-lo, step0=span/n, mag=Math.pow(10,Math.floor(Math.log10(step0)));
  const step=[1,2,2.5,5,10].map(m=>m*mag).find(s=>s>=step0)||mag*10;
  const a=Math.floor(lo/step)*step, b=Math.ceil(hi/step)*step, out=[];
  for(let v=a; v<=b+step*1e-6; v+=step)out.push(+v.toFixed(10));
  return out;
}
const fmtV=v=>{ const a=Math.abs(v); return a>=1e4?(v/1e4).toFixed(1)+'万':a>=100?v.toFixed(0):a>=10?v.toFixed(1):(+v.toFixed(2)).toString(); };

/* 返回布局（交互层用来把鼠标位置换算成数据点）；opt.hidden = 隐藏的系列下标 */
export function drawSpec(cv,spec,dpr,opt){
  const hidden=(opt&&opt.hidden)||new Set();
  const g=cv.getContext('2d'); g.setTransform(dpr,0,0,dpr,0,0); g.clearRect(0,0,W,H);
  const x=(spec.x||[]).map(String);
  const series=(spec.series||[]).filter(s=>Array.isArray(s.data)).map((s,i)=>({...s,kind:s.kind||(spec.type==='line'?'line':'bar'),hidden:hidden.has(i)}));
  if(!x.length||!series.length){ g.fillStyle=AX; g.font='400 12px '+SANS; g.fillText('无数据',W/2-18,H/2); return {n:0,legend:[]}; }
  if(spec.type==='hbar')return hbar(g,spec,x,series);
  /* 图例（可点击显隐；隐藏的系列变暗） */
  const legend=[];
  g.font='400 11px '+SANS; let lx=W-8; g.textAlign='right';
  for(let i=series.length-1;i>=0;i--){
    const s=series[i], c=PAL[i%PAL.length], w=g.measureText(s.name||'').width, x1=lx;
    g.globalAlpha=s.hidden?.35:1;
    g.fillStyle=TX; g.fillText(s.name||'',lx,12); lx-=w+6;
    g.fillStyle=c; if(s.kind==='line')g.fillRect(lx-10,7,10,2); else g.fillRect(lx-8,4,8,8);
    g.globalAlpha=1;
    legend.push({i,x0:lx-12,x1:x1+2,y0:0,y1:18});
    lx-=18;
  }
  g.textAlign='left';
  const L=46,R=10,T=24,B=24, pw=W-L-R, ph=H-T-B;
  const vis=series.filter(s=>!s.hidden);
  const vals=vis.flatMap(s=>s.data).filter(v=>v!=null&&isFinite(v));
  if(!vals.length)vals.push(0);
  let lo=Math.min(0,...vals), hi=Math.max(0,...vals);
  if(spec.type==='line'&&!spec.zero){ lo=Math.min(...vals); hi=Math.max(...vals); const pad=(hi-lo)*0.08||1; lo-=pad; hi+=pad; }
  if(spec.type!=='line'&&hi>0)hi*=1.1; /* 柱顶数值标签留头部空间，不顶到图例 */
  const ticks=niceTicks(lo,hi,4); lo=ticks[0]; hi=ticks[ticks.length-1];
  const Y=v=>T+ph-(v-lo)/(hi-lo)*ph;
  /* 网格 + y 轴 */
  g.font='400 10px '+MONO; g.textAlign='right';
  for(const t of ticks){ const y=Y(t); g.strokeStyle=t===0?'rgba(154,169,192,.35)':GRID; g.lineWidth=1; g.beginPath(); g.moveTo(L,y+.5); g.lineTo(W-R,y+.5); g.stroke(); g.fillStyle=AX; g.fillText(fmtV(t),L-6,y+3); }
  g.textAlign='left';
  /* x 轴标签（稀疏） */
  const n=x.length, slot=pw/n, every=Math.max(1,Math.ceil(n/(pw/56)));
  g.font='400 10px '+SANS; g.fillStyle=AX; g.textAlign='center';
  x.forEach((lb,i)=>{ if(i===n-1||(i%every===0&&n-1-i>=every))g.fillText(lb.length>9?lb.slice(0,9):lb,L+slot*(i+.5),H-8); }); /* 末项必画，太靠近末项的稀疏标签让位 */
  g.textAlign='left';
  /* 柱 */
  const bars=series.map((s,i)=>({s,i})).filter(o=>o.s.kind==='bar'&&!o.s.hidden);
  const bw=Math.min(28,slot*0.7/Math.max(1,bars.length));
  bars.forEach((o,bi)=>{
    o.s.data.forEach((v,i)=>{
      if(v==null||!isFinite(v))return;
      const cx=L+slot*(i+.5)-bw*bars.length/2+bw*bi, y0=Y(0), y1=Y(v);
      g.fillStyle=spec.highlight===i?HL:(v<0?NEG:PAL[o.i%PAL.length]);
      g.globalAlpha=.88; g.fillRect(cx+1,Math.min(y0,y1),bw-2,Math.max(1,Math.abs(y1-y0))); g.globalAlpha=1;
      if(n<=10){ g.font='500 10px '+MONO; g.fillStyle=TX; g.textAlign='center'; g.fillText(fmtV(v),cx+bw/2,v>=0?y1-4:y1+12); g.textAlign='left'; }
    });
  });
  /* 线 */
  series.forEach((s,si)=>{
    if(s.kind!=='line'||s.hidden)return;
    const c=PAL[si%PAL.length], pts=s.data.map((v,i)=>v==null||!isFinite(v)?null:[L+slot*(i+.5),Y(v),v]);
    if(spec.area&&si===0){
      const ok=pts.filter(Boolean); if(ok.length>1){
        const gr=g.createLinearGradient(0,T,0,T+ph); gr.addColorStop(0,'rgba(127,216,255,.28)'); gr.addColorStop(1,'rgba(127,216,255,0)');
        g.fillStyle=gr; g.beginPath(); g.moveTo(ok[0][0],T+ph); ok.forEach(p=>g.lineTo(p[0],p[1])); g.lineTo(ok[ok.length-1][0],T+ph); g.closePath(); g.fill();
      }
    }
    g.strokeStyle=c; g.lineWidth=1.8; g.beginPath(); let started=false;
    pts.forEach(p=>{ if(!p){ started=false; return; } if(!started){ g.moveTo(p[0],p[1]); started=true; } else g.lineTo(p[0],p[1]); });
    g.stroke();
    if(n<=16)pts.forEach(p=>{ if(!p)return; g.fillStyle=p[2]<0?NEG:c; g.beginPath(); g.arc(p[0],p[1],2.6,0,Math.PI*2); g.fill(); });
  });
  return {type:spec.type,L,R,T,B,n,slot,Y,x,series,legend};
}
function hbar(g,spec,x,series){
  const s=series[0], n=x.length, L=92, R=48, T=10, B=8, ph=H-T-B, row=ph/n, bh=Math.min(18,row*0.62);
  const vals=s.data.filter(v=>v!=null&&isFinite(v)), hi=Math.max(1e-9,...vals), pw=W-L-R;
  g.font='400 11px '+SANS;
  x.forEach((lb,i)=>{
    const v=s.data[i], cy=T+row*(i+.5);
    g.fillStyle=spec.highlight===i?HL:TX; g.textAlign='right'; g.fillText(lb.length>7?lb.slice(0,7)+'…':lb,L-8,cy+4); g.textAlign='left';
    if(v==null||!isFinite(v))return;
    const w=Math.max(1,v/hi*pw);
    g.fillStyle=spec.highlight===i?HL:(/中位数|中值/.test(lb)?'rgba(154,169,192,.6)':PAL[0]); g.globalAlpha=.88; g.fillRect(L,cy-bh/2,w,bh); g.globalAlpha=1;
    g.font='500 10px '+MONO; g.fillStyle=TX; g.fillText(fmtV(v),L+w+5,cy+4); g.font='400 11px '+SANS;
  });
  return {type:'hbar',L,R,T,B,n,row,x,series,legend:[]};
}
