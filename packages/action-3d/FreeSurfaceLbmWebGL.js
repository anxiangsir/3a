// BF6 + F5 · Raw WebGL2 MRT Free-Surface Lattice Boltzmann Solver (`FreeSurfaceLbm2D`)
// Pure kinetic-theory D2Q9 + Volume-of-Fluid free-surface simulation (`#version 300 es` + 3-attachment RGBA32F MRT):
//   - MRT0 (`texA`): [f0(0,0), f1(+1,0), f2(0,+1), f3(-1,0)]
//   - MRT1 (`texB`): [f4(0,-1), f5(+1,+1), f6(-1,+1), f7(-1,-1)]
//   - MRT2 (`texC`): [f8(+1,-1), mass m, fill eps, flag (0=GAS, 1=INTERFACE, 2=LIQUID)]
import * as THREE from "three";

const LBM_VERT = /* glsl */ `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = 0.5 * p + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

// Pass 1: Pull-streaming + Free-Surface Gas Anti-Bounce-Back + Laplace Surface Tension + BGK Collision + VOF Mass Exchange
const LBM_STEP_FRAG = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform sampler2D uTexC;
uniform ivec2 uRes;
uniform float uOmega;          // 1 / tau (~ 1.75)
uniform vec2 uGravity;         // lattice gravity (~ (0, -0.00045))
uniform float uSurfaceTension; // Laplace curvature capillary sigma

layout(location = 0) out vec4 outA;
layout(location = 1) out vec4 outB;
layout(location = 2) out vec4 outC;

const ivec2 E[9] = ivec2[9](
  ivec2(0, 0),
  ivec2(1, 0), ivec2(0, 1), ivec2(-1, 0), ivec2(0, -1),
  ivec2(1, 1), ivec2(-1, 1), ivec2(-1, -1), ivec2(1, -1)
);
const int OPP[9] = int[9](0, 3, 4, 1, 2, 7, 8, 5, 6);
const float W[9] = float[9](
  4.0 / 9.0,
  1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0
);

float feq(int i, float rho, vec2 u) {
  vec2 ei = vec2(E[i]);
  float eu = dot(ei, u);
  float u2 = dot(u, u);
  return W[i] * rho * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
}

bool inDomain(ivec2 p) {
  return p.x >= 1 && p.x < uRes.x - 1 && p.y >= 1 && p.y < uRes.y - 1;
}

void fetchAll(ivec2 p, out float f[9], out vec3 state) {
  ivec2 cp = clamp(p, ivec2(0), uRes - 1);
  vec4 a = texelFetch(uTexA, cp, 0);
  vec4 b = texelFetch(uTexB, cp, 0);
  vec4 c = texelFetch(uTexC, cp, 0);
  f[0] = a.x; f[1] = a.y; f[2] = a.z; f[3] = a.w;
  f[4] = b.x; f[5] = b.y; f[6] = b.z; f[7] = b.w;
  f[8] = c.x;
  state = c.yzw; // (mass, eps, flag)
}

float fillAt(ivec2 p) {
  if (!inDomain(p)) return 1.0;
  return texelFetch(uTexC, p, 0).z;
}

float estimateCurvature(ivec2 p) {
  float gx = 0.5 * (fillAt(p + ivec2(1, 0)) - fillAt(p - ivec2(1, 0)));
  float gy = 0.5 * (fillAt(p + ivec2(0, 1)) - fillAt(p - ivec2(0, 1)));
  float gLen = length(vec2(gx, gy));
  if (gLen < 1e-4) return 0.0;
  float lap = fillAt(p + ivec2(1, 0)) + fillAt(p - ivec2(1, 0)) +
              fillAt(p + ivec2(0, 1)) + fillAt(p - ivec2(0, 1)) - 4.0 * fillAt(p);
  return clamp(-lap / max(0.15, gLen), -0.5, 0.5);
}

void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  float fLocal[9];
  vec3 stLocal;
  fetchAll(ip, fLocal, stLocal);

  // Solid domain border
  if (!inDomain(ip)) {
    outA = vec4(W[0], W[1], W[2], W[3]);
    outB = vec4(W[4], W[5], W[6], W[7]);
    outC = vec4(W[8], 0.0, 0.0, 0.0);
    return;
  }

  int flag = int(floor(stLocal.z + 0.5));
  if (flag == 0) {
    // Pure GAS cell: check if adjacent to any LIQUID cell (promote to INTERFACE if needed in pass 2)
    outA = vec4(W[0], W[1], W[2], W[3]);
    outB = vec4(W[4], W[5], W[6], W[7]);
    outC = vec4(W[8], 0.0, 0.0, 0.0);
    return;
  }

  // Local macroscopic velocity before streaming (for free-surface gas BC)
  float rhoOld = 0.0;
  vec2 uOld = vec2(0.0);
  for (int i = 0; i < 9; i++) {
    rhoOld += fLocal[i];
    uOld += vec2(E[i]) * fLocal[i];
  }
  rhoOld = max(0.25, rhoOld);
  uOld = clamp(uOld / rhoOld, vec2(-0.22), vec2(0.22));

  float curv = flag == 1 ? estimateCurvature(ip) : 0.0;
  float rhoGas = 1.0 - uSurfaceTension * curv;

  // Pull-stream f_i from ip - e_i + VOF mass flux
  float fStream[9];
  fStream[0] = fLocal[0];
  float newMass = stLocal.x;

  for (int i = 1; i < 9; i++) {
    ivec2 nb = ip - E[i]; // upstream neighbor sending direction i into ip!
    int opp = OPP[i];
    if (!inDomain(nb)) {
      // No-slip bounce-back off solid tank walls!
      fStream[i] = fLocal[opp];
      continue;
    }

    float fNb[9];
    vec3 stNb;
    fetchAll(nb, fNb, stNb);
    int nbFlag = int(floor(stNb.z + 0.5));

    if (nbFlag == 0) {
      // Neighbor is GAS: reconstruct missing incoming distribution via free-surface pressure anti-bounce-back!
      fStream[i] = feq(i, rhoGas, uOld) + feq(opp, rhoGas, uOld) - fLocal[opp];
    } else {
      fStream[i] = fNb[i];
      // Exact symmetric VOF mass exchange dm_i = (f_incoming - f_outgoing) * avgFill
      float dm = fNb[i] - fLocal[opp];
      if (flag == 2 && nbFlag == 2) {
        newMass += dm;
      } else {
        float avgEps = 0.5 * (stLocal.y + stNb.y);
        newMass += dm * avgEps;
      }
    }
  }

  // Macroscopic density & velocity + Guo/BGK body force
  float rho = 0.0;
  vec2 mom = vec2(0.0);
  for (int i = 0; i < 9; i++) {
    rho += fStream[i];
    mom += vec2(E[i]) * fStream[i];
  }
  rho = clamp(rho, 0.35, 2.2);
  vec2 u = clamp((mom + 0.5 * rho * uGravity) / rho, vec2(-0.22), vec2(0.22));

  // BGK Collision + Gravity Source
  float fOut[9];
  for (int i = 0; i < 9; i++) {
    vec2 ei = vec2(E[i]);
    float forceTerm = W[i] * (1.0 - 0.5 * uOmega) * (
      3.0 * dot(ei - u, uGravity) + 9.0 * dot(ei, u) * dot(ei, uGravity)
    ) * rho;
    fOut[i] = fStream[i] * (1.0 - uOmega) + uOmega * feq(i, rho, u) + forceTerm;
  }

  float eps = clamp(newMass / rho, 0.0, 1.0);
  outA = vec4(fOut[0], fOut[1], fOut[2], fOut[3]);
  outB = vec4(fOut[4], fOut[5], fOut[6], fOut[7]);
  outC = vec4(fOut[8], max(0.0, newMass), eps, float(flag));
}
`;

// Pass 2: Topological State Transitions (INTERFACE <-> LIQUID / GAS) preserving Wet-Dry Interface Continuity
const LBM_STATE_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform sampler2D uTexC;
uniform ivec2 uRes;

layout(location = 0) out vec4 outA;
layout(location = 1) out vec4 outB;
layout(location = 2) out vec4 outC;

const ivec2 E[9] = ivec2[9](
  ivec2(0, 0),
  ivec2(1, 0), ivec2(0, 1), ivec2(-1, 0), ivec2(0, -1),
  ivec2(1, 1), ivec2(-1, 1), ivec2(-1, -1), ivec2(1, -1)
);
const float W[9] = float[9](
  4.0 / 9.0,
  1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0, 1.0 / 9.0,
  1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0, 1.0 / 36.0
);

bool inDomain(ivec2 p) {
  return p.x >= 1 && p.x < uRes.x - 1 && p.y >= 1 && p.y < uRes.y - 1;
}

void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 a = texelFetch(uTexA, ip, 0);
  vec4 b = texelFetch(uTexB, ip, 0);
  vec4 c = texelFetch(uTexC, ip, 0);
  if (!inDomain(ip)) {
    outA = a; outB = b; outC = c;
    return;
  }

  int flag = int(floor(c.w + 0.5));
  float mass = c.y;
  float rho = a.x + a.y + a.z + a.w + b.x + b.y + b.z + b.w + c.x;
  rho = max(0.5, rho);

  bool touchesGas = false;
  bool touchesFilled = false;
  bool touchesEmptied = false;
  vec2 avgVel = vec2(0.0);
  float liqCount = 0.0;

  for (int i = 1; i < 9; i++) {
    ivec2 nb = ip + E[i];
    if (!inDomain(nb)) continue;
    vec4 nc = texelFetch(uTexC, nb, 0);
    int nf = int(floor(nc.w + 0.5));
    if (nf == 0) touchesGas = true;
    if (nf == 1 && nc.y > 1.002 * rho) touchesFilled = true;
    if (nf == 1 && nc.y < -0.002) touchesEmptied = true;
    if (nf >= 1) {
      vec4 na = texelFetch(uTexA, nb, 0);
      vec4 nb4 = texelFetch(uTexB, nb, 0);
      vec2 m = vec2(na.y - na.w + nb4.y - nb4.z - nb4.w + nc.x,
                    na.z - nb4.x + nb4.y + nb4.z - nb4.w - nc.x);
      avgVel += m;
      liqCount += 1.0;
    }
  }

  int newFlag = flag;
  if (flag == 1) {
    if (mass > 1.002 * rho && !touchesGas) {
      newFlag = 2; // Filled -> LIQUID
      mass = rho;
    } else if (mass < -0.002) {
      newFlag = 0; // Emptied -> GAS
      mass = 0.0;
    }
  } else if (flag == 0 && touchesFilled) {
    // Capture newly wet gas neighbor as INTERFACE initialized at local equilibrium!
    newFlag = 1;
    vec2 u = liqCount > 0.0 ? clamp(avgVel / max(1.0, liqCount), vec2(-0.15), vec2(0.15)) : vec2(0.0);
    float u2 = dot(u, u);
    float fInit[9];
    for (int i = 0; i < 9; i++) {
      float eu = dot(vec2(E[i]), u);
      fInit[i] = W[i] * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
    }
    a = vec4(fInit[0], fInit[1], fInit[2], fInit[3]);
    b = vec4(fInit[4], fInit[5], fInit[6], fInit[7]);
    c.x = fInit[8];
    mass = 0.05;
  } else if (flag == 2 && (touchesGas || touchesEmptied)) {
    newFlag = 1; // Expose liquid cell next to gas as INTERFACE
  }

  float eps = newFlag == 0 ? 0.0 : (newFlag == 2 ? 1.0 : clamp(mass / rho, 0.0, 1.0));
  outA = a;
  outB = b;
  outC = vec4(c.x, max(0.0, mass), eps, float(newFlag));
}
`;

const LBM_SHADE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform sampler2D uTexC;
uniform ivec2 uRes;
out vec4 fragColor;
void main() {
  ivec2 ip = clamp(ivec2(vUv * vec2(uRes)), ivec2(0), uRes - 1);
  vec4 a = texelFetch(uTexA, ip, 0);
  vec4 b = texelFetch(uTexB, ip, 0);
  vec4 c = texelFetch(uTexC, ip, 0);
  float eps = c.z;
  float speed = length(vec2(a.y - a.w, a.z - b.x));
  vec3 bg = vec3(0.03, 0.045, 0.075);
  vec3 water = mix(vec3(0.04, 0.34, 0.62), vec3(0.85, 0.96, 1.0), clamp(speed * 6.5, 0.0, 1.0));
  vec3 col = mix(bg, water, smoothstep(0.05, 0.65, eps));
  fragColor = vec4(col, 1.0);
}
`;

function compileLbmProg(gl, vsSrc, fsSrc) {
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

function makeNearestFloatTex(gl, w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
  return tex;
}

export class FreeSurfaceLbm2D {
  constructor(renderer, {
    width = 128,
    height = 96,
    omega = 1.78,
    gravity = [0, -0.00042],
    surfaceTension = 0.015,
  } = {}) {
    this.renderer = renderer;
    const gl = renderer?.getContext?.();
    this.gl = gl;
    this.supported = !!(gl && gl.getExtension("EXT_color_buffer_float"));
    this.width = width;
    this.height = height;
    this.omega = omega;
    this.gravity = gravity;
    this.surfaceTension = surfaceTension;

    this.displayTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });
    this.texture = this.displayTarget.texture;
    if (!this.supported) return;

    this.state = [0, 1].map(() => {
      const texA = makeNearestFloatTex(gl, width, height);
      const texB = makeNearestFloatTex(gl, width, height);
      const texC = makeNearestFloatTex(gl, width, height);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texA, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texB, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, texC, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);

      const readFboC = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, readFboC);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texC, 0);
      return { texA, texB, texC, fbo, readFboC };
    });

    if (renderer.initRenderTarget) renderer.initRenderTarget(this.displayTarget);
    else { renderer.setRenderTarget(this.displayTarget); renderer.setRenderTarget(null); }
    this.dispFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.dispFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, renderer.properties.get(this.displayTarget.texture).__webglTexture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.vao = gl.createVertexArray();
    this.progStep = compileLbmProg(gl, LBM_VERT, LBM_STEP_FRAG);
    this.progState = compileLbmProg(gl, LBM_VERT, LBM_STATE_FRAG);
    this.progShade = compileLbmProg(gl, LBM_VERT, LBM_SHADE_FRAG);
    this.cur = 0;
    this._readBuf = new Float32Array(width * height * 4);
    this.initDamBreak();
  }

  initDamBreak({
    x0 = 0.04,
    x1 = 0.38,
    y0 = 0.03,
    y1 = 0.68,
    dropCenter = [0.72, 0.62],
    dropRadius = 0.11,
  } = {}) {
    if (!this.supported) return;
    const gl = this.gl;
    const W = this.width, H = this.height;
    const weights = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
    const fill = new Float32Array(W * H);

    for (let y = 1; y < H - 1; y++) {
      const v = (y + 0.5) / H;
      for (let x = 1; x < W - 1; x++) {
        const u = (x + 0.5) / W;
        const inDam = u >= x0 && u <= x1 && v >= y0 && v <= y1;
        const inPool = v <= 0.16;
        const inDrop = dropCenter && Math.hypot(u - dropCenter[0], v - dropCenter[1]) <= dropRadius;
        if (inDam || inPool || inDrop) fill[y * W + x] = 1.0;
      }
    }

    const bufA = new Float32Array(W * H * 4);
    const bufB = new Float32Array(W * H * 4);
    const bufC = new Float32Array(W * H * 4);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = y * W + x;
        const o = idx * 4;
        bufA[o] = weights[0]; bufA[o + 1] = weights[1]; bufA[o + 2] = weights[2]; bufA[o + 3] = weights[3];
        bufB[o] = weights[4]; bufB[o + 1] = weights[5]; bufB[o + 2] = weights[6]; bufB[o + 3] = weights[7];
        bufC[o] = weights[8];

        if (fill[idx] > 0.5) {
          // Check if adjacent to gas -> INTERFACE (1), otherwise LIQUID (2)
          let adjGas = false;
          for (let dy = -1; dy <= 1 && !adjGas; dy++) {
            for (let dx = -1; dx <= 1 && !adjGas; dx++) {
              const nx = x + dx, ny = y + dy;
              if (nx >= 1 && nx < W - 1 && ny >= 1 && ny < H - 1 && fill[ny * W + nx] < 0.5) {
                adjGas = true;
              }
            }
          }
          bufC[o + 1] = adjGas ? 0.55 : 1.0;
          bufC[o + 2] = adjGas ? 0.55 : 1.0;
          bufC[o + 3] = adjGas ? 1.0 : 2.0;
        }
      }
    }

    for (const s of this.state) {
      gl.bindTexture(gl.TEXTURE_2D, s.texA);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, bufA);
      gl.bindTexture(gl.TEXTURE_2D, s.texB);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, bufB);
      gl.bindTexture(gl.TEXTURE_2D, s.texC);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, bufC);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  step(substeps = 4) {
    if (!this.supported) return this;
    const gl = this.gl;
    const W = this.width, H = this.height;
    this.renderer.resetState();
    gl.viewport(0, 0, W, H);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);

    for (let s = 0; s < substeps; s++) {
      // Pass 1: Stream + Collide + Mass Exchange
      {
        const src = this.state[this.cur];
        const dst = this.state[1 - this.cur];
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
        gl.useProgram(this.progStep);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.texA);
        gl.uniform1i(gl.getUniformLocation(this.progStep, "uTexA"), 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, src.texB);
        gl.uniform1i(gl.getUniformLocation(this.progStep, "uTexB"), 1);
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, src.texC);
        gl.uniform1i(gl.getUniformLocation(this.progStep, "uTexC"), 2);
        gl.uniform2i(gl.getUniformLocation(this.progStep, "uRes"), W, H);
        gl.uniform1f(gl.getUniformLocation(this.progStep, "uOmega"), this.omega);
        gl.uniform2f(gl.getUniformLocation(this.progStep, "uGravity"), this.gravity[0], this.gravity[1]);
        gl.uniform1f(gl.getUniformLocation(this.progStep, "uSurfaceTension"), this.surfaceTension);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this.cur = 1 - this.cur;
      }

      // Pass 2: Interface Flag Transitions
      {
        const src = this.state[this.cur];
        const dst = this.state[1 - this.cur];
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
        gl.useProgram(this.progState);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.texA);
        gl.uniform1i(gl.getUniformLocation(this.progState, "uTexA"), 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, src.texB);
        gl.uniform1i(gl.getUniformLocation(this.progState, "uTexB"), 1);
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, src.texC);
        gl.uniform1i(gl.getUniformLocation(this.progState, "uTexC"), 2);
        gl.uniform2i(gl.getUniformLocation(this.progState, "uRes"), W, H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this.cur = 1 - this.cur;
      }
    }

    // Pass 3: Shade display target
    const active = this.state[this.cur];
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.dispFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.useProgram(this.progShade);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, active.texA);
    gl.uniform1i(gl.getUniformLocation(this.progShade, "uTexA"), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, active.texB);
    gl.uniform1i(gl.getUniformLocation(this.progShade, "uTexB"), 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, active.texC);
    gl.uniform1i(gl.getUniformLocation(this.progShade, "uTexC"), 2);
    gl.uniform2i(gl.getUniformLocation(this.progShade, "uRes"), W, H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.renderer.resetState();
    return this;
  }

  readDiagnostics() {
    return this.readMassDiagnostics();
  }

  readMassDiagnostics() {
    if (!this.supported) return { totalMass: 0, liquidCells: 0, interfaceCells: 0, hasNaN: false };
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.state[this.cur].readFboC);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.FLOAT, this._readBuf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    let totalMass = 0, liquidCells = 0, interfaceCells = 0, hasNaN = false;
    const n = this.width * this.height;
    for (let i = 0; i < n; i++) {
      const m = this._readBuf[i * 4 + 1];
      const flag = Math.round(this._readBuf[i * 4 + 3]);
      if (!Number.isFinite(m)) { hasNaN = true; continue; }
      if (flag >= 1) totalMass += m;
      if (flag === 2) liquidCells++;
      else if (flag === 1) interfaceCells++;
    }
    return {
      totalMass: Math.round(totalMass * 1000) / 1000,
      liquidCells,
      interfaceCells,
      hasNaN,
    };
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    for (const s of this.state) {
      gl.deleteFramebuffer(s.fbo);
      gl.deleteFramebuffer(s.readFboC);
      gl.deleteTexture(s.texA);
      gl.deleteTexture(s.texB);
      gl.deleteTexture(s.texC);
    }
    gl.deleteFramebuffer(this.dispFbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.progStep);
    gl.deleteProgram(this.progState);
    gl.deleteProgram(this.progShade);
    this.displayTarget.dispose();
    this.supported = false;
  }
}
