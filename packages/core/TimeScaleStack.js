// Layered time-dilation stack supporting real-time global curves (hitstop, defeat slow-mo,
// coaching slow-down) and per-channel simulation multipliers (e.g. slowing only enemy units).
function sampleCurve(keys, t) {
  if (!keys?.length) return 1;
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [t0, v0] = keys[i - 1];
      const [t1, v1] = keys[i];
      return v0 + ((v1 - v0) * (t - t0)) / Math.max(1e-6, t1 - t0);
    }
  }
  return keys[keys.length - 1][1];
}

export class TimeScaleStack {
  constructor() {
    this.base = 1;
    this.channels = new Map();
    this.effects = new Map();
    this.providers = new Map();
  }

  /** Sets a per-channel multiplier (e.g. "enemy" during a perfect-dodge window). */
  setChannel(name, scale) {
    if (scale === 1 || scale == null) this.channels.delete(name);
    else this.channels.set(name, scale);
  }

  channel(name) {
    return this.channels.get(name) ?? 1;
  }

  /** Registers an external dynamic provider evaluated each frame: (rawDt) => multiplier. */
  setProvider(id, fn) {
    if (!fn) this.providers.delete(id);
    else this.providers.set(id, fn);
  }

  /**
   * Plays a real-time driven global dilation effect.
   * Accepts either a trapezoid `{ scale, total, blendIn, blendOut }` or a curve `{ keys, total }`.
   */
  playEffect(id, spec) {
    if (!spec) return;
    this.effects.set(id, { id, spec, age: 0 });
  }

  cancelEffect(id) {
    this.effects.delete(id);
  }

  /** Advances real-time effects and returns the combined global time scale for this frame. */
  evaluateGlobal(rawDt) {
    let mul = this.base;
    for (const [id, fx] of this.effects) {
      fx.age += rawDt;
      const s = fx.spec;
      let k = 1;
      if (Array.isArray(s.keys)) {
        const total = s.total ?? s.keys[s.keys.length - 1][0];
        if (fx.age >= total) {
          this.effects.delete(id);
          continue;
        }
        k = sampleCurve(s.keys, fx.age);
      } else {
        const blendIn = s.blendIn ?? 0;
        const total = s.total ?? 0;
        const blendOut = s.blendOut ?? 0;
        const target = s.scale ?? 1;
        if (fx.age < blendIn && blendIn > 0) {
          k = 1 + ((target - 1) * fx.age) / blendIn;
        } else if (fx.age < total) {
          k = target;
        } else if (fx.age < total + blendOut && blendOut > 0) {
          k = target + ((1 - target) * (fx.age - total)) / blendOut;
        } else {
          this.effects.delete(id);
          continue;
        }
      }
      mul *= k;
    }
    for (const fn of this.providers.values()) {
      const v = fn(rawDt);
      if (typeof v === "number" && Number.isFinite(v)) mul *= v;
    }
    return Math.max(0, mul);
  }

  reset() {
    this.channels.clear();
    this.effects.clear();
  }
}
