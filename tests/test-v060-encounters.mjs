// Verification suite for 3a.js v0.6.0 multi-encounter, Boss Rush & mechanics plugin abstractions.
import assert from "node:assert/strict";
import * as THREE from "three";

import { EventBus, Input, GamepadBridge } from "../packages/core/index.js";
import {
  CoachEngine,
  buildClipRealTimeMap,
  clipSpanToRealSeconds,
  extractMontageThreats,
  createMontageCoachScript,
} from "../packages/coach/index.js";
import { EncounterRosterOverlay } from "../packages/hud/index.js";
import {
  CollisionWorld,
  CapsuleController,
  CombatWorld,
  Actor,
  AIBrain,
  BehaviorTree,
  inferLocomotionClips,
  ProceduralArenaBuilder,
  EncounterProgressStore,
  disposeObject3D,
  HitCountArmorPlugin,
  DirectionalBlockPlugin,
  StealthStepPlugin,
  PhaseTransitionPlugin,
  PartnerEnragePlugin,
} from "../packages/action-3d/index.js";

function makeMockAnim(id, pos = [0, 0, 0], extraClips = {}) {
  const root = new THREE.Group();
  root.position.set(pos[0], pos[1], pos[2]);
  const baseClips = new Map([
    ["AS_Boss_Bstd_01", { duration: 2.0, events: [] }],
    ["AS_Boss_free_run_loop_fwd", { duration: 0.8, events: [], speed: 6.0, moveDir: [0, 1] }],
    ["AS_Boss_lock_walk_loop_fwd", { duration: 1.0, events: [], speed: 2.2, moveDir: [0, 1] }],
    ...Object.entries(extraClips),
  ]);
  return {
    root,
    model: root,
    position: root.position,
    yaw: 0,
    modelYaw: 0,
    capsule: { radius: 0.5, halfHeight: 1.0 },
    clips: baseClips,
    cur: { name: "AS_Boss_Bstd_01", meta: baseClips.get("AS_Boss_Bstd_01"), time: 0, action: { time: 0 } },
    meta(name) { return this.clips.get(name) || null; },
    setYaw(y) { this.yaw = y; root.rotation.y = y; },
    forward(out = new THREE.Vector3()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); },
    has(name) { return this.clips.has(name); },
    play(name, opts = {}) {
      const meta = this.clips.get(name) || { duration: 1.0, events: [] };
      const t0 = opts.start ?? 0;
      this.cur = { name, meta, time: t0, action: { time: t0 }, onEnd: opts.onEnd };
      return true;
    },
    inEvent() { return false; },
    activeEvents(_t, out = []) { out.length = 0; return out; },
    firstActiveEvent() { return null; },
    boneWorldPos(_n, out = new THREE.Vector3()) { return out.copy(this.position); },
    clipTime() { return this.cur?.time ?? 0; },
    update(dt, out = new THREE.Vector4()) {
      if (this.cur) {
        this.cur.time += dt;
        if (this.cur.action) this.cur.action.time = this.cur.time;
      }
      return out.set(0, 0, 0, 0);
    },
  };
}

function makeTestWorld(arena) {
  const events = new EventBus();
  const engine = {
    events,
    timeScale: { channel: () => 1, reset() {}, playEffect() {} },
    input: new Input(null, { pointerLock: false }),
    assets: {},
    debug: { record() {} },
  };
  const stage = { scene: new THREE.Scene() };
  const col = new CollisionWorld(arena.collisionGeometry, arena.arenaJson);
  const world = new CombatWorld({ engine, stage, camera: null, collision: col, arenaJson: arena.arenaJson });
  world.damageModel = { params: { minPreMultiplier: 0.1, playerDesiredHp: 400, defA: 1, defB: 500, defC: 1, critBase: 1.5, noiseMin: 1, noiseMax: 1 } };
  return world;
}

async function testProceduralArenasAndInferLoco() {
  for (const biome of ["forest", "desert", "snow", "cave", "lava", "peaks"]) {
    const built = ProceduralArenaBuilder.build({ biome, radius: 30, seed: 42 });
    const col = new CollisionWorld(built.collisionGeometry, built.arenaJson);
    const hit = col.groundAt(0, 0, 10, 20);
    assert.ok(hit && Math.abs(hit.point.y) < 0.05, `Biome ${biome} ground raycast failed`);
    assert.equal(col.isInsideArena(new THREE.Vector3(0, 0, 0), 0.5), true);
    assert.equal(col.isInsideArena(new THREE.Vector3(99, 0, 0), 0.5), false);
    disposeObject3D(built.arenaGltf.scene);
    built.collisionGeometry.dispose();
  }

  const anim = makeMockAnim("probe");
  const inferred = inferLocomotionClips(anim);
  assert.equal(inferred.idleClip, "AS_Boss_Bstd_01");
  assert.deepEqual(inferred.locoFreeClips, ["AS_Boss_free_run_loop_fwd"]);
  assert.deepEqual(inferred.locoLockClips, ["AS_Boss_lock_walk_loop_fwd"]);
  console.log("PASS [1/5] ProceduralArenaBuilder (6 biomes + BVH collision) & inferLocomotionClips");
}

async function testMultiBossAndPartnerEnrage() {
  const arena = ProceduralArenaBuilder.build({ biome: "desert", radius: 32 });
  const world = makeTestWorld(arena);

  const pActor = new Actor(world, {
    id: "player", team: "player", isPlayer: true,
    animator: makeMockAnim("player", [0, 0, 8]),
    controller: new CapsuleController(world.collision, { radius: 0.4, halfHeight: 0.9 }),
    data: { stats: { hpMax: 800, attack: 100, defense: 100 } },
  });
  const wardenA = new Actor(world, {
    id: "warden-alpha", team: "enemy",
    animator: makeMockAnim("warden-alpha", [-2, 0, -6]),
    controller: new CapsuleController(world.collision, { radius: 0.4, halfHeight: 0.9 }),
    data: { stats: { hp: 300, attack: 50, defense: 50 } },
  });
  const wardenB = new Actor(world, {
    id: "warden-beta", team: "enemy",
    animator: makeMockAnim("warden-beta", [2, 0, -6], { AM_Enrage_Roar: { duration: 1.5, events: [] } }),
    controller: new CapsuleController(world.collision, { radius: 0.8, halfHeight: 1.8 }),
    data: {
      stats: { hp: 1200, attack: 80, defense: 100 },
      skills: { "9001": { clip: "AM_Enrage_Roar", cooldown: 0 } },
    },
  });
  wardenA.setBrain(new AIBrain());
  wardenB.setBrain(new AIBrain());
  wardenB.use(new PartnerEnragePlugin({
    partnerId: "warden-alpha",
    attackMultiplier: 1.35,
    healRatio: 0.25,
    enrageSkillId: "9001",
    toast: "Warden Beta Enraged!",
  }));

  world.addActor(pActor, { role: "player" });
  world.addActor(wardenA, { role: "boss" });
  world.addActor(wardenB, { role: "boss" });
  assert.equal(world.bosses.length, 2);

  wardenB.hp = 600;
  wardenA.applyDamageDirect(999, pActor);
  assert.equal(wardenA.alive, false);
  assert.equal(wardenB.stats.attack, 108);
  assert.equal(wardenB.hp, 900);
  assert.equal(wardenB.ch.cur.name, "AM_Enrage_Roar");

  world.clearNonPlayerActors();
  assert.equal(world.bosses.length, 0);
  assert.equal(world.actors.length, 1);
  console.log("PASS [2/5] Multi-boss CombatWorld + PartnerEnragePlugin dual-boss synergy");
}

async function testBossMechanicsPlugins() {
  const arena = ProceduralArenaBuilder.build({ biome: "forest", radius: 28 });
  const world = makeTestWorld(arena);

  const pActor = new Actor(world, {
    id: "player", team: "player", isPlayer: true,
    animator: makeMockAnim("player", [0, 0, 3], { AM_Player_Bounce: { duration: 0.8, events: [] } }),
    controller: new CapsuleController(world.collision, { radius: 0.4, halfHeight: 0.9 }),
    data: { stats: { hpMax: 800, attack: 60, defense: 80 } },
  });
  const boss = new Actor(world, {
    id: "sentinel", team: "enemy",
    animator: makeMockAnim("sentinel", [0, 0, 0], {
      AM_Armor_Counter: { duration: 1.2, events: [] },
      AM_Phase2_Trans: { duration: 1.6, events: [] },
    }),
    controller: new CapsuleController(world.collision, { radius: 0.5, halfHeight: 1.0 }),
    data: {
      stats: { hp: 500, attack: 70, defense: 80, tenacity: 0 },
      skills: {
        "501": { clip: "AM_Armor_Counter", cooldown: 0 },
        "599": { clip: "AM_Phase2_Trans", cooldown: 0 },
      },
      poise: { hitReactions: { normal: { levels: { "2": { default: "AS_Boss_Bstd_01" } } } } },
    },
  });
  boss.setBrain(new AIBrain());

  boss.use(new HitCountArmorPlugin({ minHits: 2, maxHits: 2, skillIds: ["501"], cooldownSec: 5, rng: () => 0 }));
  boss.use(new DirectionalBlockPlugin({
    blockBuffIds: ["BLOCK_STANCE"],
    halfAngleDeg: 120,
    reboundClip: "AM_Player_Bounce",
    counterMap: { BLOCK_STANCE: "COUNTER_READY" },
  }));
  boss.use(new StealthStepPlugin({
    vanishBuffId: "VANISH",
    teleportEffects: { "9001": { mode: "cameraFront", dist: 4.5 } },
  }));
  const p2 = new PhaseTransitionPlugin({
    triggerOnFatal: true,
    healRatio: 1.0,
    transitionSkillId: "599",
    toast: "Sentinel Phase 2",
  });
  boss.use(p2);

  world.addActor(pActor, { role: "player" });
  world.addActor(boss, { role: "boss" });
  boss.ch.setYaw(0);

  boss.addBuff("BLOCK_STANCE", 4);
  const blockRes = boss.receiveHit(pActor, { damageMult: 1, hitWeight: 1 }, new THREE.Vector3(), { light: true });
  assert.equal(blockRes.blocked, true);
  assert.equal(boss.hasBuff("COUNTER_READY"), true);
  assert.equal(pActor.ch.cur.name, "AM_Player_Bounce");
  boss.removeBuff("BLOCK_STANCE");

  boss.addBuff("VANISH", 3);
  boss.update(1 / 60, true);
  assert.equal(boss.windWalk, true);
  boss.brain.triggerEffect("9001");
  boss.removeBuff("VANISH");
  boss.update(1 / 60, true);
  assert.equal(boss.windWalk, false);

  boss.brain.react(2, pActor);
  assert.notEqual(boss.brain.skill?.id, "501");
  boss.brain.react(2, pActor);
  assert.equal(boss.brain.skill?.id, "501");

  boss.applyDamageDirect(9999, pActor);
  assert.equal(p2.triggered, true);
  assert.equal(boss.alive, true);
  assert.equal(boss.hp, 500);
  assert.equal(boss.brain.skill?.id, "599");
  console.log("PASS [3/5] HitCountArmor + DirectionalBlock + StealthStep + PhaseTransition (2-bar boss)");
}

async function testMontageCoachAndRoster() {
  const slowMeta = {
    duration: 2.0,
    events: [
      { type: "playRate", start: 0.0, end: 1.0, rate: 0.5 },
      { type: "playRate", start: 1.0, end: 2.0, rate: 2.0 },
      { type: "sweep", start: 1.4, end: 1.6 },
    ],
  };
  const map = buildClipRealTimeMap(slowMeta);
  const dtReal = clipSpanToRealSeconds(map, 0, 1.4);
  assert.ok(Math.abs(dtReal - 2.2) < 0.03, `Expected ~2.2s real time to impact, got ${dtReal}`);
  const threats = extractMontageThreats(slowMeta);
  assert.equal(threats.length, 1);

  const arena = ProceduralArenaBuilder.build({ biome: "snow", radius: 24 });
  const world = makeTestWorld(arena);
  const pActor = new Actor(world, {
    id: "player", team: "player", isPlayer: true,
    animator: makeMockAnim("player", [0, 0, 2]),
    controller: new CapsuleController(world.collision, { radius: 0.4, halfHeight: 0.9 }),
    data: { stats: { hpMax: 800, attack: 80, defense: 80 } },
  });
  const bActor = new Actor(world, {
    id: "colossus", team: "enemy",
    animator: makeMockAnim("colossus", [0, 0, 0], { AM_Delayed_Slash: { duration: 1.2, events: [{ type: "sweep", start: 0.85, end: 1.0 }] } }),
    controller: new CapsuleController(world.collision, { radius: 0.5, halfHeight: 1.0 }),
    data: {
      name: "Iron Colossus",
      stats: { hp: 800, attack: 60, defense: 60 },
      skills: { "701": { clip: "AM_Delayed_Slash", cooldown: 0 } },
    },
  });
  bActor.setBrain(new AIBrain());
  world.addActor(pActor, { role: "player" });
  world.addActor(bActor, { role: "boss" });

  const coach = new CoachEngine({ isPlaying: () => true });
  coach.setEnabled(true);
  coach.loadEncounter({
    id: "colossus",
    name: "Iron Colossus",
    script: createMontageCoachScript(world, {
      moveCatalog: { "701": { name: "Delayed Overhead Cleave", intro: "Wait out the slow raise, then dodge on descent" } },
    }),
  });
  bActor.brain.becomeAware("test");
  bActor.brain.cast("701", null, "test");
  coach.update(0.1, 0.1);
  assert.equal(coach.prompt?.title, "Delayed Overhead Cleave");
  coach.timeScale(0.16);
  assert.ok(coach.timeScale(1 / 60) < 0.5, "Link-Time slow-motion should engage during windup");

  const store = new EncounterProgressStore("test_campaign_progress");
  store.recordVictory("boss-alpha", 42.5);
  assert.equal(store.isCleared("boss-alpha"), true);
  assert.equal(store.summary(81).cleared, 1);

  const roster = new EncounterRosterOverlay({
    container: null,
    progress: store,
    chapters: [{ id: "ch1", label: "Chapter 1" }, { id: "ch2", label: "Chapter 2" }],
    encounters: [
      { id: "boss-alpha", chapter: "ch1", name: "Alpha Guardian", ready: true },
      { id: "boss-beta", chapter: "ch1", name: "Beta Sentinel", ready: true },
      { id: "boss-gamma", chapter: "ch2", name: "Gamma Warden", ready: false },
    ],
  });
  roster.activeChapter = "ch1";
  assert.equal(roster.filteredEncounters().length, 2);
  roster.filterStatus = "cleared";
  assert.equal(roster.filteredEncounters().length, 1);
  assert.equal(roster.filteredEncounters()[0].id, "boss-alpha");

  const inp = new Input(null, { pointerLock: false });
  const gp = new GamepadBridge(inp);
  assert.equal(gp.poll(1 / 60, null), false);

  console.log("PASS [4/5] MontageCoachBuilder variable-playRate timing + EncounterProgressStore + EncounterRosterOverlay");
}

async function testDataDrivenBossAi() {
  const arena = ProceduralArenaBuilder.build({ biome: "forest", radius: 28 });
  const world = makeTestWorld(arena);
  const pActor = new Actor(world, {
    id: "player", team: "player", isPlayer: true,
    animator: makeMockAnim("player", [0, 0, 4]),
    controller: new CapsuleController(world.collision, { radius: 0.4, halfHeight: 0.9 }),
    data: { stats: { hpMax: 800, attack: 60, defense: 80 } },
  });
  const boss = new Actor(world, {
    id: "keeper", team: "enemy",
    animator: makeMockAnim("keeper", [0, 0, 0]),
    controller: new CapsuleController(world.collision, { radius: 0.5, halfHeight: 1.0 }),
    data: {
      stats: { hp: 400, attack: 50, defense: 50 },
      buffs: { STACK: { duration: null, maxLayer: 3 }, BORN: { duration: null } },
      // a unit whose death config lists no montage: dying must not throw
      poise: { death: { levels: {} } },
      ai: { spawnBuffs: ["BORN"] },
    },
  });
  boss.setBrain(new AIBrain());
  world.addActor(pActor, { role: "player" });
  world.addActor(boss, { role: "boss" });
  boss.reset(new THREE.Vector3(0, 0, 0), 0);
  assert.equal(boss.hasBuff("BORN"), true, "spawnBuffs are granted on reset");

  const bt = boss.brain.bt;
  for (let i = 0; i < 5; i++) boss.addBuff("STACK");
  assert.equal(boss.buffLayer("STACK"), 3, "layers cap at maxLayer");
  assert.equal(bt.decoratorPass({ type: "buffLayer", buff: "STACK", value: 2, above: true }), true);
  assert.equal(bt.decoratorPass({ type: "buffLayer", buff: "STACK", value: 3, above: false }), false);
  boss.removeBuff("STACK");
  assert.equal(boss.buffLayer("STACK"), 0);

  const once = { id: "transform", type: "buff", add: ["MARK"], once: true };
  assert.equal(bt.exec(once, []), "success");
  boss.removeBuff("MARK");
  assert.equal(bt.exec(once, []), "failure", "a once node does not run twice in a fight");
  assert.equal(boss.hasBuff("MARK"), false);
  bt.reset();
  assert.equal(bt.exec(once, []), "success", "reset re-arms once nodes");

  const forced = {
    id: "optional", type: "sequence", forceSuccess: true,
    children: [{ id: "gated", type: "buff", add: ["NEVER"], decorators: [{ type: "hasBuff", buff: "ABSENT" }] }],
  };
  assert.equal(bt.exec(forced, []), "success");
  assert.equal(boss.hasBuff("NEVER"), false);
  const skipped = { id: "optionalStep", type: "buff", add: ["NEVER"], forceSuccess: true, decorators: [{ type: "hasBuff", buff: "ABSENT" }] };
  assert.equal(bt.exec(skipped, []), "success", "a forceSuccess node its decorator skips still succeeds");
  assert.equal(boss.hasBuff("NEVER"), false);

  // UE's BTDecorator_Cooldown: the node may run again `seconds` after it last finished
  const cd = new BehaviorTree(boss.brain, { id: "taunt", type: "wait", seconds: 1, decorators: [{ type: "cooldown", seconds: 2 }] });
  cd.tick(0.1);
  assert.ok(cd.task, "a cooldown node runs the first time");
  cd.tick(1.0);
  assert.equal(cd.task, null, "the wait finished");
  cd.tick(1.0);
  assert.equal(cd.task, null, "the cooldown counts from when the node finished, not from when it started");
  cd.tick(1.1);
  assert.ok(cd.task, "the node runs again once the cooldown elapsed");

  boss.applyDamageDirect(9999, pActor);
  assert.equal(boss.alive, false);
  console.log("PASS [5/5] Data-driven boss AI (spawn buffs, buff layers, once / forceSuccess / cooldown nodes, montage-less death)");
}

await testProceduralArenasAndInferLoco();
await testMultiBossAndPartnerEnrage();
await testBossMechanicsPlugins();
await testMontageCoachAndRoster();
await testDataDrivenBossAi();
console.log("ALL 3A v0.6.0 MULTI-ENCOUNTER & BOSS MECHANICS TESTS PASSED");
