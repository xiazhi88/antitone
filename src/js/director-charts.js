/* 导演模式 · 就地生长的小图（分时 5 日 / 日 K / 涨跌条），k∈[0,1] 为生长进度。
   数据由 director.js 取自主程序真实行情（腾讯分时/K 线、breadthCache、state.quotes），这里只管画。 */
const RED='242,96,107', GREEN='62,211,163', MUTE='154,169,192';
const col=p=>p>0?RED:p<0?GREEN:MUTE;
const f2=v=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(2)+'%';
const MONO='"IBM Plex Mono","PingFang SC",monospace', SANS='"PingFang SC","Hiragino Sans GB",sans-serif';

/* 画布尺寸（逻辑 px）：bars 行数决定高度 */
export function chartSize(spec,data){
  if(spec.kind!=='bars')return {W:276,H:112};
  if(spec.series==='breadth')return {W:276,H:60};
  const n=(data&&data.rows&&data.rows.length)||8;
  return {W:276,H:Math.max(90,Math.min(170,n*16))};
}
export function drawChart(cv,spec,data,k,dpr){
  const g=cv.getContext('2d'), W=cv.width/dpr, H=cv.height/dpr;
  g.setTransform(dpr,0,0,dpr,0,0); g.clearRect(0,0,W,H);
  if(!data){ /* 取数中：扫描线骨架 */
    g.strokeStyle='rgba(167,155,250,.18)'; g.setLineDash([2,4]); g.beginPath(); g.moveTo(4,H/2); g.lineTo(W-4,H/2); g.stroke(); g.setLineDash([]);
    return;
  }
  if(data.err){ g.font='400 10px '+SANS; g.fillStyle='rgba(102,118,143,.9)'; g.textAlign='center'; g.fillText(data.err,W/2,H/2+3); g.textAlign='left'; return; }
  if(spec.kind==='intraday')return intraday(g,W,H,data,k);
  if(spec.kind==='kline')return kline(g,W,H,data,k);
  if(spec.series==='breadth')return breadth(g,W,H,data,k);
  return bars(g,W,H,data,k);
}
/* 5 日分时：日界竖线 + 最后一日底色 + 昨收虚线 + 生长笔尖 */
function intraday(g,W,H,d,k){
  const ys=d.pts;
  let lo=Math.min(...ys), hi=Math.max(...ys);
  if(d.prev){ lo=Math.min(lo,d.prev); hi=Math.max(hi,d.prev); }
  const pad=(hi-lo)*.12||1; lo-=pad; hi+=pad;
  const X=i=>4+i/(ys.length-1)*(W-8), Y=v=>6+(1-(v-lo)/(hi-lo))*(H-20);
  g.font='400 8.5px '+MONO; g.fillStyle='rgba(102,118,143,.9)';
  let last=0;
  for(const b of d.breaks){
    if(b.i>0){ g.strokeStyle='rgba(148,180,230,.10)'; g.beginPath(); g.moveTo(X(b.i),4); g.lineTo(X(b.i),H-14); g.stroke(); }
    g.fillText(b.label,X(b.i)+3,H-3); last=b.i;
  }
  g.fillStyle='rgba(167,155,250,.05)'; g.fillRect(X(last),4,W-4-X(last),H-18);
  if(d.prev){ g.setLineDash([3,3]); g.strokeStyle='rgba(154,169,192,.35)'; g.beginPath(); g.moveTo(4,Y(d.prev)); g.lineTo(W-4,Y(d.prev)); g.stroke(); g.setLineDash([]); }
  const n=Math.max(2,Math.floor(ys.length*k)), c=col(d.pct!=null?d.pct:(ys[ys.length-1]-ys[0]));
  const gr=g.createLinearGradient(0,6,0,H-14); gr.addColorStop(0,'rgba('+c+',.22)'); gr.addColorStop(1,'rgba('+c+',0)');
  g.beginPath(); g.moveTo(X(0),H-14);
  for(let i=0;i<n;i++)g.lineTo(X(i),Y(ys[i]));
  g.lineTo(X(n-1),H-14); g.closePath(); g.fillStyle=gr; g.fill();
  g.beginPath();
  for(let i=0;i<n;i++)i?g.lineTo(X(i),Y(ys[i])):g.moveTo(X(i),Y(ys[i]));
  g.strokeStyle='rgba('+c+',.95)'; g.lineWidth=1.3; g.stroke(); g.lineWidth=1;
  const tx=X(n-1), ty=Y(ys[n-1]);
  g.fillStyle='rgba('+c+',1)'; g.beginPath(); g.arc(tx,ty,2.4,0,7); g.fill();
  if(k>=1){ g.font='500 9px '+MONO; g.textAlign='right'; g.fillText(ys[ys.length-1].toFixed(2),W-6,Math.max(12,ty-6)); g.textAlign='left'; }
}
/* 日 K：逐根自左向右长出（红涨空心 / 绿跌实心，A 股配色） */
function kline(g,W,H,d,k){
  const ks=d.rows.slice(-40);
  let lo=Math.min(...ks.map(x=>x[4])), hi=Math.max(...ks.map(x=>x[3]));
  const pad=(hi-lo)*.08||1; lo-=pad; hi+=pad;
  const bw=(W-8)/ks.length, Y=v=>4+(1-(v-lo)/(hi-lo))*(H-18);
  ks.forEach((c,i)=>{
    const kk=Math.max(0,Math.min(1,k*ks.length*1.25-i));
    if(kk<=0)return;
    const [,o,cl,h,l]=c, up=cl>=o, rgb=up?RED:GREEN, x=4+i*bw+bw/2;
    const mid=(o+cl)/2, s=v=>Y(mid+(v-mid)*kk);
    g.strokeStyle='rgba('+rgb+',.9)'; g.beginPath(); g.moveTo(x,s(h)); g.lineTo(x,s(l)); g.stroke();
    g.fillStyle='rgba('+rgb+','+(up?.25:.9)+')'; g.strokeStyle='rgba('+rgb+',.95)';
    const y0=s(Math.max(o,cl)), y1=s(Math.min(o,cl));
    g.fillRect(x-bw*.32,y0,bw*.64,Math.max(1,y1-y0)); g.strokeRect(x-bw*.32+.5,y0+.5,bw*.64-1,Math.max(1,y1-y0)-1);
  });
  g.font='400 8.5px '+MONO; g.fillStyle='rgba(102,118,143,.9)';
  g.fillText(hi.toFixed(hi>=100?1:2),4,10); g.fillText(lo.toFixed(lo>=100?1:2),4,H-3);
}
/* 双向涨跌条：名称左列 · 中轴 · 数值右对齐；rows[i].sep=true 处画分隔虚线 */
function bars(g,W,H,d,k){
  const rows=d.rows, rh=H/rows.length, mx=Math.max(...rows.map(r=>Math.abs(r.v)))||1, cx=W*.52, half=W*.25;
  rows.forEach((r,i)=>{
    const y=i*rh+rh/2, kk=Math.max(0,Math.min(1,k*1.7-i*.07)), rgb=col(r.v), len=half*Math.abs(r.v)/mx*kk;
    g.font='500 10px '+SANS; g.fillStyle='rgba(200,210,228,.88)'; g.textAlign='left';
    g.fillText(r.name.length>6?r.name.slice(0,6):r.name,2,y+3.5);
    const gr=g.createLinearGradient(cx,0,cx+(r.v>=0?len:-len)||cx+1,0); gr.addColorStop(0,'rgba('+rgb+',.3)'); gr.addColorStop(1,'rgba('+rgb+',.95)');
    g.fillStyle=gr; g.fillRect(r.v>=0?cx:cx-len,y-rh*.26,len,rh*.52);
    if(kk>.85){ g.font='500 9px '+MONO; g.fillStyle='rgba('+rgb+',1)'; g.textAlign='right'; g.fillText(f2(r.v),W-2,y+3.5); }
    if(r.sep){ g.strokeStyle='rgba(148,180,230,.14)'; g.setLineDash([2,3]); g.beginPath(); g.moveTo(0,y+rh/2); g.lineTo(W,y+rh/2); g.stroke(); g.setLineDash([]); }
  });
  g.strokeStyle='rgba(148,180,230,.28)'; g.beginPath(); g.moveTo(cx,0); g.lineTo(cx,H); g.stroke(); g.textAlign='left';
}
function breadth(g,W,H,b,k){
  const tot=b.up+b.down+b.flat||1, y=22, h=13;
  const wu=(W-4)*b.up/tot*k, wf=(W-4)*b.flat/tot*k, wd=(W-4)*b.down/tot*k;
  g.fillStyle='rgba('+RED+',.9)'; g.fillRect(2,y,wu,h);
  g.fillStyle='rgba(154,169,192,.5)'; g.fillRect(2+wu,y,wf,h);
  g.fillStyle='rgba('+GREEN+',.9)'; g.fillRect(2+wu+wf,y,wd,h);
  g.font='600 13px '+MONO;
  g.fillStyle='rgba('+RED+',1)'; g.textAlign='left'; g.fillText(Math.round(b.up*k),2,14);
  g.fillStyle='rgba('+GREEN+',1)'; g.textAlign='right'; g.fillText(Math.round(b.down*k),W-2,14);
  g.font='400 9px '+SANS; g.fillStyle='rgba(154,169,192,.8)';
  g.textAlign='left'; g.fillText('上涨',2,y+h+13); g.textAlign='center'; g.fillText('平 '+b.flat,W/2,y+h+13); g.textAlign='right'; g.fillText('下跌',W-2,y+h+13);
  g.textAlign='left';
}
