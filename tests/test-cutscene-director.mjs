// CutsceneDirector + CinematicGradePass:
//  - evaluate(t) is pure: sequential playback (forward and reverse) and arbitrary-order seeks give identical poses;
//  - crane / MonotoneTrack never overshoots monotone keys (Catmull-Rom on the same keys does = negative control);
//  - cues fire exactly once per crossing for small steps, huge steps, seeks and reverse playback;
//  - shot blends and the gameplay enter / exit hand-off are continuous (hard cut / hard exit = negative controls);
//  - grade / lights / impact frames / pulses / direction modules / fallback camera / TimeScaleStack / workbench nav;
//  - evaluate / update / apply allocate nothing per frame;
//  - GPU (headless Chrome + SwiftShader): the grade pass compiles and renders, is an exact copy at zero intensity
//    (also after event effects decay), and a negative impact frame darkens bright pixels.
import assert from "node:assert/strict";
import * as THREE from "three";
import { withHarnessPage, HARNESS_UNSUPPORTED_REASON } from "./papers/browser.mjs";
import {
  CutsceneDirector, MonotoneTrack, BakedSpring, bakeSpring, springAnchor, pulseEnvelope, applyCinematicLights,
  dolly, orbit, follow, ride, closeUp, crane, weightedLook, CameraPose,
} from "../packages/action-3d/CutsceneDirector.js";
import { TimeScaleStack } from "../packages/core/TimeScaleStack.js";
import { createSeededRng } from "../packages/action-3d/InstancedScatter.js";

const jsc = typeof Bun !== "undefined" ? await import("bun:jsc") : null;

const _hp = new THREE.Vector3();
const headPos = (t, out) => out.set(Math.sin(t * 0.7) * 3, 1.6 + 0.1 * Math.sin(t * 3), Math.cos(t * 0.5) * 2);
const headFrame = (t, m) => {
  m.makeRotationY(t * 0.4);
  headPos(t, _hp);
  return m.setPosition(_hp);
};
const bossPos = (t, out) => out.set(4 + Math.sin(t) * 0.5, 3, -6);

const CUES = [
  { id: "start", t: 0 }, { id: "a", t: 0.5 }, { id: "b1", t: 2 }, { id: "b2", t: 2 }, { id: "c", t: 3.333 },
  { id: "d", t: 7 }, { id: "e", t: 11.9 }, { id: "end", t: 12 },
];

function makeDirector(extra = {}) {
  return new CutsceneDirector({
    fps: 24,
    shots: [
      { id: "s1", duration: 2, camera: dolly({ from: [0, 2, 10], to: [0, 2.5, 7], look: [0, 1.5, 0], fov: 45, fovTo: 38 }), grade: { exposure: 1.1, split: 0.2 }, lights: { rim: { direction: [0, 0.4, -1], color: "#eeffb0", intensity: 0.8 }, exposure: 1.05 } },
      { id: "s2", duration: 2, blendIn: 0.5, camera: orbit({ center: bossPos, radius: 9, yaw: 0.2, yawTo: 1.2, height: 2 }), grade: (s, g) => { g.exposure = 1 + 0.3 * pulseEnvelope(s.t, 2.5, 0.05, 5); } },
      { id: "s3", duration: 1.5, camera: follow({ anchor: springAnchor(headPos, { tEnd: 13, frequency: 2, damping: 0.7 }), offset: [0, 1.5, -5], heading: (t) => t * 0.3 }) },
      { id: "s4", duration: 1.5, blendIn: 0.4, camera: ride({ frame: headFrame, from: [0.5, 0.6, -2], to: [0.4, 0.5, -1.6], look: [0, 0.2, 2] }) },
      { id: "s5", duration: 1.5, blendIn: 0.3, camera: closeUp({ frame: headFrame, offset: [0.05, 0.03, 0.1], look: [0, 0, 0] }) },
      {
        id: "s6", duration: 2.5, blendIn: 0.6,
        camera: weightedLook(crane({ keys: [[0, -6, 1, 8, 50], [1, -4, 3, 7, 44], [2.5, -1, 6, 6, 36]] }), {
          anchors: [[0, 1, 0], headPos, bossPos],
          weights: [[0, 1, 0, 0], [1, 0.2, 0.8, 0], [2.5, 0, 0.4, 0.6]],
          smoothing: 0.2, taps: 2, aim: [[0, 0, 0], [2.5, 8, 3]],
        }),
      },
      { id: "s7", duration: 1, camera: crane({ keys: [[11, 2, 1, 4], [11.5, 3, 1.5, 4], [12, 3.2, 3, 4]], look: bossPos, clock: "film" }) },
    ],
    cues: CUES,
    impacts: [{ t: 4, kind: "negative", frames: [0, 1] }, { t: 9, kind: "ink", frames: 3, center: [0.3, 0.6] }],
    pulses: [{ t: 3, field: "shake", amount: 0.8, decay: 4 }, { t: 6, field: "flash", amount: 0.9, attack: 0.02, decay: 10 }],
    rings: [{ t: 6.5, center: [0.4, 0.5], speed: 1.5, duration: 0.5 }],
    ...extra,
  });
}

const poseKey = (p) => [p.position.x, p.position.y, p.position.z, p.target.x, p.target.y, p.target.z, p.fov, p.roll];
const poseDist = (a, b) => a.position.distanceTo(b.position) + a.target.distanceTo(b.target) + Math.abs(a.fov - b.fov) * 0.01;

// ------------------------------------------------------------------------------------------------ 1. purity
{
  const A = makeDirector();
  const seq = [];
  A.begin({ enterBlend: 0 });
  for (let i = 0; i < 2000 && A.state === "playing"; i++) {
    A.update(1 / 60);
    seq.push([A.time, poseKey(A.frame.pose), A.frame.grade.exposure, A.frame.grade.negative]);
  }
  // reverse playback over the same director, then fresh seeks in a shuffled order on another instance
  const R = makeDirector({ autoExit: false });
  R.begin({ at: 12, enterBlend: 0 });
  R.speed = -1;
  for (let i = 0; i < 400; i++) {
    R.update(1 / 37);
    seq.push([R.time, poseKey(R.frame.pose), R.frame.grade.exposure, R.frame.grade.negative]);
  }
  const B = makeDirector();
  const f = B.createFrame();
  const rng = createSeededRng(5);
  const order = seq.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  let mismatches = 0;
  for (const i of order) {
    const [t, key, exp, neg] = seq[i];
    B.evaluate(t, f);
    const k2 = poseKey(f.pose);
    if (k2.some((v, n) => v !== key[n]) || f.grade.exposure !== exp || f.grade.negative !== neg) mismatches++;
  }
  assert.equal(mismatches, 0, `${mismatches}/${seq.length} seeks differ from sequential playback`);
  assert.ok(seq.every(([, k]) => k.every(Number.isFinite)), "all poses finite");
  console.log(`PASS [1] evaluate(t) pure: ${seq.length} sequential (fwd + reverse) frames == shuffled seeks, bit-exact`);
}

// ------------------------------------------------------------------------------------------------ 2. monotone crane
{
  const keys = [[0, 0], [1, 0], [1.2, 10], [3, 10.5], [3.5, 30], [6, 30], [6.1, 31]];
  const tr = new MonotoneTrack(keys);
  let prev = -Infinity, worst = 0;
  for (let i = 0; i <= 6100; i++) {
    const t = i / 1000, v = tr.sample(t);
    assert.ok(v >= prev - 1e-12, `monotone track decreased at t=${t}`);
    prev = v;
    const k = keys.findIndex((r, j) => j < keys.length - 1 && t >= r[0] && t <= keys[j + 1][0]);
    const lo = Math.min(keys[k][1], keys[k + 1][1]), hi = Math.max(keys[k][1], keys[k + 1][1]);
    worst = Math.max(worst, v - hi, lo - v);
  }
  assert.ok(worst <= 1e-9, `monotone track left a segment's key range by ${worst}`);
  for (const [t, y] of keys) assert.ok(Math.abs(tr.sample(t) - y) < 1e-12, `passes through key ${t}`);
  // no dead stop between distinct marks: the slope stays > 0 strictly inside rising segments
  for (const t of [0.5 + 0.6, 2, 3.25, 6.05]) {
    const s = (tr.sample(t + 1e-4) - tr.sample(t - 1e-4)) / 2e-4;
    assert.ok(s > 0, `slope at ${t} is ${s}`);
  }
  // negative control: Catmull-Rom (finite-difference tangents) on the same keys overshoots
  const cr = (t) => {
    let i = 0;
    while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
    const tan = (j) => (j === 0 ? (keys[1][1] - keys[0][1]) / (keys[1][0] - keys[0][0]) : j === keys.length - 1 ? (keys[j][1] - keys[j - 1][1]) / (keys[j][0] - keys[j - 1][0]) : (keys[j + 1][1] - keys[j - 1][1]) / (keys[j + 1][0] - keys[j - 1][0]));
    const h = keys[i + 1][0] - keys[i][0], s = (t - keys[i][0]) / h, s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * keys[i][1] + (s3 - 2 * s2 + s) * h * tan(i) + (3 * s2 - 2 * s3) * keys[i + 1][1] + (s3 - s2) * h * tan(i + 1);
  };
  let crWorst = 0;
  for (let i = 0; i <= 6100; i++) {
    const t = i / 1000, v = cr(t);
    const k = keys.findIndex((r, j) => j < keys.length - 1 && t >= r[0] && t <= keys[j + 1][0]);
    crWorst = Math.max(crWorst, v - Math.max(keys[k][1], keys[k + 1][1]), Math.min(keys[k][1], keys[k + 1][1]) - v);
  }
  assert.ok(crWorst > 0.5, `control: Catmull-Rom should overshoot (${crWorst})`);
  // the crane rig stays inside the box of its marks
  const D = makeDirector();
  const f = D.createFrame();
  for (let t = 11; t <= 12; t += 0.001) {
    D.evaluate(t, f);
    const p = f.pose.position;
    assert.ok(p.x >= 2 - 1e-9 && p.x <= 3.2 + 1e-9 && p.y >= 1 - 1e-9 && p.y <= 3 + 1e-9 && Math.abs(p.z - 4) < 1e-9, `crane left its marks at t=${t}`);
  }
  console.log(`PASS [2] crane monotone: max excursion ${worst.toExponential(1)} (Catmull-Rom control ${crWorst.toFixed(2)})`);
}

// ------------------------------------------------------------------------------------------------ 3. cues
{
  const sorted = ["start", "a", "b1", "b2", "c", "d", "e", "end"];
  const run = (dt, label) => {
    const log = [];
    const D = makeDirector({ onCue: (c, dir) => log.push(`${c.id}${dir > 0 ? "+" : "-"}`) });
    D.begin();
    for (let i = 0; i < 100000 && D.state === "playing"; i++) D.update(dt);
    assert.deepEqual(log, sorted.map((s) => `${s}+`), `${label}: ${log.join(",")}`);
  };
  run(1 / 60, "dt 1/60");
  run(1 / 7, "dt 1/7");
  run(0.9, "dt 0.9");
  run(25, "dt 25 (whole film in one step)");

  const log = [];
  const D = makeDirector({ autoExit: false, onCue: (c, dir) => log.push(`${c.id}${dir > 0 ? "+" : "-"}`) });
  D.begin();
  D.seek(5);
  assert.deepEqual(log, ["start+", "a+", "b1+", "b2+", "c+"]);
  log.length = 0;
  D.seek(5);
  D.update(0);
  assert.deepEqual(log, [], "re-seeking to the same time fires nothing");
  D.seek(1);
  assert.deepEqual(log, ["c-", "b2-", "b1-"], "backward seek fires crossed cues once, in reverse");
  log.length = 0;
  D.seek(12, { fireCues: false });
  assert.deepEqual(log, [], "silent seek");
  D.seek(6.9);
  assert.deepEqual(log, ["end-", "e-", "d-"], "silent seek moved the cursor");
  log.length = 0;
  D.seek(1);
  D.seek(12);
  assert.deepEqual(log, ["c-", "b2-", "b1-", "b1+", "b2+", "c+", "d+", "e+", "end+"]);
  // reverse playback from the end: every cue above t=0 fires backward exactly once
  log.length = 0;
  D.speed = -1;
  for (let i = 0; i < 2000 && D.time > 0; i++) D.update(1 / 30);
  assert.deepEqual(log, ["end-", "e-", "d-", "c-", "b2-", "b1-", "a-"]);
  // workbench navigation
  log.length = 0;
  D.speed = 1;
  D.seek(0, { fireCues: false });
  D.jumpShot(1);
  assert.equal(D.frame.shotId, "s2");
  D.jumpShot(1);
  assert.equal(D.frame.shotId, "s3");
  D.stepFrames(3);
  assert.equal(D.frame.frame, 4 * 24 + 3);
  D.jumpShot(-1);
  assert.equal(D.time, 4, "up arrow inside a shot goes to its start");
  D.jumpShot(-1);
  assert.equal(D.time, 2, "up arrow at a shot start goes to the previous shot");
  D.seekFrame(24 * 7);
  assert.equal(D.frame.shotId, "s5");
  assert.deepEqual(log, ["a+", "b1+", "b2+", "c+", "c-", "c+", "d+"]);
  console.log("PASS [3] cues: once per crossing for dt 1/60, 1/7, 0.9, 25, forward / backward / silent seeks and reverse playback");
}

// ------------------------------------------------------------------------------------------------ 4. continuity
{
  const D = makeDirector();
  const a = D.createFrame(), b = D.createFrame();
  const jump = (t, eps = 1e-6) => {
    D.evaluate(t - eps, a);
    D.evaluate(t + eps, b);
    return poseDist(a.pose, b.pose);
  };
  for (const t of [2, 5.5, 7, 8.5]) assert.ok(jump(t) < 1e-3, `blend boundary ${t} jumps ${jump(t)}`);
  // across each whole blend window: bounded velocity at 1 ms steps
  for (const [t0, w] of [[2, 0.5], [5.5, 0.4], [7, 0.3], [8.5, 0.6]]) {
    let maxStep = 0;
    for (let t = t0 - 0.01; t < t0 + w + 0.01; t += 1e-3) {
      D.evaluate(t, a);
      D.evaluate(t + 1e-3, b);
      maxStep = Math.max(maxStep, poseDist(a.pose, b.pose));
    }
    assert.ok(maxStep < 0.25, `blend ${t0}: max 1 ms step ${maxStep}`);
  }
  assert.ok(jump(4) > 0.5, `control: hard cut at 4 s should jump (${jump(4)})`);
  assert.ok(jump(11) > 0.5, `control: hard cut at 11 s should jump (${jump(11)})`);
  D.evaluate(2.25, a);
  assert.ok(a.blend > 0 && a.blend < 1, "mid-blend weight");

  // gameplay hand-off: the gameplay controller rewrites the camera each frame, the director blends on top
  const handoff = (exitBlend) => {
    const H = makeDirector({ enterBlend: 0.6, exitBlend });
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
    const gameplay = () => {
      cam.position.set(20, 5, 20);
      cam.lookAt(0, 0, 0);
    };
    gameplay();
    H.begin({ camera: cam, at: 11.2 });
    const ref = new CameraPose().fromCamera(cam);
    let prev = new THREE.Vector3(), maxStep = 0, first = null, lastPose = null;
    for (let i = 0; i < 400; i++) {
      gameplay();
      const applied = H.apply(cam);
      if (i === 0) first = cam.position.clone();
      if (i > 0) maxStep = Math.max(maxStep, cam.position.distanceTo(prev));
      prev.copy(cam.position);
      if (!applied) {
        lastPose = new CameraPose().fromCamera(cam);
        break;
      }
      H.update(1 / 60);
    }
    return { first, ref, maxStep, lastPose, fov: cam.fov, state: H.state };
  };
  const smooth = handoff(0.6), hard = handoff(0);
  assert.ok(smooth.first.distanceTo(smooth.ref.position) < 1e-9, "first hand-off frame is the gameplay camera");
  assert.equal(smooth.state, "idle");
  assert.ok(smooth.lastPose.position.distanceTo(smooth.ref.position) < 1e-9, "exit ends on the gameplay camera");
  assert.equal(smooth.fov, 60, "gameplay fov restored");
  assert.ok(hard.maxStep > 3 * smooth.maxStep, `control: hard exit jumps ${hard.maxStep} vs blended max step ${smooth.maxStep}`);
  console.log(`PASS [4] continuity: blended cuts < 1e-3, hard cuts > 0.5; hand-off max step ${smooth.maxStep.toFixed(3)} m vs hard exit ${hard.maxStep.toFixed(3)} m`);
}

// ------------------------------------------------------------------------------------------------ 5. grade / lights / registry / time scale / springs
{
  const D = makeDirector();
  const f = D.createFrame();
  D.evaluate(1, f);
  assert.equal(f.grade.exposure, 1.1);
  assert.equal(f.grade.split, 0.2);
  assert.equal(f.lights.rim.intensity, 0.8);
  assert.equal(f.lights.exposure, 1.05);
  assert.ok(Math.abs(f.lights.rim.color.r - new THREE.Color("#eeffb0").r) < 1e-9);
  D.evaluate(2.25, f);
  assert.ok(f.grade.exposure > 1 && f.grade.exposure < 1.1 && f.lights.rim.intensity > 0 && f.lights.rim.intensity < 0.8, "grade + lights blend across a shot change");
  for (const [frame, neg] of [[95, 0], [96, 1], [97, 1], [98, 0]]) {
    D.evaluate(frame / 24, f);
    assert.equal(f.grade.negative, neg, `impact frame ${frame}`);
  }
  D.evaluate(9 + 2 / 24, f);
  assert.equal(f.grade.ink, 1);
  assert.ok(Math.abs(f.grade.impactCenter.x - 0.3) < 1e-9);
  D.evaluate(6.03, f);
  assert.ok(f.grade.flash > 0.5, `flash pulse ${f.grade.flash}`);
  D.evaluate(6.75, f);
  assert.ok(f.grade.ringStrength > 0 && Math.abs(f.grade.ringRadius - 0.375) < 1e-9, "shock ring");
  D.evaluate(3.05, f);
  assert.ok(f.grade.shake > 0.6, "shake pulse");
  const sh = D.createFrame();
  makeDirector({ pulses: [] }).evaluate(3.05, sh);
  assert.ok(f.pose.position.distanceTo(sh.pose.position) > 1e-3, "shake moves the camera");

  // direction module runs last; a throwing rig falls back to the placeholder and is logged once
  const err = console.error;
  console.error = () => {};
  D.registerDirection({ cameras: { s2: () => { throw new Error("boom"); } }, grades: { s1: { exposure: 0.7 } } });
  for (let i = 0; i < 50; i++) D.evaluate(3 + i * 0.01, f);
  console.error = err;
  assert.equal(D.errors.length, 1, D.errors.join("\n"));
  assert.ok(f.pose.position.distanceTo(new THREE.Vector3(0, 2, 8)) < 0.5, "fallback pose");
  D.evaluate(1, f);
  assert.equal(f.grade.exposure, 0.7, "direction grade layered over the table");
  assert.equal(f.grade.split, 0.2);

  const rig = { key: new THREE.DirectionalLight(), rim: new THREE.DirectionalLight(), energy: new THREE.PointLight() };
  applyCinematicLights(f.lights, rig, { focus: new THREE.Vector3(1, 0, 0), distance: 10 });
  assert.ok(rig.rim.intensity === 0.8 && rig.rim.position.distanceTo(new THREE.Vector3(1, 0, 0).addScaledVector(new THREE.Vector3(0, 0.4, -1).normalize(), 10)) < 1e-6);

  // TimeScaleStack: channel and global scale
  const stack = new TimeScaleStack();
  stack.setChannel("cinematic", 0.5);
  const T = makeDirector({ timeScale: stack, timeScaleChannel: "cinematic" });
  T.begin();
  T.update(1);
  assert.equal(T.time, 0.5);
  T.update(1, 0);
  assert.equal(T.time, 0.5, "hitstop (global scale 0) freezes the cutscene");
  stack.playEffect("hitstop", { scale: 0, total: 0.1 });
  T.update(0.05, stack.evaluateGlobal(0.05));
  assert.equal(T.time, 0.5);

  // springs: baked once, pure lookups; under-damped overshoots, settles on the target
  const sp = bakeSpring((t) => (t < 0.5 ? 0 : 1), { tEnd: 4, frequency: 2, damping: 0.3 });
  let peak = 0;
  for (let t = 0; t < 4; t += 0.01) peak = Math.max(peak, sp.sample(t));
  assert.ok(peak > 1.2 && Math.abs(sp.sample(4) - 1) < 0.05, `spring peak ${peak}, end ${sp.sample(4)}`);
  assert.equal(sp.sample(1.234), sp.sample(1.234));
  assert.ok(sp instanceof BakedSpring);
  const sa = springAnchor([1, 2, 3], { tEnd: 1 });
  assert.ok(sa(0.5, new THREE.Vector3()).distanceTo(new THREE.Vector3(1, 2, 3)) < 1e-6);
  console.log("PASS [5] grade/lights blend, impact frames by frame number, pulses, rings, shake, registry fallback, TimeScaleStack, springs");
}

// ------------------------------------------------------------------------------------------------ 6. zero allocation
if (!jsc) console.log("SKIP [6] zero-alloc: the heap-capacity probe needs bun:jsc (run under bun)");
else {
  const D = makeDirector({ autoExit: false });
  const f = D.createFrame();
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  let acc = 0;
  const runEval = (iters) => {
    for (let i = 0; i < iters; i++) {
      D.evaluate((i * 0.0137) % 12, f);
      acc += f.pose.position.x;
    }
  };
  D.begin({ camera: cam });
  const runPlay = (iters) => {
    for (let i = 0; i < iters; i++) {
      cam.position.set(5, 3, 5);
      cam.lookAt(0, 0, 0);
      D.update(1 / 60);
      D.apply(cam);
      if (D.time >= 12) D.seek(0, { fireCues: false });
      acc += cam.position.y;
    }
  };
  const ring = new Array(64);
  const runLeaky = (iters) => {
    for (let i = 0; i < iters; i++) ring[i & 63] = new THREE.Vector3(i, 0, 0);
  };
  const measure = (fn, iters) => {
    fn(iters * 5);
    Bun.gc(true);
    const before = jsc.heapStats().heapCapacity;
    fn(iters);
    return jsc.heapStats().heapCapacity - before;
  };
  const iters = 20000;
  const leak = measure(runLeaky, iters);
  const evalBytes = measure(runEval, iters);
  const playBytes = measure(runPlay, iters);
  assert.ok(leak > 4 * 32768, `allocation probe is blind (${leak} B)`);
  assert.ok(evalBytes <= 32768, `evaluate allocated ${evalBytes} B over ${iters} calls`);
  assert.ok(playBytes <= 32768, `update+apply allocated ${playBytes} B over ${iters} frames`);
  assert.ok(Number.isFinite(acc));
  console.log(`PASS [6] zero-alloc: evaluate +${evalBytes} B, update+apply +${playBytes} B over ${iters} (control +${leak} B)`);
}

// ------------------------------------------------------------------------------------------------ 7. GPU grade pass
const W = 64, H = 48;
if (HARNESS_UNSUPPORTED_REASON) console.log(`SKIP [7] GPU grade pass: ${HARNESS_UNSUPPORTED_REASON}`);
else await (async () => {
const gpu = await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async ({ W, H }) => {
    const THREE = await import("three");
    const { CinematicGradePass } = await import("/packages/action-3d/CinematicGradePass.js");
    const { CutsceneDirector, dolly } = await import("/packages/action-3d/CutsceneDirector.js");
    const { EffectComposer } = await import("three/addons/postprocessing/EffectComposer.js");
    const { RenderPass } = await import("three/addons/postprocessing/RenderPass.js");
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c"), antialias: false });
    renderer.setSize(W, H, false);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    const gl = renderer.getContext();
    const mkRT = () => new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
    const read = (rt) => { const b = new Float32Array(W * H * 4); renderer.readRenderTargetPixels(rt, 0, 0, W, H, b); return b; };
    const inRT = mkRT(), outRT = mkRT();
    const fill = new THREE.ShaderMaterial({
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: "varying vec2 vUv; void main() { vec3 c = vec3(vUv.x * 0.8, vUv.y * 0.7, 0.5 + 0.4 * sin(vUv.x * 20.0)); if (vUv.x > 0.6 && vUv.y > 0.5) c = vec3(0.97, 0.95, 0.93); gl_FragColor = vec4(c, 1.0); }",
    });
    const fillScene = new THREE.Scene();
    fillScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), fill));
    const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    renderer.setRenderTarget(inRT); renderer.render(fillScene, ortho); renderer.setRenderTarget(null);
    const src = read(inRT);
    const lum = (b, i) => 0.2126 * b[i * 4] + 0.7152 * b[i * 4 + 1] + 0.0722 * b[i * 4 + 2];
    const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
    const pass = new CinematicGradePass({ width: W, height: H });
    const run = () => { pass.render(renderer, outRT, inRT); return read(outRT); };
    const r = { glErrors: [] };

    pass.update(0);
    r.identity = maxDiff(src, run());

    // negative impact frame: bright pixels go dark, dark pixels go light
    pass.grade.negative = 1;
    pass.update(0);
    const neg = run();
    let bIn = 0, bOut = 0, nb = 0, dIn = 0, dOut = 0, nd = 0;
    for (let i = 0; i < W * H; i++) {
      const l = lum(src, i);
      if (l > 0.85) { bIn += l; bOut += lum(neg, i); nb++; }
      if (l < 0.2) { dIn += l; dOut += lum(neg, i); nd++; }
    }
    r.neg = { brightIn: bIn / nb, brightOut: bOut / nb, nb, darkIn: dIn / nd, darkOut: dOut / nd, nd };
    pass.grade.reset();

    // every effect at once (director grade + game events), then all events decayed -> identity again
    const g = pass.grade;
    Object.assign(g, { exposure: 1.2, kick: 0.6, aberration: 1, split: 0.5, speed: 1, ringStrength: 0.03, ringRadius: 0.3, duotone: 0.4, ink: 0.5, flash: 0.1, fade: 0.1, seed: 3 });
    pass.hit({ strength: 1, center: [0.4, 0.5], flash: 0.5, impact: "ink" });
    pass.update(1 / 60);
    const all = run();
    r.allFinite = all.every(Number.isFinite);
    r.allDiff = maxDiff(src, all);
    g.speedMode = 1;
    r.parallelFinite = run().every(Number.isFinite);
    g.reset();
    pass.update(5);
    r.afterDecay = maxDiff(src, run());
    pass.hitstop(0.2, "negative");
    pass.update(0.1);
    const held = run();
    let heldBright = 0;
    for (let i = 0; i < W * H; i++) if (lum(src, i) > 0.85) heldBright += lum(held, i) / nb;
    r.hitstopBright = heldBright;
    pass.update(0.2);
    r.afterHitstop = maxDiff(src, run());
    r.glErrors.push(gl.getError());

    // director grade -> pass, inside a real EffectComposer chain rendering to screen
    const dir = new CutsceneDirector({
      shots: [{ id: "a", duration: 2, camera: dolly({ from: [0, 1, 4], to: [0, 1, 3], look: [0, 0.5, 0] }), grade: { split: 0.3, speed: 0.8 } }],
      impacts: [{ t: 1, kind: "negative", frames: [0, 1] }],
    });
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xffffff })));
    scene.add(new THREE.AmbientLight(0xffffff, 1), new THREE.DirectionalLight(0xffffff, 2));
    const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 50);
    const composer = new EffectComposer(renderer);
    composer.setSize(W, H);
    composer.addPass(new RenderPass(scene, camera));
    const cine = new CinematicGradePass({ width: W, height: H });
    composer.addPass(cine);
    for (const t of [0.5, 1, 1.5]) {
      const f = dir.evaluate(t);
      f.pose.applyTo(camera);
      cine.setGrade(f.grade).update(1 / 24);
      composer.render(1 / 24);
    }
    r.dirNegative = dir.evaluate(1).grade.negative;
    r.glErrors.push(gl.getError());
    return r;
  }, { W, H });
  ctx.assertNoErrors("grade pass");
  return out;
});
assert.deepEqual(gpu.glErrors, [0, 0], `GL errors ${gpu.glErrors}`);
assert.equal(gpu.identity, 0, `zero-intensity pass must copy its input exactly (max diff ${gpu.identity})`);
assert.ok(gpu.neg.nb > 50 && gpu.neg.nd > 20, JSON.stringify(gpu.neg));
assert.ok(gpu.neg.brightOut < 0.15 && gpu.neg.brightIn > 0.85, `negative frame darkens bright pixels ${JSON.stringify(gpu.neg)}`);
assert.ok(gpu.neg.darkOut > gpu.neg.darkIn + 0.4, `negative frame lifts dark pixels ${JSON.stringify(gpu.neg)}`);
assert.ok(gpu.allFinite && gpu.parallelFinite && gpu.allDiff > 0.1, `all-effects render ${gpu.allDiff}`);
assert.equal(gpu.afterDecay, 0, `event effects decay back to an exact copy (${gpu.afterDecay})`);
assert.ok(gpu.hitstopBright < 0.15, `hitstop holds the negative frame (${gpu.hitstopBright})`);
assert.equal(gpu.afterHitstop, 0, "negative released after the hitstop");
assert.equal(gpu.dirNegative, 1);
console.log(`PASS [7] GPU grade pass: identity diff ${gpu.identity}, negative bright ${gpu.neg.brightIn.toFixed(2)} -> ${gpu.neg.brightOut.toFixed(2)}, dark ${gpu.neg.darkIn.toFixed(2)} -> ${gpu.neg.darkOut.toFixed(2)}, all-effects diff ${gpu.allDiff.toFixed(2)}, composer chain clean`);
})();
console.log("\nAll CutsceneDirector / CinematicGradePass tests passed.");
