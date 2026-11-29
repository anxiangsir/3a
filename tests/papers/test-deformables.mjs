// Deformables slice (TODO D1 / D2 / D3 + baselines BD1–BD3):
// - D1 Divide and Truncate: zero penetration under adversarial random displacements (colliders, vertex–triangle,
//   edge–edge, point–point, tet inversion) for Planar- and Isotropic-DAT vs. raw displacements; Planar-DAT keeps
//   more (tangential) motion; BoneChainPhysics + DAT keeps joints out of body capsules over a sprint/turn script
//   (auditCollisionPenetration with samplePoints) and is bit-identical to the original solver when disabled;
//   VBD + DAT stays penetration- and inversion-free where penalty-only VBD does not.
// - D3 breakable shape constraints: cuts / tears / excision increase connected components, no energy blow-up,
//   particles/ms.
// - D2 periodic Anderson acceleration: lower elastic energy than Chebyshev-only VBD at the same iteration budget
//   across scenarios, small wall-clock overhead.
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  DivideAndTruncate, DatPlane, DatSphere, DatCapsule, DatTriangleMesh, segmentPointDistance,
} from "../../packages/action-3d/DivideAndTruncate.js";
import { BreakableShapeBody } from "../../packages/action-3d/BreakableShapeBody.js";
import { VertexBlockDescent, createTetBox, createTetCylinder, signedTetVolume } from "../../packages/action-3d/VertexBlockDescent.js";
import { BoneChainPhysics } from "../../packages/action-3d/SkeletonRigTools.js";
import { createSeededRng } from "../../packages/action-3d/InstancedScatter.js";
import { auditCollisionPenetration } from "../../packages/qa/VfxMetrics.js";

const T0 = performance.now();
const f3 = (v) => Number(v).toFixed(3);
const pct = (v) => `${(100 * v).toFixed(1)}%`;

// =================================================================================================================
// D1.a  Colliders: plane, kinematic sphere, capsule, triangle mesh (three-mesh-bvh); adversarial displacements.
// =================================================================================================================
function colliderScene(mode, useDat, seed = 11) {
  const rng = createSeededRng(seed);
  const knot = new THREE.TorusKnotGeometry(0.45, 0.14, 96, 10).translate(2.6, 0.9, 0);
  const plane = new DatPlane({ normal: [0, 1, 0], offset: 0 });
  const sphere = new DatSphere({ center: [0, 1.0, 0], radius: 0.4 });
  const capsule = new DatCapsule({ a: [-1.6, 0.4, -0.8], b: [-1.6, 1.4, 0.8], radius: 0.25 });
  const mesh = new DatTriangleMesh({ geometry: knot });
  const cols = [plane, sphere, capsule, mesh];
  const th = 0.01;
  const N = 600;
  const dat = new DivideAndTruncate({ count: N, mode, relaxation: 0.9, queryRadius: 0.12, thickness: th, colliders: cols });
  const X = new Float64Array(N * 3), D = new Float64Array(N * 3);
  const clearance = (x, y, z) => Math.min(plane.distance(x, y, z), sphere.distance(x, y, z), capsule.distance(x, y, z), mesh.distance(x, y, z)) - th;
  for (let i = 0; i < N; i++) {
    do {
      X[i * 3] = rng() * 6 - 2.4; X[i * 3 + 1] = rng() * 2.2; X[i * 3 + 2] = rng() * 2.4 - 1.2;
    } while (clearance(X[i * 3], X[i * 3 + 1], X[i * 3 + 2]) < 1e-3);
  }
  let worst = Infinity, violations = 0, kept = 0, input = 0;
  const STEPS = 120, SUB = 8;
  for (let s = 0; s < STEPS; s++) {
    const sx0 = sphere.cx;
    const sx1 = Math.sin(s * 0.11) * 0.25; // kinematic sphere sweeps through the particle cloud
    sphere.set(sx1, 1.0, 0);
    if (useDat) dat.detect(X);
    for (let i = 0; i < N * 3; i++) D[i] = (rng() * 2 - 1) * 0.25; // ≫ typical gaps
    for (let i = 0; i < N; i++) if (rng() < 0.3) D[i * 3 + 1] = -0.2 - rng() * 0.3; // aim at the ground
    if (useDat) {
      const st = dat.truncate(X, D);
      kept += st.outputNorm; input += st.inputNorm;
    }
    // Continuous check along the linear trajectory against the interpolated sphere pose.
    for (let i = 0; i < N; i++) {
      for (let k = 1; k <= SUB; k++) {
        const t = k / SUB;
        sphere.set(sx0 + (sx1 - sx0) * t, 1.0, 0);
        const c = clearance(X[i * 3] + D[i * 3] * t, X[i * 3 + 1] + D[i * 3 + 1] * t, X[i * 3 + 2] + D[i * 3 + 2] * t);
        if (c < worst) worst = c;
        if (c < -1e-7) { violations++; break; }
      }
    }
    sphere.set(sx1, 1.0, 0);
    for (let i = 0; i < N * 3; i++) X[i] += D[i];
  }
  return { worst, violations, kept: input ? kept / input : 1, pushed: dat.stats.pushed };
}

const raw = colliderScene("planar", false);
const cPlanar = colliderScene("planar", true);
const cIso = colliderScene("isotropic", true);
assert.ok(raw.violations > 100, `negative control: raw displacements must penetrate (${raw.violations})`);
assert.equal(cPlanar.violations, 0, `Planar-DAT collider penetration (worst ${cPlanar.worst})`);
assert.equal(cIso.violations, 0, `Isotropic-DAT collider penetration (worst ${cIso.worst})`);
assert.ok(cPlanar.kept > cIso.kept, "Planar-DAT must keep more displacement than Isotropic-DAT");
console.log(`PASS DAT colliders (plane+kinematic sphere+capsule+BVH mesh, 600 pts × 120 adversarial steps, 8-sample CCD): raw ${raw.violations} penetrating trajectories (worst ${f3(raw.worst)} m) | Planar 0 (min clearance ${cPlanar.worst.toExponential(2)} m, kept ${pct(cPlanar.kept)}) | Isotropic 0 (min ${cIso.worst.toExponential(2)} m, kept ${pct(cIso.kept)})`);

// =================================================================================================================
// D1.b  Deformable primitives: cloth patches (vertex–triangle + edge–edge), particles (point–point), tets (inversion).
// =================================================================================================================
function closestPtTri(p, a, b, c, out) {
  const tri = new THREE.Triangle(a, b, c);
  return tri.closestPointToPoint(p, out);
}
function segSegDist(p1, q1, p2, q2) {
  const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), r = p1.clone().sub(p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s, t;
  const c = d1.dot(r), b = d1.dot(d2), den = a * e - b * b;
  s = den > 1e-20 ? THREE.MathUtils.clamp((b * f - c * e) / den, 0, 1) : 0;
  t = (b * s + f) / e;
  if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((b - c) / a, 0, 1); }
  return p1.clone().addScaledVector(d1, s).distanceTo(p2.clone().addScaledVector(d2, t));
}

function deformableScene(mode, useDat, seed = 5) {
  const rng = createSeededRng(seed);
  // 10 stacked 3×3-vertex cloth patches (8 triangles each), 1.5 cm apart.
  const verts = [], tris = [];
  for (let p = 0; p < 10; p++) {
    const base = verts.length / 3;
    const ox = (p % 2) * 0.05, oy = p * 0.015, oz = (p % 3) * 0.03;
    for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) verts.push(ox + i * 0.05, oy + 0.002 * (rng() - 0.5), oz + k * 0.05);
    for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) {
      const a = base + i * 3 + k, b = a + 3, c = a + 1, d = a + 4;
      tris.push(a, b, d, a, d, c);
    }
  }
  const N = verts.length / 3;
  const X = Float64Array.from(verts), D = new Float64Array(N * 3);
  const T = Uint32Array.from(tris);
  const th = 0.001;
  const dat = new DivideAndTruncate({ count: N, mode, relaxation: 0.9, queryRadius: 0.02, thickness: th, triangles: T });
  const edges = dat.edges;
  const P = (i, t, out) => out.set(X[i * 3] + D[i * 3] * t, X[i * 3 + 1] + D[i * 3 + 1] * t, X[i * 3 + 2] + D[i * 3 + 2] * t);
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3(), vP = new THREE.Vector3(), tmp = new THREE.Vector3();
  const e0 = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), e3 = new THREE.Vector3();
  let worst = Infinity, violations = 0, kept = 0, input = 0;
  const STEPS = 60, SUB = 6;
  for (let s = 0; s < STEPS; s++) {
    if (useDat) dat.detect(X);
    for (let i = 0; i < N * 3; i++) D[i] = (rng() * 2 - 1) * 0.012;
    if (useDat) { const st = dat.truncate(X, D); kept += st.outputNorm; input += st.inputNorm; }
    for (let k = 1; k <= SUB; k++) {
      const t = k / SUB;
      for (let v = 0; v < N; v++) {
        P(v, t, vP);
        for (let f = 0; f < T.length; f += 3) {
          if (T[f] === v || T[f + 1] === v || T[f + 2] === v) continue;
          const d = vP.distanceTo(closestPtTri(vP, P(T[f], t, vA), P(T[f + 1], t, vB), P(T[f + 2], t, vC), tmp)) - 2 * th;
          if (d < worst) worst = d;
          if (d < -1e-9) violations++;
        }
      }
      for (let a = 0; a < edges.length; a += 2) for (let b = a + 2; b < edges.length; b += 2) {
        const i0 = edges[a], i1 = edges[a + 1], j0 = edges[b], j1 = edges[b + 1];
        if (i0 === j0 || i0 === j1 || i1 === j0 || i1 === j1) continue;
        const d = segSegDist(P(i0, t, e0), P(i1, t, e1), P(j0, t, e2), P(j1, t, e3)) - 2 * th;
        if (d < worst) worst = d;
        if (d < -1e-9) violations++;
      }
    }
    for (let i = 0; i < N * 3; i++) X[i] += D[i];
  }
  return { worst, violations, kept: input ? kept / input : 1 };
}

function particleScene(mode, useDat, seed = 9) {
  const rng = createSeededRng(seed);
  const N = 300, r = 0.02;
  const X = new Float64Array(N * 3), D = new Float64Array(N * 3);
  for (let i = 0; i < N; i++) {
    let ok;
    do {
      X[i * 3] = rng() * 0.6; X[i * 3 + 1] = rng() * 0.6; X[i * 3 + 2] = rng() * 0.6;
      ok = true;
      for (let j = 0; j < i && ok; j++) if (Math.hypot(X[i * 3] - X[j * 3], X[i * 3 + 1] - X[j * 3 + 1], X[i * 3 + 2] - X[j * 3 + 2]) < 2 * r + 1e-3) ok = false;
    } while (!ok);
  }
  const dat = new DivideAndTruncate({ count: N, mode, queryRadius: 0.03, thickness: r, points: true });
  let violations = 0, worst = Infinity;
  for (let s = 0; s < 80; s++) {
    if (useDat) dat.detect(X);
    for (let i = 0; i < N * 3; i++) D[i] = (rng() * 2 - 1) * 0.03;
    if (useDat) dat.truncate(X, D);
    for (let k = 1; k <= 4; k++) {
      const t = k / 4;
      for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
        const d = Math.hypot(X[i * 3] + D[i * 3] * t - X[j * 3] - D[j * 3] * t, X[i * 3 + 1] + D[i * 3 + 1] * t - X[j * 3 + 1] - D[j * 3 + 1] * t, X[i * 3 + 2] + D[i * 3 + 2] * t - X[j * 3 + 2] - D[j * 3 + 2] * t) - 2 * r;
        if (d < worst) worst = d;
        if (d < -1e-9) violations++;
      }
    }
    for (let i = 0; i < N * 3; i++) X[i] += D[i];
  }
  return { violations, worst };
}

function tetScene(mode, useDat, seed = 3) {
  const rng = createSeededRng(seed);
  const m = createTetBox({ nx: 4, ny: 4, nz: 4, size: [0.4, 0.4, 0.4] });
  const N = m.positions.length / 3;
  const X = Float64Array.from(m.positions), D = new Float64Array(N * 3);
  const dat = new DivideAndTruncate({ count: N, mode, tets: m.tets });
  let inverted = 0;
  for (let s = 0; s < 80; s++) {
    if (useDat) dat.detect(X);
    for (let i = 0; i < N * 3; i++) D[i] = (rng() * 2 - 1) * 0.06; // > edge length / 2
    if (useDat) dat.truncate(X, D);
    for (let k = 1; k <= 6; k++) {
      const t = k / 6;
      const Y = X.map((x, i) => x + D[i] * t);
      for (let q = 0; q < m.tets.length; q += 4) if (signedTetVolume(Y, m.tets[q], m.tets[q + 1], m.tets[q + 2], m.tets[q + 3]) <= 0) inverted++;
    }
    for (let i = 0; i < N * 3; i++) X[i] += D[i];
  }
  return { inverted };
}

const dRaw = deformableScene("planar", false);
const dPl = deformableScene("planar", true);
const dIso = deformableScene("isotropic", true);
assert.ok(dRaw.violations > 0, "negative control: raw cloth displacements must intersect");
assert.equal(dPl.violations, 0, `Planar-DAT cloth VT/EE intersections (worst ${dPl.worst})`);
assert.equal(dIso.violations, 0, `Isotropic-DAT cloth VT/EE intersections (worst ${dIso.worst})`);
assert.ok(dPl.kept > dIso.kept, "Planar-DAT keeps more cloth motion");
const pRaw = particleScene("planar", false), pPl = particleScene("planar", true), pIso = particleScene("isotropic", true);
assert.ok(pRaw.violations > 0, "negative control: raw particles overlap");
assert.equal(pPl.violations, 0, "Planar-DAT particle overlap");
assert.equal(pIso.violations, 0, "Isotropic-DAT particle overlap");
const tRaw = tetScene("planar", false), tPl = tetScene("planar", true), tIso = tetScene("isotropic", true);
assert.ok(tRaw.inverted > 0, "negative control: raw tets invert");
assert.equal(tPl.inverted, 0, "Planar-DAT tet inversion");
assert.equal(tIso.inverted, 0, "Isotropic-DAT tet inversion");
console.log(`PASS DAT deformables: cloth VT+EE (90 v, 6-sample CCD) raw ${dRaw.violations} / Planar 0 (kept ${pct(dPl.kept)}) / Isotropic 0 (kept ${pct(dIso.kept)}); particles raw ${pRaw.violations} / 0 / 0; tet inversion (192 tets) raw ${tRaw.inverted} / 0 / 0`);

// =================================================================================================================
// D1.c  Tangential sliding near contact: Planar-DAT preserves it, Isotropic-DAT damps it (paper Fig. 2/10).
// =================================================================================================================
function slideKept(mode) {
  const rng = createSeededRng(21);
  const N = 200, gap = 0.002;
  const plane = new DatPlane({ normal: [0, 1, 0], offset: 0 });
  const sphere = new DatSphere({ center: [0, -1, 0], radius: 1 });
  const dat = new DivideAndTruncate({ count: N, mode, colliders: [plane, sphere] });
  const X = new Float64Array(N * 3), D = new Float64Array(N * 3);
  let tan = 0, tanIn = 0;
  for (let i = 0; i < N; i++) { X[i * 3] = 3 + rng() * 2; X[i * 3 + 1] = gap; X[i * 3 + 2] = rng() * 2; }
  for (let s = 0; s < 60; s++) {
    dat.detect(X);
    for (let i = 0; i < N; i++) {
      D[i * 3] = 0.05 * (rng() * 2 - 1); D[i * 3 + 1] = 0.001 * (rng() - 0.3); D[i * 3 + 2] = 0.05 * (rng() * 2 - 1);
      tanIn += Math.hypot(D[i * 3], D[i * 3 + 2]);
    }
    dat.truncate(X, D);
    for (let i = 0; i < N; i++) tan += Math.hypot(D[i * 3], D[i * 3 + 2]);
    for (let i = 0; i < N * 3; i++) X[i] += D[i];
    for (let i = 0; i < N; i++) assert.ok(X[i * 3 + 1] >= -1e-12, "slide penetration");
  }
  return tan / tanIn;
}
const slidePl = slideKept("planar"), slideIso = slideKept("isotropic");
assert.ok(slidePl > 0.95, `Planar-DAT tangential retention ${slidePl}`);
assert.ok(slidePl > 2 * slideIso, "Planar-DAT must keep far more tangential motion than Isotropic-DAT");
console.log(`PASS DAT tangential sliding 2 mm above ground: Planar keeps ${pct(slidePl)} of tangential motion, Isotropic ${pct(slideIso)} (artificial damping)`);

// =================================================================================================================
// D1.d  BoneChainPhysics + DAT on a sprinting / turning dummy.
// =================================================================================================================
function buildDummy() {
  const root = new THREE.Group();
  const bones = {};
  const mk = (name, parent, x, y, z) => { const b = new THREE.Bone(); b.name = name; b.position.set(x, y, z); parent.add(b); bones[name] = b; return b; };
  const spine = mk("spine", root, 0, 1.0, 0);
  const capeRoot = mk("cape0", spine, 0, 0.45, -0.225);
  let prev = capeRoot;
  for (let i = 1; i < 8; i++) prev = mk(`cape${i}`, prev, 0, -0.11, 0);
  const neck = mk("scarf0", spine, 0.0, 0.52, 0.215);
  prev = neck;
  for (let i = 1; i < 6; i++) prev = mk(`scarf${i}`, prev, 0, -0.09, 0);
  for (const s of [-1, 1]) {
    const hip = mk(s < 0 ? "hipL" : "hipR", root, 0.1 * s, 0.97, 0);
    mk(s < 0 ? "kneeL" : "kneeR", hip, 0, -0.45, 0);
  }
  root.updateMatrixWorld(true);
  const capsules = [
    { bone: bones.spine, a: [0, 0, 0], b: [0, 0.5, 0], radius: 0.17 },
    { bone: bones.hipL, a: [0, 0, 0], b: [0, -0.45, 0], radius: 0.075 },
    { bone: bones.hipR, a: [0, 0, 0], b: [0, -0.45, 0], radius: 0.075 },
    { bone: bones.kneeL, a: [0, 0, 0], b: [0, -0.45, 0], radius: 0.06 },
    { bone: bones.kneeR, a: [0, 0, 0], b: [0, -0.45, 0], radius: 0.06 },
  ];
  const chains = [
    { names: ["cape0", "cape1", "cape2", "cape3", "cape4", "cape5", "cape6", "cape7"], axis: "x", side: 1 },
    { names: ["scarf0", "scarf1", "scarf2", "scarf3", "scarf4", "scarf5"], axis: "x", side: -1, phaseOffset: 1.3 },
  ];
  return { root, bones, capsules, chains };
}

// Scripted locomotion: idle → sprint → hard turns → stop.
function animateDummy(d, t) {
  const speed = t < 0.5 ? 0 : t < 2.5 ? 8.5 : t < 4 ? 6 : 1.5;
  const yaw = t < 2.5 ? 0 : (t - 2.5) * 2.4 * Math.sin(t * 1.7);
  const swing = Math.min(0.85, speed * 0.1);
  d.root.rotation.y = yaw;
  d.root.position.set(Math.sin(yaw) * t * speed * 0.2, Math.abs(Math.sin(t * 9)) * 0.04 * (speed > 1 ? 1 : 0), t * speed * 0.2);
  d.bones.hipL.rotation.x = -swing * Math.sin(t * 9);
  d.bones.hipR.rotation.x = swing * Math.sin(t * 9);
  d.bones.kneeL.rotation.x = swing * 0.9 * Math.max(0, Math.sin(t * 9 + 1.2));
  d.bones.kneeR.rotation.x = swing * 0.9 * Math.max(0, -Math.sin(t * 9 + 1.2));
  d.bones.spine.rotation.x = 0.12 * swing;
  d.root.updateMatrixWorld(true);
  return speed;
}

function runChain(collision, frames = 330, collectQuats = false, viaBoneChains = false) {
  const d = buildDummy();
  // BoneChainPhysics only drives chain bones; giving it just those keeps `auditCollisionPenetration({ boneChains })`
  // (which samples every bone in `bones`) focused on the secondary-motion joints.
  const chainBones = {};
  for (const c of d.chains) for (const n of c.names) chainBones[n] = d.bones[n];
  const phys = new BoneChainPhysics({ bones: chainBones, chains: d.chains, flutterAmp: 0.45, flutterFreq: 9, dragScale: 0.06, damping: 12, collision: collision ? { ...collision, capsules: d.capsules, frame: d.root } : null });
  phys.captureRestPose();
  const dt = 1 / 60;
  const quats = [];
  let t = 0;
  const capsuleWorld = d.capsules.map(() => ({ a: new THREE.Vector3(), b: new THREE.Vector3(), r: 0 }));
  const spheres = [];
  for (let c = 0; c < d.capsules.length; c++) for (let k = 0; k <= 24; k++) spheres.push({ type: "sphere", x: 0, y: 0, z: 0, radius: d.capsules[c].radius, cap: c, s: k / 24 });
  const syncColliders = () => {
    d.capsules.forEach((c, i) => {
      capsuleWorld[i].a.fromArray(c.a).applyMatrix4(c.bone.matrixWorld);
      capsuleWorld[i].b.fromArray(c.b).applyMatrix4(c.bone.matrixWorld);
      capsuleWorld[i].r = c.radius;
    });
    for (const s of spheres) {
      const cw = capsuleWorld[s.cap];
      s.x = cw.a.x + (cw.b.x - cw.a.x) * s.s; s.y = cw.a.y + (cw.b.y - cw.a.y) * s.s; s.z = cw.a.z + (cw.b.z - cw.a.z) * s.s;
    }
  };
  let exactWorst = Infinity, exactBad = 0, truncatedBones = 0, pushed = 0, residual = 0;
  const jointR = collision?.radius ?? 0.03;
  const step = () => {
    t += dt;
    const speed = animateDummy(d, t);
    phys.update(dt, { speed });
    d.root.updateMatrixWorld(true);
    syncColliders();
    if (collectQuats) for (const c of d.chains) for (const n of c.names) quats.push(d.bones[n].quaternion.x, d.bones[n].quaternion.y, d.bones[n].quaternion.z, d.bones[n].quaternion.w);
    if (phys.collision) {
      truncatedBones += phys.collision.stats.truncatedBones;
      pushed += phys.collision.stats.pushedJoints;
      residual += phys.collision.stats.residualViolations;
    }
  };
  const samples = [];
  const samplePoints = () => {
    phys.jointSamples(samples);
    for (const p of samples) {
      p.radius = jointR;
      for (const cw of capsuleWorld) {
        const c = segmentPointDistance(cw.a.x, cw.a.y, cw.a.z, cw.b.x, cw.b.y, cw.b.z, p.x, p.y, p.z) - cw.r - jointR;
        if (c < exactWorst) exactWorst = c;
        if (c < -1e-6) exactBad++;
      }
    }
    return samples;
  };
  animateDummy(d, 0);
  syncColliders();
  const audit = auditCollisionPenetration({
    ...(viaBoneChains ? { boneChains: [phys] } : { samplePoints }),
    step: () => step(), colliders: spheres, sampleGround: () => -Infinity, steps: frames, dt,
    skinToleranceM: 1e-4, useParticleRadius: true, maxPenetrationRate: 0, maxVolumePenetrationRatio: 0, maxAllowedDepthM: 0,
  });
  return { audit, exactWorst, exactBad, truncatedBones, pushed, residual, quats, collisionRadius: phys.collisionRadius };
}

// Verbatim copy of the pre-DAT BoneChainPhysics.update (reference for the "disabled = identical" check).
function referenceChainQuats(frames = 330) {
  const d = buildDummy();
  const self = { bones: d.bones, restQuats: {}, chains: d.chains, flutterFreq: 9, flutterAmp: 0.45, dragScale: 0.06, damping: 12, time: 0, smoothedSpeed: 0 };
  for (const chain of self.chains) for (const name of chain.names) self.restQuats[name] = d.bones[name].quaternion.clone();
  const _qA = new THREE.Quaternion(), _qTarget = new THREE.Quaternion(), _euler = new THREE.Euler();
  const update = (dt, { speed = 0, dive = 0, windStrength = 1 } = {}) => {
    if (!(dt > 0)) return;
    self.time += dt;
    self.smoothedSpeed += (speed - self.smoothedSpeed) * Math.min(1, dt * 8);
    const blend = Math.min(1, dt * self.damping);
    const freq = self.flutterFreq * (1 + dive * 0.85 + Math.min(1.5, self.smoothedSpeed * 0.04));
    const amp = self.flutterAmp * windStrength * (1 + dive * 1.2 + Math.min(2.0, self.smoothedSpeed * 0.08));
    for (let c = 0; c < self.chains.length; c++) {
      const chain = self.chains[c];
      const side = chain.side ?? 1;
      const phaseBase = chain.phaseOffset ?? c * 0.7;
      for (let i = 0; i < chain.names.length; i++) {
        const name = chain.names[i];
        const b = self.bones[name];
        const rq = self.restQuats[name];
        if (!b || !rq) continue;
        const depthFactor = (i + 1) / Math.max(1, chain.names.length);
        const wave = Math.sin(self.time * freq - i * 0.65 + phaseBase) * amp * (0.6 + 0.8 * depthFactor);
        const drag = Math.min(0.85, self.smoothedSpeed * self.dragScale * depthFactor);
        const sweep = dive * 0.24 * side * (1.1 - 0.35 * depthFactor);
        const rx = (chain.axis === "x" || !chain.axis) ? (drag + wave * side) : wave * 0.35;
        const ry = chain.sweepAxis === "y" || !chain.sweepAxis ? -sweep : 0;
        const rz = chain.axis === "z" ? (drag + wave) * side : 0;
        _qA.setFromEuler(_euler.set(rx, ry, rz));
        _qTarget.copy(rq).multiply(_qA);
        b.quaternion.slerp(_qTarget, blend);
      }
    }
  };
  const quats = [];
  let t = 0;
  animateDummy(d, 0);
  for (let f = 1; f < frames; f++) {
    t += 1 / 60;
    const speed = animateDummy(d, t);
    update(1 / 60, { speed });
    for (const c of d.chains) for (const n of c.names) quats.push(d.bones[n].quaternion.x, d.bones[n].quaternion.y, d.bones[n].quaternion.z, d.bones[n].quaternion.w);
  }
  return quats;
}

const chainOff = runChain(null, 330, true);
const chainDisabled = runChain({ enabled: false }, 330, true);
const chainRef = referenceChainQuats(330);
assert.equal(chainOff.quats.length, chainRef.length);
assert.ok(chainOff.quats.every((q, i) => Object.is(q, chainRef[i])), "BoneChainPhysics without collision must match the original solver bit-for-bit");
assert.ok(chainDisabled.quats.every((q, i) => Object.is(q, chainRef[i])), "BoneChainPhysics with collision.enabled=false must match the original solver bit-for-bit");
assert.ok(!chainOff.audit.ok && chainOff.audit.penetratingSamples > 0, "negative control: chain without DAT must penetrate the body");
const chainPl = runChain({ mode: "planar", radius: 0.03 });
const chainIso = runChain({ mode: "isotropic", radius: 0.03 });
for (const [name, r] of [["planar", chainPl], ["isotropic", chainIso]]) {
  assert.ok(r.audit.ok, `${name} BoneChain+DAT audit: ${r.audit.issues.join("; ")}`);
  assert.equal(r.audit.penetratingSamples, 0, `${name} BoneChain+DAT penetrating samples`);
  assert.equal(r.exactBad, 0, `${name} BoneChain+DAT exact capsule penetration (worst ${r.exactWorst})`);
}
// Same scenario through the built-in `auditCollisionPenetration({ boneChains })` path (no samplePoints): every bone
// of the chain is sampled with `chain.collisionRadius` (DAT joint radius when enabled, audit default 0.04 m otherwise).
const auditOff = runChain(null, 330, false, true);
const auditPl = runChain({ mode: "planar", radius: 0.03 }, 330, false, true);
assert.equal(auditOff.collisionRadius, undefined, "collisionRadius is undefined without collision");
assert.equal(auditPl.collisionRadius, 0.03, "collisionRadius reports the DAT joint radius");
assert.ok(auditOff.audit.penetratingSamples > 0, "boneChains audit: chain without DAT must penetrate");
assert.equal(auditPl.audit.penetratingSamples, 0, `boneChains audit with DAT: ${auditPl.audit.issues.join("; ")}`);
console.log(`PASS BoneChainPhysics+DAT sprint/turn (2 chains, 12 joints × 330 frames, 5 animated capsules): no-DAT ${chainOff.audit.penetratingSamples}/${chainOff.audit.totalSamples} joint samples inside the body (rate ${pct(chainOff.audit.penetrationRate)}, depth ${chainOff.audit.maxPenetrationDepthM} m) | Planar-DAT 0 (min clearance ${f3(chainPl.exactWorst * 1000)} mm, ${chainPl.truncatedBones} truncated bone rotations, ${chainPl.pushed} capsule pushes) | Isotropic-DAT 0 (${chainIso.truncatedBones} truncated) | disabled = original bit-for-bit (${chainRef.length / 4} quats) | auditCollisionPenetration({ boneChains }) without samplePoints: no-DAT ${auditOff.audit.penetratingSamples}/${auditOff.audit.totalSamples} (r 0.04 default), Planar-DAT 0/${auditPl.audit.totalSamples} (collisionRadius ${auditPl.collisionRadius})`);

// =================================================================================================================
// D1.e  VBD + DAT: jelly block thrown onto the ground past a moving sphere at a large time step.
// =================================================================================================================
function vbdDrop(useDat) {
  const m = createTetBox({ nx: 4, ny: 4, nz: 4, size: [0.4, 0.4, 0.4], center: [0, 0.6, 0] });
  const ground = new DatPlane({ normal: [0, 1, 0], offset: 0 });
  const ball = new DatSphere({ center: [0.45, 0.3, 0], radius: 0.15 }); // kinematic, clear of the ground (no squeeze)
  const s = new VertexBlockDescent({
    positions: m.positions, tets: m.tets, mu: 2e4, lambda: 2e5, density: 100, dt: 1 / 30, iterations: 20, acceleration: "chebyshev", rho: 0.8,
    colliders: [ground, ball], contactStiffness: 3e3, contactRadius: 0.005, dat: useDat ? { mode: "planar", detectEvery: 5 } : null,
  });
  for (let i = 0; i < s.count; i++) { s.v[i * 3 + 1] = -6; s.v[i * 3] = 2; }
  let pen = 0, worst = 0, inv = 0;
  for (let k = 0; k < 40; k++) {
    ball.set(0.45 - 0.01 * k, 0.3, 0);
    s.step();
    for (let i = 0; i < s.count; i++) {
      const d = Math.min(ground.distance(s.x[i * 3], s.x[i * 3 + 1], s.x[i * 3 + 2]), ball.distance(s.x[i * 3], s.x[i * 3 + 1], s.x[i * 3 + 2]));
      if (d < -1e-9) { pen++; if (d < worst) worst = d; }
    }
    inv += s.invertedCount();
  }
  return { pen, worst, inv };
}
const vbdNo = vbdDrop(false), vbdDat = vbdDrop(true);
assert.ok(vbdNo.pen > 0, "negative control: penalty-only VBD penetrates at dt = 1/30");
assert.equal(vbdDat.pen, 0, "VBD + Planar-DAT penetration");
assert.equal(vbdDat.inv, 0, "VBD + Planar-DAT inversion");
console.log(`PASS VBD+DAT drop (dt 1/30, 20 it): penalty-only ${vbdNo.pen} penetrating vertex-steps (worst ${f3(vbdNo.worst * 1000)} mm, ${vbdNo.inv} inverted tet-steps) | with Planar-DAT 0 penetrations, 0 inverted`);

// =================================================================================================================
// D3  Breakable shape constraints: cut / tear / excise.
// =================================================================================================================
function makeJelly(extra = {}) {
  return new BreakableShapeBody({ colliders: [new DatPlane({ normal: [0, 1, 0], offset: 0 })], ...extra });
}
const totalEnergy = (b) => {
  let e = 0;
  for (let i = 0; i < b.count; i++) {
    if (!b.alive[i] || b.ghost[i]) continue;
    const vx = b.v[i * 3], vy = b.v[i * 3 + 1], vz = b.v[i * 3 + 2];
    e += 0.5 * (vx * vx + vy * vy + vz * vz) + 9.8 * b.x[i * 3 + 1];
  }
  return e;
};
const vertBlade = (x, z0, z1) => [x, 3, z0, x, -3, z0, x, 0, z1, x, 3, z0, x, 0, z1, x, 3, z1];
{
  const jelly = makeJelly();
  for (let i = 0; i < 60; i++) jelly.step(1 / 60);
  const cc0 = jelly.connectedComponents();
  const visible0 = jelly.updateSplats().visibleSplats;
  const E0 = totalEnergy(jelly);
  // Negative controls: a blade that misses the body, and a partial cut (half-way in) that does not sever it.
  const miss = jelly.cut(vertBlade(3, -5, 5));
  const partial = jelly.cut(vertBlade(0.03, 0.05, 5));
  const ccPartial = jelly.connectedComponents();
  assert.equal(miss, 0, "missed blade cuts nothing");
  assert.ok(partial > 0 && ccPartial === cc0, `partial cut splits regions but keeps one piece (${ccPartial})`);
  jelly.cut(vertBlade(0.03, -5, 5));
  jelly.cut([-5, 3, 0.12, -5, -3, 0.12, 5, 0, 0.12, -5, 3, 0.12, 5, 0, 0.12, 5, 3, 0.12]);
  const cc1 = jelly.connectedComponents();
  const visible1 = jelly.updateSplats().visibleSplats;
  let Emax = -Infinity, vmax = 0, msSum = 0, nSteps = 0, minY = Infinity, ppmSum = 0;
  for (let i = 0; i < 150; i++) {
    const st = jelly.step(1 / 60);
    msSum += st.ms; nSteps++; ppmSum += st.particlesPerMs;
    Emax = Math.max(Emax, totalEnergy(jelly));
    vmax = Math.max(vmax, st.maxSpeed);
    for (let p = 0; p < jelly.count; p++) if (!jelly.ghost[p]) minY = Math.min(minY, jelly.x[p * 3 + 1]);
  }
  assert.equal(cc0, 1);
  assert.ok(cc1 >= 4, `two crossing cuts must give ≥ 4 pieces (${cc1})`);
  assert.ok(visible1 > visible0, "cut surfaces expose interior splats");
  // Kinetic + gravitational energy (shape-matching elastic energy is not tracked): cutting may only release the
  // small elastic sag stored in the block (≤ 0.5%), never pump energy in.
  assert.ok(Emax <= E0 * 1.005, `no energy blow-up after cutting (E0 ${E0}, max ${Emax})`);
  assert.ok(vmax < 1, `no explosion (max speed ${vmax})`);
  assert.ok(minY >= 0, "DAT keeps particles above the ground");
  // Excision of the organ (tissue class 4): it becomes its own piece and can be lifted out.
  const ccBeforeEx = jelly.connectedComponents();
  const exRegions = jelly.excise(4);
  const organ = jelly.particlesOfClass(4);
  const ccEx = jelly.connectedComponents();
  for (let f = 0; f < 60; f++) {
    for (const p of organ) jelly.pin(p, jelly.x[p * 3], jelly.x[p * 3 + 1] + 0.01, jelly.x[p * 3 + 2]);
    jelly.step(1 / 60);
  }
  jelly.unpinAll();
  let organY = 0;
  for (const p of organ) organY += jelly.x[p * 3 + 1] / organ.length;
  assert.ok(exRegions > 0 && organ.length > 0, "excision clones regions");
  assert.ok(ccEx > ccBeforeEx, `excised organ is a separate piece (${ccBeforeEx} → ${ccEx})`);
  // Tear: anchor one end, drag the other end away.
  const tear = (threshold) => {
    const b = makeJelly({ tearThreshold: threshold });
    for (let i = 0; i < 30; i++) b.step(1 / 60);
    const grab = [], hold = [];
    for (let p = 0; p < b.count; p++) { if (b.r[p * 3] > 0.45) grab.push(p); if (b.r[p * 3] < -0.45) hold.push(p); }
    const H = hold.map((p) => [b.x[p * 3], b.x[p * 3 + 1], b.x[p * 3 + 2]]);
    let vm = 0;
    for (let f = 0; f < 120; f++) {
      for (const p of grab) b.pin(p, b.r[p * 3] + f * 0.008, b.r[p * 3 + 1] + f * 0.002, b.r[p * 3 + 2]);
      hold.forEach((p, k) => b.pin(p, H[k][0], H[k][1], H[k][2]));
      vm = Math.max(vm, b.step(1 / 60).maxSpeed);
    }
    b.unpinAll();
    let settle = 0;
    for (let f = 0; f < 240; f++) settle = b.step(1 / 60).maxSpeed; // the dragged piece drops and comes to rest
    return { cc: b.connectedComponents(), torn: b.stats.tornParticles, vm, settle };
  };
  const torn = tear(0.25), whole = tear(Infinity);
  assert.ok(torn.cc > 1 && torn.torn > 0, `tearing must separate pieces (${torn.cc})`);
  assert.equal(whole.cc, 1, "without a tear threshold the body stretches but stays whole");
  assert.ok(torn.vm < 6 && torn.settle < 0.1, `tearing stays stable (recoil ${torn.vm} m/s, ${torn.settle} m/s after 4 s)`);
  const ppm = ppmSum / nSteps;
  console.log(`PASS D3 breakable shape constraints (${jelly.realCount} particles, 4³ regions stride 2: ${jelly.stats.regions} regions incl. clones, ${jelly.cellCount} cells × ${jelly.S3} splats): cuts 1 → ${cc1} pieces (missed blade 0 regions, partial cut ${partial} regions but 1 piece), exposed splats ${visible0} → ${visible1}, max kinetic+potential energy after cuts ${f3(Emax)} vs E0 ${f3(E0)} (${(100 * (Emax / E0 - 1)).toFixed(2)}%, budget +0.5%), max speed ${f3(vmax)} m/s; excise organ: ${exRegions} regions cloned, ${ccBeforeEx} → ${ccEx} pieces, lifted to y=${f3(organY)}; tear (ε=0.25 h) → ${torn.cc} pieces, ${torn.torn} particle-region bonds broken (recoil ${f3(torn.vm)} m/s, ${f3(torn.settle)} m/s after release) vs 1 piece without tearing; ${ppm.toFixed(0)} particles/ms (${f3(msSum / nSteps)} ms/frame at ${jelly.iterations} constraint iterations)`);
}

// D3 regression: particle buffers (and the DAT instance) may grow inside a substep when tearing appends ghosts;
// later substeps must use the new buffers. Growth inside substep 0 must be bit-identical to growth between steps.
{
  const mk = () => new BreakableShapeBody({ dims: [9, 6, 9], substeps: 3, colliders: [new DatPlane({ normal: [0, 1, 0], offset: 0 })] });
  const a = mk(), b = mk();
  for (let i = 0; i < 10; i++) { a.step(1 / 60); b.step(1 / 60); }
  a._allocParticles(a.cap * 2);
  let grown = false;
  const friction = b._friction.bind(b);
  b._friction = (h) => { friction(h); if (!grown) { grown = true; b._allocParticles(b.cap * 2); } };
  for (let i = 0; i < 20; i++) { a.step(1 / 60); b.step(1 / 60); }
  let diff = 0;
  for (let i = 0; i < a.count * 3; i++) diff = Math.max(diff, Math.abs(a.x[i] - b.x[i]), Math.abs(a.v[i] - b.v[i]));
  assert.ok(grown && b.cap === a.cap, "growth happened inside a substep");
  assert.equal(diff, 0, `growth inside a substep changed the trajectory (max |Δ| ${diff})`);
  console.log(`PASS D3 buffer growth inside a substep (3 substeps, cap ${b.cap}): bit-identical to growth between steps (max |Δx|,|Δv| = ${diff})`);
}

// =================================================================================================================
// D2  VBD + Chebyshev vs VBD + PAA (m = 2, K = 16) at the same 100-iteration budget. The Chebyshev baseline uses
//     its best stable spectral radius ρ per scenario (swept below); PAA runs at that same ρ. Control: the PAA schedule
//     with Anderson mixing disabled (history stores + Chebyshev restarts only).
// =================================================================================================================
const scenarios = {
  "beam 1x": {
    steps: 40,
    make: (o) => {
      const m = createTetBox({ nx: 16, ny: 3, nz: 3, size: [1.6, 0.3, 0.3] });
      const fixed = new Uint8Array(m.positions.length / 3);
      for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) fixed[m.index(0, j, k)] = 1;
      return new VertexBlockDescent({ positions: m.positions, tets: m.tets, fixed, mu: 1e5, lambda: 1e6, density: 100, ...o });
    },
  },
  "beam 10x (AVBD ramp)": {
    steps: 40, ramp: true,
    make: (o) => {
      const m = createTetBox({ nx: 16, ny: 3, nz: 3, size: [1.6, 0.3, 0.3] });
      const fixed = new Uint8Array(m.positions.length / 3);
      for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) fixed[m.index(0, j, k)] = 1;
      return new VertexBlockDescent({ positions: m.positions, tets: m.tets, fixed, mu: 1e6, lambda: 1e7, density: 100, ...o });
    },
  },
  "twisted bar release": {
    steps: 40,
    make: (o) => {
      const m = createTetCylinder({ radius: 0.1, height: 1.0, radialCells: 3, heightCells: 12, center: [0, 0.5, 0] });
      const n = m.positions.length / 3, fixed = new Uint8Array(n), P = m.positions.slice();
      for (let i = 0; i < n; i++) {
        const y = m.positions[i * 3 + 1];
        if (y < 1e-4) fixed[i] = 1;
        const a = y * Math.PI, x = P[i * 3], z = P[i * 3 + 2];
        P[i * 3] = Math.cos(a) * x - Math.sin(a) * z; P[i * 3 + 2] = Math.sin(a) * x + Math.cos(a) * z;
      }
      const s = new VertexBlockDescent({ positions: m.positions, tets: m.tets, fixed, mu: 1e5, lambda: 1e6, gravity: [0, 0, 0], ...o });
      return s.reset(P);
    },
  },
  "flatten recovery": {
    steps: 30,
    make: (o) => {
      const m = createTetBox({ nx: 6, ny: 6, nz: 6, size: [0.5, 0.5, 0.5] });
      const P = m.positions.slice();
      for (let i = 1; i < P.length; i += 3) P[i] *= 0.1;
      const s = new VertexBlockDescent({ positions: m.positions, tets: m.tets, mu: 1e5, lambda: 1e6, gravity: [0, 0, 0], ...o });
      return s.reset(P);
    },
  },
};
function runVbd(scn, acceleration, { rho, iterations = 100, restartOnly = false } = {}) {
  const s = scn.make({ acceleration, rho, stiffnessRamp: !!scn.ramp, iterations });
  if (restartOnly) s.accelerator.mixing = false; // ablation: same stores / Chebyshev restarts, no mixing
  let E = 0, accelMs = 0;
  const ms = [];
  for (let k = 0; k < scn.steps; k++) {
    const st = s.step();
    ms.push(st.ms);
    accelMs += st.accelMs;
    E += s.elasticEnergy();
  }
  ms.sort((a, b) => a - b);
  return { E: E / scn.steps, msMedian: ms[ms.length >> 1], msTotal: ms.reduce((a, b) => a + b, 0), accelMs, mixes: s.stats.aaMixes, inverted: s.invertedCount() };
}
const RHOS = [0.5, 0.7, 0.8, 0.86, 0.9, 0.93, 0.95, 0.97, 0.98, 0.99];
const d2Lines = [];
const bestRho = {};
let chebTotal = 0, paaTotal = 0, chebAccel = 0, paaAccel = 0;
for (const [name, scn] of Object.entries(scenarios)) {
  const none = runVbd(scn, "none");
  // Chebyshev baseline at its best stable ρ (diverging / NaN settings are discarded).
  let rho = NaN, bestE = Infinity;
  const sweep = [];
  for (const r of RHOS) {
    const c = runVbd(scn, "chebyshev", { rho: r });
    sweep.push(`${r}:${Number.isFinite(c.E) ? f3(c.E) : "NaN"}`);
    if (Number.isFinite(c.E) && c.E < bestE) { bestE = c.E; rho = r; }
  }
  bestRho[name] = rho;
  // Interleave repeats so machine noise hits both methods alike; keep the fastest run of each.
  let cheb = null, paa = null;
  for (let rep = 0; rep < 2; rep++) {
    const c = runVbd(scn, "chebyshev", { rho }), p = runVbd(scn, "paa", { rho });
    if (!cheb || c.msTotal < cheb.msTotal) cheb = c;
    if (!paa || p.msTotal < paa.msTotal) paa = p;
  }
  const restart = runVbd(scn, "paa", { rho, restartOnly: true });
  assert.ok(none.E > cheb.E, `${name}: negative control — unaccelerated VBD must end higher than Chebyshev`);
  assert.ok(paa.E < cheb.E, `${name}: PAA energy ${paa.E} must be below tuned Chebyshev ${cheb.E} (ρ ${rho})`);
  assert.ok(paa.E < restart.E, `${name}: the gain must come from Anderson mixing (restart-only ${restart.E} vs PAA ${paa.E})`);
  assert.equal(restart.mixes, 0);
  assert.equal(paa.inverted, 0);
  chebTotal += cheb.msTotal; paaTotal += paa.msTotal;
  chebAccel += cheb.accelMs; paaAccel += paa.accelMs;
  d2Lines.push(`${name}: best Chebyshev ρ=${rho} (sweep ${sweep.join(" ")}) | E VBD ${f3(none.E)} / +Cheb ${f3(cheb.E)} / restart-only ${f3(restart.E)} / +PAA ${f3(paa.E)} (−${pct(1 - paa.E / cheb.E)} vs tuned Chebyshev), ${paa.mixes} AA mixes/step, median ${f3(cheb.msMedian)} vs ${f3(paa.msMedian)} ms/step`);
}
// Converged reference (twisted bar, 1500 Chebyshev iterations): PAA must be closer than Chebyshev.
{
  const scn = scenarios["twisted bar release"];
  const rho = bestRho["twisted bar release"];
  const ref = runVbd(scn, "chebyshev", { rho, iterations: 1500 }); // 1500 iterations at the tuned ρ: converged
  const cheb = runVbd(scn, "chebyshev", { rho }), paa = runVbd(scn, "paa", { rho });
  assert.ok(Math.abs(paa.E - ref.E) < Math.abs(cheb.E - ref.E), "PAA must be closer to the converged energy");
  d2Lines.push(`twisted bar converged reference E ${f3(ref.E)}: |ΔE| Cheb ${f3(Math.abs(cheb.E - ref.E))} vs PAA ${f3(Math.abs(paa.E - ref.E))}`);
}
// Overhead: the sweeps are identical work, so the added cost is the acceleration bookkeeping (AA store + fused
// Gram pass + mixing vs. Chebyshev's extrapolation), timed inside the same steps. Whole-step wall time is also
// reported but is exposed to scheduler noise from other processes on this machine.
const overhead = (paaAccel - chebAccel) / chebTotal;
const wall = paaTotal / chebTotal - 1;
assert.ok(overhead < 0.1, `PAA overhead ${pct(overhead)} of wall time must stay under 10%`);
assert.ok(wall < 0.25, `PAA whole-step wall time +${pct(wall)} (noise budget 25%)`);
console.log(`PASS D2 PAA vs Chebyshev VBD (100 it/step, m=2, K=16): AA overhead ${pct(overhead)} of wall time (acceleration ${f3(chebAccel)} → ${f3(paaAccel)} ms over ${f3(chebTotal)} ms), whole-step wall ${wall >= 0 ? "+" : ""}${pct(wall)}:\n  ${d2Lines.join("\n  ")}`);

console.log(`PASS deformables suite in ${((performance.now() - T0) / 1000).toFixed(1)} s`);
