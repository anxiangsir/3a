// Multi-geometry single-DrawCall batch builder for static streaming chunks using Three.js r170+ `THREE.BatchedMesh`.
// Collapses hundreds of distinct meshes sharing the same material into a SINGLE WebGL draw call,
// while preserving exact per-instance metadata lookup (`resolveHit(hit)`) for raycast inspection!
import * as THREE from "three";

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _col = new THREE.Color();

export class StaticBatchGroup {
  constructor() {
    this.buckets = new Map(); // bucketKey -> { material, castShadow, entries: Array<{ geometry, items, meta, ueMatPath, cat, chunkId, cpdColorFn }> }
  }

  /** Queues a geometry + instance array into the matching `(material, castShadow, vertexAttributes)` bucket. */
  addBatch({ bucketKey, material, castShadow = false, geometry, items, meta = null, meshId = "", ueMatPath = "", cat = "building", chunkId = "", cpdColorFn = null }) {
    if (!geometry || !items || items.length === 0) return;
    const hasNorm = !!geometry.getAttribute("normal");
    const hasUv = !!geometry.getAttribute("uv");
    const hasCol = !!geometry.getAttribute("color");
    const isIndexed = !!geometry.getIndex();
    const attrSig = `${hasNorm ? 1 : 0}${hasUv ? 1 : 0}${hasCol ? 1 : 0}${isIndexed ? 1 : 0}`;
    const fullKey = `${bucketKey || material.uuid}|${castShadow ? 1 : 0}|${attrSig}`;

    let b = this.buckets.get(fullKey);
    if (!b) {
      b = { material, castShadow, entries: [], totalVerts: 0, totalIndices: 0, totalInstances: 0, usePerInstanceColor: false };
      this.buckets.set(fullKey, b);
    }
    const vCnt = geometry.getAttribute("position")?.count || 0;
    const iCnt = geometry.getIndex()?.count || vCnt;
    b.totalVerts += vCnt;
    b.totalIndices += iCnt;
    b.totalInstances += items.length;
    if (cpdColorFn) b.usePerInstanceColor = true;
    b.entries.push({ geometry, items, meta, meshId, ueMatPath, cat, chunkId, cpdColorFn });
  }

  /**
   * Synchronously returns ONE built mesh bucket per call so callers can spread heavy WebGL buffer uploads across rAF frames!
   * Returns `THREE.Mesh | null` (`null` when all buckets have been built).
   */
  buildNextBucket() {
    if (!this._bucketIter) this._bucketIter = this.buckets.values();
    const step = this._bucketIter.next();
    if (step.done) return null;
    const b = step.value;
    const canBatch = typeof THREE.BatchedMesh === "function";

    if (canBatch && b.entries.length >= 2) {
      const bm = new THREE.BatchedMesh(
        b.totalInstances,
        b.totalVerts,
        b.totalIndices,
        b.material,
      );
      bm.perObjectFrustumCulled = true;
      bm.sortObjects = false;
      bm.castShadow = b.castShadow;
      bm.receiveShadow = true;

      const instanceLookup = new Array(b.totalInstances);
      const white = new THREE.Color(1, 1, 1);

      for (let ei = 0; ei < b.entries.length; ei++) {
        const e = b.entries[ei];
        const gid = bm.addGeometry(e.geometry);
        for (let ii = 0; ii < e.items.length; ii++) {
          const it = e.items[ii];
          _pos.set(it.p[0], it.p[1], it.p[2]);
          _quat.set(it.q[0], it.q[1], it.q[2], it.q[3]).normalize();
          _scale.set(it.s[0], it.s[1], it.s[2]);
          _mat4.compose(_pos, _quat, _scale);
          const iid = bm.addInstance(gid);
          bm.setMatrixAt(iid, _mat4);
          if (b.usePerInstanceColor) {
            const c = e.cpdColorFn ? e.cpdColorFn(it, _col) : null;
            bm.setColorAt(iid, c || white);
          }
          instanceLookup[iid] = {
            meshId: e.meshId,
            meta: e.meta,
            ueMatPath: e.ueMatPath,
            inst: it,
            cat: e.cat,
            chunkId: e.chunkId,
          };
        }
      }
      bm.computeBoundingBox();
      bm.computeBoundingSphere();
      bm.userData = {
        isBatchedChunkMesh: true,
        instanceLookup,
        cat: b.entries[0].cat,
        chunkId: b.entries[0].chunkId,
      };
      return bm;
    }

    // Single geometry in bucket -> lightweight InstancedMesh
    const e = b.entries[0];
    const im = new THREE.InstancedMesh(e.geometry, b.material, e.items.length);
    let usedCol = false;
    for (let ii = 0; ii < e.items.length; ii++) {
      const it = e.items[ii];
      _pos.set(it.p[0], it.p[1], it.p[2]);
      _quat.set(it.q[0], it.q[1], it.q[2], it.q[3]).normalize();
      _scale.set(it.s[0], it.s[1], it.s[2]);
      _mat4.compose(_pos, _quat, _scale);
      im.setMatrixAt(ii, _mat4);
      if (e.cpdColorFn) {
        const c = e.cpdColorFn(it, _col);
        if (c) { im.setColorAt(ii, c); usedCol = true; }
      }
    }
    im.instanceMatrix.needsUpdate = true;
    if (usedCol && im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingBox();
    im.computeBoundingSphere();
    im.castShadow = b.castShadow;
    im.receiveShadow = true;
    im.userData = {
      meshId: e.meshId,
      meta: e.meta,
      ueMatPath: e.ueMatPath,
      items: e.items,
      cat: e.cat,
      chunkId: e.chunkId,
    };
    return im;
  }

  /**
   * Builds compact `THREE.BatchedMesh` instances (when >= 2 geometries share a bucket and `THREE.BatchedMesh` exists)
   * or falls back to standard `THREE.InstancedMesh` for single-geometry buckets.
   * Returns `Array<THREE.Mesh>` ready to add to scene groups.
   */
  buildMeshes() {
    this._bucketIter = null;
    const outMeshes = [];
    let m;
    while ((m = this.buildNextBucket()) !== null) {
      outMeshes.push(m);
    }
    return outMeshes;
  }

  /** Resolves a Three.js Raycaster intersection on either `BatchedMesh` (`hit.batchId`) or `InstancedMesh` (`hit.instanceId`). */
  static resolveHit(hit) {
    const ud = hit?.object?.userData;
    if (!ud) return null;
    if (ud.isBatchedChunkMesh && hit.batchId !== undefined) {
      return ud.instanceLookup?.[hit.batchId] || null;
    }
    if (hit.instanceId !== undefined && ud.items) {
      return {
        meshId: ud.meshId,
        meta: ud.meta,
        ueMatPath: ud.ueMatPath,
        inst: ud.items[hit.instanceId] || null,
        cat: ud.cat,
        chunkId: ud.chunkId,
      };
    }
    return null;
  }
}
