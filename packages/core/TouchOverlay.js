// Mobile touch overlay: floating left joystick, drag-to-look surface, and declarative [data-code] buttons
// feeding straight into Input. Supports safe-area inset layout, hold-to-sprint latching, and portrait pause checks.
export function detectTouchMode() {
  if (typeof window === "undefined") return false;
  const q = new URLSearchParams(location.search).get("touch");
  return q != null ? q !== "0" : matchMedia("(pointer: coarse)").matches;
}

const STICK_ZONE = 0.42;
const STICK_R = 52;
const DEAD = 0.12;
const LOOK = 3;
const SPRINT_HOLD = 250;
const HIT_PAD = 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class TouchOverlay {
  constructor(input, opts = {}) {
    this.input = input;
    this.rootSelector = opts.rootSelector ?? "#touch";
    this.hudSelector = opts.hudSelector ?? "#hud";
    this.sprintCode = opts.sprintCode ?? "ShiftLeft";
    this.layoutFn = opts.layout ?? null;
    this.el = document.querySelector(this.rootSelector);
    if (!this.el) return;
    this.stick = this.el.querySelector("#t-stick");
    this.knob = this.stick?.querySelector(".knob");
    this.ptrs = new Map();
    this.stickId = null;
    this.out = 0;
    this.base = { x: 0, y: 0 };
    this.idle = { x: 0, y: 0 };
    this.u = 1;
    this.dodgeHeld = false;
    this.sprint = false;

    this.safe = document.body.appendChild(document.createElement("div"));
    this.safe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;" +
      "inset:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
    this.portraitQuery = matchMedia("(orientation: portrait)");
    document.body.classList.add("touch");
    if (!document.fullscreenEnabled) this.el.querySelector("[data-action=fullscreen]")?.remove();

    this.el.addEventListener("pointerdown", (e) => this.down(e));
    addEventListener("pointermove", (e) => this.move(e));
    addEventListener("pointerup", (e) => this.up(e.pointerId, true));
    addEventListener("pointercancel", (e) => this.up(e.pointerId, false));
    for (const t of ["touchstart", "touchmove"]) this.el.addEventListener(t, (e) => e.preventDefault(), { passive: false });
    this.el.addEventListener("contextmenu", (e) => e.preventDefault());
    addEventListener("resize", () => this.layout());
    addEventListener("blur", () => this.releaseAll());
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.releaseAll(); });
    this.portraitQuery.addEventListener("change", () => this.releaseAll());
    this.layout();
  }

  get portrait() { return this.portraitQuery?.matches ?? false; }

  down(e) {
    e.preventDefault();
    const id = e.pointerId, x = e.clientX, y = e.clientY;
    if (this.ptrs.has(id)) return;
    const btn = this.hit(x, y);
    let p;
    if (btn) p = this.press(btn);
    else if (this.stickId == null && this.stick && x < innerWidth * STICK_ZONE) {
      p = { kind: "stick" };
      this.stickId = id;
      this.stickStart(x, y);
    } else p = { kind: "look", x, y };
    this.ptrs.set(id, p);
  }

  move(e) {
    const p = this.ptrs.get(e.pointerId);
    if (!p) return;
    if (p.kind === "stick") this.stickMove(e.clientX, e.clientY);
    else if (p.kind === "look") {
      this.input.look((e.clientX - p.x) * LOOK, (e.clientY - p.y) * LOOK);
      p.x = e.clientX;
      p.y = e.clientY;
    }
  }

  up(id, released) {
    const p = this.ptrs.get(id);
    if (!p) return;
    this.ptrs.delete(id);
    if (p.kind === "stick") { this.stickId = null; this.stickEnd(); return; }
    if (p.kind !== "btn") return;
    p.el.classList.remove("pressed");
    for (const c of p.codes) this.input.up(c);
    if (p.dodge) { clearTimeout(p.timer); this.dodgeHeld = false; this.syncSprint(); }
    if (released && p.el.dataset.action === "fullscreen") this.toggleFullscreen();
  }

  releaseAll() {
    if (!this.ptrs) return;
    for (const id of [...this.ptrs.keys()]) this.up(id, false);
    this.setSprint(false);
  }

  hit(x, y) {
    let best = null, bestD = Infinity;
    const nodes = document.querySelectorAll(`${this.hudSelector} [data-code], ${this.hudSelector} [data-action]`);
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      if (x < r.left - HIT_PAD || x > r.right + HIT_PAD || y < r.top - HIT_PAD || y > r.bottom + HIT_PAD) continue;
      const d = Math.hypot(x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2);
      if (d < bestD) { best = el; bestD = d; }
    }
    return best;
  }

  press(el) {
    el.classList.add("pressed");
    const p = {
      kind: "btn",
      el,
      codes: (el.dataset.code || "").split(" ").filter(Boolean),
      dodge: "sprint" in el.dataset,
      timer: 0,
    };
    for (const c of p.codes) this.input.down(c);
    if (p.dodge) {
      this.dodgeHeld = true;
      p.timer = setTimeout(() => this.setSprint(true), SPRINT_HOLD);
    }
    return p;
  }

  syncSprint() { if (this.sprint && !this.dodgeHeld && !this.out) this.setSprint(false); }

  setSprint(on) {
    if (on === this.sprint) return;
    this.sprint = on;
    if (on) this.input.down(this.sprintCode); else this.input.up(this.sprintCode);
    this.stick?.classList.toggle("sprint", on);
  }

  stickStart(x, y) {
    const R = STICK_R * this.u, s = this.safeRect();
    this.base.x = clamp(x, s.left + R, innerWidth * STICK_ZONE);
    this.base.y = clamp(y, s.top + R, s.bottom - R);
    this.stick.classList.add("active");
    this.stickMove(x, y);
  }

  stickMove(x, y) {
    const R = STICK_R * this.u;
    let dx = x - this.base.x, dy = y - this.base.y, d = Math.hypot(dx, dy);
    if (d > R) {
      this.base.x += dx * (1 - R / d);
      this.base.y += dy * (1 - R / d);
      dx *= R / d; dy *= R / d; d = R;
    }
    const m = d / R;
    this.out = m < DEAD ? 0 : (m - DEAD) / (1 - DEAD);
    if (this.out) this.input.setStick((dx / d) * this.out, (-dy / d) * this.out);
    else { this.input.setStick(0, 0); this.syncSprint(); }
    this.draw(dx, dy);
  }

  stickEnd() {
    this.out = 0;
    this.input.setStick(0, 0);
    this.base.x = this.idle.x;
    this.base.y = this.idle.y;
    this.stick.classList.remove("active");
    this.draw(0, 0);
    this.syncSprint();
  }

  draw(dx, dy) {
    if (!this.stick) return;
    this.stick.style.left = `${this.base.x}px`;
    this.stick.style.top = `${this.base.y}px`;
    if (this.knob) this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  safeRect() {
    const r = this.safe.getBoundingClientRect();
    return {
      left: Math.max(r.left, 12),
      top: Math.max(r.top, 10),
      right: Math.min(r.right, innerWidth - 12),
      bottom: Math.min(r.bottom, innerHeight - 10),
    };
  }

  layout() {
    if (!this.el) return;
    const u = (this.u = clamp(Math.min(innerWidth, innerHeight) / 400, 0.8, 1.5));
    document.documentElement.style.setProperty("--u", u.toFixed(3));
    const s = this.safeRect();
    if (this.layoutFn) {
      this.layoutFn(this, s, u);
    } else {
      const cx = s.right - 58 * u, cy = s.bottom - 58 * u;
      const put = (el, deg, r) => {
        if (!el) return;
        const a = (deg * Math.PI) / 180;
        el.style.left = `${cx + Math.cos(a) * r * u}px`;
        el.style.top = `${cy - Math.sin(a) * r * u}px`;
      };
      const $ = (q) => document.querySelector(q);
      put($("#t-light"), 0, 0);
      put($("#t-heavy"), 180, 100);
      put($("#t-item"), 135, 100);
      put($("#t-dodge"), 90, 100);
      const slots = document.querySelectorAll("#skills .slot");
      slots.forEach((el, i) => put(el, 180 - (90 * i) / Math.max(1, slots.length - 1), 176));
      put($("#t-lock"), 90, 246);
    }
    this.idle.x = s.left + 96 * u;
    this.idle.y = s.bottom - 96 * u;
    if (this.stickId == null) {
      this.base.x = this.idle.x;
      this.base.y = this.idle.y;
      this.draw(0, 0);
    }
  }

  async enterFullscreen() {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.({ navigationUI: "hide" });
      await screen.orientation?.lock?.("landscape");
    } catch { /* unsupported */ }
  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else this.enterFullscreen();
  }
}
