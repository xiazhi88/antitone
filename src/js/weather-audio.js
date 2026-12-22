/* ================= 市场气象 · 生成式声景（移植自 prototypes/weather/audio.js） =================
   Web Audio 实时合成，默认关闭、只在用户点击「声景」后启用（需用户手势）。
   调式随情绪（大调/挂留/小调 pad）· 音符密度随新闻速率（令牌桶限流）· imp5 钟鸣 + 远雷。
   主程序增补：dispose()（关闭 AudioContext，气象退出 / 释放时调用）。 */
const ROOT = 146.83; // D3
const hz = (semi) => ROOT * Math.pow(2, semi / 12);
const CHORD = { maj: [-12, 0, 7, 14, 16], sus: [-12, 0, 7, 12, 14], min: [-12, 0, 7, 14, 15] };
const SCALE = { maj: [0, 2, 4, 7, 9], sus: [0, 2, 5, 7, 9], min: [0, 3, 5, 7, 10] };

export class Soundscape {
  constructor() { this.on = false; this.mode = 'sus'; this.tokens = 3; this.lastT = 0; }

  async enable() {
    clearTimeout(this._susT);
    if (!this.ctx) this.build();
    await this.ctx.resume();
    this.on = true;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(.9, t, .8);
  }
  disable() {
    if (!this.ctx) return;
    this.on = false;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(0, t, .25);
    /* 淡出后挂起：pad 振荡器不再占用音频线程 */
    clearTimeout(this._susT); this._susT = setTimeout(() => { if (!this.on && this.ctx) this.ctx.suspend().catch(() => {}); }, 1200);
  }
  dispose() {
    clearTimeout(this._susT); this.on = false;
    if (this.ctx) { try { this.ctx.close(); } catch (e) {} }
    this.ctx = null; this.pad = null;
  }

  build() {
    const c = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = c.createGain(); this.master.gain.value = 0;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3;
    const out = c.createGain(); out.gain.value = .22;
    this.master.connect(comp); comp.connect(out); out.connect(c.destination);
    // 混响：程序生成的衰减噪声脉冲
    const len = c.sampleRate * 3.6, ir = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    this.verb = c.createConvolver(); this.verb.buffer = ir;
    const wet = c.createGain(); wet.gain.value = .55; this.verb.connect(wet); wet.connect(this.master);
    this.dry = c.createGain(); this.dry.gain.value = .6; this.dry.connect(this.master);
    // pad
    const padBus = c.createGain(); padBus.gain.value = .05;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 620; lp.Q.value = .4;
    const lfo = c.createOscillator(), lfoG = c.createGain(); lfo.frequency.value = .045; lfoG.gain.value = 260;
    lfo.connect(lfoG); lfoG.connect(lp.frequency); lfo.start();
    padBus.connect(lp); lp.connect(this.dry); lp.connect(this.verb);
    this.pad = CHORD.sus.map((s, i) => {
      const o1 = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain();
      o1.type = 'triangle'; o2.type = 'sine';
      o1.frequency.value = hz(s); o2.frequency.value = hz(s); o2.detune.value = 5 + i;
      g.gain.value = i === 0 ? .8 : .5;
      o1.connect(g); o2.connect(g); g.connect(padBus); o1.start(); o2.start();
      return [o1, o2];
    });
    this.padBus = padBus;
  }

  setMood(v) {
    const m = v >= 57 ? 'maj' : v <= 47 ? 'min' : 'sus';
    if (!this.ctx || m === this.mode) { this.mode = m; return; }
    this.mode = m;
    const t = this.ctx.currentTime;
    CHORD[m].forEach((s, i) => this.pad[i].forEach(o => o.frequency.setTargetAtTime(hz(s), t, 1.6)));
  }

  pluck(freq, vel, pan = 0, dur = 2.2) {
    const c = this.ctx, t = c.currentTime + .01;
    const o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain(), p = c.createStereoPanner();
    o.type = 'sine'; o.frequency.value = freq; o2.type = 'sine'; o2.frequency.value = freq * 2.001;
    const g2 = c.createGain(); g2.gain.value = .18;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vel, t + .012);
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    p.pan.value = pan;
    o.connect(g); o2.connect(g2); g2.connect(g); g.connect(p); p.connect(this.dry); p.connect(this.verb);
    o.start(t); o2.start(t); o.stop(t + dur + .1); o2.stop(t + dur + .1);
  }

  // 每条新闻调用；令牌桶控制密度：新闻越密，音符越密，但有上限
  news(n, region, rateBoost) {
    if (!this.on || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.tokens = Math.min(4, this.tokens + (now - this.lastT) * 3.2); this.lastT = now;
    if (n.imp < 3 || this.tokens < 1) return;
    const p = n.imp >= 4 ? .9 : .06 / Math.max(1, rateBoost);
    if (Math.random() > p) return;
    this.tokens -= 1;
    const sc = SCALE[this.mode], h = n._h1;
    const deg = sc[Math.floor(h * sc.length)];
    const oct = region === 2 ? 0 : region === 1 ? 24 : 12;
    this.pluck(hz(deg + oct), n.imp >= 4 ? .09 : .04, region === 0 ? -.35 : region === 1 ? .45 : .1);
  }

  bell(sent) {
    if (!this.on || !this.ctx) return;
    const c = this.ctx, t = c.currentTime + .02;
    const f0 = hz(this.mode === 'min' ? 3 : this.mode === 'maj' ? 4 : 5) * (sent != null && sent < 0 ? .5 : 1);
    [[1, .12, 5.5], [2.76, .05, 3.2], [5.4, .025, 1.8], [8.93, .012, 1]].forEach(([r, a, d]) => {
      const o = c.createOscillator(), g = c.createGain();
      o.frequency.value = f0 * r; o.type = 'sine';
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + .004);
      g.gain.exponentialRampToValueAtTime(.0001, t + d);
      o.connect(g); g.connect(this.verb); g.connect(this.dry); o.start(t); o.stop(t + d + .1);
    });
    this.thunder(.5 + Math.random() * .9);
  }

  thunder(delay) {
    const c = this.ctx, t = c.currentTime + delay, len = c.sampleRate * 3.5;
    const b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = (last + .02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }
    const s = c.createBufferSource(); s.buffer = b;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.35, t + .35);
    g.gain.exponentialRampToValueAtTime(.001, t + 3.3);
    s.connect(lp); lp.connect(g); g.connect(this.master); s.start(t); s.stop(t + 3.5);
  }
}
