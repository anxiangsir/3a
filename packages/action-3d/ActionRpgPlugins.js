// Reusable Action-RPG runtime plugins: BuffStack, SkillSlotManager, StanceFocusController,
// FormSwapController (runtime avatar morph + fatal-hit revert), and SummonManager.
// Generalized modular plugins for 3D Action-RPG combat systems.

/** Sums AddAttr / MulAttr entries from a static buff definition table. */
export function sumBuffTableAttr(buffs, ids, attr, type = "AddAttr") {
  if (!buffs || !ids) return 0;
  let total = 0;
  for (const id of ids) {
    const def = buffs[String(id)];
    if (!def?.effects) continue;
    for (const e of def.effects) {
      if (e.type === type && e.attr === attr) total += e.value || 0;
    }
  }
  return total;
}

/** Checks whether a skill ID is permitted inside an animation comboWindow event. */
export function isSkillAllowedInWindow(cw, skillId) {
  if (!cw) return false;
  const key = String(skillId);
  if (cw.whitelist?.length) return cw.whitelist.some((x) => String(x) === key);
  if (cw.blacklist?.length) return !cw.blacklist.some((x) => String(x) === key);
  return true;
}

/** Timed & tagged attribute buff container for ARPG combat actors. */
export class BuffStack {
  constructor({ events = null, owner = null } = {}) {
    this.events = events;
    this.owner = owner;
    /** @type {Map<string, object>} */
    this.active = new Map();
  }

  add(id, { duration = Infinity, effects = [], tags = [], stacks = 1, maxStacks = 1, immuneLevel = 0, data = null } = {}) {
    const key = String(id);
    const prev = this.active.get(key);
    const nextStacks = prev ? Math.min(maxStacks, (prev.stacks || 1) + stacks) : Math.min(maxStacks, stacks);
    const entry = {
      id: key,
      duration,
      remaining: duration,
      effects,
      tags: new Set(tags),
      stacks: nextStacks,
      maxStacks,
      immuneLevel,
      data,
    };
    this.active.set(key, entry);
    this.events?.emit("buff:add", { owner: this.owner, buff: entry });
    return entry;
  }

  remove(id) {
    const key = String(id);
    const entry = this.active.get(key);
    if (!entry) return false;
    this.active.delete(key);
    this.events?.emit("buff:remove", { owner: this.owner, buff: entry });
    return true;
  }

  has(id) {
    return this.active.has(String(id));
  }

  hasTag(tag) {
    for (const entry of this.active.values()) {
      if (entry.tags.has(tag)) return true;
    }
    return false;
  }

  maxImmuneLevel() {
    let best = 0;
    for (const entry of this.active.values()) {
      if (entry.immuneLevel > best) best = entry.immuneLevel;
    }
    return best;
  }

  sumAttr(attr) {
    let total = 0;
    for (const entry of this.active.values()) {
      for (const e of entry.effects) {
        if (e.type === "AddAttr" && e.attr === attr) total += (e.value || 0) * entry.stacks;
      }
    }
    return total;
  }

  mulAttr(attr) {
    let factor = 1;
    for (const entry of this.active.values()) {
      for (const e of entry.effects) {
        if (e.type === "MulAttr" && e.attr === attr) factor *= Math.pow(e.value ?? 1, entry.stacks);
      }
    }
    return factor;
  }

  computeStat(baseValue, attr) {
    return (baseValue + this.sumAttr(attr)) * this.mulAttr(attr);
  }

  applyToStats(baseStats, mapping = null) {
    const out = { ...baseStats };
    if (mapping) {
      for (const [statKey, attrName] of Object.entries(mapping)) {
        out[statKey] = this.computeStat(baseStats[statKey] ?? 0, attrName);
      }
    } else {
      for (const k of Object.keys(baseStats)) {
        if (typeof baseStats[k] === "number") out[k] = this.computeStat(baseStats[k], k);
      }
    }
    return out;
  }

  update(dt) {
    if (!(dt > 0)) return;
    for (const [key, entry] of this.active) {
      if (!Number.isFinite(entry.remaining)) continue;
      entry.remaining -= dt;
      if (entry.remaining <= 0) {
        this.active.delete(key);
        this.events?.emit("buff:expire", { owner: this.owner, buff: entry });
      }
    }
  }

  clear() {
    this.active.clear();
  }

  snapshot() {
    const list = [];
    for (const e of this.active.values()) {
      list.push({
        id: e.id,
        remaining: Number.isFinite(e.remaining) ? +e.remaining.toFixed(3) : null,
        stacks: e.stacks,
        tags: [...e.tags],
      });
    }
    return list;
  }
}

/**
 * Cooldown, resource-cost, charge, and status-window manager for Action-RPG skill bars.
 * Emits standard 3a HUD events (`hud:slot:add`, `hud:slot:update`) via EventBus.
 */
export class SkillSlotManager {
  constructor({ events = null, getResource = null, spendResource = null } = {}) {
    this.events = events;
    this.getResource = getResource;
    this.spendResource = spendResource;
    /** @type {Map<string, object>} */
    this.slots = new Map();
    /** @type {Map<string, object>} */
    this.statuses = new Map();
  }

  register(id, spec = {}) {
    const slot = {
      id,
      key: spec.key ?? "",
      label: spec.label ?? id,
      order: spec.order ?? this.slots.size * 10,
      code: spec.code ?? null,
      cooldown: spec.cooldown ?? 1,
      remaining: 0,
      cost: spec.cost ?? 0,
      resource: spec.resource ?? "mp",
      maxCharges: Math.max(1, spec.maxCharges ?? 1),
      charges: Math.max(1, spec.initialCharges ?? spec.maxCharges ?? 1),
      active: false,
      disabled: false,
      canUse: spec.canUse ?? null,
      onCast: spec.onCast ?? null,
    };
    this.slots.set(id, slot);
    this.events?.emit("hud:slot:add", {
      id: slot.id,
      key: slot.key,
      label: slot.label,
      order: slot.order,
      code: slot.code,
    });
    this._emitSlot(slot);
    return slot;
  }

  get(id) {
    return this.slots.get(id) || null;
  }

  canCast(id, ctx = null) {
    const s = this.slots.get(id);
    if (!s || s.disabled) return { ok: false, reason: "unavailable" };
    if (s.charges <= 0 || (s.maxCharges === 1 && s.remaining > 0)) {
      return { ok: false, reason: "cooldown", remaining: s.remaining };
    }
    if (s.cost > 0 && this.getResource) {
      const avail = this.getResource(s.resource, ctx);
      if (avail < s.cost) return { ok: false, reason: "resource", need: s.cost, have: avail };
    }
    if (s.canUse && !s.canUse(ctx, s)) return { ok: false, reason: "condition" };
    return { ok: true };
  }

  tryCast(id, ctx = null) {
    const check = this.canCast(id, ctx);
    if (!check.ok) return check;
    const s = this.slots.get(id);
    if (s.cost > 0 && this.spendResource) {
      this.spendResource(s.resource, s.cost, ctx);
    }
    if (s.maxCharges > 1) {
      s.charges = Math.max(0, s.charges - 1);
      if (s.remaining <= 0) s.remaining = s.cooldown;
    } else {
      s.charges = 0;
      s.remaining = s.cooldown;
    }
    const result = s.onCast ? s.onCast(ctx, s) : true;
    this._emitSlot(s);
    this.events?.emit("skill:cast", { id, slot: s, ctx, result });
    return { ok: true, result };
  }

  setActive(id, flag) {
    const s = this.slots.get(id);
    if (!s) return;
    s.active = !!flag;
    this._emitSlot(s);
  }

  setCooldown(id, seconds, maxCooldown = null) {
    const s = this.slots.get(id);
    if (!s) return;
    if (maxCooldown != null) s.cooldown = Math.max(0.001, maxCooldown);
    s.remaining = Math.max(0, seconds);
    s.charges = s.remaining > 0 ? 0 : s.maxCharges;
    this._emitSlot(s);
  }

  readyAll() {
    for (const s of this.slots.values()) {
      s.remaining = 0;
      s.charges = s.maxCharges;
      this._emitSlot(s);
    }
  }

  /** Starts a tracked timed status effect (e.g. immobilize, stealth, cloud-step). */
  startStatus(name, { duration = 5, data = null, onTick = null, onEnd = null } = {}) {
    if (this.statuses.has(name)) this.endStatus(name, "replaced");
    const st = { name, duration, elapsed: 0, remaining: duration, data, onTick, onEnd };
    this.statuses.set(name, st);
    this.events?.emit("status:start", { name, status: st });
    return st;
  }

  getStatus(name) {
    return this.statuses.get(name) || null;
  }

  endStatus(name, reason = "ended") {
    const st = this.statuses.get(name);
    if (!st) return false;
    this.statuses.delete(name);
    st.onEnd?.(st, reason);
    this.events?.emit("status:end", { name, status: st, reason });
    return true;
  }

  tick(dt, ctx = null) {
    if (!(dt > 0)) return;
    for (const s of this.slots.values()) {
      if (s.remaining > 0) {
        s.remaining = Math.max(0, s.remaining - dt);
        if (s.remaining === 0) {
          s.charges = Math.min(s.maxCharges, s.charges + 1);
          if (s.charges < s.maxCharges) s.remaining = s.cooldown;
        }
        this._emitSlot(s);
      }
    }
    for (const [name, st] of [...this.statuses.entries()]) {
      st.elapsed += dt;
      if (Number.isFinite(st.remaining)) st.remaining -= dt;
      st.onTick?.(dt, st, ctx);
      if (Number.isFinite(st.remaining) && st.remaining <= 0) {
        this.endStatus(name, "timeout");
      }
    }
  }

  reset() {
    for (const name of [...this.statuses.keys()]) this.endStatus(name, "reset");
    for (const s of this.slots.values()) {
      s.remaining = 0;
      s.charges = s.maxCharges;
      s.active = false;
      this._emitSlot(s);
    }
  }

  _emitSlot(s) {
    if (!this.events) return;
    const can = this.canCast(s.id);
    this.events.emit("hud:slot:update", {
      id: s.id,
      label: s.label,
      cd: s.remaining,
      cdMax: s.cooldown,
      active: s.active,
      disabled: s.disabled || (!can.ok && can.reason === "resource"),
      charges: s.charges,
      maxCharges: s.maxCharges,
    });
  }

  snapshot() {
    const slots = {};
    for (const [id, s] of this.slots) {
      slots[id] = {
        cd: +s.remaining.toFixed(2),
        cdMax: s.cooldown,
        charges: s.charges,
        active: s.active,
      };
    }
    const statuses = {};
    for (const [name, st] of this.statuses) {
      statuses[name] = {
        elapsed: +st.elapsed.toFixed(2),
        remaining: Number.isFinite(st.remaining) ? +st.remaining.toFixed(2) : null,
      };
    }
    return { slots, statuses };
  }
}

/**
 * Multi-stance, focus/charge-pip, charged-heavy state machine, and timed see-through/parry guard controller.
 */
export class StanceFocusController {
  constructor({
    stances = [],
    defaultStance = null,
    focusMax = 300,
    focusLevels = [100, 200, 300],
    focusDecayDelay = 8,
    focusDecayRate = 18,
    events = null,
  } = {}) {
    this.events = events;
    this.stances = new Map();
    this.order = [];
    this.talents = new Set();
    for (const s of stances) this.registerStance(s);
    this.activeId = defaultStance || this.order[0] || null;

    this.focus = 0;
    this.focusMax = focusMax;
    this.focusLevels = [...focusLevels].sort((a, b) => a - b);
    this.focusDecayDelay = focusDecayDelay;
    this.focusDecayRate = focusDecayRate;
    this.lastFocusGainTime = -Infinity;
    this.prevFocusLevel = 0;

    this.chargeStage = "idle"; // "idle" | "begin" | "loop" | "release"
    this.chargeTime = 0;
    this.guardParryUntil = -1;
    this.hitIgnoreUntil = -1;
    this.time = 0;
  }

  registerStance(def) {
    if (!def?.id) throw new Error("Stance definition requires an id");
    if (!this.stances.has(def.id)) this.order.push(def.id);
    this.stances.set(def.id, {
      id: def.id,
      name: def.name ?? def.id,
      label: def.label ?? def.name ?? def.id,
      key: def.key ?? null,
      talent: def.talent ?? null,
      chargeGainPerSec: def.chargeGainPerSec ?? 65,
      chargeCostPerSec: def.chargeCostPerSec ?? 12,
      meta: def.meta ?? null,
    });
    if (!this.activeId) this.activeId = def.id;
    return this;
  }

  unlockTalent(id) {
    this.talents.add(id);
  }

  isUnlocked(id) {
    const s = this.stances.get(id);
    return !!s && (!s.talent || this.talents.has(s.talent));
  }

  get activeStance() {
    return this.stances.get(this.activeId) || null;
  }

  setStance(id, { silent = false } = {}) {
    if (!this.isUnlocked(id)) {
      if (!silent) this.events?.emit("stance:locked", { id });
      return false;
    }
    if (this.activeId === id) return true;
    const prev = this.activeId;
    this.activeId = id;
    const def = this.activeStance;
    if (!silent) this.events?.emit("stance:change", { prev, id, stance: def });
    return true;
  }

  cycleStance(step = 1) {
    const unlocked = this.order.filter((id) => this.isUnlocked(id));
    if (unlocked.length <= 1) return this.activeId;
    const idx = unlocked.indexOf(this.activeId);
    const next = unlocked[(idx + step + unlocked.length) % unlocked.length];
    this.setStance(next);
    return next;
  }

  get focusPips() {
    let count = 0;
    for (const t of this.focusLevels) if (this.focus >= t) count++;
    return count;
  }

  addFocus(amount) {
    if (!(amount > 0)) return this.focusPips;
    const prev = this.focusPips;
    this.focus = Math.min(this.focusMax, this.focus + amount);
    this.lastFocusGainTime = this.time;
    const nowPips = this.focusPips;
    if (nowPips > prev) {
      this.events?.emit("focus:levelup", { level: nowPips, prev, focus: this.focus });
    }
    this.prevFocusLevel = nowPips;
    return nowPips;
  }

  consumePips(count = this.focusPips) {
    const available = this.focusPips;
    const spend = Math.max(0, Math.min(available, count));
    if (spend <= 0) return 0;
    const targetLevel = available - spend;
    this.focus = targetLevel > 0 ? this.focusLevels[targetLevel - 1] : 0;
    this.prevFocusLevel = this.focusPips;
    this.events?.emit("focus:consume", { spent: spend, remaining: this.focusPips, focus: this.focus });
    return spend;
  }

  beginCharge() {
    this.chargeStage = "begin";
    this.chargeTime = 0;
    this.events?.emit("stance:charge", { stage: "begin", stance: this.activeId });
  }

  enterChargeLoop() {
    this.chargeStage = "loop";
    this.events?.emit("stance:charge", { stage: "loop", stance: this.activeId });
  }

  releaseCharge({ consumeAll = true } = {}) {
    const level = consumeAll ? this.consumePips(this.focusPips) : this.focusPips;
    this.chargeStage = "release";
    this.events?.emit("stance:charge", { stage: "release", stance: this.activeId, level });
    return level;
  }

  cancelCharge() {
    this.chargeStage = "idle";
    this.chargeTime = 0;
  }

  openParryWindow(duration, hitIgnoreDuration = duration) {
    this.guardParryUntil = Math.max(this.guardParryUntil, this.time + duration);
    this.hitIgnoreUntil = Math.max(this.hitIgnoreUntil, this.time + hitIgnoreDuration);
  }

  inParryWindow() {
    return this.time < this.guardParryUntil;
  }

  inHitIgnoreWindow() {
    return this.time < this.hitIgnoreUntil;
  }

  update(dt) {
    if (!(dt > 0)) return;
    this.time += dt;
    if (this.chargeStage === "begin" || this.chargeStage === "loop") {
      this.chargeTime += dt;
      const gain = this.activeStance?.chargeGainPerSec ?? 65;
      if (this.chargeStage === "loop") this.addFocus(gain * dt);
    } else if (
      this.focus > 0 &&
      this.focusDecayRate > 0 &&
      this.time - this.lastFocusGainTime >= this.focusDecayDelay
    ) {
      // Decay only above the current secured pip threshold unless decaying past all pips
      const floor = this.focusPips > 0 ? this.focusLevels[this.focusPips - 1] : 0;
      const next = Math.max(floor, this.focus - this.focusDecayRate * dt);
      this.focus = next;
    }
  }

  reset() {
    this.focus = 0;
    this.prevFocusLevel = 0;
    this.lastFocusGainTime = -Infinity;
    this.chargeStage = "idle";
    this.chargeTime = 0;
    this.guardParryUntil = -1;
    this.hitIgnoreUntil = -1;
  }
}

/** Snapshots core vitals & brain focus/regen flags before a runtime form transformation. */
export function saveVitals(actor) {
  const b = actor.brain;
  return {
    hp: actor.hp,
    maxHp: actor.maxHp,
    stamina: actor.stamina,
    maxStamina: actor.maxStamina,
    stats: actor.stats ? { ...actor.stats } : undefined,
    focus: b?.focus,
    lastFocusGain: b?.lastFocusGain,
    noRegen: b?.noRegen,
    depleted: b?.depleted,
  };
}

/** Restores previously saved vitals & brain focus/regen flags when reverting from a transformed form. */
export function loadVitals(actor, snap) {
  if (!snap) return;
  if (snap.maxHp != null) actor.maxHp = snap.maxHp;
  if (snap.hp != null) actor.hp = actor.maxHp != null ? Math.min(actor.maxHp, snap.hp) : snap.hp;
  if (snap.maxStamina != null) actor.maxStamina = snap.maxStamina;
  if (snap.stamina != null) actor.stamina = actor.maxStamina != null ? Math.min(actor.maxStamina, snap.stamina) : snap.stamina;
  if (snap.stats) actor.stats = { ...snap.stats };
  const b = actor.brain;
  if (b) {
    if (snap.focus !== undefined) b.focus = snap.focus;
    if (snap.lastFocusGain !== undefined) b.lastFocusGain = snap.lastFocusGain;
    if (snap.noRegen !== undefined) b.noRegen = snap.noRegen;
    if (snap.depleted !== undefined) b.depleted = snap.depleted;
  }
}

/**
 * Swaps an Actor's active 3D form (skeleton, CapsuleController, data table, locomotion state)
 * while preserving world position, yaw, and vertical velocity — matching 3a/Actor.setForm().
 */
export function swapActorForm(actor, form, { loco = true } = {}) {
  const pb = actor.brain;
  const from = actor.ch;
  const to = form.ch;
  to.position.copy(from.position);
  if (typeof to.setYaw === "function") to.setYaw(from.yaw);
  else to.yaw = from.yaw;
  if (form.ctl && actor.ctl) {
    if ("vy" in actor.ctl) form.ctl.vy = actor.ctl.vy;
    if ("grounded" in actor.ctl) form.ctl.grounded = actor.ctl.grounded;
    if ("limitArea" in actor.ctl) form.ctl.limitArea = actor.ctl.limitArea;
  }
  if (from.root) from.root.visible = false;
  if (to.root) to.root.visible = true;
  if (typeof actor.setForm === "function") {
    actor.setForm(to, form.ctl ?? actor.ctl, form.d ?? actor.d, form.id);
  } else {
    actor.form = form.id;
    actor.ch = to;
    if (form.ctl) actor.ctl = form.ctl;
  }
  actor.state = "idle";
  actor.action = null;
  actor.armor?.clear?.();
  if (pb) {
    if ("queued" in pb) pb.queued = null;
    if ("locoClip" in pb) pb.locoClip = null;
    pb.vel?.set?.(0, 0, 0);
    if ("sprinting" in pb) pb.sprinting = false;
    if ("pdTimer" in pb) pb.pdTimer = 0;
    if (loco && typeof pb.playLoco === "function" && actor.act?.idle) {
      pb.playLoco(actor.act.idle, 0);
    } else if (loco && pb.loco) {
      pb.loco.ch = to;
      pb.loco.ctl = form.ctl || actor.ctl;
      pb.loco.reset?.();
    }
  }
}

/**
 * Runtime form-transformation controller (e.g. Red Tides / Devil Trigger / Beast Form):
 * swaps into an alternate form with an independent energy bar & vitals, and intercepts
 * lethal damage via `onBeforeDie` to revert gracefully to the base form.
 */
export class FormSwapController {
  constructor(actor, { baseFormId = "base", events = null } = {}) {
    this.actor = actor;
    this.baseFormId = baseFormId;
    this.events = events;
    this.baseForm = { id: baseFormId, ch: actor.ch, ctl: actor.ctl };
    this.forms = new Map();
    this.active = null; // { id, energy, maxEnergy, drainPerSec, savedVitals, elapsed, onEnd }
  }

  registerForm(id, { ch, ctl = null, maxHp = null, maxStamina = null, stats = null, maxEnergy = 100, drainPerSec = 4, onEnter = null, onExit = null }) {
    this.forms.set(id, { id, ch, ctl, maxHp, maxStamina, stats, maxEnergy, drainPerSec, onEnter, onExit });
    return this;
  }

  get isTransformed() {
    return this.active !== null;
  }

  get activeFormId() {
    return this.active ? this.active.id : this.baseFormId;
  }

  enter(id) {
    const def = this.forms.get(id);
    if (!def || this.active) return false;
    const savedVitals = saveVitals(this.actor);
    swapActorForm(this.actor, def);
    if (def.maxHp != null) {
      this.actor.maxHp = def.maxHp;
      this.actor.hp = def.maxHp;
    }
    if (def.maxStamina != null) {
      this.actor.maxStamina = def.maxStamina;
      this.actor.stamina = def.maxStamina;
    }
    if (def.stats) this.actor.stats = { ...this.actor.stats, ...def.stats };
    this.active = {
      id,
      def,
      energy: def.maxEnergy,
      maxEnergy: def.maxEnergy,
      drainPerSec: def.drainPerSec,
      savedVitals,
      elapsed: 0,
    };
    def.onEnter?.(this.actor, this.active);
    this.events?.emit("form:enter", { id, actor: this.actor });
    return true;
  }

  /** Intercepts lethal damage while transformed so the player reverts safely instead of dying. */
  onBeforeDie() {
    if (!this.active) return false;
    this.exit("depleted");
    return true;
  }

  exit(reason = "manual") {
    if (!this.active) return false;
    const cur = this.active;
    this.active = null;
    cur.def.onExit?.(this.actor, cur, reason);
    swapActorForm(this.actor, this.baseForm);
    loadVitals(this.actor, cur.savedVitals);
    this.events?.emit("form:exit", { id: cur.id, reason, actor: this.actor });
    return true;
  }

  update(dt) {
    if (!this.active || !(dt > 0)) return;
    this.active.elapsed += dt;
    this.active.energy = Math.max(0, this.active.energy - this.active.drainPerSec * dt);
    this.events?.emit("hud:gauge", {
      id: `form:${this.active.id}`,
      value: this.active.energy,
      max: this.active.maxEnergy,
    });
    if (this.active.energy <= 0) this.exit("timeout");
  }

  reset() {
    if (this.active) this.exit("reset");
  }
}

/**
 * Manages summoned AI companions, turrets, spirits, or taunt decoys with max-active caps & lifetimes.
 */
export class SummonManager {
  constructor({ maxActive = 4, events = null } = {}) {
    this.maxActive = maxActive;
    this.events = events;
    /** @type {Array<object>} */
    this.items = [];
    this._nextId = 1;
  }

  spawn({ kind = "summon", duration = 12, taunt = 0, entity = null, onUpdate = null, onDespawn = null, data = null } = {}) {
    while (this.items.length >= this.maxActive) {
      this.despawn(this.items[0].id, "cap");
    }
    const rec = {
      id: `sum_${this._nextId++}`,
      kind,
      duration,
      elapsed: 0,
      remaining: duration,
      taunt,
      entity,
      onUpdate,
      onDespawn,
      data,
      alive: true,
    };
    this.items.push(rec);
    this.events?.emit("summon:spawn", rec);
    return rec;
  }

  despawn(id, reason = "manual") {
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    const [rec] = this.items.splice(idx, 1);
    rec.alive = false;
    rec.onDespawn?.(rec, reason);
    this.events?.emit("summon:despawn", { summon: rec, reason });
    return true;
  }

  /** Returns the highest-taunt active summon (useful for decoy aggro redirection). */
  highestTaunt() {
    let best = null;
    for (const s of this.items) {
      if (s.alive && s.taunt > 0 && (!best || s.taunt > best.taunt)) best = s;
    }
    return best;
  }

  update(dt, ctx = null) {
    if (!(dt > 0)) return;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const s = this.items[i];
      s.elapsed += dt;
      if (Number.isFinite(s.remaining)) s.remaining -= dt;
      s.onUpdate?.(dt, s, ctx);
      if (!s.alive || (Number.isFinite(s.remaining) && s.remaining <= 0)) {
        this.items.splice(i, 1);
        s.alive = false;
        s.onDespawn?.(s, s.remaining <= 0 ? "timeout" : "dead");
        this.events?.emit("summon:despawn", { summon: s, reason: s.remaining <= 0 ? "timeout" : "dead" });
      }
    }
  }

  clear(reason = "clear") {
    while (this.items.length) this.despawn(this.items[0].id, reason);
  }

  get count() {
    return this.items.length;
  }
}
