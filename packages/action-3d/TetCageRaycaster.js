// CPU ray queries against crowds of skinned characters through tetrahedral cages (TODO A2).
// Implements the instance-transform variant of H. Gruen, C. Benthin, M. Kern, D. McAllister, "Ray Tracing Massive
// Amounts of Animated Geometry", HPG 2026 / Proc. ACM Comput. Graph. Interact. Tech. 9(4), Article 49,
// doi:10.1145/3820014 (implemented from the authors' version of the paper; no official code):
// - Sec. 3: voxelize the rest-pose mesh on a regular grid, split every non-empty voxel into six tetrahedra
//   (Freudenthal / Kuhn split, conforming between neighbours), clip the rest-pose triangles against each
//   tetrahedron grown by a small epsilon along its face normals (Fig. 6), drop empty tetrahedra and build one
//   static rest-space BVH (three-mesh-bvh `MeshBVH`, the paper's "µBLAS") per tetrahedron.
// - Sec. 4 / 7: cage vertices take the bone indices / weights of the closest vertex of the source mesh; per frame
//   only the cage vertices are skinned, every tetrahedron gets the affine map world -> rest
//   (E [D]^-1, Eq. 1-2) and the top-level BVH over all deformed tetrahedra of all characters (the "tetLAS") is
//   rebuilt. Rays hitting a tetrahedron's box are mapped into rest space and traced through its µBLAS; the ray
//   parameter is preserved by the affine map, so hit distances are directly comparable between tetrahedra.
// - µBLASes are shared by every character using the same cage; each character only owns its skinned cage copy
//   ("tetAnimCopy").
// Reduction: CPU / JavaScript instead of DXR; the watertight 4D-BVH variant (Sec. 5) is not implemented.
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";

const KUHN = [
  [0, 1, 3, 7],
  [0, 1, 5, 7],
  [0, 2, 3, 7],
  [0, 2, 6, 7],
  [0, 4, 5, 7],
  [0, 4, 6, 7],
];
const TOP_LEAF = 4;

const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _ray = new THREE.Ray();
const _dir = new THREE.Vector3();
const _box = new THREE.Box3();
const _closest = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };

function inv3(m, o, out, oo) {
  const a = m[o], b = m[o + 1], c = m[o + 2];
  const d = m[o + 3], e = m[o + 4], f = m[o + 5];
  const g = m[o + 6], h = m[o + 7], i = m[o + 8];
  // Column-major 3x3: columns (a, b, c), (d, e, f), (g, h, i).
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!(Math.abs(det) > 1e-30)) return 0;
  const r = 1 / det;
  out[oo] = A * r;
  out[oo + 1] = (c * h - b * i) * r;
  out[oo + 2] = (b * f - c * e) * r;
  out[oo + 3] = B * r;
  out[oo + 4] = (a * i - c * g) * r;
  out[oo + 5] = (c * d - a * f) * r;
  out[oo + 6] = C * r;
  out[oo + 7] = (b * g - a * h) * r;
  out[oo + 8] = (a * e - b * d) * r;
  return det;
}

// Triangle / AABB overlap (separating axis theorem, Akenine-Möller 2001).
function triBoxOverlap(c, h, a, b, d) {
  const v0 = [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
  const v1 = [b[0] - c[0], b[1] - c[1], b[2] - c[2]];
  const v2 = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
  for (let k = 0; k < 3; k++) {
    if (Math.min(v0[k], v1[k], v2[k]) > h[k] || Math.max(v0[k], v1[k], v2[k]) < -h[k]) return false;
  }
  const e0 = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
  const e1 = [v2[0] - v1[0], v2[1] - v1[1], v2[2] - v1[2]];
  const e2 = [v0[0] - v2[0], v0[1] - v2[1], v0[2] - v2[2]];
  const n = [e0[1] * e1[2] - e0[2] * e1[1], e0[2] * e1[0] - e0[0] * e1[2], e0[0] * e1[1] - e0[1] * e1[0]];
  const dn = n[0] * v0[0] + n[1] * v0[1] + n[2] * v0[2];
  const rn = h[0] * Math.abs(n[0]) + h[1] * Math.abs(n[1]) + h[2] * Math.abs(n[2]);
  if (Math.abs(dn) > rn) return false;
  for (const e of [e0, e1, e2]) {
    for (let k = 0; k < 3; k++) {
      // axis = unit_k x e
      const ax = [0, 0, 0];
      if (k === 0) ax.splice(0, 3, 0, -e[2], e[1]);
      else if (k === 1) ax.splice(0, 3, e[2], 0, -e[0]);
      else ax.splice(0, 3, -e[1], e[0], 0);
      const p0 = ax[0] * v0[0] + ax[1] * v0[1] + ax[2] * v0[2];
      const p1 = ax[0] * v1[0] + ax[1] * v1[1] + ax[2] * v1[2];
      const p2 = ax[0] * v2[0] + ax[1] * v2[1] + ax[2] * v2[2];
      const r = h[0] * Math.abs(ax[0]) + h[1] * Math.abs(ax[1]) + h[2] * Math.abs(ax[2]);
      if (Math.min(p0, p1, p2) > r || Math.max(p0, p1, p2) < -r) return false;
    }
  }
  return true;
}

/**
 * Rest-pose tetrahedral cage of a (skinned) mesh geometry with one static rest-space `MeshBVH` per tetrahedron.
 * Shared by every character that uses the geometry. Positions are in the mesh's bind (geometry) space.
 */
export class TetCage {
  /**
   * @param {THREE.BufferGeometry} geometry rest pose; `skinIndex` / `skinWeight` attributes are used when present
   * @param {{ resolution?: number, voxelSize?: number, epsilon?: number, targetLeafSize?: number }} [opts]
   *   `resolution` voxels along the longest axis (default 16); `epsilon` growth of each tetrahedron before
   *   clipping, in barycentric units (~ fraction of the voxel size, default 1e-4).
   */
  constructor(geometry, { resolution = 16, voxelSize = null, epsilon = 1e-4, targetLeafSize = 8 } = {}) {
    const t0 = performance.now();
    const pos = geometry.attributes.position;
    const index = geometry.index ? geometry.index.array : null;
    const triCount = (index ? index.length : pos.count) / 3;
    geometry.computeBoundingBox();
    const bb = geometry.boundingBox.clone();
    const size = bb.getSize(new THREE.Vector3());
    const h = voxelSize ?? Math.max(size.x, size.y, size.z) / resolution;
    bb.expandByScalar(h * 1e-3);
    bb.getSize(size);
    const nx = Math.max(1, Math.ceil(size.x / h));
    const ny = Math.max(1, Math.ceil(size.y / h));
    const nz = Math.max(1, Math.ceil(size.z / h));
    const origin = bb.min;
    this.voxelSize = h;
    this.grid = [nx, ny, nz];

    // 1) Voxels overlapping triangles (SAT), with their triangle lists.
    const voxelTris = new Map();
    const va = [0, 0, 0], vb = [0, 0, 0], vc = [0, 0, 0], cen = [0, 0, 0];
    const half = [h * 0.5 * (1 + 1e-6), h * 0.5 * (1 + 1e-6), h * 0.5 * (1 + 1e-6)];
    const vid = (t, j) => (index ? index[t * 3 + j] : t * 3 + j);
    const fetch = (i, out) => {
      out[0] = pos.getX(i);
      out[1] = pos.getY(i);
      out[2] = pos.getZ(i);
    };
    for (let t = 0; t < triCount; t++) {
      fetch(vid(t, 0), va);
      fetch(vid(t, 1), vb);
      fetch(vid(t, 2), vc);
      const lo = [0, 1, 2].map((k) => Math.max(0, Math.floor((Math.min(va[k], vb[k], vc[k]) - origin.getComponent(k)) / h)));
      const hi = [nx, ny, nz].map((n, k) => Math.min(n - 1, Math.floor((Math.max(va[k], vb[k], vc[k]) - origin.getComponent(k)) / h)));
      for (let z = lo[2]; z <= hi[2]; z++) {
        for (let y = lo[1]; y <= hi[1]; y++) {
          for (let x = lo[0]; x <= hi[0]; x++) {
            cen[0] = origin.x + (x + 0.5) * h;
            cen[1] = origin.y + (y + 0.5) * h;
            cen[2] = origin.z + (z + 0.5) * h;
            if (!triBoxOverlap(cen, half, va, vb, vc)) continue;
            const key = x + nx * (y + ny * z);
            let list = voxelTris.get(key);
            if (!list) voxelTris.set(key, (list = []));
            list.push(t);
          }
        }
      }
    }

    // 2) Six Kuhn tetrahedra per voxel; clip the voxel's triangles against each (grown) tetrahedron.
    const gridVert = (x, y, z) => x + (nx + 1) * (y + (ny + 1) * z);
    const cageIdOf = new Map();
    const cageRest = [];
    const tetVerts = [];
    const tetRestE = [];
    const tetRestInv = [];
    const blas = [];
    const sourceTris = [];
    let clippedTris = 0;
    let clippedVerts = 0;
    let blasBytes = 0;
    const E = new Float64Array(9);
    const Einv = new Float64Array(9);
    const P = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const eps = epsilon;
    const polyA = [];
    const polyB = [];
    const corner = (x, y, z, bit) => [x + (bit & 1), y + ((bit >> 1) & 1), z + ((bit >> 2) & 1)];
    const lambda = (p, out) => {
      const dx = p[0] - P[0][0], dy = p[1] - P[0][1], dz = p[2] - P[0][2];
      out[1] = Einv[0] * dx + Einv[3] * dy + Einv[6] * dz;
      out[2] = Einv[1] * dx + Einv[4] * dy + Einv[7] * dz;
      out[3] = Einv[2] * dx + Einv[5] * dy + Einv[8] * dz;
      out[0] = 1 - out[1] - out[2] - out[3];
      return out;
    };
    for (const [key, tris] of voxelTris) {
      const x = key % nx;
      const y = Math.floor(key / nx) % ny;
      const z = Math.floor(key / (nx * ny));
      for (const kuhn of KUHN) {
        const gids = kuhn.map((bit) => {
          const [gx, gy, gz] = corner(x, y, z, bit);
          return gridVert(gx, gy, gz);
        });
        for (let j = 0; j < 4; j++) {
          const [gx, gy, gz] = corner(x, y, z, kuhn[j]);
          P[j][0] = origin.x + gx * h;
          P[j][1] = origin.y + gy * h;
          P[j][2] = origin.z + gz * h;
        }
        for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) E[c * 3 + k] = P[c + 1][k] - P[0][k];
        inv3(E, 0, Einv, 0);
        const outPos = [];
        const outIdx = [];
        const outSrc = [];
        const dedupe = new Map();
        const addVert = (p) => {
          const k = `${Math.fround(p[0])},${Math.fround(p[1])},${Math.fround(p[2])}`;
          let i = dedupe.get(k);
          if (i === undefined) {
            i = outPos.length / 3;
            outPos.push(p[0], p[1], p[2]);
            dedupe.set(k, i);
          }
          return i;
        };
        for (const t of tris) {
          polyA.length = 0;
          for (let j = 0; j < 3; j++) {
            const p = [0, 0, 0];
            fetch(vid(t, j), p);
            polyA.push({ p, l: lambda(p, [0, 0, 0, 0]) });
          }
          let cur = polyA;
          let nxt = polyB;
          for (let plane = 0; plane < 4 && cur.length >= 3; plane++) {
            nxt.length = 0;
            for (let i = 0; i < cur.length; i++) {
              const A = cur[i];
              const B = cur[(i + 1) % cur.length];
              const da = A.l[plane] + eps;
              const db = B.l[plane] + eps;
              if (da >= 0) nxt.push(A);
              if ((da >= 0) !== (db >= 0)) {
                const s = da / (da - db);
                const p = [0, 1, 2].map((k) => A.p[k] + (B.p[k] - A.p[k]) * s);
                nxt.push({ p, l: [0, 1, 2, 3].map((k) => A.l[k] + (B.l[k] - A.l[k]) * s) });
              }
            }
            const tmp = cur;
            cur = nxt;
            nxt = tmp;
          }
          if (cur.length < 3) continue;
          const i0 = addVert(cur[0].p);
          for (let i = 1; i + 1 < cur.length; i++) {
            const i1 = addVert(cur[i].p);
            const i2 = addVert(cur[i + 1].p);
            if (i0 === i1 || i1 === i2 || i0 === i2) continue;
            outIdx.push(i0, i1, i2);
            outSrc.push(t);
          }
        }
        if (!outIdx.length) continue;
        const local = gids.map((g) => {
          let id = cageIdOf.get(g);
          if (id === undefined) {
            id = cageRest.length / 3;
            const gx = g % (nx + 1);
            const gy = Math.floor(g / (nx + 1)) % (ny + 1);
            const gz = Math.floor(g / ((nx + 1) * (ny + 1)));
            cageRest.push(origin.x + gx * h, origin.y + gy * h, origin.z + gz * h);
            cageIdOf.set(g, id);
          }
          return id;
        });
        tetVerts.push(...local);
        tetRestE.push(...E);
        tetRestInv.push(...Einv);
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(outPos), 3));
        g.setIndex(new THREE.BufferAttribute(new Uint32Array(outIdx), 1));
        const bvh = new MeshBVH(g, { indirect: true, targetLeafSize });
        blas.push(bvh);
        sourceTris.push(Uint32Array.from(outSrc));
        clippedTris += outSrc.length;
        clippedVerts += outPos.length / 3;
        blasBytes += outPos.length * 4 + outIdx.length * 4 + outSrc.length * 4 + bvh._indirectBuffer.byteLength;
        for (const r of bvh._roots) blasBytes += r.byteLength;
      }
    }

    this.vertexCount = cageRest.length / 3;
    this.tetCount = blas.length;
    this.restVertices = Float32Array.from(cageRest);
    this.tetVerts = Uint32Array.from(tetVerts);
    this.tetRestE = Float64Array.from(tetRestE);
    this.tetRestInv = Float64Array.from(tetRestInv);
    this.blas = blas;
    this.sourceTriangles = sourceTris;

    // 3) Bone indices / weights of the closest source vertex (Sec. 7, "Adapting Bone-Based Animation").
    this.skinIndex = new Uint16Array(this.vertexCount * 4);
    this.skinWeight = new Float32Array(this.vertexCount * 4);
    const si = geometry.attributes.skinIndex;
    const sw = geometry.attributes.skinWeight;
    if (si && sw) {
      const finder = new MeshBVH(geometry, { indirect: true });
      for (let c = 0; c < this.vertexCount; c++) {
        _p.fromArray(this.restVertices, c * 3);
        finder.closestPointToPoint(_p, _closest);
        let best = -1;
        let bestD = Infinity;
        for (let j = 0; j < 3; j++) {
          const v = vid(_closest.faceIndex, j);
          const d = _v.fromBufferAttribute(pos, v).distanceToSquared(_p);
          if (d < bestD) {
            bestD = d;
            best = v;
          }
        }
        for (let k = 0; k < 4; k++) {
          this.skinIndex[c * 4 + k] = si.getComponent(best, k);
          this.skinWeight[c * 4 + k] = sw.getComponent(best, k);
        }
      }
    } else {
      for (let c = 0; c < this.vertexCount; c++) this.skinWeight[c * 4] = 1;
    }

    this.stats = {
      sourceTriangles: triCount,
      voxels: voxelTris.size,
      tets: this.tetCount,
      cageVertices: this.vertexCount,
      clippedTriangles: clippedTris,
      clippedVertices: clippedVerts,
      blasBytes,
      buildMs: performance.now() - t0,
    };
  }
}

/**
 * Multi-character container: one top-level BVH over the deformed tetrahedra of every added character, rebuilt
 * by `update()`, and `raycastFirst()` through the shared rest-space µBLASes.
 * Characters are `SkinnedMesh`es (or any `Mesh`: rigid) sharing `TetCage`s built from their geometry.
 */
export class TetCageRaycaster {
  constructor() {
    this.instances = [];
    this.tetCount = 0;
    this._cages = new Map();
    this._alloc(0);
    this.lastUpdateMs = 0;
  }

  /** Single-character convenience: builds the cage from `mesh.geometry` and adds the mesh. */
  static fromSkinnedMesh(mesh, cageOptions) {
    const r = new TetCageRaycaster();
    r.add(mesh, new TetCage(mesh.geometry, cageOptions));
    return r;
  }

  /**
   * Adds a character. `cage` defaults to a cage shared by all characters with the same geometry (built on demand
   * with `cageOptions`). Returns the instance index reported in hits.
   */
  add(mesh, cage = null, cageOptions = undefined) {
    if (!cage) {
      cage = this._cages.get(mesh.geometry);
      if (!cage) this._cages.set(mesh.geometry, (cage = new TetCage(mesh.geometry, cageOptions)));
    }
    const skeleton = mesh.isSkinnedMesh ? mesh.skeleton : null;
    const inst = {
      mesh,
      cage,
      tetOffset: this.tetCount,
      cageWorld: new Float32Array(cage.vertexCount * 3),
      boneMatrices: new Float64Array(16 * Math.max(1, skeleton ? skeleton.bones.length : 1)),
    };
    this.instances.push(inst);
    this.tetCount += cage.tetCount;
    this._alloc(this.tetCount);
    for (let i = 0; i < this.instances.length; i++) {
      const it = this.instances[i];
      this.tetInstance.fill(i, it.tetOffset, it.tetOffset + it.cage.tetCount);
    }
    return this.instances.length - 1;
  }

  /** Removes every character. */
  clear() {
    this.instances.length = 0;
    this.tetCount = 0;
    this._alloc(0);
  }

  /** Approximate bytes: shared µBLASes (once per cage) + per-character cage copies + top-level BVH. */
  get memoryBytes() {
    let shared = 0;
    const seen = new Set();
    let perInstance = 0;
    for (const it of this.instances) {
      if (!seen.has(it.cage)) {
        seen.add(it.cage);
        shared += it.cage.stats.blasBytes;
      }
      perInstance += it.cage.vertexCount * 12 + it.cage.tetCount * (9 + 3 + 6) * 4;
    }
    const top = this._nodeCount * (6 * 4 + 3 * 4) + this.tetCount * 4;
    return { shared, perInstance, top, total: shared + perInstance + top };
  }

  _alloc(n) {
    if (this._capacity >= n && this._capacity) return;
    const cap = Math.max(16, n);
    const grow = (Ctor, old, size) => {
      const a = new Ctor(size);
      if (old) a.set(old.subarray(0, Math.min(old.length, size)));
      return a;
    };
    this.tetInstance = grow(Uint32Array, this.tetInstance, cap);
    this.tetMap = new Float32Array(cap * 12); // world -> rest: 3x3 (column-major) + world D0
    this.tetBox = new Float32Array(cap * 6);
    this.tetCent = new Float32Array(cap * 3);
    this.tetValid = new Uint8Array(cap);
    this._items = new Uint32Array(cap);
    this._nodeBox = new Float32Array(cap * 2 * 6);
    this._nodeLeft = new Int32Array(cap * 2);
    this._nodeStart = new Uint32Array(cap * 2);
    this._nodeCount = 0;
    this._nodeCnt = new Uint32Array(cap * 2);
    this._buildStack = new Uint32Array(128);
    this._capacity = cap;
  }

  /**
   * Skins every character's cage, recomputes the per-tetrahedron affine maps / boxes and rebuilds the top-level
   * BVH. Call after the scene graph's world matrices (mesh + bones) are current. Allocation-free.
   */
  update() {
    const t0 = performance.now();
    const D = _D;
    const Dinv = _Dinv;
    for (let ii = 0; ii < this.instances.length; ii++) {
      const it = this.instances[ii];
      const { mesh, cage } = it;
      const bm = it.boneMatrices;
      const skeleton = mesh.isSkinnedMesh ? mesh.skeleton : null;
      if (skeleton) {
        _m2.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
        for (let b = 0; b < skeleton.bones.length; b++) {
          _m.multiplyMatrices(skeleton.bones[b].matrixWorld, skeleton.boneInverses[b]);
          _m.premultiply(_m2).multiply(mesh.bindMatrix);
          for (let k = 0; k < 16; k++) bm[b * 16 + k] = _m.elements[k];
        }
      } else {
        for (let k = 0; k < 16; k++) bm[k] = mesh.matrixWorld.elements[k];
      }
      const rest = cage.restVertices;
      const sIdx = cage.skinIndex;
      const sW = cage.skinWeight;
      const out = it.cageWorld;
      for (let v = 0; v < cage.vertexCount; v++) {
        const x = rest[v * 3], y = rest[v * 3 + 1], z = rest[v * 3 + 2];
        let ox = 0, oy = 0, oz = 0;
        for (let k = 0; k < 4; k++) {
          const w = sW[v * 4 + k];
          if (w === 0) continue;
          const o = (skeleton ? sIdx[v * 4 + k] : 0) * 16;
          ox += w * (bm[o] * x + bm[o + 4] * y + bm[o + 8] * z + bm[o + 12]);
          oy += w * (bm[o + 1] * x + bm[o + 5] * y + bm[o + 9] * z + bm[o + 13]);
          oz += w * (bm[o + 2] * x + bm[o + 6] * y + bm[o + 10] * z + bm[o + 14]);
        }
        out[v * 3] = ox;
        out[v * 3 + 1] = oy;
        out[v * 3 + 2] = oz;
      }
      const tv = cage.tetVerts;
      const E = cage.tetRestE;
      for (let t = 0; t < cage.tetCount; t++) {
        const g = it.tetOffset + t;
        const a = tv[t * 4] * 3;
        let minx = out[a], miny = out[a + 1], minz = out[a + 2];
        let maxx = minx, maxy = miny, maxz = minz;
        for (let c = 1; c < 4; c++) {
          const b = tv[t * 4 + c] * 3;
          D[(c - 1) * 3] = out[b] - out[a];
          D[(c - 1) * 3 + 1] = out[b + 1] - out[a + 1];
          D[(c - 1) * 3 + 2] = out[b + 2] - out[a + 2];
          if (out[b] < minx) minx = out[b];
          if (out[b] > maxx) maxx = out[b];
          if (out[b + 1] < miny) miny = out[b + 1];
          if (out[b + 1] > maxy) maxy = out[b + 1];
          if (out[b + 2] < minz) minz = out[b + 2];
          if (out[b + 2] > maxz) maxz = out[b + 2];
        }
        const det = inv3(D, 0, Dinv, 0);
        this.tetValid[g] = det !== 0 ? 1 : 0;
        // M = E * D^-1 (column-major products).
        const o = g * 12;
        for (let col = 0; col < 3; col++) {
          for (let row = 0; row < 3; row++) {
            this.tetMap[o + col * 3 + row] =
              E[t * 9 + row] * Dinv[col * 3] + E[t * 9 + 3 + row] * Dinv[col * 3 + 1] + E[t * 9 + 6 + row] * Dinv[col * 3 + 2];
          }
        }
        this.tetMap[o + 9] = out[a];
        this.tetMap[o + 10] = out[a + 1];
        this.tetMap[o + 11] = out[a + 2];
        // Grow the box to cover the epsilon-grown tetrahedron the clipped triangles may touch.
        const pad = 1e-3 * Math.max(maxx - minx, maxy - miny, maxz - minz) + 1e-6;
        const bo = g * 6;
        this.tetBox[bo] = minx - pad;
        this.tetBox[bo + 1] = miny - pad;
        this.tetBox[bo + 2] = minz - pad;
        this.tetBox[bo + 3] = maxx + pad;
        this.tetBox[bo + 4] = maxy + pad;
        this.tetBox[bo + 5] = maxz + pad;
        this.tetCent[g * 3] = (minx + maxx) * 0.5;
        this.tetCent[g * 3 + 1] = (miny + maxy) * 0.5;
        this.tetCent[g * 3 + 2] = (minz + maxz) * 0.5;
      }
    }
    this._buildTop();
    this.lastUpdateMs = performance.now() - t0;
    return this;
  }

  // Top-level BVH rebuild: median split along the widest centroid axis (quickselect), leaves of <= 4 tets.
  _buildTop() {
    const items = this._items;
    let n = 0;
    for (let g = 0; g < this.tetCount; g++) if (this.tetValid[g]) items[n++] = g;
    const box = this.tetBox;
    const cent = this.tetCent;
    const nb = this._nodeBox;
    const left = this._nodeLeft;
    const start = this._nodeStart;
    const count = this._nodeCnt;
    const stack = this._buildStack;
    this._nodeCount = 0;
    if (!n) return;
    let nodes = 1;
    start[0] = 0;
    count[0] = n;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      const s = start[node];
      const c = count[node];
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity;
      for (let i = s; i < s + c; i++) {
        const g = items[i];
        const b = g * 6;
        if (box[b] < x0) x0 = box[b];
        if (box[b + 1] < y0) y0 = box[b + 1];
        if (box[b + 2] < z0) z0 = box[b + 2];
        if (box[b + 3] > x1) x1 = box[b + 3];
        if (box[b + 4] > y1) y1 = box[b + 4];
        if (box[b + 5] > z1) z1 = box[b + 5];
        const cx = cent[g * 3], cy = cent[g * 3 + 1], cz = cent[g * 3 + 2];
        if (cx < cx0) cx0 = cx;
        if (cx > cx1) cx1 = cx;
        if (cy < cy0) cy0 = cy;
        if (cy > cy1) cy1 = cy;
        if (cz < cz0) cz0 = cz;
        if (cz > cz1) cz1 = cz;
      }
      const o = node * 6;
      nb[o] = x0;
      nb[o + 1] = y0;
      nb[o + 2] = z0;
      nb[o + 3] = x1;
      nb[o + 4] = y1;
      nb[o + 5] = z1;
      if (c <= TOP_LEAF) {
        left[node] = -1;
        continue;
      }
      const ex = cx1 - cx0, ey = cy1 - cy0, ez = cz1 - cz0;
      const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
      const mid = s + (c >> 1);
      nthElement(items, s, s + c - 1, mid, cent, axis);
      const l = nodes;
      nodes += 2;
      left[node] = l;
      start[l] = s;
      count[l] = mid - s;
      start[l + 1] = mid;
      count[l + 1] = s + c - mid;
      stack[sp++] = l + 1;
      stack[sp++] = l;
    }
    this._nodeCount = nodes;
  }

  /**
   * Closest hit along `origin + t * direction` for t in [0, far]. Returns `target` filled with
   * `{ distance, point, normal (facing the ray), faceIndex (source triangle), instance, object, tet }` or `null`.
   */
  raycastFirst(origin, direction, far = Infinity, target = _defaultHit) {
    if (!this._nodeCount) return null;
    _dir.copy(direction).normalize();
    const ox = origin.x, oy = origin.y, oz = origin.z;
    const dx = _dir.x, dy = _dir.y, dz = _dir.z;
    const ix = 1 / (dx || 1e-12), iy = 1 / (dy || 1e-12), iz = 1 / (dz || 1e-12);
    const nb = this._nodeBox;
    const left = this._nodeLeft;
    const map = this.tetMap;
    const box = this.tetBox;
    let best = far;
    let bestTet = -1;
    let bestFace = 0;
    const stack = _travStack;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      if (slab(nb, node * 6, ox, oy, oz, ix, iy, iz, best) === Infinity) continue;
      const l = left[node];
      if (l >= 0) {
        const tl = slab(nb, l * 6, ox, oy, oz, ix, iy, iz, best);
        const tr = slab(nb, (l + 1) * 6, ox, oy, oz, ix, iy, iz, best);
        if (tl <= tr) {
          if (tr !== Infinity) stack[sp++] = l + 1;
          if (tl !== Infinity) stack[sp++] = l;
        } else {
          if (tl !== Infinity) stack[sp++] = l;
          stack[sp++] = l + 1;
        }
        continue;
      }
      const s = this._nodeStart[node];
      const e = s + this._nodeCnt[node];
      for (let i = s; i < e; i++) {
        const g = this._items[i];
        if (slab(box, g * 6, ox, oy, oz, ix, iy, iz, best) === Infinity) continue;
        const inst = this.instances[this.tetInstance[g]];
        const t = g - inst.tetOffset;
        const cage = inst.cage;
        // World ray -> rest space of this tetrahedron: p_r = E0 + M (p_w - D0); t is preserved by the affine map.
        const o = g * 12;
        const px = ox - map[o + 9], py = oy - map[o + 10], pz = oz - map[o + 11];
        const e0 = cage.tetVerts[t * 4] * 3;
        const rv = cage.restVertices;
        _ray.origin.set(
          rv[e0] + map[o] * px + map[o + 3] * py + map[o + 6] * pz,
          rv[e0 + 1] + map[o + 1] * px + map[o + 4] * py + map[o + 7] * pz,
          rv[e0 + 2] + map[o + 2] * px + map[o + 5] * py + map[o + 8] * pz,
        );
        _ray.direction.set(
          map[o] * dx + map[o + 3] * dy + map[o + 6] * dz,
          map[o + 1] * dx + map[o + 4] * dy + map[o + 7] * dz,
          map[o + 2] * dx + map[o + 5] * dy + map[o + 8] * dz,
        );
        const scale = _ray.direction.length();
        _ray.direction.multiplyScalar(1 / scale);
        const hit = cage.blas[t].raycastFirst(_ray, THREE.DoubleSide, 0, best === Infinity ? Infinity : best * scale);
        if (!hit) continue;
        const dist = hit.distance / scale;
        if (dist < best) {
          best = dist;
          bestTet = g;
          bestFace = hit.faceIndex;
          _restNormal.copy(hit.face.normal);
        }
      }
    }
    if (bestTet < 0) return null;
    const inst = this.instances[this.tetInstance[bestTet]];
    const t = bestTet - inst.tetOffset;
    // World normal = M^T n_rest (inverse transpose of the rest -> world map).
    const o = bestTet * 12;
    const n = _restNormal;
    target.normal.set(
      map[o] * n.x + map[o + 1] * n.y + map[o + 2] * n.z,
      map[o + 3] * n.x + map[o + 4] * n.y + map[o + 5] * n.z,
      map[o + 6] * n.x + map[o + 7] * n.y + map[o + 8] * n.z,
    ).normalize();
    if (target.normal.dot(_dir) > 0) target.normal.negate();
    target.distance = best;
    target.point.copy(_dir).multiplyScalar(best).add(origin);
    target.faceIndex = inst.cage.sourceTriangles[t][bestFace];
    target.instance = this.tetInstance[bestTet];
    target.object = inst.mesh;
    target.tet = t;
    return target;
  }

  /** World-space AABB of all deformed tetrahedra (after `update()`). */
  getBounds(target = _box) {
    if (!this._nodeCount) return target.makeEmpty();
    return target.set(_p.fromArray(this._nodeBox, 0), _v.fromArray(this._nodeBox, 3));
  }
}

const _D = new Float64Array(9);
const _Dinv = new Float64Array(9);
const _travStack = new Int32Array(256);
const _restNormal = new THREE.Vector3();
const _defaultHit = { distance: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(), faceIndex: 0, instance: 0, object: null, tet: 0 };

// Entry distance of the ray into box `o` (clamped to >= 0), or Infinity when missed / beyond `tMax`.
function slab(b, o, ox, oy, oz, ix, iy, iz, tMax) {
  let t0 = (b[o] - ox) * ix, t1 = (b[o + 3] - ox) * ix;
  let tmin = t0 < t1 ? t0 : t1;
  let tmax = t0 < t1 ? t1 : t0;
  t0 = (b[o + 1] - oy) * iy;
  t1 = (b[o + 4] - oy) * iy;
  tmin = Math.max(tmin, t0 < t1 ? t0 : t1);
  tmax = Math.min(tmax, t0 < t1 ? t1 : t0);
  t0 = (b[o + 2] - oz) * iz;
  t1 = (b[o + 5] - oz) * iz;
  tmin = Math.max(tmin, t0 < t1 ? t0 : t1);
  tmax = Math.min(tmax, t0 < t1 ? t1 : t0);
  if (tmin < 0) tmin = 0;
  return tmax >= tmin && tmin <= tMax ? tmin : Infinity;
}

// In-place quickselect of items[lo..hi] by centroid component `axis` so items[k] is the k-th smallest.
function nthElement(items, lo, hi, k, cent, axis) {
  while (hi > lo) {
    const pivot = cent[items[(lo + hi) >> 1] * 3 + axis];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (cent[items[i] * 3 + axis] < pivot) i++;
      while (cent[items[j] * 3 + axis] > pivot) j--;
      if (i <= j) {
        const t = items[i];
        items[i] = items[j];
        items[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return;
  }
}
