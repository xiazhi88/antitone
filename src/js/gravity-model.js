/* ================= 引力场 MY GRAVITY · 数据模型（纯函数，无 DOM / 无 three） =================
   移植自 prototypes/gravity/model.js，去掉「为 20 只股票手写的 PROFILE」，改为可泛化的两张表：
     1. 东财行业 industry_em（「一级-二级-三级」，/v1/company-profile）→ 10 板块（与 app.js SECT_ANG 同语义）
     2. 行业 → 传导关键词（按行业维护，不按个股）：kw 专属词（传导权重 1），gen 泛词（再 ×0.35 且要求节点方向非 0），nx 排除词
   命中规则（去误报）：
     直接：tk 含代码 且（标题/摘要/实体含公司名或简称，或该条 tk ≤3）；tk 多于 3 且未点名 = 多票汇总稿，降权 ×0.35；
           歧义简称（苹果/黄金/光明…）须同句出现金融语境词，出现反语境（苹果期货 / 黄金周…）即使 tk 标了也不算；
           无 tk 时标题点名也算直接命中。
     传导：该条传导链 ch[].n 命中行业关键词（专属优先，泛词兜底）。
   指标：强度 = Σimp·w(直接) + 0.35×Σimp·w(传导)；净情绪 imp 加权（直接 1、传导 0.5，去重键 id|code）；
         最大暴露 = argmax(强度×仓位权重)；潮汐 = 各板块仓位权重的方向向量。
   scripts/test-pure.mjs 直接 import 本文件做单测。 */

export const SECT_ANG={'科技':0,'金融':36,'医药':72,'消费':108,'新能源':144,'军工':180,'地产':216,'制造':252,'能源':288,'宏观':324};
export const MAXP=28, MAXS=24, MAXM=90;   /* 行星 / 卫星（自选外轨）/ 同时在飞的陨石 上限 */
export const CHAIN_W=0.35, GEN_W=0.35, ROUNDUP_W=0.35;
const GEN_KIND=/^(sector_index|commodity|sector|industry)$/;   /* 泛词只认板块 / 商品级节点（个股、风险事件、汇率节点上的泛词不算） */

/* ─────────── 1. 行业表：东财行业 → 板块 + 传导关键词（按行业维护） */
const CONS_GEN=/大消费|消费板块|内需|消费复苏|消费升级|促消费|消费券|假期消费|节假日消费|社零|社会消费品|消费需求|消费市场/;
const CONS_NX=/消费电子|汽车消费|消费信贷|消费金融|美国|美股|欧洲|欧元区|日本|韩国|英国|海外|全球/;   /* 海外消费节点不传导到 A股消费股 */
const AI_GEN=/人工智能|(?<![A-Za-z])AI(?![A-Za-z])|大模型|算力|数字经济/;
/* re 对整条行业路径匹配，顺序 = 优先级（越具体越靠前） */
export const IND_RULES=[
  {key:'liquor', re:/白酒|啤酒|葡萄酒|黄酒|酒类/, sec:'消费', kw:/白酒|酒类|酒企|烈酒|酱香|浓香|名酒|高端酒|批价|高端消费|食品饮料|必选消费/, gen:CONS_GEN, nx:CONS_NX},
  {key:'food',   re:/食品|饮料|乳|调味|饮品|肉制品/, sec:'消费', kw:/食品|饮料|乳制品|乳业|奶粉|调味品|零食|预制菜|饮品|必选消费/, gen:CONS_GEN, nx:CONS_NX},
  {key:'appl',   re:/家电|家用电器|白色家电|厨电|小家电/, sec:'消费', kw:/家电|空调|冰箱|洗衣机|厨电|以旧换新/, gen:CONS_GEN, nx:/消费电子/},
  {key:'pharma', re:/医药|生物|医疗|制药|中药|疫苗|器械/, sec:'医药', kw:/医药|创新药|生物医药|CXO|药品|集采|医保|医疗器械|中药|疫苗|临床|药监|FDA|GLP-?1|减重药/, gen:/医疗|健康|老龄/},
  {key:'robot',  re:/机器人/, sec:'科技', kw:/机器人|人形|具身|机器狗|四足|灵巧手|减速器|伺服/, gen:/智能制造|物理AI|实体人工智能/},
  {key:'semi',   re:/半导体|集成电路|芯片|分立器件|元件|光学光电|面板/, sec:'科技', kw:/半导体|芯片|晶圆|光刻|存储|封测|集成电路|先进制程|HBM|DRAM|NAND|国产替代/, gen:AI_GEN},
  {key:'server', re:/计算机硬件|计算机设备|服务器|专用计算机|数据中心/, sec:'科技', kw:/服务器|数据中心|智算|超算|算力中心|液冷|AI服务器|国产算力|信创/, gen:AI_GEN},
  {key:'soft',   re:/软件|IT服务|计算机应用|互联网|信息服务|云服务/, sec:'科技', kw:/软件|AI应用|人工智能应用|信创|SaaS|云计算|智能体|数据要素|国产化/, gen:/人工智能|大模型/},
  {key:'telecom',re:/通信/, sec:'科技', kw:/光纤|光缆|光通信|光模块|海缆|5G|6G|通信设备|运营商|卫星通信|CPO|交换机/, gen:/算力|数据中心|数字经济/},
  {key:'ce',     re:/消费电子|电子/, sec:'科技', kw:/消费电子|智能手机|手机|iPhone|可穿戴|AI眼镜|XR|果链|PC/, gen:/AI终端|人工智能/},
  {key:'media',  re:/传媒|游戏|影视|广告|出版|文化/, sec:'科技', kw:/游戏|版号|影视|票房|短剧|广告|出版/, gen:/AI应用|人工智能/},
  {key:'battery',re:/电池|储能|电源设备|锂/, sec:'新能源', kw:/锂电|动力电池|储能|碳酸锂|电池|固态电池|钠电|电芯|锂矿/, gen:/新能源|电力设备/},
  {key:'pv',     re:/光伏|风电|太阳能|电网|输变电|电力设备|电气设备|电机/, sec:'新能源', kw:/光伏|硅料|硅片|组件|风电|逆变器|电网|特高压|输变电/, gen:/新能源|绿电|电力设备/},
  {key:'auto',   re:/乘用车|整车|新能源车|商用车/, sec:'新能源', kw:/新能源车|新能源汽车|电动车|电动汽车|智驾|自动驾驶|乘用车|汽车销量|车市|车企|以旧换新/, gen:/汽车/},
  {key:'parts',  re:/汽车/, sec:'制造', kw:/汽车零部件|零部件|一体化压铸|轮毂|热管理|线控/, gen:/汽车|新能源车|智驾/},
  {key:'gold',   re:/贵金属|黄金|白银/, sec:'能源', kw:/金价|黄金价格|伦敦金|COMEX黄金|现货黄金|贵金属|金矿|黄金ETF|白银|银价/, gen:/黄金|避险/},
  {key:'metal',  re:/基本金属|工业金属|铜|铝|锌|镍|钴|钼|稀土|小金属/, sec:'能源', kw:/铜价|铜矿|伦铜|沪铜|铝价|电解铝|钴|钼|锌|镍|工业金属|基本金属|稀土/, gen:/有色|大宗商品/},
  {key:'newmat', re:/新材料|金属非金属|合金/, sec:'制造', kw:/高温合金|特种合金|钛合金|新材料|特钢|核电装备|航空材料/, gen:/有色|军工/},
  {key:'steel',  re:/钢铁|特钢|普钢/, sec:'制造', kw:/钢铁|钢价|螺纹钢|铁矿石|粗钢|限产/, gen:/基建|地产链/},
  {key:'bldmat', re:/建材|建筑材料|水泥|玻璃|装修材料/, sec:'制造', kw:/水泥|玻璃|建材|防水|石膏/, gen:/基建|房地产|地产链/},
  {key:'coal',   re:/煤炭|焦炭|焦煤/, sec:'能源', kw:/煤炭|动力煤|焦煤|炼焦煤|煤价|焦炭|电煤|煤矿/, gen:/火电|供暖|电煤/},
  {key:'oil',    re:/石油|石化|油气|油服|炼化|天然气|燃气|化石能源/, sec:'能源', kw:/原油|油价|布伦特|WTI|天然气|LNG|成品油|炼化|OPEC|欧佩克|油气/, gen:/能源价格|能源板块/},
  {key:'chem',   re:/化工|化学|塑料|橡胶|化纤|农化|化肥/, sec:'制造', kw:/化工|化工品|MDI|PTA|纯碱|农药|化肥|氟化工|磷化工|有机硅/, gen:/大宗商品|原油/},
  {key:'env',    re:/环保|再生|固废|危废|水务|节能/, sec:'能源', kw:/再生资源|危废|再生金属|固废|环保|循环经济|回收|垃圾焚烧|污水/, gen:/双碳|碳中和/},
  {key:'power',  re:/电力|发电|热力|供热|公用事业|水电|核电|火电/, sec:'能源', kw:/电价|发电|供热|热力|用电量|水电|核电|火电|供暖|电力板块|电力需求/, gen:/公用事业|电力/},
  {key:'defense',re:/国防|军工|航空装备|航天|船舶|兵器/, sec:'军工', kw:/军工|国防|军费|战机|导弹|航母|卫星|航天|商业航天|大飞机|船舶|军贸|无人机/, gen:/地缘|冲突|低空/},
  {key:'bank',   re:/银行/, sec:'金融', kw:/银行|存款利率|贷款利率|LPR|息差|降准|信贷|社融/, gen:/货币政策|降息|央行/},
  {key:'nonbank',re:/证券|券商|保险|非银|多元金融|信托|期货|金融/, sec:'金融', kw:/券商|证券|保险|资本市场|两融|成交额|IPO|险资|并购重组/, gen:/牛市|降息|央行|证监会/},
  {key:'estate', re:/房地产|地产|物业/, sec:'地产', kw:/楼市|房地产|房价|地产|限购|房贷|保交楼|物业|土拍|商品房/, gen:/城中村|基建|专项债/},
  {key:'constr', re:/建筑|工程|基建|装饰|园林/, sec:'地产', kw:/基建|建筑|专项债|城中村|水利|工程/, gen:/稳增长|投资/},
  {key:'mach',   re:/机械|专用设备|通用设备|工程机械|自动化|仪器|仪表|设备/, sec:'制造', kw:/工程机械|起重|港口机械|海工|专用设备|检测设备|设备更新|机床|自动化|挖掘机/, gen:/制造业|PMI/},
  {key:'trans',  re:/交通运输|航运|港口|物流|航空|机场|铁路|快递|公路|运输/, sec:'制造', kw:/航运|运价|集运|港口|物流|快递|航空|机场|铁路|客运|货运|BDI/, gen:/贸易|出口/},
  {key:'retail', re:/零售|商贸|百货|超市|电商|贸易/, sec:'消费', kw:/零售|电商|超市|百货|免税/, gen:CONS_GEN, nx:CONS_NX},
  {key:'service',re:/旅游|酒店|餐饮|景区|社会服务|休闲|教育/, sec:'消费', kw:/旅游|酒店|餐饮|景区|出行|免税|教育|演唱会/, gen:CONS_GEN, nx:CONS_NX},
  {key:'light',  re:/纺织|服装|服饰|轻工|家居|造纸|包装|美容|化妆|个护|珠宝/, sec:'消费', kw:/纺织|服装|家居|造纸|化妆品|美妆|珠宝|金饰/, gen:CONS_GEN, nx:CONS_NX},
  {key:'agri',   re:/农|林|牧|渔|养殖|种业|饲料|猪/, sec:'消费', kw:/生猪|猪价|养殖|种业|粮食|农产品|饲料|玉米|大豆/, gen:/农业|粮食安全/},
  {key:'misc',   re:/综合/, sec:'宏观', kw:null, gen:null},
];
/* industry_em → {sec, ind（东财末级，展示用）, path, rule}；空/不识别 → null（由新闻多数板块回退） */
export function industryInfo(path){
  path=String(path||'').trim();
  if(!path)return null;
  const segs=path.split('-').filter(Boolean);
  for(const r of IND_RULES)if(r.re.test(path))return {sec:r.sec,ind:segs[segs.length-1]||path,path,rule:r};
  return null;
}

/* ─────────── 2. 名称 → 简称（直接命中用）与歧义语境 */
const CORP_SFX=/(-W|-U|-SW|-WD|-S|-B|－W|（W）|\(W\)|股份有限公司|有限公司|股份|集团|控股)$/i;
const REGION=/^(北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾|内蒙古|广西|西藏|宁夏|新疆|香港|澳门|深圳|广州)/;
/* 去掉地名 / 后缀后若只剩行业泛词，不作简称（「上海机场」≠「机场」） */
const GENERIC=/^(机场|银行|证券|电力|能源|医药|电子|科技|发展|实业|建设|建工|港口|高速|交通|物流|燃气|水务|环境|环保|化工|钢铁|汽车|电气|电器|百货|旅游|传媒|文化|国际|投资|农业|药业|生物|食品|饮料|啤酒|矿业|黄金|有色|煤业|新能|光电|通信|信息|数据|软件|网络|智能|重工|机械|装备|材料|新材|创新|健康|医疗|保险|信托|期货|地产|置业|城投|制药|酒业|乳业|集团|股份|控股)$/;
/* 歧义简称：须同句金融语境；neg = 该简称的非公司义（命中即判为误标） */
export const AMBIG={
  '苹果':/苹果(期货|现货|价格|产区|种植|收购价|主力|期价|园|批发)|红富士|果农|水果|鲜果/,
  '黄金':/黄金(周|时代|时段|时间|期|档|赛道|搭档|比例|法则|年龄)/,
  '光明':/光明(正大|磊落|前景|未来)/, '中国':null, '平安':/平安(夜|出行|中国|建设|归来|无事|健康|是福)/, '长城':/长城(脚下|沿线|景区)|万里长城/,
  '美的':/美的(事物|风景|东西|体验)/, '东方':/东方(明珠塔|快车|大国)/, '长江':/长江(流域|经济带|沿岸|水位|大桥|大保护)/, '华夏':/华夏(文明|大地|儿女|民族)/,
  '太阳':/太阳(能|光|系|风暴)/, '招商':/招商(引资|会|大会|项目)/, '中信':null, '国泰':/国泰民安/, '人民':/人民(币|群众|日报|银行|政府|法院)/,
  '小米':/小米(粥|椒|辣)/, '理想':/理想(信念|主义|状态|的|中的|生活)/, '老百姓':/老百姓(的|生活|钱袋)/,
};
const FIN_CTX=/股价|股份|公司|集团|美股|港股|A股|财报|业绩|营收|净利|利润|市值|订单|发布|CEO|总裁|董事|股东|投资者|估值|评级|目标价|供应链|iPhone|iPad|Mac|手机|芯片|涨|跌|股票|上市|回购|分红|季度|年报|出货|销量|新品|汽车|门店|协议|专利|合作|诉讼|起诉|收购|工厂|产能|代工|产品|用户|系统|AI/;
const cleanName=s=>String(s||'').replace(/[\s　]+/g,'').replace(/^\*?ST/i,'');
export function aliasesOf(name,code){
  const full=cleanName(name), out=[];
  const add=s=>{ if(s&&s.length>=2&&!out.includes(s)&&!GENERIC.test(s))out.push(s); };
  add(full);
  let s=full, prev='';
  while(s!==prev){ prev=s; s=s.replace(CORP_SFX,''); }
  add(s);
  const noTech=s.replace(/科技$/,''); if(noTech!==s&&noTech.length>=2)add(noTech);
  for(const x of [s,noTech]){ const r=x.replace(REGION,''); if(r!==x&&r.length>=2)add(r); }
  const c=String(code||'').toUpperCase();
  if(/^[A-Z]{1,6}$/.test(c))add(c);
  return out;
}
/* 代码归一：600519.SH / sh600519 → 600519；0700.HK / 00700 → 700；AAPL.O → AAPL */
export function normCode(c){
  let s=String(c==null?'':c).trim().toUpperCase();
  s=s.replace(/^(SH|SZ|BJ|HK|US)(?=[0-9A-Z])/,'').replace(/\.(SH|SZ|BJ|HK|O|N|OQ|A|K|US)$/,'');
  if(/^\d{4,5}$/.test(s))s=String(+s);
  return s;
}
const SENT_SPLIT=/[。！？；;!?\n]/;
/* 文本中点名（考虑歧义）：返回 {hit:别名|null, neg:true=出现歧义简称的非公司义} */
export function nameIn(text,aliases){
  text=String(text||''); if(!text)return {hit:null,neg:false};
  let neg=false;
  for(const a of aliases){
    if(!text.includes(a))continue;
    if(!(a in AMBIG)&&!/^[A-Z]{1,5}$/.test(a))return {hit:a,neg:false};
    const nre=AMBIG[a];
    for(const sen of text.split(SENT_SPLIT)){
      if(!sen.includes(a))continue;
      if(nre&&nre.test(sen)){ neg=true; continue; }
      if(/^[A-Z]{1,5}$/.test(a)){ if(new RegExp('(^|[^A-Za-z])'+a+'([^A-Za-z]|$)').test(sen))return {hit:a,neg:false}; continue; }
      if(FIN_CTX.test(sen.replace(a,'')))return {hit:a,neg:false};
    }
  }
  return {hit:null,neg};
}

/* ─────────── 3. 画像：行业优先，取不到回退「该代码直接相关新闻的多数板块」 */
export function profileOf(code,name,industryPath,news){
  const info=industryInfo(industryPath);
  const al=aliasesOf(name,code);
  if(info)return {sec:info.sec,ind:info.ind,path:info.path,src:'em',rule:info.rule,al};
  const nc=normCode(code), cnt={};
  for(const n of news||[]){
    if(n.sec==='宏观'||SECT_ANG[n.sec]==null)continue;
    if((n.tk||[]).some(t=>normCode(t)===nc)||(al.length&&al.some(a=>!(a in AMBIG)&&String(n.title||'').includes(a))))cnt[n.sec]=(cnt[n.sec]||0)+1;
  }
  const top=Object.entries(cnt).sort((a,b)=>b[1]-a[1])[0];
  return {sec:top?top[0]:'宏观',ind:industryPath?String(industryPath).split('-').pop():'行业未识别',path:industryPath||'',src:top?'news':'none',rule:null,al};
}

/* ─────────── 4. 命中 */
const tkCount=n=>n._raw&&Array.isArray(n._raw.tickers)?n._raw.tickers.length:(n.tk||[]).length;
/* 单条新闻 × 单只标的 → 命中对象或 null */
export function hitOne(n,code,prof){
  const nc=normCode(code), al=prof.al||[];
  const tkHas=(n.tk||[]).some(t=>normCode(t)===nc);
  const t1=nameIn(n.title,al), t2=t1.hit?t1:nameIn(n.sum,al);
  const entHit=!n._raw?.yushangCollector&&!t1.hit&&!t2.hit&&(n.ent||[]).some(e=>al.includes(cleanName(e))&&!(cleanName(e) in AMBIG));
  const named=t1.hit||t2.hit||(entHit?'实体':null);
  if(tkHas){
    if(!named&&(t1.neg||t2.neg))return null;                    /* 标了代码，但文中只有「苹果期货」式非公司义 → 误标 */
    if(named||tkCount(n)<=3)return {n,code,kind:'direct',via:named?'名称「'+named+'」':'tk',s:n.sent,w:1};
    return {n,code,kind:'direct',via:'汇总',s:n.sent,w:ROUNDUP_W};   /* 多票汇总稿且未点名：降权 */
  }
  if(t1.hit)return {n,code,kind:'direct',via:'名称「'+t1.hit+'」',s:n.sent,w:1};
  const r=prof.rule;
  if(r&&r.kw&&n.ch&&n.ch.length){
    let gk=-1;
    for(let k=0;k<n.ch.length;k++){
      const c=n.ch[k]; if(!c||!c.n)continue;
      if(r.nx&&r.nx.test(c.n))continue;
      if(r.kw.test(c.n))return {n,code,kind:'chain',node:k,via:c.n,s:c.d?c.d*(c.c??0.5):null,w:1};
      if(gk<0&&r.gen&&c.d&&(c.k==null||GEN_KIND.test(c.k))&&r.gen.test(c.n))gk=k;
    }
    if(gk>=0){ const c=n.ch[gk]; return {n,code,kind:'chain',node:gk,via:c.n,s:c.d*(c.c??0.5),w:GEN_W,gen:true}; }
  }
  return null;
}
export function hitsOf(code,prof,news){
  const direct=[],chain=[];
  for(const n of news||[]){ const h=hitOne(n,code,prof); if(h)(h.kind==='direct'?direct:chain).push(h); }
  return summarize(direct,chain);
}
export function summarize(direct,chain){
  const imp=(arr,k)=>arr.reduce((s,h)=>s+h.n.imp*(h.w??1)*k,0);
  const all=direct.concat(chain).sort((a,b)=>a.n.t-b.n.t);
  return {direct,chain,all,intensity:imp(direct,1)+imp(chain,CHAIN_W)};
}

/* ─────────── 5. 视图：持仓 → 行星；无持仓 → 自选等权行星；都无 → 空 */
const pxOf=p=>p.real&&p.realPx>0?+p.realPx:(+p.cost||+p.base||0);
/* src: {positions, watch, industry:code→path, news, hitsCache?:Map} */
export function buildView(src){
  const news=src.news||[], ind=src.industry||{}, cache=src.hitsCache||null;
  const posIn=(src.positions||[]).filter(p=>p&&p.code&&+p.shares>0&&pxOf(p)>0);
  const watchIn=(src.watch||[]).filter(w=>w&&w.code);
  let mode='empty', hold=[], sats=[], cut={hold:0,sats:0};
  const mk=(p,kind)=>{
    const code=String(p.code), name=cleanName(p.name||code);
    const key=code+'|'+(ind[code]||'');
    let prof, hits;
    if(cache&&cache.has(key)){ ({prof,hits}=cache.get(key)); }
    else{ prof=profileOf(code,name,ind[code],news); hits=hitsOf(code,prof,news); if(cache)cache.set(key,{prof,hits}); }
    const px=pxOf(p), chg=p.real?(+p.chg||0):0;
    return {code,name,kind,px,chg,pct:chg*100,real:!!p.real,prev:px/(1+chg),prof,hits,base:+p.base||0,spark:p.spark||null};
  };
  if(posIn.length){
    mode='hold';
    hold=posIn.map(p=>Object.assign(mk(p,'hold'),{shares:+p.shares,cost:+p.cost||pxOf(p)}));
    const held=new Set(hold.map(h=>h.code));
    sats=watchIn.filter(w=>!held.has(String(w.code))).map(w=>mk(w,'sat'));
  }else if(watchIn.length){
    mode='watch';
    hold=watchIn.filter(w=>pxOf(w)>0).map(w=>{ const b=mk(w,'hold'); b.wl=true; b.shares=10000/b.px; b.cost=b.base>0?b.base:b.px; return b; });
    if(!hold.length)mode='empty';
  }
  for(const h of hold){
    h.value=h.shares*h.px; h.costV=h.shares*h.cost; h.pnl=h.value-h.costV; h.pnlPct=h.cost?(h.px/h.cost-1)*100:0;
    h.today=h.shares*(h.px-h.prev); h.prevV=h.shares*h.prev;
  }
  hold.sort((a,b)=>b.value-a.value);
  if(hold.length>MAXP){ cut.hold=hold.length-MAXP; hold=hold.slice(0,MAXP); }
  sats.sort((a,b)=>b.hits.intensity-a.hits.intensity);
  if(sats.length>MAXS){ cut.sats=sats.length-MAXS; sats=sats.slice(0,MAXS); }
  const total=hold.reduce((s,h)=>s+h.value,0);
  hold.forEach(h=>{ h.w=total?h.value/total:0; });
  return {mode,hold,sats,cut,stats:stats(hold,total)};
}
export const hitKey=x=>x.n.id+'|'+x.code;
/* 净情绪：直接用服务端 sent，传导用节点方向×置信度（权重 ×0.5）；imp×w 加权；land=回放中已落地过滤 */
export function netSent(hold,land){
  const seen=new Set(); let sw=0,ss=0,unl=0;
  for(const h of hold)for(const x of h.hits.all){
    if(land&&!land(x))continue;
    const key=hitKey(x); if(seen.has(key))continue; seen.add(key);
    if(x.s==null){ unl++; continue; }
    const w=x.n.imp*(x.kind==='direct'?1:0.5)*(x.w??1);
    sw+=w; ss+=w*x.s;
  }
  return {net:sw?ss/sw:null,n:seen.size-unl,unl};
}
export function stats(hold,total){
  if(!hold.length)return {empty:true};
  const today=hold.reduce((s,h)=>s+h.today,0), prevV=hold.reduce((s,h)=>s+h.prevV,0), costV=hold.reduce((s,h)=>s+h.costV,0);
  const ids=new Set(),dIds=new Set(),cIds=new Set();
  for(const h of hold){ for(const x of h.hits.direct){dIds.add(x.n.id);ids.add(x.n.id);} for(const x of h.hits.chain){cIds.add(x.n.id);ids.add(x.n.id);} }
  const ns=netSent(hold);
  let maxE=null;
  for(const h of hold){ const e=h.hits.intensity*h.w; if(!maxE||e>maxE.e)maxE={e,h}; }
  return {total,today,todayPct:prevV?today/prevV*100:0,pnl:total-costV,pnlPct:costV?(total/costV-1)*100:0,
    touched:ids.size,direct:dIds.size,chain:[...cIds].filter(i=>!dIds.has(i)).length,
    net:ns.net,netN:ns.n,unl:ns.unl,maxE,tide:tideOf(hold)};
}
/* 潮汐：板块权重向量（角度同雷达 SECT_ANG，0°=北，顺时针） */
export function tideOf(hold){
  const secW={};
  hold.forEach(h=>{ secW[h.prof.sec]=(secW[h.prof.sec]||0)+h.w; });
  let vx=0,vz=0;
  for(const [s,w] of Object.entries(secW)){ const a=(SECT_ANG[s]??324)*Math.PI/180; vx+=w*Math.sin(a); vz+=-w*Math.cos(a); }
  const top=Object.entries(secW).sort((a,b)=>b[1]-a[1])[0]||['宏观',0];
  const topH=hold.slice().sort((a,b)=>b.w-a.w)[0]||null;
  return {T:Math.hypot(vx,vz),dir:Math.atan2(vx,-vz),sec:top[0],secW:top[1],topH};
}

/* ─────────── 6. 格式化 */
const MINUS='−';
export const sgn=v=>(v>0?'+':v<0?MINUS:'');
export const fmtN=(v,d=2)=>Math.abs(+v||0).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
export const fmtS=(v,d=2)=>sgn(v)+fmtN(v,d);
export const fmtPct=(v,d=2)=>sgn(v)+Math.abs(+v||0).toFixed(d)+'%';
export const fmtMoney=(v,d=0)=>'¥'+fmtN(v,d);
export const fmtSMoney=(v,d=0)=>sgn(v)+'¥'+fmtN(v,d);
export const bj=t=>{ const d=new Date(t+8*3600e3), p=x=>String(x).padStart(2,'0'); return {md:`${d.getUTCMonth()+1}/${d.getUTCDate()}`,hm:`${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`,dow:'日一二三四五六'[d.getUTCDay()]}; };
export const colOf=(v,eps=0.0001)=>(v>eps?'var(--red)':v<-eps?'var(--green)':'var(--tx3)');
