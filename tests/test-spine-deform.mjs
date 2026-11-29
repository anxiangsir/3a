// SpineDeform: fixed-spacing head trail, arc-length spine with rotation-minimizing frames, CPU bend mirror,
// and the onBeforeCompile vertex patch (colour, depth and distance passes) checked against the CPU mirror on GPU.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import * as THREE from "three";

import { SpineCurve, SpineTrail, SpineTexture, deformPointCpu } from "../packages/action-3d/SpineDeform.js";
import { createSeededRng } from "../packages/action-3d/InstancedScatter.js";
import { withHarnessPage, HARNESS_UNSUPPORTED_REASON } from "./papers/browser.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const v3 = (A, i, o) => o.set(A[i * 3], A[i * 3 + 1], A[i * 3 + 2]);

// Seeded wandering head: variable dt (frame-time jitter), steering, climbs/dives, occasional teleports.
function wander(seed, frames, onStep) {
  const rng = createSeededRng(seed);
  const head = new THREE.Vector3(0, 2, 0);
  let yaw = 0, pitch = 0;
  for (let f = 0; f < frames; f++) {
    const dt = 1 / 240 + rng() * (1 / 20);
    yaw += (rng() - 0.5) * 6 * dt;
    pitch = Math.max(-1.2, Math.min(1.2, pitch + (rng() - 0.5) * 4 * dt));
    const v = 2 + 6 * rng();
    head.x += Math.cos(pitch) * Math.sin(yaw) * v * dt;
    head.y += Math.sin(pitch) * v * dt;
    head.z += Math.cos(pitch) * Math.cos(yaw) * v * dt;
    if (rng() < 0.002) head.x += 40 * (rng() - 0.5);
    onStep(head, f);
  }
}

// ------------------------------------------------------------------------------------------ 1. trail spacing
{
  const spacing = 0.2;
  const trail = new SpineTrail({ spacing, count: 48, segment: 0.25 });
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  let maxErr = 0, maxRem = 0, checks = 0;
  wander(7, 3000, (head) => {
    trail.advance(head);
    for (let k = 0; k + 1 < trail.size; k++) {
      maxErr = Math.max(maxErr, Math.abs(trail.point(k, a).distanceTo(trail.point(k + 1, b)) - spacing));
      checks++;
    }
    maxRem = Math.max(maxRem, trail.remainder);
    assert.ok(Math.abs(trail.point(0, a).distanceTo(head) - trail.remainder) < 1e-9, "remainder = |head - newest|");
  });
  assert.equal(trail.size, trail.capacity, "ring fills up");
  assert.ok(maxErr < 1e-3, `trail spacing error ${maxErr}`);
  assert.ok(maxRem < spacing, `remainder ${maxRem} must stay below spacing`);

  // A teleport far longer than the ring rewrites it with a straight, evenly spaced trail ending at the head.
  const far = new THREE.Vector3(1e4, 3, -2e3);
  trail.advance(far);
  let tpErr = 0;
  for (let k = 0; k + 1 < trail.size; k++) tpErr = Math.max(tpErr, Math.abs(trail.point(k, a).distanceTo(trail.point(k + 1, b)) - spacing));
  assert.ok(tpErr < 1e-3 && trail.remainder < spacing, `teleport spacing ${tpErr}, remainder ${trail.remainder}`);

  // Straight motion: the resampled spine is evenly spaced at `segment` and frames are the straight-line frame.
  const st = new SpineTrail({ spacing: 0.1, count: 40, segment: 0.3 });
  const h = new THREE.Vector3(1, 0, 0);
  st.reset(h, { x: 0, y: 0, z: 1 });
  for (let i = 0; i < 200; i++) { h.z += 0.037; st.advance(h); }
  const sp = st.resample();
  let segErr = 0;
  for (let i = 0; i + 1 < sp.count; i++) segErr = Math.max(segErr, Math.abs(v3(sp.positions, i, a).distanceTo(v3(sp.positions, i + 1, b)) - 0.3));
  assert.ok(segErr < 1e-6, `straight spine segment error ${segErr}`);
  assert.ok(Math.abs(sp.positions[0] - 1) < 1e-9 && Math.abs(sp.positions[2] - h.z) < 1e-5, "spine[0] is the head");
  assert.ok(Math.abs(sp.tangents[2] - 1) < 1e-6 && Math.abs(sp.normals[1] - 1) < 1e-6 && Math.abs(sp.binormals[0] - 1) < 1e-6, "straight +Z spine has frame (B,N,T) = (X,Y,Z)");
  console.log(`PASS trail spacing: max |d - spacing| = ${maxErr.toExponential(2)} over ${checks} pairs, teleport ${tpErr.toExponential(2)}, straight resample ${segErr.toExponential(2)}`);
}

// ------------------------------------------------------------------------------------------ 2. determinism + frame-rate independence
{
  const run = () => {
    const t = new SpineTrail({ spacing: 0.15, count: 64, segment: 0.2 });
    wander(99, 2500, (head) => t.update(head));
    return t.spine;
  };
  const A = run(), B = run();
  for (const k of ["positions", "tangents", "normals"]) {
    assert.equal(Buffer.compare(Buffer.from(A[k].buffer), Buffer.from(B[k].buffer)), 0, `${k} must be bit-identical across runs`);
  }

  // The same smooth head path stepped at 30 Hz and 240 Hz lays (nearly) the same spine.
  const path = (t, o) => o.set(5 * Math.sin(0.6 * t), 1 + 0.5 * Math.sin(0.9 * t), 5 * Math.sin(1.2 * t) * 0.5 + 2 * t);
  const sim = (hz) => {
    const t = new SpineTrail({ spacing: 0.05, count: 81, segment: 0.1 });
    const h = new THREE.Vector3();
    t.reset(path(0, h), { x: 0, y: 0, z: 1 });
    const n = Math.round(6 * hz);
    for (let i = 1; i <= n; i++) t.advance(path(i / hz, h));
    return t.resample();
  };
  const s30 = sim(30), s240 = sim(240);
  let dMax = 0;
  for (let i = 0; i < s30.positions.length; i++) dMax = Math.max(dMax, Math.abs(s30.positions[i] - s240.positions[i]));
  assert.ok(dMax < 5e-3, `30 Hz vs 240 Hz spine differs by ${dMax}`);
  console.log(`PASS determinism (bit-identical) and frame-rate independence (30 vs 240 Hz max diff ${dMax.toExponential(2)})`);
}

// ------------------------------------------------------------------------------------------ 3. RMF on a helix
{
  const ra = 2, rc = 0.5, w = Math.hypot(ra, rc), tau = rc / (ra * ra + rc * rc);
  const spine = new SpineCurve({ count: 201, spacing: 0.05 });
  const dense = new Float64Array(8001 * 3);
  for (let j = 0; j <= 8000; j++) {
    const phi = (j * 0.0015) / w; // arc 0.0015 per polyline step
    dense[j * 3] = ra * Math.cos(phi); dense[j * 3 + 1] = rc * phi; dense[j * 3 + 2] = ra * Math.sin(phi);
  }
  spine.setFromPolyline(dense);
  const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), Nf = new THREE.Vector3(), Bf = new THREE.Vector3(), Np = new THREE.Vector3();
  let orth = 0, minDot = 1, twistErr = 0, slopeSign = 0;
  let theta0 = 0;
  for (let i = 0; i < spine.count; i++) {
    v3(spine.tangents, i, T); v3(spine.normals, i, N); v3(spine.binormals, i, B);
    orth = Math.max(orth, Math.abs(T.length() - 1), Math.abs(N.length() - 1), Math.abs(B.length() - 1), Math.abs(T.dot(N)), Math.abs(T.dot(B)), Math.abs(N.dot(B)));
    orth = Math.max(orth, B.clone().sub(Np.crossVectors(N, T)).length());
    if (i) minDot = Math.min(minDot, N.dot(v3(spine.normals, i - 1, Np)));
    // Signed roll of the RMF normal inside the analytic Frenet frame; an RMF rotates against Frenet at rate tau.
    const s = i * spine.spacing, phi = s / w;
    Nf.set(-Math.cos(phi), 0, -Math.sin(phi));
    Bf.crossVectors(T, Nf);
    const theta = Math.atan2(N.dot(Bf), N.dot(Nf));
    if (i === 0) { theta0 = theta; continue; }
    let d = theta - theta0;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    if (i === spine.count - 1) slopeSign = Math.sign(d);
    twistErr = Math.max(twistErr, Math.abs(Math.abs(d) - tau * s));
  }
  assert.ok(orth < 1e-5, `helix frames must be orthonormal and right-handed (err ${orth})`);
  assert.ok(minDot > Math.cos(0.05), `consecutive normals must not flip (min dot ${minDot})`);
  assert.ok(slopeSign !== 0 && twistErr < 2e-3, `RMF roll vs Frenet must be tau*s (max err ${twistErr} rad, tau*L=${(tau * spine.length).toFixed(3)})`);

  // Same helix laid by a head moving along it: frames stay orthonormal, continuous and close to the polyline spine.
  const trail = new SpineTrail({ spacing: 0.02, count: 201, segment: 0.05 });
  const h = new THREE.Vector3(ra, 0, 0);
  trail.reset(h, { x: 0, y: rc / w, z: ra / w });
  let phi = 0, frameJump = 1;
  const prevN0 = new THREE.Vector3(0, 1, 0);
  for (let f = 0; f < 900; f++) {
    phi += 0.03 / w;
    h.set(ra * Math.cos(phi), rc * phi, ra * Math.sin(phi));
    const sp = trail.update(h);
    for (let i = 1; i < sp.count; i++) frameJump = Math.min(frameJump, v3(sp.normals, i, N).dot(v3(sp.normals, i - 1, Np)));
    if (f) frameJump = Math.min(frameJump, v3(sp.normals, 0, N).dot(prevN0));
    v3(sp.normals, 0, prevN0);
  }
  assert.ok(frameJump > 0.99, `trail-driven helix frames must be continuous in space and time (min dot ${frameJump})`);
  console.log(`PASS helix RMF: orthonormal ${orth.toExponential(2)}, min normal dot ${minDot.toFixed(6)}, roll-vs-Frenet err ${twistErr.toExponential(2)} rad (tau=${tau.toFixed(4)}), trail min dot ${frameJump.toFixed(5)}`);
}

// ------------------------------------------------------------------------------------------ 4. vertical dive: no NaN, no flip
{
  for (const frameMode of ["up", "transport"]) {
    const t = new SpineTrail({ spacing: 0.1, count: 32, segment: 0.1, frameMode });
    const h = new THREE.Vector3(0, 0, 0);
    t.reset(h, { x: 0, y: 0, z: 1 });
    const n0 = new THREE.Vector3(), prev = new THREE.Vector3(0, 1, 0);
    let minDot = 1;
    for (let f = 0; f < 200; f++) {
      if (f < 60) h.z += 0.05; else h.y -= 0.05; // level flight, then straight down
      const sp = t.update(h);
      for (let i = 0; i < sp.normals.length; i++) assert.ok(Number.isFinite(sp.normals[i]), `${frameMode}: finite normals`);
      v3(sp.normals, 0, n0);
      minDot = Math.min(minDot, n0.dot(prev));
      prev.copy(n0);
    }
    assert.ok(minDot > 0.5, `${frameMode}: head normal must not flip when the tangent hits the up axis (min dot ${minDot})`);
  }
  console.log("PASS vertical dive: frames finite and flip-free in both frame modes");
}

// ------------------------------------------------------------------------------------------ 5. circle bend vs analytic
const R = 4, Y0 = 1, HEAD_PHI = 5;
// Dense CCW circle polyline, index 0 = head at angle HEAD_PHI, running back toward smaller angles.
function circlePolyline() {
  const n = 12001, pts = new Float64Array(n * 3);
  for (let j = 0; j < n; j++) {
    const phi = HEAD_PHI - (j * 0.001) / R;
    pts[j * 3] = R * Math.cos(phi); pts[j * 3 + 1] = Y0; pts[j * 3 + 2] = R * Math.sin(phi);
  }
  return pts;
}
{
  const spine = new SpineCurve({ count: 161, spacing: 0.05 }).setFromPolyline(circlePolyline());
  const L = spine.length, offset = 4;
  const opts = { axis: "z", offset };
  const rng = createSeededRng(5);
  const local = new THREE.Vector3(), out = new THREE.Vector3(), exp = new THREE.Vector3(), nrm = new THREE.Vector3(), outN = new THREE.Vector3(), expN = new THREE.Vector3();
  let err = 0, nErr = 0;
  for (let k = 0; k < 2000; k++) {
    const x = (rng() - 0.5) * 0.8, y = (rng() - 0.5) * 0.8, z = offset - (-0.6 + rng() * (L + 1.2));
    local.set(x, y, z);
    const alpha = rng() * Math.PI * 2;
    nrm.set(Math.cos(alpha), Math.sin(alpha), rng() - 0.5).normalize();
    deformPointCpu(spine, local, out, opts, nrm, outN);
    // Analytic: CCW circle, T = (-sin, 0, cos), N = +Y, B = N x T = outward radial; straight past both ends.
    const sRaw = offset - z, s = Math.min(L, Math.max(0, sRaw)), along = s - sRaw, phi = HEAD_PHI - s / R;
    const c = Math.cos(phi), sn = Math.sin(phi);
    exp.set(R * c + x * c - sn * along, Y0 + y, R * sn + x * sn + c * along);
    expN.set(nrm.x * c - nrm.z * sn, nrm.y, nrm.x * sn + nrm.z * c);
    err = Math.max(err, out.distanceTo(exp));
    nErr = Math.max(nErr, outN.distanceTo(expN));
  }
  assert.ok(err < 1e-3, `circle bend position error ${err}`);
  assert.ok(nErr < 1e-3, `circle bend normal error ${nErr}`);

  // Axis remap: the same (along, side, up) coordinates give the same point for every axis choice.
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  deformPointCpu(spine, { x: 0.2, y: 0.3, z: 1.5 }, a, { axis: "z", offset: 4 });
  deformPointCpu(spine, { x: 0.3, y: 1.5, z: 0.2 }, b, { axis: "y", offset: 4 });
  deformPointCpu(spine, { x: 1.5, y: 0.2, z: 0.3 }, c, { axis: "x", offset: 4 });
  assert.ok(a.distanceTo(b) < 1e-12 && a.distanceTo(c) < 1e-12, "axis remap must be a cyclic permutation of (side, up, along)");
  const alias = new THREE.Vector3(0.1, 0.1, 2);
  const ref = deformPointCpu(spine, alias, new THREE.Vector3(), opts);
  assert.equal(deformPointCpu(spine, alias, alias, opts), alias, "returns out");
  assert.ok(alias.distanceTo(ref) < 1e-12, "out may alias local");

  // The same circle laid by a moving head (0.05 per frame): the trail spine stays on the analytic arc.
  const trail = new SpineTrail({ spacing: 0.02, count: 161, segment: 0.05 });
  const h = new THREE.Vector3(R, Y0, 0);
  trail.reset(h, { x: 0, y: 0, z: 1 });
  for (let i = 1; i <= 400; i++) trail.advance(h.set(R * Math.cos((i * HEAD_PHI) / 400), Y0, R * Math.sin((i * HEAD_PHI) / 400)));
  const ts = trail.resample(), p = new THREE.Vector3();
  let trailErr = 0;
  for (let i = 0; i < ts.count; i++) {
    const phi = HEAD_PHI - (i * ts.spacing) / R;
    trailErr = Math.max(trailErr, v3(ts.positions, i, p).distanceTo(exp.set(R * Math.cos(phi), Y0, R * Math.sin(phi))));
  }
  assert.ok(trailErr < 1e-3, `trail-driven circle spine off the analytic arc by ${trailErr}`);
  console.log(`PASS circle bend vs analytic: position err ${err.toExponential(2)}, normal err ${nErr.toExponential(2)} (2000 samples incl. head/tail extrapolation), trail-laid arc err ${trailErr.toExponential(2)}`);
}

// ------------------------------------------------------------------------------------------ 6. zero allocation
// Runs the hot loop in a child Bun process with JSC GC logging and a tiny heap cap: any per-frame allocation
// forces collections between the markers (the control leaks one Vector3 per frame to prove the probe works).
if (typeof Bun === "undefined") {
  console.log("SKIP zero allocation: probe needs Bun (JSC GC log); run `bun tests/test-spine-deform.mjs`");
} else {
  const mod = new URL("../packages/action-3d/SpineDeform.js", import.meta.url).href;
  const script = (leak) => `
    const THREE = await import("three");
    const { SpineTrail, SpineTexture, deformPointCpu } = await import(${JSON.stringify(mod)});
    const trail = new SpineTrail({ spacing: 0.1, count: 64, segment: 0.12 });
    const tex = new SpineTexture(64);
    const head = new THREE.Vector3(), out = new THREE.Vector3(), outN = new THREE.Vector3(), loc = new THREE.Vector3(0.2, 0.1, 0);
    const nrm = new THREE.Vector3(0, 1, 0), opts = { axis: "z", offset: 0 }, keep = new Array(64).fill(null);
    let sink = 0;
    const frame = (f) => {
      head.set(3 * Math.sin(f * 0.013), Math.sin(f * 0.007), f * 0.05);
      const sp = trail.update(head);
      tex.update(sp);
      for (let k = 0; k < 8; k++) { loc.z = -k; sink += deformPointCpu(sp, loc, out, opts, nrm, outN).x; }
      ${leak ? "keep[f & 63] = new THREE.Vector3(f, 0, 0);" : ""}
    };
    for (let f = 0; f < 3000; f++) frame(f);
    Bun.gc(true);
    console.error("@@BEGIN");
    for (let f = 3000; f < 203000; f++) frame(f);
    console.error("@@END " + (sink > -Infinity));
  `;
  const gcDuring = (leak) => {
    const r = Bun.spawnSync([process.execPath, "-e", script(leak)], {
      cwd: ROOT,
      env: { ...process.env, BUN_JSC_logGC: "1", BUN_JSC_gcMaxHeapSize: "4000000" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const err = r.stderr.toString();
    assert.equal(r.exitCode, 0, `alloc probe failed:\n${err.slice(-2000)}`);
    const i0 = err.indexOf("@@BEGIN"), i1 = err.indexOf("@@END");
    assert.ok(i0 >= 0 && i1 > i0, "alloc probe markers");
    return (err.slice(i0, i1).match(/START/g) || []).length;
  };
  const leaky = gcDuring(true), clean = gcDuring(false);
  assert.ok(leaky > 0, `probe must detect one Vector3 per frame (saw ${leaky} GCs)`);
  assert.equal(clean, 0, `trail.update + SpineTexture.update + 8x deformPointCpu per frame must not allocate (${clean} GCs in 200k frames)`);
  console.log(`PASS zero allocation: 0 GCs over 200k frames (control with 1 Vector3/frame: ${leaky} GCs)`);
}

// ------------------------------------------------------------------------------------------ 7. GPU: patched materials vs CPU mirror
const gpu = HARNESS_UNSUPPORTED_REASON ? null : await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async ({ R, Y0, HEAD_PHI }) => {
    const THREE = await import("three");
    const SD = await import("/packages/action-3d/SpineDeform.js");
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c"), antialias: false });
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.shadowMap.enabled = true;
    const makeRT = (w, h) => new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const readRT = (rt) => { const b = new Float32Array(rt.width * rt.height * 4); renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, b); return b; };

    // Same circle spine as the CPU test.
    const trail = new SD.SpineTrail({ spacing: 0.02, count: 161, segment: 0.05 });
    const h = new THREE.Vector3(R, Y0, 0);
    trail.reset(h, { x: 0, y: 0, z: 1 });
    for (let i = 1; i <= 400; i++) trail.advance(h.set(R * Math.cos((i * HEAD_PHI) / 400), Y0, R * Math.sin((i * HEAD_PHI) / 400)));
    const spine = trail.resample();
    const tex = new SD.SpineTexture(spine.count).update(spine);
    const opts = { axis: "z", offset: 4 };
    // Body 9 long (0.5 past both spine ends), modelled along +Z, head at z = 4.
    const geo = new THREE.CylinderGeometry(0.3, 0.3, 9, 24, 180, false).rotateX(Math.PI / 2);
    const result = {};

    // --- A. Per-vertex readback: each vertex is splatted to its own pixel carrying the bent position / normal.
    {
      const W = 128, H = Math.ceil(geo.attributes.position.count / W);
      const testU = { uTestMode: { value: 0 }, uTestSize: { value: new THREE.Vector2(W, H) } };
      const mat = new THREE.MeshStandardMaterial();
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, testU);
        sh.vertexShader = sh.vertexShader
          .replace("#include <common>", "#include <common>\nuniform float uTestMode; uniform vec2 uTestSize; varying vec3 vSpdTest;")
          .replace("#include <project_vertex>", `#include <project_vertex>
            vSpdTest = uTestMode < 0.5 ? transformed : normalize(objectNormal);
            float vid = float(gl_VertexID);
            vec2 px = vec2(mod(vid, uTestSize.x), floor(vid / uTestSize.x));
            gl_Position = vec4((px + 0.5) / uTestSize * 2.0 - 1.0, 0.0, 1.0);
            gl_PointSize = 1.0;`);
        sh.fragmentShader = sh.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vSpdTest;")
          .replace("#include <dithering_fragment>", "#include <dithering_fragment>\ngl_FragColor = vec4(vSpdTest, 1.0);");
      };
      SD.patchSpineDeformMaterial(mat, tex, opts);
      const scene = new THREE.Scene();
      const pts = new THREE.Points(geo, mat);
      pts.frustumCulled = false;
      scene.add(pts);
      const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
      const rt = makeRT(W, H);
      const grab = (mode) => {
        testU.uTestMode.value = mode;
        renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null);
        return readRT(rt);
      };
      const gp = grab(0), gn = grab(1);
      const P = geo.attributes.position, Nm = geo.attributes.normal;
      const loc = new THREE.Vector3(), nrm = new THREE.Vector3(), o = new THREE.Vector3(), on = new THREE.Vector3();
      let maxP = 0, maxN = 0, written = 0;
      for (let v = 0; v < P.count; v++) {
        if (gp[v * 4 + 3] !== 1) continue;
        written++;
        SD.deformPointCpu(spine, loc.fromBufferAttribute(P, v), o, opts, nrm.fromBufferAttribute(Nm, v), on);
        maxP = Math.max(maxP, Math.hypot(gp[v * 4] - o.x, gp[v * 4 + 1] - o.y, gp[v * 4 + 2] - o.z));
        maxN = Math.max(maxN, Math.hypot(gn[v * 4] - on.x, gn[v * 4 + 1] - on.y, gn[v * 4 + 2] - on.z));
      }
      // Sliding the body along the spine is a uniform update, matched by deformPointCpu with the same offset.
      const slid = { axis: "z", offset: 2.5 };
      result.offsetSet = SD.setSpineDeformOffset(mat, slid.offset);
      const gs = grab(0);
      let maxS = 0;
      for (let v = 0; v < P.count; v++) {
        if (gs[v * 4 + 3] !== 1) continue;
        SD.deformPointCpu(spine, loc.fromBufferAttribute(P, v), o, slid);
        maxS = Math.max(maxS, Math.hypot(gs[v * 4] - o.x, gs[v * 4 + 1] - o.y, gs[v * 4 + 2] - o.z));
      }
      // A clone does not inherit onBeforeCompile, so it must be patchable again (no stale marker in userData).
      const clone = mat.clone();
      const before = clone.onBeforeCompile;
      SD.patchSpineDeformMaterial(clone, tex, opts);
      result.clonePatched = clone.onBeforeCompile !== before && SD.setSpineDeformOffset(clone, 1);
      result.vertex = { count: P.count, written, maxP, maxN, maxS };
      rt.dispose(); mat.dispose(); clone.dispose();
    }

    // --- B. Raster + shadows: top-down view of a ground plane under the bent body.
    {
      const S = 128;
      const scene = new THREE.Scene();
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 }));
      ground.receiveShadow = true;
      scene.add(ground);
      const body = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xff0000, emissive: 0xff0000, roughness: 1 }));
      body.castShadow = true;
      SD.applySpineDeform(body, tex, opts);
      const spineShadow = { depth: body.customDepthMaterial, distance: body.customDistanceMaterial };
      scene.add(body);
      const amb = new THREE.AmbientLight(0xffffff, 0.3);
      const sun = new THREE.DirectionalLight(0xffffff, 2);
      sun.position.set(0, 10, 0);
      sun.castShadow = true;
      sun.shadow.camera.up.set(0, 0, 1);
      Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 1, far: 20 });
      sun.shadow.camera.updateProjectionMatrix();
      sun.shadow.mapSize.set(1024, 1024);
      const bulb = new THREE.PointLight(0xffffff, 6, 0, 0);
      bulb.position.set(0, 6, 0);
      bulb.castShadow = true;
      bulb.shadow.mapSize.set(512, 512);
      scene.add(amb, sun, sun.target, bulb);
      const cam = new THREE.OrthographicCamera(-6, 6, 6, -6, 0.1, 30);
      cam.position.set(0, 15, 0); cam.up.set(0, 0, -1); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
      const rt = makeRT(S, S);
      // showBody=false: the body writes neither colour nor depth (camera sees only ground) but still casts shadows.
      // spineShadows=false: drop the custom shadow materials so three's unpatched defaults cast the straight body
      // (double-sided, because the straight tube's centreline lies in the ground plane and back faces sit below it).
      const shot = (showBody, useSun, spineShadows = true) => {
        body.material.colorWrite = showBody; body.material.depthWrite = showBody;
        body.material.shadowSide = spineShadows ? null : THREE.DoubleSide;
        body.customDepthMaterial = spineShadows ? spineShadow.depth : undefined;
        body.customDistanceMaterial = spineShadows ? spineShadow.distance : undefined;
        sun.visible = useSun; bulb.visible = !useSun;
        renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null);
        return readRT(rt);
      };
      const at = (buf, x, z) => {
        const p = new THREE.Vector3(x, 0, z).project(cam);
        const px = Math.min(S - 1, Math.floor(((p.x + 1) / 2) * S)), py = Math.min(S - 1, Math.floor(((p.y + 1) / 2) * S));
        const i = (py * S + px) * 4;
        return [buf[i], buf[i + 1], buf[i + 2]];
      };
      const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      const color = shot(true, true), sunOnly = shot(false, true), bulbOnly = shot(false, false);
      const sunPlain = shot(false, true, false), bulbPlain = shot(false, false, false);
      const c = new THREE.Vector3();
      let bodyHits = 0, sunShadow = 0, bulbShadow = 0, samples = 0, plainBentLit = 0, plainBentSamples = 0;
      for (let k = 0; k <= 20; k++) {
        const z = 4 - (-0.3 + (k / 20) * 8.6); // s in [-0.3, 8.3]: along the body, including both extrapolated ends
        SD.deformPointCpu(spine, { x: 0, y: 0, z }, c, opts);
        samples++;
        const col = at(color, c.x, c.z);
        if (col[0] > 0.8 && col[1] < 0.2 && col[2] < 0.2) bodyHits++;
        if (lum(at(sunOnly, c.x, c.z)) < 0.2) sunShadow++;
        const sc = 6 / (6 - c.y); // point-light projection of the spine centre onto y = 0
        if (lum(at(bulbOnly, c.x * sc, c.z * sc)) < 0.2) bulbShadow++;
        // Away from the straight body's footprint (x = 0), unpatched shadows leave the bent spine's ground lit.
        if (Math.abs(c.x) > 1) {
          plainBentSamples++;
          if (lum(at(sunPlain, c.x, c.z)) > 0.5 && lum(at(bulbPlain, c.x * sc, c.z * sc)) > 0.5) plainBentLit++;
        }
      }
      // Empty ground: where the unbent body would lie (x = 0) and the unoccupied part of the circle.
      const empty = [[0, 2], [0, -2], [0, 0.5], [R * Math.cos(1), R * Math.sin(1)], [R * Math.cos(0.3), R * Math.sin(0.3)]];
      let emptyClear = 0, sunLit = 0, bulbLit = 0;
      for (const [x, z] of empty) {
        const col = at(color, x, z);
        if (!(col[0] > 0.8 && col[1] < 0.2)) emptyClear++;
        if (lum(at(sunOnly, x, z)) > 0.5) sunLit++;
        if (lum(at(bulbOnly, x * 1.2, z * 1.2)) > 0.5) bulbLit++;
      }
      // Control: three's unpatched shadow materials cast the *straight* body (x = 0, |z| <= 4.5) instead.
      let plainStraightDark = 0;
      for (const z of [-3, -1.5, 1.5, 3]) if (lum(at(sunPlain, 0, z)) < 0.2 && lum(at(bulbPlain, 0, z)) < 0.2) plainStraightDark++;
      result.raster = { samples, bodyHits, sunShadow, bulbShadow, empty: empty.length, emptyClear, sunLit, bulbLit, plainBentLit, plainBentSamples, plainStraightDark, litSun: lum(at(sunOnly, 0, 2)), litBulb: lum(at(bulbOnly, 0, 2.4)) };
      rt.dispose();
    }
    return result;
  }, { R, Y0, HEAD_PHI });
  ctx.assertNoErrors("spine-deform");
  return out;
});

if (!gpu) {
  console.log(`SKIP GPU spine deform: ${HARNESS_UNSUPPORTED_REASON}`);
} else {
  const v = gpu.vertex;
  assert.ok(v.written >= v.count * 0.99, `GPU splat wrote ${v.written}/${v.count} vertices`);
  assert.ok(v.maxP < 1e-3, `GPU vs CPU bent position max err ${v.maxP}`);
  assert.ok(v.maxN < 1e-3, `GPU vs CPU bent normal max err ${v.maxN}`);
  assert.ok(gpu.offsetSet && v.maxS < 1e-3, `setSpineDeformOffset must slide the GPU body like deformPointCpu (err ${v.maxS})`);
  assert.ok(gpu.clonePatched, "a cloned material must be patchable again");
  const r = gpu.raster;
  assert.equal(r.bodyHits, r.samples, `rasterized body must cover every CPU spine sample (${r.bodyHits}/${r.samples})`);
  assert.equal(r.emptyClear, r.empty, "no body where the unbent mesh or the unoccupied arc would be");
  assert.equal(r.sunShadow, r.samples, `directional (depth material) shadow under every spine sample (${r.sunShadow}/${r.samples})`);
  assert.equal(r.bulbShadow, r.samples, `point-light (distance material) shadow under every projected spine sample (${r.bulbShadow}/${r.samples})`);
  assert.equal(r.sunLit, r.empty, "directional light reaches the empty ground");
  assert.equal(r.bulbLit, r.empty, "point light reaches the empty ground");
  assert.ok(r.plainBentSamples >= 15, `control sample count ${r.plainBentSamples}`);
  assert.ok(r.plainStraightDark === 4 && r.plainBentLit === r.plainBentSamples, `control: unpatched shadow materials must shadow the straight body (${r.plainStraightDark}/4) and not the bent one (${r.plainBentLit}/${r.plainBentSamples} lit)`);
  console.log(
    `PASS GPU spine deform: ${v.written}/${v.count} vertices, GPU-CPU pos err ${v.maxP.toExponential(2)}, normal err ${v.maxN.toExponential(2)}; ` +
      `raster ${r.bodyHits}/${r.samples}, depth shadow ${r.sunShadow}/${r.samples}, distance shadow ${r.bulbShadow}/${r.samples} (lit ${r.litSun.toFixed(2)}/${r.litBulb.toFixed(2)}), ` +
      `unpatched-shadow control ${r.plainStraightDark}/4 straight dark, ${r.plainBentLit}/${r.plainBentSamples} bent lit`,
  );
}
