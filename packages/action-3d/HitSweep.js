// Bone-attached swept sphere/capsule hit detection, vertical hurt capsules, and tangential pawn blocking.
import * as THREE from "three";

const EPS = 1e-9;
const _on1 = new THREE.Vector3();
const _on2 = new THREE.Vector3();
const _bBase = new THREE.Vector3();
const _bTip = new THREE.Vector3();
const _lerpB = new THREE.Vector3();
const _lerpT = new THREE.Vector3();

/**
 * Closest Euclidean distance between 3D line segments p1-q1 and p2-q2 (Ericson RTCD 5.1.9),
 * optionally writing the closest points into `outOnFirst` and `outOnSecond` with zero allocation.
 */
export function segmentDistance(p1, q1, p2, q2, outOnFirst = null, outOnSecond = null) {
  const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
  const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s, t;
  if (a <= EPS && e <= EPS) { s = t = 0; }
  else if (a <= EPS) { s = 0; t = Math.min(Math.max(f / e, 0), 1); }
  else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) { t = 0; s = Math.min(Math.max(-c / a, 0), 1); }
    else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const den = a * e - b * b;
      s = den > EPS ? Math.min(Math.max((b * f - c * e) / den, 0), 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(Math.max(-c / a, 0), 1); }
      else if (t > 1) { t = 1; s = Math.min(Math.max((b - c) / a, 0), 1); }
    }
  }
  const x1 = p1.x + d1x * s, y1 = p1.y + d1y * s, z1 = p1.z + d1z * s;
  const x2 = p2.x + d2x * t, y2 = p2.y + d2y * t, z2 = p2.z + d2z * t;
  if (outOnFirst) outOnFirst.set(x1, y1, z1);
  if (outOnSecond) outOnSecond.set(x2, y2, z2);
  return Math.hypot(x1 - x2, y1 - y2, z1 - z2);
}

/** Squared minimum distance between line segments p1-q1 and p2-q2. */
export function segSegDist2(p1, q1, p2, q2) {
  const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
  const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s, t;
  if (a <= EPS && e <= EPS) { s = t = 0; }
  else if (a <= EPS) { s = 0; t = Math.min(Math.max(f / e, 0), 1); }
  else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) { t = 0; s = Math.min(Math.max(-c / a, 0), 1); }
    else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const den = a * e - b * b;
      s = den > EPS ? Math.min(Math.max((b * f - c * e) / den, 0), 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(Math.max(-c / a, 0), 1); }
      else if (t > 1) { t = 1; s = Math.min(Math.max((b - c) / a, 0), 1); }
    }
  }
  const x = p1.x + d1x * s - (p2.x + d2x * t);
  const y = p1.y + d1y * s - (p2.y + d2y * t);
  const z = p1.z + d1z * s - (p2.z + d2z * t);
  return x * x + y * y + z * z;
}

/** Vertical hurt capsule derived from feet position and `{ radius, halfHeight }`. */
export function hurtCapsule(animator, cap, out) {
  const r = cap.radius;
  const h = Math.max(2 * cap.halfHeight, 2 * r);
  const p = animator.position;
  out.a.set(p.x, p.y + r, p.z);
  out.b.set(p.x, p.y + h - r, p.z);
  out.r = r;
  return out;
}

/** Clips horizontal movement `delta` (mutated) so a mover at `pos` slides around a cylinder of radius `R` at `other`. */
export function blockMove(pos, delta, other, R) {
  const px = pos.x - other.x, pz = pos.z - other.z;
  const dx = delta.x, dz = delta.z;
  const a = dx * dx + dz * dz;
  if (a < 1e-10) return delta;
  const c = px * px + pz * pz - R * R;
  if (c <= 0) {
    const d = Math.sqrt(px * px + pz * pz) || 1e-6;
    const nx = px / d, nz = pz / d;
    const into = dx * nx + dz * nz;
    if (into < 0) { delta.x -= nx * into; delta.z -= nz * into; }
    return delta;
  }
  const b = 2 * (px * dx + pz * dz);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return delta;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t < 0 || t > 1) return delta;
  const cx = px + dx * t, cz = pz + dz * t;
  const cl = Math.hypot(cx, cz) || 1e-6;
  const nx = cx / cl, nz = cz / cl;
  let rx = dx * (1 - t), rz = dz * (1 - t);
  const into = rx * nx + rz * nz;
  rx -= nx * into;
  rz -= nz * into;
  delta.x = dx * t + rx;
  delta.z = dz * t + rz;
  return delta;
}

const EMPTY_HITS = Object.freeze([]);

/** Tracks active hit-window bones and sweeps them frame-to-frame against target capsules (once per window per target). */
export class HitTracker {
  constructor(animator, defaultRadius = 0.5) {
    this.ch = animator;
    this.defaultRadius = defaultRadius;
    this.prev = new Map();
    this.hitKeys = new Set();
    this.playId = null;
    this._cur = new Map();
    this._curPool = new Map();
    this._prevPool = new Map();
    this._hitRecords = [];
    this._hitBuf = [];
    this._evBuf = [];
  }

  reset() {
    this.prev.clear();
    this.hitKeys.clear();
  }

  test(cap, targetId) {
    const ch = this.ch;
    const playKey = ch.cur ? ch.cur.stamp : null;
    if (playKey !== this.playId) { this.playId = playKey; this.reset(); }
    const active = ch.activeEvents("hit", this._evBuf);
    if (!active.length) { this.prev.clear(); return EMPTY_HITS; }
    const hitBuf = this._hitBuf;
    hitBuf.length = 0;
    const cur = this._cur;
    cur.clear();
    for (let i = 0; i < active.length; i++) {
      const e = active[i];
      const slot = e.group != null && e.group >= 0 ? `g${e.group}` : ch.cur.meta.events.indexOf(e);
      const key = `${slot}@${targetId}`;
      if (this.hitKeys.has(key)) { this.sample(e, cur); continue; }
      const point = this.overlap(e, cap, cur, this.prev, false);
      if (point) {
        this.hitKeys.add(key);
        const idx = hitBuf.length;
        let rec = this._hitRecords[idx];
        if (!rec) this._hitRecords[idx] = rec = { event: null, point: new THREE.Vector3() };
        rec.event = e;
        rec.point.copy(point);
        hitBuf.push(rec);
      }
    }
    for (const [n, p] of cur) {
      let dst = this._prevPool.get(n);
      if (!dst) this._prevPool.set(n, (dst = new THREE.Vector3()));
      dst.copy(p);
      this.prev.set(n, dst);
    }
    return hitBuf.length ? hitBuf : EMPTY_HITS;
  }

  _sampleBone(n, cur) {
    let p = cur.get(n);
    if (p) return p;
    let slot = this._curPool.get(n);
    if (!slot) this._curPool.set(n, (slot = new THREE.Vector3()));
    const sampled = this.ch.bonePos(n, slot);
    if (!sampled) return null;
    if (sampled !== slot) slot.copy(sampled);
    cur.set(n, slot);
    return slot;
  }

  sample(e, cur) {
    const names = e.bones;
    if (!names) return;
    for (let i = 0; i < names.length; i++) {
      const n = names[i];
      if (!cur.has(n)) this._sampleBone(n, cur);
    }
  }

  overlap(e, cap, cur, prev, clonePoint = true) {
    const names = e.bones;
    if (!names) return null;
    for (let i = 0; i < names.length; i++) {
      const n = names[i];
      const p = this._sampleBone(n, cur);
      if (!p) continue;
      const pp = prev?.get(n) || p;
      const r = (e.radii?.[i] ?? e.radius ?? this.defaultRadius) + cap.r;
      if (segSegDist2(pp, p, cap.a, cap.b) <= r * r) return clonePoint ? p.clone() : p;
    }
    return null;
  }

  overlapsNow(type, cap) {
    const active = this.ch.activeEvents(type, this._evBuf);
    if (!active.length) return null;
    this._cur.clear();
    for (let i = 0; i < active.length; i++) {
      const e = active[i];
      if (this.overlap(e, cap, this._cur, null, false)) return e;
    }
    return null;
  }
}

/**
 * Sweeps `[base, tip]` weapon blades across sub-steps from last frame's world endpoints to current endpoints
 * over sub-frame clamped hit windows `[from, to]`, supporting `tipRadius` sweetspots and `every` multi-hit intervals.
 */
export class BladeSweepTracker {
  constructor() {
    this.prev = new Map();
    this._pool = new Map();
  }

  /** Computes the `[base, tip]` world-space endpoints of a blade `{ group, base, tip }`. */
  edge(blade, outBase = new THREE.Vector3(), outTip = new THREE.Vector3()) {
    outBase.copy(blade.base);
    outTip.copy(blade.tip);
    blade.group.localToWorld(outBase);
    blade.group.localToWorld(outTip);
    return [outBase, outTip];
  }

  /** Stores current world-space blade endpoints for next frame's continuous sweep. */
  remember(blades) {
    for (let i = 0; i < blades.length; i++) {
      const blade = blades[i];
      if (!blade) continue;
      let pair = this._pool.get(blade);
      if (!pair) {
        pair = [new THREE.Vector3(), new THREE.Vector3()];
        this._pool.set(blade, pair);
      }
      this.edge(blade, pair[0], pair[1]);
      this.prev.set(blade, pair);
    }
  }

  forget() {
    this.prev.clear();
  }

  /**
   * Tests open `windows` against a vertical target capsule `(capA, capB, targetRadius)`.
   * `struck` is a `Map<number, number>` recording last hit timestamp per window index.
   */
  sweep({
    prevT,
    curT,
    windows,
    resolveBlade,
    struck,
    capA,
    capB,
    targetRadius,
  }) {
    if (!windows?.length) return EMPTY_HITS;
    let out = null;
    const span = Math.max(1e-8, curT - prevT);
    for (let index = 0; index < windows.length; index++) {
      const h = windows[index];
      if (curT < h.from || prevT > h.to) continue;
      const lastHit = struck.get(index);
      if (lastHit !== undefined && (h.every === undefined || curT - lastHit < h.every)) continue;
      const hands = h.hands;
      for (let hi = 0; hi < hands.length; hi++) {
        const hand = hands[hi];
        const blade = resolveBlade(hand);
        if (!blade?.group?.visible) continue;
        this.edge(blade, _bBase, _bTip);
        const prevPair = this.prev.get(blade);
        const pb = prevPair ? prevPair[0] : _bBase;
        const pt = prevPair ? prevPair[1] : _bTip;
        const start = Math.max(0, (h.from - prevT) / span);
        const end = Math.min(1, (h.to - prevT) / span);
        const travel = Math.max(pb.distanceTo(_bBase), pt.distanceTo(_bTip));
        const steps = Math.max(1, Math.ceil(((end - start) * travel) / Math.max(0.05, targetRadius)));
        const scale = blade.group.scale.x || 1;
        const hitRad = targetRadius + blade.radius * scale;
        const tipRad = blade.tipRadius ? targetRadius + blade.tipRadius * scale : 0;
        let landed = false;
        for (let k = 0; k <= steps; k++) {
          const u = start + ((end - start) * k) / steps;
          _lerpB.copy(pb).lerp(_bBase, u);
          _lerpT.copy(pt).lerp(_bTip, u);
          if (
            segmentDistance(_lerpB, _lerpT, capA, capB, _on1, _on2) < hitRad ||
            (tipRad > 0 && segmentDistance(_lerpT, _lerpT, capA, capB, _on1, _on2) < tipRad)
          ) {
            struck.set(index, curT);
            if (!out) out = [];
            out.push({
              window: h,
              index,
              hand,
              at: _on1.clone(),
            });
            landed = true;
            break;
          }
        }
        if (landed) break;
      }
    }
    return out || EMPTY_HITS;
  }
}
