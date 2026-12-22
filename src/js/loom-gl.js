/* ================= 叙事织机 STORY LOOM · GPU 层（移植自 prototypes/loom/gl.js） =================
   ribbon（叙事线 / 背景纱 / 同类事件纤维 / 价格尾迹）+ 点精灵结点 + bloom。
   只 import 用到的 three 模块与 4 个后处理 pass（esbuild 摇树）。画质档由 loom.js 按 qualTier 调：setBloom / setDpr。 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const lin = (hex) => { const c = new THREE.Color(hex); return new THREE.Vector3(c.r, c.g, c.b); };

const COMMON = /* glsl */`
uniform vec2 uRes; uniform vec2 uO; uniform vec2 uK; uniform vec2 uTr;
uniform float uNowX; uniform float uEdgeX; uniform float uTime; uniform float uZoomA; uniform float uTrailOn; uniform float uFocusOn; uniform sampler2D uHi;
uniform vec2 uClip;
uniform vec3 cRed; uniform vec3 cGreen; uniform vec3 cNeu; uniform vec3 cGold; uniform vec3 cCy;
vec2 toS(vec2 w){ return uO + w*uK + uTr; }
vec4 clip(vec2 s){ return vec4(s.x/uRes.x*2.-1., 1.-s.y/uRes.y*2., 0., 1.); }
float hiOf(float id){ return texture2D(uHi, vec2((id+.5)/512., .5)).r; }
vec3 sentCol(float s){
  float a = smoothstep(.04, .55, abs(s));
  return mix(cNeu, s>0. ? cRed : cGreen, a);
}
`;

const RIB_VS = /* glsl */`
${COMMON}
uniform float uWk;
attribute vec2 aP; attribute vec2 aPrev; attribute vec2 aNext;
attribute float aSide; attribute float aW; attribute float aSent; attribute float aMom;
attribute vec4 aMeta;   // id, kind(0 主线 1 背景纱 2 同类纤维 3 价格尾迹), seed, alpha
attribute vec3 aPh;     // glow, ebb, sprout
attribute vec3 aOff;    // 屏幕像素纵向偏移（prev, cur, next）—— 价格尾迹贴在线下方固定像素处
uniform float uOffK;
varying float vD; varying float vHalf; varying float vSent; varying float vMom; varying float vAlong;
varying float vKind; varying float vHi; varying float vSeed; varying float vA; varying vec3 vPh; varying float vX;
void main(){
  vec2 p = toS(aP) + vec2(0., aOff.y * uOffK), a = toS(aPrev) + vec2(0., aOff.x * uOffK), b = toS(aNext) + vec2(0., aOff.z * uOffK);
  vec2 t = b - a; float l = length(t); t = l > 1e-4 ? t / l : vec2(1., 0.);
  vec2 n = vec2(-t.y, t.x);
  float kind = aMeta.y;
  float hi = hiOf(aMeta.x);
  float wk = kind < .5 ? uWk : 1.;
  float w = aW * wk * (hi > .9 ? 1.25 : 1.);
  float h = max(w * .5, .42);
  float ext = h + 1.4;
  vec2 s = p + n * aSide * ext;
  vD = aSide * ext; vHalf = h; vSent = aSent; vMom = aMom; vAlong = aP.x * uK.x;
  vKind = kind; vHi = hi; vSeed = aMeta.z; vA = aMeta.w; vPh = aPh; vX = aP.x;
  gl_Position = clip(s);
}`;

const RIB_FS = /* glsl */`
${COMMON}
varying float vD; varying float vHalf; varying float vSent; varying float vMom; varying float vAlong;
varying float vKind; varying float vHi; varying float vSeed; varying float vA; varying vec3 vPh; varying float vX;
float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
void main(){
  if (vX > uNowX || gl_FragCoord.y < uClip.x || gl_FragCoord.y > uClip.y) discard;
  float d = abs(vD);
  float edge = 1. - smoothstep(vHalf - .55, vHalf + .95, d);
  if (edge <= 0.) discard;
  float x = d / max(vHalf, .6);
  float core = exp(-x*x*2.4);
  vec3 col = sentCol(vSent);
  float glow = vPh.x, ebb = vPh.y, sprout = vPh.z;
  float alpha;
  if (vKind < .5) {
    // 纤维：沿线流动的细丝纹理，流速 = 动量
    float across = vD / max(vHalf, .6);
    float spd = 10. + 95. * clamp(vMom * 3.2, 0., 1.);
    float u = (vAlong - uTime * spd) / 34.;
    float f = vnoise(vec2(u, across * 2.6 + vSeed * 13.)) * .62 + vnoise(vec2(u * 2.3, across * 5.1 - vSeed * 7.)) * .38;
    float fib = mix(1., .42 + 1.05 * smoothstep(.3, .82, f), smoothstep(1.6, 4.5, vHalf));
    alpha = (.26 + .5 * core) * fib * edge;
    // 萌芽 = 虚线
    if (sprout > .5 && fract(vAlong / 9.) > .55) alpha *= .12;
    // 退潮 = 褪成灰
    col = mix(col, vec3(.2, .23, .28), ebb * .75);
    alpha *= mix(1., .45, ebb);
    // 高潮 = 辉光（交给 bloom）
    col *= 1. + glow * .7 * core;
    alpha *= .85 * vA * mix(1., .62, smoothstep(4., 12., uK.x));
  } else if (vKind < 1.5) {
    alpha = (.35 + .65 * core) * edge * .22 * vA;
    col = mix(col, cNeu, .35);
  } else if (vKind < 2.5) {
    alpha = edge * .16 * vA;
  } else {
    // 价格尾迹：发丝（远景隐藏，聚焦或拉近时出现）
    alpha = edge * .78 * vA * max(uTrailOn, step(.9, vHi));
    col = mix(col, vec3(.8, .86, .95), .15);
  }
  // 回放：生长的笔尖；平时：抵达「此刻」的线在右缘亮起光纤端头
  float tip = exp(-(uNowX - vX) / 5.) * step(vKind, 1.5);
  float edgeTip = exp(-max(uEdgeX - vX, 0.) / 3.) * step(vKind, .5) * step(uNowX, uEdgeX + 1.);
  edgeTip = exp(-max(uEdgeX - vX, 0.) / 3.) * step(vKind, .5);
  col += (tip * 1.6 + edgeTip * 1.2) * vec3(.9, .95, 1.) * core;
  alpha = max(alpha, edgeTip * .9 * core * edge);
  // 纵深：越久远越暗（过去向左流走）
  float sxp = (toS(vec2(vX, 0.)).x - uO.x) / max(uRes.x - uO.x, 1.);
  alpha *= mix(.5, 1., smoothstep(-.05, .75, sxp));
  // 聚焦：非焦点线退到背景
  float dim = mix(1., vHi > .9 ? 1.25 : (vHi > .4 ? .8 : .16), uFocusOn);
  gl_FragColor = vec4(col, alpha * dim);
}`;

const PT_VS = /* glsl */`
${COMMON}
uniform float uPk; uniform float uDpr; uniform float uFly; uniform float uRip; uniform float uReplay; uniform float uSel;
attribute vec2 aP; attribute float aImp; attribute float aSent; attribute vec4 aF; // kind(0 主线结 1 纱结 2 星尘 3 纤维珠), ann, id, idx
varying float vR; varying float vRing; varying float vRip; varying vec3 vCol; varying float vA; varying float vGlow; varying float vAnn; varying float vSz; varying float vSel;
float h11(float n){ return fract(sin(n * 12.9898) * 43758.5453); }
void main(){
  vec2 tgt = toS(aP);
  float kind = aF.x;
  float age = uNowX - aP.x;
  vec2 pos = tgt; float flying = 0.;
  if (age < 0.) {
    if (uReplay < .5 || age < -uFly || kind > 1.5) { gl_Position = vec4(3., 3., 3., 1.); gl_PointSize = 0.; return; }
    float p = 1. + age / uFly; float e = 1. - pow(1. - p, 3.);
    vec2 st = vec2(uRes.x + 24., tgt.y + (h11(aF.w) - .5) * 160.);
    pos = mix(st, tgt, e); flying = 1. - p;
  }
  float hi = hiOf(aF.z);
  float imp = aImp;
  float r = kind < .5 ? (0.5 + imp * imp * .09) : (kind < 1.5 ? .7 : (kind < 2.5 ? .6 : .75));
  r *= uPk;
  if (kind < .5 && hi > .9) r *= 1.2;
  float rip = (uReplay > .5 && age >= 0. && age < uRip && kind < .5 && imp >= 3.) ? age / uRip : -1.;
  float halo = kind < .5 ? (imp >= 4. ? 3.4 : 1.6) : 1.4;
  float sz = r * halo * 2. + 3.;
  if (rip >= 0.) sz = max(sz, (r + (imp >= 4. ? 22. : 11.) * rip) * 2. + 4.);
  if (flying > 0.) sz = max(sz, r * 6.);
  float sel = abs(aF.w - uSel) < .5 ? 1. : 0.;
  if (sel > .5) sz = max(sz, r * 2. + 26.);
  vR = r; vRing = r + (imp >= 4. ? 22. : 11.) * rip; vRip = rip; vSz = sz; vSel = sel;
  vec3 c = sentCol(aSent);
  if (kind > 1.5 && kind < 2.5) c = mix(cNeu, c, .5);
  vCol = c;
  vGlow = (kind < .5 && imp >= 4.) ? 1. : 0.;
  vAnn = aF.y;
  float a = kind < .5 ? (imp >= 4. ? .95 : mix(.42, .9, uZoomA)) : (kind < 1.5 ? mix(.25, .45, uZoomA) : (kind < 2.5 ? mix(.05, .2, uZoomA) : .5));
  float sxp = (tgt.x - uO.x) / max(uRes.x - uO.x, 1.);
  a *= mix(.55, 1., smoothstep(-.05, .75, sxp));
  a *= mix(1., hi > .9 ? 1. : (hi > .4 ? .7 : .14), uFocusOn);
  if (flying > 0.) a = 1.;
  vA = a;
  gl_PointSize = sz * uDpr;
  gl_Position = clip(pos);
}`;

const PT_FS = /* glsl */`
${COMMON}
varying float vR; varying float vRing; varying float vRip; varying vec3 vCol; varying float vA; varying float vGlow; varying float vAnn; varying float vSz; varying float vSel;
void main(){
  if (gl_FragCoord.y < uClip.x || gl_FragCoord.y > uClip.y) discard;
  float d = length(gl_PointCoord - .5) * vSz;   // 像素半径
  float core = 1. - smoothstep(vR - .6, vR + .6, d);
  float hot = exp(-d*d / max(vR*vR*.35, .3));
  float halo = exp(-pow(d / (vR * 2.4), 2.)) * (.08 + .3 * vGlow);
  vec3 col = mix(vCol, vec3(1.), .25 * hot) * (1. + vGlow * .9);
  float a = core * .8 + halo;
  // 交易所公告：实心金环
  if (vAnn > .5) { float ring = 1. - smoothstep(.0, .9, abs(d - (vR + 1.8))); col = mix(col, cGold * 1.3, ring * .9); a = max(a, ring * .9); }
  // 回放涟漪
  if (vRip >= 0.) { float ring = (1. - smoothstep(0., 1.1, abs(d - vRing))) * pow(1. - vRip, 1.6); col += vCol * ring * 1.2; a = max(a, ring * .7); }
  // 选中
  if (vSel > .5) { float ring = 1. - smoothstep(0., 1., abs(d - (vR + 7.))); col = mix(col, cCy * 1.4, ring); a = max(a, ring); }
  if (a < .01) discard;
  gl_FragColor = vec4(col, a * vA);
}`;

export class LoomGL {
  constructor(canvas) {
    this.canvas = canvas;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    // 注：清屏色在 composer 的 RT 里会被多做一次 sRGB 编码，这里预先解码两次，保证最终像素 = --abyss #04060C
    const dec = (v) => { v /= 255; v = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    r.setClearColor(new THREE.Color().setRGB(dec(4), dec(6), dec(12), THREE.LinearSRGBColorSpace), 1);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    r.setPixelRatio(this.dpr);
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const hiData = new Uint8Array(512 * 4);
    this.hiTex = new THREE.DataTexture(hiData, 512, 1, THREE.RGBAFormat);
    this.hiTex.needsUpdate = true;
    this.uniforms = {
      uRes: { value: new THREE.Vector2(1, 1) }, uO: { value: new THREE.Vector2() }, uK: { value: new THREE.Vector2(1, 1) }, uTr: { value: new THREE.Vector2() },
      uNowX: { value: 1e9 }, uEdgeX: { value: 1e9 }, uZoomA: { value: 0 }, uTrailOn: { value: 0 }, uTime: { value: 0 }, uFocusOn: { value: 0 }, uHi: { value: this.hiTex },
      uWk: { value: 1 }, uClip: { value: new THREE.Vector2(0, 1e5) }, uOffK: { value: 1 }, uPk: { value: 1 }, uDpr: { value: this.dpr }, uFly: { value: 60 }, uRip: { value: 80 }, uReplay: { value: 0 }, uSel: { value: -1 },
      cRed: { value: lin('#F2606B') }, cGreen: { value: lin('#3ED3A3') }, cNeu: { value: lin('#7F95B8') }, cGold: { value: lin('#D9B36C') }, cCy: { value: lin('#7FD8FF') },
    };
    this.ribMat = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: RIB_VS, fragmentShader: RIB_FS, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending });
    this.ptMat = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: PT_VS, fragmentShader: PT_FS, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending });
    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.62, 0.12, 0.5);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.w = 1; this.h = 1;
  }
  resize(w, h) {
    this.w = w; this.h = h;
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.dpr);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
    this.uniforms.uRes.value.set(w, h);
    this.uniforms.uDpr.value = this.dpr;
  }
  /* 画质档：低档关 bloom（直出仍经 composer 的 OutputPass，色彩空间一致）；降 DPR */
  setBloom(on) { this.bloom.enabled = !!on; }
  setDpr(d) { d = Math.min(window.devicePixelRatio || 1, d); if (Math.abs(d - this.dpr) < 0.01) return false; this.dpr = d; this.resize(this.w, this.h); return true; }
  setHighlight(map) { // map: id -> 0..1
    const d = this.hiTex.image.data; d.fill(0);
    let any = false;
    for (const [id, v] of map) { if (id < 512) { d[id * 4] = Math.round(v * 255); any = true; } }
    this.hiTex.needsUpdate = true;
    this.uniforms.uFocusOn.value = any ? 1 : 0;
  }
  setRibbons(geo) { if (this.rib) { this.scene.remove(this.rib); this.rib.geometry.dispose(); } this.rib = new THREE.Mesh(geo, this.ribMat); this.rib.frustumCulled = false; this.scene.add(this.rib); }
  setPoints(geo) { if (this.pts) { this.scene.remove(this.pts); this.pts.geometry.dispose(); } this.pts = new THREE.Points(geo, this.ptMat); this.pts.frustumCulled = false; this.pts.renderOrder = 2; this.scene.add(this.pts); }
  render() { this.composer.render(); }
  dispose() { if (this.rib) this.rib.geometry.dispose(); if (this.pts) this.pts.geometry.dispose(); this.composer.dispose && this.composer.dispose(); this.renderer.dispose(); }
}

// ────────── 几何构建
export function ribbonGeometry(strips) {
  // strip: {id, kind, seed, alpha, pts:[{x,y,w,s,m,glow,ebb,sprout}]}
  let nv = 0, ni = 0;
  for (const s of strips) if (s.pts.length >= 2) { nv += s.pts.length * 2; ni += (s.pts.length - 1) * 6; }
  const P = new Float32Array(nv * 2), PR = new Float32Array(nv * 2), NX = new Float32Array(nv * 2);
  const SD = new Float32Array(nv), W = new Float32Array(nv), S = new Float32Array(nv), M = new Float32Array(nv);
  const META = new Float32Array(nv * 4), PH = new Float32Array(nv * 3), OF = new Float32Array(nv * 3);
  const I = new Uint32Array(ni);
  let v = 0, ii = 0;
  for (const s of strips) {
    const pts = s.pts; if (pts.length < 2) continue;
    const base = v;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      for (let side = -1; side <= 1; side += 2) {
        P[v * 2] = p.x; P[v * 2 + 1] = p.y; PR[v * 2] = a.x; PR[v * 2 + 1] = a.y; NX[v * 2] = b.x; NX[v * 2 + 1] = b.y;
        SD[v] = side; W[v] = p.w; S[v] = p.s; M[v] = p.m || 0;
        META[v * 4] = s.id; META[v * 4 + 1] = s.kind; META[v * 4 + 2] = s.seed; META[v * 4 + 3] = s.alpha * (p.a == null ? 1 : p.a);
        PH[v * 3] = p.glow || 0; PH[v * 3 + 1] = p.ebb || 0; PH[v * 3 + 2] = p.sprout || 0;
        OF[v * 3] = a.o || 0; OF[v * 3 + 1] = p.o || 0; OF[v * 3 + 2] = b.o || 0;
        v++;
      }
      if (i < pts.length - 1) { const q = base + i * 2; I[ii++] = q; I[ii++] = q + 1; I[ii++] = q + 2; I[ii++] = q + 1; I[ii++] = q + 3; I[ii++] = q + 2; }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('aP', new THREE.BufferAttribute(P, 2)); g.setAttribute('aPrev', new THREE.BufferAttribute(PR, 2)); g.setAttribute('aNext', new THREE.BufferAttribute(NX, 2));
  g.setAttribute('aSide', new THREE.BufferAttribute(SD, 1)); g.setAttribute('aW', new THREE.BufferAttribute(W, 1)); g.setAttribute('aSent', new THREE.BufferAttribute(S, 1));
  g.setAttribute('aMom', new THREE.BufferAttribute(M, 1)); g.setAttribute('aMeta', new THREE.BufferAttribute(META, 4)); g.setAttribute('aPh', new THREE.BufferAttribute(PH, 3)); g.setAttribute('aOff', new THREE.BufferAttribute(OF, 3));
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
  g.setIndex(new THREE.BufferAttribute(I, 1));
  return g;
}

export function pointGeometry(nodes) {
  // node: {x,y,imp,sent,kind,ann,id,idx}
  const n = nodes.length;
  const P = new Float32Array(n * 2), IM = new Float32Array(n), S = new Float32Array(n), F = new Float32Array(n * 4);
  nodes.forEach((o, i) => { P[i * 2] = o.x; P[i * 2 + 1] = o.y; IM[i] = o.imp; S[i] = o.sent || 0; F[i * 4] = o.kind; F[i * 4 + 1] = o.ann ? 1 : 0; F[i * 4 + 2] = o.id; F[i * 4 + 3] = o.idx; });
  const g = new THREE.BufferGeometry();
  g.setAttribute('aP', new THREE.BufferAttribute(P, 2)); g.setAttribute('aImp', new THREE.BufferAttribute(IM, 1));
  g.setAttribute('aSent', new THREE.BufferAttribute(S, 1)); g.setAttribute('aF', new THREE.BufferAttribute(F, 4));
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  return g;
}
