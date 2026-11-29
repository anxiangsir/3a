import assert from "node:assert/strict";
import * as THREE from "three";
import {
  ShallowWater,
  FreshBlood,
  BloodPool,
  DeferredBloodStains,
  SkinnedBodyBlood,
  patchBloodWaterShader,
  makeProceduralWaveTexture,
} from "../build/3a.3d.module.js";

const basin = (size = 41) => new ShallowWater(size, size, 10, 10, new Float32Array(size * size).fill(0.4));
const energy = (s) => s.height.reduce((a, h, i) => a + h * h + s.velocity[i] ** 2 / 30, 0);

// 1. ShallowWater resting equilibrium, radial symmetry, damping & CFL determinism
{
  const s = basin();
  for (let i = 0; i < 300; i++) s.update(1 / 60);
  assert.equal(energy(s), 0);
  for (let i = 0; i < s.height.length; i++) {
    assert.deepEqual([...s.pixels.slice(i * 4, i * 4 + 4)], [128, 128, 0, 128]);
  }

  s.impulse(5, 5, 0.6, 0.6);
  const row = 20 * 41;
  assert.equal(s.height[row + 30], 0);
  for (let i = 0; i < 60; i++) s.update(1 / 60);
  assert.ok(Math.abs(s.height[row + 30]) > 0.0001);
  assert.ok(Math.abs(s.height[row + 15] - s.height[row + 25]) < 1e-7);
  const peak = energy(s);
  for (let i = 0; i < 600; i++) s.update(1 / 60);
  assert.ok(energy(s) < peak * 0.05);
  assert.ok([...s.height, ...s.velocity].every(Number.isFinite));

  // Dry barrier reflection + 30/60fps determinism
  const run = (fps) => {
    const w = basin();
    for (let y = 0; y < 41; y++) w.depths[y * 41 + 20] = 0;
    w.impulse(3, 5, 0.5, 0.5);
    for (let i = 0; i < fps * 3; i++) w.update(1 / fps);
    for (let y = 0; y < 41; y++) for (let x = 20; x < 41; x++) assert.equal(w.height[y * 41 + x], 0);
    return w;
  };
  assert.deepEqual(run(30).height, run(60).height);
}

// 2. FreshBlood diffusion, dry boundary isolation, fade-out sleep
{
  const n = 41;
  const depths = new Float32Array(n * n).fill(0.4);
  for (let y = 0; y < n; y++) depths[y * n + 30] = 0;
  const f = new FreshBlood(n, n, 0.25, 0.25, depths);
  f.add(5, 5, 0.8, 0.5);
  const centre = 20 * n + 20;
  const side = 20 * n + 25;
  const peak = f.value[centre];
  assert.ok(peak > 0.7 && f.value[side] < 0.005);
  for (let i = 0; i < 40; i++) f.update(1 / 20);
  assert.ok(f.value[side] > 0.015 && f.value[centre] < peak);
  for (let y = 0; y < n; y++) for (let x = 30; x < n; x++) assert.equal(f.value[y * n + x], 0);
  for (let i = 0; i < 20 * 300; i++) f.update(1 / 20);
  assert.equal(f.active, false);
  assert.ok(f.pixels.every((p) => p === 0));
}

// 3. BloodPool + DeferredBloodStains routing & shader patch
{
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const pool = new BloodPool({
    scene,
    boundsMin: [-6, -6],
    boundsMax: [6, 6],
    height: 0,
    cols: 33,
    rows: 33,
    sampleGround: (x) => ({ point: { y: x < 0 ? -0.35 : 0.2 }, normal: { y: 1 } }),
  });
  assert.equal(pool.contains({ x: -2, z: 0 }), true);
  assert.equal(pool.contains({ x: 2, z: 0 }), false);
  assert.equal(pool.addBlood(0.6, { x: -2, z: 0 }, 0.6), true);
  assert.equal(pool.fresh.active, true);

  const waterFrame = {
    snapshot: { depthTexture: new THREE.Texture() },
    size: new THREE.Vector2(1, 1),
    ready: { value: 0 },
    capture() {},
  };
  const stains = new DeferredBloodStains({
    scene,
    camera,
    waterFrame,
    bloodPool: pool,
    sampleGround: (x, z) => ({ point: new THREE.Vector3(x, x < 0 ? -0.35 : 0.2, z), normal: new THREE.Vector3(0, 1, 0) }),
  });
  stains.land(new THREE.Vector3(3, 1, 0), 0.5, 0.5, 0);
  stains.update(0.05);
  assert.equal(stains.n, 1);
  // Landing in the pool forwards to pool.addBlood instead of creating a dry-floor decal
  stains.land(new THREE.Vector3(-3, 1, 0), 0.5, 0.5, 0);
  stains.update(0.05);
  assert.equal(stains.n, 1);

  const sh = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  };
  patchBloodWaterShader(sh, { reflection: true });
  assert.ok(sh.vertexShader.includes("waveHeight") && sh.fragmentShader.includes("POOL_FRESH_BLOOD") && sh.fragmentShader.includes("poolMirror"));

  const procTex = makeProceduralWaveTexture(32);
  assert.equal(procTex.image.width, 32);
  pool.dispose();
  stains.dispose();
  procTex.dispose();
}

// 4. SkinnedBodyBlood bind-space projection & merge
{
  const pos = [], nrm = [], si = [], sw = [];
  for (let x = -1; x <= 1.0001; x += 0.1) for (let y = 0; y <= 1.0001; y += 0.1) {
    pos.push(x, y, 0); nrm.push(0, 0, 1); si.push(1, 0, 0, 0); sw.push(1, 0, 0, 0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(sw, 4));
  const root = new THREE.Bone(), child = new THREE.Bone();
  root.add(child);
  const body = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ name: "Test_Body" }));
  const model = new THREE.Group();
  model.add(root, body);
  model.updateMatrixWorld(true);
  body.bind(new THREE.Skeleton([root, child]));

  const bb = new SkinnedBodyBlood(model, { max: 4 });
  child.position.x = 0.5;
  model.updateMatrixWorld(true);
  const st = bb.hit(new THREE.Vector3(0.7, 0.5, 0.1), 1.0, new THREE.Vector3(0.7, 0.5, 3));
  assert.equal(bb.count, 1);
  assert.ok(st.c.distanceTo(new THREE.Vector3(0.2, 0.5, 0)) < 0.08);
  assert.ok(st.drip.y < -0.95);
  bb.update(1.0);
  assert.equal(bb.U.uTbCount.value, 1);
  bb.reset();
  assert.equal(bb.count, 0);
}

console.log("[test-blood-pool] PASS (ShallowWater, FreshBlood, BloodPool, DeferredBloodStains, SkinnedBodyBlood, shader)");
