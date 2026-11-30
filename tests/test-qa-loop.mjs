// Verification suite for 3a.js QA loop upgrade:
//   1. KinematicsTelemetry + auditKinematicsTelemetry (walk flicker, bone snap, double-cover q/-q, yaw wrap, IK reach)
//   2. normalizeSelfTestAssertions (map / array / checks / error wrapper / cap)
//   3. audit3dKinematicsSource (bone snap, 30 Hz gait flicker, DIY skinning, comment stripping, vendor skip)
//   4. evaluateMobileViewportAudit (390x844 clean vs overflow)
//   5. buildContactSheetPng (pure-JS pngjs 2x2 grid compositing + burned-in tile labels + distinct tile colors)
//   6. Real-browser runGameQa() end-to-end integration (passing healthy game + failing defective game)
//
// Usage:
//   bun tests/test-qa-loop.mjs     (runs unit checks; on Windows skips Chrome step due to Bun+Playwright hang)
//   node tests/test-qa-loop.mjs    (runs unit checks + full headless Chrome runGameQa() integration tests)
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { DebugBridge } from "../packages/core/index.js";
import {
  KinematicsTelemetry,
  audit3dKinematicsSource,
  auditKinematicsTelemetry,
  evaluateMobileViewportAudit,
  normalizeSelfTestAssertions,
} from "../packages/qa/index.js";
import { buildContactSheetPng, findChromeExecutable, runGameQa } from "../scripts/qa-runner.mjs";

const IS_BUN = typeof Bun !== "undefined";

function makeAxisAngleQuat(ax, ay, az, rad) {
  const half = rad * 0.5;
  const s = Math.sin(half);
  const len = Math.hypot(ax, ay, az) || 1;
  return { x: (ax / len) * s, y: (ay / len) * s, z: (az / len) * s, w: Math.cos(half) };
}

function makeSolidPng(width, height, r, g, b) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

// ---------------------------------------------------------------------------
// 1. KinematicsTelemetry & auditKinematicsTelemetry
// ---------------------------------------------------------------------------
function testKinematicsTelemetry() {
  // Smooth motion across yaw wrap-around (+PI -> -PI) and quaternion double-cover (q vs -q).
  const bone = { quaternion: makeAxisAngleQuat(0, 1, 0, 0) };
  const tel = new KinematicsTelemetry({ bones: [bone] });
  const dt = 1 / 60;
  for (let i = 0; i < 20; i++) {
    const angle = i * 0.05; // 3 rad/s (well below 22 rad/s limit)
    const q = makeAxisAngleQuat(0, 1, 0, angle);
    // Alternate quaternion sign every odd frame to verify double-cover invariance (q === -q).
    const sign = i % 2 === 1 ? -1 : 1;
    bone.quaternion = { x: q.x * sign, y: q.y * sign, z: q.z * sign, w: q.w * sign };
    // Cross the +/-PI yaw seam smoothly (~3 rad/s).
    const rawYaw = 3.0 + i * 0.05;
    const wrappedYaw = Math.atan2(Math.sin(rawYaw), Math.cos(rawYaw));
    tel.sample({ dt, yaw: wrappedYaw, walk01: Math.min(1, i / 10), ikOverExtended: i === 5 });
  }
  const snap = tel.snapshot();
  assert.equal(snap.frames, 20);
  assert.equal(snap.boneCount, 1);
  assert.equal(snap.walkZeroFlips, 0);
  assert.ok(snap.maxBoneRadPerSec < 4, `expected smooth bone rate < 4 rad/s (got ${snap.maxBoneRadPerSec})`);
  assert.ok(snap.maxYawRadPerSec < 4, `expected smooth yaw rate < 4 rad/s across +/-PI seam (got ${snap.maxYawRadPerSec})`);
  assert.equal(snap.overExtendedIkCount, 1);

  const okChecks = auditKinematicsTelemetry({ hero: snap });
  assert.equal(okChecks.length, 4);
  assert.ok(okChecks.every((c) => c.ok), `expected all smooth kinematics checks to pass: ${JSON.stringify(okChecks)}`);

  // Defective motion: 30 Hz square-wave walk flicker + 1-frame 90 deg bone snap + yaw spin + 50% IK over-extension.
  const badBone = { quaternion: makeAxisAngleQuat(1, 0, 0, 0) };
  const bad = new KinematicsTelemetry({ bones: [badBone] });
  for (let i = 0; i < 16; i++) {
    const snapped = i === 8 ? Math.PI * 0.5 : 0; // 90 deg in 1 frame => ~94 rad/s
    badBone.quaternion = makeAxisAngleQuat(1, 0, 0, snapped);
    const flickerWalk = i % 2 === 0 ? 0.85 : 0.0; // 30 Hz square wave
    const badYaw = i === 7 ? 1.0 : 0.0; // 1 rad in 1 frame => 60 rad/s
    bad.sample({ dt, yaw: badYaw, walk01: flickerWalk, ikOverExtended: i % 2 === 0 });
  }
  const badSnap = bad.snapshot();
  assert.ok(badSnap.walkZeroFlips >= 4, `expected >= 4 walk zero flips, got ${badSnap.walkZeroFlips}`);
  assert.ok(badSnap.maxBoneRadPerSec > 80, `expected bone snap > 80 rad/s, got ${badSnap.maxBoneRadPerSec}`);
  assert.ok(badSnap.maxYawRadPerSec > 50, `expected yaw spike > 50 rad/s, got ${badSnap.maxYawRadPerSec}`);

  const badChecks = auditKinematicsTelemetry({ hero: badSnap });
  assert.equal(badChecks.length, 4);
  for (const c of badChecks) {
    assert.equal(c.ok, false, `expected ${c.name} to fail`);
    assert.ok(c.issues.length > 0, `expected actionable issue on ${c.name}`);
  }

  // Rigs with fewer than minFrames (default 5) are skipped cleanly.
  const tiny = new KinematicsTelemetry();
  tiny.sample({ dt, yaw: 0, walk01: 0 });
  assert.deepEqual(auditKinematicsTelemetry(tiny.snapshot()), []);
  console.log("PASS KinematicsTelemetry + auditKinematicsTelemetry");
}

// ---------------------------------------------------------------------------
// 2. normalizeSelfTestAssertions
// ---------------------------------------------------------------------------
function testNormalizeSelfTests() {
  const fromMap = normalizeSelfTestAssertions({
    passed: true,
    grounding: true,
    "camera clearance": { pass: false, detail: "camera clipped pillar at x=4" },
    hpBounds: { ok: true, detail: "hp in [0, 100]" },
  });
  assert.equal(fromMap.length, 3);
  assert.equal(fromMap[0].name, "self-test:grounding");
  assert.equal(fromMap[0].ok, true);
  assert.equal(fromMap[1].name, "self-test:camera-clearance");
  assert.equal(fromMap[1].ok, false);
  assert.equal(fromMap[1].issues[0], "camera clipped pillar at x=4");
  assert.equal(fromMap[2].ok, true);

  const fromArray = normalizeSelfTestAssertions([
    { name: "portal", passed: true },
    { name: "spawn", ok: false, issues: ["spawned inside wall"] },
  ]);
  assert.equal(fromArray.length, 2);
  assert.equal(fromArray[1].issues[0], "spawned inside wall");

  const fromErr = normalizeSelfTestAssertions({ __error: "runSelfTests() timed out after 10000ms" });
  assert.equal(fromErr.length, 1);
  assert.equal(fromErr[0].ok, false);
  assert.match(fromErr[0].issues[0], /timed out/);
  console.log("PASS normalizeSelfTestAssertions");
}

// ---------------------------------------------------------------------------
// 3. audit3dKinematicsSource
// ---------------------------------------------------------------------------
function testStaticKinematicsAudit() {
  const clean = audit3dKinematicsSource({
    "src/hero.js": `
      // Commented out bad pattern should NEVER trigger:
      // if (obj.isBone) bones[i].quaternion.copy(restQ);
      const url = "https://example.com/model.glb";
      if (obj.isBone) bones[i].quaternion.slerp(targetQ, 0.2);
    `,
    "vendor/third-party.js": `
      if (obj.isBone) bones[i].quaternion.copy(restQ);
    `,
  }, { hasFixedLogicTick: true });
  assert.equal(clean.ok, true, `expected clean sources to pass, got: ${JSON.stringify(clean.warnings)}`);
  assert.equal(clean.scannedFiles, 1, "vendor/ should be skipped");

  const bad = audit3dKinematicsSource({
    "src/snap.js": `
      function resetPose(bones, rest) {
        if (bones[0].isBone) bones[0].quaternion.copy(rest);
      }
    `,
    "src/flicker.js": `
      function update(actor, prev) {
        const d = Math.hypot(actor.x - prev.x, actor.z - prev.z);
        const isWalking = d > 0.001;
        return isWalking;
      }
    `,
    "src/diy.js": `
      const loader = new GLTFLoader();
      geo.setAttribute("skinIndex", buf);
      const spine = "RightUpLeg";
    `,
  }, { hasFixedLogicTick: true });
  assert.equal(bad.ok, false);
  assert.equal(bad.warningCount, 3);
  assert.ok(bad.warnings.some((w) => w.includes("[bone-snap]")));
  assert.ok(bad.warnings.some((w) => w.includes("[gait-flicker]")));
  assert.ok(bad.warnings.some((w) => w.includes("[diy-skinning]")));
  console.log("PASS audit3dKinematicsSource");
}

// ---------------------------------------------------------------------------
// 4. evaluateMobileViewportAudit
// ---------------------------------------------------------------------------
function testMobileAudit() {
  const ok = evaluateMobileViewportAudit({ width: 390, height: 844, scrollWidth: 390, overflowElements: [] });
  assert.equal(ok.ok, true);
  assert.equal(ok.issues.length, 0);

  const bad = evaluateMobileViewportAudit({ width: 390, height: 844, scrollWidth: 520, overflowElements: ["#wide-hud"] });
  assert.equal(bad.ok, false);
  assert.equal(bad.issues.length, 2);
  assert.match(bad.issues[0], /520px/);
  assert.match(bad.issues[1], /#wide-hud/);
  console.log("PASS evaluateMobileViewportAudit");
}

// ---------------------------------------------------------------------------
// 5. buildContactSheetPng
// ---------------------------------------------------------------------------
async function testContactSheetBuilder() {
  const shots = [
    { label: "strike_1", pngBytes: makeSolidPng(320, 180, 220, 40, 40) },
    { label: "strike_2", pngBytes: makeSolidPng(320, 180, 40, 200, 60) },
    { label: "strike_3", pngBytes: makeSolidPng(320, 180, 40, 90, 230) },
    { label: "strike_4", pngBytes: makeSolidPng(320, 180, 230, 200, 40) },
  ];
  const sheet = await buildContactSheetPng(shots, { cellWidth: 320, cellHeight: 180, padding: 6, margin: 6 });
  assert.ok(sheet);
  assert.deepEqual(sheet.grid, { cols: 2, rows: 2 });
  assert.equal(sheet.width, 6 + 320 + 6 + 320 + 6);
  assert.equal(sheet.height, 6 + 180 + 6 + 180 + 6);
  assert.match(sheet.legend, /\[1\] r1c1=strike_1/);
  assert.match(sheet.legend, /\[4\] r2c2=strike_4/);

  const decoded = PNG.sync.read(sheet.pngBytes);
  const pixelAt = (x, y) => {
    const idx = (y * decoded.width + x) << 2;
    return [decoded.data[idx], decoded.data[idx + 1], decoded.data[idx + 2]];
  };
  // Verify each tile center carries its frame's color (red, green, blue, yellow).
  const c1 = pixelAt(6 + 160, 6 + 90);
  const c2 = pixelAt(6 + 320 + 6 + 160, 6 + 90);
  const c3 = pixelAt(6 + 160, 6 + 180 + 6 + 90);
  const c4 = pixelAt(6 + 320 + 6 + 160, 6 + 180 + 6 + 90);
  assert.ok(c1[0] > 200 && c1[1] < 60, `tile 1 expected red, got ${c1}`);
  assert.ok(c2[1] > 180 && c2[0] < 60, `tile 2 expected green, got ${c2}`);
  assert.ok(c3[2] > 200 && c3[0] < 60, `tile 3 expected blue, got ${c3}`);
  assert.ok(c4[0] > 200 && c4[1] > 180 && c4[2] < 60, `tile 4 expected yellow, got ${c4}`);

  // Verify label badge pixels were burned into top-left of tile 1 (differs from solid red background).
  const badgePx = pixelAt(6 + 10, 6 + 10);
  assert.ok(badgePx[0] < 100, `expected dark badge in tile 1 top-left, got ${badgePx}`);
  console.log("PASS buildContactSheetPng");
}

// ---------------------------------------------------------------------------
// 6. Real-Browser runGameQa() end-to-end integration test
// ---------------------------------------------------------------------------
async function testBrowserQaIntegration() {
  if (IS_BUN && process.platform === "win32") {
    console.log("SKIP browser runGameQa() integration (run with `node tests/test-qa-loop.mjs` on Windows)");
    return;
  }
  const chrome = findChromeExecutable();
  if (!chrome) {
    console.log("SKIP browser runGameQa() integration (no Chrome/Edge executable found)");
    return;
  }

  const tmpDir = await mkdtemp(join(tmpdir(), "3a-qa-loop-"));
  const artifactsDir = join(tmpDir, "qa-out");
  try {
    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>3a QA Loop Fixture</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow-x: hidden; background: #10141c; }
  canvas { display: block; width: 100vw; height: 100vh; }
  #hud { position: fixed; top: 8px; left: 8px; right: 8px; color: #fff; font: 14px monospace; pointer-events: none; }
  #bad-hud { display: none; position: fixed; top: 48px; left: 0; width: 640px; height: 32px; background: #c0392b; color: #fff; }
</style>
</head>
<body>
<canvas id="game" width="640" height="360"></canvas>
<div id="hud">OK</div>
<div id="bad-hud">OVERFLOWING BANNER</div>
<script type="module">
import { DebugBridge } from "/vendor/3a/3a.core.module.js";
import { KinematicsTelemetry } from "/vendor/3a/3a.qa.module.js";

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const bone = { quaternion: { x: 0, y: 0, z: 0, w: 1 } };
const tel = new KinematicsTelemetry({ bones: [bone] });

let tick = 0;
let heroX = 80;
let hp = 100;
let defectMode = false;
let running = false;

function quatY(rad) {
  const h = rad * 0.5;
  return { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) };
}

function draw() {
  ctx.fillStyle = "#142033";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#2b8a3e";
  ctx.fillRect(0, 260, canvas.width, 100);
  // Move and recolor the hero box every step so burst frames are visually distinct.
  ctx.fillStyle = "hsl(" + ((tick * 15) % 360) + ", 85%, 58%)";
  ctx.fillRect((heroX % (canvas.width - 80)), 140, 72, 96);
  ctx.fillStyle = "#f8f9fa";
  ctx.fillRect(20, 20, 120, 18);
}

function step(dt) {
  tick++;
  heroX += 14;
  if (defectMode) {
    bone.quaternion = quatY(tick % 2 === 0 ? 0 : Math.PI * 0.6);
    tel.sample({ dt, yaw: tick % 2 === 0 ? 0 : 1.1, walk01: tick % 2 === 0 ? 0.9 : 0.0, ikOverExtended: true });
  } else {
    bone.quaternion = quatY(tick * 0.04);
    tel.sample({ dt, yaw: tick * 0.04, walk01: 0.75, ikOverExtended: false });
  }
  draw();
}

const bridge = new DebugBridge();
bridge.attach({
  isReady: () => true,
  state: () => ({ state: "playing", tick, heroX, hp }),
  step,
  render: draw,
  setKey: () => {},
  reset: () => { tick = 0; heroX = 80; hp = 100; tel.reset(); draw(); },
  startLoop: () => { running = true; },
  stopLoop: () => { running = false; },
  stats: () => ({ tick, kinematics: { hero: tel.snapshot() } }),
  sendAction: (act) => {
    if (act.type === "set-hp") hp = Number(act.hp);
    if (act.type === "inject-defects") {
      defectMode = true;
      hp = -5;
      document.getElementById("bad-hud").style.display = "block";
    }
    return { ok: true };
  },
  runSelfTests: () => ({
    "hp-finite": { ok: Number.isFinite(hp) && hp > 0, detail: "hp=" + hp },
    "hero-moved": { ok: heroX > 80, detail: "heroX=" + heroX },
  }),
}).install();

// Seed initial warmup frames so canvas & telemetry start alive.
for (let i = 0; i < 6; i++) step(1 / 60);
</script>
</body>
</html>`;
    await writeFile(join(tmpDir, "index.html"), html, "utf8");

    // Case 1: Healthy game with ?qa=1&seed=42, deterministic burst, contact sheet, selfTests, kinematics, mobile, static scan
    const passRep = await runGameQa({
      target: tmpDir,
      qaMode: true,
      seed: 42,
      waitMs: 300,
      actions: [
        { type: "step", frames: 6 },
        { type: "burst", count: 4, stepFrames: 6, label: "combo" },
      ],
      artifactsDir,
      checkMobile: true,
      checkStaticKinematics: true,
    });
    assert.equal(passRep.ok, true, `expected healthy fixture to pass QA: ${JSON.stringify(passRep.checks, null, 2)}`);
    assert.ok(passRep.checks.some((c) => c.name === "self-test:hp-finite" && c.ok));
    assert.ok(passRep.checks.some((c) => c.name === "self-test:hero-moved" && c.ok));
    assert.ok(passRep.checks.some((c) => c.name === "kinematics:hero:no-walk-flicker" && c.ok));
    assert.ok(passRep.checks.some((c) => c.name === "kinematics:hero:smooth-bone-motion" && c.ok));
    assert.ok(passRep.checks.some((c) => c.name === "mobile-horizontal-overflow" && c.ok));
    assert.ok(passRep.checks.some((c) => c.name === "kinematics-static-audit" && c.ok));
    assert.ok(passRep.contactSheet && existsSync(passRep.contactSheet.path), "contact sheet PNG should be written");
    assert.deepEqual(passRep.contactSheet.grid, { cols: 2, rows: 2 });
    assert.equal(passRep.screenshots?.length, 4);
    // Verify frame 1 and frame 4 are visually distinct (proving deterministic burst advanced simulation).
    const shot1 = await readFile(passRep.screenshots[0].path);
    const shot4 = await readFile(passRep.screenshots[3].path);
    assert.equal(Buffer.compare(shot1, shot4) !== 0, true, "burst frames must differ as simulation advances");

    // Case 2: Inject runtime + mobile + static defects and verify runGameQa catches every single one
    await writeFile(join(tmpDir, "bad-rig.js"), `
      export function snapBone(bones, restQ) {
        if (bones[0].isBone) bones[0].quaternion.copy(restQ);
      }
    `, "utf8");
    const failRep = await runGameQa({
      target: tmpDir,
      qaMode: true,
      seed: 42,
      waitMs: 300,
      actions: [
        { type: "action", action: { type: "inject-defects" } },
        { type: "step", frames: 12 },
      ],
      checkMobile: true,
      checkStaticKinematics: true,
    });
    assert.equal(failRep.ok, false, "defective fixture must fail QA");
    const failedNames = new Set(failRep.checks.filter((c) => !c.ok).map((c) => c.name));
    assert.ok(failedNames.has("self-test:hp-finite"), `expected self-test:hp-finite failure, got ${[...failedNames]}`);
    assert.ok(failedNames.has("kinematics:hero:no-walk-flicker"), `expected walk flicker failure, got ${[...failedNames]}`);
    assert.ok(failedNames.has("kinematics:hero:smooth-bone-motion"), `expected bone snap failure, got ${[...failedNames]}`);
    assert.ok(failedNames.has("kinematics:hero:smooth-yaw"), `expected yaw jitter failure, got ${[...failedNames]}`);
    assert.ok(failedNames.has("kinematics:hero:ik-reach"), `expected ik-reach failure, got ${[...failedNames]}`);
    assert.ok(failedNames.has("mobile-horizontal-overflow"), `expected mobile overflow failure, got ${[...failedNames]}`);
    assert.ok(failedNames.has("kinematics-static-audit"), `expected static kinematics failure, got ${[...failedNames]}`);
    const mobCheck = failRep.checks.find((c) => c.name === "mobile-horizontal-overflow");
    assert.ok(mobCheck.overflowElements.includes("#bad-hud"), `expected #bad-hud in overflowElements: ${JSON.stringify(mobCheck)}`);
    console.log("PASS browser runGameQa() end-to-end integration (pass + defect detection)");
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

testKinematicsTelemetry();
testNormalizeSelfTests();
testStaticKinematicsAudit();
testMobileAudit();
await testContactSheetBuilder();
await testBrowserQaIntegration();
console.log("ALL QA LOOP CHECKS PASSED");
