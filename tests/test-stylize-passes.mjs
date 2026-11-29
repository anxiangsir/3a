// StylizePasses (NanGuard / PixelArt / Kuwahara / InkOutline / TiltShift) and PostProcessStack.insertPass, on the
// headless SwiftShader WebGL2 harness:
//  - NanGuard: NaN / ±Inf texels become the mean of their finite neighbours, finite texels pass bit-exact, and a
//    bloom fed through the guard stays finite where the unguarded bloom smears NaN (negative control).
//  - PixelArt: every output pixel is exactly a palette colour and constant inside its (offset) block; nearest-colour
//    snap is exact for palette inputs; ordered dither mixes palette colours on gradients; deterministic.
//  - Kuwahara: flat-noise variance drops sharply while a step edge keeps its full contrast (box blur = control).
//  - InkOutline: lines on depth discontinuities and folds (perspective and orthographic), none on flat faces even at
//    grazing angles where the naive linear-depth second difference would fire (control); hatching only on dark
//    surfaces with constant on-screen density near and far (log2 LOD).
//  - TiltShift: blur grows with distance from the focal band (screen and depth modes); Bayer quantization levels.
//  - PostProcessStack: no inserted pass == the committed stack bit-for-bit; insert + remove restores it; anchors.
//  - Full stylized stack renders error-free, ends in palette colours, and its passes allocate nothing per frame.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HARNESS_UNSUPPORTED_REASON, withHarnessPage } from "./papers/browser.mjs";

if (HARNESS_UNSUPPORTED_REASON) {
  console.log(`SKIP StylizePasses GPU checks: ${HARNESS_UNSUPPORTED_REASON}`);
  process.exit(0);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = spawnSync("git", ["show", "HEAD:packages/action-3d/PostProcessStack.js"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 24 });
const origStackSource = git.status === 0 ? git.stdout : null;

const r3 = (x) => Math.round(x * 1000) / 1000;

const gpu = await withHarnessPage(async (page, ctx) => {
  if (origStackSource) {
    await page.route("**/__orig__/PostProcessStack.js", (route) =>
      route.fulfill({ status: 200, contentType: "text/javascript", body: origStackSource }));
  }

  const result = await page.evaluate(async ({ hasOrig }) => {
    const THREE = await import("three");
    const S = await import("/packages/action-3d/StylizePasses.js");
    const { PostProcessStack } = await import("/packages/action-3d/PostProcessStack.js");
    const { createSeededRng } = await import("/packages/action-3d/InstancedScatter.js");
    const { EffectComposer } = await import("three/addons/postprocessing/EffectComposer.js");
    const { TexturePass } = await import("three/addons/postprocessing/TexturePass.js");
    const { UnrealBloomPass } = await import("three/addons/postprocessing/UnrealBloomPass.js");

    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c"), antialias: false });
    renderer.setPixelRatio(1);
    renderer.setSize(256, 256, false);
    const gl = renderer.getContext();
    const out = {};

    const floatRT = (w, h, depth = false) => new THREE.WebGLRenderTarget(w, h, {
      type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: depth,
    });
    const halfRT = (w, h) => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true });
    const read = (rt) => {
      const b = new Float32Array(rt.width * rt.height * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, b);
      return b;
    };
    const readHalf = (rt) => {
      const b = new Uint16Array(rt.width * rt.height * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, b);
      return b;
    };
    const floatInput = (w, h, data) => {
      const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
      t.minFilter = t.magFilter = THREE.NearestFilter;
      t.needsUpdate = true;
      return { texture: t, width: w, height: h };
    };
    const halfInput = (w, h, data) => {
      const d = new Uint16Array(data.length);
      for (let i = 0; i < data.length; i++) d[i] = THREE.DataUtils.toHalfFloat(data[i]);
      const t = new THREE.DataTexture(d, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return { texture: t, width: w, height: h };
    };
    const runPass = (pass, input, w, h) => {
      const rt = floatRT(w, h);
      pass.setSize(w, h);
      pass.render(renderer, rt, input, 1 / 60, false);
      renderer.setRenderTarget(null);
      const px = read(rt);
      rt.dispose();
      return px;
    };
    const variance = (vals) => {
      let s = 0, s2 = 0;
      for (const v of vals) { s += v; s2 += v * v; }
      const m = s / vals.length;
      return s2 / vals.length - m * m;
    };

    // ------------------------------------------------------------------------------------------------ NanGuard
    {
      const W = 32, H = 24;
      const data = new Float32Array(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        data[i] = 0.5 + 2.5 * x / W; data[i + 1] = 0.25 + y / H; data[i + 2] = 0.1 * ((x * 7 + y * 3) % 5); data[i + 3] = 1;
      }
      const bad = [];
      const poison = (x, y, ch, v) => { data[(y * W + x) * 4 + ch] = v; bad.push(y * W + x); };
      poison(5, 5, 0, NaN); poison(5, 5, 1, NaN); poison(5, 5, 2, NaN);
      poison(12, 9, 1, NaN);                 // a single bad channel poisons the texel
      poison(20, 4, 0, Infinity);
      poison(25, 15, 2, -Infinity);
      poison(0, 0, 0, NaN);                  // corner: only 3 neighbours exist
      for (const [x, y] of [[9, 18], [10, 18], [9, 19], [10, 19]]) poison(x, y, 0, NaN); // 2x2 cluster
      poison(31, 23, 3, NaN);                // alpha channel
      const badSet = new Set(bad);
      const px = runPass(new S.NanGuardPass(), floatInput(W, H, data), W, H);
      let nonFinite = 0, maxErrBad = 0, maxErrGood = 0;
      for (let p = 0; p < W * H; p++) {
        for (let c = 0; c < 4; c++) if (!Number.isFinite(px[p * 4 + c])) nonFinite++;
        const x = p % W, y = (p / W) | 0;
        if (badSet.has(p)) {
          const sum = [0, 0, 0, 0]; let n = 0;
          for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
            const qx = x + i, qy = y + j, q = qy * W + qx;
            if ((i === 0 && j === 0) || qx < 0 || qy < 0 || qx >= W || qy >= H || badSet.has(q)) continue;
            for (let c = 0; c < 4; c++) sum[c] += data[q * 4 + c];
            n++;
          }
          for (let c = 0; c < 4; c++) maxErrBad = Math.max(maxErrBad, Math.abs(px[p * 4 + c] - sum[c] / n));
        } else {
          for (let c = 0; c < 4; c++) maxErrGood = Math.max(maxErrGood, Math.abs(px[p * 4 + c] - data[p * 4 + c]));
        }
      }

      // Bloom with and without the guard in front (composer: TexturePass -> [NanGuard] -> UnrealBloomPass).
      const bloomRun = (guard) => {
        const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType }));
        composer.renderToScreen = false;
        composer.setPixelRatio(1);
        composer.setSize(W, H);
        composer.addPass(new TexturePass(floatInput(W, H, data).texture));
        if (guard) composer.addPass(new S.NanGuardPass());
        composer.addPass(new UnrealBloomPass(new THREE.Vector2(W, H), 1.2, 0.6, 0.5));
        composer.render(1 / 60);
        const b = read(composer.readBuffer);
        let n = 0;
        for (let p = 0; p < W * H; p++) if (!Number.isFinite(b[p * 4]) || !Number.isFinite(b[p * 4 + 1]) || !Number.isFinite(b[p * 4 + 2])) n++;
        composer.dispose();
        return n;
      };
      out.nan = { pixels: W * H, badTexels: badSet.size, nonFinite, maxErrBad, maxErrGood, bloomUnguarded: bloomRun(false), bloomGuarded: bloomRun(true) };
    }

    // ------------------------------------------------------------------------------------------------ PixelArt
    {
      const palette = [0x1b1b2f, 0x3f5e96, 0x6fc3a0, 0xf2e5b8, 0xd9614c, 0x8a3c7a];
      const triples = palette.map((h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255]);
      const W = 62, H = 50, PS = 4;
      const rng = createSeededRng(7);
      const data = new Float32Array(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        data[i] = x / W + (rng() - 0.5) * 0.1; data[i + 1] = y / H; data[i + 2] = 0.5 + 0.4 * Math.sin(x * 0.2 + y * 0.1); data[i + 3] = 1;
      }
      const check = (px, ox, oy) => {
        let offPalette = 0, blockBreaks = 0;
        const used = new Set();
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const r = px[i] * 255, g = px[i + 1] * 255, b = px[i + 2] * 255;
          const k = triples.findIndex((t) => Math.abs(t[0] - r) < 2e-3 && Math.abs(t[1] - g) < 2e-3 && Math.abs(t[2] - b) < 2e-3);
          if (k < 0) offPalette++; else used.add(k);
          const bx = Math.floor((x + ox) / PS) * PS - ox, by = Math.floor((y + oy) / PS) * PS - oy;
          const ax = Math.max(0, bx), ay = Math.max(0, by);
          const a = (ay * W + ax) * 4;
          if (px[a] !== px[i] || px[a + 1] !== px[i + 1] || px[a + 2] !== px[i + 2]) blockBreaks++;
        }
        return { offPalette, blockBreaks, used: used.size };
      };
      const pass = new S.PixelArtPass({ pixelSize: PS, palette, dither: 0.12 });
      const input = floatInput(W, H, data);
      const a = runPass(pass, input, W, H);
      const b = runPass(pass, input, W, H);
      let identical = true;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { identical = false; break; }
      pass.offset.set(1, 2);
      const shifted = check(runPass(pass, input, W, H), 1, 2);
      pass.offset.set(0, 0);

      // Exact palette colours map to themselves (no dither); a flat mid-gray with dither mixes ≥ 2 colours.
      const exact = [];
      for (let k = 0; k < palette.length; k++) {
        const flat = new Float32Array(16 * 16 * 4);
        for (let i = 0; i < 16 * 16; i++) { flat[i * 4] = triples[k][0] / 255; flat[i * 4 + 1] = triples[k][1] / 255; flat[i * 4 + 2] = triples[k][2] / 255; flat[i * 4 + 3] = 1; }
        const p = new S.PixelArtPass({ pixelSize: 4, palette, dither: 0 });
        const o = runPass(p, floatInput(16, 16, flat), 16, 16);
        let ok = true;
        for (let i = 0; i < 16 * 16; i++) if (Math.abs(o[i * 4] * 255 - triples[k][0]) > 2e-3 || Math.abs(o[i * 4 + 1] * 255 - triples[k][1]) > 2e-3 || Math.abs(o[i * 4 + 2] * 255 - triples[k][2]) > 2e-3) ok = false;
        exact.push(ok);
        p.dispose();
      }
      out.pixel = { ...check(a, 0, 0), shifted, identical, exact };
      pass.dispose();
    }

    // ------------------------------------------------------------------------------------------------ Kuwahara
    {
      const W = 64, H = 64;
      const rng = createSeededRng(11);
      const flat = new Float32Array(W * H * 4), step = new Float32Array(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const n = (rng() - 0.5) * 0.3;
        flat[i] = flat[i + 1] = flat[i + 2] = 0.5 + n; flat[i + 3] = 1;
        const e = (x < 32 ? 0.2 : 0.8) + (rng() - 0.5) * 0.1;
        step[i] = step[i + 1] = step[i + 2] = e; step[i + 3] = 1;
      }
      const pass = new S.KuwaharaPass({ radius: 4 });
      const fo = runPass(pass, floatInput(W, H, flat), W, H);
      const so = runPass(pass, floatInput(W, H, step), W, H);
      const interior = (buf) => { const v = []; for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) v.push(buf[(y * W + x) * 4]); return v; };
      const colMean = (buf, x) => { let s = 0; for (let y = 8; y < 56; y++) s += buf[(y * W + x) * 4]; return s / 48; };
      const boxBlurCol = (x) => { // CPU control: 9×9 box blur of the step image
        let s = 0, n = 0;
        for (let y = 8; y < 56; y++) for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) { s += step[((y + j) * W + x + i) * 4]; n++; }
        return s / n;
      };
      const sideVar = (buf, x0, x1) => { const v = []; for (let y = 8; y < 56; y++) for (let x = x0; x < x1; x++) v.push(buf[(y * W + x) * 4]); return variance(v); };
      out.kuwahara = {
        flatVarIn: variance(interior(flat)),
        flatVarOut: variance(interior(fo)),
        contrastIn: colMean(step, 33) - colMean(step, 30),
        contrastOut: colMean(so, 33) - colMean(so, 30),
        contrastAdjOut: colMean(so, 32) - colMean(so, 31),
        contrastBox: boxBlurCol(33) - boxBlurCol(30),
        sideVarIn: sideVar(step, 8, 28),
        sideVarOut: sideVar(so, 8, 28),
      };
      pass.dispose();
    }

    // ------------------------------------------------------------------------------------------------ InkOutline
    {
      const W = 128, H = 128;
      const white = new Float32Array(W * H * 4).fill(1);
      const whiteIn = floatInput(W, H, white);
      const lineOf = (px) => { const l = new Float32Array(W * H); for (let i = 0; i < W * H; i++) l[i] = 1 - px[i * 4]; return l; };
      const maxNear = (l, x, y, r) => {
        let m = 0;
        for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
          const qx = Math.round(x) + i, qy = Math.round(y) + j;
          if (qx >= 0 && qy >= 0 && qx < W && qy < H) m = Math.max(m, l[qy * W + qx]);
        }
        return m;
      };
      const toPx = (cam, x, y, z) => { const v = new THREE.Vector3(x, y, z).project(cam); return [(v.x * 0.5 + 0.5) * W - 0.5, (v.y * 0.5 + 0.5) * H - 0.5]; };
      const crisp = { wobble: 0, pressure: 0, color: 0x000000 };

      const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial());
      const planeScene = new THREE.Scene();
      planeScene.add(ground.clone());
      const boxScene = new THREE.Scene();
      boxScene.add(ground.clone());
      const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
      box.position.set(0, 1, 0);
      box.rotation.y = Math.PI / 4;
      boxScene.add(box);

      // Grazing camera: the plane fills the frame, top rows ~7° above the horizon.
      const graze = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
      graze.position.set(0, 2, 0);
      graze.lookAt(0, 0, -3.2);
      graze.updateMatrixWorld();
      const planeDefaults = new S.InkOutlinePass({ scene: planeScene, camera: graze });
      const planeDefaultLines = lineOf(runPass(planeDefaults, whiteIn, W, H));
      const planeCrisp = new S.InkOutlinePass({ scene: planeScene, camera: graze, ...crisp });
      const planeCrispLines = lineOf(runPass(planeCrisp, whiteIn, W, H));
      // Same plane at an 80× tighter threshold: the 1/z measure stays clean, while the naive second difference of
      // linear depth (control, same pre-pass, same stencil) fires across the far half of the plane.
      const TIGHT = 1e-3;
      const planeTight = new S.InkOutlinePass({ scene: planeScene, camera: graze, ...crisp, depthThreshold: TIGHT });
      const planeTightMax = lineOf(runPass(planeTight, whiteIn, W, H)).reduce((m, v) => Math.max(m, v), 0);
      const g = read(planeCrisp.prepass.target);
      let naive = 0, covered = 0;
      for (let y = 1; y < H - 1; y++) for (let x = 0; x < W; x++) {
        const z = (yy) => g[(yy * W + x) * 4 + 3];
        if (z(y) > 0) covered++;
        if (Math.abs(z(y + 1) + z(y - 1) - 2 * z(y)) > TIGHT) naive++;
      }
      planeTight.dispose();
      const maxOf = (l) => l.reduce((m, v) => Math.max(m, v), 0);

      const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
      cam.position.set(0, 4.5, 7);
      cam.lookAt(0, 0.8, 0);
      cam.updateMatrixWorld();
      const s2 = Math.SQRT2;
      const silhouettes = [[-s2 / 2, 2, -s2 / 2], [s2 / 2, 2, -s2 / 2], [-s2, 1, 0], [s2, 1, 0]];
      const foldPts = [[0, 1, s2], [0, 1.5, s2]];
      const flatPts = [[0, 2, 0], [-s2 / 2, 1, s2 / 2], [s2 / 2, 1, s2 / 2], [-3.2, 0, 2.6], [3.2, 0, 2.2], [0, 0, 3.6]];
      const sample = (lines, pts, r) => pts.map(([x, y, z]) => { const [px, py] = toPx(cam, x, y, z); return { px: Math.round(px), py: Math.round(py), v: maxNear(lines, px, py, r) }; });

      const depthOnly = new S.InkOutlinePass({ scene: boxScene, camera: cam, ...crisp, foldLow: 2, foldHigh: 3 });
      const foldOnly = new S.InkOutlinePass({ scene: boxScene, camera: cam, ...crisp, depthThreshold: 1e9 });
      const both = new S.InkOutlinePass({ scene: boxScene, camera: cam, ...crisp });
      const lDepth = lineOf(runPass(depthOnly, whiteIn, W, H));
      const lFold = lineOf(runPass(foldOnly, whiteIn, W, H));
      const lBoth = lineOf(runPass(both, whiteIn, W, H));

      // Orthographic path.
      const ortho = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
      ortho.position.set(0, 8, 8);
      ortho.lookAt(0, 0.5, 0);
      ortho.updateMatrixWorld();
      const orthoPass = new S.InkOutlinePass({ scene: boxScene, camera: ortho, ...crisp });
      const lOrtho = lineOf(runPass(orthoPass, whiteIn, W, H));
      const orthoPx = (x, y, z) => { const v = new THREE.Vector3(x, y, z).project(ortho); return [(v.x * 0.5 + 0.5) * W - 0.5, (v.y * 0.5 + 0.5) * H - 0.5]; };
      const orthoSil = [[-s2 / 2, 2, -s2 / 2], [s2 / 2, 2, -s2 / 2]].map(([x, y, z]) => maxNear(lOrtho, ...orthoPx(x, y, z), 2));
      const orthoFlat = [[-3.5, 0, 3], [3.5, 0, 3], [0, 2, 0]].map(([x, y, z]) => maxNear(lOrtho, ...orthoPx(x, y, z), 1));
      const orthoPlanePass = new S.InkOutlinePass({ scene: planeScene, camera: ortho, ...crisp });
      const orthoPlaneMax = maxOf(lineOf(runPass(orthoPlanePass, whiteIn, W, H)));

      // Hatching on the grazing plane: dark input -> white ink marks; bright input -> none.
      const flatColor = (v) => floatInput(W, H, new Float32Array(W * H * 4).fill(v));
      const hatchDark = new S.InkOutlinePass({ scene: planeScene, camera: graze, hatch: 1, color: 0xffffff, wobble: 0, pressure: 0 });
      const hd = runPass(hatchDark, flatColor(0.02), W, H);
      const coverage = (y0, y1) => { let n = 0, c = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) { n++; if (hd[(y * W + x) * 4] > 0.3) c++; } return c / n; };
      const hatchBright = new S.InkOutlinePass({ scene: planeScene, camera: graze, hatch: 1, color: 0x000000, wobble: 0, pressure: 0 });
      const hb = runPass(hatchBright, flatColor(0.9), W, H);
      let brightMarks = 0;
      for (let i = 0; i < W * H; i++) if (hb[i * 4] < 0.85) brightMarks++;
      // Depth of the near / far bands, to show the bands really are at very different distances.
      const bandDepth = (y0, y1) => { let s = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) { s += g[(y * W + x) * 4 + 3]; n++; } return s / n; };

      out.ink = {
        planeDefaultMax: maxOf(planeDefaultLines),
        planeCrispMax: maxOf(planeCrispLines),
        naiveFires: naive,
        planeTightMax,
        covered,
        silhouettes: sample(lDepth, silhouettes, 2),
        folds: sample(lFold, foldPts, 2),
        flat: sample(lBoth, flatPts, 1),
        orthoSil,
        orthoFlat,
        orthoPlaneMax,
        hatchNear: coverage(0, 32),
        hatchFar: coverage(96, 128),
        nearDepth: bandDepth(0, 32),
        farDepth: bandDepth(96, 128),
        brightMarks,
      };
      for (const p of [planeDefaults, planeCrisp, depthOnly, foldOnly, both, orthoPass, orthoPlanePass, hatchDark, hatchBright]) p.dispose();
    }

    // ------------------------------------------------------------------------------------------------ TiltShift
    {
      const contrast = (buf, w, x0, x1, y0, y1) => {
        let s = 0, n = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          s += Math.abs(buf[i + 4] - buf[i]) + Math.abs(buf[i + w * 4] - buf[i]);
          n++;
        }
        return s / n;
      };
      // Screen band: 1-px checkerboard, focus at mid-height.
      const W = 64, H = 128;
      const chk = new Float32Array(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = (x + y) & 1; const i = (y * W + x) * 4; chk[i] = chk[i + 1] = chk[i + 2] = v; chk[i + 3] = 1; }
      const screen = new S.TiltShiftPass({ focus: 0.5, focusRange: 0.05, blurRange: 0.3, maxRadius: 6 });
      const so = runPass(screen, halfInput(W, H, chk), W, H);
      const bands = [];
      for (let k = 0; k < 7; k++) { // rows at increasing distance above the focus row (mirror below)
        const yUp = 64 + k * 8, yDn = 63 - k * 8 - 6;
        bands.push((contrast(so, W, 4, 60, yUp, yUp + 6) + contrast(so, W, 4, 60, yDn, yDn + 6)) / 2);
      }
      screen.levels = 8;
      screen.pixelScale = 2;
      const q = runPass(screen, halfInput(W, H, chk), W, H);
      let offLevel = 0;
      for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) { const v = q[i * 4 + c] * 8; if (Math.abs(v - Math.round(v)) > 1e-3) offLevel++; }

      // Depth band: three checkered cards at 6 / 12 / 24 m with equal screen size, focus at 6 m.
      const SZ = 128;
      const tex = new THREE.DataTexture(new Uint8Array(8 * 8 * 4).map((_, i) => (i % 4 === 3 ? 255 : (((i >> 2) % 8) + ((i >> 5) | 0)) & 1 ? 255 : 0)), 8, 8);
      tex.minFilter = tex.magFilter = THREE.NearestFilter;
      tex.needsUpdate = true;
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
      const t30 = Math.tan(Math.PI / 6);
      const cards = [[6, -0.62], [12, 0], [24, 0.62]];
      for (const [z, ndcX] of cards) {
        const size = 0.35 * t30 * z;
        const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: tex }));
        m.position.set(ndcX * t30 * z, 0, -z);
        scene.add(m);
      }
      const color = halfRT(SZ, SZ);
      renderer.setRenderTarget(color);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      const prepass = new S.NormalDepthPass(scene, camera);
      prepass.setSize(SZ, SZ);
      prepass.render(renderer);
      const depthPass = new S.TiltShiftPass({ prepass, focus: 6, focusRange: 0.5, blurRange: 12, maxRadius: 8 });
      const din = read((() => { const rt = floatRT(SZ, SZ); renderer.setRenderTarget(rt); renderer.render(scene, camera); renderer.setRenderTarget(null); return rt; })());
      const dout = runPass(depthPass, color, SZ, SZ);
      const cardRatio = cards.map(([, ndcX]) => {
        const cx = Math.round((ndcX * 0.5 + 0.5) * SZ), cy = SZ / 2;
        return contrast(dout, SZ, cx - 6, cx + 6, cy - 6, cy + 6) / Math.max(1e-6, contrast(din, SZ, cx - 6, cx + 6, cy - 6, cy + 6));
      });
      out.tilt = { bands, offLevel, cardRatio };
      depthPass.dispose(); prepass.dispose(); screen.dispose(); color.dispose();
    }

    // ------------------------------------------------------------------------------------- PostProcessStack identity
    {
      const SZ = 96;
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x203040);
      scene.add(new THREE.DirectionalLight(0xffffff, 2));
      scene.add(new THREE.AmbientLight(0x404040, 1));
      const boxM = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x88aa55, roughness: 0.6 }));
      boxM.rotation.set(0.4, 0.7, 0);
      scene.add(boxM);
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.35, 24, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 4, 2) }));
      glow.position.set(0.9, 0.5, 0.3);
      scene.add(glow);
      const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
      camera.position.set(0, 0.5, 3.2);
      camera.lookAt(0, 0, 0);
      const opts = { width: SZ, height: SZ, bloom: { strength: 0.6, radius: 0.4, threshold: 1 }, vignette: 0.3 };
      const shoot = (stack) => { stack.composer.renderToScreen = false; stack.render(); return readHalf(stack.composer.readBuffer); };
      const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

      const stack = new PostProcessStack(renderer, scene, camera, opts);
      const base = shoot(stack);
      const names = stack.composer.passes.map((p) => p.constructor.name);
      let vsOrig = null;
      if (hasOrig) {
        const { PostProcessStack: Orig } = await import("/__orig__/PostProcessStack.js");
        const orig = new Orig(renderer, scene, camera, opts);
        const ref = shoot(orig);
        vsOrig = { same: same(base, ref), passes: orig.composer.passes.map((p) => p.constructor.name).join(",") };
        orig.dispose();
      }
      const guard = new S.NanGuardPass();
      const pixel = new S.PixelArtPass({ pixelSize: 3 });
      const prepass = new S.NormalDepthPass(scene, camera);
      const ink = new S.InkOutlinePass({ prepass, camera });
      stack.insertPass(guard, { before: "bloom" });
      stack.insertPass(pixel, { after: "output" });
      stack.insertPass(prepass, { after: "scene" });
      stack.insertPass(ink, { before: "bloom" });
      const order = stack.composer.passes.map((p) => (p === guard ? "guard" : p === pixel ? "pixel" : p === prepass ? "prepass" : p === ink ? "ink" : p.constructor.name));
      const styled = shoot(stack);
      const removed = [guard, pixel, prepass, ink].map((p) => stack.removePass(p));
      const restored = shoot(stack);
      const errors = [];
      for (const bad of [{ before: "scene" }, { before: "bogus" }, { before: "bloom", after: "output" }]) {
        try { stack.insertPass(new S.NanGuardPass(), bad); errors.push(null); } catch (e) { errors.push(e.constructor.name); }
      }
      const noBloom = new PostProcessStack(renderer, scene, camera, { width: SZ, height: SZ, vignette: 0.3 });
      const nb = new S.NanGuardPass();
      noBloom.insertPass(nb, { before: "bloom" });
      const noBloomOrder = noBloom.composer.passes.map((p) => (p === nb ? "guard" : p.constructor.name));
      const defaultPos = new S.NanGuardPass();
      noBloom.insertPass(defaultPos);
      const defaultIndex = noBloom.composer.passes.indexOf(defaultPos);
      out.stack = {
        names, vsOrig, order, removed, restoredSame: same(base, restored), styledDiffers: !same(base, styled), errors, noBloomOrder,
        defaultBeforeOutput: noBloom.composer.passes[defaultIndex + 1] === noBloom.outputPass, removeUnknown: stack.removePass(nb),
      };
      noBloom.dispose(); stack.dispose(); guard.dispose(); pixel.dispose(); prepass.dispose(); ink.dispose(); defaultPos.dispose(); nb.dispose();
    }

    // ------------------------------------------------------------------- full stylized stack (kept for the alloc probe)
    {
      const SZ = 64;
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x8899aa);
      scene.add(new THREE.DirectionalLight(0xffffff, 2.5), new THREE.AmbientLight(0x606060, 1));
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x6b8f4e }));
      scene.add(ground);
      for (let i = 0; i < 5; i++) {
        const m = new THREE.Mesh(i % 2 ? new THREE.SphereGeometry(0.6, 20, 10) : new THREE.BoxGeometry(1, 1.4, 1), new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(i / 5, 0.6, 0.5) }));
        m.position.set(-3 + i * 1.5, 0.7, -i);
        scene.add(m);
      }
      const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
      camera.position.set(0, 3, 6);
      camera.lookAt(0, 0.5, -1);
      const stack = new PostProcessStack(renderer, scene, camera, { width: SZ, height: SZ, bloom: { strength: 0.4, radius: 0.4, threshold: 1 }, vignette: 0.25 });
      const prepass = new S.NormalDepthPass(scene, camera);
      const palette = [0x10141f, 0x3a4466, 0x5a8f5a, 0xb6d58a, 0xe8d8a8, 0xc0603a, 0x7fb3d5, 0xf4f0e6];
      const passes = {
        prepass,
        guard: new S.NanGuardPass(),
        kuwahara: new S.KuwaharaPass({ radius: 3 }),
        ink: new S.InkOutlinePass({ prepass, camera, hatch: 0.6 }),
        tilt: new S.TiltShiftPass({ prepass, focus: 6, maxRadius: 5 }),
        pixel: new S.PixelArtPass({ pixelSize: 2, palette }),
      };
      stack.insertPass(passes.prepass, { after: "scene" });
      stack.insertPass(passes.guard, { before: "bloom" });
      stack.insertPass(passes.kuwahara, { before: "bloom" });
      stack.insertPass(passes.ink, { before: "bloom" });
      stack.insertPass(passes.tilt, { before: "vignette" });
      stack.insertPass(passes.pixel, { after: "output" });
      stack.composer.renderToScreen = false;
      stack.render();
      const triples = palette.map((h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255]);
      const half = readHalf(stack.composer.readBuffer);
      let offPalette = 0, nonFinite = 0;
      const used = new Set();
      for (let i = 0; i < SZ * SZ; i++) {
        const rgb = [0, 1, 2].map((c) => THREE.DataUtils.fromHalfFloat(half[i * 4 + c]) * 255);
        if (!rgb.every(Number.isFinite)) nonFinite++;
        const k = triples.findIndex((t) => Math.abs(t[0] - rgb[0]) < 0.25 && Math.abs(t[1] - rgb[1]) < 0.25 && Math.abs(t[2] - rgb[2]) < 0.25);
        if (k < 0) offPalette++; else used.add(k);
      }
      stack.composer.renderToScreen = true;
      stack.render();
      out.full = { offPalette, nonFinite, used: used.size, glError: gl.getError(), passes: stack.composer.passes.length };
      window.__allocProbe = { stack, frames: (n) => { for (let i = 0; i < n; i++) stack.render(); } };
      window.__allocProbe.frames(400); // warm-up: JIT tiers + lazily sized targets
    }
    return out;
  }, { hasOrig: !!origStackSource });
  ctx.assertNoErrors("stylize passes");

  // Allocation probe: sample every JS allocation during 120 full-stack frames.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.startSampling", { samplingInterval: 32, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  await page.evaluate(() => {
    const control = [];
    for (let i = 0; i < 120; i++) {
      window.__allocProbe.frames(1);
      control.push({ frame: i, pad: [i, i, i, i] }); // positive control: this frame does allocate
    }
    window.__allocControl = control.length;
  });
  const { profile } = await cdp.send("HeapProfiler.stopSampling");
  const ours = {};
  let total = 0;
  const walk = (node) => {
    total += node.selfSize;
    const m = (node.callFrame.url || "").match(/(StylizePasses|PostProcessStack)\.js/);
    if (m && node.selfSize > 0) {
      const key = `${node.callFrame.functionName || "(anon)"}@${m[1]}:${node.callFrame.lineNumber + 1}`;
      ours[key] = (ours[key] || 0) + node.selfSize;
    }
    for (const c of node.children) walk(c);
  };
  walk(profile.head);
  ctx.assertNoErrors("stylize passes (alloc probe)");
  return { ...result, alloc: { ours, total } };
}, { width: 256, height: 256, timeoutMs: 300000 });

// --------------------------------------------------------------------------------------------------- assertions
const n = gpu.nan;
assert.equal(n.nonFinite, 0, `NanGuard output must be all finite (${n.nonFinite} non-finite channels)`);
assert.ok(n.maxErrBad < 1e-5, `poisoned texels must equal the mean of their finite neighbours (max err ${n.maxErrBad})`);
assert.equal(n.maxErrGood, 0, "finite texels must pass through bit-exact");
assert.ok(n.bloomUnguarded > 20, `control: unguarded bloom must smear NaN/Inf (${n.bloomUnguarded} bad pixels)`);
assert.equal(n.bloomGuarded, 0, `bloom behind NanGuard must stay finite (${n.bloomGuarded} bad pixels)`);

const p = gpu.pixel;
assert.equal(p.offPalette, 0, `every PixelArt pixel must be a palette colour (${p.offPalette} off-palette)`);
assert.equal(p.blockBreaks, 0, `PixelArt output must be constant inside 4×4 blocks (${p.blockBreaks} breaks)`);
assert.equal(p.shifted.offPalette, 0, "offset grid: palette only");
assert.equal(p.shifted.blockBreaks, 0, "offset grid: blocks follow the offset");
assert.ok(p.used >= 4, `gradient input must use several palette colours (used ${p.used})`);
assert.ok(p.identical, "PixelArt must be deterministic");
assert.deepEqual(p.exact, p.exact.map(() => true), `palette colours must map to themselves: ${p.exact}`);

const k = gpu.kuwahara;
assert.ok(k.flatVarOut < 0.2 * k.flatVarIn, `Kuwahara must flatten noise: var ${k.flatVarIn} -> ${k.flatVarOut}`);
assert.ok(k.contrastOut > 0.9 * k.contrastIn, `Kuwahara must keep the step contrast: ${k.contrastIn} -> ${k.contrastOut}`);
assert.ok(k.contrastAdjOut > 0.8 * k.contrastIn, `Kuwahara edge must stay sharp across adjacent columns: ${k.contrastAdjOut}`);
assert.ok(k.contrastBox < 0.5 * k.contrastIn, `control: a box blur of equal radius must lose the edge (${k.contrastBox})`);
assert.ok(k.sideVarOut < 0.3 * k.sideVarIn, `Kuwahara must flatten noise beside the edge: ${k.sideVarIn} -> ${k.sideVarOut}`);

const ink = gpu.ink;
assert.ok(ink.covered > 128 * 120, `grazing plane must fill the frame (${ink.covered})`);
assert.ok(ink.planeCrispMax < 0.02, `no ink on a flat plane at grazing angles (max ${ink.planeCrispMax})`);
assert.ok(ink.planeDefaultMax < 0.02, `no ink on a flat plane with default wobble/pressure (max ${ink.planeDefaultMax})`);
assert.ok(ink.planeTightMax < 0.02, `1/z measure must stay clean on the plane even at threshold 1e-3 (max ${ink.planeTightMax})`);
assert.ok(ink.naiveFires > 500, `control: naive linear-depth second difference must fire on the grazing plane at 1e-3 (${ink.naiveFires} px)`);
for (const s of ink.silhouettes) assert.ok(s.v > 0.5, `depth-discontinuity line missing at px ${s.px},${s.py} (${s.v})`);
for (const s of ink.folds) assert.ok(s.v > 0.5, `fold line missing at px ${s.px},${s.py} (${s.v})`);
for (const s of ink.flat) assert.ok(s.v < 0.05, `flat face must stay clean at px ${s.px},${s.py} (${s.v})`);
for (const v of ink.orthoSil) assert.ok(v > 0.5, `orthographic silhouette line missing (${v})`);
for (const v of ink.orthoFlat) assert.ok(v < 0.05, `orthographic flat face must stay clean (${v})`);
assert.ok(ink.orthoPlaneMax < 0.02, `orthographic plane must stay clean (${ink.orthoPlaneMax})`);
assert.ok(ink.farDepth > 3 * ink.nearDepth, `hatch bands must span depth (${ink.nearDepth} vs ${ink.farDepth})`);
assert.ok(ink.hatchNear > 0.1 && ink.hatchFar > 0.1, `dark surfaces must be hatched near and far (${ink.hatchNear}, ${ink.hatchFar})`);
assert.ok(ink.hatchNear / ink.hatchFar < 2 && ink.hatchNear / ink.hatchFar > 0.5, `hatch density must stay on-screen constant via LOD (${ink.hatchNear} vs ${ink.hatchFar})`);
assert.equal(ink.brightMarks, 0, "bright surfaces must not be hatched");

const t = gpu.tilt;
for (let i = 1; i < t.bands.length; i++) assert.ok(t.bands[i] <= t.bands[i - 1] + 0.02, `screen tilt-shift blur must grow away from the band: ${t.bands.map(r3)}`);
assert.ok(t.bands[0] > 1.5 && t.bands[t.bands.length - 1] < 0.3 * t.bands[0], `focus band sharp, far rows blurred: ${t.bands.map(r3)}`);
assert.equal(t.offLevel, 0, "levels = 8 must quantize every channel to k/8");
assert.ok(t.cardRatio[0] > 0.85, `in-focus card must stay sharp (${t.cardRatio[0]})`);
assert.ok(t.cardRatio[0] > t.cardRatio[1] + 0.1 && t.cardRatio[1] > t.cardRatio[2] + 0.05, `depth blur must grow with distance from focus: ${t.cardRatio.map(r3)}`);

const st = gpu.stack;
assert.deepEqual(st.names, ["RenderPass", "UnrealBloomPass", "ShaderPass", "OutputPass"], "stack passes without inserts");
if (st.vsOrig) {
  assert.equal(st.vsOrig.passes, st.names.join(","), "same pass list as the committed stack");
  assert.ok(st.vsOrig.same, "no inserted pass: output must equal the committed PostProcessStack bit-for-bit");
}
assert.deepEqual(st.order, ["RenderPass", "prepass", "guard", "ink", "UnrealBloomPass", "ShaderPass", "OutputPass", "pixel"], "insertPass anchors");
assert.ok(st.styledDiffers, "inserted passes must change the image");
assert.deepEqual(st.removed, [true, true, true, true]);
assert.ok(st.restoredSame, "removing every inserted pass must restore the original output bit-for-bit");
assert.deepEqual(st.errors, ["RangeError", "RangeError", "TypeError"], "invalid anchors must throw");
assert.deepEqual(st.noBloomOrder, ["RenderPass", "guard", "ShaderPass", "OutputPass"], "{ before: 'bloom' } without bloom lands before vignette");
assert.ok(st.defaultBeforeOutput, "default anchor is before the output pass");
assert.equal(st.removeUnknown, false);

const f = gpu.full;
assert.equal(f.nonFinite, 0);
assert.equal(f.offPalette, 0, `full stylized stack must end in palette colours (${f.offPalette} off)`);
assert.ok(f.used >= 3, `full stack uses several palette colours (${f.used})`);
assert.equal(f.glError, 0, "no GL error");

const a = gpu.alloc;
assert.ok(a.total > 0, "allocation profiler must record the positive control");
assert.deepEqual(a.ours, {}, `StylizePasses / PostProcessStack must not allocate per frame: ${JSON.stringify(a.ours)}`);

console.log(`PASS NanGuard: ${n.badTexels} poisoned texels -> neighbour mean (max err ${n.maxErrBad.toExponential(1)}), finite texels bit-exact; bloom non-finite px unguarded ${n.bloomUnguarded} vs guarded ${n.bloomGuarded}`);
console.log(`PASS PixelArt: 0 off-palette, 0 block breaks (offset grid too), ${p.used} colours used, deterministic, palette colours fixed points`);
console.log(`PASS Kuwahara: flat-noise var ${r3(k.flatVarIn * 1000)}e-3 -> ${r3(k.flatVarOut * 1000)}e-3, edge contrast ${r3(k.contrastIn)} -> ${r3(k.contrastOut)} (adjacent cols ${r3(k.contrastAdjOut)}; box-blur control ${r3(k.contrastBox)})`);
console.log(`PASS InkOutline: grazing plane max line ${r3(ink.planeCrispMax)} (at threshold 1e-3: ${r3(ink.planeTightMax)}, naive z'' control fires on ${ink.naiveFires} px), silhouettes ${ink.silhouettes.map((s) => r3(s.v))}, folds ${ink.folds.map((s) => r3(s.v))}, flat ${ink.flat.map((s) => r3(s.v))}, ortho sil ${ink.orthoSil.map(r3)}; hatch near/far ${r3(ink.hatchNear)}/${r3(ink.hatchFar)} at depth ${r3(ink.nearDepth)}/${r3(ink.farDepth)}`);
console.log(`PASS TiltShift: screen-band contrast ${t.bands.map(r3).join(" > ")}; depth cards 6/12/24 m contrast kept ${t.cardRatio.map(r3).join(" > ")}; levels=8 exact`);
console.log(`PASS PostProcessStack: no-insert output ${st.vsOrig ? "== committed stack bit-for-bit" : "(git HEAD unavailable)"}, insert/remove restores bit-for-bit, anchors ${st.order.join(" > ")}`);
console.log(`PASS Full stylized stack: ${f.passes} passes, ${f.used} palette colours, no GL error; per-frame allocations in our code: 0 bytes (profiler sampled ${a.total} bytes total)`);
