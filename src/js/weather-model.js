/* ================= 市场气象 · 数据模型（纯函数，无 DOM / 无 import；scripts/test-pure.mjs 整模块导入） =================
   配色（OKLab 感知均匀：利好红 / 利空绿 / 未标注冷灰）、新闻 → 气团 / 风源推断、分时 → 滚动波动、宽度 → 气压。 */
export const HOUR = 3600e3, MIN = 60e3, BJ = 8 * HOUR;
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export function hash(s, seed = 2166136261) {
  let h = seed >>> 0; s = String(s);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
export const WD = '日一二三四五六';
export const p2 = (n) => String(n).padStart(2, '0');
export function bj(t) { const d = new Date(t + BJ); return { mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), m: d.getUTCMinutes(), wd: WD[d.getUTCDay()] }; }
export const fHM = (t) => { const b = bj(t); return p2(b.h) + ':' + p2(b.m); };
export const fMD = (t) => { const b = bj(t); return p2(b.mo) + '·' + p2(b.d); };
export const bjDay0 = (t) => Math.floor((t + BJ) / 86400e3) * 86400e3 - BJ;
export const baseOf = (id) => String(id || '').split(':')[0];
export function lastIdx(ts, t) { let lo = 0, hi = ts.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (ts[m] <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }

/* ---------------- 感知均匀配色（OKLab；利好=红、利空=绿，与全站一致） ---------------- */
export function oklab2lin(L, a, b) {
  const l_ = L + .3963377774 * a + .2158037573 * b, m_ = L - .1055613458 * a - .0638541728 * b, s_ = L - .0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
}
const LAB = (L, C, h) => [L, C * Math.cos(h * Math.PI / 180), C * Math.sin(h * Math.PI / 180)];
const C_NEU = LAB(.62, .03, 250), C_POS = LAB(.60, .19, 24), C_NEG = LAB(.72, .13, 170);
export function sentLab(s) {
  if (s == null) return C_NEU;
  const t = Math.pow(Math.min(1, Math.abs(s) / .6), .75), e = s > 0 ? C_POS : C_NEG;
  return [lerp(C_NEU[0], e[0], t), lerp(C_NEU[1], e[1], t), lerp(C_NEU[2], e[2], t)];
}
export const sentLin = (s) => oklab2lin(...sentLab(s)).map((v) => Math.max(0, v));
export function sentCss(s) { const [L, a, b] = sentLab(s); return `oklch(${(L * 100).toFixed(1)}% ${Math.hypot(a, b).toFixed(3)} ${(Math.atan2(b, a) * 180 / Math.PI).toFixed(1)})`; }
export const mixLin = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));

/* 本机新闻 ~98% 为 cn：跨市场传导（spill）的风源取「传导链首个海外节点 / impact_markets 首个海外市场」推断 */
export const FOREIGN = { 'market.us_equity': 1, 'market.hk_equity': 1, 'market.usd': 2, 'market.oil': 2, 'market.gold': 2, 'market.us_treasury': 2, 'market.us_bond': 2, 'market.crypto': 2 };
/* 主程序新闻对象 → 原型形态（prepNews = loom-data.prepNews 注入，同口径：含低价值源/旧闻/低相关过滤）+ 气象派生字段 */
export function wxConv(raw, prepNews) {
  if (!raw || !raw.title) return null;
  const n = prepNews([raw], -Infinity, Infinity).news[0];
  if (!n) return null;
  n.imps = raw.impacts || [];
  return wxEnrich(n);
}
export function wxEnrich(n) {
  if (!n.imps) n.imps = (n._raw && n._raw.impacts) || [];
  n._h1 = hash(n.id); n._h2 = hash(n.id, 99991); n._h3 = hash(n.id, 7177);
  n._g0 = n.mk === 'cn' ? 0 : n.mk === 'macro' ? 2 : 1;
  let o = -1;
  if (n._g0 !== 0 && (n.sp || n.imps.includes('market.cn_equity'))) o = n._g0;
  else if (n.sp) {
    for (const c of n.ch || []) if (FOREIGN[c.m]) { o = FOREIGN[c.m]; break; }
    if (o < 0) for (const m of n.imps) if (FOREIGN[m]) { o = FOREIGN[m]; break; }
  }
  n._o = o; n._g = o > 0 ? o : n._g0;
  n._si = Math.floor(hash(n.sec || '', 313) * 12);
  n._c = sentLin(n.sent).map((v) => v * (n.sent == null ? .5 : 1));
  return n;
}

/* 腾讯 5 日分时（[[ts,px]]，5 分钟抽样）→ 按北京日分组的收盘价 + 近 12 根滚动对数收益波动（湍流） */
export function mkSeries(pts, prevToday) {
  const ts = pts.map((p) => p[0]), pxs = pts.map((p) => p[1]);
  const dayLast = new Map(), days = [];
  pts.forEach((p) => { const d = bjDay0(p[0]); if (!dayLast.has(d)) days.push(d); dayLast.set(d, p[1]); });
  const vol = pxs.map((_, i) => {
    const r = [];
    for (let j = Math.max(1, i - 11); j <= i; j++) if (bjDay0(ts[j]) === bjDay0(ts[j - 1])) r.push(Math.log(pxs[j] / pxs[j - 1]));
    if (r.length < 3) return 0;
    const m = r.reduce((a, b) => a + b, 0) / r.length;
    return Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length);
  });
  return { ts, px: pxs, vol, days, dayLast, prevToday };
}
/* 市场宽度 → 气压：跌多涨少 = 下沉淤积（正，≤.6），涨多跌少 = 上扬舒展（负，≥−.35）；
   只在 A 股交易日的交易时段生效（开盘前 25 分钟渐入，收盘后 50 分钟渐出）。tradeDay = 当日是否交易日 */
export function sinkOf(b, t, tradeDay) {
  if (!b || !b.total || !tradeDay) return 0;
  const d0 = bjDay0(t), S0 = d0 + 9.5 * HOUR, S1 = d0 + 15 * HOUR;
  const amt = clamp((b.dec - b.adv) / Math.max(1, b.adv + b.dec + (b.flat || 0)), -.35, .6);
  return sstep(S0 - 25 * MIN, S0 + 20 * MIN, t) * (1 - sstep(S1 - 10 * MIN, S1 + 50 * MIN, t)) * amt;
}
export const moodWord = (v) => v >= 70 ? '亢奋' : v >= 57 ? '乐观' : v > 46 ? '中性' : v > 33 ? '低迷' : '恐慌';
