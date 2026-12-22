/* ================= 放映厅 DAILY CUT · 装配 / 播放器 / 导出（initFilm 依赖注入，不 import app.js） =================
   · 导入：用户选择已生成的本地 v1/v2 JSON，可同时选同一片单的 cap-<i> / pv-<beat|lag|flat> 的 WAV 或 MP3；仅在本次窗口内保存。
   · 装配：本机持仓与腾讯真实分时补充镜头（资料不足则降级），无配音文件时保留字幕和本机配乐，不调用生成或语音服务。
   · 播放：画面时钟 = 音频时钟（Score.now）；拖动、分镜、16:9↔9:16、隐藏金额。
   · 导出：WebCodecs（H.264 + AAC，离线逐帧 + OfflineAudioContext 音轨）+ mp4-muxer；不可用 → captureStream + MediaRecorder 实时录制。 */
import { normalizeScript, pickHoldings, buildHoldings, parseMinute, parseDay, filmSym, exportName, voicePlan, fmtPct, SHOT_NAME, chapterName } from './film-data.js';
import { renderFrame, shotAt, thumbT } from './film-render.js';
import { normalizeV2, voicePlanV2, PV_VERDICT } from './film-v2.js';
import { Score, renderOffline, decodeAudio } from './film-audio.js';
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';

const FPS = 30, VBR = 10e6, ABR = 192000;
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmtT = t => { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - m * 60; return String(m).padStart(2, '0') + ':' + s.toFixed(1).padStart(4, '0'); };
const dims = a => a === '9:16' ? [1080, 1920] : [1920, 1080];
const typing = () => { const a = document.activeElement, tg = a && a.tagName; return tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT' || (a && a.isContentEditable); };

export function initFilm(X) {
  const el = { page: $('filmPage'), stage: $('fmStage'), cv: $('fmCv'), big: $('fmBig'), msg: $('fmMsg'), sub: $('fmSub'), edl: $('fmEdl'), edlSub: $('fmEdlSub'),
    pp: $('fmPP'), tc: $('fmTc'), scrub: $('fmScrub'), segs: $('fmSegs'), beats: $('fmBeats'), fill: $('fmFill'), head: $('fmHead'),
    aspect: $('fmAspect'), music: $('fmMusic'), voice: $('fmVoice'), hide: $('fmHide'), exp: $('fmExp'), pop: $('fmExpPop'), rec: $('fmRec'), recTxt: $('fmRecTxt'), recBar: $('fmRecBar'),
    recCancel: $('fmRecCancel'), unmute: $('fmUnmute'), side: $('fmSide') };
  if (!el.page || !el.cv) return null;
  const ctx = el.cv.getContext('2d', { alpha: false });
  const img = new Image(); img.src = 'assets/antitone-mark-tile.png';
  const cache = new Map(), mdMemo = new Map();
  const st = { t: 0, playing: false, aspect: '16:9', hide: false, music: true, voice: true, rec: null, exp: null, loadTok: 0, date: null, raf: 0 };
  let S = null, score = null, sim = null, thumbTok = 0;
  const allowed = () => true; /* 兼容主程序的入口探测，放映厅不限档位。 */
  const visible = () => el.page.style.display !== 'none' && el.page.offsetParent !== null;
  const yushangPicker = document.createElement('input');
  yushangPicker.type = 'file'; yushangPicker.multiple = true; yushangPicker.accept = '.json,.wav,.mp3';
  yushangPicker.hidden = true; el.page.appendChild(yushangPicker);
  function yushangChooseFiles() {
    if (st.exp || st.rec) { X.toast('请在导出完成后再导入短片', 'alert'); return; }
    X.openPane(); yushangPicker.click();
  }
  const yushangImport = document.createElement('button');
  yushangImport.type = 'button'; yushangImport.className = 'page-act'; yushangImport.textContent = '导入短片';
  yushangImport.onclick = yushangChooseFiles; el.sub.after(yushangImport);
  yushangPicker.addEventListener('change', async () => {
    const yushangFiles = Array.from(yushangPicker.files || []); yushangPicker.value = '';
    if (!yushangFiles.length || st.exp || st.rec) return;
    try {
      const yushangScripts = yushangFiles.filter(f => /\.json$/i.test(f.name));
      if (yushangScripts.length !== 1) throw new Error('每次请选择一份短片 JSON；可同时选择该片的配音文件');
      if (yushangScripts[0].size > 4 * 1024 * 1024) throw new Error('短片 JSON 超过 4 MB');
      const yushangRaw = JSON.parse(await yushangScripts[0].text());
      const yushangDay = yushangRaw?.date;
      const yushangTime = Date.parse(yushangDay + 'T00:00Z');
      if (typeof yushangDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(yushangDay) || !Number.isFinite(yushangTime)
          || new Date(yushangTime).toISOString().slice(0, 10) !== yushangDay || ![undefined, 1, 2].includes(yushangRaw.ver)
          || !Array.isArray(yushangRaw.shots) || !yushangRaw.shots.length || yushangRaw.shots.length > 100)
        throw new Error('需要包含有效日期与镜头的 v1/v2 短片 JSON');
      const yushangVoices = new Map();
      for (const yushangFile of yushangFiles) {
        const yushangName = /^(cap-\d+|pv-(?:beat|lag|flat))\.(?:wav|mp3)$/i.exec(yushangFile.name)?.[1]?.toLowerCase();
        if (!yushangName) continue;
        if (yushangFile.size > 16 * 1024 * 1024) throw new Error('单个配音文件超过 16 MB');
        if (yushangVoices.has(yushangName)) throw new Error('同一个镜头只能选择一份配音文件');
        yushangVoices.set(yushangName, yushangFile);
      }
      cache.set(yushangDay, { yushangRaw, yushangVoices });
      await open(yushangDay, { yushangImported: true });
    } catch (e) { X.toast('短片导入失败：' + String(e?.message || e).slice(0, 100), 'alert'); }
  });
  /* 分时：先当日 minute（仅最近交易日），日期不符 → 5 日 day 按日期截取；都没有 → null（镜头降级） */
  function md(sym, day) {
    if (!/^(?:sh|sz|bj)\d{6}$|^hk\d{4,5}$|^us[A-Z.]{1,12}$/i.test(String(sym || ''))) return Promise.resolve(null);
    const k = sym + '|' + day;
    if (!mdMemo.has(k)) mdMemo.set(k, (async () => {
      try { const r = parseMinute(JSON.parse(await X.httpText('https://ifzq.gtimg.cn/appstock/app/minute/query?code=' + sym)), sym, day); if (r) return r; } catch (e) {}
      try { return parseDay(JSON.parse(await X.httpText('https://web.ifzq.gtimg.cn/appstock/app/day/query?code=' + sym)), sym, day); } catch (e) { return null; }
    })().then(r => { if (!r) mdMemo.delete(k); return r; }));
    return mdMemo.get(k);
  }
  const within = (p, ms) => Promise.race([p, sleep(ms).then(() => null)]).catch(() => null);
  async function assemble(R) {
    const day = R.date, today = X.todayKey() === day;
    const pos = sim && sim.nohold ? [] : (X.positions() || []).map(p => today ? p : { ...p, realPx: null, chg: null, real: false });   /* 回看旧片：不拿今天的价冒充 */
    const pk = pickHoldings(pos, 4), q = {};
    const jobs = [];
    for (const p of pk.list) jobs.push(within(md(X.symOf(p.code), day), 8000).then(r => { if (r) q[p.code] = r; }));
    if (R.ver === 2) {   /* v2：行情数据全在脚本里，只需持仓当日涨跌 */
      await Promise.all(jobs);
      const { holdings, portfolio } = buildHoldings(pk.list, q, pk.total);
      const s = normalizeV2(R, { holdings, portfolio });
      s.vplan = voicePlanV2(s);
      return s;
    }
    const main = (R.indices || [])[0];
    let mainR = null; if (main && main.key) jobs.push(within(md(main.key, day), 8000).then(r => { mainR = r; }));
    const lineR = [];
    (R.lines || []).slice(0, 3).forEach((l, k) => { const s0 = l && l.stock; if (s0 && s0.code) jobs.push(within(md(filmSym(s0.code, s0.is_index, X.symOf), day), 8000).then(r => { lineR[k] = r; })); });
    await Promise.all(jobs);
    const { holdings, portfolio } = buildHoldings(pk.list, q, pk.total);
    const s = normalizeScript(R, { holdings, portfolio });
    if (s.cold.main && mainR) s.cold.main.pts = mainR.pts;
    s.lines.forEach((l, k) => { const r = lineR[k]; if (!l.stock) return;
      if (r) Object.assign(l.stock, { pts: r.pts, prev: r.prev, price: r.price, pct: r.pct ?? l.stock.pct0 }); else l.stock.pct = l.stock.pct0; });
    s.vplan = voicePlan(s);
    return s;
  }
  /* 只解码用户随片选择的本地文件，绝不读取片单里的网址。 */
  async function loadVoices(s, tok, yushangVoices) {
    await Promise.all(s.tts.map(async v => {
      const yushangFile = yushangVoices.get(v.name);
      if (!yushangFile) return;
      try {
        const yushangBuffer = await decodeAudio(await yushangFile.arrayBuffer());
        if (tok === st.loadTok) v.buf = yushangBuffer;
      } catch (e) { console.warn('[放映厅] 本地配音解码失败', v.name, e && e.message); }
    }));
    if (tok === st.loadTok && score) score.refreshVoices();
    return s.tts.filter(v => v.buf).length;
  }

  /* ——— 画面 ——— */
  const opts = (W, H, hide) => ({ W, H, hide, img });
  function fit() {
    const [w, h] = dims(st.aspect), bw = el.stage.clientWidth - 40, bh = el.stage.clientHeight - 40;
    if (bw <= 0 || bh <= 0) return;
    const s = Math.min(bw / w, bh / h);
    el.cv.style.width = Math.floor(w * s) + 'px'; el.cv.style.height = Math.floor(h * s) + 'px';
  }
  /* 片头 t=0 是黑场淡入：停在 0 秒时画封面帧（冷开场定格），不改播放头 */
  function draw() { if (!S) return; const poster = !st.playing && !st.rec && st.t < .05; renderFrame(ctx, S, poster ? Math.min(3.6, S.shots[0].t1 - .05) : st.t, opts(el.cv.width, el.cv.height, st.hide)); ui(); }
  function ui() {
    if (!S) return;
    el.tc.innerHTML = `<b>${fmtT(st.t)}</b> / ${fmtT(S.dur).slice(0, 5)}`;
    const f = st.t / S.dur * 100; el.fill.style.width = f + '%'; el.head.style.left = f + '%';
    const i = shotAt(S, st.t);
    if (i !== ui.last) { ui.last = i; el.segs.querySelectorAll('div').forEach((d, k) => d.classList.toggle('on', k === i)); el.edl.querySelectorAll('.fm-shot').forEach((d, k) => d.classList.toggle('on', k === i)); }
    el.pp.classList.toggle('on', st.playing);
    el.big.classList.toggle('show', !st.playing && !st.rec && !st.exp && st.t < .05);
    el.unmute.classList.toggle('show', st.playing && !!score && !score.running && (st.music || st.voice));
  }
  function setAspect(a) {
    st.aspect = a; const [w, h] = dims(a); el.cv.width = w; el.cv.height = h;
    el.aspect.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.a === a));
    el.page.classList.toggle('fm-port', a === '9:16');
    fit(); draw(); thumbs();
  }

  /* ——— 播放（画面时钟 = 音频时钟；音频未解锁时退回墙钟） ——— */
  async function play(force) {
    if (!S || (!force && (st.rec || st.exp))) return;
    if (st.t >= S.dur - .05) st.t = 0;
    st.playing = true; st.w0 = performance.now(); st.t0 = st.t;
    score.music = st.music; score.voice = st.voice;
    const ok = await score.resume(400);
    if (!st.playing) return;
    st.w0 = performance.now(); st.t0 = st.t;
    if (ok) score.start(st.t);
    cancelAnimationFrame(st.raf); st.raf = requestAnimationFrame(loop);
    ui();
  }
  function pause() { st.playing = false; cancelAnimationFrame(st.raf); if (score) score.stop(); ui(); }
  function seek(t) { const was = st.playing; if (was) pause(); st.t = Math.max(0, Math.min(S.dur - .001, t)); draw(); return was; }
  function loop() {
    if (!st.playing || !S) return;
    const useA = score && score.running;
    st.t = useA ? score.now() : st.t0 + (performance.now() - st.w0) / 1000;
    if (st.t >= S.dur) { st.t = S.dur - .001; draw(); pause(); if (st.rec) st.rec.finish(); return; }
    if (useA) score.pump(st.t);
    if (st.rec) { el.recTxt.textContent = `实时录制 ${fmtT(st.t)} / ${fmtT(S.dur)} · 请保持窗口在前台`; el.recBar.style.width = (st.t / S.dur * 100) + '%'; }
    draw();
    st.raf = requestAnimationFrame(loop);
  }

  /* ——— 时间轴 / 分镜 ——— */
  function buildScrub() {
    el.segs.innerHTML = S.shots.map(s => `<div style="flex:${s.dur}"><span>${X.esc(s.name)}</span></div>`).join('');
    const bt = []; for (let t = S.BEAT; t < S.dur - 1e-6; t += S.BEAT) { const bar = Math.abs(t / S.BAR - Math.round(t / S.BAR)) < 1e-6; bt.push(`<i class="${bar ? 'bar' : ''}" style="left:${t / S.dur * 100}%"></i>`); }
    el.beats.innerHTML = bt.join(''); ui.last = -1;
  }
  /* v2 分镜说明：[标题, 素材要点, 备注] */
  function shotDescV2(s) {
    const D = S.D || {}, st = (() => { const id = (s.bind || []).find(b => /^S\d+$/.test(b)); return id && D.stories ? D.stories[id] : null; })();
    const sk = st && st.stock && st.stock.name ? `${st.stock.name} ${fmtPct(st.stock.pct)}` : '';
    const on = s.onscreen || '';
    switch (s.type) {
      case 'question': return [on || S.question, S.title ? `本期《${S.title}》` : '', S.why || ''];
      case 'index': { const m = S.ix.sh000001; return [m ? `${m.label || '上证指数'} ${fmtPct(m.pct)}` : on, ['sz399001', 'sz399006', 'sh000300', 'sh000688'].map(k => S.ix[k]).filter(Boolean).map(c => `${String(c.label).replace(/指数|成指/, '')} ${fmtPct(c.pct)}`).join(' · '), on]; }
      case 'trend': { const tr = (D.trend || {}).sh000001; return [on, tr ? [tr.streak >= 2 ? `连续 ${tr.streak} 日${tr.dir > 0 ? '上涨' : '下跌'}` : '', tr.pct5 != null ? `近 5 日 ${fmtPct(tr.pct5)}` : '', tr.low20 ? '近 20 日最低' : tr.high20 ? '近 20 日最高' : ''].filter(Boolean).join(' · ') : '', '上证近 20 个交易日收盘']; }
      case 'global': return [on, (D.global || []).slice(0, 6).map(g => `${g.label} ${fmtPct(g.pct)}`).join(' · '), ''];
      case 'story': case 'quote': case 'chain': case 'stock': return [on || (st && st.head) || s.name, st ? [st.tag, st.head !== on ? st.head : ''].filter(Boolean).join(' · ') : '', sk];
      case 'breadth': { const B = D.breadth || {}; return [`涨 ${B.up ?? '—'} / 跌 ${B.down ?? '—'} / 平 ${B.flat ?? '—'}`, on, '全 A 每格一只']; }
      case 'sectors': { const B = D.breadth || {}; return [on, [(B.top || [])[0] && `领涨 ${B.top[0].name} ${fmtPct(B.top[0].pct)}`, (B.bot || [])[0] && `领跌 ${B.bot[0].name} ${fmtPct(B.bot[0].pct)}`].filter(Boolean).join(' · '), '行业两端']; }
      case 'ladder': { const L = D.ladder || {}; return [`涨停 ${L.zt_n ?? '—'} · 炸板 ${L.zb_n ?? '—'} · 最高 ${L.max_lbc ?? '—'} 板`, on, L.leader && L.leader.name ? `${L.leader.name} ${L.leader.lbc} 连板` : '']; }
      case 'portfolio': return [`你的持仓 · ${Math.max(S.holdings.length, (S.portfolio && S.portfolio.total) || 0)} 只`, S.holdings.map(h => `${h.name} ${fmtPct(h.pct)}`).join(' · '),
        (S.pf != null ? `${S.yushangEqualWeight ? '入镜持仓等权（有行情）' : '入镜持仓组合'} ${fmtPct(S.pf)}${S.pv ? ` · 上证 ${fmtPct(S.shPct)} · ${PV_VERDICT[S.pv]}` : ' · 上证数据缺失'}` : '组合行情缺失') + ' · 本机拼装，不显示金额'];
      case 'horizon': return [on, (S.EV || []).slice(0, 4).map(e => e.title).join(' · '), D.next_open ? `下一交易日 ${D.next_open}` : ''];
      case 'close': return [on, S.question ? `题眼：${S.question}` : '', ''];
      case 'end': return ['片尾', 'ANTITONE · 看见市场的注意力', ''];
    }
    return [s.name, on, ''];
  }
  function shotDesc(s) {
    if (S.ver === 2) return shotDescV2(s);
    const B = S.breadth, Ld = S.ladder, Hz = S.horizon, cap = S.captions[s.id] || '';
    switch (s.id) {
      case 'cold': { const m = S.cold.main; return [m ? `${m.label} ${fmtPct(m.pct)}` : '冷开场', S.cold.chips.map(c => `${c.label.replace(/指数|成指/, '')} ${fmtPct(c.pct)}`).join(' · '), S.tagline ? '副标题：' + S.tagline : '']; }
      case 'line0': case 'line1': case 'line2': { const l = S.lines[+s.id.slice(4)]; return [l.head, [l.tag, l.stock ? `${l.stock.name} ${fmtPct(l.stock.pct)}${l.stock.pts.length ? '' : '（无分时）'}` : ''].filter(Boolean).join(' · '), l.reason]; }
      case 'breadth': return [`涨 ${B.up} / 跌 ${B.down} / 平 ${B.flat}`, [B.top[0] && `领涨 ${B.top[0].name} ${fmtPct(B.top[0].pct)}`, B.bot[0] && `领跌 ${B.bot[0].name} ${fmtPct(B.bot[0].pct)}`].filter(Boolean).join(' · '), '全 A 涨跌家数 + 行业两端'];
      case 'ladder': return [`涨停 ${Ld.ztN}${Ld.zbN != null ? ' · 炸板 ' + Ld.zbN : ''} · 最高 ${Ld.maxLbc} 板`, Ld.leader ? `${Ld.leader.n} ${Ld.leader.lbc} 连板` : '', '按首封时间快剪 + 连板天梯'];
      case 'hold': return ['你的持仓', S.holdings.map(h => `${h.name} ${fmtPct(h.pct)}`).join(' · '), '持仓镜头在本机拼装' + (st.hide ? ' · 金额已隐藏' : '')];
      case 'horizon': return [Hz.title, Hz.events.map(e => e.title).join(' · '), Hz.sub];
      case 'end': return ['片尾', 'ANTITONE · 看见市场的注意力', ''];
    }
    return [s.name, cap, ''];
  }
  function buildEdl() {
    const srcTag = { ai: 'AI 旁白', tpl: '模板旁白', local: '本机模板', pv: '按持仓选句' };
    el.edl.innerHTML = S.shots.map((s, k) => { const [t, d, r] = shotDesc(s), cap = S.captions[s.id];
      return `<div class="fm-shot" data-k="${k}"><div class="fm-th"><img id="fmTh${k}" alt=""></div><div class="fm-sm">`
        + `<div class="n">${String(k + 1).padStart(2, '0')} ${X.esc(s.id === 'horizon' ? chapterName(S, 'horizon') : s.name)}<em>${fmtT(s.t0).slice(0, 5)}–${fmtT(s.t1).slice(0, 5)}</em></div>`
        + `<div class="t">${X.esc(t)}</div>${d ? `<div class="d">${X.esc(d)}</div>` : ''}${r ? `<div class="r">${X.esc(r)}</div>` : ''}`
        + (cap && s.id !== 'end' ? `<div class="c">「${X.esc(cap)}」<s>${srcTag[S.capSrc[s.id]] || ''}</s></div>` : '') + '</div></div>'; }).join('');
    el.edl.querySelectorAll('.fm-shot').forEach(row => row.onclick = () => { if (st.rec || st.exp) return; const s = S.shots[+row.dataset.k]; const was = seek(s.t0 + Math.min(1.8, s.dur * .45)); if (was) play(); });
    el.edlSub.textContent = `${S.shots.length} 个镜头 · ${S.dur.toFixed(1)} 秒 · ` + (S.ver === 2 ? '本地导入 · v2 片单' : '本地导入 · 100 BPM 小节对齐');
    ui.last = -1; thumbs();
  }
  /* 缩略图：离屏渲染每个镜头的代表帧（逐个让出主线程） */
  async function thumbs() {
    if (!S) return; const tok = ++thumbTok, s0 = S;
    const [W, H] = dims(st.aspect), off = document.createElement('canvas'); off.width = W; off.height = H; const o = off.getContext('2d', { alpha: false });
    const sm = document.createElement('canvas'), sw = st.aspect === '16:9' ? 224 : 126; sm.width = sw; sm.height = Math.round(sw * H / W); const so = sm.getContext('2d');
    for (let k = 0; k < s0.shots.length; k++) {
      await sleep(16); if (tok !== thumbTok || s0 !== S) return;
      const s = s0.shots[k]; renderFrame(o, s0, s.t0 + Math.min(thumbT(s0, s) ?? s.dur * .7, s.dur - .05), opts(W, H, st.hide));
      so.drawImage(off, 0, 0, sm.width, sm.height); const im = $('fmTh' + k); if (im) im.src = sm.toDataURL('image/jpeg', .8);
    }
  }

  /* ——— 打开 / 装片 ——— */
  function msg(html) { el.msg.innerHTML = html || ''; el.msg.classList.toggle('show', !!html); }
  function yushangEmpty(yushangTitle, yushangHint) {
    el.sub.textContent = 'DAILY CUT · 本地放映';
    msg('<b>' + X.esc(yushangTitle) + '</b><span>' + X.esc(yushangHint) + '</span><button class="fm-tg" type="button" data-film-import>导入本地短片</button>');
    el.msg.querySelector('[data-film-import]').onclick = yushangChooseFiles;
  }
  async function open(date, o = {}) {
    if (st.exp || st.rec) { X.openPane(); return; }
    X.openPane();
    const tok = ++st.loadTok;
    pause(); fit();
    if (score) score.close();
    score = null; S = null; st.date = null;
    el.edl.innerHTML = ''; el.segs.innerHTML = ''; el.beats.innerHTML = ''; el.tc.textContent = '—';
    el.edlSub.textContent = ''; el.big.classList.remove('show'); el.unmute.classList.remove('show');
    el.fill.style.width = '0%'; el.head.style.left = '0%'; el.voice.disabled = true;
    ctx.fillStyle = '#04060C'; ctx.fillRect(0, 0, el.cv.width, el.cv.height);
    const yushangDay = date || [...cache.keys()].sort().at(-1);
    const yushangFilm = cache.get(yushangDay);
    if (!yushangFilm) {
      yushangEmpty(date ? date + ' 的短片尚未导入' : '尚未导入短片', '自托管版不自动出片。请选择本地短片 JSON，可同时选择对应的配音文件。');
      return;
    }
    msg('<i class="fm-spin"></i>正在装配本地短片与真实行情…');
    let s;
    try {
      s = await assemble(yushangFilm.yushangRaw);
      if (!s.shots.length || !(s.dur > 0)) throw new Error('片单没有可播放的镜头');
      if (s.dur > 180) throw new Error('本地片单时长上限为 3 分钟');
    } catch (e) {
      if (cache.get(yushangDay) === yushangFilm) cache.delete(yushangDay);
      if (tok === st.loadTok) yushangEmpty('短片装配失败', String(e?.message || e).slice(0, 100));
      return;
    }
    if (tok !== st.loadTok) return;
    S = s; st.date = S.day; st.t = o.t != null ? Math.max(0, Math.min(S.dur - .01, +o.t)) : 0;
    score = new Score(S); score.music = st.music; score.voice = st.voice;
    msg('');
    const nHold = S.shots.some(x => x.type === 'portfolio' || x.id === 'hold') ? S.holdings.length : 0;
    const yushangStatus = `${S.dayLabel} · 本地导入 · ${S.title ? `《${S.title}》 · ` : ''}${S.dur.toFixed(1)} 秒`
      + (nHold ? ` · 含你的 ${nHold} 只持仓（本机拼装）` : '');
    el.sub.textContent = yushangStatus;
    el.hide.style.display = S.ver === 2 ? 'none' : '';   /* v2 持仓镜头只有涨跌幅，没有金额可隐藏 */
    setAspect(st.aspect); buildScrub(); buildEdl(); draw();
    const vl = loadVoices(S, tok, yushangFilm.yushangVoices).then(yushangCount => {
      if (tok !== st.loadTok || !S) return;
      el.sub.textContent = yushangStatus + (yushangCount ? ` · 本地配音 ${yushangCount}/${S.tts.length}` : ' · 无配音，保留字幕与配乐');
      el.voice.disabled = !yushangCount;
    });
    if (o.yushangImported) X.toast('已导入本地短片 · 仅在当前窗口保留', 'ok');
    if (o.play) { await within(vl, 2500); if (tok === st.loadTok) play(); }
    return S;
  }
  function close() { ++st.loadTok; pause(); X.closePane(); }

  /* ——— 导出 ——— */
  function pickType() {
    const c = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    return c.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  }
  async function caps(W, H) {
    const v = typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined' && !!(await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: W, height: H, bitrate: VBR, framerate: FPS }).catch(() => ({}))).supported;
    const a = typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined' && !!(await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: ABR }).catch(() => ({}))).supported;
    return { video: v, audio: a };
  }
  function recShow(on, txt, p) {
    el.rec.classList.toggle('show', !!on); document.body.classList.toggle('fm-exporting', !!on);
    if (txt != null) el.recTxt.textContent = txt; if (p != null) el.recBar.style.width = Math.round(p * 1000) / 10 + '%';
  }
  /* 离线逐帧：t = i/30 渲染 → VideoFrame → H.264；音轨 OfflineAudioContext 一次渲染 → AAC；mp4-muxer 封装（moov 前置） */
  async function exportWC(o, W, H, cap) {
    const job = st.exp, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d', { alpha: false });
    const wantA = o.music || o.voice;
    let audio = null;
    if (wantA && cap.audio) { recShow(true, '渲染音轨…', 0); audio = await renderOffline(S, { music: o.music, voice: o.voice, sampleRate: 48000 }); }
    const muxer = new Muxer({ target: new ArrayBufferTarget(), fastStart: 'in-memory', firstTimestampBehavior: 'offset',
      video: { codec: 'avc', width: W, height: H, frameRate: FPS }, audio: audio ? { codec: 'aac', numberOfChannels: 2, sampleRate: audio.sampleRate } : undefined });
    let err = null;
    if (audio) {
      /* WebKit 的 AudioEncoder 输出 metadata 可能不带 description（AudioSpecificConfig）→ mp4 的 esds 为空、播放器认不出音轨；
         缺则按 AAC-LC / 采样率 / 声道自拼 2 字节 ASC */
      const FI = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000], fi = Math.max(0, FI.indexOf(audio.sampleRate));
      const asc = new Uint8Array([(2 << 3) | (fi >> 1), ((fi & 1) << 7) | (2 << 3)]);
      const ae = new AudioEncoder({ output: (c, m) => { const dc = m && m.decoderConfig;
        muxer.addAudioChunk(c, dc && dc.description && dc.description.byteLength ? m : { ...(m || {}), decoderConfig: { codec: 'mp4a.40.2', sampleRate: audio.sampleRate, numberOfChannels: 2, description: asc } }); }, error: e => { err = e; } });
      ae.configure({ codec: 'mp4a.40.2', sampleRate: audio.sampleRate, numberOfChannels: 2, bitrate: ABR, aac: { format: 'aac' } });
      const sr = audio.sampleRate, Lc = audio.getChannelData(0), Rc = audio.numberOfChannels > 1 ? audio.getChannelData(1) : Lc, CHK = 4096;
      for (let off = 0; off < audio.length; off += CHK) {
        const n = Math.min(CHK, audio.length - off), buf = new Float32Array(n * 2); buf.set(Lc.subarray(off, off + n), 0); buf.set(Rc.subarray(off, off + n), n);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(off / sr * 1e6), data: buf });
        ae.encode(ad); ad.close();
      }
      await ae.flush(); ae.close();
      if (err) throw err;
    }
    const ve = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { err = e; } });
    ve.configure({ codec: 'avc1.640028', width: W, height: H, bitrate: VBR, framerate: FPS, avc: { format: 'avc' } });
    const N = Math.ceil(S.dur * FPS), t0 = performance.now();
    for (let i = 0; i < N; i++) {
      if (job.cancel) break; if (err) throw err;
      renderFrame(g, S, Math.min(i / FPS, S.dur - 1e-3), opts(W, H, o.hide));
      const f = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      ve.encode(f, { keyFrame: i % (FPS * 2) === 0 }); f.close();
      while (ve.encodeQueueSize > 6) await sleep(2);
      if (i % 5 === 0) {
        const el2 = (performance.now() - t0) / 1000, eta = i ? el2 / i * (N - i) : 0;
        recShow(true, `离线编码 ${Math.round(i / N * 100)}% · ${i}/${N} 帧${i > 30 ? ` · 约剩 ${Math.ceil(eta)} 秒` : ''}`, i / N);
        await sleep(0);
      }
    }
    await ve.flush().catch(e => { err = err || e; }); ve.close();
    if (job.cancel) return null;
    if (err) throw err;
    muxer.finalize();
    return { bytes: new Uint8Array(muxer.target.buffer), ext: 'mp4', engine: 'webcodecs', audio: !!audio, secs: (performance.now() - t0) / 1000 };
  }
  /* 回退：实时录制（canvas.captureStream + 音频总线 MediaStreamDestination）；录制时扬声器静音不外放 */
  async function exportMR(o) {
    if (!window.MediaRecorder || !el.cv.captureStream) throw new Error('当前环境不支持视频导出');
    const job = st.exp, keep = { aspect: st.aspect, hide: st.hide, music: st.music, voice: st.voice };
    st.hide = o.hide; if (st.aspect !== o.aspect) setAspect(o.aspect);
    const type = pickType(), tracks = [...el.cv.captureStream(FPS).getVideoTracks()];
    score.music = o.music; score.voice = o.voice;
    const aok = await score.resume(800);
    if ((o.music || o.voice) && aok) tracks.push(...score.recStream().getAudioTracks());
    score.setMonitor(false);
    const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: type || undefined, videoBitsPerSecond: VBR, audioBitsPerSecond: ABR });
    const chunks = []; rec.ondataavailable = e => e.data && e.data.size && chunks.push(e.data);
    const stopped = new Promise(r => { rec.onstop = r; });
    st.rec = { finish: () => rec.state !== 'inactive' && rec.stop() };
    job.stopMR = () => { pause(); st.rec && st.rec.finish(); };
    const t0 = performance.now();
    st.t = 0; draw(); rec.start(500); await sleep(120);
    await play(true);   /* 导出期间 play() 默认拒绝启动：录制显式放行 */
    await stopped;
    st.rec = null; tracks.forEach(t => t.kind === 'video' && t.stop());
    score.setMonitor(true); score.music = keep.music; score.voice = keep.voice; st.hide = keep.hide;
    if (st.aspect !== keep.aspect) setAspect(keep.aspect); else draw();
    if (job.cancel) return null;
    const blob = new Blob(chunks, { type: (type || 'video/webm').split(';')[0] });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: blob.type.includes('mp4') ? 'mp4' : 'webm', engine: 'mediarecorder', audio: tracks.some(t => t.kind === 'audio'), secs: (performance.now() - t0) / 1000 };
  }
  async function doExport(o) {
    if (!S || st.exp || st.rec) return null;
    pause(); popShow(false);
    const job = st.exp = { cancel: false }; ui();
    const [W, H] = dims(o.aspect);
    if (S.ver === 2) o = { ...o, hide: false };   /* v2 不含金额：文件名不加 -private */
    let res = null;
    try {
      recShow(true, '检测编码能力…', 0);
      const cap = await caps(W, H), wantA = o.music || o.voice;
      const useWC = cap.video && !o.forceMR && (cap.audio || !wantA);
      res = useWC ? await exportWC(o, W, H, cap) : await exportMR(o);
      if (!res) { X.toast('已取消导出', 'ok'); return null; }
      recShow(true, '写入「下载」…', 1);
      const name = exportName(S.day, o.aspect, o.hide, res.ext);
      const path = await X.saveDownload(res.bytes, name);
      const base = String(path || name).split(/[\\/]/).pop();
      window.__filmLastExport = { ...res, bytes: res.bytes.length, path, name: base, aspect: o.aspect };
      X.toast(`已保存到 下载/${base} · ${res.engine === 'mediarecorder' ? '实时录制' : 'WebCodecs 离线编码'} ${Math.round(res.secs)} 秒` + (res.audio ? '' : ' · 无音轨'), 'ok', 9000, path ? { label: '在访达中显示', fn: () => X.reveal(path) } : null);
      return window.__filmLastExport;
    } catch (e) {
      console.warn('[放映厅] 导出失败', e);
      X.toast('导出失败：' + String(e && e.message || e).slice(0, 60), 'alert');
      return null;
    } finally { st.exp = null; recShow(false); ui(); }
  }
  /* 导出面板：画幅 / 隐藏金额（默认开）/ 配乐 / 朗读 */
  function popShow(on) {
    el.pop.classList.toggle('show', on);
    if (!on) return;
    el.pop.querySelectorAll('[data-a]').forEach(b => b.classList.toggle('on', b.dataset.a === st.aspect));
    $('fmXHide').checked = true; $('fmXMusic').checked = st.music; $('fmXVoice').checked = st.voice && !el.voice.disabled; $('fmXVoice').disabled = el.voice.disabled;
    $('fmXHold').style.display = S && S.ver !== 2 && S.holdings.length ? '' : 'none';   /* v2 无金额 */
    const [W, H] = dims(st.aspect);
    caps(W, H).then(c => { $('fmXEng').textContent = c.video && (c.audio || !($('fmXMusic').checked || $('fmXVoice').checked)) ? 'WebCodecs 离线编码 · H.264 + AAC · 快于实时' : '实时录制 · 约 ' + Math.ceil(S.dur) + ' 秒（请保持窗口在前台）'; });
  }

  /* ——— 控件 ——— */
  el.pp.onclick = () => st.exp ? null : st.playing ? pause() : play();
  el.cv.onclick = () => st.exp ? null : st.playing ? pause() : play();
  el.big.onclick = e => { e.stopPropagation(); play(); };
  el.unmute.onclick = async e => { e.stopPropagation(); if (await score.resume(800) && st.playing) { const t = st.t; pause(); st.t = t; play(); } };
  el.aspect.querySelectorAll('button').forEach(b => b.onclick = () => { if (!st.exp && S) setAspect(b.dataset.a); });
  el.music.onclick = () => { st.music = !st.music; el.music.classList.toggle('on', st.music); if (score) score.setMusic(st.music); ui(); };
  el.voice.onclick = () => { st.voice = !st.voice; el.voice.classList.toggle('on', st.voice); if (score) score.setVoice(st.voice); ui(); };
  el.hide.onclick = () => { st.hide = !st.hide; el.hide.classList.toggle('on', st.hide); draw(); if (S) buildEdl(); };
  el.exp.onclick = e => { e.stopPropagation(); if (S && !st.exp) popShow(!el.pop.classList.contains('show')); };
  el.pop.addEventListener('click', e => { e.stopPropagation(); const b = e.target.closest('[data-a]'); if (b) el.pop.querySelectorAll('[data-a]').forEach(x => x.classList.toggle('on', x === b)); });
  document.addEventListener('click', e => { if (el.pop.classList.contains('show') && !e.target.closest('#fmExpPop')) popShow(false); });
  $('fmXGo').onclick = () => { const a = (el.pop.querySelector('[data-a].on') || {}).dataset?.a || st.aspect;
    doExport({ aspect: a, hide: $('fmXHide').checked, music: $('fmXMusic').checked, voice: $('fmXVoice').checked, forceMR: !!(sim && sim.forceMR) }); };
  el.recCancel.onclick = () => { if (st.exp) { st.exp.cancel = true; st.exp.stopMR && st.exp.stopMR(); } };
  if (el.side) el.side.onclick = () => { el.page.classList.toggle('fm-noedl'); setTimeout(() => { fit(); }, 0); };
  (() => {   /* 拖动：按下即暂停，松手按原状态续播 */
    let drag = false, was = false;
    const at = e => { const r = el.scrub.getBoundingClientRect(); return (e.clientX - r.left) / r.width * S.dur; };
    el.scrub.addEventListener('pointerdown', e => { if (!S || st.exp) return; drag = true; el.scrub.setPointerCapture(e.pointerId); was = seek(at(e)) || was; });
    el.scrub.addEventListener('pointermove', e => { if (drag) seek(at(e)); });
    el.scrub.addEventListener('pointerup', () => { if (!drag) return; drag = false; if (was) play(); was = false; });
  })();
  /* 键盘（捕获阶段，先于雷达的 ←→ 巡航）：空格 播放/暂停，←→ 上/下一镜 */
  window.addEventListener('keydown', e => {
    if (!visible() || !S || typing() || st.exp) return;
    if (e.code === 'Space') { e.preventDefault(); e.stopImmediatePropagation(); st.playing ? pause() : play(); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault(); e.stopImmediatePropagation();
      const i = shotAt(S, st.t) + (e.key === 'ArrowRight' ? 1 : -1), s = S.shots[Math.max(0, Math.min(S.shots.length - 1, i))];
      const was = seek(s.t0 + .01); if (was) play();
    }
  }, true);
  new ResizeObserver(() => { if (visible()) fit(); }).observe(el.stage);

  /* 保留旧主程序可调用的钩子，但本地导入没有后台轮询或推送。 */
  function afterReport() {}
  function onReady() {}

  /* 调试入口只在开发版读 hash，不加载网络 fixture。 */
  async function devCmd(s) {
    if (!await Promise.resolve(X.isDev?.()).catch(() => false)) return;
    const P = new URLSearchParams(s);
    sim = { nohold: P.get('nohold') === '1', forceMR: P.get('force') === 'mr' };
    if (P.has('aspect')) st.aspect = P.get('aspect') === '9:16' ? '9:16' : '16:9';
    if (P.has('hide')) { st.hide = P.get('hide') === '1'; el.hide.classList.toggle('on', st.hide); }
    if (P.has('music')) { st.music = P.get('music') !== '0'; el.music.classList.toggle('on', st.music); }
    if (P.has('voice')) { st.voice = P.get('voice') !== '0'; el.voice.classList.toggle('on', st.voice); }
    if (P.has('date') || P.has('open')) {
      const yushangLoaded = await open(P.get('date') || undefined, { t: P.has('t') ? +P.get('t') : null, play: P.get('play') === '1' });
      if (P.get('edl') === '0') el.page.classList.add('fm-noedl'), fit();
      if (yushangLoaded && P.has('export')) setTimeout(() => doExport({ aspect: st.aspect, hide: P.get('xhide') !== '0', music: st.music, voice: st.voice, forceMR: !!sim.forceMR }), 1500);
    }
  }
  const hm = location.hash.match(/^#film:(.+)$/);
  if (hm) setTimeout(() => devCmd(hm[1]), 4000);

  return {
    open, close, pause: () => { if (st.playing && !st.rec) pause(); }, afterReport, onReady,
    escape() { if (!visible()) return false; if (st.exp || st.rec) return true; if (el.pop.classList.contains('show')) { popShow(false); return true; } close(); return true; },
    commands() { return [
      { k: '放映厅 · 本地短片（DAILY CUT）', run: () => open() },
      { k: '放映厅 · 导入本地短片', run: yushangChooseFiles },
    ]; },
    allowed, get S() { return S; }, get st() { return st; }, exportNow: doExport, seek: t => { if (S) seek(t); },
  };
}
