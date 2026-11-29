// Static BVH collision world (raw or compact meshopt-encoded collision binary) and capsule character controller.
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";

const COMPACT_MAGIC = 0x31434b57; // Compact meshopt collision container header
const _box = new THREE.Box3();
const _seg = new THREE.Line3();
const _triPt = new THREE.Vector3();
const _capPt = new THREE.Vector3();
const _v = new THREE.Vector3();
const _ray = new THREE.Ray();
const _origin = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0);

/** Decodes a raw or meshopt-compressed collision binary buffer into an indexed BufferGeometry. */
export function parseCollisionBinary(bytes, meshoptDecoder = null) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos, idx;
  if (bytes.byteLength >= 20 && dv.getUint32(0, true) === COMPACT_MAGIC) {
    if (!meshoptDecoder) throw new Error("Compact collision binary requires MeshoptDecoder");
    const vc = dv.getUint32(4, true);
    const tc = dv.getUint32(8, true);
    const vb = dv.getUint32(12, true);
    const ib = dv.getUint32(16, true);
    if (bytes.byteLength < 20 + vb + ib) {
      throw new Error(`collision binary truncated: ${bytes.byteLength} < ${20 + vb + ib}`);
    }
    pos = new Float32Array(vc * 3);
    idx = new Uint32Array(tc * 3);
    meshoptDecoder.decodeVertexBuffer(new Uint8Array(pos.buffer), vc, 12, bytes.subarray(20, 20 + vb));
    meshoptDecoder.decodeIndexBuffer(new Uint8Array(idx.buffer), tc * 3, 4, bytes.subarray(20 + vb, 20 + vb + ib));
  } else {
    const vc = dv.getUint32(0, true);
    const tc = dv.getUint32(4, true);
    const need = 8 + vc * 12 + tc * 12;
    if (bytes.byteLength < need) {
      throw new Error(`collision binary truncated: ${bytes.byteLength} < ${need}`);
    }
    pos = new Float32Array(bytes.slice(8, 8 + vc * 12).buffer);
    idx = new Uint32Array(bytes.slice(8 + vc * 12, need).buffer);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

export class CollisionWorld {
  constructor(geometry, arenaJson) {
    this.geometry = geometry;
    this.bvh = new MeshBVH(geometry, { targetLeafSize: 16 });
    this.mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({ wireframe: true, color: 0x00ff88 }),
    );
    this.mesh.visible = false;
    this.mesh.userData.skipWarmUp = true;
    const pa = arenaJson?.playArea || { center: [0, 0, 0], radius: 50 };
    this.playCenter = new THREE.Vector3(...pa.center);
    this.playRadius = pa.radius;
    this.playBounds = pa.bounds || null;

    // Zero-allocation raycast scratch state using front-to-back BVH branch-and-bound shapecast.
    this._rcFarSq = Infinity;
    this._rcHit = false;
    this._rcPt = new THREE.Vector3();
    this._rcBestPt = new THREE.Vector3();
    this._rcBestN = new THREE.Vector3();
    this._rcBoxHit = new THREE.Vector3();
    const rayBoxEntryDistSq = (box) => {
      if (box.containsPoint(_ray.origin)) return 0;
      const p = _ray.intersectBox(box, this._rcBoxHit);
      return p !== null ? _ray.origin.distanceToSquared(p) : Infinity;
    };
    this._rcCallbacks = {
      boundsTraverseOrder: rayBoxEntryDistSq,
      intersectsBounds: (box, _isLeaf, score) => {
        const dSq = score !== undefined ? score : rayBoxEntryDistSq(box);
        return dSq <= this._rcFarSq;
      },
      intersectsTriangle: (tri) => {
        const hit = _ray.intersectTriangle(tri.a, tri.b, tri.c, false, this._rcPt);
        if (hit === null) return false;
        const dSq = _ray.origin.distanceToSquared(this._rcPt);
        if (dSq > this._rcFarSq) return false;
        this._rcFarSq = dSq;
        this._rcHit = true;
        this._rcBestPt.copy(this._rcPt);
        tri.getNormal(this._rcBestN);
        return false;
      },
    };
  }

  /** Checks whether `pos` lies inside the arena (`playBounds` rectangle if defined, else circular `playRadius`). */
  isInsideArena(pos, margin = 0) {
    const b = this.playBounds;
    if (b) {
      return pos.x >= b.minX + margin && pos.x <= b.maxX - margin &&
             pos.z >= b.minZ + margin && pos.z <= b.maxZ - margin;
    }
    const pr = this.playRadius - margin;
    return pr > 0 && Math.hypot(pos.x - this.playCenter.x, pos.z - this.playCenter.z) <= pr;
  }

  /** Clamps `pos` horizontally inside the arena (`playBounds` rectangle if defined, else circular `playRadius`). */
  clampToArena(pos, radius = 0) {
    const b = this.playBounds;
    if (b) {
      const x = THREE.MathUtils.clamp(pos.x, b.minX + radius, b.maxX - radius);
      const z = THREE.MathUtils.clamp(pos.z, b.minZ + radius, b.maxZ - radius);
      const clamped = x !== pos.x || z !== pos.z;
      pos.x = x;
      pos.z = z;
      return clamped;
    }
    const pc = this.playCenter;
    const pr = Math.max(0, this.playRadius - radius);
    const dx = pos.x - pc.x;
    const dz = pos.z - pc.z;
    const dd = Math.hypot(dx, dz);
    if (dd > pr && dd > 1e-8) {
      pos.x = pc.x + (dx / dd) * pr;
      pos.z = pc.z + (dz / dd) * pr;
      return true;
    }
    return false;
  }

  raycast(origin, dir, far, out = null) {
    _ray.origin.copy(origin);
    _ray.direction.copy(dir);
    this._rcFarSq = far != null && Number.isFinite(far) ? far * far : Infinity;
    this._rcHit = false;
    this.bvh.shapecast(this._rcCallbacks);
    if (!this._rcHit) return null;
    if (this._rcBestN.lengthSq() < 1e-12) this._rcBestN.set(0, 1, 0);
    if (this._rcBestN.dot(dir) > 0) this._rcBestN.negate();
    const distance = Math.sqrt(this._rcFarSq);
    if (out) {
      out.point.copy(this._rcBestPt);
      out.normal.copy(this._rcBestN);
      out.distance = distance;
      return out;
    }
    return { point: this._rcBestPt.clone(), normal: this._rcBestN.clone(), distance };
  }

  groundAt(x, z, fromY, maxDrop, out = null) {
    _origin.set(x, fromY, z);
    return this.raycast(_origin, DOWN, maxDrop, out);
  }
}

export class CapsuleController {
  constructor(world, capsule, opts = {}) {
    this.world = world;
    this.radius = capsule.radius;
    this.height = Math.max(2 * capsule.halfHeight, 2 * capsule.radius);
    this.stepHeight = opts.stepHeight ?? Math.min(0.45, this.height * 0.25);
    this.snap = opts.snap ?? 0.35;
    this.gravity = opts.gravity ?? 9.8 * 2.2;
    this.vy = 0;
    this.grounded = false;
    this.noGravity = false;
    this.limitArea = opts.limitArea ?? true;
    this.areaLatch = opts.areaLatch ?? false;
    this._rayHit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };
    this._pushed = false;
    this._shapecastArgs = {
      intersectsBounds: (b) => b.intersectsBox(_box),
      intersectsTriangle: (tri) => {
        const r = this.radius;
        const d = tri.closestPointToSegment(_seg, _triPt, _capPt);
        if (d < r) {
          _v.subVectors(_capPt, _triPt);
          _v.y = 0;
          const l = _v.length();
          if (l < 1e-6) return false;
          _v.multiplyScalar((r - d) / l);
          _seg.start.add(_v);
          _seg.end.add(_v);
          this._pushed = true;
        }
        return false;
      },
    };
  }

  move(pos, delta, dt) {
    if (!this.noGravity) {
      if (!this.grounded || this.vy > 0) this.vy -= this.gravity * dt;
      else this.vy = Math.min(this.vy, 0);
      delta.y += this.vy * dt;
    } else {
      this.vy = 0;
    }
    pos.add(delta);

    // Horizontal wall resolution starting at stepHeight so stairs and low ledges are climbable.
    const r = this.radius;
    const bottom = this.stepHeight + r;
    const top = Math.max(bottom, this.height - r);
    for (let iter = 0; iter < 3; iter++) {
      _seg.start.set(pos.x, pos.y + bottom, pos.z);
      _seg.end.set(pos.x, pos.y + top, pos.z);
      _box.makeEmpty();
      _box.expandByPoint(_seg.start);
      _box.expandByPoint(_seg.end);
      _box.min.addScalar(-r);
      _box.max.addScalar(r);
      this._pushed = false;
      this.world.bvh.shapecast(this._shapecastArgs);
      pos.x = _seg.start.x;
      pos.z = _seg.start.z;
      if (!this._pushed) break;
    }

    // Play-area boundary constraint (rectangular playBounds or circular playRadius).
    if (!this.limitArea && this.areaLatch && this.world.isInsideArena?.(pos, r)) this.limitArea = true;
    if (this.limitArea && this.world.clampToArena) this.world.clampToArena(pos, r);

    // Ground raycast and floor snap.
    this.grounded = false;
    const from = pos.y + this.stepHeight + 0.05;
    const reach = this.stepHeight + 0.05 + (this.vy <= 0 && !this.noGravity ? this.snap : 0);
    const g = this.world.groundAt(pos.x, pos.z, from, reach, this._rayHit);
    if (g && g.normal.y > 0.45) {
      if (this.noGravity) {
        if (g.point.y > pos.y) pos.y = g.point.y;
      } else if (this.vy <= 0) {
        pos.y = g.point.y;
        this.vy = 0;
        this.grounded = true;
      }
    }

    // Out-of-bounds floor recovery safety net.
    if (pos.y < this.world.playCenter.y - 50) {
      const safe = this.world.groundAt(pos.x, pos.z, this.world.playCenter.y + 100, 400, this._rayHit);
      pos.y = safe ? safe.point.y : this.world.playCenter.y;
      this.vy = 0;
    }
    return pos;
  }
}
