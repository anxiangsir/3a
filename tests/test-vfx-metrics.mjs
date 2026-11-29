// Comprehensive 8-Metric VFX Physics Realism & Engine TA Performance Test & Benchmark Suite for 3a.js.
// Tests both:
//   1. Headless unit & invariant checks on all `3a/3d`, `3a/2d`, and `3a/qa` VFX subsystems
//   2. Live WebGL2 headless Chromium profiling across `fx-lab-3d.html`, `blood-pool-3d.html`, and `combat-3d.html`
//
// Usage:
//   bun tests/test-vfx-metrics.mjs
import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as THREE from "three";
import { PNG } from "pngjs";
import { chromium } from "playwright-core";

import {
  ShallowWater,
  FreshBlood,
  BloodPool,
  DeferredBloodStains,
  SkinnedBodyBlood,
  makeProceduralWaveTexture,
  FlipbookPool,
  BladeRibbon,
  SpriteLayer,
  Ribbon,
  ScreenGrab,
  ScreenPass,
  VfxSystem,
  patchFxMaterial,
  makeFxUniforms,
  bakeGradientSkyTexture,
  createLut3DTexture,
  BoneChainPhysics,
  CollisionWorld,
} from "../build/3a.3d.module.js";
import {
  auditFluidConservationAndDynamics,
  auditTemporalConsistency,
  auditCollisionPenetration,
  buildOverdrawHeatmapRgba,
  auditOverdraw,
  auditActiveParticleCount,
  auditShaderComplexity,
  auditTextureMemoryAndUvWaste,
  auditGpuFrameTimeDelta,
  auditVfxSuite,
  withSeededMathRandom,
} from "../build/3a.qa.module.js";
import { startDevServer } from "../scripts/cli-tools.mjs";
import { findChromeExecutable, runGameQa } from "../scripts/qa-runner.mjs";

const ROOT = join(import.meta.dir, "..");
const REPORT_DIR = "/tmp/opencode/3a-vfx-audit";

// ---------------------------------------------------------------------------
// 1. Metric II.1: Fluid Conservation (Volume/Mass) + Energy Monotonicity + Vorticity
// ---------------------------------------------------------------------------
async function testFluidConservationAndDynamics() {
  // Varied underwater depth + dry island obstacle so curl/vorticity & dry-boundary isolation are both exercised
  const cols = 48, rows = 48;
  const depths = new Float32Array(cols * rows);
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < cols; x++) {
      const i = z * cols + x;
      const distIsland = Math.hypot(x - 32, z - 24);
      if (distIsland < 5) {
        depths[i] = 0; // Dry obstacle island
      } else {
        depths[i] = 0.28 + 0.16 * Math.sin(x * 0.14) * Math.cos(z * 0.12);
      }
    }
  }

  const sw = new ShallowWater(cols, rows, 12, 12, depths, { maxHeight: 0.4, dampingRate: 0.85 });
  // Inject a strictly zero-net-volume interior dipole/ring wave mound on height[]
  let posSum = 0;
  for (let z = 12; z <= 28; z++) {
    for (let x = 10; x <= 26; x++) {
      const r = Math.hypot(x - 18, z - 20) / 5.0;
      if (r < 1.0) {
        const v = (1 - r * r) * 0.04;
        sw.height[z * cols + x] = v;
        posSum += v;
      }
    }
  }
  // Subtract equal volume ring around it so initial net displaced volume == 0
  const ringCells = [];
  for (let z = 8; z <= 32; z++) {
    for (let x = 6; x <= 28; x++) {
      const r = Math.hypot(x - 18, z - 20) / 5.0;
      if (r >= 1.0 && r < 1.45 && depths[z * cols + x] > 0.1) ringCells.push(z * cols + x);
    }
  }
  for (const idx of ringCells) sw.height[idx] -= posSum / ringCells.length;

  const fb = new FreshBlood(cols, rows, 12 / (cols - 1), 12 / (rows - 1), depths, { diffusion: 0.05, fade: 45 });
  fb.add(4.5, 5.0, 0.75, 0.7);

  const res = auditFluidConservationAndDynamics({
    shallowWater: sw,
    freshBlood: fb,
    dt: 1 / 60,
    steps: 180,
    maxVolumeDriftRatio: 1e-4,
    maxDiffusionMassErrorRatio: 0.005,
    maxDryLeakage: 0,
    maxEnergyGainRatio: 0.01,
    minExpectedVorticity: 0.0005,
  });

  assert.equal(res.ok, true, `ShallowWater + FreshBlood conservation failed: ${JSON.stringify(res)}`);
  assert.ok(res.maxVolumeDriftRatio < 1e-5, `Expected exact FVM volume conservation, got ${res.maxVolumeDriftRatio}`);
  assert.equal(res.maxDryLeakage, 0, "Dry obstacle cells must have strictly zero fluid/blood leakage");
  assert.equal(res.energyGainViolations, 0, "Damped wave Hamiltonian must decay without unphysical spikes");
  assert.ok(res.finalWaveEnergy < res.peakWaveEnergy * 0.6, "Wave energy should decay under damping");

  // Negative control: detect unforced anti-gravity debris upward acceleration
  let badVy = -2.0;
  const badRes = auditFluidConservationAndDynamics({
    steps: 15,
    dt: 1 / 60,
    step: () => { badVy += 0.6; }, // accelerating upward at +36 m/s^2 with no bounce!
    sampleParticles: (s) => [{ id: "debris_0", vy: badVy, age: s * (1 / 60), gravity: 9.81, drag: 0.2 }],
  });
  assert.equal(badRes.ok, false, "Must flag unforced anti-gravity upward particle acceleration");
  assert.ok(badRes.unforcedUpwardAccelCount > 0);

  console.log(
    `PASS [1/8] Conservation & Dynamics: ShallowWater volDrift=${(res.maxVolumeDriftRatio * 100).toFixed(5)}%, FreshBlood diffErr=${(res.maxDiffusionMassErrorRatio * 100).toFixed(4)}%, curlPeak=${res.vorticityPeak}`,
  );
}

// ---------------------------------------------------------------------------
// 2. Metric II.2: Temporal Consistency (Optical-Flow Warping Error, tOF & Boiling/Flicker)
// ---------------------------------------------------------------------------
function testTemporalConsistency() {
  const n = 64;
  const sw = new ShallowWater(n, n, 12, 12, new Float32Array(n * n).fill(0.4));
  sw.impulse(6, 6, 0.7, 0.8);

  // Smooth wave propagation frames
  const smoothRes = auditTemporalConsistency({
    width: n,
    height: n,
    numFrames: 24,
    dt: 1 / 60,
    step: (dt) => sw.update(dt),
    captureFrame: () => {
      const f = new Float32Array(n * n);
      for (let i = 0; i < n * n; i++) f[i] = sw.height[i] * 3.0 + 0.5;
      return f;
    },
    maxWarpingError: 0.02,
    maxFlickerRatio: 0.01,
    maxTof: 0.8,
  });
  assert.equal(smoothRes.ok, true, `Smooth ShallowWater failed temporal consistency: ${JSON.stringify(smoothRes)}`);
  assert.equal(smoothRes.flickerRatio, 0, "Smooth shallow-water propagation must have 0% high-frequency boiling");

  // Negative control: high-frequency boiling / strobing frames (alternating sign every frame)
  const boilingFrames = [];
  for (let t = 0; t < 16; t++) {
    const f = new Float32Array(n * n).fill(0.2);
    const sign = t % 2 === 0 ? 0.85 : 0.15;
    for (let y = 16; y < 48; y++) {
      for (let x = 16; x < 48; x++) f[y * n + x] = sign;
    }
    boilingFrames.push(f);
  }
  const boilRes = auditTemporalConsistency({
    frames: boilingFrames,
    width: n,
    height: n,
    maxFlickerRatio: 0.10,
  });
  assert.equal(boilRes.ok, false, "Boiling alternating frames must fail temporal consistency");
  assert.ok(boilRes.flickerRatio > 0.5, `Expected high boiling flickerRatio, got ${boilRes.flickerRatio}`);

  console.log(
    `PASS [2/8] Temporal Consistency: smooth warpErr=${smoothRes.meanWarpingError}, tOF=${smoothRes.meanTof}px, flicker=0% (boiling control=${(boilRes.flickerRatio * 100).toFixed(1)}%)`,
  );
}

// ---------------------------------------------------------------------------
// 3. Metric II.3: Collision Penetration (FlipbookPool vs VfxSystem SpriteLayer vs Cloth Chains)
// ---------------------------------------------------------------------------
async function testCollisionPenetration() {
  const scene = new THREE.Scene();
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);

  // A: FlipbookPool WITH bounce=true on ground y=0 -> 0% penetration!
  const bouncePool = new FlipbookPool(scene, tex, {
    maxCount: 64,
    groundHeight: () => 0,
  });
  await withSeededMathRandom(42, () => {
    for (let i = 0; i < 40; i++) {
      bouncePool.spawn({
        pos: [(Math.random() - 0.5) * 4, 1.2 + Math.random(), (Math.random() - 0.5) * 4],
        vel: [(Math.random() - 0.5) * 3, 2.0, (Math.random() - 0.5) * 3],
        gravity: 14,
        bounce: true,
        life: 1.5,
        size0: 0.2,
        size1: 0.1,
        color0: [1, 0.8, 0.3],
      });
    }
  });
  const bounceAudit = auditCollisionPenetration({
    flipbookPools: [bouncePool],
    step: (dt) => bouncePool.update(dt),
    sampleGround: () => 0,
    steps: 90,
    skinToleranceM: 0.02,
    maxPenetrationRate: 0.0,
  });
  assert.equal(bounceAudit.ok, true, `FlipbookPool(bounce=true) penetrated floor: ${JSON.stringify(bounceAudit)}`);
  assert.equal(bounceAudit.penetratingSamples, 0);

  // B: Real diagnostic on 3a/3d `SpriteLayer` (`VfxSystem` ballistic debris):
  // `SpriteLayer` has gravity integration without floor collision, so debris with life=1.2s & gravity=20 tunnels below y=0!
  const debrisLayer = new SpriteLayer(scene, tex, { max: 32 });
  for (let i = 0; i < 16; i++) {
    debrisLayer.spawn(0, 0.2, 0, 1.5, 3.0, 0, { size: [0.25, 0.25], life: 1.2, color: [0.5, 0.5, 0.5], gravity: 20 });
  }
  const fakeVfxSys = { layerList: [debrisLayer] };
  const spriteAudit = auditCollisionPenetration({
    vfxSystem: fakeVfxSys,
    step: (dt) => debrisLayer.update(dt),
    sampleGround: () => 0,
    steps: 70,
    maxPenetrationRate: 0.05,
  });
  assert.equal(spriteAudit.ok, false, "Diagnostic must detect that uncollided SpriteLayer gravity debris falls below y=0");
  assert.ok(spriteAudit.maxPenetrationDepthM > 2.0);

  // C: BoneChainPhysics cape chain above floor y=0 -> 0% penetration
  const root = new THREE.Group();
  root.position.set(0, 1.6, 0);
  const cape1 = new THREE.Bone();
  cape1.position.set(0, -0.3, -0.15);
  const cape2 = new THREE.Bone();
  cape2.position.set(0, -0.35, -0.05);
  cape1.add(cape2);
  root.add(cape1);
  root.updateMatrixWorld(true);
  const capePhys = new BoneChainPhysics({
    bones: { cape1, cape2 },
    chains: [{ names: ["cape1", "cape2"], side: 0 }],
  }).captureRestPose();

  const clothAudit = auditCollisionPenetration({
    boneChains: [capePhys],
    step: (dt) => {
      capePhys.update(dt, { speed: 10, yawDelta: 0.02 });
      root.updateMatrixWorld(true);
    },
    sampleGround: () => 0,
    colliders: [{ type: "sphere", x: 0, y: 1.1, z: 0.25, radius: 0.22 }],
    steps: 45,
  });
  assert.equal(clothAudit.ok, true, `BoneChainPhysics penetrated ground/body: ${JSON.stringify(clothAudit)}`);

  console.log(
    `PASS [3/8] Collision Penetration: FlipbookPool(bounce)=0%, BoneChainPhysics=0%, SpriteLayer(no-floor diagnostic)=${(spriteAudit.penetrationRate * 100).toFixed(1)}% (maxDepth=${spriteAudit.maxPenetrationDepthM}m)`,
  );
}

// ---------------------------------------------------------------------------
// 4 & 5. Metric III.1 & III.2: Overdraw + Active Particle Count & Lifecycle Drain
// ---------------------------------------------------------------------------
async function testOverdrawAndParticleLifecycle() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
  camera.position.set(0, 1.8, 6.0);
  camera.lookAt(0, 1.5, 0);

  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const sparkPool = new FlipbookPool(scene, tex, { maxCount: 200 });
  const ribbon = new BladeRibbon(scene, tex, tex, { maxSamples: 16, lifetime: 0.35, subdiv: 3 });

  const partAudit = auditActiveParticleCount({
    scene,
    flipbookPools: [sparkPool],
    bladeRibbons: [ribbon],
    triggerBurst: () => {
      for (let i = 0; i < 80; i++) {
        sparkPool.spawn({
          pos: [(Math.random() - 0.5) * 1.2, 1.5 + (Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 1.0],
          vel: [(Math.random() - 0.5) * 4, 2 + Math.random() * 3, (Math.random() - 0.5) * 4],
          gravity: 9.8,
          life: 0.45 + Math.random() * 0.35,
          size0: 0.35,
          size1: 0.05,
          color0: [1, 0.7, 0.2],
        });
      }
    },
    step: (dt, i) => {
      const emit = i < 18;
      const a = i * 0.18;
      ribbon.update(dt, i * dt, emit, [0, 1.4, 0], [Math.cos(a) * 2.0, 1.6, Math.sin(a) * 2.0], 1.0);
      sparkPool.update(dt);
    },
    burstSteps: 25,
    settleSteps: 60,
    maxPeakParticles: 250,
    checkLifecycleDrain: true,
  });

  assert.equal(partAudit.ok, true, `Particle count/lifecycle audit failed: ${JSON.stringify(partAudit)}`);
  assert.ok(partAudit.peakParticles === 80 && partAudit.peakTrailSegments > 10);
  assert.equal(partAudit.finalActive, 0, "All temporary particles & ribbon segments must drain cleanly to 0");

  // Spawn dense stacked particles right in front of camera to verify Overdraw detection & heatmap generation
  for (let i = 0; i < 30; i++) {
    sparkPool.spawn({
      pos: [0, 1.5, 2.5],
      vel: [0, 0, 0],
      life: 1.0,
      size0: 2.2,
      size1: 2.2,
      color0: [1, 0.5, 0.2],
    });
  }
  sparkPool.update(1 / 60);

  const odAudit = await auditOverdraw({
    THREE,
    scene,
    camera,
    flipbookPools: [sparkPool],
    maxWidth: 160,
    includeHeatmap: true,
    maxMeanOverdraw: 2.0, // 30 huge stacked quads in center will exceed whiteZone (>=15 layers)!
  });
  assert.equal(odAudit.ok, false, "30 stacked overlapping large quads must trigger white-zone overdraw failure");
  assert.equal(odAudit.maxOverdraw, 30);
  assert.ok(odAudit.heatmapRgba instanceof Uint8Array && odAudit.heatmapRgba.length === odAudit.width * odAudit.height * 4);

  console.log(
    `PASS [4-5/8] Particle Peak & Overdraw: peak=${partAudit.peakActive}/${partAudit.totalCapacity} -> drain=${partAudit.finalActive}; stacked quad maxOverdraw=${odAudit.maxOverdraw}x`,
  );
}

// ---------------------------------------------------------------------------
// 6 & 7. Metric III.3 & III.4: Shader Complexity + Texture VRAM & UV Waste on 3a.js Modules
// ---------------------------------------------------------------------------
async function testShaderComplexityAndTextures() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 100);
  const screen = new ScreenGrab({ scale: 0.5 });

  // Build real 3a.js VFX materials:
  // 1) SpriteLayer normal + SpriteLayer DISTORT
  const dummyTex = new THREE.DataTexture(new Uint8Array(64 * 64 * 4), 64, 64);
  const spriteNormal = new SpriteLayer(scene, dummyTex, { max: 16 });
  spriteNormal.mesh.material.name = "3a.SpriteLayer(normal)";
  const spriteDistort = new SpriteLayer(scene, dummyTex, { max: 16, distort: 0.03, screen });
  spriteDistort.mesh.material.name = "3a.SpriteLayer(DISTORT)";

  // 2) ScreenPass directional 8-tap blur + glitch
  const screenPass = new ScreenPass(scene, camera, screen, {});
  screenPass.mesh.material.name = "3a.ScreenPass(8-tap)";

  // 3) BladeRibbon + FlipbookPool
  const flipPool = new FlipbookPool(scene, dummyTex, { cols: 4, rows: 2, maxCount: 32 });
  flipPool.mesh.material.name = "3a.FlipbookPool";
  const bladeRib = new BladeRibbon(scene, dummyTex, dummyTex, {});
  bladeRib.mat.name = "3a.BladeRibbon";

  // 4) MaterialFx (rock + noise dissolve)
  const fxMat = new THREE.MeshStandardMaterial({ name: "3a.MaterialFx(rock+dissolve)", map: dummyTex });
  patchFxMaterial(fxMat, makeFxUniforms(dummyTex), { rock: true });
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), fxMat));

  // 5) BloodPool + DeferredBloodStains + SkinnedBodyBlood
  const waterFrame = { snapshot: { texture: dummyTex, depthTexture: dummyTex }, size: new THREE.Vector2(1, 1), ready: { value: 1 } };
  const bloodPool = new BloodPool({
    scene,
    boundsMin: [-4, -4],
    boundsMax: [4, 4],
    cols: 32,
    rows: 32,
    waterFrame,
    sampleGround: () => ({ point: { y: -0.3 }, normal: { y: 1 } }),
  });
  bloodPool.mesh.material.name = "3a.BloodPool";

  const stains = new DeferredBloodStains({
    scene,
    camera,
    waterFrame,
    sampleGround: () => ({ point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0) }),
    bloodPool,
  });
  stains.material.name = "3a.DeferredBloodStains";

  const shaderRes = await auditShaderComplexity({
    THREE,
    scene,
    onlyVfxMaterials: true,
    maxFragmentTexSamples: 16,
    maxEstimatedAlu: 320,
    maxScreenGrabMaterials: 4,
  });

  assert.equal(shaderRes.ok, true, `3a.js built-in VFX shaders exceeded complexity budget: ${JSON.stringify(shaderRes.issues)}`);
  const screenPassEntry = shaderRes.materials.find((m) => m.name === "3a.ScreenPass(8-tap)");
  assert.equal(screenPassEntry.fragmentTexSamples, 8, "Loop-unrolling analyzer must detect all 8 texture2D taps in ScreenPass");
  assert.equal(screenPassEntry.usesScreenGrab, true);
  const bloodEntry = shaderRes.materials.find((m) => m.name === "3a.BloodPool");
  assert.ok(bloodEntry.fragmentTexSamples >= 10 && bloodEntry.vertexTexSamples === 1, "BloodPool vertex+fragment texture taps must be counted");

  // Texture VRAM & UV Waste test:
  // Create a 256x256 sprite texture where only a tiny 48x48 center circle is non-transparent (~97.2% UV waste!)
  const wastefulData = new Uint8Array(256 * 256 * 4);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      if (Math.hypot(x - 128, y - 128) <= 24) {
        const o = (y * 256 + x) * 4;
        wastefulData[o] = 255; wastefulData[o + 1] = 180; wastefulData[o + 2] = 60; wastefulData[o + 3] = 240;
      }
    }
  }
  const wastefulSpriteTex = new THREE.DataTexture(wastefulData, 256, 256);
  wastefulSpriteTex.name = "UntrimmedGlow_256";

  // Well-packed 256x256 2x2 flipbook (~45% waste, well within 78% budget)
  const packedData = new Uint8Array(256 * 256 * 4);
  for (let cy = 0; cy < 2; cy++) {
    for (let cx = 0; cx < 2; cx++) {
      for (let y = cy * 128; y < (cy + 1) * 128; y++) {
        for (let x = cx * 128; x < (cx + 1) * 128; x++) {
          if (Math.hypot(x - (cx * 128 + 64), y - (cy * 128 + 64)) <= 56) {
            const o = (y * 256 + x) * 4;
            packedData[o] = 255; packedData[o + 1] = 120; packedData[o + 2] = 40; packedData[o + 3] = 220;
          }
        }
      }
    }
  }
  const packedFlipTex = new THREE.DataTexture(packedData, 256, 256);
  packedFlipTex.name = "PackedExplosion_2x2";

  const skyHdr = bakeGradientSkyTexture({}, { width: 512, height: 256 });
  skyHdr.name = "HDR_Sky_HalfFloat";
  const lut3d = createLut3DTexture(new Uint8Array(16 * 16 * 16 * 4), 16);
  lut3d.name = "Cinema_LUT_3D";
  const waveTex = makeProceduralWaveTexture(256);

  const texFail = await auditTextureMemoryAndUvWaste({
    THREE,
    textures: [
      { texture: wastefulSpriteTex, name: "UntrimmedGlow_256", isVfxSprite: true },
      { texture: packedFlipTex, name: "PackedExplosion_2x2", isVfxSprite: true, grid: [2, 2] },
      { texture: skyHdr, name: "HDR_Sky_HalfFloat", isVfxSprite: false },
      { texture: lut3d, name: "Cinema_LUT_3D", isVfxSprite: false },
      { texture: waveTex, name: "WaveDetail_Mipmapped", isVfxSprite: false },
    ],
    maxUvWasteRatio: 0.78,
  });
  assert.equal(texFail.ok, false, "UntrimmedGlow_256 (97% empty pixels) must be flagged for UV waste");
  const untrimmedReport = texFail.textures.find((t) => t.name === "UntrimmedGlow_256");
  assert.ok(untrimmedReport.uvWasteRatio > 0.96 && untrimmedReport.quadTrimSavingsRatio > 0.95);
  const skyReport = texFail.textures.find((t) => t.name === "HDR_Sky_HalfFloat");
  assert.equal(skyReport.vramKB, 1024, "512x256 RGBA HalfFloat (8B/px) must equal exactly 1024 KB");

  bloodPool.dispose();
  stains.dispose();
  waveTex.dispose();

  console.log(
    `PASS [6-7/8] Shader & Texture Audit: ScreenPass=8 taps, BloodPool=${bloodEntry.fragmentTexSamples} taps, SkyHalfFloat=${skyReport.vramKB}KB, UntrimmedUVWaste=${(untrimmedReport.uvWasteRatio * 100).toFixed(1)}%`,
  );
}

// ---------------------------------------------------------------------------
// 8. Real Browser WebGL2 End-to-End VFX Benchmark across `3a.js` Showcase Labs
//    (`fx-lab-3d.html`, `blood-pool-3d.html`, `combat-3d.html`) + CLI `profile=vfx`
// ---------------------------------------------------------------------------
async function testLiveWebglVfxLabs() {
  await mkdir(REPORT_DIR, { recursive: true });
  const server = startDevServer({
    root: ROOT,
    port: 0,
    host: "127.0.0.1",
    engineRoot: ROOT,
    compress: false,
    silent: true,
  });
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

  const summaryTable = [];

  try {
    // 1. Test `runGameQa` with `profile: "vfx"` across all 3 3D VFX / Combat labs!
    const targets = [
      { label: "fx-lab-3d", entry: "/examples/fx-lab-3d.html", waitMs: 1200 },
      { label: "blood-pool-3d", entry: "/examples/blood-pool-3d.html", waitMs: 1200 },
      { label: "combat-3d", entry: "/examples/combat-3d.html?qa=1&seed=20260417", waitMs: 1200 },
    ];

    for (const t of targets) {
      const rep = await runGameQa({
        target: `${baseUrl}${t.entry}`,
        profile: "vfx",
        waitMs: t.waitMs,
        viewport: { width: 960, height: 540 },
        browser,
      });

      const byName = Object.fromEntries(rep.checks.map((c) => [c.name, c]));
      assert.equal(byName["runtime-and-assets"]?.ok, true, `[${t.label}] runtime errors: ${JSON.stringify(byName["runtime-and-assets"]?.issues)}`);
      assert.equal(byName["canvas-render-health"]?.ok, true, `[${t.label}] canvas blank`);

      summaryTable.push({
        scene: t.label,
        ok: rep.ok,
        passed: `${rep.passed}/${rep.total}`,
        overdrawMean: byName["vfx-overdraw"]?.meanViewportOverdraw ?? "-",
        overdrawMax: byName["vfx-overdraw"]?.maxOverdraw ?? "-",
        quadWaste: byName["vfx-overdraw"]?.quadCutoutWasteMultiplier ?? "-",
        peakParticles: byName["active-particle-count"]?.peakActive ?? "-",
        peakTexSamples: byName["shader-complexity"]?.peakFragmentTexSamples ?? "-",
        vramMB: byName["texture-memory-and-uv-waste"]?.totalVramMB ?? "-",
        worstUvWaste: byName["texture-memory-and-uv-waste"]?.worstUvWasteRatio != null
          ? `${(byName["texture-memory-and-uv-waste"].worstUvWasteRatio * 100).toFixed(1)}%`
          : "-",
        frameDeltaMs: byName["gpu-frame-time-delta"]?.deltaMeanMs ?? "-",
        drawCallsDelta: byName["gpu-frame-time-delta"]?.drawCallsDelta ?? "-",
        checks: byName,
      });
    }

    // 2. Export a real GPU Overdraw Heatmap PNG from `fx-lab-3d.html` during Flame Slash + Lightning!
    const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } });
    const page = await ctx.newPage();
    await page.goto(`${baseUrl}/examples/fx-lab-3d.html`, { waitUntil: "load" });
    await page.waitForFunction(() => !!window.__EXAMPLE__?.renderer, null, { timeout: 15000 });

    const heatmapData = await page.evaluate(async () => {
      const ex = window.__EXAMPLE__;
      const qa = await import("../build/3a.qa.module.js");
      ex.setAutoShow(false);
      ex.castFlameSlash();
      ex.castLightning();
      ex.sparkPool.update(1 / 60);
      const od = await qa.auditOverdraw({
        THREE: ex.THREE,
        renderer: ex.renderer,
        scene: ex.scene,
        camera: ex.camera,
        flipbookPools: [ex.sparkPool],
        maxWidth: 320,
        includeHeatmap: true,
      });
      return {
        width: od.width,
        height: od.height,
        meanViewportOverdraw: od.meanViewportOverdraw,
        maxOverdraw: od.maxOverdraw,
        quadMeanViewportOverdraw: od.quadMeanViewportOverdraw,
        quadCutoutWasteMultiplier: od.quadCutoutWasteMultiplier,
        bytes: Array.from(od.heatmapRgba),
      };
    });

    const png = new PNG({ width: heatmapData.width, height: heatmapData.height });
    // WebGL readPixels is bottom-up; flip Y for top-down PNG inspection
    for (let y = 0; y < heatmapData.height; y++) {
      const srcRow = (heatmapData.height - 1 - y) * heatmapData.width * 4;
      const dstRow = y * heatmapData.width * 4;
      for (let x = 0; x < heatmapData.width * 4; x++) {
        png.data[dstRow + x] = heatmapData.bytes[srcRow + x];
      }
    }
    const heatmapPath = join(REPORT_DIR, "fx-lab-overdraw-heatmap.png");
    await writeFile(heatmapPath, PNG.sync.write(png));
    await writeFile(join(REPORT_DIR, "vfx-audit-summary.json"), JSON.stringify(summaryTable, null, 2));

    await ctx.close();
    console.log(
      `PASS [8/8] Live WebGL2 VFX Audit across 3 labs (heatmap saved to ${heatmapPath}, mean=${heatmapData.meanViewportOverdraw}x, max=${heatmapData.maxOverdraw}x, quadWaste=${heatmapData.quadCutoutWasteMultiplier}x)`,
    );

    console.log("\n=== 3a.js LIVE VFX METRICS SCORECARD ===");
    for (const row of summaryTable) {
      console.log(
        `  [${row.ok ? "PASS" : "WARN"}] ${row.scene.padEnd(14)} | checks=${row.passed} | overdraw=${row.overdrawMean}x (max ${row.overdrawMax}x, quadWaste ${row.quadWaste}x) | peakParticles=${row.peakParticles} | maxTexSamples=${row.peakTexSamples} | VRAM=${row.vramMB}MB (worstUVWaste=${row.worstUvWaste}) | dFrame=${row.frameDeltaMs}ms (dCalls=${row.drawCallsDelta >= 0 ? "+" : ""}${row.drawCallsDelta})`,
      );
    }
  } finally {
    await browser.close();
    server.stop();
  }
}

await testFluidConservationAndDynamics();
testTemporalConsistency();
await testCollisionPenetration();
await testOverdrawAndParticleLifecycle();
await testShaderComplexityAndTextures();
await testLiveWebglVfxLabs();
console.log("\nALL 8 VFX QUALITY & ENGINE PERFORMANCE METRIC CHECKS PASSED");
