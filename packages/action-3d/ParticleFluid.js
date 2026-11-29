// CPU 3D SPH particle fluid with preallocated typed arrays and a spatial hash. Pressure solvers:
//   - PBF  : Position Based Fluids — Miles Macklin, Matthias Müller. ACM TOG 32(4) (SIGGRAPH 2013).
//            DOI 10.1145/2461912.2461984 (density constraints, lambda/Jacobi updates, s_corr artificial pressure).
//   - IPBF : Implicit Position-Based Fluids — Elie Diaz, Jerry Hsu, Eisen Montalvo-Ruiz, Chris Giles, Cem Yuksel.
//            SIGGRAPH Asia 2025 Conference Papers. DOI 10.1145/3757377.3764005 (variational implicit Euler,
//            normalized energy with compliance alpha, per-particle 3x3 Newton step of the local energy as in
//            Vertex Block Descent [Chen et al. 2024, arXiv 2403.06321], relaxed Jacobi x += dx/2, Hessian
//            approximation by column-norm diagonal [Andrews et al. 2017], artificial damping Eqs. 16-18, Alg. 1).
//   - DFSPH: Divergence-Free SPH — Jan Bender, Dan Koschier. SCA 2015. DOI 10.1145/2786784.2786796
//            (divergence solver + constant-density solver with the DFSPH factor alpha_i).
// Pluggable boundaries (`evaluate(x, y, z, out)` -> normalized boundary density + gradient):
//   - ParticleBoundary : boundary particles with pseudo-volumes, Akinci et al. 2012 (DOI 10.1145/2185520.2185558);
//   - VolumeMapBoundary: Volume Maps — Jan Bender, Tassilo Kugelstadt, Marcel Weiler, Dan Koschier. MIG 2019.
//                        DOI 10.1145/3359566.3360077 (boundary volume on a grid, rho_B = V_B W(x - x_b));
//   - TubeMapBoundary / TubeMapGrid: Tube Maps (see ./TubeMapBoundary.js), closed-form boundary density.
// Boundary interface: `evaluate(x, y, z, out)` (out.rho, out.gx/gy/gz, out.dist, out.nx/ny/nz), optional
// `query(x, y, z, out)` (signed distance + normal for penetration projection) and optional per-step frame cache
// `beginStep(pos, count)` + `evaluateCached(i, ...)` / `queryCached(i, ...)` (see ClosestPointCache).
// Units: densities are normalized by the rest density (rho_i / rho_0 = sum_j V W_ij + rho_B), particle volume
// V = 0.8 (2 r)^3 (rest lattice spacing cbrt(V)), cubic spline kernel with support radius h = 4 r (SPlisHSPlasH
// conventions; the Tube Maps normalization 0.8 refers to this particle volume).
import * as THREE from "three";
import { BoundaryDensityQuadrature, ClosestPointCache } from "./TubeMapBoundary.js";

const _b = { rho: 0, gx: 0, gy: 0, gz: 0, dist: Infinity, nx: 0, ny: 1, nz: 0 };
const _q = { dist: 0, nx: 0, ny: 1, nz: 0, cx: 0, cy: 0, cz: 0, H: 0, K: 0 };

/** Cubic spline kernel W(r) with support radius h (SPlisHSPlasH `CubicKernel`). */
export function sphKernelW(r, h) {
  const q = r / h;
  const k = 8 / (Math.PI * h * h * h);
  if (q <= 0.5) return k * (6 * q * q * q - 6 * q * q + 1);
  if (q <= 1) {
    const a = 1 - q;
    return 2 * k * a * a * a;
  }
  return 0;
}

/** dW/dr of the cubic spline kernel. */
export function sphKernelDW(r, h) {
  const q = r / h;
  const l = 48 / (Math.PI * h * h * h);
  if (q <= 0.5) return (l * q * (3 * q - 2)) / h;
  if (q <= 1) {
    const a = 1 - q;
    return (-l * a * a) / h;
  }
  return 0;
}

/** d^2W/dr^2 of the cubic spline kernel. */
export function sphKernelDDW(r, h) {
  const q = r / h;
  const l = 48 / (Math.PI * h * h * h);
  if (q <= 0.5) return (l * (6 * q - 2)) / (h * h);
  if (q <= 1) return (2 * l * (1 - q)) / (h * h);
  return 0;
}

/**
 * Uniform-grid spatial hash (cell size = query radius) with counting sort; allocation-free rebuilds and queries.
 */
export class SpatialHash {
  constructor(maxCount, cellSize) {
    this.cellSize = cellSize;
    this.inv = 1 / cellSize;
    let t = 1024;
    while (t < maxCount * 2) t <<= 1;
    this.mask = t - 1;
    this.cellStart = new Int32Array(t + 1);
    this.cursor = new Int32Array(t);
    this.sorted = new Int32Array(Math.max(1, maxCount));
    this.cellOf = new Int32Array(Math.max(1, maxCount));
    this.visited = new Int32Array(27);
    this.count = 0;
  }

  hash(ix, iy, iz) {
    return (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & this.mask;
  }

  /** Rebuilds from `pos` (xyz-interleaved) for the first `count` points. */
  build(pos, count) {
    const { cellStart, cursor, sorted, cellOf, inv } = this;
    cellStart.fill(0);
    for (let i = 0; i < count; i++) {
      const c = this.hash(Math.floor(pos[i * 3] * inv), Math.floor(pos[i * 3 + 1] * inv), Math.floor(pos[i * 3 + 2] * inv));
      cellOf[i] = c;
      cellStart[c + 1]++;
    }
    for (let c = 0; c < this.mask + 1; c++) cellStart[c + 1] += cellStart[c];
    for (let c = 0; c <= this.mask; c++) cursor[c] = cellStart[c];
    for (let i = 0; i < count; i++) sorted[cursor[cellOf[i]]++] = i;
    this.count = count;
  }

  /**
   * Writes indices of points within `radius` (<= cellSize) of (x, y, z) into `out` (Int32Array), skipping
   * `exclude`, up to `out.length`. Returns the number written.
   */
  query(pos, x, y, z, radius, out, exclude = -1) {
    const { cellStart, sorted, inv, visited } = this;
    const r2 = radius * radius;
    const cx = Math.floor(x * inv), cy = Math.floor(y * inv), cz = Math.floor(z * inv);
    let nv = 0;
    let n = 0;
    const cap = out.length;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const c = this.hash(cx + dx, cy + dy, cz + dz);
          let seen = false;
          for (let v = 0; v < nv; v++) if (visited[v] === c) { seen = true; break; }
          if (seen) continue;
          visited[nv++] = c;
          for (let s = cellStart[c], e = cellStart[c + 1]; s < e; s++) {
            const j = sorted[s];
            if (j === exclude) continue;
            const ex = pos[j * 3] - x, ey = pos[j * 3 + 1] - y, ez = pos[j * 3 + 2] - z;
            if (ex * ex + ey * ey + ez * ez < r2 && n < cap) out[n++] = j;
          }
        }
      }
    }
    return n;
  }
}

/**
 * Akinci et al. 2012 boundary particles: rho_B(x) = sum_b Psi_b W(x - x_b), Psi_b = 1 / sum_k W(x_b - x_k).
 * Optional `shape` (TubeMapShape-like `query`) supplies signed distance for collision / metrics.
 */
export class ParticleBoundary {
  constructor(points, { supportRadius, shape = null, maxNeighbors = 256 } = {}) {
    this.h = supportRadius;
    this.count = points.length / 3;
    this.points = Float64Array.from(points);
    this.shape = shape;
    this.cache = new ClosestPointCache(shape ? [shape] : []);
    this.hash = new SpatialHash(this.count, supportRadius);
    this.hash.build(this.points, this.count);
    this.idx = new Int32Array(maxNeighbors);
    this.psi = new Float64Array(this.count);
    for (let b = 0; b < this.count; b++) {
      const p = this.points;
      const n = this.hash.query(p, p[b * 3], p[b * 3 + 1], p[b * 3 + 2], supportRadius, this.idx, -1);
      let sum = 0;
      for (let k = 0; k < n; k++) {
        const j = this.idx[k];
        sum += sphKernelW(Math.hypot(p[j * 3] - p[b * 3], p[j * 3 + 1] - p[b * 3 + 1], p[j * 3 + 2] - p[b * 3 + 2]), supportRadius);
      }
      this.psi[b] = sum > 0 ? 1 / sum : 0;
    }
    this.evaluations = 0;
  }

  /**
   * Samples the surface of `shape` (any object with `query(x, y, z, out)`) at roughly `spacing` inside the box
   * [min, max]: grid points in a band around the surface are projected onto it and thinned (min separation 0.6 s).
   */
  static sampleShape(shape, { spacing, min, max, supportRadius }) {
    const pts = [];
    const nx = Math.ceil((max.x - min.x) / spacing) + 1;
    const ny = Math.ceil((max.y - min.y) / spacing) + 1;
    const nz = Math.ceil((max.z - min.z) / spacing) + 1;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        for (let k = 0; k < nz; k++) {
          const x = min.x + i * spacing, y = min.y + j * spacing, z = min.z + k * spacing;
          if (!shape.query(x, y, z, _q) || Math.abs(_q.dist) > 0.5 * spacing) continue;
          pts.push(x - _q.dist * _q.nx, y - _q.dist * _q.ny, z - _q.dist * _q.nz);
        }
      }
    }
    // thin: greedy acceptance with a hash over accepted points
    const n = pts.length / 3;
    const keep = [];
    const accPos = new Float64Array(pts.length);
    let m = 0;
    const cell = new Map();
    const minSep2 = (0.6 * spacing) ** 2;
    const inv = 1 / spacing;
    for (let p = 0; p < n; p++) {
      const x = pts[p * 3], y = pts[p * 3 + 1], z = pts[p * 3 + 2];
      const cx = Math.floor(x * inv), cy = Math.floor(y * inv), cz = Math.floor(z * inv);
      let ok = true;
      for (let a = -1; a <= 1 && ok; a++) for (let b = -1; b <= 1 && ok; b++) for (let c = -1; c <= 1 && ok; c++) {
        const list = cell.get(`${cx + a},${cy + b},${cz + c}`);
        if (!list) continue;
        for (const q of list) {
          const dx = accPos[q * 3] - x, dy = accPos[q * 3 + 1] - y, dz = accPos[q * 3 + 2] - z;
          if (dx * dx + dy * dy + dz * dz < minSep2) { ok = false; break; }
        }
      }
      if (!ok) continue;
      accPos[m * 3] = x; accPos[m * 3 + 1] = y; accPos[m * 3 + 2] = z;
      const key = `${cx},${cy},${cz}`;
      if (!cell.has(key)) cell.set(key, []);
      cell.get(key).push(m);
      keep.push(x, y, z);
      m++;
    }
    return new ParticleBoundary(keep, { supportRadius, shape });
  }

  query(x, y, z, out) {
    return this.shape ? this.shape.query(x, y, z, out) : false;
  }

  /** Caches closest-point frames of the collision `shape` (see `ClosestPointCache`). */
  beginStep(pos, count) {
    if (this.shape) this.cache.begin(pos, count, 3 * this.h);
  }

  queryCached(i, x, y, z, out) {
    return this.shape ? this.cache.lookup(0, i, x, y, z, out) : false;
  }

  evaluateCached(i, x, y, z, out) {
    const any = this.evaluate(x, y, z, out, true);
    if (this.shape && this.cache.lookup(0, i, x, y, z, _q)) {
      out.dist = _q.dist; out.nx = _q.nx; out.ny = _q.ny; out.nz = _q.nz;
    }
    return any;
  }

  evaluate(x, y, z, out, skipShape = false) {
    const h = this.h;
    const p = this.points;
    const n = this.hash.query(p, x, y, z, h, this.idx, -1);
    let rho = 0, gx = 0, gy = 0, gz = 0;
    for (let k = 0; k < n; k++) {
      const b = this.idx[k];
      const dx = x - p[b * 3], dy = y - p[b * 3 + 1], dz = z - p[b * 3 + 2];
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const psi = this.psi[b];
      rho += psi * sphKernelW(r, h);
      if (r > 1e-12) {
        const g = (psi * sphKernelDW(r, h)) / r;
        gx += g * dx; gy += g * dy; gz += g * dz;
      }
    }
    out.rho = rho; out.gx = gx; out.gy = gy; out.gz = gz;
    out.dist = Infinity;
    if (!skipShape && this.shape && this.shape.query(x, y, z, _q)) {
      out.dist = _q.dist; out.nx = _q.nx; out.ny = _q.ny; out.nz = _q.nz;
    }
    this.evaluations++;
    return n > 0;
  }
}

/**
 * Volume Maps (Bender et al. 2019): boundary volume V_B(x) = int_{B_h(x)} gamma(Phi(x')) dx' (gamma = 1 inside,
 * W(Phi)/W(0) outside) and the signed distance are precomputed by quadrature on a grid (trilinear here); at
 * runtime rho_B = V_B W(|x - x_b|) with x_b = x - max(Phi + r/2, 2r) n (reference SPlisHSPlasH placement).
 */
export class VolumeMapBoundary {
  constructor(shape, { supportRadius, particleRadius, min, max, cellSize = supportRadius / 4, radial = 6, directions = 256 } = {}) {
    this.h = supportRadius;
    this.r = particleRadius;
    this.shape = shape;
    this.cell = cellSize;
    this.min = new THREE.Vector3().copy(min);
    this.nx = Math.ceil((max.x - min.x) / cellSize) + 1;
    this.ny = Math.ceil((max.y - min.y) / cellSize) + 1;
    this.nz = Math.ceil((max.z - min.z) / cellSize) + 1;
    const total = this.nx * this.ny * this.nz;
    this.phi = new Float32Array(total);
    this.vol = new Float32Array(total);
    const quad = new BoundaryDensityQuadrature({ supportRadius, radial, directions, kind: "volume" });
    const sdf = (x, y, z) => shape.signedDistance(x, y, z);
    const full = (4 / 3) * Math.PI * supportRadius ** 3;
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    let integrated = 0;
    for (let k = 0; k < this.nz; k++) {
      for (let j = 0; j < this.ny; j++) {
        for (let i = 0; i < this.nx; i++) {
          const x = min.x + i * cellSize, y = min.y + j * cellSize, z = min.z + k * cellSize;
          const id = (k * this.ny + j) * this.nx + i;
          const d = sdf(x, y, z);
          this.phi[id] = d;
          if (d > 1.25 * supportRadius) this.vol[id] = 0;
          else if (d < -supportRadius) this.vol[id] = full;
          else {
            this.vol[id] = quad.evaluate(sdf, x, y, z);
            integrated++;
          }
        }
      }
    }
    this.buildMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    this.quadratureEvaluations = integrated * quad.nodeCount;
    this.evaluations = 0;
  }

  query(x, y, z, out) {
    return this.shape.query(x, y, z, out);
  }

  evaluate(x, y, z, out) {
    out.rho = 0; out.gx = 0; out.gy = 0; out.gz = 0; out.dist = Infinity;
    this.evaluations++;
    const c = this.cell;
    let fx = (x - this.min.x) / c, fy = (y - this.min.y) / c, fz = (z - this.min.z) / c;
    if (fx < 0 || fy < 0 || fz < 0 || fx >= this.nx - 1 || fy >= this.ny - 1 || fz >= this.nz - 1) return false;
    const i = fx | 0, j = fy | 0, k = fz | 0;
    fx -= i; fy -= j; fz -= k;
    const NX = this.nx, NXY = this.nx * this.ny;
    const b = k * NXY + j * NX + i;
    const P = this.phi, Vg = this.vol;
    const p000 = P[b], p100 = P[b + 1], p010 = P[b + NX], p110 = P[b + NX + 1];
    const p001 = P[b + NXY], p101 = P[b + NXY + 1], p011 = P[b + NXY + NX], p111 = P[b + NXY + NX + 1];
    const ux = 1 - fx, uy = 1 - fy, uz = 1 - fz;
    const phi = uz * (uy * (ux * p000 + fx * p100) + fy * (ux * p010 + fx * p110)) + fz * (uy * (ux * p001 + fx * p101) + fy * (ux * p011 + fx * p111));
    let gx = uz * (uy * (p100 - p000) + fy * (p110 - p010)) + fz * (uy * (p101 - p001) + fy * (p111 - p011));
    let gy = uz * (ux * (p010 - p000) + fx * (p110 - p100)) + fz * (ux * (p011 - p001) + fx * (p111 - p101));
    let gz = uy * (ux * (p001 - p000) + fx * (p101 - p100)) + fy * (ux * (p011 - p010) + fx * (p111 - p110));
    const gl = Math.hypot(gx, gy, gz) || 1;
    gx /= gl; gy /= gl; gz /= gl;
    out.dist = phi; out.nx = gx; out.ny = gy; out.nz = gz;
    if (phi >= this.h) return false;
    const vol = uz * (uy * (ux * Vg[b] + fx * Vg[b + 1]) + fy * (ux * Vg[b + NX] + fx * Vg[b + NX + 1])) +
      fz * (uy * (ux * Vg[b + NXY] + fx * Vg[b + NXY + 1]) + fy * (ux * Vg[b + NXY + NX] + fx * Vg[b + NXY + NX + 1]));
    if (vol <= 1e-12) return false;
    const dd = Math.max(phi + 0.5 * this.r, 2 * this.r);
    out.rho = vol * sphKernelW(dd, this.h);
    const g = vol * sphKernelDW(dd, this.h);
    out.gx = g * gx; out.gy = g * gy; out.gz = g * gz;
    return true;
  }
}

function solveSym3(a00, a01, a02, a11, a12, a22, b0, b1, b2, out, o) {
  const c00 = a11 * a22 - a12 * a12;
  const c01 = a02 * a12 - a01 * a22;
  const c02 = a01 * a12 - a02 * a11;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  const scale = Math.abs(a00) + Math.abs(a11) + Math.abs(a22);
  if (!(Math.abs(det) > 1e-14 * scale * scale * scale) || scale === 0) {
    out[o] = 0; out[o + 1] = 0; out[o + 2] = 0;
    return false;
  }
  const c11 = a00 * a22 - a02 * a02;
  const c12 = a01 * a02 - a00 * a12;
  const c22 = a00 * a11 - a01 * a01;
  const id = 1 / det;
  out[o] = (c00 * b0 + c01 * b1 + c02 * b2) * id;
  out[o + 1] = (c01 * b0 + c11 * b1 + c12 * b2) * id;
  out[o + 2] = (c02 * b0 + c12 * b1 + c22 * b2) * id;
  return true;
}

/**
 * Particle fluid. `solver`: "ipbf" | "pbf" | "dfsph". `boundaries`: objects implementing
 * `evaluate(x, y, z, out)` (and optionally `query(x, y, z, out)` for collision projection).
 */
export class ParticleFluid {
  constructor({
    maxParticles = 4096,
    particleRadius = 0.025,
    restDensity = 1000,
    gravity = new THREE.Vector3(0, -9.81, 0),
    solver = "ipbf",
    iterations = 4,
    boundaries = [],
    viscosity = 0.01,
    maxNeighbors = 96,
    projectPenetration = true,
    // PBF
    pbfRelaxation = 1e-6,
    pbfArtificialPressure = 0.1,
    pbfArtificialPressureN = 4,
    pbfArtificialPressureDq = 0.2,
    // IPBF
    ipbfCompliance = 0,
    ipbfDamping = true,
    ipbfDampingCompliance = 1e-3,
    ipbfDampingBeta = 60,
    ipbfRelaxation = 0.5,
    // DFSPH
    divergenceIterations = 2,
    tolerance = 0,
    divergenceTolerance = 0,
    rng = Math.random,
  } = {}) {
    this.maxParticles = maxParticles;
    this.r = particleRadius;
    this.h = 4 * particleRadius;
    this.V = 0.8 * (2 * particleRadius) ** 3;
    this.spacing = Math.cbrt(this.V);
    this.restDensity = restDensity;
    this.gravity = new THREE.Vector3().copy(gravity);
    this.solver = solver;
    this.iterations = iterations;
    this.boundaries = [...boundaries];
    this.viscosity = viscosity;
    this.maxNeighbors = maxNeighbors;
    this.projectPenetration = projectPenetration;
    this.pbfRelaxation = pbfRelaxation;
    this.pbfArtificialPressure = pbfArtificialPressure;
    this.pbfArtificialPressureN = pbfArtificialPressureN;
    this.pbfArtificialPressureDq = pbfArtificialPressureDq;
    this.ipbfCompliance = ipbfCompliance;
    this.ipbfDamping = ipbfDamping;
    this.ipbfDampingCompliance = ipbfDampingCompliance;
    this.ipbfDampingBeta = ipbfDampingBeta;
    this.ipbfRelaxation = ipbfRelaxation;
    this.divergenceIterations = divergenceIterations;
    this.tolerance = tolerance;
    this.divergenceTolerance = divergenceTolerance;
    this.rng = rng;

    const N = maxParticles;
    this.count = 0;
    this.pos = new Float64Array(N * 3);
    this.vel = new Float64Array(N * 3);
    this.pred = new Float64Array(N * 3);
    this.inert = new Float64Array(N * 3);
    this.xstar = new Float64Array(N * 3);
    this.dx = new Float64Array(N * 3);
    this.dxStar = new Float64Array(N * 3);
    this.tmp3 = new Float64Array(N * 3);
    this.gradSelf = new Float64Array(N * 3);
    this.density = new Float64Array(N);
    this.scalar = new Float64Array(N); // lambda (PBF) | C (IPBF) | kappa (DFSPH)
    this.alpha = new Float64Array(N);
    this.densAdv = new Float64Array(N);
    this.bRho = new Float64Array(N);
    this.bGrad = new Float64Array(N * 3);
    this.bDist = new Float64Array(N);
    this.nbrCount = new Int32Array(N);
    this.nbrs = new Int32Array(N * maxNeighbors);
    this.nbrScratch = new Int32Array(maxNeighbors);
    this.hash = new SpatialHash(N, this.h);
    this.neighborOverflow = 0;
    this.projections = 0;
    this.lastIterations = 0;
    this._dfDt = 0;
    this.stats = {
      count: 0, meanDensity: 0, meanError: 0, maxError: 0, meanAbsDeviation: 0, wallMeanDensity: 0, wallCount: 0, penetrations: 0,
      minDistance: Infinity, kinetic: 0, potential: 0, maxSpeed: 0, finite: true,
    };
  }

  /** Adds one particle; returns its index or -1 when full. */
  addParticle(x, y, z, vx = 0, vy = 0, vz = 0) {
    if (this.count >= this.maxParticles) return -1;
    const i = this.count++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    return i;
  }

  /**
   * Fills the box [min, max] with a lattice at the rest spacing cbrt(V) (optionally jittered by `jitter * r`);
   * `filter(x, y, z)` may reject lattice points (e.g. outside a container).
   */
  addBlock(min, max, { spacing = this.spacing, jitter = 0, velocity = null, filter = null } = {}) {
    const added = this.count;
    for (let x = min.x + 0.5 * spacing; x < max.x; x += spacing) {
      for (let y = min.y + 0.5 * spacing; y < max.y; y += spacing) {
        for (let z = min.z + 0.5 * spacing; z < max.z; z += spacing) {
          if (filter && !filter(x, y, z)) continue;
          const j = jitter * this.r;
          this.addParticle(
            x + (this.rng() - 0.5) * j, y + (this.rng() - 0.5) * j, z + (this.rng() - 0.5) * j,
            velocity?.x ?? 0, velocity?.y ?? 0, velocity?.z ?? 0,
          );
        }
      }
    }
    return this.count - added;
  }

  /** Fills a ball; `compression` > 1 packs particles at `compression` x the rest density. */
  addBall(center, radius, { compression = 1 } = {}) {
    const added = this.count;
    const s = this.spacing / Math.cbrt(compression);
    const n = Math.ceil(radius / s);
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) for (let k = -n; k <= n; k++) {
      const x = i * s, y = j * s, z = k * s;
      if (x * x + y * y + z * z <= radius * radius) this.addParticle(center.x + x, center.y + y, center.z + z);
    }
    return this.count - added;
  }

  /** Advances one time step with the configured solver. */
  step(dt) {
    if (this.count === 0 || dt <= 0) return;
    if (this.solver === "pbf") this._stepPBF(dt);
    else if (this.solver === "dfsph") this._stepDFSPH(dt);
    else this._stepIPBF(dt);
  }

  _neighbors(p) {
    const n = this.count;
    const M = this.maxNeighbors;
    this.hash.build(p, n);
    let overflow = 0;
    const tmp = this.nbrScratch;
    for (let i = 0; i < n; i++) {
      const c = this.hash.query(p, p[i * 3], p[i * 3 + 1], p[i * 3 + 2], this.h, tmp, i);
      if (c >= M) overflow++;
      this.nbrCount[i] = c;
      const nb = this.nbrs, base = i * M;
      for (let k = 0; k < c; k++) nb[base + k] = tmp[k];
    }
    this.neighborOverflow = overflow;
  }

  /** Refreshes the boundaries' closest-point caches for positions `p` (once per step). */
  _beginBoundaries(p) {
    const bs = this.boundaries;
    for (let b = 0; b < bs.length; b++) bs[b].beginStep?.(p, this.count);
  }

  _evalBoundaries(p) {
    const n = this.count;
    const bs = this.boundaries;
    for (let i = 0; i < n; i++) {
      let rho = 0, gx = 0, gy = 0, gz = 0, dist = Infinity;
      for (let b = 0; b < bs.length; b++) {
        const bd = bs[b];
        if (bd.evaluateCached) bd.evaluateCached(i, p[i * 3], p[i * 3 + 1], p[i * 3 + 2], _b);
        else bd.evaluate(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], _b);
        rho += _b.rho; gx += _b.gx; gy += _b.gy; gz += _b.gz;
        if (_b.dist < dist) dist = _b.dist;
      }
      this.bRho[i] = rho;
      this.bGrad[i * 3] = gx; this.bGrad[i * 3 + 1] = gy; this.bGrad[i * 3 + 2] = gz;
      this.bDist[i] = dist;
    }
  }

  /**
   * Pushes particles that penetrated a boundary back to its surface; zeroes inward velocity if `vel` given.
   * Uses the per-step closest-point frames; with `exact` (end of step) particles within 2r of a cached frame are
   * re-queried exactly so faceting / curvature errors of the linearized frame cannot leave them inside a mesh.
   */
  _collide(p, vel, exact = false) {
    if (!this.projectPenetration) return;
    const bs = this.boundaries;
    const n = this.count;
    const near = 2 * this.r;
    for (let b = 0; b < bs.length; b++) {
      const bd = bs[b];
      const cached = !!bd.queryCached;
      if (!cached && !bd.query) continue;
      for (let i = 0; i < n; i++) {
        const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
        let hit = cached ? bd.queryCached(i, x, y, z, _q) : bd.query(x, y, z, _q);
        if (exact && cached && bd.query && hit && _q.dist < near) hit = bd.query(x, y, z, _q);
        if (!hit || _q.dist >= 0) continue;
        const push = -_q.dist;
        p[i * 3] += push * _q.nx; p[i * 3 + 1] += push * _q.ny; p[i * 3 + 2] += push * _q.nz;
        this.projections++;
        if (vel) {
          const vn = vel[i * 3] * _q.nx + vel[i * 3 + 1] * _q.ny + vel[i * 3 + 2] * _q.nz;
          if (vn < 0) {
            vel[i * 3] -= vn * _q.nx; vel[i * 3 + 1] -= vn * _q.ny; vel[i * 3 + 2] -= vn * _q.nz;
          }
        }
      }
    }
  }

  /** Density pass at positions p: density, clamped constraint into `scalar`, and grad_i C_i into `gradSelf`. */
  _densityPass(p, sumGrad2 = null) {
    const n = this.count, M = this.maxNeighbors, h = this.h, V = this.V;
    const kW = 8 / (Math.PI * h * h * h), l = 48 / (Math.PI * h * h * h), invh = 1 / h;
    for (let i = 0; i < n; i++) {
      const xi = p[i * 3], yi = p[i * 3 + 1], zi = p[i * 3 + 2];
      let rho = V * kW + this.bRho[i];
      let gx = this.bGrad[i * 3], gy = this.bGrad[i * 3 + 1], gz = this.bGrad[i * 3 + 2];
      let s2 = 0;
      const cnt = this.nbrCount[i], base = i * M;
      for (let k = 0; k < cnt; k++) {
        const j = this.nbrs[base + k];
        const dx = xi - p[j * 3], dy = yi - p[j * 3 + 1], dz = zi - p[j * 3 + 2];
        const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const q = r * invh;
        if (q >= 1) continue;
        let w, dw;
        if (q <= 0.5) {
          w = kW * (6 * q * q * q - 6 * q * q + 1);
          dw = l * q * (3 * q - 2) * invh;
        } else {
          const a = 1 - q;
          w = 2 * kW * a * a * a;
          dw = -l * a * a * invh;
        }
        rho += V * w;
        if (r > 1e-12) {
          const g = (V * dw) / r;
          const ex = g * dx, ey = g * dy, ez = g * dz;
          gx += ex; gy += ey; gz += ez;
          s2 += ex * ex + ey * ey + ez * ez;
        }
      }
      this.density[i] = rho;
      this.scalar[i] = rho > 1 ? rho - 1 : 0;
      this.gradSelf[i * 3] = gx; this.gradSelf[i * 3 + 1] = gy; this.gradSelf[i * 3 + 2] = gz;
      if (sumGrad2) sumGrad2[i] = s2 + gx * gx + gy * gy + gz * gz;
    }
  }

  _stepPBF(dt) {
    const n = this.count, M = this.maxNeighbors, h = this.h, V = this.V;
    const { pos, vel, pred, gravity } = this;
    for (let i = 0; i < n; i++) {
      vel[i * 3] += dt * gravity.x; vel[i * 3 + 1] += dt * gravity.y; vel[i * 3 + 2] += dt * gravity.z;
      pred[i * 3] = pos[i * 3] + dt * vel[i * 3];
      pred[i * 3 + 1] = pos[i * 3 + 1] + dt * vel[i * 3 + 1];
      pred[i * 3 + 2] = pos[i * 3 + 2] + dt * vel[i * 3 + 2];
    }
    this._beginBoundaries(pred);
    this._collide(pred, null);
    this._neighbors(pred);
    const kW = 8 / (Math.PI * h * h * h), l = 48 / (Math.PI * h * h * h), invh = 1 / h;
    const lam = this.scalar, sum2 = this.alpha, dxa = this.dx;
    const dq = this.pbfArtificialPressureDq;
    const wdq = dq <= 0.5 ? kW * (6 * dq * dq * dq - 6 * dq * dq + 1) : 2 * kW * (1 - dq) ** 3;
    const kCorr = this.pbfArtificialPressure * h * h;
    const nCorr = this.pbfArtificialPressureN;
    const eps = this.pbfRelaxation / (h * h);
    for (let it = 0; it < this.iterations; it++) {
      this._evalBoundaries(pred);
      this._densityPass(pred, sum2);
      for (let i = 0; i < n; i++) lam[i] = -lam[i] / (sum2[i] + eps);
      for (let i = 0; i < n; i++) {
        const xi = pred[i * 3], yi = pred[i * 3 + 1], zi = pred[i * 3 + 2];
        const li = lam[i];
        let ax = li * this.bGrad[i * 3], ay = li * this.bGrad[i * 3 + 1], az = li * this.bGrad[i * 3 + 2];
        const cnt = this.nbrCount[i], base = i * M;
        for (let k = 0; k < cnt; k++) {
          const j = this.nbrs[base + k];
          const dx = xi - pred[j * 3], dy = yi - pred[j * 3 + 1], dz = zi - pred[j * 3 + 2];
          const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const q = r * invh;
          if (q >= 1 || r < 1e-12) continue;
          let w, dw;
          if (q <= 0.5) {
            w = kW * (6 * q * q * q - 6 * q * q + 1);
            dw = l * q * (3 * q - 2) * invh;
          } else {
            const a = 1 - q;
            w = 2 * kW * a * a * a;
            dw = -l * a * a * invh;
          }
          const scorr = kCorr > 0 ? -kCorr * Math.pow(w / wdq, nCorr) : 0;
          const g = ((li + lam[j] + scorr) * V * dw) / r;
          ax += g * dx; ay += g * dy; az += g * dz;
        }
        dxa[i * 3] = ax; dxa[i * 3 + 1] = ay; dxa[i * 3 + 2] = az;
      }
      for (let i = 0; i < n * 3; i++) pred[i] += dxa[i];
      this._collide(pred, null, it === this.iterations - 1);
    }
    this.lastIterations = this.iterations;
    const inv = 1 / dt;
    for (let i = 0; i < n * 3; i++) {
      vel[i] = (pred[i] - pos[i]) * inv;
      pos[i] = pred[i];
    }
    this._applyViscosity();
  }

  _stepIPBF(dt) {
    const n = this.count, M = this.maxNeighbors, h = this.h, V = this.V;
    const { pos, vel, pred, inert, gravity, dx: dxa, dxStar, xstar } = this;
    const dt2 = dt * dt;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        const g = c === 0 ? gravity.x : c === 1 ? gravity.y : gravity.z;
        const y = pos[i * 3 + c] + dt * vel[i * 3 + c] + dt2 * g;
        inert[i * 3 + c] = y;
        pred[i * 3 + c] = y;
      }
    }
    this._beginBoundaries(pred);
    this._collide(pred, null);
    this._neighbors(pred);
    // Momentum term alpha * m / dt^2 expressed in the paper's units (kernel radius 1, unit particle mass):
    // the constraint Hessian scales as 1 / h^2, so the same factor keeps alpha resolution independent.
    const massScale = 1 / (h * h * dt2);
    const kap = this.ipbfCompliance * massScale;
    const kapD = this.ipbfDampingCompliance * massScale;
    const damping = this.ipbfDamping;
    const kW = 8 / (Math.PI * h * h * h), l = 48 / (Math.PI * h * h * h), invh = 1 / h;
    const C = this.scalar;
    const iters = Math.max(1, this.iterations);
    for (let it = 0; it < iters; it++) {
      const last = it === iters - 1;
      this._evalBoundaries(pred);
      this._densityPass(pred, null);
      for (let i = 0; i < n; i++) {
        const xi = pred[i * 3], yi = pred[i * 3 + 1], zi = pred[i * 3 + 2];
        const mx = xi - inert[i * 3], my = yi - inert[i * 3 + 1], mz = zi - inert[i * 3 + 2];
        let fx = -kap * mx, fy = -kap * my, fz = -kap * mz;
        let h00 = kap, h01 = 0, h02 = 0, h11 = kap, h12 = 0, h22 = kap;
        let s00 = 0, s01 = 0, s02 = 0, s11 = 0, s12 = 0, s22 = 0; // sum of kernel Hessians (Hessian of C_i)
        let G00 = 0, G01 = 0, G02 = 0, G11 = 0, G12 = 0, G22 = 0; // sum_j C_j Hess_i C_j (indefinite part)
        const cnt = this.nbrCount[i], base = i * M;
        for (let k = 0; k < cnt; k++) {
          const j = this.nbrs[base + k];
          const ex = xi - pred[j * 3], ey = yi - pred[j * 3 + 1], ez = zi - pred[j * 3 + 2];
          const r = Math.sqrt(ex * ex + ey * ey + ez * ez);
          const q = r * invh;
          if (q >= 1) continue;
          let dw, ddw, dwr;
          if (q <= 0.5) {
            dw = l * q * (3 * q - 2) * invh;
            ddw = l * (6 * q - 2) * invh * invh;
            dwr = l * (3 * q - 2) * invh * invh; // dW/dr / r, finite at r = 0
          } else {
            const a = 1 - q;
            dw = -l * a * a * invh;
            ddw = 2 * l * a * invh * invh;
            dwr = dw / r;
          }
          let ux = 0, uy = 0, uz = 0;
          if (r > 1e-12) { ux = ex / r; uy = ey / r; uz = ez / r; }
          // grad_i C_j = V W'(r) u ; Hess_i C_j = V [ dwr I + (ddw - dwr) u u^T ]
          const gx = V * dw * ux, gy = V * dw * uy, gz = V * dw * uz;
          const bI = V * dwr, cU = V * (ddw - dwr);
          const k00 = bI + cU * ux * ux, k11 = bI + cU * uy * uy, k22 = bI + cU * uz * uz;
          const k01 = cU * ux * uy, k02 = cU * ux * uz, k12 = cU * uy * uz;
          s00 += k00; s01 += k01; s02 += k02; s11 += k11; s12 += k12; s22 += k22;
          const Cj = C[j];
          // Gauss-Newton term grad C_j grad C_j^T for every j in P_i (Eq. 15, first term): the clamp max(C_j, 0)
          // only zeroes the force of under-dense neighbours; keeping their stiffness in H_i splits the relaxed
          // Jacobi step over all neighbours and keeps it stable (see ipbfRelaxation).
          h00 += gx * gx; h11 += gy * gy; h22 += gz * gz;
          h01 += gx * gy; h02 += gx * gz; h12 += gy * gz;
          if (Cj > 0) {
            fx -= Cj * gx; fy -= Cj * gy; fz -= Cj * gz;
            G00 += Cj * k00; G01 += Cj * k01; G02 += Cj * k02; G11 += Cj * k11; G12 += Cj * k12; G22 += Cj * k22;
          }
        }
        const Ci = C[i];
        {
          const gx = this.gradSelf[i * 3], gy = this.gradSelf[i * 3 + 1], gz = this.gradSelf[i * 3 + 2];
          h00 += gx * gx; h11 += gy * gy; h22 += gz * gz;
          h01 += gx * gy; h02 += gx * gz; h12 += gy * gz;
          if (Ci > 0) {
            fx -= Ci * gx; fy -= Ci * gy; fz -= Ci * gz;
            G00 += Ci * s00; G01 += Ci * s01; G02 += Ci * s02; G11 += Ci * s11; G12 += Ci * s12; G22 += Ci * s22;
          }
        }
        // Hessian approximation (Sec. 3.5): replace the indefinite second-derivative term by the diagonal of
        // its column norms [Andrews et al. 2017], which keeps H_i positive definite.
        h00 += Math.sqrt(G00 * G00 + G01 * G01 + G02 * G02);
        h11 += Math.sqrt(G01 * G01 + G11 * G11 + G12 * G12);
        h22 += Math.sqrt(G02 * G02 + G12 * G12 + G22 * G22);
        // Isolated particles (e.g. a lone droplet touching a wall) have a rank-1 Hessian; a tiny relative
        // Tikhonov term turns the solve into the minimum-norm Newton step along the constraint gradient.
        const reg = 1e-6 * (h00 + h11 + h22);
        h00 += reg; h11 += reg; h22 += reg;
        solveSym3(h00, h01, h02, h11, h12, h22, fx, fy, fz, dxa, i * 3);
        if (last && damping) {
          // Alternative solution with the softer compliance alpha* from the same starting positions (Sec. 3.6).
          solveSym3(h00 + kapD, h01, h02, h11 + kapD, h12, h22 + kapD, fx - kapD * mx, fy - kapD * my, fz - kapD * mz, dxStar, i * 3);
        }
      }
      const w = this.ipbfRelaxation;
      if (last && damping) for (let i = 0; i < n * 3; i++) xstar[i] = pred[i] + w * dxStar[i];
      for (let i = 0; i < n * 3; i++) pred[i] += w * dxa[i];
      this._collide(pred, null, last);
    }
    this.lastIterations = iters;
    const inv = 1 / dt;
    const betaR = this.ipbfDampingBeta * h;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      let vx = (pred[o] - pos[o]) * inv, vy = (pred[o + 1] - pos[o + 1]) * inv, vz = (pred[o + 2] - pos[o + 2]) * inv;
      if (damping) {
        const sx = xstar[o] - pred[o], sy = xstar[o + 1] - pred[o + 1], sz = xstar[o + 2] - pred[o + 2];
        const sep = Math.sqrt(sx * sx + sy * sy + sz * sz);
        if (sep < betaR) {
          const wx = (xstar[o] - pos[o]) * inv, wy = (xstar[o + 1] - pos[o + 1]) * inv, wz = (xstar[o + 2] - pos[o + 2]) * inv;
          const v2 = vx * vx + vy * vy + vz * vz;
          const w2 = wx * wx + wy * wy + wz * wz;
          if (w2 < v2) {
            const d = 1 - sep / betaR;
            const s = Math.sqrt(Math.max(0, 1 - (d * (v2 - w2)) / v2));
            vx *= s; vy *= s; vz *= s;
          }
        }
      }
      vel[o] = vx; vel[o + 1] = vy; vel[o + 2] = vz;
      pos[o] = pred[o]; pos[o + 1] = pred[o + 1]; pos[o + 2] = pred[o + 2];
    }
    this._applyViscosity();
  }

  _stepDFSPH(dt) {
    const n = this.count, h = this.h;
    const { pos, vel, gravity } = this;
    this._beginBoundaries(pos);
    this._neighbors(pos);
    this._evalBoundaries(pos);
    const sum2 = this.alpha;
    this._densityPass(pos, sum2);
    for (let i = 0; i < n; i++) sum2[i] = sum2[i] > 1e-6 / (h * h) ? 1 / sum2[i] : 0; // DFSPH factor alpha_i
    const kappa = this.scalar, adv = this.densAdv, alpha = this.alpha;
    this._dfDt = dt;
    // Divergence-free solver (velocity), Bender & Koschier 2015 Alg. 3.
    for (let it = 0; it < this.divergenceIterations; it++) {
      this._dfsphDensityAdvection();
      let err = 0;
      for (let i = 0; i < n; i++) {
        const d = this.nbrCount[i] < 20 ? 0 : Math.max(adv[i], 0);
        err += d;
        kappa[i] = (d * alpha[i]) / dt;
      }
      if (it > 0 && this.divergenceTolerance > 0 && (err / n) * dt < this.divergenceTolerance) break;
      this._dfsphApplyKappa();
    }
    // Non-pressure forces.
    for (let i = 0; i < n; i++) {
      vel[i * 3] += dt * gravity.x; vel[i * 3 + 1] += dt * gravity.y; vel[i * 3 + 2] += dt * gravity.z;
    }
    // Constant-density solver, Alg. 2.
    const maxIt = Math.max(1, this.iterations);
    let used = 0;
    for (let it = 0; it < maxIt; it++) {
      this._dfsphDensityAdvection();
      let err = 0;
      for (let i = 0; i < n; i++) {
        const ra = Math.max(this.density[i] + dt * adv[i], 1);
        err += ra - 1;
        kappa[i] = ((ra - 1) * alpha[i]) / (dt * dt);
      }
      used = it + 1;
      if (this.tolerance > 0 && err / n < this.tolerance && it > 0) break;
      this._dfsphApplyKappa();
    }
    this.lastIterations = used;
    for (let i = 0; i < n * 3; i++) pos[i] += dt * vel[i];
    this._collide(pos, vel, true);
    this._applyViscosity();
  }

  /** DFSPH: adv_i = sum_j V (v_i - v_j) . grad W_ij + v_i . grad rho_B (rate of the normalized density). */
  _dfsphDensityAdvection() {
    const n = this.count, M = this.maxNeighbors, h = this.h, V = this.V;
    const { pos, vel, bGrad, nbrs, nbrCount, densAdv: adv } = this;
    const l = 48 / (Math.PI * h * h * h), invh = 1 / h;
    for (let i = 0; i < n; i++) {
      const vx = vel[i * 3], vy = vel[i * 3 + 1], vz = vel[i * 3 + 2];
      let d = vx * bGrad[i * 3] + vy * bGrad[i * 3 + 1] + vz * bGrad[i * 3 + 2];
      const cnt = nbrCount[i], base = i * M;
      for (let k = 0; k < cnt; k++) {
        const j = nbrs[base + k];
        const ex = pos[i * 3] - pos[j * 3], ey = pos[i * 3 + 1] - pos[j * 3 + 1], ez = pos[i * 3 + 2] - pos[j * 3 + 2];
        const r = Math.sqrt(ex * ex + ey * ey + ez * ez);
        const q = r * invh;
        if (q >= 1 || r < 1e-12) continue;
        const dw = q <= 0.5 ? l * q * (3 * q - 2) * invh : -l * (1 - q) * (1 - q) * invh;
        const g = (V * dw) / r;
        d += g * ((vx - vel[j * 3]) * ex + (vy - vel[j * 3 + 1]) * ey + (vz - vel[j * 3 + 2]) * ez);
      }
      adv[i] = d;
    }
  }

  /** DFSPH: v_i -= dt [sum_j V (kappa_i + kappa_j) grad W_ij + kappa_i grad rho_B] (Jacobi, via tmp3). */
  _dfsphApplyKappa() {
    const n = this.count, M = this.maxNeighbors, h = this.h, V = this.V, dt = this._dfDt;
    const { pos, vel, bGrad, nbrs, nbrCount, scalar: kappa, tmp3: tv } = this;
    const l = 48 / (Math.PI * h * h * h), invh = 1 / h;
    for (let i = 0; i < n; i++) {
      const ki = kappa[i];
      let ax = ki * bGrad[i * 3], ay = ki * bGrad[i * 3 + 1], az = ki * bGrad[i * 3 + 2];
      const cnt = nbrCount[i], base = i * M;
      for (let k = 0; k < cnt; k++) {
        const j = nbrs[base + k];
        const ex = pos[i * 3] - pos[j * 3], ey = pos[i * 3 + 1] - pos[j * 3 + 1], ez = pos[i * 3 + 2] - pos[j * 3 + 2];
        const r = Math.sqrt(ex * ex + ey * ey + ez * ez);
        const q = r * invh;
        if (q >= 1 || r < 1e-12) continue;
        const dw = q <= 0.5 ? l * q * (3 * q - 2) * invh : -l * (1 - q) * (1 - q) * invh;
        const g = ((ki + kappa[j]) * V * dw) / r;
        ax += g * ex; ay += g * ey; az += g * ez;
      }
      tv[i * 3] = vel[i * 3] - dt * ax; tv[i * 3 + 1] = vel[i * 3 + 1] - dt * ay; tv[i * 3 + 2] = vel[i * 3 + 2] - dt * az;
    }
    for (let i = 0; i < n * 3; i++) vel[i] = tv[i];
  }

  /** XSPH viscosity v_i += c sum_j V (v_j - v_i) W_ij (same for all solvers). */
  _applyViscosity() {
    const c = this.viscosity;
    if (!(c > 0)) return;
    const n = this.count, M = this.maxNeighbors, h = this.h, V = this.V;
    const { pos, vel, tmp3 } = this;
    const kW = 8 / (Math.PI * h * h * h), invh = 1 / h;
    for (let i = 0; i < n; i++) {
      let ax = 0, ay = 0, az = 0;
      const cnt = this.nbrCount[i], base = i * M;
      for (let k = 0; k < cnt; k++) {
        const j = this.nbrs[base + k];
        const ex = pos[i * 3] - pos[j * 3], ey = pos[i * 3 + 1] - pos[j * 3 + 1], ez = pos[i * 3 + 2] - pos[j * 3 + 2];
        const q = Math.sqrt(ex * ex + ey * ey + ez * ez) * invh;
        if (q >= 1) continue;
        const w = q <= 0.5 ? kW * (6 * q * q * q - 6 * q * q + 1) : 2 * kW * (1 - q) ** 3;
        const s = V * w;
        ax += s * (vel[j * 3] - vel[i * 3]); ay += s * (vel[j * 3 + 1] - vel[i * 3 + 1]); az += s * (vel[j * 3 + 2] - vel[i * 3 + 2]);
      }
      tmp3[i * 3] = vel[i * 3] + c * ax; tmp3[i * 3 + 1] = vel[i * 3 + 1] + c * ay; tmp3[i * 3 + 2] = vel[i * 3 + 2] + c * az;
    }
    for (let i = 0; i < n * 3; i++) vel[i] = tmp3[i];
  }

  /**
   * Recomputes densities at the current positions and fills `this.stats`: mean/max compression error, mean |rho/rho0 - 1|,
   * (mean/max of max(rho/rho0 - 1, 0)), mean density, near-wall mean density (boundary distance < h/2),
   * penetrations (signed boundary distance < 0), kinetic / potential energy (J, mass = rho0 V), max speed.
   */
  measure({ wallBand = 0.5 * this.h } = {}) {
    const n = this.count;
    const s = this.stats;
    this._beginBoundaries(this.pos);
    this._neighbors(this.pos);
    this._evalBoundaries(this.pos);
    this._densityPass(this.pos, null);
    const m = this.restDensity * this.V;
    let sumRho = 0, sumErr = 0, sumAbs = 0, maxErr = 0, wallSum = 0, wallCount = 0, pen = 0, minD = Infinity, ke = 0, pe = 0, vmax = 0;
    let finite = true;
    const g = this.gravity;
    for (let i = 0; i < n; i++) {
      const rho = this.density[i];
      if (!Number.isFinite(rho) || !Number.isFinite(this.pos[i * 3 + 1])) { finite = false; continue; }
      sumRho += rho;
      const e = rho > 1 ? rho - 1 : 0;
      sumErr += e;
      sumAbs += Math.abs(rho - 1);
      if (e > maxErr) maxErr = e;
      const d = this.bDist[i];
      if (d < minD) minD = d;
      if (d < -1e-9) pen++;
      if (d < wallBand) { wallSum += rho; wallCount++; }
      const vx = this.vel[i * 3], vy = this.vel[i * 3 + 1], vz = this.vel[i * 3 + 2];
      const v2 = vx * vx + vy * vy + vz * vz;
      ke += 0.5 * m * v2;
      pe -= m * (g.x * this.pos[i * 3] + g.y * this.pos[i * 3 + 1] + g.z * this.pos[i * 3 + 2]);
      if (v2 > vmax) vmax = v2;
    }
    s.count = n;
    s.meanDensity = n ? sumRho / n : 0;
    s.meanError = n ? sumErr / n : 0;
    s.meanAbsDeviation = n ? sumAbs / n : 0;
    s.maxError = maxErr;
    s.wallMeanDensity = wallCount ? wallSum / wallCount : 0;
    s.wallCount = wallCount;
    s.penetrations = pen;
    s.minDistance = minD;
    s.kinetic = ke;
    s.potential = pe;
    s.maxSpeed = Math.sqrt(vmax);
    s.finite = finite;
    return s;
  }

  /** Removes all particles. */
  clear() {
    this.count = 0;
    this.projections = 0;
  }

  /** No GPU resources; releases boundary resources that have `dispose()`. */
  dispose() {
    for (const b of this.boundaries) b.dispose?.();
    this.boundaries.length = 0;
  }
}

const _splashOpts = { life: 0.6, size: [0.04, 0.1], color: [0.7, 0.85, 1], gravity: 9.81, drag: 0.6, alpha: 0.8 };

/**
 * Spawns splash sprites into a `SpriteLayer` (VfxSystem) for fast, under-dense (free-surface) particles.
 * Call after `fluid.measure()` or a step (uses `fluid.density`). Returns the number spawned.
 */
export function spawnFluidSplashes(fluid, layer, { minSpeed = 2, maxDensity = 0.8, maxPerCall = 16, life = 0.6, size = 0.08, color = null, rng = Math.random } = {}) {
  let spawned = 0;
  const n = fluid.count;
  if (n === 0) return 0;
  const start = Math.floor(rng() * n);
  _splashOpts.life = life;
  _splashOpts.size[0] = size * 0.5;
  _splashOpts.size[1] = size;
  if (color) { _splashOpts.color[0] = color[0]; _splashOpts.color[1] = color[1]; _splashOpts.color[2] = color[2]; }
  for (let k = 0; k < n && spawned < maxPerCall; k++) {
    const i = (start + k) % n;
    const vx = fluid.vel[i * 3], vy = fluid.vel[i * 3 + 1], vz = fluid.vel[i * 3 + 2];
    if (fluid.density[i] > maxDensity || vx * vx + vy * vy + vz * vz < minSpeed * minSpeed) continue;
    layer.spawn(fluid.pos[i * 3], fluid.pos[i * 3 + 1], fluid.pos[i * 3 + 2], vx * 0.6, vy * 0.6, vz * 0.6, _splashOpts);
    spawned++;
  }
  return spawned;
}
