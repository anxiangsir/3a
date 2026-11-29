// Comprehensive verification suite for 3a.js v0.5.0 modules across all 8 extraction pillars:
// 1. ARPG plugins (BuffStack, SkillSlotManager, StanceFocusController, FormSwapController, SummonManager)
// 2. Open-world traversal, vehicle/aircraft mount & skeleton rig tools
// 3. Deterministic forward-simulation CoachPlanner & FsmRuntimeProbe
// 4. Universal HUD primitives (TerrainMinimap, ArWaypointProjector, AnalogTachometer, KeyboardPauseMenu, ActionHudController)
// 5. 2D Platformer controller, SpriteAnim2D/Camera2DFx, polygon melee hit tests, SynthAudioBus
// 6. 2D LaneGrid2D, CardDeckBar, CollectiblePool2D, layered armor damage & Projectile2DSystem
// 7. InstancedScatter foliage/prop builder & ProceduralSkyEnv / TimeOfDayController
// 8. Unified CLI dev server & static Pages bundler + all built ESM/IIFE bundle export checks
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";

import { EventBus } from "../packages/core/index.js";
import {
  ObbSpatialGrid,
  BuffStack,
  SkillSlotManager,
  StanceFocusController,
  FormSwapController,
  SummonManager,
  sumBuffTableAttr,
  isSkillAllowedInWindow,
  GrappleGliderController,
  findSolidLandingNear,
  MountController,
  ArcadeVehicleController,
  setBoneAxisDelta,
  applySkeletonClip,
  AclClipPlayer,
  BoneChainPhysics,
  CharacterSwitcher,
  InstancedScatter,
  createSeededRng,
  createGrassClusterGeometry,
  SKY_PRESETS,
  createSkyDome,
  TimeOfDayController,
} from "../packages/action-3d/index.js";
import {
  CoachPlanner,
  scanTimingWindow,
  searchMoveAnswer,
  createFsmRuntimeProbe,
} from "../packages/coach/index.js";
import {
  TerrainMinimap,
  bakeTerrainHillshade,
  ArWaypointProjector,
  projectWorldToScreen,
  fmtRaceTime,
  AnalogTachometer,
  KeyboardPauseMenu,
  ActionHudController,
} from "../packages/hud/index.js";
import {
  Platformer2DController,
  DashFSM2D,
  AirSprintFSM2D,
  GroundSprintFSM2D,
  WallSlideFSM2D,
  ChargeSlashFSM2D,
  AirMoveFSM2D,
  ProjectileRegistry2D,
  SpriteAnim2D,
  SpriteVfxPool2D,
  Camera2DFx,
  pointInPolygon2D,
  polygonHitsCircle2D,
  polygonHitsRect2D,
  SynthAudioBus,
  ArenaCamera2D,
  LaneGrid2D,
  CardDeckBar,
  CollectiblePool2D,
  applyLayeredDamage,
  Projectile2DSystem,
  VectorProjectile2DSystem,
  FloatingFeedback2D,
} from "../packages/fsm-2d/index.js";
import {
  ReplayHarness,
  auditCrossFpsJumpParity,
  auditHighSpeedFall,
  auditSlopedSurfaceAabbs,
  auditCeilingCollision,
  auditGlideEnergy,
  auditOpenWorldSuite,
} from "../packages/qa/index.js";
import { startDevServer, buildStaticPages } from "../scripts/cli-tools.mjs";

const ROOT = join(import.meta.dir, "..");

async function testArpgPlugins() {
  const events = new EventBus();
  const buffTable = {
    "101": { effects: [{ type: "AddAttr", attr: "DmgDefBase", value: 25 }] },
    "102": { effects: [{ type: "AddAttr", attr: "DmgDefBase", value: 15 }, { type: "AddAttr", attr: "Atk", value: 10 }] },
  };
  assert.equal(sumBuffTableAttr(buffTable, [101, 102], "DmgDefBase"), 40);
  assert.equal(isSkillAllowedInWindow({ whitelist: [1001, 1002] }, "1002"), true);
  assert.equal(isSkillAllowedInWindow({ whitelist: [1001] }, 1002), false);
  assert.equal(isSkillAllowedInWindow({ blacklist: [999] }, 999), false);

  const buffs = new BuffStack({ events });
  buffs.add("iron", {
    duration: 2.0,
    maxStacks: 2,
    immuneLevel: 2,
    tags: ["superarmor"],
    effects: [{ type: "AddAttr", attr: "def", value: 20 }, { type: "MulAttr", attr: "atk", value: 1.1 }],
  });
  buffs.add("iron", {
    duration: 2.0,
    maxStacks: 2,
    immuneLevel: 2,
    tags: ["superarmor"],
    effects: [{ type: "AddAttr", attr: "def", value: 20 }, { type: "MulAttr", attr: "atk", value: 1.1 }],
  });
  assert.equal(buffs.hasTag("superarmor"), true);
  assert.equal(buffs.maxImmuneLevel(), 2);
  assert.equal(buffs.sumAttr("def"), 40);
  assert.ok(Math.abs(buffs.computeStat(100, "atk") - 121) < 1e-6);
  buffs.update(2.1);
  assert.equal(buffs.has("iron"), false);

  // SkillSlotManager + resource + cooldown + status
  let mp = 100;
  const hudEvents = [];
  events.on("hud:slot:add", (e) => hudEvents.push(e.id));
  const skills = new SkillSlotManager({
    events,
    getResource: () => mp,
    spendResource: (_, amt) => { mp -= amt; },
  });
  skills.register("immobilize", { key: "1", label: "定身", cooldown: 5, cost: 40 });
  skills.register("cloud", { key: "2", label: "聚形", cooldown: 4, cost: 70 });
  assert.deepEqual(hudEvents, ["immobilize", "cloud"]);
  assert.equal(skills.tryCast("immobilize").ok, true);
  assert.equal(mp, 60);
  assert.equal(skills.tryCast("immobilize").reason, "cooldown");
  assert.equal(skills.tryCast("cloud").reason, "resource");
  let endedReason = null;
  skills.startStatus("im", { duration: 1.0, onEnd: (_, r) => { endedReason = r; } });
  skills.tick(1.1);
  assert.equal(endedReason, "timeout");
  skills.tick(4.0);
  assert.equal(skills.canCast("immobilize").ok, true);

  // StanceFocusController
  const stances = new StanceFocusController({
    events,
    stances: [
      { id: "smash", label: "劈棍" },
      { id: "pillar", label: "立棍", talent: "t_pillar" },
      { id: "thrust", label: "戳棍" },
    ],
    focusLevels: [100, 200, 300],
  });
  assert.equal(stances.setStance("pillar"), false);
  stances.unlockTalent("t_pillar");
  assert.equal(stances.setStance("pillar"), true);
  assert.equal(stances.cycleStance(1), "thrust");
  stances.beginCharge();
  stances.enterChargeLoop();
  stances.update(2.0);
  assert.ok(stances.focusPips >= 1);
  const spent = stances.releaseCharge();
  assert.ok(spent >= 1);
  assert.equal(stances.focus, 0);
  stances.openParryWindow(0.25);
  assert.equal(stances.inParryWindow(), true);
  stances.update(0.3);
  assert.equal(stances.inParryWindow(), false);

  // FormSwapController + SummonManager
  const makeForm = (id) => ({
    id,
    ch: { position: new THREE.Vector3(3, 0, 4), yaw: 0.7, root: { visible: true } },
    ctl: { id },
  });
  const base = makeForm("wukong");
  const wolf = makeForm("gycy_lang");
  wolf.ch.root.visible = false;
  const actor = { form: "wukong", ch: base.ch, ctl: base.ctl, hp: 75, maxHp: 100, stamina: 50, maxStamina: 100, stats: { atk: 30 } };
  const swapper = new FormSwapController(actor, { baseFormId: "wukong", events });
  swapper.registerForm("gycy_lang", { ch: wolf.ch, ctl: wolf.ctl, maxHp: 220, maxEnergy: 10, drainPerSec: 5 });
  assert.equal(swapper.enter("gycy_lang"), true);
  assert.equal(actor.form, "gycy_lang");
  assert.equal(actor.maxHp, 220);
  assert.equal(wolf.ch.root.visible, true);
  assert.equal(base.ch.root.visible, false);
  // Fatal hit while transformed reverts safely instead of killing player
  assert.equal(swapper.onBeforeDie(), true);
  assert.equal(actor.form, "wukong");
  assert.equal(actor.hp, 75);
  assert.equal(actor.maxHp, 100);

  const summons = new SummonManager({ maxActive: 2, events });
  const s1 = summons.spawn({ kind: "decoy", duration: 5, taunt: 10 });
  const s2 = summons.spawn({ kind: "snake", duration: 1, taunt: 2 });
  assert.equal(summons.highestTaunt().id, s1.id);
  summons.spawn({ kind: "snake", duration: 5, taunt: 3 }); // evicts oldest (s1)
  assert.equal(summons.count, 2);
  summons.update(1.2); // expires s2
  assert.equal(summons.count, 1);

  console.log("PASS [1/8] ARPG plugins (BuffStack, SkillSlotManager, StanceFocus, FormSwap, SummonManager)");
}

async function testOpenWorldTraversalAndVehicles() {
  // 1. GrappleGliderController with ObbSpatialGrid rooftop auto-discovery
  const obb = new ObbSpatialGrid({ cellSize: 8 });
  obb.registerInstances({
    bMin: [-4, 0, -4],
    bMax: [4, 22, 4],
    items: [{ p: [0, 0, 22], q: [0, 0, 0, 1], s: [1, 1, 1] }],
    category: "building",
    chunkId: "c_0_0",
  });

  const trav = new GrappleGliderController({ worldLimit: 400 });
  trav.position.set(0, 0, 0);
  const added = trav.registerChunkRooftops("c_0_0", obb);
  assert.equal(added, 1);

  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 500);
  cam.position.set(0, 2, -6);
  cam.lookAt(0, 12, 22);
  cam.updateMatrixWorld(true);

  const lock = trav.findBestTarget(cam, { viewportWidth: 1280, viewportHeight: 720 });
  assert.ok(lock && lock.pos.y > 20, "Should lock onto rooftop anchor ahead of camera");
  assert.equal(trav.fireGrapple(lock), true);
  assert.equal(trav.mode, "grapple_shoot");
  for (let i = 0; i < 4; i++) trav.step(0.04, {}, {});
  assert.equal(trav.mode, "grapple_pull");

  // Trigger mid-pull Arkham boost straight into sky gliding
  assert.equal(trav.triggerBoost(), true);
  assert.equal(trav.gliding, true);
  assert.equal(trav.mode, "glide");

  // Dive increases speed, pull-up turns speed into climb
  const speedBeforeDive = trav.glideSpeed;
  for (let i = 0; i < 20; i++) trav.step(1 / 60, { dive: true }, { sampleGround: () => 0 });
  assert.ok(trav.glideSpeed > speedBeforeDive + 2, "Diving should accelerate glide speed");
  trav.step(0.05, { pullUp: true }, { sampleGround: () => 0 });
  assert.ok(trav.velocity.y > -10, "Pulling up should generate lift");

  // Ledge mantle helper & rooftop landing probe
  trav.exitGlide();
  trav.position.set(0, 0.5, 0);
  const mantled = trav.tryLedgeMantle(0, 1, () => 2.0, () => false);
  assert.equal(mantled, true);
  assert.equal(trav.mode, "mantle");
  for (let i = 0; i < 20; i++) trav.step(0.02, {}, { sampleGround: () => 2.0 });
  assert.equal(trav.mode, "on_foot");
  assert.ok(trav.position.y >= 1.9);

  const landing = findSolidLandingNear(0, 22, 22, 0, 1, () => 22, () => false);
  assert.equal(landing.hasRoof, true);

  // Ceiling collision & frame-rate-independent midpoint gravity
  obb.registerInstances({
    bMin: [-2, 0, -2],
    bMax: [2, 0.5, 2],
    items: [{ p: [0, 3.0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] }],
    category: "building",
    chunkId: "c_ceil",
  });
  assert.equal(obb.sampleCeilingHeight(0, 0.5, 0, 1.65, 4.0), 3.0);
  trav.position.set(0, 0, 0);
  trav.velocity.set(0, 10, 0);
  trav.onGround = false;
  for (let i = 0; i < 20; i++) {
    trav.step(1 / 60, { jumpHeld: true }, {
      sampleGround: () => 0,
      sampleCeiling: (x, y, z, h, r) => obb.sampleCeilingHeight(x, y, z, h, r),
    });
  }
  assert.ok(trav.position.y + trav.headHeight <= 3.02, "Upward jump must bonk solid ceiling instead of phasing through");

  // 2. MountController & ArcadeVehicleController (car + tank jump + jet aircraft)
  const vehCtl = new ArcadeVehicleController({ worldLimit: 500 });
  const mounts = new MountController({ maxInteractDist: 12 });

  const wheelBone = new THREE.Object3D();
  const restQuats = { Wheel_FL: wheelBone.quaternion.clone() };
  const car = mounts.registerVehicle(vehCtl.createVehicleState({
    id: "batmobile",
    role: "car",
    position: [2, 0, 2],
    bones: { Wheel_FL: wheelBone },
    restQuats,
  }));
  const jet = mounts.registerVehicle(vehCtl.createVehicleState({
    id: "batwing",
    role: "aircraft_jet",
    position: [0, 40, 0],
  }));

  const near = mounts.findNearest(new THREE.Vector3(0, 0, 0));
  assert.equal(near.id, "batmobile");
  mounts.enter(car);
  for (let i = 0; i < 30; i++) vehCtl.step(car, 1 / 60, { throttle: 1, steer: 0.4, boost: true }, { sampleGround: () => 0 });
  assert.ok(car.speed > 5 && Math.abs(car.wheelSpin) > 1);
  assert.equal(setBoneAxisDelta(car.bones, restQuats, "Wheel_FL", new THREE.Vector3(0, 1, 0), 0.5), true);
  const exitGround = mounts.exit({ sampleGround: () => 0 });
  assert.equal(exitGround.airborneEject, false);

  mounts.enter(jet);
  for (let i = 0; i < 20; i++) vehCtl.step(jet, 1 / 60, { throttle: 1, ascend: 1, boost: true }, { sampleGround: () => 0 });
  assert.ok(jet.position.y > 41 && jet.speed > 5);
  const exitAir = mounts.exit({ sampleGround: () => 0 });
  assert.equal(exitAir.airborneEject, true);
  assert.ok(exitAir.exitVel.length() > 10);

  // 3. AclClipPlayer, BoneChainPhysics, CharacterSwitcher
  const b0 = new THREE.Object3D();
  const b1 = new THREE.Object3D();
  const player = new AclClipPlayer({ Spine: b0, Cape_1: b1 }).captureRestPose();
  player.addClips({
    run: {
      fps: 30,
      frames: 2,
      tracks: {
        Spine: {
          r: [[0, 0, 0, 1], [0, Math.sin(0.25), 0, Math.cos(0.25)]],
          p: [[0, 0, 0], [0, 0.2, 0]],
        },
      },
    },
  });
  player.play("run");
  player.update(1 / 60);
  assert.ok(b0.position.y > 0);

  const capePhys = new BoneChainPhysics({
    bones: { Cape_1: b1 },
    chains: [{ names: ["Cape_1"], side: 1 }],
  }).captureRestPose();
  capePhys.update(0.05, { speed: 18, dive: 1 });
  assert.ok(b1.quaternion.angleTo(capePhys.restQuats.Cape_1) > 0.01);

  const switcher = new CharacterSwitcher();
  const rA = new THREE.Object3D();
  rA.position.set(10, 2, -5);
  const rB = new THREE.Object3D();
  rB.visible = false;
  switcher.register("batman", { root: rA, loaded: true });
  switcher.register("nightwing", { load: async () => ({ root: rB }) });
  await switcher.switchTo("nightwing");
  assert.equal(switcher.activeId, "nightwing");
  assert.equal(rA.visible, false);
  assert.equal(rB.visible, true);
  assert.equal(rB.position.x, 10);

  console.log("PASS [2/8] Open-world traversal, MountController/ArcadeVehicle & SkeletonRigTools");
}

async function testCoachPlanner() {
  // 1. scanTimingWindow finds widest clean window & trims safety frames
  const { window: w } = scanTimingWindow(
    (t) => ({ ok: t >= 0.20 && t <= 0.40, t0: t }),
    0,
    0.6,
    { dt: 1 / 60, safetyFrames: 1 },
  );
  assert.ok(w && w.frames >= 10 && w.early > 0.20 && w.late < 0.40);

  // 2. searchMoveAnswer picks jump dodge when standing gets hit
  const threatAt = 0.35;
  const simulate = (plan) => {
    const jump = plan.find((s) => s.type === "jump");
    if (jump && jump.at >= threatAt - 0.16 && jump.at <= threatAt - 0.04) {
      return { hit: false, t0: Infinity };
    }
    return { hit: true, t0: threatAt, by: { kind: "sweep" } };
  };
  const ans = searchMoveAnswer({
    simulate,
    now: 0,
    scanSpan: 0.6,
    untimed: [{ family: "stand", keys: 0, plan: [] }],
    timed: [{ family: "jump", keys: 1, plan: (t) => [{ type: "jump", at: t }] }],
  });
  assert.ok(ans && !ans.leastDamage && ans.family === "jump" && ans.window);

  // 3. Unavoidable hit produces leastDamage fallback
  const worstAns = searchMoveAnswer({
    simulate: (plan) => ({ hit: true, t0: plan.length ? 0.52 : 0.25, by: { kind: "beam" } }),
    now: 0,
    scanSpan: 0.4,
    untimed: [{ family: "stand", keys: 0, plan: [] }],
    timed: [{ family: "dash", keys: 1, plan: (t) => [{ type: "dash", at: t }] }],
  });
  assert.ok(worstAns && worstAns.leastDamage === true && worstAns.family === "dash");

  // 4. CoachPlanner preempts rank-1 punish when rank-0 urgent threat appears
  let now = 0;
  let threats = false;
  const switches = [];
  const planner = new CoachPlanner({
    getNow: () => now,
    onSwitch: (cand) => switches.push(cand.key),
    getCandidates: () => {
      const list = [{ key: "punish", rank: 1, deadline: 1.0, make: () => ({ steps: [{ key: "KeyX", timed: true, at: 0.8 }], index: 0 }) }];
      if (threats) list.push({ key: "threat_sweep", rank: 0, deadline: 0.3, make: () => ({ steps: [{ key: "KeyZ", timed: true, at: 0.25 }], index: 0 }) });
      return list;
    },
  });
  planner.update();
  assert.equal(planner.current.cand.key, "punish");
  threats = true;
  now = 0.05;
  planner.update();
  assert.equal(planner.current.cand.key, "threat_sweep");
  assert.deepEqual(switches, ["punish", "threat_sweep"]);

  // 5. createFsmRuntimeProbe reads mock Fsm2D runtime cleanly
  const mockGo = {
    x: 4, y: 2, scaleX: -1,
    rigidbody2d: { vx: 3, vy: -1 },
    healthManager: { hp: 80 },
    fsm: () => ({ activeState: { name: "Charge", actions: [{ type: "Wait", _left: 0.25, _total: 0.5 }] }, stateTime: 0.1, vars: { Phase: 2 } }),
  };
  const probe = createFsmRuntimeProbe({ rt: { byPath: (p) => (p === "Boss" ? mockGo : null), globals: { G: 9 } } });
  assert.equal(probe.state("Boss").name, "Charge");
  assert.equal(probe.wait("Boss").left, 0.25);
  assert.equal(probe.variable("Boss", "Phase"), 2);
  assert.equal(probe.hp("Boss"), 80);
  assert.equal(probe.facing("Boss"), 1);

  console.log("PASS [3/8] Deterministic CoachPlanner, scanTimingWindow, searchMoveAnswer & FsmRuntimeProbe");
}

async function testHudPrimitives() {
  // 1. bakeTerrainHillshade + TerrainMinimap
  const n = 9;
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = Math.sin(i * 0.6) * 8 + j * 1.5;
  const baked = bakeTerrainHillshade(heights, n, { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }, { upsample: 2 });
  assert.ok(baked && baked.width === 17 && baked.pixels.length === 17 * 17 * 4);
  const mm = new TerrainMinimap(null);
  const ptAhead = mm.worldToMap(0, 50, 0, 0, 0, 1);
  assert.ok(ptAhead.y < mm.size * mm.anchorYRatio, "Point ahead of player should project upward on heading-up minimap");

  // 2. ArWaypointProjector & fmtRaceTime
  assert.equal(fmtRaceTime(65.432), "01:05.432");
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  cam.position.set(0, 2, 0);
  cam.lookAt(0, 2, -50);
  cam.updateMatrixWorld(true);
  const proj = new ArWaypointProjector({ minDist: 20, fadeSpan: 40, clampEdge: true });
  const front = proj.project({ x: 0, y: 2, z: -60 }, cam, 1280, 720);
  assert.equal(front.behind, false);
  assert.ok(Math.abs(front.x - 640) < 2 && Math.abs(front.opacity - 1) < 1e-6);
  const near = proj.project({ x: 0, y: 2, z: -10 }, cam, 1280, 720);
  assert.equal(near.opacity, 0);
  const back = proj.project({ x: 0, y: 2, z: 30 }, cam, 1280, 720);
  assert.equal(back.behind, true);
  assert.equal(back.clamped, true);

  // 3. AnalogTachometer
  const tach = new AnalogTachometer(null, { maxRpm: 8000, redlineRpm: 7000 });
  const a1 = tach.stepNeedle(6000, 0.1);
  assert.ok(tach.needleRpm > 4000 && Number.isFinite(a1));

  // 4. KeyboardPauseMenu (immediate + deferred items)
  let quality = "med";
  let track = "a";
  let resumed = false;
  const menu = new KeyboardPauseMenu({
    target: null,
    items: [
      { label: "Resume", run: () => { resumed = true; } },
      { label: "Quality", values: [{ value: "low", label: "Low" }, { value: "med", label: "Med" }, { value: "high", label: "High" }], get: () => quality, set: (v) => { quality = v; } },
      { label: "Track", deferred: true, values: [{ value: "a", label: "A" }, { value: "b", label: "B" }], get: () => track, set: (v) => { track = v; } },
    ],
  });
  menu.open();
  menu.handleKey({ code: "Enter" });
  assert.equal(resumed, true);
  menu.handleKey({ code: "ArrowDown" });
  menu.handleKey({ code: "ArrowRight" });
  assert.equal(quality, "high");
  menu.handleKey({ code: "ArrowDown" });
  menu.handleKey({ code: "ArrowRight" });
  assert.equal(track, "a", "Deferred option must wait for Enter");
  menu.handleKey({ code: "Enter" });
  assert.equal(track, "b");
  menu.handleKey({ code: "Escape" });
  assert.equal(menu.isOpen, false);

  // 5. ActionHudController
  const bus = new EventBus();
  const hud = new ActionHudController({ events: bus });
  bus.emit("hud:slot:add", { id: "s1", key: "1", label: "定身", order: 10 });
  bus.emit("hud:slot:update", { id: "s1", cd: 3.5, cdMax: 5 });
  bus.emit("toast", { text: "破防!", duration: 0.5 });
  bus.emit("combat:damage", { damage: 412, crit: true });
  assert.equal(hud.slots.get("s1").cd, 3.5);
  assert.equal(hud.damageNumbers.length, 1);
  hud.update(1.0);
  assert.equal(hud.toast.remaining, 0);
  assert.equal(hud.damageNumbers.length, 0);
  hud.dispose();

  console.log("PASS [4/8] Universal HUD (TerrainMinimap, ArWaypointProjector, Tachometer, PauseMenu, ActionHud)");
}

async function testPlatformerAndAudio2D() {
  const hero = new Platformer2DController({ x: 100, y: 0 });
  const arena = { floorY: 0, wallLeft: 0, wallRight: 800, solidAt: (x) => x < 450 || x > 550 };

  // Settle on ground, run, then variable jump + early release cut
  hero.step(1 / 60, {}, arena);
  assert.equal(hero.onGround, true);
  hero.step(1 / 60, { moveX: 1, jumpPressed: true }, arena);
  assert.ok(hero.vy < -800);
  hero.step(1 / 60, { moveX: 1, jumpReleased: true }, arena);
  assert.ok(hero.vy > -500, "Releasing jump early should cut upward velocity");

  // Double jump & air dash & pogo reset
  hero.step(1 / 60, { jumpPressed: true }, arena);
  assert.equal(hero.airJumpsLeft, 0);
  assert.equal(hero.triggerDash(1), true);
  assert.equal(hero.airDashAvailable, false);
  hero.triggerPogo();
  assert.equal(hero.airDashAvailable, true);
  assert.equal(hero.airJumpsLeft, 1);

  // Hit & invulnerability + safe point respawn
  assert.equal(hero.takeHit(hero.x + 30), true);
  assert.equal(hero.takeHit(hero.x + 30), false, "Should ignore hits during i-frames");
  hero.setSafePoint(120, 0);
  hero.x = 500;
  hero.y = 300;
  hero.respawnAtSafePoint();
  assert.equal(hero.x, 120);
  assert.equal(hero.y, 0);

  // Platformer2DController.resolve(): integrate + floor/wall/ceiling without input/gravity.
  const resolver = new Platformer2DController({ x: 100, y: 0, halfW: 10, height: 20 });
  resolver.vy = 100;
  let resolved = resolver.resolve(0.1, { floorY: 0, solidAt: () => true, wallLeft: 0, wallRight: 200 });
  assert.equal(resolver.y, 0);
  assert.equal(resolver.vy, 0);
  assert.equal(resolved.landed, true);
  resolver.x = 190;
  resolver.vx = 100;
  resolver.vy = 0;
  resolver.onGround = true;
  resolved = resolver.resolve(0.2, { floorY: 0, solidAt: () => true, wallLeft: 0, wallRight: 200 });
  assert.equal(resolver.x, 190);
  assert.equal(resolver.vx, 0);
  assert.equal(resolved.hitWall, 1);
  resolver.x = 100;
  resolver.y = 5;
  resolver.vy = -100;
  resolver.vx = 0;
  resolved = resolver.resolve(0.1, { floorY: 0, ceilingY: 10, solidAt: () => true });
  assert.equal(resolver.y, 10);
  assert.equal(resolver.vy, 0);
  assert.equal(resolved.hitCeiling, true);

  // DashFSM2D: ground/air/down velocity, partial final step and cancel.
  const dash = new DashFSM2D({ groundDuration: 0.1, airDuration: 0.02, downDuration: 0.25, groundSpeed: 1000, downSpeed: 1500 });
  let dashState = dash.trigger("ground", 1);
  assert.equal(dashState.vx, 1000);
  assert.equal(dashState.vy, 0);
  dashState = dash.update(0.05);
  assert.equal(dashState.active, true);
  assert.equal(dashState.timer, 0.05);
  assert.equal(dashState.step, 0.05);
  dashState = dash.update(0.1);
  assert.equal(dashState.active, false);
  assert.equal(dashState.finished, true);
  assert.equal(dashState.step, 0.05);
  dash.trigger("air", -1);
  dashState = dash.update(0.02);
  assert.equal(dashState.finished, true);
  dash.trigger("down", 1);
  dashState = dash.update(0.01);
  assert.equal(dashState.vx, 0);
  assert.equal(dashState.vy, 1500);
  dash.cancel();
  assert.equal(dash.active, false);

  // AirSprintFSM2D with a mock Silksong host: start -> loop -> end, attack and restart.
  let airEnd = null;
  let airAttacks = 0;
  let airAttackQueued = false;
  const airHost = {
    hornet: {
      vx: 500, vy: 0, facing: 1, gliding: false, gravityScale: 1, onWall: 0,
      dashAnimTimer: 0, extraAirVx: 0, exitAnim: null, attackCooldown: 0,
    },
    input: { held: (code) => code === "KeyC" },
    terrainBelow: () => false,
    onClip: () => {},
    onEnd: (extraVx) => { airEnd = extraVx; },
    consumeAttack: () => { const q = airAttackQueued; airAttackQueued = false; return q; },
    queueJump: () => {},
    heroDash: () => {},
    heroJumpPressed: () => {},
    performAttack: () => { airAttacks++; },
    startGroundSprint: () => {},
    setExitAnimToIdle: () => {},
    wallAt: () => 0,
  };
  const air = new AirSprintFSM2D(airHost, {
    speed: 576, accelStep: 52.8, duration: 0.235, clipTime: 4 / 17,
    fallClampFrom: 480, fallClampTo: 1440, fallClampTime: 1, attackCooldown: 0.1,
    gravity: 2100, maxFallSpeed: 1500,
  });
  air.start({ target: 576 });
  assert.equal(air.state.phase, "start");
  assert.equal(air.state.clip, "sprint_air");
  assert.equal(airHost.hornet.airSprint, air.state);
  air.update(0.1);
  assert.equal(air.state.phase, "start");
  assert.ok(airHost.hornet.vx > 500);
  air.update(0.2);
  assert.equal(air.state.phase, "loop");
  assert.equal(air.state.clip, "sprint_air_loop");
  airHost.input.held = () => false;
  air.update(0.01);
  assert.equal(air.active, false);
  assert.equal(airEnd, 0);

  air.start({ target: 576 });
  airHost.input.held = () => true;
  air.state.attackCooldown = 0;
  airAttackQueued = true;
  air.update(0.01);
  assert.equal(airAttacks, 1);
  assert.equal(air.active, false);

  air.start({ target: 576 });
  airHost.hornet.dashCooldown = 1;
  air.dashPressed();
  assert.equal(air.state.phase, "restart");
  air.update(0.01);
  assert.equal(air.state.phase, "restart");
  air.update(0.01);
  assert.equal(air.state.phase, "start");
  air.cancel();

  // GroundSprintFSM2D with a mock host: run -> skid -> skid2 -> end, turn, bonk and jump antic.
  let groundEnd = null;
  let clipDone = false;
  let jumpQueued = false;
  let groundAttackQueued = false;
  let shuttlecockJump = false;
  const groundHost = {
    hornet: { x: 100, y: 0, vx: 0, vy: 0, facing: 1, onGround: true, animTime: 0 },
    input: { held: (code) => code === "KeyC" },
    audio: { playVoiceTable: () => {}, playSprintSlide: () => {}, playClip: () => {} },
    onClip: () => {},
    clipDone: () => clipDone,
    end: (kind, extraVx) => { groundEnd = { kind, extraVx }; },
    cancel: () => {},
    bonkEffects: () => {},
    startSprintAttack: (s) => { s.phase = "attack"; },
    updateSprintAttack: () => {},
    sprintAttackContacts: () => {},
    wandererRecoilListening: () => false,
    backflip: () => {},
    queueJump: () => { jumpQueued = true; },
    queueAttack: () => { groundAttackQueued = true; },
    consumeJump: () => { const q = jumpQueued; jumpQueued = false; return q; },
    consumeAttack: () => { const q = groundAttackQueued; groundAttackQueued = false; return q; },
    startAirSprintFromGround: () => {},
    startShuttlecockJump: () => { shuttlecockJump = true; },
    heroJumpPressed: () => {},
    performAttack: () => {},
    wallAtFacing: () => false,
    blocked: () => false,
    endShuttlecock: () => {},
  };
  const ground = new GroundSprintFSM2D(groundHost, {
    speed: 840, startSpeed: 1344, maxSpeed: 1920, nudge: 2.4, accelStep: 52.8,
    grace: 0.3, bonkTime: 0.35, skidDecel: 0.85, skidDecelMoving: 0.95,
    turnDecel: 0.9, bonkDecel: 0.9, gravity: 2100, maxFallSpeed: 1500,
  });
  groundHost.end = (kind, extraVx) => { groundEnd = { kind, extraVx }; ground.clear(); };
  ground.start(1344, 0, 0.4);
  assert.equal(ground.state.phase, "run");
  assert.equal(groundHost.hornet.groundSprint, ground.state);
  ground.update(0.1);
  assert.equal(ground.state.phase, "run");
  assert.ok(groundHost.hornet.vx > 0);
  groundHost.input.held = () => false;
  ground.update(0.01);
  assert.equal(ground.state.phase, "skid1");
  assert.equal(ground.state.clip, "skid_end_1");
  clipDone = true;
  ground.update(0.01);
  assert.equal(ground.state.phase, "skid2");
  ground.update(0.01);
  assert.equal(ground.active, false);
  assert.equal(groundEnd.kind, "normal");

  groundHost.input.held = (code) => code === "KeyC" || code === "ArrowLeft";
  clipDone = false;
  ground.start(1344, 0, 0.4);
  ground.update(0.01);
  assert.equal(ground.state.phase, "turn");
  assert.equal(groundHost.hornet.facing, -1);
  clipDone = true;
  ground.update(0.01);
  assert.equal(ground.state.phase, "run");
  groundHost.input.held = (code) => code === "KeyC";
  groundHost.wallAtFacing = () => true;
  ground.state.sprintTimer = 1;
  ground.contacts();
  assert.equal(ground.state.phase, "bonk");
  assert.notEqual(groundHost.hornet.vx, 0);
  ground.cancel();

  groundHost.input.held = (code) => code === "KeyC";
  ground.start(1344, 0, 0.4);
  jumpQueued = true;
  ground.update(0.01);
  assert.equal(ground.state.phase, "jumpAntic");
  clipDone = true;
  ground.update(0.01);
  assert.equal(shuttlecockJump, true);
  assert.equal(groundEnd.kind, "normal");

  groundHost.input.held = (code) => code === "KeyC";
  groundHost.input.held = (code) => code === "KeyC";
  ground.start(1344, 0, 0.4);
  groundAttackQueued = true;
  ground.update(0.01);
  assert.equal(ground.state.phase, "attack");
  ground.cancel();

  // WallSlideFSM2D: stick, slide, wall jump lock and leave.
  const wall = new WallSlideFSM2D({
    stickTime: 0.15, slideGravity: 1152, maxFallSpeed: 1500,
    wallJumpSpeed: 1200, lockTime: 0.3, walkSpeed: 576,
  });
  wall.contact(1);
  assert.equal(wall.onWall, 1);
  assert.equal(wall.stickTimer, 0.15);
  let wallState = wall.update(0.05, { vy: 100, onGround: false });
  assert.equal(wallState.vy, 0);
  assert.ok(Math.abs(wallState.stickTimer - 0.1) < 1e-9);
  wallState = wall.update(0.2, { vy: 100, onGround: false });
  assert.equal(wallState.vy, 0);
  assert.equal(wallState.stickTimer, 0);
  wallState = wall.update(0.1, { vy: 100, onGround: false });
  assert.ok(wallState.vy > 0);
  assert.equal(wall.jump(), true);
  assert.equal(wall.jumpDir, -1);
  assert.equal(wall.jumpTimer, 0.3);
  assert.equal(Math.round(wall.jumpVx()), -1200);
  wallState = wall.update(0.1, { vy: 0, onGround: false });
  assert.ok(Math.abs(wallState.jumpTimer - 0.2) < 1e-9);
  assert.equal(Math.round(wall.jumpVx()), -992);
  wall.leave();
  assert.equal(wall.onWall, 0);

  // ChargeSlashFSM2D: effect/hit window/end and Witch chain restart.
  const slashSource = {
    actorFrameCount: 4, actorFps: 10, totalDuration: 1,
    effectTrigger: 0.2, effectDuration: 0.5, effectFrameCount: 5, effectFps: 10,
    windows: [{ open: 0, close: 0.4, hitInterval: 0.1, shape: {} }],
    maxChain: 2, loopFps: 10, loopFrameCount: 4, loopEventFrame: 1,
  };
  const slash = new ChargeSlashFSM2D();
  const slashHornet = {
    chargeSlashElapsed: -1, chargeSlashCrestId: "", chargeSlashHitSets: [], chargeSlashHitTicks: [],
    chargeSlashBraked: false, chargeSlashEffectStart: 0, chargeSlashCommitAt: -1, chargeSlashNextLoopAt: -1,
    chargeSlashEndAt: 0, chargeSlashChainCount: 0, chargeSlashQueued: false,
  };
  slash.start("hunter", slashSource);
  slash.sync(slashHornet);
  assert.equal(slashHornet.chargeSlashElapsed, 0);
  assert.equal(slashHornet.chargeSlashEffectStart, 0.2);
  assert.equal(slashHornet.chargeSlashEndAt, 1);
  assert.equal(slashHornet.chargeSlashChainCount, 1);
  assert.equal(slash.hitSets.length, 1);
  let slashState = slash.update(0.1, slashSource);
  assert.equal(slashState.effect, false);
  assert.equal(slashState.windows.length, 0);
  slashState = slash.update(0.15, slashSource);
  assert.equal(slashState.effect, true);
  assert.equal(slashState.windows.length, 1);
  assert.equal(slashState.windows[0].index, 0);
  slash.markBraked();
  assert.equal(slash.braked, true);
  slashState = slash.update(0.8, slashSource);
  assert.equal(slashState.ended, true);
  assert.equal(slash.elapsed, -1);

  const witchSource = { ...slashSource, maxChain: 2, loopFps: 10, loopFrameCount: 4, loopEventFrame: 1, effectDuration: 0.2 };
  slash.start("witch", witchSource);
  slash.queue();
  slashState = slash.update(0.31, witchSource);
  assert.equal(slashState.witchChain, true);
  assert.equal(slash.nextLoopAt, 0.4);
  assert.equal(slash.commitAt, 0.7);
  slashState = slash.update(0.1, witchSource);
  assert.equal(slashState.witchLoop, true);
  assert.equal(slash.chainCount, 2);
  assert.equal(slash.effectStart, 0.4);
  slash.reset();
  assert.equal(slash.elapsed, -1);

  // AirMoveFSM2D: ground jump, jump cut, double jump, glide and Shuttlecock hand-off.
  const airMove = new AirMoveFSM2D({
    jumpRiseTime: 8 / 50, doubleJumpWindup: 4 / 50, doubleJumpRise: 4 / 50,
    doubleJumpSpeed: 1000, glideGravityScale: 0.1, glideRestore: 5,
  });
  const airHornet = {
    jumpingFromInput: false, jumpVelocity: 0, jumpRiseTimer: 0, jumpHoldTimer: 0, jumpMinHoldTime: 0.04,
    doubleJumpWindupTimer: 0, doubleJumpRiseTimer: 0, jumpsLeft: 1,
    glidePrimed: false, gliding: false, gravityScale: 1,
    vy: 0, vx: 0, onGround: false, onWall: 0, shuttlecock: null, extraAirVx: 0, extraAirDecay: 0,
    attackAnimTimer: 0,
  };
  airMove.groundJump(airHornet, 500);
  assert.equal(airHornet.jumpingFromInput, true);
  assert.equal(airHornet.jumpVelocity, 500);
  assert.equal(airHornet.jumpRiseTimer, 8 / 50);
  airHornet.vy = -500;
  airMove.updateJumpCut(airHornet, 0.05, { holdingJump: false });
  assert.equal(airHornet.vy, -250);
  assert.equal(airHornet.jumpingFromInput, false);

  airMove.doubleJump(airHornet);
  assert.equal(airHornet.jumpsLeft, 0);
  assert.equal(airHornet.doubleJumpWindupTimer, 4 / 50);
  airHornet.vy = 0;
  airMove.updateDoubleJump(airHornet, 0.09);
  assert.equal(airHornet.vy, -1000);
  airMove.updateDoubleJump(airHornet, 0.09);
  assert.equal(airHornet.doubleJumpRiseTimer, 0);

  airHornet.vy = 100;
  airHornet.onGround = false;
  airHornet.onWall = 0;
  airMove.primeGlide(airHornet);
  let glide = airMove.updateGlide(airHornet, 0.016, { holdingJump: true });
  assert.equal(glide.gliding, true);
  assert.equal(glide.opened, true);
  assert.equal(airHornet.gravityScale, 0.1);
  glide = airMove.updateGlide(airHornet, 0.016, { holdingJump: false });
  assert.equal(glide.gliding, false);
  assert.ok(airHornet.gravityScale > 0.1);

  const paused = { paused: false, pause() { this.paused = true; } };
  airHornet.vy = -100;
  airMove.startShuttlecock(airHornet, 300, paused);
  let shuttle = airMove.updateShuttlecock(airHornet, { attackAnimTimer: 0, dashHeld: false });
  assert.equal(shuttle.active, true);
  assert.equal(airHornet.vx, 300);
  airHornet.vy = 100;
  airHornet.jumpingFromInput = false;
  airHornet.onGround = false;
  shuttle = airMove.updateShuttlecock(airHornet, { attackAnimTimer: 0, dashHeld: true });
  assert.equal(shuttle.ended, true);
  assert.equal(shuttle.airSprint, true);
  assert.equal(airHornet.shuttlecock, null);
  assert.equal(paused.paused, true);
  assert.equal(airHornet.extraAirVx, 300);

  // ProjectileRegistry2D: array-compatible push/index/splice plus kind/fallback dispatch.
  const registry = new ProjectileRegistry2D();
  const seen = [];
  let drawn = 0;
  registry.register("arrow", {
    update: (p, dt) => { seen.push("arrow:" + p.x); p.x += 10 * dt; return p.x > 20; },
    draw: () => { drawn++; },
  });
  registry.setFallback((p) => { seen.push("fallback:" + p.type); return false; });
  registry.push({ type: "arrow", x: 0 });
  registry.push({ type: "boss_shot", x: 0 });
  assert.equal(registry.length, 2);
  assert.equal(registry[0].type, "arrow");
  registry.update(0.1);
  assert.equal(registry.length, 2);
  registry.update(2.1);
  assert.equal(registry.length, 1);
  assert.deepEqual(seen.slice(0, 2), ["fallback:boss_shot", "arrow:0"]);
  registry.draw({}, () => { drawn++; });
  assert.equal(drawn, 1);
  registry.splice(0, registry.length);
  assert.equal(registry.length, 0);

  // SpriteAnim2D + SpriteVfxPool2D + Camera2DFx + Polygon hit tests
  const firedEvents = [];
  const anim = new SpriteAnim2D({
    slash: { frames: ["f0", "f1", "f2"], fps: 10, loop: false, events: { 1: "hit_start" } },
  });
  anim.play("slash");
  anim.update(0.12, (ev) => firedEvents.push(ev));
  assert.deepEqual(firedEvents, ["hit_start"]);
  anim.update(0.3);
  assert.equal(anim.finished, true);

  // LoopSection: play 0..3 once, then wrap to loopStart (NeedleThrow 0-3 -> 1-3).
  const section = new SpriteAnim2D({
    chain: { frames: ["a", "b", "c", "d"], fps: 10, loop: true, loopStart: 1 },
  });
  section.play("chain");
  assert.equal(section.frameIndex, 0);
  const seenFrames = [];
  for (let i = 0; i < 8; i++) {
    section.update(0.11);
    seenFrames.push(section.frameIndex);
  }
  assert.deepEqual(seenFrames, [1, 2, 3, 1, 2, 3, 1, 2]);
  section.play("chain", { restart: true });
  section.setFrame(2);
  section.update(0.5);
  assert.equal(section.frameIndex, 2);
  section.releaseFrame();
  section.update(0.11);
  assert.equal(section.frameIndex, 1);

  let completed = 0;
  const once = new SpriteAnim2D({ hit: { frames: ["x", "y"], fps: 10, loop: false } });
  once.onComplete = () => completed++;
  once.play("hit");
  once.update(0.05);
  assert.equal(completed, 0);
  once.update(0.2);
  assert.equal(completed, 1);
  once.update(0.2);
  assert.equal(completed, 1);

  const pool = new SpriteVfxPool2D();
  pool.spawn({ frames: ["a", "b"], x: 10, y: 20, fps: 10 });
  pool.update(0.25);
  assert.equal(pool.active.length, 0);

  // Free-flight 2D projectiles: straight, gravity, pierce, one-shot, homing, bounce, lifetime.
  const straight = new VectorProjectile2DSystem();
  const shot = straight.spawn({ x: 0, y: 0, vx: 100, radius: 5, life: 1 });
  straight.update(0.5);
  assert.equal(Math.round(shot.x), 50);
  assert.equal(shot.angle, 0);

  const grav = new VectorProjectile2DSystem();
  const bomb = grav.spawn({ x: 0, y: 0, vx: 0, vy: 0, gravity: 100, life: 2 });
  grav.update(0.1);
  assert.ok(bomb.vy > 0);
  assert.ok(bomb.y > 0);

  const pierceHits = [];
  const pierce = new VectorProjectile2DSystem();
  pierce.spawn({ x: 0, y: 0, vx: 100, radius: 5, life: 2, pierce: true, maxHits: 2 });
  for (let i = 0; i < 25; i++) {
    pierce.update(0.05, [{ id: "a", x: 50, y: 0, radius: 5 }, { id: "b", x: 100, y: 0, radius: 5 }], (p, t) => pierceHits.push(t.id));
  }
  assert.deepEqual(pierceHits, ["a", "b"]);

  const oneShotHits = [];
  const onceShot = new VectorProjectile2DSystem();
  onceShot.spawn({ x: 0, y: 0, vx: 100, radius: 5, life: 2 });
  for (let i = 0; i < 10; i++) {
    onceShot.update(0.05, [{ id: "a", x: 50, y: 0, radius: 5 }, { id: "b", x: 100, y: 0, radius: 5 }], (p, t) => oneShotHits.push(t.id));
  }
  assert.deepEqual(oneShotHits, ["a"]);

  const homingSys = new VectorProjectile2DSystem();
  const homing = homingSys.spawn({ x: 0, y: 0, vx: 100, vy: 0, radius: 5, life: 2, homing: 10, target: { x: 0, y: 100 } });
  homingSys.update(0.25);
  assert.ok(homing.vy > 0);

  const bounceSys = new VectorProjectile2DSystem();
  const bounce = bounceSys.spawn({ x: 95, y: 0, vx: 100, radius: 5, life: 2, bounce: 1, bounds: { left: 0, right: 100, top: -100, bottom: 100 } });
  bounceSys.update(0.1);
  assert.ok(bounce.vx < 0);

  const briefSys = new VectorProjectile2DSystem();
  const brief = briefSys.spawn({ x: 0, y: 0, vx: 0, life: 0.05 });
  briefSys.update(0.1);
  assert.equal(brief.alive, false);

  const cam2d = new Camera2DFx({ x: 0, y: 0, lookAheadX: 50 });
  cam2d.addShake(0.8, 1, 0);
  cam2d.addHitstop(0.05);
  const res = cam2d.update(0.02, { targetX: 200, targetY: 0, facing: 1 });
  assert.equal(res.frozen, true);
  assert.ok(Math.abs(cam2d.shakeOffsetX) > 0);

  const arenaCam = new ArenaCamera2D({ pixelsPerUnit: 16, dampTime: 0.1 });
  arenaCam.configure({
    refCamX: 31.275,
    camY: 29,
    camLocks: { battle: [40, 60] },
    cameraRig: {
      dampTime: 0.2, dampTimeNormal: 0.2, dampTimeFalling: 0.03,
      dampTimeSlow: 0.5, dampTimeSlower: 0.75, slowTime: 0.25, sceneMin: [0, 10],
    },
  });
  let camRes = arenaCam.update(0, { heroUx: 100, heroUy: 15, lockKey: "battle", snap: true });
  assert.equal(camRes.ux, 60);
  assert.equal(Math.round(camRes.camX), Math.round((60 - 31.275) * 16));
  assert.equal(camRes.camY, 0);

  const lockArea = { cam: [0, 5, 12, 18] };
  camRes = arenaCam.update(0, { heroUx: 3, heroUy: 15, area: lockArea, lockKey: "battle", snap: true });
  assert.equal(camRes.uy, 15);
  assert.equal(Math.round(camRes.camY), Math.round((29 - 15) * 16));
  for (let i = 0; i < 20; i++) {
    camRes = arenaCam.update(1 / 60, {
      heroUx: 3, heroUy: 15, heroVy: 100, onGround: false, area: lockArea, lockKey: "battle",
    });
  }
  assert.ok(Number.isFinite(camRes.uy) && camRes.uy >= 12 && camRes.uy <= 18);
  camRes = arenaCam.update(1 / 60, { heroUx: 3, heroUy: 15, area: null, lockKey: "battle" });
  assert.equal(camRes.camY, 0);

  const slashPoly = [[0, 0], [80, -20], [80, 20]];
  assert.equal(pointInPolygon2D(40, 0, slashPoly), true);
  assert.equal(polygonHitsCircle2D(slashPoly, 85, 0, 10), true);
  assert.equal(polygonHitsRect2D(slashPoly, { left: 70, right: 110, top: -10, bottom: 10 }), true);

  // SynthAudioBus headless resilience
  const audio = new SynthAudioBus();
  audio.setVolume({ master: 0.7, muted: true });
  assert.equal(audio.muted, true);
  assert.equal(audio.playSynth("slash"), false); // no WebAudio in headless Bun, must not throw

  console.log("PASS [5/8] 2D PlatformerController, SpriteAnim2D, VectorProjectile2DSystem, Camera2DFx, PolygonHit & SynthAudioBus");
}

async function testLaneGridAndTowerDefense2D() {
  const grid = new LaneGrid2D({ rows: 5, cols: 9, originX: 100, originY: 80, cellW: 80, cellH: 90, minPlaceCol: 4, maxPlaceCol: 8 });
  const c = grid.cellCenter(2, 5);
  assert.deepEqual(grid.cellAt(c.x, c.y), { row: 2, col: 5 });
  assert.equal(grid.canPlaceAt(2, 2), false);
  assert.equal(grid.canPlaceAt(2, 5), true);

  const ents = [
    { id: "a", row: 2, x: 400, y: 310, dead: false },
    { id: "b", row: 2, x: 260, y: 300, dead: false },
    { id: "c", row: 1, x: 250, y: 210, dead: false },
  ];
  assert.equal(grid.nearestAhead(ents, 2, 200).id, "b");
  assert.equal(grid.sortByLaneDepth(ents)[0].id, "c");

  // CardDeckBar & CollectiblePool2D
  const deck = new CardDeckBar({
    currency: 150,
    cards: [{ id: "imp", cost: 50, cooldown: 3 }, { id: "garg", cost: 300, cooldown: 5 }],
  });
  assert.equal(deck.canPlay(1).reason, "currency");
  deck.select(0);
  assert.equal(deck.tryPlay().ok, true);
  assert.equal(deck.currency, 100);
  assert.equal(deck.canPlay(0).reason, "cooldown");
  deck.tick(3.1);
  assert.equal(deck.canPlay(0).ok, true);

  let banked = 0;
  const suns = new CollectiblePool2D({ bankX: 40, bankY: 40, onCollect: (s) => { banked += s.value; } });
  const spawned = suns.burst({ x: 300, y: 200, count: 2, value: 25, floorY: 220 });
  suns.clickAt(spawned[0].x, spawned[0].y);
  for (let i = 0; i < 60; i++) suns.update(0.05);
  assert.equal(banked, 25);

  // Layered armor damage & Projectile2DSystem & FloatingFeedback2D
  const screenDoorZombie = { id: "z1", row: 1, x: 400, hp: 200, armor1: 100, maxArmor1: 100, armor2: 150, maxArmor2: 150, dead: false };
  const r1 = applyLayeredDamage(screenDoorZombie, 160, { bypassArmor2: false });
  assert.equal(r1.armor2Broken, true);
  assert.equal(screenDoorZombie.armor1, 90);

  const shielded = { id: "z2", row: 1, x: 420, hp: 100, armor1: 0, maxArmor1: 0, armor2: 200, maxArmor2: 200, dead: false };
  const projs = new Projectile2DSystem();
  projs.spawn({ kind: "lob", row: 1, x: 100, y: 120, targetX: 420, targetY: 120, flightTime: 0.4, damage: 60 });
  for (let i = 0; i < 10; i++) projs.update(0.05, [shielded]);
  assert.equal(shielded.armor2, 200, "Lobbed projectile should bypass front armor2 shield");
  assert.equal(shielded.hp, 40);

  const fb = new FloatingFeedback2D();
  fb.spawnPop({ text: "+25", x: 100, y: 100, duration: 0.5 });
  fb.pushBanner({ title: "Wave 2", duration: 0.5 });
  assert.equal(fb.activeBanner.title, "Wave 2");
  fb.update(0.6);
  assert.equal(fb.pops.length, 0);
  assert.equal(fb.activeBanner, null);

  console.log("PASS [6/8] 2D LaneGrid2D, CardDeckBar, CollectiblePool2D, LayeredArmor & Projectile2DSystem");
}

async function testScatterAndSkyEnv() {
  const r1 = createSeededRng(42);
  const r2 = createSeededRng(42);
  assert.equal(r1(), r2());

  const grassGeo = createGrassClusterGeometry({ blades: 5 });
  assert.equal(grassGeo.getAttribute("position").count, 15);

  const scatter = new InstancedScatter({
    seed: 99,
    sampleTerrain: (x, z) => ({ y: Math.sin(x * 0.05) * 2, nx: 0, ny: Math.abs(x) > 80 ? 0.5 : 0.98, nz: 0 }),
  });
  const placed = scatter.scatterArea("grass", {
    count: 40,
    bounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
    maxSlope: 0.35,
    isClear: (x) => Math.abs(x) > 10,
  });
  assert.ok(placed > 10);
  const group = scatter.buildGroup({
    grass: { geometry: grassGeo, material: new THREE.MeshStandardMaterial() },
  });
  assert.equal(group.children.length, 1);
  assert.equal(group.children[0].isInstancedMesh, true);
  assert.equal(group.children[0].count, placed);

  const scene = new THREE.Scene();
  const sky = createSkyDome("day");
  const sun = new THREE.DirectionalLight();
  const hemi = new THREE.HemisphereLight();
  const winMat = new THREE.MeshStandardMaterial({ emissive: 0xffdd88, emissiveIntensity: 0 });
  const tod = new TimeOfDayController({ scene, skyDome: sky, sunLight: sun, hemiLight: hemi, emissiveMaterials: [winMat] });
  tod.applyPreset("night");
  assert.equal(tod.currentPreset, "night");
  assert.equal(sun.intensity, SKY_PRESETS.night.sunIntensity);
  assert.ok(winMat.emissiveIntensity > 1.0);
  tod.applyPreset("dusk");
  assert.equal(tod.currentPreset, "dusk");

  // SkylineBackdrop, SmashablePropPool & TrafficSplineSystem + GamepadBridge
  const { SkylineBackdrop, SmashablePropPool, TrafficSplineSystem } = await import("../packages/action-3d/index.js");
  const { Input, GamepadBridge } = await import("../packages/core/index.js");
  const skyline = new SkylineBackdrop({ count: 32, innerRadius: 200, outerRadius: 400 });
  skyline.setNightMode(true);
  assert.ok(skyline.material.emissiveIntensity > 1.0);
  skyline.setNightMode(false);
  skyline.dispose();

  let collectedSum = 0;
  const smashPool = new SmashablePropPool(scene, {
    onCollect: (ev) => { collectedSum += ev.value; },
  });
  smashPool.spawnProp({ kind: "crate", x: 0, y: 0, z: 2, studCount: 4 });
  const hitList = smashPool.hitSphere(0, 0.5, 2, 1.5);
  assert.equal(hitList.length, 1);
  assert.equal(smashPool.totalSmashed, 1);
  assert.equal(smashPool.studs.length, 4);
  for (let i = 0; i < 60; i++) smashPool.update(1 / 60, new THREE.Vector3(0, 0, 2));
  assert.ok(collectedSum > 0, "Magnetic studs from smashed crate should be collected");

  let hornCount = 0;
  const traffic = new TrafficSplineSystem(scene, { onHorn: () => { hornCount++; } });
  const taxi = traffic.spawnAgent({ kind: "taxi", route: [[0, 0], [20, 0], [20, 20], [0, 20]], speed: 8, startProgress: 0 });
  traffic.update(0.05, { obstacles: [] });
  traffic.update(0.05, { obstacles: [] });
  assert.ok(taxi.root.position.x > 0.5);
  traffic.update(0.1, { obstacles: [{ x: taxi.root.position.x + 4, y: 0, z: 0 }] });
  assert.equal(taxi.braking, true);
  assert.equal(hornCount, 1);

  const gpInput = new Input(null);
  const gp = new GamepadBridge(gpInput);
  assert.equal(gp.poll(1 / 60, [{ connected: true, axes: [0.8, -0.5, 0.6, 0], buttons: [{ pressed: true }, { pressed: false }, { pressed: true }] }]), true);
  assert.ok(gpInput.stick.x > 0.5 && gpInput.held("Space") && gpInput.held("KeyJ"));
  gp.poll(1 / 60, []);
  assert.equal(gp.connected, false);
  assert.equal(gpInput.held("Space"), false);

  console.log("PASS [7/8] InstancedScatter, ProceduralSkyEnv, SkylineBackdrop, SmashablePropPool, TrafficSplineSystem & GamepadBridge");
}

async function testBundlesAndCliTools() {
  // 1. Verify all published ESM bundles export v0.5.0 symbols cleanly
  const [modAll, mod3d, modCoach, modHud, modQa, mod2d, modVeh] = await Promise.all([
    import("../build/3a.module.js"),
    import("../build/3a.3d.module.js"),
    import("../build/3a.coach.module.js"),
    import("../build/3a.hud.module.js"),
    import("../build/3a.qa.module.js"),
    import("../build/3a.2d.module.js"),
    import("../build/3a.vehicle.module.js"),
  ]);
  for (const k of ["BuffStack", "SkillSlotManager", "StanceFocusController", "FormSwapController", "SummonManager", "GrappleGliderController", "MountController", "ArcadeVehicleController", "AclClipPlayer", "BoneChainPhysics", "CharacterSwitcher", "InstancedScatter", "TimeOfDayController", "SkylineBackdrop", "SmashablePropPool", "TrafficSplineSystem"]) {
    assert.ok(k in mod3d && k in modAll, `Missing ${k} in 3a.3d / 3a.module`);
  }
  assert.ok("GamepadBridge" in modAll, "Missing GamepadBridge in 3a.module");
  for (const k of ["CoachPlanner", "scanTimingWindow", "searchMoveAnswer", "createFsmRuntimeProbe"]) {
    assert.ok(k in modCoach && k in modAll, `Missing ${k} in 3a.coach / 3a.module`);
  }
  for (const k of ["TerrainMinimap", "ArWaypointProjector", "AnalogTachometer", "KeyboardPauseMenu", "ActionHudController"]) {
    assert.ok(k in modHud && k in modAll, `Missing ${k} in 3a.hud / 3a.module`);
  }
  for (const k of ["ReplayHarness", "auditCrossFpsJumpParity", "auditHighSpeedFall", "auditSlopedSurfaceAabbs", "auditCeilingCollision", "auditGlideEnergy", "auditOpenWorldSuite"]) {
    assert.ok(k in modQa && k in modAll, `Missing ${k} in 3a.qa / 3a.module`);
  }
  for (const k of ["Platformer2DController", "SpriteAnim2D", "Camera2DFx", "SynthAudioBus", "LaneGrid2D", "CardDeckBar", "CollectiblePool2D", "applyLayeredDamage", "Projectile2DSystem", "FloatingFeedback2D"]) {
    assert.ok(k in mod2d && k in modAll, `Missing ${k} in 3a.2d / 3a.module`);
  }
  for (const k of ["VehicleWorld", "VehicleRewindBuffer", "OffroadDestructibles", "DESTRUCTIBLE_PROFILES", "WEATHER_PRESETS", "WEATHER_KEYS", "MountController", "ArcadeVehicleController"]) {
    assert.ok(k in modVeh, `Missing ${k} in 3a.vehicle`);
  }

  // 1b. Verify 3a/vehicle Rewind ring buffer, OffroadDestructibles (+ rewind prop restoration), Cockpit camera, Brake rotor heat & Car-vs-Car rigid collision!
  {
    const vScene = new THREE.Scene();
    const vCam = new THREE.PerspectiveCamera(50, 1.6, 0.1, 1000);
    vScene.add(vCam);
    const wps = Array.from({ length: 16 }, (_, i) => {
      const a = (i / 16) * Math.PI * 2;
      return { x: Math.cos(a) * 80, y: 0, z: Math.sin(a) * 80, width: 18, surface: "dirt" };
    });
    const cps = [
      { x: 80, z: 0, dirX: 0, dirZ: 1, width: 24, isStart: true },
      { x: 0, z: 80, dirX: -1, dirZ: 0, width: 24, isStart: false },
      { x: -80, z: 0, dirX: 0, dirZ: -1, width: 24, isStart: false },
      { x: 0, z: -80, dirX: 1, dirZ: 0, width: 24, isStart: false },
    ];
    const terr = new modVeh.TerrainSurface({ name: "Test", laps: 2, roadWidth: 18, waypoints: wps, checkpoints: cps });
    const dir = new modVeh.RaceDirector(terr, { laps: 2, checkpoints: cps });
    dir.state = "racing";

    const carA = new modVeh.VehiclePhysics(terr, { id: "a", massKg: 2100 });
    const carB = new modVeh.VehiclePhysics(terr, { id: "b", massKg: 2200 });
    dir.setupGrid([
      { id: "a", name: "Player", vehicle: carA, isPlayer: true },
      { id: "b", name: "Rival", vehicle: carB, isPlayer: false },
    ]);
    dir.state = "racing";

    const rw = new modVeh.VehicleRewindBuffer({ maxSeconds: 5, hz: 60, maxVehicles: 4 });
    assert.ok(rw.data.byteLength <= 120 * 1024, "Rewind ring buffer should stay ultra-compact");

    const dest = new modVeh.OffroadDestructibles(vScene);
    const fenceMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 1);
    const startX = carA.position.x + Math.sin(carA.yaw) * 14;
    const startZ = carA.position.z + Math.cos(carA.yaw) * 14;
    dest.registerInstancedProp({ kind: "cactus", x: startX, y: carA.position.y, z: startZ, meshes: fenceMesh, instanceIndex: 0 });

    const chase = new modVeh.ChaseCamera(vCam, terr);
    chase.setMode("cockpit");
    assert.equal(chase.mode, "cockpit");
    assert.equal(chase.cockpitRig.root.visible, true);

    for (let f = 0; f < 90; f++) {
      carA.step({ throttle: 1, brake: 0, steer: 0, handbrake: false }, 1 / 60);
      dest.update(1 / 60, [carA], { playerVehicle: carA, director: dir, cameraRig: chase, rewindBuffer: rw });
      dir.update(1 / 60);
      rw.record(1 / 60, [carA, carB], dir);
      chase.update(carA, 1 / 60);
    }
    assert.equal(dest.items[0].broken, true, "Driving through destructible cactus should smash it");
    assert.ok(dir.chainPoints >= 250 || dir.skillScore >= 250, "Smashing cactus should award skill chain points");

    // Hard brake to heat brake rotors
    for (let f = 0; f < 30; f++) {
      carA.step({ throttle: 0, brake: 1, steer: 0, handbrake: false }, 1 / 60);
      rw.record(1 / 60, [carA, carB], dir);
    }
    assert.ok(carA.brakeDiscTemp > 0.15, `Expected hot brake discs under hard braking, got ${carA.brakeDiscTemp}`);

    // Rewind 1.8s back before the cactus was smashed!
    const posBeforeRw = carA.position.clone();
    assert.equal(rw.startRewind(), true);
    for (let f = 0; f < 65; f++) {
      rw.stepRewind(1 / 60, [carA, carB], dir);
    }
    rw.stopRewind();
    assert.ok(carA.position.distanceTo(posBeforeRw) > 8.0, "Rewind must smoothly move vehicle back along its path");
    assert.equal(dest.items[0].broken, false, "Rewinding past smash timestamp must stand cactus back up!");

    // Test rigid-body car-vs-car collision impulse + damage
    carA.position.set(0, 0, 0); carA.velocity.set(0, 0, 18);
    carB.position.set(0.4, 0, 2.2); carB.velocity.set(0, 0, 2);
    const impOut = {};
    const hit = modVeh.VehiclePhysics.resolveCarCollision(carA, carB, impOut);
    assert.equal(hit, true);
    assert.ok(impOut.severity > 0.2 && carB.velocity.z > 8.0 && carA.bodyDamage > 0, "Car-vs-car collision must transfer elastic impulse & body scrape damage");

    chase.dispose();
    dest.dispose();
  }

  // 2. Verify TypeScript declarations exist for all subpaths
  for (const f of ["index.d.ts", "core.d.ts", "coach.d.ts", "hud.d.ts", "qa.d.ts", "action-3d.d.ts", "vehicle-3d.d.ts", "fsm-2d.d.ts"]) {
    assert.ok(existsSync(join(ROOT, "types", f)), `Missing types/${f}`);
  }

  // 2b. Verify 3a/qa physics health checks directly on OpenWorldTraversal + ObbSpatialGrid
  const qaObb = new ObbSpatialGrid({ cellSize: 8 });
  qaObb.registerInstances({
    bMin: [-4, 0, -4],
    bMax: [4, 0.2, 4],
    items: [{ p: [0, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] }],
    category: "road",
    chunkId: "flat_road",
  });
  qaObb.registerInstances({
    bMin: [-2, 0, -2],
    bMax: [2, 0.5, 2],
    items: [{ p: [0, 3.0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] }],
    category: "building",
    chunkId: "roof_ceil",
  });
  const qaTrav = new GrappleGliderController({ jumpSpeed: 10.8 });
  const qaSuite = await auditOpenWorldSuite({
    slopedAabbs: { grid: qaObb },
    jump: {
      reset: () => {
        qaTrav.position.set(0, 0.2, 0);
        qaTrav.velocity.set(0, 0, 0);
        qaTrav.onGround = true;
      },
      triggerJump: () => { qaTrav.velocity.y = 10.8; qaTrav.onGround = false; },
      step: (dt, { jumpHeld }) => qaTrav.step(dt, { jumpHeld }, { sampleGround: () => 0.2 }),
      getY: () => qaTrav.position.y,
      isOnGround: () => qaTrav.onGround,
    },
    fall: {
      reset: (h) => {
        qaTrav.position.set(0, h, 0);
        qaTrav.velocity.set(0, 0, 0);
        qaTrav.onGround = false;
      },
      step: (dt) => qaTrav.step(dt, { jumpHeld: false }, { sampleGround: () => 0.2 }),
      getY: () => qaTrav.position.y,
      getVy: () => qaTrav.velocity.y,
      isOnGround: () => qaTrav.onGround,
      expectedFloorY: 0.2,
    },
    ceiling: {
      reset: () => {
        qaTrav.position.set(0, 0.2, 0);
        qaTrav.velocity.set(0, 10.8, 0);
        qaTrav.onGround = false;
      },
      step: (dt) => qaTrav.step(dt, { jumpHeld: true }, {
        sampleGround: () => 0.2,
        sampleCeiling: (x, y, z, h, r) => qaObb.sampleCeilingHeight(x, y, z, h, r),
      }),
      getY: () => qaTrav.position.y,
      getVy: () => qaTrav.velocity.y,
      ceilingY: 3.0,
      headHeight: qaTrav.headHeight,
    },
  });
  assert.equal(qaSuite.ok, true, `3a/qa open-world physics suite failed: ${JSON.stringify(qaSuite.results)}`);

  // 3. Test startDevServer + buildStaticPages end-to-end in temp dir
  const tmpDir = await mkdtemp(join(tmpdir(), "3a_v050_cli_"));
  try {
    await writeFile(join(tmpDir, "index.html"), "<!doctype html><title>3a-cli-test</title>");
    const srv = startDevServer({ root: tmpDir, port: 0, host: "127.0.0.1", engineRoot: ROOT, silent: true });
    try {
      const rIdx = await fetch(`http://127.0.0.1:${srv.port}/`);
      assert.equal(rIdx.status, 200);
      assert.ok((await rIdx.text()).includes("3a-cli-test"));

      const rHud = await fetch(`http://127.0.0.1:${srv.port}/vendor/3a/build/3a.hud.module.js`, {
        headers: { "Accept-Encoding": "gzip" },
      });
      assert.equal(rHud.status, 200);
      assert.ok((await rHud.text()).includes("TerrainMinimap"));
    } finally {
      srv.stop();
    }

    const built = await buildStaticPages({ root: tmpDir, outDir: "_site", engineRoot: ROOT, includeThree: false, includeBvh: false });
    assert.ok(existsSync(join(built.outDir, ".nojekyll")));
    assert.ok(existsSync(join(built.outDir, "index.html")));
    assert.ok(existsSync(join(built.outDir, "vendor", "3a", "build", "3a.hud.module.js")));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  console.log("PASS [8/8] Published ESM bundles, TypeScript declarations & 3a CLI serve/build-pages");
}

await testArpgPlugins();
await testOpenWorldTraversalAndVehicles();
await testCoachPlanner();
await testHudPrimitives();
await testPlatformerAndAudio2D();
await testLaneGridAndTowerDefense2D();
await testScatterAndSkyEnv();
await testBundlesAndCliTools();
console.log("ALL 3A v0.5.0 TESTS PASSED");
