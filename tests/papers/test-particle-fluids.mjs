// Particle fluids (TODO F2 / F3 + baselines BF2 / BF3 / VM):
//   1. Tube Maps closed-form boundary density vs high-resolution quadrature (plane, convex / concave sphere,
//      cylinder, curved mesh), planar approximation and flipped-curvature negative control; wall irregularity of
//      particle-sampled boundaries; per-evaluation cost.
//   2. IPBF vs PBF (s_corr k = 0.1 everywhere; plus a no-s_corr row in 2a) and DFSPH at equal iteration budget,
//      with an `ipbfDamping: false` control row: one-step convergence, resting column compression / settling,
//      time-step sweep (stability = finite AND bounded density), compressed-ball stress test. Losses are reported.
//   3. SPH dam break in a curved mesh container with Tube Maps: zero penetration, near-rest wall density.
//   4. Lab page smoke check (examples/particle-fluid-lab-3d.html?qa=1 renders without errors).
import assert from "node:assert/strict";
import * as THREE from "three";
import { withHarnessPage } from "./browser.mjs";
import { createSeededRng } from "../../packages/action-3d/InstancedScatter.js";
import { ParticleFluid, ParticleBoundary, VolumeMapBoundary } from "../../packages/action-3d/ParticleFluid.js";
import {
  TubeMapShape, TubeMapBoundary, TubeMapGrid, BoundaryDensityQuadrature, createBowlGeometry, tubeMapBoundaryDensity,
} from "../../packages/action-3d/TubeMapBoundary.js";

const t0 = performance.now();
const log = (...a) => console.log(...a);
const fmt = (v, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
const pass = (msg) => log(`PASS ${msg}`);

// ---------------------------------------------------------------------------------------------------------
// 1. Tube Maps accuracy vs quadrature
// ---------------------------------------------------------------------------------------------------------
{
  const h = 0.1;
  const R = 0.3, Rc = 0.25;
  const rng = createSeededRng(7);
  const quad = new BoundaryDensityQuadrature({ supportRadius: h, radial: 24, directions: 4096 });
  const quadMesh = new BoundaryDensityQuadrature({ supportRadius: h, radial: 12, directions: 1024 });
  const bowl = createBowlGeometry({ radius: 0.35, height: 0.5, segments: 64, rings: 24 });
  const cases = [
    { name: "plane", shape: TubeMapShape.plane(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0)), point: (d) => [0.3 * (rng() - 0.5), d, 0.3 * (rng() - 0.5)], curved: false },
    { name: "sphere convex", shape: TubeMapShape.sphere(new THREE.Vector3(0, 0, 0), R), point: (d) => dir(rng).map((c) => c * (R + d)), curved: true },
    { name: "sphere concave", shape: TubeMapShape.sphere(new THREE.Vector3(0, 0, 0), R, { inside: true }), point: (d) => dir(rng).map((c) => c * (R - d)), curved: true },
    { name: "cylinder convex", shape: TubeMapShape.cylinder(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1), Rc), point: (d) => { const a = rng() * 6.283; return [(Rc + d) * Math.cos(a), (Rc + d) * Math.sin(a), rng() - 0.5]; }, curved: true },
    { name: "cylinder concave", shape: TubeMapShape.cylinder(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1), Rc, { inside: true }), point: (d) => { const a = rng() * 6.283; return [(Rc - d) * Math.cos(a), (Rc - d) * Math.sin(a), rng() - 0.5]; }, curved: true },
    { name: "mesh bowl (bottom)", shape: TubeMapShape.mesh(bowl), point: (d) => { const v = dir(rng); v[1] = -Math.abs(v[1]) - 0.5; const l = Math.hypot(...v); return [v[0] / l * (0.35 - d), 0.35 + v[1] / l * (0.35 - d), v[2] / l * (0.35 - d)]; }, curved: true, mesh: true },
  ];
  function dir(r) {
    const z = 2 * r() - 1, a = r() * 6.283, s = Math.sqrt(1 - z * z);
    return [s * Math.cos(a), s * Math.sin(a), z];
  }
  const out = {};
  const q = {};
  for (const c of cases) {
    const bounds = { 0: new TubeMapBoundary({ supportRadius: h, shapes: [c.shape], order: 0 }), 1: new TubeMapBoundary({ supportRadius: h, shapes: [c.shape], order: 1 }), 2: new TubeMapBoundary({ supportRadius: h, shapes: [c.shape], order: 2 }) };
    const errAll = { 0: 0, 1: 0, 2: 0, flip: 0 }, errBand = { 0: 0, 1: 0, 2: 0, flip: 0 };
    let rms2 = 0, nAll = 0, nBand = 0, refMax = 0;
    const samples = c.mesh ? 16 : 36;
    for (let k = 0; k < samples; k++) {
      const d = (1.2 * h * k) / (samples - 1);
      const [x, y, z] = c.point(d);
      const ref = bounds[2].referenceDensity(x, y, z, c.mesh ? quadMesh : quad);
      refMax = Math.max(refMax, ref);
      // flipped-curvature control: evaluate the closed form with -H (negative control for the metric)
      c.shape.query(x, y, z, q);
      const flip = 0.8 * tubeMapBoundaryDensity(q.dist, -q.H, q.K, h, 5, 2);
      const errs = {};
      for (const o of [0, 1, 2]) { bounds[o].evaluate(x, y, z, out); errs[o] = Math.abs(out.rho - ref); }
      errs.flip = Math.abs(flip - ref);
      for (const key of Object.keys(errAll)) errAll[key] = Math.max(errAll[key], errs[key]);
      nAll++;
      if (d >= 0.2 * h) { for (const key of Object.keys(errBand)) errBand[key] = Math.max(errBand[key], errs[key]); rms2 += errs[2] ** 2; nBand++; }
    }
    c.result = { errAll, errBand, rms2: Math.sqrt(rms2 / nBand), refMax };
    log(`  tube maps ${c.name.padEnd(20)} max|err| d in [0,1.2h]: planar ${fmt(errAll[0], 2)} order1 ${fmt(errAll[1], 2)} order2 ${fmt(errAll[2], 2)} flipped-H ${fmt(errAll.flip, 2)} | d in [0.2h,1.2h]: planar ${fmt(errBand[0], 2)} order1 ${fmt(errBand[1], 2)} order2 ${fmt(errBand[2], 2)} (ref max ${refMax.toFixed(3)})`);
    if (!c.curved) {
      assert.ok(errAll[2] < 1e-5 && errAll[0] < 1e-5, `plane must be exact (quadrature resolution) (planar ${errAll[0]}, order2 ${errAll[2]})`);
    } else {
      assert.ok(errAll[2] < errAll[0], `${c.name}: full tube map (order 2) must beat the planar approximation over [0, 1.2h]`);
      assert.ok(errBand[2] < 0.25 * errBand[0], `${c.name}: order 2 must be >= 4x more accurate than planar in the particle band (${errBand[2]} vs ${errBand[0]})`);
      assert.ok(errBand[1] < 0.25 * errBand[0], `${c.name}: order 1 must be >= 4x more accurate than planar in the particle band`);
      assert.ok(errAll.flip > errAll[2] && errAll.flip > 2 * errBand[2], `${c.name}: negative control (flipped curvature sign) must be worse than the tube map`);
    }
  }
  pass(`tube maps vs quadrature: curved shapes order2/planar max-error ratio in [0.2h,1.2h] = ${cases.filter((c) => c.curved).map((c) => (c.result.errBand[2] / c.result.errBand[0]).toFixed(3)).join(", ")}; plane exact; flipped-H control fails on every curved shape`);

  // Wall irregularity (Fig. 4): boundary density along a concave sphere wall at fixed distance.
  const hs = 0.08, rs = 0.02;
  const container = TubeMapShape.sphere(new THREE.Vector3(0, 0.45, 0), 0.45, { inside: true });
  const tube = new TubeMapBoundary({ supportRadius: hs, shapes: [container] });
  const pb = ParticleBoundary.sampleShape(container, { spacing: 2 * rs, min: new THREE.Vector3(-0.5, -0.05, -0.5), max: new THREE.Vector3(0.5, 0.95, 0.5), supportRadius: hs });
  const vm = new VolumeMapBoundary(container, { supportRadius: hs, particleRadius: rs, min: new THREE.Vector3(-0.15, -0.02, -0.15), max: new THREE.Vector3(0.15, 0.12, 0.15), cellSize: hs / 4 });
  const stats = { tube: [], particles: [], volumeMap: [], ref: [] };
  const rng2 = createSeededRng(11);
  for (let k = 0; k < 64; k++) {
    const a = rng2() * 6.283, el = 0.2 + rng2() * 0.1; // near the bottom, inside the volume map box
    const d = 1.5 * rs;
    const rr = 0.45 - d;
    const x = rr * Math.cos(a) * Math.sin(el), z = rr * Math.sin(a) * Math.sin(el), y = 0.45 - rr * Math.cos(el);
    tube.evaluate(x, y, z, out); stats.tube.push(out.rho);
    pb.evaluate(x, y, z, out); stats.particles.push(out.rho);
    vm.evaluate(x, y, z, out); stats.volumeMap.push(out.rho);
    if (k < 8) stats.ref.push(tube.referenceDensity(x, y, z, new BoundaryDensityQuadrature({ supportRadius: hs, radial: 16, directions: 2048 })));
  }
  const sd = (a) => { const m = a.reduce((s, v) => s + v, 0) / a.length; return { mean: m, std: Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length) }; };
  const st = sd(stats.tube), sp = sd(stats.particles), sv = sd(stats.volumeMap), sr = sd(stats.ref);
  log(`  wall irregularity at d = 1.5r (concave sphere): tube mean ${st.mean.toFixed(4)} std ${fmt(st.std, 2)} | particles (${pb.count} samples) mean ${sp.mean.toFixed(4)} std ${fmt(sp.std, 2)} | volume map mean ${sv.mean.toFixed(4)} std ${fmt(sv.std, 2)} | quadrature mean ${sr.mean.toFixed(4)}`);
  assert.ok(st.std < 0.05 * sp.std, "tube maps must remove the tangential irregularity of boundary particles");
  assert.ok(Math.abs(st.mean - sr.mean) < 0.02 * sr.mean, "tube map wall density must match quadrature");
  pass(`wall irregularity: tube std/particle std = ${(st.std / sp.std).toExponential(2)}`);

  // Cost per evaluation.
  const N = 20000;
  const pts = new Float64Array(N * 3);
  for (let i = 0; i < N; i++) { pts[i * 3] = (rng2() - 0.5) * 0.2; pts[i * 3 + 1] = rng2() * 0.1; pts[i * 3 + 2] = (rng2() - 0.5) * 0.2; }
  const time = (fn, n) => { const t = performance.now(); for (let i = 0; i < n; i++) fn(i); return ((performance.now() - t) / n) * 1000; };
  const usTube = time((i) => tube.evaluate(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], out), N);
  const usPart = time((i) => pb.evaluate(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], out), N);
  const usVm = time((i) => vm.evaluate(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], out), N);
  const qLo = new BoundaryDensityQuadrature({ supportRadius: hs, radial: 6, directions: 256 });
  const usQuadLo = time((i) => tube.referenceDensity(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], qLo), 200);
  const usQuadHi = time((i) => tube.referenceDensity(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], quad), 10);
  log(`  cost per evaluation: tube map ${usTube.toFixed(2)} us | boundary particles ${usPart.toFixed(2)} us | volume map lookup ${usVm.toFixed(2)} us (build ${vm.buildMs.toFixed(0)} ms, ${vm.quadratureEvaluations} SDF evals) | quadrature ${qLo.nodeCount} nodes ${usQuadLo.toFixed(0)} us, ${quad.nodeCount} nodes ${usQuadHi.toFixed(0)} us`);
  assert.ok(usQuadLo / usTube >= 10, `tube map must be >= 10x faster than even a coarse ${qLo.nodeCount}-node quadrature (${(usQuadLo / usTube).toFixed(1)}x)`);
  pass(`cost: tube map ${(usQuadLo / usTube).toFixed(0)}x faster than ${qLo.nodeCount}-node quadrature, ${(usQuadHi / usTube).toFixed(0)}x faster than the ${quad.nodeCount}-node reference, ${(usPart / usTube).toFixed(2)}x vs boundary particles`);
}

// ---------------------------------------------------------------------------------------------------------
// 2. IPBF vs PBF / DFSPH
// ---------------------------------------------------------------------------------------------------------
const r = 0.02, h = 4 * r;
function boxBoundary(W, D = W) {
  return new TubeMapBoundary({ supportRadius: h, shapes: [
    TubeMapShape.plane(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0)),
    TubeMapShape.plane(new THREE.Vector3(-W, 0, 0), new THREE.Vector3(1, 0, 0)),
    TubeMapShape.plane(new THREE.Vector3(W, 0, 0), new THREE.Vector3(-1, 0, 0)),
    TubeMapShape.plane(new THREE.Vector3(0, 0, -D), new THREE.Vector3(0, 0, 1)),
    TubeMapShape.plane(new THREE.Vector3(0, 0, D), new THREE.Vector3(0, 0, -1)),
  ] });
}
// Variants compared at equal iteration budget. PBF always uses the paper's artificial pressure (s_corr, k = 0.1);
// "ipbf-nodamp" is the control that disables the IPBF artificial damping (Sec. 3.6) so the implicit solve itself
// is measured, not the velocity damping.
const VARIANTS = {
  pbf: { solver: "pbf", pbfArtificialPressure: 0.1 },
  "pbf-noscorr": { solver: "pbf", pbfArtificialPressure: 0 },
  ipbf: { solver: "ipbf", ipbfDamping: true },
  "ipbf-nodamp": { solver: "ipbf", ipbfDamping: false },
  dfsph: { solver: "dfsph" },
};
function fluid(variant, iterations, extra = {}) {
  return new ParticleFluid({ maxParticles: 8000, particleRadius: r, iterations, rng: createSeededRng(3), ...VARIANTS[variant], ...extra });
}
const ratios = (a, b, keys) => keys.map((k) => (a(k) / b(k)).toFixed(2)).join("/");
{
  // 2a. One-step convergence from an impact state (paper Fig. 10): block falling onto a puddle.
  //     (IPBF damping only rescales the final velocity, so positions after one step are identical with/without it.)
  const make = (variant, it) => {
    const f = fluid(variant, it, { boundaries: [boxBoundary(0.3, 0.15)] });
    f.addBlock(new THREE.Vector3(-0.3, 0, -0.15), new THREE.Vector3(0.3, 0.12, 0.15));
    f.addBlock(new THREE.Vector3(-0.12, 0.13, -0.1), new THREE.Vector3(0.12, 0.4, 0.1), { velocity: new THREE.Vector3(0, -3, 0) });
    return f;
  };
  const dt = 1 / 120;
  const base = make("ipbf-nodamp", 8);
  for (let k = 0; k < 4; k++) base.step(dt);
  const ITS = [1, 2, 4, 8, 16, 32];
  const conv = {};
  for (const variant of ["pbf", "pbf-noscorr", "ipbf"]) {
    conv[variant] = {};
    for (const it of ITS) {
      const f = make(variant, it);
      f.pos.set(base.pos); f.vel.set(base.vel);
      f.step(dt);
      const s = f.measure();
      conv[variant][it] = { mean: s.meanError, max: s.maxError };
    }
    log(`  convergence (${base.count} particles, dt=1/120) ${variant.padEnd(11)}: ` + ITS.map((it) => `${it}it ${fmt(conv[variant][it].mean, 2)}/${conv[variant][it].max.toFixed(3)}`).join("  "));
  }
  for (const it of [8, 16, 32]) assert.ok(conv.ipbf[it].mean < conv.pbf[it].mean, `IPBF must converge to a lower mean density error than PBF (s_corr 0.1) at ${it} iterations`);
  assert.ok(conv.ipbf[32].max < conv.pbf[32].max, "IPBF must reach a lower max density error than PBF at 32 iterations");
  const lowIt = [1, 2, 4].filter((it) => conv.ipbf[it].mean >= conv.pbf[it].mean);
  const vsNoScorr = [8, 16, 32].filter((it) => conv.ipbf[it].mean < conv["pbf-noscorr"][it].mean);
  pass(`one-step convergence: mean error IPBF/PBF(s_corr 0.1) at 1/2/4/8/16/32 iterations = ${ratios((k) => conv.ipbf[k].mean, (k) => conv.pbf[k].mean, ITS)}; IPBF is WORSE at ${lowIt.join("/") || "none"} iterations and better from 8 on; vs PBF without s_corr IPBF is better at ${vsNoScorr.join("/") || "none"} of 8/16/32 iterations (ratios ${ratios((k) => conv.ipbf[k].mean, (k) => conv["pbf-noscorr"][k].mean, [8, 16, 32])})`);

  // 2b. Resting water column (paper Fig. 7/8): compression at equal iteration counts, 2 s at dt = 1/120.
  const W = 0.12;
  const column = {};
  const COL = ["pbf", "ipbf", "ipbf-nodamp", "dfsph"];
  for (const it of [2, 4, 8]) {
    for (const variant of COL) {
      const f = fluid(variant, it, { boundaries: [boxBoundary(W)] });
      f.addBlock(new THREE.Vector3(-W, 0, -W), new THREE.Vector3(W, 0.6, W));
      const steps = 240;
      let late = 0, lateMax = 0, lateAbs = 0, cnt = 0, lateKE = 0, pe = 0;
      const t = performance.now();
      for (let k = 0; k < steps; k++) {
        f.step(dt);
        if (k >= steps / 2) {
          const s = f.measure();
          late += s.meanError; lateAbs += s.meanAbsDeviation; lateMax = Math.max(lateMax, s.maxError); lateKE += s.kinetic; pe += s.potential; cnt++;
        }
      }
      const ms = (performance.now() - t) / steps;
      const s = f.measure();
      const restRatio = lateKE / Math.max(1e-9, pe); // kinetic / potential energy while the column should be at rest
      column[`${variant}${it}`] = { mean: late / cnt, abs: lateAbs / cnt, max: lateMax, rho: s.meanDensity, ms, restRatio, finite: s.finite };
      log(`  resting column ${variant.padEnd(11)} ${String(it).padStart(2)} it: late mean err ${fmt(late / cnt, 2)} mean |rho-1| ${fmt(lateAbs / cnt, 2)} max ${lateMax.toFixed(3)} mean rho ${s.meanDensity.toFixed(4)} KE/PE ${fmt(restRatio, 1)} ${ms.toFixed(1)} ms/step`);
      assert.ok(s.finite, `${variant} ${it}: NaN`);
    }
  }
  for (const it of [2, 4, 8]) {
    const c = (v) => column[`${v}${it}`];
    assert.ok(c("ipbf").abs < 0.05 && c("ipbf").max < 0.25, `IPBF ${it} it: density must stay bounded (|rho-1| ${c("ipbf").abs}, max ${c("ipbf").max})`);
    assert.ok(c("ipbf").abs < c("pbf").abs && c("ipbf").max < c("pbf").max, `IPBF must keep a lower mean |rho-1| and max density error than PBF at ${it} iterations`);
    assert.ok(c("ipbf").restRatio < 0.02, `IPBF ${it} it: the column must come to rest (KE/PE ${c("ipbf").restRatio})`);
    assert.ok(c("ipbf-nodamp").restRatio > 3 * c("ipbf").restRatio, `control: without damping the IPBF column must keep moving (${it} it)`);
    assert.ok(c("ipbf").ms < 1.5 * c("pbf").ms, `IPBF cost per step must stay comparable to PBF (${c("ipbf").ms} vs ${c("pbf").ms} ms)`);
  }
  const ndWins = [2, 4, 8].filter((it) => column[`ipbf-nodamp${it}`].abs < column[`pbf${it}`].abs);
  pass(`resting column (dt=1/120): mean |rho-1| IPBF/PBF at 2/4/8 it = ${ratios((k) => column[`ipbf${k}`].abs, (k) => column[`pbf${k}`].abs, [2, 4, 8])}, max err IPBF/PBF = ${ratios((k) => column[`ipbf${k}`].max, (k) => column[`pbf${k}`].max, [2, 4, 8])}; control WITHOUT damping: |rho-1| IPBF/PBF = ${ratios((k) => column[`ipbf-nodamp${k}`].abs, (k) => column[`pbf${k}`].abs, [2, 4, 8])} (undamped IPBF beats PBF only at ${ndWins.join("/") || "no"} iterations, so the 4/8-iteration advantage comes from the damping) and never settles (KE/PE ${[2, 4, 8].map((k) => fmt(column[`ipbf-nodamp${k}`].restRatio, 1)).join("/")} vs damped ${[2, 4, 8].map((k) => fmt(column[`ipbf${k}`].restRatio, 1)).join("/")}, PBF ${[2, 4, 8].map((k) => fmt(column[`pbf${k}`].restRatio, 1)).join("/")}); DFSPH |rho-1| ${[2, 4, 8].map((k) => fmt(column[`dfsph${k}`].abs, 1)).join("/")}`);

  // 2c. Time-step sweep (paper Fig. 6): dam break in a spherical bowl, 2 iterations, 2 s of simulation.
  //     "Stable" requires a finite state AND a bounded late density deviation (mean |rho-1| < 0.1), so a collapsed,
  //     velocity-damped fluid does not count as stable.
  const STABLE_ABS = 0.1;
  const bowl = TubeMapShape.sphere(new THREE.Vector3(0, 0.45, 0), 0.45, { inside: true });
  const sweep = {};
  const DTS = [120, 60, 30, 15];
  const SW = ["pbf", "ipbf", "ipbf-nodamp"];
  for (const dd of DTS) {
    const dtS = 1 / dd;
    for (const variant of SW) {
      const f = fluid(variant, 2, { boundaries: [new TubeMapBoundary({ supportRadius: h, shapes: [bowl] })] });
      f.addBlock(new THREE.Vector3(-0.4, 0.02, -0.2), new THREE.Vector3(0, 0.5, 0.2), { filter: (x, y, z) => bowl.signedDistance(x, y, z) > 1.5 * r });
      const steps = Math.round(2 / dtS);
      let vmax = 0, pen = 0, finite = true, lateKE = 0, cnt = 0, lateAbs = 0, lateErr = 0;
      for (let k = 0; k < steps; k++) {
        f.step(dtS);
        const s = f.measure();
        if (!s.finite) { finite = false; break; }
        vmax = Math.max(vmax, s.maxSpeed); pen += s.penetrations;
        if (k >= steps * 0.75) { lateKE += s.kinetic; lateAbs += s.meanAbsDeviation; lateErr += s.meanError; cnt++; }
      }
      const res = { finite, vmax, pen, lateKE: lateKE / cnt, lateAbs: lateAbs / cnt, lateErr: lateErr / cnt };
      res.stable = finite && res.lateAbs < STABLE_ABS;
      sweep[`${variant}@${dd}`] = res;
      log(`  dt sweep dt=1/${String(dd).padEnd(3)} ${variant.padEnd(11)}: finite ${finite} stable ${res.stable} late mean |rho-1| ${fmt(res.lateAbs, 2)} late compression err ${fmt(res.lateErr, 2)} peak speed ${vmax.toFixed(2)} m/s late KE ${res.lateKE.toFixed(2)} J penetrations ${pen}`);
    }
  }
  for (const key of Object.keys(sweep)) assert.ok(sweep[key].finite, `${key} produced NaN`);
  assert.ok(sweep["ipbf@120"].stable && sweep["ipbf@60"].stable, "IPBF must be stable (bounded density) at dt = 1/120 and 1/60 with 2 iterations");
  const maxStable = (v) => { let best = null; for (const dd of DTS) if (sweep[`${v}@${dd}`].stable) best = dd; return best ? `1/${best}` : "none"; };
  const bothStable = DTS.filter((dd) => sweep[`pbf@${dd}`].stable && sweep[`ipbf-nodamp@${dd}`].stable);
  pass(`time-step sweep (2 iterations, dt*sqrt(g/h) = ${DTS.map((d) => (Math.sqrt(9.81 / h) / d).toFixed(2)).join("/")}; stable = finite and late mean |rho-1| < ${STABLE_ABS}): largest stable dt PBF ${maxStable("pbf")}, IPBF ${maxStable("ipbf")}, IPBF without damping ${maxStable("ipbf-nodamp")} — IPBF does NOT extend the stable range beyond PBF here: at dt >= 1/30 it stays finite but over-compresses (late |rho-1| ${DTS.slice(2).map((d) => fmt(sweep[`ipbf@${d}`].lateAbs, 1)).join("/")} vs PBF ${DTS.slice(2).map((d) => fmt(sweep[`pbf@${d}`].lateAbs, 1)).join("/")}); where both are stable (dt = ${bothStable.map((d) => `1/${d}`).join(", ")}) undamped-IPBF/PBF peak speed = ${bothStable.map((d) => (sweep[`ipbf-nodamp@${d}`].vmax / sweep[`pbf@${d}`].vmax).toFixed(2)).join("/")}, late KE = ${bothStable.map((d) => (sweep[`ipbf-nodamp@${d}`].lateKE / sweep[`pbf@${d}`].lateKE).toFixed(2)).join("/")} (damped IPBF late KE ${bothStable.map((d) => (sweep[`ipbf@${d}`].lateKE / sweep[`pbf@${d}`].lateKE).toFixed(2)).join("/")})`);

  // 2d. Compressed-ball stress test (paper Fig. 5): 5x rest density, 3 iterations, dt = 1/120.
  const stress = {};
  for (const variant of ["pbf", "dfsph", "ipbf", "ipbf-nodamp"]) {
    const f = fluid(variant, 3, { divergenceIterations: 3, maxNeighbors: 512, boundaries: [boxBoundary(0.6)] });
    f.addBall(new THREE.Vector3(0, 0.3, 0), 0.12, { compression: 5 });
    let vmax = 0, keMax = 0, finite = true;
    for (let k = 0; k < 60; k++) { f.step(1 / 120); const s = f.measure(); if (!s.finite) { finite = false; break; } vmax = Math.max(vmax, s.maxSpeed); keMax = Math.max(keMax, s.kinetic); }
    const s = f.measure();
    stress[variant] = { vmax, keMax, finite, rho: s.meanDensity, err: s.meanError, max: s.maxError };
    log(`  compressed ball 5x (${f.count} particles) ${variant.padEnd(11)}: finite ${finite} peak speed ${vmax.toFixed(1)} m/s peak KE ${keMax.toFixed(0)} J final mean rho ${s.meanDensity.toFixed(3)} compression err mean ${fmt(s.meanError, 2)} max ${s.maxError.toFixed(3)}`);
  }
  for (const v of ["ipbf", "ipbf-nodamp"]) {
    assert.ok(stress[v].finite && stress[v].err < 0.01 && stress[v].max < 0.1, `${v}: must recover from 5x compression to a bounded density`);
    assert.ok(stress[v].vmax < stress.pbf.vmax && stress[v].vmax < stress.dfsph.vmax, `${v}: must recover from 5x compression with a lower peak speed than PBF and DFSPH`);
  }
  pass(`compressed-ball stress (all recover to compression err < ${fmt(Math.max(stress.ipbf.err, stress["ipbf-nodamp"].err, stress.pbf.err), 1)}): peak speed IPBF ${stress.ipbf.vmax.toFixed(1)} / undamped ${stress["ipbf-nodamp"].vmax.toFixed(1)} m/s vs PBF ${stress.pbf.vmax.toFixed(1)} vs DFSPH ${stress.dfsph.vmax.toFixed(1)}; IPBF final mean rho ${stress.ipbf.rho.toFixed(2)} (undamped ${stress["ipbf-nodamp"].rho.toFixed(2)}) vs PBF ${stress.pbf.rho.toFixed(2)}, DFSPH ${stress.dfsph.rho.toFixed(2)} (lower = more particles scattered)`);
}

// ---------------------------------------------------------------------------------------------------------
// 3. Dam break in a curved mesh container (Tube Maps on a triangle mesh) vs boundary particles
// ---------------------------------------------------------------------------------------------------------
{
  const geometry = createBowlGeometry({ radius: 0.5, height: 1.0, segments: 48, rings: 24 });
  const shape = TubeMapShape.mesh(geometry);
  const direct = new TubeMapBoundary({ supportRadius: h, shapes: [shape] });
  // Baked tube map (reference pipeline for static solids): must agree with the direct closed form.
  const grid = new TubeMapGrid(direct, { min: new THREE.Vector3(-0.56, -0.06, -0.56), max: new THREE.Vector3(0.56, 1.06, 0.56), cellSize: h / 3 });
  {
    const rngG = createSeededRng(5);
    const a = {}, b = {};
    let maxRho = 0, maxDist = 0, n = 0;
    while (n < 400) {
      const x = (rngG() - 0.5) * 0.95, y = rngG() * 0.9, z = (rngG() - 0.5) * 0.95;
      if (shape.signedDistance(x, y, z) < 0) continue;
      direct.evaluate(x, y, z, a); grid.evaluate(x, y, z, b);
      maxRho = Math.max(maxRho, Math.abs(a.rho - b.rho)); maxDist = Math.max(maxDist, Math.abs(a.dist - b.dist)); n++;
    }
    log(`  baked tube map grid: ${grid.nodeCount} nodes in ${grid.bakeMs.toFixed(0)} ms, max |rho diff| vs direct ${fmt(maxRho, 2)}, max |dist diff| ${fmt(maxDist, 2)} m (cell ${(h / 3).toFixed(4)})`);
    assert.ok(maxRho < 0.1 && maxDist < h / 3, "baked tube map must agree with the direct closed form");
  }
  const results = {};
  for (const mode of ["tube", "grid", "particles"]) {
    const boundary = mode === "tube" ? direct : mode === "grid" ? grid
      : ParticleBoundary.sampleShape(shape, { spacing: 2 * r, min: new THREE.Vector3(-0.55, -0.05, -0.55), max: new THREE.Vector3(0.55, 1.05, 0.55), supportRadius: h });
    const f = fluid("ipbf", 4, { boundaries: [boundary] });
    f.addBlock(new THREE.Vector3(-0.45, 0.05, -0.2), new THREE.Vector3(-0.05, 0.6, 0.2), { filter: (x, y, z) => shape.signedDistance(x, y, z) > 1.5 * r });
    const dt = 1 / 120, steps = 180;
    let pen = 0, minD = Infinity, wallRho = 0, cnt = 0, finite = true;
    const t = performance.now();
    for (let k = 0; k < steps; k++) {
      f.step(dt);
      const s = f.measure();
      if (!s.finite) { finite = false; break; }
      pen += s.penetrations; minD = Math.min(minD, s.minDistance);
      if (k >= steps / 2) { wallRho += s.wallMeanDensity; cnt++; }
    }
    const s = f.measure();
    results[mode] = { pen, minD, wallRho: wallRho / cnt, finite, ms: (performance.now() - t) / steps, maxErr: s.maxError, meanErr: s.meanError };
    log(`  mesh bowl dam break (${f.count} particles, ${mode}${mode === "particles" ? ` x${boundary.count}` : ""}): finite ${finite} penetrations ${pen} min wall distance ${minD.toFixed(4)} m late wall mean rho ${(wallRho / cnt).toFixed(4)} final mean err ${fmt(s.meanError, 2)} max err ${s.maxError.toFixed(3)} ${((performance.now() - t) / steps).toFixed(1)} ms/step (incl. metrics)`);
  }
  for (const mode of ["tube", "grid"]) {
    assert.ok(results[mode].finite && results[mode].pen === 0 && results[mode].minD >= -1e-6, `tube-map bowl (${mode}): no particle may penetrate the mesh container`);
    assert.ok(Math.abs(results[mode].wallRho - 1) < 0.05, `tube-map bowl (${mode}): near-wall density must stay within 5% of rest (${results[mode].wallRho})`);
  }
  pass(`mesh bowl dam break with Tube Maps: 0 penetrations (direct and baked grid), min wall distance ${results.tube.minD.toFixed(4)} / ${results.grid.minD.toFixed(4)} m, late wall density ${results.tube.wallRho.toFixed(4)} / ${results.grid.wallRho.toFixed(4)} rho0 (boundary particles: ${results.particles.pen} penetrations, wall density ${results.particles.wallRho.toFixed(4)})`);
}

// ---------------------------------------------------------------------------------------------------------
// 4. Lab page smoke check
// ---------------------------------------------------------------------------------------------------------
{
  const lab = await withHarnessPage(async (page, ctx) => {
    await page.goto(`${ctx.baseUrl}/examples/particle-fluid-lab-3d.html?qa=1`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__EXAMPLE__ && window.__EXAMPLE__.ready === true, null, { timeout: 90000 });
    const info = await page.evaluate(async () => {
      const ex = window.__EXAMPLE__;
      for (let i = 0; i < 20; i++) ex.stepOnce();
      ex.render();
      const gl = ex.renderer.getContext();
      const w = gl.drawingBufferWidth, hh = gl.drawingBufferHeight;
      const px = new Uint8Array(w * hh * 4);
      gl.readPixels(0, 0, w, hh, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let lit = 0;
      for (let i = 0; i < px.length; i += 16) if (px[i] + px[i + 1] + px[i + 2] > 60) lit++;
      return { litFraction: lit / (px.length / 16), particles: ex.fluid.count, stats: ex.lastStats, solver: ex.fluid.solver, boundary: ex.boundaryMode };
    });
    ctx.assertNoErrors("particle-fluid-lab-3d");
    return info;
  }, { width: 320, height: 240 });
  log(`  lab page: ${lab.particles} particles, solver ${lab.solver}, boundary ${lab.boundary}, lit fraction ${lab.litFraction.toFixed(3)}, mean err ${fmt(lab.stats?.meanError ?? NaN, 2)}`);
  assert.ok(lab.litFraction > 0.05, "lab canvas must not be blank");
  assert.ok(lab.particles > 100, "lab must simulate particles");
  pass(`lab page renders (${lab.particles} particles, ${(lab.litFraction * 100).toFixed(1)}% lit pixels, no console errors)`);
}

log(`PASS particle fluids: all checks in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
