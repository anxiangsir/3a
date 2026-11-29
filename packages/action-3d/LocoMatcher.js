// Motion-matching locomotion selector: indexes long mocap takes by character-local velocity
// and periodically chooses the closest clip segment with rate scaling to prevent foot sliding.
import * as THREE from "three";

export class LocoMatcher {
  constructor(animator, clipNames, { step = 0.1, window = 0.5, maxYawRate = 80 } = {}) {
    this.ch = animator;
    this.entries = [];
    this.window = window;
    for (const name of clipNames || []) {
      const meta = animator.meta ? animator.meta(name) : animator.clips?.get(name);
      const rm = meta?.rootMotion;
      if (!rm?.samples?.length || !animator.has(name)) continue;
      const s = rm.samples, fps = rm.fps, n = s.length;
      const w = Math.max(1, Math.round(window * fps));
      for (let i = 0; i + w < n; i += Math.max(1, Math.round(step * fps))) {
        const a = s[i], b = s[i + w];
        const v = new THREE.Vector3(b[0] - a[0], 0, b[2] - a[2])
          .applyAxisAngle(THREE.Object3D.DEFAULT_UP, -a[3] + animator.modelYaw);
        const speed = v.length() / window;
        const yawRate = ((b[3] - a[3]) / window) * (180 / Math.PI);
        if (Math.abs(yawRate) > maxYawRate) continue;
        this.entries.push({ clip: name, t: i / fps, vx: v.x / window, vz: v.z / window, speed, yawRate });
      }
    }
    this.cur = null;
    this.req = null;
    this._req = { vx: 0, vz: 0 };
    this.timer = 0;
  }

  match(vx, vz) {
    let best = null;
    let bestCost = Infinity;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      const dx = e.vx - vx, dz = e.vz - vz;
      const cost = dx * dx + dz * dz + 0.002 * e.yawRate * e.yawRate;
      if (cost < bestCost) { bestCost = cost; best = e; }
    }
    return best;
  }

  update(dt, vx, vz) {
    if (!this.entries.length) return false;
    this.timer -= dt;
    const req = Math.hypot(vx, vz);
    const changed = !this.req || Math.hypot(this.req.vx - vx, this.req.vz - vz) > Math.max(0.6, req * 0.5);
    if (!this.cur || this.timer <= 0 || changed || this.ch.clipName !== this.cur.clip) {
      const e = this.match(vx, vz);
      if (!e) return false;
      const same = this.cur && this.ch.clipName === e.clip && Math.abs(this.ch.clipTime - e.t) < 0.6;
      if (!same) this.ch.play(e.clip, { loop: true, fade: 0.35, rootMotion: false, start: e.t });
      this.cur = e;
      this.timer = 1.2;
      this._req.vx = vx;
      this._req.vz = vz;
      this.req = this._req;
    }
    this.ch.setSpeed(THREE.MathUtils.clamp(req / Math.max(this.cur.speed, 0.05), 0.6, 1.5));
    return true;
  }

  reset() {
    this.cur = null;
    this.req = null;
    this.timer = 0;
  }
}
