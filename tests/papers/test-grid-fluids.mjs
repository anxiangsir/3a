// Grid fluids (TODO BF1/BF4/F1): ST-FLIP (Braun et al. 2026) vs FLIP (Zhu & Bridson 2005) at very large time steps on a
// 3D dam break, and the WebGL2 stable-fluids smoke solver (Stam 1999, Fedkiw et al. 2001) against a CPU reference.
//
// CPU part: the dam break is z-invariant, so the RMS variation of the liquid column depth along z is pure particle-
// sampling noise / temporal aliasing ("surface aliasing" metric). Volume = Σ min(ψ, 1) of a trilinear particle
// occupancy field (detects compression and holes). Error = L1 distance of the occupancy field to a CFL = 1 FLIP
// reference; a second CFL = 1 seed gives the chaotic noise floor the metric has to discriminate from.
import assert from "node:assert/strict";
import { FlipFluid } from "../../packages/action-3d/FlipFluid.js";
import { createSeededRng } from "../../packages/action-3d/InstancedScatter.js";
import { withHarnessPage } from "./browser.mjs";

const NX = 48, NY = 24, NZ = 24, DX = 1 / NX;
const G = 9.81, H = 0.3, W = 0.35;
const UMAX = Math.sqrt(2 * G * H) * 1.2; // dam-break front speed estimate used to define the CFL number
const SNAPSHOTS = [0.6, 1.0];

function makeFluid(method, seed, opts = {}) {
  const f = new FlipFluid({ nx: NX, ny: NY, nz: NZ, dx: DX, method, rng: createSeededRng(seed), ...opts });
  f.addParticleBox([0, 0, 0], [W, H, 1]);
  return f;
}

function occupancy(f) {
  const pos = f.getRenderPositions();
  const { nx, ny, nz, dx } = f;
  const psi = new Float32Array(nx * ny * nz);
  for (let p = 0; p < f.count; p++) {
    const gx = pos[p * 3] / dx - 0.5, gy = pos[p * 3 + 1] / dx - 0.5, gz = pos[p * 3 + 2] / dx - 0.5;
    const i0 = Math.floor(gx), j0 = Math.floor(gy), k0 = Math.floor(gz);
    const fx = gx - i0, fy = gy - j0, fz = gz - k0;
    for (let dk = 0; dk < 2; dk++) {
      for (let dj = 0; dj < 2; dj++) {
        for (let di = 0; di < 2; di++) {
          const i = i0 + di, j = j0 + dj, k = k0 + dk;
          if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
          psi[i + nx * (j + ny * k)] += ((di ? fx : 1 - fx) * (dj ? fy : 1 - fy) * (dk ? fz : 1 - fz)) / f.ppc;
        }
      }
    }
  }
  return psi;
}

function metrics(f) {
  const psi = occupancy(f);
  const { nx, ny, nz } = f;
  let vol = 0;
  for (let c = 0; c < psi.length; c++) vol += Math.min(psi[c], 1);
  const h = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) {
    for (let i = 0; i < nx; i++) {
      let s = 0;
      for (let j = 0; j < ny; j++) s += Math.min(psi[i + nx * (j + ny * k)], 1);
      h[i + nx * k] = s;
    }
  }
  // Surface aliasing: RMS deviation of the column depth from its z-mean (the exact solution is z-invariant).
  let zr = 0;
  for (let i = 0; i < nx; i++) {
    let m = 0;
    for (let k = 0; k < nz; k++) m += h[i + nx * k];
    m /= nz;
    for (let k = 0; k < nz; k++) zr += (h[i + nx * k] - m) ** 2;
  }
  zr = Math.sqrt(zr / (nx * nz));
  let iso = 0;
  const liq = (i, j, k) => (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && psi[i + nx * (j + ny * k)] >= 0.5 ? 1 : 0);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (!liq(i, j, k)) continue;
        const nb = liq(i - 1, j, k) + liq(i + 1, j, k) + liq(i, j - 1, k) + liq(i, j + 1, k) + liq(i, j, k - 1) + liq(i, j, k + 1);
        if (nb <= 1) iso++;
      }
    }
  }
  let ke = 0;
  for (let p = 0; p < f.count; p++) ke += f.velocities[p * 3] ** 2 + f.velocities[p * 3 + 1] ** 2 + f.velocities[p * 3 + 2] ** 2;
  return { vol, zr, iso, ke: ke / f.count, psi, h };
}

function psiL1(a, b) {
  let s = 0, t = 0;
  for (let c = 0; c < a.psi.length; c++) {
    s += Math.abs(Math.min(a.psi[c], 1) - Math.min(b.psi[c], 1));
    t += Math.min(b.psi[c], 1);
  }
  return s / t;
}

function run(label, method, cfl, seed, opts) {
  const f = makeFluid(method, seed, opts);
  const dt = (cfl * DX) / UMAX;
  const snaps = [];
  let step = 0;
  const t0 = performance.now();
  let pcg = 0;
  for (const T of SNAPSHOTS) {
    const n = Math.round(T / dt);
    while (step < n) {
      f.step(dt);
      pcg += f.stats.pcgIterations;
      step++;
    }
    snaps.push(metrics(f));
  }
  const ms = performance.now() - t0;
  for (let i = 0; i < f.count * 3; i++) assert.ok(Number.isFinite(f.positions[i]) && Number.isFinite(f.velocities[i]), `${label}: non-finite particle state`);
  return { label, f, snaps, ms, steps: step, msPerStep: ms / step, pcgPerStep: pcg / step };
}

const SEEDS = [7, 11];
const V0 = metrics(makeFluid("flip", SEEDS[0])).vol;
// CFL = 1 FLIP references, one per seed; their mutual distance is the chaotic noise floor of the error metric.
const refs = SEEDS.map((s) => run(`FLIP CFL1 seed${s}`, "flip", 1, s));
const st1 = run("ST-FLIP CFL1", "stflip", 1, SEEDS[0]);
// Large-step runs for every seed (each compared with the reference of its own seed) and averaged.
// "PF-FLIP" = ST-FLIP's spatial part only (poly6 P2G + accumulator phase-field PPE, Braun et al. 2025) without temporal
// jitter / temporal kernel: it isolates the paper's spatiotemporal contribution from the surface model.
const large = {};
for (const [key, label, method, cfl, opts] of [
  ["flip4", "FLIP CFL4", "flip", 4],
  ["pf4", "PF-FLIP CFL4", "stflip", 4, { temporal: "none" }],
  ["st4", "ST-FLIP CFL4", "stflip", 4],
  ["flip8", "FLIP CFL8", "flip", 8],
  ["pf8", "PF-FLIP CFL8", "stflip", 8, { temporal: "none" }],
  ["st8", "ST-FLIP CFL8", "stflip", 8],
  ["naive8", "naive jitter CFL8", "naive", 8],
]) {
  large[key] = SEEDS.map((s, i) => ({ ...run(`${label} seed${s}`, method, cfl, s, opts), ref: refs[i] }));
}

const last = SNAPSHOTS.length - 1;
const report = (r) =>
  r.snaps
    .map((m, i) => `t=${SNAPSHOTS[i]}: err ${psiL1(m, (r.ref ?? refs[0]).snaps[i]).toFixed(3)} vol ${(m.vol / V0).toFixed(3)} alias ${m.zr.toFixed(3)} iso ${m.iso} ke ${m.ke.toFixed(2)}`)
    .join(" | ");
for (const r of [...refs, st1, ...Object.values(large).flat()]) {
  console.log(`  ${r.label.padEnd(24)} ${String(r.steps).padStart(3)} steps ${r.msPerStep.toFixed(1).padStart(5)} ms/step pcg ${r.pcgPerStep.toFixed(0).padStart(2)}  ${report(r)}`);
}

const avg = (arr, fn) => arr.reduce((s, r) => s + fn(r), 0) / arr.length;
const err = (runs) => avg(runs, (r) => psiL1(r.snaps[last], r.ref.snaps[last]));
const drift = (runs) => avg(runs, (r) => Math.abs(1 - r.snaps[last].vol / V0));
const alias = (runs) => avg(runs, (r) => r.snaps[last].zr);
const msStep = (runs) => avg(runs, (r) => r.msPerStep);
const noise = psiL1(refs[1].snaps[last], refs[0].snaps[last]);
const errFlip8 = err(large.flip8), errSt8 = err(large.st8), errNaive8 = err(large.naive8), errFlip4 = err(large.flip4), errSt4 = err(large.st4);
const errPf8 = err(large.pf8), errPf4 = err(large.pf4);
const errSt1 = psiL1(st1.snaps[last], refs[0].snaps[last]);
const aliasFlip8 = alias(large.flip8), aliasSt8 = alias(large.st8), aliasFlip4 = alias(large.flip4), aliasSt4 = alias(large.st4);
const aliasPf8 = alias(large.pf8), aliasPf4 = alias(large.pf4);
const driftFlip8 = drift(large.flip8), driftSt8 = drift(large.st8), driftFlip4 = drift(large.flip4), driftSt4 = drift(large.st4);
const driftPf8 = drift(large.pf8), driftPf4 = drift(large.pf4);
console.log(
  `  means: CFL8 err FLIP ${errFlip8.toFixed(3)} PF ${errPf8.toFixed(3)} ST ${errSt8.toFixed(3)} naive ${errNaive8.toFixed(3)} | drift FLIP ${driftFlip8.toFixed(3)} PF ${driftPf8.toFixed(3)} ST ${driftSt8.toFixed(3)} | alias FLIP ${aliasFlip8.toFixed(3)} PF ${aliasPf8.toFixed(3)} ST ${aliasSt8.toFixed(3)}`,
);
console.log(
  `  means: CFL4 err FLIP ${errFlip4.toFixed(3)} PF ${errPf4.toFixed(3)} ST ${errSt4.toFixed(3)} | drift FLIP ${driftFlip4.toFixed(3)} PF ${driftPf4.toFixed(3)} ST ${driftSt4.toFixed(3)} | alias FLIP ${aliasFlip4.toFixed(3)} PF ${aliasPf4.toFixed(3)} ST ${aliasSt4.toFixed(3)}`,
);

// Metric discriminates: the CFL-8 FLIP error is far above the chaotic seed-to-seed noise floor.
assert.ok(errFlip8 > 2.5 * noise, `FLIP CFL8 error ${errFlip8} should exceed 2.5× seed noise ${noise}`);
// ST-FLIP vs FLIP at equal step count (CFL 8 and CFL 4): error to the reference, volume drift and surface aliasing.
assert.ok(errSt8 < 0.8 * errFlip8, `ST-FLIP CFL8 error ${errSt8} vs FLIP ${errFlip8}`);
assert.ok(errSt4 < 0.95 * errFlip4, `ST-FLIP CFL4 error ${errSt4} vs FLIP ${errFlip4}`);
assert.ok(driftSt8 < 0.8 * driftFlip8, `ST-FLIP CFL8 volume drift ${driftSt8} vs FLIP ${driftFlip8}`);
assert.ok(driftSt4 < driftFlip4, `ST-FLIP CFL4 volume drift ${driftSt4} vs FLIP ${driftFlip4}`);
assert.ok(aliasSt8 < 0.85 * aliasFlip8, `ST-FLIP CFL8 aliasing ${aliasSt8} vs FLIP ${aliasFlip8}`);
assert.ok(aliasSt4 < aliasFlip4, `ST-FLIP CFL4 aliasing ${aliasSt4} vs FLIP ${aliasFlip4}`);
// ST-FLIP vs its own spatial part (PF-FLIP) at equal step count: the temporal sampling itself must help.
assert.ok(errSt8 < 0.85 * errPf8, `ST-FLIP CFL8 error ${errSt8} vs PF-FLIP ${errPf8}`);
assert.ok(driftSt8 < 0.85 * driftPf8, `ST-FLIP CFL8 volume drift ${driftSt8} vs PF-FLIP ${driftPf8}`);
assert.ok(aliasSt8 < 0.85 * aliasPf8, `ST-FLIP CFL8 aliasing ${aliasSt8} vs PF-FLIP ${aliasPf8}`);
// Negative control (paper §4.7): naive per-particle time jitter without residual carry-over / temporal kernel does
// not deliver the ST-FLIP gain.
assert.ok(errNaive8 > 1.2 * errSt8, `naive jitter error ${errNaive8} should exceed 1.2× ST-FLIP ${errSt8}`);
// Sanity at small steps: ST-FLIP is statistically indistinguishable from FLIP (within the seed noise floor).
assert.ok(errSt1 < 1.6 * noise, `ST-FLIP CFL1 error ${errSt1} vs seed noise ${noise}`);
assert.ok(Math.abs(st1.snaps[last].vol - refs[0].snaps[last].vol) / V0 < 0.02, "ST-FLIP CFL1 volume differs from FLIP");
assert.ok(st1.snaps[last].zr < 1.3 * refs[0].snaps[last].zr, "ST-FLIP CFL1 aliasing differs from FLIP");
// Cost: no surface reconstruction, so the ST-FLIP step is not slower than FLIP's.
assert.ok(msStep(large.st8) < 1.25 * msStep(large.flip8), `ST-FLIP step ${msStep(large.st8)} ms vs FLIP ${msStep(large.flip8)} ms`);

console.log(
  `PASS st-flip (${SEEDS.length}-seed mean, t=${SNAPSHOTS[last]} s): CFL8 err ${errSt8.toFixed(3)} vs FLIP ${errFlip8.toFixed(3)} / PF-FLIP ${errPf8.toFixed(3)} (naive ${errNaive8.toFixed(3)}, seed noise ${noise.toFixed(3)}), ` +
    `volume drift ${driftSt8.toFixed(3)} vs ${driftFlip8.toFixed(3)} / ${driftPf8.toFixed(3)}, aliasing ${aliasSt8.toFixed(3)} vs ${aliasFlip8.toFixed(3)} / ${aliasPf8.toFixed(3)}; ` +
    `CFL4 err ${errSt4.toFixed(3)} vs ${errFlip4.toFixed(3)} / ${errPf4.toFixed(3)}, drift ${driftSt4.toFixed(3)} vs ${driftFlip4.toFixed(3)} / ${driftPf4.toFixed(3)}, aliasing ${aliasSt4.toFixed(3)} vs ${aliasFlip4.toFixed(3)} / ${aliasPf4.toFixed(3)}; ` +
    `CFL1 err ${errSt1.toFixed(3)}; ${msStep(large.st8).toFixed(1)} vs ${msStep(large.flip8).toFixed(1)} ms/step`,
);

// Two-phase mode runs stably (liquid column collapses, air is displaced, no NaN); every seeded particle is kept.
{
  const NXT = 24, NYT = 24, NZT = 12;
  const expected = NXT * NYT * NZT * 8; // liquid box + two air boxes tile the whole domain at 8 ppc
  // Box faces lie on the half-cell sampling strata (multiples of 1/48), so the three boxes partition the samples exactly.
  const f = new FlipFluid({ nx: NXT, ny: NYT, nz: NZT, dx: 1 / 24, method: "stflip", densityRatio: 0.001, maxParticles: expected, rng: createSeededRng(3) });
  f.addParticleBox([0, 0, 0], [0.375, 0.625, 1]);
  const nLiquid = f.count;
  assert.equal(nLiquid, 9 * 15 * NZT * 8, "liquid box seeding count");
  f.addParticleBox([0.375, 0, 0], [1, 1, 1], { phase: "air" });
  f.addParticleBox([0, 0.625, 0], [0.375, 1, 1], { phase: "air" });
  assert.equal(f.count, expected, `two-phase seeding: ${f.count} particles, expected ${expected}`);
  assert.equal(f.stats.droppedParticles, 0, "two-phase seeding dropped particles");
  for (let s = 0; s < 30; s++) f.step(0.02);
  let cx = 0, n = 0, bad = 0;
  for (let p = 0; p < f.count; p++) {
    if (!Number.isFinite(f.positions[p * 3]) || !Number.isFinite(f.velocities[p * 3 + 1])) bad++;
    if (!f.phases[p]) { cx += f.positions[p * 3]; n++; }
  }
  cx /= n;
  assert.equal(n, nLiquid, "liquid particle count changed");
  assert.equal(bad, 0, "two-phase produced non-finite state");
  assert.ok(cx > 0.4, `two-phase liquid did not collapse (centroid x ${cx})`);
  // Truncation is observable: a capped fluid reports what it could not seed (and keeps the chainable return).
  const capped = new FlipFluid({ nx: 8, ny: 8, nz: 8, maxParticles: 100, rng: createSeededRng(1) });
  assert.equal(capped.addParticleBox([0, 0, 0], [1, 1, 1]), capped);
  assert.equal(capped.count, 100);
  assert.equal(capped.stats.droppedParticles, 8 * 8 * 8 * 8 - 100);
  console.log(
    `PASS two-phase: ${f.count}/${expected} particles seeded (${nLiquid} liquid, ρg/ρl = 1e-3), liquid centroid x 0.188 → ${cx.toFixed(3)} after 0.6 s, pcg ${f.stats.pcgIterations} it; capped seeding reports ${capped.stats.droppedParticles} dropped`,
  );
}

// ------------------------------------------------------------------------------------------------------------------
// GPU smoke: projection vs CPU reference, divergence removal, dye mass bounds, vorticity confinement, ms/step.
const SIZE = 96;
const gpu = await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async (SIZE) => {
    const THREE = await import("three");
    const { GpuSmoke2D, cpuProjectReference, macDivergence } = await import("/packages/action-3d/GpuSmoke2D.js");
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c") });
    renderer.setSize(SIZE, SIZE, false);
    const make = (vorticity) => {
      const s = new GpuSmoke2D(renderer, { width: SIZE, height: SIZE, pressureIterations: 40, vorticity, openTop: true });
      s.addEmitter({ x: SIZE * 0.5, y: 6, radius: 5, density: 6, temperature: 5, vx: 0, vy: 0 });
      s.addEmitter({ x: SIZE * 0.3, y: 10, radius: 3, density: 2, temperature: 1, vx: 20, vy: 0 });
      s.setObstacleCircle(SIZE * 0.55, SIZE * 0.45, 7).updateObstacles();
      return s;
    };
    const smoke = make(0.3);
    const dt = 1 / 60;
    for (let i = 0; i < 40; i++) smoke.step(dt);
    const mask = smoke.obstacleMask;
    // One projection against the CPU reference (same warm-start pressure, same iteration count).
    smoke.advect(dt);
    smoke.applyForces(dt);
    const uStar = smoke.readVelocity();
    const p0 = smoke.readPressure();
    const divBefore = macDivergence(uStar, mask, SIZE, SIZE, true);
    smoke.project(40);
    const uGpu = smoke.readVelocity();
    const pGpu = smoke.readPressure();
    const cpu = cpuProjectReference(uStar, mask, SIZE, SIZE, { openTop: true, iterations: 40, p0 });
    let maxU = 0, maxDiffU = 0, maxP = 0, maxDiffP = 0;
    for (let c = 0; c < SIZE * SIZE; c++) {
      maxU = Math.max(maxU, Math.abs(uStar[c * 4]), Math.abs(uStar[c * 4 + 1]));
      maxDiffU = Math.max(maxDiffU, Math.abs(uGpu[c * 4] - cpu.velocity[c * 4]), Math.abs(uGpu[c * 4 + 1] - cpu.velocity[c * 4 + 1]));
      maxP = Math.max(maxP, Math.abs(cpu.pressure[c]));
      maxDiffP = Math.max(maxDiffP, Math.abs(pGpu[c * 4] - cpu.pressure[c]));
    }
    const divAfter = macDivergence(uGpu, mask, SIZE, SIZE, true);
    // Negative control: a 2-iteration projection of the same u★ leaves far more divergence.
    const cpu2 = cpuProjectReference(uStar, mask, SIZE, SIZE, { openTop: true, iterations: 2, p0: null });
    const divAfter2 = macDivergence(cpu2.velocity, mask, SIZE, SIZE, true);
    // Dye mass: bounded by the integrated emission, non-negative, and non-increasing once emitters stop.
    const sc = smoke.readScalars();
    let mass = 0, maxD = 0, neg = 0;
    for (let c = 0; c < SIZE * SIZE; c++) {
      const d = sc[c * 4];
      mass += d;
      if (d > maxD) maxD = d;
      if (d < 0) neg++;
    }
    const emitted = smoke.emitters.reduce((s, e) => s + e.density * Math.PI * e.radius * e.radius, 0) * dt * 41;
    for (const e of smoke.emitters) e.enabled = false;
    smoke.step(dt);
    for (let i = 0; i < 20; i++) smoke.step(dt);
    const sc2 = smoke.readScalars();
    let mass2 = 0;
    for (let c = 0; c < SIZE * SIZE; c++) mass2 += sc2[c * 4];
    // Vorticity confinement (Fedkiw et al. 2001): enstrophy after equal steps with ε = 0.3 vs ε = 0.
    const enstrophy = (s) => {
      const v = s.readVelocity();
      const U = (i, j) => (i < 0 || j < 0 || i >= SIZE || j >= SIZE ? 0 : v[(i + SIZE * j) * 4]);
      const V = (i, j) => (i < 0 || j < 0 || i >= SIZE || j >= SIZE ? 0 : v[(i + SIZE * j) * 4 + 1]);
      let e = 0;
      for (let j = 0; j < SIZE - 1; j++) for (let i = 0; i < SIZE - 1; i++) {
        const w = V(i + 1, j) - V(i, j) - (U(i, j + 1) - U(i, j));
        e += 0.5 * w * w;
      }
      return e;
    };
    const conf = make(0.6), noConf = make(0);
    for (let i = 0; i < 60; i++) { conf.step(dt); noConf.step(dt); }
    const ensConf = enstrophy(conf), ensNo = enstrophy(noConf);
    // ms/step (SwiftShader, CPU rasterizer); a 1×1 readback forces completion of the queued passes.
    const sync = new Float32Array(4);
    const syncRead = () => renderer.readRenderTargetPixels(conf.pressure[0], 0, 0, 1, 1, sync);
    syncRead();
    const tr = performance.now();
    syncRead();
    const readMs = performance.now() - tr;
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) conf.step(dt);
    syncRead();
    const msPerStep = (performance.now() - t0 - readMs) / 20;
    // Shaded output is a usable billboard texture: non-empty alpha.
    const px = new Uint8Array(SIZE * SIZE * 4);
    renderer.readRenderTargetPixels(conf.display, 0, 0, SIZE, SIZE, px);
    let alphaSum = 0;
    for (let c = 0; c < SIZE * SIZE; c++) alphaSum += px[c * 4 + 3];
    smoke.dispose(); conf.dispose(); noConf.dispose();
    return { maxU, maxDiffU, maxP, maxDiffP, divBefore, divAfter, divAfter2, mass, mass2, maxD, neg, emitted, ensConf, ensNo, msPerStep, alphaMean: alphaSum / (SIZE * SIZE * 255) };
  }, SIZE);
  ctx.assertNoErrors("gpu smoke");
  return out;
});

assert.ok(gpu.maxU > 0.5, `smoke did not develop flow (max |u| ${gpu.maxU})`);
assert.ok(gpu.maxDiffU < 2e-4 * gpu.maxU, `GPU projection velocity differs from CPU reference: ${gpu.maxDiffU} (max |u| ${gpu.maxU})`);
assert.ok(gpu.maxDiffP < 2e-4 * gpu.maxP, `GPU Jacobi pressure differs from CPU reference: ${gpu.maxDiffP} (max |p| ${gpu.maxP})`);
assert.ok(gpu.divAfter.rms < 0.12 * gpu.divBefore.rms, `post-projection divergence ${gpu.divAfter.rms} vs pre ${gpu.divBefore.rms}`);
assert.ok(gpu.divAfter.rms < 0.4 * gpu.divAfter2.rms, `40 Jacobi sweeps ${gpu.divAfter.rms} should beat 2 sweeps ${gpu.divAfter2.rms}`);
assert.equal(gpu.neg, 0, "negative dye density");
assert.ok(gpu.mass <= gpu.emitted, `dye mass ${gpu.mass} exceeds integrated emission ${gpu.emitted}`);
assert.ok(gpu.mass2 <= gpu.mass * 1.001, `dye mass grew without emission: ${gpu.mass} → ${gpu.mass2}`);
assert.ok(gpu.maxD < 20, `dye density blew up: ${gpu.maxD}`);
assert.ok(gpu.ensConf > 1.1 * gpu.ensNo, `vorticity confinement enstrophy ${gpu.ensConf} vs none ${gpu.ensNo}`);
assert.ok(gpu.alphaMean > 0.01, "shaded smoke texture is blank");
console.log(
  `PASS gpu smoke ${SIZE}²: projection vs CPU max|Δu| ${gpu.maxDiffU.toExponential(2)} (|u|max ${gpu.maxU.toFixed(2)}), max|Δp| ${gpu.maxDiffP.toExponential(2)}; ` +
    `divergence rms ${gpu.divBefore.rms.toExponential(2)} → ${gpu.divAfter.rms.toExponential(2)} (2 sweeps: ${gpu.divAfter2.rms.toExponential(2)}); ` +
    `dye mass ${gpu.mass.toFixed(1)} ≤ emitted ${gpu.emitted.toFixed(1)}, after emitters off ${gpu.mass2.toFixed(1)}, max ${gpu.maxD.toFixed(2)}; ` +
    `enstrophy ε=0.6 ${gpu.ensConf.toFixed(1)} vs ε=0 ${gpu.ensNo.toFixed(1)}; ${gpu.msPerStep.toFixed(1)} ms/step (SwiftShader); billboard alpha ${gpu.alphaMean.toFixed(3)}`,
);
