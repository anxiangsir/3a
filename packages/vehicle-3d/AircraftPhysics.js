// Six-degree-of-freedom fixed-wing flight model: a lifting-line wing of horseshoe vortices (with a
// mirror-image vortex system for ground effect), a separation-based section stall model, tail surfaces
// flying in the wing's own wake, fuselage crossflow and Munk moments, a power/thrust-limited propulsor,
// and spring-damper ground contacts. Fixed-substep, allocation-free, deterministic.
//
// Portions ported from lauramionel/cayley-flight-simulator js/fdm.js — MIT, Copyright (c) 2026 Lionel Mora
// (preset geometry adapted from the same repository's js/aircraft/ask21.js and js/aircraft/c172s.js)
//
// Aircraft definitions are given in aerospace body axes: x forward, y right, z down, metres from the CG.
// State is exposed in three.js conventions: world +Y up; the body's local frame has +Z forward,
// +Y up and +X left (so `quaternion` orients a model that faces +Z).
import * as THREE from "three";
import { createWindSample, isaAtmosphere } from "./WindField.js";

const G = 9.80665;
const D2R = Math.PI / 180;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sq = (x) => x * x;
const sat = (x) => (x < -1 ? -1 : x > 1 ? 1 : x);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

function lerpTable(tab, x) {
  if (x <= tab[0][0]) return tab[0][1];
  for (let i = 1; i < tab.length; i++) {
    if (x <= tab[i][0]) return tab[i - 1][1] + (tab[i][1] - tab[i - 1][1]) * (x - tab[i - 1][0]) / (tab[i][0] - tab[i - 1][0]);
  }
  return tab[tab.length - 1][1];
}

// Separation model: lift = a·α·((1+√f)/2)², f = attached fraction of the chord. kappa is the peak of
// that curve in units of a·α_stall, so a strip's stall angle can be set from its clmax.
const _kappa = new Map();
function kappa(sepW) {
  let k = _kappa.get(sepW);
  if (k === undefined) {
    k = 0;
    for (let t = 0.2; t < 1.6; t += 0.0005) {
      const f = 0.5 * (1 - Math.tanh((t - 1) / sepW));
      k = Math.max(k, t * sq((1 + Math.sqrt(f)) / 2));
    }
    _kappa.set(sepW, k);
  }
  return k;
}

// Section lift: follows the attached-flow line until the flow separates (f 1 → 0), then blends into
// flat-plate behaviour at large angles.
const _sec = { cl: 0, f: 1, t: 0 };
function section(aeff, a, clmaxP, clmaxN, sepW, kap) {
  const aStall = (aeff >= 0 ? clmaxP : clmaxN) / (a * kap);
  const t = Math.abs(aeff) / aStall;
  const f = 0.5 * (1 - Math.tanh((t - 1) / sepW));
  let cl = a * aeff * sq((1 + Math.sqrt(f)) / 2);
  const aa = Math.abs(aeff);
  if (aa > 0.42) {
    const m = smooth(0.42, 0.78, aa);
    cl = cl * (1 - m) + 1.05 * Math.sin(2 * aeff) * m;
  }
  _sec.cl = cl;
  _sec.f = f;
  _sec.t = t;
}

// Velocity induced at P by a semi-infinite vortex leg leaving A along unit d, per unit circulation and
// without the 1/4π. core2 softens the filament.
const _v = new Float64Array(3);
function legVel(ax, ay, az, dx, dy, dz, px, py, pz, core2) {
  const rx = px - ax, ry = py - ay, rz = pz - az;
  const rm = Math.sqrt(rx * rx + ry * ry + rz * rz);
  const k = 1 / (rm * (rm - (dx * rx + dy * ry + dz * rz)) + 0.5 * core2 + 1e-9);
  _v[0] = (dy * rz - dz * ry) * k;
  _v[1] = (dz * rx - dx * rz) * k;
  _v[2] = (dx * ry - dy * rx) * k;
}
// ...and by a straight bound segment A → B.
function segVel(ax, ay, az, bx, by, bz, px, py, pz, core2) {
  const r1x = px - ax, r1y = py - ay, r1z = pz - az, r2x = px - bx, r2y = py - by, r2z = pz - bz;
  const m1 = Math.sqrt(r1x * r1x + r1y * r1y + r1z * r1z), m2 = Math.sqrt(r2x * r2x + r2y * r2y + r2z * r2z);
  const k = (m1 + m2) / (m1 * m2 * (m1 * m2 + r1x * r2x + r1y * r2y + r1z * r2z) + core2 * (m1 + m2) + 1e-9);
  _v[0] = (r1y * r2z - r1z * r2y) * k;
  _v[1] = (r1z * r2x - r1x * r2z) * k;
  _v[2] = (r1x * r2y - r1y * r2x) * k;
}

// ---- the wing: a lifting line of horseshoe vortices, one per strip. Each strip's bound vortex sheds a
// trailing pair and every strip flies in the downwash of all the others.
function buildWing(d) {
  const N = d.strips ?? 40, half = d.span / 2, dy = d.span / N, sec = d.section;
  const a2d = 2 * Math.PI * (sec.slope ?? 1);
  let area = 0;
  for (let i = 0; i < N; i++) area += lerpTable(d.chord, Math.abs(-half + (i + 0.5) * dy)) * dy;
  const cs = d.area / area;
  const F = () => new Float64Array(N);
  const W = {
    n: N, dy, a2d, sep: sec.sep, kap: kappa(sec.sep),
    S: F(), x: F(), y: F(), z: F(), chord: F(), cx: F(), cz: F(), nx: F(), ny: F(), nz: F(),
    alpha0: F(), clmax: F(), ail: F(), spoil: F(),
    ex: new Float64Array(N + 1), ey: new Float64Array(N + 1), ez: new Float64Array(N + 1),
    A: new Float64Array(N * N), Aimg: new Float64Array(N * N), hasImage: false,
    gamma: F(), wi: F(), lu: F(), lv: F(), lw: F(), a0: F(), cmx: F(), f: F(), cl: F(), tmp: F(),
    edge: new Float64Array(N + 1), shed: new Float64Array(N + 1), relax: 0.1,
  };
  const dihedral = d.dihedral ?? 0;
  const dihAt = (y, v) => (typeof v === "number" ? v : lerpTable(v, Math.abs(y)));
  const zAt = (y) => {
    let z = d.z;
    const n = 24, ay = Math.abs(y);
    for (let k = 0; k < n; k++) z -= Math.tan(dihAt((k + 0.5) * ay / n, dihedral) * D2R) * ay / n;
    return z;
  };
  const overlap = (y0, y1, part) => (part ? Math.max(0, Math.min(y1, part.y1) - Math.max(y0, part.y0)) / (y1 - y0) : 0);
  for (let e = 0; e <= N; e++) {
    const y = -half + e * dy;
    W.ex[e] = d.x; W.ey[e] = y; W.ez[e] = zAt(y);
  }
  for (let i = 0; i < N; i++) {
    const y = -half + (i + 0.5) * dy, ay = Math.abs(y), side = Math.sign(y);
    const inc = (d.twist ? lerpTable(d.twist, ay) : 0) * D2R;
    const dih = dihAt(ay, d.dihedralEff ?? dihedral) * D2R;
    const nx = -Math.sin(inc), ny = -side * Math.sin(dih), nz = -Math.cos(inc) * Math.cos(dih);
    const nl = Math.hypot(nx, ny, nz);
    W.x[i] = d.x; W.y[i] = y; W.z[i] = zAt(y);
    W.chord[i] = lerpTable(d.chord, ay) * cs;
    W.S[i] = W.chord[i] * dy;
    W.cx[i] = Math.cos(inc); W.cz[i] = -Math.sin(inc);
    W.nx[i] = nx / nl; W.ny[i] = ny / nl; W.nz[i] = nz / nl;
    W.alpha0[i] = (sec.alpha0 ?? 0) * D2R;
    W.clmax[i] = sec.clmax[0] + (sec.clmax[1] - sec.clmax[0]) * (ay / half);
    W.ail[i] = side * overlap(ay - dy / 2, ay + dy / 2, d.aileron);
    W.spoil[i] = overlap(ay - dy / 2, ay + dy / 2, d.spoiler);
  }
  // downwash at strip i per unit circulation on strip j: its two trailing legs
  let rowMax = 0;
  for (let i = 0; i < N; i++) {
    let row = 0;
    for (let j = 0; j < N; j++) {
      legVel(W.ex[j + 1], W.ey[j + 1], W.ez[j + 1], -1, 0, 0, W.x[i], W.y[i], W.z[i], 0);
      const right = _v[2];
      legVel(W.ex[j], W.ey[j], W.ez[j], -1, 0, 0, W.x[i], W.y[i], W.z[i], 0);
      W.A[i * N + j] = (right - _v[2]) / (4 * Math.PI);
      row += Math.abs(0.5 * W.chord[i] * a2d * W.A[i * N + j]);
    }
    rowMax = Math.max(rowMax, row);
  }
  W.relax = 1.5 / (1 + rowMax); // the largest step the circulation iteration stays stable with
  return W;
}

// ---- tail: strips with finite-span lift slopes, flying in the wing's wake
function buildTail(def) {
  const els = [], h = def.htail, v = def.fin;
  const mk = (r, S, ch, c, n, a, clmax, kInd, elev, rud) => ({
    rx: r[0], ry: r[1], rz: r[2], S, chord: ch,
    cx: c[0], cy: c[1], cz: c[2], nx: n[0], ny: n[1], nz: n[2],
    a, clmax, cd0: 0.0085, kInd, kap: kappa(0.14), elev, rud,
    wake: new Float64Array(3), f: 1, cl: 0,
  });
  if (h) {
    const ARh = sq(2 * h.halfSpan) / h.area, a0h = 2 * Math.PI * (h.slope ?? 1);
    const aH = a0h / (1 + a0h / (Math.PI * h.e * ARh));
    const hChord = (y) => h.chord[0] + (h.chord[1] - h.chord[0]) * (y / h.halfSpan), dyh = h.halfSpan / 4;
    let hs = 0;
    for (let k = 0; k < 4; k++) hs += 2 * hChord((k + 0.5) * dyh) * dyh;
    const inc = (h.incidence ?? 0) * D2R;
    for (const side of [-1, 1]) {
      for (let k = 0; k < 4; k++) {
        const y = (k + 0.5) * dyh, ch = hChord(y);
        els.push(mk(
          [h.xLE - (y / h.halfSpan) * (h.sweep ?? 0) - 0.25 * ch, side * y, h.z], ch * dyh * h.area / hs, ch,
          [Math.cos(inc), 0, -Math.sin(inc)], [-Math.sin(inc), 0, -Math.cos(inc)],
          aH, h.clmax, 1 / (Math.PI * h.e * ARh), h.tau, 0,
        ));
      }
    }
  }
  if (v) {
    const vChord = (t) => v.chord[0] + (v.chord[1] - v.chord[0]) * t, dh = (v.h1 - v.h0) / 4;
    let vs = 0;
    for (let k = 0; k < 4; k++) vs += vChord((k + 0.5) / 4) * dh;
    for (let k = 0; k < 4; k++) {
      const t = (k + 0.5) / 4, hh = v.h0 + t * (v.h1 - v.h0), ch = vChord(t);
      els.push(mk(
        [v.xLE - t * (v.sweep ?? 0) - 0.25 * ch, 0, -hh], ch * dh * v.area / vs, ch,
        [1, 0, 0], [0, 1, 0], v.a, v.clmax, 1 / (Math.PI * 0.8 * 2.3), 0, v.tau,
      ));
    }
  }
  return els;
}

/**
 * Ready-made aircraft definitions. Geometry in body axes (x forward, y right, z down, metres from CG),
 * angles in degrees. `reference` carries handbook figures the model is checked against.
 */
export const AIRCRAFT_PRESETS = {
  /** Light single-engine high-wing trainer (Cessna 172S class, 180 hp). */
  lightSingle: {
    name: "Light single (172-class)",
    mass: 1037,
    inertia: { Ixx: 1285, Iyy: 1825, Izz: 2667 },
    wing: {
      span: 11.0, area: 16.17, x: 0.045, z: -0.85, strips: 40,
      chord: [[0, 1.63], [2.6, 1.63], [5.5, 1.13]],
      twist: [[0, 1.5], [5.5, -1.5]],
      dihedral: 1.73, dihedralEff: 4.2,
      section: { slope: 0.97, alpha0: -2.6, clmax: [1.46, 1.52], clmin: 1.0, sep: 0.26, cd0: 0.0078, k: 0.019, clmd: 0.3, cm0: -0.045 },
      aileron: { y0: 2.62, y1: 5.0, tau: 0.36, up: 20, down: 15 },
    },
    htail: { xLE: -4.08, sweep: 0.32, z: -0.12, halfSpan: 1.72, chord: [1.25, 0.75], area: 3.35, incidence: -2.2, e: 0.85, slope: 0.95, clmax: 1.15, tau: 0.60 },
    fin: { xLE: -3.62, sweep: 1.05, h0: 0.28, h1: 1.78, chord: [1.55, 0.70], area: 1.73, a: 2.15, clmax: 1.2, tau: 0.66 },
    controls: { elevUp: 28, elevDown: 23, trim: 11, rudder: 17, steer: 18 },
    body: {
      stations: [[1.7, 0.6, 0.60, 0.85], [1.1, 0.6, 0.80, 1.05], [0.45, 0.7, 1.25, 1.17], [-0.3, 0.8, 1.36, 1.18], [-1.1, 0.8, 1.25, 1.12], [-2.0, 1.0, 0.80, 0.80], [-3.1, 1.2, 0.58, 0.50], [-4.4, 1.4, 0.40, 0.25]],
      munkYaw: 1.9, munkPitch: 1.5, cda: 0.275,
    },
    parts: [
      { r: [1.27, 0, 0.95], cda: 0.030 }, { r: [-0.40, -1.27, 0.95], cda: 0.035 }, { r: [-0.40, 1.27, 0.95], cda: 0.035 },
      { r: [0.0, -1.6, -0.25], cda: 0.020 }, { r: [0.0, 1.6, -0.25], cda: 0.020 },
    ],
    engine: { power: 134000, staticThrust: 2600, efficiency: 0.8, hub: [2.0, -0.05], idleDragArea: 0.35 },
    contacts: [
      { name: "nose", r: [1.27, 0, 1.20], k: 32000, c: 3000, wheel: true, steer: 1 },
      { name: "left", r: [-0.40, -1.27, 1.21], k: 46000, c: 4200, wheel: true, brake: true },
      { name: "right", r: [-0.40, 1.27, 1.21], k: 46000, c: 4200, wheel: true, brake: true },
      { name: "belly", r: [0.3, 0, 0.55], k: 60000, c: 6000 },
      { name: "tail", r: [-5.0, 0, 0.12], k: 60000, c: 6000 },
      { name: "tipL", r: [0.1, -5.5, -1.0], k: 60000, c: 6000 },
      { name: "tipR", r: [0.1, 5.5, -1.0], k: 60000, c: 6000 },
      { name: "fin", r: [-5.2, 0, -1.65], k: 60000, c: 6000 },
    ],
    reference: { glideRatio: 9, bestGlideSpeed: 35, stallSpeed: 27 },
  },
  /** Two-seat training sailplane (ASK 21 class, 600 kg, best glide 34 at 90 km/h). */
  sailplane: {
    name: "Sailplane (ASK 21-class)",
    mass: 600,
    inertia: { Ixx: 2098, Iyy: 1510, Izz: 3665 },
    wing: {
      span: 17.0, area: 17.95, x: 0.06, z: -0.15, strips: 40,
      chord: [[0, 1.50], [5.2, 1.00], [8.5, 0.50]],
      twist: [[0, 2.0], [8.5, 0.0]],
      dihedral: 4, dihedralEff: 4,
      section: { slope: 1.0, alpha0: -3.5, clmax: [1.40, 1.36], clmin: 0.8, sep: 0.26, cd0: 0.0065, k: 0.005, clmd: 0.6, cm0: -0.10 },
      aileron: { y0: 5.2, y1: 8.0, tau: 0.42, up: 26.5, down: 10.8 },
      spoiler: { y0: 2.78, y1: 4.13, dAlpha0: 5.3, dCd: 0.46, dClmax: 0.6 },
    },
    htail: { xLE: -4.63, sweep: 0.12, z: -1.40, halfSpan: 1.55, chord: [0.72, 0.52], area: 1.92, incidence: 0, e: 0.85, slope: 0.95, clmax: 1.15, tau: 0.53 },
    fin: { xLE: -4.23, sweep: 0.30, h0: 0.03, h1: 1.40, chord: [1.17, 0.80], area: 1.357, a: 2.66, clmax: 1.2, tau: 0.55 },
    controls: { elevUp: 22.5, elevDown: 16.3, trim: 10, rudder: 28, steer: 0 },
    body: {
      stations: [[2.55, 0.8, 0.55, 0.50], [1.75, 0.8, 0.95, 0.72], [0.95, 0.8, 1.10, 0.76], [0.15, 0.8, 1.05, 0.72], [-0.65, 0.8, 0.75, 0.55], [-1.75, 1.4, 0.40, 0.32], [-3.15, 1.4, 0.30, 0.24], [-4.55, 1.4, 0.28, 0.18]],
      munkYaw: 0.65, munkPitch: 0.55, cda: 0.035,
    },
    parts: [{ r: [-0.27, 0, 0.50], cda: 0.008 }, { r: [2.00, 0, 0.45], cda: 0.004 }],
    engine: null,
    contacts: [
      { name: "nose", r: [2.00, 0, 0.57], k: 60000, c: 2500, wheel: true },
      { name: "main", r: [-0.27, 0, 0.67], k: 90000, c: 6300, wheel: true, brake: true },
      { name: "tailwheel", r: [-4.90, 0, 0.35], k: 40000, c: 2000, wheel: true },
      { name: "tipL", r: [0.0, -8.5, -0.64], k: 30000, c: 3000 },
      { name: "tipR", r: [0.0, 8.5, -0.64], k: 30000, c: 3000 },
      { name: "belly", r: [1.0, 0, 0.47], k: 60000, c: 6000 },
      { name: "fin", r: [-5.3, 0, -1.45], k: 60000, c: 6000 },
    ],
    reference: { glideRatio: 34, bestGlideSpeed: 25.2, stallSpeed: 20.6 },
  },
};

/**
 * @typedef {object} AircraftControls
 * @property {number} [pitch]  −1..1, + = pull (nose up).
 * @property {number} [roll]  −1..1, + = right wing down.
 * @property {number} [yaw]  −1..1, + = right pedal (also steers steerable wheels).
 * @property {number} [trim]  −1..1, + = nose-up trim.
 * @property {number} [throttle]  0..1.
 * @property {number} [airbrake]  0..1, spoilers / airbrakes.
 * @property {number} [brake]  0..1, wheel brakes.
 */

/**
 * @typedef {object} AircraftOutput
 * @property {number} alpha  Angle of attack, rad (atan2(w, u), full ±π range).
 * @property {number} beta  Sideslip, rad.
 * @property {number} airspeed  True airspeed, m/s.
 * @property {number} indicatedAirspeed  Equivalent airspeed √σ·u, m/s.
 * @property {number} lift  Aerodynamic force normal to the airflow, N.
 * @property {number} drag  Aerodynamic force against the airflow, N.
 * @property {number} liftCoefficient  Whole-aircraft CL on wing area.
 * @property {number} dragCoefficient  Whole-aircraft CD on wing area.
 * @property {number} thrust  N.
 * @property {number} stallFraction  Fraction of wing area with separated flow (0..1, continuous).
 * @property {boolean} stalled  ≥ 25 % of the wing area is past its stall angle.
 * @property {boolean} onGround  Any contact loaded.
 * @property {boolean} touchdown  The aircraft went from airborne to loaded contact during the last `step`.
 * @property {number} touchdownSpeed  Descent speed at the last touchdown, m/s.
 * @property {number} groundLoad  Sum of contact normal forces, N.
 * @property {number} agl  CG height above ground, m.
 * @property {number} verticalSpeed  World vertical speed, m/s.
 * @property {number} gLoad  Body-axis normal load factor.
 * @property {number} pitch  rad, + nose up.
 * @property {number} roll  rad, + right wing down.
 * @property {number} heading  rad, yaw about +Y (0 = facing +Z).
 * @property {number} rho  Air density, kg/m³.
 */

/**
 * @typedef {object} WingSample
 * @property {number} CL
 * @property {number} CD  Wing profile + induced drag coefficient.
 * @property {number} CDi  Induced drag coefficient (Kutta–Joukowski on the converged circulation).
 * @property {number} stallFraction
 * @property {boolean} stalled
 */

const _euler = new THREE.Euler();

/**
 * Data-driven 6-DOF fixed-wing aircraft. Construct with a definition (see {@link AIRCRAFT_PRESETS}) and an
 * optional environment (see `createFlightEnvironment` in WindField.js). Call `step(dt, controls)` each frame;
 * it integrates in fixed substeps (`substep`, default 1/120 s) so results do not depend on the frame rate.
 */
export class AircraftPhysics {
  /**
   * @param {object} def  Aircraft definition (same shape as the entries in {@link AIRCRAFT_PRESETS}).
   * @param {Partial<import("./WindField.js").FlightEnvironment>} [env]
   * @param {{ substep?: number, maxSubsteps?: number }} [opts]
   */
  constructor(def, env = {}, opts = {}) {
    this.def = def;
    this.env = {
      groundHeight: env.groundHeight ?? (() => 0),
      atmosphere: env.atmosphere ?? ((y, out) => isaAtmosphere(y, out)),
      wind: env.wind ?? ((_p, _t, out) => out),
    };
    this.wing = buildWing(def.wing);
    this.tail = buildTail(def);
    this.stations = (def.body?.stations ?? []).map(([x, len, depth, width]) => ({ x, side: len * depth, plan: len * width }));
    this.parts = def.parts ?? [];
    this.contacts = def.contacts ?? [];
    this.mass = def.mass;
    this.S = def.wing.area;
    this.span = def.wing.span;
    this.aspectRatio = sq(def.wing.span) / def.wing.area;
    /** Fixed integration step, seconds. */
    this.substep = opts.substep ?? 1 / 120;
    /** Upper bound on substeps per `step` call (excess time is dropped). */
    this.maxSubsteps = opts.maxSubsteps ?? 16;

    /** World CG position. */
    this.position = new THREE.Vector3();
    /** World velocity, m/s. */
    this.velocity = new THREE.Vector3();
    /** Body → world orientation (body local frame: +Z forward, +Y up, +X left). */
    this.quaternion = new THREE.Quaternion();
    /** Body angular velocity in the local frame (+Z forward, +Y up, +X left), rad/s. */
    this.angularVelocity = new THREE.Vector3();
    this.time = 0;

    this._acc = 0;
    this._tick = 0;
    this._wasAir = true;
    this._noControls = { pitch: 0, roll: 0, yaw: 0, trim: 0, throttle: 0, airbrake: 0, brake: 0 };
    this._atm = { T: 288.15, p: 101325, rho: 1.225 };
    this._wind = createWindSample();
    this._gSave = new Float64Array(this.wing.n);
    this._F = new Float64Array(6);
    /** Scalar scratch shared by the solver helpers (doubles passed as arguments or return values would be
     *  boxed by V8): 0..2 world-down, 3..5 wake direction (body axes), 6 agl, 7 airspeed, 8 wake dt,
     *  9 rho, 10 airbrake, 11 ground-image flag, 12 separated wing area, 13 stalled wing area. */
    this._k = new Float64Array(14);
    this.contactLoads = new Float64Array(this.contacts.length);

    /** @type {AircraftOutput} */
    this.out = {
      alpha: 0, beta: 0, airspeed: 0, indicatedAirspeed: 0, lift: 0, drag: 0, liftCoefficient: 0, dragCoefficient: 0,
      thrust: 0, stallFraction: 0, stalled: false, onGround: false, touchdown: false, touchdownSpeed: 0, groundLoad: 0,
      agl: 0, verticalSpeed: 0, gLoad: 1, pitch: 0, roll: 0, heading: 0, rho: 1.225,
    };
  }

  /**
   * Places the aircraft and clears the wake, accumulator and clock.
   * @param {object} [o]
   * @param {{ x: number, y: number, z: number }} [o.position]
   * @param {number} [o.heading=0]  Yaw about +Y, rad (0 faces +Z).
   * @param {number} [o.pitch=0]  rad, + nose up.
   * @param {number} [o.roll=0]  rad, + right wing down.
   * @param {number} [o.speed=0]  Initial speed along the nose, m/s (ignored if `velocity` is given).
   * @param {{ x: number, y: number, z: number }} [o.velocity]
   */
  reset(o = {}) {
    if (o.position) this.position.set(o.position.x, o.position.y, o.position.z);
    _euler.set(-(o.pitch ?? 0), o.heading ?? 0, o.roll ?? 0, "YXZ");
    this.quaternion.setFromEuler(_euler);
    if (o.velocity) this.velocity.set(o.velocity.x, o.velocity.y, o.velocity.z);
    else this.velocity.set(0, 0, o.speed ?? 0).applyQuaternion(this.quaternion);
    this.angularVelocity.set(0, 0, 0);
    this.wing.gamma.fill(0);
    this.wing.Aimg.fill(0);
    this.wing.hasImage = false;
    for (const el of this.tail) el.wake.fill(0);
    this._acc = 0;
    this._tick = 0;
    this.time = 0;
    this._wasAir = true;
    this.out.touchdown = false;
    return this;
  }

  /**
   * Advances the simulation by `dt` seconds in fixed substeps. Creates no objects; the only possible heap
   * traffic is V8 boxing scalars passed to the env callbacks (`groundHeight` per loaded contact).
   * @param {number} dt
   * @param {AircraftControls} [controls]
   * @returns {AircraftOutput}
   */
  step(dt, controls) {
    const c = controls ?? this._noControls;
    const h = this.substep;
    this.out.touchdown = false;
    this._acc += dt > 0 ? dt : 0;
    let n = 0;
    while (this._acc >= h - 1e-9) {
      if (n >= this.maxSubsteps) {
        this._acc = 0;
        break;
      }
      this._substep(c);
      this._acc -= h;
      n++;
    }
    return this.out;
  }

  // Recomputes the ground-effect image downwash matrix. Inputs come through the scratch array `_k`
  // (scalars passed as call arguments would be boxed by V8): world-down in body axes `_k[0..2]`,
  // wake direction in body axes `_k[3..5]`, CG height above ground `_k[6]`.
  _buildImage() {
    const W = this.wing, N = W.n, Aimg = W.Aimg, K = this._k;
    const gx = K[0], gy = K[1], gz = K[2], dx = K[3], dy = K[4], dz = K[5], agl = K[6];
    const ddg = dx * gx + dy * gy + dz * gz;
    const dix = dx - 2 * ddg * gx, diy = dy - 2 * ddg * gy, diz = dz - 2 * ddg * gz;
    for (let i = 0; i < N; i++) {
      for (let e = 0; e <= N; e++) {
        const hh = Math.max(agl - (W.ex[e] * gx + W.ey[e] * gy + W.ez[e] * gz), 0.2);
        legVel(W.ex[e] + 2 * hh * gx, W.ey[e] + 2 * hh * gy, W.ez[e] + 2 * hh * gz, dix, diy, diz, W.x[i], W.y[i], W.z[i], 0);
        W.edge[e] = _v[2];
      }
      for (let j = 0; j < N; j++) Aimg[i * N + j] = -(W.edge[j + 1] - W.edge[j]) / (4 * Math.PI);
    }
    W.hasImage = true;
  }

  // Velocity the wing's vortex system (trailing legs along the airflow, bound segments, and their
  // ground images when `_k[11]` is set) induces at each tail strip, relaxed with the wake's travel time.
  // Reads `_k`: 0..2 world-down (body), 3..5 wake direction (body), 6 agl, 7 airspeed, 8 elapsed time.
  _tailWake() {
    const W = this.wing, N = W.n, Gm = W.gamma, els = this.tail, K = this._k;
    const gx = K[0], gy = K[1], gz = K[2], dx = K[3], dy = K[4], dz = K[5], agl = K[6], V = K[7], dtw = K[8];
    const mirror = K[11] > 0, xw = this.def.wing.x;
    const ddg = dx * gx + dy * gy + dz * gz;
    const dix = dx - 2 * ddg * gx, diy = dy - 2 * ddg * gy, diz = dz - 2 * ddg * gz;
    const shed = W.shed;
    for (let e = 0; e <= N; e++) shed[e] = (e > 0 ? Gm[e - 1] : 0) - (e < N ? Gm[e] : 0);
    const CORE2 = 0.12, k4 = 1 / (4 * Math.PI);
    for (let k = 0; k < els.length; k++) {
      const el = els[k], px = el.rx, py = el.ry, pz = el.rz;
      let sx = 0, sy = 0, sz = 0;
      for (let e = 0; e <= N; e++) {
        const g = shed[e];
        legVel(W.ex[e], W.ey[e], W.ez[e], dx, dy, dz, px, py, pz, CORE2);
        sx += g * _v[0]; sy += g * _v[1]; sz += g * _v[2];
        if (e < N) {
          segVel(W.ex[e], W.ey[e], W.ez[e], W.ex[e + 1], W.ey[e + 1], W.ez[e + 1], px, py, pz, CORE2);
          sx += Gm[e] * _v[0]; sy += Gm[e] * _v[1]; sz += Gm[e] * _v[2];
        }
        if (mirror) {
          const hh = Math.max(agl - (W.ex[e] * gx + W.ey[e] * gy + W.ez[e] * gz), 0.2);
          legVel(W.ex[e] + 2 * hh * gx, W.ey[e] + 2 * hh * gy, W.ez[e] + 2 * hh * gz, dix, diy, diz, px, py, pz, CORE2);
          sx -= g * _v[0]; sy -= g * _v[1]; sz -= g * _v[2];
        }
      }
      // the wake takes time to arrive
      const lag = Math.min(1, dtw * Math.max(V, 6) / Math.max(1, xw - px));
      el.wake[0] += (sx * k4 - el.wake[0]) * lag;
      el.wake[1] += (sy * k4 - el.wake[1]) * lag;
      el.wake[2] += (sz * k4 - el.wake[2]) * lag;
    }
  }

  // Circulation: relax every strip toward the lift its section makes in the downwash of all the others.
  // Runs up to `passes` updates (stopping early once the largest change falls below `tol`) and leaves
  // `wi` consistent with the final circulation.
  _relax(passes, tol = 0) {
    const W = this.wing, N = W.n, Gm = W.gamma, A = W.A, Aimg = W.Aimg, hasImg = W.hasImage, relax = W.relax;
    const clmin = this.def.wing.section.clmin;
    let maxD = Infinity;
    for (let it = 0; ; it++) {
      for (let i = 0; i < N; i++) {
        let acc = 0;
        const row = i * N;
        if (hasImg) for (let j = 0; j < N; j++) acc += (A[row + j] + Aimg[row + j]) * Gm[j];
        else for (let j = 0; j < N; j++) acc += A[row + j] * Gm[j];
        W.wi[i] = acc;
      }
      if (it === passes || maxD < tol) break;
      maxD = 0;
      for (let i = 0; i < N; i++) {
        const vz = W.lw[i] - W.wi[i];
        const vc = W.lu[i] * W.cx[i] + vz * W.cz[i];
        const vn = W.lu[i] * W.nx[i] + W.lv[i] * W.ny[i] + vz * W.nz[i];
        section(Math.atan2(-vn, vc) - W.a0[i], W.a2d, W.cmx[i], clmin, W.sep, W.kap);
        const d = relax * (0.5 * Math.sqrt(vc * vc + vn * vn) * W.chord[i] * _sec.cl - Gm[i]);
        Gm[i] += d;
        if (Math.abs(d) > maxD) maxD = Math.abs(d);
        W.f[i] = _sec.f;
      }
      // separated flow smears its circulation along the span instead of holding sharp cells
      for (let i = 0; i < N; i++) {
        const sep = 1 - W.f[i];
        W.tmp[i] = sep > 0.02 ? Gm[i] + 0.22 * sep * (Gm[i > 0 ? i - 1 : 0] - 2 * Gm[i] + Gm[i < N - 1 ? i + 1 : N - 1]) : Gm[i];
      }
      Gm.set(W.tmp);
    }
  }

  // Wing strip forces and moments in body axes, accumulated into this._F. Reads air density `_k[9]` and
  // airbrake deflection `_k[10]`; writes separated area to `_k[12]` and stalled (f < 0.5) area to `_k[13]`.
  _wingForces() {
    const W = this.wing, N = W.n, WD = this.def.wing, SEC = WD.section, F = this._F;
    const rho = this._k[9], spoil = this._k[10];
    const spCd = WD.spoiler ? WD.spoiler.dCd : 0;
    let sepS = 0, stallS = 0;
    for (let i = 0; i < N; i++) {
      const rx = W.x[i], ry = W.y[i], rz = W.z[i];
      const cx = W.cx[i], cz = W.cz[i], nx = W.nx[i], ny = W.ny[i], nz = W.nz[i];
      const vz = W.lw[i] - W.wi[i];
      const vc = W.lu[i] * cx + vz * cz;
      const vn = W.lu[i] * nx + W.lv[i] * ny + vz * nz;
      const q2 = vc * vc + vn * vn;
      if (q2 < 1e-3) { W.f[i] = 1; W.cl[i] = 0; continue; }
      const al = Math.atan2(-vn, vc);
      const aeff = al - W.a0[i];
      section(aeff, W.a2d, W.cmx[i], SEC.clmin, W.sep, W.kap);
      const cl = _sec.cl, f = _sec.f;
      // Profile drag only: the drag due to lift is the tilt of the lift vector in the downwash.
      const cd = SEC.cd0 + SEC.k * f * sq(cl - SEC.clmd) + W.spoil[i] * spoil * spCd + (1 - f) * 1.8 * sq(Math.sin(aeff));
      const cm = SEC.cm0 - (1 - f) * 0.10 * Math.sign(aeff);
      const qS = 0.5 * rho * q2 * W.S[i];
      const sa = Math.sin(al), ca = Math.cos(al);
      const L = qS * cl, Dg = qS * cd;
      const fx = L * (sa * cx + ca * nx) - Dg * (ca * cx - sa * nx);
      const fy = L * (ca * ny) - Dg * (-sa * ny);
      const fz = L * (sa * cz + ca * nz) - Dg * (ca * cz - sa * nz);
      F[0] += fx; F[1] += fy; F[2] += fz;
      F[3] += ry * fz - rz * fy;
      F[4] += rz * fx - rx * fz + qS * W.chord[i] * cm;
      F[5] += rx * fy - ry * fx;
      sepS += (1 - f) * W.S[i];
      if (f < 0.5) stallS += W.S[i];
      W.f[i] = f; W.cl[i] = cl;
    }
    this._k[12] = sepS;
    this._k[13] = stallS;
  }

  /**
   * Steady-state wing-alone coefficients at a given angle of attack (converged lifting-line solve).
   * Leaves the dynamic state untouched.
   * @param {number} alpha  rad (geometric, body x-axis to the airflow).
   * @param {WingSample} [out]
   * @param {{ beta?: number, airspeed?: number, heightAboveGround?: number, rho?: number }} [opts]
   *   `heightAboveGround` is the wing-root height for the ground-effect image (flight path parallel to the ground).
   * @returns {WingSample}
   */
  sampleWing(alpha, out = { CL: 0, CD: 0, CDi: 0, stallFraction: 0, stalled: false }, opts = {}) {
    const W = this.wing, N = W.n, WD = this.def.wing, F = this._F;
    const V = opts.airspeed ?? 30, beta = opts.beta ?? 0, rho = opts.rho ?? 1.225;
    const hg = opts.heightAboveGround ?? Infinity;
    const ca = Math.cos(alpha), sa = Math.sin(alpha), cb = Math.cos(beta);
    const u = V * ca * cb, v = V * Math.sin(beta), w = V * sa * cb;
    this._gSave.set(W.gamma);
    const hadImage = W.hasImage;
    if (hadImage) (this._imgSave ??= new Float64Array(N * N)).set(W.Aimg);
    for (let i = 0; i < N; i++) {
      W.lu[i] = u; W.lv[i] = v; W.lw[i] = w;
      W.a0[i] = W.alpha0[i];
      W.cmx[i] = W.clmax[i];
    }
    W.hasImage = false;
    const K = this._k;
    if (Number.isFinite(hg)) {
      const gx = -sa, gz = ca;
      K[0] = gx; K[1] = 0; K[2] = gz; K[3] = -u / V; K[4] = -v / V; K[5] = -w / V;
      K[6] = hg + (WD.x * gx + WD.z * gz);
      this._buildImage();
    }
    W.gamma.fill(0);
    this._relax(20000, 1e-10 * V);
    F.fill(0);
    K[9] = rho; K[10] = 0;
    this._wingForces();
    const sepS = K[12];
    let di = 0;
    for (let i = 0; i < N; i++) di += W.gamma[i] * W.wi[i] * W.dy;
    // lift normal to the airflow in the plane of symmetry, drag against it
    const vx = u / V, vy = v / V, vz = w / V;
    const ln = Math.sqrt(vx * vx + vz * vz) || 1;
    const qS = 0.5 * rho * V * V * this.S;
    out.CL = (F[0] * vz - F[2] * vx) / ln / qS;
    out.CD = -(F[0] * vx + F[1] * vy + F[2] * vz) / qS;
    out.CDi = 2 * di / (V * V * this.S);
    out.stallFraction = sepS / this.S;
    out.stalled = K[13] >= 0.25 * this.S;
    W.gamma.set(this._gSave);
    if (hadImage) W.Aimg.set(this._imgSave);
    else if (W.hasImage) W.Aimg.fill(0);
    W.hasImage = hadImage;
    return out;
  }

  _substep(c) {
    const h = this.substep;
    const def = this.def, WD = def.wing, SEC = WD.section, CTL = def.controls, env = this.env, o = this.out;
    const pos = this.position, vel = this.velocity, qt = this.quaternion, wL = this.angularVelocity;
    const qx = qt.x, qy = qt.y, qz = qt.z, qw = qt.w;
    // local → world columns; aero body axes: x = local +Z, y = local −X, z = local −Y
    const exX = 2 * (qx * qz + qw * qy), exY = 2 * (qy * qz - qw * qx), exZ = 1 - 2 * (qx * qx + qy * qy);
    const eyX = -(1 - 2 * (qy * qy + qz * qz)), eyY = -2 * (qx * qy + qw * qz), eyZ = -2 * (qx * qz - qw * qy);
    const ezX = -2 * (qx * qy - qw * qz), ezY = -(1 - 2 * (qx * qx + qz * qz)), ezZ = -2 * (qy * qz + qw * qx);
    let P = wL.z, Q = -wL.x, R = -wL.y;

    const atm = env.atmosphere(pos.y, this._atm);
    const rho = atm.rho;
    const wind = env.wind(pos, this.time, this._wind);
    const gh = env.groundHeight(pos.x, pos.z);
    const agl = pos.y - gh;
    const mass = this.mass;

    // air-relative velocity and rotation in body axes
    const rX = vel.x - wind.velocity.x, rY = vel.y - wind.velocity.y, rZ = vel.z - wind.velocity.z;
    const u = exX * rX + exY * rY + exZ * rZ;
    const v = eyX * rX + eyY * rY + eyZ * rZ;
    const w = ezX * rX + ezY * rY + ezZ * rZ;
    const wr = wind.rotation;
    const p = P - (exX * wr.x + exY * wr.y + exZ * wr.z);
    const q = Q - (eyX * wr.x + eyY * wr.y + eyZ * wr.z);
    const r = R - (ezX * wr.x + ezY * wr.y + ezZ * wr.z);
    const V = Math.sqrt(u * u + v * v + w * w);

    const F = this._F;
    F.fill(0);

    // ---------------- propulsion: thrust limited by static thrust and by power/speed
    const throttle = clamp(c.throttle ?? 0, 0, 1);
    let thrust = 0;
    const ENG = def.engine;
    if (ENG) {
      const sigma = rho / 1.225;
      const ua = Math.max(u, 0);
      if (throttle > 0) {
        // smooth minimum (4-norm) of static thrust and power-limited thrust η·P/V
        const ts = throttle * ENG.staticThrust * sigma;
        const pe = throttle * ENG.power * (ENG.efficiency ?? 0.8) * sigma;
        const x = ua / pe, y = 1 / ts;
        thrust = 1 / Math.sqrt(Math.sqrt(x * x * x * x + y * y * y * y));
      }
      // a throttled-back propeller windmills and drags
      thrust -= 0.5 * rho * ua * ua * (ENG.idleDragArea ?? 0) * (1 - throttle);
      F[0] += thrust;
      F[4] += ENG.hub[1] * thrust;
    }

    // ---------------- control surfaces
    const pitchIn = clamp(c.pitch ?? 0, -1, 1);
    const de = clamp(-pitchIn * (pitchIn > 0 ? CTL.elevUp : CTL.elevDown) - clamp(c.trim ?? 0, -1, 1) * CTL.trim, -CTL.elevUp, CTL.elevDown) * D2R;
    const yawIn = clamp(c.yaw ?? 0, -1, 1);
    const dr = yawIn * CTL.rudder * D2R;
    const rollIn = clamp(c.roll ?? 0, -1, 1);
    const spoil = WD.spoiler ? clamp(c.airbrake ?? 0, 0, 1) : 0;
    const AIL = WD.aileron, SPL = WD.spoiler;

    // ---------------- wing
    const W = this.wing, N = W.n;
    const tick = this._tick++;
    // ground effect: a mirror-image vortex system under the surface, solved within about a span of it
    const gx = -exY, gy = -eyY, gz = -ezY; // world down in body axes
    const hWing = agl - (WD.x * gx + WD.z * gz);
    const mirror = hWing < 1.2 * this.span && gz > 0.3;
    const K = this._k;
    K[0] = gx; K[1] = gy; K[2] = gz; K[6] = agl; K[7] = V; K[8] = 2 * h; K[11] = mirror ? 1 : 0;
    // the wake streams back along the airflow, not along the fuselage
    if (V > 4) { K[3] = -u / V; K[4] = -v / V; K[5] = -w / V; } else { K[3] = -1; K[4] = 0; K[5] = 0; }
    if (mirror) {
      if ((tick & 3) === 0 || !W.hasImage) this._buildImage();
    } else if (W.hasImage) {
      W.Aimg.fill(0);
      W.hasImage = false;
    }
    for (let i = 0; i < N; i++) {
      const rx = W.x[i], ry = W.y[i], rz = W.z[i];
      W.lu[i] = u + q * rz - r * ry;
      W.lv[i] = v + r * rx - p * rz;
      W.lw[i] = w + p * ry - q * rx;
      const s = W.ail[i] * rollIn; // > 0: this strip's aileron goes up
      W.a0[i] = W.alpha0[i] + (AIL ? AIL.tau * (s > 0 ? s * AIL.up : s * AIL.down) * D2R : 0) + (SPL ? W.spoil[i] * spoil * SPL.dAlpha0 * D2R : 0);
      W.cmx[i] = W.clmax[i] - (SPL ? W.spoil[i] * spoil * (SPL.dClmax ?? 0) : 0);
    }
    this._relax(3);
    K[9] = rho; K[10] = spoil;
    this._wingForces();
    const sepS = K[12];

    // ---------------- the wake at the tail (every other substep)
    const els = this.tail;
    if ((tick & 1) === 0 && els.length) this._tailWake();

    // ---------------- tail surfaces
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      const rx = el.rx, ry = el.ry, rz = el.rz;
      const lu = u + q * rz - r * ry - el.wake[0];
      const lv = v + r * rx - p * rz - el.wake[1];
      const lw = w + p * ry - q * rx - el.wake[2];
      const a0 = -el.elev * de + el.rud * dr;
      const cx = el.cx, cy = el.cy, cz = el.cz, nx = el.nx, ny = el.ny, nz = el.nz;
      const vc = lu * cx + lv * cy + lw * cz;
      const vn = lu * nx + lv * ny + lw * nz;
      const q2 = vc * vc + vn * vn;
      if (q2 < 1e-3) { el.f = 1; el.cl = 0; continue; }
      const al = Math.atan2(-vn, vc);
      const aeff = al - a0;
      section(aeff, el.a, el.clmax, el.clmax, 0.14, el.kap);
      const cl = _sec.cl, f = _sec.f;
      const cd = el.cd0 + el.kInd * cl * cl + (1 - f) * 1.8 * sq(Math.sin(aeff));
      const qS = 0.5 * rho * q2 * el.S;
      const sa = Math.sin(al), ca = Math.cos(al);
      const L = qS * cl, Dg = qS * cd;
      const fx = L * (sa * cx + ca * nx) - Dg * (ca * cx - sa * nx);
      const fy = L * (sa * cy + ca * ny) - Dg * (ca * cy - sa * ny);
      const fz = L * (sa * cz + ca * nz) - Dg * (ca * cz - sa * nz);
      F[0] += fx; F[1] += fy; F[2] += fz;
      F[3] += ry * fz - rz * fy;
      F[4] += rz * fx - rx * fz;
      F[5] += rx * fy - ry * fx;
      el.f = f; el.cl = cl;
    }

    // ---------------- fuselage: crossflow at each station, Munk moments, parasite drag
    const BODY = def.body, ST = this.stations;
    for (let k = 0; k < ST.length; k++) {
      const st = ST[k];
      const sv = v + r * st.x, sw = w - q * st.x;
      const fy = -0.5 * rho * sv * (0.27 * V + 0.8 * Math.abs(sv)) * st.side;
      const fz = -0.5 * rho * sw * (0.40 * V + 1.0 * Math.abs(sw)) * st.plan;
      F[1] += fy; F[2] += fz;
      F[4] -= st.x * fz;
      F[5] += st.x * fy;
    }
    if (BODY) {
      F[5] -= rho * (BODY.munkYaw ?? 0) * u * v;
      F[4] += rho * (BODY.munkPitch ?? 0) * u * w;
      F[0] -= 0.5 * rho * V * u * (BODY.cda ?? 0);
    }
    const PARTS = this.parts;
    for (let k = 0; k < PARTS.length; k++) {
      const part = PARTS[k], rx = part.r[0], ry = part.r[1], rz = part.r[2];
      const lu = u + q * rz - r * ry, lv = v + r * rx - p * rz, lw = w + p * ry - q * rx;
      const kd = -0.5 * rho * Math.sqrt(lu * lu + lv * lv + lw * lw) * part.cda;
      const fx = kd * lu, fy = kd * lv, fz = kd * lw;
      F[0] += fx; F[1] += fy; F[2] += fz;
      F[3] += ry * fz - rz * fy;
      F[4] += rz * fx - rx * fz;
      F[5] += rx * fy - ry * fx;
    }
    // aerodynamic force (thrust excluded) for lift / drag reporting
    const aFx = F[0] - thrust, aFy = F[1], aFz = F[2];

    // ---------------- ground contact (world frame)
    let cwx = 0, cwy = 0, cwz = 0, onGround = false, groundLoad = 0;
    const CONTACTS = this.contacts;
    if (agl < this.span + 5) {
      let hx = exX, hz = exZ;
      const hl = Math.sqrt(hx * hx + hz * hz) || 1;
      hx /= hl; hz /= hl;
      if (hl < 1e-6) { hx = 0; hz = 1; }
      const brake = clamp(c.brake ?? 0, 0, 1);
      const gs = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
      const steerMax = (CTL.steer ?? 0) * (1 - 0.7 * clamp(gs / 22, 0, 1)) * D2R;
      const wwx = exX * P + eyX * Q + ezX * R, wwy = exY * P + eyY * Q + ezY * R, wwz = exZ * P + eyZ * Q + ezZ * R;
      for (let i = 0; i < CONTACTS.length; i++) {
        const cp = CONTACTS[i];
        const rx = cp.r[0], ry = cp.r[1], rz = cp.r[2];
        const ox = exX * rx + eyX * ry + ezX * rz, oy = exY * rx + eyY * ry + ezY * rz, oz = exZ * rx + eyZ * ry + ezZ * rz;
        const px = pos.x + ox, pz = pos.z + oz;
        const pen = env.groundHeight(px, pz) - (pos.y + oy);
        this.contactLoads[i] = 0;
        if (pen <= 0) continue;
        const pvx = vel.x + wwy * oz - wwz * oy, pvy = vel.y + wwz * ox - wwx * oz, pvz = vel.z + wwx * oy - wwy * ox;
        let Nf = cp.k * pen - cp.c * pvy;
        if (Nf <= 0) continue;
        Nf = Math.min(Nf, mass * G * 9);
        onGround = true;
        groundLoad += Nf;
        this.contactLoads[i] = Nf;
        let fxw, fzw;
        if (cp.wheel) {
          let ux = hx, uz = hz;
          if (cp.steer) {
            const s = yawIn * steerMax * cp.steer, cs = Math.cos(s), sn = Math.sin(s);
            ux = hx * cs - hz * sn;
            uz = hx * sn + hz * cs;
          }
          const lx = -uz, lz = ux; // right of the wheel
          const vlong = pvx * ux + pvz * uz, vlat = pvx * lx + pvz * lz;
          const bk = cp.brake ? brake : 0;
          const grip = 0.40 + 0.35 * clamp(1 - Math.abs(vlong) / 1.5, 0, 1);
          let flong = -Nf * (0.025 + grip * bk) * sat(vlong / 0.06);
          let flat = -Nf * 0.85 * sat(vlat / (0.25 + 0.05 * Math.abs(vlong)));
          const fm = Math.sqrt(flong * flong + flat * flat), fmax = 0.9 * Nf;
          if (fm > fmax) { flong *= fmax / fm; flat *= fmax / fm; }
          fxw = ux * flong + lx * flat;
          fzw = uz * flong + lz * flat;
        } else {
          const sp = Math.sqrt(pvx * pvx + pvz * pvz);
          const mu = 0.55 * sat(sp / 0.3);
          fxw = sp > 1e-6 ? -Nf * mu * pvx / sp : 0;
          fzw = sp > 1e-6 ? -Nf * mu * pvz / sp : 0;
        }
        cwx += fxw; cwy += Nf; cwz += fzw;
        // torque o × F (world) → body axes
        const tx = oy * fzw - oz * Nf, ty = oz * fxw - ox * fzw, tz = ox * Nf - oy * fxw;
        F[3] += exX * tx + exY * ty + exZ * tz;
        F[4] += eyX * tx + eyY * ty + eyZ * tz;
        F[5] += ezX * tx + ezY * ty + ezZ * tz;
      }
    }
    if (onGround && this._wasAir) {
      o.touchdown = true;
      o.touchdownSpeed = -vel.y;
    }
    this._wasAir = !onGround;

    // ---------------- integrate (semi-implicit Euler)
    const ax = F[0] / mass, ay = F[1] / mass, az = F[2] / mass; // specific aero + thrust force, body
    vel.x += (exX * ax + eyX * ay + ezX * az + cwx / mass) * h;
    vel.y += (exY * ax + eyY * ay + ezY * az + cwy / mass - G) * h;
    vel.z += (exZ * ax + eyZ * ay + ezZ * az + cwz / mass) * h;
    const I = def.inertia, Ixx = I.Ixx, Iyy = I.Iyy, Izz = I.Izz;
    const pd = (F[3] - (Izz - Iyy) * Q * R) / Ixx;
    const qd = (F[4] - (Ixx - Izz) * R * P) / Iyy;
    const rd = (F[5] - (Iyy - Ixx) * P * Q) / Izz;
    P += pd * h; Q += qd * h; R += rd * h;
    pos.x += vel.x * h; pos.y += vel.y * h; pos.z += vel.z * h;
    const wx = -Q, wy = -R, wz = P, hp = 0.5 * h;
    const nw = qw - hp * (qx * wx + qy * wy + qz * wz);
    const nx = qx + hp * (qw * wx + qy * wz - qz * wy);
    const ny = qy + hp * (qw * wy + qz * wx - qx * wz);
    const nz = qz + hp * (qw * wz + qx * wy - qy * wx);
    const nl = Math.sqrt(nw * nw + nx * nx + ny * ny + nz * nz);
    qt.set(nx / nl, ny / nl, nz / nl, nw / nl);
    wL.set(wx, wy, wz);
    this.time += h;

    // ---------------- outputs
    const qdyn = 0.5 * rho * V * V;
    o.alpha = Math.atan2(w, u);
    o.beta = V > 0.5 ? Math.asin(clamp(v / V, -1, 1)) : 0;
    o.airspeed = V;
    o.indicatedAirspeed = Math.sqrt(rho / 1.225) * Math.max(u, 0);
    if (V > 0.1) {
      const vx = u / V, vy = v / V, vz = w / V, ln = Math.sqrt(vx * vx + vz * vz) || 1;
      o.lift = (aFx * vz - aFz * vx) / ln;
      o.drag = -(aFx * vx + aFy * vy + aFz * vz);
    } else {
      o.lift = 0;
      o.drag = 0;
    }
    o.liftCoefficient = qdyn > 1e-6 ? o.lift / (qdyn * this.S) : 0;
    o.dragCoefficient = qdyn > 1e-6 ? o.drag / (qdyn * this.S) : 0;
    o.thrust = thrust;
    o.stallFraction = sepS / this.S;
    o.stalled = K[13] >= 0.25 * this.S;
    o.onGround = onGround;
    o.groundLoad = groundLoad;
    o.agl = agl;
    o.verticalSpeed = vel.y;
    o.gLoad = -az / G;
    o.pitch = Math.asin(clamp(exY, -1, 1));
    o.roll = Math.atan2(-eyY, -ezY);
    o.heading = Math.atan2(exX, exZ);
    o.rho = rho;
  }
}
