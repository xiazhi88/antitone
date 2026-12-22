/* ================= 市场气象 · WebGL2 Stable Fluids（移植自 prototypes/weather/fluid.js，无依赖） =================
   advect（半拉格朗日）/ curl / vorticity confinement / divergence / Jacobi pressure / gradient subtract
   纹理：RGBA16F（首选）→ RGBA32F+linear → RGBA8 编码回退（有符号场以 0.5 为零点）
   速度单位 = 「屏高 / 秒」，与模拟分辨率解耦；投影采用 h 无关形式（div/p/grad 的 h 因子互相抵消）
   主程序增补：dispose()（删纹理/程序 + WEBGL_lose_context）——气象不可见一段时间后彻底释放 GPU。 */

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
uniform vec2 uTexel;
out vec2 vUv; out vec2 vL; out vec2 vR; out vec2 vT; out vec2 vB;
void main(){
  vUv = aPos*.5+.5;
  vL = vUv - vec2(uTexel.x,0.); vR = vUv + vec2(uTexel.x,0.);
  vT = vUv + vec2(0.,uTexel.y); vB = vUv - vec2(0.,uTexel.y);
  gl_Position = vec4(aPos,0.,1.);
}`;

const HDR = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUv; in vec2 vL; in vec2 vR; in vec2 vT; in vec2 vB;
out vec4 o;
uniform vec4 uRg;            // 编码量程：x=输入0 y=输入1 z=输出（0=浮点直存；>0 有符号；<0 无符号）
vec4 D(vec4 c,float r){ if(r==0.) return c; if(r>0.) return (c*2.-1.)*r; return c*(-r); }
vec4 E(vec4 v,float r){ if(r==0.) return v; if(r>0.) return clamp(v/r*.5+.5,0.,1.); return clamp(v/(-r),0.,1.); }
float lum(vec3 c){ return dot(c,vec3(.2126,.7152,.0722)); }
`;

const FS = {
  copy: `uniform sampler2D uT; uniform float uV;
    void main(){ o = E(D(texture(uT,vUv),uRg.x)*uV, uRg.z); }`,

  splat: `uniform sampler2D uT; uniform int uN; uniform vec4 uP[32]; uniform vec4 uC[32]; uniform float uAsp;
    void main(){
      vec4 b = D(texture(uT,vUv),uRg.x);
      for(int i=0;i<32;i++){ if(i>=uN) break;
        vec2 d = (vUv-uP[i].xy)*vec2(uAsp,1.);
        b.rgb += uC[i].rgb*exp(-dot(d,d)*uP[i].z);
      }
      o = E(b,uRg.z);
    }`,

  advect: `uniform sampler2D uVel; uniform sampler2D uSrc; uniform float uDt; uniform float uDiss; uniform float uAsp;
    uniform float uKeep; uniform float uFloor; uniform vec4 uReg[3]; uniform float uAnchor;
    void main(){
      vec2 v = D(texture(uVel,vUv),uRg.x).xy;
      vec2 c = vUv - uDt*v*vec2(1./uAsp,1.);
      vec4 r = D(texture(uSrc,c),uRg.y);
      float diss = uDiss*(1. - uKeep*(1.-smoothstep(0.,.5,vUv.y)));
      // 锚定：离开三个气团的染料更快消散，保证空间布局稳定
      float md = 9.;
      for(int i=0;i<3;i++){ md = min(md, length((vUv-uReg[i].xy)*vec2(uAsp,1.))/uReg[i].z); }
      diss *= 1. + uAnchor*smoothstep(1.,1.9,md)*(1.-uKeep*.7*(1.-smoothstep(0.,.35,vUv.y)));
      r /= 1. + diss*uDt;
      r = sign(r)*max(abs(r)-uFloor*uDt,0.);
      if(any(isnan(r)) || any(isinf(r))) r = vec4(0.);
      o = E(r,uRg.z);
    }`,

  curl: `uniform sampler2D uVel;
    void main(){
      float L = D(texture(uVel,vL),uRg.x).y, R = D(texture(uVel,vR),uRg.x).y;
      float T = D(texture(uVel,vT),uRg.x).x, B = D(texture(uVel,vB),uRg.x).x;
      o = E(vec4(.5*((R-L)-(T-B)),0.,0.,1.),uRg.z);
    }`,

  vort: `uniform sampler2D uVel; uniform sampler2D uCurl; uniform float uAmt; uniform float uDt;
    void main(){
      float L = D(texture(uCurl,vL),uRg.y).x, R = D(texture(uCurl,vR),uRg.y).x;
      float T = D(texture(uCurl,vT),uRg.y).x, B = D(texture(uCurl,vB),uRg.y).x;
      float C = D(texture(uCurl,vUv),uRg.y).x;
      vec2 f = .5*vec2(abs(T)-abs(B), abs(R)-abs(L));
      f /= length(f)+1e-4;
      f *= uAmt*C*vec2(1.,-1.);
      vec2 v = D(texture(uVel,vUv),uRg.x).xy + f*uDt;
      o = E(vec4(clamp(v,-2.,2.),0.,1.),uRg.z);
    }`,

  // 环境力：浮力/下沉（宽度）、气团环流、低频大气漂移
  force: `uniform sampler2D uVel; uniform sampler2D uDye; uniform float uDt; uniform float uBuoy; uniform float uAmb;
    uniform float uTime; uniform float uAsp; uniform vec4 uReg[3];
    void main(){
      vec2 v = D(texture(uVel,vUv),uRg.x).xy;
      float den = lum(D(texture(uDye,vUv),uRg.y).rgb);
      vec2 f = vec2(0., uBuoy*sqrt(clamp(den,0.,1.6)));
      vec2 q = vUv*vec2(uAsp,1.); float t = uTime;
      f += uAmb*vec2(sin(q.y*3.1+t*.13)+.6*sin(q.y*5.7-q.x*2.3+t*.21),
                     cos(q.x*2.9-t*.11)+.6*cos(q.x*6.1+q.y*1.7-t*.17));
      for(int i=0;i<3;i++){
        vec2 d = q - uReg[i].xy*vec2(uAsp,1.); float r = length(d); float Rr = uReg[i].z;
        f += vec2(-d.y,d.x)/(r+.04)*exp(-r*r/(Rr*Rr))*uReg[i].w;
      }
      v += f*uDt;
      if(any(isnan(v)) || any(isinf(v))) v = vec2(0.);
      o = E(vec4(clamp(v,-2.,2.),0.,1.),uRg.z);
    }`,

  div: `uniform sampler2D uVel;
    void main(){
      vec2 C = D(texture(uVel,vUv),uRg.x).xy;
      float L = D(texture(uVel,vL),uRg.x).x, R = D(texture(uVel,vR),uRg.x).x;
      float T = D(texture(uVel,vT),uRg.x).y, B = D(texture(uVel,vB),uRg.x).y;
      if(vL.x<0.) L=-C.x; if(vR.x>1.) R=-C.x; if(vT.y>1.) T=-C.y; if(vB.y<0.) B=-C.y;
      o = E(vec4(.5*(R-L+T-B),0.,0.,1.),uRg.z);
    }`,

  pres: `uniform sampler2D uP; uniform sampler2D uDiv;
    void main(){
      float L = D(texture(uP,vL),uRg.x).x, R = D(texture(uP,vR),uRg.x).x;
      float T = D(texture(uP,vT),uRg.x).x, B = D(texture(uP,vB),uRg.x).x;
      float dv = D(texture(uDiv,vUv),uRg.y).x;
      o = E(vec4((L+R+B+T-dv)*.25,0.,0.,1.),uRg.z);
    }`,

  grad: `uniform sampler2D uP; uniform sampler2D uVel;
    void main(){
      float L = D(texture(uP,vL),uRg.x).x, R = D(texture(uP,vR),uRg.x).x;
      float T = D(texture(uP,vT),uRg.x).x, B = D(texture(uP,vB),uRg.x).x;
      vec2 v = D(texture(uVel,vUv),uRg.y).xy - .5*vec2(R-L,T-B);
      o = E(vec4(v,0.,1.),uRg.z);
    }`,

  prefilter: `uniform sampler2D uT; uniform float uTh; uniform float uKnee;
    void main(){
      vec3 c = D(texture(uT,vUv),uRg.x).rgb;
      float br = max(c.r,max(c.g,c.b));
      float rq = clamp(br-uTh+uKnee,0.,2.*uKnee); rq = rq*rq/(4.*uKnee+1e-4);
      c *= max(rq,br-uTh)/max(br,1e-4);
      o = E(vec4(c,1.),uRg.z);
    }`,

  blur: `uniform sampler2D uT;
    void main(){
      vec2 d = (vR-vUv)*1.;
      vec2 e = (vT-vUv)*1.;
      vec4 c = D(texture(uT,vUv-d-e),uRg.x)+D(texture(uT,vUv+d-e),uRg.x)+D(texture(uT,vUv-d+e),uRg.x)+D(texture(uT,vUv+d+e),uRg.x);
      o = E(c*.25,uRg.z);
    }`,

  display: `uniform sampler2D uDye; uniform sampler2D uBloom; uniform vec2 uDT;
    uniform float uAsp; uniform float uTime; uniform float uTemp; uniform float uFlash; uniform vec2 uFlashP; uniform vec3 uFlashC;
    uniform vec4 uReg[3]; uniform vec3 uRegC[3]; uniform float uExpo; uniform float uBloomI; uniform float uSink; uniform float uIso;
    vec3 aces(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
    float h12(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*.1031); p3 += dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
    void main(){
      vec3 dye = max(D(texture(uDye,vUv),uRg.x).rgb,0.);
      if(any(isnan(dye))) dye = vec3(0.);
      float lL = lum(D(texture(uDye,vUv-vec2(uDT.x,0.)),uRg.x).rgb), lR = lum(D(texture(uDye,vUv+vec2(uDT.x,0.)),uRg.x).rgb);
      float lT = lum(D(texture(uDye,vUv+vec2(0.,uDT.y)),uRg.x).rgb), lB = lum(D(texture(uDye,vUv-vec2(0.,uDT.y)),uRg.x).rgb);
      vec3 n = normalize(vec3(lR-lL, lT-lB, .35));
      float shade = clamp(dot(n, normalize(vec3(-.35,.55,1.)))*1.05, .82, 1.08);
      vec2 p = (vUv-.5)*vec2(uAsp,1.);
      // 深空底：极暗的垂直梯度（上方略带大气蓝，下方更沉）
      vec3 bg = mix(vec3(.0035,.0045,.0085), vec3(.010,.014,.026), smoothstep(-.2,1.1,vUv.y));
      bg *= 1. - uSink*.45*smoothstep(.2,1.,vUv.y);
      for(int i=0;i<3;i++){
        vec2 d = (vUv-uReg[i].xy)*vec2(uAsp,1.); float r2 = dot(d,d)/(uReg[i].z*uReg[i].z);
        bg += uRegC[i]*exp(-r2*1.3)*(.014+.05*uReg[i].w);
      }
      float den = lum(dye);
      // 稀薄处压暗、浓处保留：让丝缕发光而不是一层灰雾
      float thin = den/(den+.05);
      vec3 col = bg*exp(-den*1.1) + dye*shade*mix(.25,1.,thin);
      // 等压线：极细、极淡，只在有气团处可见
      float lv = log2(1.+den*6.)*3.2;
      float iso = 1.-smoothstep(0.,fwidth(lv)*1.1+1e-4,abs(fract(lv)-.5));
      col += vec3(.55,.75,1.)*clamp(iso,0.,1.)*uIso*smoothstep(.02,.25,den)*(1.-smoothstep(1.2,2.5,den));
      col += D(texture(uBloom,vUv),uRg.y).rgb*uBloomI;
      vec2 fd = (vUv-uFlashP)*vec2(uAsp,1.);
      float fl = exp(-dot(fd,fd)*7.);
      col += uFlashC*uFlash*(.01 + .06*fl + fl*min(den,1.5)*1.1 + .35*exp(-dot(fd,fd)*60.));
      // 宽度下沉：上层大气变重变暗，染料向下淤积
      col *= 1. - uSink*.55*smoothstep(.35,1.,vUv.y);
      // 全局色温（情绪指数）：冷蓝 ↔ 暖金
      vec3 wb = uTemp<0. ? mix(vec3(1.), vec3(.84,.95,1.16), -uTemp) : mix(vec3(1.), vec3(1.14,1.01,.82), uTemp);
      col *= wb;
      col = aces(col*uExpo);
      float vg = smoothstep(1.35,.28,length(p*vec2(.78,1.)));
      col *= mix(.55,1.,vg);
      col = pow(col, vec3(1./2.2));
      col += (h12(gl_FragCoord.xy+fract(uTime*7.1)*391.)-.5)*.022;
      o = vec4(col,1.);
    }`,
};

export function createFluid(canvas, opt = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: opt.power || 'default' });
  if (!gl) throw new Error('WebGL2 不可用');
  gl.getExtension('EXT_color_buffer_float');
  gl.getExtension('EXT_color_buffer_half_float');
  const fLin = gl.getExtension('OES_texture_float_linear');

  function rtOK(ifmt, fmt, type) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, 4, 4, 0, fmt, type, null);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(f); gl.deleteTexture(t);
    return ok;
  }
  let F;
  if (!opt.force8 && rtOK(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT)) F = { i: gl.RGBA16F, t: gl.HALF_FLOAT, enc: false, name: 'RGBA16F' };
  else if (!opt.force8 && fLin && rtOK(gl.RGBA32F, gl.RGBA, gl.FLOAT)) F = { i: gl.RGBA32F, t: gl.FLOAT, enc: false, name: 'RGBA32F' };
  else F = { i: gl.RGBA8, t: gl.UNSIGNED_BYTE, enc: true, name: 'RGBA8·编码回退' };
  // 编码量程（仅 RGBA8 回退时生效）
  const RG = F.enc ? { vel: 1.6, prs: 1.0, div: .5, crl: .5, dye: -3.5, blm: -3 } : { vel: 0, prs: 0, div: 0, crl: 0, dye: 0, blm: 0 };

  // ---------- 程序 ----------
  function sh(type, src) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src);
    return s;
  }
  const vs = sh(gl.VERTEX_SHADER, VS);
  const shaders = [vs];
  const P = {};
  for (const k in FS) {
    const p = gl.createProgram();
    const fs = sh(gl.FRAGMENT_SHADER, HDR + FS[k]); shaders.push(fs);
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const inf = gl.getActiveUniform(p, i); u[inf.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, inf.name); }
    P[k] = { p, u };
  }
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  let cur = null;
  function use(k) { cur = P[k]; gl.useProgram(cur.p); return cur.u; }
  function tex(name, unit, fb) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, fb.tex); gl.uniform1i(cur.u[name], unit); }
  function rg(a, b, c) { gl.uniform4f(cur.u.uRg, a, b, c, 0); }
  function texel(fb) { gl.uniform2f(cur.u.uTexel, 1 / fb.w, 1 / fb.h); }
  function blit(fb) {
    if (fb) { gl.bindFramebuffer(gl.FRAMEBUFFER, fb.fbo); gl.viewport(0, 0, fb.w, fb.h); }
    else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight); }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // ---------- FBO ----------
  function fbo(w, h, range) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, F.i, w, h, 0, gl.RGBA, F.t, null);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.viewport(0, 0, w, h);
    const z = range > 0 ? .5 : 0; gl.clearColor(z, z, z, z); gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex: t, fbo: f, w, h, range };
  }
  function dbl(w, h, range) {
    const o = { read: fbo(w, h, range), write: fbo(w, h, range), w, h, range,
      swap() { const t = this.read; this.read = this.write; this.write = t; } };
    return o;
  }
  function kill(f) { gl.deleteFramebuffer(f.fbo); gl.deleteTexture(f.tex); }
  function resample(old, w, h) {
    const n = dbl(w, h, old.range);
    if (old) {
      use('copy'); texel(n.read); tex('uT', 0, old.read); gl.uniform1f(cur.u.uV, 1); rg(old.range, 0, old.range);
      blit(n.read); kill(old.read); kill(old.write);
    }
    return n;
  }

  let S = null; // {vel, dye, prs, div, crl, bloom[], simW, simH, dyeW, dyeH}
  function size(simH, dyeH, asp) {
    const sw = Math.max(16, Math.round(simH * asp)), dw = Math.max(16, Math.round(dyeH * asp));
    if (S && S.simH === simH && S.simW === sw && S.dyeH === dyeH && S.dyeW === dw) return;
    const N = { simW: sw, simH, dyeW: dw, dyeH };
    if (!S) {
      N.vel = dbl(sw, simH, RG.vel); N.dye = dbl(dw, dyeH, RG.dye);
    } else {
      N.vel = (S.vel.w === sw && S.vel.h === simH) ? S.vel : resample(S.vel, sw, simH);
      N.dye = (S.dye.w === dw && S.dye.h === dyeH) ? S.dye : resample(S.dye, dw, dyeH);
      if (S.prs) { kill(S.prs.read); kill(S.prs.write); kill(S.div); kill(S.crl); S.bloom.forEach(kill); }
    }
    N.prs = dbl(sw, simH, RG.prs); N.div = fbo(sw, simH, RG.div); N.crl = fbo(sw, simH, RG.crl);
    N.bloom = [];
    let bw = dw >> 1, bh = dyeH >> 1;
    for (let i = 0; i < 5 && bh >= 8; i++) { N.bloom.push(fbo(bw, bh, RG.blm)); bw >>= 1; bh >>= 1; }
    S = N;
  }

  // ---------- splat ----------
  const PA = new Float32Array(128), CA = new Float32Array(128);
  function splat(which, list, asp) {
    if (!list.length) return;
    const tgt = which === 'dye' ? S.dye : S.vel;
    for (let s = 0; s < list.length; s += 32) {
      const n = Math.min(32, list.length - s);
      for (let i = 0; i < n; i++) {
        const q = list[s + i];
        PA[i * 4] = q.x; PA[i * 4 + 1] = q.y; PA[i * 4 + 2] = 1 / (q.r * q.r); PA[i * 4 + 3] = 0;
        CA[i * 4] = q.c[0]; CA[i * 4 + 1] = q.c[1]; CA[i * 4 + 2] = q.c[2] || 0; CA[i * 4 + 3] = 0;
      }
      use('splat'); texel(tgt.write); tex('uT', 0, tgt.read); rg(tgt.range, 0, tgt.range);
      gl.uniform1i(cur.u.uN, n); gl.uniform4fv(cur.u.uP, PA); gl.uniform4fv(cur.u.uC, CA); gl.uniform1f(cur.u.uAsp, asp);
      blit(tgt.write); tgt.swap();
    }
  }

  // ---------- 一步 ----------
  function step(dt, p) {
    gl.disable(gl.BLEND);
    const asp = S.simW / S.simH;
    use('curl'); texel(S.crl); tex('uVel', 0, S.vel.read); rg(RG.vel, 0, RG.crl); blit(S.crl);
    use('vort'); texel(S.vel.write); tex('uVel', 0, S.vel.read); tex('uCurl', 1, S.crl); rg(RG.vel, RG.crl, RG.vel);
    gl.uniform1f(cur.u.uAmt, p.curl * S.simH / 128); gl.uniform1f(cur.u.uDt, dt);
    blit(S.vel.write); S.vel.swap();
    use('force'); texel(S.vel.write); tex('uVel', 0, S.vel.read); tex('uDye', 1, S.dye.read); rg(RG.vel, RG.dye, RG.vel);
    gl.uniform1f(cur.u.uDt, dt); gl.uniform1f(cur.u.uBuoy, p.buoy); gl.uniform1f(cur.u.uAmb, p.amb);
    gl.uniform1f(cur.u.uTime, p.time); gl.uniform1f(cur.u.uAsp, asp); gl.uniform4fv(cur.u.uReg, p.reg);
    blit(S.vel.write); S.vel.swap();
    use('div'); texel(S.div); tex('uVel', 0, S.vel.read); rg(RG.vel, 0, RG.div); blit(S.div);
    use('copy'); texel(S.prs.write); tex('uT', 0, S.prs.read); gl.uniform1f(cur.u.uV, .8); rg(RG.prs, 0, RG.prs);
    blit(S.prs.write); S.prs.swap();
    use('pres'); texel(S.prs.write); tex('uDiv', 1, S.div); rg(RG.prs, RG.div, RG.prs);
    for (let i = 0; i < p.iters; i++) { tex('uP', 0, S.prs.read); blit(S.prs.write); S.prs.swap(); }
    use('grad'); texel(S.vel.write); tex('uP', 0, S.prs.read); tex('uVel', 1, S.vel.read); rg(RG.prs, RG.vel, RG.vel);
    blit(S.vel.write); S.vel.swap();
    use('advect'); texel(S.vel.write); tex('uVel', 0, S.vel.read); tex('uSrc', 1, S.vel.read); rg(RG.vel, RG.vel, RG.vel);
    gl.uniform1f(cur.u.uDt, dt); gl.uniform1f(cur.u.uDiss, p.velDiss); gl.uniform1f(cur.u.uAsp, asp);
    gl.uniform1f(cur.u.uKeep, 0); gl.uniform1f(cur.u.uFloor, F.enc ? .01 : 0);
    gl.uniform4fv(cur.u.uReg, p.reg); gl.uniform1f(cur.u.uAnchor, 0);
    blit(S.vel.write); S.vel.swap();
    texel(S.dye.write); tex('uVel', 0, S.vel.read); tex('uSrc', 1, S.dye.read); rg(RG.vel, RG.dye, RG.dye);
    gl.uniform1f(cur.u.uDiss, p.dyeDiss); gl.uniform1f(cur.u.uKeep, p.keep); gl.uniform1f(cur.u.uFloor, F.enc ? .03 : 0);
    gl.uniform1f(cur.u.uAnchor, p.anchor);
    blit(S.dye.write); S.dye.swap();
  }

  function render(p) {
    // bloom
    const B = S.bloom;
    use('prefilter'); texel(B[0]); tex('uT', 0, S.dye.read); rg(RG.dye, 0, RG.blm);
    gl.uniform1f(cur.u.uTh, p.bloomTh); gl.uniform1f(cur.u.uKnee, .35); blit(B[0]);
    use('blur');
    for (let i = 1; i < B.length; i++) { texel(B[i - 1]); tex('uT', 0, B[i - 1]); rg(RG.blm, 0, RG.blm); blit(B[i]); }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = B.length - 2; i >= 0; i--) { texel(B[i + 1]); tex('uT', 0, B[i + 1]); rg(RG.blm, 0, RG.blm); blit(B[i]); }
    gl.disable(gl.BLEND);
    // 合成
    const u = use('display'); texel(S.dye.read);
    tex('uDye', 0, S.dye.read); tex('uBloom', 1, B[0]); rg(RG.dye, RG.blm, 0);
    gl.uniform2f(u.uDT, 1 / S.dyeW, 1 / S.dyeH);
    gl.uniform1f(u.uAsp, gl.drawingBufferWidth / gl.drawingBufferHeight);
    gl.uniform1f(u.uTime, p.time); gl.uniform1f(u.uTemp, p.temp); gl.uniform1f(u.uFlash, p.flash);
    gl.uniform2f(u.uFlashP, p.flashP[0], p.flashP[1]); gl.uniform3fv(u.uFlashC, p.flashC);
    gl.uniform4fv(u.uReg, p.reg); gl.uniform3fv(u.uRegC, p.regC); gl.uniform1f(u.uExpo, p.expo);
    gl.uniform1f(u.uBloomI, p.bloomI); gl.uniform1f(u.uSink, p.sink); gl.uniform1f(u.uIso, p.iso);
    blit(null);
  }

  function fade(k) {
    for (const f of [S.dye, S.vel]) {
      use('copy'); texel(f.write); tex('uT', 0, f.read); gl.uniform1f(cur.u.uV, k); rg(f.range, 0, f.range);
      blit(f.write); f.swap();
    }
  }

  function clear() {
    if (!S) return;
    for (const f of [S.dye, S.vel, S.prs]) for (const b of [f.read, f.write]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, b.fbo); gl.viewport(0, 0, b.w, b.h);
      const z = b.range > 0 ? .5 : 0; gl.clearColor(z, z, z, z); gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  let dead = false;
  function dispose() {
    if (dead) return; dead = true;
    try {
      if (S) { for (const f of [S.vel, S.dye, S.prs]) { kill(f.read); kill(f.write); } kill(S.div); kill(S.crl); S.bloom.forEach(kill); S = null; }
      for (const k in P) gl.deleteProgram(P[k].p);
      shaders.forEach((x) => gl.deleteShader(x));
      gl.deleteBuffer(vb); gl.deleteVertexArray(vao);
      const lc = gl.getExtension('WEBGL_lose_context'); if (lc) lc.loseContext();
    } catch (e) {}
  }
  return { gl, format: F.name, size, splat, step, render, fade, clear, dispose, get lost() { return dead || gl.isContextLost(); },
    get dims() { return S && { simW: S.simW, simH: S.simH, dyeW: S.dyeW, dyeH: S.dyeH }; } };
}
