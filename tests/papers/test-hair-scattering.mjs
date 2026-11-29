// Hair multiple scattering (TODO BM2 Dual Scattering baseline + M2 volumetric approximation, Hu et al. TOG 2026).
// The GPU single-scattering, dual-scattering and M2 images of dense procedural fur are compared against a CPU
// path-traced multiple-scattering reference through the explicit fibers that starts from the same G-buffer first
// hits. The M2 octave preset (`HAIR_M2_PRESETS.fur`) was fitted on a separate calibration set (strand seeds 7 / 21,
// 7 camera + light pairs incl. backlit and rim-lit views); every number here is measured on HELD-OUT views (strand
// seed 13, cameras and lights not in the calibration set, two of them backlit). Checks: fiber BCSDF sampling;
// GPU single scattering == path-traced direct light; light fur: per-view and mean error of single / dual / M2
// (1-frame and accumulated); M2 without its medium (negative control); dark hair: all close; stability of
// M2 under a moving light (hard reset vs bounded history). GPU/CPU timings are printed as INFO only.
import assert from "node:assert/strict";
import { withHarnessPage } from "./browser.mjs";
import { HairStrands, HairFiberBCSDF } from "../../packages/action-3d/HairStrands.js";
import { HairPathReference } from "../../packages/action-3d/HairPathReference.js";
import { createSeededRng } from "../../packages/action-3d/InstancedScatter.js";

const SIZE = 64;
const BLOCK = 4;
const REF_SPP = 256;
const M2_FRAMES = 32;
const TONES = { light: 0.85, dark: 0.05 };
const STRANDS = { seed: 13, strandCount: 8000 };
// Held-out views (disjoint from the calibration views used to fit HAIR_M2_PRESETS.fur). `back`: the light is
// behind the fur as seen from the camera (dot(light, camera direction) < 0).
const VIEWS = [
  { name: "front-top", cam: [-1.4, 1, 1.7], light: [-0.3, 0.6, 0.75] },
  { name: "rim-below", cam: [1.1, -0.5, 2.0], light: [-0.7, 0.3, -0.6] },
  { name: "side-top", cam: [1.9, 0.7, -1.3], light: [0.4, 0.85, -0.3] },
  { name: "back-side", cam: [-2.1, 0.2, -1.0], light: [0.8, 0.2, 0.55] },
];
for (const v of VIEWS) {
  const c = Math.hypot(...v.cam), l = Math.hypot(...v.light);
  v.back = (v.cam[0] * v.light[0] + v.cam[1] * v.light[1] + v.cam[2] * v.light[2]) / (c * l) < 0;
}

// --- CPU: the fiber BCSDF conserves energy and its sampler is unbiased (shared by every method). -------------
{
  const f = new HairFiberBCSDF({ sigmaA: HairFiberBCSDF.sigmaAFromHairTone(TONES.light) });
  const rng = createSeededRng(5);
  const out = new Float64Array(7);
  let worst = 0;
  for (const [th, h] of [[0.2, 0.3], [-0.7, -0.8], [1.1, 0.05]]) {
    const ap = f.attenuation(Math.sin(th), Math.cos(th), h);
    const albedo = ap[1] + ap[4] + ap[7] + ap[10];
    let w = 0;
    const N = 40000;
    for (let i = 0; i < N; i++) {
      const pdf = f.sampleLocal(Math.sin(th), Math.cos(th), h, rng(), rng(), rng(), rng(), out);
      if (pdf > 0) w += out[5] / pdf / N;
    }
    worst = Math.max(worst, Math.abs(w - albedo) / albedo);
  }
  assert.ok(worst < 0.01, `BCSDF sampling weight != albedo (rel ${worst})`);
  console.log(`PASS fiber BCSDF: E[S/pdf] matches sum A_p within ${(worst * 100).toFixed(3)}%`);
}

const gpu = await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async ({ SIZE, VIEWS, TONES, STRANDS, M2_FRAMES }) => {
    const THREE = await import("three");
    const { HairStrands, HairFiberBCSDF, HairRenderer, HAIR_M2_PRESETS } = await import("/packages/action-3d/HairStrands.js");
    const { createSeededRng } = await import("/packages/action-3d/InstancedScatter.js");
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c") });
    renderer.setSize(SIZE, SIZE, false);
    const strands = HairStrands.furBall({ rng: createSeededRng(STRANDS.seed), strandCount: STRANDS.strandCount });
    const fiber = new HairFiberBCSDF({ sigmaA: HairFiberBCSDF.sigmaAFromHairTone(TONES.light) });
    const hair = new HairRenderer(renderer, strands, {
      width: SIZE, height: SIZE, fiber, rng: createSeededRng(3), domSize: 512, m2: HAIR_M2_PRESETS.fur,
    });
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 20);
    const setView = (v) => {
      camera.position.set(...v.cam);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      hair.lightDir.set(...v.light).normalize();
    };
    const read = (rt, index = 0) => {
      const px = new Float32Array(SIZE * SIZE * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, SIZE, SIZE, px, 0, index);
      return px;
    };
    const renderMode = (mode, frames) => {
      hair.mode = mode;
      hair.resetHistory();
      for (let i = 0; i < frames; i++) hair.render(camera);
      return Array.from(read(hair.output));
    };
    const setTone = (t) => {
      HairFiberBCSDF.sigmaAFromHairTone(t, fiber.sigmaA);
      fiber.set({});
    };
    const result = { views: [] };
    for (const v of VIEWS) {
      setView(v);
      setTone(TONES.light);
      const r = {
        single: renderMode("single", 1),
        dual: renderMode("dual", 1), // deterministic: one frame is its converged state
        m2One: renderMode("m2", 1),
        m2: renderMode("m2", M2_FRAMES),
      };
      r.g0 = Array.from(read(hair.gbuffer, 0));
      r.g1 = Array.from(read(hair.gbuffer, 1));
      result.views.push(r);
    }
    // View 0 only: dark hair, M2 without medium (negative control), stability under light motion, timings.
    setView(VIEWS[0]);
    setTone(TONES.dark);
    result.dark = { single: renderMode("single", 1), dual: renderMode("dual", 1), m2: renderMode("m2", M2_FRAMES) };
    setTone(TONES.light);
    hair.mode = "m2";
    hair.render(camera);
    renderer.setRenderTarget(hair.volumeTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.setRenderTarget(null);
    const keepVolume = hair._renderVolume;
    hair._renderVolume = () => {};
    result.m2NoMedium = renderMode("m2", M2_FRAMES);
    hair._renderVolume = keepVolume;
    hair._volumeDirty = true;
    // Light rotating 0.5 deg/frame (camera static). With `lightMotionHistory` 1 every frame is a hard history reset
    // (the 1-sample M2 estimate + spatial filter); the default (4) keeps a short exponential history. Metrics on
    // 4x4 block means: frame-to-frame change over the last 6 of 14 frames, and the deviation of the last moving
    // frame from M2 converged (static, 32 frames) at that same final light direction (noise + lag).
    const B = 4, NB = SIZE / B;
    const g1 = read(hair.gbuffer, 1);
    const blocks = (px) => {
      const bl = new Float64Array(NB * NB * 3);
      for (let i = 0; i < SIZE * SIZE; i++) {
        if (g1[i * 4 + 3] <= 0) continue;
        const x = i % SIZE, y = (i / SIZE) | 0, b = ((y / B) | 0) * NB + ((x / B) | 0);
        for (let c = 0; c < 3; c++) bl[b * 3 + c] += px[i * 4 + c];
      }
      return bl;
    };
    const base = new THREE.Vector3(...VIEWS[0].light).normalize();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const lightAt = (f) => hair.lightDir.copy(base).applyAxisAngle(yAxis, (f * 0.5 * Math.PI) / 180);
    const FR = 14;
    hair.mode = "m2";
    lightAt(FR - 1);
    const converged = blocks(renderMode("m2", M2_FRAMES));
    const motion = (mode, hist) => {
      hair.mode = mode;
      hair.lightMotionHistory = hist;
      lightAt(0);
      hair.resetHistory();
      let prev = null, num = 0, den = 0, last = null;
      for (let f = 0; f < FR; f++) {
        lightAt(f);
        hair.render(camera);
        last = blocks(read(hair.output));
        if (prev && f >= FR - 6) for (let b = 0; b < last.length; b++) { num += Math.abs(last[b] - prev[b]); den += last[b]; }
        prev = last;
      }
      let dn = 0, dd = 0;
      for (let b = 0; b < last.length; b++) { dn += (last[b] - converged[b]) ** 2; dd += converged[b] ** 2; }
      return { flicker: num / den, dev: Math.sqrt(dn / dd) };
    };
    result.motion = { dual: motion("dual", 4), hard: motion("m2", 1), soft: motion("m2", 4) };
    hair.lightMotionHistory = 4;
    setView(VIEWS[0]);
    // GPU-synchronized per-stage timings (INFO: SwiftShader is a CPU rasterizer).
    result.ms = {};
    hair.profile = true;
    for (const mode of ["single", "dual", "m2"]) {
      hair.mode = mode;
      hair.resetHistory();
      hair.render(camera);
      const acc = { first: hair.timings.total, reshade: 0 };
      for (let i = 0; i < 4; i++) { hair.render(camera); acc.reshade += hair.timings.total / 4; }
      result.ms[mode] = acc;
    }
    hair.profile = false;
    hair.dispose();
    renderer.dispose();
    return result;
  }, { SIZE, VIEWS, TONES, STRANDS, M2_FRAMES });
  ctx.assertNoErrors("hair-scattering");
  return out;
}, { width: SIZE, height: SIZE, timeoutMs: 200000 });

const strands = HairStrands.furBall({ rng: createSeededRng(STRANDS.seed), strandCount: STRANDS.strandCount });
const xyz = (a) => ({ x: a[0], y: a[1], z: a[2] });
function reference(view, g0, g1, tone, spp, seed, maxDepth) {
  const fiber = new HairFiberBCSDF({ sigmaA: HairFiberBCSDF.sigmaAFromHairTone(tone) });
  const ref = new HairPathReference(strands, { fiber, lightDir: xyz(view.light), rng: createSeededRng(seed) });
  const t0 = performance.now();
  const img = ref.renderGBuffer(g0, g1, SIZE, SIZE, xyz(view.cam), spp, maxDepth ? { maxDepth } : {});
  return { img, ms: performance.now() - t0 };
}
const rgba = (img) => {
  const o = new Float32Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) o.set([img[i * 3], img[i * 3 + 1], img[i * 3 + 2], 1], i * 4);
  return o;
};
// Relative L2 error of 4x4 hair-pixel block means (reference noise averages out inside a block) and the ratio of
// the image mean to the reference mean over the same blocks.
function blockError(img, stride, ref, g1) {
  let num = 0, den = 0, sa = 0, sr = 0;
  for (let by = 0; by < SIZE; by += BLOCK) for (let bx = 0; bx < SIZE; bx += BLOCK) {
    const a = [0, 0, 0], r = [0, 0, 0];
    let n = 0;
    for (let y = by; y < by + BLOCK; y++) for (let x = bx; x < bx + BLOCK; x++) {
      const i = y * SIZE + x;
      if (g1[i * 4 + 3] <= 0) continue;
      n++;
      for (let c = 0; c < 3; c++) { a[c] += img[i * stride + c]; r[c] += ref[i * 3 + c]; }
    }
    if (n < (BLOCK * BLOCK) / 2) continue;
    for (let c = 0; c < 3; c++) { num += (a[c] / n - r[c] / n) ** 2; den += (r[c] / n) ** 2; sa += a[c]; sr += r[c]; }
  }
  return { e: Math.sqrt(num / den), ratio: sa / sr };
}
const fmt = (x) => `${x.e.toFixed(3)} (x${x.ratio.toFixed(2)})`;

// --- Light-colored dense fur on the held-out views --------------------------------------------------------
const rows = [];
let refMs = 0;
for (const [k, v] of VIEWS.entries()) {
  const r = gpu.views[k];
  const g0 = Float32Array.from(r.g0), g1 = Float32Array.from(r.g1);
  // Two independent half-budget references: their mean is the reference, half their difference the noise floor.
  const A = reference(v, g0, g1, TONES.light, REF_SPP / 2, 11 + k, 0);
  const Bh = reference(v, g0, g1, TONES.light, REF_SPP / 2, 99 + k, 0);
  refMs += A.ms + Bh.ms;
  const ref = A.img.map((x, i) => 0.5 * (x + Bh.img[i]));
  const row = {
    v, g0, g1, ref,
    single: blockError(r.single, 4, ref, g1),
    dual: blockError(r.dual, 4, ref, g1),
    m2One: blockError(r.m2One, 4, ref, g1),
    m2: blockError(r.m2, 4, ref, g1),
    floor: 0.5 * blockError(rgba(A.img), 4, Bh.img, g1).e,
  };
  rows.push(row);
  console.log(`  held-out ${v.name.padEnd(9)}${v.back ? " [backlit]" : "          "} single ${fmt(row.single)}  dual ${fmt(row.dual)}  ` +
    `M2 1-frame ${fmt(row.m2One)}  M2 ${M2_FRAMES}-frame ${fmt(row.m2)}  | ref noise ${row.floor.toFixed(3)}` +
    (row.m2.e < row.dual.e ? "" : "  <- M2 NOT better than dual here"));
  assert.ok(row.floor < 0.5 * row.m2.e || row.floor < 0.05, `${v.name}: reference too noisy (${row.floor})`);
}
const mean = (key) => rows.reduce((s, r) => s + r[key].e, 0) / rows.length;
const means = { single: mean("single"), dual: mean("dual"), m2One: mean("m2One"), m2: mean("m2") };
const m2Wins = rows.filter((r) => r.m2.e < r.dual.e).map((r) => r.v.name);
const m2Loses = rows.filter((r) => r.m2.e >= r.dual.e).map((r) => `${r.v.name}${r.v.back ? " (backlit)" : ""}`);
const oneLoses = rows.filter((r) => r.m2One.e >= r.dual.e).map((r) => `${r.v.name}${r.v.back ? " (backlit)" : ""}`);
const backRatios = rows.filter((r) => r.v.back).map((r) => r.m2.ratio.toFixed(2));
assert.ok(means.m2 < means.dual && means.m2 < means.single, `mean held-out error ${JSON.stringify(means)}`);
assert.ok(rows.every((r) => r.m2.e < r.single.e), "M2 must beat single scattering on every held-out view");
assert.ok(means.m2One < means.single, "1-frame M2 must beat single scattering on average");
console.log(`PASS light fur (tone ${TONES.light}), mean block rel-L2 error over ${VIEWS.length} held-out views: single ${means.single.toFixed(3)}, ` +
  `dual ${means.dual.toFixed(3)} (deterministic, 1 frame = converged), M2 ${means.m2One.toFixed(3)} at 1 frame / ` +
  `${means.m2.toFixed(3)} at ${M2_FRAMES} accumulated frames; M2 < single on every view; M2 < dual on ${m2Wins.length}/${VIEWS.length} views` +
  (m2Loses.length ? ` — M2 is WORSE than dual on: ${m2Loses.join(", ")}` : "") +
  (oneLoses.length ? `; 1-frame M2 is WORSE than dual on: ${oneLoses.join(", ")}` : "") +
  (backRatios.length ? `; backlit views: M2 overshoots the reference mean x${backRatios.join(" / x")} (not fixed by the refit)` : ""));

// --- Sanity: GPU single scattering vs. path-traced direct lighting (depth 1), held-out view 0 ------------------
{
  const { v, g0, g1 } = rows[0];
  const direct = reference(v, g0, g1, TONES.light, 16, 21, 1).img;
  const s = blockError(gpu.views[0].single, 4, direct, g1);
  assert.ok(s.e < 0.45 && s.ratio > 0.8 && s.ratio < 1.25, `GPU single vs path-traced direct: ${fmt(s)}`);
  console.log(`PASS single scattering (coverage-map shadows) vs path-traced direct light (${v.name}): block err ${s.e.toFixed(3)}, mean ratio ${s.ratio.toFixed(3)}`);
}

// --- Negative control: M2 with an empty medium volume ----------------------------------------------------------
{
  const { ref, g1 } = rows[0];
  const nm = blockError(gpu.m2NoMedium, 4, ref, g1);
  assert.ok(nm.e > rows[0].m2.e * 1.5, "removing the medium must raise the M2 error");
  console.log(`PASS negative control (${rows[0].v.name}): M2 without its medium ${fmt(nm)} vs M2 ${fmt(rows[0].m2)}`);
}

// --- Dark hair: multiple scattering negligible, every method close to the reference ----------------------------
{
  const { v, g0, g1 } = rows[0];
  const dark = reference(v, g0, g1, TONES.dark, 16, 12, 0).img;
  const e = { single: blockError(gpu.dark.single, 4, dark, g1).e, dual: blockError(gpu.dark.dual, 4, dark, g1).e, m2: blockError(gpu.dark.m2, 4, dark, g1).e };
  const spread = Math.max(e.single, e.dual, e.m2) - Math.min(e.single, e.dual, e.m2);
  assert.ok(Math.max(e.single, e.dual, e.m2) < 0.45 && spread < 0.1, `dark hair errors ${JSON.stringify(e)}`);
  console.log(`PASS dark hair (tone ${TONES.dark}, ${v.name}): single ${e.single.toFixed(4)}  dual ${e.dual.toFixed(4)}  M2 ${e.m2.toFixed(4)} (spread ${spread.toFixed(4)})`);
}

// --- Stability under a moving light (camera static) ------------------------------------------------------
{
  const { dual, hard, soft } = gpu.motion;
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  // dual is deterministic, so its frame-to-frame change is the true signal change for 0.5 deg of light motion.
  assert.ok(soft.flicker < 0.5 * hard.flicker, `bounded light-motion history must halve the flicker (${soft.flicker} vs ${hard.flicker})`);
  assert.ok(soft.dev < hard.dev, `bounded history must stay closer to converged M2 than a hard reset (${soft.dev} vs ${hard.dev})`);
  console.log(`PASS M2 under 0.5 deg/frame light rotation (4x4 block means): frame-to-frame change ${pct(soft.flicker)} with the ` +
    `4-frame light-motion history vs ${pct(hard.flicker)} with a hard reset every frame (dual, deterministic: ${pct(dual.flicker)}); ` +
    `deviation of the moving frame from converged M2 at the same light ${pct(soft.dev)} vs ${pct(hard.dev)}. ` +
    `Camera motion still hard-resets the history (no reprojection): there M2 shows the hard-reset noise.`);
}

// --- Cost (INFO only: SwiftShader rasterizes on the CPU, so these are not GPU cost claims) --------------------
{
  const t = (m) => `${gpu.ms[m].first.toFixed(0)} ms full / ${gpu.ms[m].reshade.toFixed(1)} ms re-shade`;
  console.log(`INFO timings @${SIZE}x${SIZE} SwiftShader: single ${t("single")}, dual ${t("dual")}, M2 ${t("m2")} ` +
    `(re-shade = static view, G-buffer + light maps reused); CPU path-traced reference ${(refMs / VIEWS.length).toFixed(0)} ms/view at ${REF_SPP} spp`);
}
