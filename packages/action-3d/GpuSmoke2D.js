// WebGL2 ping-pong "Stable Fluids" smoke / fire solver on a 2D staggered (MAC) grid with buoyancy, vorticity
// confinement, Jacobi pressure projection, dye (density) + temperature, emitters and obstacles. The shaded output
// texture (`.texture`) can be used directly as the `map` of a `SpriteLayer`, a `FlipbookPool`, or any billboard.
//
// Implements:
// - Jos Stam. "Stable Fluids". SIGGRAPH 1999. DOI 10.1145/311535.311548 — unconditionally stable semi-Lagrangian
//   advection, operator splitting (advect → force → project), Helmholtz–Hodge projection via a Poisson solve.
// - Ronald Fedkiw, Jos Stam, Henrik Wann Jensen. "Visual Simulation of Smoke". SIGGRAPH 2001. DOI 10.1145/383259.383260
//   — staggered MAC grid, buoyancy f = −α ρ ẑ + β (T − T_amb) ẑ, vorticity confinement f = ε h (N × ω) with
//   N = ∇|ω| / |∇|ω||, temperature and density fields advected with the flow.
//
// All passes are fragment shaders into float render targets (no WebGPU/compute). Velocities are stored in grid cells
// per second: texel (i, j).r is u on the right face of cell (i, j), .g is v on its top face; the left/bottom domain
// walls are implicit no-through boundaries, the top is optionally open (p = 0 outflow). Every pass uses texelFetch with
// manual bilinear reconstruction so FloatType targets work without OES_texture_float_linear.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

const MAX_EMITTERS = 8;

const PRELUDE = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D;
uniform ivec2 uRes;
uniform sampler2D uVel;
uniform sampler2D uObs;
uniform float uOpenTop;
bool solidCell(int i, int j) {
  if (i < 0 || i >= uRes.x || j < 0) return true;
  if (j >= uRes.y) return uOpenTop < 0.5;
  return texelFetch(uObs, ivec2(i, j), 0).r > 0.5;
}
bool openU(int i, int j) { return !solidCell(i, j) && !solidCell(i + 1, j); }
bool openV(int i, int j) { return !solidCell(i, j) && !solidCell(i, j + 1); }
float U(int i, int j) {
  if (i < 0 || j < 0 || i >= uRes.x || j >= uRes.y) return 0.0;
  return texelFetch(uVel, ivec2(i, j), 0).r;
}
float V(int i, int j) {
  if (i < 0 || j < 0 || i >= uRes.x || j >= uRes.y) return 0.0;
  return texelFetch(uVel, ivec2(i, j), 0).g;
}
// Bilinear reconstruction of the staggered components at an arbitrary point p (cell units; cell (i,j) = [i,i+1]×[j,j+1]).
float sampleU(vec2 p) {
  float lx = p.x - 1.0, ly = p.y - 0.5;
  int i0 = int(floor(lx)), j0 = int(floor(ly));
  float fx = lx - float(i0), fy = ly - float(j0);
  return mix(mix(U(i0, j0), U(i0 + 1, j0), fx), mix(U(i0, j0 + 1), U(i0 + 1, j0 + 1), fx), fy);
}
float sampleV(vec2 p) {
  float lx = p.x - 0.5, ly = p.y - 1.0;
  int i0 = int(floor(lx)), j0 = int(floor(ly));
  float fx = lx - float(i0), fy = ly - float(j0);
  return mix(mix(V(i0, j0), V(i0 + 1, j0), fx), mix(V(i0, j0 + 1), V(i0 + 1, j0 + 1), fx), fy);
}
vec2 sampleVel(vec2 p) { return vec2(sampleU(p), sampleV(p)); }
vec2 clampDomain(vec2 p) { return clamp(p, vec2(0.0), vec2(uRes) ); }
// Second-order (midpoint) semi-Lagrangian backtrace.
vec2 backtrace(vec2 p, vec2 v, float dt) {
  vec2 mid = clampDomain(p - 0.5 * dt * v);
  return clampDomain(p - dt * sampleVel(mid));
}
`;

const VERT = /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const ADVECT_VEL = /* glsl */ `${PRELUDE}
uniform float uDt, uDissipation;
layout(location = 0) out vec4 outVel;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float un = 0.0, vn = 0.0;
  if (openU(c.x, c.y)) {
    vec2 pu = vec2(float(c.x) + 1.0, float(c.y) + 0.5);
    un = sampleU(backtrace(pu, vec2(U(c.x, c.y), sampleV(pu)), uDt)) * uDissipation;
  }
  if (openV(c.x, c.y)) {
    vec2 pv = vec2(float(c.x) + 0.5, float(c.y) + 1.0);
    vn = sampleV(backtrace(pv, vec2(sampleU(pv), V(c.x, c.y)), uDt)) * uDissipation;
  }
  outVel = vec4(un, vn, 0.0, 0.0);
}`;

const ADVECT_SCALAR = /* glsl */ `${PRELUDE}
uniform sampler2D uScalar;
uniform float uDt;
uniform vec4 uDissipation;
uniform int uEmitterCount;
uniform vec4 uEmitPos[${MAX_EMITTERS}];   // x, y, radius, enabled
uniform vec4 uEmitVal[${MAX_EMITTERS}];   // density/s, temperature/s, vx, vy
layout(location = 0) out vec4 outScalar;
vec4 S(int i, int j) {
  if (i < 0 || j < 0 || i >= uRes.x || j >= uRes.y) return vec4(0.0);
  return texelFetch(uScalar, ivec2(i, j), 0);
}
vec4 sampleS(vec2 p) {
  float lx = p.x - 0.5, ly = p.y - 0.5;
  int i0 = int(floor(lx)), j0 = int(floor(ly));
  float fx = lx - float(i0), fy = ly - float(j0);
  return mix(mix(S(i0, j0), S(i0 + 1, j0), fx), mix(S(i0, j0 + 1), S(i0 + 1, j0 + 1), fx), fy);
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  if (solidCell(c.x, c.y)) { outScalar = vec4(0.0); return; }
  vec2 pc = vec2(c) + 0.5;
  vec4 s = sampleS(backtrace(pc, sampleVel(pc), uDt)) * uDissipation;
  for (int e = 0; e < ${MAX_EMITTERS}; e++) {
    if (e >= uEmitterCount) break;
    vec4 ep = uEmitPos[e];
    if (ep.w < 0.5) continue;
    vec2 d = (pc - ep.xy) / max(ep.z, 1e-3);
    float g = exp(-dot(d, d)) * uDt;
    s.xy += g * uEmitVal[e].xy;
  }
  s.x = max(s.x, 0.0);
  outScalar = s;
}`;

const CURL = /* glsl */ `${PRELUDE}
layout(location = 0) out vec4 outCurl;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  // Cell-centred velocity from face averages; ω = ∂v/∂x − ∂u/∂y by central differences.
  float vxp = 0.5 * (V(c.x + 1, c.y - 1) + V(c.x + 1, c.y));
  float vxm = 0.5 * (V(c.x - 1, c.y - 1) + V(c.x - 1, c.y));
  float uyp = 0.5 * (U(c.x - 1, c.y + 1) + U(c.x, c.y + 1));
  float uym = 0.5 * (U(c.x - 1, c.y - 1) + U(c.x, c.y - 1));
  float w = solidCell(c.x, c.y) ? 0.0 : 0.5 * (vxp - vxm) - 0.5 * (uyp - uym);
  outCurl = vec4(w, 0.0, 0.0, 0.0);
}`;

const FORCES = /* glsl */ `${PRELUDE}
uniform sampler2D uScalar;
uniform sampler2D uCurl;
uniform float uDt, uVorticity, uBuoyAlpha, uBuoyBeta, uAmbient;
uniform int uEmitterCount;
uniform vec4 uEmitPos[${MAX_EMITTERS}];
uniform vec4 uEmitVal[${MAX_EMITTERS}];
layout(location = 0) out vec4 outVel;
float W(int i, int j) {
  if (i < 0 || j < 0 || i >= uRes.x || j >= uRes.y) return 0.0;
  return texelFetch(uCurl, ivec2(i, j), 0).r;
}
// Fedkiw et al. 2001: f_conf = ε h (N × ω), N = ∇|ω| / |∇|ω||. In 2D (ω along z): (N_y ω, −N_x ω).
vec2 confinement(int i, int j) {
  if (solidCell(i, j)) return vec2(0.0);
  vec2 g = 0.5 * vec2(abs(W(i + 1, j)) - abs(W(i - 1, j)), abs(W(i, j + 1)) - abs(W(i, j - 1)));
  vec2 n = g / (length(g) + 1e-5);
  float w = W(i, j);
  return uVorticity * vec2(n.y * w, -n.x * w);
}
// Fedkiw et al. 2001: f_buoy = −α ρ ẑ + β (T − T_amb) ẑ.
float buoyancy(int i, int j) {
  if (solidCell(i, j)) return 0.0;
  vec4 s = texelFetch(uScalar, ivec2(i, j), 0);
  return -uBuoyAlpha * s.x + uBuoyBeta * (s.y - uAmbient);
}
vec2 emitterVel(vec2 p) {
  vec2 a = vec2(0.0);
  for (int e = 0; e < ${MAX_EMITTERS}; e++) {
    if (e >= uEmitterCount) break;
    vec4 ep = uEmitPos[e];
    if (ep.w < 0.5) continue;
    vec2 d = (p - ep.xy) / max(ep.z, 1e-3);
    a += exp(-dot(d, d)) * uEmitVal[e].zw;
  }
  return a;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 v = texelFetch(uVel, c, 0).xy;
  float un = 0.0, vn = 0.0;
  if (openU(c.x, c.y)) {
    vec2 pu = vec2(float(c.x) + 1.0, float(c.y) + 0.5);
    float f = 0.5 * (confinement(c.x, c.y).x + confinement(c.x + 1, c.y).x) + emitterVel(pu).x;
    un = v.x + uDt * f;
  }
  if (openV(c.x, c.y)) {
    vec2 pv = vec2(float(c.x) + 0.5, float(c.y) + 1.0);
    float f = 0.5 * (confinement(c.x, c.y).y + confinement(c.x, c.y + 1).y)
            + 0.5 * (buoyancy(c.x, c.y) + buoyancy(c.x, c.y + 1)) + emitterVel(pv).y;
    vn = v.y + uDt * f;
  }
  outVel = vec4(un, vn, 0.0, 0.0);
}`;

const DIVERGENCE = /* glsl */ `${PRELUDE}
layout(location = 0) out vec4 outDiv;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float d = 0.0;
  if (!solidCell(c.x, c.y)) {
    d = (openU(c.x, c.y) ? U(c.x, c.y) : 0.0) - (openU(c.x - 1, c.y) ? U(c.x - 1, c.y) : 0.0)
      + (openV(c.x, c.y) ? V(c.x, c.y) : 0.0) - (openV(c.x, c.y - 1) ? V(c.x, c.y - 1) : 0.0);
  }
  outDiv = vec4(d, 0.0, 0.0, 0.0);
}`;

const JACOBI = /* glsl */ `${PRELUDE}
uniform sampler2D uPressure;
uniform sampler2D uDiv;
layout(location = 0) out vec4 outP;
float P(int i, int j, float pc) {
  if (j >= uRes.y && uOpenTop > 0.5) return 0.0; // Dirichlet p = 0 above an open top
  if (solidCell(i, j)) return pc;                // Neumann at walls / obstacles
  return texelFetch(uPressure, ivec2(i, j), 0).r;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  if (solidCell(c.x, c.y)) { outP = vec4(0.0); return; }
  float pc = texelFetch(uPressure, c, 0).r;
  float d = texelFetch(uDiv, c, 0).r;
  float s = P(c.x - 1, c.y, pc) + P(c.x + 1, c.y, pc) + P(c.x, c.y - 1, pc) + P(c.x, c.y + 1, pc);
  outP = vec4(0.25 * (s - d), 0.0, 0.0, 0.0);
}`;

const GRADIENT = /* glsl */ `${PRELUDE}
uniform sampler2D uPressure;
layout(location = 0) out vec4 outVel;
float P(int i, int j) {
  if (i < 0 || j < 0 || i >= uRes.x || j >= uRes.y) return 0.0;
  return texelFetch(uPressure, ivec2(i, j), 0).r;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 v = texelFetch(uVel, c, 0).xy;
  float un = openU(c.x, c.y) ? v.x - (P(c.x + 1, c.y) - P(c.x, c.y)) : 0.0;
  float vn = openV(c.x, c.y) ? v.y - (P(c.x, c.y + 1) - P(c.x, c.y)) : 0.0;
  outVel = vec4(un, vn, 0.0, 0.0);
}`;

const DISPLAY = /* glsl */ `
precision highp float; precision highp sampler2D;
uniform sampler2D uScalar;
uniform ivec2 uRes;
uniform vec3 uSmokeColor;
uniform float uSmokeOpacity, uFireGain, uFireThreshold;
layout(location = 0) out vec4 outColor;
// Black-body-like ramp: dark red → orange → yellow → white.
vec3 fireRamp(float t) {
  vec3 c = mix(vec3(0.0), vec3(1.0, 0.12, 0.0), smoothstep(0.0, 0.35, t));
  c = mix(c, vec3(1.0, 0.55, 0.05), smoothstep(0.3, 0.7, t));
  c = mix(c, vec3(1.0, 0.95, 0.75), smoothstep(0.7, 1.3, t));
  return c;
}
void main() {
  vec4 s = texelFetch(uScalar, ivec2(gl_FragCoord.xy), 0);
  float t = max(s.y - uFireThreshold, 0.0) * uFireGain;
  float fireA = clamp(t, 0.0, 1.0);
  float smokeA = clamp(s.x * uSmokeOpacity, 0.0, 1.0);
  vec3 col = mix(uSmokeColor * smokeA, fireRamp(t), fireA);
  float a = clamp(smokeA + fireA, 0.0, 1.0);
  outColor = vec4(col / max(a, 1e-4), a);
}`;

/**
 * GPU stable-fluids smoke/fire on a 2D MAC grid. Call `step(dt)` each frame; `texture` is the shaded RGBA result.
 */
export class GpuSmoke2D {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {object} [o]
   * @param {number} [o.width] @param {number} [o.height] grid resolution
   * @param {boolean} [o.openTop] p = 0 outflow through the top edge (smoke leaves the domain)
   * @param {number} [o.pressureIterations] Jacobi iterations per step
   * @param {boolean} [o.warmStart] start Jacobi from the previous step's pressure
   * @param {number} [o.vorticity] confinement strength ε (grid units; velocities are cells per second)
   * @param {number} [o.buoyancyAlpha] smoke weight α @param {number} [o.buoyancyBeta] thermal lift β
   * @param {number} [o.ambient] T_amb
   * @param {number} [o.velocityDissipation] @param {number} [o.densityDissipation] @param {number} [o.temperatureDissipation]
   *   per-second retention factors (1 = none)
   * @param {number[]} [o.smokeColor] @param {number} [o.smokeOpacity] @param {number} [o.fireGain] @param {number} [o.fireThreshold]
   */
  constructor(renderer, {
    width = 128,
    height = 128,
    openTop = true,
    pressureIterations = 40,
    warmStart = true,
    vorticity = 1.0,
    buoyancyAlpha = 1.5,
    buoyancyBeta = 20,
    ambient = 0,
    velocityDissipation = 0.995,
    densityDissipation = 0.97,
    temperatureDissipation = 0.9,
    smokeColor = [0.35, 0.35, 0.38],
    smokeOpacity = 1.0,
    fireGain = 1.0,
    fireThreshold = 0.25,
  } = {}) {
    this.renderer = renderer;
    this.width = width;
    this.height = height;
    this.openTop = openTop;
    this.pressureIterations = pressureIterations;
    this.warmStart = warmStart;
    this.velocityDissipation = velocityDissipation;
    this.densityDissipation = densityDissipation;
    this.temperatureDissipation = temperatureDissipation;
    this.emitters = [];
    this.time = 0;
    this.lastStepMs = 0;

    const floatRT = () =>
      new THREE.WebGLRenderTarget(width, height, {
        type: THREE.FloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
      });
    this.velocity = [floatRT(), floatRT()];
    this.scalars = [floatRT(), floatRT()];
    this.pressure = [floatRT(), floatRT()];
    this.divergence = floatRT();
    this.curl = floatRT();
    this.display = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.texture = this.display.texture;

    this.obstacleMask = new Uint8Array(width * height);
    this.obstacleTexture = new THREE.DataTexture(this.obstacleMask, width, height, THREE.RedFormat, THREE.UnsignedByteType);
    this.obstacleTexture.minFilter = this.obstacleTexture.magFilter = THREE.NearestFilter;
    this.obstacleTexture.needsUpdate = true;

    this.quad = new FullScreenQuad();
    const res = new THREE.Vector2(width, height);
    const emitPos = Array.from({ length: MAX_EMITTERS }, () => new THREE.Vector4());
    const emitVal = Array.from({ length: MAX_EMITTERS }, () => new THREE.Vector4());
    this._emitPos = emitPos;
    this._emitVal = emitVal;
    const base = () => ({
      uRes: { value: res },
      uVel: { value: null },
      uObs: { value: this.obstacleTexture },
      uOpenTop: { value: openTop ? 1 : 0 },
    });
    const mat = (fragmentShader, uniforms) =>
      new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false });
    this.matAdvectVel = mat(ADVECT_VEL, { ...base(), uDt: { value: 0 }, uDissipation: { value: 1 } });
    this.matAdvectScalar = mat(ADVECT_SCALAR, {
      ...base(),
      uScalar: { value: null },
      uDt: { value: 0 },
      uDissipation: { value: new THREE.Vector4(1, 1, 1, 1) },
      uEmitterCount: { value: 0 },
      uEmitPos: { value: emitPos },
      uEmitVal: { value: emitVal },
    });
    this.matCurl = mat(CURL, base());
    this.matForces = mat(FORCES, {
      ...base(),
      uScalar: { value: null },
      uCurl: { value: this.curl.texture },
      uDt: { value: 0 },
      uVorticity: { value: vorticity },
      uBuoyAlpha: { value: buoyancyAlpha },
      uBuoyBeta: { value: buoyancyBeta },
      uAmbient: { value: ambient },
      uEmitterCount: { value: 0 },
      uEmitPos: { value: emitPos },
      uEmitVal: { value: emitVal },
    });
    this.matDivergence = mat(DIVERGENCE, base());
    this.matJacobi = mat(JACOBI, { ...base(), uPressure: { value: null }, uDiv: { value: this.divergence.texture } });
    this.matGradient = mat(GRADIENT, { ...base(), uPressure: { value: null } });
    this.matDisplay = mat(DISPLAY, {
      uScalar: { value: null },
      uRes: { value: res },
      uSmokeColor: { value: new THREE.Color().setRGB(smokeColor[0], smokeColor[1], smokeColor[2]) },
      uSmokeOpacity: { value: smokeOpacity },
      uFireGain: { value: fireGain },
      uFireThreshold: { value: fireThreshold },
    });
    this.matClear = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERT,
      fragmentShader: `precision highp float; layout(location = 0) out vec4 o; void main() { o = vec4(0.0); }`,
      depthTest: false,
      depthWrite: false,
    });
    this.clear();
  }

  /** Confinement strength ε. */
  get vorticity() { return this.matForces.uniforms.uVorticity.value; }
  set vorticity(v) { this.matForces.uniforms.uVorticity.value = v; }
  get buoyancyBeta() { return this.matForces.uniforms.uBuoyBeta.value; }
  set buoyancyBeta(v) { this.matForces.uniforms.uBuoyBeta.value = v; }
  get buoyancyAlpha() { return this.matForces.uniforms.uBuoyAlpha.value; }
  set buoyancyAlpha(v) { this.matForces.uniforms.uBuoyAlpha.value = v; }

  /**
   * Adds an emitter (grid units). Returns the mutable record (`enabled`, `x`, `y`, `radius`, `density`, `temperature`, `vx`, `vy`).
   */
  addEmitter({ x, y, radius = 4, density = 1, temperature = 0, vx = 0, vy = 0, enabled = true }) {
    if (this.emitters.length >= MAX_EMITTERS) throw new Error(`GpuSmoke2D: at most ${MAX_EMITTERS} emitters`);
    const e = { x, y, radius, density, temperature, vx, vy, enabled };
    this.emitters.push(e);
    return e;
  }

  /** Marks a disc of cells as solid; call `updateObstacles()` afterwards. */
  setObstacleCircle(cx, cy, r, solid = true) {
    const { width, height, obstacleMask } = this;
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const dx = i + 0.5 - cx, dy = j + 0.5 - cy;
        if (dx * dx + dy * dy <= r * r) obstacleMask[i + width * j] = solid ? 255 : 0;
      }
    }
    return this;
  }

  /** Marks an axis-aligned rectangle of cells [x0,x1)×[y0,y1) as solid; call `updateObstacles()` afterwards. */
  setObstacleRect(x0, y0, x1, y1, solid = true) {
    const { width, height, obstacleMask } = this;
    for (let j = Math.max(0, y0 | 0); j < Math.min(height, y1 | 0); j++) {
      for (let i = Math.max(0, x0 | 0); i < Math.min(width, x1 | 0); i++) obstacleMask[i + width * j] = solid ? 255 : 0;
    }
    return this;
  }

  clearObstacles() {
    this.obstacleMask.fill(0);
    return this.updateObstacles();
  }

  updateObstacles() {
    this.obstacleTexture.needsUpdate = true;
    return this;
  }

  /** Zeroes every field. */
  clear() {
    const prev = this.renderer.getRenderTarget();
    for (const rt of [...this.velocity, ...this.scalars, ...this.pressure, this.divergence, this.curl, this.display]) this._run(this.matClear, rt);
    this.renderer.setRenderTarget(prev);
    this.time = 0;
    return this;
  }

  _run(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  _syncEmitters() {
    let n = 0;
    for (const e of this.emitters) {
      this._emitPos[n].set(e.x, e.y, e.radius, e.enabled ? 1 : 0);
      this._emitVal[n].set(e.density, e.temperature, e.vx, e.vy);
      n++;
    }
    this.matAdvectScalar.uniforms.uEmitterCount.value = n;
    this.matForces.uniforms.uEmitterCount.value = n;
  }

  /** Semi-Lagrangian advection of velocity and scalars (+ emitter injection into the scalars). */
  advect(dt) {
    this._syncEmitters();
    const velU = this.matAdvectVel.uniforms;
    velU.uVel.value = this.velocity[0].texture;
    velU.uDt.value = dt;
    velU.uDissipation.value = Math.pow(this.velocityDissipation, dt);
    this._run(this.matAdvectVel, this.velocity[1]);
    this._swap(this.velocity);
    const sU = this.matAdvectScalar.uniforms;
    sU.uVel.value = this.velocity[0].texture;
    sU.uScalar.value = this.scalars[0].texture;
    sU.uDt.value = dt;
    sU.uDissipation.value.set(Math.pow(this.densityDissipation, dt), Math.pow(this.temperatureDissipation, dt), 1, 1);
    this._run(this.matAdvectScalar, this.scalars[1]);
    this._swap(this.scalars);
    return this;
  }

  /** Buoyancy, vorticity confinement and emitter velocity. */
  applyForces(dt) {
    this._syncEmitters();
    this.matCurl.uniforms.uVel.value = this.velocity[0].texture;
    this._run(this.matCurl, this.curl);
    const fU = this.matForces.uniforms;
    fU.uVel.value = this.velocity[0].texture;
    fU.uScalar.value = this.scalars[0].texture;
    fU.uDt.value = dt;
    this._run(this.matForces, this.velocity[1]);
    this._swap(this.velocity);
    return this;
  }

  /** Pressure projection: divergence → `iterations` Jacobi sweeps → gradient subtraction. */
  project(iterations = this.pressureIterations) {
    this.matDivergence.uniforms.uVel.value = this.velocity[0].texture;
    this._run(this.matDivergence, this.divergence);
    if (!this.warmStart) this._run(this.matClear, this.pressure[0]);
    const jU = this.matJacobi.uniforms;
    for (let i = 0; i < iterations; i++) {
      jU.uPressure.value = this.pressure[0].texture;
      this._run(this.matJacobi, this.pressure[1]);
      this._swap(this.pressure);
    }
    const gU = this.matGradient.uniforms;
    gU.uVel.value = this.velocity[0].texture;
    gU.uPressure.value = this.pressure[0].texture;
    this._run(this.matGradient, this.velocity[1]);
    this._swap(this.velocity);
    return this;
  }

  /** Shades density + temperature into the display texture. */
  shade() {
    this.matDisplay.uniforms.uScalar.value = this.scalars[0].texture;
    this._run(this.matDisplay, this.display);
    return this;
  }

  /** One full step (advect → forces → project → shade); restores the renderer's previous render target. */
  step(dt) {
    const t0 = performance.now();
    const prev = this.renderer.getRenderTarget();
    this.advect(dt);
    this.applyForces(dt);
    this.project();
    this.shade();
    this.renderer.setRenderTarget(prev);
    this.time += dt;
    this.lastStepMs = performance.now() - t0;
    return this;
  }

  _swap(pair) {
    const t = pair[0];
    pair[0] = pair[1];
    pair[1] = t;
  }

  _read(rt, out) {
    const buf = out || new Float32Array(this.width * this.height * 4);
    const prev = this.renderer.getRenderTarget();
    this.renderer.readRenderTargetPixels(rt, 0, 0, this.width, this.height, buf);
    this.renderer.setRenderTarget(prev);
    return buf;
  }

  /** RGBA float readback (r = u right face, g = v top face), row-major from the bottom-left cell. */
  readVelocity(out) { return this._read(this.velocity[0], out); }
  /** RGBA float readback (r = density, g = temperature). */
  readScalars(out) { return this._read(this.scalars[0], out); }
  readPressure(out) { return this._read(this.pressure[0], out); }
  readDivergence(out) { return this._read(this.divergence, out); }

  dispose() {
    for (const rt of [...this.velocity, ...this.scalars, ...this.pressure, this.divergence, this.curl, this.display]) rt.dispose();
    for (const m of [this.matAdvectVel, this.matAdvectScalar, this.matCurl, this.matForces, this.matDivergence, this.matJacobi, this.matGradient, this.matDisplay, this.matClear]) m.dispose();
    this.obstacleTexture.dispose();
    this.quad.dispose();
  }
}

/**
 * CPU reference of one projection (divergence, `iterations` Jacobi sweeps from `p0`, gradient subtraction) on the
 * same MAC layout as the GPU passes, for verification. `vel`/`p0`/`out` are RGBA float arrays as returned by
 * `readVelocity` / `readPressure`. Returns `{ velocity, pressure, divergence }`.
 */
export function cpuProjectReference(vel, obstacleMask, width, height, { openTop = true, iterations = 40, p0 = null } = {}) {
  const W = width, H = height;
  const solid = (i, j) => (i < 0 || i >= W || j < 0 ? true : j >= H ? !openTop : obstacleMask[i + W * j] > 127);
  const openU = (i, j) => !solid(i, j) && !solid(i + 1, j);
  const openV = (i, j) => !solid(i, j) && !solid(i, j + 1);
  const U = (i, j) => (i < 0 || j < 0 || i >= W || j >= H ? 0 : vel[(i + W * j) * 4]);
  const V = (i, j) => (i < 0 || j < 0 || i >= W || j >= H ? 0 : vel[(i + W * j) * 4 + 1]);
  const div = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      if (solid(i, j)) continue;
      div[i + W * j] = (openU(i, j) ? U(i, j) : 0) - (openU(i - 1, j) ? U(i - 1, j) : 0) + (openV(i, j) ? V(i, j) : 0) - (openV(i, j - 1) ? V(i, j - 1) : 0);
    }
  }
  let p = new Float32Array(W * H);
  if (p0) for (let c = 0; c < W * H; c++) p[c] = p0[c * 4];
  let pn = new Float32Array(W * H);
  const P = (i, j, pc) => (j >= H && openTop ? 0 : solid(i, j) ? pc : p[i + W * j]);
  for (let it = 0; it < iterations; it++) {
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const c = i + W * j;
        if (solid(i, j)) { pn[c] = 0; continue; }
        const pc = p[c];
        pn[c] = 0.25 * (P(i - 1, j, pc) + P(i + 1, j, pc) + P(i, j - 1, pc) + P(i, j + 1, pc) - div[c]);
      }
    }
    const t = p; p = pn; pn = t;
  }
  const out = new Float32Array(W * H * 4);
  const Pg = (i, j) => (i < 0 || j < 0 || i >= W || j >= H ? 0 : p[i + W * j]);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const c = i + W * j;
      out[c * 4] = openU(i, j) ? U(i, j) - (Pg(i + 1, j) - Pg(i, j)) : 0;
      out[c * 4 + 1] = openV(i, j) ? V(i, j) - (Pg(i, j + 1) - Pg(i, j)) : 0;
    }
  }
  return { velocity: out, pressure: p, divergence: div };
}

/** Divergence of a MAC velocity readback on the same layout (for tests / audits): returns `{ rms, max }`. */
export function macDivergence(vel, obstacleMask, width, height, openTop = true) {
  const { divergence } = cpuProjectReference(vel, obstacleMask, width, height, { openTop, iterations: 0 });
  let s = 0, m = 0, n = 0;
  for (let c = 0; c < divergence.length; c++) {
    if (obstacleMask[c] > 127) continue;
    const d = divergence[c];
    s += d * d;
    if (Math.abs(d) > m) m = Math.abs(d);
    n++;
  }
  return { rms: Math.sqrt(s / Math.max(1, n)), max: m };
}
