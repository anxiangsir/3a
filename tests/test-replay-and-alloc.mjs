// Layer 2 & Layer 3 QA Suite:
// - Deterministic ReplayHarness across 3a/3d (skeletal combat + coach), 3a/vehicle (4-wheel offroad circuit), and 3a/2d (PlayMaker FSM encounter)
// - Hot-path zero-allocation guards across 3a/3d, 3a/vehicle, and 3a/2d steady-state loops
// - Lifecycle dispose() & EventBus/WebGL resource leak audits
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import vm from "node:vm";
import * as THREE from "three";

import { EventBus, Input, TimeScaleStack, AssetManager, DebugBridge } from "../packages/core/index.js";
import { CoachEngine } from "../packages/coach/index.js";
import {
  Stage,
  OrbitCamera,
  CollisionWorld,
  CapsuleController,
  Animator,
  Actor,
  PlayerBrain,
  AIBrain,
  CombatWorld,
  Action3DEngine,
} from "../packages/action-3d/index.js";
import {
  TerrainSurface,
  VehiclePhysics,
  ChaseCamera,
  RaceDirector,
  AiRacer,
  OffroadVfx,
  DrivingLine,
  VehicleRewindBuffer,
  OffroadDestructibles,
  VehicleWorld,
} from "../packages/vehicle-3d/index.js";
import {
  Platformer2DController,
  SpriteVfxPool2D,
  Projectile2DSystem,
  smoothDamp,
} from "../packages/fsm-2d/index.js";
import {
  ReplayHarness,
  auditThreeHotPathAllocations,
  withSeededMathRandom,
} from "./helpers/replay-harness.mjs";

const ROOT = join(import.meta.dir, "..");

// ---------------------------------------------------------------------------
// Synthetic headless builders (zero external assets, zero browser required)
// ---------------------------------------------------------------------------

function createMockWebGLRenderer({ width = 1280, height = 720, withContext = true } = {}) {
  let disposed = 0;
  let renderCalls = 0;
  const propsMap = new WeakMap();
  const gl = {
    SAMPLES: 0x80a9,
    SCISSOR_TEST: 0x0c11,
    getParameter: () => 0,
    isEnabled: () => false,
    disable() {},
    enable() {},
    bindFramebuffer() {},
    getExtension: () => null,
  };
  return {
    domElement: null,
    shadowMap: { enabled: false, type: null, autoUpdate: true, needsUpdate: false },
    info: { render: { frame: 0 }, memory: { geometries: 0, textures: 0 } },
    properties: {
      get(k) {
        let v = propsMap.get(k);
        if (!v) propsMap.set(k, (v = {}));
        return v;
      },
    },
    getContext: withContext ? () => gl : null,
    getDrawingBufferSize: (t) => t.set(width, height),
    getRenderTarget: () => null,
    setRenderTarget() {},
    initRenderTarget() {},
    initTexture() {},
    compile() {},
    compileAsync: async () => {},
    render() { renderCalls++; },
    setSize() {},
    setPixelRatio() {},
    dispose() { disposed++; },
    get _disposed() { return disposed; },
    get _renderCalls() { return renderCalls; },
  };
}

function buildArenaGeometry() {
  const positions = [
    -25, 0, -25, -25, 0, 25, 25, 0, 25, 25, 0, -25, // main floor
    -8, 0, 12, 8, 0, 12, 8, 4, 12, -8, 4, 12,       // north wall
  ];
  const indices = [
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildRig(clipDurations) {
  const scene = new THREE.Group();
  const root = new THREE.Bone();
  root.name = "root";
  const hand = new THREE.Bone();
  hand.name = "hand_r";
  hand.position.set(-0.3, 1.0, 0.2);
  const tip = new THREE.Bone();
  tip.name = "weapon_tip";
  tip.position.set(0, 0, 1.35);
  const lock = new THREE.Bone();
  lock.name = "CAMERA_LOCK";
  lock.position.set(0, 1.35, 0);
  hand.add(tip);
  root.add(hand, lock);
  scene.add(root);
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.6, 0.4), new THREE.MeshBasicMaterial()));

  const animations = Object.entries(clipDurations).map(([name, dur]) => {
    const track = new THREE.VectorKeyframeTrack("hand_r.position", [0, dur * 0.5, dur], [
      -0.3, 1.0, 0.2,
      0.2, 1.0, 0.9,
      -0.3, 1.0, 0.2,
    ]);
    return new THREE.AnimationClip(name, dur, [track]);
  });
  return { scene, animations };
}

function createCombatEncounterSession() {
  const arenaGeo = buildArenaGeometry();
  const arenaJson = { playArea: { center: [0, 0, 0], radius: 22 } };
  const renderer = createMockWebGLRenderer();
  const debug = new DebugBridge({ maxLog: 2000 });
  const events = new EventBus();
  const timeScale = new TimeScaleStack();
  const input = new Input(null, { pointerLock: false });
  const stage = new Stage(null, { renderer });
  const collision = new CollisionWorld(arenaGeo, arenaJson);
  const camera = new OrbitCamera(stage.camera, collision, []);

  const engineStub = { events, timeScale, input, assets: new AssetManager(), debug };
  const world = new CombatWorld({ engine: engineStub, stage, camera, collision, arenaJson });
  world.damageModel = {
    params: { minPreMultiplier: 0.2, playerDesiredHp: 400, defA: 0.5, defB: 90, defC: 0.5, critBase: 1.35, noiseMin: 0.96, noiseMax: 1.04 },
  };
  debug.setClock(() => world.simTime);

  const rmForward = (dur, dist) => {
    const n = Math.max(2, Math.round(dur * 30) + 1);
    return {
      fps: 30,
      samples: Array.from({ length: n }, (_, i) => [0, 0, (i / (n - 1)) * dist, 0]),
    };
  };

  const heroAnims = {
    forward: [0, 0, 1],
    height: 1.8,
    capsule: { radius: 0.42, halfHeight: 0.9 },
    bones: { cameraLock: "CAMERA_LOCK", weapon: ["hand_r", "weapon_tip"] },
    actions: { idle: "idle", walk: "walk", run: "run", sprint: "sprint" },
    clips: {
      idle: { duration: 1.0, loop: true, events: [] },
      walk: { duration: 0.8, loop: true, events: [] },
      run: { duration: 0.6, loop: true, events: [] },
      sprint: { duration: 0.5, loop: true, events: [] },
      dodge_f: {
        duration: 0.5,
        rootMotion: rmForward(0.5, 3.6),
        events: [
          { type: "iframe", start: 0.02, end: 0.34 },
          { type: "comboWindow", start: 0.28, end: 0.50 },
        ],
      },
      atk_1: {
        duration: 0.65,
        rootMotion: rmForward(0.65, 1.8),
        events: [
          { type: "rotate", start: 0, end: 0.2, speed: 540 },
          { type: "hit", start: 0.16, end: 0.42, bones: ["hand_r", "weapon_tip"], radius: 0.65, effects: [101] },
          { type: "comboWindow", start: 0.34, end: 0.62 },
          { type: "dodgeWindow", start: 0.32, end: 0.65 },
        ],
      },
      atk_2: {
        duration: 0.68,
        rootMotion: rmForward(0.68, 2.0),
        events: [
          { type: "rotate", start: 0, end: 0.2, speed: 540 },
          { type: "hit", start: 0.18, end: 0.45, bones: ["hand_r", "weapon_tip"], radius: 0.70, effects: [102] },
          { type: "dodgeWindow", start: 0.35, end: 0.68 },
        ],
      },
      hit_react: { duration: 0.4, events: [] },
    },
  };
  const heroData = {
    stats: { hpMax: 400, staminaMax: 160, attack: 64, defense: 90, critRate: 2500, critMultiplier: 4500 },
    stamina: { max: 160, regenPerSec: 36, sprintPerSec: 14, depletion: { noRegenSec: 1.0, staminaDepletedStateSec: 1.2 } },
    movement: { walk: 2.0, run: 6.5, sprint: 10.2, backwardRate: 0.75, turnSpeed: 540, bigTurnSpeed: 540 },
    focus: { activeConfig: "1", perfectDodgeGain: 45, configs: { "1": [{ level: 0, threshold: 0 }, { level: 1, threshold: 100, normalMax: true }] } },
    dodge: {
      perfect: { toleranceSec: 0.22, clips: { F: "dodge_f", B: "dodge_f", L: "dodge_f", R: "dodge_f" }, rewards: { invulnerableSec: 0.6, focusGain: 50 } },
      chain: [{ staminaCost: 16, clips: { F: "dodge_f", B: "dodge_f", L: "dodge_f", R: "dodge_f" } }],
    },
    lightCombo: [
      { skill: 101, clip: "atk_1", staminaCost: 10, focusGain: [{ value: 25 }], damage: { "101": { damageMult: 1.15, flatDamage: 12, hitWeight: 1 } } },
      { skill: 102, clip: "atk_2", staminaCost: 12, focusGain: [{ value: 30 }], damage: { "102": { damageMult: 1.45, flatDamage: 18, hitWeight: 3 } } },
    ],
    poise: { hitReactions: { normal: { levels: { 1: { sectors: "OneDir", clips: { F: "hit_react" } } } } } },
  };

  const bossAnims = {
    forward: [0, 0, 1],
    height: 2.4,
    capsule: { radius: 0.65, halfHeight: 1.25 },
    bones: { cameraLock: "CAMERA_LOCK", weapon: ["hand_r", "weapon_tip"] },
    clips: {
      b_idle: { duration: 1.0, loop: true, events: [] },
      b_walk: { duration: 0.8, loop: true, rootMotion: rmForward(0.8, 3.6), events: [] },
      b_cleave: {
        duration: 1.2,
        rootMotion: rmForward(1.2, 2.4),
        events: [
          { type: "rotate", start: 0, end: 0.45, speed: 260 },
          { type: "warning", start: 0.35, end: 0.60, bones: ["hand_r", "weapon_tip"], radius: 0.95 },
          { type: "hit", start: 0.58, end: 0.82, bones: ["hand_r", "weapon_tip"], radius: 0.90, id: 901 },
        ],
      },
      b_stagger: { duration: 0.5, events: [] },
    },
  };
  const bossData = {
    stats: { hp: 1000, attack: 50, defense: 100, turnSpeed: 240, moveSpeed: { normal: 3.2, fast: 5.0 }, perception: { hear: 25, sight: 30, visionAngle: 180 } },
    poise: { hitReactions: { normal: { levels: { 3: { sectors: "OneDir", clips: { F: "b_stagger" } } } } } },
    skills: {
      "2001": {
        clip: "b_cleave",
        cooldown: 2.0,
        damage: { "901": { damageMult: 1.2, flatDamage: 15, hitWeight: 1 } },
        ai: { rangeMin: 0, rangeMax: 7.0, heightMax: 4, optimalMin: 1.2, optimalMax: 5.0, optimalScore: 50, cooldownScorePerSec: 5, cooldownScoreMax: 40, angleScores: [40, 40, 40, 40, 40, 40, 40, 40], next: [] },
      },
    },
    ai: {
      initialWatchTime: [0.25, 0.35],
      scoreConfig: { realComboAddition: 10, otherComboSkillSubtraction: 0, firstSkillRealComboAddition: 0, firstSkillRealComboSkillReduceNum: 0, endSkillAddition: 0, endSkillSubtraction: 0 },
      behaviorTree: {
        type: "selector",
        children: [{
          id: "c1", type: "combo", stages: [[2001]], lengthWeights: [{ length: 1, weight: 100 }], topRandomPercent: 100, moveSpeed: "RUN",
        }],
      },
    },
  };

  const hero = new Actor(world, {
    id: "hero", team: "player", isPlayer: true,
    animator: new Animator(buildRig({ idle: 1.0, walk: 0.8, run: 0.6, sprint: 0.5, dodge_f: 0.5, atk_1: 0.65, atk_2: 0.68, hit_react: 0.4 }), heroAnims, "hero"),
    controller: new CapsuleController(collision, heroAnims.capsule),
    data: heroData,
  }).setBrain(new PlayerBrain());

  const boss = new Actor(world, {
    id: "boss", team: "enemy",
    animator: new Animator(buildRig({ b_idle: 1.0, b_walk: 0.8, b_cleave: 1.2, b_stagger: 0.5 }), bossAnims, "boss"),
    controller: new CapsuleController(collision, bossAnims.capsule),
    data: bossData,
  }).setBrain(new AIBrain({ idleClip: "b_idle", locoFreeClips: ["b_walk"], locoLockClips: ["b_walk"] }));

  const hitCapsule = { a: new THREE.Vector3(), b: new THREE.Vector3(), r: 0.45 };
  boss.use({
    resolveHits() {
      if (boss.state !== "skill" || !boss.brain.skill || !hero.alive) return;
      const sk = boss.brain.skill.data;
      if (!sk?.damage) return;
      hitCapsule.a.set(hero.ch.position.x, 0.45, hero.ch.position.z);
      hitCapsule.b.set(hero.ch.position.x, 1.45, hero.ch.position.z);
      const hits = boss.hitter.test(hitCapsule, "hero");
      for (let i = 0; i < hits.length; i++) {
        const eff = sk.damage[String(hits[i].event.id)];
        if (eff) hero.receiveHit(boss, eff, hits[i].point, { effectId: hits[i].event.id });
      }
    },
  });

  world.addActor(hero, { role: "player" });
  world.addActor(boss, { role: "boss" });

  let seenStamp = -1;
  const coach = new CoachEngine({
    now: () => world.simTime,
    isPlaying: () => true,
    playerHp: () => hero.hp,
    targetHp: () => boss.hp,
    enabled: true,
    linkTime: true,
    actionKeys: new Set(["Space"]),
    createScript: (ctx) => ({
      name: "Sentinel",
      reset() { seenStamp = -1; },
      update() {
        if (boss.state !== "skill" || !boss.ch.cur || boss.ch.cur.stamp === seenStamp) return;
        seenStamp = boss.ch.cur.stamp;
        const impact = ctx.now + 0.62;
        ctx.show({
          kind: "cleave", title: "Cleave", type: "dodge", counter: true,
          steps: [{ key: "Space", label: "Dodge", at: impact - 0.05, early: impact - 0.22, late: impact + 0.06 }],
          endsAt: impact + 0.30,
        });
      },
    }),
  });
  timeScale.setProvider("coach", (rawDt) => coach.timeScale(rawDt));
  input.subscribe((code, isDown) => coach.onKey(code, isDown));

  events.on("combat:damage", (e) => {
    debug.record({ event: "damage", target: e.victim?.id || "actor", amount: e.damage });
  });

  const reset = () => {
    world.resetSubsystems();
    debug.log.length = 0;
    hero.reset(new THREE.Vector3(0, 0, -4.2), 0);
    boss.reset(new THREE.Vector3(0, 0, 3.2), Math.PI);
    boss.brain.becomeAware("arena");
    hero.brain.lockOn = true;
    hero.brain.lockTarget = boss;
    camera.snap(0, -0.18);
    coach.reset();
  };
  reset();

  return {
    world, hero, boss, coach, input, timeScale, debug, stage, collision, arenaGeo, renderer, reset,
    step(rawDt) {
      const simDt = rawDt * timeScale.evaluateGlobal(rawDt);
      world.step(simDt, "fight");
      coach.update(simDt, rawDt);
      input.endFrame();
    },
    dispose() {
      events.clear();
      input.dispose();
      stage.dispose();
      arenaGeo.dispose();
    },
  };
}

function buildCircuitTrackData() {
  const N = 32;
  const waypoints = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const r = 140 + Math.sin(a * 3) * 24;
    waypoints.push({
      x: Math.cos(a) * r,
      y: Math.sin(a * 2) * 4.2,
      z: Math.sin(a) * r * 0.85,
      width: 18,
      surface: i >= 8 && i <= 12 ? "sand" : i >= 20 && i <= 23 ? "water" : "dirt",
    });
  }
  const checkpoints = [];
  for (let i = 0; i < N; i += 4) {
    const p = waypoints[i], nx = waypoints[(i + 1) % N];
    const dx = nx.x - p.x, dz = nx.z - p.z, l = Math.hypot(dx, dz) || 1;
    checkpoints.push({ x: p.x, z: p.z, dirX: dx / l, dirZ: dz / l, width: 24, isStart: i === 0 });
  }
  return {
    name: "QA Loop",
    laps: 2,
    roadWidth: 18,
    waypoints,
    checkpoints,
    bounds: { minX: -240, maxX: 240, minZ: -220, maxZ: 220 },
  };
}

function buildHeadlessTruckModel() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  body.name = "body";
  body.add(new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.6, 4.5), new THREE.MeshStandardMaterial()));
  root.add(body);
  for (const [k, [x, y, z]] of Object.entries({ FL: [1, 0.46, 1.5], FR: [-1, 0.46, 1.5], RL: [1, 0.46, -1.5], RR: [-1, 0.46, -1.5] })) {
    const w = new THREE.Group();
    w.name = `wheel_${k}`;
    w.position.set(x, y, z);
    root.add(w);
  }
  return root;
}

function createVehicleRaceSession() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(48.5, 16 / 9, 0.2, 2000);
  const events = new EventBus();
  const debug = new DebugBridge({ maxLog: 2000 });
  const input = new Input(null, { pointerLock: false });
  const trackData = buildCircuitTrackData();
  const terrain = new TerrainSurface(trackData);
  const director = new RaceDirector(terrain, trackData, events);
  scene.add(director.gateGroup);
  const cameraRig = new ChaseCamera(camera, terrain);
  const vfx = new OffroadVfx(scene);
  const drivingLine = new DrivingLine(scene);
  drivingLine.setTerrain(terrain);
  const destructibles = new OffroadDestructibles(scene);
  destructibles.populateTrackSideProps(terrain, { includeFences: true, includeCacti: true, includeSigns: true });
  const rewindBuffer = new VehicleRewindBuffer({ maxSeconds: 5.0, hz: 60, maxVehicles: 4 });

  const playerModel = buildHeadlessTruckModel();
  const aiModel = buildHeadlessTruckModel();
  scene.add(playerModel, aiModel);

  const playerVehicle = new VehiclePhysics(terrain, { id: "player", massKg: 2150 });
  playerVehicle.attachModel(playerModel);
  const aiVehicle = new VehiclePhysics(terrain, { id: "ai_1", massKg: 2200 });
  aiVehicle.attachModel(aiModel);
  const aiBrain = new AiRacer(aiVehicle, terrain, { skill: 0.9, laneOffset: 2.5, lanePhase: 0.75 });
  const allVehicles = [playerVehicle, aiVehicle];

  director.setupGrid([
    { id: "player", name: "Player", vehicle: playerVehicle, isPlayer: true },
    { id: "ai_1", name: "Drivatar", vehicle: aiVehicle, isPlayer: false },
  ]);
  director.state = "racing";
  cameraRig.snap(playerVehicle);
  debug.setClock(() => director.raceTime);
  events.on("race:checkpoint", (cp) => debug.record({ event: "checkpoint", index: cp.index }));
  events.on("race:skill", (sk) => debug.record({ event: "skill", label: sk.label, points: sk.points }));

  const mouseScratch = { dx: 0, dy: 0 };
  return {
    scene, camera, events, debug, input, terrain, director, cameraRig, vfx, drivingLine, playerVehicle, aiVehicle, aiBrain,
    step(dt) {
      const ctrl = {
        throttle: (input.held("KeyW") || input.held("ArrowUp")) ? 1 : 0,
        brake: (input.held("KeyS") || input.held("ArrowDown")) ? 1 : 0,
        steer: ((input.held("KeyA") || input.held("ArrowLeft")) ? 1 : 0) - ((input.held("KeyD") || input.held("ArrowRight")) ? 1 : 0),
        handbrake: input.held("Space"),
      };
      playerVehicle.step(ctrl, dt);
      vfx.emitForVehicle(playerVehicle, dt, true);

      const aiCtrl = aiBrain.computeControls(dt, allVehicles, true);
      aiVehicle.step(aiCtrl, dt);
      vfx.emitForVehicle(aiVehicle, dt, false);

      VehiclePhysics.resolveCarCollision(playerVehicle, aiVehicle);
      destructibles.update(dt, allVehicles, { playerVehicle, vfx, director, cameraRig, rewindBuffer });
      director.update(dt);
      rewindBuffer.record(dt, allVehicles, director);
      drivingLine.update(playerVehicle);
      vfx.update(dt, camera.position);
      cameraRig.update(playerVehicle, dt, input.takeMouse(mouseScratch));
      input.endFrame();
    },
    dispose() {
      playerVehicle.disposeVisuals();
      aiVehicle.disposeVisuals();
      scene.remove(playerModel, aiModel, director.gateGroup);
      cameraRig.dispose();
      destructibles.dispose();
      drivingLine.dispose();
      vfx.dispose();
      input.dispose();
      events.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Layer 2: Deterministic Replay Harness (3a/3d + 3a/vehicle + 3a/2d)
// ---------------------------------------------------------------------------

async function testDeterministicReplays() {
  // 1A. 3D Action Combat + Coach replay parity & perturbation sensitivity
  const combatTape = [
    { frame: 0, key: "KeyW", down: true },
    { frame: 24, key: "KeyW", down: false },
    { frame: 26, key: "Mouse0", down: true },
    { frame: 28, key: "Mouse0", down: false },
    { frame: 52, key: "Mouse0", down: true },
    { frame: 54, key: "Mouse0", down: false },
    { frame: 82, key: "Space", down: true },
    { frame: 84, key: "Space", down: false },
    { frame: 118, key: "Mouse0", down: true },
    { frame: 120, key: "Mouse0", down: false },
  ];

  const runCombatTape = (tape, seed = 20260501) => {
    const s = createCombatEncounterSession();
    try {
      const harness = new ReplayHarness({
        dt: 1 / 60,
        seed,
        input: s.input,
        debugBridge: s.debug,
        sampleEvery: 30,
        stepFrame: (dt) => s.step(dt),
        sampleState: () => ({
          simTime: s.world.simTime,
          heroX: s.hero.ch.position.x,
          heroZ: s.hero.ch.position.z,
          heroHp: s.hero.hp,
          heroStamina: s.hero.stamina,
          heroClip: s.hero.ch.clipName,
          bossX: s.boss.ch.position.x,
          bossZ: s.boss.ch.position.z,
          bossHp: s.boss.hp,
          bossFsm: s.boss.brain.fsm,
          coachCombo: s.coach.combo,
        }),
      });
      return harness.run(tape, 210);
    } finally {
      s.dispose();
    }
  };

  const run3dA = runCombatTape(combatTape, 20260501);
  const run3dB = runCombatTape(combatTape, 20260501);
  assert.equal(run3dA.digest, run3dB.digest, "3a/3d replay digest must be bit-identical across runs with same seed");
  assert.deepEqual(run3dA.snapshots, run3dB.snapshots);
  assert.ok(run3dA.finalState.bossHp < 1000, `Expected combo replay to damage boss, got bossHp=${run3dA.finalState.bossHp}`);
  assert.ok(Number.isFinite(run3dA.finalState.heroX) && Number.isFinite(run3dA.finalState.heroZ));

  // Verify input perturbation changes replay digest (proving tape inputs drive actual combat outcome)
  const passiveRun3d = runCombatTape([], 20260501);
  assert.notEqual(run3dA.digest, passiveRun3d.digest, "Different input tape must produce a distinct replay digest");
  assert.equal(passiveRun3d.finalState.bossHp, 1000);

  // 1B. 3D Vehicle Offroad Race replay parity (throttle + steering + handbrake drift)
  const vehicleTape = [
    { frame: 0, key: "KeyW", down: true },
    { frame: 75, key: "KeyD", down: true },
    { frame: 105, key: "Space", down: true },
    { frame: 125, key: "Space", down: false },
    { frame: 135, key: "KeyD", down: false },
    { frame: 160, key: "KeyA", down: true },
    { frame: 195, key: "KeyA", down: false },
  ];

  const runVehicleTape = (tape, seed = 9001) => withSeededMathRandom(seed, () => {
    const s = createVehicleRaceSession();
    try {
      const harness = new ReplayHarness({
        dt: 1 / 60,
        seed,
        input: s.input,
        debugBridge: s.debug,
        sampleEvery: 40,
        stepFrame: (dt) => s.step(dt),
        sampleState: () => {
          const ps = s.director.getPlayerState();
          return {
            raceTime: ps.raceTime,
            px: s.playerVehicle.position.x,
            py: s.playerVehicle.position.y,
            pz: s.playerVehicle.position.z,
            speedKmh: s.playerVehicle.speedKmh,
            gear: s.playerVehicle.gear,
            rpm: s.playerVehicle.rpm,
            driftAngle: s.playerVehicle.driftAngle,
            rank: ps.rank,
            ax: s.aiVehicle.position.x,
            az: s.aiVehicle.position.z,
          };
        },
      });
      return harness.run(tape, 240);
    } finally {
      s.dispose();
    }
  });

  const vehA = await runVehicleTape(vehicleTape, 9001);
  const vehB = await runVehicleTape(vehicleTape, 9001);
  assert.equal(vehA.digest, vehB.digest, "3a/vehicle replay digest must be identical across deterministic runs");
  assert.deepEqual(vehA.snapshots, vehB.snapshots);
  assert.ok(vehA.finalState.speedKmh > 60, `Expected trophy truck to accelerate past 60 km/h, got ${vehA.finalState.speedKmh}`);
  assert.ok(vehA.finalState.gear >= 2, `Expected automatic upshift past G1, got G${vehA.finalState.gear}`);

  // 1C. 2D PlayMaker FSM + PlatformerController replay parity (via built 3a.2d.js bundle)
  const bundle2dSrc = await readFile(join(ROOT, "build", "3a.2d.js"), "utf8");
  const runFsm2DTape = (seed = 777) => {
    const sandbox = {
      console, Math, Date, Float32Array, Float64Array, Int32Array, Uint8Array,
      Map, Set, Object, Array, Number, String, Boolean, RegExp, JSON, Error,
      performance: { now: () => 0 },
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(bundle2dSrc, sandbox);
    const { Fsm2D } = sandbox.ThreeA;

    const boss = { x: 620, y: 0, vx: 0, hp: 120, state: "Idle", swings: 0 };
    Fsm2D.action("QAWait", {
      enter(a) { a.t = 0; boss.state = a.state.name; },
      update(a) { a.t += a.dt; if (a.t >= a.p.sec) { a.event("NEXT"); a.finish(); } },
    });
    Fsm2D.action("QAChoose", {
      enter(a) {
        boss.state = "Choose";
        a.fsm.event(Math.random() < 0.5 ? "LEFT_DASH" : "RIGHT_DASH");
        a.finish();
      },
    });
    Fsm2D.action("QADash", {
      enter(a) { a.t = 0; boss.state = a.state.name; boss.vx = a.p.vx; boss.swings++; },
      update(a) {
        a.t += a.dt;
        boss.x += boss.vx * a.dt;
        if (a.t >= 0.25) { boss.vx = 0; a.event("DONE"); a.finish(); }
      },
    });

    const rt = Fsm2D.create({
      objects: [{
        id: 1, name: "Boss", active: true, position: [620, 0, 0],
        components: [{
          type: "PlayMakerFSM", fsmName: "Control",
          fsm: {
            startState: "Idle",
            states: [
              { name: "Idle", actions: [{ type: "QAWait", params: { sec: 0.3 } }], transitions: [{ event: "NEXT", to: "Choose" }] },
              { name: "Choose", actions: [{ type: "QAChoose" }], transitions: [{ event: "LEFT_DASH", to: "DashL" }, { event: "RIGHT_DASH", to: "DashR" }] },
              { name: "DashL", actions: [{ type: "QADash", params: { vx: -420 } }], transitions: [{ event: "DONE", to: "Idle" }] },
              { name: "DashR", actions: [{ type: "QADash", params: { vx: 320 } }], transitions: [{ event: "DONE", to: "Idle" }] },
            ],
          },
        }],
      }],
    }, {});
    rt.load();

    const hero = new Platformer2DController({ x: 200, y: 0 });
    const arena = { floorY: 0, wallLeft: 0, wallRight: 1000 };
    const held = new Set();
    const pressed = new Set();
    const released = new Set();

    const tape = [
      { frame: 5, key: "ArrowRight", down: true },
      { frame: 22, key: "Space", down: true },
      { frame: 32, key: "Space", down: false },
      { frame: 48, key: "KeyX", down: true },
      { frame: 50, key: "KeyX", down: false },
      { frame: 70, key: "ArrowRight", down: false },
    ];

    const harness = new ReplayHarness({
      dt: 1 / 60,
      seed,
      sampleEvery: 20,
      onKey: (code, isDown) => {
        if (isDown) { held.add(code); pressed.add(code); }
        else { held.delete(code); released.add(code); }
      },
      stepFrame: (dt) => {
        rt.update(dt);
        hero.step(dt, {
          moveX: (held.has("ArrowRight") ? 1 : 0) - (held.has("ArrowLeft") ? 1 : 0),
          jumpPressed: pressed.has("Space"),
          jumpReleased: released.has("Space"),
        }, arena);
        if (pressed.has("KeyX") && Math.abs(hero.x - boss.x) < 260) {
          boss.hp -= 25;
        }
        pressed.clear();
        released.clear();
      },
      sampleState: () => ({
        hx: hero.x,
        hy: hero.y,
        bx: boss.x,
        bState: boss.state,
        bHp: boss.hp,
        swings: boss.swings,
      }),
    });
    return harness.run(tape, 120);
  };

  const fsmA = runFsm2DTape(777);
  const fsmB = runFsm2DTape(777);
  assert.equal(fsmA.digest, fsmB.digest, "3a/2d FSM + Platformer replay digest must be identical across runs");
  assert.ok(fsmA.finalState.swings >= 2, "Expected boss FSM to execute multiple dash cycles");

  console.log(`PASS [1/3] Deterministic ReplayHarness across 3a/3d (${run3dA.digest}), 3a/vehicle (${vehA.digest}) & 3a/2d (${fsmA.digest})`);
}

// ---------------------------------------------------------------------------
// 2. Layer 3A: Hot-path zero-allocation & frame-budget gate
// ---------------------------------------------------------------------------

async function testHotPathZeroAllocationGate() {
  // 2A. 3a/3d CombatWorld + CoachEngine steady-state zero-clone check
  const combat = createCombatEncounterSession();
  let combatMs = 0;
  try {
    combat.input.down("KeyW");
    for (let i = 0; i < 45; i++) combat.step(1 / 60);

    const { counts, elapsedMs } = auditThreeHotPathAllocations(THREE, () => {
      for (let i = 0; i < 400; i++) {
        if (i === 120) combat.input.down("Space");
        if (i === 122) combat.input.up("Space");
        combat.step(1 / 60);
      }
    });
    combatMs = elapsedMs;
    assert.equal(counts.totalClones, 0, `3a/3d hot loop leaked Three.js clones: ${JSON.stringify(counts)}`);
    assert.ok(elapsedMs < 2000, `3a/3d 400-frame budget exceeded: ${elapsedMs.toFixed(1)}ms`);
  } finally {
    combat.dispose();
  }

  // 2B. 3a/vehicle (VehiclePhysics + AiRacer + RaceDirector + ChaseCamera + OffroadVfx + DrivingLine)
  const race = createVehicleRaceSession();
  let vehicleMs = 0;
  try {
    race.input.down("KeyW");
    race.input.down("KeyD");
    for (let i = 0; i < 60; i++) race.step(1 / 60);

    const standingsRef = race.director.standings;
    const playerStateRef = race.director.getPlayerState();

    const { counts, elapsedMs } = auditThreeHotPathAllocations(THREE, () => {
      for (let i = 0; i < 400; i++) {
        if (i === 150) race.input.down("Space");
        if (i === 180) race.input.up("Space");
        if (i === 220) race.cameraRig.cycleMode();
        race.step(1 / 60);
      }
    });
    vehicleMs = elapsedMs;
    assert.equal(counts.totalClones, 0, `3a/vehicle hot loop leaked Three.js clones: ${JSON.stringify(counts)}`);
    assert.equal(race.director.standings, standingsRef, "RaceDirector._sortStandings must sort in-place without spreading a new array");
    assert.equal(race.director.getPlayerState(), playerStateRef, "RaceDirector.getPlayerState must reuse pooled state object");
    assert.ok(elapsedMs < 2000, `3a/vehicle 400-frame budget exceeded: ${elapsedMs.toFixed(1)}ms`);
  } finally {
    race.dispose();
  }

  // 2C. 3a/2d Projectile2DSystem + SpriteVfxPool2D + smoothDamp in-place compaction & bounded pools
  const vfxPool = new SpriteVfxPool2D();
  const projSys = new Projectile2DSystem();
  const activeVfxRef = vfxPool.active;
  const activeProjRef = projSys.items;
  const enemies = [{ id: "e1", row: 0, x: 320, y: 100, radius: 22, hp: 9999, dead: false }];
  let camX = 0, camVel = 0;
  const t2d0 = performance.now();
  for (let i = 0; i < 500; i++) {
    if (i % 10 === 0) {
      vfxPool.spawn({ frames: ["f0", "f1"], x: i, y: 50, fps: 24 });
      projSys.spawn({ row: 0, x: 40, y: 100, vx: 600, vy: 0, damage: 5, radius: 12 });
    }
    vfxPool.update(1 / 60);
    projSys.update(1 / 60, enemies);
    [camX, camVel] = smoothDamp(camX, 240, camVel, 0.18, 1 / 60);
  }
  const ms2d = performance.now() - t2d0;
  assert.equal(vfxPool.active, activeVfxRef, "SpriteVfxPool2D must mutate active array in-place");
  assert.equal(projSys.items, activeProjRef, "Projectile2DSystem must mutate items array in-place");
  assert.ok(enemies[0].hp < 9999, "2D projectiles must register hits during stress loop");

  console.log(
    `PASS [2/3] Hot-path zero-alloc & frame-budget gate (3d=${combatMs.toFixed(1)}ms, vehicle=${vehicleMs.toFixed(1)}ms, 2d=${ms2d.toFixed(1)}ms)`,
  );
}

// ---------------------------------------------------------------------------
// 3. Layer 3B: Lifecycle dispose() & listener/scene leak audit
// ---------------------------------------------------------------------------

async function testLifecycleDisposeAndLeakAudit() {
  // 3A. Repeated Action3DEngine createWorld + dispose cycle
  for (let cycle = 0; cycle < 10; cycle++) {
    const mockRenderer = createMockWebGLRenderer({ withContext: false });
    const engine = new Action3DEngine({
      container: null,
      touch: false,
      stageOptions: { renderer: mockRenderer },
      inputOptions: { pointerLock: false },
    });
    const arenaGeo = buildArenaGeometry();
    const arenaGroup = new THREE.Group();
    arenaGroup.add(new THREE.Mesh(new THREE.BoxGeometry(10, 1, 10), new THREE.MeshStandardMaterial()));
    const world = engine.createWorld({
      arenaJson: { playArea: { center: [0, 0, 0], radius: 15 } },
      arenaGltf: { scene: arenaGroup },
      collisionGeometry: arenaGeo,
    });
    const unsub = engine.input.subscribe(() => {});
    world.step(1 / 60, "fight");
    unsub();
    engine.dispose();
    arenaGeo.dispose();

    assert.equal(mockRenderer._disposed, 1, "Action3DEngine.dispose() must dispose Stage renderer");
    assert.equal(engine.input.listeners.size, 0, "Input listeners must be empty after dispose");
    assert.equal(engine._endTimers.length, 0, "Pending end timers must be cleared on dispose");
  }

  // 3B. Repeated Vehicle subsystem mount + dispose cycle (scene children must return to 0)
  const sharedScene = new THREE.Scene();
  const trackData = buildCircuitTrackData();
  const terrain = new TerrainSurface(trackData);
  for (let cycle = 0; cycle < 12; cycle++) {
    const events = new EventBus();
    const vfx = new OffroadVfx(sharedScene);
    const line = new DrivingLine(sharedScene);
    line.setTerrain(terrain);
    const director = new RaceDirector(terrain, trackData, events);
    sharedScene.add(director.gateGroup);

    const model = buildHeadlessTruckModel();
    sharedScene.add(model);
    const car = new VehiclePhysics(terrain, { id: "car" });
    car.attachModel(model);
    director.setupGrid([{ id: "car", vehicle: car, isPlayer: true }]);
    director.state = "racing";

    car.step({ throttle: 1, steer: 0.3, brake: 0, handbrake: false }, 1 / 60);
    vfx.emitForVehicle(car, 1 / 60, true);
    vfx.update(1 / 60);
    line.update(car);

    car.disposeVisuals();
    sharedScene.remove(model, director.gateGroup);
    director.gateGroup.traverse((o) => {
      if (o.isMesh) {
        o.geometry?.dispose?.();
        o.material?.dispose?.();
      }
    });
    line.dispose();
    vfx.dispose();
    events.clear();

    assert.equal(
      sharedScene.children.length,
      0,
      `Cycle ${cycle}: scene leaked ${sharedScene.children.length} objects (${sharedScene.children.map((c) => c.name || c.type).join(", ")})`,
    );
  }

  // 3C. VehicleWorld class contract check
  assert.equal(typeof VehicleWorld.prototype.dispose, "function");

  console.log("PASS [3/3] Lifecycle dispose() & scene/listener leak audit (10x Action3DEngine + 12x Vehicle cycles, 0 leaked nodes)");
}

await testDeterministicReplays();
await testHotPathZeroAllocationGate();
await testLifecycleDisposeAndLeakAudit();
console.log("ALL 3A REPLAY, ZERO-ALLOC & LEAK QA GATES PASSED");
