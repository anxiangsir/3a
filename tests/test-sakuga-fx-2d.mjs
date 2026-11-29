// Verification suite for fsm-2d SakugaFx2D (sakuga-style Canvas2D effects) and its spring / ring / cel / limb helpers.
import assert from "node:assert/strict";

import {
  SakugaFx2D,
  springStep,
  beat,
  ring,
  drawCelShape,
  drawNoodleLimb,
} from "../packages/fsm-2d/platformer/sakuga-fx-2d.js";
import { createSeededRng } from "../packages/action-3d/InstancedScatter.js";

const KINDS = ["smoke", "impact", "splash", "slash", "onomatopoeia", "flame"];

/** Mock 2D context recording every method call `[name, ...args]` and property write `["=prop", value]`. */
function makeRecorder(extra = {}) {
  const calls = [];
  const state = {};
  return new Proxy(state, {
    get(target, key) {
      if (key === "calls") return calls;
      if (typeof key === "symbol" || key === "then") return undefined;
      if (Object.prototype.hasOwnProperty.call(target, key)) return target[key];
      const impl = extra[key];
      return (...args) => {
        calls.push([key, ...args]);
        return impl ? impl(...args) : undefined;
      };
    },
    set(target, key, value) {
      calls.push([`=${String(key)}`, value]);
      target[key] = value;
      return true;
    },
  });
}

/** Offscreen canvas factory whose contexts are recorders; `made` lists every canvas handed out. */
function makeCanvasFactory() {
  const made = [];
  let patterns = 0;
  const factory = (w, h) => {
    const ctx = makeRecorder({
      measureText: (s) => ({ width: s.length * 30 }),
      createPattern: () => ({ pattern: ++patterns }),
      createImageData: (iw, ih) => ({ width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) }),
    });
    const c = { id: made.length, width: w, height: h, ctx, getContext: (kind) => (kind === "2d" ? ctx : null) };
    made.push(c);
    return c;
  };
  factory.made = made;
  return factory;
}

/** Replaces object arguments by stable tags so call logs can be compared structurally. */
function normalize(calls) {
  return calls.map((c) =>
    c.map((a) => (a && typeof a === "object" ? (typeof a.id === "number" ? `canvas#${a.id}` : JSON.stringify(a)) : a)),
  );
}

function spawnAll(fx, overrides = {}) {
  fx.spawn("smoke", 100, 200, overrides.smoke);
  fx.spawn("impact", 160, 180, overrides.impact);
  fx.spawn("splash", 220, 240, overrides.splash);
  fx.spawn("slash", 260, 150, overrides.slash);
  fx.spawn("onomatopoeia", 300, 120, overrides.onomatopoeia);
  fx.spawn("flame", 340, 260, overrides.flame);
}

function recordScene(makeFx, steps = [1 / 60, 1 / 60, 1 / 30, 0.05, 0.1, 0.2]) {
  const fx = makeFx();
  spawnAll(fx, { onomatopoeia: { text: "GOGO", dots: true } });
  fx.later(0.12, () => fx.spawn("impact", 50, 60, { r: 30 }));
  const logs = [];
  for (const dt of steps) {
    fx.advance(dt);
    const ctx = makeRecorder();
    fx.draw(ctx);
    fx.drawGrain(ctx, 0, 0, 64, 48, 0.08);
    logs.push(normalize(ctx.calls));
  }
  return logs;
}

// ---------------------------------------------------------------------------
// 1. ring() / beat() against the closed forms
// ---------------------------------------------------------------------------
function testRingAndBeat() {
  for (const [life, w, d] of [[14, 0.95, 3.4], [20, 0.5, 6]]) {
    for (let k = 0; k <= life; k += 0.25) {
      const expect = Math.exp(-k / d) * Math.cos(k * w);
      assert.ok(Math.abs(ring(k, life, w, d) - expect) < 1e-12, `ring(${k}) must equal exp(-k/d)cos(kw)`);
    }
    assert.equal(ring(-0.01, life, w, d), 0, "ring is silent before release");
    assert.equal(ring(life + 0.01, life, w, d), 0, "ring is silent after its life");
  }
  assert.equal(ring(0), 1, "ring starts at full amplitude");
  // The first trough is negative (the spring swings through) and the envelope decays.
  assert.ok(ring(Math.PI / 0.95) < -0.3 && Math.abs(ring(13)) < Math.exp(-13 / 3.4) + 1e-12);

  const bps = 2.1;
  assert.ok(Math.abs(beat(0, bps)) < 1e-12, "beat is 0 on the downbeat");
  assert.ok(Math.abs(beat(0.5 / bps, bps) - 1) < 1e-12, "beat peaks half-way through a beat");
  assert.ok(Math.abs(beat(1 / bps, bps)) < 1e-9, "beat returns to 0 after one beat");
  assert.ok(Math.abs(beat(0, bps, 0.5) - 1) < 1e-12, "phase shifts the beat");
  console.log("PASS [1/9] ring() and beat() match their closed forms");
}

// ---------------------------------------------------------------------------
// 2. springStep: analytic accuracy, overshoot, convergence, frame-rate independence
// ---------------------------------------------------------------------------
function testSpring() {
  const k = 520;
  const d = 17;
  const x0 = 0.2;
  const to = 1;
  const zw = d / 2;
  const wd = Math.sqrt(k - zw * zw);
  const A = x0 - to;
  const B = (zw * A) / wd;
  const exact = (t) => to + Math.exp(-zw * t) * (A * Math.cos(wd * t) + B * Math.sin(wd * t));

  const s = { x: x0, v: 0, to };
  let maxErr = 0;
  let peak = -Infinity;
  for (let i = 1; i <= 120; i++) {
    springStep(s, 1 / 60, k, d);
    maxErr = Math.max(maxErr, Math.abs(s.x - exact(i / 60)));
    peak = Math.max(peak, s.x);
  }
  const exactPeak = to - A * Math.exp((-zw * Math.PI) / wd);
  // First-order integrator at ω·h ≈ 0.13: a few % phase drift over 2 s of a 0.8 travel.
  assert.ok(maxErr < 0.06, `semi-implicit 8 ms sub-stepping must track the analytic spring (max err ${maxErr})`);
  assert.ok(peak > 1.15, `spring must overshoot its target (peak ${peak})`);
  assert.ok(Math.abs(peak - exactPeak) < 0.02, `overshoot ${peak} must match analytic ${exactPeak}`);
  for (let i = 0; i < 120; i++) springStep(s, 1 / 60, k, d);
  assert.ok(Math.abs(s.x - to) < 1e-4 && Math.abs(s.v) < 1e-3, `spring must settle on its target (x=${s.x}, v=${s.v})`);

  // One 1/30 step vs two 1/60 steps, over a whole second of motion (default k/d too).
  for (const [kk, dd] of [[k, d], [300, 20]]) {
    const a = { x: 0, v: 0, to: 1 };
    const b = { x: 0, v: 0, to: 1 };
    let maxDiff = 0;
    for (let i = 0; i < 30; i++) {
      springStep(a, 1 / 30, kk, dd);
      springStep(b, 1 / 60, kk, dd);
      springStep(b, 1 / 60, kk, dd);
      maxDiff = Math.max(maxDiff, Math.abs(a.x - b.x), Math.abs(a.v - b.v) / 30);
    }
    assert.ok(maxDiff < 0.02, `1/30 vs 2×1/60 spring states diverged by ${maxDiff} (k=${kk}, d=${dd})`);
  }

  // One huge frame is sub-stepped, so it stays stable instead of exploding.
  const big = { x: x0, v: 0, to };
  springStep(big, 0.5, k, d);
  assert.ok(Math.abs(big.x - exact(0.5)) < 0.03, `one 0.5 s frame is sub-stepped and stays on the analytic curve (${big.x})`);
  const still = { x: 0.4, v: 2, to: 1 };
  assert.equal(springStep(still, 0, k, d), 0.4, "dt = 0 leaves the spring untouched");
  assert.equal(still.v, 2);
  console.log(`PASS [2/9] springStep tracks the analytic spring (err ${maxErr.toFixed(4)}), overshoots to ${peak.toFixed(3)}, settles, and is frame-rate independent`);
}

// ---------------------------------------------------------------------------
// 3. Determinism: same seed → identical draw-call sequence
// ---------------------------------------------------------------------------
function testDeterminism() {
  const a = recordScene(() => new SakugaFx2D({ seed: 7, createCanvas: null }));
  const b = recordScene(() => new SakugaFx2D({ seed: 7, createCanvas: null }));
  assert.deepEqual(a, b, "same seed must record the identical draw-call sequence");
  assert.ok(a.every((frame) => frame.length > 100), "every frame draws");

  const c = recordScene(() => new SakugaFx2D({ seed: 8, createCanvas: null }));
  assert.notDeepEqual(a, c, "a different seed must change the drawing");

  // `rng` replaces the effect stream; `seed` still seeds the grain.
  const viaScatterRng = recordScene(() => new SakugaFx2D({ seed: 7, rng: createSeededRng(7), createCanvas: null }));
  assert.deepEqual(a, viaScatterRng, "default seeded stream must equal action-3d createSeededRng(seed)");

  // With baking enabled the sequence is still reproducible (baked canvases are tagged by creation order).
  const fa = recordScene(() => new SakugaFx2D({ seed: 3, createCanvas: makeCanvasFactory() }));
  const fb = recordScene(() => new SakugaFx2D({ seed: 3, createCanvas: makeCanvasFactory() }));
  assert.deepEqual(fa, fb, "baked path must be deterministic too");

  // draw() is a pure read of the state: drawing twice without advancing repeats the same calls.
  const fx = new SakugaFx2D({ seed: 11, createCanvas: null });
  spawnAll(fx);
  fx.advance(0.1);
  const r1 = makeRecorder();
  const r2 = makeRecorder();
  fx.draw(r1);
  fx.draw(r2);
  assert.deepEqual(r1.calls, r2.calls, "draw() must not mutate effect state");
  const saves = r1.calls.filter((c) => c[0] === "save").length;
  const restores = r1.calls.filter((c) => c[0] === "restore").length;
  assert.equal(saves, restores, "draw() must leave the context save stack balanced");
  console.log("PASS [3/9] identical seeds record identical draw sequences; draw() is pure and balanced");
}

// ---------------------------------------------------------------------------
// 4. Lifetimes: every effect is removed when its life ends
// ---------------------------------------------------------------------------
function testLifetimes() {
  const lives = { smoke: 0.8, impact: 0.34, slash: 0.42, onomatopoeia: 0.95, flame: 1.5 };
  for (const kind of KINDS) {
    const fx = new SakugaFx2D({ seed: 5, createCanvas: null });
    const h = fx.spawn(kind, 10, 10);
    assert.equal(h.kind, kind);
    if (kind === "splash") {
      assert.ok(h.life >= 0.7 && h.life <= 0.7 * 1.15 + 1e-9, `splash lives until its last drop lands (${h.life})`);
    } else {
      assert.equal(h.life, lives[kind], `${kind} default life`);
    }
    const active = fx.active;
    const steps = Math.floor((h.life - 0.005) / (1 / 120));
    for (let i = 0; i < steps; i++) fx.advance(1 / 120);
    assert.equal(fx.count, 1, `${kind} must still be alive just before its life ends`);
    fx.advance(0.02);
    assert.equal(fx.count, 0, `${kind} must be removed once its life ends`);
    assert.ok(h.dead, `${kind} handle is marked dead`);
    assert.equal(fx.active, active, "active list is compacted in place");
    const ctx = makeRecorder();
    fx.draw(ctx);
    assert.equal(ctx.calls.length, 0, "nothing is drawn once every effect expired");
  }

  // Persistent flame lives until removed.
  const fx = new SakugaFx2D({ seed: 5, createCanvas: null });
  const flame = fx.spawn("flame", 0, 0, { life: Infinity });
  fx.spawn("smoke", 0, 0, { life: 0.5 });
  for (let i = 0; i < 600; i++) fx.advance(1 / 6);
  assert.equal(fx.count, 1, "an infinite flame persists, the smoke does not");
  assert.equal(fx.active[0], flame);
  const before = makeRecorder();
  fx.draw(before);
  assert.ok(before.calls.length > 0, "persistent flame keeps drawing");
  fx.remove(flame);
  const after = makeRecorder();
  fx.draw(after);
  const PAINT = new Set(["fill", "stroke", "fillRect", "drawImage", "fillText", "strokeText"]);
  assert.ok(!after.calls.some((c) => PAINT.has(c[0])), "a removed effect is not drawn");
  fx.advance(1 / 60);
  assert.equal(fx.count, 0, "a removed effect is dropped on the next advance");

  assert.throws(() => fx.spawn("lightning", 0, 0), /unknown kind/);

  // Timers fire on this clock, in due order, after effects are aged.
  const clock = new SakugaFx2D({ seed: 1, createCanvas: null });
  const order = [];
  clock.later(0.2, () => order.push("b"));
  clock.later(0.1, () => order.push("a"));
  clock.later(0.2, () => order.push("c"));
  clock.later(0.05, () => order.push(clock.spawn("impact", 0, 0).t));
  clock.advance(0.04);
  assert.deepEqual(order, []);
  clock.advance(0.2);
  assert.deepEqual(order, [0, "a", "b", "c"], "timers fire in due order; a timer-spawned effect starts at t = 0");
  console.log("PASS [4/9] effects expire at the end of their life (splash waits for drops, flame persists until removed), timers fire in order");
}

// ---------------------------------------------------------------------------
// 5. Frame-rate independence of the effects layer
// ---------------------------------------------------------------------------
function testFrameRateIndependence() {
  const run = (dt, n) => {
    const fx = new SakugaFx2D({ seed: 21, createCanvas: null });
    spawnAll(fx);
    const logs = [];
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < n; i++) fx.advance(dt);
      const ctx = makeRecorder();
      fx.draw(ctx);
      logs.push(ctx.calls);
    }
    return logs;
  };
  const coarse = run(1 / 30, 3);
  const fine = run(1 / 60, 6);
  let maxDiff = 0;
  for (let f = 0; f < coarse.length; f++) {
    assert.equal(coarse[f].length, fine[f].length, `checkpoint ${f}: same number of draw calls`);
    for (let i = 0; i < coarse[f].length; i++) {
      const a = coarse[f][i];
      const b = fine[f][i];
      assert.equal(a[0], b[0], `checkpoint ${f} call ${i}: same operation`);
      assert.equal(a.length, b.length);
      for (let j = 1; j < a.length; j++) {
        if (typeof a[j] === "number") maxDiff = Math.max(maxDiff, Math.abs(a[j] - b[j]));
        else assert.equal(a[j], b[j]);
      }
    }
  }
  assert.ok(maxDiff < 0.01, `1/30 vs 2×1/60 drawings must agree within 0.01 px/rad (max ${maxDiff})`);
  console.log(`PASS [5/9] one 1/30 step and two 1/60 steps draw the same frame (max diff ${maxDiff.toExponential(2)})`);
}

// ---------------------------------------------------------------------------
// 6. Onomatopoeia: offscreen bake via injected factory, fallback without one, spring landing
// ---------------------------------------------------------------------------
function testOnomatopoeia() {
  const factory = makeCanvasFactory();
  const fx = new SakugaFx2D({ seed: 2, createCanvas: factory });
  const a = fx.spawn("onomatopoeia", 100, 100, { text: "DON", size: 40 });
  const b = fx.spawn("onomatopoeia", 200, 100, { text: "DON", size: 40 });
  assert.equal(a.canvas, b.canvas, "a word is baked once and shared");
  assert.equal(factory.made.length, 1, "one offscreen canvas per baked word");
  const baked = factory.made[0];
  assert.ok(baked.width >= 3 * 30 + 2 * 40 * 0.12 && baked.height > 40, `baked canvas fits measured text + outline (${baked.width}×${baked.height})`);
  const bakeOps = baked.ctx.calls.map((c) => c[0]);
  assert.ok(bakeOps.indexOf("strokeText") >= 0 && bakeOps.indexOf("strokeText") < bakeOps.indexOf("fillText"), "outline is baked under the fill");

  const dotted = fx.spawn("onomatopoeia", 0, 0, { text: "DON", size: 40, dots: true });
  assert.notEqual(dotted.canvas, a.canvas, "screentone variant is baked separately");
  const dotCtx = dotted.canvas.ctx;
  const patternCall = dotCtx.calls.find((c) => c[0] === "createPattern");
  assert.ok(patternCall && patternCall[2] === "repeat", "screentone fill uses a repeating dot tile");
  const fillSet = dotCtx.calls.filter((c) => c[0] === "=fillStyle").at(-1);
  assert.equal(typeof fillSet[1], "object", "letters are filled with the dot pattern");

  // Landing: starts small, overshoots past full size, settles near 1 before fading.
  const widths = [];
  for (let i = 0; i < 52; i++) {
    const ctx = makeRecorder();
    fx.draw(ctx);
    const img = ctx.calls.find((c) => c[0] === "drawImage");
    widths.push(img[4] / baked.width);
    fx.advance(1 / 60);
  }
  assert.ok(widths[0] < 0.25, `word lands from small (${widths[0]})`);
  assert.ok(Math.max(...widths) > 1.15, `word overshoots full size (${Math.max(...widths)})`);
  assert.ok(Math.abs(widths[48] - 1) < 0.02, `word settles near full size (${widths[48]})`);

  // No canvas factory (Node/Bun): text is drawn directly each frame.
  const plain = new SakugaFx2D({ seed: 2, createCanvas: null });
  const p = plain.spawn("onomatopoeia", 10, 20, { text: "SHU" });
  assert.equal(p.canvas, null);
  plain.advance(0.2);
  const ctx = makeRecorder();
  plain.draw(ctx);
  const ops = ctx.calls.map((c) => c[0]);
  assert.ok(ops.includes("strokeText") && ops.includes("fillText") && !ops.includes("drawImage"), "fallback draws text directly");
  assert.ok(ctx.calls.find((c) => c[0] === "strokeText")[1] === "SHU");

  // A factory that cannot give a 2D context degrades the same way.
  const broken = new SakugaFx2D({ seed: 2, createCanvas: () => ({ getContext: () => null }) });
  assert.equal(broken.spawn("onomatopoeia", 0, 0).canvas, null);
  console.log("PASS [6/9] onomatopoeia bakes once via the injected factory, lands on a spring, and degrades without a canvas");
}

// ---------------------------------------------------------------------------
// 7. drawCelShape / drawNoodleLimb geometry & layer order
// ---------------------------------------------------------------------------
function testHelpers() {
  const ctx = makeRecorder();
  let traces = 0;
  const trace = (c, data) => {
    traces++;
    c.rect(data.x, data.y, 10, 10);
  };
  drawCelShape(ctx, trace, { lineWidth: 2, line: "L", shade: "S", fill: "F", offX: -1, offY: -2 }, { x: 5, y: 6 });
  assert.equal(traces, 3, "trace runs for outline, shade and light side");
  const ops = ctx.calls.map((c) => c[0]);
  const iStroke = ops.indexOf("stroke");
  const iClip = ops.indexOf("clip");
  const iTranslate = ops.indexOf("translate");
  const iLastFill = ops.lastIndexOf("fill");
  assert.ok(iStroke < iClip && iClip < iTranslate && iTranslate < iLastFill, "outline → clipped shade → shifted light side");
  assert.deepEqual(ctx.calls[iTranslate], ["translate", -1, -2]);
  assert.deepEqual(ctx.calls.find((c) => c[0] === "=lineWidth"), ["=lineWidth", 4], "outline stroked at twice the line width");
  const fills = ctx.calls.filter((c) => c[0] === "=fillStyle").map((c) => c[1]);
  assert.deepEqual(fills, ["S", "F"], "shade then light fill");
  assert.equal(ops.filter((o) => o === "save").length, ops.filter((o) => o === "restore").length);

  const path = { path2d: true };
  const pctx = makeRecorder();
  drawCelShape(pctx, path);
  const pathCalls = pctx.calls.filter((c) => ["stroke", "clip", "fill"].includes(c[0]));
  assert.deepEqual(pathCalls.map((c) => c[0]), ["stroke", "clip", "fill", "fill"]);
  assert.ok(pathCalls.every((c) => c[1] === path), "Path2D shapes are passed straight to the context");

  // Noodle limb: a positive sag bows a left→right limb downward (+y) and the curve arrives along the returned angle.
  const lctx = makeRecorder();
  const ang = drawNoodleLimb(lctx, 0, 0, 100, 0, 20, 6);
  const bz = lctx.calls.find((c) => c[0] === "bezierCurveTo");
  assert.deepEqual(lctx.calls.find((c) => c[0] === "moveTo"), ["moveTo", 0, 0]);
  assert.equal(bz[5], 100);
  assert.equal(bz[6], 0);
  assert.ok(bz[2] > 0, "positive sag bows downward");
  assert.ok(Math.abs(Math.atan2(bz[6] - bz[4], bz[5] - bz[3]) - ang) < 1e-12, "end tangent matches the returned angle");
  assert.ok(ang < 0, "a downward-bowed limb arrives heading back up");
  const sctx = makeRecorder();
  assert.ok(Math.abs(drawNoodleLimb(sctx, 0, 0, 30, 40) - Math.atan2(40, 30)) < 1e-12, "no sag → straight limb");
  const cctx = makeRecorder();
  const forced = drawNoodleLimb(cctx, 0, 0, 50, 50, 10, 6, Math.PI / 2);
  const cbz = cctx.calls.find((c) => c[0] === "bezierCurveTo");
  assert.equal(forced, Math.PI / 2);
  assert.ok(Math.abs(cbz[3] - 50) < 1e-9 && cbz[4] < 50, "a forced arrival angle points the last control into it");
  assert.equal(cctx.calls.find((c) => c[0] === "=lineWidth")[1], 6);
  console.log("PASS [7/9] drawCelShape layers outline → shade → light; drawNoodleLimb sags and arrives along its angle");
}

// ---------------------------------------------------------------------------
// 8. Film grain: baked tiles + cached patterns, or deterministic specks without a canvas
// ---------------------------------------------------------------------------
function testGrain() {
  const factory = makeCanvasFactory();
  const fx = new SakugaFx2D({ seed: 4, createCanvas: factory, grainSize: 8 });
  const ctx = makeRecorder({ createPattern: (tile) => ({ tile: tile.id }) });
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    fx.drawGrain(ctx, 0, 0, 100, 50, 0.1);
    const fill = ctx.calls.filter((c) => c[0] === "=fillStyle").at(-1)[1];
    seen.add(fill.tile);
    fx.advance(1 / 60);
  }
  assert.equal(factory.made.length, 4, "four grain tiles are baked once");
  assert.equal(ctx.calls.filter((c) => c[0] === "createPattern").length, 4, "patterns are cached per target context");
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3], "grain cycles through all four tiles");
  const tileBytes = factory.made.map((c) => c.ctx.calls.find((k) => k[0] === "putImageData")[1].data.slice(0, 64).join());
  assert.equal(new Set(tileBytes).size, 4, "each tile holds different noise");
  assert.ok(ctx.calls.some((c) => c[0] === "=globalCompositeOperation" && c[1] === "overlay"));

  const g1 = new SakugaFx2D({ seed: 4, createCanvas: null });
  const g2 = new SakugaFx2D({ seed: 4, createCanvas: null });
  const r1 = makeRecorder();
  const r2 = makeRecorder();
  g1.drawGrain(r1, 0, 0, 64, 64);
  g2.drawGrain(r2, 0, 0, 64, 64);
  assert.deepEqual(r1.calls, r2.calls, "fallback grain is deterministic");
  const rects = r1.calls.filter((c) => c[0] === "fillRect");
  assert.equal(rects.length, 16);
  assert.ok(rects.every((c) => c[1] >= 0 && c[1] < 64 && c[2] >= 0 && c[2] < 64), "specks stay inside the rect");
  g1.advance(1 / 12);
  const r3 = makeRecorder();
  g1.drawGrain(r3, 0, 0, 64, 64);
  assert.notDeepEqual(r1.calls, r3.calls, "the next grain frame differs");
  console.log("PASS [8/9] grain bakes 4 tiles once, caches patterns, cycles at 12 fps, and falls back to deterministic specks");
}

// ---------------------------------------------------------------------------
// 9. Zero per-frame allocation in advance() + draw()
// ---------------------------------------------------------------------------
/** Returns the body of `name`'s declaration in `src` (function, or two-space-indented class method). */
function extractBody(src, name) {
  const m = new RegExp(`(?:function\\s+${name}|\\n  ${name})\\s*\\(`).exec(src);
  assert.ok(m, `hot-path function ${name} not found`);
  let i = src.indexOf(") {", m.index) + 2;
  const start = i;
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) break;
  }
  return src.slice(start + 1, i);
}

async function testZeroAllocation() {
  // Static: no allocating syntax in any per-frame function.
  const src = await Bun.file(new URL("../packages/fsm-2d/platformer/sakuga-fx-2d.js", import.meta.url)).text();
  const hot = [
    "springStep", "drawCelShape", "traceBlob", "blobArcs", "traceStar", "traceCrown", "traceDrop", "traceCrescent",
    "tongue", "advance", "draw", "_drawSmoke", "_drawImpact", "_drawSplash", "_drawSlash", "_drawWord", "_drawFlame",
  ];
  const FORBIDDEN = [
    [/\bnew\s/, "new"],
    [/=>/, "closure"],
    [/`/, "template string"],
    [/(^|[=(,:?]|return)\s*\[/m, "array literal"],
    [/(^|[=(,:?]|return)\s*\{/m, "object literal"],
    [/\.\.\./, "spread"],
    [/\.\s*(map|filter|slice|concat|split|join|push|splice|from|assign|keys|entries|values|bind)\s*\(/, "allocating call"],
  ];
  for (const name of hot) {
    const body = extractBody(src, name)
      .replace(/\/\/[^\n]*/g, "")
      .replace(/"[^"\n]*"/g, '""');
    for (const [re, what] of FORBIDDEN) assert.ok(!re.test(body), `${name} contains a per-frame ${what}`);
  }

  // Dynamic: 20k frames reuse the same handles/scratch, and every style string reaching the context comes from a
  // closed set (no per-frame string building such as rgba()).
  const noop = () => {};
  const styles = new Set();
  const images = new Set();
  const ctx = {
    save: noop, restore: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, ellipse: noop,
    quadraticCurveTo: noop, bezierCurveTo: noop, fill: noop, stroke: noop, clip: noop, fillRect: noop, translate: noop,
    rotate: noop, scale: noop, strokeText: noop, fillText: noop,
    drawImage(img) { images.add(img); },
    set fillStyle(v) { styles.add(v); },
    set strokeStyle(v) { styles.add(v); },
    set font(v) { styles.add(v); },
    lineWidth: 1, globalAlpha: 1, globalCompositeOperation: "", lineJoin: "", lineCap: "", textAlign: "", textBaseline: "",
  };
  for (const createCanvas of [null, makeCanvasFactory()]) {
    const fx = new SakugaFx2D({ seed: 9, createCanvas });
    const long = { life: 1e6 };
    spawnAll(fx, { smoke: long, impact: long, splash: long, slash: long, onomatopoeia: long, flame: { life: Infinity } });
    const active = fx.active;
    const handles = active.slice();
    const shapes = handles.map((h) => Object.keys(h).join());
    const scratch = handles.map((h) => h.circ || h.tips || h.spring || h.emb || null);
    styles.clear();
    images.clear();
    for (let i = 0; i < 20000; i++) {
      fx.advance(1 / 240);
      fx.draw(ctx);
    }
    assert.equal(fx.active, active, "active list is reused");
    assert.deepEqual(fx.active, handles, "same handles, same order");
    handles.forEach((h, i) => {
      assert.equal(Object.keys(h).join(), shapes[i], `${h.kind} handle gains no fields while running`);
      assert.equal(h.circ || h.tips || h.spring || h.emb || null, scratch[i], `${h.kind} reuses its scratch`);
    });
    const pal = fx.palette;
    const allowed = new Set([pal.fill, pal.shade, pal.line, pal.accent, pal.ink, pal.flameCore, pal.flameMid, pal.flameOuter]);
    const word = handles.find((h) => h.kind === "onomatopoeia");
    allowed.add(word.font);
    for (const s of styles) assert.ok(allowed.has(s), `unexpected per-frame style value ${s}`);
    assert.equal(images.size, createCanvas ? 1 : 0, "the baked word canvas is the only image drawn");
  }
  console.log("PASS [9/9] advance()+draw() hot paths contain no allocating syntax; 20k frames reuse handles, scratch and a closed style set");
}

testRingAndBeat();
testSpring();
testDeterminism();
testLifetimes();
testFrameRateIndependence();
testOnomatopoeia();
testHelpers();
testGrain();
await testZeroAllocation();
console.log("All SakugaFx2D tests passed.");
