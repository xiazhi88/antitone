/* ================= 放映厅 DAILY CUT · 数据层（纯函数，无 DOM / 无 import） =================
   本地导入的短片脚本 → 渲染用模型 S：镜头时间线（100BPM 小节对齐，按实有素材重排）、
   持仓镜头本机拼装（按市值前 4）、涨跌配色/措辞（A股红涨绿跌，0 = 持平）、持仓 1–4 只轨道布局。
   单测：scripts/test-pure.mjs（data URL 整模块导入）。 */

export const BJ = 8 * 3600e3;
const pad2 = n => String(n).padStart(2, '0');
export const bjDate = t => new Date(t + BJ);
export const hhmm = t => { const d = bjDate(t); return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()); };
export const mdd = t => { const d = bjDate(t); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); };
export const wk = t => '周' + '日一二三四五六'[bjDate(t).getUTCDay()];
export const dayStart = s => Date.parse(String(s).slice(0, 10) + 'T00:00:00+08:00');
export const num = v => { if (v == null || v === '') return null; const n = +v; return Number.isFinite(n) ? n : null; };
export const fmtInt = n => Math.round(n).toLocaleString('en-US');
/* 符号按「显示精度」判定：-0.001 显示 0.00% 时算持平，不出现「−0.00%」 */
export const sgn = (p, d = 2) => { if (p == null || !Number.isFinite(p)) return 0; const r = +p.toFixed(d); return r > 0 ? 1 : r < 0 ? -1 : 0; };
export const fmtPct = (p, d = 2) => p == null || !Number.isFinite(p) ? '—' : (sgn(p, d) > 0 ? '+' : sgn(p, d) < 0 ? '−' : '') + Math.abs(+p.toFixed(d)).toFixed(d) + '%';
export const fmtChg = (v, d = 2) => v == null || !Number.isFinite(v) ? '' : (sgn(v, d) > 0 ? '+' : sgn(v, d) < 0 ? '−' : '') + Math.abs(v).toFixed(d);
/* 涨跌语义：'up' 红 / 'down' 绿 / 'flat' 中性（渲染层映射颜色） */
export const tone = p => ['down', 'flat', 'up'][sgn(p) + 1];
const trimZ = s => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
/* 旁白措辞：涨1.14% / 跌0.6% / 持平 */
export const moveWord = (p, d = 2) => { const s = sgn(p, d); return s === 0 ? '持平' : (s > 0 ? '涨' : '跌') + trimZ(Math.abs(p).toFixed(d)) + '%'; };
export const shortName = n => String(n || '').replace(/\s+/g, '').replace(/-[A-Z]{1,2}$/, '');

/* ——— 镜头表 ——— */
export const SHOT_NAME = { cold: '冷开场', line0: '主线 · 壹', line1: '主线 · 贰', line2: '主线 · 叁', breadth: '市场宽度', ladder: '涨停梯队', hold: '你的持仓', horizon: '明日航标', end: '片尾' };
export const CN_ORD = ['壹', '贰', '叁'];
const CN_CNT = ['', '一', '两', '三'];
export const horizonTitle = kind => kind === 'pre_holiday' ? '节后航标' : kind === 'pre_weekend' ? '下周航标' : '明日航标';
/* 字幕/配音起点（相对镜头起点）：冷开场在数字砸下（1.2s）后即入，其余 0.3s */
export const capOffset = id => id === 'cold' ? 1.6 : .3;

/* 时间线重排：镜头时长量化到小节（≥1 小节），hold 按有无持仓删除/补位，end 兜底；从 0 起重新累加。
   只保留已知镜头 id、去重；返回新数组（不改入参）。 */
export function retime(shots, { bar = 2.4, hold = true, holdBars = 2 } = {}) {
  const seen = new Set();
  let L = (Array.isArray(shots) ? shots : []).filter(s => s && SHOT_NAME[s.id] && !seen.has(s.id) && seen.add(s.id))
    .map(s => ({ id: s.id, bars: Math.max(1, Math.round((num(s.t1) - num(s.t0)) / bar) || 1) }));
  if (!L.some(s => s.id === 'end')) L.push({ id: 'end', bars: 1 });
  else { const e = L.findIndex(s => s.id === 'end'); L.push(...L.splice(e, 1)); }   /* 片尾永远最后 */
  if (!hold) L = L.filter(s => s.id !== 'hold');
  else if (!L.some(s => s.id === 'hold')) { const i = L.findIndex(s => s.id === 'horizon' || s.id === 'end'); L.splice(i, 0, { id: 'hold', bars: holdBars }); }
  let acc = 0;
  return L.map(s => { const t0 = acc; acc += s.bars * bar; return { id: s.id, bars: s.bars, t0: +t0.toFixed(4), t1: +acc.toFixed(4), dur: +(s.bars * bar).toFixed(4) }; });
}

/* ——— 持仓（本地）——— */
/* 按市值取前 max 只；价取实时价 → 成本兜底；份额为 0 / 无代码的剔除 */
export function pickHoldings(positions, max = 4) {
  const arr = (positions || []).filter(p => p && p.code && (+p.shares || 0) > 0)
    .map(p => ({ p, v: (num(p.realPx) || num(p.price) || num(p.cost) || 0) * (+p.shares) }));
  arr.sort((a, b) => b.v - a.v || String(a.p.code).localeCompare(String(b.p.code)));
  return { list: arr.slice(0, max).map(x => x.p), total: arr.length };
}
/* quotes[code] = {price, prev, pct, pts}（该片日期的行情）；缺则回落持仓自带的实时价/涨跌（chg 为小数） */
export function buildHoldings(list, quotes, total) {
  const hs = [];
  for (const p of list || []) {
    const q = (quotes && quotes[p.code]) || {};
    const price = num(q.price) ?? num(p.realPx);
    if (price == null || price <= 0) continue;
    let prev = num(q.prev);
    if (prev == null && num(p.chg) != null && p.real !== false) prev = price / (1 + (+p.chg));
    let pct = num(q.pct);
    if (pct == null && prev) pct = (price / prev - 1) * 100;
    const shares = +p.shares, cost = num(p.cost);
    hs.push({ code: p.code, name: shortName(p.name || p.code), rawName: String(p.name || p.code).replace(/\s+/g, ''), pct, price, prev, shares, cost,
      value: price * shares, dayPnl: prev ? (price - prev) * shares : 0, totPnl: cost > 0 ? (price - cost) * shares : null, pts: Array.isArray(q.pts) ? q.pts : [] });
  }
  const base = hs.reduce((a, h) => a + (h.prev ? h.prev * h.shares : 0), 0);
  const dayPnl = hs.reduce((a, h) => a + h.dayPnl, 0);
  return { holdings: hs, portfolio: { dayPct: base ? dayPnl / base * 100 : null, dayPnl, n: hs.length, total: Math.max(total || 0, hs.length) } };
}
/* 持仓字幕（本地模板，无配音；≤28 字）：逐只列举放得下就列举，否则「组合 + 波动最大的一只」 */
export function holdCaption(hs, pf) {
  if (!hs || !hs.length) return '';
  const one = h => h.name + (h.pct == null ? '' : moveWord(h.pct));
  if (hs.length === 1) return '你的持仓：' + hs[0].name + (hs[0].pct == null ? '' : '今日' + moveWord(hs[0].pct));
  const all = '你的持仓：' + hs.map(one).join('，');
  if (hs.length <= 3 && [...all].length <= 28) return all;
  const big = hs.filter(h => h.pct != null).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))[0];
  const head = '你的持仓今日' + (pf && pf.dayPct != null ? moveWord(pf.dayPct) : '');
  const s = big ? head + '，' + one(big) : head;
  return [...s].length <= 28 ? s : head;
}
/* 轨道布局（1920×1080 / 1080×1920 绝对坐标）：
   ≤2 只 → 原型构图（标注贴在行星旁）；3–4 只 → 行星按 x 从左到右排开、标注为底部卡片行（横）/ 2×2 网格（竖） */
export function holdLayout(n, P) {
  n = Math.max(0, Math.min(4, n | 0));
  const tilt = .42, rot = -.12;
  if (n <= 2) {
    const cx = P ? 540 : 1230, cy = P ? 1020 : 560;
    const planets = n === 1 ? [{ r: P ? 330 : 300, a: 3.45 }] : [{ r: 250, a: 3.45 }, { r: P ? 420 : 400, a: P ? .5 : 5.25 }].slice(0, n);
    const labels = planets.map((_, i) => P ? { mode: 'fixed', x: i ? 1080 - 72 : 72, y: cy + 330, align: i ? 'right' : 'left' }
      : { mode: 'adjacent', side: i ? 1 : -1, dy: i ? -40 : 150, align: i ? 'left' : 'right' });
    return { mode: 'orbit', cx, cy, tilt, rot, orbits: planets.map(p => p.r), planets, labels, radBase: P ? 100 : 104, compact: false };
  }
  const cx = P ? 540 : 1240, cy = P ? 880 : 440, span = P ? 700 : 760;
  const R = P ? [400, 230, 300, 470] : [440, 250, 330, 520];
  const planets = [];
  for (let i = 0; i < n; i++) {
    const dx = (i - (n - 1) / 2) * span / (n - 1), r = Math.max(R[i], Math.abs(dx) / .9);
    const c = Math.max(-1, Math.min(1, dx / r)), up = i % 2 === 0;
    planets.push({ r, a: up ? 2 * Math.PI - Math.acos(c) : Math.acos(c) });
  }
  const labels = planets.map((_, i) => P
    ? { mode: 'fixed', x: i % 2 ? 1080 - 72 : 72, y: 1170 + Math.floor(i / 2) * 250, align: i % 2 ? 'right' : 'left' }
    : { mode: 'card', x: 120 + i * (1680 / n), y: 790, align: 'left', w: 1680 / n - 40 });
  return { mode: 'grid', cx, cy, tilt, rot, orbits: [...new Set(planets.map(p => p.r))].sort((a, b) => a - b), planets, labels, radBase: P ? 70 : 76, compact: true };
}
/* 行星中心（含椭圆轨道倾角 rot） */
export function planetXY(L, p, ang) {
  return [L.cx + Math.cos(ang) * p.r * Math.cos(L.rot) - Math.sin(ang) * p.r * L.tilt * Math.sin(L.rot), L.cy + Math.sin(ang) * p.r * L.tilt];
}

/* ——— 涨停 ——— */
/* 快剪条数：每个十六分音符一切，最多占镜头 45%（剩余留给天梯），上限 24 */
export const flashCount = (len, dur, beat) => Math.max(0, Math.min(len | 0, 24, Math.floor(dur * .45 / (beat / 4))));
/* 快剪名单：连板股优先，余量按首封时间补首板，最后按首封时间排序 */
export function flashPick(flash, n) {
  if (!flash || flash.length <= n) return (flash || []).slice();
  const hi = flash.filter(z => z.lbc > 1).slice(0, n), rest = flash.filter(z => z.lbc <= 1).slice(0, Math.max(0, n - hi.length));
  return [...hi, ...rest].sort((a, b) => a.fbt.localeCompare(b.fbt));
}
export const sealPct = v => { v = num(v); return v == null ? null : +(v <= 1 ? v * 100 : v).toFixed(2); };
const normFbt = v => { const s = String(v == null ? '' : v).replace(/\D/g, '').padStart(6, '0').slice(-6); const h = +s.slice(0, 2); return h >= 9 && h <= 15 ? s : ''; };
const mmdd = s => { const m = String(s || '').match(/(\d{4})-?(\d{2})-?(\d{2})/); return m ? m[2] + '/' + m[3] : String(s || '').slice(-5); };
export function ratioText(up, down) {
  up = +up || 0; down = +down || 0; if (!up && !down) return '';
  return up >= down ? `涨跌比  ${(up / Math.max(down, 1)).toFixed(1)} : 1` : `涨跌比  1 : ${(down / Math.max(up, 1)).toFixed(1)}`;
}

/* ——— 规范化：服务端脚本 → 渲染模型 S（分时 pts 由装配层后补） ——— */
export function normalizeScript(raw, { holdings = [], portfolio = null, dayKind } = {}) {
  const R = raw || {}, meta = R.meta || {};
  const day = String(R.date || '').slice(0, 10), d0 = dayStart(day);
  const bpm = num(meta.bpm) || 100, BEAT = 60 / bpm, BAR = BEAT * 4;
  const idx = (R.indices || []).filter(i => i && num(i.pct) != null);
  const main = idx[0] ? { key: idx[0].key, label: idx[0].label || idx[0].name || '', price: num(idx[0].price), prev: num(idx[0].prev), chg: num(idx[0].chg), pct: num(idx[0].pct), pts: [] } : null;
  const cold = { main, chips: idx.slice(1, 7).map(i => ({ key: i.key, label: i.label || i.name || '', pct: num(i.pct), price: num(i.price) })) };
  const lines = (R.lines || []).slice(0, 3).filter(l => l && l.head).map(l => {
    const st = l.stock || {}, key = l.key || {};
    return { tag: l.tag || '', head: String(l.head).trim(), deck: String(l.deck || '').trim(), key: { raw: key.raw || null, label: key.label || '', sign: key.sign || 0, inHead: !!key.in_head },
      also: (l.also || []).filter(a => a && a.title).slice(0, 2).map(a => ({ t: num(a.t), title: String(a.title) })), srcs: l.srcs || [], srcN: num(l.src_n) ?? (l.srcs || []).length,
      n: num(l.n) ?? 0, impMax: num(l.imp_max) ?? 0, times: (l.times || []).map(num).filter(t => t != null), repT: num(l.rep_t),
      stock: st.code ? { code: String(st.code), name: shortName(st.name || st.code) || st.code, rawName: String(st.name || st.code).replace(/\s+/g, ''), isIndex: !!st.is_index, pct: null, pct0: num(st.pct), prev: null, price: null, pts: [] } : null,
      why: st.why || l.why || '', reason: l.reason || '' };
  });
  const B = R.breadth;
  const bd = B && (num(B.up) || 0) + (num(B.down) || 0) > 0 ? (() => {
    const up = +B.up || 0, down = +B.down || 0, flat = +B.flat || 0;
    const side = a => (a || []).filter(b => b && b.name && num(b.pct) != null).slice(0, 5).map(b => ({ name: String(b.name).replace(/\s+/g, ''), pct: +b.pct, lead: b.lead ? String(b.lead).replace(/\s+/g, '') : '', leadPct: num(b.lead_pct) }));
    return { up, down, flat, total: up + down + flat, ratio: ratioText(up, down), top: side(B.top), bot: side(B.bot) };
  })() : null;
  const Ld = R.ladder;
  const ladder = Ld && (num(Ld.zt_n) || (Ld.levels || []).length) ? (() => {
    const levels = (Ld.levels || []).map(v => { const names = (v.names || []).map(x => String(x).replace(/\s+/g, '')); return { lbc: +v.lbc || 0, names, n: num(v.n) ?? names.length, from: num(v.from) }; })
      .filter(v => v.lbc > 0).sort((a, b) => a.lbc - b.lbc);
    const flash = (Ld.flash || []).map(z => ({ code: z.code || '', n: String(z.name || '').replace(/\s+/g, ''), lbc: +z.lbc || 1, fbt: normFbt(z.fbt), ind: z.ind || '', rank: num(z.rank) })).filter(z => z.n && z.fbt).sort((a, b) => a.fbt.localeCompare(b.fbt));
    const maxLbc = num(Ld.max_lbc) || (levels.length ? levels[levels.length - 1].lbc : 1);
    const ld = Ld.leader || {};
    return { ztN: num(Ld.zt_n) ?? levels.reduce((a, v) => a + v.n, 0), zbN: num(Ld.zb_n), maxLbc, sealRate: sealPct(Ld.seal_rate), promoted: num(Ld.promoted), prevN: num(Ld.prev_n),
      leader: ld.name ? { n: String(ld.name).replace(/\s+/g, ''), lbc: num(ld.lbc) || maxLbc, code: ld.code || '', ind: ld.ind || '' } : null, levels, flash,
      topInds: (Ld.top_inds || []).filter(x => Array.isArray(x) && x[0]).slice(0, 3), hist: (Ld.hist || []).filter(h => h && num(h.zt_n) != null).slice(-15).map(h => ({ d: mmdd(h.date), zt: +h.zt_n })) };
  })() : null;
  const Hz = R.horizon;
  const horizon = Hz ? (() => {
    const evs = [];
    const ro = Hz.reopen;
    if (ro) {
      const t = num(ro.t) ?? (meta.next_open ? dayStart(meta.next_open) + 9.25 * 3600e3 : null);
      const sub = ro.detail || (String(ro.title || '').split(/\s*·\s*/)[1] || '') || (num(ro.unlock_yi) ? `当日解禁 ${ro.unlock_yi} 亿` : '');
      if (t != null) evs.push({ t, title: ro.short || 'A股复市', sub: sub.replace(/(\d)\s*亿/, '$1 亿'), imp: 5, reopen: true });
    }
    for (const it of Hz.items || []) { const t = num(it && it.t); if (t == null) continue; evs.push({ t, title: String(it.short || it.title || '').trim(), sub: String(it.detail || '').trim(), imp: Math.max(1, Math.min(5, num(it.imp) || 3)), mk: it.mk || '' }); }
    evs.sort((a, b) => a.t - b.t);
    const ev = evs.filter(e => e.title).slice(0, 4);
    if (!ev.length) return null;
    const D0 = dayStart(new Date(ev[0].t + BJ).toISOString().slice(0, 10));
    const nDays = Math.max(5, Math.min(7, Math.ceil((ev[ev.length - 1].t - D0) / 86400e3) + 1));
    const kind = dayKind || meta.day_kind;
    const ro1 = ev.find(e => e.reopen);
    const nd = '五六七'[nDays - 5] || String(nDays), no = meta.next_open ? dayStart(meta.next_open) + 12 * 3600e3 : null;
    const sub = ro1 ? `${mdd(ro1.t)} ${wk(ro1.t)} 复市 · 之后${nd}天` : no ? `下一交易日 ${mdd(no)} ${wk(no)} · 未来${nd}天` : `未来${nd}天`;
    return { title: horizonTitle(kind), sub, events: ev, span: [D0, D0 + nDays * 86400e3], nDays };
  })() : null;
  /* 镜头：素材缺失的镜头剔除（lineK 无对应主线 / 无 ladder / 无 horizon / 无持仓），按小节重排 */
  const has = id => id === 'cold' || id === 'end' || (/^line\d$/.test(id) ? !!lines[+id.slice(4)] : id === 'breadth' ? !!bd : id === 'ladder' ? !!ladder : id === 'horizon' ? !!horizon : id === 'hold' ? holdings.length > 0 : false);
  const base = (R.shots || []).filter(s => s && has(s.id));
  if (!base.some(s => s.id === 'cold')) base.unshift({ id: 'cold', t0: 0, t1: BAR * 2 });
  const shots = retime(base, { bar: BAR, hold: holdings.length > 0 }).map(s => ({ ...s, name: SHOT_NAME[s.id] }));
  /* 字幕：片单按镜头 id；持仓镜头用本机模板。配音仅用本地文件名，忽略脚本中旧 URL。 */
  const captions = {}, capSrc = {};
  for (const c of R.captions || []) if (c && c.shot && c.text && !captions[c.shot]) { captions[c.shot] = String(c.text).trim(); capSrc[c.shot] = c.src || ''; }
  if (holdings.length) { captions.hold = holdCaption(holdings, portfolio); capSrc.hold = 'local'; }
  const tts = (R.tts || []).filter(x => x && shots.some(s => s.id === x.shot)).map(x => ({ shot: x.shot, i: num(x.i) ?? 0, name: 'cap-' + (num(x.i) ?? 0), dur: num(x.dur) || 0, buf: null }));
  const dur = shots.length ? shots[shots.length - 1].t1 : 0;
  const lineN = lines.length;
  return { day, d0, dayLabel: day ? `${day.replace(/-/g, '.')} ${wk(d0 + 12 * 3600e3)}` : '', meta: { dayKind: dayKind || meta.day_kind || 'normal', nextOpen: meta.next_open || null, prevTrade: meta.prev_trade || null, bpm },
    ver: 1, srcVer: R.ver || 1, generatedAt: R.generated_at || '', voice: R.voice || '', BEAT, BAR, dur, shots, cold, lines, lineN, breadth: bd, ladder, horizon,
    holdings, portfolio: portfolio || { dayPct: null, dayPnl: 0, n: 0, total: 0 }, captions, capSrc, tagline: String(R.tagline || '').trim(), tts };
}
/* 章节名（HUD 右上）：主线按实有条数「两条主线」 */
export function chapterName(S, id) {
  if (S.ver === 2) { const s = S.shots.find(x => x.id === id); return s ? s.name : ''; }   /* v2：镜头类型中文名 */
  if (/^line/.test(id)) return S.lineN === 1 ? '今日主线' : CN_CNT[S.lineN] + '条主线';
  if (id === 'horizon') return S.horizon ? S.horizon.title : SHOT_NAME.horizon;
  return SHOT_NAME[id] || '';
}
/* 章节序号：按出现顺序给不同章节编号（主线三镜同属一章） */
export function chapterNo(S, i) {
  if (S.ver === 2) return i + 1;
  const ch = []; for (const s of S.shots.slice(0, i + 1)) { const c = /^line/.test(s.id) ? 'line' : s.id; if (!ch.includes(c)) ch.push(c); }
  return ch.length;
}
/* 字幕/配音时间表：voice 顺延不重叠（上一句未完则顺延到其结束 +0.08s），字幕起点跟随配音 */
export function voicePlan(S) {
  const out = []; let end = -1;
  for (const s of S.shots) {
    const txt = S.captions[s.id]; if (!txt || s.id === 'end') continue;
    const v = S.tts.find(x => x.shot === s.id);
    let t = s.t0 + capOffset(s.id);
    if (v && v.dur) { t = Math.max(t, end + .08); if (t > s.t1 - .6) t = s.t0 + capOffset(s.id); end = t + v.dur; }
    out.push({ shot: s.id, t, t1: s.t1 - .12, text: txt, dur: v ? v.dur : 0, tts: v || null });
  }
  return out;
}

/* ——— 分时解析（腾讯 minute/query 当日 · day/query 5 日按日期截取）——— */
const rowPts = (rows, d0) => (rows || []).map(r => { const f = String(r).split(' '), hm = f[0], px = +f[1]; return /^\d{4}$/.test(hm) && px > 0 ? [d0 + (+hm.slice(0, 2)) * 3600e3 + (+hm.slice(2)) * 60e3, px] : null; }).filter(Boolean);
export function parseMinute(d, sym, day) {
  const s = d && d.data && d.data[sym]; const m = s && s.data;
  if (!m || String(m.date) !== day.replace(/-/g, '')) return null;
  const q = s.qt && s.qt[sym], pts = rowPts(m.data, dayStart(day));
  const price = q ? num(q[3]) : null, prev = q ? num(q[4]) : null, pct = q ? num(q[32]) : null;
  if (pts.length < 2 && price == null) return null;
  return { pts, prev, price: price ?? (pts.length ? pts[pts.length - 1][1] : null), pct: pct ?? (prev && price ? (price / prev - 1) * 100 : null) };
}
export function parseDay(d, sym, day) {
  const s = d && d.data && d.data[sym]; const days = s && Array.isArray(s.data) ? s.data : [];
  const hit = days.find(x => String(x.date) === day.replace(/-/g, ''));
  if (!hit) return null;
  const pts = rowPts(hit.data, dayStart(day)), prev = num(hit.prec), price = pts.length ? pts[pts.length - 1][1] : null;
  if (!pts.length) return null;
  return { pts, prev, price, pct: prev && price ? (price / prev - 1) * 100 : null };
}
/* 指数/个股代码 → 腾讯符号（指数已带 sh/sz 前缀；裸 6 位指数：000xxx 沪、399xxx 深） */
export function filmSym(code, isIndex, symOf) {
  const c = String(code || '').trim();
  if (/^(sh|sz|bj|hk|us)[A-Za-z0-9.]+$/.test(c)) return c;
  if (isIndex && /^\d{6}$/.test(c)) return (/^39/.test(c) ? 'sz' : 'sh') + c;
  return symOf ? symOf(c) : c;
}
/* 导出文件名：antitone-dailycut-YYYYMMDD-16x9[-private].mp4 */
export const exportName = (day, aspect, hide, ext = 'mp4') => `antitone-dailycut-${String(day).replace(/-/g, '')}-${aspect.replace(':', 'x')}${hide ? '-private' : ''}.${ext}`;
