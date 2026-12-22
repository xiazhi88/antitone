/* ================= 放映厅 DAILY CUT · 渲染器（移植 prototypes/dailycut/film.js 并泛化） =================
   renderFrame(ctx, S, t, o) 是 t 的纯函数：任意时刻可确定性重建（拖动 = 重渲、离线逐帧导出 = 逐 t 调用）。
   1920×1080 / 1080×1920 绝对坐标；字幕、HUD、颗粒全画在同一块 canvas 上（所见即所导）。
   泛化：涨跌配色按真实符号（红涨绿跌，0 = 中性）；主线 1–3 条；指数 chip 0–6 个；行业两端不定长；
   涨停快剪不超镜头 45%；持仓 1–4 只轨道布局；无分时 → 关键数据卡降级；镜头只渲染 S.shots 里存在的。 */
import { fmtPct, fmtChg, fmtInt, hhmm, mdd, wk, sgn, CN_ORD, holdLayout, planetXY, flashCount, flashPick, chapterName, chapterNo, voicePlan } from './film-data.js';
import { renderFrameV2, THUMB_V2 } from './film-v2.js';

export const C = {
  abyss: '#04060C', space: '#080B13', hull: '#0D1320', float: '#121A2A',
  tx: '#E9EFF8', tx2: '#9AA9C0', tx3: '#66768F', tx4: '#46536B',
  gold: '#D9B36C', goldHi: '#F1D9A6', red: '#F2606B', green: '#3ED3A3', cy: '#7FD8FF',
  line: 'rgba(148,180,230,.13)', line2: 'rgba(148,180,230,.24)',
};
const SERIF = '"Songti SC","STSong","Noto Serif SC",serif';
const MONO = '"IBM Plex Mono","SF Mono",Menlo,monospace';
const SANS = '"PingFang SC","Hiragino Sans GB",system-ui,sans-serif';
const ORB = 'Orbitron,"Space Grotesk",sans-serif';

/* ——— 数学 ——— */
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, p) => a + (b - a) * p;
const seg = (u, a, b) => clamp((u - a) / (b - a));
const eo = p => 1 - Math.pow(1 - p, 3);
const eo5 = p => 1 - Math.pow(1 - p, 5);
const ei = p => p * p * p;
const eio = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
const back = p => { const c = 1.6; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); };
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
/* 涨跌色：红涨绿跌，持平中性 */
const pc = p => { const s = sgn(p); return s > 0 ? C.red : s < 0 ? C.green : C.tx3; };
const pcHi = p => { const s = sgn(p); return s > 0 ? C.red : s < 0 ? C.green : C.tx; };
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

/* ——— 文字 ——— */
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
const SEG = (typeof Intl !== 'undefined' && Intl.Segmenter) ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
function mergeNum(tk) { const o = []; for (const t of tk) { const pv = o[o.length - 1]; if (pv && /^[%％]$|^[.．]\d/.test(t) && /\d$/.test(pv)) o[o.length - 1] += t; else o.push(t); } return o; }
/* 财经术语/专名保护词表：分词器不认识的词不许断开 */
const LEX = ['收益率', '美债', '国债', '日债', '英债', '习近平', '特朗普', '华盛顿', '布伦特', '原油', '期货', '涨幅', '跌幅', '非农', '制造业', '国事访问', '霍尔木兹', '美联储', '财政部', '基点', '封板率', '连板', '涨停', '炸板', '解禁', '复市', '中长期', '人民币', '伊朗', '半导体', '英伟达', '央行', '降准', '降息', '证监会', '国务院'];
const LEXRE = new RegExp('(' + LEX.join('|') + ')');
function tokenize(s) {
  const out = [];
  for (const part of String(s).split(LEXRE)) { if (!part) continue; if (LEX.includes(part)) out.push(part); else out.push(...(SEG ? [...SEG.segment(part)].map(x => x.segment) : (part.match(/[A-Za-z0-9.%+\-−\/:·]+|./gu) || []))); }
  return mergeNum(out);
}
/* 中文按词换行：数字/拉丁串不拆、行首不落标点、多行时均衡行宽、避免孤字 */
function wrap(ctx, s, maxW) {
  const toks = tokenize(s);
  const total = ctx.measureText(s).width, n = Math.ceil(total / maxW);
  const greedy = target => {
    const out = []; let cur = '';
    for (const tk of toks) {
      const nx = cur + tk;
      if (ctx.measureText(nx).width > target && cur) {
        if (/^[，。、：；！？%）」』]/.test(tk)) { cur = nx; continue; }
        out.push(cur); cur = tk;
      } else cur = nx;
    }
    if (cur) out.push(cur);
    return out;
  };
  let out = n > 1 ? greedy(Math.min(maxW, total / n * 1.1 + 8)) : greedy(maxW);
  if (out.length > n) out = greedy(maxW);
  if (out.length > 1 && [...out[out.length - 1]].length <= 1) { const a = tokenize(out[out.length - 2]); const mv = a.splice(-1); out[out.length - 2] = a.join(''); out[out.length - 1] = mv.join('') + out[out.length - 1]; }
  return out;
}
/* 单行截断（超宽加省略号） */
function fit(ctx, s, maxW, font) {
  ctx.font = font; s = String(s || '');
  if (ctx.measureText(s).width <= maxW) return s;
  const ch = [...s]; while (ch.length > 1 && ctx.measureText(ch.join('') + '…').width > maxW) ch.pop();
  return ch.join('') + '…';
}
/* 一行里高亮某个片段（关键数字镀金） */
function richLine(ctx, ln, x, y, o, hi, hiP) {
  const i = hi ? ln.indexOf(hi) : -1;
  if (i < 0) return T(ctx, ln, x, y, o);
  ctx.font = o.font;
  const pre = ln.slice(0, i), post = ln.slice(i + hi.length);
  const w1 = ctx.measureText(pre).width, w2 = ctx.measureText(hi).width;
  T(ctx, pre, x, y, o);
  const col = hiP > 0 ? C.goldHi : o.color;
  T(ctx, hi, x + w1, y, { ...o, color: col, glow: hiP > 0 ? rgba(C.gold, .55 * hiP) : null, blur: 28 });
  if (hiP > 0) { ctx.save(); ctx.globalAlpha *= hiP * (o.alpha ?? 1); ctx.fillStyle = C.gold; ctx.fillRect(x + w1, y + 14, w2 * eo(hiP), 2); ctx.restore(); }
  T(ctx, post, x + w1 + w2, y, o);
}
/* 行遮罩上升揭示（kinetic headline） */
function riseLines(ctx, lines, x, y, lh, size, u, t0, o = {}) {
  lines.forEach((ln, i) => {
    const p = eo5(seg(u, t0 + i * .1, t0 + i * .1 + .75));
    if (p <= 0) return;
    ctx.save();
    ctx.beginPath(); ctx.rect(x - 10, y + i * lh - size * 1.05, 3000, size * 1.4); ctx.clip();
    richLine(ctx, ln, x, y + i * lh + (1 - p) * size * 1.15, { ...o, alpha: (o.alpha ?? 1) * clamp(p * 1.4) }, o.hi, o.hiP || 0);
    ctx.restore();
  });
}
/* 逐字显影（衬线副标题） */
function typeChars(ctx, s, x, y, u, t0, step, o = {}) {
  if (!s) return 0;
  ctx.save(); ctx.font = o.font; ctx.textBaseline = 'alphabetic';
  const chars = [...s]; const ws = chars.map(c => ctx.measureText(c).width); const tw0 = ws.reduce((a, b) => a + b, 0);
  let cx = o.align === 'center' ? x - tw0 / 2 : x;
  chars.forEach((c, j) => {
    const p = seg(u, t0 + j * step, t0 + j * step + .55);
    if (p > 0) { ctx.globalAlpha = eo(p) * (o.alpha ?? 1); ctx.fillStyle = o.color || C.tx; ctx.fillText(c, cx, y + (1 - eo(p)) * 16); }
    cx += ws[j];
  });
  ctx.restore();
  return tw0;
}
/* 数字滚动：保持小数位 */
function roll(v, p, dec) { const n = parseFloat(String(v).replace(/[^\d.\-]/g, '')); const d = dec ?? ((String(v).split('.')[1] || '').length); return (n * eo5(p)).toFixed(d); }
function hair(ctx, x1, y1, x2, y2, color, a = 1, w = 1) { ctx.save(); ctx.globalAlpha *= a; ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.restore(); }
const bars5 = (ctx, x, y, n, a, h = 19, right = false) => { for (let i = 0; i < 5; i++) { ctx.fillStyle = i < n ? rgba(C.gold, .9 * a) : rgba('#46536B', .7 * a); ctx.fillRect(right ? x - 5 - i * 9 : x + i * 9, y, 5, h); } };

/* ——— 分时图（A股交易时间轴：午休压缩）——— */
const sessX = (t, d0) => { const m = (t - d0) / 60e3; if (m <= 570) return 0; if (m <= 690) return (m - 570) / 240; if (m < 780) return 120 / 240; return Math.min(1, (m - 780 + 120) / 240); };
function chart(ctx, stock, d0, x, y, w, h, p, o = {}) {
  const pts = stock.pts; if (!pts || pts.length < 2) return null;
  const prev = stock.prev ?? pts[0][1];
  const vals = pts.map(q => q[1]); let lo = Math.min(...vals, prev), hi = Math.max(...vals, prev); const pad = (hi - lo) * .12 || 1; lo -= pad; hi += pad;
  const X = t => x + w * sessX(t, d0), Y = v => y + h - (v - lo) / (hi - lo) * h;
  const col = pc(stock.pct);
  if (!o.noAxis) {
    ctx.save(); ctx.setLineDash([3, 6]); hair(ctx, x, Y(prev), x + w, Y(prev), C.tx3, .55 * (o.alpha ?? 1)); ctx.restore();
    [['09:30', 0], ['11:30/13:00', .5], ['15:00', 1]].forEach(([s, f], i) => T(ctx, s, x + w * f, y + h + 34, { font: fnt(o.axisSize || 17, MONO), color: C.tx4, align: i === 0 ? 'left' : i === 2 ? 'right' : 'center', alpha: o.alpha }));
    if (stock.prev != null) T(ctx, '昨收 ' + prev.toFixed(2), x + w, Y(prev) - 10, { font: fnt(o.axisSize || 17, MONO), color: C.tx4, align: 'right', alpha: o.alpha });
  }
  const n = Math.max(1, Math.floor(p * (pts.length - 1)));
  const frac = p * (pts.length - 1) - n;
  const path = []; for (let i = 0; i <= n && i < pts.length; i++) path.push([X(pts[i][0]), Y(pts[i][1])]);
  if (n + 1 < pts.length && frac > 0) path.push([lerp(X(pts[n][0]), X(pts[n + 1][0]), frac), lerp(Y(pts[n][1]), Y(pts[n + 1][1]), frac)]);
  if (!o.noArea) {
    ctx.save(); ctx.beginPath(); ctx.moveTo(path[0][0], y + h); path.forEach(q => ctx.lineTo(q[0], q[1])); ctx.lineTo(path[path.length - 1][0], y + h); ctx.closePath();
    const top = Math.min(...path.map(q => q[1])); const g2 = ctx.createLinearGradient(0, top, 0, y + h); g2.addColorStop(0, rgba(col, .20 * (o.alpha ?? 1))); g2.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = g2; ctx.fill(); ctx.restore();
  }
  ctx.save(); ctx.globalAlpha *= o.alpha ?? 1; ctx.strokeStyle = col; ctx.lineWidth = o.lw || 3; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.shadowColor = rgba(col, .6); ctx.shadowBlur = 14;
  ctx.beginPath(); path.forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.stroke(); ctx.restore();
  const hd = path[path.length - 1];
  if (!o.noHead) { ctx.save(); ctx.globalAlpha *= o.alpha ?? 1; ctx.fillStyle = '#fff'; ctx.shadowColor = col; ctx.shadowBlur = 22; ctx.beginPath(); ctx.arc(hd[0], hd[1], 5, 0, 7); ctx.fill(); ctx.restore(); }
  return { X, Y, head: hd };
}

/* ——— 背景：深空 + 香槟光漏 ——— */
const cache = {};
function bgLayer(W, H) {
  const k = W + 'x' + H; if (cache[k]) return cache[k];
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.fillStyle = C.abyss; g.fillRect(0, 0, W, H);
  let r = g.createRadialGradient(W * .5, H * .45, 0, W * .5, H * .5, Math.max(W, H) * .75);
  r.addColorStop(0, 'rgba(18,26,42,.9)'); r.addColorStop(.6, 'rgba(8,11,19,.6)'); r.addColorStop(1, 'rgba(4,6,12,0)');
  g.fillStyle = r; g.fillRect(0, 0, W, H);
  const vg = document.createElement('canvas'); vg.width = W; vg.height = H; const v = vg.getContext('2d');
  r = v.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .35, W / 2, H / 2, Math.max(W, H) * .78);
  r.addColorStop(0, 'rgba(0,0,0,0)'); r.addColorStop(1, 'rgba(0,0,0,.72)'); v.fillStyle = r; v.fillRect(0, 0, W, H);
  /* 颗粒：4 张噪声底片，按帧轮换（确定性） */
  const grains = [0, 1, 2, 3].map(s => { const n = document.createElement('canvas'); n.width = n.height = 256; const x = n.getContext('2d'); const im = x.createImageData(256, 256);
    for (let i = 0; i < 256 * 256; i++) { const q = hash(i * 1.37 + s * 9173.1) * 255; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = q; im.data[i * 4 + 3] = 255; } x.putImageData(im, 0, 0); return n; });
  return cache[k] = { bg: c, vig: vg, grains, pats: new WeakMap() };
}
function leak(ctx, W, H, t, a = 1) {
  const x = W * (.12 + .04 * Math.sin(t * .23)), y = -H * .1;
  const r = ctx.createRadialGradient(x, y, 0, x, y, Math.max(W, H) * .8);
  r.addColorStop(0, `rgba(217,179,108,${.10 * a})`); r.addColorStop(.35, `rgba(217,179,108,${.035 * a})`); r.addColorStop(1, 'rgba(217,179,108,0)');
  ctx.fillStyle = r; ctx.fillRect(0, 0, W, H);
}

/* ======================= 镜头 ======================= */

/* ① 冷开场：主指数纪念碑数字（按涨跌着色）+ 宋体副标题 + 其余指数 */
function shotCold(ctx, S, u, L) {
  const { W, H, P } = L, cx = W / 2, cy = P ? H * .43 : H * .47;
  const m = S.cold.main, IMP = 1.2, mc = m ? pcHi(m.pct) : C.tx;
  if (m && m.pts && m.pts.length > 1 && u > IMP - .1) {
    const p = eo(seg(u, IMP, 4.6));
    chart(ctx, { pts: m.pts, prev: m.prev, pct: m.pct }, S.d0, -20, P ? H * .22 : H * .16, W + 40, P ? H * .5 : H * .6, p, { noAxis: true, alpha: .22, lw: 2, noArea: true });
  }
  const gy = cy + (P ? 120 : 150);
  const hw = (P ? 380 : 560) * eo5(seg(u, .15, .9));
  if (hw > 1) { const g = ctx.createLinearGradient(cx - hw, 0, cx + hw, 0); g.addColorStop(0, 'rgba(217,179,108,0)'); g.addColorStop(.5, 'rgba(217,179,108,.8)'); g.addColorStop(1, 'rgba(217,179,108,0)');
    ctx.fillStyle = g; ctx.fillRect(cx - hw, gy, hw * 2, 1); }
  if (m) {
    const la = eo(seg(u, .35, .9));
    T(ctx, m.label, cx - (P ? 8 : 12), cy - (P ? 170 : 215), { font: fnt(34, SERIF, 400), color: C.tx2, align: 'right', alpha: la });
    T(ctx, [m.price != null ? m.price.toFixed(2) : '', fmtChg(m.chg)].filter(Boolean).join('  '), cx + (P ? 8 : 12), cy - (P ? 170 : 215), { font: fnt(P ? 26 : 28, MONO, 400), color: C.tx3, alpha: la });
    /* 纪念碑数字：加速砸下 */
    const size = P ? 200 : 290, pf = seg(u, .7, IMP);
    if (pf > 0) {
      const txt = fmtPct(m.pct), after = u - IMP;
      let sc = pf < 1 ? lerp(2.6, 1, ei(pf)) : 1 - .045 * Math.sin(Math.min(after, .5) * 18) * Math.exp(-after * 7);
      const a = pf < 1 ? ei(pf) * .9 : 1;
      const shake = after > 0 ? 16 * Math.exp(-after * 8) : 0, f = Math.floor(u * 60);
      ctx.save();
      ctx.translate(cx + (hash(f) - .5) * shake, cy + (hash(f + 99) - .5) * shake);
      if (pf < 1) for (let g = 3; g >= 1; g--) { const s2 = sc * (1 + g * .12 * (1 - pf)); ctx.save(); ctx.scale(s2, s2); T(ctx, txt, 0, size * .36, { font: fnt(size, MONO, 600), color: mc, align: 'center', alpha: a * .12 / g }); ctx.restore(); }
      ctx.scale(sc, sc);
      const glowA = after > 0 ? .45 + .5 * Math.exp(-after * 4) : .3;
      T(ctx, txt, 0, size * .36, { font: fnt(size, MONO, 600), color: mc, align: 'center', alpha: a, glow: rgba(mc, glowA * (sgn(m.pct) ? 1 : .4)), blur: 50 });
      ctx.restore();
      if (after > 0) {
        const r = eo(seg(after, 0, 1.1)) * (P ? 700 : 1100);
        ctx.save(); ctx.strokeStyle = rgba(C.goldHi, .45 * (1 - seg(after, 0, 1.1))); ctx.lineWidth = 1.2; ctx.beginPath(); ctx.ellipse(cx, gy, r, r * .08, 0, 0, 7); ctx.stroke(); ctx.restore();
        const fa = Math.exp(-after * 3.5);
        const g = ctx.createLinearGradient(0, 0, W, 0); g.addColorStop(0, 'rgba(241,217,166,0)'); g.addColorStop(.5, `rgba(255,240,210,${.7 * fa})`); g.addColorStop(1, 'rgba(241,217,166,0)');
        ctx.fillStyle = g; ctx.fillRect(0, gy - 1, W, 2);
        for (let i = 0; i < 46; i++) {
          const an = hash(i) * Math.PI * 2, sp = 180 + hash(i + 7) * 520, life = seg(after, 0, .9 + hash(i + 3) * .8);
          if (life >= 1) continue;
          const px = cx + Math.cos(an) * sp * eo(life) * (P ? .7 : 1.2), py = gy - Math.abs(Math.sin(an)) * sp * eo(life) * .22 + life * life * 40;
          ctx.fillStyle = rgba(i % 5 ? mc : C.goldHi, .7 * (1 - life)); ctx.fillRect(px, py, 2, 2);
        }
      }
    }
  }
  typeChars(ctx, L.tagline, cx, m ? cy + (P ? 215 : 250) : cy + 20, u, m ? 1.85 : .6, .075, { font: fnt(P ? 56 : 60, SERIF, 400), color: C.goldHi, align: 'center' });
  /* 其余指数：个数不定（0–6） */
  const chips = S.cold.chips, n = chips.length;
  if (!n) return;
  if (P) {
    const rows = Math.ceil(n / 2);
    chips.forEach((c, i) => {
      const p = eo(seg(u, 2.7 + i * .09, 3.3 + i * .09)), solo = i === n - 1 && n % 2 === 1;
      const x = solo ? cx : i % 2 ? cx + 40 : cx - 40, al = solo ? 'center' : i % 2 ? 'left' : 'right';
      const y = H * (rows > 2 ? .63 : .655) + Math.floor(i / 2) * (rows > 2 ? 96 : 110) + (1 - p) * 20;
      T(ctx, c.label, x, y, { font: fnt(26, SANS), color: C.tx3, align: al, alpha: p });
      T(ctx, fmtPct(c.pct), x, y + 44, { font: fnt(36, MONO, 500), color: pc(c.pct), align: al, alpha: p });
    });
  } else {
    const cw = Math.min(300, (W - 360) / n), x0 = cx - cw * (n - 1) / 2;
    chips.forEach((c, i) => {
      const p = eo(seg(u, 2.7 + i * .09, 3.3 + i * .09)), x = x0 + i * cw, y = H - 250 + (1 - p) * 20;
      if (i) hair(ctx, x - cw / 2, y - 26, x - cw / 2, y + 20, C.line2, p);
      T(ctx, c.label, x, y - 8, { font: fnt(22, SANS), color: C.tx3, align: 'center', alpha: p });
      T(ctx, fmtPct(c.pct), x, y + 30, { font: fnt(32, MONO, 500), color: pc(c.pct), align: 'center', alpha: p });
    });
  }
}

/* ② 主线（1–3 条）：报道节奏织带 */
function loom(ctx, S, k, u, x, y, w, L) {
  const w0 = S.d0 - 9 * 3600e3, w1 = S.d0 + 21 * 3600e3, X = t => x + (t - w0) / (w1 - w0) * w;
  const P = L.P, rowH = P ? 30 : 26, nL = S.lines.length, hh = rowH * nL;
  const s0 = X(S.d0 + 9.5 * 3600e3), s1 = X(S.d0 + 15 * 3600e3);
  ctx.fillStyle = 'rgba(148,180,230,.045)'; ctx.fillRect(s0, y - 14, s1 - s0, hh + 8);
  const labs = [[w0, mdd(w0) + ' 15:00'], [S.d0, '0:00'], [S.d0 + 9.5 * 3600e3, '09:30 开盘'], [S.d0 + 15 * 3600e3, '15:00'], [w1, '21:00']];
  labs.forEach(([t, s], i) => { T(ctx, s, X(t), y + hh + 22, { font: fnt(P ? 17 : 15, MONO), color: C.tx4, align: i === 0 ? 'left' : i === labs.length - 1 ? 'right' : 'center' }); hair(ctx, X(t), y - 14, X(t), y + hh - 6, C.line, 1); });
  T(ctx, '报道节奏', x - 30, y - 30, { font: fnt(P ? 18 : 16, SANS), color: C.tx4 });
  const sweep = eo(seg(u, .2, 2.4));
  S.lines.forEach((l, j) => {
    const yy = y + j * rowH, on = j === k;
    hair(ctx, x, yy, x + w, yy, on ? C.gold : C.tx4, on ? .35 : .18);
    T(ctx, CN_ORD[j], x - 14, yy + 6, { font: fnt(P ? 18 : 16, SERIF), color: on ? C.gold : C.tx4, align: 'right' });
    l.times.forEach(t => {
      const px = X(t); if (px < x || px > x + w) return;
      const vis = on ? (px <= x + w * sweep ? 1 : .15) : .5;
      ctx.save(); ctx.globalAlpha *= vis; ctx.fillStyle = on ? C.goldHi : C.tx3;
      if (on) { ctx.shadowColor = C.gold; ctx.shadowBlur = 10; }
      ctx.beginPath(); ctx.arc(px, yy, on ? 4 : 2.5, 0, 7); ctx.fill(); ctx.restore();
    });
  });
  if (sweep < 1) hair(ctx, x + w * sweep, y - 16, x + w * sweep, y + hh - 4, C.goldHi, .8 * (1 - sweep));
}
const SRC_CLEAN = /\s*7x24.*|快讯|电报|Top Stories|Markets|交易所公告/g;
function shotLine(ctx, S, k, u, L, dur) {
  const { W, H, P } = L, l = S.lines[k]; if (!l) return;
  const z = 1 + .03 * eio(seg(u, 0, dur));
  ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(z, z); ctx.translate(-W / 2, -H / 2);
  T(ctx, CN_ORD[k], P ? W - 30 + u * 5 : 40 - u * 8, P ? 640 : 860, { font: fnt(P ? 560 : 760, SERIF, 400), color: C.gold, align: P ? 'right' : 'left', alpha: .045 * eo(seg(u, 0, .8)) });
  const M = P ? 72 : 120, colW = P ? W - M * 2 : 850, limY = P ? 880 : 790;
  let y = P ? 250 : 196;
  const a0 = eo(seg(u, .05, .5));
  T(ctx, `主线 0${k + 1}`, M, y, { font: fnt(P ? 22 : 20, MONO, 500), color: C.gold, alpha: a0, ls: 3 });
  hair(ctx, M + 132, y - 7, M + 132 + 60 * a0, y - 7, C.gold, .6);
  T(ctx, `/ 0${S.lines.length}`, M + 206, y, { font: fnt(P ? 22 : 20, MONO), color: C.tx4, alpha: a0 });
  y += P ? 66 : 60;
  T(ctx, l.tag, M, y, { font: fnt(P ? 38 : 34, SERIF), color: C.goldHi, alpha: eo(seg(u, .12, .6)) });
  /* 版面预算：标题过长先缩字号，再减「同线索」条数，保证不压到下方织带 */
  let hs = P ? 84 : 80, lines, nAlso = l.also.length;
  const need = () => (P ? 118 : 116) + (lines.length - 1) * hs * 1.3 + (l.deck ? (P ? 66 : 62) : 0) + (nAlso ? (P ? 86 : 80) + (P ? 46 : 42) * nAlso : 0) + (P ? 66 : 60);
  for (;;) { ctx.font = fnt(hs, SERIF, 600); lines = wrap(ctx, l.head, colW); if (y + need() <= limY || hs <= 60) break; hs -= 6; }
  if (lines.length > 3) { lines = lines.slice(0, 3); lines[2] = fit(ctx, lines[2] + '…', colW, fnt(hs, SERIF, 600)); }
  while (nAlso > 0 && y + need() > limY) nAlso--;
  y += P ? 118 : 116;
  riseLines(ctx, lines, M, y, hs * 1.3, hs, u, .22, { font: fnt(hs, SERIF, 600), color: C.tx, hi: l.key.inHead ? l.key.raw : null, hiP: eo(seg(u, 1.05, 1.6)) });
  y += (lines.length - 1) * hs * 1.3;
  if (l.deck) { y += P ? 66 : 62; T(ctx, fit(ctx, l.deck, colW, fnt(P ? 32 : 30, SANS)), M, y, { font: fnt(P ? 32 : 30, SANS), color: C.tx2, alpha: eo(seg(u, .75, 1.2)) }); }
  if (nAlso) {
    y += P ? 86 : 80;
    const aa = eo(seg(u, 1.2, 1.7));
    T(ctx, '同线索', M, y, { font: fnt(P ? 20 : 18, SANS), color: C.gold, alpha: aa });
    hair(ctx, M + (P ? 72 : 64), y - 6, M + colW * .6, y - 6, C.gold, .25 * aa);
    l.also.slice(0, nAlso).forEach((a, i) => {
      const p = eo(seg(u, 1.3 + i * .15, 1.8 + i * .15)), yy = y + (P ? 46 : 42) * (i + 1);
      if (a.t != null) T(ctx, hhmm(a.t), M, yy, { font: fnt(P ? 20 : 18, MONO), color: C.tx4, alpha: p });
      T(ctx, fit(ctx, a.title, colW - (P ? 76 : 70), fnt(P ? 24 : 22, SANS)), M + (P ? 76 : 70) + (1 - p) * 12, yy, { font: fnt(P ? 24 : 22, SANS), color: C.tx2, alpha: p });
    });
    y += (P ? 46 : 42) * nAlso;
  }
  y += P ? 66 : 60;
  const ma = eo(seg(u, 1.5, 2));
  bars5(ctx, M, y - 17, l.impMax, ma);
  const srcNames = l.srcs.map(s => String(s).replace(SRC_CLEAN, '').trim()).filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 4).join(' / ');
  T(ctx, fit(ctx, `重要度 ${l.impMax} · ${l.srcN} 家信源 · ${l.n} 条　${srcNames}`, colW - 58, fnt(P ? 20 : 18, MONO)), M + 58, y, { font: fnt(P ? 20 : 18, MONO), color: C.tx3, alpha: ma });
  /* 右：映射个股分时；无分时 → 关键数据卡 */
  const st = l.stock, cx = P ? M : 1070, cw = P ? W - M * 2 : 730, cy0 = P ? 960 : 236, ch = P ? 260 : 400;
  const ca = eo(seg(u, .45, 1));
  const hasChart = st && st.pts && st.pts.length > 1;
  if (st) {
    T(ctx, st.name, cx, cy0, { font: fnt(P ? 42 : 40, SERIF, 600), color: C.tx, alpha: ca });
    const nw = tw(ctx, st.name, fnt(P ? 42 : 40, SERIF, 600));
    if (!st.isIndex) T(ctx, st.code, cx + nw + 14, cy0, { font: fnt(P ? 20 : 19, MONO), color: C.tx3, alpha: ca });
    if (st.pct != null) T(ctx, fmtPct(st.pct), cx + cw, cy0 + 6, { font: fnt(64, MONO, 600), color: pc(st.pct), align: 'right', alpha: ca, glow: rgba(pc(st.pct), .35), blur: 20 });
    if (l.why) T(ctx, `映射 · ${l.why}`, cx, cy0 + 42, { font: fnt(P ? 22 : 20, SANS), color: C.tx3, alpha: ca });
  }
  if (hasChart) {
    const g = chart(ctx, st, S.d0, cx, cy0 + 96, cw, ch, eio(seg(u, .6, 3.4)), { alpha: ca, axisSize: P ? 18 : 16 });
    if (g && l.repT != null) {
      const tt = l.repT, inS = tt >= S.d0 + 9.5 * 3600e3 && tt <= S.d0 + 15 * 3600e3;
      const mx = inS ? g.X(tt) : cx, ma2 = eo(seg(u, 1.0, 1.5));
      ctx.save(); ctx.setLineDash([2, 5]); hair(ctx, mx, cy0 + 84, mx, cy0 + 96 + ch, C.gold, .6 * ma2); ctx.restore();
      T(ctx, (inS ? '' : tt < S.d0 + 9.5 * 3600e3 ? (tt < S.d0 ? '隔夜 ' : '盘前 ') : '盘后 ') + hhmm(tt) + ' 消息 →', mx + 10, cy0 + 118, { font: fnt(P ? 19 : 17, MONO), color: C.gold, alpha: ma2 });
    }
  } else {
    /* 降级：关键数据卡（服务端 key.raw / 信源数），金色发丝框 */
    const by = st ? cy0 + 110 : cy0, bh = st ? ch - 40 : ch + 60, ka = eo(seg(u, .6, 1.2));
    ctx.save(); ctx.globalAlpha = ka * .9;
    const g = ctx.createLinearGradient(0, by, 0, by + bh); g.addColorStop(0, 'rgba(217,179,108,.07)'); g.addColorStop(1, 'rgba(217,179,108,0)');
    ctx.fillStyle = g; ctx.fillRect(cx, by, cw, bh); ctx.restore();
    hair(ctx, cx, by, cx + cw * eo(seg(u, .6, 1.4)), by, C.gold, .5 * ka);
    const big = l.key.raw || `${l.srcN} 家`, lab = l.key.raw ? (l.key.label || '关键数据') : '信源交叉印证';
    T(ctx, fit(ctx, lab, cw - 56, fnt(P ? 24 : 24, SANS)), cx + 28, by + (P ? 52 : 70), { font: fnt(24, SANS), color: C.tx3, alpha: ka });
    T(ctx, fit(ctx, big, cw - 50, fnt(P ? 88 : 120, MONO, 600)), cx + 22, by + (P ? 146 : 210), { font: fnt(P ? 88 : 120, MONO, 600), color: C.goldHi, alpha: ka, glow: rgba(C.gold, .4), blur: 30 });
    T(ctx, st ? '分时数据暂不可得' : `${l.n} 条快讯 · 重要度 ${l.impMax}`, cx + 28, by + bh - (P ? 18 : 28), { font: fnt(P ? 17 : 16, MONO), color: C.tx4, alpha: ka });
  }
  ctx.restore();
  loom(ctx, S, k, u, M + 30, P ? 1410 : 850, W - M * 2 - 30, L);
}

/* ③ 市场宽度：全 A 每格一只 → 中央数字 → 行业两端 */
function shotBreadth(ctx, S, u, L, dur) {
  const { W, H, P } = L, B = S.breadth; if (!B) return;
  const gx = P ? 40 : 60, gy = P ? 150 : 96, gw = W - gx * 2, gh = H - gy - (P ? 170 : 80);
  const total = Math.max(1, B.total), cell = Math.sqrt(gw * gh / total) * .995;
  const cols = Math.max(1, Math.floor(gw / cell)), rows = Math.ceil(total / cols);
  const n1 = B.up, n2 = B.up + B.flat;
  const two = B.top.length || B.bot.length, pb0 = two ? Math.min(3.4, dur * .47) : 1e9;
  const phaseB = seg(u, pb0, pb0 + .6);
  const gridA = lerp(1, .13, eo(phaseB)) * lerp(1, .38, eo(seg(u, 1.1, 1.7)));
  const front = lerp(-.25, 1.25, eo(seg(u, 0, 1.35)));
  const sz = cell * .64;
  ctx.save();
  for (let i = 0; i < total; i++) {
    let c, r;
    if (P) { r = Math.floor(i / cols); c = i % cols; } else { c = Math.floor(i / rows); r = i % rows; }
    const x = gx + c * cell, y = gy + r * cell;
    const f = P ? (y - gy) / gh + (x - gx) / gw * .25 : (x - gx) / gw + (y - gy) / gh * .25;
    const d = front - f; if (d < 0) continue;
    const glint = d < .06 ? 1 - d / .06 : 0;
    ctx.globalAlpha = Math.min(1, gridA * (.8 + glint * .6));
    ctx.fillStyle = glint > .4 ? '#FFFFFF' : i < n1 ? C.red : i < n2 ? '#46536B' : C.green;
    ctx.fillRect(x, y, sz, sz);
  }
  ctx.restore();
  const na = eo(seg(u, 1.0, 1.5)) * (1 - eo(phaseB));
  if (na > 0) {
    const cy = H * (P ? .44 : .5);
    const sc = ctx.createRadialGradient(W / 2, cy, 0, W / 2, cy, P ? 620 : 900); sc.addColorStop(0, `rgba(4,6,12,${.78 * na})`); sc.addColorStop(1, 'rgba(4,6,12,0)'); ctx.fillStyle = sc; ctx.fillRect(0, 0, W, H);
    const rp = seg(u, 1.05, 2.1);
    if (P) {
      T(ctx, '上涨', W / 2, cy - 330, { font: fnt(30, SANS), color: C.tx2, align: 'center', alpha: na });
      T(ctx, roll(B.up, rp, 0), W / 2, cy - 180, { font: fnt(150, MONO, 600), color: C.red, align: 'center', alpha: na, glow: rgba(C.red, .4), blur: 30 });
      T(ctx, '下跌', W / 2, cy - 40, { font: fnt(30, SANS), color: C.tx2, align: 'center', alpha: na });
      T(ctx, roll(B.down, rp, 0), W / 2, cy + 110, { font: fnt(150, MONO, 600), color: C.green, align: 'center', alpha: na, glow: rgba(C.green, .4), blur: 30 });
      T(ctx, `平盘 ${B.flat}`, W / 2, cy + 190, { font: fnt(26, MONO), color: C.tx3, align: 'center', alpha: na });
      typeChars(ctx, B.ratio, W / 2, cy + 300, u, 1.9, .05, { font: fnt(54, SERIF), color: C.goldHi, align: 'center', alpha: na });
    } else {
      T(ctx, '上涨', W / 2 - 110, cy - 150, { font: fnt(30, SANS), color: C.tx2, align: 'right', alpha: na });
      T(ctx, roll(B.up, rp, 0), W / 2 - 110, cy + 20, { font: fnt(190, MONO, 600), color: C.red, align: 'right', alpha: na, glow: rgba(C.red, .4), blur: 30 });
      T(ctx, '下跌', W / 2 + 110, cy - 150, { font: fnt(30, SANS), color: C.tx2, alpha: na });
      T(ctx, roll(B.down, rp, 0), W / 2 + 110, cy + 20, { font: fnt(190, MONO, 600), color: C.green, alpha: na, glow: rgba(C.green, .4), blur: 30 });
      hair(ctx, W / 2, cy - 170, W / 2, cy + 30, C.gold, .6 * na);
      T(ctx, `平 ${B.flat}`, W / 2, cy + 70, { font: fnt(22, MONO), color: C.tx3, align: 'center', alpha: na });
      typeChars(ctx, B.ratio, W / 2, cy + 170, u, 1.9, .05, { font: fnt(56, SERIF), color: C.goldHi, align: 'center', alpha: na });
      const bw = 900, bx = W / 2 - bw / 2, by = cy + 222, pr = eo(seg(u, 2.0, 2.8));
      const wu = bw * B.up / total, wf = bw * B.flat / total;
      ctx.globalAlpha = na; ctx.fillStyle = C.red; ctx.fillRect(bx, by, wu * pr, 4); ctx.fillStyle = '#46536B'; ctx.fillRect(bx + wu, by, wf * pr, 4); ctx.fillStyle = C.green; ctx.fillRect(bx + wu + wf, by, (bw - wu - wf) * pr, 4); ctx.globalAlpha = 1;
      T(ctx, `全 A ${fmtInt(total)} 只 · 每一格是一只股票`, W / 2, by + 44, { font: fnt(19, MONO), color: C.tx4, align: 'center', alpha: na * pr });
    }
  }
  if (phaseB > 0) {
    const a = eo(phaseB), v = u - pb0, M = P ? 72 : 120;
    T(ctx, '行业两端', M, P ? 260 : 190, { font: fnt(P ? 44 : 40, SERIF), color: C.goldHi, alpha: a });
    T(ctx, `全 A ${fmtInt(total)} 只　${B.up} 涨 / ${B.down} 跌`, M, P ? 310 : 234, { font: fnt(P ? 22 : 20, MONO), color: C.tx3, alpha: a });
    const maxA = Math.max(.01, ...B.top.map(b => Math.abs(b.pct)), ...B.bot.map(b => Math.abs(b.pct)));
    const ax = W / 2, span = P ? 300 : 700, rowH = P ? 108 : 118, y0 = P ? 470 : 360;
    const draw = (b, side, y, i) => {
      const p = eo(seg(v, .25 + i * .07, .95 + i * .07)); if (p <= 0) return;
      const len = Math.abs(b.pct) / maxA * span * p, col = pc(b.pct);
      const g = ctx.createLinearGradient(ax, 0, ax + side * len, 0); g.addColorStop(0, rgba(col === C.tx3 ? '#66768F' : col, .25)); g.addColorStop(1, rgba(col === C.tx3 ? '#66768F' : col, .95));
      ctx.fillStyle = g; ctx.fillRect(side > 0 ? ax + 4 : ax - 4 - len, y, len, 10);
      T(ctx, b.name, side > 0 ? ax + 6 : ax - 6, y - 16, { font: fnt(P ? 30 : 32, SERIF, 600), color: C.tx, align: side > 0 ? 'left' : 'right', alpha: p });
      T(ctx, fmtPct(b.pct), side > 0 ? ax + len + 14 : ax - len - 14, y + 12, { font: fnt(P ? 26 : 28, MONO, 500), color: col, align: side > 0 ? 'left' : 'right', alpha: p });
      const nw = tw(ctx, b.name, fnt(P ? 30 : 32, SERIF, 600));
      if (side > 0 && b.lead) T(ctx, `龙头 ${b.lead} ${b.leadPct != null ? fmtPct(b.leadPct) : ''}`, ax + nw + 22, y - 16, { font: fnt(P ? 19 : 18, SANS), color: C.tx4, alpha: p });
    };
    const nt = B.top.length, nb = B.bot.length;
    if (P) {
      const rowsL = [...B.top.map(b => [b, 1]), ...B.bot.slice().reverse().map(b => [b, -1])];
      rowsL.forEach(([b, s], i) => draw(b, s, y0 + i * rowH + (i >= nt ? 50 : 0), i));
      hair(ctx, ax, y0 - 60, ax, y0 + rowH * (nt + nb) + (nb ? 40 : -40), C.gold, .5 * a);
      if (nt) T(ctx, '领涨', ax + 10, y0 - 70, { font: fnt(22, SANS), color: C.red, alpha: a });
      if (nb) T(ctx, '领跌', ax - 10, y0 + rowH * nt - 30 + (nt ? 0 : -40), { font: fnt(22, SANS), color: C.green, align: 'right', alpha: a });
    } else {
      B.top.forEach((b, i) => draw(b, 1, y0 + i * rowH, i));
      B.bot.forEach((b, i) => draw(b, -1, y0 + i * rowH, i));
      hair(ctx, ax, y0 - 70, ax, y0 + rowH * Math.max(nt, nb) - 40, C.gold, .5 * a);
      if (nt) T(ctx, '领涨 →', ax + 10, y0 - 76, { font: fnt(20, SANS), color: C.red, alpha: a });
      if (nb) T(ctx, '← 领跌', ax - 10, y0 - 76, { font: fnt(20, SANS), color: C.green, align: 'right', alpha: a });
    }
  }
}

/* ④ 涨停快剪 + 天梯 */
function shotLadder(ctx, S, u, L, dur) {
  const { W, H, P } = L, Ld = S.ladder; if (!Ld) return;
  const step = S.BEAT / 4, FL = flashPick(Ld.flash, flashCount(Ld.flash.length, dur, S.BEAT));
  const endA = FL.length ? step * FL.length : 0, M = P ? 72 : 120;
  if (FL.length && u < endA + .25) {
    const i = Math.min(FL.length - 1, Math.floor(u / step)), z = FL[i], lu = u - i * step;
    const out = seg(u, endA, endA + .25);
    ctx.save(); ctx.globalAlpha = 1 - out;
    const cx = W / 2, cy = H * (P ? .45 : .5), R = P ? 420 : 400;
    const hms = z.fbt, mins = +hms.slice(0, 2) * 60 + +hms.slice(2, 4) + +hms.slice(4) / 60;
    const f = clamp((mins <= 690 ? mins - 570 : mins - 660) / 240);
    ctx.strokeStyle = C.line; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.stroke();
    for (let q = 0; q < 48; q++) { const an = -Math.PI / 2 + q / 48 * Math.PI * 2; hair(ctx, cx + Math.cos(an) * (R - (q % 4 ? 8 : 18)), cy + Math.sin(an) * (R - (q % 4 ? 8 : 18)), cx + Math.cos(an) * R, cy + Math.sin(an) * R, C.tx4, .8); }
    ctx.strokeStyle = C.gold; ctx.lineWidth = 3; ctx.shadowColor = C.gold; ctx.shadowBlur = 16; ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2 + .001); ctx.stroke(); ctx.shadowBlur = 0;
    const sc = 1.07 - .07 * eo(seg(lu, 0, step));
    ctx.save(); ctx.translate(cx, cy); ctx.scale(sc, sc);
    const up = z.lbc >= 2;
    const nf = fnt([...z.n].length > 5 ? (P ? 120 : 140) : (P ? 150 : 170), SERIF, 700);
    T(ctx, z.n, 0, 50, { font: nf, color: up ? C.goldHi : C.tx, align: 'center', glow: up ? rgba(C.gold, .5) : null, blur: 30 });
    T(ctx, `${hms.slice(0, 2)}:${hms.slice(2, 4)}:${hms.slice(4)}`, 0, P ? -120 : -135, { font: fnt(34, MONO, 500), color: C.gold, align: 'center', ls: 2 });
    T(ctx, (up ? `${z.lbc} 连板` : '首板') + (z.ind ? '　·　' + z.ind : ''), 0, P ? 140 : 150, { font: fnt(32, SANS), color: up ? C.red : C.tx2, align: 'center' });
    ctx.restore();
    T(ctx, '涨停', M, P ? 250 : 200, { font: fnt(P ? 30 : 28, SERIF), color: C.tx2 });
    /* 名次：服务端给了全天真实名次（rank）就用「名次 / 涨停总数」，否则「序号 / 快剪条数」 */
    const rk = z.rank != null && Ld.ztN ? [z.rank, Ld.ztN] : [i + 1, FL.length];
    const rs = String(rk[0]).padStart(2, '0'), rw = tw(ctx, rs, fnt(96, MONO, 600));
    T(ctx, rs, M, P ? 350 : 300, { font: fnt(96, MONO, 600), color: C.red });
    T(ctx, `/ ${rk[1]}`, M + Math.max(128, rw + 16), P ? 350 : 300, { font: fnt(40, MONO), color: C.tx3 });
    T(ctx, z.rank != null ? '按首次封板时间排序' : `按首次封板时间 · 全天涨停 ${Ld.ztN} 家`, M, P ? 390 : 340, { font: fnt(P ? 20 : 18, SANS), color: C.tx4 });
    for (let j = 1; j <= 6; j++) { const q = FL[i - j]; if (!q) break;
      T(ctx, q.n, W - M, (P ? 250 : 200) + (j - 1) * (P ? 44 : 42), { font: fnt(P ? 26 : 24, SERIF), color: q.lbc > 1 ? C.gold : C.tx3, align: 'right', alpha: .55 - j * .08 }); }
    const fl = Math.exp(-lu * 40) * .10; if (fl > .005) { ctx.fillStyle = `rgba(241,217,166,${fl})`; ctx.fillRect(0, 0, W, H); }
    ctx.restore();
  }
  /* 阶段 B：四数 + 近 N 日 + 天梯 */
  const v = u - endA - (FL.length ? .05 : 0); if (v <= 0) return;
  const a = eo(seg(v, 0, .5));
  const kpis = [['涨停', Ld.ztN != null ? String(Ld.ztN) : null, C.red, ''], ['炸板', Ld.zbN != null ? String(Ld.zbN) : null, C.green, ''],
    ['封板率', Ld.sealRate != null ? Ld.sealRate.toFixed(1) : null, C.tx, '%'], ['连板晋级', Ld.promoted != null ? (Ld.prevN ? `${Ld.promoted}/${Ld.prevN}` : String(Ld.promoted)) : null, C.goldHi, '']].filter(k => k[1] != null);
  kpis.forEach(([lab, val, col, unit], i) => {
    const p = eo(seg(v, .05 + i * .08, .6 + i * .08));
    const x = P ? M + (i % 2) * 470 : M + i * 300, y = P ? 270 + Math.floor(i / 2) * 170 : 210;
    T(ctx, lab, x, y - (P ? 66 : 62), { font: fnt(P ? 26 : 22, SANS), color: C.tx3, alpha: p });
    const txt = /\//.test(val) ? val : roll(val, seg(v, .05 + i * .08, .9 + i * .08), (val.split('.')[1] || '').length);
    T(ctx, txt + unit, x, y, { font: fnt(P ? 78 : 64, MONO, 600), color: col, alpha: p });
  });
  if (Ld.hist.length >= 2) {
    const hx = P ? M : W - M - 420, hy = P ? 640 : 150, hw = 420, hh = P ? 90 : 80;
    const mx = Math.max(1, ...Ld.hist.map(h => h.zt)), bw = hw / Ld.hist.length;
    T(ctx, `近 ${Ld.hist.length} 日涨停家数`, hx, hy - 14, { font: fnt(18, SANS), color: C.tx4, alpha: a });
    Ld.hist.forEach((h, i) => { const last = i === Ld.hist.length - 1; const bh = h.zt / mx * hh * eo(seg(v, .1 + i * .02, .6 + i * .02));
      ctx.fillStyle = last ? C.gold : 'rgba(148,180,230,.28)'; ctx.fillRect(hx + i * bw, hy + hh + 10 - bh, bw - 5, bh); });
    T(ctx, Ld.hist[0].d, hx, hy + hh + 36, { font: fnt(15, MONO), color: C.tx4, alpha: a });
    T(ctx, `${Ld.hist[Ld.hist.length - 1].d} · ${Ld.hist[Ld.hist.length - 1].zt}`, hx + hw, hy + hh + 36, { font: fnt(15, MONO), color: C.gold, align: 'right', alpha: a });
  }
  const lv = Ld.levels, nL = lv.length; if (!nL) return;
  const base = P ? 1600 : 935, sw = P ? (W - M * 2) / nL : Math.min(300, (W - M * 2 - 80) / nL), rise = P ? Math.min(150, 900 / nL) : Math.min(100, 560 / nL), x0 = P ? M : (W - sw * nL) / 2 + 40;
  lv.forEach((s, i) => {
    const p = back(seg(v, .3 + i * .12, .95 + i * .12)); if (p <= 0) return;
    const x = x0 + i * sw, top = base - (i + 1) * rise * Math.min(1, p) - (p > 1 ? (p - 1) * 20 : 0);
    const lead = s.lbc === Ld.maxLbc && s.lbc > 1, cp = clamp(p);
    const g = ctx.createLinearGradient(0, top, 0, base); g.addColorStop(0, lead ? 'rgba(217,179,108,.22)' : 'rgba(148,180,230,.08)'); g.addColorStop(1, 'rgba(148,180,230,0)');
    ctx.fillStyle = g; ctx.fillRect(x + 2, top, sw - 4, base - top);
    hair(ctx, x + 2, top, x + sw - 2, top, lead ? C.gold : C.line2, 1, lead ? 2 : 1.5);
    const cnt = String(s.n);
    T(ctx, s.lbc === 1 ? '首板' : `${s.lbc} 连板`, x + 16, top - (P ? 128 : 120), { font: fnt(P ? 22 : 20, MONO, 500), color: lead ? C.gold : C.tx3, alpha: cp, ls: 1 });
    T(ctx, cnt, x + 14, top - (P ? 62 : 58), { font: fnt(P ? 60 : 56, MONO, 600), color: lead ? C.goldHi : C.tx, alpha: cp, glow: lead ? rgba(C.gold, .5) : null });
    const cw = tw(ctx, cnt, fnt(P ? 60 : 56, MONO, 600));
    T(ctx, '家', x + 20 + cw, top - (P ? 62 : 58), { font: fnt(P ? 22 : 20, SANS), color: C.tx3, alpha: cp });
    if (s.lbc > 1 && s.names.length) {
      const nf = fnt(lead ? 34 : 21, SERIF, lead ? 600 : 400); ctx.font = nf;
      let shown = [], w = 0; for (const nm of s.names) { const ww = ctx.measureText(nm + ' ').width; if (w + ww > sw - 60 && shown.length) break; shown.push(nm); w += ww; }
      const more = s.n - shown.length;
      T(ctx, shown.join(' '), x + 16, top - (P ? 20 : 18), { font: nf, color: lead ? C.goldHi : C.tx2, alpha: cp, glow: lead ? rgba(C.gold, .45) : null });
      if (more > 0) T(ctx, `+${more}`, x + 16 + w, top - (P ? 20 : 18), { font: fnt(P ? 17 : 16, MONO), color: C.tx4, alpha: cp });
    }
    if (s.lbc === 1 && Ld.topInds.length) T(ctx, fit(ctx, `${Ld.topInds.map(q => q[0]).slice(0, 2).join(' · ')} 居多`, sw - 30, fnt(P ? 21 : 19, SANS)), x + 16, top - (P ? 20 : 18), { font: fnt(P ? 21 : 19, SANS), color: C.tx3, alpha: cp });
    if (s.from != null && s.lbc > 1) T(ctx, `晋级 ${s.n}/${s.from}`, x + 16, top + (P ? 30 : 28), { font: fnt(P ? 17 : 16, MONO), color: C.tx4, alpha: cp });
    if (lead) T(ctx, '最高板' + (Ld.leader && Ld.leader.ind ? ' · ' + Ld.leader.ind : ''), x + 16, top + (P ? 58 : 54), { font: fnt(P ? 19 : 18, SANS), color: C.gold, alpha: cp });
  });
}

/* ⑤ 你的持仓：引力场里被撞击的行星（1–4 只，本地拼装，金额可隐藏） */
const PLANET = [['#C9B08A', '#5A4A33'], ['#7C8FB2', '#2A3550'], ['#A89BD0', '#3A3258'], ['#8FC0B6', '#23403E']];
function shotHold(ctx, S, u, L) {
  const { W, H, P } = L, hs = S.holdings, M = P ? 72 : 120, n = hs.length; if (!n) return;
  const pf = S.portfolio, Lo = holdLayout(n, P), { cx, cy } = Lo;
  const a = eo(seg(u, 0, .5));
  T(ctx, '你的持仓', M, P ? 250 : 200, { font: fnt(P ? 44 : 40, SERIF), color: C.goldHi, alpha: a });
  T(ctx, `PORTFOLIO · ${n} POSITION${n > 1 ? 'S' : ''}${pf.total > n ? ` · TOP ${n} OF ${pf.total}` : ''}`, M, P ? 294 : 238, { font: fnt(P ? 19 : 17, MONO), color: C.tx4, alpha: a, ls: 2 });
  T(ctx, n > 1 ? '组合今日' : '今日', M, 380, { font: fnt(P ? 26 : 24, SANS), color: C.tx3, alpha: eo(seg(u, .3, .8)) });
  if (pf.dayPct != null) T(ctx, fmtPct(pf.dayPct * eo5(seg(u, .35, 1.3))), M - 4, 490, { font: fnt(P ? 110 : 116, MONO, 600), color: pc(pf.dayPct), alpha: eo(seg(u, .3, .7)), glow: rgba(pcHi(pf.dayPct) === C.tx ? '#9AA9C0' : pc(pf.dayPct), .35), blur: 30 });
  const amt = L.hide ? '¥ •••••' : `${sgn(pf.dayPnl, 0) < 0 ? '−' : sgn(pf.dayPnl, 0) > 0 ? '+' : ''}¥${fmtInt(Math.abs(pf.dayPnl))}`;
  T(ctx, `今日盈亏 ${amt}`, M, P ? 546 : 548, { font: fnt(P ? 26 : 24, MONO), color: L.hide ? C.tx4 : C.tx2, alpha: eo(seg(u, .6, 1)) });
  if (L.hide) T(ctx, '金额已隐藏', M, 584, { font: fnt(18, SANS), color: C.tx4, alpha: eo(seg(u, .6, 1)) });
  ctx.save(); ctx.globalAlpha = a;
  Lo.orbits.forEach(r => { ctx.strokeStyle = 'rgba(148,180,230,.16)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.ellipse(cx, cy, r, r * Lo.tilt, Lo.rot, 0, 7); ctx.stroke(); });
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, 60); core.addColorStop(0, 'rgba(241,217,166,.9)'); core.addColorStop(.15, 'rgba(217,179,108,.35)'); core.addColorStop(1, 'rgba(217,179,108,0)');
  ctx.fillStyle = core; ctx.beginPath(); ctx.arc(cx, cy, 60, 0, 7); ctx.fill();
  T(ctx, '你', cx, cy + 82, { font: fnt(20, SERIF), color: C.gold, align: 'center', alpha: .8 });
  ctx.restore();
  const maxV = Math.max(1, ...hs.map(h => h.value)), gap = n > 2 ? .45 : .6, cmp = Lo.compact;
  hs.forEach((h, i) => {
    const pl = Lo.planets[i], ang = pl.a + u * .03, [px, py] = planetXY(Lo, pl, ang);
    const rad = Lo.radBase * Math.sqrt(h.value / maxV) + 14, col = pc(h.pct);
    const tImp = .95 + i * gap, d = u - tImp;
    if (d < 0 && d > -.45) { const q = 1 + d / .45; const sx = px + 520 * (1 - q), sy = py - 380 * (1 - q);
      const g = ctx.createLinearGradient(sx, sy, sx + 180, sy - 130); g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(1, rgba(col === C.tx3 ? '#9AA9C0' : col, 0));
      ctx.strokeStyle = g; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + 180, sy - 130); ctx.stroke(); }
    const jolt = d > 0 ? Math.sin(d * 30) * 12 * Math.exp(-d * 5) : 0;
    const x = px - jolt * .8, y = py + jolt * .6;
    const pa = eo(seg(u, .1 + i * .15, .7 + i * .15)), [c0, c1] = PLANET[i % 4];
    ctx.save(); ctx.globalAlpha = pa;
    const body = ctx.createRadialGradient(x - rad * .4, y - rad * .45, rad * .05, x, y, rad);
    body.addColorStop(0, c0); body.addColorStop(.55, c1); body.addColorStop(1, '#0A0E18');
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(x, y, rad, 0, 7); ctx.fill();
    if (d > 0 && sgn(h.pct)) { const bz = ctx.createRadialGradient(x + rad * .45, y - rad * .35, 0, x + rad * .45, y - rad * .35, rad * .9); bz.addColorStop(0, rgba(col, .55 * Math.max(.35, Math.exp(-d * 1.5)))); bz.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = bz; ctx.beginPath(); ctx.arc(x, y, rad, 0, 7); ctx.fill(); }
    ctx.strokeStyle = 'rgba(127,216,255,.35)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(x, y, rad, -2.6, -.6); ctx.stroke();
    ctx.restore();
    if (d > 0 && sgn(h.pct)) for (let k = 0; k < 2; k++) { const q = seg(d, k * .15, 1.1 + k * .15); if (q <= 0 || q >= 1) continue;
      ctx.strokeStyle = rgba(col, .6 * (1 - q)); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x + rad * .45, y - rad * .35, rad * .2 + q * rad * 1.6, 0, 7); ctx.stroke(); }
    if (d > 0 && d < .2) { ctx.fillStyle = `rgba(255,255,255,${.5 * (1 - d / .2)})`; ctx.beginPath(); ctx.arc(x + rad * .45, y - rad * .35, 26, 0, 7); ctx.fill(); }
    /* 标注 */
    const la = eo(seg(u, tImp + .05, tImp + .5)), lb = Lo.labels[i];
    let lx, ly, al = lb.align;
    if (lb.mode === 'adjacent') { lx = lb.side > 0 ? x + rad + 60 : x - rad - 50; ly = y + lb.dy; hair(ctx, lb.side > 0 ? x + rad + 8 : x - rad - 8, y, lb.side > 0 ? lx - 10 : lx + 10, ly - 30, C.tx4, la); }
    else { lx = lb.x; ly = lb.y; }
    if (lb.mode === 'card') {   /* 卡片行：行星底部 → 卡片顶的引线 */
      const ex = lx + 10, ey = ly - 64;
      ctx.save(); ctx.globalAlpha = la * .9; ctx.setLineDash([2, 5]); hair(ctx, x, y + rad + 6, x, y + rad + 26, C.tx4, 1); hair(ctx, x, y + rad + 26, ex, ey, C.tx4, 1); ctx.restore();
      ctx.fillStyle = rgba(C.gold, .8 * la); ctx.beginPath(); ctx.arc(ex, ey, 2.5, 0, 7); ctx.fill();
    }
    const wMax = lb.w || (P ? 470 : 420);
    T(ctx, fit(ctx, h.rawName, wMax, fnt(cmp ? 30 : (P ? 36 : 34), SERIF, 600)), lx, ly - 34, { font: fnt(cmp ? 30 : (P ? 36 : 34), SERIF, 600), color: C.tx, align: al, alpha: la });
    T(ctx, fmtPct(h.pct), lx, ly + (cmp ? 18 : 26), { font: fnt(cmp ? 44 : (P ? 54 : 52), MONO, 600), color: col, align: al, alpha: la });
    const pnl = v => `${sgn(v, 0) < 0 ? '−' : '+'}${fmtInt(Math.abs(v))}`;
    const l1 = L.hide ? '今日 ¥ ••••　浮盈 ••••' : `今日 ${pnl(h.dayPnl)}` + (h.totPnl != null ? `　浮${h.totPnl >= 0 ? '盈' : '亏'} ${pnl(h.totPnl)}` : '');
    T(ctx, l1, lx, ly + (cmp ? 52 : 64), { font: fnt(cmp ? 18 : (P ? 21 : 20), MONO), color: C.tx3, align: al, alpha: la });
    const px2 = h.price != null ? (h.price >= 100 ? h.price.toFixed(1) : h.price.toFixed(2)).replace(/\.0+$/, '') : '—';
    T(ctx, L.hide ? `••• 股 · 成本 ••• · 现价 ${px2}` : `${h.shares} 股 · 成本 ${h.cost != null ? +(+h.cost).toFixed(3) : '—'} · 现价 ${px2}`, lx, ly + (cmp ? 78 : 94), { font: fnt(cmp ? 15 : (P ? 18 : 17), MONO), color: C.tx4, align: al, alpha: la });
    if (h.pts.length > 1) { const sw = cmp ? Math.min(260, wMax - 20) : (P ? 300 : 260);
      chart(ctx, { pts: h.pts, prev: h.prev, pct: h.pct }, S.d0, al === 'right' ? lx - sw : lx, ly + (cmp ? 96 : 116), sw, cmp ? 50 : (P ? 70 : 64), eo(seg(u, tImp + .1, tImp + 1.6)), { noAxis: true, lw: 2, alpha: la, noHead: true }); }
  });
}

/* ⑥ 明日航标（节前 = 节后航标 / 周五 = 下周航标） */
function shotHorizon(ctx, S, u, L, dur) {
  const { W, H, P } = L, Hz = S.horizon, M = P ? 72 : 120; if (!Hz) return;
  const a = eo(seg(u, 0, .5));
  T(ctx, Hz.title, M, P ? 250 : 200, { font: fnt(P ? 44 : 40, SERIF), color: C.goldHi, alpha: a });
  T(ctx, Hz.sub, M, P ? 294 : 240, { font: fnt(P ? 21 : 20, MONO), color: C.tx3, alpha: a });
  const evs = Hz.events, [D0, D1] = Hz.span, st = Math.min(.6, (dur - 1.2) / Math.max(1, evs.length));
  if (!P) {
    const hy = 700, x0 = 180, x1 = W - 180, X = t => lerp(x0, x1, (t - D0) / (D1 - D0));
    const pan = lerp(30, -30, eio(seg(u, 0, dur)));
    ctx.save(); ctx.translate(pan, 0);
    const g = ctx.createLinearGradient(0, hy - 200, 0, hy); g.addColorStop(0, 'rgba(217,179,108,0)'); g.addColorStop(1, 'rgba(217,179,108,.07)'); ctx.fillStyle = g; ctx.fillRect(-100, hy - 200, W + 200, 200);
    hair(ctx, -100, hy, W + 100, hy, C.gold, .55 * a);
    for (let r = 1; r < 7; r++) hair(ctx, x0 - 60 + hash(r) * 200, hy + r * r * 5, x1 + 60 - hash(r + 3) * 200, hy + r * r * 5, C.line2, .5 / r);
    for (let d = 0; d <= Hz.nDays; d++) { const t = D0 + d * 86400e3, x = X(t);
      hair(ctx, x, hy, x, hy + 14, C.tx3, a); T(ctx, `${mdd(t + 3600e3)} ${wk(t + 3600e3)}`, x + 8, hy + 36, { font: fnt(17, MONO), color: C.tx4, alpha: a }); }
    /* 标注避让：依次尝试 左/右 对齐 × 0/1/2 层；标注框不与同层框重叠、不压其它桅杆（x ± 16） */
    const lay = [], boxes = [], xs = evs.map(e => X(e.t));
    evs.forEach((e, i) => {
      const x = xs[i], w = Math.max(tw(ctx, fit(ctx, e.title, 460, fnt(34, SERIF, 600)), fnt(34, SERIF, 600)), tw(ctx, fit(ctx, e.sub, 460, fnt(19, MONO)), fnt(19, MONO)), 150) + 20;
      let pick = null;
      for (let lv = 0; lv < 3 && !pick; lv++) for (const al of ['left', 'right']) {
        const b0 = al === 'right' ? x - 14 - w : x + 14, b1 = b0 + w;
        if (b1 > W - 40 || b0 < 40) continue;
        if (boxes.some(b => b.lv === lv && !(b1 < b.b0 - 24 || b0 > b.b1 + 24))) continue;
        if (xs.some((ox, j) => j !== i && ox > b0 - 16 && ox < b1 + 16)) continue;
        pick = { al, lv, b0, b1 }; break;
      }
      if (!pick) pick = { al: x > W / 2 ? 'right' : 'left', lv: Math.min(2, boxes.length), b0: 0, b1: 0 };
      boxes.push(pick); lay.push(pick);
    });
    evs.forEach((e, i) => {
      const x = X(e.t), p = eo(seg(u, .3 + i * st, .9 + i * st)); if (p <= 0) return;
      const { al, lv } = lay[i];
      const hgt = ((e.reopen ? 130 : Math.max(90, 130 + (e.imp - 3) * 40)) + lv * 130) * p;
      const col = e.reopen ? C.red : C.goldHi;
      const bg = ctx.createLinearGradient(0, hy - hgt, 0, hy); bg.addColorStop(0, rgba(col, .9)); bg.addColorStop(1, rgba(col, .1));
      ctx.fillStyle = bg; ctx.fillRect(x - 1, hy - hgt, 2, hgt);
      ctx.fillStyle = rgba(col, .12); ctx.fillRect(x - 1, hy + 4, 2, hgt * .45);
      const blink = .6 + .4 * Math.sin((u - i * st) * 6);
      ctx.save(); ctx.shadowColor = col; ctx.shadowBlur = 26; ctx.fillStyle = rgba(col, blink); ctx.beginPath(); ctx.arc(x, hy - hgt, 7, 0, 7); ctx.fill(); ctx.restore();
      const tx = al === 'right' ? x - 14 : x + 14, ty = hy - hgt - 110;
      T(ctx, `${mdd(e.t)} ${hhmm(e.t)}`, tx, ty, { font: fnt(19, MONO, 500), color: C.gold, alpha: p, align: al });
      T(ctx, fit(ctx, e.title, 460, fnt(34, SERIF, 600)), tx, ty + 44, { font: fnt(34, SERIF, 600), color: C.tx, alpha: p, align: al });
      T(ctx, fit(ctx, e.sub, 460, fnt(19, MONO)), tx, ty + 78, { font: fnt(19, MONO), color: C.tx3, alpha: p, align: al });
      if (!e.reopen) bars5(ctx, tx, ty - 44, e.imp, p, 14, al === 'right');
    });
    ctx.restore();
  } else {
    const lx = M + 30, y0 = 420, y1 = 1560, Y = t => lerp(y0, y1, (t - D0) / (D1 - D0));
    const g = ctx.createLinearGradient(0, y0, 0, y1); g.addColorStop(0, 'rgba(217,179,108,.7)'); g.addColorStop(1, 'rgba(217,179,108,.05)');
    ctx.fillStyle = g; ctx.fillRect(lx - 1, y0, 2, (y1 - y0) * eo(seg(u, 0, 1.2)));
    for (let d = 0; d < Hz.nDays; d++) { const yy = Y(D0 + d * 86400e3); hair(ctx, lx - 10, yy, lx, yy, C.tx3, a); }
    const ys = []; evs.forEach((e, i) => { ys[i] = Math.max(Y(e.t), i ? ys[i - 1] + 190 : 0); });
    evs.forEach((e, i) => {
      const y = ys[i], p = eo(seg(u, .3 + i * st, .9 + i * st)); if (p <= 0) return;
      if (Math.abs(y - Y(e.t)) > 4) { ctx.save(); ctx.setLineDash([2, 4]); hair(ctx, lx, Y(e.t), lx + 40, y, C.tx4, p); ctx.restore(); }
      const col = e.reopen ? C.red : C.goldHi, blink = .6 + .4 * Math.sin((u - i * st) * 6);
      ctx.save(); ctx.shadowColor = col; ctx.shadowBlur = 24; ctx.fillStyle = rgba(col, blink); ctx.beginPath(); ctx.arc(lx, y, 8, 0, 7); ctx.fill(); ctx.restore();
      hair(ctx, lx + 14, y, lx + 14 + 60 * p, y, col, .6);
      const tx = lx + 100 + (1 - p) * 30;
      T(ctx, `${mdd(e.t)} ${wk(e.t)} ${hhmm(e.t)}`, tx, y - 34, { font: fnt(24, MONO, 500), color: C.gold, alpha: p });
      T(ctx, fit(ctx, e.title, W - tx - 40, fnt(46, SERIF, 600)), tx, y + 20, { font: fnt(46, SERIF, 600), color: C.tx, alpha: p });
      T(ctx, fit(ctx, e.sub, W - tx - 40, fnt(24, MONO)), tx, y + 64, { font: fnt(24, MONO), color: C.tx3, alpha: p });
    });
  }
}

/* ⑦ 片尾 */
function shotEnd(ctx, S, u, L, img) {
  const { W, H, P } = L, cx = W / 2, cy = H * .44;
  const a = eo(seg(u, 0, .6)) * (1 - seg(u, 1.9, 2.4));
  ctx.save(); ctx.globalAlpha = a;
  const s = P ? 150 : 132;
  if (img && img.complete && img.naturalWidth) {
    const oc = cache.logo || (cache.logo = document.createElement('canvas')); oc.width = oc.height = 300; const g2 = oc.getContext('2d');
    g2.clearRect(0, 0, 300, 300); g2.drawImage(img, 0, 0, 300, 300);
    const sx = lerp(-80, 380, seg(u, .35, 1.35));
    const g = g2.createLinearGradient(sx - 60, 0, sx + 60, 60); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(.5, 'rgba(255,255,255,.5)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    g2.globalCompositeOperation = 'source-atop'; g2.fillStyle = g; g2.fillRect(0, 0, 300, 300); g2.globalCompositeOperation = 'source-over';
    ctx.save(); ctx.shadowColor = 'rgba(127,216,255,.25)'; ctx.shadowBlur = 50; ctx.drawImage(oc, cx - s / 2, cy - s - 30, s, s); ctx.restore();
  }
  T(ctx, 'ANTITONE', cx + (P ? 12 : 16), cy + (P ? 80 : 76), { font: fnt(P ? 60 : 64, ORB, 500), color: C.tx, align: 'center', ls: P ? 24 : 30 });
  typeChars(ctx, '看见市场的注意力', cx, cy + (P ? 160 : 148), u, .5, .06, { font: fnt(P ? 34 : 30, SERIF), color: C.goldHi, align: 'center' });
  T(ctx, `DAILY CUT · ${S.day.replace(/-/g, '.')}`, cx, cy + (P ? 230 : 214), { font: fnt(P ? 20 : 18, MONO), color: C.tx4, align: 'center', ls: 3 });
  ctx.restore();
}

/* ======================= 合成 ======================= */
const TRANS = { line0: ['line', .45], line1: ['wipe', .5], line2: ['wipe', .5], breadth: ['dip', .35], ladder: ['cut', 0], hold: ['zoom', .55], horizon: ['slide', .55], end: ['fade', .7] };
function drawShot(ctx, S, i, t, L) {
  const s = S.shots[i], u = t - s.t0;
  switch (s.id) {
    case 'cold': return shotCold(ctx, S, u, L);
    case 'line0': case 'line1': case 'line2': return shotLine(ctx, S, +s.id.slice(4), u, L, s.dur);
    case 'breadth': return shotBreadth(ctx, S, u, L, s.dur);
    case 'ladder': return shotLadder(ctx, S, u, L, s.dur);
    case 'hold': return shotHold(ctx, S, u, L);
    case 'horizon': return shotHorizon(ctx, S, u, L, s.dur);
    case 'end': return shotEnd(ctx, S, u, L, L.img);
  }
}
export function shotAt(S, t) { const i = S.shots.findIndex(s => t < s.t1); return i < 0 ? S.shots.length - 1 : i; }
/* 缩略图代表帧（相对镜头起点） */
export const THUMB_T = { cold: 3.6, line0: 3.4, line1: 3.4, line2: 3.4, breadth: 2.6, ladder: 6.4, hold: 3.6, horizon: 3.8, end: 1.6 };
/* 代表帧：v1 按镜头 id，v2（编导脚本）按镜头类型 */
export const thumbT = (S, s) => S.ver === 2 ? THUMB_V2[s.type] : THUMB_T[s.id];

export function renderFrame(ctx, S, t, o) {
  if (S && S.ver === 2) return renderFrameV2(ctx, S, t, o);   /* v2 编导脚本：独立渲染器（film-v2.js） */
  const W = o.W, H = o.H, P = H > W, L = { W, H, P, hide: o.hide, tagline: o.tagline ?? S.tagline, img: o.img };
  t = clamp(t, 0, Math.max(0, S.dur - 1e-3));
  const lay = bgLayer(W, H);
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  if (!S.shots.length) { ctx.drawImage(lay.bg, 0, 0); return; }
  const i = shotAt(S, t), s = S.shots[i], u = t - s.t0;
  const [ty, td] = TRANS[s.id] || ['cut', 0];
  ctx.drawImage(lay.bg, 0, 0); if (s.id !== 'cold' || t > 1.2) leak(ctx, W, H, t, s.id === 'cold' ? seg(t, 1.2, 3) : 1);
  if (i > 0 && u < td) {
    const p = eio(u / td);
    ctx.save();
    if (ty === 'zoom') { ctx.globalAlpha = 1 - p; ctx.translate(W / 2, H / 2); ctx.scale(1 + p * .15, 1 + p * .15); ctx.translate(-W / 2, -H / 2); }
    if (ty === 'slide') { ctx.translate(0, P ? -p * 200 : -p * 120); ctx.globalAlpha = 1 - p; }
    if (ty === 'wipe' || ty === 'line') ctx.translate(-p * 60, 0);
    if (ty === 'dip' || ty === 'fade') ctx.globalAlpha = 1 - clamp(p * 2);
    drawShot(ctx, S, i - 1, t, L);
    ctx.restore();
    ctx.save();
    if (ty === 'wipe' || ty === 'line') {
      const edge = P ? H * p : W * p;
      ctx.beginPath(); if (P) ctx.rect(0, 0, W, edge); else ctx.rect(0, 0, edge, H); ctx.clip();
      ctx.drawImage(lay.bg, 0, 0); leak(ctx, W, H, t);
      drawShot(ctx, S, i, t, L); ctx.restore();
      ctx.save(); ctx.fillStyle = C.goldHi; ctx.shadowColor = C.gold; ctx.shadowBlur = 24; if (P) ctx.fillRect(0, edge - 1, W, 2); else ctx.fillRect(edge - 1, 0, 2, H); ctx.restore();
    } else if (ty === 'zoom' || ty === 'slide') {
      ctx.globalAlpha = p; if (ty === 'zoom') { ctx.translate(W / 2, H / 2); ctx.scale(.94 + .06 * p, .94 + .06 * p); ctx.translate(-W / 2, -H / 2); } else ctx.translate(0, (1 - p) * (P ? 200 : 120));
      drawShot(ctx, S, i, t, L); ctx.restore();
    } else { ctx.globalAlpha = clamp(p * 2 - 1); drawShot(ctx, S, i, t, L); ctx.restore(); }
  } else drawShot(ctx, S, i, t, L);
  if (s.id === 'ladder' && u < .12) { ctx.fillStyle = `rgba(241,217,166,${.18 * (1 - u / .12)})`; ctx.fillRect(0, 0, W, H); }

  /* ——— 角标 / 章节 / 胶片进度 ——— */
  const hudA = s.id === 'cold' ? seg(t, 3.2, 3.8) : s.id === 'end' ? 1 - seg(u, 0, .4) : 1;
  if (hudA > 0) {
    const M = P ? 56 : 64, y = P ? 96 : 64;
    T(ctx, 'ANTITONE', M, y, { font: fnt(P ? 20 : 17, ORB, 500), color: C.tx2, alpha: hudA, ls: 6 });
    ctx.font = fnt(P ? 20 : 17, ORB, 500); ctx.letterSpacing = '6px'; const bw = ctx.measureText('ANTITONE').width; ctx.letterSpacing = '0px';
    T(ctx, 'DAILY CUT', M + bw + 14, y, { font: fnt(P ? 17 : 15, MONO, 500), color: C.gold, alpha: hudA, ls: 3 });
    T(ctx, S.dayLabel, W - M, y, { font: fnt(P ? 19 : 16, MONO), color: C.tx3, align: 'right', alpha: hudA });
    if (!P && s.id !== 'end') T(ctx, `0${chapterNo(S, i)} ${chapterName(S, s.id)}`, W - M - 230, y, { font: fnt(16, SANS), color: C.tx4, align: 'right', alpha: hudA });
    const py = H - (P ? 40 : 28);
    hair(ctx, M, py, W - M, py, C.line, hudA);
    ctx.fillStyle = rgba(C.gold, .75 * hudA); ctx.fillRect(M, py - .5, (W - 2 * M) * t / S.dur, 1.5);
    S.shots.forEach(sh => { if (sh.t0 > 0) { const x = M + (W - 2 * M) * sh.t0 / S.dur; ctx.fillStyle = rgba('#9AA9C0', .5 * hudA); ctx.fillRect(x, py - 3, 1, 6); } });
  }

  /* ——— 字幕（旁白）：起点与配音对齐，打字速度按配音时长 ——— */
  const vp = S.vplan || (S.vplan = voicePlan(S));
  const cap = s.id !== 'end' && vp.find(x => x.shot === s.id);
  if (cap && o.captions !== false) {
    const c0 = cap.t, c1 = cap.t1;
    if (t >= c0 && t < c1) {
      const ca = seg(t, c0, c0 + .25) * (1 - seg(t, c1 - .2, c1));
      const cy = P ? H - 270 : H - 92, size = P ? 38 : 32;
      ctx.font = fnt(size, SANS, 500);
      const lines = P || ctx.measureText(cap.text).width > W - 240 ? wrap(ctx, cap.text, P ? W - 160 : W - 240) : [cap.text];
      const top = cy - 64 - (lines.length - 1) * size * 1.4;
      const band = ctx.createLinearGradient(0, top, 0, H); band.addColorStop(0, 'rgba(4,6,12,0)'); band.addColorStop(.45, `rgba(4,6,12,${.62 * ca})`); band.addColorStop(1, `rgba(4,6,12,${.62 * ca})`);
      ctx.fillStyle = band; ctx.fillRect(0, top, W, H - top);
      const hy = cy - size - 22 - (lines.length - 1) * size * 1.45;
      hair(ctx, W / 2 - 18, hy, W / 2 + 18, hy, C.gold, .8 * ca);
      const len = [...cap.text].length, rate = cap.dur ? clamp(len / (cap.dur * .8), 8, 40) : 34;
      const nChars = Math.floor((t - c0) * rate);
      let used = 0;
      lines.forEach((ln, j) => {
        const vis = [...ln].slice(0, Math.max(0, nChars - used)).join(''); used += [...ln].length;
        const full = tw(ctx, ln, fnt(size, SANS, 500));
        T(ctx, vis, W / 2 - full / 2, cy - (lines.length - 1 - j) * size * 1.45, { font: fnt(size, SANS, 500), color: C.tx, alpha: ca });
      });
    }
  }

  /* ——— 暗角 + 颗粒 + 收黑 ——— */
  ctx.drawImage(lay.vig, 0, 0);
  const f = Math.floor(t * 24), gi = f % 4;
  let pats = lay.pats.get(ctx); if (!pats) lay.pats.set(ctx, pats = []);
  const pat = pats[gi] || (pats[gi] = ctx.createPattern(lay.grains[gi], 'repeat'));
  ctx.save(); ctx.globalAlpha = .05; ctx.globalCompositeOperation = 'overlay'; ctx.translate((hash(f) * 256) | 0, (hash(f + 5) * 256) | 0); ctx.fillStyle = pat; ctx.fillRect(-256, -256, W + 256, H + 256); ctx.restore();
  if (t > S.dur - .5) { ctx.fillStyle = `rgba(0,0,0,${seg(t, S.dur - .5, S.dur)})`; ctx.fillRect(0, 0, W, H); }
  if (t < .12) { ctx.fillStyle = '#000'; ctx.globalAlpha = 1 - t / .12; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
}
