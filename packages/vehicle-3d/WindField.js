// Deterministic wind field for flight models: logarithmic surface shear, orographic (ridge) lift,
// thermal columns with a compensating sink ring, surface sink, and six-channel Ornstein–Uhlenbeck
// turbulence. Includes an ISA atmosphere and an `env` adapter for AircraftPhysics.
//
// Portions ported from lauramionel/cayley-flight-simulator js/weather.js — MIT, Copyright (c) 2026 Lionel Mora
// Thermal column / surface sink technique inspired by loktar00/llm-test-pages (idea only; independent implementation)
//
// World axes follow three.js: +Y up, X/Z horizontal, metres and seconds.
import * as THREE from "three";
import { createSeededRng } from "../action-3d/InstancedScatter.js";

const G = 9.80665;
const R_AIR = 287.053;
const ISA_T0 = 288.15;
const ISA_P0 = 101325;
const ISA_LAPSE = 0.0065;
const TROPOPAUSE = 11000;
const T_TROPOPAUSE = ISA_T0 - ISA_LAPSE * TROPOPAUSE;
const P_TROPOPAUSE = ISA_P0 * Math.pow(T_TROPOPAUSE / ISA_T0, G / (R_AIR * ISA_LAPSE));

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * International Standard Atmosphere (troposphere + isothermal lower stratosphere).
 * @param {number} altitude  Geopotential altitude above mean sea level, metres.
 * @param {{ T: number, p: number, rho: number }} [out]
 * @returns {{ T: number, p: number, rho: number }} Temperature K, pressure Pa, density kg/m³.
 */
export function isaAtmosphere(altitude, out = { T: 0, p: 0, rho: 0 }) {
  let T, p;
  if (altitude <= TROPOPAUSE) {
    T = ISA_T0 - ISA_LAPSE * altitude;
    p = ISA_P0 * Math.pow(T / ISA_T0, G / (R_AIR * ISA_LAPSE));
  } else {
    T = T_TROPOPAUSE;
    p = P_TROPOPAUSE * Math.exp(-G * (altitude - TROPOPAUSE) / (R_AIR * T));
  }
  out.T = T;
  out.p = p;
  out.rho = p / (R_AIR * T);
  return out;
}

/**
 * @typedef {object} WindSample
 * @property {THREE.Vector3} velocity  World air velocity (mean sheared wind + vertical air motion + gusts), m/s.
 * @property {THREE.Vector3} rotation  World angular gust rates, rad/s.
 * @property {number} updraft  Thermal + ridge + surface sink vertical air speed, m/s.
 * @property {number} thermal
 * @property {number} ridge
 * @property {number} sink
 * @property {number} sigma  Linear turbulence standard deviation in effect, m/s.
 */

/** Allocates a reusable {@link WindSample}. */
export function createWindSample() {
  return {
    velocity: new THREE.Vector3(),
    rotation: new THREE.Vector3(),
    updraft: 0,
    thermal: 0,
    ridge: 0,
    sink: 0,
    sigma: 0,
  };
}

/**
 * Deterministic, allocation-free wind field.
 *
 * - `shear`: mean wind `(x, z)` measured at `refHeight` above ground; below `topHeight` it follows the
 *   logarithmic surface-layer profile with roughness length `roughness`.
 * - `turbulence`: six Ornstein–Uhlenbeck channels (along-wind, cross-wind, vertical velocity; roll, pitch,
 *   yaw rates about the wind axes). Advanced with the exact OU transition, so statistics do not depend
 *   on the sampling rate. The stationary standard deviation of each linear channel is `sigma`.
 * - `thermals`: Gaussian updraft cores with a mass-compensating sink annulus, drifting downwind with
 *   height (tilt = wind / core strength), ramping in above the ground and fading under `ceiling`.
 * - `ridgeLift`: air forced up the slope it blows against, `(U · ∇h)`, decaying with height above ground.
 * - `surfaceSink(x, z)`: optional sink rate (m/s, positive down) over cool ground such as water or forest.
 */
export class WindField {
  /**
   * @param {object} [opts]
   * @param {number} [opts.seed=1]
   * @param {{ x?: number, z?: number, refHeight?: number, roughness?: number, topHeight?: number } | null} [opts.shear]
   * @param {{ sigma?: number, timeScale?: number, verticalSigma?: number, verticalTimeScale?: number,
   *   rotationSigma?: [number, number, number], rotationTimeScale?: number } | null} [opts.turbulence]
   * @param {Array<{ x: number, z: number, radius?: number, strength?: number, base?: number, ceiling?: number,
   *   compensation?: number, rampHeight?: number, fadeDepth?: number }>} [opts.thermals]
   * @param {boolean | { scale?: number, probe?: number, decayHeight?: number, onsetHeight?: number, maxRate?: number } | null} [opts.ridgeLift]
   * @param {(x: number, z: number) => number} [opts.heightAt]  Ground height; defaults to 0.
   * @param {(x: number, z: number) => number} [opts.surfaceSink]  Sink rate over the surface, m/s (positive = down).
   * @param {number} [opts.surfaceSinkHeight=60]  e-folding height of the surface sink.
   */
  constructor(opts = {}) {
    this.seed = opts.seed ?? 1;
    this.heightAt = opts.heightAt ?? (() => 0);
    const sh = opts.shear ?? {};
    this.shear = {
      x: sh.x ?? 0,
      z: sh.z ?? 0,
      refHeight: sh.refHeight ?? 10,
      roughness: Math.max(1e-4, sh.roughness ?? 0.03),
      topHeight: sh.topHeight ?? 600,
    };
    this._shearNorm = 1 / Math.log((this.shear.refHeight + this.shear.roughness) / this.shear.roughness);

    const tu = opts.turbulence ?? {};
    const sigma = tu.sigma ?? 0;
    const rs = tu.rotationSigma ?? [0.10 * sigma, 0.035 * sigma, 0.03 * sigma];
    /** Stationary standard deviation per channel: u, v, w (m/s), p, q, r (rad/s). */
    this.channelSigma = new Float64Array([sigma, sigma, tu.verticalSigma ?? sigma, rs[0], rs[1], rs[2]]);
    const ts = tu.timeScale ?? 3;
    const rts = tu.rotationTimeScale ?? 0.6;
    /** Correlation time per channel, seconds. */
    this.channelTau = new Float64Array([ts, ts, tu.verticalTimeScale ?? ts * 0.6, rts, rts * 1.2, rts * 1.4]);
    this._ou = new Float64Array(6);
    this._n = new Float64Array(6);

    this.thermals = (opts.thermals ?? []).map((t) => ({
      x: t.x,
      z: t.z,
      radius: t.radius ?? 60,
      strength: t.strength ?? 3,
      base: t.base ?? this.heightAt(t.x, t.z),
      ceiling: t.ceiling ?? 1500,
      compensation: t.compensation ?? 0.6,
      rampHeight: t.rampHeight ?? 40,
      fadeDepth: t.fadeDepth ?? 80,
    }));

    const rl = opts.ridgeLift === true ? {} : opts.ridgeLift;
    this.ridgeLift = rl
      ? {
          scale: rl.scale ?? 1,
          probe: rl.probe ?? 30,
          decayHeight: rl.decayHeight ?? 450,
          onsetHeight: rl.onsetHeight ?? 15,
          maxRate: rl.maxRate ?? 6,
        }
      : null;
    this.surfaceSink = opts.surfaceSink ?? null;
    this.surfaceSinkHeight = opts.surfaceSinkHeight ?? 60;

    this.reset();
  }

  /** Re-seeds the turbulence generator and draws the OU state from its stationary distribution. */
  reset(seed = this.seed) {
    this.seed = seed;
    this._rng = createSeededRng(seed);
    this._fillNormals();
    this._ou.set(this._n);
    /** Time the turbulence state was last advanced to, seconds. */
    this.time = 0;
  }

  // Six standard normals (three Box–Muller pairs) into `_n`; results stay in typed storage so V8 never
  // boxes them as return values.
  _fillNormals() {
    const n = this._n, rng = this._rng;
    for (let k = 0; k < 6; k += 2) {
      const u1 = 1 - rng();
      const u2 = rng();
      const r = Math.sqrt(-2 * Math.log(u1));
      n[k] = r * Math.cos(2 * Math.PI * u2);
      n[k + 1] = r * Math.sin(2 * Math.PI * u2);
    }
  }

  /**
   * Advances the turbulence state to time `t` (no-op when `t` is not ahead of the current time).
   * Uses the exact OU transition `x' = a·x + √(1−a²)·N(0,1)`, `a = e^(−Δt/τ)`.
   * @param {number} t
   */
  advanceTo(t) {
    const dt = t - this.time;
    if (!(dt > 0)) return;
    this._fillNormals();
    const ou = this._ou, tau = this.channelTau, n = this._n;
    for (let k = 0; k < 6; k++) {
      const a = Math.exp(-dt / tau[k]);
      ou[k] = a * ou[k] + Math.sqrt(Math.max(0, 1 - a * a)) * n[k];
    }
    this.time = t;
  }

  /**
   * Log-law shear factor at height `agl` above ground (0 at the surface, 1 at `refHeight`).
   * @param {number} agl
   */
  shearFactor(agl) {
    const s = this.shear;
    const h = Math.min(Math.max(agl, 0), s.topHeight);
    return Math.log((h + s.roughness) / s.roughness) * this._shearNorm;
  }

  /**
   * Samples the air at a world position and time. Creates no objects; advancing turbulence draws six values
   * from the shared `createSeededRng` closure (whose uint32 state V8 may box).
   * @param {{ x: number, y: number, z: number }} pos
   * @param {number} t  Seconds; turbulence advances monotonically with it.
   * @param {WindSample} [out]
   * @returns {WindSample}
   */
  sample(pos, t, out = createWindSample()) {
    this.advanceTo(t);
    const px = pos.x, py = pos.y, pz = pos.z;
    const ground = this.heightAt(px, pz);
    const agl = Math.max(0, py - ground);
    const sh = this.shear;
    // log-law shear (same as shearFactor, inlined: scalar calls would box doubles under V8)
    const hs = Math.min(agl, sh.topHeight);
    const f = Math.log((hs + sh.roughness) / sh.roughness) * this._shearNorm;
    const wx = sh.x * f, wz = sh.z * f;

    // thermals
    let thermal = 0;
    for (let i = 0; i < this.thermals.length; i++) {
      const th = this.thermals[i];
      const rise = py - th.base;
      if (rise <= 0 || py >= th.ceiling) continue;
      const lean = rise / Math.max(th.strength, 0.5);
      const dx = px - (th.x + wx * lean);
      const dz = pz - (th.z + wz * lean);
      const r2 = (dx * dx + dz * dz) / (th.radius * th.radius);
      if (r2 > 16) continue;
      const profile = Math.exp(-r2) - 0.25 * th.compensation * r2 * Math.exp(-0.5 * r2);
      const envelope = smoothstep(0, th.rampHeight, rise) * (1 - smoothstep(th.ceiling - th.fadeDepth, th.ceiling, py));
      thermal += th.strength * profile * envelope;
    }

    // ridge (orographic) lift
    let ridge = 0;
    const rl = this.ridgeLift;
    if (rl && (sh.x !== 0 || sh.z !== 0)) {
      const e = rl.probe;
      const dhdx = (this.heightAt(px + e, pz) - this.heightAt(px - e, pz)) / (2 * e);
      const dhdz = (this.heightAt(px, pz + e) - this.heightAt(px, pz - e)) / (2 * e);
      const up = Math.max(-rl.maxRate, Math.min(rl.maxRate, (sh.x * dhdx + sh.z * dhdz) * rl.scale));
      ridge = up * Math.exp(-agl / rl.decayHeight) * Math.min(1, agl / rl.onsetHeight);
    }

    // sink over cool surfaces
    let sink = 0;
    if (this.surfaceSink) sink = -this.surfaceSink(px, pz) * Math.exp(-agl / this.surfaceSinkHeight);

    // turbulence in wind axes -> world
    const sp = Math.sqrt(sh.x * sh.x + sh.z * sh.z);
    const ax = sp > 1e-9 ? sh.x / sp : 1, az = sp > 1e-9 ? sh.z / sp : 0;
    const ou = this._ou, sg = this.channelSigma;
    const gu = ou[0] * sg[0], gv = ou[1] * sg[1], gw = ou[2] * sg[2];
    const gp = ou[3] * sg[3], gq = ou[4] * sg[4], gr = ou[5] * sg[5];

    const updraft = thermal + ridge + sink;
    const vel = out.velocity, rot = out.rotation;
    vel.x = wx + gu * ax - gv * az;
    vel.y = updraft + gw;
    vel.z = wz + gu * az + gv * ax;
    rot.x = gp * ax - gq * az;
    rot.y = gr;
    rot.z = gp * az + gq * ax;
    out.updraft = updraft;
    out.thermal = thermal;
    out.ridge = ridge;
    out.sink = sink;
    out.sigma = sg[0];
    return out;
  }
}

/**
 * @typedef {object} FlightEnvironment
 * @property {(x: number, z: number) => number} groundHeight  World ground height at (x, z).
 * @property {(y: number, out: { T: number, p: number, rho: number }) => { T: number, p: number, rho: number }} atmosphere
 * @property {(pos: { x: number, y: number, z: number }, t: number, out: WindSample) => WindSample} wind
 */

/**
 * Builds the `env` consumed by AircraftPhysics: ISA atmosphere, heightfield ground and a WindField.
 * @param {object} [opts]
 * @param {WindField} [opts.wind]  Omit for still air.
 * @param {{ sampleHeight(x: number, z: number): number } | ((x: number, z: number) => number)} [opts.ground]
 *   A HeightfieldGrid (or anything with `sampleHeight`) or a height function; defaults to flat y = 0.
 * @param {number} [opts.seaLevelY=0]  World y of mean sea level (ISA altitude = y − seaLevelY).
 * @param {number} [opts.temperatureOffset=0]  ISA deviation, kelvin (density follows at constant pressure).
 * @returns {FlightEnvironment}
 */
export function createFlightEnvironment(opts = {}) {
  const wind = opts.wind ?? null;
  const g = opts.ground;
  const groundHeight = typeof g === "function"
    ? g
    : g && typeof g.sampleHeight === "function"
      ? (x, z) => g.sampleHeight(x, z)
      : () => 0;
  const seaLevelY = opts.seaLevelY ?? 0;
  const dT = opts.temperatureOffset ?? 0;
  return {
    groundHeight,
    atmosphere(y, out) {
      isaAtmosphere(y - seaLevelY, out);
      if (dT !== 0) {
        out.T += dT;
        out.rho = out.p / (R_AIR * out.T);
      }
      return out;
    },
    wind(pos, t, out) {
      if (wind) return wind.sample(pos, t, out);
      out.velocity.set(0, 0, 0);
      out.rotation.set(0, 0, 0);
      out.updraft = out.thermal = out.ridge = out.sink = out.sigma = 0;
      return out;
    },
  };
}
