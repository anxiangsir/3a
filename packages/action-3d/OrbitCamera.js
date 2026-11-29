// Third-person action orbit camera with lock-on framing, multi-ray wall collision pullback, and terrace floor lift.
import * as THREE from "three";
import { DEG, wrapAngle } from "./math.js";

const _t = new THREE.Vector3();
const _f = new THREE.Vector3();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _o = new THREE.Vector3();
const _r = new THREE.Vector3();
const _u = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const PROBE = 0.35;
const PROBES = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
const FLOOR_CLEAR = 1.3;

export class OrbitCamera {
  constructor(camera, world, occluders = [], opts = {}) {
    this.camera = camera;
    this.world = world;
    this.occluders = occluders;
    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = true;
    this.yaw = 0;
    this.pitch = -0.18;
    this.distance = opts.distance ?? 4.6;
    this.lockDistance = opts.lockDistance ?? 6.8;
    this.curDistance = this.distance;
    this.obstructedDistance = this.distance;
    this.sens = opts.sens ?? 0.0024;
    this.height = opts.height ?? 1.5;
    this.smoothTarget = new THREE.Vector3();
    this.first = true;
    this.lift = 0;
    this._hits = [];
    this._rayHit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };
  }

  setWorld(world, occluders = []) {
    this.world = world;
    this.occluders = occluders;
  }

  /** Horizontal forward and right unit vectors for camera-relative locomotion. Pass `out = { f, r }` to avoid allocation. */
  basis(out = null) {
    const sx = Math.sin(this.yaw);
    const cz = Math.cos(this.yaw);
    if (out) {
      out.f.set(sx, 0, cz);
      out.r.set(-cz, 0, sx);
      return out;
    }
    const f = new THREE.Vector3(sx, 0, cz);
    const r = new THREE.Vector3(-cz, 0, sx);
    return { f, r };
  }

  snap(yaw, pitch = -0.15) {
    this.yaw = wrapAngle(yaw);
    this.pitch = pitch;
    this.first = true;
  }

  update(dt, focus, mouse, lockTarget) {
    const reset = this.first;
    if (reset) {
      this.lift = 0;
      this.curDistance = lockTarget ? this.lockDistance : this.distance;
    }
    this.yaw -= mouse.dx * this.sens;
    this.pitch = THREE.MathUtils.clamp(this.pitch - mouse.dy * this.sens, -80 * DEG, 45 * DEG);
    if (lockTarget) {
      _d.subVectors(lockTarget, focus);
      const want = Math.atan2(_d.x, _d.z);
      const horiz = Math.hypot(_d.x, _d.z);
      const wantPitch = THREE.MathUtils.clamp(
        Math.atan2(lockTarget.y - (focus.y + this.height), Math.max(horiz, 1)) - 0.16,
        -25 * DEG,
        60 * DEG,
      );
      const ky = 1 - Math.exp(-8 * dt);
      const kp = 1 - Math.exp(-8 * dt);
      this.yaw += wrapAngle(want - this.yaw) * ky;
      this.pitch += (wantPitch - this.pitch) * kp;
    }
    this.yaw = wrapAngle(this.yaw);

    _t.copy(focus);
    _t.y += this.height;
    if (this.first) {
      this.smoothTarget.copy(_t);
      this.first = false;
    }
    this.smoothTarget.lerp(_t, 1 - Math.exp(-14 * dt));

    _f.set(
      Math.sin(this.yaw) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      Math.cos(this.yaw) * Math.cos(this.pitch),
    );
    this.curDistance += ((lockTarget ? this.lockDistance : this.distance) - this.curDistance) * (1 - Math.exp(-3 * dt));
    let dist = this.curDistance;

    _d.copy(_f).negate();
    _r.crossVectors(_f, UP).normalize();
    _u.crossVectors(_r, _f);

    for (let i = 0; i < PROBES.length; i++) {
      const a = PROBES[i][0], b = PROBES[i][1];
      _o.copy(this.smoothTarget).addScaledVector(_r, a * PROBE).addScaledVector(_u, b * PROBE);
      if (this.world) {
        const hit = this.world.raycast(_o, _d, dist + 0.3, this._rayHit);
        if (hit) dist = Math.min(dist, Math.max(0.15, hit.distance - 0.3));
      }
      if (this.occluders.length) {
        this.raycaster.set(_o, _d);
        this.raycaster.far = dist + 0.3;
        this._hits.length = 0;
        this.raycaster.intersectObjects(this.occluders, false, this._hits);
        if (this._hits.length) dist = Math.min(dist, Math.max(0.15, this._hits[0].distance - 0.3));
      }
    }
    this._hits.length = 0;

    // Retract immediately when blocked; ease smoothly back out once clear.
    if (reset || dist < this.obstructedDistance) this.obstructedDistance = dist;
    else this.obstructedDistance += (dist - this.obstructedDistance) * (1 - Math.exp(-5 * dt));

    _p.copy(this.smoothTarget).addScaledVector(_f, -this.obstructedDistance);

    let lift = 0;
    if (this.world) {
      _o.set(_p.x, Math.max(_p.y, this.smoothTarget.y) + 0.5, _p.z);
      const floor = this.world.raycast(_o, DOWN, 6, this._rayHit);
      if (floor) lift = Math.max(0, floor.point.y + FLOOR_CLEAR - _p.y);
    }
    this.lift += (lift - this.lift) * (1 - Math.exp(-10 * dt));
    _p.y += this.lift;

    this.camera.position.copy(_p);
    this.camera.lookAt(this.smoothTarget);
  }
}
