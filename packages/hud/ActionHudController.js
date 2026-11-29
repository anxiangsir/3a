// EventBus-driven Action-RPG HUD controller (skill slots, gauges, toasts, boss/player vitals,
// damage popups, and lock-on marker binding) for 3D & 2D action games.
import { projectWorldToScreen } from "./ArWaypointProjector.js";

export class ActionHudController {
  constructor({ events = null, elements = {} } = {}) {
    this.events = events;
    this.el = elements;
    this.slots = new Map();
    this.gauges = new Map();
    this.toast = { text: "", remaining: 0 };
    this.damageNumbers = [];
    this._unsubs = [];

    if (events) this._bindEvents(events);
  }

  _bindEvents(events) {
    this._unsubs.push(
      events.on("hud:slot:add", (spec) => this.addSlot(spec)),
      events.on("hud:slot:update", (patch) => this.updateSlot(patch)),
      events.on("hud:gauge", (g) => this.setGauge(g)),
      events.on("toast", (t) => this.showToast(t?.text ?? String(t ?? ""), t?.duration ?? 1.2)),
      events.on("combat:damage", (ev) => this.pushDamage(ev)),
    );
  }

  addSlot({ id, key = "", label = id, order = 0, code = null }) {
    const slot = { id, key, label, order, code, cd: 0, cdMax: 1, active: false, disabled: false, charges: 1, maxCharges: 1 };
    this.slots.set(id, slot);
    this._syncSlotDom(slot);
    return slot;
  }

  updateSlot(patch) {
    if (!patch?.id) return null;
    const slot = this.slots.get(patch.id) || this.addSlot({ id: patch.id });
    Object.assign(slot, patch);
    this._syncSlotDom(slot);
    return slot;
  }

  setGauge({ id, value = 0, max = 100, label = "" }) {
    if (!id) return null;
    const rec = { id, value, max: Math.max(1e-4, max), ratio: Math.max(0, Math.min(1, value / Math.max(1e-4, max))), label };
    this.gauges.set(id, rec);
    return rec;
  }

  showToast(text, duration = 1.2) {
    this.toast.text = text;
    this.toast.remaining = duration;
    if (this.el.toast) {
      this.el.toast.textContent = text;
      this.el.toast.classList?.add("show");
    }
  }

  pushDamage({ damage = 0, crit = false, point = null, kind = "boss" } = {}) {
    const rec = { damage: Math.round(damage), crit: !!crit, point, kind, age: 0, duration: 0.75 };
    this.damageNumbers.push(rec);
    return rec;
  }

  /** Updates bar fill percentages, lock-on reticle projection, toast timer, and floating damage pops. */
  update(dt, { player = null, boss = null, lockTarget = null, camera = null, width = 1280, height = 720 } = {}) {
    if (this.toast.remaining > 0) {
      this.toast.remaining = Math.max(0, this.toast.remaining - dt);
      if (this.toast.remaining === 0 && this.el.toast) {
        this.el.toast.classList?.remove("show");
      }
    }

    for (let i = this.damageNumbers.length - 1; i >= 0; i--) {
      this.damageNumbers[i].age += dt;
      if (this.damageNumbers[i].age >= this.damageNumbers[i].duration) {
        this.damageNumbers.splice(i, 1);
      }
    }

    const setBar = (dom, val, max) => {
      if (!dom?.style) return;
      const pct = Math.max(0, Math.min(100, (val / Math.max(1e-4, max)) * 100));
      dom.style.width = `${pct.toFixed(1)}%`;
    };
    if (player) {
      setBar(this.el.playerHp, player.hp ?? 0, player.maxHp ?? 100);
      setBar(this.el.playerMp, player.mp ?? 0, player.maxMp ?? 100);
      setBar(this.el.playerStamina, player.stamina ?? 0, player.maxStamina ?? 100);
    }
    if (boss) {
      setBar(this.el.bossHp, boss.hp ?? 0, boss.maxHp ?? 100);
      if (boss.poise != null) setBar(this.el.bossPoise, boss.poise, boss.maxPoise ?? 100);
    }

    let lockProjected = null;
    if (lockTarget && camera) {
      lockProjected = projectWorldToScreen(lockTarget, camera, width, height);
      if (this.el.lockMarker?.style) {
        this.el.lockMarker.style.display = lockProjected.visible ? "block" : "none";
        if (lockProjected.visible) {
          this.el.lockMarker.style.left = `${lockProjected.x.toFixed(1)}px`;
          this.el.lockMarker.style.top = `${lockProjected.y.toFixed(1)}px`;
        }
      }
    } else if (this.el.lockMarker?.style) {
      this.el.lockMarker.style.display = "none";
    }

    return { lockProjected, activeToast: this.toast.remaining > 0 ? this.toast.text : null };
  }

  _syncSlotDom(slot) {
    const container = this.el.skillsContainer;
    if (!container || typeof document === "undefined") return;
    let node = container.querySelector(`[data-slot-id="${slot.id}"]`);
    if (!node) {
      node = document.createElement("div");
      node.className = "slot";
      node.dataset.slotId = slot.id;
      node.style.order = String(slot.order);
      node.innerHTML = `<span class="k"></span><span class="l"></span><span class="cd"></span>`;
      container.appendChild(node);
    }
    const k = node.querySelector(".k");
    const l = node.querySelector(".l");
    const cd = node.querySelector(".cd");
    if (k) k.textContent = slot.key;
    if (l) l.textContent = slot.label;
    if (cd) cd.textContent = slot.cd > 0.05 ? slot.cd.toFixed(1) : "";
    node.classList.toggle("active", !!slot.active);
    node.classList.toggle("disabled", !!slot.disabled);
    node.classList.toggle("cooling", slot.cd > 0.05);
  }

  sortedSlots() {
    return [...this.slots.values()].sort((a, b) => a.order - b.order);
  }

  dispose() {
    for (const off of this._unsubs) off?.();
    this._unsubs.length = 0;
  }
}
