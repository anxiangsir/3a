// Full verification suite for 3a.js (core, unified coach, action-3d, fsm-2d, 2D toolkit, and Silksong adapter bridge).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import vm from "node:vm";
import * as THREE from "three";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

import { EventBus, TimeScaleStack, Catalog, AssetManager, DebugBridge, Input, mapConcurrent, fetchBytesWithRetry } from "../packages/core/index.js";
import { CoachEngine, gradeTiming } from "../packages/coach/index.js";
import {
  CollisionWorld,
  CapsuleController,
  parseCollisionBinary,
  computeDamage,
  Actor,
  AIBrain,
  CombatWorld,
  Animator,
  PlayerLocomotion,
  FlashLights,
  VfxSystem,
  normalizeClipMeta,
  hFovToVFovDeg,
  arenaYawToActorYaw,
  pointInBoxMarker,
} from "../packages/action-3d/index.js";
import { normalizeCatalog2D, EASE_2D, smoothDamp, pickCameraLockArea } from "../packages/fsm-2d/index.js";

const ROOT = join(import.meta.dir, "..");
const firstExisting = (paths) => paths.find((p) => existsSync(p)) || paths[0];
const WK_ASSETS = firstExisting([
  join(ROOT, "..", "3a_games", "wukong-tiger-engine", "assets"),
  join(ROOT, "example", "wukong-tiger-engine", "assets"),
  join(ROOT, "rebuild", "wukong-tiger-engine", "assets"),
  join(ROOT, "wukong-tiger-engine", "assets"),
  join(ROOT, "..", "wukong-tiger-engine", "assets"),
]);
const SS_ROOT = firstExisting([
  join(ROOT, "..", "3a_games", "silksong-beastfly-rebuild"),
  join(ROOT, "example", "silksong-beastfly-rebuild"),
  join(ROOT, "rebuild", "silksong-beastfly-rebuild"),
  join(ROOT, "silksong-beastfly-rebuild"),
  join(ROOT, "..", "silksong-beastfly-rebuild"),
  join(ROOT, "..", "..", "silksong-beastfly-rebuild"),
]);

async function testCore() {
  const bus = new EventBus();
  let seen = 0;
  const off = bus.on("hit", (v) => { seen += v; });
  bus.emit("hit", 3);
  off();
  bus.emit("hit", 5);
  assert.equal(seen, 3);

  const ts = new TimeScaleStack();
  ts.setChannel("enemy", 0.25);
  assert.equal(ts.channel("enemy"), 0.25);
  assert.equal(ts.channel("player"), 1);
  ts.playEffect("hitstop", { scale: 0.1, blendIn: 0.05, total: 0.2, blendOut: 0.05 });
  assert.ok(Math.abs(ts.evaluateGlobal(0.1) - 0.1) < 1e-6);
  assert.equal(ts.evaluateGlobal(0.2), 1);

  const cat = new Catalog();
  cat.addEntry({
    id: "enc-1",
    name: "Test Encounter",
    arenas: { arena1: { label: "Arena 1" } },
    modes: [{ id: "m1", arena: "arena1", order: 1 }],
    load: async () => ({ id: "enc-1", install: () => ({ ok: true }) }),
  });
  const mod = await cat.ensureLoaded("enc-1", {});
  assert.equal(mod.ok, true);
  assert.equal(cat.getModuleForArena("arena1"), mod);

  const am = new AssetManager({ baseUrl: "/assets/sample" });
  assert.equal(am.resolveUrl("assets/arena/arena.json"), "/assets/sample/arena/arena.json");
  console.log("PASS 3a/core");
}

// The runtime-control contract every 3a runtime publishes as window.__3A_DEBUG__, driven by a fake simulation that
// draws one random number per frame the way gameplay code does.
function testDebugBridge() {
  const nativeRandom = Math.random;
  const sim = { frames: 0, draws: [], looping: false };
  const bridge = new DebugBridge({ qa: true, seed: 7 });
  try {
    bridge.attach({
      state: () => ({ frames: sim.frames }),
      step: () => { sim.frames++; sim.draws.push(Math.random()); },
      reset: () => { sim.frames = 0; sim.draws = []; },
      startLoop: () => { if (!bridge.paused) sim.looping = true; },
      stopLoop: () => { sim.looping = false; },
    });
    const dbg = bridge.api;
    assert.equal(dbg.paused, true, "qa mode must boot with the bridge holding the simulation clock");

    dbg.reset();
    assert.deepEqual(dbg.step(1 / 60, 3), { frames: 3 });
    const firstRun = sim.draws;

    // Replay while another consumer draws between frames: three.js takes object UUIDs from Math.random while rendering.
    dbg.reset(7);
    dbg.step();
    Math.random();
    Math.random();
    dbg.step(1 / 60, 2);
    assert.deepEqual(sim.draws, firstRun, "reset(seed) must replay the same per-frame random draws");

    dbg.reset(8);
    dbg.step(1 / 60, 3);
    assert.notDeepEqual(sim.draws, firstRun, "a different seed must change the random stream");

    assert.throws(() => dbg.step(0), RangeError);
    assert.throws(() => dbg.step(1 / 60, 1.5), RangeError);
    assert.throws(() => dbg.reset(-1), RangeError);
    assert.throws(() => bridge.attach({ onReset() {} }), TypeError);
    assert.equal(sim.frames, 3, "rejected calls must not advance or reset the simulation");

    // resume() hands the clock to the realtime loop; scripted stepping takes it back.
    dbg.resume();
    assert.equal(sim.looping, true);
    dbg.step();
    assert.equal(sim.looping, false);
    assert.equal(dbg.paused, true);

    // Games publish a richer state() and may replace contract members by name; step() returns the published state.
    bridge.extend({ state: () => ({ frames: sim.frames, custom: true }) });
    assert.deepEqual(dbg.step(), { frames: 5, custom: true });
    bridge.extend("ready", "game-defined");
    assert.equal(dbg.ready, "game-defined");
    // Optional QA hooks (stats / sendAction / runSelfTests) stay absent on api until explicitly attached.
    assert.equal(bridge.hasHook("runSelfTests"), false);
    assert.equal(dbg.runSelfTests, undefined);
    assert.equal(dbg.stats, undefined);
    assert.equal(dbg.sendAction, undefined);
    assert.throws(() => bridge.runSelfTests(), /no "runSelfTests" hook/);
    const received = [];
    bridge.attach({
      stats: () => ({ frames: sim.frames, kinematics: { frames: sim.frames } }),
      sendAction: (act) => { received.push(act); return { handled: act.type }; },
      runSelfTests: () => ({ frameCount: { ok: sim.frames > 0, detail: `frames=${sim.frames}` } }),
    });
    assert.equal(bridge.hasHook("runSelfTests"), true);
    assert.equal(dbg.hasHook("stats"), true);
    assert.equal(dbg.hasHook("sendAction"), true);
    assert.deepEqual(dbg.stats(), { frames: 5, kinematics: { frames: 5 } });
    assert.deepEqual(dbg.sendAction({ type: "phase2" }), { handled: "phase2" });
    assert.deepEqual(received, [{ type: "phase2" }]);
    assert.throws(() => dbg.sendAction(null), TypeError);
    assert.throws(() => dbg.sendAction(["bad"]), TypeError);
    assert.deepEqual(dbg.runSelfTests(), { frameCount: { ok: true, detail: "frames=5" } });
  } finally {
    bridge.uninstall();
  }
  assert.equal(Math.random, nativeRandom, "uninstall() must restore Math.random");
  console.log("PASS 3a/core DebugBridge runtime-control contract");
}

async function testUnifiedCoach() {
  let worldTime = 0;
  let playerHp = 400;
  let bossHp = 5000;
  let holdDone = false;
  const coach = new CoachEngine({
    now: () => worldTime,
    isPlaying: () => true,
    playerHp: () => playerHp,
    targetHp: () => bossHp,
    enabled: true,
    aliases: { KeyW: "ArrowUp" },
    createScript: () => ({ name: "Target", update() {} }),
  });

  // 1. Test announcement + Link-Time slow-down + pre-window ramp back to 1.0x
  coach.announce({ key: "atk1", name: "Slash", intro: "Watch telegraph" });
  coach.show({
    kind: "dodge",
    title: "Slash",
    type: "dodge",
    counter: true,
    steps: [
      { key: "ArrowRight", label: "Move", hold: true, until: () => holdDone },
      { key: "KeyX", mod: "ArrowDown", label: "Pogo", at: 1.0, early: 0.8, late: 1.2 },
    ],
    endsAt: 1.35,
  });

  assert.deepEqual(coach.cueKeys(), ["ArrowRight"]);
  coach.timeScale(0.2); // ramp-in starts at age=0 -> advances age to 0.2
  assert.ok(coach.timeScale(0.016) < 0.5);

  // Step 1: hold ArrowRight until predicate becomes true
  coach.onKey("ArrowRight", true);
  worldTime = 0.3;
  coach.update(0.1, 0.1);
  assert.equal(coach.prompt.steps[0].holding, true);
  holdDone = true;
  worldTime = 0.4;
  coach.update(0.1, 0.1);
  assert.equal(coach.prompt.steps[0].release, true);
  assert.deepEqual(coach.cueKeys(), ["ArrowDown", "KeyX"]);

  // Step 2: check Link-Time speeds back up ahead of step.early - LINK.clear
  worldTime = 0.65;
  const nearScale = coach.timeScale(0.016);
  assert.ok(nearScale > 0.7, `Expected ramp back near 1.0, got ${nearScale}`);

  // Press chord ArrowDown + KeyX at ideal time -> PERFECT
  worldTime = 1.01;
  coach.onKey("ArrowDown", true);
  coach.onKey("KeyX", true);
  assert.equal(coach.stats.PERFECT, 1);
  assert.equal(coach.combo, 1);

  // Counter hit lands on boss
  bossHp = 4900;
  worldTime = 1.1;
  coach.update(0.09, 0.09);
  assert.equal(coach.stats.punishHits, 1);

  // Prompt finishes -> dodged + counter hit summary
  worldTime = 1.4;
  coach.update(0.3, 0.3);
  assert.equal(coach.stats.dodged, 1);
  assert.ok(coach.summaryHtml().includes("PERFECT 1"));
  assert.equal(gradeTiming({ at: 1, early: 0.8, late: 1.2 }, 1.5), "MISS");
  console.log("PASS 3a/coach (unified 3D + 2D engine)");
}

async function testAction3D() {
  await MeshoptDecoder.ready;
  const arenaJson = JSON.parse(await readFile(join(WK_ASSETS, "arena/arena.json"), "utf8"));
  const colBytes = new Uint8Array(await readFile(join(WK_ASSETS, "arena/collision.bin")));
  const geo = parseCollisionBinary(colBytes, MeshoptDecoder);
  assert.ok(geo.getAttribute("position").count > 400000);
  assert.equal(geo.index.count / 3, arenaJson.collision.triangles);

  const colWorld = new CollisionWorld(geo, arenaJson);
  const ps = arenaJson.playerSpawn.pos;
  const bs = arenaJson.bossSpawn.pos;
  const gPlayer = colWorld.groundAt(ps[0], ps[2], ps[1] + 2, 10);
  const gBoss = colWorld.groundAt(bs[0], bs[2], bs[1] + 2, 10);
  assert.ok(gPlayer && Math.abs(gPlayer.point.y - ps[1]) < 0.5);
  assert.ok(gBoss && Math.abs(gBoss.point.y - bs[1]) < 0.5);

  const ff = arenaJson.markers.forceFightBox;
  assert.equal(pointInBoxMarker(ff, new THREE.Vector3(...ff.center)), true);
  assert.equal(pointInBoxMarker(ff, new THREE.Vector3(...ps)), false);

  const enemyData = JSON.parse(await readFile(join(WK_ASSETS, "data/tiger.json"), "utf8"));
  const playerData = JSON.parse(await readFile(join(WK_ASSETS, "data/player.json"), "utf8"));
  const firstDmg = Object.values(playerData.lightCombo[0].damage)[0];
  const dmgRes = computeDamage(
    enemyData.damageModel,
    playerData.stats,
    { stats: enemyData.stats, maxHp: enemyData.stats.hp, isPlayer: false },
    firstDmg,
    () => 0.5,
  );
  assert.ok(dmgRes.damage > 0);

  const mockEngine = {
    events: new EventBus(),
    timeScale: new TimeScaleStack(),
    input: { wasPressed: () => false, takeMouse: () => ({ dx: 0, dy: 0 }) },
    assets: new AssetManager(),
    debug: new DebugBridge(),
  };
  const mockStage = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), followSun() {} };
  const world = new CombatWorld({
    engine: mockEngine,
    stage: mockStage,
    camera: { update() {} },
    collision: colWorld,
    arenaJson,
  });
  world.damageModel = enemyData.damageModel;

  const makeMockAnim = (name, pos) => ({
    name,
    root: new THREE.Group(),
    model: new THREE.Group(),
    position: new THREE.Vector3(...pos),
    yaw: 0,
    anims: { capsule: { radius: 0.5, halfHeight: 1.0 } },
    clips: new Map(),
    cur: null,
    forward: () => new THREE.Vector3(0, 0, 1),
    has: () => false,
    play: () => true,
    setYaw(y) { this.yaw = y; },
    inEvent: () => false,
    activeEvents: () => [],
    crossed: () => [],
    bonePos: () => null,
    update() {},
  });

  const pActor = new Actor(world, {
    id: "hero", team: "player", isPlayer: true,
    animator: makeMockAnim("hero", [0, 0, 0]),
    controller: new CapsuleController(colWorld, { radius: 0.4, halfHeight: 0.9 }),
    data: playerData,
  });
  const decoyActor = new Actor(world, {
    id: "decoy", team: "player", isDecoy: true, taunt: 100,
    animator: makeMockAnim("decoy", [10, 0, 10]),
    controller: null,
    data: playerData,
  });
  const eActor = new Actor(world, {
    id: "boss", team: "enemy",
    animator: makeMockAnim("boss", [0, 0, 5]),
    controller: new CapsuleController(colWorld, { radius: 1.2, halfHeight: 2.0 }),
    data: enemyData,
  });
  eActor.setBrain(new AIBrain({ idleClip: null }));
  eActor.use({
    beforeReceiveHit(ctx) {
      if (eActor.hasBuff("202202")) { ctx.handled = true; ctx.result = { damage: 0, bounced: true }; }
    },
  });

  world.addActor(pActor, { role: "player" });
  world.addActor(eActor, { role: "boss" });
  eActor.reset(new THREE.Vector3(0, 0, 5), arenaYawToActorYaw(bs.yaw));
  pActor.reset(new THREE.Vector3(0, 0, 0), 0);

  assert.equal(world.getPrimaryTarget(eActor), pActor);
  world.addActor(decoyActor);
  decoyActor.reset(new THREE.Vector3(10, 0, 10), 0);
  assert.equal(world.getPrimaryTarget(eActor), decoyActor);

  eActor.addBuff("202202", 5);
  const hpBefore = eActor.hp;
  const hitRes = eActor.receiveHit(pActor, firstDmg, new THREE.Vector3(), { skill: 10801 });
  assert.equal(hitRes.bounced, true);
  assert.equal(eActor.hp, hpBefore);
  console.log(`PASS 3a/action-3d (collision ${geo.getAttribute("position").count} verts / ${geo.index.count / 3} tris)`);
}

async function testFsm2DAndAdapters() {
  // 1. ESM 2D math helpers
  assert.equal(EASE_2D.outCubic(1), 1);
  const [val, vel] = smoothDamp(0, 10, 0, 0.15, 0.016);
  assert.ok(val > 0 && val < 10 && vel > 0);
  const picked = pickCameraLockArea(
    [{ id: "low", priority: 1, trigger: [0, 10, 0, 10] }, { id: "high", priority: 5, trigger: [2, 8, 2, 8] }],
    { cx: 5, cy: 5, rx: 1, ry: 1 },
  );
  assert.equal(picked.id, "high");

  const norm = normalizeCatalog2D({
    bosses: [{ id: "enc-2d", name: "Boss", icon: "*", scripts: ["vendor/3a/3a.2d.js"], arenas: { a: {} }, modes: [] }],
  });
  assert.equal(norm[0].dataDriven, true);

  // 1b. ReanimPlayer 2D skeletal track interpolation + hidden tracks + image overrides
  const pkg2dDirect = await import("../packages/fsm-2d/index.js");
  const drawnOps = [];
  const mockCtx2D = {
    globalAlpha: 1,
    save() { drawnOps.push(["save"]); },
    restore() { drawnOps.push(["restore"]); },
    translate(x, y) { drawnOps.push(["translate", x, y]); },
    scale(sx, sy) { drawnOps.push(["scale", sx, sy]); },
    transform(a, b, c, d, e, f) { drawnOps.push(["transform", +a.toFixed(3), +b.toFixed(3), +c.toFixed(3), +d.toFixed(3), e, f]); },
    drawImage(img) { drawnOps.push(["drawImage", img.id]); },
  };
  const mockBank = {
    images: new Map([["IMG_HEAD", { id: "head" }], ["IMG_BUCKET", { id: "bucket" }]]),
    getReanimDef: () => ({
      fps: 10,
      numFrames: 3,
      anims: { anim_idle: [0, 2] },
      tracks: [
        { name: "head", hasImage: true, frames: [[10, 20, 0, 0, 1, 1, 1, "IMG_HEAD"], [20, 30, 0, 0, 1, 1, 1, "IMG_HEAD"], [30, 40, 0, 0, 1, 1, 1, "IMG_HEAD"]] },
        { name: "hat", hasImage: true, frames: [[0, 0, 0, 0, 1, 1, 1, "IMG_HEAD"], [0, 0, 0, 0, 1, 1, 1, "IMG_HEAD"], [0, 0, 0, 0, 1, 1, 1, "IMG_HEAD"]] },
      ],
    }),
  };
  const rp = new pkg2dDirect.ReanimPlayer(mockBank, "Zombie", { anim: "anim_idle", hideTracks: ["hat"] });
  rp.update(0.05); // 0.5 frame -> interpolates head x=15, y=25
  rp.draw(mockCtx2D, 100, 200);
  const drawCalls = drawnOps.filter((op) => op[0] === "drawImage");
  assert.equal(drawCalls.length, 1);
  assert.equal(drawCalls[0][1], "head");
  const tfCall = drawnOps.find((op) => op[0] === "transform");
  assert.deepEqual(tfCall.slice(5), [15, 25]);
  rp.setHidden("hat", false);
  rp.overrideImage("hat", "IMG_BUCKET");
  drawnOps.length = 0;
  rp.draw(mockCtx2D, 0, 0);
  assert.deepEqual(drawnOps.filter((op) => op[0] === "drawImage").map((op) => op[1]), ["head", "bucket"]);

  // 2. Verify clean 3a browser bundles expose ONLY window.ThreeA.* (zero game-specific globals)
  const sandbox = {
    console, Math, Date, Float32Array, Float64Array, Int32Array, Uint8Array,
    Map, Set, Object, Array, Number, String, Boolean, RegExp, JSON, Error, setTimeout, clearTimeout,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  for (const file of ["build/3a.2d.kit.js", "build/3a.2d.js", "build/3a.2d.particles.js", "build/3a.coach2d.js"]) {
    const code = await readFile(join(ROOT, file), "utf8");
    vm.runInContext(code, sandbox, { filename: file });
  }
  assert.ok(typeof sandbox.ThreeA?.Kit2D?.smoothDamp === "function");
  assert.ok(typeof sandbox.ThreeA?.Fsm2D?.create === "function");
  assert.ok(typeof sandbox.ThreeA?.Fsm2D?.boss === "function");
  assert.ok(typeof sandbox.ThreeA?.Particles2D?.init === "function");
  assert.ok(typeof sandbox.ThreeA?.Coach?.CoachEngine === "function");
  assert.ok(typeof sandbox.ThreeA?.Coach?.CoachCanvas2D === "function");
  assert.equal(sandbox.UnityRuntime, undefined, "3a.2d.js must not leak UnityRuntime global");
  assert.equal(sandbox.SilksongCoach, undefined, "3a.coach2d.js must not leak SilksongCoach global");
  assert.equal(sandbox.SilksongUnityParticles, undefined, "3a.2d.particles.js must not leak SilksongUnityParticles global");

  // 3. Load Silksong repository adapters on top of clean 3a bundles and verify end-to-end bridge (when sibling repo has _silksong adapters)
  if (existsSync(join(SS_ROOT, "bosses/_silksong/particles-bridge.js"))) {
    for (const rel of [
      "bosses/_silksong/particles-bridge.js",
      "bosses/_silksong/fsm-plugin.js",
      "bosses/_silksong/coach-plugin.js",
    ]) {
      const code = await readFile(join(SS_ROOT, rel), "utf8");
      vm.runInContext(code, sandbox, { filename: rel });
    }
    assert.equal(sandbox.UnityRuntime, sandbox.ThreeA.Fsm2D);
    assert.ok(sandbox.ThreeA.Fsm2D.actions.has("ControlNeedolin"));
    assert.ok(sandbox.ThreeA.Fsm2D.actions.has("CheckHeroPerformanceRegionV2"));
    assert.equal(typeof sandbox.ThreeA.Fsm2D.components.get("HeroController").methods.WillDoBellBindHit, "function");
    assert.ok(typeof sandbox.SilksongUnityParticles.init === "function");
    assert.ok(typeof sandbox.SilksongCoach.create === "function");

    // Exercise SilksongCoach adapter end-to-end
    let t = 0;
    const mockApi = {
      get worldTime() { return t; },
      gameState: "playing",
      hornet: { hp: 5 },
      ctx: {},
      WORLD_W: 1440,
      WORLD_H: 810,
    };
    let coachCtx = null;
    const lane = sandbox.SilksongCoach.create({
      api: mockApi,
      module: { actor: { hp: 550 }, coach: (c) => { coachCtx = c; return { name: "TestBoss", update() {} }; } },
    });
    coachCtx.announce({ key: "m1", name: "Charge", intro: "Jump over" });
    coachCtx.show({ kind: "charge", title: "Charge", type: "dodge", steps: [{ key: "KeyZ", label: "Jump", at: 0.5, early: 0.35, late: 0.65 }], endsAt: 0.7 });
    t = 0.5;
    lane.onKey("KeyZ", true);
    t = 0.75;
    lane.update(0.25);
    assert.equal(lane.view().stats.PERFECT, 1);
    assert.equal(lane.view().stats.dodged, 1);
    assert.ok(lane.summaryHtml().includes("打法指引"));
  }
  console.log("PASS 3a/fsm-2d + 2D toolkit + clean browser bundle isolation");
}

async function testPublishedPackageExports() {
  const pkgRoot = await import("3a");
  const pkgCore = await import("3a/core");
  const pkgCoach = await import("3a/coach");
  const pkg3d = await import("3a/3d");
  const pkgVehicle = await import("3a/vehicle");
  const pkg2d = await import("3a/2d");
  assert.equal(typeof pkgRoot.Action3DEngine, "function");
  assert.equal(typeof pkgCore.AssetManager, "function");
  assert.equal(typeof pkgCoach.CoachEngine, "function");
  assert.equal(typeof pkg3d.Stage, "function");
  assert.equal(typeof pkgVehicle.VehicleWorld, "function");
  assert.equal(typeof pkgVehicle.VehiclePhysics, "function");
  assert.equal(typeof pkg2d.normalizeCatalog2D, "function");
  assert.equal(typeof pkg2d.ReanimPlayer, "function");
  assert.equal(typeof pkgRoot.ReanimPlayer, "function");

  // Stage environment extensions (pointLights, skyDome, RVT shader patch) + RelieveImmobilized
  const mockRenderer = {
    domElement: null,
    shadowMap: {},
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
  };
  const stage = new pkg3d.Stage(null, { renderer: mockRenderer });
  const skyTex = new THREE.DataTexture(new Uint8Array([200, 210, 220, 255]), 1, 1);
  // Skip PMREM WebGL call on mockRenderer by testing applyArenaRvtBlending + RelieveImmobilized directly
  const rvtTex = new THREE.DataTexture(new Uint8Array([80, 70, 50, 128]), 1, 1);
  const topTex = new THREE.DataTexture(new Uint8Array([50, 90, 30, 255]), 1, 1);
  const sceneGroup = new THREE.Group();
  const rockMat = new THREE.MeshStandardMaterial({ name: "MF_LYS_Rock_64" });
  const rockMesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), rockMat);
  sceneGroup.add(rockMesh);
  const patched = stage.applyArenaRvtBlending(
    sceneGroup,
    { origin: [-50, -50], span: 100, heightMin: -5, heightMax: 5 },
    { rvtTexture: rvtTex, topLayerTexture: topTex },
  );
  assert.equal(patched, 1);
  assert.equal(typeof rockMat.onBeforeCompile, "function");
  assert.ok(rockMat.customProgramCacheKey().startsWith("3a-rvt-v1-1-1-1"));

  // RelieveImmobilized built-in effect in AIBrain
  const colGeo = new THREE.BufferGeometry();
  colGeo.setAttribute("position", new THREE.Float32BufferAttribute([-10, 0, -10, 10, 0, -10, 0, 0, 10], 3));
  colGeo.setIndex([0, 2, 1]);
  const arena = { playArea: { center: [0, 0, 0], radius: 8 } };
  const col = new pkg3d.CollisionWorld(colGeo, arena);
  const world = new pkg3d.CombatWorld({
    engine: {
      events: new pkgCore.EventBus(),
      timeScale: new pkgCore.TimeScaleStack(),
      input: { wasPressed: () => false },
      assets: new pkgCore.AssetManager(),
      debug: new pkgCore.DebugBridge(),
    },
    stage: { scene: new THREE.Scene(), followSun() {} },
    camera: { consumeMouse() {}, locked: false, update() {} },
    collision: col,
    arenaJson: arena,
  });
  let relievedReason = null;
  const dummyAnimator = {
    root: new THREE.Group(),
    position: new THREE.Vector3(),
    yaw: 0,
    clips: new Map([["idle", {}]]),
    anims: { height: 2, capsule: { radius: 0.4, halfHeight: 0.9 } },
    play() { return true; },
    has() { return true; },
    setYaw(y) { this.yaw = y; },
    activeEvents() { return []; },
    inEvent() { return false; },
  };
  const boss = new pkg3d.Actor(world, {
    id: "testBoss",
    team: "enemy",
    animator: dummyAnimator,
    data: { effects: { "9903": { type: "RelieveImmobilized" } } },
  }).setBrain(new pkg3d.AIBrain({ idleClip: "idle" }));
  boss.setState("immobilized", { relieve: (why) => { relievedReason = why; boss.setState("immobilized", null); } });
  boss.brain.triggerEffect("9903");
  assert.equal(relievedReason, "boss");
  assert.equal(boss.getState("immobilized"), null);

  // v0.3.0 parity checks: lockPointer, mapConcurrent/retry, hFovToVFovDeg, normalizeClipMeta, 3-axis RM, PlayerLocomotion, elemental non-crit, playBounds, 3D Arcs
  const inp = new Input({ requestPointerLock: () => Promise.reject(new Error("SecurityError")) }, { pointerLock: true });
  inp.lockPointer();
  inp.down("KeyW");
  const r0 = inp.resetId;
  inp.reset();
  assert.equal(inp.resetId, r0 + 1);
  assert.equal(inp.held("KeyW"), false);
  inp.dispose();

  let activeJobs = 0, peakJobs = 0;
  const concRes = await mapConcurrent([1, 2, 3, 4, 5, 6], 2, async (x) => {
    activeJobs++; peakJobs = Math.max(peakJobs, activeJobs);
    await new Promise((r) => setTimeout(r, 4));
    activeJobs--;
    return x * 3;
  });
  assert.ok(peakJobs <= 2);
  assert.deepEqual(concRes, [3, 6, 9, 12, 15, 18]);

  assert.ok(Math.abs(hFovToVFovDeg(65, 16 / 9) - 39.424) < 0.02);
  assert.equal(hFovToVFovDeg(65, 0.6), hFovToVFovDeg(65, 1));

  const meta = normalizeClipMeta({
    duration: 1.0,
    notifies: [
      { class: "BANS_GSAttackState", start: 0.001, end: 0.6, props: { EnableMove: true } },
      { class: "BANS_GSCloseGravity", start: 0.1, end: 0.5, props: {} },
    ],
  });
  assert.equal(meta.events.filter((e) => e.type === "attackState").length, 1);
  assert.equal(meta.events[0].start, 0);
  assert.equal(meta.events.filter((e) => e.type === "flying").length, 1);

  const loco = new PlayerLocomotion(null, { walk: 1.6, run: 6.5, sprint: 10.8, backwardRate: 0.75, turnSpeed: 540, bigTurnSpeed: 540 });
  for (let i = 0; i < 45; i++) loco.step({ rawDir: new THREE.Vector3(0, 0, 1), gait: 2, sideWalking: false, lockDir: null, yaw: loco.secYaw, dt: 1 / 60 });
  const rev = loco.step({ rawDir: new THREE.Vector3(0, 0, -1), gait: 2, sideWalking: false, lockDir: null, yaw: loco.secYaw, dt: 1 / 60 });
  assert.equal(rev.justSharpTurned, true);

  const elModel = { params: { minPreMultiplier: 0.1, playerDesiredHp: 400, defA: 1, defB: 500, defC: 1, critBase: 1.5, noiseMin: 0.97, noiseMax: 1.03 } };
  const elA = computeDamage(elModel, { attack: 100, critRate: 10000, critMultiplier: 5000 }, { stats: { defense: 100 }, maxHp: 1000, isPlayer: false }, { damageMult: 2, element: 4, damageType: 6 }, () => 0.01);
  const elB = computeDamage(elModel, { attack: 100, critRate: 10000, critMultiplier: 5000 }, { stats: { defense: 100 }, maxHp: 1000, isPlayer: false }, { damageMult: 2, element: 4, damageType: 6 }, () => 0.99);
  assert.equal(elA.crit, false);
  assert.equal(elA.damage, elB.damage);

  const rectCol = new pkg3d.CollisionWorld(colGeo, { playArea: { center: [0, 0, 0], radius: 50, bounds: { minX: -5, maxX: 5, minZ: 10, maxZ: 20 } } });
  assert.equal(rectCol.isInsideArena(new THREE.Vector3(0, 0, 5)), false);
  assert.equal(rectCol.isInsideArena(new THREE.Vector3(0, 0, 15)), true);

  console.log("PASS 3a v0.3.0 published package exports (build/*.module.js) + UE5 locomotion/Animator/Damage/Bounds");
}

async function testV040SoulsAndPostModules() {
  const pkgCore = await import("3a/core");
  const pkg3d = await import("3a/3d");

  // 1. HoldTapTracker: tap (<0.24s) vs sprint hold (>=0.24s) + unlock/reset cancellation
  const inp = new pkgCore.Input(null, { pointerLock: false });
  const holdTap = new pkgCore.HoldTapTracker("Space", { holdThreshold: 0.24 });
  inp.down("Space");
  assert.deepEqual(holdTap.update(inp, 0.10), { tapped: false, held: false, age: 0 });
  inp.endFrame();
  assert.equal(holdTap.update(inp, 0.10).held, false);
  inp.up("Space");
  assert.equal(holdTap.update(inp, 0.02).tapped, true);
  inp.endFrame();

  inp.down("Space");
  holdTap.update(inp, 0.016);
  inp.endFrame();
  assert.equal(holdTap.update(inp, 0.30).held, true);
  inp.up("Space");
  assert.equal(holdTap.update(inp, 0.016).tapped, false); // hold must never emit tap on release
  inp.endFrame();

  inp.down("Space");
  holdTap.update(inp, 0.05, { captured: true });
  inp.endFrame();
  assert.equal(holdTap.update(inp, 0.05, { captured: false }).tapped, false);
  inp.dispose();

  // 2. PackedMotionBank + CrossfadeClock + DualClipBlender: frame-rate-independent root motion & TRS socket slerp
  const stride = 12; // [rx, ry, rz, ryaw, sx, sy, sz, qx, qy, qz, qw, sScale]
  const raw = new Float32Array([
    0, 0, 0, 0, 1, 2, 3, 0, 0, 0, 1, 1,
    0, 1.2, 2, 0.2, 2, 3, 4, 0, 0.70710678, 0, 0.70710678, 1,
    0, 0, 4, 0.4, 3, 4, 5, 0, 1, 0, 0, 1,
  ]);
  const bank = new pkg3d.PackedMotionBank(raw, stride);
  const track = { offset: 0, duration: 1.0, samples: 3 };
  const stA = { pos: { x: 0, z: 0 }, lift: 0, yaw: 0 };
  const stB = { pos: { x: 0, z: 0 }, lift: 0, yaw: 0 };
  bank.advance(stA, track, false, 0, 1.0);
  for (let i = 0; i < 60; i++) bank.advance(stB, track, false, i / 60, (i + 1) / 60);
  assert.ok(Math.hypot(stA.pos.x - stB.pos.x, stA.pos.z - stB.pos.z) < 1e-6);
  assert.ok(Math.abs(stA.yaw - stB.yaw) < 1e-6);

  const sockNode = new THREE.Group();
  bank.applySocket(bank.sample(track, 0.5), 4, sockNode);
  assert.ok(Math.abs(sockNode.position.x - 2) < 1e-6);

  const cf = new pkg3d.CrossfadeClock();
  const c1 = { name: "idle", duration: 1, loop: true };
  const c2 = { name: "slash", duration: 0.8, loop: false };
  cf.play(c1, 0);
  cf.update(0.25);
  cf.play(c2, 0.1);
  assert.equal(cf.prevClip, c1);
  cf.update(0.05);
  assert.ok(cf.blend > 0.4 && cf.blend < 0.6);

  // 3. segmentDistance & BladeSweepTracker: swept blade hits once per window regardless of tick rate
  const bGroup = new THREE.Group();
  const blade = { group: bGroup, base: new THREE.Vector3(0, 1, 0), tip: new THREE.Vector3(0, 1, 2.2), radius: 0.08 };
  const sweeper = new pkg3d.BladeSweepTracker();
  bGroup.position.set(-2, 0, 0);
  bGroup.updateMatrixWorld(true);
  sweeper.remember([blade]);
  bGroup.position.set(2, 0, 0);
  bGroup.updateMatrixWorld(true);
  const struck = new Map();
  const hits = sweeper.sweep({
    prevT: 0.2,
    curT: 0.3,
    windows: [{ from: 0.22, to: 0.28, hands: ["R"], damage: 120 }],
    resolveBlade: () => blade,
    struck,
    capA: new THREE.Vector3(0, 0.3, 1.2),
    capB: new THREE.Vector3(0, 1.6, 1.2),
    targetRadius: 0.36,
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].window.damage, 120);

  // 4. HeightfieldGrid: sparse null-cell neighbor fallback, road bounds clamping & downward raycast
  const hf = new pkg3d.HeightfieldGrid({
    minX: -2, minZ: -2, step: 2,
    values: [[1, 1, 1], [1, null, 3], [1, 3, 5]],
    bounds: { minX: -1.5, maxX: 1.5, minZ: -1.5, maxZ: 1.5 },
  });
  assert.ok(Math.abs(hf.sampleHeight(0, 0) - 11 / 3) < 1e-6);
  const pClamp = new THREE.Vector3(9, 0, -9);
  assert.equal(hf.clampToArena(pClamp, 0.25), true);
  assert.ok(Math.abs(pClamp.x - 1.25) < 1e-6);
  const gHit = hf.raycast(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0), 20);
  assert.ok(gHit && Math.abs(gHit.distance - (10 - 11 / 3)) < 1e-6);

  // 5. PoiseMeter & resolveShieldGuard: airborne stance-break deferral, front riposte cone & Heater Shield block
  const poise = new pkg3d.PoiseMeter({ maxPoise: 80, regenDelay: 6, regenRate: 13, airLiftThreshold: 0.55 });
  assert.equal(poise.applyDamage(45), false);
  assert.equal(poise.applyDamage(45, { lift: 1.2 }), false); // airborne clamps at 1 poise
  assert.equal(poise.poise, 1);
  assert.equal(poise.applyDamage(5, { lift: 0 }), true);
  assert.equal(poise.canRiposte({ x: 0, z: 2.1 }, { x: 0, z: 0 }, 0, { active: true, time: 0.8 }), true);
  assert.equal(poise.canRiposte({ x: 0, z: -2.1 }, { x: 0, z: 0 }, 0, { active: true, time: 0.8 }), false);

  const gRes = pkg3d.resolveShieldGuard({
    guarding: true,
    defenderPos: { x: 0, z: 0 },
    defenderYaw: 0,
    defenderHp: 1000,
    defenderStamina: 100,
    attackerPos: { x: 0, z: 2 },
    damage: 110,
    elemShare: 1,
    staminaImpact: 30,
    shield: { phys: 100, holy: 43, stability: 52 },
  });
  assert.equal(gRes.outcome, "block");
  assert.equal(gRes.hpDamage, 63);
  assert.ok(Math.abs(gRes.staminaSpent - 14.4) < 1e-6);

  // 6. FlipbookPool, BladeRibbon, bakeGradientSkyTexture, createLut3DTexture & SpatialSoundBank
  const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const sc = new THREE.Scene();
  const pool = new pkg3d.FlipbookPool(sc, dummyTex, { cols: 4, rows: 4, maxCount: 8, groundHeight: () => 0 });
  pool.spawn({ pos: [0, 0.2, 0], vel: [0, -5, 0], life: 0.5, size0: 1, gravity: 9.8, bounce: true, color0: [1, 0.8, 0.2] });
  assert.equal(pool.update(0.1), true);
  pool.clear();
  assert.equal(pool.mesh.visible, false);

  const rib = new pkg3d.BladeRibbon(sc, dummyTex, dummyTex, { maxSamples: 8, lifetime: 0.3 });
  rib.update(0.016, 0.1, true, [0, 1, 0], [0, 2, 0]);
  rib.update(0.016, 0.12, true, [0.5, 1, 0], [0.8, 2, 0]);
  assert.ok(rib.mesh.geometry.drawRange.count > 0);

  const skyTex = pkg3d.bakeGradientSkyTexture({ zenith: 0x768c96, horizon: 0xcac0a4, ground: 0x6b6454, intensity: 5.8, clouds: { coverage: 0.7, color: 0x727977 } }, { width: 32, height: 16 });
  assert.equal(skyTex.image.width, 32);
  const lutTex = pkg3d.createLut3DTexture(new Uint8Array(16 * 16 * 16 * 4), 16);
  assert.equal(lutTex.image.depth, 16);

  const sb = new pkg3d.SpatialSoundBank(
    { step: [{ file: "s1.ogg" }, { file: "s2.ogg" }, { file: "s3.ogg" }], wind: [{ file: "w.ogg" }] },
    { intervals: { step: 0.1 } },
  );
  for (let i = 0; i < 8; i++) { sb.step(0.2); sb.playRole("step", { at: { x: 0, y: 0, z: 0 } }); }
  const plays = sb.dispatched.filter((m) => m.t === "audio.play");
  assert.equal(plays.length, 8);
  for (let i = 1; i < plays.length; i++) assert.notEqual(plays[i].sound, plays[i - 1].sound);

  const subs = new pkg3d.SubtitleTimeline({ intro: [{ from: 0.1, to: 1.5, text: "Foul Tarnished" }] });
  subs.play("intro");
  subs.update(0.5);
  assert.equal(subs.current(), "Foul Tarnished");
  subs.update(2.0);
  assert.equal(subs.current(), null);

  console.log("PASS 3a v0.4.0 Souls/Havok packed motion, swept blades, heightfield, poise/shield, flipbook VFX, post-stack & spatial sound bank");
}

await testCore();
testDebugBridge();
await testUnifiedCoach();
await testAction3D();
await testFsm2DAndAdapters();
await testPublishedPackageExports();
await testV040SoulsAndPostModules();
console.log("ALL 3A VERIFICATION CHECKS PASSED");
