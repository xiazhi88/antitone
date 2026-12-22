/* ================= 市场气象 MARKET WEATHER —— 环境模式 =================
   把市场渲染成一片实时流体大气：三个气团（A股 / 港美 / 宏观），每条新到的情报 = 一次按情绪上色的染料注入
   （imp 定浓度），跨市场传导 = 从海外气团吹向 A股的风，情绪指数 → 色温，指数波动 → 湍流，市场宽度 → 气压，
   imp5 = 闪电（与主程序 fireAlert 联动）。移植自 prototypes/weather（72h 回放）→ 主程序改为实时注入 + 「回放今日」。
   两种形态：
     · 全屏环境屏（mode='full'）：覆盖整个窗口，四角极细大数字，鼠标静止 3s 隐藏信息层，Esc 退出；
     · 迷你窗皮肤（mode='mini'）：悬浮迷你模式下替代雷达覆盖舞台（设置 / 顶栏小切换，选择记在 localStorage）。
   依赖经 initWeather(X) 注入（不 import app.js），模式同 initGravity：
     数据：memNews / readRange（本机 store ∪ 内存，loom-data 的 mergeRows/prepNews 同口径）、sentIdx（无样本返回 null）/ sentHist、
           quote（顶栏指数）、breadth / fetchBreadth（市场宽度）、httpText（腾讯 5 日分时 → 湍流）、todayCount、isTradeDay
     联动：showDetail / openUrl（探空卡点开 → 复用 renderFocus）、mini / toggleMini、toast、busy（导演 / 放映厅进行中）
     界面：isDev（开发版调试开关）、lowMotion、quality（画质档）
   实时：主程序 addNews 新条目（admit 后、非回放积压）调 onNews；标注修订版到达调 onRevise（未标注条目先暂存 ≤75s，
         拿到情绪再注入，避免一片灰）；fireAlert 调 onAlert（闪电）。不可见时只记入最近队列，恢复可见时补注最近 N 条。
   功耗：不可见 = 不跑 rAF（零 GPU 工作），隐藏 / 关闭 30–60s 后 dispose（删纹理 + lose context）；失焦 / 迷你 30fps；
         低动效 = 极慢演化、无闪电闪光；主程序画质档 qualTier 与本模块自测帧时共同决定模拟分辨率。
   偏好（皮肤 / 空闲自动进入）只写 localStorage（pulse_weather_v1），不写 config.json。 */
import { createFluid } from './weather-fluid.js';
import { Soundscape } from './weather-audio.js';
import { mergeRows, prepNews, parseDayQuery } from './loom-data.js';
import { HOUR, MIN, clamp, lerp, sstep, hash, p2, bj, fHM, fMD, bjDay0, baseOf, lastIdx, sentLin, sentCss, mixLin,
  wxEnrich, wxConv as wxConvWith, mkSeries, sinkOf, moodWord } from './weather-model.js';
const wxConv = (raw) => wxConvWith(raw, prepNews);

const PREF_KEY = 'pulse_weather_v1';
const LEG_KEY = 'pulse_weather_legend_seen';   /* 图例：首次手动进入环境屏自动弹一次 */
const AMT = [0, .015, .022, .04, .22, .75], RAD = [0, .011, .012, .015, .026, .045], VEL = [0, 0, .04, .1, .32, .9];
const LEVELS = [{ sim: 256, dye: 900, dpr: 2 }, { sim: 200, dye: 680, dpr: 1.5 }, { sim: 144, dye: 480, dpr: 1 }];
const MINI_Q = { sim: 96, dye: 300 };
const HOLD_MS = 75e3;            /* 未标注条目暂存上限：标注修订版通常数十秒内到达 */
const LIVE_KEEP = 600;           /* 最近注入队列（恢复可见时补注 / 探空候选） */

export function initWeather(X) {
  const $ = (id) => document.getElementById(id);
  const root = $('weather'), layer = $('wxLayer'), probe = $('wxProbe'), hud = $('wxHud');
  const esc = X.esc, low = () => !!X.lowMotion();
  let cvs = $('wxGL'), fx = $('wxFx'), fxc = fx.getContext('2d');
  let fluid = null, mode = null, raf = 0, dev = false, devSkin = null, devNoIdle = false, frozen = false, err = '';
  let W = 0, H = 0, ASP = 1.6, level = 0, levelKey = '', focused = document.hasFocus();
  let releaseT = 0, hiddenAt = 0, fresh = true, pinHud = false, lastAct = Date.now();
  Promise.resolve(X.isDev && X.isDev()).then((v) => { dev = !!v; }).catch(() => {});

  /* ───────── 偏好（localStorage；从不写 config.json） */
  const pref = (() => { try { return Object.assign({ skin: 'radar', idle: 0 }, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch (e) { return { skin: 'radar', idle: 0 }; } })();
  function savePref() { try { localStorage.setItem(PREF_KEY, JSON.stringify({ skin: pref.skin, idle: pref.idle })); } catch (e) {} }
  const skinOf = () => devSkin || pref.skin;

  /* ───────── 三个气团（稳定三角布局，uv 坐标，y 向上；R 为屏高单位） */
  const REG = [
    { k: 'cn', name: 'A股', en: 'A-SHARE · CN', x: .36, y: .47, R: .30, sw: 1, lx: -.95, ly: .92 },
    { k: 'hkus', name: '港美', en: 'HK · US', x: .80, y: .40, R: .17, sw: -1, lx: 0, ly: -1.12 },
    { k: 'macro', name: '宏观', en: 'GLOBAL MACRO', x: .62, y: .79, R: .16, sw: 1, lx: 1.35, ly: .25 },
  ];
  REG.forEach((r) => {
    r.act = 0; r.sent = 0; r.col = sentLin(null); r.hist = [];
    const el = document.createElement('div'); el.className = 'wx-rg';
    el.innerHTML = `<b>${r.name}</b><i>${r.en} · <em>0</em>/h</i>`;
    layer.appendChild(el); r.el = el; r.nEl = el.querySelector('em');
  });
  const px = (u, v) => [u * W, (1 - v) * H];
  function placeLabels() {
    REG.forEach((r) => { const [x, y] = px(r.x + r.lx * r.R / ASP, r.y + r.ly * r.R); r.el.style.left = x + 'px'; r.el.style.top = y + 'px'; });
  }

  /* ───────── 状态 */
  const st = { t: Date.now(), time: 0, flash: 0, flashP: [.5, .5], flashC: [1, 1, 1], lastStrike: -9 };
  const rp = { on: false, playing: true, speed: 1, list: [], ts: [], ptr: 0, t0: 0, t1: 0, loading: false };
  const liveQ = [];              /* 实时到达（已转换）：{n, at} */
  const hold = new Map();        /* 未标注暂存：base → {raw, at} */
  const took = new Set();        /* 已处理 base（防重复注入） */
  const recent = [];             /* 已注入（探空候选）：{n, x, y, g, at} */
  let dyeQ = [], velQ = [];
  const winds = [], bolts = [], rings = [];
  let rateEMA = 0, rateAcc = 0, drawnAt = 0;
  const sound = new Soundscape();

  function npos(n) {
    const r = REG[n._g];
    const a = n._h1 * 6.283 + n._si * .35;
    const rr = r.R * (.06 + .8 * Math.sqrt(n._h2));
    return [r.x + Math.cos(a) * rr * 1.1 / ASP, r.y + Math.sin(a) * rr * .78];
  }
  function emit(n, quiet) {
    rateAcc++;
    const RM = low();
    const kS = clamp(Math.pow(10 / (rateEMA + 6), .7), .06, 1.1) * (RM ? .8 : 1);
    const [x, y] = npos(n), r = REG[n._g];
    const dup = Math.min(n.dup || 0, 8);
    /* 实时一分钟才一两条（回放是每秒几十条）：实时注入加浓，否则大气稀薄 */
    const amt = AMT[n.imp] * (1 + .38 * dup) * kS * (quiet ? .55 : 1) * (rp.on ? 1 : 1.8);
    dyeQ.push({ x, y, r: RAD[n.imp] * (1 + .07 * dup), c: n._c.map((v) => v * amt) });
    if (!quiet && VEL[n.imp]) {
      const dx = (x - r.x) * ASP, dy = y - r.y, l = Math.hypot(dx, dy) + 1e-3;
      const tx = -dy / l * r.sw, ty = dx / l * r.sw, ang = (n._h3 - .5) * 2;
      const m = VEL[n.imp] * (RM ? .3 : 1) * Math.sqrt(kS);
      velQ.push({ x, y, r: RAD[n.imp] * 1.6, c: [(tx * Math.cos(ang) + dx / l * .5) * m, (ty * Math.cos(ang) + dy / l * .5) * m] });
    }
    const at = rp.on ? n.t : (n._at || n.t);   /* 实时 = 到达时刻（发稿时间可能早于到达） */
    recent.push({ n, x, y, g: n._g, at }); if (recent.length > 900) recent.splice(0, 300);
    r.act += n.imp >= 4 ? .5 : .08; r.sent = lerp(r.sent, n.sent ?? 0, n.sent == null ? .02 : .08);
    if (!r.hist.length || at >= r.hist[r.hist.length - 1]) r.hist.push(at);
    if (quiet) return;
    if (n._o > 0) wind(n);
    if (n.imp === 5 && rp.on) strike(n, x, y);          /* 实时的闪电走 onAlert（与 fireAlert 同一次去重） */
    if (mode === 'full') sound.news(n, n._g, rp.on ? rp.speed : 1);
  }

  /* ───────── 传导 = 风 */
  const chPool = []; let chAt = -9;
  function wind(n) {
    const RM = low();
    if (winds.length >= (RM ? 3 : 8)) winds.shift();
    const o = REG[n._o], d = REG[0];
    const a = [o.x + (n._h1 - .5) * .05, o.y + (n._h2 - .5) * .06], b = [d.x + (n._h3 - .3) * .1, d.y + (n._h1 - .5) * .14];
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, dx = (b[0] - a[0]) * ASP, dy = b[1] - a[1], l = Math.hypot(dx, dy);
    const bend = (n._o === 2 ? -.16 : .2) * (1 + (n._h2 - .5) * .6);
    const c = [mx - dy / l * bend / ASP, my + dx / l * bend];
    const w = { n, a, b, c, age: 0, life: RM ? 5 : 2.6 + n.imp * .15, str: .45 + .12 * n.imp, col: mixLin(n._c, [.62, .78, 1], .35) };
    winds.push(w);
    if (n.ch && n.ch.length && mode === 'full') chainLabels(w);
  }
  const bez = (w, s) => { const u = 1 - s; return [u * u * w.a[0] + 2 * u * s * w.c[0] + s * s * w.b[0], u * u * w.a[1] + 2 * u * s * w.c[1] + s * s * w.b[1]]; };
  const bezT = (w, s) => { const u = 1 - s; return [(2 * u * (w.c[0] - w.a[0]) + 2 * s * (w.b[0] - w.c[0])) * ASP, 2 * u * (w.c[1] - w.a[1]) + 2 * s * (w.b[1] - w.c[1])]; };
  function updWinds(dtR) {
    const RM = low();
    for (let i = winds.length - 1; i >= 0; i--) {
      const w = winds[i]; w.age += dtR;
      const s = 1 - Math.pow(1 - clamp(w.age / w.life, 0, 1), 1.6);
      const fade = 1 - sstep(.75, 1, w.age / w.life);
      for (const k of [s, s - .06, s - .13, s - .22]) {
        if (k < 0 || k > 1) continue;
        const [x, y] = bez(w, k), [tx, ty] = bezT(w, k), l = Math.hypot(tx, ty) + 1e-4;
        const m = w.str * 5 * dtR * fade * (RM ? .35 : 1) * (k === s ? 1 : .6);
        velQ.push({ x, y, r: .022, c: [tx / l * m, ty / l * m] });
      }
      if (s < 1) { const [x, y] = bez(w, s); dyeQ.push({ x, y, r: .009, c: w.col.map((v) => v * 2.2 * dtR * (RM ? .35 : 1) * fade) }); }
      if (w.age > w.life) winds.splice(i, 1);
    }
  }
  function chainLabels(w) {
    if (chPool.some((e) => e._busy) || st.time - chAt < 1.2) return;
    chAt = st.time;
    const nodes = w.n.ch.filter((c) => c.n).slice(0, 2);
    nodes.forEach((c, i) => {
      let el = chPool.find((e) => !e.classList.contains('on') && !e._busy);
      if (!el) { el = document.createElement('div'); el.className = 'wx-chn'; layer.appendChild(el); chPool.push(el); }
      const k = (i + 1) / (nodes.length + 1);
      const [x, y] = bez(w, k), [tx, ty] = bezT(w, k), l = Math.hypot(tx, ty) + 1e-4;
      const [sx, sy] = px(x, y); const off = 16 * (i % 2 ? -1 : 1);
      const arrow = c.d > 0 ? '<span class="a up">↑</span>' : c.d < 0 ? '<span class="a dn">↓</span>' : '';
      el.innerHTML = esc(c.n.length > 16 ? c.n.slice(0, 15) + '…' : c.n) + arrow;
      el.style.left = (sx - ty / l * off) + 'px'; el.style.top = (sy - tx / l * off) + 'px';
      el.style.transform = 'translate(-50%,-50%)';
      el._busy = true;
      setTimeout(() => { el.classList.add('on'); el.style.transform = `translate(calc(-50% + ${tx / l * 14}px), calc(-50% - ${ty / l * 14}px))`; }, 120 + i * 260);
      setTimeout(() => el.classList.remove('on'), 2300 + i * 260);
      setTimeout(() => { el._busy = false; }, 3000 + i * 260);
    });
  }

  /* ───────── imp5 = 闪电 */
  function genPath(x0, y0, x1, y1, iters, disp) {
    let pts = [[x0, y0], [x1, y1]], d = disp;
    for (let k = 0; k < iters; k++) {
      const np = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
        const o = (Math.random() * 2 - 1) * d;
        np.push(a, [(a[0] + b[0]) / 2 - dy / l * o, (a[1] + b[1]) / 2 + dx / l * o]);
      }
      np.push(pts[pts.length - 1]); pts = np; d *= .52;
    }
    return pts;
  }
  function strike(n, x, y) {
    if (st.time - st.lastStrike < .38) return;
    st.lastStrike = st.time;
    const RM = low();
    const tint = mixLin(n._c.map((v) => v * 1.4), [1, 1, 1], .55);
    if (!RM && mode === 'full') {   /* 迷你窗只留流体冲击，不画枝状闪电 */
      const [sx, sy] = px(x, y);
      const x0 = sx + (n._h1 - .5) * W * .22, len = Math.hypot(sx - x0, sy);
      const main = genPath(x0, -20, sx, sy, 7, len * .16);
      const paths = [{ p: main, w: 1 }];
      const nb = 3 + Math.floor(Math.random() * 3);
      for (let i = 0; i < nb; i++) {
        const j = Math.floor(main.length * (.15 + Math.random() * .55)), a = main[j];
        const dir = Math.atan2(sy - a[1], sx - a[0]) + (Math.random() < .5 ? -1 : 1) * (.35 + Math.random() * .6);
        const bl = len * (.12 + Math.random() * .22);
        paths.push({ p: genPath(a[0], a[1], a[0] + Math.cos(dir) * bl, a[1] + Math.sin(dir) * bl, 5, bl * .2), w: .45 });
      }
      bolts.push({ paths, t0: st.time, tint });
    } else if (!RM) bolts.push({ paths: [], t0: st.time, tint });
    const k = RM ? .3 : 1;
    dyeQ.push({ x, y, r: .022, c: tint.map((v) => v * .22 * k) });
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2, rx = Math.cos(a), ry = Math.sin(a);
      velQ.push({ x: x + rx * .03 / ASP, y: y + ry * .03, r: .025, c: [rx * .7 * k, ry * .7 * k] });
    }
    st.flashP = [x, y]; st.flashC = tint;
    if (mode === 'full') { sound.bell(n.sent); whisper(n); }
  }
  const flicker = (t) => t < 0 ? 0 : t < .05 ? 1 : t < .09 ? .25 : t < .15 ? .9 : t < .2 ? .35 : Math.exp(-(t - .2) * 4.5) * .75;
  function drawBolts() {
    let fl = 0;
    for (let i = bolts.length - 1; i >= 0; i--) {
      const b = bolts[i], t = st.time - b.t0, e = flicker(t);
      fl = Math.max(fl, e);
      if (t > 1.3) { bolts.splice(i, 1); continue; }
      if (!b.paths.length) continue;
      const c = b.tint.map((v) => Math.round(255 * Math.min(1, Math.pow(v, 1 / 2.2))));
      fxc.globalCompositeOperation = 'lighter';
      for (const { p, w } of b.paths) {
        for (const [lw, al] of [[14 * w, .035], [6 * w, .09], [2.4 * w, .45], [1 * w, .95]]) {
          fxc.strokeStyle = `rgba(${c[0]},${c[1]},${c[2]},${al * e})`; fxc.lineWidth = lw; fxc.lineJoin = 'round';
          fxc.beginPath(); p.forEach(([x, y], k) => (k ? fxc.lineTo(x, y) : fxc.moveTo(x, y))); fxc.stroke();
        }
      }
    }
    fxc.globalCompositeOperation = 'source-over';
    st.flash = fl;
  }
  let whT = 0, whAt = -9;
  function whisper(n) {
    if (mode !== 'full' || st.time - whAt < 2.4) return;
    whAt = st.time;
    const tag = n._o > 0 ? ` · ${REG[n._o].name}→A股` : '';
    $('wxW1').textContent = `重大 · IMP 5 · ${fMD(n.t)} ${fHM(n.t)} · ${n.src || ''}${tag}`;
    const t = n.title.replace(/^【([^】]+)】.*/, '$1');
    $('wxW2').textContent = t.length > 44 ? t.slice(0, 43) + '…' : t;
    $('wxW1').style.setProperty('--dot', n.sent == null ? 'var(--tx3)' : sentCss(n.sent));
    $('wxWhisper').classList.add('on');
    clearTimeout(whT); whT = setTimeout(() => $('wxWhisper').classList.remove('on'), 4200);
  }

  /* ───────── 行情：腾讯 5 日分时（5 分钟抽样）→ 分时价 / 滚动波动（湍流）；可见时 3 分钟一刷 */
  const SER = { sh000001: null, hkHSI: null }; let serAt = 0, serBusy = false, volNorm = 1e-3;
  async function loadSeries() {
    if (serBusy || !X.httpText) return; serBusy = true; serAt = Date.now();
    try {
      await Promise.all(Object.keys(SER).map(async (sym) => {
        const txt = await X.httpText('https://web.ifzq.gtimg.cn/appstock/app/day/query?code=' + sym);
        const d = typeof txt === 'string' ? JSON.parse(txt) : txt;
        const pts = parseDayQuery(d, sym, 5);
        if (!pts.length) return;
        const q = d && d.data && d.data[sym] && d.data[sym].qt && d.data[sym].qt[sym];
        SER[sym] = mkSeries(pts, q ? +q[4] : null);
      }));
      const all = [SER.sh000001, SER.hkHSI].filter(Boolean).flatMap((s) => s.vol).filter((v) => v > 0).sort((a, b) => a - b);
      volNorm = all[Math.floor(all.length * .85)] || 1e-3;
    } catch (e) { /* 行情源不可用：湍流退化为事件湍流 */ }
    serBusy = false;
  }
  function volAt(t) {
    let v = 0;
    for (const [S, w] of [[SER.sh000001, 1], [SER.hkHSI, .85]]) {
      if (!S) continue;
      const i = lastIdx(S.ts, t); if (i < 0) continue;
      const age = t - S.ts[i];
      v = Math.max(v, w * S.vol[i] / volNorm * Math.exp(-Math.max(0, age - 5 * MIN) / (80 * MIN)));
    }
    return v;
  }
  /* 市场状态（北京时间）：盘中 / 午休 / 收盘 / 盘前 / 休市 */
  function mktState(t) {
    const d0 = bjDay0(t);
    if (X.isTradeDay && !X.isTradeDay(d0)) return '休市';
    const b = bj(t), hm = b.h * 60 + b.m;
    return hm < 570 ? '盘前' : hm < 690 ? '盘中' : hm < 780 ? '午休' : hm < 900 ? '盘中' : '收盘';
  }
  function shAt(t) {
    if (!rp.on) {                 /* 实时：顶栏指数 WS 推送（chg 为百分比）优先 */
      const q = X.quote && X.quote('上证指数');
      if (q && q.real && q.v > 0) return { px: q.v, pct: q.chg || 0, state: mktState(t) };
    }
    const S = SER.sh000001; if (!S) return null;
    const i = lastIdx(S.ts, t); if (i < 0) return null;
    const day = bjDay0(S.ts[i]), di = S.days.indexOf(day);
    const prev = di > 0 ? S.dayLast.get(S.days[di - 1]) : S.prevToday;
    if (!prev) return null;
    return { px: S.px[i], pct: (S.px[i] / prev - 1) * 100, state: mktState(t) };
  }
  function sentAt(t) {
    const yushangNow = X.sentIdx?.();
    if (!rp.on) return Number.isFinite(yushangNow) ? yushangNow : null;
    const SC = (X.sentHist?.() || []).filter(p => p && Number.isFinite(p.t) && Number.isFinite(p.v));
    const i = lastIdx(SC.map(p => p.t), t);
    if (i < 0) return null;
    if (i === SC.length - 1) return SC[i].v;
    const a = SC[i], b = SC[i + 1]; return lerp(a.v, b.v, (t - a.t) / Math.max(1, b.t - a.t));
  }
  /* 宽度 → 气压：跌多涨少下沉淤积（正），涨多跌少上扬舒展（负）；只在 A 股交易时段（含开收盘缓冲）生效 */
  function breadthNow() { const b = X.breadth && X.breadth(); return b && b.total ? b : null; }
  function sinkAt(t) { return sinkOf(breadthNow(), t, !X.isTradeDay || X.isTradeDay(bjDay0(t))); }

  /* ───────── 渲染器（按需创建；dispose 后必须换新 canvas，lost context 不可复用） */
  function ensureGL() {
    if (fluid && !fluid.lost) return true;
    if (fluid) { try { fluid.dispose(); } catch (e) {} fluid = null; }
    if (cvs.dataset.used) { const c = cvs.cloneNode(false); delete c.dataset.used; cvs.replaceWith(c); cvs = c; bindCanvas(); }
    try { fluid = createFluid(cvs, { force8: fmt8 }); cvs.dataset.used = '1'; }
    catch (e) { console.warn('[weather] WebGL2 不可用', e); err = String(e && e.message || e); $('wxFail').hidden = false; return false; }
    $('wxFail').hidden = true; fresh = true; levelKey = '';
    return true;
  }
  let fmt8 = false;
  function releaseGL() {
    stopLoop();
    if (fluid) { fluid.dispose(); fluid = null; }
    sound.dispose(); setSoundUi();
    winds.length = 0; bolts.length = 0; dyeQ = []; velQ = [];
  }
  function lvlCfg() {
    const q = X.quality ? X.quality() | 0 : 0, L = LEVELS[Math.max(level, q, low() ? 1 : 0)];
    return mode === 'mini' ? { sim: MINI_Q.sim, dye: MINI_Q.dye, dpr: Math.min(L.dpr, 2) } : L;
  }
  /* 期望的画布 / 模拟规格（模式 + 尺寸 + 画质档 + 低动效）：变化即重建 */
  function wantKey() {
    const L = lvlCfg(), dpr = Math.min(window.devicePixelRatio || 1, L.dpr);
    return mode + '|' + W + 'x' + H + '|' + (low() ? Math.min(128, L.sim) : L.sim) + '|' + Math.min(L.dye, Math.round(H * dpr)) + '|' + dpr;
  }
  function applySize() {
    if (!fluid || !mode) return;
    W = root.clientWidth; H = root.clientHeight; if (W < 8 || H < 8) return;
    ASP = W / H;
    const L = lvlCfg();
    const dpr = Math.min(window.devicePixelRatio || 1, L.dpr);
    cvs.width = Math.round(W * dpr); cvs.height = Math.round(H * dpr);
    const fd = Math.min(window.devicePixelRatio || 1, 2);
    fx.width = Math.round(W * fd); fx.height = Math.round(H * fd); fxc.setTransform(fd, 0, 0, fd, 0, 0);
    const sim = low() ? Math.min(128, L.sim) : L.sim, dye = Math.min(L.dye, Math.round(H * dpr));
    fluid.size(sim, dye, ASP);
    levelKey = wantKey();
    placeLabels();
    if (mode === 'full') drawTimeline();
  }
  let rsT = 0;
  new ResizeObserver(() => { clearTimeout(rsT); rsT = setTimeout(applySize, 90); }).observe(root);

  /* 预卷：让大气先「成形」再上屏（新建 GL 时） */
  function preroll() {
    const RM = low();
    for (let i = 0; i < (RM ? 30 : 60); i++) {
      REG.forEach((r, k) => dyeQ.push({ x: r.x + (Math.cos(i * .3 + k) * r.R * .4) / ASP, y: r.y + Math.sin(i * .3 + k) * r.R * .35, r: r.R * .4, c: r.col.map((v) => v * .004) }));
      fluid.splat('vel', velQ, ASP); fluid.splat('dye', dyeQ, ASP); velQ = []; dyeQ = [];
      fluid.step(1 / 60, { curl: 14, buoy: .04, amb: .03, time: i / 60, reg: new Float32Array(REG.flatMap((r) => [r.x, r.y, r.R, r.sw * .04])), iters: 16, velDiss: .9, dyeDiss: .3, keep: 0, anchor: 2 });
    }
  }
  /* 恢复可见：补注离场期间到达的最近 N 条（安静注入，不刮风不打雷）；首次则用最近 50 分钟的内存情报暖场 */
  function catchUp() {
    let items;
    if (fresh) {
      const t1 = Date.now(), t0 = t1 - 3 * HOUR;   /* 首开：最近 3h 内存情报安静暖场（气团先成形） */
      if (liveQ.length) items = liveQ.filter((q) => q.at >= t0).map((q) => q.n);
      else items = prepNews((X.memNews() || []).filter((r) => r && !r.sim && r.time >= t0), t0, t1).news.map((n) => wxEnrich(n));
    } else items = liveQ.filter((q) => q.at > hiddenAt).map((q) => q.n);
    const N = fresh ? 240 : 160, stp = Math.max(1, Math.floor(items.length / N));
    for (let i = Math.max(0, items.length - N * stp); i < items.length; i += stp) emit(items[i], true);
  }

  /* ───────── 主循环（仅可见时运行；隐藏 / 关闭即停 rAF = 零 GPU 工作） */
  let last = 0, frameEMA = 16.7, slowFor = 0, uiT = 0, fpsN = 0, fpsT = 0, fps = 0;
  const regU = new Float32Array(12), regC = new Float32Array(9);
  function startLoop() { if (!raf && mode && !document.hidden && fluid) { last = performance.now(); raf = requestAnimationFrame(loop); } }
  function stopLoop() { if (raf) cancelAnimationFrame(raf); raf = 0; }
  function loop(now) {
    raf = 0;
    if (!mode || document.hidden || !fluid) return;
    raf = requestAnimationFrame(loop);
    if (frozen) { last = now; return; }   /* 开发版定格（截图验收用） */
    const RM = low();
    const cap = RM ? 20 : (mode === 'mini' || !focused) ? 30 : 60;
    if (now - drawnAt < 1000 / cap - 3) return;
    drawnAt = now;
    if (fluid.lost) {   /* 上下文丢失（GPU 重置 / 系统回收）：换新 canvas 重建 */
      stopLoop(); try { fluid.dispose(); } catch (e) {} fluid = null;
      if (ensureGL()) { applySize(); preroll(); fresh = false; startLoop(); }
      return;
    }
    const dtR = Math.min((now - last) / 1000, 1 / 15); last = now;
    fpsN++; if (now - fpsT >= 1000) { fps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now; }
    if (focused && mode === 'full' && cap === 60) {
      frameEMA = lerp(frameEMA, dtR * 1000, .05);
      if (frameEMA > 21 && level < 2) { if ((slowFor += dtR) > 1.6) { level++; slowFor = 0; frameEMA = 16.7; applySize(); } } else slowFor = 0;
    }
    if (levelKey !== wantKey()) applySize();   /* 画质档 / 低动效切换即时生效 */
    const dt = dtR * (RM ? .15 : 1);   /* 低动效：极慢静态演化 */
    st.time += dtR;
    if (rp.on) advanceReplay(dtR); else st.t = Date.now();
    rateEMA = lerp(rateEMA, rateAcc / Math.max(dtR, 1e-3), 1 - Math.exp(-dtR * 1.5)); rateAcc = 0;
    heldTick();

    const sv = sentAt(st.t), temp = sv == null ? 0 : clamp((sv - 54) / 16, -1, 1) * .85;
    const vol = volAt(st.t), sink = sinkAt(st.t), sinkD = Math.max(0, sink);
    let ev = 0; for (const r of REG) ev += r.act; const evT = clamp(ev / 14, 0, 1);
    const cutoff = st.t - HOUR;
    REG.forEach((r, i) => {
      while (r.hist.length && r.hist[0] < cutoff) r.hist.shift();
      r.act *= Math.exp(-dtR * .6);
      const a = clamp(r.act / 6, 0, 1);
      const base = sentLin(r.sent * 1.6).map((v) => v * .9);
      r.col = mixLin(r.col, base, .03);
      regU.set([r.x, r.y, r.R, r.sw * (.035 + .05 * a) * (RM ? .4 : 1)], i * 4);
      regC.set(r.col, i * 3);
      for (let j = 0; j < 3; j++) {   /* 气团底息：极淡的常驻呼吸，保证空间布局稳定可读 */
        const ph = st.time * .19 * r.sw * (RM ? .3 : 1) + i * 2.1 + j * 2.094, rr = r.R * (.35 + .2 * Math.sin(st.time * .07 + j));
        const ex = r.x + Math.cos(ph) * rr / ASP, ey = r.y + Math.sin(ph) * rr * .8;
        dyeQ.push({ x: ex, y: ey, r: r.R * .12, c: r.col.map((v) => v * .9 * dt * (i ? 1.5 : 1)) });   /* 按模拟时间注入：低动效慢放时与消散同比，不淤积成白斑 */
        velQ.push({ x: ex, y: ey, r: r.R * .14, c: [-Math.sin(ph) * r.sw * .9 * dt, Math.cos(ph) * r.sw * .9 * dt] });
      }
    });
    updWinds(dtR);
    fluid.splat('vel', velQ, ASP); fluid.splat('dye', dyeQ, ASP); velQ = []; dyeQ = [];
    const spd = rp.on ? rp.speed : 1;
    fluid.step(dt, {
      curl: RM ? 3 : 7 + 12 * clamp(vol, 0, 1.6) + 6 * evT, buoy: RM ? .01 - .15 * sink : .03 - .75 * sink,
      amb: RM ? .012 : .022 + .02 * clamp(vol, 0, 1.5), time: st.time, reg: regU, iters: RM || mode === 'mini' ? 12 : 20,
      velDiss: .9, dyeDiss: (mode === 'mini' ? .46 : .36) + .05 * Math.log2(spd),   /* 迷你窗画幅小：消散略快，防气团淤积发白 */ keep: sinkD * 1.1, anchor: RM ? 1 : 2.2,
    });
    fxc.clearRect(0, 0, W, H);
    drawBolts(); drawRings();
    fluid.render({
      time: st.time, temp, flash: RM ? 0 : st.flash * .9, flashP: st.flashP, flashC: st.flashC,
      reg: regU.map((v, k) => (k % 4 === 3 ? clamp(REG[k >> 2].act / 6, 0, 1) : v)), regC, expo: mode === 'mini' ? .9 : 1.0, bloomI: mode === 'mini' ? .38 : .5, bloomTh: .5,
      sink: sinkD, iso: RM || mode === 'mini' ? 0 : .05,
    });
    if (now - uiT > (mode === 'mini' ? 500 : 200)) { uiT = now; ui(sv, Math.max(vol, evT * .6), sink); }
    if (!serAt || Date.now() - serAt > 3 * MIN) loadSeries();
    if (Date.now() - brAt > 60e3) { brAt = Date.now(); if (X.fetchBreadth) Promise.resolve(X.fetchBreadth()).catch(() => {}); }
  }
  let brAt = 0;

  /* ───────── 四角数字 / 信息层 */
  const el = { vTime: $('wxTime'), kTime: $('wxTimeK'), vSent: $('wxSent'), kSent: $('wxSentK'), vIdx: $('wxIdx'), kIdx: $('wxIdxK'), vCnt: $('wxCnt'), kCnt: $('wxCntK'), dbg: $('wxDbg') };
  let cntAt = 0, cntV = 0;
  function ui(sv, vol, sink) {
    const b = bj(st.t);
    el.vTime.textContent = fHM(st.t);
    el.kTime.innerHTML = `${fMD(st.t)} 周${b.wd} · <b>${rp.on ? '回放 ' + rp.speed + '×' : '实时'}</b><i class="x">${rp.on && !rp.playing ? ' · 暂停' : ''}</i>`;
    const s = sv == null ? null : Math.round(sv);
    el.vSent.textContent = s ?? '—';
    el.kSent.innerHTML = `情绪指数 · <b style="color:${s == null ? 'var(--tx3)' : s >= 57 ? 'var(--gold)' : s <= 46 ? 'var(--blue)' : 'var(--tx2)'}">${s == null ? '暂无数据' : moodWord(s)}</b><i class="x"> · 湍流 ${Math.round(clamp(vol, 0, 2) * 50)}</i>`;
    const q = shAt(st.t);
    if (q) {
      el.vIdx.textContent = q.px.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const cls = q.pct >= 0 ? 'up' : 'dn', br = breadthNow();
      const tag = br && Math.abs(sink) > .05 ? `<span class="wx-sink"> · 宽度 <b class="up">${br.adv}</b>/<b class="dn">${br.dec}</b> ${sink > 0 ? '下沉' : '上扬'}</span>` : '';
      el.kIdx.innerHTML = `上证指数 <b class="${cls}">${q.pct >= 0 ? '+' : '−'}${Math.abs(q.pct).toFixed(2)}%</b> · ${q.state === '盘中' ? '<b class="cy">盘中</b>' : q.state}<i class="x">${tag}</i>`;
    } else { el.vIdx.textContent = '—'; el.kIdx.textContent = '上证指数'; }
    if (rp.on) {
      el.vCnt.textContent = rp.ptr.toLocaleString('en-US');
      el.kCnt.innerHTML = `今日情报 · 回放<i class="x"> · / ${rp.list.length.toLocaleString('en-US')}</i>`;
    } else {
      if (!cntAt || Date.now() - cntAt > 2000) { cntAt = Date.now(); cntV = X.todayCount ? X.todayCount() : 0; }
      el.vCnt.textContent = cntV.toLocaleString('en-US');
      const rate = REG.reduce((a, r) => a + r.hist.length, 0);
      el.kCnt.innerHTML = `今日情报<i class="x"> · 近 1h 注入 ${rate}</i>`;
    }
    REG.forEach((r) => { r.nEl.textContent = r.hist.length; });
    if (legOn()) legSync();
    if (mode === 'full') {
      if (el.dbg) el.dbg.textContent = fluid ? `${fluid.format.split('·')[0]} · ${fluid.dims.simW}×${fluid.dims.simH} · ${fps}fps` : '';
      drawPlayhead();
      sound.setMood(sv ?? 54); /* 无样本时只保留中性底音，不显示虚构指数 */
    }
  }

  /* 时间轴（今日）：逐小时情报密度 + imp5 刻度 + A股交易时段；实时 = 「此刻」标记，回放 = 播放头 */
  const tl = $('wxTl'), tlc = $('wxTlc'), ph = $('wxPh');
  let tlData = null, tlAt = 0;
  function tlSource() {
    const t1 = Date.now(), t0 = bjDay0(t1);
    if (rp.on && rp.list.length) return { t0: rp.t0, t1: rp.t1, news: rp.list };
    if (tlData && Date.now() - tlAt < 60e3) return tlData;
    const news = prepNews((X.memNews() || []).filter((r) => r && !r.sim && r.time >= t0), t0, t1).news;
    tlAt = Date.now(); tlData = { t0, t1: t0 + 24 * HOUR, news };
    return tlData;
  }
  function drawTimeline() {
    if (mode !== 'full') return;
    const r = tl.getBoundingClientRect(); if (r.width < 20) return;
    const d = Math.min(devicePixelRatio || 1, 2);
    tlc.width = r.width * d; tlc.height = r.height * d;
    const c = tlc.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0);
    const S = tlSource(), w = r.width, h = r.height, base = h - 13, t0 = S.t0, span = 24 * HOUR;
    const X_ = (t) => (t - t0) / span * w;
    const hourly = new Array(24).fill(0), imp5 = [];
    for (const n of S.news) { const k = Math.floor((n.t - t0) / HOUR); if (k >= 0 && k < 24) hourly[k]++; if (n.imp === 5) imp5.push(n.t); }
    const mx = Math.max(1, ...hourly);
    c.fillStyle = 'rgba(242,96,107,.06)'; c.fillRect(X_(t0 + 9.5 * HOUR), 0, X_(t0 + 15 * HOUR) - X_(t0 + 9.5 * HOUR), base);
    hourly.forEach((v, i) => {
      const bh = Math.sqrt(v / mx) * (base - 8), x = i / 24 * w;
      c.fillStyle = v ? 'rgba(154,169,192,.34)' : 'rgba(154,169,192,.08)';
      c.fillRect(x + .5, base - Math.max(bh, v ? 1 : .5), w / 24 - 1.2, Math.max(bh, v ? 1 : .5));
    });
    c.fillStyle = '#D9B36C'; imp5.forEach((t) => c.fillRect(X_(t) - .5, 0, 1, 4));
    c.font = '400 8.5px "IBM Plex Mono", monospace'; c.textBaseline = 'bottom'; c.fillStyle = 'rgba(102,118,143,.95)';
    [0, 6, 9.5, 12, 15, 18, 21].forEach((hh) => c.fillText(hh === 9.5 ? '09:30' : p2(hh) + ':00', X_(t0 + hh * HOUR) + 2, h));
    const nx = X_(Date.now());
    c.fillStyle = 'rgba(148,180,230,.045)'; c.fillRect(nx, 0, w - nx, base); /* 未来：极淡遮罩 */
    tl._t0 = t0; tl._span = span;
  }
  function drawPlayhead() {
    if (!tl._span) return;
    ph.style.left = clamp((st.t - tl._t0) / tl._span * 100, 0, 100) + '%';
    ph.dataset.t = (rp.on ? '回放 ' : '此刻 ') + fHM(st.t);
    root.classList.toggle('replay', rp.on);
  }
  let tlDrag = false;
  const tAtX = (e) => { const r = tl.getBoundingClientRect(); return tl._t0 + clamp((e.clientX - r.left) / r.width, 0, 1) * tl._span; };
  tl.addEventListener('pointerdown', async (e) => {
    tlDrag = true; tl.setPointerCapture(e.pointerId);
    const t = Math.min(tAtX(e), Date.now());
    if (!rp.on) await startReplay(t); else seek(t);
  });
  tl.addEventListener('pointermove', (e) => { if (tlDrag && rp.on) seek(Math.min(tAtX(e), Date.now())); });
  tl.addEventListener('pointerup', (e) => { tlDrag = false; if (rp.on) seek(Math.min(tAtX(e), Date.now()), true); });

  /* ───────── 回放今日：本机 store ∪ 内存（织机 / 引力场同口径）按时间重演；追上此刻自动回到实时 */
  async function startReplay(at) {
    if (rp.loading || !fluid) return;
    rp.loading = true; root.classList.add('loading');
    try {
      const t1 = Date.now(), t0 = bjDay0(t1);
      let store = null;
      try { store = await X.readRange(t0, t1); } catch (e) { store = null; }
      const P = prepNews(mergeRows(store || [], X.memNews() || []), t0, t1).news;
      P.forEach((n) => wxEnrich(n));
      rp.list = P; rp.ts = P.map((n) => n.t); rp.t0 = t0; rp.t1 = t1;
      rp.on = true; rp.playing = true; rp.at = Date.now();
      fluid.fade(.35); winds.length = 0; recent.length = 0; REG.forEach((r) => { r.hist = []; r.act = 0; });
      const start = at != null ? at : P.length ? Math.max(t0, P[0].t - 10 * MIN) : t0;
      seek(start, true);
      setBtns(); drawTimeline();
    } finally { rp.loading = false; root.classList.remove('loading'); }
  }
  function seek(t, prewarm) {
    st.t = clamp(t, rp.t0, Date.now());
    if (prewarm) {
      let i = lastIdx(rp.ts, st.t - 50 * MIN) + 1;
      const end = lastIdx(rp.ts, st.t), stp = Math.max(1, Math.floor((end - i) / 260));
      for (; i <= end; i += stp) emit(rp.list[i], true);
    }
    rp.ptr = lastIdx(rp.ts, st.t) + 1;
    winds.length = 0;
  }
  function advanceReplay(dtR) {
    if (!rp.playing) return;
    const hps = (low() ? .125 : .5) * rp.speed;       /* 1× = 1 小时 / 2 秒 */
    const t1 = st.t + dtR * hps * HOUR;
    while (rp.ptr < rp.list.length && rp.list[rp.ptr].t <= t1) {
      const n = rp.list[rp.ptr++];
      if (rp.speed >= 16 && n.imp <= 2 && n._h2 < .6) continue;
      emit(n, false);
    }
    st.t = t1;
    if (st.t >= Date.now()) stopReplay();
  }
  function stopReplay() {
    if (!rp.on) return;
    rp.on = false; rp.list = []; rp.ts = []; st.t = Date.now();
    REG.forEach((r) => { r.hist = []; });
    liveQ.filter((q) => q.at >= rp.at).forEach((q) => emit(q.n, true));   /* 回放期间到达的实时情报：安静补注 */
    setBtns(); tlData = null; drawTimeline();
  }
  function setSpeed(s) { rp.speed = s; setBtns(); }
  function setPlay(p) { rp.playing = p; setBtns(); }
  function setBtns() {
    root.querySelectorAll('#wxSpeed button').forEach((b) => b.classList.toggle('on', +b.dataset.s === rp.speed));
    $('wxLive').classList.toggle('on', !rp.on); $('wxReplay').classList.toggle('on', rp.on);
    $('wxReplay').innerHTML = rp.on ? (rp.playing ? '❚❚ 回放中' : '▶ 继续') : '▶ 回放今日';
  }
  function setSoundUi() { const b = $('wxSound'); b.classList.toggle('on', sound.on); b.textContent = sound.on ? '声景 ●' : '声景 ○'; }
  async function toggleSound() {
    if (sound.on) sound.disable(); else { try { await sound.enable(); } catch (e) { X.toast('声景启用失败：' + (e && e.message || e), 'alert'); } }
    setSoundUi();
  }
  $('wxLive').onclick = () => stopReplay();
  $('wxReplay').onclick = () => { if (!rp.on) startReplay(); else setPlay(!rp.playing); };
  root.querySelectorAll('#wxSpeed button').forEach((b) => (b.onclick = () => setSpeed(+b.dataset.s)));
  $('wxSound').onclick = toggleSound;
  $('wxExit').onclick = () => close();

  /* 信息层显隐（鼠标移动淡入，静止 3s 淡出，连同光标） */
  let hudT = 0;
  function pokeHud() {
    if (mode !== 'full') return;
    root.classList.add('hud-on'); clearTimeout(hudT);
    if (pinHud) return;
    hudT = setTimeout(() => { if (!tlDrag && !hud.matches(':hover') && !probe.matches(':hover')) root.classList.remove('hud-on'); else pokeHud(); }, 3000);
  }
  root.addEventListener('pointermove', pokeHud);

  /* ───────── 点击穿透：探空（该区域最近注入的 ≤3 条；点开复用主程序详情） */
  function drawRings() {
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i], t = st.time - r.t0; if (t > 1.1) { rings.splice(i, 1); continue; }
      const e = 1 - Math.pow(1 - t / 1.1, 3);
      fxc.strokeStyle = `rgba(127,216,255,${.55 * (1 - t / 1.1)})`; fxc.lineWidth = 1;
      fxc.beginPath(); fxc.arc(r.x, r.y, 6 + e * 46, 0, Math.PI * 2); fxc.stroke();
      fxc.beginPath(); fxc.arc(r.x, r.y, 2, 0, Math.PI * 2); fxc.fillStyle = `rgba(127,216,255,${.8 * (1 - t / 1.1)})`; fxc.fill();
    }
  }
  const mkLbl = { cn: 'A股', us: '美股', hk: '港股', macro: '宏观' };
  let probeItems = [];
  function probeAt(cx, cy) {
    const u = cx / W, v = 1 - cy / H;
    let g = 0, best = 1e9;
    REG.forEach((r, i) => { const d = Math.hypot((u - r.x) * ASP, v - r.y) / r.R; if (d < best) { best = d; g = i; } });
    const R = REG[g];
    const score = (q) => (st.t - q.at) / HOUR * .9 + Math.hypot((q.x - u) * ASP, q.y - v) / R.R * 1.4 - q.n.imp * .14 - (q.n.sent == null ? 0 : .25);
    const cand = recent.filter((q) => q.g === g && q.at <= st.t + MIN).slice(-160);
    const pick = cand.sort((a, b) => score(a) - score(b)).slice(0, mode === 'mini' ? 1 : 3).sort((a, b) => b.n.t - a.n.t);
    rings.push({ x: cx, y: cy, t0: st.time });
    probeItems = pick.map((q) => q.n);
    let h = mode === 'mini' ? '' : `<div class="ph"><span>探空 · <b>${R.name}气团</b> · ${fMD(st.t)} ${fHM(st.t)} 前</span><span>${pick.length} 条 · ESC</span></div>`;
    if (!pick.length) h += `<div class="pc"><div class="pt" style="color:var(--tx3)">此气团${rp.on ? '在当前回放时刻之前' : '最近'}暂无注入</div></div>`;
    pick.forEach(({ n }, i) => {
      const sc = n.sent == null ? '未标注' : n.sent > .1 ? `利好 +${n.sent.toFixed(1)}` : n.sent < -.1 ? `利空 −${Math.abs(n.sent).toFixed(1)}` : '中性';
      const col = n.sent == null ? 'var(--tx4)' : sentCss(n.sent);
      const pips = [1, 2, 3, 4, 5].map((k) => `<i class="${k <= n.imp ? 'on' : ''}"></i>`).join('');
      const w = n._o > 0 ? `<span class="pw">${REG[n._o].name}→A股 传导</span>` : '';
      h += `<div class="pc" data-i="${i}" style="--c:${col}" title="点开查看详情"><div class="pm"><span>${fMD(n.t)} ${fHM(n.t)}</span><span class="imp">${pips}</span><span>${mkLbl[n.mk] || esc(n.mk)}</span>${w}<span class="s" style="color:${col}">${sc}</span></div>
        <div class="pt">${esc(n.title)}</div>
        <div class="pf"><span>${esc(n.src || '')}</span>${n.dup ? `<span>转载 ×${n.dup}</span>` : ''}${n.url && n.url !== '#' ? `<a data-u="${i}">原文 ↗</a>` : ''}<span class="go">详情 →</span></div></div>`;
    });
    probe.innerHTML = h;
    probe.classList.add('on');
    if (mode === 'mini') { probe.style.left = ''; probe.style.top = ''; return; }
    const pw = 320, phh = probe.offsetHeight;
    let x = cx + 28; const y = cy - phh / 2;
    if (x + pw > W - 20) x = cx - 28 - pw;
    probe.style.left = clamp(x, 16, W - pw - 16) + 'px'; probe.style.top = clamp(y, 60, H - phh - 110) + 'px';
  }
  function closeProbe() { probe.classList.remove('on'); probeItems = []; }

  /* ───────── 图例：如何看懂（? / H 开关；色块用真实渲染配色，情绪刻度实时标出此刻位置） */
  const leg = $('wxLegend');
  $('lgPos').style.background = sentCss(.6); $('lgNeg').style.background = sentCss(-.6); $('lgNeu').style.background = sentCss(null);
  const legOn = () => leg.classList.contains('on');
  function legSync() {
    const s = Math.round(sentAt(st.t));
    $('lgMk').style.left = (clamp((s - 20) / 60, 0, 1) * 100).toFixed(1) + '%';
    $('lgNow').textContent = `· 此刻 ${s} ${moodWord(s)}`;
  }
  function setLegend(on) {
    on = !!on && mode === 'full';
    leg.classList.toggle('on', on); leg.setAttribute('aria-hidden', on ? 'false' : 'true');
    root.classList.toggle('leg-on', on); $('wxLegBtn').classList.toggle('on', on);
    if (on) { legSync(); try { localStorage.setItem(LEG_KEY, '1'); } catch (e) {} }
  }
  $('wxLegBtn').onclick = () => setLegend(!legOn());
  $('wxLegClose').onclick = () => setLegend(false);
  probe.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-u]');
    if (a) { e.preventDefault(); const n = probeItems[+a.dataset.u]; if (n && n.url) X.openUrl(n.url); return; }
    const c = e.target.closest('.pc[data-i]'); if (!c) return;
    const n = probeItems[+c.dataset.i]; if (!n) return;
    /* 点开 = 离开环境屏（迷你窗则恢复完整视图）后复用主程序详情面板 */
    const raw = n._raw || n;
    if (mode === 'mini') X.toggleMini(); else close();
    setTimeout(() => X.showDetail(raw), 60);
  });
  let downAt = null;
  function bindCanvas() {
    cvs.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
    cvs.addEventListener('pointerup', (e) => {
      if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 6) return;
      const r = root.getBoundingClientRect();
      if (probe.classList.contains('on') && !e.shiftKey) { closeProbe(); if (e.detail > 1) return; if (mode === 'mini') return; }
      probeAt(e.clientX - r.left, e.clientY - r.top);
    });
  }
  bindCanvas();

  /* ───────── 实时注入 */
  function take(raw) {
    const b = baseOf(raw.id);
    if (took.has(b)) return;
    const n = wxConv(raw);
    took.add(b); if (took.size > 4000) { const it = took.values(); for (let i = 0; i < 1000; i++) took.delete(it.next().value); }
    if (!n) return;
    n._at = Date.now();
    liveQ.push({ n, at: n._at }); if (liveQ.length > LIVE_KEEP) liveQ.splice(0, liveQ.length - LIVE_KEEP);
    if (visible() && !rp.on) emit(n, false);
  }
  function onNews(raw) {
    if (!raw || raw.sim || !raw.title) return;
    const b = baseOf(raw.id);
    if (took.has(b) || hold.has(b)) return;
    if (raw.pending) { hold.set(b, { raw, at: Date.now() }); if (hold.size > 400) { const k = hold.keys().next().value; const h = hold.get(k); hold.delete(k); take(h.raw); } return; }
    take(raw);
  }
  /* 标注修订版到达（主程序 addNews 追平路径）：暂存的条目带着情绪注入；已以「未标注」注入过的补一小团情绪色 */
  function onRevise(raw) {
    if (!raw) return;
    const b = baseOf(raw.id), h = hold.get(b);
    if (h) { hold.delete(b); take(raw); return; }
    if (!raw.sentSrv || !visible() || rp.on) return;
    const q = recent.slice(-300).reverse().find((r) => r.n.id === b);
    if (!q || q.n.sent != null) return;
    const n = wxConv(raw); if (!n || n.sent == null) return;
    q.n.sent = n.sent; q.n._c = n._c;
    dyeQ.push({ x: q.x, y: q.y, r: RAD[n.imp] * .8, c: n._c.map((v) => v * AMT[n.imp] * .6) });
  }
  function heldTick() {
    if (!hold.size) return;
    const now = Date.now();
    for (const [b, h] of hold) { if (now - h.at < HOLD_MS) break; hold.delete(b); take(h.raw); }
  }
  /* imp5（主程序 fireAlert 同一次去重）→ 闪电 + 低语字幕 + 钟鸣 */
  function onAlert(raw) {
    if (!raw || !visible() || rp.on) return;
    const b = baseOf(raw.id);
    const q = recent.slice(-300).reverse().find((r) => r.n.id === b);
    const n = q ? q.n : wxConv(raw); if (!n) return;
    const [x, y] = q ? [q.x, q.y] : npos(n);
    strike(n, x, y);
  }

  /* ───────── 形态 / 显隐 */
  const visible = () => !!mode && !document.hidden && !!fluid;
  function measureMini() {
    const r = X.stage.getBoundingClientRect();
    root.style.left = r.left + 'px'; root.style.top = r.top + 'px'; root.style.width = r.width + 'px'; root.style.height = r.height + 'px';
  }
  function setMode(m) {
    if (m === mode) return;
    const prev = mode;
    if (prev === 'full') { sound.disable(); setSoundUi(); if (rp.on) stopReplay(); }
    mode = m;
    clearTimeout(releaseT);
    root.classList.toggle('on', !!m); root.classList.toggle('full', m === 'full'); root.classList.toggle('mini', m === 'mini');
    root.setAttribute('aria-hidden', m ? 'false' : 'true');
    document.body.classList.toggle('wx-full', m === 'full'); document.body.classList.toggle('wx-mini', m === 'mini');
    closeProbe(); root.classList.remove('hud-on');
    if (m === 'mini') measureMini(); else { root.style.left = root.style.top = root.style.width = root.style.height = ''; }
    if (!m) {
      hiddenAt = Date.now(); stopLoop();
      releaseT = setTimeout(() => { if (!mode) releaseGL(); }, 30e3);   /* 30s 仍未再开：彻底释放 GPU */
      return;
    }
    if (!ensureGL()) return;
    W = root.clientWidth; H = root.clientHeight; ASP = W / Math.max(1, H);
    applySize();
    if (fresh) { preroll(); }
    if (!prev) catchUp();      /* 迷你 ↔ 全屏互切时画面一直在跑：不重复补注 */
    fresh = false;
    if (m === 'full') { pokeHud(); setBtns(); setSoundUi(); tlData = null; drawTimeline(); if (!serAt || Date.now() - serAt > 3 * MIN) loadSeries(); }
    startLoop();
  }
  function open(m = 'full', opt = {}) {
    if (m === 'full') {
      autoIn = !!opt.auto; setMode('full');
      let seen = true; try { seen = !!localStorage.getItem(LEG_KEY); } catch (e) {}
      if (!seen && !autoIn) setTimeout(() => { if (mode === 'full') setLegend(true); }, 900);   /* 首次手动进入：自动弹一次图例 */
      return true;
    }
    return false;
  }
  let autoIn = false;
  function close() {
    if (mode !== 'full') return false;
    autoIn = false; lastAct = Date.now(); setLegend(false);
    setMode(wantMini() ? 'mini' : null);
    return true;
  }
  const wantMini = () => X.mini() && skinOf() === 'weather';
  /* 每秒一次（主程序 frame 的 1Hz 块）+ 迷你切换时立即调用：迷你皮肤 / 空闲自动进入 / 暂存超时 */
  let dbgOn = false;
  function gate() {
    if (dbgOn) debug(true);
    document.body.classList.add('wx-ok');
    const sk = $('btnWxSkin'); if (sk) { sk.classList.toggle('on', skinOf() === 'weather'); }
    if (mode !== 'full') {
      if (wantMini()) { if (mode !== 'mini') setMode('mini'); else measureMini(); }
      else if (mode === 'mini') setMode(null);
    }
    if (!mode && pref.idle > 0 && !devNoIdle && !X.mini() && !(X.busy && X.busy()) && Date.now() - lastAct > pref.idle * MIN) open('full', { auto: true });
    if (!mode) heldTick();
  }
  function setSkin(s) { pref.skin = s === 'weather' ? 'weather' : 'radar'; devSkin = null; savePref(); gate(); }
  function setIdle(min) { pref.idle = Math.max(0, +min || 0); savePref(); lastAct = Date.now(); }
  function escape() {
    if (mode !== 'full') return false;
    if (probe.classList.contains('on')) { closeProbe(); return true; }
    if (legOn()) { setLegend(false); return true; }
    return close();
  }

  /* 活动检测（空闲自动进入）与失焦降帧 */
  const act = () => { lastAct = Date.now(); };
  ['pointermove', 'pointerdown', 'keydown', 'wheel'].forEach((ev) => window.addEventListener(ev, act, { passive: true, capture: true }));
  window.addEventListener('focus', () => { focused = true; });
  window.addEventListener('blur', () => { focused = false; });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopLoop(); hiddenAt = Date.now();
      clearTimeout(releaseT); releaseT = setTimeout(() => { if (document.hidden) { releaseGL(); } }, 60e3);
    } else if (mode) {
      clearTimeout(releaseT);
      if (!fluid) { if (!ensureGL()) return; applySize(); preroll(); }
      catchUp(); fresh = false; startLoop();
    }
  });
  /* 全屏环境屏的键位（捕获阶段拦截，避免穿透到下方雷达的 ←→ 巡航等）；Esc / ⌘K 交给主程序 */
  window.addEventListener('keydown', (e) => {
    if (mode !== 'full' || e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = e.target && e.target.tagName; if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const k = e.key;
    if (k === ' ') { if (rp.on) setPlay(!rp.playing); else startReplay(); }
    else if (k === 'r' || k === 'R') { if (rp.on) stopReplay(); else startReplay(); }
    else if (k === '1' || k === '2' || k === '3') setSpeed([1, 4, 16][+k - 1]);
    else if (k === 's' || k === 'S') toggleSound();
    else if (k === '?' || k === '/' || k === 'h' || k === 'H') setLegend(!legOn());
    else if (k === 'ArrowRight' && rp.on) seek(st.t + HOUR, true);
    else if (k === 'ArrowLeft' && rp.on) seek(st.t - HOUR, true);
    else if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'Backspace') {}
    else return;
    e.preventDefault(); e.stopImmediatePropagation(); pokeHud();
  }, true);
  window.addEventListener('resize', () => { if (mode === 'mini') measureMini(); });

  /* ───────── 指令：#weather:… hash / 命令面板共用（只读 location.hash，无端口轮询）
     步骤用「|」分隔，t=毫秒 为该步前的等待（at=epoch 毫秒 = 等到该绝对时刻，截图对时用）：#weather:mode=full|t=6000&wind=3|t=4000&strike=1|t=4000&probe=.36,.5
     mode=full|mini|off · skin=radar|weather（开发版仅内存）· hud=1 · replay=0.6（今日进度）· speed=4 · pause=1 · live=1
     inject=12 / wind=3 / strike=1 / probe=u,v / freeze=0.1（秒后定格，0 解除）/ layer=loom / lowmotion=1 / noidle=1 ·
     fmt=8（RGBA8 回退自测）——调试类只在开发版生效，只动本模块内存（lowmotion 只切 body 类，不写配置） */
  function cmd(s) {
    const steps = String(s || '').split('|').filter(Boolean);
    let chain = Promise.resolve(X.isDev ? X.isDev() : false).then((v) => { dev = !!v; });
    for (const stp of steps) {
      const P = new URLSearchParams(stp);
      chain = chain.then(() => new Promise((r) => setTimeout(r, P.has('at') ? Math.max(0, +P.get('at') - Date.now()) : +P.get('t') || 0))).then(() => { lastStep = stp; return runStep(P); }).catch((e) => { console.warn('[weather] cmd', e); lastErr = String(e && e.stack || e).slice(0, 300); });
    }
    return chain;
  }
  /* 开发版诊断角标（dbg=1；无端口钩子：状态直接画在窗口里，截图可读） */
  let lastStep = '', lastErr = '', dbgEl = null;
  function debug(on, msg) {
    if (!on) { if (dbgEl) dbgEl.remove(); dbgEl = null; return; }
    if (!dbgEl) { dbgEl = document.createElement('pre'); dbgEl.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);top:6px;z-index:9999;max-width:760px;white-space:pre-wrap;font:10px/1.4 ui-monospace,monospace;color:#9fe;background:rgba(0,10,20,.85);padding:6px 8px;border:1px solid #2a5;pointer-events:none'; document.body.appendChild(dbgEl); }
    dbgEl.textContent = (msg ? msg + '\n' : '') + JSON.stringify(Object.assign(api.state, { step: lastStep.slice(0, 60), err: lastErr || err, W, H })).slice(0, 700);
  }
  async function runStep(P) {
    if (dev && P.has('dbg')) { dbgOn = P.get('dbg') === '1'; debug(dbgOn); }
    if (dev && P.has('fmt')) { fmt8 = P.get('fmt') === '8'; if (fluid) { releaseGL(); } }
    if (dev && P.has('noidle')) devNoIdle = P.get('noidle') === '1';
    if (P.has('lowmotion') && X.setLowMotion) X.setLowMotion(P.get('lowmotion') === '1');
    if (P.has('layer') && X.setLayer) X.setLayer(P.get('layer'));
    if (dev && P.has('skin')) { devSkin = P.get('skin'); gate(); }
    if (P.has('mode')) {
      const m = P.get('mode');
      if (m === 'full') open('full');
      else if (m === 'mini') { if (dev) devSkin = 'weather'; if (mode === 'full') close(); if (!X.mini()) await X.toggleMini(); gate(); }
      else if (m === 'off') { close(); if (X.mini()) await X.toggleMini(); gate(); }
    }
    if (P.has('hud')) { pinHud = P.get('hud') === '1'; if (pinHud) pokeHud(); else root.classList.remove('hud-on'); }
    if (P.has('live')) stopReplay();
    if (P.has('replay')) { const f = clamp(+P.get('replay') || 0, 0, 1), t0 = bjDay0(Date.now()); await startReplay(t0 + f * (Date.now() - t0)); }
    if (P.has('speed')) setSpeed(+P.get('speed') || 1);
    if (P.has('pause')) setPlay(false);
    if (P.has('close')) closeProbe();
    if (!dev) return;
    const pool = () => {
      const t1 = Date.now(), t0 = t1 - 12 * HOUR;
      return prepNews((X.memNews() || []).filter((r) => r && !r.sim && r.time >= t0), t0, t1).news.map((n) => wxEnrich(n));
    };
    if (P.has('inject') && visible()) {
      const k = +P.get('inject') || 8, list = pool().filter((n) => n.imp >= 3).slice(-k);
      list.forEach((n, i) => setTimeout(() => { if (visible()) emit(n, false); }, i * 260));
    }
    if (P.has('wind') && visible()) {
      const k = +P.get('wind') || 3, all = pool();
      let list = all.filter((n) => n._o > 0).slice(-k);
      if (!list.length) list = all.filter((n) => n.imp >= 3).slice(-k).map((n, i) => Object.assign({}, n, { _o: 1 + (i % 2) }));
      list.forEach((n, i) => setTimeout(() => { if (visible()) wind(n); }, i * 500));
    }
    if (P.has('strike') && visible()) {
      const all = pool(), n = all.filter((x) => x.imp === 5).pop() || all.filter((x) => x.imp >= 4).pop() || all.pop();
      if (n) { const q = recent.slice().reverse().find((r) => r.n.id === n.id); const [x, y] = q ? [q.x, q.y] : npos(n); st.lastStrike = -9; strike(n, x, y); }
    }
    if (P.has('probe') && visible()) { const [u, v] = P.get('probe').split(',').map(Number); probeAt(u * W, v * H); }
    if (P.has('freeze')) { const f = +P.get('freeze'); if (f > 0) setTimeout(() => { frozen = true; }, f * 1000); else frozen = false; }
  }

  const api = {
    open, close, escape, gate, cmd, debug, onNews, onRevise, onAlert, setSkin, setIdle, releaseGL,
    commands: () => [
      { k: '市场气象 · 环境屏（全屏大气 · Esc 退出）', run: () => open('full') },
      { k: '市场气象 · 回放今日', run: () => { if (open('full')) setTimeout(() => startReplay(), 300); } },
      { k: '迷你窗皮肤 · ' + (skinOf() === 'weather' ? '切回雷达' : '切换为市场气象'), run: () => { setSkin(skinOf() === 'weather' ? 'radar' : 'weather'); X.toast(skinOf() === 'weather' ? '迷你窗皮肤：市场气象' : '迷你窗皮肤：雷达', 'ok'); } },
    ],
    get covering() { return !!mode && !!fluid; },   /* 主程序据此跳过被完全覆盖的雷达绘制 */
    get mode() { return mode; }, get skin() { return skinOf(); }, get idle() { return pref.idle; },
    get state() { return { mode, fmt: fluid && fluid.format, dims: fluid && fluid.dims, fps, level, replay: rp.on, live: liveQ.length, hold: hold.size, err }; },
  };
  window.__weather = api; /* 调试钩子（只读观察） */
  return api;
}
