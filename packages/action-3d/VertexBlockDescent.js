// Tetrahedral Vertex Block Descent elastodynamics with Chebyshev and Periodic Anderson acceleration.
// - Vertex Block Descent: Anka He Chen, Ziheng Liu, Yin Yang, Cem Yuksel, ACM TOG 43(4) 2024,
//   https://doi.org/10.1145/3658179 (arXiv 2403.06321). Implicit Euler as variational energy minimisation,
//   one 3×3 Newton step per vertex block, colored Gauss–Seidel sweeps, stable Neo-Hookean tets, penalty contact.
// - Chebyshev semi-iterative acceleration: Huamin Wang, ACM TOG 34(6) 2015, https://doi.org/10.1145/2816795.2818063
//   (three-term recurrence, Eq. 5 of the PAA paper).
// - Periodic Anderson Acceleration: Youyi Yang, Nikhil V. Navkar, Zhigang Deng, "Periodic Anderson Acceleration for
//   GPU-based Elastic Body Simulation", Proc. ACM CGIT 9(4) (HPG 2026), https://doi.org/10.1145/3819834. Alg. 1: one
//   Anderson mixing step (window m = 2, Walker–Ni form, one fused pass for the Gram system) every K Chebyshev sweeps,
//   Chebyshev reset after each mix, optional per-tet AVBD-style stiffness ramping (Eq. 9). The iterate accelerator is
//   exported as `VbdAccelerator` so other VBD-style solvers (e.g. `VbdOgcCloth`) reuse it.
// - Optional Divide-and-Truncate post-step (`DivideAndTruncate.js`) for penetration- and inversion-free iterates.
// CPU / JS reduction of the GPU method: colors are processed sequentially (identical results to a parallel sweep).
import { DivideAndTruncate, DAT_PLANAR } from "./DivideAndTruncate.js";

const _nrm = new Float64Array(3);
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// ---------------------------------------------------------------------------------------------------------------
// Tet-mesh generators
// ---------------------------------------------------------------------------------------------------------------

// Kuhn (Freudenthal) split of a unit cube into 6 tets sharing the main diagonal 0→7 (conforming lattice).
const KUHN = [
  [0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7],
];

function orientTets(P, T) {
  for (let t = 0; t < T.length; t += 4) {
    if (signedTetVolume(P, T[t], T[t + 1], T[t + 2], T[t + 3]) < 0) {
      const s = T[t + 1]; T[t + 1] = T[t + 2]; T[t + 2] = s;
    }
  }
  return T;
}

/** Signed volume of tet (a, b, c, d) in a packed xyz array. */
export function signedTetVolume(P, a, b, c, d) {
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
  const e1x = P[b * 3] - ax, e1y = P[b * 3 + 1] - ay, e1z = P[b * 3 + 2] - az;
  const e2x = P[c * 3] - ax, e2y = P[c * 3 + 1] - ay, e2z = P[c * 3 + 2] - az;
  const e3x = P[d * 3] - ax, e3y = P[d * 3 + 1] - ay, e3z = P[d * 3 + 2] - az;
  return (e1x * (e2y * e3z - e2z * e3y) - e1y * (e2x * e3z - e2z * e3x) + e1z * (e2x * e3y - e2y * e3x)) / 6;
}

/**
 * Box lattice of `nx × ny × nz` cells, each split into 6 tets. Returns `{ positions, tets, dims, index(i, j, k) }`.
 */
export function createTetBox({ nx = 8, ny = 2, nz = 2, size = [1, 0.25, 0.25], center = [0, 0, 0] } = {}) {
  const vx = nx + 1, vy = ny + 1, vz = nz + 1;
  const index = (i, j, k) => (i * vy + j) * vz + k;
  const positions = new Float32Array(vx * vy * vz * 3);
  for (let i = 0; i < vx; i++) for (let j = 0; j < vy; j++) for (let k = 0; k < vz; k++) {
    const o = index(i, j, k) * 3;
    positions[o] = center[0] + (i / nx - 0.5) * size[0];
    positions[o + 1] = center[1] + (j / ny - 0.5) * size[1];
    positions[o + 2] = center[2] + (k / nz - 0.5) * size[2];
  }
  const tets = new Uint32Array(nx * ny * nz * 24);
  let t = 0;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
    const c = [
      index(i, j, k), index(i + 1, j, k), index(i, j + 1, k), index(i + 1, j + 1, k),
      index(i, j, k + 1), index(i + 1, j, k + 1), index(i, j + 1, k + 1), index(i + 1, j + 1, k + 1),
    ];
    for (const q of KUHN) { tets[t++] = c[q[0]]; tets[t++] = c[q[1]]; tets[t++] = c[q[2]]; tets[t++] = c[q[3]]; }
  }
  orientTets(positions, tets);
  return { positions, tets, dims: [vx, vy, vz], index };
}

/**
 * Cylinder lattice along +Y: an `n × heightCells × n` box whose square cross-section is mapped onto the disk
 * (orientation-preserving elliptical square→disk map). Returns the same shape as `createTetBox`.
 */
export function createTetCylinder({ radius = 0.15, height = 1, radialCells = 4, heightCells = 12, center = [0, 0, 0] } = {}) {
  const box = createTetBox({ nx: radialCells, ny: heightCells, nz: radialCells, size: [2, height, 2], center: [0, 0, 0] });
  const P = box.positions;
  for (let i = 0; i < P.length; i += 3) {
    const u = P[i], w = P[i + 2];
    P[i] = center[0] + radius * u * Math.sqrt(Math.max(0, 1 - (w * w) / 2));
    P[i + 1] += center[1];
    P[i + 2] = center[2] + radius * w * Math.sqrt(Math.max(0, 1 - (u * u) / 2));
  }
  orientTets(P, box.tets);
  return box;
}

/** Boundary triangles of a tet mesh (faces used by exactly one tet), wound outward. */
export function extractSurfaceTriangles(tets, positions = null) {
  const map = new Map();
  const faces = [[1, 2, 3, 0], [0, 3, 2, 1], [0, 1, 3, 2], [0, 2, 1, 3]];
  for (let t = 0; t < tets.length; t += 4) {
    for (const f of faces) {
      const a = tets[t + f[0]], b = tets[t + f[1]], c = tets[t + f[2]];
      const s = [a, b, c].sort((p, q) => p - q);
      const key = `${s[0]},${s[1]},${s[2]}`;
      const e = map.get(key);
      if (e) e.n++;
      else map.set(key, { n: 1, a, b, c, d: tets[t + f[3]] });
    }
  }
  const out = [];
  for (const e of map.values()) {
    if (e.n !== 1) continue;
    let { a, b, c } = e;
    if (positions && signedTetVolume(positions, a, b, c, e.d) > 0) { const s = b; b = c; c = s; }
    out.push(a, b, c);
  }
  return Uint32Array.from(out);
}

// ---------------------------------------------------------------------------------------------------------------
// Iterate accelerator (Chebyshev semi-iteration + periodic Anderson mixing)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Reusable accelerator for any VBD-style fixed-point sweep x ← Φ(x) (tet VBD, VBD cloth, …).
 *
 * - `"chebyshev"`: Wang 2015 three-term recurrence x = ω(x̂ − x₍ₖ₋₂₎) + x₍ₖ₋₂₎, ω₁ = 1, ω₂ = 2/(2 − ρ²),
 *   ωₖ = 4/(4 − ρ²ωₖ₋₁).
 * - `"paa"`: Yang, Navkar, Deng 2026, Alg. 1: Chebyshev sweeps, and every `period` iterations (plus the first
 *   `window + 1` buffer-fill iterations) store (Φ(xₖ), rₖ = Φ(xₖ) − xₖ) and replace the Chebyshev step by one
 *   Anderson mix (window m ≤ 2, Walker–Ni form, all Gram + RHS entries in one fused pass, near-collinear Gram
 *   systems skipped), then restart Chebyshev.
 *
 * Per time step: `begin(x)` with the initial guess, `after(k, x, pinned)` after sweep k = 1, 2, … (x holds the
 * sweep output, updated in place), and `sync(x)` after any external projection of x (DAT truncation, OGC
 * feasibility) so the recurrences continue from the projected iterate. `pinned[v]` non-zero = kinematic vertex
 * (never extrapolated or mixed).
 *
 * Optional safeguard (not part of the paper; for solvers whose sweeps are not energy-monotone, e.g. clamped
 * cloth steps): `energy(x) → number`; an Anderson mix or Chebyshev extrapolation that raises it is rejected and the
 * plain sweep output is kept (the Chebyshev recurrence restarts).
 */
export class VbdAccelerator {
  /**
   * @param {number} count vertex count
   * @param {object} [opts]
   * @param {"none"|"chebyshev"|"paa"} [opts.mode]
   * @param {number} [opts.rho] Chebyshev spectral-radius estimate ρ
   * @param {number} [opts.period] K, iterations between Anderson mixes
   * @param {number} [opts.window] m ∈ {1, 2}
   * @param {boolean} [opts.mixing] false = restart-only ablation (same schedule, no Anderson mix)
   * @param {((x: Float64Array) => number) | null} [opts.energy] optional energy safeguard
   */
  constructor(count, { mode = "paa", rho = 0.93, period = 16, window = 2, mixing = true, energy = null } = {}) {
    this.count = count;
    this.mode = mode;
    this.rho = rho;
    this.period = Math.max(1, period | 0);
    this.window = Math.max(1, Math.min(2, window | 0));
    this.mixing = mixing;
    this.energy = energy;
    const n3 = count * 3;
    this.xm1 = new Float64Array(n3);
    this.xm2 = new Float64Array(n3);
    this.aaG = [new Float64Array(n3), new Float64Array(n3), new Float64Array(n3)];
    this.aaR = [new Float64Array(n3), new Float64Array(n3), new Float64Array(n3)];
    this._plain = new Float64Array(n3);
    this.aaCount = 0;
    this.aaHead = 0;
    this._omega = 1;
    this._chebK = 0;
    this._kLast = 0;
    this.stats = { aaMixes: 0, aaSkipped: 0, aaRejected: 0, chebRejected: 0 };
  }

  /** Starts a time step from the initial guess x. */
  begin(x) {
    this.xm1.set(x);
    this.xm2.set(x);
    this.aaCount = 0;
    this._kLast = 0;
    this._omega = 1;
    this._chebK = 0;
    const st = this.stats;
    st.aaMixes = 0; st.aaSkipped = 0; st.aaRejected = 0; st.chebRejected = 0;
    return this;
  }

  /** Re-bases the recurrences on x after an external projection of the current iterate. */
  sync(x) {
    this.xm1.set(x);
    return this;
  }

  /** Accelerates sweep output x of iteration k (1-based) in place. Returns true when an Anderson mix was applied. */
  after(k, x, pinned = null) {
    const mode = this.mode;
    const n3 = this.count * 3;
    if (mode === "paa" && (k - this._kLast >= this.period || this.aaCount < this.window + 1)) {
      // Store (Φ(x_k), r_k = Φ(x_k) − x_k) in the ring buffer.
      this.aaHead = (this.aaHead + 1) % 3;
      const G = this.aaG[this.aaHead], R = this.aaR[this.aaHead], xin = this.xm1;
      for (let i = 0; i < n3; i++) { G[i] = x[i]; R[i] = x[i] - xin[i]; }
      if (this.aaCount < 3) this.aaCount++;
      let mixed = false;
      if (this.aaCount >= 2 && this.mixing) mixed = this._mix(x, pinned);
      this._kLast = k;
      this._omega = 1; this._chebK = 0; // restart Chebyshev
      this.xm2.set(x);
      this.xm1.set(x);
      return mixed;
    }
    if (mode === "chebyshev" || mode === "paa") {
      const rho2 = this.rho * this.rho;
      this._chebK++;
      const omega = (this._omega = this._chebK === 1 ? 1 : this._chebK === 2 ? 2 / (2 - rho2) : 4 / (4 - rho2 * this._omega));
      if (omega !== 1) {
        const xm2 = this.xm2, energy = this.energy, plain = this._plain;
        if (energy) plain.set(x);
        for (let v = 0; v < this.count; v++) {
          if (pinned && pinned[v]) continue;
          const o = v * 3;
          x[o] = omega * (x[o] - xm2[o]) + xm2[o];
          x[o + 1] = omega * (x[o + 1] - xm2[o + 1]) + xm2[o + 1];
          x[o + 2] = omega * (x[o + 2] - xm2[o + 2]) + xm2[o + 2];
        }
        if (energy && energy(x) > energy(plain)) {
          x.set(plain);
          this._omega = 1; this._chebK = 0;
          this.stats.chebRejected++;
        }
      }
      const tmp = this.xm2; this.xm2 = this.xm1; this.xm1 = tmp; this.xm1.set(x);
      return false;
    }
    this.xm1.set(x);
    return false;
  }

  // Walker–Ni form of Eq. 7–8: x ← G_k − Σ θ_j (G_{k−j+1} − G_{k−j}), θ = argmin ‖r_k − ΔR θ‖. All 3 Gram entries +
  // 2 RHS entries come from one fused pass over the stored residuals.
  _mix(x, pinned) {
    const cnt = this.aaCount;
    const m = Math.min(this.window, cnt - 1);
    const H = this.aaHead; // slot of newest entry
    const s0 = H, s1 = (H + 2) % 3, s2 = (H + 1) % 3; // newest, previous, oldest
    const R0 = this.aaR[s0], R1 = this.aaR[s1], R2 = this.aaR[s2];
    const n3 = this.count * 3;
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
    if (m === 2) {
      for (let i = 0; i < n3; i++) {
        const r = R0[i], d1 = r - R1[i], d2 = R1[i] - R2[i];
        a11 += d1 * d1; a12 += d1 * d2; a22 += d2 * d2; b1 += d1 * r; b2 += d2 * r;
      }
    } else {
      for (let i = 0; i < n3; i++) {
        const r = R0[i], d1 = r - R1[i];
        a11 += d1 * d1; b1 += d1 * r;
      }
    }
    let t1 = 0, t2 = 0;
    if (m === 2) {
      const det = a11 * a22 - a12 * a12;
      if (!(det > 1e-12 * a11 * a22) || !(a11 > 0)) { this.stats.aaSkipped++; return false; }
      t1 = (a22 * b1 - a12 * b2) / det;
      t2 = (a11 * b2 - a12 * b1) / det;
    } else {
      if (!(a11 > 1e-300)) { this.stats.aaSkipped++; return false; }
      t1 = b1 / a11;
    }
    const G0 = this.aaG[s0], G1 = this.aaG[s1], G2 = this.aaG[s2];
    // mixing weights on stored iterates: α0 = 1 − θ1, α1 = θ1 − θ2, α2 = θ2
    const w0 = 1 - t1, w1 = t1 - t2, w2 = t2;
    for (let v = 0; v < this.count; v++) {
      if (pinned && pinned[v]) continue;
      const o = v * 3;
      for (let c = 0; c < 3; c++) {
        const i = o + c;
        x[i] = m === 2 ? w0 * G0[i] + w1 * G1[i] + w2 * G2[i] : w0 * G0[i] + t1 * G1[i];
      }
    }
    if (this.energy && this.energy(x) > this.energy(G0)) {
      x.set(G0);
      this.stats.aaRejected++;
      return false;
    }
    this.stats.aaMixes++;
    return true;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------------------------------------------

/**
 * Tetrahedral VBD solver (stable Neo-Hookean, Ψ = μ/2(tr FᵀF − 3) + λ/2(J − α)², α = 1 + μ/λ).
 *
 * `acceleration`: `"none"` | `"chebyshev"` (VBD + Wang 2015) | `"paa"` (Chebyshev + periodic Anderson mixing).
 * Colliders (`DatPlane`, `DatSphere`, `DatCapsule`, `DatTriangleMesh`) act as quadratic penalty contacts with
 * lagged friction; with `dat` enabled every iterate is truncated by Divide-and-Truncate (colliders + tet inversion).
 */
export class VertexBlockDescent {
  constructor({
    positions, tets, density = 100, mu = 1e5, lambda = 1e6, dt = 1 / 60, gravity = [0, -9.8, 0], iterations = 100,
    acceleration = "paa", rho = 0.93, period = 16, window = 2, stiffnessRamp = false, rampBeta = 0.1,
    rampDecay = 0.99, rampFloor = 0.01, fixed = null, colliders = [], contactStiffness = 1e5, contactRadius = 0.005,
    friction = 0.4, frictionEps = 0.01, dat = null,
  } = {}) {
    const n = positions.length / 3;
    this.count = n;
    this.tets = tets;
    this.tetCount = tets.length / 4;
    this.mu = mu;
    this.lambda = lambda;
    this.dt = dt;
    this.gravity = Float64Array.from(gravity);
    this.iterations = iterations;
    this.stiffnessRamp = stiffnessRamp;
    this.rampBeta = rampBeta;
    this.rampDecay = rampDecay;
    this.rampFloor = rampFloor;
    this.colliders = colliders;
    this.contactStiffness = contactStiffness;
    this.contactRadius = contactRadius;
    this.friction = friction;
    this.frictionEps = frictionEps;

    this.x = Float64Array.from(positions);
    this.rest = Float64Array.from(positions);
    this.xt = Float64Array.from(positions);
    this.v = new Float64Array(n * 3);
    this.y = new Float64Array(n * 3);
    this.fixed = fixed || new Uint8Array(n);
    this.mass = new Float64Array(n);

    // Rest shape: Dm^-1 and volume per tet.
    const T = this.tetCount;
    this.Dinv = new Float64Array(T * 9);
    this.vol = new Float64Array(T);
    for (let t = 0; t < T; t++) {
      const a = tets[t * 4] * 3, b = tets[t * 4 + 1] * 3, c = tets[t * 4 + 2] * 3, d = tets[t * 4 + 3] * 3;
      const P = this.rest;
      const m00 = P[b] - P[a], m01 = P[c] - P[a], m02 = P[d] - P[a];
      const m10 = P[b + 1] - P[a + 1], m11 = P[c + 1] - P[a + 1], m12 = P[d + 1] - P[a + 1];
      const m20 = P[b + 2] - P[a + 2], m21 = P[c + 2] - P[a + 2], m22 = P[d + 2] - P[a + 2];
      const det = m00 * (m11 * m22 - m12 * m21) - m01 * (m10 * m22 - m12 * m20) + m02 * (m10 * m21 - m11 * m20);
      const id = 1 / det;
      const o = t * 9; // row-major inverse
      const D = this.Dinv;
      D[o] = (m11 * m22 - m12 * m21) * id; D[o + 1] = (m02 * m21 - m01 * m22) * id; D[o + 2] = (m01 * m12 - m02 * m11) * id;
      D[o + 3] = (m12 * m20 - m10 * m22) * id; D[o + 4] = (m00 * m22 - m02 * m20) * id; D[o + 5] = (m02 * m10 - m00 * m12) * id;
      D[o + 6] = (m10 * m21 - m11 * m20) * id; D[o + 7] = (m01 * m20 - m00 * m21) * id; D[o + 8] = (m00 * m11 - m01 * m10) * id;
      const V = Math.abs(det) / 6;
      this.vol[t] = V;
      for (let k = 0; k < 4; k++) this.mass[tets[t * 4 + k]] += (density * V) / 4;
    }

    // Vertex → (tet, local index) adjacency (CSR).
    const deg = new Int32Array(n + 1);
    for (let i = 0; i < tets.length; i++) deg[tets[i] + 1]++;
    for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
    this.adjStart = deg;
    this.adj = new Int32Array(tets.length);
    const fill = deg.slice(0, n);
    for (let t = 0; t < T; t++) for (let k = 0; k < 4; k++) this.adj[fill[tets[t * 4 + k]]++] = t * 4 + k;

    this._buildColoring();

    // Per-tet effective stiffness (AVBD-style ramp, Eq. 9 of PAA).
    this.muEff = new Float64Array(T).fill(mu);
    this.lambdaEff = new Float64Array(T).fill(lambda);
    this._rampInit = false;

    this.accelerator = new VbdAccelerator(n, { mode: acceleration, rho, period, window });

    this.dat = null;
    this.datDetectEvery = 5;
    if (dat) this.setDat(dat);
    this.energyTrace = null;
    this.stats = { ms: 0, aaMixes: 0, aaSkipped: 0, accelMs: 0, elasticEnergy: 0, iterations: 0 };
  }

  /** Enables (object) or disables (null) the Divide-and-Truncate post-step. */
  setDat(opts) {
    if (!opts) { this.dat = null; return this; }
    const active = new Uint8Array(this.count);
    for (let i = 0; i < this.count; i++) active[i] = this.fixed[i] ? 0 : 1;
    this.dat = new DivideAndTruncate({
      count: this.count,
      mode: opts.mode || DAT_PLANAR,
      relaxation: opts.relaxation ?? 0.9,
      queryRadius: opts.queryRadius ?? 0.02,
      thickness: opts.thickness ?? 0,
      colliders: this.colliders,
      tets: opts.inversion === false ? null : this.tets,
      triangles: opts.selfCollision ? extractSurfaceTriangles(this.tets, this.rest) : null,
      active,
    });
    this.datDetectEvery = opts.detectEvery ?? 5;
    this.datBase = new Float64Array(this.count * 3);
    return this;
  }

  _buildColoring() {
    const n = this.count;
    const color = new Int32Array(n).fill(-1);
    const used = new Int32Array(64).fill(-1);
    let maxC = 0;
    const T = this.tets;
    for (let i = 0; i < n; i++) {
      for (let a = this.adjStart[i]; a < this.adjStart[i + 1]; a++) {
        const t = this.adj[a] >> 2;
        for (let k = 0; k < 4; k++) {
          const j = T[t * 4 + k];
          if (color[j] >= 0) used[color[j]] = i;
        }
      }
      let c = 0;
      while (used[c] === i) c++;
      color[i] = c;
      if (c + 1 > maxC) maxC = c + 1;
    }
    const counts = new Int32Array(maxC + 1);
    for (let i = 0; i < n; i++) counts[color[i] + 1]++;
    for (let c = 0; c < maxC; c++) counts[c + 1] += counts[c];
    this.colorStart = counts.slice();
    this.colorOrder = new Int32Array(n);
    const f = counts.slice(0, maxC);
    for (let i = 0; i < n; i++) this.colorOrder[f[color[i]]++] = i;
    this.colorCount = maxC;
    this.color = color;
  }

  /** Restores the rest pose (or given positions) with zero velocity. */
  reset(positions = this.rest) {
    this.x.set(positions);
    this.xt.set(positions);
    this.v.fill(0);
    this._rampInit = false;
    return this;
  }

  // Local Newton step of vertex i (Eq. 3–4 of PAA / Alg. 1 of VBD).
  _solveVertex(i, invH2) {
    const x = this.x, T = this.tets, D = this.Dinv;
    const m = this.mass[i] * invH2;
    const i3 = i * 3;
    let fx = -m * (x[i3] - this.y[i3]), fy = -m * (x[i3 + 1] - this.y[i3 + 1]), fz = -m * (x[i3 + 2] - this.y[i3 + 2]);
    let h00 = m, h01 = 0, h02 = 0, h11 = m, h12 = 0, h22 = m;
    for (let a = this.adjStart[i], ae = this.adjStart[i + 1]; a < ae; a++) {
      const tk = this.adj[a];
      const t = tk >> 2, k = tk & 3;
      const p0 = T[t * 4] * 3, p1 = T[t * 4 + 1] * 3, p2 = T[t * 4 + 2] * 3, p3 = T[t * 4 + 3] * 3;
      const o = t * 9;
      const e1x = x[p1] - x[p0], e1y = x[p1 + 1] - x[p0 + 1], e1z = x[p1 + 2] - x[p0 + 2];
      const e2x = x[p2] - x[p0], e2y = x[p2 + 1] - x[p0 + 1], e2z = x[p2 + 2] - x[p0 + 2];
      const e3x = x[p3] - x[p0], e3y = x[p3 + 1] - x[p0 + 1], e3z = x[p3 + 2] - x[p0 + 2];
      // F = Ds Dm^-1 (columns f0, f1, f2)
      const d00 = D[o], d01 = D[o + 1], d02 = D[o + 2], d10 = D[o + 3], d11 = D[o + 4], d12 = D[o + 5];
      const d20 = D[o + 6], d21 = D[o + 7], d22 = D[o + 8];
      const f00 = e1x * d00 + e2x * d10 + e3x * d20, f10 = e1y * d00 + e2y * d10 + e3y * d20, f20 = e1z * d00 + e2z * d10 + e3z * d20;
      const f01 = e1x * d01 + e2x * d11 + e3x * d21, f11 = e1y * d01 + e2y * d11 + e3y * d21, f21 = e1z * d01 + e2z * d11 + e3z * d21;
      const f02 = e1x * d02 + e2x * d12 + e3x * d22, f12 = e1y * d02 + e2y * d12 + e3y * d22, f22 = e1z * d02 + e2z * d12 + e3z * d22;
      // cof(F) columns: c0 = f1 × f2, c1 = f2 × f0, c2 = f0 × f1
      const c00 = f11 * f22 - f21 * f12, c10 = f21 * f02 - f01 * f22, c20 = f01 * f12 - f11 * f02;
      const c01 = f12 * f20 - f22 * f10, c11 = f22 * f00 - f02 * f20, c21 = f02 * f10 - f12 * f00;
      const c02 = f10 * f21 - f20 * f11, c12 = f20 * f01 - f00 * f21, c22 = f00 * f11 - f10 * f01;
      const J = f00 * c00 + f10 * c10 + f20 * c20;
      const mu = this.muEff[t], la = this.lambdaEff[t];
      const s = la * (J - 1 - mu / la);
      // b = ∂F/∂x_i row vector
      let b0, b1, b2;
      if (k === 0) { b0 = -(d00 + d10 + d20); b1 = -(d01 + d11 + d21); b2 = -(d02 + d12 + d22); }
      else { const r = (k - 1) * 3; b0 = D[o + r]; b1 = D[o + r + 1]; b2 = D[o + r + 2]; }
      const V = this.vol[t];
      // P b = μ F b + s cof(F) b ; g = cof(F) b
      const gx = c00 * b0 + c01 * b1 + c02 * b2, gy = c10 * b0 + c11 * b1 + c12 * b2, gz = c20 * b0 + c21 * b1 + c22 * b2;
      fx -= V * (mu * (f00 * b0 + f01 * b1 + f02 * b2) + s * gx);
      fy -= V * (mu * (f10 * b0 + f11 * b1 + f12 * b2) + s * gy);
      fz -= V * (mu * (f20 * b0 + f21 * b1 + f22 * b2) + s * gz);
      const bb = V * mu * (b0 * b0 + b1 * b1 + b2 * b2);
      const vl = V * la;
      h00 += bb + vl * gx * gx; h11 += bb + vl * gy * gy; h22 += bb + vl * gz * gz;
      h01 += vl * gx * gy; h02 += vl * gx * gz; h12 += vl * gy * gz;
    }
    // Penalty contact + lagged friction against colliders.
    const cols = this.colliders;
    for (let c = 0; c < cols.length; c++) {
      const d = cols[c].distanceNormal(x[i3], x[i3 + 1], x[i3 + 2], _nrm) - this.contactRadius;
      if (!(d < 0)) continue;
      const kc = this.contactStiffness;
      const nx = _nrm[0], ny = _nrm[1], nz = _nrm[2];
      fx -= kc * d * nx; fy -= kc * d * ny; fz -= kc * d * nz;
      h00 += kc * nx * nx; h11 += kc * ny * ny; h22 += kc * nz * nz;
      h01 += kc * nx * ny; h02 += kc * nx * nz; h12 += kc * ny * nz;
      if (this.friction > 0) {
        const lam = -kc * d;
        let ux = x[i3] - this.xt[i3], uy = x[i3 + 1] - this.xt[i3 + 1], uz = x[i3 + 2] - this.xt[i3 + 2];
        const un = ux * nx + uy * ny + uz * nz;
        ux -= un * nx; uy -= un * ny; uz -= un * nz;
        const ut = Math.hypot(ux, uy, uz);
        const eps = this.frictionEps * this.dt;
        const k1 = (this.friction * lam) / (ut > eps ? ut : eps);
        fx -= k1 * ux; fy -= k1 * uy; fz -= k1 * uz;
        // k1 · (I − n nᵀ)
        h00 += k1 * (1 - nx * nx); h11 += k1 * (1 - ny * ny); h22 += k1 * (1 - nz * nz);
        h01 -= k1 * nx * ny; h02 -= k1 * nx * nz; h12 -= k1 * ny * nz;
      }
    }
    // 3×3 solve (symmetric, explicit inverse).
    const A00 = h11 * h22 - h12 * h12, A01 = h02 * h12 - h01 * h22, A02 = h01 * h12 - h02 * h11;
    const det = h00 * A00 + h01 * A01 + h02 * A02;
    if (!(Math.abs(det) > 1e-30)) return;
    const A11 = h00 * h22 - h02 * h02, A12 = h01 * h02 - h00 * h12, A22 = h00 * h11 - h01 * h01;
    const id = 1 / det;
    x[i3] += (A00 * fx + A01 * fy + A02 * fz) * id;
    x[i3 + 1] += (A01 * fx + A11 * fy + A12 * fz) * id;
    x[i3 + 2] += (A02 * fx + A12 * fy + A22 * fz) * id;
  }

  _sweep() {
    const invH2 = 1 / (this.dt * this.dt);
    const fixed = this.fixed;
    for (let c = 0; c < this.colorCount; c++) {
      for (let j = this.colorStart[c], e = this.colorStart[c + 1]; j < e; j++) {
        const i = this.colorOrder[j];
        if (!fixed[i]) this._solveVertex(i, invH2);
      }
    }
  }

  _rampUpdate() {
    const T = this.tetCount, x = this.x, D = this.Dinv, tets = this.tets;
    const bm = this.rampBeta * this.mu, bl = this.rampBeta * this.lambda;
    for (let t = 0; t < T; t++) {
      const p0 = tets[t * 4] * 3, p1 = tets[t * 4 + 1] * 3, p2 = tets[t * 4 + 2] * 3, p3 = tets[t * 4 + 3] * 3;
      const o = t * 9;
      const e1x = x[p1] - x[p0], e1y = x[p1 + 1] - x[p0 + 1], e1z = x[p1 + 2] - x[p0 + 2];
      const e2x = x[p2] - x[p0], e2y = x[p2 + 1] - x[p0 + 1], e2z = x[p2 + 2] - x[p0 + 2];
      const e3x = x[p3] - x[p0], e3y = x[p3 + 1] - x[p0 + 1], e3z = x[p3 + 2] - x[p0 + 2];
      let fn = 0;
      const F = _F;
      for (let c = 0; c < 3; c++) {
        const a = D[o + c], b = D[o + 3 + c], d = D[o + 6 + c];
        F[c] = e1x * a + e2x * b + e3x * d; F[3 + c] = e1y * a + e2y * b + e3y * d; F[6 + c] = e1z * a + e2z * b + e3z * d;
      }
      for (let q = 0; q < 9; q++) fn += F[q] * F[q];
      const J = F[0] * (F[4] * F[8] - F[5] * F[7]) - F[1] * (F[3] * F[8] - F[5] * F[6]) + F[2] * (F[3] * F[7] - F[4] * F[6]);
      const cdev = Math.sqrt(Math.max(0, fn - 3));
      const cvol = Math.abs(J - 1);
      this.muEff[t] = Math.min(this.mu, this.muEff[t] + bm * cdev);
      this.lambdaEff[t] = Math.min(this.lambda, this.lambdaEff[t] + bl * cvol);
    }
  }

  /** Advances one implicit-Euler step of `dt`. Returns `stats`. */
  step() {
    const t0 = now();
    const n3 = this.count * 3;
    const x = this.x, xt = this.xt, v = this.v, y = this.y, g = this.gravity, h = this.dt;
    const fixed = this.fixed;
    xt.set(x);
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      if (fixed[i]) { y[o] = x[o]; y[o + 1] = x[o + 1]; y[o + 2] = x[o + 2]; continue; }
      for (let c = 0; c < 3; c++) y[o + c] = x[o + c] + h * v[o + c] + h * h * g[c];
    }
    // Initial guess: inertial target (Alg. 3 line 3).
    for (let i = 0; i < n3; i++) x[i] = y[i];
    const dat = this.dat;
    if (dat) {
      this.datBase.set(xt);
      dat.detect(this.datBase);
      dat.project(this.datBase, x);
    }
    if (this.stiffnessRamp) {
      if (!this._rampInit) { this.muEff.fill(this.rampFloor * this.mu); this.lambdaEff.fill(this.rampFloor * this.lambda); this._rampInit = true; }
      for (let t = 0; t < this.tetCount; t++) {
        this.muEff[t] = Math.max(this.rampFloor * this.mu, this.rampDecay * this.muEff[t]);
        this.lambdaEff[t] = Math.max(this.rampFloor * this.lambda, this.rampDecay * this.lambdaEff[t]);
      }
    } else if (this._rampInit) {
      this.muEff.fill(this.mu); this.lambdaEff.fill(this.lambda); this._rampInit = false;
    }
    const acc = this.accelerator;
    acc.begin(x);
    let accelMs = 0;
    const trace = this.energyTrace;
    for (let k = 1; k <= this.iterations; k++) {
      if (this.stiffnessRamp) this._rampUpdate();
      this._sweep(); // x = x̂ = Φ(x_{k−1})
      const ta = now();
      acc.after(k, x, fixed);
      accelMs += now() - ta;
      if (dat) {
        if (k % this.datDetectEvery === 0) {
          dat.project(this.datBase, x);
          this.datBase.set(x);
          dat.detect(this.datBase);
        } else dat.project(this.datBase, x);
        acc.sync(x); // keep acceleration history consistent with the truncated iterate
      }
      if (trace) trace[k - 1] = this.elasticEnergy();
    }
    const ih = 1 / h;
    for (let i = 0; i < n3; i++) v[i] = (x[i] - xt[i]) * ih;
    this.stats.ms = now() - t0;
    this.stats.accelMs = accelMs;
    this.stats.aaMixes = acc.stats.aaMixes;
    this.stats.aaSkipped = acc.stats.aaSkipped;
    this.stats.iterations = this.iterations;
    return this.stats;
  }

  /** Total elastic potential E = Σ V ψ(F) with the target (μ, λ), zero at rest. */
  elasticEnergy(x = this.x) {
    const T = this.tetCount, D = this.Dinv, tets = this.tets, mu = this.mu, la = this.lambda;
    const alpha = 1 + mu / la;
    const e0 = 0.5 * la * (1 - alpha) * (1 - alpha);
    let E = 0;
    const F = _F;
    for (let t = 0; t < T; t++) {
      const p0 = tets[t * 4] * 3, p1 = tets[t * 4 + 1] * 3, p2 = tets[t * 4 + 2] * 3, p3 = tets[t * 4 + 3] * 3;
      const o = t * 9;
      const e1x = x[p1] - x[p0], e1y = x[p1 + 1] - x[p0 + 1], e1z = x[p1 + 2] - x[p0 + 2];
      const e2x = x[p2] - x[p0], e2y = x[p2 + 1] - x[p0 + 1], e2z = x[p2 + 2] - x[p0 + 2];
      const e3x = x[p3] - x[p0], e3y = x[p3 + 1] - x[p0 + 1], e3z = x[p3 + 2] - x[p0 + 2];
      let fn = 0;
      for (let c = 0; c < 3; c++) {
        const a = D[o + c], b = D[o + 3 + c], d = D[o + 6 + c];
        F[c] = e1x * a + e2x * b + e3x * d; F[3 + c] = e1y * a + e2y * b + e3y * d; F[6 + c] = e1z * a + e2z * b + e3z * d;
      }
      for (let q = 0; q < 9; q++) fn += F[q] * F[q];
      const J = F[0] * (F[4] * F[8] - F[5] * F[7]) - F[1] * (F[3] * F[8] - F[5] * F[6]) + F[2] * (F[3] * F[7] - F[4] * F[6]);
      E += this.vol[t] * (0.5 * mu * (fn - 3) + 0.5 * la * (J - alpha) * (J - alpha) - e0);
    }
    return E;
  }

  /** Incremental potential G(x) = 1/(2h²)‖x − y‖²_M + E(x) − Σ m gᵀx terms folded in y (Eq. 2). */
  variationalEnergy(x = this.x) {
    const ih2 = 1 / (this.dt * this.dt);
    let G = this.elasticEnergy(x);
    for (let i = 0; i < this.count; i++) {
      if (this.fixed[i]) continue;
      const o = i * 3;
      const dx = x[o] - this.y[o], dy = x[o + 1] - this.y[o + 1], dz = x[o + 2] - this.y[o + 2];
      G += 0.5 * this.mass[i] * ih2 * (dx * dx + dy * dy + dz * dz);
    }
    return G;
  }

  /** Number of tets with non-positive volume. */
  invertedCount(x = this.x) {
    let c = 0;
    const T = this.tets;
    for (let t = 0; t < T.length; t += 4) if (signedTetVolume(x, T[t], T[t + 1], T[t + 2], T[t + 3]) <= 0) c++;
    return c;
  }
}

const _F = new Float64Array(9);
