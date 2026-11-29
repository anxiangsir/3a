// Lane-graph city traffic: polyline lanes, signalized junctions with Bézier turn connectors,
// gap keeping along the graph, junction-box reservations, jam creep and pursuit role slots.
// Unlike `TrafficSplineSystem` (closed loops, no junctions) and `AiRacer` (racing line), cars here
// choose turns at junctions, obey signals and never block the box. All state lives in typed arrays
// (feed `writeInstanceMatrices` straight into an InstancedMesh); `step()` is allocation-free and
// deterministic for a given seed and dt sequence.
//
// Portions ported from mikenevermiss/midnight-grid index.html — MIT, Copyright (c) 2026 mikenevermiss
// Portions ported from noclipepe/red-clay-chase js/game.js — MIT, Copyright (c) 2026 noclipepe
import { createSeededRng } from "../action-3d/InstancedScatter.js";

/** Signal states returned by `SignalController.state` / `LaneGraph.signalState`. */
export const SIGNAL_STATE = Object.freeze({ NONE: -1, GREEN: 0, YELLOW: 1, RED: 2 });

const GREEN = 0;
const YELLOW = 1;
const RED = 2;
const NONE = -1;

const KIND_LANE = 0;
const KIND_CONNECTOR = 1;

/** Bit flags stored in `TrafficSystem.flags`. */
export const TRAFFIC_FLAGS = Object.freeze({ COMMITTED: 1, CREEP: 2, BRAKING: 4, BLOCKED: 8 });
const F_COMMITTED = 1;
const F_CREEP = 2;
const F_BRAKING = 4;
const F_BLOCKED = 8;

/** Obstacle record stride used by the `obstacles` callback: x, z, radius, vx, vz. */
export const TRAFFIC_OBSTACLE_STRIDE = 5;

// ---------------------------------------------------------------------------------------------
// SignalController
// ---------------------------------------------------------------------------------------------

/**
 * Fixed-time signal plan whose state is a pure function of time (no per-frame update needed).
 * The cycle is a sequence of phases; each phase is `duration` seconds of green for its `groups`,
 * followed by `yellow` then `allRed` clearance. A group green in two consecutive phases stays green
 * through the clearance between them.
 */
export class SignalController {
  /**
   * @param {{ phases: { groups: number[], duration: number }[], yellow?: number, allRed?: number }} opts
   *   `groups` are signal-group ids in [0, 31].
   */
  constructor({ phases, yellow = 3, allRed = 1 } = {}) {
    if (!Array.isArray(phases) || phases.length === 0) throw new Error("SignalController: phases[] required");
    const n = phases.length;
    this.yellow = Math.max(0, yellow);
    this.allRed = Math.max(0, allRed);
    this.phaseCount = n;
    this._green = new Float64Array(n);
    this._mask = new Uint32Array(n);
    this._start = new Float64Array(n + 1);
    let t = 0;
    for (let k = 0; k < n; k++) {
      const ph = phases[k];
      let mask = 0;
      for (const g of ph.groups || []) {
        if (!(g >= 0 && g < 32)) throw new Error(`SignalController: group ${g} out of range [0, 31]`);
        mask |= 1 << g;
      }
      this._mask[k] = mask >>> 0;
      this._green[k] = Math.max(0, ph.duration);
      this._start[k] = t;
      t += this._green[k] + this.yellow + this.allRed;
    }
    this._start[n] = t;
    /** Full cycle length in seconds. */
    this.cycle = t;
    if (!(t > 0)) throw new Error("SignalController: cycle length must be > 0");
  }

  /**
   * Two-phase plan: group 0 green, then group 1 green.
   * @param {{ green?: number, yellow?: number, allRed?: number }} [opts]
   */
  static twoPhase({ green = 12, yellow = 3, allRed = 1 } = {}) {
    return new SignalController({ phases: [{ groups: [0], duration: green }, { groups: [1], duration: green }], yellow, allRed });
  }

  /**
   * Signal state of `group` at `time` (seconds). Pure; periodic with `cycle`.
   * @param {number} group
   * @param {number} time
   * @returns {0|1|2} GREEN, YELLOW or RED
   */
  state(group, time) {
    const c = this.cycle;
    let t = time % c;
    if (t < 0) t += c;
    const n = this.phaseCount;
    let k = n - 1;
    for (let q = 0; q < n; q++) {
      if (t < this._start[q + 1]) { k = q; break; }
    }
    const bit = (1 << group) >>> 0;
    const local = t - this._start[k];
    const inK = (this._mask[k] & bit) !== 0;
    if (local < this._green[k]) return inK ? GREEN : RED;
    if (!inK) return RED;
    if ((this._mask[(k + 1) % n] & bit) !== 0) return GREEN;
    return local < this._green[k] + this.yellow ? YELLOW : RED;
  }
}

// ---------------------------------------------------------------------------------------------
// LaneGraph
// ---------------------------------------------------------------------------------------------

function readPoint(p, out) {
  if (Array.isArray(p) || ArrayBuffer.isView(p)) { out[0] = +p[0]; out[1] = +p[1]; }
  else { out[0] = +p.x; out[1] = +p.z; }
}

// Minimum distance between segments a0-a1 and b0-b1 in 2D (0 when they intersect).
function segSegDist(ax, az, bx, bz, cx, cz, dx, dz) {
  const o1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const o2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  const o3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const o4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return 0;
  return Math.min(
    pointSegDist(ax, az, cx, cz, dx, dz), pointSegDist(bx, bz, cx, cz, dx, dz),
    pointSegDist(cx, cz, ax, az, bx, bz), pointSegDist(dx, dz, ax, az, bx, bz),
  );
}

// Metres the time-gap following law aims past the hard minimum gap (see `_substep`).
const STANDSTILL_BIAS = 0.25;

// Largest speed v such that driving v for one substep h and then braking at `decel` stops within
// `dist` plus the leader's own braking distance: v·h + v²/(2·decel) = dist + vLead²/(2·decel).
// The discrete form of v = √(2·a·d) — it lands on the stop point without a final-step jolt.
function stoppingSpeed(dist, vLead, decel, h) {
  return decel * (Math.sqrt(h * h + (2 * dist + (vLead * vLead) / decel) / decel) - h);
}

function pointSegDist(px, pz, ax, az, bx, bz) {
  const ex = bx - ax, ez = bz - az;
  const l2 = ex * ex + ez * ez;
  let t = l2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - ax - ex * t, pz - az - ez * t);
}

/**
 * Directed lane graph on the XZ plane. Lanes are polylines; a connector is a Bézier turn path from
 * the end of one lane to the start of another, tangent to both (C1 in arc length). Lane ends are
 * stop lines for the junction the lane flows into. Lanes and connectors share one path-id space.
 * Forward is `(sin yaw, cos yaw)`; right of direction `(dx, dz)` is `(-dz, dx)`.
 */
export class LaneGraph {
  constructor() {
    /** @type {{ x: number, z: number, signal: SignalController|null, offset: number }[]} */
    this.junctions = [];
    this._paths = [];
    this.finalized = false;
    /** Set by `LaneGraph.grid`: lane id lookup `lanes[((j * cols) + i) * 4 + dir]` (dir 0:+x 1:+z 2:-x 3:-z), -1 if absent. */
    this.gridLayout = null;
  }

  /**
   * @param {{ x?: number, z?: number, signal?: SignalController|null, offset?: number }} [opts]
   *   `offset` shifts this junction's signal clock (green-wave / desync).
   * @returns {number} junction id
   */
  addJunction({ x = 0, z = 0, signal = null, offset = 0 } = {}) {
    this._assertOpen();
    this.junctions.push({ x, z, signal, offset });
    return this.junctions.length - 1;
  }

  /**
   * Adds a lane polyline (>= 2 distinct points, `[x, z]` or `{x, z}`), driven first → last point.
   * @param {ArrayLike<number>[]|{x:number,z:number}[]} points
   * @param {{ from?: number, to?: number, signalGroup?: number, y?: number, speedLimit?: number }} [opts]
   *   `to`: junction this lane flows into (its end is that junction's stop line); `signalGroup`:
   *   group of the junction's SignalController governing this approach.
   * @returns {number} path id
   */
  addLane(points, { from = -1, to = -1, signalGroup = 0, y = 0, speedLimit = Infinity } = {}) {
    this._assertOpen();
    const xs = [];
    const zs = [];
    const tmp = [0, 0];
    for (const p of points) {
      readPoint(p, tmp);
      const n = xs.length;
      if (n > 0 && Math.hypot(tmp[0] - xs[n - 1], tmp[1] - zs[n - 1]) < 1e-6) continue;
      xs.push(tmp[0]);
      zs.push(tmp[1]);
    }
    if (xs.length < 2) throw new Error("LaneGraph.addLane: need at least 2 distinct points");
    this._paths.push({
      kind: KIND_LANE, xs, zs, tx: null, tz: null, y0: y, y1: y,
      from, to, signalGroup, speedLimit, fromLane: -1, toLane: -1, weight: 0, junction: to, curvature: 0,
    });
    return this._paths.length - 1;
  }

  /**
   * Adds a turn connector from the end of `fromLane` to the start of `toLane`. Uses the quadratic
   * Bézier through the tangent-line intersection when it lies ahead of both ends, otherwise a cubic
   * Hermite with chord/3 handles; both are tangent to the lanes at their ends.
   * @param {number} fromLane
   * @param {number} toLane
   * @param {{ weight?: number, samples?: number }} [opts] `weight`: relative route-choice weight.
   * @returns {number} path id
   */
  connect(fromLane, toLane, { weight = 1, samples = 24 } = {}) {
    this._assertOpen();
    const A = this._paths[fromLane];
    const B = this._paths[toLane];
    if (!A || !B || A.kind !== KIND_LANE || B.kind !== KIND_LANE) throw new Error("LaneGraph.connect: both ids must be lanes");
    const na = A.xs.length;
    const p0x = A.xs[na - 1], p0z = A.zs[na - 1];
    let d0x = p0x - A.xs[na - 2], d0z = p0z - A.zs[na - 2];
    let l = Math.hypot(d0x, d0z); d0x /= l; d0z /= l;
    const p2x = B.xs[0], p2z = B.zs[0];
    let d2x = B.xs[1] - p2x, d2z = B.zs[1] - p2z;
    l = Math.hypot(d2x, d2z); d2x /= l; d2z /= l;
    const wx = p2x - p0x, wz = p2z - p0z;
    const chord = Math.hypot(wx, wz);
    const det = d0x * d2z - d2x * d0z;
    let c1x, c1z, c2x, c2z;
    let quadratic = false;
    if (Math.abs(det) > 1e-6) {
      const a = (wx * d2z - d2x * wz) / det;
      const b = (d0x * wz - wx * d0z) / det;
      if (a > 1e-6 && b > 1e-6 && a < 4 * chord && b < 4 * chord) {
        // Degree-elevate the quadratic (control P0 + a·d0) to cubic form.
        c1x = p0x + d0x * (2 * a / 3); c1z = p0z + d0z * (2 * a / 3);
        c2x = p2x - d2x * (2 * b / 3); c2z = p2z - d2z * (2 * b / 3);
        quadratic = true;
      }
    }
    if (!quadratic) {
      const hlen = chord / 3;
      c1x = p0x + d0x * hlen; c1z = p0z + d0z * hlen;
      c2x = p2x - d2x * hlen; c2z = p2z - d2z * hlen;
    }
    const N = Math.max(2, samples | 0);
    const xs = new Array(N + 1), zs = new Array(N + 1), txs = new Array(N + 1), tzs = new Array(N + 1);
    for (let k = 0; k <= N; k++) {
      const t = k / N, u = 1 - t;
      xs[k] = u * u * u * p0x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * p2x;
      zs[k] = u * u * u * p0z + 3 * u * u * t * c1z + 3 * u * t * t * c2z + t * t * t * p2z;
      let tx = 3 * u * u * (c1x - p0x) + 6 * u * t * (c2x - c1x) + 3 * t * t * (p2x - c2x);
      let tz = 3 * u * u * (c1z - p0z) + 6 * u * t * (c2z - c1z) + 3 * t * t * (p2z - c2z);
      let tl = Math.hypot(tx, tz);
      if (tl < 1e-9) { tx = d0x * u + d2x * t; tz = d0z * u + d2z * t; tl = Math.hypot(tx, tz) || 1; }
      txs[k] = tx / tl; tzs[k] = tz / tl;
    }
    xs[0] = p0x; zs[0] = p0z; xs[N] = p2x; zs[N] = p2z;
    txs[0] = d0x; tzs[0] = d0z; txs[N] = d2x; tzs[N] = d2z;
    let curvature = 0;
    for (let k = 0; k < N; k++) {
      const seg = Math.hypot(xs[k + 1] - xs[k], zs[k + 1] - zs[k]);
      const dot = Math.max(-1, Math.min(1, txs[k] * txs[k + 1] + tzs[k] * tzs[k + 1]));
      if (seg > 1e-9) curvature = Math.max(curvature, Math.acos(dot) / seg);
    }
    const junction = A.to >= 0 ? A.to : B.from;
    this._paths.push({
      kind: KIND_CONNECTOR, xs, zs, tx: txs, tz: tzs, y0: A.y1, y1: B.y0,
      from: junction, to: junction, signalGroup: 0, speedLimit: Infinity,
      fromLane, toLane, weight: Math.max(0, weight), junction, curvature,
    });
    return this._paths.length - 1;
  }

  /**
   * Connects every lane flowing into `junction` to every lane leaving it (U-turns skipped unless
   * enabled). Straight-ahead moves get `straightWeight`, turns `turnWeight`.
   * @param {number} junction
   * @param {{ straightWeight?: number, turnWeight?: number, uTurns?: boolean, samples?: number }} [opts]
   * @returns {number} connectors added
   */
  autoConnect(junction, { straightWeight = 3, turnWeight = 1.2, uTurns = false, samples = 24 } = {}) {
    let added = 0;
    const P = this._paths;
    for (let a = 0; a < P.length; a++) {
      const A = P[a];
      if (A.kind !== KIND_LANE || A.to !== junction) continue;
      const na = A.xs.length;
      let ax = A.xs[na - 1] - A.xs[na - 2], az = A.zs[na - 1] - A.zs[na - 2];
      const al = Math.hypot(ax, az); ax /= al; az /= al;
      for (let b = 0; b < P.length; b++) {
        const B = P[b];
        if (B.kind !== KIND_LANE || B.from !== junction || b === a) continue;
        let bx = B.xs[1] - B.xs[0], bz = B.zs[1] - B.zs[0];
        const bl = Math.hypot(bx, bz); bx /= bl; bz /= bl;
        const dot = ax * bx + az * bz;
        if (dot < -0.7 && !uTurns) continue;
        this.connect(a, b, { weight: dot > 0.7 ? straightWeight : turnWeight, samples });
        added++;
      }
    }
    return added;
  }

  /**
   * Freezes the graph into flat typed arrays and computes connector conflicts: two connectors at
   * the same junction conflict when they merge into the same lane, or come from different lanes and
   * pass within `conflictDistance` of each other. Called automatically by `TrafficSystem`.
   * @param {{ conflictDistance?: number }} [opts]
   * @returns {this}
   */
  finalize({ conflictDistance = 3.0 } = {}) {
    if (this.finalized) return this;
    const P = this._paths.length;
    let nPts = 0;
    for (const p of this._paths) nPts += p.xs.length;
    this.pathCount = P;
    this._kind = new Uint8Array(P);
    this._len = new Float64Array(P);
    this._ptStart = new Int32Array(P + 1);
    this._px = new Float64Array(nPts);
    this._pz = new Float64Array(nPts);
    this._cum = new Float64Array(nPts);
    this._tx = new Float64Array(nPts);
    this._tz = new Float64Array(nPts);
    this._y0 = new Float32Array(P);
    this._y1 = new Float32Array(P);
    this._junction = new Int32Array(P);
    this._group = new Int32Array(P);
    this._speedLimit = new Float32Array(P);
    this._connFrom = new Int32Array(P).fill(-1);
    this._connTo = new Int32Array(P).fill(-1);
    this._curvature = new Float32Array(P);
    this._outStart = new Int32Array(P + 1);
    let laneCount = 0;
    let ptr = 0;
    for (let id = 0; id < P; id++) {
      const p = this._paths[id];
      this._kind[id] = p.kind;
      this._ptStart[id] = ptr;
      const n = p.xs.length;
      let cum = 0;
      for (let k = 0; k < n; k++) {
        if (k > 0) cum += Math.hypot(p.xs[k] - p.xs[k - 1], p.zs[k] - p.zs[k - 1]);
        this._px[ptr + k] = p.xs[k];
        this._pz[ptr + k] = p.zs[k];
        this._cum[ptr + k] = cum;
        if (p.kind === KIND_CONNECTOR) { this._tx[ptr + k] = p.tx[k]; this._tz[ptr + k] = p.tz[k]; }
      }
      ptr += n;
      this._len[id] = cum;
      this._y0[id] = p.y0;
      this._y1[id] = p.y1;
      this._junction[id] = p.kind === KIND_LANE ? p.to : p.junction;
      this._group[id] = p.signalGroup;
      this._speedLimit[id] = p.speedLimit;
      this._curvature[id] = p.curvature;
      if (p.kind === KIND_CONNECTOR) { this._connFrom[id] = p.fromLane; this._connTo[id] = p.toLane; }
      else laneCount++;
    }
    this._ptStart[P] = ptr;
    this.laneIds = new Int32Array(laneCount);
    for (let id = 0, k = 0; id < P; id++) if (this._kind[id] === KIND_LANE) this.laneIds[k++] = id;

    // Outgoing connectors per lane (creation order).
    const outCount = new Int32Array(P);
    for (let id = 0; id < P; id++) if (this._kind[id] === KIND_CONNECTOR) outCount[this._connFrom[id]]++;
    for (let id = 0; id < P; id++) this._outStart[id + 1] = this._outStart[id] + outCount[id];
    this._outList = new Int32Array(this._outStart[P]);
    this._outWeight = new Float32Array(this._outStart[P]);
    const fill = this._outStart.slice(0, P);
    for (let id = 0; id < P; id++) {
      if (this._kind[id] !== KIND_CONNECTOR) continue;
      const k = fill[this._connFrom[id]]++;
      this._outList[k] = id;
      this._outWeight[k] = this._paths[id].weight;
    }

    // Connector conflict lists (CSR).
    const lists = [];
    for (let id = 0; id < P; id++) lists.push([]);
    for (let a = 0; a < P; a++) {
      if (this._kind[a] !== KIND_CONNECTOR) continue;
      for (let b = a + 1; b < P; b++) {
        if (this._kind[b] !== KIND_CONNECTOR || this._junction[a] !== this._junction[b]) continue;
        let conflict = this._connTo[a] === this._connTo[b];
        if (!conflict && this._connFrom[a] !== this._connFrom[b]) conflict = this._minPathDist(a, b) < conflictDistance;
        if (conflict) { lists[a].push(b); lists[b].push(a); }
      }
    }
    this._conflictStart = new Int32Array(P + 1);
    for (let id = 0; id < P; id++) this._conflictStart[id + 1] = this._conflictStart[id] + lists[id].length;
    this._conflictList = new Int32Array(this._conflictStart[P]);
    for (let id = 0; id < P; id++) this._conflictList.set(lists[id], this._conflictStart[id]);

    this._jSignal = this.junctions.map((j) => j.signal || null);
    this._jOffset = new Float64Array(this.junctions.length);
    for (let j = 0; j < this.junctions.length; j++) this._jOffset[j] = this.junctions[j].offset || 0;
    this.finalized = true;
    return this;
  }

  _assertOpen() {
    if (this.finalized) throw new Error("LaneGraph: graph is finalized");
  }

  _minPathDist(a, b) {
    let best = Infinity;
    for (let i = this._ptStart[a]; i < this._ptStart[a + 1] - 1; i++) {
      for (let k = this._ptStart[b]; k < this._ptStart[b + 1] - 1; k++) {
        const d = segSegDist(this._px[i], this._pz[i], this._px[i + 1], this._pz[i + 1], this._px[k], this._pz[k], this._px[k + 1], this._pz[k + 1]);
        if (d < best) best = d;
      }
    }
    return best;
  }

  /** @param {number} id @returns {boolean} */
  isConnector(id) { return this._kind[id] === KIND_CONNECTOR; }

  /** Arc length of a lane or connector. @param {number} id @returns {number} */
  pathLength(id) { return this._len[id]; }

  /** Source lane of a connector (-1 for lanes). @param {number} id @returns {number} */
  connectorFrom(id) { return this._connFrom[id]; }

  /** Destination lane of a connector (-1 for lanes). @param {number} id @returns {number} */
  connectorTo(id) { return this._connTo[id]; }

  /**
   * Outgoing connectors of a lane, written into `out`.
   * @param {number} lane @param {Int32Array|number[]} out @returns {number} count
   */
  outgoing(lane, out) {
    const a = this._outStart[lane], b = this._outStart[lane + 1];
    for (let k = a; k < b; k++) out[k - a] = this._outList[k];
    return b - a;
  }

  /**
   * Conflicting connectors of a connector, written into `out`.
   * @param {number} connector @param {Int32Array|number[]} out @returns {number} count
   */
  conflicts(connector, out) {
    const a = this._conflictStart[connector], b = this._conflictStart[connector + 1];
    for (let k = a; k < b; k++) out[k - a] = this._conflictList[k];
    return b - a;
  }

  /**
   * Samples a path at arc length `s` (clamped). Writes `[x, y, z, tx, tz]` (unit tangent).
   * Allocation-free.
   * @param {number} id @param {number} s @param {Float32Array|Float64Array|number[]} out
   * @returns {typeof out}
   */
  samplePath(id, s, out) {
    const a = this._ptStart[id], b = this._ptStart[id + 1] - 1;
    const len = this._len[id];
    if (s < 0) s = 0; else if (s > len) s = len;
    let lo = a, hi = b;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this._cum[mid] <= s) lo = mid; else hi = mid;
    }
    const seg = this._cum[hi] - this._cum[lo];
    const f = seg > 0 ? (s - this._cum[lo]) / seg : 0;
    out[0] = this._px[lo] + (this._px[hi] - this._px[lo]) * f;
    out[2] = this._pz[lo] + (this._pz[hi] - this._pz[lo]) * f;
    out[1] = len > 0 ? this._y0[id] + (this._y1[id] - this._y0[id]) * (s / len) : this._y0[id];
    let tx, tz;
    if (this._kind[id] === KIND_CONNECTOR) {
      tx = this._tx[lo] + (this._tx[hi] - this._tx[lo]) * f;
      tz = this._tz[lo] + (this._tz[hi] - this._tz[lo]) * f;
    } else {
      tx = this._px[hi] - this._px[lo];
      tz = this._pz[hi] - this._pz[lo];
    }
    const tl = Math.hypot(tx, tz) || 1;
    out[3] = tx / tl;
    out[4] = tz / tl;
    return out;
  }

  /**
   * Signal state at the stop line of `lane` (its end) at `time`; `SIGNAL_STATE.NONE` when the lane
   * does not flow into a signalized junction.
   * @param {number} lane @param {number} time @returns {-1|0|1|2}
   */
  signalState(lane, time) {
    const j = this._junction[lane];
    if (j < 0 || this._kind[lane] !== KIND_LANE) return NONE;
    const sig = this._jSignal[j];
    if (!sig) return NONE;
    return sig.state(this._group[lane], time + this._jOffset[j]);
  }

  /**
   * Builds a signalized Manhattan grid: `cols × rows` junctions `spacing` apart, one lane per
   * direction on every block (right-hand traffic unless `leftHand`), lanes ending `junctionHalf`
   * before each junction centre, all non-U-turn moves connected. `phasing: "axis"` gives x-roads
   * group 0 and z-roads group 1 (two-phase); `"approach"` gives each approach direction its own
   * protected phase (four-phase). Junction (i, j) signal clocks are offset by
   * `i * offsetStep[0] + j * offsetStep[1]`.
   * @param {{ cols?: number, rows?: number, spacing?: number, laneOffset?: number, junctionHalf?: number,
   *   origin?: [number, number], leftHand?: boolean, phasing?: "axis"|"approach", green?: number,
   *   yellow?: number, allRed?: number, offsetStep?: [number, number], straightWeight?: number,
   *   turnWeight?: number, samples?: number, conflictDistance?: number, speedLimit?: number, y?: number }} [opts]
   * @returns {LaneGraph} finalized graph with `gridLayout`
   */
  static grid({
    cols = 4, rows = 4, spacing = 40, laneOffset = 1.75, junctionHalf = 8, origin = [0, 0], leftHand = false,
    phasing = "axis", green = 10, yellow = 3, allRed = 1, offsetStep = [5, 7], straightWeight = 3,
    turnWeight = 1.2, samples = 24, conflictDistance = 3.0, speedLimit = Infinity, y = 0,
  } = {}) {
    if (cols < 2 && rows < 2) throw new Error("LaneGraph.grid: need at least 2 junctions");
    const g = new LaneGraph();
    const signal = phasing === "approach"
      ? new SignalController({ phases: [0, 1, 2, 3].map((d) => ({ groups: [d], duration: green })), yellow, allRed })
      : SignalController.twoPhase({ green, yellow, allRed });
    const DX = [1, 0, -1, 0];
    const DZ = [0, 1, 0, -1];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        g.addJunction({ x: origin[0] + i * spacing, z: origin[1] + j * spacing, signal, offset: i * offsetStep[0] + j * offsetStep[1] });
      }
    }
    const lanes = new Int32Array(cols * rows * 4).fill(-1);
    const side = leftHand ? -1 : 1;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        for (let d = 0; d < 4; d++) {
          const ni = i + DX[d], nj = j + DZ[d];
          if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
          const dx = DX[d], dz = DZ[d];
          const rx = -dz * side * laneOffset, rz = dx * side * laneOffset;
          const ax = origin[0] + i * spacing, az = origin[1] + j * spacing;
          const bx = origin[0] + ni * spacing, bz = origin[1] + nj * spacing;
          lanes[(j * cols + i) * 4 + d] = g.addLane(
            [[ax + dx * junctionHalf + rx, az + dz * junctionHalf + rz], [bx - dx * junctionHalf + rx, bz - dz * junctionHalf + rz]],
            { from: j * cols + i, to: nj * cols + ni, signalGroup: phasing === "approach" ? d : (dx !== 0 ? 0 : 1), y, speedLimit },
          );
        }
      }
    }
    for (let k = 0; k < g.junctions.length; k++) g.autoConnect(k, { straightWeight, turnWeight, samples });
    g.gridLayout = { cols, rows, spacing, lanes };
    return g.finalize({ conflictDistance });
  }
}

// ---------------------------------------------------------------------------------------------
// TrafficSystem
// ---------------------------------------------------------------------------------------------

/**
 * Deterministic, allocation-free traffic on a `LaneGraph`.
 *
 * Per substep each car: keeps a gap to the car ahead along its route (including cars that just
 * diverged onto a sibling connector); brakes for a stop line on the profile v = √(2·a·d) unless it
 * holds a junction reservation; reserves (commits to) its next connector only when the signal
 * allows (green, or yellow when it can no longer stop), no conflicting connector is occupied, the
 * exit lane has room for it (never blocks the box) and it is first in its lane queue; slows for
 * connector curvature; keeps a gap to external obstacles; and, after `creepDelay` seconds stopped
 * behind an obstacle, creeps past it with a lateral offset limited by tyre grip.
 *
 * Public typed arrays (indexed by car slot, length `maxCars`): `active`, `path`, `nextPath`, `s`,
 * `speed`, `cruise`, `lat`, `latV`, `flags`, `kind`, `halfLen`, `halfWid`, `yaw`, `position` (xyz).
 */
export class TrafficSystem {
  /**
   * @param {{ graph: LaneGraph, seed?: number, maxCars?: number, carLength?: number, carWidth?: number,
   *   cruiseSpeed?: number, speedSpread?: number, accel?: number, comfortDecel?: number, stopDecel?: number,
   *   maxDecel?: number, yellowDecel?: number, minGap?: number, headway?: number, turnLatAccel?: number,
   *   stopMargin?: number, commitBuffer?: number, lookahead?: number, maxSubstep?: number,
   *   creepDelay?: number, creepSpeed?: number, maxLateralOffset?: number, lateralGrip?: number,
   *   lateralSpeed?: number, lateralGain?: number, obstacleMargin?: number, maxObstacles?: number,
   *   rerouteDelay?: number, obstacles?: ((out: Float32Array, time: number) => number)|null }} opts
   *   `obstacles` writes up to `maxObstacles` records `[x, z, radius, vx, vz]` (stride 5) into `out`
   *   once per `step()` and returns the count (e.g. the player car), so AI cars keep a gap to them.
   *   `rerouteDelay`: seconds a car waits at a green stop line for room on a full exit lane before
   *   switching to another exit that has room (`Infinity` disables).
   */
  constructor({
    graph, seed = 1, maxCars = 64, carLength = 4.4, carWidth = 1.9, cruiseSpeed = 12, speedSpread = 0.15,
    accel = 4.2, comfortDecel = 4.5, stopDecel = 5, maxDecel = 9, yellowDecel = 7, minGap = 2, headway = 0.8,
    turnLatAccel = 4, stopMargin = 0.5, commitBuffer = 2, lookahead = 60, maxSubstep = 1 / 60,
    creepDelay = 5, creepSpeed = 1.5, maxLateralOffset = 1.0, lateralGrip = 6, lateralSpeed = 1.5,
    lateralGain = 2, obstacleMargin = 0.25, maxObstacles = 8, rerouteDelay = 2, obstacles = null,
  } = {}) {
    if (!(graph instanceof LaneGraph)) throw new Error("TrafficSystem: graph (LaneGraph) required");
    graph.finalize();
    if (graph.laneIds.length === 0) throw new Error("TrafficSystem: graph has no lanes");
    this.graph = graph;
    this.maxCars = Math.max(1, maxCars | 0);
    Object.assign(this, {
      carLength, carWidth, cruiseSpeed, speedSpread, accel, comfortDecel, stopDecel, maxDecel, yellowDecel,
      minGap, headway, turnLatAccel, stopMargin, commitBuffer, lookahead, maxSubstep, creepDelay, creepSpeed,
      maxLateralOffset, lateralGrip, lateralSpeed, lateralGain, obstacleMargin, rerouteDelay,
    });
    this.maxObstacles = Math.max(0, maxObstacles | 0);
    /** @type {((out: Float32Array, time: number) => number)|null} */
    this.obstacles = obstacles;
    /** Simulation clock (seconds); signals are evaluated at this time. */
    this.time = 0;
    /** Cars removed after driving off a dead-end lane. */
    this.despawnedCount = 0;
    this._rng = createSeededRng(seed >>> 0);

    const n = this.maxCars;
    const P = graph.pathCount;
    this.active = new Uint8Array(n);
    this.path = new Int32Array(n).fill(-1);
    this.nextPath = new Int32Array(n).fill(-1);
    this.prevPath = new Int32Array(n).fill(-1);
    this.s = new Float64Array(n);
    this.speed = new Float32Array(n);
    this.cruise = new Float32Array(n);
    this.halfLen = new Float32Array(n);
    this.halfWid = new Float32Array(n);
    this.lat = new Float32Array(n);
    this.latV = new Float32Array(n);
    this.latTarget = new Float32Array(n);
    this.blockedTime = new Float32Array(n);
    this.flags = new Uint8Array(n);
    this.kind = new Uint8Array(n);
    this.yaw = new Float32Array(n);
    this.position = new Float32Array(n * 3);
    this.dirX = new Float32Array(n);
    this.dirZ = new Float32Array(n);
    this._creepObs = new Int32Array(n).fill(-1);
    this._wait = new Float32Array(n);
    this._adv = new Float64Array(n);
    this._vNew = new Float32Array(n);
    this._order = new Int32Array(n);
    this._orderPos = new Int32Array(n);
    this._pathStart = new Int32Array(P + 1);
    this._fill = new Int32Array(P);
    this._occ = new Int32Array(P);
    this._demand = new Float64Array(P);
    this._obs = new Float32Array(Math.max(1, this.maxObstacles) * TRAFFIC_OBSTACLE_STRIDE);
    this._obsCount = 0;
    this._obsT0 = 0;
    this._sample = new Float64Array(5);
    this._bestGap = Infinity;
    this._bestV = 0;
    // Curvature speed limit per path.
    this._pathSpeed = new Float32Array(P);
    for (let p = 0; p < P; p++) {
      let v = graph._speedLimit[p];
      if (graph._kind[p] === KIND_CONNECTOR) {
        const k = graph._curvature[p];
        if (k > 1e-6) v = Math.min(v, Math.sqrt(turnLatAccel / k));
      }
      this._pathSpeed[p] = v;
    }
  }

  /** Number of active cars. @returns {number} */
  get activeCount() {
    let c = 0;
    for (let i = 0; i < this.maxCars; i++) c += this.active[i];
    return c;
  }

  /**
   * Places a car on a lane with its centre at arc length `s`. Fails (returns -1) when no slot is
   * free, `lane` is a connector, the car would not fit between the lane start and its stop line, or
   * it would come within `minGap` of another car on that lane or one entering it.
   * @param {number} lane
   * @param {number} s
   * @param {{ speed?: number, cruise?: number, length?: number, width?: number, kind?: number }} [opts]
   * @returns {number} car slot or -1
   */
  spawn(lane, s, { speed = 0, cruise, length, width, kind = 0 } = {}) {
    const g = this.graph;
    if (!(lane >= 0 && lane < g.pathCount) || g._kind[lane] !== KIND_LANE) return -1;
    const hl = (length ?? this.carLength) * 0.5;
    const hw = (width ?? this.carWidth) * 0.5;
    const len = g._len[lane];
    const hasExit = g._outStart[lane + 1] > g._outStart[lane];
    if (s - hl < 0 || s + hl > len - (hasExit ? this.stopMargin : 0)) return -1;
    let slot = -1;
    for (let i = 0; i < this.maxCars; i++) {
      if (this.active[i]) {
        const p = this.path[i];
        if (p === lane && Math.abs(this.s[i] - s) < this.halfLen[i] + hl + this.minGap) return -1;
        if (g._kind[p] === KIND_CONNECTOR && g._connTo[p] === lane && this.s[i] + this.halfLen[i] - g._len[p] + this.minGap > s - hl) return -1;
      } else if (slot < 0) slot = i;
    }
    if (slot < 0) return -1;
    const i = slot;
    this.active[i] = 1;
    this.path[i] = lane;
    this.prevPath[i] = -1;
    this.s[i] = s;
    this.halfLen[i] = hl;
    this.halfWid[i] = hw;
    this.cruise[i] = cruise ?? this.cruiseSpeed * (1 + this.speedSpread * (2 * this._rng() - 1));
    this.speed[i] = Math.max(0, speed);
    this.lat[i] = 0;
    this.latV[i] = 0;
    this.latTarget[i] = 0;
    this.blockedTime[i] = 0;
    this.flags[i] = 0;
    this.kind[i] = kind;
    this._creepObs[i] = -1;
    this.nextPath[i] = this._chooseNext(lane);
    this._writePose(i);
    return i;
  }

  /**
   * Spawns up to `count` cars at seeded-random free lane positions.
   * @param {number} count
   * @param {{ maxAttempts?: number, length?: number, width?: number, kind?: number }} [opts]
   * @returns {number} cars spawned
   */
  spawnRandom(count, { maxAttempts = count * 30, length, width, kind = 0 } = {}) {
    const lanes = this.graph.laneIds;
    const hl = (length ?? this.carLength) * 0.5;
    let made = 0;
    for (let a = 0; a < maxAttempts && made < count; a++) {
      const lane = lanes[Math.floor(this._rng() * lanes.length) % lanes.length];
      const span = this.graph._len[lane] - 2 * hl - this.stopMargin;
      if (span <= 0) continue;
      if (this.spawn(lane, hl + this._rng() * span, { length, width, kind }) >= 0) made++;
    }
    return made;
  }

  /** Removes a car. @param {number} i */
  despawn(i) {
    if (!this.active[i]) return;
    this.active[i] = 0;
    this.flags[i] = 0;
    this.path[i] = -1;
    this.nextPath[i] = -1;
  }

  /**
   * External velocity kick (e.g. the player rams a car): the forward part changes speed (>= 0), the
   * sideways part becomes lateral slip that tyre grip (`lateralGrip`, m/s²) cancels over time.
   * @param {number} i @param {number} vx @param {number} vz
   */
  nudge(i, vx, vz) {
    if (!this.active[i]) return;
    const dx = this.dirX[i], dz = this.dirZ[i];
    this.speed[i] = Math.max(0, this.speed[i] + vx * dx + vz * dz);
    this.latV[i] += vx * -dz + vz * dx;
  }

  /** Signal state at the end of `lane` at the current sim time. @param {number} lane @returns {-1|0|1|2} */
  signalState(lane) {
    return this.graph.signalState(lane, this.time);
  }

  /**
   * Advances the simulation by `dt` seconds in `ceil(dt / maxSubstep)` equal substeps.
   * Allocation-free; deterministic for a given seed and dt sequence.
   * @param {number} dt
   */
  step(dt) {
    if (!(dt > 0)) return;
    const n = Math.max(1, Math.ceil(dt / this.maxSubstep - 1e-9));
    const h = dt / n;
    this._obsT0 = this.time;
    this._obsCount = 0;
    if (this.obstacles && this.maxObstacles > 0) {
      const c = this.obstacles(this._obs, this.time) | 0;
      this._obsCount = c < 0 ? 0 : c > this.maxObstacles ? this.maxObstacles : c;
    }
    for (let k = 0; k < n; k++) this._substep(h);
  }

  /**
   * Writes one column-major 4×4 matrix per car slot (yaw about +Y, then translation) into `array`
   * starting at float `offset`; inactive slots get a zero-scale matrix. Use with
   * `instancedMesh.instanceMatrix.array` (models face +Z) and set `needsUpdate`.
   * @param {Float32Array} array @param {number} [offset] @returns {number} slots written (`maxCars`)
   */
  writeInstanceMatrices(array, offset = 0) {
    for (let i = 0; i < this.maxCars; i++) {
      const o = offset + i * 16;
      if (!this.active[i]) {
        for (let k = 0; k < 16; k++) array[o + k] = 0;
        array[o + 15] = 1;
        continue;
      }
      const c = Math.cos(this.yaw[i]), sn = Math.sin(this.yaw[i]);
      array[o] = c; array[o + 1] = 0; array[o + 2] = -sn; array[o + 3] = 0;
      array[o + 4] = 0; array[o + 5] = 1; array[o + 6] = 0; array[o + 7] = 0;
      array[o + 8] = sn; array[o + 9] = 0; array[o + 10] = c; array[o + 11] = 0;
      array[o + 12] = this.position[i * 3]; array[o + 13] = this.position[i * 3 + 1]; array[o + 14] = this.position[i * 3 + 2]; array[o + 15] = 1;
    }
    return this.maxCars;
  }

  // -------------------------------------------------------------------------------------------

  _chooseNext(lane) {
    const g = this.graph;
    const a = g._outStart[lane], b = g._outStart[lane + 1];
    if (b === a) return -1;
    if (b - a === 1) return g._outList[a];
    let total = 0;
    for (let k = a; k < b; k++) total += g._outWeight[k];
    let pick = this._rng() * total;
    for (let k = a; k < b; k++) {
      pick -= g._outWeight[k];
      if (pick < 0) return g._outList[k];
    }
    return g._outList[b - 1];
  }

  _writePose(i) {
    const g = this.graph;
    const out = this._sample;
    g.samplePath(this.path[i], this.s[i], out);
    const tx = out[3], tz = out[4], l = this.lat[i];
    this.position[i * 3] = out[0] - tz * l;
    this.position[i * 3 + 1] = out[1];
    this.position[i * 3 + 2] = out[2] + tx * l;
    this.dirX[i] = tx;
    this.dirZ[i] = tz;
    const v = this.speed[i];
    this.yaw[i] = Math.atan2(tx, tz) - Math.atan2(this.latV[i], v > 3 ? v : 3);
  }

  _buildBuckets() {
    const g = this.graph;
    const P = g.pathCount;
    const ps = this._pathStart;
    const order = this._order;
    ps.fill(0);
    for (let i = 0; i < this.maxCars; i++) if (this.active[i]) ps[this.path[i] + 1]++;
    for (let p = 0; p < P; p++) { ps[p + 1] += ps[p]; this._fill[p] = ps[p]; }
    for (let i = 0; i < this.maxCars; i++) if (this.active[i]) order[this._fill[this.path[i]]++] = i;
    const s = this.s;
    for (let p = 0; p < P; p++) {
      const a = ps[p], b = ps[p + 1];
      for (let k = a + 1; k < b; k++) {
        const c = order[k];
        const sc = s[c];
        let m = k - 1;
        while (m >= a && s[order[m]] > sc) { order[m + 1] = order[m]; m--; }
        order[m + 1] = c;
      }
    }
    const total = ps[P];
    for (let k = 0; k < total; k++) this._orderPos[order[k]] = k;

    // Junction occupancy and exit-lane demand.
    const occ = this._occ, demand = this._demand;
    occ.fill(0);
    demand.fill(0);
    for (let i = 0; i < this.maxCars; i++) {
      if (!this.active[i]) continue;
      const p = this.path[i];
      const need = 2 * this.halfLen[i] + this.minGap;
      if (g._kind[p] === KIND_CONNECTOR) {
        occ[p]++;
        demand[g._connTo[p]] += need;
      } else {
        if (this.flags[i] & F_COMMITTED) {
          const q = this.nextPath[i];
          occ[q]++;
          demand[g._connTo[q]] += need;
        }
        const pp = this.prevPath[i];
        if (pp >= 0 && this.s[i] - this.halfLen[i] < 0) occ[pp]++;
      }
    }
  }

  // Weighted seeded pick among `lane`'s exits (other than `exclude`) that are free and have room.
  _chooseWithRoom(lane, exclude, need) {
    const g = this.graph;
    const a = g._outStart[lane], b = g._outStart[lane + 1];
    let total = 0;
    for (let k = a; k < b; k++) {
      const c = g._outList[k];
      if (c !== exclude && this._mutexFree(c) && this._exitRoom(c) >= need) total += g._outWeight[k];
    }
    if (!(total > 0)) return -1;
    let pick = this._rng() * total;
    let last = -1;
    for (let k = a; k < b; k++) {
      const c = g._outList[k];
      if (c === exclude || !this._mutexFree(c) || this._exitRoom(c) < need) continue;
      last = c;
      pick -= g._outWeight[k];
      if (pick < 0) return c;
    }
    return last;
  }

  _mutexFree(q) {
    const g = this.graph;
    for (let k = g._conflictStart[q], e = g._conflictStart[q + 1]; k < e; k++) {
      if (this._occ[g._conflictList[k]] > 0) return false;
    }
    return true;
  }

  _exitRoom(q) {
    const g = this.graph;
    const exit = g._connTo[q];
    const a = this._pathStart[exit];
    let base = g._len[exit];
    if (a < this._pathStart[exit + 1]) {
      const j = this._order[a];
      const v = this.speed[j];
      base = this.s[j] - this.halfLen[j] + (v * v) / (2 * this.maxDecel);
    }
    return base - this._demand[exit];
  }

  _considerSiblings(q, base, sCenter, front) {
    const g = this.graph;
    const from = g._connFrom[q];
    const zone = 8 + this.minGap;
    for (let k = g._outStart[from], e = g._outStart[from + 1]; k < e; k++) {
      const c = g._outList[k];
      if (c === q) continue;
      for (let m = this._pathStart[c], me = this._pathStart[c + 1]; m < me; m++) {
        const j = this._order[m];
        if (this.s[j] - this.halfLen[j] > zone) break;
        if (base + this.s[j] <= sCenter) continue;
        const gap = base + this.s[j] - this.halfLen[j] - front;
        if (gap < this._bestGap) { this._bestGap = gap; this._bestV = this.speed[j]; }
      }
    }
  }

  // Bumper-to-bumper gap to the nearest car ahead along this car's route (Infinity when none within lookahead).
  _leaderGap(i) {
    const g = this.graph;
    const p = this.path[i];
    const si = this.s[i];
    const front = si + this.halfLen[i];
    this._bestGap = Infinity;
    this._bestV = 0;
    const pos = this._orderPos[i];
    if (pos + 1 < this._pathStart[p + 1]) {
      const j = this._order[pos + 1];
      this._bestGap = this.s[j] - this.halfLen[j] - front;
      this._bestV = this.speed[j];
    }
    if (g._kind[p] === KIND_CONNECTOR) this._considerSiblings(p, 0, si, front);
    let base = g._len[p];
    let q = this.nextPath[i];
    for (let depth = 0; q >= 0 && depth < 2; depth++) {
      if (base - front >= this.lookahead || base - front >= this._bestGap) break;
      const a = this._pathStart[q];
      if (a < this._pathStart[q + 1]) {
        const j = this._order[a];
        const gap = base + this.s[j] - this.halfLen[j] - front;
        if (gap < this._bestGap) { this._bestGap = gap; this._bestV = this.speed[j]; }
      }
      if (g._kind[q] === KIND_CONNECTOR) this._considerSiblings(q, base, si, front);
      base += g._len[q];
      q = g._kind[q] === KIND_CONNECTOR ? g._connTo[q] : -1;
    }
    return this._bestGap;
  }

  _substep(h) {
    const g = this.graph;
    const n = this.maxCars;
    const minGap = this.minGap;
    const time = this.time;
    const obs = this._obs;
    const obsCount = this._obsCount;
    const obsDt = time - this._obsT0;
    this._buildBuckets();

    // Pass 1: decisions on the start-of-substep snapshot (positions are not mutated here).
    for (let i = 0; i < n; i++) {
      if (!this.active[i]) continue;
      const p = this.path[i];
      const v = this.speed[i];
      const si = this.s[i];
      const hl = this.halfLen[i];
      const hw = this.halfWid[i];
      const front = si + hl;
      let q = this.nextPath[i];
      let waiting = false;
      let f = this.flags[i];
      let vt = this.cruise[i];
      let hard = Infinity;
      if (this._pathSpeed[p] < vt) vt = this._pathSpeed[p];

      if (g._kind[p] === KIND_LANE && q >= 0) {
        const len = g._len[p];
        const vq = this._pathSpeed[q];
        if (vq < vt) {
          const d = len - si;
          const vc = Math.sqrt(vq * vq + 2 * this.comfortDecel * (d > 0 ? d : 0));
          if (vc < vt) vt = vc;
        }
        // Stop line at the lane end.
        if (front < len) {
          const rem = len - front;
          const st = g.signalState(p, time);
          if (f & F_COMMITTED) {
            if (st === RED) { f &= ~F_COMMITTED; this._occ[q]--; this._demand[g._connTo[q]] -= 2 * hl + minGap; }
          } else {
            const sigOk = st === NONE || st === GREEN || (st === YELLOW && rem < (v * v) / (2 * this.yellowDecel));
            if (sigOk && rem <= (v * v) / (2 * this.comfortDecel) + this.commitBuffer) {
              const pos = this._orderPos[i];
              const headOfQueue = pos + 1 >= this._pathStart[p + 1] || (this.flags[this._order[pos + 1]] & F_COMMITTED) !== 0;
              const need = 2 * hl + minGap;
              if (headOfQueue && this._mutexFree(q)) {
                if (this._exitRoom(q) >= need) {
                  f |= F_COMMITTED;
                  this._occ[q]++;
                  this._demand[g._connTo[q]] += need;
                } else if (v < 0.1) {
                  // Exit lane full: after `rerouteDelay` s pick another exit that has room (breaks gridlock rings).
                  waiting = true;
                  this._wait[i] += h;
                  if (this._wait[i] >= this.rerouteDelay) {
                    this._wait[i] = 0;
                    const alt = this._chooseWithRoom(p, q, need);
                    if (alt >= 0) { q = alt; this.nextPath[i] = alt; }
                  }
                }
              }
            }
          }
          if (!(f & F_COMMITTED)) {
            const d = rem - this.stopMargin;
            const vs = d > 0 ? stoppingSpeed(d, 0, this.stopDecel, h) : 0;
            if (vs < vt) vt = vs;
            const lim = d > 0 ? d : 0;
            if (lim < hard) hard = lim;
          }
        }
      }
      if (!waiting) this._wait[i] = 0;

      // Car ahead along the route.
      const gap = this._leaderGap(i);
      if (gap < Infinity) {
        const free = gap - minGap;
        const fr = free > 0 ? free : 0;
        const vl = this._bestV;
        const v1 = stoppingSpeed(fr, vl, this.stopDecel, h);
        // Time-gap law aimed STANDSTILL_BIAS inside the hard gap so cars settle in finite time
        // (the hard clamp and the discrete stopping speed land them exactly on minGap).
        const v2 = (fr + STANDSTILL_BIAS) / this.headway;
        if (v1 < vt) vt = v1;
        if (v2 < vt) vt = v2;
        if (fr < hard) hard = fr;
      }

      // External obstacles (e.g. the player).
      let blockObs = -1, blockFree = Infinity, blockLat = 0;
      if (obsCount > 0) {
        const cx = this.position[i * 3], cz = this.position[i * 3 + 2];
        const dx = this.dirX[i], dz = this.dirZ[i];
        for (let k = 0; k < obsCount; k++) {
          const o = k * TRAFFIC_OBSTACLE_STRIDE;
          const r = obs[o + 2];
          const rx = obs[o] + obs[o + 3] * obsDt - cx;
          const rz = obs[o + 1] + obs[o + 4] * obsDt - cz;
          const ahead = rx * dx + rz * dz;
          if (ahead <= 0 || ahead - hl - r > this.lookahead) continue;
          const latO = -rx * dz + rz * dx;
          if (Math.abs(latO) >= hw + r + this.obstacleMargin) continue;
          const free = ahead - hl - r - minGap;
          const fr = free > 0 ? free : 0;
          let vo = obs[o + 3] * dx + obs[o + 4] * dz;
          if (vo < 0) vo = 0;
          const v1 = stoppingSpeed(fr, vo, this.stopDecel, h);
          const v2 = vo + (fr + STANDSTILL_BIAS) / this.headway;
          if (v1 < vt) vt = v1;
          if (v2 < vt) vt = v2;
          if (fr < hard) hard = fr;
          if (free < blockFree) { blockFree = free; blockObs = k; blockLat = latO; }
        }
      }

      // Jam creep: after `creepDelay` s stopped behind an obstacle, sidestep it (within the lane
      // shoulder) and crawl past; the hard gap still applies until the car is laterally clear.
      if (f & F_CREEP) {
        const k = this._creepObs[i];
        let done = k < 0 || k >= obsCount;
        if (!done) {
          const o = k * TRAFFIC_OBSTACLE_STRIDE;
          const rx = obs[o] + obs[o + 3] * obsDt - this.position[i * 3];
          const rz = obs[o + 1] + obs[o + 4] * obsDt - this.position[i * 3 + 2];
          done = rx * this.dirX[i] + rz * this.dirZ[i] < -(hl + obs[o + 2] + 0.5);
        }
        if (done) {
          f &= ~F_CREEP;
          this.latTarget[i] = 0;
          this.blockedTime[i] = 0;
          this._creepObs[i] = -1;
        } else if (this.creepSpeed < vt) vt = this.creepSpeed;
      } else if (blockObs >= 0 && blockFree < 1 && v < 0.6) {
        f |= F_BLOCKED;
        this.blockedTime[i] += h;
        if (this.blockedTime[i] >= this.creepDelay) {
          const r = obs[blockObs * TRAFFIC_OBSTACLE_STRIDE + 2];
          const need = hw + r + this.obstacleMargin + 0.15;
          const oLat = this.lat[i] + blockLat;
          const maxL = this.maxLateralOffset;
          let target = oLat >= 0 ? oLat - need : oLat + need;
          if (Math.abs(target) > maxL) target = oLat >= 0 ? oLat + need : oLat - need;
          if (Math.abs(target) <= maxL) {
            f = (f | F_CREEP) & ~F_BLOCKED;
            this.latTarget[i] = target;
            this._creepObs[i] = blockObs;
          }
        }
      } else {
        f &= ~F_BLOCKED;
        this.blockedTime[i] = 0;
      }

      let vn = v + Math.max(-this.maxDecel * h, Math.min(this.accel * h, vt - v));
      if (vn < 0) vn = 0;
      let adv = vn * h;
      if (adv > hard) { adv = hard; if (vn > hard / h) vn = hard / h; }
      if (v - vn > 0.5 * h || (vt < 0.05 && vn < 0.05)) f |= F_BRAKING; else f &= ~F_BRAKING;
      this.flags[i] = f;
      this._adv[i] = adv;
      this._vNew[i] = vn;
    }

    // Pass 2: integrate, hand over between paths, lateral dynamics, poses.
    const grip = this.lateralGrip * h;
    for (let i = 0; i < n; i++) {
      if (!this.active[i]) continue;
      this.speed[i] = this._vNew[i];
      let p = this.path[i];
      let s = this.s[i] + this._adv[i];
      let gone = false;
      while (s > g._len[p]) {
        const q = this.nextPath[i];
        if (q < 0) { gone = true; break; }
        s -= g._len[p];
        this.prevPath[i] = p;
        p = q;
        if (g._kind[p] === KIND_CONNECTOR) {
          this.nextPath[i] = g._connTo[p];
          this.flags[i] &= ~F_COMMITTED;
        } else {
          this.nextPath[i] = this._chooseNext(p);
        }
      }
      if (gone) { this.despawn(i); this.despawnedCount++; continue; }
      this.path[i] = p;
      this.s[i] = s;
      // Lateral grip: tyres cancel at most `lateralGrip·dt` of sideways speed per substep.
      let want = (this.latTarget[i] - this.lat[i]) * this.lateralGain;
      if (want > this.lateralSpeed) want = this.lateralSpeed; else if (want < -this.lateralSpeed) want = -this.lateralSpeed;
      let dv = want - this.latV[i];
      if (dv > grip) dv = grip; else if (dv < -grip) dv = -grip;
      this.latV[i] += dv;
      this.lat[i] += this.latV[i] * h;
      this._writePose(i);
    }
    this.time = time + h;
  }
}

// ---------------------------------------------------------------------------------------------
// PursuitRoles
// ---------------------------------------------------------------------------------------------

/** Pursuit slot ids stored in `PursuitRoles.role`. */
export const PURSUIT_ROLE = Object.freeze({ NONE: 0, TAIL: 1, SIDE_LEFT: 2, SIDE_RIGHT: 3, FRONT: 4 });
const R_NONE = 0, R_TAIL = 1, R_SIDE_L = 2, R_SIDE_R = 3, R_FRONT = 4;
const CALM_ORDER = [R_TAIL, R_SIDE_L, R_SIDE_R, R_FRONT];
const HOT_ORDER = [R_SIDE_L, R_SIDE_R, R_FRONT, R_TAIL];

/**
 * Pursuit role slots for chase vehicles around a target (the player): one car on the tail, one
 * per side drawing level then leaning in, one overtaking and brake-checking in front. Low heat
 * fills the tail first; at `aggressiveHeat` the sides and front fill first. Produces a steering
 * goal point and target speed per pursuer each `update()`; drive the pursuers with your own
 * vehicle controller. Allocation-free and seeded.
 *
 * Outputs (typed arrays by pursuer slot): `role`, `goalX`, `goalZ`, `goalSpeed`, `braking`.
 */
export class PursuitRoles {
  /**
   * @param {{ maxPursuers?: number, seed?: number, sideOffset?: number, leanOffset?: number, tailGap?: number,
   *   frontLead?: number, overtakeOffset?: number, maxSpeed?: number, brakeCheck?: boolean,
   *   aggressiveHeat?: number }} [opts]
   */
  constructor({
    maxPursuers = 4, seed = 7, sideOffset = 3.05, leanOffset = 1.6, tailGap = 6, frontLead = 10,
    overtakeOffset = 3.1, maxSpeed = 60, brakeCheck = true, aggressiveHeat = 4,
  } = {}) {
    const n = Math.max(1, maxPursuers | 0);
    this.maxPursuers = n;
    Object.assign(this, { sideOffset, leanOffset, tailGap, frontLead, overtakeOffset, maxSpeed, brakeCheck, aggressiveHeat });
    /** Current heat / wanted level; affects which slot new pursuers take. */
    this.heat = 0;
    this._rng = createSeededRng(seed >>> 0);
    this.active = new Uint8Array(n);
    this.role = new Uint8Array(n);
    this.phase = new Uint8Array(n);
    this.phaseTime = new Float32Array(n);
    this.side = new Int8Array(n);
    this.braking = new Uint8Array(n);
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.goalX = new Float32Array(n);
    this.goalZ = new Float32Array(n);
    this.goalSpeed = new Float32Array(n);
  }

  _rand(a, b) { return a + (b - a) * this._rng(); }

  _taken(role, except) {
    for (let k = 0; k < this.maxPursuers; k++) if (k !== except && this.active[k] && this.role[k] === role) return true;
    return false;
  }

  /**
   * Activates pursuer slot `i` and assigns it the first free role for the current heat.
   * @param {number} i @returns {number} the `PURSUIT_ROLE` assigned
   */
  add(i) {
    this.active[i] = 1;
    const order = this.heat >= this.aggressiveHeat ? HOT_ORDER : CALM_ORDER;
    let r = R_TAIL;
    for (let k = 0; k < order.length; k++) {
      if (!this._taken(order[k], i)) { r = order[k]; break; }
    }
    if (r === R_FRONT && !this.brakeCheck) r = R_TAIL;
    this.role[i] = r;
    this.side[i] = r === R_SIDE_R ? -1 : r === R_FRONT ? (this._rng() < 0.5 ? 1 : -1) : 1;
    this.phase[i] = 0;
    this.phaseTime[i] = 0;
    this.braking[i] = 0;
    return r;
  }

  /** Frees pursuer slot `i` (e.g. wrecked). @param {number} i */
  remove(i) {
    this.active[i] = 0;
    this.role[i] = R_NONE;
    this.braking[i] = 0;
  }

  /** Feeds a pursuer's current position and velocity. */
  setPursuer(i, x, z, vx, vz) {
    this.x[i] = x; this.z[i] = z; this.vx[i] = vx; this.vz[i] = vz;
  }

  /**
   * Updates role phases and writes `goalX/goalZ/goalSpeed/braking` for every active pursuer.
   * Target frame: heading from its velocity when faster than 5 m/s, else from `yaw`.
   * @param {number} dt @param {number} tx @param {number} tz @param {number} tvx @param {number} tvz @param {number} yaw
   */
  update(dt, tx, tz, tvx, tvz, yaw) {
    const ps = Math.hypot(tvx, tvz);
    const hx = ps > 5 ? tvx / ps : Math.sin(yaw);
    const hz = ps > 5 ? tvz / ps : Math.cos(yaw);
    const lx = hz, lz = -hx; // left of heading
    for (let i = 0; i < this.maxPursuers; i++) {
      if (!this.active[i]) continue;
      const px = this.x[i] - tx, pz = this.z[i] - tz;
      const along = px * hx + pz * hz;
      const latL = px * lx + pz * lz;
      const cv = Math.hypot(this.vx[i], this.vz[i]);
      const fx = cv > 1 ? this.vx[i] / cv : hx, fz = cv > 1 ? this.vz[i] / cv : hz;
      const pvf = tvx * fx + tvz * fz;
      let look = 7 + cv * 0.2;
      let aT, lT;
      this.phaseTime[i] -= dt;
      const r = this.role[i], sd = this.side[i];
      this.braking[i] = 0;
      if (r === R_SIDE_L || r === R_SIDE_R) {
        const ph = this.phase[i];
        if (ph === 0) {
          aT = 0.4; lT = sd * this.sideOffset;
          if (Math.abs(along - aT) < 1.8 && Math.abs(latL - lT) < 0.85) { this.phase[i] = 1; this.phaseTime[i] = this._rand(0.7, 1.25); }
        } else if (ph === 1) {
          aT = 0.5; lT = sd * this.leanOffset; look = 10 + cv * 0.22;
          if (this.phaseTime[i] <= 0) { this.phase[i] = 2; this.phaseTime[i] = this._rand(1.3, 2.6); }
        } else {
          aT = 0.2; lT = sd * (this.sideOffset + 0.35);
          if (this.phaseTime[i] <= 0) this.phase[i] = 0;
        }
      } else if (r === R_FRONT) {
        if (along < 6.5) {
          const s2 = Math.abs(latL) > 1.6 ? Math.sign(latL) : sd;
          this.side[i] = s2;
          aT = this.frontLead + 2; lT = s2 * this.overtakeOffset;
          this.phase[i] = 0; this.phaseTime[i] = this._rand(1, 2);
        } else {
          aT = this.frontLead; lT = 0;
          if (this.phaseTime[i] <= 0) {
            this.phase[i] = this.phase[i] ? 0 : 1;
            this.phaseTime[i] = this.phase[i] ? this._rand(0.9, 1.5) : this._rand(2.5, 4.5);
          }
        }
      } else {
        aT = -this.tailGap; lT = 0;
      }
      // Still tucked in behind: pull out to the side before drawing level.
      if (Math.abs(lT) > 2 && along < -3.9 && Math.abs(latL) < 2.25) aT = Math.min(aT, -7.5);
      const fwd = along + look;
      this.goalX[i] = tx + hx * fwd + lx * lT;
      this.goalZ[i] = tz + hz * fwd + lz * lT;
      let vt = pvf + Math.max(-9, Math.min(8, (aT - along) * 1.6));
      if (r === R_FRONT && this.phase[i] === 1 && along > 6.5) { vt = Math.max(6, pvf - 8); this.braking[i] = 1; }
      this.goalSpeed[i] = Math.max(0, Math.min(this.maxSpeed, vt));
    }
  }
}
