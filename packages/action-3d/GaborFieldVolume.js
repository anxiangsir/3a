// Gabor Fields: volumes as mixtures of anisotropic Gabor kernels (Gaussian envelope x planar cosine wave) with
// orientation-selective, frequency-band level of detail by pruning kernels (no refit, no extra storage, smooth
// transitions), stochastic frequency / orientation selection per ray, Gabor-noise procedural clouds, and the plain
// Gaussian-mixture baseline. WebGL2 port: kernels live in float textures, a uniform grid of per-cell kernel lists
// replaces the OptiX BVH, and a fragment shader walks the grid (3D DDA) integrating every kernel over each cell
// segment in closed form (complex erf) for segment-based emission/absorption + single scattering.
//
// Implements:
// - J. Condor, N. Hermann, M. A. Yurtsever, P. Didyk. "Gabor Fields: Orientation-Selective Level-of-Detail for
//   Volume Rendering". ACM TOG 45(4), 2026. https://doi.org/10.1145/3811369 (arXiv 2602.05081). Eq. 6 kernel,
//   eq. 8-11 closed-form line integrals, eq. 15 adaptive extent, sec. 4.5 / tables 5-6 stochastic Laplacian and
//   orientation-selective selection, sec. 7.1 per-ray frequency threshold with stochastic smoothing, sec. 7.3
//   procedural clouds (Gaussian chunk + Gabor kernels on a jittered surface grid, Maxwell scales, chunk tree),
//   "Zero NEE" shadow rays against the Gaussian base only. Reference code (MIT, (c) 2026 Graphics Group @ USI):
//   https://github.com/Arcanous98/gabor_fields - this file is a from-paper reimplementation, no code copied.
// - Baseline (BV5): J. Condor et al. "Don't Splat your Gaussians: Volumetric Ray-Traced Primitives for Modeling
//   and Rendering Scattering and Emissive Media". ACM TOG 44(1), 2025. https://doi.org/10.1145/3711853
//   (Gaussian kernels = zero-frequency Gabors through the same renderer).
import * as THREE from "three";

const SQRT_8PI3 = Math.sqrt(8 * Math.PI * Math.PI * Math.PI);
const SQRT_PI_2 = Math.sqrt(Math.PI / 2);
const MAX_LEVELS = 4;
const MAX_BINS = 8;
const KERNELS_PER_ROW = 512;
const KERNEL_TEXELS = 5;
const PHI = (1 + Math.sqrt(5)) / 2;

const _q = new THREE.Quaternion();
const _m3 = new THREE.Matrix3();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _inv = new THREE.Matrix4();

/** Abramowitz & Stegun 7.1.26 real erf (|error| < 1.5e-7); mirrored exactly by the GLSL `gfErf`. */
export function erfApprox(x) {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

const _erfOut = new Float64Array(2);
/**
 * `exp(-y^2) * erf(x + i y)` (complex) via the Abramowitz & Stegun 7.1.29 series, written so every term stays
 * bounded (the `exp(y^2)` growth of erf cancels the Gabor attenuation `exp(-Omega^2 / 2)` analytically).
 * Returns a shared `Float64Array [re, im]`.
 */
export function scaledComplexErf(x, y, out = _erfOut) {
  const ey2 = Math.exp(-y * y);
  const exy = Math.exp(-x * x - y * y);
  const xy = x * y;
  const sxy = Math.sin(xy);
  const sinc1 = Math.abs(xy) < 1e-6 ? 1 : sxy / xy;
  const sinc2 = Math.abs(xy) < 1e-6 ? 1 : Math.sin(2 * xy) / (2 * xy);
  let re = ey2 * erfApprox(x) + exy * (y / Math.PI) * sinc1 * sxy;
  let im = exy * (y / Math.PI) * sinc2;
  const c2 = Math.cos(2 * xy);
  const s2 = Math.sin(2 * xy);
  const ay = Math.abs(y);
  const x2 = x * x;
  for (let n = 1; n <= 24; n++) {
    const h = 0.5 * n;
    if (h > ay + 5.5) break;
    const ep = Math.exp(-x2 - (h - y) * (h - y));
    const em = Math.exp(-x2 - (h + y) * (h + y));
    const C = 0.5 * (ep + em); // e^{-x^2 - y^2 - n^2/4} cosh(n y)
    const S = 0.5 * (ep - em); // e^{-x^2 - y^2 - n^2/4} sinh(n y)
    const D = Math.exp(-x2 - y * y - h * h) * 2 * x;
    const inv = (2 / Math.PI) / (n * n + 4 * x2);
    re += (D - 2 * x * C * c2 + n * S * s2) * inv;
    im += (2 * x * C * s2 + n * S * c2) * inv;
  }
  out[0] = re;
  out[1] = im;
  return out;
}

function gaussRandom(rng) {
  const u = Math.max(1e-12, rng());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** Maxwell-distributed sample with scale `a` (norm of a 3D standard normal times `a`), paper sec. 7.3. */
export function sampleMaxwell(rng, a = 1) {
  const x = gaussRandom(rng), y = gaussRandom(rng), z = gaussRandom(rng);
  return a * Math.sqrt(x * x + y * y + z * z);
}

function randomQuaternion(rng, out) {
  const u1 = rng(), u2 = rng() * 2 * Math.PI, u3 = rng() * 2 * Math.PI;
  const a = Math.sqrt(1 - u1), b = Math.sqrt(u1);
  return out.set(a * Math.sin(u2), a * Math.cos(u2), b * Math.sin(u3), b * Math.cos(u3));
}

function vec3Of(v, i) {
  if (!v) return 0;
  if (v.isVector3) return i === 0 ? v.x : i === 1 ? v.y : v.z;
  return v[i];
}

/**
 * CPU container of anisotropic Gabor kernels `g(x) = alpha / sqrt(8 pi^3 |Sigma|) exp(-1/2 (x-mu)^T Sigma^-1 (x-mu))
 * cos(omega . (x-mu))` (paper eq. 6). `omega = 0` is a Gaussian. Struct-of-arrays, grows on demand.
 */
export class GaborKernelMixture {
  constructor(capacity = 64) {
    this.count = 0;
    this._alloc(Math.max(1, capacity));
  }

  _alloc(cap) {
    const fields = [["mu", 3], ["scale", 3], ["quat", 4], ["omega", 3], ["weight", 1], ["whiten", 9], ["kw", 3], ["aN", 1]];
    for (const [name, k] of fields) {
      const a = new Float32Array(cap * k);
      if (this[name]) a.set(this[name].subarray(0, this.count * k));
      this[name] = a;
    }
    this.capacity = cap;
  }

  /**
   * Adds one kernel. `position`, `scale` (principal std-devs) and `rotation` (THREE.Quaternion or [x,y,z,w]).
   * Modulation: `omega` (world-space angular frequency vector) or scalar `frequency` with the paper's envelope-relative
   * diagonal orientation `omega = R S^-1 (f, f, f)`. Weight: `weight` (alpha, integral mass) or `amplitude`
   * (peak density, `alpha = amplitude * sqrt(8 pi^3 |Sigma|)`). Returns the kernel index.
   */
  add({ position, scale = [0.1, 0.1, 0.1], rotation = null, omega = null, frequency = 0, weight = null, amplitude = 1 } = {}) {
    if (this.count >= this.capacity) this._alloc(this.capacity * 2);
    const i = this.count++;
    for (let j = 0; j < 3; j++) {
      this.mu[i * 3 + j] = vec3Of(position, j);
      this.scale[i * 3 + j] = Math.max(1e-6, typeof scale === "number" ? scale : vec3Of(scale, j));
    }
    if (rotation?.isQuaternion) _q.copy(rotation).normalize();
    else if (rotation) _q.set(rotation[0], rotation[1], rotation[2], rotation[3]).normalize();
    else _q.identity();
    this.quat[i * 4] = _q.x; this.quat[i * 4 + 1] = _q.y; this.quat[i * 4 + 2] = _q.z; this.quat[i * 4 + 3] = _q.w;
    const s0 = this.scale[i * 3], s1 = this.scale[i * 3 + 1], s2 = this.scale[i * 3 + 2];
    if (omega) {
      for (let j = 0; j < 3; j++) this.omega[i * 3 + j] = vec3Of(omega, j);
    } else {
      _v.set(frequency / s0, frequency / s1, frequency / s2).applyQuaternion(_q);
      this.omega[i * 3] = _v.x; this.omega[i * 3 + 1] = _v.y; this.omega[i * 3 + 2] = _v.z;
    }
    const det = s0 * s1 * s2;
    this.weight[i] = weight ?? amplitude * SQRT_8PI3 * det;
    this._derive(i);
    return i;
  }

  _derive(i) {
    _q.set(this.quat[i * 4], this.quat[i * 4 + 1], this.quat[i * 4 + 2], this.quat[i * 4 + 3]);
    const R = _m3.setFromMatrix4(_inv.makeRotationFromQuaternion(_q)).elements; // column-major
    const s = [this.scale[i * 3], this.scale[i * 3 + 1], this.scale[i * 3 + 2]];
    const om = [this.omega[i * 3], this.omega[i * 3 + 1], this.omega[i * 3 + 2]];
    // Whitening W = S^-1 R^T (row a = local axis a / s_a); k_W = S R^T omega (eq. 11).
    for (let a = 0; a < 3; a++) {
      const ax = R[a * 3], ay = R[a * 3 + 1], az = R[a * 3 + 2];
      this.whiten[i * 9 + a * 3] = ax / s[a];
      this.whiten[i * 9 + a * 3 + 1] = ay / s[a];
      this.whiten[i * 9 + a * 3 + 2] = az / s[a];
      this.kw[i * 3 + a] = s[a] * (ax * om[0] + ay * om[1] + az * om[2]);
    }
    this.aN[i] = this.weight[i] / (SQRT_8PI3 * s[0] * s[1] * s[2]);
  }

  /** True when kernel `i` carries a harmonic modulation (a Gabor, not a Gaussian). */
  isGabor(i) {
    return this.omega[i * 3] !== 0 || this.omega[i * 3 + 1] !== 0 || this.omega[i * 3 + 2] !== 0;
  }

  /** Number of zero-frequency kernels (the low-pass Gaussian base). */
  get gaussianCount() {
    let n = 0;
    for (let i = 0; i < this.count; i++) if (!this.isGabor(i)) n++;
    return n;
  }

  /** Kernel value (including its weight) at a point. */
  kernelValue(i, x, y, z) {
    const W = this.whiten, o = i * 9;
    const px = x - this.mu[i * 3], py = y - this.mu[i * 3 + 1], pz = z - this.mu[i * 3 + 2];
    const a = W[o] * px + W[o + 1] * py + W[o + 2] * pz;
    const b = W[o + 3] * px + W[o + 4] * py + W[o + 5] * pz;
    const c = W[o + 6] * px + W[o + 7] * py + W[o + 8] * pz;
    const ph = this.omega[i * 3] * px + this.omega[i * 3 + 1] * py + this.omega[i * 3 + 2] * pz;
    return this.aN[i] * Math.exp(-0.5 * (a * a + b * b + c * c)) * Math.cos(ph);
  }

  /** Extinction field (eq. 1) at a point; brute force over all kernels (CPU reference / tests). */
  density(x, y, z) {
    let d = 0;
    for (let i = 0; i < this.count; i++) d += this.kernelValue(i, x, y, z);
    return d;
  }

  /**
   * Closed-form integral of kernel `i` along `o + t d` (|d| = 1) for `t in [t0, t1]` (paper eq. 9-11): in whitened
   * space `u = |W d| t + b`, the integral is `aN / |W d| exp(-(c - b^2) / 2) sqrt(pi/2) Re[e^{i(d_k - Omega b)}
   * e^{-Omega^2/2} (erf(z1) - erf(z0))]` with `z = (u - i Omega) / sqrt 2`.
   */
  segmentIntegral(i, ox, oy, oz, dx, dy, dz, t0, t1) {
    const W = this.whiten, o = i * 9;
    const px = ox - this.mu[i * 3], py = oy - this.mu[i * 3 + 1], pz = oz - this.mu[i * 3 + 2];
    const p0 = W[o] * px + W[o + 1] * py + W[o + 2] * pz;
    const p1 = W[o + 3] * px + W[o + 4] * py + W[o + 5] * pz;
    const p2 = W[o + 6] * px + W[o + 7] * py + W[o + 8] * pz;
    let v0 = W[o] * dx + W[o + 1] * dy + W[o + 2] * dz;
    let v1 = W[o + 3] * dx + W[o + 4] * dy + W[o + 5] * dz;
    let v2 = W[o + 6] * dx + W[o + 7] * dy + W[o + 8] * dz;
    const len = Math.hypot(v0, v1, v2);
    v0 /= len; v1 /= len; v2 /= len;
    const k0 = this.kw[i * 3], k1 = this.kw[i * 3 + 1], k2 = this.kw[i * 3 + 2];
    const b = p0 * v0 + p1 * v1 + p2 * v2;
    const c = p0 * p0 + p1 * p1 + p2 * p2;
    const perp = c - b * b;
    const u0 = t0 * len + b, u1 = t1 * len + b;
    if (perp > 25 || u1 < -5 || u0 > 5) return 0;
    const Om = k0 * v0 + k1 * v1 + k2 * v2;
    const dk = k0 * p0 + k1 * p1 + k2 * p2;
    const pre = (this.aN[i] / len) * Math.exp(-0.5 * perp);
    if (u1 - u0 < 1e-3) {
      // Paper sec. 4.4: midpoint rule for tiny whitened segments.
      const um = 0.5 * (u0 + u1);
      return pre * Math.exp(-0.5 * um * um) * Math.cos(dk - Om * b + Om * um) * (u1 - u0);
    }
    const phase = dk - Om * b;
    // Omega == 0: the complex-series terms vanish exactly, use the real erf.
    if (Om === 0) return pre * SQRT_PI_2 * Math.cos(phase) * (erfApprox(u1 * Math.SQRT1_2) - erfApprox(u0 * Math.SQRT1_2));
    const y = -Om * Math.SQRT1_2;
    scaledComplexErf(u1 * Math.SQRT1_2, y);
    const r1 = _erfOut[0], i1 = _erfOut[1];
    scaledComplexErf(u0 * Math.SQRT1_2, y);
    return pre * SQRT_PI_2 * (Math.cos(phase) * (r1 - _erfOut[0]) - Math.sin(phase) * (i1 - _erfOut[1]));
  }

  /** Sum of `segmentIntegral` over all kernels (optionally only those where `filter(i)` is true). */
  opticalDepth(ox, oy, oz, dx, dy, dz, t0, t1, filter = null) {
    let tau = 0;
    for (let i = 0; i < this.count; i++) if (!filter || filter(i)) tau += this.segmentIntegral(i, ox, oy, oz, dx, dy, dz, t0, t1);
    return tau;
  }

  /** Whitened truncation radius of kernel `i`: 3 sigma, or the paper's adaptive extent (eq. 15) when `epsilon > 0`. */
  extent(i, epsilon = 0, maxExtent = 3) {
    if (!(epsilon > 0)) return maxExtent;
    const det = this.scale[i * 3] * this.scale[i * 3 + 1] * this.scale[i * 3 + 2];
    const k2 = this.kw[i * 3] ** 2 + this.kw[i * 3 + 1] ** 2 + this.kw[i * 3 + 2] ** 2;
    const e2 = 2 * Math.log(Math.abs(this.weight[i]) / (2 * Math.PI * epsilon * det)) - k2;
    return Math.min(maxExtent, Math.sqrt(Math.max(0.25, e2)));
  }

  /** World-space AABB half extents of kernel `i` at whitened radius `E` (written into `out` [hx, hy, hz]). */
  halfExtents(i, E, out) {
    _q.set(this.quat[i * 4], this.quat[i * 4 + 1], this.quat[i * 4 + 2], this.quat[i * 4 + 3]);
    const R = _m3.setFromMatrix4(_inv.makeRotationFromQuaternion(_q)).elements;
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let a = 0; a < 3; a++) {
        const r = R[a * 3 + j] * this.scale[i * 3 + a];
        s += r * r;
      }
      out[j] = E * Math.sqrt(s);
    }
    return out;
  }

  /** Bounding box of all kernels at whitened radius `E` (default 3 sigma). */
  computeBounds(target = new THREE.Box3(), E = 3) {
    target.makeEmpty();
    const h = [0, 0, 0];
    for (let i = 0; i < this.count; i++) {
      this.halfExtents(i, E, h);
      _v.set(this.mu[i * 3] - h[0], this.mu[i * 3 + 1] - h[1], this.mu[i * 3 + 2] - h[2]);
      _w.set(this.mu[i * 3] + h[0], this.mu[i * 3 + 1] + h[1], this.mu[i * 3 + 2] + h[2]);
      target.expandByPoint(_v).expandByPoint(_w);
    }
    return target;
  }
}

/**
 * Paper sec. 7.3 procedural cloud: a tree of cloud chunks. Each chunk is one Gaussian (the cloud core) plus Gabor
 * kernels placed at a random position inside every cell of a grid on the chunk surface (Gabor-noise style), with
 * uniformly random frequency and orientation and Maxwell-distributed scales; child chunks sit uniformly at random on
 * the surface with Maxwell-distributed radii. Appends to (and returns) `mixture`.
 */
export function generateProceduralCloud(mixture = new GaborKernelMixture(256), {
  rng = Math.random,
  center = [0, 0, 0],
  radius = 1,
  depth = 2,
  children = 5,
  surfaceGrid = [4, 8],
  frequency = [0.9, 1.8],
  gaborScale = 0.22,
  gaborAmplitude = 0.55,
  density = 1,
  flatten = 0.7,
  baseAnisotropy = 0.15,
} = {}) {
  const cx = vec3Of(center, 0), cy = vec3Of(center, 1), cz = vec3Of(center, 2);
  const sBase = 0.5 * radius;
  const ax = sBase * (1 + baseAnisotropy * (rng() - 0.5) * 2);
  const az = sBase * (1 + baseAnisotropy * (rng() - 0.5) * 2);
  const ay = sBase * flatten;
  mixture.add({ position: [cx, cy, cz], scale: [ax, ay, az], rotation: _q.setFromAxisAngle(_v.set(0, 1, 0), rng() * Math.PI * 2).toArray(), amplitude: density });
  const [nt, np] = surfaceGrid;
  const rot = new THREE.Quaternion();
  for (let a = 0; a < nt; a++) {
    for (let b = 0; b < np; b++) {
      // Equal-area (cos theta, phi) grid cell, jittered position inside the cell.
      const ct = 1 - 2 * (a + rng()) / nt;
      const st = Math.sqrt(Math.max(0, 1 - ct * ct));
      const ph = 2 * Math.PI * (b + rng()) / np;
      const rs = 0.75 + 0.25 * rng();
      const px = st * Math.cos(ph) * rs * ax * 2, py = ct * rs * ay * 2, pz = st * Math.sin(ph) * rs * az * 2;
      const base = Math.exp(-0.5 * ((px / ax) ** 2 + (py / ay) ** 2 + (pz / az) ** 2));
      const sm = gaborScale * radius / 1.6;
      const sc = [sampleMaxwell(rng, sm) + 0.02 * radius, sampleMaxwell(rng, sm) + 0.02 * radius, sampleMaxwell(rng, sm) + 0.02 * radius];
      const f = frequency[0] + (frequency[1] - frequency[0]) * rng();
      mixture.add({
        position: [cx + px, cy + py, cz + pz],
        scale: sc,
        rotation: randomQuaternion(rng, rot),
        frequency: f,
        amplitude: density * gaborAmplitude * Math.max(0.35, base),
      });
    }
  }
  if (depth > 0) {
    for (let k = 0; k < children; k++) {
      // Uniform on the (upper-biased) chunk surface.
      const ct = 1 - 1.5 * rng();
      const st = Math.sqrt(Math.max(0, 1 - ct * ct));
      const ph = 2 * Math.PI * rng();
      const rr = radius * Math.min(0.75, Math.max(0.25, sampleMaxwell(rng, 0.27)));
      generateProceduralCloud(mixture, {
        rng,
        center: [cx + st * Math.cos(ph) * ax * 1.7, cy + ct * ay * 1.7, cz + st * Math.sin(ph) * az * 1.7],
        radius: rr,
        depth: depth - 1,
        children: Math.max(1, children - 2),
        surfaceGrid: [Math.max(2, nt - 1), Math.max(3, np - 2)],
        frequency: [frequency[0] * 1.15, frequency[1] * 1.15],
        gaborScale,
        gaborAmplitude,
        density,
        flatten: Math.min(1, flatten + 0.15),
        baseAnisotropy,
      });
    }
  }
  return mixture;
}

/** Scatters `count` procedural clouds over a box `[-size/2, size/2]` (radius range `radius`). Returns one mixture. */
export function generateCloudField({ rng = Math.random, count = 12, size = [16, 2, 16], radius = [0.6, 1.4], depth = 1, ...cloud } = {}) {
  const mixture = new GaborKernelMixture(count * 128);
  for (let i = 0; i < count; i++) {
    generateProceduralCloud(mixture, {
      rng,
      ...cloud,
      depth,
      center: [(rng() - 0.5) * size[0], (rng() - 0.5) * size[1], (rng() - 0.5) * size[2]],
      radius: radius[0] + (radius[1] - radius[0]) * rng(),
    });
  }
  return mixture;
}

function blur3D(src, n, sigma) {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const w = new Float32Array(2 * r + 1);
  let ws = 0;
  for (let k = -r; k <= r; k++) ws += (w[k + r] = Math.exp(-0.5 * (k / sigma) ** 2));
  for (let k = 0; k < w.length; k++) w[k] /= ws;
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  const strides = [1, n, n * n];
  for (const st of strides) {
    for (let i = 0; i < a.length; i++) {
      const c = Math.floor(i / st) % n;
      let s = 0;
      for (let k = -r; k <= r; k++) {
        const cc = c + k;
        if (cc >= 0 && cc < n) s += w[k + r] * a[i + k * st];
      }
      b[i] = s;
    }
    [a, b] = [b, a];
  }
  return a;
}

/**
 * Evaluates a grid-fit parameter block (`[mx,my,mz, ln sx, ln sy, ln sz, ox,oy,oz, A]` per kernel, axis-aligned
 * envelopes, peak amplitude `A`) on an `n^3` voxel grid over `[lo, hi]^3`, accumulating into `out`.
 */
function rasterizeParams(P, first, last, n, lo, h, out) {
  for (let k = first; k < last; k++) {
    const o = k * 10;
    const mx = P[o], my = P[o + 1], mz = P[o + 2];
    const sx = Math.exp(P[o + 3]), sy = Math.exp(P[o + 4]), sz = Math.exp(P[o + 5]);
    const ox = P[o + 6], oy = P[o + 7], oz = P[o + 8], A = P[o + 9];
    const x0 = Math.max(0, Math.floor((mx - 3 * sx - lo) / h)), x1 = Math.min(n - 1, Math.ceil((mx + 3 * sx - lo) / h));
    const y0 = Math.max(0, Math.floor((my - 3 * sy - lo) / h)), y1 = Math.min(n - 1, Math.ceil((my + 3 * sy - lo) / h));
    const z0 = Math.max(0, Math.floor((mz - 3 * sz - lo) / h)), z1 = Math.min(n - 1, Math.ceil((mz + 3 * sz - lo) / h));
    for (let z = z0; z <= z1; z++) {
      const dz = lo + (z + 0.5) * h - mz, qz = (dz / sz) ** 2;
      for (let y = y0; y <= y1; y++) {
        const dy = lo + (y + 0.5) * h - my, qy = qz + (dy / sy) ** 2;
        for (let x = x0; x <= x1; x++) {
          const dx = lo + (x + 0.5) * h - mx;
          const q = qy + (dx / sx) ** 2;
          if (q > 9) continue;
          out[x + n * (y + n * z)] += A * Math.exp(-0.5 * q) * Math.cos(ox * dx + oy * dy + oz * dz);
        }
      }
    }
  }
}

/**
 * Regresses a kernel mixture to a density grid (`target = { data: Float32Array(n^3), resolution: n, min, max }`)
 * following the paper's hierarchical scheme (sec. 5): the Gaussian base is fit to a low-passed target, the remaining
 * `gaborCount` kernels are initialised on the residual (centres sampled from it, `omega_init ~ U[0.7, 1.5]` relative
 * to the envelope, oriented along the local residual gradient) and fit to it, then all kernels are refined jointly
 * (Adam on an L2 voxel loss). With `gabor: false` the residual kernels stay Gaussians: the equal-budget
 * Gaussian-mixture baseline. Residual kernels are signed by default (`signedResidual`, like the Gabor residual);
 * `signedResidual: false` keeps them non-negative (a pure density mixture as in Condor et al. 2025, which cannot
 * subtract). The low-pass base is always non-negative. Returns `{ mixture, model, mse, psnr }`.
 */
export function fitKernelMixture(target, { count = 96, gaborCount = 64, gabor = true, signedResidual = true, iterations = [120, 160, 120], rng = Math.random, baseBlur = 2 } = {}) {
  const n = target.resolution, data = target.data;
  const lo = target.min ?? -1, hi = target.max ?? 1, h = (hi - lo) / n;
  const N = count, nBase = count - gaborCount;
  const P = new Float64Array(N * 10), M1 = new Float64Array(N * 10), M2 = new Float64Array(N * 10), G = new Float64Array(N * 10);
  let maxT = 0;
  for (let i = 0; i < data.length; i++) maxT = Math.max(maxT, data[i]);
  const blurred = blur3D(data, n, baseBlur);
  const model = new Float32Array(n * n * n);
  const resid = new Float32Array(n * n * n);
  const lnMin = Math.log(0.6 * h), lnMax = Math.log(0.45 * (hi - lo));
  const pick = (weights) => {
    let s = 0;
    for (let i = 0; i < weights.length; i++) s += weights[i];
    let u = rng() * s;
    for (let i = 0; i < weights.length; i++) if ((u -= weights[i]) <= 0) return i;
    return weights.length - 1;
  };
  const voxelCenter = (i, out) => {
    out[0] = lo + ((i % n) + 0.5) * h;
    out[1] = lo + ((Math.floor(i / n) % n) + 0.5) * h;
    out[2] = lo + (Math.floor(i / (n * n)) + 0.5) * h;
    return out;
  };
  const c = [0, 0, 0];
  const baseScale = Math.max(1.5 * h, 0.6 * (hi - lo) / Math.cbrt(Math.max(1, nBase)) / 2);
  for (let k = 0; k < nBase; k++) {
    voxelCenter(pick(blurred), c);
    const o = k * 10;
    P[o] = c[0] + (rng() - 0.5) * h; P[o + 1] = c[1] + (rng() - 0.5) * h; P[o + 2] = c[2] + (rng() - 0.5) * h;
    P[o + 3] = P[o + 4] = P[o + 5] = Math.log(baseScale * (0.8 + 0.4 * rng()));
    P[o + 9] = 0.5 * maxT;
  }
  const lr = [0.25 * h, 0.25 * h, 0.25 * h, 0.04, 0.04, 0.04, 0.05 / h, 0.05 / h, 0.05 / h, 0.03 * maxT];
  let step = 0;
  const optimize = (iters, first, last, tgt) => {
    for (let it = 0; it < iters; it++) {
      model.fill(0);
      rasterizeParams(P, 0, N, n, lo, h, model);
      for (let i = 0; i < model.length; i++) resid[i] = model[i] - tgt[i];
      G.fill(0);
      for (let k = first; k < last; k++) {
        const o = k * 10;
        const mx = P[o], my = P[o + 1], mz = P[o + 2];
        const sx = Math.exp(P[o + 3]), sy = Math.exp(P[o + 4]), sz = Math.exp(P[o + 5]);
        const ox = P[o + 6], oy = P[o + 7], oz = P[o + 8], A = P[o + 9];
        const x0 = Math.max(0, Math.floor((mx - 3 * sx - lo) / h)), x1 = Math.min(n - 1, Math.ceil((mx + 3 * sx - lo) / h));
        const y0 = Math.max(0, Math.floor((my - 3 * sy - lo) / h)), y1 = Math.min(n - 1, Math.ceil((my + 3 * sy - lo) / h));
        const z0 = Math.max(0, Math.floor((mz - 3 * sz - lo) / h)), z1 = Math.min(n - 1, Math.ceil((mz + 3 * sz - lo) / h));
        let g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0, g8 = 0, g9 = 0;
        for (let z = z0; z <= z1; z++) {
          const dz = lo + (z + 0.5) * h - mz;
          for (let y = y0; y <= y1; y++) {
            const dy = lo + (y + 0.5) * h - my;
            for (let x = x0; x <= x1; x++) {
              const dx = lo + (x + 0.5) * h - mx;
              const q = (dx / sx) ** 2 + (dy / sy) ** 2 + (dz / sz) ** 2;
              if (q > 9) continue;
              const r = resid[x + n * (y + n * z)];
              if (r === 0) continue;
              const e = Math.exp(-0.5 * q), ph = ox * dx + oy * dy + oz * dz;
              const co = Math.cos(ph), si = Math.sin(ph);
              const rec = r * A * e * co, res = r * A * e * si;
              g0 += rec * dx / (sx * sx) + res * ox;
              g1 += rec * dy / (sy * sy) + res * oy;
              g2 += rec * dz / (sz * sz) + res * oz;
              g3 += rec * (dx / sx) ** 2;
              g4 += rec * (dy / sy) ** 2;
              g5 += rec * (dz / sz) ** 2;
              g6 -= res * dx;
              g7 -= res * dy;
              g8 -= res * dz;
              g9 += r * e * co;
            }
          }
        }
        G[o] = g0; G[o + 1] = g1; G[o + 2] = g2; G[o + 3] = g3; G[o + 4] = g4; G[o + 5] = g5;
        G[o + 6] = g6; G[o + 7] = g7; G[o + 8] = g8; G[o + 9] = g9;
      }
      step++;
      const b1 = 0.9, b2 = 0.999, c1 = 1 - b1 ** step, c2 = 1 - b2 ** step;
      for (let k = first; k < last; k++) {
        const gab = gabor && k >= nBase;
        const signed = k >= nBase && (gabor || signedResidual);
        for (let j = 0; j < 10; j++) {
          if (!gab && j >= 6 && j <= 8) continue;
          const idx = k * 10 + j, g = G[idx];
          M1[idx] = b1 * M1[idx] + (1 - b1) * g;
          M2[idx] = b2 * M2[idx] + (1 - b2) * g * g;
          P[idx] -= lr[j] * (M1[idx] / c1) / (Math.sqrt(M2[idx] / c2) + 1e-12);
        }
        const o = k * 10;
        for (let j = 3; j < 6; j++) P[o + j] = Math.min(lnMax, Math.max(lnMin, P[o + j]));
        for (let j = 0; j < 3; j++) P[o + j] = Math.min(hi, Math.max(lo, P[o + j]));
        if (!signed) P[o + 9] = Math.max(0, P[o + 9]);
      }
    }
  };
  // Stage 1: Gaussian base on the low-pass target.
  optimize(iterations[0], 0, nBase, blurred);
  // Stage 2: residual kernels initialised on (and fit to) the residual, base frozen.
  model.fill(0);
  rasterizeParams(P, 0, nBase, n, lo, h, model);
  for (let i = 0; i < model.length; i++) resid[i] = data[i] - model[i];
  const absR = resid.map((r) => (gabor || signedResidual ? Math.abs(r) : Math.max(0, r)));
  for (let k = nBase; k < N; k++) {
    const vi = pick(absR);
    voxelCenter(vi, c);
    const o = k * 10;
    P[o] = c[0]; P[o + 1] = c[1]; P[o + 2] = c[2];
    const s = h * (1.1 + 1.0 * rng());
    P[o + 3] = P[o + 4] = P[o + 5] = Math.log(s);
    if (gabor) {
      // Orientation from the local residual gradient, magnitude omega_rel * sqrt(3) / s (envelope relative).
      const x = vi % n, y = Math.floor(vi / n) % n, z = Math.floor(vi / (n * n));
      const at = (xx, yy, zz) => resid[Math.min(n - 1, Math.max(0, xx)) + n * (Math.min(n - 1, Math.max(0, yy)) + n * Math.min(n - 1, Math.max(0, zz)))];
      let gx = at(x + 1, y, z) - at(x - 1, y, z), gy = at(x, y + 1, z) - at(x, y - 1, z), gz = at(x, y, z + 1) - at(x, y, z - 1);
      let gl = Math.hypot(gx, gy, gz);
      if (gl < 1e-9) { gx = gaussRandom(rng); gy = gaussRandom(rng); gz = gaussRandom(rng); gl = Math.hypot(gx, gy, gz); }
      const w = (0.7 + 0.8 * rng()) * Math.sqrt(3) / s;
      P[o + 6] = gx / gl * w; P[o + 7] = gy / gl * w; P[o + 8] = gz / gl * w;
      P[o + 9] = resid[vi];
    } else {
      P[o + 9] = signedResidual ? resid[vi] : Math.max(0, resid[vi]);
    }
  }
  optimize(iterations[1], nBase, N, data);
  // Stage 3: joint refinement.
  optimize(iterations[2], 0, N, data);
  model.fill(0);
  rasterizeParams(P, 0, N, n, lo, h, model);
  let mse = 0;
  for (let i = 0; i < model.length; i++) mse += (model[i] - data[i]) ** 2;
  mse /= model.length;
  const mixture = new GaborKernelMixture(N);
  for (let k = 0; k < N; k++) {
    const o = k * 10;
    const isG = gabor && k >= nBase && (P[o + 6] !== 0 || P[o + 7] !== 0 || P[o + 8] !== 0);
    mixture.add({
      position: [P[o], P[o + 1], P[o + 2]],
      scale: [Math.exp(P[o + 3]), Math.exp(P[o + 4]), Math.exp(P[o + 5])],
      omega: isG ? [P[o + 6], P[o + 7], P[o + 8]] : [0, 0, 0],
      amplitude: P[o + 9],
    });
  }
  return { mixture, model, mse, psnr: 10 * Math.log10((maxT * maxT) / Math.max(1e-20, mse)) };
}

const ICOSA_AXES = [
  [0, 1, PHI], [0, -1, PHI], [1, PHI, 0], [-1, PHI, 0], [PHI, 0, 1], [-PHI, 0, 1],
].map((v) => new THREE.Vector3(...v).normalize());
const CUBE_DIAGONALS = [[1, 1, 1], [-1, 1, 1], [1, -1, 1], [1, 1, -1]].map((v) => new THREE.Vector3(...v).normalize());
const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((v) => new THREE.Vector3(...v));

function binDirections(k) {
  return k <= 3 ? AXES : k === 4 ? CUBE_DIAGONALS : ICOSA_AXES;
}

const LOD_MODES = { off: 0, smooth: 1, stochastic: 2, hard: 3 };
const FREQ_MODES = { deterministic: 0, powerLawCV: 1 };
const ORIENT_MODES = { deterministic: 0, threshold: 1, importance: 2 };
const OUTPUT_MODES = { color: 0, stats: 1, ray: 2 };

/**
 * GLSL ES 3.0 Gabor-field ray caster (fragment shader body). Exported for inspection / reuse with
 * `GaborFieldVolume.uniforms`.
 */
export const GABOR_FIELD_GLSL = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D; precision highp sampler3D;
#define GF_PI 3.14159265358979
uniform sampler2D uKernels; uniform usampler2D uCells; uniform usampler2D uIndices; uniform sampler3D uLightDepth;
uniform int uCellTexWidth; uniform int uIndexTexWidth; uniform int uGridRes;
uniform vec3 uBoxMin; uniform vec3 uBoxMax;
uniform vec3 uLightDir; uniform vec3 uLightColor; uniform vec3 uAmbient; uniform vec3 uAlbedo; uniform float uDensity; uniform float uG;
uniform int uLodMode; uniform float uPixelAngle; uniform float uLodBias; uniform float uLodBand;
uniform int uFreqMode; uniform float uBeta; uniform int uLevels;
uniform int uOrientMode; uniform int uBins; uniform vec3 uBinDirs[${MAX_BINS}]; uniform float uLevelF0[${MAX_LEVELS}];
uniform float uOrientThreshold; uniform float uOrientCull;
uniform float uSeed; uniform int uOutputMode;
varying vec3 vOrigin; varying vec3 vPos;

uint gfHash(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float gfRand(inout uint s) { s = gfHash(s + 0x9e3779b9u); return float(s >> 8) * (1.0 / 16777216.0); }

float gfErf(float x) {
  float a = abs(x); float t = 1.0 / (1.0 + 0.3275911 * a);
  float y = 1.0 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-a * a);
  return x < 0.0 ? -y : y;
}
// exp(-y^2) * erf(x + i y), Abramowitz & Stegun 7.1.29 with bounded terms (matches scaledComplexErf in JS).
vec2 gfScaledErf(float x, float y) {
  float ey2 = exp(-y * y); float exy = exp(-x * x - y * y); float xy = x * y; float sxy = sin(xy);
  float sinc1 = abs(xy) < 1e-6 ? 1.0 : sxy / xy; float sinc2 = abs(xy) < 1e-6 ? 1.0 : sin(2.0 * xy) / (2.0 * xy);
  float re = ey2 * gfErf(x) + exy * (y / GF_PI) * sinc1 * sxy;
  float im = exy * (y / GF_PI) * sinc2;
  float c2 = cos(2.0 * xy); float s2 = sin(2.0 * xy); float ay = abs(y); float x2 = x * x;
  for (int n = 1; n <= 24; n++) {
    float h = 0.5 * float(n);
    if (h > ay + 5.5) break;
    float ep = exp(-x2 - (h - y) * (h - y)); float em = exp(-x2 - (h + y) * (h + y));
    float C = 0.5 * (ep + em); float S = 0.5 * (ep - em);
    float D = exp(-x2 - y * y - h * h) * 2.0 * x;
    float inv = (2.0 / GF_PI) / (float(n * n) + 4.0 * x2);
    re += (D - 2.0 * x * C * c2 + float(n) * S * s2) * inv;
    im += (2.0 * x * C * s2 + float(n) * S * c2) * inv;
  }
  return vec2(re, im);
}
ivec2 gfKernelTexel(int k, int j) { return ivec2((k % ${KERNELS_PER_ROW}) * ${KERNEL_TEXELS} + j, k / ${KERNELS_PER_ROW}); }
// Closed-form segment integral (paper eq. 9-11), given the already-fetched whitening rows.
float gfSegment(vec4 k0, vec4 k1, vec4 k2, vec4 k3, vec3 ro, vec3 rd, float t0, float t1, out float Om) {
  vec3 p = ro - k0.xyz;
  vec3 pW = vec3(dot(k1.xyz, p), dot(k2.xyz, p), dot(k3.xyz, p));
  vec3 vW = vec3(dot(k1.xyz, rd), dot(k2.xyz, rd), dot(k3.xyz, rd));
  float len = length(vW); vW /= len;
  vec3 kW = vec3(k1.w, k2.w, k3.w);
  float b = dot(pW, vW); float c = dot(pW, pW); float perp = c - b * b;
  float u0 = t0 * len + b; float u1 = t1 * len + b;
  Om = dot(kW, vW);
  if (perp > 25.0 || u1 < -5.0 || u0 > 5.0) return 0.0;
  float dk = dot(kW, pW);
  float pre = k0.w / len * exp(-0.5 * perp);
  if (u1 - u0 < 1e-3) { float um = 0.5 * (u0 + u1); return pre * exp(-0.5 * um * um) * cos(dk - Om * b + Om * um) * (u1 - u0); }
  float ph = dk - Om * b;
  // Omega == 0 (Gaussians, or rays exactly perpendicular to the wave): the series terms vanish, use the real erf.
  if (Om == 0.0) return pre * 1.25331414 * cos(ph) * (gfErf(u1 * 0.70710678) - gfErf(u0 * 0.70710678));
  float y = -Om * 0.70710678;
  vec2 e1 = gfScaledErf(u1 * 0.70710678, y); vec2 e0 = gfScaledErf(u0 * 0.70710678, y);
  return pre * 1.25331414 * (cos(ph) * (e1.x - e0.x) - sin(ph) * (e1.y - e0.y));
}
// Per-ray LOD weight from the pixel footprint (paper sec. 6.3 / 7.1): the kernel's frequency projected on the
// image plane against the Nyquist rate pi / footprint at its distance.
float gfLod(vec3 omega, vec3 mu, vec3 ro, vec3 rd, float jitter) {
  if (uLodMode == 0) return 1.0;
  float fp = length(omega - dot(omega, rd) * rd);
  if (fp == 0.0) return 1.0;
  float dist = max(dot(mu - ro, rd), 1e-3);
  float wc = GF_PI / (dist * uPixelAngle * uLodBias);
  if (uLodMode == 1) return 1.0 - smoothstep(wc * (1.0 - uLodBand), wc, fp);
  if (uLodMode == 2) return fp < wc * (1.0 - uLodBand * jitter) ? 1.0 : 0.0;
  return fp < wc ? 1.0 : 0.0;
}
float gfPhase(float c, float g) { float d = 1.0 + g * g - 2.0 * g * c; return (1.0 - g * g) / (4.0 * GF_PI * d * sqrt(d)); }

void main() {
  vec3 ro = vOrigin; vec3 rd = normalize(vPos - vOrigin);
  // One sign-safe direction drives the box test, the DDA step signs and the first boundaries (no zero components).
  vec3 rdS = vec3(abs(rd.x) < 1e-7 ? (rd.x < 0.0 ? -1e-7 : 1e-7) : rd.x, abs(rd.y) < 1e-7 ? (rd.y < 0.0 ? -1e-7 : 1e-7) : rd.y,
    abs(rd.z) < 1e-7 ? (rd.z < 0.0 ? -1e-7 : 1e-7) : rd.z);
  vec3 inv = 1.0 / rdS;
  vec3 ta = (uBoxMin - ro) * inv; vec3 tb = (uBoxMax - ro) * inv;
  vec3 tlo = min(ta, tb); vec3 thi = max(ta, tb);
  float tmin = max(max(max(tlo.x, tlo.y), tlo.z), 0.0); float tmax = min(min(thi.x, thi.y), thi.z);
  if (tmax <= tmin) discard;
  uint seed = gfHash(uint(gl_FragCoord.x) * 1973u + uint(gl_FragCoord.y) * 9277u + uint(uSeed) * 26699u);
  float lodJitter = gfRand(seed);
  // Per-ray class weights (level * 8 + orientation bin): stochastic Laplacian (table 5, power-law + CV accum.)
  // and orientation-selective (table 6) selection; reciprocal probabilities keep optical depth unbiased.
  float cw[${MAX_LEVELS * MAX_BINS}];
  for (int i = 0; i < ${MAX_LEVELS * MAX_BINS}; i++) cw[i] = 1.0;
  if (uFreqMode == 1 && uLevels > 1) {
    float s = pow(gfRand(seed), 1.0 / (1.0 - uBeta));
    int kmax = int(floor(s * float(uLevels)));
    for (int l = 1; l < ${MAX_LEVELS}; l++) {
      if (l >= uLevels) break;
      float wl = l <= kmax ? 1.0 / (1.0 - pow(float(l) / float(uLevels), 1.0 - uBeta)) : 0.0;
      for (int b = 0; b < ${MAX_BINS}; b++) cw[l * ${MAX_BINS} + b] *= wl;
    }
  }
  if (uOrientMode != 0) {
    for (int l = 1; l < ${MAX_LEVELS}; l++) {
      if (l >= uLevels) break;
      float f0 = uLevelF0[l];
      float wsum = 0.0; float wi[${MAX_BINS}];
      for (int b = 0; b < ${MAX_BINS}; b++) {
        float a = b < uBins ? abs(dot(rd, uBinDirs[b])) : 1.0;
        wi[b] = b < uBins ? exp(-0.5 * f0 * f0 * a * a) : 0.0;
        wsum += wi[b];
        if (uOrientMode == 1 && b < uBins && a > uOrientThreshold) cw[l * ${MAX_BINS} + b] = 0.0;
      }
      if (uOrientMode == 2) {
        float u = gfRand(seed) * wsum; int pick = uBins - 1;
        for (int b = 0; b < ${MAX_BINS}; b++) { if (b >= uBins) break; u -= wi[b]; if (u <= 0.0) { pick = b; break; } }
        for (int b = 0; b < ${MAX_BINS}; b++) cw[l * ${MAX_BINS} + b] *= b == pick ? wsum / max(wi[b], 1e-20) : 0.0;
      }
    }
  }
  vec3 size = uBoxMax - uBoxMin; vec3 cellSize = size / float(uGridRes);
  vec3 p0 = (ro + rd * tmin - uBoxMin) / cellSize;
  ivec3 c = clamp(ivec3(floor(p0)), ivec3(0), ivec3(uGridRes - 1));
  ivec3 stp = ivec3(sign(rdS));
  vec3 tDelta = abs(cellSize * inv);
  vec3 tNext = (uBoxMin + (vec3(c) + vec3(greaterThan(rdS, vec3(0.0)))) * cellSize - ro) * inv;
  // Signed mixture optical depth is accumulated exactly (Gabor lobes may be locally negative); transmittance is
  // exp(-max(0, cumulative tau)), so the result is independent of the grid resolution and the final opacity
  // equals 1 - exp(-max(0, total line integral)) like the paper's tomographic estimate.
  float t = tmin; float T = 1.0; float tauCum = 0.0; vec3 L = vec3(0.0);
  float evaluated = 0.0; float candidates = 0.0; float cells = 0.0;
  float cosTheta = dot(rd, uLightDir); float phase = gfPhase(cosTheta, uG);
  for (int it = 0; it < 1024; it++) {
    if (it > 3 * uGridRes + 3) break;
    float tEnd = min(min(tNext.x, tNext.y), min(tNext.z, tmax));
    if (tEnd > t) {
      cells += 1.0;
      int cid = c.x + uGridRes * (c.y + uGridRes * c.z);
      uvec2 oc = texelFetch(uCells, ivec2(cid % uCellTexWidth, cid / uCellTexWidth), 0).rg;
      float tau = 0.0;
      for (uint j = 0u; j < oc.y; j++) {
        int idx = int(oc.x + j);
        int k = int(texelFetch(uIndices, ivec2(idx % uIndexTexWidth, idx / uIndexTexWidth), 0).r);
        candidates += 1.0;
        vec4 k4 = texelFetch(uKernels, gfKernelTexel(k, 4), 0);
        float w = cw[int(k4.w)];
        if (w == 0.0) continue;
        vec4 k0 = texelFetch(uKernels, gfKernelTexel(k, 0), 0);
        w *= gfLod(k4.xyz, k0.xyz, ro, rd, lodJitter);
        if (w == 0.0) continue;
        vec4 k1 = texelFetch(uKernels, gfKernelTexel(k, 1), 0);
        vec4 k2 = texelFetch(uKernels, gfKernelTexel(k, 2), 0);
        vec4 k3 = texelFetch(uKernels, gfKernelTexel(k, 3), 0);
        // Orientation-selective per-kernel culling (sec. 4.5.2): skip when exp(-Omega^2/2) < uOrientCull.
        vec3 vW = vec3(dot(k1.xyz, rd), dot(k2.xyz, rd), dot(k3.xyz, rd));
        float Omq = dot(vec3(k1.w, k2.w, k3.w), vW) / length(vW);
        if (exp(-0.5 * Omq * Omq) < uOrientCull) continue;
        float Om;
        evaluated += 1.0;
        tau += w * gfSegment(k0, k1, k2, k3, ro, rd, t, tEnd, Om);
      }
      tau *= uDensity;
      if (tau != 0.0) {
        tauCum += tau;
        float Tn = exp(-max(tauCum, 0.0));
        vec3 xm = ro + rd * (0.5 * (t + tEnd));
        float tl = texture(uLightDepth, (xm - uBoxMin) / size).r * uDensity;
        vec3 S = uAlbedo * (uLightColor * (exp(-tl) * phase) + uAmbient);
        L += (T - Tn) * S;
        T = Tn;
      }
    }
    if (tEnd >= tmax || T < 1e-3) break;
    if (tNext.x <= tNext.y && tNext.x <= tNext.z) { c.x += stp.x; tNext.x += tDelta.x; }
    else if (tNext.y <= tNext.z) { c.y += stp.y; tNext.y += tDelta.y; }
    else { c.z += stp.z; tNext.z += tDelta.z; }
    if (any(lessThan(c, ivec3(0))) || any(greaterThanEqual(c, ivec3(uGridRes)))) break;
    t = tEnd;
  }
  if (uOutputMode == 1) gl_FragColor = vec4(evaluated, candidates, cells, 1.0 - T);
  else if (uOutputMode == 2) gl_FragColor = vec4(rd, 1.0 - T);
  else gl_FragColor = vec4(max(L, vec3(0.0)), 1.0 - T);
}
`;

const VERTEX = /* glsl */ `
varying vec3 vOrigin; varying vec3 vPos;
void main() {
  vPos = position;
  vOrigin = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/**
 * GPU Gabor-field (or Gaussian-mixture) volume: box-proxy `mesh` with a ray-casting `ShaderMaterial`.
 * The mixture is defined in the mesh's object space. Call `update(camera, viewportHeightPx)` before rendering.
 */
export class GaborFieldVolume {
  /**
   * @param {GaborKernelMixture} mixture
   * @param {object} [o]
   * @param {number} [o.gridResolution=24] uniform-grid cells per axis.
   * @param {number} [o.lightResolution=32] baked "Zero NEE" light optical-depth grid per axis.
   * @param {"base"|"all"} [o.shadowKernels="base"] kernels used for the light bake (paper: base only).
   * @param {number} [o.levels=4] frequency levels (Gaussian base + `levels-1` Gabor bands, <= 4).
   * @param {number} [o.orientationBins=6] orientation bins (3, 4 or 6).
   * @param {number} [o.extentEpsilon=0] > 0 enables the adaptive kernel extent (eq. 15).
   * @param {number} [o.kernelExtent=3] whitened truncation radius (sigmas) used to insert kernels into the grid.
   */
  constructor(mixture, {
    gridResolution = 24,
    lightResolution = 32,
    shadowKernels = "base",
    levels = 4,
    orientationBins = 6,
    extentEpsilon = 0,
    kernelExtent = 3,
    lightDirection = new THREE.Vector3(0.4, 0.8, 0.3),
    lightColor = new THREE.Color(3, 2.9, 2.7),
    ambient = new THREE.Color(0.35, 0.42, 0.55),
    albedo = new THREE.Color(1, 1, 1),
    density = 1,
    anisotropy = 0.35,
    lod = {},
    frequencySampling = {},
    orientationSampling = {},
  } = {}) {
    this.mixture = mixture;
    this.gridResolution = gridResolution;
    this.lightResolution = lightResolution;
    this.shadowKernels = shadowKernels;
    this.levels = Math.max(1, Math.min(MAX_LEVELS, levels));
    this.orientationBins = Math.max(1, Math.min(MAX_BINS, orientationBins));
    this.extentEpsilon = extentEpsilon;
    this.kernelExtent = kernelExtent;
    this.lightDirection = new THREE.Vector3().copy(lightDirection).normalize();
    this.lod = { mode: "smooth", bias: 1, band: 0.5, ...lod };
    this.frequencySampling = { mode: "deterministic", beta: 0.5, ...frequencySampling };
    this.orientationSampling = { mode: "deterministic", threshold: 0.6, cull: 0, ...orientationSampling };
    this.uniforms = {
      uKernels: { value: null }, uCells: { value: null }, uIndices: { value: null }, uLightDepth: { value: null },
      uCellTexWidth: { value: 1 }, uIndexTexWidth: { value: 1 }, uGridRes: { value: gridResolution },
      uBoxMin: { value: new THREE.Vector3() }, uBoxMax: { value: new THREE.Vector3() },
      uLightDir: { value: this.lightDirection.clone() }, uLightColor: { value: new THREE.Color().copy(lightColor) },
      uAmbient: { value: new THREE.Color().copy(ambient) }, uAlbedo: { value: new THREE.Color().copy(albedo) },
      uDensity: { value: density }, uG: { value: anisotropy },
      uLodMode: { value: 1 }, uPixelAngle: { value: 0.002 }, uLodBias: { value: 1 }, uLodBand: { value: 0.5 },
      uFreqMode: { value: 0 }, uBeta: { value: 0.5 }, uLevels: { value: this.levels },
      uOrientMode: { value: 0 }, uBins: { value: 0 }, uBinDirs: { value: Array.from({ length: MAX_BINS }, () => new THREE.Vector3()) },
      uLevelF0: { value: new Array(MAX_LEVELS).fill(0) }, uOrientThreshold: { value: 0.6 }, uOrientCull: { value: 0 },
      uSeed: { value: 0 }, uOutputMode: { value: 0 },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: GABOR_FIELD_GLSL,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.bounds = new THREE.Box3();
    this.kernelLevel = null;
    this.kernelBin = null;
    this.frame = 0;
    this.rebuild();
    this.setLod(this.lod);
    this.setSampling({ frequency: this.frequencySampling, orientation: this.orientationSampling });
  }

  /** Re-packs kernels, the uniform grid and the light bake after the mixture changed. */
  rebuild() {
    const mx = this.mixture;
    const n = mx.count;
    mx.computeBounds(this.bounds, this.kernelExtent);
    if (this.bounds.isEmpty()) this.bounds.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    this.bounds.expandByScalar(1e-3);
    this.uniforms.uBoxMin.value.copy(this.bounds.min);
    this.uniforms.uBoxMax.value.copy(this.bounds.max);
    const size = this.bounds.getSize(_v);
    const center = this.bounds.getCenter(_w);
    this.geometry.dispose();
    this.geometry = new THREE.BoxGeometry(size.x, size.y, size.z).translate(center.x, center.y, center.z);
    this.mesh.geometry = this.geometry;
    this._assignClasses();
    // Kernel texture: 5 RGBA32F texels per kernel.
    const rows = Math.max(1, Math.ceil(n / KERNELS_PER_ROW));
    const kd = new Float32Array(KERNELS_PER_ROW * KERNEL_TEXELS * rows * 4);
    for (let i = 0; i < n; i++) {
      const base = ((Math.floor(i / KERNELS_PER_ROW) * KERNELS_PER_ROW * KERNEL_TEXELS) + (i % KERNELS_PER_ROW) * KERNEL_TEXELS) * 4;
      kd[base] = mx.mu[i * 3]; kd[base + 1] = mx.mu[i * 3 + 1]; kd[base + 2] = mx.mu[i * 3 + 2]; kd[base + 3] = mx.aN[i];
      for (let r = 0; r < 3; r++) {
        const o = base + (r + 1) * 4;
        kd[o] = mx.whiten[i * 9 + r * 3]; kd[o + 1] = mx.whiten[i * 9 + r * 3 + 1]; kd[o + 2] = mx.whiten[i * 9 + r * 3 + 2]; kd[o + 3] = mx.kw[i * 3 + r];
      }
      const o4 = base + 16;
      kd[o4] = mx.omega[i * 3]; kd[o4 + 1] = mx.omega[i * 3 + 1]; kd[o4 + 2] = mx.omega[i * 3 + 2];
      kd[o4 + 3] = this.kernelLevel[i] * MAX_BINS + this.kernelBin[i];
    }
    this._replaceTexture("uKernels", new THREE.DataTexture(kd, KERNELS_PER_ROW * KERNEL_TEXELS, rows, THREE.RGBAFormat, THREE.FloatType));
    // Uniform grid: per-cell kernel lists (two-pass counting sort).
    const R = this.gridResolution, cellsN = R * R * R;
    const cell = [size.x / R, size.y / R, size.z / R];
    const lo = this.bounds.min;
    const ranges = new Int32Array(n * 6);
    const counts = new Uint32Array(cellsN);
    const he = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      mx.halfExtents(i, mx.extent(i, this.extentEpsilon, this.kernelExtent), he);
      for (let j = 0; j < 3; j++) {
        const c = mx.mu[i * 3 + j], l = lo.getComponent(j);
        ranges[i * 6 + j] = Math.max(0, Math.min(R - 1, Math.floor((c - he[j] - l) / cell[j])));
        ranges[i * 6 + 3 + j] = Math.max(0, Math.min(R - 1, Math.floor((c + he[j] - l) / cell[j])));
      }
      for (let z = ranges[i * 6 + 2]; z <= ranges[i * 6 + 5]; z++)
        for (let y = ranges[i * 6 + 1]; y <= ranges[i * 6 + 4]; y++)
          for (let x = ranges[i * 6]; x <= ranges[i * 6 + 3]; x++) counts[x + R * (y + R * z)]++;
    }
    const cellW = Math.min(cellsN, 4096), cellH = Math.ceil(cellsN / cellW);
    const cd = new Uint32Array(cellW * cellH * 2);
    let total = 0;
    for (let c = 0; c < cellsN; c++) {
      cd[c * 2] = total;
      cd[c * 2 + 1] = counts[c];
      total += counts[c];
    }
    const idxW = Math.max(1, Math.min(total, 4096)), idxH = Math.max(1, Math.ceil(total / idxW));
    const id = new Uint32Array(idxW * idxH);
    const fill = new Uint32Array(cellsN);
    for (let i = 0; i < n; i++) {
      for (let z = ranges[i * 6 + 2]; z <= ranges[i * 6 + 5]; z++)
        for (let y = ranges[i * 6 + 1]; y <= ranges[i * 6 + 4]; y++)
          for (let x = ranges[i * 6]; x <= ranges[i * 6 + 3]; x++) {
            const c = x + R * (y + R * z);
            id[cd[c * 2] + fill[c]++] = i;
          }
    }
    this.cellEntries = total;
    const ct = new THREE.DataTexture(cd, cellW, cellH, THREE.RGIntegerFormat, THREE.UnsignedIntType);
    ct.internalFormat = "RG32UI";
    const it = new THREE.DataTexture(id, idxW, idxH, THREE.RedIntegerFormat, THREE.UnsignedIntType);
    it.internalFormat = "R32UI";
    this._replaceTexture("uCells", ct);
    this._replaceTexture("uIndices", it);
    this.uniforms.uCellTexWidth.value = cellW;
    this.uniforms.uIndexTexWidth.value = idxW;
    this.uniforms.uGridRes.value = R;
    this.bakeLight();
  }

  _replaceTexture(name, tex) {
    tex.minFilter = tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.uniforms[name].value?.dispose();
    this.uniforms[name].value = tex;
  }

  _assignClasses() {
    const mx = this.mixture, n = mx.count, P = this.levels, K = this.orientationBins;
    this.kernelLevel = new Uint8Array(n);
    this.kernelBin = new Uint8Array(n);
    const dirs = binDirections(K);
    const nb = dirs.length;
    const freqs = [];
    for (let i = 0; i < n; i++) if (mx.isGabor(i)) freqs.push(Math.hypot(mx.omega[i * 3], mx.omega[i * 3 + 1], mx.omega[i * 3 + 2]));
    freqs.sort((a, b) => a - b);
    const thr = [];
    for (let l = 1; l < P - 1; l++) thr.push(freqs.length ? freqs[Math.floor((l / (P - 1)) * freqs.length)] : Infinity);
    const f0sum = new Float64Array(MAX_LEVELS), f0n = new Float64Array(MAX_LEVELS);
    for (let i = 0; i < n; i++) {
      if (!mx.isGabor(i) || P === 1) continue;
      const f = Math.hypot(mx.omega[i * 3], mx.omega[i * 3 + 1], mx.omega[i * 3 + 2]);
      let l = 1;
      while (l - 1 < thr.length && f >= thr[l - 1]) l++;
      this.kernelLevel[i] = l;
      let best = 0, bd = -1;
      for (let b = 0; b < nb; b++) {
        const d = Math.abs(dirs[b].x * mx.omega[i * 3] + dirs[b].y * mx.omega[i * 3 + 1] + dirs[b].z * mx.omega[i * 3 + 2]) / f;
        if (d > bd) { bd = d; best = b; }
      }
      this.kernelBin[i] = best;
      f0sum[l] += Math.hypot(mx.kw[i * 3], mx.kw[i * 3 + 1], mx.kw[i * 3 + 2]);
      f0n[l]++;
    }
    for (let l = 0; l < MAX_LEVELS; l++) this.uniforms.uLevelF0.value[l] = f0n[l] ? f0sum[l] / f0n[l] : 0;
    for (let b = 0; b < MAX_BINS; b++) this.uniforms.uBinDirs.value[b].copy(b < nb ? dirs[b] : AXES[0]);
    this.uniforms.uBins.value = nb;
  }

  /**
   * Bakes the light optical depth grid ("Zero NEE": shadow rays against the Gaussian base only, closed-form
   * half-line integrals). Re-run after `setLightDirection`.
   */
  bakeLight() {
    const mx = this.mixture, Lr = this.lightResolution;
    const L = this.lightDirection;
    const data = new Uint16Array(Lr * Lr * Lr);
    const lo = this.bounds.min, size = this.bounds.getSize(_v);
    const list = [];
    for (let i = 0; i < mx.count; i++) if (this.shadowKernels === "all" || !mx.isGabor(i)) list.push(i);
    for (let z = 0; z < Lr; z++) {
      const pz = lo.z + ((z + 0.5) / Lr) * size.z;
      for (let y = 0; y < Lr; y++) {
        const py = lo.y + ((y + 0.5) / Lr) * size.y;
        for (let x = 0; x < Lr; x++) {
          const px = lo.x + ((x + 0.5) / Lr) * size.x;
          let tau = 0;
          for (let k = 0; k < list.length; k++) tau += mx.segmentIntegral(list[k], px, py, pz, L.x, L.y, L.z, 0, 1e4);
          data[x + Lr * (y + Lr * z)] = THREE.DataUtils.toHalfFloat(Math.max(0, tau));
        }
      }
    }
    const tex = new THREE.Data3DTexture(data, Lr, Lr, Lr);
    tex.format = THREE.RedFormat;
    tex.type = THREE.HalfFloatType;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    this.uniforms.uLightDepth.value?.dispose();
    this.uniforms.uLightDepth.value = tex;
    this.uniforms.uLightDir.value.copy(L);
  }

  /** Sets the (object-space) direction towards the light and re-bakes the light grid. */
  setLightDirection(dir) {
    this.lightDirection.copy(dir).normalize();
    this.bakeLight();
  }

  /**
   * LOD control: `mode` "off" | "smooth" (continuous fade over `band` below the cutoff) | "stochastic"
   * (per-pixel jittered threshold, paper sec. 7.1) | "hard"; `bias` scales the pixel footprint.
   */
  setLod({ mode = this.lod.mode, bias = this.lod.bias, band = this.lod.band } = {}) {
    this.lod = { mode, bias, band };
    this.uniforms.uLodMode.value = LOD_MODES[mode] ?? 1;
    this.uniforms.uLodBias.value = bias;
    this.uniforms.uLodBand.value = band;
  }

  /**
   * Per-ray stochastic selection. `frequency.mode`: "deterministic" | "powerLawCV" (table 5, power law with the
   * Gaussian base as control variate, accumulating levels, shape `beta`); `orientation.mode`: "deterministic" |
   * "threshold" (cull bins with alignment > `threshold`) | "importance" (sample one bin per level with probability
   * `w_i / W`, `w_i = exp(-f0^2 a_i^2 / 2)`, weight `W / w_i`); `orientation.cull` > 0 additionally skips kernels
   * whose whitened attenuation `exp(-Omega^2/2)` is below it.
   */
  setSampling({ frequency = {}, orientation = {} } = {}) {
    Object.assign(this.frequencySampling, frequency);
    Object.assign(this.orientationSampling, orientation);
    this.uniforms.uFreqMode.value = FREQ_MODES[this.frequencySampling.mode] ?? 0;
    this.uniforms.uBeta.value = this.frequencySampling.beta;
    this.uniforms.uOrientMode.value = ORIENT_MODES[this.orientationSampling.mode] ?? 0;
    this.uniforms.uOrientThreshold.value = this.orientationSampling.threshold;
    this.uniforms.uOrientCull.value = this.orientationSampling.cull;
  }

  /**
   * "color" (premultiplied radiance + alpha), "stats" (evaluated kernels, candidate kernels, cells, alpha) or "ray"
   * (object-space ray direction actually traced + alpha; for exact CPU cross-checks).
   */
  setOutputMode(mode) {
    const m = OUTPUT_MODES[mode] ?? 0;
    this.uniforms.uOutputMode.value = m;
    this.material.blending = m === 0 ? THREE.CustomBlending : THREE.NoBlending;
    this.material.needsUpdate = true;
  }

  /** Per-frame uniforms: pixel footprint angle (perspective camera) and the stochastic seed. */
  update(camera, viewportHeight) {
    const fov = THREE.MathUtils.degToRad(camera.fov ?? 50);
    this.uniforms.uPixelAngle.value = (2 * Math.tan(fov / 2)) / Math.max(1, viewportHeight) / (camera.zoom ?? 1);
    this.uniforms.uSeed.value = this.frame++ & 0xffff;
  }

  /**
   * CPU count of kernels that survive footprint LOD pruning for this camera (view direction = camera to kernel
   * centre). Returns `{ active, total, gaussians }`.
   */
  countActiveKernels(camera, viewportHeight, out = { active: 0, total: 0, gaussians: 0 }) {
    const mx = this.mixture;
    this.mesh.updateMatrixWorld();
    _inv.copy(this.mesh.matrixWorld).invert();
    const cam = _v.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_inv);
    const fov = THREE.MathUtils.degToRad(camera.fov ?? 50);
    const pa = (2 * Math.tan(fov / 2)) / Math.max(1, viewportHeight) / (camera.zoom ?? 1);
    const mode = LOD_MODES[this.lod.mode] ?? 1;
    let active = 0, gauss = 0;
    for (let i = 0; i < mx.count; i++) {
      if (!mx.isGabor(i)) { active++; gauss++; continue; }
      if (mode === 0) { active++; continue; }
      let dx = mx.mu[i * 3] - cam.x, dy = mx.mu[i * 3 + 1] - cam.y, dz = mx.mu[i * 3 + 2] - cam.z;
      const dist = Math.max(1e-3, Math.hypot(dx, dy, dz));
      dx /= dist; dy /= dist; dz /= dist;
      const ox = mx.omega[i * 3], oy = mx.omega[i * 3 + 1], oz = mx.omega[i * 3 + 2];
      const a = ox * dx + oy * dy + oz * dz;
      const fp = Math.hypot(ox - a * dx, oy - a * dy, oz - a * dz);
      const wc = Math.PI / (dist * pa * this.lod.bias);
      if (fp < wc) active++;
    }
    out.active = active;
    out.total = mx.count;
    out.gaussians = gauss;
    return out;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    for (const k of ["uKernels", "uCells", "uIndices", "uLightDepth"]) this.uniforms[k].value?.dispose();
  }
}
