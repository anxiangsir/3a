// First-person shooter feel: spread/bloom/recoil state, a camera + view-model offset rig, touch aim assist,
// and melee attack magnetism. Pure math, no three.js objects; every hot path writes into caller-owned or
// preallocated out objects. Deterministic (caller-supplied RNG / seeded noise) and frame-rate independent
// (exact exponential damping, linear decays, dt-integrated phases, rate-limited steps).
// Portions ported from wquguru/fable52-fps-repro demos/04-fps/index.html — MIT, Copyright (c) 2026 wquguru
// Technique inspired by op7418/guizang-game-skill (idea only; independent implementation)
// Technique inspired by Raynos/showcase-zone-clean-room (idea only; independent implementation)
import { createSeededRng } from "./InstancedScatter.js";
import { TAU, DEG } from "./math.js";

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Exact exponential approach of `a` toward `b` at `rate` 1/s; splitting dt gives the same result. */
function damp(a, b, rate, dt) {
  return b + (a - b) * Math.exp(-rate * dt);
}

function adsTarget(v) {
  if (v === true) return 1;
  if (!v) return 0;
  return clamp(+v, 0, 1);
}

const WEAPON_DEFAULTS = Object.freeze({
  hipSpread: 0.011,
  adsSpread: 0.0015,
  hipBloomSpread: 0.03,
  adsBloomSpread: 0.01,
  bloomPerShot: 0.13,
  bloomMax: 1,
  // The demo used 1.8/s, which out-recovers 0.13/shot at 11.5 rps (no full-auto bloom); 0.75 nets +0.065/shot.
  bloomRecovery: 0.75,
  movePenalty: 0.006,
  moveThreshold: 1.5,
  airPenalty: 0.03,
  adsRate: 16,
  recoilPitch: 0.0135,
  recoilClimb: 0.0035,
  recoilYaw: 0.006,
  adsRecoilReduction: 0.45,
  kickBack: 0.05,
  kickRoll: 0.075,
  traumaPerShot: 0.09,
  recoilReturn: 9,
  kickBackReturn: 16,
  kickRollReturn: 13,
  traumaDecay: 2.2,
  fireInterval: 1 / 11.5,
});

/**
 * Hitscan weapon feel state: spread cone (hip/ADS blend + bloom + move/air penalties), recoil impulses and trauma.
 *
 * Usage per frame: `feel.update(dt, { moveSpeed, airborne, ads })`, then
 * `while (triggerHeld && feel.canFire()) { const shot = feel.fire(rng); view.pitch += shot.climb; ... }`.
 * Bloom recovers linearly at `bloomRecovery` per second, so spread returns to base after `bloom / bloomRecovery` s.
 */
export class WeaponFeel {
  /** @param {Partial<typeof WEAPON_DEFAULTS>} [opts] */
  constructor(opts = {}) {
    /** Tunables (see WEAPON_DEFAULTS for names). */
    this.opts = { ...WEAPON_DEFAULTS, ...opts };
    /** Preallocated default shot result. */
    this.shot = { x: 0, y: 0, spread: 0, climb: 0 };
    this.reset();
  }

  /** Clears all transient state. */
  reset() {
    /** Accumulated bloom in [0, bloomMax]. */
    this.bloom = 0;
    /** Smoothed aim-down-sights blend in [0, 1]. */
    this.ads = 0;
    this.moveSpeed = 0;
    this.airborne = false;
    /** Damped camera recoil offsets (radians, pitch up positive / yaw right positive). */
    this.pitchKick = 0;
    this.yawKick = 0;
    /** Damped view-model kick: backwards translation (m) and muzzle-up rotation (rad). */
    this.gunKickBack = 0;
    this.gunKickRoll = 0;
    /** Camera shake trauma in [0, 1]; shake amplitude scales with trauma². */
    this.trauma = 0;
    /** Seconds until the next shot is allowed (may dip below 0 by at most one frame to carry cadence). */
    this.cooldown = 0;
    this.shots = 0;
  }

  /** Current spread half-angle in radians. */
  spread() {
    const o = this.opts, a = this.ads;
    let s = lerp(o.hipSpread, o.adsSpread, a) + this.bloom * lerp(o.hipBloomSpread, o.adsBloomSpread, a);
    if (this.moveSpeed > o.moveThreshold) s += o.movePenalty;
    if (this.airborne) s += o.airPenalty;
    return s;
  }

  /** True when the fire-rate cooldown has elapsed. */
  canFire() {
    return this.cooldown <= 0;
  }

  /**
   * Fires one round: samples a direction uniformly inside the current spread disc, then adds bloom, recoil and trauma.
   * Consumes exactly three `rng()` draws.
   * @param {() => number} rng uniform [0, 1) generator (use createSeededRng for determinism)
   * @param {{ x: number, y: number, spread: number, climb: number }} [out]
   * @returns {{ x: number, y: number, spread: number, climb: number }} `x`/`y`: angular offsets (rad) along the
   *   camera right/up axes; `spread`: cone used; `climb`: permanent pitch (rad) the caller adds to its view pitch.
   */
  fire(rng, out = this.shot) {
    const o = this.opts;
    const spread = this.spread();
    const ang = rng() * TAU;
    const r = Math.sqrt(rng()) * spread;
    out.x = Math.cos(ang) * r;
    out.y = Math.sin(ang) * r;
    out.spread = spread;
    this.bloom = Math.min(o.bloomMax, this.bloom + o.bloomPerShot);
    const k = 1 - this.ads * o.adsRecoilReduction;
    this.pitchKick += o.recoilPitch * k;
    out.climb = o.recoilClimb * k;
    this.yawKick += (rng() * 2 - 1) * o.recoilYaw * k;
    this.gunKickBack += o.kickBack;
    this.gunKickRoll += o.kickRoll * k;
    this.trauma = Math.min(1, this.trauma + o.traumaPerShot);
    this.cooldown += o.fireInterval;
    this.shots++;
    return out;
  }

  /** Adds external trauma (explosions, hits), clamped to 1. */
  addTrauma(v) {
    this.trauma = clamp(this.trauma + v, 0, 1);
  }

  /**
   * Advances recovery.
   * @param {number} dt seconds
   * @param {{ moveSpeed?: number, airborne?: boolean, ads?: boolean | number }} [motion]
   *   `ads` is the ADS target (true/1 = aiming); the blend approaches it at `adsRate`.
   */
  update(dt, motion) {
    const o = this.opts;
    this.moveSpeed = motion?.moveSpeed ?? 0;
    this.airborne = !!motion?.airborne;
    this.ads = damp(this.ads, adsTarget(motion?.ads), o.adsRate, dt);
    this.bloom = Math.max(0, this.bloom - dt * o.bloomRecovery);
    this.pitchKick = damp(this.pitchKick, 0, o.recoilReturn, dt);
    this.yawKick = damp(this.yawKick, 0, o.recoilReturn, dt);
    this.gunKickBack = damp(this.gunKickBack, 0, o.kickBackReturn, dt);
    this.gunKickRoll = damp(this.gunKickRoll, 0, o.kickRollReturn, dt);
    this.trauma = Math.max(0, this.trauma - dt * o.traumaDecay);
    // Carry at most this frame's overshoot so `while (canFire()) fire()` keeps a dt-independent cadence.
    this.cooldown = Math.max(this.cooldown - dt, -dt);
  }
}

/**
 * Turns a shot's angular offsets into a unit world direction: normalize(forward + right·x + up·y).
 * @param {{x:number,y:number,z:number}} forward
 * @param {{x:number,y:number,z:number}} right
 * @param {{x:number,y:number,z:number}} up
 * @param {{ x: number, y: number }} shot
 * @param {{x:number,y:number,z:number}} out
 */
export function spreadDirection(forward, right, up, shot, out) {
  const x = forward.x + right.x * shot.x + up.x * shot.y;
  const y = forward.y + right.y * shot.x + up.y * shot.y;
  const z = forward.z + right.z * shot.x + up.z * shot.y;
  const inv = 1 / (Math.hypot(x, y, z) || 1);
  out.x = x * inv;
  out.y = y * inv;
  out.z = z * inv;
  return out;
}

const RIG_DEFAULTS = Object.freeze({
  hipFov: 74,
  adsFov: 50,
  sprintFov: 5,
  stepLength: Math.PI / 1.55,
  bobHeight: 0.028,
  bobSway: 0.02,
  bobMinSpeed: 0.8,
  bobFullSpeed: 4.5,
  bobRate: 8,
  sprintMinSpeed: 5,
  sprintRate: 9,
  shakePitch: 0.045,
  shakeYaw: 0.045,
  shakeRoll: 0.05,
  shakePitchHz: 27,
  shakeYawHz: 25,
  shakeRollHz: 23,
  hipOffset: [0.1, -0.142, -0.34],
  adsOffset: [0, -0.1175, -0.23],
  hipYaw: 0.055,
  reloadTime: 1.9,
  seed: 0x5eed,
});

const NOISE_N = 256;

/**
 * Camera and view-model (gun) offsets for a first-person weapon: recoil pitch/yaw, seeded trauma² noise shake,
 * step-synchronised bob, ADS/sprint FOV and a smoothstep-segmented reload pose. Reads a `WeaponFeel` (optional).
 *
 * Bob phase advances by `moveSpeed / stepLength` steps per second while grounded; vertical bob completes one
 * cycle per step (lowest at foot plant, reported via `out.steps`), lateral sway one cycle per two steps.
 */
export class ViewModelRig {
  /** @param {Partial<typeof RIG_DEFAULTS>} [opts] */
  constructor(opts = {}) {
    this.opts = { ...RIG_DEFAULTS, ...opts };
    this.noise = new Float32Array(NOISE_N * 3);
    const rng = createSeededRng(this.opts.seed);
    for (let i = 0; i < this.noise.length; i++) this.noise[i] = rng();
    /** Preallocated default output. */
    this.out = {
      camPitch: 0, camYaw: 0, camRoll: 0, eyeOffset: 0, fov: this.opts.hipFov,
      gunX: 0, gunY: 0, gunZ: 0, gunRX: 0, gunRY: 0, gunRZ: 0,
      magY: 0, magTilt: 0, steps: 0, reloadDone: false,
    };
    this.reset();
  }

  reset() {
    this.time = 0;
    /** Step phase in [0, 2): integer crossings are foot plants. */
    this.stepPhase = 0;
    this.bobAmp = 0;
    this.sprint = 0;
    this.reloadLeft = 0;
    this.reloadDuration = this.opts.reloadTime;
  }

  /** True while a reload animation is playing. */
  get reloading() {
    return this.reloadLeft > 0;
  }

  /** Starts the reload pose; returns false if one is already playing. */
  startReload(duration = this.opts.reloadTime) {
    if (this.reloadLeft > 0 || !(duration > 0)) return false;
    this.reloadDuration = duration;
    this.reloadLeft = duration;
    return true;
  }

  /** Smooth seeded 1D value noise in [-0.5, 0.5] for channel 0..2. */
  sampleNoise(channel, x) {
    const xi = Math.floor(x), f = x - xi, base = channel * NOISE_N;
    const a = this.noise[base + (xi & (NOISE_N - 1))];
    const b = this.noise[base + ((xi + 1) & (NOISE_N - 1))];
    return a + (b - a) * f * f * (3 - 2 * f) - 0.5;
  }

  /**
   * Advances the rig and writes camera/gun offsets.
   * @param {number} dt seconds
   * @param {WeaponFeel | null} feel weapon state (recoil, trauma, ADS blend); null = idle weapon
   * @param {{ moveSpeed?: number, grounded?: boolean, sprint?: boolean, verticalSpeed?: number }} [motion]
   * @param {ViewModelRig["out"]} [out]
   * @returns {ViewModelRig["out"]} camera: add camPitch/camYaw/camRoll (rad) to the view angles, eyeOffset (m) to
   *   eye height, set fov (deg); gun: local position/rotation of the view model; mag: magazine drop/tilt; `steps`:
   *   foot plants this frame; `reloadDone`: reload finished this frame.
   */
  update(dt, feel, motion, out = this.out) {
    const o = this.opts;
    const speed = motion?.moveSpeed ?? 0;
    const grounded = motion?.grounded ?? true;
    this.time += dt;

    out.steps = 0;
    if (grounded && speed > o.bobMinSpeed) {
      const next = this.stepPhase + (dt * speed) / o.stepLength;
      out.steps = Math.floor(next) - Math.floor(this.stepPhase);
      this.stepPhase = next % 2;
    }
    this.bobAmp = damp(this.bobAmp, grounded ? Math.min(1, speed / o.bobFullSpeed) : 0, o.bobRate, dt);
    this.sprint = damp(this.sprint, motion?.sprint && speed > o.sprintMinSpeed ? 1 : 0, o.sprintRate, dt);

    out.reloadDone = false;
    if (this.reloadLeft > 0) {
      this.reloadLeft -= dt;
      if (this.reloadLeft <= 0) {
        this.reloadLeft = 0;
        out.reloadDone = true;
      }
    }

    const a = feel ? feel.ads : 0, ia = 1 - a;
    const tr = feel ? feel.trauma : 0, sh = tr * tr;
    const p = this.stepPhase, amp = this.bobAmp, s = this.sprint;
    const bobV = -Math.cos(TAU * p) * o.bobHeight * amp;
    const bobL = Math.cos(Math.PI * p) * o.bobSway * amp;

    out.eyeOffset = bobV;
    out.camPitch = (feel ? feel.pitchKick : 0) + this.sampleNoise(0, this.time * o.shakePitchHz) * o.shakePitch * sh;
    out.camYaw = (feel ? feel.yawKick : 0) + this.sampleNoise(1, this.time * o.shakeYawHz) * o.shakeYaw * sh;
    out.camRoll = this.sampleNoise(2, this.time * o.shakeRollHz) * o.shakeRoll * sh;
    out.fov = lerp(o.hipFov + s * o.sprintFov, o.adsFov, a);

    const hip = o.hipOffset, ads = o.adsOffset, w = ia * 0.9 + 0.1;
    let gx = lerp(hip[0], ads[0], a) + bobL * 0.5 * w;
    let gy = lerp(hip[1], ads[1], a) - Math.abs(Math.sin(Math.PI * p)) * 0.012 * amp * w;
    let gz = lerp(hip[2], ads[2], a) + (feel ? feel.gunKickBack : 0);
    let rx = (feel ? feel.gunKickRoll : 0) * 0.55, ry = lerp(o.hipYaw, 0, a), rz = 0;
    if (!grounded) gy += clamp((motion?.verticalSpeed ?? 0) * 0.004, -0.02, 0.02);
    gx += s * 0.05; gy -= s * 0.06; ry += s * 0.55; rx -= s * 0.25; rz += s * 0.25;

    let magY = 0, magTilt = 0;
    if (this.reloadLeft > 0) {
      const t = 1 - this.reloadLeft / this.reloadDuration;
      const inn = smoothstep(0, 0.14, t) * (1 - smoothstep(0.84, 1, t));
      rz += inn * 0.55; rx += inn * 0.32; gy -= inn * 0.05; gx -= inn * 0.02; ry += inn * 0.15;
      magY = -(smoothstep(0.1, 0.22, t) * (1 - smoothstep(0.48, 0.6, t))) * 0.4;
      magTilt = smoothstep(0.1, 0.2, t) * (1 - smoothstep(0.5, 0.6, t)) * 0.5;
      gz += smoothstep(0.76, 0.8, t) * (1 - smoothstep(0.8, 0.9, t)) * 0.03;
      gy += smoothstep(0.57, 0.6, t) * (1 - smoothstep(0.6, 0.68, t)) * 0.012;
    }
    out.gunX = gx; out.gunY = gy; out.gunZ = gz;
    out.gunRX = rx; out.gunRY = ry; out.gunRZ = rz;
    out.magY = magY; out.magTilt = magTilt;
    return out;
  }
}

const ASSIST_DEFAULTS = Object.freeze({
  coneAngle: 4 * DEG,
  slowdown: 0.5,
  maxPullRate: 0.3,
  settleAngle: 0.1 * DEG,
  minRange: 0.5,
  maxRange: 60,
});

/**
 * Touch-friendly aim assist. Never snaps: inside a cone around each target (its angular radius + `coneAngle`)
 * the look sensitivity is scaled down, and while the player is engaged the view drifts toward the closest
 * target at no more than `maxPullRate` rad/s. Outside every cone it does nothing.
 *
 * Targets: `{ position: {x,y,z}, radius?: number, alive?: boolean }` (alive === false skips it).
 */
export class AimAssist {
  /** @param {Partial<typeof ASSIST_DEFAULTS>} [opts] */
  constructor(opts = {}) {
    this.opts = { ...ASSIST_DEFAULTS, ...opts };
    /** Preallocated default output. */
    this.out = { lookScale: 1, turnRight: 0, turnUp: 0, target: -1, angle: 0 };
  }

  /**
   * @param {number} dt seconds
   * @param {{ position: {x:number,y:number,z:number}, forward: {x:number,y:number,z:number},
   *   right: {x:number,y:number,z:number}, up: {x:number,y:number,z:number} }} view orthonormal camera basis
   * @param {ArrayLike<{ position: {x:number,y:number,z:number}, radius?: number, alive?: boolean }>} targets
   * @param {boolean} [engaged=true] player is actively aiming/moving/firing; pull is off when false
   * @param {AimAssist["out"]} [out]
   * @returns {AimAssist["out"]} `lookScale`: multiply raw look input by it; `turnRight`/`turnUp`: radians to rotate
   *   the view about its up axis (toward right) and right axis (toward up) this frame; `target`: index or -1;
   *   `angle`: angular distance (rad) to that target's centre.
   */
  update(dt, view, targets, engaged = true, out = this.out) {
    const o = this.opts, c = view.position, f = view.forward, r = view.right, u = view.up;
    let bestWeight = 0, best = -1, bestD = Infinity, bx = 0, by = 0;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (t.alive === false) continue;
      const p = t.position;
      const vx = p.x - c.x, vy = p.y - c.y, vz = p.z - c.z;
      const depth = vx * f.x + vy * f.y + vz * f.z;
      if (depth < o.minRange || depth > o.maxRange) continue;
      const ax = Math.atan2(vx * r.x + vy * r.y + vz * r.z, depth);
      const ay = Math.atan2(vx * u.x + vy * u.y + vz * u.z, depth);
      const d = Math.hypot(ax, ay);
      const body = Math.atan2(t.radius ?? 0, depth);
      if (d >= body + o.coneAngle) continue;
      const weight = d <= body ? 1 : 1 - (d - body) / o.coneAngle;
      if (weight > bestWeight) bestWeight = weight;
      if (d < bestD) { bestD = d; best = i; bx = ax; by = ay; }
    }
    out.lookScale = 1 - o.slowdown * bestWeight;
    out.target = best;
    out.angle = best >= 0 ? bestD : 0;
    out.turnRight = 0;
    out.turnUp = 0;
    if (best >= 0 && engaged && bestD > o.settleAngle) {
      const step = Math.min(bestD - o.settleAngle, o.maxPullRate * dt) / bestD;
      out.turnRight = bx * step;
      out.turnUp = by * step;
    }
    return out;
  }
}

const MAGNET_DEFAULTS = Object.freeze({
  range: 4,
  maxAngle: 75 * DEG,
  distanceWeight: 1,
  angleWeight: 1,
  reach: 1.2,
  slideSpeed: 8,
  maxSlide: 2.5,
});

/**
 * Melee attack magnetism on the XZ plane. `begin` picks the target with the lowest weighted
 * `distanceWeight·dist/range + angleWeight·angle/maxAngle` score (dist measured to the target's surface),
 * then `step` slides the attacker toward it at `slideSpeed`, clamped every frame to
 * min(speed·dt, remaining budget, gap to attack distance) so it never passes `reach` from the target's surface.
 * Pair with TimeScaleStack channels for per-character hitstop.
 *
 * Targets: `{ position: {x,y,z}, radius?: number, alive?: boolean }`. Yaw convention: atan2(x, z).
 */
export class AttackMagnet {
  /** @param {Partial<typeof MAGNET_DEFAULTS>} [opts] */
  constructor(opts = {}) {
    this.opts = { ...MAGNET_DEFAULTS, ...opts };
    this.pick = { index: -1, distance: 0, angle: 0, score: 0 };
    this.out = { dx: 0, dz: 0, yaw: 0, moved: 0, gap: 0, active: false };
    /** Current magnet target (object reference from the targets array) or null. */
    this.target = null;
    this.slideLeft = 0;
  }

  /**
   * Scores targets without changing state.
   * @param {{x:number,z:number}} origin attacker position
   * @param {{x:number,z:number}} forward attacker facing (XZ, need not be normalized)
   * @param {ArrayLike<{ position: {x:number,y:number,z:number}, radius?: number, alive?: boolean }>} targets
   * @param {AttackMagnet["pick"]} [out]
   * @returns {AttackMagnet["pick"]} `index` -1 when nothing is within range and angle
   */
  select(origin, forward, targets, out = this.pick) {
    const o = this.opts;
    const fa = Math.atan2(forward.x, forward.z);
    out.index = -1;
    out.score = Infinity;
    out.distance = 0;
    out.angle = 0;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (t.alive === false) continue;
      const dx = t.position.x - origin.x, dz = t.position.z - origin.z;
      const dist = Math.max(0, Math.hypot(dx, dz) - (t.radius ?? 0));
      if (dist > o.range) continue;
      let ang = Math.atan2(dx, dz) - fa;
      ang = Math.abs(ang - TAU * Math.round(ang / TAU));
      if (ang > o.maxAngle) continue;
      const score = (o.distanceWeight * dist) / o.range + (o.angleWeight * ang) / o.maxAngle;
      if (score < out.score) {
        out.index = i;
        out.score = score;
        out.distance = dist;
        out.angle = ang;
      }
    }
    if (out.index < 0) out.score = 0;
    return out;
  }

  /** Selects the best target and arms a slide of up to `maxSlide` metres. Returns the target index or -1. */
  begin(origin, forward, targets, maxSlide = this.opts.maxSlide) {
    const pick = this.select(origin, forward, targets);
    this.target = pick.index >= 0 ? targets[pick.index] : null;
    this.slideLeft = this.target ? maxSlide : 0;
    return pick.index;
  }

  /** Drops the current target. */
  end() {
    this.target = null;
    this.slideLeft = 0;
  }

  /**
   * Computes this frame's slide toward the target (tracks a moving target). Apply `out.dx/out.dz` to the attacker.
   * @param {number} dt seconds
   * @param {{x:number,z:number}} origin attacker position before the move
   * @param {AttackMagnet["out"]} [out]
   * @returns {AttackMagnet["out"]} `yaw` faces the target; `gap` is the remaining distance to attack reach after
   *   the move; `active` false when there is no target.
   */
  step(dt, origin, out = this.out) {
    const t = this.target;
    out.dx = 0;
    out.dz = 0;
    out.moved = 0;
    out.gap = 0;
    out.active = !!t && t.alive !== false;
    if (!out.active) return out;
    const dx = t.position.x - origin.x, dz = t.position.z - origin.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1e-9) out.yaw = Math.atan2(dx, dz);
    const gap = Math.max(0, dist - (t.radius ?? 0) - this.opts.reach);
    const move = Math.min(this.opts.slideSpeed * dt, this.slideLeft, gap);
    if (move > 0) {
      out.dx = (dx / dist) * move;
      out.dz = (dz / dist) * move;
      out.moved = move;
      this.slideLeft -= move;
    }
    out.gap = gap - move;
    return out;
  }
}
