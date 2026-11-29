// Verification suite for LimbIK (two-bone IK, THREE chain solver, FootPlanter, LegIKRig) and ProceduralGait.
import assert from "node:assert/strict";
import { heapStats } from "bun:jsc";
import * as THREE from "three";

import { solveTwoBoneIK, TwoBoneIK, FootPlanter, LegIKRig } from "../packages/action-3d/LimbIK.js";
import {
  GAIT_PRESETS,
  createGait,
  createGaitSample,
  sampleGait,
  sampleGaitPhase,
  nextFootfall,
  lastFootfall,
  nextLiftOff,
  forEachFootfall,
  naturalCycleTime,
  gaitCycleTime,
  fitGaitToSpeed,
  swingLift,
} from "../packages/action-3d/ProceduralGait.js";
import { createSeededRng } from "../packages/action-3d/InstancedScatter.js";

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const worldPos = (o) => { o.updateWorldMatrix(true, false); return V().setFromMatrixPosition(o.matrixWorld); };
const worldQ = (o) => { o.updateWorldMatrix(true, false); const q = new THREE.Quaternion(); o.matrixWorld.decompose(V(), q, V()); return q; };
const quatClose = (a, b, eps, msg) => assert.ok(Math.abs(Math.abs(a.dot(b)) - 1) < eps, `${msg}: ${a.toArray()} vs ${b.toArray()}`);

/** Heap-capacity growth across `n` calls after warm-up; ~32 B per allocated object, so 20k calls of one alloc ≈ 640 KB. */
function heapGrowth(fn, n = 20000) {
  for (let i = 0; i < 2000; i++) fn(i);
  Bun.gc(true);
  const before = heapStats().heapCapacity;
  for (let i = 0; i < n; i++) fn(i);
  return heapStats().heapCapacity - before;
}
const ALLOC_LIMIT = 32 * 1024;

function randUnit(rng, out) {
  for (;;) {
    out.set(rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1);
    const l = out.lengthSq();
    if (l > 1e-3 && l <= 1) return out.normalize();
  }
}

// ---------------------------------------------------------------------------
// 1. solveTwoBoneIK: accuracy, plane, clamps, softness, zero allocation
// ---------------------------------------------------------------------------
{
  const rng = createSeededRng(1234);
  const root = V(), target = V(), pole = V(), mid = V(), end = V(), dir = V(), n = V(), tmp = V();
  let worstEnd = 0, worstPlane = 0;
  for (let k = 0; k < 2000; k++) {
    const l1 = 0.2 + rng() * 0.8, l2 = 0.2 + rng() * 0.8;
    root.set(rng() * 4 - 2, rng() * 4 - 2, rng() * 4 - 2);
    const lo = Math.abs(l1 - l2), hi = l1 + l2;
    const d = lo + (hi - lo) * (0.02 + 0.96 * rng());
    target.copy(root).addScaledVector(randUnit(rng, dir), d);
    pole.copy(root).addScaledVector(randUnit(rng, tmp), 1 + rng());
    const reach = solveTwoBoneIK(root, target, pole, l1, l2, mid, end);
    worstEnd = Math.max(worstEnd, end.distanceTo(target));
    assert.ok(Math.abs(reach - d) < 1e-9, "reachable target distance must be returned unchanged");
    assert.ok(Math.abs(mid.distanceTo(root) - l1) < 1e-9, "upper bone length preserved");
    assert.ok(Math.abs(mid.distanceTo(end) - l2) < 1e-9, "lower bone length preserved");
    // Mid joint lies in the root–target–pole plane, on the pole's side of the reach axis.
    n.subVectors(target, root).cross(tmp.subVectors(pole, root));
    if (n.lengthSq() > 1e-6) {
      n.normalize();
      worstPlane = Math.max(worstPlane, Math.abs(tmp.subVectors(mid, root).dot(n)));
      const axis = dir;
      const perpPole = V().subVectors(pole, root); perpPole.addScaledVector(axis, -perpPole.dot(axis));
      const perpMid = V().subVectors(mid, root); perpMid.addScaledVector(axis, -perpMid.dot(axis));
      if (perpMid.lengthSq() > 1e-10) assert.ok(perpMid.dot(perpPole) > 0, "middle joint must bend toward the pole");
    }
  }
  assert.ok(worstEnd < 1e-4, `reachable end error ${worstEnd}`);
  assert.ok(worstPlane < 1e-9, `mid joint off the root–target–pole plane by ${worstPlane}`);

  // Out of reach: clamped to full extension along the root→target ray, limb straight.
  root.set(1, 2, 3);
  target.set(1 + 3, 2 - 4, 3); // distance 5
  pole.set(1, 2, 10);
  const reach = solveTwoBoneIK(root, target, pole, 0.6, 0.9, mid, end);
  assert.ok(Math.abs(reach - 1.5) < 1e-12, "unreachable target clamps reach to lenUpper + lenLower");
  assert.ok(end.distanceTo(V(1 + 0.9, 2 - 1.2, 3)) < 1e-12, "clamped end sits at full extension toward the target");
  assert.ok(mid.distanceTo(V(1 + 0.36, 2 - 0.48, 3)) < 1e-12, "clamped limb is straight");

  // Too close: pushed out to |l1 - l2| (lower bone folded back onto the upper).
  target.set(1.01, 2, 3);
  assert.ok(Math.abs(solveTwoBoneIK(root, target, pole, 0.6, 0.9, mid, end) - 0.3) < 1e-12, "inner reach limit |l1-l2|");
  assert.ok(Math.abs(mid.distanceTo(root) - 0.6) < 1e-12 && Math.abs(mid.distanceTo(end) - 0.9) < 1e-12);

  // Pole as a direction gives the same result as the equivalent pole point.
  target.set(1.5, 1.4, 3.2);
  const midA = V(), midB = V();
  solveTwoBoneIK(root, target, V(1, 2, 4), 0.6, 0.9, midA, end);
  solveTwoBoneIK(root, target, V(0, 0, 1), 0.6, 0.9, midB, end, { poleIsDirection: true });
  assert.ok(midA.distanceTo(midB) < 1e-12, "pole point and pole direction agree");

  // Pole on the reach axis still gives a valid bend (lengths preserved, no NaN).
  solveTwoBoneIK(root, V(1, 1.2, 3), V(1, 0, 3), 0.6, 0.9, mid, end);
  assert.ok(Number.isFinite(mid.x) && Math.abs(mid.distanceTo(root) - 0.6) < 1e-12, "degenerate pole handled");

  // Soft reach: exact below the soft band, continuous, monotonic, never reaches full extension.
  const soft = { softness: 0.1 };
  let prev = 0;
  for (let i = 0; i <= 400; i++) {
    const d = 0.4 + i * 0.01;
    target.set(1, 2 - d, 3);
    const r = solveTwoBoneIK(root, target, pole, 0.6, 0.9, mid, end, soft);
    if (d <= 1.4) assert.ok(Math.abs(r - d) < 1e-12, "soft IK is exact below total - softness");
    assert.ok(r >= prev - 1e-12 && r < 1.5, "soft reach monotonic and below full extension");
    assert.ok(Math.abs(mid.distanceTo(root) - 0.6) < 1e-12 && Math.abs(mid.distanceTo(end) - 0.9) < 1e-12);
    prev = r;
  }
  assert.ok(prev > 1.499, "soft reach approaches full extension far away");

  // Aliasing: outputs may be the inputs.
  const r2 = V(0, 0, 0), t2 = V(0.3, -0.5, 0.1);
  const midRef = V(), endRef = V();
  solveTwoBoneIK(r2, t2, V(0, 0, 1), 0.4, 0.4, midRef, endRef);
  solveTwoBoneIK(r2, t2, V(0, 0, 1), 0.4, 0.4, r2, t2);
  assert.ok(r2.distanceTo(midRef) < 1e-15 && t2.distanceTo(endRef) < 1e-15, "outputs may alias inputs");

  const growth = heapGrowth((i) => { target.set(1 + Math.sin(i), 2, 3 + Math.cos(i)); solveTwoBoneIK(root, target, pole, 0.6, 0.9, mid, end, soft); });
  assert.ok(growth < ALLOC_LIMIT, `solveTwoBoneIK allocated (heap grew ${growth} B)`);
  console.log(`PASS [1/7] solveTwoBoneIK: end err ${worstEnd.toExponential(1)}, plane err ${worstPlane.toExponential(1)}, clamps, softness, zero-alloc`);
}

// ---------------------------------------------------------------------------
// 2. TwoBoneIK on THREE bones matches the pure solver
// ---------------------------------------------------------------------------
function makeLeg({ l1 = 0.45, l2 = 0.42, scale = 1, twistBone = false } = {}) {
  const body = new THREE.Group();
  body.position.set(1, 0.9, -2);
  body.rotation.set(0.1, 0.7, -0.05);
  body.scale.setScalar(scale);
  const hip = new THREE.Bone();
  hip.position.set(0.1, 0, 0);
  hip.rotation.set(0.2, 0.3, 0.1);
  let parent = hip, kneeLocalY = -l1;
  if (twistBone) {
    const twist = new THREE.Bone();
    twist.position.set(0, -l1 * 0.5, 0);
    twist.rotation.set(0, 0.4, 0);
    hip.add(twist);
    parent = twist;
    kneeLocalY = -l1 * 0.5;
  }
  const knee = new THREE.Bone();
  knee.position.set(0, kneeLocalY, 0);
  knee.rotation.set(-0.4, 0.1, 0);
  const ankle = new THREE.Bone();
  ankle.position.set(0, -l2, 0);
  ankle.rotation.set(0.3, 0, 0);
  const toe = new THREE.Bone();
  toe.position.set(0, -0.05, 0.1);
  body.add(hip); parent.add(knee); knee.add(ankle); ankle.add(toe);
  body.updateMatrixWorld(true);
  return { body, hip, knee, ankle, toe, l1: l1 * scale, l2: l2 * scale };
}

{
  const rng = createSeededRng(99);
  for (const cfg of [{}, { scale: 1.7 }, { twistBone: true }]) {
    const leg = makeLeg(cfg);
    const ik = new TwoBoneIK(leg.hip, leg.knee, leg.ankle, { pole: V() });
    const mid = V(), end = V(), dir = V();
    let worst = 0, worstMid = 0;
    for (let k = 0; k < 200; k++) {
      const a = worldPos(leg.hip);
      const total = leg.l1 + leg.l2;
      const d = Math.abs(leg.l1 - leg.l2) + 0.02 + (total - Math.abs(leg.l1 - leg.l2) - 0.04) * rng();
      const target = V().copy(a).addScaledVector(randUnit(rng, dir), d);
      ik.pole.copy(a).add(randUnit(rng, V()));
      solveTwoBoneIK(a, target, ik.pole, leg.l1, leg.l2, mid, end);
      assert.equal(ik.solve(target), true, "reachable target reports reached");
      worst = Math.max(worst, worldPos(leg.ankle).distanceTo(target));
      worstMid = Math.max(worstMid, worldPos(leg.knee).distanceTo(mid));
      assert.ok(worldPos(leg.hip).distanceTo(a) < 1e-12, "IK must not move the root joint");
    }
    assert.ok(worst < 1e-4, `bone chain end error ${worst} (${JSON.stringify(cfg)})`);
    assert.ok(worstMid < 1e-6, `bone chain knee deviates from pure solver by ${worstMid} (${JSON.stringify(cfg)})`);
  }

  // Unreachable target: chain straightens toward the target, reports not reached.
  {
    const leg = makeLeg();
    const ik = new TwoBoneIK(leg.hip, leg.knee, leg.ankle);
    const a = worldPos(leg.hip);
    const target = V(a.x + 3, a.y - 3, a.z);
    assert.equal(ik.solve(target), false);
    const expected = V().subVectors(target, a).setLength(leg.l1 + leg.l2).add(a);
    assert.ok(worldPos(leg.ankle).distanceTo(expected) < 1e-6, "out-of-reach chain end at full extension");
  }

  // Default pole = current knee: the bend plane of the incoming pose is kept.
  {
    const leg = makeLeg();
    const a = worldPos(leg.hip), b = worldPos(leg.knee), c = worldPos(leg.ankle);
    const n0 = V().subVectors(c, a).cross(V().subVectors(b, a)).normalize();
    const ik = new TwoBoneIK(leg.hip, leg.knee, leg.ankle);
    const target = V().lerpVectors(a, c, 0.8);
    ik.solve(target);
    const n1 = V().subVectors(worldPos(leg.ankle), a).cross(V().subVectors(worldPos(leg.knee), a)).normalize();
    assert.ok(n0.dot(n1) > 1 - 1e-9, "no pole: bend plane of the animated pose is preserved");
  }

  // Weight blends local rotations against the incoming pose.
  {
    const A = makeLeg(), B = makeLeg();
    const u0 = B.hip.quaternion.clone(), k0 = B.knee.quaternion.clone();
    const target = V().copy(worldPos(A.hip)).add(V(0.2, -0.6, 0.25));
    new TwoBoneIK(A.hip, A.knee, A.ankle).solve(target);
    const ikB = new TwoBoneIK(B.hip, B.knee, B.ankle, { weight: 0.35 });
    ikB.solve(target);
    quatClose(B.hip.quaternion, u0.clone().slerp(A.hip.quaternion, 0.35), 1e-12, "weighted upper = slerp(anim, ik, w)");
    quatClose(B.knee.quaternion, k0.clone().slerp(A.knee.quaternion, 0.35), 1e-12, "weighted lower = slerp(anim, ik, w)");
    ikB.weight = 0;
    const before = B.hip.quaternion.clone();
    assert.equal(ikB.solve(target), false);
    assert.ok(B.hip.quaternion.equals(before), "weight 0 leaves the pose untouched");
  }

  // Twist: default swings carry no twist about the upper bone axis; preserveTwist:false keeps the knee a hinge.
  {
    const leg = makeLeg();
    const a = worldPos(leg.hip);
    const axis0 = V().subVectors(worldPos(leg.knee), a).normalize();
    const q0 = worldQ(leg.hip);
    const target = V().copy(a).add(V(0.25, -0.55, 0.3));
    const ik = new TwoBoneIK(leg.hip, leg.knee, leg.ankle, { pole: V(a.x - 1, a.y, a.z + 0.3) });
    ik.solve(target);
    const delta = worldQ(leg.hip).multiply(q0.invert());
    const twist = delta.x * axis0.x + delta.y * axis0.y + delta.z * axis0.z;
    assert.ok(Math.abs(twist) < 1e-9, `preserveTwist: upper delta has twist component ${twist}`);

    const hinge = makeLeg();
    const ha = worldPos(hinge.hip);
    const kneeAxisLocal = () => {
      const b = worldPos(hinge.knee), c = worldPos(hinge.ankle);
      const nW = V().subVectors(b, ha).cross(V().subVectors(c, b)).normalize();
      return nW.applyQuaternion(worldQ(hinge.hip).invert());
    };
    const n0 = kneeAxisLocal();
    const ikH = new TwoBoneIK(hinge.hip, hinge.knee, hinge.ankle, { preserveTwist: false, pole: V(ha.x - 1, ha.y, ha.z + 0.3) });
    ikH.solve(V().copy(ha).add(V(0.25, -0.55, 0.3)));
    assert.ok(worldPos(hinge.ankle).distanceTo(V().copy(ha).add(V(0.25, -0.55, 0.3))) < 1e-6, "hinge mode still reaches");
    const n1 = kneeAxisLocal();
    assert.ok(n0.dot(n1) > 1 - 1e-9, "preserveTwist:false keeps the knee bend axis fixed in the thigh frame");
  }

  // End orientation modes.
  {
    const leg = makeLeg();
    const endRest = worldQ(leg.ankle);
    const restUpLocal = V(0, 1, 0).applyQuaternion(endRest.clone().invert());
    const ik = new TwoBoneIK(leg.hip, leg.knee, leg.ankle, { endMode: "level", reference: leg.body });
    // Tilt and turn the body, then solve: the foot stays level and follows only the heading.
    leg.body.rotation.set(0.35, 1.4, -0.2);
    const a = worldPos(leg.hip);
    const target = V().copy(a).add(V(0.1, -0.7, 0.1));
    ik.solve(target);
    const up = V().copy(restUpLocal).applyQuaternion(worldQ(leg.ankle));
    assert.ok(up.distanceTo(V(0, 1, 0)) < 1e-9, "level foot: rest up axis stays world up");
    // Heading change of the foot's horizontal forward equals the body's heading (yaw twist) change.
    const fwdNow = V(0, 0, 1).applyQuaternion(worldQ(leg.ankle)); fwdNow.y = 0;
    const fwdRest = V(0, 0, 1).applyQuaternion(endRest); fwdRest.y = 0;
    const angNow = Math.atan2(fwdNow.x, fwdNow.z), angRest = Math.atan2(fwdRest.x, fwdRest.z);
    const heading = (q) => 2 * Math.atan2(q.y, q.w);
    const headingDelta = heading(worldQ(leg.body)) - heading(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0.7, -0.05)));
    const wrap = (x) => Math.atan2(Math.sin(x), Math.cos(x));
    assert.ok(Math.abs(wrap(angNow - angRest - headingDelta)) < 1e-6, "level foot turns with the body heading only");

    ik.groundNormal = V(0.3, 1, -0.2).normalize();
    ik.solve(target);
    const up2 = V().copy(restUpLocal).applyQuaternion(worldQ(leg.ankle));
    assert.ok(up2.distanceTo(ik.groundNormal) < 1e-9, "level foot aligns its up axis to the ground normal");

    const keepLeg = makeLeg();
    const before = worldQ(keepLeg.ankle);
    const ikK = new TwoBoneIK(keepLeg.hip, keepLeg.knee, keepLeg.ankle, { endMode: "keep" });
    ikK.solve(V().copy(worldPos(keepLeg.hip)).add(V(-0.2, -0.6, 0.3)));
    quatClose(worldQ(keepLeg.ankle), before, 1e-12, "keep: end world rotation unchanged");

    const tgtLeg = makeLeg();
    const want = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -1.1, 0.2));
    const ikT = new TwoBoneIK(tgtLeg.hip, tgtLeg.knee, tgtLeg.ankle, { endMode: "target", endQuaternion: want });
    ikT.solve(V().copy(worldPos(tgtLeg.hip)).add(V(0.1, -0.6, -0.2)));
    quatClose(worldQ(tgtLeg.ankle), want, 1e-12, "target: end world rotation = endQuaternion");
    assert.ok(worldPos(tgtLeg.toe).distanceTo(V(0, -0.05, 0.1).applyQuaternion(want).add(worldPos(tgtLeg.ankle))) < 1e-9,
      "descendants follow the solved end");
  }

  // Zero allocation for the bone solve (incl. level end mode).
  {
    const leg = makeLeg();
    const ik = new TwoBoneIK(leg.hip, leg.knee, leg.ankle, { endMode: "level", pole: V(), groundNormal: V(0.1, 1, 0) });
    const a = worldPos(leg.hip), target = V();
    const growth = heapGrowth((i) => {
      target.set(a.x + 0.2 * Math.sin(i * 0.1), a.y - 0.6, a.z + 0.2 * Math.cos(i * 0.1));
      ik.pole.set(a.x, a.y, a.z + 1);
      ik.solve(target);
    });
    assert.ok(growth < ALLOC_LIMIT, `TwoBoneIK.solve allocated (heap grew ${growth} B)`);
  }
  console.log("PASS [2/7] TwoBoneIK: bones match pure solver (scaled, twist bone), clamp, weight, twist, end modes, zero-alloc");
}

// ---------------------------------------------------------------------------
// 3. FootPlanter: pinning, predicted landing, step cap, ground, determinism
// ---------------------------------------------------------------------------
function makePlanter(extra = {}) {
  return new FootPlanter({
    feet: [{ x: 0.15, z: 0, ankleHeight: 0.08 }, { x: -0.15, z: 0, ankleHeight: 0.08 }],
    stepThreshold: 0.2,
    stepDuration: 0.25,
    stepHeight: 0.1,
    ...extra,
  });
}

{
  // Body moves within the threshold: planted feet do not move at all.
  const fp = makePlanter();
  fp.reset(0, 0, 0, 0);
  const snap = Float64Array.from(fp.pos);
  for (let i = 1; i <= 30; i++) fp.update(1 / 60, i * 0.006, 0, 0, i * 0.003, 0.36, 0);
  assert.deepEqual(Array.from(fp.pos), Array.from(snap), "planted feet stay fixed while the body drifts within the threshold");
  assert.equal(fp.stepping, 0);
  assert.equal(fp.pos[1], 0.08, "planted ankle sits at ground + ankleHeight");

  // Constant velocity with jittered frame times: each step lands exactly where it was aimed at lift-off.
  const rng = createSeededRng(7);
  const vx = 0.4, vz = 1.1;
  const slope = (x, z) => 0.1 * x - 0.05 * z;
  const aims = [[], []];
  const downs = [];
  const aim = { x: 0, y: 0, z: 0 };
  const fp2 = makePlanter({
    heightAt: slope,
    forceThreshold: 1e9,
    onFootUp: (i) => { fp2.landingTarget(i, aim); aims[i].push([aim.x, aim.y, aim.z]); },
    onFootDown: (i, x, y, z, len) => downs.push([i, x, y, z, len]),
  });
  let t = 0;
  fp2.reset(0, 0, 0, Math.atan2(vx, vz));
  let maxSwing = 0, peakAbove = 0;
  for (let f = 0; f < 600; f++) {
    const dt = (0.5 + rng()) / 60;
    t += dt;
    fp2.update(dt, vx * t, 0, vz * t, Math.atan2(vx, vz), vx, vz);
    maxSwing = Math.max(maxSwing, fp2.stepping);
    for (let i = 0; i < 2; i++) {
      if (fp2.isSwinging(i)) peakAbove = Math.max(peakAbove, fp2.pos[i * 3 + 1] - 0.08 - slope(fp2.pos[i * 3], fp2.pos[i * 3 + 2]));
    }
  }
  assert.ok(downs.length >= 10, `expected a walking sequence, got ${downs.length} steps`);
  assert.equal(maxSwing, 1, "maxStepping (1) caps simultaneous steps");
  const used = [0, 0];
  for (let k = 0; k < downs.length; k++) {
    const [i, x, y, z, len] = downs[k];
    const [ax, ay, az] = aims[i][used[i]++];
    assert.ok(Math.hypot(x - ax, y - ay, z - az) < 1e-9, `step ${k} landed ${Math.hypot(x - ax, z - az)} m from its lift-off prediction`);
    assert.ok(Math.abs(y - (slope(x, z) + 0.08)) < 1e-12, "landing height comes from heightAt + ankleHeight");
    assert.ok(len > 0.2, "step covers more than the trigger threshold");
  }
  assert.ok(peakAbove > 0.05 && peakAbove <= 0.1 + 1e-9, `swing arc peak ${peakAbove} within stepHeight`);
  const sl = Math.hypot(fp2.normal[0], fp2.normal[1], fp2.normal[2]);
  assert.ok(Math.abs(sl - 1) < 1e-12 && Math.abs(fp2.normal[0] + 0.1 * fp2.normal[1]) < 1e-6, "ground normal from heightAt slope");

  // Forced steps: with a force threshold, falling far behind may exceed the cap; without, it may not.
  const quad = (force) => new FootPlanter({
    feet: [{ x: 0.2, z: 0.3 }, { x: -0.2, z: 0.3 }, { x: 0.2, z: -0.3 }, { x: -0.2, z: -0.3 }],
    stepThreshold: 0.1, forceThreshold: force, maxStepping: 2, stepDuration: 0.3,
  });
  for (const [force, cap] of [[1e9, 2], [0.12, 4]]) {
    const q = quad(force);
    q.reset(0, 0, 0, 0);
    let most = 0;
    for (let f = 1; f <= 300; f++) { q.update(1 / 60, 0, 0, f * 0.05, 0, 0, 3); most = Math.max(most, q.stepping); }
    if (cap === 2) assert.equal(most, 2, "never more than maxStepping feet in the air");
    else assert.ok(most > 2, "feet far behind are allowed to step past the cap");
  }

  // Teleport: feet snap to the new home spots.
  const tp = makePlanter();
  tp.reset(0, 0, 0, 0);
  tp.update(1 / 60, 50, 3, 50, Math.PI / 2, 0, 0);
  const foot = { x: 0, y: 0, z: 0 };
  tp.footPosition(0, foot);
  assert.ok(Math.hypot(foot.x - 50, foot.y - 3.08, foot.z - (50 - 0.15)) < 1e-12, "teleport snaps feet under the body (yaw applied)");
  assert.equal(tp.isSwinging(0) || tp.isSwinging(1), false);

  // Raycast ground: hit height and normal are used.
  const rc = makePlanter({
    raycast: (x, y, z, out) => { if (x > 100) return false; out.y = 0.5; out.nx = 0; out.ny = 2; out.nz = 0; return y > 0.5; },
  });
  rc.reset(0, 0, 0, 0);
  assert.ok(Math.abs(rc.pos[1] - 0.58) < 1e-12, "raycast ground height + ankle height");
  assert.equal(rc.normal[1], 1, "raycast normal normalized");

  // Determinism: same inputs, same sequence; a different input stream diverges.
  const run = (seed) => {
    const r = createSeededRng(seed);
    const p = makePlanter({ heightAt: (x, z) => 0.2 * Math.sin(x) * Math.cos(z), maxStepping: 1 });
    let x = 0, z = 0, yaw = 0, h = 2166136261 >>> 0;
    p.reset(0, 0, 0, 0);
    const events = [];
    p.onFootDown = (i, fx, fy, fz) => events.push(i, fx, fy, fz);
    for (let f = 0; f < 400; f++) {
      const dt = 1 / 60;
      yaw += (r() - 0.5) * 0.08;
      const sp = 1.2 * r();
      const vx = Math.sin(yaw) * sp, vz = Math.cos(yaw) * sp;
      x += vx * dt; z += vz * dt;
      p.update(dt, x, 0, z, yaw, vx, vz);
      for (let k = 0; k < p.pos.length; k++) h = Math.imul(h ^ ((p.pos[k] * 1e6) | 0), 16777619) >>> 0;
    }
    return { h, events };
  };
  const A = run(11), B = run(11), C = run(12);
  assert.equal(A.h, B.h, "FootPlanter sequence must be deterministic");
  assert.deepEqual(A.events, B.events);
  assert.ok(A.events.length > 0 && A.h !== C.h, "different input streams produce different sequences");

  const za = makePlanter({ heightAt: slope, onFootDown: () => {} });
  za.reset(0, 0, 0, 0);
  const growth = heapGrowth((i) => { const tt = i / 60; za.update(1 / 60, 0.8 * tt, 0, 0.3 * tt, 0.2, 0.8, 0.3); });
  assert.ok(growth < ALLOC_LIMIT, `FootPlanter.update allocated (heap grew ${growth} B)`);
  console.log(`PASS [3/7] FootPlanter: pinned stance, ${downs.length} steps on predicted points (jittered dt), step cap, ground, determinism, zero-alloc`);
}

// ---------------------------------------------------------------------------
// 4. LegIKRig: ankles follow planted feet through IK (Actor plugin shape)
// ---------------------------------------------------------------------------
{
  const root = new THREE.Group();
  const pelvis = new THREE.Bone();
  pelvis.position.set(0, 0.95, 0);
  root.add(pelvis);
  const legs = [];
  for (const side of [1, -1]) {
    const hip = new THREE.Bone(); hip.position.set(0.12 * side, -0.05, 0);
    const knee = new THREE.Bone(); knee.position.set(0, -0.42, 0.01); knee.rotation.x = -0.1;
    const ankle = new THREE.Bone(); ankle.position.set(0, -0.40, 0);
    pelvis.add(hip); hip.add(knee); knee.add(ankle);
    legs.push({ upper: hip, lower: knee, end: ankle, pole: V(0, 0, 1) });
  }
  root.position.y = -0.15;
  root.updateMatrixWorld(true);
  const rig = new LegIKRig({ legs, heightAt: () => 0, stepThreshold: 0.15, stepDuration: 0.22, stepHeight: 0.08 });
  assert.equal(rig.planter, null, "no body yet: rig waits for attach");
  rig.attach({ ch: { root } });
  assert.ok(rig.planter && rig.iks.length === 2, "attach binds actor.ch.root as the body");

  let worst = 0, slid = 0, steps = 0, kneeBack = 0;
  rig.planter.onFootDown = () => { steps++; };
  const prev = [V(), V()];
  const was = [false, false];
  const target = V();
  for (let f = 1; f <= 240; f++) {
    const t = f / 60;
    root.position.set(0.1 * Math.sin(t), -0.15 + 0.02 * Math.sin(t * 6), 0.6 * t);
    root.rotation.y = 0.3 * Math.sin(t * 0.5);
    rig.update(1 / 60);
    for (let i = 0; i < 2; i++) {
      const p = worldPos(legs[i].end);
      worst = Math.max(worst, p.distanceTo(rig.planter.footPosition(i, target)));
      const planted = !rig.planter.isSwinging(i);
      if (planted && was[i]) slid = Math.max(slid, p.distanceTo(prev[i]));
      was[i] = planted;
      prev[i].copy(p);
      // Knee bends forward (pole = body-local +Z).
      const kneeP = worldPos(legs[i].lower), hipP = worldPos(legs[i].upper);
      const fwd = V(Math.sin(root.rotation.y), 0, Math.cos(root.rotation.y));
      const axis = V().subVectors(p, hipP).normalize();
      const off = V().subVectors(kneeP, hipP); off.addScaledVector(axis, -off.dot(axis));
      if (off.lengthSq() > 1e-8 && off.dot(fwd) < 0) kneeBack++;
    }
  }
  assert.ok(steps >= 6, `rig should walk (steps=${steps})`);
  assert.ok(worst < 1e-4, `ankle deviates from planter target by ${worst}`);
  assert.ok(slid < 1e-6, `planted ankle slid ${slid} m`);
  assert.equal(kneeBack, 0, "knees bend toward the body-local pole");
  const walkSteps = steps;

  // reset() (Actor plugin hook) re-plants feet under the current body pose.
  root.position.set(5, -0.15, 9);
  rig.reset();
  for (let i = 0; i < 2; i++) {
    const p = rig.planter.footPosition(i, target);
    assert.ok(Math.hypot(p.x - 5, p.z - 9) < 0.3 && !rig.planter.isSwinging(i), "reset plants feet under the body");
  }

  const growth = heapGrowth((i) => {
    const t = 4 + i / 60;
    root.position.set(0.1 * Math.sin(t), -0.15, 0.6 * t);
    rig.update(1 / 60);
  }, 5000);
  assert.ok(growth < ALLOC_LIMIT, `LegIKRig.update allocated (heap grew ${growth} B)`);
  console.log(`PASS [4/7] LegIKRig: ${walkSteps} steps, ankle err ${worst.toExponential(1)}, planted slide ${slid.toExponential(1)}, zero-alloc`);
}

// ---------------------------------------------------------------------------
// 5. ProceduralGait: purity, stance lift = 0, no slide, presets
// ---------------------------------------------------------------------------
{
  for (const name of Object.keys(GAIT_PRESETS)) {
    const g = createGait(name, { cycle: 1.3, stride: 0.7, lift: 0.15 });
    const n = g.legCount;
    const s = createGaitSample(n), s2 = createGaitSample(n);
    const rng = createSeededRng(5);
    let minPlanted = n, plantedFrames = 0, frames = 0;
    // Purity: out-of-order sampling reproduces the same values.
    for (let k = 0; k < 300; k++) {
      const t = rng() * 20 - 5;
      sampleGait(t, g, s);
      sampleGait(rng() * 100, g, s2);
      sampleGait(t, g, s2);
      assert.deepEqual(Array.from(s2.lift), Array.from(s.lift));
      assert.deepEqual(Array.from(s2.offset), Array.from(s.offset));
      assert.equal(s2.bodyY, s.bodyY);
    }
    const plantedWorld = new Float64Array(n).fill(NaN);
    for (let f = 0; f <= 2600; f++) {
      const t = f * 0.001;
      sampleGait(t, g, s);
      let planted = 0;
      for (let i = 0; i < n; i++) {
        const x = t / g.cycle - g.phases[i], f = x - Math.floor(x);
        const u = f < 1 ? f : 0;
        if (u < g.duty) {
          planted++;
          assert.equal(s.lift[i], 0, `${name}: stance foot height must be exactly 0`);
          assert.equal(s.swing[i], 0);
          const w = s.travel + s.offset[i];
          if (Number.isNaN(plantedWorld[i]) || u < 0.002) plantedWorld[i] = w;
          else assert.ok(Math.abs(w - plantedWorld[i]) < 1e-9, `${name}: planted foot slid`);
          plantedFrames++;
        } else {
          plantedWorld[i] = NaN;
          assert.ok(s.swing[i] >= 0 && s.swing[i] < 1 && s.lift[i] >= 0 && s.lift[i] <= g.lift + 1e-12, `${name}: swing lift in [0, lift]`);
        }
        frames++;
      }
      minPlanted = Math.min(minPlanted, planted);
    }
    const dutyMeasured = plantedFrames / frames;
    assert.ok(Math.abs(dutyMeasured - g.duty) < 0.01, `${name}: measured duty ${dutyMeasured} vs ${g.duty}`);
    const needPlanted = { biped: 1, quadruped: 3, hexapod: 3, octopod: 4 }[name];
    assert.ok(minPlanted >= needPlanted, `${name}: support polygon needs ≥${needPlanted} planted feet, got ${minPlanted}`);
  }

  // Swing curve: zero at both ends, plateau at 1, heavy drop (hangs high, descent packed at the end).
  assert.equal(swingLift(0), 0);
  assert.equal(swingLift(1), 0);
  assert.equal(swingLift(0.5), 1);
  for (const x of [0.05, 0.15, 0.3]) assert.ok(swingLift(1 - x) > swingLift(x), "foot hangs high and drops late (heavy slam)");

  // Continuity at lift-off and touchdown, and stride-wide sweep.
  const g = createGait("biped", { cycle: 1, stride: 0.8, duty: 0.6 });
  const s = createGaitSample(2);
  const at = (t) => { sampleGait(t, g, s); return [s.offset[0], s.lift[0]]; };
  const lo = nextLiftOff(0.1, g, 0);
  assert.ok(Math.abs(lo - 0.6) < 1e-12);
  const [o1, y1] = at(lo - 1e-7), [o2, y2] = at(lo + 1e-7);
  assert.ok(Math.abs(o1 - o2) < 1e-5 && Math.abs(o1 + 0.4) < 1e-5 && y1 === 0 && y2 < 1e-5, "continuous at lift-off, foot at -stride/2");
  const td = nextFootfall(0.7, g, 0);
  const [o3] = at(td - 1e-7), [o4, y4] = at(td + 1e-7);
  assert.ok(Math.abs(o3 - o4) < 1e-5 && Math.abs(o4 - 0.4) < 1e-5 && y4 === 0, "continuous at touchdown, foot at +stride/2");
  console.log("PASS [5/7] ProceduralGait: pure in t, stance height 0, no stance slide, duty, support counts for all presets");
}

// ---------------------------------------------------------------------------
// 6. Analytic footfalls, body motion, shake
// ---------------------------------------------------------------------------
{
  const g = createGait("hexapod", { cycle: 0.9, stride: 0.5 });
  const s = createGaitSample(g.legCount);
  for (let i = 0; i < g.legCount; i++) {
    for (const t of [-2.3, 0, 0.45, 3.1, 17.77]) {
      const nf = nextFootfall(t, g, i), lf = lastFootfall(t, g, i);
      assert.ok(nf > t && nf - t <= g.cycle + 1e-12 && lf <= t && t - lf < g.cycle, "footfall bracket");
      assert.ok(Math.abs(nf - lf - g.cycle) < 1e-9, "consecutive footfalls one cycle apart");
      sampleGait(nf + 1e-6, g, s);
      assert.ok(s.swing[i] === 0 && s.plantAge[i] < 1e-5, "just after the analytic footfall the foot is planted, age ~0");
      sampleGait(nf - 1e-6, g, s);
      assert.ok(s.swing[i] > 0.999, "just before the analytic footfall the foot ends its swing");
    }
  }

  // forEachFootfall over arbitrary frame windows equals brute-force detection; each touchdown reported once.
  const rng = createSeededRng(3);
  let t = 0, reported = 0, detected = 0;
  const lastSwing = new Float64Array(g.legCount).fill(0);
  sampleGait(0, g, s);
  for (let i = 0; i < g.legCount; i++) lastSwing[i] = s.swing[i];
  const times = [];
  while (t < 10) {
    const t1 = t + (0.2 + rng()) / 30;
    reported += forEachFootfall(t, t1, g, (leg, time) => {
      assert.ok(time > t && time <= t1, "footfall inside window");
      times.push(`${leg}@${time}`);
    });
    sampleGait(t1, g, s);
    for (let i = 0; i < g.legCount; i++) {
      if (lastSwing[i] > 0 && (s.swing[i] === 0 || s.swing[i] < lastSwing[i])) detected++;
      lastSwing[i] = s.swing[i];
    }
    t = t1;
  }
  assert.equal(reported, detected, "analytic footfall count matches sampled touchdowns");
  assert.ok(Math.abs(reported - g.legCount * (10 / g.cycle)) <= g.legCount, "touchdowns per leg = elapsed / cycle");
  assert.equal(new Set(times).size, times.length, "no duplicate footfalls across frame windows");

  // Body: periodic with half a cycle for a symmetric biped; sinks right after a touchdown; impact spikes.
  const b = createGait("biped", { cycle: 1.1, bob: 0, sink: 0.02 });
  const bs = createGaitSample(2);
  const y = (tt) => sampleGait(tt, b, bs).bodyY;
  for (const tt of [0.13, 0.4, 2.71]) assert.ok(Math.abs(y(tt) - y(tt + b.cycle / 2)) < 1e-12, "biped body motion repeats every half cycle");
  const tf = nextFootfall(0.2, b, 0);
  assert.ok(y(tf + 0.02) < y(tf) - 1e-4, "body sinks right after a touchdown");
  const imp = (tt) => sampleGait(tt, b, bs).impact;
  assert.ok(imp(tf + 1e-6) > imp(tf - 1e-6) + 0.9, "footfall impact spikes at touchdown");
  const sh = createGait("biped", { shake: 0.1 });
  sampleGait(0.3, sh, bs);
  assert.ok(bs.shakeY !== 0 && Number.isFinite(bs.shakeX), "footfall shake driven by shake amplitude");
  sampleGait(0.3, createGait("biped"), bs);
  assert.ok(bs.shakeX === 0 && bs.shakeY === 0 && bs.shakeZ === 0, "shake off by default");

  // Phase integration under a changing cadence: accumulating travel at `speed` keeps planted feet fixed.
  const pg = createGait("quadruped", { cycle: 1.0, stride: 0.6 });
  const ps = createGaitSample(4);
  let phase = 0, travel = 0, worstSlide = 0;
  const anchor = new Float64Array(4).fill(NaN);
  for (let f = 0; f < 2000; f++) {
    const dt = 1 / 240;
    pg.cycle = 1.0 + 0.4 * Math.sin(f * 0.004);
    sampleGaitPhase(phase, pg, ps);
    for (let i = 0; i < 4; i++) {
      if (ps.swing[i] > 0) { anchor[i] = NaN; continue; }
      const w = travel + ps.offset[i];
      if (Number.isNaN(anchor[i])) anchor[i] = w;
      else worstSlide = Math.max(worstSlide, Math.abs(w - anchor[i]));
    }
    travel += ps.speed * dt;
    phase += dt / pg.cycle;
  }
  assert.ok(worstSlide < 1e-9, `integrated phase: planted feet slid ${worstSlide} m under a varying cadence`);

  let falls = 0;
  const onFall = () => { falls++; };
  const growth = heapGrowth((i) => { sampleGait(i * 0.013, g, s); forEachFootfall(i * 0.013, (i + 1) * 0.013, g, onFall); });
  assert.ok(falls > 0, "footfalls enumerated during the allocation probe");
  assert.ok(growth < ALLOC_LIMIT, `sampleGait / forEachFootfall allocated (heap grew ${growth} B)`);
  console.log(`PASS [6/7] Analytic footfalls (${reported} over jittered frames), body sink/periodicity, impact, phase sampling, zero-alloc`);
}

// ---------------------------------------------------------------------------
// 7. Cadence from leg length and speed
// ---------------------------------------------------------------------------
{
  assert.ok(Math.abs(naturalCycleTime(1.0, 0.985) - 1.12) < 1e-12, "reference leg reproduces the cadence table");
  assert.ok(Math.abs(naturalCycleTime(2.5, 0.985) - (0.98 + (0.78 - 0.98) * 0.5)) < 1e-12, "linear interpolation between table rows");
  // Dynamic similarity: 4x leg length at 2x speed = same Froude number, 2x cycle time.
  assert.ok(Math.abs(naturalCycleTime(2.0, 3.94) - 2 * naturalCycleTime(1.0, 0.985)) < 1e-9, "Froude scaling of cadence");

  let prevT = Infinity;
  for (let v = 0.5; v <= 8; v += 0.25) {
    const T = gaitCycleTime(v, 0.9, 0.6);
    assert.ok(T <= prevT + 1e-12, "cycle time shortens as speed rises");
    assert.ok(v * 0.6 * T <= 0.9 * 0.9 + 1e-12, "stance length capped by leg length (no foot slide)");
    prevT = T;
  }
  assert.equal(gaitCycleTime(0.1, 0.9, 0.6), naturalCycleTime(0.1, 0.9), "crawl speed uses the natural cadence");
  assert.ok(gaitCycleTime(1.5, 2.0, 0.6) > gaitCycleTime(1.5, 0.8, 0.6), "longer legs step slower at the same speed");

  const g = createGait("biped", { duty: 0.62 });
  const s = createGaitSample(2);
  for (const v of [0, 0.8, 1.6, 4.2]) {
    fitGaitToSpeed(g, v, 0.95);
    sampleGait(0.5, g, s);
    assert.ok(Math.abs(s.speed - v) < 1e-12, `fitted gait moves at ${v} m/s (got ${s.speed})`);
  }
  console.log("PASS [7/7] Cadence: table, Froude scaling, stance cap, monotonic, fitGaitToSpeed");
}
