// Glinty NDF (TODO M3, Kemppinen et al. 2025) and wave-based deformable texturing (TODO F13, Kalinov et al. 2026):
//  - glints: GPU NDF == JS reference pixel-for-pixel; averaged glint reflectance converges to the smooth GGX /
//    Beckmann reflectance as the pixel footprint grows while close-ups are sparkly (isolated bright pixels, plain
//    GGX = negative control); under sub-pixel camera motion the footprint-filtered glints stay within the flicker
//    budget and translate coherently, while point-sampled glints (no pixel filter = control) pop; shader cost report.
//  - wave textures: under 10× stretch the world-space feature size stays within 2× of the rest value for the
//    spectrum-rescaling and isotropy-preserving algorithms while plain uv-advected texturing stretches ~10×
//    (negative control); derivative vs per-vertex metric agree under non-affine putty / lava deformation;
//    temporal consistency under animated stretch; cost.
import assert from "node:assert/strict";
import { withHarnessPage } from "./browser.mjs";
import { GlintNdfReference } from "../../packages/action-3d/GlintMaterial.js";
import { createSeededRng } from "../../packages/action-3d/InstancedScatter.js";

const r3 = (x) => Math.round(x * 1000) / 1000;

// ------------------------------------------------------------------------------------------------ CPU: convergence
const ALPHA = 0.3 * 0.3;
const cpu = {};
for (const ndf of ["ggx", "beckmann"]) {
  const ref = new GlintNdfReference({ density: 4e5, microRoughness: 0.015, ndf, anisotropy: 0.3, seed: 7 });
  const rng = createSeededRng(99);
  const th = 0.05;
  const hx = Math.sin(th) * 0.6, hy = Math.sin(th) * 0.8, hz = Math.cos(th);
  const d = ref.smoothD(hx, hy, hz, ALPHA);
  const rows = [];
  for (const fp of [5e-4, 2e-3, 8e-3, 3e-2, 0.1]) {
    let sum = 0, sum2 = 0, mx = 0;
    const N = 3000;
    for (let i = 0; i < N; i++) {
      const v = ref.evalNdf(rng() * 2, rng() * 2, hx, hy, hz, ALPHA, fp, 0, 0, fp)[0];
      sum += v; sum2 += v * v; if (v > mx) mx = v;
    }
    const mean = sum / N;
    rows.push({ fp, level: r3(ref.footprint(fp, 0, 0, fp).level), ratio: mean / d, cv: Math.sqrt(Math.max(sum2 / N - mean * mean, 0)) / mean, peak: mx / d });
  }
  cpu[ndf] = rows;
  const near = rows[0], far = rows[rows.length - 1];
  assert.ok(Math.abs(far.ratio - 1) < 0.02, `${ndf}: far-field mean/D = ${far.ratio}`);
  assert.ok(far.cv < 0.02, `${ndf}: far-field spatial cv ${far.cv} should vanish`);
  assert.ok(near.cv > 2 && near.peak > 20, `${ndf}: close-up must be sparkly (cv ${near.cv}, peak/D ${near.peak})`);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i].cv < rows[i - 1].cv, `${ndf}: cv must decrease with footprint (${rows.map((r) => r3(r.cv))})`);
}

// --------------------------------------------------------------------------------------------------------- GPU
const SIZE = 96;
const gpu = await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async (SIZE) => {
    const THREE = await import("three");
    const { patchGlintMaterial, GLINT_GLSL, GlintNdfReference } = await import("/packages/action-3d/GlintMaterial.js");
    const { patchDeformableWaveTexture, WaveSurfaceMetric, StretchDeformer } = await import("/packages/action-3d/DeformableWaveTexture.js");
    const { auditTemporalConsistency, auditShaderComplexity } = await import("/packages/qa/VfxMetrics.js");
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c"), antialias: false });
    renderer.setSize(SIZE, SIZE, false);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    const result = { errors: [] };

    const makeRT = (w, h) => new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const readRT = (rt) => { const b = new Float32Array(rt.width * rt.height * 4); renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, b); return b; };
    const lum = (b, n) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = 0.2126 * b[i * 4] + 0.7152 * b[i * 4 + 1] + 0.0722 * b[i * 4 + 2]; return o; };

    // --- 1. GPU NDF vs JS reference (same uv grid, fixed half vector / footprint) ---
    {
      const params = { density: 4e5, microRoughness: 0.015, anisotropy: 0.3, seed: 3 };
      const ref = new GlintNdfReference(params);
      const rt = makeRT(SIZE, SIZE);
      const fp = 0.004;
      const th = 0.06, hx = Math.sin(th) * 0.6, hy = Math.sin(th) * 0.8, hz = Math.cos(th);
      const mat = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        defines: { GLINT_BECKMANN: 0 },
        uniforms: { uGlintN0: { value: Math.sqrt(params.density) }, uGlintMicro: { value: params.microRoughness }, uGlintFilter: { value: 0.5 }, uGlintAniso: { value: params.anisotropy }, uGlintAnisoRot: { value: 0 }, uGlintUvScale: { value: 1 }, uGlintSeed: { value: params.seed }, uGlintColorMix: { value: 0 }, uGlintColorA: { value: new THREE.Color(1, 0, 0) }, uGlintColorB: { value: new THREE.Color(0, 1, 0) }, uGlintMaxNdf: { value: 1e9 }, uH: { value: new THREE.Vector3(hx, hy, hz) }, uFp: { value: fp }, uSize: { value: SIZE } },
        vertexShader: `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
        fragmentShader: `precision highp float; precision highp int; out vec4 fragColor; uniform vec3 uH; uniform float uFp, uSize; ${GLINT_GLSL}
          void main() { vec2 uv = (gl_FragCoord.xy / uSize) * 0.2 + 0.3; fragColor = vec4(glintEvalNdf(uv, uH, 0.09, vec2(uFp, 0.0), vec2(0.0, uFp)), 1.0); }`,
      });
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
      const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null);
      const px = readRT(rt);
      let agree = 0, maxRel = 0, nonzero = 0, sumG = 0, sumJ = 0;
      for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
        const uvx = ((x + 0.5) / SIZE) * 0.2 + 0.3, uvy = ((y + 0.5) / SIZE) * 0.2 + 0.3;
        const j = ref.evalNdf(uvx, uvy, hx, hy, hz, 0.09, fp, 0, 0, fp)[0];
        const g = px[(y * SIZE + x) * 4];
        sumG += g; sumJ += j;
        const rel = Math.abs(g - j) / Math.max(Math.abs(j), 1e-3);
        if (rel > maxRel) maxRel = rel;
        if (rel < 0.03) agree++;
        if (j > 1e-3) nonzero++;
      }
      result.exact = { pixels: SIZE * SIZE, agree, maxRel, nonzero, meanGpu: sumG / (SIZE * SIZE), meanJs: sumJ / (SIZE * SIZE), smoothD: ref.smoothD(hx, hy, hz, 0.09) };
      rt.dispose(); mat.dispose();
    }

    // --- 2. Rendered reflectance: glint material vs plain GGX under an orthographic camera at several footprints ---
    const sceneG = new THREE.Scene();
    const light = new THREE.DirectionalLight(0xffffff, 3);
    light.position.set(0.35, 1, 0.2);
    sceneG.add(light);
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 1, 1).rotateX(-Math.PI / 2), null);
    sceneG.add(plane);
    const plain = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 1 });
    const glint = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 1 });
    const glintU = patchGlintMaterial(glint, { density: 4e5, microRoughness: 0.015, seed: 5, uvScale: 8 });
    const camG = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
    camG.position.set(0, 4, 0); camG.lookAt(0, 0, 0);
    const rtG = makeRT(SIZE, SIZE);
    const renderPlane = (mat, halfWidth) => {
      plane.material = mat;
      camG.left = -halfWidth; camG.right = halfWidth; camG.top = halfWidth; camG.bottom = -halfWidth; camG.updateProjectionMatrix();
      renderer.setRenderTarget(rtG); renderer.render(sceneG, camG); renderer.setRenderTarget(null);
      return lum(readRT(rtG), SIZE * SIZE);
    };
    const stats = (f) => {
      let s = 0, s2 = 0, mx = 0;
      for (let i = 0; i < f.length; i++) { s += f[i]; s2 += f[i] * f[i]; if (f[i] > mx) mx = f[i]; }
      const mean = s / f.length;
      return { mean, cv: Math.sqrt(Math.max(s2 / f.length - mean * mean, 0)) / Math.max(mean, 1e-9), max: mx };
    };
    const isolatedBright = (f, w, h, thresh) => {
      let n = 0;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const v = f[y * w + x];
        if (v < thresh) continue;
        let nb = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx || dy) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < h && xx >= 0 && xx < w) nb += f[yy * w + xx]; }
        if (v > 4 * (nb / 24)) n++;
      }
      return n;
    };
    result.render = [];
    for (const halfWidth of [0.02, 0.08, 0.3, 0.9]) {
      const p = stats(renderPlane(plain, halfWidth));
      const g = renderPlane(glint, halfWidth);
      const gs = stats(g);
      // Plane uv spans 2 world units and uvScale = 8 ⇒ glint-grid uv per pixel = 8·halfWidth/SIZE.
      result.render.push({ halfWidth, uvPerPx: (8 * halfWidth) / SIZE, plainMean: p.mean, glintMean: gs.mean, ratio: gs.mean / p.mean, cv: gs.cv, peakRatio: gs.max / p.mean, isolated: isolatedBright(g, SIZE, SIZE, 3 * p.mean), isolatedPlain: isolatedBright(renderPlane(plain, halfWidth), SIZE, SIZE, 3 * p.mean) });
    }

    // --- 3. Temporal stability under sub-pixel camera motion (pan 0.3 px/frame in x, 0.2 px/frame in z) ---
    // Paper: Gaussian pixel filter (σ = 0.5 px) over the 4D point process with a footprint-matched grid level.
    // Control: the same facets point-sampled (filter σ = 0.02 px ⇒ finest level, no footprint integration), which is
    // what an unfiltered glint lookup does: facets pop in/out as pixel centres sweep across them.
    const TEMP_HW = 0.08, TEMP_FRAMES = 12;
    const panFrames = (mat) => {
      const px = (2 * TEMP_HW) / SIZE;
      const fs = [];
      for (let i = 0; i < TEMP_FRAMES; i++) {
        camG.position.set(0.3 * px * i, 4, 0.2 * px * i);
        camG.lookAt(camG.position.x, 0, camG.position.z);
        fs.push(renderPlane(mat, TEMP_HW));
      }
      camG.position.set(0, 4, 0); camG.lookAt(0, 0, 0);
      return fs;
    };
    const clip = 4 * stats(renderPlane(plain, TEMP_HW)).mean;
    const scaleTo01 = (fs) => fs.map((f) => { const o = new Float32Array(f.length); for (let i = 0; i < f.length; i++) o[i] = Math.min(f[i] / clip, 1); return o; });
    // Exact motion compensation: the camera motion is known (0.3, 0.2) px/frame, so warp frame t-1 by it (bilinear;
    // axis order/sign chosen as the best of the 8 screen-axis candidates, per material) and report
    // Σ|I_t − warp(I_{t−1})| / Σ I_t. A band-limited (filtered) glint image translates; aliased glints pop.
    const shiftResidual = (fs) => {
      let best = Infinity;
      for (const [sx, sy] of [[0.3, 0.2], [0.2, 0.3]]) for (const gx of [-1, 1]) for (const gy of [-1, 1]) {
        const dx = gx * sx, dy = gy * sy;
        let num = 0, den = 0;
        for (let t = 1; t < fs.length; t++) {
          const a = fs[t - 1], b = fs[t];
          for (let y = 2; y < SIZE - 2; y++) for (let x = 2; x < SIZE - 2; x++) {
            const fx = x - dx, fy = y - dy, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
            const w = a[y0 * SIZE + x0] * (1 - tx) * (1 - ty) + a[y0 * SIZE + x0 + 1] * tx * (1 - ty) + a[(y0 + 1) * SIZE + x0] * (1 - tx) * ty + a[(y0 + 1) * SIZE + x0 + 1] * tx * ty;
            num += Math.abs(b[y * SIZE + x] - w); den += b[y * SIZE + x];
          }
        }
        best = Math.min(best, num / Math.max(den, 1e-9));
      }
      return best;
    };
    const tempOf = (fs) => {
      const scaled = scaleTo01(fs);
      const t = auditTemporalConsistency({ frames: scaled, width: SIZE, height: SIZE });
      return { flickerRatio: t.flickerRatio, flickeringPixels: t.flickeringPixels, activePixels: t.activePixels, meanWarpingError: t.meanWarpingError, relResidual: shiftResidual(scaled), ok: t.ok };
    };
    const filtered = tempOf(panFrames(glint));
    glintU.uGlintFilter.value = 0.02;
    const pointSampled = tempOf(panFrames(glint));
    glintU.uGlintFilter.value = 0.5;
    result.temporal = { filtered, pointSampled };

    // --- 4. Shader cost ---
    const beck = new THREE.MeshPhysicalMaterial({ roughness: 0.3, metalness: 1 });
    patchGlintMaterial(beck, { ndf: "beckmann", env: true, colorMix: 1 });
    plain.name = "plain-ggx"; glint.name = "glint-ggx"; beck.name = "glint-beckmann-env";
    const cost = await auditShaderComplexity({ THREE, materials: [plain, glint, beck], maxEstimatedAlu: 1e9 });
    result.cost = cost.materials.map((m) => ({ name: m.name, alu: m.estimatedAlu, tex: m.fragmentTexSamples, transcendental: m.transcendentalOps }));
    rtG.dispose();

    // ===================================================================================== wave textures
    const W = 512, H = 48;
    const rtW = makeRT(W, H);
    const sceneW = new THREE.Scene();
    const geoW = new THREE.PlaneGeometry(2, 2, 64, 64).rotateX(-Math.PI / 2);
    const metric = new WaveSurfaceMetric(geoW);
    const deformer = new StretchDeformer(geoW, { kind: "uniform", maxStretch: 10, metric });
    const puttyDeformer = new StretchDeformer(geoW, { kind: "putty", maxStretch: 10, metric });
    const lavaDeformer = new StretchDeformer(geoW, { kind: "lava", maxStretch: 10, metric });
    const meshW = new THREE.Mesh(geoW, null);
    sceneW.add(meshW);
    const camW = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
    camW.position.set(0, 5, 0); camW.lookAt(0, 0, 0); camW.up.set(0, 0, -1); camW.lookAt(0, 0, 0);
    const waveOpts = { directions: 32, frequency: 16, restScale: 2, contrast: 3, colorA: 0x000000, colorB: 0xffffff };
    const wmats = {};
    const mkW = (mode, metricKind) => { const m = new THREE.MeshBasicMaterial(); patchDeformableWaveTexture(m, { mode, metric: metricKind, ...waveOpts }); m.name = `wave-${mode}-${metricKind}`; return m; };
    wmats.advect = mkW("advect", "derivative");
    wmats.spectrum = mkW("spectrum", "derivative");
    wmats.isotropy = mkW("isotropy", "derivative");
    wmats.spectrumAttr = mkW("spectrum", "attribute");
    // Fixed 1.6×0.15 world window centred on the sheet (inside it at rest), so world-per-pixel is identical at rest
    // and under stretch.
    const WIN_W = 1.6, WIN_H = (WIN_W * H) / W;
    const frameWindow = () => {
      geoW.computeBoundingBox();
      const bb = geoW.boundingBox;
      const cx = 0.5 * (bb.min.x + bb.max.x), cz = 0.5 * (bb.min.z + bb.max.z);
      camW.position.set(cx, 5, cz); camW.lookAt(cx, 0, cz);
      camW.left = -WIN_W / 2; camW.right = WIN_W / 2; camW.top = WIN_H / 2; camW.bottom = -WIN_H / 2; camW.updateProjectionMatrix();
    };
    const renderWave = (mat, stretch) => {
      deformer.apply(stretch);
      frameWindow();
      meshW.material = mat;
      renderer.setRenderTarget(rtW); renderer.render(sceneW, camW); renderer.setRenderTarget(null);
      return { f: lum(readRT(rtW), W * H), worldPerPxX: WIN_W / W, worldPerPxZ: WIN_H / H };
    };
    // Feature size (world units) = sd_rest(I) / mean|∂I/∂axis|: an affine stretch by k along x multiplies it by exactly
    // k. The contrast is taken from the rest frame so a window that is small relative to a stretched feature does not
    // bias the estimate.
    const gradStats = (f, worldPerPxX, worldPerPxZ) => {
      let s = 0, s2 = 0, gx = 0, gz = 0, n = 0;
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const v = f[y * W + x];
        s += v; s2 += v * v; n++;
        gx += Math.abs(f[y * W + x + 1] - f[y * W + x - 1]) / (2 * worldPerPxX);
        gz += Math.abs(f[(y + 1) * W + x] - f[(y - 1) * W + x]) / (2 * worldPerPxZ);
      }
      return { sd: Math.sqrt(Math.max(s2 / n - (s / n) ** 2, 0)), gx: gx / n, gz: gz / n };
    };
    result.wave = {};
    for (const key of ["advect", "spectrum", "isotropy"]) {
      const rest = renderWave(wmats[key], 1);
      const str = renderWave(wmats[key], 10);
      const gr = gradStats(rest.f, rest.worldPerPxX, rest.worldPerPxZ), gs = gradStats(str.f, str.worldPerPxX, str.worldPerPxZ);
      const fr = { x: gr.sd / gr.gx, z: gr.sd / gr.gz }, fs = { x: gr.sd / gs.gx, z: gr.sd / gs.gz };
      result.wave[key] = { restLenX: fr.x, stretchLenX: fs.x, growthX: fs.x / fr.x, restLenZ: fr.z, stretchLenZ: fs.z, anisoStretched: fs.x / fs.z, contrastSd: gs.sd };
    }
    // Derivative (per-fragment, piecewise-constant per triangle) vs per-vertex averaged metric under the non-affine
    // putty / lava deformers at peak stretch 10×; compared against the texture's own contrast.
    result.wave.metricAgreement = {};
    for (const def of [puttyDeformer, lavaDeformer]) {
      def.apply(10);
      frameWindow();
      const renderWith = (mat) => { meshW.material = mat; renderer.setRenderTarget(rtW); renderer.render(sceneW, camW); renderer.setRenderTarget(null); return lum(readRT(rtW), W * H); };
      const a = renderWith(wmats.spectrum), b = renderWith(wmats.spectrumAttr);
      let diff = 0, s = 0, s2 = 0, n = 0;
      for (let i = 0; i < a.length; i++) { if (a[i] === 0 && b[i] === 0) continue; diff += Math.abs(a[i] - b[i]); s += a[i]; s2 += a[i] * a[i]; n++; }
      const mean = s / Math.max(n, 1);
      result.wave.metricAgreement[def.kind] = { meanAbsDiff: diff / Math.max(n, 1), sd: Math.sqrt(Math.max(s2 / Math.max(n, 1) - mean * mean, 0)), coverage: n / a.length };
      def.apply(1);
    }
    // Temporal consistency while the sheet stretches 8× → 9× (fixed world window).
    const temporalFor = (mat) => {
      const fs = [];
      for (let i = 0; i < 8; i++) {
        deformer.apply(8 + i / 7);
        frameWindow();
        meshW.material = mat;
        renderer.setRenderTarget(rtW); renderer.render(sceneW, camW); renderer.setRenderTarget(null);
        fs.push(lum(readRT(rtW), W * H));
      }
      const t = auditTemporalConsistency({ frames: fs, width: W, height: H, maxFlowPx: 6 });
      return { flickerRatio: t.flickerRatio, meanWarpingError: t.meanWarpingError, meanTof: t.meanTof, meanRawFrameDiff: t.meanRawFrameDiff, ok: t.ok, issues: t.issues };
    };
    result.waveTemporal = { spectrum: temporalFor(wmats.spectrum), isotropy: temporalFor(wmats.isotropy), advect: temporalFor(wmats.advect) };
    const wcost = await auditShaderComplexity({ THREE, materials: [wmats.advect, wmats.spectrum, wmats.isotropy], maxEstimatedAlu: 1e9 });
    result.waveCost = wcost.materials.map((m) => ({ name: m.name, alu: m.estimatedAlu, noise: m.noiseOps, transcendental: m.transcendentalOps }));
    rtW.dispose();
    return result;
  }, SIZE);
  ctx.assertNoErrors("glints-wavetex");
  return out;
});

// ----------------------------------------------------------------------------------------------- assertions
const ex = gpu.exact;
assert.ok(ex.nonzero > ex.pixels * 0.5, `reference NDF should be non-zero over most of the patch (${ex.nonzero}/${ex.pixels})`);
assert.ok(ex.agree >= ex.pixels * 0.985, `GPU NDF must match the JS reference (3% rel) on ≥98.5% of pixels: ${ex.agree}/${ex.pixels}, maxRel ${r3(ex.maxRel)}`);
assert.ok(Math.abs(ex.meanGpu / ex.meanJs - 1) < 0.01, `GPU/JS mean NDF ${ex.meanGpu} vs ${ex.meanJs}`);

const far = gpu.render[gpu.render.length - 1], near = gpu.render[0];
assert.ok(Math.abs(far.ratio - 1) < 0.05, `far-field rendered glint/plain reflectance ratio ${far.ratio}`);
assert.ok(far.cv < 0.15 && far.cv < near.cv / 50, `far-field rendered glint cv ${far.cv} (near ${near.cv})`);
assert.ok(near.isolated > 20, `close-up must show isolated sparkles: ${near.isolated}`);
assert.ok(near.cv > 1 && near.peakRatio > 10, `close-up must be sparkly (cv ${near.cv}, peak/plain ${near.peakRatio})`);
for (const r of gpu.render) assert.equal(r.isolatedPlain, 0, `plain GGX has no sparkles at halfWidth ${r.halfWidth}`);
for (let i = 1; i < gpu.render.length; i++) assert.ok(gpu.render[i].cv < gpu.render[i - 1].cv, "rendered cv must decrease with footprint");

const tf = gpu.temporal.filtered, tp = gpu.temporal.pointSampled;
assert.ok(tf.ok && tf.flickerRatio <= 0.12, `filtered glints must stay within the flicker budget under sub-pixel motion: ${JSON.stringify(tf)}`);
assert.ok(tf.flickerRatio < tp.flickerRatio / 2, `filtered glints must flicker less than the point-sampled control: ${tf.flickerRatio} vs ${tp.flickerRatio}`);
assert.ok(tf.relResidual < 0.5 && tp.relResidual > 1, `motion-compensated residual: filtered ${tf.relResidual} must be < 0.5, point-sampled control ${tp.relResidual} must pop (> 1)`);

const w = gpu.wave;
assert.ok(w.advect.growthX > 5, `uv-advected control must stretch with the surface: ×${r3(w.advect.growthX)}`);
assert.ok(w.spectrum.growthX < 2 && w.spectrum.growthX > 0.5, `spectrum rescaling feature growth ×${r3(w.spectrum.growthX)} must stay within 2× under 10× stretch`);
assert.ok(w.isotropy.growthX < 2 && w.isotropy.growthX > 0.5, `isotropy-preserving feature growth ×${r3(w.isotropy.growthX)} must stay within 2× under 10× stretch`);
assert.ok(w.advect.growthX / w.spectrum.growthX > 3, "the metric must discriminate rescaled from advected textures");
for (const [k, m] of Object.entries(w.metricAgreement)) {
  assert.ok(m.coverage > 0.9, `${k}: window must be covered by the sheet (${m.coverage})`);
  assert.ok(m.meanAbsDiff < 0.25 * m.sd, `${k}: derivative vs per-vertex metric renders differ by ${m.meanAbsDiff} (texture sd ${m.sd})`);
}
for (const k of ["spectrum", "isotropy"]) {
  const t = gpu.waveTemporal[k];
  assert.ok(t.flickerRatio <= 0.12, `${k}: flicker ${t.flickerRatio} (${t.issues})`);
  assert.ok(t.meanWarpingError <= 0.08, `${k}: warping error ${t.meanWarpingError} (${t.issues})`);
}

console.log(
  `PASS Glints(CPU): GGX mean/D ${cpu.ggx.map((r) => r3(r.ratio)).join(",")} cv ${cpu.ggx.map((r) => r3(r.cv)).join(",")} | ` +
    `Beckmann mean/D ${cpu.beckmann.map((r) => r3(r.ratio)).join(",")} cv ${cpu.beckmann.map((r) => r3(r.cv)).join(",")} (footprints 5e-4..0.1 uv)`,
);
console.log(`PASS Glints(GPU==JS): ${ex.agree}/${ex.pixels} pixels within 3% (maxRel ${r3(ex.maxRel)}), mean ${r3(ex.meanGpu)} vs ${r3(ex.meanJs)}, smooth D ${r3(ex.smoothD)}`);
console.log(
  `PASS Glints(render): ` +
    gpu.render.map((r) => `uv/px ${r.uvPerPx.toExponential(1)}: glint/plain ${r3(r.ratio)} cv ${r3(r.cv)} sparkles ${r.isolated} (plain ${r.isolatedPlain}) peak ${r3(r.peakRatio)}×`).join(" | "),
);
console.log(
  `PASS Glints(temporal, 0.36 px/frame pan): filtered flicker ${tf.flickerRatio} (${tf.flickeringPixels}/${tf.activePixels} px) motion-comp residual ${r3(tf.relResidual)} | ` +
    `point-sampled control flicker ${tp.flickerRatio} (${tp.flickeringPixels}/${tp.activePixels} px) residual ${r3(tp.relResidual)}`,
);
console.log(`PASS Glints(cost): ${gpu.cost.map((c) => `${c.name} ALU ${c.alu} tex ${c.tex} sfu ${c.transcendental}`).join(" | ")}`);
console.log(
  `PASS WaveTex(10× stretch): ` +
    ["advect", "spectrum", "isotropy"].map((k) => `${k} featureX ${r3(w[k].restLenX)}→${r3(w[k].stretchLenX)} (×${r3(w[k].growthX)}) featureZ ${r3(w[k].restLenZ)}→${r3(w[k].stretchLenZ)} aniso ${r3(w[k].anisoStretched)}`).join(" | ") +
    ` | derivative-vs-attribute metric (non-affine, 10×): ${Object.entries(w.metricAgreement).map(([k, m]) => `${k} |Δ| ${r3(m.meanAbsDiff)} vs sd ${r3(m.sd)}`).join(", ")}`,
);
console.log(`PASS WaveTex(temporal 8×→9×): ${Object.entries(gpu.waveTemporal).map(([k, t]) => `${k} flicker ${t.flickerRatio} warp ${t.meanWarpingError} tOF ${t.meanTof}`).join(" | ")}`);
console.log(`PASS WaveTex(cost): ${gpu.waveCost.map((c) => `${c.name} ALU ${c.alu} noise ${c.noise} sfu ${c.transcendental}`).join(" | ")}`);
