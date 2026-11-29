// Volumes (TODO V5 Jackknife transmittance, V4 Gabor Fields + BV5 Gaussian-mixture baseline, 0.5 density sequences).
// CPU: jackknife vs naive transmittance bias on random heterogeneous 1D media at equal sample count, unbiasedness on
// normal optical-depth inputs, MIS-weight bias; Gabor vs Gaussian mixture fit at equal primitive budget; closed-form
// Gabor line integrals vs quadrature. GPU: GLSL estimators == JS, low-step render vs high-step reference, density
// sequence blending vs CPU lerp, Gabor field optical depth vs CPU, LOD primitive counts / aliasing / flicker /
// transition continuity, stochastic frequency + orientation selection.
import assert from "node:assert/strict";
import * as THREE from "three";
import { withHarnessPage } from "./browser.mjs";
import {
  naiveTransmittance,
  jackknifeTransmittance,
  naiveMisWeight,
  jackknifeMisWeight,
  estimateOpticalDepths1D,
  buildVarianceAwareSegments,
} from "../../packages/action-3d/VolumeRaymarcher.js";
import { GaborKernelMixture, fitKernelMixture } from "../../packages/action-3d/GaborFieldVolume.js";
import { createSeededRng } from "../../packages/action-3d/InstancedScatter.js";

const t0 = performance.now();
const rng = createSeededRng(20251215);

function gaussRandom(r) {
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, r()))) * Math.cos(2 * Math.PI * r());
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Random heterogeneous 1D media: bias at equal sample count (naive N samples vs jackknife 2 x N/2).
// ---------------------------------------------------------------------------------------------------------------
function randomMedium(r) {
  const bumps = [];
  const nb = 3 + Math.floor(r() * 6);
  for (let i = 0; i < nb; i++) bumps.push([r(), 0.02 + 0.08 * r(), 1 + 9 * r()]);
  const base = 0.3 * r();
  const fr = 10 + 30 * r(), ph = r() * 6.28, am = r();
  const f = (t) => {
    let d = base + am * Math.max(0, Math.sin(fr * t + ph));
    for (const [c, w, a] of bumps) d += a * Math.exp(-0.5 * ((t - c) / w) ** 2);
    return d;
  };
  let tau = 0;
  const Q = 20000;
  for (let i = 0; i < Q; i++) tau += f((i + 0.5) / Q) / Q;
  return { f, tau };
}

const MEDIA = 40, TRIALS = 3000, BUDGET = 8;
const taus = new Float64Array(2);
const stats = { naive: 0, jack: 0, naiveVA: 0, jackVA: 0, seNaive: 0, seJack: 0 };
let sumT = 0;
const negCtrl = { naive: 0, jack: 0 };
for (let m = 0; m < MEDIA; m++) {
  const { f, tau } = randomMedium(rng);
  const T = Math.exp(-tau);
  sumT += T;
  const seg = buildVarianceAwareSegments(f, 1, 8, 48);
  let sn = 0, sj = 0, snv = 0, sjv = 0, qn = 0, qj = 0;
  for (let k = 0; k < TRIALS; k++) {
    estimateOpticalDepths1D(f, 1, BUDGET, 1, rng, taus);
    const a = naiveTransmittance(taus[0]);
    estimateOpticalDepths1D(f, 1, BUDGET / 2, 2, rng, taus);
    const b = jackknifeTransmittance(taus[0], taus[1]);
    estimateOpticalDepths1D(f, 1, BUDGET, 1, rng, taus, seg);
    snv += naiveTransmittance(taus[0]);
    estimateOpticalDepths1D(f, 1, BUDGET / 2, 2, rng, taus, seg);
    sjv += jackknifeTransmittance(taus[0], taus[1]);
    sn += a; sj += b; qn += a * a; qj += b * b;
  }
  stats.naive += Math.abs(sn / TRIALS - T);
  stats.jack += Math.abs(sj / TRIALS - T);
  stats.naiveVA += Math.abs(snv / TRIALS - T);
  stats.jackVA += Math.abs(sjv / TRIALS - T);
  stats.seJack += Math.sqrt(Math.max(0, qj / TRIALS - (sj / TRIALS) ** 2) / TRIALS);
}
// Negative control: homogeneous medium (zero optical-depth variance) -> neither estimator is biased.
{
  const f = () => 1.7;
  for (let k = 0; k < 200; k++) {
    estimateOpticalDepths1D(f, 1, BUDGET, 1, rng, taus);
    negCtrl.naive = Math.max(negCtrl.naive, Math.abs(naiveTransmittance(taus[0]) - Math.exp(-1.7)));
    estimateOpticalDepths1D(f, 1, BUDGET / 2, 2, rng, taus);
    negCtrl.jack = Math.max(negCtrl.jack, Math.abs(jackknifeTransmittance(taus[0], taus[1]) - Math.exp(-1.7)));
  }
}
for (const k of ["naive", "jack", "naiveVA", "jackVA", "seJack"]) stats[k] /= MEDIA;
const biasRatio = stats.naive / stats.jack;
const biasRatioVA = stats.naiveVA / stats.jackVA;
assert.ok(biasRatio > 4, `jackknife bias ratio ${biasRatio}`);
assert.ok(biasRatioVA > 4, `jackknife (variance-aware) bias ratio ${biasRatioVA}`);
assert.ok(stats.jack < 3 * stats.seJack + 1e-4, `jackknife bias ${stats.jack} vs MC error ${stats.seJack}`);
assert.ok(negCtrl.naive < 1e-12 && negCtrl.jack < 1e-12, "homogeneous negative control must be exact");
console.log(`PASS jackknife bias, ${MEDIA} random 1D media x ${TRIALS} trials, ${BUDGET} samples each (mean T ${(sumT / MEDIA).toFixed(3)}): ` +
  `equidistant-jittered |bias| naive ${stats.naive.toExponential(2)} vs jackknife ${stats.jack.toExponential(2)} (ratio ${biasRatio.toFixed(1)}x, MC s.e. ${stats.seJack.toExponential(1)}); ` +
  `variance-aware IS naive ${stats.naiveVA.toExponential(2)} vs jackknife ${stats.jackVA.toExponential(2)} (ratio ${biasRatioVA.toFixed(1)}x); homogeneous control err ${negCtrl.naive.toExponential(1)}/${negCtrl.jack.toExponential(1)}`);

// ---------------------------------------------------------------------------------------------------------------
// 2. Synthetic normal optical depths: jackknife is unbiased (UMVU), naive is biased by exp(sigma^2 / 2).
// ---------------------------------------------------------------------------------------------------------------
{
  const cases = [[1, 0.3], [2, 0.6], [0.5, 0.9], [3, 1.0]];
  const R = 400000;
  const rows = [];
  for (const [mu, sigma] of cases) {
    let sn = 0, sj = 0, qj = 0, sm = 0, smn = 0;
    const T = Math.exp(-mu);
    for (let k = 0; k < R; k++) {
      const a = mu + sigma * gaussRandom(rng), b = mu + sigma * gaussRandom(rng);
      const c = mu + (sigma / Math.SQRT2) * gaussRandom(rng); // naive: one estimate with the pooled budget (variance sigma^2 / 2)
      const j = jackknifeTransmittance(a, b);
      sj += j; qj += j * j;
      sn += naiveTransmittance(c);
      // MIS weight T / (T + 0.5) (kappa = 1, p_equi = 0.5)
      sm += jackknifeMisWeight(a, b, 1, 0, 1, 0.5);
      smn += naiveMisWeight(c, 1, 0, 1, 0.5);
    }
    const mj = sj / R, se = Math.sqrt((qj / R - mj * mj) / R);
    const zJ = Math.abs(mj - T) / se, zN = Math.abs(sn / R - T) / se;
    const W = T / (T + 0.5);
    rows.push({ mu, sigma, zJ, zN, misJ: Math.abs(sm / R - W), misN: Math.abs(smn / R - W) });
    assert.ok(zJ < 4.5, `jackknife biased on normal inputs mu=${mu} sigma=${sigma}: z=${zJ}`);
    assert.ok(zN > 10, `naive should be detectably biased mu=${mu} sigma=${sigma}: z=${zN}`);
    assert.ok(Math.abs(sm / R - W) < Math.abs(smn / R - W), "jackknife MIS weight must have lower bias than naive");
  }
  console.log(`PASS unbiased on normal inputs (${R} pairs/case): ` + rows.map((r) =>
    `mu=${r.mu},s=${r.sigma}: jackknife z=${r.zJ.toFixed(2)} naive z=${r.zN.toFixed(0)} | MIS |bias| ${r.misJ.toExponential(1)} vs ${r.misN.toExponential(1)}`).join("; "));
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Gabor kernels: closed-form segment integral (eq. 9) vs quadrature; Gabor vs Gaussian mixture at equal budget.
// ---------------------------------------------------------------------------------------------------------------
{
  const m = new GaborKernelMixture(8);
  let maxErr = 0, maxV = 0;
  for (let k = 0; k < 60; k++) {
    const i = m.add({
      position: [rng() - 0.5, rng() - 0.5, rng() - 0.5],
      scale: [0.1 + 0.3 * rng(), 0.1 + 0.3 * rng(), 0.1 + 0.3 * rng()],
      rotation: new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 6, rng() * 6, rng() * 6)).toArray(),
      frequency: k % 4 ? 0.3 + 2.5 * rng() : 0,
      amplitude: 1,
    });
    const o = [-1.5 - rng(), rng() * 2 - 1, rng() * 2 - 1];
    const d = new THREE.Vector3(1 + rng(), rng() - 0.5, rng() - 0.5).normalize();
    const a = rng() * 1.5, b = a + rng() * 2;
    const an = m.segmentIntegral(i, o[0], o[1], o[2], d.x, d.y, d.z, a, b);
    let s = 0;
    const N = 8000, h = (b - a) / N;
    for (let j = 0; j < N; j++) {
      const t = a + (j + 0.5) * h;
      s += m.kernelValue(i, o[0] + d.x * t, o[1] + d.y * t, o[2] + d.z * t) * h;
    }
    maxErr = Math.max(maxErr, Math.abs(an - s));
    maxV = Math.max(maxV, Math.abs(s));
  }
  assert.ok(maxErr < 2e-5 * Math.max(1, maxV), `Gabor segment integral error ${maxErr}`);

  // Equal primitive budget fit of a detailed density grid (smooth envelope x oriented fine waves).
  const n = 24, data = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const px = -1 + (x + 0.5) * 2 / n, py = -1 + (y + 0.5) * 2 / n, pz = -1 + (z + 0.5) * 2 / n;
        const r2 = (px * px + py * py * 1.6 + pz * pz) / 0.45;
        const env = Math.exp(-0.5 * r2 * r2);
        data[x + n * (y + n * z)] = env * (0.55 + 0.45 * Math.cos(9 * (0.8 * px + 0.5 * py + 0.3 * pz) + 2 * Math.sin(3 * pz)));
      }
  const target = { data, resolution: n, min: -1, max: 1 };
  // Equal-budget baselines: signed residual Gaussians (can subtract, like the Gabor residual) and non-negative
  // residual Gaussians (a pure density mixture as in Condor et al. 2025).
  const gauss = fitKernelMixture(target, { count: 96, gaborCount: 72, gabor: false, signedResidual: true, rng: createSeededRng(3) });
  const gaussPos = fitKernelMixture(target, { count: 96, gaborCount: 72, gabor: false, signedResidual: false, rng: createSeededRng(3) });
  const gab = fitKernelMixture(target, { count: 96, gaborCount: 72, gabor: true, rng: createSeededRng(3) });
  // Detail metric: energy of the high-pass band (target minus its blur) that each fit reproduces.
  const hp = (arr) => {
    const out = new Float32Array(arr.length);
    for (let z = 0; z < n; z++)
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          let s = 0, c = 0;
          for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy, zz = z + dz;
            if (xx < 0 || yy < 0 || zz < 0 || xx >= n || yy >= n || zz >= n) continue;
            s += arr[xx + n * (yy + n * zz)]; c++;
          }
          out[x + n * (y + n * z)] = arr[x + n * (y + n * z)] - s / c;
        }
    return out;
  };
  const hT = hp(data), hG = hp(gauss.model), hB = hp(gab.model);
  let eT = 0, eG = 0, eB = 0;
  for (let i = 0; i < hT.length; i++) { eT += hT[i] ** 2; eG += (hG[i] - hT[i]) ** 2; eB += (hB[i] - hT[i]) ** 2; }
  const detailG = 1 - eG / eT, detailB = 1 - eB / eT;
  // Negative control: a fit with no residual kernels at all reproduces (almost) none of the detail.
  const baseOnly = fitKernelMixture(target, { count: 24, gaborCount: 0, gabor: false, rng: createSeededRng(3), iterations: [120, 0, 0] });
  const hN = hp(baseOnly.model);
  let eN = 0;
  for (let i = 0; i < hT.length; i++) eN += (hN[i] - hT[i]) ** 2;
  const detailN = 1 - eN / eT;
  assert.ok(gab.psnr > gauss.psnr + 2, `Gabor PSNR ${gab.psnr} vs signed-Gaussian ${gauss.psnr}`);
  assert.ok(gauss.psnr > gaussPos.psnr, "signed residual Gaussians must beat non-negative ones (baseline sanity)");
  assert.ok(eB < 0.5 * eG, `Gabor high-pass error ${eB} vs Gaussian ${eG}`);
  assert.ok(detailN < detailG, `base-only control ${detailN}`);
  console.log(`PASS Gabor kernels: closed-form line integral vs quadrature max err ${maxErr.toExponential(1)} (|tau|<=${maxV.toFixed(2)}); ` +
    `equal budget 96 kernels (24 base + 72 residual) on ${n}^3 grid: PSNR Gabor ${gab.psnr.toFixed(2)} dB vs signed Gaussians ${gauss.psnr.toFixed(2)} dB ` +
    `(+${(gab.psnr - gauss.psnr).toFixed(2)} dB; non-negative Gaussians ${gaussPos.psnr.toFixed(2)} dB), ` +
    `high-pass detail captured ${(100 * detailG).toFixed(1)}% (signed Gaussians) vs ${(100 * detailB).toFixed(1)}% (Gabor) (high-pass error ${(eG / eB).toFixed(1)}x lower; base-only control ${(100 * detailN).toFixed(1)}%)`);
}

// ---------------------------------------------------------------------------------------------------------------
// GPU
// ---------------------------------------------------------------------------------------------------------------
const gpu = await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async () => {
    const THREE = await import("three");
    const { FullScreenQuad } = await import("three/addons/postprocessing/Pass.js");
    const VR = await import("/packages/action-3d/VolumeRaymarcher.js");
    const GF = await import("/packages/action-3d/GaborFieldVolume.js");
    const { createSeededRng } = await import("/packages/action-3d/InstancedScatter.js");
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c") });
    renderer.setPixelRatio(1);
    const res = {};
    const quadVS = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
    const readRT = (rt) => {
      const b = new Float32Array(rt.width * rt.height * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, b);
      return b;
    };

    // ---- GLSL estimators == JS -----------------------------------------------------------------------------
    {
      const N = 32, rng = createSeededRng(11);
      const inp = new Float32Array(N * N * 4);
      for (let i = 0; i < N * N; i++) { inp[i * 4] = rng() * 6; inp[i * 4 + 1] = rng() * 6; inp[i * 4 + 2] = 0.1 + rng() * 3; inp[i * 4 + 3] = 0.05 + rng() * 2; }
      const tex = new THREE.DataTexture(inp, N, N, THREE.RGBAFormat, THREE.FloatType);
      tex.needsUpdate = true;
      const rt = new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType });
      const q = new FullScreenQuad(new THREE.ShaderMaterial({
        uniforms: { uIn: { value: tex } },
        vertexShader: quadVS,
        fragmentShader: `precision highp float; uniform sampler2D uIn; varying vec2 vUv;
          ${VR.VOLUME_ESTIMATOR_GLSL}
          void main() { vec4 x = texelFetch(uIn, ivec2(gl_FragCoord.xy), 0);
            gl_FragColor = vec4(naiveTransmittance(x.x), jackknifeTransmittance(x.x, x.y), naiveMisWeight(x.x, vec2(x.z, 0.0), vec2(x.z, x.w)), jackknifeMisWeight(x.x, x.y, vec2(x.z, 0.0), vec2(x.z, x.w))); }`,
      }));
      renderer.setRenderTarget(rt);
      q.render(renderer);
      const g = readRT(rt);
      const maxErrs = [0, 0, 0, 0], relErrs = [0, 0, 0, 0];
      for (let i = 0; i < N * N; i++) {
        const [a, b, k, p] = [inp[i * 4], inp[i * 4 + 1], inp[i * 4 + 2], inp[i * 4 + 3]];
        const ref = [VR.naiveTransmittance(a), VR.jackknifeTransmittance(a, b), VR.naiveMisWeight(a, k, 0, k, p), VR.jackknifeMisWeight(a, b, k, 0, k, p)];
        for (let c = 0; c < 4; c++) {
          const e = Math.abs(g[i * 4 + c] - ref[c]);
          maxErrs[c] = Math.max(maxErrs[c], e);
          relErrs[c] = Math.max(relErrs[c], e / Math.max(1e-3, Math.abs(ref[c])));
        }
      }
      res.glslMaxErrs = maxErrs;
      res.glslRelErrs = relErrs;
      const maxErr = Math.max(...maxErrs);
      res.glslMaxErr = maxErr;
      // Negative control: a perturbed estimator (no cosine) differs measurably from the jackknife.
      let ctrl = 0;
      for (let i = 0; i < N * N; i++) ctrl = Math.max(ctrl, Math.abs(Math.exp(-0.5 * (inp[i * 4] + inp[i * 4 + 1])) - g[i * 4 + 1]));
      res.glslCtrl = ctrl;
      q.dispose(); rt.dispose(); tex.dispose();
    }

    // ---- density sequence playback: shader blend == CPU lerp ------------------------------------------------
    const frames = VR.bakeSmokeSequence({ frames: 4, size: 24, rng: createSeededRng(5) });
    {
      const vr = new VR.VolumeRaymarcher({ density: frames, fps: 8, loop: true, densityScale: 3 });
      vr.update(0.3); // t = 0.3 s * 8 fps = 2.4 -> frames 2, 3, blend 0.4
      const N = 16, rng = createSeededRng(9);
      const pts = new Float32Array(N * N * 4);
      for (let i = 0; i < N * N; i++) { pts[i * 4] = rng() - 0.5; pts[i * 4 + 1] = rng() - 0.5; pts[i * 4 + 2] = rng() - 0.5; }
      const tex = new THREE.DataTexture(pts, N, N, THREE.RGBAFormat, THREE.FloatType);
      tex.needsUpdate = true;
      const rt = new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType });
      const q = new FullScreenQuad(new THREE.ShaderMaterial({
        uniforms: { ...vr.uniforms, uPts: { value: tex } },
        vertexShader: quadVS,
        fragmentShader: `precision highp float; precision highp sampler3D; uniform sampler2D uPts; varying vec2 vUv;
          ${VR.VOLUME_DENSITY_GLSL}
          void main() { vec3 p = texelFetch(uPts, ivec2(gl_FragCoord.xy), 0).xyz; gl_FragColor = vec4(volumeDensity(p), 0.0, 0.0, 1.0); }`,
      }));
      const measure = () => {
        renderer.setRenderTarget(rt);
        q.render(renderer);
        const g = readRT(rt);
        let maxErr = 0, maxDiffFrames = 0, maxV = 0;
        const k = vr.frameIndex, k1 = (k + 1) % frames.length, w = vr.uniforms.uBlend.value;
        for (let i = 0; i < N * N; i++) {
          const u = pts[i * 4] + 0.5, v = pts[i * 4 + 1] + 0.5, s = pts[i * 4 + 2] + 0.5;
          const a = VR.sampleDensityTexture(frames[k], u, v, s), b = VR.sampleDensityTexture(frames[k1], u, v, s);
          const ref = (a + (b - a) * w) * 3;
          maxErr = Math.max(maxErr, Math.abs(g[i * 4] - ref));
          maxDiffFrames = Math.max(maxDiffFrames, Math.abs(a - b) * 3 * Math.min(w, 1 - w));
          maxV = Math.max(maxV, ref);
        }
        return { k, w, maxErr, maxDiffFrames, maxV };
      };
      res.seqA = measure();
      vr.update(0.3); // t = 0.6 -> 4.8 -> wraps to frames 0, 1, blend 0.8
      res.seqB = measure();
      q.dispose(); rt.dispose(); tex.dispose(); vr.dispose();
    }

    // ---- optical-depth estimator on texture volumes vs CPU quadrature (DDA regression + variance-aware path) ------
    // 22^3 textures (not a multiple of brickSize 4 -> clipped last brick), two frames blended at w = 0.4, +0.35 offset
    // so every brick has a non-zero minimum control. Axis-aligned directions exercise exactly-zero components.
    {
      const mkTex = (data, n) => {
        const t = new THREE.Data3DTexture(data, n, n, n);
        t.format = THREE.RedFormat; t.type = THREE.FloatType;
        t.minFilter = t.magFilter = THREE.LinearFilter;
        t.unpackAlignment = 1; t.needsUpdate = true;
        return t;
      };
      const n = 22;
      const raw = VR.bakeSmokeSequence({ frames: 2, size: n, rng: createSeededRng(13) });
      const fa = mkTex(raw[0].image.data.map((v) => v + 0.35), n), fb = mkTex(raw[1].image.data.map((v) => v + 0.35), n);
      const fc = mkTex(new Float32Array(n * n * n).fill(0.3), n);
      for (const t of raw) t.dispose();
      const SCALE = 3, W = 0.4, TRIALS = 64, CASES = 8;
      const dirs = [[0, 1, 0], [1, 1, 0], [0, 0, -1], [-1, 0, 0], [0, -1, 1], [1, 0, 0], [0.3, 0.8, -0.5], [-0.6, 0.2, 0.7]].map((d) => new THREE.Vector3(...d).normalize());
      const prng = createSeededRng(17);
      const pts = dirs.map(() => new THREE.Vector3(prng() - 0.5, prng() - 0.5, prng() - 0.5).multiplyScalar(0.8));
      const exitT = (p, d) => {
        let t = Infinity;
        for (const ax of ["x", "y", "z"]) if (d[ax] !== 0) t = Math.min(t, ((d[ax] > 0 ? 0.5 : -0.5) - p[ax]) / d[ax]);
        return t;
      };
      const exactTau = (p, d, texA, texB, w) => {
        const tm = exitT(p, d), Q = 2000;
        let s = 0;
        for (let q = 0; q < Q; q++) {
          const t = ((q + 0.5) / Q) * tm, x = p.x + d.x * t + 0.5, y = p.y + d.y * t + 0.5, z = p.z + d.z * t + 0.5;
          const a = VR.sampleDensityTexture(texA, x, y, z), b = VR.sampleDensityTexture(texB, x, y, z);
          s += (a + (b - a) * w) * SCALE;
        }
        return (s * tm) / Q;
      };
      const rt = new THREE.WebGLRenderTarget(TRIALS, CASES, { type: THREE.FloatType });
      const run = (frames, importanceSampling, K, N) => {
        const vr = new VR.VolumeRaymarcher({ density: frames, fps: 1, loop: false, densityScale: SCALE, importanceSampling });
        vr.update(W); // sequenceTime 0.4 s at 1 fps -> frames 0 -> 1, blend 0.4
        const src = vr.material.fragmentShader;
        const mat = new THREE.ShaderMaterial({
          uniforms: { ...vr.uniforms, uPts: { value: pts }, uDirs: { value: dirs }, uK: { value: K }, uN: { value: N } },
          vertexShader: "varying vec3 vOrigin; varying vec3 vPos; void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
          fragmentShader: src.slice(0, src.indexOf("void main()")) + `uniform vec3 uPts[${CASES}]; uniform vec3 uDirs[${CASES}]; uniform int uK; uniform int uN;
            void main() {
              int row = int(gl_FragCoord.y);
              uint seed = vrHashU(uint(gl_FragCoord.x) * 7919u + uint(row) * 104729u + 17u);
              vec3 p = uPts[row]; vec3 d = uDirs[row];
              float a, b; estimateOpticalDepth(p, d, vrBox(p, d).y, uN, uK, seed, a, b);
              gl_FragColor = vec4(a, b, vrBox(p, d).y, 1.0);
            }`,
        });
        const q = new FullScreenQuad(mat);
        renderer.setRenderTarget(rt);
        q.render(renderer);
        const g = readRT(rt);
        q.dispose(); mat.dispose(); vr.dispose();
        return g;
      };
      const summarize = (g, K, ref) => {
        let worstZ = 0, worstRel = 0, maxDev = 0;
        for (let r = 0; r < CASES; r++) {
          let s = 0, s2 = 0, m = 0;
          for (let x = 0; x < TRIALS; x++) for (let k = 0; k < K; k++) {
            const v = g[(r * TRIALS + x) * 4 + k];
            s += v; s2 += v * v; m++;
            maxDev = Math.max(maxDev, Math.abs(v - ref[r]));
          }
          const mean = s / m, se = Math.sqrt(Math.max(0, s2 / m - mean * mean) / m);
          worstZ = Math.max(worstZ, Math.abs(mean - ref[r]) / Math.max(se, 1e-4 * ref[r]));
          worstRel = Math.max(worstRel, Math.abs(mean - ref[r]) / ref[r]);
        }
        return { worstZ, worstRel, maxDev };
      };
      const refBlend = pts.map((p, i) => exactTau(p, dirs[i], fa, fb, W));
      const refA = pts.map((p, i) => exactTau(p, dirs[i], fa, fa, 0));
      const refConst = pts.map((p, i) => 0.3 * SCALE * exitT(p, dirs[i]));
      const gpuExit = run([fa, fb], true, 1, 4);
      let exitErr = 0;
      for (let r = 0; r < CASES; r++) exitErr = Math.max(exitErr, Math.abs(gpuExit[r * TRIALS * 4 + 2] - exitT(pts[r], dirs[r])));
      res.tauProbe = {
        exitErr,
        constIS: summarize(run([fc], true, 2, 4), 2, refConst),
        constEqui: summarize(run([fc], false, 2, 4), 2, refConst),
        isNaive: summarize(gpuExit, 1, refBlend),
        isJack: summarize(run([fa, fb], true, 2, 2), 2, refBlend),
        equiNaive: summarize(run([fa, fb], false, 1, 4), 1, refBlend),
        ctrlFrameA: summarize(gpuExit, 1, refA),
        tauRange: [Math.min(...refBlend), Math.max(...refBlend)],
      };
      rt.dispose(); fa.dispose(); fb.dispose(); fc.dispose();
    }

    // ---- low-sample render vs high-sample reference: naive vs jackknife at equal sample count -----------------
    // Animated-fbm smoke ball, sun + ambient (point-light MIS noise needs far more frames than this test affords;
    // the MIS-weight estimators are checked on the CPU above); 64 view samples, 4 density samples per light ray.
    // Run for equidistant jittered light rays and for variance-aware importance-sampled light rays.
    res.render = {};
    for (const importanceSampling of [false, true]) {
      const S = 24, FRAMES = 96;
      const rt = new THREE.WebGLRenderTarget(S, S, { type: THREE.FloatType });
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 50);
      camera.position.set(0.15, 0.1, 1.45);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      const vr = new VR.VolumeRaymarcher({ shape: "sphere", densityScale: 10, coverage: 0.7, noiseScale: 5, anisotropy: 0.2,
        ambient: new THREE.Color(0.05, 0.06, 0.08), importanceSampling });
      scene.add(vr.mesh);
      const accumulate = (frames) => {
        const acc = new Float64Array(S * S * 4);
        const singleFrames = [];
        for (let f = 0; f < frames; f++) {
          vr.update(0);
          renderer.setRenderTarget(rt);
          renderer.setClearColor(0x000000, 0);
          renderer.clear();
          renderer.render(scene, camera);
          const b = readRT(rt);
          for (let i = 0; i < b.length; i++) acc[i] += b[i];
          if (f < 4) singleFrames.push(b);
        }
        for (let i = 0; i < acc.length; i++) acc[i] /= frames;
        return { acc, singleFrames };
      };
      const mae = (a, b, ch) => { let s = 0; for (let i = 0; i < S * S; i++) for (const c of ch) s += Math.abs(a[i * 4 + c] - b[i * 4 + c]); return s / (S * S * ch.length); };
      // Mean signed error: transmittance bias shows up as a systematic offset (naive: T too high -> image too bright).
      const mse = (a, b, ch) => { let s = 0; for (let i = 0; i < S * S; i++) for (const c of ch) s += a[i * 4 + c] - b[i * 4 + c]; return s / (S * S * ch.length); };
      vr.setEstimator("naive");
      vr.setSteps(256, 128, 128);
      const ref = accumulate(16).acc;
      const out = {};
      for (const [name, steps, light, n] of [["naive", 64, 4, FRAMES], ["jackknife", 64, 4, FRAMES], ["naive64", 64, 64, 24]]) {
        vr.setEstimator(name === "jackknife" ? "jackknife" : "naive");
        vr.setSteps(steps, light, light);
        const t = performance.now();
        const { acc, singleFrames } = accumulate(n);
        out[name] = {
          ms: (performance.now() - t) / n,
          maeRGB: mae(acc, ref, [0, 1, 2]),
          biasRGB: mse(acc, ref, [0, 1, 2]),
          maeSingle: singleFrames.reduce((s, b) => s + mae(b, ref, [0, 1, 2]), 0) / singleFrames.length,
        };
      }
      let refMean = 0;
      for (let i = 0; i < S * S; i++) refMean += ref[i * 4];
      out.refR = refMean / (S * S);
      res.render[importanceSampling ? "varianceAware" : "equidistant"] = out;
      vr.dispose(); rt.dispose();
    }

    // ---- Gabor field: GPU optical depth vs CPU closed form ---------------------------------------------------
    // Semantics on both sides: signed mixture line integral, opacity = 1 - exp(-max(0, tau)). The GPU reports the
    // ray direction it actually traced ("ray" output mode) so the CPU integrates the identical ray.
    {
      const S = 24;
      const mix = GF.generateProceduralCloud(undefined, { rng: createSeededRng(4), depth: 1 });
      // 5-sigma grid insertion so the GPU sees the same kernel support as the CPU reference (the default 3-sigma
      // truncation is the paper's speed / accuracy trade-off).
      const vol = new GF.GaborFieldVolume(mix, { gridResolution: 12, lightResolution: 8, kernelExtent: 5, lod: { mode: "off" } });
      const scene = new THREE.Scene();
      scene.add(vol.mesh);
      const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 100);
      camera.position.set(0.3, 0.6, 4.5);
      camera.lookAt(0, 0.1, 0);
      camera.updateMatrixWorld();
      vol.update(camera, S);
      vol.setOutputMode("ray");
      const rt = new THREE.WebGLRenderTarget(S, S, { type: THREE.FloatType });
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(scene, camera);
      const g = readRT(rt);
      const o = camera.position;
      let maxErr = 0, sumErr = 0, cnt = 0, maxAlpha = 0, ctrlErr = 0, negRays = 0;
      for (let i = 0; i < S * S; i++) {
        const d = new THREE.Vector3(g[i * 4], g[i * 4 + 1], g[i * 4 + 2]);
        if (d.lengthSq() < 0.5) continue; // ray missed the box (cleared pixel)
        d.normalize();
        const tau = mix.opticalDepth(o.x, o.y, o.z, d.x, d.y, d.z, 0, 50);
        const a = 1 - Math.exp(-Math.max(0, tau));
        const e = Math.abs(g[i * 4 + 3] - a);
        maxErr = Math.max(maxErr, e);
        sumErr += e;
        cnt++;
        if (tau < 0) negRays++;
        ctrlErr = Math.max(ctrlErr, Math.abs(a - (1 - Math.exp(-Math.max(0, mix.opticalDepth(o.x, o.y, o.z, d.x, d.y, d.z, 0, 50, (k) => !mix.isGabor(k)))))));
        maxAlpha = Math.max(maxAlpha, a);
      }
      res.gfDepth = { maxErr, meanErr: sumErr / cnt, rays: cnt, maxAlpha, ctrlErr, negRays, kernels: mix.count };
      vol.dispose(); rt.dispose();
    }

    // ---- Gabor LOD: far views, alias error vs supersampled reference, alias flicker, transitions -----------------
    {
      const S = 48, NEAR = 3, MID = 10, FAR = 24, F = 4;
      const mix = GF.generateCloudField({ rng: createSeededRng(21), count: 10, size: [7, 1.5, 7], radius: [0.7, 1.2], depth: 1, frequency: [1.2, 2.2], gaborAmplitude: 0.9 });
      const vol = new GF.GaborFieldVolume(mix, { gridResolution: 24, lightResolution: 24 });
      // Control: the Gaussian base alone (every Gabor deleted) - smooth, but it also drops resolvable detail.
      const baseMix = new GF.GaborKernelMixture(64);
      for (let i = 0; i < mix.count; i++) {
        if (mix.isGabor(i)) continue;
        baseMix.add({ position: [mix.mu[i * 3], mix.mu[i * 3 + 1], mix.mu[i * 3 + 2]], scale: [mix.scale[i * 3], mix.scale[i * 3 + 1], mix.scale[i * 3 + 2]],
          rotation: [mix.quat[i * 4], mix.quat[i * 4 + 1], mix.quat[i * 4 + 2], mix.quat[i * 4 + 3]], weight: mix.weight[i] });
      }
      const baseVol = new GF.GaborFieldVolume(baseMix, { gridResolution: 24, lightResolution: 24, lod: { mode: "off" } });
      const scene = new THREE.Scene();
      scene.add(vol.mesh);
      const baseScene = new THREE.Scene();
      baseScene.add(baseVol.mesh);
      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500);
      const rt = new THREE.WebGLRenderTarget(S, S, { type: THREE.FloatType });
      const rtSS = new THREE.WebGLRenderTarget(S * 4, S * 4, { type: THREE.FloatType });
      const dir = new THREE.Vector3(0.25, 0.55, 1).normalize();
      const place = (dist, jx = 0, jy = 0) => {
        camera.position.copy(dir).multiplyScalar(dist);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        if (jx || jy) {
          const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
          camera.position.addScaledVector(right, jx).addScaledVector(up, jy);
          camera.updateMatrixWorld();
        }
      };
      const draw = (target, mode, outMode = "color", v = vol, sc = scene) => {
        v.setLod({ mode });
        v.setOutputMode(outMode);
        v.update(camera, target.height);
        renderer.setRenderTarget(target);
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        renderer.render(sc, camera);
        return readRT(target);
      };
      const downsample = (b, n) => {
        const o = new Float32Array(S * S * 4);
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) for (let c = 0; c < 4; c++) {
          let s = 0;
          for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) s += b[(((y * n + j) * S * n) + x * n + i) * 4 + c];
          o[(y * S + x) * 4 + c] = s / (n * n);
        }
        return o;
      };
      const lum = (b, i) => b[i * 4] * 0.3 + b[i * 4 + 1] * 0.59 + b[i * 4 + 2] * 0.11;
      // Measured on opacity (1 - T, the tomographic signal) like the paper's LOD figures.
      const mae = (a, b) => { let s = 0; for (let i = 0; i < S * S; i++) s += Math.abs(a[i * 4 + 3] - b[i * 4 + 3]); return s / (S * S); };
      // Temporal change of the alias residual (frame minus its own pixel-filtered reference): parallax from the
      // camera motion cancels, only the aliasing component that flickers remains.
      const residFlicker = (a, sa, b, sb) => { let s = 0; for (let i = 0; i < S * S; i++) s += Math.abs((a[i * 4 + 3] - sa[i * 4 + 3]) - (b[i * 4 + 3] - sb[i * 4 + 3])); return s / (S * S); };
      const countStats = (b) => { let ev = 0, cand = 0, px = 0; for (let i = 0; i < S * S; i++) if (b[i * 4 + 3] > 0.001 || b[i * 4 + 1] > 0) { ev += b[i * 4]; cand += b[i * 4 + 1]; px++; } return { ev, cand, px }; };
      const lod = {};
      for (const dist of [NEAR, MID, FAR]) {
        place(dist);
        const off = countStats(draw(rt, "off", "stats"));
        const on = countStats(draw(rt, "smooth", "stats"));
        const cpu = vol.countActiveKernels(camera, S);
        const pix = (2 * Math.tan(THREE.MathUtils.degToRad(20)) * dist) / S;
        const err = { off: 0, smooth: 0, base: 0 }, flick = { off: 0, smooth: 0, base: 0 };
        let prev = null, meanAlpha = 0;
        for (let f = 0; f < F; f++) {
          place(dist, 0.37 * pix * f, 0.21 * pix * f);
          const ss = downsample(draw(rtSS, "off", "color"), 4);
          const cur = { ss, off: draw(rt, "off"), smooth: draw(rt, "smooth"), base: draw(rt, "off", "color", baseVol, baseScene) };
          for (const m of ["off", "smooth", "base"]) {
            err[m] += mae(cur[m], ss) / F;
            if (prev) flick[m] += residFlicker(cur[m], ss, prev[m], prev.ss) / (F - 1);
          }
          for (let i = 0; i < S * S; i++) meanAlpha += ss[i * 4 + 3] / (S * S * F);
          prev = cur;
        }
        lod[dist] = { evalOff: off.ev, evalOn: on.ev, candidates: off.cand, pixels: on.px, cpuActive: cpu.active, total: cpu.total, meanAlpha, err, flick };
      }
      res.lod = lod;
      baseVol.dispose();

      // Transition continuity: sweep the LOD cutoff (= distance factor) in small steps at a fixed camera; per-step
      // image change for continuous (smooth) vs hard pruning.
      place(FAR);
      const sweep = {};
      for (const mode of ["smooth", "hard"]) {
        let prev = null, maxStep = 0, total = 0;
        for (let k = 0; k <= 24; k++) {
          vol.setLod({ mode, bias: Math.pow(2, -2 + (5 * k) / 24) });
          vol.setOutputMode("color");
          vol.update(camera, S);
          renderer.setRenderTarget(rt);
          renderer.clear();
          renderer.render(scene, camera);
          const b = readRT(rt);
          if (prev) {
            let mx = 0, s = 0;
            for (let i = 0; i < S * S; i++) { const d = Math.abs(lum(b, i) - lum(prev, i)); mx = Math.max(mx, d); s += d; }
            maxStep = Math.max(maxStep, mx);
            total += s / (S * S);
          }
          prev = b;
        }
        sweep[mode] = { maxStep, total };
      }
      res.sweep = sweep;

      // Stochastic Laplacian (power-law + CV) + orientation importance sampling vs deterministic (near view).
      place(10);
      vol.setLod({ mode: "off", bias: 1 });
      const det = countStats(draw(rt, "off", "stats"));
      const detImg = draw(rt, "off");
      vol.setSampling({ frequency: { mode: "powerLawCV", beta: 0.5 }, orientation: { mode: "importance" } });
      const st = countStats(draw(rt, "off", "stats"));
      const acc = new Float64Array(S * S * 4);
      const FA = 16;
      for (let f = 0; f < FA; f++) { const b = draw(rt, "off"); for (let i = 0; i < b.length; i++) acc[i] += b[i] / FA; }
      let errAcc = 0, mean = 0;
      for (let i = 0; i < S * S; i++) { errAcc += Math.abs(lum(acc, i) - lum(detImg, i)); mean += lum(detImg, i); }
      res.stochastic = { evalDet: det.ev, evalStoch: st.ev, maeAccum: errAcc / (S * S), meanLum: mean / (S * S) };
      vol.setSampling({ frequency: { mode: "deterministic" }, orientation: { mode: "deterministic" } });
      vol.dispose(); rt.dispose(); rtSS.dispose();
    }
    for (const f of frames) f.dispose();
    return res;
  });
  ctx.assertNoErrors();
  return out;
});

// ---- GLSL == JS --------------------------------------------------------------------------------------------------
// SwiftShader / mobile GPUs evaluate cos/exp to ~1e-4 absolute; the no-cosine control is >100x further off.
assert.ok(gpu.glslMaxErr < 5e-4, `GLSL estimator mismatch ${gpu.glslMaxErrs}`);
assert.ok(gpu.glslCtrl > 1e-2, "negative control must differ");
console.log(`PASS GLSL estimators == JS (1024 random inputs): max abs err naive T ${gpu.glslMaxErrs[0].toExponential(1)}, jackknife T ${gpu.glslMaxErrs[1].toExponential(1)}, ` +
  `naive MIS ${gpu.glslMaxErrs[2].toExponential(1)}, jackknife MIS ${gpu.glslMaxErrs[3].toExponential(1)} (no-cosine control differs by ${gpu.glslCtrl.toFixed(3)})`);

// ---- density sequence ---------------------------------------------------------------------------------------------
for (const [label, s, k, w] of [["t=0.3s", gpu.seqA, 2, 0.4], ["t=0.6s (wrap)", gpu.seqB, 0, 0.8]]) {
  assert.equal(s.k, k, `${label} frame index`);
  assert.ok(Math.abs(s.w - w) < 1e-6, `${label} blend ${s.w}`);
  assert.ok(s.maxErr < 2e-3 * Math.max(1, s.maxV), `${label} shader blend vs CPU lerp ${s.maxErr}`);
  assert.ok(s.maxDiffFrames > 20 * s.maxErr, `${label} frames must differ (control)`);
}
console.log(`PASS density sequence playback (4 frames @ 8 fps, loop): blend frames ${gpu.seqA.k}->${gpu.seqA.k + 1} w=${gpu.seqA.w.toFixed(2)} max |GPU - CPU lerp| ${gpu.seqA.maxErr.toExponential(1)}, ` +
  `wrap frames ${gpu.seqB.k}->${gpu.seqB.k + 1} w=${gpu.seqB.w.toFixed(2)} err ${gpu.seqB.maxErr.toExponential(1)} (nearest-frame control error up to ${gpu.seqA.maxDiffFrames.toFixed(3)})`);

// ---- optical-depth estimator on texture volumes (DDA zero-component regression, variance-aware bricks) ----------
{
  const t = gpu.tauProbe;
  assert.ok(t.exitErr < 1e-4, `box exit distance for axis-aligned rays ${t.exitErr}`);
  // Constant medium: every estimator is exact (control = density in every brick, zero importance) - the bricks
  // traversed along axis-aligned rays must cover the segment exactly once.
  for (const k of ["constIS", "constEqui"]) assert.ok(t[k].maxDev < 1e-4 * t.tauRange[1] + 1e-4, `${k}: constant-density tau deviates by ${t[k].maxDev}`);
  for (const k of ["isNaive", "isJack", "equiNaive"]) assert.ok(t[k].worstZ < 4.5, `${k}: unbiased tau estimate (z ${t[k].worstZ}, rel ${t[k].worstRel})`);
  assert.ok(t.isNaive.maxDev < 0.75 * t.equiNaive.maxDev, `variance-aware sampling must tighten the estimate spread ${t.isNaive.maxDev} vs ${t.equiNaive.maxDev}`);
  assert.ok(t.ctrlFrameA.worstZ > 10, `control: ignoring the frame blend must be detected (z ${t.ctrlFrameA.worstZ})`);
  console.log(`PASS optical-depth estimator on 22^3 texture frames blended at w=0.4 (bricks of 4 voxels, last clipped; controls > 0), 8 rays incl. ` +
    `(0,1,0) (1,1,0) (0,0,-1) (-1,0,0) (0,-1,1) (1,0,0), tau ${t.tauRange[0].toFixed(2)}-${t.tauRange[1].toFixed(2)}, 64 trials: ` +
    `constant medium max |tau err| variance-aware ${t.constIS.maxDev.toExponential(1)} / equidistant ${t.constEqui.maxDev.toExponential(1)}; ` +
    `mean vs CPU quadrature worst z / rel: variance-aware naive ${t.isNaive.worstZ.toFixed(2)} / ${(100 * t.isNaive.worstRel).toFixed(2)}%, ` +
    `variance-aware 2x2 ${t.isJack.worstZ.toFixed(2)} / ${(100 * t.isJack.worstRel).toFixed(2)}%, equidistant ${t.equiNaive.worstZ.toFixed(2)} / ${(100 * t.equiNaive.worstRel).toFixed(2)}%; ` +
    `single-sample spread variance-aware ${t.isNaive.maxDev.toFixed(3)} vs equidistant ${t.equiNaive.maxDev.toFixed(3)}; frame-A-only control z ${t.ctrlFrameA.worstZ.toFixed(0)}`);
}

// ---- render vs reference -------------------------------------------------------------------------------------------
{
  const fmt = (r) => `accumulated MAE naive ${r.naive.maeRGB.toExponential(2)} vs jackknife ${r.jackknife.maeRGB.toExponential(2)} (${(r.naive.maeRGB / r.jackknife.maeRGB).toFixed(2)}x), ` +
    `mean signed error ${r.naive.biasRGB.toExponential(2)} vs ${r.jackknife.biasRGB.toExponential(2)} (${(Math.abs(r.naive.biasRGB) / Math.abs(r.jackknife.biasRGB)).toFixed(1)}x), ` +
    `single-frame MAE ${r.naive.maeSingle.toExponential(2)} vs ${r.jackknife.maeSingle.toExponential(2)} (${(r.jackknife.maeSingle / r.naive.maeSingle).toFixed(2)}x worse), control naive@64 light samples bias ${r.naive64.biasRGB.toExponential(2)}`;
  const e = gpu.render.equidistant, v = gpu.render.varianceAware;
  assert.ok(Math.abs(e.jackknife.biasRGB) < 0.4 * Math.abs(e.naive.biasRGB), `jackknife image bias ${e.jackknife.biasRGB} vs naive ${e.naive.biasRGB}`);
  assert.ok(e.jackknife.maeRGB < 0.85 * e.naive.maeRGB, `jackknife render error ${e.jackknife.maeRGB} vs naive ${e.naive.maeRGB}`);
  assert.ok(Math.abs(e.naive64.biasRGB) < 0.4 * Math.abs(e.naive.biasRGB), "control: naive with 16x light samples must lose its bias");
  // Envelope-bounded importance sampling already removes most of the naive bias; the jackknife must not add bias.
  assert.ok(v.naive.maeRGB < 0.5 * e.naive.maeRGB, `envelope importance sampling must reduce error ${v.naive.maeRGB} vs ${e.naive.maeRGB}`);
  assert.ok(Math.abs(v.jackknife.biasRGB) <= Math.abs(v.naive.biasRGB) + 2e-5, `envelope-IS jackknife bias ${v.jackknife.biasRGB} vs naive ${v.naive.biasRGB}`);
  // The price: per-frame noise. Jackknife single frames are worse than naive (why "naive" is the default).
  for (const [name, r] of [["equidistant", e], ["envelope IS", v]]) {
    assert.ok(r.jackknife.maeSingle > 1.2 * r.naive.maeSingle && r.jackknife.maeSingle < 3 * r.naive.maeSingle, `${name}: single-frame MAE ${r.jackknife.maeSingle} vs ${r.naive.maeSingle}`);
  }
  console.log(`PASS rendered fbm smoke volume, 64 view + 4 light samples per ray, 96-frame accumulation vs 256/128-sample reference (mean radiance ${e.refR.toFixed(3)}): ` +
    `equidistant light rays: ${fmt(e)}; procedural-envelope importance-sampled light rays (zero control): ${fmt(v)}; ms/frame ${e.naive.ms.toFixed(0)} vs ${e.jackknife.ms.toFixed(0)} (SwiftShader)`);
}

// ---- Gabor field GPU ---------------------------------------------------------------------------------------------
{
  const d = gpu.gfDepth;
  assert.ok(d.maxErr < 1e-3, `GPU Gabor opacity vs CPU along the traced rays: mean ${d.meanErr} max ${d.maxErr}`);
  assert.ok(d.ctrlErr > 50 * d.maxErr, "control: dropping the Gabor residual must change opacity measurably");
  console.log(`PASS Gabor field GPU closed-form ray integration vs CPU (${d.kernels} kernels, ${d.rays} traced rays, signed tau, opacity 1-exp(-max(0,tau))): ` +
    `|alpha err| mean ${d.meanErr.toExponential(1)} max ${d.maxErr.toExponential(1)} (max alpha ${d.maxAlpha.toFixed(2)}; rays with negative total tau ${d.negRays}; base-only control ${d.ctrlErr.toFixed(3)})`);
  const near = gpu.lod[3], mid = gpu.lod[10], far = gpu.lod[24];
  assert.ok(far.evalOn < 0.5 * far.evalOff, `far view LOD must evaluate far fewer kernels: ${far.evalOn} vs ${far.evalOff}`);
  assert.ok(far.cpuActive < 0.3 * far.total, `far view active kernels ${far.cpuActive}/${far.total}`);
  assert.ok(far.err.smooth < far.err.off, `far view LOD error vs pixel-filtered reference: ${far.err.smooth} vs ${far.err.off}`);
  assert.ok(far.flick.smooth < 0.7 * far.flick.off, `far view LOD alias flicker: ${far.flick.smooth} vs ${far.flick.off}`);
  // Control: deleting all Gabors is smooth too, but loses resolvable detail - its error vs the filtered reference is
  // far above LOD's at mid range and still above it at the far view, so it cannot pass as "LOD".
  assert.ok(mid.err.base > 2 * mid.err.smooth, `base-only control must lose detail at mid range: ${mid.err.base} vs ${mid.err.smooth}`);
  assert.ok(far.err.base > far.err.smooth, `base-only control error at far range ${far.err.base} vs LOD ${far.err.smooth}`);
  assert.ok(near.evalOn > 0.9 * near.evalOff, "near view (control): LOD must keep almost all kernels");
  console.log(`PASS Gabor LOD (${far.total} kernels, 48 px, ${4} sub-pixel-jittered frames, opacity vs per-frame 4x4-supersampled reference): ` +
    `far (d=24) evaluated kernels ${far.evalOff} -> ${far.evalOn} (${(far.evalOff / Math.max(1, far.evalOn)).toFixed(1)}x fewer; CPU active ${far.cpuActive}/${far.total}), ` +
    `error ${far.err.off.toExponential(2)} -> ${far.err.smooth.toExponential(2)} (Gaussian-base-only control ${far.err.base.toExponential(2)}), alias flicker ${far.flick.off.toExponential(2)} -> ${far.flick.smooth.toExponential(2)} (${(far.flick.off / far.flick.smooth).toFixed(1)}x; control ${far.flick.base.toExponential(2)}); ` +
    `mid (d=10) error off ${mid.err.off.toExponential(2)} / LOD ${mid.err.smooth.toExponential(2)} / base-only ${mid.err.base.toExponential(2)} (alias flicker ${mid.flick.off.toExponential(1)} / ${mid.flick.smooth.toExponential(1)} / ${mid.flick.base.toExponential(1)}); ` +
    `near (d=3) kernels ${near.evalOff} -> ${near.evalOn}, error ${near.err.off.toExponential(2)} / ${near.err.smooth.toExponential(2)} / base-only ${near.err.base.toExponential(2)}`);
  const s = gpu.sweep;
  assert.ok(s.smooth.maxStep < 0.6 * s.hard.maxStep, `continuous LOD per-step jump ${s.smooth.maxStep} vs hard ${s.hard.maxStep}`);
  console.log(`PASS continuous LOD transitions (24-step cutoff sweep over 32x footprint range): max per-pixel per-step change smooth ${s.smooth.maxStep.toExponential(2)} vs hard pruning ${s.hard.maxStep.toExponential(2)} ` +
    `(mean per-step ${(s.smooth.total / 24).toExponential(1)} vs ${(s.hard.total / 24).toExponential(1)})`);
  const st = gpu.stochastic;
  assert.ok(st.evalStoch < 0.8 * st.evalDet, `stochastic selection must evaluate fewer kernels ${st.evalStoch} vs ${st.evalDet}`);
  assert.ok(st.maeAccum < 0.1 * st.meanLum, `stochastic selection accumulated error ${st.maeAccum} vs mean ${st.meanLum}`);
  console.log(`PASS stochastic power-law+CV frequency & orientation importance selection: evaluated kernels ${st.evalDet} -> ${st.evalStoch} (${(st.evalDet / st.evalStoch).toFixed(2)}x), ` +
    `16-frame accumulated MAE ${st.maeAccum.toExponential(2)} (mean luminance ${st.meanLum.toFixed(3)})`);
}
console.log(`PASS test-volumes (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
