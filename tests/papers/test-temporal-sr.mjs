// T1 (Yang et al., TOG 2025, Mob-SS) temporal super-resolution + frame interpolation acceptance test.
// - VelocityBuffer motion vectors vs analytic motion of rigid / instanced / skinned / static / sky points
//   (jittered raster, negative control: camera-only motion assumption).
// - GPU edge-aware LUT super-resolution ("isr") vs a CPU port of 1_LUT_VSR/3LUT_Infer.py ISR().
// - SR quality vs a 4-spp native-resolution reference at 1/4 and 1/2 pixel counts (PSNR / SSIM, animated camera +
//   instanced + skinned motion): T1 must beat bilinear; the ISR-only share of that gain and the gap to a plain
//   jittered TAA upscale tuned by grid search (history alpha x kernel sharpness) are reported, not asserted.
// - Temporal stability (`auditTemporalConsistency`): T1 vs bilinear, ISR and tuned TAA; only >=10% wins that hold
//   are asserted, all other pairings printed; injected-flicker negative control.
// - Frame interpolation vs true mid frames: Mob-SS FG beats frame blending; flow fusion beats MV-only in shadows
//   of a moving light.
// - ms per pass (informative).
import assert from "node:assert/strict";
import { withHarnessPage } from "./browser.mjs";

const W = 192;
const H = 128;
const FRAMES = 24;
const WARMUP = 8;

const result = await withHarnessPage(
  async (page, ctx) => {
    const out = await page.evaluate(
      async ({ W, H, FRAMES, WARMUP }) => {
        const THREE = await import("three");
        const { TemporalSupersampler, FrameInterpolator } = await import("/packages/t1/TemporalSupersampler.js");
        const { VelocityBuffer } = await import("/packages/action-3d/VelocityBuffer.js");
        const { auditTemporalConsistency } = await import("/packages/qa/VfxMetrics.js");

        const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c"), antialias: false });
        renderer.setPixelRatio(1);
        renderer.setSize(W, H, false);
        renderer.shadowMap.enabled = true;
        const gl = renderer.getContext();

        // ------------------------------------------------------------------ deterministic animated scene
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0.18, 0.26, 0.42);
        const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, 60);
        const light = new THREE.DirectionalLight(0xffffff, 2.2);
        light.castShadow = true;
        light.shadow.mapSize.set(1024, 1024);
        Object.assign(light.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 30 });
        scene.add(light, light.target, new THREE.AmbientLight(0xffffff, 0.35));

        const texSize = 64;
        const texData = new Uint8Array(texSize * texSize * 4);
        for (let y = 0; y < texSize; y++) {
          for (let x = 0; x < texSize; x++) {
            const c = ((x >> 3) + (y >> 3)) & 1 ? 200 : 120;
            const o = (y * texSize + x) * 4;
            texData.set([c, c * 0.95, c * 0.85, 255], o);
          }
        }
        const groundTex = new THREE.DataTexture(texData, texSize, texSize);
        groundTex.wrapS = groundTex.wrapT = THREE.RepeatWrapping;
        groundTex.repeat.set(6, 6);
        groundTex.magFilter = THREE.LinearFilter;
        groundTex.minFilter = THREE.LinearMipmapLinearFilter;
        groundTex.generateMipmaps = true;
        groundTex.colorSpace = THREE.SRGBColorSpace;
        groundTex.needsUpdate = true;
        const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: groundTex, roughness: 0.9 }));
        ground.receiveShadow = true;
        scene.add(ground);

        const mat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6 });
        // Static thin geometry (fence posts + rails + wires): strong geometric aliasing at low resolution.
        for (let i = 0; i < 9; i++) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.4, 0.06), mat(0xf2e6c8));
          post.position.set(-3 + i * 0.75, 0.7, -1.6);
          post.castShadow = true;
          scene.add(post);
        }
        for (const y of [0.45, 0.95, 1.35]) {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.04, 0.04), mat(0xd8c49a));
          rail.position.set(0, y, -1.6);
          rail.castShadow = true;
          scene.add(rail);
        }
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 2.6, 16), mat(0x7a8a99));
        pole.position.set(1.6, 1.3, 1.2);
        pole.castShadow = true;
        scene.add(pole);

        // Rigid moving box (Mesh): translates along x.
        const box = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.9), mat(0xd23c2a));
        box.castShadow = true;
        scene.add(box);
        // Instanced spheres: pure per-instance translation.
        const INST = 6;
        const inst = new THREE.InstancedMesh(new THREE.SphereGeometry(0.28, 24, 16), mat(0x2f9be0), INST);
        inst.castShadow = true;
        scene.add(inst);
        // Skinned 2-bone cylinder bending over time.
        const cyl = new THREE.CylinderGeometry(0.16, 0.16, 1.8, 20, 18);
        cyl.translate(0, 0.9, 0);
        const skinIndex = [];
        const skinWeight = [];
        const cp = cyl.attributes.position;
        for (let i = 0; i < cp.count; i++) {
          const w = Math.min(1, Math.max(0, (cp.getY(i) - 0.7) / 0.4));
          skinIndex.push(0, 1, 0, 0);
          skinWeight.push(1 - w, w, 0, 0);
        }
        cyl.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
        cyl.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeight, 4));
        const b0 = new THREE.Bone();
        const b1 = new THREE.Bone();
        b1.position.y = 0.9;
        b0.add(b1);
        const skinned = new THREE.SkinnedMesh(cyl, mat(0x48c060));
        skinned.add(b0);
        skinned.bind(new THREE.Skeleton([b0, b1]));
        skinned.position.set(-1.7, 0, 0.6);
        skinned.castShadow = true;
        scene.add(skinned);

        const m4 = new THREE.Matrix4();
        const instOffset = (k, t, out) => out.set(-0.4 + 0.55 * k + 0.5 * Math.sin(1.7 * t + k), 0.32 + 0.25 * Math.abs(Math.sin(2.1 * t + k * 0.7)), 2.1 - 0.1 * k);
        const tmpV = new THREE.Vector3();
        function setTime(t, { lightSpeed = 0.35 } = {}) {
          const a = 0.35 + 0.22 * t;
          camera.position.set(6.2 * Math.sin(a), 2.4 + 0.25 * Math.sin(0.9 * t), 6.2 * Math.cos(a));
          camera.lookAt(0, 0.7, 0);
          camera.updateMatrixWorld();
          box.position.set(-0.2 + 1.1 * Math.sin(0.9 * t), 0.45, 0.2);
          box.rotation.y = 0.4 * t;
          for (let k = 0; k < INST; k++) inst.setMatrixAt(k, m4.makeTranslation(instOffset(k, t, tmpV)));
          inst.instanceMatrix.needsUpdate = true;
          b1.rotation.z = 0.7 * Math.sin(1.6 * t);
          b0.rotation.x = 0.15 * Math.sin(1.1 * t);
          const la = 0.8 + lightSpeed * t;
          light.position.set(5 * Math.cos(la), 6, 5 * Math.sin(la));
          scene.updateMatrixWorld(true);
          skinned.skeleton.update();
        }

        // ------------------------------------------------------------------ helpers
        const floatRT = (w, h) => new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
        const readRT = (rt) => {
          const buf = new Float32Array(rt.width * rt.height * 4);
          renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, buf);
          return buf;
        };
        const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        const g22 = (c) => Math.pow(Math.max(c, 0), 1 / 2.2);
        const enc = (c) => {
          c = Math.min(1, Math.max(0, c));
          return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
        };
        const toSrgb = (buf) => {
          const n = buf.length / 4;
          const o = new Float32Array(n * 3);
          for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) o[i * 3 + c] = enc(buf[i * 4 + c]);
          return o;
        };
        const psnr = (a, b, mask = null) => {
          let s = 0;
          let n = 0;
          for (let i = 0; i < a.length / 3; i++) {
            if (mask && !mask[i]) continue;
            for (let c = 0; c < 3; c++) {
              const d = a[i * 3 + c] - b[i * 3 + c];
              s += d * d;
            }
            n += 3;
          }
          return 10 * Math.log10(1 / Math.max(1e-12, s / Math.max(1, n)));
        };
        const gauss = [];
        for (let i = -5; i <= 5; i++) gauss.push(Math.exp(-(i * i) / (2 * 1.5 * 1.5)));
        const gsum = gauss.reduce((x, y) => x + y, 0);
        for (let i = 0; i < gauss.length; i++) gauss[i] /= gsum;
        const blur = (img, w, h) => {
          const tmp = new Float32Array(w * h);
          const o = new Float32Array(w * h);
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            let s = 0;
            for (let k = -5; k <= 5; k++) s += gauss[k + 5] * img[y * w + Math.min(w - 1, Math.max(0, x + k))];
            tmp[y * w + x] = s;
          }
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            let s = 0;
            for (let k = -5; k <= 5; k++) s += gauss[k + 5] * tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x];
            o[y * w + x] = s;
          }
          return o;
        };
        const ssim = (a, b, w, h) => {
          const n = w * h;
          const x = new Float32Array(n);
          const y = new Float32Array(n);
          for (let i = 0; i < n; i++) {
            x[i] = 0.299 * a[i * 3] + 0.587 * a[i * 3 + 1] + 0.114 * a[i * 3 + 2];
            y[i] = 0.299 * b[i * 3] + 0.587 * b[i * 3 + 1] + 0.114 * b[i * 3 + 2];
          }
          const xx = new Float32Array(n), yy = new Float32Array(n), xy = new Float32Array(n);
          for (let i = 0; i < n; i++) { xx[i] = x[i] * x[i]; yy[i] = y[i] * y[i]; xy[i] = x[i] * y[i]; }
          const mx = blur(x, w, h), my = blur(y, w, h), sxx = blur(xx, w, h), syy = blur(yy, w, h), sxy = blur(xy, w, h);
          const C1 = 0.01 ** 2, C2 = 0.03 ** 2;
          let s = 0, cnt = 0;
          for (let yy0 = 5; yy0 < h - 5; yy0++) for (let xx0 = 5; xx0 < w - 5; xx0++) {
            const i = yy0 * w + xx0;
            const vx = sxx[i] - mx[i] * mx[i], vy = syy[i] - my[i] * my[i], cxy = sxy[i] - mx[i] * my[i];
            s += ((2 * mx[i] * my[i] + C1) * (2 * cxy + C2)) / ((mx[i] ** 2 + my[i] ** 2 + C1) * (vx + vy + C2));
            cnt++;
          }
          return s / cnt;
        };
        const toRgba8 = (srgb) => {
          const n = srgb.length / 3;
          const o = new Uint8ClampedArray(n * 4);
          for (let i = 0; i < n; i++) {
            o[i * 4] = Math.round(srgb[i * 3] * 255);
            o[i * 4 + 1] = Math.round(srgb[i * 3 + 1] * 255);
            o[i * 4 + 2] = Math.round(srgb[i * 3 + 2] * 255);
            o[i * 4 + 3] = 255;
          }
          return o;
        };

        const res = {};

        // ------------------------------------------------------------------ 1. motion vectors vs analytic motion
        {
          const vb = new VelocityBuffer(renderer, { width: W, height: H });
          const rt = floatRT(W, H);
          const copy = new TemporalSupersampler(renderer, { width: W, height: H, scale: 1, mode: "bilinear" });
          // Large step (0.2 s) so every object class moves several pixels; raster jittered, MVs must not be.
          const t0 = 1.8;
          const t1 = 2.0;
          const J = [0.31, -0.27];
          const cam0 = { vp: new THREE.Matrix4() };
          setTime(t0);
          cam0.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
          const boxM0 = box.matrixWorld.clone();
          const skinPts0 = [];
          const skinIdx = [];
          const camDir0 = new THREE.Vector3();
          // Skinned tip vertices facing the camera.
          for (let i = 0; i < cp.count; i++) {
            if (cp.getY(i) < 1.55 || cp.getY(i) > 1.75) continue;
            const v = skinned.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(skinned.matrixWorld);
            const n = new THREE.Vector3(cp.getX(i), 0, cp.getZ(i)).normalize();
            if (n.dot(camDir0.copy(camera.position).sub(v).setY(0).normalize()) > 0.9) { skinIdx.push(i); skinPts0.push(v); }
          }
          vb.render(scene, camera, 0, 0);
          setTime(t1);
          vb.render(scene, camera, J[0], J[1]);
          copy.blit(vb.texture, rt, false);
          const vel = readRT(rt);
          const view1 = camera.matrixWorldInverse.clone();
          const vp1 = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
          const proj = (m, p) => {
            const v = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(m);
            return [(v.x / v.w) * 0.5 + 0.5, (v.y / v.w) * 0.5 + 0.5];
          };
          const samples = [];
          const sample = (label, p1, p0, dynamic) => {
            const uv1 = proj(vp1, p1);
            const uv0 = proj(cam0.vp, p0);
            const camOnly = proj(cam0.vp, p1);
            const px = Math.floor(uv1[0] * W + J[0]);
            const py = Math.floor(uv1[1] * H + J[1]);
            if (px < 1 || py < 1 || px >= W - 1 || py >= H - 1) return;
            const i = (py * W + px) * 4;
            // Visibility: the buffer's view depth must be this point's (skip occluded samples).
            const viewZ = -p1.clone().applyMatrix4(view1).z;
            if (Math.abs(vel[i + 2] - viewZ) > 0.03) return;
            const mv = [vel[i], vel[i + 1]];
            const exp = [uv1[0] - uv0[0], uv1[1] - uv0[1]];
            const expCam = [uv1[0] - camOnly[0], uv1[1] - camOnly[1]];
            samples.push({
              label,
              errPx: Math.hypot((mv[0] - exp[0]) * W, (mv[1] - exp[1]) * H),
              camOnlyErrPx: Math.hypot((mv[0] - expCam[0]) * W, (mv[1] - expCam[1]) * H),
              motionPx: Math.hypot(exp[0] * W, exp[1] * H),
              dynamicFlag: vel[i + 3],
              dynamic,
            });
          };
          // Rigid box: 3x3 points on every face that faces the camera.
          for (let axis = 0; axis < 3; axis++) {
            for (const sgn of [-1, 1]) {
              for (const a of [-0.25, 0, 0.25]) {
                for (const b of [-0.25, 0, 0.25]) {
                  const lp = [0, 0, 0];
                  lp[axis] = 0.45 * sgn;
                  lp[(axis + 1) % 3] = a;
                  lp[(axis + 2) % 3] = b;
                  const l = new THREE.Vector3(...lp);
                  const n = new THREE.Vector3().setComponent(axis, sgn);
                  const p1 = l.clone().applyMatrix4(box.matrixWorld);
                  if (n.transformDirection(box.matrixWorld).dot(camera.position.clone().sub(p1).normalize()) < 0.25) continue;
                  sample("mesh", p1, l.clone().applyMatrix4(boxM0), true);
                }
              }
            }
          }
          // Instances: front point of each sphere, pure translation.
          for (let k = 0; k < INST; k++) {
            const c1 = instOffset(k, t1, new THREE.Vector3());
            const c0 = instOffset(k, t0, new THREE.Vector3());
            const toCam = camera.position.clone().sub(c1).normalize().multiplyScalar(0.28);
            sample("instanced", c1.clone().add(toCam), c0.clone().add(toCam), true);
          }
          // Skinned tip vertices.
          for (let s = 0; s < skinIdx.length; s++) {
            const v1 = skinned.getVertexPosition(skinIdx[s], new THREE.Vector3()).applyMatrix4(skinned.matrixWorld);
            sample("skinned", v1, skinPts0[s], true);
          }
          // Static ground points.
          for (const gp of [[2.5, 0, 2.5], [-2.5, 0, 3], [3.5, 0, -0.5], [0.5, 0, 3.5]]) sample("static", new THREE.Vector3(...gp), new THREE.Vector3(...gp), false);
          // Sky (direction at infinity): use far points along view rays.
          for (const d of [[-0.6, 0.55], [0.7, 0.6]]) {
            const p = new THREE.Vector3(d[0], d[1], 0.999999).unproject(camera);
            const dir = p.clone().sub(camera.position).normalize();
            const p1 = camera.position.clone().addScaledVector(dir, 1e6);
            const v0 = new THREE.Vector4(dir.x, dir.y, dir.z, 0).applyMatrix4(cam0.vp);
            const uv1 = proj(vp1, p1);
            const uv0 = [(v0.x / v0.w) * 0.5 + 0.5, (v0.y / v0.w) * 0.5 + 0.5];
            const i = (Math.floor(uv1[1] * H + J[1]) * W + Math.floor(uv1[0] * W + J[0])) * 4;
            samples.push({ label: "sky", errPx: Math.hypot((vel[i] - (uv1[0] - uv0[0])) * W, (vel[i + 1] - (uv1[1] - uv0[1])) * H), camOnlyErrPx: NaN, motionPx: Math.hypot((uv1[0] - uv0[0]) * W, (uv1[1] - uv0[1]) * H), dynamicFlag: vel[i + 3], dynamic: false });
          }
          const by = {};
          for (const s of samples) {
            const g = (by[s.label] ||= { n: 0, maxErrPx: 0, minCamOnlyErrPx: Infinity, meanMotionPx: 0, dynamicOk: 0 });
            g.n++;
            g.maxErrPx = Math.max(g.maxErrPx, s.errPx);
            if (s.dynamic) g.minCamOnlyErrPx = Math.min(g.minCamOnlyErrPx, s.camOnlyErrPx);
            g.meanMotionPx += s.motionPx;
            if ((s.dynamicFlag > 0.5) === s.dynamic) g.dynamicOk++;
          }
          for (const g of Object.values(by)) g.meanMotionPx /= g.n;
          res.mv = by;
          vb.dispose();
          copy.dispose();
          rt.dispose();
        }

        // ------------------------------------------------------------------ 2. GPU ISR vs CPU port of ISR()
        {
          const sr = new TemporalSupersampler(renderer, { width: W, height: H, scale: 0.5, mode: "isr" });
          setTime(0.7);
          sr.render(scene, camera);
          const lw = sr.renderWidth, lh = sr.renderHeight;
          const lrRT = floatRT(lw, lh), hrRT = floatRT(lw * 2, lh * 2);
          sr.blit(sr.colorTarget.texture, lrRT);
          const color = readRT(lrRT);
          sr.blit(sr.velocity.texture, lrRT, false);
          const vel = readRT(lrRT);
          sr.blit(sr._isrTarget.texture, hrRT);
          const gpu = readRT(hrRT);
          const lut = (await import("/packages/t1/TemporalSupersampler.js")).decodeT1Lut();
          // Image (row-down) accessors over GL-ordered buffers.
          const at = (buf, x, y, c) => buf[((lh - 1 - y) * lw + x) * 4 + c];
          const rev = (x, y) => 1 / Math.max(at(vel, x, y, 2), 1e-4) + 0.01 * at(vel, x, y, 3);
          const DIR = [6, 6, 6, 6, 6, 6, 6, 6, 0, 2, 2, 2, 0, 0, 9, 0, 0, 8, 5, 5, 5, 0, 0, 1, 0, 0, 8, 3, 0, 0, 3, 0, 0, 3, 11, 8, 10, 0, 0, 0, 0, 0, 0, 0, 8, 5, 5, 5, 0, 0, 1, 0, 0, 8, 7, 0, 0, 7, 0, 0, 7, 4, 8, 7, 0, 0, 7, 0, 0, 7, 4, 8, 0, 5, 5, 7, 12, 1, 7, 4, 8];
          const OFF = { 1: [-1, 0], 2: [0, -1], 3: [1, 0], 4: [0, 1], 5: [-1, -1], 6: [1, -1], 7: [1, 1], 8: [-1, 1], 9: [-1, -1], 10: [1, -1], 11: [1, 1], 12: [-1, 1] };
          const tern = (d) => (d > 0.02 ? 1 : d < -0.02 ? -1 : 0);
          const ddir = new Int32Array((lw - 1) * (lh - 1));
          for (let y = 0; y < lh - 1; y++) for (let x = 0; x < lw - 1; x++) {
            const c = rev(x, y), r = rev(x + 1, y), b = rev(x, y + 1), br = rev(x + 1, y + 1);
            ddir[y * (lw - 1) + x] = DIR[(tern(c - r) + 1) * 27 + (tern(c - b) + 1) * 9 + (tern(b - br) + 1) * 3 + (tern(r - br) + 1)];
          }
          const dAt = (x, y) => ddir[Math.min(lh - 2, Math.max(0, y)) * (lw - 1) + Math.min(lw - 2, Math.max(0, x))];
          const refl = (i, n) => (i < 0 ? -i : i >= n ? 2 * n - 2 - i : i);
          const L = (x, y) => {
            x = refl(x, lw); y = refl(y, lh);
            return 0.5 * (g22(at(color, x, y, 2)) + g22(at(color, x, y, 0))) + g22(at(color, x, y, 1));
          };
          let maxErr = 0, sumErr = 0, cnt = 0, bad = 0, edgePatches = 0;
          for (let Y = 0; Y < lh * 2; Y++) for (let X = 0; X < lw * 2; X++) {
            const Xc = Math.min(2 * lw - 2, Math.max(1, X)), Yc = Math.min(2 * lh - 2, Math.max(1, Y));
            const px = (Xc - 1) >> 1, py = (Yc - 1) >> 1, sx = (Xc - 1) & 1, sy = (Yc - 1) & 1;
            const d0 = dAt(px, py);
            let d1, d2;
            if (d0) {
              const o = OFF[d0];
              d1 = dAt(px + o[0], py + o[1]);
              d2 = dAt(px - o[0], py - o[1]);
              if (sx === 0 && sy === 0) edgePatches++;
            } else {
              const dx = (L(px + 1, py) - L(px - 1, py)) + (L(px + 1, py + 1) - L(px - 1, py + 1)) + (L(px + 2, py) - L(px, py)) + (L(px + 2, py + 1) - L(px, py + 1));
              const dy = (L(px, py + 1) - L(px, py - 1)) + (L(px + 1, py + 1) - L(px + 1, py - 1)) + (L(px, py + 2) - L(px, py)) + (L(px + 1, py + 2) - L(px + 1, py));
              const dir = dx / (Math.abs(dx) + Math.abs(dy) + 1e-6);
              const st = Math.sqrt(dx * dx + dy * dy + 1e-6);
              d1 = Math.min(12, Math.max(0, Math.round((dir + 1) * 6)));
              d2 = Math.min(12, Math.max(0, Math.round(st * 6)));
            }
            const base = ((d0 * 169 + d1 * 13 + d2) * 4 + sy * 2 + sx) * 16;
            for (let c = 0; c < 3; c++) {
              let acc = 0;
              for (let ky = 0; ky < 4; ky++) for (let kx = 0; kx < 4; kx++) {
                const qx = Math.min(lw - 1, Math.max(0, px - 1 + kx)), qy = Math.min(lh - 1, Math.max(0, py - 1 + ky));
                acc += lut[base + ky * 4 + kx] * g22(at(color, qx, qy, c));
              }
              acc = Math.max(0, acc);
              const g = gpu[((2 * lh - 1 - Y) * 2 * lw + X) * 4 + c];
              const e = Math.abs(g - acc);
              maxErr = Math.max(maxErr, e);
              sumErr += e;
              cnt++;
              if (e > 0.01) bad++;
            }
          }
          res.isrCpu = { meanAbsErr: sumErr / cnt, maxAbsErr: maxErr, badFraction: bad / cnt, edgePatchFraction: edgePatches / ((lw - 1) * (lh - 1)) };
          sr.dispose();
          lrRT.dispose();
          hrRT.dispose();
        }

        // ------------------------------------------------------------------ 3. SR quality vs native 4-spp reference
        const refRT = new THREE.WebGLRenderTarget(W * 2, H * 2, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
        const refs = [];
        for (let k = 0; k < FRAMES; k++) {
          setTime(k / 30);
          renderer.setRenderTarget(refRT);
          renderer.clear();
          renderer.render(scene, camera);
          const big = readRT(refRT);
          const down = new Float32Array(W * H * 4);
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            for (let c = 0; c < 4; c++) {
              let s = 0;
              for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) s += big[((2 * y + dy) * 2 * W + 2 * x + dx) * 4 + c];
              down[(y * W + x) * 4 + c] = s / 4;
            }
          }
          refs.push(toSrgb(down));
        }
        renderer.setRenderTarget(null);
        refRT.dispose();

        const outRT = floatRT(W, H);
        const sr = {};
        const framesFor = {};
        const timings = {};
        const runMode = (scale, mode, opts, keepFrames) => {
          const s = new TemporalSupersampler(renderer, { width: W, height: H, scale, mode, ...opts });
          let ps = 0, ss = 0, n = 0;
          const frames = [];
          for (let k = 0; k < FRAMES; k++) {
            setTime(k / 30);
            s.render(scene, camera, outRT);
            if (k < WARMUP) continue;
            const img = toSrgb(readRT(outRT));
            ps += psnr(img, refs[k]);
            ss += ssim(img, refs[k], W, H);
            n++;
            if (keepFrames) frames.push(toRgba8(img));
          }
          return { s, out: { psnr: ps / n, ssim: ss / n, renderSize: [s.renderWidth, s.renderHeight] }, frames };
        };
        const timeUpscale = (s, key) => {
          // Informative cost of the reconstruction alone (inputs already rendered).
          const reps = 6;
          sync();
          const t0 = performance.now();
          for (let r = 0; r < reps; r++) s.upscale(s.colorTarget.texture, s.velocity.texture, undefined, 0, 0);
          sync();
          timings[key] = (performance.now() - t0) / reps;
        };
        // History alpha x kernel sharpness (1 = distance in input pixels, 2 = output pixels at 1/4).
        const TAA_ALPHAS = [0.1, 0.2, 0.3, 0.45, 0.6, 0.8, 1.0];
        const TAA_KERNELS = [1, 1.5, 2, 3];
        res.taaSweep = {};
        for (const [scaleName, scale] of [["quarter", 0.5], ["half", Math.SQRT1_2]]) {
          sr[scaleName] = {};
          // "t1j" (informative): T1 with the Mob-SS 8-frame 2x-grid jitter instead of the official jitter-free inference.
          for (const mode of ["bilinear", "isr", "t1", "t1j"]) {
            const { s, out, frames } = runMode(scale, mode === "t1j" ? "t1" : mode, { jitter: mode === "t1j" }, scaleName === "quarter");
            sr[scaleName][mode] = out;
            if (scaleName === "quarter") framesFor[mode] = frames;
            timeUpscale(s, `${mode}@${scaleName}`);
            s.dispose();
          }
          // Plain TAA upscale baseline: grid-search history alpha and kernel sharpness, keep the best-PSNR setting
          // (selected on this very sequence, i.e. biased in the baseline's favour).
          let best = null;
          res.taaSweep[scaleName] = [];
          for (const taaKernelScale of TAA_KERNELS) {
            for (const taaAlpha of TAA_ALPHAS) {
              const run = runMode(scale, "taa", { taaAlpha, taaKernelScale }, scaleName === "quarter");
              res.taaSweep[scaleName].push({ taaAlpha, taaKernelScale, psnr: run.out.psnr, ssim: run.out.ssim });
              if (!best || run.out.psnr > best.out.psnr) {
                best?.s.dispose();
                best = { ...run, taaAlpha, taaKernelScale };
              } else {
                run.s.dispose();
              }
            }
          }
          sr[scaleName].taa = { ...best.out, taaAlpha: best.taaAlpha, taaKernelScale: best.taaKernelScale };
          if (scaleName === "quarter") framesFor.taa = best.frames;
          timeUpscale(best.s, `taa@${scaleName}`);
          best.s.dispose();
        }
        // Temporal stability on the 1/4-pixel sequences.
        const audit = (frames) => auditTemporalConsistency({ frames, width: W, height: H, isRgba: true, maxAnalysisWidth: W });
        res.temporal = {};
        for (const mode of ["bilinear", "isr", "taa", "t1", "t1j"]) res.temporal[mode] = audit(framesFor[mode]);
        // Negative control: T1 frames with injected per-pixel alternating flicker.
        const flick = framesFor.t1.map((f, t) => {
          const g = new Uint8ClampedArray(f);
          for (let i = 0; i < g.length; i += 4) {
            const p = i >> 2;
            if (((p * 2654435761) >>> 28) & 1) continue;
            const d = (t & 1 ? 1 : -1) * 22;
            g[i] += d; g[i + 1] += d; g[i + 2] += d;
          }
          return g;
        });
        res.temporal.t1Flicker = audit(flick);
        res.sr = sr;

        // ------------------------------------------------------------------ 4. frame interpolation vs true mid frames
        {
          const vb = new VelocityBuffer(renderer, { width: W, height: H, shadowMask: true });
          const colorRT = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
          // Inputs and references are 2x2-supersampled (FG runs on anti-aliased SR output in Mob-SS).
          const aaRT = new THREE.WebGLRenderTarget(2 * W, 2 * H, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
          const midRT = floatRT(W, H);
          const shRT = floatRT(W, H);
          const fused = new FrameInterpolator(renderer, { renderWidth: W, renderHeight: H, useFlow: true });
          const mvOnly = new FrameInterpolator(renderer, { renderWidth: W, renderHeight: H, useFlow: false });
          const copy = new TemporalSupersampler(renderer, { width: W, height: H, scale: 1, mode: "bilinear" });
          const dt = 4 / 30;
          const lightSpeed = 1.2;
          let prevImg = null, prevShadow = null;
          const acc = { fg: 0, blend: 0, mvOnly: 0, fgShadow: 0, blendShadow: 0, mvOnlyShadow: 0, n: 0, flowBlocks: 0 };
          let fgMs = 0;
          const shadowOf = () => {
            copy.blit(vb.shadowTexture, shRT, false);
            const b = readRT(shRT);
            const m = new Float32Array(W * H);
            for (let i = 0; i < W * H; i++) m[i] = b[i * 4 + 3];
            return m;
          };
          const selRT = floatRT(fused._select0.width, fused._select0.height);
          for (let k = 0; k < 10; k++) {
            const t = 0.5 + k * dt;
            setTime(t, { lightSpeed });
            renderer.setRenderTarget(aaRT);
            renderer.clear();
            renderer.render(scene, camera);
            copy.blit(aaRT.texture, colorRT);
            vb.render(scene, camera);
            vb.renderShadowMask(scene, camera);
            copy.blit(colorRT.texture, midRT);
            const img = toSrgb(readRT(midRT));
            const shadow = shadowOf();
            sync();
            const tf0 = performance.now();
            fused.update(colorRT.texture, vb.texture, vb.shadowTexture);
            if (k >= 2) fused.interpolate(midRT, 0.5);
            sync();
            if (k >= 2) fgMs += performance.now() - tf0;
            mvOnly.update(colorRT.texture, vb.texture, vb.shadowTexture);
            if (k >= 2) {
              const fg = toSrgb(readRT(midRT));
              copy.blit(fused.selectTexture, selRT);
              const sel = readRT(selRT);
              for (let i = 0; i < sel.length; i += 4) if (sel[i] > 0.5) acc.flowBlocks++;
              mvOnly.interpolate(midRT, 0.5);
              const mo = toSrgb(readRT(midRT));
              // True mid frame.
              setTime(t - dt / 2, { lightSpeed });
              renderer.setRenderTarget(aaRT);
              renderer.clear();
              renderer.render(scene, camera);
              copy.blit(aaRT.texture, midRT);
              const ref = toSrgb(readRT(midRT));
              const blend = new Float32Array(img.length);
              for (let i = 0; i < img.length; i++) blend[i] = 0.5 * (img[i] + prevImg[i]);
              const mask = new Uint8Array(W * H);
              let mcount = 0;
              for (let i = 0; i < W * H; i++) if (shadow[i] > 0.1 || prevShadow[i] > 0.1) { mask[i] = 1; mcount++; }
              acc.fg += psnr(fg, ref);
              acc.blend += psnr(blend, ref);
              acc.mvOnly += psnr(mo, ref);
              acc.fgShadow += psnr(fg, ref, mask);
              acc.blendShadow += psnr(blend, ref, mask);
              acc.mvOnlyShadow += psnr(mo, ref, mask);
              acc.n++;
              acc.shadowPixels = mcount;
              setTime(t, { lightSpeed });
            }
            prevImg = img;
            prevShadow = shadow;
          }
          res.fg = {
            psnr: acc.fg / acc.n,
            blendPsnr: acc.blend / acc.n,
            mvOnlyPsnr: acc.mvOnly / acc.n,
            shadowPsnr: acc.fgShadow / acc.n,
            shadowBlendPsnr: acc.blendShadow / acc.n,
            shadowMvOnlyPsnr: acc.mvOnlyShadow / acc.n,
            flowBlocksPerFrame: acc.flowBlocks / acc.n,
            shadowPixels: acc.shadowPixels,
            frames: acc.n,
          };
          timings["fg update+interpolate"] = fgMs / acc.n;
          vb.dispose();
          fused.dispose();
          mvOnly.dispose();
          copy.dispose();
          colorRT.dispose();
          aaRT.dispose();
          midRT.dispose();
          shRT.dispose();
          selRT.dispose();
        }
        res.timings = timings;
        return res;
      },
      { W, H, FRAMES, WARMUP },
    );
    ctx.assertNoErrors("temporal-sr");
    return out;
  },
  { width: W, height: H, timeoutMs: 170000 },
);

const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : String(x));
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : String(x));

// 1. Motion vectors vs analytic motion.
const mv = result.mv;
for (const label of ["mesh", "instanced", "skinned", "static", "sky"]) {
  const g = mv[label];
  assert.ok(g && g.n >= 2, `motion vectors: too few visible ${label} samples (${g?.n})`);
  assert.ok(g.maxErrPx < 0.15, `motion vectors: ${label} max error ${f3(g.maxErrPx)} px (motion ${f2(g.meanMotionPx)} px)`);
  assert.equal(g.dynamicOk, g.n, `motion vectors: ${label} dynamic flag wrong on ${g.n - g.dynamicOk}/${g.n} samples`);
}
for (const label of ["mesh", "instanced", "skinned"]) {
  // Negative control: a camera-only (static-world) motion model misses object motion by far more than the error.
  assert.ok(mv[label].minCamOnlyErrPx > 5 * mv[label].maxErrPx, `motion vectors: ${label} camera-only control ${f3(mv[label].minCamOnlyErrPx)} px does not discriminate`);
}
console.log(
  `PASS motion vectors (jittered raster, 0.2 s step): max err px ${["mesh", "instanced", "skinned", "static", "sky"].map((l) => `${l} ${f3(mv[l].maxErrPx)} (n=${mv[l].n}, motion ${f2(mv[l].meanMotionPx)})`).join(", ")}; ` +
    `camera-only control min err px mesh ${f3(mv.mesh.minCamOnlyErrPx)} instanced ${f3(mv.instanced.minCamOnlyErrPx)} skinned ${f3(mv.skinned.minCamOnlyErrPx)}`,
);

// 2. GPU edge-aware LUT ISR == CPU port of the official ISR().
const isr = result.isrCpu;
assert.ok(isr.maxAbsErr < 2e-3 && isr.badFraction === 0, `ISR GPU vs CPU reference: max ${isr.maxAbsErr}`);
assert.ok(isr.edgePatchFraction > 0.02, `ISR: too few depth-edge patches (${isr.edgePatchFraction})`);
console.log(`PASS ISR GPU vs CPU port of 3LUT_Infer.ISR: mean |err| ${isr.meanAbsErr.toExponential(2)}, max ${isr.maxAbsErr.toExponential(2)}, edge patches ${(100 * isr.edgePatchFraction).toFixed(1)}%`);

// 3. SR quality at equal render budget vs 4-spp native reference.
for (const [scaleName, label] of [["quarter", "1/4"], ["half", "1/2"]]) {
  const s = result.sr[scaleName];
  assert.ok(s.t1.psnr > s.bilinear.psnr + 0.1, `SR ${label}: T1 PSNR ${f2(s.t1.psnr)} not above bilinear ${f2(s.bilinear.psnr)}`);
  assert.ok(s.t1.ssim > s.bilinear.ssim, `SR ${label}: T1 SSIM ${f4(s.t1.ssim)} not above bilinear ${f4(s.bilinear.ssim)}`);
  assert.ok(s.isr.psnr > s.bilinear.psnr, `SR ${label}: ISR PSNR ${f2(s.isr.psnr)} not above bilinear ${f2(s.bilinear.psnr)}`);
  const gain = s.t1.psnr - s.bilinear.psnr;
  const isrShare = (s.isr.psnr - s.bilinear.psnr) / gain;
  console.log(
    `PASS SR ${label} pixels (render ${s.t1.renderSize.join("x")} -> 192x128) PSNR/SSIM: T1 ${f2(s.t1.psnr)}/${f4(s.t1.ssim)} > bilinear ` +
      `${f2(s.bilinear.psnr)}/${f4(s.bilinear.ssim)} (+${f2(gain)} dB, ${(100 * isrShare).toFixed(0)}% of it from the spatial ISR stage alone: ` +
      `ISR ${f2(s.isr.psnr)}/${f4(s.isr.ssim)}; T1+jitter ${f2(s.t1j.psnr)}/${f4(s.t1j.ssim)})`,
  );
  // Tuned plain TAA upscale (best of the alpha x kernel grid on this sequence): reported, not claimed beaten.
  const gap = s.t1.psnr - s.taa.psnr;
  console.log(
    `INFO SR ${label} tuned TAA-upscale (alpha ${s.taa.taaAlpha}, kernel x${s.taa.taaKernelScale}) ${f2(s.taa.psnr)}/${f4(s.taa.ssim)}: ` +
      `T1 ${gap >= 0 ? "ahead" : "behind"} by ${f2(Math.abs(gap))} dB PSNR, ${f4(Math.abs(s.t1.ssim - s.taa.ssim))} SSIM ` +
      `(${s.t1.ssim >= s.taa.ssim ? "ahead" : "behind"}); TAA needs sub-pixel jitter, T1 runs jitter-free`,
  );
}
for (const [scaleName, sweep] of Object.entries(result.taaSweep)) {
  console.log(`INFO TAA grid ${scaleName} (kernel x, alpha -> PSNR): ${sweep.map((e) => `${e.taaKernelScale}/${e.taaAlpha}:${f2(e.psnr)}`).join(" ")}`);
}

// 4. Temporal stability vs every baseline (+ injected-flicker negative control). Only strict wins are asserted.
const tc = result.temporal;
const tcWins = [];
const tcTies = [];
for (const base of ["bilinear", "isr", "taa"]) {
  for (const [metric, key] of [["flicker", "flickerRatio"], ["tOF", "meanTof"], ["warp", "meanWarpingError"]]) {
    const a = tc.t1[key];
    const b = tc[base][key];
    if (a < 0.9 * b) tcWins.push(`${metric}<${base}`);
    else tcTies.push(`${metric} vs ${base} ${a <= b ? "tie/marginal" : "worse"} (${f4(a)} vs ${f4(b)})`);
  }
}
// Wins that hold on this scene and are asserted (all other pairings are printed as ties / losses).
for (const w of ["flicker<isr", "flicker<taa", "tOF<bilinear", "tOF<isr", "tOF<taa", "warp<isr", "warp<taa"]) {
  assert.ok(tcWins.includes(w), `temporal: expected T1 ${w} (>=10% better); got wins [${tcWins.join(", ")}]`);
}
assert.ok(tc.t1.ok, `temporal: T1 audit failed: ${tc.t1.issues.join("; ")}`);
assert.ok(!tc.t1Flicker.ok && tc.t1Flicker.flickerRatio > 20 * tc.t1.flickerRatio, "temporal: injected flicker control not detected");
const tcLine = (k) => `${k} warp ${f4(tc[k].meanWarpingError)} flicker ${f4(tc[k].flickerRatio)} tOF ${f3(tc[k].meanTof)}`;
console.log(
  `PASS temporal stability (auditTemporalConsistency, 1/4 px, 16 frames; T1 >=10% better on: ${tcWins.join(", ")}; not better: ${tcTies.join("; ") || "none"}): ` +
    `${["t1", "bilinear", "isr", "taa", "t1j"].map(tcLine).join("; ")}; injected-flicker control flicker ${f4(tc.t1Flicker.flickerRatio)} (ok=${tc.t1Flicker.ok})`,
);

// 5. Frame interpolation vs true mid frames.
const fg = result.fg;
assert.ok(fg.psnr > fg.blendPsnr + 0.5, `FG: interpolated PSNR ${f2(fg.psnr)} not above frame blending ${f2(fg.blendPsnr)}`);
assert.ok(fg.psnr > fg.mvOnlyPsnr, `FG: flow+MV fusion ${f2(fg.psnr)} not above MV-only ${f2(fg.mvOnlyPsnr)}`);
assert.ok(fg.shadowPsnr > fg.shadowMvOnlyPsnr + 0.5, `FG shadows: fusion ${f2(fg.shadowPsnr)} not above MV-only ${f2(fg.shadowMvOnlyPsnr)}`);
assert.ok(fg.flowBlocksPerFrame > 0 && fg.shadowPixels < 192 * 128 * 0.5, "FG: optical flow never selected / shadow mask degenerate");
console.log(
  `PASS frame interpolation (${fg.frames} mid frames, moving camera/objects/light): PSNR Mob-SS FG ${f2(fg.psnr)} > blend ${f2(fg.blendPsnr)}, MV-only ${f2(fg.mvOnlyPsnr)}; ` +
    `shadow pixels ${f2(fg.shadowPsnr)} vs MV-only ${f2(fg.shadowMvOnlyPsnr)}, blend ${f2(fg.shadowBlendPsnr)}; flow blocks/frame ${f2(fg.flowBlocksPerFrame)}`,
);

// 6. Cost (informative; SwiftShader CPU rasterizer).
console.log(`INFO ms per pass (SwiftShader): ${Object.entries(result.timings).map(([k, v]) => `${k} ${f2(v)}`).join(", ")}`);
