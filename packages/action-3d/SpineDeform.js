// Portions ported from amirmushichge/worm-rider src/wormrig.js — MIT, Copyright (c) 2026 Amir Mušić
// Portions ported from 0xCodez/thousand-peaks src/50_dragon.js — MIT, Copyright (c) 2026 Beyond Dev
//
// Spine-driven body deformation: a head position lays a fixed-spacing trail (ring buffer), the trail is
// resampled by arc length into an N-point spine with rotation-minimizing frames (double reflection), the
// spine is uploaded to an RGBA32F DataTexture, and an onBeforeCompile patch bends a straight body mesh
// (modelled along one local axis) onto the spine in the vertex shader — normals, tangents and the shadow
// depth/distance passes included. `deformPointCpu` mirrors the shader for picking and collision.
//
// Conventions: spine index 0 is the head; arc length s grows toward the tail. The tangent T points forward
// (toward the head), N is the roll-stable "up" of the cross-section and B = N x T. A body modelled along +axis
// (forward) maps local (axis, u, v) to (T, B, N) with (u, v) = (x, y) for axis "z", (z, x) for "y", (y, z)
// for "x"; local axis coordinate a maps to s = offset - a. Spine coordinates are in the mesh's local space.
import * as THREE from "three";

const AXES = {
  x: { ga: "x", gu: "y", gv: "z" },
  y: { ga: "y", gu: "z", gv: "x" },
  z: { ga: "z", gu: "x", gv: "y" },
};
const EPS2 = 1e-20;

function axisSpec(axis) {
  const spec = AXES[axis];
  if (!spec) throw new Error(`SpineDeform: axis must be "x", "y" or "z" (got ${axis})`);
  return spec;
}

/**
 * An N-point spine at uniform arc spacing with rotation-minimizing frames. All buffers are preallocated
 * Float32Arrays (xyz per point) so they can be uploaded to the GPU verbatim.
 */
export class SpineCurve {
  /**
   * @param {object} [opts]
   * @param {number} [opts.count=64] spine points (>= 2)
   * @param {number} [opts.spacing=0.25] arc length between consecutive points
   * @param {{x:number,y:number,z:number}} [opts.up] roll reference for the head frame (default +Y)
   * @param {"up"|"transport"} [opts.frameMode="up"] "up": head normal = `up` projected off the head tangent
   *   (falls back to transport when the tangent is parallel to `up`); "transport": the previous head normal
   *   is carried over to the new head tangent, so roll never jumps but may drift.
   */
  constructor({ count = 64, spacing = 0.25, up = null, frameMode = "up" } = {}) {
    if (!(count >= 2)) throw new Error("SpineCurve: count must be >= 2");
    if (!(spacing > 0)) throw new Error("SpineCurve: spacing must be > 0");
    this.count = count | 0;
    this.spacing = spacing;
    this.length = (this.count - 1) * spacing;
    this.up = new THREE.Vector3(0, 1, 0);
    if (up) this.up.set(up.x, up.y, up.z).normalize();
    this.frameMode = frameMode;
    this.positions = new Float32Array(this.count * 3);
    this.tangents = new Float32Array(this.count * 3);
    this.normals = new Float32Array(this.count * 3);
    this.binormals = new Float32Array(this.count * 3);
    // Head frame of the previous computeFrames() call (transport fallback).
    this._t0 = new Float64Array([0, 0, 1]);
    this._n0 = new Float64Array([0, 1, 0]);
    for (let i = 0; i < this.count; i++) {
      this.positions[i * 3 + 2] = -i * spacing;
      this.tangents[i * 3 + 2] = 1;
      this.normals[i * 3 + 1] = 1;
      this.binormals[i * 3] = 1;
    }
  }

  /**
   * Resamples a polyline (flat xyz, index 0 = head) at uniform arc length into `positions`, extrapolating
   * along the last segment when the polyline is shorter than the spine, then recomputes frames.
   * @param {ArrayLike<number>} points
   * @param {number} [pointCount]
   * @returns {this}
   */
  setFromPolyline(points, pointCount = (points.length / 3) | 0) {
    const P = this.positions, n = this.count, ds = this.spacing;
    if (pointCount < 2) {
      const x = pointCount ? points[0] : 0, y = pointCount ? points[1] : 0, z = pointCount ? points[2] : 0;
      for (let i = 0; i < n; i++) { P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z; }
      return this.computeFrames();
    }
    let j = 0, a0 = 0;
    let seg = Math.hypot(points[3] - points[0], points[4] - points[1], points[5] - points[2]);
    for (let i = 0; i < n; i++) {
      const s = i * ds;
      while (j < pointCount - 2 && a0 + seg < s) {
        a0 += seg; j++;
        const o = j * 3;
        seg = Math.hypot(points[o + 3] - points[o], points[o + 4] - points[o + 1], points[o + 5] - points[o + 2]);
      }
      const o = j * 3, t = seg > 1e-12 ? (s - a0) / seg : 0;
      P[i * 3] = points[o] + (points[o + 3] - points[o]) * t;
      P[i * 3 + 1] = points[o + 1] + (points[o + 4] - points[o + 1]) * t;
      P[i * 3 + 2] = points[o + 2] + (points[o + 5] - points[o + 2]) * t;
    }
    return this.computeFrames();
  }

  /**
   * Recomputes tangents (second-order differences) and rotation-minimizing normals/binormals from `positions`
   * using the double-reflection method (Wang et al. 2008). Allocation-free.
   * @returns {this}
   */
  computeFrames() {
    const P = this.positions, T = this.tangents, N = this.normals, B = this.binormals, n = this.count;
    // Tangents: forward = toward the head (decreasing index); second-order differences at both ends too.
    for (let i = 0; i < n; i++) {
      let x, y, z;
      if (i > 0 && i < n - 1) {
        const a = (i - 1) * 3, b = (i + 1) * 3;
        x = P[a] - P[b]; y = P[a + 1] - P[b + 1]; z = P[a + 2] - P[b + 2];
      } else if (n < 3) {
        x = P[0] - P[3]; y = P[1] - P[4]; z = P[2] - P[5];
      } else if (i === 0) {
        x = 3 * P[0] - 4 * P[3] + P[6]; y = 3 * P[1] - 4 * P[4] + P[7]; z = 3 * P[2] - 4 * P[5] + P[8];
      } else {
        const a = (n - 1) * 3, b = a - 3, c = a - 6;
        x = 4 * P[b] - 3 * P[a] - P[c]; y = 4 * P[b + 1] - 3 * P[a + 1] - P[c + 1]; z = 4 * P[b + 2] - 3 * P[a + 2] - P[c + 2];
      }
      const l2 = x * x + y * y + z * z;
      if (l2 > EPS2) {
        const il = 1 / Math.sqrt(l2);
        x *= il; y *= il; z *= il;
      } else if (i > 0) {
        x = T[i * 3 - 3]; y = T[i * 3 - 2]; z = T[i * 3 - 1];
      } else {
        x = this._t0[0]; y = this._t0[1]; z = this._t0[2];
      }
      T[i * 3] = x; T[i * 3 + 1] = y; T[i * 3 + 2] = z;
    }
    // Head normal. "up" mode projects `up` off the head *chord* (actual motion, never the curvature-extrapolated
    // end tangent, which can overshoot past vertical and flip the roll), then rotates it minimally onto T[0].
    const tx = T[0], ty = T[1], tz = T[2];
    let nx = 0, ny = 0, nz = 0, ok = false;
    if (this.frameMode !== "transport") {
      let cx = P[0] - P[3], cy = P[1] - P[4], cz = P[2] - P[5];
      const cl = Math.hypot(cx, cy, cz);
      if (cl > 1e-10) { cx /= cl; cy /= cl; cz /= cl; } else { cx = tx; cy = ty; cz = tz; }
      const u = this.up, d = u.x * cx + u.y * cy + u.z * cz;
      nx = u.x - d * cx; ny = u.y - d * cy; nz = u.z - d * cz;
      ok = nx * nx + ny * ny + nz * nz > 1e-8;
      const ct = 1 + cx * tx + cy * ty + cz * tz;
      if (ok && ct > 1e-6) {
        // Minimal rotation chord -> T[0] of a vector perpendicular to the chord.
        const k = (nx * tx + ny * ty + nz * tz) / ct;
        nx -= k * (cx + tx); ny -= k * (cy + ty); nz -= k * (cz + tz);
      }
    }
    if (!ok) {
      const p = this._n0, d = p[0] * tx + p[1] * ty + p[2] * tz;
      nx = p[0] - d * tx; ny = p[1] - d * ty; nz = p[2] - d * tz;
      ok = nx * nx + ny * ny + nz * nz > 1e-8;
    }
    if (!ok) {
      // Any perpendicular: cross T with the world axis it is least aligned with.
      const ax = Math.abs(tx), ay = Math.abs(ty), az = Math.abs(tz);
      if (ax <= ay && ax <= az) { nx = 0; ny = tz; nz = -ty; }
      else if (ay <= az) { nx = -tz; ny = 0; nz = tx; }
      else { nx = ty; ny = -tx; nz = 0; }
    }
    let il = 1 / Math.hypot(nx, ny, nz);
    N[0] = nx * il; N[1] = ny * il; N[2] = nz * il;
    this._t0[0] = tx; this._t0[1] = ty; this._t0[2] = tz;
    this._n0[0] = N[0]; this._n0[1] = N[1]; this._n0[2] = N[2];
    // Double reflection: reflect (r, t) across the bisector plane of x_i -> x_{i+1}, then across the plane
    // that maps the reflected tangent onto t_{i+1}.
    for (let i = 0; i < n - 1; i++) {
      const o = i * 3, q = o + 3;
      const v1x = P[q] - P[o], v1y = P[q + 1] - P[o + 1], v1z = P[q + 2] - P[o + 2];
      const c1 = v1x * v1x + v1y * v1y + v1z * v1z;
      let rx = N[o], ry = N[o + 1], rz = N[o + 2];
      let lx = T[o], ly = T[o + 1], lz = T[o + 2];
      if (c1 > EPS2) {
        const kr = (2 / c1) * (v1x * rx + v1y * ry + v1z * rz), kt = (2 / c1) * (v1x * lx + v1y * ly + v1z * lz);
        rx -= kr * v1x; ry -= kr * v1y; rz -= kr * v1z;
        lx -= kt * v1x; ly -= kt * v1y; lz -= kt * v1z;
      }
      const t1x = T[q], t1y = T[q + 1], t1z = T[q + 2];
      const v2x = t1x - lx, v2y = t1y - ly, v2z = t1z - lz, c2 = v2x * v2x + v2y * v2y + v2z * v2z;
      if (c2 > EPS2) {
        const k = (2 / c2) * (v2x * rx + v2y * ry + v2z * rz);
        rx -= k * v2x; ry -= k * v2y; rz -= k * v2z;
      }
      // Re-orthonormalize against t_{i+1} so float drift never accumulates.
      const d = rx * t1x + ry * t1y + rz * t1z;
      rx -= d * t1x; ry -= d * t1y; rz -= d * t1z;
      const l2 = rx * rx + ry * ry + rz * rz;
      if (l2 > 1e-12) {
        il = 1 / Math.sqrt(l2);
        N[q] = rx * il; N[q + 1] = ry * il; N[q + 2] = rz * il;
      } else {
        N[q] = N[o]; N[q + 1] = N[o + 1]; N[q + 2] = N[o + 2];
      }
    }
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      B[o] = N[o + 1] * T[o + 2] - N[o + 2] * T[o + 1];
      B[o + 1] = N[o + 2] * T[o] - N[o] * T[o + 2];
      B[o + 2] = N[o] * T[o + 1] - N[o + 1] * T[o];
    }
    return this;
  }

  /**
   * Interpolated frame at arc length `s` (clamped to [0, length]) — the same math the vertex shader runs.
   * Any output may be null.
   * @param {number} s
   * @param {THREE.Vector3|null} outPosition
   * @param {THREE.Vector3|null} [outTangent]
   * @param {THREE.Vector3|null} [outNormal]
   * @param {THREE.Vector3|null} [outBinormal]
   */
  sample(s, outPosition, outTangent = null, outNormal = null, outBinormal = null) {
    sampleFrame(this, s);
    if (outPosition) outPosition.set(_f[0], _f[1], _f[2]);
    if (outTangent) outTangent.set(_f[3], _f[4], _f[5]);
    if (outNormal) outNormal.set(_f[6], _f[7], _f[8]);
    if (outBinormal) outBinormal.set(_f[9], _f[10], _f[11]);
    return outPosition;
  }
}

// Scratch frame: P(0..2) T(3..5) N(6..8) B(9..11).
const _f = new Float64Array(12);

function sampleFrame(spine, s) {
  const P = spine.positions, T = spine.tangents, N = spine.normals, n = spine.count;
  const sc = s < 0 ? 0 : s > spine.length ? spine.length : s;
  const f = sc / spine.spacing, k = Math.min(Math.floor(f), n - 2), t = f - k, o = k * 3, q = o + 3;
  _f[0] = P[o] + (P[q] - P[o]) * t;
  _f[1] = P[o + 1] + (P[q + 1] - P[o + 1]) * t;
  _f[2] = P[o + 2] + (P[q + 2] - P[o + 2]) * t;
  let tx = T[o] + (T[q] - T[o]) * t, ty = T[o + 1] + (T[q + 1] - T[o + 1]) * t, tz = T[o + 2] + (T[q + 2] - T[o + 2]) * t;
  let il = 1 / Math.hypot(tx, ty, tz);
  tx *= il; ty *= il; tz *= il;
  let nx = N[o] + (N[q] - N[o]) * t, ny = N[o + 1] + (N[q + 1] - N[o + 1]) * t, nz = N[o + 2] + (N[q + 2] - N[o + 2]) * t;
  const d = nx * tx + ny * ty + nz * tz;
  nx -= d * tx; ny -= d * ty; nz -= d * tz;
  il = 1 / Math.hypot(nx, ny, nz);
  nx *= il; ny *= il; nz *= il;
  _f[3] = tx; _f[4] = ty; _f[5] = tz;
  _f[6] = nx; _f[7] = ny; _f[8] = nz;
  _f[9] = ny * tz - nz * ty; _f[10] = nz * tx - nx * tz; _f[11] = nx * ty - ny * tx;
  return sc;
}

/**
 * Fixed-spacing head trail in a ring buffer, resampled by arc length into a {@link SpineCurve}.
 * The head polyline is head -> newest trail point (`remainder` long) -> older points (`spacing` apart).
 */
export class SpineTrail {
  /**
   * @param {object} [opts]
   * @param {number} [opts.spacing=0.25] distance between laid trail points
   * @param {number} [opts.count=64] spine points
   * @param {number} [opts.segment=spacing] spine arc spacing
   * @param {number} [opts.capacity] ring capacity (default: enough to cover the spine + 2)
   * @param {{x:number,y:number,z:number}} [opts.up] see {@link SpineCurve}
   * @param {"up"|"transport"} [opts.frameMode] see {@link SpineCurve}
   */
  constructor({ spacing = 0.25, count = 64, segment = spacing, capacity = 0, up = null, frameMode = "up" } = {}) {
    if (!(spacing > 0)) throw new Error("SpineTrail: spacing must be > 0");
    this.spacing = spacing;
    this.spine = new SpineCurve({ count, spacing: segment, up, frameMode });
    this.capacity = Math.max(2, capacity | 0 || Math.ceil(this.spine.length / spacing) + 2);
    this.points = new Float64Array(this.capacity * 3);
    this.size = 0;
    this.newest = -1;
    this.remainder = 0;
    this.head = new THREE.Vector3();
  }

  /** Arc length covered by the trail (head to oldest point). */
  get length() {
    return this.size ? this.remainder + (this.size - 1) * this.spacing : 0;
  }

  /**
   * Fills the whole ring with a straight trail behind `position`, travelling along `forward`.
   * @param {{x:number,y:number,z:number}} position
   * @param {{x:number,y:number,z:number}} [forward] (default +Z)
   * @returns {this}
   */
  reset(position, forward = null) {
    let fx = forward ? forward.x : 0, fy = forward ? forward.y : 0, fz = forward ? forward.z : 1;
    const l = Math.hypot(fx, fy, fz);
    if (l > 1e-12) { fx /= l; fy /= l; fz /= l; } else { fx = 0; fy = 0; fz = 1; }
    const cap = this.capacity, Q = this.points, h = this.spacing;
    // Oldest at slot 0, newest (the head itself) at slot cap - 1.
    for (let k = 0; k < cap; k++) {
      const back = (cap - 1 - k) * h, o = k * 3;
      Q[o] = position.x - fx * back; Q[o + 1] = position.y - fy * back; Q[o + 2] = position.z - fz * back;
    }
    this.size = cap;
    this.newest = cap - 1;
    this.remainder = 0;
    this.head.set(position.x, position.y, position.z);
    return this;
  }

  /**
   * Moves the head and lays trail points every `spacing` along the way (straight segment from the newest point
   * to the head). Allocation-free; teleports longer than the ring only write the last `capacity` points.
   * @param {{x:number,y:number,z:number}} position
   * @returns {this}
   */
  advance(position) {
    const hx = position.x, hy = position.y, hz = position.z;
    this.head.set(hx, hy, hz);
    const Q = this.points, cap = this.capacity, h = this.spacing;
    if (this.size === 0) {
      this.newest = 0; this.size = 1;
      Q[0] = hx; Q[1] = hy; Q[2] = hz;
      this.remainder = 0;
      return this;
    }
    let o = this.newest * 3;
    const px = Q[o], py = Q[o + 1], pz = Q[o + 2];
    const dx = hx - px, dy = hy - py, dz = hz - pz, gap = Math.hypot(dx, dy, dz);
    if (gap >= h) {
      const n = Math.floor(gap / h), ux = dx / gap, uy = dy / gap, uz = dz / gap;
      for (let k = Math.max(1, n - cap + 1); k <= n; k++) {
        this.newest = this.newest + 1 === cap ? 0 : this.newest + 1;
        if (this.size < cap) this.size++;
        o = this.newest * 3;
        const d = k * h;
        Q[o] = px + ux * d; Q[o + 1] = py + uy * d; Q[o + 2] = pz + uz * d;
      }
      this.remainder = Math.hypot(hx - Q[o], hy - Q[o + 1], hz - Q[o + 2]);
    } else {
      this.remainder = gap;
    }
    return this;
  }

  /**
   * {@link advance} then {@link resample}.
   * @param {{x:number,y:number,z:number}} position
   * @returns {SpineCurve}
   */
  update(position) {
    return this.advance(position).resample();
  }

  /**
   * k-th laid trail point (0 = newest).
   * @param {number} k
   * @param {THREE.Vector3} out
   */
  point(k, out) {
    const i = (this.newest - k + this.capacity * 2) % this.capacity, o = i * 3;
    return out.set(this.points[o], this.points[o + 1], this.points[o + 2]);
  }

  /**
   * Position at arc length `s` behind the head along the trail; extrapolates straight past the oldest point.
   * @param {number} s
   * @param {THREE.Vector3} out
   */
  pointAt(s, out) {
    this._pointAt(s, _p, 0);
    return out.set(_p[0], _p[1], _p[2]);
  }

  _pointAt(s, dst, di) {
    const Q = this.points, cap = this.capacity, h = this.spacing, rem = this.remainder, hd = this.head;
    if (this.size === 0) { dst[di] = hd.x; dst[di + 1] = hd.y; dst[di + 2] = hd.z; return; }
    const o0 = this.newest * 3;
    if (s <= rem) {
      const t = rem > 1e-12 ? Math.max(s, 0) / rem : 0;
      dst[di] = hd.x + (Q[o0] - hd.x) * t;
      dst[di + 1] = hd.y + (Q[o0 + 1] - hd.y) * t;
      dst[di + 2] = hd.z + (Q[o0 + 2] - hd.z) * t;
      return;
    }
    const f = (s - rem) / h, last = this.size - 1;
    let ia, ib, t;
    if (f < last) {
      const k = Math.floor(f);
      ia = this.newest - k; ib = ia - 1; t = f - k;
    } else if (last > 0) {
      ia = this.newest - last + 1; ib = ia - 1; t = f - last + 1;
    } else {
      // Single laid point: extend the head -> point direction.
      const t1 = rem > 1e-12 ? s / rem : 0;
      dst[di] = hd.x + (Q[o0] - hd.x) * t1;
      dst[di + 1] = hd.y + (Q[o0 + 1] - hd.y) * t1;
      dst[di + 2] = hd.z + (Q[o0 + 2] - hd.z) * t1;
      return;
    }
    if (ia < 0) ia += cap;
    if (ib < 0) ib += cap;
    const a = ia * 3, b = ib * 3;
    dst[di] = Q[a] + (Q[b] - Q[a]) * t;
    dst[di + 1] = Q[a + 1] + (Q[b + 1] - Q[a + 1]) * t;
    dst[di + 2] = Q[a + 2] + (Q[b + 2] - Q[a + 2]) * t;
  }

  /**
   * Resamples the trail at the spine's arc spacing and recomputes rotation-minimizing frames.
   * @returns {SpineCurve}
   */
  resample() {
    const sp = this.spine, P = sp.positions;
    for (let i = 0; i < sp.count; i++) {
      this._pointAt(i * sp.spacing, _p, 0);
      P[i * 3] = _p[0]; P[i * 3 + 1] = _p[1]; P[i * 3 + 2] = _p[2];
    }
    return sp.computeFrames();
  }
}

const _p = new Float64Array(3);

/**
 * RGBA32F DataTexture (width = spine count, height = 3): row 0 position, row 1 tangent, row 2 normal.
 * `uniforms` are shared by every material patched with this texture.
 */
export class SpineTexture {
  /** @param {number} count spine points (<= renderer max texture size) */
  constructor(count) {
    if (!(count >= 2)) throw new Error("SpineTexture: count must be >= 2");
    this.count = count | 0;
    this.data = new Float32Array(this.count * 3 * 4);
    this.texture = new THREE.DataTexture(this.data, this.count, 3, THREE.RGBAFormat, THREE.FloatType);
    this.texture.minFilter = this.texture.magFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
    this.uniforms = {
      uSpineTex: { value: this.texture },
      uSpineInfo: { value: new THREE.Vector4(this.count, 1, this.count - 1, 0) },
    };
  }

  /**
   * Uploads a spine (same count) and flags the texture for re-upload.
   * @param {SpineCurve} spine
   * @returns {this}
   */
  update(spine) {
    const n = this.count;
    if (spine.count !== n) throw new Error(`SpineTexture: spine has ${spine.count} points, texture ${n}`);
    const D = this.data, P = spine.positions, T = spine.tangents, N = spine.normals;
    for (let i = 0; i < n; i++) {
      const s = i * 3, a = i * 4, b = (n + i) * 4, c = (2 * n + i) * 4;
      D[a] = P[s]; D[a + 1] = P[s + 1]; D[a + 2] = P[s + 2];
      D[b] = T[s]; D[b + 1] = T[s + 1]; D[b + 2] = T[s + 2];
      D[c] = N[s]; D[c + 1] = N[s + 1]; D[c + 2] = N[s + 2];
    }
    const info = this.uniforms.uSpineInfo.value;
    info.y = spine.spacing;
    info.z = spine.length;
    this.texture.needsUpdate = true;
    return this;
  }

  dispose() {
    this.texture.dispose();
  }
}

function spineGlsl(spec) {
  const A = spec.ga, U = spec.gu, V = spec.gv;
  return /* glsl */ `
uniform highp sampler2D uSpineTex;
uniform vec4 uSpineInfo;
uniform float uSpineOffset;
vec3 spdP, spdT, spdN, spdB, spdRestN;
float spdAlong, spdA0;
bool spdBent = false;
void spdFrame(float a) {
  spdA0 = a;
  float sRaw = uSpineOffset - a;
  float s = clamp(sRaw, 0.0, uSpineInfo.z);
  spdAlong = s - sRaw;
  float f = s / uSpineInfo.y;
  float k = min(floor(f), uSpineInfo.x - 2.0);
  float t = f - k;
  int i = int(k);
  spdP = mix(texelFetch(uSpineTex, ivec2(i, 0), 0).xyz, texelFetch(uSpineTex, ivec2(i + 1, 0), 0).xyz, t);
  spdT = normalize(mix(texelFetch(uSpineTex, ivec2(i, 1), 0).xyz, texelFetch(uSpineTex, ivec2(i + 1, 1), 0).xyz, t));
  vec3 n = mix(texelFetch(uSpineTex, ivec2(i, 2), 0).xyz, texelFetch(uSpineTex, ivec2(i + 1, 2), 0).xyz, t);
  spdN = normalize(n - dot(n, spdT) * spdT);
  spdB = cross(spdN, spdT);
}
vec3 spdRotate(vec3 v) { return spdB * v.${U} + spdN * v.${V} + spdT * v.${A}; }
vec3 spdBend(vec3 p) { return spdP + spdB * p.${U} + spdN * p.${V} + spdT * (spdAlong + p.${A} - spdA0); }
`;
}

function injectSpine(vs, spec) {
  const anchors = ["#include <common>", "void main() {", "#include <project_vertex>"];
  for (const a of anchors) {
    if (!vs.includes(a)) throw new Error(`patchSpineDeformMaterial: vertex shader has no "${a}"`);
  }
  return vs
    .replace("#include <common>", "#include <common>\n" + spineGlsl(spec))
    .replace("void main() {", `void main() {\n\tspdFrame(position.${spec.ga});`)
    .replace(
      "#include <defaultnormal_vertex>",
      `spdRestN = objectNormal; spdBent = true; objectNormal = spdRotate(objectNormal);
#ifdef USE_TANGENT
\tobjectTangent = spdRotate(objectTangent);
#endif
#include <defaultnormal_vertex>`,
    )
    .replace(
      "#include <displacementmap_vertex>",
      `#ifdef USE_DISPLACEMENTMAP
\tvec3 spdKeepN = objectNormal; if (spdBent) objectNormal = spdRestN;
#endif
#include <displacementmap_vertex>
#ifdef USE_DISPLACEMENTMAP
\tobjectNormal = spdKeepN;
#endif`,
    )
    .replace("#include <project_vertex>", "transformed = spdBend(transformed);\n#include <project_vertex>");
}

// Patched material -> its uSpineOffset uniform. Kept out of `userData` so Material.clone()/toJSON() stay valid
// (a clone does not inherit onBeforeCompile, so it must be patchable again).
const _patched = new WeakMap();

/**
 * Patches a built-in three material (Mesh*Material, MeshDepthMaterial, MeshDistanceMaterial, PointsMaterial…)
 * so a straight body modelled along `axis` is bent onto the spine in the vertex shader. Morph targets, skinning
 * and displacement are applied in the straight space first; normals and tangents are rotated by the spine frame.
 * Chains any existing onBeforeCompile. Idempotent: a second call returns the material unchanged.
 * Deformed meshes leave their bounding volume: set `frustumCulled = false` or enlarge the bounds.
 * @param {THREE.Material} material
 * @param {SpineTexture} spine
 * @param {{axis?: "x"|"y"|"z", offset?: number}} [opts] local axis coordinate `offset` sits at the head (s = offset - a)
 * @returns {THREE.Material}
 */
export function patchSpineDeformMaterial(material, spine, { axis = "z", offset = 0 } = {}) {
  if (_patched.has(material)) return material;
  const spec = axisSpec(axis);
  const offsetUniform = { value: offset };
  _patched.set(material, offsetUniform);
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile = (sh, r) => {
    prev?.call(material, sh, r);
    sh.uniforms.uSpineTex = spine.uniforms.uSpineTex;
    sh.uniforms.uSpineInfo = spine.uniforms.uSpineInfo;
    sh.uniforms.uSpineOffset = offsetUniform;
    sh.vertexShader = injectSpine(sh.vertexShader, spec);
  };
  material.customProgramCacheKey = () => (prevKey ? prevKey() : "") + "+3a-spine-" + axis;
  material.needsUpdate = true;
  return material;
}

/**
 * Slides the body along the spine without recompiling (e.g. a worm emerging): updates the `offset` a material
 * was patched with. Pass the same value to {@link deformPointCpu} and the shadow materials.
 * @param {THREE.Material} material a material returned by {@link patchSpineDeformMaterial}
 * @param {number} offset
 * @returns {boolean} false when the material was never patched
 */
export function setSpineDeformOffset(material, offset) {
  const u = _patched.get(material);
  if (!u) return false;
  u.value = offset;
  return true;
}

/**
 * Spine-patched shadow materials: assign `depth` to `mesh.customDepthMaterial` (directional/spot lights) and
 * `distance` to `mesh.customDistanceMaterial` (point lights). three copies map/alphaTest/displacement from the
 * mesh material onto them each shadow pass.
 * @param {SpineTexture} spine
 * @param {{axis?: "x"|"y"|"z", offset?: number}} [opts]
 * @returns {{depth: THREE.MeshDepthMaterial, distance: THREE.MeshDistanceMaterial}}
 */
export function createSpineShadowMaterials(spine, opts = {}) {
  return {
    depth: patchSpineDeformMaterial(new THREE.MeshDepthMaterial(), spine, opts),
    distance: patchSpineDeformMaterial(new THREE.MeshDistanceMaterial(), spine, opts),
  };
}

/**
 * Patches every material of `mesh`, installs spine shadow materials and disables frustum culling.
 * @param {THREE.Mesh} mesh
 * @param {SpineTexture} spine
 * @param {{axis?: "x"|"y"|"z", offset?: number}} [opts]
 * @returns {THREE.Mesh}
 */
export function applySpineDeform(mesh, spine, opts = {}) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) patchSpineDeformMaterial(m, spine, opts);
  const shadow = createSpineShadowMaterials(spine, opts);
  mesh.customDepthMaterial = shadow.depth;
  mesh.customDistanceMaterial = shadow.distance;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * CPU mirror of the vertex shader: bends a local straight-body point (and optionally a normal) onto the spine.
 * Allocation-free; `out` may alias `local`, `outNormal` may alias `normal`.
 * @param {SpineCurve} spine
 * @param {{x:number,y:number,z:number}} local
 * @param {THREE.Vector3} out
 * @param {{axis?: "x"|"y"|"z", offset?: number}} [opts]
 * @param {{x:number,y:number,z:number}|null} [normal]
 * @param {THREE.Vector3|null} [outNormal]
 * @returns {THREE.Vector3} out
 */
export function deformPointCpu(spine, local, out, opts = undefined, normal = null, outNormal = null) {
  const spec = axisSpec(opts?.axis ?? "z"), offset = opts?.offset ?? 0;
  const a = local[spec.ga], u = local[spec.gu], v = local[spec.gv];
  const sRaw = offset - a, s = sampleFrame(spine, sRaw), along = s - sRaw;
  if (normal && outNormal) {
    const na = normal[spec.ga], nu = normal[spec.gu], nv = normal[spec.gv];
    outNormal.set(
      _f[9] * nu + _f[6] * nv + _f[3] * na,
      _f[10] * nu + _f[7] * nv + _f[4] * na,
      _f[11] * nu + _f[8] * nv + _f[5] * na,
    );
  }
  return out.set(
    _f[0] + _f[9] * u + _f[6] * v + _f[3] * along,
    _f[1] + _f[10] * u + _f[7] * v + _f[4] * along,
    _f[2] + _f[11] * u + _f[8] * v + _f[5] * along,
  );
}
