/* ================= 放映厅 DAILY CUT v2 · 编导脚本（ver:2）规范化 + 渲染器 + 配乐事件表 =================
   移植 prototypes/film-v2/render/v2film.js（出片原型），视觉语言不变：深空底 + 香槟金 + 红涨绿跌 + 宋体标题 + 颗粒/暗角。
   · normalizeV2(R, {holdings, portfolio})：本地导入的 v2 脚本 → 渲染模型 S（与 film.js 的 v1 模型同形：shots/tts/captions/dur…）；
     持仓镜头用本机真实持仓（按市值前 4），旁白按「组合 vs 上证」在 beat/lag/flat 三句里选一句；无持仓 → 删持仓镜头、其后顺延前移。
   · renderFrameV2(ctx, S, t, o)：t 的纯函数。横屏 1920×1080 = 原型；竖屏 1080×1920 = 横屏画面（离屏渲染，不含字幕/HUD）等比缩放居中，
     上方片名区（DAILY CUT · 日期 / 片名 / 题眼），下方大字字幕。
   · buildEventsV2(S) / voicePlanV2(S)：配乐事件表 + 配音时间表（film-audio.js 按 S.ver 分派）。
   纯函数部分（normalizeV2 / voicePlanV2 / buildEventsV2 / pickPv）导入时不触 DOM：单测经 esbuild 打包后 data URL 导入。 */
import { fmtPct as fmtPctD, sgn, num, wk as wkD, hhmm as hhmmD, dayStart, fmtInt } from './film-data.js';

/* ======================= 数据：v2 脚本 → S ======================= */
export const V2_NAME = { question: '题眼', index: '收盘', trend: '走势', global: '外盘', story: '主线', quote: '原话', chain: '传导', stock: '个股', breadth: '涨跌',
  sectors: '行业', ladder: '涨停', portfolio: '你的持仓', horizon: '明日航标', close: '答案', end: '片尾' };
export const VOFF = .3;   /* 旁白起点 = 镜头起点 + 0.3s */
const DAY_KIND_ZH = { normal: '普通交易日', pre_holiday: '节前最后一日', post_holiday: '节后首日', pre_weekend: '周末前' };
/* 组合 vs 上证：差 > 0.3pt 跑赢 / < −0.3pt 跑输 / 其余相近（按 2 位小数判定，避免浮点边界抖动） */
export function pickPv(pf, sh) {
  if (pf == null || sh == null || !Number.isFinite(pf) || !Number.isFinite(sh)) return 'flat';
  const d = +(pf - sh).toFixed(2);
  return d > .3 ? 'beat' : d < -.3 ? 'lag' : 'flat';
}
export const PV_VERDICT = { beat: '跑赢大盘', lag: '跑输大盘', flat: '与大盘相近' };

export function normalizeV2(raw, { holdings = [], portfolio = null } = {}) {
  const R = raw || {}, D = R.data || {};
  const day = String(R.date || '').slice(0, 10), d0 = dayStart(day);
  const ix = {}; (D.indices || []).forEach(i => { if (i && i.key) ix[i.key] = i; });
  const shPct = ix.sh000001 ? num(ix.sh000001.pct) : null;
  const hs = Array.isArray(holdings) ? holdings : [];
  let pf = portfolio ? num(portfolio.dayPct) : null;
  let yushangEqualWeight = false;
  if (pf == null && hs.length) {
    const v = hs.map(h => num(h.pct)).filter(x => x != null);
    if (v.length) { pf = v.reduce((a, x) => a + x, 0) / v.length; yushangEqualWeight = true; }
  }
  const pv = pf == null || shPct == null ? null : pickPv(pf, shPct);
  const pvText = R.portfolio_variants || {};
  /* 镜头：未知类型 / 无持仓时的持仓镜头剔除；时间线按 dur 从 0 重新累加（删掉的镜头其后整体前移） */
  const shots = []; let acc = 0;
  (R.shots || []).forEach((s, i) => {
    if (!s || !Object.hasOwn(V2_NAME, s.type)) return;
    if (s.type === 'portfolio' && !hs.length) return;
    let dur = num(s.dur); if (dur == null || dur <= 0) { const a = num(s.t0), b = num(s.t1); dur = a != null && b != null && b > a ? b - a : 4.8; }
    const t0 = +acc.toFixed(4); acc += dur;
    shots.push({ ...s, bind: Array.isArray(s.bind) ? s.bind : [], i, id: s.type + i, type: s.type, name: V2_NAME[s.type], t0, t1: +acc.toFixed(4), dur: +dur.toFixed(4) });
  });
  const n = shots.length;
  shots.forEach((s, k) => { s.act = s.type === 'end' ? 0 : k < n * .34 ? 1 : k < n * .72 ? 2 : 3; });
  /* 旁白 / 配音：镜头 i 有旁白 → cap-<i>；持仓镜头 → pv-<beat|lag|flat>（按本机组合选） */
  const captions = {}, capSrc = {}, tts = [];
  for (const s of shots) {
    if (s.type === 'end') continue;
    if (s.type === 'portfolio') {
      const tx = pv ? String(pvText[pv] || '').trim() : ''; if (!tx) continue;
      captions[s.id] = tx; capSrc[s.id] = 'pv';
      tts.push({ shot: s.id, i: s.i, name: 'pv-' + pv, dur: num(s.audio) || 0, buf: null });
    } else if (s.narration && String(s.narration).trim()) {
      captions[s.id] = String(s.narration).trim(); capSrc[s.id] = s.src || 'ai';
      tts.push({ shot: s.id, i: s.i, name: 'cap-' + s.i, dur: num(s.audio) || 0, buf: null });
    }
  }
  const EV = (D.events || []).filter(e => e && num(e.t) != null).slice().sort((a, b) => a.t - b.t);
  const weekday = day ? wkD(d0 + 12 * 3600e3) : '';
  return {
    ver: 2, day, date: day, d0, dayLabel: day ? `${day.replace(/-/g, '.')} ${weekday}` : '', weekday,
    title: String(R.title || '').trim(), question: String(R.question || '').trim(), tagline: String(R.question || '').trim(),
    why: R.why || '', format: R.format || '', mood: R.mood || '', voice: R.voice || '', tempo: num(R.tempo), published: R.published ?? null, generatedAt: R.generated_at || '',
    day_kind: R.day_kind || 'normal', dayKindZh: DAY_KIND_ZH[R.day_kind] || '',
    meta: { dayKind: R.day_kind || 'normal', nextOpen: D.next_open || null, prevTrade: D.prev_trade || null, bpm: 100 },
    D, ix, EV, BEAT: .6, BAR: 2.4, dur: +acc.toFixed(4), shots,
    holdings: hs, portfolio: portfolio || { dayPct: pf, dayPnl: 0, n: hs.length, total: hs.length }, pf, shPct, pv, pvText, yushangEqualWeight,
    captions, capSrc, tts,
  };
}

/* 字幕/配音时间表：起点 = t0 + 0.3s；时长 = 已解码配音 → 脚本 audio → 按字数估 */
function capOf(S, s) {
  if (!s || s.type === 'end') return null;
  const text = S.captions[s.id]; if (!text) return null;
  const v = S.tts.find(x => x.shot === s.id) || null;
  const dur = (v && v.buf && v.buf.duration) || (v && v.dur) || (s.type === 'portfolio' ? 2.5 : [...text].length / 5);
  const t = s.t0 + VOFF;
  return { shot: s.id, text, t, t1: Math.min(s.t1 - .05, t + dur + .35), dur, tts: v };
}
export function voicePlanV2(S) { return S.shots.map(s => capOf(S, s)).filter(Boolean); }

/* ======================= 配乐事件表（原型 buildEvents） ======================= */
const NOTE = n => 440 * Math.pow(2, (n - 69) / 12);
const CH_T = { question: [38, 45, 50], index: [38, 45, 50], trend: [46, 50, 53, 57], global: [50, 53, 57, 64], story: [50, 53, 57, 64], quote: [46, 50, 53, 57],
  chain: [43, 50, 53, 58, 62], stock: [43, 50, 53, 58, 62], breadth: [45, 50, 52, 57], sectors: [45, 50, 52, 57], ladder: [38, 50, 53, 57, 60], portfolio: [41, 48, 52, 57],
  horizon: [48, 52, 55, 62], close: [38, 50, 53, 57, 64], end: [38, 50, 53, 57, 64] };
const ROOT_T = { question: 38, index: 38, trend: 34, global: 38, story: 38, quote: 34, chain: 31, stock: 31, breadth: 33, sectors: 33, ladder: 38, portfolio: 29, horizon: 36, close: 26, end: 26 };
const TRANS = { question: ['cut', 0], index: ['cut', 0], story: ['wipe', .5], quote: ['dip', .4], chain: ['wipe', .5], stock: ['zoom', .45], global: ['slide', .5], trend: ['slide', .5],
  breadth: ['dip', .35], sectors: ['dip', .35], ladder: ['cut', 0], portfolio: ['zoom', .55], horizon: ['slide', .55], close: ['fade', .7], end: ['fade', .7] };
export function buildEventsV2(S) {
  const ev = [], B = S.BEAT;
  S.shots.forEach(s => {
    ev.push({ t: s.t0, type: 'pad', notes: CH_T[s.type] || CH_T.story, dur: s.dur + (s.type === 'end' ? 2.5 : .6), soft: s.type === 'question' });
    if (s.t0 > 0 && (TRANS[s.type] || [])[0] !== 'cut') ev.push({ t: s.t0 - .5, type: 'whoosh', dur: .55 });
    if (s.type === 'question') { ev.push({ t: s.t0, type: 'drone', f: NOTE(26), dur: s.dur }); return; }
    if (s.type === 'index') ev.push({ t: s.t0 + 1.0, type: 'impact' });
    if (s.type === 'end') { ev.push({ t: s.t0, type: 'bell', f: NOTE(74) }); ev.push({ t: s.t0 + .02, type: 'bell', f: NOTE(81), g: .5 }); return; }
    if (s.type === 'close') ev.push({ t: s.t0 + 1.5, type: 'bell', f: NOTE(69), g: .5 });
    const beats = Math.round(s.dur / B), drive = s.type === 'ladder' || s.type === 'breadth', half = ['portfolio', 'horizon', 'close', 'quote'].includes(s.type);
    for (let b = 0; b < beats; b++) { const t = s.t0 + b * B;
      if (b % (half ? 4 : 2) === 0 || drive) ev.push({ t, type: 'kick', g: b === 0 ? 1 : drive ? .7 : .55 });
      if (!half) ev.push({ t: t + B / 2, type: 'bass', f: NOTE((ROOT_T[s.type] || 38) + (b % 4 === 3 ? 7 : 0)), g: drive ? .8 : .55 });
      else if (b % 2 === 1) ev.push({ t, type: 'bass', f: NOTE(ROOT_T[s.type] || 38), g: .45 }); }
    if (s.type === 'portfolio') S.holdings.slice(0, 4).forEach((h, k) => ev.push({ t: s.t0 + .8 + k * .45, type: 'thud', g: .7 }));
    if (s.type === 'chain') for (let k = 0; k < 4; k++) ev.push({ t: s.t0 + .9 + k * .45, type: 'bell', f: NOTE([69, 72, 76, 81][k]), g: .3 });
    if (s.type === 'horizon') for (let k = 0; k < 4; k++) ev.push({ t: s.t0 + .3 + k * .5, type: 'bell', f: NOTE([69, 72, 76, 81][k]), g: .3 });
  });
  return ev.sort((a, b) => a.t - b.t);
}

/* ======================= 渲染（原型 v2film.js） ======================= */
const C = {
  abyss: '#04060C', space: '#080B13', hull: '#0D1320', float: '#121A2A',
  tx: '#E9EFF8', tx2: '#9AA9C0', tx3: '#66768F', tx4: '#46536B',
  gold: '#D9B36C', goldHi: '#F1D9A6', red: '#F2606B', green: '#3ED3A3', cy: '#7FD8FF',
  line: 'rgba(148,180,230,.13)', line2: 'rgba(148,180,230,.24)',
};
const SERIF = '"Songti SC","STSong","Noto Serif SC",serif';
const MONO = '"IBM Plex Mono","SF Mono",Menlo,monospace';
const SANS = '"PingFang SC","Hiragino Sans GB",system-ui,sans-serif';
const ORB = 'Orbitron,"Avenir Next","Space Grotesk",sans-serif';
const W = 1920, H = 1080, M = 120;

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, p) => a + (b - a) * p;
const seg = (u, a, b) => clamp((u - a) / (b - a));
const eo = p => 1 - Math.pow(1 - p, 3);
const eo5 = p => 1 - Math.pow(1 - p, 5);
const ei = p => p * p * p;
const eio = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
const back = p => { const c = 1.6; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); };
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const pc = p => { const s = sgn(p); return s > 0 ? C.red : s < 0 ? C.green : C.tx3; };
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
const fmtPct = p => fmtPctD(p);
const okT = t => t != null && Number.isFinite(+t);
const mdCN = t => { const d = new Date(t + 8 * 3600e3); return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`; };
const wk = t => wkD(t);
const hhmm = t => hhmmD(t);
const dayMs = iso => dayStart(iso);
const ROMAN = ['', 'I', 'II', 'III'];

function T(ctx, s, x, y, o = {}) {
  if (s == null || s === '') return;
  ctx.save();
  if (o.font) ctx.font = o.font;
  ctx.fillStyle = o.color || C.tx; ctx.globalAlpha *= (o.alpha ?? 1);
  ctx.textAlign = o.align || 'left'; ctx.textBaseline = o.base || 'alphabetic';
  if (o.ls) ctx.letterSpacing = o.ls + 'px';
  if (o.glow) { ctx.shadowColor = o.glow; ctx.shadowBlur = o.blur || 24; }
  ctx.fillText(s, x, y);
  ctx.restore();
}
const fnt = (size, fam, w = 400) => `${w} ${size}px ${fam}`;
const tw = (ctx, s, font) => { ctx.font = font; return ctx.measureText(s).width; };
const SEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
function tokenize(s) {
  const raw = SEG ? [...SEG.segment(String(s))].map(x => x.segment) : (String(s).match(/[A-Za-z0-9.%+\-−\/:·]+|./gu) || []);
  const o = []; for (const t of raw) { const pv = o[o.length - 1]; if (pv && /^[%％]$|^[.．]\d/.test(t) && /\d$/.test(pv)) o[o.length - 1] += t; else o.push(t); }
  return o;
}
function wrap(ctx, s, maxW) {
  s = String(s || ''); if (!s) return [];
  const toks = tokenize(s), total = ctx.measureText(s).width, n = Math.ceil(total / maxW);
  const greedy = target => { const out = []; let cur = '';
    for (const tk of toks) { const nx = cur + tk;
      if (ctx.measureText(nx).width > target && cur) { if (/^[，。、：；！？%）」』]/.test(tk)) { cur = nx; continue; } out.push(cur); cur = tk; } else cur = nx; }
    if (cur) out.push(cur); return out; };
  let out = n > 1 ? greedy(Math.min(maxW, total / n * 1.1 + 8)) : greedy(maxW);
  if (out.length > n) out = greedy(maxW);
  return out;
}
function fit(ctx, s, maxW, font) {
  ctx.font = font; s = String(s || '');
  if (ctx.measureText(s).width <= maxW) return s;
  const ch = [...s]; while (ch.length > 1 && ctx.measureText(ch.join('') + '…').width > maxW) ch.pop();
  return ch.join('') + '…';
}
function riseLines(ctx, lines, x, y, lh, size, u, t0, o = {}) {
  lines.forEach((ln, i) => {
    const p = eo5(seg(u, t0 + i * .1, t0 + i * .1 + .7)); if (p <= 0) return;
    ctx.save(); ctx.beginPath(); ctx.rect(x - 10 - (o.align === 'center' ? 1500 : 0), y + i * lh - size * 1.05, 3200, size * 1.4); ctx.clip();
    T(ctx, ln, x, y + i * lh + (1 - p) * size * 1.15, { ...o, alpha: (o.alpha ?? 1) * clamp(p * 1.4) });
    ctx.restore();
  });
}
function typeChars(ctx, s, x, y, u, t0, step, o = {}) {
  if (!s) return 0;
  ctx.save(); ctx.font = o.font; ctx.textBaseline = 'alphabetic';
  const chars = [...s], ws = chars.map(c => ctx.measureText(c).width), tw0 = ws.reduce((a, b) => a + b, 0);
  let cx = o.align === 'center' ? x - tw0 / 2 : x;
  chars.forEach((c, j) => { const p = seg(u, t0 + j * step, t0 + j * step + .5);
    if (p > 0) { ctx.globalAlpha = eo(p) * (o.alpha ?? 1); ctx.fillStyle = o.color || C.tx; if (o.glow) { ctx.shadowColor = o.glow; ctx.shadowBlur = o.blur || 30; } ctx.fillText(c, cx, y + (1 - eo(p)) * 16); }
    cx += ws[j]; });
  ctx.restore(); return tw0;
}
function roll(v, p, dec) { const n = parseFloat(String(v).replace(/[^\d.\-]/g, '')); if (!Number.isFinite(n)) return String(v); const d = dec ?? ((String(v).split('.')[1] || '').length); return (n * eo5(p)).toFixed(d); }
function hair(ctx, x1, y1, x2, y2, color, a = 1, w = 1) { ctx.save(); ctx.globalAlpha *= a; ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.restore(); }
const bars5 = (ctx, x, y, n, a, h = 19) => { for (let i = 0; i < 5; i++) { ctx.fillStyle = i < n ? rgba(C.gold, .9 * a) : rgba('#46536B', .7 * a); ctx.fillRect(x + i * 9, y, 5, h); } };

/* ——— 背景（横屏 1920×1080；竖屏外框另建）——— */
const cache = {};
const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
function bgLayer(w = W, h = H) {
  const k = w + 'x' + h; if (cache[k]) return cache[k];
  const c = mkCanvas(w, h), g = c.getContext('2d');
  g.fillStyle = C.abyss; g.fillRect(0, 0, w, h);
  const L = Math.max(w, h);
  let r = g.createRadialGradient(w * .5, h * .45, 0, w * .5, h * .5, L * .75);
  r.addColorStop(0, 'rgba(18,26,42,.9)'); r.addColorStop(.6, 'rgba(8,11,19,.6)'); r.addColorStop(1, 'rgba(4,6,12,0)');
  g.fillStyle = r; g.fillRect(0, 0, w, h);
  const vg = mkCanvas(w, h), v = vg.getContext('2d');
  r = v.createRadialGradient(w / 2, h / 2, Math.min(w, h) * .35, w / 2, h / 2, L * .78);
  r.addColorStop(0, 'rgba(0,0,0,0)'); r.addColorStop(1, 'rgba(0,0,0,.72)'); v.fillStyle = r; v.fillRect(0, 0, w, h);
  if (!cache.grains) cache.grains = [0, 1, 2, 3].map(s => { const n = mkCanvas(256, 256), x = n.getContext('2d'), im = x.createImageData(256, 256);
    for (let i = 0; i < 65536; i++) { const q = hash(i * 1.37 + s * 9173.1) * 255; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = q; im.data[i * 4 + 3] = 255; } x.putImageData(im, 0, 0); return n; });
  return cache[k] = { bg: c, vig: vg };
}
/* 颗粒 pattern 按 ctx 缓存（跨 context 复用 pattern 不可靠） */
const PATS = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
function grain(ctx, t, w, h) {
  const f = Math.floor(t * 24), gi = f % 4;
  let pats = PATS.get(ctx); if (!pats) PATS.set(ctx, pats = []);
  const pat = pats[gi] || (pats[gi] = ctx.createPattern(cache.grains[gi], 'repeat'));
  ctx.save(); ctx.globalAlpha = .05; ctx.globalCompositeOperation = 'overlay'; ctx.translate((hash(f) * 256) | 0, (hash(f + 5) * 256) | 0); ctx.fillStyle = pat; ctx.fillRect(-256, -256, w + 256, h + 256); ctx.restore();
}
function leak(ctx, t, a = 1, hue = C.gold) {
  const x = W * (.12 + .04 * Math.sin(t * .23)), y = -H * .1;
  const r = ctx.createRadialGradient(x, y, 0, x, y, W * .8);
  r.addColorStop(0, rgba(hue, .10 * a)); r.addColorStop(.35, rgba(hue, .035 * a)); r.addColorStop(1, rgba(hue, 0));
  ctx.fillStyle = r; ctx.fillRect(0, 0, W, H);
}
/* 情绪 → 光漏色 */
const MOOD_HUE = { tense: '#F2606B', uncertain: '#D9B36C', calm: '#7FD8FF', recovering: '#D9B36C', euphoric: '#F1D9A6' };

/* ——— 通用：镜头眉标 + 大字 ——— */
function header(ctx, S, i, u, o = {}) {
  const s = S.shots[i], a = eo(seg(u, .02, .45)), y0 = o.y0 ?? 170;
  T(ctx, `${ROMAN[s.act] || ''}  ·  ${s.type === 'end' ? '' : V2_NAME[s.type] || s.type}`, M, y0, { font: fnt(18, MONO, 500), color: C.gold, alpha: a, ls: 4 });
  hair(ctx, M, y0 + 16, M + 60 * a, y0 + 16, C.gold, .6);
  if (s.onscreen && !o.noTitle) {
    const size = o.size || 64; ctx.font = fnt(size, SERIF, 600);
    const lines = wrap(ctx, s.onscreen, o.maxW || 1100);
    riseLines(ctx, lines.slice(0, 2), M, y0 + 96, size * 1.25, size, u, .08, { font: fnt(size, SERIF, 600), color: o.color || C.tx });
    return y0 + 96 + (Math.min(2, lines.length) - 1) * size * 1.25;
  }
  return y0 + 20;
}

/* ① 题眼 */
function shotQuestion(ctx, S, i, u) {
  const cx = W / 2, cy = H * .47, s = S.shots[i];
  for (let k = 0; k < 4; k++) { const r = 180 + k * 150 + (u * 18) % 150; ctx.save(); ctx.strokeStyle = rgba(C.gold, .07 * (1 - k / 4) * eo(seg(u, 0, 1))); ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy - 20, r, 0, 7); ctx.stroke(); ctx.restore(); }
  T(ctx, '?', cx + 420 - u * 6, cy + 300, { font: fnt(900, SERIF, 400), color: C.gold, align: 'center', alpha: .04 * eo(seg(u, 0, 1)) });
  T(ctx, `DAILY CUT  ·  ${S.date.replace(/-/g, '.')}${S.dayKindZh ? '  ·  ' + S.dayKindZh : ''}`, cx, cy - 190, { font: fnt(20, MONO, 500), color: C.tx3, align: 'center', alpha: eo(seg(u, .1, .6)), ls: 4 });
  const q = s.onscreen || S.question || '', size = [...q].length > 13 ? 88 : 104;
  ctx.font = fnt(size, SERIF, 600); const lines = wrap(ctx, q, 1500);
  lines.forEach((ln, j) => typeChars(ctx, ln, cx, cy + j * size * 1.3 - (lines.length - 1) * size * .65, u, .35 + j * .5, .06, { font: fnt(size, SERIF, 600), color: C.goldHi, align: 'center', glow: rgba(C.gold, .35), blur: 40 }));
  const hw = 420 * eo5(seg(u, 1.2, 2));
  if (hw > 1) { const g = ctx.createLinearGradient(cx - hw, 0, cx + hw, 0); g.addColorStop(0, 'rgba(217,179,108,0)'); g.addColorStop(.5, 'rgba(217,179,108,.8)'); g.addColorStop(1, 'rgba(217,179,108,0)'); ctx.fillStyle = g; ctx.fillRect(cx - hw, cy + 110 + (lines.length - 1) * size * .65, hw * 2, 1); }
  if (S.title) T(ctx, `本期  ${S.title}`, cx, cy + 180 + (lines.length - 1) * size * .65, { font: fnt(34, SERIF), color: C.tx2, align: 'center', alpha: eo(seg(u, 1.4, 2)) });
}

/* ② 指数收盘：纪念碑数字 */
function sparkBg(ctx, series, p, col) {
  const vals = series.map(x => +x[1]), lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * .15 || 1;
  const X = k => -20 + (W + 40) * k / (vals.length - 1), Y = v => H * .22 + H * .55 * (1 - (v - lo + pad) / (hi - lo + 2 * pad));
  const n = Math.max(1, Math.floor(p * (vals.length - 1)));
  ctx.save(); ctx.globalAlpha = .2; ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.beginPath();
  for (let k = 0; k <= n; k++) k ? ctx.lineTo(X(k), Y(vals[k])) : ctx.moveTo(X(k), Y(vals[k])); ctx.stroke(); ctx.restore();
}
function shotIndex(ctx, S, i, u) {
  const m = S.ix.sh000001, cx = W / 2, cy = H * .5, IMP = 1.0;
  const tr = S.D.trend && S.D.trend.sh000001;
  if (m && tr && Array.isArray(tr.series) && tr.series.length > 2) sparkBg(ctx, tr.series, eo(seg(u, .2, 2.5)), pc(m.pct));
  header(ctx, S, i, u, { size: 48 });
  if (!m) return;
  const la = eo(seg(u, .3, .8)), mc = pc(m.pct);
  T(ctx, m.label || '上证指数', cx - 12, cy - 200, { font: fnt(34, SERIF), color: C.tx2, align: 'right', alpha: la });
  if (num(m.price) != null) T(ctx, `${(+m.price).toFixed(2)}` + (num(m.chg) != null ? `  ${m.chg > 0 ? '+' : '−'}${Math.abs(m.chg).toFixed(2)}` : ''), cx + 12, cy - 200, { font: fnt(28, MONO), color: C.tx3, alpha: la });
  const size = 280, pf = seg(u, .55, IMP), after = u - IMP;
  if (pf > 0) {
    const sc = pf < 1 ? lerp(2.6, 1, ei(pf)) : 1 - .045 * Math.sin(Math.min(after, .5) * 18) * Math.exp(-after * 7);
    const shake = after > 0 ? 16 * Math.exp(-after * 8) : 0, f = Math.floor(u * 60);
    ctx.save(); ctx.translate(cx + (hash(f) - .5) * shake, cy + 40 + (hash(f + 99) - .5) * shake); ctx.scale(sc, sc);
    T(ctx, fmtPct(m.pct), 0, size * .36 - 40, { font: fnt(size, MONO, 600), color: mc, align: 'center', alpha: pf < 1 ? ei(pf) : 1, glow: rgba(mc, after > 0 ? .45 + .5 * Math.exp(-after * 4) : .3), blur: 50 });
    ctx.restore();
    if (after > 0) { const r = eo(seg(after, 0, 1.1)) * 1100; ctx.save(); ctx.strokeStyle = rgba(C.goldHi, .45 * (1 - seg(after, 0, 1.1))); ctx.lineWidth = 1.2; ctx.beginPath(); ctx.ellipse(cx, cy + 130, r, r * .08, 0, 0, 7); ctx.stroke(); ctx.restore(); }
  }
  const chips = ['sz399001', 'sz399006', 'sh000300', 'sh000688'].map(k => S.ix[k]).filter(Boolean);
  const cw = Math.min(320, (W - 360) / Math.max(1, chips.length)), x0 = cx - cw * (chips.length - 1) / 2;
  chips.forEach((c, k) => { const p = eo(seg(u, 1.6 + k * .1, 2.2 + k * .1)), x = x0 + k * cw, y = H - 250 + (1 - p) * 20;
    if (k) hair(ctx, x - cw / 2, y - 26, x - cw / 2, y + 20, C.line2, p);
    T(ctx, c.label, x, y - 8, { font: fnt(22, SANS), color: C.tx3, align: 'center', alpha: p });
    T(ctx, fmtPct(c.pct), x, y + 32, { font: fnt(36, MONO, 500), color: pc(c.pct), align: 'center', alpha: p }); });
}

/* ③ 走势：近 20 日收盘 */
function shotTrend(ctx, S, i, u) {
  header(ctx, S, i, u, { size: 56 });
  const TR = S.D.trend || {}, main = TR.sh000001, sub = TR.sz399006;
  const drawSeries = (tr, x, y, w, h, p, big) => {
    const vals = tr.series.map(q => +q[1]), lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * .12 || 1;
    const X = k => x + w * k / (vals.length - 1), Y = v => y + h - (v - lo + pad) / (hi - lo + 2 * pad) * h;
    const col = pc(tr.pct5), n = Math.max(1, Math.floor(p * (vals.length - 1))), fr = p * (vals.length - 1) - n;
    const pts = []; for (let k = 0; k <= n; k++) pts.push([X(k), Y(vals[k])]);
    if (n + 1 < vals.length && fr > 0) pts.push([lerp(X(n), X(n + 1), fr), lerp(Y(vals[n]), Y(vals[n + 1]), fr)]);
    ctx.save(); ctx.beginPath(); ctx.moveTo(pts[0][0], y + h); pts.forEach(q => ctx.lineTo(q[0], q[1])); ctx.lineTo(pts[pts.length - 1][0], y + h); ctx.closePath();
    const g = ctx.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, rgba(col, .18)); g.addColorStop(1, rgba(col, 0)); ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = big ? 3.5 : 2.5; ctx.shadowColor = rgba(col, .6); ctx.shadowBlur = 14; ctx.lineJoin = 'round';
    ctx.beginPath(); pts.forEach((q, k) => k ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.stroke(); ctx.restore();
    const hd = pts[pts.length - 1];
    ctx.save(); ctx.fillStyle = '#fff'; ctx.shadowColor = col; ctx.shadowBlur = 22; ctx.beginPath(); ctx.arc(hd[0], hd[1], big ? 6 : 4, 0, 7); ctx.fill(); ctx.restore();
    T(ctx, String(tr.series[0][0]).slice(5).replace('-', '/'), x, y + h + 34, { font: fnt(17, MONO), color: C.tx4 });
    T(ctx, String(tr.series[tr.series.length - 1][0]).slice(5).replace('-', '/'), x + w, y + h + 34, { font: fnt(17, MONO), color: C.tx4, align: 'right' });
    return { hd, col };
  };
  if (main && Array.isArray(main.series) && main.series.length >= 2) {
    const x = M, y = 400, w = 1080, h = 440, p = eio(seg(u, .3, 2.6));
    T(ctx, `上证指数 · 近 ${main.series.length} 个交易日`, x, y - 26, { font: fnt(22, SANS), color: C.tx3, alpha: eo(seg(u, .2, .6)) });
    const r = drawSeries(main, x, y, w, h, p, true);
    const ta = eo(seg(u, 2.4, 3));
    if (ta > 0 && main.low20) T(ctx, '近 20 日最低', r.hd[0] - 14, r.hd[1] + 44, { font: fnt(24, SANS, 500), color: C.green, align: 'right', alpha: ta });
    if (ta > 0 && main.high20) T(ctx, '近 20 日最高', r.hd[0] - 14, r.hd[1] - 24, { font: fnt(24, SANS, 500), color: C.red, align: 'right', alpha: ta });
  }
  /* 右侧：指标卡 */
  const cards = [];
  if (main) { if (main.streak >= 2) cards.push([`连续 ${main.streak} 日`, main.dir > 0 ? '上涨' : '下跌', main.dir > 0 ? C.red : C.green]);
    if (num(main.pct5) != null) cards.push([fmtPct(main.pct5), '近 5 日累计', pc(main.pct5)]);
    if (num(main.vol_ratio) != null) cards.push([`${main.vol_ratio > 0 ? '+' : '−'}${Math.abs(main.vol_ratio).toFixed(1)}%`, '成交量 vs 前 5 日', C.tx]); }
  if (sub && num(sub.pct5) != null) cards.push([fmtPct(sub.pct5), '创业板 近 5 日', pc(sub.pct5)]);
  cards.slice(0, 4).forEach(([big, lab, col], k) => { const p = eo(seg(u, .8 + k * .18, 1.4 + k * .18)), x = 1340, y = 440 + k * 130;
    T(ctx, lab, x, y - 52, { font: fnt(22, SANS), color: C.tx3, alpha: p });
    T(ctx, big, x + (1 - p) * 20, y + 14, { font: fnt(58, MONO, 600), color: col, alpha: p, glow: rgba(col === C.tx ? '#9AA9C0' : col, .3), blur: 20 }); });
}

/* ④ 外盘 */
function shotGlobal(ctx, S, i, u) {
  header(ctx, S, i, u, { size: 56 });
  const G = (S.D.global || []).filter(g => g && g.label), cols = 3, cw = 520, ch = 210, x0 = M, y0 = 380;
  G.slice(0, 6).forEach((g, k) => {
    const p = eo(seg(u, .35 + k * .12, .95 + k * .12)); if (p <= 0) return;
    const x = x0 + (k % cols) * (cw + 40), y = y0 + Math.floor(k / cols) * (ch + 36) + (1 - p) * 24, col = pc(g.pct);
    ctx.save(); ctx.globalAlpha = p;
    const bg = ctx.createLinearGradient(x, y, x, y + ch); bg.addColorStop(0, rgba(col === C.tx3 ? '#66768F' : col, .10)); bg.addColorStop(1, 'rgba(13,19,32,.2)');
    ctx.fillStyle = bg; ctx.fillRect(x, y, cw, ch); ctx.fillStyle = col; ctx.fillRect(x, y, 3, ch); ctx.restore();
    T(ctx, g.label, x + 30, y + 52, { font: fnt(32, SERIF, 600), color: C.tx, alpha: p });
    T(ctx, `${String(g.date || '').slice(5).replace('-', '/')} ${g.note || ''}`.trim(), x + cw - 24, y + 50, { font: fnt(17, MONO), color: C.tx4, align: 'right', alpha: p });
    T(ctx, fmtPct(g.pct), x + 28, y + 136, { font: fnt(66, MONO, 600), color: col, alpha: p, glow: rgba(col === C.tx3 ? '#66768F' : col, .35), blur: 20 });
    if (num(g.close) != null) T(ctx, (+g.close).toFixed(2), x + cw - 24, y + 132, { font: fnt(24, MONO), color: C.tx3, align: 'right', alpha: p });
    if (num(g.since) != null) T(ctx, `A股休市以来 ${fmtPct(g.since)}`, x + 30, y + ch - 24, { font: fnt(20, SANS), color: pc(g.since), alpha: p * .9 });
  });
}

/* ⑤ 主线新闻 */
function storyOf(S, s) { const id = (s.bind || []).find(b => /^S\d+$/.test(b)); return id && S.D.stories ? S.D.stories[id] || null : null; }
function shotStory(ctx, S, i, u, dur) {
  const s = S.shots[i], st = storyOf(S, s); if (!st || !st.head) return header(ctx, S, i, u);
  const z = 1 + .025 * eio(seg(u, 0, dur)); ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(z, z); ctx.translate(-W / 2, -H / 2);
  const a0 = eo(seg(u, .02, .45));
  T(ctx, `${ROMAN[s.act]}  ·  主线`, M, 170, { font: fnt(18, MONO, 500), color: C.gold, alpha: a0, ls: 4 });
  const tag = st.tag || '';
  T(ctx, tag, M, 232, { font: fnt(34, SERIF), color: C.goldHi, alpha: eo(seg(u, .1, .5)) });
  if (okT(st.t)) T(ctx, `${mdCN(st.t)} ${hhmm(st.t)}`, M + (tag ? tw(ctx, tag, fnt(34, SERIF)) + 24 : 0), 230, { font: fnt(20, MONO), color: C.tx3, alpha: eo(seg(u, .1, .5)) });
  let hs = 72, lines; const colW = 1020;
  for (;;) { ctx.font = fnt(hs, SERIF, 600); lines = wrap(ctx, st.head, colW); if (lines.length <= 3 || hs <= 52) break; hs -= 6; }
  lines = lines.slice(0, 3);
  let y = 330; riseLines(ctx, lines, M, y, hs * 1.28, hs, u, .2, { font: fnt(hs, SERIF, 600), color: C.tx });
  y += (lines.length - 1) * hs * 1.28 + 76;
  if (st.summary) { ctx.font = fnt(30, SANS); const sl = wrap(ctx, st.summary, colW).slice(0, 3); sl.forEach((ln, k) => T(ctx, ln, M, y + k * 46, { font: fnt(30, SANS), color: C.tx2, alpha: eo(seg(u, .7 + k * .1, 1.2 + k * .1)) })); y += sl.length * 46 + 30; }
  (st.also || []).filter(al => al && al.title).slice(0, 2).forEach((al, k) => { const p = eo(seg(u, 1.2 + k * .15, 1.7 + k * .15));
    T(ctx, '同线索', M, y + k * 44, { font: fnt(18, SANS), color: C.gold, alpha: p }); T(ctx, fit(ctx, al.title, colW - 90, fnt(24, SANS)), M + 80, y + k * 44, { font: fnt(24, SANS), color: C.tx3, alpha: p }); });
  const ma = eo(seg(u, 1.4, 1.9)); bars5(ctx, M, 900 - 17, num(st.imp) || 0, ma);
  T(ctx, `重要度 ${st.imp ?? '—'} · ${st.src_n ?? (st.srcs || []).length} 家信源 · ${st.n ?? 0} 条  ${(st.srcs || []).slice(0, 3).join(' / ')}`, M + 58, 900, { font: fnt(18, MONO), color: C.tx3, alpha: ma });
  const sk = st.stock;
  if (sk && !sk.is_index && num(sk.pct) != null) stockCard(ctx, sk, 1300, 360, 500, u, .6);
  ctx.restore();
}
function stockCard(ctx, sk, x, y, w, u, t0) {
  const a = eo(seg(u, t0, t0 + .5)), col = pc(sk.pct);
  ctx.save(); ctx.globalAlpha = a * .9; const g = ctx.createLinearGradient(0, y, 0, y + 340); g.addColorStop(0, rgba(C.gold, .07)); g.addColorStop(1, rgba(C.gold, 0)); ctx.fillStyle = g; ctx.fillRect(x, y, w, 340); ctx.restore();
  hair(ctx, x, y, x + w * eo(seg(u, t0, t0 + .8)), y, C.gold, .5 * a);
  T(ctx, sk.why === '新闻主角' ? '新闻主角' : '主题代表股', x + 28, y + 50, { font: fnt(20, SANS), color: C.tx3, alpha: a });
  T(ctx, sk.name, x + 28, y + 120, { font: fnt(48, SERIF, 600), color: C.tx, alpha: a });
  T(ctx, sk.code, x + 28 + tw(ctx, sk.name || '', fnt(48, SERIF, 600)) + 14, y + 118, { font: fnt(20, MONO), color: C.tx3, alpha: a });
  T(ctx, fmtPct(sk.pct * eo5(seg(u, t0 + .2, t0 + 1.1))), x + 24, y + 250, { font: fnt(104, MONO, 600), color: col, alpha: a, glow: rgba(col, .35), blur: 26 });
  T(ctx, '今日收盘', x + 28, y + 310, { font: fnt(18, MONO), color: C.tx4, alpha: a });
}

/* ⑥ 原话 */
function shotQuote(ctx, S, i, u) {
  const s = S.shots[i], st = storyOf(S, s);
  T(ctx, `${ROMAN[s.act]}  ·  原话`, M, 170, { font: fnt(18, MONO, 500), color: C.gold, alpha: eo(seg(u, 0, .4)), ls: 4 });
  T(ctx, '“', M - 20, 470, { font: fnt(360, SERIF, 400), color: C.gold, alpha: .22 * eo(seg(u, .05, .6)) });
  const q = s.onscreen || (st && st.head) || '';
  const size = [...q].length > 14 ? 76 : 92; ctx.font = fnt(size, SERIF, 600);
  const lines = wrap(ctx, q, 1500);
  lines.forEach((ln, j) => typeChars(ctx, ln, M + 60, 480 + j * size * 1.35, u, .3 + j * .45, .045, { font: fnt(size, SERIF, 600), color: C.tx }));
  if (st) { const a = eo(seg(u, 1.4, 1.9)), y = 480 + (lines.length - 1) * size * 1.35 + 110;
    hair(ctx, M + 60, y - 30, M + 60 + 80 * a, y - 30, C.gold, .7);
    T(ctx, fit(ctx, [st.tag, okT(st.t) ? `${mdCN(st.t)} ${hhmm(st.t)}` : '', (st.srcs || [])[0]].filter(Boolean).join(' · '), 1500, fnt(24, MONO)), M + 60, y + 6, { font: fnt(24, MONO), color: C.tx3, alpha: a }); }
}

/* ⑦ 传导链 */
function shotChain(ctx, S, i, u) {
  const s = S.shots[i], st = storyOf(S, s); header(ctx, S, i, u, { size: 56 });
  if (!st) return;
  const nodes = (st.chain || []).slice(0, 4).map(c => { const m = /^(.*?)(?:（(正向|负向)）)?(?:：(.*))?$/.exec(c) || []; return { name: m[1] || c, dir: m[2] || '', eff: m[3] || '' }; });
  const ex = M, ey = 560, ew = 560;
  const ea = eo(seg(u, .3, .8));
  ctx.save(); ctx.globalAlpha = ea; ctx.fillStyle = 'rgba(217,179,108,.08)'; ctx.fillRect(ex, ey - 120, ew, 240); ctx.strokeStyle = rgba(C.gold, .5); ctx.strokeRect(ex, ey - 120, ew, 240); ctx.restore();
  T(ctx, '事件', ex + 28, ey - 76, { font: fnt(20, SANS), color: C.gold, alpha: ea });
  ctx.font = fnt(38, SERIF, 600); wrap(ctx, st.head, ew - 56).slice(0, 3).forEach((ln, k) => T(ctx, ln, ex + 28, ey - 20 + k * 52, { font: fnt(38, SERIF, 600), color: C.tx, alpha: ea }));
  const n = nodes.length, nx = 900, span = Math.min(170, 640 / Math.max(1, n)), ny0 = ey - span * (n - 1) / 2;
  nodes.forEach((nd, k) => {
    const t0 = .9 + k * .45, p = eo(seg(u, t0, t0 + .6)); if (p <= 0) return;
    const ny = ny0 + k * span, col = nd.dir === '正向' ? C.red : nd.dir === '负向' ? C.green : C.goldHi;
    const sx = ex + ew, sy = ey, mx = lerp(sx, nx - 30, .5);
    const bz = tt => [(1 - tt) * (1 - tt) * sx + 2 * (1 - tt) * tt * mx + tt * tt * (nx - 30), (1 - tt) * (1 - tt) * sy + 2 * (1 - tt) * tt * ny + tt * tt * ny];
    ctx.save(); ctx.strokeStyle = rgba(col, .7); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(sx, sy);
    const steps = 30; for (let q = 1; q <= steps * p; q++) { const [x, y] = bz(q / steps); ctx.lineTo(x, y); }
    ctx.stroke(); ctx.restore();
    const pulse = seg(u, t0 + .6, t0 + 1.4); if (pulse > 0 && pulse < 1) { const [x, y] = bz(pulse);
      ctx.save(); ctx.fillStyle = '#fff'; ctx.shadowColor = col; ctx.shadowBlur = 20; ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.fill(); ctx.restore(); }
    ctx.save(); ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 16; ctx.globalAlpha = p; ctx.beginPath(); ctx.arc(nx - 30, ny, 7, 0, 7); ctx.fill(); ctx.restore();
    T(ctx, nd.name, nx, ny + 4, { font: fnt(40, SERIF, 600), color: C.tx, alpha: p });
    if (nd.dir) T(ctx, nd.dir === '正向' ? '▲ 正向' : '▼ 负向', nx + tw(ctx, nd.name, fnt(40, SERIF, 600)) + 18, ny + 2, { font: fnt(20, SANS, 500), color: col, alpha: p });
    if (nd.eff) T(ctx, fit(ctx, nd.eff, 880, fnt(24, SANS)), nx, ny + 44, { font: fnt(24, SANS), color: C.tx3, alpha: p });
  });
}

/* ⑧ 个股 */
function shotStock(ctx, S, i, u) {
  const s = S.shots[i], st = storyOf(S, s); header(ctx, S, i, u, { size: 56 });
  const sk = st && st.stock; if (!sk || !sk.name) return;
  const a = eo(seg(u, .3, .8)), col = pc(sk.pct), cx = W / 2;
  T(ctx, sk.why === '新闻主角' ? '新闻主角' : '主题代表股', cx, 440, { font: fnt(22, SANS), color: C.tx3, align: 'center', alpha: a, ls: 2 });
  T(ctx, sk.name, cx, 560, { font: fnt(110, SERIF, 700), color: C.tx, align: 'center', alpha: a });
  T(ctx, sk.code, cx, 612, { font: fnt(24, MONO), color: C.tx3, align: 'center', alpha: a });
  if (num(sk.pct) != null) T(ctx, fmtPct(sk.pct * eo5(seg(u, .6, 1.6))), cx, 790, { font: fnt(170, MONO, 600), color: col, align: 'center', alpha: eo(seg(u, .5, .9)), glow: rgba(col, .45), blur: 40 });
  if (st.head) T(ctx, fit(ctx, `关联：${st.head}`, 1400, fnt(24, SANS)), cx, 870, { font: fnt(24, SANS), color: C.tx4, align: 'center', alpha: eo(seg(u, 1.2, 1.7)) });
}

/* ⑨ 涨跌家数：全 A 每格一只 */
function shotBreadth(ctx, S, i, u) {
  const B = S.D.breadth;
  const up = num(B?.up), down = num(B?.down), flat = num(B?.flat);
  if (![up, down, flat].every(n => Number.isInteger(n) && n >= 0) || up + down + flat <= 0 || up + down + flat > 20000) return header(ctx, S, i, u);
  const gx = 60, gy = 96, gw = W - 120, gh = H - 176, total = up + down + flat, cell = Math.sqrt(gw * gh / total) * .995;
  const cols = Math.max(1, Math.floor(gw / cell)), rows = Math.ceil(total / cols), n1 = up, n2 = up + flat;
  const gridA = lerp(1, .3, eo(seg(u, 1.1, 1.7))), front = lerp(-.25, 1.25, eo(seg(u, 0, 1.35))), sz = cell * .64;
  ctx.save();
  for (let k = 0; k < total; k++) { const c = Math.floor(k / rows), r = k % rows, x = gx + c * cell, y = gy + r * cell;
    const f = (x - gx) / gw + (y - gy) / gh * .25, d = front - f; if (d < 0) continue; const gl = d < .06 ? 1 - d / .06 : 0;
    ctx.globalAlpha = Math.min(1, gridA * (.8 + gl * .6)); ctx.fillStyle = gl > .4 ? '#FFFFFF' : k < n1 ? C.red : k < n2 ? '#46536B' : C.green; ctx.fillRect(x, y, sz, sz); }
  ctx.restore();
  const na = eo(seg(u, 1.0, 1.5)), cy = H * .5, rp = seg(u, 1.05, 2.1);
  const sc = ctx.createRadialGradient(W / 2, cy, 0, W / 2, cy, 900); sc.addColorStop(0, `rgba(4,6,12,${.78 * na})`); sc.addColorStop(1, 'rgba(4,6,12,0)'); ctx.fillStyle = sc; ctx.fillRect(0, 0, W, H);
  T(ctx, '上涨', W / 2 - 110, cy - 150, { font: fnt(30, SANS), color: C.tx2, align: 'right', alpha: na });
  T(ctx, roll(up, rp, 0), W / 2 - 110, cy + 20, { font: fnt(190, MONO, 600), color: C.red, align: 'right', alpha: na, glow: rgba(C.red, .4), blur: 30 });
  T(ctx, '下跌', W / 2 + 110, cy - 150, { font: fnt(30, SANS), color: C.tx2, alpha: na });
  T(ctx, roll(down, rp, 0), W / 2 + 110, cy + 20, { font: fnt(190, MONO, 600), color: C.green, alpha: na, glow: rgba(C.green, .4), blur: 30 });
  hair(ctx, W / 2, cy - 170, W / 2, cy + 30, C.gold, .6 * na);
  T(ctx, `平 ${flat}`, W / 2, cy + 70, { font: fnt(22, MONO), color: C.tx3, align: 'center', alpha: na });
  const s = S.shots[i]; if (s.onscreen) typeChars(ctx, s.onscreen, W / 2, cy + 170, u, 1.9, .05, { font: fnt(56, SERIF), color: C.goldHi, align: 'center', alpha: na });
  const bw = 900, bx = W / 2 - bw / 2, by = cy + 222, pr = eo(seg(u, 2.0, 2.8)), wu = bw * up / total, wf = bw * flat / total;
  ctx.globalAlpha = na; ctx.fillStyle = C.red; ctx.fillRect(bx, by, wu * pr, 4); ctx.fillStyle = '#46536B'; ctx.fillRect(bx + wu, by, wf * pr, 4); ctx.fillStyle = C.green; ctx.fillRect(bx + wu + wf, by, (bw - wu - wf) * pr, 4); ctx.globalAlpha = 1;
  T(ctx, `全 A ${fmtInt(total)} 只 · 每一格是一只股票`, W / 2, by + 44, { font: fnt(19, MONO), color: C.tx4, align: 'center', alpha: na * pr });
}

/* ⑩ 行业两端 */
function shotSectors(ctx, S, i, u) {
  const B = S.D.breadth; header(ctx, S, i, u, { size: 56 }); if (!B) return;
  const top = (B.top || []).filter(b => b && b.pct > 0).slice(0, 4), bot = (B.bot || []).filter(b => b && b.pct < 0).slice(0, 4);
  const maxA = Math.max(.01, ...top.map(b => Math.abs(b.pct)), ...bot.map(b => Math.abs(b.pct)));
  const ax = W / 2, span = 640, rowH = 118, y0 = 440, a = eo(seg(u, .2, .6));
  if (B.boards_n) T(ctx, `${B.boards_n} 个行业 · ${B.boards_up ?? '—'} 涨 / ${B.boards_down ?? '—'} 跌`, W - M, 190, { font: fnt(22, MONO), color: C.tx3, align: 'right', alpha: a });
  const draw = (b, side, y, k) => { const p = eo(seg(u, .4 + k * .08, 1.1 + k * .08)); if (p <= 0) return;
    const len = Math.abs(b.pct) / maxA * span * p, col = pc(b.pct);
    const g = ctx.createLinearGradient(ax, 0, ax + side * Math.max(1, len), 0); g.addColorStop(0, rgba(col, .25)); g.addColorStop(1, rgba(col, .95));
    ctx.fillStyle = g; ctx.fillRect(side > 0 ? ax + 4 : ax - 4 - len, y, len, 12);
    T(ctx, b.name, side > 0 ? ax + 6 : ax - 6, y - 18, { font: fnt(34, SERIF, 600), color: C.tx, align: side > 0 ? 'left' : 'right', alpha: p });
    T(ctx, fmtPct(b.pct), side > 0 ? ax + len + 14 : ax - len - 14, y + 13, { font: fnt(28, MONO, 500), color: col, align: side > 0 ? 'left' : 'right', alpha: p });
    if (b.lead) { const nw = tw(ctx, b.name, fnt(34, SERIF, 600)), lab = `${side > 0 ? '龙头' : '跌幅最大'} ${b.lead} ${fmtPct(b.lead_pct)}`;
      T(ctx, lab, side > 0 ? ax + nw + 22 : ax - nw - 22, y - 18, { font: fnt(18, SANS), color: C.tx4, align: side > 0 ? 'left' : 'right', alpha: p }); } };
  top.forEach((b, k) => draw(b, 1, y0 + k * rowH, k)); bot.forEach((b, k) => draw(b, -1, y0 + k * rowH, k));
  hair(ctx, ax, y0 - 70, ax, y0 + rowH * Math.max(top.length, bot.length, 1) - 40, C.gold, .5 * a);
  T(ctx, '领涨 →', ax + 10, y0 - 76, { font: fnt(20, SANS), color: C.red, alpha: a });
  T(ctx, '← 领跌', ax - 10, y0 - 76, { font: fnt(20, SANS), color: C.green, align: 'right', alpha: a });
  if (!top.length) T(ctx, '几乎没有行业收红', ax + 30, y0 + 20, { font: fnt(30, SERIF), color: C.tx3, alpha: eo(seg(u, .6, 1)) });
}

/* ⑪ 涨停 */
function shotLadder(ctx, S, i, u) {
  const Ld = S.D.ladder; header(ctx, S, i, u, { size: 52 }); if (!Ld) return;
  const kp = [['涨停', String(Ld.zt_n ?? '—'), C.red, ''], ['炸板', String(Ld.zb_n ?? '—'), C.green, ''], ...(num(Ld.seal_rate) != null ? [['封板率', (Ld.seal_rate <= 1 ? Ld.seal_rate * 100 : +Ld.seal_rate).toFixed(1), C.tx, '%']] : []), ['最高连板', String(Ld.max_lbc ?? '—'), C.goldHi, '']];
  kp.forEach(([lab, val, col, unit], k) => { const p = eo(seg(u, .3 + k * .08, .8 + k * .08)), x = M + k * 300, y = 400;
    T(ctx, lab, x, y - 62, { font: fnt(22, SANS), color: C.tx3, alpha: p });
    T(ctx, roll(val, seg(u, .3 + k * .08, 1.1 + k * .08), (val.split('.')[1] || '').length) + unit, x, y, { font: fnt(64, MONO, 600), color: col, alpha: p }); });
  const hist = (Ld.hist || []).filter(h => h && num(h.zt_n) != null);
  if (hist.length >= 2) { const hx = W - M - 420, hy = 300, hw = 420, hh = 90, a = eo(seg(u, .4, .9));
    const mx = Math.max(1, ...hist.map(h => h.zt_n)), bw = hw / hist.length;
    T(ctx, `近 ${hist.length} 个交易日涨停家数`, hx, hy - 14, { font: fnt(18, SANS), color: C.tx4, alpha: a });
    hist.forEach((h, k) => { const last = k === hist.length - 1, bh = h.zt_n / mx * hh * eo(seg(u, .5 + k * .03, 1 + k * .03)); ctx.fillStyle = last ? C.gold : 'rgba(148,180,230,.28)'; ctx.fillRect(hx + k * bw, hy + hh + 10 - bh, bw - 5, bh); });
    T(ctx, hist[hist.length - 1].zt_n + ' 家', hx + hw, hy + hh + 38, { font: fnt(16, MONO), color: C.gold, align: 'right', alpha: a }); }
  const lv = (Ld.levels || []).filter(v => v && v.lbc > 0), nL = lv.length; if (!nL) return;
  const base = 960, sw = Math.min(300, (W - M * 2 - 80) / nL), rise = Math.min(90, 420 / nL), x0 = (W - sw * nL) / 2 + 40;
  lv.forEach((s, k) => { const p = back(seg(u, .8 + k * .12, 1.45 + k * .12)); if (p <= 0) return;
    const x = x0 + k * sw, top = base - (k + 1) * rise * Math.min(1, p), lead = s.lbc === Ld.max_lbc && s.lbc > 1, cp = clamp(p);
    const g = ctx.createLinearGradient(0, top, 0, base); g.addColorStop(0, lead ? 'rgba(217,179,108,.22)' : 'rgba(148,180,230,.08)'); g.addColorStop(1, 'rgba(148,180,230,0)');
    ctx.fillStyle = g; ctx.fillRect(x + 2, top, sw - 4, base - top); hair(ctx, x + 2, top, x + sw - 2, top, lead ? C.gold : C.line2, 1, lead ? 2 : 1.5);
    T(ctx, s.lbc === 1 ? '首板' : `${s.lbc} 连板`, x + 16, top - 100, { font: fnt(20, MONO, 500), color: lead ? C.gold : C.tx3, alpha: cp });
    T(ctx, String(s.n ?? (s.names || []).length), x + 14, top - 46, { font: fnt(52, MONO, 600), color: lead ? C.goldHi : C.tx, alpha: cp });
    if (s.lbc > 1 && s.names && s.names.length) T(ctx, fit(ctx, s.names.slice(0, 3).join(' '), sw - 30, fnt(lead ? 30 : 20, SERIF, lead ? 600 : 400)), x + 16, top - 12, { font: fnt(lead ? 30 : 20, SERIF, lead ? 600 : 400), color: lead ? C.goldHi : C.tx2, alpha: cp }); });
}

/* ⑫ 你的持仓（本机真实持仓，按市值前 4；只显示涨跌幅，不显示金额） */
const PL = [['#C9B08A', '#5A4A33'], ['#7C8FB2', '#2A3550'], ['#A89BD0', '#3A3258'], ['#8FBFAE', '#2A4A40']];
const ORBIT = [[180, -.6], [290, 2.3], [400, .9], [400, 3.75]];
function shotPortfolio(ctx, S, i, u) {
  const a = eo(seg(u, 0, .5)), hs = S.holdings.slice(0, 4), s = S.shots[i];
  const total = Math.max(hs.length, (S.portfolio && S.portfolio.total) || 0);
  T(ctx, `${ROMAN[s.act] || ''}  ·  你的持仓`, M, 170, { font: fnt(18, MONO, 500), color: C.gold, alpha: a, ls: 4 });
  T(ctx, `你的持仓 · ${total} 只`, M, 250, { font: fnt(56, SERIF, 600), color: C.tx, alpha: a });
  if (total > hs.length) T(ctx, `按市值前 ${hs.length} 只上镜`, M, 296, { font: fnt(20, SANS), color: C.tx4, alpha: a });
  if (S.pf != null) {
    T(ctx, S.yushangEqualWeight ? '入镜持仓等权（有行情）' : '入镜持仓组合', M, 420, { font: fnt(24, SANS), color: C.tx3, alpha: eo(seg(u, .3, .8)) });
    T(ctx, fmtPct(S.pf * eo5(seg(u, .35, 1.3))), M - 4, 530, { font: fnt(116, MONO, 600), color: pc(S.pf), alpha: eo(seg(u, .3, .7)), glow: rgba(pc(S.pf), .35), blur: 30 });
    const ta = eo(seg(u, 1.1, 1.6));
    if (S.shPct != null) T(ctx, `上证 ${fmtPct(S.shPct)}`, M, 600, { font: fnt(26, MONO), color: C.tx3, alpha: ta });
    T(ctx, S.pv ? PV_VERDICT[S.pv] : '上证数据缺失', M, 660, { font: fnt(40, SERIF, 600), color: S.pv === 'beat' ? C.goldHi : S.pv === 'lag' ? C.tx2 : C.tx, alpha: ta });
  }
  const cx = 1320, cy = 560;
  ctx.save(); ctx.globalAlpha = a;
  [...new Set(ORBIT.slice(0, Math.max(3, hs.length)).map(o => o[0]))].forEach(r => { ctx.strokeStyle = 'rgba(148,180,230,.16)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.ellipse(cx, cy, r, r * .42, -.12, 0, 7); ctx.stroke(); });
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, 60); core.addColorStop(0, 'rgba(241,217,166,.9)'); core.addColorStop(.15, 'rgba(217,179,108,.35)'); core.addColorStop(1, 'rgba(217,179,108,0)');
  ctx.fillStyle = core; ctx.beginPath(); ctx.arc(cx, cy, 60, 0, 7); ctx.fill(); ctx.restore();
  T(ctx, '你', cx, cy + 84, { font: fnt(20, SERIF), color: C.gold, align: 'center', alpha: .8 * a });
  hs.forEach((h, k) => { const [r, an0] = ORBIT[k], an = an0 + u * .05, x = cx + Math.cos(an) * r, y = cy + Math.sin(an) * r * .42;
    const t0 = .8 + k * .45, d = u - t0, p = eo(seg(u, .1 + k * .15, .7 + k * .15)), col = pc(h.pct), rad = 46;
    if (d < 0 && d > -.45) { const q = 1 + d / .45, sx = x + 520 * (1 - q), sy = y - 380 * (1 - q); const g = ctx.createLinearGradient(sx, sy, sx + 180, sy - 130); g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(1, rgba(col, 0)); ctx.strokeStyle = g; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + 180, sy - 130); ctx.stroke(); }
    const jolt = d > 0 ? Math.sin(d * 30) * 12 * Math.exp(-d * 5) : 0, px = x - jolt * .8, py = y + jolt * .6;
    ctx.save(); ctx.globalAlpha = p; const body = ctx.createRadialGradient(px - rad * .4, py - rad * .45, rad * .05, px, py, rad); body.addColorStop(0, PL[k][0]); body.addColorStop(.55, PL[k][1]); body.addColorStop(1, '#0A0E18');
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(px, py, rad, 0, 7); ctx.fill();
    if (d > 0) { const bz = ctx.createRadialGradient(px + rad * .45, py - rad * .35, 0, px + rad * .45, py - rad * .35, rad * .9); bz.addColorStop(0, rgba(col, .55 * Math.max(.35, Math.exp(-d * 1.5)))); bz.addColorStop(1, rgba(col, 0)); ctx.fillStyle = bz; ctx.beginPath(); ctx.arc(px, py, rad, 0, 7); ctx.fill(); }
    ctx.restore();
    const la = eo(seg(u, t0 + .05, t0 + .5)), right = px > cx, lx = px + (right ? rad + 20 : -rad - 20);
    T(ctx, fit(ctx, h.name, 300, fnt(32, SERIF, 600)), lx, py - 6, { font: fnt(32, SERIF, 600), color: C.tx, align: right ? 'left' : 'right', alpha: la });
    T(ctx, fmtPct(h.pct), lx, py + 38, { font: fnt(34, MONO, 600), color: col, align: right ? 'left' : 'right', alpha: la }); });
}

/* ⑬ 明日航标 */
function shotHorizon(ctx, S, i, u, dur) {
  header(ctx, S, i, u, { size: 52 });
  const nxt = S.D.next_open ? dayMs(S.D.next_open) + 9.5 * 3600e3 : null;
  const head = nxt != null ? [{ t: nxt, title: 'A股开盘', sub: `下一交易日 ${mdCN(nxt)} ${wk(nxt)}`, imp: 5, reopen: true }] : [];
  const evs = [...head, ...S.EV.filter(e => (nxt == null || Math.abs(e.t - nxt) > 3600e3) && !e.reopen && e.title)].slice(0, 5);
  if (!evs.length) return;
  const D0 = dayMs(S.date) + 12 * 3600e3, last = Math.max(...evs.map(e => e.t)), D1 = Math.max(D0 + 3 * 86400e3, last + 20 * 3600e3), nDays = Math.min(30, Math.ceil((D1 - D0) / 86400e3));
  const hy = 780, x0 = 180, x1 = W - 180, X = t => lerp(x0, x1, (t - D0) / (D1 - D0)), a = eo(seg(u, 0, .5)), st = Math.min(.55, (dur - 1.2) / Math.max(1, evs.length));
  const pan = lerp(24, -24, eio(seg(u, 0, dur)));
  ctx.save(); ctx.translate(pan, 0);
  const g = ctx.createLinearGradient(0, hy - 200, 0, hy); g.addColorStop(0, 'rgba(217,179,108,0)'); g.addColorStop(1, 'rgba(217,179,108,.07)'); ctx.fillStyle = g; ctx.fillRect(-100, hy - 200, W + 200, 200);
  hair(ctx, -100, hy, W + 100, hy, C.gold, .55 * a);
  for (let d = 0; d <= nDays; d++) { const t = dayMs(S.date) + (d + 1) * 86400e3, x = X(t); if (x < x0 - 40 || x > x1 + 40) continue; hair(ctx, x, hy, x, hy + 14, C.tx3, a); T(ctx, `${mdCN(t + 3600e3)} ${wk(t + 3600e3)}`, x + 8, hy + 38, { font: fnt(18, MONO), color: C.tx4, alpha: a }); }
  /* 标注避让：按真实标签宽度分层，同层框不重叠（含 40px 间隙），也不压到别的桅杆 */
  const lay = [], xs = evs.map(e => X(e.t) + pan);
  evs.forEach((e, k) => {
    const x = xs[k], w = Math.max(tw(ctx, fit(ctx, e.title, 520, fnt(34, SERIF, 600)), fnt(34, SERIF, 600)), e.sub ? tw(ctx, fit(ctx, e.sub, 520, fnt(19, MONO)), fnt(19, MONO)) : 0, 160) + 16;
    let pick = null;
    for (let lv = 0; lv < 4 && !pick; lv++) for (const al of (x > W * .62 ? ['right', 'left'] : ['left', 'right'])) {
      const b0 = al === 'right' ? x - 14 - w : x + 14, b1 = b0 + w;
      if (b0 < 40 || b1 > W - 40) continue;
      if (lay.some(l => l.lv === lv && !(b1 < l.b0 - 40 || b0 > l.b1 + 40))) continue;
      if (lay.some(l => l.lv > lv && l.x > b0 - 12 && l.x < b1 + 12)) continue;
      pick = { x, lv, al, b0, b1 };
    }
    lay.push(pick || { x, lv: Math.min(3, k), al: 'left', b0: x, b1: x + w });
  });
  evs.forEach((e, k) => { const x = X(e.t), p = eo(seg(u, .3 + k * st, .9 + k * st)); if (p <= 0) return;
    const lv = lay[k].lv, hgt = (130 + lv * 135) * p, col = e.reopen ? C.red : e.hol ? C.cy : C.goldHi;
    const bg = ctx.createLinearGradient(0, hy - hgt, 0, hy); bg.addColorStop(0, rgba(col, .9)); bg.addColorStop(1, rgba(col, .1)); ctx.fillStyle = bg; ctx.fillRect(x - 1, hy - hgt, 2, hgt);
    ctx.save(); ctx.shadowColor = col; ctx.shadowBlur = 26; ctx.fillStyle = rgba(col, .6 + .4 * Math.sin((u - k * st) * 6)); ctx.beginPath(); ctx.arc(x, hy - hgt, 7, 0, 7); ctx.fill(); ctx.restore();
    const ty = hy - hgt - 96, al = lay[k].al, tx = al === 'right' ? x - 14 : x + 14;
    T(ctx, `${mdCN(e.t)} ${hhmm(e.t)}`, tx, ty, { font: fnt(19, MONO, 500), color: C.gold, alpha: p, align: al });
    T(ctx, fit(ctx, e.title, 520, fnt(34, SERIF, 600)), tx, ty + 44, { font: fnt(34, SERIF, 600), color: C.tx, alpha: p, align: al });
    if (e.sub) T(ctx, fit(ctx, e.sub, 520, fnt(19, MONO)), tx, ty + 76, { font: fnt(19, MONO), color: C.tx3, alpha: p, align: al }); });
  ctx.restore();
}

/* ⑭ 答案 */
function shotClose(ctx, S, i, u) {
  const s = S.shots[i], cx = W / 2, cy = H * .46;
  const qa = eo(seg(u, 0, .5)) * (1 - .55 * eo(seg(u, 1, 1.8)));
  T(ctx, S.question, cx, cy - 200, { font: fnt(40, SERIF), color: C.tx3, align: 'center', alpha: qa });
  const qw = tw(ctx, S.question, fnt(40, SERIF)), sp = eo(seg(u, .9, 1.6));
  if (sp > 0 && qw > 0) hair(ctx, cx - qw / 2, cy - 214, cx - qw / 2 + qw * sp, cy - 214, C.gold, .7);
  T(ctx, '今天的答案', cx, cy - 110, { font: fnt(20, MONO, 500), color: C.gold, align: 'center', alpha: eo(seg(u, 1.2, 1.7)), ls: 6 });
  const q = s.onscreen || '', size = [...q].length > 12 ? 84 : 100; ctx.font = fnt(size, SERIF, 600);
  wrap(ctx, q, 1500).forEach((ln, j) => typeChars(ctx, ln, cx, cy + 20 + j * size * 1.3, u, 1.5 + j * .4, .06, { font: fnt(size, SERIF, 600), color: C.goldHi, align: 'center', glow: rgba(C.gold, .4), blur: 40 }));
}

/* ⑮ 片尾 */
function shotEnd(ctx, S, i, u, dur, img) {
  const cx = W / 2, cy = H * .44, a = eo(seg(u, 0, .6));
  ctx.save(); ctx.globalAlpha = a;
  if (img && img.complete && img.naturalWidth) { ctx.save(); ctx.shadowColor = 'rgba(127,216,255,.25)'; ctx.shadowBlur = 50; ctx.drawImage(img, cx - 66, cy - 162, 132, 132); ctx.restore(); }
  T(ctx, 'ANTITONE', cx + 16, cy + 76, { font: fnt(64, ORB, 500), color: C.tx, align: 'center', ls: 30 });
  typeChars(ctx, '看见市场的注意力', cx, cy + 148, u, .5, .06, { font: fnt(30, SERIF), color: C.goldHi, align: 'center' });
  T(ctx, `DAILY CUT · ${S.date.replace(/-/g, '.')}`, cx, cy + 214, { font: fnt(18, MONO), color: C.tx4, align: 'center', ls: 3 });
  ctx.restore();
}

const DRAW = { question: shotQuestion, index: shotIndex, trend: shotTrend, global: shotGlobal, story: shotStory, quote: shotQuote, chain: shotChain, stock: shotStock,
  breadth: shotBreadth, sectors: shotSectors, ladder: shotLadder, portfolio: shotPortfolio, horizon: shotHorizon, close: shotClose, end: shotEnd };
function drawShot(ctx, S, i, t, img) {
  const s = S.shots[i], f = DRAW[s.type]; if (!f) return;
  ctx.save();
  try { f(ctx, S, i, t - s.t0, s.dur, img); } catch (e) { if (!drawShot.warned) { drawShot.warned = 1; console.warn('[放映厅 v2] 镜头渲染失败', s.type, e && e.message); } }
  ctx.restore();
}
const shotAt = (S, t) => { const i = S.shots.findIndex(s => t < s.t1); return i < 0 ? S.shots.length - 1 : i; };
/* 缩略图代表帧（相对镜头起点） */
export const THUMB_V2 = { question: 3.2, index: 2.6, trend: 3.4, global: 2.4, story: 2.4, quote: 2.8, chain: 3.4, stock: 2.2, breadth: 2.8, sectors: 2.2, ladder: 2.6, portfolio: 3.2, horizon: 3.2, close: 3.4, end: 1.6 };

/* 横屏合成（1920×1080）：o.hud / o.captions / o.post（暗角+颗粒+收黑） */
function frameLandscape(ctx, S, t, img, o = {}) {
  const lay = bgLayer();
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(lay.bg, 0, 0);
  if (!S.shots.length) return;
  const i = shotAt(S, t), s = S.shots[i], u = t - s.t0, hue = MOOD_HUE[S.mood] || C.gold;
  const [ty, td] = TRANS[s.type] || ['cut', 0];
  leak(ctx, t, 1, hue);
  if (i > 0 && u < td) {
    const p = eio(u / td);
    ctx.save();
    if (ty === 'zoom') { ctx.globalAlpha = 1 - p; ctx.translate(W / 2, H / 2); ctx.scale(1 + p * .15, 1 + p * .15); ctx.translate(-W / 2, -H / 2); }
    if (ty === 'slide') { ctx.translate(0, -p * 120); ctx.globalAlpha = 1 - p; }
    if (ty === 'wipe') ctx.translate(-p * 60, 0);
    if (ty === 'dip' || ty === 'fade') ctx.globalAlpha = 1 - clamp(p * 2);
    drawShot(ctx, S, i - 1, t, img); ctx.restore();
    ctx.save();
    if (ty === 'wipe') { const edge = W * p; ctx.beginPath(); ctx.rect(0, 0, edge, H); ctx.clip(); ctx.drawImage(lay.bg, 0, 0); leak(ctx, t, 1, hue); drawShot(ctx, S, i, t, img); ctx.restore();
      ctx.save(); ctx.fillStyle = C.goldHi; ctx.shadowColor = C.gold; ctx.shadowBlur = 24; ctx.fillRect(edge - 1, 0, 2, H); ctx.restore(); }
    else if (ty === 'zoom' || ty === 'slide') { ctx.globalAlpha = p; if (ty === 'zoom') { ctx.translate(W / 2, H / 2); ctx.scale(.94 + .06 * p, .94 + .06 * p); ctx.translate(-W / 2, -H / 2); } else ctx.translate(0, (1 - p) * 120); drawShot(ctx, S, i, t, img); ctx.restore(); }
    else { ctx.globalAlpha = clamp(p * 2 - 1); drawShot(ctx, S, i, t, img); ctx.restore(); }
  } else drawShot(ctx, S, i, t, img);
  if (s.type === 'index' && u > .95 && u < 1.1) { ctx.fillStyle = `rgba(241,217,166,${.16 * (1 - (u - .95) / .15)})`; ctx.fillRect(0, 0, W, H); }

  /* HUD */
  const hudA = s.type === 'question' ? seg(u, 2, 2.6) : s.type === 'end' ? 1 - seg(u, 0, .4) : 1;
  if (o.hud !== false && hudA > 0) {
    T(ctx, 'ANTITONE', 64, 64, { font: fnt(17, ORB, 500), color: C.tx2, alpha: hudA, ls: 6 });
    ctx.font = fnt(17, ORB, 500); ctx.letterSpacing = '6px'; const bw = ctx.measureText('ANTITONE').width; ctx.letterSpacing = '0px';
    T(ctx, 'DAILY CUT', 64 + bw + 14, 64, { font: fnt(15, MONO, 500), color: C.gold, alpha: hudA, ls: 3 });
    T(ctx, `${S.date.replace(/-/g, '.')} ${S.weekday} · 收盘`, W - 64, 64, { font: fnt(16, MONO), color: C.tx3, align: 'right', alpha: hudA });
    if (S.title) T(ctx, fit(ctx, `本期 · ${S.title}`, 700, fnt(16, SANS)), W - 64 - 300, 64, { font: fnt(16, SANS), color: C.tx4, align: 'right', alpha: hudA });
    const py = H - 28; hair(ctx, 64, py, W - 64, py, C.line, hudA);
    ctx.fillStyle = rgba(C.gold, .75 * hudA); ctx.fillRect(64, py - .5, (W - 128) * t / S.dur, 1.5);
    S.shots.forEach(sh => { if (sh.t0 > 0) { const x = 64 + (W - 128) * sh.t0 / S.dur; ctx.fillStyle = rgba('#9AA9C0', .5 * hudA); ctx.fillRect(x, py - 3, 1, 6); } });
  }
  /* 字幕 */
  const cap = o.captions !== false && capOf(S, s);
  if (cap && t >= cap.t && t < cap.t1) {
    const ca = seg(t, cap.t, cap.t + .2) * (1 - seg(t, cap.t1 - .2, cap.t1)), size = 34, cy = H - 90;
    ctx.font = fnt(size, SANS, 500);
    const lines = ctx.measureText(cap.text).width > W - 280 ? wrap(ctx, cap.text, W - 280) : [cap.text];
    const top = cy - 70 - (lines.length - 1) * size * 1.45;
    const band = ctx.createLinearGradient(0, top, 0, H); band.addColorStop(0, 'rgba(4,6,12,0)'); band.addColorStop(.45, `rgba(4,6,12,${.66 * ca})`); band.addColorStop(1, `rgba(4,6,12,${.66 * ca})`);
    ctx.fillStyle = band; ctx.fillRect(0, top, W, H - top);
    typeLines(ctx, cap, t, lines, W / 2, cy, size, 1.45, ca);
  }
  if (o.post !== false) {
    ctx.drawImage(lay.vig, 0, 0);
    if (o.grain !== false) grain(ctx, t, W, H);
    if (o.fades !== false) fades(ctx, S, t, W, H);
  }
}
/* 字幕打字：速度按配音时长（每行居中按整行宽度定位，打字不抖） */
function typeLines(ctx, cap, t, lines, cx, yLast, size, lh, ca) {
  const len = [...cap.text].length, rate = clamp(len / (cap.dur * .85), 6, 40), nChars = Math.floor((t - cap.t) * rate);
  let used = 0;
  lines.forEach((ln, j) => { const vis = [...ln].slice(0, Math.max(0, nChars - used)).join(''); used += [...ln].length;
    const full = tw(ctx, ln, fnt(size, SANS, 500)); T(ctx, vis, cx - full / 2, yLast - (lines.length - 1 - j) * size * lh, { font: fnt(size, SANS, 500), color: C.tx, alpha: ca }); });
}
function fades(ctx, S, t, w, h) {
  if (t > S.dur - .6) { ctx.fillStyle = `rgba(0,0,0,${seg(t, S.dur - .6, S.dur)})`; ctx.fillRect(0, 0, w, h); }
  if (t < .15) { ctx.fillStyle = '#000'; ctx.globalAlpha = 1 - t / .15; ctx.fillRect(0, 0, w, h); ctx.globalAlpha = 1; }
}

/* 竖屏 1080×1920：上 片名区 / 中 横屏画面（宽 1080 等比，片尾放大到满宽）/ 下 大字字幕 + 进度 */
const PW = 1080, PH = 1920, PM = 72, FS = PW / W, FH = H * FS, FY = 560;
let OFF = null;
function framePortrait(ctx, S, t, img) {
  if (!OFF) OFF = mkCanvas(W, H);
  const g = OFF.getContext('2d');
  frameLandscape(g, S, t, img, { hud: false, captions: false, grain: false, fades: false });
  const lay = bgLayer(PW, PH);
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(lay.bg, 0, 0);
  const i = shotAt(S, t), s = S.shots[i], u = t - s.t0;
  const endP = s.type === 'end' ? eio(seg(u, 0, .9)) : 0;
  if (endP > 0) {   /* 片尾放大时画面上下边缘羽化，融进竖屏底色（不留硬边） */
    const m = g.createLinearGradient(0, 0, 0, H), e = rgba('#000000', 1 - endP);
    m.addColorStop(0, e); m.addColorStop(.22, '#000'); m.addColorStop(.78, '#000'); m.addColorStop(1, e);
    g.save(); g.globalCompositeOperation = 'destination-in'; g.fillStyle = m; g.fillRect(0, 0, W, H); g.restore();
  }
  const hudA = s.type === 'question' ? seg(u, 2, 2.6) : s.type === 'end' ? 1 - seg(u, 0, .4) : 1;
  const topA = s.type === 'question' ? seg(u, 1.2, 2.2) : s.type === 'end' ? 1 - seg(u, 0, .4) : 1;
  /* 画面：片尾放大到 1.0（中心区只有 logo/字标，两侧裁掉的是空背景） */
  const sc = lerp(FS, 1, endP), fw = W * sc, fh = H * sc, cyF = lerp(FY + FH / 2, PH * .47, endP);
  ctx.drawImage(OFF, (PW - fw) / 2, cyF - fh / 2, fw, fh);
  if (topA > 0) { const y0 = cyF - fh / 2, y1 = cyF + fh / 2; hair(ctx, 0, y0, PW, y0, C.line2, topA); hair(ctx, 0, y1, PW, y1, C.line2, topA); }
  /* 顶部片名区 */
  if (hudA > 0) {
    T(ctx, 'ANTITONE', PM, 110, { font: fnt(22, ORB, 500), color: C.tx2, alpha: hudA, ls: 6 });
    ctx.font = fnt(22, ORB, 500); ctx.letterSpacing = '6px'; const bw = ctx.measureText('ANTITONE').width; ctx.letterSpacing = '0px';
    T(ctx, 'DAILY CUT', PM + bw + 16, 110, { font: fnt(19, MONO, 500), color: C.gold, alpha: hudA, ls: 3 });
    T(ctx, `${String(i + 1).padStart(2, '0')} / ${String(S.shots.length).padStart(2, '0')}`, PW - PM, 110, { font: fnt(20, MONO), color: C.tx3, align: 'right', alpha: hudA });
  }
  if (topA > 0) {
    T(ctx, `DAILY CUT  ·  ${S.date.replace(/-/g, '.')} ${S.weekday}${S.dayKindZh ? '  ·  ' + S.dayKindZh : ''}`, PM, 232, { font: fnt(22, MONO, 500), color: C.gold, alpha: topA, ls: 3 });
    let ts = 76, tl; for (;;) { ctx.font = fnt(ts, SERIF, 600); tl = wrap(ctx, S.title || '', PW - PM * 2); if (tl.length <= 1 || ts <= 56) break; ts -= 6; }
    tl = tl.slice(0, 2); tl.forEach((ln, k) => T(ctx, ln, PM, 330 + k * ts * 1.2, { font: fnt(ts, SERIF, 600), color: C.tx, alpha: topA }));
    const qy = 330 + (tl.length - 1) * ts * 1.2 + 84;
    hair(ctx, PM, qy - 44, PM + 60, qy - 44, C.gold, .7 * topA);
    ctx.font = fnt(40, SERIF); const ql = wrap(ctx, S.question || '', PW - PM * 2).slice(0, 2);
    ql.forEach((ln, k) => T(ctx, ln, PM, qy + k * 54, { font: fnt(40, SERIF), color: C.goldHi, alpha: topA * .92 }));
  }
  /* 画面下：章节眉标 + 大字字幕 */
  const yB = FY + FH;
  if (s.type !== 'end' && hudA > 0) {
    const la = hudA * eo(seg(u, .05, .5));
    T(ctx, `${ROMAN[s.act] || ''}${s.act ? '  ·  ' : ''}${V2_NAME[s.type] || ''}`, PM, yB + 86, { font: fnt(22, MONO, 500), color: C.gold, alpha: la, ls: 4 });
    hair(ctx, PM, yB + 104, PM + 60 * la, yB + 104, C.gold, .6);
  }
  const cap = capOf(S, s);
  if (cap && t >= cap.t && t < cap.t1) {
    const ca = seg(t, cap.t, cap.t + .2) * (1 - seg(t, cap.t1 - .2, cap.t1)), size = 50, lh = 1.5;
    ctx.font = fnt(size, SANS, 500);
    const lines = wrap(ctx, cap.text, PW - PM * 2).slice(0, 5);
    typeLines(ctx, cap, t, lines, PW / 2, yB + 210 + (lines.length - 1) * size * lh, size, lh, ca);
  }
  /* 进度条 */
  if (hudA > 0) {
    const py = PH - 64; hair(ctx, PM, py, PW - PM, py, C.line, hudA);
    ctx.fillStyle = rgba(C.gold, .75 * hudA); ctx.fillRect(PM, py - .5, (PW - PM * 2) * t / S.dur, 1.5);
    S.shots.forEach(sh => { if (sh.t0 > 0) { const x = PM + (PW - PM * 2) * sh.t0 / S.dur; ctx.fillStyle = rgba('#9AA9C0', .5 * hudA); ctx.fillRect(x, py - 3, 1, 6); } });
  }
  ctx.drawImage(lay.vig, 0, 0);
  grain(ctx, t, PW, PH);
  fades(ctx, S, t, PW, PH);
}

/* 入口：o = {W, H, img}（竖屏 H > W）；v2 不显示任何金额，o.hide 无需处理 */
export function renderFrameV2(ctx, S, t, o = {}) {
  t = clamp(t, 0, Math.max(0, S.dur - 1e-3));
  if ((o.H || H) > (o.W || W)) return framePortrait(ctx, S, t, o.img);
  frameLandscape(ctx, S, t, o.img, { captions: o.captions });
}
