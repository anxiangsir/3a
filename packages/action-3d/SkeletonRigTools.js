// Lightweight skeletal animation & rig utilities:
// - applySkeletonClip / AclClipPlayer: zero-alloc keyframe sampling for decoded UE5 ACL or JSON bone clips
// - BoneChainPhysics: secondary motion for multi-bone capes, glider wings, hair, scarves, ribbons, with opt-in
//   penetration-free body collision via Divide and Truncate (Chen, Hsu, Ayman, Macklin, SIGGRAPH 2026,
//   https://doi.org/10.1145/3799902.3811143; rotational DoFs per Sec. 3.6)
// - CharacterSwitcher: runtime playable hero/avatar roster switcher
import * as THREE from "three";
import { DivideAndTruncate, DatCapsule, DAT_PLANAR } from "./DivideAndTruncate.js";

const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qTarget = new THREE.Quaternion();
const _pA = new THREE.Vector3();
const _pB = new THREE.Vector3();
const _pTarget = new THREE.Vector3();
const _euler = new THREE.Euler();
const _m4 = new THREE.Matrix4();
const _frameInv = new THREE.Matrix4();
const _frameQ = new THREE.Quaternion();
const _parentQ = new THREE.Quaternion();
const _sc = new THREE.Vector3();
const _nrm = new Float64Array(3);

/**
 * Samples a compact JSON/ACL bone clip (`{ fps, frames, tracks: { boneName: { r?: number[][], p?: number[][] } } }`)
 * onto a `bones` map with quaternion slerp blending and zero per-frame allocations.
 */
export function applySkeletonClip(bones, restQuats, restPos, clip, timeSec, blendAlpha = 0.28, loop = true) {
  if (!bones || !clip?.tracks) return;
  const fps = clip.fps || 30;
  const frameCount = clip.frames || 1;
  const rawFrame = timeSec * fps;
  const f = loop
    ? ((rawFrame % frameCount) + frameCount) % frameCount
    : Math.min(Math.max(0, rawFrame), frameCount - 1);
  const f0 = Math.floor(f);
  const f1 = loop ? (f0 + 1) % frameCount : Math.min(frameCount - 1, f0 + 1);
  const frac = f - f0;

  for (const [name, track] of Object.entries(clip.tracks)) {
    const bone = bones[name];
    if (!bone) continue;
    if (track.r?.length) {
      const r0 = track.r[Math.min(f0, track.r.length - 1)];
      const r1 = track.r[Math.min(f1, track.r.length - 1)];
      _qA.set(r0[0], r0[1], r0[2], r0[3]);
      _qB.set(r1[0], r1[1], r1[2], r1[3]);
      _qTarget.copy(_qA).slerp(_qB, frac);
      if (clip.relative && restQuats?.[name]) {
        _qTarget.premultiply(restQuats[name]);
      }
      if (blendAlpha >= 0.999) bone.quaternion.copy(_qTarget);
      else bone.quaternion.slerp(_qTarget, blendAlpha);
    }
    if (track.p?.length) {
      const p0 = track.p[Math.min(f0, track.p.length - 1)];
      const p1 = track.p[Math.min(f1, track.p.length - 1)];
      _pA.set(p0[0], p0[1], p0[2]);
      _pB.set(p1[0], p1[1], p1[2]);
      _pTarget.copy(_pA).lerp(_pB, frac);
      if (clip.relative && restPos?.[name]) {
        _pTarget.add(restPos[name]);
      }
      if (blendAlpha >= 0.999) bone.position.copy(_pTarget);
      else bone.position.lerp(_pTarget, blendAlpha);
    }
  }
}

/** Stateful wrapper around `applySkeletonClip` with named clip transitions and speed scaling. */
export class AclClipPlayer {
  constructor(bones, { restQuats = null, restPos = null, clips = {} } = {}) {
    this.bones = bones;
    this.restQuats = restQuats || {};
    this.restPos = restPos || {};
    this.clips = { ...clips };
    this.current = null;
    this.time = 0;
    this.loop = true;
    this.speed = 1;
    this.blendSpeed = 14;
  }

  captureRestPose() {
    for (const [name, bone] of Object.entries(this.bones)) {
      this.restQuats[name] = bone.quaternion.clone();
      this.restPos[name] = bone.position.clone();
    }
    return this;
  }

  addClips(clipMap) {
    Object.assign(this.clips, clipMap);
    return this;
  }

  play(name, { loop = true, speed = 1, restart = false } = {}) {
    if (this.current !== name || restart) {
      this.current = name;
      this.time = 0;
    }
    this.loop = loop;
    this.speed = speed;
    return this;
  }

  update(dt) {
    if (!this.current) return;
    const clip = this.clips[this.current];
    if (!clip) return;
    this.time += dt * this.speed;
    applySkeletonClip(
      this.bones,
      this.restQuats,
      this.restPos,
      clip,
      this.time,
      Math.min(1, dt * this.blendSpeed),
      this.loop,
    );
  }
}

/**
 * Procedural multi-bone secondary-motion solver for capes, glider wings, hair strands, or scarves.
 * Drives chain bones relative to their bind rest quaternions using velocity drag, dive sweep, and wind flutter.
 *
 * Opt-in `collision` keeps chain joints out of body capsules with Divide and Truncate. The chain is rotation
 * driven, so each bone's rotation (root → tip) is a rigid rotation of its sub-chain about the bone origin; the
 * largest safe fraction of it is found on the exact curved trajectories (DAT Sec. 3.6 / Alg. 1) against the
 * per-joint exclusive regions (Planar-DAT half-spaces or Isotropic-DAT balls), and the bone is re-aimed by that
 * fraction. Capsules are animated (non-truncatable): each keeps its own support advance; if a capsule sweeps past
 * a joint anyway, the joint's parent bone is re-aimed out of it. Everything is evaluated in the local space of
 * `collision.frame` (e.g. the character root) so whole-body locomotion does not count as chain displacement.
 * Without `collision` the behaviour is unchanged.
 */
export class BoneChainPhysics {
  /**
   * @param {object} opts
   * @param {{ capsules: Array<{ bone: THREE.Object3D, a: number[], b?: number[], radius: number }>, frame?: THREE.Object3D,
   *   radius?: number, mode?: "planar"|"isotropic", relaxation?: number, samples?: number, bisect?: number,
   *   enabled?: boolean } | null} [opts.collision]
   */
  constructor({ bones, restQuats = null, chains = [], flutterFreq = 14, flutterAmp = 0.03, dragScale = 0.045, damping = 10, collision = null } = {}) {
    this.bones = bones || {};
    this.restQuats = restQuats || {};
    /** @type {Array<{ names: string[], axis?: 'x'|'y'|'z', sweepAxis?: 'x'|'y'|'z', side?: number, phaseOffset?: number }>} */
    this.chains = chains;
    this.flutterFreq = flutterFreq;
    this.flutterAmp = flutterAmp;
    this.dragScale = dragScale;
    this.damping = damping;
    this.time = 0;
    this.smoothedSpeed = 0;
    this.collision = null;
    if (collision) this.setCollision(collision);
  }

  captureRestPose() {
    for (const chain of this.chains) {
      for (const name of chain.names) {
        const b = this.bones[name];
        if (b && !this.restQuats[name]) this.restQuats[name] = b.quaternion.clone();
      }
    }
    return this;
  }

  /** Enables (options object) or removes (null) Divide-and-Truncate body collision. */
  setCollision(opts) {
    if (!opts) {
      this.collision = null;
      return this;
    }
    const capsules = (opts.capsules || []).map((c) => ({
      bone: c.bone,
      a: new THREE.Vector3().fromArray(c.a || [0, 0, 0]),
      b: new THREE.Vector3().fromArray(c.b || c.a || [0, 0, 0]),
      radius: c.radius ?? 0.1,
      dat: new DatCapsule({ radius: c.radius ?? 0.1 }),
    }));
    // One DAT vertex per chain joint (bone origins after the chain root).
    const chainBones = [];
    const jointVert = [];
    let count = 0;
    for (const chain of this.chains) {
      const list = chain.names.map((n) => this.bones[n]).filter(Boolean);
      chainBones.push(list);
      jointVert.push(list.map((_, i) => (i === 0 ? -1 : count++)));
    }
    this.collision = {
      enabled: opts.enabled ?? true,
      frame: opts.frame || null,
      samples: opts.samples ?? 8,
      bisect: opts.bisect ?? 10,
      capsules,
      chainBones,
      jointVert,
      count,
      dat: new DivideAndTruncate({
        count,
        mode: opts.mode || DAT_PLANAR,
        relaxation: opts.relaxation ?? 0.9,
        thickness: opts.radius ?? 0.03,
        colliders: capsules.map((c) => c.dat),
      }),
      oldQ: chainBones.map((l) => l.map(() => new THREE.Quaternion())),
      newQ: chainBones.map((l) => l.map(() => new THREE.Quaternion())),
      pos: new Float64Array(count * 3),
      base: new Float64Array(count * 3),
      verts: new Int32Array(Math.max(1, count)),
      hasPrev: false,
      stats: { truncatedBones: 0, minFraction: 1, pushedJoints: 0, residualViolations: 0 },
    };
    return this;
  }

  update(dt, { speed = 0, dive = 0, windStrength = 1 } = {}) {
    if (!(dt > 0)) return;
    const col = this.collision?.enabled ? this.collision : null;
    if (col) this._saveChainRotations(col);
    this.time += dt;
    this.smoothedSpeed += (speed - this.smoothedSpeed) * Math.min(1, dt * 8);
    const blend = Math.min(1, dt * this.damping);
    const freq = this.flutterFreq * (1 + dive * 0.85 + Math.min(1.5, this.smoothedSpeed * 0.04));
    const amp = this.flutterAmp * windStrength * (1 + dive * 1.2 + Math.min(2.0, this.smoothedSpeed * 0.08));

    for (let c = 0; c < this.chains.length; c++) {
      const chain = this.chains[c];
      const side = chain.side ?? 1;
      const phaseBase = chain.phaseOffset ?? c * 0.7;
      for (let i = 0; i < chain.names.length; i++) {
        const name = chain.names[i];
        const b = this.bones[name];
        const rq = this.restQuats[name];
        if (!b || !rq) continue;

        const depthFactor = (i + 1) / Math.max(1, chain.names.length);
        const wave = Math.sin(this.time * freq - i * 0.65 + phaseBase) * amp * (0.6 + 0.8 * depthFactor);
        const drag = Math.min(0.85, this.smoothedSpeed * this.dragScale * depthFactor);
        const sweep = dive * 0.24 * side * (1.1 - 0.35 * depthFactor);

        const rx = (chain.axis === "x" || !chain.axis) ? (drag + wave * side) : wave * 0.35;
        const ry = chain.sweepAxis === "y" || !chain.sweepAxis ? -sweep : 0;
        const rz = chain.axis === "z" ? (drag + wave) * side : 0;

        _qA.setFromEuler(_euler.set(rx, ry, rz));
        _qTarget.copy(rq).multiply(_qA);
        b.quaternion.slerp(_qTarget, blend);
      }
    }
    if (col) this._resolveCollisions(col);
  }

  /**
   * Joint contact radius used by DAT (enabled collision only, else `undefined`), so
   * `auditCollisionPenetration({ boneChains: [chain] })` samples joints with the same radius the solver enforces.
   */
  get collisionRadius() {
    return this.collision?.enabled ? this.collision.dat.thickness : undefined;
  }

  /** Current world-space joint positions of every chain (after `update`), for audits/debug: `[{ x, y, z, radius }]`. */
  jointSamples(out = []) {
    out.length = 0;
    for (const chain of this.chains) {
      for (let i = 1; i < chain.names.length; i++) {
        const b = this.bones[chain.names[i]];
        if (!b) continue;
        b.updateWorldMatrix(true, false);
        const e = b.matrixWorld.elements;
        out.push({ x: e[12], y: e[13], z: e[14], radius: this.collision?.dat.thickness ?? 0.03 });
      }
    }
    return out;
  }

  _saveChainRotations(col) {
    for (let c = 0; c < col.chainBones.length; c++) {
      const list = col.chainBones[c];
      for (let i = 0; i < list.length; i++) col.oldQ[c][i].copy(list[i].quaternion);
    }
  }

  // Writes the frame-local position of every joint into col.pos.
  _readJoints(col) {
    for (let c = 0; c < col.chainBones.length; c++) {
      const list = col.chainBones[c];
      const jv = col.jointVert[c];
      for (let i = 1; i < list.length; i++) this._readJoint(col, list[i], jv[i]);
    }
  }

  _readJoint(col, bone, v) {
    _pA.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(_frameInv);
    col.pos[v * 3] = _pA.x; col.pos[v * 3 + 1] = _pA.y; col.pos[v * 3 + 2] = _pA.z;
  }

  _resolveCollisions(col) {
    const dat = col.dat;
    // 1. Targets from the procedural pass; restore last frame's rotations as the start configuration.
    for (let c = 0; c < col.chainBones.length; c++) {
      const list = col.chainBones[c];
      for (let i = 0; i < list.length; i++) {
        col.newQ[c][i].copy(list[i].quaternion);
        list[i].quaternion.copy(col.oldQ[c][i]);
      }
    }
    if (col.frame) {
      col.frame.updateWorldMatrix(true, false);
      _frameInv.copy(col.frame.matrixWorld).invert();
      col.frame.matrixWorld.decompose(_pB, _frameQ, _sc);
    } else {
      _frameInv.identity();
      _frameQ.identity();
    }
    // 2. Animated capsules in frame space.
    for (let k = 0; k < col.capsules.length; k++) {
      const cap = col.capsules[k];
      cap.bone.updateWorldMatrix(true, false);
      _m4.multiplyMatrices(_frameInv, cap.bone.matrixWorld);
      _pA.copy(cap.a).applyMatrix4(_m4);
      _pB.copy(cap.b).applyMatrix4(_m4);
      cap.dat.set(_pA.x, _pA.y, _pA.z, _pB.x, _pB.y, _pB.z, cap.radius);
      if (!col.hasPrev) cap.dat._commit();
    }
    for (let c = 0; c < col.chainBones.length; c++) col.chainBones[c][0].updateWorldMatrix(true, true);
    // 3. Divide: exclusive regions from last frame's (penetration-free) joint positions.
    this._readJoints(col);
    if (!col.hasPrev) col.base.set(col.pos);
    dat.detect(col.base);
    const st = col.stats;
    st.truncatedBones = 0; st.minFraction = 1; st.pushedJoints = 0; st.residualViolations = 0;
    // 4. Truncate each bone rotation (root → tip) on the exact arc of its sub-chain.
    for (let c = 0; c < col.chainBones.length; c++) {
      const list = col.chainBones[c];
      const jv = col.jointVert[c];
      for (let i = 0; i < list.length; i++) {
        const bone = list[i];
        const nSub = list.length - 1 - i;
        let t = 1;
        if (nSub > 0) {
          for (let j = 0; j < nSub; j++) col.verts[j] = jv[i + 1 + j];
          // World delta rotation Δ = P·new·(P·old)⁻¹, expressed in frame space.
          if (bone.parent) bone.parent.matrixWorld.decompose(_pA, _parentQ, _sc); else _parentQ.identity();
          _qA.copy(_parentQ).multiply(col.oldQ[c][i]);
          _qB.copy(_parentQ).multiply(col.newQ[c][i]);
          _qTarget.copy(_qB).multiply(_qA.invert());
          _qTarget.premultiply(_qA.copy(_frameQ).invert()).multiply(_frameQ).normalize();
          if (_qTarget.w < 0) _qTarget.set(-_qTarget.x, -_qTarget.y, -_qTarget.z, -_qTarget.w);
          const angle = 2 * Math.acos(Math.min(1, _qTarget.w));
          const sh = Math.sqrt(Math.max(0, 1 - _qTarget.w * _qTarget.w));
          if (angle > 1e-9 && sh > 1e-12) {
            _pA.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(_frameInv);
            t = dat.safeRotationFraction(
              col.pos, col.verts, nSub, _pA.x, _pA.y, _pA.z,
              _qTarget.x / sh, _qTarget.y / sh, _qTarget.z / sh, angle, col.samples, col.bisect,
            );
          }
        }
        if (t < 1) {
          st.truncatedBones++;
          if (t < st.minFraction) st.minFraction = t;
          bone.quaternion.copy(col.oldQ[c][i]).slerp(col.newQ[c][i], t);
        } else bone.quaternion.copy(col.newQ[c][i]);
        bone.updateWorldMatrix(false, true);
        for (let j = i + 1; j < list.length; j++) this._readJoint(col, list[j], jv[j]);
      }
      // 5. Animated capsule swept past a joint: re-aim its parent bone onto the nearest admissible point.
      for (let i = 1; i < list.length; i++) {
        const v = jv[i];
        for (let it = 0; it < 4; it++) {
          const m = dat.regionMargin(v, col.pos[v * 3], col.pos[v * 3 + 1], col.pos[v * 3 + 2], _nrm, true);
          if (!(m < 0)) break;
          if (it === 0) st.pushedJoints++;
          const parent = list[i - 1];
          _pA.setFromMatrixPosition(parent.matrixWorld); // pivot (world)
          _pB.setFromMatrixPosition(list[i].matrixWorld).sub(_pA); // current bone vector (world)
          // Target: joint pushed along the worst half-space normal (frame → world direction).
          _pTarget.set(_nrm[0], _nrm[1], _nrm[2]).applyQuaternion(_frameQ).multiplyScalar(-m + 1e-4).add(_pB);
          _qA.setFromUnitVectors(_pB.normalize(), _pTarget.normalize());
          if (parent.parent) parent.parent.matrixWorld.decompose(_pA, _parentQ, _sc); else _parentQ.identity();
          // local' = P⁻¹ · R · P · local
          _qB.copy(_parentQ).invert().multiply(_qA).multiply(_parentQ);
          parent.quaternion.premultiply(_qB);
          parent.updateWorldMatrix(false, true);
          for (let j = i; j < list.length; j++) this._readJoint(col, list[j], jv[j]);
        }
        if (dat.regionMargin(v, col.pos[v * 3], col.pos[v * 3 + 1], col.pos[v * 3 + 2], null, true) < -1e-6) st.residualViolations++;
      }
    }
    col.base.set(col.pos);
    col.hasPrev = true;
  }
}

/**
 * Live playable character/avatar switcher preserving world position, yaw, and active state.
 */
export class CharacterSwitcher {
  constructor({ events = null } = {}) {
    this.events = events;
    this.roster = new Map();
    this.order = [];
    this.activeId = null;
  }

  register(id, entry) {
    if (!this.roster.has(id)) this.order.push(id);
    this.roster.set(id, { id, ...entry });
    if (!this.activeId) this.activeId = id;
    return this;
  }

  get active() {
    return this.roster.get(this.activeId) || null;
  }

  async switchTo(id, { preserveTransform = true } = {}) {
    const next = this.roster.get(id);
    if (!next) return null;
    if (this.activeId === id && next.loaded) return next;
    const prev = this.active;

    if (!next.root && typeof next.load === "function") {
      const built = await next.load(next);
      Object.assign(next, built);
      next.loaded = true;
    }

    if (prev?.root && next.root && prev !== next) {
      if (preserveTransform) {
        next.root.position?.copy(prev.root.position);
        next.root.rotation?.copy(prev.root.rotation);
      }
      prev.root.visible = false;
    }
    if (next.root) next.root.visible = true;

    this.activeId = id;
    this.events?.emit("character:switch", { prev, active: next, id });
    return next;
  }

  async cycle(step = 1, opts = {}) {
    if (this.order.length <= 1) return this.active;
    const idx = this.order.indexOf(this.activeId);
    const nextId = this.order[(idx + step + this.order.length) % this.order.length];
    return this.switchTo(nextId, opts);
  }
}
