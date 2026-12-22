/* 深度研报 → PPTX（pptxgenjs：原生可编辑图表 / 表格；16:9；浅底深蓝，打印友好）
   输入 research.js 生成的 report 对象，输出 Uint8Array（交给 saveDownload 落盘「下载」）。
   页序参照对冲基金投资备忘录：结论先行 → 共识 vs 我方 → 业务 → 增长 → 质量 → 估值 → 筹码 → 情景（熊在前）→ 催化剂 → 风险/事前验尸 → 证伪与跟踪 → 附录 */
import PptxGenJS from 'pptxgenjs';

const NAVY='14284B', INK='1F2937', MUTE='6B7280', LINE='D9DEE7', SOFT='F3F5F9', ACC='C8102E', AMB='B7791F', GRN='1A7F5A';
const CH=['1F4E79','D9A05B','7A6FD0','2E9C7A','C8102E'];
const FONT=(typeof navigator!=='undefined'&&/Mac/i.test(navigator.platform||''))?'PingFang SC':'Microsoft YaHei';
const SW=13.333, SH=7.5, MX=0.55;

const clip=(s,n)=>{ s=String(s||'').replace(/\s+/g,' ').trim(); return s.length>n?s.slice(0,n-1)+'…':s; };
const f2=v=>v==null||!isFinite(v)?'—':(Math.abs(v)>=100?v.toFixed(0):Math.abs(v)>=10?v.toFixed(1):v.toFixed(2));
const localTs=iso=>{ const d=new Date(iso), z=n=>String(n).padStart(2,'0'); return isNaN(d)?'':d.getFullYear()+'-'+z(d.getMonth()+1)+'-'+z(d.getDate())+' '+z(d.getHours())+':'+z(d.getMinutes()); };
const pct=v=>v==null||!isFinite(v)?'—':(v>=0?'+':'')+(v*100).toFixed(0)+'%';

export async function buildPptx(rep){
  const p=new PptxGenJS();
  p.layout='LAYOUT_WIDE';
  p.author='Antitone'; p.company='Antitone'; p.title=rep.name+' 深度研究';
  p.theme={headFontFace:FONT,bodyFontFace:FONT};
  p.defineSlideMaster({title:'BODY',background:{color:'FFFFFF'},
    objects:[
      {rect:{x:0,y:0,w:SW,h:0.09,fill:{color:NAVY}}},
      {line:{x:MX,y:7.02,w:SW-MX*2,h:0,line:{color:LINE,width:0.75}}},
      {text:{text:'Antitone 深度研究 · '+rep.name+'（'+rep.code+'）· 数据截至 '+rep.asOf+' · AI 生成，不构成投资建议',
        options:{x:MX,y:7.06,w:10.5,h:0.3,fontSize:8.5,color:MUTE,fontFace:FONT}}},
    ],
    slideNumber:{x:SW-1.0,y:7.06,w:0.5,h:0.3,fontSize:8.5,color:MUTE,fontFace:FONT}});

  const S=rep.slides||{}, th=rep.thesis||{}, fs=rep.fs, F=fs.facts, specs=rep.specs||{};
  const fv=k=>F[k]?F[k].value:null;
  const head=(sl,kicker,title)=>{
    sl.addText(kicker,{x:MX,y:0.28,w:8,h:0.3,fontSize:10,color:ACC,bold:true,fontFace:FONT,charSpacing:1});
    sl.addText(clip(title,60),{x:MX,y:0.55,w:SW-MX*2,h:0.75,fontSize:22,bold:true,color:NAVY,fontFace:FONT,valign:'top',fit:'shrink'});
  };
  const bullets=(sl,items,o)=>{
    const arr=(items||[]).filter(Boolean).slice(0,o.max||5);
    if(!arr.length)return;
    sl.addText(arr.map(t=>({text:clip(t,o.clip||120),options:{bullet:{code:'25A0',indent:14},paraSpaceAfter:6}})),
      {x:o.x,y:o.y,w:o.w,h:o.h,fontSize:o.fs||12.5,color:INK,fontFace:FONT,valign:'top',fit:'shrink'});
  };
  const chart=(sl,spec,o)=>{
    if(!spec||!spec.x||!spec.x.length)return false;
    const base={x:o.x,y:o.y,w:o.w,h:o.h,fontFace:FONT,showTitle:true,title:spec.title,titleFontSize:11,titleColor:INK,titleFontFace:FONT,
      showLegend:spec.series.length>1,legendPos:'t',legendFontSize:9,legendFontFace:FONT,
      catAxisLabelFontSize:9,valAxisLabelFontSize:9,catAxisLabelFontFace:FONT,valAxisLabelFontFace:FONT,
      valGridLine:{color:'E5E7EB',size:0.5},catAxisLineShow:false,chartColors:CH,
      showValue:spec.x.length<=10,dataLabelFontSize:8,dataLabelColor:INK,dataLabelFormatCode:'#,##0.0#'};
    const data=s=>({name:s.name,labels:spec.x,values:s.data.map(v=>v==null?0:v)});
    if(spec.type==='combo'){
      const bars=spec.series.filter(s=>s.kind!=='line'), lines=spec.series.filter(s=>s.kind==='line');
      sl.addChart([
        {type:p.ChartType.bar,data:bars.map(data),options:{barDir:'col',chartColors:CH.slice(0,bars.length),barGapWidthPct:60}},
        {type:p.ChartType.line,data:lines.map(data),options:{chartColors:CH.slice(bars.length),lineSize:2,lineDataSymbol:'circle',lineDataSymbolSize:6}},
      ],base);
    }else if(spec.type==='line'){
      sl.addChart(p.ChartType.line,spec.series.map(data),{...base,lineSize:2,lineDataSymbol:spec.x.length>20?'none':'circle',showValue:spec.x.length<=8});
    }else{
      const hl=spec.highlight;
      const colors=spec.x.map((lb,i)=>i===hl?ACC:(lb==='行业中值'||lb==='现价'?'9CA3AF':CH[0]));
      sl.addChart(p.ChartType.bar,spec.series.slice(0,1).map(data),{...base,barDir:spec.type==='hbar'?'bar':'col',
        chartColors:colors,barGapWidthPct:50,showLegend:false,catAxisOrientation:spec.type==='hbar'?'maxMin':'minMax'});
    }
    return true;
  };
  const table=(sl,rows,o)=>{
    const hdr=rows[0].map(t=>({text:t,options:{bold:true,color:'FFFFFF',fill:{color:NAVY}}}));
    const body=rows.slice(1).map((r,i)=>r.map(c=>typeof c==='object'&&c&&c.text!=null?{text:String(c.text),options:{...(c.options||{}),fill:{color:i%2?'FFFFFF':SOFT}}}:{text:String(c==null?'—':c),options:{fill:{color:i%2?'FFFFFF':SOFT}}}));
    sl.addTable([hdr,...body],{x:o.x,y:o.y,w:o.w,colW:o.colW,fontSize:o.fs||10,fontFace:FONT,color:INK,valign:'middle',
      border:{type:'solid',pt:0.5,color:LINE},margin:0.05,autoPage:false});
  };
  const note=(sl,text,y)=>sl.addText(clip(text,220),{x:MX,y:y||6.62,w:SW-MX*2,h:0.34,fontSize:9,color:MUTE,italic:true,fontFace:FONT});

  /* 1 封面 */
  {
    const sl=p.addSlide();
    sl.background={color:NAVY};
    sl.addText('ANTITONE 深度研究',{x:0.8,y:0.8,w:8,h:0.4,fontSize:12,color:'9FB3D9',bold:true,charSpacing:3,fontFace:FONT});
    sl.addText(rep.name+'（'+rep.code+'）',{x:0.8,y:1.6,w:11.5,h:0.9,fontSize:40,bold:true,color:'FFFFFF',fontFace:FONT});
    sl.addText(clip(th.one_line||'',90),{x:0.8,y:2.65,w:11.5,h:1.3,fontSize:20,color:'E5ECF8',fontFace:FONT,valign:'top',fit:'shrink'});
    sl.addText('研究立场：'+clip(th.stance||'—',40),{x:0.8,y:4.2,w:11.5,h:0.45,fontSize:14,color:'FFD58A',bold:true,fontFace:FONT});
    sl.addText([
      {text:'数据截至 '+rep.asOf+'（最近交易日收盘快照，非即时行情）',options:{breakLine:true}},
      {text:'生成于 '+localTs(rep.createdAt)+' · AI 基于可取得的公开数据与事实表生成，仅供参考，不构成投资建议',options:{}}],
      {x:0.8,y:6.2,w:11.5,h:0.7,fontSize:10,color:'9FB3D9',fontFace:FONT});
  }
  /* 2 一页结论 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.summary||{};
    head(sl,'一页结论',s.title||th.one_line||'');
    sl.addText('核心支柱（可证伪）',{x:MX,y:1.45,w:6.6,h:0.3,fontSize:11,bold:true,color:NAVY,fontFace:FONT});
    bullets(sl,(th.pillars||[]).map(x=>x.if_then),{x:MX,y:1.8,w:6.6,h:2.3,fs:12.5,max:3});
    bullets(sl,s.bullets,{x:MX,y:4.15,w:6.6,h:2.4,fs:11.5,max:4});
    const kp=[['总市值',fv('cap'),'亿'],['PE TTM（扣非）',fv('pe_ttm_kf'),'倍'],['PS TTM',fv('ps_ttm'),'倍'],['营收 TTM',fv('rev_ttm'),'亿'],['扣非 TTM',fv('kf_ttm'),'亿'],['流通占比',fv('float_ratio'),'%']];
    kp.forEach((k,i)=>{
      const x=7.45+(i%3)*1.8, y=1.45+Math.floor(i/3)*1.0;
      sl.addShape(p.ShapeType.rect,{x,y,w:1.7,h:0.88,fill:{color:SOFT},line:{color:SOFT}});
      sl.addText([{text:k[1]==null?'—':String(k[1]),options:{fontSize:17,bold:true,color:NAVY,breakLine:true}},{text:k[0]+(k[1]==null?'':'（'+k[2]+'）'),options:{fontSize:9,color:MUTE}}],
        {x,y,w:1.7,h:0.88,align:'center',valign:'middle',fontFace:FONT});
    });
    chart(sl,specs.scenario,{x:7.4,y:3.6,w:5.4,h:2.95});
  }
  /* 3 核心争议 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.debates||{};
    head(sl,'核心争议 · 市场在定价什么',s.title||'');
    const rows=[['问题','市场共识','我们的看法','如何验证 / 何时揭晓']].concat((th.debates||[]).slice(0,4).map(d=>[clip(d.question,40),clip(d.consensus,70)||'—',clip(d.our_view,80)||'—',clip(d.verify_by,50)||'—']));
    table(sl,rows,{x:MX,y:1.5,w:SW-MX*2,colW:[2.4,3.3,3.9,2.63],fs:10.5});
    bullets(sl,s.bullets,{x:MX,y:5.25,w:SW-MX*2,h:1.3,fs:11,max:2});
  }
  /* 4 业务 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.business||{};
    head(sl,'商业模式与收入构成',s.title||'');
    bullets(sl,s.bullets,{x:MX,y:1.5,w:5.6,h:4.0,max:5});
    chart(sl,specs.mix,{x:6.4,y:1.4,w:6.4,h:3.3});
    const mrows=[['产品 / 地区','收入占比','毛利率','同比']].concat(fs.mix.product.map(m=>[m.name,f2(m.share*100)+'%',f2(m.gm*100)+'%',m.yoy==null?'—':pct(m.yoy)]))
      .concat(fs.mix.region.map(m=>[m.name,f2(m.share*100)+'%',f2(m.gm*100)+'%','—']));
    if(mrows.length>1)table(sl,mrows.slice(0,8),{x:6.4,y:4.8,w:6.4,colW:[2.2,1.4,1.4,1.4],fs:9.5});
  }
  /* 5 增长 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.growth||{};
    head(sl,'增长 · 单季拆分',s.title||'');
    chart(sl,specs.quarterly||specs.annual,{x:MX,y:1.4,w:7.6,h:4.9});
    bullets(sl,s.bullets,{x:8.4,y:1.5,w:4.4,h:4.8,fs:12,max:5});
    note(sl,'单季数据由累计报告期相减得出（Q2 = 中报 − 一季报，依此类推）；归母与扣非差额即非经常性损益。');
  }
  /* 6 盈利质量 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.quality||{};
    head(sl,'盈利质量 · 数据里的矛盾',s.title||'');
    chart(sl,specs.margins,{x:MX,y:1.4,w:6.0,h:3.2});
    const an=(fs.anomalies||[]).slice(0,6);
    if(an.length){
      sl.addText('自动检测到的异常（须解释或列为待验证）',{x:6.8,y:1.45,w:6,h:0.3,fontSize:11,bold:true,color:ACC,fontFace:FONT});
      sl.addText(an.map(a=>({text:clip(a.title+'：'+a.detail,110),options:{bullet:{code:'25B2',indent:14},color:a.level==='high'?ACC:AMB,paraSpaceAfter:5}})),
        {x:6.8,y:1.8,w:6.0,h:3.0,fontSize:10.5,fontFace:FONT,valign:'top',fit:'shrink'});
    }
    bullets(sl,s.bullets,{x:MX,y:4.8,w:SW-MX*2,h:1.75,fs:11.5,max:3});
  }
  /* 7 估值 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.valuation||{};
    head(sl,'估值 · 价格里隐含了什么',s.title||'');
    chart(sl,specs.peers,{x:MX,y:1.4,w:6.0,h:3.6});
    const vr=[['指标','数值','口径']];
    ['pe_ttm','pe_ttm_kf','ps_ttm','pb','comp_pe_med','comp_ps_med','pe_vs_comp','ps_vs_comp'].concat(Object.keys(F).filter(k=>/^cons_pe_/.test(k))).concat(['rdcf_cagr','rdcf_need','years_to_pe30'])
      .forEach(k=>{ const f=F[k]; if(f)vr.push([f.label,String(f.value)+(f.unit==='%'?'%':' '+f.unit),clip(f.basis||f.period,26)]); });
    table(sl,vr.slice(0,13),{x:6.8,y:1.45,w:6.0,colW:[2.9,1.2,1.9],fs:9.5});
    bullets(sl,s.bullets,{x:MX,y:5.1,w:6.0,h:1.45,fs:11,max:3});
    note(sl,'可比公司由调研阶段 AI 按业务实质选出、程序核实并按同一口径计算（见下页）；一致预期 PE 由东财预测反推，覆盖机构数未知。反向 DCF 假设：贴现率 10%、10 年后 PE 25 倍。');
  }
  /* 7b 可比公司（AI 选出 · 程序核实） */
  if((fs.comps||[]).length){
    const sl=p.addSlide({masterName:'BODY'});
    head(sl,'可比公司 · AI 按业务实质选出，程序核实取数','选谁、为什么、估值在什么位置');
    const cap=c=>c.cap_yi!=null?f2(c.cap_yi)+(c.currency&&c.currency!=='CNY'?' '+c.currency:''):'—';
    const rows=[['公司','代码','角色','市值（亿）','PE','PS','营收同比','毛利率','入选理由']].concat(fs.comps.slice(0,9).map(c=>[c.name,c.code,c.role,cap(c),
      c.pe!=null?(c.pe>0?f2(c.pe):'亏损'):'—',c.ps!=null?f2(c.ps):'—',c.rev_yoy!=null?f2(c.rev_yoy)+'%':'—',c.gm!=null?f2(c.gm)+'%':'—',clip(c.reason+((c.sources||[]).length?' ['+c.sources.join('][')+']':''),46)]));
    if(fv('comp_pe_med')!=null||fv('comp_ps_med')!=null)rows.push([{text:'核心可比中位数',options:{bold:true}},'','','',fv('comp_pe_med')!=null?f2(fv('comp_pe_med')):'—',fv('comp_ps_med')!=null?f2(fv('comp_ps_med')):'—',
      fv('comp_rev_yoy_med')!=null?f2(fv('comp_rev_yoy_med'))+'%':'—',fv('comp_gm_med')!=null?f2(fv('comp_gm_med'))+'%':'—','']);
    rows.push([{text:rep.name+'（本公司）',options:{bold:true,color:ACC}},rep.code,'—',f2(fv('cap')),f2(fv('pe_ttm_kf')!=null?fv('pe_ttm_kf'):fv('pe_ttm')),f2(fv('ps_ttm')),
      fv('rev_latest_yoy')!=null?f2(fv('rev_latest_yoy'))+'%':'—',fv('gm_latest')!=null?f2(fv('gm_latest'))+'%':'—','']);
    table(sl,rows,{x:MX,y:1.45,w:SW-MX*2,colW:[1.45,1.05,0.6,1.15,0.75,0.75,0.95,0.85,4.68],fs:9.5});
    const ex=(rep.research&&rep.research.excluded)||[];
    note(sl,'核心可比计入中位数（PE 剔除亏损）；参考公司仅展示。境外公司市值为当地货币。'+(ex.length?' 未纳入：'+ex.slice(0,4).map(e=>e.name+'（'+e.reason+'）').join('；'):''),6.45);
  }
  /* 8 股价与筹码 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.trading||{};
    head(sl,'股价与筹码 · 解禁日历',s.title||'');
    chart(sl,specs.price,{x:MX,y:1.4,w:6.6,h:3.4});
    const lr=[['解禁日','占总股本','股数（亿股）','按现价市值（亿）','类型']].concat(fs.lockups.slice(0,6).map(l=>[l.date,f2(l.ratio)+'%',f2(l.shares/1e8),fs.meta.price?f2(l.shares*fs.meta.price/1e8):'—',clip(l.type,16)]));
    if(lr.length>1)table(sl,lr,{x:7.35,y:1.45,w:5.45,colW:[1.15,0.95,1.05,1.15,1.15],fs:9.5});
    bullets(sl,s.bullets,{x:MX,y:5.0,w:SW-MX*2,h:1.55,fs:11.5,max:3});
  }
  /* 9 情景 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.scenarios||{};
    head(sl,'情景分析 · 熊市先行',s.title||'');
    const v=rep.val||{out:{}}, nm={bear:'熊市',base:'基准',bull:'牛市'};
    const rows=[['情景','概率','关键驱动','营收CAGR（3年）','净利率','PE','每股价值（元）','相对现价']];
    ['bear','base','bull'].forEach(k=>{ const o=v.out[k]; if(!o)return;
      rows.push([{text:nm[k],options:{bold:true,color:k==='bear'?GRN:k==='bull'?ACC:INK}},o.prob+'%',clip((o.drivers||[]).join('；'),60),o.rev_cagr+'%',o.net_margin+'%',o.pe+'x',f2(o.perShare),pct(o.upside)]); });
    if(v.weighted)rows.push([{text:'概率加权',options:{bold:true}},'100%','—','—','—','—',{text:f2(v.weighted.perShare),options:{bold:true}},{text:pct(v.weighted.upside),options:{bold:true}}]);
    table(sl,rows,{x:MX,y:1.45,w:SW-MX*2,colW:[1.0,0.7,4.6,1.35,0.9,0.7,1.45,1.53],fs:10});
    chart(sl,specs.scenario,{x:MX,y:3.75,w:6.0,h:2.8});
    bullets(sl,s.bullets,{x:6.8,y:3.85,w:6.0,h:2.7,fs:11.5,max:4});
    if(v.T)note(sl,'估值方法：以 '+(fs.periods.find(x=>x.n===4)||{}).label+' 营收为基期推 3 年至 '+(v.T||'')+'E，按 '+(v.T||'')+'E 利润 × PE 在 '+((v.T||1)-1)+' 年末估值，以 10% 折现至今。参数为情景假设，非预测。');
  }
  /* 10 催化剂 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.catalysts||{};
    head(sl,'催化剂时间线',s.title||'');
    const rows=[['时间','事件','为什么重要','方向']].concat((th.catalysts||[]).slice(0,8).map(c=>[clip(c.date,14),clip(c.event,40),clip(c.why,70),clip(c.direction||'',6)]));
    table(sl,rows,{x:MX,y:1.45,w:SW-MX*2,colW:[1.5,3.6,6.0,1.13],fs:10.5});
    bullets(sl,s.bullets,{x:MX,y:5.6,w:SW-MX*2,h:1.0,fs:11,max:2});
  }
  /* 11 风险与事前验尸 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.risks||{};
    head(sl,'风险与事前验尸',s.title||'');
    sl.addText('主要风险',{x:MX,y:1.45,w:6,h:0.3,fontSize:11,bold:true,color:NAVY,fontFace:FONT});
    bullets(sl,(th.risks||[]).map(r=>typeof r==='string'?r:(r.risk+(r.signal?'（信号：'+r.signal+'）':''))),{x:MX,y:1.8,w:6.0,h:4.6,fs:11.5,max:6});
    sl.addShape(p.ShapeType.rect,{x:6.85,y:1.45,w:5.95,h:5.0,fill:{color:SOFT},line:{color:SOFT}});
    sl.addText('事前验尸：假设 3 年后股价腰斩，最可能的原因是——',{x:7.05,y:1.6,w:5.6,h:0.5,fontSize:11,bold:true,color:ACC,fontFace:FONT});
    bullets(sl,Array.isArray(th.premortem)?th.premortem:[th.premortem],{x:7.05,y:2.15,w:5.6,h:4.2,fs:11.5,max:5});
  }
  /* 12 证伪与跟踪 */
  {
    const sl=p.addSlide({masterName:'BODY'}); const s=S.tracking||{};
    head(sl,'证伪条件与跟踪清单',s.title||'');
    const pr=[['支柱','出现以下情况即证伪']].concat((th.pillars||[]).slice(0,3).map(x=>[clip(x.if_then,70),clip(x.falsified_if,70)]));
    table(sl,pr,{x:MX,y:1.45,w:SW-MX*2,colW:[6.1,6.13],fs:10.5});
    const tr=[['跟踪指标','阈值 / 观察点','下次验证']].concat((th.tracking||[]).slice(0,6).map(t=>[clip(t.metric,40),clip(t.threshold,60),clip(t.next_check,24)]));
    table(sl,tr,{x:MX,y:3.55,w:SW-MX*2,colW:[4.2,5.6,2.43],fs:10.5});
  }
  /* 13 附录 A：财务 */
  {
    const sl=p.addSlide({masterName:'BODY'});
    head(sl,'附录 A','财务摘要（累计口径，东财 F10 主要指标）');
    const yi=v=>v==null?'—':(v/1e8).toFixed(2);
    const rows=[['报告期','营收（亿）','营收同比','归母净利（亿）','归母同比','扣非（亿）','扣非同比','毛利率','净利率','ROE']]
      .concat(fs.periods.slice(0,9).map(x=>[x.label,yi(x.rev),x.revYoy==null?'—':f2(x.revYoy)+'%',yi(x.np),x.npYoy==null?'—':f2(x.npYoy)+'%',yi(x.kf),x.kfYoy==null?'—':f2(x.kfYoy)+'%',
        x.gm==null?'—':f2(x.gm)+'%',x.nm==null?'—':f2(x.nm)+'%',x.roe==null?'—':f2(x.roe)+'%'+(x.n!==4?'*':'')]));
    table(sl,rows,{x:MX,y:1.45,w:SW-MX*2,colW:[1.35,1.15,1.1,1.35,1.15,1.15,1.1,1.0,1.0,0.88],fs:9.5});
    note(sl,'* 非年报期 ROE 为报告期累计值，未年化；跨期比较请用 TTM 或同期口径。',6.3);
  }
  /* 14 附录 B：来源与声明 */
  {
    const sl=p.addSlide({masterName:'BODY'});
    head(sl,'附录 B','数据来源、口径与声明');
    const src=['财务：东方财富 F10 主要指标 / 主营构成；单季、TTM、估值、反向 DCF 由程序计算',
      '行情：最近交易日收盘快照（'+rep.asOf+'），非即时行情','解禁：东方财富限售解禁；一致预期：东方财富预测 PE 反推；可比公司：调研阶段 AI 按业务实质选出、程序核实并同口径计算',
      '公告与新闻：仅引用标题与链接；证据分级 A 公告/财报 > B 经营数据 > C 媒体报道 > D 会见/表态（D 级不作论点支撑）'];
    bullets(sl,src,{x:MX,y:1.45,w:6.1,h:2.8,fs:11,max:6,clip:160});
    const gaps=(rep.gaps||[]).map(g=>'数据缺口：'+g), iss=(rep.issues||[]).length?['核验：'+rep.issues.length+' 处无法回溯到事实表的表述已从正文删去']:[];
    if(gaps.length||iss.length)bullets(sl,gaps.concat(iss),{x:MX,y:4.3,w:6.1,h:2.2,fs:10,max:8,clip:120});
    const srcs=fs.sources||[];
    if(srcs.length){ /* 网页来源单独一页，保证每条都可复查 */
      const s2=p.addSlide({masterName:'BODY'});
      head(s2,'附录 C','网页来源（调研阶段，按编号对应正文角标）');
      const rows=[['编号','等级','站点','日期','标题 / 链接']].concat(srcs.slice(0,16).map(x=>[x.id,x.grade,clip(x.site,14),x.date||'—',{text:clip(x.title||x.url,60),options:{hyperlink:{url:x.url}}}]));
      table(s2,rows,{x:MX,y:1.45,w:SW-MX*2,colW:[0.7,0.6,1.8,1.2,7.93],fs:9});
      note(s2,'来源等级：A 交易所 / 监管 / 法定披露；B 主流财经媒体；C 其他媒体与机构网站；D 论坛 / 自媒体（不作论点支撑）。仅引用标题与链接，不转载全文。',6.5);
    }
    sl.addShape(p.ShapeType.rect,{x:6.95,y:1.45,w:5.85,h:5.0,fill:{color:SOFT},line:{color:SOFT}});
    sl.addText([
      {text:'声明',options:{bold:true,fontSize:12,color:NAVY,breakLine:true}},
      {text:'本报告由 AI 基于可取得的公开数据与事实表生成，仅供参考，不构成投资建议。',options:{breakLine:true}},
      {text:'报告中的情景估值为基于假设参数的机械计算，不是目标价，也不代表对未来股价的预测。',options:{breakLine:true}},
      {text:'数据可能存在延迟、遗漏或口径差异；请以公司公告与交易所披露为准。',options:{breakLine:true}},
      {text:'投资有风险，决策需独立判断。',options:{}}],
      {x:7.15,y:1.6,w:5.5,h:4.7,fontSize:11,color:INK,fontFace:FONT,valign:'top',paraSpaceAfter:8});
  }
  return await p.write({outputType:'uint8array'});
}
