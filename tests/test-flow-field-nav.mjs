// Verification suite for FlowFieldNav: Dijkstra distances vs brute-force relaxation, corner cutting,
// U-obstacle steering, unreachable marking, frame-budgeted equivalence, convenience builders, zero-alloc sampling.
import assert from "node:assert/strict";
import { heapStats } from "bun:jsc";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import {
  FlowFieldNav,
  FLOW_UNREACHABLE,
  FLOW_BLOCKED,
  FLOW_WALKABLE,
  FLOW_SLOW,
} from "../packages/action-3d/FlowFieldNav.js";
import { createSeededRng } from "../packages/action-3d/InstancedScatter.js";
import { HeightfieldGrid } from "../packages/action-3d/HeightfieldGrid.js";
import { CollisionWorld } from "../packages/action-3d/CollisionWorld.js";

const DI = [1, -1, 0, 0, 1, 1, -1, -1];
const DJ = [0, 0, 1, -1, 1, -1, 1, -1];

function center(nav, i, j) {
  return [nav.minX + (i + 0.5) * nav.cellSize, nav.minZ + (j + 0.5) * nav.cellSize];
}

// Bellman-Ford style relaxation to a fixed point over the same edge rules (independent of heap order).
function bruteForce(nav, goalCells) {
  const { cols, rows, walk, height, maxStep, slowCost } = nav;
  const d = new Float64Array(cols * rows).fill(Infinity);
  for (const g of goalCells) d[g] = 0;
  for (let changed = true; changed;) {
    changed = false;
    for (let c = 0; c < cols * rows; c++) {
      if (d[c] === Infinity) continue;
      const ci = c % cols, cj = Math.floor(c / cols);
      for (let k = 0; k < 8; k++) {
        const i = ci + DI[k], j = cj + DJ[k];
        if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
        const nb = j * cols + i;
        if (!walk[nb]) continue;
        if (k >= 4 && (!walk[cj * cols + i] || !walk[j * cols + ci])) continue;
        if (Math.abs(height[nb] - height[c]) > maxStep) continue;
        const nd = d[c] + (k < 4 ? 10 : 14) + (walk[nb] === FLOW_SLOW ? slowCost : 0);
        if (nd < d[nb]) { d[nb] = nd; changed = true; }
      }
    }
  }
  return d;
}

function randomNav(seed, { cols = 37, rows = 29, maxStep = Infinity } = {}) {
  const rng = createSeededRng(seed);
  const nav = new FlowFieldNav({ minX: -10, minZ: 4, cellSize: 1.5, cols, rows, maxStep });
  for (let c = 0; c < nav.cellCount; c++) {
    const r = rng();
    nav.walk[c] = r < 0.28 ? FLOW_BLOCKED : r < 0.38 ? FLOW_SLOW : FLOW_WALKABLE;
    nav.height[c] = rng() * 2;
  }
  return { nav, rng };
}

function pickWalkable(nav, rng) {
  for (;;) {
    const c = Math.floor(rng() * nav.cellCount);
    if (nav.walk[c]) return c;
  }
}

function assertMatchesReference(nav, ref, label) {
  let reachable = 0;
  for (let c = 0; c < nav.cellCount; c++) {
    const want = ref[c] === Infinity ? FLOW_UNREACHABLE : ref[c];
    if (nav.dist[c] !== want) assert.fail(`${label}: cell ${c} dist ${nav.dist[c]} != reference ${want}`);
    if (want !== FLOW_UNREACHABLE) reachable++;
  }
  assert.ok(reachable > nav.cellCount * 0.2, `${label}: degenerate field (${reachable} reachable)`);
}

// ---------------------------------------------------------------------------
function testDistancesMatchBruteForce() {
  for (const seed of [1, 7, 42, 1337]) {
    const { nav, rng } = randomNav(seed);
    const g = pickWalkable(nav, rng);
    const [gx, gz] = center(nav, g % nav.cols, Math.floor(g / nav.cols));
    assert.equal(nav.update(gx, gz), true);
    assertMatchesReference(nav, bruteForce(nav, [g]), `seed ${seed} single goal`);
    const c = pickWalkable(nav, rng);
    const [cx, cz] = center(nav, c % nav.cols, Math.floor(c / nav.cols));
    const expect = nav.dist[c] === FLOW_UNREACHABLE ? Infinity : (nav.dist[c] * 1.5) / 10;
    assert.equal(nav.distanceAt(cx, cz), expect, "distanceAt converts cost units to metres");
  }

  // Multiple goals: field is the min over goals.
  const { nav, rng } = randomNav(99);
  const goals = [pickWalkable(nav, rng), pickWalkable(nav, rng), pickWalkable(nav, rng)];
  const xz = new Float64Array(6);
  goals.forEach((c, n) => { [xz[2 * n], xz[2 * n + 1]] = center(nav, c % nav.cols, Math.floor(c / nav.cols)); });
  assert.equal(nav.updateGoals(xz), 3);
  assertMatchesReference(nav, bruteForce(nav, goals), "multi goal");
  for (const c of goals) assert.equal(nav.dist[c], 0);

  // Height-step limits are honoured as edge cuts.
  const hs = randomNav(5, { maxStep: 1.4 });
  const hg = pickWalkable(hs.nav, hs.rng);
  hs.nav.update(...center(hs.nav, hg % hs.nav.cols, Math.floor(hg / hs.nav.cols)));
  assertMatchesReference(hs.nav, bruteForce(hs.nav, [hg]), "maxStep");

  console.log("PASS [1/7] Seeded random grids: Dijkstra 10/14 distances == brute-force relaxation (single, multi-goal, maxStep)");
}

function testNoCornerCutting() {
  const nav = new FlowFieldNav({ minX: 0, minZ: 0, cellSize: 1, cols: 4, rows: 4 });
  nav.update(0.5, 0.5);
  assert.equal(nav.dist[1 * 4 + 1], 14, "open diagonal costs 14");

  nav.walk[0 * 4 + 1] = FLOW_BLOCKED; // cell (1,0) blocks one side of the (1,1)->(0,0) diagonal
  nav.update(0.5, 0.5);
  assert.equal(nav.dist[1 * 4 + 1], 20, "diagonal past a blocked corner must route via (0,1)");
  const dir = new THREE.Vector3(9, 9, 9);
  assert.equal(nav.sample(1.5, 1.5, dir), true);
  assert.deepEqual([dir.x, dir.y, dir.z], [-1, 0, 0], "steering must not cut the blocked corner");
  assert.equal(nav.sample(1.5, 1.5, dir, true), true);
  assert.ok(!(dir.x < -0.3 && dir.z < -0.3), `smoothed steering cuts the corner: ${dir.x},${dir.z}`);

  // Diagonal squeeze between two blocked cells is impassable.
  const sq = new FlowFieldNav({ minX: 0, minZ: 0, cellSize: 1, cols: 2, rows: 2 });
  sq.walk[1] = FLOW_BLOCKED;
  sq.walk[2] = FLOW_BLOCKED;
  sq.update(0.5, 0.5);
  assert.equal(sq.dist[3], FLOW_UNREACHABLE);
  assert.equal(sq.distanceAt(1.5, 1.5), Infinity);
  console.log("PASS [2/7] No corner cutting in field or steering (blocked corner reroutes 14 -> 20, diagonal squeeze unreachable)");
}

function buildUField() {
  const nav = new FlowFieldNav({ minX: -20, minZ: -20, cellSize: 1, cols: 40, rows: 40 });
  for (let i = 12; i <= 28; i++) nav.walk[25 * 40 + i] = FLOW_BLOCKED;
  for (let j = 12; j <= 25; j++) { nav.walk[j * 40 + 12] = FLOW_BLOCKED; nav.walk[j * 40 + 28] = FLOW_BLOCKED; }
  return nav;
}

function testFollowAroundUObstacle() {
  const nav = buildUField();
  const goalX = 0.5, goalZ = 14.5;
  nav.update(goalX, goalZ);
  const startX = 0.5, startZ = -1.5;
  const d0 = nav.distanceAt(startX, startZ);
  assert.ok(d0 > 30, `start inside the U must path around (${d0} m vs ${goalZ - startZ} m straight)`);

  for (const smooth of [false, true]) {
    const p = new THREE.Vector3(startX, 0, startZ);
    const dir = new THREE.Vector3();
    const dt = 1 / 30, speed = 3;
    let travelled = 0, arrived = false, minZInside = Infinity;
    for (let s = 0; s < 3000; s++) {
      if (!nav.sample(p.x, p.z, dir, smooth)) { arrived = nav.dist[nav.cellOf(p.x, p.z)] === 0; break; }
      assert.ok(Math.abs(Math.hypot(dir.x, dir.z) - 1) < 1e-9, "sample() must return a unit vector");
      p.x += dir.x * speed * dt;
      p.z += dir.z * speed * dt;
      travelled += speed * dt;
      minZInside = Math.min(minZInside, p.z);
      assert.ok(nav.isWalkable(p.x, p.z), `smooth=${smooth}: agent entered blocked cell at ${p.x.toFixed(2)},${p.z.toFixed(2)}`);
    }
    assert.equal(arrived, true, `smooth=${smooth}: agent never reached the goal cell (at ${p.x},${p.z})`);
    assert.ok(minZInside < -8, `smooth=${smooth}: agent must exit the U through its open end`);
    assert.ok(travelled < d0 * 1.12 + 2, `smooth=${smooth}: path ${travelled.toFixed(1)} m too long vs field ${d0} m`);
  }
  console.log(`PASS [3/7] Agents following sample() (raw and bilinear) escape a U obstacle and reach the goal (field ${d0.toFixed(1)} m)`);
}

function testUnreachable() {
  const nav = new FlowFieldNav({ minX: 0, minZ: 0, cellSize: 2, cols: 12, rows: 12 });
  for (let i = 6; i <= 10; i++) { nav.walk[6 * 12 + i] = FLOW_BLOCKED; nav.walk[10 * 12 + i] = FLOW_BLOCKED; }
  for (let j = 6; j <= 10; j++) { nav.walk[j * 12 + 6] = FLOW_BLOCKED; nav.walk[j * 12 + 10] = FLOW_BLOCKED; }
  nav.update(1, 1);
  const dir = new THREE.Vector3(5, 5, 5);
  for (let j = 0; j < 12; j++) for (let i = 0; i < 12; i++) {
    const c = j * 12 + i;
    const enclosed = i > 6 && i < 10 && j > 6 && j < 10;
    const [x, z] = center(nav, i, j);
    if (!nav.walk[c] || enclosed) {
      assert.equal(nav.dist[c], FLOW_UNREACHABLE, `cell ${i},${j} must be unreachable`);
      assert.equal(nav.reachable(x, z), false);
      assert.equal(nav.distanceAt(x, z), Infinity);
    } else {
      assert.ok(nav.reachable(x, z), `cell ${i},${j} must be reachable`);
    }
  }
  const [ex, ez] = center(nav, 8, 8);
  assert.equal(nav.sample(ex, ez, dir), false, "enclosed agent has no direction");
  assert.deepEqual([dir.x, dir.y, dir.z], [0, 0, 0]);
  assert.equal(nav.sample(-5, 1, dir), false, "outside the grid");
  assert.equal(nav.distanceAt(-5, 1), Infinity);

  // Agent wedged inside a wall cell is pushed toward a reachable neighbour.
  const [wx, wz] = center(nav, 6, 3 + 5);
  assert.equal(nav.sample(wx, wz, dir), true);
  assert.equal(nav.isWalkable(wx + dir.x * 2, wz + dir.z * 2), true);
  assert.equal(nav.dist[nav.cellOf(wx + dir.x * 2, wz + dir.z * 2)] !== FLOW_UNREACHABLE, true);

  // Goal on a blocked cell snaps to the nearest walkable one; goal outside grid publishes an empty field.
  const [bx, bz] = center(nav, 6, 8);
  assert.equal(nav.update(bx, bz), true);
  assert.equal(nav.dist[8 * 12 + 5], 0, "blocked goal snaps to adjacent walkable cell");
  assert.equal(nav.update(-100, -100), false);
  assert.ok(nav.dist.every((d) => d === FLOW_UNREACHABLE));
  console.log("PASS [4/7] Unreachable marking: walls + enclosed pocket = FLOW_UNREACHABLE/Infinity, wedged agents escape, goal snapping");
}

function testBudgetedEqualsOneShot() {
  const { nav, rng } = randomNav(2024, { cols: 64, rows: 48 });
  const g1 = pickWalkable(nav, rng), g2 = pickWalkable(nav, rng);
  const [x1, z1] = center(nav, g1 % nav.cols, Math.floor(g1 / nav.cols));
  const [x2, z2] = center(nav, g2 % nav.cols, Math.floor(g2 / nav.cols));
  nav.beginUpdate(); nav.addGoal(x1, z1); nav.addGoal(x2, z2, 3); assert.equal(nav.step(), true);
  const oneShot = nav.dist.slice();
  const v0 = nav.version;

  nav.update(x1, z1); // publish a different field to prove the old one keeps serving during the budgeted build
  const previous = nav.dist.slice();
  nav.beginUpdate(); nav.addGoal(x1, z1); nav.addGoal(x2, z2, 3);
  let frames = 0;
  while (!nav.step(37)) {
    frames++;
    assert.equal(nav.pending, true);
    assert.deepEqual(nav.dist, previous, "published field must not change while a budgeted update runs");
  }
  assert.ok(frames > 20, `budget should span many frames (${frames})`);
  assert.equal(nav.pending, false);
  assert.deepEqual(nav.dist, oneShot, "frame-budgeted field must equal the one-shot field");
  assert.ok(nav.version > v0);
  assert.notDeepEqual(oneShot, previous);
  console.log(`PASS [5/7] Frame-budgeted Dijkstra (37 nodes/frame, ${frames + 1} frames) == one-shot; old field served meanwhile`);
}

function testConvenienceBuilders() {
  // HeightfieldGrid: a sheer ridge along x≈10 with a gap at z ≥ 17, plus a pond (deep core, shallow rim).
  const values = [];
  for (let iz = 0; iz <= 20; iz++) {
    const row = [];
    for (let ix = 0; ix <= 20; ix++) row.push(ix === 10 && iz < 17 ? 8 : 0);
    values.push(row);
  }
  const grid = new HeightfieldGrid({ minX: 0, minZ: 0, step: 1, values });
  const water = (x, z) => Math.max(0, 3 - Math.hypot(x - 4, z - 4));
  const nav = FlowFieldNav.fromHeightfield(grid, { cellSize: 1, waterDepth: water });
  assert.equal(nav.cols, 20);
  assert.equal(nav.rows, 20);
  assert.equal(nav.walk[nav.cellOf(10.2, 5.5)], FLOW_BLOCKED, "ridge too steep");
  assert.equal(nav.walk[nav.cellOf(10.2, 19.5)], FLOW_WALKABLE, "ridge gap open");
  assert.equal(nav.walk[nav.cellOf(4.5, 4.5)], FLOW_BLOCKED, "deep water blocked");
  assert.equal(nav.walk[nav.cellOf(5.5, 5.5)], FLOW_SLOW, "shallow water slow");
  nav.update(16.5, 2.5);
  assert.ok(nav.distanceAt(2.5, 2.5 + 12) > 20, "west side must detour through the ridge gap");
  assert.ok(nav.reachable(2.5, 2.5));

  // CollisionWorld: floor slab, a wall, and an isolated 3 m platform.
  const floor = new THREE.BoxGeometry(20, 1, 20).translate(10, -0.5, 10);
  const wall = new THREE.BoxGeometry(0.4, 3, 14).translate(10, 1.5, 7);
  const platform = new THREE.BoxGeometry(4, 3, 4).translate(16, 1.5, 16);
  const geom = mergeGeometries([floor, wall, platform]);
  const world = new CollisionWorld(geom, { playArea: { center: [10, 0, 10], radius: 15, bounds: { minX: 0, maxX: 20, minZ: 0, maxZ: 20 } } });
  const cnav = FlowFieldNav.fromCollisionWorld(world, { cellSize: 1 });
  assert.equal(cnav.cols, 20);
  assert.equal(cnav.walk[cnav.cellOf(10.5, 3.5)], FLOW_BLOCKED, "wall cell blocked by BVH box test");
  assert.equal(cnav.walk[cnav.cellOf(3.5, 3.5)], FLOW_WALKABLE);
  assert.equal(cnav.walk[cnav.cellOf(16.5, 16.5)], FLOW_WALKABLE, "platform top is standable");
  assert.ok(Math.abs(cnav.height[cnav.cellOf(16.5, 16.5)] - 3) < 1e-4, "platform ground height from raycast");
  cnav.update(14.5, 3.5);
  assert.ok(cnav.distanceAt(6.5, 3.5) > 8 + 4, "wall forces a detour around its end at z=14");
  assert.equal(cnav.reachable(16.5, 16.5), false, "platform top disconnected from the floor");
  console.log("PASS [6/7] fromHeightfield (slope/water raster) and fromCollisionWorld (raycast ground + BVH box probe) build usable fields");
}

function testSampleZeroAllocation() {
  const nav = buildUField();
  nav.update(0.5, 14.5);
  const out = new THREE.Vector3();
  const xs = new Float64Array(4096), zs = new Float64Array(4096);
  const rng = createSeededRng(3);
  for (let n = 0; n < 4096; n++) { xs[n] = -20 + rng() * 40; zs[n] = -20 + rng() * 40; }
  let acc = 0;
  const runSample = (iters) => {
    for (let n = 0; n < iters; n++) {
      const m = n & 4095;
      if (nav.sample(xs[m], zs[m], out, (n & 1) === 1)) acc += out.x;
      acc += nav.distanceAt(xs[m], zs[m]) === Infinity ? 0 : 1;
    }
  };
  // Escaping allocations: a fresh Vector3 per call stored into a small ring (what a non-pooled sample() would do).
  const ring = new Array(64);
  const runLeaky = (iters) => {
    for (let n = 0; n < iters; n++) ring[n & 63] = new THREE.Vector3(xs[n & 4095], 0, 0);
  };
  // JSC heap capacity grows as soon as fresh blocks are needed; it is stable for allocation-free loops.
  const measure = (fn, iters) => {
    fn(iters * 20); // JIT warm-up
    Bun.gc(true);
    const before = heapStats().heapCapacity;
    fn(iters);
    return heapStats().heapCapacity - before;
  };
  const iters = 20000;
  const leakedBytes = measure(runLeaky, iters);
  const sampleBytes = measure(runSample, iters);
  assert.ok(leakedBytes > iters * 16, `allocation probe is blind (${leakedBytes} B for ${iters} Vector3s)`);
  assert.ok(sampleBytes <= 32768, `sample()/distanceAt() allocated ${sampleBytes} B over ${iters} calls`);
  assert.ok(Number.isFinite(acc));
  console.log(`PASS [7/7] sample()/distanceAt() zero-alloc: heap +${sampleBytes} B over ${iters} calls (control +${leakedBytes} B)`);
}

testDistancesMatchBruteForce();
testNoCornerCutting();
testFollowAroundUObstacle();
testUnreachable();
testBudgetedEqualsOneShot();
testConvenienceBuilders();
testSampleZeroAllocation();
console.log("\nAll FlowFieldNav tests passed.");
