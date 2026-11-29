// Probe GI papers: DDGI (Majercik et al., JCGT 2019), Mobile-DDGI (You et al., I3D 2026) and MobileRC
// (Yu et al., CGF / EGSR 2026). Measures, at equal ray budget and against Monte Carlo references:
//  1. DDGI probe irradiance converges to a CPU Monte Carlo reference (single bounce: exact CPU check of the GPU
//     tracer; multi bounce: CPU path-traced reference), and a light change propagates within N frames
//     (negative control: plain hysteresis without the change trigger).
//  2. Mobile-DDGI (freshman + importance + round-robin under a fixed probe budget) reaches near full-DDGI on-screen
//     error with ~10% of the rays, beats plain round-robin at the same budget (negative control) and re-prioritises
//     when the camera turns to another room.
//  3. MobileRC: path tracing terminated into the trained SH plenoxel cache has lower error than plain path tracing at
//     equal samples / equal time; training converges; memory and ms are reported.
import assert from "node:assert/strict";
import { withHarnessPage } from "./browser.mjs";

const result = await withHarnessPage(async (page, ctx) => {
  // ---------------------------------------------------------------- shared page helpers
  await page.evaluate(async () => {
    const THREE = await import("three");
    const { GpuSceneBVH } = await import("/packages/action-3d/GpuSceneBVH.js");
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    const mulberry = (seed) => () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c") });
    const addWall = (scene, w, h, color, pos, rx, ry) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ color }));
      m.rotation.set(rx, ry, 0);
      m.position.copy(pos);
      scene.add(m);
      return m;
    };
    const addBox = (scene, size, pos, color, ry = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), new THREE.MeshStandardMaterial({ color }));
      m.position.copy(pos);
      m.rotation.y = ry;
      scene.add(m);
      return m;
    };
    // Cornell-style 4 x 3 x 4 room (planes face inward) with one box.
    const cornell = () => {
      const scene = new THREE.Scene();
      addWall(scene, 4, 4, 0xbbbbbb, V(0, 0, 0), -Math.PI / 2, 0);
      addWall(scene, 4, 4, 0xbbbbbb, V(0, 3, 0), Math.PI / 2, 0);
      addWall(scene, 4, 3, 0xbbbbbb, V(0, 1.5, -2), 0, 0);
      addWall(scene, 4, 3, 0xbbbbbb, V(0, 1.5, 2), 0, Math.PI);
      addWall(scene, 4, 3, 0xcc2222, V(-2, 1.5, 0), 0, Math.PI / 2);
      addWall(scene, 4, 3, 0x22cc22, V(2, 1.5, 0), 0, -Math.PI / 2);
      const box = addBox(scene, V(1, 1.6, 1), V(-0.7, 0.8, -0.6), 0xdddddd, 0.4);
      return { scene, tracer: new GpuSceneBVH().build(scene), box };
    };
    // 4 x 4 rooms (each 6 x 3 x 6, 24 x 24 floor) separated by partitions with doorways.
    const roomGrid = () => {
      const scene = new THREE.Scene();
      addWall(scene, 24, 24, 0xbbbbbb, V(0, 0, 0), -Math.PI / 2, 0);
      addWall(scene, 24, 24, 0xbbbbbb, V(0, 3, 0), Math.PI / 2, 0);
      addWall(scene, 24, 3, 0xbbbbbb, V(0, 1.5, -12), 0, 0);
      addWall(scene, 24, 3, 0xbbbbbb, V(0, 1.5, 12), 0, Math.PI);
      addWall(scene, 24, 3, 0xcc2222, V(-12, 1.5, 0), 0, Math.PI / 2);
      addWall(scene, 24, 3, 0x22cc22, V(12, 1.5, 0), 0, -Math.PI / 2);
      for (const w of [-6, 0, 6]) {
        for (const r of [-12, -6, 0, 6]) {
          // Wall x = w over z in [r, r + 6] with a doorway at z in [r + 3.6, r + 4.8], and wall z = w over x likewise.
          addBox(scene, V(0.1, 3, 3.6), V(w, 1.5, r + 1.8), 0xbbbbbb);
          addBox(scene, V(0.1, 3, 1.2), V(w, 1.5, r + 5.4), 0xbbbbbb);
          addBox(scene, V(3.6, 3, 0.1), V(r + 1.8, 1.5, w), 0xbbbbbb);
          addBox(scene, V(1.2, 3, 0.1), V(r + 5.4, 1.5, w), 0xbbbbbb);
        }
      }
      const colors = [0xdddddd, 0x8888dd, 0xddbb88, 0x88dd99];
      for (let i = 0; i < 16; i++) {
        const cx = -9 + 6 * (i % 4), cz = -9 + 6 * Math.floor(i / 4);
        addBox(scene, V(1, 0.6 + 0.2 * (i % 3), 1.2), V(cx - 0.8 + 0.3 * (i % 2), 0.4, cz - 0.9), colors[i % 4], 0.3 * i);
      }
      return { scene, tracer: new GpuSceneBVH().build(scene) };
    };
    // CPU Monte Carlo reference for the cosine-weighted mean radiance E / pi (what a DDGI texel stores).
    const cpuReference = (tracer, lights, { bounces = 1, rng }) => {
      const idx = tracer.geometry.index.array;
      const P = tracer.geometry.attributes.position.array;
      const A = tracer.albedoAttribute.array;
      const hit = { point: V(0, 0, 0), normal: V(0, 0, 0) };
      const sh = { point: V(0, 0, 0), normal: V(0, 0, 0) };
      const ea = V(0, 0, 0), eb = V(0, 0, 0), ec = V(0, 0, 0), o = V(0, 0, 0), toL = V(0, 0, 0);
      const t = V(0, 0, 0), b = V(0, 0, 0), ro = V(0, 0, 0), rd = V(0, 0, 0), n = V(0, 0, 0);
      const cosineDir = (nn, u1, u2, out) => {
        t.set(Math.abs(nn.x) > 0.9 ? 0 : 1, Math.abs(nn.x) > 0.9 ? 1 : 0, 0).cross(nn).normalize();
        b.crossVectors(nn, t);
        const r = Math.sqrt(u1), ph = 2 * Math.PI * u2;
        return out.copy(nn).multiplyScalar(Math.sqrt(1 - u1)).addScaledVector(t, r * Math.cos(ph)).addScaledVector(b, r * Math.sin(ph)).normalize();
      };
      // Radiance arriving along (origin, dir): `bounces` diffuse bounces with next-event estimation.
      const radiance = (origin, dir, out) => {
        out[0] = out[1] = out[2] = 0;
        let tr = 1, tg = 1, tb = 1;
        ro.copy(origin);
        rd.copy(dir);
        for (let k = 0; k < bounces; k++) {
          if (!tracer.raycastFirst(ro, rd, hit)) return out;
          const f = hit.faceIndex;
          ea.fromArray(P, idx[f * 3] * 3);
          eb.fromArray(P, idx[f * 3 + 1] * 3).sub(ea);
          ec.fromArray(P, idx[f * 3 + 2] * 3).sub(ea);
          if (eb.cross(ec).dot(rd) > 0) return out; // backface -> black (DDGI convention)
          const a = idx[f * 3] * 4;
          tr *= A[a];
          tg *= A[a + 1];
          tb *= A[a + 2];
          n.copy(hit.normal);
          o.copy(hit.point).addScaledVector(n, 1e-3);
          for (const L of lights) {
            toL.copy(L.position).sub(hit.point);
            const d2 = toL.lengthSq();
            toL.normalize();
            const ndl = n.dot(toL);
            if (ndl <= 0) continue;
            const s = tracer.raycastFirst(o, toL, sh);
            if (s && s.distance < L.position.distanceTo(o) - 1e-3) continue;
            const e = (L.intensity * ndl) / d2 / Math.PI;
            out[0] += tr * L.color.r * e;
            out[1] += tg * L.color.g * e;
            out[2] += tb * L.color.b * e;
          }
          ro.copy(o);
          cosineDir(n, rng(), rng(), rd);
        }
        return out;
      };
      const dir = V(0, 0, 0), rgb = [0, 0, 0];
      return (pos, normal, samples) => {
        const s = [0, 0, 0];
        for (let k = 0; k < samples; k++) {
          cosineDir(normal, (k + rng()) / samples, rng(), dir);
          radiance(pos, dir, rgb);
          s[0] += rgb[0];
          s[1] += rgb[1];
          s[2] += rgb[2];
        }
        return [s[0] / samples, s[1] / samples, s[2] / samples];
      };
    };
    window.__gi = { THREE, V, mulberry, renderer, cornell, roomGrid, cpuReference };
  });

  // ---------------------------------------------------------------- 1. DDGI convergence + light change
  const timings = {};
  let tSection = Date.now();
  const ddgi = await page.evaluate(async () => {
    const { THREE, V, mulberry, renderer, cornell, cpuReference } = window.__gi;
    const { DdgiProbeVolume } = await import("/packages/action-3d/DdgiProbeVolume.js");
    const { tracer, box } = cornell();
    const boxBounds = new THREE.Box3().setFromObject(box).expandByScalar(0.05);
    const counts = [6, 4, 6];
    const spacing = V(4 / 6, 3 / 4, 4 / 6);
    const origin = V(-2, 0, -2).addScaledVector(spacing, 0.5);
    const lightA = { position: V(0.6, 2.6, 0.7), color: new THREE.Color(1, 0.95, 0.9), intensity: 6 };
    const lightB = { position: V(-1.2, 1.2, 1.3), color: new THREE.Color(0.3, 0.5, 1), intensity: 5 };
    const mk = (opts) => new DdgiProbeVolume({ tracer, origin, spacing, counts, lights: [lightA], rng: mulberry(3), ...opts });
    // Reference directions = irradiance texel centres (octahedral decode), probes outside the box.
    const probe0 = mk({});
    const probes = [];
    for (let p = 0; p < probe0.probeCount; p += 5) if (!boxBounds.containsPoint(probe0.probePosition(p))) probes.push(p);
    const inner = probe0.irradianceTexels - 2;
    const dirs = [];
    for (let y = 0; y < inner; y++) {
      for (let x = 0; x < inner; x++) {
        let ox = ((x + 0.5) / inner) * 2 - 1, oy = ((y + 0.5) / inner) * 2 - 1;
        const oz = 1 - Math.abs(ox) - Math.abs(oy);
        if (oz < 0) [ox, oy] = [(1 - Math.abs(oy)) * Math.sign(ox), (1 - Math.abs(ox)) * Math.sign(oy)];
        dirs.push(V(ox, oy, oz).normalize());
      }
    }
    probe0.dispose();
    const t0 = performance.now();
    const reference = (lights, bounces, samples) => {
      const est = cpuReference(tracer, lights, { bounces, rng: mulberry(7) });
      return probes.map((p) => dirs.map((d) => est(probe0.probePosition(p), d, samples)));
    };
    const ref1A = reference([lightA], 1, 512);
    const ref1B = reference([lightB], 1, 256);
    const refMB = reference([lightA], 4, 256);
    const refMs = performance.now() - t0;
    const err = (vol, ref) => {
      const buf = vol.readIrradiance(renderer);
      const g = V(0, 0, 0);
      let num = 0, den = 0;
      probes.forEach((p, i) => dirs.forEach((d, j) => {
        vol.irradianceAt(buf, p, d, g);
        const r = ref[i][j];
        num += (g.x - r[0]) ** 2 + (g.y - r[1]) ** 2 + (g.z - r[2]) ** 2;
        den += r[0] ** 2 + r[1] ** 2 + r[2] ** 2;
      }));
      return Math.sqrt(num / den);
    };
    // Single bounce (energyConservation 0 = no probe feedback): exact CPU reference of the GPU tracer.
    const single = mk({ energyConservation: 0 });
    const curve = [];
    let frameMs = 0;
    for (let f = 1; f <= 64; f++) {
      single.update(renderer);
      frameMs += single.stats.ms;
      if ([1, 4, 16, 64].includes(f)) curve.push(err(single, ref1A));
    }
    const wrongLight = err(single, ref1B); // negative control: the metric discriminates the lighting
    // Light change: frames until the error is back below 1.5x the converged error.
    const propagate = (opts) => {
      const vol = mk({ energyConservation: 0, ...opts });
      for (let f = 0; f < 64; f++) vol.update(renderer);
      const converged = err(vol, ref1A);
      vol.lights[0] = lightB;
      const after = [];
      let frames = -1;
      for (let f = 1; f <= 40; f++) {
        vol.update(renderer);
        const e = err(vol, ref1B);
        after.push(e);
        if (frames < 0 && e < 1.5 * converged) frames = f;
      }
      vol.dispose();
      return { converged, after: after.filter((_, i) => i % 4 === 0), frames };
    };
    const withTrigger = propagate({});
    const plainHysteresis = propagate({ changeThreshold: Infinity });
    // Multi bounce: DDGI feeds the previous irradiance field back into ray shading (infinite bounces) and is
    // compared with a 4-bounce CPU path-traced reference.
    const multi = mk({ energyConservation: 1 });
    for (let f = 0; f < 64; f++) multi.update(renderer);
    const multiErr = err(multi, refMB);
    const singleVsMulti = err(single, refMB); // single bounce misses the interreflections the reference has
    const out = {
      probes: probes.length * dirs.length,
      refMs,
      curve,
      wrongLight,
      withTrigger,
      plainHysteresis,
      multiErr,
      singleVsMulti,
      frameMs: frameMs / 64,
      rays: single.stats.rays,
      memory: single.memoryBytes,
    };
    single.dispose();
    multi.dispose();
    return out;
  });
  ctx.assertNoErrors("ddgi");
  timings.ddgi = Date.now() - tSection;
  tSection = Date.now();

  // ---------------------------------------------------------------- 2. Mobile-DDGI budget vs full DDGI
  const mobile = await page.evaluate(async () => {
    const { THREE, V, mulberry, renderer, roomGrid } = window.__gi;
    const { DdgiProbeVolume, DDGI_GLSL } = await import("/packages/action-3d/DdgiProbeVolume.js");
    const { scene, tracer } = roomGrid();
    const W = 64, H = 48;
    const cam = (pos, target) => {
      const c = new THREE.PerspectiveCamera(55, W / H, 0.05, 30);
      c.position.copy(pos);
      c.lookAt(target);
      c.updateMatrixWorld();
      return c;
    };
    // Room A is x in [-6, 0], z < 0; room B is x in [0, 6], z < 0.
    const camA = cam(V(-0.7, 1.6, -0.7), V(-5, 0.8, -4.6));
    const camB = cam(V(0.7, 1.6, -0.7), V(5, 0.8, -4.6));
    const light = (x, y, z, r, g, b, intensity) => ({ position: V(x, y, z), color: new THREE.Color(r, g, b), intensity });
    const otherRooms = [light(-9, 2.5, 9, 1, 0.8, 0.6, 8), light(9, 2.5, 3, 0.6, 0.8, 1, 8)];
    // Lighting states with rapid radiometric changes (lights jump and change colour); state 2 is seen from room B.
    const states = [
      { camera: camA, lights: [light(-3, 2.6, -2.5, 1, 0.9, 0.8, 10), light(3, 2.6, -3, 1, 1, 1, 8)] },
      { camera: camA, lights: [light(-4.6, 1.4, -4.4, 0.25, 0.45, 1, 9), light(3, 2.6, -3, 1, 1, 1, 8)] },
      { camera: camB, lights: [light(-1.6, 2.4, -1.8, 1, 0.55, 0.2, 12), light(2.0, 2.2, -4.5, 0.3, 1, 0.4, 9)] },
    ];
    const counts = [16, 2, 16];
    const spacing = V(1.5, 1.5, 1.5);
    const origin = V(-12, 0, -12).addScaledVector(spacing, 0.5);
    const mk = (budget, policy) => new DdgiProbeVolume({ tracer, origin, spacing, counts, lights: [], budget, policy, raysPerProbe: 32, rng: mulberry(11) });
    const setLights = (vol, s) => {
      vol.lights.length = 0;
      vol.lights.push(...states[s].lights, ...otherRooms);
    };
    // Shaded irradiance image (ddgiSampleIrradiance at rasterized surfaces) for on-screen error.
    const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType });
    const buf = new Float32Array(W * H * 4);
    const image = (vol, camera) => {
      const mat = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        uniforms: { ...vol.uniforms },
        vertexShader: "out vec3 vW; out vec3 vN; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = mat3(modelMatrix) * normal; gl_Position = projectionMatrix * viewMatrix * w; }",
        fragmentShader: `precision highp float;\n${DDGI_GLSL}\nin vec3 vW; in vec3 vN; layout(location = 0) out vec4 o;
          void main() { vec3 n = normalize(vN); vec3 v = normalize(cameraPosition - vW); if (dot(n, v) < 0.0) n = -n; o = vec4(ddgiSampleIrradiance(vW, n, v), 1.0); }`,
      });
      scene.overrideMaterial = mat;
      renderer.setRenderTarget(rt);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      scene.overrideMaterial = null;
      mat.dispose();
      renderer.readRenderTargetPixels(rt, 0, 0, W, H, buf);
      return buf.slice();
    };
    const relErr = (a, b) => {
      let n = 0, d = 0;
      for (let i = 0; i < a.length; i += 4) {
        for (let c = 0; c < 3; c++) {
          n += (a[i + c] - b[i + c]) ** 2;
          d += b[i + c] ** 2;
        }
      }
      return Math.sqrt(n / d);
    };
    // Ground truth per measured lighting state: a fully updated volume restarted from empty probes and converged for
    // 32 frames (Mobile-DDGI Fig. 2b uses the fully updated volume as ground truth).
    const refVol = mk(0, "importance");
    const truth = states.map((st, i) => {
      if (i === 0) return null;
      setLights(refVol, i);
      refVol.reset();
      for (let f = 0; f < 32; f++) refVol.update(renderer);
      return image(refVol, st.camera);
    });
    refVol.dispose();
    // Equal starting state: one fully updated volume converges state 0 past the hysteresis horizon (36 > 1 / (1 - 0.97)
    // updates), then every compared volume is warm-started from it, so all probes share the same data and blend
    // counts. Afterwards all volumes run the same sequence in lockstep.
    const BUDGET = 64; // 12.5% of 512 probes (Mobile-DDGI: 200 of 2048 = 9.8% per cascade)
    const vols = {
      full: mk(0, "importance"),
      mobile: mk(BUDGET, "importance"),
      roundRobin: mk(BUDGET, "roundRobin"),
      mobile6: mk(BUDGET / 2, "importance"), // budget sweep: 6.25 / 12.5 / 25 / 50 %
      mobile25: mk(BUDGET * 2, "importance"),
      mobile50: mk(BUDGET * 4, "importance"),
    };
    const names = Object.keys(vols);
    setLights(vols.full, 0);
    for (let f = 0; f < 36; f++) vols.full.update(renderer, states[0].camera);
    for (const n of names) if (n !== "full") vols[n].copyFrom(vols.full, renderer);
    // State 1: light change in room A, 24 frames (transient = frames 1-12, steady = frames 18-24).
    // State 2: camera turns to room B while room B's light changes, 12 frames (transient).
    const err = Object.fromEntries(names.map((n) => [n, { transA: [], steadyA: [], transB: [] }]));
    const cost = Object.fromEntries(names.map((n) => [n, { rays: 0, ms: 0, frames: 0 }]));
    let movedPrioritized = 0, prioritized = 0, referencedB = 0;
    for (const [s, frames] of [[1, 24], [2, 12]]) {
      for (const n of names) setLights(vols[n], s);
      for (let f = 0; f < frames; f++) {
        for (const n of names) {
          vols[n].update(renderer, states[s].camera);
          cost[n].rays += vols[n].stats.rays;
          cost[n].ms += vols[n].stats.ms;
          cost[n].frames++;
        }
        if (s === 2 && f === 0) {
          // Camera turned to room B: prioritised slots must follow (they come right after the freshman slots).
          const vol = vols.mobile;
          referencedB = vol.stats.referenced;
          prioritized = vol.stats.prioritized;
          for (let i = vol.stats.freshman; i < vol.stats.freshman + prioritized; i++) {
            const p = vol.probePosition(vol.slots[i]);
            if (p.x > -0.1 && p.x < 6 && p.z < 0) movedPrioritized++;
          }
        }
        const key = s === 2 ? "transB" : f < 12 ? "transA" : f >= 17 ? "steadyA" : null;
        if (key && f % 2 === 1) for (const n of names) err[n][key].push(relErr(image(vols[n], states[s].camera), truth[s]));
      }
    }
    const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const out = { probes: vols.full.probeCount, budget: BUDGET, movedPrioritized, prioritized, referencedB };
    for (const n of names) {
      const e = err[n];
      out[n] = {
        curves: e,
        transA: mean(e.transA),
        steadyA: mean(e.steadyA),
        transB: mean(e.transB),
        raysPerFrame: cost[n].rays / cost[n].frames,
        ms: cost[n].ms / cost[n].frames,
      };
      vols[n].dispose();
    }
    rt.dispose();
    return out;
  });
  ctx.assertNoErrors("mobile-ddgi");
  timings.mobile = Date.now() - tSection;
  tSection = Date.now();

  // ---------------------------------------------------------------- 3. MobileRC radiance cache
  const mobileRC = await page.evaluate(async () => {
    const { THREE, V, mulberry, renderer, cornell, cpuReference } = window.__gi;
    const { RadianceCacheSH } = await import("/packages/action-3d/RadianceCacheSH.js");
    const { tracer } = cornell();
    const W = 64, H = 48;
    const camera = new THREE.PerspectiveCamera(60, W / H, 0.05, 20);
    camera.position.set(0.3, 1.5, 1.9);
    camera.lookAt(-0.2, 1.1, -2);
    camera.updateMatrixWorld();
    const light = { position: V(0.5, 2.6, 0.2), color: new THREE.Color(1, 0.95, 0.9), intensity: 6 };
    const make = (opts = {}) => {
      const rc = new RadianceCacheSH({ tracer, lights: [light], resolution: 16, trainingPaths: [12, 8], rng: mulberry(5), ...opts });
      rc.setSize(W, H);
      return rc;
    };
    const rc = make();
    const buf = new Float32Array(W * H * 4);
    const read = (cache) => {
      renderer.readRenderTargetPixels(cache.outputTarget, 0, 0, W, H, buf);
      return buf.slice();
    };
    const sync = (cache) => renderer.readRenderTargetPixels(cache.outputTarget, 0, 0, 1, 1, new Float32Array(4));
    // Reference: 128 spp, 8-vertex paths without cache.
    rc.maxBounces = 8;
    let t0 = performance.now();
    for (let i = 0; i < 128; i++) rc.render(renderer, camera, { useCache: false });
    const ref = read(rc);
    const refMs = performance.now() - t0;
    rc.maxBounces = 6;
    // GPU path tracer vs CPU Monte Carlo on interior pixels (pixel centre vs jittered pixel: smooth walls only).
    const est = cpuReference(tracer, [light], { bounces: 7, rng: mulberry(9) });
    const hit = { point: V(0, 0, 0), normal: V(0, 0, 0) };
    const P = tracer.geometry.attributes.position.array, idx = tracer.geometry.index.array, A = tracer.albedoAttribute.array;
    let cpuSum = 0, gpuSum = 0;
    for (const [fx, fy] of [[0.2, 0.55], [0.73, 0.7], [0.5, 0.83], [0.31, 0.17], [0.83, 0.28], [0.62, 0.42]]) {
      const px = Math.floor(fx * W), py = Math.floor(fy * H);
      const dir = V(((px + 0.5) / W) * 2 - 1, ((py + 0.5) / H) * 2 - 1, 0.5).unproject(camera).sub(camera.position).normalize();
      if (!tracer.raycastFirst(camera.position, dir, hit)) continue;
      const a = idx[hit.faceIndex * 3] * 4;
      const toL = light.position.clone().sub(hit.point);
      const d2 = toL.lengthSq();
      toL.normalize();
      const o = hit.point.clone().addScaledVector(hit.normal, 1e-3);
      const sh = tracer.raycastFirst(o, toL, { point: V(0, 0, 0), normal: V(0, 0, 0) });
      const vis = !sh || sh.distance > light.position.distanceTo(o) - 1e-3;
      const e = vis ? (Math.max(0, hit.normal.dot(toL)) * light.intensity) / d2 / Math.PI : 0;
      const ind = est(hit.point.clone().addScaledVector(hit.normal, 1e-3), hit.normal, 1024);
      const i = (py * W + px) * 4;
      for (let c = 0; c < 3; c++) {
        cpuSum += A[a + c] * ([light.color.r, light.color.g, light.color.b][c] * e + ind[c]);
        gpuSum += ref[i + c];
      }
    }
    const mrse = (img) => {
      let s = 0;
      for (let i = 0; i < img.length; i += 4) for (let c = 0; c < 3; c++) s += (img[i + c] - ref[i + c]) ** 2 / (ref[i + c] ** 2 + 0.01);
      return s / (W * H * 3);
    };
    // Cache visualised at the primary hit (paper Fig. 5): converges toward the reference during online training.
    const cacheView = (cache) => {
      cache.cacheBounce = 0;
      cache.render(renderer, camera, { useCache: true, accumulate: false });
      cache.cacheBounce = 1;
      return mrse(read(cache));
    };
    const ablation = make({ diffuseEma: false }); // "full learning": all SH terms by RMSProp (paper Fig. 7)
    const steps = [1, 8, 32, 96, 160];
    const curve = [], ablationCurve = [], loss = [];
    t0 = performance.now();
    for (let i = 1; i <= 160; i++) {
      rc.train(renderer, camera);
      ablation.train(renderer, camera);
      if (steps.includes(i)) {
        curve.push(cacheView(rc));
        ablationCurve.push(cacheView(ablation));
        loss.push(rc.readTrainingError(renderer).relativeMse);
      }
    }
    const trainLoopMs = performance.now() - t0;
    // Equal samples: 1 spp per frame, single frames and 16-frame accumulation (the cache keeps training online).
    const quality = (cache, useCache, frames, train = useCache) => {
      for (let k = 0; k < frames; k++) {
        if (train) cache.train(renderer, camera);
        cache.render(renderer, camera, { useCache, accumulate: k > 0 });
      }
      return mrse(read(cache));
    };
    const oneSpp = (cache, useCache) => {
      let s = 0;
      for (let k = 0; k < 6; k++) {
        cache.render(renderer, camera, { useCache, accumulate: false });
        s += mrse(read(cache));
      }
      return s / 6;
    };
    const untrained = make();
    const res = {
      pt1: oneSpp(rc, false),
      rc1: oneSpp(rc, true),
      untrained16: quality(untrained, true, 16, false), // negative control: cache never trained (bias floor)
      pt16: quality(rc, false, 16),
      rc16: quality(rc, true, 16),
    };
    // GPU timing: blocks of 8 frames closed by one read-back (sync); best of 3 blocks to reject load spikes.
    const timeIt = (fn) => {
      fn();
      sync(rc);
      let best = Infinity;
      for (let b = 0; b < 3; b++) {
        const t = performance.now();
        for (let k = 0; k < 8; k++) fn();
        sync(rc);
        best = Math.min(best, (performance.now() - t) / 8);
      }
      return best;
    };
    const ptMs = timeIt(() => rc.render(renderer, camera, { useCache: false, accumulate: false }));
    const cachedMs = timeIt(() => {
      rc.train(renderer, camera);
      rc.render(renderer, camera, { useCache: true, accumulate: false });
    });
    const renderMs = timeIt(() => rc.render(renderer, camera, { useCache: true, accumulate: false }));
    const trainMs = timeIt(() => rc.train(renderer, camera));
    // Equal time: path tracing gets as many 1-spp frames as fit into 16 cached frames (training + render).
    const ptFrames = Math.max(1, Math.round((16 * cachedMs) / ptMs));
    res.ptEqualTime = quality(rc, false, ptFrames);
    const out = {
      refMs, cpuSum, gpuSum, curve, ablationCurve, loss, res, ptMs, cachedMs, renderMs, trainMs, ptFrames, trainLoopMs,
      memory: rc.memoryBytes, vertices: rc.vertexCount, samples: rc.sampleCount,
    };
    for (const c of [rc, ablation, untrained]) c.dispose();
    return out;
  });
  ctx.assertNoErrors("mobile-rc");
  timings.mobileRC = Date.now() - tSection;
  return { ddgi, mobile, mobileRC, timings };
});

const f3 = (x) => (typeof x === "number" ? x.toFixed(3) : x);
const { ddgi, mobile, mobileRC: rcr } = result;
console.log(JSON.stringify(result, (k, v) => (typeof v === "number" ? +v.toFixed(4) : v)));

// 1. DDGI convergence toward the Monte Carlo reference.
const [e1, e4, e16, e64] = ddgi.curve;
assert.ok(e64 < 0.1, `DDGI single-bounce probe error after 64 frames ${f3(e64)} >= 0.1`);
assert.ok(e64 < 0.5 * e1, `DDGI must converge (hysteresis averaging): ${f3(e1)} -> ${f3(e64)}`);
assert.ok(ddgi.wrongLight > 5 * e64, `negative control: error against the other light's reference ${f3(ddgi.wrongLight)} must be >> ${f3(e64)}`);
assert.ok(ddgi.multiErr < 0.15, `DDGI multi-bounce probe error vs 4-bounce path-traced reference ${f3(ddgi.multiErr)} >= 0.15`);
assert.ok(ddgi.singleVsMulti > 2 * ddgi.multiErr, `single bounce must miss interreflections (${f3(ddgi.singleVsMulti)} vs ${f3(ddgi.multiErr)})`);
console.log(
  `PASS DDGI convergence: ${ddgi.probes} probe texels vs CPU MC reference, rel. RMSE ${f3(e1)} (1 frame) -> ${f3(e4)} -> ${f3(e16)} -> ${f3(e64)} (64 frames); ` +
    `multi-bounce ${f3(ddgi.multiErr)} vs 4-bounce path tracing (single-bounce field: ${f3(ddgi.singleVsMulti)}); wrong-light control ${f3(ddgi.wrongLight)}; ` +
    `${ddgi.rays} rays/frame, ${f3(ddgi.frameMs)} ms/frame (CPU submit), ${(ddgi.memory / 1024) | 0} KiB`,
);

// Light change propagation.
const N = 4;
assert.ok(ddgi.withTrigger.frames > 0 && ddgi.withTrigger.frames <= N, `light change must propagate within ${N} frames (took ${ddgi.withTrigger.frames})`);
assert.ok(ddgi.plainHysteresis.frames < 0 || ddgi.plainHysteresis.frames > 8 * N, `negative control: plain hysteresis should lag (${ddgi.plainHysteresis.frames})`);
console.log(
  `PASS DDGI light change: back within 1.5x converged error (${f3(ddgi.withTrigger.converged)}) after ${ddgi.withTrigger.frames} frame(s) ` +
    `(errors ${ddgi.withTrigger.after.map(f3).join(" ")}); plain 0.97 hysteresis: ${ddgi.plainHysteresis.frames < 0 ? ">40" : ddgi.plainHysteresis.frames} frames ` +
    `(errors ${ddgi.plainHysteresis.after.map(f3).join(" ")})`,
);

// 2. Mobile-DDGI: all volumes start from the same converged state (same probe data and blend counts), then see a
// rapid light change (room A) and a camera turn plus light change (room B). Error = on-screen irradiance vs the
// converged truth of each state (paper Fig. 2b compares against the fully updated volume).
const m = mobile.mobile, fu = mobile.full, rr = mobile.roundRobin;
const sweep = [["6.25%", mobile.mobile6], ["12.5%", m], ["25%", mobile.mobile25], ["50%", mobile.mobile50], ["100% (full)", fu]];
const rayRatio = fu.raysPerFrame / m.raysPerFrame;
const psnr = (e) => (-20 * Math.log10(e)).toFixed(1);
const metrics = ["transA", "steadyA", "transB"];
assert.ok(rayRatio >= 8, `Mobile-DDGI must trace far fewer rays (${m.raysPerFrame} vs ${fu.raysPerFrame})`);
// Sanity (equal state): a subset of the probe updates cannot beat updating every probe.
for (const k of metrics) assert.ok(fu[k] <= m[k] && fu[k] <= mobile.mobile6[k], `equal-state sanity: full DDGI ${k} ${f3(fu[k])} must not lose to the budgeted volumes (${f3(m[k])}, ${f3(mobile.mobile6[k])})`);
// The paper's claim: at a fixed ray budget, importance-ranked selection beats round-robin on on-screen error.
for (const k of metrics) assert.ok(m[k] < rr[k], `importance vs round-robin at equal rays, ${k}: ${f3(m[k])} vs ${f3(rr[k])}`);
// ...and the error approaches full DDGI as the budget grows.
const gap = (v) => v.transA + v.transB - fu.transA - fu.transB;
for (let i = 1; i < sweep.length; i++) assert.ok(gap(sweep[i][1]) <= gap(sweep[i - 1][1]) + 0.01, `error must shrink toward full DDGI as the budget grows (${sweep.map(([b, v]) => `${b} ${f3(gap(v))}`).join(", ")})`);
assert.ok(gap(mobile.mobile50) < 0.5 * gap(m), `50% budget must close most of the 12.5% gap (${f3(gap(mobile.mobile50))} vs ${f3(gap(m))})`);
assert.ok(mobile.movedPrioritized >= 0.7 * mobile.prioritized, `after the camera turns, prioritised probes must move to the new room (${mobile.movedPrioritized}/${mobile.prioritized})`);
console.log(
  `PASS Mobile-DDGI: ${m.raysPerFrame} vs ${fu.raysPerFrame} rays/frame (${rayRatio.toFixed(1)}x fewer, budget ${mobile.budget}/${mobile.probes} probes), equal start state; ` +
    `on-screen rel. error vs converged truth — light change transient ${f3(m.transA)} (${psnr(m.transA)} dB) vs full ${f3(fu.transA)} (${psnr(fu.transA)} dB) vs round-robin ${f3(rr.transA)} (${psnr(rr.transA)} dB); ` +
    `steady ${f3(m.steadyA)} vs full ${f3(fu.steadyA)} vs round-robin ${f3(rr.steadyA)}; ` +
    `camera turn + light change: ${mobile.movedPrioritized}/${mobile.prioritized} prioritised probes moved to the new room (${mobile.referencedB} referenced), ` +
    `transient ${f3(m.transB)} vs full ${f3(fu.transB)} vs round-robin ${f3(rr.transB)}; full DDGI is better than Mobile-DDGI in every window; ` +
    `update ${f3(m.ms)} ms (incl. CPU reference rays + sort) vs full ${f3(fu.ms)} ms (CPU submit)`,
);
console.log(
  `INFO Mobile-DDGI budget curve (rays/frame: transient A / steady A / transient B): ` +
    sweep.map(([b, v]) => `${b} ${v.raysPerFrame}: ${f3(v.transA)}/${f3(v.steadyA)}/${f3(v.transB)}`).join("; ") +
    `; round-robin 12.5% ${rr.raysPerFrame}: ${f3(rr.transA)}/${f3(rr.steadyA)}/${f3(rr.transB)}; per-frame curves ` +
    JSON.stringify({ full: fu.curves, mobile: m.curves, roundRobin: rr.curves }, (k, v) => (typeof v === "number" ? +v.toFixed(3) : v)),
);

// 3. MobileRC.
const r3 = rcr.res;
const gpuCpu = Math.abs(rcr.gpuSum - rcr.cpuSum) / rcr.cpuSum;
assert.ok(gpuCpu < 0.08, `GPU path tracer vs CPU Monte Carlo on probe pixels differ by ${(gpuCpu * 100).toFixed(1)}%`);
const [c1, , , , cLast] = rcr.curve;
assert.ok(cLast < 0.35 * c1 && rcr.curve[3] < 0.35 * c1, `training must converge: cache-at-primary-hit MRSE ${rcr.curve.map(f3).join(" -> ")}`);
assert.ok(Math.abs(cLast - rcr.curve[3]) < 0.5 * rcr.curve[3], `training must plateau: ${rcr.curve.map(f3).join(" -> ")}`);
assert.ok(c1 < 0.8 * rcr.ablationCurve[0] && cLast <= 1.1 * rcr.ablationCurve[4], `Diffuse-EMA must start faster and end no worse than full SH learning (${rcr.curve.map(f3).join(" ")} vs ${rcr.ablationCurve.map(f3).join(" ")})`);
assert.ok(r3.rc1 < r3.pt1, `equal samples (1 spp): cache ${f3(r3.rc1)} must beat path tracing ${f3(r3.pt1)}`);
assert.ok(r3.rc16 < r3.pt16, `equal samples (16 spp): cache ${f3(r3.rc16)} must beat path tracing ${f3(r3.pt16)}`);
assert.ok(r3.rc16 < r3.ptEqualTime, `equal time: cache ${f3(r3.rc16)} must beat path tracing with ${rcr.ptFrames} spp ${f3(r3.ptEqualTime)}`);
assert.ok(r3.untrained16 > 4 * r3.rc16, `negative control: an untrained cache must be far worse (${f3(r3.untrained16)} vs ${f3(r3.rc16)} at 16 spp)`);
console.log(
  `PASS MobileRC: GPU reference vs CPU MC ${(gpuCpu * 100).toFixed(1)}%; cache-at-primary-hit MRSE during training ${rcr.curve.map(f3).join(" -> ")} ` +
    `(steps 1/8/32/96/160; full-SH-learning ablation ${rcr.ablationCurve.map(f3).join(" -> ")}; sample rel. MSE ${rcr.loss.map(f3).join(" -> ")}); ` +
    `MRSE 1 spp: cache ${f3(r3.rc1)} vs path tracing ${f3(r3.pt1)} ; 16 spp: ${f3(r3.rc16)} vs ${f3(r3.pt16)} (untrained cache ${f3(r3.untrained16)}); ` +
    `equal time (${f3(rcr.cachedMs)} ms/frame cached [${f3(rcr.renderMs)} render, ${f3(rcr.trainMs)} train] vs ${f3(rcr.ptMs)} ms path tracing, SwiftShader): ` +
    `cache 16 frames ${f3(r3.rc16)} vs path tracing ${rcr.ptFrames} frames ${f3(r3.ptEqualTime)}; ` +
    `memory ${(rcr.memory.cache / 1024) | 0} KiB cache (${rcr.vertices} vertices x 9 SH x RGB + RMSProp, ping-pong) + ${(rcr.memory.training / 1024) | 0} KiB training (${rcr.samples} samples/step)`,
);
console.log(`INFO section wall time (SwiftShader): DDGI ${result.timings.ddgi} ms, Mobile-DDGI ${result.timings.mobile} ms, MobileRC ${result.timings.mobileRC} ms`);
