// ReSTIR DI (Bitterli 2020) + compatibility-guided neighbors (Junkins 2026) + ReSTCV control variates
// (Shi 2026) + ReSTIR GI (Ouyang 2021) on the WebGL2 GpuSceneBVH tracer, measured against references:
// - DI reference: exact sum over every light with one shadow ray each (all lights, converged).
// - GI reference: many frames of independent one-bounce path tracing (the no-reuse estimator, accumulated).
// Every reuse claim is checked against its baseline and a negative control; seeds vary where the margin is small.
import assert from "node:assert/strict";
import { withHarnessPage } from "./browser.mjs";

const SIZE = 72;

const result = await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async (SIZE) => {
    const THREE = await import("three");
    const { GpuSceneBVH } = await import("/packages/action-3d/GpuSceneBVH.js");
    const { ReSTIRDirectLighting, ManyLightBuffer } = await import("/packages/action-3d/ReSTIRDirectLighting.js");
    const { ReSTIRGI } = await import("/packages/action-3d/ReSTIRGI.js");
    const { FlashLights } = await import("/packages/action-3d/VfxExtras.js");

    const seeded = (seed) => {
      let s = seed >>> 0;
      return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c") });
    renderer.setSize(SIZE, SIZE, false);
    const gl = renderer.getContext();

    // Arena: floor, back wall, colored boxes and a dense grate of thin slats (geometric complexity for R2).
    const scene = new THREE.Scene();
    const std = (color, roughness = 0.8, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
    const add = (geo, mat, x, y, z, ry = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      scene.add(m);
      return m;
    };
    add(new THREE.PlaneGeometry(14, 14).rotateX(-Math.PI / 2), std(0xd8d8d8, 0.9), 0, 0, 0);
    add(new THREE.PlaneGeometry(14, 6), std(0xb8c0c8, 0.9), 0, 3, -4);
    add(new THREE.BoxGeometry(1.2, 1.2, 1.2), std(0xe04030, 0.6), -2.2, 0.6, -0.8, 0.4);
    add(new THREE.BoxGeometry(1.0, 2.0, 1.0), std(0x30a0e0, 0.5), 2.3, 1.0, -1.4, -0.3);
    add(new THREE.SphereGeometry(0.7, 24, 16), std(0xf0f0f0, 0.35), 0.4, 0.7, 0.9);
    const slat = new THREE.BoxGeometry(0.08, 1.6, 0.08);
    for (let i = 0; i < 14; i++) add(slat, std(i % 2 ? 0x9a8a70 : 0x6a7a5a, 0.7), -1.3 + i * 0.2, 0.8, -2.4 + (i % 3) * 0.12);
    // Scattered debris: many small randomly oriented blocks (the "hard pixels" of Junkins et al. 2026).
    const debrisRng = seeded(5);
    const debris = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), std(0xffffff, 0.7), 220);
    const dm = new THREE.Matrix4(), dq = new THREE.Quaternion(), de = new THREE.Euler(), dp = new THREE.Vector3(), ds = new THREE.Vector3();
    for (let i = 0; i < debris.count; i++) {
      const k = 0.1 + debrisRng() * 0.22;
      dp.set((debrisRng() - 0.5) * 8, k * 0.4, -1.8 + debrisRng() * 4.6);
      dq.setFromEuler(de.set(debrisRng() * 3, debrisRng() * 3, debrisRng() * 3));
      debris.setMatrixAt(i, dm.compose(dp, dq, ds.set(k, k * (0.5 + debrisRng()), k)));
      debris.setColorAt(i, new THREE.Color().setHSL(debrisRng(), 0.35, 0.45 + 0.3 * debrisRng()));
    }
    scene.add(debris);
    const tracer = new GpuSceneBVH().build(scene);

    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
    const placeCamera = (t) => {
      // Low camera: the floor and debris are seen at grazing angles, where Bitterli's relative-depth test rejects
      // most same-surface neighbors (the regime Junkins et al. 2026 target).
      camera.position.set(Math.sin(t) * 7.5, 1.35, Math.cos(t) * 7.5);
      camera.lookAt(0, 0.5, -0.6);
      camera.updateMatrixWorld();
    };
    placeCamera(0);

    // Lights: 128 multi-colored flashes (or monochrome for the R3 negative control).
    const palette = [[1, 0.08, 0.05], [0.05, 1, 0.1], [0.08, 0.15, 1], [1, 0.75, 0.05], [0.9, 0.1, 1]];
    const makeLights = (mono) => {
      const r = seeded(99);
      const list = [];
      for (let i = 0; i < 128; i++) {
        const c = mono ? [1, 1, 1] : palette[i % palette.length];
        const k = 0.6 + 1.6 * r();
        const l = mono ? k * 0.5 : k;
        list.push({ position: [(r() - 0.5) * 9, 0.25 + r() * 2.6, -3.6 + r() * 6.5], radius: 2.2 + r() * 2.5, color: [c[0] * l, c[1] * l, c[2] * l], exponent: 2 });
      }
      return list;
    };

    const W = SIZE, H = SIZE, N = W * H;
    const readTarget = (target) => {
      const buf = new Float32Array(N * 4);
      renderer.readRenderTargetPixels(target, 0, 0, W, H, buf);
      return buf;
    };
    const finish = () => { const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
    const lumOf = (b, i) => 0.2126 * b[i] + 0.7152 * b[i + 1] + 0.0722 * b[i + 2];

    // Error metrics against a reference image (valid = reference luminance > floor).
    const metrics = (img, ref, mask = null) => {
      let rel = 0, smape = 0, chroma = 0, bias = 0, refSum = 0, n = 0;
      for (let p = 0; p < N; p++) {
        const i = p * 4;
        const lr = lumOf(ref, i);
        if (!(lr > 0.02) || (mask && !mask[p])) continue;
        const li = lumOf(img, i);
        for (let c = 0; c < 3; c++) {
          const d = img[i + c] - ref[i + c];
          rel += (d * d) / (lr * lr + 1e-2);
        }
        smape += Math.abs(li - lr) / (Math.abs(li) + Math.abs(lr) + 1e-4);
        // Chroma error: error of the luminance-free component, relative to reference luminance.
        let ce = 0;
        for (let c = 0; c < 3; c++) {
          const d = (img[i + c] - li) - (ref[i + c] - lr);
          ce += d * d;
        }
        chroma += Math.sqrt(ce) / lr;
        bias += li;
        refSum += lr;
        n++;
      }
      return { relMSE: rel / (3 * n), smape: (100 * smape) / n, chroma: chroma / n, bias: bias / refSum - 1, n };
    };
    // Relative temporal covariance of per-pixel residuals at lag 3 (Junkins 2026, App. A style).
    const temporalCov = (frames, ref, mask = null) => {
      let acc = 0, cnt = 0;
      for (let t = 0; t + 3 < frames.length; t++) {
        const a = frames[t], b = frames[t + 3];
        for (let p = 0; p < N; p++) {
          const i = p * 4;
          const lr = lumOf(ref, i);
          if (!(lr > 0.02) || (mask && !mask[p])) continue;
          acc += ((lumOf(a, i) - lr) / lr) * ((lumOf(b, i) - lr) / lr);
          cnt++;
        }
      }
      return acc / cnt;
    };
    const mean = (arr, k) => arr.reduce((s, m) => s + m[k], 0) / arr.length;
    // "Hard pixels" (Junkins 2026 §7): the 10% of pixels whose radius-R neighborhood has the smallest fraction of
    // neighbors passing Bitterli's normal/depth test, computed from the G-buffer.
    let hardMask = null;
    const computeHardMask = (gbuffer, R) => {
      const P = new Float32Array(N * 4), Nn = new Float32Array(N * 4);
      renderer.readRenderTargetPixels(gbuffer.current, 0, 0, W, H, P, undefined, 0);
      renderer.readRenderTargetPixels(gbuffer.current, 0, 0, W, H, Nn, undefined, 1);
      const score = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!(P[p * 4 + 3] > 0)) continue;
        let ok = 0, tot = 0;
        for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
          if (dx * dx + dy * dy > R * R || (!dx && !dy)) continue;
          const qx = x + dx, qy = y + dy;
          if (qx < 0 || qy < 0 || qx >= W || qy >= H) continue;
          const q = qy * W + qx;
          tot++;
          if (!(P[q * 4 + 3] > 0)) continue;
          const nd = Nn[p * 4] * Nn[q * 4] + Nn[p * 4 + 1] * Nn[q * 4 + 1] + Nn[p * 4 + 2] * Nn[q * 4 + 2];
          if (nd >= 0.5 && Math.abs(P[q * 4 + 3] - P[p * 4 + 3]) < 0.1 * P[p * 4 + 3]) ok++;
        }
        score.push([ok / Math.max(tot, 1), p]);
      }
      score.sort((a, b) => a[0] - b[0]);
      const mask = new Uint8Array(N);
      for (let k = 0; k < Math.ceil(score.length * 0.1); k++) mask[score[k][1]] = 1;
      return mask;
    };

    const lights = new ManyLightBuffer(256);
    const runDI = (label, opts, { frames = 32, measureFrom = 16, mono = false, motion = null, refs = null, seed = 1234 } = {}) => {
      lights.setFromArray(makeLights(mono));
      const restir = new ReSTIRDirectLighting(renderer, {
        tracer, lights, width: W, height: H, outputType: THREE.FloatType, rng: seeded(seed),
        initialCandidates: 4, spatialNeighbors: 3, spatialRadius: 10, ...opts,
      });
      const imgs = [];
      const ms = [];
      let time = 0;
      for (let f = 0; f < frames; f++) {
        if (motion) placeCamera(motion(f));
        finish();
        const t0 = performance.now();
        restir.render(scene, camera);
        finish();
        if (f >= 4) time += performance.now() - t0;
        if (f >= measureFrom) {
          const img = readTarget(restir.output);
          let ref = refs?.get(f);
          if (!ref) {
            restir.resetReference();
            restir.accumulateReference();
            ref = readTarget(restir.reference);
            refs?.set(f, ref);
          }
          if (!hardMask && !motion) hardMask = computeHardMask(restir.gbuffer, 10);
          imgs.push(img);
          ms.push({ ...metrics(img, ref), hardSmape: motion ? 0 : metrics(img, ref, hardMask).smape, ref });
        }
      }
      restir.dispose();
      const ref = ms[ms.length - 1].ref;
      return {
        label,
        relMSE: mean(ms, "relMSE"), smape: mean(ms, "smape"), chroma: mean(ms, "chroma"), bias: mean(ms, "bias"),
        hardSmape: mean(ms, "hardSmape"),
        tcov: motion ? null : temporalCov(imgs, ref),
        ms: time / (frames - 4),
      };
    };

    // Static camera. Budget per pixel per frame: 4 new light candidates for every variant; shadow rays are 1 (RIS:
    // visibility of the chosen candidate), 3 (+ temporal reuse: V of each sample in the other domain) and 9
    // (+ 3 spatial neighbors x 2 cross rays). Spatial disk radius 10 px on a 72 px image.
    const staticRefs = new Map();
    const ris = runDI("RIS, 4 candidates", { temporal: false, spatialPasses: 0 }, { refs: staticRefs });
    const ris64 = runDI("RIS, 64 candidates", { temporal: false, spatialPasses: 0, initialCandidates: 64 }, { refs: staticRefs });
    // Baseline the many-light path replaces: FlashLights' top-8 PointLights in three's forward renderer (same BRDF and
    // falloff, no shadows), compared with the same exact reference.
    const topN = (() => {
      lights.setFromArray(makeLights(false));
      const list = makeLights(false);
      const fl = new FlashLights(scene, 8, []);
      for (const L of list) fl.add(new THREE.Vector3(...L.position), L.color, L.radius, L.exponent, 1e9);
      fl.update(0);
      const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      const img = new Float32Array(N * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, W, H, img);
      for (const l of fl.lights) { scene.remove(l); l.dispose(); }
      rt.dispose();
      const ref = staticRefs.get(16);
      return { label: "top-8 PointLights", ...metrics(img, ref), hardSmape: metrics(img, ref, hardMask).smape, tcov: 0, ms: 0 };
    })();

    // R2 vs Bitterli's random neighbors over three seeds: with temporal reuse (the full ReSTIR DI) and spatial-only.
    const seeds = [1234, 7, 42];
    const r2Seeds = seeds.map((seed) => ({
      seed,
      rnd: runDI("ReSTIR random neighbors", { neighborSelection: "random" }, { refs: staticRefs, seed }),
      r2: runDI("ReSTIR + R2 neighbors", { neighborSelection: "compatibility" }, { refs: staticRefs, seed }),
      spRnd: runDI("spatial-only random", { temporal: false, neighborSelection: "random" }, { refs: staticRefs, seed }),
      spR2: runDI("spatial-only R2", { temporal: false, neighborSelection: "compatibility" }, { refs: staticRefs, seed }),
    }));
    const r3 = runDI("ReSTIR + R2 + R3", { neighborSelection: "compatibility", controlVariates: true }, { refs: staticRefs });
    // R3 negative control: monochrome (white) lights carry no chromatic noise to remove.
    const monoRefs = new Map();
    const monoR2 = runDI("white lights ReSTIR + R2", { neighborSelection: "compatibility" }, { mono: true, refs: monoRefs });
    const monoR3 = runDI("white lights ReSTIR + R2 + R3", { neighborSelection: "compatibility", controlVariates: true }, { mono: true, refs: monoRefs });

    // Cost: interleaved frames of live instances (load noise hits all), median per-frame ratio.
    const cost = (() => {
      placeCamera(0);
      lights.setFromArray(makeLights(false));
      const mk = (sel, cv = false) => new ReSTIRDirectLighting(renderer, {
        tracer, lights, width: W, height: H, outputType: THREE.FloatType, rng: seeded(5), initialCandidates: 4, spatialNeighbors: 3, spatialRadius: 10,
        neighborSelection: sel, controlVariates: cv,
      });
      const inst = [mk("random"), mk("compatibility"), mk("compatibility", true)];
      const t = inst.map(() => []);
      for (let f = 0; f < 24; f++) {
        inst.forEach((x, k) => {
          finish();
          const t0 = performance.now();
          x.render(scene, camera);
          finish();
          if (f >= 4) t[k].push(performance.now() - t0);
        });
      }
      inst.forEach((x) => x.dispose());
      const med = (v) => v.slice().sort((x, y) => x - y)[v.length >> 1];
      return { ratio: med(t[1].map((v, i) => v / t[0][i])), cvRatio: med(t[2].map((v, i) => v / t[1][i])), random: med(t[0]), r2: med(t[1]), r3: med(t[2]) };
    })();

    // Camera orbit: temporal reuse with reprojection vs. a negative control that ignores motion (reuses the same
    // pixel); R3 under motion, where the temporal control-variate difference term is non-zero.
    const motion = (f) => f * 0.035;
    const movingRefs = new Map();
    const moveRis = runDI("moving RIS", { temporal: false, spatialPasses: 0 }, { motion, refs: movingRefs, measureFrom: 18 });
    const moveTemporal = runDI("moving temporal reuse", { spatialPasses: 0 }, { motion, refs: movingRefs, measureFrom: 18 });
    const moveNoReproj = runDI("moving temporal, no reprojection", { spatialPasses: 0, reprojection: false }, { motion, refs: movingRefs, measureFrom: 18 });
    const moveR2 = runDI("moving ReSTIR + R2", { neighborSelection: "compatibility" }, { motion, refs: movingRefs, measureFrom: 18 });
    const moveR3 = runDI("moving ReSTIR + R2 + R3", { neighborSelection: "compatibility", controlVariates: true }, { motion, refs: movingRefs, measureFrom: 18 });
    placeCamera(0);

    // FlashLights opt-in feed: a full ManyLightBuffer must hand overflowing flashes to the PointLight pool.
    const overflow = (() => {
      const buf = new ManyLightBuffer(4);
      const fl = new FlashLights(scene, 3, []);
      fl.attachManyLights(buf);
      for (let i = 0; i < 6; i++) fl.add(new THREE.Vector3(i, 1, 0), [1 + i, 1, 1], 3, 2, 10);
      fl.update(0.1);
      buf.commit();
      const r = { inBuffer: buf.lightCount, overflow: fl.overflow, pointLit: fl.lights.filter((l) => l.intensity > 0).length };
      fl.list.splice(0, 2); // two flashes end early (released slots are reused by the overflow on the next update)
      for (const x of [0, 1]) buf.release(x);
      fl.update(0.1);
      r.overflowAfterRelease = fl.overflow;
      for (const l of fl.lights) { scene.remove(l); l.dispose(); }
      buf.dispose();
      return r;
    })();

    // ---- ReSTIR GI (one bounce) ----
    lights.setFromArray(makeLights(false));
    const di = new ReSTIRDirectLighting(renderer, { tracer, lights, width: W, height: H, outputType: THREE.FloatType, rng: seeded(7), spatialRadius: 10 });
    di.render(scene, camera);
    const giRun = (opts, seed, frames = 30, measureFrom = 6) => {
      const gi = new ReSTIRGI(renderer, { tracer, direct: di, outputType: THREE.FloatType, rng: seeded(seed), spatialRadius: 10, spatialNeighbors: 2, ...opts });
      const imgs = [];
      let time = 0;
      for (let f = 0; f < frames; f++) {
        di.render(scene, camera);
        finish();
        const t0 = performance.now();
        gi.render();
        finish();
        if (f >= 2) time += performance.now() - t0;
        if (f >= measureFrom) imgs.push(readTarget(gi.output));
      }
      gi.dispose();
      return { imgs, ms: time / (frames - 2) };
    };
    // Path-traced one-bounce reference: 512 accumulated frames of the independent (no-reuse) estimator.
    const giRef = new Float32Array(N * 4);
    const REF_FRAMES = 512;
    {
      const refGi = new ReSTIRGI(renderer, { tracer, direct: di, outputType: THREE.FloatType, rng: seeded(999), temporal: false, spatialPasses: 0 });
      for (let f = 0; f < REF_FRAMES; f++) {
        refGi.render();
        const img = readTarget(refGi.output);
        for (let i = 0; i < img.length; i++) giRef[i] += img[i] / REF_FRAMES;
      }
      refGi.dispose();
    }
    let refLum = 0;
    for (let p = 0; p < N; p++) refLum += lumOf(giRef, p * 4);
    const giStats = (label, opts) => seeds.slice(0, 2).map((seed) => {
      const { imgs, ms } = giRun(opts, seed);
      let lumSum = 0;
      for (const img of imgs) for (let p = 0; p < N; p++) lumSum += lumOf(img, p * 4);
      const per = imgs.map((img) => metrics(img, giRef));
      return { label, seed, relMSE: mean(per, "relMSE"), smape: mean(per, "smape"), meanBias: lumSum / imgs.length / refLum - 1, ms };
    });
    const gi = {
      noReuse: giStats("no reuse", { temporal: false, spatialPasses: 0 }),
      reuse: giStats("ReSTIR GI", { neighborSelection: "random" }),
      reuseR2: giStats("ReSTIR GI + R2", { neighborSelection: "compatibility" }),
    };
    di.dispose();

    return {
      lights: lights.lightCount,
      ris, ris64, topN, r2Seeds, r3, monoR2, monoR3, cost, moveRis, moveTemporal, moveNoReproj, moveR2, moveR3, overflow, gi,
    };
  }, SIZE);
  ctx.assertNoErrors("restir");
  return out;
}, { width: SIZE, height: SIZE, timeoutMs: 600000 });

const R = result;
const avg = (rows, a, k) => rows.reduce((s, r) => s + r[a][k], 0) / rows.length;
const fmt = (r) => `${r.label}: SMAPE ${r.smape.toFixed(2)} (hard ${r.hardSmape.toFixed(2)}), relMSE ${r.relMSE.toFixed(3)}, chroma ${r.chroma.toFixed(3)}` +
  (r.tcov != null ? `, tcov ${r.tcov.toFixed(4)}` : "") + `, ${r.ms.toFixed(1)} ms`;
for (const r of [R.topN, R.ris, R.ris64, R.r3, R.monoR2, R.monoR3, R.moveRis, R.moveTemporal, R.moveNoReproj, R.moveR2, R.moveR3]) console.log(`  ${fmt(r)}`);
for (const row of R.r2Seeds) for (const k of ["rnd", "r2", "spRnd", "spR2"]) console.log(`  seed ${row.seed} ${fmt(row[k])}`);
for (const rows of Object.values(R.gi)) for (const g of rows) console.log(`  GI ${g.label} seed ${g.seed}: SMAPE ${g.smape.toFixed(2)}, relMSE ${g.relMSE.toFixed(3)}, mean bias ${(100 * g.meanBias).toFixed(2)}%, ${g.ms.toFixed(1)} ms`);

// B2 ReSTIR DI: far below plain RIS at equal candidate count, and below RIS with 16x the candidates and top-N lights.
const restir = R.r2Seeds[0].rnd;
assert.ok(restir.smape < 0.5 * R.ris.smape && restir.relMSE < 0.75 * R.ris.relMSE, `ReSTIR ${restir.smape}/${restir.relMSE} vs RIS ${R.ris.smape}/${R.ris.relMSE}`);
assert.ok(restir.smape < 0.75 * R.ris64.smape, `ReSTIR SMAPE ${restir.smape} vs RIS-64 ${R.ris64.smape}`);
assert.ok(restir.smape < 0.5 * R.topN.smape, `ReSTIR SMAPE ${restir.smape} vs top-N ${R.topN.smape}`);
console.log(`PASS ReSTIR DI (${R.lights} lights, 4 candidates/px): SMAPE ${restir.smape.toFixed(1)} vs RIS ${R.ris.smape.toFixed(1)} ` +
  `(RIS with 64 candidates ${R.ris64.smape.toFixed(1)}, ${R.ris64.ms.toFixed(0)} vs ${restir.ms.toFixed(0)} ms), top-8 PointLights ${R.topN.smape.toFixed(1)} ` +
  `(bias ${(100 * R.topN.bias).toFixed(0)}%); shadow rays/px 1 (RIS) vs 9 (ReSTIR)`);

// R2. Full ReSTIR (temporal + spatial): lower global SMAPE and temporal covariance than random neighbors on every
// seed. Hard pixels (10% with fewest Eq. 7-compatible neighbors) do NOT improve here — temporal reuse already
// carries them — so only "no worse than +10%" is asserted. Spatial-only reuse shows the paper's hard-pixel gain.
const rows = R.r2Seeds;
for (const r of rows) {
  assert.ok(r.r2.smape < r.rnd.smape, `seed ${r.seed}: R2 SMAPE ${r.r2.smape} vs random ${r.rnd.smape}`);
  assert.ok(r.spR2.hardSmape < 0.9 * r.spRnd.hardSmape && r.spR2.smape < 0.95 * r.spRnd.smape, `seed ${r.seed}: spatial-only R2 ${r.spR2.smape}/${r.spR2.hardSmape} vs ${r.spRnd.smape}/${r.spRnd.hardSmape}`);
}
assert.ok(avg(rows, "r2", "tcov") < avg(rows, "rnd", "tcov"), `R2 temporal covariance ${avg(rows, "r2", "tcov")} vs ${avg(rows, "rnd", "tcov")}`);
assert.ok(avg(rows, "r2", "hardSmape") < 1.1 * avg(rows, "rnd", "hardSmape"), `R2 hard-pixel SMAPE ${avg(rows, "r2", "hardSmape")} vs ${avg(rows, "rnd", "hardSmape")}`);
assert.ok(R.cost.ratio < 1.6, `R2 cost ${JSON.stringify(R.cost)}`);
const pct = (a, b) => `${(100 * (1 - a / b)).toFixed(0)}%`;
console.log(`PASS R2 compatibility-guided neighbors (3 seeds): ReSTIR SMAPE ${avg(rows, "rnd", "smape").toFixed(2)} -> ${avg(rows, "r2", "smape").toFixed(2)} (-${pct(avg(rows, "r2", "smape"), avg(rows, "rnd", "smape"))}), ` +
  `lag-3 temporal covariance ${avg(rows, "rnd", "tcov").toFixed(4)} -> ${avg(rows, "r2", "tcov").toFixed(4)}; hard pixels ${avg(rows, "rnd", "hardSmape").toFixed(1)} -> ${avg(rows, "r2", "hardSmape").toFixed(1)} ` +
  `(~unchanged with temporal reuse: asserted only <= +10%); spatial-only hard pixels ${avg(rows, "spRnd", "hardSmape").toFixed(1)} -> ${avg(rows, "spR2", "hardSmape").toFixed(1)}; ` +
  `frame cost x${R.cost.ratio.toFixed(2)} in SwiftShader (CPU; not comparable to the paper's +2-5% GPU figure)`);

// R3: control variates remove chromatic noise from multi-colored lights (static and moving camera); no effect to
// find with white lights.
const r2s = rows[0].r2;
const chromaGain = R.r3.chroma / r2s.chroma, monoGain = R.monoR3.chroma / R.monoR2.chroma, moveGain = R.moveR3.chroma / R.moveR2.chroma;
assert.ok(chromaGain < 0.65 && R.r3.relMSE < 0.6 * r2s.relMSE, `R3 static ${R.r3.chroma}/${R.r3.relMSE} vs ${r2s.chroma}/${r2s.relMSE}`);
assert.ok(moveGain < 0.8 && R.moveR3.relMSE < R.moveR2.relMSE && Math.abs(R.moveR3.bias) < 0.05, `R3 moving ${JSON.stringify(R.moveR3)} vs ${JSON.stringify(R.moveR2)}`);
assert.ok(monoGain > 0.85 && R.monoR2.chroma < 0.1 * r2s.chroma, `white-light control: chroma ${R.monoR2.chroma} -> ${R.monoR3.chroma}`);
console.log(`PASS R3 ReSTCV: chroma error static ${r2s.chroma.toFixed(3)} -> ${R.r3.chroma.toFixed(3)} (x${chromaGain.toFixed(2)}), relMSE ${r2s.relMSE.toFixed(3)} -> ${R.r3.relMSE.toFixed(3)}; ` +
  `moving camera ${R.moveR2.chroma.toFixed(3)} -> ${R.moveR3.chroma.toFixed(3)} (x${moveGain.toFixed(2)}, relMSE ${R.moveR2.relMSE.toFixed(3)} -> ${R.moveR3.relMSE.toFixed(3)}, bias ${(100 * R.moveR3.bias).toFixed(1)}%); ` +
  `white-light control x${monoGain.toFixed(2)}; frame cost x${R.cost.cvRatio.toFixed(2)} vs R2 (no extra rays)`);

// Temporal reuse under camera motion: reprojected history helps; ignoring motion (negative control) does not.
assert.ok(R.moveTemporal.smape < 0.7 * R.moveRis.smape, `moving temporal SMAPE ${R.moveTemporal.smape} vs RIS ${R.moveRis.smape}`);
assert.ok(R.moveNoReproj.smape > 1.2 * R.moveTemporal.smape, `no-reprojection control ${R.moveNoReproj.smape} vs ${R.moveTemporal.smape}`);
assert.ok(Math.abs(R.moveTemporal.bias) < 0.05, `moving temporal mean bias ${R.moveTemporal.bias}`);
console.log(`PASS temporal reuse under orbiting camera: SMAPE RIS ${R.moveRis.smape.toFixed(1)}, reprojected ${R.moveTemporal.smape.toFixed(1)} ` +
  `(bias ${(100 * R.moveTemporal.bias).toFixed(1)}%), same-pixel control ${R.moveNoReproj.smape.toFixed(1)}`);

// FlashLights overflow: 6 flashes, 4 buffer slots, 3 PointLights -> 2 flashes fall back to PointLights; freed slots
// are re-acquired.
const O = R.overflow;
assert.deepEqual([O.inBuffer, O.overflow, O.pointLit, O.overflowAfterRelease], [4, 2, 2, 0], JSON.stringify(O));
console.log(`PASS FlashLights many-light feed: ${O.inBuffer} buffered, ${O.overflow} overflow lit by PointLights, ${O.overflowAfterRelease} after slots freed`);

// B3 ReSTIR GI: much lower error than no reuse against the path-traced one-bounce reference; mean bias bounded.
const G = R.gi, gAvg = (a, k) => a.reduce((s, g) => s + g[k], 0) / a.length;
assert.ok(gAvg(G.reuse, "relMSE") < 0.25 * gAvg(G.noReuse, "relMSE") && gAvg(G.reuse, "smape") < 0.5 * gAvg(G.noReuse, "smape"), `GI reuse vs no reuse ${JSON.stringify(G)}`);
// Reused frames are correlated, so a 24-frame mean carries ~±2% noise per seed (independent no-reuse frames: ~0.3%);
// bound each seed at 4% and the seed average at 2%.
for (const g of [...G.noReuse, ...G.reuse, ...G.reuseR2]) assert.ok(Math.abs(g.meanBias) < 0.04, `${g.label} seed ${g.seed} mean bias ${g.meanBias}`);
for (const a of [G.reuse, G.reuseR2]) assert.ok(Math.abs(gAvg(a, "meanBias")) < 0.02, `${a[0].label} seed-average bias ${gAvg(a, "meanBias")}`);
const biasStr = (a) => a.map((g) => `${(100 * g.meanBias).toFixed(1)}%`).join("/");
console.log(`PASS ReSTIR GI one bounce (2 seeds): relMSE ${gAvg(G.noReuse, "relMSE").toFixed(3)} -> ${gAvg(G.reuse, "relMSE").toFixed(3)}, SMAPE ${gAvg(G.noReuse, "smape").toFixed(1)} -> ${gAvg(G.reuse, "smape").toFixed(1)} ` +
  `(R2 ${gAvg(G.reuseR2, "smape").toFixed(1)}); mean bias vs 512-frame reference (no-reuse row = measurement noise floor): no reuse ${biasStr(G.noReuse)}, ReSTIR GI ${biasStr(G.reuse)}, +R2 ${biasStr(G.reuseR2)}`);
