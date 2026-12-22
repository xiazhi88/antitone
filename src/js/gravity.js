/* ================= 引力场 MY GRAVITY —— 第 4 舞台图层「我的」 =================
   把宇宙的中心换成你的持仓：持仓是行星（角度 = 板块，尺寸 = 市值，地表 = 涨跌），命中情报像陨石落下，
   传导链是光路，仓位集中度让引力井向板块隆起（潮汐）。无持仓 → 自选按等权当行星；都没有 → 空引力井 + 录入引导。
   移植自 prototypes/gravity/main.js；主程序经 initGravity(deps) 注入依赖（不 import app.js），模式同 initLoom：
     数据：readRange / memNews（72h 情报，loom-data 的 mergeRows/prepNews 同口径）、positions / watch（只读）、industries（东财行业）
     联动：openStock（个股工作台）、addHolding（录入持仓流程）、showDetail / openUrl、radial、setLayer、toast、quality、lowMotion
     开发版调试：isDev（模拟入口的开关）
   渲染由主程序 frame() 驱动：图层可见（含淡入期）才 GRAV.frame；窗口隐藏跳过 WebGL。
   开发模拟（#my:sim=watch|empty|demo、hit=、warn=）只改本模块内存视图，不写 state、不落盘、不同步。 */
import { mergeRows, prepNews } from './loom-data.js';
import { SECT_ANG, MAXP, MAXM, buildView, hitOne, summarize, netSent, hitKey, fmtN, fmtS, fmtPct, fmtSMoney, bj, colOf } from './gravity-model.js';
import { createGravityGL, polar, C, sentCol } from './gravity-gl.js';

const WIN_H = 72, STALE_MS = 90e3, REPLAY_S = 18;
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

export function initGravity(X) {
  const $ = (id) => document.getElementById(id);
  const root = $('gravity'), canvas = $('gvGL'), labelsEl = $('gvLabels'), card = $('gvCard'), leader = $('gvLeader');
  const esc = X.esc, low = () => !!X.lowMotion();
  let gl = null, shown = false, D = null, V = null, planets = [], builtAt = 0, loading = null, needApply = false, sig = '';
  let industry = {}, hitsCache = new Map(), sim = null, dev = false, W = 0, H = 0, sizeKey = '', rzKey = '', rzT = 0, qApplied = -1;
  let lastT = 0, quoteT = 0, pendingOpen = null, err = '';
  const S = { surf: 'today', sel: null, hover: null, openNews: null, filter: 'all', mx: null, my: null };
  const rp = { playing: false, done: true, clock: 0, items: [], landed: new Set(), cursor: 0 };
  const focus = { on: false, target: null, dist: 50, back: false };
  let HOME = null, viewShift = 0, viewShiftT = 0, down = null;
  Promise.resolve(X.isDev && X.isDev()).then((v) => { dev = !!v; }).catch(() => {});

  /* ───────── 数据：本机 store 72h ∪ 内存（织机同口径：mergeRows → prepNews，含旧闻/低价值源过滤） */
  function load() {
    if (loading) return loading;
    root.classList.add('loading');
    loading = (async () => {
      const t1 = Date.now(), t0 = t1 - WIN_H * 3600e3;
      let store = null;
      try { store = await X.readRange(t0, t1); } catch (e) { store = null; }
      const mem = X.memNews() || [];
      const P = prepNews(mergeRows(store || [], mem), t0, t1);
      D = { news: P.news, t0, t1, store: store ? store.length : null, mem: mem.length, dropped: P.dropped, stale: P.stale, dup: P.dupN, ids: new Set(P.news.map((n) => n.id)) };
      hitsCache = new Map();
      if (gl) gl.setField(D.news, t0);
      builtAt = Date.now(); err = '';
      await loadIndustries();
      applyView();
    })().catch((e) => { console.warn('[gravity] load', e); err = String(e && e.message || e); $('gvErr').textContent = '引力场装载失败 · ' + err; }).finally(() => { loading = null; root.classList.remove('loading'); });
    return loading;
  }
  /* 东财行业：主程序缓存（localStorage 7 天）+ 按需补拉；新到的行业触发重排 */
  async function loadIndustries() {
    const codes = [...new Set(src().positions.concat(src().watch).map((p) => String(p.code)))];
    try { const m = await X.industries(codes, () => { needApply = true; }); if (m) industry = Object.assign({}, industry, m); } catch (e) {}
  }
  /* 视图源：真实持仓/自选（只读）；开发模拟只在这里替换为内存副本 */
  function src() {
    let pos = (X.positions() || []).slice(), wl = (X.watch() || []).slice();
    if (sim === 'watch') pos = [];
    else if (sim === 'empty') { pos = []; wl = []; }
    else if (sim === 'demo') pos = wl.filter((w) => w.real && w.realPx > 0).map((w) => ({ code: w.code, name: w.name, realPx: w.realPx, chg: w.chg, real: true, cost: w.base > 0 ? w.base : w.realPx, shares: 10000 / w.realPx, spark: w.spark }));
    return { positions: pos, watch: wl };
  }
  function compute() { const s = src(); return buildView({ positions: s.positions, watch: s.watch, industry, news: D ? D.news : [], hitsCache }); }
  const sigOf = (v) => v.mode + '|' + v.hold.map((h) => h.code + ':' + h.prof.sec).join(',') + '|' + v.sats.map((s) => s.code).join(',');

  /* ───────── 视图装配：行星布局 / 引力井 / 碎屑 / 常驻光路 */
  function applyView() {
    if (!gl || !D) return;
    closeCard(true); stopReplay(true);
    for (const o of planets) gl.removePlanet(o);
    gl.dropPaths(); for (const l of labels.values()) l.el.remove(); labels.clear(); impactNotes.clear();
    const v = (V = compute()); sig = sigOf(v);
    const hold = v.hold, sats = v.sats, empty = v.mode === 'empty';
    root.classList.toggle('is-empty', empty); root.classList.toggle('is-watch', v.mode === 'watch');
    $('gvEmpty').hidden = !empty; $('gvECount').textContent = D.news.length.toLocaleString('en-US');
    const bn = $('gvBanner');
    bn.hidden = v.mode !== 'watch' && !sim;
    bn.innerHTML = (sim ? '<b class="sim">开发模拟 · ' + esc(sim) + ' · 仅内存，不写入持仓/自选</b>' : '') +
      (v.mode === 'watch' ? '<span>自选 · 未持仓：' + hold.length + ' 只按等权（每只名义 ¥1 万）成形，录入持仓后按真实市值计算</span><button id="gvBnAdd">录入持仓</button>' : '');
    const ba = $('gvBnAdd'); if (ba) ba.onclick = () => X.addHolding();
    /* 布局：角度 = 板块，持仓内轨，自选外轨 */
    const many = hold.length > 3, vmax = Math.max(1, ...hold.map((h) => h.value)), Rmax = hold.length > 12 ? 1.15 : many ? 1.6 : 3.1;
    const groups = {}; hold.forEach((h) => (groups[h.prof.sec] ||= []).push(h));
    const orbR = many ? [14.5, 20.5, 26.5] : [18];
    for (const [sec, arr] of Object.entries(groups)) {
      const n = arr.length, spread = Math.min(34, 8 * (n - 1));
      arr.forEach((h, k) => {
        h.ang = (SECT_ANG[sec] ?? 324) + (n > 1 ? (k / (n - 1) - 0.5) * spread : 0);
        h.orb = n > 2 ? orbR[k % orbR.length] : many ? orbR[k % 2] : orbR[0];
        h.R = Math.max(0.75, Rmax * Math.cbrt(h.value / vmax));
      });
    }
    const sg = {}; sats.forEach((s) => (sg[s.prof.sec] ||= []).push(s));
    const imax = Math.max(1e-6, ...sats.map((s) => s.hits.intensity));
    for (const [sec, arr] of Object.entries(sg)) {
      const n = arr.length, spread = Math.min(34, 8.5 * (n - 1));
      arr.forEach((s, k) => { s.ang = (SECT_ANG[sec] ?? 324) + (n > 1 ? (k / (n - 1) - 0.5) * spread : 0); s.orb = 29.5 + (k % 2) * 5; s.R = 0.42 + 0.3 * Math.sqrt(s.hits.intensity / imax); });
    }
    const st = v.stats, U = gl.sheetU;
    U.uNP.value = Math.min(MAXP, hold.length);
    hold.forEach((h, i) => { h.p0 = polar(h.ang, h.orb); U.uPl.value[i].set(h.p0[0], h.p0[1], 0.5 + h.R * 0.85, h.R * 1.6 + 0.9); });
    sats.forEach((s) => (s.p0 = polar(s.ang, s.orb)));
    sheetTarget.depth = hold.length ? 6.5 : 9; sheetTarget.T = st.empty ? 0 : st.tide.T; sheetTarget.dir = st.empty ? 0 : st.tide.dir;
    U.uOrb.value.set(many ? 20.5 : 18, 30);
    const oldW = U.uWell.value.x, oldT = U.uTide.value.clone();
    U.uWell.value.x = sheetTarget.depth; U.uTide.value.set(sheetTarget.dir, sheetTarget.T);
    const emax = Math.max(1e-6, ...hold.map((h) => h.hits.intensity));
    let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    planets = hold.concat(sats).map((b, idx) => {
      const sat = b.kind === 'sat';
      const o = Object.assign(gl.makePlanet(sat, (idx * 1.618) % 10), { b, sat, R: b.R, idx, pos: gl.sheetAt(b.p0[0], b.p0[1]), imp: 0, hov: 0 });
      o.pos.y += b.R * (sat ? 1.6 : 0.95);
      o.mesh.position.copy(o.pos); o.mesh.scale.setScalar(b.R);
      const dd = b.hits.direct, sw = dd.reduce((s, h) => s + (h.s ?? 0) * h.n.imp * h.w, 0), sn = dd.reduce((s, h) => s + (h.s != null ? h.n.imp * h.w : 0), 0);
      o.net = sn ? sw / sn : 0;
      o.thick = sat ? 0 : 0.18 + 0.82 * Math.sqrt(b.hits.intensity / emax);
      if (o.atmo) {
        const k = 1 / (1.05 + 0.32 * o.thick);
        o.atmo.scale.setScalar(b.R / k); o.atmo.position.copy(o.pos); o.au.uK.value = k; o.au.uStr.value = 0.22 + 0.34 * o.thick;
        o.u.uAtm.value.copy(C.cy).lerp(o.net > 0 ? C.red : C.green, Math.min(0.45, Math.abs(o.net) * 0.9)).multiplyScalar(0.8 + 0.4 * o.thick);
      } else o.u.uAtm.value.copy(C.slate).multiplyScalar(0.6);
      gl.addPlanet(o);
      return o;
    });
    applySurface();
    U.uWell.value.x = oldW; U.uTide.value.copy(oldT);
    /* 吸积碎屑：直接命中 = 情绪色亮点；传导 = 青色暗点；泛词传导更小更暗；卫星只挂直接命中 */
    const items = [];
    for (const o of planets) for (const h of o.b.hits.all) {
      if (o.sat && h.kind !== 'direct') continue;
      items.push({ pl: o.idx, direct: h.kind === 'direct', col: h.kind === 'direct' ? sentCol(h.s) : C.cy.clone().multiplyScalar(h.gen ? 0.35 : 0.55), imp: h.n.imp, sat: o.sat, weak: (h.w ?? 1) < 1, key: hitKey(h) });
    }
    debrisIdx = gl.setDebris(items, rnd);
    buildReplayItems(); finalizeReplay();
    hudShown = {}; updateHud(); drawTimeline(); renderMeta(); setupPersistentPaths();
    HOME = homeFor(); focus.back = true;
    if (pendingOpen) { const c = pendingOpen; pendingOpen = null; const o = planets.find((p) => p.b.code === c); if (o) openCard(o); }
  }
  let debrisIdx = new Map();
  const sheetTarget = { depth: 6.5, T: 0, dir: 0 };
  /* 行情轻刷新（2s）：成员 / 板块不变只更新读数与地表；变了才重排 */
  function refreshQuotes() {
    if (!V || !gl || rp.playing) return;
    const v = compute();
    if (sigOf(v) !== sig) { applyView(); return; }
    const by = new Map(v.hold.concat(v.sats).map((b) => [b.code, b]));
    for (const o of planets) { const nb = by.get(o.b.code); if (!nb) continue; for (const k of ['px', 'chg', 'pct', 'real', 'prev', 'value', 'costV', 'pnl', 'pnlPct', 'today', 'prevV', 'w', 'shares', 'cost']) if (k in nb) o.b[k] = nb[k]; }
    V.stats = Object.assign(v.stats, { maxE: v.stats.maxE && { e: v.stats.maxE.e, h: planets.find((o) => o.b.code === v.stats.maxE.h.code)?.b || v.stats.maxE.h } });
    applySurface(); updateHud();
  }

  function surfOf(b) {
    if (S.surf === 'today') return { v: b.pct, full: 4 };
    if (b.kind === 'hold') return { v: b.pnlPct, full: 35 };
    return { v: b.base ? (b.px / b.base - 1) * 100 : 0, full: 35 };
  }
  function applySurface() {
    for (const o of planets) {
      const { v, full } = surfOf(o.b); const t = Math.sqrt(clamp(Math.abs(v) / full, 0, 1));
      const base = Math.abs(v) < 0.05 ? C.slate : v > 0 ? C.red : C.green;
      o.u.uCol.value.copy(C.slate).lerp(base, 0.3 + 0.7 * t).multiplyScalar(0.5 + 0.75 * t);
      o.u.uAmp.value = t;
    }
    $('gvLgSurf').textContent = S.surf === 'today' ? '今日涨跌 · 亮度=幅度' : (V && V.mode === 'watch' ? '自加入涨跌' : '浮盈亏（自选=自加入）');
    root.querySelectorAll('#gvSurf button').forEach((b) => b.classList.toggle('on', b.dataset.s === S.surf));
  }
  function setupPersistentPaths() {
    gl.clearPaths((p) => p.persist);
    if (rp.playing || !V || V.mode === 'empty' || planets.filter((o) => !o.sat).length > 6) return;
    for (const o of planets) {
      if (o.sat) continue;
      o.b.hits.chain.filter((h) => !h.gen).sort((a, b) => b.n.imp - a.n.imp || b.n.t - a.n.t).slice(0, 2)
        .forEach((h, j) => gl.buildPath(h, o, { instant: low(), labels: j === 0, persist: true }));
    }
  }

  /* ───────── HUD */
  let hudShown = {};
  function setTxt(id, html, color) {
    const el = $(id); if (!el) return;
    if (hudShown[id] !== html) { el.innerHTML = html; hudShown[id] = html; if (!low()) { el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick'); } }
    el.style.color = color || '';
  }
  const landF = (x) => rp.done || rp.landed.has(hitKey(x));
  function updateHud() {
    if (!V) return;
    const st = V.stats, wm = V.mode === 'watch';
    $('gvHudDay').textContent = D ? '72h 情报窗 · ' + bj(D.t0).md + ' ' + bj(D.t0).hm + ' – ' + bj(D.t1).md + ' ' + bj(D.t1).hm : '';
    $('gvLblTotal').textContent = wm ? '自选等权组合 · 名义市值' : '持仓总市值';
    $('gvLblPnl').textContent = wm ? '自加入' : '累计浮盈';
    if (st.empty) {
      setTxt('gvTotal', '<small>¥</small>—'); setTxt('gvToday', '—<span>尚无持仓</span>', 'var(--tx3)'); setTxt('gvPnl', '—<span>&nbsp;</span>', 'var(--tx3)');
      setTxt('gvTouched', '0'); setTxt('gvTouchedSub', `72h 经过 ${(D ? D.news.length : 0).toLocaleString('en-US')} 条，未捕获`);
      setTxt('gvNet', '—', 'var(--tx3)'); setTxt('gvNetSub', ''); setTxt('gvMaxE', '—'); setTxt('gvMaxESub', ''); setTxt('gvTide', '—', 'var(--tx3)'); setTxt('gvTideSub', '引力井为空');
      return;
    }
    setTxt('gvTotal', '<small>¥</small>' + fmtN(st.total, 0));
    setTxt('gvToday', `${fmtSMoney(st.today, 0)}<span>${fmtPct(st.todayPct)}</span>`, colOf(st.today));
    setTxt('gvPnl', `${fmtSMoney(st.pnl, 0)}<span>${fmtPct(st.pnlPct)}</span>`, colOf(st.pnl));
    const ids = new Set(), dIds = new Set();
    for (const h of V.hold) for (const x of h.hits.all) { if (!landF(x)) continue; ids.add(x.n.id); if (x.kind === 'direct') dIds.add(x.n.id); }
    const ns = netSent(V.hold, rp.done ? null : landF);
    setTxt('gvTouched', String(ids.size));
    setTxt('gvTouchedSub', `直接 ${dIds.size} · 传导 ${ids.size - dIds.size}（${V.hold.length} 只${wm ? '自选' : '持仓'}${V.cut.hold ? '，另 ' + V.cut.hold + ' 只未上场' : ''}）`);
    setTxt('gvNet', ns.net == null ? '—' : (ns.net > 0 ? '+' : ns.net < 0 ? '−' : '') + Math.abs(ns.net).toFixed(2), ns.net == null ? 'var(--tx3)' : colOf(ns.net, 0.02));
    setTxt('gvNetSub', `imp 加权 · ${ns.n} 条有标注${ns.unl ? ` · ${ns.unl} 条未标注` : ''}`);
    const me = st.maxE && st.maxE.h;
    setTxt('gvMaxE', me ? esc(me.name) : '—');
    setTxt('gvMaxESub', me ? `情报强度 ${me.hits.intensity.toFixed(1)} × 仓位 ${(me.w * 100).toFixed(1)}%` : '');
    const T = st.tide;
    setTxt('gvTide', (T.secW * 100).toFixed(1) + '%', T.T > 0.5 ? 'var(--gold)' : '');
    setTxt('gvTideSub', `${T.sec}板块 · 最大单票 ${esc(T.topH ? T.topH.name : '—')} ${T.topH ? (T.topH.w * 100).toFixed(1) + '%' : ''}`);
  }
  function renderMeta() {
    if (!D) return;
    const srcTxt = D.store != null ? '本机 72h ' + D.store.toLocaleString() + ' 条' : '内存 ' + D.mem.toLocaleString() + ' 条';
    const ind = V ? V.hold.concat(V.sats) : [];
    const em = ind.filter((b) => b.prof.src === 'em').length;
    $('gvMeta').innerHTML = srcTxt + ' → 入场 <b>' + D.news.length.toLocaleString() + '</b> 条' + (D.stale ? ' · 剔除旧闻 ' + D.stale : '') +
      ' · 行业 东财 ' + em + '/' + ind.length + (V && (V.cut.hold || V.cut.sats) ? ' · 超上限截断 ' + (V.cut.hold + V.cut.sats) + ' 只' : '') + '<span id="gvFps"></span>';
    $('gvMeta').title = '板块/行业：东财 industry_em → 10 板块映射表（按行业维护）；取不到行业的代码按其直接相关新闻的多数板块推断。\n传导命中：情报传导链节点命中该行业关键词表；泛词（算力/黄金/有色等）只计 0.35 权重且要求节点方向非 0。';
  }

  /* ───────── 回放 72h */
  function buildReplayItems() {
    const items = [];
    for (const o of planets) for (const h of o.b.hits.all) { if (o.sat && h.kind !== 'direct') continue; items.push({ o, h, key: hitKey(h) }); }
    items.sort((a, b) => a.h.n.t - b.h.n.t);
    rp.items = items;
  }
  function finalizeReplay() {
    rp.done = true; rp.playing = false; rp.clock = D ? D.t1 : 0; gl.fieldU.uClock.value = WIN_H;
    gl.fillCap(0); for (const it of rp.items) gl.setCap(gl.nIndexOf(it.h.n.id), 1);
    gl.debrisVis(null, 1);
    const b = $('gvPlay'); b.classList.remove('on'); b.querySelector('span').textContent = '回放 72h';
    $('gvClock').textContent = ''; $('gvTitle').textContent = V && !V.stats.empty ? '72h 全部落定 · 点时间轴刻度看单条情报' : '';
  }
  function startReplay() {
    if (!V || V.stats.empty) return;
    if (low()) { X.toast('低动效模式下回放已关闭', 'ok'); return; }
    closeCard(true); gl.clearPaths();
    Object.assign(rp, { playing: true, done: false, clock: D.t0, landed: new Set(), cursor: 0, speed: WIN_H * 3600e3 / REPLAY_S });
    gl.fillCap(0); gl.debrisVis(null, 0);
    const b = $('gvPlay'); b.classList.add('on'); b.querySelector('span').textContent = '暂停';
    updateHud();
  }
  function stopReplay(finish) {
    if (!rp.playing && !finish) return;
    rp.playing = false;
    if (finish) { if (gl) gl.clearMeteors(); if (gl && D) { finalizeReplay(); updateHud(); setupPersistentPaths(); } }
    else { const b = $('gvPlay'); b.classList.remove('on'); b.querySelector('span').textContent = '继续'; }
  }
  function land(it, soft) {
    const { o, h, key } = it; rp.landed.add(key);
    const di = debrisIdx.get(key); if (di != null) gl.debrisVis(di, 1);
    gl.setCap(gl.nIndexOf(h.n.id), 1);
    if (!soft) impact(o, h);
    updateHud();
  }
  const impactNotes = new Map();
  function impact(o, h, colOverride) {
    const col = colOverride || (h.kind === 'direct' ? sentCol(h.s) : C.cy.clone());
    o.imp = h.kind === 'direct' ? (o.sat ? 0.6 : 1) : 0.55;
    o.u.uImpDir.value.copy(o.lastFrom || new (o.pos.constructor)(0, 1, 0)).normalize(); o.u.uImpCol.value.copy(col);
    gl.shock(o.pos, o.R, col.clone().multiplyScalar(o.sat ? 0.5 : 1));
    const l = labels.get('p' + o.idx); if (l && !o.sat) { l.el.classList.remove('flash'); void l.el.offsetWidth; l.el.classList.add('flash'); }
    if (!o.sat && (h.kind === 'direct' && h.n.imp >= 3 || h.live)) impactNotes.set(o.idx, { h, t: 0 });
  }
  /* 陨石出发点：微粒场里该条的位置；场外（实时新到）按板块方位 */
  function originOf(n) {
    const i = gl.nIndexOf(n.id);
    if (i != null) return gl.fieldPos(i);
    const [x, z] = polar((SECT_ANG[n.sec] ?? Math.random() * 360) + (Math.random() - 0.5) * 16, 46);
    return new (gl.core.position.constructor)(x, 6 + Math.random() * 4, z);
  }
  function launchFor(it, onLand) {
    const { o, h } = it; const S0 = originOf(h.n);
    gl.setCap(gl.nIndexOf(h.n.id), 1);
    const col = h.kind === 'direct' ? sentCol(h.s) : C.cy.clone();
    const done = onLand || (() => land(it));
    if (h.kind === 'direct') {
      const V3 = o.pos.constructor;
      const P3dir = S0.clone().sub(o.pos).setY(0).normalize();
      const tang = new V3(-P3dir.z, 0, P3dir.x).multiplyScalar((String(h.n.id).length % 2 ? 1 : -1) * 10);
      const P1 = S0.clone().add(tang).add(new V3(0, 5, 0)).lerp(o.pos, 0.18);
      const P2 = o.pos.clone().addScaledVector(P3dir, o.R * 4 + 3).add(new V3(0, o.R * 2.5 + 2, 0));
      const end = o.pos.clone().add(P2.clone().sub(o.pos).normalize().multiplyScalar(o.R));
      o.lastFrom = P2.clone().sub(o.pos).normalize();
      gl.launchMeteor({ P: [S0, P1, P2, end], dur: 1.5 + Math.random() * 0.6, col, size: (o.sat ? 3.5 : 5.5 + h.n.imp * 1.5) * ((h.w ?? 1) < 1 ? 0.6 : 1), bright: o.sat ? 0.45 : 1, onLand: done });
    } else if (h.gen) { done(); }   /* 泛词传导：不飞光路，只悄悄落账 */
    else {
      const p = gl.buildPath(h, o, { life: 3.4, labels: false });
      for (const q of gl.paths) if (!q.persist && !q.sel) q.labels = false;
      p.labels = true;
      o.lastFrom = p.pts[p.pts.length - 2].clone().sub(o.pos).normalize();
      gl.launchMeteor({ poly: p.poly, dur: 1.4, col, size: 3.2, bright: 0.9, onLand: done });
    }
  }
  function stepReplay(dt) {
    if (!rp.playing) return;
    rp.clock = Math.min(D.t1, rp.clock + dt * rp.speed);
    gl.fieldU.uClock.value = (rp.clock - D.t0) / 3600e3;
    let n = 0;
    while (rp.cursor < rp.items.length && rp.items[rp.cursor].h.n.t <= rp.clock) {
      const it = rp.items[rp.cursor++];
      if (low() || n++ > 6) land(it, true); else launchFor(it);   /* 同一帧扎堆：前几条飞，其余直接落账（陨石上限 ${MAXM}） */
      if (!it.o.sat) $('gvTitle').innerHTML = `<span style="color:${it.h.kind === 'direct' ? 'var(--tx)' : 'var(--cy)'}">${esc(it.o.b.name)}</span>　${esc(it.h.n.title)}`;
    }
    const b = bj(rp.clock); $('gvClock').textContent = `${b.md} ${b.hm}`;
    if (rp.clock >= D.t1 && rp.cursor >= rp.items.length && !gl.meteorsBusy()) stopReplay(true);
  }
  $('gvPlay').addEventListener('click', () => {
    if (rp.playing) stopReplay(false);
    else if (!rp.done && D && rp.clock < D.t1) { rp.playing = true; const b = $('gvPlay'); b.classList.add('on'); b.querySelector('span').textContent = '暂停'; }
    else startReplay();
  });

  /* ───────── 实时：主程序 addNews → onNews（命中即陨石落下）；预警 → flash */
  let liveQ = [];
  function onNews(raw) {
    if (!raw || !raw.title) return;
    if (!shown || !D || !V || loading) { if (D) liveQ.push(raw); if (liveQ.length > 200) liveQ.shift(); return; }
    ingest(raw);
  }
  function ingest(raw) {
    const P = prepNews([raw], D.t0, Date.now() + 60e3);
    const n = P.news[0]; if (!n || D.ids.has(n.id)) return;
    D.ids.add(n.id); D.news.push(n); D.t1 = Math.max(D.t1, n.t);
    let any = false;
    for (const o of planets) {
      const h = hitOne(n, o.b.code, o.b.prof);
      if (!h || (o.sat && h.kind !== 'direct')) continue;
      any = true; h.live = true;
      const hh = o.b.hits; o.b.hits = summarize(hh.direct.concat(h.kind === 'direct' ? [h] : []), hh.chain.concat(h.kind === 'chain' ? [h] : []));
      const it = { o, h, key: hitKey(h) };
      rp.items.push(it);
      if (!rp.playing) launchFor(it, () => { impact(o, h); updateHud(); drawTimeline(); });
      $('gvClock').textContent = '实时 ' + bj(n.t).hm;
      $('gvTitle').innerHTML = `<span style="color:${h.kind === 'direct' ? 'var(--tx)' : 'var(--cy)'}">${esc(o.b.name)}</span>　${esc(n.title)}`;
    }
    if (any) { hitsCache = new Map(); if (S.sel) renderList(); }
  }
  function flash(code, why) {
    if (!shown || !gl) return;
    const o = planets.find((p) => p.b.code === String(code)); if (!o) return;
    o.imp = 1; o.u.uImpCol.value.copy(C.gold); o.u.uImpDir.value.set(0, 1, 0);
    gl.shock(o.pos, o.R * 1.3, C.gold.clone()); setTimeout(() => shown && gl && gl.shock(o.pos, o.R, C.gold.clone()), 260);
    impactNotes.set(o.idx, { h: { n: { title: '⚡ ' + (why || '预警触发') }, s: null, warn: true }, t: 0 });
    const l = labels.get('p' + o.idx); if (l) { l.el.classList.remove('flash'); void l.el.offsetWidth; l.el.classList.add('flash'); }
  }

  /* ───────── 时间轴 */
  const tlC = $('gvTlCv'), tlTip = $('gvTip');
  let tlMarks = [];
  function drawTimeline() {
    if (!V || !D || !shown) return;
    const r = tlC.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (!r.width) return;
    tlC.width = r.width * dpr; tlC.height = r.height * dpr;
    const x = tlC.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = r.width, h = r.height, base = 30, T0 = D.t0, T1 = Math.max(D.t1, T0 + 1);
    const Xf = (t) => ((t - T0) / (T1 - T0)) * w;
    x.clearRect(0, 0, w, h);
    const BJ = 8 * 3600e3, day0 = Math.floor((T0 + BJ) / 86400e3) * 86400e3 - BJ;
    for (let d = day0; d < T1; d += 86400e3) {
      if (X.isTradeDay && !X.isTradeDay(d)) continue;
      for (const [a, b] of [[9.5, 11.5], [13, 15]]) { const t0 = d + a * 3600e3, t1 = d + b * 3600e3; if (t1 < T0 || t0 > T1) continue; x.fillStyle = 'rgba(127,216,255,.045)'; x.fillRect(Xf(t0), 2, Xf(t1) - Xf(t0), base - 2); }
    }
    const NB = WIN_H, bins = new Array(NB).fill(0); for (const n of D.news) { const k = Math.floor((n.t - T0) / 3600e3); if (k >= 0 && k < NB) bins[k]++; }
    const bm = Math.max(1, ...bins);
    x.beginPath(); x.moveTo(0, base);
    bins.forEach((c, k) => { const y = base - (c / bm) * 12; x.lineTo(Xf(T0 + k * 3600e3), y); x.lineTo(Xf(T0 + (k + 1) * 3600e3), y); });
    x.lineTo(w, base); x.closePath(); x.fillStyle = 'rgba(148,180,230,.07)'; x.fill();
    x.fillStyle = 'rgba(148,180,230,.22)'; x.fillRect(0, base, w, 1);
    x.font = '10px "IBM Plex Mono","PingFang SC",monospace'; x.textBaseline = 'top';
    x.fillStyle = 'rgba(102,118,143,.9)'; x.fillText(bj(T0).md + ' ' + bj(T0).hm, 0, base + 5);
    for (let d = day0 + 86400e3; d < T1; d += 86400e3) {
      const xx = Xf(d); if (xx > w - 60 || xx < 76) continue;   /* 让开起点标注 */ const b = bj(d + 3600e3);
      x.fillStyle = 'rgba(148,180,230,.25)'; x.fillRect(xx, 0, 1, base + 3);
      x.fillStyle = 'rgba(102,118,143,.9)'; x.fillText(b.md + ' 周' + b.dow, xx + 4, base + 5);
    }
    tlMarks = [];
    for (const o of planets) { if (o.sat) continue; for (const hh of o.b.hits.all) if (!hh.gen) tlMarks.push({ o, h: hh, x: Xf(hh.n.t) }); }
    tlMarks.sort((a, b) => (a.h.kind === 'direct') - (b.h.kind === 'direct'));
    for (const m of tlMarks) {
      const d = m.h.kind === 'direct', hh = (d ? 5 + m.h.n.imp * 4.2 : 4 + m.h.n.imp * 2) * ((m.h.w ?? 1) < 1 ? 0.6 : 1);
      x.fillStyle = d ? (m.h.s == null || Math.abs(m.h.s) < 0.05 ? 'rgba(233,239,248,.75)' : m.h.s > 0 ? '#F2606B' : '#3ED3A3') : 'rgba(127,216,255,.55)';
      x.fillRect(Math.round(m.x) - (d ? 1 : 0.5), base - hh, d ? 2 : 1, hh);
      if (d && m.h.n.imp >= 4) { x.beginPath(); x.arc(m.x, base - hh - 2.5, 1.6, 0, 7); x.fill(); }
    }
  }
  function tlPick(ev) {
    const r = tlC.getBoundingClientRect(); const mx = ev.clientX - r.left; let best = null, bd = 6;
    for (const m of tlMarks) { const d = Math.abs(m.x - mx) - (m.h.kind === 'direct' ? 0.8 : 0); if (d < bd) { bd = d; best = m; } }
    return best;
  }
  tlC.addEventListener('mousemove', (ev) => {
    const best = tlPick(ev);
    if (!best) { tlTip.style.opacity = 0; return; }
    const b = bj(best.h.n.t);
    tlTip.innerHTML = `<span class="mono">${b.md} ${b.hm}</span><span style="color:${best.h.kind === 'direct' ? 'var(--tx)' : 'var(--cy)'}">${esc(best.o.b.name)}${best.h.kind === 'direct' ? '' : ' · 传导'}</span>　${esc(best.h.n.title)}`;
    tlTip.style.left = clamp(best.x, 140, tlC.clientWidth - 140) + 'px'; tlTip.style.opacity = 1;
  });
  tlC.addEventListener('mouseleave', () => (tlTip.style.opacity = 0));
  tlC.addEventListener('click', (ev) => { const best = tlPick(ev); if (best) { if (rp.playing) stopReplay(true); openCard(best.o, best.h.n.id + '|' + best.h.kind); } });

  /* ───────── 行星卡片（就地展开 + 引线） */
  function openCard(o, focusKey) {
    if (rp.playing) stopReplay(true);
    S.sel = o; S.openNews = focusKey || null; S.filter = 'all';
    const b = o.b, hold = b.kind === 'hold', k = b.hits;
    const tag = b.wl ? '<span class="tag">自选 · 未持仓 · 等权</span>' : b.kind === 'sat' ? '<span class="tag dim">自选 · 未持仓</span>' : '';
    const cell = (l, v) => `<div><span>${l}</span><b>${v}</b></div>`;
    const cur = /^[A-Z]/.test(b.code) ? '$' : /^\d{4,5}$/.test(b.code) ? 'HK$' : '¥';
    const self = b.base ? (b.px / b.base - 1) * 100 : null;
    const grid = hold && !b.wl ? [
      cell('持仓', fmtN(b.shares, 0) + ' 股'), cell('成本', fmtN(b.cost)), cell('市值', cur + fmtN(b.value, 0)),
      cell('浮盈', `<span style="color:${colOf(b.pnl)}">${fmtS(b.pnl, 0)} <small>${fmtPct(b.pnlPct)}</small></span>`),
      cell('今日', `<span style="color:${colOf(b.today)}">${fmtS(b.today, 0)}</span>`), cell('仓位占比', (b.w * 100).toFixed(1) + '%'),
    ] : [
      cell('加入价', b.base ? fmtN(b.base) : '—'), cell('自加入', self != null ? `<span style="color:${colOf(self)}">${fmtPct(self)}</span>` : '—'),
      cell(b.wl ? '等权占比' : '今日', b.wl ? (b.w * 100).toFixed(1) + '%' : `<span style="color:${colOf(b.pct)}">${fmtPct(b.pct)}</span>`),
    ];
    const secNote = b.prof.src === 'em' ? '' : b.prof.src === 'news' ? ' <em title="取不到东财行业：按该代码相关新闻的多数板块推断">· 板块按新闻推断</em>' : ' <em>· 行业未识别</em>';
    const nGen = k.chain.filter((h) => h.gen).length;
    card.innerHTML = `
      <div class="c-hd">
        <div class="c-meta"><span class="sd"></span>${esc(b.prof.sec)} · ${esc(b.prof.ind)}${secNote}${tag}<button class="x" aria-label="关闭">✕</button></div>
        <h3>${esc(b.name)}<span class="mono">${esc(b.code)}</span></h3>
        <div class="c-px"><span class="p mono" style="color:${colOf(b.pct)}">${b.px ? fmtN(b.px) : '—'}</span><span class="d mono" style="color:${colOf(b.pct)}">${b.real ? fmtS(b.px - b.prev) + '　' + fmtPct(b.pct) : '未取到行情'}</span></div>
      </div>
      <div class="c-grid">${grid.join('')}</div>
      <div class="c-sec"><h4>72h 命中情报<span class="mono">${k.direct.length} 直接${o.sat ? '' : ' · ' + (k.chain.length - nGen) + ' 传导' + (nGen ? ' · ' + nGen + ' 泛词' : '')}</span>
        <span class="flt"><button data-f="all" class="on">全部</button><button data-f="direct">直接</button>${o.sat ? '' : '<button data-f="chain">传导</button>'}</span></h4></div>
      <div class="c-list" id="gvList"></div>
      <div class="c-act"><button class="c-ws">个股工作台 ›</button></div>`;
    card.hidden = false; card.pos = null;
    card.querySelector('.x').onclick = () => closeCard();
    card.querySelector('.c-ws').onclick = () => X.openStock(b.code);
    card.querySelectorAll('.flt button').forEach((bt) => (bt.onclick = () => { S.filter = bt.dataset.f; card.querySelectorAll('.flt button').forEach((q) => q.classList.toggle('on', q === bt)); renderList(); }));
    renderList();
    gl.sheetU.uSel.value.set(b.p0[0], b.p0[1], o.R * 2.6);
    focus.on = true; focus.target = o.pos.clone(); focus.dist = clamp(o.R * 7 + 42, 44, 70) * (HOME ? HOME.k : 1);
    viewShiftT = W * 0.2; root.classList.add('card-on');   /* 舞台窄：行星让到 0.3W，卡片固定在右侧；HUD 读数让位 */
    gl.clearPaths((p) => !p.persist || p.planet !== o);
    if (!o.sat) o.b.hits.chain.filter((h) => !h.gen).sort((a, c) => c.n.imp - a.n.imp).slice(0, 3).forEach((h) => { if (!gl.paths.some((p) => p.hit === h && !p.dying)) gl.buildPath(h, o, { labels: false, persist: true }); });
    if (focusKey) { const el = card.querySelector(`[data-k="${CSS.escape(focusKey)}"]`); if (el) el.scrollIntoView({ block: 'center' }); }
  }
  function renderList() {
    const o = S.sel; if (!o) return;
    let arr = o.b.hits.all.filter((h) => (o.sat ? h.kind === 'direct' : true));
    if (S.filter !== 'all') arr = arr.filter((h) => h.kind === S.filter);
    arr = arr.slice().sort((a, b) => (a.gen ? 1 : 0) - (b.gen ? 1 : 0) || b.n.t - a.n.t);
    const list = card.querySelector('#gvList'); if (!list) return;
    if (!arr.length) { list.innerHTML = `<div class="nomore">72h 内没有${S.filter === 'chain' ? '传导链' : ''}命中该股的情报</div>`; return; }
    list.innerHTML = arr.slice(0, 160).map((h) => {
      const b = bj(h.n.t), key = h.n.id + '|' + h.kind, open = S.openNews === key;
      const sc = h.s == null ? 'var(--tx4)' : colOf(h.s, 0.05);
      const imp = [1, 2, 3, 4, 5].map((i) => `<i class="${i <= h.n.imp ? 'on' : ''}"></i>`).join('');
      const kind = h.kind === 'direct' ? ((h.w ?? 1) < 1 ? '<span class="k w" title="多票汇总稿且未点名：权重 ×0.35">汇总</span>' : '<span class="k d">直接</span>') : (h.gen ? '<span class="k g" title="泛词命中：权重再 ×0.35">泛词</span>' : '<span class="k c">传导</span>');
      return `<div class="nw ${open ? 'open' : ''}" data-k="${esc(key)}">
        <div class="tm">${b.hm}<b>${b.md} 周${b.dow}</b></div>
        <div><div class="tt">${esc(h.n.title)}</div>
          <div class="bd">${kind}<span class="imp">${imp}</span><span class="sd" style="background:${sc}"></span><span>${h.s == null ? '情绪未标注' : (h.kind === 'direct' ? '情绪 ' : '节点方向 ') + (h.s > 0 ? '+' : h.s < 0 ? '−' : '') + Math.abs(h.s).toFixed(2)}</span><span>${esc(h.n.src || '')}</span></div></div>
        ${open ? chainHtml(h) : ''}</div>`;
    }).join('');
    list.querySelectorAll('.nw').forEach((el) => (el.onclick = (ev) => {
      const a = ev.target.closest('[data-act]');
      const key = el.dataset.k, h = arr.find((x) => x.n.id + '|' + x.kind === key);
      if (a) { if (a.dataset.act === 'url') X.openUrl(h.n.url); else X.showDetail(h.n._raw || h.n); return; }
      S.openNews = S.openNews === key ? null : key; renderList();
      if (S.openNews && h) showNewsInScene(o, h); else gl.clearPaths((p) => p.sel);
    }));
  }
  function chainHtml(h) {
    const n = h.n, me = S.sel.b;
    const dirTxt = (d) => (d > 0 ? '<i style="color:var(--red)">↑ 利好</i>' : d < 0 ? '<i style="color:var(--green)">↓ 利空</i>' : '<i style="color:var(--tx3)">— 中性</i>');
    let steps = `<div class="st"><b>事件</b><p>${esc(n.src || '')} · 重要度 ${n.imp}${n.dup ? ` · 另有 ${n.dup} 条转载已合并` : ''}</p></div>`;
    if (h.kind === 'direct') {
      const why = h.via === 'tk' ? `情报标的代码含 ${esc(me.code)}（该条标的 ≤3 只）` : h.via === '汇总' ? `情报标的代码含 ${esc(me.code)}，但为多票汇总稿且未点名 · 权重 ×0.35` : `标题/摘要含${esc(h.via)}`;
      steps += `<div class="st me"><b>直接命中 ${esc(me.name)}</b><p>${why}</p></div>`;
      if (n.ch && n.ch.length) steps += `<div class="st"><b>同条情报另附传导链</b><p>${n.ch.map((c) => esc(c.n)).join(' → ')}</p></div>`;
    } else {
      n.ch.slice(0, h.node + 1).forEach((c, j) => {
        steps += `<div class="st ${j === h.node ? 'hit' : ''}"><b>${esc(c.n)}</b>${dirTxt(c.d)}<p>${esc(c.e || '（无影响描述）')}${c.c != null ? ` · 置信 ${Math.round(c.c * 100)}%` : ''}</p></div>`;
      });
      steps += `<div class="st me"><b>${esc(me.name)}</b><p>东财行业「${esc(me.prof.ind)}」的${h.gen ? '泛词' : '关键词'}命中节点「${esc(h.via)}」${h.gen ? ' · 泛词权重 ×0.35' : ''}</p></div>`;
    }
    return `<div class="chain">${steps}<div class="acts"><a data-act="detail">在左栏看详情 ›</a>${/^https?:/.test(n.url || '') ? '<a data-act="url">原文 ↗</a>' : ''}</div></div>`;
  }
  function showNewsInScene(o, h) {
    gl.clearPaths((p) => p.sel);
    if (h.kind === 'chain') { const p = gl.buildPath(h, o, { labels: true, sel: true }); for (const q of gl.paths) if (q !== p) q.labels = false; }
    else launchFor({ o, h, key: '__echo' }, () => impact(o, h));
  }
  function closeCard(silent) {
    if (!S.sel && card.hidden) return;
    S.sel = null; S.openNews = null; card.hidden = true; root.classList.remove('card-on');
    leader.querySelector('path').setAttribute('d', ''); leader.querySelector('circle').setAttribute('r', 0);
    if (gl) { gl.sheetU.uSel.value.z = -1; gl.clearPaths((p) => p.sel); }
    focus.on = false; focus.back = !silent; viewShiftT = homeShift();
    if (!silent && gl) { for (const p of gl.paths) if (p.persist) p.labels = true; setupPersistentPaths(); }
  }

  /* ───────── 空态 / 控件 */
  $('gvEmptyAdd').onclick = () => X.addHolding();
  $('gvEmptyWatch').onclick = () => X.addWatch();
  root.querySelector('#gvSurf').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.surf = b.dataset.s; applySurface(); });
  $('gvLegBtn').onclick = () => root.classList.toggle('legend-on');
  window.addEventListener('keydown', (e) => {
    if (!shown || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    if (e.key === 'r' || e.key === 'R') { e.preventDefault(); $('gvPlay').click(); }
    else if (e.key === '0') { e.preventDefault(); home(); }
  });

  /* ───────── 拾取（屏幕空间，只在本画布） */
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; const p = local(e); down = p; root.classList.add('drag'); focus.on = false; focus.back = false; });
  canvas.addEventListener('pointerup', (e) => {
    root.classList.remove('drag');
    if (!down) return; const p = local(e); const moved = Math.hypot(p.x - down.x, p.y - down.y) > 4; down = null;
    if (moved) return;
    const o = pick(p.x, p.y);
    if (o) openCard(o); else closeCard();
  });
  canvas.addEventListener('pointermove', (e) => { const p = local(e); S.mx = p.x; S.my = p.y; });
  canvas.addEventListener('pointerleave', () => { S.mx = null; });
  canvas.addEventListener('wheel', () => { focus.on = false; focus.back = false; }, { passive: true });
  canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); X.radial(e); });
  function pick(x, y) {
    let best = null, bd = Infinity;
    for (const o of planets) { if (!o.scr || !o.scr.vis) continue; const d = Math.hypot(o.scr.x - x, o.scr.y - y); const lim = Math.max(o.scr.r + 6, 12); if (d < lim && o.scr.z < bd) { bd = o.scr.z; best = o; } }
    return best;
  }

  /* ───────── 相机 */
  const homeShift = () => -W * 0.08;
  function homeFor() {
    const V3 = gl.core.position.constructor;
    const aspect = W / Math.max(1, H), k = clamp(Math.pow(1.68 / aspect, 0.72), 1, 1.6);
    const empty = V && V.stats.empty;
    return { target: empty ? new V3(0, -4, 17) : new V3(0, -2.5, 0), dist: 96 * k, k };
  }
  function home() { closeCard(true); HOME = homeFor(); focus.on = false; focus.back = true; viewShiftT = homeShift(); }
  function stepFocus(dt) {
    const c = gl.controls, cam = gl.camera, k = 1 - Math.exp(-dt * (low() ? 30 : 3.2));
    if (focus.on && focus.target) {
      c.target.lerp(focus.target, k);
      const d = cam.position.distanceTo(c.target), nd = lerp(d, focus.dist, k);
      cam.position.sub(c.target).setLength(nd).add(c.target);
      if (Math.abs(nd - focus.dist) < 0.05) focus.on = false;
    } else if (focus.back && HOME) {
      c.target.lerp(HOME.target, k);
      const d = cam.position.distanceTo(c.target), nd = lerp(d, HOME.dist, k);
      cam.position.sub(c.target).setLength(nd).add(c.target);
      if (c.target.distanceTo(HOME.target) < 0.05 && Math.abs(nd - HOME.dist) < 0.1) focus.back = false;
    }
  }

  /* ───────── DOM 标签池 & 卡片跟随 */
  const labels = new Map();
  function label(key, cls, html) {
    let l = labels.get(key);
    if (!l) { const el = document.createElement('div'); el.className = 'pl ' + cls; labelsEl.appendChild(el); l = { el, html: null, cls }; labels.set(key, l); }
    if (html !== undefined && html !== l.html) { l.el.innerHTML = html; l.html = html; }
    if (cls !== l.cls) { l.el.className = 'pl ' + cls; l.cls = cls; }
    l.live = true; return l;
  }
  let occluders = [], occN = 0;
  function place(l, x, y, ax = 0.5, ay = 0, op = 1) {
    if (!l.w || l.html !== l.mh) { l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; l.mh = l.html; }
    let lx = x - l.w * ax, ly = y - l.h * ay;
    if (l.cls.startsWith('node') || l.cls === 'impact') { lx = clamp(lx, 10, W - l.w - 10); ly = clamp(ly, 50, H - 120); }
    for (const r of occluders) if (lx < r.right && lx + l.w > r.left && ly < r.bottom && ly + l.h > r.top) { op *= 0.15; break; }
    l.el.style.transform = `translate3d(${lx.toFixed(1)}px,${ly.toFixed(1)}px,0)`;
    l.el.style.opacity = op;
  }
  let secCount = {};
  function stepLabels(dt) {
    if (occN++ % 30 === 0) {
      const rr = root.getBoundingClientRect();
      occluders = ['gvHud', 'gvCtrl', 'gvTl', 'gvCard', 'gvBanner', 'layerDock', 'coWrap'].map((id) => $(id)).filter((e) => e && !e.hidden && e.offsetParent !== null)
        .map((e) => { const r = e.getBoundingClientRect(); return { left: r.left - rr.left, right: r.right - rr.left, top: r.top - rr.top, bottom: r.bottom - rr.top }; });
      secCount = {}; for (const n of D.news) secCount[n.sec] = (secCount[n.sec] || 0) + 1;
    }
    for (const l of labels.values()) l.live = false;
    const v = V, heldSecs = new Set(v.hold.map((h) => h.prof.sec)), tmp = gl.core.position.clone();
    for (const [sec, ang] of Object.entries(SECT_ANG)) {
      const [x, z] = polar(ang, 52); const s = gl.project(gl.sheetAt(x, z, tmp));
      place(label('s' + sec, 'sect' + (heldSecs.has(sec) ? ' act' : ''), `${sec}<b>${secCount[sec] || 0}</b>`), s.x, s.y, 0.5, 0.5, s.vis && s.x > 30 && s.x < W - 30 && s.y > 30 && s.y < H - 30 ? 1 : 0);
    }
    if (v.hold.length) { const p = gl.core.position.clone(); p.y -= 1.6; const s = gl.project(p); place(label('core', 'core', `<b>YOU</b>${v.hold.length} 只${v.mode === 'watch' ? '自选' : '持仓'}`), s.x, s.y, 0.5, 0, s.vis ? 1 : 0); }
    const st = v.stats, rects = [];
    if (!st.empty && st.tide.T > 0.45) {
      let s;
      for (const [da, rr] of [[24, 28], [-24, 28], [34, 22], [-34, 22], [0, 34]]) {
        const [x, z] = polar(st.tide.dir / DEG + da, rr); const p = gl.sheetAt(x, z, tmp); p.y += 2.4; s = gl.project(p);
        if (s.x > W * 0.3 && s.x < W - 90 && s.y > 90 && s.y < H - 170 && planets.every((o) => o.sat || !o.scr || Math.hypot(o.scr.x - s.x, o.scr.y + o.scr.r + 26 - s.y) > o.scr.r + 70)) break;
      }
      const tl = label('tide', 'tide', `<b>潮汐 ${(st.tide.secW * 100).toFixed(0)}%</b>仓位向「${esc(st.tide.sec)}」隆起`);
      place(tl, s.x, s.y, 0.5, 0, s.vis ? (S.sel ? 0.35 : 1) : 0);
      rects.push({ left: s.x - tl.w / 2 - 6, right: s.x + tl.w / 2 + 6, top: s.y - 4, bottom: s.y + tl.h + 4 });
    }
    const hov = S.mx != null && !down ? pick(S.mx, S.my) : null;
    if (hov !== S.hover) { S.hover = hov; root.classList.toggle('hov', !!hov); }
    const order = planets.slice().sort((a, b) => (a.sat - b.sat) || ((b.b.value || 0) - (a.b.value || 0)) || (b.b.hits.intensity - a.b.hits.intensity));
    const small = v.hold.length > 3;
    for (const o of order) {
      const s = gl.project(o.pos); const r = gl.pixelR(o.pos, o.R); o.scr = { ...s, r };
      if (!o.sat && !small) rects.push({ left: s.x - 70, right: s.x + 70, top: s.y + r, bottom: s.y + r * 1.3 + 56 });
      o.hov = lerp(o.hov, (hov === o || S.sel === o) ? 1 : 0, 1 - Math.exp(-dt * 10)); o.u.uHover.value = o.hov;
      const b = o.b;
      if (o.sat) {
        const l = label('p' + o.idx, 'sat' + (hov === o ? ' hov' : ''), `${esc(b.name)}<span class="mono" style="color:${colOf(b.pct)}">${b.real ? fmtPct(b.pct) : '—'}</span>`);
        if (!l.w) { l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; }
        const rc = { left: s.x - l.w / 2 - 3, right: s.x + l.w / 2 + 3, top: s.y + r + 5, bottom: s.y + r + 5 + l.h };
        const clash = hov !== o && rects.some((q) => rc.left < q.right && rc.right > q.left && rc.top < q.bottom && rc.bottom > q.top);
        if (!clash) rects.push(rc);
        place(l, s.x, s.y + r + 5, 0.5, 0, s.vis && !clash ? (S.sel && S.sel !== o ? 0.3 : 1) : 0); continue;
      }
      const surfV = S.surf === 'today' ? b.pct : (b.wl ? (b.base ? (b.px / b.base - 1) * 100 : 0) : b.pnlPct);
      const sub = b.wl ? `自选 · 未持仓 · 自加入 <b style="color:${colOf(b.pnlPct)}">${fmtPct(b.pnlPct, 1)}</b>` : `${fmtN(b.shares, 0)} 股 · 浮盈 <b style="color:${colOf(b.pnl)}">${fmtPct(b.pnlPct)}</b>`;
      const nC = b.hits.chain.filter((h) => !h.gen).length;
      const html = `<div class="nm">${esc(b.name)}<span class="mono" style="color:${colOf(surfV)}">${S.surf === 'today' && !b.real ? '—' : fmtPct(surfV)}</span></div>` +
        (small && hov !== o && S.sel !== o ? '' : `<div class="sub">${sub}</div><div class="hitc"><i class="d">${b.hits.direct.length} 直接</i><i class="c">${nC} 传导</i></div>`);
      const l = label('p' + o.idx, 'planet' + (small ? ' small' : ''), html);
      const pad = o.atmo ? r * (1 / o.au.uK.value) : r;
      let clash = false;
      if (small) {
        if (l.html !== l.mh) { l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; l.mh = l.html; }
        const rc = { left: s.x - l.w / 2 - 2, right: s.x + l.w / 2 + 2, top: s.y + pad + 6, bottom: s.y + pad + 6 + l.h };
        clash = hov !== o && S.sel !== o && rects.some((q) => rc.left < q.right && rc.right > q.left && rc.top < q.bottom && rc.bottom > q.top);
        if (!clash) rects.push(rc);
      }
      place(l, s.x, s.y + pad + 6, 0.5, 0, s.vis && !clash ? (S.sel && S.sel !== o ? 0.35 : 1) : 0);
    }
    for (const [idx, nt] of impactNotes) {
      nt.t += dt; const o = planets[idx]; if (!o || !o.scr || nt.t > 3.2) { impactNotes.delete(idx); continue; }
      const s = o.scr, r = s.r / (o.au ? o.au.uK.value : 1);
      const c = nt.h.warn ? 'var(--gold)' : nt.h.s == null || Math.abs(nt.h.s) < 0.05 ? 'var(--tx2)' : nt.h.s > 0 ? 'var(--red)' : 'var(--green)';
      const t = String(nt.h.n.title || '');
      const l = label('imp' + idx, 'impact', `<span>${nt.h.live ? '<b>实时</b> ' : ''}${esc(t.slice(0, 30))}${t.length > 30 ? '…' : ''}</span>`);
      l.el.style.color = c;
      place(l, s.x, s.y - r - 10, 0.5, 1, Math.min(1, (3.2 - nt.t) * 2, nt.t * 5));   /* 正上方居中：归属一眼可辨（原型放侧边易被读成邻近行星的） */
    }
    for (const p of gl.paths) {
      if (!p.labels || p.op < 0.05) continue;
      const pid = p.hit.n.id + p.planet.idx;
      p.pts.slice(1, -1).forEach((pt, j) => {
        const c = p.nodes[j]; const s = gl.project(pt);
        const arrow = c.d > 0 ? '<i style="color:var(--red)">↑</i>' : c.d < 0 ? '<i style="color:var(--green)">↓</i>' : '';
        const vis = clamp((p.rev * (p.nodes.length + 1.25) - (j + 1)) * 2 + 1, 0, 1);
        const nl = label('n' + pid + j, 'node' + (j === p.hit.node ? ' hit' : ''), `${esc(c.n)}${arrow}`);
        const nx0 = s.x - (nl.w || 0) / 2, ny0 = s.y - 8 - (nl.h || 0);
        const hitP = rects.some((q) => nx0 < q.right && nx0 + (nl.w || 0) > q.left && ny0 < q.bottom && ny0 + (nl.h || 0) > q.top);   /* 压住行星名牌 → 退后 */
        place(nl, s.x, s.y - 8, 0.5, 1, s.vis ? p.op * vis * (hitP && !p.sel ? 0.22 : 1) : 0);
      });
      const showSrc = p.sel || !p.persist || S.hover === p.planet || (S.sel === p.planet && !S.openNews);
      const s0 = gl.project(p.pts[0]); const t = p.hit.n.title;
      if (showSrc) place(label('n' + pid + 's', 'node src', esc(t.length > 26 ? t.slice(0, 26) + '…' : t)), s0.x, s0.y + 8, 0.5, 0, s0.vis ? p.op * 0.9 : 0);
    }
    for (const [k, l] of labels) if (!l.live) { l.el.remove(); labels.delete(k); }
    if (S.sel && !card.hidden && S.sel.scr) {
      const o = S.sel, s = o.scr, cw = card.offsetWidth, ch = card.offsetHeight, rr = s.r / (o.au ? o.au.uK.value : 1);
      let cx = s.x + rr + 64; if (cx + cw > W - 14) cx = Math.max(14, s.x - rr - 64 - cw);
      const cy = clamp(s.y - ch * 0.42, 50, Math.max(50, H - ch - 90));
      if (!card.pos) card.pos = { x: cx, y: cy };
      card.pos.x = lerp(card.pos.x, cx, 1 - Math.exp(-dt * 14)); card.pos.y = lerp(card.pos.y, cy, 1 - Math.exp(-dt * 14));
      card.style.transform = `translate3d(${card.pos.x.toFixed(1)}px,${card.pos.y.toFixed(1)}px,0)`;
      const right = card.pos.x > s.x, ex = right ? card.pos.x : card.pos.x + cw, ey = clamp(s.y, card.pos.y + 24, card.pos.y + ch - 24);
      const sx = s.x + (right ? s.r * 0.75 : -s.r * 0.75);
      leader.querySelector('path').setAttribute('d', `M${sx},${s.y} L${(sx + ex) / 2},${s.y} L${(sx + ex) / 2},${ey} L${ex},${ey}`);
      const c = leader.querySelector('circle'); c.setAttribute('cx', sx); c.setAttribute('cy', s.y); c.setAttribute('r', 2.5);
    }
  }

  /* ───────── 画幅 / 画质 */
  function measure() {
    W = X.stage.clientWidth; H = X.stage.clientHeight;
    /* 时间轴让出副驾输入条（z30 常驻） */
    const bar = $('coBar'), br = bar && bar.offsetParent ? bar.getBoundingClientRect() : null, sr = X.stage.getBoundingClientRect();
    const pb = br && br.top > sr.top ? clamp(Math.round(sr.bottom - br.top + 12), 20, 160) : 26;
    root.style.setProperty('--gv-pb', pb + 'px');
  }
  function applyQuality() {
    const q = X.quality() | 0; if (q === qApplied || !gl) return;
    qApplied = q; gl.setBloom(q < 2); gl.setDpr(q === 0 ? 2 : q === 1 ? 1.25 : 1);
  }
  function ensureGL() {
    if (gl) return true;
    try { gl = createGravityGL(canvas, { lowMotion: low }); }
    catch (e) { console.warn('[gravity] WebGL 不可用', e); err = 'WebGL 不可用'; $('gvErr').textContent = '引力场需要 WebGL：' + err; return false; }
    measure(); gl.resize(W, H); sizeKey = W + 'x' + H;
    return true;
  }

  /* ───────── 主循环（主程序 frame 调用） */
  function frame(now, w, h) {
    if (!shown && !root.classList.contains('on')) return;
    if (document.hidden || !gl) return;
    const dt = Math.min(0.05, (now - (lastT || now)) / 1000); lastT = now;
    applyQuality();
    const key = w + 'x' + h;
    if (key !== sizeKey) { if (key !== rzKey) { rzKey = key; rzT = now; } else if (now - rzT > 140) { measure(); gl.resize(W, H); sizeKey = key; HOME = homeFor(); drawTimeline(); } }
    if (!D || !V) { gl.render(); return; }
    if (needApply && !rp.playing && !S.sel) { needApply = false; applyView(); }
    if (liveQ.length && !loading) { const q = liveQ; liveQ = []; q.forEach(ingest); }
    if (now - quoteT > 2000) { quoteT = now; refreshQuotes(); }
    if (!loading && !rp.playing && Date.now() - builtAt > 5 * 60e3) load();
    const U = gl.sheetU, still = low();
    if (!still) gl.U.uTime.value += dt;
    gl.controls.dampingFactor = still ? 0.2 : 0.055;
    const k = 1 - Math.exp(-dt * 2.2);
    U.uWell.value.x = lerp(U.uWell.value.x, sheetTarget.depth, k);
    const tv = U.uTide.value; tv.y = lerp(tv.y, sheetTarget.T, k); tv.x = sheetTarget.dir;
    gl.sheetAt(0, 0, gl.core.position); gl.core.position.y += 1.0; gl.coreHalo.position.copy(gl.core.position);
    const emp = V.stats.empty, tt = gl.U.uTime.value;
    gl.coreHalo.material.opacity = (emp ? 0.34 : 0.22) + (emp ? 0.14 : 0.06) * Math.sin(tt * (emp ? 1.9 : 1.3));
    gl.coreU.uPulse.value = emp ? 0.5 + 0.5 * Math.sin(tt * 1.9) : 0;
    for (const o of planets) {
      gl.sheetAt(o.b.p0[0], o.b.p0[1], o.pos); o.pos.y += o.R * (o.sat ? 1.6 : 0.95) + Math.sin(tt * 0.6 + o.idx) * 0.12;
      o.mesh.position.copy(o.pos); if (!still) o.mesh.rotation.y += dt * 0.06; if (o.atmo) o.atmo.position.copy(o.pos);
      o.imp *= Math.exp(-dt * 2.4); o.u.uImp.value = o.imp;
      gl.debrisCenter(o.idx, o.pos, o.R);
    }
    stepReplay(dt); gl.stepMeteors(dt); gl.stepShocks(dt); gl.stepPaths(dt, !!S.openNews); stepFocus(dt);
    gl.controls.update();
    viewShift = lerp(viewShift, viewShiftT, 1 - Math.exp(-dt * 4));
    gl.camera.setViewOffset(W, H, viewShift, 0, W, H);
    stepLabels(dt);
    gl.render();
    if (dev) { fpsN++; if (now - fpsT > 1000) { const el = $('gvFps'); if (el) el.textContent = ' · ' + Math.round(fpsN * 1000 / (now - fpsT)) + ' FPS（开发版）'; fpsN = 0; fpsT = now; } }
  }
  let fpsN = 0, fpsT = 0;

  /* ───────── 显隐（主程序每帧 sync(state.layer==='gravity')；CSS opacity 过渡） */
  function sync(on) {
    if (on === shown) return;
    shown = on;
    root.classList.toggle('on', on); root.setAttribute('aria-hidden', on ? 'false' : 'true');
    document.body.classList.toggle('layer-gravity', on);
    if (on) {
      if (!ensureGL()) return;
      qApplied = -1; applyQuality(); measure(); gl.resize(W, H); sizeKey = W + 'x' + H;
      viewShift = viewShiftT = homeShift(); HOME = homeFor();
      if (!D || Date.now() - builtAt > STALE_MS) { gl.render(); load(); } else { needApply = true; }
      lastT = 0;
    } else {
      if (rp.playing) stopReplay(true);
      closeCard(true); S.mx = null; down = null;
    }
  }
  function escape() {
    if (!shown) return false;
    if (root.classList.contains('legend-on')) { root.classList.remove('legend-on'); return true; }
    if (S.sel) { closeCard(); return true; }
    if (rp.playing || !rp.done) { stopReplay(true); return true; }
    if (gl && HOME && (gl.controls.target.distanceTo(HOME.target) > 0.5 || Math.abs(gl.camera.position.distanceTo(gl.controls.target) - HOME.dist) > 1)) { home(); return true; }
    return false;
  }
  /* 彻底销毁（释放 WebGL 上下文与全部 GPU 资源）；再次显示时重建 */
  function destroy() {
    sync(false);
    for (const o of planets) gl && gl.removePlanet(o);
    planets = []; for (const l of labels.values()) l.el.remove(); labels.clear();
    if (gl) { gl.dispose(); gl = null; }
    D = null; V = null;
  }

  /* ───────── 指令：命令面板 / #my:… hash 共用（只读 location.hash，无端口轮询）
     步骤用「|」分隔，t=毫秒 为该步前的等待：#my:sim=demo|t=3000&open=600519|t=4000&close=1&replay=0.4
     sim / hit / warn 只在开发版生效（app_is_dev），只改本模块内存视图。 */
  function cmd(s) {
    const steps = String(s || '').split('|').filter(Boolean);
    let chain = Promise.resolve(X.isDev ? X.isDev() : false).then((v) => { dev = !!v; });
    for (const st of steps) {
      const P = new URLSearchParams(st);
      chain = chain.then(() => new Promise((r) => setTimeout(r, +P.get('t') || 0))).then(() => runStep(P)).catch((e) => console.warn('[gravity] cmd', e));
    }
    return chain;
  }
  async function runStep(P) {
    if (P.has('layer') && X.setLayer) X.setLayer(P.get('layer'));
    if (P.has('lowmotion') && X.setLowMotion) X.setLowMotion(P.get('lowmotion') === '1');
    if (P.has('sim')) { if (!dev) { console.warn('[gravity] sim 仅开发版'); } else { const v = P.get('sim'); sim = ['watch', 'empty', 'demo'].includes(v) ? v : null; if (D) applyView(); } }
    if (loading) await loading;
    if (!D && shown) await load();
    if (P.has('surf')) { S.surf = P.get('surf'); applySurface(); }
    if (P.has('home')) home();
    if (P.has('orbit') && gl) { const [az, el, d] = P.get('orbit').split(',').map(Number); const t = gl.controls.target; gl.camera.position.set(t.x + d * Math.cos(el * DEG) * Math.sin(az * DEG), t.y + d * Math.sin(el * DEG), t.z + d * Math.cos(el * DEG) * Math.cos(az * DEG)); focus.back = false; }
    if (P.has('close')) closeCard();
    if (P.has('open')) { const c = P.get('open'); const o = planets.find((p) => p.b.code === c); if (o) openCard(o); else pendingOpen = c; }
    if (P.has('chain')) { const o = S.sel; if (o) { const h = o.b.hits.chain.filter((x) => !x.gen).sort((a, b) => b.n.imp - a.n.imp)[0] || o.b.hits.direct[0]; if (h) { S.openNews = h.n.id + '|' + h.kind; renderList(); showNewsInScene(o, h); } } }
    if (P.has('legend')) root.classList.toggle('legend-on', P.get('legend') === '1');
    if (P.has('replay')) { startReplay(); const f = +P.get('replay'); if (rp.playing && f > 0) { rp.clock = D.t0 + f * (D.t1 - D.t0); while (rp.cursor < rp.items.length && rp.items[rp.cursor].h.n.t <= rp.clock) land(rp.items[rp.cursor++], true); } }
    if (P.has('pause')) stopReplay(false);
    if (P.has('stop')) stopReplay(true);
    if (P.has('esc')) escape();
    if (P.has('reload')) load();
    if (dev && P.has('hit')) {   /* 开发模拟：一条命中新闻只进本模块内存（不进 state.news、不落盘） */
      const c = P.get('hit'), o = planets.find((p) => p.b.code === c);
      if (o) ingest({ id: 'devsim-' + Date.now(), time: Date.now(), market: 'cn', sec: o.b.prof.sec, imp: 4, sent: +(P.get('sent') || 0.45), title: '【开发模拟】' + o.b.name + '：模拟命中情报（仅内存，不写入任何数据）', tickers: [{ code: c, name: o.b.name }], entities: [], chain: [], src: '开发模拟', url: '' });
    }
    if (dev && P.has('warn')) flash(P.get('warn'), '预警触发（开发模拟）');
  }
  const api = {
    sync, frame, escape, cmd, onNews, flash, destroy, home, startReplay, reload: () => load(),
    commands: () => [{ k: '切换 · 我的（引力场 · 持仓宇宙）', run: () => X.setLayer('gravity') }, { k: '引力场 · 回放 72h 命中', run: () => { X.setLayer('gravity'); setTimeout(() => cmd('replay=0'), 900); } }],
    get shown() { return shown; }, get V() { return V; }, get D() { return D; }, get planets() { return planets; }, get sim() { return sim; },
  };
  window.__grav = api; /* 调试钩子（只读观察） */
  return api;
}
