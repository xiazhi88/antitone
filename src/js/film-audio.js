/* ================= 放映厅 DAILY CUT · 程序化配乐 + 配音混音（移植 prototypes/dailycut/audio.js） =================
   同一张事件表（buildEvents）两种用法：
   · Score：AudioContext 实时播放（播放头 lookahead 下发；拖动/暂停 = 会话总线断开重建）；
     画面时钟取 Score.now()（音频时钟），不再「墙钟画面 + 音频预排」双时钟漂移。
   · renderOffline：OfflineAudioContext 一次性渲染整片（导出用，不经扬声器）。
   配音（服务端 wav）按字幕起点排入独立 voice 总线；有人声时配乐自动闪避（duck）。
   配乐/朗读开关各控一条总线增益——导出时关掉配乐就真的没有配乐（修原型「关了仍外放」）。 */
import { flashCount, flashPick, voicePlan } from './film-data.js';
import { buildEventsV2, voicePlanV2 } from './film-v2.js';

const NOTE = n => 440 * Math.pow(2, (n - 69) / 12);
const CH = {
  cold: [38, 45, 50], line0: [50, 53, 57, 64], line1: [46, 50, 53, 57], line2: [43, 50, 53, 58, 62],
  breadth: [45, 50, 52, 57], ladder: [38, 50, 53, 57, 60], hold: [41, 48, 52, 57], horizon: [48, 52, 55, 62], end: [38, 50, 53, 57, 64],
};
const ROOT = { cold: 38, line0: 38, line1: 34, line2: 31, breadth: 33, ladder: 38, hold: 29, horizon: 36, end: 26 };
const DUCK = .5;   /* 人声期间配乐衰减到 50% */

export function buildEvents(S) {
  if (S.ver === 2) return buildEventsV2(S);   /* v2 编导脚本：按镜头类型出配乐 */
  const ev = [], B = S.BEAT;
  for (const s of S.shots) {
    ev.push({ t: s.t0, type: 'pad', notes: CH[s.id] || CH.line0, dur: s.dur + (s.id === 'end' ? 2.5 : .6), soft: s.id === 'cold' });
    if (s.t0 > 0) ev.push({ t: s.t0 - .5, type: 'whoosh', dur: .55 });   /* 转场前的气流 */
    if (s.id === 'cold') { if (S.cold.main) ev.push({ t: s.t0 + 1.2, type: 'impact' }); ev.push({ t: s.t0, type: 'drone', f: NOTE(26), dur: s.dur }); continue; }
    if (s.id === 'end') { ev.push({ t: s.t0, type: 'bell', f: NOTE(74) }); ev.push({ t: s.t0 + .02, type: 'bell', f: NOTE(81), g: .5 }); continue; }
    const beats = Math.round(s.dur / B), drive = s.id === 'ladder', half = s.id === 'hold' || s.id === 'horizon';
    for (let b = 0; b < beats; b++) {
      const t = s.t0 + b * B;
      if (b % (half ? 4 : 2) === 0 || drive) ev.push({ t, type: 'kick', g: b === 0 ? 1 : drive ? .75 : .6 });
      if (!half) ev.push({ t: t + B / 2, type: 'bass', f: NOTE(ROOT[s.id] + (b % 4 === 3 ? 7 : 0)), g: drive ? .8 : .55 });
      else if (b % 2 === 1) ev.push({ t, type: 'bass', f: NOTE(ROOT[s.id]), g: .45 });
    }
    if (s.id === 'ladder' && S.ladder) {   /* 快剪每刀一声 tick，条数与画面同一函数 */
      const st = B / 4, pick = flashPick(S.ladder.flash, flashCount(S.ladder.flash.length, s.dur, B));
      for (let k = 0; k < pick.length; k++) { const hi = pick[k].lbc > 1; ev.push({ t: s.t0 + k * st, type: 'tick', g: hi ? 1 : .55, f: hi ? 2400 : 1800 }); }
    }
    if (s.id === 'hold') S.holdings.forEach((h, i) => ev.push({ t: s.t0 + .95 + i * (S.holdings.length > 2 ? .45 : .6), type: 'thud', g: .7 }));
    if (s.id === 'horizon' && S.horizon) { const n = S.horizon.events.length, st = Math.min(.6, (s.dur - 1.2) / Math.max(1, n));
      for (let i = 0; i < n; i++) ev.push({ t: s.t0 + .3 + i * st, type: 'bell', f: NOTE([69, 72, 76, 81][i % 4]), g: .35 }); }
  }
  return ev.sort((a, b) => a.t - b.t);
}
/* 人声事件：字幕计划里带已解码 buf 的句子 */
export function voiceEvents(S) {
  return (S.ver === 2 ? voicePlanV2(S) : voicePlan(S)).filter(v => v.tts && v.tts.buf).map(v => ({ t: v.t, type: 'voice', buf: v.tts.buf, dur: v.tts.buf.duration }));
}

/* 母线：master → 压缩 → out；混响（确定性噪声冲激）；噪声源 */
function makeBus(ctx) {
  const master = ctx.createGain(); master.gain.value = .8;
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 3;
  master.connect(comp);
  const len = Math.floor(ctx.sampleRate * 2.8), ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); let s = 1234 + c * 77; for (let i = 0; i < len; i++) { s = (s * 16807) % 2147483647; d[i] = ((s / 2147483647) * 2 - 1) * Math.pow(1 - i / len, 2.6); } }
  const rev = ctx.createConvolver(); rev.buffer = ir; const rg = ctx.createGain(); rg.gain.value = .5; rev.connect(rg); rg.connect(master);
  const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), nd = nb.getChannelData(0); let s = 99; for (let i = 0; i < nd.length; i++) { s = (s * 16807) % 2147483647; nd[i] = (s / 2147483647) * 2 - 1; }
  return { master, comp, rev, noise: nb };
}
/* 会话：music(开关) → duck(人声闪避) → master；voice(开关) → master */
function makeSession(ctx, B, music, voice) {
  const mus = ctx.createGain(); mus.gain.value = music ? 1 : 0;
  const duck = ctx.createGain(); duck.gain.value = 1;
  const revSend = ctx.createGain(); revSend.gain.value = 1;
  const vo = ctx.createGain(); vo.gain.value = voice ? 1.25 : 0;
  mus.connect(duck); duck.connect(B.master); duck.connect(revSend); revSend.connect(B.rev); vo.connect(B.master);
  return { mus, duck, revSend, vo, out: mus, srcs: new Set() };
}
/* 合成一个事件（when = ctx 时间；off = 已错过的秒数，长音补上） */
function synth(ctx, B, G, e, when, off) {
  when = Math.max(when, ctx.currentTime);
  const out = G.out, rs = G.revSend;
  const env = (g, a, d, peak) => { g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(peak, when + a); g.gain.exponentialRampToValueAtTime(0.0001, when + a + d); };
  if (e.type === 'pad') {
    const dur = e.dur - off, g = ctx.createGain(), lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; const f0 = e.soft ? 500 : 900; lp.frequency.value = f0; lp.Q.value = .3;
    const att = off > 0 ? .3 : (e.soft ? 2.2 : .9), pk = e.soft ? .05 : .065;
    g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(pk, when + att); g.gain.setValueAtTime(pk, when + Math.max(att, dur - 1.2)); g.gain.exponentialRampToValueAtTime(0.0001, when + dur + .4);
    lp.connect(g); g.connect(out); g.connect(rs);
    e.notes.forEach((n, i) => [-6, 6].forEach(dt => { const o = ctx.createOscillator(); o.type = i === 0 ? 'triangle' : 'sawtooth'; o.frequency.value = NOTE(n); o.detune.value = dt + i * 1.3;
      const og = ctx.createGain(); og.gain.value = i === 0 ? .9 : .32; o.connect(og); og.connect(lp); o.start(when); o.stop(when + dur + .5); }));
    lp.frequency.setValueAtTime(f0, when); lp.frequency.linearRampToValueAtTime(f0 * 1.6, when + dur * .6); lp.frequency.linearRampToValueAtTime(f0, when + dur);
  } else if (e.type === 'drone') {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine'; o.frequency.value = e.f; const d = Math.max(.2, e.dur - off);
    g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(.22, when + Math.min(.8, d / 2)); g.gain.exponentialRampToValueAtTime(0.0001, when + d);
    o.connect(g); g.connect(out); o.start(when); o.stop(when + d + .1);
  } else if (e.type === 'impact') {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(140, when); o.frequency.exponentialRampToValueAtTime(32, when + .9);
    env(g, .005, 1.6, .9); o.connect(g); g.connect(out); g.connect(rs); o.start(when); o.stop(when + 1.8);
    const n = ctx.createBufferSource(); n.buffer = B.noise; const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(2400, when); lp.frequency.exponentialRampToValueAtTime(200, when + .8);
    const ng = ctx.createGain(); env(ng, .003, 1.2, .35); n.connect(lp); lp.connect(ng); ng.connect(out); ng.connect(rs); n.start(when); n.stop(when + 1.4);
  } else if (e.type === 'kick' || e.type === 'thud') {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine';
    const f0 = e.type === 'thud' ? 90 : 115, f1 = e.type === 'thud' ? 36 : 42;
    o.frequency.setValueAtTime(f0, when); o.frequency.exponentialRampToValueAtTime(f1, when + .14);
    env(g, .004, e.type === 'thud' ? .6 : .38, .55 * e.g); o.connect(g); g.connect(out); if (e.type === 'thud') g.connect(rs); o.start(when); o.stop(when + .8);
  } else if (e.type === 'bass') {
    const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter(); o.type = 'sawtooth'; o.frequency.value = e.f; lp.type = 'lowpass'; lp.frequency.setValueAtTime(420, when); lp.frequency.exponentialRampToValueAtTime(140, when + .25);
    env(g, .01, .26, .16 * e.g); o.connect(lp); lp.connect(g); g.connect(out); o.start(when); o.stop(when + .35);
  } else if (e.type === 'tick') {
    const n = ctx.createBufferSource(); n.buffer = B.noise; const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = e.f * 3; bp.Q.value = 6;
    const g = ctx.createGain(); env(g, .001, .05, .22 * e.g); n.connect(bp); bp.connect(g); g.connect(out); n.start(when, (e.t * 7.3) % 1.5); n.stop(when + .08);
  } else if (e.type === 'whoosh') {
    const n = ctx.createBufferSource(); n.buffer = B.noise; const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
    bp.frequency.setValueAtTime(300, when); bp.frequency.exponentialRampToValueAtTime(3200, when + e.dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(.12, when + e.dur * .9); g.gain.exponentialRampToValueAtTime(0.0001, when + e.dur + .05);
    n.connect(bp); bp.connect(g); g.connect(out); g.connect(rs); n.start(when); n.stop(when + e.dur + .1);
  } else if (e.type === 'bell') {
    [1, 2.01, 3.03].forEach((m, i) => { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine'; o.frequency.value = e.f * m;
      env(g, .004, 2.2 / (i + 1), .08 * (e.g ?? 1) / (i + 1)); o.connect(g); g.connect(out); g.connect(rs); o.start(when); o.stop(when + 2.5); });
  }
}
/* 人声：BufferSource → voice 总线；同时给配乐排闪避包络 */
function speak(ctx, G, e, when, off) {
  const now = ctx.currentTime; when = Math.max(when, now);
  const src = ctx.createBufferSource(); src.buffer = e.buf; src.connect(G.vo);
  src.start(when, Math.max(0, off)); G.srcs.add(src); src.onended = () => G.srcs.delete(src);
  const d = G.duck.gain, rest = e.dur - Math.max(0, off);
  d.setTargetAtTime(DUCK, Math.max(now, when - .12), .06);
  d.setTargetAtTime(1, when + rest, .25);
}

export class Score {
  constructor(S) { this.S = S; this.ev = buildEvents(S); this.vev = voiceEvents(S); this.music = true; this.voice = true; this.ctx = null; this.G = null; }
  refreshVoices() { this.vev = voiceEvents(this.S); }
  ensure() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    const ctx = this.ctx = new AC();
    this.B = makeBus(ctx);
    this.mon = ctx.createGain(); this.mon.gain.value = 1; this.B.comp.connect(this.mon); this.mon.connect(ctx.destination);
    return ctx;
  }
  /* 尝试解锁（无用户手势时 WebView 可能保持 suspended）：返回是否真正在跑 */
  async resume(ms = 500) {
    const ctx = this.ensure(); if (!ctx) return false;
    if (ctx.state !== 'running') { try { await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, ms))]); } catch (e) {} }
    return ctx.state === 'running';
  }
  /* 从 pos 秒开始：ctx 时间 at ↔ 片内 pos */
  start(pos) {
    const ctx = this.ensure(); if (!ctx) return;
    this.stop();
    const G = this.G = makeSession(ctx, this.B, this.music, this.voice);
    this.at = ctx.currentTime + .06; this.pos = pos; this.cursor = pos;
    for (const e of this.ev) if ((e.type === 'pad' || e.type === 'drone') && e.t < pos && e.t + e.dur > pos + .3) synth(ctx, this.B, G, e, this.at, pos - e.t);
    for (const e of this.vev) if (e.t < pos && e.t + e.dur > pos + .15) speak(ctx, G, e, this.at, pos - e.t);   /* 拖到句中：从句中接着念 */
  }
  stop() {
    const G = this.G; this.G = null;
    if (!G || !this.ctx) return;
    const now = this.ctx.currentTime;
    try { G.mus.gain.setTargetAtTime(0, now, .04); G.vo.gain.setTargetAtTime(0, now, .04); } catch (e) {}
    setTimeout(() => { G.srcs.forEach(s => { try { s.stop(); } catch (e) {} }); try { G.mus.disconnect(); G.duck.disconnect(); G.revSend.disconnect(); G.vo.disconnect(); } catch (e) {} }, 300);
  }
  get running() { return !!(this.G && this.ctx && this.ctx.state === 'running'); }
  now() { return this.ctx ? this.pos + (this.ctx.currentTime - this.at) : 0; }
  setMusic(v) { this.music = v; if (this.G) this.G.mus.gain.setTargetAtTime(v ? 1 : 0, this.ctx.currentTime, .05); }
  setVoice(v) { this.voice = v; if (this.G) this.G.vo.gain.setTargetAtTime(v ? 1.25 : 0, this.ctx.currentTime, .05); }
  /* 扬声器监听（实时录制导出时关闭：不外放） */
  setMonitor(v) { if (this.mon) this.mon.gain.setTargetAtTime(v ? 1 : 0, this.ctx.currentTime, .02); }
  recStream() { const ctx = this.ensure(); if (!ctx) return null; if (!this.rec) { this.rec = ctx.createMediaStreamDestination(); this.B.comp.connect(this.rec); } return this.rec.stream; }
  /* 调度：把 [cursor, head+look) 内的事件下发 */
  pump(head, look = .3) {
    if (!this.G) return;
    const to = head + look, ctx = this.ctx;
    for (const e of this.ev) if (e.t >= this.cursor && e.t < to) synth(ctx, this.B, this.G, e, this.at + (e.t - this.pos), 0);
    for (const e of this.vev) if (e.t >= this.cursor && e.t < to) speak(ctx, this.G, e, this.at + (e.t - this.pos), 0);
    this.cursor = to;
  }
  close() { this.stop(); try { this.ctx && this.ctx.close(); } catch (e) {} this.ctx = null; }
}

/* 离线渲染整片（导出）：music/voice 各自开关；返回 AudioBuffer（立体声，sampleRate 默认 48k） */
export async function renderOffline(S, { music = true, voice = true, sampleRate = 48000 } = {}) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext; if (!OAC) return null;
  const len = Math.ceil(S.dur * sampleRate), ctx = new OAC(2, len, sampleRate);
  const B = makeBus(ctx); B.comp.connect(ctx.destination);
  const G = makeSession(ctx, B, music, voice);
  if (music) for (const e of buildEvents(S)) synth(ctx, B, G, e, e.t, 0);
  if (voice) for (const e of voiceEvents(S)) speak(ctx, G, e, e.t, 0);
  return await ctx.startRendering();
}
/* 解码 wav（任意采样率 → 48k AudioBuffer；AudioBuffer 可跨 context 复用） */
let _dec = null;
export async function decodeAudio(ab) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext; if (!OAC) return null;
  if (!_dec) _dec = new OAC(1, 1, 48000);
  return await _dec.decodeAudioData(ab.slice(0));
}
