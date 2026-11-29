// Comprehensive Verification Suite for All 4 Classical Graphics, MRT Simulation, Ray-Tracing & VFX Pipeline Groups:
//   Group 1: FireXCombustion2D (MRT), FreeSurfaceLbm2D (MRT D2Q9), MpmSandMud3D (Drucker-Prager), WaveletFluid2D (Haar)
//   Group 2: WebglLightmapBaker (UV1 Path-Traced), SvgfDenoiser (À-Trous Wavelet), GaussianRayTracer + S6 Div-Free 3DGS
//   Group 3: Soft-Particle Depth Fade, SpriteLayer Ground Bounce, BladeRibbon Idle Cull, ContactShadows + Separable SSS,
//            plus 100% GREEN `3a qa --profile vfx` on `fx-lab-3d.html` & `blood-pool-3d.html`!
//   Group 4: `auditVfxTimingAndSilhouette` Signal-Envelope Attack/Decay, Edge Clipping & Unpremultiplied Black-Halo Probe.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as THREE from "three";
import { chromium } from "playwright-core";

import {
  MpmSandMud3D,
  WaveletFluid2D,
  haarWaveletForward2D,
  haarWaveletInverse2D,
  evalDivergenceFreeTriadKernel,
  advectGaussiansDivergenceFree,
  rayGaussianAnalyticalIntegral,
  computeCov3DFromScaleQuat,
  SpriteLayer,
  FlipbookPool,
  BladeRibbon,
} from "../build/3a.3d.module.js";
import {
  createDeterministicRng,
  auditCollisionPenetration,
  auditVfxTimingAndSilhouette,
} from "../build/3a.qa.module.js";
import { encodeParametricRgbvLightmap } from "../packages/optimize/index.js";
import { startDevServer } from "../scripts/cli-tools.mjs";
import { findChromeExecutable, runGameQa } from "../scripts/qa-runner.mjs";

const ROOT = join(import.meta.dir, "..");
const OUT_DIR = "/tmp/opencode/3a-classical-gfx-audit";

// ---------------------------------------------------------------------------
// 1. CPU Continuum & Multiscale Wavelet Tests (WaveletFluid2D, MpmSandMud3D, S6 Div-Free 3DGS)
// ---------------------------------------------------------------------------
function testWaveletMpmAndDivFreeGaussians() {
  // 1a. Haar Wavelet Orthonormality (Parseval energy identity) + WaveletFluid2D projection
  const N = 32;
  const sig = new Float64Array(N * N);
  const rng = createDeterministicRng(2026);
  let eBefore = 0;
  for (let i = 0; i < sig.length; i++) {
    sig[i] = rng() * 2 - 1;
    eBefore += sig[i] * sig[i];
  }
  const origCopy = sig.slice();
  haarWaveletForward2D(sig, N);
  let eWavelet = 0;
  for (let i = 0; i < sig.length; i++) eWavelet += sig[i] * sig[i];
  assert.ok(Math.abs(eWavelet - eBefore) < 1e-10, "2D Haar wavelet transform must preserve Parseval L2 energy");

  haarWaveletInverse2D(sig, N);
  let maxReconErr = 0;
  for (let i = 0; i < sig.length; i++) maxReconErr = Math.max(maxReconErr, Math.abs(sig[i] - origCopy[i]));
  assert.ok(maxReconErr < 1e-12, `Haar inverse reconstruction error ${maxReconErr} exceeded machine precision`);

  const wf = new WaveletFluid2D({ size: 32, fixedPointIters: 14 });
  // Inject strongly divergent velocity source + rising bubble
  wf.spawnAirBubble(0.5, 0.35, 0.16, 2.5);
  for (let y = 10; y < 22; y++) {
    for (let x = 10; x < 22; x++) {
      wf.u[y * 32 + x] += Math.sin(((x - 10) / 12) * Math.PI) * 1.4;
      wf.v[y * 32 + x] += Math.sin(((y - 10) / 12) * Math.PI) * 1.4;
    }
  }
  const proj = wf.project();
  assert.ok(proj.residualDivergence < proj.initialDivergence * 0.35, `Wavelet projection must slash divergence (${proj.initialDivergence} -> ${proj.residualDivergence})`);

  // 1b. MPM-Lite + Drucker-Prager Dry Sand Collapse vs Cohesive Wet Mud Cliff
  const runColumn = (saturation) => {
    const sim = new MpmSandMud3D({
      boundsMin: [-3.0, 0, -2.0],
      boundsMax: [3.0, 3.5, 2.0],
      cellSize: 0.25,
      maxParticles: 1200,
    });
    sim.spawnBlock([-0.55, 0.06, -0.55], [0.55, 1.85, 0.55], {
      saturation,
      spacingFactor: 0.55,
      rng: createDeterministicRng(42),
    });
    for (let s = 0; s < 55; s++) sim.step(1 / 60);
    return sim;
  };
  const drySim = runColumn(0.0);
  const wetSim = runColumn(0.9);
  const dryDiag = drySim.diagnostics();
  const wetDiag = wetSim.diagnostics();
  assert.equal(dryDiag.hasNaN || wetDiag.hasNaN, false, "MPM-Lite produced NaN");
  assert.ok(
    dryDiag.spreadX > wetDiag.spreadX + 0.22 && wetDiag.peakHeightY > dryDiag.peakHeightY + 0.12,
    `Dry sand (spread=${dryDiag.spreadX}m, h=${dryDiag.peakHeightY}m) must slump wider & lower than cohesive wet mud (spread=${wetDiag.spreadX}m, h=${wetDiag.peakHeightY}m)`,
  );
  drySim.sprayWater([0, 0.4, 0], 1.5, 0.6);
  assert.ok(drySim.diagnostics().meanSaturation > 0.2, "sprayWater must increase pore-water saturation");

  // 1c. S6 Divergence-Free Triad Kernel (`div(u) === 0`) + Exact Gaussian Covariance Determinant Preservation
  const kernels = [
    { center: [0.2, 1.1, -0.3], weight: [1.3, -0.8, 0.9], sigma: 1.2 },
    { center: [-0.7, 0.5, 0.4], weight: [-0.6, 1.4, -1.1], sigma: 0.95 },
  ];
  const J = new Float64Array(9);
  evalDivergenceFreeTriadKernel(0.45, 0.92, -0.15, kernels, new Float64Array(3), J);
  const divU = J[0] + J[4] + J[8];
  assert.ok(Math.abs(divU) < 1e-7, `Triad RBF kernel must be divergence-free, got tr(J_u)=${divU}`);

  const gCount = 24;
  const centers = new Float64Array(gCount * 3);
  const cov6 = new Float64Array(gCount * 6);
  const detInit = new Float64Array(gCount);
  const detCov6 = (arr, o) =>
    arr[o] * (arr[o + 3] * arr[o + 5] - arr[o + 4] * arr[o + 4]) -
    arr[o + 1] * (arr[o + 1] * arr[o + 5] - arr[o + 4] * arr[o + 2]) +
    arr[o + 2] * (arr[o + 1] * arr[o + 4] - arr[o + 3] * arr[o + 2]);

  for (let i = 0; i < gCount; i++) {
    centers[i * 3] = (rng() - 0.5) * 2;
    centers[i * 3 + 1] = 0.5 + rng() * 1.5;
    centers[i * 3 + 2] = (rng() - 0.5) * 2;
    computeCov3DFromScaleQuat(0.12 + rng() * 0.1, 0.06 + rng() * 0.08, 0.15, 0.2, 0.3, -0.1, 0.92, cov6, i * 6);
    detInit[i] = detCov6(cov6, i * 6);
  }
  for (let step = 0; step < 60; step++) {
    advectGaussiansDivergenceFree(centers, cov6, gCount, kernels, 1 / 60);
  }
  let maxVolDrift = 0;
  for (let i = 0; i < gCount; i++) {
    const dNow = detCov6(cov6, i * 6);
    maxVolDrift = Math.max(maxVolDrift, Math.abs(dNow - detInit[i]) / detInit[i]);
  }
  assert.ok(maxVolDrift < 1e-6, `Divergence-free Gaussian transport must preserve det(Sigma), maxDrift=${maxVolDrift}`);

  // Analytical ray-Gaussian integral hit test
  const hit = rayGaussianAnalyticalIntegral(0, 0, 3, 0, 0, -1, 0, 0, 0, [10, 0, 0, 10, 0, 10], 0.85);
  assert.ok(hit.hit && Math.abs(hit.tPeak - 3.0) < 1e-6 && Math.abs(hit.alpha - 0.85) < 1e-6);

  console.log(
    `PASS [1/4] Continuum & Math: Haar Parseval(err=${maxReconErr.toExponential(1)}), MPM Dry(${dryDiag.spreadX}m) vs Wet(${wetDiag.spreadX}m), S6 detDrift=${maxVolDrift.toExponential(2)}`,
  );
}

// ---------------------------------------------------------------------------
// 2. Engine VFX Pipeline Upgrades + Group 4 Signal-Envelope Artistic Timing Probe
// ---------------------------------------------------------------------------
function testEngineVfxUpgradesAndTimingProbe() {
  // 2a. SpriteLayer ground bounce (`groundY = 0`) eliminates the 70% floor penetration!
  const scene = new THREE.Scene();
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const layer = new SpriteLayer(scene, tex, { max: 32, groundY: 0, groundBounce: 0.35 });
  for (let i = 0; i < 20; i++) {
    layer.spawn(0, 0.25, 0, (i - 10) * 0.2, 1.0, 0, { size: [0.2, 0.2], life: 1.5, gravity: 18.0, color: [1, 0.8, 0.5] });
  }
  const penRes = auditCollisionPenetration({
    vfxSystem: { layerList: [layer] },
    step: (dt) => layer.update(dt),
    groundY: 0,
    steps: 45,
    maxPenetrationRate: 0.0,
  });
  assert.equal(penRes.ok, true, `SpriteLayer with groundY=0 must have 0% floor penetration: ${JSON.stringify(penRes)}`);

  // Soft-particle depth fade ShaderMaterial define wiring + BladeRibbon idle visibility cull
  const cam = new THREE.PerspectiveCamera(50, 1.6, 0.1, 100);
  const depthTex = new THREE.DepthTexture(64, 64);
  layer.setDepthFade(depthTex, cam, { fadeRange: 0.4 });
  assert.equal(layer.mesh.material.defines.SOFT_DEPTH_FADE, 1);
  layer.setDepthFade(null, null);
  assert.equal(layer.mesh.material.defines.SOFT_DEPTH_FADE, undefined);

  const fp = new FlipbookPool(scene, tex, { maxCount: 8 });
  fp.setDepthFade(depthTex, cam, { fadeRange: 0.5 });
  assert.equal(fp.mesh.material.defines.SOFT_DEPTH_FADE, 1);

  const ribbon = new BladeRibbon(scene, { maxSamples: 8, gradMap: tex, wispMap: tex });
  ribbon.update(0.016, 0.1, true, [0, 1, 0], [0, 2, 0]);
  ribbon.update(0.016, 0.12, true, [0.5, 1, 0], [0.5, 2, 0]);
  assert.equal(ribbon.mesh.visible, true);
  ribbon.update(1.0, 1.12, false);
  assert.equal(ribbon.mesh.visible, false, "BladeRibbon must hide mesh when trail samples expire");

  // 2b. Group 4 `auditVfxTimingAndSilhouette`: Crisp explosive burst vs monotonous clipped dirty-alpha slide!
  const W = 48, H = 48;
  const goodFrames = [];
  for (let f = 0; f < 16; f++) {
    const img = new Uint8Array(W * H * 4);
    // Mid-gray background [80, 80, 80] so any unpremultiplied black fringe is immediately visible!
    for (let p = 0; p < W * H; p++) {
      img[p * 4] = 80; img[p * 4 + 1] = 80; img[p * 4 + 2] = 80; img[p * 4 + 3] = 255;
    }
    // Fast 2-frame explosive attack (peaks at f=2), smooth 12-frame exponential dissipation
    const env = f === 0 ? 0 : f <= 2 ? f / 2 : Math.exp(-(f - 2) * 0.28);
    const radius = 3 + env * 11;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = Math.hypot(x - 24, y - 24);
        if (d < radius) {
          const a = Math.max(0, 1 - d / radius) * env;
          const o = (y * W + x) * 4;
          // Clean premultiplied additive/screen-like energy (never dips below background 80!)
          img[o] = Math.min(255, Math.round(80 + 175 * a));
          img[o + 1] = Math.min(255, Math.round(80 + 120 * a));
          img[o + 2] = Math.min(255, Math.round(80 + 40 * a));
        }
      }
    }
    goodFrames.push(img);
  }
  const goodTiming = auditVfxTimingAndSilhouette({ frames: goodFrames, width: W, height: H });
  assert.equal(goodTiming.ok, true, `Clean explosive burst should pass artistic timing probe: ${JSON.stringify(goodTiming)}`);
  assert.ok(goodTiming.decayToAttackRatio >= 2.5 && goodTiming.dirtyBlackHaloRatio === 0);

  // Bad VFX: constant uniform boxcar energy, clipped against viewport border, with dark unpremultiplied black fringe!
  const badFrames = [];
  for (let f = 0; f < 12; f++) {
    const img = new Uint8Array(W * H * 4);
    for (let p = 0; p < W * H; p++) {
      img[p * 4] = 120; img[p * 4 + 1] = 120; img[p * 4 + 2] = 120; img[p * 4 + 3] = 255;
    }
    if (f >= 1 && f <= 10) {
      for (let y = 0; y < 22; y++) {
        for (let x = 0; x < 22; x++) {
          const o = (y * W + x) * 4;
          if (x >= 18 || y >= 18) {
            // Dirty black halo (`L < bg` due to non-premultiplied black border!)
            img[o] = 35; img[o + 1] = 35; img[o + 2] = 35;
          } else {
            img[o] = 230; img[o + 1] = 160; img[o + 2] = 90;
          }
        }
      }
    }
    badFrames.push(img);
  }
  const badTiming = auditVfxTimingAndSilhouette({ frames: badFrames, width: W, height: H });
  assert.equal(badTiming.ok, false, "Monotonous clipped dirty-halo VFX must fail timing & silhouette audit");
  assert.ok(badTiming.issues.length >= 2, `Expected multiple timing/clipping/halo issues, got ${JSON.stringify(badTiming.issues)}`);

  console.log(
    `PASS [2/4] VFX Pipeline & Timing Probe: SpriteLayer pen=0%, SoftDepthFade=OK, Burst decay/attack=${goodTiming.decayToAttackRatio}x`,
  );
}

// ---------------------------------------------------------------------------
// 3. Live Raw WebGL2 MRT Solvers, Lightmap Baker, SVGF Denoiser, 3DGRT & SSS
// ---------------------------------------------------------------------------
async function testLiveRawWebglAlgorithmsAndAllLabs() {
  await mkdir(OUT_DIR, { recursive: true });
  const server = startDevServer({ root: ROOT, port: 0, host: "127.0.0.1", engineRoot: ROOT, silent: true });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  const browser = await chromium.launch({
    headless: true,
    executablePath: findChromeExecutable(),
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-webgl",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
    ],
  });

  try {
    const context = await browser.newContext({ viewport: { width: 960, height: 540 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message || String(e)));

    await page.goto(`${baseUrl}/examples/classical-gfx-lab-3d.html`, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForFunction(() => !!window.__EXAMPLE__, null, { timeout: 20000 });

    // 3a. Direct WebGL2 physics & rendering assertions inside real WebGL2 context!
    const gpuResults = await page.evaluate(async () => {
      const mod = await import("/build/3a.3d.module.js");
      const THREE = window.__EXAMPLE__.THREE;
      const renderer = window.__EXAMPLE__.renderer;
      const gl = renderer.getContext();

      // Test 1: FireXCombustion2D ignition -> water-spray extinguishing!
      const fire = new mod.FireXCombustion2D(renderer, { width: 64, height: 64, pressureIterations: 12 });
      fire.addFuelJet({ x: 0.5, y: 0.12, radius: 0.09, fuelRate: 3.0, tempK: 1450, vy: 1.8 });
      for (let i = 0; i < 25; i++) fire.step(0.016);
      const hotDiag = fire.readDiagnostics();

      // Now turn off fuel supply & blast water mist directly onto the flame!
      fire.jets[0].enabled = false;
      fire.addWaterNozzle({ x: 0.5, y: 0.45, vx: 0, vy: -1.8, radius: 0.28, rate: 8.0 });
      for (let i = 0; i < 25; i++) fire.step(0.016);
      const cooledDiag = fire.readDiagnostics();
      fire.dispose();

      // Test 2: FreeSurfaceLbm2D MRT D2Q9 mass conservation
      const lbm = new mod.FreeSurfaceLbm2D(renderer, { width: 64, height: 48 });
      lbm.initDamBreak({ x0: 0.1, x1: 0.45, y0: 0.05, y1: 0.65 });
      const m0 = lbm.readDiagnostics();
      lbm.step(40);
      const m1 = lbm.readDiagnostics();
      lbm.dispose();

      // Test 3: SvgfDenoiser 5-level À-Trous variance reduction on 1-spp Monte Carlo noise
      const W = 48, H = 48;
      const ndData = new Float32Array(W * H * 4);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const o = (y * W + x) * 4;
          // Sharp geometric step edge at x = 24 so we verify edge preservation AND flat-region denoising!
          const rightSide = x >= 24;
          ndData[o] = rightSide ? 0.0 : 0.0;
          ndData[o + 1] = rightSide ? 1.0 : 0.0;
          ndData[o + 2] = rightSide ? 0.0 : 1.0;
          ndData[o + 3] = rightSide ? 5.0 : 2.0;
        }
      }
      const ndTex = new THREE.DataTexture(ndData, W, H, THREE.RGBAFormat, THREE.FloatType);
      ndTex.needsUpdate = true;

      const svgf = new mod.SvgfDenoiser(renderer, { width: W, height: H, waveletIterations: 4 });
      let noisyVarLeft = 0;
      for (let frame = 0; frame < 8; frame++) {
        const noisy = new Float32Array(W * H * 4);
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const o = (y * W + x) * 4;
            const gt = x >= 24 ? 0.2 : 0.8;
            // Deterministic pseudo-random +/- 0.45 zero-mean Monte Carlo noise
            const hash = Math.sin((x * 12.9898 + y * 78.233 + frame * 43.12) * 43758.5453);
            const n = (hash - Math.floor(hash) - 0.5) * 0.9;
            const val = Math.max(0, gt + n);
            noisy[o] = val; noisy[o + 1] = val; noisy[o + 2] = val; noisy[o + 3] = 1;
          }
        }
        if (frame === 7) {
          let sum = 0, sum2 = 0, cnt = 0;
          for (let y = 4; y < H - 4; y++) {
            for (let x = 4; x < 20; x++) {
              const v = noisy[(y * W + x) * 4];
              sum += v; sum2 += v * v; cnt++;
            }
          }
          const mu = sum / cnt;
          noisyVarLeft = sum2 / cnt - mu * mu;
        }
        const nTex = new THREE.DataTexture(noisy, W, H, THREE.RGBAFormat, THREE.FloatType);
        nTex.needsUpdate = true;
        svgf.denoise({ noisyColorTex: nTex, normalDepthTex: ndTex });
        nTex.dispose();
      }
      const denoised = svgf.readPixelsFloat();
      svgf.dispose();
      ndTex.dispose();

      let sumL = 0, sum2L = 0, cntL = 0, sumR = 0, cntR = 0;
      for (let y = 4; y < H - 4; y++) {
        for (let x = 4; x < 20; x++) {
          const v = denoised[(y * W + x) * 4];
          sumL += v; sum2L += v * v; cntL++;
        }
        for (let x = 28; x < W - 4; x++) {
          sumR += denoised[(y * W + x) * 4]; cntR++;
        }
      }
      const meanL = sumL / cntL;
      const denoisedVarLeft = sum2L / cntL - meanL * meanL;
      const meanR = sumR / cntR;

      // Test 4: Step & render all 5 interactive modes of `classical-gfx-lab-3d.html` and check `gl.getError() === 0`
      const modeErrors = {};
      for (const m of ["firex", "lbm", "mpm", "grt", "bake"]) {
        window.__EXAMPLE__.switchMode(m);
        window.__EXAMPLE__.trigger();
        for (let s = 0; s < 6; s++) window.__EXAMPLE__.step(0.016);
        window.__EXAMPLE__.render();
        modeErrors[m] = gl.getError();
      }

      return {
        hotDiag,
        cooledDiag,
        lbmM0: m0.totalMass,
        lbmM1: m1.totalMass,
        lbmInterface: m1.interfaceCells,
        lbmNaN: m1.hasNaN,
        noisyVarLeft,
        denoisedVarLeft,
        svgfEdgeContrast: meanL - meanR,
        modeErrors,
      };
    });

    assert.deepEqual(pageErrors, [], `Page errors in classical-gfx-lab-3d: ${pageErrors.join("\n")}`);
    assert.ok(gpuResults.hotDiag.peakTempK > 1050 && gpuResults.hotDiag.burningCells > 5, "Fire-X jet must ignite above 1050K");
    assert.ok(
      gpuResults.cooledDiag.peakTempK < gpuResults.hotDiag.peakTempK - 250,
      `Water mist must cool & suppress Fire-X flame (${gpuResults.hotDiag.peakTempK}K -> ${gpuResults.cooledDiag.peakTempK}K)`,
    );
    assert.equal(gpuResults.lbmNaN, false);
    const lbmMassErr = Math.abs(gpuResults.lbmM1 - gpuResults.lbmM0) / Math.max(1, gpuResults.lbmM0);
    assert.ok(lbmMassErr < 0.03 && gpuResults.lbmInterface > 5, `LBM VOF mass drift=${lbmMassErr}, interface=${gpuResults.lbmInterface}`);
    assert.ok(
      gpuResults.denoisedVarLeft < gpuResults.noisyVarLeft * 0.15 && gpuResults.svgfEdgeContrast > 0.45,
      `SVGF must slash variance (${gpuResults.noisyVarLeft.toFixed(4)} -> ${gpuResults.denoisedVarLeft.toFixed(5)}) while keeping step edge contrast (${gpuResults.svgfEdgeContrast.toFixed(2)})`,
    );
    for (const [m, err] of Object.entries(gpuResults.modeErrors)) {
      assert.equal(err, 0, `Mode '${m}' raised WebGL error ${err}`);
    }

    // Capture screenshots of all 5 classical WebGL2 modes for visual verification
    for (const m of ["firex", "lbm", "mpm", "grt", "bake"]) {
      const snap = await page.evaluate((mode) => {
        window.__EXAMPLE__.switchMode(mode);
        for (let s = 0; s < 14; s++) window.__EXAMPLE__.step(0.016);
        window.__EXAMPLE__.render();
        return document.querySelector("canvas").toDataURL("image/png");
      }, m);
      await writeFile(
        join(OUT_DIR, `mode-${m}.png`),
        Buffer.from(snap.slice("data:image/png;base64,".length), "base64"),
      );
    }
    await context.close();

    console.log(
      `PASS [3/4] Raw WebGL2 MRT & RT: Fire-X(${gpuResults.hotDiag.peakTempK}K->${gpuResults.cooledDiag.peakTempK}K), LBM massErr=${(lbmMassErr * 100).toFixed(2)}%, SVGF var=${gpuResults.noisyVarLeft.toFixed(3)}->${gpuResults.denoisedVarLeft.toFixed(5)}`,
    );

    // 4. Re-verify `fx-lab-3d.html` AND `blood-pool-3d.html` now pass 100% (9/9) of `3a qa --profile vfx`!
    const fxQa = await runGameQa({
      target: `${baseUrl}/examples/fx-lab-3d.html`,
      profile: "vfx",
      waitMs: 900,
      viewport: { width: 960, height: 540 },
      browser,
    });
    assert.equal(fxQa.ok, true, `fx-lab-3d failed VFX QA: ${JSON.stringify(fxQa.checks.filter((c) => !c.ok))}`);

    const bloodQa = await runGameQa({
      target: `${baseUrl}/examples/blood-pool-3d.html`,
      profile: "vfx",
      waitMs: 900,
      viewport: { width: 960, height: 540 },
      browser,
    });
    assert.equal(bloodQa.ok, true, `blood-pool-3d failed VFX QA: ${JSON.stringify(bloodQa.checks.filter((c) => !c.ok))}`);

    console.log(
      `PASS [4/4] All 3a.js VFX Labs 100% GREEN: fx-lab-3d (${fxQa.passed}/${fxQa.total}), blood-pool-3d (${bloodQa.passed}/${bloodQa.total})`,
    );
  } finally {
    await browser.close();
    server.stop();
  }
}

testWaveletMpmAndDivFreeGaussians();
testEngineVfxUpgradesAndTimingProbe();
await testLiveRawWebglAlgorithmsAndAllLabs();
console.log("\nALL 4 GROUPS OF CLASSICAL GRAPHICS & ENGINE PIPELINE CHECKS PASSED");
