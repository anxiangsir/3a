// Bilinear grid heightfield with sparse null-cell fallback, roadway bounds clamping,
// and CollisionWorld-compatible groundAt / raycast queries.
import * as THREE from "three";

const _pt = new THREE.Vector3();

export class HeightfieldGrid {
  /**
   * @param {object} spec
   * @param {number} spec.minX
   * @param {number} spec.minZ
   * @param {number} spec.step
   * @param {(number|null)[][] | Float32Array} spec.values  Row-major `[iz][ix]` grid or flat Float32Array
   * @param {number} [spec.cols]                            Required when `values` is a flat typed array
   * @param {number} [spec.rows]                            Required when `values` is a flat typed array
   * @param {{ minX: number, maxX: number, minZ: number, maxZ: number }} [spec.bounds]
   */
  constructor(spec) {
    this.minX = spec.minX;
    this.minZ = spec.minZ;
    this.step = spec.step;
    this.values = spec.values;
    this._is2D = Array.isArray(spec.values);
    this.rows = this._is2D ? spec.values.length : (spec.rows ?? 0);
    this.cols = this._is2D ? (spec.values[0]?.length ?? 0) : (spec.cols ?? 0);
    this.bounds = spec.bounds || {
      minX: this.minX,
      maxX: this.minX + Math.max(0, this.cols - 1) * this.step,
      minZ: this.minZ,
      maxZ: this.minZ + Math.max(0, this.rows - 1) * this.step,
    };
    this.playBounds = this.bounds;
    this.playCenter = new THREE.Vector3(
      (this.bounds.minX + this.bounds.maxX) * 0.5,
      this.sampleHeight((this.bounds.minX + this.bounds.maxX) * 0.5, (this.bounds.minZ + this.bounds.maxZ) * 0.5),
      (this.bounds.minZ + this.bounds.maxZ) * 0.5,
    );
    this.playRadius = Math.hypot(
      (this.bounds.maxX - this.bounds.minX) * 0.5,
      (this.bounds.maxZ - this.bounds.minZ) * 0.5,
    );
  }

  _cell(iz, ix) {
    if (this._is2D) return this.values[iz]?.[ix] ?? null;
    const v = this.values[iz * this.cols + ix];
    return Number.isFinite(v) ? v : null;
  }

  /** Bilinear height sample at `(x, z)` with automatic neighbor-average fallback for sparse `null` cells. */
  sampleHeight(x, z) {
    if (this.rows < 2 || this.cols < 2) return 0;
    const gx = Math.max(0, Math.min(this.cols - 1.001, (x - this.minX) / this.step));
    const gz = Math.max(0, Math.min(this.rows - 1.001, (z - this.minZ) / this.step));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const u = gx - ix;
    const v = gz - iz;
    const a = this._cell(iz, ix);
    const b = this._cell(iz, ix + 1);
    const c = this._cell(iz + 1, ix);
    const d = this._cell(iz + 1, ix + 1);
    let sum = 0;
    let count = 0;
    if (a !== null) { sum += a; count++; }
    if (b !== null) { sum += b; count++; }
    if (c !== null) { sum += c; count++; }
    if (d !== null) { sum += d; count++; }
    const fallback = count > 0 ? sum / count : 0;
    const ha = a ?? fallback;
    const hb = b ?? fallback;
    const hc = c ?? fallback;
    const hd = d ?? fallback;
    return (ha * (1 - u) + hb * u) * (1 - v) + (hc * (1 - u) + hd * u) * v;
  }

  normalAt(x, z, out = new THREE.Vector3()) {
    const eps = Math.max(0.25, this.step * 0.5);
    const hL = this.sampleHeight(x - eps, z);
    const hR = this.sampleHeight(x + eps, z);
    const hD = this.sampleHeight(x, z - eps);
    const hU = this.sampleHeight(x, z + eps);
    return out.set(hL - hR, 2 * eps, hD - hU).normalize();
  }

  isInsideArena(pos, margin = 0) {
    const b = this.bounds;
    return (
      pos.x >= b.minX + margin &&
      pos.x <= b.maxX - margin &&
      pos.z >= b.minZ + margin &&
      pos.z <= b.maxZ - margin
    );
  }

  clampToArena(pos, radius = 0) {
    const b = this.bounds;
    const x = THREE.MathUtils.clamp(pos.x, b.minX + radius, b.maxX - radius);
    const z = THREE.MathUtils.clamp(pos.z, b.minZ + radius, b.maxZ - radius);
    const clamped = x !== pos.x || z !== pos.z;
    pos.x = x;
    pos.z = z;
    return clamped;
  }

  groundAt(x, z, fromY = 100, maxDrop = 200, out = null) {
    const y = this.sampleHeight(x, z);
    const dist = fromY - y;
    if (dist < -0.05 || dist > maxDrop) return null;
    const d = Math.max(0, dist);
    if (out) {
      out.point.set(x, y, z);
      this.normalAt(x, z, out.normal);
      out.distance = d;
      return out;
    }
    return {
      point: new THREE.Vector3(x, y, z),
      normal: this.normalAt(x, z, new THREE.Vector3()),
      distance: d,
    };
  }

  raycast(origin, dir, far = 100, out = null) {
    // Fast path for vertical downward rays (used by OrbitCamera floor lift and CapsuleController)
    if (Math.abs(dir.x) < 1e-5 && Math.abs(dir.z) < 1e-5 && dir.y < 0) {
      return this.groundAt(origin.x, origin.z, origin.y, far, out);
    }
    const maxDist = Number.isFinite(far) ? far : 100;
    const steps = Math.max(8, Math.min(96, Math.ceil(maxDist / Math.max(0.35, this.step * 0.75))));
    let prevT = 0;
    let prevAbove = origin.y - this.sampleHeight(origin.x, origin.z);
    for (let i = 1; i <= steps; i++) {
      const t = (maxDist * i) / steps;
      _pt.copy(origin).addScaledVector(dir, t);
      const h = this.sampleHeight(_pt.x, _pt.z);
      const above = _pt.y - h;
      if (above <= 0 && prevAbove >= 0) {
        const frac = prevAbove / Math.max(1e-6, prevAbove - above);
        const hitT = prevT + (t - prevT) * frac;
        const hx = origin.x + dir.x * hitT;
        const hz = origin.z + dir.z * hitT;
        const hy = this.sampleHeight(hx, hz);
        if (out) {
          out.point.set(hx, hy, hz);
          this.normalAt(hx, hz, out.normal);
          out.distance = hitT;
          return out;
        }
        return {
          point: new THREE.Vector3(hx, hy, hz),
          normal: this.normalAt(hx, hz, new THREE.Vector3()),
          distance: hitT,
        };
      }
      prevT = t;
      prevAbove = above;
    }
    return null;
  }
}
