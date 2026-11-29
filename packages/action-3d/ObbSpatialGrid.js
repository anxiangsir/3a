// Dynamic spatial hash of 2D-upright Oriented Bounding Boxes (OBBs) & AABBs for large streaming worlds in 3a/3d.
// Supports chunk-scoped registration/eviction, exact rotated thin-wall capsule push-out (zero phantom diagonal AABB corners),
// parkour ledge mantle probing, and fast ground/rooftop height queries.
import * as THREE from "three";

const _box = new THREE.Box3();
const _localBox = new THREE.Box3();
const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _centerLocal = new THREE.Vector3();
const _centerWorld = new THREE.Vector3();
const _axisX = new THREE.Vector3();
const _axisY = new THREE.Vector3();
const _axisZ = new THREE.Vector3();
const _push = new THREE.Vector2();

export class ObbSpatialGrid {
  constructor({ cellSize = 4.0 } = {}) {
    this.cellSize = cellSize;
    this.grid = new Map(); // "gx,gz" -> Array<ColliderEntry>
    this._seen = new Set();
  }

  get size() {
    return this.grid.size;
  }

  values() {
    return this.grid.values();
  }

  entries() {
    return this.grid.entries();
  }

  clear() {
    this.grid.clear();
  }

  /** Removes all colliders registered under `chunkId`. */
  evictChunk(chunkId) {
    for (const [key, list] of this.grid.entries()) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].chunkId === chunkId) list.splice(i, 1);
      }
      if (list.length === 0) this.grid.delete(key);
    }
  }

  /** Registers an array of placed instances (`{ p, q, s }`) for a mesh with local `[bMin, bMax]`. */
  registerInstances({ bMin, bMax, items, category = "building", chunkId = "macro", maxSpan = 68, isWallFn = null }) {
    _localBox.min.set(bMin[0], bMin[1], bMin[2]);
    _localBox.max.set(bMax[0], bMax[1], bMax[2]);
    const lSizeX = bMax[0] - bMin[0];
    const lSizeZ = bMax[2] - bMin[2];
    _centerLocal.set(
      (bMin[0] + bMax[0]) * 0.5,
      (bMin[1] + bMax[1]) * 0.5,
      (bMin[2] + bMax[2]) * 0.5,
    );

    const cs = this.cellSize;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      _pos.set(it.p[0], it.p[1], it.p[2]);
      _quat.set(it.q[0], it.q[1], it.q[2], it.q[3]).normalize();
      _scale.set(it.s[0], it.s[1], it.s[2]);
      _mat.compose(_pos, _quat, _scale);
      _box.copy(_localBox).applyMatrix4(_mat);

      const sx = _box.max.x - _box.min.x;
      const sy = _box.max.y - _box.min.y;
      const sz = _box.max.z - _box.min.z;
      if (sx > maxSpan || sz > maxSpan) continue;

      _axisY.set(0, 1, 0).applyQuaternion(_quat);
      const upright = Math.abs(_axisY.y) > 0.94;
      let useObb = false;
      let ux = 1, uz = 0, vx = 0, vz = 1, hx = sx * 0.5, hz = sz * 0.5;
      _centerWorld.copy(_centerLocal).multiply(_scale).applyQuaternion(_quat).add(_pos);

      if (upright) {
        _axisX.set(1, 0, 0).applyQuaternion(_quat);
        _axisZ.set(0, 0, 1).applyQuaternion(_quat);
        const lenX = Math.hypot(_axisX.x, _axisX.z);
        const lenZ = Math.hypot(_axisZ.x, _axisZ.z);
        if (lenX > 0.92 && lenZ > 0.92) {
          useObb = true;
          ux = _axisX.x / lenX;
          uz = _axisX.z / lenX;
          vx = _axisZ.x / lenZ;
          vz = _axisZ.z / lenZ;
          hx = Math.max(0.06, Math.abs(lSizeX * it.s[0]) * 0.5);
          hz = Math.max(0.06, Math.abs(lSizeZ * it.s[2]) * 0.5);
        }
      }

      const isWall = isWallFn
        ? isWallFn({ category, sx, sy, sz, hx, hz })
        : (category === "building" && sy > 0.62) || ((category === "lego_prop" || category === "scenery") && sy > 0.72 && (hx > 0.28 || hz > 0.28));

      const entry = {
        chunkId,
        minX: _box.min.x, minY: _box.min.y, minZ: _box.min.z,
        maxX: _box.max.x, maxY: _box.max.y, maxZ: _box.max.z,
        useObb,
        cx: _centerWorld.x,
        cz: _centerWorld.z,
        ux, uz, vx, vz, hx, hz,
        cat: category,
        isWall,
      };

      const gx0 = Math.floor(entry.minX / cs);
      const gx1 = Math.floor(entry.maxX / cs);
      const gz0 = Math.floor(entry.minZ / cs);
      const gz1 = Math.floor(entry.maxZ / cs);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = `${gx},${gz}`;
          let list = this.grid.get(key);
          if (!list) { list = []; this.grid.set(key, list); }
          list.push(entry);
        }
      }
    }
  }

  pointTouchesFootprint(b, x, z, pad = 0.14) {
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) return false;
    if (!b.useObb) return true;
    const dx = x - b.cx;
    const dz = z - b.cz;
    const lx = Math.abs(dx * b.ux + dz * b.uz);
    const lz = Math.abs(dx * b.vx + dz * b.vz);
    return lx <= b.hx + pad && lz <= b.hz + pad;
  }

  sampleGroundHeight(x, curY, z, stepUpMax = 0.78, floorFallback = -0.05) {
    let bestY = floorFallback;
    const cs = this.cellSize;
    const gx = Math.floor(x / cs);
    const gz = Math.floor(z / cs);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = this.grid.get(`${gx + ox},${gz + oz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (b.maxY <= bestY || b.maxY > curY + stepUpMax) continue;
          if (this.pointTouchesFootprint(b, x, z, 0.16)) {
            bestY = b.maxY;
          }
        }
      }
    }
    return bestY;
  }

  /**
   * Returns the lowest solid underside (`minY`) directly above a character's head within `maxReach`,
   * or `Infinity` when unobstructed. Prevents upward jumps from phasing through balconies/overpasses.
   */
  sampleCeilingHeight(x, footY, z, headHeight = 1.65, maxReach = 4.0) {
    let lowestY = Infinity;
    const cs = this.cellSize;
    const gx = Math.floor(x / cs);
    const gz = Math.floor(z / cs);
    const headBase = footY + headHeight * 0.55;
    const ceilingCap = footY + headHeight + maxReach;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = this.grid.get(`${gx + ox},${gz + oz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          // Require solid slab thickness (>0.15m) OR a structural building roof slab (>2.2m wide)
          const isRoofSlab = b.cat === "building" && (b.hx >= 1.1 || b.hz >= 1.1);
          if (b.maxY - b.minY < 0.15 && !isRoofSlab) continue;
          if (b.minY < headBase || b.minY > ceilingCap || b.minY >= lowestY) continue;
          if (this.pointTouchesFootprint(b, x, z, 0.08)) {
            lowestY = b.minY;
          }
        }
      }
    }
    return lowestY;
  }

  computeCirclePush(b, px, pz, r, outPush) {
    if (px + r <= b.minX || px - r >= b.maxX || pz + r <= b.minZ || pz - r >= b.maxZ) return false;
    if (b.useObb) {
      const dx = px - b.cx;
      const dz = pz - b.cz;
      const lx = dx * b.ux + dz * b.uz;
      const lz = dx * b.vx + dz * b.vz;
      if (Math.abs(lx) >= b.hx + r || Math.abs(lz) >= b.hz + r) return false;

      const clx = THREE.MathUtils.clamp(lx, -b.hx, b.hx);
      const clz = THREE.MathUtils.clamp(lz, -b.hz, b.hz);
      const diffX = lx - clx;
      const diffZ = lz - clz;
      const distSq = diffX * diffX + diffZ * diffZ;
      if (distSq >= r * r) return false;

      let pushLx = 0, pushLz = 0;
      if (distSq > 1e-6) {
        const dist = Math.sqrt(distSq);
        const pen = r - dist;
        pushLx = (diffX / dist) * pen;
        pushLz = (diffZ / dist) * pen;
      } else {
        const penX = b.hx - Math.abs(lx) + r;
        const penZ = b.hz - Math.abs(lz) + r;
        if (penX < penZ) pushLx = (lx >= 0 ? 1 : -1) * penX;
        else pushLz = (lz >= 0 ? 1 : -1) * penZ;
      }
      outPush.x = pushLx * b.ux + pushLz * b.vx;
      outPush.y = pushLx * b.uz + pushLz * b.vz;
      return true;
    }

    const clx = THREE.MathUtils.clamp(px, b.minX, b.maxX);
    const clz = THREE.MathUtils.clamp(pz, b.minZ, b.maxZ);
    const diffX = px - clx;
    const diffZ = pz - clz;
    const distSq = diffX * diffX + diffZ * diffZ;
    if (distSq >= r * r) return false;
    if (distSq > 1e-6) {
      const dist = Math.sqrt(distSq);
      const pen = r - dist;
      outPush.x = (diffX / dist) * pen;
      outPush.y = (diffZ / dist) * pen;
    } else {
      const cx = (b.minX + b.maxX) * 0.5;
      const cz = (b.minZ + b.maxZ) * 0.5;
      const hx = (b.maxX - b.minX) * 0.5;
      const hz = (b.maxZ - b.minZ) * 0.5;
      const penX = hx - Math.abs(px - cx) + r;
      const penZ = hz - Math.abs(pz - cz) + r;
      if (penX < penZ) { outPush.x = (px >= cx ? 1 : -1) * penX; outPush.y = 0; }
      else { outPush.x = 0; outPush.y = (pz >= cz ? 1 : -1) * penZ; }
    }
    return true;
  }

  /** Resolves horizontal capsule penetration against OBB walls; writes outward normal into `outNormal` (Vector2). */
  resolveCapsule(pos, footOffset = 0.72, headOffset = 1.65, r = 0.36, maxIters = 3, outNormal = null) {
    let hitAny = false;
    const footY = pos.y + footOffset;
    const headY = pos.y + headOffset;
    const cs = this.cellSize;
    if (outNormal) outNormal.set(0, 0);

    for (let iter = 0; iter < maxIters; iter++) {
      let moved = false;
      this._seen.clear();
      const gx0 = Math.floor((pos.x - r - 0.5) / cs);
      const gx1 = Math.floor((pos.x + r + 0.5) / cs);
      const gz0 = Math.floor((pos.z - r - 0.5) / cs);
      const gz1 = Math.floor((pos.z + r + 0.5) / cs);

      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const list = this.grid.get(`${gx},${gz}`);
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const b = list[i];
            if (!b.isWall || this._seen.has(b)) continue;
            this._seen.add(b);
            if (b.maxY <= footY || b.minY >= headY) continue;
            if (this.computeCirclePush(b, pos.x, pos.z, r, _push)) {
              const pmag = Math.hypot(_push.x, _push.y);
              if (pmag > 0.0001 && pmag < 2.4) {
                pos.x += _push.x;
                pos.z += _push.y;
                if (outNormal) {
                  outNormal.x += _push.x / pmag;
                  outNormal.y += _push.y / pmag;
                }
                hitAny = true;
                moved = true;
              }
            }
          }
        }
      }
      if (!moved) break;
    }
    if (hitAny && outNormal && outNormal.lengthSq() > 1e-6) outNormal.normalize();
    return hitAny;
  }

  isBlocked(nx, y, nz, r = 0.36, footOffset = 0.72, headOffset = 1.65) {
    const footY = y + footOffset;
    const headY = y + headOffset;
    const cs = this.cellSize;
    const gx0 = Math.floor((nx - r) / cs);
    const gx1 = Math.floor((nx + r) / cs);
    const gz0 = Math.floor((nz - r) / cs);
    const gz1 = Math.floor((nz + r) / cs);

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = this.grid.get(`${gx},${gz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (!b.isWall) continue;
          if (b.maxY <= footY || b.minY >= headY) continue;
          if (this.computeCirclePush(b, nx, nz, r, _push)) return true;
        }
      }
    }
    return false;
  }
}
