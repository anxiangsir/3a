// Reusable, data-driven 3D boss combat mechanics plugins for `Actor.use(plugin)`:
// - HitCountArmorPlugin: UE5 `GSArmorSettingInBP` reactive anti-stunlock counter after N stagger hits
// - DirectionalBlockPlugin: Front-sector weapon parry / iron-body stance with light-hit rebound & counter charge
// - StealthStepPlugin: Untargetable vanish / mist-walk / burrow with lock-on break & EQS reposition
// - PhaseTransitionPlugin: Multi-phase / second-health-bar transition (`beforeDie` or HP-ratio trigger)
// - PartnerEnragePlugin: Dual/trio boss synergy (buffs/heals/casts when a partner boss falls)
// - createBuffStateMechanics: Stealth / block plugins derived from the boss data's buff `simpleStates`
import * as THREE from "three";
import { wrapAngle } from "./math.js";
import { pickCameraFrontPoint, pickStrafePoint, sampleDonutPoints } from "./EqsSampler.js";

const _to = new THREE.Vector3();
const _fwd = new THREE.Vector3();

/**
 * UE5 `GSArmorSettingInBP` reactive hyper-armor counter:
 * Counts incoming stagger reactions within `windowSec` and, once `count >= threshold` (`random(minHits, maxHits)`),
 * cancels the stagger reaction and casts one of `skillIds`.
 */
export class HitCountArmorPlugin {
  constructor({
    minHits = 2,
    maxHits = 5,
    windowSec = 9.0,
    skillIds = [],
    chance = 1.0,
    cooldownSec = 4.0,
    rng = Math.random,
  } = {}) {
    this.minHits = Math.max(1, minHits | 0);
    this.maxHits = Math.max(this.minHits, maxHits | 0);
    this.windowSec = windowSec;
    this.skillIds = skillIds.map(String);
    this.chance = chance;
    this.cooldownSec = cooldownSec;
    this.rng = rng;

    this.actor = null;
    this.hits = 0;
    this.threshold = this._rollThreshold();
    this.timer = 0;
    this.cooldown = 0;
  }

  _rollThreshold() {
    return this.minHits + Math.floor(this.rng() * (this.maxHits - this.minHits + 1));
  }

  attach(actor) {
    this.actor = actor;
  }

  reset() {
    this.hits = 0;
    this.timer = 0;
    this.cooldown = 0;
    this.threshold = this._rollThreshold();
  }

  update(dt) {
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.timer > 0) {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.timer = 0;
        this.hits = 0;
      }
    }
  }

  onStaggerReact(_stiff, attacker) {
    const a = this.actor;
    if (!a || !this.skillIds.length || a.hasState("immobilized")) return false;
    if (this.timer <= 0) this.timer = this.windowSec;
    this.hits++;
    if (this.hits < this.threshold || this.cooldown > 0) return false;

    this.hits = 0;
    this.timer = 0;
    this.threshold = this._rollThreshold();
    if (this.rng() > this.chance) return false;

    const valid = this.skillIds.filter((id) => a.brain?.canCast?.(id) ?? !!a.d.skills?.[id]);
    if (!valid.length) return false;
    const picked = valid[Math.floor(this.rng() * valid.length)];
    if (attacker) {
      _to.subVectors(attacker.ch.position, a.ch.position);
      if (_to.lengthSq() > 1e-4) a.ch.setYaw(Math.atan2(_to.x, _to.z));
    }
    if (a.brain?.cast(picked, null, "hitArmor")) {
      this.cooldown = this.cooldownSec;
      a.world.events.emit("boss:armorCounter", { actor: a, skillId: picked });
      return true;
    }
    return false;
  }
}

/**
 * Front-sector parry / rock-solid / shield-stance plugin.
 * Deflects incoming front hits while any of `blockBuffIds` is active, optionally breaking on heavy attacks
 * (`armorBreak >= breakArmorThreshold`) and granting `counterBuffId` or casting `counterSkillId`.
 */
export class DirectionalBlockPlugin {
  constructor({
    blockBuffIds = [],
    halfAngleDeg = 120,
    breakArmorThreshold = 100,
    counterBuffId = null,
    counterMap = null,
    counterBuffDuration = 8.0,
    counterSkillId = null,
    audioMaterial = "metal",
    reboundAttacker = true,
    reboundClip = null,
  } = {}) {
    this.blockBuffIds = blockBuffIds.map(String);
    this.halfAngleRad = (halfAngleDeg * Math.PI) / 180;
    this.breakArmorThreshold = breakArmorThreshold;
    this.counterBuffId = counterBuffId != null ? String(counterBuffId) : null;
    this.counterMap = counterMap;
    this.counterBuffDuration = counterBuffDuration;
    this.counterSkillId = counterSkillId != null ? String(counterSkillId) : null;
    this.audioMaterial = audioMaterial;
    this.reboundAttacker = reboundAttacker;
    this.reboundClip = reboundClip;
    this.actor = null;
  }

  attach(actor) {
    this.actor = actor;
  }

  isBlocking() {
    const a = this.actor;
    if (!a || a.hasState("immobilized")) return false;
    for (let i = 0; i < this.blockBuffIds.length; i++) {
      if (a.hasBuff(this.blockBuffIds[i])) return true;
    }
    return false;
  }

  getHitAudioMaterial() {
    return this.isBlocking() ? this.audioMaterial : null;
  }

  beforeReceiveHit(ctx) {
    const a = this.actor;
    if (!this.isBlocking()) return;

    const { attacker, effect, point } = ctx;
    if (attacker) {
      _to.subVectors(attacker.ch.position, a.ch.position);
      const rel = wrapAngle(Math.atan2(_to.x, _to.z) - a.ch.yaw);
      if (Math.abs(rel) > this.halfAngleRad) return;
    }

    if ((effect?.armorBreak ?? 0) >= this.breakArmorThreshold) {
      for (const bid of this.blockBuffIds) a.removeBuff(bid);
      a.world.events.emit("boss:blockBroken", { actor: a, attacker });
      return;
    }

    if (this.counterBuffId) a.addBuff(this.counterBuffId, this.counterBuffDuration);
    if (this.counterMap) {
      for (const [srcBuff, dstBuff] of Object.entries(this.counterMap)) {
        if (a.hasBuff(srcBuff)) a.addBuff(String(dstBuff), this.counterBuffDuration);
      }
    }
    if (this.counterSkillId && a.brain) a.brain.cast(this.counterSkillId, null, "blockCounter");
    if (this.reboundAttacker) {
      if (attacker?.brain?.onBounced) attacker.brain.onBounced(a);
      else if (this.reboundClip && attacker?.ch?.has?.(this.reboundClip)) {
        attacker.ch.play(this.reboundClip, { fade: 0.06, loop: false });
      }
    }

    const p = point || a.lockPoint();
    a.world.vfx?.hit?.("block", p);
    a.world.events.emit("boss:blocked", { actor: a, attacker, point: p });

    ctx.handled = true;
    ctx.result = { damage: 0, crit: false, blocked: true, bounced: true };
  }
}

/**
 * Untargetable vanish / mist-step / wind-walk plugin:
 * While any of `buffIds` is active, breaks player lock-on, enables capsule pass-through,
 * hides or ghosts the character model, and supports EQS reposition helpers.
 */
export class StealthStepPlugin {
  constructor({
    buffIds = [],
    vanishBuffId = null,
    teleportEffects = null,
    hideModel = true,
    untouchable = true,
    breakLockOn = true,
    onEnter = null,
    onExit = null,
  } = {}) {
    const allIds = vanishBuffId != null ? [vanishBuffId, ...buffIds] : buffIds;
    this.buffIds = allIds.map(String);
    this.teleportEffects = teleportEffects;
    this.hideModel = hideModel;
    this.untouchable = untouchable;
    this.breakLockOn = breakLockOn;
    this.onEnter = onEnter;
    this.onExit = onExit;
    this.actor = null;
    this.active = false;
  }

  attach(actor) {
    this.actor = actor;
  }

  reset() {
    if (this.actor?.ch?.model) this.actor.ch.model.visible = true;
    this.active = false;
  }

  _hasAnyBuff() {
    const a = this.actor;
    for (let i = 0; i < this.buffIds.length; i++) {
      if (a.hasBuff(this.buffIds[i])) return true;
    }
    return false;
  }

  canBeLocked() {
    return !(this.active && this.breakLockOn);
  }

  passThrough() {
    return this.active;
  }

  beforeReceiveHit(ctx) {
    if (this.active && this.untouchable) {
      ctx.handled = true;
      ctx.result = { damage: 0, crit: false, missed: true };
    }
  }

  update() {
    const a = this.actor;
    if (!a) return;
    const nowActive = a.alive && this._hasAnyBuff();
    if (nowActive && !this.active) {
      this.active = true;
      a.windWalk = true;
      if (this.hideModel && a.ch?.model) a.ch.model.visible = false;
      if (this.breakLockOn) {
        const pb = a.world.player?.brain;
        if (pb?.lockTarget === a) {
          pb.lockOn = false;
          pb.lockTarget = null;
        }
      }
      this.onEnter?.(a);
      a.world.events.emit("boss:stealth", { actor: a, active: true });
    } else if (!nowActive && this.active) {
      this.active = false;
      a.windWalk = false;
      if (this.hideModel && a.ch?.model) a.ch.model.visible = true;
      this.onExit?.(a);
      a.world.events.emit("boss:stealth", { actor: a, active: false });
    }
  }

  /** Teleports the actor near its primary target using camera-front or strafe EQS sampling. */
  repositionToTarget({ mode = "front", minRadius = 4.0, maxRadius = 7.5 } = {}) {
    const a = this.actor;
    const foe = a?.brain?.foe;
    if (!a || !foe) return false;
    const col = a.world.collision;
    const cam = a.world.stage?.camera;
    const midRadius = 0.5 * (minRadius + maxRadius);
    let pt = null;
    if (mode === "flank") {
      const selfFwd = a.ch.forward ? a.ch.forward(_fwd) : _fwd.set(Math.sin(a.ch.yaw), 0, Math.cos(a.ch.yaw));
      pt = pickStrafePoint(col, foe.ch.position, selfFwd, foe.ch.position, {
        innerRadius: minRadius,
        outerRadius: maxRadius,
        rings: 2,
        pointsPerRing: 12,
      }, 1.0);
    } else if (cam?.getWorldDirection) {
      pt = pickCameraFrontPoint(col, cam, foe.ch.position, { radius: midRadius });
    }
    if (!pt) {
      const ringPts = sampleDonutPoints(col, foe.ch.position, {
        innerRadius: midRadius,
        outerRadius: midRadius,
        rings: 1,
        pointsPerRing: 12,
      });
      pt = ringPts[0]?.point || null;
    }
    if (pt) {
      a.ch.position.copy(pt);
    } else {
      a.ch.position.set(foe.ch.position.x, foe.ch.position.y, foe.ch.position.z - midRadius);
    }
    _to.subVectors(foe.ch.position, a.ch.position);
    if (_to.lengthSq() > 1e-4) a.ch.setYaw(Math.atan2(_to.x, _to.z));
    return true;
  }

  onTriggerEffect(id) {
    const spec = this.teleportEffects?.[String(id)];
    if (!spec) return false;
    const dist = spec.dist ?? 4.5;
    this.repositionToTarget({
      mode: spec.mode === "flank" ? "flank" : "front",
      minRadius: Math.max(1.5, dist - 1.0),
      maxRadius: dist + 1.5,
    });
    return true;
  }
}

/**
 * Multi-phase / second-health-bar boss transition plugin.
 * Intercepts `beforeDie` (or triggers at `hpRatioThreshold`) to morph the actor into its next phase.
 */
export class PhaseTransitionPlugin {
  constructor({
    phases = null,
    triggerOnFatal = false,
    triggerHpRatio = null,
    healRatio = 1.0,
    transitionSkillId = null,
    toast = null,
    invulnSec = 1.6,
  } = {}) {
    if (Array.isArray(phases) && phases.length) {
      this.phases = phases;
    } else if (triggerOnFatal || triggerHpRatio != null) {
      this.phases = [{
        trigger: triggerOnFatal ? "onDeath" : "hpRatio",
        hpRatioThreshold: triggerHpRatio,
        hpRatio: healRatio,
        introSkillId: transitionSkillId,
        toast,
      }];
    } else {
      this.phases = [];
    }
    this.invulnSec = invulnSec;
    this.actor = null;
    this.phaseIndex = 0;
  }

  get triggered() {
    return this.phaseIndex > 0;
  }

  attach(actor) {
    this.actor = actor;
  }

  reset() {
    this.phaseIndex = 0;
  }

  _applyPhase(nextSpec, trigger) {
    const a = this.actor;
    const prevPos = a.ch.position.clone();
    const prevYaw = a.ch.yaw;

    if (nextSpec.animator && nextSpec.data) {
      if (a.ch.root.parent) a.ch.root.parent.remove(a.ch.root);
      a.setForm(
        nextSpec.animator,
        nextSpec.controller || a.ctl,
        nextSpec.data,
        nextSpec.form || a.form,
      );
      a.world.stage.scene.add(a.ch.root);
      a.ch.position.copy(prevPos);
      a.ch.setYaw(prevYaw);
    } else if (nextSpec.data) {
      a.setForm(a.ch, a.ctl, nextSpec.data, nextSpec.form || a.form);
    }

    if (nextSpec.refillHp !== false) {
      a.hp = Math.round(a.maxHp * (nextSpec.hpRatio ?? 1));
    }
    if (nextSpec.attackMultiplier && a.stats) {
      a.stats = { ...a.stats, attack: Math.round((a.stats.attack || 50) * nextSpec.attackMultiplier) };
    }
    a.state = "idle";
    a.clearBuffs();
    a.brain?.applySpawnBuffs?.();
    a.states.clear();
    a.armor.clear();
    a.invulnUntil = a.time + (nextSpec.invulnSec ?? this.invulnSec);

    if (nextSpec.introSkillId && a.brain) {
      a.brain.cast(nextSpec.introSkillId, null, "phaseTransition");
    } else if (a.brain?.idleClip) {
      a.ch.play(a.brain.idleClip, { loop: true, fade: 0.2, rootMotion: false });
    }
    if (nextSpec.toast) {
      a.world.events.emit("toast", { text: nextSpec.toast, duration: 2.6 });
    }
    nextSpec.onTransition?.(a, this.phaseIndex);
    a.world.events.emit("boss:phaseTransition", {
      actor: a,
      phaseIndex: this.phaseIndex,
      spec: nextSpec,
      trigger,
    });
  }

  update() {
    const a = this.actor;
    if (!a?.alive || this.phaseIndex >= this.phases.length) return;
    const nextSpec = this.phases[this.phaseIndex];
    if (nextSpec.hpRatioThreshold != null && a.hp / Math.max(1, a.maxHp) <= nextSpec.hpRatioThreshold) {
      this.phaseIndex++;
      this._applyPhase(nextSpec, "hpRatio");
    }
  }

  beforeDie() {
    const a = this.actor;
    if (!a || this.phaseIndex >= this.phases.length) return false;
    const nextSpec = this.phases[this.phaseIndex];
    if (nextSpec.trigger && nextSpec.trigger !== "onDeath") return false;
    this.phaseIndex++;
    this._applyPhase(nextSpec, "onDeath");
    return true;
  }
}

/**
 * Dual / trio boss synergy plugin: buffs, heals, or casts an enrage skill when a partner boss falls.
 */
export class PartnerEnragePlugin {
  constructor({
    partnerId = null,
    partnerIds = null,
    attackMultiplier = 1.35,
    healRatio = 0.25,
    enrageBuffId = null,
    enrageSkillId = null,
    toast = null,
  } = {}) {
    const ids = partnerIds || (partnerId ? [partnerId] : null);
    this.partnerIds = ids ? new Set(ids) : null;
    this.attackMultiplier = attackMultiplier;
    this.healRatio = healRatio;
    this.enrageBuffId = enrageBuffId != null ? String(enrageBuffId) : null;
    this.enrageSkillId = enrageSkillId != null ? String(enrageSkillId) : null;
    this.toast = toast;
    this.actor = null;
    this.triggered = false;
    this._unsub = null;
    this._baseAttack = null;
  }

  attach(actor) {
    this.actor = actor;
    this._baseAttack = actor.stats?.attack ?? 50;
    this._unsub = actor.world.events.on("actor:dead", ({ actor: dead }) => {
      if (this.triggered || !this.actor?.alive || dead === this.actor) return;
      if (dead.team !== this.actor.team) return;
      if (this.partnerIds && !this.partnerIds.has(dead.id)) return;
      this.triggered = true;
      if (this.actor.stats) {
        this.actor.stats = { ...this.actor.stats, attack: Math.round(this._baseAttack * this.attackMultiplier) };
      }
      if (this.healRatio > 0) {
        this.actor.hp = Math.min(this.actor.maxHp, this.actor.hp + Math.round(this.actor.maxHp * this.healRatio));
      }
      if (this.enrageBuffId) this.actor.addBuff(this.enrageBuffId, Infinity);
      if (this.enrageSkillId && this.actor.brain) {
        this.actor.brain.cast(this.enrageSkillId, null, "partnerEnrage");
      }
      if (this.toast) {
        this.actor.world.events.emit("toast", { text: this.toast, duration: 2.5 });
      }
      this.actor.world.events.emit("boss:partnerEnrage", { actor: this.actor, fallen: dead });
    });
  }

  reset() {
    this.triggered = false;
    if (this.actor?.stats && this._baseAttack != null) {
      this.actor.stats = { ...this.actor.stats, attack: this._baseAttack };
    }
  }

  dispose() {
    this._unsub?.();
    this._unsub = null;
  }
}

/** IDs of `data.buffs` rows whose `simpleStates` include any of `states`. */
export function buffIdsWithStates(data, states) {
  return Object.entries(data?.buffs || {})
    .filter(([, b]) => b?.simpleStates?.some((s) => states.includes(s)))
    .map(([k]) => k);
}

// Buffs granted without a duration by an `AddBuff` effect, a CBG `addBuff` rule, a behavior-tree `buff` node or a
// persistent montage buff (`UseBuffDescDuration` notify) stay on until something removes them.
function openEndedBuffIds(data, clips) {
  const out = new Set();
  const endless = (id) => id != null && data.buffs?.[String(id)]?.duration == null;
  for (const e of Object.values(data.effects || {})) {
    if (e?.type === "AddBuff" && e.float?.[0] == null && endless(e.int?.[0])) out.add(String(e.int[0]));
  }
  for (const r of data.ai?.cbg?.rules || []) {
    if (r?.action?.do === "addBuff" && endless(r.action.buff)) out.add(String(r.action.buff));
  }
  const walk = (n) => {
    if (!n) return;
    if (n.type === "buff" && n.seconds == null) for (const id of n.add || []) if (endless(id)) out.add(String(id));
    for (const c of n.children || []) walk(c);
  };
  walk(data.ai?.behaviorTree);
  for (const meta of Object.values(clips || {})) {
    for (const e of meta?.events || []) {
      const id = e.buffId ?? e.buff;
      if (e.type === "buff" && (e.persist || meta.notifies?.[e.notify]?.props?.UseBuffDescDuration) && endless(id)) out.add(String(id));
    }
  }
  return out;
}

/**
 * Mechanics plugins derived from a boss's buff table (`data.buffs[id].simpleStates`; the state vocabulary is the
 * game's, passed in):
 * - `noLockStates`: while such a buff is active the boss breaks lock-on and can be passed through; it is also
 *   untouchable when the buff carries one of `immuneStates` and cannot stay on forever (see openEndedBuffIds).
 * - `blockStates`: while such a buff is active, front hits are deflected (heavy hits break the stance).
 * `clips`: the unit's anims `clips` (montage buff notifies count when deciding whether a buff can stick forever).
 */
export function createBuffStateMechanics(data, { noLockStates = [], immuneStates = [], blockStates = [], clips = null } = {}) {
  const plugins = [];
  const openEnded = openEndedBuffIds(data || {}, clips);
  const immune = new Set(buffIdsWithStates(data, immuneStates));
  const noLock = buffIdsWithStates(data, noLockStates);
  const vanish = noLock.filter((id) => immune.has(id) && !openEnded.has(id));
  const lockOnly = noLock.filter((id) => !vanish.includes(id));
  if (vanish.length) plugins.push(new StealthStepPlugin({ buffIds: vanish, hideModel: false, untouchable: true, breakLockOn: true }));
  if (lockOnly.length) plugins.push(new StealthStepPlugin({ buffIds: lockOnly, hideModel: false, untouchable: false, breakLockOn: true }));
  const block = buffIdsWithStates(data, blockStates);
  if (block.length) plugins.push(new DirectionalBlockPlugin({ blockBuffIds: block }));
  return plugins;
}
