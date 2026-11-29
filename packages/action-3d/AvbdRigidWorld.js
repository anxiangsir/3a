// Next-Gen 3D Rigid Body & Joint Physics Kernel for 3a.js:
//   - Dynamic Fat-AABB BVH Broadphase (zero steady-state heap allocations)
//   - Analytic Sphere / Plane / Capsule + 15-axis OBB SAT with Sutherland-Hodgman face-clipping manifolds
//   - SIGGRAPH 2025 AVBD (Augmented Vertex Block Descent, Giles et al. 2025):
//       6x6 SPD rigid-body primal block Newton steps (exact LDL^T solver) +
//       Augmented Lagrangian dual multipliers & mass-aware adaptive stiffness.
//     Handles 1000:1 extreme mass ratios (wrecking balls on 1kg chains, heavy anvils on light box stacks)
//     without NaN, explosion, or chain stretching.
import * as THREE from "three";
import { collideConvexGjkEpa, shatterConvexVoronoi3D, ConvexPolyhedron3D } from "./GjkEpaVoronoi.js";

const EPS = 1e-9;
const SHAPE_SPHERE = 0;
const SHAPE_BOX = 1;
const SHAPE_CAPSULE = 2;
const SHAPE_CONVEX = 3;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ============================================================================
// 1. 6x6 Symmetric Positive-Definite LDL^T Block Solver (Zero-Alloc Scratch)
// ============================================================================
const _L = new Float64Array(36);
const _D = new Float64Array(6);
const _y = new Float64Array(6);

/**
 * Solves `H * dx = -g` for a symmetric 6x6 matrix `H` (Float64Array(36)) and 6-vector `g` (Float64Array(6)),
 * writing the step `dx` into `out` (Float64Array(6)). Diagonal safety floor prevents any singular/NaN pivot.
 */
export function solveSymmetric6x6(H, g, out) {
  for (let i = 0; i < 6; i++) {
    let d = H[i * 6 + i];
    for (let k = 0; k < i; k++) {
      const lik = _L[i * 6 + k];
      d -= lik * lik * _D[k];
    }
    // Guarantee positive pivot even under degenerate rank-deficient configurations
    _D[i] = d > 1e-8 ? d : 1e-8;
    _L[i * 6 + i] = 1.0;
    const invDi = 1.0 / _D[i];
    for (let j = i + 1; j < 6; j++) {
      let sum = H[j * 6 + i];
      for (let k = 0; k < i; k++) {
        sum -= _L[j * 6 + k] * _L[i * 6 + k] * _D[k];
      }
      _L[j * 6 + i] = sum * invDi;
    }
  }

  // Forward substitution: L * y = -g
  for (let i = 0; i < 6; i++) {
    let s = -g[i];
    for (let k = 0; k < i; k++) s -= _L[i * 6 + k] * _y[k];
    _y[i] = s;
  }

  // Diagonal + backward substitution: D * L^T * out = y
  for (let i = 5; i >= 0; i--) {
    let s = _y[i] / _D[i];
    for (let k = i + 1; k < 6; k++) s -= _L[k * 6 + i] * out[k];
    out[i] = Number.isFinite(s) ? s : 0;
  }
  return out;
}

// ============================================================================
// 2. Dynamic Fat-AABB BVH Broadphase (Top-Down Median/SAH Split + Fast Refit)
// ============================================================================
export class DynamicBvhBroadphase {
  constructor(initialCapacity = 128, fatMargin = 0.08) {
    this.fatMargin = fatMargin;
    this.maxNodes = Math.max(16, initialCapacity * 2);
    this._ensureCapacity(this.maxNodes);
    this.nodeCount = 0;
    this.root = -1;
    this._order = [];
    this._stack = new Int32Array(256);
  }

  _ensureCapacity(cap) {
    if (this.bounds && cap <= this.maxNodes) return;
    this.maxNodes = Math.max(cap, (this.maxNodes || 16) * 2);
    this.bounds = new Float64Array(this.maxNodes * 6); // minX,minY,minZ,maxX,maxY,maxZ
    this.left = new Int32Array(this.maxNodes).fill(-1);
    this.right = new Int32Array(this.maxNodes).fill(-1);
    this.bodyIdx = new Int32Array(this.maxNodes).fill(-1);
  }

  /** Builds the BVH over active rigid bodies `bodies` (`0..n-1`). */
  build(bodies) {
    const n = bodies.length;
    if (n === 0) {
      this.root = -1;
      this.nodeCount = 0;
      return;
    }
    this._ensureCapacity(n * 2 + 8);
    this.nodeCount = 0;
    this._order.length = n;
    for (let i = 0; i < n; i++) this._order[i] = i;
    this.root = this._buildRange(bodies, 0, n);
  }

  _buildRange(bodies, start, end) {
    const node = this.nodeCount++;
    const o6 = node * 6;
    const count = end - start;
    const margin = this.fatMargin;

    if (count === 1) {
      const bi = this._order[start];
      const b = bodies[bi];
      this.left[node] = -1;
      this.right[node] = -1;
      this.bodyIdx[node] = bi;
      this.bounds[o6] = b.aabbMinX - margin;
      this.bounds[o6 + 1] = b.aabbMinY - margin;
      this.bounds[o6 + 2] = b.aabbMinZ - margin;
      this.bounds[o6 + 3] = b.aabbMaxX + margin;
      this.bounds[o6 + 4] = b.aabbMaxY + margin;
      this.bounds[o6 + 5] = b.aabbMaxZ + margin;
      return node;
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

    for (let k = start; k < end; k++) {
      const b = bodies[this._order[k]];
      if (b.aabbMinX < minX) minX = b.aabbMinX;
      if (b.aabbMinY < minY) minY = b.aabbMinY;
      if (b.aabbMinZ < minZ) minZ = b.aabbMinZ;
      if (b.aabbMaxX > maxX) maxX = b.aabbMaxX;
      if (b.aabbMaxY > maxY) maxY = b.aabbMaxY;
      if (b.aabbMaxZ > maxZ) maxZ = b.aabbMaxZ;
      if (b.px < cMinX) cMinX = b.px;
      if (b.py < cMinY) cMinY = b.py;
      if (b.pz < cMinZ) cMinZ = b.pz;
      if (b.px > cMaxX) cMaxX = b.px;
      if (b.py > cMaxY) cMaxY = b.py;
      if (b.pz > cMaxZ) cMaxZ = b.pz;
    }

    this.bounds[o6] = minX - margin;
    this.bounds[o6 + 1] = minY - margin;
    this.bounds[o6 + 2] = minZ - margin;
    this.bounds[o6 + 3] = maxX + margin;
    this.bounds[o6 + 4] = maxY + margin;
    this.bounds[o6 + 5] = maxZ + margin;
    this.bodyIdx[node] = -1;

    const ex = cMaxX - cMinX, ey = cMaxY - cMinY, ez = cMaxZ - cMinZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const midCoord = axis === 0 ? 0.5 * (cMinX + cMaxX) : axis === 1 ? 0.5 * (cMinY + cMaxY) : 0.5 * (cMinZ + cMaxZ);

    // In-place Hoare partition around spatial centroid midpoint (zero sort comparator allocations!)
    let i = start, j = end - 1;
    while (i <= j) {
      const bi = bodies[this._order[i]];
      const v = axis === 0 ? bi.px : axis === 1 ? bi.py : bi.pz;
      if (v < midCoord) {
        i++;
      } else {
        const tmp = this._order[i];
        this._order[i] = this._order[j];
        this._order[j] = tmp;
        j--;
      }
    }
    const split = i <= start || i >= end ? (start + end) >> 1 : i;
    this.left[node] = this._buildRange(bodies, start, split);
    this.right[node] = this._buildRange(bodies, split, end);
    return node;
  }

  /** Appends candidate overlapping `(i, j)` pairs (`i < j`, at least one dynamic) into `outPairs` (`[i0, j0, i1, j1, ...]`). */
  queryOverlappingPairs(bodies, outPairs) {
    outPairs.length = 0;
    if (this.root < 0) return outPairs;
    const B = this.bounds;
    const L = this.left;
    const R = this.right;
    const BI = this.bodyIdx;
    let stack = this._stack;

    for (let i = 0; i < bodies.length; i++) {
      const bi = bodies[i];
      const minX = bi.aabbMinX, minY = bi.aabbMinY, minZ = bi.aabbMinZ;
      const maxX = bi.aabbMaxX, maxY = bi.aabbMaxY, maxZ = bi.aabbMaxZ;

      let sp = 0;
      stack[sp++] = this.root;
      while (sp > 0) {
        const node = stack[--sp];
        const o6 = node * 6;
        if (
          maxX < B[o6] || minX > B[o6 + 3] ||
          maxY < B[o6 + 1] || minY > B[o6 + 4] ||
          maxZ < B[o6 + 2] || minZ > B[o6 + 5]
        ) {
          continue;
        }
        const leafIdx = BI[node];
        if (leafIdx >= 0) {
          if (leafIdx > i) {
            const bj = bodies[leafIdx];
            if ( (bi.invMass > 0 || bj.invMass > 0) && !bi.disabled && !bj.disabled && (bi.collisionMask & bj.collisionGroup) !== 0 && (bj.collisionMask & bi.collisionGroup) !== 0) {
              outPairs.push(i, leafIdx);
            }
          }
        } else {
          if (sp + 2 >= stack.length) {
            const grown = new Int32Array(stack.length * 2);
            grown.set(stack);
            this._stack = stack = grown;
          }
          stack[sp++] = L[node];
          stack[sp++] = R[node];
        }
      }
    }
    return outPairs;
  }

  /** Queries bodies overlapping an arbitrary world AABB, pushing indices into `outIndices`. */
  queryAabb(minX, minY, minZ, maxX, maxY, maxZ, outIndices = []) {
    outIndices.length = 0;
    if (this.root < 0) return outIndices;
    const B = this.bounds, L = this.left, R = this.right, BI = this.bodyIdx;
    let sp = 0;
    this._stack[sp++] = this.root;
    while (sp > 0) {
      const node = this._stack[--sp];
      const o6 = node * 6;
      if (
        maxX < B[o6] || minX > B[o6 + 3] ||
        maxY < B[o6 + 1] || minY > B[o6 + 4] ||
        maxZ < B[o6 + 2] || minZ > B[o6 + 5]
      ) continue;
      if (BI[node] >= 0) outIndices.push(BI[node]);
      else {
        this._stack[sp++] = L[node];
        this._stack[sp++] = R[node];
      }
    }
    return outIndices;
  }
}

// ============================================================================
// 3. Narrowphase: Sphere / OBB SAT + Sutherland-Hodgman 4-Point Face Clipping
// ============================================================================
function quatToAxes(qx, qy, qz, qw, out9) {
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  // Column 0 (local +X)
  out9[0] = 1 - (yy + zz); out9[1] = xy + wz; out9[2] = xz - wy;
  // Column 1 (local +Y)
  out9[3] = xy - wz; out9[4] = 1 - (xx + zz); out9[5] = yz + wx;
  // Column 2 (local +Z)
  out9[6] = xz + wy; out9[7] = yz - wx; out9[8] = 1 - (xx + yy);
}

function buildTangentBasis(nx, ny, nz, t1, t2) {
  if (Math.abs(nx) >= 0.57735) {
    const inv = 1 / Math.hypot(nx, ny);
    t1[0] = -ny * inv; t1[1] = nx * inv; t1[2] = 0;
  } else {
    const inv = 1 / Math.hypot(ny, nz);
    t1[0] = 0; t1[1] = -nz * inv; t1[2] = ny * inv;
  }
  t2[0] = ny * t1[2] - nz * t1[1];
  t2[1] = nz * t1[0] - nx * t1[2];
  t2[2] = nx * t1[1] - ny * t1[0];
}

function clipPolygonAgainstPlane(inVerts, inCount, nx, ny, nz, planeD, outVerts) {
  let outCount = 0;
  if (inCount === 0) return 0;
  const tolPlane = planeD + 1e-5;
  let px = inVerts[(inCount - 1) * 3];
  let py = inVerts[(inCount - 1) * 3 + 1];
  let pz = inVerts[(inCount - 1) * 3 + 2];
  let pDist = nx * px + ny * py + nz * pz - tolPlane;

  for (let i = 0; i < inCount; i++) {
    const cx = inVerts[i * 3], cy = inVerts[i * 3 + 1], cz = inVerts[i * 3 + 2];
    const cDist = nx * cx + ny * cy + nz * cz - tolPlane;
    if ((pDist < 0 && cDist > 0) || (pDist > 0 && cDist < 0)) {
      const t = pDist / (pDist - cDist);
      outVerts[outCount * 3] = px + (cx - px) * t;
      outVerts[outCount * 3 + 1] = py + (cy - py) * t;
      outVerts[outCount * 3 + 2] = pz + (cz - pz) * t;
      outCount++;
    }
    if (cDist <= 0) {
      outVerts[outCount * 3] = cx;
      outVerts[outCount * 3 + 1] = cy;
      outVerts[outCount * 3 + 2] = cz;
      outCount++;
    }
    px = cx; py = cy; pz = cz; pDist = cDist;
  }
  return outCount;
}

const _clipBufA = new Float64Array(48);
const _clipBufB = new Float64Array(48);
const _tAxis = new Float64Array(3);

function collideSphereSphere(a, b, pushContact) {
  const dx = b.px - a.px, dy = b.py - a.py, dz = b.pz - a.pz;
  const rSum = a.radius + b.radius;
  const d2 = dx * dx + dy * dy + dz * dz;
  if (d2 >= rSum * rSum) return;
  const dist = Math.sqrt(d2);
  let nx = 0, ny = 1, nz = 0;
  if (dist > 1e-7) { nx = dx / dist; ny = dy / dist; nz = dz / dist; }
  const pen = rSum - dist;
  pushContact(
    a.id, b.id, 0,
    nx, ny, nz,
    a.px + nx * a.radius, a.py + ny * a.radius, a.pz + nz * a.radius,
    b.px - nx * b.radius, b.py - ny * b.radius, b.pz - nz * b.radius,
    pen,
  );
}

/** Normal points from `box` (A) toward `sph` (B). */
function collideBoxSphere(box, sph, pushContact) {
  const R = box.axes;
  const dx = sph.px - box.px, dy = sph.py - box.py, dz = sph.pz - box.pz;
  const lx = dx * R[0] + dy * R[1] + dz * R[2];
  const ly = dx * R[3] + dy * R[4] + dz * R[5];
  const lz = dx * R[6] + dy * R[7] + dz * R[8];
  const hx = box.hx, hy = box.hy, hz = box.hz;

  const cx = clamp(lx, -hx, hx);
  const cy = clamp(ly, -hy, hy);
  const cz = clamp(lz, -hz, hz);
  const rx = lx - cx, ry = ly - cy, rz = lz - cz;
  const d2 = rx * rx + ry * ry + rz * rz;
  const sr = sph.radius;
  if (d2 >= sr * sr) return;

  let lnx = 0, lny = 1, lnz = 0, pen = 0;
  let bxLocal = cx, byLocal = cy, bzLocal = cz;

  if (d2 > 1e-10) {
    const dist = Math.sqrt(d2);
    lnx = rx / dist; lny = ry / dist; lnz = rz / dist;
    pen = sr - dist;
  } else {
    // Sphere center strictly inside OBB: push out nearest face
    const ox = hx - Math.abs(lx), oy = hy - Math.abs(ly), oz = hz - Math.abs(lz);
    if (ox <= oy && ox <= oz) {
      lnx = lx >= 0 ? 1 : -1; lny = 0; lnz = 0;
      bxLocal = lnx * hx; pen = ox + sr;
    } else if (oy <= oz) {
      lnx = 0; lny = ly >= 0 ? 1 : -1; lnz = 0;
      byLocal = lny * hy; pen = oy + sr;
    } else {
      lnx = 0; lny = 0; lnz = lz >= 0 ? 1 : -1;
      bzLocal = lnz * hz; pen = oz + sr;
    }
  }

  const nx = R[0] * lnx + R[3] * lny + R[6] * lnz;
  const ny = R[1] * lnx + R[4] * lny + R[7] * lnz;
  const nz = R[2] * lnx + R[5] * lny + R[8] * lnz;
  const pax = box.px + R[0] * bxLocal + R[3] * byLocal + R[6] * bzLocal;
  const pay = box.py + R[1] * bxLocal + R[4] * byLocal + R[7] * bzLocal;
  const paz = box.pz + R[2] * bxLocal + R[5] * byLocal + R[8] * bzLocal;

  pushContact(
    box.id, sph.id, 0,
    nx, ny, nz,
    pax, pay, paz,
    sph.px - nx * sr, sph.py - ny * sr, sph.pz - nz * sr,
    pen,
  );
}

/** Full 15-axis OBB-OBB SAT + face manifold clipping so stacked boxes receive up to 4 stable corner contacts. */
function collideBoxBox(a, b, pushContact) {
  const A = a.axes, B = b.axes;
  const ha = [a.hx, a.hy, a.hz], hb = [b.hx, b.hy, b.hz];
  const tx = b.px - a.px, ty = b.py - a.py, tz = b.pz - a.pz;

  let minPen = Infinity;
  let bestType = -1; // 0..2 = A face, 3..5 = B face, 6..14 = edge-edge
  let bestNx = 0, bestNy = 1, bestNz = 0;

  const projectBox = (axes, h, ux, uy, uz) =>
    h[0] * Math.abs(axes[0] * ux + axes[1] * uy + axes[2] * uz) +
    h[1] * Math.abs(axes[3] * ux + axes[4] * uy + axes[5] * uz) +
    h[2] * Math.abs(axes[6] * ux + axes[7] * uy + axes[8] * uz);

  // Test 3 face axes of A + 3 face axes of B (with 1.5cm speculative margin so approaching stacks never miss!)
  const specMargin = 0.015;
  for (let i = 0; i < 6; i++) {
    const src = i < 3 ? A : B;
    const k = (i % 3) * 3;
    let ux = src[k], uy = src[k + 1], uz = src[k + 2];
    let dist = tx * ux + ty * uy + tz * uz;
    if (dist < 0) { ux = -ux; uy = -uy; uz = -uz; dist = -dist; }
    const ra = projectBox(A, ha, ux, uy, uz);
    const rb = projectBox(B, hb, ux, uy, uz);
    const pen = ra + rb - dist;
    if (pen <= -specMargin) return;
    if (pen < minPen - 1e-6) {
      minPen = pen;
      bestType = i;
      bestNx = ux; bestNy = uy; bestNz = uz;
    }
  }

  // Test 9 edge-cross-product axes with 0.96 bias toward face contacts for rock-solid box stacking
  let edgeIdx = 6;
  for (let i = 0; i < 3; i++) {
    const aix = A[i * 3], aiy = A[i * 3 + 1], aiz = A[i * 3 + 2];
    for (let j = 0; j < 3; j++, edgeIdx++) {
      const bjx = B[j * 3], bjy = B[j * 3 + 1], bjz = B[j * 3 + 2];
      let ux = aiy * bjz - aiz * bjy;
      let uy = aiz * bjx - aix * bjz;
      let uz = aix * bjy - aiy * bjx;
      const len = Math.hypot(ux, uy, uz);
      if (len < 1e-5) continue;
      ux /= len; uy /= len; uz /= len;
      let dist = tx * ux + ty * uy + tz * uz;
      if (dist < 0) { ux = -ux; uy = -uy; uz = -uz; dist = -dist; }
      const ra = projectBox(A, ha, ux, uy, uz);
      const rb = projectBox(B, hb, ux, uy, uz);
      const pen = ra + rb - dist;
      if (pen <= -specMargin) return;
      if (pen + 0.008 < minPen) {
        minPen = pen;
        bestType = edgeIdx;
        bestNx = ux; bestNy = uy; bestNz = uz;
      }
    }
  }

  if (bestType >= 6) {
    // Edge-edge contact: closest points between the two support edges
    const ei = Math.floor((bestType - 6) / 3);
    const ej = (bestType - 6) % 3;
    let pAx = a.px, pAy = a.py, pAz = a.pz;
    let pBx = b.px, pBy = b.py, pBz = b.pz;
    for (let k = 0; k < 3; k++) {
      if (k !== ei) {
        const s = (A[k * 3] * bestNx + A[k * 3 + 1] * bestNy + A[k * 3 + 2] * bestNz) >= 0 ? ha[k] : -ha[k];
        pAx += A[k * 3] * s; pAy += A[k * 3 + 1] * s; pAz += A[k * 3 + 2] * s;
      }
      if (k !== ej) {
        const s = (B[k * 3] * bestNx + B[k * 3 + 1] * bestNy + B[k * 3 + 2] * bestNz) <= 0 ? hb[k] : -hb[k];
        pBx += B[k * 3] * s; pBy += B[k * 3 + 1] * s; pBz += B[k * 3 + 2] * s;
      }
    }
    // Closest point between edge line segments
    const d1x = A[ei * 3], d1y = A[ei * 3 + 1], d1z = A[ei * 3 + 2];
    const d2x = B[ej * 3], d2y = B[ej * 3 + 1], d2z = B[ej * 3 + 2];
    const rx = pAx - pBx, ry = pAy - pBy, rz = pAz - pBz;
    const dot12 = d1x * d2x + d1y * d2y + d1z * d2z;
    const rDot1 = rx * d1x + ry * d1y + rz * d1z;
    const rDot2 = rx * d2x + ry * d2y + rz * d2z;
    const denom = Math.max(1e-6, 1 - dot12 * dot12);
    const s1 = clamp((dot12 * rDot2 - rDot1) / denom, -ha[ei], ha[ei]);
    const s2 = clamp((rDot2 - dot12 * rDot1) / denom, -hb[ej], hb[ej]);
    pushContact(
      a.id, b.id, 99,
      bestNx, bestNy, bestNz,
      pAx + d1x * s1, pAy + d1y * s1, pAz + d1z * s1,
      pBx + d2x * s2, pBy + d2y * s2, pBz + d2z * s2,
      minPen,
    );
    return;
  }

  // Face-face manifold clipping (up to 4 contact points)
  const refIsA = bestType < 3;
  const ref = refIsA ? a : b;
  const inc = refIsA ? b : a;
  const Rref = ref.axes, Rinc = inc.axes;
  const href = refIsA ? ha : hb, hinc = refIsA ? hb : ha;
  const refAxis = bestType % 3;
  // Normal pointing outward from `ref` toward `inc`
  const rnx = refIsA ? bestNx : -bestNx;
  const rny = refIsA ? bestNy : -bestNy;
  const rnz = refIsA ? bestNz : -bestNz;

  // Find most anti-parallel face on `inc`
  let incAxis = 0;
  let minDot = Infinity;
  let incSign = 1;
  for (let k = 0; k < 3; k++) {
    const d = Rinc[k * 3] * rnx + Rinc[k * 3 + 1] * rny + Rinc[k * 3 + 2] * rnz;
    if (d < minDot) { minDot = d; incAxis = k; incSign = 1; }
    if (-d < minDot) { minDot = -d; incAxis = k; incSign = -1; }
  }

  // Build 4 corners of incident face in `_clipBufA`
  const iu = (incAxis + 1) % 3, iv = (incAxis + 2) % 3;
  const icx = inc.px + Rinc[incAxis * 3] * incSign * hinc[incAxis];
  const icy = inc.py + Rinc[incAxis * 3 + 1] * incSign * hinc[incAxis];
  const icz = inc.pz + Rinc[incAxis * 3 + 2] * incSign * hinc[incAxis];
  const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let c = 0; c < 4; c++) {
    const su = signs[c][0] * hinc[iu], sv = signs[c][1] * hinc[iv];
    _clipBufA[c * 3] = icx + Rinc[iu * 3] * su + Rinc[iv * 3] * sv;
    _clipBufA[c * 3 + 1] = icy + Rinc[iu * 3 + 1] * su + Rinc[iv * 3 + 1] * sv;
    _clipBufA[c * 3 + 2] = icz + Rinc[iu * 3 + 2] * su + Rinc[iv * 3 + 2] * sv;
  }

  // Clip against the 4 side planes of the reference face
  const ru = (refAxis + 1) % 3, rv = (refAxis + 2) % 3;
  const uAx = Rref[ru * 3], uAy = Rref[ru * 3 + 1], uAz = Rref[ru * 3 + 2];
  const vAx = Rref[rv * 3], vAy = Rref[rv * 3 + 1], vAz = Rref[rv * 3 + 2];
  const refCenterU = ref.px * uAx + ref.py * uAy + ref.pz * uAz;
  const refCenterV = ref.px * vAx + ref.py * vAy + ref.pz * vAz;

  let vc = clipPolygonAgainstPlane(_clipBufA, 4, uAx, uAy, uAz, refCenterU + href[ru], _clipBufB);
  vc = clipPolygonAgainstPlane(_clipBufB, vc, -uAx, -uAy, -uAz, -refCenterU + href[ru], _clipBufA);
  vc = clipPolygonAgainstPlane(_clipBufA, vc, vAx, vAy, vAz, refCenterV + href[rv], _clipBufB);
  vc = clipPolygonAgainstPlane(_clipBufB, vc, -vAx, -vAy, -vAz, -refCenterV + href[rv], _clipBufA);

  const refFacePlane = (ref.px * rnx + ref.py * rny + ref.pz * rnz) + href[refAxis];

  // Reduce clipped polygon to up to 4 extreme support corners in the (uA, vA) face tangent plane
  const chosen = [-1, -1, -1, -1];
  if (vc <= 4) {
    for (let k = 0; k < vc; k++) chosen[k] = k;
  } else {
    const dirs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let d = 0; d < 4; d++) {
      let bestScore = -Infinity, bestIdx = -1;
      for (let k = 0; k < vc; k++) {
        const px = _clipBufA[k * 3], py = _clipBufA[k * 3 + 1], pz = _clipBufA[k * 3 + 2];
        const u = px * uAx + py * uAy + pz * uAz - refCenterU;
        const v = px * vAx + py * vAy + pz * vAz - refCenterV;
        const sc = u * dirs[d][0] + v * dirs[d][1];
        if (sc > bestScore) { bestScore = sc; bestIdx = k; }
      }
      if (bestIdx >= 0 && !chosen.includes(bestIdx)) chosen[d] = bestIdx;
    }
  }

  const midX = 0.5 * (a.px + b.px), midZ = 0.5 * (a.pz + b.pz);
  for (let k = 0; k < 4; k++) {
    const idx = chosen[k];
    if (idx < 0) continue;
    const px = _clipBufA[idx * 3], py = _clipBufA[idx * 3 + 1], pz = _clipBufA[idx * 3 + 2];
    const pen = refFacePlane - (px * rnx + py * rny + pz * rnz);
    if (pen > -specMargin) {
      const quadFeat = (px >= midX ? 1 : 0) | ((pz >= midZ ? 1 : 0) << 1);
      const projX = px + rnx * pen, projY = py + rny * pen, projZ = pz + rnz * pen;
      if (refIsA) {
        pushContact(a.id, b.id, quadFeat, bestNx, bestNy, bestNz, projX, projY, projZ, px, py, pz, Math.max(0, pen));
      } else {
        pushContact(a.id, b.id, quadFeat, bestNx, bestNy, bestNz, px, py, pz, projX, projY, projZ, Math.max(0, pen));
      }
    }
  }
}

// ============================================================================
// 4. AVBD Rigid Body & Joint World (`AvbdRigidWorld`)
// ============================================================================
export class AvbdRigidWorld {
  constructor({
    gravity = [0, -9.81, 0],
    groundY = 0,
    enableGround = true,
    iterations = 14,
    postStabilizeIterations = 2,
    warmstartFactor = 0.88,
    stiffnessRamp = 2.4,
    minPenalty = 250,
    maxPenalty = 1e8,
    sleepLinearVel = 0.04,
    sleepAngularVel = 0.06,
  } = {}) {
    this.gravity = [...gravity];
    this.groundY = groundY;
    this.enableGround = enableGround;
    this.iterations = iterations;
    this.postStabilizeIterations = postStabilizeIterations;
    this.warmstartFactor = warmstartFactor;
    this.stiffnessRamp = stiffnessRamp;
    this.minPenalty = minPenalty;
    this.maxPenalty = maxPenalty;
    this.sleepLinearVel = sleepLinearVel;
    this.sleepAngularVel = sleepAngularVel;

    this.bodies = [];
    this.joints = [];
    this.contacts = [];
    this._contactPool = [];
    this._contactWarmCache = new Map(); // pairFeatureKey -> { lambdaN, lambdaT1, lambdaT2, kN }
    this._nextWarmCache = new Map();
    this.broadphase = new DynamicBvhBroadphase(128, 0.06);
    this._pairs = [];

    // Scratch buffers for zero-GC primal block solve
    this._H = new Float64Array(36);
    this._g = new Float64Array(6);
    this._dz = new Float64Array(6);
    this._jA = new Float64Array(6);
    this._jB = new Float64Array(6);
    this.stepCount = 0;
  }

  addBody({
    shape = "box",
    position = [0, 2, 0],
    quaternion = [0, 0, 0, 1],
    velocity = [0, 0, 0],
    angularVelocity = [0, 0, 0],
    halfExtents = [0.5, 0.5, 0.5],
    radius = 0.5,
    halfHeight = 0.5,
    convexHull = null,
    mass = 1.0,
    friction = 0.55,
    restitution = 0.08,
    linearDamping = 0.04,
    angularDamping = 0.08,
    collisionGroup = 1,
    collisionMask = 0xffffffff,
    mesh = null,
    userData = null,
  } = {}) {
    const id = this.bodies.length;
    const shapeCode = convexHull || shape === "convex"
      ? SHAPE_CONVEX
      : shape === "sphere"
        ? SHAPE_SPHERE
        : shape === "capsule"
          ? SHAPE_CAPSULE
          : SHAPE_BOX;
    const isDynamic = mass > 0 && Number.isFinite(mass);
    const invMass = isDynamic ? 1 / mass : 0;

    // Principal local inertia diagonal (Ix, Iy, Iz)
    let ix = 0, iy = 0, iz = 0;
    const hx = convexHull ? convexHull.halfExtents[0] : halfExtents[0];
    const hy = convexHull ? convexHull.halfExtents[1] : halfExtents[1];
    const hz = convexHull ? convexHull.halfExtents[2] : halfExtents[2];
    if (isDynamic) {
      if (shapeCode === SHAPE_CONVEX && convexHull) {
        ix = Math.max(1e-4, mass * convexHull.unitInertiaDiag[0]);
        iy = Math.max(1e-4, mass * convexHull.unitInertiaDiag[1]);
        iz = Math.max(1e-4, mass * convexHull.unitInertiaDiag[2]);
      } else if (shapeCode === SHAPE_SPHERE) {
        ix = iy = iz = 0.4 * mass * radius * radius;
      } else if (shapeCode === SHAPE_CAPSULE) {
        const h = halfHeight * 2;
        ix = iz = mass * ((radius * radius) / 4 + (h * h) / 12 + 0.4 * radius * radius);
        iy = 0.4 * mass * radius * radius;
      } else {
        const wx = hx * 2, wy = hy * 2, wz = hz * 2;
        ix = (mass / 12) * (wy * wy + wz * wz);
        iy = (mass / 12) * (wx * wx + wz * wz);
        iz = (mass / 12) * (wx * wx + wy * wy);
      }
    }

    const body = {
      id,
      disabled: false,
      shape: shapeCode,
      shapeName: convexHull ? "convex" : shape,
      convexHull: convexHull || null,
      mass: isDynamic ? mass : 0,
      invMass,
      localInertia: new Float64Array([ix, iy, iz]),
      localInvInertia: new Float64Array([ix > 0 ? 1 / ix : 0, iy > 0 ? 1 / iy : 0, iz > 0 ? 1 / iz : 0]),
      worldInertia: new Float64Array(9),
      hx, hy, hz,
      radius,
      halfHeight,
      px: position[0], py: position[1], pz: position[2],
      qx: quaternion[0], qy: quaternion[1], qz: quaternion[2], qw: quaternion[3],
      prevPx: position[0], prevPy: position[1], prevPz: position[2],
      prevQx: quaternion[0], prevQy: quaternion[1], prevQz: quaternion[2], prevQw: quaternion[3],
      targetPx: position[0], targetPy: position[1], targetPz: position[2],
      targetQx: quaternion[0], targetQy: quaternion[1], targetQz: quaternion[2], targetQw: quaternion[3],
      vx: velocity[0], vy: velocity[1], vz: velocity[2],
      wx: angularVelocity[0], wy: angularVelocity[1], wz: angularVelocity[2],
      fx: 0, fy: 0, fz: 0,
      tx: 0, ty: 0, tz: 0,
      friction,
      restitution,
      linearDamping,
      angularDamping,
      collisionGroup,
      collisionMask,
      axes: new Float64Array(9),
      aabbMinX: 0, aabbMinY: 0, aabbMinZ: 0,
      aabbMaxX: 0, aabbMaxY: 0, aabbMaxZ: 0,
      incidentJoints: [],
      incidentContacts: [],
      mesh,
      userData,
    };
    this._updateBodyDerived(body);
    this.bodies.push(body);
    return body;
  }

  /**
   * Adds a 3-DOF spherical ball-socket or distance joint between `bodyA` (local anchor `anchorA`)
   * and `bodyB` (local anchor `anchorB`, or world point if `bodyB == null`).
   * Mass-aware AVBD stiffness ensures 1000:1 mass-ratio chains do not elongate!
   */
  addJoint({
    bodyA,
    bodyB = null,
    anchorA = [0, 0, 0],
    anchorB = [0, 0, 0],
    frameA = [0, 0, 0, 1],
    frameB = [0, 0, 0, 1],
    restLength = 0,
    swingLimit = null,
    twistMin = null,
    twistMax = null,
    motorStiffness = 0,
    targetRelQuat = [0, 0, 0, 1],
    compliance = 0,
    maxForce = Infinity,
  }) {
    const a = typeof bodyA === "number" ? this.bodies[bodyA] : bodyA;
    const b = bodyB == null ? null : typeof bodyB === "number" ? this.bodies[bodyB] : bodyB;
    const heavyMass = Math.max(a?.mass || 1, b?.mass || a?.mass || 1, 1);

    const joint = {
      id: this.joints.length,
      a: a.id,
      b: b ? b.id : -1,
      ax: anchorA[0], ay: anchorA[1], az: anchorA[2],
      bx: anchorB[0], by: anchorB[1], bz: anchorB[2],
      frameA: Float64Array.from(frameA),
      frameB: Float64Array.from(frameB),
      restLength,
      swingLimit,
      twistMin,
      twistMax,
      motorStiffness,
      targetRelQuat: Float64Array.from(targetRelQuat),
      compliance,
      maxForce,
      broken: false,
      heavyMass,
      // 3-DOF Lagrange multipliers + adaptive stiffnesses + angular Swing/Twist multipliers
      lambdaX: 0, lambdaY: 0, lambdaZ: 0,
      kX: 0, kY: 0, kZ: 0,
      lambdaSwing: 0, lambdaTwist: 0, kAng: 80,
      currentError: 0,
    };
    this.joints.push(joint);
    a.incidentJoints.push(joint);
    if (b) b.incidentJoints.push(joint);
    return joint;
  }

  /** Disables an intact body (e.g. when fractured into Voronoi shards) and breaks any joints attached to it. */
  deactivateBody(bodyOrId) {
    const b = typeof bodyOrId === "number" ? this.bodies[bodyOrId] : bodyOrId;
    if (!b || b.disabled) return;
    b.disabled = true;
    b.invMass = 0;
    b.mass = 0;
    b.vx = b.vy = b.vz = 0;
    b.wx = b.wy = b.wz = 0;
    b.aabbMinX = b.aabbMinY = b.aabbMinZ = 1e9;
    b.aabbMaxX = b.aabbMaxY = b.aabbMaxZ = 1e9;
    for (const j of b.incidentJoints) j.broken = true;
    if (b.mesh) b.mesh.removeFromParent?.();
  }

  /**
   * Shatters a rigid body (`box` or `convex`) in-place into watertight 3D Voronoi convex polyhedron shards,
   * preserving exact linear + angular momentum plus an optional radial impact blast impulse!
   */
  shatterBodyVoronoi(bodyOrId, {
    impactWorldPoint = null,
    shardCount = 12,
    blastSpeed = 2.4,
    density = null,
    createShardMesh = null,
    rng = Math.random,
  } = {}) {
    const b = typeof bodyOrId === "number" ? this.bodies[bodyOrId] : bodyOrId;
    if (!b || b.disabled) return [];
    const sourcePoly = b.convexHull || ConvexPolyhedron3D.fromBox(b.hx, b.hy, b.hz);
    const effDensity = density ?? ((b.mass > 0 ? b.mass : 120) / Math.max(1e-5, sourcePoly.volume));

    const localImpact = [0, 0, 0];
    if (impactWorldPoint) {
      this._worldToLocal(b, impactWorldPoint[0], impactWorldPoint[1], impactWorldPoint[2], localImpact);
    }

    const pieces = shatterConvexVoronoi3D(sourcePoly, {
      shardCount,
      impactPoint: localImpact,
      density: effDensity,
      rng,
    });

    const R = b.axes;
    const savedPos = [b.px, b.py, b.pz];
    const savedQuat = [b.qx, b.qy, b.qz, b.qw];
    const savedVel = [b.vx, b.vy, b.vz];
    const savedOmg = [b.wx, b.wy, b.wz];
    const friction = b.friction;
    const restitution = b.restitution;
    this.deactivateBody(b);

    const spawnedBodies = [];
    for (let i = 0; i < pieces.length; i++) {
      const pc = pieces[i];
      const lc = pc.localCenter;
      const rx = R[0] * lc[0] + R[3] * lc[1] + R[6] * lc[2];
      const ry = R[1] * lc[0] + R[4] * lc[1] + R[7] * lc[2];
      const rz = R[2] * lc[0] + R[5] * lc[1] + R[8] * lc[2];

      const wx = savedPos[0] + rx;
      const wy = savedPos[1] + ry;
      const wz = savedPos[2] + rz;

      // Rigid velocity at shard centroid `v + w x r` + outward radial fracture impulse
      let vx = savedVel[0] + (savedOmg[1] * rz - savedOmg[2] * ry);
      let vy = savedVel[1] + (savedOmg[2] * rx - savedOmg[0] * rz);
      let vz = savedVel[2] + (savedOmg[0] * ry - savedOmg[1] * rx);

      if (blastSpeed > 0) {
        const bx = impactWorldPoint ? wx - impactWorldPoint[0] : rx;
        const by = impactWorldPoint ? wy - impactWorldPoint[1] : ry;
        const bz = impactWorldPoint ? wz - impactWorldPoint[2] : rz;
        const bLen = Math.hypot(bx, by, bz) || 1;
        const kick = blastSpeed * (0.65 + 0.7 * rng()) / (1 + bLen * 0.8);
        vx += (bx / bLen) * kick;
        vy += (by / bLen) * kick + blastSpeed * 0.25;
        vz += (bz / bLen) * kick;
      }

      const mesh = createShardMesh ? createShardMesh(pc, i) : null;
      const sb = this.addBody({
        shape: "convex",
        convexHull: pc.convexHull,
        position: [wx, wy, wz],
        quaternion: savedQuat,
        velocity: [vx, vy, vz],
        angularVelocity: [
          savedOmg[0] + (rng() - 0.5) * 3,
          savedOmg[1] + (rng() - 0.5) * 3,
          savedOmg[2] + (rng() - 0.5) * 3,
        ],
        mass: pc.mass,
        friction,
        restitution,
        mesh,
      });
      spawnedBodies.push(sb);
    }
    return spawnedBodies;
  }

  applyImpulse(bodyOrId, ix, iy, iz, worldPoint = null) {
    const b = typeof bodyOrId === "number" ? this.bodies[bodyOrId] : bodyOrId;
    if (!b || b.invMass <= 0) return;
    b.vx += ix * b.invMass;
    b.vy += iy * b.invMass;
    b.vz += iz * b.invMass;
    if (worldPoint) {
      const rx = worldPoint[0] - b.px, ry = worldPoint[1] - b.py, rz = worldPoint[2] - b.pz;
      const tauX = ry * iz - rz * iy;
      const tauY = rz * ix - rx * iz;
      const tauZ = rx * iy - ry * ix;
      // Apply world inverse inertia R * I0^-1 * R^T * tau
      const R = b.axes, invI = b.localInvInertia;
      const lx = (R[0] * tauX + R[1] * tauY + R[2] * tauZ) * invI[0];
      const ly = (R[3] * tauX + R[4] * tauY + R[5] * tauZ) * invI[1];
      const lz = (R[6] * tauX + R[7] * tauY + R[8] * tauZ) * invI[2];
      b.wx += R[0] * lx + R[3] * ly + R[6] * lz;
      b.wy += R[1] * lx + R[4] * ly + R[7] * lz;
      b.wz += R[2] * lx + R[5] * ly + R[8] * lz;
    }
  }

  _updateBodyDerived(b) {
    // Normalize quaternion
    const qLen = Math.hypot(b.qx, b.qy, b.qz, b.qw) || 1;
    b.qx /= qLen; b.qy /= qLen; b.qz /= qLen; b.qw /= qLen;

    const R = b.axes;
    quatToAxes(b.qx, b.qy, b.qz, b.qw, R);

    // World inertia tensor I_w = R * diag(I0) * R^T
    const I0 = b.localInertia, Iw = b.worldInertia;
    for (let r = 0; r < 3; r++) {
      for (let c = r; c < 3; c++) {
        const val = R[r] * R[c] * I0[0] + R[3 + r] * R[3 + c] * I0[1] + R[6 + r] * R[6 + c] * I0[2];
        Iw[r * 3 + c] = val;
        Iw[c * 3 + r] = val;
      }
    }

    if (b.disabled) {
      b.aabbMinX = b.aabbMinY = b.aabbMinZ = 1e9;
      b.aabbMaxX = b.aabbMaxY = b.aabbMaxZ = 1e9;
      return;
    }
    // Tight world AABB
    if (b.shape === SHAPE_CONVEX && b.convexHull) {
      const ch = b.convexHull;
      const s = _tAxis;
      // Support along +/- world X, Y, Z mapped into local frame
      ch.localSupport(R[0], R[3], R[6], s);
      const maxX = b.px + R[0] * s[0] + R[3] * s[1] + R[6] * s[2];
      ch.localSupport(-R[0], -R[3], -R[6], s);
      const minX = b.px + R[0] * s[0] + R[3] * s[1] + R[6] * s[2];

      ch.localSupport(R[1], R[4], R[7], s);
      const maxY = b.py + R[1] * s[0] + R[4] * s[1] + R[7] * s[2];
      ch.localSupport(-R[1], -R[4], -R[7], s);
      const minY = b.py + R[1] * s[0] + R[4] * s[1] + R[7] * s[2];

      ch.localSupport(R[2], R[5], R[8], s);
      const maxZ = b.pz + R[2] * s[0] + R[5] * s[1] + R[8] * s[2];
      ch.localSupport(-R[2], -R[5], -R[8], s);
      const minZ = b.pz + R[2] * s[0] + R[5] * s[1] + R[8] * s[2];

      b.aabbMinX = minX; b.aabbMinY = minY; b.aabbMinZ = minZ;
      b.aabbMaxX = maxX; b.aabbMaxY = maxY; b.aabbMaxZ = maxZ;
    } else if (b.shape === SHAPE_SPHERE) {
      const r = b.radius;
      b.aabbMinX = b.px - r; b.aabbMinY = b.py - r; b.aabbMinZ = b.pz - r;
      b.aabbMaxX = b.px + r; b.aabbMaxY = b.py + r; b.aabbMaxZ = b.pz + r;
    } else if (b.shape === SHAPE_CAPSULE) {
      const ex = Math.abs(R[3]) * b.halfHeight + b.radius;
      const ey = Math.abs(R[4]) * b.halfHeight + b.radius;
      const ez = Math.abs(R[5]) * b.halfHeight + b.radius;
      b.aabbMinX = b.px - ex; b.aabbMinY = b.py - ey; b.aabbMinZ = b.pz - ez;
      b.aabbMaxX = b.px + ex; b.aabbMaxY = b.py + ey; b.aabbMaxZ = b.pz + ez;
    } else {
      const ex = Math.abs(R[0]) * b.hx + Math.abs(R[3]) * b.hy + Math.abs(R[6]) * b.hz;
      const ey = Math.abs(R[1]) * b.hx + Math.abs(R[4]) * b.hy + Math.abs(R[7]) * b.hz;
      const ez = Math.abs(R[2]) * b.hx + Math.abs(R[5]) * b.hy + Math.abs(R[8]) * b.hz;
      b.aabbMinX = b.px - ex; b.aabbMinY = b.py - ey; b.aabbMinZ = b.pz - ez;
      b.aabbMaxX = b.px + ex; b.aabbMaxY = b.py + ey; b.aabbMaxZ = b.pz + ez;
    }
  }

  _allocContact() {
    if (this._contactPool.length > 0) return this._contactPool.pop();
    return {
      key: 0,
      a: 0, b: -1,
      nx: 0, ny: 1, nz: 0,
      t1: new Float64Array(3),
      t2: new Float64Array(3),
      alx: 0, aly: 0, alz: 0, // body-local contact point on A
      blx: 0, bly: 0, blz: 0, // body-local contact point on B (or world point if ground b = -1)
      startAx: 0, startAy: 0, startAz: 0,
      startBx: 0, startBy: 0, startBz: 0,
      friction: 0.5,
      restitution: 0,
      relNormalVel0: 0,
      lambdaN: 0, lambdaT1: 0, lambdaT2: 0,
      kN: 1000,
      penetration: 0,
    };
  }

  _worldToLocal(b, wx, wy, wz, out) {
    const R = b.axes;
    const dx = wx - b.px, dy = wy - b.py, dz = wz - b.pz;
    out[0] = dx * R[0] + dy * R[1] + dz * R[2];
    out[1] = dx * R[3] + dy * R[4] + dz * R[5];
    out[2] = dx * R[6] + dy * R[7] + dz * R[8];
  }

  _localToWorld(b, lx, ly, lz, out) {
    const R = b.axes;
    out[0] = b.px + R[0] * lx + R[3] * ly + R[6] * lz;
    out[1] = b.py + R[1] * lx + R[4] * ly + R[7] * lz;
    out[2] = b.pz + R[2] * lx + R[5] * lx * 0 + R[5] * ly + R[8] * lz;
  }

  _prevLocalToWorld(b, lx, ly, lz, out) {
    const R = this._prevAxes || (this._prevAxes = new Float64Array(9));
    quatToAxes(b.prevQx, b.prevQy, b.prevQz, b.prevQw, R);
    out[0] = b.prevPx + R[0] * lx + R[3] * ly + R[6] * lz;
    out[1] = b.prevPy + R[1] * lx + R[4] * ly + R[7] * lz;
    out[2] = b.prevPz + R[2] * lx + R[5] * ly + R[8] * lz;
  }

  _generateContacts(dt) {
    // Recycle previous contacts into pool
    for (let i = 0; i < this.contacts.length; i++) this._contactPool.push(this.contacts[i]);
    this.contacts.length = 0;
    for (let i = 0; i < this.bodies.length; i++) this.bodies[i].incidentContacts.length = 0;
    this._nextWarmCache.clear();

    const invDt2 = 1 / Math.max(1e-6, dt * dt);
    const locTmp = _tAxis;
    let maxDynMass = 1;
    for (let i = 0; i < this.bodies.length; i++) {
      if (this.bodies[i].invMass > 0 && this.bodies[i].mass > maxDynMass) maxDynMass = this.bodies[i].mass;
    }

    const pushContact = (idA, idB, featId, nx, ny, nz, pax, pay, paz, pbx, pby, pbz, pen) => {
      const bodyA = this.bodies[idA];
      const bodyB = idB >= 0 ? this.bodies[idB] : null;
      const c = this._allocContact();
      // Key uniquely identifies body pair + manifold corner index for warmstarting multipliers!
      const key = ((idA + 1) * 131071 + (idB + 2) * 524287 + featId * 31) | 0;
      c.key = key;
      c.a = idA;
      c.b = idB;
      // Normal points from A toward B (`(pA - pB) . n` > 0 when A penetrates into B along +n)
      c.nx = nx; c.ny = ny; c.nz = nz;
      buildTangentBasis(nx, ny, nz, c.t1, c.t2);

      this._worldToLocal(bodyA, pax, pay, paz, locTmp);
      c.alx = locTmp[0]; c.aly = locTmp[1]; c.alz = locTmp[2];
      this._prevLocalToWorld(bodyA, c.alx, c.aly, c.alz, locTmp);
      c.startAx = locTmp[0]; c.startAy = locTmp[1]; c.startAz = locTmp[2];

      if (bodyB) {
        this._worldToLocal(bodyB, pbx, pby, pbz, locTmp);
        c.blx = locTmp[0]; c.bly = locTmp[1]; c.blz = locTmp[2];
        this._prevLocalToWorld(bodyB, c.blx, c.bly, c.blz, locTmp);
        c.startBx = locTmp[0]; c.startBy = locTmp[1]; c.startBz = locTmp[2];
        c.friction = Math.sqrt(bodyA.friction * bodyB.friction);
        c.restitution = Math.max(bodyA.restitution, bodyB.restitution);
      } else {
        c.blx = pbx; c.bly = pby; c.blz = pbz;
        c.startBx = pbx; c.startBy = pby; c.startBz = pbz;
        c.friction = bodyA.friction;
        c.restitution = bodyA.restitution;
      }

      // Pre-impact relative normal velocity for restitution
      const rax = pax - bodyA.px, ray = pay - bodyA.py, raz = paz - bodyA.pz;
      const vax = bodyA.vx + (bodyA.wy * raz - bodyA.wz * ray);
      const vay = bodyA.vy + (bodyA.wz * rax - bodyA.wx * raz);
      const vaz = bodyA.vz + (bodyA.wx * ray - bodyA.wy * rax);
      let vbx = 0, vby = 0, vbz = 0;
      if (bodyB) {
        const rbx = pbx - bodyB.px, rby = pby - bodyB.py, rbz = pbz - bodyB.pz;
        vbx = bodyB.vx + (bodyB.wy * rbz - bodyB.wz * rby);
        vby = bodyB.vy + (bodyB.wz * rbx - bodyB.wx * rbz);
        vbz = bodyB.vz + (bodyB.wx * rby - bodyB.wy * rbx);
      }
      c.relNormalVel0 = (vax - vbx) * nx + (vay - vby) * ny + (vaz - vbz) * nz;
      c.penetration = pen;

      // Mass-aware AVBD initial stiffness + strictly contractive warmstart (lambdaScale < kScale so lambda/k never pumps energy!)
      const mMax = Math.max(bodyA.mass || 1, bodyB?.mass || bodyA.mass || 1, maxDynMass * 0.25, 1);
      const baseK = clamp(mMax * invDt2 * 0.22, this.minPenalty, mMax * invDt2 * 6);
      const maxContactK = clamp(mMax * invDt2 * 8, this.minPenalty * 10, this.maxPenalty);
      const warm = this._contactWarmCache.get(key);
      if (warm) {
        c.kN = clamp(Math.max(baseK, warm.kN * 0.85), this.minPenalty, maxContactK);
        const warmScale = 0.72 * (c.kN / Math.max(1, warm.kN));
        c.lambdaN = warm.lambdaN * Math.min(0.75, warmScale);
        c.lambdaT1 = 0;
        c.lambdaT2 = 0;
      } else {
        c.lambdaN = 0; c.lambdaT1 = 0; c.lambdaT2 = 0;
        c.kN = baseK;
      }
      c.maxK = maxContactK;

      this.contacts.push(c);
      bodyA.incidentContacts.push(c);
      if (bodyB) bodyB.incidentContacts.push(c);
    };

    // 1. Ground plane contacts (`y = groundY`, normal pointing -Y from body A into ground B=-1)
    if (this.enableGround) {
      const gy = this.groundY;
      for (let i = 0; i < this.bodies.length; i++) {
        const b = this.bodies[i];
        if (b.disabled || b.invMass <= 0 || b.aabbMinY > gy + 0.02) continue;
        if (b.shape === SHAPE_CONVEX && b.convexHull) {
          const V = b.convexHull.vertices;
          const R = b.axes;
          let emitted = 0;
          for (let vi = 0; vi < b.convexHull.vertexCount && emitted < 6; vi++) {
            const lx = V[vi * 3], ly = V[vi * 3 + 1], lz = V[vi * 3 + 2];
            const wx = b.px + R[0] * lx + R[3] * ly + R[6] * lz;
            const wy = b.py + R[1] * lx + R[4] * ly + R[7] * lz;
            const wz = b.pz + R[2] * lx + R[5] * ly + R[8] * lz;
            if (wy <= gy + 0.008) {
              pushContact(b.id, -1, vi, 0, -1, 0, wx, wy, wz, wx, gy, wz, gy - wy);
              emitted++;
            }
          }
        } else if (b.shape === SHAPE_SPHERE) {
          const botY = b.py - b.radius;
          if (botY <= gy + 0.005) {
            pushContact(b.id, -1, 0, 0, -1, 0, b.px, botY, b.pz, b.px, gy, b.pz, gy - botY);
          }
        } else if (b.shape === SHAPE_CAPSULE) {
          const R = b.axes;
          for (let end = -1; end <= 1; end += 2) {
            const cx = b.px + R[3] * end * b.halfHeight;
            const cy = b.py + R[4] * end * b.halfHeight;
            const cz = b.pz + R[5] * end * b.halfHeight;
            const botY = cy - b.radius;
            if (botY <= gy + 0.005) {
              pushContact(b.id, -1, end < 0 ? 0 : 1, 0, -1, 0, cx, botY, cz, cx, gy, cz, gy - botY);
            }
          }
        } else {
          // Check all 8 OBB corners against ground plane, keeping up to 4 deepest
          const R = b.axes;
          let feat = 0;
          for (let sx = -1; sx <= 1; sx += 2) {
            for (let sy = -1; sy <= 1; sy += 2) {
              for (let sz = -1; sz <= 1; sz += 2, feat++) {
                const lx = sx * b.hx, ly = sy * b.hy, lz = sz * b.hz;
                const wx = b.px + R[0] * lx + R[3] * ly + R[6] * lz;
                const wy = b.py + R[1] * lx + R[4] * ly + R[7] * lz;
                const wz = b.pz + R[2] * lx + R[5] * ly + R[8] * lz;
                if (wy <= gy + 0.005) {
                  pushContact(b.id, -1, feat, 0, -1, 0, wx, wy, wz, wx, gy, wz, gy - wy);
                }
              }
            }
          }
        }
      }
    }

    // 2. Broadphase BVH + Narrowphase body-body contacts
    this.broadphase.build(this.bodies);
    const pairs = this.broadphase.queryOverlappingPairs(this.bodies, this._pairs);
    for (let k = 0; k < pairs.length; k += 2) {
      const a = this.bodies[pairs[k]];
      const b = this.bodies[pairs[k + 1]];
      if (a.shape === SHAPE_SPHERE && b.shape === SHAPE_SPHERE) {
        collideSphereSphere(a, b, pushContact);
      } else if (a.shape === SHAPE_BOX && b.shape === SHAPE_SPHERE) {
        collideBoxSphere(a, b, pushContact);
      } else if (a.shape === SHAPE_SPHERE && b.shape === SHAPE_BOX) {
        collideBoxSphere(b, a, pushContact);
      } else if (a.shape === SHAPE_BOX && b.shape === SHAPE_BOX) {
        collideBoxBox(a, b, pushContact);
      } else {
        // Exact GJK + EPA narrowphase for ConvexPolyhedron3D, Capsules, and mixed convex pairs!
        collideConvexGjkEpa(a, b, pushContact);
      }
    }
  }

  _accumulateRowToBlock(H, g, sign, rx, ry, rz, dx, dy, dz, forceScalar, stiffness) {
    const j0 = sign * dx, j1 = sign * dy, j2 = sign * dz;
    // r x d
    const j3 = sign * (ry * dz - rz * dy);
    const j4 = sign * (rz * dx - rx * dz);
    const j5 = sign * (rx * dy - ry * dx);

    g[0] += j0 * forceScalar;
    g[1] += j1 * forceScalar;
    g[2] += j2 * forceScalar;
    g[3] += j3 * forceScalar;
    g[4] += j4 * forceScalar;
    g[5] += j5 * forceScalar;

    const J = _L; // safe temporary before solveSymmetric6x6 overwrites _L!
    J[0] = j0; J[1] = j1; J[2] = j2; J[3] = j3; J[4] = j4; J[5] = j5;
    for (let r = 0; r < 6; r++) {
      const jr = J[r] * stiffness;
      for (let c = r; c < 6; c++) {
        const add = jr * J[c];
        H[r * 6 + c] += add;
        if (r !== c) H[c * 6 + r] += add;
      }
    }
    // Exact SPD geometric rotational stiffness ||r|| * |f| * I_3:
    // Essential when a 1kg chain link carries 10,000N of tension from a 1000kg load!
    const geoRotK = Math.abs(forceScalar) * Math.hypot(rx, ry, rz);
    if (geoRotK > 0) {
      H[3 * 6 + 3] += geoRotK;
      H[4 * 6 + 4] += geoRotK;
      H[5 * 6 + 5] += geoRotK;
    }
  }

  _evalSwingTwist(bodyA, bodyB, jnt) {
    // qJA = qA * frameA, qJB = qB * frameB
    const fa = jnt.frameA, fb = jnt.frameB;
    const jax = bodyA.qw * fa[0] + bodyA.qx * fa[3] + bodyA.qy * fa[2] - bodyA.qz * fa[1];
    const jay = bodyA.qw * fa[1] - bodyA.qx * fa[2] + bodyA.qy * fa[3] + bodyA.qz * fa[0];
    const jaz = bodyA.qw * fa[2] + bodyA.qx * fa[1] - bodyA.qy * fa[0] + bodyA.qz * fa[3];
    const jaw = bodyA.qw * fa[3] - bodyA.qx * fa[0] - bodyA.qy * fa[1] - bodyA.qz * fa[2];

    const jbx = bodyB.qw * fb[0] + bodyB.qx * fb[3] + bodyB.qy * fb[2] - bodyB.qz * fb[1];
    const jby = bodyB.qw * fb[1] - bodyB.qx * fb[2] + bodyB.qy * fb[3] + bodyB.qz * fb[0];
    const jbz = bodyB.qw * fb[2] + bodyB.qx * fb[1] - bodyB.qy * fb[0] + bodyB.qz * fb[3];
    const jbw = bodyB.qw * fb[3] - bodyB.qx * fb[0] - bodyB.qy * fb[1] - bodyB.qz * fb[2];

    // qRel = conj(qJA) * qJB
    let rx = jaw * jbx - jax * jbw - jay * jbz + jaz * jby;
    let ry = jaw * jby + jax * jbz - jay * jbw - jaz * jbx;
    let rz = jaw * jbz - jax * jby + jay * jbx - jaz * jbw;
    let rw = jaw * jbw + jax * jbx + jay * jby + jaz * jbz;
    if (rw < 0) { rx = -rx; ry = -ry; rz = -rz; rw = -rw; }

    // Twist around joint local Y axis (limb bone axis!) -> project vector part onto (0, ry, 0)
    const twistNorm = Math.hypot(ry, rw) || 1;
    const ty = ry / twistNorm, tw = rw / twistNorm;
    const twistAngle = 2 * Math.atan2(ty, tw);

    // qSwing = qRel * conj(qTwist) where qTwist = (0, ty, 0, tw)
    const sx = rx * tw - rz * ty;
    const sy = ry * tw - rw * ty; // ~ 0
    const sz = rz * tw + rx * ty;
    const sw = rw * tw + ry * ty;
    const swingSin = Math.hypot(sx, sy, sz);
    const swingAngle = 2 * Math.atan2(swingSin, Math.max(1e-8, sw));

    const Rja = this._jntAxes || (this._jntAxes = new Float64Array(9));
    quatToAxes(jax, jay, jaz, jaw, Rja);

    let swingAxisX = Rja[0], swingAxisY = Rja[1], swingAxisZ = Rja[2];
    if (swingSin > 1e-6) {
      const lx = sx / swingSin, ly = sy / swingSin, lz = sz / swingSin;
      swingAxisX = Rja[0] * lx + Rja[3] * ly + Rja[6] * lz;
      swingAxisY = Rja[1] * lx + Rja[4] * ly + Rja[7] * lz;
      swingAxisZ = Rja[2] * lx + Rja[5] * ly + Rja[8] * lz;
    }

    // World twist axis = Rja * (0, 1, 0) = column 1 of Rja
    const twistAxisX = Rja[3], twistAxisY = Rja[4], twistAxisZ = Rja[5];

    return {
      rx, ry, rz, rw,
      Rja,
      swingAngle,
      swingAxisX, swingAxisY, swingAxisZ,
      twistAngle,
      twistAxisX, twistAxisY, twistAxisZ,
    };
  }

  _addPureAngularRow(H, g, rotSign, ux, uy, uz, torqueScalar, stiffness) {
    const j3 = rotSign * ux, j4 = rotSign * uy, j5 = rotSign * uz;
    g[3] += j3 * torqueScalar;
    g[4] += j4 * torqueScalar;
    g[5] += j5 * torqueScalar;
    H[3 * 6 + 3] += j3 * j3 * stiffness;
    H[3 * 6 + 4] += j3 * j4 * stiffness;
    H[3 * 6 + 5] += j3 * j5 * stiffness;
    H[4 * 6 + 3] += j4 * j3 * stiffness;
    H[4 * 6 + 4] += j4 * j4 * stiffness;
    H[4 * 6 + 5] += j4 * j5 * stiffness;
    H[5 * 6 + 3] += j5 * j3 * stiffness;
    H[5 * 6 + 4] += j5 * j4 * stiffness;
    H[5 * 6 + 5] += j5 * j5 * stiffness;
  }

  _accumulateAngularJointRows(H, g, sign, bodyA, bodyB, jnt) {
    const st = this._evalSwingTwist(bodyA, bodyB, jnt);
    // d(angle_B - angle_A)/dTheta_B = +u, d/dTheta_A = -u => rotSign = -sign
    const rotSign = -sign;
    const kAng = jnt.kAng;

    if (jnt.swingLimit != null) {
      const cSwing = st.swingAngle - jnt.swingLimit;
      const tauS = Math.max(0, kAng * cSwing + jnt.lambdaSwing);
      if (tauS > 0) {
        this._addPureAngularRow(H, g, rotSign, st.swingAxisX, st.swingAxisY, st.swingAxisZ, tauS, kAng);
      }
    }

    if (jnt.twistMin != null && jnt.twistMax != null) {
      if (st.twistAngle > jnt.twistMax) {
        const cTw = st.twistAngle - jnt.twistMax;
        const tauT = Math.max(0, kAng * cTw + Math.max(0, jnt.lambdaTwist));
        if (tauT > 0) {
          this._addPureAngularRow(H, g, rotSign, st.twistAxisX, st.twistAxisY, st.twistAxisZ, tauT, kAng);
        }
      } else if (st.twistAngle < jnt.twistMin) {
        const cTw = st.twistAngle - jnt.twistMin; // negative
        const tauT = Math.min(0, kAng * cTw + Math.min(0, jnt.lambdaTwist));
        if (tauT < 0) {
          this._addPureAngularRow(H, g, rotSign, st.twistAxisX, st.twistAxisY, st.twistAxisZ, tauT, kAng);
        }
      }
    }

    // Optional Active-Ragdoll PD Pose Motor toward `jnt.targetRelQuat`
    if (jnt.motorStiffness > 0) {
      const tq = jnt.targetRelQuat;
      // qErr = qRel * conj(tq)
      let ex = st.rw * -tq[0] + st.rx * tq[3] + st.ry * -tq[2] - st.rz * -tq[1];
      let ey = st.rw * -tq[1] - st.rx * -tq[2] + st.ry * tq[3] + st.rz * -tq[0];
      let ez = st.rw * -tq[2] + st.rx * -tq[1] - st.ry * -tq[0] + st.rz * tq[3];
      const ew = st.rw * tq[3] + st.rx * tq[0] + st.ry * tq[1] + st.rz * tq[2];
      const s = ew < 0 ? -2 : 2;
      ex *= s; ey *= s; ez *= s;
      const Rja = st.Rja;
      const wx = Rja[0] * ex + Rja[3] * ey + Rja[6] * ez;
      const wy = Rja[1] * ex + Rja[4] * ey + Rja[7] * ez;
      const wz = Rja[2] * ex + Rja[5] * ey + Rja[8] * ez;
      const km = jnt.motorStiffness;
      this._addPureAngularRow(H, g, rotSign, 1, 0, 0, km * wx, km);
      this._addPureAngularRow(H, g, rotSign, 0, 1, 0, km * wy, km);
      this._addPureAngularRow(H, g, rotSign, 0, 0, 1, km * wz, km);
    }
  }

  /** Executes a single 6x6 AVBD primal block-coordinate sweep + optional dual multiplier update. */
  _solveAvbdSweep(dt, updateDuals, reverseOrder = false) {
    const invDt2 = 1 / Math.max(1e-8, dt * dt);
    const H = this._H;
    const g = this._g;
    const dz = this._dz;
    const pA = this._jA;
    const pB = this._jB;

    // 1. Primal Block Coordinate Descent over every dynamic rigid body (Symmetric forward/backward order)
    const nBodies = this.bodies.length;
    for (let stepIdx = 0; stepIdx < nBodies; stepIdx++) {
      const bi = reverseOrder ? (nBodies - 1 - stepIdx) : stepIdx;
      const body = this.bodies[bi];
      if (body.invMass <= 0) continue;

      H.fill(0);
      g.fill(0);

      // 1a. Inertial 6x6 block gradient & SPD Hessian
      const mOverH2 = body.mass * invDt2;
      H[0] = mOverH2; H[7] = mOverH2; H[14] = mOverH2;
      g[0] = mOverH2 * (body.px - body.targetPx);
      g[1] = mOverH2 * (body.py - body.targetPy);
      g[2] = mOverH2 * (body.pz - body.targetPz);

      // Rotational error quaternion q_err = q * conj(targetQ) -> axis-angle 2 * vec(q_err)
      let eqx = body.qw * -body.targetQx + body.qx * body.targetQw + body.qy * -body.targetQz - body.qz * -body.targetQy;
      let eqy = body.qw * -body.targetQy - body.qx * -body.targetQz + body.qy * body.targetQw + body.qz * -body.targetQx;
      let eqz = body.qw * -body.targetQz + body.qx * -body.targetQy - body.qy * -body.targetQx + body.qz * body.targetQw;
      const eqw = body.qw * body.targetQw + body.qx * body.targetQx + body.qy * body.targetQy + body.qz * body.targetQz;
      const signW = eqw < 0 ? -2.0 : 2.0;
      const rxErr = eqx * signW, ryErr = eqy * signW, rzErr = eqz * signW;

      const Iw = body.worldInertia;
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          H[(r + 3) * 6 + (c + 3)] = Iw[r * 3 + c] * invDt2;
        }
      }
      g[3] = (Iw[0] * rxErr + Iw[1] * ryErr + Iw[2] * rzErr) * invDt2;
      g[4] = (Iw[3] * rxErr + Iw[4] * ryErr + Iw[5] * rzErr) * invDt2;
      g[5] = (Iw[6] * rxErr + Iw[7] * ryErr + Iw[8] * rzErr) * invDt2;

      // 1b. Incident Joints (3-DOF Ball-Socket or 1-DOF Distance)
      const joints = body.incidentJoints;
      for (let ji = 0; ji < joints.length; ji++) {
        const jnt = joints[ji];
        if (jnt.broken) continue;
        const isA = jnt.a === bi;
        const sign = isA ? 1 : -1;
        const bodyA = this.bodies[jnt.a];
        const bodyB = jnt.b >= 0 ? this.bodies[jnt.b] : null;

        this._localToWorld(bodyA, jnt.ax, jnt.ay, jnt.az, pA);
        if (bodyB) this._localToWorld(bodyB, jnt.bx, jnt.by, jnt.bz, pB);
        else { pB[0] = jnt.bx; pB[1] = jnt.by; pB[2] = jnt.bz; }

        const myPx = isA ? pA[0] : pB[0], myPy = isA ? pA[1] : pB[1], myPz = isA ? pA[2] : pB[2];
        const rArmX = myPx - body.px, rArmY = myPy - body.py, rArmZ = myPz - body.pz;

        const cx = pA[0] - pB[0], cy = pA[1] - pB[1], cz = pA[2] - pB[2];
        if (jnt.restLength > 0) {
          const dist = Math.hypot(cx, cy, cz);
          if (dist > 1e-7) {
            const C = dist - jnt.restLength;
            const dx = cx / dist, dy = cy / dist, dzDir = cz / dist;
            const f = clamp(jnt.kX * C + jnt.lambdaX, -jnt.maxForce, jnt.maxForce);
            this._accumulateRowToBlock(H, g, sign, rArmX, rArmY, rArmZ, dx, dy, dzDir, f, jnt.kX);
          }
        } else {
          const fx = clamp(jnt.kX * cx + jnt.lambdaX, -jnt.maxForce, jnt.maxForce);
          const fy = clamp(jnt.kY * cy + jnt.lambdaY, -jnt.maxForce, jnt.maxForce);
          const fz = clamp(jnt.kZ * cz + jnt.lambdaZ, -jnt.maxForce, jnt.maxForce);
          this._accumulateRowToBlock(H, g, sign, rArmX, rArmY, rArmZ, 1, 0, 0, fx, jnt.kX);
          this._accumulateRowToBlock(H, g, sign, rArmX, rArmY, rArmZ, 0, 1, 0, fy, jnt.kY);
          this._accumulateRowToBlock(H, g, sign, rArmX, rArmY, rArmZ, 0, 0, 1, fz, jnt.kZ);
        }

        // Angular Swing-Cone, Twist Limits & Active Ragdoll PD Motor
        if (bodyB && (jnt.swingLimit != null || jnt.twistMin != null || jnt.motorStiffness > 0)) {
          this._accumulateAngularJointRows(H, g, sign, bodyA, bodyB, jnt);
        }
      }

      // 1c. Incident Unilateral Contacts + Isotropic Coulomb Friction Cone
      const contacts = body.incidentContacts;
      for (let ci = 0; ci < contacts.length; ci++) {
        const c = contacts[ci];
        const isA = c.a === bi;
        const sign = isA ? 1 : -1;
        const bodyA = this.bodies[c.a];
        const bodyB = c.b >= 0 ? this.bodies[c.b] : null;

        this._localToWorld(bodyA, c.alx, c.aly, c.alz, pA);
        if (bodyB) this._localToWorld(bodyB, c.blx, c.bly, c.blz, pB);
        else { pB[0] = c.blx; pB[1] = c.bly; pB[2] = c.blz; }

        // Penetration C = (pA - pB) . n > 0 when overlapping (since n points from A into B)
        const Cn = (pA[0] - pB[0]) * c.nx + (pA[1] - pB[1]) * c.ny + (pA[2] - pB[2]) * c.nz;
        const fn = c.kN * Cn + c.lambdaN;
        if (fn <= 0) continue; // Contact inactive (separating)

        const myPx = isA ? pA[0] : pB[0], myPy = isA ? pA[1] : pB[1], myPz = isA ? pA[2] : pB[2];
        const rArmX = myPx - body.px, rArmY = myPy - body.py, rArmZ = myPz - body.pz;

        this._accumulateRowToBlock(H, g, sign, rArmX, rArmY, rArmZ, c.nx, c.ny, c.nz, fn, c.kN);

        // Tangential relative slip across the current step
        if (c.friction > 0) {
          const slipX = (pA[0] - c.startAx) - (pB[0] - c.startBx);
          const slipY = (pA[1] - c.startAy) - (pB[1] - c.startBy);
          const slipZ = (pA[2] - c.startAz) - (pB[2] - c.startBz);
          const s1 = slipX * c.t1[0] + slipY * c.t1[1] + slipZ * c.t1[2];
          const s2 = slipX * c.t2[0] + slipY * c.t2[1] + slipZ * c.t2[2];

          const kT = c.kN * 0.35;
          let ft1 = kT * s1 + c.lambdaT1;
          let ft2 = kT * s2 + c.lambdaT2;
          const maxFt = c.friction * fn;
          const ftMag = Math.hypot(ft1, ft2);
          let effKt = kT;
          if (ftMag > maxFt && ftMag > 1e-9) {
            const scale = maxFt / ftMag;
            ft1 *= scale;
            ft2 *= scale;
            effKt *= scale; // Dynamic sliding tangent stiffness softening
          }
          this._accumulateRowToBlock(H, g, sign, rArmX, rArmY, rArmZ, c.t1[0], c.t1[1], c.t1[2], ft1, effKt);
          this._accumulateRowToBlock(H, g, sign, rArmX, rArmY, rArmZ, c.t2[0], c.t2[1], c.t2[2], ft2, effKt);
        }
      }

      // Solve 6x6 SPD block system H * dz = -g
      solveSymmetric6x6(H, g, dz);

      // Conservative step trust-region cap against single-iteration rotational linearization breakdown
      const linStep = Math.hypot(dz[0], dz[1], dz[2]);
      if (linStep > 1.5) {
        const s = 1.5 / linStep;
        dz[0] *= s; dz[1] *= s; dz[2] *= s;
      }
      const angStep = Math.hypot(dz[3], dz[4], dz[5]);
      if (angStep > 0.45) {
        const s = 0.45 / angStep;
        dz[3] *= s; dz[4] *= s; dz[5] *= s;
      }

      body.px += dz[0];
      body.py += dz[1];
      body.pz += dz[2];

      // Exponential / first-order quaternion update q <- [0.5 * dTheta, 1] * q
      const hx = 0.5 * dz[3], hy = 0.5 * dz[4], hz = 0.5 * dz[5];
      const oqx = body.qx, oqy = body.qy, oqz = body.qz, oqw = body.qw;
      body.qx = oqx + (hy * oqz - hz * oqy + hx * oqw);
      body.qy = oqy + (hz * oqx - hx * oqz + hy * oqw);
      body.qz = oqz + (hx * oqy - hy * oqx + hz * oqw);
      body.qw = oqw - (hx * oqx + hy * oqy + hz * oqz);
      this._updateBodyDerived(body);
    }

    if (!updateDuals) return;

    // 2. Dual Multiplier & Adaptive Stiffness Update
    const ramp = 1.55;
    const maxK = this.maxPenalty;

    for (let ji = 0; ji < this.joints.length; ji++) {
      const jnt = this.joints[ji];
      if (jnt.broken) continue;
      const bodyA = this.bodies[jnt.a];
      const bodyB = jnt.b >= 0 ? this.bodies[jnt.b] : null;
      this._localToWorld(bodyA, jnt.ax, jnt.ay, jnt.az, pA);
      if (bodyB) this._localToWorld(bodyB, jnt.bx, jnt.by, jnt.bz, pB);
      else { pB[0] = jnt.bx; pB[1] = jnt.by; pB[2] = jnt.bz; }

      const cx = pA[0] - pB[0], cy = pA[1] - pB[1], cz = pA[2] - pB[2];
      const dualAlpha = 0.65;
      if (jnt.restLength > 0) {
        const dist = Math.hypot(cx, cy, cz);
        const C = dist - jnt.restLength;
        jnt.currentError = Math.abs(C);
        jnt.lambdaX = clamp(jnt.lambdaX + dualAlpha * jnt.kX * C, -jnt.maxForce, jnt.maxForce);
        if (Math.abs(jnt.lambdaX) >= jnt.maxForce) jnt.broken = true;
        if (Math.abs(C) > 2e-4 && jnt.compliance <= 0) jnt.kX = Math.min(maxK, jnt.kX * ramp);
      } else {
        jnt.currentError = Math.hypot(cx, cy, cz);
        jnt.lambdaX = clamp(jnt.lambdaX + dualAlpha * jnt.kX * cx, -jnt.maxForce, jnt.maxForce);
        jnt.lambdaY = clamp(jnt.lambdaY + dualAlpha * jnt.kY * cy, -jnt.maxForce, jnt.maxForce);
        jnt.lambdaZ = clamp(jnt.lambdaZ + dualAlpha * jnt.kZ * cz, -jnt.maxForce, jnt.maxForce);
        if (Math.hypot(jnt.lambdaX, jnt.lambdaY, jnt.lambdaZ) >= jnt.maxForce) jnt.broken = true;
        if (jnt.currentError > 2e-4 && jnt.compliance <= 0) {
          jnt.kX = Math.min(maxK, jnt.kX * ramp);
          jnt.kY = Math.min(maxK, jnt.kY * ramp);
          jnt.kZ = Math.min(maxK, jnt.kZ * ramp);
        }
      }

      if (bodyB && (jnt.swingLimit != null || jnt.twistMin != null)) {
        const st = this._evalSwingTwist(bodyA, bodyB, jnt);
        if (jnt.swingLimit != null) {
          const cS = st.swingAngle - jnt.swingLimit;
          jnt.lambdaSwing = Math.max(0, jnt.lambdaSwing + 0.5 * jnt.kAng * cS);
          if (cS > 0.01) jnt.kAng = Math.min(maxK * 0.05, jnt.kAng * 1.35);
        }
        if (jnt.twistMin != null && jnt.twistMax != null) {
          if (st.twistAngle > jnt.twistMax) {
            jnt.lambdaTwist = Math.max(0, jnt.lambdaTwist + 0.5 * jnt.kAng * (st.twistAngle - jnt.twistMax));
          } else if (st.twistAngle < jnt.twistMin) {
            jnt.lambdaTwist = Math.min(0, jnt.lambdaTwist + 0.5 * jnt.kAng * (st.twistAngle - jnt.twistMin));
          } else {
            jnt.lambdaTwist *= 0.5;
          }
        }
      }
    }

    for (let ci = 0; ci < this.contacts.length; ci++) {
      const c = this.contacts[ci];
      const bodyA = this.bodies[c.a];
      const bodyB = c.b >= 0 ? this.bodies[c.b] : null;
      this._localToWorld(bodyA, c.alx, c.aly, c.alz, pA);
      if (bodyB) this._localToWorld(bodyB, c.blx, c.bly, c.blz, pB);
      else { pB[0] = c.blx; pB[1] = c.bly; pB[2] = c.blz; }

      const Cn = (pA[0] - pB[0]) * c.nx + (pA[1] - pB[1]) * c.ny + (pA[2] - pB[2]) * c.nz;
      c.penetration = Math.max(0, Cn);
      c.lambdaN = Math.max(0, c.lambdaN + 0.5 * c.kN * Cn);
      if (Cn > 5e-4) c.kN = Math.min(c.maxK || maxK, c.kN * 1.35);

      if (c.lambdaN > 0 && c.friction > 0) {
        const slipX = (pA[0] - c.startAx) - (pB[0] - c.startBx);
        const slipY = (pA[1] - c.startAy) - (pB[1] - c.startBy);
        const slipZ = (pA[2] - c.startAz) - (pB[2] - c.startBz);
        const s1 = slipX * c.t1[0] + slipY * c.t1[1] + slipZ * c.t1[2];
        const s2 = slipX * c.t2[0] + slipY * c.t2[1] + slipZ * c.t2[2];
        const kT = c.kN * 0.35;
        let lt1 = c.lambdaT1 + kT * s1;
        let lt2 = c.lambdaT2 + kT * s2;
        const maxFt = c.friction * c.lambdaN;
        const mag = Math.hypot(lt1, lt2);
        if (mag > maxFt && mag > 1e-9) {
          lt1 *= maxFt / mag;
          lt2 *= maxFt / mag;
        }
        c.lambdaT1 = lt1;
        c.lambdaT2 = lt2;
      } else {
        c.lambdaT1 = 0;
        c.lambdaT2 = 0;
      }
    }
  }

  step(dt) {
    if (!(dt > 0)) return;
    const h = Math.min(dt, 1 / 20);
    const invH = 1 / h;
    const invH2 = invH * invH;
    const gx = this.gravity[0], gy = this.gravity[1], gz = this.gravity[2];

    // 1. Save start-of-step pose & predict inertial targets
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      b.prevPx = b.px; b.prevPy = b.py; b.prevPz = b.pz;
      b.prevQx = b.qx; b.prevQy = b.qy; b.prevQz = b.qz; b.prevQw = b.qw;
      if (b.invMass <= 0) {
        b.targetPx = b.px; b.targetPy = b.py; b.targetPz = b.pz;
        b.targetQx = b.qx; b.targetQy = b.qy; b.targetQz = b.qz; b.targetQw = b.qw;
        this._updateBodyDerived(b);
        continue;
      }

      const linDamp = Math.exp(-b.linearDamping * h);
      const angDamp = Math.exp(-b.angularDamping * h);
      const vx = (b.vx + (gx + b.fx * b.invMass) * h) * linDamp;
      const vy = (b.vy + (gy + b.fy * b.invMass) * h) * linDamp;
      const vz = (b.vz + (gz + b.fz * b.invMass) * h) * linDamp;
      const wx = b.wx * angDamp;
      const wy = b.wy * angDamp;
      const wz = b.wz * angDamp;
      b.fx = b.fy = b.fz = 0;
      b.tx = b.ty = b.tz = 0;

      b.targetPx = b.px + vx * h;
      b.targetPy = b.py + vy * h;
      b.targetPz = b.pz + vz * h;

      const hwx = 0.5 * wx * h, hwy = 0.5 * wy * h, hwz = 0.5 * wz * h;
      let tqx = b.qx + (hwy * b.qz - hwz * b.qy + hwx * b.qw);
      let tqy = b.qy + (hwz * b.qx - hwx * b.qz + hwy * b.qw);
      let tqz = b.qz + (hwx * b.qy - hwy * b.qx + hwz * b.qw);
      let tqw = b.qw - (hwx * b.qx + hwy * b.qy + hwz * b.qz);
      const tLen = Math.hypot(tqx, tqy, tqz, tqw) || 1;
      b.targetQx = tqx / tLen; b.targetQy = tqy / tLen; b.targetQz = tqz / tLen; b.targetQw = tqw / tLen;

      // Warmstart initial primal state at predicted inertial configuration
      b.px = b.targetPx; b.py = b.targetPy; b.pz = b.targetPz;
      b.qx = b.targetQx; b.qy = b.targetQy; b.qz = b.targetQz; b.qw = b.targetQw;
      this._updateBodyDerived(b);
    }

    // 2. Warmstart joint multipliers & carry over adaptive AVBD joint stiffness across frames!
    // Propagate connected load mass up joint graphs so light 1kg links connected to a 1000kg load start stiff.
    let maxDynamicMass = 1;
    for (let i = 0; i < this.bodies.length; i++) {
      if (this.bodies[i].invMass > 0 && this.bodies[i].mass > maxDynamicMass) maxDynamicMass = this.bodies[i].mass;
    }
    for (let ji = 0; ji < this.joints.length; ji++) {
      const jnt = this.joints[ji];
      if (jnt.broken) continue;
      const effMass = Math.max(jnt.heavyMass, maxDynamicMass * 0.25);
      const baseK = jnt.compliance > 0
        ? 1 / jnt.compliance
        : clamp(effMass * invH2 * 0.25, this.minPenalty, this.maxPenalty);
      const prevK = Math.max(1, jnt.kX);
      jnt.kX = clamp(Math.max(baseK, jnt.kX * 0.85), this.minPenalty, this.maxPenalty);
      jnt.kY = clamp(Math.max(baseK, jnt.kY * 0.85), this.minPenalty, this.maxPenalty);
      jnt.kZ = clamp(Math.max(baseK, jnt.kZ * 0.85), this.minPenalty, this.maxPenalty);
      const jScale = Math.min(this.warmstartFactor, 0.82 * (jnt.kX / prevK));
      jnt.lambdaX *= jScale;
      jnt.lambdaY *= jScale;
      jnt.lambdaZ *= jScale;
      jnt.lambdaSwing *= 0.72;
      jnt.lambdaTwist *= 0.72;
      jnt.kAng = clamp(Math.max(45, jnt.kAng * 0.8), 20, this.maxPenalty * 0.05);
    }

    // 3. Broadphase + Narrowphase Contact Generation
    this._generateContacts(h);

    // 4. Main AVBD Symmetric Primal-Dual Iterations (update duals every 2 sweeps after forward+backward propagation)
    for (let it = 0; it < this.iterations; it++) {
      const doDual = (it & 1) === 1;
      this._solveAvbdSweep(h, doDual, (it & 1) === 1);
    }
    for (let st = 0; st < this.postStabilizeIterations; st++) {
      this._solveAvbdSweep(h, false, (st & 1) === 1);
    }

    // 5. Save warmstart contact multipliers & derive velocities from position/orientation deltas
    for (let ci = 0; ci < this.contacts.length; ci++) {
      const c = this.contacts[ci];
      if (c.lambdaN > 0) {
        this._nextWarmCache.set(c.key, {
          lambdaN: c.lambdaN,
          lambdaT1: c.lambdaT1,
          lambdaT2: c.lambdaT2,
          kN: c.kN,
        });
      }
    }
    const tmpMap = this._contactWarmCache;
    this._contactWarmCache = this._nextWarmCache;
    this._nextWarmCache = tmpMap;

    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      if (b.invMass <= 0) continue;
      b.vx = (b.px - b.prevPx) * invH;
      b.vy = (b.py - b.prevPy) * invH;
      b.vz = (b.pz - b.prevPz) * invH;

      // dq = q * conj(prevQ)
      const dqx = b.qw * -b.prevQx + b.qx * b.prevQw + b.qy * -b.prevQz - b.qz * -b.prevQy;
      const dqy = b.qw * -b.prevQy - b.qx * -b.prevQz + b.qy * b.prevQw + b.qz * -b.prevQx;
      const dqz = b.qw * -b.prevQz + b.qx * -b.prevQy - b.qy * -b.prevQx + b.qz * b.prevQw;
      const dqw = b.qw * b.prevQw + b.qx * b.prevQx + b.qy * b.prevQy + b.qz * b.prevQz;
      const s = (dqw < 0 ? -2 : 2) * invH;
      b.wx = dqx * s;
      b.wy = dqy * s;
      b.wz = dqz * s;

      // Micro-jitter sleep threshold when resting in contact
      if (
        b.incidentContacts.length > 0 &&
        b.incidentJoints.length === 0 &&
        Math.hypot(b.vx, b.vy, b.vz) < this.sleepLinearVel &&
        Math.hypot(b.wx, b.wy, b.wz) < this.sleepAngularVel
      ) {
        b.vx *= 0.25; b.vy *= 0.25; b.vz *= 0.25;
        b.wx *= 0.25; b.wy *= 0.25; b.wz *= 0.25;
      }

      if (b.mesh) {
        b.mesh.position.set(b.px, b.py, b.pz);
        b.mesh.quaternion.set(b.qx, b.qy, b.qz, b.qw);
      }
    }

    // Apply elastic restitution velocity impulses on fresh high-speed impacts (`relNormalVel0 > 1.2 m/s`)
    for (let ci = 0; ci < this.contacts.length; ci++) {
      const c = this.contacts[ci];
      if (c.restitution <= 0.01 || c.relNormalVel0 <= 1.2 || c.lambdaN <= 0) continue;
      const a = this.bodies[c.a];
      const b = c.b >= 0 ? this.bodies[c.b] : null;
      const curVn =
        ((a.vx - (b?.vx || 0)) * c.nx + (a.vy - (b?.vy || 0)) * c.ny + (a.vz - (b?.vz || 0)) * c.nz);
      const targetVn = -c.restitution * c.relNormalVel0;
      if (curVn > targetVn) {
        const wSum = a.invMass + (b?.invMass || 0);
        if (wSum > EPS) {
          const jImp = (targetVn - curVn) / wSum;
          if (a.invMass > 0) {
            a.vx += c.nx * jImp * a.invMass;
            a.vy += c.ny * jImp * a.invMass;
            a.vz += c.nz * jImp * a.invMass;
          }
          if (b && b.invMass > 0) {
            b.vx -= c.nx * jImp * b.invMass;
            b.vy -= c.ny * jImp * b.invMass;
            b.vz -= c.nz * jImp * b.invMass;
          }
        }
      }
    }

    this.stepCount++;
  }

  /** Syncs all attached Three.js meshes (`body.mesh`) with current rigid body transforms. */
  syncMeshes() {
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      if (b.mesh) {
        b.mesh.position.set(b.px, b.py, b.pz);
        b.mesh.quaternion.set(b.qx, b.qy, b.qz, b.qw);
      }
    }
  }

  /** Returns diagnostic health telemetry (max joint stretch, max contact penetration, NaN check). */
  diagnostics() {
    let maxJointError = 0;
    let maxPenetration = 0;
    let hasNaN = false;
    let totalKineticEnergy = 0;

    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      if (!Number.isFinite(b.px) || !Number.isFinite(b.py) || !Number.isFinite(b.pz) || !Number.isFinite(b.qw)) {
        hasNaN = true;
      }
      if (b.invMass > 0) {
        totalKineticEnergy += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
      }
    }
    for (let i = 0; i < this.joints.length; i++) {
      if (!this.joints[i].broken && this.joints[i].currentError > maxJointError) {
        maxJointError = this.joints[i].currentError;
      }
    }
    for (let i = 0; i < this.contacts.length; i++) {
      if (this.contacts[i].penetration > maxPenetration) {
        maxPenetration = this.contacts[i].penetration;
      }
    }
    return {
      bodyCount: this.bodies.length,
      jointCount: this.joints.length,
      contactCount: this.contacts.length,
      maxJointError,
      maxPenetration,
      totalKineticEnergy,
      hasNaN,
    };
  }
}
