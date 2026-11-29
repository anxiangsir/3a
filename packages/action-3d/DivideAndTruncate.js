// Divide and Truncate (DAT): penetration- and inversion-free displacement truncation, usable as a post-step on
// any iterative solver (VBD, PBD, rotation-driven bone chains). Implements
//   Anka H. Chen, Jerry Hsu, Youssef Ayman, Miles Macklin, "Divide and Truncate: A Penetration and Inversion
//   Free Framework for Coupled Multi-physics Systems", SIGGRAPH 2026, https://doi.org/10.1145/3799902.3811143
//   (arXiv 2604.15513).
// Divide: every contact pair (point–point, vertex–triangle, edge–edge, vertex–collider, tet vertex–opposite face)
// splits space into mutually exclusive regions. Truncate: each vertex displacement is scaled (Eq. 16) so it stays
// inside its region. Two divisions are provided:
// - Isotropic-DAT (Sec. 3.2, Wu et al. 2020 / OGC): each primitive may move at most half its closest distance.
// - Planar-DAT (Sec. 3.3): a half-space per pair, placed by the normal components of both displacements
//   (Eq. 9–12), so tangential and separating motion is never truncated.
// Kinematic colliders (planes, spheres, capsules, static triangle meshes via three-mesh-bvh) cannot be truncated:
// they receive exactly their own support-function advance along the pair normal (an exact bound for convex
// primitives under linear endpoint motion) and the vertex gets the rest of the gap (Sec. 3.7 analog for
// non-truncatable animation). Rotational DoFs use the sampled + bisected curved-trajectory test of Alg. 1 with a
// sagitta bound in place of interval arithmetic (`safeRotationFraction`).
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";

const _p = new THREE.Vector3();
const _t = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
const _cp = new Float64Array(6); // closest-point scratch: [cAx, cAy, cAz, cBx, cBy, cBz]
const INF = Number.POSITIVE_INFINITY;

export const DAT_PLANAR = "planar";
export const DAT_ISOTROPIC = "isotropic";

// ---------------------------------------------------------------------------------------------------------------
// Kinematic colliders. Each keeps a `base` pose (consistent with the solver's base positions) and a `cur` pose
// (where the animation puts it at the end of the step). `support(nx, ny, nz, cur)` is max over the inflated shape
// of n·x; `closest(x, y, z, out)` writes the base-pose closest point and returns the signed gap.
// ---------------------------------------------------------------------------------------------------------------

/** Infinite plane collider; free space is `normal · x >= offset`. The offset may be animated (`setOffset`). */
export class DatPlane {
  constructor({ normal = [0, 1, 0], offset = 0 } = {}) {
    const l = Math.hypot(normal[0], normal[1], normal[2]) || 1;
    this.kind = "plane";
    this.nx = normal[0] / l;
    this.ny = normal[1] / l;
    this.nz = normal[2] / l;
    this.offset = offset;
    this.baseOffset = offset;
  }

  setOffset(offset) {
    this.offset = offset;
    return this;
  }

  _commit() {
    this.baseOffset = this.offset;
  }

  _emitPlanes(dat, v, x, y, z) {
    // The solid occupies n·x <= offset; its support along the plane normal is the offset itself.
    dat._addColliderPlane(v, this, this.nx, this.ny, this.nz, this.baseOffset);
  }

  support(nx, ny, nz) {
    return nx * this.nx + ny * this.ny + nz * this.nz > 0.999999 ? this.offset : INF;
  }

  /** Signed distance of a point from the (current) plane surface. */
  distance(x, y, z) {
    return x * this.nx + y * this.ny + z * this.nz - this.offset;
  }

  /** Signed distance from the current surface; writes the outward normal into `out[0..2]`. */
  distanceNormal(x, y, z, out) {
    out[0] = this.nx; out[1] = this.ny; out[2] = this.nz;
    return this.distance(x, y, z);
  }
}

/** Sphere collider (`set(x, y, z, r)` moves it kinematically). */
export class DatSphere {
  constructor({ center = [0, 0, 0], radius = 0.5 } = {}) {
    this.kind = "sphere";
    this.cx = center[0]; this.cy = center[1]; this.cz = center[2]; this.r = radius;
    this.bx = this.cx; this.by = this.cy; this.bz = this.cz; this.br = radius;
  }

  set(x, y, z, r = this.r) {
    this.cx = x; this.cy = y; this.cz = z; this.r = r;
    return this;
  }

  _commit() {
    this.bx = this.cx; this.by = this.cy; this.bz = this.cz; this.br = this.r;
  }

  _emitPlanes(dat, v, x, y, z) {
    let dx = x - this.bx, dy = y - this.by, dz = z - this.bz;
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-12) { dx = 0; dy = 1; dz = 0; } else { dx /= l; dy /= l; dz /= l; }
    dat._addColliderPlane(v, this, dx, dy, dz, dx * this.bx + dy * this.by + dz * this.bz + this.br);
  }

  support(nx, ny, nz) {
    return nx * this.cx + ny * this.cy + nz * this.cz + this.r;
  }

  distance(x, y, z) {
    return Math.hypot(x - this.cx, y - this.cy, z - this.cz) - this.r;
  }

  distanceNormal(x, y, z, out) {
    const dx = x - this.cx, dy = y - this.cy, dz = z - this.cz;
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-12) { out[0] = 0; out[1] = 1; out[2] = 0; } else { out[0] = dx / l; out[1] = dy / l; out[2] = dz / l; }
    return l - this.r;
  }
}

/** Capsule collider (segment a–b inflated by `radius`), e.g. a body limb; `set(...)` moves it kinematically. */
export class DatCapsule {
  constructor({ a = [0, 0, 0], b = [0, 1, 0], radius = 0.1 } = {}) {
    this.kind = "capsule";
    this.ax = a[0]; this.ay = a[1]; this.az = a[2];
    this.bx = b[0]; this.by = b[1]; this.bz = b[2];
    this.r = radius;
    this.pax = this.ax; this.pay = this.ay; this.paz = this.az;
    this.pbx = this.bx; this.pby = this.by; this.pbz = this.bz;
    this.pr = radius;
  }

  set(ax, ay, az, bx, by, bz, r = this.r) {
    this.ax = ax; this.ay = ay; this.az = az;
    this.bx = bx; this.by = by; this.bz = bz;
    this.r = r;
    return this;
  }

  _commit() {
    this.pax = this.ax; this.pay = this.ay; this.paz = this.az;
    this.pbx = this.bx; this.pby = this.by; this.pbz = this.bz;
    this.pr = this.r;
  }

  _emitPlanes(dat, v, x, y, z) {
    const ex = this.pbx - this.pax, ey = this.pby - this.pay, ez = this.pbz - this.paz;
    const ee = ex * ex + ey * ey + ez * ez;
    let s = ee > 1e-20 ? ((x - this.pax) * ex + (y - this.pay) * ey + (z - this.paz) * ez) / ee : 0;
    s = s < 0 ? 0 : s > 1 ? 1 : s;
    const cx = this.pax + ex * s, cy = this.pay + ey * s, cz = this.paz + ez * s;
    let dx = x - cx, dy = y - cy, dz = z - cz;
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-12) { dx = 0; dy = 1; dz = 0; } else { dx /= l; dy /= l; dz /= l; }
    dat._addColliderPlane(v, this, dx, dy, dz, dx * cx + dy * cy + dz * cz + this.pr);
  }

  support(nx, ny, nz) {
    const sa = nx * this.ax + ny * this.ay + nz * this.az;
    const sb = nx * this.bx + ny * this.by + nz * this.bz;
    return (sa > sb ? sa : sb) + this.r;
  }

  distance(x, y, z) {
    return segmentPointDistance(this.ax, this.ay, this.az, this.bx, this.by, this.bz, x, y, z) - this.r;
  }

  distanceNormal(x, y, z, out) {
    const ex = this.bx - this.ax, ey = this.by - this.ay, ez = this.bz - this.az;
    const ee = ex * ex + ey * ey + ez * ez;
    let s = ee > 1e-20 ? ((x - this.ax) * ex + (y - this.ay) * ey + (z - this.az) * ez) / ee : 0;
    s = s < 0 ? 0 : s > 1 ? 1 : s;
    const dx = x - this.ax - ex * s, dy = y - this.ay - ey * s, dz = z - this.az - ez * s;
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-12) { out[0] = 0; out[1] = 1; out[2] = 0; } else { out[0] = dx / l; out[1] = dy / l; out[2] = dz / l; }
    return l - this.r;
  }
}

/**
 * Static triangle-mesh collider backed by a three-mesh-bvh `MeshBVH` (world-space geometry). Every triangle within
 * the DAT query radius yields its own division plane (vertex–triangle pairs, Sec. 3.3); farther triangles are
 * covered by the query-radius displacement bound (Alg. 2, lines 10–11).
 */
export class DatTriangleMesh {
  constructor({ geometry = null, bvh = null, matrixWorld = null } = {}) {
    this.kind = "mesh";
    this._ownsGeometry = false;
    if (!bvh) {
      let geo = geometry;
      if (matrixWorld) {
        geo = geometry.clone().applyMatrix4(matrixWorld);
        this._ownsGeometry = true;
      }
      bvh = new MeshBVH(geo);
    }
    this.bvh = bvh;
    this._dat = null;
    this._v = 0;
    this._x = 0; this._y = 0; this._z = 0;
    this._maxD = 0;
    this._box = new THREE.Box3();
    const self = this;
    this._callbacks = {
      intersectsBounds(box) {
        _p.set(self._x, self._y, self._z);
        return box.distanceToPoint(_p) <= self._maxD;
      },
      intersectsTriangle(tri) {
        _p.set(self._x, self._y, self._z);
        tri.closestPointToPoint(_p, _t.point);
        let dx = self._x - _t.point.x, dy = self._y - _t.point.y, dz = self._z - _t.point.z;
        const l = Math.hypot(dx, dy, dz);
        if (l > self._maxD) return false;
        if (l < 1e-12) {
          tri.getNormal(_t.point);
          dx = _t.point.x; dy = _t.point.y; dz = _t.point.z;
          tri.closestPointToPoint(_p, _t.point);
        } else { dx /= l; dy /= l; dz /= l; }
        self._dat._addColliderPlane(self._v, self, dx, dy, dz, dx * _t.point.x + dy * _t.point.y + dz * _t.point.z);
        return false;
      },
    };
  }

  _commit() {}

  _emitPlanes(dat, v, x, y, z) {
    this._dat = dat; this._v = v; this._x = x; this._y = y; this._z = z;
    this._maxD = dat.queryRadius + dat.radiusOf(v);
    this.bvh.shapecast(this._callbacks);
  }

  support() {
    return NaN; // static: support unchanged
  }

  distance(x, y, z) {
    _p.set(x, y, z);
    const hit = this.bvh.closestPointToPoint(_p, _t);
    return hit ? hit.distance : INF;
  }

  /** Unsigned distance to the closest triangle; normal points from the surface toward the query point. */
  distanceNormal(x, y, z, out) {
    _p.set(x, y, z);
    const hit = this.bvh.closestPointToPoint(_p, _t);
    if (!hit) { out[0] = 0; out[1] = 1; out[2] = 0; return INF; }
    const l = hit.distance;
    if (l < 1e-12) { out[0] = 0; out[1] = 1; out[2] = 0; } else { out[0] = (x - _t.point.x) / l; out[1] = (y - _t.point.y) / l; out[2] = (z - _t.point.z) / l; }
    return l;
  }

  dispose() {
    if (this._ownsGeometry) this.bvh.geometry.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------------------------

/** Distance from point p to segment a–b. */
export function segmentPointDistance(ax, ay, az, bx, by, bz, px, py, pz) {
  const ex = bx - ax, ey = by - ay, ez = bz - az;
  const ee = ex * ex + ey * ey + ez * ez;
  let s = ee > 1e-20 ? ((px - ax) * ex + (py - ay) * ey + (pz - az) * ez) / ee : 0;
  s = s < 0 ? 0 : s > 1 ? 1 : s;
  return Math.hypot(px - ax - ex * s, py - ay - ey * s, pz - az - ez * s);
}

// Closest point on triangle (a, b, c) to p (Ericson, RTCD 5.1.5); writes _cp[0..2].
function closestOnTriangle(X, a, b, c, px, py, pz) {
  const ax = X[a * 3], ay = X[a * 3 + 1], az = X[a * 3 + 2];
  const abx = X[b * 3] - ax, aby = X[b * 3 + 1] - ay, abz = X[b * 3 + 2] - az;
  const acx = X[c * 3] - ax, acy = X[c * 3 + 1] - ay, acz = X[c * 3 + 2] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { _cp[0] = ax; _cp[1] = ay; _cp[2] = az; return; }
  const bpx = px - X[b * 3], bpy = py - X[b * 3 + 1], bpz = pz - X[b * 3 + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { _cp[0] = X[b * 3]; _cp[1] = X[b * 3 + 1]; _cp[2] = X[b * 3 + 2]; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    _cp[0] = ax + abx * v; _cp[1] = ay + aby * v; _cp[2] = az + abz * v; return;
  }
  const cpx = px - X[c * 3], cpy = py - X[c * 3 + 1], cpz = pz - X[c * 3 + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { _cp[0] = X[c * 3]; _cp[1] = X[c * 3 + 1]; _cp[2] = X[c * 3 + 2]; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    _cp[0] = ax + acx * w; _cp[1] = ay + acy * w; _cp[2] = az + acz * w; return;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const bx = X[b * 3], by = X[b * 3 + 1], bz = X[b * 3 + 2];
    _cp[0] = bx + (X[c * 3] - bx) * w; _cp[1] = by + (X[c * 3 + 1] - by) * w; _cp[2] = bz + (X[c * 3 + 2] - bz) * w;
    return;
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  _cp[0] = ax + abx * v + acx * w; _cp[1] = ay + aby * v + acy * w; _cp[2] = az + abz * v + acz * w;
}

// Closest points between segments p1–q1 and p2–q2 (Ericson, RTCD 5.1.9); writes _cp[0..5].
function closestSegmentSegment(X, p1, q1, p2, q2) {
  const p1x = X[p1 * 3], p1y = X[p1 * 3 + 1], p1z = X[p1 * 3 + 2];
  const p2x = X[p2 * 3], p2y = X[p2 * 3 + 1], p2z = X[p2 * 3 + 2];
  const d1x = X[q1 * 3] - p1x, d1y = X[q1 * 3 + 1] - p1y, d1z = X[q1 * 3 + 2] - p1z;
  const d2x = X[q2 * 3] - p2x, d2y = X[q2 * 3 + 1] - p2y, d2z = X[q2 * 3 + 2] - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  if (a <= 1e-20 && e <= 1e-20) { s = 0; t = 0; }
  else if (a <= 1e-20) { t = Math.min(1, Math.max(0, f / e)); }
  else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-20) { s = Math.min(1, Math.max(0, -c / a)); }
    else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const den = a * e - b * b;
      s = den > 1e-20 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
      else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
    }
  }
  _cp[0] = p1x + d1x * s; _cp[1] = p1y + d1y * s; _cp[2] = p1z + d1z * s;
  _cp[3] = p2x + d2x * t; _cp[4] = p2y + d2y * t; _cp[5] = p2z + d2z * t;
}

/** Unique undirected edges (Uint32Array pairs) of an indexed triangle list. */
export function buildEdgesFromTriangles(triangles) {
  const seen = new Set();
  const out = [];
  for (let i = 0; i < triangles.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = triangles[i + k], b = triangles[i + ((k + 1) % 3)];
      const lo = a < b ? a : b, hi = a < b ? b : a;
      const key = lo * 4294967296 + hi;
      if (!seen.has(key)) { seen.add(key); out.push(lo, hi); }
    }
  }
  return Uint32Array.from(out);
}

// Uniform hash grid over primitive AABBs (counting sort; rebuilt at every detection pass).
class HashGrid {
  constructor() {
    this.cell = 1;
    this.tableSize = 1;
    this.beg = new Int32Array(2);
    this.end = new Int32Array(2);
    this.items = new Int32Array(16);
    this.stamp = new Int32Array(16);
    this.stampId = 0;
  }

  _key(ix, iy, iz) {
    return (((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) >>> 0) % this.tableSize;
  }

  build(boxes, count, cell) {
    this.cell = cell;
    const ts = (this.tableSize = Math.max(64, count * 2) | 0);
    if (this.stamp.length < count) this.stamp = new Int32Array(count * 2);
    if (this.end.length < ts) { this.end = new Int32Array(ts * 2); this.beg = new Int32Array(ts * 2); }
    const beg = this.beg, end = this.end;
    end.fill(0, 0, ts);
    const inv = 1 / cell;
    for (let i = 0; i < count; i++) {
      const o = i * 6;
      const x0 = Math.floor(boxes[o] * inv), x1 = Math.floor(boxes[o + 3] * inv);
      const y0 = Math.floor(boxes[o + 1] * inv), y1 = Math.floor(boxes[o + 4] * inv);
      const z0 = Math.floor(boxes[o + 2] * inv), z1 = Math.floor(boxes[o + 5] * inv);
      for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) for (let iz = z0; iz <= z1; iz++) end[this._key(ix, iy, iz)]++;
    }
    let acc = 0;
    for (let k = 0; k < ts; k++) { beg[k] = acc; acc += end[k]; end[k] = beg[k]; }
    if (this.items.length < acc) this.items = new Int32Array(acc * 2);
    for (let i = 0; i < count; i++) {
      const o = i * 6;
      const x0 = Math.floor(boxes[o] * inv), x1 = Math.floor(boxes[o + 3] * inv);
      const y0 = Math.floor(boxes[o + 1] * inv), y1 = Math.floor(boxes[o + 4] * inv);
      const z0 = Math.floor(boxes[o + 2] * inv), z1 = Math.floor(boxes[o + 5] * inv);
      for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) for (let iz = z0; iz <= z1; iz++) {
        this.items[end[this._key(ix, iy, iz)]++] = i;
      }
    }
  }

  /** Calls `visit(id)` once per primitive whose cells overlap the query box. */
  query(x0, y0, z0, x1, y1, z1, visit) {
    const inv = 1 / this.cell;
    const stamp = ++this.stampId;
    const ix0 = Math.floor(x0 * inv), ix1 = Math.floor(x1 * inv);
    const iy0 = Math.floor(y0 * inv), iy1 = Math.floor(y1 * inv);
    const iz0 = Math.floor(z0 * inv), iz1 = Math.floor(z1 * inv);
    for (let ix = ix0; ix <= ix1; ix++) for (let iy = iy0; iy <= iy1; iy++) for (let iz = iz0; iz <= iz1; iz++) {
      const k = this._key(ix, iy, iz);
      for (let j = this.beg[k], e = this.end[k]; j < e; j++) {
        const id = this.items[j];
        if (this.stamp[id] === stamp) continue;
        this.stamp[id] = stamp;
        visit(id);
      }
    }
  }
}

const PAIR_POINT = 0;
const PAIR_VT = 1;
const PAIR_EE = 2;
const PAIR_INV = 3;

/**
 * Divide-and-Truncate post-step for vertex displacements.
 *
 * Usage per solver iteration (Alg. 3): `detect(X)` on the penetration-free base state (every few iterations),
 * then `truncate(X, D)` (or `project(X, P)`) after every solver update. `mode` is `"planar"` (Planar-DAT) or
 * `"isotropic"` (Isotropic-DAT).
 */
export class DivideAndTruncate {
  /**
   * @param {object} opts
   * @param {number} opts.count vertex count
   * @param {"planar"|"isotropic"} [opts.mode]
   * @param {number} [opts.relaxation] γ_r ∈ (0, 1) (Eq. 16)
   * @param {number} [opts.queryRadius] r_q for deformable pairs and mesh colliders
   * @param {number|Float32Array} [opts.thickness] per-vertex contact radius (scalar or array)
   * @param {Array} [opts.colliders] DatPlane / DatSphere / DatCapsule / DatTriangleMesh
   * @param {Uint32Array} [opts.triangles] deformable surface triangles (vertex–triangle pairs)
   * @param {Uint32Array} [opts.edges] deformable edges (edge–edge pairs); derived from triangles if omitted
   * @param {boolean} [opts.edgeEdge] enable edge–edge pairs (default true when triangles are given)
   * @param {Uint32Array} [opts.tets] tetrahedra for inversion constraints (Sec. 3.5)
   * @param {boolean} [opts.points] enable point–point (particle sphere) pairs
   * @param {(i:number, j:number) => boolean} [opts.excludePair] skip point pairs (e.g. lattice neighbours)
   * @param {Uint8Array} [opts.active] optional mask: only these vertices are truncated / collide with colliders
   * @param {number} [opts.minVolumeRatio] tets keep at least this fraction of their base volume (inversion guard)
   */
  constructor({
    count, mode = DAT_PLANAR, relaxation = 0.9, queryRadius = 0.05, thickness = 0, colliders = [],
    triangles = null, edges = null, edgeEdge = true, tets = null, points = false, excludePair = null, active = null,
    minVolumeRatio = 0.02,
  } = {}) {
    this.count = count;
    this.mode = mode;
    this.relaxation = relaxation;
    this.queryRadius = queryRadius;
    this.thickness = thickness;
    this.colliders = colliders;
    this.triangles = triangles;
    this.edges = triangles && edgeEdge ? (edges || buildEdgesFromTriangles(triangles)) : edges;
    this.tets = tets;
    this.points = points;
    this.excludePair = excludePair;
    this.active = active;
    this.minVolumeRatio = minVolumeRatio;

    this.scale = new Float64Array(count);
    this.bound = new Float64Array(count);
    this._D = new Float64Array(count * 3);
    this._surf = null;
    if (triangles) {
      const mark = new Uint8Array(count);
      for (let i = 0; i < triangles.length; i++) mark[triangles[i]] = 1;
      const list = [];
      for (let i = 0; i < count; i++) if (mark[i]) list.push(i);
      this._surf = Int32Array.from(list);
    }

    // Collider planes (vertex-major ranges).
    this._cpCap = 0;
    this._cpCount = 0;
    this.cpStart = new Int32Array(count + 1);
    this._growPlanes(Math.max(64, count * Math.max(1, colliders.length)));

    // Deformable pairs.
    this._prCap = 0;
    this._prCount = 0;
    this._growPairs(256);

    this._grid = new HashGrid();
    this._boxes = new Float64Array(64);
    this._X = null;
    this._qv = 0;
    this._detected = false;
    this._hasMesh = colliders.some((c) => c.kind === "mesh");
    this.stats = { planes: 0, pairs: 0, truncated: 0, pushed: 0, minScale: 1, inputNorm: 0, outputNorm: 0 };
    const self = this;
    this._visitVT = (t) => self._pairVT(t);
    this._visitEE = (e) => self._pairEE(e);
    this._visitPP = (j) => self._pairPP(j);
  }

  /** Contact radius of vertex `v`. */
  radiusOf(v) {
    const th = this.thickness;
    return typeof th === "number" ? th : th[v];
  }

  _growPlanes(cap) {
    const n = new Float64Array(cap * 5);
    const c = new Array(cap);
    if (this._cp) { n.set(this._cp.subarray(0, this._cpCount * 5)); for (let i = 0; i < this._cpCount; i++) c[i] = this._cpCol[i]; }
    this._cp = n; // nx, ny, nz, hOld, radius
    this._cpCol = c;
    this._cpCap = cap;
  }

  _growPairs(cap) {
    const idx = new Int32Array(cap * 5);
    const geo = new Float64Array(cap * 6); // nx, ny, nz, sA, sB, (rA + rB)
    const type = new Uint8Array(cap);
    if (this._prIdx) {
      idx.set(this._prIdx.subarray(0, this._prCount * 5));
      geo.set(this._prGeo.subarray(0, this._prCount * 6));
      type.set(this._prType.subarray(0, this._prCount));
    }
    this._prIdx = idx; this._prGeo = geo; this._prType = type; this._prCap = cap;
  }

  _addColliderPlane(v, collider, nx, ny, nz, hOld) {
    if (this._cpCount >= this._cpCap) this._growPlanes(this._cpCap * 2);
    const o = this._cpCount * 5;
    const cp = this._cp;
    cp[o] = nx; cp[o + 1] = ny; cp[o + 2] = nz; cp[o + 3] = hOld; cp[o + 4] = this.radiusOf(v);
    this._cpCol[this._cpCount++] = collider;
  }

  _addPair(type, i0, i1, i2, i3, i4, nx, ny, nz, sA, sB, rr) {
    if (this._prCount >= this._prCap) this._growPairs(this._prCap * 2);
    const k = this._prCount++;
    const o = k * 5, g = k * 6;
    const idx = this._prIdx, geo = this._prGeo;
    idx[o] = i0; idx[o + 1] = i1; idx[o + 2] = i2; idx[o + 3] = i3; idx[o + 4] = i4;
    geo[g] = nx; geo[g + 1] = ny; geo[g + 2] = nz; geo[g + 3] = sA; geo[g + 4] = sB; geo[g + 5] = rr;
    this._prType[k] = type;
  }

  /**
   * Divide step: builds every division-plane candidate from the penetration-free base positions `X`
   * (collider planes, vertex–triangle / edge–edge / point–point pairs within r_q, tet inversion pairs) and
   * commits collider poses (`base ← cur`).
   */
  detect(X) {
    this._X = X;
    const n = this.count;
    const active = this.active;
    // Collider planes.
    this._cpCount = 0;
    for (let v = 0; v < n; v++) {
      this.cpStart[v] = this._cpCount;
      if (active && !active[v]) continue;
      const x = X[v * 3], y = X[v * 3 + 1], z = X[v * 3 + 2];
      for (let c = 0; c < this.colliders.length; c++) this.colliders[c]._emitPlanes(this, v, x, y, z);
    }
    this.cpStart[n] = this._cpCount;
    // Deformable pairs.
    this._prCount = 0;
    const rq = this.queryRadius;
    if (this.triangles && this._surf) {
      const tris = this.triangles;
      const tc = tris.length / 3;
      this._ensureBoxes(tc);
      const B = this._boxes;
      for (let t = 0; t < tc; t++) this._triBox(X, tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2], B, t * 6);
      this._grid.build(B, tc, this._cellSize(B, tc));
      const surf = this._surf;
      for (let s = 0; s < surf.length; s++) {
        const v = surf[s];
        if (active && !active[v]) continue;
        this._qv = v;
        const x = X[v * 3], y = X[v * 3 + 1], z = X[v * 3 + 2];
        const pad = rq + 2 * this._maxThickness();
        this._grid.query(x - pad, y - pad, z - pad, x + pad, y + pad, z + pad, this._visitVT);
      }
    }
    if (this.edges && this.edges.length) {
      const E = this.edges;
      const ec = E.length / 2;
      this._ensureBoxes(ec);
      const B = this._boxes;
      for (let e = 0; e < ec; e++) {
        const a = E[e * 2] * 3, b = E[e * 2 + 1] * 3;
        B[e * 6] = Math.min(X[a], X[b]); B[e * 6 + 1] = Math.min(X[a + 1], X[b + 1]); B[e * 6 + 2] = Math.min(X[a + 2], X[b + 2]);
        B[e * 6 + 3] = Math.max(X[a], X[b]); B[e * 6 + 4] = Math.max(X[a + 1], X[b + 1]); B[e * 6 + 5] = Math.max(X[a + 2], X[b + 2]);
      }
      this._grid.build(B, ec, this._cellSize(B, ec));
      const pad = rq + 2 * this._maxThickness();
      for (let e = 0; e < ec; e++) {
        this._qv = e;
        this._grid.query(B[e * 6] - pad, B[e * 6 + 1] - pad, B[e * 6 + 2] - pad, B[e * 6 + 3] + pad, B[e * 6 + 4] + pad, B[e * 6 + 5] + pad, this._visitEE);
      }
    }
    if (this.points) {
      this._ensureBoxes(n);
      const B = this._boxes;
      for (let v = 0; v < n; v++) {
        B[v * 6] = B[v * 6 + 3] = X[v * 3];
        B[v * 6 + 1] = B[v * 6 + 4] = X[v * 3 + 1];
        B[v * 6 + 2] = B[v * 6 + 5] = X[v * 3 + 2];
      }
      const pad = rq + 2 * this._maxThickness();
      this._grid.build(B, n, Math.max(pad, 1e-6));
      for (let v = 0; v < n; v++) {
        if (active && !active[v]) continue;
        this._qv = v;
        const x = X[v * 3], y = X[v * 3 + 1], z = X[v * 3 + 2];
        this._grid.query(x - pad, y - pad, z - pad, x + pad, y + pad, z + pad, this._visitPP);
      }
    }
    if (this.tets) {
      const T = this.tets;
      for (let t = 0; t < T.length; t += 4) {
        for (let k = 0; k < 4; k++) {
          const v = T[t + k];
          const a = T[t + ((k + 1) & 3)], b = T[t + ((k + 2) & 3)], c = T[t + ((k + 3) & 3)];
          this._inversionPair(X, v, a, b, c);
        }
      }
    }
    for (let c = 0; c < this.colliders.length; c++) this.colliders[c]._commit();
    this.stats.planes = this._cpCount;
    this.stats.pairs = this._prCount;
    this._detected = true;
    return this;
  }

  _maxThickness() {
    const th = this.thickness;
    if (typeof th === "number") return th;
    let m = 0;
    for (let i = 0; i < th.length; i++) if (th[i] > m) m = th[i];
    return m;
  }

  _ensureBoxes(count) {
    if (this._boxes.length < count * 6) this._boxes = new Float64Array(count * 12);
  }

  _cellSize(B, count) {
    let s = 0;
    for (let i = 0; i < count; i++) {
      const o = i * 6;
      s += Math.max(B[o + 3] - B[o], B[o + 4] - B[o + 1], B[o + 5] - B[o + 2]);
    }
    return Math.max(this.queryRadius + 2 * this._maxThickness(), count ? s / count : 1, 1e-6);
  }

  _triBox(X, a, b, c, B, o) {
    a *= 3; b *= 3; c *= 3;
    B[o] = Math.min(X[a], X[b], X[c]); B[o + 1] = Math.min(X[a + 1], X[b + 1], X[c + 1]); B[o + 2] = Math.min(X[a + 2], X[b + 2], X[c + 2]);
    B[o + 3] = Math.max(X[a], X[b], X[c]); B[o + 4] = Math.max(X[a + 1], X[b + 1], X[c + 1]); B[o + 5] = Math.max(X[a + 2], X[b + 2], X[c + 2]);
  }

  _pairVT(t) {
    const X = this._X;
    const tris = this.triangles;
    const v = this._qv;
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    if (v === a || v === b || v === c) return;
    const x = X[v * 3], y = X[v * 3 + 1], z = X[v * 3 + 2];
    closestOnTriangle(X, a, b, c, x, y, z);
    let nx = x - _cp[0], ny = y - _cp[1], nz = z - _cp[2];
    const d = Math.hypot(nx, ny, nz);
    const rr = this.radiusOf(v) + Math.max(this.radiusOf(a), this.radiusOf(b), this.radiusOf(c));
    if (d > this.queryRadius + rr || d < 1e-12) return;
    nx /= d; ny /= d; nz /= d;
    // Side A = triangle (support n·c), side B = vertex.
    this._addPair(PAIR_VT, a, b, c, v, -1, nx, ny, nz, nx * _cp[0] + ny * _cp[1] + nz * _cp[2], nx * x + ny * y + nz * z, rr);
  }

  _pairEE(f) {
    const e = this._qv;
    if (f <= e) return;
    const E = this.edges;
    const a0 = E[e * 2], a1 = E[e * 2 + 1], b0 = E[f * 2], b1 = E[f * 2 + 1];
    if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) return;
    const active = this.active;
    if (active && !(active[a0] || active[a1] || active[b0] || active[b1])) return;
    const X = this._X;
    closestSegmentSegment(X, a0, a1, b0, b1);
    let nx = _cp[3] - _cp[0], ny = _cp[4] - _cp[1], nz = _cp[5] - _cp[2];
    const d = Math.hypot(nx, ny, nz);
    const rr = Math.max(this.radiusOf(a0), this.radiusOf(a1)) + Math.max(this.radiusOf(b0), this.radiusOf(b1));
    if (d > this.queryRadius + rr || d < 1e-12) return;
    nx /= d; ny /= d; nz /= d;
    this._addPair(PAIR_EE, a0, a1, b0, b1, -1, nx, ny, nz, nx * _cp[0] + ny * _cp[1] + nz * _cp[2], nx * _cp[3] + ny * _cp[4] + nz * _cp[5], rr);
  }

  _pairPP(j) {
    const i = this._qv;
    if (j <= i) return;
    if (this.excludePair && this.excludePair(i, j)) return;
    const X = this._X;
    let nx = X[j * 3] - X[i * 3], ny = X[j * 3 + 1] - X[i * 3 + 1], nz = X[j * 3 + 2] - X[i * 3 + 2];
    const d = Math.hypot(nx, ny, nz);
    const rr = this.radiusOf(i) + this.radiusOf(j);
    if (d > this.queryRadius + rr || d < 1e-12) return;
    nx /= d; ny /= d; nz /= d;
    this._addPair(PAIR_POINT, i, j, -1, -1, -1, nx, ny, nz, nx * X[i * 3] + ny * X[i * 3 + 1] + nz * X[i * 3 + 2], nx * X[j * 3] + ny * X[j * 3 + 1] + nz * X[j * 3 + 2], rr);
  }

  _inversionPair(X, v, a, b, c) {
    // Sec. 3.5: vertex v must stay on its rest side of the opposite face plane; same division as vertex–triangle,
    // with the face normal as division normal.
    const ax = X[a * 3], ay = X[a * 3 + 1], az = X[a * 3 + 2];
    const e1x = X[b * 3] - ax, e1y = X[b * 3 + 1] - ay, e1z = X[b * 3 + 2] - az;
    const e2x = X[c * 3] - ax, e2y = X[c * 3 + 1] - ay, e2z = X[c * 3 + 2] - az;
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-20) return;
    nx /= l; ny /= l; nz /= l;
    let sv = nx * X[v * 3] + ny * X[v * 3 + 1] + nz * X[v * 3 + 2];
    let sf = nx * ax + ny * ay + nz * az;
    if (sv < sf) { nx = -nx; ny = -ny; nz = -nz; sv = -sv; sf = -sf; }
    this._addPair(PAIR_INV, a, b, c, v, -1, nx, ny, nz, sf, sv, 0);
  }

  // Truncation ratio of one half-space constraint n·(x + tΔ) >= o for vertex v (Eq. 16), folded with atomic-min.
  _planarCut(v, nx, ny, nz, o, X, D) {
    const nd = nx * D[v * 3] + ny * D[v * 3 + 1] + nz * D[v * 3 + 2];
    if (nd >= 0) return;
    const gap = nx * X[v * 3] + ny * X[v * 3 + 1] + nz * X[v * 3 + 2] - o;
    const g = this.relaxation;
    let t = gap / -nd;
    if (t >= 1 / g) return;
    t = t > 0 ? g * t : 0;
    if (t < this.scale[v]) this.scale[v] = t;
  }

  _isoCut(v, room) {
    const r = this.relaxation * (room > 0 ? room : 0);
    if (r < this.bound[v]) this.bound[v] = r;
  }

  /**
   * Truncate step (Alg. 2): scales each vertex displacement `D` (in place, same layout as `X`) so every vertex
   * stays inside its exclusive region. Returns `stats` ({ truncated, pushed, minScale, inputNorm, outputNorm }).
   */
  truncate(X, D) {
    const n = this.count;
    const planar = this.mode !== DAT_ISOTROPIC;
    const scale = this.scale, bound = this.bound;
    scale.fill(1);
    bound.fill(INF);
    const active = this.active;
    let inNorm = 0;
    for (let v = 0; v < n; v++) {
      if (active && !active[v]) continue;
      inNorm += Math.hypot(D[v * 3], D[v * 3 + 1], D[v * 3 + 2]);
    }
    // Vertex–collider planes: kinematic side keeps its own support advance; vertex gets the rest.
    const cp = this._cp;
    for (let v = 0; v < n; v++) {
      for (let k = this.cpStart[v], e = this.cpStart[v + 1]; k < e; k++) {
        const o = k * 5;
        const nx = cp[o], ny = cp[o + 1], nz = cp[o + 2], hOld = cp[o + 3], r = cp[o + 4];
        const hNew = this._cpCol[k].support(nx, ny, nz);
        const h = hNew > hOld ? hNew : hOld; // NaN (static) -> hOld
        if (planar) this._planarCut(v, nx, ny, nz, h + r, X, D);
        else this._isoCut(v, 0.5 * (nx * X[v * 3] + ny * X[v * 3 + 1] + nz * X[v * 3 + 2] - h - r));
      }
    }
    // Deformable pairs.
    const idx = this._prIdx, geo = this._prGeo, type = this._prType;
    for (let k = 0; k < this._prCount; k++) {
      const o = k * 5, g = k * 6;
      const nx = geo[g], ny = geo[g + 1], nz = geo[g + 2], sA = geo[g + 3], sB = geo[g + 4], rr = geo[g + 5];
      const ty = type[k];
      const nA = ty === PAIR_POINT ? 1 : ty === PAIR_EE ? 2 : 3;
      const nB = ty === PAIR_EE ? 2 : 1;
      const gap = sB - sA - rr;
      if (!planar) {
        const room = 0.5 * gap;
        for (let i = 0; i < nA + nB; i++) this._isoCut(idx[o + i], room);
        continue;
      }
      // Eq. 9–12: normal approach of each side (A moves along +n toward B, B along −n toward A).
      let dA = 0, dB = 0;
      for (let i = 0; i < nA; i++) {
        const v = idx[o + i];
        const s = nx * D[v * 3] + ny * D[v * 3 + 1] + nz * D[v * 3 + 2];
        if (s > dA) dA = s;
      }
      for (let i = nA; i < nA + nB; i++) {
        const v = idx[o + i];
        const s = -(nx * D[v * 3] + ny * D[v * 3 + 1] + nz * D[v * 3 + 2]);
        if (s > dB) dB = s;
      }
      // Each side gets a share of the gap proportional to its own approach (λ_A = δ_A / (δ_A + δ_B), 0.5 if none).
      const lamA = dA + dB > 0 ? dA / (dA + dB) : 0.5;
      const g0 = gap > 0 ? gap : 0;
      const pA = sA + lamA * g0; // A: n·x <= pA (+ its own radius already folded into gap)
      const pB = sB - (1 - lamA) * g0; // B: n·x >= pB
      for (let i = 0; i < nA; i++) this._planarCut(idx[o + i], -nx, -ny, -nz, -pA, X, D);
      for (let i = nA; i < nA + nB; i++) this._planarCut(idx[o + i], nx, ny, nz, pB, X, D);
    }
    // Apply (Alg. 2 lines 8–11) + query-radius bound for primitives outside r_q.
    const usesQuery = !!(this.triangles || this.edges || this.points);
    const clampR = usesQuery ? 0.5 * this.relaxation * this.queryRadius : this._hasMesh ? this.relaxation * this.queryRadius : INF;
    let truncated = 0, minScale = 1;
    for (let v = 0; v < n; v++) {
      if (active && !active[v]) continue;
      const o = v * 3;
      let s = scale[v];
      const len = Math.hypot(D[o], D[o + 1], D[o + 2]);
      if (!planar && len * s > bound[v]) s = bound[v] / len;
      if (len * s > clampR) s = clampR / len;
      if (s < 1) {
        truncated++;
        if (s < minScale) minScale = s;
        D[o] *= s; D[o + 1] *= s; D[o + 2] *= s;
      }
    }
    const guarded = this.tets ? this._inversionGuard(X, D) : 0;
    // Kinematic push: a collider that advanced past the vertex's base position must carry it along.
    let pushed = 0;
    for (let v = 0; v < n; v++) pushed += this._push(v, X, D);
    let outNorm = 0;
    for (let v = 0; v < n; v++) {
      if (active && !active[v]) continue;
      outNorm += Math.hypot(D[v * 3], D[v * 3 + 1], D[v * 3 + 2]);
    }
    const st = this.stats;
    st.inversionGuarded = guarded;
    st.truncated = truncated;
    st.pushed = pushed;
    st.minScale = minScale;
    st.inputNorm = inNorm;
    st.outputNorm = outNorm;
    return st;
  }

  // The per-pair inversion half-spaces of Sec. 3.5 are necessary but not sufficient: a tet whose four vertices each
  // stay on their side of their (fixed) division plane can still flatten through a convex-position coplanar state.
  // Exact element line search on top: the signed volume along the truncated linear paths is a cubic in t; if it
  // drops below `minVolumeRatio` of its base value, the tet's displacements are scaled to γ_r·t* (first crossing).
  // Shrinking keeps every vertex inside its convex DAT region, so repeated passes converge.
  _inversionGuard(X, D) {
    const T = this.tets, active = this.active, eps = this.minVolumeRatio, g = this.relaxation;
    let guarded = 0;
    for (let pass = 0; pass < 32; pass++) {
      let changed = 0;
      for (let t = 0; t < T.length; t += 4) {
        const a = T[t], b = T[t + 1], c = T[t + 2], d = T[t + 3];
        const v0 = tetVolumeAt(X, D, a, b, c, d, 0);
        if (!(v0 > 0)) continue;
        const target = eps * v0;
        const v1 = tetVolumeAt(X, D, a, b, c, d, 1 / 3), v2 = tetVolumeAt(X, D, a, b, c, d, 2 / 3), v3 = tetVolumeAt(X, D, a, b, c, d, 1);
        // Cubic through the 4 samples: f(t) = k0 + k1 t + k2 t² + k3 t³.
        const k0 = v0;
        const k3 = (-v0 + 3 * v1 - 3 * v2 + v3) * 4.5;
        const k2 = (2 * v0 - 5 * v1 + 4 * v2 - v3) * 4.5;
        const k1 = v3 - k0 - k2 - k3;
        const tc = firstCubicCrossing(k0 - target, k1, k2, k3);
        if (tc > 1) continue;
        const s = g * tc;
        for (let q = 0; q < 4; q++) {
          const v = T[t + q];
          if (active && !active[v]) continue;
          D[v * 3] *= s; D[v * 3 + 1] *= s; D[v * 3 + 2] *= s;
        }
        changed++;
      }
      guarded += changed;
      if (!changed) break;
    }
    return guarded;
  }

  // Projects X[v] + D[v] onto the intersection of its collider half-spaces (cyclic projection, a few sweeps).
  // Only fires when a kinematic collider's own advance leaves no room (truncation to zero is then not safe).
  _push(v, X, D) {
    const cp = this._cp;
    let pushed = 0;
    for (let sweep = 0; sweep < 4; sweep++) {
      let moved = false;
      for (let k = this.cpStart[v], e = this.cpStart[v + 1]; k < e; k++) {
        const o = k * 5;
        const nx = cp[o], ny = cp[o + 1], nz = cp[o + 2], hOld = cp[o + 3], r = cp[o + 4];
        const hNew = this._cpCol[k].support(nx, ny, nz);
        const h = (hNew > hOld ? hNew : hOld) + r;
        const s = nx * (X[v * 3] + D[v * 3]) + ny * (X[v * 3 + 1] + D[v * 3 + 1]) + nz * (X[v * 3 + 2] + D[v * 3 + 2]);
        if (s < h) {
          const add = h - s + 1e-7;
          D[v * 3] += nx * add; D[v * 3 + 1] += ny * add; D[v * 3 + 2] += nz * add;
          moved = true;
        }
      }
      if (!moved) break;
      pushed = 1;
    }
    return pushed;
  }

  /** Convenience for solvers that hold absolute positions: truncates `P − X` and writes `X + D` back into `P`. */
  project(X, P) {
    const D = this._D;
    const n3 = this.count * 3;
    for (let i = 0; i < n3; i++) D[i] = P[i] - X[i];
    this.truncate(X, D);
    for (let i = 0; i < n3; i++) P[i] = X[i] + D[i];
    return this.stats;
  }

  /**
   * Smallest signed slack of point q against vertex `v`'s collider regions (planar: min over half-spaces of
   * n·q − o; isotropic: additionally the ball of radius γ·room around the base position, unless `halfSpacesOnly`).
   * Negative = outside. When `outNormal` is given, the normal of the tightest half-space is written into it.
   */
  regionMargin(v, qx, qy, qz, outNormal = null, halfSpacesOnly = false) {
    const cp = this._cp;
    const X = this._X;
    let m = INF;
    for (let k = this.cpStart[v], e = this.cpStart[v + 1]; k < e; k++) {
      const o = k * 5;
      const nx = cp[o], ny = cp[o + 1], nz = cp[o + 2], hOld = cp[o + 3], r = cp[o + 4];
      const hNew = this._cpCol[k].support(nx, ny, nz);
      const h = (hNew > hOld ? hNew : hOld) + r;
      let s = nx * qx + ny * qy + nz * qz - h;
      if (this.mode === DAT_ISOTROPIC && !halfSpacesOnly) {
        const room = 0.5 * this.relaxation * (nx * X[v * 3] + ny * X[v * 3 + 1] + nz * X[v * 3 + 2] - h);
        const dist = Math.hypot(qx - X[v * 3], qy - X[v * 3 + 1], qz - X[v * 3 + 2]);
        if (room - dist < s) s = room - dist;
      }
      if (s < m) {
        m = s;
        if (outNormal) { outNormal[0] = nx; outNormal[1] = ny; outNormal[2] = nz; }
      }
    }
    return m;
  }

  // Exact interval test for a pure rotation (replaces the interval-arithmetic stage of Alg. 1): along the arc
  // q(φ) = p + r∥ + cos φ r⊥ + sin φ (a × r) every half-space slack and the isotropic ball distance are sinusoids
  // A + B cos φ + C sin φ, whose extrema over [φ0, φ1] are closed form. A vertex already outside a region only
  // needs to not get worse.
  _rotationOk(P, verts, count, px, py, pz, ax, ay, az, angle, t0, t1) {
    const lo = angle * (angle >= 0 ? t0 : t1), hi = angle * (angle >= 0 ? t1 : t0);
    const cp = this._cp, X = this._X;
    const iso = this.mode === DAT_ISOTROPIC;
    for (let i = 0; i < count; i++) {
      const v = verts[i];
      const rx = P[v * 3] - px, ry = P[v * 3 + 1] - py, rz = P[v * 3 + 2] - pz;
      const d = ax * rx + ay * ry + az * rz;
      const cx = px + ax * d, cy = py + ay * d, cz = pz + az * d; // centre of the circle
      const ux = rx - ax * d, uy = ry - ay * d, uz = rz - az * d; // r⊥
      const wx = ay * rz - az * ry, wy = az * rx - ax * rz, wz = ax * ry - ay * rx; // a × r
      let rad2 = INF;
      for (let k = this.cpStart[v], e = this.cpStart[v + 1]; k < e; k++) {
        const o = k * 5;
        const nx = cp[o], ny = cp[o + 1], nz = cp[o + 2], hOld = cp[o + 3], r = cp[o + 4];
        const hNew = this._cpCol[k].support(nx, ny, nz);
        const h = (hNew > hOld ? hNew : hOld) + r;
        const A = nx * cx + ny * cy + nz * cz - h, B = nx * ux + ny * uy + nz * uz, C = nx * wx + ny * wy + nz * wz;
        const g0 = A + B;
        const floor = g0 < 0 ? g0 : 0;
        if (sinusoidExtreme(A, B, C, lo, hi, -1) < floor - 1e-12) return false;
        if (iso) {
          const room = 0.5 * this.relaxation * (nx * X[v * 3] + ny * X[v * 3 + 1] + nz * X[v * 3 + 2] - h);
          const rr = room > 0 ? room * room : 0;
          if (rr < rad2) rad2 = rr;
        }
      }
      if (iso && rad2 < INF) {
        const ox = cx - X[v * 3], oy = cy - X[v * 3 + 1], oz = cz - X[v * 3 + 2];
        const A = ox * ox + oy * oy + oz * oz + ux * ux + uy * uy + uz * uz;
        const B = 2 * (ox * ux + oy * uy + oz * uz), C = 2 * (ox * wx + oy * wy + oz * wz);
        const lim = A + B > rad2 ? A + B : rad2;
        if (sinusoidExtreme(A, B, C, lo, hi, 1) > lim + 1e-12) return false;
      }
    }
    return true;
  }

  /**
   * Rotational DoFs (Sec. 3.6, Alg. 1): largest fraction t* ∈ [0, 1] of a rotation (unit axis `a`, `angle`) about
   * pivot `p` such that every listed vertex (positions `P`, indices `verts`) stays inside its region over the
   * whole curved trajectory. Stage 1 checks `samples` uniform sub-arcs in order and bisects the first failing one;
   * each sub-arc is verified exactly (closed-form sinusoid extrema), so no second verification stage is needed.
   * Returns γ_r · t* (1 when the full rotation is safe).
   */
  safeRotationFraction(P, verts, count, px, py, pz, ax, ay, az, angle, samples = 8, bisect = 10) {
    if (!(Math.abs(angle) > 1e-9) || count === 0) return 1;
    const dt = 1 / samples;
    let tStar = 1;
    for (let k = 1; k <= samples; k++) {
      const t0 = (k - 1) * dt;
      if (this._rotationOk(P, verts, count, px, py, pz, ax, ay, az, angle, t0, k * dt)) continue;
      let lo = t0, hi = k * dt;
      for (let j = 0; j < bisect; j++) {
        const mid = 0.5 * (lo + hi);
        if (this._rotationOk(P, verts, count, px, py, pz, ax, ay, az, angle, t0, mid)) lo = mid; else hi = mid;
      }
      tStar = lo;
      break;
    }
    return tStar >= 1 ? 1 : this.relaxation * tStar;
  }
}

// Signed volume ×6 of tet (a, b, c, d) at X + t·D.
function tetVolumeAt(X, D, a, b, c, d, t) {
  const ax = X[a * 3] + t * D[a * 3], ay = X[a * 3 + 1] + t * D[a * 3 + 1], az = X[a * 3 + 2] + t * D[a * 3 + 2];
  const e1x = X[b * 3] + t * D[b * 3] - ax, e1y = X[b * 3 + 1] + t * D[b * 3 + 1] - ay, e1z = X[b * 3 + 2] + t * D[b * 3 + 2] - az;
  const e2x = X[c * 3] + t * D[c * 3] - ax, e2y = X[c * 3 + 1] + t * D[c * 3 + 1] - ay, e2z = X[c * 3 + 2] + t * D[c * 3 + 2] - az;
  const e3x = X[d * 3] + t * D[d * 3] - ax, e3y = X[d * 3 + 1] + t * D[d * 3 + 1] - ay, e3z = X[d * 3 + 2] + t * D[d * 3 + 2] - az;
  return e1x * (e2y * e3z - e2z * e3y) - e1y * (e2x * e3z - e2z * e3x) + e1z * (e2x * e3y - e2y * e3x);
}

function cubicAt(c0, c1, c2, c3, t) {
  return c0 + t * (c1 + t * (c2 + t * c3));
}

// First t ∈ [0, 1] with c0 + c1 t + c2 t² + c3 t³ ≤ 0 (c0 > 0), or Infinity. Splits [0, 1] at the critical points
// (f is monotone between them) and bisects the first sub-interval whose end value is non-positive.
function firstCubicCrossing(c0, c1, c2, c3) {
  _breaks[0] = 2; _breaks[1] = 2;
  const A = 3 * c3, B = 2 * c2, C = c1;
  if (Math.abs(A) > 1e-300) {
    const disc = B * B - 4 * A * C;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      const r1 = (-B - s) / (2 * A), r2 = (-B + s) / (2 * A);
      _breaks[0] = r1 < r2 ? r1 : r2; _breaks[1] = r1 < r2 ? r2 : r1;
    }
  } else if (Math.abs(B) > 1e-300) _breaks[0] = -C / B;
  _breaks[2] = 1;
  let lo = 0;
  for (let k = 0; k < 3; k++) {
    const hi = _breaks[k];
    if (!(hi > lo) || hi > 1) continue;
    if (cubicAt(c0, c1, c2, c3, hi) <= 0) {
      let a0 = lo, a1 = hi;
      for (let i = 0; i < 40; i++) {
        const m = 0.5 * (a0 + a1);
        if (cubicAt(c0, c1, c2, c3, m) > 0) a0 = m; else a1 = m;
      }
      return a0;
    }
    lo = hi;
  }
  return Infinity;
}
const _breaks = new Float64Array(3);

// min (sign = −1) or max (sign = +1) of A + B cos φ + C sin φ over [lo, hi].
function sinusoidExtreme(A, B, C, lo, hi, sign) {
  const fl = A + B * Math.cos(lo) + C * Math.sin(lo);
  const fh = A + B * Math.cos(hi) + C * Math.sin(hi);
  let m = sign < 0 ? (fl < fh ? fl : fh) : (fl > fh ? fl : fh);
  const R = Math.hypot(B, C);
  if (R < 1e-15) return m;
  const target = Math.atan2(C, B) + (sign < 0 ? Math.PI : 0); // argmin / argmax
  const TWO_PI = 2 * Math.PI;
  const cand = target + TWO_PI * Math.ceil((lo - target) / TWO_PI);
  if (cand <= hi) m = A + sign * R;
  return m;
}
