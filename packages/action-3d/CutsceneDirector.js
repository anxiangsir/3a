// Cinematic cutscene direction for 3a/3d: a shot table whose camera, grade and lights are pure functions of film time
// (any frame can be evaluated in any order), timestamped cues fired exactly once per crossed interval (playback, seek,
// reverse), camera combinators (dolly / orbit / follow / ride / closeUp / crane / weighted look), springs baked into
// tables at build time, hard-cut or blended shot changes, and an enter / exit blend with the gameplay camera.
// Portions ported from anstapnever/blackout src/shots.js — MIT, Copyright (c) 2026 Blackout
// Portions ported from anstapnever/blackout src/motion.js — MIT, Copyright (c) 2026 Blackout
// Portions ported from anstapnever/one-sweep src/colorscript.js — MIT, Copyright (c) 2026 One Sweep
// Portions ported from anstapnever/one-sweep src/fx-timing.js — MIT, Copyright (c) 2026 One Sweep
// Portions ported from Florencvv/kagami src/shots.js — MIT, Copyright (c) 2026 the authors
// Portions ported from Florencvv/kagami src/workbench.js — MIT, Copyright (c) 2026 the authors
// Portions ported from seeconever/ryu src/cams/index.js — MIT, Copyright (c) 2026 seeconever
// Technique inspired by ChetasLua/crimson-loong (idea only; independent implementation)
import * as THREE from "three";
import { createSeededRng } from "./InstancedScatter.js";

const UP = new THREE.Vector3(0, 1, 0);
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth01 = (x) => {
  const u = clamp01(x);
  return u * u * (3 - 2 * u);
};
const EASES = {
  linear: (u) => clamp01(u),
  smooth: smooth01,
  smoother: (x) => {
    const u = clamp01(x);
    return u * u * u * (u * (u * 6 - 15) + 10);
  },
  in: (x) => {
    const u = clamp01(x);
    return u * u;
  },
  out: (x) => {
    const u = 1 - clamp01(x);
    return 1 - u * u;
  },
};

function resolveEase(ease) {
  if (typeof ease === "function") return ease;
  const fn = EASES[ease ?? "smooth"];
  if (!fn) throw new Error(`CutsceneDirector: unknown ease "${ease}"`);
  return fn;
}

function toVector3(spec, fallback = null) {
  if (spec?.isVector3) return spec.clone();
  if (Array.isArray(spec)) return new THREE.Vector3(spec[0] ?? 0, spec[1] ?? 0, spec[2] ?? 0);
  if (spec && typeof spec === "object") return new THREE.Vector3(spec.x ?? 0, spec.y ?? 0, spec.z ?? 0);
  return fallback ? fallback.clone() : new THREE.Vector3();
}

/**
 * Normalises an anchor spec into `(t, out) => out`. Functions are used as-is (they must be pure in `t` for the
 * director to stay pure), a `THREE.Vector3` is read live (by reference) and an `[x, y, z]` array is copied once.
 * @param {((t: number, out: THREE.Vector3) => THREE.Vector3) | THREE.Vector3 | number[]} spec
 * @returns {(t: number, out: THREE.Vector3) => THREE.Vector3}
 */
export function toAnchor(spec) {
  if (typeof spec === "function") return spec;
  const v = spec?.isVector3 ? spec : toVector3(spec);
  return (_t, out) => out.copy(v);
}

/**
 * Attack-then-exponential-decay beat envelope in [0, 1]: 0 before `t0`, a smoothstep rise over `attack` seconds,
 * then `exp(-decay * age)`. Pure; use it in grade / light functions for flashes, exposure punches and shakes.
 * @param {number} t @param {number} t0 @param {number} [attack] @param {number} [decay]
 */
export function pulseEnvelope(t, t0, attack = 0, decay = 6) {
  const age = t - t0;
  if (age < 0) return 0;
  if (age < attack) return smooth01(age / attack);
  const k = (age - attack) * decay;
  return k > 12 ? 0 : Math.exp(-k);
}

// ------------------------------------------------------------------------------------------------ monotone track

/**
 * Multi-channel monotone piecewise-cubic Hermite track (Fritsch–Carlson tangent limiting): passes through every key,
 * never overshoots between two keys and never introduces a stop that the data does not have. Build once; sampling is
 * allocation-free.
 */
export class MonotoneTrack {
  /** @param {number[][]} keys `[[t, v0, v1, ...], ...]` with strictly increasing `t`. */
  constructor(keys) {
    const n = keys?.length ?? 0;
    if (n < 1) throw new Error("MonotoneTrack: at least one key is required");
    const channels = keys[0].length - 1;
    if (channels < 1) throw new Error("MonotoneTrack: keys need a time plus at least one value");
    this.length = n;
    this.channels = channels;
    this.times = new Float64Array(n);
    this.values = new Float64Array(n * channels);
    this.tangents = new Float64Array(n * channels);
    for (let i = 0; i < n; i++) {
      const row = keys[i];
      if (row.length !== channels + 1) throw new Error(`MonotoneTrack: key ${i} has ${row.length - 1} values, expected ${channels}`);
      this.times[i] = row[0];
      if (i > 0 && !(row[0] > keys[i - 1][0])) throw new Error(`MonotoneTrack: key times must increase (key ${i})`);
      for (let c = 0; c < channels; c++) this.values[i * channels + c] = row[c + 1];
    }
    if (n > 1) {
      const slope = new Float64Array(n - 1);
      for (let c = 0; c < channels; c++) this._fitChannel(c, slope);
    }
  }

  _fitChannel(c, slope) {
    const n = this.length, ch = this.channels, x = this.times, y = this.values, m = this.tangents;
    for (let k = 0; k < n - 1; k++) slope[k] = (y[(k + 1) * ch + c] - y[k * ch + c]) / (x[k + 1] - x[k]);
    m[c] = slope[0];
    m[(n - 1) * ch + c] = slope[n - 2];
    for (let k = 1; k < n - 1; k++) {
      const a = slope[k - 1], b = slope[k];
      m[k * ch + c] = a * b <= 0 ? 0 : 0.5 * (a + b);
    }
    // Fritsch–Carlson: keep (alpha, beta) inside the radius-3 circle so each segment stays monotone.
    for (let k = 0; k < n - 1; k++) {
      const d = slope[k];
      if (d === 0) {
        m[k * ch + c] = 0;
        m[(k + 1) * ch + c] = 0;
        continue;
      }
      const alpha = m[k * ch + c] / d, beta = m[(k + 1) * ch + c] / d;
      const r2 = alpha * alpha + beta * beta;
      if (r2 > 9) {
        const s = 3 / Math.sqrt(r2);
        m[k * ch + c] = s * alpha * d;
        m[(k + 1) * ch + c] = s * beta * d;
      }
    }
  }

  /** Index `i` with `times[i] <= t < times[i + 1]`, clamped to `[0, length - 2]`. */
  _segment(t) {
    const x = this.times;
    let lo = 0, hi = this.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (x[mid] <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  _eval(i, t, c) {
    const ch = this.channels, x0 = this.times[i], h = this.times[i + 1] - x0;
    const s = (t - x0) / h, s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * this.values[i * ch + c]
      + (s3 - 2 * s2 + s) * h * this.tangents[i * ch + c]
      + (3 * s2 - 2 * s3) * this.values[(i + 1) * ch + c]
      + (s3 - s2) * h * this.tangents[(i + 1) * ch + c];
  }

  /** Samples one channel at `t` (clamped to the first / last key outside the key range). */
  sample(t, channel = 0) {
    const n = this.length, ch = this.channels;
    if (n === 1 || t <= this.times[0]) return this.values[channel];
    if (t >= this.times[n - 1]) return this.values[(n - 1) * ch + channel];
    return this._eval(this._segment(t), t, channel);
  }

  /** Samples three consecutive channels starting at `channel` into `out`. */
  sampleVec3(t, out, channel = 0) {
    const n = this.length, ch = this.channels;
    if (n === 1 || t <= this.times[0]) return out.set(this.values[channel], this.values[channel + 1], this.values[channel + 2]);
    if (t >= this.times[n - 1]) {
      const o = (n - 1) * ch + channel;
      return out.set(this.values[o], this.values[o + 1], this.values[o + 2]);
    }
    const i = this._segment(t);
    return out.set(this._eval(i, t, channel), this._eval(i, t, channel + 1), this._eval(i, t, channel + 2));
  }
}

// ------------------------------------------------------------------------------------------------ baked springs

/**
 * A damped spring chasing a target signal, simulated once at build time on a fixed grid (semi-implicit Euler) and
 * read back by linear interpolation, so `sample(t)` is a pure function of `t` and frames can render in any order.
 */
export class BakedSpring {
  /**
   * @param {(t: number, out: Float64Array) => void} target writes `dims` target values for time `t`
   * @param {{ dims?: number, tStart?: number, tEnd: number, rate?: number, frequency?: number, damping?: number, initial?: number[], initialVelocity?: number[] }} opts
   *   `frequency` in Hz, `damping` ratio (< 1 overshoots), `rate` = bake steps per second (default 240).
   */
  constructor(target, { dims = 1, tStart = 0, tEnd, rate = 240, frequency = 3, damping = 0.45, initial = null, initialVelocity = null } = {}) {
    if (!(tEnd > tStart)) throw new Error("BakedSpring: tEnd must be greater than tStart");
    const n = Math.ceil((tEnd - tStart) * rate) + 2;
    this.dims = dims;
    this.tStart = tStart;
    this.rate = rate;
    this.count = n;
    this.data = new Float32Array(n * dims);
    const w = TAU * frequency, dt = 1 / rate;
    const goal = new Float64Array(dims), x = new Float64Array(dims), v = new Float64Array(dims);
    target(tStart, goal);
    for (let d = 0; d < dims; d++) {
      x[d] = initial ? initial[d] : goal[d];
      v[d] = initialVelocity ? initialVelocity[d] : 0;
    }
    for (let i = 0; i < n; i++) {
      target(tStart + i * dt, goal);
      for (let d = 0; d < dims; d++) {
        this.data[i * dims + d] = x[d];
        v[d] += (w * w * (goal[d] - x[d]) - 2 * damping * w * v[d]) * dt;
        x[d] += v[d] * dt;
      }
    }
  }

  _index(t) {
    const f = Math.min(this.count - 1.001, Math.max(0, (t - this.tStart) * this.rate));
    return f;
  }

  /** Spring value of channel `channel` at time `t` (clamped to the baked range). */
  sample(t, channel = 0) {
    const f = this._index(t), i = Math.floor(f), k = f - i, d = this.dims, a = this.data;
    return a[i * d + channel] + (a[(i + 1) * d + channel] - a[i * d + channel]) * k;
  }

  /** Writes channels `channel..channel+2` at time `t` into `out`. */
  sampleVec3(t, out, channel = 0) {
    const f = this._index(t), i = Math.floor(f), k = f - i, d = this.dims, a = this.data;
    const o0 = i * d + channel, o1 = o0 + d;
    return out.set(a[o0] + (a[o1] - a[o0]) * k, a[o0 + 1] + (a[o1 + 1] - a[o0 + 1]) * k, a[o0 + 2] + (a[o1 + 2] - a[o0 + 2]) * k);
  }
}

/**
 * Bakes a scalar spring chasing `target(t)`; returns the table (`.sample(t)`).
 * @param {(t: number) => number} target
 * @param {{ tStart?: number, tEnd: number, rate?: number, frequency?: number, damping?: number, initial?: number, initialVelocity?: number }} opts
 */
export function bakeSpring(target, opts) {
  const { initial = null, initialVelocity = null, ...rest } = opts ?? {};
  return new BakedSpring((t, out) => { out[0] = target(t); }, {
    ...rest,
    dims: 1,
    initial: initial == null ? null : [initial],
    initialVelocity: initialVelocity == null ? null : [initialVelocity],
  });
}

/**
 * Bakes a 3D spring that chases an anchor (follow-through for a camera target, a lagging rig, a settling crane) and
 * returns it as a pure anchor `(t, out) => out`.
 * @param {((t: number, out: THREE.Vector3) => THREE.Vector3) | THREE.Vector3 | number[]} anchor
 * @param {{ tStart?: number, tEnd: number, rate?: number, frequency?: number, damping?: number }} opts
 */
export function springAnchor(anchor, opts) {
  const src = toAnchor(anchor);
  const tmp = new THREE.Vector3();
  const spring = new BakedSpring((t, out) => {
    src(t, tmp);
    out[0] = tmp.x; out[1] = tmp.y; out[2] = tmp.z;
  }, { ...opts, dims: 3 });
  const fn = (t, out) => spring.sampleVec3(t, out, 0);
  fn.spring = spring;
  return fn;
}

// ------------------------------------------------------------------------------------------------ pose / grade / lights

/** Camera pose: position, look target, vertical fov (degrees) and roll (radians). */
export class CameraPose {
  constructor() {
    this.position = new THREE.Vector3(0, 2, 8);
    this.target = new THREE.Vector3(0, 1, 0);
    this.fov = 40;
    this.roll = 0;
  }

  copy(p) {
    this.position.copy(p.position);
    this.target.copy(p.target);
    this.fov = p.fov;
    this.roll = p.roll;
    return this;
  }

  /** Sets this pose to `a + (b - a) * w` (position, target, fov and roll are interpolated independently). */
  lerpPoses(a, b, w) {
    this.position.lerpVectors(a.position, b.position, w);
    this.target.lerpVectors(a.target, b.target, w);
    this.fov = a.fov + (b.fov - a.fov) * w;
    this.roll = a.roll + (b.roll - a.roll) * w;
    return this;
  }

  /** Reads a camera's world position and view direction (target = position + forward * `lookDistance`). */
  fromCamera(camera, lookDistance = 10) {
    camera.getWorldPosition(this.position);
    camera.getWorldDirection(_v0);
    this.target.copy(this.position).addScaledVector(_v0, lookDistance);
    if (typeof camera.fov === "number") this.fov = camera.fov;
    this.roll = 0;
    return this;
  }

  /** Writes the pose into a `THREE.PerspectiveCamera` (position, look-at, roll, fov + projection when changed). */
  applyTo(camera) {
    camera.position.copy(this.position);
    camera.up.copy(UP);
    camera.lookAt(this.target);
    if (this.roll !== 0) camera.rotateZ(this.roll);
    if (typeof camera.fov === "number" && camera.fov !== this.fov) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
    return camera;
  }

  isFinite() {
    const p = this.position, q = this.target;
    return Number.isFinite(p.x + p.y + p.z + q.x + q.y + q.z + this.fov + this.roll);
  }
}

const GRADE_NUMBERS = [
  "exposure", "shake", "kick", "aberration", "ringStrength", "ringRadius", "ringWidth", "split", "speed", "speedMode", "seed",
  "negative", "duotone", "ink", "inkThreshold", "inkBurst", "flash", "fade",
];
const GRADE_COLORS = [
  "shadowTint", "highlightTint", "speedColor", "negativeDark", "negativeLight", "duotoneDark", "duotoneLight",
  "inkColor", "paperColor", "flashColor", "fadeColor",
];
const GRADE_VEC2 = ["ringCenter", "speedCenter", "speedDirection", "impactCenter"];

/**
 * Per-frame grade parameters (one cinematic look). Consumed by `CinematicGradePass.setGrade`; `shake` (0..1 trauma) is
 * applied to the camera pose by `CutsceneDirector`. Every field is neutral after `reset()`.
 */
export class CinematicGrade {
  constructor() {
    this.shadowTint = new THREE.Color();
    this.highlightTint = new THREE.Color();
    this.speedColor = new THREE.Color();
    this.negativeDark = new THREE.Color();
    this.negativeLight = new THREE.Color();
    this.duotoneDark = new THREE.Color();
    this.duotoneLight = new THREE.Color();
    this.inkColor = new THREE.Color();
    this.paperColor = new THREE.Color();
    this.flashColor = new THREE.Color();
    this.fadeColor = new THREE.Color();
    this.ringCenter = new THREE.Vector2();
    this.speedCenter = new THREE.Vector2();
    this.speedDirection = new THREE.Vector2();
    this.impactCenter = new THREE.Vector2();
    this.reset();
  }

  /** Restores the neutral grade (identity image, no shake). */
  reset() {
    this.exposure = 1;
    this.shake = 0;
    this.kick = 0;
    this.aberration = 0;
    this.ringStrength = 0;
    this.ringRadius = 0;
    this.ringWidth = 0.08;
    this.split = 0;
    this.speed = 0;
    this.speedMode = 0;
    this.seed = 0;
    this.negative = 0;
    this.duotone = 0;
    this.ink = 0;
    this.inkThreshold = 0.35;
    this.inkBurst = 1;
    this.flash = 0;
    this.fade = 0;
    this.shadowTint.setRGB(0.4, 0.46, 0.64);
    this.highlightTint.setRGB(0.62, 0.52, 0.38);
    this.speedColor.setRGB(1, 1, 1);
    this.negativeDark.setRGB(0.02, 0.02, 0.03);
    this.negativeLight.setRGB(0.95, 0.94, 0.9);
    this.duotoneDark.setRGB(0.02, 0.01, 0.03);
    this.duotoneLight.setRGB(0.85, 1, 0.27);
    this.inkColor.setRGB(0.03, 0.03, 0.04);
    this.paperColor.setRGB(0.96, 0.95, 0.9);
    this.flashColor.setRGB(1, 1, 1);
    this.fadeColor.setRGB(0, 0, 0);
    this.ringCenter.set(0.5, 0.5);
    this.speedCenter.set(0.5, 0.5);
    this.speedDirection.set(1, 0);
    this.impactCenter.set(0.5, 0.5);
    return this;
  }

  copy(g) {
    for (let i = 0; i < GRADE_NUMBERS.length; i++) this[GRADE_NUMBERS[i]] = g[GRADE_NUMBERS[i]];
    for (let i = 0; i < GRADE_COLORS.length; i++) this[GRADE_COLORS[i]].copy(g[GRADE_COLORS[i]]);
    for (let i = 0; i < GRADE_VEC2.length; i++) this[GRADE_VEC2[i]].copy(g[GRADE_VEC2[i]]);
    return this;
  }

  /** Sets every field to `a + (b - a) * w`. */
  lerpGrades(a, b, w) {
    for (let i = 0; i < GRADE_NUMBERS.length; i++) {
      const k = GRADE_NUMBERS[i];
      this[k] = a[k] + (b[k] - a[k]) * w;
    }
    for (let i = 0; i < GRADE_COLORS.length; i++) this[GRADE_COLORS[i]].lerpColors(a[GRADE_COLORS[i]], b[GRADE_COLORS[i]], w);
    for (let i = 0; i < GRADE_VEC2.length; i++) this[GRADE_VEC2[i]].lerpVectors(a[GRADE_VEC2[i]], b[GRADE_VEC2[i]], w);
    return this;
  }
}

class DirectionalLightParams {
  constructor() {
    this.direction = new THREE.Vector3(0, 1, 0);
    this.color = new THREE.Color(1, 1, 1);
    this.intensity = 0;
  }
}

class PointLightParams {
  constructor() {
    this.position = new THREE.Vector3();
    this.color = new THREE.Color(1, 1, 1);
    this.intensity = 0;
    this.distance = 0;
  }
}

const LIGHT_DIR_GROUPS = ["key", "rim", "fill"];

/**
 * Per-shot lighting (one-sweep colour script): `key` / `rim` / `fill` directional lights (`direction` points from the
 * subject toward the light), an `energy` point light and an `exposure` multiplier. Intensity 0 = "not lit by this shot".
 */
export class CinematicLights {
  constructor() {
    this.key = new DirectionalLightParams();
    this.rim = new DirectionalLightParams();
    this.fill = new DirectionalLightParams();
    this.energy = new PointLightParams();
    this.reset();
  }

  reset() {
    for (let i = 0; i < LIGHT_DIR_GROUPS.length; i++) {
      const l = this[LIGHT_DIR_GROUPS[i]];
      l.direction.set(0, 1, 0);
      l.color.setRGB(1, 1, 1);
      l.intensity = 0;
    }
    this.energy.position.set(0, 0, 0);
    this.energy.color.setRGB(1, 1, 1);
    this.energy.intensity = 0;
    this.energy.distance = 0;
    this.exposure = 1;
    return this;
  }

  copy(o) {
    for (let i = 0; i < LIGHT_DIR_GROUPS.length; i++) {
      const a = this[LIGHT_DIR_GROUPS[i]], b = o[LIGHT_DIR_GROUPS[i]];
      a.direction.copy(b.direction);
      a.color.copy(b.color);
      a.intensity = b.intensity;
    }
    this.energy.position.copy(o.energy.position);
    this.energy.color.copy(o.energy.color);
    this.energy.intensity = o.energy.intensity;
    this.energy.distance = o.energy.distance;
    this.exposure = o.exposure;
    return this;
  }

  lerpLights(a, b, w) {
    for (let i = 0; i < LIGHT_DIR_GROUPS.length; i++) {
      const g = LIGHT_DIR_GROUPS[i], o = this[g], la = a[g], lb = b[g];
      o.direction.lerpVectors(la.direction, lb.direction, w);
      if (o.direction.lengthSq() > 1e-12) o.direction.normalize();
      o.color.lerpColors(la.color, lb.color, w);
      o.intensity = la.intensity + (lb.intensity - la.intensity) * w;
    }
    this.energy.position.lerpVectors(a.energy.position, b.energy.position, w);
    this.energy.color.lerpColors(a.energy.color, b.energy.color, w);
    this.energy.intensity = a.energy.intensity + (b.energy.intensity - a.energy.intensity) * w;
    this.energy.distance = a.energy.distance + (b.energy.distance - a.energy.distance) * w;
    this.exposure = a.exposure + (b.exposure - a.exposure) * w;
    return this;
  }
}

/**
 * Writes `CinematicLights` into scene lights (any may be omitted). Directional lights are placed at
 * `focus + direction * distance` aiming at `focus`. Allocation-free.
 * @param {CinematicLights} lights
 * @param {{ key?: THREE.DirectionalLight, rim?: THREE.DirectionalLight, fill?: THREE.DirectionalLight, energy?: THREE.PointLight }} rig
 * @param {{ focus?: THREE.Vector3, distance?: number }} [opts]
 */
export function applyCinematicLights(lights, rig, { focus = null, distance = 30 } = {}) {
  for (let i = 0; i < LIGHT_DIR_GROUPS.length; i++) {
    const g = LIGHT_DIR_GROUPS[i], L = rig[g], p = lights[g];
    if (!L) continue;
    if (focus) L.position.copy(focus);
    else L.position.set(0, 0, 0);
    if (focus && L.target) L.target.position.copy(focus);
    L.position.addScaledVector(_v0.copy(p.direction).normalize(), distance);
    L.color.copy(p.color);
    L.intensity = p.intensity;
    L.target?.updateMatrixWorld?.();
  }
  const E = rig.energy;
  if (E) {
    E.position.copy(lights.energy.position);
    E.color.copy(lights.energy.color);
    E.intensity = lights.energy.intensity;
    E.distance = lights.energy.distance;
  }
}

function assignField(obj, key, value, label) {
  const cur = obj[key];
  if (cur === undefined) throw new Error(`CutsceneDirector: unknown ${label} field "${key}"`);
  if (typeof cur === "number") {
    if (typeof value !== "number") throw new Error(`CutsceneDirector: ${label}.${key} must be a number`);
    obj[key] = value;
  } else if (cur.isColor) {
    if (Array.isArray(value)) cur.setRGB(value[0], value[1], value[2]);
    else cur.set(value);
  } else if (cur.isVector2) {
    if (Array.isArray(value)) cur.set(value[0], value[1]);
    else cur.copy(value);
  } else if (cur.isVector3) {
    if (Array.isArray(value)) cur.set(value[0], value[1], value[2]);
    else cur.copy(value);
  } else throw new Error(`CutsceneDirector: ${label}.${key} is a group, give an object`);
}

function copyField(dst, src, key) {
  const v = src[key];
  if (typeof v === "number") dst[key] = v;
  else dst[key].copy(v);
}

/** Compiles a static partial grade (`{ exposure: 1.2, flashColor: "#fff" }`) or passes a function through. */
function compileGradeSpec(spec) {
  if (!spec) return null;
  if (typeof spec === "function") return spec;
  const tpl = new CinematicGrade();
  const keys = Object.keys(spec);
  for (const k of keys) assignField(tpl, k, spec[k], "grade");
  return (_s, out) => {
    for (let i = 0; i < keys.length; i++) copyField(out, tpl, keys[i]);
  };
}

/** Compiles a static partial lights object (`{ rim: { color: "#eeffb0", intensity: 0.8 }, exposure: 1.1 }`). */
function compileLightSpec(spec) {
  if (!spec) return null;
  if (typeof spec === "function") return spec;
  const tpl = new CinematicLights();
  const ops = [];
  for (const g of Object.keys(spec)) {
    if (g === "exposure") {
      assignField(tpl, g, spec[g], "lights");
      ops.push(null, g);
      continue;
    }
    const group = tpl[g];
    if (!group || typeof group !== "object" || group.isColor) throw new Error(`CutsceneDirector: unknown lights group "${g}"`);
    for (const k of Object.keys(spec[g])) {
      assignField(group, k, spec[g][k], `lights.${g}`);
      ops.push(g, k);
    }
  }
  return (_s, out) => {
    for (let i = 0; i < ops.length; i += 2) {
      const g = ops[i];
      if (g === null) copyField(out, tpl, ops[i + 1]);
      else copyField(out[g], tpl[g], ops[i + 1]);
    }
  };
}

function compilePoseSpec(spec, fallback) {
  const p = new CameraPose();
  if (fallback) p.copy(fallback);
  if (!spec) return p;
  if (spec.position) p.position.copy(toVector3(spec.position));
  if (spec.target) p.target.copy(toVector3(spec.target));
  if (typeof spec.fov === "number") p.fov = spec.fov;
  if (typeof spec.roll === "number") p.roll = spec.roll;
  return p;
}

// ------------------------------------------------------------------------------------------------ camera combinators

/**
 * Evaluation context handed to camera rigs and grade / light functions. `t` = film time, `lt` = seconds into the
 * shot (may exceed `dur` while the next shot blends in), `u = lt / dur` (unclamped), `frame` = `round(t * fps)`.
 */
export class ShotSample {
  constructor() {
    this.t = 0;
    this.lt = 0;
    this.dur = 1;
    this.u = 0;
    this.frame = 0;
    this.index = 0;
    this.id = "";
  }
}

/**
 * Dolly / truck between two anchors with an eased shot-local parameter; look target and fov ease alongside.
 * @param {{ from: any, to?: any, look?: any, lookTo?: any, fov?: number, fovTo?: number, roll?: number, rollTo?: number, ease?: string | ((u: number) => number) }} opts
 */
export function dolly({ from, to = from, look = [0, 0, 0], lookTo = look, fov = 40, fovTo = fov, roll = 0, rollTo = roll, ease = "smooth" } = {}) {
  const a = toAnchor(from), b = toAnchor(to), la = toAnchor(look), lb = toAnchor(lookTo), e = resolveEase(ease);
  const pa = new THREE.Vector3(), pb = new THREE.Vector3();
  return (s, out) => {
    const k = e(clamp01(s.u));
    a(s.t, pa); b(s.t, pb);
    out.position.lerpVectors(pa, pb, k);
    la(s.t, pa); lb(s.t, pb);
    out.target.lerpVectors(pa, pb, k);
    out.fov = fov + (fovTo - fov) * k;
    out.roll = roll + (rollTo - roll) * k;
  };
}

/**
 * Orbit around an anchor: yaw (radians, 0 = +Z side), radius and height ease over the shot.
 * @param {{ center?: any, radius?: number, radiusTo?: number, height?: number, heightTo?: number, yaw?: number, yawTo?: number, lookHeight?: number, fov?: number, fovTo?: number, ease?: string | ((u: number) => number) }} opts
 */
export function orbit({ center = [0, 0, 0], radius = 6, radiusTo = radius, height = 1.5, heightTo = height, yaw = 0, yawTo = yaw + 0.6, lookHeight = 1, fov = 40, fovTo = fov, ease = "linear" } = {}) {
  const c = toAnchor(center), e = resolveEase(ease), pc = new THREE.Vector3();
  return (s, out) => {
    const k = e(clamp01(s.u));
    c(s.t, pc);
    const a = yaw + (yawTo - yaw) * k, r = radius + (radiusTo - radius) * k, h = height + (heightTo - height) * k;
    out.position.set(pc.x + Math.sin(a) * r, pc.y + h, pc.z + Math.cos(a) * r);
    out.target.set(pc.x, pc.y + lookHeight, pc.z);
    out.fov = fov + (fovTo - fov) * k;
    out.roll = 0;
  };
}

/**
 * Chase camera: a fixed offset from an anchor, optionally rotated by `heading(t)` (yaw, radians) so the offset stays
 * behind the subject. Looks at `look` or `anchor + lookOffset`. Wrap the anchor with `springAnchor` for lag.
 * @param {{ anchor: any, offset?: number[], lookOffset?: number[], look?: any, heading?: ((t: number) => number) | null, fov?: number }} opts
 */
export function follow({ anchor, offset = [0, 2, -6], lookOffset = [0, 1, 0], look = null, heading = null, fov = 45 } = {}) {
  const src = toAnchor(anchor), lk = look ? toAnchor(look) : null;
  const off = toVector3(offset), lo = toVector3(lookOffset), p = new THREE.Vector3();
  return (s, out) => {
    src(s.t, p);
    if (heading) {
      const yw = heading(s.t), cs = Math.cos(yw), sn = Math.sin(yw);
      out.position.set(p.x + off.x * cs + off.z * sn, p.y + off.y, p.z - off.x * sn + off.z * cs);
    } else out.position.copy(p).add(off);
    if (lk) lk(s.t, out.target);
    else out.target.copy(p).add(lo);
    out.fov = fov;
    out.roll = 0;
  };
}

/**
 * Rides a moving local frame (a vehicle, a dragon's back, a boss's shoulder): camera and look positions are authored
 * in the frame's local space and eased over the shot, then transformed by `frame(t, outMatrix)` (local → world).
 * @param {{ frame: (t: number, out: THREE.Matrix4) => THREE.Matrix4, from: number[], to?: number[], look: number[], lookTo?: number[], fov?: number, fovTo?: number, ease?: string | ((u: number) => number) }} opts
 */
export function ride({ frame, from, to = from, look, lookTo = look, fov = 36, fovTo = fov, ease = "smooth" } = {}) {
  if (typeof frame !== "function") throw new Error("ride: frame(t, outMatrix4) is required");
  const p0 = toVector3(from), p1 = toVector3(to), l0 = toVector3(look), l1 = toVector3(lookTo), e = resolveEase(ease);
  const m = new THREE.Matrix4();
  return (s, out) => {
    const k = e(clamp01(s.u));
    frame(s.t, m);
    out.position.lerpVectors(p0, p1, k).applyMatrix4(m);
    out.target.lerpVectors(l0, l1, k).applyMatrix4(m);
    out.fov = fov + (fovTo - fov) * k;
    out.roll = 0;
  };
}

/**
 * Close-up in a head's own coordinate frame: `offset` / `look` are head-local and the camera is kept at least
 * `minDistance` from the look point (never inside the skull).
 * @param {{ frame: (t: number, out: THREE.Matrix4) => THREE.Matrix4, offset?: number[], offsetTo?: number[], look?: number[], fov?: number, fovTo?: number, minDistance?: number, ease?: string | ((u: number) => number) }} opts
 */
export function closeUp({ frame, offset = [0, 0.05, 0.65], offsetTo = offset, look = [0, 0, 0], fov = 24, fovTo = fov, minDistance = 0.25, ease = "smooth" } = {}) {
  if (typeof frame !== "function") throw new Error("closeUp: frame(t, outMatrix4) is required");
  const o0 = toVector3(offset), o1 = toVector3(offsetTo), lp = toVector3(look), e = resolveEase(ease);
  const m = new THREE.Matrix4(), loc = new THREE.Vector3();
  return (s, out) => {
    const k = e(clamp01(s.u));
    frame(s.t, m);
    loc.lerpVectors(o0, o1, k).sub(lp);
    const d = loc.length();
    if (d < minDistance) {
      if (d > 1e-9) loc.multiplyScalar(minDistance / d);
      else loc.set(0, 0, minDistance);
    }
    out.position.copy(loc).add(lp).applyMatrix4(m);
    out.target.copy(lp).applyMatrix4(m);
    out.fov = fov + (fovTo - fov) * k;
    out.roll = 0;
  };
}

/**
 * Crane move through keyed marks with monotone cubic interpolation per axis (no overshoot past a mark, no dead stop
 * between marks). `keys` rows are `[time, x, y, z]` or `[time, x, y, z, fov]` in shot-local seconds (`clock: "film"`
 * for film time). Look target: an anchor (`look`) or keyed `lookKeys` rows `[time, x, y, z]`.
 * @param {{ keys: number[][], look?: any, lookKeys?: number[][] | null, fov?: number, clock?: "shot" | "film" }} opts
 */
export function crane({ keys, look = [0, 0, 0], lookKeys = null, fov = 40, clock = "shot" } = {}) {
  const track = new MonotoneTrack(keys);
  if (track.channels < 3) throw new Error("crane: key rows need [time, x, y, z(, fov)]");
  const lookTrack = lookKeys ? new MonotoneTrack(lookKeys) : null, lk = lookTrack ? null : toAnchor(look);
  const film = clock === "film";
  const fn = (s, out) => {
    const tt = film ? s.t : s.lt;
    track.sampleVec3(tt, out.position, 0);
    if (lookTrack) lookTrack.sampleVec3(tt, out.target, 0);
    else lk(s.t, out.target);
    out.fov = track.channels >= 4 ? track.sample(tt, 3) : fov;
    out.roll = 0;
  };
  fn.track = track;
  return fn;
}

/**
 * Weighted look: replaces a rig's target with a keyed blend of several anchors (weights interpolated monotonically,
 * clamped ≥ 0 and normalised), smoothed over time with a symmetric raised-cosine window of `±smoothing` seconds
 * (`taps` samples per side) so the frame leads and trails instead of twitching, then turns the lens off the target by a
 * keyed composition offset (`aim` rows `[time, yawDeg, pitchDeg]`; +yaw turns the lens right, +pitch up).
 * Key times are shot-local unless `clock: "film"`.
 * @param {(s: ShotSample, out: CameraPose) => void} rig
 * @param {{ anchors: any[], weights: number[][], smoothing?: number, taps?: number, aim?: number[][] | null, clock?: "shot" | "film" }} opts
 */
export function weightedLook(rig, { anchors, weights, smoothing = 0, taps = 2, aim = null, clock = "shot" } = {}) {
  const src = anchors.map(toAnchor), n = src.length;
  const wt = new MonotoneTrack(weights);
  if (wt.channels !== n) throw new Error(`weightedLook: weight rows need ${n} weights`);
  const aimTrack = aim ? new MonotoneTrack(aim) : null;
  const film = clock === "film";
  const nTaps = smoothing > 0 ? Math.max(1, taps | 0) : 0;
  const kernel = new Float64Array(2 * nTaps + 1);
  let ksum = 0;
  for (let k = -nTaps; k <= nTaps; k++) {
    const w = 1 + Math.cos((Math.PI * k) / (nTaps + 1));
    kernel[k + nTaps] = w;
    ksum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= ksum;
  const acc = new THREE.Vector3(), blend = new THREE.Vector3(), p = new THREE.Vector3();
  // returns false when every weight is zero (keep the rig's own target)
  const blendAt = (tFilm, tKey, out) => {
    let sum = 0;
    out.set(0, 0, 0);
    for (let i = 0; i < n; i++) {
      const w = Math.max(0, wt.sample(tKey, i));
      if (w <= 0) continue;
      src[i](tFilm, p);
      out.addScaledVector(p, w);
      sum += w;
    }
    if (sum <= 1e-12) return false;
    out.multiplyScalar(1 / sum);
    return true;
  };
  return (s, out) => {
    rig(s, out);
    const tKey = film ? s.t : s.lt;
    if (nTaps === 0) {
      if (blendAt(s.t, tKey, blend)) out.target.copy(blend);
    } else {
      acc.set(0, 0, 0);
      let used = 0;
      for (let k = -nTaps; k <= nTaps; k++) {
        const dt = (k * smoothing) / nTaps;
        if (blendAt(s.t + dt, tKey + dt, blend)) {
          acc.addScaledVector(blend, kernel[k + nTaps]);
          used += kernel[k + nTaps];
        }
      }
      if (used > 1e-12) out.target.copy(acc).multiplyScalar(1 / used);
    }
    if (aimTrack) {
      const yaw = aimTrack.sample(tKey, 0) * DEG, pitch = aimTrack.sample(tKey, 1) * DEG;
      if (yaw !== 0 || pitch !== 0) {
        const dx = out.target.x - out.position.x, dy = out.target.y - out.position.y, dz = out.target.z - out.position.z;
        const dh = Math.hypot(dx, dz), d = Math.hypot(dh, dy);
        if (d > 1e-9) {
          const az = Math.atan2(dx, dz) - yaw, el = Math.atan2(dy, dh) + pitch, ce = Math.cos(el);
          out.target.set(out.position.x + d * ce * Math.sin(az), out.position.y + d * Math.sin(el), out.position.z + d * ce * Math.cos(az));
        }
      }
    }
  };
}

// ------------------------------------------------------------------------------------------------ director

/** One evaluated cutscene frame (pose, grade, lights and where in the shot table it falls). */
export class CutsceneFrame {
  constructor() {
    this.t = 0;
    this.frame = 0;
    this.shotIndex = 0;
    this.shotId = "";
    this.lt = 0;
    /** Shot-change blend weight toward the current shot (1 outside a blend). */
    this.blend = 1;
    this.pose = new CameraPose();
    this.grade = new CinematicGrade();
    this.lights = new CinematicLights();
  }
}

const IMPACT_KINDS = { negative: "negative", duotone: "duotone", ink: "ink", flash: "flash" };

function normaliseCues(cues) {
  if (!cues) return [];
  const list = Array.isArray(cues)
    ? cues.map((c, i) => ({ ...c, id: c.id ?? `cue${i}`, t: +c.t }))
    : Object.keys(cues).map((id) => ({ id, t: +cues[id] }));
  for (const c of list) if (!Number.isFinite(c.t)) throw new Error(`CutsceneDirector: cue "${c.id}" has no time`);
  return list.map((c, i) => ({ c, i })).sort((a, b) => a.c.t - b.c.t || a.i - b.i).map((e) => e.c);
}

/**
 * Plays a shot table. `evaluate(t, out)` is a pure function of `t` (given pure anchors / rigs), so sequential playback,
 * scrubbing and reverse playback all produce the same pose at the same `t`. The stateful playhead (`begin` / `update` /
 * `seek` / `end` / `apply`) adds cue dispatch and the gameplay-camera hand-off on top.
 *
 * Shots: `{ id, start?, end?, duration?, camera, grade?, lights?, blendIn?, blendEase?, fallback? }` — omitted `start`
 * continues from the previous shot; `blendIn` > 0 blends from the previous shot (0 = hard cut).
 * Cues: `[{ id, t, ...data }]` or a `{ name: t }` map; `onCue(cue, direction, director)` fires once per crossing
 * (`direction` +1 forward, -1 backward).
 * Impacts (frame-quantised, override the shot grade): `[{ t, kind: "negative"|"duotone"|"ink"|"flash", frames?: [first, last] | n, amount?, center? }]`.
 * Pulses (additive beat envelopes onto grade numbers): `[{ t, field, amount, attack?, decay? }]`.
 * Rings (shock-wave refraction): `[{ t, center?, speed?, duration?, strength?, width? }]`.
 */
export class CutsceneDirector {
  /**
   * @param {object} opts
   * @param {object[]} opts.shots
   * @param {object[] | Record<string, number>} [opts.cues]
   * @param {object[]} [opts.impacts]
   * @param {object[]} [opts.pulses]
   * @param {object[]} [opts.rings]
   * @param {number} [opts.fps] frame rate for `frame` numbers and impact frames (default 24)
   * @param {object} [opts.fallback] placeholder pose `{ position, target, fov }` used when a rig throws
   * @param {{ position?: number, angle?: number, frequency?: number, seed?: number }} [opts.shake]
   * @param {number} [opts.enterBlend] seconds of film time blending from the gameplay camera (default 0.6)
   * @param {number} [opts.exitBlend] seconds of real time blending back to the gameplay camera (default 0.6)
   * @param {boolean} [opts.autoExit] start the exit blend when playback reaches the end (default true)
   * @param {number} [opts.lookDistance] gameplay-camera look distance used for blending (default 10)
   * @param {import("../core/TimeScaleStack.js").TimeScaleStack | null} [opts.timeScale]
   * @param {string | null} [opts.timeScaleChannel]
   * @param {((cue: object, direction: number, director: CutsceneDirector) => void) | null} [opts.onCue]
   * @param {((director: CutsceneDirector) => void) | null} [opts.onEnd]
   */
  constructor({
    shots, cues = null, impacts = [], pulses = [], rings = [], fps = 24, fallback = null,
    shake = {}, enterBlend = 0.6, exitBlend = 0.6, autoExit = true, lookDistance = 10,
    timeScale = null, timeScaleChannel = null, onCue = null, onEnd = null,
  } = {}) {
    if (!shots?.length) throw new Error("CutsceneDirector: at least one shot is required");
    this.fps = fps;
    this.fallbackPose = compilePoseSpec(fallback, null);
    this.shots = [];
    let cursor = 0;
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      const start = s.start ?? cursor;
      const end = s.end ?? start + (s.duration ?? 0);
      if (!(end > start)) throw new Error(`CutsceneDirector: shot "${s.id ?? i}" needs end > start`);
      if (i > 0 && start < this.shots[i - 1].start) throw new Error(`CutsceneDirector: shot "${s.id ?? i}" starts before the previous shot`);
      if (typeof s.camera !== "function") throw new Error(`CutsceneDirector: shot "${s.id ?? i}" needs a camera rig`);
      this.shots.push({
        id: String(s.id ?? `s${i + 1}`),
        index: i,
        start, end,
        dur: end - start,
        camera: s.camera,
        grade: compileGradeSpec(s.grade),
        lights: compileLightSpec(s.lights),
        blendIn: i > 0 ? Math.max(0, s.blendIn ?? 0) : 0,
        blendEase: resolveEase(s.blendEase ?? "smooth"),
        fallback: compilePoseSpec(s.fallback, this.fallbackPose),
        dirCamera: null,
        dirGrade: null,
        dirLights: null,
        data: s.data ?? null,
      });
      cursor = end;
    }
    this.duration = this.shots[this.shots.length - 1].end;
    this.cues = normaliseCues(cues);
    this.impacts = impacts.map((im) => {
      const field = IMPACT_KINDS[im.kind ?? "negative"];
      if (!field) throw new Error(`CutsceneDirector: unknown impact kind "${im.kind}"`);
      const fr = Array.isArray(im.frames) ? im.frames : [0, (im.frames ?? 2) - 1];
      return { frame0: Math.round(im.t * fps), first: fr[0], last: fr[1], field, amount: im.amount ?? 1, center: im.center ? toVector3([im.center[0], im.center[1], 0]) : null };
    });
    this.pulses = pulses.map((p) => {
      if (!GRADE_NUMBERS.includes(p.field)) throw new Error(`CutsceneDirector: pulse field "${p.field}" is not a numeric grade field`);
      return { t: p.t, field: p.field, amount: p.amount ?? 1, attack: p.attack ?? 0, decay: p.decay ?? 6 };
    });
    this.rings = rings.map((r) => ({
      t: r.t, cx: r.center?.[0] ?? 0.5, cy: r.center?.[1] ?? 0.5, speed: r.speed ?? 1.2, duration: r.duration ?? 0.6,
      strength: r.strength ?? 0.03, width: r.width ?? 0.08,
    })).sort((a, b) => a.t - b.t);

    this.shakePosition = shake.position ?? 0.25;
    this.shakeAngle = shake.angle ?? 0.03;
    this.shakeFrequency = shake.frequency ?? 9;
    const rng = createSeededRng(shake.seed ?? 7);
    this._shakeWave = new Float64Array(5 * 3 * 2);
    for (let i = 0; i < 15; i++) {
      this._shakeWave[i * 2] = 0.55 + rng() * 0.9 * (1 + (i % 3));
      this._shakeWave[i * 2 + 1] = rng() * TAU;
    }

    this.enterBlend = enterBlend;
    this.exitBlend = exitBlend;
    this.autoExit = autoExit;
    this.lookDistance = lookDistance;
    this.timeScale = timeScale;
    this.timeScaleChannel = timeScaleChannel;
    this.onCue = onCue;
    this.onEnd = onEnd;
    /** Errors raised by rigs / grade / light functions (logged once each; the frame falls back). */
    this.errors = [];
    this._seen = new Set();

    this.time = 0;
    this.speed = 1;
    /** @type {"idle" | "playing" | "exiting"} */
    this.state = "idle";
    /** Gameplay → cutscene hand-off weight applied by `apply` (0 = gameplay camera, 1 = cutscene camera). */
    this.handoff = 0;
    this.frame = new CutsceneFrame();
    this._cueCursor = 0;
    this._startTime = 0;
    this._exitAge = 0;
    this._exitFrom = 1;
    this._restore = false;
    this._gameplayFov = null;
    this._sampleA = new ShotSample();
    this._sampleB = new ShotSample();
    this._pose = new CameraPose();
    this._grade = new CinematicGrade();
    this._lights = new CinematicLights();
    this._gp = new CameraPose();
    this._out = new CameraPose();
  }

  /**
   * Registers a direction module (run after the shot table, so it wins): `{ cameras?, grades?, lights? }` keyed by shot
   * id. Cameras replace the table rig; grades / lights are layered on top of the table's. Unknown ids throw.
   */
  registerDirection({ cameras = null, grades = null, lights = null } = {}) {
    const byId = (id) => {
      const s = this.shots.find((x) => x.id === id);
      if (!s) throw new Error(`CutsceneDirector.registerDirection: unknown shot "${id}"`);
      return s;
    };
    if (cameras) for (const id of Object.keys(cameras)) byId(id).dirCamera = cameras[id];
    if (grades) for (const id of Object.keys(grades)) byId(id).dirGrade = compileGradeSpec(grades[id]);
    if (lights) for (const id of Object.keys(lights)) byId(id).dirLights = compileLightSpec(lights[id]);
    return this;
  }

  /** Index of the shot playing at film time `t` (the last shot whose start ≤ t). */
  shotIndexAt(t) {
    const s = this.shots;
    let lo = 0, hi = s.length - 1;
    if (t >= s[hi].start) return hi;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (s[mid].start <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** Film time of a cue by id (undefined when missing). */
  cueTime(id) {
    for (let i = 0; i < this.cues.length; i++) if (this.cues[i].id === id) return this.cues[i].t;
    return undefined;
  }

  /** A fresh output frame for `evaluate`. */
  createFrame() {
    return new CutsceneFrame();
  }

  _report(tag, shot, e) {
    const key = `${tag} ${shot.id}: ${e?.message ?? e}`;
    if (this._seen.has(key)) return;
    this._seen.add(key);
    this.errors.push(key);
    console.error(`[CutsceneDirector] ${key}`, e);
  }

  _fill(sample, shot, t) {
    sample.t = t;
    sample.lt = t - shot.start;
    sample.dur = shot.dur;
    sample.u = sample.lt / shot.dur;
    sample.frame = Math.round(t * this.fps);
    sample.index = shot.index;
    sample.id = shot.id;
    return sample;
  }

  _evalShot(shot, s, pose, grade, lights) {
    const cam = shot.dirCamera ?? shot.camera;
    pose.copy(shot.fallback);
    try {
      cam(s, pose);
      if (!pose.isFinite()) throw new Error("camera rig produced a non-finite pose");
    } catch (e) {
      this._report("camera", shot, e);
      pose.copy(shot.fallback);
    }
    grade.reset();
    lights.reset();
    if (shot.grade) try { shot.grade(s, grade); } catch (e) { this._report("grade", shot, e); }
    if (shot.dirGrade) try { shot.dirGrade(s, grade); } catch (e) { this._report("grade", shot, e); }
    if (shot.lights) try { shot.lights(s, lights); } catch (e) { this._report("lights", shot, e); }
    if (shot.dirLights) try { shot.dirLights(s, lights); } catch (e) { this._report("lights", shot, e); }
  }

  _shakeNoise(t, ch) {
    const w = this._shakeWave, f = t * this.shakeFrequency * TAU;
    let v = 0;
    for (let o = 0; o < 3; o++) {
      const i = (ch * 3 + o) * 2;
      v += Math.sin(f * w[i] + w[i + 1]) / (o + 1);
    }
    return v / 1.8333333333333333;
  }

  _applyEvents(t, frame, g) {
    for (let i = 0; i < this.pulses.length; i++) {
      const p = this.pulses[i];
      const e = pulseEnvelope(t, p.t, p.attack, p.decay);
      if (e > 0) g[p.field] += p.amount * e;
    }
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i], age = t - r.t;
      if (age < 0) break;
      if (age >= r.duration) continue;
      const fade = 1 - age / r.duration;
      g.ringCenter.set(r.cx, r.cy);
      g.ringRadius = r.speed * age;
      g.ringWidth = r.width;
      g.ringStrength = r.strength * fade * fade;
    }
    for (let i = 0; i < this.impacts.length; i++) {
      const im = this.impacts[i], a = frame - im.frame0;
      if (a < im.first || a > im.last) continue;
      g[im.field] = im.amount;
      if (im.center) g.impactCenter.set(im.center.x, im.center.y);
    }
  }

  _applyShake(t, pose, trauma) {
    if (!(trauma > 0)) return;
    const a = trauma * trauma;
    const fwd = _v0.subVectors(pose.target, pose.position);
    const dist = fwd.length();
    if (dist < 1e-9) return;
    fwd.multiplyScalar(1 / dist);
    const right = _v1.crossVectors(fwd, UP);
    if (right.lengthSq() < 1e-12) right.set(1, 0, 0);
    else right.normalize();
    const up = _v2.crossVectors(right, fwd);
    const ox = this._shakeNoise(t, 0) * a * this.shakePosition, oy = this._shakeNoise(t, 1) * a * this.shakePosition;
    const ax = this._shakeNoise(t, 2) * a * this.shakeAngle * dist, ay = this._shakeNoise(t, 3) * a * this.shakeAngle * dist;
    pose.position.addScaledVector(right, ox).addScaledVector(up, oy);
    pose.target.addScaledVector(right, ox + ax).addScaledVector(up, oy + ay);
    pose.roll += this._shakeNoise(t, 4) * a * this.shakeAngle;
  }

  /**
   * Pure evaluation of film time `t` (clamped to [0, duration]) into `out`: shot pose (blended across `blendIn`),
   * grade (+ pulses, rings, impact frames) and lights, with grade `shake` applied to the pose. Allocation-free.
   * @param {number} t
   * @param {CutsceneFrame} [out]
   * @returns {CutsceneFrame}
   */
  evaluate(t, out = this.frame) {
    const tc = t < 0 ? 0 : t > this.duration ? this.duration : t;
    const i = this.shotIndexAt(tc), shot = this.shots[i];
    const frameNo = Math.round(tc * this.fps);
    const sA = this._fill(this._sampleA, shot, tc);
    this._evalShot(shot, sA, out.pose, out.grade, out.lights);
    let w = 1;
    if (shot.blendIn > 0 && tc < shot.start + shot.blendIn) {
      w = shot.blendEase((tc - shot.start) / shot.blendIn);
      if (w < 1) {
        const prev = this.shots[i - 1];
        this._evalShot(prev, this._fill(this._sampleB, prev, tc), this._pose, this._grade, this._lights);
        out.pose.lerpPoses(this._pose, out.pose, w);
        out.grade.lerpGrades(this._grade, out.grade, w);
        out.lights.lerpLights(this._lights, out.lights, w);
      }
    }
    this._applyEvents(tc, frameNo, out.grade);
    this._applyShake(tc, out.pose, out.grade.shake);
    out.t = tc;
    out.frame = frameNo;
    out.shotIndex = i;
    out.shotId = shot.id;
    out.lt = tc - shot.start;
    out.blend = w;
    return out;
  }

  _countBefore(t) {
    let n = 0;
    while (n < this.cues.length && this.cues[n].t < t) n++;
    return n;
  }

  _countAtOrBefore(t) {
    let n = 0;
    while (n < this.cues.length && this.cues[n].t <= t) n++;
    return n;
  }

  /** Moves the playhead, firing every cue in the crossed interval exactly once (forward: (from, to]; backward: (to, from]). */
  _moveTo(t, fire) {
    const next = t < 0 ? 0 : t > this.duration ? this.duration : t;
    if (!fire) this._cueCursor = this._countAtOrBefore(next);
    else {
      const cues = this.cues;
      while (this._cueCursor < cues.length && cues[this._cueCursor].t <= next) {
        const c = cues[this._cueCursor++];
        this.onCue?.(c, 1, this);
      }
      while (this._cueCursor > 0 && cues[this._cueCursor - 1].t > next) {
        const c = cues[--this._cueCursor];
        this.onCue?.(c, -1, this);
      }
    }
    this.time = next;
    this.evaluate(next, this.frame);
  }

  _updateEnterHandoff() {
    this.handoff = this.enterBlend > 0 ? smooth01((this.time - this._startTime) / this.enterBlend) : 1;
  }

  /**
   * Starts playback at `at` (cues exactly at `at` fire on the first `update`). Pass the gameplay `camera` to capture
   * its fov for the exit blend (otherwise it is captured by the first `apply`).
   * @param {{ at?: number, camera?: THREE.PerspectiveCamera | null, enterBlend?: number, exitBlend?: number }} [opts]
   */
  begin({ at = 0, camera = null, enterBlend = this.enterBlend, exitBlend = this.exitBlend } = {}) {
    this.enterBlend = enterBlend;
    this.exitBlend = exitBlend;
    this.state = "playing";
    this._restore = false;
    this._exitAge = 0;
    this._gameplayFov = typeof camera?.fov === "number" ? camera.fov : null;
    this.time = at < 0 ? 0 : at > this.duration ? this.duration : at;
    this._startTime = this.time;
    this._cueCursor = this._countBefore(this.time);
    this.evaluate(this.time, this.frame);
    this._updateEnterHandoff();
    return this;
  }

  /**
   * Advances the playhead by `rawDt * globalScale * speed * channel(timeScaleChannel)` and fires crossed cues. Pass
   * `timeScaleStack.evaluateGlobal(rawDt)` as `globalScale` (do not evaluate the stack twice per frame). While exiting,
   * advances the exit blend in real time. Returns the current frame.
   * @param {number} rawDt
   * @param {number} [globalScale]
   * @returns {CutsceneFrame}
   */
  update(rawDt, globalScale = 1) {
    if (this.state === "playing") {
      const ch = this.timeScale && this.timeScaleChannel ? this.timeScale.channel(this.timeScaleChannel) : 1;
      this._moveTo(this.time + rawDt * globalScale * this.speed * ch, true);
      this._updateEnterHandoff();
      if (this.autoExit && this.speed > 0 && this.time >= this.duration) this.end();
    } else if (this.state === "exiting") {
      this._exitAge += rawDt;
      const k = this.exitBlend > 0 ? smooth01(this._exitAge / this.exitBlend) : 1;
      this.handoff = this._exitFrom * (1 - k);
      if (k >= 1) {
        this.state = "idle";
        this.handoff = 0;
        this._restore = true;
        this.onEnd?.(this);
      }
    }
    return this.frame;
  }

  /** Jumps to film time `t`; crossed cues fire once each unless `fireCues` is false. */
  seek(t, { fireCues = true } = {}) {
    this._moveTo(t, fireCues);
    if (this.state === "playing") this._updateEnterHandoff();
    return this.frame;
  }

  /** Jumps to frame `n` (`n / fps`). */
  seekFrame(n, opts) {
    return this.seek(n / this.fps, opts);
  }

  /** Steps `n` frames from the current frame (negative = back). */
  stepFrames(n, opts) {
    return this.seekFrame(Math.round(this.time * this.fps) + n, opts);
  }

  /**
   * Shot navigation (workbench up / down): `+1` jumps to the next shot's start; `-1` jumps to the current shot's start,
   * or the previous shot's start when already there.
   */
  jumpShot(delta, opts) {
    const i = this.shotIndexAt(this.time), s = this.shots;
    let j = i + delta;
    if (delta < 0 && this.time > s[i].start + 1e-6) j = i + delta + 1;
    j = j < 0 ? 0 : j >= s.length ? s.length - 1 : j;
    return this.seek(s[j].start, opts);
  }

  /** Starts the exit blend back to the gameplay camera (real time `exitBlend` seconds; immediate when 0). */
  end(exitBlend = this.exitBlend) {
    if (this.state === "idle") return this;
    this.exitBlend = exitBlend;
    this._exitFrom = this.handoff;
    this._exitAge = 0;
    if (exitBlend > 0) this.state = "exiting";
    else {
      this.state = "idle";
      this.handoff = 0;
      this._restore = true;
      this.onEnd?.(this);
    }
    return this;
  }

  /**
   * Writes the hand-off pose into `camera`: the gameplay pose is read from the camera itself (call after the gameplay
   * controller, e.g. `OrbitCamera.update`, has written it this frame) and blended with the cutscene pose by
   * `handoff`. Returns false when idle (after restoring the gameplay fov once).
   * @param {THREE.PerspectiveCamera} camera
   */
  apply(camera) {
    if (this.state === "idle") {
      if (this._restore) {
        this._restore = false;
        if (this._gameplayFov != null && camera.fov !== this._gameplayFov) {
          camera.fov = this._gameplayFov;
          camera.updateProjectionMatrix();
        }
      }
      return false;
    }
    if (this._gameplayFov == null) this._gameplayFov = camera.fov;
    const gp = this._gp.fromCamera(camera, this.lookDistance);
    gp.fov = this._gameplayFov;
    this._out.lerpPoses(gp, this.frame.pose, this.handoff).applyTo(camera);
    return true;
  }
}
