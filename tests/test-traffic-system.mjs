// TrafficSystem: lane graph + signals + gap keeping + junction reservations + jam creep + pursuit slots.
import assert from "node:assert/strict";
import { heapStats } from "bun:jsc";
import * as THREE from "three";

import {
  LaneGraph,
  SignalController,
  TrafficSystem,
  PursuitRoles,
  SIGNAL_STATE,
  PURSUIT_ROLE,
  TRAFFIC_FLAGS,
} from "../packages/vehicle-3d/TrafficSystem.js";

const { GREEN, YELLOW, RED, NONE } = SIGNAL_STATE;

// ---------- helpers ----------

// Separating-axis overlap test between two yawed rectangles (forward = (sin yaw, cos yaw)).
function obbOverlap(ax, az, ayaw, ahl, ahw, bx, bz, byaw, bhl, bhw) {
  const af = [Math.sin(ayaw), Math.cos(ayaw)], ar = [-Math.cos(ayaw), Math.sin(ayaw)];
  const bf = [Math.sin(byaw), Math.cos(byaw)], br = [-Math.cos(byaw), Math.sin(byaw)];
  const dx = bx - ax, dz = bz - az;
  for (const [x, z] of [af, ar, bf, br]) {
    const ra = ahl * Math.abs(af[0] * x + af[1] * z) + ahw * Math.abs(ar[0] * x + ar[1] * z);
    const rb = bhl * Math.abs(bf[0] * x + bf[1] * z) + bhw * Math.abs(br[0] * x + br[1] * z);
    if (Math.abs(dx * x + dz * z) > ra + rb) return false;
  }
  return true;
}

// Distance from a circle centre to a yawed rectangle (0 inside).
function pointObbDist(px, pz, cx, cz, yaw, hl, hw) {
  const dx = px - cx, dz = pz - cz;
  const f = dx * Math.sin(yaw) + dz * Math.cos(yaw);
  const r = -dx * Math.cos(yaw) + dz * Math.sin(yaw);
  const ef = Math.max(0, Math.abs(f) - hl), er = Math.max(0, Math.abs(r) - hw);
  return Math.hypot(ef, er);
}

function assertNoOverlap(sys, label) {
  const n = sys.maxCars;
  for (let a = 0; a < n; a++) {
    if (!sys.active[a]) continue;
    const ax = sys.position[a * 3], az = sys.position[a * 3 + 2];
    for (let b = a + 1; b < n; b++) {
      if (!sys.active[b]) continue;
      const bx = sys.position[b * 3], bz = sys.position[b * 3 + 2];
      if (Math.abs(bx - ax) > 10 || Math.abs(bz - az) > 10) continue;
      if (obbOverlap(ax, az, sys.yaw[a], sys.halfLen[a], sys.halfWid[a], bx, bz, sys.yaw[b], sys.halfLen[b], sys.halfWid[b])) {
        assert.fail(`${label}: cars ${a} (path ${sys.path[a]} s=${sys.s[a].toFixed(2)}) and ${b} (path ${sys.path[b]} s=${sys.s[b].toFixed(2)}) overlap at t=${sys.time.toFixed(3)}`);
      }
    }
  }
}

// Minimum bumper gap between consecutive cars on the same path.
function minSamePathGap(sys) {
  let best = Infinity;
  for (let a = 0; a < sys.maxCars; a++) {
    if (!sys.active[a]) continue;
    for (let b = 0; b < sys.maxCars; b++) {
      if (b === a || !sys.active[b] || sys.path[b] !== sys.path[a] || sys.s[b] < sys.s[a]) continue;
      const gap = sys.s[b] - sys.halfLen[b] - (sys.s[a] + sys.halfLen[a]);
      if (gap < best) best = gap;
    }
  }
  return best;
}

// One straight approach lane into a junction, a connector, one exit lane (dead end).
function makeApproach(signal, { approachLen = 100 } = {}) {
  const g = new LaneGraph();
  const j = g.addJunction({ x: approachLen + 8, z: 0, signal });
  const inLane = g.addLane([[0, 0], [approachLen, 0]], { to: j, signalGroup: 0 });
  const outLane = g.addLane([[approachLen + 16, 0], [approachLen + 200, 0]], { from: j });
  const conn = g.connect(inLane, outLane);
  g.finalize();
  return { g, inLane, outLane, conn };
}

// ---------- 1. signals ----------

function testSignalController() {
  const sc = new SignalController({ phases: [{ groups: [0], duration: 10 }, { groups: [1], duration: 8 }], yellow: 3, allRed: 1 });
  assert.equal(sc.cycle, 26);
  // Hand-written timeline: g0 G[0,10) Y[10,13) R[13,26); g1 R[0,14) G[14,22) Y[22,25) R[25,26)
  const ref = (group, t) => {
    const u = ((t % 26) + 26) % 26;
    if (group === 0) return u < 10 ? GREEN : u < 13 ? YELLOW : RED;
    return u < 14 ? RED : u < 22 ? GREEN : u < 25 ? YELLOW : RED;
  };
  for (let k = -400; k < 800; k++) {
    const t = k * 0.25 + 0.125;
    for (const grp of [0, 1]) assert.equal(sc.state(grp, t), ref(grp, t), `group ${grp} at t=${t}`);
    assert.ok(!(sc.state(0, t) !== RED && sc.state(1, t) !== RED), "conflicting groups never both non-red");
  }
  // Pure function of time: query order does not matter.
  const times = [500.3, 3.1, 77.7, 3.1, 12.2, -40.5, 500.3];
  const a = times.map((t) => sc.state(0, t));
  const b = times.slice().reverse().map((t) => sc.state(0, t)).reverse();
  assert.deepEqual(a, b);
  // A group green in consecutive phases stays green through the clearance between them.
  const overlap = new SignalController({ phases: [{ groups: [0, 2], duration: 5 }, { groups: [1, 2], duration: 5 }], yellow: 2, allRed: 1 });
  for (let t = 0; t < 32; t += 0.1) assert.equal(overlap.state(2, t), GREEN);
  assert.equal(overlap.state(0, 6), YELLOW);
  assert.equal(overlap.state(0, 7.5), RED);
  // Graph-level lookup applies the junction offset; unsignalized lanes report NONE.
  const g = new LaneGraph();
  const j = g.addJunction({ signal: sc, offset: 5 });
  const l0 = g.addLane([[0, 0], [10, 0]], { to: j, signalGroup: 1 });
  const l1 = g.addLane([[20, 0], [30, 0]], { from: j });
  g.finalize();
  assert.equal(g.signalState(l0, 9.5), ref(1, 14.5));
  assert.equal(g.signalState(l0, 8.5), ref(1, 13.5));
  assert.equal(g.signalState(l1, 0), NONE);
  console.log("PASS [1/10] SignalController is a periodic pure function of time (matches hand timeline, overlaps, offsets)");
}

// ---------- 2. connector geometry ----------

function testConnectorC1() {
  const out = new Float64Array(5), out2 = new Float64Array(5);
  const checkJoin = (g, c) => {
    const from = g.connectorFrom(c), to = g.connectorTo(c);
    g.samplePath(from, g.pathLength(from), out);
    g.samplePath(c, 0, out2);
    assert.ok(Math.hypot(out[0] - out2[0], out[2] - out2[2]) < 1e-9, `connector ${c} starts at lane end`);
    assert.ok(1 - (out[3] * out2[3] + out[4] * out2[4]) < 1e-12, `connector ${c} start tangent matches lane`);
    g.samplePath(c, g.pathLength(c), out);
    g.samplePath(to, 0, out2);
    assert.ok(Math.hypot(out[0] - out2[0], out[2] - out2[2]) < 1e-9, `connector ${c} ends at lane start`);
    assert.ok(1 - (out[3] * out2[3] + out[4] * out2[4]) < 1e-12, `connector ${c} end tangent matches lane`);
    // No kinks inside: heading changes smoothly at 5 cm steps.
    const L = g.pathLength(c);
    g.samplePath(c, 0, out);
    let px = out[0], pz = out[2], ptx = out[3], ptz = out[4];
    for (let s = 0.05; s <= L; s += 0.05) {
      g.samplePath(c, s, out);
      assert.ok(Math.hypot(out[0] - px, out[2] - pz) <= 0.05 + 1e-9);
      const ang = Math.acos(Math.min(1, out[3] * ptx + out[4] * ptz));
      assert.ok(ang < 0.08, `connector ${c} heading jump ${ang} at s=${s}`);
      px = out[0]; pz = out[2]; ptx = out[3]; ptz = out[4];
    }
  };

  const grid = LaneGraph.grid({ cols: 3, rows: 3 });
  let connectors = 0;
  for (let id = 0; id < grid.pathCount; id++) if (grid.isConnector(id)) { checkJoin(grid, id); connectors++; }
  // Every incoming lane × every non-U-turn outgoing lane: 4 corners (2×1), 4 edges (3×2), 1 centre (4×3).
  assert.equal(connectors, 4 * (2 * 1) + 4 * (3 * 2) + 1 * (4 * 3));

  // Right turn vs the analytic quadratic Bézier through the tangent-line intersection.
  const { lanes, cols } = grid.gridLayout;
  const inLane = lanes[(1 * cols + 0) * 4 + 0]; // (0,1) → (1,1) heading +x
  const outLane = lanes[(1 * cols + 1) * 4 + 1]; // (1,1) → (1,2) heading +z: right of +x is +z, a right turn
  const buf = new Int32Array(8);
  const nOut = grid.outgoing(inLane, buf);
  let turn = -1;
  for (let k = 0; k < nOut; k++) if (grid.connectorTo(buf[k]) === outLane) turn = buf[k];
  assert.ok(turn >= 0);
  grid.samplePath(inLane, grid.pathLength(inLane), out);
  const P0 = [out[0], out[2]], d0 = [out[3], out[4]];
  grid.samplePath(outLane, 0, out);
  const P2 = [out[0], out[2]], d2 = [out[3], out[4]];
  const det = d0[0] * d2[1] - d2[0] * d0[1];
  const a = ((P2[0] - P0[0]) * d2[1] - d2[0] * (P2[1] - P0[1])) / det;
  const P1 = [P0[0] + d0[0] * a, P0[1] + d0[1] * a];
  const quad = (t) => {
    const u = 1 - t;
    return [u * u * P0[0] + 2 * u * t * P1[0] + t * t * P2[0], u * u * P0[1] + 2 * u * t * P1[1] + t * t * P2[1]];
  };
  const dense = [];
  for (let k = 0; k <= 4000; k++) dense.push(quad(k / 4000));
  let arc = 0;
  for (let k = 1; k < dense.length; k++) arc += Math.hypot(dense[k][0] - dense[k - 1][0], dense[k][1] - dense[k - 1][1]);
  const L = grid.pathLength(turn);
  assert.ok(Math.abs(L - arc) / arc < 2e-3, `connector length ${L} vs analytic ${arc}`);
  let worst = 0;
  for (let s = 0; s <= L; s += 0.1) {
    grid.samplePath(turn, s, out);
    let best = Infinity;
    for (const p of dense) best = Math.min(best, Math.hypot(p[0] - out[0], p[1] - out[2]));
    worst = Math.max(worst, best);
  }
  assert.ok(worst < 0.01, `turn path deviates ${worst} m from the analytic quadratic`);

  // Bent polyline lanes and a lateral jog between parallel lanes (cubic fallback) are C1 too.
  const g = new LaneGraph();
  const j = g.addJunction();
  const bent = g.addLane([[0, 0], [10, 3], [20, 0]], { to: j });
  const jogOut = g.addLane([[26, 4], [60, 4]], { from: j });
  const sideOut = g.addLane([[23, -6], [30, -20], [31, -40]], { from: j });
  const c1 = g.connect(bent, jogOut);
  const c2 = g.connect(bent, sideOut);
  g.finalize();
  checkJoin(g, c1);
  checkJoin(g, c2);
  console.log(`PASS [2/10] Turn connectors are C1 with their lanes (${connectors} grid connectors; quadratic error ${worst.toExponential(2)} m)`);
}

// ---------- 3. stop line + gap analytics ----------

function testStopLineAndGap() {
  // Group 0 never green: the car must stop on v = √(2·a·d) and hold behind the stop line.
  const alwaysRed = new SignalController({ phases: [{ groups: [1], duration: 30 }], yellow: 0, allRed: 0 });
  const { g, inLane } = makeApproach(alwaysRed);
  const sys = new TrafficSystem({ graph: g, seed: 3, maxCars: 4 });
  const i = sys.spawn(inLane, 10, { cruise: 12, speed: 12 });
  assert.ok(i >= 0);
  const len = g.pathLength(inLane);
  const dt = 1 / 60;
  let maxDecel = 0, prevV = sys.speed[i], profileExcess = 0;
  for (let k = 0; k < 60 * 30; k++) {
    sys.step(dt);
    const v = sys.speed[i];
    maxDecel = Math.max(maxDecel, (prevV - v) / dt);
    prevV = v;
    const d = len - (sys.s[i] + sys.halfLen[i]) - sys.stopMargin;
    profileExcess = Math.max(profileExcess, v - Math.sqrt(2 * sys.stopDecel * Math.max(0, d)));
    assert.equal(sys.path[i], inLane, "car never passes a red stop line");
  }
  const front = sys.s[i] + sys.halfLen[i];
  assert.ok(Math.abs(front - (len - sys.stopMargin)) < 0.05, `stopped front ${front} vs stop line ${len - sys.stopMargin}`);
  assert.ok(sys.speed[i] < 1e-6);
  assert.ok(maxDecel <= sys.stopDecel + 0.3, `braking ${maxDecel} m/s² follows the comfort profile, not panic braking`);
  assert.ok(profileExcess < 0.15, `speed exceeded √(2ad) by ${profileExcess}`);
  assert.ok(sys.flags[i] & TRAFFIC_FLAGS.BRAKING, "brake-light flag on while held at red");

  // A follower behind the stopped car settles exactly at the minimum gap.
  const f = sys.spawn(inLane, 20, { cruise: 12, speed: 12 });
  for (let k = 0; k < 60 * 30; k++) sys.step(dt);
  const gap = sys.s[i] - sys.halfLen[i] - (sys.s[f] + sys.halfLen[f]);
  assert.ok(gap >= sys.minGap - 1e-9 && gap < sys.minGap + 0.05, `follower gap ${gap}`);

  // Red for 14 s then green: the held car goes once (and only once) the light is green.
  const redThenGreen = new SignalController({ phases: [{ groups: [1], duration: 10 }, { groups: [0], duration: 30 }], yellow: 3, allRed: 1 });
  const b = makeApproach(redThenGreen);
  const sys2 = new TrafficSystem({ graph: b.g, seed: 3, maxCars: 2 });
  const c = sys2.spawn(b.inLane, 60, { speed: 10 });
  let crossT = -1;
  for (let k = 0; k < 60 * 25 && crossT < 0; k++) {
    const t = sys2.time;
    sys2.step(dt);
    if (sys2.path[c] !== b.inLane || sys2.s[c] + sys2.halfLen[c] >= b.g.pathLength(b.inLane)) crossT = t;
  }
  assert.ok(crossT >= 14 && crossT < 16, `crossed at ${crossT}`);
  console.log(`PASS [3/10] Stop line: holds ${(len - sys.stopMargin - front).toFixed(3)} m from target, decel ≤ ${maxDecel.toFixed(2)} m/s², follower gap ${gap.toFixed(3)} m, departs on green at t=${crossT.toFixed(2)} s`);
}

// ---------- 4. long city simulation ----------

function runCity({ phasing, seconds, cars, seed, label }) {
  const graph = LaneGraph.grid({ cols: 3, rows: 3, phasing });
  const sys = new TrafficSystem({ graph, seed, maxCars: cars + 8 });
  assert.equal(sys.spawnRandom(cars), cars);
  const dt = 1 / 60;
  const n = sys.maxCars;
  const prevPath = new Int32Array(n), prevFront = new Float64Array(n);
  const crossings = new Int32Array(n);
  let yellowCross = 0, total = 0, minGap = Infinity, heldAtRed = 0;
  for (let k = 0; k < seconds * 60; k++) {
    const t = sys.time;
    for (let i = 0; i < n; i++) { prevPath[i] = sys.path[i]; prevFront[i] = sys.s[i] + sys.halfLen[i]; }
    sys.step(dt);
    for (let i = 0; i < n; i++) {
      if (!sys.active[i]) continue;
      const p = prevPath[i];
      if (graph.isConnector(p)) continue;
      const stop = graph.pathLength(p);
      if (prevFront[i] >= stop) continue;
      const crossed = sys.path[i] !== p || sys.s[i] + sys.halfLen[i] >= stop;
      if (!crossed) {
        if (graph.signalState(p, t) === RED && sys.speed[i] < 0.05 && stop - prevFront[i] < 1) heldAtRed++;
        continue;
      }
      const st = graph.signalState(p, t);
      assert.notEqual(st, RED, `${label}: car ${i} crossed the stop line of lane ${p} on red at t=${t.toFixed(3)}`);
      if (st === YELLOW) yellowCross++;
      crossings[i]++;
      total++;
    }
    assertNoOverlap(sys, label);
    minGap = Math.min(minGap, minSamePathGap(sys));
  }
  assert.ok(minGap >= sys.minGap - 1e-6, `${label}: same-lane gap ${minGap} < minGap`);
  let slowest = Infinity;
  for (let i = 0; i < n; i++) if (sys.active[i]) slowest = Math.min(slowest, crossings[i]);
  return { sys, total, yellowCross, minGap, slowest, heldAtRed };
}

function testCitySimulation() {
  const a = runCity({ phasing: "axis", seconds: 900, cars: 40, seed: 11, label: "axis" });
  assert.ok(a.total > 1200, `traffic flows (${a.total} stop-line crossings)`);
  assert.ok(a.slowest >= 5, `no car is starved or gridlocked (slowest crossed ${a.slowest} lines)`);
  assert.ok(a.heldAtRed > 0 && a.yellowCross > 0, "cars both hold at red and clear on yellow");
  const b = runCity({ phasing: "approach", seconds: 300, cars: 30, seed: 5, label: "approach" });
  assert.ok(b.total > 200 && b.slowest >= 1, `four-phase grid flows (${b.total} crossings, slowest ${b.slowest})`);
  console.log(`PASS [4/10] 15 min city sim: ${a.total} crossings, 0 on red (${a.yellowCross} on yellow), no overlaps, min same-lane gap ${a.minGap.toFixed(3)} m, slowest car ${a.slowest} junctions; four-phase ${b.total} crossings`);
}

// ---------- 5. jam creep ----------

function testJamCreep() {
  const g = new LaneGraph();
  g.addLane([[0, 0], [200, 0]]); // dead end: cars leave the sim at x = 200
  g.finalize();
  // Parked car intruding 1.6 m from the lane centre on the right (+z): blocks a 1.9 m wide car.
  const ox = 60, oz = 1.6, orad = 1.0;
  const obstacles = (out) => { out[0] = ox; out[1] = oz; out[2] = orad; out[3] = 0; out[4] = 0; return 1; };
  const sys = new TrafficSystem({ graph: g, seed: 9, maxCars: 4, obstacles });
  const ids = [sys.spawn(0, 30), sys.spawn(0, 20), sys.spawn(0, 10)];
  assert.ok(ids.every((i) => i >= 0));
  const lead = ids[0];
  const dt = 1 / 30;
  let stopT = -1, stopS = 0, goT = -1, maxLat = 0;
  for (let k = 0; k < 30 * 80; k++) {
    sys.step(dt);
    for (const i of ids) {
      if (!sys.active[i]) continue;
      const d = pointObbDist(ox, oz, sys.position[i * 3], sys.position[i * 3 + 2], sys.yaw[i], sys.halfLen[i], sys.halfWid[i]);
      assert.ok(d >= orad - 1e-6, `car ${i} touched the obstacle (${d})`);
      maxLat = Math.max(maxLat, Math.abs(sys.lat[i]));
    }
    assertNoOverlap(sys, "creep");
    // Stuck = crawling below 0.6 m/s behind the obstacle; unjammed = it starts sidestepping or rolls on.
    if (stopT < 0 && sys.s[lead] > 40 && sys.speed[lead] < 0.6) { stopT = sys.time; stopS = sys.s[lead]; }
    if (stopT >= 0 && goT < 0 && (Math.abs(sys.lat[lead]) > 0.01 || sys.s[lead] > stopS + 1)) goT = sys.time;
  }
  assert.ok(stopT > 0, "lead car stopped behind the obstacle");
  assert.ok(goT - stopT >= sys.creepDelay - dt, `crept after ${goT - stopT} s (must wait ${sys.creepDelay} s)`);
  assert.ok(goT - stopT < sys.creepDelay + 0.5, `crept after ${goT - stopT} s`);
  assert.equal(sys.activeCount, 0, "all three cars got past the jam and drove off the dead end");
  assert.equal(sys.despawnedCount, 3);
  assert.ok(maxLat <= sys.maxLateralOffset + 1e-6, `lateral offset ${maxLat} within the shoulder`);

  // No room to sidestep (obstacle dead centre, wide): cars wait forever instead of driving through it.
  const wide = (out) => { out[0] = 60; out[1] = 0; out[2] = 2.5; out[3] = 0; out[4] = 0; return 1; };
  const sys2 = new TrafficSystem({ graph: g, seed: 9, maxCars: 2, obstacles: wide });
  const w = sys2.spawn(0, 30);
  for (let k = 0; k < 30 * 30; k++) {
    sys2.step(dt);
    assert.ok(pointObbDist(60, 0, sys2.position[w * 3], sys2.position[w * 3 + 2], sys2.yaw[w], sys2.halfLen[w], sys2.halfWid[w]) >= 2.5 - 1e-6);
  }
  assert.ok(sys2.flags[w] & TRAFFIC_FLAGS.BLOCKED);
  assert.ok(sys2.blockedTime[w] > sys2.creepDelay);
  console.log(`PASS [5/10] Jam creep: lead car waits ${(goT - stopT).toFixed(2)} s then sidesteps ${maxLat.toFixed(2)} m and crawls past; impassable jam holds without contact`);
}

// ---------- 6. lateral grip ----------

function testLateralGrip() {
  const g = new LaneGraph();
  g.addLane([[0, 0], [0, 500]]);
  g.finalize();
  const sys = new TrafficSystem({ graph: g, seed: 1, maxCars: 1, lateralGrip: 6, lateralSpeed: 1.5 });
  const i = sys.spawn(0, 10, { speed: 10, cruise: 10 });
  sys.nudge(i, -5, 2); // heading +z: right is -x → +5 m/s sideways, +2 m/s forward
  assert.ok(Math.abs(sys.latV[i] - 5) < 1e-6);
  assert.ok(Math.abs(sys.speed[i] - 12) < 1e-6);
  const dt = 1 / 60;
  for (let k = 0; k < 30; k++) sys.step(dt);
  // Grip cancels lateral slip at exactly lateralGrip m/s² until it reaches the steer-back speed.
  assert.ok(Math.abs(sys.latV[i] - (5 - 6 * 0.5)) < 1e-4, `latV ${sys.latV[i]}`);
  // Analytic offset after 0.5 s of constant lateral deceleration (discrete sum of the integrator).
  let lat = 0, lv = 5;
  for (let k = 0; k < 30; k++) { lv -= 6 * dt; lat += lv * dt; }
  assert.ok(Math.abs(sys.lat[i] - lat) < 1e-4);
  assert.ok(Math.abs(sys.position[i * 3] - -lat) < 1e-4, "pose is offset to the car's right");
  for (let k = 0; k < 60 * 8; k++) sys.step(dt);
  assert.ok(Math.abs(sys.lat[i]) < 0.02 && Math.abs(sys.latV[i]) < 0.05, "car steers back to the lane centre");
  console.log(`PASS [6/10] Lateral grip cancels slip at ${sys.lateralGrip} m/s² (latV ${sys.latV[i].toFixed(4)} after settle) and recentres`);
}

// ---------- 7. determinism ----------

function makeCityWithPlayer(seed) {
  const graph = LaneGraph.grid({ cols: 3, rows: 3 });
  const player = (out, t) => {
    out[0] = 40 + Math.sin(t * 0.2) * 30; out[1] = 1.75; out[2] = 2.3;
    out[3] = Math.cos(t * 0.2) * 6; out[4] = 0;
    return 1;
  };
  const sys = new TrafficSystem({ graph, seed, maxCars: 40, obstacles: player });
  sys.spawnRandom(32);
  return sys;
}

function snapshot(sys) {
  return Buffer.concat([sys.s, sys.speed, sys.position, sys.yaw, sys.path, sys.flags, sys.lat].map((a) => Buffer.from(a.buffer.slice(0))));
}

function testDeterminism() {
  const a = makeCityWithPlayer(77), b = makeCityWithPlayer(77), c = makeCityWithPlayer(78);
  const dts = [1 / 60, 1 / 30, 1 / 144, 0.05, 1 / 60];
  for (let k = 0; k < 4000; k++) {
    const dt = dts[k % dts.length];
    a.step(dt); b.step(dt); c.step(dt);
  }
  assert.ok(snapshot(a).equals(snapshot(b)), "same seed + dt sequence → bit-identical state");
  assert.ok(!snapshot(a).equals(snapshot(c)), "different seed → different traffic");
  console.log("PASS [7/10] Bit-identical replays for the same seed and dt sequence; seed changes the traffic");
}

// ---------- 8. zero allocation ----------

function testStepZeroAllocation() {
  const sys = makeCityWithPlayer(5);
  const ring = new Array(64);
  const runStep = (iters) => { for (let k = 0; k < iters; k++) sys.step(1 / 60); };
  const runLeaky = (iters) => { for (let k = 0; k < iters; k++) ring[k & 63] = new THREE.Vector3(k, 0, 0); };
  const measure = (fn, iters) => {
    fn(iters);
    Bun.gc(true);
    const before = heapStats().heapCapacity;
    fn(iters);
    return heapStats().heapCapacity - before;
  };
  const iters = 3000;
  const leaked = measure(runLeaky, iters * 10);
  const stepped = measure(runStep, iters);
  assert.ok(leaked > iters * 10 * 16, `allocation probe is blind (${leaked} B)`);
  assert.ok(stepped <= 32768, `step() allocated ${stepped} B over ${iters} steps`);
  console.log(`PASS [8/10] step() zero-alloc: heap +${stepped} B over ${iters} steps × 32 cars (control +${leaked} B)`);
}

// ---------- 9. spawn edge cases + instance matrices ----------

function testSpawnAndMatrices() {
  const graph = LaneGraph.grid({ cols: 2, rows: 2 });
  const sys = new TrafficSystem({ graph, seed: 2, maxCars: 3 });
  const lane = graph.laneIds[0];
  let conn = -1;
  for (let id = 0; id < graph.pathCount; id++) if (graph.isConnector(id)) { conn = id; break; }
  assert.equal(sys.spawn(conn, 1), -1, "cannot spawn on a connector");
  assert.equal(sys.spawn(lane, 1), -1, "cannot spawn with the rear before the lane start");
  assert.equal(sys.spawn(lane, graph.pathLength(lane) - 1), -1, "cannot spawn past the stop line");
  const a = sys.spawn(lane, 5);
  assert.ok(a >= 0);
  assert.equal(sys.spawn(lane, 5 + 2 * sys.halfLen[a] + sys.minGap - 0.01), -1, "cannot spawn within minGap");
  assert.ok(sys.spawn(lane, 5 + 2 * sys.halfLen[a] + sys.minGap + 0.01) >= 0);
  assert.ok(sys.spawn(graph.laneIds[1], 10) >= 0);
  assert.equal(sys.spawn(graph.laneIds[2], 10), -1, "no free slot");
  sys.despawn(a);
  assert.equal(sys.spawn(graph.laneIds[2], 10), a, "freed slot is reused");
  for (let k = 0; k < 120; k++) sys.step(1 / 60);
  sys.despawn(1);

  const arr = new Float32Array(16 * sys.maxCars + 16);
  assert.equal(sys.writeInstanceMatrices(arr, 16), sys.maxCars);
  const m = new THREE.Matrix4();
  for (let i = 0; i < sys.maxCars; i++) {
    const got = arr.subarray(16 + i * 16, 32 + i * 16);
    if (!sys.active[i]) {
      assert.deepEqual(Array.from(got.subarray(0, 15)), new Array(15).fill(0));
      continue;
    }
    m.makeRotationY(sys.yaw[i]).setPosition(sys.position[i * 3], sys.position[i * 3 + 1], sys.position[i * 3 + 2]);
    for (let k = 0; k < 16; k++) assert.ok(Math.abs(got[k] - m.elements[k]) < 1e-6);
    // Model +Z maps onto the travel direction.
    const fwd = new THREE.Vector3(0, 0, 1).transformDirection(m);
    assert.ok(Math.abs(fwd.x - sys.dirX[i]) < 1e-3 && Math.abs(fwd.z - sys.dirZ[i]) < 1e-3);
  }
  console.log("PASS [9/10] spawn() rejects connectors/overlaps/out-of-range/full; instance matrices match THREE.Matrix4");
}

// ---------- 10. pursuit roles ----------

function testPursuitRoles() {
  const calm = new PursuitRoles({ maxPursuers: 5, seed: 4 });
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => calm.add(i)),
    [PURSUIT_ROLE.TAIL, PURSUIT_ROLE.SIDE_LEFT, PURSUIT_ROLE.SIDE_RIGHT, PURSUIT_ROLE.FRONT, PURSUIT_ROLE.TAIL]);
  const hot = new PursuitRoles({ maxPursuers: 4, seed: 4 });
  hot.heat = 5;
  assert.deepEqual([0, 1, 2, 3].map((i) => hot.add(i)),
    [PURSUIT_ROLE.SIDE_LEFT, PURSUIT_ROLE.SIDE_RIGHT, PURSUIT_ROLE.FRONT, PURSUIT_ROLE.TAIL]);
  const noBrake = new PursuitRoles({ maxPursuers: 4, brakeCheck: false });
  noBrake.heat = 9;
  noBrake.add(0); noBrake.add(1);
  assert.equal(noBrake.add(2), PURSUIT_ROLE.TAIL, "front slot needs brake-checking enabled");
  hot.remove(2);
  assert.equal(hot.add(2), PURSUIT_ROLE.FRONT, "a freed slot is refilled");

  // Target driving +z at 20 m/s. Tail pursuer level with it should drop back; side pursuer aims at its side offset.
  const pr = new PursuitRoles({ maxPursuers: 3, seed: 1 });
  const tail = pr.add(0), left = pr.add(1);
  assert.equal(tail, PURSUIT_ROLE.TAIL);
  assert.equal(left, PURSUIT_ROLE.SIDE_LEFT);
  pr.setPursuer(0, 0, -pr.tailGap, 0, 20);
  pr.setPursuer(1, 0, -20, 0, 20);
  pr.update(1 / 60, 0, 0, 0, 20, 0);
  assert.ok(Math.abs(pr.goalSpeed[0] - 20) < 1e-5, "tail pursuer at its slot matches target speed");
  // Left of +z heading is +x.
  assert.ok(Math.abs(pr.goalX[1] - pr.sideOffset) < 1e-5, "side pursuer steers to the left slot");
  assert.ok(pr.goalSpeed[1] > 20, "side pursuer behind closes in");

  // Front pursuer ahead of the target alternates brake checks deterministically.
  const run = () => {
    const f = new PursuitRoles({ maxPursuers: 3, seed: 21 });
    f.heat = 5;
    f.add(0); f.add(1); // sides
    assert.equal(f.add(2), PURSUIT_ROLE.FRONT);
    let toggles = 0, last = 0, minV = Infinity;
    const trace = [];
    for (let k = 0; k < 60 * 30; k++) {
      f.setPursuer(2, 0, 12, 0, 20);
      f.update(1 / 60, 0, 0, 0, 20, 0);
      if (f.braking[2] !== last) toggles++;
      last = f.braking[2];
      if (f.braking[2]) minV = Math.min(minV, f.goalSpeed[2]);
      trace.push(f.goalSpeed[2], f.goalX[2], f.goalZ[2]);
    }
    return { toggles, minV, trace };
  };
  const r1 = run(), r2 = run();
  assert.ok(r1.toggles >= 6, `brake-check toggled ${r1.toggles} times in 30 s`);
  assert.ok(Math.abs(r1.minV - 12) < 1e-5, "brake check drops 8 m/s below the target's speed");
  assert.deepEqual(r1.trace, r2.trace, "seeded pursuit timing is deterministic");
  console.log(`PASS [10/10] PursuitRoles: heat-ordered slots, side/tail goals, ${r1.toggles / 2 | 0} deterministic brake checks in 30 s`);
}

testSignalController();
testConnectorC1();
testStopLineAndGap();
testCitySimulation();
testJamCreep();
testLateralGrip();
testDeterminism();
testStepZeroAllocation();
testSpawnAndMatrices();
testPursuitRoles();
console.log("\nAll TrafficSystem tests passed.");
