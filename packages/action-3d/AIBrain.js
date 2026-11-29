// Generic 3D boss / enemy AI controller (AIBrain): perception, phase transitions, skill cooldowns,
// BehaviorTree, CbgRunner, motion-matching locomotion, super-armor, and directional stagger reactions.
// Encounter-specific mechanics (counters, decoys, teleports, dissolves) are injected via Actor.use() plugins.
import * as THREE from "three";
import { DEG, wrapAngle } from "./math.js";
import { blockMove } from "./HitSweep.js";
import { computeDamage } from "./DamagePipeline.js";
import { LocoMatcher } from "./LocoMatcher.js";
import { BehaviorTree, findBtService } from "./BehaviorTree.js";
import { CbgRunner } from "./CbgRunner.js";

// Gait clips named without "loop" (Black Myth: Bwalk_F, Bwalk_Lt, Run_F, MMF_run, Walk, move_b) and the local
// direction their name implies (+z forward, +x left).
const GAIT_RE = /(?:^|_)(?:b?walk|run|rush|jog|sprint|move)(?:_|$)/i;
const GAIT_SKIP_RE = /(start|stop|turn|idle|_to_|enter|exit|atk|attack|hit|die|dead|jump)/i;
function gaitDir(name) {
  if (/(?:_|^)(?:b|bwd|back|backward)(?:_|$|\d)/i.test(name)) return [0, -1];
  if (/(?:_|^)(?:l|lt|left)(?:_|$|\d)/i.test(name)) return [1, 0];
  if (/(?:_|^)(?:r|rt|right)(?:_|$|\d)/i.test(name)) return [-1, 0];
  return [0, 1];
}

/**
 * Automatically classifies `idleClip`, `locoFreeClips`, `locoLockClips` and in-place `gaitClips` from an Animator's
 * clip map across UE5 / Havok animation naming conventions (`Bstd`, `Stand`, `Idle`, `free_run`, `lock_walk`,
 * `Bwalk_F`, `Run_F`, etc.).
 */
export function inferLocomotionClips(animator) {
  const names = animator?.clips ? [...animator.clips.keys()] : [];
  if (!names.length) return { idleClip: null, locoFreeClips: [], locoLockClips: [], gaitClips: [] };

  const asClips = names.filter((n) => !/^AM_/i.test(n));
  const pool = asClips.length ? asClips : names;

  const idleCandidates = pool.filter((n) => /(?:^|_)(bstd|idle|stand)(?:_|$|\d)/i.test(n) && !/(turn|start|stop|dead|die|behit|atk)/i.test(n));
  const idleClip = idleCandidates.find((n) => /bstd_01|idle_01|stand_01/i.test(n)) || idleCandidates[0] || pool[0];

  let locoLockClips = pool.filter((n) =>
    /(?:lock_walk|walk_loop|move_loop|strafe)/i.test(n) && /loop/i.test(n) && !/(start|stop|turn)/i.test(n),
  );
  let locoFreeClips = pool.filter((n) =>
    (/(?:free_run|run_loop|sprint_loop|rush_loop|jog_loop)/i.test(n) || (/free/i.test(n) && /(?:run|walk)/i.test(n)))
    && /loop/i.test(n)
    && !/(start|stop|turn|bwd|left|right)/i.test(n),
  );
  if (!locoFreeClips.length) {
    for (const n of pool) {
      if (/(?:run|walk)_loop_fwd/i.test(n) && !locoFreeClips.includes(n)) locoFreeClips.push(n);
    }
  }
  const gaitClips = pool
    .filter((n) => GAIT_RE.test(n) && !GAIT_SKIP_RE.test(n))
    .map((name) => { const [dx, dz] = gaitDir(name); return { name, dx, dz }; });
  if (!locoFreeClips.length && !locoLockClips.length) {
    locoFreeClips = gaitClips.filter((g) => g.dz > 0).map((g) => g.name);
    locoLockClips = gaitClips.map((g) => g.name);
  }
  return { idleClip, locoFreeClips, locoLockClips: locoLockClips.length ? locoLockClips : locoFreeClips, gaitClips };
}

const _dv = new THREE.Vector4();
const _mv = new THREE.Vector3();
const _to = new THREE.Vector3();
const _localVel = new THREE.Vector3();
const _evBuf = [];
const randRange = (a, b) => a + Math.random() * (b - a);

export class AIBrain {
  constructor(cfg = {}) {
    this.cfg = cfg;
    this.actor = null;
    this.aiEnabled = true;
    this.skill = null;
    this.prevSkill = null;
    this.fsm = "BATTLE_ATTACK";
    this.comboBudget = 0;
    this.watchTime = 0;
    this.watchTick = 0;
    this.watchNext = 1;
    this.cooldowns = new Map();
    this.lastCast = new Map();
    this.battleTime = 0;
    this.aware = false;
    this.phase = null;
    this.moveVel = new THREE.Vector3();
    this._rel = { dist: Infinity, angle: 0, yawTo: 0, dz: 0 };
  }

  attach(actor) {
    this.actor = actor;
    this.skills = actor.d.skills || {};
    this.effects = actor.d.effects || {};
    this.aiData = actor.d.ai || {};
    const inferred = (!this.cfg.idleClip || !this.cfg.locoFreeClips || !this.cfg.locoLockClips)
      ? inferLocomotionClips(actor.ch)
      : null;
    this.idleClip = (this.cfg.idleClip && actor.ch.has(this.cfg.idleClip))
      ? this.cfg.idleClip
      : (actor.d.idleClip && actor.ch.has(actor.d.idleClip))
        ? actor.d.idleClip
        : (inferred?.idleClip || actor.ch.clips.keys().next().value);
    this.locoFree = new LocoMatcher(actor.ch, this.cfg.locoFreeClips || actor.d.locoFreeClips || inferred?.locoFreeClips || []);
    this.locoLock = new LocoMatcher(actor.ch, this.cfg.locoLockClips || actor.d.locoLockClips || inferred?.locoLockClips || []);
    // In-place gait clips (no root motion to match on): played while the actor moves by velocity
    this.gaitLock = (inferred?.gaitClips || []).filter((g) => actor.ch.has(g.name));
    this.gaitFree = this.gaitLock.filter((g) => g.dz > 0);
    this.bt = new BehaviorTree(this, this.aiData.behaviorTree);
    this.cbg = new CbgRunner(this, this.aiData.cbg);
  }

  onFormChanged(actor) {
    this.attach(actor);
  }

  /** Highest-taunt / nearest hostile unit in CombatWorld. */
  get foe() {
    return this.actor.world.getPrimaryTarget(this.actor);
  }

  /** Primary player actor (used by CBG conditions that inspect player state). */
  get opponent() {
    return this.actor.world.player;
  }

  log(entry) {
    this.actor.world.log(entry);
  }

  reset() {
    const a = this.actor;
    this.skill = null;
    this.prevSkill = null;
    this.fsm = "BATTLE_ATTACK";
    this.comboBudget = 0;
    const w = this.aiData.initialWatchTime || [0, 0];
    this.watchTime = randRange(w[0], w[1]);
    this.watchTick = 0;
    this.watchNext = 1;
    this.cooldowns.clear();
    this.lastCast.clear();
    this.battleTime = 0;
    this.aware = false;
    this.phase = null;
    this.moveVel.set(0, 0, 0);
    this.bt.reset();
    this.cbg.reset();
    this.locoFree.reset();
    this.locoLock.reset();
    this.applySpawnBuffs();
    if (this.idleClip) a.ch.play(this.idleClip, { loop: true, fade: 0, rootMotion: false });
    this.updatePhase();
  }

  /** Marker buffs the unit is born with (`ai.spawnBuffs`); behavior-tree and CBG conditions read them. */
  applySpawnBuffs() {
    for (const id of this.aiData.spawnBuffs || []) this.actor.addBuff(id);
  }

  currentSkillId() {
    return this.actor.state === "skill" ? this.skill?.id ?? null : null;
  }

  getMoveScaleTarget() {
    return this.actor.state === "skill" ? this.foe : null;
  }

  getMoveScaleClamp() {
    return this.skill?.data?.moveScaleClamp ?? null;
  }

  relation(out = null) {
    const foe = this.foe;
    const res = out || { dist: Infinity, angle: 0, yawTo: 0, dz: 0 };
    if (!foe) {
      res.dist = Infinity;
      res.angle = 0;
      res.yawTo = this.actor.ch.yaw;
      res.dz = 0;
      return res;
    }
    _to.subVectors(foe.ch.position, this.actor.ch.position);
    res.dist = Math.hypot(_to.x, _to.z);
    res.yawTo = Math.atan2(_to.x, _to.z);
    res.angle = -wrapAngle(res.yawTo - this.actor.ch.yaw) / DEG;
    res.dz = _to.y;
    return res;
  }

  turnTowards(yawTo, degPerSec, dt) {
    this.actor.turnTowardsYaw(yawTo, degPerSec, dt);
  }

  onCooldown(id) { return (this.cooldowns.get(String(id)) ?? 0) > 0; }

  updatePhase() {
    const a = this.actor, hp = a.hpPct;
    let cur = null;
    for (const p of a.d.phases || []) {
      if (p.hpPctAbove != null && hp > p.hpPctAbove) cur = p;
      if (p.hpPctAtMost != null && hp <= p.hpPctAtMost) cur = p;
    }
    if (cur && cur.id !== this.phase) {
      this.phase = cur.id;
      this.log({ ev: "phase", actor: a.id, phase: cur.id });
      a.world.events.emit("boss:phase", { actor: a, phase: cur.id });
    }
  }

  cast(id, section = null, source = "BT") {
    const a = this.actor, s = this.skills[String(id)];
    if (!s || !a.ch.has(s.clip)) {
      this.log({ ev: "castMissing", id, clip: s?.clip });
      return false;
    }
    const meta = a.ch.meta(s.clip);
    const sec = section && meta?.sections?.some((x) => x.name === section) ? section : null;
    this.prevSkill = this.skill ? this.skill.id : this.prevSkill;
    this.skill = { id: String(id), data: s, clip: s.clip, section: sec, source };
    this.cooldowns.set(String(id), s.cooldown ?? 0);
    for (const sid of s.sharedCooldown || []) {
      this.cooldowns.set(String(sid), this.skills[String(sid)]?.cooldown ?? 0);
    }
    this.lastCast.set(String(id), this.battleTime);
    a.state = "skill";
    a.armor.clear();
    a.hitter.reset();
    this.locoFree.reset();
    this.locoLock.reset();
    a.ch.play(s.clip, { fade: 0.15, loop: false, section: sec, onEnd: () => this.onSkillEnd(id) });
    this.log({ ev: "bossSkill", id: String(id), clip: s.clip, section: sec, source, phase: this.phase });
    a.world.events.emit("boss:skill", { actor: a, skill: this.skill });
    return true;
  }

  onSkillEnd(id) {
    const a = this.actor;
    if (a.state !== "skill" || this.skill?.id !== String(id)) return;
    a.state = "idle";
    this.prevSkill = this.skill.id;
    this.skill = null;
    if (this.idleClip) a.ch.play(this.idleClip, { loop: true, fade: 0.3, rootMotion: false });
  }

  becomeAware(why) {
    if (this.aware) return;
    this.aware = true;
    this.battleTime = 0;
    const foe = this.foe;
    // Never snap an outside player into the arena boundary on aggro; only latch limitArea
    // when the player is already inside (areaLatch handles locking seamlessly on entry).
    if (foe?.ctl && this.actor.world.collision?.isInsideArena?.(foe.ch.position, foe.ctl.radius)) {
      foe.ctl.limitArea = true;
    }
    this.log({ ev: "aware", actor: this.actor.id, why });
    this.actor.world.events.emit("boss:aware", { actor: this.actor, why });
  }

  perceive() {
    const P = this.actor.stats.perception;
    if (!P) return;
    const foe = this.foe;
    const col = this.actor.world.collision;
    if (foe && col && (col.playBounds || foe.ctl?.areaLatch) && !col.isInsideArena(foe.ch.position, foe.ctl?.radius ?? 0)) return;
    const rel = this.relation(this._rel);
    if (rel.dist <= P.hear || (rel.dist <= P.sight && Math.abs(rel.angle) <= P.visionAngle)) {
      this.becomeAware("perception");
    }
  }

  serviceTick(dt) {
    this.watchTick += dt;
    if (this.watchTick >= this.watchNext) {
      this.watchTime -= this.watchTick;
      this.watchTick = 0;
      const svc = findBtService(this.bt.tree, "watchTimeTick") || { interval: 1, randomDeviation: 0 };
      this.watchNext = svc.interval + randRange(-svc.randomDeviation, svc.randomDeviation);
    }
  }

  skillTick(dt) {
    const a = this.actor, ch = a.ch, rel = this.relation(this._rel);
    const rot = ch.firstActiveEvent ? ch.firstActiveEvent("rotate") : ch.activeEvents("rotate", _evBuf)[0];
    if (rot) this.turnTowards(rel.yawTo, rot.speed ?? 0, dt);
    const jumps = ch.activeEvents("jumpSectionIfBuff", _evBuf);
    for (let i = 0; i < jumps.length; i++) {
      const e = jumps[i];
      if (a.hasBuff(e.buffId) && ch.cur.sections?.[ch.cur.secIdx]?.name !== e.section) {
        ch.jumpToSection(e.section);
        this.log({ ev: "jumpSection", section: e.section, buff: e.buffId });
        break;
      }
    }
  }

  update(dt, active) {
    const a = this.actor, ch = a.ch;
    for (const [k, v] of this.cooldowns) this.cooldowns.set(k, v - dt);

    // Immobilized state freezes montage playback, locomotion, and BT while allowing CBG polling.
    if (a.hasState("immobilized")) {
      this.moveVel.set(0, 0, 0);
      if (active && a.alive && this.aware && this.aiEnabled && this.foe?.alive) this.cbg.tick(dt);
      ch.update(0, _dv);
      a.ctl?.move(ch.position, _mv.set(0, 0, 0), dt);
      for (const m of a.mods) m.update?.(dt, active);
      return;
    }

    if (active && a.alive && this.aware) this.battleTime += dt;
    this.moveVel.set(0, 0, 0);

    if (active && a.alive && this.foe?.alive) {
      this.updatePhase();
      if (!this.aware) this.perceive();
      if (a.state === "skill") this.skillTick(dt);
      if (this.aiEnabled && this.aware) {
        this.serviceTick(dt);
        this.cbg.tick(dt);
        if (a.state !== "hit" && a.state !== "dead" && !this.skill?.reaction && this.skill?.source !== "intro") this.bt.tick(dt);
      } else if (a.state === "move") {
        this.idle();
      }
    } else if (a.alive && a.state !== "skill" && a.state !== "hit") {
      if (this.idleClip && ch.clipName !== this.idleClip) {
        ch.play(this.idleClip, { loop: true, fade: 0.3, rootMotion: false });
      }
    }

    ch.update(dt, _dv);
    _mv.set(_dv.x, 0, _dv.z);
    ch.setYaw(ch.yaw + _dv.w);
    _mv.addScaledVector(this.moveVel, dt);

    if (a.alive && !a.passThrough()) {
      const actors = a.world.actors;
      for (let i = 0; i < actors.length; i++) {
        const other = actors[i];
        if (!a.world.isHostile(a, other) || other.isDecoy || other.passThrough()) continue;
        blockMove(ch.position, _mv, other.ch.position, a.capsule.radius + other.capsule.radius);
      }
    }
    a.ctl?.move(ch.position, _mv, dt);

    if (a.state === "skill") {
      const effs = ch.crossed("effect", _evBuf);
      for (let i = 0; i < effs.length; i++) this.triggerEffect(effs[i].effectId);
      const adds = ch.crossed("buff", _evBuf);
      for (let i = 0; i < adds.length; i++) if (adds[i].persist) a.addBuff(adds[i].buffId ?? adds[i].buff);
      const removes = ch.crossed("removeBuff", _evBuf);
      for (let i = 0; i < removes.length; i++) a.removeBuff(removes[i].buffId ?? removes[i].buff);
    }
    for (let i = 0; i < a.mods.length; i++) a.mods[i].update?.(dt, active);
  }

  locomote(dir, speed, facing, dt) {
    const a = this.actor, rel = this.relation(this._rel);
    if (facing === "target") this.turnTowards(rel.yawTo, a.stats.turnSpeed, dt);
    else if (speed > 0) this.turnTowards(Math.atan2(dir.x, dir.z), a.stats.turnSpeed, dt);
    this.moveVel.copy(dir).setY(0).normalize().multiplyScalar(speed);
    _localVel.copy(this.moveVel).applyAxisAngle(THREE.Object3D.DEFAULT_UP, -a.ch.yaw);
    const lock = facing === "target";
    const m = lock ? this.locoLock : this.locoFree;
    if (speed <= 0.05 || (!m.update(dt, _localVel.x, _localVel.z) && !this.playGait(lock ? this.gaitLock : this.gaitFree, _localVel))) {
      this.idle();
      a.state = "idle";
      return;
    }
    a.state = "move";
  }

  /** Plays the in-place gait clip whose name direction best matches `local` velocity; false without gait clips. */
  playGait(list, local) {
    if (!list.length) return false;
    let best = list[0], bestDot = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      const d = g.dx * local.x + g.dz * local.z;
      if (d > bestDot) { bestDot = d; best = g; }
    }
    const ch = this.actor.ch;
    if (ch.clipName !== best.name) ch.play(best.name, { loop: true, fade: 0.25, rootMotion: false });
    return true;
  }

  idle() {
    const a = this.actor;
    this.moveVel.set(0, 0, 0);
    // A behavior-tree abort can end the task that cast a skill while its montage still plays; the montage's
    // onEnd returns the actor to idle, replacing it here would leave the actor stuck in "skill".
    if (a.state === "skill") return;
    if (this.idleClip && a.ch.clipName !== this.idleClip) {
      a.ch.play(this.idleClip, { loop: true, fade: 0.35, rootMotion: false });
      this.locoFree.reset();
      this.locoLock.reset();
    }
    if (a.state === "move") a.state = "idle";
  }

  runSpeed(kind) {
    const ms = this.actor.stats.moveSpeed;
    if (kind === "RUN") return ms.fast * (this.actor.stats.aiRunSpeedRate ?? 1);
    return ms[kind?.toLowerCase?.()] ?? ms.normal;
  }

  triggerEffect(id) {
    const a = this.actor;
    a.world.audio?.effect(id);
    const e = this.effects[String(id)];
    for (const m of a.mods) {
      if (m.onTriggerEffect?.(id, e) === true) return;
    }
    if (!e) return;
    switch (e.type) {
      case "AddBuff":
        a.addBuff(e.int[0], e.float?.[0] != null ? e.float[0] / 1000 : undefined);
        break;
      case "RelieveImmobilized": {
        const im = a.getState("immobilized");
        if (im) im.relieve("boss");
        break;
      }
      case "ForceLockTarget": {
        const target = this.foe;
        if (target) {
          _to.subVectors(target.ch.position, a.ch.position);
          a.ch.setYaw(Math.atan2(_to.x, _to.z));
        }
        break;
      }
    case "SwitchBullet":
        a.world.projectiles?.switchBullets(e.int[3], e.int[0]);
        break;
      default:
        this.log({ ev: "effect", id: String(id), type: e.type });
    }
  }

  resolveHits() {
    const a = this.actor, world = a.world;
    if (!a.alive || a.state !== "skill" || a.hasState("immobilized")) return;
    const actors = world.actors;
    for (let i = 0; i < actors.length; i++) {
      const target = actors[i];
      if (!world.isHostile(a, target)) continue;
      const hits = a.hitter.test(target.hurtCapsule(), target.id);
      for (let hi = 0; hi < hits.length; hi++) {
        const h = hits[hi];
        const ids = h.event.effectIds || h.event.effects || [h.event.id];
        for (let ei = 0; ei < ids.length; ei++) {
          const id = ids[ei];
          const e = this.effects[String(id)];
          if (!e) continue;
          if (e.type === "damage") {
            const dealt = target.receiveHit(a, e, h.point, { effectId: id });
            if ((typeof dealt === "number" ? dealt : dealt?.damage) > 0) {
              world.vfx?.hit(a.hitVfxKind, h.point);
              world.audio?.hit(a, target, h);
            }
          } else if (e.type === "TimeScale") {
            this.log({ ev: "targetSlowTime", target: target.id });
          } else if (e.type === "AddBuff") {
            this.log({ ev: "targetBuff", target: target.id, buff: e.int?.[0] });
          }
        }
      }
    }
  }

  receiveHit(attacker, e, point, info = {}) {
    const a = this.actor, world = a.world;
    this.becomeAware("hit");
    if (this.aiData.hitResetsWatchTime) this.watchTime = 0;
    const stiff = (e.hitWeight ?? 0) - (a.stats.tenacity ?? 0);

    const ctx = { attacker, effect: e, point, info, stiff, dmgDefAdd: 0, handled: false, result: null };
    for (const m of a.mods) {
      m.beforeReceiveHit?.(ctx);
      if (ctx.handled) return ctx.result;
    }

    const im = a.getState("immobilized");
    const dmgDefAdd = ctx.dmgDefAdd + (im?.dmgDefAdd ?? 0);
    const victim = dmgDefAdd
      ? { stats: { ...a.stats, dmgDef: (a.stats.dmgDef ?? 0) + dmgDefAdd }, maxHp: a.maxHp, isPlayer: false }
      : a;
    const res = computeDamage(world.damageModel, attacker.stats, victim, e);
    a.hp = Math.max(0, a.hp - res.damage);
    world.events.emit("combat:damage", {
      attacker,
      victim: a,
      damage: res.damage,
      crit: res.crit,
      point: point || a.lockPoint(),
      kind: res.crit ? "crit" : "",
      info,
    });
    this.log({
      ev: "bossHit",
      actor: a.id,
      dmg: res.damage,
      crit: res.crit,
      hp: a.hp,
      effect: info.effectId,
      clip: attacker.ch?.clipName,
      immobilized: !!im,
    });
    const out = { damage: res.damage, crit: res.crit };
    if (a.hp <= 0) { this.die(stiff, attacker); return out; }

    if (im) {
      if (im.onHit(res.damage, stiff, attacker) === "break") this.breakImmobilized(stiff, attacker, im);
      return out;
    }

    const w = a.superArmorWindow();
    if (w) {
      if (!a.armor.has(w.i)) a.armor.set(w.i, a.superArmorValue(w.e));
      const left = a.armor.get(w.i);
      if (left > 0) {
        const now = left - (e.armorBreak ?? 0);
        a.armor.set(w.i, now);
        if (now > 0 || !(e.armorBreak > 0)) return out;
        this.log({ ev: "superArmorBroken", level: w.e.level });
        return out;
      }
    }
    this.react(stiff, attacker, a.stiffConfig());
    return out;
  }

  sectorClip(levelCfg, attacker) {
    const a = this.actor;
    const v = _to.subVectors(attacker.ch.position, a.ch.position);
    const rel = wrapAngle(Math.atan2(v.x, v.z) - a.ch.yaw);
    const c = levelCfg.clips || levelCfg;
    if (typeof c === "string") return c;
    let key = "F";
    if (levelCfg.sectors === "FourDir") {
      const ang = Math.abs(rel);
      key = ang <= Math.PI / 4 ? "F" : ang >= (3 * Math.PI) / 4 ? "B" : rel > 0 ? "L" : "R";
    } else if (levelCfg.sectors === "ForwardAndBackward") {
      key = Math.abs(rel) <= Math.PI / 2 ? "F" : "B";
    }
    if (levelCfg.rotateToAttacker) a.ch.setYaw(Math.atan2(v.x, v.z));
    return c[key] || c.F || Object.values(c)[0];
  }

  react(stiff, attacker, config = this.actor.stiffConfig()) {
    const a = this.actor;
    for (let i = 0; i < a.mods.length; i++) {
      if (a.mods[i].onStaggerReact?.(stiff, attacker, config) === true) return;
    }
    const lv = a.d.poise?.hitReactions?.[config]?.levels?.[String(stiff)];
    if (!lv) return;
    const clip = this.sectorClip(lv, attacker);
    if (!clip || !a.ch.has(clip)) return;
    if (this.bt.task) this.bt.abortTask();
    a.state = "hit";
    this.skill = null;
    a.armor.clear();
    a.hitter.reset();
    this.log({ ev: "bossReact", actor: a.id, clip, stiff, config });
    this.skill = { id: "react", data: {}, clip, reaction: true, stiff };
    a.state = "skill";
    a.ch.play(clip, { fade: 0.08, loop: false, onEnd: () => this.onSkillEnd("react") });
  }

  breakImmobilized(stiff, attacker, im) {
    const a = this.actor;
    im.relieve("break");
    if (im.noBreakAnim) return;
    const config = a.stiffConfig();
    const lv = a.d.poise?.hitReactions?.[config]?.levels || {};
    const s = lv[String(stiff)] ? stiff : Math.min(...Object.keys(lv).map(Number));
    if (Number.isFinite(s)) this.react(s, attacker, config);
  }

  die(stiff, attacker) {
    const a = this.actor;
    for (let i = 0; i < a.mods.length; i++) {
      if (a.mods[i].beforeDie?.(stiff, attacker) === true) return;
    }
    if (this.bt.task) { this.bt.task.abort(); this.bt.reset(); }
    a.getState("immobilized")?.relieve?.("dead");
    const levels = a.d.poise?.death?.levels;
    const keys = levels ? Object.keys(levels) : [];
    if (keys.length) {
      const lv = levels[String(stiff)] || levels[String(Math.min(...keys.map(Number)))];
      const clip = this.sectorClip(lv, attacker || this.opponent);
      if (clip && a.ch.has(clip)) {
        a.ch.play(clip, { fade: 0.15, loop: false, rootMotion: true });
        this.log({ ev: "bossDeath", actor: a.id, clip });
      }
    }
    a.state = "dead";
    this.skill = null;
    if (this.cfg.deathToast) {
      a.world.events.emit("toast", { text: this.cfg.deathToast, duration: 2.5 });
    }
    a.world.events.emit("actor:dead", { actor: a, attacker, stiff });
  }

  onKilledTarget() {
    this.cbg.onKilledTarget();
  }

  forceSkill(id) {
    return this.cast(id, null, "debug");
  }
}
