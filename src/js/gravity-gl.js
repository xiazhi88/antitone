/* ================= 引力场 MY GRAVITY · GPU 层（移植自 prototypes/gravity/main.js） =================
   时空网格（引力井 + 潮汐隆起，GPU 着色 + CPU 镜像求落位）、星空、情报微粒场、核、行星（fbm 地表 + 大气散射壳）、
   吸积碎屑、陨石（头 + 尾迹）、冲击环、传导光路。
   色彩：原型用全局 THREE.ColorManagement.enabled=false 让风格化着色器直接在显示空间工作 —— 那是全局开关，
   会让织机（loom-gl.js 依赖颜色管理）整体偏色，这里**绝不碰全局开关**：
     · 所有颜色经 raw() 以「线性空间」原值写入（不做 sRGB→线性换算，数值 = 显示空间的 sRGB 分量）；
     · 本渲染器 outputColorSpace = Linear（只作用于本实例），composer 的 OutputPass 因而不做编码 → 着色器输出即屏幕像素。
   由 gravity.js 驱动：createGravityGL(canvas) → 对象 API；可销毁（dispose 释放全部几何 / 材质 / 纹理 / 上下文）。 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SECT_ANG, MAXP, MAXS, MAXM } from './gravity-model.js';

const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => 1 - Math.pow(1 - t, 3);
export const polar = (ang, r) => [r * Math.sin(ang * DEG), -r * Math.cos(ang * DEG)];
/* 显示空间原值 → Color（不经颜色管理换算） */
export const raw = (h) => new THREE.Color().setRGB(((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255, THREE.LinearSRGBColorSpace);
export const C = { red: raw(0xF2606B), green: raw(0x3ED3A3), cy: raw(0x7FD8FF), gold: raw(0xD9B36C), violet: raw(0xA79BFA), slate: raw(0x5A6780), white: raw(0xE9EFF8) };
export const sentCol = (s) => (s == null || Math.abs(s) < 0.05 ? C.slate.clone().lerp(C.white, 0.35) : s > 0 ? C.red.clone() : C.green.clone());

const NOISE = /* glsl */`
vec3 mod289(vec3 x){return x-floor(x*(1./289.))*289.;}vec4 mod289(vec4 x){return x-floor(x*(1./289.))*289.;}
vec4 permute(vec4 x){return mod289(((x*34.)+1.)*x);}vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-.85373472095314*r;}
float snoise(vec3 v){const vec2 C=vec2(1./6.,1./3.);const vec4 D=vec4(0.,.5,1.,2.);vec3 i=floor(v+dot(v,C.yyy));vec3 x0=v-i+dot(i,C.xxx);
vec3 g=step(x0.yzx,x0.xyz);vec3 l=1.-g;vec3 i1=min(g.xyz,l.zxy);vec3 i2=max(g.xyz,l.zxy);vec3 x1=x0-i1+C.xxx;vec3 x2=x0-i2+C.yyy;vec3 x3=x0-D.yyy;
i=mod289(i);vec4 p=permute(permute(permute(i.z+vec4(0.,i1.z,i2.z,1.))+i.y+vec4(0.,i1.y,i2.y,1.))+i.x+vec4(0.,i1.x,i2.x,1.));
float n_=.142857142857;vec3 ns=n_*D.wyz-D.xzx;vec4 j=p-49.*floor(p*ns.z*ns.z);vec4 x_=floor(j*ns.z);vec4 y_=floor(j-7.*x_);
vec4 x=x_*ns.x+ns.yyyy;vec4 y=y_*ns.x+ns.yyyy;vec4 h=1.-abs(x)-abs(y);vec4 b0=vec4(x.xy,y.xy);vec4 b1=vec4(x.zw,y.zw);
vec4 s0=floor(b0)*2.+1.;vec4 s1=floor(b1)*2.+1.;vec4 sh=-step(h,vec4(0.));vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
vec3 p0=vec3(a0.xy,h.x);vec3 p1=vec3(a0.zw,h.y);vec3 p2=vec3(a1.xy,h.z);vec3 p3=vec3(a1.zw,h.w);
vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
vec4 m=max(.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.);m=m*m;return 42.*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));}
float fbm(vec3 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*snoise(p);p*=2.03;a*=.5;}return s;}
`;
const SHEET_FN = /* glsl */`
uniform vec4 uPl[${MAXP}]; uniform int uNP; uniform vec3 uWell; uniform vec2 uTide;
float tideF(float phi){ return pow(max(0., cos(phi - uTide.x)), 2.); }
float sheetY(vec2 p, float r, float phi){
  float y = -uWell.x/(1.+(r/uWell.y)*(r/uWell.y));
  for(int i=0;i<${MAXP};i++){ if(i>=uNP) break; vec2 d=p-uPl[i].xy; y -= uPl[i].z*exp(-dot(d,d)/(2.*uPl[i].w*uPl[i].w)); }
  y += uTide.y*2.8*tideF(phi)*exp(-pow((r-26.)/12.,2.));
  return y;
}
vec3 sheetPos(vec2 p){ float r=length(p); float phi=atan(p.x,-p.y); float s=1.+uTide.y*.5*tideF(phi); return vec3(p.x*s, sheetY(p,r,phi), p.y*s); }
`;
const planetFS = NOISE + /* glsl */`
  uniform vec3 uCol, uAtm, uLight, uImpDir, uImpCol; uniform float uAmp, uTime, uSeed, uImp, uHover, uDim;
  varying vec3 vN; varying vec3 vP; varying vec3 vW;
  void main(){
    vec3 p = normalize(vP);
    float t = uTime*(.015+.11*uAmp);
    float w = fbm(p*1.6 + vec3(uSeed, t, -t*.5));
    vec3 bp = vec3(p.x*1.1, p.y*(2.6+5.*uAmp) + w*(.35+1.6*uAmp), p.z*1.1);
    float n = fbm(bp*1.25 + vec3(t*.8, uSeed*.3, -t*.5));
    float h = .5+.5*n;
    float streak = pow(max(snoise(bp*vec3(1.,4.,1.)*1.3 + vec3(t*2.)),0.), 2.)*uAmp;
    vec3 deep = uCol*.16 + vec3(.010,.013,.022);
    vec3 col = mix(deep, uCol, smoothstep(.18,.92,h));
    col += uCol*streak*.9;
    vec3 N = normalize(vN); vec3 V = normalize(cameraPosition - vW);
    float lam = smoothstep(-.3, .95, dot(N, uLight));
    col *= .16 + 1.0*lam;
    float fr = pow(1.-max(dot(N,V),0.), 2.6);
    col += uAtm*fr*(.35+.65*lam)*.9;
    float imp = pow(max(dot(N,uImpDir),0.), 7.)*uImp;
    col += uImpCol*(imp*.85 + uImp*.1);
    col += vec3(.55,.8,1.)*fr*uHover*.25;
    gl_FragColor = vec4(col*uDim, 1.);
  }`;
const planetVS = `varying vec3 vN; varying vec3 vP; varying vec3 vW;
  void main(){ vP=position; vN=normalize(mat3(modelMatrix)*normal); vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`;
const atmoFS = /* glsl */`
  uniform vec3 uAtm, uLight; uniform float uK, uStr, uTime, uHover; varying vec3 vN; varying vec3 vW;
  void main(){
    vec3 N=normalize(vN); vec3 V=normalize(cameraPosition-vW);
    float mu=max(dot(N,V),0.); float b=sqrt(1.-mu*mu);
    float L = b>uK ? 2.*sqrt(max(1.-b*b,0.)) : sqrt(1.-b*b)-sqrt(max(uK*uK-b*b,0.));
    float Lm = 2.*sqrt(1.-uK*uK);
    float g = pow(clamp(L/Lm,0.,1.), 1.6);
    float lit = .45 + .55*smoothstep(-.4,.8,dot(N,uLight));
    float a = g*uStr*lit*(.92+.08*sin(uTime*1.3+b*9.));
    gl_FragColor = vec4(uAtm*a*(1.+uHover*.15), 1.);
  }`;
const atmoVS = `varying vec3 vN; varying vec3 vW; void main(){ vN=normalize(mat3(modelMatrix)*normal); vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`;

export function createGravityGL(canvas, opt = {}) {
  const RM = () => !!(opt.lowMotion && opt.lowMotion());
  const disposables = [];
  const keep = (x) => (disposables.push(x), x);

  /* ───────── 渲染器 / 相机 / 控制器 / 后处理 */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr);
  renderer.setClearColor(raw(0x020308), 1);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; /* 仅本实例：着色器输出直达屏幕（见文件头） */
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.5, 2000);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.rotateSpeed = 0.55; controls.zoomSpeed = 0.7;
  controls.enablePan = false; controls.minDistance = 26; controls.maxDistance = 190;
  controls.minPolarAngle = 18 * DEG; controls.maxPolarAngle = 84 * DEG;
  controls.target.set(0, -2.5, 0);
  camera.position.set(0, -2.5 + 96 * Math.sin(30 * DEG), 96 * Math.cos(30 * DEG));
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.62, 0.5, 0.72);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  let W = 1, H = 1;

  const U = { uTime: { value: 0 }, uPR: { value: dpr } };

  /* ───────── 引力井（时空网格） */
  const sheetU = {
    uPl: { value: Array.from({ length: MAXP }, () => new THREE.Vector4()) }, uNP: { value: 0 },
    uWell: { value: new THREE.Vector3(6.5, 9, 0) }, uTide: { value: new THREE.Vector2(0, 0) },
    uTime: U.uTime, uCy: { value: C.cy }, uGold: { value: C.gold }, uOrb: { value: new THREE.Vector2(18, 30) }, uSel: { value: new THREE.Vector3(0, 0, -1) },
  };
  {
    const NR = 150, NA = 320, pos = [], pol = [], idx = [];
    for (let i = 0; i <= NR; i++) {
      const r = 0.25 + 72 * Math.pow(i / NR, 1.35);
      for (let j = 0; j <= NA; j++) { const phi = (j / NA) * Math.PI * 2; pos.push(r * Math.sin(phi), 0, -r * Math.cos(phi)); pol.push(r, phi); }
    }
    for (let i = 0; i < NR; i++) for (let j = 0; j < NA; j++) { const a = i * (NA + 1) + j, b = a + NA + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    const g = keep(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aPolar', new THREE.Float32BufferAttribute(pol, 2)); g.setIndex(idx);
    const m = keep(new THREE.ShaderMaterial({
      uniforms: sheetU, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: SHEET_FN + /* glsl */`
        attribute vec2 aPolar; varying vec2 vPolar; varying float vY; varying float vTF; varying vec2 vP;
        void main(){ vec3 w = sheetPos(position.xz); vPolar=aPolar; vY=w.y; vTF=tideF(aPolar.y); vP=position.xz;
          gl_Position = projectionMatrix*viewMatrix*vec4(w,1.); }`,
      fragmentShader: /* glsl */`
        uniform vec3 uCy, uGold; uniform vec2 uTide; uniform vec2 uOrb; uniform float uTime; uniform vec3 uSel;
        varying vec2 vPolar; varying float vY; varying float vTF; varying vec2 vP;
        float gl1(float v, float w){ float fw=fwidth(v); float f=abs(fract(v-.5)-.5); return 1.-smoothstep(fw*.4, fw*(.4+w), f); }
        float at(float v, float c){ float fw=fwidth(v); return 1.-smoothstep(fw*.3, fw*1.6, abs(v-c)); }
        void main(){
          float r=vPolar.x, phi=vPolar.y;
          float fade = smoothstep(1.2, 5., r) * (1.-smoothstep(26., 56., r));
          float rings = gl1(r/3., .9);
          float spokes = gl1(phi/6.2831853*36., .8) * smoothstep(5., 12., r);
          float sect = gl1(phi/6.2831853*10., 1.1) * smoothstep(28., 40., r) * (1.-smoothstep(50., 58., r));
          float orb = at(r, uOrb.x)*.9 + at(r, uOrb.y)*.45;
          float deep = clamp(-vY*.085, 0., .7);
          float k = .5 + deep*1.1;
          float tide = vTF*uTide.y;
          vec3 col = mix(uCy, uGold, clamp(tide*1.25, 0., .92));
          float a = (rings*.16 + spokes*.07 + sect*.2 + orb*.5) * fade * k;
          a *= 1. + tide*.9;
          float sd = uSel.z > 0. ? exp(-dot(vP-uSel.xy, vP-uSel.xy)/(2.*uSel.z*uSel.z)) : 0.;
          a += (rings*.25+spokes*.2)*sd*fade; col = mix(col, vec3(.85,.95,1.), sd*.4);
          float fill = (.01 + deep*.05 + tide*.03) * fade;
          gl_FragColor = vec4(col*(1.+deep*.6), a + fill);
        }`,
    }));
    const sheet = new THREE.Mesh(g, m); sheet.renderOrder = 1; sheet.frustumCulled = false; scene.add(sheet);
  }
  const _sv = new THREE.Vector3();
  function sheetAt(x0, z0, out) {
    const r = Math.hypot(x0, z0), phi = Math.atan2(x0, -z0);
    const w = sheetU.uWell.value, t = sheetU.uTide.value;
    let y = -w.x / (1 + (r / w.y) ** 2);
    for (let i = 0; i < sheetU.uNP.value; i++) { const p = sheetU.uPl.value[i]; const dx = x0 - p.x, dz = z0 - p.y; y -= p.z * Math.exp(-(dx * dx + dz * dz) / (2 * p.w * p.w)); }
    const tf = Math.max(0, Math.cos(phi - t.x)) ** 2;
    y += t.y * 2.8 * tf * Math.exp(-(((r - 26) / 12) ** 2));
    const s = 1 + t.y * 0.5 * tf;
    return (out || new THREE.Vector3()).set(x0 * s, y, z0 * s);
  }

  /* ───────── 星空 */
  {
    const N = 2600, p = new Float32Array(N * 3), s = new Float32Array(N), c = new Float32Array(N * 3);
    let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < N; i++) {
      const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, r = 500 + rnd() * 300, q = Math.sqrt(1 - u * u);
      p.set([r * q * Math.cos(th), r * u, r * q * Math.sin(th)], i * 3);
      s[i] = Math.pow(rnd(), 4) * 2.4 + 0.5;
      const tint = rnd(); c.set(tint < 0.15 ? [1, 0.86, 0.72] : tint < 0.4 ? [0.72, 0.84, 1] : [0.86, 0.9, 1], i * 3);
    }
    const g = keep(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('aS', new THREE.BufferAttribute(s, 1)); g.setAttribute('aC', new THREE.BufferAttribute(c, 3));
    const m = keep(new THREE.ShaderMaterial({
      uniforms: { uTime: U.uTime, uPR: U.uPR }, transparent: true, depthWrite: false,
      vertexShader: `attribute float aS; attribute vec3 aC; varying vec3 vC; varying float vA; uniform float uTime; uniform float uPR;
        void main(){ vC=aC; vA=.25+.2*sin(uTime*.7+position.x*.13)*step(1.6,aS); gl_PointSize=aS*uPR; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);} `,
      fragmentShader: `varying vec3 vC; varying float vA; void main(){ float d=length(gl_PointCoord-.5); gl_FragColor=vec4(vC, vA*smoothstep(.5,.1,d)); }`,
    }));
    scene.add(new THREE.Points(g, m));
  }

  /* ───────── 情报微粒场（72h 新闻；装线后 setField 重建） */
  const fieldU = { uTime: U.uTime, uClock: { value: 72 }, uPR: U.uPR, uRed: { value: C.red }, uGreen: { value: C.green }, uSlate: { value: C.slate }, uDim: { value: 1 } };
  const fieldMat = keep(new THREE.ShaderMaterial({
    uniforms: fieldU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec4 aP; attribute float aT, aImp, aSent, aMac, aCap; uniform float uTime, uClock, uPR, uDim;
      uniform vec3 uRed, uGreen, uSlate; varying vec3 vC; varying float vA;
      void main(){
        float phi = aP.x + (aMac>.5 ? uTime*.006*(.4+aP.w) : sin(uTime*.05+aP.w*6.283)*.04);
        float y = aP.z + sin(uTime*.2+aP.w*20.)*.3;
        vec3 p = vec3(sin(phi)*aP.y, y, -cos(phi)*aP.y);
        vec4 mv = modelViewMatrix*vec4(p,1.);
        float vis = step(aT, uClock) * (1.-aCap);
        float age = clamp((uClock-aT)/72., 0., 1.);
        float fresh = exp(-(uClock-aT)*1.4) * vis;
        vC = aSent>5. ? uSlate : (abs(aSent)<.05 ? uSlate : (aSent>0. ? uRed : uGreen));
        float mix_ = aSent>5. ? 0. : clamp(abs(aSent)*1.4, 0., 1.); vC = mix(uSlate*1.25, vC, .15+.6*mix_);
        vA = vis * (.10 + aImp*.07) * mix(1., .45, age) * uDim + fresh*.7;
        gl_PointSize = (1.0 + aImp*.55 + fresh*4.) * uPR * (150. / -mv.z);
        gl_Position = projectionMatrix*mv;
      }`,
    fragmentShader: `varying vec3 vC; varying float vA; void main(){ float d=length(gl_PointCoord-.5); float a=smoothstep(.5,.0,d); gl_FragColor=vec4(vC*(1.+a*.6), vA*a); }`,
  }));
  let field = null, fieldP = new Float32Array(0), fieldMac = new Uint8Array(0), capAttr = null, nIndex = new Map(), NN = 0, T0 = 0;
  function setField(news, t0) {
    if (field) { scene.remove(field); field.geometry.dispose(); field = null; }
    NN = news.length; T0 = t0; nIndex = new Map(news.map((n, i) => [n.id, i]));
    fieldP = new Float32Array(NN * 4); fieldMac = new Uint8Array(NN);
    const t = new Float32Array(NN), imp = new Float32Array(NN), sent = new Float32Array(NN), mac = new Float32Array(NN);
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
    for (let i = 0; i < NN; i++) {
      const n = news[i]; const isMac = n.sec === '宏观' || SECT_ANG[n.sec] == null;
      let phi, r, y;
      if (isMac) { phi = rnd() * Math.PI * 2; r = 42 + Math.pow(rnd(), 0.8) * 56; y = -1.5 + rnd() * 13 + gauss() * 1.5; }
      else { phi = (SECT_ANG[n.sec] + gauss() * 8) * DEG; r = 37 + rnd() * 22; y = 0.5 + rnd() * 9; }
      fieldP.set([phi, r, y, rnd()], i * 4); fieldMac[i] = isMac ? 1 : 0;
      t[i] = (n.t - t0) / 3600e3; imp[i] = n.imp; sent[i] = n.sent == null ? 9 : n.sent; mac[i] = isMac ? 1 : 0;
    }
    const g = new THREE.BufferGeometry();
    capAttr = new THREE.BufferAttribute(new Float32Array(NN), 1); capAttr.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NN * 3), 3));
    g.setAttribute('aP', new THREE.BufferAttribute(fieldP, 4)); g.setAttribute('aT', new THREE.BufferAttribute(t, 1));
    g.setAttribute('aImp', new THREE.BufferAttribute(imp, 1)); g.setAttribute('aSent', new THREE.BufferAttribute(sent, 1));
    g.setAttribute('aMac', new THREE.BufferAttribute(mac, 1)); g.setAttribute('aCap', capAttr);
    field = new THREE.Points(g, fieldMat); field.frustumCulled = false; scene.add(field);
  }
  function fieldPos(i, out) {
    out = out || new THREE.Vector3();
    if (i == null || i < 0 || i >= NN) return out.set(0, 8, -40);
    const tt = U.uTime.value, b = i * 4, mac = fieldMac[i];
    const phi = fieldP[b] + (mac ? tt * 0.006 * (0.4 + fieldP[b + 3]) : Math.sin(tt * 0.05 + fieldP[b + 3] * 6.283) * 0.04);
    const y = fieldP[b + 2] + Math.sin(tt * 0.2 + fieldP[b + 3] * 20) * 0.3;
    return out.set(Math.sin(phi) * fieldP[b + 1], y, -Math.cos(phi) * fieldP[b + 1]);
  }
  function setCap(i, v) { if (capAttr && i != null && i >= 0 && i < NN) { capAttr.array[i] = v; capAttr.needsUpdate = true; } }
  function fillCap(v) { if (capAttr) { capAttr.array.fill(v); capAttr.needsUpdate = true; } }

  /* ───────── 核：你 */
  const coreU = { uTime: U.uTime, uPulse: { value: 0 } };
  const core = new THREE.Mesh(keep(new THREE.SphereGeometry(0.9, 48, 32)), keep(new THREE.ShaderMaterial({
    uniforms: coreU,
    vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vN=normalize(normalMatrix*normal); vec4 mv=modelViewMatrix*vec4(position,1.); vV=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `uniform float uTime, uPulse; varying vec3 vN; varying vec3 vV;
      void main(){ float f=pow(1.-max(dot(vN,vV),0.),2.5); vec3 c=vec3(.012,.016,.028)+vec3(.5,.85,1.)*f*(.9+.3*sin(uTime*1.4))+vec3(.5,.85,1.)*uPulse*.5; gl_FragColor=vec4(c,1.); }`,
  })));
  scene.add(core);
  function canvasTex(size, paint) { const cv = document.createElement('canvas'); cv.width = cv.height = size; paint(cv.getContext('2d')); return keep(new THREE.CanvasTexture(cv)); }
  const glowTex = canvasTex(128, (x) => { const g = x.createRadialGradient(64, 64, 0, 64, 64, 64); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.2, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, 128, 128); });
  const ringTex = canvasTex(256, (x) => { const g = x.createRadialGradient(128, 128, 90, 128, 128, 128); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.72, 'rgba(255,255,255,.9)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, 256, 256); });
  const coreHalo = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowTex, color: C.cy.clone(), transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending })));
  coreHalo.scale.setScalar(7); scene.add(coreHalo);

  /* ───────── 行星 */
  const planetGeo = keep(new THREE.SphereGeometry(1, 96, 64));
  const atmoGeo = keep(new THREE.SphereGeometry(1, 64, 40));
  const LIGHT = new THREE.Vector3(-0.55, 0.62, 0.55).normalize();
  function makePlanet(sat, seed) {
    const u = {
      uCol: { value: new THREE.Color() }, uAtm: { value: new THREE.Color() }, uLight: { value: LIGHT }, uImpDir: { value: new THREE.Vector3(0, 1, 0) },
      uImpCol: { value: new THREE.Color(1, 1, 1) }, uAmp: { value: 0 }, uTime: U.uTime, uSeed: { value: seed }, uImp: { value: 0 }, uHover: { value: 0 }, uDim: { value: sat ? 0.62 : 1 },
    };
    const mesh = new THREE.Mesh(planetGeo, new THREE.ShaderMaterial({ uniforms: u, vertexShader: planetVS, fragmentShader: planetFS }));
    mesh.renderOrder = 2;
    let atmo = null, au = null;
    if (!sat) {
      au = { uAtm: u.uAtm, uLight: { value: LIGHT }, uK: { value: 0.8 }, uStr: { value: 1 }, uTime: U.uTime, uHover: u.uHover };
      atmo = new THREE.Mesh(atmoGeo, new THREE.ShaderMaterial({ uniforms: au, vertexShader: atmoVS, fragmentShader: atmoFS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      atmo.renderOrder = 3;
    }
    return { mesh, atmo, u, au };
  }
  function addPlanet(o) { scene.add(o.mesh); if (o.atmo) scene.add(o.atmo); }
  function removePlanet(o) { scene.remove(o.mesh); o.mesh.material.dispose(); if (o.atmo) { scene.remove(o.atmo); o.atmo.material.dispose(); } }

  /* ───────── 吸积碎屑（已捕获情报绕行星运行） */
  const MAXD = 1600;
  const debrisU = { uTime: U.uTime, uC: { value: Array.from({ length: MAXP + MAXS }, () => new THREE.Vector4()) }, uPR: U.uPR };
  const dGeo = keep(new THREE.BufferGeometry());
  const dAttr = {
    aPl: new THREE.BufferAttribute(new Float32Array(MAXD), 1), aOrb: new THREE.BufferAttribute(new Float32Array(MAXD * 4), 4),
    aCol: new THREE.BufferAttribute(new Float32Array(MAXD * 3), 3), aVis: new THREE.BufferAttribute(new Float32Array(MAXD), 1), aSz: new THREE.BufferAttribute(new Float32Array(MAXD), 1),
  };
  dGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXD * 3), 3));
  for (const [k, a] of Object.entries(dAttr)) { a.setUsage(THREE.DynamicDrawUsage); dGeo.setAttribute(k, a); }
  dGeo.setDrawRange(0, 0);
  const debris = new THREE.Points(dGeo, keep(new THREE.ShaderMaterial({
    uniforms: debrisU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute float aPl, aVis, aSz; attribute vec4 aOrb; attribute vec3 aCol; uniform vec4 uC[${MAXP + MAXS}]; uniform float uTime, uPR; varying vec3 vC; varying float vA;
      void main(){
        vec4 c = uC[int(aPl)]; float R = c.w*aOrb.x; float a = aOrb.y + uTime*aOrb.z;
        vec3 p = vec3(cos(a)*R, 0., sin(a)*R);
        float ci=cos(aOrb.w), si=sin(aOrb.w); p = vec3(p.x, p.z*si, p.z*ci);
        float cr=cos(aOrb.y*3.1), sr=sin(aOrb.y*3.1); p = vec3(p.x*cr - p.z*sr, p.y, p.x*sr + p.z*cr);
        vec4 mv = modelViewMatrix*vec4(c.xyz+p,1.);
        vC=aCol; vA=aVis;
        gl_PointSize = aSz*uPR*(90./-mv.z)*aVis; gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: `varying vec3 vC; varying float vA; void main(){ float d=length(gl_PointCoord-.5); float a=smoothstep(.5,0.,d); gl_FragColor=vec4(vC*(1.+a), vA*a*.95); }`,
  })));
  debris.frustumCulled = false; debris.renderOrder = 4; scene.add(debris);
  /* items: [{pl, direct, col:Color, imp, sat, key}] → key→下标 */
  function setDebris(items, rnd) {
    const pl = dAttr.aPl.array, orb = dAttr.aOrb.array, col = dAttr.aCol.array, vis = dAttr.aVis.array, sz = dAttr.aSz.array;
    const idx = new Map(); let i = 0; const still = RM();
    for (const it of items) {
      if (i >= MAXD) break;
      pl[i] = it.pl;
      orb.set([it.direct ? 1.55 + rnd() * 0.9 : 2.2 + rnd() * 0.9, rnd() * 6.283, (0.12 + rnd() * 0.25) * (rnd() < 0.5 ? 1 : -1) * (still ? 0 : 1), (rnd() - 0.5) * 0.9 + 0.35], i * 4);
      col.set([it.col.r, it.col.g, it.col.b], i * 3);
      sz[i] = (it.direct ? 2.2 + it.imp * 0.8 : 1.5 + it.imp * 0.4) * (it.sat ? 0.7 : 1) * (it.weak ? 0.7 : 1);
      vis[i] = 1; idx.set(it.key, i); i++;
    }
    dGeo.setDrawRange(0, i);
    for (const a of Object.values(dAttr)) a.needsUpdate = true;
    return idx;
  }
  function debrisVis(i, v) { if (i == null) { dAttr.aVis.array.fill(v, 0, dGeo.drawRange.count); } else dAttr.aVis.array[i] = v; dAttr.aVis.needsUpdate = true; }
  function debrisCenter(i, p, R) { if (i < MAXP + MAXS) debrisU.uC.value[i].set(p.x, p.y, p.z, R); }

  /* ───────── 陨石（头 + 尾迹） */
  const TS = 18, GH = 7;
  const mHeadGeo = keep(new THREE.BufferGeometry()), mTrailGeo = keep(new THREE.BufferGeometry());
  const mh = { p: new Float32Array(MAXM * GH * 3), c: new Float32Array(MAXM * GH * 3), a: new Float32Array(MAXM * GH), s: new Float32Array(MAXM * GH) };
  const mt = { p: new Float32Array(MAXM * TS * 2 * 3), c: new Float32Array(MAXM * TS * 2 * 3), a: new Float32Array(MAXM * TS * 2) };
  mHeadGeo.setAttribute('position', new THREE.BufferAttribute(mh.p, 3)); mHeadGeo.setAttribute('aC', new THREE.BufferAttribute(mh.c, 3));
  mHeadGeo.setAttribute('aA', new THREE.BufferAttribute(mh.a, 1)); mHeadGeo.setAttribute('aS', new THREE.BufferAttribute(mh.s, 1));
  mTrailGeo.setAttribute('position', new THREE.BufferAttribute(mt.p, 3)); mTrailGeo.setAttribute('aC', new THREE.BufferAttribute(mt.c, 3)); mTrailGeo.setAttribute('aA', new THREE.BufferAttribute(mt.a, 1));
  const mHeads = new THREE.Points(mHeadGeo, keep(new THREE.ShaderMaterial({
    uniforms: { uPR: U.uPR }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 aC; attribute float aA, aS; uniform float uPR; varying vec3 vC; varying float vA; void main(){ vC=aC; vA=aA; vec4 mv=modelViewMatrix*vec4(position,1.); gl_PointSize=aS*uPR*(120./-mv.z); gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `varying vec3 vC; varying float vA; void main(){ float d=length(gl_PointCoord-.5); float core=smoothstep(.18,0.,d); float h=smoothstep(.5,0.,d); gl_FragColor=vec4(vC*h*1.5+vec3(1.)*core*2.5, vA*h); }`,
  })));
  const mTrails = new THREE.LineSegments(mTrailGeo, keep(new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 aC; attribute float aA; varying vec3 vC; varying float vA; void main(){ vC=aC; vA=aA; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec3 vC; varying float vA; void main(){ gl_FragColor=vec4(vC*2.2, vA); }`,
  })));
  for (const o of [mHeads, mTrails]) { o.frustumCulled = false; o.renderOrder = 5; scene.add(o); }
  const meteors = Array.from({ length: MAXM }, () => ({ on: false }));
  function bez(P, u, out) {
    const a = 1 - u; const [p0, p1, p2, p3] = P;
    return out.set(
      a * a * a * p0.x + 3 * a * a * u * p1.x + 3 * a * u * u * p2.x + u * u * u * p3.x,
      a * a * a * p0.y + 3 * a * a * u * p1.y + 3 * a * u * u * p2.y + u * u * u * p3.y,
      a * a * a * p0.z + 3 * a * a * u * p1.z + 3 * a * u * u * p2.z + u * u * u * p3.z);
  }
  function polyAt(pl, u, out) {
    const d = u * pl.len; let i = 1; while (i < pl.cum.length - 1 && pl.cum[i] < d) i++;
    const t = (d - pl.cum[i - 1]) / Math.max(1e-6, pl.cum[i] - pl.cum[i - 1]); return out.lerpVectors(pl.pts[i - 1], pl.pts[i], clamp(t, 0, 1));
  }
  /* 在飞超上限：不排队，直接落地（onLand 仍执行，账目不丢） */
  function launchMeteor(o) { const m = meteors.find((x) => !x.on); if (!m) { if (o.onLand) o.onLand(); return false; } Object.assign(m, { on: true, t: 0, poly: null, P: null }, o); return true; }
  function meteorsBusy() { return meteors.some((m) => m.on); }
  function clearMeteors() { for (const m of meteors) m.on = false; }
  const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _prev = new THREE.Vector3();
  function stepMeteors(dt) {
    for (let i = 0; i < MAXM; i++) {
      const m = meteors[i];
      if (!m.on) { for (let g = 0; g < GH; g++) mh.a[i * GH + g] = 0; for (let k = 0; k < TS * 2; k++) mt.a[i * TS * 2 + k] = 0; continue; }
      m.t += dt / m.dur;
      const u = clamp(m.t, 0, 1), pu = m.poly ? ease(u * 0.9 + 0.1 * u * u) : Math.pow(u, 1.55);
      const at = (x, o) => (m.poly ? polyAt(m.poly, x, o) : bez(m.P, x, o));
      const span = m.poly ? 0.16 : 0.26;
      for (let g = 0; g < GH; g++) {
        const x = Math.max(0, pu - (g / GH) * span * 0.55); at(x, _v); const j = i * GH + g;
        mh.p.set([_v.x, _v.y, _v.z], j * 3); mh.c.set([m.col.r, m.col.g, m.col.b], j * 3);
        mh.a[j] = Math.min(1, u * 6) * m.bright * (g ? 0.55 * (1 - g / GH) : 1); mh.s[j] = m.size * (g ? 0.75 * (1 - g / GH) + 0.2 : 1);
      }
      at(pu, _prev);
      for (let k = 1; k <= TS; k++) {
        const x = Math.max(0, pu - (k / TS) * span); at(x, _w);
        const o = (i * TS + (k - 1)) * 2;
        mt.p.set([_prev.x, _prev.y, _prev.z, _w.x, _w.y, _w.z], o * 3);
        const f = m.bright * Math.min(1, u * 5);
        mt.a[o] = Math.pow(1 - (k - 1) / TS, 1.6) * f; mt.a[o + 1] = Math.pow(1 - k / TS, 1.6) * f;
        mt.c.set([m.col.r, m.col.g, m.col.b, m.col.r, m.col.g, m.col.b], o * 3);
        _prev.copy(_w);
      }
      if (m.t >= 1) { m.on = false; if (m.onLand) m.onLand(); }
    }
    for (const g of [mHeadGeo, mTrailGeo]) for (const a of Object.values(g.attributes)) a.needsUpdate = true;
  }

  /* ───────── 冲击环 */
  const shocks = Array.from({ length: 16 }, () => {
    const s = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: ringTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 })));
    s.visible = false; s.renderOrder = 6; scene.add(s); return { s, t: 1, r: 1 };
  });
  function shock(pos, R, col) { const k = shocks.find((x) => x.t >= 1) || shocks[0]; k.t = 0; k.r = R; k.s.position.copy(pos); k.s.material.color.copy(col); k.s.visible = true; }
  function stepShocks(dt) { for (const k of shocks) { if (k.t >= 1) { k.s.visible = false; continue; } k.t += dt / 0.9; const e = ease(clamp(k.t, 0, 1)); k.s.scale.setScalar(k.r * (2.2 + 4.2 * e)); k.s.material.opacity = (1 - e) * 0.9; } }

  /* ───────── 传导光路（节点材质共享：原型 nodeMat.clone() 每条路径泄漏一份材质） */
  const nodeMat = keep(new THREE.ShaderMaterial({
    uniforms: { uPR: U.uPR }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 aC; attribute float aA; uniform float uPR; varying vec3 vC; varying float vA; void main(){ vC=aC; vA=aA; vec4 mv=modelViewMatrix*vec4(position,1.); gl_PointSize=7.*uPR*(90./-mv.z); gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `varying vec3 vC; varying float vA; void main(){ vec2 q=gl_PointCoord-.5; float d=max(abs(q.x+q.y),abs(q.x-q.y)); float a=smoothstep(.5,.3,d)-smoothstep(.26,.12,d)*.6; gl_FragColor=vec4(vC*1.8, vA*a); }`,
  }));
  const pathMat = (col) => new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uRev: { value: 0 }, uOp: { value: 0 }, uLen: { value: 1 }, uCol: { value: col } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute float aD; varying float vD; void main(){ vD=aD; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uTime, uRev, uOp, uLen; uniform vec3 uCol; varying float vD;
      void main(){ float f=vD/uLen; if(f>uRev) discard; float dash=smoothstep(.35,.5,fract(vD*.45-uTime*1.4))*(1.-smoothstep(.8,.95,fract(vD*.45-uTime*1.4)));
        float head = exp(-pow((f-uRev)*uLen*.35,2.))*step(uRev,.999);
        gl_FragColor=vec4(uCol*(.9+dash*.7+head*2.2), uOp*(.32+dash*.6+head)); }`,
  });
  const paths = [];
  /* hit: 传导命中；planet: {pos,R}；返回路径对象（pts / poly 供陨石沿路飞行） */
  function buildPath(hit, planet, o = {}) {
    const n = hit.n; const S = fieldPos(nIndex.get(n.id), new THREE.Vector3()), P = planet.pos.clone();
    { const rr = Math.hypot(S.x, S.z); if (rr > 40) { S.x *= 40 / rr; S.z *= 40 / rr; } S.y = Math.min(S.y, 7); }
    const nodes = n.ch.slice(0, hit.node + 1);
    const m = nodes.length, pts = [S];
    const dir = P.clone().sub(S); const perp = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const sd = (String(n.id).charCodeAt(0) % 2) ? 1 : -1;
    for (let j = 0; j < m; j++) {
      const f = (j + 1) / (m + 1.25);
      const q = S.clone().lerp(P, f).addScaledVector(perp, sd * (j % 2 ? -1 : 1) * (2.8 + 2.2 * Math.sin(f * Math.PI)));
      q.y += 3 + 5 * Math.sin(f * Math.PI); pts.push(q);
    }
    const last = pts[pts.length - 1]; const end = P.clone().add(last.clone().sub(P).normalize().multiplyScalar(planet.R * 1.02)); pts.push(end);
    const dense = [], dd = []; let acc = 0; const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
    for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], L = a.distanceTo(b), k = Math.max(2, Math.ceil(L / 0.5)); for (let s = 0; s < k; s++) { const t = s / k; dense.push(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t); dd.push(acc + L * t); } acc += L; }
    dense.push(end.x, end.y, end.z); dd.push(acc);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(dense, 3)); g.setAttribute('aD', new THREE.Float32BufferAttribute(dd, 1));
    const line = new THREE.Line(g, pathMat((o.col || C.cy).clone().multiplyScalar(hit.gen ? 0.6 : 1))); line.material.uniforms.uLen.value = acc; line.frustumCulled = false; line.renderOrder = 4;
    const np = [], nc = [], na = [];
    pts.slice(1, -1).forEach((p, j) => { np.push(p.x, p.y, p.z); const c = j === hit.node ? C.gold : C.cy; nc.push(c.r, c.g, c.b); na.push(1); });
    const ng = new THREE.BufferGeometry(); ng.setAttribute('position', new THREE.Float32BufferAttribute(np, 3)); ng.setAttribute('aC', new THREE.Float32BufferAttribute(nc, 3)); ng.setAttribute('aA', new THREE.Float32BufferAttribute(na, 1));
    const dots = new THREE.Points(ng, nodeMat); dots.frustumCulled = false; dots.renderOrder = 5;
    scene.add(line, dots);
    const p = { hit, planet, line, dots, pts, nodes, cum, len: acc, t: 0, rev: o.instant ? 1 : 0, op: 0, life: o.life ?? Infinity, labels: o.labels ?? true, sel: !!o.sel, persist: !!o.persist, poly: { pts, cum, len: acc } };
    paths.push(p);
    return p;
  }
  function killPath(p) { p.life = Math.min(p.life, p.t); p.dying = true; }
  function disposePath(p) { scene.remove(p.line, p.dots); p.line.geometry.dispose(); p.line.material.dispose(); p.dots.geometry.dispose(); }
  function stepPaths(dt, dimPersist) {
    for (let i = paths.length - 1; i >= 0; i--) {
      const p = paths[i]; p.t += dt;
      p.rev = Math.min(1, p.rev + dt / 1.1);
      const tgt = p.t > p.life ? 0 : (p.sel ? 1 : p.persist ? (dimPersist ? 0.22 : 0.7) : 0.85);
      p.op = lerp(p.op, tgt, 1 - Math.exp(-dt * (tgt > p.op ? 5 : 2.2)));
      p.line.material.uniforms.uRev.value = RM() ? 1 : p.rev; p.line.material.uniforms.uOp.value = p.op;
      const na = p.dots.geometry.attributes.aA; for (let j = 0; j < na.count; j++) na.array[j] = p.op * clamp((p.rev * (p.nodes.length + 1.25) - (j + 1)) * 2 + 1, 0, 1); na.needsUpdate = true;
      if (p.t > p.life && p.op < 0.01) { disposePath(p); paths.splice(i, 1); }
    }
  }
  function clearPaths(filter = () => true) { for (const p of paths) if (filter(p)) killPath(p); }
  function dropPaths() { for (const p of paths) disposePath(p); paths.length = 0; }

  /* ───────── 画幅 / 画质 / 投影 */
  function resize(w, h) {
    W = Math.max(1, w); H = Math.max(1, h);
    renderer.setPixelRatio(dpr); renderer.setSize(W, H, false);
    composer.setPixelRatio(dpr); composer.setSize(W, H);
    bloom.resolution.set(W / 2, H / 2);
    camera.aspect = W / H; camera.updateProjectionMatrix();
    U.uPR.value = dpr;
  }
  function setDpr(d) { d = Math.min(window.devicePixelRatio || 1, d); if (Math.abs(d - dpr) < 0.01) return false; dpr = d; resize(W, H); return true; }
  function setBloom(on) { bloom.enabled = !!on; }
  const _p = new THREE.Vector3(), _q = new THREE.Vector3();
  function project(v) { _p.copy(v).project(camera); return { x: (_p.x * 0.5 + 0.5) * W, y: (-_p.y * 0.5 + 0.5) * H, z: _p.z, vis: _p.z < 1 && _p.z > -1 }; }
  function pixelR(pos, R) { const a = project(pos); const b = project(_q.copy(pos).addScaledVector(camera.up, R)); return Math.hypot(a.x - b.x, a.y - b.y); }
  function render() { composer.render(); }
  function dispose() {
    dropPaths();
    scene.traverse((o) => { if (o.material && !disposables.includes(o.material) && o.material !== nodeMat) o.material.dispose(); });
    for (const d of disposables) d.dispose && d.dispose();
    if (field) field.geometry.dispose();
    controls.dispose(); composer.dispose && composer.dispose();
    renderer.dispose(); try { renderer.forceContextLoss(); } catch (e) {}
  }

  return {
    renderer, scene, camera, controls, U, sheetU, fieldU, coreU, core, coreHalo, C,
    get W() { return W; }, get H() { return H; }, get dpr() { return dpr; }, get NN() { return NN; }, get T0() { return T0; }, nIndexOf: (id) => nIndex.get(id),
    sheetAt, setField, fieldPos, setCap, fillCap, makePlanet, addPlanet, removePlanet,
    setDebris, debrisVis, debrisCenter, launchMeteor, meteorsBusy, clearMeteors, stepMeteors, shock, stepShocks,
    paths, buildPath, killPath, stepPaths, clearPaths, dropPaths,
    resize, setDpr, setBloom, project, pixelR, render, dispose,
  };
}
