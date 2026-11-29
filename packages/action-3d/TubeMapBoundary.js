// Tube Maps: O(1) closed-form SPH boundary density from the closest point, the signed distance and the local
// surface curvature expressed in tubular coordinates, plus the numerical-quadrature reference it replaces.
//
// Implements:
//   Daria Nogina, Silvia Sellán. "Tube Maps: Fast SPH Boundary Handling with Tubular Coordinates".
//   SIGGRAPH 2026 Conference Papers. DOI 10.1145/3799902.3811118
//   (boundary integral of Koschier & Bender, "Density Maps for Improved SPH Boundary Handling", SCA 2017,
//   DOI 10.1145/3099564.3099565, Eq. 8 of the Tube Maps paper, with the linear extension function gamma).
// The closed form (piecewise polynomial moments of the projected cubic spline kernel, Supplement C, and the
// curvature clamp: `tubeMapDensityAndDerivative`, `clampTubeCurvature` and the polynomial primitives) and the
// mesh curvature estimate (`computeMeshCurvatures`) are ports of the authors' reference implementation
// `TubeMapDensity.cpp` / `MeshCurvatureQuery.h` contributed to SPlisHSPlasH
// (github.com/InteractiveComputerGraphics/SPlisHSPlasH, PR #380), distributed under the following license:
//
//   The MIT License (MIT)
//
//   Copyright (c) 2016 Jan Bender
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.
//
// The analytic derivative w.r.t. the signed distance (used as the boundary density gradient) is derived here
// from the same polynomial primitives.
//
// Conventions (same as the reference code):
//   d  signed distance, positive on the fluid side;
//   H  "tube-map" mean curvature H = -(k1 + k2), negative for convex solids (solid sphere of radius R: -2/R,
//      spherical container of radius R holding fluid inside: +2/R);
//   K  Gaussian curvature k1 * k2;
//   h  support radius of the cubic spline kernel; gamma(s) = 1 - factor * s / h (zero for s > h / factor);
//   the stored boundary density is `normalization * integral` (0.8 as in the reference code), dimensionless,
//   i.e. a fraction of the rest density that is added to the fluid's normalized SPH density.
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";

/** Default gamma fall-off factor of the reference implementation (3D). */
export const TUBE_MAP_FACTOR = 5;
/** Normalization applied to the boundary integral by the reference implementation ("as in [KB17]"). */
export const TUBE_MAP_NORMALIZATION = 0.8;

// Projected cubic spline kernel (slice moment A0) and combined second moment (A2) as polynomials in q = |t|/h
// (ascending powers). Inner: 0 <= q <= 1/2, outer: 1/2 < q <= 1. Supplement Eqs. 33-38.
const P_SLICE_IN = [0.0875, 0, -0.5, 0, 1.5, -1.2];
const P_SLICE_OUT = [0.1, 0, -1.0, 2.0, -1.5, 0.4];
const B_SLICE_IN = [-31, 0, 196, 0, -560, 0, 1120, -768];
const B_SLICE_OUT = [-32, 0, 224, 0, -1120, 1792, -1120, 256];
const MAX_PRINCIPAL_CURVATURE = 2.0;
const MAX_SADDLE_CURVATURE = 0.25;

const _Pt = new Float64Array(6);
const _Bt = new Float64Array(8);
const _curv = { H: 0, K: 0 };

/** Exact integral over [t1, t2] of P(t) * (E0 + E1 t + E2 t^2 + E3 t^3), P of degree 5 (ascending). */
function integratePolyTimesCubic(P, E0, E1, E2, E3, t1, t2) {
  return primCubic(P, E0, E1, E2, E3, t2) - primCubic(P, E0, E1, E2, E3, t1);
}

function primCubic(P, E0, E1, E2, E3, t) {
  let res = 0;
  let p1 = t, p2 = t * t, p3 = p2 * t, p4 = p3 * t;
  for (let i = 0; i < 6; i++) {
    const pi = P[i];
    if (pi !== 0) res += pi * (E0 * p1 / (i + 1) + E1 * p2 / (i + 2) + E2 * p3 / (i + 3) + E3 * p4 / (i + 4));
    p1 = p2; p2 = p3; p3 = p4; p4 *= t;
  }
  return res;
}

/** Exact integral over [t1, t2] of B(t) * (g0 + g1 t), B of degree 7 (ascending). */
function integratePolyTimesLinear(B, g0, g1, t1, t2) {
  return primLinear(B, g0, g1, t2) - primLinear(B, g0, g1, t1);
}

function primLinear(B, g0, g1, t) {
  let res = 0;
  let p1 = t, p2 = t * t;
  for (let i = 0; i < 8; i++) {
    const bi = B[i];
    if (bi !== 0) res += bi * (g0 * p1 / (i + 1) + g1 * p2 / (i + 2));
    p1 = p2; p2 *= t;
  }
  return res;
}

/**
 * Clamps (H, K) to the range in which the tube-map expansion is valid: real principal curvatures
 * (K <= H^2/4), |k1|, |k2| <= 2/h and saddle curvature K >= -1/(4 h^2). Writes into `out` = { H, K }.
 */
export function clampTubeCurvature(h, H, K, out = _curv) {
  const kMax = MAX_PRINCIPAL_CURVATURE / h;
  if (K > 0.25 * H * H) K = 0.25 * H * H;
  const disc = Math.sqrt(Math.max(0.25 * H * H - K, 0));
  const k1 = 0.5 * H + disc;
  const k2 = 0.5 * H - disc;
  if (Math.abs(k1) > kMax || Math.abs(k2) > kMax) {
    const k1c = Math.max(-kMax, Math.min(kMax, k1));
    const k2c = Math.max(-kMax, Math.min(kMax, k2));
    H = k1c + k2c;
    K = k1c * k2c;
  }
  const KMin = -MAX_SADDLE_CURVATURE / (h * h);
  if (K < KMin) K = KMin;
  out.H = H;
  out.K = K;
  return out;
}

/**
 * Closed-form (unnormalized) tube-map boundary density and its derivative w.r.t. the signed distance d.
 * `order` 0 = planar, 1 = mean curvature only, 2 = mean + Gaussian curvature (paper's full method).
 * Writes `out.value` and `out.dDist` and returns `out.value`. O(1): four polynomial segments, no quadrature.
 */
export function tubeMapDensityAndDerivative(d, Hin, Kin, h, factor = TUBE_MAP_FACTOR, order = 2, out = { value: 0, dDist: 0 }) {
  const sGamma = h / factor;
  const tStart = -h;
  const tEnd = Math.min(h, sGamma - d);
  out.value = 0;
  out.dDist = 0;
  if (tEnd <= tStart) return 0;

  let H = order >= 1 ? Hin : 0;
  let K = order >= 2 ? Kin : 0;
  if (order >= 1) {
    clampTubeCurvature(h, H, K, _curv);
    H = _curv.H;
    K = order >= 2 ? _curv.K : 0;
  }

  // gamma(d + t) = g0 + g1 t
  const g0 = 1 - (factor * d) / h;
  const g1 = -factor / h;
  const dg0 = -factor / h;
  // A(s) = c0 + c1 s + c2 s^2, s = d + t
  const c0 = 1 + 0.5 * H * d;
  const c1 = -0.5 * H;
  const c2 = order >= 2 ? 2 * K + 0.5 * H * H : 0;
  const A0 = c0 + c1 * d + c2 * d * d;
  const A1 = c1 + 2 * c2 * d;
  const A2 = c2;
  // d/dd of the A coefficients (c0 depends on d as well): A0 = 1 + c2 d^2, A1 = c1 + 2 c2 d.
  const dA0 = 2 * c2 * d;
  const dA1 = 2 * c2;
  const E0 = g0 * A0;
  const E1 = g0 * A1 + g1 * A0;
  const E2 = g0 * A2 + g1 * A1;
  const E3 = g1 * A2;
  const dE0 = dg0 * A0 + g0 * dA0;
  const dE1 = g0 * dA1 + dg0 * A1 + g1 * dA0;
  const dE2 = dg0 * A2 + g1 * dA1;
  const bcoef = order >= 2 ? (3 / 64) * H * H - (1 / 16) * K : 0;
  const KA = 16 / h;
  const scaleB = h / 35;

  let total = 0;
  let dTotal = 0;
  for (let seg = 0; seg < 4; seg++) {
    const k0 = -h + seg * 0.5 * h;
    const a = Math.max(tStart, k0);
    const b = Math.min(tEnd, k0 + 0.5 * h);
    if (b <= a) continue;
    const mid = 0.5 * (a + b);
    const inner = Math.abs(mid) < 0.5 * h;
    const Pref = inner ? P_SLICE_IN : P_SLICE_OUT;
    const Bref = inner ? B_SLICE_IN : B_SLICE_OUT;
    const sign = mid < 0 ? -1 : 1;
    let hp = 1;
    for (let k = 0; k < 6; k++) {
      _Pt[k] = (KA * ((k & 1) ? sign : 1) * Pref[k]) / hp;
      hp *= h;
    }
    total += integratePolyTimesCubic(_Pt, E0, E1, E2, E3, a, b);
    dTotal += integratePolyTimesCubic(_Pt, dE0, dE1, dE2, 0, a, b);
    if (order >= 2 && bcoef !== 0) {
      hp = 1;
      for (let k = 0; k < 8; k++) {
        _Bt[k] = (scaleB * ((k & 1) ? sign : 1) * Bref[k]) / hp;
        hp *= h;
      }
      total += bcoef * integratePolyTimesLinear(_Bt, g0, g1, a, b);
      dTotal += bcoef * integratePolyTimesLinear(_Bt, dg0, 0, a, b);
    }
  }
  // The upper limit sGamma - d moves with d, but gamma vanishes there, so no boundary term.
  out.value = total;
  out.dDist = dTotal;
  return total;
}

const _tm = { value: 0, dDist: 0 };

/** Closed-form (unnormalized) tube-map boundary density (reference `TubeMapDensity::boundaryDensity`). */
export function tubeMapBoundaryDensity(d, H, K, h, factor = TUBE_MAP_FACTOR, order = 2) {
  return tubeMapDensityAndDerivative(d, H, K, h, factor, order, _tm);
}

// ---------------------------------------------------------------------------------------------------------
// Numerical-quadrature reference (Koschier & Bender 2017): rho_B(x) = norm * \int_{B_h(x)} gamma(Phi(x')) W(|x - x'|) dx'
// ---------------------------------------------------------------------------------------------------------

function gaussLegendre(n) {
  const x = new Float64Array(n);
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5));
    let pp = 0;
    for (let it = 0; it < 100; it++) {
      let p1 = 1, p2 = 0;
      for (let j = 1; j <= n; j++) {
        const p3 = p2;
        p2 = p1;
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j;
      }
      pp = (n * (z * p1 - p2)) / (z * z - 1);
      const z1 = z;
      z = z1 - p1 / pp;
      if (Math.abs(z - z1) < 1e-15) break;
    }
    x[i] = z;
    w[i] = 2 / ((1 - z * z) * pp * pp);
  }
  return { x, w };
}

/** Cubic spline kernel value (support radius h), as used by SPlisHSPlasH / IPBF / Tube Maps. */
export function cubicSplineW(r, h) {
  const q = r / h;
  const k = 8 / (Math.PI * h * h * h);
  if (q <= 0.5) return k * (6 * q * q * q - 6 * q * q + 1);
  if (q <= 1) {
    const a = 1 - q;
    return k * 2 * a * a * a;
  }
  return 0;
}

/**
 * High-resolution numerical quadrature of the boundary integral (the [KB17] density-map integral that Tube Maps
 * approximate in closed form). Nodes: Gauss-Legendre in radius (split at the kernel knot h/2) x spherical
 * Fibonacci directions. `sdf(x, y, z)` must return the signed distance (positive in the fluid).
 */
export class BoundaryDensityQuadrature {
  constructor({ supportRadius, radial = 24, directions = 2048, factor = TUBE_MAP_FACTOR, normalization = TUBE_MAP_NORMALIZATION, kind = "density" } = {}) {
    this.h = supportRadius;
    this.factor = factor;
    this.normalization = normalization;
    this.kind = kind; // "density": gamma*W [KB17]; "volume": gamma_VM [Bender et al. 2019]
    const gl = gaussLegendre(radial);
    const nr = radial * 2;
    this.radius = new Float64Array(nr);
    this.radialWeight = new Float64Array(nr);
    const half = 0.5 * supportRadius;
    for (let s = 0; s < 2; s++) {
      for (let i = 0; i < radial; i++) {
        const r = s * half + (gl.x[i] + 1) * 0.5 * half;
        const k = s * radial + i;
        this.radius[k] = r;
        const wr = kind === "volume" ? 1 : cubicSplineW(r, supportRadius);
        this.radialWeight[k] = gl.w[i] * 0.5 * half * r * r * wr;
      }
    }
    const n = directions;
    this.dirs = new Float64Array(n * 3);
    const ga = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (2 * (i + 0.5)) / n;
      const rr = Math.sqrt(Math.max(0, 1 - y * y));
      this.dirs[i * 3] = Math.cos(ga * i) * rr;
      this.dirs[i * 3 + 1] = y;
      this.dirs[i * 3 + 2] = Math.sin(ga * i) * rr;
    }
    this.dirWeight = (4 * Math.PI) / n;
    this.nodeCount = nr * n;
  }

  /** Evaluates the boundary integral at (x, y, z) for the signed distance function `sdf(x, y, z)`. */
  evaluate(sdf, x, y, z) {
    const { h, factor, radius, radialWeight, dirs } = this;
    const nd = dirs.length / 3;
    const volume = this.kind === "volume";
    const W0 = cubicSplineW(0, h);
    let sum = 0;
    for (let k = 0; k < radius.length; k++) {
      const r = radius[k];
      let shell = 0;
      for (let j = 0; j < nd; j++) {
        const phi = sdf(x + r * dirs[j * 3], y + r * dirs[j * 3 + 1], z + r * dirs[j * 3 + 2]);
        if (volume) {
          if (phi <= 0) shell += 1;
          else if (phi < h) shell += cubicSplineW(phi, h) / W0;
        } else if (phi <= h / factor) shell += 1 - (factor * phi) / h;
      }
      sum += radialWeight[k] * shell;
    }
    return (volume ? 1 : this.normalization) * sum * this.dirWeight;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Geometry: analytic primitives and triangle meshes (closest point, signed distance, curvature)
// ---------------------------------------------------------------------------------------------------------

const _v = new THREE.Vector3();
const _cp = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
const _bary = new THREE.Vector3();
const _ta = new THREE.Vector3();
const _tb = new THREE.Vector3();
const _tc = new THREE.Vector3();

function weldPositions(geometry, matrix = null) {
  const pos = geometry.attributes.position;
  const index = geometry.index;
  const triCount = index ? index.count / 3 : pos.count / 3;
  let box = new THREE.Box3();
  const tmp = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    tmp.fromBufferAttribute(pos, i);
    if (matrix) tmp.applyMatrix4(matrix);
    box.expandByPoint(tmp);
  }
  const tol = Math.max(1e-9, box.getSize(tmp).length() * 1e-6);
  const map = new Map();
  const remap = new Int32Array(pos.count);
  const verts = [];
  for (let i = 0; i < pos.count; i++) {
    tmp.fromBufferAttribute(pos, i);
    if (matrix) tmp.applyMatrix4(matrix);
    const key = `${Math.round(tmp.x / tol)},${Math.round(tmp.y / tol)},${Math.round(tmp.z / tol)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = verts.length / 3;
      map.set(key, id);
      verts.push(tmp.x, tmp.y, tmp.z);
    }
    remap[i] = id;
  }
  const faces = [];
  for (let f = 0; f < triCount; f++) {
    const a = remap[index ? index.getX(f * 3) : f * 3];
    const b = remap[index ? index.getX(f * 3 + 1) : f * 3 + 1];
    const c = remap[index ? index.getX(f * 3 + 2) : f * 3 + 2];
    if (a !== b && b !== c && a !== c) faces.push(a, b, c);
  }
  box = null;
  return { positions: new Float64Array(verts), faces: new Uint32Array(faces) };
}

/**
 * Per-vertex curvature of a (welded) triangle mesh as in the reference `MeshCurvatureQuery`:
 * mean curvature H = -(k1 + k2) from the cotangent Laplacian projected on the outward angle-weighted vertex normal
 * (normalized by the mixed Voronoi area), Gaussian curvature K from the angle defect. Closed meshes oriented
 * inwards are flipped. Returns `{ H, K, normals }` (Float64Array per vertex).
 */
export function computeMeshCurvatures(positions, faces) {
  const nv = positions.length / 3;
  const nf = faces.length / 3;
  const lap = new Float64Array(nv * 3);
  const area = new Float64Array(nv);
  const angleSum = new Float64Array(nv);
  const normals = new Float64Array(nv * 3);
  const edgeCount = new Map();
  const P = (i, o) => positions[i * 3 + o];
  let signedVolume = 0;
  for (let f = 0; f < nf; f++) {
    const ids = [faces[f * 3], faces[f * 3 + 1], faces[f * 3 + 2]];
    const [a, b, c] = ids;
    signedVolume += (P(a, 0) * (P(b, 1) * P(c, 2) - P(b, 2) * P(c, 1)) - P(a, 1) * (P(b, 0) * P(c, 2) - P(b, 2) * P(c, 0)) + P(a, 2) * (P(b, 0) * P(c, 1) - P(b, 1) * P(c, 0))) / 6;
    for (let e = 0; e < 3; e++) {
      const u = ids[e], w = ids[(e + 1) % 3];
      const key = u < w ? `${u}_${w}` : `${w}_${u}`;
      edgeCount.set(key, (edgeCount.get(key) || 0) + 1);
    }
    // face normal (unnormalized: 2*area)
    const e1x = P(b, 0) - P(a, 0), e1y = P(b, 1) - P(a, 1), e1z = P(b, 2) - P(a, 2);
    const e2x = P(c, 0) - P(a, 0), e2y = P(c, 1) - P(a, 1), e2z = P(c, 2) - P(a, 2);
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const dbl = Math.hypot(nx, ny, nz);
    if (dbl < 1e-20) continue;
    nx /= dbl; ny /= dbl; nz /= dbl;
    const triArea = 0.5 * dbl;
    const ang = new Float64Array(3);
    const cot = new Float64Array(3);
    for (let k = 0; k < 3; k++) {
      const i = ids[k], j = ids[(k + 1) % 3], l = ids[(k + 2) % 3];
      const ax = P(j, 0) - P(i, 0), ay = P(j, 1) - P(i, 1), az = P(j, 2) - P(i, 2);
      const bx = P(l, 0) - P(i, 0), by = P(l, 1) - P(i, 1), bz = P(l, 2) - P(i, 2);
      const dot = ax * bx + ay * by + az * bz;
      const cr = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
      ang[k] = Math.atan2(cr, dot);
      cot[k] = dot / Math.max(cr, 1e-20);
    }
    for (let k = 0; k < 3; k++) {
      const i = ids[k];
      angleSum[i] += ang[k];
      normals[i * 3] += ang[k] * nx;
      normals[i * 3 + 1] += ang[k] * ny;
      normals[i * 3 + 2] += ang[k] * nz;
      // cotangent Laplacian: edge (j, l) opposite corner k gets weight cot[k] / 2
      const j = ids[(k + 1) % 3], l = ids[(k + 2) % 3];
      const wgt = 0.5 * cot[k];
      for (let o = 0; o < 3; o++) {
        const dlj = P(l, o) - P(j, o);
        lap[j * 3 + o] += wgt * dlj;
        lap[l * 3 + o] -= wgt * dlj;
      }
    }
    // mixed Voronoi area (Meyer et al. 2003)
    const obtuse = ang[0] > Math.PI / 2 ? 0 : ang[1] > Math.PI / 2 ? 1 : ang[2] > Math.PI / 2 ? 2 : -1;
    for (let k = 0; k < 3; k++) {
      const i = ids[k];
      if (obtuse < 0) {
        const j = ids[(k + 1) % 3], l = ids[(k + 2) % 3];
        const dij = (P(j, 0) - P(i, 0)) ** 2 + (P(j, 1) - P(i, 1)) ** 2 + (P(j, 2) - P(i, 2)) ** 2;
        const dil = (P(l, 0) - P(i, 0)) ** 2 + (P(l, 1) - P(i, 1)) ** 2 + (P(l, 2) - P(i, 2)) ** 2;
        area[i] += (dij * cot[(k + 2) % 3] + dil * cot[(k + 1) % 3]) / 8;
      } else area[i] += obtuse === k ? triArea / 2 : triArea / 4;
    }
  }
  const boundary = new Uint8Array(nv);
  for (const [key, count] of edgeCount) {
    if (count === 1) {
      const [u, w] = key.split("_");
      boundary[+u] = 1;
      boundary[+w] = 1;
    }
  }
  const closed = edgeCount.size > 0 && ![...edgeCount.values()].some((c) => c === 1);
  const flip = closed && signedVolume < 0 ? -1 : 1;
  const H = new Float64Array(nv);
  const K = new Float64Array(nv);
  for (let i = 0; i < nv; i++) {
    let nx = normals[i * 3] * flip, ny = normals[i * 3 + 1] * flip, nz = normals[i * 3 + 2] * flip;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    normals[i * 3] = nx; normals[i * 3 + 1] = ny; normals[i * 3 + 2] = nz;
    const A = Math.max(area[i], 1e-16);
    // M^-1 L V = -(k1 + k2) n_out  =>  H_tube = -(k1 + k2) = (M^-1 L V) . n_out
    const h = (lap[i * 3] * nx + lap[i * 3 + 1] * ny + lap[i * 3 + 2] * nz) / A;
    const k = ((boundary[i] ? Math.PI : 2 * Math.PI) - angleSum[i]) / A;
    H[i] = Number.isFinite(h) ? h : 0;
    K[i] = Number.isFinite(k) ? k : 0;
  }
  return { H, K, normals, closed };
}

/**
 * Procedural open container mesh (spherical bottom of radius `radius`, straight wall up to `height`), faces
 * oriented toward the inside so it can be used directly as `TubeMapShape.mesh(geometry)` (fluid side = inside).
 * Rim centre is at the origin's x/z, bottom at y = 0.
 */
export function createBowlGeometry({ radius = 0.5, height = 0.7, segments = 64, rings = 24 } = {}) {
  const positions = [];
  const indices = [];
  const wallRings = Math.max(2, Math.round(rings * 0.5));
  const profile = [];
  for (let i = 0; i <= rings; i++) {
    const phi = (Math.PI / 2) * (i / rings); // 0 = bottom, pi/2 = equator
    profile.push([radius * Math.sin(phi), radius * (1 - Math.cos(phi))]);
  }
  for (let i = 1; i <= wallRings; i++) profile.push([radius, radius + ((height - radius) * i) / wallRings]);
  for (let p = 0; p < profile.length; p++) {
    for (let s = 0; s < segments; s++) {
      const a = (2 * Math.PI * s) / segments;
      positions.push(profile[p][0] * Math.cos(a), profile[p][1], profile[p][0] * Math.sin(a));
    }
  }
  for (let p = 0; p < profile.length - 1; p++) {
    for (let s = 0; s < segments; s++) {
      const s1 = (s + 1) % segments;
      const a = p * segments + s, b = p * segments + s1, c = (p + 1) * segments + s, d = (p + 1) * segments + s1;
      // inward-facing winding
      indices.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

/** Shape type ids. */
const PLANE = 0, SPHERE = 1, CYLINDER = 2, MESH = 3;

/**
 * Boundary geometry with closest-point / signed-distance / curvature queries (analytic plane, sphere, infinite
 * cylinder; triangle meshes through three-mesh-bvh `closestPointToPoint` + per-vertex discrete curvature).
 * `inside: true` means the fluid is inside the sphere/cylinder/closed mesh (a container).
 */
export class TubeMapShape {
  constructor(type, params) {
    this.type = type;
    this.params = params;
    this.sign = params.inside ? -1 : 1;
  }

  static plane(point, normal) {
    const n = new THREE.Vector3().copy(normal).normalize();
    return new TubeMapShape(PLANE, { point: new THREE.Vector3().copy(point), normal: n });
  }

  static sphere(center, radius, { inside = false } = {}) {
    return new TubeMapShape(SPHERE, { center: new THREE.Vector3().copy(center), radius, inside });
  }

  static cylinder(point, axis, radius, { inside = false } = {}) {
    return new TubeMapShape(CYLINDER, { point: new THREE.Vector3().copy(point), axis: new THREE.Vector3().copy(axis).normalize(), radius, inside });
  }

  /**
   * Triangle-mesh shape. `source`: BufferGeometry, Mesh (world matrix applied) or a `CollisionWorld`
   * (uses `.geometry`). Vertices are welded; per-vertex curvature is precomputed once. Closed meshes may be
   * wound either way (`inside` selects the fluid side); open meshes must face the fluid (see `createBowlGeometry`).
   */
  static mesh(source, { inside = false, maxDistance = Infinity } = {}) {
    let geometry = source;
    let matrix = null;
    if (source?.isMesh) {
      source.updateWorldMatrix(true, false);
      geometry = source.geometry;
      matrix = source.matrixWorld;
    } else if (!source?.isBufferGeometry && source?.geometry?.isBufferGeometry) {
      geometry = source.geometry;
    }
    const { positions, faces } = weldPositions(geometry, matrix);
    const curv = computeMeshCurvatures(positions, faces);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(faces), 1));
    const bvh = new MeshBVH(g, { targetLeafSize: 8 });
    return new TubeMapShape(MESH, { positions, geometry: g, bvh, H: curv.H, K: curv.K, normals: curv.normals, inside, maxDistance });
  }

  /**
   * Closest-point query. Writes `out.dist` (signed, + on fluid side), `out.nx/ny/nz` (unit normal pointing into
   * the fluid), `out.H`, `out.K` (tube-map convention, w.r.t. the fluid side) and `out.cx/cy/cz` (closest point).
   * Returns false when a mesh has no triangle within `maxDistance` (the shape's own limit or the optional argument).
   */
  query(x, y, z, out, maxDistance = Infinity) {
    const p = this.params;
    const sg = this.sign;
    switch (this.type) {
      case PLANE: {
        const n = p.normal;
        const d = (x - p.point.x) * n.x + (y - p.point.y) * n.y + (z - p.point.z) * n.z;
        out.dist = d;
        out.nx = n.x; out.ny = n.y; out.nz = n.z;
        out.cx = x - d * n.x; out.cy = y - d * n.y; out.cz = z - d * n.z;
        out.H = 0; out.K = 0;
        return true;
      }
      case SPHERE: {
        const dx = x - p.center.x, dy = y - p.center.y, dz = z - p.center.z;
        const r = Math.hypot(dx, dy, dz);
        const inv = r > 1e-12 ? 1 / r : 0;
        const ux = r > 1e-12 ? dx * inv : 0, uy = r > 1e-12 ? dy * inv : 1, uz = r > 1e-12 ? dz * inv : 0;
        out.dist = sg * (r - p.radius);
        out.nx = sg * ux; out.ny = sg * uy; out.nz = sg * uz;
        out.cx = p.center.x + ux * p.radius; out.cy = p.center.y + uy * p.radius; out.cz = p.center.z + uz * p.radius;
        out.H = (sg * -2) / p.radius;
        out.K = 1 / (p.radius * p.radius);
        return true;
      }
      case CYLINDER: {
        const a = p.axis;
        const dx = x - p.point.x, dy = y - p.point.y, dz = z - p.point.z;
        const t = dx * a.x + dy * a.y + dz * a.z;
        const rx = dx - t * a.x, ry = dy - t * a.y, rz = dz - t * a.z;
        const r = Math.hypot(rx, ry, rz);
        let ux = 1, uy = 0, uz = 0;
        if (r > 1e-12) { ux = rx / r; uy = ry / r; uz = rz / r; }
        out.dist = sg * (r - p.radius);
        out.nx = sg * ux; out.ny = sg * uy; out.nz = sg * uz;
        out.cx = p.point.x + t * a.x + ux * p.radius; out.cy = p.point.y + t * a.y + uy * p.radius; out.cz = p.point.z + t * a.z + uz * p.radius;
        out.H = (sg * -1) / p.radius;
        out.K = 0;
        return true;
      }
      default: {
        _v.set(x, y, z);
        const hit = p.bvh.closestPointToPoint(_v, _cp, 0, Math.min(p.maxDistance, maxDistance));
        if (!hit) return false;
        const idx = p.geometry.index.array;
        const f = _cp.faceIndex;
        const ia = idx[f * 3], ib = idx[f * 3 + 1], ic = idx[f * 3 + 2];
        const P = p.positions;
        _ta.set(P[ia * 3], P[ia * 3 + 1], P[ia * 3 + 2]);
        _tb.set(P[ib * 3], P[ib * 3 + 1], P[ib * 3 + 2]);
        _tc.set(P[ic * 3], P[ic * 3 + 1], P[ic * 3 + 2]);
        if (THREE.Triangle.getBarycoord(_cp.point, _ta, _tb, _tc, _bary) === null) _bary.set(1 / 3, 1 / 3, 1 / 3);
        const w0 = _bary.x, w1 = _bary.y, w2 = _bary.z;
        const N = p.normals;
        let nx = w0 * N[ia * 3] + w1 * N[ib * 3] + w2 * N[ic * 3];
        let ny = w0 * N[ia * 3 + 1] + w1 * N[ib * 3 + 1] + w2 * N[ic * 3 + 1];
        let nz = w0 * N[ia * 3 + 2] + w1 * N[ib * 3 + 2] + w2 * N[ic * 3 + 2];
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        const qx = x - _cp.point.x, qy = y - _cp.point.y, qz = z - _cp.point.z;
        const dist = _cp.distance;
        const outside = qx * nx + qy * ny + qz * nz >= 0 ? 1 : -1;
        const s = outside * sg;
        out.dist = s * dist;
        if (dist > 1e-9 * (1 + Math.abs(x) + Math.abs(y) + Math.abs(z))) {
          out.nx = (s * qx) / dist; out.ny = (s * qy) / dist; out.nz = (s * qz) / dist;
        } else {
          out.nx = sg * nx; out.ny = sg * ny; out.nz = sg * nz;
        }
        out.cx = _cp.point.x; out.cy = _cp.point.y; out.cz = _cp.point.z;
        out.H = sg * (w0 * p.H[ia] + w1 * p.H[ib] + w2 * p.H[ic]);
        out.K = w0 * p.K[ia] + w1 * p.K[ib] + w2 * p.K[ic];
        return true;
      }
    }
  }

  /** Exact signed distance (positive on the fluid side). Allocation-free; meshes use the BVH. */
  signedDistance(x, y, z) {
    return this.query(x, y, z, _q) ? _q.dist : Infinity;
  }
}

const _q = { dist: 0, nx: 0, ny: 1, nz: 0, cx: 0, cy: 0, cz: 0, H: 0, K: 0 };
const FRAME = 9; // x0 y0 z0 dist0 nx ny nz H K

/**
 * Per-step cache of closest-point frames (signed distance, normal, curvature) for `count` particles and a list of
 * shapes. Inside a time step the solver moves particles by a fraction of the kernel radius, so the signed
 * distance is updated from the cached frame as d = d0 + (x - x0) . n instead of re-running the (mesh) closest
 * point query every iteration. Frames beyond `maxDistance` are marked invalid.
 */
export class ClosestPointCache {
  constructor(shapes) {
    this.shapes = shapes;
    this.frames = null;
    this.valid = null;
    this.capacity = 0;
    this.count = 0;
  }

  /** Refreshes all frames from positions `pos` (xyz-interleaved, `count` particles). */
  begin(pos, count, maxDistance = Infinity) {
    const ns = this.shapes.length;
    if (count > this.capacity) {
      this.capacity = count;
      this.frames = new Float64Array(ns * count * FRAME);
      this.valid = new Uint8Array(ns * count);
    }
    this.count = count;
    const F = this.frames, V = this.valid;
    for (let s = 0; s < ns; s++) {
      const shape = this.shapes[s];
      for (let i = 0; i < count; i++) {
        const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
        const k = s * count + i;
        if (!shape.query(x, y, z, _q, maxDistance)) { V[k] = 0; continue; }
        V[k] = 1;
        const o = k * FRAME;
        F[o] = x; F[o + 1] = y; F[o + 2] = z; F[o + 3] = _q.dist;
        F[o + 4] = _q.nx; F[o + 5] = _q.ny; F[o + 6] = _q.nz; F[o + 7] = _q.H; F[o + 8] = _q.K;
      }
    }
  }

  /** Linearized frame lookup for shape `s`, particle `i` at (x, y, z); writes `out` like `TubeMapShape.query`. */
  lookup(s, i, x, y, z, out) {
    const k = s * this.count + i;
    if (!this.valid[k]) return false;
    const F = this.frames, o = k * FRAME;
    out.nx = F[o + 4]; out.ny = F[o + 5]; out.nz = F[o + 6];
    out.dist = F[o + 3] + (x - F[o]) * out.nx + (y - F[o + 1]) * out.ny + (z - F[o + 2]) * out.nz;
    out.H = F[o + 7]; out.K = F[o + 8];
    out.cx = x - out.dist * out.nx; out.cy = y - out.dist * out.ny; out.cz = z - out.dist * out.nz;
    return true;
  }
}

/**
 * SPH boundary that evaluates the Tube Maps closed form at runtime: one closest-point query per shape plus a
 * constant-time polynomial. Implements the `ParticleFluid` boundary interface `evaluate(x, y, z, out)`:
 * `out.rho` (dimensionless boundary density), `out.gx/gy/gz` (its gradient), `out.dist`, `out.nx/ny/nz`
 * (closest shape, normal into the fluid). Multiple shapes are summed (one boundary model per shape).
 * `beginStep(pos, count)` + `evaluateCached(i, ...)` / `queryCached(i, ...)` amortize the closest-point search
 * over a solver step (see `ClosestPointCache`).
 */
export class TubeMapBoundary {
  constructor({ supportRadius, order = 2, factor = TUBE_MAP_FACTOR, normalization = TUBE_MAP_NORMALIZATION, shapes = [], cacheMargin = 2 } = {}) {
    this.h = supportRadius;
    this.order = order;
    this.factor = factor;
    this.normalization = normalization;
    this.shapes = [...shapes];
    this.cacheMargin = cacheMargin; // in kernel radii: particles farther than (1 + 1/factor + margin) h get no frame
    this.cache = new ClosestPointCache(this.shapes);
    this.evaluations = 0;
  }

  /** Adds a shape (see `TubeMapShape`) and returns this. */
  add(shape) {
    this.shapes.push(shape);
    return this;
  }

  /** Signed distance / normal / curvature of the closest shape (writes `out`, returns false if none). */
  query(x, y, z, out) {
    let found = false;
    let best = Infinity;
    for (let s = 0; s < this.shapes.length; s++) {
      if (!this.shapes[s].query(x, y, z, _q)) continue;
      if (_q.dist < best) {
        best = _q.dist;
        found = true;
        out.dist = _q.dist; out.nx = _q.nx; out.ny = _q.ny; out.nz = _q.nz;
        out.cx = _q.cx; out.cy = _q.cy; out.cz = _q.cz; out.H = _q.H; out.K = _q.K;
      }
    }
    return found;
  }

  /** Union signed distance of all shapes (positive in the fluid). */
  signedDistance(x, y, z) {
    let best = Infinity;
    for (let s = 0; s < this.shapes.length; s++) {
      const d = this.shapes[s].signedDistance(x, y, z);
      if (d < best) best = d;
    }
    return best;
  }

  _accumulate(q, out) {
    if (q.dist < out.dist) {
      out.dist = q.dist; out.nx = q.nx; out.ny = q.ny; out.nz = q.nz;
    }
    if (q.dist > (1 + 1 / this.factor) * this.h) return false;
    tubeMapDensityAndDerivative(q.dist, q.H, q.K, this.h, this.factor, this.order, _tm);
    const c = this.normalization;
    out.rho += c * _tm.value;
    const g = c * _tm.dDist;
    out.gx += g * q.nx; out.gy += g * q.ny; out.gz += g * q.nz;
    return true;
  }

  /** Boundary density + gradient at (x, y, z) via the O(1) tube-map formula. */
  evaluate(x, y, z, out) {
    out.rho = 0; out.gx = 0; out.gy = 0; out.gz = 0;
    out.dist = Infinity; out.nx = 0; out.ny = 1; out.nz = 0;
    let any = false;
    for (let s = 0; s < this.shapes.length; s++) {
      if (this.shapes[s].query(x, y, z, _q) && this._accumulate(_q, out)) any = true;
    }
    this.evaluations++;
    return any;
  }

  /** Caches closest-point frames for `count` particles at `pos` (call once per solver step). */
  beginStep(pos, count) {
    this.cache.begin(pos, count, (1 + 1 / this.factor + this.cacheMargin) * this.h);
  }

  /** `evaluate` using the frame cached by `beginStep` for particle `i`. */
  evaluateCached(i, x, y, z, out) {
    out.rho = 0; out.gx = 0; out.gy = 0; out.gz = 0;
    out.dist = Infinity; out.nx = 0; out.ny = 1; out.nz = 0;
    let any = false;
    for (let s = 0; s < this.shapes.length; s++) {
      if (this.cache.lookup(s, i, x, y, z, _q) && this._accumulate(_q, out)) any = true;
    }
    this.evaluations++;
    return any;
  }

  /** `query` using the frames cached by `beginStep` for particle `i`. */
  queryCached(i, x, y, z, out) {
    let found = false;
    let best = Infinity;
    for (let s = 0; s < this.shapes.length; s++) {
      if (!this.cache.lookup(s, i, x, y, z, _q)) continue;
      if (_q.dist < best) {
        best = _q.dist;
        found = true;
        out.dist = _q.dist; out.nx = _q.nx; out.ny = _q.ny; out.nz = _q.nz;
        out.cx = _q.cx; out.cy = _q.cy; out.cz = _q.cz; out.H = _q.H; out.K = _q.K;
      }
    }
    return found;
  }

  /**
   * Reference value of the same boundary integral by numerical quadrature (`BoundaryDensityQuadrature`),
   * summed over shapes with each shape's exact signed distance.
   */
  referenceDensity(x, y, z, quadrature) {
    let sum = 0;
    for (let s = 0; s < this.shapes.length; s++) {
      const shape = this.shapes[s];
      if (shape.signedDistance(x, y, z) > (1 + 1 / this.factor) * this.h) continue;
      sum += quadrature.evaluate((px, py, pz) => shape.signedDistance(px, py, pz), x, y, z);
    }
    return sum;
  }

  /** Releases mesh BVH geometry. */
  dispose() {
    for (const s of this.shapes) s.params.geometry?.dispose?.();
    this.shapes.length = 0;
  }
}

/**
 * Baked tube map for static solids, as generated by the reference `initTubeMap`: the closed-form boundary
 * density (and its gradient) plus the signed distance are sampled once on a regular grid and looked up with
 * trilinear interpolation at runtime (no closest-point search per particle). Implements the `ParticleFluid`
 * boundary interface (`evaluate`, `query`). Nodes farther than the kernel cutoff store zero density.
 */
export class TubeMapGrid {
  constructor(boundary, { min, max, cellSize = boundary.h / 4 } = {}) {
    this.boundary = boundary;
    this.h = boundary.h;
    this.cell = cellSize;
    this.min = new THREE.Vector3().copy(min);
    this.nx = Math.ceil((max.x - min.x) / cellSize) + 2;
    this.ny = Math.ceil((max.y - min.y) / cellSize) + 2;
    this.nz = Math.ceil((max.z - min.z) / cellSize) + 2;
    const total = this.nx * this.ny * this.nz;
    this.phi = new Float32Array(total);
    this.rho = new Float32Array(total);
    this.grad = new Float32Array(total * 3);
    const out = { rho: 0, gx: 0, gy: 0, gz: 0, dist: 0, nx: 0, ny: 0, nz: 0 };
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    for (let k = 0; k < this.nz; k++) {
      for (let j = 0; j < this.ny; j++) {
        for (let i = 0; i < this.nx; i++) {
          const id = (k * this.ny + j) * this.nx + i;
          boundary.evaluate(min.x + i * cellSize, min.y + j * cellSize, min.z + k * cellSize, out);
          this.phi[id] = Number.isFinite(out.dist) ? out.dist : 1e3;
          this.rho[id] = out.rho;
          this.grad[id * 3] = out.gx; this.grad[id * 3 + 1] = out.gy; this.grad[id * 3 + 2] = out.gz;
        }
      }
    }
    this.bakeMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    this.nodeCount = total;
    this.evaluations = 0;
  }

  _locate(x, y, z) {
    const c = this.cell;
    const fx = (x - this.min.x) / c, fy = (y - this.min.y) / c, fz = (z - this.min.z) / c;
    if (!(fx >= 0 && fy >= 0 && fz >= 0 && fx < this.nx - 1 && fy < this.ny - 1 && fz < this.nz - 1)) return -1;
    const i = fx | 0, j = fy | 0, k = fz | 0;
    _w.fx = fx - i; _w.fy = fy - j; _w.fz = fz - k;
    return (k * this.ny + j) * this.nx + i;
  }

  _tri(a, node, stride = 1, offset = 0) {
    const { fx, fy, fz } = _w;
    const NX = this.nx, NXY = this.nx * this.ny;
    const ux = 1 - fx, uy = 1 - fy, uz = 1 - fz;
    const o = node * stride + offset;
    return uz * (uy * (ux * a[o] + fx * a[o + stride]) + fy * (ux * a[o + NX * stride] + fx * a[o + (NX + 1) * stride])) +
      fz * (uy * (ux * a[o + NXY * stride] + fx * a[o + (NXY + 1) * stride]) + fy * (ux * a[o + (NXY + NX) * stride] + fx * a[o + (NXY + NX + 1) * stride]));
  }

  /** Signed distance + normal (finite differences of the distance grid). */
  query(x, y, z, out) {
    const b = this._locate(x, y, z);
    if (b < 0) return false;
    const P = this.phi, NX = this.nx, NXY = this.nx * this.ny;
    const { fx, fy, fz } = _w;
    const ux = 1 - fx, uy = 1 - fy, uz = 1 - fz;
    out.dist = this._tri(P, b);
    let gx = uz * (uy * (P[b + 1] - P[b]) + fy * (P[b + NX + 1] - P[b + NX])) + fz * (uy * (P[b + NXY + 1] - P[b + NXY]) + fy * (P[b + NXY + NX + 1] - P[b + NXY + NX]));
    let gy = uz * (ux * (P[b + NX] - P[b]) + fx * (P[b + NX + 1] - P[b + 1])) + fz * (ux * (P[b + NXY + NX] - P[b + NXY]) + fx * (P[b + NXY + NX + 1] - P[b + NXY + 1]));
    let gz = uy * (ux * (P[b + NXY] - P[b]) + fx * (P[b + NXY + 1] - P[b + 1])) + fy * (ux * (P[b + NXY + NX] - P[b + NX]) + fx * (P[b + NXY + NX + 1] - P[b + NX + 1]));
    const l = Math.hypot(gx, gy, gz) || 1;
    out.nx = gx / l; out.ny = gy / l; out.nz = gz / l;
    out.cx = x - out.dist * out.nx; out.cy = y - out.dist * out.ny; out.cz = z - out.dist * out.nz;
    out.H = 0; out.K = 0;
    return true;
  }

  /** Trilinear boundary density + gradient lookup. */
  evaluate(x, y, z, out) {
    this.evaluations++;
    if (!this.query(x, y, z, out)) {
      out.rho = 0; out.gx = 0; out.gy = 0; out.gz = 0; out.dist = Infinity; out.nx = 0; out.ny = 1; out.nz = 0;
      return false;
    }
    const b = this._locate(x, y, z);
    out.rho = this._tri(this.rho, b);
    out.gx = this._tri(this.grad, b, 3, 0);
    out.gy = this._tri(this.grad, b, 3, 1);
    out.gz = this._tri(this.grad, b, 3, 2);
    return out.rho > 0;
  }

  dispose() {}
}

const _w = { fx: 0, fy: 0, fz: 0 };
