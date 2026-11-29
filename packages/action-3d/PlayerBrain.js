// Player input-driven controller (PlayerBrain): input buffering, combo window whitelists/blacklists,
// free and lock-on locomotion curves, dodge chains & perfect-dodge detection, heavy charge, and healing flask.
import * as THREE from "three";
import { DEG, wrapAngle } from "./math.js";
import { hurtCapsule, blockMove } from "./HitSweep.js";
import { computeDamage } from "./DamagePipeline.js";
import { PlayerLocomotion } from "./PlayerLocomotion.js";

const STICK_WALK = 0.5;
const _dv = new THREE.Vector4();
const _mv = new THREE.Vector3();
const _wantVel = new THREE.Vector3();
const _diffVel = new THREE.Vector3();
const _dirOut = new THREE.Vector3();
const _toOut = new THREE.Vector3();
const _basisOut = { f: new THREE.Vector3(), r: new THREE.Vector3() };
const _evBuf = [];

const ACTION_BINDINGS = [
  ["Mouse0", "light"],
  ["Mouse2", "heavy"],
  ["Space", "dodge"],
  ["KeyR", "flask"],
];
const PD_EVENT_TYPES = ["hit", "warning"];
const AFTER_COMBO_KINDS = new Set(["light", "sprintLight", "heavy", "followUp", "dodge", "perfectDodge"]);

function allowed(cw, skill) {
  const s = String(skill);
  if (cw.whitelist?.length) {
    for (let i = 0; i < cw.whitelist.length; i++) {
      if (String(cw.whitelist[i]) === s) return true;
    }
    return false;
  }
  if (cw.blacklist?.length) {
    for (let i = 0; i < cw.blacklist.length; i++) {
      if (String(cw.blacklist[i]) === s) return false;
    }
  }
  return true;
}

function focusGainFor(spec, dmgId) {
  const g = spec.focusGain || [];
  if (!g.length) return 0;
  if (g.length === 1) return g[0].value;
  const d = String(dmgId).slice(-1);
  return g.find((x) => String(x.effect).slice(-1) === d)?.value ?? 0;
}

export class PlayerBrain {
  constructor(opts = {}) {
    this.opts = opts;
    this.labels = {
      perfectDodge: "PERFECT DODGE",
      flaskEmpty: "Flask empty",
      ...(opts.labels || {}),
    };
    this.hitVfxKind = opts.hitVfxKind || "staff";
    this.hitVfxScale = opts.hitVfxScale ?? 0.6;
    this.actor = null;
    this.pdCap = { a: new THREE.Vector3(), b: new THREE.Vector3(), r: 0 };
    this.loco = new PlayerLocomotion(null, { walk: 1.6, run: 6.5, sprint: 10.8, backwardRate: 0.75, turnSpeed: 540, bigTurnSpeed: 540 });
    this.vel = this.loco.vel;
    this.lockTarget = null;
    this.lockOn = false;
    this.locoClip = null;
    this.sprinting = false;
    this.dodgeChain = 0;
    this.comboStep = -1;
    this.queued = null;
    this.queuedAt = 0;
    this.focus = 0;
    this.lastFocusGain = 0;
    this.noRegen = 0;
    this.depleted = 0;
    this.flaskCharges = 0;
    this.pdTimer = 0;
    this.pdKey = null;
    this.pdAwarded = new Set();
    this.chargeTime = 0;
    this.loopTime = 0;
    this.healed = false;
  }

  attach(actor) {
    this.actor = actor;
    this.onFormChanged(actor);
  }

  onFormChanged(actor) {
    const cfg = actor.d.focus?.configs?.[String(actor.d.focus.activeConfig)] || [{ level: 0, threshold: 0 }];
    this.focusCfg = cfg;
    this.focusLevels = cfg.filter((l) => l.level > 0);
    this.focusMax = cfg[cfg.length - 1].threshold;
    this.chargeCap = (cfg.find((l) => l.normalMax) || cfg[cfg.length - 1]).threshold;
    if (actor.d.movement) {
      this.loco.configure(actor.ch?.anims?.extra?.locomotion, actor.d.movement);
      this.vel = this.loco.vel;
    }
  }

  get focusPips() {
    let l = 0;
    for (const c of this.focusCfg) if (this.focus >= c.threshold) l = c.level;
    return l;
  }

  get focusFrac() {
    const lv = this.focusPips, cfg = this.focusCfg;
    if (lv >= cfg[cfg.length - 1].level) return 1;
    const a = cfg[lv].threshold, b = cfg[lv + 1].threshold;
    return (this.focus - a) / Math.max(b - a, 1e-6);
  }

  get flaskConfig() {
    return this.actor.d.flask || this.actor.d.gourd || null;
  }

  reset() {
    const a = this.actor;
    if (a.ctl) a.ctl.limitArea = false;
    this.focus = 0;
    this.lastFocusGain = 0;
    this.noRegen = 0;
    this.depleted = 0;
    this.flaskCharges = this.flaskConfig?.charges ?? 0;
    this.lockOn = false;
    this.lockTarget = null;
    this.loco.reset(a.ch?.yaw ?? 0);
    this.vel = this.loco.vel;
    this.locoClip = null;
    this.sprinting = false;
    this.dodgeChain = 0;
    this.comboStep = -1;
    this.queued = null;
    this.queuedAt = 0;
    this.pdTimer = 0;
    this.pdAwarded.clear();
    this.playLoco(a.act.idle, 0);
  }

  currentSkillId() {
    const a = this.actor;
    return a.state === "action" ? a.action?.skill ?? a.action?.spec?.skill ?? null : null;
  }

  getPrimaryHostile() {
    return this.lockTarget?.alive && this.lockTarget.canBeLocked()
      ? this.lockTarget
      : this.actor.world.getPrimaryTarget(this.actor);
  }

  toTarget(t = this.getPrimaryHostile(), out = null) {
    if (!t) return out ? this.actor.ch.forward(out) : this.actor.ch.forward();
    const dst = out || new THREE.Vector3();
    return dst.subVectors(t.ch.position, this.actor.ch.position).setY(0).normalize();
  }

  targetDist(t = this.getPrimaryHostile()) {
    if (!t) return Infinity;
    const p = t.ch.position, q = this.actor.ch.position;
    return Math.hypot(p.x - q.x, p.z - q.z);
  }

  attackTarget() {
    const t = this.getPrimaryHostile();
    if (!t?.alive || !t.canBeLocked()) return null;
    if (this.lockOn) return t;
    const d = this.targetDist(t);
    const v = this.toTarget(t, _toOut);
    const ang = Math.abs(wrapAngle(Math.atan2(v.x, v.z) - this.actor.ch.yaw));
    return d < 12 && ang < 75 * DEG ? t : null;
  }

  getMoveScaleTarget() {
    return this.actor.state === "action" ? this.attackTarget() : null;
  }

  playLoco(name, fade = 0.2) {
    if (!name || this.locoClip === name) return;
    this.locoClip = name;
    this.actor.ch.play(name, { loop: true, fade, rootMotion: false });
  }

  playAction(kind, clip, extra = {}) {
    const a = this.actor;
    if (!clip || !a.ch.has(clip)) {
      a.world.log({ ev: "missingClip", clip });
      return false;
    }
    this.locoClip = null;
    a.state = "action";
    a.action = { kind, clip, ...extra };
    a.armor.clear();
    a.hitter.reset();
    a.ch.play(clip, { fade: extra.fade ?? 0.1, loop: false, onEnd: () => this.onActionEnd(clip) });
    return true;
  }

  onActionEnd(clip) {
    const a = this.actor;
    if (a.state !== "action" || a.action?.clip !== clip) return;
    if (a.action.kind === "heavyStart") return this.enterChargeLoop();
    if (a.modFor(a.action.kind)?.onActionEnd?.(a.action)) return;
    this.toFree();
  }

  get sideWalking() {
    return !!(this.lockOn && this.lockTarget?.alive && this.lockTarget.canBeLocked() && !this.sprinting);
  }

  isBeatback() {
    const k = this.actor?.action?.kind;
    return k === "hit" || k === "knockdown" || k === "rebound";
  }

  inAttackState() {
    const a = this.actor;
    if (a.state !== "action" || !a.action || this.isBeatback()) return false;
    const k = a.action.kind;
    if (k === "heavyStart" || k === "heavyLoop") return true;
    const st = a.ch.events("attackState");
    if (!st.length) return !a.ch.cur?.ended;
    const t = a.ch.clipTime;
    return a.ch.inEvent("attackState") || t < st[0].start;
  }

  inAttackMoving() {
    const a = this.actor;
    if (a.state !== "action" || !a.action || this.isBeatback()) return false;
    if (a.action.kind === "heavyLoop") return true;
    const active = a.ch.activeEvents("attackState", _evBuf);
    for (let i = 0; i < active.length; i++) if (active[i].enableMove) return true;
    return false;
  }

  stepMoveVelocity(dir, dt, allowSprint = true) {
    const a = this.actor, I = a.world.input;
    const stick = Math.hypot(I.stick.x, I.stick.y);
    const walkKey = I.held("AltLeft") || (stick > 0 && stick < STICK_WALK);
    this.sprinting = allowSprint && !!dir && I.held("ShiftLeft") && a.stamina > 0 && this.depleted <= 0 && !walkKey;
    const gait = !dir ? 0 : this.sprinting ? 3 : walkKey ? 1 : 2;
    this.loco.M = a.d.movement;
    const sw = this.sideWalking;
    const lockDir = sw ? this.toTarget(this.lockTarget, _toOut) : null;
    const stepRes = this.loco.step({ rawDir: dir, gait, sideWalking: sw, lockDir, yaw: a.ch.yaw, dt });
    if (this.sprinting && a.d.stamina?.sprintPerSec) this.spend(a.d.stamina.sprintPerSec * dt);
    a.ch.setYaw(stepRes.yaw);
    return gait;
  }

  toFree(fade = 0.2) {
    const a = this.actor;
    a.state = "idle";
    a.action = null;
    if (a.ctl) a.ctl.noGravity = false;
    if (!this.queued) this.playLoco(a.act.idle, fade);
  }

  inputDir(out = null) {
    const I = this.actor.world.input;
    let x = I.stick.x, z = I.stick.y;
    if (I.held("KeyW")) z += 1;
    if (I.held("KeyS")) z -= 1;
    if (I.held("KeyD")) x += 1;
    if (I.held("KeyA")) x -= 1;
    if (!x && !z) return null;
    const { f, r } = this.actor.world.camera.basis(_basisOut);
    const dst = out || new THREE.Vector3();
    return dst.set(0, 0, 0).addScaledVector(f, z).addScaledVector(r, x).normalize();
  }

  spend(n) {
    const a = this.actor;
    if (!(n > 0)) return;
    a.stamina = Math.max(0, a.stamina - n);
    if (a.stamina <= 0 && a.d.stamina?.depletion) {
      this.noRegen = a.d.stamina.depletion.noRegenSec;
      this.depleted = a.d.stamina.depletion.staminaDepletedStateSec;
    }
  }

  gainFocus(v) {
    if (!(v > 0)) return;
    this.focus = Math.min(this.focusMax, this.focus + v);
    this.lastFocusGain = this.actor.time;
  }

  decayFocus(dt) {
    const a = this.actor;
    const lvl = this.focusPips, cfg = this.focusCfg, L = cfg[lvl];
    if (!L || !(L.decayPerSec > 0) || L.protectTime < 0) return;
    if (a.time - this.lastFocusGain < L.protectTime) return;
    if (a.state === "action" && a.action.kind?.startsWith("heavy")) return;
    const top = lvl === cfg[cfg.length - 1].level;
    const floor = top ? cfg[lvl - 1].threshold : L.threshold;
    this.focus = Math.max(floor, this.focus - L.decayPerSec * dt);
  }

  press(name) {
    const a = this.actor;
    if (a.state !== "action") {
      this.queued = name;
      this.queuedAt = a.time;
      return;
    }
    const ch = a.ch, mod = a.modFor(name);
    const buf = mod
      ? (mod.bufferable?.(name) ?? (ch.inEvent("inputBuffer") || ch.inEvent("comboWindow")))
      : name === "dodge"
        ? (ch.inEvent("dodgeInputBuffer") || ch.inEvent("dodgeWindow") || ch.inEvent("hitCancel"))
        : name === "flask"
          ? (ch.inEvent("itemWindow") || ch.inEvent("inputBuffer"))
          : (ch.inEvent("inputBuffer") || ch.inEvent("comboWindow"));
    if (buf) {
      this.queued = name;
      this.queuedAt = a.time;
    }
  }

  update(dt, active) {
    const a = this.actor, world = a.world, I = world.input, ch = a.ch;
    world.timeScale.setChannel("enemy", 1);

    if (active && a.alive) {
      if (I.wasPressed("KeyQ") || I.wasPressed("Mouse1")) {
        if (this.lockOn) {
          this.lockOn = false;
          this.lockTarget = null;
        } else {
          const cand = world.getPrimaryTarget(a);
          if (cand?.canBeLocked()) {
            this.lockOn = true;
            this.lockTarget = cand;
          }
        }
      }
      for (let i = 0; i < ACTION_BINDINGS.length; i++) {
        if (I.wasPressed(ACTION_BINDINGS[i][0])) this.press(ACTION_BINDINGS[i][1]);
      }
    }

    for (let i = 0; i < a.mods.length; i++) a.mods[i].update?.(dt, active && a.alive);

    if (this.lockOn && (!this.lockTarget?.alive || !this.lockTarget.canBeLocked())) {
      this.lockOn = false;
      this.lockTarget = null;
    }

    this.updatePerfectWindow(dt);

    // Stamina regeneration (paused during cost windows, sprint, or depletion penalty).
    this.noRegen = Math.max(0, this.noRegen - dt);
    this.depleted = Math.max(0, this.depleted - dt);
    const blocked =
      this.noRegen > 0 ||
      this.sprinting ||
      (a.d.stamina?.regenBlockedDuringCostWindows && ch.inEvent("cost"));
    if (!blocked && a.d.stamina) {
      a.stamina = Math.min(a.maxStamina, a.stamina + a.d.stamina.regenPerSec * dt);
    }
    this.decayFocus(dt);

    if (a.state !== "action" || (!this.inAttackState() && !this.isBeatback())) {
      this.comboStep = -1;
      this.dodgeChain = 0;
    }

    const dir = active && a.alive ? this.inputDir(_dirOut) : null;
    if (active && a.alive) {
      if (a.state !== "action") this.freeUpdate(dir, dt);
      else this.actionUpdate(dir, dt);
    } else if (a.state !== "action" && a.state !== "dead") {
      this.vel.set(0, 0, 0);
      this.sprinting = false;
      a.state = "idle";
      this.playLoco(a.act.idle);
    }

    ch.update(dt, _dv);
    if (a.state === "action") {
      const flying = ch.inEvent("flying") || (ch.events("flying").length > 0 && _dv.y > 1e-4);
      if (a.ctl) a.ctl.noGravity = flying;
      _mv.set(_dv.x, flying ? _dv.y : 0, _dv.z);
      if (this.inAttackMoving()) {
        _mv.x += this.vel.x * dt;
        _mv.z += this.vel.z * dt;
      }
      ch.setYaw(ch.yaw + _dv.w);
    } else if (a.state === "dead") {
      if (a.ctl) a.ctl.noGravity = false;
      _mv.set(_dv.x, 0, _dv.z);
      ch.setYaw(ch.yaw + _dv.w);
    } else {
      if (a.ctl) a.ctl.noGravity = false;
      _mv.copy(this.vel).multiplyScalar(dt);
    }

    if (a.state !== "dead" && !a.passThrough()) {
      const actors = world.actors;
      for (let i = 0; i < actors.length; i++) {
        const other = actors[i];
        if (!world.isHostile(a, other) || other.passThrough()) continue;
        blockMove(ch.position, _mv, other.ch.position, a.capsule.radius + other.capsule.radius);
      }
    }
    a.ctl?.move(ch.position, _mv, dt);

    if (a.state === "action") this.actionEvents();
  }

  freeUpdate(dir, dt) {
    const a = this.actor, I = a.world.input, M = a.d.movement;
    if (this.queued && a.time - this.queuedAt > 0.4) this.queued = null;

    const qm = a.modFor(this.queued);
    if (qm) {
      const name = this.queued;
      this.queued = null;
      if (qm.start(name, dir, "free")) return;
    }
    if (this.queued === "dodge" && a.stamina > 0) {
      this.queued = null;
      return this.startDodge(dir, this.dodgeChain);
    }
    if (this.queued === "light") {
      this.queued = null;
      if (this.sprinting && a.stamina >= (a.d.sprintLight?.minStaminaToStart ?? 0)) {
        return this.startAttack("sprintLight", a.d.sprintLight, dir);
      }
      return this.startLight(0, dir);
    }
    if (this.queued === "heavy") {
      this.queued = null;
      return this.startCharge();
    }
    if (this.queued === "flask") {
      this.queued = null;
      if (this.startFlask()) return;
    }

    const gait = this.stepMoveVelocity(dir, dt, true);
    const speed = this.vel.length();
    a.state = speed > 0.1 ? "move" : "idle";
    this.chooseLocoClip(speed, gait);
  }

  chooseLocoClip(speed, gait) {
    const a = this.actor, A = a.act, M = a.d.movement;
    const th = a.ch.anims.extra?.locomotion?.footSpeedThresholds || {};
    if (speed < 0.1) return this.playLoco(A.idle);
    let clip, base;
    if (this.lockOn && gait !== 3 && (A.lockRun || A.lockWalk)) {
      const rel = wrapAngle(Math.atan2(this.vel.x, this.vel.z) - a.ch.yaw);
      const deg = rel / DEG;
      const set = speed > (th.run ?? 5) * 0.6 ? (A.lockRun || A.lockWalk) : (A.lockWalk || A.lockRun);
      const key = Math.abs(deg) <= 30 ? "F" : Math.abs(deg) >= 150 ? "B" : deg > 0 ? (Math.abs(deg) <= 90 ? "LF" : "LB") : (Math.abs(deg) <= 90 ? "RF" : "RB");
      clip = set[key] || set.F;
      base = set === A.lockRun ? M.run : M.walk;
    } else if (gait === 3) { clip = A.sprint; base = M.sprint; }
    else if (speed > (th.walk ?? 1) * 1.6) { clip = A.run; base = M.run; }
    else { clip = A.walk; base = M.walk; }
    this.playLoco(clip);
    a.ch.setSpeed(THREE.MathUtils.clamp(speed / base, 0.5, 1.3));
  }

  actionUpdate(dir, dt) {
    const a = this.actor, ch = a.ch, A = a.action;
    if (A.kind === "heavyStart" || A.kind === "heavyLoop") return this.chargeUpdate(dt);
    if (this.queued && a.time - this.queuedAt > 1.0) this.queued = null;

    if (!this.isBeatback() && !this.inAttackState() && (this.queued || dir)) {
      this.toFree(this.queued ? 0.12 : 0.2);
      return this.freeUpdate(dir, dt);
    }

    const qm = a.modFor(this.queued);
    if (qm?.canInterrupt?.(this.queued, A)) {
      const name = this.queued;
      this.queued = null;
      if (qm.start(name, dir, "action")) return;
    }

    if (this.queued === "dodge" && (ch.inEvent("dodgeWindow") || ch.inEvent("hitCancel")) && a.stamina > 0) {
      this.queued = null;
      return this.startDodge(dir, this.dodgeChain);
    }

    const cw = ch.firstActiveEvent ? ch.firstActiveEvent("comboWindow") : ch.activeEvents("comboWindow", _evBuf)[0];
    if (cw) {
      if (this.queued === "light") {
        let next = null;
        for (const m of a.mods) {
          const n = m.lightNext?.(A);
          if (n != null) { next = n; break; }
        }
        next ??= A.kind === "light" ? (A.step + 1) % a.d.lightCombo.length
          : (A.kind === "dodge" || A.kind === "perfectDodge") && this.comboStep >= 0 && this.comboStep < a.d.lightCombo.length - 1
            ? this.comboStep + 1
            : 0;
        const skill = a.d.lightCombo[next].skill;
        if (allowed(cw, skill)) { this.queued = null; return this.startLight(next, dir); }
      }
      if (this.queued === "heavy") {
        for (const m of a.mods) {
          if (m.heavyFollowUp?.(A, cw, dir)) { this.queued = null; return; }
        }
        const L = a.d.heavy.levels[this.focusPips];
        if (allowed(cw, L.chargeStartSkill ?? L.skill)) { this.queued = null; return this.startCharge(); }
      }
    }

    if (this.queued === "flask" && ch.inEvent("itemWindow")) {
      this.queued = null;
      if (this.startFlask()) return;
    }

    if (dir && !this.queued && ch.inEvent("moveWindow")) {
      this.toFree(0.2);
      return this.freeUpdate(dir, dt);
    }

    if (this.inAttackMoving()) {
      this.stepMoveVelocity(dir, dt, false);
    } else {
      this.vel.set(0, 0, 0);
    }

    const rot = ch.firstActiveEvent ? ch.firstActiveEvent("rotate") : ch.activeEvents("rotate", _evBuf)[0];
    if (rot && rot.speed) {
      const t = this.attackTarget();
      a.faceTowards(t ? this.toTarget(t, _toOut) : dir, rot.speed, dt);
    }
    if (A.kind === "flask") this.flaskUpdate();
  }

  actionEvents() {
    const a = this.actor, ch = a.ch;
    const foc = ch.crossed("focus", _evBuf);
    for (let i = 0; i < foc.length; i++) {
      const e = foc[i];
      if (e.value === -99) this.focus = 0; else this.gainFocus(e.value);
    }
    const heals = ch.crossed("heal", _evBuf);
    for (let i = 0; i < heals.length; i++) this.applyHeal();
    const sl = ch.firstActiveEvent ? ch.firstActiveEvent("slowTime") : ch.activeEvents("slowTime", _evBuf)[0];
    a.world.timeScale.setChannel("enemy", sl ? sl.scale : 1);
  }

  startDodge(dir, chainIdx = this.dodgeChain) {
    const a = this.actor, D = a.d.dodge;
    const perfect = this.pdTimer > 0 && !this.pdAwarded.has(this.pdKey);
    const clips = perfect ? D.perfect.clips : D.chain[chainIdx].clips;
    const sideWalking = this.sideWalking;
    this.sprinting = false;
    let key = "F";
    if (sideWalking) {
      if (dir) {
        const rel = wrapAngle(Math.atan2(dir.x, dir.z) - a.ch.yaw), ang = Math.abs(rel);
        key = ang < Math.PI / 4 ? "F" : ang > (3 * Math.PI) / 4 ? "B" : rel > 0 ? "L" : "R";
      }
      // dir == null: UE BGUFuncLibInput.CalcInputDir(0, 0) keeps "F" (forward roll toward locked target)
    } else if (dir) {
      a.ch.setYaw(Math.atan2(dir.x, dir.z));
    }

    if (perfect) {
      this.pdAwarded.add(this.pdKey);
      a.invulnUntil = a.time + D.perfect.rewards.invulnerableSec;
      this.gainFocus(D.perfect.rewards.focusGain ?? a.d.focus.perfectDodgeGain);
      this.dodgeChain = 0;
      if (this.labels.perfectDodge) a.world.events.emit("toast", { text: this.labels.perfectDodge, duration: 0.8 });
      a.world.events.emit("combat:perfectDodge", { actor: a, clip: clips[key] });
      a.world.log({ ev: "perfectDodge", clip: clips[key] });
      return this.playAction("perfectDodge", clips[key], { fade: 0.05 });
    }
    this.spend(D.chain[chainIdx].staminaCost);
    this.dodgeChain = (chainIdx + 1) % D.chain.length;
    a.world.log({ ev: "dodge", chain: chainIdx, clip: clips[key] });
    return this.playAction("dodge", clips[key], { fade: 0.05, chain: chainIdx });
  }

  aimAtStart(dir) {
    const a = this.actor, t = this.attackTarget();
    if (t) { const v = this.toTarget(t, _toOut); a.ch.setYaw(Math.atan2(v.x, v.z)); }
    else if (dir) a.ch.setYaw(Math.atan2(dir.x, dir.z));
  }

  startAttack(kind, spec, dir, extra = {}) {
    const a = this.actor;
    if (a.stamina < (spec.minStaminaToStart ?? 0) || (spec.minStaminaToStart == null && a.stamina <= 0)) return false;
    this.aimAtStart(dir);
    this.spend(spec.staminaCost);
    this.sprinting = false;
    a.world.log({ ev: "attack", kind, clip: spec.clip });
    return this.playAction(kind, spec.clip, { spec, ...extra });
  }

  startLight(step, dir) {
    const ok = this.startAttack("light", this.actor.d.lightCombo[step], dir, { step });
    if (ok) this.comboStep = step;
    return ok;
  }

  startCharge() {
    const a = this.actor;
    const dir = this.inputDir(_dirOut);
    for (const m of a.mods) if (m.startHeavy?.(dir)) return;
    const H = a.d.heavy, lv = this.focusPips, L = H.levels[lv];
    if (a.stamina < (L.minStaminaToStart ?? 0)) return;
    this.aimAtStart(dir);
    this.spend(L.chargeStartCost);
    this.chargeTime = 0;
    this.playAction("heavyStart", L.chargeStartClip, { fade: 0.1 });
    if (!a.world.input.held("Mouse2")) a.action.released = true;
  }

  enterChargeLoop() {
    const a = this.actor;
    this.playAction("heavyLoop", a.d.heavy.loopClip, { fade: 0.1 });
    a.ch.cur.loop = true;
    this.loopTime = 0;
  }

  chargeUpdate(dt) {
    const a = this.actor, H = a.d.heavy, I = a.world.input, A = a.action;
    if (!I.held("Mouse2")) A.released = true;
    this.chargeTime += dt;
    if (this.chargeTime >= H.charge.focusGainStartsAfter && this.focus < this.chargeCap) {
      this.focus = Math.min(this.chargeCap, this.focus + H.charge.focusGainPerSec * dt);
      this.lastFocusGain = a.time;
    }
    if (A.kind === "heavyLoop") {
      this.loopTime += dt;
      if (this.loopTime >= H.loopLength) { this.loopTime -= H.loopLength; this.spend(H.loopStaminaCost); }
    }
    if (this.lockOn) a.faceTowards(this.toTarget(undefined, _toOut), a.d.movement.turnSpeed, dt);
    else a.faceTowards(this.inputDir(_dirOut), a.d.movement.turnSpeed, dt);
    if (this.queued === "dodge" && a.ch.inEvent("dodgeWindow") && a.stamina > 0) {
      this.queued = null;
      return this.startDodge(this.inputDir(_dirOut), 0);
    }
    if (A.released || a.stamina <= 0) this.releaseHeavy();
  }

  releaseHeavy() {
    const a = this.actor, H = a.d.heavy, lv = this.focusPips, L = H.levels[lv];
    this.spend(L.staminaCost);
    this.aimAtStart(this.inputDir(_dirOut));
    a.world.log({ ev: "heavy", level: lv, clip: L.clip });
    this.playAction("heavy", L.clip, { spec: L, level: lv, fade: 0.08 });
    if (H.charge.consumesAllFocus && !a.ch.events("focus").some((e) => e.value === -99)) this.focus = 0;
  }

  startFlask() {
    const a = this.actor, G = this.flaskConfig;
    if (!G || this.flaskCharges <= 0) {
      a.world.events.emit("toast", { text: this.labels.flaskEmpty, duration: 0.8 });
      return false;
    }
    this.healed = false;
    this.sprinting = false;
    return this.playAction("flask", G.clip, { fade: 0.15 });
  }

  flaskUpdate() {
    const a = this.actor, G = this.flaskConfig;
    if (!this.healed && !a.ch.events("heal").length && a.ch.clipTime >= G.healTime) this.applyHeal();
  }

  applyHeal() {
    const a = this.actor;
    if (this.healed || a.action?.kind !== "flask") return;
    const G = this.flaskConfig;
    this.healed = true;
    this.flaskCharges--;
    const heal = a.maxHp * G.healPctOfHpMax + G.healFlat;
    a.hp = Math.min(a.maxHp, a.hp + heal);
    a.world.log({ ev: "flask", heal, hp: a.hp, left: this.flaskCharges });
  }

  updatePerfectWindow(dt) {
    this.pdTimer = Math.max(0, this.pdTimer - dt);
    const a = this.actor, world = a.world;
    const c = a.pd?.capsule || { radius: 0.9, halfHeight: 1.6 };
    const cap = hurtCapsule(a.ch, c, this.pdCap);
    const actors = world.actors;
    for (let i = 0; i < actors.length; i++) {
      const enemy = actors[i];
      if (!world.isHostile(a, enemy) || enemy.state !== "skill" || enemy.hasState("immobilized")) continue;
      for (let ti = 0; ti < PD_EVENT_TYPES.length; ti++) {
        const type = PD_EVENT_TYPES[ti];
        const e = enemy.hitter.overlapsNow(type, cap);
        if (e) {
          this.pdTimer = a.pd?.tolerantTime ?? a.d.dodge.perfect.toleranceSec;
          const evs = enemy.ch.cur.meta.events;
          const hitEv = type === "hit" ? e : evs.find((x) => x.type === "hit" && x.start >= e.start) || e;
          this.pdKey = `${enemy.id}:${enemy.ch.cur.stamp}:${evs.indexOf(hitEv)}`;
          return;
        }
      }
    }
  }

  resolveHits() {
    const a = this.actor, world = a.world;
    if (!a.alive || a.state !== "action" || !a.action?.spec?.damage) return;
    const spec = a.action.spec;
    const actors = world.actors;
    for (let i = 0; i < actors.length; i++) {
      const enemy = actors[i];
      if (!world.isHostile(a, enemy)) continue;
      const hits = a.hitter.test(enemy.hurtCapsule(), enemy.id);
      for (let hi = 0; hi < hits.length; hi++) {
        const h = hits[hi];
        const ids = h.event.effects || h.event.effectIds || [h.event.id];
        let dmgId = null;
        for (let di = 0; di < ids.length; di++) {
          const s = String(ids[di]);
          if (spec.damage[s]) { dmgId = s; break; }
        }
        if (!dmgId) continue;
        const res = enemy.receiveHit(a, spec.damage[dmgId], h.point, { effectId: dmgId, skill: spec.skill });
        if (!res) continue;
        world.audio?.hit(a, enemy, h, res);
        if (res.bounced) {
          const clip = a.d.reboundClips?.[String(spec.skill)];
          if (clip) {
            world.log({ ev: "rebound", clip });
            this.playAction("rebound", clip, { fade: 0.05 });
          }
          return;
        }
        this.gainFocus(focusGainFor(spec, dmgId));
        for (let mi = 0; mi < a.mods.length; mi++) a.mods[mi].onHitLanded?.(h, spec, dmgId, res, enemy);
        world.vfx?.hit(this.hitVfxKind, h.point, this.hitVfxScale);
      }
    }
  }

  receiveHit(attacker, e, point, info = {}) {
    const a = this.actor, world = a.world;
    if (a.invulnerable() && (e.damageImmuneLevel ?? 0) < 1) return 0;
    let { damage, crit } = computeDamage(world.damageModel, attacker.stats, a, e);
    if (a.state === "action" && (a.action.kind === "heavyStart" || a.action.kind === "heavyLoop")) {
      damage = Math.floor(damage * (1 - a.d.heavy.charge.damageReductionWhileCharging));
    }
    if (a.god) damage = 0;
    a.hp = Math.max(0, a.hp - damage);
    world.events.emit("combat:damage", { attacker, victim: a, damage, crit, point: point || a.ch.position, kind: "player", info });
    world.log({ ev: "playerHit", dmg: damage, crit, hp: a.hp, effect: info.effectId, clip: attacker.ch?.clipName });
    const stiff = (e.hitWeight ?? 0) - (a.stats.tenacity ?? 0);
    if (a.hp <= 0) { this.die(stiff, attacker); return damage; }

    const sa = a.superArmorWindow();
    if (sa) {
      if (!a.armor.has(sa.i)) a.armor.set(sa.i, a.superArmorValue(sa.e));
      const left = a.armor.get(sa.i) - (e.armorBreak ?? 0);
      a.armor.set(sa.i, left);
      if (left > 0) return damage;
    }
    this.react(stiff, attacker);
    return damage;
  }

  react(stiff, attacker) {
    const a = this.actor;
    if (stiff <= 0) return;
    for (const m of a.mods) if (m.onBeforeReact?.(stiff, attacker) === true) return;
    const byLv = a.act.hitByStiffLevel;
    if (!byLv) return;
    const levels = Object.keys(byLv).map(Number).sort((x, y) => x - y);
    if (!levels.length) return;
    const lv = byLv[String(stiff)] ? stiff : levels.filter((l) => l <= stiff).pop() ?? levels[0];
    const list = byLv[String(lv)];
    if (!list?.length) return;
    const d = a.dirKey(attacker);
    const match = list.filter((c) => c.includes(`_d${d}_`));
    const pool = match.length ? match : list;
    const clip = pool[Math.floor(Math.random() * pool.length)];
    this.sprinting = false;
    this.vel.set(0, 0, 0);
    a.world.log({ ev: "playerReact", stiff, clip });
    this.playAction(lv >= 8 ? "knockdown" : "hit", clip, { fade: 0.05 });
  }

  die(stiff, attacker) {
    const a = this.actor;
    for (const m of a.mods) if (m.onBeforeDie?.(stiff, attacker) === true) return;
    this.lockOn = false;
    this.lockTarget = null;
    this.sprinting = false;
    this.vel.set(0, 0, 0);
    const D = a.act.die;
    const clip = D ? (stiff >= 8 ? D.knockdown : stiff >= 3 ? D.heavy : a.dirKey(attacker) === "b" ? D.B : D.F) : null;
    a.state = "dead";
    a.action = null;
    if (clip) a.ch.play(clip, { fade: 0.1, loop: false });
    a.world.log({ ev: "playerDeath", clip });
    a.world.events.emit("actor:dead", { actor: a, attacker, stiff });
  }
}
