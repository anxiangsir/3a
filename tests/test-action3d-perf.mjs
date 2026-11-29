// Comprehensive unit, invariant, allocation, downsampling, and shader-warmup test suite for 3a/core and 3a/3d.
// Runs 100% standalone using synthetic Three.js geometry/skeletons, plus optional real-arena integration checks.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as THREE from "three";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { MeshBVH } from "three-mesh-bvh";

import { EventBus, Input, TimeScaleStack, AssetManager, DebugBridge } from "../packages/core/index.js";
import {
  Stage,
  OrbitCamera,
  CollisionWorld,
  CapsuleController,
  parseCollisionBinary,
  Animator,
  HitTracker,
  hurtCapsule,
  sampleDonutPoints,
  pickStrafePoint,
  pickCameraFrontPoint,
  BehaviorTree,
  CbgRunner,
  MaterialFx,
  VfxSystem,
  SpriteLayer,
  Ribbon,
  ScreenGrab,
  Actor,
  PlayerBrain,
  AIBrain,
  CombatWorld,
  Action3DEngine,
  ChunkStreamer,
  ObbSpatialGrid,
  encodeGeometryPack,
  parseGeometryPack,
  AsyncTexturePool,
  StaticBatchGroup,
  CrowdLodScheduler,
} from "../packages/action-3d/index.js";

const ROOT = join(import.meta.dir, "..");
const firstExisting = (paths) => paths.find((p) => existsSync(p)) || paths[0];
const WK_ROOT = firstExisting([
  join(ROOT, "..", "3a_games", "wukong-tiger-engine"),
  join(ROOT, "example", "wukong-tiger-engine"),
  join(ROOT, "rebuild", "wukong-tiger-engine"),
  join(ROOT, "wukong-tiger-engine"),
  join(ROOT, "..", "wukong-tiger-engine"),
]);
const WK_ASSETS = join(WK_ROOT, "assets");

// ---------------------------------------------------------------------------
// Synthetic builders (zero external assets required)
// ---------------------------------------------------------------------------

/** Creates an indexed floor + vertical wall + elevated terrace collision BufferGeometry. */
function buildSyntheticArenaGeometry() {
  const positions = [];
  const indices = [];
  const pushQuad = (a, b, c, d) => {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  // Main floor at y = 0 covering [-30, 30] x [-30, 30]
  pushQuad([-30, 0, -30], [-30, 0, 30], [30, 0, 30], [30, 0, -30]);
  // Vertical wall at z = 6 spanning x in [-8, 8], y in [0, 5]
  pushQuad([-8, 0, 6], [8, 0, 6], [8, 5, 6], [-8, 5, 6]);
  // Elevated terrace at y = 2.5 covering x in [10, 20], z in [-5, 5]
  pushQuad([10, 2.5, -5], [10, 2.5, 5], [20, 2.5, 5], [20, 2.5, -5]);
  // Climbable low step at y = 0.3 covering x in [-20, -10], z in [-5, 5]
  pushQuad([-20, 0.3, -5], [-20, 0.3, 5], [-10, 0.3, 5], [-10, 0.3, -5]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Creates a minimal rigged GLTF-like object with named bones and clips for Animator tests. */
function buildSyntheticGltf(clipSpecs = {}) {
  const scene = new THREE.Group();
  const rootBone = new THREE.Bone();
  rootBone.name = "root";
  const weaponBone = new THREE.Bone();
  weaponBone.name = "weapon_tip";
  weaponBone.position.set(0, 1.2, 1.0);
  const lockBone = new THREE.Bone();
  lockBone.name = "CAMERA_LOCK";
  lockBone.position.set(0, 1.4, 0);
  rootBone.add(weaponBone, lockBone);
  scene.add(rootBone);

  const meshMat = new THREE.MeshStandardMaterial({
    name: "Hero_Body",
    color: 0x998877,
    map: new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1),
  });
  const hairMat = new THREE.MeshStandardMaterial({ name: "Hero_Hair", color: 0x332211 });
  const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.6, 0.4), [meshMat, hairMat]);
  scene.add(bodyMesh);

  const animations = [];
  for (const [name, dur] of Object.entries(clipSpecs)) {
    const track = new THREE.VectorKeyframeTrack("root.position", [0, dur], [0, 0, 0, 0, 0, 0]);
    animations.push(new THREE.AnimationClip(name, dur, [track]));
  }
  return { scene, animations, bodyMesh, meshMat, hairMat, weaponBone };
}

/** Creates a mock WebGLRenderer supporting compile, compileAsync, initTexture, and WebGL2 blitFramebuffer. */
function createMockRenderer({
  width = 1920,
  height = 1080,
  samples = 0,
  hasCompileAsync = true,
  hasBlit = true,
  scissorEnabled = false,
  throwOnBlit = false,
  throwOnCopy = false,
  throwOnCompileCall = -1,
} = {}) {
  let frame = 0;
  let scissor = scissorEnabled;
  let readFbo = null;
  let drawFbo = null;
  let curRenderTarget = null;
  const propsMap = new WeakMap();
  const calls = {
    compile: [],
    compileAsync: [],
    initTexture: [],
    initRenderTarget: [],
    copyFramebuffer: [],
    blit: [],
    scissorChanges: [],
    fboBinds: [],
  };

  const gl = {
    SAMPLES: 0x80a9,
    SCISSOR_TEST: 0x0c11,
    READ_FRAMEBUFFER: 0x8ca8,
    DRAW_FRAMEBUFFER: 0x8ca9,
    COLOR_BUFFER_BIT: 0x4000,
    LINEAR: 0x2601,
    getParameter(p) {
      if (p === gl.SAMPLES) return samples;
      return 0;
    },
    isEnabled(cap) {
      if (cap === gl.SCISSOR_TEST) return scissor;
      return false;
    },
    disable(cap) {
      if (cap === gl.SCISSOR_TEST) {
        scissor = false;
        calls.scissorChanges.push(false);
      }
    },
    enable(cap) {
      if (cap === gl.SCISSOR_TEST) {
        scissor = true;
        calls.scissorChanges.push(true);
      }
    },
    bindFramebuffer(target, fbo) {
      if (target === gl.READ_FRAMEBUFFER) readFbo = fbo;
      if (target === gl.DRAW_FRAMEBUFFER) drawFbo = fbo;
      calls.fboBinds.push({ target, fbo });
    },
  };
  if (hasBlit) {
    gl.blitFramebuffer = (sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, mask, filter) => {
      if (throwOnBlit) throw new Error("Simulated GL blit failure");
      calls.blit.push({ sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, mask, filter, readFbo, drawFbo, scissor });
    };
  }

  let compileIdx = 0;
  const recordCompile = (list, obj, cam, targetScene) => {
    const idx = compileIdx++;
    const matStates = [];
    obj.traverse?.((o) => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!m) continue;
        matStates.push({
          name: m.name || m.type,
          transparent: m.transparent,
          depthWrite: m.depthWrite,
          emissiveMap: m.emissiveMap ?? null,
          skipWarmUp: !!o.userData?.skipWarmUp,
        });
      }
    });
    list.push({ obj, cam, targetScene, childNames: obj.children?.map((c) => c.name) || [], matStates });
    if (throwOnCompileCall === idx) throw new Error(`Simulated compile failure #${idx}`);
  };

  const renderer = {
    domElement: null,
    shadowMap: { enabled: false, type: null },
    info: {
      render: {
        get frame() { return frame; },
      },
    },
    properties: {
      get(key) {
        let p = propsMap.get(key);
        if (!p) propsMap.set(key, (p = {}));
        return p;
      },
    },
    getContext: () => gl,
    getDrawingBufferSize(target) {
      return target.set(width, height);
    },
    getRenderTarget: () => curRenderTarget,
    setRenderTarget(rt) { curRenderTarget = rt; },
    initRenderTarget(rt) {
      calls.initRenderTarget.push({ width: rt.width, height: rt.height });
      renderer.properties.get(rt).__webglFramebuffer = { id: `fbo_${rt.width}x${rt.height}` };
    },
    copyFramebufferToTexture(tex) {
      if (throwOnCopy) throw new Error("Simulated copyFramebufferToTexture failure");
      calls.copyFramebuffer.push({ width: tex.image.width, height: tex.image.height });
    },
    initTexture(tex) {
      calls.initTexture.push(tex);
    },
    compile(obj, cam, targetScene) {
      recordCompile(calls.compile, obj, cam, targetScene);
    },
    render() {},
    setSize() {},
    setPixelRatio() {},
    dispose() {},
    // Test controls
    _setFrame(f) { frame = f; },
    _setSize(w, h) { width = w; height = h; },
    _setSamples(s) { samples = s; },
    _getState: () => ({ scissor, readFbo, drawFbo }),
    _calls: calls,
  };

  if (hasCompileAsync) {
    renderer.compileAsync = async (obj, cam, targetScene) => {
      recordCompile(calls.compileAsync, obj, cam, targetScene);
    };
  }
  return renderer;
}

// ---------------------------------------------------------------------------
// 1. EventBus & Input hot-path tests
// ---------------------------------------------------------------------------

function testEventBusAndInput() {
  const bus = new EventBus();
  const seen = [];
  let offB = null;
  const a = (v) => {
    seen.push(`a:${v}`);
    // Unsubscribe b and add c mid-emit: b must still run this emit, c must wait until next emit.
    offB?.();
    offB = null;
    bus.on("tick", c);
  };
  const b = (v) => seen.push(`b:${v}`);
  const c = (v) => seen.push(`c:${v}`);

  bus.on("tick", a);
  offB = bus.on("tick", b);
  bus.emit("tick", 1);
  assert.deepEqual(seen, ["a:1", "b:1"], "Re-entrant off/on must not corrupt in-flight emit snapshot");

  seen.length = 0;
  bus.emit("tick", 2);
  assert.deepEqual(seen, ["a:2", "c:2"], "Cache must invalidate after off/on");

  // Steady-state snapshot reuse check (0 new snapshot arrays across repeated emits).
  const snap1 = bus._snapshot("tick");
  for (let i = 0; i < 500; i++) bus.emit("tick", i);
  const snap2 = bus._snapshot("tick");
  assert.equal(snap1, snap2, "EventBus must reuse cached snapshot array across steady-state emits");

  // Wildcard + once semantics.
  let wildCount = 0;
  let onceCount = 0;
  bus.on("*", () => wildCount++);
  bus.once("ping", () => onceCount++);
  bus.emit("ping", 1);
  bus.emit("ping", 2);
  assert.equal(onceCount, 1);
  assert.equal(wildCount, 2);

  // Input.takeMouse zero-alloc out overload vs fresh allocation overload.
  const input = new Input(null, { pointerLock: false });
  input.look(12, -5);
  const reused = { dx: 99, dy: 99 };
  const ret = input.takeMouse(reused);
  assert.equal(ret, reused);
  assert.deepEqual(reused, { dx: 12, dy: -5 });
  assert.deepEqual(input.takeMouse(reused), { dx: 0, dy: 0 });

  input.look(3, 4);
  const m1 = input.takeMouse();
  input.look(7, 8);
  const m2 = input.takeMouse();
  assert.notEqual(m1, m2);
  assert.deepEqual(m1, { dx: 3, dy: 4 });
  assert.deepEqual(m2, { dx: 7, dy: 8 });
  input.dispose();
  console.log("PASS [1/9] EventBus snapshot cache + Input.takeMouse reuse");
}

// ---------------------------------------------------------------------------
// 2. CollisionWorld & CapsuleController tests
// ---------------------------------------------------------------------------

function testCollisionAndCapsule() {
  const geo = buildSyntheticArenaGeometry();
  const world = new CollisionWorld(geo, { playArea: { center: [0, 0, 0], radius: 24 } });
  assert.equal(world.mesh.userData.skipWarmUp, true, "Collision debug wireframe must opt out of Stage.warmUp");

  // Aliasing safety when out is omitted: two consecutive hits must remain independent.
  const gFloor = world.groundAt(0, 0, 5, 10);
  const gTerrace = world.groundAt(15, 0, 6, 10);
  assert.ok(gFloor && gTerrace);
  assert.notEqual(gFloor, gTerrace);
  assert.notEqual(gFloor.point, gTerrace.point);
  assert.ok(Math.abs(gFloor.point.y - 0) < 1e-4);
  assert.ok(Math.abs(gTerrace.point.y - 2.5) < 1e-4);

  // Zero-alloc out parity: exact numerical match and reference reuse.
  const out = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };
  const r1 = world.groundAt(15, 0, 6, 10, out);
  assert.equal(r1, out);
  assert.ok(Math.abs(out.point.y - 2.5) < 1e-5);
  assert.ok(Math.abs(out.distance - 3.5) < 1e-5);
  assert.ok(out.normal.y > 0.99, "Floor hit normal must face upward against downward ray");

  // Back-face normal flipping test (ray going up from underneath floor at y = -2 hits y = 0 with normal pointing -Y).
  const upHit = world.raycast(new THREE.Vector3(0, -2, 0), new THREE.Vector3(0, 1, 0), 5, out);
  assert.equal(upHit, out);
  assert.ok(out.normal.y < -0.99, "Upward ray hitting floor must flip normal opposite to ray direction");

  // Regression: ray originating strictly INSIDE a huge BVH AABB whose exit wall is farther than `far` (100m > 5m)
  // must still hit triangles inside the box (THREE.Ray.intersectBox returns the far exit point when origin is inside).
  const hugePositions = [
    -100, -100, -100, 100, -100, -100, 100, -100, 100,
    -100, 100, -100, 100, 100, -100, 100, 100, 100,
    -10, 0, -10, -10, 0, 10, 10, 0, 10, -10, 0, -10, 10, 0, 10, 10, 0, -10,
  ];
  const hugeGeo = new THREE.BufferGeometry();
  hugeGeo.setAttribute("position", new THREE.Float32BufferAttribute(hugePositions, 3));
  hugeGeo.setIndex([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const hugeWorld = new CollisionWorld(hugeGeo, { playArea: { center: [0, 0, 0], radius: 50 } });
  const insideHit = hugeWorld.groundAt(0, 0, 2, 5, out);
  assert.ok(insideHit && Math.abs(insideHit.point.y) < 1e-5 && Math.abs(insideHit.distance - 2) < 1e-5,
    "Raycast originating inside huge AABB must not be pruned by far exit-wall distance");

  // Oblique ray parity check against three-mesh-bvh raycastFirst on synthetic arena.
  const tmpRay = new THREE.Ray();
  const dirV = new THREE.Vector3();
  const origV = new THREE.Vector3();
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    origV.set(Math.cos(a) * 4, 1.5 + (i % 3), Math.sin(a) * 4);
    dirV.set(Math.sin(a * 1.7), -0.4 + (i % 5) * 0.15, Math.cos(a * 1.3)).normalize();
    const far = 15;
    tmpRay.origin.copy(origV);
    tmpRay.direction.copy(dirV);
    const ref = world.bvh.raycastFirst(tmpRay, THREE.DoubleSide, 0, far);
    const got = world.raycast(origV, dirV, far, out);
    assert.equal(Boolean(ref), Boolean(got), `Synthetic oblique ray #${i} hit/miss mismatch`);
    if (ref && got) {
      assert.ok(ref.point.distanceTo(got.point) < 1e-5);
      assert.ok(Math.abs(ref.distance - got.distance) < 1e-5);
    }
  }

  // Miss returns null without corrupting caller control flow.
  assert.equal(world.groundAt(100, 100, 5, 10, out), null);

  // CapsuleController: gravity + floor snap, wall resolution, boundary clamp, areaLatch, OOB recovery, and 0 closure allocs.
  const ctl = new CapsuleController(world, { radius: 0.5, halfHeight: 1.0 }, { limitArea: false, areaLatch: true });
  const shapecastArgsSeen = new Set();
  const origShapecast = world.bvh.shapecast.bind(world.bvh);
  world.bvh.shapecast = (args) => {
    shapecastArgsSeen.add(args);
    return origShapecast(args);
  };
  const groundOutsSeen = new Set();
  const origGroundAt = world.groundAt.bind(world);
  world.groundAt = (x, z, fromY, maxDrop, hitOut) => {
    groundOutsSeen.add(hitOut);
    return origGroundAt(x, z, fromY, maxDrop, hitOut);
  };

  // Drop onto floor from y = 0.25 -> snaps immediately and grounds.
  const pos = new THREE.Vector3(0, 0.25, 4);
  ctl.move(pos, new THREE.Vector3(0, 0, 0), 1 / 60);
  assert.equal(ctl.grounded, true);
  assert.ok(Math.abs(pos.y) < 1e-4);

  // Push straight into vertical wall at z = 6 -> stopped outside wall by radius 0.5.
  for (let i = 0; i < 60; i++) {
    ctl.move(pos, new THREE.Vector3(0, 0, 0.25), 1 / 60);
  }
  assert.ok(pos.z <= 5.51, `Capsule should be blocked by z=6 wall (r=0.5), got z=${pos.z}`);

  // areaLatch must have latched limitArea = true once inside playRadius.
  assert.equal(ctl.limitArea, true);
  pos.set(0, 0, 0);
  ctl.move(pos, new THREE.Vector3(50, 0, 0), 1 / 60);
  assert.ok(Math.hypot(pos.x, pos.z) <= 23.51, "Play-area circular boundary must clamp position");

  // Out-of-bounds deep fall safety net recovers to floor y = 0.
  pos.set(0, -80, 0);
  ctl.move(pos, new THREE.Vector3(0, 0, 0), 1 / 60);
  assert.ok(Math.abs(pos.y) < 1e-3 && ctl.vy === 0);

  // Verify zero per-frame closure / hit-object allocations across all controller & raycast calls.
  assert.equal(shapecastArgsSeen.size, 2, "Expected exactly 2 pooled shapecast callback objects (capsule + raycast)");
  assert.equal(shapecastArgsSeen.has(ctl._shapecastArgs), true);
  assert.equal(shapecastArgsSeen.has(world._rcCallbacks), true);
  assert.equal(groundOutsSeen.size, 1, "CapsuleController must reuse one pooled groundAt output object");
  assert.equal(groundOutsSeen.has(ctl._rayHit), true);
  console.log("PASS [2/9] CollisionWorld + CapsuleController zero-alloc & physics invariants");
}

// ---------------------------------------------------------------------------
// 3. OrbitCamera zero-alloc probes, occluder pullback & terrace lift
// ---------------------------------------------------------------------------

function testOrbitCamera() {
  const geo = buildSyntheticArenaGeometry();
  const world = new CollisionWorld(geo, { playArea: { center: [0, 0, 0], radius: 24 } });
  const occGeo = new THREE.BoxGeometry(6, 5, 0.4);
  occGeo.boundsTree = new MeshBVH(occGeo);
  const occluder = new THREE.Mesh(occGeo, new THREE.MeshBasicMaterial());
  occluder.position.set(0, 2.5, -2.0);
  occluder.updateMatrixWorld(true);

  const persp = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 1000);
  const cam = new OrbitCamera(persp, world, [occluder]);
  cam.snap(0, -0.1);

  // Basis aliasing safety vs zero-alloc reuse.
  const b1 = cam.basis();
  cam.yaw = Math.PI / 2;
  const b2 = cam.basis();
  assert.ok(Math.abs(b1.f.z - 1) < 1e-6 && Math.abs(b2.f.x - 1) < 1e-6, "Default basis() must not alias");

  const basisOut = { f: new THREE.Vector3(), r: new THREE.Vector3() };
  const ret = cam.basis(basisOut);
  assert.equal(ret, basisOut);
  assert.ok(Math.abs(basisOut.f.x - 1) < 1e-6 && Math.abs(basisOut.r.z - 1) < 1e-6);

  // Spy on world.raycast and raycaster.intersectObjects across 100 updates.
  const raycastOuts = new Set();
  const origRaycast = world.raycast.bind(world);
  world.raycast = (o, d, far, out) => {
    raycastOuts.add(out);
    return origRaycast(o, d, far, out);
  };
  const intersectTargets = new Set();
  const origIntersect = cam.raycaster.intersectObjects.bind(cam.raycaster);
  cam.raycaster.intersectObjects = (objs, rec, target) => {
    intersectTargets.add(target);
    return origIntersect(objs, rec, target);
  };

  // Focus at origin facing +Z -> camera tries to sit at z = -4.6, but occluder sits at z = -2.0 -> must pull forward!
  cam.snap(0, 0);
  const focus = new THREE.Vector3(0, 0, 0);
  const zeroMouse = { dx: 0, dy: 0 };
  for (let i = 0; i < 60; i++) cam.update(1 / 60, focus, zeroMouse, null);
  assert.ok(persp.position.z > -2.1, `Camera must pull in front of z=-2 occluder, got z=${persp.position.z}`);
  assert.equal(cam._hits.length, 0, "OrbitCamera must clear _hits buffer after update to avoid retaining meshes");

  // Lock-on framing extends distance toward lockDistance and turns yaw toward target.
  const lockTarget = new THREE.Vector3(10, 1.5, 0);
  for (let i = 0; i < 40; i++) cam.update(1 / 60, focus, zeroMouse, lockTarget);
  assert.ok(cam.curDistance > cam.distance + 0.5, "Lock-on must smoothly extend camera distance");
  assert.ok(Math.abs(cam.yaw - Math.PI / 2) < 0.2, "Lock-on must rotate camera yaw toward target");

  // Terrace lift: focus at (19, 1.0, 0) puts smoothTarget.y = 2.5 and floor probe origin at y = 3.0 above the y=2.5 terrace.
  // Floor clearance (2.5 + 1.3 = 3.8) exceeds camera y (2.5), so OrbitCamera must smoothly lift upward.
  cam.occluders = [];
  cam.snap(Math.PI / 2, 0);
  const terraceFocus = new THREE.Vector3(19, 1.0, 0);
  for (let i = 0; i < 60; i++) cam.update(1 / 60, terraceFocus, zeroMouse, null);
  assert.ok(cam.lift > 1.0, `Expected positive terrace floor lift, got ${cam.lift}`);

  assert.equal(raycastOuts.size, 1, "OrbitCamera must reuse a single _rayHit across all probes");
  assert.equal(raycastOuts.has(cam._rayHit), true);
  assert.equal(intersectTargets.size, 1, "OrbitCamera must reuse a single _hits array for occluders");
  assert.equal(intersectTargets.has(cam._hits), true);
  console.log("PASS [3/9] OrbitCamera zero-alloc probes, occluder pullback, lock-on & terrace lift");
}

// ---------------------------------------------------------------------------
// 4. Animator event indexing, zero-alloc queries & root-motion wrap/jump
// ---------------------------------------------------------------------------

function testAnimatorIndexAndRootMotion() {
  const gltf = buildSyntheticGltf({ attack: 1.0, loopRun: 1.0 });
  const doc = {
    forward: [0, 0, 1],
    capsule: { radius: 0.4, halfHeight: 0.9 },
    clips: {
      attack: {
        duration: 1.0,
        events: [
          { type: "speedRate", start: 0.2, end: 0.4, rate: 2.0 },
          { type: "hit", start: 0.25, end: 0.55, bones: ["weapon_tip"], radius: 0.4 },
          { type: "comboWindow", start: 0.5, end: 0.9, whitelist: [101] },
          { type: "vfx", time: 0.3, name: "slash_fx" },
          { type: "vfx", time: 0.7, name: "dust_fx" },
          { type: "buff", start: 0.1, end: 0.6, buffId: 77 },
        ],
        sections: [
          { name: "s1", start: 0.0, end: 0.4, next: "s2" },
          { name: "s2", start: 0.6, end: 1.0, next: null },
        ],
        rootMotion: {
          fps: 10,
          samples: Array.from({ length: 11 }, (_, i) => [0, 0, i * 0.5, 0]),
        },
      },
      loopRun: {
        duration: 1.0,
        loop: true,
        events: [{ type: "vfx", time: 0.2, name: "step" }],
        rootMotion: {
          fps: 10,
          samples: Array.from({ length: 11 }, (_, i) => [0, 0, i * 1.0, 0]),
        },
      },
    },
  };

  const anim = new Animator(gltf, doc, "hero");
  anim.play("attack", { loop: false, fade: 0 });
  const dv = new THREE.Vector4();

  // Cached events(type) returns identical reference across calls.
  const hitEvs1 = anim.events("hit");
  const hitEvs2 = anim.events("hit");
  assert.equal(hitEvs1, hitEvs2);
  assert.equal(hitEvs1.length, 1);
  assert.equal(anim.events("nonexistent").length, 0);

  // Empty crossed/active return shared frozen array when out omitted.
  const emptyCrossed = anim.crossed("vfx");
  assert.equal(emptyCrossed.length, 0);
  assert.equal(Object.isFrozen(emptyCrossed), true);

  // Advance across t=0.25..0.35 (inside speedRate 2.0x and crossing vfx at 0.3).
  const outBuf = [];
  anim.update(0.22, dv); // time = 0.22 (inside speedRate [0.2, 0.4), buff [0.1, 0.6))
  assert.equal(anim.inEvent("buff"), true);
  assert.equal(anim.inEvent("hit"), false);
  assert.equal(anim.firstActiveEvent("buff").buffId, 77);

  anim.update(0.06, dv); // speedRate=2.0 -> dt*2 = 0.12 -> time = 0.34
  assert.ok(Math.abs(anim.clipTime - 0.34) < 1e-5);
  assert.equal(anim.inEvent("hit"), true);
  const crossed1 = anim.crossed("vfx", outBuf);
  assert.equal(crossed1, outBuf);
  assert.equal(crossed1.length, 1);
  assert.equal(crossed1[0].name, "slash_fx");
  // Polling crossed again without advancing must yield 0 events.
  assert.equal(anim.crossed("vfx", outBuf).length, 0);

  // Section jump from s1 (end 0.4) to s2 (start 0.6) with overshoot.
  anim.update(0.05, dv); // speedRate=2.0 -> +0.10 -> 0.44 -> jumps to 0.6 + 0.04 = 0.64!
  assert.ok(Math.abs(anim.clipTime - 0.64) < 1e-5, `Expected section jump to 0.64, got ${anim.clipTime}`);
  // Root motion delta must sum [0.34..0.40] (0.30m) + [0.60..0.64] (0.20m) = 0.50m!
  assert.ok(Math.abs(dv.z - 0.5) < 1e-4, `Expected combined section-jump root motion 0.5, got ${dv.z}`);

  // Dynamic mutation of meta.events invalidates cache cleanly.
  doc.clips.attack.events.push({ type: "customTag", start: 0.6, end: 0.8 });
  assert.equal(anim.events("customTag").length, 1);
  assert.equal(anim.inEvent("customTag"), true);

  // Looping wrap root-motion delta + crossed re-fire after wrap.
  anim.play("loopRun", { loop: true, fade: 0 });
  anim.update(0.85, dv);
  assert.equal(anim.crossed("vfx", outBuf).length, 1);
  anim.update(0.25, dv); // wraps 0.85 -> 1.0 (1.5m) + 0.0 -> 0.10 (1.0m) = 2.5m
  assert.ok(Math.abs(anim.clipTime - 0.10) < 1e-5);
  assert.ok(Math.abs(dv.z - 2.5) < 1e-4, `Expected loop-wrap root motion 2.5, got ${dv.z}`);
  anim.update(0.15, dv); // 0.10 -> 0.25 crosses 0.2 again after wrap!
  assert.equal(anim.crossed("vfx", outBuf).length, 1);
  console.log("PASS [4/9] Animator event index, cache invalidation & wrap/jump root motion");
}

// ---------------------------------------------------------------------------
// 5. Full CombatWorld simulation: HitSweep, PlayerBrain, AIBrain, BT, CBG,
//    ProjectileSystem, MaterialFx + 1,000-frame zero-churn stress test
// ---------------------------------------------------------------------------

function testFullCombatAndAllocationAudit() {
  const geo = buildSyntheticArenaGeometry();
  const arenaJson = {
    playArea: { center: [0, 0, 0], radius: 24 },
    markers: { forceFightBox: { center: [0, 0, 0], halfExtents: [8, 4, 8], yaw: 0 } },
  };
  const colWorld = new CollisionWorld(geo, arenaJson);
  const mockRenderer = createMockRenderer();
  const stage = new Stage(null, { renderer: mockRenderer });
  const input = new Input(null, { pointerLock: false });
  const engine = {
    events: new EventBus(),
    timeScale: new TimeScaleStack(),
    input,
    assets: new AssetManager(),
    debug: new DebugBridge(),
  };
  const camera = new OrbitCamera(stage.camera, colWorld, []);
  const world = new CombatWorld({ engine, stage, camera, collision: colWorld, arenaJson });
  world.damageModel = {
    params: { minPreMultiplier: 0.1, playerDesiredHp: 400, defA: 1, defB: 500, defC: 1, critBase: 1.5, noiseMin: 1, noiseMax: 1 },
  };
  world.vfx = new VfxSystem(world, { textures: {}, systems: {}, curves: {} });

  // Player setup
  const pGltf = buildSyntheticGltf({ idle: 1.0, run: 1.0, walk: 1.0, sprint: 1.0, light1: 0.6, dodgeF: 0.4, pdF: 0.4 });
  const pAnims = {
    forward: [0, 0, 1],
    height: 1.8,
    capsule: { radius: 0.4, halfHeight: 0.9 },
    bones: { cameraLock: "CAMERA_LOCK", weapon: ["root", "weapon_tip"] },
    actions: { idle: "idle", walk: "walk", run: "run", sprint: "sprint" },
    clips: {
      idle: { duration: 1.0, loop: true, events: [] },
      run: { duration: 1.0, loop: true, events: [] },
      walk: { duration: 1.0, loop: true, events: [] },
      sprint: { duration: 1.0, loop: true, events: [] },
      light1: {
        duration: 0.6,
        events: [
          { type: "hit", start: 0.1, end: 0.4, group: 0, bones: ["weapon_tip"], radius: 0.45, effects: [101] },
          { type: "comboWindow", start: 0.35, end: 0.55, whitelist: [1001] },
          { type: "focus", time: 0.2, value: 25 },
        ],
      },
      dodgeF: { duration: 0.4, events: [{ type: "iframe", start: 0.0, end: 0.25 }] },
      pdF: { duration: 0.4, events: [{ type: "iframe", start: 0.0, end: 0.35 }] },
    },
  };
  const pData = {
    stats: { hpMax: 400, mpMax: 100, staminaMax: 100, attack: 80, defense: 50, critRate: 0, critMultiplier: 0, dmgAddition: 0, dmgDef: 0 },
    movement: { walk: 2, run: 6, sprint: 9, turnSpeed: 540, bigTurnSpeed: 900, backwardRate: 0.7 },
    stamina: { max: 100, regenPerSec: 30, sprintPerSec: 15, depletion: { noRegenSec: 1, staminaDepletedStateSec: 1.5 } },
    focus: { activeConfig: 1, configs: { "1": [{ level: 0, threshold: 0 }, { level: 1, threshold: 100, normalMax: true }] } },
    dodge: {
      chain: [{ staminaCost: 20, clips: { F: "dodgeF", B: "dodgeF", L: "dodgeF", R: "dodgeF" } }],
      perfect: { toleranceSec: 0.2, clips: { F: "pdF", B: "pdF", L: "pdF", R: "pdF" }, rewards: { invulnerableSec: 0.4, focusGain: 40 } },
    },
    lightCombo: [{ skill: 1001, clip: "light1", staminaCost: 10, damage: { "101": { damageMult: 1.2, flatDamage: 10 } }, focusGain: [{ value: 15 }] }],
    heavy: { loopClip: "idle", loopLength: 1, loopStaminaCost: 10, charge: { focusGainStartsAfter: 0.2, focusGainPerSec: 50, consumesAllFocus: true }, levels: [{ skill: 2001, clip: "light1", chargeStartClip: "light1", chargeStartCost: 5, staminaCost: 10 }] },
  };
  const player = new Actor(world, {
    id: "player", team: "player", isPlayer: true,
    animator: new Animator(pGltf, pAnims, "player"),
    controller: new CapsuleController(colWorld, pAnims.capsule),
    data: pData,
  });
  player.setBrain(new PlayerBrain());

  // Boss setup with MaterialFx notifies, BT, CBG, and projectile
  const bGltf = buildSyntheticGltf({ bossIdle: 1.0, bossSwing: 0.8 });
  const bAnims = {
    forward: [0, 0, 1],
    height: 2.6,
    capsule: { radius: 0.8, halfHeight: 1.3 },
    bones: { cameraLock: "CAMERA_LOCK" },
    clips: {
      bossIdle: { duration: 1.0, loop: true, events: [], notifies: [] },
      bossSwing: {
        duration: 0.8,
        events: [
          { type: "hit", start: 0.15, end: 0.5, group: 0, bones: ["weapon_tip"], radius: 0.6, effectIds: [501] },
          { type: "warning", start: 0.05, end: 0.2, bones: ["weapon_tip"], radius: 0.9 },
          { type: "rotate", start: 0.0, end: 0.2, speed: 180 },
          { type: "bullet", start: 0.2, bulletId: 901 },
        ],
        notifies: [
          {
            class: "BANS_DispLibTimedModifyMaterial",
            start: 0.1,
            end: 0.5,
            props: {
              SetScalarParam: [{
                ParamName: "RockMaskIntensity",
                ProcessValue: { Mode: "Scalar", Value: 0.8, EndStageDuration: 0.2, EndValue: 0 },
              }],
            },
          },
        ],
      },
    },
  };
  const bData = {
    stats: { hp: 2000, attack: 60, defense: 40, turnSpeed: 240, moveSpeed: { slow: 2, normal: 4, fast: 6 }, perception: { hear: 12, sight: 20, visionAngle: 90 } },
    skills: {
      "1": { clip: "bossSwing", cooldown: 2.0, ai: { rangeMin: 0, rangeMax: 5, heightMax: 3, angleScores: [10, 10, 5, 5, 5, 5, 10, 10], optimalMin: 0, optimalMax: 4, optimalScore: 5, cooldownScoreMax: 5, cooldownScorePerSec: 1 } },
    },
    effects: { "501": { type: "damage", damageMult: 1.0, flatDamage: 20 } },
    bullets: { "901": { lifeTime: 0.4, speed: 8, shape: { sphere: 0.5 }, hitEffects: [501], sweepDelay: 0, sweepInterval: 1 } },
    montages: { bossSwing: { bullets: [{ start: 0.2, bullet: 901, speed: 8, direction: "LookAtTargetPos" }] } },
    ai: {
      scoreConfig: { endSkillAddition: 0, endSkillSubtraction: 0, firstSkillRealComboAddition: 0, firstSkillRealComboSkillReduceNum: 0, realComboAddition: 0, otherComboSkillSubtraction: 0 },
      behaviorTree: {
        type: "selector",
        children: [{
          id: "combo1", type: "combo", lengthWeights: [{ length: 1, weight: 1 }],
          stages: [["1"]], topRandomPercent: 100, moveSpeed: "RUN",
          decorators: [{ type: "distanceAtMost", value: 30, abort: "Self" }],
        }],
      },
      cbg: {
        rules: [{
          node: "hpWatch",
          trigger: { type: "poll", cooldown: 0.5, conditions: [{ type: "hpPct", op: "<=", value: 50 }] },
          action: { do: "addBuff", buff: "enraged" },
        }],
      },
    },
  };
  const boss = new Actor(world, {
    id: "boss", team: "enemy",
    animator: new Animator(bGltf, bAnims, "boss"),
    controller: new CapsuleController(colWorld, bAnims.capsule),
    data: bData,
  });
  boss.setBrain(new AIBrain({ idleClip: "bossIdle" }));

  world.addActor(player, { role: "player" });
  world.addActor(boss, { role: "boss" });
  const fxEntry = world.materialFx.registerActor(boss, { rock: true, separateHair: true, driveVisibility: true });

  player.reset(new THREE.Vector3(0, 0, 0), 0);
  boss.reset(new THREE.Vector3(0, 0, 3.0), Math.PI);

  // HitTracker swept-tunneling check: move bone across target capsule from x=-2 to x=+2 in one step (neither endpoint inside!).
  const sweepTracker = new HitTracker(player.ch, 0.3);
  player.ch.play("light1", { fade: 0 });
  player.ch.cur.time = 0.2;
  const targetCap = { a: new THREE.Vector3(0, 0.5, 1.0), b: new THREE.Vector3(0, 1.5, 1.0), r: 0.4 };
  pGltf.weaponBone.position.set(-2.0, 1.0, 1.0);
  player.ch.root.updateMatrixWorld(true);
  const missRes = sweepTracker.test(targetCap, "t1");
  assert.equal(missRes.length, 0);
  assert.equal(Object.isFrozen(missRes), true);

  pGltf.weaponBone.position.set(2.0, 1.0, 1.0);
  player.ch.root.updateMatrixWorld(true);
  const sweptHits = sweepTracker.test(targetCap, "t1");
  assert.equal(sweptHits.length, 1, "Swept segment from x=-2 to x=+2 must catch capsule at x=0");
  // Same group/target must NOT hit twice in same window.
  assert.equal(sweepTracker.test(targetCap, "t1").length, 0);
  // overlapsNow reuses pooled bone vectors (bounded pool size).
  for (let i = 0; i < 100; i++) sweepTracker.overlapsNow("hit", targetCap);
  assert.equal(sweepTracker._curPool.size, 1, "HitTracker._curPool must contain exactly 1 pooled Vector3 per bone");

  // MaterialFx curve evaluation + clip-switch tail fade + override test.
  boss.ch.play("bossSwing", { fade: 0 });
  boss.ch.cur.time = 0.25;
  world.materialFx.update(0.016);
  assert.ok(Math.abs(fxEntry.U.uFxRock.value - 0.8) < 1e-4, "MaterialFx notify must drive uFxRock to 0.8");
  // Switch clip mid-window -> tail fades from 0.8 toward 0 over 0.2s.
  boss.ch.play("bossIdle", { fade: 0 });
  world.materialFx.update(0.1);
  assert.ok(Math.abs(fxEntry.U.uFxRock.value - 0.4) < 0.05, `Expected clip-switch tail ~0.4, got ${fxEntry.U.uFxRock.value}`);
  // Override takes precedence and drives model visibility when opacity=0.
  world.materialFx.setOverride(boss, "opacity", 0);
  world.materialFx.update(0.016);
  assert.equal(boss.ch.model.visible, false);
  world.materialFx.setOverride(boss, "opacity", null);
  world.materialFx.clear();
  assert.equal(fxEntry.U.uFxRock.value, 0);
  assert.equal(fxEntry.U.uFxOpacity.value, 1);

  // ProjectileSystem spawns, moves, expires, and compacts in-place (preserving exact Array identity!).
  const projListRef = world.projectiles.list;
  world.projectiles.spawnFromActor(boss, "901", null, "LookAtTargetPos", 8);
  assert.equal(world.projectiles.list.length, 1);
  for (let i = 0; i < 40; i++) world.projectiles.update(0.02);
  assert.equal(world.projectiles.list.length, 0, "Expired projectile must be removed");
  assert.equal(world.projectiles.list, projListRef, "ProjectileSystem must compact list in-place (no filter allocation)");

  // Actor mid-step removal safety + no retained references in _stepActors / _sepActors.
  const tempActor = new Actor(world, {
    id: "temp", team: "player", isDecoy: true, taunt: 50,
    animator: new Animator(buildSyntheticGltf({}), { capsule: { radius: 0.3, halfHeight: 0.5 }, clips: {} }, "temp"),
    controller: null, data: pData,
  });
  tempActor.setBrain({ update() { world.removeActor(tempActor); } });
  world.addActor(tempActor);
  assert.equal(world.getPrimaryTarget(boss), tempActor);
  world.step(1 / 60, "fight");
  assert.equal(world.actors.includes(tempActor), false);
  assert.equal(world._stepActors.length, 0, "_stepActors must be cleared after step() to avoid retaining removed actors");
  assert.equal(world._sepActors.length, 0, "_sepActors must be cleared after separateActors()");
  assert.equal(world.getPrimaryTarget(boss), player);

  // 1,000-frame steady-state hot-path stress + zero-clone audit (keep actors in active locomotion/chase/lock-on without death reset).
  player.reset(new THREE.Vector3(0, 0, -4), 0);
  boss.reset(new THREE.Vector3(0, 0, 4), Math.PI);
  player.god = true;
  boss.brain.aiEnabled = false;
  player.brain.lockOn = true;
  player.brain.lockTarget = boss;
  input.down("KeyW");
  input.down("KeyD");

  const refs = {
    stepActors: world._stepActors,
    sepActors: world._sepActors,
    hudPayload: world._hudPayload,
    lockPos: world._lockPos,
    mouse: world._mouse,
    projList: world.projectiles.list,
    aiRel: boss.brain._rel,
    camRayHit: camera._rayHit,
    camHits: camera._hits,
  };
  let hudEventCount = 0;
  let hudPayloadSameRef = true;
  engine.events.on("frame:hud", (p) => {
    hudEventCount++;
    if (p !== refs.hudPayload) hudPayloadSameRef = false;
  });

  // Warmup 60 frames, then run 1,000 frames while asserting ZERO Vector3.clone() calls in steady-state combat.
  for (let i = 0; i < 60; i++) {
    world.step(1 / 60, "fight");
    input.endFrame();
  }
  let v3Clones = 0;
  let v4Clones = 0;
  const origV3Clone = THREE.Vector3.prototype.clone;
  const origV4Clone = THREE.Vector4.prototype.clone;
  THREE.Vector3.prototype.clone = function () { v3Clones++; return origV3Clone.call(this); };
  THREE.Vector4.prototype.clone = function () { v4Clones++; return origV4Clone.call(this); };
  let elapsedMs = 0;
  try {
    const tStart = performance.now();
    for (let i = 0; i < 1000; i++) {
      world.step(1 / 60, "fight");
      input.endFrame();
    }
    elapsedMs = performance.now() - tStart;
  } finally {
    THREE.Vector3.prototype.clone = origV3Clone;
    THREE.Vector4.prototype.clone = origV4Clone;
  }

  assert.equal(v3Clones, 0, `Expected 0 Vector3.clone() calls across 1,000 steady-state frames, got ${v3Clones}`);
  assert.equal(v4Clones, 0, `Expected 0 Vector4.clone() calls across 1,000 steady-state frames, got ${v4Clones}`);
  assert.equal(hudEventCount, 1060);
  assert.equal(hudPayloadSameRef, true, "frame:hud must reuse world._hudPayload every frame");
  assert.equal(world._stepActors, refs.stepActors);
  assert.equal(world._sepActors, refs.sepActors);
  assert.equal(world._lockPos, refs.lockPos);
  assert.equal(world._mouse, refs.mouse);
  assert.equal(world.projectiles.list, refs.projList);
  assert.equal(boss.brain._rel, refs.aiRel);
  assert.equal(camera._rayHit, refs.camRayHit);
  assert.equal(camera._hits, refs.camHits);
  assert.ok(Number.isFinite(player.ch.position.x) && Number.isFinite(player.ch.position.z));
  assert.ok(elapsedMs < 3000, `1,000 full 3D combat frames took too long: ${elapsedMs.toFixed(1)}ms`);

  // Regression: PlayerBrain.react() and PlayerBrain.die() must handle characters without optional stagger/death clips.
  player.god = false;
  let deadEventSeen = false;
  engine.events.once("actor:dead", ({ actor }) => { if (actor === player) deadEventSeen = true; });
  player.brain.react(3, boss);
  player.receiveHit(boss, { damageMult: 100, flatDamage: 9999, hitWeight: 5 }, player.ch.position, { effectId: "lethal" });
  assert.equal(player.state, "dead");
  assert.equal(deadEventSeen, true);

  input.dispose();
  stage.dispose();
  console.log(`PASS [5/9] Full 3D combat + HitSweep + MaterialFx + 1,000-frame zero-clone audit (${elapsedMs.toFixed(1)}ms, v3Clones=${v3Clones})`);
}

// ---------------------------------------------------------------------------
// 6. BehaviorTree (Self & LowerPriority aborts), CbgRunner, EqsSampler & VfxSystem
// ---------------------------------------------------------------------------

function testAiSystemsAndVfxNotifies() {
  const geo = buildSyntheticArenaGeometry();
  const arenaJson = { playArea: { center: [0, 0, 0], radius: 24 } };
  const colWorld = new CollisionWorld(geo, arenaJson);
  const mockR = createMockRenderer();
  const stage = new Stage(null, { renderer: mockR });
  const input = new Input(null, { pointerLock: false });
  const engine = {
    events: new EventBus(),
    timeScale: new TimeScaleStack(),
    input,
    assets: new AssetManager(),
    debug: new DebugBridge(),
  };
  const camera = new OrbitCamera(stage.camera, colWorld, []);
  const world = new CombatWorld({ engine, stage, camera, collision: colWorld, arenaJson });

  // EqsSampler: donut sampling, strafe point scoring, and camera-front point selection.
  const donut = sampleDonutPoints(colWorld, new THREE.Vector3(0, 0, 0), { innerRadius: 4, outerRadius: 8, rings: 2, pointsPerRing: 8 });
  assert.equal(donut.length, 16);
  const strafe = pickStrafePoint(colWorld, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -5), {
    innerRadius: 4, outerRadius: 8, rings: 2, pointsPerRing: 12,
  }, 1.0);
  assert.ok(strafe && strafe.z > 0, "pickStrafePoint must favor forward-facing points away from close target");

  stage.camera.position.set(0, 2, -10);
  stage.camera.lookAt(0, 1, 0);
  stage.camera.updateMatrixWorld(true);
  const camFront = pickCameraFrontPoint(colWorld, stage.camera, new THREE.Vector3(0, 0, 0), { radius: 8, samples: 16, margin: 1 });
  assert.ok(camFront && camFront.z > 5, "pickCameraFrontPoint must pick point aligned with camera forward ray");

  // BehaviorTree Self + LowerPriority aborts & CbgRunner montageTag + poll conditions.
  const bGltf = buildSyntheticGltf({ idle: 1.0, slash: 0.6, rush: 0.6 });
  const bAnims = {
    forward: [0, 0, 1],
    capsule: { radius: 0.8, halfHeight: 1.3 },
    clips: {
      idle: { duration: 1.0, loop: true, events: [], notifies: [] },
      slash: {
        duration: 0.6,
        events: [
          { type: "behavior", time: 0.15, tag: "triggerCounter" },
          { type: "vfx", start: 0.1, end: 0.4, name: "ribbonFx" },
        ],
        notifies: [
          {
            class: "BAN_GSSpawnStaticMeshActor",
            start: 0.12,
            props: { StaticMeshActorSetting: { ObjectName: "DataAsset'PostGlitch'" } },
          },
        ],
      },
      rush: { duration: 0.6, events: [], notifies: [] },
    },
  };
  const bData = {
    stats: { hp: 1000, attack: 50, defense: 10, turnSpeed: 360, moveSpeed: { slow: 2, normal: 4, fast: 6 } },
    skills: {
      "10": { clip: "slash", cooldown: 0.1, ai: { rangeMin: 0, rangeMax: 5, heightMax: 3, angleScores: [10, 10, 10, 10, 10, 10, 10, 10], optimalMin: 0, optimalMax: 4, optimalScore: 5, cooldownScoreMax: 5, cooldownScorePerSec: 1 } },
      "20": { clip: "rush", cooldown: 0.1, ai: { rangeMin: 0, rangeMax: 30, heightMax: 3, angleScores: [10, 10, 10, 10, 10, 10, 10, 10], optimalMin: 0, optimalMax: 20, optimalScore: 5, cooldownScoreMax: 5, cooldownScorePerSec: 1 } },
    },
    effects: {},
    ai: {
      eqs: { generator: { innerRadius: 4, outerRadius: 8, rings: 2, pointsPerRing: 12 } },
      scoreConfig: { endSkillAddition: 0, endSkillSubtraction: 0, firstSkillRealComboAddition: 0, firstSkillRealComboSkillReduceNum: 0, realComboAddition: 0, otherComboSkillSubtraction: 0 },
      behaviorTree: {
        type: "selector",
        children: [
          {
            id: "closeAttack",
            type: "combo",
            lengthWeights: [{ length: 1, weight: 1 }],
            stages: [["10"]],
            topRandomPercent: 100,
            moveSpeed: "RUN",
            decorators: [{ type: "distanceAtMost", value: 4, abort: "LowerPriority" }],
          },
          {
            id: "wanderEqs",
            type: "eqsMove",
            acceptRadius: 0.5,
            decorators: [{ type: "fsmState", state: "BATTLE_ATTACK", abort: "Self" }],
          },
        ],
      },
      cbg: {
        rules: [
          {
            node: "onTag",
            trigger: { type: "montageTag", tag: "triggerCounter" },
            action: { do: "addBuff", buff: "tagFired" },
          },
          {
            node: "lowHp",
            trigger: {
              type: "poll",
              cooldown: 1.0,
              match: "all",
              conditions: [
                { type: "hpPct", op: "<=", value: 60 },
                { type: "distance", op: "<=", value: 15 },
              ],
            },
            action: { do: "addBuff", buff: "phase2" },
          },
        ],
      },
    },
  };
  const pActor = new Actor(world, {
    id: "p", team: "player", isPlayer: true,
    animator: new Animator(buildSyntheticGltf({}), { capsule: { radius: 0.4, halfHeight: 0.9 }, clips: {} }, "p"),
    controller: null,
    data: { stats: { hpMax: 400 } },
  });
  const bActor = new Actor(world, {
    id: "b", team: "enemy",
    animator: new Animator(bGltf, bAnims, "b"),
    controller: new CapsuleController(colWorld, bAnims.capsule),
    data: bData,
    trailFallbackBones: ["root", "weapon_tip"],
  });
  bActor.setBrain(new AIBrain({ idleClip: "idle" }));
  world.addActor(pActor, { role: "player" });
  world.addActor(bActor, { role: "boss" });

  // Start far away (dist=10) -> BT runs wanderEqs.
  pActor.reset(new THREE.Vector3(0, 0, 10), 0);
  bActor.reset(new THREE.Vector3(0, 0, 0), 0);
  bActor.brain.becomeAware("test");
  bActor.brain.bt.tick(0.016);
  assert.equal(bActor.brain.bt.taskNode?.id, "wanderEqs", "BT should start wanderEqs when target is 10m away");

  // Move player within 3m -> LowerPriority decorator on closeAttack MUST abort wanderEqs and switch to closeAttack!
  pActor.ch.position.set(0, 0, 3);
  bActor.brain.bt.tick(0.016);
  assert.equal(bActor.brain.bt.taskNode?.id, "closeAttack", "LowerPriority abort must interrupt wanderEqs");

  // Setup VfxSystem with ribbon + post ScreenPass glitch and advance through slash clip.
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const vfx = new VfxSystem(world, {
    textures: {},
    curves: {},
    systems: { ribbonFx: { kind: "ribbon", mode: "mask", texture: "t", tint: [1, 1, 1], life: 0.3 } },
    post: { settings: { PostGlitch: { blur: [[0, 0.02], [0.3, 0]], glitch: [[0, 0.4], [0.3, 0]], dir: [-1, 0] } } },
  });
  vfx.tex.t = tex;
  world.vfx = vfx;

  // Step through t=0.12 (ScreenPass trigger) and t=0.15 (CBG montageTag) with HP=50% (CBG poll).
  bActor.hp = 500;
  for (let i = 0; i < 15; i++) {
    world.step(0.02, "fight");
  }
  assert.equal(bActor.hasBuff("tagFired"), true, "CbgRunner montageTag must fire buff");
  assert.equal(bActor.hasBuff("phase2"), true, "CbgRunner poll conditions must fire buff");
  assert.equal(vfx.post.mesh.visible, true, "BAN_GSSpawnStaticMeshActor must activate ScreenPass");
  assert.equal(vfx.ribbons.size, 1, "Active vfx ribbon interval must spawn Ribbon");

  // Self abort test: switch fsm away from BATTLE_ATTACK while wanderEqs runs.
  pActor.ch.position.set(0, 0, 12);
  bActor.state = "idle";
  bActor.brain.skill = null;
  bActor.brain.bt.reset();
  bActor.brain.bt.tick(0.016);
  assert.equal(bActor.brain.bt.taskNode?.id, "wanderEqs");
  bActor.brain.fsm = "BATTLE_WANDER";
  assert.equal(bActor.brain.bt.checkAborts(), true, "Self abort must detect invalidated fsmState decorator");

  vfx.dispose();
  input.dispose();
  stage.dispose();
  console.log("PASS [6/9] BehaviorTree aborts, CbgRunner rules, EqsSampler & VfxSystem notifies/ScreenPass");
}

// ---------------------------------------------------------------------------
// 6. ScreenGrab downsampling + SpriteLayer/Ribbon idle culling & forceSinglePass
// ---------------------------------------------------------------------------

function testScreenGrabAndVfxCulling() {
  // Default scales and clamping.
  assert.equal(new ScreenGrab({ mobile: true }).scale, 0.5);
  assert.equal(new ScreenGrab({ mobile: false }).scale, 0.75);
  assert.equal(new ScreenGrab({ scale: 0.05 }).scale, 0.25);
  assert.equal(new ScreenGrab({ scale: 2.5 }).scale, 1.0);
  assert.equal(new ScreenGrab({ scale: Number.NaN }).scale, 0.75);

  // Case A: Non-MSAA WebGL2 hardware blit downsample with active SCISSOR_TEST.
  const rBlit = createMockRenderer({ width: 1920, height: 1080, samples: 0, scissorEnabled: true });
  const grab = new ScreenGrab({ mobile: true }); // 0.5x -> 960x540
  const u1 = { value: null };
  const u2 = { value: null };
  grab.users.push(u1, u2);

  rBlit._setFrame(1);
  assert.equal(grab.grab(rBlit), true);
  assert.equal(grab.mode, "blit-downsample");
  assert.deepEqual([grab.res.x, grab.res.y], [1920, 1080], "uRes must remain full drawing-buffer resolution");
  assert.deepEqual([grab.captureSize.x, grab.captureSize.y], [960, 540], "Mobile 0.5x capture must be 960x540");
  assert.equal(rBlit._calls.blit.length, 1);
  const b0 = rBlit._calls.blit[0];
  assert.deepEqual([b0.sx0, b0.sy0, b0.sx1, b0.sy1, b0.dx0, b0.dy0, b0.dx1, b0.dy1], [0, 0, 1920, 1080, 0, 0, 960, 540]);
  assert.equal(b0.scissor, false, "SCISSOR_TEST must be disabled during gl.blitFramebuffer");
  assert.equal(rBlit._getState().scissor, true, "SCISSOR_TEST must be restored after blitFramebuffer");
  assert.equal(rBlit._getState().readFbo, null, "READ_FRAMEBUFFER must be restored");
  assert.equal(rBlit._getState().drawFbo, null, "DRAW_FRAMEBUFFER must be restored");
  assert.equal(u1.value, grab.texture);
  assert.equal(u2.value, grab.texture);

  // Same-frame deduplication vs forced re-grab.
  assert.equal(grab.grab(rBlit), false, "Duplicate grab in same frame must be skipped");
  assert.equal(rBlit._calls.blit.length, 1);
  assert.equal(grab.grab(rBlit, true), true, "Forced grab in same frame must execute");
  assert.equal(rBlit._calls.blit.length, 2);

  // Window resize disposes old WebGLRenderTarget and updates users.
  let oldRtDisposed = false;
  const oldRt = grab.rt;
  const origDispose = oldRt.dispose.bind(oldRt);
  oldRt.dispose = () => { oldRtDisposed = true; origDispose(); };
  rBlit._setSize(1280, 720);
  rBlit._setFrame(2);
  assert.equal(grab.grab(rBlit), true);
  assert.equal(oldRtDisposed, true, "Old downsampled RenderTarget must be disposed on resize");
  assert.deepEqual([grab.res.x, grab.res.y], [1280, 720]);
  assert.deepEqual([grab.captureSize.x, grab.captureSize.y], [640, 360]);
  assert.equal(u1.value, grab.rt.texture);

  // Dynamic setScale(1.0) transitions cleanly to full-res copyFramebufferToTexture and disposes RT.
  let rt2Disposed = false;
  const rt2 = grab.rt;
  const origDispose2 = rt2.dispose.bind(rt2);
  rt2.dispose = () => { rt2Disposed = true; origDispose2(); };
  grab.setScale(1.0);
  assert.equal(grab.grab(rBlit), true);
  assert.equal(rt2Disposed, true);
  assert.equal(grab.rt, null);
  assert.equal(grab.mode, "copy-full");
  assert.deepEqual([grab.captureSize.x, grab.captureSize.y], [1280, 720]);

  // Case B: MSAA default framebuffer (SAMPLES = 4) must NOT call scaled blitFramebuffer (would cause GL_INVALID_OPERATION).
  const rMsaa = createMockRenderer({ width: 1920, height: 1080, samples: 4 });
  const grabMsaa = new ScreenGrab({ scale: 0.5 });
  rMsaa._setFrame(1);
  assert.equal(grabMsaa.grab(rMsaa), true);
  assert.equal(rMsaa._calls.blit.length, 0, "Scaled blitFramebuffer must never be invoked on MSAA framebuffer");
  assert.equal(rMsaa._calls.copyFramebuffer.length, 1);
  assert.equal(grabMsaa.mode, "copy-full-msaa-fallback");
  assert.deepEqual([grabMsaa.captureSize.x, grabMsaa.captureSize.y], [1920, 1080]);

  // Case C: Blit throws -> falls back to copyFramebufferToTexture without failing permanently.
  const rBlitErr = createMockRenderer({ width: 800, height: 600, samples: 0, throwOnBlit: true });
  const grabFallback = new ScreenGrab({ scale: 0.5 });
  rBlitErr._setFrame(1);
  assert.equal(grabFallback.grab(rBlitErr), true);
  assert.equal(grabFallback.mode, "copy-full");
  assert.equal(grabFallback.failed, false);

  // Case D: Copy throws -> marks failed and stops retrying.
  const rCopyErr = createMockRenderer({ width: 800, height: 600, samples: 0, hasBlit: false, throwOnCopy: true });
  const grabErr = new ScreenGrab({ scale: 1.0 });
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    rCopyErr._setFrame(1);
    assert.equal(grabErr.grab(rCopyErr), false);
    assert.equal(grabErr.failed, true);
    assert.equal(grabErr.mode, "failed");
    rCopyErr._setFrame(2);
    assert.equal(grabErr.grab(rCopyErr), false);
    assert.equal(rCopyErr._calls.copyFramebuffer.length, 0);
  } finally {
    console.warn = origWarn;
  }

  // Case E: SpriteLayer & Ribbon idle visibility culling + forceSinglePass + zero idle screen grabs.
  const scene = new THREE.Scene();
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const idleGrab = new ScreenGrab({ scale: 0.5 });
  const layer = new SpriteLayer(scene, tex, { distort: 0.04, screen: idleGrab, max: 16 });
  const ribbon = new Ribbon(scene, tex, { mode: "distort", maskTex: tex, screen: idleGrab, max: 16 });

  assert.equal(layer.mesh.visible, false, "Empty SpriteLayer must start invisible");
  assert.equal(ribbon.mesh.visible, false, "Empty Ribbon must start invisible");
  assert.equal(layer.mesh.material.forceSinglePass, true, "SpriteLayer must use forceSinglePass");
  assert.equal(ribbon.mesh.material.forceSinglePass, true, "Ribbon must use forceSinglePass");

  // Calling onBeforeRender while empty must trigger ZERO framebuffer copies.
  rBlit._setFrame(10);
  layer.mesh.onBeforeRender(rBlit);
  ribbon.mesh.onBeforeRender(rBlit);
  assert.equal(idleGrab.grabCount, 0, "Idle distort VFX must perform zero ScreenGrab copies");

  // Spawning 1 particle makes mesh visible and allows grab; expiry hides it again.
  layer.spawn(0, 0, 0, 0, 0, 0, { size: [1, 1], life: 0.2, color: [1, 1, 1] });
  layer.update(0.05);
  assert.equal(layer.mesh.visible, true);
  layer.mesh.onBeforeRender(rBlit);
  assert.equal(idleGrab.grabCount, 1);
  layer.update(0.5);
  assert.equal(layer.mesh.visible, false, "SpriteLayer must hide again once all particles expire");

  // Ribbon needs >= 2 points to become visible; expiring hides it again.
  const pA = new THREE.Vector3(0, 0, 0), pB = new THREE.Vector3(0, 1, 0);
  ribbon.update(0.016, true, pA, pB);
  assert.equal(ribbon.mesh.visible, false);
  ribbon.update(0.016, true, pA, pB);
  assert.equal(ribbon.mesh.visible, true);
  rBlit._setFrame(11);
  ribbon.mesh.onBeforeRender(rBlit);
  assert.equal(idleGrab.grabCount, 2);
  ribbon.update(1.0, false);
  assert.equal(ribbon.mesh.visible, false);

  grab.dispose();
  grabMsaa.dispose();
  idleGrab.dispose();
  console.log("PASS [7/9] ScreenGrab downsampling (WebGL2 blit + MSAA fallback + resize) & VFX idle culling");
}

// ---------------------------------------------------------------------------
// 7. Stage.warmUp() & Action3DEngine.warmUp() + FPS ring buffer
// ---------------------------------------------------------------------------

async function testStageAndEngineWarmUp() {
  const mockR = createMockRenderer({ hasCompileAsync: true });
  const stage = new Stage(null, { mobile: false, renderer: mockR });

  // Visible mesh with ready DataTexture, hidden alternate form mesh, skipWarmUp debug mesh, and unready Texture.
  const readyTex = new THREE.DataTexture(new Uint8Array([255, 128, 64, 255]), 1, 1);
  const unreadyTex = new THREE.Texture(); // image is null -> must NOT be uploaded
  const heroMat = new THREE.MeshStandardMaterial({ name: "heroMat", map: readyTex, transparent: false, depthWrite: true });
  const bossMat = new THREE.MeshStandardMaterial({ name: "bossMat", map: readyTex, roughnessMap: unreadyTex });

  const heroRoot = new THREE.Group();
  heroRoot.name = "heroRoot";
  heroRoot.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), heroMat));

  const hiddenForm = new THREE.Group();
  hiddenForm.name = "hiddenForm";
  hiddenForm.visible = false;
  hiddenForm.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ name: "altFormMat" })));

  const bossRoot = new THREE.Group();
  bossRoot.name = "bossRoot";
  bossRoot.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), bossMat));

  const debugWire = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial({ wireframe: true }));
  debugWire.name = "collisionWire";
  debugWire.visible = false;
  debugWire.userData.skipWarmUp = true;

  stage.scene.add(heroRoot, hiddenForm, bossRoot, debugWire);

  // Register Cloud Step transparent+emissive variant and Immobilize emissive variant.
  stage.registerWarmUpVariant({
    root: heroRoot,
    mutate(m) {
      m.transparent = true;
      m.depthWrite = false;
      if (m.emissive && m.map && !m.emissiveMap) m.emissiveMap = m.map;
    },
  });
  stage.registerWarmUpVariant({
    root: bossRoot,
    mutate(m) {
      if (m.emissive && m.map && !m.emissiveMap) m.emissiveMap = m.map;
    },
  });

  // Also test transient extraObjects (Arcs shared geo + disposable temp box geo).
  const sharedGeo = new THREE.PlaneGeometry(1, 1);
  let sharedDisposed = false;
  sharedGeo.dispose = () => { sharedDisposed = true; };
  const tempGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
  let tempDisposed = false;
  const origTempDispose = tempGeo.dispose.bind(tempGeo);
  tempGeo.dispose = () => { tempDisposed = true; origTempDispose(); };
  const tempMesh = new THREE.Mesh(tempGeo, new THREE.MeshBasicMaterial({ name: "ghostMat" }));
  tempMesh.userData.disposeGeometryAfterWarmUp = true;
  const sharedMesh = new THREE.Mesh(sharedGeo, new THREE.MeshBasicMaterial({ name: "arcMat" }));

  const stats = await stage.warmUp({ extraObjects: [sharedMesh, tempMesh] });

  assert.equal(stats.skipped, false);
  assert.equal(stats.usedAsync, true);
  assert.equal(stats.compiledPasses, 3, "Expected 1 base scene pass + 2 variant passes");
  assert.equal(stats.variantPasses, 2);
  assert.equal(stats.extraObjectsCompiled, 2);
  assert.equal(stats.texturesInitialized, 1, "Only the ready DataTexture should be initialized (not unready Texture)");
  assert.equal(mockR._calls.initTexture[0], readyTex);

  // Verify base pass excluded skipWarmUp debug wireframe and included hiddenForm + __3a_warmup__.
  const basePass = mockR._calls.compileAsync[0];
  assert.equal(basePass.childNames.includes("collisionWire"), false, "skipWarmUp object must be detached during compile");
  assert.equal(basePass.childNames.includes("hiddenForm"), true, "Hidden alternate forms must be compiled");
  assert.equal(basePass.childNames.includes("__3a_warmup__"), true, "Extra template objects must be mounted during compile");

  // Verify variant 1 actually compiled with transparent=true, depthWrite=false, emissiveMap=readyTex.
  const v1 = mockR._calls.compileAsync[1].matStates[0];
  assert.equal(v1.transparent, true);
  assert.equal(v1.depthWrite, false);
  assert.equal(v1.emissiveMap, readyTex);

  // Verify variant 2 actually compiled with emissiveMap=readyTex.
  const v2 = mockR._calls.compileAsync[2].matStates[0];
  assert.equal(v2.emissiveMap, readyTex);

  // Verify 100% clean post-warmUp restoration!
  assert.equal(heroMat.transparent, false, "heroMat.transparent must be restored");
  assert.equal(heroMat.depthWrite, true, "heroMat.depthWrite must be restored");
  assert.equal(heroMat.emissiveMap, null, "heroMat.emissiveMap must be restored");
  assert.equal(bossMat.emissiveMap, null, "bossMat.emissiveMap must be restored");
  assert.equal(hiddenForm.visible, false, "hiddenForm.visible must stay false");
  assert.equal(stage.scene.children.includes(debugWire), true, "skipWarmUp mesh must be re-attached");
  assert.equal(stage.scene.children.some((c) => c.name === "__3a_warmup__"), false, "Temporary warm-up group must be removed");
  assert.equal(tempDisposed, true, "Disposable temp geometry must be freed");
  assert.equal(sharedDisposed, false, "Shared Arcs geometry must NOT be disposed");

  // Exception safety: throwing inside variant compile pass MUST still restore materials and scene graph!
  const mockErr = createMockRenderer({ hasCompileAsync: true, throwOnCompileCall: 1 });
  const stageErr = new Stage(null, { renderer: mockErr });
  const mSafe = new THREE.MeshStandardMaterial({ transparent: false, depthWrite: true });
  const gSafe = new THREE.Group();
  gSafe.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mSafe));
  const skipErr = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  skipErr.userData.skipWarmUp = true;
  stageErr.scene.add(gSafe, skipErr);
  stageErr.registerWarmUpVariant({
    root: gSafe,
    mutate(m) { m.transparent = true; m.depthWrite = false; },
  });
  await assert.rejects(() => stageErr.warmUp(), /Simulated compile failure #1/);
  assert.equal(mSafe.transparent, false, "Material must be restored even when compileAsync throws");
  assert.equal(mSafe.depthWrite, true, "depthWrite must be restored even when compileAsync throws");
  assert.equal(stageErr.scene.children.includes(skipErr), true, "skipWarmUp object must be restored on throw");

  // Sync fallback when compileAsync is absent.
  const mockSync = createMockRenderer({ hasCompileAsync: false });
  const stageSync = new Stage(null, { renderer: mockSync });
  stageSync.scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
  const syncStats = await stageSync.warmUp();
  assert.equal(syncStats.usedAsync, false);
  assert.equal(syncStats.compiledPasses, 1);
  assert.equal(mockSync._calls.compile.length, 1);

  // Action3DEngine.warmUp() integration + O(1) FPS ring buffer wrap-around test.
  const engineR = createMockRenderer({ hasCompileAsync: true });
  const engine = new Action3DEngine({ touch: false, stageOptions: { renderer: engineR } });
  const mockWorld = new CombatWorld({
    engine,
    stage: engine.stage,
    camera: new OrbitCamera(engine.stage.camera, null, []),
    collision: null,
    arenaJson: {},
  });
  mockWorld.vfx = new VfxSystem(mockWorld, { textures: {}, systems: {}, curves: {} });
  engine.world = mockWorld;
  const engStats = await engine.warmUp();
  assert.equal(engStats.extraObjectsCompiled, 3, "Action3DEngine.warmUp must include Arc + rigid Ghost + skinned Ghost");

  // Test FPS ring buffer before and after 120-sample wrap-around.
  assert.equal(engine.fps(), 0);
  for (let i = 0; i < 60; i++) engine._recordFrameMs(16.0);
  assert.ok(Math.abs(engine.fps() - 62.5) < 1e-6);
  // Overwrite entire 120-sample ring with 10ms frames -> exact 100 fps.
  for (let i = 0; i < 120; i++) engine._recordFrameMs(10.0);
  assert.ok(Math.abs(engine.fps() - 100.0) < 1e-6, `Expected 100.0 fps after ring wrap, got ${engine.fps()}`);

  stage.dispose();
  stageErr.dispose();
  stageSync.dispose();
  engine.stage.dispose();
  engine.input.dispose();
  console.log("PASS [8/9] Stage.warmUp() + variant/texture/exception safety + Action3DEngine FPS ring");
}

// ---------------------------------------------------------------------------
// 8. Optional real Wukong arena regression (skipped cleanly when repo absent)
// ---------------------------------------------------------------------------

async function testRealWukongArenaParity() {
  const colPath = join(WK_ASSETS, "arena/collision.bin");
  const arenaPath = join(WK_ASSETS, "arena/arena.json");
  if (!existsSync(colPath) || !existsSync(arenaPath)) {
    console.log("SKIP [9/9] Real Wukong arena regression (external game repo not present)");
    return;
  }
  await MeshoptDecoder.ready;
  const arenaJson = JSON.parse(await readFile(arenaPath, "utf8"));
  const colBytes = new Uint8Array(await readFile(colPath));
  const geo = parseCollisionBinary(colBytes, MeshoptDecoder);
  const colWorld = new CollisionWorld(geo, arenaJson);

  // Bit-for-bit parity between zero-alloc shapecast raycast, allocating groundAt(), and three-mesh-bvh raycastFirst() across 25 points.
  const out = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };
  const refRay = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  const ps = arenaJson.playerSpawn.pos;
  for (let i = 0; i < 25; i++) {
    const a = (i / 25) * Math.PI * 2;
    const x = ps[0] + Math.cos(a) * 6;
    const z = ps[2] + Math.sin(a) * 6;
    const ref = colWorld.groundAt(x, z, ps[1] + 5, 20);
    const pooled = colWorld.groundAt(x, z, ps[1] + 5, 20, out);
    refRay.origin.set(x, ps[1] + 5, z);
    const bvhHit = colWorld.bvh.raycastFirst(refRay, THREE.DoubleSide, 0, 20);
    assert.equal(Boolean(ref), Boolean(pooled));
    assert.equal(Boolean(bvhHit), Boolean(pooled));
    if (ref && bvhHit) {
      assert.equal(pooled, out);
      assert.ok(ref.point.distanceTo(out.point) < 1e-6);
      assert.ok(ref.normal.distanceTo(out.normal) < 1e-6);
      assert.ok(Math.abs(ref.distance - out.distance) < 1e-6);
      assert.ok(bvhHit.point.distanceTo(out.point) < 1e-5, "Zero-alloc shapecast raycast must match bvh.raycastFirst");
      assert.ok(Math.abs(bvhHit.distance - out.distance) < 1e-5);
    }
  }

  // Also verify 100 oblique camera-like rays on the 846,228-triangle real arena against bvh.raycastFirst.
  const obOrigin = new THREE.Vector3();
  const obDir = new THREE.Vector3();
  let obHits = 0;
  for (let i = 0; i < 100; i++) {
    const yaw = (i / 100) * Math.PI * 2;
    const pitch = -0.5 + (i % 7) * 0.16;
    obOrigin.set(ps[0] + Math.cos(yaw * 3) * 4, ps[1] + 1.8, ps[2] + Math.sin(yaw * 2) * 4);
    obDir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).normalize();
    refRay.origin.copy(obOrigin);
    refRay.direction.copy(obDir);
    const bvhHit = colWorld.bvh.raycastFirst(refRay, THREE.DoubleSide, 0, 12);
    const got = colWorld.raycast(obOrigin, obDir, 12, out);
    assert.equal(Boolean(bvhHit), Boolean(got), `WKC1 oblique ray #${i} hit/miss mismatch`);
    if (bvhHit && got) {
      obHits++;
      assert.ok(bvhHit.point.distanceTo(got.point) < 1e-4);
      assert.ok(Math.abs(bvhHit.distance - got.distance) < 1e-4);
    }
  }
  assert.ok(obHits > 20, `Expected substantial oblique hits on WKC1 arena, got ${obHits}`);

  // 500 consecutive CapsuleController steps across the 846,228-triangle real arena.
  const ctl = new CapsuleController(colWorld, { radius: 0.4, halfHeight: 0.9 }, { limitArea: false, areaLatch: true });
  const pos = new THREE.Vector3(...ps);
  const delta = new THREE.Vector3();
  const t0 = performance.now();
  for (let i = 0; i < 500; i++) {
    const ang = i * 0.04;
    delta.set(Math.cos(ang) * 0.08, 0, Math.sin(ang) * 0.08);
    ctl.move(pos, delta, 1 / 60);
  }
  const dtMs = performance.now() - t0;
  assert.equal(ctl.grounded, true);
  assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z));

  // Verify Wukong spells.js registers warm-up variants cleanly via Stage.registerWarmUpVariant.
  const spellsPath = join(WK_ROOT, "src", "features", "spells.js");
  const mainPath = join(WK_ROOT, "src", "main.js");
  if (existsSync(spellsPath) && existsSync(mainPath)) {
    const spellsSrc = await readFile(spellsPath, "utf8");
    const mainSrc = await readFile(mainPath, "utf8");
    assert.ok(spellsSrc.includes("registerWarmUpVariant"), "spells.js must delegate warm-up variants to Stage");
    assert.ok(!spellsSrc.includes("renderer.compile("), "spells.js must not call renderer.compile() prematurely");
    assert.ok(mainSrc.includes("await engine.warmUp()"), "main.js must await engine.warmUp() after mounting all plugins");
  }
  console.log(`PASS [9/9] Real 846k-tri WKC1 collision parity, 500-step benchmark (${dtMs.toFixed(1)}ms) & Wukong warmUp wiring`);
}

async function testChunkStreamerAndObbGrid() {
  // 1. ObbSpatialGrid rotated thin-wall test: 45-deg wall (halfExtents 3.5m x 0.4m) must NOT block phantom diagonal AABB corner!
  const grid = new ObbSpatialGrid({ cellSize: 4.0 });
  const q45 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4);
  grid.registerInstances({
    bMin: [-3.5, 0, -0.4],
    bMax: [3.5, 4.0, 0.4],
    items: [{ p: [0, 0, 0], q: [q45.x, q45.y, q45.z, q45.w], s: [1, 1, 1] }],
    category: "building",
    chunkId: "chunk_test",
  });
  assert.ok(grid.size > 0);
  // Point at (+1.8, +1.8) is 2.54m perpendicular along local Z (> 0.4 + 0.36 = 0.76m), inside world AABB [-2.76, +2.76]^2 -> MUST be clear!
  assert.equal(grid.isBlocked(1.8, 0.5, 1.8, 0.36), false, "OBB must not block phantom corner of rotated AABB");
  // While (-1.8, +1.8) lies right ON the 45-deg wall centerline -> MUST be blocked!
  assert.equal(grid.isBlocked(-1.8, 0.5, 1.8, 0.36), true, "OBB must block point along rotated wall axis");
  // Point inside center (0, 0) must push out cleanly!
  const p = new THREE.Vector3(0, 0.5, 0);
  const nrm = new THREE.Vector2();
  assert.equal(grid.resolveCapsule(p, 0.72, 1.65, 0.36, 3, nrm), true);
  assert.equal(grid.isBlocked(p.x, p.y, p.z, 0.32), false, "Capsule pushed out of OBB center must be clear");
  assert.ok(Math.abs(nrm.length() - 1) < 1e-4);
  // Rooftop ground height at (0, 0) from y = 4.2 -> 4.0m
  assert.ok(Math.abs(grid.sampleGroundHeight(0, 4.2, 0) - 4.0) < 1e-4);
  grid.evictChunk("chunk_test");
  assert.equal(grid.size, 0, "evictChunk must clean up all empty cells");

  // 2. ChunkStreamer frame-budgeted commit drain + distant teleport pre-eviction!
  const evicted = [];
  const streamer = new ChunkStreamer({
    chunks: [
      { id: "chunk_0_0", cx: 0, cz: 0, center: [0, 0], file: "c00" },
      { id: "chunk_4_0", cx: 4, cz: 0, center: [512, 0], file: "c40" },
    ],
    activeDist: 140,
    midDist: 210,
    hideDist: 250,
    maxLoaded: 4,
    loadChunk: async (rec, { enqueue, markReady }) => {
      let n = 0;
      for (let i = 0; i < 4; i++) {
        enqueue(() => { if (++n === 4) markReady(); });
      }
    },
    onEvictChunk: (rec) => evicted.push(rec.id),
  });
  await streamer.bootstrap(0, 0);
  while (!streamer.coreReady) streamer.drainCommits();
  assert.equal(streamer.loaded.get("chunk_0_0")?.state, "ready");

  // Add dummy extra chunks so loaded.size > 4, then teleport to +512m -> chunk_0_0 (>250m) pre-evicts!
  for (let k = 1; k <= 4; k++) {
    streamer.loaded.set(`dummy_${k}`, { id: `dummy_${k}`, center: [512, 0], state: "ready" });
  }
  streamer.update(1000, 512, 0, true);
  assert.equal(evicted.includes("chunk_0_0"), true, "Distant chunk must evict on cross-city teleport");

  // 3. GeometryPack ("3AGP") round-trip zero-copy test!
  const srcBox = new THREE.BoxGeometry(2, 3, 4);
  const vCnt = srcBox.getAttribute("position").count;
  const palIdx = new Uint8Array(vCnt).fill(42);
  srcBox.setAttribute("color", new THREE.BufferAttribute(palIdx, 1, true));
  const packedBytes = encodeGeometryPack({
    mesh_a: [{ geometry: srcBox, matName: "mi_brick" }],
    mesh_b: [{ geometry: new THREE.SphereGeometry(1, 8, 6), matName: "mi_metal" }],
  });
  const unpacked = parseGeometryPack(packedBytes);
  assert.equal(unpacked.mesh_a.length, 1);
  assert.equal(unpacked.mesh_a[0].matName, "mi_brick");
  assert.equal(unpacked.mesh_a[0].geometry.getAttribute("position").count, vCnt);
  assert.equal(unpacked.mesh_a[0].geometry.getAttribute("color").array[0], 42);
  assert.equal(unpacked.mesh_b.length, 1);

  // 4. StaticBatchGroup (`THREE.BatchedMesh` draw-call combiner + per-instance raycast hit resolution!)
  const batchGroup = new StaticBatchGroup();
  const sharedMat = new THREE.MeshStandardMaterial();
  batchGroup.addBatch({
    bucketKey: "mat_shared",
    material: sharedMat,
    geometry: new THREE.BoxGeometry(2, 2, 2),
    items: [{ p: [0, 0, -5], q: [0, 0, 0, 1], s: [1, 1, 1] }],
    meshId: "m_box",
    meta: { name: "BoxBuilding" },
  });
  batchGroup.addBatch({
    bucketKey: "mat_shared",
    material: sharedMat,
    geometry: new THREE.BoxGeometry(1, 1, 1),
    items: [{ p: [6, 0, -5], q: [0, 0, 0, 1], s: [1, 1, 1] }],
    meshId: "m_small",
    meta: { name: "SmallProp" },
  });
  const built = batchGroup.buildMeshes();
  assert.equal(built.length, 1, "Two distinct geometries sharing material must merge into ONE BatchedMesh draw call!");
  built[0].updateMatrixWorld(true);
  const rc = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1), 0.1, 20);
  const hits = rc.intersectObject(built[0], false);
  assert.ok(hits.length > 0);
  const resolved = StaticBatchGroup.resolveHit(hits[0]);
  assert.equal(resolved?.meshId, "m_box");
  assert.equal(resolved?.meta?.name, "BoxBuilding");

  // 5. Stage smart shadow throttle + CrowdLodScheduler distance/frustum throttling!
  const mockR = createMockRenderer();
  mockR.shadowMap.enabled = true;
  const stg = new Stage(null, { renderer: mockR });
  stg.sun = new THREE.DirectionalLight(0xffffff, 2);
  stg.scene.add(stg.sun, stg.sun.target);
  stg.configureShadowThrottle({ enabled: true, minMoveDist: 4.0, maxIntervalFrames: 5 });
  assert.equal(mockR.shadowMap.autoUpdate, false);
  mockR.shadowMap.needsUpdate = false;
  stg.followSun(new THREE.Vector3(1, 0, 1)); // moved < 4m after markShadowDirty at (0,0,0) -> still clean
  assert.equal(mockR.shadowMap.needsUpdate, false);
  stg.followSun(new THREE.Vector3(10, 0, 0)); // moved >= 4m -> marks dirty!
  assert.equal(mockR.shadowMap.needsUpdate, true);
  stg.dispose();

  const crowd = new CrowdLodScheduler({ fullRateDist: 20, halfRateDist: 40, quarterRateDist: 70, cullDist: 100 });
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
  cam.position.set(0, 2, 10);
  cam.lookAt(0, 1, 0);
  cam.updateMatrixWorld(true);
  crowd.beginFrame(cam);
  const st = { visible: false, animate: false, animDt: 0 };
  // Near in-frustum entity -> full rate
  assert.ok(Math.abs(crowd.evaluate(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 5), 0.016, 0, st) - 0.016) < 1e-6);
  assert.equal(st.visible, true);
  // Beyond cullDist -> hidden & 0 dt
  assert.equal(crowd.evaluate(new THREE.Vector3(0, 0, -150), new THREE.Vector3(0, 0, 0), 0.016, 0, st), 0);
  assert.equal(st.visible, false);

  console.log("PASS [10/10] ChunkStreamer + ObbSpatialGrid + GeometryPack + StaticBatchGroup + ShadowThrottle + CrowdLod");
}

// Execute all 10 test groups
testEventBusAndInput();
testCollisionAndCapsule();
testOrbitCamera();
testAnimatorIndexAndRootMotion();
testFullCombatAndAllocationAudit();
testAiSystemsAndVfxNotifies();
testScreenGrabAndVfxCulling();
await testStageAndEngineWarmUp();
await testRealWukongArenaParity();
await testChunkStreamerAndObbGrid();
console.log("ALL 3A ACTION-3D PERF, DOWNSAMPLING & WARMUP TESTS PASSED");
