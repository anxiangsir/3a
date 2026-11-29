// BF5 + F4 · Raw WebGL2 MRT Stoichiometric Combustion & Water-Spray Fire Extinguisher (`FireXCombustion2D`)
// Pure classical reactive fluid dynamics & thermodynamics (`#version 300 es` + `gl.drawBuffers` 2x RGBA32F MRT):
//   - Attachment 0 (`texDyn`):  R = u, G = v, B = pressure p, A = soot S
//   - Attachment 1 (`texChem`): R = fuel Y_F, G = oxidizer Y_O (ambient 0.23), B = water mist Y_W, A = temperature T (ambient 300K)
//   - Arrhenius stoichiometric heat release + latent heat water-mist vaporization + Planckian blackbody & blue-flame shading.
import * as THREE from "three";

const FS_VERT = /* glsl */ `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = 0.5 * p + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const REACT_ADVECT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uDyn;
uniform sampler2D uChem;
uniform ivec2 uRes;
uniform float uDt;
uniform float uVorticity;
uniform vec4 uJet[4];      // xy = uv, z = radius, w = fuelRate
uniform vec4 uJetTemp[4];  // x = jetTempK, y = jetVy, z = enabled, w = 0
uniform vec4 uNozzle[4];   // xy = uv, z = radius, w = waterRate
uniform vec4 uNozzleVel[4];// xy = sprayVel, z = enabled, w = 0

layout(location = 0) out vec4 outDyn;
layout(location = 1) out vec4 outChem;

vec4 bilerp(sampler2D tex, vec2 p) {
  vec2 c = clamp(p - 0.5, vec2(0.0), vec2(uRes) - 1.001);
  ivec2 i0 = ivec2(floor(c));
  vec2 f = c - vec2(i0);
  vec4 a = texelFetch(tex, i0, 0);
  vec4 b = texelFetch(tex, i0 + ivec2(1, 0), 0);
  vec4 d = texelFetch(tex, i0 + ivec2(0, 1), 0);
  vec4 e = texelFetch(tex, i0 + ivec2(1, 1), 0);
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

float curlAt(ivec2 ip) {
  ivec2 L = max(ip - ivec2(1, 0), ivec2(0));
  ivec2 R = min(ip + ivec2(1, 0), uRes - 1);
  ivec2 D = max(ip - ivec2(0, 1), ivec2(0));
  ivec2 U = min(ip + ivec2(0, 1), uRes - 1);
  return 0.5 * ((texelFetch(uDyn, R, 0).y - texelFetch(uDyn, L, 0).y) -
                (texelFetch(uDyn, U, 0).x - texelFetch(uDyn, D, 0).x));
}

void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec2 pos = vec2(ip) + 0.5;
  vec4 curDyn = texelFetch(uDyn, ip, 0);

  // Semi-Lagrangian backtrace
  vec2 backPos = pos - curDyn.xy * uDt * float(uRes.y);
  vec4 dyn = bilerp(uDyn, backPos);
  vec4 chem = bilerp(uChem, backPos);

  float u = dyn.x * 0.992;
  float v = dyn.y * 0.992;
  float soot = dyn.w * 0.985;
  float Yf = clamp(chem.x, 0.0, 1.0);
  float Yo = clamp(chem.y + (0.23 - chem.y) * 0.025, 0.0, 0.25);
  float Yw = clamp(chem.z * 0.99, 0.0, 1.0);
  float T = max(300.0, chem.w);

  // Vorticity confinement
  float wC = curlAt(ip);
  float gx = abs(curlAt(min(ip + ivec2(1, 0), uRes - 1))) - abs(curlAt(max(ip - ivec2(1, 0), ivec2(0))));
  float gy = abs(curlAt(min(ip + ivec2(0, 1), uRes - 1))) - abs(curlAt(max(ip - ivec2(0, 1), ivec2(0))));
  vec2 eta = vec2(gx, gy) / max(1e-4, length(vec2(gx, gy)));
  u += uDt * uVorticity * (eta.y * wC);
  v -= uDt * uVorticity * (eta.x * wC);

  // Fuel burner jets & water extinguisher nozzles
  vec2 uv = pos / vec2(uRes);
  for (int k = 0; k < 4; k++) {
    if (uJetTemp[k].z > 0.5) {
      float d = length(uv - uJet[k].xy);
      if (d < uJet[k].z) {
        float w = 1.0 - d / uJet[k].z;
        Yf = clamp(Yf + uJet[k].w * w * uDt, 0.0, 1.0);
        T = max(T, mix(T, uJetTemp[k].x, clamp(w * 0.85, 0.0, 1.0)));
        v += uJetTemp[k].y * w * uDt;
      }
    }
    if (uNozzleVel[k].z > 0.5) {
      float d = length(uv - uNozzle[k].xy);
      if (d < uNozzle[k].z) {
        float w = 1.0 - d / uNozzle[k].z;
        Yw = clamp(Yw + uNozzle[k].w * w * uDt, 0.0, 1.0);
        u += uNozzleVel[k].x * w * uDt;
        v += uNozzleVel[k].y * w * uDt;
      }
    }
  }

  // Water-mist latent heat vaporization & steam oxygen dilution (Fire-X core physics!)
  if (Yw > 1e-4 && T > 373.15) {
    float evap = min(Yw, (T - 373.15) * 0.0028 * uDt * 60.0);
    Yw -= evap;
    T = max(305.0, T - evap * 2450.0); // huge latent heat sink L_v / c_p!
    Yo = max(0.0, Yo - evap * 0.38);   // steam displaces local oxygen!
  }

  // Stoichiometric Arrhenius combustion: 1 unit fuel + s_OF (3.2) oxygen -> heat + soot
  const float sOF = 3.2;
  if (T > 680.0 && Yf > 1e-4 && Yo > 1e-4) {
    float arrhenius = 22.0 * Yf * Yo * exp(-1450.0 / T);
    float maxFuelBurn = min(Yf, Yo / sOF);
    float dYf = min(maxFuelBurn, arrhenius * uDt);
    Yf -= dYf;
    Yo -= dYf * sOF;
    T = min(2650.0, T + dYf * 11800.0);
    // Rich incomplete combustion spawns incandescent soot; hot oxygen oxidizes soot
    soot = clamp(soot + dYf * (1.8 * clamp(Yf * 3.0, 0.2, 1.0)), 0.0, 2.0);
  }
  if (T > 1100.0 && Yo > 0.05) {
    soot = max(0.0, soot - 1.2 * Yo * uDt);
  }

  // Stefan-Boltzmann radiative cooling (~ T^4 normalized) + convective cooling
  float normT = (T - 300.0) / 2000.0;
  T = max(300.0, T - uDt * (95.0 * normT + 420.0 * normT * normT * normT * normT));

  // Boussinesq thermal buoyancy - soot/water droplet weight
  v += uDt * (2.65 * ((T - 300.0) / 1200.0) - 0.35 * soot - 0.85 * Yw);

  // Domain wall no-slip / open top
  if (ip.x <= 1 || ip.x >= uRes.x - 2) u = 0.0;
  if (ip.y <= 1) v = max(0.0, v);

  outDyn = vec4(u, v, curDyn.z * 0.85, soot);
  outChem = vec4(Yf, Yo, Yw, T);
}
`;

const DIV_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uDyn;
uniform sampler2D uChem;
uniform ivec2 uRes;
out vec4 outDiv;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  float uR = texelFetch(uDyn, min(ip + ivec2(1, 0), uRes - 1), 0).x;
  float uL = texelFetch(uDyn, max(ip - ivec2(1, 0), ivec2(0)), 0).x;
  float vU = texelFetch(uDyn, min(ip + ivec2(0, 1), uRes - 1), 0).y;
  float vD = texelFetch(uDyn, max(ip - ivec2(0, 1), ivec2(0)), 0).y;
  float T = texelFetch(uChem, ip, 0).w;
  // Thermal gas expansion source term at flame front
  float expansion = max(0.0, (T - 900.0) / 2500.0) * 0.08;
  float div = 0.5 * ((uR - uL) + (vU - vD)) - expansion;
  outDiv = vec4(div, 0.0, 0.0, 1.0);
}
`;

const JACOBI_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uDyn;
uniform sampler2D uDiv;
uniform ivec2 uRes;
out vec4 outDyn;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 cur = texelFetch(uDyn, ip, 0);
  if (ip.y >= uRes.y - 2) {
    outDyn = vec4(cur.xy, 0.0, cur.w); // open top Dirichlet p = 0
    return;
  }
  float pL = texelFetch(uDyn, max(ip - ivec2(1, 0), ivec2(0)), 0).z;
  float pR = texelFetch(uDyn, min(ip + ivec2(1, 0), uRes - 1), 0).z;
  float pD = texelFetch(uDyn, max(ip - ivec2(0, 1), ivec2(0)), 0).z;
  float pU = texelFetch(uDyn, min(ip + ivec2(0, 1), uRes - 1), 0).z;
  float div = texelFetch(uDiv, ip, 0).x;
  float pNew = 0.25 * (pL + pR + pD + pU - div);
  outDyn = vec4(cur.xy, pNew, cur.w);
}
`;

const GRAD_SUB_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uDyn;
uniform ivec2 uRes;
out vec4 outDyn;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 cur = texelFetch(uDyn, ip, 0);
  float pL = texelFetch(uDyn, max(ip - ivec2(1, 0), ivec2(0)), 0).z;
  float pR = texelFetch(uDyn, min(ip + ivec2(1, 0), uRes - 1), 0).z;
  float pD = texelFetch(uDyn, max(ip - ivec2(0, 1), ivec2(0)), 0).z;
  float pU = texelFetch(uDyn, min(ip + ivec2(0, 1), uRes - 1), 0).z;
  vec2 vel = cur.xy - 0.5 * vec2(pR - pL, pU - pD);
  if (ip.x <= 1 || ip.x >= uRes.x - 2) vel.x = 0.0;
  if (ip.y <= 1) vel.y = max(0.0, vel.y);
  outDyn = vec4(vel, cur.z, cur.w);
}
`;

const SHADE_FIRE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uDyn;
uniform sampler2D uChem;

out vec4 fragColor;

// Classical Planckian Blackbody Locus (Wien/Charity chromaticity + Stefan-Boltzmann radiance)
vec3 blackbodyLinear(float T) {
  float u = clamp((T - 650.0) / 2600.0, 0.0, 1.0);
  vec3 chroma = vec3(
    smoothstep(0.0, 0.22, u),
    pow(clamp((u - 0.22) / 0.68, 0.0, 1.0), 2.1),
    pow(clamp((u - 0.72) / 0.28, 0.0, 1.0), 2.8)
  );
  float intensity = pow(u, 2.0) * 1.85;
  return chroma * intensity;
}

vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec4 dyn = texture(uDyn, vUv);
  vec4 chem = texture(uChem, vUv);
  float soot = dyn.w;
  float Yf = chem.x, Yo = chem.y, Yw = chem.z, T = chem.w;

  // Premixed stoichiometric CH* radical blue base glow where fuel meets rich oxygen
  float premix = clamp(Yf * Yo * 16.0, 0.0, 1.0) * smoothstep(700.0, 1250.0, T) * (1.0 - smoothstep(1450.0, 1950.0, T));
  vec3 blueBase = vec3(0.05, 0.24, 1.15) * premix;

  // Thermal blackbody emission from hot gas + incandescent soot
  vec3 thermal = blackbodyLinear(T) * (0.65 + 0.55 * clamp(soot, 0.0, 1.5));

  // Dark Beer-Lambert soot smoke absorption + cool white water-mist scattering
  float smokeAlpha = clamp(soot * 0.65, 0.0, 0.90);
  vec3 smokeCol = vec3(0.03, 0.032, 0.038);
  vec3 mistCol = vec3(0.55, 0.78, 0.98) * clamp(Yw * 1.4, 0.0, 0.85);

  vec3 hdr = mix(smokeCol * smokeAlpha, thermal + blueBase, clamp((T - 650.0) / 450.0, 0.0, 1.0)) + mistCol;
  vec3 mapped = acesFilm(hdr);
  float alpha = clamp(smokeAlpha + max(mapped.r, max(mapped.g, mapped.b)) * 0.95 + Yw * 0.7, 0.0, 1.0);
  fragColor = vec4(mapped, alpha);
}
`;

function compileProg(gl, vsSrc, fsSrc) {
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

function makeFloatTex(gl, w, h, initData = null) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, initData);
  return tex;
}

export class FireXCombustion2D {
  constructor(renderer, {
    width = 96,
    height = 128,
    pressureIterations = 22,
    vorticity = 4.2,
  } = {}) {
    this.renderer = renderer;
    const gl = renderer?.getContext?.();
    this.gl = gl;
    const hasExt = gl && gl.getExtension("EXT_color_buffer_float");
    this.supported = !!(gl && hasExt);
    this.width = width;
    this.height = height;
    this.pressureIterations = pressureIterations;
    this.vorticity = vorticity;
    this.jets = [];
    this.nozzles = [];

    this.displayTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });
    this.texture = this.displayTarget.texture;
    if (!this.supported) return;

    const initChem = new Float32Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      initChem[i * 4 + 1] = 0.23;  // ambient oxygen Y_O = 0.23
      initChem[i * 4 + 3] = 300.0; // ambient temperature T = 300K
    }

    this.state = [0, 1].map(() => {
      const texDyn = makeFloatTex(gl, width, height, new Float32Array(width * height * 4));
      const texChem = makeFloatTex(gl, width, height, initChem);
      const fboMrt = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fboMrt);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texDyn, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texChem, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

      const fboDynOnly = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fboDynOnly);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texDyn, 0);

      const fboReadChem = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fboReadChem);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texChem, 0);
      return { texDyn, texChem, fboMrt, fboDynOnly, fboReadChem };
    });

    const texDiv = makeFloatTex(gl, width, height, null);
    const fboDiv = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboDiv);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texDiv, 0);
    this.divFbo = { tex: texDiv, fbo: fboDiv };

    if (renderer.initRenderTarget) renderer.initRenderTarget(this.displayTarget);
    else { renderer.setRenderTarget(this.displayTarget); renderer.setRenderTarget(null); }
    this.dispFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.dispFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, renderer.properties.get(this.displayTarget.texture).__webglTexture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.vao = gl.createVertexArray();
    this.progReact = compileProg(gl, FS_VERT, REACT_ADVECT_FRAG);
    this.progDiv = compileProg(gl, FS_VERT, DIV_FRAG);
    this.progJacobi = compileProg(gl, FS_VERT, JACOBI_FRAG);
    this.progGrad = compileProg(gl, FS_VERT, GRAD_SUB_FRAG);
    this.progRender = compileProg(gl, FS_VERT, SHADE_FIRE_FRAG);
    this.cur = 0;
    this._readBuf = new Float32Array(width * height * 4);
  }

  addFuelJet({ x = 0.5, y = 0.12, radius = 0.08, fuelRate = 3.2, temperatureK = 1350, vy = 1.6, enabled = true } = {}) {
    const j = { x, y, radius, fuelRate, temperatureK, vy, enabled };
    if (this.jets.length < 4) this.jets.push(j);
    return j;
  }

  addWaterNozzle({ x = 0.2, y = 0.45, radius = 0.1, waterRate = 5.5, vx = 2.2, vy = -0.5, enabled = true } = {}) {
    const n = { x, y, radius, waterRate, vx, vy, enabled };
    if (this.nozzles.length < 4) this.nozzles.push(n);
    return n;
  }

  clearNozzles() {
    this.nozzles.length = 0;
  }

  step(dt = 1 / 60) {
    if (!this.supported) return this;
    const gl = this.gl;
    const W = this.width, H = this.height;
    this.renderer.resetState();
    gl.viewport(0, 0, W, H);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);

    // 1. MRT Reaction + Advection + Water Vaporization
    const src = this.state[this.cur];
    const dst = this.state[1 - this.cur];
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fboMrt);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.useProgram(this.progReact);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.texDyn);
    gl.uniform1i(gl.getUniformLocation(this.progReact, "uDyn"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, src.texChem);
    gl.uniform1i(gl.getUniformLocation(this.progReact, "uChem"), 1);
    gl.uniform2i(gl.getUniformLocation(this.progReact, "uRes"), W, H);
    gl.uniform1f(gl.getUniformLocation(this.progReact, "uDt"), Math.min(dt, 0.033));
    gl.uniform1f(gl.getUniformLocation(this.progReact, "uVorticity"), this.vorticity);

    const jetArr = new Float32Array(16);
    const jetTArr = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      const j = this.jets[i];
      if (!j || !j.enabled) continue;
      jetArr.set([j.x, j.y, j.radius, j.fuelRate], i * 4);
      jetTArr.set([j.temperatureK, j.vy, 1, 0], i * 4);
    }
    const nozArr = new Float32Array(16);
    const nozVArr = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      const n = this.nozzles[i];
      if (!n || !n.enabled) continue;
      nozArr.set([n.x, n.y, n.radius, n.waterRate], i * 4);
      nozVArr.set([n.vx, n.vy, 1, 0], i * 4);
    }
    gl.uniform4fv(gl.getUniformLocation(this.progReact, "uJet"), jetArr);
    gl.uniform4fv(gl.getUniformLocation(this.progReact, "uJetTemp"), jetTArr);
    gl.uniform4fv(gl.getUniformLocation(this.progReact, "uNozzle"), nozArr);
    gl.uniform4fv(gl.getUniformLocation(this.progReact, "uNozzleVel"), nozVArr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.cur = 1 - this.cur;

    // 2. Divergence with thermal expansion
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.divFbo.fbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.useProgram(this.progDiv);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.state[this.cur].texDyn);
    gl.uniform1i(gl.getUniformLocation(this.progDiv, "uDyn"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.state[this.cur].texChem);
    gl.uniform1i(gl.getUniformLocation(this.progDiv, "uChem"), 1);
    gl.uniform2i(gl.getUniformLocation(this.progDiv, "uRes"), W, H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3. Jacobi Pressure Projection (keep latest `texChem` preserved on active state)
    const savedChemTex = this.state[this.cur].texChem;
    gl.useProgram(this.progJacobi);
    gl.uniform2i(gl.getUniformLocation(this.progJacobi, "uRes"), W, H);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.divFbo.tex);
    gl.uniform1i(gl.getUniformLocation(this.progJacobi, "uDiv"), 1);
    for (let it = 0; it < this.pressureIterations; it++) {
      const s = this.state[this.cur];
      const d = this.state[1 - this.cur];
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fboDynOnly);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, s.texDyn);
      gl.uniform1i(gl.getUniformLocation(this.progJacobi, "uDyn"), 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.cur = 1 - this.cur;
    }

    // 4. Pressure Gradient Subtraction
    {
      const s = this.state[this.cur];
      const d = this.state[1 - this.cur];
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fboDynOnly);
      gl.useProgram(this.progGrad);
      gl.uniform2i(gl.getUniformLocation(this.progGrad, "uRes"), W, H);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, s.texDyn);
      gl.uniform1i(gl.getUniformLocation(this.progGrad, "uDyn"), 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // Ensure active state points to the latest reacted `texChem` if parity was odd
      if (d.texChem !== savedChemTex) {
        const other = s;
        other.texChem = d.texChem;
        d.texChem = savedChemTex;
        gl.bindFramebuffer(gl.FRAMEBUFFER, d.fboMrt);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, d.texChem, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, d.fboReadChem);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, d.texChem, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, other.fboMrt);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, other.texChem, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, other.fboReadChem);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, other.texChem, 0);
      }
      this.cur = 1 - this.cur;
    }

    // 5. Planckian Blackbody + Premixed Blue Flame Shading
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.dispFbo);
    gl.useProgram(this.progRender);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.state[this.cur].texDyn);
    gl.uniform1i(gl.getUniformLocation(this.progRender, "uDyn"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.state[this.cur].texChem);
    gl.uniform1i(gl.getUniformLocation(this.progRender, "uChem"), 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.renderer.resetState();
    return this;
  }

  readDiagnostics() {
    if (!this.supported) {
      return { peakTempK: 300, meanTempK: 300, totalFuel: 0, totalWater: 0, burningCells: 0, hasNaN: false };
    }
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.state[this.cur].fboReadChem);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.FLOAT, this._readBuf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    let peakT = 0, sumT = 0, sumF = 0, sumW = 0, burning = 0, hasNaN = false;
    const n = this.width * this.height;
    for (let i = 0; i < n; i++) {
      const yf = this._readBuf[i * 4];
      const yw = this._readBuf[i * 4 + 2];
      const T = this._readBuf[i * 4 + 3];
      if (!Number.isFinite(T) || !Number.isFinite(yf)) { hasNaN = true; continue; }
      if (T > peakT) peakT = T;
      sumT += T;
      sumF += yf;
      sumW += yw;
      if (T > 750) burning++;
    }
    return {
      peakTempK: Math.round(peakT * 10) / 10,
      meanTempK: Math.round((sumT / n) * 10) / 10,
      totalFuel: Math.round(sumF * 100) / 100,
      totalWater: Math.round(sumW * 100) / 100,
      burningCells: burning,
      hasNaN,
    };
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    for (const s of this.state) {
      gl.deleteFramebuffer(s.fboMrt);
      gl.deleteFramebuffer(s.fboDynOnly);
      gl.deleteFramebuffer(s.fboReadChem);
      gl.deleteTexture(s.texDyn);
      gl.deleteTexture(s.texChem);
    }
    gl.deleteFramebuffer(this.divFbo.fbo);
    gl.deleteTexture(this.divFbo.tex);
    gl.deleteFramebuffer(this.dispFbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.progReact);
    gl.deleteProgram(this.progDiv);
    gl.deleteProgram(this.progJacobi);
    gl.deleteProgram(this.progGrad);
    gl.deleteProgram(this.progRender);
    this.displayTarget.dispose();
    this.supported = false;
  }
}
