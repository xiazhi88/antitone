/* 历史会话 v2 · 纯函数层（无 DOM / 无 import，scripts/test-pure.mjs 整模块导入单测）
   消息 → 问答轮 → 过程摘要（折叠成一行）/ 会话类型 / 产出物 / 研究简报 HTML / 短标题。
   原则：结论优先于过程；过程只在展开时可见。 */

/* 消息数组 → 轮：{q, tools[], a}；开头没有提问的工具/回答行归入一个无 q 的轮 */
export function groupTurns(msgs){
  const out=[]; let cur=null;
  for(const m of msgs||[]){
    if(m.role==='user'){ cur={q:m,tools:[],a:null}; out.push(cur); continue; }
    if(!cur){ cur={q:null,tools:[],a:null}; out.push(cur); }
    if(m.role==='tool')cur.tools.push(m);
    else if(m.role==='assistant'){ if(cur.a){ cur={q:null,tools:[],a:null}; out.push(cur); } cur.a=m; }
  }
  return out;
}

export function fmtDur(sec){
  sec=Math.max(0,Math.round(sec||0));
  return sec>=60?Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'):sec+'s';
}

/* 过程摘要：研报流程按「数据源 / 事实 / 异常」概括，普通工具按「查了 n 个工具 · 名称」概括 */
const strip=s=>String(s||'').replace(/^[◦•·\s]+/,'').trim();
export function procSummary(turn){
  const lines=(turn.tools||[]).map(t=>({text:strip(t.content),at:t.at||0}));
  const t0=turn.q&&turn.q.at||0, t1=turn.a&&turn.a.at||0;
  const dur=t0&&t1&&t1>=t0?(t1-t0)/1000:null;
  if(!lines.length)return null;
  const steps=[]; let prevAt=t0;
  const isWarn=s=>/失败|✕|⚠|未核验|错误|上限|重复调用/.test(s);
  const research=lines.some(l=>/^深度研报/.test(l.text));
  if(research){
    const fetch=lines.filter(l=>/^取数 \d+\/\d+/.test(l.text));
    let ok=0, bad=[];
    fetch.forEach(l=>{ if(/✕\s*$/.test(l.text))bad.push(l.text.replace(/^取数 \d+\/\d+ · /,'').replace(/\s*✕\s*$/,'')); else ok++; });
    let facts=null, anom=null, fetchDone=false;
    for(const l of lines){
      const dt=prevAt?(l.at-prevAt)/1000:null; prevAt=l.at||prevAt;
      if(/^取数 \d+\/\d+/.test(l.text)){
        if(!fetchDone&&fetch.length&&l===fetch[fetch.length-1]){
          fetchDone=true;
          steps.push({text:'取数 '+ok+'/'+fetch.length+(bad.length?' · 缺：'+bad.join('、'):''),cls:bad.length?'warn':'done',dt:null});
        }
        continue;
      }
      const m1=l.text.match(/事实表 (\d+) 项/); if(m1)facts=+m1[1];
      const m2=l.text.match(/检出 (\d+) 处异常/); if(m2)anom=+m2[1];
      steps.push({text:l.text.replace(/^深度研报 · ([^：]+)：.*$/,'识别标的 · $1'),cls:isWarn(l.text)?'warn':'done',dt});
    }
    const parts=[(ok?ok+' 个数据源':''),(facts!=null?facts+' 项事实':''),(anom!=null?anom+' 处异常':''),(dur!=null?fmtDur(dur):'')].filter(Boolean);
    const verified=lines.some(l=>/核验通过|核验完成/.test(l.text));
    return {research:true,head:(verified?'已核验':'研报流程'),parts,steps,dur,warn:bad.length>0};
  }
  const names=[];
  for(const l of lines){
    const dt=prevAt?(l.at-prevAt)/1000:null; prevAt=l.at||prevAt;
    const nm=l.text.split(/ · | → /)[0].trim();
    if(nm&&!names.includes(nm)&&names.length<6)names.push(nm);
    steps.push({text:l.text,cls:isWarn(l.text)?'warn':'done',dt});
  }
  const n=lines.length;
  const parts=[names.slice(0,3).join('、')+(names.length>3?' 等':''),(dur!=null?fmtDur(dur):'')].filter(Boolean);
  return {research:false,head:'查了 '+n+' 次工具',parts,steps,dur,warn:steps.some(s=>s.cls==='warn')};
}

/* 会话类型：研报（产出过研报）/ 个股（问题里点名了个股）/ 盘面（其余） */
export function sessKind(s){
  const msgs=(s&&s.msgs)||[];
  if(msgs.some(m=>m.role==='assistant'&&/\]\(research:rs_/.test(m.content||'')))return '研报';
  const q=String((msgs.find(m=>m.role==='user')||{}).content||'');
  const a=String((msgs.find(m=>m.role==='assistant')||{}).content||'');
  if(/(?<!\d)\d{6}(?!\d)|深度研报|研究报告/.test(q))return /深度研报|研究报告/.test(q)?'研报':'个股';
  const names=[...a.matchAll(/\[([^\]]{2,10})\]\(stock:[^)]+\)/g)].map(m=>m[1].replace(/-[A-Z]+$/,''));
  if(names.some(n=>q.includes(n)))return '个股';
  return '盘面';
}

/* 产出物：研报 / 图表 / 提到的个股（按首次出现排序，个股最多 4 个） */
export function sessOutputs(s,loadReport){
  const out=[], seenStock=new Set(), seenRep=new Set();
  let chartN=0;
  for(const m of (s&&s.msgs)||[]){
    if(m.role!=='assistant')continue;
    const c=String(m.content||'');
    for(const mm of c.matchAll(/\]\(research:(rs_[a-z0-9]{4,20})\)/g)){
      if(seenRep.has(mm[1]))continue; seenRep.add(mm[1]);
      const rep=loadReport?loadReport(mm[1]):null;
      out.push({type:'report',id:mm[1],label:'研报 · '+(rep&&rep.name||'深度研究'),sub:rep?'PPT':''});
    }
    for(const mm of c.matchAll(/```chart[^\n]*\n([\s\S]*?)\n[ \t]*```/g)){
      let title='图表'; try{ const j=JSON.parse(mm[1]); title=j.title||(j.src==='kline'?(j.code||'')+' 走势':j.src==='financials'?(j.code||'')+' 财务':'图表'); }catch(e){}
      out.push({type:'chart',idx:chartN++,label:String(title).split(/[（(·]/)[0].trim().slice(0,14)||'图表'});
    }
    for(const mm of c.matchAll(/\[([^\]]{1,16})\]\(stock:([^)\s]+)\)/g)){
      if(seenStock.has(mm[2])||seenStock.size>=4)continue; seenStock.add(mm[2]);
      out.push({type:'stock',code:mm[2],label:mm[1]});
    }
  }
  return out; /* 图表按出现序号跳转：研报简报渲染的两张图与摘要里的围栏同序（单季 → 情景） */
}

/* 标题兜底：把口语问题压成短标题（AI 标题失败或未登录时用） */
export function heuristicTitle(q){
  let t=String(q||'').replace(/^【舞台演示上下文[\s\S]*?问题：/,'').replace(/\s+/g,' ').trim();
  t=t.replace(/^(请|麻烦)?你?(帮我|给我|替我)?(分析一下|分析下|分析|看看|看一下|看下|说说|讲讲|介绍一下|介绍下)?/,'')
     .replace(/[？?。！!，,]+$/,'').trim();
  const first=t.split(/[，,。；;？?！!]/)[0].trim(); /* 首个分句够长就只取它（「宇树科技，给我一份研究报告」→「宇树科技」） */
  if(first.length>=4)t=first;
  return (t||'新对话').slice(0,18);
}

/* 时间：今天 HH:MM / 今年 MM-DD HH:MM / 其余 YYYY-MM-DD（北京时间） */
export function shortTime(t,now){
  const bj=x=>new Date(x+8*3600e3);
  const d=bj(t), n=bj(now||Date.now());
  const p=v=>String(v).padStart(2,'0');
  const hm=p(d.getUTCHours())+':'+p(d.getUTCMinutes());
  if(d.getUTCFullYear()===n.getUTCFullYear()&&d.getUTCMonth()===n.getUTCMonth()&&d.getUTCDate()===n.getUTCDate())return hm;
  if(d.getUTCFullYear()===n.getUTCFullYear())return p(d.getUTCMonth()+1)+'-'+p(d.getUTCDate())+' '+hm;
  return d.getUTCFullYear()+'-'+p(d.getUTCMonth()+1)+'-'+p(d.getUTCDate());
}

/* ---------------- 研究简报 HTML（研报会话的回答以简报呈现，不进聊天气泡） ----------------
   rep = research.js 存档的报告对象；h = {esc, chartHtml} */
export function memoHtml(rep,h){
  const esc=h.esc, F=(rep.fs&&rep.fs.facts)||{}, th=rep.thesis||{}, S=rep.slides||{}, v=rep.val||{out:{}};
  const val=k=>F[k]?F[k].value:null;
  const num=(x,d)=>x==null||!isFinite(x)?'—':(Math.abs(x)>=1000?x.toLocaleString('en-US',{maximumFractionDigits:d==null?1:d}):String(+(+x).toFixed(d==null?1:d)));
  const sign=x=>x==null?'':(x>0?'+':x<0?'−':'')+num(Math.abs(x));
  const lift=(rep.fs&&rep.fs.lockups||[]).find(l=>l.ratio>=5);
  const kf=val('kf_latest_yoy'), pe=val('pe_ttm_kf')!=null?val('pe_ttm_kf'):val('pe_ttm');
  const cell=(b,unit,label,sub,cls)=>'<div'+(cls?' class="'+cls+'"':'')+'><b>'+b+(b==='—'?'':'<small>'+unit+'</small>')+'</b><span>'+label+'</span><em>'+esc(sub||'')+'</em></div>';
  const reads='<div class="m-reads">'+
    cell(num(val('cap')),'亿','总市值',String(rep.asOf||'').slice(5)+' 收盘')+
    cell(pe==null?'—':num(pe,0),'x',val('pe_ttm_kf')!=null?'PE 扣非 TTM':'PE TTM',val('comp_pe_med')!=null?'可比 '+num(val('comp_pe_med'),0)+'x':'')+
    cell(num(val('ps_ttm')),'x','PS TTM',val('comp_ps_med')!=null?'可比 '+num(val('comp_ps_med'))+'x':'')+
    cell(kf==null?'—':sign(kf),'%','扣非同比',F.kf_latest_yoy?F.kf_latest_yoy.period:'',kf==null?'':kf<0?'dn':'up')+
    cell(num(val('float_ratio')),'%','流通股占比',lift?'解禁 '+num(lift.ratio)+'%':'')+
  '</div>';
  const reads0=th.anomaly_reads||[];
  const readOf=a=>{ const r=reads0.find(x=>x&&x.anomaly&&(String(x.anomaly).includes(a.title.slice(0,8))||a.title.includes(String(x.anomaly).slice(0,8)))); return r&&r.read; };
  const sec=(t,em)=>'<h3>'+esc(t)+(em?'<em>'+esc(em)+'</em>':'')+'</h3>';
  const chart=spec=>spec?'<div class="m-chart">'+h.chartHtml(JSON.stringify(spec))+'</div>':'';
  let x='';
  x+='<div class="m-eyebrow"><b>深度研究</b>'+esc(rep.code)+' · 数据截至 '+esc(rep.asOf||'—')+' 收盘</div>';
  x+='<h2>'+esc((S.summary&&S.summary.title)||th.one_line||rep.name)+'</h2>';
  if(th.stance)x+='<div class="m-stance"><span>研究立场</span>'+esc(th.stance)+'</div>';
  x+=reads;
  if(th.one_line)x+='<p><strong>一句话：</strong>'+esc(th.one_line)+'</p>';
  if((th.pillars||[]).length){
    x+=sec('核心支柱','可证伪')+'<ol class="m-pillars">'+th.pillars.slice(0,3).map(p=>'<li><div>'+esc(p.if_then)+(p.falsified_if?'<small>证伪：'+esc(p.falsified_if)+'</small>':'')+'</div></li>').join('')+'</ol>';
  }
  const an=(rep.fs&&rep.fs.anomalies)||[];
  if(an.length){
    x+=sec('数据里的矛盾','程序检出')+'<ul class="m-anom">'+an.slice(0,5).map(a=>{ const r=readOf(a);
      return '<li class="'+(a.level==='high'?'hi':'')+'"><div>'+esc(a.detail)+(r?' <span>— '+esc(r)+'</span>':'')+'</div></li>'; }).join('')+'</ul>';
  }
  x+=chart(rep.specs&&(rep.specs.quarterly||rep.specs.annual));
  if((th.debates||[]).length){
    x+=sec('核心争议','共识 vs 我方')+'<table class="m-tb"><thead><tr><th style="width:26%">问题</th><th>市场共识</th><th>我们的看法</th></tr></thead><tbody>'+
      th.debates.slice(0,4).map(d=>'<tr><td>'+esc(d.question)+'</td><td>'+esc(d.consensus)+'</td><td>'+esc(d.our_view)+(d.verify_by?'<span class="s">验证：'+esc(d.verify_by)+'</span>':'')+'</td></tr>').join('')+'</tbody></table>';
  }
  const comps=(rep.fs&&rep.fs.comps)||[];
  if(comps.length){
    const cap=c=>c.cap_yi!=null?num(c.cap_yi,0)+' 亿'+(c.currency&&c.currency!=='CNY'?' '+c.currency:''):'—';
    x+=sec('可比公司','AI 选出 · 程序核实')+'<table class="m-tb"><thead><tr><th>公司</th><th class="n">市值</th><th class="n">PE</th><th class="n">PS</th><th class="n">营收同比</th><th class="n">毛利率</th></tr></thead><tbody>'+
      comps.map(c=>'<tr><td>'+esc(c.name)+' <span class="s">'+esc(c.code)+' · '+esc(c.role)+' · '+esc(c.reason||'')+((c.sources||[]).length?' '+c.sources.map(id=>'['+esc(id)+']').join(''):'')+'</span></td><td class="n">'+cap(c)+
        '</td><td class="n">'+(c.pe!=null?(c.pe>0?num(c.pe):'亏损'):'—')+'</td><td class="n">'+(c.ps!=null?(+c.ps).toFixed(1):'—')+'</td><td class="n">'+(c.rev_yoy!=null?num(c.rev_yoy)+'%':'—')+'</td><td class="n">'+(c.gm!=null?num(c.gm)+'%':'—')+'</td></tr>').join('')+
      (val('comp_pe_med')!=null||val('comp_ps_med')!=null?'<tr class="w"><td>核心可比中位数</td><td></td><td class="n">'+(val('comp_pe_med')!=null?num(val('comp_pe_med')):'—')+'</td><td class="n">'+(val('comp_ps_med')!=null?(+val('comp_ps_med')).toFixed(1):'—')+'</td><td class="n">'+(val('comp_rev_yoy_med')!=null?num(val('comp_rev_yoy_med'))+'%':'—')+'</td><td class="n">'+(val('comp_gm_med')!=null?num(val('comp_gm_med'))+'%':'—')+'</td></tr>':'')+
      '</tbody></table>';
    const ex=(rep.research&&rep.research.excluded)||[];
    if(ex.length)x+='<p class="m-note">未纳入：'+ex.slice(0,5).map(e=>esc(e.name)+'（'+esc(e.reason)+'）').join('；')+'</p>';
  }
  const ks=['bear','base','bull'].filter(k=>v.out&&v.out[k]);
  if(ks.length){
    const nm={bear:'熊市',base:'基准',bull:'牛市'};
    const up=u=>u==null?'—':(u>=0?'+':'−')+Math.abs(Math.round(u*100))+'%';
    const uc=u=>u==null?'':u<0?' dn':' up';
    x+=sec('情景估值','熊市先行')+'<table class="m-tb"><thead><tr><th>情景</th><th class="n">概率</th><th class="n">营收 CAGR</th><th class="n">净利率</th><th class="n">PE</th><th class="n">每股价值</th><th class="n">相对现价</th></tr></thead><tbody>'+
      ks.map(k=>{ const o=v.out[k]; return '<tr><td>'+nm[k]+((o.drivers||[]).length?'<span class="s">'+esc(o.drivers.slice(0,2).join(' · '))+'</span>':'')+'</td><td class="n">'+o.prob+'%</td><td class="n">'+o.rev_cagr+'%</td><td class="n">'+o.net_margin+'%</td><td class="n">'+o.pe+'x</td><td class="n">'+num(o.perShare)+'</td><td class="n'+uc(o.upside)+'">'+up(o.upside)+'</td></tr>'; }).join('')+
      (v.weighted?'<tr class="w"><td>概率加权</td><td class="n">100%</td><td></td><td></td><td></td><td class="n">'+num(v.weighted.perShare)+'</td><td class="n'+uc(v.weighted.upside)+'">'+up(v.weighted.upside)+'</td></tr>':'')+
      '</tbody></table><p class="m-note">情景参数为假设，估值为机械计算，不是目标价。</p>';
    x+=chart(rep.specs&&rep.specs.scenario);
  }
  if((th.catalysts||[]).length){
    x+=sec('催化剂')+'<ul class="m-list">'+th.catalysts.slice(0,5).map(c=>'<li><strong>'+esc(c.date)+'</strong> '+esc(c.event)+(c.direction?'（'+esc(c.direction)+'）':'')+(c.why?' — '+esc(c.why):'')+'</li>').join('')+'</ul>';
  }
  const pm=Array.isArray(th.premortem)?th.premortem:(th.premortem?[th.premortem]:[]);
  if(pm.length)x+=sec('事前验尸','假设三年后腰斩')+'<ul class="m-list">'+pm.slice(0,3).map(p=>'<li>'+esc(p)+'</li>').join('')+'</ul>';
  const notes=[...(rep.gaps||[]).map(g=>'数据缺口：'+g),(rep.issues||[]).length?(rep.issues.length+' 处无法核验的表述已从正文删去'):''].filter(Boolean);
  if(notes.length)x+='<p class="m-note">'+esc(notes.join('；'))+'</p>';
  const srcs=(rep.fs&&rep.fs.sources)||[];
  if(srcs.length)x+=sec('来源')+'<ol class="m-src">'+srcs.map(s0=>'<li><b>'+esc(s0.id)+'</b><a class="co-lnk" data-url="'+esc(s0.url)+'">'+esc(s0.title||s0.url)+'</a><span>'+esc([s0.site,s0.date,s0.grade+' 级'].filter(Boolean).join(' · '))+'</span></li>').join('')+'</ol>';
  x+='<div class="m-foot"><button class="m-pri" data-export="'+esc(rep.id)+'">导出 PPT</button>'+
    '<button class="m-gh" data-op="copy">复制摘要</button><button class="m-gh" data-op="retry">重新生成</button>'+
    '<span class="m-disc">AI 基于公开数据生成，仅供参考<br>不构成投资建议</span></div>';
  /* [Wn] → 角标链接（文本已转义，[Wn] 字面量不会出现在属性里） */
  const urlOf=new Map(srcs.map(s0=>[s0.id,s0.url]));
  return x.replace(/\[(W\d+)\]/g,(m0,id)=>urlOf.has(id)?'<sup class="m-cite"><a class="co-lnk" data-url="'+esc(urlOf.get(id))+'">'+id+'</a></sup>':'');
}
