// Unified combatant entity (Actor) shared by players, bosses, decoys, transformations, and summons.
// Behavior is composed via a Brain (PlayerBrain / AIBrain) and optional extension plugins installed with actor.use().
import * as THREE from "three";
import { DEG, wrapAngle } from "./math.js";
import { targetMoveScale } from "./Animator.js";
import { HitTracker, hurtCapsule } from "./HitSweep.js";
import { computeDamage } from "./DamagePipeline.js";

const _tmp = new THREE.Vector3();
const _buffBuf = [];

export class Actor {
  constructor(world, opts) {
    this.world = world;
    this.id = opts.id;
    this.team = opts.team || "enemy";
    this.isPlayer = !!opts.isPlayer;
    this.taunt = opts.taunt ?? 0;
    this.isDecoy = !!opts.isDecoy;
    this.trailFallbackBones = opts.trailFallbackBones || null;
    this.hitVfxKind = opts.hitVfxKind || opts.id;
    this.god = false;

    this.cap = { a: new THREE.Vector3(), b: new THREE.Vector3(), r: 0 };
    this.buffs = new Map();
    this.buffLayers = new Map();
    this.states = new Map();
    this.armor = new Map();
    this.mods = [];
    this.brain = null;

    this.state = "idle";
    this.action = null;
    this.time = 0;
    this.timeScale = 1;
    this.invulnUntil = 0;
    this.windWalk = false;
    this.hp = 1;
    this.maxHp = 1;
    this.mp = 0;
    this.maxMp = 0;
    this.stamina = 0;
    this.maxStamina = 0;
    this.poise = 0;
    this.maxPoise = 0;

    this.setForm(opts.animator, opts.controller ?? null, opts.data, opts.form || opts.id);
    this.maxMp = this.stats.mpMax ?? 0;
    this.mp = this.maxMp;
  }

  setForm(animator, controller, data, form) {
    this.ch = animator;
    this.ctl = controller;
    this.d = data || {};
    this.form = form;
    this.stats = this.d.stats || { hpMax: this.d.stats?.hp ?? 100 };
    this.maxHp = this.stats.hpMax ?? this.stats.hp ?? 100;
    this.maxStamina = this.d.stamina?.max ?? this.stats.staminaMax ?? 100;
    this.act = animator.anims?.actions || animator.anims?.extra?.actions || {};
    this.pd = animator.anims?.extra?.perfectDodge || null;
    this.gait = animator.anims?.extra?.locomotion?.gaitCurves || null;
    this.hitter = new HitTracker(animator, 0.5);
    animator.moveScaleRate = (e) => this.moveScaleRate(e);
    this.brain?.onFormChanged?.(this);
  }

  setBrain(brain) {
    this.brain = brain;
    brain?.attach?.(this);
    return this;
  }

  /** Registers an extension module/plugin on this Actor. Every lifecycle hook is optional. */
  use(mod) {
    this.mods.push(mod);
    if (mod.attach) mod.attach(this);
    else if (mod.install) mod.install(this);
    return this;
  }

  modFor(name) {
    return name ? this.mods.find((m) => m.owns?.(name)) : null;
  }

  get capsule() { return this.ch.anims?.capsule || { radius: 0.4, halfHeight: 0.9 }; }
  get alive() { return this.hp > 0 && !this._removed; }
  get hpPct() { return (100 * this.hp) / Math.max(this.maxHp, 1); }

  lockPoint(out = null) {
    const boneName = this.ch.anims?.bones?.cameraLock || "CAMERA_LOCK";
    const b = out ? this.ch.bonePos(boneName, out) : this.ch.bonePos(boneName);
    if (b) return b;
    const target = out || new THREE.Vector3();
    return target.copy(this.ch.position).setY(this.ch.position.y + (this.ch.anims?.height || 2) * 0.6);
  }

  canBeLocked() {
    if (!this.alive) return false;
    for (const m of this.mods) {
      const r = m.canBeLocked?.();
      if (r === false) return false;
    }
    return true;
  }

  passThrough() {
    if (this.windWalk) return true;
    if (this.ch.inEvent("noHitMove") || this.ch.inEvent("collision")) return true;
    for (const m of this.mods) if (m.passThrough?.()) return true;
    return false;
  }

  hasBuff(id) {
    const k = String(id);
    if (this.buffs.has(k)) return true;
    const active = this.ch.activeEvents("buff", _buffBuf);
    for (let i = 0; i < active.length; i++) {
      const e = active[i];
      if (String(e.buffId ?? e.buff) === k) return true;
    }
    return false;
  }

  /** Adds (or re-stacks, up to the buff row's `maxLayer`) a buff for `seconds` (default: the row's duration). */
  addBuff(id, seconds) {
    const k = String(id);
    const row = this.d.buffs?.[k];
    const dur = seconds ?? row?.duration ?? Infinity;
    const layers = this.buffs.has(k) ? Math.min(row?.maxLayer ?? 1, (this.buffLayers.get(k) ?? 1) + 1) : 1;
    this.buffs.set(k, dur == null ? Infinity : dur);
    this.buffLayers.set(k, layers);
  }

  removeBuff(id) {
    const k = String(id);
    this.buffs.delete(k);
    this.buffLayers.delete(k);
  }

  clearBuffs() {
    this.buffs.clear();
    this.buffLayers.clear();
  }

  /** Stack count of an active buff (a montage notify window counts as one layer); 0 when inactive. */
  buffLayer(id) {
    const k = String(id);
    if (this.buffs.has(k)) return this.buffLayers.get(k) ?? 1;
    return this.hasBuff(k) ? 1 : 0;
  }

  setState(name, val) {
    if (val == null || val === false) this.states.delete(name);
    else this.states.set(name, val);
  }

  getState(name) { return this.states.get(name) ?? null; }
  hasState(name) { return this.states.has(name); }

  currentSkillId() {
    return this.brain?.currentSkillId?.() ?? (this.action?.skill ?? this.action?.spec?.skill ?? null);
  }

  superArmorWindow() {
    const ev = this.ch.cur?.meta?.events;
    if (!ev || (this.state !== "action" && this.state !== "skill")) return null;
    const t = this.ch.clipTime;
    for (let i = 0; i < ev.length; i++) {
      if (ev[i].type === "superArmor" && t >= ev[i].start && t < ev[i].end) return { e: ev[i], i };
    }
    return null;
  }

  superArmorValue(e) {
    const own = this.d.poise?.superArmorLevels?.[String(e.level)]?.value;
    if (own != null) return own;
    const fallback = this.world.superArmorLevels?.[String(e.level)]?.value;
    return fallback ?? 0;
  }

  getHitAudioMaterial() {
    for (const m of this.mods) {
      const r = m.getHitAudioMaterial?.();
      if (r) return r;
    }
    return "meat";
  }

  stiffConfig() {
    for (const m of this.mods) {
      const r = m.getStiffConfig?.();
      if (r) return r;
    }
    return "normal";
  }

  invulnerable() {
    if (this.god || this.state === "dead") return true;
    if (this.time < this.invulnUntil) return true;
    return this.ch.inEvent("iframe");
  }

  dirKey(attacker) {
    const v = _tmp.subVectors(attacker.ch.position, this.ch.position);
    const rel = wrapAngle(Math.atan2(v.x, v.z) - this.ch.yaw);
    const a = Math.abs(rel);
    return a <= Math.PI / 4 ? "f" : a >= (3 * Math.PI) / 4 ? "b" : rel > 0 ? "l" : "r";
  }

  faceTowards(dir, degPerSec, dt) {
    if (!dir) return;
    const want = Math.atan2(dir.x, dir.z);
    const diff = wrapAngle(want - this.ch.yaw);
    const step = degPerSec * DEG * dt;
    this.ch.setYaw(this.ch.yaw + (Math.abs(diff) <= step ? diff : Math.sign(diff) * step));
  }

  turnTowardsYaw(yawTo, degPerSec, dt) {
    const diff = wrapAngle(yawTo - this.ch.yaw);
    const step = degPerSec * DEG * dt;
    this.ch.setYaw(this.ch.yaw + (Math.abs(diff) <= step ? diff : Math.sign(diff) * step));
  }

  moveScaleRate(e) {
    const target = this.brain?.getMoveScaleTarget?.() ?? null;
    if (!target) return e.pureScale ?? 1;
    const p = target.ch.position, q = this.ch.position, f = this.ch.forward(_tmp);
    const surface = (p.x - q.x) * f.x + (p.z - q.z) * f.z - this.capsule.radius - target.capsule.radius;
    const clamp = this.brain?.getMoveScaleClamp?.() ?? null;
    return targetMoveScale(this.ch, e, surface, clamp);
  }

  reset(pos, yaw) {
    this._removed = false;
    this.ch.position.copy(pos);
    this.ch.setYaw(yaw);
    if (this.ctl) {
      this.ctl.vy = 0;
      this.ctl.grounded = false;
      this.ctl.noGravity = false;
    }
    this.hp = this.maxHp;
    this.mp = this.maxMp;
    this.stamina = this.maxStamina;
    this.state = "idle";
    this.action = null;
    this.time = 0;
    this.timeScale = 1;
    this.invulnUntil = 0;
    this.windWalk = false;
    this.clearBuffs();
    this.states.clear();
    this.armor.clear();
    this.hitter.reset();
    this.ch.model.visible = true;
    this.ch.root.visible = true;
    this.brain?.reset?.(pos, yaw);
    for (const m of this.mods) m.reset?.();
    this.ch.mixer?.update?.(0);
    this.ch.root?.updateMatrixWorld?.(true);
  }

  tickBuffs(dt) {
    for (const [k, v] of this.buffs) {
      if (v === Infinity) continue;
      if (v - dt <= 0) this.removeBuff(k);
      else this.buffs.set(k, v - dt);
    }
  }

  update(dt, active) {
    const channelScale = this.world.timeScale.channel(this.team);
    const scaledDt = dt * this.timeScale * channelScale;
    this.time += scaledDt;
    this.tickBuffs(scaledDt);
    this.brain?.update?.(scaledDt, active);
  }

  resolveHits() {
    this.brain?.resolveHits?.();
    for (const m of this.mods) m.resolveHits?.();
  }

  receiveHit(attacker, effect, point, info = {}) {
    if (!this.alive) return this.isPlayer ? 0 : null;
    for (const m of this.mods) {
      const intercepted = m.receiveHit?.(attacker, effect, point, info);
      if (intercepted !== undefined) return intercepted;
    }
    if (this.brain?.receiveHit) {
      return this.brain.receiveHit(attacker, effect, point, info);
    }
    const { damage, crit } = computeDamage(this.world.damageModel, attacker.stats, this, effect);
    this.hp = Math.max(0, this.hp - damage);
    this.world.events.emit("combat:damage", { attacker, victim: this, damage, crit, point: point || this.lockPoint(), info });
    if (this.hp <= 0) this.die(0, attacker);
    return this.isPlayer ? damage : { damage, crit };
  }

  applyDamageDirect(n, attacker = null) {
    if (!this.alive) return;
    this.hp = Math.max(0, this.hp - n);
    if (this.hp <= 0) this.die(1, attacker || this.world.getPrimaryTarget(this));
  }

  die(stiff, attacker) {
    if (this.state === "dead") return;
    if (this.brain?.die) return this.brain.die(stiff, attacker);
    this.state = "dead";
    this.world.events.emit("actor:dead", { actor: this, attacker, stiff });
  }

  hurtCapsule() {
    return hurtCapsule(this.ch, this.capsule, this.cap);
  }
}
