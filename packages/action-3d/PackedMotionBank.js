// Packed binary Float32Array motion sampler (TRS equipment sockets + 3D/yaw root motion)
// paired with CrossfadeClock and DualClipBlender for sub-millimeter skeletal + weapon sync.
import * as THREE from "three";

function easeInOut(t) {
  return t * t * (3 - 2 * t);
}

/**
 * Lightweight clip playback & cross-fade clock tracking current and previous clips,
 * local playback times, speed, and eased blend weight (`0..1`).
 */
export class CrossfadeClock {
  constructor() {
    this.clip = null;
    this.time = 0;
    this.speed = 1;
    this.prevClip = null;
    this.prevTime = 0;
    this.blend = 1;
    this._fade = 0;
    this._fadeLeft = 0;
  }

  play(clip, fade = 0.12, speed = 1) {
    if (fade > 0 && this.clip && this.clip !== clip) {
      this.prevClip = this.clip;
      this.prevTime = this.time;
      this._fade = fade;
      this._fadeLeft = fade;
      this.blend = 0;
    } else {
      this.prevClip = null;
      this.prevTime = 0;
      this._fade = 0;
      this._fadeLeft = 0;
      this.blend = 1;
    }
    this.clip = clip;
    this.time = 0;
    this.speed = speed;
  }

  /** Keeps the clip running smoothly if already active; otherwise cross-fades into it. */
  ensure(clip, fade = 0.14) {
    if (this.clip !== clip) this.play(clip, fade);
  }

  update(dt, overrideTime) {
    if (!this.clip) return 1;
    this.time = overrideTime !== undefined ? overrideTime : this.time + dt * this.speed;
    if (this.prevClip?.loop) this.prevTime += dt;
    if (this._fadeLeft > 0) {
      this._fadeLeft = Math.max(0, this._fadeLeft - dt);
      this.blend = easeInOut(1 - this._fadeLeft / Math.max(1e-6, this._fade));
      if (this._fadeLeft === 0) this.prevClip = null;
    } else {
      this.blend = 1;
    }
    return this.blend;
  }
}

/**
 * Evaluates up to two Three.js `AnimationClip`s on a skeletal `AnimationMixer` (`curr` at `blend`
 * and `prev` at `1 - blend`), keeping skinned bones in exact lockstep with `PackedMotionBank` sockets.
 */
export class DualClipBlender {
  constructor(root = null, clips = []) {
    this.root = null;
    this.mixer = null;
    this.clipMap = new Map();
    if (root) this.bind(root, clips);
  }

  bind(root, clips = []) {
    this.root = root;
    this.mixer = root ? new THREE.AnimationMixer(root) : null;
    this.clipMap.clear();
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      if (c?.name) this.clipMap.set(c.name, c);
    }
    return this;
  }

  get ready() {
    return !!(this.mixer && this.clipMap.size > 0);
  }

  apply(currName, currTime, currLoop, prevName = null, prevTime = 0, prevLoop = false, blend = 1) {
    if (!this.mixer) return false;
    const curr = this.clipMap.get(currName);
    if (!curr) return false;
    this.mixer.stopAllAction();

    const fading = !!prevName && prevName !== currName && blend > 0.001 && blend < 0.999;
    if (fading) {
      const prev = this.clipMap.get(prevName);
      if (prev && prev !== curr) {
        const a0 = this.mixer.clipAction(prev);
        a0.setLoop(prevLoop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
        a0.clampWhenFinished = true;
        a0.setEffectiveWeight(1 - blend);
        a0.play();
        a0.time = prevLoop
          ? ((prevTime % prev.duration) + prev.duration) % prev.duration
          : Math.min(Math.max(0, prevTime), prev.duration);
      }
    }

    const a1 = this.mixer.clipAction(curr);
    a1.setLoop(currLoop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    a1.clampWhenFinished = true;
    a1.setEffectiveWeight(fading ? blend : 1);
    a1.play();
    a1.time = currLoop
      ? ((currTime % curr.duration) + curr.duration) % curr.duration
      : Math.min(Math.max(0, currTime), curr.duration);
    this.mixer.update(0);
    return true;
  }
}

/**
 * Samples packed binary `Float32Array` motion tracks (`stride` floats per sample):
 * - `[0..3]`: cumulative root `[x, liftY, z, yaw]`
 * - dummy socket blocks of 8 floats: `[px, py, pz, qx, qy, qz, qw, scale]`
 * - auxiliary 3D point blocks: `[x, y, z]`
 */
export class PackedMotionBank {
  constructor(bytesOrFloats, stride) {
    if (bytesOrFloats instanceof Float32Array) {
      this.data = bytesOrFloats;
    } else {
      this.data = new Float32Array(
        bytesOrFloats.buffer,
        bytesOrFloats.byteOffset,
        bytesOrFloats.byteLength / 4,
      );
    }
    this.stride = stride;
    this._q = new THREE.Quaternion();
    this._qPrev = new THREE.Quaternion();
    this._qTmp = new THREE.Quaternion();
    this._qNext = new THREE.Quaternion();
  }

  /** Returns an interpolated sample cursor `{ a, b, u, at(k) }` at local `time` within `track`. */
  sample(track, time) {
    const data = this.data;
    const stride = this.stride;
    const dur = Math.max(1e-8, track.duration);
    const f = Math.min(1, Math.max(0, time / dur)) * (track.samples - 1);
    const i = Math.floor(f);
    const u = f - i;
    const a = track.offset + i * stride;
    const b = a + (i < track.samples - 1 ? stride : 0);
    return {
      a,
      b,
      u,
      at: (k) => data[a + k] + (data[b + k] - data[a + k]) * u,
    };
  }

  /** Slerps the quaternion stored at `offset + 3..6` of `frame` into `out`. */
  sampleRotation(frame, offset, out = new THREE.Quaternion(), scratch = this._qNext) {
    const data = this.data;
    const a = frame.a + offset + 3;
    const b = frame.b + offset + 3;
    return out
      .set(data[a], data[a + 1], data[a + 2], data[a + 3])
      .slerp(scratch.set(data[b], data[b + 1], data[b + 2], data[b + 3]), frame.u);
  }

  /** Applies an 8-float TRS socket block at `offset` onto `node`, optionally cross-fading from `prevFrame`. */
  applySocket(frame, offset, node, prevFrame = null, blend = 1) {
    if (!prevFrame || blend >= 0.999) {
      node.position.set(frame.at(offset), frame.at(offset + 1), frame.at(offset + 2));
      this.sampleRotation(frame, offset, node.quaternion, this._qTmp);
      node.scale.setScalar(frame.at(offset + 7));
      return node;
    }
    const w = blend;
    const inv = 1 - w;
    node.position.set(
      prevFrame.at(offset) * inv + frame.at(offset) * w,
      prevFrame.at(offset + 1) * inv + frame.at(offset + 1) * w,
      prevFrame.at(offset + 2) * inv + frame.at(offset + 2) * w,
    );
    this.sampleRotation(prevFrame, offset, this._qPrev, this._qTmp);
    this.sampleRotation(frame, offset, this._q, this._qTmp);
    node.quaternion.copy(this._qPrev).slerp(this._q, w);
    node.scale.setScalar(prevFrame.at(offset + 7) * inv + frame.at(offset + 7) * w);
    return node;
  }

  /** Evaluates a weapon base or tip point in actor-local space at `(track, time)`. */
  sampleEdgePoint(track, time, socketOffset, tipLocalXYZ, isTip = true, out = new THREE.Vector3()) {
    const frame = this.sample(track, time);
    if (isTip && tipLocalXYZ) {
      out.set(tipLocalXYZ[0], tipLocalXYZ[1], tipLocalXYZ[2]);
    } else {
      out.set(0, 0, 0);
    }
    const rot = this.sampleRotation(frame, socketOffset, this._q, this._qTmp);
    out.multiplyScalar(frame.at(socketOffset + 7)).applyQuaternion(rot);
    out.x += frame.at(socketOffset);
    out.y += frame.at(socketOffset + 1);
    out.z += frame.at(socketOffset + 2);
    return out;
  }

  /**
   * Frame-rate-independent integration of cumulative root motion `[x, liftY, z, yaw]` from `from` to `to`,
   * handling wrap-around across looping walk/run cycles (`actor` has `{ pos: { x, z }, lift, yaw }`).
   */
  advance(actor, track, loop, from, to, horizontalScale = 1, headingOffset = 0) {
    const data = this.data;
    const stride = this.stride;
    const dur = Math.max(1e-8, track.duration);
    const ca = loop ? Math.floor(from / dur) : 0;
    const cb = loop ? Math.floor(to / dur) : 0;
    const a = this.sample(track, from - ca * dur);
    const b = this.sample(track, to - cb * dur);
    const last = track.offset + (track.samples - 1) * stride;
    const delta = (k) => b.at(k) - a.at(k) + (cb - ca) * (data[last + k] - data[track.offset + k]);
    const angle = actor.yaw - a.at(3) + headingOffset;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const x = delta(0) * horizontalScale;
    const z = delta(2) * horizontalScale;
    actor.pos.x += c * x + s * z;
    actor.pos.z += c * z - s * x;
    actor.lift = b.at(1);
    actor.yaw += delta(3);
  }
}
