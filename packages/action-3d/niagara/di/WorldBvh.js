// WorldBvh.js — triangle BVH for the world adapter's reference implementations (UE space, cm):
// ray casts (world.raycastUE), closest point / signed distance (SDF source for the global distance field), and the
// loader of the arena collision mesh (assets/arenas/<id>/collision.bin, written by extract/B1Arena CollCommand).

const LEAF = 4;

export class TriangleBvh {
  /**
   * @param {Float32Array|number[]} positions vertex positions (x, y, z)*V, UE cm
   * @param {Uint32Array|number[]} indices triangle indices (3*T)
   * @param {{flipWinding?: boolean|"auto"}} opts face normal = cross(B - A, C - A) (flipped when flipWinding);
   *   "auto" picks the orientation whose area-weighted normals point up (+Z) on average (floors dominate arenas).
   */
  constructor(positions, indices, { flipWinding = "auto" } = {}) {
    const T = Math.floor(indices.length / 3);
    this.T = T;
    const tri = new Float32Array(T * 9);
    for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      tri[t * 9 + k * 3] = positions[v * 3]; tri[t * 9 + k * 3 + 1] = positions[v * 3 + 1]; tri[t * 9 + k * 3 + 2] = positions[v * 3 + 2];
    }
    this.tri = tri;
    const nrm = new Float32Array(T * 3);
    let upness = 0;
    for (let t = 0; t < T; t++) {
      const o = t * 9;
      const ux = tri[o + 3] - tri[o], uy = tri[o + 4] - tri[o + 1], uz = tri[o + 5] - tri[o + 2];
      const vx = tri[o + 6] - tri[o], vy = tri[o + 7] - tri[o + 1], vz = tri[o + 8] - tri[o + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      upness += nz;
      const l = Math.hypot(nx, ny, nz) || 1;
      nrm[t * 3] = nx / l; nrm[t * 3 + 1] = ny / l; nrm[t * 3 + 2] = nz / l;
    }
    const flip = flipWinding === "auto" ? upness < 0 : !!flipWinding;
    if (flip) for (let i = 0; i < nrm.length; i++) nrm[i] = -nrm[i];
    this.flipped = flip;
    this.nrm = nrm;
    this.build();
  }

  build() {
    const T = this.T, tri = this.tri;
    const order = new Uint32Array(T);
    const cen = new Float32Array(T * 3);
    for (let t = 0; t < T; t++) {
      order[t] = t;
      for (let c = 0; c < 3; c++) cen[t * 3 + c] = (tri[t * 9 + c] + tri[t * 9 + 3 + c] + tri[t * 9 + 6 + c]) / 3;
    }
    const maxNodes = Math.max(1, 2 * Math.ceil(T / LEAF) + 1) * 2;
    let bmin = new Float32Array(maxNodes * 3), bmax = new Float32Array(maxNodes * 3);
    let left = new Int32Array(maxNodes), start = new Int32Array(maxNodes), count = new Int32Array(maxNodes);
    let n = 0;
    const stack = [[0, T, n++]];
    while (stack.length) {
      const [s, e, node] = stack.pop();
      let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      let clo = [Infinity, Infinity, Infinity], chi = [-Infinity, -Infinity, -Infinity];
      for (let i = s; i < e; i++) {
        const t = order[i];
        for (let k = 0; k < 9; k++) { const c = k % 3, v = tri[t * 9 + k]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
        for (let c = 0; c < 3; c++) { const v = cen[t * 3 + c]; if (v < clo[c]) clo[c] = v; if (v > chi[c]) chi[c] = v; }
      }
      bmin.set(lo, node * 3); bmax.set(hi, node * 3);
      if (e - s <= LEAF) { left[node] = -1; start[node] = s; count[node] = e - s; continue; }
      let axis = 0;
      for (let c = 1; c < 3; c++) if (chi[c] - clo[c] > chi[axis] - clo[axis]) axis = c;
      const mid = (s + e) >> 1;
      // nth_element by centroid on axis
      nthElement(order, s, e, mid, (t) => cen[t * 3 + axis]);
      const a = n++, b = n++;
      if (n >= left.length) {
        const grow = (A, N) => { const r = new A.constructor(N); r.set(A); return r; };
        const N = left.length * 2;
        bmin = grow(bmin, N * 3); bmax = grow(bmax, N * 3); left = grow(left, N); start = grow(start, N); count = grow(count, N);
      }
      left[node] = a; count[node] = 0;
      stack.push([s, mid, a], [mid, e, b]);
    }
    Object.assign(this, { order, bmin, bmax, left, start, count, nodes: n });
  }

  /**
   * Closest ray hit (both faces). Returns null or {t, tri, position:[3], normal:[3] (facing the ray origin), frontFace}.
   */
  raycast(ox, oy, oz, dx, dy, dz, tMax = Infinity) {
    const { bmin, bmax, left, start, count, order, tri } = this;
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    let best = tMax, bestTri = -1;
    const stack = [0];
    while (stack.length) {
      const node = stack.pop();
      let t0 = ((ix >= 0 ? bmin[node * 3] : bmax[node * 3]) - ox) * ix, t1 = ((ix >= 0 ? bmax[node * 3] : bmin[node * 3]) - ox) * ix;
      const ty0 = ((iy >= 0 ? bmin[node * 3 + 1] : bmax[node * 3 + 1]) - oy) * iy, ty1 = ((iy >= 0 ? bmax[node * 3 + 1] : bmin[node * 3 + 1]) - oy) * iy;
      if (ty0 > t0) t0 = ty0; if (ty1 < t1) t1 = ty1;
      const tz0 = ((iz >= 0 ? bmin[node * 3 + 2] : bmax[node * 3 + 2]) - oz) * iz, tz1 = ((iz >= 0 ? bmax[node * 3 + 2] : bmin[node * 3 + 2]) - oz) * iz;
      if (tz0 > t0) t0 = tz0; if (tz1 < t1) t1 = tz1;
      if (!(t0 <= t1) || t1 < 0 || t0 > best) continue;
      if (left[node] >= 0) { stack.push(left[node], left[node] + 1); continue; }
      for (let i = start[node], e = start[node] + count[node]; i < e; i++) {
        const t = order[i], o = t * 9;
        const e1x = tri[o + 3] - tri[o], e1y = tri[o + 4] - tri[o + 1], e1z = tri[o + 5] - tri[o + 2];
        const e2x = tri[o + 6] - tri[o], e2y = tri[o + 7] - tri[o + 1], e2z = tri[o + 8] - tri[o + 2];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - tri[o], sy = oy - tri[o + 1], sz = oz - tri[o + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (tt >= 0 && tt < best) { best = tt; bestTri = t; }
      }
    }
    if (bestTri < 0) return null;
    const n = [this.nrm[bestTri * 3], this.nrm[bestTri * 3 + 1], this.nrm[bestTri * 3 + 2]];
    const front = n[0] * dx + n[1] * dy + n[2] * dz < 0;
    if (!front) { n[0] = -n[0]; n[1] = -n[1]; n[2] = -n[2]; }
    return { t: best, tri: bestTri, position: [ox + dx * best, oy + dy * best, oz + dz * best], normal: n, frontFace: front };
  }

  /** Closest surface point within maxDist: {distance, point:[3], tri} or null. */
  closest(px, py, pz, maxDist = Infinity) {
    const { bmin, bmax, left, start, count, order, tri } = this;
    let best2 = maxDist === Infinity ? Infinity : maxDist * maxDist, bestTri = -1;
    const bp = [0, 0, 0], cp = [0, 0, 0];
    const stack = [0];
    while (stack.length) {
      const node = stack.pop();
      const d2 = boxDist2(bmin, bmax, node, px, py, pz);
      if (d2 > best2) continue;
      if (left[node] >= 0) {
        const a = left[node], b = a + 1;
        const da = boxDist2(bmin, bmax, a, px, py, pz), db = boxDist2(bmin, bmax, b, px, py, pz);
        if (da < db) stack.push(b, a); else stack.push(a, b);
        continue;
      }
      for (let i = start[node], e = start[node] + count[node]; i < e; i++) {
        const t = order[i];
        closestOnTriangle(tri, t * 9, px, py, pz, cp);
        const dx = cp[0] - px, dy = cp[1] - py, dz = cp[2] - pz, dd = dx * dx + dy * dy + dz * dz;
        if (dd < best2) { best2 = dd; bestTri = t; bp[0] = cp[0]; bp[1] = cp[1]; bp[2] = cp[2]; }
      }
    }
    if (bestTri < 0) return null;
    return { distance: Math.sqrt(best2), point: bp, tri: bestTri };
  }

  /**
   * Signed distance (negative behind the surface). Sign = sign of Σ dot(p - c_i, n_i) over every triangle whose closest
   * point is (within 0.1 %) as near as the nearest one, which resolves shared edges / vertices of a triangle soup.
   * Returns maxDist when nothing is within maxDist.
   */
  signedDistance(px, py, pz, maxDist = Infinity) {
    const c = this.closest(px, py, pz, maxDist);
    if (!c) return maxDist;
    const r = c.distance * 1.001 + 1e-3, r2 = r * r;
    const { bmin, bmax, left, start, count, order, tri, nrm } = this;
    let s = 0;
    const cp = [0, 0, 0];
    const stack = [0];
    while (stack.length) {
      const node = stack.pop();
      if (boxDist2(bmin, bmax, node, px, py, pz) > r2) continue;
      if (left[node] >= 0) { stack.push(left[node], left[node] + 1); continue; }
      for (let i = start[node], e = start[node] + count[node]; i < e; i++) {
        const t = order[i];
        closestOnTriangle(tri, t * 9, px, py, pz, cp);
        const dx = px - cp[0], dy = py - cp[1], dz = pz - cp[2];
        if (dx * dx + dy * dy + dz * dz > r2) continue;
        s += dx * nrm[t * 3] + dy * nrm[t * 3 + 1] + dz * nrm[t * 3 + 2];
      }
    }
    return s < 0 ? -c.distance : c.distance;
  }
}

function boxDist2(bmin, bmax, n, px, py, pz) {
  let d = 0, v;
  v = bmin[n * 3] - px; if (v > 0) d += v * v; else { v = px - bmax[n * 3]; if (v > 0) d += v * v; }
  v = bmin[n * 3 + 1] - py; if (v > 0) d += v * v; else { v = py - bmax[n * 3 + 1]; if (v > 0) d += v * v; }
  v = bmin[n * 3 + 2] - pz; if (v > 0) d += v * v; else { v = pz - bmax[n * 3 + 2]; if (v > 0) d += v * v; }
  return d;
}

function nthElement(a, s, e, k, key) {
  let lo = s, hi = e - 1;
  while (hi > lo) {
    const pivot = key(a[(lo + hi) >> 1]);
    let i = lo, j = hi;
    while (i <= j) {
      while (key(a[i]) < pivot) i++;
      while (key(a[j]) > pivot) j--;
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else break;
  }
}

/** Ericson, Real-Time Collision Detection 5.1.5. */
export function closestOnTriangle(tr, o, px, py, pz, out) {
  const ax = tr[o], ay = tr[o + 1], az = tr[o + 2], bx = tr[o + 3], by = tr[o + 4], bz = tr[o + 5], cx = tr[o + 6], cy = tr[o + 7], cz = tr[o + 8];
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return out; }
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out[0] = bx; out[1] = by; out[2] = bz; return out; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); out[0] = ax + abx * v; out[1] = ay + aby * v; out[2] = az + abz * v; return out; }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out[0] = cx; out[1] = cy; out[2] = cz; return out; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); out[0] = ax + acx * w; out[1] = ay + acy * w; out[2] = az + acz * w; return out; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out[0] = bx + (cx - bx) * w; out[1] = by + (cy - by) * w; out[2] = bz + (cz - bz) * w; return out;
  }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  out[0] = ax + abx * v + acx * w; out[1] = ay + aby * v + acy * w; out[2] = az + abz * v + acz * w;
  return out;
}
/**
 * Arena collision in web space (metres, Y up, origin subtracted: what 3a's parseCollisionBinary / optimize
 * decodeCollisionBinary return for assets/arenas/<id>/collision.bin, WKC1 or raw) -> UE cm world positions:
 * ue = (x, z, y) * 100 + originUE (arena.json originUE).
 */
export function arenaCollisionToUE({ pos, idx }, originUE = [0, 0, 0]) {
  const n = pos.length / 3;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    positions[i * 3] = pos[i * 3] * 100 + originUE[0];
    positions[i * 3 + 1] = pos[i * 3 + 2] * 100 + originUE[1];
    positions[i * 3 + 2] = pos[i * 3 + 1] * 100 + originUE[2];
  }
  return { positions, indices: idx instanceof Uint32Array ? idx : Uint32Array.from(idx) };
}

/**
 * Parse the extractor's "B1COLL01" collision.bin (B1Arena CollCommand: magic[8] ver:u32 objCount:u32 | objCount x
 * {min[3] max[3] firstIndex:u32 indexCount:u32} | vertCount:u32 idxCount:u32 | verts f32[3*n] | indices u32[m]; web
 * metres) into UE cm world positions (arenaCollisionToUE). Shipped assets are WKC1: decode them first.
 */
export function parseArenaCollisionBin(buffer, originUE = [0, 0, 0]) {
  const bytes = buffer instanceof Uint8Array ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "B1COLL01") throw new Error("not a B1COLL01 collision.bin (WKC1: decode with optimize/collision.js first)");
  let o = 12;
  const objCount = dv.getUint32(o, true); o += 4;
  o += objCount * 32;
  const nv = dv.getUint32(o, true); o += 4;
  const ni = dv.getUint32(o, true); o += 4;
  const pos = new Float32Array(bytes.slice(o, o + nv * 12).buffer);
  o += nv * 12;
  const idx = new Uint32Array(bytes.slice(o, o + ni * 4).buffer);
  return arenaCollisionToUE({ pos, idx }, originUE);
}

/**
 * Reference world collision over a triangle BVH: raycastUE (WorldAdapter contract) + signedDistanceUE.
 * physicalMaterial: {friction, restitution, surfaceType} reported for every hit (UE default physical material
 * 0.7 / 0.3 / SurfaceType_Default) [INFERENCE].
 */
export function createMeshCollision(bvh, { physicalMaterial = { friction: 0.7, restitution: 0.3, surfaceType: 0 } } = {}) {
  return {
    bvh,
    raycastUE(start, end) {
      const dx = end[0] - start[0], dy = end[1] - start[1], dz = end[2] - start[2];
      const len = Math.hypot(dx, dy, dz);
      if (!(len > 0)) return null;
      const h = bvh.raycast(start[0], start[1], start[2], dx / len, dy / len, dz / len, len);
      if (!h) return null;
      return { position: h.position, normal: h.normal, distance: h.t, insideMesh: false, ...physicalMaterial };
    },
    signedDistanceUE(p, maxDist = Infinity) {
      return bvh.signedDistance(p[0], p[1], p[2], maxDist);
    },
  };
}
