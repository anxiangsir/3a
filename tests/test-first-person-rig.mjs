// Verification suite for FirstPersonRig: WeaponFeel, ViewModelRig, AimAssist, AttackMagnet.
import assert from "node:assert/strict";

import {
  WeaponFeel,
  ViewModelRig,
  AimAssist,
  AttackMagnet,
  spreadDirection,
} from "../packages/action-3d/FirstPersonRig.js";
import { createSeededRng } from "../packages/action-3d/InstancedScatter.js";
import { heapStats } from "bun:jsc";

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

function testSpreadBloomsAndRecovers() {
  const feel = new WeaponFeel();
  const o = feel.opts;
  const rng = createSeededRng(7);
  const dt = 1 / 120;
  const spreads = [];
  // Hold the trigger until bloom saturates.
  for (let f = 0; spreads.length < 10; f++) {
    feel.update(dt, { moveSpeed: 0 });
    while (feel.canFire()) spreads.push(feel.fire(rng).spread);
  }
  near(spreads[0], o.hipSpread, 1e-12, "first shot uses base hip spread");
  for (let i = 1; i < 7; i++) assert.ok(spreads[i] > spreads[i - 1], `spread grows shot to shot (${i})`);
  // Recurrence: bloom_{n+1} = min(1, max(0, bloom_n - interval·recovery) + perShot) between shots ~ fireInterval apart.
  assert.ok(spreads[9] <= o.hipSpread + o.hipBloomSpread * o.bloomMax + 1e-12, "bloom saturates at bloomMax");

  // Recovery is linear at bloomRecovery/s: back to base after exactly bloom/bloomRecovery seconds.
  const b = feel.bloom;
  assert.ok(b > 0.5, "bloom accumulated under sustained fire");
  const tBack = b / o.bloomRecovery;
  feel.update(tBack * 0.5, null);
  near(feel.spread(), o.hipSpread + 0.5 * b * o.hipBloomSpread, 1e-12, "half-way recovery is linear");
  feel.update(tBack * 0.5 - 1e-6, null);
  assert.ok(feel.spread() > o.hipSpread, "not yet recovered just before bloom/recovery seconds");
  feel.update(2e-6, null);
  near(feel.spread(), o.hipSpread, 1e-15, "spread back to base after bloom/recovery seconds");
}

function testAdsAndPenalties() {
  const feel = new WeaponFeel();
  const o = feel.opts;
  feel.update(0.1, { ads: true });
  near(feel.ads, 1 - Math.exp(-o.adsRate * 0.1), 1e-12, "ADS blend follows exponential approach");
  feel.update(2, { ads: true });
  near(feel.spread(), o.adsSpread, 1e-9, "ADS spread converges to adsSpread");
  assert.ok(o.adsSpread < o.hipSpread / 5, "ADS cone much tighter than hip");

  const hip = new WeaponFeel();
  hip.update(1 / 60, { moveSpeed: 0 });
  const still = hip.spread();
  hip.update(1 / 60, { moveSpeed: 1.4 });
  near(hip.spread(), still, 1e-15, "walking below threshold adds nothing");
  hip.update(1 / 60, { moveSpeed: 4 });
  near(hip.spread() - still, o.movePenalty, 1e-15, "moving adds movePenalty");
  hip.update(1 / 60, { moveSpeed: 4, airborne: true });
  near(hip.spread() - still, o.movePenalty + o.airPenalty, 1e-15, "airborne adds airPenalty on top");

  // ADS also scales recoil kick by (1 - adsRecoilReduction).
  const a = new WeaponFeel(), h = new WeaponFeel();
  a.update(5, { ads: 1 });
  h.update(5, { ads: 0 });
  const r1 = createSeededRng(3), r2 = createSeededRng(3);
  const sa = a.fire(r1, { x: 0, y: 0, spread: 0, climb: 0 });
  const sh = h.fire(r2, { x: 0, y: 0, spread: 0, climb: 0 });
  near(a.pitchKick / h.pitchKick, 1 - o.adsRecoilReduction, 1e-6, "ADS reduces recoil pitch");
  near(sa.climb / sh.climb, 1 - o.adsRecoilReduction, 1e-6, "ADS reduces permanent climb");
  near(sa.x / sh.x, sa.spread / sh.spread, 1e-9, "same rng draws scale with spread");
}

function testShotDistributionAndDirection() {
  const feel = new WeaponFeel({ bloomPerShot: 0, traumaPerShot: 0 });
  const rng = createSeededRng(99);
  const s = feel.spread();
  let sumR2 = 0, sumX = 0, sumY = 0;
  const N = 40000;
  for (let i = 0; i < N; i++) {
    const shot = feel.fire(rng);
    const r2 = shot.x * shot.x + shot.y * shot.y;
    assert.ok(r2 <= s * s * (1 + 1e-12), "offset inside spread disc");
    sumR2 += r2; sumX += shot.x; sumY += shot.y;
  }
  // Uniform in a disc of radius s: E[r²] = s²/2, mean offset 0.
  near(sumR2 / N / (s * s), 0.5, 0.01, "uniform-in-disc second moment");
  near(sumX / N / s, 0, 0.01, "no horizontal bias");
  near(sumY / N / s, 0, 0.01, "no vertical bias");

  const dir = spreadDirection({ x: 0, y: 0, z: -1 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0.01, y: -0.02 }, { x: 0, y: 0, z: 0 });
  near(Math.hypot(dir.x, dir.y, dir.z), 1, 1e-12, "direction is unit length");
  near(Math.atan2(dir.x, -dir.z), 0.01, 1e-4, "right offset maps to right axis");
  near(dir.y / -dir.z, -0.02, 1e-12, "up offset maps to up axis");
}

function testRecoilDampsToZero() {
  const feel = new WeaponFeel();
  const o = feel.opts;
  const rng = createSeededRng(11);
  feel.fire(rng);
  near(feel.pitchKick, o.recoilPitch, 1e-15, "one shot kicks recoilPitch");
  assert.ok(Math.abs(feel.yawKick) <= o.recoilYaw && feel.yawKick !== 0, "yaw kick random within ±recoilYaw");
  const y0 = feel.yawKick;
  feel.update(0.2, null);
  near(feel.pitchKick, o.recoilPitch * Math.exp(-o.recoilReturn * 0.2), 1e-15, "pitch kick exponential return");
  near(feel.yawKick, y0 * Math.exp(-o.recoilReturn * 0.2), 1e-15, "yaw kick exponential return");
  near(feel.gunKickBack, o.kickBack * Math.exp(-o.kickBackReturn * 0.2), 1e-15, "gun kick-back return");
  near(feel.trauma, o.traumaPerShot - 0.2 * o.traumaDecay < 0 ? 0 : o.traumaPerShot - 0.2 * o.traumaDecay, 1e-15, "trauma linear decay");
  for (let i = 0; i < 180; i++) feel.update(1 / 60, null);
  assert.ok(Math.abs(feel.pitchKick) < 1e-9 && Math.abs(feel.yawKick) < 1e-9, "camera recoil back to zero");
  assert.ok(Math.abs(feel.gunKickBack) < 1e-12 && Math.abs(feel.gunKickRoll) < 1e-12, "gun kick back to zero");
  assert.equal(feel.trauma, 0, "trauma fully decays");
}

function runWeaponScript(dt, seed) {
  const feel = new WeaponFeel();
  const rng = createSeededRng(seed);
  const T = 2.6;
  const frames = Math.round(T / dt);
  let shots = 0, climb = 0, sx = 0;
  for (let f = 0; f < frames; f++) {
    const t = f * dt;
    feel.update(dt, { moveSpeed: t < 0.9 ? 3 : 0, airborne: false, ads: t >= 0.6 - 1e-9 });
    while (t < 1.2 && feel.canFire()) {
      const s = feel.fire(rng);
      climb += s.climb; sx += s.x; shots++;
    }
  }
  return { feel, shots, climb, sx };
}

function testWeaponFrameRateIndependence() {
  const counts = [1 / 30, 1 / 60, 1 / 144].map((dt) => runWeaponScript(dt, 5).shots);
  for (const c of counts) near(c, 1.2 * 11.5, 1.01, "held-trigger cadence matches fireInterval");
  // Recovery after the last shot: everything converges to the same rest state regardless of dt.
  const a = runWeaponScript(1 / 30, 5).feel, b = runWeaponScript(1 / 240, 5).feel;
  near(a.ads, b.ads, 1e-9, "ADS blend dt-independent");
  near(a.bloom, b.bloom, 1e-12, "bloom recovered identically");
  // Exact split equivalence without firing: one 0.5 s step equals 120 small ones.
  const c = new WeaponFeel(), d = new WeaponFeel();
  for (const w of [c, d]) { w.fire(createSeededRng(1)); w.fire(createSeededRng(2)); }
  c.update(0.5, { ads: true });
  for (let i = 0; i < 120; i++) d.update(0.5 / 120, { ads: true });
  for (const k of ["ads", "bloom", "pitchKick", "yawKick", "gunKickBack", "gunKickRoll", "trauma"]) near(c[k], d[k], 1e-12, `split-invariant ${k}`);
}

function testWeaponDeterminism() {
  const a = runWeaponScript(1 / 60, 42), b = runWeaponScript(1 / 60, 42), c = runWeaponScript(1 / 60, 43);
  assert.equal(a.sx, b.sx, "same seed → identical shot pattern");
  assert.equal(a.feel.yawKick, b.feel.yawKick, "same seed → identical recoil");
  assert.notEqual(a.sx, c.sx, "different seed → different pattern");
}

function testBobMatchesStepFrequency() {
  const rig = new ViewModelRig();
  const dt = 1 / 240, speed = 4.5, T = 8;
  const frames = Math.round(T / dt);
  let steps = 0;
  const eye = [], stepFrames = [], lat = [];
  for (let f = 0; f < frames; f++) {
    const out = rig.update(dt, null, { moveSpeed: speed, grounded: true });
    steps += out.steps;
    if (out.steps) stepFrames.push(f);
    eye.push(out.eyeOffset);
    lat.push(out.gunX);
  }
  const expectedSteps = (T * speed) / rig.opts.stepLength;
  near(steps, expectedSteps, 1, "step count = speed·T/stepLength");
  // Vertical bob: count local minima after amplitude settles (skip first second).
  const start = Math.round(1 / dt);
  const minima = [];
  for (let f = start + 1; f < frames - 1; f++) if (eye[f] < eye[f - 1] && eye[f] <= eye[f + 1]) minima.push(f);
  const stepsAfter = stepFrames.filter((f) => f > start).length;
  near(minima.length, stepsAfter, 1, "one vertical bob cycle per step");
  // Foot plant coincides with the bob trough.
  for (const m of minima) assert.ok(stepFrames.some((s) => Math.abs(s - m) <= 1), `bob trough at frame ${m} aligns with a step`);
  // Lateral sway: one cycle per two steps.
  let latMax = 0;
  for (let f = start + 1; f < frames - 1; f++) if (lat[f] > lat[f - 1] && lat[f] >= lat[f + 1]) latMax++;
  near(latMax, stepsAfter / 2, 1, "lateral sway at half step frequency");

  const idle = new ViewModelRig();
  let idleSteps = 0;
  for (let f = 0; f < 240; f++) idleSteps += idle.update(1 / 60, null, { moveSpeed: 0.5 }).steps;
  assert.equal(idleSteps, 0, "no steps below bobMinSpeed");
  const air = new ViewModelRig();
  for (let f = 0; f < 240; f++) assert.equal(air.update(1 / 60, null, { moveSpeed: 6, grounded: false }).steps, 0, "no steps airborne");
}

function testFovShakeAndReload() {
  const feel = new WeaponFeel();
  const rig = new ViewModelRig();
  const o = rig.opts;
  feel.update(3, { ads: false });
  near(rig.update(1 / 60, feel, null).fov, o.hipFov, 1e-9, "hip FOV");
  feel.update(3, { ads: true });
  near(rig.update(1 / 60, feel, null).fov, o.adsFov, 1e-6, "ADS FOV");
  const sprintRig = new ViewModelRig();
  for (let i = 0; i < 300; i++) sprintRig.update(1 / 60, null, { moveSpeed: 7, sprint: true });
  near(sprintRig.out.fov, o.hipFov + o.sprintFov, 1e-6, "sprint widens FOV");

  // Shake scales with trauma²: zero with no trauma, bounded by amplitude·trauma²/2.
  const calm = new ViewModelRig();
  const still = new WeaponFeel();
  for (let i = 0; i < 60; i++) {
    const out = calm.update(1 / 60, still, null);
    assert.equal(Math.abs(out.camRoll), 0, "no trauma → no roll shake");
  }
  const shaky = new ViewModelRig({ seed: 1 });
  const hot = new WeaponFeel({ traumaDecay: 0 });
  hot.addTrauma(0.5);
  let maxRoll = 0, seqA = [];
  for (let i = 0; i < 120; i++) {
    const out = shaky.update(1 / 60, hot, null);
    maxRoll = Math.max(maxRoll, Math.abs(out.camRoll));
    seqA.push(out.camRoll);
  }
  assert.ok(maxRoll > 0, "trauma produces shake");
  assert.ok(maxRoll <= o.shakeRoll * 0.25 * 0.5 + 1e-12, "shake bounded by amplitude·trauma²/2");
  const shaky2 = new ViewModelRig({ seed: 1 }), shaky3 = new ViewModelRig({ seed: 2 });
  const seqB = [], seqC = [];
  for (let i = 0; i < 120; i++) { seqB.push(shaky2.update(1 / 60, hot, null).camRoll); seqC.push(shaky3.update(1 / 60, hot, null).camRoll); }
  assert.deepEqual(seqA, seqB, "seeded shake is deterministic");
  assert.notDeepEqual(seqA, seqC, "different seed → different shake");

  // Reload: smoothstep segments, completes once after reloadTime.
  const r = new ViewModelRig();
  assert.equal(r.startReload(), true);
  assert.equal(r.startReload(), false, "cannot restart mid-reload");
  let done = 0, minMag = 0, doneAt = -1;
  const dt = 1 / 100;
  for (let f = 0; f < 300; f++) {
    const out = r.update(dt, null, null);
    minMag = Math.min(minMag, out.magY);
    if (out.reloadDone) { done++; doneAt = (f + 1) * dt; }
  }
  assert.equal(done, 1, "reloadDone fires exactly once");
  near(doneAt, o.reloadTime, dt, "reload lasts reloadTime");
  near(minMag, -0.4, 1e-9, "magazine fully drops mid-reload");
  assert.equal(r.out.magY, 0, "magazine back after reload");
  assert.equal(r.reloading, false);
  const pose = new ViewModelRig();
  const base = pose.update(1 / 60, null, null).gunRZ;
  pose.startReload();
  for (let i = 0; i < 50; i++) pose.update(1 / 60, null, null);
  assert.ok(pose.out.gunRZ > base + 0.5, "gun rolls in during reload");
}

function testRigFrameRateIndependence() {
  const run = (dt) => {
    const feel = new WeaponFeel({ traumaDecay: 0.5 });
    feel.addTrauma(0.8);
    const rig = new ViewModelRig({ seed: 9 });
    const frames = Math.round(1.5 / dt);
    let steps = 0;
    for (let f = 0; f < frames; f++) {
      feel.update(dt, { ads: f * dt >= 0.5 - 1e-9 });
      steps += rig.update(dt, feel, { moveSpeed: 3.7, sprint: false }).steps;
    }
    return { out: { ...rig.out }, steps };
  };
  const a = run(1 / 30), b = run(1 / 240);
  for (const k of ["camPitch", "camYaw", "camRoll", "eyeOffset", "fov", "gunX", "gunY", "gunZ", "gunRX", "gunRY", "gunRZ"]) near(a.out[k], b.out[k], 1e-6, `rig ${k} dt-independent`);
  assert.equal(a.steps, b.steps, "same step count");
}

// View basis from yaw/pitch: forward = (cp·sy, sp, cp·cy), right = (-cy, 0, sy), up = right × forward.
function basis(view) {
  const sy = Math.sin(view.yaw), cy = Math.cos(view.yaw), sp = Math.sin(view.pitch), cp = Math.cos(view.pitch);
  view.forward.x = cp * sy; view.forward.y = sp; view.forward.z = cp * cy;
  view.right.x = -cy; view.right.y = 0; view.right.z = sy;
  const f = view.forward, r = view.right;
  view.up.x = r.y * f.z - r.z * f.y; view.up.y = r.z * f.x - r.x * f.z; view.up.z = r.x * f.y - r.y * f.x;
  return view;
}
const makeView = (yaw = 0, pitch = 0) => basis({ yaw, pitch, position: { x: 0, y: 0, z: 0 }, forward: { x: 0, y: 0, z: 0 }, right: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 0 } });
const applyTurn = (view, out) => { view.yaw -= out.turnRight; view.pitch += out.turnUp; basis(view); };
const angleTo = (view, p) => {
  const n = Math.hypot(p.x, p.y, p.z);
  return Math.acos(Math.min(1, (view.forward.x * p.x + view.forward.y * p.y + view.forward.z * p.z) / n));
};

function testAimAssist() {
  const assist = new AimAssist();
  const o = assist.opts;
  const tgt = [{ position: { x: Math.sin(-0.04) * 20, y: 0.6, z: Math.cos(0.04) * 20 }, radius: 0.3 }];
  // Outside every cone: no slowdown, no pull.
  const far = [{ position: { x: 10, y: 0, z: 10 }, radius: 0.3 }];
  const outFar = assist.update(1 / 60, makeView(), far, true);
  assert.equal(outFar.lookScale, 1);
  assert.equal(outFar.turnRight, 0);
  assert.equal(outFar.turnUp, 0);
  assert.equal(outFar.target, -1);
  const behind = [{ position: { x: 0, y: 0, z: -10 }, radius: 0.3 }];
  assert.equal(assist.update(1 / 60, makeView(), behind).target, -1, "targets behind the camera ignored");

  // Inside the cone: slowed, pulled at bounded angular speed, monotonic approach, no overshoot.
  const view = makeView();
  let prev = angleTo(view, tgt[0].position);
  assert.ok(prev < o.coneAngle + Math.atan2(0.3, 20), "test target starts inside cone");
  const dt = 1 / 60;
  for (let f = 0; f < 120; f++) {
    const out = assist.update(dt, view, tgt, true);
    assert.ok(out.lookScale < 1 && out.lookScale >= 1 - o.slowdown, "look slowed inside cone");
    assert.ok(Math.hypot(out.turnRight, out.turnUp) <= o.maxPullRate * dt + 1e-15, "pull rate bounded");
    applyTurn(view, out);
    const ang = angleTo(view, tgt[0].position);
    assert.ok(ang <= prev + 1e-12, "angle never increases");
    prev = ang;
  }
  assert.ok(prev < o.settleAngle * 1.5, "settles on target");

  // A huge frame cannot snap: pull bounded by maxPullRate·dt.
  const big = assist.update(0.05, makeView(), tgt, true);
  near(Math.hypot(big.turnRight, big.turnUp), o.maxPullRate * 0.05, 1e-12, "large dt pulls exactly maxPullRate·dt");
  // Disengaged: slowdown still applies, but no steering.
  const idle = assist.update(dt, makeView(), tgt, false);
  assert.ok(idle.lookScale < 1);
  assert.equal(idle.turnRight, 0);
  assert.equal(idle.turnUp, 0);
  // Dead targets ignored.
  assert.equal(assist.update(dt, makeView(), [{ ...tgt[0], alive: false }]).target, -1);

  // dt split invariance.
  const run = (step) => {
    const v = makeView();
    for (let t = 0; t < Math.round(0.1 / step); t++) applyTurn(v, assist.update(step, v, tgt, true));
    return angleTo(v, tgt[0].position);
  };
  near(run(1 / 30), run(1 / 240), 2e-5, "pull dt-independent");
}

function testAttackMagnet() {
  const mag = new AttackMagnet({ range: 6, maxAngle: Math.PI / 2, distanceWeight: 1, angleWeight: 1, reach: 1, slideSpeed: 6, maxSlide: 3 });
  const origin = { x: 0, y: 0, z: 0 }, fwd = { x: 0, z: 1 };
  const targets = [
    { position: { x: 2 * Math.sin(1.2), y: 0, z: 2 * Math.cos(1.2) }, radius: 0 }, // near, 1.2 rad off
    { position: { x: 0.2, y: 0, z: 4 }, radius: 0 }, // farther, almost straight ahead
    { position: { x: 0, y: 0, z: -1 }, radius: 0 }, // behind
    { position: { x: 0, y: 0, z: 9 }, radius: 0 }, // out of range
  ];
  const score = (i) => {
    const p = targets[i].position;
    return Math.hypot(p.x, p.z) / 6 + Math.abs(Math.atan2(p.x, p.z)) / (Math.PI / 2);
  };
  const pick = mag.select(origin, fwd, targets);
  assert.equal(pick.index, score(1) < score(0) ? 1 : 0, "lowest weighted score wins");
  assert.equal(pick.index, 1);
  near(pick.score, score(1), 1e-12, "score reported");
  const nearest = new AttackMagnet({ ...mag.opts, angleWeight: 0 }).select(origin, fwd, targets);
  assert.equal(nearest.index, 0, "distance-only weighting picks nearest in cone");
  assert.equal(mag.select(origin, fwd, [targets[2], targets[3]]).index, -1, "behind / out of range ignored");

  // Slide stops exactly at reach from the target's surface, never past, regardless of dt.
  const slide = (dt, target) => {
    const m = new AttackMagnet({ reach: 1, slideSpeed: 6, maxSlide: 3, range: 10 });
    const pos = { x: 0, y: 0, z: 0 };
    assert.equal(m.begin(pos, fwd, [target]), 0);
    let total = 0;
    for (let i = 0; i < Math.ceil(2 / dt); i++) {
      const out = m.step(dt, pos);
      pos.x += out.dx; pos.z += out.dz; total += out.moved;
      assert.ok(out.moved <= 6 * dt + 1e-12, "slide speed bounded");
      const d = Math.hypot(target.position.x - pos.x, target.position.z - pos.z);
      assert.ok(d >= 1 + (target.radius ?? 0) - 1e-9, "never passes attack distance");
    }
    return { pos, total, yaw: m.out.yaw };
  };
  const tgtNear = { position: { x: 1, y: 0, z: 2.5 }, radius: 0.5 };
  const standoff = 1.5, d0 = Math.hypot(1, 2.5);
  for (const dt of [1 / 144, 1 / 30, 1 / 7, 0.5]) {
    const r = slide(dt, tgtNear);
    near(r.total, d0 - standoff, 1e-9, `slides exactly to reach (dt=${dt})`);
    near(r.yaw, Math.atan2(1, 2.5), 1e-12, "faces target");
  }
  const tgtFar = { position: { x: 0, y: 0, z: 8 }, radius: 0 };
  for (const dt of [1 / 60, 0.25]) near(slide(dt, tgtFar).total, 3, 1e-9, `slide limited by maxSlide (dt=${dt})`);

  // Target already within reach: no movement.
  const m2 = new AttackMagnet({ reach: 1 });
  m2.begin(origin, fwd, [{ position: { x: 0, y: 0, z: 0.8 }, radius: 0 }]);
  assert.equal(m2.step(1 / 60, origin).moved, 0, "no slide when already in reach");
  m2.end();
  assert.equal(m2.step(1 / 60, origin).active, false);
}

// JSC grows heap capacity while a synchronous loop allocates (eden fills and collects); a non-allocating loop leaves it flat.
function heapProbe(fn, iters) {
  for (let i = 0; i < 2000; i++) fn(i);
  Bun.gc(true);
  const before = heapStats().heapCapacity;
  for (let i = 0; i < iters; i++) fn(i);
  return heapStats().heapCapacity - before;
}

function testZeroAllocation() {
  const feel = new WeaponFeel(), rig = new ViewModelRig(), assist = new AimAssist(), mag = new AttackMagnet();
  const rng = createSeededRng(1);
  const motion = { moveSpeed: 4, airborne: false, ads: true, grounded: true, sprint: false };
  const view = makeView();
  const targets = [{ position: { x: 0.3, y: 0.1, z: 10 }, radius: 0.4 }, { position: { x: -5, y: 0, z: 3 }, radius: 0.4 }];
  const pos = { x: 0, y: 0, z: 0 }, fwd = { x: 0, z: 1 };
  const dir = { x: 0, y: 0, z: 0 };
  const hot = (i) => {
    feel.update(1 / 60, motion);
    if (feel.canFire()) spreadDirection(view.forward, view.right, view.up, feel.fire(rng), dir);
    if ((i & 63) === 0) { rig.startReload(); mag.begin(pos, fwd, targets); }
    rig.update(1 / 60, feel, motion);
    assist.update(1 / 60, view, targets, true);
    mag.step(1 / 60, pos);
  };
  const N = 200_000;
  const sink = [];
  const control = heapProbe((i) => { sink[i & 1] = { a: i, b: i + 1 }; hot(i); }, N);
  assert.ok(control > 1_000_000, `probe detects a per-frame object allocation (control grew ${control} B)`);
  const grew = heapProbe(hot, N);
  assert.ok(grew < 128_000, `hot path allocates nothing per frame (heap capacity grew ${grew} B over ${N} frames)`);
}

const tests = [
  testSpreadBloomsAndRecovers,
  testAdsAndPenalties,
  testShotDistributionAndDirection,
  testRecoilDampsToZero,
  testWeaponFrameRateIndependence,
  testWeaponDeterminism,
  testBobMatchesStepFrequency,
  testFovShakeAndReload,
  testRigFrameRateIndependence,
  testAimAssist,
  testAttackMagnet,
  testZeroAllocation,
];
for (const t of tests) {
  t();
  console.log(`PASS ${t.name}`);
}
console.log(`PASS first-person-rig (${tests.length} tests)`);
