// Stateless procedural gait: per-leg phase tables (biped / quadruped / hexapod / octopod), duty factor,
// quick-rise / heavy-drop swing lift, body bob, touchdown sink & shudder, footfall shake, analytic
// touchdown / lift-off times, and cadence derived from leg length and ground speed.
// Everything is a pure function of time (or gait phase), so any frame can be sampled in any order.
//
// Portions ported from Leonxlnx/walking-block src/gait.js — MIT, Copyright (c) 2026 Leonxlnx
// Portions ported from Leonxlnx/unsung-vale src/anim/hero.js — MIT, Copyright (c) 2026 The Unsung Vale contributors

const TAU = Math.PI * 2;
// Fractional part in [0, 1); `x - floor(x)` rounds to 1 for tiny negative x.
const fract = (x) => {
  const f = x - Math.floor(x);
  return f < 1 ? f : 0;
};

/**
 * Horizontal swing easing (smoothstep): slow peel-off, fast middle, decelerates before touchdown.
 * @param {number} s swing progress in [0, 1]
 * @returns {number} eased progress in [0, 1]
 */
export function swingEase(s) {
  if (s <= 0) return 0;
  if (s >= 1) return 1;
  return s * s * (3 - 2 * s);
}

/**
 * Normalized swing lift curve: quick rise, hang at the top, heavy cubic drop. 0 at both ends, peak 1.
 * @param {number} s swing progress in [0, 1]
 * @returns {number} lift fraction in [0, 1]
 */
export function swingLift(s) {
  if (s <= 0 || s >= 1) return 0;
  const up = Math.min(1, s / 0.38);
  const dn = Math.max(0, (s - 0.62) / 0.38);
  const v = 1 - (1 - up) * (1 - up) - dn * dn * dn;
  return v > 0 ? v : 0;
}

/**
 * Built-in phase tables. `phases[i]` is the cycle fraction at which leg `i` touches down
 * (touchdown times are `(k + phases[i]) * cycle`). `sides[i]` is +1 for the left (+X) side, -1 for the right.
 */
export const GAIT_PRESETS = Object.freeze({
  biped: Object.freeze({
    names: Object.freeze(["L", "R"]),
    sides: Object.freeze([1, -1]),
    phases: Object.freeze([0, 0.5]),
    duty: 0.6,
    bobsPerCycle: 2,
  }),
  // Lateral-sequence walk: LH → LF → RH → RF, three feet down most of the time.
  quadruped: Object.freeze({
    names: Object.freeze(["LF", "RF", "LH", "RH"]),
    sides: Object.freeze([1, -1, 1, -1]),
    phases: Object.freeze([0.25, 0.75, 0, 0.5]),
    duty: 0.75,
    bobsPerCycle: 2,
  }),
  // Alternating tripod: {L1, R2, L3} and {R1, L2, R3}.
  hexapod: Object.freeze({
    names: Object.freeze(["L1", "L2", "L3", "R1", "R2", "R3"]),
    sides: Object.freeze([1, 1, 1, -1, -1, -1]),
    phases: Object.freeze([0, 0.5, 0, 0.5, 0, 0.5]),
    duty: 0.6,
    bobsPerCycle: 2,
  }),
  // Alternating tetrapod with a small front-to-back ripple inside each group.
  octopod: Object.freeze({
    names: Object.freeze(["L1", "L2", "L3", "L4", "R1", "R2", "R3", "R4"]),
    sides: Object.freeze([1, 1, 1, 1, -1, -1, -1, -1]),
    phases: Object.freeze([0, 0.535, 0.07, 0.605, 0.52, 0.055, 0.59, 0.125]),
    duty: 0.7,
    bobsPerCycle: 2,
  }),
});

/**
 * @typedef {Object} GaitParams
 * @property {number} legCount
 * @property {Float64Array} phases touchdown phase per leg (cycle fraction)
 * @property {Int8Array} sides +1 left (+X) / -1 right per leg
 * @property {number} cycle full leg cycle in seconds
 * @property {number} duty fraction of the cycle a foot is planted (0..1)
 * @property {number} stride metres the body travels while one foot is planted
 * @property {number} lift peak swing lift in metres
 * @property {number} footPitch peak toe-down swing pitch (rad)
 * @property {number} bobsPerCycle vertical body oscillations per cycle
 * @property {number} bob body bob amplitude (m)
 * @property {number} bobLag cycle-fraction lag of the lowest bob point after a touchdown
 * @property {number} sink per-footfall sink / shudder amplitude (m)
 * @property {number} sinkDecay shudder decay rate (1/s)
 * @property {number} sinkFreq shudder angular frequency (rad/s)
 * @property {number} surge fore-aft body surge amplitude (m)
 * @property {number} sway lateral body sway amplitude (m)
 * @property {number} roll body roll amplitude (rad)
 * @property {number} pitch body pitch amplitude (rad)
 * @property {number} yaw body yaw wobble amplitude (rad)
 * @property {number} shake footfall camera-shake amplitude (m)
 * @property {number} impactDecay footfall impact decay rate (1/s)
 */

/**
 * Builds a mutable gait parameter block from a preset name (or a custom `{ phases, sides?, duty?, bobsPerCycle? }`
 * table) plus overrides. All later sampling is allocation-free.
 * @param {"biped"|"quadruped"|"hexapod"|"octopod"|{phases: ArrayLike<number>, sides?: ArrayLike<number>, duty?: number, bobsPerCycle?: number}} [preset]
 * @param {Partial<Omit<GaitParams, "legCount"|"phases"|"sides">>} [overrides]
 * @returns {GaitParams}
 */
export function createGait(preset = "biped", overrides = {}) {
  const table = typeof preset === "string" ? GAIT_PRESETS[preset] : preset;
  if (!table?.phases?.length) throw new Error(`ProceduralGait: unknown gait preset "${preset}"`);
  const n = table.phases.length;
  const phases = new Float64Array(n);
  const sides = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    phases[i] = fract(table.phases[i]);
    sides[i] = table.sides ? Math.sign(table.sides[i]) || 1 : i % 2 === 0 ? 1 : -1;
  }
  return {
    legCount: n,
    phases,
    sides,
    cycle: 1.0,
    duty: table.duty ?? 0.6,
    stride: 0.6,
    lift: 0.12,
    footPitch: 0.22,
    bobsPerCycle: table.bobsPerCycle ?? 2,
    bob: 0.02,
    bobLag: 0.13,
    sink: 0.01,
    sinkDecay: 6,
    sinkFreq: 14,
    surge: 0.01,
    sway: 0.02,
    roll: 0.02,
    pitch: 0.01,
    yaw: 0,
    shake: 0,
    impactDecay: 2.8,
    ...overrides,
  };
}

/**
 * @typedef {Object} GaitSample
 * @property {number} legCount
 * @property {Float64Array} offset per-leg forward foot offset from its home, in the travel frame (m)
 * @property {Float64Array} lift per-leg foot height above the ground (m); exactly 0 while planted
 * @property {Float64Array} swing per-leg swing progress: 0 while planted, (0, 1) in the air
 * @property {Float64Array} plantAge per-leg seconds since the last touchdown
 * @property {Float64Array} footPitch per-leg toe-down pitch (rad)
 * @property {number} speed body ground speed implied by stride / (duty · cycle) (m/s)
 * @property {number} travel distance travelled by the travel frame since phase 0 (m)
 * @property {number} bodyX lateral sway (m)
 * @property {number} bodyY vertical offset: bob + touchdown sink / shudder (m)
 * @property {number} bodyZ fore-aft surge (m)
 * @property {number} roll
 * @property {number} pitch
 * @property {number} yaw
 * @property {number} impact sum of decaying footfall impulses (unitless, ~1 right after a touchdown)
 * @property {number} shakeX
 * @property {number} shakeY
 * @property {number} shakeZ
 */

/**
 * Preallocates an output block for `sampleGait` / `sampleGaitPhase`.
 * @param {number} legCount
 * @returns {GaitSample}
 */
export function createGaitSample(legCount) {
  return {
    legCount,
    offset: new Float64Array(legCount),
    lift: new Float64Array(legCount),
    swing: new Float64Array(legCount),
    plantAge: new Float64Array(legCount),
    footPitch: new Float64Array(legCount),
    speed: 0,
    travel: 0,
    bodyX: 0,
    bodyY: 0,
    bodyZ: 0,
    roll: 0,
    pitch: 0,
    yaw: 0,
    impact: 0,
    shakeX: 0,
    shakeY: 0,
    shakeZ: 0,
  };
}

/**
 * Samples the gait at time `t` (seconds). Pure function of `(t, params)`; zero allocation.
 * Feet are expressed in the travel frame, which moves along +Z at `out.speed`; a planted foot's
 * world position (`travel + home + offset`) stays constant for its whole stance.
 * @param {number} t
 * @param {GaitParams} params
 * @param {GaitSample} out
 * @returns {GaitSample}
 */
export function sampleGait(t, params, out) {
  return sampleGaitPhase(t / params.cycle, params, out);
}

/**
 * Samples the gait at an accumulated phase (cycles). Integrate `phase += dt / params.cycle` when the
 * cadence changes over time, so a new cycle length does not jump the legs. Zero allocation.
 * @param {number} phase
 * @param {GaitParams} p
 * @param {GaitSample} out
 * @returns {GaitSample}
 */
export function sampleGaitPhase(phase, p, out) {
  const n = p.legCount, T = p.cycle, duty = p.duty, stride = p.stride;
  const speed = stride / (duty * T);
  let shudder = 0, impact = 0, sx = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    const u = fract(phase - p.phases[i]);
    let off, y = 0, swing = 0, pitch = 0;
    if (u < duty) {
      off = stride * (0.5 - u / duty);
    } else {
      const s = (u - duty) / (1 - duty);
      swing = s;
      off = stride * (swingEase(s) - 0.5);
      y = p.lift * swingLift(s);
      const dn = Math.max(0, (s - 0.62) / 0.38);
      pitch = p.footPitch * (Math.sin(Math.PI * Math.min(1, s * 1.5)) - 0.45 * dn);
    }
    const age = u * T;
    out.offset[i] = off;
    out.lift[i] = y;
    out.swing[i] = swing;
    out.plantAge[i] = age;
    out.footPitch[i] = pitch;
    shudder -= Math.exp(-age * p.sinkDecay) * Math.sin(age * p.sinkFreq);
    const imp = Math.exp(-age * p.impactDecay);
    impact += imp;
    sy += imp * Math.sin(age * 34 + i);
    sx += imp * 0.5 * Math.sin(age * 27 + i * 2.1);
  }
  const bobPhase = p.bobsPerCycle * phase;
  out.speed = speed;
  out.travel = phase * T * speed;
  out.bodyY = -p.bob * Math.cos(TAU * (bobPhase - p.bobLag)) + (p.sink * shudder * p.bobsPerCycle) / n;
  out.bodyZ = p.surge * Math.sin(TAU * (bobPhase - 0.3));
  out.bodyX = p.sway * Math.sin(TAU * phase + 0.4);
  out.roll = p.roll * Math.sin(TAU * phase - 0.5);
  out.pitch = p.pitch * Math.sin(TAU * bobPhase + 1.0);
  out.yaw = p.yaw * Math.sin(TAU * phase + 2.0);
  out.impact = impact;
  out.shakeX = p.shake * sx;
  out.shakeY = p.shake * sy;
  out.shakeZ = p.shake * sx * 0.6;
  return out;
}

/**
 * Time of leg `leg`'s first touchdown strictly after `t`.
 * @param {number} t
 * @param {GaitParams} p
 * @param {number} leg
 * @returns {number}
 */
export function nextFootfall(t, p, leg) {
  const ph = p.phases[leg];
  return (Math.floor(t / p.cycle - ph) + 1 + ph) * p.cycle;
}

/**
 * Time of leg `leg`'s latest touchdown at or before `t`.
 * @param {number} t
 * @param {GaitParams} p
 * @param {number} leg
 * @returns {number}
 */
export function lastFootfall(t, p, leg) {
  const ph = p.phases[leg];
  return (Math.floor(t / p.cycle - ph) + ph) * p.cycle;
}

/**
 * Time of leg `leg`'s first lift-off strictly after `t`.
 * @param {number} t
 * @param {GaitParams} p
 * @param {number} leg
 * @returns {number}
 */
export function nextLiftOff(t, p, leg) {
  const ph = p.phases[leg] + p.duty;
  return (Math.floor(t / p.cycle - ph) + 1 + ph) * p.cycle;
}

/**
 * Enumerates every touchdown in the half-open window `(t0, t1]` analytically (leg-major, then time order),
 * so footstep sounds / dust / shake fire exactly once regardless of frame rate. Zero allocation.
 * @param {number} t0
 * @param {number} t1
 * @param {GaitParams} p
 * @param {(leg: number, time: number) => void} fn
 * @returns {number} number of touchdowns reported
 */
export function forEachFootfall(t0, t1, p, fn) {
  if (!(t1 > t0)) return 0;
  const T = p.cycle;
  let count = 0;
  for (let i = 0; i < p.legCount; i++) {
    const ph = p.phases[i];
    const k1 = Math.floor(t1 / T - ph);
    for (let k = Math.floor(t0 / T - ph) + 1; k <= k1; k++) {
      fn(i, (k + ph) * T);
      count++;
    }
  }
  return count;
}

// Seconds per full cycle against ground speed (m/s) for a reference leg (hip height REF_LEG metres).
const CYCLE_SPEED = [0, 1.0, 1.8, 3.2, 5.4, 8.0, 12];
const CYCLE_TIME = [1.3, 1.12, 0.98, 0.78, 0.66, 0.54, 0.5];
const REF_LEG = 0.985;

/**
 * Natural (unconstrained) cycle time for a leg of `legLength` metres at `speed` m/s. A reference human
 * cadence curve is rescaled by dynamic similarity (equal Froude number: speed and time both ∝ √legLength).
 * @param {number} speed
 * @param {number} legLength hip height in metres
 * @returns {number} seconds per full cycle
 */
export function naturalCycleTime(speed, legLength) {
  const k = Math.sqrt(Math.max(legLength, 1e-6) / REF_LEG);
  const v = Math.max(0, speed) / k;
  const last = CYCLE_SPEED.length - 1;
  if (v >= CYCLE_SPEED[last]) return CYCLE_TIME[last] * k;
  let i = 1;
  while (v > CYCLE_SPEED[i]) i++;
  const a = (v - CYCLE_SPEED[i - 1]) / (CYCLE_SPEED[i] - CYCLE_SPEED[i - 1]);
  return (CYCLE_TIME[i - 1] + (CYCLE_TIME[i] - CYCLE_TIME[i - 1]) * a) * k;
}

/**
 * Cycle time that keeps planted feet from sliding: the stretch of ground a foot covers during stance
 * (`speed · duty · T`) is capped at `maxStanceRatio · legLength`, and the cadence follows from the speed.
 * Below a crawl speed the natural cycle time is returned.
 * @param {number} speed ground speed (m/s)
 * @param {number} legLength hip height (m)
 * @param {number} duty duty factor (0..1)
 * @param {number} [maxStanceRatio=0.9] stance length cap as a multiple of the leg length
 * @returns {number} seconds per full cycle
 */
export function gaitCycleTime(speed, legLength, duty, maxStanceRatio = 0.9) {
  const tn = naturalCycleTime(speed, legLength);
  const crawl = 0.3 * Math.sqrt(Math.max(legLength, 1e-6) / REF_LEG);
  if (!(speed > crawl)) return tn;
  const stance = Math.min(speed * duty * tn, maxStanceRatio * legLength);
  return stance / (speed * duty);
}

/**
 * Retunes `params.cycle` and `params.stride` in place for a ground speed and leg length
 * (`stride = speed · duty · cycle`, so `sampleGait(...).speed === speed`). Zero allocation.
 * @param {GaitParams} params
 * @param {number} speed
 * @param {number} legLength
 * @param {number} [maxStanceRatio=0.9]
 * @returns {GaitParams}
 */
export function fitGaitToSpeed(params, speed, legLength, maxStanceRatio = 0.9) {
  const T = gaitCycleTime(speed, legLength, params.duty, maxStanceRatio);
  params.cycle = T;
  params.stride = Math.max(0, speed) * params.duty * T;
  return params;
}
