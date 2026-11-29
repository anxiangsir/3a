// Divergence-free procedural vector noise for particle flows (TODO F7, baseline BF9).
//
// F7  J. A. Bærentzen, J. Martínez, J. R. Frisvad, S. Lefebvre, "Improving Curl Noise", SIGGRAPH Asia 2025
//     Conference Papers, DOI 10.1145/3757377.3763980. Official code: https://github.com/janba/DivFree-VectorNoise.
//     v = ∇f1 × ∇f2 (the 3D case of the n-D cross product of n−1 gradients) is divergence-free for any C² scalar
//     functions and needs 2 gradient-noise evaluations. Streamlines are intersections of iso-surfaces of f1 and f2,
//     so integrated points can be reprojected onto their iso-values (paper Eq. 10–11, minimum-norm Newton step).
//     Bounded flow uses Eq. 13: f2 = (1−α) d + α f̃2 with d the signed distance to an implicit surface and α a C²
//     ramp from 0 at the surface to 1 at `boundWidth`, so v is tangent to the surface and particles never cross it.
//     Anisotropy: per-axis domain scaling of both noise functions (a 3D reduction of §5.5's lift-to-higher-dimension
//     construction); mean flow: linear ramps added to f1, f2 (ramp1 × ramp2 = flow, the §5.5 ramp idea). Both keep
//     v exactly divergence-free.
// BF9 R. Bridson, J. Houriham, M. Nordenstam, "Curl-noise for procedural fluid flow", ACM TOG 26(3) (SIGGRAPH 2007),
//     DOI 10.1145/1276377.1276435. v = ∇ × ψ with ψ = 3 noise potentials; boundaries by the distance ramp
//     ψ_c = α ψ + (1−α)(n̂·ψ) n̂, α = ramp(d/d0), ramp(r) = 15/8 r − 10/8 r³ + 3/8 r⁵ (analytic curl here).
//
// The gradient noise is the quintic gradient noise with analytic derivatives used by the official F7 shaders
// (Inigo Quilez, "noised", MIT License, Copyright © 2017 Inigo Quilez), re-implemented here with a seedable
// integer hash that gives bit-identical lattice gradients in JS and GLSL.
import * as THREE from "three";

const OCTAVE_SEED_STEP = 0x9e3779b9;

// ----------------------------------------------------------------------------------------------------------------
// Seedable 3D gradient noise with analytic gradient
// ----------------------------------------------------------------------------------------------------------------

function mix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 32-bit avalanche hash used to derive independent noise seeds (`seedA`, `seedB`, ...) from a user seed. */
export function hashSeed(seed) {
  return mix32(seed | 0);
}

const _g = new Float64Array(24);

function cornerGrad(ix, iy, iz, seed, k) {
  const h = mix32(Math.imul(ix, 0x8da6b343) ^ Math.imul(iy, 0xd8163841) ^ Math.imul(iz, 0xcb1ab31f) ^ seed);
  _g[k] = (h & 1023) * (2 / 1023) - 1;
  _g[k + 1] = ((h >>> 10) & 1023) * (2 / 1023) - 1;
  _g[k + 2] = ((h >>> 20) & 1023) * (2 / 1023) - 1;
}

/**
 * Quintic 3D gradient noise with analytic gradient. Writes `[value, ∂x, ∂y, ∂z]` into `out[o..o+3]` and returns value.
 * C² continuous, so cross products of its gradients are exactly divergence-free.
 */
export function gradientNoise3(x, y, z, seed, out, o = 0) {
  const fx0 = Math.floor(x), fy0 = Math.floor(y), fz0 = Math.floor(z);
  const ix = fx0 | 0, iy = fy0 | 0, iz = fz0 | 0;
  const fx = x - fx0, fy = y - fy0, fz = z - fz0;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const dux = 30 * fx * fx * (fx * (fx - 2) + 1);
  const duy = 30 * fy * fy * (fy * (fy - 2) + 1);
  const duz = 30 * fz * fz * (fz * (fz - 2) + 1);
  const s = seed >>> 0;
  cornerGrad(ix, iy, iz, s, 0); // a
  cornerGrad(ix + 1, iy, iz, s, 3); // b
  cornerGrad(ix, iy + 1, iz, s, 6); // c
  cornerGrad(ix + 1, iy + 1, iz, s, 9); // d
  cornerGrad(ix, iy, iz + 1, s, 12); // e
  cornerGrad(ix + 1, iy, iz + 1, s, 15); // f
  cornerGrad(ix, iy + 1, iz + 1, s, 18); // g
  cornerGrad(ix + 1, iy + 1, iz + 1, s, 21); // h
  const g = _g;
  const va = g[0] * fx + g[1] * fy + g[2] * fz;
  const vb = g[3] * (fx - 1) + g[4] * fy + g[5] * fz;
  const vc = g[6] * fx + g[7] * (fy - 1) + g[8] * fz;
  const vd = g[9] * (fx - 1) + g[10] * (fy - 1) + g[11] * fz;
  const ve = g[12] * fx + g[13] * fy + g[14] * (fz - 1);
  const vf = g[15] * (fx - 1) + g[16] * fy + g[17] * (fz - 1);
  const vg = g[18] * fx + g[19] * (fy - 1) + g[20] * (fz - 1);
  const vh = g[21] * (fx - 1) + g[22] * (fy - 1) + g[23] * (fz - 1);
  const k1 = va - vb - vc + vd, k2 = va - vc - ve + vg, k3 = va - vb - ve + vf, k7 = -va + vb + vc - vd + ve - vf - vg + vh;
  const uxy = ux * uy, uyz = uy * uz, uzx = uz * ux, uxyz = uxy * uz;
  out[o] = va + ux * (vb - va) + uy * (vc - va) + uz * (ve - va) + uxy * k1 + uyz * k2 + uzx * k3 + k7 * uxyz;
  for (let c = 0; c < 3; c++) {
    const a = g[c], b = g[3 + c], cc = g[6 + c], d = g[9 + c], e = g[12 + c], f = g[15 + c], gg = g[18 + c], h = g[21 + c];
    out[o + 1 + c] = a + ux * (b - a) + uy * (cc - a) + uz * (e - a) + uxy * (a - b - cc + d) + uyz * (a - cc - e + gg) +
      uzx * (a - b - e + f) + (-a + b + cc - d + e - f - gg + h) * uxyz;
  }
  out[o + 1] += dux * (vb - va + uy * k1 + uz * k3 + uyz * k7);
  out[o + 2] += duy * (vc - va + uz * k2 + ux * k1 + uzx * k7);
  out[o + 3] += duz * (ve - va + ux * k3 + uy * k2 + uxy * k7);
  return out[o];
}

const _n = new Float64Array(4);

/**
 * Fractal sum of `gradientNoise3` octaves (octave o: frequency lacunarity^o, amplitude gain^o, seed + o·φ32).
 * Writes `[value, ∇]` into `out[o..o+3]` and returns value.
 */
export function fbmNoise3(x, y, z, seed, octaves, lacunarity, gain, out, o = 0) {
  let v = 0, gx = 0, gy = 0, gz = 0, amp = 1, f = 1;
  for (let k = 0; k < octaves; k++) {
    gradientNoise3(x * f, y * f, z * f, (seed + Math.imul(k, OCTAVE_SEED_STEP)) >>> 0, _n, 0);
    v += amp * _n[0];
    const af = amp * f;
    gx += af * _n[1];
    gy += af * _n[2];
    gz += af * _n[3];
    amp *= gain;
    f *= lacunarity;
  }
  out[o] = v;
  out[o + 1] = gx;
  out[o + 2] = gy;
  out[o + 3] = gz;
  return v;
}

// ----------------------------------------------------------------------------------------------------------------
// Implicit-surface bounds (shared by the JS fields and the GLSL chunk)
// ----------------------------------------------------------------------------------------------------------------

const glslFloat = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/**
 * Sphere signed distance `{ sdf(x, y, z, outGrad), glsl }`; `glsl` defines `float dfvnBoundSdf(vec3 p, out vec3 g)`.
 * Usable as an obstacle (particles outside) or a container (particles inside).
 */
export function sphereSdf(cx, cy, cz, radius) {
  return {
    center: [cx, cy, cz],
    radius,
    sdf(x, y, z, g) {
      const dx = x - cx, dy = y - cy, dz = z - cz;
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-12;
      g[0] = dx / r;
      g[1] = dy / r;
      g[2] = dz / r;
      return r - radius;
    },
    glsl: /* glsl */ `
float dfvnBoundSdf(vec3 p, out vec3 g) {
  vec3 d = p - vec3(${glslFloat(cx)}, ${glslFloat(cy)}, ${glslFloat(cz)});
  float r = max(length(d), 1e-12);
  g = d / r;
  return r - ${glslFloat(radius)};
}
`,
  };
}

/**
 * Rounded-box signed distance (obstacle use: the exterior distance is C¹ with bounded curvature for `round > 0`;
 * the interior has a medial axis, so do not use it as a container). Same `{ sdf, glsl }` contract as `sphereSdf`.
 */
export function roundedBoxSdf(cx, cy, cz, hx, hy, hz, round = 0.1) {
  const bx = hx - round, by = hy - round, bz = hz - round;
  return {
    center: [cx, cy, cz],
    sdf(x, y, z, g) {
      const px = x - cx, py = y - cy, pz = z - cz;
      const qx = Math.abs(px) - bx, qy = Math.abs(py) - by, qz = Math.abs(pz) - bz;
      const mx = Math.max(qx, 0), my = Math.max(qy, 0), mz = Math.max(qz, 0);
      const outer = Math.sqrt(mx * mx + my * my + mz * mz);
      if (outer > 0) {
        g[0] = (Math.sign(px) * mx) / outer;
        g[1] = (Math.sign(py) * my) / outer;
        g[2] = (Math.sign(pz) * mz) / outer;
        return outer - round;
      }
      const m = Math.max(qx, qy, qz);
      g[0] = m === qx ? Math.sign(px) || 1 : 0;
      g[1] = m !== qx && m === qy ? Math.sign(py) || 1 : 0;
      g[2] = m !== qx && m !== qy ? Math.sign(pz) || 1 : 0;
      return m - round;
    },
    glsl: /* glsl */ `
float dfvnBoundSdf(vec3 p, out vec3 g) {
  vec3 c = p - vec3(${glslFloat(cx)}, ${glslFloat(cy)}, ${glslFloat(cz)});
  vec3 q = abs(c) - vec3(${glslFloat(bx)}, ${glslFloat(by)}, ${glslFloat(bz)});
  vec3 m = max(q, 0.0);
  float outer = length(m);
  if (outer > 0.0) { g = sign(c) * m / outer; return outer - ${glslFloat(round)}; }
  float mm = max(q.x, max(q.y, q.z));
  vec3 sc = vec3(c.x >= 0.0 ? 1.0 : -1.0, c.y >= 0.0 ? 1.0 : -1.0, c.z >= 0.0 ? 1.0 : -1.0);
  g = mm == q.x ? vec3(sc.x, 0.0, 0.0) : (mm == q.y ? vec3(0.0, sc.y, 0.0) : vec3(0.0, 0.0, sc.z));
  return mm - ${glslFloat(round)};
}
`,
  };
}

// ----------------------------------------------------------------------------------------------------------------
// Shared field parameters
// ----------------------------------------------------------------------------------------------------------------

const SCROLL_DIRS = [
  [0.31, 0.83, -0.46],
  [-0.72, 0.27, 0.64],
  [0.55, -0.48, 0.68],
];

function readVec3(v, def) {
  if (!v) return def;
  if (v.isVector3) return [v.x, v.y, v.z];
  return [v[0] ?? def[0], v[1] ?? def[1], v[2] ?? def[2]];
}

class NoiseFieldBase {
  constructor({
    frequency = 1,
    amplitude = 1,
    octaves = 1,
    lacunarity = 2,
    gain = 0.5,
    seed = 1,
    anisotropy = null,
    timeScale = 0,
    flow = null,
    flowOrigin = null,
    bound = null,
    boundWidth = 1,
  } = {}) {
    this.frequency = frequency;
    this.amplitude = amplitude;
    this.octaves = Math.max(1, Math.min(8, octaves | 0));
    this.lacunarity = lacunarity;
    this.gain = gain;
    this.seed = seed | 0;
    this.anisotropy = readVec3(anisotropy, [1, 1, 1]);
    this.timeScale = timeScale;
    this.flow = readVec3(flow, [0, 0, 0]);
    this.flowOrigin = readVec3(flowOrigin, [0, 0, 0]);
    /** `{ sdf(x, y, z, outGrad) => signedDistance }` (optionally `.glsl`), or null for unbounded noise. */
    this.bound = bound;
    this.boundWidth = boundWidth;
    this.seeds = [hashSeed(this.seed * 3 + 1), hashSeed(this.seed * 3 + 2), hashSeed(this.seed * 3 + 3)];
  }
}

const _p = new Float64Array(8);
const _bg = new Float64Array(3);
const _bg2 = new Float64Array(3);
const _q = new Float64Array(4);

// ----------------------------------------------------------------------------------------------------------------
// F7: cross product of two gradients
// ----------------------------------------------------------------------------------------------------------------

/**
 * Divergence-free vector noise v = (amplitude / frequency²) ∇f1 × ∇f2 (Bærentzen et al. 2025) with optional
 * implicit-surface bound (Eq. 13), anisotropic domain scaling, mean flow ramps and time evolution (noise domain
 * scrolling at `timeScale` noise units per second). Two fbm-with-gradient evaluations per sample.
 */
export class DivFreeNoiseField extends NoiseFieldBase {
  /**
   * @param {object} [opts]
   * @param {number} [opts.frequency=1] noise frequency (1 / world units)
   * @param {number} [opts.amplitude=1] velocity scale
   * @param {number} [opts.octaves=1] fbm octaves (1–8)
   * @param {number} [opts.seed=1]
   * @param {number[]|THREE.Vector3} [opts.anisotropy] per-axis frequency multipliers (e.g. `[1, 0.25, 1]` = tall eddies)
   * @param {number} [opts.timeScale=0] domain scroll speed for time evolution
   * @param {number[]|THREE.Vector3} [opts.flow] mean flow velocity added via linear ramps on f1, f2
   * @param {number[]|THREE.Vector3} [opts.flowOrigin] origin of the f2 ramp (put it at the obstacle centre)
   * @param {{ sdf(x:number, y:number, z:number, g:ArrayLike<number>): number, glsl?: string }} [opts.bound]
   * @param {number} [opts.boundWidth=1] distance over which f2 blends from the SDF to noise
   */
  constructor(opts = {}) {
    super(opts);
    this.evalsPerSample = 2;
    this.rampA = [0, 0, 0];
    this.rampB = [0, 0, 0];
    this.setFlow(this.flow);
    this.uniforms = {
      uDfvnFreq: { value: 1 },
      uDfvnAmp: { value: 1 },
      uDfvnLacunarity: { value: 2 },
      uDfvnGain: { value: 0.5 },
      uDfvnOctaves: { value: 1 },
      uDfvnSeedA: { value: 0 },
      uDfvnSeedB: { value: 0 },
      uDfvnAniso: { value: new THREE.Vector3() },
      uDfvnScrollA: { value: new THREE.Vector3() },
      uDfvnScrollB: { value: new THREE.Vector3() },
      uDfvnRampA: { value: new THREE.Vector3() },
      uDfvnRampB: { value: new THREE.Vector3() },
      uDfvnOrigin: { value: new THREE.Vector3() },
      uDfvnBoundWidth: { value: 1 },
      uDfvnTime: { value: 0 },
    };
    this.updateUniforms(0);
  }

  /**
   * Velocity scale of the noise. The f2 ramp carries 1/amplitude so that amplitude·(a × ramp2) = flow; assigning
   * `amplitude` recomputes the ramps, so the mean flow stays `flow` while only the noise part rescales.
   */
  get amplitude() {
    return this._amplitude;
  }

  set amplitude(v) {
    this._amplitude = v;
    if (this.rampB) this.setFlow(this.flow);
  }

  /** Sets the mean flow U: ramps a (unit ⟂ U) on f1 and (U × a)/amplitude on f2, so amplitude·a × ramp2 = U. */
  setFlow(flow) {
    const [ux, uy, uz] = readVec3(flow, [0, 0, 0]);
    this.flow = [ux, uy, uz];
    const len = Math.hypot(ux, uy, uz);
    if (len < 1e-12) {
      this.rampA.fill(0);
      this.rampB.fill(0);
      return this;
    }
    // a = normalize(U × e), e = axis least aligned with U.
    const ax = Math.abs(ux), ay = Math.abs(uy), az = Math.abs(uz);
    const ex = ax <= ay && ax <= az ? 1 : 0, ey = !ex && ay <= az ? 1 : 0, ez = !ex && !ey ? 1 : 0;
    let a0 = uy * ez - uz * ey, a1 = uz * ex - ux * ez, a2 = ux * ey - uy * ex;
    const al = Math.hypot(a0, a1, a2);
    a0 /= al; a1 /= al; a2 /= al;
    const inv = 1 / this.amplitude;
    this.rampA[0] = a0; this.rampA[1] = a1; this.rampA[2] = a2;
    this.rampB[0] = (uy * a2 - uz * a1) * inv;
    this.rampB[1] = (uz * a0 - ux * a2) * inv;
    this.rampB[2] = (ux * a1 - uy * a0) * inv;
    return this;
  }

  /** Noise potential i ∈ {0, 1} without the bound: writes [f, ∇f] (true world gradient) at out[o..o+3]. */
  _potential(i, x, y, z, t, out, o) {
    const f = this.frequency, an = this.anisotropy, sc = SCROLL_DIRS[i], ts = t * this.timeScale;
    const ramp = i === 0 ? this.rampA : this.rampB, org = this.flowOrigin;
    fbmNoise3(x * f * an[0] + ts * sc[0], y * f * an[1] + ts * sc[1], z * f * an[2] + ts * sc[2], this.seeds[i],
      this.octaves, this.lacunarity, this.gain, out, o);
    out[o] += f * (ramp[0] * (x - org[0]) + ramp[1] * (y - org[1]) + ramp[2] * (z - org[2]));
    out[o + 1] = f * (an[0] * out[o + 1] + ramp[0]);
    out[o + 2] = f * (an[1] * out[o + 2] + ramp[1]);
    out[o + 3] = f * (an[2] * out[o + 3] + ramp[2]);
  }

  /**
   * Evaluates both scalar functions: out = [f1, ∇f1 (3), f2, ∇f2 (3)] (length ≥ 8). f2 includes the Eq. 13 bound.
   */
  potentials(x, y, z, t, out) {
    this._potential(0, x, y, z, t, out, 0);
    this._potential(1, x, y, z, t, out, 4);
    const b = this.bound;
    if (b) {
      const d = b.sdf(x, y, z, _bg);
      const w = this.boundWidth;
      const s = Math.abs(d) / w;
      if (s < 1) {
        const a = s * s * s * (s * (s * 6 - 15) + 10);
        const da = (30 * s * s * (s - 1) * (s - 1) * Math.sign(d)) / w;
        const fr = this.frequency, df = d * fr, f2 = out[4];
        const k = (f2 - df) * da;
        out[4] = (1 - a) * df + a * f2;
        out[5] = (1 - a) * fr * _bg[0] + a * out[5] + k * _bg[0];
        out[6] = (1 - a) * fr * _bg[1] + a * out[6] + k * _bg[1];
        out[7] = (1 - a) * fr * _bg[2] + a * out[7] + k * _bg[2];
      }
    }
    return out;
  }

  /** Velocity at (x, y, z) and time t into `out[0..2]` (array-like); returns `out`. */
  sample(x, y, z, t, out) {
    const p = this.potentials(x, y, z, t, _p);
    const s = this.amplitude / (this.frequency * this.frequency);
    out[0] = s * (p[2] * p[7] - p[3] * p[6]);
    out[1] = s * (p[3] * p[5] - p[1] * p[7]);
    out[2] = s * (p[1] * p[6] - p[2] * p[5]);
    return out;
  }

  /**
   * Reprojects `pos[o..o+2]` onto the iso-values (tau1, tau2) of f1, f2 at time t with the minimum-norm Newton step
   * of Eq. 10–11 (J v = τ − f, v = Jᵀ(JJᵀ)⁻¹(τ − f)). Steps longer than `maxStep` are rejected (as in the official code).
   */
  reproject(pos, o, tau1, tau2, t, iterations = 1, maxStep = Infinity) {
    for (let it = 0; it < iterations; it++) {
      const p = this.potentials(pos[o], pos[o + 1], pos[o + 2], t, _p);
      const r1 = tau1 - p[0], r2 = tau2 - p[4];
      const a11 = p[1] * p[1] + p[2] * p[2] + p[3] * p[3];
      const a12 = p[1] * p[5] + p[2] * p[6] + p[3] * p[7];
      const a22 = p[5] * p[5] + p[6] * p[6] + p[7] * p[7];
      const det = a11 * a22 - a12 * a12;
      if (!(det > 1e-12 * a11 * a22)) return;
      const l1 = (a22 * r1 - a12 * r2) / det, l2 = (a11 * r2 - a12 * r1) / det;
      const dx = l1 * p[1] + l2 * p[5], dy = l1 * p[2] + l2 * p[6], dz = l1 * p[3] + l2 * p[7];
      if (dx * dx + dy * dy + dz * dz > maxStep * maxStep) return;
      pos[o] += dx;
      pos[o + 1] += dy;
      pos[o + 2] += dz;
    }
  }

  /** Writes the current parameters (and time t) into `uniforms` for `DIVFREE_NOISE_GLSL`. */
  updateUniforms(t = 0) {
    const u = this.uniforms, ts = this.timeScale;
    u.uDfvnFreq.value = this.frequency;
    u.uDfvnAmp.value = this.amplitude;
    u.uDfvnLacunarity.value = this.lacunarity;
    u.uDfvnGain.value = this.gain;
    u.uDfvnOctaves.value = this.octaves;
    u.uDfvnSeedA.value = this.seeds[0];
    u.uDfvnSeedB.value = this.seeds[1];
    u.uDfvnAniso.value.fromArray(this.anisotropy);
    u.uDfvnScrollA.value.fromArray(SCROLL_DIRS[0]).multiplyScalar(ts);
    u.uDfvnScrollB.value.fromArray(SCROLL_DIRS[1]).multiplyScalar(ts);
    u.uDfvnRampA.value.fromArray(this.rampA);
    u.uDfvnRampB.value.fromArray(this.rampB);
    u.uDfvnOrigin.value.fromArray(this.flowOrigin);
    u.uDfvnBoundWidth.value = this.boundWidth;
    u.uDfvnTime.value = t;
    return u;
  }

  /** Full GLSL for this field (bound SDF + `DIVFREE_NOISE_GLSL`); call `dfvnVelocity(p, uDfvnTime)` in a shader. */
  get glsl() {
    if (this.bound && !this.bound.glsl) throw new Error("DivFreeNoiseField.glsl: bound has no glsl SDF");
    return this.bound ? `#define DFVN_BOUND 1\n${this.bound.glsl}\n${DIVFREE_NOISE_GLSL}` : DIVFREE_NOISE_GLSL;
  }
}

// ----------------------------------------------------------------------------------------------------------------
// BF9 baseline: Bridson curl noise with distance-ramp boundary modulation
// ----------------------------------------------------------------------------------------------------------------

const _J = new Float64Array(9);
const _psi = new Float64Array(3);

/** Bridson et al. 2007 smooth ramp, odd, 0 at 0 and 1 for |r| ≥ 1; returns ramp and stores its derivative. */
function bridsonRamp(r, outD, k) {
  if (r >= 1) { outD[k] = 0; return 1; }
  const r2 = r * r;
  outD[k] = 15 / 8 - (30 / 8) * r2 + (15 / 8) * r2 * r2;
  return (15 / 8) * r - (10 / 8) * r2 * r + (3 / 8) * r2 * r2 * r;
}
const _rd = new Float64Array(1);

/**
 * Curl-noise baseline v = ∇ × ψ (Bridson et al. 2007): ψ = (amplitude / frequency)·(n1, n2, n3) + ½ flow × (x − flowOrigin),
 * bounded by ψ_c = α ψ + (1−α)(n̂·ψ) n̂ with α = ramp(|d| / boundWidth). Curl is analytic; the SDF Hessian–vector
 * product it needs is taken by central differences of the SDF gradient. Three fbm-with-gradient evaluations per sample.
 * Same constructor options and `sample()` contract as `DivFreeNoiseField`.
 */
export class BridsonCurlNoiseField extends NoiseFieldBase {
  constructor(opts = {}) {
    super(opts);
    this.evalsPerSample = 3;
  }

  sample(x, y, z, t, out) {
    const f = this.frequency, an = this.anisotropy, ts = t * this.timeScale, A = this.amplitude / f;
    const qx = x * f * an[0], qy = y * f * an[1], qz = z * f * an[2];
    const J = _J, psi = _psi;
    for (let i = 0; i < 3; i++) {
      const sc = SCROLL_DIRS[i];
      fbmNoise3(qx + ts * sc[0], qy + ts * sc[1], qz + ts * sc[2], this.seeds[i], this.octaves, this.lacunarity, this.gain, _q, 0);
      psi[i] = A * _q[0];
      J[i * 3] = A * f * an[0] * _q[1];
      J[i * 3 + 1] = A * f * an[1] * _q[2];
      J[i * 3 + 2] = A * f * an[2] * _q[3];
    }
    const U = this.flow;
    if (U[0] || U[1] || U[2]) {
      const org = this.flowOrigin, rx = x - org[0], ry = y - org[1], rz = z - org[2];
      psi[0] += 0.5 * (U[1] * rz - U[2] * ry);
      psi[1] += 0.5 * (U[2] * rx - U[0] * rz);
      psi[2] += 0.5 * (U[0] * ry - U[1] * rx);
      J[1] -= 0.5 * U[2]; J[2] += 0.5 * U[1];
      J[3] += 0.5 * U[2]; J[5] -= 0.5 * U[0];
      J[6] -= 0.5 * U[1]; J[7] += 0.5 * U[0];
    }
    // curl ψ = (∂ψz/∂y − ∂ψy/∂z, ∂ψx/∂z − ∂ψz/∂x, ∂ψy/∂x − ∂ψx/∂y)
    let vx = J[7] - J[5], vy = J[2] - J[6], vz = J[3] - J[1];
    const b = this.bound;
    if (b) {
      const d = b.sdf(x, y, z, _bg);
      const w = this.boundWidth;
      const s = Math.abs(d) / w;
      if (s < 1) {
        const nx = _bg[0], ny = _bg[1], nz = _bg[2];
        const alpha = bridsonRamp(s, _rd, 0);
        const ga = (_rd[0] * Math.sign(d)) / w; // ∇α = ga n̂
        // Jᵀ n̂ = Σ_i n_i ∇ψ_i
        let tx = nx * J[0] + ny * J[3] + nz * J[6];
        let ty = nx * J[1] + ny * J[4] + nz * J[7];
        let tz = nx * J[2] + ny * J[5] + nz * J[8];
        // H ψ by central differences of ∇d along ψ.
        const pl = Math.hypot(psi[0], psi[1], psi[2]);
        if (pl > 1e-12) {
          const h = (1e-4 * w) / pl;
          b.sdf(x + h * psi[0], y + h * psi[1], z + h * psi[2], _bg2);
          const ax = _bg2[0], ay = _bg2[1], az = _bg2[2];
          b.sdf(x - h * psi[0], y - h * psi[1], z - h * psi[2], _bg2);
          tx += (ax - _bg2[0]) / (2 * h);
          ty += (ay - _bg2[1]) / (2 * h);
          tz += (az - _bg2[2]) / (2 * h);
        }
        const om = 1 - alpha;
        // v = α curlψ + ∇α × ψ + (1−α)(Jᵀn̂ + Hψ) × n̂
        vx = alpha * vx + ga * (ny * psi[2] - nz * psi[1]) + om * (ty * nz - tz * ny);
        vy = alpha * vy + ga * (nz * psi[0] - nx * psi[2]) + om * (tz * nx - tx * nz);
        vz = alpha * vz + ga * (nx * psi[1] - ny * psi[0]) + om * (tx * ny - ty * nx);
      }
    }
    out[0] = vx;
    out[1] = vy;
    out[2] = vz;
    return out;
  }
}

// ----------------------------------------------------------------------------------------------------------------
// Particle advection + VfxSystem hook
// ----------------------------------------------------------------------------------------------------------------

const _k1 = new Float64Array(3);
const _k2 = new Float64Array(3);
const _k3 = new Float64Array(3);
const _tau = new Float64Array(8);

/**
 * Stores each point's iso-values (f1, f2) of an F7 field into `iso[2i], iso[2i+1]` — the streamline it lies on.
 * Pass `iso` to `advectPoints` to keep reprojecting onto the same streamline across calls (steady fields only).
 */
export function computeIsoValues(field, pos, count, t, iso, stride = 3, offset = 0) {
  for (let i = 0; i < count; i++) {
    const o = offset + i * stride;
    field.potentials(pos[o], pos[o + 1], pos[o + 2], t, _tau);
    iso[2 * i] = _tau[0];
    iso[2 * i + 1] = _tau[4];
  }
  return iso;
}

/**
 * Advects `count` points stored in `pos` (stride `stride`, starting at `offset`) through `field` for `dt` seconds,
 * with the field frozen at time `t`. Euler / RK2 (midpoint) / RK3 (Kutta) substeps. For fields with `reproject()`
 * (F7) every substep is followed by the paper's iso-contour reprojection onto the point's streamline: the iso-values
 * are taken from `iso` (see `computeIsoValues`, persistent across calls for steady fields) or, without `iso`, from
 * the point's position at the start of this call. Reprojection steps longer than half the substep are rejected.
 * @param {{ sample(x:number, y:number, z:number, t:number, out:ArrayLike<number>): ArrayLike<number> }} field
 * @param {Float32Array|Float64Array} pos
 */
export function advectPoints(field, pos, count, t, dt, {
  order = 2,
  substeps = 1,
  reproject = true,
  reprojectIters = 1,
  iso = null,
  strength = 1,
  stride = 3,
  offset = 0,
} = {}) {
  const h = (dt * strength) / substeps;
  const rep = reproject && typeof field.reproject === "function";
  const reprojectFrac = 0.5;
  for (let i = 0; i < count; i++) {
    const o = offset + i * stride;
    let tau1 = 0, tau2 = 0;
    if (rep) {
      if (iso) {
        tau1 = iso[2 * i];
        tau2 = iso[2 * i + 1];
      } else {
        field.potentials(pos[o], pos[o + 1], pos[o + 2], t, _tau);
        tau1 = _tau[0];
        tau2 = _tau[4];
      }
    }
    for (let s = 0; s < substeps; s++) {
      const x = pos[o], y = pos[o + 1], z = pos[o + 2];
      field.sample(x, y, z, t, _k1);
      if (order >= 3) {
        field.sample(x + 0.5 * h * _k1[0], y + 0.5 * h * _k1[1], z + 0.5 * h * _k1[2], t, _k2);
        field.sample(x + h * (2 * _k2[0] - _k1[0]), y + h * (2 * _k2[1] - _k1[1]), z + h * (2 * _k2[2] - _k1[2]), t, _k3);
        pos[o] = x + (h / 6) * (_k1[0] + 4 * _k2[0] + _k3[0]);
        pos[o + 1] = y + (h / 6) * (_k1[1] + 4 * _k2[1] + _k3[1]);
        pos[o + 2] = z + (h / 6) * (_k1[2] + 4 * _k2[2] + _k3[2]);
      } else if (order === 2) {
        field.sample(x + 0.5 * h * _k1[0], y + 0.5 * h * _k1[1], z + 0.5 * h * _k1[2], t, _k2);
        pos[o] = x + h * _k2[0];
        pos[o + 1] = y + h * _k2[1];
        pos[o + 2] = z + h * _k2[2];
      } else {
        pos[o] = x + h * _k1[0];
        pos[o + 1] = y + h * _k1[1];
        pos[o + 2] = z + h * _k1[2];
      }
      if (rep) {
        const sx = pos[o] - x, sy = pos[o + 1] - y, sz = pos[o + 2] - z;
        field.reproject(pos, o, tau1, tau2, t, reprojectIters, reprojectFrac * Math.sqrt(sx * sx + sy * sy + sz * sz));
      }
    }
  }
}

/**
 * Drives `SpriteLayer.pos` of the given VfxSystem layers through a divergence-free (or curl-noise) field each frame
 * via `vfxSystem.addUpdater`. The flow displacement is added on top of the layer's own velocity integration.
 * @param {{ addUpdater(fn: (sys: any, dt: number) => void): () => void, layers?: Record<string, any> }} vfxSystem
 * @param {{ layers: Array<string | { pos: Float32Array, n: number }>, field: DivFreeNoiseField | BridsonCurlNoiseField,
 *   strength?: number, order?: number, substeps?: number, reproject?: boolean, timeScale?: number }} opts
 * @returns {() => void} detach
 */
export function attachDivFreeFlow(vfxSystem, { layers, field, strength = 1, order = 2, substeps = 1, reproject = true, timeScale = 1 }) {
  const list = (Array.isArray(layers) ? layers : [layers]).map((l) => (typeof l === "string" ? vfxSystem.layers[l] : l)).filter(Boolean);
  const opts = { order, substeps, reproject, strength, stride: 3, offset: 0, reprojectIters: 1 };
  let time = 0;
  const fn = (_sys, dt) => {
    if (!(dt > 0)) return;
    for (let i = 0; i < list.length; i++) {
      const layer = list[i];
      if (layer.n > 0) advectPoints(field, layer.pos, layer.n, time, dt, opts);
    }
    time += dt * timeScale;
  };
  return vfxSystem.addUpdater(fn);
}

// ----------------------------------------------------------------------------------------------------------------
// GLSL (ES 3.00) — identical field for GPU particles / shaders
// ----------------------------------------------------------------------------------------------------------------

/**
 * GLSL chunk computing the same field as `DivFreeNoiseField`. Uniforms come from `field.uniforms`
 * (`field.updateUniforms(t)`); with a bound, prepend `#define DFVN_BOUND 1` and a `float dfvnBoundSdf(vec3, out vec3)`
 * definition (use `field.glsl`, which does both). API: `vec4 dfvnNoised(vec3, uint)`, `vec4 dfvnFbm(vec3, uint)`,
 * `void dfvnPotentials(vec3 p, float t, out vec4 f1, out vec4 f2)`, `vec3 dfvnVelocity(vec3 p, float t)`.
 */
export const DIVFREE_NOISE_GLSL = /* glsl */ `
uniform float uDfvnFreq;
uniform float uDfvnAmp;
uniform float uDfvnLacunarity;
uniform float uDfvnGain;
uniform int uDfvnOctaves;
uniform uint uDfvnSeedA;
uniform uint uDfvnSeedB;
uniform vec3 uDfvnAniso;
uniform vec3 uDfvnScrollA;
uniform vec3 uDfvnScrollB;
uniform vec3 uDfvnRampA;
uniform vec3 uDfvnRampB;
uniform vec3 uDfvnOrigin;
uniform float uDfvnBoundWidth;
uniform float uDfvnTime;

uint dfvnMix(uint h) {
  h ^= h >> 16u; h *= 0x7feb352du; h ^= h >> 15u; h *= 0x846ca68bu; h ^= h >> 16u;
  return h;
}
vec3 dfvnGrad(ivec3 c, uint seed) {
  uvec3 u = uvec3(c);
  uint h = dfvnMix((u.x * 0x8da6b343u) ^ (u.y * 0xd8163841u) ^ (u.z * 0xcb1ab31fu) ^ seed);
  return vec3(float(h & 1023u), float((h >> 10u) & 1023u), float((h >> 20u) & 1023u)) * (2.0 / 1023.0) - 1.0;
}
// Quintic gradient noise with analytic derivatives (after Inigo Quilez "noised", MIT, as used by the F7 shaders).
vec4 dfvnNoised(vec3 x, uint seed) {
  vec3 fl = floor(x);
  ivec3 i = ivec3(fl);
  vec3 f = x - fl;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec3 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec3 ga = dfvnGrad(i + ivec3(0, 0, 0), seed);
  vec3 gb = dfvnGrad(i + ivec3(1, 0, 0), seed);
  vec3 gc = dfvnGrad(i + ivec3(0, 1, 0), seed);
  vec3 gd = dfvnGrad(i + ivec3(1, 1, 0), seed);
  vec3 ge = dfvnGrad(i + ivec3(0, 0, 1), seed);
  vec3 gf = dfvnGrad(i + ivec3(1, 0, 1), seed);
  vec3 gg = dfvnGrad(i + ivec3(0, 1, 1), seed);
  vec3 gh = dfvnGrad(i + ivec3(1, 1, 1), seed);
  float va = dot(ga, f - vec3(0.0, 0.0, 0.0));
  float vb = dot(gb, f - vec3(1.0, 0.0, 0.0));
  float vc = dot(gc, f - vec3(0.0, 1.0, 0.0));
  float vd = dot(gd, f - vec3(1.0, 1.0, 0.0));
  float ve = dot(ge, f - vec3(0.0, 0.0, 1.0));
  float vf = dot(gf, f - vec3(1.0, 0.0, 1.0));
  float vg = dot(gg, f - vec3(0.0, 1.0, 1.0));
  float vh = dot(gh, f - vec3(1.0, 1.0, 1.0));
  float k7 = -va + vb + vc - vd + ve - vf - vg + vh;
  return vec4(
    va + u.x * (vb - va) + u.y * (vc - va) + u.z * (ve - va) + u.x * u.y * (va - vb - vc + vd) +
      u.y * u.z * (va - vc - ve + vg) + u.z * u.x * (va - vb - ve + vf) + k7 * u.x * u.y * u.z,
    ga + u.x * (gb - ga) + u.y * (gc - ga) + u.z * (ge - ga) + u.x * u.y * (ga - gb - gc + gd) +
      u.y * u.z * (ga - gc - ge + gg) + u.z * u.x * (ga - gb - ge + gf) + (-ga + gb + gc - gd + ge - gf - gg + gh) * u.x * u.y * u.z +
      du * (vec3(vb, vc, ve) - va + u.yzx * vec3(va - vb - vc + vd, va - vc - ve + vg, va - vb - ve + vf) +
        u.zxy * vec3(va - vb - ve + vf, va - vb - vc + vd, va - vc - ve + vg) + u.yzx * u.zxy * k7));
}
vec4 dfvnFbm(vec3 q, uint seed) {
  vec4 acc = vec4(0.0);
  float amp = 1.0, fr = 1.0;
  for (int o = 0; o < 8; o++) {
    if (o >= uDfvnOctaves) break;
    vec4 n = dfvnNoised(q * fr, seed + uint(o) * 0x9e3779b9u);
    acc.x += amp * n.x;
    acc.yzw += amp * fr * n.yzw;
    amp *= uDfvnGain;
    fr *= uDfvnLacunarity;
  }
  return acc;
}
vec4 dfvnPotential(vec3 p, float t, uint seed, vec3 scroll, vec3 ramp) {
  vec4 n = dfvnFbm(p * uDfvnFreq * uDfvnAniso + t * scroll, seed);
  return vec4(n.x + uDfvnFreq * dot(ramp, p - uDfvnOrigin), uDfvnFreq * (uDfvnAniso * n.yzw + ramp));
}
#ifdef DFVN_BOUND
float dfvnBoundSdf(vec3 p, out vec3 g);
#endif
void dfvnPotentials(vec3 p, float t, out vec4 f1, out vec4 f2) {
  f1 = dfvnPotential(p, t, uDfvnSeedA, uDfvnScrollA, uDfvnRampA);
  f2 = dfvnPotential(p, t, uDfvnSeedB, uDfvnScrollB, uDfvnRampB);
#ifdef DFVN_BOUND
  vec3 dg;
  float d = dfvnBoundSdf(p, dg);
  float s = abs(d) / uDfvnBoundWidth;
  if (s < 1.0) {
    float a = s * s * s * (s * (s * 6.0 - 15.0) + 10.0);
    float da = 30.0 * s * s * (s - 1.0) * (s - 1.0) * sign(d) / uDfvnBoundWidth;
    float df = d * uDfvnFreq;
    float k = (f2.x - df) * da;
    f2 = vec4((1.0 - a) * df + a * f2.x, (1.0 - a) * uDfvnFreq * dg + a * f2.yzw + k * dg);
  }
#endif
}
vec3 dfvnVelocity(vec3 p, float t) {
  vec4 f1, f2;
  dfvnPotentials(p, t, f1, f2);
  return uDfvnAmp / (uDfvnFreq * uDfvnFreq) * cross(f1.yzw, f2.yzw);
}
`;
