// Limb IK & foot planting:
// - solveTwoBoneIK: zero-allocation analytic two-bone IK (law of cosines + pole) with optional soft reach clamp
// - TwoBoneIK: applies the solve to an Object3D/Bone chain (upper/lower/end) after Animator/mixer sampling:
//   weight blend, pole target or direction, twist-preserving swings, optional end orientation (foot level)
// - FootPlanter: N feet pinned to the world while planted, stepping to velocity-predicted landing points
//   once they drift past a threshold, a cap on simultaneous steps, swing arcs and touchdown callbacks
// - LegIKRig: FootPlanter + TwoBoneIK legs glued to a body; usable as an Actor plugin (`actor.use(rig)`)
//
// Portions ported from Leonxlnx/unsung-vale src/anim/rig.js, src/anim/hero.js — MIT, Copyright (c) 2026 The Unsung Vale contributors
// Portions ported from Leonxlnx/walking-block src/gait.js, src/mods/legs.js — MIT, Copyright (c) 2026 Leonxlnx
import * as THREE from "three";
import { swingEase, swingLift } from "./ProceduralGait.js";

const EPS = 1e-12;

/**
 * Analytic two-bone IK in world space. Places the middle joint so that `|mid - root| = lenUpper`,
 * `|end - mid| = lenLower`, with the end on the root→target ray and the joint bending toward `pole`
 * (the middle joint lies in the root–target–pole plane). Targets out of reach are clamped to full extension
 * (or eased toward it with `opts.softness`); targets too close are pushed out to `|lenUpper - lenLower|`.
 * Zero allocation; outputs may alias inputs.
 * @param {{x:number,y:number,z:number}} root first joint (hip / shoulder)
 * @param {{x:number,y:number,z:number}} target desired end position
 * @param {{x:number,y:number,z:number}} pole world point the middle joint bends toward (or a direction with `opts.poleIsDirection`)
 * @param {number} lenUpper
 * @param {number} lenLower
 * @param {{x:number,y:number,z:number}} outMid receives the middle joint (knee / elbow)
 * @param {{x:number,y:number,z:number}} outEnd receives the reached end position
 * @param {{softness?: number, poleIsDirection?: boolean}} [opts] `softness`: metres before full extension over which
 *   the reach eases in exponentially (0 = hard clamp)
 * @returns {number} reached root→end distance (equals the target distance when reachable)
 */
export function solveTwoBoneIK(root, target, pole, lenUpper, lenLower, outMid, outEnd, opts) {
  const rx = root.x, ry = root.y, rz = root.z;
  let dx = target.x - rx, dy = target.y - ry, dz = target.z - rz;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  let px = pole.x, py = pole.y, pz = pole.z;
  if (opts?.poleIsDirection !== true) { px -= rx; py -= ry; pz -= rz; }
  if (dist > EPS) {
    dx /= dist; dy /= dist; dz /= dist;
  } else {
    // Target on the root: reach away from the pole so the result is still well-defined.
    const pl = Math.sqrt(px * px + py * py + pz * pz);
    if (pl > EPS) { dx = -px / pl; dy = -py / pl; dz = -pz / pl; } else { dx = 0; dy = -1; dz = 0; }
  }

  const total = lenUpper + lenLower;
  let reach = dist;
  const soft = opts?.softness ?? 0;
  if (soft > 0) {
    const s = Math.min(soft, total);
    const knee = total - s;
    if (reach > knee) reach = knee + s * (1 - Math.exp(-(reach - knee) / s));
  } else if (reach > total) {
    reach = total;
  }
  const minReach = Math.abs(lenUpper - lenLower);
  if (reach < minReach) reach = minReach;

  // Bend direction: the part of the pole square to the reach axis.
  const pd = px * dx + py * dy + pz * dz;
  px -= pd * dx; py -= pd * dy; pz -= pd * dz;
  let pl = Math.sqrt(px * px + py * py + pz * pz);
  if (pl < 1e-9) {
    // Pole on the reach axis: pick the world axis least aligned with it.
    const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
    if (az <= ax && az <= ay) { px = 0; py = 0; pz = 1; } else if (ax <= ay) { px = 1; py = 0; pz = 0; } else { px = 0; py = 1; pz = 0; }
    const q = px * dx + py * dy + pz * dz;
    px -= q * dx; py -= q * dy; pz -= q * dz;
    pl = Math.sqrt(px * px + py * py + pz * pz);
  }
  px /= pl; py /= pl; pz /= pl;

  let a = 0, h = 0;
  if (reach > EPS) {
    a = (lenUpper * lenUpper - lenLower * lenLower + reach * reach) / (2 * reach);
    h = Math.sqrt(Math.max(0, lenUpper * lenUpper - a * a));
  } else {
    h = lenUpper;
  }
  outMid.x = rx + dx * a + px * h;
  outMid.y = ry + dy * a + py * h;
  outMid.z = rz + dz * a + pz * h;
  outEnd.x = rx + dx * reach;
  outEnd.y = ry + dy * reach;
  outEnd.z = rz + dz * reach;
  return reach;
}

// ---------------------------------------------------------------------------------------------
// THREE chain solver
// ---------------------------------------------------------------------------------------------

const _UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _n0 = new THREE.Vector3();
const _n1 = new THREE.Vector3();
const _tp = new THREE.Vector3();
const _ts = new THREE.Vector3();
const _qd = new THREE.Quaternion();
const _qt = new THREE.Quaternion();
const _qp = new THREE.Quaternion();
const _qw = new THREE.Quaternion();
const _qEnd0 = new THREE.Quaternion();
const _qU0 = new THREE.Quaternion();
const _qL0 = new THREE.Quaternion();
const _qTmp = new THREE.Quaternion();
const _solveOpts = { softness: 0, poleIsDirection: false };

function worldQuat(obj, out) {
  if (!obj) return out.identity();
  obj.matrixWorld.decompose(_tp, out, _ts);
  return out;
}

/** Twist of `q` about world +Y (heading only), written to `out`. */
function yawOnly(q, out) {
  const l = Math.sqrt(q.y * q.y + q.w * q.w);
  return l < 1e-9 ? out.identity() : out.set(0, q.y / l, 0, q.w / l);
}

/** Pre-rotates `obj` by world-space rotation `q` (world' = q · world) by editing its local quaternion. */
function rotateWorld(obj, q) {
  const p = obj.parent;
  if (p) {
    worldQuat(p, _qp);
    _qw.copy(_qp).invert().multiply(q).multiply(_qp);
    obj.quaternion.premultiply(_qw);
  } else {
    obj.quaternion.premultiply(q);
  }
}

/** Sets `obj`'s world orientation to `q` (blended by `w`) by editing its local quaternion. */
function setWorldQuat(obj, q, w) {
  worldQuat(obj.parent, _qp);
  _qw.copy(_qp).invert().multiply(q);
  if (w >= 1) obj.quaternion.copy(_qw);
  else obj.quaternion.slerp(_qw, w);
}

/**
 * Two-bone IK on a THREE.Bone / Object3D chain. Run it after `Animator.update()` (or any mixer update):
 * it refreshes the chain's world matrices, solves with `solveTwoBoneIK`, and writes local quaternions only.
 *
 * Bone lengths are measured from the current pose every solve, so animated scale / translation is respected.
 * With `preserveTwist` (default) both bones turn by minimal-arc swings, keeping their twist about their own
 * axes; with `preserveTwist: false` the upper bone also rolls so the joint's bend plane follows the pole.
 */
export class TwoBoneIK {
  /**
   * @param {THREE.Object3D} upper hip / shoulder bone (rotates)
   * @param {THREE.Object3D} lower knee / elbow bone (rotates); a descendant of `upper`
   * @param {THREE.Object3D} end ankle / wrist bone; its origin is placed on the target
   * @param {{weight?: number, pole?: THREE.Vector3|null, poleIsDirection?: boolean, softness?: number,
   *   preserveTwist?: boolean, endMode?: "none"|"keep"|"level"|"target", endWeight?: number,
   *   endQuaternion?: THREE.Quaternion, groundNormal?: THREE.Vector3|null, reference?: THREE.Object3D|null}} [opts]
   */
  constructor(upper, lower, end, opts = {}) {
    if (!upper || !lower || !end) throw new Error("TwoBoneIK: upper, lower and end bones are required");
    this.upper = upper;
    this.lower = lower;
    this.end = end;
    /** Blend against the incoming (animated) pose, 0..1. */
    this.weight = opts.weight ?? 1;
    /** World point the middle joint bends toward (or a world direction when `poleIsDirection`); null = keep the current bend. */
    this.pole = opts.pole ?? null;
    this.poleIsDirection = !!opts.poleIsDirection;
    /** Soft-extension band in metres (0 = hard clamp at full extension). */
    this.softness = opts.softness ?? 0;
    this.preserveTwist = opts.preserveTwist ?? true;
    /**
     * End orientation after the solve: "none" (follows the lower bone), "keep" (world rotation it had before the
     * solve), "level" (rest orientation relative to the reference's heading, tilted onto `groundNormal`),
     * "target" (`endQuaternion`, world space).
     */
    this.endMode = opts.endMode ?? "none";
    this.endWeight = opts.endWeight ?? 1;
    this.endQuaternion = opts.endQuaternion ?? new THREE.Quaternion();
    /** Ground normal for `endMode: "level"`; null = world up. */
    this.groundNormal = opts.groundNormal ?? null;
    /** Object whose heading (yaw about world +Y) carries the level foot; defaults to `upper.parent`. */
    this.reference = opts.reference ?? upper.parent ?? null;
    /** Solved middle joint (world). */
    this.mid = new THREE.Vector3();
    /** Solved end position (world). */
    this.tip = new THREE.Vector3();
    /** Root→end distance reached by the last solve. */
    this.reach = 0;
    /** Whether the last target was reached exactly (not clamped). */
    this.reached = false;
    this._restEnd = new THREE.Quaternion();
    this.captureRest();
  }

  /** Records the end bone's current world orientation relative to the reference heading (used by `endMode: "level"`). */
  captureRest() {
    this.end.updateWorldMatrix(true, false);
    if (this.reference) this.reference.updateWorldMatrix(true, false);
    yawOnly(worldQuat(this.reference, _qTmp), _qd).invert();
    this._restEnd.copy(_qd).multiply(worldQuat(this.end, _qw));
    return this;
  }

  /**
   * Solves the chain toward a world-space target. Zero allocation.
   * @param {THREE.Vector3} target
   * @returns {boolean} true when the target was reached exactly (not clamped)
   */
  solve(target) {
    const w = this.weight;
    if (!(w > 0)) return false;
    const U = this.upper, L = this.lower, E = this.end;
    E.updateWorldMatrix(true, false);
    _a.setFromMatrixPosition(U.matrixWorld);
    _b.setFromMatrixPosition(L.matrixWorld);
    _c.setFromMatrixPosition(E.matrixWorld);
    const l1 = _a.distanceTo(_b), l2 = _b.distanceTo(_c);
    if (l1 < EPS || l2 < EPS) return false;
    _qU0.copy(U.quaternion);
    _qL0.copy(L.quaternion);
    if (this.endMode === "keep") worldQuat(E, _qEnd0);

    _solveOpts.softness = this.softness;
    _solveOpts.poleIsDirection = this.pole ? this.poleIsDirection : false;
    const dist = _a.distanceTo(target);
    this.reach = solveTwoBoneIK(_a, target, this.pole || _b, l1, l2, this.mid, this.tip, _solveOpts);
    this.reached = Math.abs(this.reach - dist) <= 1e-9 * Math.max(1, dist);

    // Upper bone: swing the middle joint onto the solved knee.
    _v0.subVectors(_b, _a).normalize();
    _v1.subVectors(this.mid, _a).normalize();
    _qd.setFromUnitVectors(_v0, _v1);
    if (!this.preserveTwist) {
      _n0.subVectors(_c, _b).cross(_v0);
      _n1.subVectors(this.tip, this.mid).cross(_v1);
      if (_n0.lengthSq() > 1e-12 && _n1.lengthSq() > 1e-12) {
        _n0.applyQuaternion(_qd).normalize();
        _n1.normalize();
        const ang = Math.atan2(_v0.crossVectors(_n0, _n1).dot(_v1), _n0.dot(_n1));
        _qt.setFromAxisAngle(_v1, ang);
        _qd.premultiply(_qt);
      }
    }
    rotateWorld(U, _qd);
    E.updateWorldMatrix(true, false);

    // Lower bone: swing the end onto the solved tip.
    _b.setFromMatrixPosition(L.matrixWorld);
    _c.setFromMatrixPosition(E.matrixWorld);
    _v0.subVectors(_c, _b);
    _v1.subVectors(this.tip, _b);
    if (_v0.lengthSq() > EPS && _v1.lengthSq() > EPS) {
      _qd.setFromUnitVectors(_v0.normalize(), _v1.normalize());
      rotateWorld(L, _qd);
    }

    if (w < 1) {
      _qTmp.copy(U.quaternion);
      U.quaternion.copy(_qU0).slerp(_qTmp, w);
      _qTmp.copy(L.quaternion);
      L.quaternion.copy(_qL0).slerp(_qTmp, w);
    }

    const ew = this.endWeight * w;
    if (this.endMode !== "none" && ew > 0) {
      E.updateWorldMatrix(true, false);
      let q;
      if (this.endMode === "keep") {
        q = _qEnd0;
      } else if (this.endMode === "target") {
        q = this.endQuaternion;
      } else {
        // Level: rest orientation carried by the reference's heading only, then tilted onto the ground normal.
        if (this.reference) this.reference.updateWorldMatrix(true, false);
        q = yawOnly(worldQuat(this.reference, _qTmp), _qEnd0).multiply(this._restEnd);
        const n = this.groundNormal;
        if (n && n.lengthSq() > EPS) {
          _v0.copy(n).normalize();
          _qd.setFromUnitVectors(_UP, _v0);
          q.premultiply(_qd);
        }
      }
      setWorldQuat(E, q, ew);
    }
    U.updateWorldMatrix(false, true);
    return this.reached;
  }
}

// ---------------------------------------------------------------------------------------------
// Foot planting
// ---------------------------------------------------------------------------------------------

/**
 * Manages N feet against a moving body. Planted feet stay fixed in the world; when a foot's home spot
 * (body-local offset carried by the body's position and yaw) drifts more than `stepThreshold` away, it steps.
 * The landing point is predicted from the body velocity (`home(body + v · (remaining + predictTime))`), re-aimed
 * every frame, so with a constant velocity it lands exactly where it was aimed at lift-off. At most
 * `maxStepping` feet swing at once unless a foot falls behind by `forceThreshold`. Ground comes from a
 * `heightAt(x, z)` or `raycast(x, y, z, out)` callback. Deterministic and zero allocation per update.
 *
 * Body frame: yaw rotates about +Y, forward is +Z at yaw 0 (same as `Animator`), so a local offset
 * `(x, z)` maps to world `(x·cos + z·sin, -x·sin + z·cos)`.
 */
export class FootPlanter {
  /**
   * @param {{feet: Array<{x: number, z: number, ankleHeight?: number}>, stepThreshold?: number, forceThreshold?: number,
   *   snapDistance?: number, maxStepping?: number, stepDuration?: number, stepHeight?: number, predictTime?: number,
   *   heightAt?: ((x: number, z: number) => number)|null,
   *   raycast?: ((x: number, y: number, z: number, out: {y: number, nx: number, ny: number, nz: number}) => boolean)|null,
   *   probeHeight?: number, normalSpan?: number,
   *   onFootDown?: ((foot: number, x: number, y: number, z: number, stepLength: number) => void)|null,
   *   onFootUp?: ((foot: number, x: number, y: number, z: number) => void)|null}} opts
   */
  constructor(opts) {
    const feet = opts?.feet;
    if (!feet?.length) throw new Error("FootPlanter: opts.feet must list at least one foot");
    const n = feet.length;
    this.count = n;
    /** Body-local home offsets, interleaved x,z. */
    this.home = new Float64Array(n * 2);
    /** Ankle height above the ground per foot. */
    this.ankleHeight = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.home[i * 2] = feet[i].x ?? 0;
      this.home[i * 2 + 1] = feet[i].z ?? 0;
      this.ankleHeight[i] = feet[i].ankleHeight ?? 0;
    }
    /** Current world ankle positions, interleaved x,y,z. */
    this.pos = new Float64Array(n * 3);
    /** Lift-off positions of swinging feet. */
    this.from = new Float64Array(n * 3);
    /** Landing targets of swinging feet (last planted position for planted feet). */
    this.to = new Float64Array(n * 3);
    /** Ground normals under each foot (landing normal while swinging). */
    this.normal = new Float64Array(n * 3);
    /** Swing progress per foot: -1 planted, [0, 1) in the air. */
    this.progress = new Float64Array(n).fill(-1);
    this._dur = new Float64Array(n);
    this._height = new Float64Array(n);

    this.stepThreshold = opts.stepThreshold ?? 0.2;
    this.forceThreshold = opts.forceThreshold ?? this.stepThreshold * 2.5;
    this.snapDistance = opts.snapDistance ?? 2.5;
    this.maxStepping = opts.maxStepping ?? 1;
    this.stepDuration = opts.stepDuration ?? 0.25;
    this.stepHeight = opts.stepHeight ?? 0.1;
    this.predictTime = opts.predictTime ?? this.stepDuration;
    this.heightAt = opts.heightAt ?? null;
    this.raycast = opts.raycast ?? null;
    this.probeHeight = opts.probeHeight ?? 1.0;
    this.normalSpan = opts.normalSpan ?? 0.05;
    this.onFootDown = opts.onFootDown ?? null;
    this.onFootUp = opts.onFootUp ?? null;
    /** Number of feet currently in the air. */
    this.stepping = 0;
    this.initialized = false;

    this._bx = 0; this._by = 0; this._bz = 0; this._yaw = 0; this._vx = 0; this._vz = 0;
    this._gy = 0; this._gnx = 0; this._gny = 1; this._gnz = 0;
    this._hit = { y: 0, nx: 0, ny: 1, nz: 0 };
  }

  /** Probes the ground at (x, z) into `_gy` / `_gn*`. */
  _ground(x, z) {
    this._gnx = 0; this._gny = 1; this._gnz = 0;
    if (this.raycast) {
      const h = this._hit;
      h.y = this._by; h.nx = 0; h.ny = 1; h.nz = 0;
      if (this.raycast(x, this._by + this.probeHeight, z, h)) {
        this._gy = h.y;
        const l = Math.sqrt(h.nx * h.nx + h.ny * h.ny + h.nz * h.nz);
        if (l > EPS) { this._gnx = h.nx / l; this._gny = h.ny / l; this._gnz = h.nz / l; }
      } else {
        this._gy = this._by;
      }
    } else if (this.heightAt) {
      const e = this.normalSpan;
      this._gy = this.heightAt(x, z);
      const gx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
      const gz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
      const l = Math.sqrt(gx * gx + 1 + gz * gz);
      this._gnx = -gx / l; this._gny = 1 / l; this._gnz = -gz / l;
    } else {
      this._gy = this._by;
    }
  }

  /** Home position of foot `i` for a body at (bx, bz) with the current yaw, written to `arr[o..o+2]` (ground-probed). */
  _homeAt(i, bx, bz, arr, o) {
    const c = Math.cos(this._yaw), s = Math.sin(this._yaw);
    const hx = this.home[i * 2], hz = this.home[i * 2 + 1];
    const x = bx + hx * c + hz * s, z = bz - hx * s + hz * c;
    this._ground(x, z);
    arr[o] = x; arr[o + 1] = this._gy + this.ankleHeight[i]; arr[o + 2] = z;
    this.normal[o] = this._gnx; this.normal[o + 1] = this._gny; this.normal[o + 2] = this._gnz;
  }

  _homeErrorSq(i) {
    const c = Math.cos(this._yaw), s = Math.sin(this._yaw);
    const hx = this.home[i * 2], hz = this.home[i * 2 + 1];
    const dx = this._bx + hx * c + hz * s - this.pos[i * 3];
    const dz = this._bz - hx * s + hz * c - this.pos[i * 3 + 2];
    return dx * dx + dz * dz;
  }

  _snap(i) {
    if (this.progress[i] >= 0) this.stepping--;
    this.progress[i] = -1;
    this._homeAt(i, this._bx, this._bz, this.pos, i * 3);
    this.to[i * 3] = this.pos[i * 3]; this.to[i * 3 + 1] = this.pos[i * 3 + 1]; this.to[i * 3 + 2] = this.pos[i * 3 + 2];
  }

  /** Re-aims the landing target of swinging foot `i` with `remaining` seconds left in its swing. */
  _aim(i, remaining) {
    const t = remaining + this.predictTime;
    this._homeAt(i, this._bx + this._vx * t, this._bz + this._vz * t, this.to, i * 3);
  }

  /**
   * Snaps every foot to its home spot under the given body pose (first frame, teleports, respawns).
   * @param {number} bx @param {number} by @param {number} bz @param {number} yaw
   */
  reset(bx, by, bz, yaw) {
    this._bx = bx; this._by = by; this._bz = bz; this._yaw = yaw; this._vx = 0; this._vz = 0;
    for (let i = 0; i < this.count; i++) this._snap(i);
    this.stepping = 0;
    this.initialized = true;
    return this;
  }

  /**
   * Advances swings and starts new steps. Zero allocation.
   * @param {number} dt seconds
   * @param {number} bx body world x
   * @param {number} by body world y (ground reference when no ground callback is set)
   * @param {number} bz body world z
   * @param {number} yaw body heading (rad, about +Y)
   * @param {number} [vx=0] body velocity x (m/s), used to predict landing points
   * @param {number} [vz=0] body velocity z
   */
  update(dt, bx, by, bz, yaw, vx = 0, vz = 0) {
    if (!this.initialized) return this.reset(bx, by, bz, yaw);
    this._bx = bx; this._by = by; this._bz = bz; this._yaw = yaw; this._vx = vx; this._vz = vz;
    const n = this.count, pos = this.pos, from = this.from, to = this.to;
    const snapSq = this.snapDistance * this.snapDistance;

    for (let i = 0; i < n; i++) {
      if (this._homeErrorSq(i) > snapSq) { this._snap(i); continue; }
      if (this.progress[i] < 0) continue;
      const dur = this._dur[i];
      const p = this.progress[i] + (dt > 0 ? dt / dur : 0);
      // Unclamped remaining time keeps the landing exactly on the lift-off aim under constant velocity.
      this._aim(i, (1 - p) * dur);
      const o = i * 3;
      if (p >= 1) {
        pos[o] = to[o]; pos[o + 1] = to[o + 1]; pos[o + 2] = to[o + 2];
        this.progress[i] = -1;
        this.stepping--;
        if (this.onFootDown) {
          const sx = to[o] - from[o], sz = to[o + 2] - from[o + 2];
          this.onFootDown(i, pos[o], pos[o + 1], pos[o + 2], Math.sqrt(sx * sx + sz * sz));
        }
      } else {
        this.progress[i] = p;
        const k = swingEase(p);
        pos[o] = from[o] + (to[o] - from[o]) * k;
        pos[o + 1] = from[o + 1] + (to[o + 1] - from[o + 1]) * k + this._height[i] * swingLift(p);
        pos[o + 2] = from[o + 2] + (to[o + 2] - from[o + 2]) * k;
      }
    }

    // Start steps: the planted foot furthest from home first (index breaks ties), one at a time unless forced.
    const thSq = this.stepThreshold * this.stepThreshold;
    const forceSq = this.forceThreshold * this.forceThreshold;
    for (;;) {
      let best = -1, bestErr = thSq;
      for (let i = 0; i < n; i++) {
        if (this.progress[i] >= 0) continue;
        const e = this._homeErrorSq(i);
        if (e > bestErr && (this.stepping < this.maxStepping || e > forceSq)) { best = i; bestErr = e; }
      }
      if (best < 0) break;
      const o = best * 3;
      from[o] = pos[o]; from[o + 1] = pos[o + 1]; from[o + 2] = pos[o + 2];
      this.progress[best] = 0;
      this._dur[best] = Math.max(1e-3, this.stepDuration);
      this._height[best] = this.stepHeight;
      this.stepping++;
      this._aim(best, this._dur[best]);
      if (this.onFootUp) this.onFootUp(best, pos[o], pos[o + 1], pos[o + 2]);
    }
    return this;
  }

  /** @param {number} i @returns {boolean} */
  isSwinging(i) { return this.progress[i] >= 0; }

  /**
   * World ankle position of foot `i`.
   * @template {{x:number,y:number,z:number}} T
   * @param {number} i @param {T} out @returns {T}
   */
  footPosition(i, out) {
    out.x = this.pos[i * 3]; out.y = this.pos[i * 3 + 1]; out.z = this.pos[i * 3 + 2];
    return out;
  }

  /**
   * Current landing target of foot `i` (its planted position when not swinging).
   * @template {{x:number,y:number,z:number}} T
   * @param {number} i @param {T} out @returns {T}
   */
  landingTarget(i, out) {
    out.x = this.to[i * 3]; out.y = this.to[i * 3 + 1]; out.z = this.to[i * 3 + 2];
    return out;
  }

  /**
   * Ground normal under foot `i` (landing normal while swinging).
   * @template {{x:number,y:number,z:number}} T
   * @param {number} i @param {T} out @returns {T}
   */
  footNormal(i, out) {
    out.x = this.normal[i * 3]; out.y = this.normal[i * 3 + 1]; out.z = this.normal[i * 3 + 2];
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// Rig glue / Actor plugin
// ---------------------------------------------------------------------------------------------

const _bodyPos = new THREE.Vector3();
const _bodyQ = new THREE.Quaternion();
const _target = new THREE.Vector3();
const _endPos = new THREE.Vector3();

function bodyPose(body) {
  body.updateWorldMatrix(true, false);
  body.matrixWorld.decompose(_bodyPos, _bodyQ, _ts);
  yawOnly(_bodyQ, _bodyQ);
  return 2 * Math.atan2(_bodyQ.y, _bodyQ.w);
}

/**
 * Procedural legs for a body: a `FootPlanter` keeps feet planted and steps them, and a `TwoBoneIK` per leg
 * reaches each ankle target with the foot held level on the ground normal.
 * Call `update(dt)` after `Animator.update()`, or install with `actor.use(rig)`: `attach` binds the actor's
 * `ch.root` as the body, brains that forward `mod.update(dt)` (e.g. `AIBrain`) drive it, and `reset` re-plants.
 */
export class LegIKRig {
  /**
   * @param {{body?: THREE.Object3D|null, legs: Array<{upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D,
   *   home?: {x: number, z: number}, ankleHeight?: number, pole?: THREE.Vector3|null}>,
   *   endMode?: "none"|"keep"|"level"|"target", softness?: number, preserveTwist?: boolean} &
   *   Omit<ConstructorParameters<typeof FootPlanter>[0], "feet">} opts
   *   `legs[i].home`: body-local ankle home (defaults to the end bone's current position); `legs[i].pole`: body-local
   *   bend direction (e.g. `(0, 0, 1)` for knees forward; omitted = keep the animated bend).
   */
  constructor(opts) {
    const legs = opts?.legs;
    if (!legs?.length) throw new Error("LegIKRig: opts.legs must list at least one leg");
    this.body = opts.body ?? null;
    this.legs = legs;
    this.enabled = true;
    this._opts = opts;
    this.iks = null;
    this.planter = null;
    this._localPoles = null;
    this._prevX = 0; this._prevZ = 0; this._hasPrev = false;
    if (this.body) this._build();
  }

  _build() {
    const opts = this._opts, body = this.body;
    const yaw = bodyPose(body);
    const bx = _bodyPos.x, by = _bodyPos.y, bz = _bodyPos.z;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const feet = [];
    this.iks = [];
    this._localPoles = [];
    for (const leg of this.legs) {
      leg.end.updateWorldMatrix(true, false);
      _endPos.setFromMatrixPosition(leg.end.matrixWorld);
      const dx = _endPos.x - bx, dz = _endPos.z - bz;
      feet.push({
        x: leg.home?.x ?? dx * c - dz * s,
        z: leg.home?.z ?? dx * s + dz * c,
        ankleHeight: leg.ankleHeight ?? _endPos.y - by,
      });
      const ik = new TwoBoneIK(leg.upper, leg.lower, leg.end, {
        softness: opts.softness ?? 0,
        preserveTwist: opts.preserveTwist ?? true,
        endMode: opts.endMode ?? "level",
        reference: body,
        groundNormal: new THREE.Vector3(0, 1, 0),
        pole: leg.pole ? new THREE.Vector3() : null,
        poleIsDirection: !!leg.pole,
      });
      this.iks.push(ik);
      this._localPoles.push(leg.pole ? leg.pole.clone() : null);
    }
    this.planter = new FootPlanter({ ...opts, feet });
    this.planter.reset(bx, by, bz, yaw);
    this._prevX = bx; this._prevZ = bz; this._hasPrev = true;
  }

  /** Actor plugin hook: binds `actor.ch.root` as the body when none was given. */
  attach(actor) {
    if (!this.body) {
      this.body = actor?.ch?.root ?? null;
      if (this.body) this._build();
    }
    return this;
  }

  /** Re-plants every foot under the body's current pose. */
  reset() {
    if (!this.planter) return this;
    const yaw = bodyPose(this.body);
    this.planter.reset(_bodyPos.x, _bodyPos.y, _bodyPos.z, yaw);
    this._prevX = _bodyPos.x; this._prevZ = _bodyPos.z; this._hasPrev = true;
    return this;
  }

  /**
   * Steps the planter from the body's motion and solves every leg. Zero allocation.
   * @param {number} dt seconds
   */
  update(dt) {
    if (!this.enabled || !this.planter) return this;
    const yaw = bodyPose(this.body);
    const bx = _bodyPos.x, by = _bodyPos.y, bz = _bodyPos.z;
    const vx = this._hasPrev && dt > 0 ? (bx - this._prevX) / dt : 0;
    const vz = this._hasPrev && dt > 0 ? (bz - this._prevZ) / dt : 0;
    this._prevX = bx; this._prevZ = bz; this._hasPrev = true;
    const pl = this.planter;
    pl.update(dt, bx, by, bz, yaw, vx, vz);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (let i = 0; i < this.iks.length; i++) {
      const ik = this.iks[i];
      const lp = this._localPoles[i];
      if (lp) ik.pole.set(lp.x * c + lp.z * s, lp.y, -lp.x * s + lp.z * c);
      pl.footNormal(i, ik.groundNormal);
      ik.solve(pl.footPosition(i, _target));
    }
    return this;
  }
}
