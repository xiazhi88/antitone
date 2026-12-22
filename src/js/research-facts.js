/* 深度研报 · 事实表（纯函数：无 DOM / 无 import，scripts/test-pure.mjs 整模块导入单测）
   取数原文 → 派生指标（单季拆分 / TTM / 年化 / 估值 / 反向 DCF）+ 异常检测 + 图表序列 + 情景估值 + 文稿校验。
   原则：数字全部在这里算；LLM 只引用事实 key（写成 {{key}}，由 fillFacts 替换成带口径的数值），不自己做算术。 */

const PT={'一季报':1,'中报':2,'三季报':3,'年报':4};
const num=v=>(v===null||v===undefined||v===''||!isFinite(+v))?null:+v;
const r2=v=>v==null?null:Math.round(v*100)/100;
const r1=v=>v==null?null:Math.round(v*10)/10;
export const yi=v=>v==null?null:r2(v/1e8);                   /* 元 → 亿元（两位小数） */
const sum=(a,b)=>a==null||b==null?null:a+b;
const sub=(a,b)=>a==null||b==null?null:a-b;
const median=a=>{ const s=a.filter(x=>x!=null&&isFinite(x)).sort((x,y)=>x-y); if(!s.length)return null; const m=s.length>>1; return s.length%2?s[m]:(s[m-1]+s[m])/2; };

/* 报告期标签：累计口径（一季报/中报/前三季/年报），单季口径另见 quarterize */
export function periodLabel(y,n){ return n===4?y+'年报':n===2?y+'中报':n===1?y+'一季报':y+'前三季'; }

/* 东财 F10 主要指标（ZYZBAjaxNew）→ 统一报告期结构（金额单位：元；比率单位：%），按报告期倒序 */
export function parsePeriods(rows){
  const out=[];
  for(const r of rows||[]){
    const n=PT[r.REPORT_TYPE]; const y=+String(r.REPORT_DATE||'').slice(0,4);
    if(!n||!y)continue;
    const rev=num(r.TOTALOPERATEREVE);
    const ocfRatio=num(r.JYXJLYYSR); /* 经营现金流 / 营收（小数） */
    out.push({y,n,label:periodLabel(y,n),date:String(r.REPORT_DATE).slice(0,10),notice:String(r.NOTICE_DATE||'').slice(0,10),
      rev,np:num(r.PARENTNETPROFIT),kf:num(r.KCFJCXSYJLR),
      revYoy:num(r.TOTALOPERATEREVETZ),npYoy:num(r.PARENTNETPROFITTZ),kfYoy:num(r.KCFJCXSYJLRTZ),
      gm:num(r.XSMLL),nm:num(r.XSJLL),gmYoyPt:null,roe:num(r.ROEJQ),roeKf:num(r.ROEKCJQ),
      ocf:(rev!=null&&ocfRatio!=null)?rev*ocfRatio:null,
      debt:num(r.ZCFZL),invDays:num(r.CHZZTS),arDays:num(r.YSZKZZTS),eps:num(r.EPSJB),bps:num(r.BPS)});
  }
  /* 毛利率同比 = 本期 − 上年同期（百分点）。东财 XSMLL_TB 是**相对**变化率（18.85 vs 18.01 → +4.65%），
     2026-10-05 盲测发现被当成百分点用，研报里「毛利率同比 −6.9 个百分点」实为相对变化 */
  for(const p of out){ const q=out.find(x=>x.y===p.y-1&&x.n===p.n); if(q&&p.gm!=null&&q.gm!=null)p.gmYoyPt=p.gm-q.gm; }
  return out.sort((a,b)=>b.date.localeCompare(a.date));
}
const findP=(ps,y,n)=>ps.find(p=>p.y===y&&p.n===n)||null;

/* 累计 → 单季：Qn = 累计n − 累计(n−1)；缺任一期则为 null（不猜）。升序返回 */
export function quarterize(ps){
  const years=[...new Set(ps.map(p=>p.y))].sort();
  const out=[];
  for(const y of years){
    for(let n=1;n<=4;n++){
      const cur=findP(ps,y,n); if(!cur)continue;
      const prev=n===1?{rev:0,np:0,kf:0,ocf:0}:findP(ps,y,n-1);
      if(!prev)continue;
      out.push({y,q:n,label:y+'Q'+n,derived:n>1,
        rev:sub(cur.rev,prev.rev),np:sub(cur.np,prev.np),kf:sub(cur.kf,prev.kf),ocf:sub(cur.ocf,prev.ocf)});
    }
  }
  return out;
}

/* TTM：最新累计 + 上年年报 − 上年同期累计（最新即年报时 = 年报） */
export function ttm(ps,field){
  const L=ps[0]; if(!L)return null;
  if(L.n===4)return {value:L[field],formula:L.label};
  const fy=findP(ps,L.y-1,4), same=findP(ps,L.y-1,L.n);
  if(!fy||!same)return null;
  const v=sub(sum(L[field],fy[field]),same[field]);
  return v==null?null:{value:v,formula:L.label+' + '+fy.label+' − '+same.label};
}

/* 反向 DCF（极简、可解释）：今天的市值 = N 年后利润 × 退出 PE ÷ (1+r)^N
   → 要求的 N 年后利润 → 相对基期利润的隐含年复合增速 */
export function reverseDcf({cap,base,r=0.10,years=10,exitPe=25}){
  if(!(cap>0)||!(base>0))return null;
  const need=cap*Math.pow(1+r,years)/exitPe;
  return {cagr:Math.pow(need/base,1/years)-1,needProfit:need,r,years,exitPe};
}
/* 以给定增速把当前 PE 消化到目标 PE 需要几年（股价不动） */
export function yearsToDigest(pe,targetPe,g){
  if(!(pe>targetPe)||!(g>0))return 0;
  return Math.log(pe/targetPe)/Math.log(1+g);
}

/* ---------------- 事实表 ----------------
   raw = {code,name,asOf,quote:{price,totalShares,floatShares,date},zyzb:[],mainop:[],lifts:[],peers:{gzbj:[]},kline:[{ts,close,high,low}],profile:{}} */
export function buildFacts(raw){
  const facts={}, order=[];
  const F=(key,label,value,unit,period,basis,source,formula)=>{
    if(value==null||(typeof value==='number'&&!isFinite(value)))return;
    facts[key]={key,label,value,unit,period:period||'',basis:basis||'',source:source||'',formula:formula||''};
    order.push(key);
  };
  const ps=parsePeriods(raw.zyzb), qs=quarterize(ps), L=ps[0]||null;
  const lastFy=ps.find(p=>p.n===4)||null, prevFy=lastFy?findP(ps,lastFy.y-1,4):null;
  const q=raw.quote||{}, price=num(q.price), shares=num(q.totalShares), floatSh=num(q.floatShares);
  const cap=price!=null&&shares!=null?price*shares:null;
  const asOf=q.date||raw.asOf||'';
  const SRC_F='东财F10主要指标', SRC_Q='行情快照', SRC_C='计算';

  /* 市场 */
  F('price','收盘价',price,'元',asOf,'快照',SRC_Q);
  F('cap','总市值',yi(cap),'亿元',asOf,'快照',SRC_C,'收盘价 × 总股本');
  F('shares','总股本',shares!=null?r2(shares/1e8):null,'亿股',asOf,'',SRC_Q);
  if(floatSh!=null&&shares)F('float_ratio','流通股占总股本',r1(floatSh/shares*100),'%',asOf,'',SRC_C,'流通股 ÷ 总股本');
  if(floatSh!=null&&price!=null)F('float_cap','流通市值',yi(floatSh*price),'亿元',asOf,'快照',SRC_C);

  /* 最新报告期（累计口径） */
  if(L){
    const lb=L.label;
    F('rev_latest','营收',yi(L.rev),'亿元',lb,'累计',SRC_F);
    F('rev_latest_yoy','营收同比',r1(L.revYoy),'%',lb,'累计',SRC_F);
    F('np_latest','归母净利',yi(L.np),'亿元',lb,'累计',SRC_F);
    F('np_latest_yoy','归母净利同比',r1(L.npYoy),'%',lb,'累计',SRC_F);
    F('kf_latest','扣非归母净利',yi(L.kf),'亿元',lb,'累计',SRC_F);
    F('kf_latest_yoy','扣非归母净利同比',r1(L.kfYoy),'%',lb,'累计',SRC_F);
    F('gm_latest','毛利率',r1(L.gm),'%',lb,'累计',SRC_F);
    if(L.gmYoyPt!=null)F('gm_latest_yoy_pt','毛利率同比变动',r1(L.gmYoyPt),'pct',lb,'累计',SRC_F);
    F('nm_latest','净利率',r1(L.nm),'%',lb,'累计',SRC_F);
    F('roe_latest','ROE（报告期，未年化）',r2(L.roe),'%',lb,L.n===4?'年度':'累计·未年化',SRC_F);
    if(L.n!==4&&L.roe!=null)F('roe_latest_ann','ROE（简单年化）',r1(L.roe*4/L.n),'%',lb,'年化（×'+(4/L.n)+'，未计季节性）',SRC_C,'报告期 ROE × 4 ÷ '+L.n);
    if(L.ocf!=null)F('ocf_latest','经营现金流净额',yi(L.ocf),'亿元',lb,'累计',SRC_C,'营收 × 经营现金流/营收');
    if(L.ocf!=null&&L.np>0)F('ocf_np_latest','经营现金流 / 归母净利',r2(L.ocf/L.np),'倍',lb,'累计',SRC_C);
    F('debt_ratio','资产负债率',r1(L.debt),'%',lb,'期末',SRC_F);
    F('inv_days','存货周转天数',r1(L.invDays),'天',lb,'累计',SRC_F);
    F('ar_days','应收账款周转天数',r1(L.arDays),'天',lb,'累计',SRC_F);
  }
  /* 最近完整年度 */
  if(lastFy){
    const lb=lastFy.label;
    F('rev_fy','营收',yi(lastFy.rev),'亿元',lb,'年度',SRC_F);
    F('rev_fy_yoy','营收同比',r1(lastFy.revYoy),'%',lb,'年度',SRC_F);
    F('np_fy','归母净利',yi(lastFy.np),'亿元',lb,'年度',SRC_F);
    F('kf_fy','扣非归母净利',yi(lastFy.kf),'亿元',lb,'年度',SRC_F);
    F('gm_fy','毛利率',r1(lastFy.gm),'%',lb,'年度',SRC_F);
    F('nm_fy','净利率',r1(lastFy.nm),'%',lb,'年度',SRC_F);
    F('roe_fy','ROE',r2(lastFy.roe),'%',lb,'年度',SRC_F);
    if(lastFy.ocf!=null&&lastFy.np>0)F('ocf_np_fy','经营现金流 / 归母净利',r2(lastFy.ocf/lastFy.np),'倍',lb,'年度',SRC_C);
  }
  if(prevFy){
    F('nm_prev_fy','净利率',r1(prevFy.nm),'%',prevFy.label,'年度',SRC_F);
    F('gm_prev_fy','毛利率',r1(prevFy.gm),'%',prevFy.label,'年度',SRC_F);
    F('rev_prev_fy','营收',yi(prevFy.rev),'亿元',prevFy.label,'年度',SRC_F);
  }
  /* TTM */
  const tRev=ttm(ps,'rev'), tNp=ttm(ps,'np'), tKf=ttm(ps,'kf');
  if(tRev)F('rev_ttm','营收 TTM',yi(tRev.value),'亿元','截至'+(L&&L.label),'TTM',SRC_C,tRev.formula);
  if(tNp)F('np_ttm','归母净利 TTM',yi(tNp.value),'亿元','截至'+(L&&L.label),'TTM',SRC_C,tNp.formula);
  if(tKf)F('kf_ttm','扣非归母净利 TTM',yi(tKf.value),'亿元','截至'+(L&&L.label),'TTM',SRC_C,tKf.formula);
  /* 单季（最近 4 个可拆分季度） */
  for(const x of qs.slice(-4)){
    const k=x.label.replace(/Q/,'q');
    F('rev_'+k,'单季营收',yi(x.rev),'亿元',x.label,'单季',x.derived?SRC_C:SRC_F,x.derived?'累计相减':'');
    F('np_'+k,'单季归母净利',yi(x.np),'亿元',x.label,'单季',x.derived?SRC_C:SRC_F,x.derived?'累计相减':'');
    F('kf_'+k,'单季扣非净利',yi(x.kf),'亿元',x.label,'单季',x.derived?SRC_C:SRC_F,x.derived?'累计相减':'');
  }

  /* 估值 */
  const peTtm=cap&&tNp&&tNp.value>0?cap/tNp.value:null;
  const peKf=cap&&tKf&&tKf.value>0?cap/tKf.value:null;
  const psTtm=cap&&tRev&&tRev.value>0?cap/tRev.value:null;
  F('pe_ttm','PE（TTM，归母）',r1(peTtm),'倍',asOf,'TTM',SRC_C,'总市值 ÷ 归母净利 TTM');
  F('pe_ttm_kf','PE（TTM，扣非）',r1(peKf),'倍',asOf,'TTM',SRC_C,'总市值 ÷ 扣非净利 TTM');
  F('ps_ttm','PS（TTM）',r1(psTtm),'倍',asOf,'TTM',SRC_C,'总市值 ÷ 营收 TTM');
  if(L&&L.bps>0&&price!=null)F('pb','PB',r1(price/L.bps),'倍',asOf,'MRQ',SRC_C,'收盘价 ÷ 每股净资产');
  const base=tKf&&tKf.value>0?tKf.value:(tNp&&tNp.value>0?tNp.value:null);
  const rd=reverseDcf({cap,base});
  if(rd){
    F('rdcf_cagr','反向DCF：隐含 10 年利润复合增速',r1(rd.cagr*100),'%',asOf,'假设：r=10%、10 年后 PE=25',SRC_C,
      '市值 × 1.1^10 ÷ 25 = 10 年后所需利润，相对'+(base===(tKf&&tKf.value)?'扣非 TTM':'归母 TTM')+'求复合增速');
    F('rdcf_need','反向DCF：10 年后所需年利润',yi(rd.needProfit),'亿元',asOf,'同上',SRC_C);
    F('rdcf_disc','反向DCF 假设：贴现率',rd.r*100,'%','','假设',SRC_C);
    F('rdcf_exit_pe','反向DCF 假设：10 年后退出 PE',rd.exitPe,'倍','','假设',SRC_C);
  }
  const peUse=peKf||peTtm;
  if(peUse&&peUse>30)F('years_to_pe30','以 30% 年增速把 PE 消化到 30 倍所需年数',r1(yearsToDigest(peUse,30,0.30)),'年',asOf,'股价不变假设',SRC_C,'ln(PE/30) ÷ ln(1.3)');

  /* 可比公司不在这里定：由调研阶段的 AI 判断挑选、代码核实取数后经 addComps 入表（2026-10-03：东财行业分类给龙头股配小盘，弃用）。
     东财同行比较只用本公司那一行的预测 PE 反推一致预期 */
  const gz=(raw.peers&&raw.peers.gzbj)||[];
  const self=gz.find(x=>x.CORRE_SECURITY_CODE===raw.code);
  /* 市场一致预期（由东财预测 PE 反推隐含利润；覆盖机构数未知，次新股常为少数机构） */
  const cons=[];
  if(self&&cap){
    const fy0=lastFy?lastFy.y:(L?L.y-1:null);
    [['PE_1Y',1],['PE_2Y',2],['PE_3Y',3]].forEach(([f,i])=>{
      const pe=num(self[f]); if(!(pe>0)||!fy0)return;
      const y=fy0+i, v=cap/pe;
      cons.push({y,np:v,pe});
      F('cons_np_'+y,'隐含一致预期归母净利 '+y+'E',yi(v),'亿元',y+'E','预测',SRC_C+'（东财预测 PE 反推）','总市值 ÷ 预测 PE');
      F('cons_pe_'+y,'一致预期 PE '+y+'E',r1(pe),'倍',y+'E','预测','东财同行比较');
    });
  }

  /* 股价（上市以来 / 近 250 日） */
  const kl=(raw.kline||[]).filter(b=>b&&b.close>0);
  let px=null;
  if(kl.length){
    const hi=Math.max(...kl.map(b=>b.high||b.close)), lo=Math.min(...kl.map(b=>b.low||b.close));
    const last=kl[kl.length-1], first=kl[0];
    const hiBar=kl.find(b=>(b.high||b.close)===hi);
    px={hi,lo,last:last.close,first:first.close,days:kl.length,hiDate:String(hiBar.ts).slice(0,10),from:String(first.ts).slice(0,10),to:String(last.ts).slice(0,10)};
    F('px_high','区间最高价',r2(hi),'元',px.from+'~'+px.to,'日K',SRC_Q);
    F('px_low','区间最低价',r2(lo),'元',px.from+'~'+px.to,'日K',SRC_Q);
    F('px_dd','距区间最高回撤',r1((last.close/hi-1)*100),'%',px.to,'日K',SRC_C,'收盘价 ÷ 区间最高 − 1');
    F('px_ret','区间涨跌幅',r1((last.close/first.close-1)*100),'%',px.from+'~'+px.to,'日K',SRC_C);
  }

  /* 限售解禁（未来批次） */
  const today=String(asOf||'').slice(0,10)||'0000-00-00';
  const lockups=(raw.lifts||[]).map(x=>({date:String(x.FREE_DATE||'').slice(0,10),shares:num(x.CURRENT_FREE_SHARES)!=null?num(x.CURRENT_FREE_SHARES)*1e4:null,
    ratio:num(x.TOTAL_RATIO)!=null?num(x.TOTAL_RATIO)*100:null,type:x.FREE_SHARES_TYPE||'',holders:num(x.BATCH_HOLDER_NUM)}))
    .filter(x=>x.date>today&&x.shares>0).sort((a,b)=>a.date.localeCompare(b.date));
  lockups.forEach((x,i)=>{
    F('lift_'+(i+1)+'_ratio','解禁占总股本（'+x.date+'）',r1(x.ratio),'%',x.date,'',  '东财限售解禁');
    if(price!=null)F('lift_'+(i+1)+'_value','解禁市值（'+x.date+'，按现价）',yi(x.shares*price),'亿元',x.date,'按现价',SRC_C);
    if(floatSh)F('lift_'+(i+1)+'_vs_float','解禁股数 / 当前流通股',r1(x.shares/floatSh),'倍',x.date,'',SRC_C);
  });

  /* 收入构成（最新年报优先；MAINOP_TYPE 2=按产品 3=按地区） */
  const mix=raw.mix||buildMix(raw.mainop);
  mix.product.forEach((m,i)=>{
    F('mix_p'+(i+1)+'_share',m.name+' 收入占比',r1(m.share*100),'%',mix.label,'年度','东财主营构成');
    F('mix_p'+(i+1)+'_gm',m.name+' 毛利率',r1(m.gm*100),'%',mix.label,'年度','东财主营构成');
    if(m.yoy!=null)F('mix_p'+(i+1)+'_yoy',m.name+' 收入同比',r1(m.yoy*100),'%',mix.label,'年度',SRC_C);
  });
  mix.region.forEach((m,i)=>F('mix_r'+(i+1)+'_share',m.name+' 收入占比',r1(m.share*100),'%',mix.label,'年度','东财主营构成'));

  const anomalies=detectAnomalies({ps,qs,L,lastFy,prevFy,facts,lockups,today});
  return {meta:{code:raw.code,name:raw.name,asOf,price,cap,shares,floatShares:floatSh,profile:raw.profile||null},
    facts,order,anomalies,periods:ps,quarters:qs,lockups,mix,comps:[],sources:[],consensus:cons,px,
    kline:kl.map(b=>({d:String(b.ts).slice(0,10),c:b.close}))};
}

/* 本站基本面接口（/v1/entities/{code}/fundamentals，2026-10-05）→ 东财同构行，事实表逻辑不变。
   接口的比率一律是 %，东财原表里 JYXJLYYSR / MBI_RATIO / GROSS_RPOFIT_RATIO / TOTAL_RATIO 是小数，这里换回去 */
export function fromFund(f){
  const pct=v=>v==null?null:v/100;
  const rows=((f&&f.periods)||[]).map(p=>({REPORT_DATE:p.period_end+' 00:00:00',REPORT_TYPE:p.report_type,NOTICE_DATE:p.notice_date||'',
    TOTALOPERATEREVE:p.revenue,TOTALOPERATEREVETZ:p.revenue_yoy,PARENTNETPROFIT:p.net_profit,PARENTNETPROFITTZ:p.net_profit_yoy,
    KCFJCXSYJLR:p.deduct_profit,KCFJCXSYJLRTZ:p.deduct_profit_yoy,XSMLL:p.gross_margin,XSJLL:p.net_margin,
    ROEJQ:p.roe,ROEKCJQ:p.roe_deduct,EPSJB:p.eps,BPS:p.bps,ZCFZL:p.debt_ratio,CHZZTS:p.inventory_days,YSZKZZTS:p.receivable_days,
    JYXJLYYSR:pct(p.ocf_to_revenue)}));
  const seg=f&&f.segments;
  const one=a=>(a||[]).map(i=>({name:i.name,income:i.revenue,share:pct(i.share)||0,gm:pct(i.gross_margin)||0,yoy:pct(i.revenue_yoy)}));
  const mix=seg?{label:seg.report||seg.period_end||'',product:one(seg.by_product),region:one(seg.by_region)}:null;
  const lifts=((f&&f.unlocks)||[]).map(u=>({FREE_DATE:u.date,CURRENT_FREE_SHARES:u.shares==null?null:u.shares/1e4,TOTAL_RATIO:pct(u.ratio_of_total),
    FREE_SHARES_TYPE:u.type||'',BATCH_HOLDER_NUM:u.holders}));
  return {rows,mix,lifts};
}

export function buildMix(rows){
  const all=(rows||[]).filter(r=>r&&r.ITEM_NAME&&!/补充/.test(r.ITEM_NAME));
  const fy=[...new Set(all.filter(r=>/年报/.test(r.REPORT_NAME||'')).map(r=>String(r.REPORT_DATE).slice(0,10)))].sort().reverse();
  const pick=fy[0]||[...new Set(all.map(r=>String(r.REPORT_DATE).slice(0,10)))].sort().reverse()[0];
  if(!pick)return {label:'',product:[],region:[]};
  const prevDate=(+pick.slice(0,4)-1)+pick.slice(4);
  const one=(type)=>all.filter(r=>String(r.REPORT_DATE).slice(0,10)===pick&&String(r.MAINOP_TYPE)===type&&r.ITEM_NAME!=='其他')
    .map(r=>{
      const prev=all.find(p=>String(p.REPORT_DATE).slice(0,10)===prevDate&&String(p.MAINOP_TYPE)===type&&p.ITEM_NAME===r.ITEM_NAME);
      const inc=num(r.MAIN_BUSINESS_INCOME), pinc=prev?num(prev.MAIN_BUSINESS_INCOME):null;
      return {name:r.ITEM_NAME,income:inc,share:num(r.MBI_RATIO)||0,gm:num(r.GROSS_RPOFIT_RATIO)||0,yoy:pinc>0&&inc!=null?inc/pinc-1:null};
    }).sort((a,b)=>b.share-a.share).slice(0,5);
  const lab=(all.find(r=>String(r.REPORT_DATE).slice(0,10)===pick)||{}).REPORT_NAME||pick;
  return {label:lab,product:one('2'),region:one('3')};
}

/* ---------------- 异常检测：报告的价值点，强制进入论点输入 ---------------- */
export function detectAnomalies({ps,qs,L,lastFy,prevFy,facts,lockups,today}){
  const out=[];
  const A=(key,level,title,detail,keys)=>out.push({key,level,title,detail,facts:keys||[]});
  /* 1. 单季倒推为负（累计为正时尤其隐蔽） */
  for(const x of qs.slice(-6)){
    if(x.derived&&x.np!=null&&x.np<0){
      A('neg_q_'+x.label,'high',x.label+' 单季归母净利为负',
        x.label+' 单季归母净利 '+yi(x.np)+' 亿元（由累计数相减得出），同期单季扣非 '+(x.kf!=null?yi(x.kf)+' 亿元':'未知')+'，需解释是否为一次性项目',[]);
    }
  }
  /* 2. 归母与扣非背离：方向相反或差距 >30% */
  const div=(p,tag)=>{
    if(!p||p.np==null||p.kf==null)return;
    const gap=Math.abs(p.np-p.kf)/Math.max(Math.abs(p.kf),Math.abs(p.np),1);
    if(p.npYoy!=null&&p.kfYoy!=null&&Math.sign(p.npYoy)!==Math.sign(p.kfYoy)&&Math.abs(p.npYoy-p.kfYoy)>30){
      A('yoy_split_'+tag,'high',p.label+' 归母净利与扣非净利增速方向相反',
        p.label+' 归母净利同比 '+r1(p.npYoy)+'%，扣非同比 '+r1(p.kfYoy)+'%——利润增速由非经常性损益（或其基数）驱动，不能当作主业改善',
        [tag==='l'?'np_latest_yoy':'','kf_latest_yoy'].filter(Boolean));
    }else if(gap>0.3){
      A('np_kf_gap_'+tag,'mid',p.label+' 非经常性损益占比高',
        p.label+' 归母 '+yi(p.np)+' 亿元 vs 扣非 '+yi(p.kf)+' 亿元，差额 '+yi(p.np-p.kf)+' 亿元',[]);
    }
  };
  div(L,'l'); if(lastFy&&lastFy!==L)div(lastFy,'fy');
  /* 3. 规模扩张但净利率下降（与「规模效应」叙事冲突） */
  if(lastFy&&prevFy&&lastFy.revYoy>30&&lastFy.nm!=null&&prevFy.nm!=null&&lastFy.nm<prevFy.nm-2){
    A('nm_down','mid','营收高增但净利率下降',
      lastFy.label+' 营收同比 '+r1(lastFy.revYoy)+'%，净利率由 '+r1(prevFy.nm)+'% 降至 '+r1(lastFy.nm)+'%——不能直接下「规模效应显现」的结论',['rev_fy_yoy','nm_fy','nm_prev_fy']);
  }
  /* 4. 毛利率同比下滑 */
  if(L&&L.gmYoyPt!=null&&L.gmYoyPt<-3){
    A('gm_down','mid',L.label+' 毛利率同比下滑','毛利率 '+r1(L.gm)+'%，同比 '+r1(L.gmYoyPt)+' 个百分点（价格竞争 / 产品结构 / 成本）',['gm_latest','gm_latest_yoy_pt']);
  }
  /* 5. 现金流背离 */
  for(const p of [L,lastFy]){
    if(p&&p.ocf!=null&&p.np>0&&p.ocf/p.np<0.7){
      A('ocf_'+p.label,'mid',p.label+' 经营现金流弱于利润','经营现金流 / 归母净利 = '+r2(p.ocf/p.np)+' 倍（<0.7）',[]);
      break;
    }
  }
  /* 6. 估值相对可比：在 addComps 里判（可比由调研阶段确定） */
  /* 7. 12 个月内大额解禁 */
  const in12=(lockups||[]).filter(x=>x.ratio>=5&&monthsBetween(today,x.date)<=12);
  for(const x of in12){
    A('lift_'+x.date,'high',x.date+' 解禁 '+r1(x.ratio)+'% 总股本',
      '类型：'+x.type+'；涉及股东 '+(x.holders||'?')+' 家'+(facts.float_ratio?'；当前流通股仅占 '+facts.float_ratio.value+'%':''),[]);
  }
  /* 8. 低流通盘 */
  if(facts.float_ratio&&facts.float_ratio.value<15){
    A('low_float','mid','流通盘极小','流通股仅占总股本 '+facts.float_ratio.value+'%——价格发现不充分、波动放大，市值口径需谨慎使用',['float_ratio']);
  }
  return out;
}
function monthsBetween(a,b){
  const pa=String(a).split('-').map(Number), pb=String(b).split('-').map(Number);
  if(pa.length<2||pb.length<2)return 999;
  return (pb[0]-pa[0])*12+(pb[1]-pa[1]);
}

/* ---------------- 事实 → 文本 ---------------- */
export function fmtFact(f){
  if(!f)return '?';
  const v=f.value;
  const s=typeof v==='number'?(Math.abs(v)>=1000?v.toLocaleString('en-US',{maximumFractionDigits:1}):String(v)):String(v);
  const u=f.unit==='%'?'%':f.unit==='pct'?' 个百分点':f.unit?' '+f.unit:'';
  return s+u;
}
/* 给 LLM 的紧凑事实清单：key | 名称 | 数值 | 期间 | 口径 */
export function factLines(fs){
  return fs.order.map(k=>{ const f=fs.facts[k]; return k+' | '+f.label+' | '+fmtFact(f)+' | '+f.period+(f.basis?' | '+f.basis:''); }).join('\n');
}
/* {{key}} → 数值（附期间）；未知 key 原样保留供校验报错 */
export function fillFacts(text,fs,opt){
  const withPeriod=!opt||opt.period!==false;
  const neg=k=>{ const f=fs.facts[k]; return !!f&&typeof f.value==='number'&&f.value<0; };
  /* 模型常见写法的机械修正（2026-10-03 宁德研报实例）：
     「-{{x}}」且 x 本身为负 → 去掉多余负号（不出现「--36.7%」）；
     「下滑 {{x}}」且 x 为负 → 取绝对值（不出现「下滑 -4.4 个百分点」） */
  const t0=String(text||'')
    .replace(/[-−]\s*\{\{\s*([a-z0-9_]+)\s*\}\}/gi,(m,k)=>neg(k)?'{{'+k+'}}':m)
    .replace(/(下滑|下降|减少|回落|下跌|降低|萎缩|收窄|回撤|折价|下行|跌)(\s*)\{\{\s*([a-z0-9_]+)\s*\}\}/g,(m,w,sp,k)=>neg(k)?w+sp+'{{'+k+'|abs}}':m);
  /* 值已带单位：紧跟的单位词一律吞掉——同义的是重复（「53.1 倍（东财行业）倍」），不同的是用错（「1.39 倍 亿元」，校验阶段已送修） */
  return t0.replace(/\{\{\s*([a-z0-9_]+)(\|abs)?\s*\}\}(\s*(?:个百分点|亿元|亿股|亿|倍|%|元|天|年|pct))?/gi,(m,k,abs)=>{
    const f=fs.facts[k]; if(!f)return m.replace(/\|abs/,'');
    const g=abs&&typeof f.value==='number'?{...f,value:Math.abs(f.value)}:f;
    if(opt&&opt.label)return fmtFact(g)+'〔'+f.label+(f.period?'·'+f.period:'')+'〕'; /* 审稿用：带上数字的含义，便于发现「收入占比写成市占率」这类错配 */
    return fmtFact(g)+(withPeriod&&f.period&&!/^\d{4}-\d{2}-\d{2}$/.test(f.period)?'（'+f.period+'）':'');
  });
}

/* ---------------- 情景估值（LLM 只给假设，代码算） ----------------
   s = {prob, rev_cagr(%), net_margin(%), pe(倍)}；以最近年报营收为基期，推 3 年到 T=基期+3，
   在 T−1 年末按 T 年利润 × PE 估值，再以 r 折现到今天 */
export function valueScenarios(scn,fs,{r=0.10}={}){
  const out={}, errs=[];
  const fy=fs.periods.find(p=>p.n===4);
  const shares=fs.meta.shares, price=fs.meta.price;
  if(!fy||!fy.rev||!shares)return {out,errs:['缺少年报营收或总股本，无法计算情景估值'],weighted:null};
  const T=fy.y+3;
  const asOf=new Date((fs.meta.asOf||'').slice(0,10)+'T00:00:00Z');
  const valAt=new Date(Date.UTC(T-1,11,31));
  const yrs=isNaN(asOf)?1.25:Math.max(0,(valAt-asOf)/(365.25*864e5));
  let psum=0;
  for(const k of ['bear','base','bull']){
    const s=scn&&scn[k]; if(!s){ errs.push('缺少 '+k+' 情景'); continue; }
    const g=num(s.rev_cagr), m=num(s.net_margin), pe=num(s.pe), p=num(s.prob);
    if(g==null||m==null||pe==null||p==null){ errs.push(k+' 情景参数不完整'); continue; }
    if(g<-60||g>200)errs.push(k+' 营收复合增速 '+g+'% 超出合理范围');
    if(m<-50||m>60)errs.push(k+' 净利率 '+m+'% 超出合理范围');
    if(pe<3||pe>200)errs.push(k+' PE '+pe+' 倍超出合理范围');
    const rev=fy.rev*Math.pow(1+g/100,3), np=rev*m/100, capT=np*pe, capNow=capT/Math.pow(1+r,yrs);
    out[k]={...s,prob:p,T,rev,np,capNow,perShare:capNow/shares,upside:price?capNow/shares/price-1:null};
    psum+=p;
  }
  if(Object.keys(out).length===3){
    if(Math.abs(psum-100)>1)errs.push('三情景概率之和为 '+psum+'%，应为 100%');
    if(!(out.bear.perShare<=out.base.perShare&&out.base.perShare<=out.bull.perShare))errs.push('情景估值未按 熊 ≤ 基 ≤ 牛 排列');
  }
  let weighted=null;
  if(Object.keys(out).length===3&&psum>0){
    const ps=(out.bear.prob*out.bear.perShare+out.base.prob*out.base.perShare+out.bull.prob*out.bull.perShare)/psum;
    weighted={perShare:ps,upside:price?ps/price-1:null};
  }
  return {out,errs,weighted,T,discountYears:yrs,r};
}

/* ---------------- 文稿校验 ----------------
   1) 禁投资建议用语（评级 / 目标价 / 买卖指令）——证券投资咨询需牌照
   2) {{key}} 必须存在
   3) 手写的带单位数字（亿/%/倍/元）必须能在事实表里找到（容差 2%），否则视为未核验数字 */
export const BANNED=/(给予|维持|首次覆盖|上调至|下调至)[^，。；\n]{0,6}(买入|增持|推荐|中性|减持|卖出|跑赢|跑输)(评级)?|目标价|强烈推荐|建议(买入|卖出|持有|加仓|减仓|关注买点)|逢低(布局|买入|吸纳)|抄底|满仓|清仓|重仓|(上行|下行|上涨|下跌)空间|空间巨大|有望翻倍|翻倍空间/g;
export function validateText(text,fs,extraNums,opt){
  const issues=[];
  const t=String(text||'');
  for(const m of t.matchAll(BANNED))issues.push({type:'banned',text:m[0]});
  for(const m of t.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi))if(!fs.facts[m[1]])issues.push({type:'unknown_key',text:m[1]});
  for(const m of t.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}\s*(个百分点|亿元|亿股|亿|倍|%|元|天)/g)){
    const f=fs.facts[m[1]]; if(!f||!f.unit)continue;
    const u=f.unit==='pct'?'个百分点':f.unit;
    if(!(u.startsWith(m[2])||u.endsWith(m[2])))issues.push({type:'unit_mismatch',text:'{{'+m[1]+'}} 的单位是「'+u+'」，后面却写了「'+m[2]+'」'});
  }
  for(const c of claimConflicts(t,fs))issues.push({type:'claim_conflict',text:c});
  if(opt&&opt.skipNumbers)return issues;
  const plain=t.replace(/\{\{[^}]*\}\}/g,'');
  const known=Object.values(fs.facts).map(f=>typeof f.value==='number'?f.value:null).filter(v=>v!=null).concat(extraNums||[]);
  for(const m of plain.matchAll(/(-?\d+(?:\.\d+)?)\s*(亿元|亿|%|个百分点|倍|元)/g)){
    const v=+m[1];
    if(!isFinite(v)||(Math.abs(v)<=5&&m[2]!=='亿'&&m[2]!=='亿元'))continue; /* 小整数（如「3 倍」「5%」阈值表述）不强校验 */
    const hit=known.some(k=>Math.abs(k-v)<=Math.max(Math.abs(k)*0.02,0.051));
    if(!hit)issues.push({type:'unverified_number',text:m[0]});
  }
  return issues;
}
/* 估值方向判断 vs 事实：「低于 / 折价 / 便宜 … 行业」或「高于 / 溢价 … 行业」逐句核对 PE、PS 与行业中值
   （2026-10-03 宁德研报：PS 2.6 倍 > 行业 2.2 倍，正文却写「PE、PS、PB 均低于行业」） */
const CMP=[{name:'PE',re:/\bP\/?E\b|市盈率|\{\{\s*pe_ttm(_kf)?\s*\}\}/i,keys:['pe_ttm_kf','pe_ttm'],ind:'comp_pe_med'},
           {name:'PS',re:/\bP\/?S\b|市销率|\{\{\s*ps_ttm\s*\}\}/i,keys:['ps_ttm'],ind:'comp_ps_med'}];
export function claimConflicts(text,fs){
  const out=[];
  const t0=String(text||'');
  /* 数字含义错配：收入占比（mix_*_share）被说成市占率 / 份额 */
  for(const m of t0.matchAll(/(市占率|市场份额|全球份额|国内份额|份额)[^，。；{]{0,8}\{\{\s*(mix_[a-z0-9]+_share)\s*\}\}/g))
    out.push('{{'+m[2]+'}} 是「'+((fs.facts[m[2]]||{}).label||'收入占比')+'」，不是市占率 / 份额');
  /* 业务「拖累 / 拉低」毛利，但该业务毛利率高于公司整体 */
  const gmAll=(fs.facts.gm_fy||fs.facts.gm_latest||{}).value;
  if(gmAll!=null&&/拖累|拉低|压低/.test(t0)){
    for(const p of (fs.mix&&fs.mix.product)||[]){
      if(p.name&&t0.includes(p.name.slice(0,4))&&p.gm*100>gmAll+1)
        out.push(p.name+' 毛利率 '+Math.round(p.gm*1000)/10+'% 高于公司整体 '+gmAll+'%，不能说它拖累 / 拉低毛利');
    }
  }
  /* 规则 / 内部用语漏进正文 */
  const leak=t0.replace(/\{\{\s*[a-z0-9_]+\s*\}\}/gi,'').match(/【[^】]{1,10}】|事实表|\bcomp_[a-z_]+|\bext_\d+|提示词|playbook/i); /* 先去掉合法的 {{key}} 再查 */
  if(leak)out.push('内部用语「'+leak[0]+'」不应出现在正文');
  for(const s of String(text||'').split(/[。；;\n]/)){
    if(!/行业|可比|同行|同业/.test(s))continue;
    const low=/低于|折价|便宜|更低/.test(s), high=/高于|溢价|更贵|更高/.test(s);
    if(low===high)continue;
    for(const c of CMP){
      if(!c.re.test(s))continue;
      const k=c.keys.find(x=>fs.facts[x]), v=k&&fs.facts[k].value, ind=fs.facts[c.ind]&&fs.facts[c.ind].value;
      if(!(v>0)||!(ind>0))continue;
      if(low&&v>ind*1.02)out.push(c.name+' 实际 '+v+' 倍，高于可比中位数 '+ind+' 倍，不能写成低于 / 折价');
      if(high&&v<ind*0.98)out.push(c.name+' 实际 '+v+' 倍，低于可比中位数 '+ind+' 倍，不能写成高于 / 溢价');
    }
  }
  return out;
}
/* 修订后仍残留时的机械兜底：换成中性措辞，绝不在正文里留「已移除」之类标记（曾出现在 PPT 页标题里） */
const SCRUB=[[/(给予|维持|首次覆盖|上调至|下调至)[^，。；\n]{0,6}(买入|增持|推荐|中性|减持|卖出|跑赢|跑输)(评级)?/g,''],[/目标价/g,'情景估值'],
  [/(上行|上涨)空间/g,'差距'],[/(下行|下跌)空间/g,'回撤幅度'],[/空间巨大|有望翻倍|翻倍空间/g,'弹性较大'],[/强烈推荐/g,''],
  [/建议(买入|卖出|持有|加仓|减仓|关注买点)/g,'值得跟踪'],[/逢低(布局|买入|吸纳)/g,'跟踪'],[/抄底|满仓|清仓|重仓/g,'']];
export function scrubBanned(text){
  let t=String(text||''); for(const [re,to] of SCRUB)t=t.replace(re,to);
  return t.replace(/\s{2,}/g,' ').replace(/[，,]\s*[，,]/g,'，').trim();
}

/* 证据分级：A 公告/财报 > B 订单/经营数据 > C 媒体报道 > D 会见/表态/行业泛新闻（D 不得作为论点支撑） */
// A model-only ticker is a lead, not evidence for a holding. Leave old remote feeds compatible.
export function yushangResearchNews(yushangRows,yushangCode,yushangCompact){
  const yushangOut=[];
  for(const yushangRow of yushangRows||[]){
    const yushangItem=yushangCompact(yushangRow);
    const yushangCodes=yushangRow.verified_tickers??yushangRow.source_tickers??yushangItem.tickers;
    if((yushangRow.annotation_source==='collector_ai'||Array.isArray(yushangRow.verified_tickers)||Array.isArray(yushangRow.source_tickers))&&
       (!Array.isArray(yushangCodes)||!yushangCodes.includes(yushangCode)))continue;
    if(yushangRow.classification_status==='non_finance')continue;
    const yushangTags=[yushangRow.event_type,...(Array.isArray(yushangRow.taxonomy_codes)?yushangRow.taxonomy_codes:[])]
      .filter(v=>typeof v==='string'&&/^(?:event|sector|topic|theme)\.[a-z_0-9]{1,64}$/.test(v));
    yushangOut.push({kind:'news',title:yushangItem.t,date:String(yushangItem.time||'').slice(0,10),
      imp:yushangItem.imp,id:yushangItem.id,classification:yushangTags.slice(0,8),
      certainty:yushangRow.ai_annotation?.certainty||'',relevance:yushangRow.finance_relevance??null});
  }
  return yushangOut;
}
export function gradeEvidence(item){
  if(item.kind==='ann')return 'A';
  if(['rumor','unconfirmed','speculative'].includes(item.certainty))return 'D';
  const t=String(item.title||'');
  if(/会见|座谈|调研|考察|参观|表示|回应|称|发言|采访|论坛|大会|亮相|出席|热议|网友|传闻|辟谣/.test(t))return 'D';
  if(/框架协议|战略合作|合作意向|备忘录/.test(t))return 'C'; /* 无金额、非订单：不能当经营数据 */
  if(/订单|中标|合同|签约|交付|出货|销量|营收|产能|投产|量产|发布.*(售价|定价)|价格|募投|回购|减持|增持|解禁/.test(t))return 'B';
  return 'C';
}

/* ---------------- 可比公司 / 网页来源（调研阶段：AI 判断挑选，代码核实取数与计算） ---------------- */
/* 可比公司指标：与本公司同一套口径（同一个财务数据源 + 同一个 TTM 算法）。rows = 东财主要指标原始行；capYi = 总市值（亿） */
export function compMetrics(rows,capYi){
  const ps=parsePeriods(rows||[]); if(!ps.length||!(capYi>0))return {};
  const cap=capYi*1e8, L=ps[0], fy=ps.find(p=>p.n===4);
  const tR=ttm(ps,'rev'), tN=ttm(ps,'np'), tK=ttm(ps,'kf');
  const npT=tN&&tN.value, kfT=tK&&tK.value;
  return {pe:npT>0?r1(cap/npT):null, pe_kf:kfT>0?r1(cap/kfT):null, ps:tR&&tR.value>0?r1(cap/tR.value):null,
    rev_ttm:tR?yi(tR.value):null, rev_yoy:r1(L.revYoy), gm:r1(L.gm), roe:fy?r2(fy.roe):null, period:L.label, loss:npT!=null&&npT<=0};
}
/* 可比入表：只收代码核实过的公司；「核心」可比算中位数（PE 剔除亏损 / 负值），「参考」只展示 */
export function addComps(fs,comps){
  fs.comps=(comps||[]).filter(c=>c&&c.verified);
  const core=fs.comps.filter(c=>c.role!=='参考');
  const add=(key,label,value,unit,basis)=>{ if(value==null||!isFinite(value))return; fs.facts[key]={key,label,value,unit,period:'可比 '+core.length+' 家',basis,source:'计算',formula:''}; fs.order.push(key); };
  const peMed=median(core.map(c=>c.pe).filter(v=>v>0)), psMed=median(core.map(c=>c.ps).filter(v=>v>0));
  add('comp_pe_med','可比公司 PE（TTM）中位数',peMed!=null?r1(peMed):null,'倍','剔除亏损');
  add('comp_ps_med','可比公司 PS（TTM）中位数',psMed!=null?r1(psMed):null,'倍','');
  const pe=fs.facts.pe_ttm_kf||fs.facts.pe_ttm, ps=fs.facts.ps_ttm;
  if(pe&&peMed)add('pe_vs_comp','PE 相对可比中位数',r2(pe.value/peMed),'倍','');
  if(ps&&psMed)add('ps_vs_comp','PS 相对可比中位数',r2(ps.value/psMed),'倍','');
  const grow=median(core.map(c=>c.rev_yoy)), gmMed=median(core.map(c=>c.gm));
  add('comp_rev_yoy_med','可比公司营收同比中位数',grow!=null?r1(grow):null,'%','最新报告期');
  add('comp_gm_med','可比公司毛利率中位数',gmMed!=null?r1(gmMed):null,'%','最新报告期');
  if(pe&&peMed&&pe.value>peMed*3)
    fs.anomalies.push({key:'val_extreme',level:'mid',title:'估值显著高于可比公司',detail:pe.label+' '+pe.value+' 倍，可比公司中位数 '+r1(peMed)+' 倍（'+core.map(c=>c.name).join('、')+'）',facts:[pe.key,'comp_pe_med']});
  return fs;
}

/* 来源分级（按域名）：A 交易所 / 监管 / 法定披露；B 主流财经媒体；C 其他媒体与机构网站；D 论坛 / 自媒体（不得作论点支撑） */
const SRC_A=['sse.com.cn','szse.cn','bse.cn','cninfo.com.cn','csrc.gov.cn','hkexnews.hk','hkex.com.hk','sec.gov','gov.cn','pbc.gov.cn','stats.gov.cn'];
const SRC_B=['cls.cn','stcn.com','cs.com.cn','cnstock.com','yicai.com','caixin.com','21jingji.com','eeo.com.cn','jiemian.com','nbd.com.cn','xinhuanet.com','people.com.cn',
  'reuters.com','bloomberg.com','ft.com','wsj.com','cnbc.com','nikkei.com','36kr.com','thepaper.cn','eastmoney.com','sina.com.cn','10jqka.com.cn','caijing.com.cn'];
const SRC_D=['xueqiu.com','guba.eastmoney.com','zhihu.com','weibo.com','baijiahao.baidu.com','toutiao.com','sohu.com','163.com/dy','bilibili.com','douyin.com','tieba.baidu.com','mp.weixin.qq.com','csdn.net','baike.baidu.com','baike.sogou.com','wiki.mbalib.com','aiqicha.baidu.com','tianyancha.com','qcc.com'];  /* 百科 / 企业信息聚合可被任意编辑或二手转载，同按 D 级 */
export function gradeSource(url){
  let h='', path='';
  try{ const u=new URL(String(url)); h=u.hostname.toLowerCase().replace(/^www\./,''); path=u.pathname; }catch(e){ return 'C'; }
  const hit=list=>list.some(d=>{ const [dh,dp]=d.split('/'); return (h===dh||h.endsWith('.'+dh))&&(!dp||path.startsWith('/'+dp)); });
  if(hit(SRC_D))return 'D';
  if(hit(SRC_A))return 'A';
  if(hit(SRC_B))return 'B';
  return 'C';
}

/* 网页来的数字入事实表：ext_n（带来源编号），论点可 {{ext_n}} 引用；无来源或来源不存在的丢弃 */
export function addExtFacts(fs,notes){
  const srcIds=new Set((fs.sources||[]).map(s=>s.id));
  let n=0;
  for(const x of notes||[]){
    const v=num(x&&x.value); const sids=((x&&x.sources)||[]).filter(id=>srcIds.has(id));
    if(v==null||!sids.length||!x.claim)continue;
    const key='ext_'+(++n);
    fs.facts[key]={key,label:String(x.claim).slice(0,40),value:v,unit:String(x.unit||''),period:String(x.period||''),basis:'外部来源 '+sids.join('、'),source:sids.join(','),formula:''};
    fs.order.push(key);
  }
  return n;
}

/* 无出处的事实性说法：客户 / 份额 / 排名 / 装机 / 订单 / 产能 / 合作 / 股东行为 等，句子里既无 {{key}} 也无 [Wn] / [En]。
   假设句（如果 / 若 / 假设 / 一旦）不算事实陈述。返回需要出处的句子 */
const CLAIM_RE=/客户|市占率|份额|排名|第[一二三]|龙头|装机|出货|订单|产能|合作|签约|供应商|连续\S{0,3}年|增持|减持|回购|机构持仓|股权激励|发债|债券/;
export function unsourcedClaims(text){
  const out=[];
  for(const s of String(text||'').split(/(?<=[。；;！!？?])/)){
    const t=s.trim(); if(!t||!CLAIM_RE.test(t))continue;
    if(/^(如果|若|假设|一旦|倘若)/.test(t))continue;
    if(/\{\{\s*[a-z0-9_]+\s*\}\}|\[W\d+\]|\[E\d+\]/.test(t))continue;
    out.push(t.slice(0,60));
  }
  return out;
}
/* 引用检查：[Wn] 必须在来源登记表里；用 D 级来源支撑论点的标出来 */
export function citeIssues(text,fs,opt){
  const map=new Map((fs.sources||[]).map(s=>[s.id,s]));
  const out=[];
  for(const m of String(text||'').matchAll(/\[(W\d+)\]/g)){
    const s=map.get(m[1]);
    if(!s)out.push({type:'unknown_source',text:m[1]});
    else if(opt&&opt.pillar&&s.grade==='D')out.push({type:'weak_source',text:m[1]+'（'+s.site+'）是论坛 / 自媒体，不能支撑论点'});
  }
  return out;
}

/* ---------------- 图表 spec（对话 ```chart 围栏与 PPT 共用的数据形态） ---------------- */
export function chartSpecs(fs){
  const specs={};
  const qs=fs.quarters.filter(x=>x.rev!=null).slice(-8);
  if(qs.length>=2)specs.quarterly={type:'combo',title:'单季营收与利润（亿元）',x:qs.map(x=>x.label),
    series:[{name:'营收',data:qs.map(x=>yi(x.rev)),kind:'bar'},{name:'归母净利',data:qs.map(x=>yi(x.np)),kind:'line'},{name:'扣非净利',data:qs.map(x=>yi(x.kf)),kind:'line'}],unit:'亿元'};
  const fys=fs.periods.filter(p=>p.n===4).slice(0,4).reverse();
  const L=fs.periods[0];
  const mp=fys.concat(L&&L.n!==4?[L]:[]);
  if(mp.length>=2)specs.margins={type:'line',title:'毛利率 / 净利率（%）',x:mp.map(p=>p.label),
    series:[{name:'毛利率',data:mp.map(p=>r1(p.gm))},{name:'净利率',data:mp.map(p=>r1(p.nm))}],unit:'%'};
  if(fys.length>=2)specs.annual={type:'combo',title:'年度营收与利润（亿元）',x:fys.map(p=>p.label),
    series:[{name:'营收',data:fys.map(p=>yi(p.rev)),kind:'bar'},{name:'归母净利',data:fys.map(p=>yi(p.np)),kind:'line'},{name:'扣非净利',data:fys.map(p=>yi(p.kf)),kind:'line'}],unit:'亿元'};
  if(fs.mix.product.length)specs.mix={type:'bar',title:'收入构成 · '+fs.mix.label+'（亿元）',x:fs.mix.product.map(m=>m.name),
    series:[{name:'收入',data:fs.mix.product.map(m=>yi(m.income))}],unit:'亿元'};
  /* 可比估值图：优先 PS（亏损公司也有），A 股可比才有 PS；境外参考只有 PE */
  const core=(fs.comps||[]).filter(c=>c.role!=='参考');
  const psRows=[{name:fs.meta.name,v:fs.facts.ps_ttm&&fs.facts.ps_ttm.value}].concat(core.filter(c=>c.ps>0).map(c=>({name:c.name,v:r1(c.ps)})));
  const peRows=[{name:fs.meta.name,v:(fs.facts.pe_ttm_kf||fs.facts.pe_ttm||{}).value}].concat((fs.comps||[]).filter(c=>c.pe>0).map(c=>({name:c.name,v:r1(c.pe)})));
  const pick=psRows.filter(r=>r.v>0).length>=3?['PS',psRows,'comp_ps_med']:['PE',peRows,'comp_pe_med'];
  const rows=pick[1].filter(r=>r.v>0).slice(0,8);
  if(rows.length>=3){
    if(fs.facts[pick[2]])rows.push({name:'可比中位数',v:fs.facts[pick[2]].value});
    specs.peers={type:'hbar',title:pick[0]+'（TTM）对比（倍）',x:rows.map(r=>r.name),series:[{name:pick[0]+' TTM',data:rows.map(r=>r.v)}],highlight:0,unit:'倍'};
  }
  if(fs.kline.length>=5)specs.price={type:'line',title:'收盘价（元）',x:fs.kline.map(b=>b.d.slice(2)),series:[{name:'收盘',data:fs.kline.map(b=>b.c)}],unit:'元',area:true};
  if(fs.lockups.length)specs.lockup={type:'bar',title:'未来解禁（占总股本 %）',x:fs.lockups.map(l=>l.date),series:[{name:'占总股本',data:fs.lockups.map(l=>r1(l.ratio))}],unit:'%'};
  return specs;
}
export function scenarioChart(val,price){
  const ks=['bear','base','bull'].filter(k=>val.out[k]);
  if(!ks.length)return null;
  const nm={bear:'熊',base:'基准',bull:'牛'};
  return {type:'bar',title:'情景估值（元/股，'+(val.T||'')+'E 口径折现）',x:ks.map(k=>nm[k]+' '+val.out[k].prob+'%').concat(['现价']),
    series:[{name:'每股价值',data:ks.map(k=>r1(val.out[k].perShare)).concat([price])}],highlight:ks.length,unit:'元'};
}
