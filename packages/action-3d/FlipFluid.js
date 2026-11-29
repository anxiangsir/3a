// CPU 3D FLIP / PIC / APIC liquid on a MAC grid (typed arrays, MIC(0)-preconditioned CG pressure projection,
// solid boundaries) with an optional ST-FLIP mode for very large time steps.
//
// Implements:
// - Yongning Zhu, Robert Bridson. "Animating Sand as a Fluid". ACM TOG 24(3) (SIGGRAPH 2005).
//   DOI 10.1145/1073204.1073298 — FLIP/PIC blend on a MAC grid, particle-marked fluid cells, and the
//   averaged-sphere implicit surface phi(x) = |x - x̄| - r̄ (used here for ghost-fluid free-surface coefficients).
// - Chenfanfu Jiang, Craig Schroeder, Andrew Selle, Joseph Teran, Alexey Stomakhin. "The Affine Particle-In-Cell
//   Method". ACM TOG 34(4) (SIGGRAPH 2015). DOI 10.1145/2766996 — optional APIC transfer (per-face-component affine vectors).
// - Bernhard Braun, Rene Winchenbach, Jan Bender, Nils Thuerey. "Spatiotemporal FLIP for Fast Free-Surface and
//   Two-Phase Simulation With Very Large Time Steps". ACM TOG 45(4), Article 76 (SIGGRAPH 2026). DOI 10.1145/3811289
//   — per-particle temporal jitter with residual carry-over (Eqs. 10–12), separable space–time P2G kernel
//   W_S·W_T with the poly6 spatial kernel and the one-sided temporal kernel (Eqs. 6, 8, 18, 19), adaptive jitter
//   attenuation by local CFL (Alg. 1 line 25), the P2G weight accumulators reused as a slab-integrated space–time phase
//   field (Eq. 13) that yields the variable-coefficient PPE weights beta_f = alpha_f / rho(phi_f) (Eqs. 14–16) without a
//   per-step surface reconstruction, two-phase face densities rho(phi) = rho_l phi + rho_g (1 - phi), un-jittered render
//   positions (Alg. 1 lines 31–34), and globally adaptive CFL-target time stepping (Alg. 1 lines 4–8).
//   Implemented from the paper (no official code is published).
// - Robert Bridson. "Fluid Simulation for Computer Graphics" (2nd ed., 2015) — MIC(0) preconditioner, extrapolation.
//
// Units: world units / seconds. Particles live in the box [origin, origin + (nx, ny, nz) * dx]. The six domain
// walls are free-slip solids; extra solid cells come from `addSolidBox`.
//
// Rigid coupling (`step(dt, { rigidWorld })`, `AvbdRigidWorld` bodies): every step the overlapping bodies are
// rasterised with their exact shapes (box, sphere, capsule, convex hull face planes) as moving solid cells (static
// bodies = obstacles, also when they extend outside the domain); the solid faces carry the rigid velocity v + ω × r,
// which enters the PPE as a non-zero Neumann flux (Batty et al. 2007 style prescribed-velocity boundary); particles are
// pushed out of the exact shapes. Dynamic bodies receive, from a volume quadrature of their shape against the liquid
// fraction field at the time-centred pose, Archimedes buoyancy ρ V_sub |g| at the centre of buoyancy (force + torque)
// with an added-mass correction (C_a ρ V_sub), and per-sample quadratic drag force + torque applied as linearly-implicit
// impulses. Per-particle whitecap foam is a rendering attribute only (it never feeds back into the solver).
import * as THREE from "three";

const AIR = 0;
const LIQUID = 1;
const SOLID = 2;

const KERNEL_TRILINEAR = 0;
const KERNEL_POLY6 = 1;
const TEMPORAL_NONE = 0;
const TEMPORAL_ST = 1;
const TEMPORAL_NAIVE = 2;
const SURFACE_CELLS = 0;
const SURFACE_GFM = 1;
const SURFACE_PHASE = 2;
const TRANSFER_FLIP = 0;
const TRANSFER_PIC = 1;
const TRANSFER_APIC = 2;

const POLY6_1D_NORM = 35 / 32; // ∫_{-1}^{1} (1 - r²)³ dr = 32/35
const TEMPORAL_NORM = 35 / 16; // ∫_{-1}^{0} (1 - s²)³ ds = 16/35

const METHOD_PRESETS = {
  flip: { kernel: "trilinear", temporal: "none", surface: "gfm" },
  stflip: { kernel: "poly6", temporal: "st", surface: "phase" },
  naive: { kernel: "trilinear", temporal: "naive", surface: "gfm" },
};

const _vel = new Float64Array(3);
const _vel2 = new Float64Array(3);
const now = typeof performance !== "undefined" ? () => performance.now() : () => Date.now();
const _m4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scl = new THREE.Vector3();
const _col = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const SHAPE_SPHERE = 0; // AvbdRigidWorld shape codes
const SHAPE_CAPSULE = 2;
const SHAPE_CONVEX = 3;
const NO_OPTS = Object.freeze({});
const DEEP_COLOR = [0.06, 0.34, 0.68];
const CREST_COLOR = [0.22, 0.68, 0.96];
const FOAM_COLOR = [0.96, 0.99, 1.0];

/** Is the body-frame point (lx, ly, lz) inside body `b`'s exact shape (inflated by `pad`)? */
function insideLocal(b, lx, ly, lz, pad) {
  if (b.shape === SHAPE_SPHERE) {
    const r = b.radius + pad;
    return lx * lx + ly * ly + lz * lz <= r * r;
  }
  if (b.shape === SHAPE_CAPSULE) {
    const cy = ly < -b.halfHeight ? -b.halfHeight : ly > b.halfHeight ? b.halfHeight : ly;
    const r = b.radius + pad;
    return lx * lx + (ly - cy) * (ly - cy) + lz * lz <= r * r;
  }
  if (b.shape === SHAPE_CONVEX && b.convexHull) {
    // Intersection of the hull's face half-spaces n·x ≤ d (body frame, hull recentred on its centroid).
    const N = b.convexHull.faceNormals, D = b.convexHull.facePlaneD;
    for (let f = 0; f < D.length; f++) if (N[f * 3] * lx + N[f * 3 + 1] * ly + N[f * 3 + 2] * lz > D[f] + pad) return false;
    return true;
  }
  return Math.abs(lx) <= b.hx + pad && Math.abs(ly) <= b.hy + pad && Math.abs(lz) <= b.hz + pad;
}

/** Is the world point inside body `b` (inflated by `pad`)? AvbdRigidWorld `axes` holds the local axes as columns. */
function insideBody(b, x, y, z, pad) {
  const dx = x - b.px, dy = y - b.py, dz = z - b.pz;
  const R = b.axes;
  return insideLocal(b, dx * R[0] + dy * R[1] + dz * R[2], dx * R[3] + dy * R[4] + dz * R[5], dx * R[6] + dy * R[7] + dz * R[8], pad);
}

/** Body-frame bounding box [minX, minY, minZ, maxX, maxY, maxZ] of the exact shape. */
function localBounds(b, out) {
  if (b.shape === SHAPE_SPHERE) {
    out[0] = out[1] = out[2] = -b.radius; out[3] = out[4] = out[5] = b.radius;
  } else if (b.shape === SHAPE_CAPSULE) {
    out[0] = out[2] = -b.radius; out[3] = out[5] = b.radius; out[1] = -b.halfHeight - b.radius; out[4] = b.halfHeight + b.radius;
  } else if (b.shape === SHAPE_CONVEX && b.convexHull) {
    const V = b.convexHull.vertices;
    out[0] = out[1] = out[2] = Infinity; out[3] = out[4] = out[5] = -Infinity;
    for (let i = 0; i < V.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        if (V[i + a] < out[a]) out[a] = V[i + a];
        if (V[i + a] > out[3 + a]) out[3 + a] = V[i + a];
      }
    }
  } else {
    out[0] = -b.hx; out[1] = -b.hy; out[2] = -b.hz; out[3] = b.hx; out[4] = b.hy; out[5] = b.hz;
  }
  return out;
}

const _lb = new Float64Array(6);

/**
 * Volume quadrature of a body's exact shape: body-frame lattice points (spacing ≤ `spacing`, ≥ 4 per axis) that lie
 * inside the shape, each weighted with V_exact / count. Cached per body until its shape or the spacing changes.
 */
function bodySamples(cache, b, spacing) {
  let s = cache.get(b);
  if (s && s.shape === b.shape && s.hx === b.hx && s.hy === b.hy && s.hz === b.hz && s.radius === b.radius && s.halfHeight === b.halfHeight && s.hull === b.convexHull && s.spacing === spacing) return s;
  localBounds(b, _lb);
  const n = [0, 1, 2].map((a) => Math.max(4, Math.ceil((_lb[3 + a] - _lb[a]) / spacing)));
  const pts = [];
  for (let k = 0; k < n[2]; k++) {
    for (let j = 0; j < n[1]; j++) {
      for (let i = 0; i < n[0]; i++) {
        const lx = _lb[0] + ((i + 0.5) / n[0]) * (_lb[3] - _lb[0]);
        const ly = _lb[1] + ((j + 0.5) / n[1]) * (_lb[4] - _lb[1]);
        const lz = _lb[2] + ((k + 0.5) / n[2]) * (_lb[5] - _lb[2]);
        if (insideLocal(b, lx, ly, lz, 0)) pts.push(lx, ly, lz);
      }
    }
  }
  const count = pts.length / 3;
  s = {
    shape: b.shape, hx: b.hx, hy: b.hy, hz: b.hz, radius: b.radius, halfHeight: b.halfHeight, hull: b.convexHull, spacing,
    count,
    local: Float64Array.from(pts),
    weight: count ? bodyVolume(b) / count : 0,
    scratch: new Float64Array(count * 7), // per sample: dV, r (3), relative fluid velocity (3)
  };
  cache.set(b, s);
  return s;
}

function bodyVolume(b) {
  if (b.shape === SHAPE_SPHERE) return (4 / 3) * Math.PI * b.radius ** 3;
  if (b.shape === SHAPE_CAPSULE) return Math.PI * b.radius * b.radius * (2 * b.halfHeight + (4 / 3) * b.radius);
  if (b.shape === SHAPE_CONVEX && b.convexHull?.volume > 0) return b.convexHull.volume;
  return 8 * b.hx * b.hy * b.hz;
}

function overlapsBox(b, lo, hi) {
  return !(b.aabbMaxX < lo[0] || b.aabbMinX > hi[0] || b.aabbMaxY < lo[1] || b.aabbMinY > hi[1] || b.aabbMaxZ < lo[2] || b.aabbMinZ > hi[2]);
}

/** 1D poly6 profile (1 - r²)³ on |r| < 1. */
function poly6(r) {
  const a = 1 - r * r;
  return a > 0 ? a * a * a : 0;
}

/**
 * ST-FLIP one-sided temporal kernel W_T(τ) = 35/16 · W_poly6(τ - 1/2) · 1{τ ≤ 1/2} (Braun et al. 2026, Eq. 19).
 * τ is the particle sample time relative to the step time, normalised by the previous step. ∫_{-1/2}^{1/2} W_T = 1.
 * @param {number} tau
 */
export function stflipTemporalKernel(tau) {
  if (tau > 0.5) return 0;
  return TEMPORAL_NORM * poly6(tau - 0.5);
}

function smoothstep01(x) {
  const s = x < 0 ? 0 : x > 1 ? 1 : x;
  return s * s * (3 - 2 * s);
}

/**
 * Scatters one particle's weight and (APIC-augmented) momentum to the 2×2×2 faces of one MAC component lattice
 * (DX×DY×DZ) from precomputed per-axis base indices / kernel weights; `lx, ly, lz` are lattice coordinates.
 */
function splatFace(m, mom, DX, DY, DZ, i0, wx0, wx1, lx, j0, wy0, wy1, ly, k0, wz0, wz1, lz, vel, ax, ay, az, wt, dxw) {
  if (ax === 0 && ay === 0 && az === 0 && i0 >= 0 && i0 + 1 < DX && j0 >= 0 && j0 + 1 < DY && k0 >= 0 && k0 + 1 < DZ) {
    // Interior, non-affine fast path (same weights and accumulation as the general loop below).
    const sz = DX * DY;
    const f00 = i0 + DX * (j0 + DY * k0), f10 = f00 + DX, f01 = f00 + sz, f11 = f01 + DX;
    const z0 = wz0 * wt, z1 = wz1 * wt;
    const a00 = wy0 * z0, a10 = wy1 * z0, a01 = wy0 * z1, a11 = wy1 * z1;
    let w;
    if ((w = wx0 * a00) > 0) { m[f00] += w; mom[f00] += w * vel; }
    if ((w = wx1 * a00) > 0) { m[f00 + 1] += w; mom[f00 + 1] += w * vel; }
    if ((w = wx0 * a10) > 0) { m[f10] += w; mom[f10] += w * vel; }
    if ((w = wx1 * a10) > 0) { m[f10 + 1] += w; mom[f10 + 1] += w * vel; }
    if ((w = wx0 * a01) > 0) { m[f01] += w; mom[f01] += w * vel; }
    if ((w = wx1 * a01) > 0) { m[f01 + 1] += w; mom[f01 + 1] += w * vel; }
    if ((w = wx0 * a11) > 0) { m[f11] += w; mom[f11] += w * vel; }
    if ((w = wx1 * a11) > 0) { m[f11 + 1] += w; mom[f11 + 1] += w * vel; }
    return;
  }
  for (let dk = 0; dk < 2; dk++) {
    const k = k0 + dk;
    if (k < 0 || k >= DZ) continue;
    const wz = (dk ? wz1 : wz0) * wt;
    for (let dj = 0; dj < 2; dj++) {
      const j = j0 + dj;
      if (j < 0 || j >= DY) continue;
      const wyz = (dj ? wy1 : wy0) * wz;
      const row = DX * (j + DY * k);
      for (let di = 0; di < 2; di++) {
        const i = i0 + di;
        if (i < 0 || i >= DX) continue;
        const w = (di ? wx1 : wx0) * wyz;
        if (w <= 0) continue;
        const f = i + row;
        m[f] += w;
        mom[f] += w * (vel + dxw * (ax * (i - lx) + ay * (j - ly) + az * (k - lz)));
      }
    }
  }
}

/** Deposits the space–time weight at cell centres (phase field "as sampled at the cell centers", ST-FLIP §3.7). */
function splatCell(m, nx, ny, nz, i0, wx0, wx1, j0, wy0, wy1, k0, wz0, wz1, wt) {
  for (let dk = 0; dk < 2; dk++) {
    const k = k0 + dk;
    if (k < 0 || k >= nz) continue;
    const wz = (dk ? wz1 : wz0) * wt;
    for (let dj = 0; dj < 2; dj++) {
      const j = j0 + dj;
      if (j < 0 || j >= ny) continue;
      const wyz = (dj ? wy1 : wy0) * wz;
      const row = nx * (j + ny * k);
      if (i0 >= 0) m[i0 + row] += wx0 * wyz;
      if (i0 + 1 < nx) m[i0 + 1 + row] += wx1 * wyz;
    }
  }
}

/** Clamped trilinear interpolation of `field` on a DX×DY×DZ lattice at lattice coordinates (lx, ly, lz). */
function lerp3(field, DX, DY, DZ, lx, ly, lz) {
  lx = lx < 0 ? 0 : lx > DX - 1.000001 ? DX - 1.000001 : lx;
  ly = ly < 0 ? 0 : ly > DY - 1.000001 ? DY - 1.000001 : ly;
  lz = lz < 0 ? 0 : lz > DZ - 1.000001 ? DZ - 1.000001 : lz;
  const i = lx | 0, j = ly | 0, k = lz | 0;
  const fx = lx - i, fy = ly - j, fz = lz - k;
  const f = i + DX * (j + DY * k);
  const sy = DX, sz = DX * DY;
  const c00 = field[f] + (field[f + 1] - field[f]) * fx;
  const c10 = field[f + sy] + (field[f + sy + 1] - field[f + sy]) * fx;
  const c01 = field[f + sz] + (field[f + sz + 1] - field[f + sz]) * fx;
  const c11 = field[f + sy + sz] + (field[f + sy + sz + 1] - field[f + sy + sz]) * fx;
  const c0 = c00 + (c10 - c00) * fy;
  const c1 = c01 + (c11 - c01) * fy;
  return c0 + (c1 - c0) * fz;
}

const _lerpIdx = new Float64Array(4); // f, fx, fy, fz of the last `lerpSetup`

/** Clamped trilinear lookup setup on a DX×DY×DZ lattice at lattice coordinates (lx, ly, lz) into `_lerpIdx`. */
function lerpSetup(DX, DY, DZ, lx, ly, lz) {
  lx = lx < 0 ? 0 : lx > DX - 1.000001 ? DX - 1.000001 : lx;
  ly = ly < 0 ? 0 : ly > DY - 1.000001 ? DY - 1.000001 : ly;
  lz = lz < 0 ? 0 : lz > DZ - 1.000001 ? DZ - 1.000001 : lz;
  const i = lx | 0, j = ly | 0, k = lz | 0;
  _lerpIdx[0] = i + DX * (j + DY * k);
  _lerpIdx[1] = lx - i;
  _lerpIdx[2] = ly - j;
  _lerpIdx[3] = lz - k;
}

/** Trilinear interpolation of `field` with the stencil from the last `lerpSetup` (row strides sy, sz). */
function lerpField(field, sy, sz) {
  const f = _lerpIdx[0], fx = _lerpIdx[1], fy = _lerpIdx[2], fz = _lerpIdx[3];
  const c00 = field[f] + (field[f + 1] - field[f]) * fx;
  const c10 = field[f + sy] + (field[f + sy + 1] - field[f + sy]) * fx;
  const c01 = field[f + sz] + (field[f + sz + 1] - field[f + sz]) * fx;
  const c11 = field[f + sy + sz] + (field[f + sy + sz + 1] - field[f + sy + sz]) * fx;
  const c0 = c00 + (c10 - c00) * fy;
  const c1 = c01 + (c11 - c01) * fy;
  return c0 + (c1 - c0) * fz;
}

/**
 * MAC-grid FLIP/PIC/APIC liquid with an optional ST-FLIP (spatiotemporal FLIP) mode.
 *
 * ```js
 * const fluid = new FlipFluid({ nx: 48, ny: 24, nz: 24, dx: 1 / 48, method: "stflip", rng });
 * fluid.addParticleBox([0, 0, 0], [0.4, 0.3, 0.5]);
 * fluid.advanceFrame(1 / 30, 8);              // adaptive steps at target CFL 8
 * fluid.getRenderPositions(buffer);            // time-synchronised positions for drawing
 * ```
 * `method` presets: `"flip"` (trilinear P2G, Zhu–Bridson surface + ghost fluid), `"stflip"` (space–time poly6 P2G,
 * temporal jitter, phase-field PPE weights) and `"naive"` (random per-particle advection time only, paper §4.7).
 * Each preset can be overridden with `kernel`, `temporal`, `surface`.
 */
export class FlipFluid {
  /**
   * @param {object} o
   * @param {number} o.nx @param {number} o.ny @param {number} o.nz grid cells per axis
   * @param {number} [o.dx] cell size (default 1 / nx)
   * @param {number[]} [o.origin]
   * @param {number} [o.maxParticles]
   * @param {"flip"|"stflip"|"naive"} [o.method]
   * @param {"trilinear"|"poly6"} [o.kernel] spatial P2G kernel
   * @param {"none"|"st"|"naive"} [o.temporal] temporal sampling
   * @param {"cells"|"gfm"|"phase"} [o.surface] free-surface model for the PPE
   * @param {"flip"|"pic"|"apic"} [o.transfer]
   * @param {number} [o.flipRatio] FLIP/PIC blend (paper default 0.98)
   * @param {number} [o.jitter] base jitter strength γ
   * @param {boolean} [o.adaptiveJitter] γ_p = γ · smoothstep(0, 1, local CFL)
   * @param {number} [o.etaPhi] phase-field steepness η_φ (default 0.5)
   * @param {number} [o.densityRatio] ρ_g / ρ_l; 0 = free surface, > 0 = two-phase (phase surface only)
   * @param {number} [o.ppc] nominal particles per cell (reference mass m0)
   * @param {number[]} [o.gravity]
   * @param {number} [o.localCfl] sub-stepped advection bound (paper: 1 for every method)
   * @param {number} [o.pcgTolerance] @param {number} [o.pcgMaxIterations]
   * @param {() => number} [o.rng]
   * @param {number} [o.fluidDensity] ρ_l in kg/m³ for rigid-body buoyancy / drag (default 1000)
   * @param {number} [o.dragCoefficient] C_d of the quadratic body drag (default 1)
   * @param {number} [o.angularDrag] extra rotational damping of submerged bodies in 1/s, on top of the drag torque
   *   (default 0)
   * @param {boolean} [o.buoyancyTorque] apply buoyancy at the centre of buoyancy (default true)
   * @param {number} [o.addedMassCoefficient] C_a of the submerged added mass C_a ρ V_sub (default 0.5, sphere value)
   * @param {number} [o.foamSpawnSpeed] particle speed above which whitecap foam is generated near air (default 3.2)
   * @param {number} [o.foamDecayRate] foam decay rate in 1/s (default 1.4)
   * @param {number} [o.maxSpeed] speed clamp used by `applyWaveImpulse` (default 18)
   */
  constructor({
    nx,
    ny,
    nz,
    dx = 1 / nx,
    origin = [0, 0, 0],
    maxParticles = nx * ny * nz * 4,
    method = "stflip",
    kernel,
    temporal,
    surface,
    transfer = "flip",
    flipRatio = 0.98,
    jitter = 1,
    adaptiveJitter = true,
    etaPhi = 0.5,
    densityRatio = 0,
    ppc = 8,
    gravity = [0, -9.81, 0],
    localCfl = 1,
    pcgTolerance = 1e-4,
    pcgMaxIterations = 300,
    surfaceRadius = 0.6,
    rng = Math.random,
    fluidDensity = 1000,
    dragCoefficient = 1,
    angularDrag = 0,
    buoyancyTorque = true,
    addedMassCoefficient = 0.5,
    foamSpawnSpeed = 3.2,
    foamDecayRate = 1.4,
    maxSpeed = 18,
  }) {
    const preset = METHOD_PRESETS[method];
    if (!preset) throw new Error(`FlipFluid: unknown method "${method}"`);
    this.method = method;
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    this.dx = dx;
    this.origin = Float64Array.from(origin);
    this.boundsMin = Float64Array.from(origin);
    this.boundsMax = Float64Array.from([origin[0] + nx * dx, origin[1] + ny * dx, origin[2] + nz * dx]);
    this.kernel = (kernel ?? preset.kernel) === "poly6" ? KERNEL_POLY6 : KERNEL_TRILINEAR;
    const tm = temporal ?? preset.temporal;
    this.temporal = tm === "st" ? TEMPORAL_ST : tm === "naive" ? TEMPORAL_NAIVE : TEMPORAL_NONE;
    const sf = surface ?? preset.surface;
    this.surface = sf === "phase" ? SURFACE_PHASE : sf === "gfm" ? SURFACE_GFM : SURFACE_CELLS;
    this.transfer = transfer === "apic" ? TRANSFER_APIC : transfer === "pic" ? TRANSFER_PIC : TRANSFER_FLIP;
    this.flipRatio = flipRatio;
    this.jitter = jitter;
    this.adaptiveJitter = adaptiveJitter;
    this.etaPhi = etaPhi;
    this.densityRatio = densityRatio;
    if (densityRatio > 0 && this.surface !== SURFACE_PHASE) throw new Error("FlipFluid: two-phase requires surface 'phase'");
    this.ppc = ppc;
    // m0 = E[m̂] for N_ppc uniform space–time samples: ∫W_S = ∫W_T = 1 in grid-normalised units, so m0 = N_ppc ρ_l
    // (the paper estimates it numerically; the analytic value is exact for both kernels used here).
    this.referenceMass = ppc;
    this.massMin = densityRatio > 0 ? Math.log(1 / densityRatio) * densityRatio * ppc : 0;
    this._phaseScale = 1 / (etaPhi * ppc);
    this.gravity = Float64Array.from(gravity);
    this.localCfl = localCfl;
    this.pcgTolerance = pcgTolerance;
    this.pcgMaxIterations = pcgMaxIterations;
    this.surfaceRadius = surfaceRadius; // Zhu–Bridson particle radius r̄ in cells
    this.surfaceKernelRadius = 2; // Zhu–Bridson kernel support R in cells
    this.massEpsilon = 1e-9;
    this.rhoEpsilon = densityRatio > 0 ? densityRatio : 0.05; // ε_ρ guard (free surface only; ρ ≥ ρ_g otherwise)
    this.rng = rng;
    this._warnedDrop = false;
    this.fluidDensity = fluidDensity;
    this.dragCoefficient = dragCoefficient;
    this.angularDrag = angularDrag;
    this.buoyancyTorque = buoyancyTorque;
    this.addedMassCoefficient = addedMassCoefficient;
    this.foamSpawnSpeed = foamSpawnSpeed;
    this.foamDecayRate = foamDecayRate;
    this.maxSpeed = maxSpeed;

    // Particles (Float32 for direct upload as render attributes).
    this.maxParticles = maxParticles;
    this.count = 0;
    this.positions = new Float32Array(maxParticles * 3);
    this.velocities = new Float32Array(maxParticles * 3);
    this.timeOffsets = new Float32Array(maxParticles); // δt_p = t_n − t_p (paper stores float16)
    this.phases = new Uint8Array(maxParticles); // 0 = liquid, 1 = air particle (two-phase)
    this.affine = this.transfer === TRANSFER_APIC ? new Float32Array(maxParticles * 9) : null;
    this.foam = new Float32Array(maxParticles); // whitecap intensity in [0, 1] (rendering only)
    this.renderPositions = new Float32Array(maxParticles * 3);

    // MAC grid.
    const nc = nx * ny * nz;
    this.cellCount = nc;
    this.dims = [
      [nx + 1, ny, nz],
      [nx, ny + 1, nz],
      [nx, ny, nz + 1],
    ];
    this.offsets = [
      [0, 0.5, 0.5],
      [0.5, 0, 0.5],
      [0.5, 0.5, 0],
    ];
    const fsz = this.dims.map((d) => d[0] * d[1] * d[2]);
    const f32 = () => fsz.map((n) => new Float32Array(n));
    this.vel = f32(); // projected u^{n+1}
    this.velOld = f32(); // pre-force P2G velocity (FLIP delta)
    this.mass = f32(); // P2G weight accumulators m_f (space–time phase-field source)
    this.massCell = new Float32Array(nc); // same accumulator evaluated at cell centres (cell phase φ_c)
    this.beta = f32(); // PPE face coefficients
    this.faceOpen = fsz.map((n) => new Uint8Array(n)); // alpha_f ∈ {0,1}
    this.solidVel = f32(); // prescribed normal velocity on closed faces (moving rigid bodies; 0 for walls)
    this.valid = fsz.map((n) => new Uint8Array(n));
    this._validTmp = fsz.map((n) => new Uint8Array(n));
    this._tmp = f32();
    this.label = new Uint8Array(nc);
    this.solid = new Uint8Array(nc); // effective solid cells = static obstacles ∪ rasterised rigid bodies
    this.staticSolid = new Uint8Array(nc); // `addSolidBox` obstacles
    this.cellBody = new Int32Array(nc).fill(-1); // index into rigidWorld.bodies of the body occupying a cell
    this._liquid = new Float32Array(nc); // liquid fraction λ per cell (body forces)
    this._liquidVel = new Float32Array(nc * 3); // mean liquid velocity per cell (body drag)
    this._bodyFrac = new Float32Array(nc); // dynamic-body volume fraction per cell
    this._sampleCache = new WeakMap(); // body → exact-shape volume quadrature
    this.phi = new Float32Array(nc); // cell-centred phase field (phase) or Zhu–Bridson SDF in cells (gfm)
    this._zb = new Float32Array(nc * 4);
    this.cellParticles = new Uint16Array(nc);

    // PCG storage.
    this.pressure = new Float64Array(nc);
    this._Adiag = new Float64Array(nc);
    this._Ax = new Float64Array(nc);
    this._Ay = new Float64Array(nc);
    this._Az = new Float64Array(nc);
    this._precon = new Float64Array(nc);
    this._rhs = new Float64Array(nc);
    // Search/preconditioned vectors are padded by one z-slab so the 7-point stencil never reads past the end.
    const pad = nc + nx * ny + 1;
    this._z = new Float64Array(pad);
    this._s = new Float64Array(pad);
    this._y = new Float64Array(pad);
    this._q = new Float64Array(nc);
    this._cells = new Int32Array(nc);
    this._cellCount = 0;

    this.time = 0;
    this.stepCount = 0;
    this.dtPrev = 0;
    this.lastDt = 0;
    this._lastCfl = 0;
    this._hadBodies = false;
    this._frameOpts = { rigidWorld: null, forceWeight: 1 };
    this.stats = {
      pcgIterations: 0,
      pcgResidual: 0,
      liquidCells: 0,
      clampedFraction: 0,
      droppedParticles: 0,
      maxSpeed: 0,
      ms: { p2g: 0, surface: 0, project: 0, g2p: 0, advect: 0, total: 0 },
    };
    this._rebuildFaceMask();
  }

  /** Marks every cell whose centre lies in the world-space box as solid (static obstacle). */
  addSolidBox(min, max) {
    const { nx, ny, nz, dx, origin } = this;
    for (let k = 0; k < nz; k++) {
      const z = origin[2] + (k + 0.5) * dx;
      if (z < min[2] || z > max[2]) continue;
      for (let j = 0; j < ny; j++) {
        const y = origin[1] + (j + 0.5) * dx;
        if (y < min[1] || y > max[1]) continue;
        for (let i = 0; i < nx; i++) {
          const x = origin[0] + (i + 0.5) * dx;
          if (x >= min[0] && x <= max[0]) this.staticSolid[i + nx * (j + ny * k)] = this.solid[i + nx * (j + ny * k)] = 1;
        }
      }
    }
    this._rebuildFaceMask();
    return this;
  }

  clearSolids() {
    this.solid.fill(0);
    this.staticSolid.fill(0);
    this._rebuildFaceMask();
    return this;
  }

  /**
   * Rebuilds the face apertures from `solid`. With `bodies`, closed faces next to a body cell also receive the
   * body's rigid velocity v + ω × r at the face centre (normal component), otherwise they are zeroed.
   */
  _rebuildFaceMask(bodies = null) {
    const { nx, ny, nz, solid, cellBody, dx, origin } = this;
    for (let c = 0; c < 3; c++) {
      const [DX, DY, DZ] = this.dims[c];
      const open = this.faceOpen[c];
      const sv = this.solidVel[c];
      const off = this.offsets[c];
      for (let k = 0; k < DZ; k++) {
        for (let j = 0; j < DY; j++) {
          for (let i = 0; i < DX; i++) {
            let a, b; // the two cells sharing this face
            let boundary = false;
            if (c === 0) {
              boundary = i === 0 || i === nx;
              a = i - 1 + nx * (j + ny * k);
              b = a + 1;
            } else if (c === 1) {
              boundary = j === 0 || j === ny;
              a = i + nx * (j - 1 + ny * k);
              b = a + nx;
            } else {
              boundary = k === 0 || k === nz;
              a = i + nx * (j + ny * (k - 1));
              b = a + nx * ny;
            }
            const f = i + DX * (j + DY * k);
            const closed = boundary || solid[a] || solid[b];
            open[f] = closed ? 0 : 1;
            if (!bodies) continue;
            sv[f] = 0;
            if (!closed || boundary) continue;
            const bi = cellBody[b] >= 0 ? cellBody[b] : cellBody[a];
            if (bi < 0) continue;
            const body = bodies[bi];
            const rx = origin[0] + (i + off[0]) * dx - body.px;
            const ry = origin[1] + (j + off[1]) * dx - body.py;
            const rz = origin[2] + (k + off[2]) * dx - body.pz;
            // Normal component of v + ω × r.
            sv[f] = c === 0 ? body.vx + body.wy * rz - body.wz * ry : c === 1 ? body.vy + body.wz * rx - body.wx * rz : body.vz + body.wx * ry - body.wy * rx;
          }
        }
      }
    }
  }

  /**
   * Rasterises rigid bodies (sphere / box / capsule; convex hulls as their half-extent box) as solid cells on top of
   * the static obstacles and stamps their velocities on the closed faces, then pushes particles out of the shapes.
   * `bodies = null` clears a previous rasterisation.
   */
  _rasterizeBodies(bodies) {
    const { nx, ny, nz, dx, origin, solid, cellBody, boundsMin, boundsMax } = this;
    solid.set(this.staticSolid);
    cellBody.fill(-1);
    if (!bodies) for (let c = 0; c < 3; c++) this.solidVel[c].fill(0);
    this._hadBodies = !!bodies;
    if (bodies) {
      for (let bi = 0; bi < bodies.length; bi++) {
        const b = bodies[bi];
        if (b.disabled || !overlapsBox(b, boundsMin, boundsMax)) continue;
        // Cells whose centres lie inside the body AABB (clipped to the domain).
        const i0 = Math.max(0, Math.ceil((b.aabbMinX - origin[0]) / dx - 0.5)), i1 = Math.min(nx - 1, Math.floor((b.aabbMaxX - origin[0]) / dx - 0.5));
        const j0 = Math.max(0, Math.ceil((b.aabbMinY - origin[1]) / dx - 0.5)), j1 = Math.min(ny - 1, Math.floor((b.aabbMaxY - origin[1]) / dx - 0.5));
        const k0 = Math.max(0, Math.ceil((b.aabbMinZ - origin[2]) / dx - 0.5)), k1 = Math.min(nz - 1, Math.floor((b.aabbMaxZ - origin[2]) / dx - 0.5));
        for (let k = k0; k <= k1; k++) {
          const z = origin[2] + (k + 0.5) * dx;
          for (let j = j0; j <= j1; j++) {
            const y = origin[1] + (j + 0.5) * dx;
            for (let i = i0; i <= i1; i++) {
              if (!insideBody(b, origin[0] + (i + 0.5) * dx, y, z, 0)) continue;
              const ci = i + nx * (j + ny * k);
              solid[ci] = 1;
              cellBody[ci] = bi;
            }
          }
        }
      }
    }
    this._rebuildFaceMask(bodies);
    if (bodies) for (let bi = 0; bi < bodies.length; bi++) this._pushParticlesOut(bodies[bi]);
  }

  /** Projects particles inside body `b` onto its surface (+ a small pad) and removes their inward relative velocity. */
  _pushParticlesOut(b) {
    const { boundsMin: lo, boundsMax: hi, positions: P, velocities: V, foam } = this;
    if (b.disabled || !overlapsBox(b, lo, hi)) return;
    const pad = 0.1 * this.dx;
    const eps = 1e-4 * this.dx;
    const R = b.axes;
    for (let p = 0; p < this.count; p++) {
      const x = P[p * 3], y = P[p * 3 + 1], z = P[p * 3 + 2];
      if (x < b.aabbMinX - pad || x > b.aabbMaxX + pad || y < b.aabbMinY - pad || y > b.aabbMaxY + pad || z < b.aabbMinZ - pad || z > b.aabbMaxZ + pad) continue;
      const dx = x - b.px, dy = y - b.py, dz = z - b.pz;
      let nx = 0, ny = 0, nz = 0, pen = 0;
      if (b.shape === SHAPE_SPHERE || b.shape === SHAPE_CAPSULE) {
        // Closest point on the core (centre point or capsule segment along local y).
        let cx = 0, cy = 0, cz = 0;
        if (b.shape === SHAPE_CAPSULE) {
          let ly = dx * R[3] + dy * R[4] + dz * R[5];
          ly = ly < -b.halfHeight ? -b.halfHeight : ly > b.halfHeight ? b.halfHeight : ly;
          cx = R[3] * ly; cy = R[4] * ly; cz = R[5] * ly;
        }
        const ex = dx - cx, ey = dy - cy, ez = dz - cz;
        const dist = Math.sqrt(ex * ex + ey * ey + ez * ez);
        const r = b.radius + pad;
        if (dist >= r) continue;
        if (dist > 1e-9) { nx = ex / dist; ny = ey / dist; nz = ez / dist; } else ny = 1;
        pen = r - dist;
      } else if (b.shape === SHAPE_CONVEX && b.convexHull) {
        // Convex hull: leave through the face plane of least penetration (body-frame face planes n·x = d).
        const N = b.convexHull.faceNormals, D = b.convexHull.facePlaneD;
        const lx = dx * R[0] + dy * R[1] + dz * R[2];
        const ly = dx * R[3] + dy * R[4] + dz * R[5];
        const lz = dx * R[6] + dy * R[7] + dz * R[8];
        let best = -Infinity, bf = 0;
        for (let f = 0; f < D.length; f++) {
          const s = N[f * 3] * lx + N[f * 3 + 1] * ly + N[f * 3 + 2] * lz - D[f];
          if (s > best) { best = s; bf = f; }
        }
        if (best >= pad) continue;
        pen = pad - best;
        const ax = N[bf * 3], ay = N[bf * 3 + 1], az = N[bf * 3 + 2];
        nx = R[0] * ax + R[3] * ay + R[6] * az; ny = R[1] * ax + R[4] * ay + R[7] * az; nz = R[2] * ax + R[5] * ay + R[8] * az;
      } else {
        const lx = dx * R[0] + dy * R[1] + dz * R[2];
        const ly = dx * R[3] + dy * R[4] + dz * R[5];
        const lz = dx * R[6] + dy * R[7] + dz * R[8];
        const ox = b.hx + pad - Math.abs(lx), oy = b.hy + pad - Math.abs(ly), oz = b.hz + pad - Math.abs(lz);
        if (ox <= 0 || oy <= 0 || oz <= 0) continue;
        let s = 0, axis = 0;
        if (ox <= oy && ox <= oz) { pen = ox; s = lx >= 0 ? 1 : -1; axis = 0; }
        else if (oy <= oz) { pen = oy; s = ly >= 0 ? 1 : -1; axis = 1; }
        else { pen = oz; s = lz >= 0 ? 1 : -1; axis = 2; }
        nx = R[axis * 3] * s; ny = R[axis * 3 + 1] * s; nz = R[axis * 3 + 2] * s;
      }
      let px = x + nx * pen, py = y + ny * pen, pz = z + nz * pen;
      px = px < lo[0] + eps ? lo[0] + eps : px > hi[0] - eps ? hi[0] - eps : px;
      py = py < lo[1] + eps ? lo[1] + eps : py > hi[1] - eps ? hi[1] - eps : py;
      pz = pz < lo[2] + eps ? lo[2] + eps : pz > hi[2] - eps ? hi[2] - eps : pz;
      P[p * 3] = px; P[p * 3 + 1] = py; P[p * 3 + 2] = pz;
      // Inelastic contact: the particle's normal velocity becomes at least the body surface's normal velocity.
      const rx = px - b.px, ry = py - b.py, rz = pz - b.pz;
      const bvx = b.vx + b.wy * rz - b.wz * ry, bvy = b.vy + b.wz * rx - b.wx * rz, bvz = b.vz + b.wx * ry - b.wy * rx;
      const rel = (bvx - V[p * 3]) * nx + (bvy - V[p * 3 + 1]) * ny + (bvz - V[p * 3 + 2]) * nz;
      if (rel > 0) {
        V[p * 3] += nx * rel; V[p * 3 + 1] += ny * rel; V[p * 3 + 2] += nz * rel;
        const f = foam[p] + Math.min(0.7, rel * 0.15);
        foam[p] = f > 1 ? 1 : f;
      }
    }
  }

  /**
   * Seeds `ppc` stratified, jittered particles per cell in the world-space box (skips solid cells). Particles beyond
   * `maxParticles` are not seeded; they are counted in `stats.droppedParticles` (with a one-time console warning).
   * @param {number[]} min @param {number[]} max
   * @param {{ velocity?: number[], ppc?: number, phase?: "liquid"|"air" }} [opts] `phase: "air"` seeds light gas particles (two-phase)
   */
  addParticleBox(min, max, { velocity = [0, 0, 0], ppc = this.ppc, phase = "liquid" } = {}) {
    const { nx, ny, nz, dx, origin, rng } = this;
    const air = phase === "air" ? 1 : 0;
    if (air && !(this.densityRatio > 0)) throw new Error("FlipFluid: air particles need densityRatio > 0 (two-phase)");
    const per = Math.max(1, Math.round(Math.cbrt(ppc)));
    const h = dx / per;
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          if (this.solid[i + nx * (j + ny * k)]) continue;
          for (let c = 0; c < per * per * per; c++) {
            const x = origin[0] + i * dx + ((c % per) + rng()) * h;
            const y = origin[1] + j * dx + ((((c / per) | 0) % per) + rng()) * h;
            const z = origin[2] + k * dx + (((c / (per * per)) | 0) + rng()) * h;
            if (x < min[0] || x > max[0] || y < min[1] || y > max[1] || z < min[2] || z > max[2]) continue;
            if (this.count >= this.maxParticles) {
              this.stats.droppedParticles++;
              if (!this._warnedDrop) {
                this._warnedDrop = true;
                console.warn(`FlipFluid: maxParticles (${this.maxParticles}) reached; further seeded particles are dropped (see stats.droppedParticles)`);
              }
              continue;
            }
            const p = this.count++;
            this.positions[p * 3] = x;
            this.positions[p * 3 + 1] = y;
            this.positions[p * 3 + 2] = z;
            this.velocities[p * 3] = velocity[0];
            this.velocities[p * 3 + 1] = velocity[1];
            this.velocities[p * 3 + 2] = velocity[2];
            this.timeOffsets[p] = 0;
            this.phases[p] = air;
            if (this.affine) this.affine.fill(0, p * 9, p * 9 + 9);
          }
        }
      }
    }
    return this;
  }

  /** Removes all particles and resets time. */
  reset() {
    this.count = 0;
    this.time = 0;
    this.stepCount = 0;
    this.dtPrev = 0;
    this.pressure.fill(0);
    this.foam.fill(0);
    for (let c = 0; c < 3; c++) this.vel[c].fill(0);
    return this;
  }

  /**
   * Builds a fluid whose domain starts at `boundsMin` and covers `boundsMax` with cubic cells of size `cellSize`
   * (cell counts are rounded up, so the domain may extend slightly past `boundsMax`; see `boundsMax` afterwards).
   * @param {{ boundsMin: number[], boundsMax: number[], cellSize: number } & Omit<FlipFluidOptions, "nx"|"ny"|"nz"|"dx"|"origin">} o
   */
  static fromBounds({ boundsMin, boundsMax, cellSize, ...opts }) {
    const n = (a) => Math.max(4, Math.ceil((boundsMax[a] - boundsMin[a]) / cellSize - 1e-9));
    return new FlipFluid({ ...opts, nx: n(0), ny: n(1), nz: n(2), dx: cellSize, origin: boundsMin });
  }

  /** Largest particle speed (used by adaptive stepping). */
  maxParticleSpeed() {
    let m = 0;
    const v = this.velocities;
    for (let p = 0; p < this.count; p++) {
      const s = v[p * 3] * v[p * 3] + v[p * 3 + 1] * v[p * 3 + 1] + v[p * 3 + 2] * v[p * 3 + 2];
      if (s > m) m = s;
    }
    return Math.sqrt(m);
  }

  /**
   * Advances one video frame with CFL-target adaptive stepping, subdividing the remaining frame time into equal steps
   * (ST-FLIP Alg. 1, lines 4–8). With `rigidWorld`, every sub-step is coupled and the body forces are averaged over the
   * frame; step the rigid world once with `frameDt` afterwards. Returns the number of steps taken.
   */
  advanceFrame(frameDt, cflTarget = 4, { rigidWorld = null } = NO_OPTS) {
    let remaining = frameDt;
    let steps = 0;
    const gHeadroom = Math.sqrt(5 * this.dx * Math.hypot(this.gravity[0], this.gravity[1], this.gravity[2]));
    const opts = this._frameOpts;
    opts.rigidWorld = rigidWorld;
    while (remaining > 1e-9 * frameDt) {
      const vmax = this.maxParticleSpeed() + gHeadroom;
      let dt = vmax > 0 ? (cflTarget * this.dx) / vmax : remaining;
      dt = remaining / Math.ceil(remaining / Math.min(dt, remaining) - 1e-9);
      // Body forces of every sub-step are averaged over the frame (the caller steps the rigid world once per frame).
      opts.forceWeight = dt / frameDt;
      this.step(dt, opts);
      remaining -= dt;
      steps++;
    }
    opts.rigidWorld = null;
    return steps;
  }

  /**
   * One simulation step of size dt: [rigid bodies → solids] → P2G → surface → forces → projection → extrapolation →
   * [body buoyancy / drag] → G2P → foam → advection.
   * @param {number} dt
   * @param {{ rigidWorld?: { bodies: object[] } | null, forceWeight?: number }} [opts] `rigidWorld`: AvbdRigidWorld to
   *   couple (step it yourself after the fluid with the same dt); `forceWeight` scales the forces added to its bodies.
   */
  step(dt, { rigidWorld = null, forceWeight = 1 } = NO_OPTS) {
    const ms = this.stats.ms;
    const t0 = now();
    if (this.dtPrev <= 0) this.dtPrev = dt;
    const bodies = rigidWorld?.bodies;
    if (bodies || this._hadBodies) this._rasterizeBodies(bodies || null);
    this._p2g();
    const t1 = now();
    this._classify();
    const t2 = now();
    this._applyForcesAndProject(dt);
    if (bodies) this._applyBodyForces(bodies, dt, forceWeight);
    const t3 = now();
    this._g2p();
    this._updateFoam(dt);
    const t4 = now();
    this._advect(dt);
    const t5 = now();
    ms.p2g = t1 - t0;
    ms.surface = t2 - t1;
    ms.project = t3 - t2;
    ms.g2p = t4 - t3;
    ms.advect = t5 - t4;
    ms.total = t5 - t0;
    this.dtPrev = dt;
    this.lastDt = dt;
    this.time += dt;
    this.stepCount++;
    return this;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // P2G

  _p2g() {
    const { positions, velocities, timeOffsets, phases, affine, dx, origin, count, densityRatio } = this;
    const inv = 1 / dx;
    const poly = this.kernel === KERNEL_POLY6;
    const st = this.temporal === TEMPORAL_ST;
    const invPrev = 1 / this.dtPrev;
    for (let c = 0; c < 3; c++) {
      this.mass[c].fill(0);
      this._tmp[c].fill(0);
    }
    this.massCell.fill(0);
    const { nx, ny, nz } = this;
    const m0 = this.mass[0], m1 = this.mass[1], m2 = this.mass[2], q0 = this._tmp[0], q1 = this._tmp[1], q2 = this._tmp[2];
    const mc = this.massCell;
    for (let p = 0; p < count; p++) {
      const gx = (positions[p * 3] - origin[0]) * inv;
      const gy = (positions[p * 3 + 1] - origin[1]) * inv;
      const gz = (positions[p * 3 + 2] - origin[2]) * inv;
      // Eq. 19 with τ = (t_p − t_n)/Δt_{n−1} = −δt_p/Δt_{n−1} (Alg. 1, line 10).
      // Particle mass m_p = ρ_l V_p or ρ_g V_p (PF-FLIP Eq. 5, V_p = 1, ρ_l = 1).
      const wt = (st ? stflipTemporalKernel(-timeOffsets[p] * invPrev) : 1) * (phases[p] ? densityRatio : 1);
      if (wt <= 0) continue;
      // Per-axis kernel weights for lattice offset 0 (A: face-normal axis) and ½ (B: tangential axes, cell centres),
      // shared by the three face components and the cell-centre accumulator.
      const lxB = gx - 0.5, lyB = gy - 0.5, lzB = gz - 0.5;
      const ixA = Math.floor(gx), iyA = Math.floor(gy), izA = Math.floor(gz);
      const ixB = Math.floor(lxB), iyB = Math.floor(lyB), izB = Math.floor(lzB);
      const fxA = gx - ixA, fyA = gy - iyA, fzA = gz - izA, fxB = lxB - ixB, fyB = lyB - iyB, fzB = lzB - izB;
      let xA0, xA1, yA0, yA1, zA0, zA1, xB0, xB1, yB0, yB1, zB0, zB1;
      if (poly) {
        // Separable poly6 spatial kernel W_S (Eq. 18), support one cell per axis.
        xA0 = POLY6_1D_NORM * poly6(fxA); xA1 = POLY6_1D_NORM * poly6(1 - fxA);
        yA0 = POLY6_1D_NORM * poly6(fyA); yA1 = POLY6_1D_NORM * poly6(1 - fyA);
        zA0 = POLY6_1D_NORM * poly6(fzA); zA1 = POLY6_1D_NORM * poly6(1 - fzA);
        xB0 = POLY6_1D_NORM * poly6(fxB); xB1 = POLY6_1D_NORM * poly6(1 - fxB);
        yB0 = POLY6_1D_NORM * poly6(fyB); yB1 = POLY6_1D_NORM * poly6(1 - fyB);
        zB0 = POLY6_1D_NORM * poly6(fzB); zB1 = POLY6_1D_NORM * poly6(1 - fzB);
      } else {
        xA0 = 1 - fxA; xA1 = fxA; yA0 = 1 - fyA; yA1 = fyA; zA0 = 1 - fzA; zA1 = fzA;
        xB0 = 1 - fxB; xB1 = fxB; yB0 = 1 - fyB; yB1 = fyB; zB0 = 1 - fzB; zB1 = fzB;
      }
      const a = affine ? p * 9 : -1;
      splatFace(m0, q0, nx + 1, ny, nz, ixA, xA0, xA1, gx, iyB, yB0, yB1, lyB, izB, zB0, zB1, lzB, velocities[p * 3], a < 0 ? 0 : affine[a], a < 0 ? 0 : affine[a + 1], a < 0 ? 0 : affine[a + 2], wt, dx);
      splatFace(m1, q1, nx, ny + 1, nz, ixB, xB0, xB1, lxB, iyA, yA0, yA1, gy, izB, zB0, zB1, lzB, velocities[p * 3 + 1], a < 0 ? 0 : affine[a + 3], a < 0 ? 0 : affine[a + 4], a < 0 ? 0 : affine[a + 5], wt, dx);
      splatFace(m2, q2, nx, ny, nz + 1, ixB, xB0, xB1, lxB, iyB, yB0, yB1, lyB, izA, zA0, zA1, gz, velocities[p * 3 + 2], a < 0 ? 0 : affine[a + 6], a < 0 ? 0 : affine[a + 7], a < 0 ? 0 : affine[a + 8], wt, dx);
      splatCell(mc, nx, ny, nz, ixB, xB0, xB1, iyB, yB0, yB1, izB, zB0, zB1, wt);
    }
    // Provisional face velocities u★ = P_f / m_f (Eq. 9); under-sampled faces are extrapolated.
    for (let c = 0; c < 3; c++) {
      const m = this.mass[c], mom = this._tmp[c], u = this.velOld[c], valid = this.valid[c], open = this.faceOpen[c];
      for (let f = 0; f < m.length; f++) {
        if (m[f] > this.massEpsilon) {
          u[f] = mom[f] / m[f];
          valid[f] = 1;
        } else {
          u[f] = 0;
          valid[f] = 0;
        }
      }
      this._extrapolate(c, u, valid, 2);
      const sv = this.solidVel[c];
      for (let f = 0; f < m.length; f++) if (!open[f]) u[f] = sv[f];
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Liquid classification (free-surface model)

  _classify() {
    const { nx, ny, nz, label, solid, phi } = this;
    const nc = this.cellCount;
    const cnt = this.cellParticles;
    cnt.fill(0);
    const inv = 1 / this.dx, o = this.origin, pos = this.positions;
    for (let p = 0; p < this.count; p++) {
      if (this.phases[p]) continue;
      const i = Math.min(nx - 1, Math.max(0, Math.floor((pos[p * 3] - o[0]) * inv)));
      const j = Math.min(ny - 1, Math.max(0, Math.floor((pos[p * 3 + 1] - o[1]) * inv)));
      const k = Math.min(nz - 1, Math.max(0, Math.floor((pos[p * 3 + 2] - o[2]) * inv)));
      const ci = i + nx * (j + ny * k);
      if (cnt[ci] < 65535) cnt[ci]++;
    }
    if (this.surface === SURFACE_CELLS) {
      for (let ci = 0; ci < nc; ci++) label[ci] = solid[ci] ? SOLID : cnt[ci] > 0 ? LIQUID : AIR;
    } else if (this.surface === SURFACE_GFM) {
      this._zhuBridsonSurface();
      for (let ci = 0; ci < nc; ci++) label[ci] = solid[ci] ? SOLID : phi[ci] < 0 ? LIQUID : AIR;
    } else {
      // Space–time phase field from the P2G weight accumulators sampled at cell centres (Eq. 13 / PF-FLIP Eq. 7);
      // air where φ_c < 0.5 (§3.7).
      const mc = this.massCell;
      for (let ci = 0; ci < nc; ci++) {
        const v = this._phaseOf(mc[ci]);
        phi[ci] = v;
        label[ci] = solid[ci] ? SOLID : v >= 0.5 ? LIQUID : AIR;
      }
    }
    let n = 0;
    for (let ci = 0; ci < nc; ci++) if (label[ci] === LIQUID) n++;
    this.stats.liquidCells = n;
  }

  /**
   * φ(m̂) = C((m̂ − m̂_min) / (η_φ m0)), C(x) = min(√x, 1). Free surface: m̂_min = 0 (ST-FLIP Eq. 13). Two-phase:
   * m̂_min = log(ρ_l/ρ_g) ρ_g m0 so spurious air-density peaks are not read as liquid (PF-FLIP Eq. 7).
   */
  _phaseOf(m) {
    const x = (m - this.massMin) * this._phaseScale;
    return x <= 0 ? 0 : x >= 1 ? 1 : Math.sqrt(x);
  }

  /** Zhu & Bridson 2005 averaged-sphere implicit surface φ(x) = |x − x̄| − r̄ at cell centres (in cell units). */
  _zhuBridsonSurface() {
    const { nx, ny, nz, phi } = this;
    const zb = this._zb;
    zb.fill(0);
    const R = this.surfaceKernelRadius, R2 = R * R;
    const inv = 1 / this.dx, o = this.origin, pos = this.positions;
    for (let p = 0; p < this.count; p++) {
      if (this.phases[p]) continue;
      const gx = (pos[p * 3] - o[0]) * inv, gy = (pos[p * 3 + 1] - o[1]) * inv, gz = (pos[p * 3 + 2] - o[2]) * inv;
      const i0 = Math.max(0, Math.ceil(gx - 0.5 - R)), i1 = Math.min(nx - 1, Math.floor(gx - 0.5 + R));
      const j0 = Math.max(0, Math.ceil(gy - 0.5 - R)), j1 = Math.min(ny - 1, Math.floor(gy - 0.5 + R));
      const k0 = Math.max(0, Math.ceil(gz - 0.5 - R)), k1 = Math.min(nz - 1, Math.floor(gz - 0.5 + R));
      for (let k = k0; k <= k1; k++) {
        const dz = k + 0.5 - gz;
        for (let j = j0; j <= j1; j++) {
          const dy = j + 0.5 - gy;
          const dyz = dy * dy + dz * dz;
          if (dyz >= R2) continue;
          for (let i = i0; i <= i1; i++) {
            const ddx = i + 0.5 - gx;
            const s = (ddx * ddx + dyz) / R2;
            if (s >= 1) continue;
            const a = 1 - s;
            const w = a * a * a;
            const ci = (i + nx * (j + ny * k)) * 4;
            zb[ci] += w;
            zb[ci + 1] += w * gx;
            zb[ci + 2] += w * gy;
            zb[ci + 3] += w * gz;
          }
        }
      }
    }
    const r = this.surfaceRadius;
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const ci = i + nx * (j + ny * k);
          const w = zb[ci * 4];
          if (w <= 0) {
            phi[ci] = R;
            continue;
          }
          const ex = i + 0.5 - zb[ci * 4 + 1] / w, ey = j + 0.5 - zb[ci * 4 + 2] / w, ez = k + 0.5 - zb[ci * 4 + 3] / w;
          phi[ci] = Math.sqrt(ex * ex + ey * ey + ez * ez) - r;
        }
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Forces, PPE assembly, MIC(0)-PCG, velocity update

  /** PPE face weight β_f for the face between cells a and b (labels la, lb); at least one is an unknown. */
  _faceCoefficient(c, f, a, b, la, lb) {
    if (this.surface === SURFACE_PHASE) {
      // PF-FLIP: φ = 1 on liquid–liquid faces and 0 on air–air faces; slab-integrated φ_f across the interface.
      const phiF = la === LIQUID && lb === LIQUID ? 1 : la !== LIQUID && lb !== LIQUID ? 0 : this._phaseOf(this.mass[c][f]);
      const rho = phiF + this.densityRatio * (1 - phiF); // ρ(φ_f) / ρ_l
      return 1 / Math.max(rho, this.rhoEpsilon); // β_f = α_f / max(ρ(φ_f), ε_ρ), Eq. 15
    }
    if (this.surface === SURFACE_GFM && la !== lb) {
      const pl = la === LIQUID ? this.phi[a] : this.phi[b];
      const pa = la === LIQUID ? this.phi[b] : this.phi[a];
      const theta = Math.max(pl / (pl - pa), 0.01); // ghost-fluid interface fraction
      return 1 / theta;
    }
    return 1;
  }

  _applyForcesAndProject(dt) {
    const { nx, ny, nz, label, vel, velOld } = this;
    const twoPhase = this.densityRatio > 0;
    // u★ = u_P2G + Δt f/ρ on open faces.
    for (let c = 0; c < 3; c++) {
      const g = this.gravity[c] * dt, u = vel[c], u0 = velOld[c], open = this.faceOpen[c], sv = this.solidVel[c];
      for (let f = 0; f < u.length; f++) u[f] = open[f] ? u0[f] + g : sv[f];
    }
    // Unknowns: liquid cells (free surface) or every non-solid cell (two-phase); AIR < LIQUID < SOLID.
    const cells = this._cells;
    let n = 0;
    const lo = twoPhase ? AIR : LIQUID;
    for (let ci = 0; ci < this.cellCount; ci++) if (label[ci] >= lo && label[ci] !== SOLID) cells[n++] = ci;
    this._cellCount = n;
    const Ad = this._Adiag, Ax = this._Ax, Ay = this._Ay, Az = this._Az, rhs = this._rhs;
    Ad.fill(0); Ax.fill(0); Ay.fill(0); Az.fill(0); rhs.fill(0);
    for (let c = 0; c < 3; c++) this.beta[c].fill(0);
    const nxy = nx * ny;
    for (let c = 0; c < 3; c++) {
      const [DX, DY, DZ] = this.dims[c];
      const open = this.faceOpen[c], beta = this.beta[c], u = vel[c];
      const Aoff = c === 0 ? Ax : c === 1 ? Ay : Az;
      const step = c === 0 ? 1 : c === 1 ? nx : nxy;
      for (let k = 0; k < DZ; k++) {
        for (let j = 0; j < DY; j++) {
          for (let i = 0; i < DX; i++) {
            const f = i + DX * (j + DY * k);
            if (!open[f]) {
              // Moving solid face: prescribed flux u_solid enters the divergence of the adjacent unknown cell.
              const us = u[f];
              if (us === 0) continue;
              const b = i + nx * (j + ny * k);
              const a = b - step;
              if (label[a] >= lo && label[a] !== SOLID) rhs[a] -= us;
              if (label[b] >= lo && label[b] !== SOLID) rhs[b] += us;
              continue;
            }
            const b = i + nx * (j + ny * k);
            const a = b - step;
            const la = label[a], lb = label[b];
            const ua = la >= lo && la !== SOLID, ub = lb >= lo && lb !== SOLID;
            if (!ua && !ub) continue;
            const bf = this._faceCoefficient(c, f, a, b, la, lb);
            beta[f] = bf;
            // rhs = −div(u★): face is +outflow for a, −outflow for b.
            if (ua) {
              Ad[a] += bf;
              rhs[a] -= u[f];
            }
            if (ub) {
              Ad[b] += bf;
              rhs[b] += u[f];
            }
            if (ua && ub) Aoff[a] = -bf;
          }
        }
      }
    }
    if (twoPhase) {
      // Closed two-phase box: A has the constant null space; project the rhs onto range(A) so CG stays consistent.
      let mean = 0;
      for (let q = 0; q < n; q++) mean += rhs[cells[q]];
      mean /= n || 1;
      for (let q = 0; q < n; q++) rhs[cells[q]] -= mean;
    }
    this._solvePCG();
    // u^{n+1} = u★ − (β_f/α_f) ∇p (Eq. 16), p = 0 in air (Dirichlet) for the free-surface case.
    const p = this.pressure;
    for (let c = 0; c < 3; c++) {
      const [DX, DY, DZ] = this.dims[c];
      const open = this.faceOpen[c], beta = this.beta[c], u = vel[c], valid = this.valid[c];
      const step = c === 0 ? 1 : c === 1 ? nx : nxy;
      for (let k = 0; k < DZ; k++) {
        for (let j = 0; j < DY; j++) {
          for (let i = 0; i < DX; i++) {
            const f = i + DX * (j + DY * k);
            valid[f] = 0;
            if (!open[f]) continue;
            const b = i + nx * (j + ny * k);
            const a = b - step;
            if (beta[f] === 0) continue;
            const la = label[a], lb = label[b];
            const pa = la >= lo && la !== SOLID ? p[a] : 0;
            const pb = lb >= lo && lb !== SOLID ? p[b] : 0;
            u[f] -= beta[f] * (pb - pa);
            valid[f] = 1;
          }
        }
      }
      const layers = Math.min(Math.max(nx, ny, nz), Math.ceil(this._lastCfl) + 2);
      this._extrapolate(c, u, valid, layers);
      const sv = this.solidVel[c];
      for (let f = 0; f < u.length; f++) if (!open[f]) u[f] = sv[f];
    }
  }

  _solvePCG() {
    const { nx, ny } = this;
    const nxy = nx * ny;
    const cells = this._cells, n = this._cellCount;
    const Ad = this._Adiag, Ax = this._Ax, Ay = this._Ay, Az = this._Az;
    const pc = this._precon, r = this._rhs, z = this._z, s = this._s, q = this._q, p = this.pressure;
    p.fill(0);
    pc.fill(0);
    z.fill(0);
    s.fill(0);
    this._y.fill(0);
    if (n === 0) {
      this.stats.pcgIterations = 0;
      return;
    }
    // MIC(0) preconditioner (Bridson 2015, Fig. 4.2), τ = 0.97, σ = 0.25.
    const tau = 0.97, sigma = 0.25;
    for (let t = 0; t < n; t++) {
      const ci = cells[t];
      let e = Ad[ci];
      if (ci >= 1) {
        const a = Ax[ci - 1] * pc[ci - 1];
        e -= a * a + tau * Ax[ci - 1] * (Ay[ci - 1] + Az[ci - 1]) * pc[ci - 1] * pc[ci - 1];
      }
      if (ci >= nx) {
        const a = Ay[ci - nx] * pc[ci - nx];
        e -= a * a + tau * Ay[ci - nx] * (Ax[ci - nx] + Az[ci - nx]) * pc[ci - nx] * pc[ci - nx];
      }
      if (ci >= nxy) {
        const a = Az[ci - nxy] * pc[ci - nxy];
        e -= a * a + tau * Az[ci - nxy] * (Ax[ci - nxy] + Ay[ci - nxy]) * pc[ci - nxy] * pc[ci - nxy];
      }
      if (e < sigma * Ad[ci]) e = Ad[ci];
      pc[ci] = 1 / Math.sqrt(e);
    }
    let rmax = 0;
    for (let t = 0; t < n; t++) rmax = Math.max(rmax, Math.abs(r[cells[t]]));
    if (rmax === 0) {
      this.stats.pcgIterations = 0;
      return;
    }
    const tol = this.pcgTolerance * rmax;
    this._applyPrecon(r, z);
    for (let t = 0; t < n; t++) s[cells[t]] = z[cells[t]];
    let sigmaRZ = 0;
    for (let t = 0; t < n; t++) sigmaRZ += z[cells[t]] * r[cells[t]];
    let it = 0;
    let res = rmax;
    for (; it < this.pcgMaxIterations; it++) {
      // q = A s
      for (let t = 0; t < n; t++) {
        const ci = cells[t];
        let v = Ad[ci] * s[ci] + Ax[ci] * s[ci + 1] + Ay[ci] * s[ci + nx] + Az[ci] * s[ci + nxy];
        if (ci >= 1) v += Ax[ci - 1] * s[ci - 1];
        if (ci >= nx) v += Ay[ci - nx] * s[ci - nx];
        if (ci >= nxy) v += Az[ci - nxy] * s[ci - nxy];
        q[ci] = v;
      }
      let sq = 0;
      for (let t = 0; t < n; t++) sq += s[cells[t]] * q[cells[t]];
      const alpha = sigmaRZ / sq;
      res = 0;
      for (let t = 0; t < n; t++) {
        const ci = cells[t];
        p[ci] += alpha * s[ci];
        r[ci] -= alpha * q[ci];
        res = Math.max(res, Math.abs(r[ci]));
      }
      if (res <= tol) {
        it++;
        break;
      }
      this._applyPrecon(r, z);
      let sigmaNew = 0;
      for (let t = 0; t < n; t++) sigmaNew += z[cells[t]] * r[cells[t]];
      const beta = sigmaNew / sigmaRZ;
      for (let t = 0; t < n; t++) {
        const ci = cells[t];
        s[ci] = z[ci] + beta * s[ci];
      }
      sigmaRZ = sigmaNew;
    }
    this.stats.pcgIterations = it;
    this.stats.pcgResidual = res / rmax;
  }

  _applyPrecon(r, z) {
    const { nx, ny } = this;
    const nxy = nx * ny;
    const cells = this._cells, n = this._cellCount;
    const Ax = this._Ax, Ay = this._Ay, Az = this._Az, pc = this._precon, y = this._y;
    // Solve L y = r (forward), then Lᵀ z = y (backward); y and z are zero outside the unknown set.
    for (let t = 0; t < n; t++) {
      const ci = cells[t];
      let v = r[ci];
      if (ci >= 1) v -= Ax[ci - 1] * pc[ci - 1] * y[ci - 1];
      if (ci >= nx) v -= Ay[ci - nx] * pc[ci - nx] * y[ci - nx];
      if (ci >= nxy) v -= Az[ci - nxy] * pc[ci - nxy] * y[ci - nxy];
      y[ci] = v * pc[ci];
    }
    for (let t = n - 1; t >= 0; t--) {
      const ci = cells[t];
      const v = y[ci] - Ax[ci] * pc[ci] * z[ci + 1] - Ay[ci] * pc[ci] * z[ci + nx] - Az[ci] * pc[ci] * z[ci + nxy];
      z[ci] = v * pc[ci];
    }
  }

  /** Layered averaging extrapolation of a face component into invalid faces (Bridson 2015 §4.4). */
  _extrapolate(c, u, valid, layers) {
    const [DX, DY, DZ] = this.dims[c];
    const vt = this._validTmp[c];
    const sx = 1, sy = DX, sz = DX * DY;
    for (let L = 0; L < layers; L++) {
      vt.set(valid);
      let changed = 0;
      for (let k = 0; k < DZ; k++) {
        for (let j = 0; j < DY; j++) {
          for (let i = 0; i < DX; i++) {
            const f = i + DX * (j + DY * k);
            if (valid[f]) continue;
            let sum = 0, cnt = 0;
            if (i > 0 && valid[f - sx]) { sum += u[f - sx]; cnt++; }
            if (i < DX - 1 && valid[f + sx]) { sum += u[f + sx]; cnt++; }
            if (j > 0 && valid[f - sy]) { sum += u[f - sy]; cnt++; }
            if (j < DY - 1 && valid[f + sy]) { sum += u[f + sy]; cnt++; }
            if (k > 0 && valid[f - sz]) { sum += u[f - sz]; cnt++; }
            if (k < DZ - 1 && valid[f + sz]) { sum += u[f + sz]; cnt++; }
            if (cnt) {
              u[f] = sum / cnt;
              vt[f] = 1;
              changed++;
            }
          }
        }
      }
      valid.set(vt);
      if (!changed) break;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // G2P and advection

  /** Trilinear sample of face component `c` of `field` at grid coordinates (gx, gy, gz) (clamped to the lattice). */
  _sample(c, field, gx, gy, gz) {
    const d = this.dims[c];
    const off = this.offsets[c];
    lerpSetup(d[0], d[1], d[2], gx - off[0], gy - off[1], gz - off[2]);
    return lerpField(field, d[0], d[0] * d[1]);
  }

  /** APIC affine vector c_p = Σ_f ∇w_fp u_f for face component `c` (trilinear weight gradients), written to out[o..o+2]. */
  _sampleGrad(c, field, gx, gy, gz, out, o) {
    const d = this.dims[c];
    const DX = d[0], DY = d[1], DZ = d[2];
    const off = this.offsets[c];
    let lx = gx - off[0], ly = gy - off[1], lz = gz - off[2];
    lx = lx < 0 ? 0 : lx > DX - 1.000001 ? DX - 1.000001 : lx;
    ly = ly < 0 ? 0 : ly > DY - 1.000001 ? DY - 1.000001 : ly;
    lz = lz < 0 ? 0 : lz > DZ - 1.000001 ? DZ - 1.000001 : lz;
    const i = lx | 0, j = ly | 0, k = lz | 0;
    const fx = lx - i, fy = ly - j, fz = lz - k;
    const f = i + DX * (j + DY * k);
    const sy = DX, sz = DX * DY;
    const v000 = field[f], v100 = field[f + 1], v010 = field[f + sy], v110 = field[f + sy + 1];
    const v001 = field[f + sz], v101 = field[f + sz + 1], v011 = field[f + sy + sz], v111 = field[f + sy + sz + 1];
    const inv = 1 / this.dx;
    const gxv = ((v100 - v000) * (1 - fy) * (1 - fz) + (v110 - v010) * fy * (1 - fz) + (v101 - v001) * (1 - fy) * fz + (v111 - v011) * fy * fz) * inv;
    const gyv = ((v010 - v000) * (1 - fx) * (1 - fz) + (v110 - v100) * fx * (1 - fz) + (v011 - v001) * (1 - fx) * fz + (v111 - v101) * fx * fz) * inv;
    const gzv = ((v001 - v000) * (1 - fx) * (1 - fy) + (v101 - v100) * fx * (1 - fy) + (v011 - v010) * (1 - fx) * fy + (v111 - v110) * fx * fy) * inv;
    out[o] = gxv;
    out[o + 1] = gyv;
    out[o + 2] = gzv;
  }

  /** Samples the current (projected) grid velocity at a world position into `out` (length ≥ 3). */
  sampleVelocity(x, y, z, out) {
    const { nx, ny, nz, vel } = this;
    const inv = 1 / this.dx;
    const gx = (x - this.origin[0]) * inv, gy = (y - this.origin[1]) * inv, gz = (z - this.origin[2]) * inv;
    out[0] = lerp3(vel[0], nx + 1, ny, nz, gx - 0, gy - 0.5, gz - 0.5);
    out[1] = lerp3(vel[1], nx, ny + 1, nz, gx - 0.5, gy - 0, gz - 0.5);
    out[2] = lerp3(vel[2], nx, ny, nz + 1, gx - 0.5, gy - 0.5, gz - 0);
    return out;
  }

  _g2p() {
    const { positions, velocities, affine, origin, count, vel, velOld } = this;
    const inv = 1 / this.dx;
    const flip = this.transfer === TRANSFER_FLIP ? this.flipRatio : 0;
    // FLIP delta field Δu = u^{n+1} − u_old (stored in _tmp).
    for (let c = 0; c < 3; c++) {
      const d = this._tmp[c], a = vel[c], b = velOld[c];
      for (let f = 0; f < d.length; f++) d[f] = a[f] - b[f];
    }
    const dims = this.dims, offs = this.offsets, tmp = this._tmp;
    for (let p = 0; p < count; p++) {
      const gx = (positions[p * 3] - origin[0]) * inv;
      const gy = (positions[p * 3 + 1] - origin[1]) * inv;
      const gz = (positions[p * 3 + 2] - origin[2]) * inv;
      for (let c = 0; c < 3; c++) {
        const d = dims[c], off = offs[c];
        const sy = d[0], sz = d[0] * d[1];
        // One stencil, two fields (u^{n+1} and the FLIP delta).
        lerpSetup(d[0], d[1], d[2], gx - off[0], gy - off[1], gz - off[2]);
        const pic = lerpField(vel[c], sy, sz);
        if (flip > 0) {
          const dv = lerpField(tmp[c], sy, sz);
          velocities[p * 3 + c] = flip * (velocities[p * 3 + c] + dv) + (1 - flip) * pic;
        } else {
          velocities[p * 3 + c] = pic;
        }
        if (affine) this._sampleGrad(c, vel[c], gx, gy, gz, affine, p * 9 + c * 3);
      }
    }
  }

  _advect(dt) {
    const { positions, velocities, timeOffsets, count, dx, origin, rng, nx, ny, nz } = this;
    const st = this.temporal === TEMPORAL_ST, naive = this.temporal === TEMPORAL_NAIVE;
    const inv = 1 / dx;
    const lo0 = origin[0] + 1e-4 * dx, hi0 = origin[0] + (nx - 1e-4) * dx;
    const lo1 = origin[1] + 1e-4 * dx, hi1 = origin[1] + (ny - 1e-4) * dx;
    const lo2 = origin[2] + 1e-4 * dx, hi2 = origin[2] + (nz - 1e-4) * dx;
    const solid = this.solid;
    let clamped = 0;
    let vmax2 = 0;
    for (let p = 0; p < count; p++) {
      const vx = velocities[p * 3], vy = velocities[p * 3 + 1], vz = velocities[p * 3 + 2];
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      let dtAct = dt;
      if (st || naive) {
        const gamma = this.jitter * (this.adaptiveJitter ? smoothstep01((speed * dt) / dx) : 1);
        const xi = rng() - 0.5; // ξ ~ U(−1/2, 1/2), Eq. 10
        if (st) {
          // Eq. 11: Δt_act = clamp(Δt + δt_p + γ ξ Δt, 0, 2Δt); δt_p ← Δt + δt_p − Δt_act.
          const raw = dt + timeOffsets[p] + gamma * xi * dt;
          dtAct = raw < 0 ? 0 : raw > 2 * dt ? 2 * dt : raw;
          if (dtAct !== raw) clamped++;
          timeOffsets[p] = dt + timeOffsets[p] - dtAct;
        } else {
          const raw = dt + gamma * xi * dt; // §4.7 naive jitter: no residual, no temporal kernel
          dtAct = raw < 0 ? 0 : raw > 2 * dt ? 2 * dt : raw;
        }
      }
      let x = positions[p * 3], y = positions[p * 3 + 1], z = positions[p * 3 + 2];
      // Locally sub-stepped RK2 (midpoint) through u^{n+1} with CFL_local ≤ localCfl.
      // A particle that a moving body's cells swept over may start inside a solid cell: let it leave.
      const startSolid = solid[((x - origin[0]) * inv | 0) + nx * (((y - origin[1]) * inv | 0) + ny * ((z - origin[2]) * inv | 0))];
      this.sampleVelocity(x, y, z, _vel);
      const gs = Math.sqrt(_vel[0] * _vel[0] + _vel[1] * _vel[1] + _vel[2] * _vel[2]);
      const nsub = Math.max(1, Math.ceil((Math.max(gs, speed) * dtAct) / (this.localCfl * dx)));
      const h = dtAct / nsub;
      for (let s = 0; s < nsub; s++) {
        if (s > 0) this.sampleVelocity(x, y, z, _vel);
        let mx = x + 0.5 * h * _vel[0], my = y + 0.5 * h * _vel[1], mz = z + 0.5 * h * _vel[2];
        this.sampleVelocity(mx, my, mz, _vel2);
        mx = x + h * _vel2[0];
        my = y + h * _vel2[1];
        mz = z + h * _vel2[2];
        mx = mx < lo0 ? lo0 : mx > hi0 ? hi0 : mx;
        my = my < lo1 ? lo1 : my > hi1 ? hi1 : my;
        mz = mz < lo2 ? lo2 : mz > hi2 ? hi2 : mz;
        const ci = ((mx - origin[0]) * inv | 0) + nx * (((my - origin[1]) * inv | 0) + ny * ((mz - origin[2]) * inv | 0));
        if (solid[ci] && !startSolid) break; // stay outside obstacles (collision push-back to the last valid sub-step)
        x = mx;
        y = my;
        z = mz;
      }
      positions[p * 3] = x;
      positions[p * 3 + 1] = y;
      positions[p * 3 + 2] = z;
      if (speed * speed > vmax2) vmax2 = speed * speed;
    }
    this.stats.clampedFraction = count ? clamped / count : 0;
    this.stats.maxSpeed = Math.sqrt(vmax2);
    this._lastCfl = (this.stats.maxSpeed * dt) / dx;
  }

  /**
   * Particle positions re-synchronised to the global step time (ST-FLIP Alg. 1 lines 31–34): each particle is advected
   * by its residual δt_p = t_n − t_p through the current grid velocity. Identical to `positions` for non-ST methods.
   * @param {Float32Array} [out]
   */
  getRenderPositions(out = this.renderPositions) {
    const { positions, timeOffsets, count } = this;
    if (this.temporal !== TEMPORAL_ST) {
      for (let i = 0; i < count * 3; i++) out[i] = positions[i];
      return out;
    }
    for (let p = 0; p < count; p++) {
      const x = positions[p * 3], y = positions[p * 3 + 1], z = positions[p * 3 + 2];
      const h = timeOffsets[p];
      this.sampleVelocity(x, y, z, _vel);
      this.sampleVelocity(x + 0.5 * h * _vel[0], y + 0.5 * h * _vel[1], z + 0.5 * h * _vel[2], _vel2);
      out[p * 3] = x + h * _vel2[0];
      out[p * 3 + 1] = y + h * _vel2[1];
      out[p * 3 + 2] = z + h * _vel2[2];
    }
    return out;
  }

  /**
   * Cell-centred liquid fraction λ ∈ [0, 1] and liquid velocity used by the body forces. Open cells: λ = liquid
   * particles / (ppc · free volume), where the free volume excludes the part covered by dynamic bodies (exact-shape
   * quadrature), velocity = mean particle velocity. Body cells hold no particles; they take the waterline of the liquid
   * beside them (liquid resting on top of a body is load, not submersion), propagated top-down and across the body.
   */
  _buildLiquidField(bodies) {
    const { nx, ny, nz, dx, origin, solid, cellBody, cellParticles: cnt, ppc, positions: P, velocities: V, phases, boundsMin, boundsMax } = this;
    const L = this._liquid, LV = this._liquidVel, BF = this._bodyFrac;
    const inv = 1 / dx, invCell = inv * inv * inv;
    BF.fill(0);
    for (let bi = 0; bi < bodies.length; bi++) {
      const b = bodies[bi];
      if (b.disabled || !(b.invMass > 0) || !overlapsBox(b, boundsMin, boundsMax)) continue;
      const S = bodySamples(this._sampleCache, b, dx * 0.5);
      const R = b.axes, l = S.local, w = S.weight * invCell;
      for (let s = 0; s < S.count; s++) {
        const lx = l[s * 3], ly = l[s * 3 + 1], lz = l[s * 3 + 2];
        const i = Math.floor((b.px + R[0] * lx + R[3] * ly + R[6] * lz - origin[0]) * inv);
        const j = Math.floor((b.py + R[1] * lx + R[4] * ly + R[7] * lz - origin[1]) * inv);
        const k = Math.floor((b.pz + R[2] * lx + R[5] * ly + R[8] * lz - origin[2]) * inv);
        if (i >= 0 && i < nx && j >= 0 && j < ny && k >= 0 && k < nz) BF[i + nx * (j + ny * k)] += w;
      }
    }
    LV.fill(0);
    for (let p = 0; p < this.count; p++) {
      if (phases[p]) continue;
      const i = Math.min(nx - 1, Math.max(0, Math.floor((P[p * 3] - origin[0]) * inv)));
      const j = Math.min(ny - 1, Math.max(0, Math.floor((P[p * 3 + 1] - origin[1]) * inv)));
      const k = Math.min(nz - 1, Math.max(0, Math.floor((P[p * 3 + 2] - origin[2]) * inv)));
      const c = (i + nx * (j + ny * k)) * 3;
      LV[c] += V[p * 3]; LV[c + 1] += V[p * 3 + 1]; LV[c + 2] += V[p * 3 + 2];
    }
    for (let c = 0; c < this.cellCount; c++) {
      const n = cnt[c];
      if (solid[c] || n === 0) {
        L[c] = 0;
        LV[c * 3] = LV[c * 3 + 1] = LV[c * 3 + 2] = 0;
        continue;
      }
      const free = 1 - BF[c];
      const lam = n / (ppc * (free > 0.25 ? free : 0.25));
      L[c] = lam > 1 ? 1 : lam;
      LV[c * 3] /= n; LV[c * 3 + 1] /= n; LV[c * 3 + 2] /= n;
    }
    for (let j = ny - 1; j >= 0; j--) {
      for (let k = 0; k < nz; k++) {
        for (let i = 0; i < nx; i++) {
          const c = i + nx * (j + ny * k);
          if (cellBody[c] < 0) continue;
          const up = c + nx;
          const upBody = j + 1 < ny && cellBody[up] >= 0;
          let s = upBody ? L[up] : 0;
          let vx = upBody ? LV[up * 3] : 0, vy = upBody ? LV[up * 3 + 1] : 0, vz = upBody ? LV[up * 3 + 2] : 0;
          let open = false, wsum = 0, ax = 0, ay = 0, az = 0;
          for (let q = 0; q < 4; q++) {
            const ii = i + (q === 0 ? -1 : q === 1 ? 1 : 0), kk = k + (q === 2 ? -1 : q === 3 ? 1 : 0);
            if (ii < 0 || ii >= nx || kk < 0 || kk >= nz) continue;
            const nb = ii + nx * (j + ny * kk);
            if (solid[nb]) continue;
            open = true;
            const l = L[nb];
            if (l > s) s = l;
            if (l > 0) { ax += l * LV[nb * 3]; ay += l * LV[nb * 3 + 1]; az += l * LV[nb * 3 + 2]; wsum += l; }
          }
          if (wsum > 0) { vx = ax / wsum; vy = ay / wsum; vz = az / wsum; }
          if (!open && !upBody && j + 1 < ny && !solid[up]) { s = L[up]; vx = LV[up * 3]; vy = LV[up * 3 + 1]; vz = LV[up * 3 + 2]; }
          L[c] = s; LV[c * 3] = vx; LV[c * 3 + 1] = vy; LV[c * 3 + 2] = vz;
        }
      }
      // Interior body cells of this layer inherit the highest waterline of the body cells around them.
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < nz; k++) {
          for (let i = 0; i < nx; i++) {
            const c = i + nx * (j + ny * k);
            if (cellBody[c] < 0) continue;
            for (let q = 0; q < 4; q++) {
              const ii = i + (q === 0 ? -1 : q === 1 ? 1 : 0), kk = k + (q === 2 ? -1 : q === 3 ? 1 : 0);
              if (ii < 0 || ii >= nx || kk < 0 || kk >= nz) continue;
              const nb = ii + nx * (j + ny * kk);
              if (cellBody[nb] !== cellBody[c] || L[nb] <= L[c]) continue;
              L[c] = L[nb]; LV[c * 3] = LV[nb * 3]; LV[c * 3 + 1] = LV[nb * 3 + 1]; LV[c * 3 + 2] = LV[nb * 3 + 2];
            }
          }
        }
      }
    }
  }

  /** Trilinear liquid fraction at a world point (0 outside the domain); λ-weighted liquid velocity into `out`. */
  _sampleLiquid(x, y, z, out) {
    const { nx, ny, nz, dx, origin, boundsMin: lo, boundsMax: hi } = this;
    out[0] = out[1] = out[2] = 0;
    if (x < lo[0] || x > hi[0] || y < lo[1] || y > hi[1] || z < lo[2] || z > hi[2]) return 0;
    const L = this._liquid, LV = this._liquidVel;
    let gx = (x - origin[0]) / dx - 0.5, gy = (y - origin[1]) / dx - 0.5, gz = (z - origin[2]) / dx - 0.5;
    gx = gx < 0 ? 0 : gx > nx - 1.000001 ? nx - 1.000001 : gx;
    gy = gy < 0 ? 0 : gy > ny - 1.000001 ? ny - 1.000001 : gy;
    gz = gz < 0 ? 0 : gz > nz - 1.000001 ? nz - 1.000001 : gz;
    const i0 = gx | 0, j0 = gy | 0, k0 = gz | 0;
    const fx = gx - i0, fy = gy - j0, fz = gz - k0;
    let lam = 0, wl = 0;
    for (let c = 0; c < 8; c++) {
      const di = c & 1, dj = (c >> 1) & 1, dk = c >> 2;
      const i = i0 + di < nx ? i0 + di : nx - 1, j = j0 + dj < ny ? j0 + dj : ny - 1, k = k0 + dk < nz ? k0 + dk : nz - 1;
      const w = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy) * (dk ? fz : 1 - fz);
      const ci = i + nx * (j + ny * k);
      const l = L[ci] * w;
      lam += l;
      if (l > 0) { out[0] += l * LV[ci * 3]; out[1] += l * LV[ci * 3 + 1]; out[2] += l * LV[ci * 3 + 2]; wl += l; }
    }
    if (wl > 0) { out[0] /= wl; out[1] /= wl; out[2] /= wl; }
    return lam;
  }

  /**
   * Fluid → body forces, evaluated on the exact shape's volume quadrature at the time-centred pose x + v·dt/2:
   * - Archimedes buoyancy F_b = −ρ V_sub g at the centre of buoyancy (torque (c_b − x) × F_b), with the added mass
   *   m_a = C_a ρ V_sub: F' = m (F_b − m_a g) / (m + m_a) is added to `body.f` (× `weight`), so (m + m_a) a = m g + F_b.
   * - Quadratic drag dF = ½ ρ C_d A (dV / V_sub) |Δv| Δv per sample, Δv = v_liquid − (v + ω × r), A = V_sub^{2/3},
   *   applied as linearly-implicit impulses Δv = F dt / (m + m_a + K dt), Δω = I⁻¹ τ dt / (1 + K_ω dt |I⁻¹|), which can
   *   never overshoot the relative velocity.
   */
  _applyBodyForces(bodies, dt, weight) {
    const { boundsMin, boundsMax } = this;
    const rho = this.fluidDensity;
    const g = this.gravity;
    this._buildLiquidField(bodies);
    for (let bi = 0; bi < bodies.length; bi++) {
      const b = bodies[bi];
      if (b.disabled || !(b.invMass > 0) || !overlapsBox(b, boundsMin, boundsMax)) continue;
      const S = bodySamples(this._sampleCache, b, this.dx * 0.5);
      const R = b.axes, l = S.local, sc = S.scratch, w = S.weight;
      const cx = b.px + 0.5 * dt * b.vx, cy = b.py + 0.5 * dt * b.vy, cz = b.pz + 0.5 * dt * b.vz;
      let vSub = 0, mx = 0, my = 0, mz = 0;
      for (let s = 0; s < S.count; s++) {
        const lx = l[s * 3], ly = l[s * 3 + 1], lz = l[s * 3 + 2];
        const rx = R[0] * lx + R[3] * ly + R[6] * lz, ry = R[1] * lx + R[4] * ly + R[7] * lz, rz = R[2] * lx + R[5] * ly + R[8] * lz;
        const lam = this._sampleLiquid(cx + rx, cy + ry, cz + rz, _vel);
        const o = s * 7;
        if (!(lam > 1e-6)) { sc[o] = 0; continue; }
        const dV = w * (lam > 1 ? 1 : lam);
        vSub += dV; mx += dV * rx; my += dV * ry; mz += dV * rz;
        sc[o] = dV; sc[o + 1] = rx; sc[o + 2] = ry; sc[o + 3] = rz;
        sc[o + 4] = _vel[0] - (b.vx + b.wy * rz - b.wz * ry);
        sc[o + 5] = _vel[1] - (b.vy + b.wz * rx - b.wx * rz);
        sc[o + 6] = _vel[2] - (b.vz + b.wx * ry - b.wy * rx);
      }
      if (!(vSub > 0)) continue;
      const fbx = -rho * vSub * g[0], fby = -rho * vSub * g[1], fbz = -rho * vSub * g[2];
      const ma = this.addedMassCoefficient * rho * vSub;
      const mEff = b.mass + ma;
      const s = b.mass / mEff;
      b.fx += weight * s * (fbx - ma * g[0]);
      b.fy += weight * s * (fby - ma * g[1]);
      b.fz += weight * s * (fbz - ma * g[2]);
      let tx = 0, ty = 0, tz = 0;
      if (this.buoyancyTorque) {
        const bx = mx / vSub, by = my / vSub, bz = mz / vSub; // centre of buoyancy relative to the centre of mass
        tx = s * (by * fbz - bz * fby); ty = s * (bz * fbx - bx * fbz); tz = s * (bx * fby - by * fbx);
      }
      // Drag.
      const aUnit = (0.5 * rho * this.dragCoefficient * Math.cbrt(vSub * vSub)) / vSub;
      let fdx = 0, fdy = 0, fdz = 0, tdx = 0, tdy = 0, tdz = 0, K = 0, Kw = 0;
      for (let q = 0; q < S.count; q++) {
        const o = q * 7;
        const dV = sc[o];
        if (dV === 0) continue;
        const rx = sc[o + 1], ry = sc[o + 2], rz = sc[o + 3], ux = sc[o + 4], uy = sc[o + 5], uz = sc[o + 6];
        const k = aUnit * dV * Math.sqrt(ux * ux + uy * uy + uz * uz);
        fdx += k * ux; fdy += k * uy; fdz += k * uz;
        tdx += k * (ry * uz - rz * uy); tdy += k * (rz * ux - rx * uz); tdz += k * (rx * uy - ry * ux);
        K += k; Kw += k * (rx * rx + ry * ry + rz * rz);
      }
      const lin = dt / (mEff + K * dt);
      b.vx += fdx * lin; b.vy += fdy * lin; b.vz += fdz * lin;
      const iI = b.localInvInertia;
      const iMax = Math.max(iI[0], iI[1], iI[2]);
      const ang = dt / (1 + Kw * dt * iMax);
      // Δω = I_w⁻¹ (τ_b dt + τ_d dt / (1 + K_ω dt |I⁻¹|)), I_w⁻¹ = R diag(I⁻¹) Rᵀ.
      const ux = tx * dt + tdx * ang, uy = ty * dt + tdy * ang, uz = tz * dt + tdz * ang;
      const ax = (R[0] * ux + R[1] * uy + R[2] * uz) * iI[0];
      const ay = (R[3] * ux + R[4] * uy + R[5] * uz) * iI[1];
      const az = (R[6] * ux + R[7] * uy + R[8] * uz) * iI[2];
      b.wx += R[0] * ax + R[3] * ay + R[6] * az;
      b.wy += R[1] * ax + R[4] * ay + R[7] * az;
      b.wz += R[2] * ax + R[5] * ay + R[8] * az;
      if (this.angularDrag > 0) {
        const damp = Math.exp((-this.angularDrag * dt * vSub) / bodyVolume(b));
        b.wx *= damp; b.wy *= damp; b.wz *= damp;
      }
    }
  }

  /** Whitecap foam: fast particles whose cell has air above gain foam; all foam decays exponentially. */
  _updateFoam(dt) {
    const { positions: P, velocities: V, foam, label, origin, nx, ny, nz, count } = this;
    const inv = 1 / this.dx;
    const decay = Math.exp(-this.foamDecayRate * dt);
    const thr = this.foamSpawnSpeed;
    for (let p = 0; p < count; p++) {
      let f = foam[p] * decay;
      const vx = V[p * 3], vy = V[p * 3 + 1], vz = V[p * 3 + 2];
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (sp > thr) {
        const i = Math.min(nx - 1, Math.max(0, ((P[p * 3] - origin[0]) * inv) | 0));
        const j = Math.min(ny - 1, Math.max(0, ((P[p * 3 + 1] - origin[1]) * inv) | 0));
        const k = Math.min(nz - 1, Math.max(0, ((P[p * 3 + 2] - origin[2]) * inv) | 0));
        if (j + 1 >= ny || label[i + nx * (j + 1 + ny * k)] === AIR) f += (sp - thr) * dt * 1.6;
      }
      foam[p] = f > 1 ? 1 : f;
    }
  }

  /**
   * Adds `impulseVel × (1 − d / radius)` to every particle within `radius` of `center` (speed clamped to `maxSpeed`)
   * and whitens them with foam.
   * @param {number[]} center @param {number[]} impulseVel @param {number} [radius]
   */
  applyWaveImpulse(center, impulseVel, radius = 1.4) {
    const { positions: P, velocities: V, foam, count, maxSpeed } = this;
    const r2 = radius * radius;
    for (let p = 0; p < count; p++) {
      const dx = P[p * 3] - center[0], dy = P[p * 3 + 1] - center[1], dz = P[p * 3 + 2] - center[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r2) continue;
      const w = 1 - Math.sqrt(d2) / radius;
      const vx = V[p * 3] + impulseVel[0] * w, vy = V[p * 3 + 1] + impulseVel[1] * w, vz = V[p * 3 + 2] + impulseVel[2] * w;
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const s = sp > maxSpeed ? maxSpeed / sp : 1;
      V[p * 3] = vx * s; V[p * 3 + 1] = vy * s; V[p * 3 + 2] = vz * s;
      const f = foam[p] + w * 0.65;
      foam[p] = f > 1 ? 1 : f;
    }
    return this;
  }

  /**
   * Writes particles into an `InstancedMesh` (allocation-free): time-synchronised render positions, ellipsoids
   * stretched along the velocity, colour ramp deep → crest (by height) → foam.
   * @param {THREE.InstancedMesh} mesh
   * @param {{ baseRadius?: number, deepColor?: number[], crestColor?: number[], foamColor?: number[] }} [opts]
   */
  syncInstancedMesh(mesh, { baseRadius = this.dx * 0.34, deepColor = DEEP_COLOR, crestColor = CREST_COLOR, foamColor = FOAM_COLOR } = NO_OPTS) {
    if (!mesh) return;
    const count = Math.min(this.count, mesh.instanceMatrix.count);
    mesh.count = count;
    const P = this.getRenderPositions(), V = this.velocities, foam = this.foam;
    const y0 = this.boundsMin[1];
    const invSpan = 1 / Math.max(1e-6, (this.boundsMax[1] - y0) * 0.55);
    for (let i = 0; i < count; i++) {
      _pos.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      const vx = V[i * 3], vy = V[i * 3 + 1], vz = V[i * 3 + 2];
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (sp > 0.4) _quat.setFromUnitVectors(_up, _dir.set(vx / sp, vy / sp, vz / sp));
      else _quat.identity();
      const stretch = 1 + Math.min(1.6, sp * 0.09);
      _scl.set(baseRadius, baseRadius * stretch, baseRadius);
      mesh.setMatrixAt(i, _m4.compose(_pos, _quat, _scl));
      let hN = (P[i * 3 + 1] - y0) * invSpan;
      hN = hN < 0 ? 0 : hN > 1 ? 1 : hN;
      const fm = foam[i];
      const r = deepColor[0] + (crestColor[0] - deepColor[0]) * hN;
      const g = deepColor[1] + (crestColor[1] - deepColor[1]) * hN;
      const b = deepColor[2] + (crestColor[2] - deepColor[2]) * hN;
      mesh.setColorAt(i, _col.setRGB(r + (foamColor[0] - r) * fm, g + (foamColor[1] - g) * fm, b + (foamColor[2] - b) * fm));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  /**
   * Health / HUD numbers. `maxResidualDivergence`: max |Σ outward face flux| (velocity units) over liquid cells of the
   * last projected field; `outOfBounds`: particles outside the domain box; `kineticEnergy`: Σ ½|v|² per unit mass.
   */
  diagnostics() {
    const { positions: P, velocities: V, foam, count, boundsMin: lo, boundsMax: hi } = this;
    let hasNaN = false, outOfBounds = 0, foamParticles = 0, kineticEnergy = 0;
    for (let p = 0; p < count; p++) {
      const x = P[p * 3], y = P[p * 3 + 1], z = P[p * 3 + 2];
      const vx = V[p * 3], vy = V[p * 3 + 1], vz = V[p * 3 + 2];
      if (!Number.isFinite(x + y + z + vx + vy + vz)) hasNaN = true;
      if (x < lo[0] - 1e-3 || x > hi[0] + 1e-3 || y < lo[1] - 1e-3 || y > hi[1] + 1e-3 || z < lo[2] - 1e-3 || z > hi[2] + 1e-3) outOfBounds++;
      if (foam[p] > 0.25) foamParticles++;
      kineticEnergy += 0.5 * (vx * vx + vy * vy + vz * vz);
    }
    return {
      particleCount: count,
      foamParticles,
      gridDims: [this.nx, this.ny, this.nz],
      maxResidualDivergence: this._maxLiquidDivergence(),
      outOfBounds,
      hasNaN,
      kineticEnergy,
    };
  }

  _maxLiquidDivergence() {
    const { nx, ny, nz, label, vel } = this;
    const u = vel[0], v = vel[1], w = vel[2];
    let m = 0;
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          if (label[i + nx * (j + ny * k)] !== LIQUID) continue;
          const fu = i + (nx + 1) * (j + ny * k), fv = i + nx * (j + (ny + 1) * k), fw = i + nx * (j + ny * k);
          const d = Math.abs(u[fu + 1] - u[fu] + v[fv + nx] - v[fv] + w[fw + nx * ny] - w[fw]);
          if (d > m) m = d;
        }
      }
    }
    return m;
  }
}
