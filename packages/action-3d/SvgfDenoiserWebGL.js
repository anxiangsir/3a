// Classical Real-Time Ray-Tracing Denoiser: `SvgfDenoiser` (Schied et al., HPG 2017, doi:10.1145/3105762.3105770)
// Raw WebGL2 (`#version 300 es` + MRT):
//   - Pass 1: Motion-vector temporal reprojection + 1st/2nd luminance moment `(mu1, mu2)` accumulation + history length
//   - Pass 2: 3x3 spatial bilateral moment fallback for disoccluded pixels (`historyLength < 4`)
//   - Passes 3..7: 5-Level À-Trous Edge-Stopping Wavelet Filter (`step = 1, 2, 4, 8, 16`) guided by depth, normal & variance.
import * as THREE from "three";

const SVGF_VERT = /* glsl */ `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = 0.5 * p + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const TEMPORAL_MOMENTS_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uNoisyColor;    // current 1-spp noisy radiance
uniform sampler2D uNormalDepth;   // rgb = world/view normal, a = linear depth (>0 valid, <=0 background)
uniform sampler2D uPrevNormalDepth;
uniform sampler2D uVelocity;      // rg = UV motion vector (curUv - prevUv)
uniform sampler2D uHistColorVar;  // rgb = integrated color, a = variance
uniform sampler2D uHistMoments;   // r = mu1, g = mu2, b = historyLength, a = 1
uniform ivec2 uRes;
uniform float uAlphaColor;        // min blend factor (~0.08)
uniform float uAlphaMoments;      // min moment blend (~0.20)
uniform int uFirstFrame;

layout(location = 0) out vec4 outColorVar;
layout(location = 1) out vec4 outMoments;

float luminance(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  ivec2 ip = clamp(ivec2(gl_FragCoord.xy), ivec2(0), uRes - 1);
  vec3 cNew = texelFetch(uNoisyColor, ip, 0).rgb;
  vec4 ndCur = texelFetch(uNormalDepth, ip, 0);
  float lum = luminance(cNew);

  if (ndCur.w <= 0.0 || uFirstFrame == 1) {
    outColorVar = vec4(cNew, lum * lum * 0.25);
    outMoments = vec4(lum, lum * lum, 1.0, 1.0);
    return;
  }

  vec2 vel = texelFetch(uVelocity, ip, 0).xy;
  vec2 prevUv = vUv - vel;
  ivec2 prevIp = ivec2(floor(prevUv * vec2(uRes)));

  bool valid = prevUv.x >= 0.0 && prevUv.x <= 1.0 && prevUv.y >= 0.0 && prevUv.y <= 1.0;
  vec3 prevCol = vec3(0.0);
  vec3 prevMom = vec3(0.0);

  if (valid) {
    prevIp = clamp(prevIp, ivec2(0), uRes - 1);
    vec4 ndPrev = texelFetch(uPrevNormalDepth, prevIp, 0);
    float depthRelErr = abs(ndCur.w - ndPrev.w) / max(0.05, ndCur.w);
    float normalDot = dot(normalize(ndCur.xyz), normalize(ndPrev.xyz));
    if (ndPrev.w <= 0.0 || depthRelErr > 0.10 || normalDot < 0.85) {
      valid = false;
    } else {
      prevCol = texelFetch(uHistColorVar, prevIp, 0).rgb;
      prevMom = texelFetch(uHistMoments, prevIp, 0).xyz;
    }
  }

  if (!valid) {
    outColorVar = vec4(cNew, max(0.01, lum * lum * 0.5));
    outMoments = vec4(lum, lum * lum, 1.0, 1.0);
    return;
  }

  float histLen = min(32.0, prevMom.z + 1.0);
  float aCol = max(uAlphaColor, 1.0 / histLen);
  float aMom = max(uAlphaMoments, 1.0 / histLen);

  vec3 integrated = mix(prevCol, cNew, aCol);
  float mu1 = mix(prevMom.x, lum, aMom);
  float mu2 = mix(prevMom.y, lum * lum, aMom);
  float variance = max(0.0, mu2 - mu1 * mu1);

  outColorVar = vec4(integrated, variance);
  outMoments = vec4(mu1, mu2, histLen, 1.0);
}
`;

const SPATIAL_VARIANCE_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uColorVar;
uniform sampler2D uMoments;
uniform sampler2D uNormalDepth;
uniform ivec2 uRes;
out vec4 outColorVar;

void main() {
  ivec2 ip = clamp(ivec2(gl_FragCoord.xy), ivec2(0), uRes - 1);
  vec4 cv = texelFetch(uColorVar, ip, 0);
  vec4 mom = texelFetch(uMoments, ip, 0);
  vec4 nd = texelFetch(uNormalDepth, ip, 0);

  // Enough temporal history (>= 4 frames) -> trust temporal variance directly
  if (nd.w <= 0.0 || mom.z >= 4.0) {
    outColorVar = cv;
    return;
  }

  float sumW = 0.0;
  vec2 sumMom = vec2(0.0);
  vec3 sumCol = vec3(0.0);
  vec3 nC = normalize(nd.xyz);

  for (int dy = -2; dy <= 2; dy++) {
    for (int dx = -2; dx <= 2; dx++) {
      ivec2 q = clamp(ip + ivec2(dx, dy), ivec2(0), uRes - 1);
      vec4 ndQ = texelFetch(uNormalDepth, q, 0);
      if (ndQ.w <= 0.0) continue;
      float wZ = exp(-abs(nd.w - ndQ.w) / max(0.05, 0.1 * nd.w));
      float wN = pow(max(0.0, dot(nC, normalize(ndQ.xyz))), 64.0);
      float w = wZ * wN;
      sumMom += texelFetch(uMoments, q, 0).xy * w;
      sumCol += texelFetch(uColorVar, q, 0).rgb * w;
      sumW += w;
    }
  }

  if (sumW > 1e-4) {
    vec2 m = sumMom / sumW;
    float varSpatial = max(0.0, m.y - m.x * m.x) * (4.0 / max(1.0, mom.z));
    outColorVar = vec4(sumCol / sumW, varSpatial);
  } else {
    outColorVar = cv;
  }
}
`;

const ATROUS_WAVELET_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uColorVar;
uniform sampler2D uNormalDepth;
uniform ivec2 uRes;
uniform int uStepWidth;
uniform float uPhiColor;
uniform float uPhiDepth;

out vec4 outColorVar;

const float KERNEL_1D[5] = float[5](1.0 / 16.0, 1.0 / 4.0, 3.0 / 8.0, 1.0 / 4.0, 1.0 / 16.0);

float luminance(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float smoothedVariance3x3(ivec2 ip) {
  const float G3[3] = float[3](0.25, 0.5, 0.25);
  float s = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 q = clamp(ip + ivec2(x, y), ivec2(0), uRes - 1);
      s += G3[x + 1] * G3[y + 1] * texelFetch(uColorVar, q, 0).w;
    }
  }
  return max(0.0, s);
}

void main() {
  ivec2 ip = clamp(ivec2(gl_FragCoord.xy), ivec2(0), uRes - 1);
  vec4 centerCV = texelFetch(uColorVar, ip, 0);
  vec4 ndC = texelFetch(uNormalDepth, ip, 0);
  if (ndC.w <= 0.0) {
    outColorVar = centerCV;
    return;
  }

  vec3 nC = normalize(ndC.xyz);
  float zC = ndC.w;
  float dzdx = abs(texelFetch(uNormalDepth, min(ip + ivec2(1, 0), uRes - 1), 0).w - zC);
  float dzdy = abs(texelFetch(uNormalDepth, min(ip + ivec2(0, 1), uRes - 1), 0).w - zC);
  vec2 gradZ = vec2(max(1e-4, dzdx), max(1e-4, dzdy));

  float lumC = luminance(centerCV.rgb);
  float sigmaL = uPhiColor * sqrt(smoothedVariance3x3(ip) + 1e-6);

  vec3 sumColor = vec3(0.0);
  float sumVar = 0.0;
  float sumW = 0.0;

  for (int ky = -2; ky <= 2; ky++) {
    for (int kx = -2; kx <= 2; kx++) {
      ivec2 offset = ivec2(kx, ky) * uStepWidth;
      ivec2 q = ip + offset;
      if (q.x < 0 || q.x >= uRes.x || q.y < 0 || q.y >= uRes.y) continue;

      vec4 qCV = texelFetch(uColorVar, q, 0);
      vec4 ndQ = texelFetch(uNormalDepth, q, 0);
      if (ndQ.w <= 0.0) continue;

      float h = KERNEL_1D[kx + 2] * KERNEL_1D[ky + 2];
      if (kx == 0 && ky == 0) {
        sumColor += h * qCV.rgb;
        sumVar += h * h * qCV.w;
        sumW += h;
        continue;
      }

      float depthDenom = uPhiDepth * dot(gradZ, abs(vec2(offset))) + 1e-4;
      float wZ = exp(-abs(zC - ndQ.w) / depthDenom);
      float wN = pow(max(0.0, dot(nC, normalize(ndQ.xyz))), 128.0);
      float wL = exp(-abs(lumC - luminance(qCV.rgb)) / max(1e-4, sigmaL));

      float w = h * clamp(wZ * wN * wL, 0.0, 1.0);
      sumColor += w * qCV.rgb;
      sumVar += w * w * qCV.w;
      sumW += w;
    }
  }

  float invW = 1.0 / max(1e-6, sumW);
  outColorVar = vec4(sumColor * invW, sumVar * invW * invW);
}
`;

function compileSvgfProg(gl, vsSrc, fsSrc) {
  const mk = (t, s) => {
    const sh = gl.createShader(t);
    gl.shaderSource(sh, s);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  };
  const vs = mk(gl.VERTEX_SHADER, vsSrc);
  const fs = mk(gl.FRAGMENT_SHADER, fsSrc);
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

function makeFloatTex2D(gl, w, h) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
  return t;
}

export class SvgfDenoiser {
  constructor(renderer, {
    width = 128,
    height = 128,
    waveletIterations = 5,
    alphaColor = 0.08,
    alphaMoments = 0.20,
    phiColor = 4.0,
    phiDepth = 1.2,
  } = {}) {
    this.renderer = renderer;
    const gl = renderer?.getContext?.();
    this.gl = gl;
    this.supported = !!(gl && gl.getExtension("EXT_color_buffer_float"));
    this.hasFloatLinear = !!(gl && gl.getExtension("OES_texture_float_linear"));
    this.width = width;
    this.height = height;
    this.waveletIterations = Math.max(1, Math.min(5, waveletIterations));
    this.alphaColor = alphaColor;
    this.alphaMoments = alphaMoments;
    this.phiColor = phiColor;
    this.phiDepth = phiDepth;
    this.frameCount = 0;
    this.histIdx = 0;

    this.outputTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.FloatType,
      minFilter: this.hasFloatLinear ? THREE.LinearFilter : THREE.NearestFilter,
      magFilter: this.hasFloatLinear ? THREE.LinearFilter : THREE.NearestFilter,
      depthBuffer: false,
    });
    if (!this.supported) return;

    this.history = [0, 1].map(() => {
      const texColorVar = makeFloatTex2D(gl, width, height);
      const texMoments = makeFloatTex2D(gl, width, height);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texColorVar, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texMoments, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      return { texColorVar, texMoments, fbo };
    });

    const mkSingle = () => {
      const tex = makeFloatTex2D(gl, width, height);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fbo };
    };
    this.spatialFbo = mkSingle();
    this.pingPong = [mkSingle(), mkSingle()];
    this.zeroVelTex = makeFloatTex2D(gl, width, height);

    if (renderer.initRenderTarget) renderer.initRenderTarget(this.outputTarget);
    else { renderer.setRenderTarget(this.outputTarget); renderer.setRenderTarget(null); }
    this.outFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.outFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, renderer.properties.get(this.outputTarget.texture).__webglTexture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.vao = gl.createVertexArray();
    this.progTemporal = compileSvgfProg(gl, SVGF_VERT, TEMPORAL_MOMENTS_FRAG);
    this.progSpatial = compileSvgfProg(gl, SVGF_VERT, SPATIAL_VARIANCE_FRAG);
    this.progAtrous = compileSvgfProg(gl, SVGF_VERT, ATROUS_WAVELET_FRAG);
  }

  resetHistory() {
    this.frameCount = 0;
  }

  denoise({
    noisyColorTex,
    normalDepthTex,
    prevNormalDepthTex = null,
    velocityTex = null,
  }) {
    if (!this.supported) return null;
    const gl = this.gl;
    const r = this.renderer;
    const W = this.width, H = this.height;

    const unwrap = (tex) => {
      if (!tex) return null;
      if (tex.type === THREE.FloatType && !this.hasFloatLinear) {
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
      }
      r.initTexture(tex);
      return r.properties.get(tex).__webglTexture || null;
    };
    const glNoisy = unwrap(noisyColorTex);
    const glND = unwrap(normalDepthTex);
    const glPrevND = unwrap(prevNormalDepthTex) || glND;
    const glVel = unwrap(velocityTex) || this.zeroVelTex;

    r.resetState();
    gl.viewport(0, 0, W, H);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);

    // 1. Temporal Reprojection + Moment Update
    const prevHist = this.history[this.histIdx];
    const nextHist = this.history[1 - this.histIdx];
    gl.bindFramebuffer(gl.FRAMEBUFFER, nextHist.fbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.useProgram(this.progTemporal);

    const bindTex = (prog, name, unit, handle) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, handle);
      gl.uniform1i(gl.getUniformLocation(prog, name), unit);
    };
    bindTex(this.progTemporal, "uNoisyColor", 0, glNoisy);
    bindTex(this.progTemporal, "uNormalDepth", 1, glND);
    bindTex(this.progTemporal, "uPrevNormalDepth", 2, glPrevND);
    bindTex(this.progTemporal, "uVelocity", 3, glVel);
    bindTex(this.progTemporal, "uHistColorVar", 4, prevHist.texColorVar);
    bindTex(this.progTemporal, "uHistMoments", 5, prevHist.texMoments);
    gl.uniform2i(gl.getUniformLocation(this.progTemporal, "uRes"), W, H);
    gl.uniform1f(gl.getUniformLocation(this.progTemporal, "uAlphaColor"), this.alphaColor);
    gl.uniform1f(gl.getUniformLocation(this.progTemporal, "uAlphaMoments"), this.alphaMoments);
    gl.uniform1i(gl.getUniformLocation(this.progTemporal, "uFirstFrame"), this.frameCount === 0 ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.histIdx = 1 - this.histIdx;
    this.frameCount++;

    // 2. Spatial Moment Fallback
    const activeHist = this.history[this.histIdx];
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.spatialFbo.fbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.useProgram(this.progSpatial);
    bindTex(this.progSpatial, "uColorVar", 0, activeHist.texColorVar);
    bindTex(this.progSpatial, "uMoments", 1, activeHist.texMoments);
    bindTex(this.progSpatial, "uNormalDepth", 2, glND);
    gl.uniform2i(gl.getUniformLocation(this.progSpatial, "uRes"), W, H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3. 5-Level À-Trous Edge-Stopping Wavelet Pyramid (`step = 1, 2, 4, 8, 16`)
    // Per SVGF (Schied 2017 Sec. 4.2): feed level-1 filtered output back into temporal history for cleaner convergence!
    gl.useProgram(this.progAtrous);
    gl.uniform2i(gl.getUniformLocation(this.progAtrous, "uRes"), W, H);
    gl.uniform1f(gl.getUniformLocation(this.progAtrous, "uPhiColor"), this.phiColor);
    gl.uniform1f(gl.getUniformLocation(this.progAtrous, "uPhiDepth"), this.phiDepth);
    bindTex(this.progAtrous, "uNormalDepth", 1, glND);

    let curTex = this.spatialFbo.tex;
    for (let level = 0; level < this.waveletIterations; level++) {
      const isLast = level === this.waveletIterations - 1;
      const dstFbo = isLast ? this.outFbo : this.pingPong[level & 1].fbo;
      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
      bindTex(this.progAtrous, "uColorVar", 0, curTex);
      gl.uniform1i(gl.getUniformLocation(this.progAtrous, "uStepWidth"), 1 << level);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (!isLast) {
        curTex = this.pingPong[level & 1].tex;
        if (level === 0) {
          // Copy level-0 output into `activeHist.texColorVar` as clean history feedback
          gl.bindTexture(gl.TEXTURE_2D, activeHist.texColorVar);
          gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, W, H);
        }
      }
    }

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    r.resetState();
    return this.outputTarget.texture;
  }

  readPixelsFloat() {
    if (!this.supported) return new Float32Array(this.width * this.height * 4);
    const gl = this.gl;
    const out = new Float32Array(this.width * this.height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.outFbo);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    for (const h of this.history) {
      gl.deleteFramebuffer(h.fbo);
      gl.deleteTexture(h.texColorVar);
      gl.deleteTexture(h.texMoments);
    }
    for (const p of [this.spatialFbo, ...this.pingPong]) {
      gl.deleteFramebuffer(p.fbo);
      gl.deleteTexture(p.tex);
    }
    gl.deleteTexture(this.zeroVelTex);
    gl.deleteFramebuffer(this.outFbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.progTemporal);
    gl.deleteProgram(this.progSpatial);
    gl.deleteProgram(this.progAtrous);
    this.outputTarget.dispose();
    this.supported = false;
  }
}
