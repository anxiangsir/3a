// Flow noise + Mixwell brushes (TODO F7 / BF9 / F12).
//   F7  Bærentzen et al. 2025 "Improving Curl Noise" — divergence-free ∇f1 × ∇f2 noise, SDF-bounded flow, reprojection.
//   BF9 Bridson et al. 2007 curl noise (baseline, same SDF via its distance ramp).
//   F12 James & James 2026 "Mixwell" — cusped Mixwell brush, Maxwell drift, RDF composition, periodic composition.
// Measures each paper's claim against its baseline / negative control at equal budget, plus GPU-vs-JS agreement.
import assert from "node:assert/strict";
import { withHarnessPage } from "./browser.mjs";
import { createSeededRng } from "../../packages/action-3d/InstancedScatter.js";
import {
  DivFreeNoiseField,
  BridsonCurlNoiseField,
  fbmNoise3,
  sphereSdf,
  roundedBoxSdf,
  advectPoints,
  computeIsoValues,
} from "../../packages/action-3d/DivFreeNoise.js";
import {
  mixwellBrushMatrix,
  mixwellVelocity,
  rdSegmentRaw,
  rdSegment,
  maxwellDrift1D,
  maxwellDrift1DExact,
  rdNonpareil,
  rdGelGit,
  rdTriWaveComb,
  MixwellStrokeList,
  composePeriodicDriftMaps,
} from "../../packages/action-3d/MixwellBrush.js";

const t0 = performance.now();
const pass = (msg) => console.log(`PASS ${msg}`);
const fmt = (v, d = 3) => (Math.abs(v) < 1e-3 && v !== 0 ? v.toExponential(2) : v.toFixed(d));
const quantile = (arr, q) => {
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

// =================================================================================================================
// F7 vs BF9
// =================================================================================================================

function rmsSpeed(field, t = 0) {
  const v = [0, 0, 0], rng = createSeededRng(5);
  let s = 0;
  for (let i = 0; i < 4000; i++) {
    field.sample(rng() * 8 - 4, rng() * 8 - 4, rng() * 8 - 4, t, v);
    s += v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  }
  return Math.sqrt(s / 4000);
}

/** Compressible control: v = amplitude ∇f / frequency (a pure gradient flow of the same fbm). */
class GradientNoiseField {
  constructor({ frequency = 1, amplitude = 1, octaves = 1, seed = 1 }) {
    Object.assign(this, { frequency, amplitude, octaves, seed });
    this.q = new Float64Array(4);
  }
  sample(x, y, z, _t, out) {
    const f = this.frequency;
    fbmNoise3(x * f, y * f, z * f, this.seed, this.octaves, 2, 0.5, this.q);
    out[0] = this.amplitude * this.q[1];
    out[1] = this.amplitude * this.q[2];
    out[2] = this.amplitude * this.q[3];
    return out;
  }
}

// --- 1. Divergence (central differences, relative to the velocity-gradient scale) ---------------------------------
{
  const sphere = sphereSdf(0.3, -0.2, 0.1, 1.4);
  const cases = [
    ["plain", new DivFreeNoiseField({ frequency: 0.9, octaves: 3, seed: 11 }), null],
    ["bounded", new DivFreeNoiseField({ frequency: 0.9, octaves: 2, seed: 12, bound: sphere, boundWidth: 0.9, flow: [0, 1.2, 0], flowOrigin: sphere.center }), sphere],
    ["anisotropic+flow+time", new DivFreeNoiseField({ frequency: 1.1, octaves: 2, seed: 13, anisotropy: [1, 0.3, 2.2], flow: [0.6, 0.8, 0], timeScale: 0.7 }), null],
  ];
  const control = new GradientNoiseField({ frequency: 0.9, octaves: 3, seed: 11 });
  const measure = (field, bound, t) => {
    const rng = createSeededRng(77), p = [0, 0, 0], m = [0, 0, 0], g = [0, 0, 0], ratios = [];
    const h = 1e-5;
    while (ratios.length < 1200) {
      const x = rng() * 8 - 4, y = rng() * 8 - 4, z = rng() * 8 - 4;
      if (bound && Math.abs(bound.sdf(x, y, z, g)) < 1e-3) continue; // |d| kink of the blend
      let div = 0, gs = 0;
      for (let c = 0; c < 3; c++) {
        const ex = c === 0 ? h : 0, ey = c === 1 ? h : 0, ez = c === 2 ? h : 0;
        field.sample(x + ex, y + ey, z + ez, t, p);
        field.sample(x - ex, y - ey, z - ez, t, m);
        div += (p[c] - m[c]) / (2 * h);
        for (let k = 0; k < 3; k++) gs += ((p[k] - m[k]) / (2 * h)) ** 2;
      }
      ratios.push(Math.abs(div) / Math.sqrt(gs + 1e-30));
    }
    return { max: Math.max(...ratios), median: quantile(ratios, 0.5) };
  };
  for (const [name, field, bound] of cases) {
    const r = measure(field, bound, 1.3);
    assert.ok(r.max < 1e-5, `F7 ${name}: max |div|/|∇v| ${r.max}`);
    pass(`F7 divergence (${name}, 1200 pts): max |∇·v|/‖∇v‖ = ${fmt(r.max)} (median ${fmt(r.median)})`);
  }
  const b = measure(new BridsonCurlNoiseField({ frequency: 0.9, octaves: 3, seed: 11 }), null, 0);
  const c = measure(control, null, 0);
  assert.ok(c.median > 0.1, `∇φ control should be compressible: median ${c.median}`);
  pass(`divergence controls: Bridson curl max ${fmt(b.max)}; compressible ∇φ control median ${fmt(c.median)} (fails the same check)`);
}

// --- 2. Bounded flow: tangency, leakage vs Bridson, streamline precision via reprojection -------------------------
{
  const shapes = [
    ["sphere", sphereSdf(0, 0, 0, 1)],
    ["rounded box", roundedBoxSdf(0, 0, 0, 0.9, 0.9, 0.9, 0.15)],
  ];
  const SEEDS = [3, 4, 5, 6, 7], W = 0.8, g = [0, 0, 0], v = [0, 0, 0];
  // Max |v·∇sdf|/|v| on the surface itself (points Newton-projected onto sdf = 0).
  const surfaceNormalSpeed = (field, bound, seed) => {
    const rng = createSeededRng(9 + seed);
    let worst = 0;
    for (let i = 0; i < 500; i++) {
      let x = rng() * 2 - 1, y = rng() * 2 - 1, z = rng() * 2 - 1;
      for (let it = 0; it < 40; it++) {
        const d = bound.sdf(x, y, z, g);
        x -= d * g[0]; y -= d * g[1]; z -= d * g[2];
      }
      bound.sdf(x, y, z, g);
      field.sample(x, y, z, 0, v);
      worst = Math.max(worst, Math.abs(v[0] * g[0] + v[1] * g[1] + v[2] * g[2]) / (Math.hypot(v[0], v[1], v[2]) + 1e-30));
    }
    return worst;
  };
  // Median |v·∇sdf|/|v| in the boundary band 0 < sdf ≤ 0.1·boundWidth (how fast the flow pushes into the wall).
  const bandNormalSpeed = (field, bound, seed) => {
    const rng = createSeededRng(7 * seed), r = [];
    while (r.length < 2000) {
      const x = rng() * 4 - 2, y = rng() * 4 - 2, z = rng() * 4 - 2, d = bound.sdf(x, y, z, g);
      if (d <= 0 || d > 0.1 * W) continue;
      field.sample(x, y, z, 0, v);
      r.push(Math.abs(v[0] * g[0] + v[1] * g[1] + v[2] * g[2]) / (Math.hypot(v[0], v[1], v[2]) + 1e-30));
    }
    return quantile(r, 0.5);
  };
  // Per-trajectory minimum signed distance over 200 RK2 steps (dt 0.1) of 1000 particles started in a 0.02–0.5 shell.
  const trajectoryMinSdf = (field, bound, seed, reproject) => {
    const N = 1000, pos = new Float64Array(N * 3), rs = createSeededRng(11 + seed);
    for (let i = 0; i < N; i++) {
      let x, y, z, d;
      do { x = rs() * 4 - 2; y = rs() * 4 - 2; z = rs() * 4 - 2; d = bound.sdf(x, y, z, g); } while (d < 0.02 || d > 0.5);
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    }
    const iso = reproject ? computeIsoValues(field, pos, N, 0, new Float64Array(2 * N)) : null;
    const mins = new Float64Array(N).fill(Infinity);
    for (let s = 0; s < 200; s++) {
      advectPoints(field, pos, N, 0, 0.1, { order: 2, reproject, iso });
      for (let i = 0; i < N; i++) mins[i] = Math.min(mins[i], bound.sdf(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], g));
    }
    let min = Infinity, leaks = 0;
    for (const m of mins) { min = Math.min(min, m); if (m < 0) leaks++; }
    return { min, p01: quantile(mins, 0.01), leaks };
  };
  for (const [name, bound] of shapes) {
    const acc = { f7Surf: 0, brSurf: 0, f7Min: Infinity, rawMin: Infinity, brMin: Infinity, f7Leaks: 0, rawLeaks: 0, brLeaks: 0, f7P01: [], brP01: [], f7Band: [], brBand: [] };
    for (const seed of SEEDS) {
      // Equal budget: same noise, same RMS speed, same integrator and step.
      const f7 = new DivFreeNoiseField({ frequency: 0.9, octaves: 2, seed, bound, boundWidth: W });
      const br = new BridsonCurlNoiseField({ frequency: 0.9, octaves: 2, seed, bound, boundWidth: W });
      f7.amplitude /= rmsSpeed(f7);
      br.amplitude /= rmsSpeed(br);
      acc.f7Surf = Math.max(acc.f7Surf, surfaceNormalSpeed(f7, bound, seed));
      acc.brSurf = Math.max(acc.brSurf, surfaceNormalSpeed(br, bound, seed));
      const bf = bandNormalSpeed(f7, bound, seed), bb = bandNormalSpeed(br, bound, seed);
      acc.f7Band.push(bf); acc.brBand.push(bb);
      assert.ok(bf < 0.05 * bb, `${name} seed ${seed}: band normal speed F7 ${bf} vs Bridson ${bb}`);
      const a = trajectoryMinSdf(f7, bound, seed, true), r = trajectoryMinSdf(f7, bound, seed, false), b = trajectoryMinSdf(br, bound, seed, false);
      assert.ok(a.min >= 0, `${name} seed ${seed}: F7 trajectory reached sdf ${a.min}`);
      assert.ok(a.p01 > 2 * b.p01, `${name} seed ${seed}: F7 p01 sdf ${a.p01} vs Bridson ${b.p01}`);
      acc.f7Min = Math.min(acc.f7Min, a.min); acc.rawMin = Math.min(acc.rawMin, r.min); acc.brMin = Math.min(acc.brMin, b.min);
      acc.f7Leaks += a.leaks; acc.rawLeaks += r.leaks; acc.brLeaks += b.leaks;
      acc.f7P01.push(a.p01); acc.brP01.push(b.p01);
    }
    assert.ok(acc.f7Surf < 1e-9, `${name} tangency ${acc.f7Surf}`);
    const range = (xs) => `${fmt(Math.min(...xs))}–${fmt(Math.max(...xs))}`;
    pass(`bounded ${name} (${SEEDS.length} seeds, equal RMS speed, RK2 dt 0.1, 200 steps, 1000 particles/seed): surface max |v·∇sdf|/|v| F7 ${fmt(acc.f7Surf)} (Bridson ${fmt(acc.brSurf)}); band median |v·∇sdf|/|v| F7 ${range(acc.f7Band)} vs Bridson ${range(acc.brBand)}; trajectory min sdf F7+reprojection ${fmt(acc.f7Min)} (p01 ${range(acc.f7P01)}), F7 no reprojection ${fmt(acc.rawMin)}, Bridson ${fmt(acc.brMin)} (p01 ${range(acc.brP01)}); particles entering the obstacle F7 ${acc.f7Leaks}, F7 no reprojection ${acc.rawLeaks}, Bridson ${acc.brLeaks}`);
  }

  // Mean flow is independent of later `amplitude` changes (ramps are recomputed by the setter).
  {
    const U = [0.3, 1.1, -0.4];
    const mutated = new DivFreeNoiseField({ frequency: 0.9, octaves: 2, seed: 8, flow: U, amplitude: 1 });
    mutated.amplitude = 0.25;
    const fresh = new DivFreeNoiseField({ frequency: 0.9, octaves: 2, seed: 8, flow: U, amplitude: 0.25 });
    const rng = createSeededRng(12), a = [0, 0, 0], b = [0, 0, 0];
    let maxDiff = 0;
    const mean = [0, 0, 0], M = 20000;
    for (let i = 0; i < M; i++) {
      const x = rng() * 40 - 20, y = rng() * 40 - 20, z = rng() * 40 - 20;
      mutated.sample(x, y, z, 0, a);
      fresh.sample(x, y, z, 0, b);
      maxDiff = Math.max(maxDiff, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
      for (let c = 0; c < 3; c++) mean[c] += a[c] / M;
    }
    const meanErr = Math.hypot(mean[0] - U[0], mean[1] - U[1], mean[2] - U[2]) / Math.hypot(...U);
    assert.ok(maxDiff < 1e-12, `amplitude change after setFlow differs from fresh field: ${maxDiff}`);
    assert.ok(meanErr < 0.05, `mean velocity ${mean} vs flow ${U}`);
    pass(`mean flow after amplitude change: max |v(mutated) − v(fresh)| ${fmt(maxDiff)}; mean velocity over ${M} pts ${mean.map((m) => m.toFixed(3)).join(", ")} vs flow ${U.join(", ")} (rel err ${fmt(meanErr)})`);
  }

  // Streamline precision (paper Fig. 1 / §4): iso-value drift |f − τ| with vs without reprojection.
  const field = new DivFreeNoiseField({ frequency: 1, octaves: 2, seed: 21 });
  field.amplitude /= rmsSpeed(field);
  const N = 400, rng = createSeededRng(4), pos0 = new Float64Array(N * 3);
  for (let i = 0; i < N * 3; i++) pos0[i] = rng() * 6 - 3;
  const iso = computeIsoValues(field, pos0, N, 0, new Float64Array(2 * N));
  const drift = (reproject) => {
    const pos = pos0.slice(), now = new Float64Array(2 * N);
    for (let s = 0; s < 150; s++) advectPoints(field, pos, N, 0, 0.1, { order: 2, reproject, iso });
    computeIsoValues(field, pos, N, 0, now);
    let e = 0;
    for (let i = 0; i < 2 * N; i++) e += Math.abs(now[i] - iso[i]);
    return e / (2 * N);
  };
  const eRep = drift(true), eRaw = drift(false);
  assert.ok(eRep < eRaw * 0.05, `reprojection should keep points on their streamline (${eRep} vs ${eRaw})`);
  pass(`streamline precision (150 RK2 steps, dt 0.1): mean iso-value drift with reprojection ${fmt(eRep)} vs without ${fmt(eRaw)} (${fmt(eRaw / eRep, 0)}x)`);
}

// --- 3. Density: closed domain stays Poisson; compressible control clumps --------------------------------------------
{
  const R = 2, cell = 0.5;
  const container = sphereSdf(0, 0, 0, R);
  const cells = [];
  for (let i = -4; i < 4; i++) for (let j = -4; j < 4; j++) for (let k = -4; k < 4; k++) {
    let inside = true;
    for (let c = 0; c < 8; c++) {
      const x = (i + (c & 1)) * cell, y = (j + ((c >> 1) & 1)) * cell, z = (k + ((c >> 2) & 1)) * cell;
      if (x * x + y * y + z * z > R * R) inside = false;
    }
    if (inside) cells.push((i + 4) * 64 + (j + 4) * 8 + (k + 4));
  }
  const N = 6000, init = new Float64Array(N * 3), rng = createSeededRng(31);
  for (let i = 0; i < N; i++) {
    let x, y, z;
    do { x = rng() * 4 - 2; y = rng() * 4 - 2; z = rng() * 4 - 2; } while (x * x + y * y + z * z > R * R);
    init[i * 3] = x; init[i * 3 + 1] = y; init[i * 3 + 2] = z;
  }
  const dispersion = (pos) => {
    const counts = new Float64Array(512);
    for (let i = 0; i < N; i++) {
      const ci = Math.floor(pos[i * 3] / cell) + 4, cj = Math.floor(pos[i * 3 + 1] / cell) + 4, ck = Math.floor(pos[i * 3 + 2] / cell) + 4;
      if (ci >= 0 && ci < 8 && cj >= 0 && cj < 8 && ck >= 0 && ck < 8) counts[ci * 64 + cj * 8 + ck]++;
    }
    let m = 0, v = 0;
    for (const c of cells) m += counts[c];
    m /= cells.length;
    for (const c of cells) v += (counts[c] - m) ** 2;
    return (v / (cells.length - 1)) / m;
  };
  const clampInto = (pos) => {
    for (let i = 0; i < N; i++) {
      const o = i * 3, r = Math.hypot(pos[o], pos[o + 1], pos[o + 2]);
      if (r > R) { const s = (R - 1e-6) / r; pos[o] *= s; pos[o + 1] *= s; pos[o + 2] *= s; }
    }
  };
  const run = (field, reproject, clamp) => {
    const pos = init.slice();
    for (let s = 0; s < 120; s++) {
      advectPoints(field, pos, N, s * 0.1, 0.1, { order: 3, reproject });
      if (clamp) clampInto(pos);
    }
    let out = 0;
    for (let i = 0; i < N; i++) if (Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]) > R) out++;
    return { d: dispersion(pos), out };
  };
  const f7 = new DivFreeNoiseField({ frequency: 1.1, octaves: 2, seed: 41, bound: container, boundWidth: 0.6, timeScale: 0.3 });
  f7.amplitude /= rmsSpeed(f7);
  const ctl = new GradientNoiseField({ frequency: 1.1, octaves: 2, seed: 41 });
  ctl.amplitude /= rmsSpeed(ctl);
  const d0 = dispersion(init);
  const rf = run(f7, true, false);
  const rc = run(ctl, false, true);
  assert.equal(rf.out, 0, `F7 particles escaped the closed domain: ${rf.out}`);
  assert.ok(rf.d > 0.7 && rf.d < 1.4, `F7 dispersion ${rf.d}`);
  assert.ok(rc.d > 3, `compressible control should clump: ${rc.d}`);
  pass(`density (${N} particles, ${cells.length} interior cells, 120 RK3 steps, time-varying F7 in a sphere): index of dispersion var/mean initial ${fmt(d0)}, F7 ${fmt(rf.d)} (escaped ${rf.out}), compressible ∇φ control ${fmt(rc.d)}`);
}

// --- 4. Cost: F7 needs 2 noise gradients, Bridson 3 ---------------------------------------------------------------
{
  // Wall-clock throughput is noisy on a shared machine: interleave the two fields over several short rounds (alternating
  // order) and compare each field's best round, so a burst of load during one window cannot flip the comparison.
  const v = [0, 0, 0];
  const round = (field, ms) => {
    let n = 0;
    const start = performance.now();
    while (performance.now() - start < ms) {
      for (let i = 0; i < 2000; i++) field.sample(i * 0.0137 - 9, 1.3 + i * 0.0021, 2.7 - i * 0.0031, 0, v);
      n += 2000;
    }
    return n / ((performance.now() - start) / 1000);
  };
  const benchPair = (a, b, rounds = 9, ms = 120) => {
    for (const f of [a, b]) for (let i = 0; i < 20000; i++) f.sample(i * 0.001, 1.3, 2.7, 0, v); // warm-up
    let bestA = 0, bestB = 0;
    for (let r = 0; r < rounds; r++) {
      const [first, second] = r % 2 ? [b, a] : [a, b];
      const t1 = round(first, ms), t2 = round(second, ms);
      const ta = first === a ? t1 : t2, tb = first === a ? t2 : t1;
      if (ta > bestA) bestA = ta;
      if (tb > bestB) bestB = tb;
    }
    return [bestA, bestB];
  };
  const opts = { frequency: 0.9, octaves: 2, seed: 5 };
  const sphere = sphereSdf(0, 0, 0, 1);
  const [f7, br] = benchPair(new DivFreeNoiseField(opts), new BridsonCurlNoiseField(opts));
  const [f7b, brb] = benchPair(new DivFreeNoiseField({ ...opts, bound: sphere }), new BridsonCurlNoiseField({ ...opts, bound: sphere }));
  assert.ok(f7 / br > 1.1, `F7 should be cheaper than Bridson (best of 9 interleaved rounds): ${f7} vs ${br}`);
  pass(`cost (JS, 2 octaves, best of 9 interleaved rounds): F7 ${(f7 / 1e6).toFixed(2)} M evals/s vs Bridson ${(br / 1e6).toFixed(2)} M evals/s (${(f7 / br).toFixed(2)}x; 2 vs 3 noise gradients per sample); bounded ${(f7b / 1e6).toFixed(2)} vs ${(brb / 1e6).toFixed(2)} M evals/s`);
}

// =================================================================================================================
// Mixwell
// =================================================================================================================

// --- 5. Brush: incompressible, cusped, K(0) = I --------------------------------------------------------------------
{
  const eps = 0.05, rng = createSeededRng(3), a = [0, 0], b = [0, 0], K = [0, 0, 0];
  let worst = 0;
  for (let i = 0; i < 2000; i++) {
    const x = (rng() * 2 - 1) * 0.5, y = (rng() * 2 - 1) * 0.5, h = 1e-6;
    if (Math.hypot(x, y) < 1e-3) continue;
    mixwellVelocity(x + h, y, 0, 0, 0.6, 0.8, eps, a);
    mixwellVelocity(x - h, y, 0, 0, 0.6, 0.8, eps, b);
    let div = (a[0] - b[0]) / (2 * h), gs = ((a[0] - b[0]) / (2 * h)) ** 2 + ((a[1] - b[1]) / (2 * h)) ** 2;
    mixwellVelocity(x, y + h, 0, 0, 0.6, 0.8, eps, a);
    mixwellVelocity(x, y - h, 0, 0, 0.6, 0.8, eps, b);
    div += (a[1] - b[1]) / (2 * h);
    gs += ((a[0] - b[0]) / (2 * h)) ** 2 + ((a[1] - b[1]) / (2 * h)) ** 2;
    worst = Math.max(worst, Math.abs(div) / Math.sqrt(gs));
  }
  mixwellBrushMatrix(0, 0, eps, K);
  assert.ok(Math.abs(K[0] - 1) < 1e-12 && Math.abs(K[2] - 1) < 1e-12 && Math.abs(K[1]) < 1e-12);
  // Profile P(x) = Kxx([x,0]) = 1 − |x|/sqrt(x²+ε²) (Eq. 29)
  let pErr = 0;
  for (const x of [0.001, 0.02, 0.1, 1]) pErr = Math.max(pErr, Math.abs(mixwellBrushMatrix(x, 0, eps, K)[0] - (1 - x / Math.hypot(x, eps))));
  assert.ok(worst < 1e-5 && pErr < 1e-12, `brush div ${worst} profile ${pErr}`);
  pass(`Mixwell brush: max |∇·v|/‖∇v‖ = ${fmt(worst)}, K(0) = I, cusped profile matches Eq. 29 (err ${fmt(pErr)})`);
}

// --- 6. Infinite-stroke Maxwell drift: exact elliptic vs series, far-field decay -----------------------------------
{
  const xi1 = maxwellDrift1DExact(1, 1);
  assert.ok(Math.abs(xi1 + 0.393175) < 2e-6, `ξ(1) = ${xi1}`);
  let rel = 0;
  for (let i = 0; i <= 400; i++) {
    const h = 0.005 * Math.pow(10, i / 100);
    rel = Math.max(rel, Math.abs(maxwellDrift1D(h, 1) - maxwellDrift1DExact(h, 1)) / Math.abs(maxwellDrift1DExact(h, 1)));
  }
  const slope = Math.log(Math.abs(maxwellDrift1DExact(40, 1) / maxwellDrift1DExact(20, 1))) / Math.log(2);
  assert.ok(rel < 1e-3 && Math.abs(slope + 3) < 0.1, `series rel ${rel} slope ${slope}`);
  pass(`Maxwell drift ξ(1) = ${xi1.toFixed(6)} (paper −0.393175); series vs elliptic max rel err ${fmt(rel)} over η ∈ [0.005, 50]; far-field ξ ∝ η^${slope.toFixed(2)}`);
}

// --- 7. rdSegment drift map: area preserving; far field → 0 -------------------------------------------------------
{
  const eps = 0.05, A = [-0.2, 0], B = [0.2, 0], out = [0, 0], rng = createSeededRng(17);
  const map = (fn, x, y) => { fn(x, y, out); return [x + out[0], y + out[1]]; };
  const mixwell = (x, y, o) => rdSegmentRaw(x, y, eps, A[0], A[1], B[0], B[1], o);
  // Negative control: Gaussian "smudge" (translation weighted by a Gaussian falloff, not incompressible).
  const smudge = (x, y, o) => {
    const w = Math.exp(-((x - 0.0) ** 2 + y * y) / (4 * eps * eps));
    o[0] = -0.4 * w; o[1] = 0;
    return o;
  };
  const dets = (fn) => {
    const errs = [], h = 1e-5;
    while (errs.length < 2000) {
      const x = rng() * 1.2 - 0.6, y = rng() * 0.6 - 0.3;
      if (Math.abs(y) < 0.05 * eps && Math.abs(x) < 0.25) continue; // the tine path itself (log-singular)
      const a = map(fn, x + h, y), b = map(fn, x - h, y), c = map(fn, x, y + h), d = map(fn, x, y - h);
      errs.push(Math.abs(((a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0])) / (4 * h * h) - 1));
    }
    return errs;
  };
  const dm = dets(mixwell), dc = dets(smudge);
  const m50 = quantile(dm, 0.5), m95 = quantile(dm, 0.95), c95 = quantile(dc, 0.95);
  assert.ok(m50 < 2e-4 && m95 < 2e-3, `Mixwell det errors ${m50} ${m95}`);
  assert.ok(c95 > 50 * m95, `control should not be area preserving (${c95})`);
  // Far field: |rd| at distance R from the stroke midpoint, perpendicular.
  const far = [];
  for (const R of [10, 20, 40, 80].map((k) => k * eps)) { rdSegmentRaw(0, R, eps, A[0], A[1], B[0], B[1], out); far.push([R, Math.hypot(out[0], out[1])]); }
  const slope = Math.log(far[3][1] / far[1][1]) / Math.log(far[3][0] / far[1][0]);
  assert.ok(far[3][1] < 1e-3 * 0.4 && slope < -1.6, `far field ${JSON.stringify(far)} slope ${slope}`);
  pass(`rdSegment drift map |det J − 1|: median ${fmt(m50)}, p95 ${fmt(m95)} (Gaussian smudge control p95 ${fmt(c95)}); far field |rd| at 10/40/80ε = ${far.map((f) => fmt(f[1])).filter((_, i) => i !== 1).join(" / ")} (∝ R^${slope.toFixed(2)})`);
}

// --- 8. N-stroke RDF composition = inverse of sequential forward drifts ---------------------------------------------
{
  const eps = 0.02, rng = createSeededRng(23);
  const list = new MixwellStrokeList({ capacity: 64, maskFactor: 0 });
  for (let i = 0; i < 16; i++) {
    const ax = 0.2 + 0.6 * rng(), ay = 0.2 + 0.6 * rng(), ang = rng() * Math.PI * 2, L = 0.1 + 0.15 * rng();
    list.addSegment(ax, ay, ax + L * Math.cos(ang), ay + L * Math.sin(ang), eps);
    if (i === 5) list.addLine(0.5, 0.5, 1, 0.3, eps);
    if (i === 10) list.addNonpareil(0, 0, 0.2, 1, eps * 0.5, 0.1, 2);
  }
  const rd = [0, 0], fd = [0, 0], errs = [], errsWrongOrder = [];
  for (let k = 0; k < 2000; k++) {
    const px = rng(), py = rng();
    list.composeRdf(px, py, rd);
    list.forwardDrift(px + rd[0], py + rd[1], fd);
    errs.push(Math.hypot(px + rd[0] + fd[0] - px, py + rd[1] + fd[1] - py) / eps);
    // Control: composing in physical (wrong) order, i.e. p += RDF_i(p) for i = 1..n.
    let qx = px, qy = py;
    for (let i = 0; i < list.count; i++) { list.rdf(i, qx, qy, rd); qx += rd[0]; qy += rd[1]; }
    list.forwardDrift(qx, qy, fd);
    errsWrongOrder.push(Math.hypot(qx + fd[0] - px, qy + fd[1] - py) / eps);
  }
  const e50 = quantile(errs, 0.5), e95 = quantile(errs, 0.95), w90 = quantile(errsWrongOrder, 0.9);
  assert.ok(e50 < 1e-3 && e95 < 1e-2, `round trip ${e50} ${e95}`);
  assert.ok(w90 > 20 * e95, `wrong-order control ${w90}`);
  pass(`${list.count}-stroke RDF composition vs sequential forward drifts: round-trip error / ε median ${fmt(e50)}, p95 ${fmt(e95)} (wrong-order composition control p90 ${fmt(w90)})`);
}

// --- 9. Sharpness after many strokes: composed RDF lookup vs per-stroke semi-Lagrangian bilinear resampling --------
{
  const W = 96, list = new MixwellStrokeList({ capacity: 1024 });
  const rng = createSeededRng(99), eps = 0.02;
  for (let s = 0; s < 30; s++) {
    const pts = [];
    let x = 0.15 + 0.7 * rng(), y = 0.15 + 0.7 * rng(), ang = rng() * Math.PI * 2;
    pts.push(x, y);
    for (let k = 0; k < 3; k++) { ang += (rng() - 0.5) * 1.6; x += 0.12 * Math.cos(ang); y += 0.12 * Math.sin(ang); pts.push(x, y); }
    list.addPolyline(pts, eps, 0.03);
  }
  const pattern = (x, y) => 0.5 + 0.5 * Math.tanh(Math.sin(2 * Math.PI * 5 * (y + 0.06 * Math.sin(2 * Math.PI * 2 * x))) / 0.2);
  const raster = new Float64Array(W * W);
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    let s = 0;
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) s += pattern((i + (a + 0.5) / 4) / W, (j + (b + 0.5) / 4) / W);
    raster[j * W + i] = s / 16;
  }
  const bilinear = (img, x, y) => {
    const u = Math.min(W - 1, Math.max(0, x * W - 0.5)), v = Math.min(W - 1, Math.max(0, y * W - 0.5));
    const i = Math.min(W - 2, Math.floor(u)), j = Math.min(W - 2, Math.floor(v)), fu = u - i, fv = v - j;
    return (img[j * W + i] * (1 - fu) + img[j * W + i + 1] * fu) * (1 - fv) + (img[(j + 1) * W + i] * (1 - fu) + img[(j + 1) * W + i + 1] * fu) * fv;
  };
  const d = [0, 0];
  // rdf1: equal budget to the baseline (one composed RDF + one bilinear fetch of the same raster per pixel).
  // rdf4: progressive 4-spp (R2 jitter) lookups of the procedural source (paper §6.1). ref: 16-spp box-filtered truth.
  const rdf1 = new Float64Array(W * W), rdf4 = new Float64Array(W * W), ref = new Float64Array(W * W), mixed = new Uint8Array(W * W);
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const x = (i + 0.5) / W, y = (j + 0.5) / W, k = j * W + i;
    list.composeRdf(x, y, d);
    mixed[k] = Math.hypot(d[0], d[1]) * W > 0.5 ? 1 : 0;
    rdf1[k] = bilinear(raster, x + d[0], y + d[1]);
    let s = 0;
    for (let n = 0; n < 4; n++) {
      const sx = (i + ((0.5 + n * 0.7548776662466927) % 1)) / W, sy = (j + ((0.5 + n * 0.5698402909980532) % 1)) / W;
      list.composeRdf(sx, sy, d);
      s += pattern(sx + d[0], sy + d[1]);
    }
    rdf4[k] = s / 4;
    s = 0;
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
      const sx = (i + (a + 0.5) / 4) / W, sy = (j + (b + 0.5) / 4) / W;
      list.composeRdf(sx, sy, d);
      s += pattern(sx + d[0], sy + d[1]);
    }
    ref[k] = s / 16;
  }
  // Metrics over the mixed region only (composed reverse drift > half a pixel), where the methods can differ.
  const energy = (img) => {
    let e = 0;
    for (let j = 0; j < W - 1; j++) for (let i = 0; i < W - 1; i++) {
      if (mixed[j * W + i]) e += (img[j * W + i + 1] - img[j * W + i]) ** 2 + (img[(j + 1) * W + i] - img[j * W + i]) ** 2;
    }
    return e;
  };
  const rmse = (img) => {
    let s = 0, n = 0;
    for (let k = 0; k < W * W; k++) if (mixed[k]) { s += (img[k] - ref[k]) ** 2; n++; }
    return Math.sqrt(s / n);
  };
  // Semi-Lagrangian baseline: resample the image bilinearly through every stroke's RDF in physical order.
  let img = raster.slice(), next = new Float64Array(W * W);
  const curve = [];
  for (let s = 0; s < list.count; s++) {
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
      const x = (i + 0.5) / W, y = (j + 0.5) / W;
      list.rdf(s, x, y, d);
      next[j * W + i] = bilinear(img, x + d[0], y + d[1]);
    }
    [img, next] = [next, img];
    if ((s + 1) % Math.ceil(list.count / 4) === 0 || s + 1 === list.count) curve.push(`${s + 1}:${fmt(energy(img) / energy(ref))}`);
  }
  const eRef = energy(ref), e1 = energy(rdf1) / eRef, e4 = energy(rdf4) / eRef, eSl = energy(img) / eRef;
  const r4 = rmse(rdf4), rSl = rmse(img);
  let nMixed = 0;
  for (let k = 0; k < W * W; k++) nMixed += mixed[k];
  assert.ok(e1 > 0.9 && e4 > 0.85, `RDF keeps sharpness: ${e1} ${e4}`);
  assert.ok(eSl < 0.5 * e1, `semi-Lagrangian baseline should blur: ${eSl}`);
  assert.ok(r4 < 0.6 * rSl, `RDF error ${r4} vs SL ${rSl}`);
  pass(`sharpness after ${list.count} stroke segments (${W}², ${((100 * nMixed) / (W * W)).toFixed(0)}% of pixels mixed): gradient energy / 16-spp reference — RDF 1 spp ${fmt(e1)} (equal budget), RDF 4 spp ${fmt(e4)}, semi-Lagrangian bilinear ${fmt(eSl)} (vs strokes ${curve.join(" ")}); RMSE RDF 4 spp ${fmt(r4, 4)} vs semi-Lagrangian ${fmt(rSl, 4)}`);
}

// --- 10. Period-exploiting composition (§6.2.2) -------------------------------------------------------------------
{
  const W = 192, H = 128, o = [0, 0];
  const passes = [
    { period: [24, 16], rdf: (x, y, out) => rdTriWaveComb(x, y, 1.2, 1, 0, 24, 4, false, false, 16, out) },
    { period: [16, 1], rdf: (x, y, out) => rdNonpareil(x, y, 0.8, 0, 1, 8, 2, out) },
    { period: [1, 12], rdf: (x, y, out) => rdGelGit(x, y, 0.7, 1, 0, 6, 1, out) },
  ];
  const per = composePeriodicDriftMaps(passes, W, H);
  let maxDiff = 0, maxMag = 0;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    let x = i + 0.5, y = j + 0.5;
    for (let k = passes.length - 1; k >= 0; k--) { passes[k].rdf(x, y, o); x += o[0]; y += o[1]; }
    const dx = x - i - 0.5, dy = y - j - 0.5;
    maxMag = Math.max(maxMag, Math.hypot(dx, dy));
    maxDiff = Math.max(maxDiff, Math.hypot(dx - per.dx[j * W + i], dy - per.dy[j * W + i]));
  }
  const direct = passes.length * W * H;
  assert.ok(maxDiff < 1e-3, `periodic vs direct ${maxDiff}`);
  assert.ok(per.evals * 10 < direct, `periodic evals ${per.evals}`);
  pass(`periodic RDF composition (TriWave comb → Nonpareil → Gel-Git, ${W}×${H} px): domains ${per.domains.map((d) => d.join("×")).join(", ")}; ${per.evals} vs ${direct} RDF evals (${(direct / per.evals).toFixed(1)}x fewer); max |Δdrift| ${fmt(maxDiff)} px (drift up to ${maxMag.toFixed(1)} px)`);
}

// =================================================================================================================
// GPU: GLSL field and RDF match JS; MixwellMarbling RDF vs resample on the GPU
// =================================================================================================================

const F7_GPU = { frequency: 0.8, octaves: 2, seed: 7, anisotropy: [1, 0.5, 1.3], flow: [0.2, 1, 0], timeScale: 0.6, boundWidth: 1, sphere: [0.2, 0.1, -0.3, 1.2] };
const GN = 64;
const gpuPoint = (i, j) => [-4 + (8 * (i + 0.5)) / GN, -4 + (8 * (j + 0.5)) / GN, 0.05 * (i - j) + 0.3];
const buildMixwellList = (Ctor) => {
  const list = new Ctor({ capacity: 32 });
  const eps = 0.02;
  list.addNonpareil(0, 0, 1, 0.1, eps, 0.08, 2);
  list.addSegment(0.2, 0.3, 0.45, 0.35, eps);
  list.addSegment(0.45, 0.35, 0.6, 0.55, eps);
  list.addLine(0.5, 0.5, 0.3, 1, eps * 0.7);
  list.addSegment(0.7, 0.8, 0.5, 0.6, eps * 1.5);
  list.addTriWave(0, 0.5, 1, 0, eps * 0.6, 0.2, 0.05, { combGap: 0.25 });
  list.addGelGit(0, 0, 0, 1, eps * 0.5, 0.1, 1);
  list.addSegment(0.3, 0.7, 0.35, 0.25, eps);
  return list;
};

const gpu = await withHarnessPage(async (page, ctx) => {
  const res = await page.evaluate(async ({ F7_GPU, GN, buildSrc }) => {
    const THREE = await import("three");
    const { FullScreenQuad } = await import("three/addons/postprocessing/Pass.js");
    const { DivFreeNoiseField, sphereSdf } = await import("/packages/action-3d/DivFreeNoise.js");
    const { MixwellStrokeList, MixwellMarbling, MIXWELL_GLSL } = await import("/packages/action-3d/MixwellBrush.js");
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c") });
    const read = (rt, w, h) => { const buf = new Float32Array(w * h * 4); renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf); return Array.from(buf); };
    const vs = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

    // DivFree field
    const s = F7_GPU.sphere;
    const field = new DivFreeNoiseField({ ...F7_GPU, bound: sphereSdf(s[0], s[1], s[2], s[3]), flowOrigin: [s[0], s[1], s[2]] });
    field.updateUniforms(1.7);
    const mat = new THREE.ShaderMaterial({
      uniforms: field.uniforms,
      vertexShader: vs,
      fragmentShader: `precision highp float; precision highp int;
        ${field.glsl}
        void main() {
          vec2 ij = floor(gl_FragCoord.xy);
          vec3 p = vec3(-4.0 + 8.0 * (ij.x + 0.5) / ${GN}.0, -4.0 + 8.0 * (ij.y + 0.5) / ${GN}.0, 0.05 * (ij.x - ij.y) + 0.3);
          gl_FragColor = vec4(dfvnVelocity(p, uDfvnTime), 1.0);
        }`,
    });
    const rt = new THREE.WebGLRenderTarget(GN, GN, { type: THREE.FloatType, depthBuffer: false });
    const quad = new FullScreenQuad(mat);
    renderer.setRenderTarget(rt);
    quad.render(renderer);
    const field3 = read(rt, GN, GN);

    // Mixwell composed RDF
    const list = (0, eval)(`(${buildSrc})`)(MixwellStrokeList);
    const mmat = new THREE.ShaderMaterial({
      uniforms: list.uniforms,
      vertexShader: vs,
      fragmentShader: `precision highp float; precision highp int;
        ${MIXWELL_GLSL}
        void main() {
          vec2 p = floor(gl_FragCoord.xy) / ${GN}.0 + 0.5 / ${GN}.0;
          gl_FragColor = vec4(mxwCompose(p), 0.0, 1.0);
        }`,
    });
    quad.material = mmat;
    renderer.setRenderTarget(rt);
    quad.render(renderer);
    const rdf = read(rt, GN, GN);

    // MixwellMarbling: RDF vs per-stroke resample on the GPU (same strokes, marble pattern)
    const MW = 128;
    const marb = new MixwellMarbling({ width: MW, height: MW, pattern: "marble", strokes: list, type: THREE.FloatType, mode: "rdf" });
    marb.render(renderer);
    const imgRdf = read(marb._rts[marb._cur], MW, MW);
    marb.setMode("resample");
    marb.render(renderer);
    const imgSl = read(marb._rts[marb._cur], MW, MW);
    renderer.setRenderTarget(null);
    marb.dispose(); rt.dispose(); mat.dispose(); mmat.dispose(); quad.dispose(); list.dispose();
    return { field3, rdf, imgRdf, imgSl, MW };
  }, { F7_GPU, GN, buildSrc: buildMixwellList.toString() });
  ctx.assertNoErrors();
  return res;
});

{
  const s = F7_GPU.sphere;
  const field = new DivFreeNoiseField({ ...F7_GPU, bound: sphereSdf(s[0], s[1], s[2], s[3]), flowOrigin: [s[0], s[1], s[2]] });
  const v = [0, 0, 0], errs = [];
  let rms = 0;
  for (let j = 0; j < GN; j++) for (let i = 0; i < GN; i++) {
    const p = gpuPoint(i, j);
    field.sample(p[0], p[1], p[2], 1.7, v);
    const k = (j * GN + i) * 4;
    errs.push(Math.hypot(gpu.field3[k] - v[0], gpu.field3[k + 1] - v[1], gpu.field3[k + 2] - v[2]));
    rms += v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  }
  rms = Math.sqrt(rms / (GN * GN));
  const e99 = quantile(errs, 0.99) / rms, emax = Math.max(...errs) / rms;
  assert.ok(e99 < 1e-3 && emax < 1e-2, `GLSL vs JS field ${e99} ${emax}`);
  pass(`GLSL DIVFREE_NOISE_GLSL (bounded, anisotropic, flow, t=1.7) vs JS on ${GN}² points: p99 |Δv|/rms ${fmt(e99)}, max ${fmt(emax)}`);
}
{
  const list = buildMixwellList(MixwellStrokeList);
  const d = [0, 0], errs = [];
  for (let j = 0; j < GN; j++) for (let i = 0; i < GN; i++) {
    const x = (i + 0.5) / GN, y = (j + 0.5) / GN;
    list.composeRdf(x, y, d);
    const k = (j * GN + i) * 4;
    errs.push(Math.hypot(gpu.rdf[k] - d[0], gpu.rdf[k + 1] - d[1]) / 0.02);
  }
  const e50 = quantile(errs, 0.5), e99 = quantile(errs, 0.99);
  assert.ok(e50 < 1e-3 && e99 < 2e-2, `GLSL vs JS RDF ${e50} ${e99}`);
  const W = gpu.MW;
  const energy = (img) => {
    let e = 0;
    for (let j = 0; j < W - 1; j++) for (let i = 0; i < W - 1; i++) {
      for (let c = 0; c < 3; c++) {
        const k = (j * W + i) * 4 + c;
        e += (img[k + 4] - img[k]) ** 2 + (img[k + W * 4] - img[k]) ** 2;
      }
    }
    return e;
  };
  const eR = energy(gpu.imgRdf), eS = energy(gpu.imgSl);
  assert.ok(eS < eR * 0.95, `GPU resample baseline should be blurrier ${eS} vs ${eR}`);
  pass(`GLSL MIXWELL_GLSL ${list.count}-stroke composition (segments, line, Nonpareil, Gel-Git, TriWave comb) vs JS on ${GN}²: |Δrd|/ε median ${fmt(e50)}, p99 ${fmt(e99)}; MixwellMarbling GPU gradient energy RDF ${fmt(eR, 1)} vs per-stroke resample ${fmt(eS, 1)}`);
}

console.log(`PASS test-flow-noise (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
