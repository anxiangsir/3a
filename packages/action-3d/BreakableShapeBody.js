// Dissectible soft body: PBD particle grid with overlapping, breakable shape-matching regions (cut / tear / excise),
// rendered as instanced textured volumetric splats. Implements
// - Tim McGraw, Jack Myers, "Real-Time Dissectible Deformable Models Using High-Performance Breakable Shape
//   Constraints", Proc. ACM CGIT 9(4), Article 60 (HPG 2026), https://doi.org/10.1145/3820013:
//   4×4×4-particle regions with stride 2 (a particle belongs to ≤ 8 regions), region transform F = βA + (1 − β)R
//   (Eq. 2), goal blending of region and connected-component transforms with w_ij = exp(−‖x_i − x̄_j‖²/(4R_p)²)
//   (Eq. 3), x ← x + α(g − x) (Alg. 1/5), union-find components every frame; cutting by cloning cut regions and
//   replacing particles on the far side with low-mass ghosts (Alg. 6); progressive tearing by removing ≤ 1 particle
//   per region per step when its least-squares residual exceeds ε_tear, splitting the torn cell's splats by the
//   plane ⟂ to the stretch vector (Alg. 7, Fig. 9); excision of a tissue class by cloning regions into homogeneous
//   regions (Alg. 8). Splats live in 3×3×3 cells per region, are positioned by the same blended transform and are
//   validity-masked per region.
// - Position Based Dynamics, Müller et al., JVCIR 2007, https://doi.org/10.1016/j.jvcir.2007.01.005; meshless shape
//   matching, Müller et al., SIGGRAPH 2005, https://doi.org/10.1145/1073204.1073216; rotation extraction, Müller et
//   al., MIG 2016, https://doi.org/10.1145/2994258.2994269.
// - Optional penetration-free particle collision via Divide and Truncate (`DivideAndTruncate.js`).
// Reductions (CPU / WebGL2 instead of compute + mesh shaders): CPU solver at modest particle counts, 3×3×3 splats
// per cell by default (paper 4×4×4), and a fracture-exposure flag per splat instead of the per-splat SDF with
// level-set redistancing (only exposed / shell splats are drawn).
import * as THREE from "three";
import { DivideAndTruncate, DAT_PLANAR } from "./DivideAndTruncate.js";

const _A = new Float64Array(9);
const _M = new Float64Array(9);
const _R = new Float64Array(9);
const _F = new Float64Array(9);
const _c = new Float64Array(3);
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const GHOST_MASS = 0.1;

// Rotation of A via Müller et al. 2016 (warm-started quaternion `Q[o..o+3]`, updated in place); writes _R.
function extractRotation(A, Q, o, iters) {
  let qx = Q[o], qy = Q[o + 1], qz = Q[o + 2], qw = Q[o + 3];
  for (let it = 0; it < iters; it++) {
    quatToMat(qx, qy, qz, qw, _R);
    const wx = (_R[3] * A[6] - _R[6] * A[3]) + (_R[4] * A[7] - _R[7] * A[4]) + (_R[5] * A[8] - _R[8] * A[5]);
    const wy = (_R[6] * A[0] - _R[0] * A[6]) + (_R[7] * A[1] - _R[1] * A[7]) + (_R[8] * A[2] - _R[2] * A[8]);
    const wz = (_R[0] * A[3] - _R[3] * A[0]) + (_R[1] * A[4] - _R[4] * A[1]) + (_R[2] * A[5] - _R[5] * A[2]);
    const dot = _R[0] * A[0] + _R[3] * A[3] + _R[6] * A[6] + _R[1] * A[1] + _R[4] * A[4] + _R[7] * A[7] + _R[2] * A[2] + _R[5] * A[5] + _R[8] * A[8];
    const inv = 1 / (Math.abs(dot) + 1e-9);
    const ox = wx * inv, oy = wy * inv, oz = wz * inv;
    const w = Math.hypot(ox, oy, oz);
    if (w < 1e-9) break;
    const h = 0.5 * w, s = Math.sin(h) / w, c = Math.cos(h);
    const ax = ox * s, ay = oy * s, az = oz * s;
    const nx = c * qx + ax * qw + ay * qz - az * qy;
    const ny = c * qy - ax * qz + ay * qw + az * qx;
    const nz = c * qz + ax * qy - ay * qx + az * qw;
    const nw = c * qw - ax * qx - ay * qy - az * qz;
    const l = 1 / Math.hypot(nx, ny, nz, nw);
    qx = nx * l; qy = ny * l; qz = nz * l; qw = nw * l;
  }
  Q[o] = qx; Q[o + 1] = qy; Q[o + 2] = qz; Q[o + 3] = qw;
  quatToMat(qx, qy, qz, qw, _R);
}

function quatToMat(qx, qy, qz, qw, R) {
  const xx = qx * qx, yy = qy * qy, zz = qz * qz, xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
  R[0] = 1 - 2 * (yy + zz); R[1] = 2 * (xy - wz); R[2] = 2 * (xz + wy);
  R[3] = 2 * (xy + wz); R[4] = 1 - 2 * (xx + zz); R[5] = 2 * (yz - wx);
  R[6] = 2 * (xz - wy); R[7] = 2 * (yz + wx); R[8] = 1 - 2 * (xx + yy);
}

// Inverse of symmetric 3×3 S (row-major) into out; returns false when (near) singular.
function invSym3(S, o, out, oo) {
  const a = S[o], b = S[o + 1], c = S[o + 2], d = S[o + 4], e = S[o + 5], f = S[o + 8];
  const A00 = d * f - e * e, A01 = c * e - b * f, A02 = b * e - c * d;
  const det = a * A00 + b * A01 + c * A02;
  const scale = (a + d + f) / 3;
  if (!(Math.abs(det) > 1e-6 * scale * scale * scale)) return false;
  const id = 1 / det;
  out[oo] = A00 * id; out[oo + 1] = A01 * id; out[oo + 2] = A02 * id;
  out[oo + 3] = A01 * id; out[oo + 4] = (a * f - c * c) * id; out[oo + 5] = (b * c - a * e) * id;
  out[oo + 6] = A02 * id; out[oo + 7] = (b * c - a * e) * id; out[oo + 8] = (a * d - b * b) * id;
  return true;
}

// Segment p–q vs triangle T[0..8] (Möller–Trumbore restricted to the segment).
function segmentHitsTriangle(px, py, pz, qx, qy, qz, T, o) {
  const dx = qx - px, dy = qy - py, dz = qz - pz;
  const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2];
  const e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2];
  const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
  const a = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(a) < 1e-14) return false;
  const f = 1 / a;
  const sx = px - T[o], sy = py - T[o + 1], sz = pz - T[o + 2];
  const u = f * (sx * hx + sy * hy + sz * hz);
  if (u < 0 || u > 1) return false;
  const rx = sy * e1z - sz * e1y, ry = sz * e1x - sx * e1z, rz = sx * e1y - sy * e1x;
  const v = f * (dx * rx + dy * ry + dz * rz);
  if (v < 0 || u + v > 1) return false;
  const t = f * (e2x * rx + e2y * ry + e2z * rz);
  return t >= 0 && t <= 1;
}

// Signed distance to a piecewise-planar cut path (list of triangles): unsigned distance to the nearest triangle,
// signed by that triangle's plane (ψ in Alg. 6).
const _tri = new THREE.Triangle();
const _pt = new THREE.Vector3();
const _cl = new THREE.Vector3();
function cutDistance(T, nTri, x, y, z) {
  let best = Infinity, sign = 1;
  _pt.set(x, y, z);
  for (let t = 0; t < nTri; t++) {
    const o = t * 9;
    _tri.a.set(T[o], T[o + 1], T[o + 2]); _tri.b.set(T[o + 3], T[o + 4], T[o + 5]); _tri.c.set(T[o + 6], T[o + 7], T[o + 8]);
    _tri.closestPointToPoint(_pt, _cl);
    const d = _cl.distanceToSquared(_pt);
    if (d < best) {
      best = d;
      const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2];
      const e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      sign = (x - T[o]) * nx + (y - T[o + 1]) * ny + (z - T[o + 2]) * nz >= 0 ? 1 : -1;
    }
  }
  return sign * Math.sqrt(best);
}

/** Default tissue classes: 0 skin, 1 fat, 2 muscle, 3 bone, 4 organ (an excisable ellipsoid). */
export const DEFAULT_TISSUE_PALETTE = [
  [0.86, 0.6, 0.5], [0.96, 0.84, 0.5], [0.7, 0.15, 0.17], [0.93, 0.9, 0.8], [0.45, 0.2, 0.42],
];

/** Default procedural anatomy (normalised rest coords u, v, w ∈ [0, 1]) → tissue class. */
export function defaultTissue(u, v, w) {
  const cx = u - 0.5, cy = v - 0.5, cz = w - 0.5;
  const shell = 0.5 - Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz));
  if (shell < 0.05) return 0;
  if (shell < 0.11) return 1;
  if (((cx + 0.18) / 0.17) ** 2 + (cy / 0.22) ** 2 + ((cz - 0.12) / 0.2) ** 2 < 1) return 4;
  if (Math.hypot(cx - 0.17, cy) < 0.09) return 3;
  return 2;
}

/**
 * Breakable shape-constraint body (D3). Rest shape = occupied cells of a particle grid (`occupancy`), interior =
 * `tissue` classes with `palette` colours. `step(dt)` runs Alg. 1; dissect with `cut(triangles)`, progressive
 * `tearThreshold`, and `excise(classId)`.
 */
export class BreakableShapeBody {
  /**
   * @param {object} opts
   * @param {number[]} [opts.dims] particle grid [nx, ny, nz]
   * @param {number[]} [opts.size] rest extent (m); `center` rest centre
   * @param {(u:number, v:number, w:number) => boolean} [opts.occupancy] inside test (normalised rest coords)
   * @param {(u:number, v:number, w:number) => number} [opts.tissue] tissue class id (0..31)
   * @param {number[][]} [opts.palette] RGB per tissue class
   * @param {number} [opts.splatsPerCell] S (S³ splats per cell; paper 4)
   * @param {number} [opts.alpha] particle stiffness α; [opts.beta] β of F = βA + (1 − β)R
   * @param {number} [opts.componentWeight] w_k of the connected-component constraint
   * @param {number} [opts.iterations] constraint iterations per frame (paper n_substep = 7)
   * @param {number} [opts.tearThreshold] residual / spacing that tears a particle out of a region (Infinity = off)
   * @param {Array} [opts.colliders] Dat* colliders; [opts.dat] Divide-and-Truncate post-step (true/options/false)
   */
  constructor({
    dims = [13, 8, 13], size = [1, 0.55, 1], center = [0, 0.3, 0], occupancy = null, tissue = defaultTissue,
    palette = DEFAULT_TISSUE_PALETTE, splatsPerCell = 3, alpha = 0.6, beta = 0.5, componentWeight = 0.02,
    iterations = 7, substeps = 1, gravity = [0, -9.8, 0], damping = 0.5, tearThreshold = Infinity, colliders = [],
    dat = true, friction = 0.6,
  } = {}) {
    const [nx, ny, nz] = dims;
    this.dims = dims;
    this.size = size;
    this.center = center;
    this.h = [size[0] / (nx - 1), size[1] / (ny - 1), size[2] / (nz - 1)];
    this.spacing = Math.max(this.h[0], this.h[1], this.h[2]);
    this.Rp = 0.5 * this.spacing;
    this.alpha = alpha;
    this.beta = beta;
    this.componentWeight = componentWeight;
    this.iterations = iterations;
    this.substeps = substeps;
    this.gravity = Float64Array.from(gravity);
    this.damping = damping;
    this.tearThreshold = tearThreshold;
    this.colliders = colliders;
    this.friction = friction;
    this.palette = palette;
    const occ = occupancy || (() => true);
    const S = (this.S = splatsPerCell);
    const S3 = (this.S3 = S * S * S);

    // Cells and splats (cell = particle-grid cube indexed by its min corner).
    const ncx = nx - 1, ncy = ny - 1, ncz = nz - 1;
    this.cellOfGrid = new Int32Array(ncx * ncy * ncz).fill(-1);
    const cellIJK = [];
    const splatRest = [], splatClass = [], splatAliveL = [];
    const toWorld = (u, v, w, out, o) => {
      out[o] = center[0] + (u - 0.5) * size[0]; out[o + 1] = center[1] + (v - 0.5) * size[1]; out[o + 2] = center[2] + (w - 0.5) * size[2];
    };
    const tmp = [0, 0, 0];
    for (let i = 0; i < ncx; i++) for (let j = 0; j < ncy; j++) for (let k = 0; k < ncz; k++) {
      let any = false;
      const start = splatRest.length;
      for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) for (let d = 0; d < S; d++) {
        const u = (i + (a + 0.5) / S) / ncx, v = (j + (b + 0.5) / S) / ncy, w = (k + (d + 0.5) / S) / ncz;
        const inside = occ(u, v, w);
        any ||= inside;
        toWorld(u, v, w, tmp, 0);
        splatRest.push(tmp[0], tmp[1], tmp[2]);
        splatClass.push(inside ? tissue(u, v, w) : 0);
        splatAliveL.push(inside ? 1 : 0);
      }
      if (!any) { splatRest.length = start; splatClass.length = start / 3; splatAliveL.length = start / 3; continue; }
      this.cellOfGrid[(i * ncy + j) * ncz + k] = cellIJK.length / 3;
      cellIJK.push(i, j, k);
    }
    const C = (this.cellCount = cellIJK.length / 3);
    this.cellIJK = Int32Array.from(cellIJK);
    this.splatCount = C * S3;
    this.splatRest = Float64Array.from(splatRest);
    this.splatClass = Uint8Array.from(splatClass);
    this.splatAlive = Uint8Array.from(splatAliveL);
    this.splatPos = new Float32Array(this.splatCount * 3);
    this.splatExposed = new Uint8Array(this.splatCount);
    this.splatRadius = (0.62 * this.spacing) / S;
    this.cellClasses = new Uint32Array(C);
    for (let c = 0; c < C; c++) for (let s = 0; s < S3; s++) if (this.splatAlive[c * S3 + s]) this.cellClasses[c] |= 1 << this.splatClass[c * S3 + s];
    // Shell / tissue-boundary splats (exposed from the start or once a class is excised).
    this.splatClassBoundary = new Uint8Array(this.splatCount);
    for (let c = 0; c < C; c++) {
      const ci = this.cellIJK[c * 3], cj = this.cellIJK[c * 3 + 1], ck = this.cellIJK[c * 3 + 2];
      for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) for (let d = 0; d < S; d++) {
        const s = c * S3 + (a * S + b) * S + d;
        if (!this.splatAlive[s]) continue;
        const gi = ci * S + a, gj = cj * S + b, gk = ck * S + d;
        for (let n = 0; n < 6; n++) {
          const o = this._splatAt(gi + (n === 0) - (n === 1), gj + (n === 2) - (n === 3), gk + (n === 4) - (n === 5));
          if (o < 0 || !this.splatAlive[o]) this.splatExposed[s] = 1;
          else if (this.splatClass[o] !== this.splatClass[s]) this.splatClassBoundary[s] = 1;
        }
      }
    }

    // Particles: every corner of an occupied cell; ghosts are appended at run time.
    const gridIndex = new Int32Array(nx * ny * nz).fill(-1);
    let n = 0;
    for (let c = 0; c < C; c++) {
      const ci = this.cellIJK[c * 3], cj = this.cellIJK[c * 3 + 1], ck = this.cellIJK[c * 3 + 2];
      for (let q = 0; q < 8; q++) {
        const g = ((ci + (q & 1)) * ny + (cj + ((q >> 1) & 1))) * nz + (ck + ((q >> 2) & 1));
        if (gridIndex[g] < 0) gridIndex[g] = n++;
      }
    }
    this.gridIndex = gridIndex;
    this.realCount = n;
    this._allocParticles(Math.max(64, n * 3));
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
      const p = gridIndex[(i * ny + j) * nz + k];
      if (p < 0) continue;
      toWorld(i / ncx, j / ncy, k / ncz, this.r, p * 3);
      this.gi[p * 3] = i; this.gi[p * 3 + 1] = j; this.gi[p * 3 + 2] = k;
      this.mass[p] = 1;
      this.alive[p] = 1;
    }
    this.count = n;
    this.x.set(this.r.subarray(0, n * 3));
    this.p.set(this.r.subarray(0, n * 3));

    // Regions: 4×4×4 particle windows with stride 2.
    this.nax = Math.max(1, Math.ceil((nx - 4) / 2) + 1);
    this.nay = Math.max(1, Math.ceil((ny - 4) / 2) + 1);
    this.naz = Math.max(1, Math.ceil((nz - 4) / 2) + 1);
    this.originHead = new Int32Array(this.nax * this.nay * this.naz).fill(-1);
    this._allocRegions(this.nax * this.nay * this.naz * 2);
    this.regionCount = 0;
    for (let a = 0; a < this.nax; a++) for (let b = 0; b < this.nay; b++) for (let c = 0; c < this.naz; c++) {
      let hasCell = false;
      for (let q = 0; q < 27 && !hasCell; q++) hasCell = this._cellIn(a, b, c, q) >= 0;
      if (!hasCell) continue;
      const R = this._addRegion((a * this.nay + b) * this.naz + c);
      for (let q = 0; q < 64; q++) {
        const i = 2 * a + (q >> 4), j = 2 * b + ((q >> 2) & 3), k = 2 * c + (q & 3);
        this.slots[R * 64 + q] = i < nx && j < ny && k < nz ? gridIndex[(i * ny + j) * nz + k] : -1;
      }
      for (let q = 0; q < 27; q++) {
        const cell = this._cellIn(a, b, c, q);
        if (cell < 0) continue;
        for (let s = 0; s < S3; s++) this.regionSplat[(R * 27 + q) * S3 + s] = this.splatAlive[cell * S3 + s];
      }
      this._updateRegionRest(R);
    }

    this.dat = null;
    if (dat && colliders.length) {
      const o = typeof dat === "object" ? dat : {};
      this._datActive = new Uint8Array(this.cap);
      this.dat = new DivideAndTruncate({
        count: this.cap, mode: o.mode || DAT_PLANAR, relaxation: o.relaxation ?? 0.9, thickness: o.thickness ?? this.Rp * 0.5,
        queryRadius: o.queryRadius ?? this.spacing, colliders, active: this._datActive,
      });
    }
    this._uf = new Int32Array(this.cap);
    this._comp = new Int32Array(this.cap);
    this.topologyVersion = 0;
    this.mesh = null;
    this.stats = { ms: 0, particlesPerMs: 0, regions: this.regionCount, ghosts: 0, components: 1, tornParticles: 0, maxSpeed: 0, kinetic: 0 };
    this._computeComponents();
    this.updateSplats();
  }

  // ----- storage -----------------------------------------------------------------------------------------------
  _allocParticles(cap) {
    const grow = (old, n, T) => { const a = new T(n); if (old) a.set(old.subarray(0, Math.min(old.length, n))); return a; };
    this.x = grow(this.x, cap * 3, Float64Array);
    this.p = grow(this.p, cap * 3, Float64Array);
    this.v = grow(this.v, cap * 3, Float64Array);
    this.r = grow(this.r, cap * 3, Float64Array);
    this.gi = grow(this.gi, cap * 3, Int32Array);
    this.mass = grow(this.mass, cap, Float64Array);
    this.ghost = grow(this.ghost, cap, Uint8Array);
    this.alive = grow(this.alive, cap, Uint8Array);
    this.pinned = grow(this.pinned, cap, Uint8Array);
    this.pinTarget = grow(this.pinTarget, cap * 3, Float64Array);
    this.gsum = grow(this.gsum, cap * 3, Float64Array);
    this.wsum = grow(this.wsum, cap, Float64Array);
    this.resid = grow(this.resid, cap, Float64Array);
    this.cap = cap;
    if (this.dat) {
      // Re-create the DAT instance for the new capacity (topology events only).
      const old = this.dat;
      this._datActive = grow(this._datActive, cap, Uint8Array);
      this.dat = new DivideAndTruncate({
        count: cap, mode: old.mode, relaxation: old.relaxation, thickness: old.thickness, queryRadius: old.queryRadius,
        colliders: old.colliders, active: this._datActive,
      });
    }
    if (this._uf) { this._uf = new Int32Array(cap); this._comp = new Int32Array(cap); this._compVersion = -1; }
  }

  _allocRegions(cap) {
    const grow = (old, n, T) => { const a = new T(n); if (old) a.set(old.subarray(0, Math.min(old.length, n))); return a; };
    const S3 = this.S3;
    this.slots = grow(this.slots, cap * 64, Int32Array);
    this.regionOrigin = grow(this.regionOrigin, cap, Int32Array);
    this.regionNext = grow(this.regionNext, cap, Int32Array);
    this.regionSplat = grow(this.regionSplat, cap * 27 * S3, Uint8Array);
    this.regionClasses = grow(this.regionClasses, cap, Uint32Array);
    this.rbar = grow(this.rbar, cap * 3, Float64Array);
    this.xbar = grow(this.xbar, cap * 3, Float64Array);
    this.Aqq = grow(this.Aqq, cap * 9, Float64Array);
    this.AqqOk = grow(this.AqqOk, cap, Uint8Array);
    this.Freg = grow(this.Freg, cap * 9, Float64Array);
    this.Areg = grow(this.Areg, cap * 9, Float64Array);
    this.Qreg = grow(this.Qreg, cap * 4, Float64Array);
    this.regionComp = grow(this.regionComp, cap, Int32Array);
    this.regionCap = cap;
  }

  _addRegion(origin) {
    if (this.regionCount >= this.regionCap) this._allocRegions(this.regionCap * 2);
    const R = this.regionCount++;
    this.regionOrigin[R] = origin;
    this.regionNext[R] = this.originHead[origin];
    this.originHead[origin] = R;
    this.Qreg[R * 4 + 3] = 1;
    this.regionClasses[R] = 0xffffffff;
    return R;
  }

  _newGhost(p) {
    if (this.count >= this.cap) this._allocParticles(this.cap * 2);
    const g = this.count++;
    for (let c = 0; c < 3; c++) {
      this.x[g * 3 + c] = this.x[p * 3 + c]; this.p[g * 3 + c] = this.p[p * 3 + c];
      this.v[g * 3 + c] = this.v[p * 3 + c]; this.r[g * 3 + c] = this.r[p * 3 + c]; this.gi[g * 3 + c] = this.gi[p * 3 + c];
    }
    this.mass[g] = GHOST_MASS;
    this.ghost[g] = 1;
    this.alive[g] = 1;
    return g;
  }

  _splatAt(gi, gj, gk) {
    const S = this.S, [nx, ny, nz] = this.dims;
    if (gi < 0 || gj < 0 || gk < 0) return -1;
    const ci = Math.floor(gi / S), cj = Math.floor(gj / S), ck = Math.floor(gk / S);
    if (ci >= nx - 1 || cj >= ny - 1 || ck >= nz - 1) return -1;
    const cell = this.cellOfGrid[(ci * (ny - 1) + cj) * (nz - 1) + ck];
    if (cell < 0) return -1;
    return cell * this.S3 + ((gi - ci * S) * S + (gj - cj * S)) * S + (gk - ck * S);
  }

  // Global cell of local cell q (0..26) of region origin (a, b, c), or −1.
  _cellIn(a, b, c, q) {
    const [nx, ny, nz] = this.dims;
    const i = 2 * a + Math.floor(q / 9), j = 2 * b + (Math.floor(q / 3) % 3), k = 2 * c + (q % 3);
    if (i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return -1;
    return this.cellOfGrid[(i * (ny - 1) + j) * (nz - 1) + k];
  }

  // Rest centroid and Aqq^-1 of a region (after membership / mass changes).
  _updateRegionRest(R) {
    let m = 0, cx = 0, cy = 0, cz = 0;
    for (let q = 0; q < 64; q++) {
      const i = this.slots[R * 64 + q];
      if (i < 0) continue;
      const w = this.mass[i];
      cx += w * this.r[i * 3]; cy += w * this.r[i * 3 + 1]; cz += w * this.r[i * 3 + 2]; m += w;
    }
    if (m <= 0) { this.AqqOk[R] = 0; return; }
    cx /= m; cy /= m; cz /= m;
    this.rbar[R * 3] = cx; this.rbar[R * 3 + 1] = cy; this.rbar[R * 3 + 2] = cz;
    _M.fill(0);
    for (let q = 0; q < 64; q++) {
      const i = this.slots[R * 64 + q];
      if (i < 0) continue;
      const w = this.mass[i];
      const qx = this.r[i * 3] - cx, qy = this.r[i * 3 + 1] - cy, qz = this.r[i * 3 + 2] - cz;
      _M[0] += w * qx * qx; _M[1] += w * qx * qy; _M[2] += w * qx * qz;
      _M[4] += w * qy * qy; _M[5] += w * qy * qz; _M[8] += w * qz * qz;
    }
    this.AqqOk[R] = invSym3(_M, 0, this.Aqq, R * 9) ? 1 : 0;
  }

  /** Number of real (non-ghost) members of region R. */
  regionRealCount(R) {
    let n = 0;
    for (let q = 0; q < 64; q++) { const i = this.slots[R * 64 + q]; if (i >= 0 && !this.ghost[i]) n++; }
    return n;
  }

  // ----- simulation --------------------------------------------------------------------------------------------
  // Union-find over particles linked by shared regions (Alg. 1 line 2); per-region component id. Components only
  // change with topology (cut / tear / excise / ghost creation), so the result is cached per `topologyVersion`.
  _ensureComponents() {
    if (this._compVersion !== this.topologyVersion) this._computeComponents();
  }

  _find(i) {
    const uf = this._uf;
    while (uf[i] !== i) { uf[i] = uf[uf[i]]; i = uf[i]; }
    return i;
  }

  _computeComponents() {
    const uf = this._uf, n = this.count;
    for (let i = 0; i < n; i++) uf[i] = i;
    for (let R = 0; R < this.regionCount; R++) {
      let first = -1;
      for (let q = 0; q < 64; q++) {
        const i = this.slots[R * 64 + q];
        if (i < 0) continue;
        if (first < 0) { first = this._find(i); continue; }
        const r = this._find(i);
        if (r !== first) uf[r] = first;
      }
    }
    let k = 0;
    const comp = this._comp;
    comp.fill(-1, 0, n);
    for (let i = 0; i < n; i++) {
      if (!this.alive[i]) continue;
      const root = this._find(i);
      if (comp[root] < 0) comp[root] = k++;
      comp[i] = comp[root];
    }
    this.componentCount = k;
    // Pieces that contain real (non-ghost) particles.
    if (!this._seen || this._seen.length < k) this._seen = new Uint8Array(Math.max(k, this.cap));
    const seen = this._seen;
    seen.fill(0, 0, k);
    let real = 0;
    for (let i = 0; i < n; i++) {
      if (!this.alive[i] || this.ghost[i]) continue;
      const c = comp[i];
      if (c >= 0 && !seen[c]) { seen[c] = 1; real++; }
    }
    this._realComponents = real;
    this._compVersion = this.topologyVersion;
    if (!this._compX || this._compX.length < k * 3) {
      this._compX = new Float64Array(k * 6 + 6); this._compR = new Float64Array(k * 6 + 6); this._compM = new Float64Array(k * 2 + 2);
      this._compApq = new Float64Array(k * 18 + 18); this._compAqq = new Float64Array(k * 18 + 18); this._compF = new Float64Array(k * 18 + 18);
      this._compQ = new Float64Array(k * 8 + 8);
      for (let c = 0; c < k * 2 + 2; c++) this._compQ[c * 4 + 3] = 1;
    }
    for (let R = 0; R < this.regionCount; R++) {
      let id = -1;
      for (let q = 0; q < 64 && id < 0; q++) { const i = this.slots[R * 64 + q]; if (i >= 0) id = comp[i]; }
      this.regionComp[R] = id;
    }
  }

  _blendF(A, Q, qo, Fout, fo) {
    extractRotation(A, Q, qo, 3);
    const b = this.beta;
    for (let e = 0; e < 9; e++) Fout[fo + e] = b * A[e] + (1 - b) * _R[e];
  }

  // Region + component shape constraints and particle update (Alg. 5 lines 1–17) on positions P.
  _constraintPass(P) {
    const slots = this.slots, mass = this.mass, r = this.r;
    // Regions.
    for (let R = 0; R < this.regionCount; R++) {
      let m = 0, cx = 0, cy = 0, cz = 0;
      for (let q = 0; q < 64; q++) {
        const i = slots[R * 64 + q];
        if (i < 0) continue;
        const w = mass[i];
        cx += w * P[i * 3]; cy += w * P[i * 3 + 1]; cz += w * P[i * 3 + 2]; m += w;
      }
      if (m <= 0) continue;
      cx /= m; cy /= m; cz /= m;
      this.xbar[R * 3] = cx; this.xbar[R * 3 + 1] = cy; this.xbar[R * 3 + 2] = cz;
      const rx0 = this.rbar[R * 3], ry0 = this.rbar[R * 3 + 1], rz0 = this.rbar[R * 3 + 2];
      _M.fill(0);
      for (let q = 0; q < 64; q++) {
        const i = slots[R * 64 + q];
        if (i < 0) continue;
        const w = mass[i];
        const px = P[i * 3] - cx, py = P[i * 3 + 1] - cy, pz = P[i * 3 + 2] - cz;
        const qx = r[i * 3] - rx0, qy = r[i * 3 + 1] - ry0, qz = r[i * 3 + 2] - rz0;
        _M[0] += w * px * qx; _M[1] += w * px * qy; _M[2] += w * px * qz;
        _M[3] += w * py * qx; _M[4] += w * py * qy; _M[5] += w * py * qz;
        _M[6] += w * pz * qx; _M[7] += w * pz * qy; _M[8] += w * pz * qz;
      }
      const Ao = R * 9;
      if (this.AqqOk[R]) {
        const Q = this.Aqq;
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
          _A[a * 3 + b] = _M[a * 3] * Q[Ao + b] + _M[a * 3 + 1] * Q[Ao + 3 + b] + _M[a * 3 + 2] * Q[Ao + 6 + b];
        }
        this.Areg.set(_A, Ao);
        this._blendF(_A, this.Qreg, R * 4, this.Freg, Ao);
      } else {
        extractRotation(_M, this.Qreg, R * 4, 3);
        this.Freg.set(_R, Ao);
        this.Areg.set(_R, Ao);
      }
    }
    // Connected components.
    const K = this.componentCount, comp = this._comp;
    const cX = this._compX, cR = this._compR, cM = this._compM, cApq = this._compApq, cAqq = this._compAqq;
    cX.fill(0, 0, K * 3); cR.fill(0, 0, K * 3); cM.fill(0, 0, K); cApq.fill(0, 0, K * 9); cAqq.fill(0, 0, K * 9);
    const n = this.count;
    for (let i = 0; i < n; i++) {
      const k = comp[i];
      if (k < 0) continue;
      const w = mass[i];
      cM[k] += w;
      for (let c = 0; c < 3; c++) { cX[k * 3 + c] += w * P[i * 3 + c]; cR[k * 3 + c] += w * r[i * 3 + c]; }
    }
    for (let k = 0; k < K; k++) for (let c = 0; c < 3; c++) { cX[k * 3 + c] /= cM[k]; cR[k * 3 + c] /= cM[k]; }
    for (let i = 0; i < n; i++) {
      const k = comp[i];
      if (k < 0) continue;
      const w = mass[i];
      const px = P[i * 3] - cX[k * 3], py = P[i * 3 + 1] - cX[k * 3 + 1], pz = P[i * 3 + 2] - cX[k * 3 + 2];
      const qx = r[i * 3] - cR[k * 3], qy = r[i * 3 + 1] - cR[k * 3 + 1], qz = r[i * 3 + 2] - cR[k * 3 + 2];
      const o = k * 9;
      cApq[o] += w * px * qx; cApq[o + 1] += w * px * qy; cApq[o + 2] += w * px * qz;
      cApq[o + 3] += w * py * qx; cApq[o + 4] += w * py * qy; cApq[o + 5] += w * py * qz;
      cApq[o + 6] += w * pz * qx; cApq[o + 7] += w * pz * qy; cApq[o + 8] += w * pz * qz;
      cAqq[o] += w * qx * qx; cAqq[o + 1] += w * qx * qy; cAqq[o + 2] += w * qx * qz;
      cAqq[o + 4] += w * qy * qy; cAqq[o + 5] += w * qy * qz; cAqq[o + 8] += w * qz * qz;
    }
    for (let k = 0; k < K; k++) {
      const o = k * 9;
      if (invSym3(cAqq, o, _F, 0)) {
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) _A[a * 3 + b] = cApq[o + a * 3] * _F[b] + cApq[o + a * 3 + 1] * _F[3 + b] + cApq[o + a * 3 + 2] * _F[6 + b];
        this._blendF(_A, this._compQ, k * 4, this._compF, o);
      } else {
        for (let e = 0; e < 9; e++) _A[e] = cApq[o + e];
        extractRotation(_A, this._compQ, k * 4, 3);
        this._compF.set(_R, o);
      }
    }
    // Goals: blend of region transforms (Eq. 3) and the component transform.
    const gsum = this.gsum, wsum = this.wsum, resid = this.resid;
    gsum.fill(0, 0, n * 3); wsum.fill(0, 0, n); resid.fill(0, 0, n);
    const inv4Rp2 = 1 / (16 * this.Rp * this.Rp);
    for (let R = 0; R < this.regionCount; R++) {
      const Fo = R * 9, F = this.Freg, A = this.Areg;
      const cx = this.xbar[R * 3], cy = this.xbar[R * 3 + 1], cz = this.xbar[R * 3 + 2];
      const rx0 = this.rbar[R * 3], ry0 = this.rbar[R * 3 + 1], rz0 = this.rbar[R * 3 + 2];
      for (let q = 0; q < 64; q++) {
        const i = slots[R * 64 + q];
        if (i < 0) continue;
        const qx = r[i * 3] - rx0, qy = r[i * 3 + 1] - ry0, qz = r[i * 3 + 2] - rz0;
        const gx = F[Fo] * qx + F[Fo + 1] * qy + F[Fo + 2] * qz + cx;
        const gy = F[Fo + 3] * qx + F[Fo + 4] * qy + F[Fo + 5] * qz + cy;
        const gz = F[Fo + 6] * qx + F[Fo + 7] * qy + F[Fo + 8] * qz + cz;
        const dx = P[i * 3] - cx, dy = P[i * 3 + 1] - cy, dz = P[i * 3 + 2] - cz;
        const w = Math.exp(-(dx * dx + dy * dy + dz * dz) * inv4Rp2);
        gsum[i * 3] += w * gx; gsum[i * 3 + 1] += w * gy; gsum[i * 3 + 2] += w * gz; wsum[i] += w;
        // Least-squares residual |A q − p| (Eq. 1, per particle) — fracture criterion.
        const ex = A[Fo] * qx + A[Fo + 1] * qy + A[Fo + 2] * qz - dx;
        const ey = A[Fo + 3] * qx + A[Fo + 4] * qy + A[Fo + 5] * qz - dy;
        const ez = A[Fo + 6] * qx + A[Fo + 7] * qy + A[Fo + 8] * qz - dz;
        const e = Math.hypot(ex, ey, ez);
        if (e > resid[i]) resid[i] = e;
      }
    }
    const wk = this.componentWeight, alpha = this.alpha, CF = this._compF;
    for (let i = 0; i < n; i++) {
      if (!this.alive[i] || this.pinned[i] || !(wsum[i] > 0)) continue;
      const k = comp[i];
      const o = k * 9;
      const qx = r[i * 3] - cR[k * 3], qy = r[i * 3 + 1] - cR[k * 3 + 1], qz = r[i * 3 + 2] - cR[k * 3 + 2];
      const kx = CF[o] * qx + CF[o + 1] * qy + CF[o + 2] * qz + cX[k * 3];
      const ky = CF[o + 3] * qx + CF[o + 4] * qy + CF[o + 5] * qz + cX[k * 3 + 1];
      const kz = CF[o + 6] * qx + CF[o + 7] * qy + CF[o + 8] * qz + cX[k * 3 + 2];
      const iw = (1 - wk) / wsum[i];
      const gx = wk * kx + iw * gsum[i * 3], gy = wk * ky + iw * gsum[i * 3 + 1], gz = wk * kz + iw * gsum[i * 3 + 2];
      P[i * 3] += alpha * (gx - P[i * 3]);
      P[i * 3 + 1] += alpha * (gy - P[i * 3 + 1]);
      P[i * 3 + 2] += alpha * (gz - P[i * 3 + 2]);
    }
  }

  /** Pins particle i to a world target (kinematic) until `unpin(i)`. */
  pin(i, x, y, z) {
    this.pinned[i] = 1;
    this.pinTarget[i * 3] = x; this.pinTarget[i * 3 + 1] = y; this.pinTarget[i * 3 + 2] = z;
  }

  unpin(i) {
    this.pinned[i] = 0;
  }

  unpinAll() {
    this.pinned.fill(0);
  }

  /** Advances one frame (Alg. 1): PBD prediction, union-find, `iterations` constraint passes, collision, tearing. */
  step(dt) {
    const t0 = now();
    const sub = this.substeps, h = dt / sub;
    const g = this.gravity;
    const damp = Math.exp(-this.damping * h);
    for (let s = 0; s < sub; s++) {
      // Tearing (end of the previous substep) can append ghosts and grow every particle buffer and the DAT
      // instance: always read them from `this` per substep.
      const x = this.x, p = this.p, v = this.v, n = this.count;
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        if (!this.alive[i]) continue;
        if (this.pinned[i]) {
          p[o] = this.pinTarget[o]; p[o + 1] = this.pinTarget[o + 1]; p[o + 2] = this.pinTarget[o + 2];
          continue;
        }
        for (let c = 0; c < 3; c++) {
          v[o + c] = (v[o + c] + g[c] * h) * damp;
          p[o + c] = x[o + c] + v[o + c] * h;
        }
      }
      this._ensureComponents();
      const dat = this.dat;
      if (dat) {
        const datActive = this._datActive;
        for (let i = 0; i < this.cap; i++) datActive[i] = i < n && this.alive[i] && !this.ghost[i] && !this.pinned[i] ? 1 : 0;
        dat.detect(x);
      }
      for (let it = 0; it < this.iterations; it++) {
        this._constraintPass(p);
        if (dat) dat.project(x, p);
        else this._projectColliders(p);
      }
      const ih = 1 / h;
      for (let i = 0; i < n; i++) {
        if (!this.alive[i]) continue;
        const o = i * 3;
        v[o] = (p[o] - x[o]) * ih; v[o + 1] = (p[o + 1] - x[o + 1]) * ih; v[o + 2] = (p[o + 2] - x[o + 2]) * ih;
        x[o] = p[o]; x[o + 1] = p[o + 1]; x[o + 2] = p[o + 2];
      }
      this._friction(h);
      if (Number.isFinite(this.tearThreshold)) this._tear();
    }
    const ms = now() - t0;
    const v = this.v;
    let vmax = 0, ke = 0, ghosts = 0;
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i]) continue;
      if (this.ghost[i]) { ghosts++; continue; }
      const s2 = v[i * 3] ** 2 + v[i * 3 + 1] ** 2 + v[i * 3 + 2] ** 2;
      ke += 0.5 * s2;
      if (s2 > vmax) vmax = s2;
    }
    const st = this.stats;
    st.ms = ms;
    st.particlesPerMs = (this.count * sub) / Math.max(1e-6, ms);
    st.regions = this.regionCount;
    st.ghosts = ghosts;
    st.components = this.connectedComponents();
    st.maxSpeed = Math.sqrt(vmax);
    st.kinetic = ke;
    return st;
  }

  _projectColliders(P) {
    const cols = this.colliders, out = _c, rad = this.Rp * 0.5;
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i] || this.ghost[i]) continue;
      for (let c = 0; c < cols.length; c++) {
        const d = cols[c].distanceNormal(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], out) - rad;
        if (d < 0) { P[i * 3] -= d * out[0]; P[i * 3 + 1] -= d * out[1]; P[i * 3 + 2] -= d * out[2]; }
      }
    }
  }

  // Velocity-level Coulomb friction for particles touching a collider.
  _friction(h) {
    if (!(this.friction > 0)) return;
    const cols = this.colliders, x = this.x, v = this.v, n3 = _c;
    const rad = this.Rp * 0.5, tol = this.spacing * 0.1;
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i] || this.ghost[i] || this.pinned[i]) continue;
      for (let c = 0; c < cols.length; c++) {
        const d = cols[c].distanceNormal(x[i * 3], x[i * 3 + 1], x[i * 3 + 2], n3) - rad;
        if (d > tol) continue;
        const o = i * 3;
        const vn = v[o] * n3[0] + v[o + 1] * n3[1] + v[o + 2] * n3[2];
        const tx = v[o] - vn * n3[0], ty = v[o + 1] - vn * n3[1], tz = v[o + 2] - vn * n3[2];
        const vt = Math.hypot(tx, ty, tz);
        if (vt < 1e-9) continue;
        const s = 1 - Math.min(vt, this.friction * 9.8 * h) / vt;
        v[o] = vn * n3[0] + tx * s; v[o + 1] = vn * n3[1] + ty * s; v[o + 2] = vn * n3[2] + tz * s;
      }
    }
  }

  // ----- fracture ----------------------------------------------------------------------------------------------
  // Progressive tearing (Alg. 7): each region loses ≤ 1 particle and each particle leaves ≤ 1 region per step.
  _tear() {
    const lim = this.tearThreshold * this.spacing;
    const x = this.x, r = this.r, slots = this.slots;
    if (!this._tearR || this._tearR.length < this.cap) this._tearR = new Int32Array(this.cap);
    const tR = this._tearR;
    tR.fill(-1, 0, this.count);
    if (!this._tearE || this._tearE.length < this.cap) this._tearE = new Float64Array(this.cap);
    const tE = this._tearE;
    tE.fill(0, 0, this.count);
    // tear-mapping: per region pick the worst valid particle; per particle keep the region with largest residual.
    for (let R = 0; R < this.regionCount; R++) {
      const Fo = R * 9, A = this.Areg;
      const cx = this.xbar[R * 3], cy = this.xbar[R * 3 + 1], cz = this.xbar[R * 3 + 2];
      const rx0 = this.rbar[R * 3], ry0 = this.rbar[R * 3 + 1], rz0 = this.rbar[R * 3 + 2];
      let worst = -1, worstE = lim;
      const reals = this.regionRealCount(R);
      if (reals < 2) continue;
      for (let q = 0; q < 64; q++) {
        const i = slots[R * 64 + q];
        if (i < 0 || this.ghost[i]) continue;
        if (q === 21) continue; // centre-cell particle (local 1,1,1) is never shared — not tearable
        const qx = r[i * 3] - rx0, qy = r[i * 3 + 1] - ry0, qz = r[i * 3 + 2] - rz0;
        const ex = A[Fo] * qx + A[Fo + 1] * qy + A[Fo + 2] * qz - (x[i * 3] - cx);
        const ey = A[Fo + 3] * qx + A[Fo + 4] * qy + A[Fo + 5] * qz - (x[i * 3 + 1] - cy);
        const ez = A[Fo + 6] * qx + A[Fo + 7] * qy + A[Fo + 8] * qz - (x[i * 3 + 2] - cz);
        const e = Math.hypot(ex, ey, ez);
        if (e > worstE && this._regionsOf(i, R) > 0) { worstE = e; worst = q; }
      }
      if (worst < 0) continue;
      const i = slots[R * 64 + worst];
      if (worstE > tE[i]) { tE[i] = worstE; tR[i] = R * 64 + worst; }
    }
    let torn = 0;
    const n0 = this.count; // ghosts appended while tearing are not candidates in this pass
    for (let i = 0; i < n0; i++) {
      if (tR[i] < 0) continue;
      const R = Math.floor(tR[i] / 64), q = tR[i] % 64;
      if (this.slots[R * 64 + q] !== i) continue;
      this._tearParticle(R, q, i);
      torn++;
    }
    if (torn) {
      this.stats.tornParticles += torn;
      this.topologyVersion++;
    }
  }

  // Number of regions other than `except` that contain particle i.
  _regionsOf(i, except) {
    const gi = this.gi[i * 3], gj = this.gi[i * 3 + 1], gk = this.gi[i * 3 + 2];
    let n = 0;
    for (let da = 0; da < 2; da++) for (let db = 0; db < 2; db++) for (let dc = 0; dc < 2; dc++) {
      const a = (gi >> 1) - da, b = (gj >> 1) - db, c = (gk >> 1) - dc;
      if (a < 0 || b < 0 || c < 0 || a >= this.nax || b >= this.nay || c >= this.naz) continue;
      const li = gi - 2 * a, lj = gj - 2 * b, lk = gk - 2 * c;
      if (li > 3 || lj > 3 || lk > 3) continue;
      const q = (li * 4 + lj) * 4 + lk;
      for (let R = this.originHead[(a * this.nay + b) * this.naz + c]; R >= 0; R = this.regionNext[R]) {
        if (R !== except && this.slots[R * 64 + q] === i) n++;
      }
    }
    return n;
  }

  _tearParticle(R, q, i) {
    const g = this._newGhost(i);
    this.slots[R * 64 + q] = g;
    this._updateRegionRest(R);
    // Split the splats of the cell indexed by i (if that cell lies in R) by the plane ⟂ to the stretch vector.
    const li = q >> 4, lj = (q >> 2) & 3, lk = q & 3;
    if (li > 2 || lj > 2 || lk > 2) return;
    const cellLocal = (li * 3 + lj) * 3 + lk;
    const origin = this.regionOrigin[R];
    const a = Math.floor(origin / (this.nay * this.naz)), b = Math.floor(origin / this.naz) % this.nay, c = origin % this.naz;
    const cell = this._cellIn(a, b, c, cellLocal);
    if (cell < 0) return;
    // Stretch vector: from R's rest centroid to the mean rest centroid of the other regions holding i.
    let sx = 0, sy = 0, sz = 0, m = 0;
    const gi = this.gi[i * 3], gj = this.gi[i * 3 + 1], gk = this.gi[i * 3 + 2];
    for (let da = 0; da < 2; da++) for (let db = 0; db < 2; db++) for (let dc = 0; dc < 2; dc++) {
      const oa = (gi >> 1) - da, ob = (gj >> 1) - db, oc = (gk >> 1) - dc;
      if (oa < 0 || ob < 0 || oc < 0 || oa >= this.nax || ob >= this.nay || oc >= this.naz) continue;
      const qi = ((gi - 2 * oa) * 4 + (gj - 2 * ob)) * 4 + (gk - 2 * oc);
      if (gi - 2 * oa > 3 || gj - 2 * ob > 3 || gk - 2 * oc > 3) continue;
      for (let B = this.originHead[(oa * this.nay + ob) * this.naz + oc]; B >= 0; B = this.regionNext[B]) {
        if (B === R || this.slots[B * 64 + qi] !== i) continue;
        sx += this.rbar[B * 3]; sy += this.rbar[B * 3 + 1]; sz += this.rbar[B * 3 + 2]; m++;
      }
    }
    if (!m) return;
    const vx = sx / m - this.rbar[R * 3], vy = sy / m - this.rbar[R * 3 + 1], vz = sz / m - this.rbar[R * 3 + 2];
    const S3 = this.S3;
    let ccx = 0, ccy = 0, ccz = 0;
    for (let s = 0; s < S3; s++) { ccx += this.splatRest[(cell * S3 + s) * 3]; ccy += this.splatRest[(cell * S3 + s) * 3 + 1]; ccz += this.splatRest[(cell * S3 + s) * 3 + 2]; }
    ccx /= S3; ccy /= S3; ccz /= S3;
    for (let s = 0; s < S3; s++) {
      const gs = cell * S3 + s;
      const side = (this.splatRest[gs * 3] - ccx) * vx + (this.splatRest[gs * 3 + 1] - ccy) * vy + (this.splatRest[gs * 3 + 2] - ccz) * vz;
      if (side > 0) this.regionSplat[(R * 27 + cellLocal) * S3 + s] = 0; // far half follows the other regions
      if (this.splatAlive[gs]) this.splatExposed[gs] = 1;
    }
    // In the other regions holding this cell, drop the half that stays with R.
    this._forRegionsOfCell(cell, (B, ql) => {
      if (B === R) return;
      for (let s = 0; s < S3; s++) {
        const gs = cell * S3 + s;
        const side = (this.splatRest[gs * 3] - ccx) * vx + (this.splatRest[gs * 3 + 1] - ccy) * vy + (this.splatRest[gs * 3 + 2] - ccz) * vz;
        if (side <= 0) this.regionSplat[(B * 27 + ql) * S3 + s] = 0;
      }
    });
  }

  // Calls fn(region, localCellIndex) for every region (incl. clones) containing global cell `cell`.
  _forRegionsOfCell(cell, fn) {
    const ci = this.cellIJK[cell * 3], cj = this.cellIJK[cell * 3 + 1], ck = this.cellIJK[cell * 3 + 2];
    for (let da = 0; da < 2; da++) for (let db = 0; db < 2; db++) for (let dc = 0; dc < 2; dc++) {
      const a = (ci >> 1) - da, b = (cj >> 1) - db, c = (ck >> 1) - dc;
      if (a < 0 || b < 0 || c < 0 || a >= this.nax || b >= this.nay || c >= this.naz) continue;
      const li = ci - 2 * a, lj = cj - 2 * b, lk = ck - 2 * c;
      if (li > 2 || lj > 2 || lk > 2) continue;
      const ql = (li * 3 + lj) * 3 + lk;
      for (let R = this.originHead[(a * this.nay + b) * this.naz + c]; R >= 0; R = this.regionNext[R]) fn(R, ql);
    }
  }

  _cloneRegion(R) {
    const Q = this._addRegion(this.regionOrigin[R]);
    const S3 = this.S3;
    this.slots.copyWithin(Q * 64, R * 64, R * 64 + 64);
    this.regionSplat.copyWithin(Q * 27 * S3, R * 27 * S3, (R + 1) * 27 * S3);
    this.Qreg.copyWithin(Q * 4, R * 4, R * 4 + 4);
    this.regionClasses[Q] = this.regionClasses[R];
    // A ghost belongs to exactly one region: the clone gets its own copies.
    for (let q = 0; q < 64; q++) {
      const i = this.slots[Q * 64 + q];
      if (i >= 0 && this.ghost[i]) this.slots[Q * 64 + q] = this._newGhost(i);
    }
    return Q;
  }

  /**
   * Cut along a piecewise-planar blade (Alg. 6): `blade` is a flat array of world triangles [ax, ay, az, bx, …]
   * (e.g. the camera-swept mouse stroke). A region is cut when the blade crosses one of its lattice edges and its
   * particles' signed cut distances change sign; it is cloned, and in the original the ψ ≥ 0 particles (in the clone
   * the ψ < 0 particles) are replaced by ghosts. Returns the number of regions cut.
   */
  cut(blade) {
    const nTri = Math.floor(blade.length / 9);
    if (!nTri) return 0;
    const n = this.count, x = this.x;
    const psi = this._psi && this._psi.length >= n ? this._psi : (this._psi = new Float64Array(this.cap));
    for (let i = 0; i < n; i++) psi[i] = this.alive[i] ? cutDistance(blade, nTri, x[i * 3], x[i * 3 + 1], x[i * 3 + 2]) : 0;
    const R0 = this.regionCount;
    const S3 = this.S3;
    let cutCount = 0;
    for (let R = 0; R < R0; R++) {
      let pos = false, neg = false;
      for (let q = 0; q < 64; q++) {
        const i = this.slots[R * 64 + q];
        if (i < 0 || this.ghost[i]) continue;
        if (psi[i] >= 0) pos = true; else neg = true;
      }
      if (!pos || !neg || !this._bladeCrossesRegion(R, blade, nTri)) continue;
      const Q = this._cloneRegion(R);
      for (let q = 0; q < 64; q++) {
        const i = this.slots[R * 64 + q];
        if (i < 0 || this.ghost[i]) continue;
        if (psi[i] >= 0) this.slots[R * 64 + q] = this._newGhost(i);
        else this.slots[Q * 64 + q] = this._newGhost(i);
      }
      // Splats: R keeps ψ < 0, Q keeps ψ ≥ 0; splats near the blade become exposed cut surface.
      const origin = this.regionOrigin[R];
      const a = Math.floor(origin / (this.nay * this.naz)), b = Math.floor(origin / this.naz) % this.nay, c = origin % this.naz;
      const expose = 1.5 * this.spacing / this.S;
      for (let ql = 0; ql < 27; ql++) {
        const cell = this._cellIn(a, b, c, ql);
        if (cell < 0) continue;
        for (let s = 0; s < S3; s++) {
          const gs = cell * S3 + s;
          const k = (R * 27 + ql) * S3 + s;
          if (!this.regionSplat[k]) continue;
          // Deformed splat position under R's current transform (splatPos is only maintained for drawn splats).
          const qx = this.splatRest[gs * 3] - this.rbar[R * 3], qy = this.splatRest[gs * 3 + 1] - this.rbar[R * 3 + 1], qz = this.splatRest[gs * 3 + 2] - this.rbar[R * 3 + 2];
          const F = this.Freg, o = R * 9;
          const d = cutDistance(blade, nTri,
            F[o] * qx + F[o + 1] * qy + F[o + 2] * qz + this.xbar[R * 3],
            F[o + 3] * qx + F[o + 4] * qy + F[o + 5] * qz + this.xbar[R * 3 + 1],
            F[o + 6] * qx + F[o + 7] * qy + F[o + 8] * qz + this.xbar[R * 3 + 2]);
          if (d >= 0) this.regionSplat[k] = 0;
          else this.regionSplat[(Q * 27 + ql) * S3 + s] = 0;
          if (Math.abs(d) < expose && this.splatAlive[gs]) this.splatExposed[gs] = 1;
        }
      }
      this._updateRegionRest(R);
      this._updateRegionRest(Q);
      cutCount++;
    }
    if (cutCount) this.topologyVersion++;
    return cutCount;
  }

  _bladeCrossesRegion(R, blade, nTri) {
    const x = this.x, slots = this.slots;
    for (let q = 0; q < 64; q++) {
      const i = slots[R * 64 + q];
      if (i < 0) continue;
      const li = q >> 4, lj = (q >> 2) & 3, lk = q & 3;
      for (let axis = 0; axis < 3; axis++) {
        if ((axis === 0 && li === 3) || (axis === 1 && lj === 3) || (axis === 2 && lk === 3)) continue;
        const j = slots[R * 64 + q + (axis === 0 ? 16 : axis === 1 ? 4 : 1)];
        if (j < 0) continue;
        for (let t = 0; t < nTri; t++) {
          if (segmentHitsTriangle(x[i * 3], x[i * 3 + 1], x[i * 3 + 2], x[j * 3], x[j * 3 + 1], x[j * 3 + 2], blade, t * 9)) return true;
        }
      }
    }
    return false;
  }

  /**
   * Excision of tissue class `classId` (Alg. 8): regions holding particles whose cell contains the class and whose
   * residual exceeds `threshold` (0 = excise now) are cloned into homogeneous class-only regions; in the source
   * regions those particles become ghosts and the class's splats are removed. Returns the number of regions split.
   */
  excise(classId, threshold = 0) {
    const bit = 1 << classId;
    const lim = threshold * this.spacing;
    const S3 = this.S3;
    const cellOfParticle = (i) => {
      const gi = this.gi[i * 3], gj = this.gi[i * 3 + 1], gk = this.gi[i * 3 + 2];
      const [nx, ny, nz] = this.dims;
      if (gi >= nx - 1 || gj >= ny - 1 || gk >= nz - 1) return -1;
      return this.cellOfGrid[(gi * (ny - 1) + gj) * (nz - 1) + gk];
    };
    const hasClass = (i) => { const c = cellOfParticle(i); return c >= 0 && (this.cellClasses[c] & bit) !== 0; };
    const R0 = this.regionCount;
    let split = 0;
    for (let R = 0; R < R0; R++) {
      if (!(this.regionClasses[R] & bit)) continue;
      let trigger = false, mixed = false;
      for (let q = 0; q < 64; q++) {
        const i = this.slots[R * 64 + q];
        if (i < 0 || this.ghost[i]) continue;
        if (hasClass(i)) { if (this.resid[i] >= lim) trigger = true; } else mixed = true;
      }
      if (!trigger) continue;
      // Does the region hold any class-c splat at all, and anything else?
      let other = mixed;
      for (let k = R * 27 * S3; k < (R + 1) * 27 * S3 && !other; k++) {
        if (!this.regionSplat[k]) continue;
        const ql = Math.floor((k - R * 27 * S3) / S3);
        const origin = this.regionOrigin[R];
        const cell = this._cellIn(Math.floor(origin / (this.nay * this.naz)), Math.floor(origin / this.naz) % this.nay, origin % this.naz, ql);
        if (cell >= 0 && this.splatClass[cell * S3 + (k - (R * 27 + ql) * S3)] !== classId) other = true;
      }
      if (!other) { this.regionClasses[R] = bit; continue; }
      const Q = this._cloneRegion(R);
      for (let q = 0; q < 64; q++) {
        const i = this.slots[R * 64 + q];
        if (i < 0 || this.ghost[i]) continue;
        if (hasClass(i)) this.slots[R * 64 + q] = this._newGhost(i);
        else this.slots[Q * 64 + q] = this._newGhost(i);
      }
      const origin = this.regionOrigin[R];
      const a = Math.floor(origin / (this.nay * this.naz)), b = Math.floor(origin / this.naz) % this.nay, c = origin % this.naz;
      for (let ql = 0; ql < 27; ql++) {
        const cell = this._cellIn(a, b, c, ql);
        if (cell < 0) continue;
        for (let s = 0; s < S3; s++) {
          const gs = cell * S3 + s;
          if (this.splatClass[gs] === classId) this.regionSplat[(R * 27 + ql) * S3 + s] = 0;
          else this.regionSplat[(Q * 27 + ql) * S3 + s] = 0;
          if (this.splatClassBoundary[gs] && this.splatAlive[gs]) this.splatExposed[gs] = 1;
        }
      }
      this.regionClasses[R] &= ~bit;
      this.regionClasses[Q] = bit;
      this._updateRegionRest(R);
      this._updateRegionRest(Q);
      split++;
    }
    if (split) this.topologyVersion++;
    return split;
  }

  /** Real particles whose cell contains tissue class `classId` and that are only held by class-only regions. */
  particlesOfClass(classId, out = []) {
    out.length = 0;
    const bit = 1 << classId;
    const mark = new Uint8Array(this.count);
    for (let R = 0; R < this.regionCount; R++) {
      if (this.regionClasses[R] !== bit) continue;
      for (let q = 0; q < 64; q++) { const i = this.slots[R * 64 + q]; if (i >= 0 && !this.ghost[i]) mark[i] = 1; }
    }
    for (let i = 0; i < this.count; i++) if (mark[i]) out.push(i);
    return out;
  }

  /** Number of connected pieces that contain real particles (cached until the topology changes). */
  connectedComponents() {
    this._ensureComponents();
    return this._realComponents;
  }

  /** Nearest real particle to a world point (for grabbing / pinning). */
  nearestParticle(px, py, pz) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i] || this.ghost[i]) continue;
      const d = (this.x[i * 3] - px) ** 2 + (this.x[i * 3 + 1] - py) ** 2 + (this.x[i * 3 + 2] - pz) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  // ----- splats ------------------------------------------------------------------------------------------------
  /** Positions every drawable splat with the blended region/component transform (Eq. 3 applied to splats). */
  updateSplats() {
    this._ensureComponents();
    this._transformPass();
    const S3 = this.S3, pos = this.splatPos;
    const inv4Rp2 = 1 / (16 * this.Rp * this.Rp);
    const wk = this.componentWeight, CF = this._compF, cX = this._compX, cR = this._compR;
    let visible = 0;
    const order = this._order && this._order.length >= this.splatCount ? this._order : (this._order = new Int32Array(this.splatCount));
    for (let cell = 0; cell < this.cellCount; cell++) {
      const ci = this.cellIJK[cell * 3], cj = this.cellIJK[cell * 3 + 1], ck = this.cellIJK[cell * 3 + 2];
      for (let s = 0; s < S3; s++) {
        const gs = cell * S3 + s;
        if (!this.splatAlive[gs] || !this.splatExposed[gs]) continue;
        const rx = this.splatRest[gs * 3], ry = this.splatRest[gs * 3 + 1], rz = this.splatRest[gs * 3 + 2];
        let sx = 0, sy = 0, sz = 0, sw = 0, comp = -1;
        for (let da = 0; da < 2; da++) for (let db = 0; db < 2; db++) for (let dc = 0; dc < 2; dc++) {
          const a = (ci >> 1) - da, b = (cj >> 1) - db, c = (ck >> 1) - dc;
          if (a < 0 || b < 0 || c < 0 || a >= this.nax || b >= this.nay || c >= this.naz) continue;
          const li = ci - 2 * a, lj = cj - 2 * b, lk = ck - 2 * c;
          if (li > 2 || lj > 2 || lk > 2) continue;
          const ql = (li * 3 + lj) * 3 + lk;
          for (let R = this.originHead[(a * this.nay + b) * this.naz + c]; R >= 0; R = this.regionNext[R]) {
            if (!this.regionSplat[(R * 27 + ql) * S3 + s]) continue;
            const F = this.Freg, o = R * 9;
            const qx = rx - this.rbar[R * 3], qy = ry - this.rbar[R * 3 + 1], qz = rz - this.rbar[R * 3 + 2];
            const w = Math.exp(-(qx * qx + qy * qy + qz * qz) * inv4Rp2) + 1e-12;
            sx += w * (F[o] * qx + F[o + 1] * qy + F[o + 2] * qz + this.xbar[R * 3]);
            sy += w * (F[o + 3] * qx + F[o + 4] * qy + F[o + 5] * qz + this.xbar[R * 3 + 1]);
            sz += w * (F[o + 6] * qx + F[o + 7] * qy + F[o + 8] * qz + this.xbar[R * 3 + 2]);
            sw += w;
            if (comp < 0) comp = this.regionComp[R];
          }
        }
        if (!(sw > 0)) continue;
        sx /= sw; sy /= sw; sz /= sw;
        if (comp >= 0 && CF) {
          const o = comp * 9;
          const qx = rx - cR[comp * 3], qy = ry - cR[comp * 3 + 1], qz = rz - cR[comp * 3 + 2];
          sx = (1 - wk) * sx + wk * (CF[o] * qx + CF[o + 1] * qy + CF[o + 2] * qz + cX[comp * 3]);
          sy = (1 - wk) * sy + wk * (CF[o + 3] * qx + CF[o + 4] * qy + CF[o + 5] * qz + cX[comp * 3 + 1]);
          sz = (1 - wk) * sz + wk * (CF[o + 6] * qx + CF[o + 7] * qy + CF[o + 8] * qz + cX[comp * 3 + 2]);
        }
        pos[gs * 3] = sx; pos[gs * 3 + 1] = sy; pos[gs * 3 + 2] = sz;
        order[visible++] = gs;
      }
    }
    this._visible = visible;
    if (this.mesh) this._syncMesh();
    return this;
  }

  // Region / component transforms of the current positions without moving particles (α = 0 pass).
  _transformPass() {
    const save = this.alpha;
    this.alpha = 0;
    this._constraintPass(this.x);
    this.alpha = save;
  }

  /** Visible (drawn) splat count after the last `updateSplats`. */
  get visibleSplats() {
    return this._visible ?? 0;
  }

  /**
   * Instanced splat renderer: camera-facing sphere impostors with correct depth, coloured by tissue class and
   * detailed by procedural 3D noise of the rest-space point under each fragment (stand-in for the cryosection 3D
   * texture lookup).
   */
  createSplatMesh({ lightDir = [0.4, 0.8, 0.45] } = {}) {
    const N = this.splatCount;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this._iPos = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this._iCol = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this._iRest = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aPos", this._iPos);
    geo.setAttribute("aColor", this._iCol);
    geo.setAttribute("aRest", this._iRest);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uRadius: { value: this.splatRadius },
        uLight: { value: new THREE.Vector3().fromArray(lightDir).normalize() },
        uNoiseScale: { value: 9 / Math.max(this.size[0], this.size[1], this.size[2]) },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aPos; attribute vec3 aColor; attribute vec3 aRest;
        uniform float uRadius;
        varying vec2 vUv; varying vec3 vColor; varying vec3 vRest; varying vec3 vCenterView;
        void main() {
          vec4 cv = modelViewMatrix * vec4(aPos, 1.0);
          vCenterView = cv.xyz; vUv = position.xy; vColor = aColor; vRest = aRest;
          cv.xy += position.xy * uRadius;
          gl_Position = projectionMatrix * cv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uRadius; uniform vec3 uLight; uniform float uNoiseScale; uniform mat4 projectionMatrix;
        varying vec2 vUv; varying vec3 vColor; varying vec3 vRest; varying vec3 vCenterView;
        float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float noise(vec3 x) {
          vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        void main() {
          float r2 = dot(vUv, vUv);
          if (r2 > 1.0) discard;
          vec3 nV = vec3(vUv, sqrt(1.0 - r2));
          vec3 pV = vCenterView + nV * uRadius;
          vec4 clip = projectionMatrix * vec4(pV, 1.0);
          gl_FragDepth = clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
          vec3 lV = normalize((viewMatrix * vec4(uLight, 0.0)).xyz);
          vec3 rp = vRest * uNoiseScale + nV * 0.25;
          float tex = 0.72 + 0.56 * (noise(rp * 3.0) * 0.6 + noise(rp * 11.0) * 0.4);
          float diff = max(dot(nV, lV), 0.0);
          vec3 col = vColor * tex * (0.3 + 0.8 * diff) + vec3(0.05) * pow(1.0 - nV.z, 3.0);
          gl_FragColor = vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this._syncMesh();
    return this.mesh;
  }

  _syncMesh() {
    const order = this._order, n = this._visible;
    const pos = this._iPos.array, col = this._iCol.array, rest = this._iRest.array;
    const sp = this.splatPos, pal = this.palette;
    for (let k = 0; k < n; k++) {
      const s = order[k];
      pos[k * 3] = sp[s * 3]; pos[k * 3 + 1] = sp[s * 3 + 1]; pos[k * 3 + 2] = sp[s * 3 + 2];
      const c = pal[this.splatClass[s]] || pal[0];
      col[k * 3] = c[0]; col[k * 3 + 1] = c[1]; col[k * 3 + 2] = c[2];
      rest[k * 3] = this.splatRest[s * 3]; rest[k * 3 + 1] = this.splatRest[s * 3 + 1]; rest[k * 3 + 2] = this.splatRest[s * 3 + 2];
    }
    this._iPos.needsUpdate = true;
    this._iCol.needsUpdate = true;
    this._iRest.needsUpdate = true;
    this.mesh.geometry.instanceCount = n;
  }

  dispose() {
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.mesh.material.dispose();
      this.mesh = null;
    }
  }
}
