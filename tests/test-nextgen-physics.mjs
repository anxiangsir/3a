// Rigorous invariant, extreme mass-ratio, zero-penetration, coarse-dt stability, and WebGL2 E2E test suite
// for 3a.js's Next-Gen Physics Kernel (`AvbdRigidWorld`, `VbdOgcCloth`, `FlipFluid` ST-FLIP coupling).
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as THREE from "three";
import { chromium } from "playwright-core";

import {
  AvbdRigidWorld,
  AvbdRagdollBridge,
  DynamicBvhBroadphase,
  ConvexPolyhedron3D,
  gjkIntersect3D,
  epaPenetration3D,
  shatterConvexVoronoi3D,
  createCapeMeshCloth,
  createRopeChainCloth,
  FlipFluid,
  radixSortSplatsBackToFront,
  parseSplatBinaryBuffer,
  evalSphericalGaussian,
  sgInnerProduct,
  sgIrradianceFitted,
  sgSpecularGgx,
  fitSphericalGaussianProbe,
} from "../build/3a.3d.module.js";
import {
  createDeterministicRng,
  computeRelMse,
  computeLdrFlip,
  computeHdrFlip,
  buildFlipMagmaHeatmapRgba,
} from "../build/3a.qa.module.js";
import {
  encodeParametricRgbvLightmap,
  optimizePointLightsClassical,
  packTrimmedFlipbookAtlas,
} from "../packages/optimize/index.js";
import { startDevServer } from "../scripts/cli-tools.mjs";
import { findChromeExecutable, runGameQa } from "../scripts/qa-runner.mjs";

const ROOT = join(import.meta.dir, "..");
const OUT_DIR = "/tmp/opencode/3a-physics-audit";

// ---------------------------------------------------------------------------
// 1. Dynamic BVH Broadphase Exactness + AVBD 1000:1 Mass Ratio Chain & Stack
// ---------------------------------------------------------------------------
function testAvbdExtremeMassRatio() {
  // 1a. Verify DynamicBvhBroadphase matches exact O(N^2) brute-force overlap pairs
  const worldBvh = new AvbdRigidWorld();
  for (let i = 0; i < 60; i++) {
    worldBvh.addBody({
      shape: i % 2 === 0 ? "box" : "sphere",
      position: [Math.sin(i * 1.7) * 6, 1 + (i % 5) * 0.6, Math.cos(i * 2.3) * 6],
      halfExtents: [0.45, 0.45, 0.45],
      radius: 0.5,
      mass: i % 7 === 0 ? 0 : 1,
    });
  }
  worldBvh.broadphase.build(worldBvh.bodies);
  const bvhPairs = worldBvh.broadphase.queryOverlappingPairs(worldBvh.bodies, []);
  const bvhSet = new Set();
  for (let k = 0; k < bvhPairs.length; k += 2) bvhSet.add(`${bvhPairs[k]}:${bvhPairs[k + 1]}`);

  for (let i = 0; i < worldBvh.bodies.length; i++) {
    for (let j = i + 1; j < worldBvh.bodies.length; j++) {
      const a = worldBvh.bodies[i], b = worldBvh.bodies[j];
      if (a.invMass <= 0 && b.invMass <= 0) continue;
      const exactOverlap =
        a.aabbMaxX >= b.aabbMinX && a.aabbMinX <= b.aabbMaxX &&
        a.aabbMaxY >= b.aabbMinY && a.aabbMinY <= b.aabbMaxY &&
        a.aabbMaxZ >= b.aabbMinZ && a.aabbMinZ <= b.aabbMaxZ;
      if (exactOverlap) {
        assert.equal(bvhSet.has(`${i}:${j}`), true, `BVH missed overlapping pair ${i}:${j}`);
      }
    }
  }

  // 1b. 1000:1 Mass-Ratio Chain: Five 1.0 kg links holding a 1000.0 kg wrecking ball swinging!
  const chainWorld = new AvbdRigidWorld({ iterations: 18, postStabilizeIterations: 2 });
  const linkCount = 5;
  const linkLen = 0.5;
  let prev = null;
  for (let i = 0; i < linkCount; i++) {
    const link = chainWorld.addBody({
      shape: "box",
      position: [0.2 * (i + 1), 6.0 - (i + 0.5) * linkLen, 0],
      halfExtents: [0.08, linkLen * 0.5, 0.08],
      mass: 1.0, // 1 kg!
      collisionGroup: 2,
      collisionMask: 1,
    });
    if (i === 0) {
      chainWorld.addJoint({ bodyA: link, bodyB: null, anchorA: [0, linkLen * 0.5, 0], anchorB: [0, 6.0, 0] });
    } else {
      chainWorld.addJoint({ bodyA: prev, bodyB: link, anchorA: [0, -linkLen * 0.5, 0], anchorB: [0, linkLen * 0.5, 0] });
    }
    prev = link;
  }
  const heavyBall = chainWorld.addBody({
    shape: "sphere",
    position: [0.2 * (linkCount + 1), 6.0 - linkCount * linkLen - 0.6, 0],
    radius: 0.6,
    mass: 1000.0, // 1000 kg!
  });
  chainWorld.addJoint({ bodyA: prev, bodyB: heavyBall, anchorA: [0, -linkLen * 0.5, 0], anchorB: [0, 0.6, 0] });
  chainWorld.applyImpulse(heavyBall, 6000, 0, 0);

  for (let s = 0; s < 240; s++) chainWorld.step(1 / 60);
  const chainDiag = chainWorld.diagnostics();
  assert.equal(chainDiag.hasNaN, false, "AVBD 1000:1 chain produced NaN");
  assert.ok(heavyBall.py > 2.4, `1000kg wrecking ball should stay suspended ~2.9m above floor, got y=${heavyBall.py}`);
  assert.ok(chainDiag.maxJointError < 0.025, `1000:1 chain stretched too much: ${chainDiag.maxJointError}m`);

  // 1c. 1000:1 Heavy Stack: Three 1.0 kg crates supporting a 1000.0 kg iron block!
  const stackWorld = new AvbdRigidWorld({ iterations: 18, postStabilizeIterations: 3 });
  const boxes = [];
  for (let i = 0; i < 3; i++) {
    boxes.push(
      stackWorld.addBody({
        shape: "box",
        position: [0, 0.25 + i * 0.501, 0],
        halfExtents: [0.45, 0.25, 0.45],
        mass: 1.0, // 1 kg!
        friction: 0.8,
      }),
    );
  }
  const anvil = stackWorld.addBody({
    shape: "box",
    position: [0, 1.505 + 0.35, 0],
    halfExtents: [0.55, 0.35, 0.55],
    mass: 1000.0, // 1000 kg!
    friction: 0.8,
  });

  const t0 = performance.now();
  for (let s = 0; s < 180; s++) stackWorld.step(1 / 60);
  const stackMs = performance.now() - t0;
  const stackDiag = stackWorld.diagnostics();

  assert.equal(stackDiag.hasNaN, false, "AVBD 1000:1 stack produced NaN");
  assert.ok(boxes[0].py > 0.21, `Bottom 1kg crate collapsed under 1000kg anvil: py=${boxes[0].py}`);
  assert.ok(anvil.py > 1.68, `1000kg anvil sank through 1kg stack: py=${anvil.py}`);

  console.log(
    `PASS [1/4] AVBD 1000:1 Chain & Stack: chainErr=${(chainDiag.maxJointError * 1000).toFixed(2)}mm, ballY=${heavyBall.py.toFixed(2)}m, anvilY=${anvil.py.toFixed(2)}m (${stackMs.toFixed(1)}ms / 180 steps)`,
  );
}

// ---------------------------------------------------------------------------
// 2. VBD + OGC Zero-Penetration Cape & Rope under 28 m/s Dash + Sweeping Polearm
// ---------------------------------------------------------------------------
function testVbdOgcZeroPenetration() {
  const { cloth: cape, cols } = createCapeMeshCloth({
    cols: 15,
    rows: 18,
    origin: [0, 1.58, -0.16],
    iterations: 8,
    substeps: 3,
    contactOffset: 0.025,
    ogcShellMargin: 0.038,
    groundY: 0,
  });
  const rope = createRopeChainCloth({
    segments: 18,
    start: [0.8, 1.3, 0],
    end: [0.8, 0.3, -0.8],
    iterations: 8,
    substeps: 3,
    contactOffset: 0.022,
    groundY: 0,
  });

  for (const s of [cape, rope]) {
    s.addCapsuleCollider({ id: "torso", a: [0, 0.95, 0], b: [0, 1.55, 0], radius: 0.30 });
    s.addCapsuleCollider({ id: "thighL", a: [-0.18, 0.32, 0], b: [-0.18, 0.85, 0], radius: 0.17 });
    s.addCapsuleCollider({ id: "thighR", a: [0.18, 0.32, 0], b: [0.18, 0.85, 0], radius: 0.17 });
    s.addCapsuleCollider({ id: "weapon", a: [-0.9, 1.2, -0.3], b: [0.9, 1.2, -0.3], radius: 0.11 });
  }

  let heroZ = 0;
  let worstPen = 0;
  let totalPenVerts = 0;
  const dt = 1 / 60;

  const t0 = performance.now();
  for (let frame = 0; frame < 180; frame++) {
    // Extreme violent dash: +28 m/s forward -> instant hard stop -> -16 m/s backstep!
    const vz = frame < 40 ? 28.0 : frame < 60 ? 0.0 : frame < 100 ? -16.0 : Math.sin(frame * 0.25) * 12.0;
    heroZ += vz * dt;
    const stride = Math.sin(frame * 0.35) * 0.36;
    const wAng = frame * 0.28;

    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      cape.movePin(c, (u - 0.5) * 0.64, 1.58, heroZ - 0.16);
    }
    const wA = [Math.cos(wAng) * -0.95, 1.15, heroZ + Math.sin(wAng) * -0.95];
    const wB = [Math.cos(wAng) * 0.95, 1.22, heroZ + Math.sin(wAng) * 0.95];
    rope.movePin(0, wB[0], wB[1], wB[2]);

    for (const s of [cape, rope]) {
      s.updateCollider("torso", [0, 0.95, heroZ], [0, 1.55, heroZ]);
      s.updateCollider("thighL", [-0.18, 0.32, heroZ + stride], [-0.18, 0.85, heroZ]);
      s.updateCollider("thighR", [0.18, 0.32, heroZ - stride], [0.18, 0.85, heroZ]);
      s.updateCollider("weapon", wA, wB);
      s.step(dt);
    }

    const pCape = cape.measurePenetration();
    const pRope = rope.measurePenetration();
    assert.equal(pCape.hasNaN || pRope.hasNaN, false, "VBD+OGC produced NaN");
    totalPenVerts += pCape.penetratingVertices + pRope.penetratingVertices;
    worstPen = Math.max(worstPen, pCape.maxCorePenetration, pRope.maxCorePenetration);
  }
  const elapsedMs = performance.now() - t0;

  assert.equal(totalPenVerts, 0, `Expected strictly 0 penetrating cloth/rope vertices across 180 violent dash frames, got ${totalPenVerts}`);
  assert.equal(worstPen, 0);

  console.log(
    `PASS [2/4] VBD + OGC 28m/s Dash & Weapon Sweep: 0/${cape.vertexCount * 180} penetrations, maxDepth=0.000mm (${(elapsedMs / 180).toFixed(2)}ms/frame)`,
  );
}

// ---------------------------------------------------------------------------
// 3. FlipFluid ST-FLIP Coarse Large-Step (`dt = 0.05s` / 20Hz) Stability & Two-Way Buoyancy Coupling
// ---------------------------------------------------------------------------
function testFlipFluidLargeStepAndCoupling() {
  const fluid = FlipFluid.fromBounds({
    boundsMin: [-4, 0, -2.5],
    boundsMax: [4, 5.0, 2.5],
    cellSize: 0.36,
    maxParticles: 16000,
    method: "stflip",
    fluidDensity: 1000,
    rng: createDeterministicRng(20260417),
  });
  fluid.addParticleBox([-3.8, 0.1, -2.3], [1.8, 2.7, 2.3]);
  const spawned = fluid.count;
  assert.ok(spawned > 900);
  assert.equal(fluid.stats.droppedParticles, 0);

  const rWorld = new AvbdRigidWorld({ groundY: 0, iterations: 12 });
  rWorld.addBody({ shape: "box", position: [-4.3, 2.5, 0], halfExtents: [0.3, 2.8, 2.8], mass: 0 });
  rWorld.addBody({ shape: "box", position: [4.3, 2.5, 0], halfExtents: [0.3, 2.8, 2.8], mass: 0 });
  rWorld.addBody({ shape: "box", position: [0, 2.5, -2.8], halfExtents: [4.5, 2.8, 0.3], mass: 0 });
  rWorld.addBody({ shape: "box", position: [0, 2.5, 2.8], halfExtents: [4.5, 2.8, 0.3], mass: 0 });
  const woodCrate = rWorld.addBody({
    shape: "box",
    position: [-1.0, 0.55, 0], // starts deep underwater — must float up!
    halfExtents: [0.38, 0.25, 0.38],
    mass: 38, // buoyant!
    linearDamping: 0.4,
  });
  const ironBall = rWorld.addBody({
    shape: "sphere",
    position: [0.5, 3.6, 0], // starts in air — must splash & sink to bottom!
    radius: 0.48,
    mass: 1600, // realistic dense granite/iron boulder (> 3400 kg/m^3 >> 1000 kg/m^3 water)!
  });

  // Violent wave impulse + 90 coarse 50ms (`20Hz`) steps!
  fluid.applyWaveImpulse([-2.5, 1.0, 0], [14.0, 7.5, 0], 2.2);
  // The impulse itself paints foam (<= 0.65, decaying at 1.4/s): after 1 s it is below the 0.25 counting
  // threshold, so `peakFoamLate` only counts whitecaps the solver spawns from fast surface particles.
  let peakFoam = 0;
  let peakFoamLate = 0;
  // Energy bound: the crate may only rise as high as the water it rides could throw it. `waterApex` is the highest
  // ballistic apex y + max(v_y, 0)² / 2g of any particle within 1.5 m of the crate over the run.
  const G = 9.81;
  let waterApex = 0;
  let crateTop = -Infinity;
  const t0 = performance.now();
  for (let step = 0; step < 90; step++) {
    fluid.step(0.05, { rigidWorld: rWorld });
    const P = fluid.positions, V = fluid.velocities;
    for (let p = 0; p < fluid.count; p++) {
      const dx = P[p * 3] - woodCrate.px, dy = P[p * 3 + 1] - woodCrate.py, dz = P[p * 3 + 2] - woodCrate.pz;
      if (dx * dx + dy * dy + dz * dz > 2.25) continue;
      const vy = V[p * 3 + 1];
      const apex = P[p * 3 + 1] + (vy > 0 ? (vy * vy) / (2 * G) : 0);
      if (apex > waterApex) waterApex = apex;
    }
    rWorld.step(0.05);
    crateTop = Math.max(crateTop, woodCrate.py - woodCrate.hy);
    const d = fluid.diagnostics();
    if (d.foamParticles > peakFoam) peakFoam = d.foamParticles;
    if (step >= 20 && d.foamParticles > peakFoamLate) peakFoamLate = d.foamParticles;
    assert.equal(d.hasNaN, false, `FlipFluid (ST-FLIP) blew up at coarse 50ms step #${step}`);
    assert.equal(d.outOfBounds, 0, `Particles escaped tank bounds at step #${step}`);
  }
  const elapsedMs = performance.now() - t0;
  const finalDiag = fluid.diagnostics();

  assert.equal(finalDiag.particleCount, spawned, "FlipFluid must strictly conserve particle count");
  assert.ok(peakFoamLate > 15, `Expected breaking wave crests to spawn whitecap foam after the impulse foam decayed, got ${peakFoamLate}`);
  assert.ok(woodCrate.py - woodCrate.hy > 0.20, `Submerged 38kg wooden crate should float clear off floor via buoyancy, got y=${woodCrate.py}`);
  assert.ok(ironBall.py - ironBall.radius < 0.05, `1600kg iron boulder should sink onto tank floor, got y=${ironBall.py}`);
  assert.ok(crateTop <= waterApex, `Crate bottom peaked at ${crateTop.toFixed(2)} m, above the ballistic apex ${waterApex.toFixed(2)} m of the water around it (coupling injects energy)`);

  console.log(
    `PASS [3/6] FlipFluid ST-FLIP 50ms Large-Step & Two-Way Coupling: ${spawned} particles conserved, peakFoam=${peakFoam} (solver-spawned after 1 s: ${peakFoamLate}), crateFloatY=${woodCrate.py.toFixed(2)}m (peak bottom ${crateTop.toFixed(2)} m ≤ nearby-water ballistic apex ${waterApex.toFixed(2)} m), ironSinkY=${ironBall.py.toFixed(2)}m (${(elapsedMs / 90).toFixed(2)}ms/step)`,
  );
  testFlipFluidBuoyancyTorque();
  testFlipFluidConvexHull();
}

// A light tilted plank rights itself through the buoyancy torque (centre of buoyancy ≠ centre of mass); with the torque
// disabled (control) it keeps its tilt.
function testFlipFluidBuoyancyTorque() {
  const run = (buoyancyTorque) => {
    const fluid = FlipFluid.fromBounds({ boundsMin: [-1.6, 0, -1.0], boundsMax: [1.6, 2.0, 1.0], cellSize: 0.2, maxParticles: 8000, method: "stflip", buoyancyTorque, rng: createDeterministicRng(9) });
    fluid.addParticleBox([-1.6, 0, -1.0], [1.6, 1.0, 1.0]);
    const world = new AvbdRigidWorld({ groundY: 0, iterations: 12 });
    const a = (35 * Math.PI) / 180;
    const plank = world.addBody({ shape: "box", position: [0, 1.05, 0], quaternion: [Math.sin(a / 2), 0, 0, Math.cos(a / 2)], halfExtents: [0.6, 0.1, 0.25], mass: 36 });
    const tilt = () => (Math.acos(Math.min(1, Math.abs(plank.axes[4]))) * 180) / Math.PI;
    let late = 0, n = 0;
    for (let step = 0; step < 100; step++) {
      fluid.step(0.05, { rigidWorld: world });
      world.step(0.05);
      if (step >= 70) { late += tilt(); n++; } // mean tilt over t = 3.5 … 5 s (FLIP surface noise rocks it by a few °)
    }
    return late / n;
  };
  const withTorque = run(true);
  const control = run(false);
  assert.ok(withTorque < 8, `Tilted plank should right itself to near-flat (mean tilt < 8° over 3.5–5 s), got ${withTorque.toFixed(1)}°`);
  assert.ok(control > 25, `Control without buoyancy torque should stay tilted (> 25°), got ${control.toFixed(1)}°`);
  console.log(`PASS [3b/6] FlipFluid buoyancy torque: 35° plank (ρ = 300 kg/m³) mean tilt over 3.5–5 s ${withTorque.toFixed(1)}° vs control without torque ${control.toFixed(1)}°`);
}

// A rotated tetrahedral convex hull in the water: rasterised solid cells match the hull volume and no particle stays
// inside the exact hull, while particles in the hull's bounding box but outside the hull are left alone.
function testFlipFluidConvexHull() {
  const fluid = FlipFluid.fromBounds({ boundsMin: [-1.2, 0, -1.2], boundsMax: [1.2, 2.0, 1.2], cellSize: 0.1, maxParticles: 70000, method: "stflip", rng: createDeterministicRng(3) });
  fluid.addParticleBox([-1.2, 0, -1.2], [1.2, 1.4, 1.2]);
  const hull = new ConvexPolyhedron3D([0.55, 0.5, 0.45, -0.55, -0.5, 0.45, -0.55, 0.5, -0.45, 0.55, -0.5, -0.45], [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]]);
  hull.recenterToCentroid();
  const world = new AvbdRigidWorld({ groundY: 0, iterations: 8 });
  const qn = Math.hypot(0.3, 0.5, 0.2, 0.8);
  const body = world.addBody({ shape: "convex", convexHull: hull, position: [0.05, 0.7, -0.03], quaternion: [0.3 / qn, 0.5 / qn, 0.2 / qn, 0.8 / qn], mass: 400 });
  fluid.step(1 / 60, { rigidWorld: world });
  const R = body.axes, N = hull.faceNormals, D = hull.facePlaneD, he = hull.halfExtents;
  let inside = 0, inBoxOutsideHull = 0;
  for (let p = 0; p < fluid.count; p++) {
    const dx = fluid.positions[p * 3] - body.px, dy = fluid.positions[p * 3 + 1] - body.py, dz = fluid.positions[p * 3 + 2] - body.pz;
    const lx = dx * R[0] + dy * R[1] + dz * R[2], ly = dx * R[3] + dy * R[4] + dz * R[5], lz = dx * R[6] + dy * R[7] + dz * R[8];
    let maxDist = -Infinity;
    for (let f = 0; f < D.length; f++) maxDist = Math.max(maxDist, N[f * 3] * lx + N[f * 3 + 1] * ly + N[f * 3 + 2] * lz - D[f]);
    if (maxDist < 0) inside++;
    else if (Math.abs(lx) <= he[0] && Math.abs(ly) <= he[1] && Math.abs(lz) <= he[2]) inBoxOutsideHull++;
  }
  const bodyIndex = world.bodies.indexOf(body);
  let cells = 0;
  for (let c = 0; c < fluid.cellCount; c++) if (fluid.cellBody[c] === bodyIndex) cells++;
  const solidVolume = cells * fluid.dx ** 3;
  const boxVolume = 8 * he[0] * he[1] * he[2];
  const err = Math.abs(solidVolume / hull.volume - 1);
  assert.equal(inside, 0, `${inside} particles left inside the convex hull after push-out`);
  assert.ok(inBoxOutsideHull > 1000, `particles in the hull's bounding box but outside the hull must stay (got ${inBoxOutsideHull})`);
  assert.ok(err < 0.1, `solid-cell volume ${solidVolume.toFixed(4)} m³ vs hull ${hull.volume.toFixed(4)} m³ (error ${(err * 100).toFixed(1)}%)`);
  assert.ok(Math.abs(boxVolume / hull.volume - 1) > 0.1, "AABB control must miss the hull volume tolerance");
  console.log(
    `PASS [3c/6] FlipFluid exact convex hull: solid cells ${solidVolume.toFixed(4)} m³ vs hull ${hull.volume.toFixed(4)} m³ (${(err * 100).toFixed(1)}% < 10%; AABB control ${boxVolume.toFixed(4)} m³, ${((boxVolume / hull.volume - 1) * 100).toFixed(0)}%), 0/${fluid.count} particles inside, ${inBoxOutsideHull} kept in the AABB outside the hull`,
  );
}

// ---------------------------------------------------------------------------
// 4. GJK+EPA + 3D Voronoi Volume Conservation + Ragdoll Swing-Twist + D2 Anderson
// ---------------------------------------------------------------------------
function testGjkEpaVoronoiRagdollAndAnderson() {
  // 4a. Exact 3D Voronoi Shattering: total volume of convex shards MUST equal intact pillar volume!
  const pillarHull = ConvexPolyhedron3D.fromCylinder(0.6, 0.7, 3.0, 10);
  const origVol = pillarHull.volume;
  const shards = shatterConvexVoronoi3D(pillarHull, {
    shardCount: 16,
    impactPoint: [0.3, 0.1, 0.2],
    rng: createDeterministicRng(777),
  });
  assert.ok(shards.length >= 12, `Expected >=12 Voronoi shards, got ${shards.length}`);
  const shardVolSum = shards.reduce((acc, s) => acc + s.volume, 0);
  const volRelErr = Math.abs(shardVolSum - origVol) / origVol;
  assert.ok(volRelErr < 1e-4, `Voronoi fracture must conserve volume (relErr=${volRelErr})`);

  // 4b. GJK + EPA exact penetration depth & normal between overlapping convex polyhedra
  const gjkWorld = new AvbdRigidWorld({ iterations: 16 });
  const hA = ConvexPolyhedron3D.fromBox(0.5, 0.5, 0.5);
  const hB = ConvexPolyhedron3D.fromCylinder(0.4, 0.4, 0.8, 8);
  const bA = gjkWorld.addBody({ shape: "convex", convexHull: hA, position: [0, 0.5, 0], mass: 0 });
  const bB = gjkWorld.addBody({ shape: "convex", convexHull: hB, position: [0, 1.32, 0], mass: 5 }); // overlaps by 0.08m!
  const gjkHit = gjkIntersect3D(bA, bB);
  assert.equal(gjkHit.hit, true, "GJK must detect overlapping convex box + cylinder");
  const epa = epaPenetration3D(gjkHit.simplex, bA, bB);
  assert.ok(epa && Math.abs(epa.penetration - 0.08) < 0.015 && epa.ny > 0.98, `EPA expected ~0.08m +Y, got ${JSON.stringify(epa)}`);

  // Step real-time Voronoi pillar shatter + 11-body Ragdoll knockout in AvbdRigidWorld
  const ragWorld = new AvbdRigidWorld({ iterations: 16, postStabilizeIterations: 2 });
  const targetPillar = ragWorld.addBody({ shape: "convex", convexHull: ConvexPolyhedron3D.fromBox(0.45, 1.2, 0.45), position: [-1.2, 1.2, 0], mass: 180 });
  const spawnedBodies = ragWorld.shatterBodyVoronoi(targetPillar, {
    impactWorldPoint: [-0.8, 1.2, 0],
    shardCount: 10,
    blastSpeed: 3.5,
    rng: createDeterministicRng(99),
  });
  assert.ok(spawnedBodies.length >= 8 && targetPillar.disabled === true);

  const ragdoll = new AvbdRagdollBridge(ragWorld, { origin: [1.0, 0.05, 0], motorStiffness: 140 });
  ragdoll.applyCombatHit("chest", [120, 140, -260], { goLimp: true });
  for (let i = 0; i < 90; i++) ragWorld.step(1 / 60);
  const ragDiag = ragWorld.diagnostics();
  assert.equal(ragDiag.hasNaN, false, "Ragdoll + Voronoi convex shards produced NaN");
  assert.ok(ragdoll.parts.head.py > 0.08, "Ragdoll head must stay above ground y=0");

  // 4c. D2 periodic Anderson acceleration (`VbdAccelerator`, Chebyshev + Anderson m = 2): lower variational energy
  //     than unaccelerated VBD at the same perturbation and iteration count.
  const makeTestSheet = (accelerate) =>
    createCapeMeshCloth({
      cols: 12,
      rows: 12,
      structuralStiffness: 2800,
      iterations: 9,
      substeps: 1,
      enableGround: false,
      acceleration: accelerate ? { mode: "paa", window: 2, period: 6, rho: 0.9 } : null,
    }).cloth;

  const plainCloth = makeTestSheet(false);
  const aaCloth = makeTestSheet(true);
  for (const c of [plainCloth, aaCloth]) {
    // Displace bottom row sharply to excite global low-frequency elastic mode
    for (let k = c.vertexCount - 12; k < c.vertexCount; k++) c.pos[k * 3 + 2] -= 0.45;
    c.step(1 / 60);
  }
  const ePlain = plainCloth.variationalEnergy(plainCloth.pos, 1 / 60);
  const eAnderson = aaCloth.variationalEnergy(aaCloth.pos, 1 / 60);
  assert.ok(eAnderson < ePlain, `D2 Periodic Anderson (${eAnderson.toFixed(4)}) should achieve lower variational energy than plain VBD (${ePlain.toFixed(4)})`);

  console.log(
    `PASS [4/6] GJK/EPA + Voronoi (volErr=${(volRelErr * 100).toFixed(5)}%) + 11-Body Ragdoll + D2 Anderson (E=${ePlain.toFixed(3)}->${eAnderson.toFixed(3)})`,
  );
}

// ---------------------------------------------------------------------------
// 5. Classical Graphics & Optimizers: 3DGS Radix Sort, SG GI, RGBV Lightmap,
//    LightOpt NNLS, Flipbook Atlas Trimmer & NVIDIA LDR/HDR-FLIP
// ---------------------------------------------------------------------------
function testClassicalGraphicsAndFlipMetrics() {
  // 5a. BS1 16-bit Counting Radix Sort back-to-front monotonic depth verification (10,000 splats)
  const rng = createDeterministicRng(12345);
  const N = 10000;
  const centers4 = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    centers4[i * 4] = (rng() - 0.5) * 40;
    centers4[i * 4 + 1] = (rng() - 0.5) * 40;
    centers4[i * 4 + 2] = -1 - rng() * 90;
    centers4[i * 4 + 3] = 0.8;
  }
  const identityView = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const order = radixSortSplatsBackToFront(
    centers4, N, identityView,
    new Uint16Array(N), new Int32Array(N), new Float32Array(N), new Int32Array(256),
  );
  for (let i = 1; i < N; i++) {
    const prevDist = -centers4[(order[i - 1] | 0) * 4 + 2];
    const currDist = -centers4[(order[i] | 0) * 4 + 2];
    // 16-bit quantization tolerance over 90m range is 90 / 65535 = 0.0014m
    assert.ok(prevDist + 0.003 >= currDist, `Radix sort back-to-front order violated at ${i}: ${prevDist} < ${currDist}`);
  }

  // Verify `.splat` 32-byte binary parser
  const rawSplat = new ArrayBuffer(64);
  const f32 = new Float32Array(rawSplat);
  const u8 = new Uint8Array(rawSplat);
  f32[0] = 1.5; f32[1] = 2.5; f32[2] = -3.5; f32[3] = 0.2; f32[4] = 0.3; f32[5] = 0.4;
  u8[24] = 255; u8[25] = 128; u8[26] = 64; u8[27] = 200;
  u8[28] = 255; u8[29] = 128; u8[30] = 128; u8[31] = 128;
  const parsed = parseSplatBinaryBuffer(rawSplat);
  assert.equal(parsed.count, 2);
  assert.ok(Math.abs(parsed.centersOpacity[0] - 1.5) < 1e-6 && Math.abs(parsed.centersOpacity[3] - 200 / 255) < 1e-4);

  // 5b. G6 Spherical Gaussians: verify analytical inner product `<G1, G2>` against 4096-sample Monte Carlo / Fibonacci quadrature!
  const g1 = { axis: [0, 1, 0], sharpness: 5.0, amplitude: [2.0, 1.2, 0.5] };
  const g2 = { axis: [0.6, 0.8, 0], sharpness: 3.5, amplitude: [0.8, 1.5, 2.2] };
  const exactIp = sgInnerProduct(g1, g2);
  let numR = 0;
  const samples = 4096;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let s = 0; s < samples; s++) {
    const y = 1 - (2 * (s + 0.5)) / samples;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = golden * s;
    const vx = Math.cos(phi) * r, vy = y, vz = Math.sin(phi) * r;
    const v1 = evalSphericalGaussian(g1, vx, vy, vz);
    const v2 = evalSphericalGaussian(g2, vx, vy, vz);
    numR += v1[0] * v2[0];
  }
  numR *= (4 * Math.PI) / samples;
  assert.ok(Math.abs(exactIp[0] - numR) / exactIp[0] < 0.005, `SG inner product mismatch: ${exactIp[0]} vs ${numR}`);

  const fittedLobes = fitSphericalGaussianProbe((dx, dy) => [Math.max(0, dy) * 2.0, 0.4, 0.2], { lobeCount: 8 });
  const upIrr = sgIrradianceFitted(fittedLobes[0], 0, 1, 0);
  const specGgx = sgSpecularGgx(g1, 0, 1, 0, 0, 1, 0, 0.25);
  assert.ok(upIrr[0] >= 0 && specGgx[0] > 0);

  // 5c. G7 Parametric RGBV Lightmap (9x compression, PSNR > 34 dB)
  const lw = 32, lh = 32;
  const sunLm = new Float32Array(lw * lh * 3);
  const skyLm = new Float32Array(lw * lh * 3);
  const torchLm = new Float32Array(lw * lh * 3);
  for (let i = 0; i < lw * lh; i++) {
    const u = (i % lw) / lw, v = Math.floor(i / lw) / lh;
    const s = Math.max(0, Math.sin(u * Math.PI)) * 3.2;
    sunLm[i * 3] = s * 1.0; sunLm[i * 3 + 1] = s * 0.88; sunLm[i * 3 + 2] = s * 0.72;
    skyLm[i * 3] = 0.25 * v; skyLm[i * 3 + 1] = 0.42 * v; skyLm[i * 3 + 2] = 0.75 * v;
    const d = Math.exp(-((u - 0.5) ** 2 + (v - 0.5) ** 2) * 12) * 2.5;
    torchLm[i * 3] = d * 1.0; torchLm[i * 3 + 1] = d * 0.45; torchLm[i * 3 + 2] = d * 0.12;
  }
  const epl = encodeParametricRgbvLightmap([sunLm, skyLm, torchLm], lw, lh);
  assert.ok(epl.psnrDb > 34, `Expected RGBV parametric lightmap PSNR > 34dB, got ${epl.psnrDb}dB`);

  // 5d. G8 Classical LightOpt NNLS Light Pruning (14 -> 5 lights)
  const rawLights = Array.from({ length: 14 }, (_, i) => ({
    position: [Math.cos(i * 0.45) * 4 + (i % 2) * 0.15, 2.5, Math.sin(i * 0.45) * 4],
    color: [1.0, 0.8, 0.6],
    intensity: 2.0,
    distance: 16,
  }));
  const surfPts = [];
  for (let z = -6; z <= 6; z += 1.5) for (let x = -6; x <= 6; x += 1.5) surfPts.push({ p: [x, 0, z], n: [0, 1, 0] });
  const optLights = optimizePointLightsClassical(rawLights, surfPts, { targetCount: 5 });
  assert.equal(optLights.lights.length, 5);
  assert.ok(optLights.relativeRmse < 0.16, `LightOpt NNLS error too high: ${optLights.relativeRmse}`);

  // 5e. 0.5 Flipbook Trim Packer (>70% VRAM reduction on sparse sheet)
  const sparseFlip = new Uint8Array(256 * 256 * 4);
  for (let cy = 0; cy < 2; cy++) {
    for (let cx = 0; cx < 2; cx++) {
      for (let y = 48; y < 80; y++) {
        for (let x = 48; x < 80; x++) {
          const o = ((cy * 128 + y) * 256 + (cx * 128 + x)) * 4;
          sparseFlip[o] = 255; sparseFlip[o + 1] = 160; sparseFlip[o + 2] = 40; sparseFlip[o + 3] = 255;
        }
      }
    }
  }
  const trimmed = packTrimmedFlipbookAtlas(sparseFlip, 256, 256, { cols: 2, rows: 2 });
  assert.ok(trimmed.vramSavingsRatio > 0.85, `Expected >85% VRAM savings on sparse 2x2 sheet, got ${trimmed.vramSavingsRatio}`);

  // 5f. 0.4 NVIDIA LDR-FLIP, HDR-FLIP & relMSE
  const W = 48, H = 48;
  const imgRef = new Uint8Array(W * H * 4);
  const imgSlight = new Uint8Array(W * H * 4);
  const imgNoisy = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const v = (i % W) > 24 ? 210 : 40;
    imgRef[i * 4] = v; imgRef[i * 4 + 1] = v; imgRef[i * 4 + 2] = v; imgRef[i * 4 + 3] = 255;
    imgSlight[i * 4] = Math.min(255, v + 5); imgSlight[i * 4 + 1] = v; imgSlight[i * 4 + 2] = v; imgSlight[i * 4 + 3] = 255;
    const nz = ((i * 73) % 90) - 45;
    imgNoisy[i * 4] = Math.max(0, Math.min(255, v + nz));
    imgNoisy[i * 4 + 1] = Math.max(0, Math.min(255, v - nz));
    imgNoisy[i * 4 + 2] = v;
    imgNoisy[i * 4 + 3] = 255;
  }
  const flipZero = computeLdrFlip(imgRef, imgRef, W, H);
  const flipLow = computeLdrFlip(imgSlight, imgRef, W, H);
  const flipHigh = computeLdrFlip(imgNoisy, imgRef, W, H);
  assert.equal(flipZero.mean, 0, "Identical images must yield 0.0000 LDR-FLIP");
  assert.ok(flipHigh.mean > flipLow.mean * 3, `LDR-FLIP must rank heavy chromatic noise (${flipHigh.mean}) > subtle shift (${flipLow.mean})`);

  const hdrRef = new Float32Array(W * H * 3);
  const hdrTest = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const val = (i % W) < 16 ? 0.02 : (i % W) < 32 ? 0.5 : 8.0;
    hdrRef[i * 3] = val; hdrRef[i * 3 + 1] = val * 0.8; hdrRef[i * 3 + 2] = val * 0.5;
    hdrTest[i * 3] = val * 1.15; hdrTest[i * 3 + 1] = val * 0.8; hdrTest[i * 3 + 2] = val * 0.5;
  }
  const hdrFlip = computeHdrFlip(hdrTest, hdrRef, W, H, { stride: 3 });
  const relMse = computeRelMse(hdrTest, hdrRef, { channels: 3, stride: 3 });
  const magma = buildFlipMagmaHeatmapRgba(hdrFlip.errorMap, W, H);
  assert.ok(hdrFlip.mean > 0.01 && hdrFlip.mean < 0.5 && relMse > 0 && magma.length === W * H * 4);

  console.log(
    `PASS [5/6] Classical CG & Metrics: 10k 3DGS RadixSort, SG GI, RGBV(${epl.psnrDb}dB), LightOpt(rmse=${optLights.relativeRmse}), AtlasTrim(-${(trimmed.vramSavingsRatio * 100).toFixed(1)}%), HDR-FLIP=${hdrFlip.mean}`,
  );
}

// ---------------------------------------------------------------------------
// 4. Browser WebGL2 E2E across all 3 Interactive Arenas (`nextgen-physics-lab-3d.html`)
// ---------------------------------------------------------------------------
async function testBrowserSandboxE2E() {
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
    const context = await browser.newContext({ viewport: { width: 1120, height: 630 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

    await page.goto(`${baseUrl}/examples/nextgen-physics-lab-3d.html`, { waitUntil: "load" });
    await page.waitForFunction(() => !!window.__EXAMPLE__?.renderer, null, { timeout: 15000 });

    for (const mode of ["avbd", "cloth", "fluid", "fracture", "splat"]) {
      const glErr = await page.evaluate((m) => {
        const ex = window.__EXAMPLE__;
        ex.switchMode(m);
        ex.triggerPrimaryAction();
        for (let i = 0; i < 24; i++) ex.stepActiveWorld(1 / 60);
        ex.renderActiveScene();
        return ex.renderer.getContext().getError();
      }, mode);
      assert.equal(glErr, 0, `[${mode}] Raw WebGL2 pass raised GL error ${glErr}`);

      const pngBytes = await page.evaluate(() => {
        const c = document.querySelector("canvas");
        window.__EXAMPLE__.renderActiveScene();
        return c.toDataURL("image/png");
      });
      const b64 = pngBytes.slice("data:image/png;base64,".length);
      await writeFile(join(OUT_DIR, `arena-${mode}.png`), Buffer.from(b64, "base64"));
    }

    assert.deepEqual(errors, [], `Browser sandbox errors: ${errors.join("\n")}`);
    await context.close();

    // Also run `3a qa --profile vfx` health audit on the new lab!
    const vfxQa = await runGameQa({
      target: `${baseUrl}/examples/nextgen-physics-lab-3d.html`,
      profile: "vfx",
      waitMs: 900,
      viewport: { width: 960, height: 540 },
      browser,
    });
    assert.equal(vfxQa.ok, true, `VFX QA failed on nextgen-physics-lab-3d: ${JSON.stringify(vfxQa.checks.filter((c) => !c.ok))}`);

    console.log(`PASS [6/6] Browser Raw WebGL2 E2E across all 5 arenas (SSFR, Voronoi/Ragdoll, EWA 3DGS, gl.getError()=0, ${vfxQa.passed}/${vfxQa.total} QA passed)`);
  } finally {
    await browser.close();
    server.stop();
  }
}

testAvbdExtremeMassRatio();
testVbdOgcZeroPenetration();
testFlipFluidLargeStepAndCoupling();
testGjkEpaVoronoiRagdollAndAnderson();
testClassicalGraphicsAndFlipMetrics();
await testBrowserSandboxE2E();
console.log("\nALL NEXT-GEN 3A CLASSICAL PHYSICS & RAW WEBGL2 GRAPHICS TESTS PASSED");
