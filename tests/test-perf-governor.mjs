// Verification suite for the opt-in performance governance modules:
// - core/ResolutionGovernor: dynamic resolution under synthetic frame-time models (GPU-bound, CPU-bound, GPU-timed).
// - core/ShaderCompileMonitor + GpuTimerQuery: compile counting/labels on a mock WebGL2 context, unwrap, frame
//   recording, zero-compile assertions, timer-query ring with graceful degradation.
// - action-3d/Stage: governor wiring (setPixelRatio only when configured), settle-frame warm-up, texture byte budget.
// - Headless Chrome (SwiftShader WebGL2): real three.js renderer, warm-up then zero compiles during play.
import assert from "node:assert/strict";
// Zero-allocation probes need Bun's JSC heap stats; under node (GPU checks on Windows) they are skipped.
const jsc = typeof Bun !== "undefined" ? await import("bun:jsc") : null;
import * as THREE from "three";

import { ResolutionGovernor } from "../packages/core/ResolutionGovernor.js";
import { ShaderCompileMonitor, GpuTimerQuery } from "../packages/core/ShaderCompileMonitor.js";
import { Stage } from "../packages/action-3d/Stage.js";
import { createSeededRng } from "../packages/action-3d/InstancedScatter.js";
import { withHarnessPage, HARNESS_UNSUPPORTED_REASON } from "./papers/browser.mjs";

const pass = (msg) => console.log(`PASS ${msg}`);
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

/**
 * Feeds `gov` frames whose duration is `frameMs(scale, msaa, t)` for `seconds` of simulated time.
 * Returns the change log `[{ t, scale, msaa, level, retry }]`.
 */
function simulate(gov, seconds, frameMs, { t0 = 0, gpuMs = null, rng = null } = {}) {
  const log = [];
  let t = t0;
  while (t < t0 + seconds) {
    let ms = frameMs(gov.scale, gov.msaa, t);
    if (rng) ms *= 1 + (rng() - 0.5) * 0.08;
    const g = gpuMs ? gpuMs(gov.scale, gov.msaa, t) : -1;
    const prevLevel = gov.level;
    if (gov.update(ms / 1000, g)) {
      log.push({ t, scale: gov.scale, msaa: gov.msaa, level: gov.level, down: gov.level > prevLevel, retry: gov.retryDelay });
    }
    t += ms / 1000;
  }
  return log;
}

/** GPU-bound load: fixed 4 ms plus a pixel-proportional part. */
const gpuBound = (k) => (s) => 4 + k * s * s;

function liveObjects() {
  const counts = jsc.heapStats().objectTypeCounts;
  let n = 0;
  for (const k in counts) n += counts[k];
  return n;
}

/** Live-object growth of `fn()` minus that of an empty call (heapStats' own overhead). */
function objectGrowth(fn) {
  fn();
  const measure = (f) => {
    Bun.gc(true);
    const a = liveObjects();
    f();
    return liveObjects() - a;
  };
  const base = measure(() => {});
  return measure(fn) - base;
}

// ---------------------------------------------------------------------------------------------------------------
// 1. ResolutionGovernor
// ---------------------------------------------------------------------------------------------------------------

function testLadderAndLimits() {
  const g = new ResolutionGovernor({ minScale: 0.62, maxScale: 1, step: 0.05 });
  assert.deepEqual(Array.from(g.levelScales), [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.62]);
  assert.deepEqual(Array.from(new ResolutionGovernor({ msaaLevels: [4, 2, 0], minScale: 0.9 }).levelMsaa), [4, 2, 0, 0, 0]);
  assert.equal(new ResolutionGovernor({ initialScale: 0.73 }).scale, 0.7, "initialScale snaps to the next ladder level at or below it");
  assert.throws(() => new ResolutionGovernor({ minScale: 1.2, maxScale: 1 }), RangeError);
  assert.throws(() => new ResolutionGovernor({ step: 0 }), RangeError);

  // Crushing load (scale-dependent, so drops are effective): ends exactly at minScale and never below it.
  const heavy = new ResolutionGovernor({ minScale: 0.62 });
  let lowest = 1;
  simulate(heavy, 60, (s) => {
    lowest = Math.min(lowest, s);
    return 100 * s * s;
  });
  assert.equal(heavy.scale, 0.62);
  assert.equal(lowest, 0.62);

  // Idle load from a low start: climbs back to maxScale and never above it.
  const light = new ResolutionGovernor({ maxScale: 0.9, minScale: 0.5, initialScale: 0.5 });
  let highest = 0;
  simulate(light, 60, (s) => {
    highest = Math.max(highest, s);
    return 2;
  });
  assert.equal(light.scale, 0.9);
  assert.equal(highest, 0.9);

  // targetFps 0 disables; stalls (> stallSeconds) never count as frames.
  const off = new ResolutionGovernor({ targetFps: 0 });
  assert.equal(simulate(off, 20, () => 80).length, 0);
  const stalled = new ResolutionGovernor();
  for (let i = 0; i < 200; i++) assert.equal(stalled.update(0.3), false);
  assert.equal(stalled.fps, 0, "stall frames never complete a measuring window");
  assert.equal(stalled.time, 0);
  pass("[1/9] ResolutionGovernor ladder, min/max limits, disable and stall handling");
}

function testDownUnderLoadAndBackoff() {
  // 4 + 20·s² ms: 24 ms (41.7 fps) at full scale; 60 fps (16.67 ms) needs s ≤ 0.796. 0.8 holds 59.5 fps (inside the
  // 2 fps margin), 0.85 gives 54.2 fps (too slow), so 0.85 is a real limit the governor will keep failing at.
  const changes = [];
  const g = new ResolutionGovernor({ targetFps: 60, onChange: (scale) => changes.push(scale) });
  const log = simulate(g, 1100, gpuBound(20));
  assert.ok(changes.length >= 3 && changes[0] < 1, "governor must drop resolution under load");
  const first = log.find((e) => near(e.scale, 0.8));
  assert.ok(first && first.t < 8, `reaches the sustainable 0.8 level quickly (t=${first?.t.toFixed(2)})`);
  for (const e of log) assert.ok(e.scale >= 0.8 - 1e-9, `never over-reduces below 0.8 (got ${e.scale} at t=${e.t.toFixed(1)})`);

  // Probes of the failed 0.85 level: each failure doubles the hold (30 → 60 → 120 → 240 → 300 cap).
  const failures = log.filter((e) => e.down && near(e.scale, 0.8));
  const retries = failures.map((e) => e.retry);
  assert.deepEqual(retries.slice(0, 5), [30, 60, 120, 240, 300]);
  assert.ok(retries.length >= 6 && retries.slice(5).every((r) => r === 300), `hold stays capped at 300 s: ${retries}`);
  const probes = log.filter((e) => !e.down && near(e.scale, 0.85));
  assert.equal(probes.length, failures.length - 1, "one probe per expired hold");
  for (let i = 0; i < probes.length; i++) {
    const gap = probes[i].t - failures[i].t;
    assert.ok(gap >= failures[i].retry - 1e-6, `probe ${i} waited ${gap.toFixed(1)}s, hold was ${failures[i].retry}s`);
  }
  // The final state still meets the target.
  assert.ok(near(g.scale, 0.8) || near(g.scale, 0.85));
  pass(`[2/9] Drops under load to 0.8 and backs off a failed ceiling exponentially (${probes.length} probes in 1100 s)`);
}

function testRecovery() {
  const g = new ResolutionGovernor({ targetFps: 60 });
  const heavyLog = simulate(g, 20, gpuBound(20));
  assert.ok(near(g.scale, 0.8));
  const lastDown = heavyLog.filter((e) => e.down).at(-1);
  // Load drops to 2 + 6·s² ms (125 fps at full scale): resolution returns to 1, but only after the ceiling hold.
  const lightLog = simulate(g, 80, (s) => 2 + 6 * s * s, { t0: 20 });
  assert.equal(g.scale, 1);
  const firstAbove = lightLog.find((e) => e.scale > 0.8 + 1e-9);
  assert.ok(firstAbove.t >= lastDown.t + lastDown.retry - 1e-6, "does not exceed the failed ceiling before its hold expires");
  for (const e of lightLog) assert.equal(e.down, false, "no drops once frames are fast");
  pass(`[3/9] Recovers to full resolution once frames speed up (first raise at t=${firstAbove.t.toFixed(1)}s)`);
}

function testIneffectiveRevert() {
  // CPU-bound: 25 ms regardless of resolution. Dropping resolution cannot help.
  const cpuBound = () => 25;
  const reverting = new ResolutionGovernor({ targetFps: 60 });
  const log = simulate(reverting, 120, cpuBound);
  const downs = log.filter((e) => e.down);
  assert.equal(reverting.scale, 1, "an ineffective drop is undone");
  assert.equal(reverting.ineffectiveReverts, downs.length);
  assert.ok(downs.length >= 2 && downs.length <= 3, `drops are rationed (${downs.length} in 120 s)`);
  for (let i = 1; i < downs.length; i++) {
    const gap = downs[i].t - downs[i - 1].t;
    assert.ok(gap >= 20 * 2 ** (i - 1), `suspension doubles: gap ${i} = ${gap.toFixed(1)}s`);
  }
  const naive = new ResolutionGovernor({ targetFps: 60, revertIneffective: false });
  simulate(naive, 120, cpuBound);
  assert.equal(naive.scale, naive.minScale, "control: without the revert the governor walks to the floor for nothing");
  pass(`[4/9] Ineffective drops are reverted with doubling suspension (${downs.length} tries vs naive floor ${naive.scale})`);
}

function testGpuTimedAndMsaa() {
  // Refresh-capped display (always 1/60 s) but GPU time 22·s² ms: only the GPU timing reveals the overload.
  const vsync = () => 1000 / 60;
  const timed = new ResolutionGovernor({ targetFps: 60 });
  simulate(timed, 30, vsync, { gpuMs: (s) => 22 * s * s });
  assert.ok(near(timed.scale, 0.85), `GPU-timed governor settles at 0.85 (22·0.85² = 15.9 ms), got ${timed.scale}`);
  assert.ok(timed.gpuMs > 0 && timed.gpuMs < 17.3);
  const untimed = new ResolutionGovernor({ targetFps: 60 });
  assert.equal(simulate(untimed, 30, vsync).length, 0, "control: the displayed rate alone shows no problem");
  // CPU-bound frames (30 fps shown) with a fast GPU: no resolution drop.
  const cpuSlow = new ResolutionGovernor({ targetFps: 60 });
  assert.equal(simulate(cpuSlow, 30, () => 1000 / 30, { gpuMs: () => 5 }).length, 0);

  // MSAA is dropped before the render scale.
  const seen = [];
  const msaa = new ResolutionGovernor({ targetFps: 60, msaaLevels: [4, 0], onChange: (s, m) => seen.push([s, m]) });
  assert.equal(msaa.msaa, 4);
  simulate(msaa, 20, (s, m) => 4 + 12 * s * s * (m > 0 ? 1.4 : 1));
  assert.deepEqual(seen[0], [1, 0]);
  assert.equal(msaa.scale, 1);
  assert.equal(msaa.msaa, 0);
  pass("[5/9] GPU timer input drives decisions past vsync/CPU limits; MSAA drops before scale");
}

function testDeterminismAndZeroAlloc() {
  const run = () => {
    const g = new ResolutionGovernor({ targetFps: 60, msaaLevels: [2, 0] });
    const rng = createSeededRng(20261129);
    return simulate(g, 400, (s, m, t) => (t % 120 < 60 ? 5 + 18 * s * s * (m ? 1.3 : 1) : 3 + 6 * s * s), { rng });
  };
  const a = run();
  const b = run();
  assert.ok(a.length > 5);
  assert.deepEqual(a, b, "identical frame-time sequences give identical scale sequences");

  const g = new ResolutionGovernor({ targetFps: 60 });
  const renderer = { pr: 2, setPixelRatio(v) { this.pr = v; }, getPixelRatio() { return this.pr; } };
  g.attach(renderer);
  g.attach(() => {});
  const rng = createSeededRng(7);
  let t = 0;
  const step = () => {
    for (let i = 0; i < 20000; i++) {
      const ms = (t % 40 < 20 ? 4 + 20 * g.scale * g.scale : 4) * (1 + (rng() - 0.5) * 0.1);
      g.update(ms / 1000);
      t += ms / 1000;
    }
  };
  const before = g.changes;
  if (!jsc) {
    step();
    assert.ok(g.changes > before, "the measured loop includes level changes and callbacks");
    assert.equal(renderer.pr, 2 * g.scale, "attached renderer follows basePixelRatio × scale");
    pass(`[6/9] Deterministic traces (${a.length} changes); zero-alloc probe skipped (needs Bun)`);
    return;
  }
  const growth = objectGrowth(step);
  assert.ok(g.changes > before, "the measured loop includes level changes and callbacks");
  assert.ok(growth < 40, `ResolutionGovernor.update allocated ~${growth} objects over 20000 frames`);
  assert.equal(renderer.pr, 2 * g.scale, "attached renderer follows basePixelRatio × scale");
  pass(`[6/9] Deterministic traces (${a.length} changes) and allocation-free update() (growth ${growth})`);
}

// ---------------------------------------------------------------------------------------------------------------
// 2. ShaderCompileMonitor + GpuTimerQuery
// ---------------------------------------------------------------------------------------------------------------

function createMockGl() {
  let compiled = 0;
  let linked = 0;
  const gl = {
    compileShader(s) { s.compiled = true; compiled++; },
    linkProgram(p) { p.linked = true; linked++; },
    getShaderSource: (s) => s.source,
    getAttachedShaders: (p) => p.shaders,
    get _compiled() { return compiled; },
    get _linked() { return linked; },
  };
  return gl;
}

const shaderSrc = (name, type, body = "void main(){}") =>
  `#version 300 es\n#define SHADER_TYPE ${type}\n#define SHADER_NAME ${name}\n${body}`;

function testCompileMonitor() {
  const gl = createMockGl();
  const origCompile = gl.compileShader;
  const origLink = gl.linkProgram;
  const mon = new ShaderCompileMonitor({ getContext: () => gl });
  assert.equal(mon.attached, true);
  assert.notEqual(gl.compileShader, origCompile);

  const vs = { source: shaderSrc("", "MeshStandardMaterial") };
  const fs = { source: shaderSrc("Water", "ShaderMaterial") };
  const raw = { source: "void main(){ gl_FragColor = vec4(1.0); }" };
  const rawTwin = { source: raw.source };
  const heard = [];
  const off = mon.on((e) => heard.push(e.kind));
  gl.compileShader(vs);
  gl.compileShader(fs);
  gl.linkProgram({ shaders: [vs, fs] });
  gl.compileShader(raw);
  gl.compileShader(rawTwin);
  off();
  gl.compileShader({ source: shaderSrc("Late", "X") });

  assert.equal(gl._compiled, 5, "wrapped calls still reach the real method");
  assert.equal(vs.compiled, true);
  assert.equal(mon.shaders, 5);
  assert.equal(mon.programs, 1);
  assert.equal(mon.total, 6);
  assert.deepEqual(heard, ["shader", "shader", "program", "shader", "shader"], "unsubscribed listener stops hearing");
  assert.equal(mon.labelCounts.get("MeshStandardMaterial"), 1, "empty SHADER_NAME falls back to SHADER_TYPE");
  assert.equal(mon.labelCounts.get("Water"), 1);
  assert.equal(mon.labelCounts.get("MeshStandardMaterial + Water"), 1, "program label joins its shaders");
  const hashLabels = [...mon.labelCounts.keys()].filter((k) => k.startsWith("glsl#"));
  assert.equal(hashLabels.length, 1, "identical unnamed sources share one hash label");
  assert.equal(mon.labelCounts.get(hashLabels[0]), 2);

  // Frame bookkeeping, recording and the zero-compile assertion.
  mon.markFrame();
  assert.equal(mon.framesSinceLastCompile, 0);
  mon.startRecording();
  const cp = mon.checkpoint();
  for (let i = 0; i < 5; i++) assert.equal(mon.markFrame(), 0);
  assert.equal(mon.framesSinceLastCompile, 5);
  mon.assertNoCompilesSince(cp, "gameplay");
  gl.compileShader({ source: shaderSrc("HitSpark", "ShaderMaterial") });
  gl.compileShader({ source: shaderSrc("HitSpark", "ShaderMaterial") });
  assert.equal(mon.markFrame(), 2);
  mon.markFrame();
  assert.equal(mon.framesSinceLastCompile, 1);
  assert.throws(() => mon.assertNoCompilesSince(cp, "gameplay"), /2 shader compile\(s\)\/link\(s\) during gameplay:[\s\S]*frame \+5 shader: HitSpark/);
  assert.deepEqual(mon.stopRecording(), { frames: 7, compiles: 2, compileFrames: 1, maxCompilesPerFrame: 2, labels: ["HitSpark"] });

  // markFrame is allocation-free (the probe needs Bun's JSC heap stats; under node only the counting is checked).
  if (jsc) {
    const growth = objectGrowth(() => { for (let i = 0; i < 20000; i++) mon.markFrame(); });
    assert.ok(growth < 40, `markFrame allocated ~${growth} objects`);
  }

  // Detach restores the exact original own properties; later compiles are not counted.
  mon.detach();
  assert.equal(gl.compileShader, origCompile);
  assert.equal(gl.linkProgram, origLink);
  gl.compileShader(raw);
  assert.equal(mon.total, 8);

  // Prototype methods: the instance gets an own wrapper; detach deletes it, the prototype is never touched.
  class ProtoGl { compileShader() {} linkProgram() {} getShaderSource() { return ""; } }
  const pgl = new ProtoGl();
  const m2 = new ShaderCompileMonitor(pgl);
  assert.ok(Object.hasOwn(pgl, "compileShader"));
  assert.equal(ProtoGl.prototype.compileShader.name, "compileShader");
  pgl.compileShader({});
  assert.equal(m2.total, 1);
  m2.detach();
  assert.equal(Object.hasOwn(pgl, "compileShader"), false);
  assert.equal(pgl.compileShader, ProtoGl.prototype.compileShader);

  // A wrapper installed on top of ours survives our detach.
  const m3 = new ShaderCompileMonitor(pgl);
  const outer = function outerWrap(s) { return ProtoGl.prototype.compileShader.call(this, s); };
  pgl.compileShader = outer;
  m3.detach();
  assert.equal(pgl.compileShader, outer);

  // A context without the methods cannot be monitored.
  assert.equal(new ShaderCompileMonitor({}).attached, false);
  pass("[7/9] ShaderCompileMonitor counts/labels, recording, zero-compile assertion, clean unwrap");
}

function testGpuTimerQuery() {
  // Missing extension: everything is a harmless no-op.
  const bare = new GpuTimerQuery({ getExtension: () => null, createQuery: () => ({}) });
  assert.equal(bare.supported, false);
  assert.equal(bare.begin(), false);
  bare.end();
  assert.equal(bare.poll(), -1);
  bare.dispose();
  assert.equal(new GpuTimerQuery(null).supported, false);

  const ext = { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };
  let disjoint = false;
  let active = null;
  let created = 0;
  let deleted = 0;
  const gl = {
    QUERY_RESULT: 0x8866,
    QUERY_RESULT_AVAILABLE: 0x8867,
    getExtension: (n) => (n === "EXT_disjoint_timer_query_webgl2" ? ext : null),
    createQuery: () => ({ id: created++, available: false, ns: 0 }),
    deleteQuery: () => { deleted++; },
    beginQuery: (target, q) => { assert.equal(target, ext.TIME_ELAPSED_EXT); active = q; },
    endQuery: () => { active = null; },
    getQueryParameter: (q, p) => (p === 0x8867 ? q.available : q.ns),
    getParameter: (p) => (p === ext.GPU_DISJOINT_EXT ? disjoint : 0),
  };
  const timer = new GpuTimerQuery(gl, { poolSize: 2, smoothing: 0.5 });
  assert.equal(timer.supported, true);
  assert.equal(created, 2, "queries are preallocated");
  assert.equal(timer.begin(), true);
  const q0 = active;
  timer.end();
  assert.equal(timer.poll(), -1, "result not available yet");
  assert.equal(timer.begin(), true);
  const q1 = active;
  timer.end();
  assert.equal(timer.begin(), false, "ring full: frame skipped instead of stalling");
  q0.available = true; q0.ns = 5e6;
  q1.available = true; q1.ns = 9e6;
  assert.equal(timer.poll(), 9, "poll returns the newest finished result");
  assert.equal(timer.samples, 2);
  assert.equal(timer.smoothedMs, 7);
  assert.equal(created, 2, "no queries created per frame");

  // Disjoint event discards in-flight results.
  q0.available = false; q1.available = false;
  timer.begin(); timer.end();
  timer.begin(); timer.end();
  q0.available = true; q1.available = true;
  disjoint = true;
  assert.equal(timer.poll(), -1);
  assert.equal(timer.discarded, 2);
  disjoint = false;
  assert.equal(timer.begin(), true, "ring usable again after a disjoint flush");
  timer.end();
  timer.dispose();
  assert.equal(deleted, 2);
  assert.equal(timer.begin(), false);
  pass("[8/9] GpuTimerQuery ring, newest-result polling, disjoint flush, graceful degradation");
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Stage integration (mock renderer) + real WebGL2 (headless Chrome)
// ---------------------------------------------------------------------------------------------------------------

function createMockWebGLRenderer({ pixelRatio = 2, gl = null } = {}) {
  const ctx = gl || { getParameter: () => 0, getExtension: () => null };
  const calls = [];
  let pr = pixelRatio;
  let renderCalls = 0;
  const r = {
    domElement: null,
    onRender: null,
    shadowMap: { enabled: false, type: null, autoUpdate: true, needsUpdate: false },
    info: { render: { frame: 0 }, memory: { geometries: 0, textures: 0 } },
    getContext: () => ctx,
    getPixelRatio: () => pr,
    setPixelRatio(v) { calls.push(v); pr = v; },
    initTexture() {},
    compile() {},
    compileAsync: async () => {},
    render() { renderCalls++; r.onRender?.(renderCalls); },
    setSize() {},
    dispose() {},
    get _pixelRatioCalls() { return calls; },
    get _renderCalls() { return renderCalls; },
  };
  return r;
}

async function testStageIntegration() {
  // No governor: render path and warm-up stats are exactly as before; setPixelRatio is never called.
  const plain = createMockWebGLRenderer();
  const s0 = new Stage(null, { renderer: plain });
  assert.equal(s0.governor, null);
  for (let i = 0; i < 300; i++) s0.render();
  assert.equal(plain._renderCalls, 300);
  assert.equal(s0.governFrame(1 / 20), false);
  assert.deepEqual(plain._pixelRatioCalls, []);
  const st0 = await s0.warmUp();
  assert.deepEqual(Object.keys(st0), ["compiledPasses", "variantPasses", "extraObjectsCompiled", "texturesInitialized", "usedAsync", "durationMs", "skipped"]);
  s0.dispose();

  // Manual feed: a GPU-bound 4 + 20·s² ms load against a 60 fps target lowers the pixel ratio from the base (2).
  const manual = createMockWebGLRenderer();
  const s1 = new Stage(null, { renderer: manual, governor: { targetFps: 60, autoFeed: false } });
  assert.ok(s1.governor instanceof ResolutionGovernor);
  for (let i = 0; i < 400; i++) s1.governFrame(gpuBound(20)(s1.governor.scale) / 1000);
  assert.ok(s1.governor.scale < 1);
  assert.ok(manual._pixelRatioCalls.length > 0, "governor drives setPixelRatio");
  assert.equal(manual.getPixelRatio(), 2 * s1.governor.scale);
  const g1 = s1.governor;
  s1.dispose();
  const callsAfterDispose = manual._pixelRatioCalls.length;
  g1.reset();
  for (let i = 0; i < 300; i++) g1.update(1 / 30);
  assert.ok(g1.changes > 0);
  assert.equal(manual._pixelRatioCalls.length, callsAfterDispose, "dispose detaches the governor from the renderer");

  // Auto feed: wall-clock intervals between render() calls (fake clock, same GPU-bound load).
  const auto = createMockWebGLRenderer({ pixelRatio: 1.5 });
  const gov = new ResolutionGovernor({ targetFps: 60 });
  const s2 = new Stage(null, { renderer: auto, governor: gov });
  const realNow = performance.now;
  let clock = 0;
  Object.defineProperty(performance, "now", { value: () => clock, configurable: true, writable: true });
  try {
    for (let i = 0; i < 400; i++) { s2.render(); clock += gpuBound(20)(gov.scale); }
  } finally {
    Object.defineProperty(performance, "now", { value: realNow, configurable: true, writable: true });
  }
  assert.equal(auto._renderCalls, 400);
  assert.ok(gov.scale < 1 && near(auto.getPixelRatio(), 1.5 * gov.scale), `render() feeds the governor (scale ${gov.scale})`);
  s2.dispose();

  // Settle warm-up: the first two real frames compile (e.g. shadow depth programs), then frames go quiet.
  const gl = createMockGl();
  const origCompile = gl.compileShader;
  const warm = createMockWebGLRenderer({ gl });
  warm.onRender = (n) => { if (n <= 2) gl.compileShader({ source: shaderSrc("", "MeshDepthMaterial") }); };
  const s3 = new Stage(null, { renderer: warm });
  let frames = 0;
  const nextFrame = async () => { frames++; };
  const st3 = await s3.warmUp({ settleFrames: 3, nextFrame });
  assert.equal(st3.settled, true);
  assert.equal(st3.settleFramesRendered, 5, "2 compiling frames + 3 quiet frames");
  assert.equal(st3.settleCompiles, 2);
  assert.equal(frames, 5);
  assert.equal(gl.compileShader, origCompile, "temporary monitor is detached after warm-up");
  // A frame loop that never settles is bounded by maxSettleFrames.
  warm.onRender = () => gl.compileShader({ source: "x" });
  const st3b = await s3.warmUp({ settleFrames: 2, maxSettleFrames: 7, nextFrame });
  assert.equal(st3b.settled, false);
  assert.equal(st3b.settleFramesRendered, 7);
  // An external monitor sees the settle frames and stays attached.
  warm.onRender = null;
  const mon = new ShaderCompileMonitor(warm);
  const st3c = await s3.warmUp({ settleFrames: 2, nextFrame, compileMonitor: mon });
  assert.equal(st3c.settleFramesRendered, 2);
  assert.equal(mon.frame, 2);
  assert.equal(mon.attached, true);
  mon.detach();
  // No compile hooks available → settle mode reports it was skipped.
  const st3d = await new Stage(null, { renderer: createMockWebGLRenderer() }).warmUp({ settleFrames: 2, nextFrame });
  assert.equal(st3d.settleSkipped, true);

  // Texture upload byte budget: 3 × 64×64 RGBA (16 KiB) against a 20 000-byte budget → one yielded frame.
  const texRenderer = createMockWebGLRenderer();
  const uploaded = [];
  texRenderer.initTexture = (t) => uploaded.push(t);
  const s4 = new Stage(null, { renderer: texRenderer });
  for (let i = 0; i < 3; i++) {
    const tex = new THREE.DataTexture(new Uint8Array(64 * 64 * 4), 64, 64);
    tex.needsUpdate = true;
    s4.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ map: tex })));
  }
  frames = 0;
  const st4 = await s4.warmUp({ textureBytesPerFrame: 20000, nextFrame });
  assert.equal(st4.texturesInitialized, 3);
  assert.equal(st4.textureBytes, 3 * 64 * 64 * 4);
  assert.equal(st4.textureUploadFrames, 1);
  assert.equal(frames, 1);
  const st4b = await s4.warmUp({ nextFrame });
  assert.equal(st4b.texturesInitialized, 3);
  assert.equal("textureBytes" in st4b, false, "no budget → unchanged stats shape");
  pass("[9a/9] Stage: opt-in governor (setPixelRatio only when configured), settle warm-up, texture byte budget");
}

/** Runs inside the harness page (serialized by `page.evaluate`): keep it self-contained. */
async function realWebGlPage() {
  const THREE = await import("three");
  const { ShaderCompileMonitor, GpuTimerQuery } = await import("/packages/core/ShaderCompileMonitor.js");
  const { Stage } = await import("/packages/action-3d/Stage.js");
  const canvas = document.getElementById("c");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setSize(256, 256, false);
  renderer.shadowMap.enabled = true;
  const gl = renderer.getContext();
  const mon = new ShaderCompileMonitor(renderer);
  const ownWrapped = Object.hasOwn(gl, "compileShader") && Object.hasOwn(gl, "linkProgram");
  const stage = new Stage(null, { renderer });
  stage.setupEnvironment({ sun: { direction: [-0.4, -1, -0.3] } });
  stage.camera.position.set(0, 3, 8);
  stage.camera.lookAt(0, 0, 0);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x777777 }));
  ground.receiveShadow = true;
  const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0xaa4422 }));
  box.castShadow = true;
  box.position.y = 0.5;
  stage.scene.add(ground, box);

  const beforeWarm = mon.total;
  const stats = await stage.warmUp({ settleFrames: 2, compileMonitor: mon });
  const warmCompiles = mon.total - beforeWarm;
  const cp = mon.checkpoint();
  for (let i = 0; i < 8; i++) { stage.render(); mon.markFrame(); }
  let playError = null;
  try { mon.assertNoCompilesSince(cp, "play"); } catch (e) { playError = e.message; }
  // Something new during play is caught and labelled.
  stage.scene.add(new THREE.Mesh(new THREE.SphereGeometry(0.5), new THREE.MeshPhongMaterial({ color: 0x2288ff })));
  stage.render();
  const lateFrame = mon.markFrame();
  let lateError = null;
  try { mon.assertNoCompilesSince(cp, "play"); } catch (e) { lateError = e.message; }
  mon.detach();
  const restored = !Object.hasOwn(gl, "compileShader") && gl.compileShader === WebGL2RenderingContext.prototype.compileShader;

  const timer = new GpuTimerQuery(renderer);
  let gpuOk = true;
  try {
    for (let i = 0; i < 4; i++) { timer.poll(); const b = timer.begin(); stage.render(); if (b) timer.end(); }
    timer.poll();
  } catch { gpuOk = false; }
  timer.dispose();
  const labels = [...mon.labelCounts.keys()];
  stage.dispose();
  return { ownWrapped, stats, warmCompiles, playError, lateFrame, lateError, restored, gpuOk, labels };
}

function assertRealWebGl(res) {
  assert.equal(res.ownWrapped, true);
  assert.ok(res.warmCompiles > 0, "warm-up compiled programs on the real context");
  assert.equal(res.stats.settled, true, `settle frames reached quiet (${JSON.stringify(res.stats)})`);
  assert.equal(res.playError, null, `no compiles after warm-up: ${res.playError}`);
  assert.ok(res.lateFrame > 0);
  assert.match(res.lateError, /during play:[\s\S]*MeshPhongMaterial/);
  assert.ok(res.labels.includes("MeshStandardMaterial"), `labels: ${res.labels.join(", ")}`);
  assert.equal(res.restored, true);
  assert.equal(res.gpuOk, true);
  pass(`[9b/9] Real WebGL2 (SwiftShader): ${res.warmCompiles} compiles during warm-up (+${res.stats.settleFramesRendered} settle frames), 0 during play, late material caught`);
}

async function testRealWebGl() {
  if (HARNESS_UNSUPPORTED_REASON) {
    console.log(`SKIP [9b/9] Real WebGL2: ${HARNESS_UNSUPPORTED_REASON}`);
    return;
  }
  await withHarnessPage(async (page, ctx) => {
    const res = await page.evaluate(realWebGlPage);
    ctx.assertNoErrors("real WebGL2 warm-up");
    assertRealWebGl(res);
  }, { width: 256, height: 256 });
}

testLadderAndLimits();
testDownUnderLoadAndBackoff();
testRecovery();
testIneffectiveRevert();
testGpuTimedAndMsaa();
testDeterminismAndZeroAlloc();
testCompileMonitor();
testGpuTimerQuery();
await testStageIntegration();
await testRealWebGl();
console.log("All perf-governor tests passed.");
