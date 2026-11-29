// Unified render-agnostic move-hint & time-dilation coaching core shared across 3D and 2D games.
// Supports sequenced preparation keys, held inputs (timed or predicate-driven), modifier chords,
// input cooldown gaps, decisive timing windows (PERFECT/GREAT/GOOD/MISS), background result watching,
// combo tracking, Link-Time slow-motion with pre-window speed recovery, and customizable UI labels.

export const DEFAULT_GLYPHS = {
  ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓",
  KeyW: "W", KeyA: "A", KeyS: "S", KeyD: "D",
  Space: "Space", Mouse0: "LMB", Mouse2: "RMB", Mouse1: "MMB",
  ShiftLeft: "Shift", KeyR: "R", KeyV: "V", KeyQ: "Q", KeyF: "F",
  KeyZ: "Z", KeyX: "X", KeyC: "C", KeyB: "B", KeyE: "E", KeyG: "G", KeyI: "I", KeyU: "U",
  Digit1: "1", Digit2: "2", Digit4: "4",
};

export const DEFAULT_COACH_COLORS = {
  PERFECT: "#ffe08a",
  GREAT: "#9fe7ff",
  GOOD: "#b8f0a0",
  MISS: "#ff6b6b",
  WRONG: "#ff6b6b",
  gold: "#d4af6a",
  goldBright: "#ffd280",
  ink: "rgba(6, 6, 10, 0.84)",
  dim: "#8d8a80",
  text: "#f1ede2",
};

export const COACH_TIMING = {
  PERFECT_FRACTION: 0.30,
  GREAT_FRACTION: 0.65,
  PERFECT_FLOOR: 0.034, // ~2 frames at 60 Hz
  EDGE_SLACK: 1e-6,
  RESULT_TIME: 1.1,
  POP_TIME: 0.75,
  CAPTION_TIME: 3.2,
  LINK: { scale: 0.25, real: 1.6, ease: 0.15, clear: 0.2 },
};

const DEFAULT_LABELS = {
  defaultTarget: "Target",
  wrongKey: "WRONG",
  dodged: "DODGED",
  hitTaken: "HIT",
  counterHits: (n) => ` · HIT x${n}`,
  punishHits: (n) => `HIT x${n}`,
  punishDamage: (dmg) => `PUNISHED (-${Math.round(dmg)})`,
  punishMissed: "MISSED",
  summaryTitle: "Coach Summary",
  summaryWrong: (n) => ` · Wrong ${n}`,
  summaryBody: ({ rate, dodged, dodges, punishHits, maxCombo }) =>
    `Dodge rate <b>${rate}%</b> (${dodged}/${dodges}) · Punish hits <b>${punishHits}</b> · Max combo <b>x${maxCombo}</b>`,
};

const DEFAULT_ACTION_KEYS = new Set([
  "Space", "Mouse0", "Mouse2", "KeyV", "Digit1", "Digit2", "Digit4", "KeyF", "KeyR",
  "KeyZ", "KeyX", "KeyC", "KeyB", "KeyA", "KeyN", "KeyE", "KeyG", "KeyU",
]);

const SIDE_ARROWS = new Set(["ArrowLeft", "ArrowRight"]);
const NO_KEYS = [];

export function defaultGlyph(code, glyphs = DEFAULT_GLYPHS) {
  return glyphs[code] || String(code || "").replace(/^Key|^Digit/, "");
}

export function gradeTiming(step, t) {
  const { EDGE_SLACK, PERFECT_FLOOR, PERFECT_FRACTION, GREAT_FRACTION } = COACH_TIMING;
  if (t < step.early - EDGE_SLACK || t > step.late + EDGE_SLACK) return "MISS";
  const d = t - step.at;
  const half = d < 0 ? step.at - step.early : step.late - step.at;
  const a = Math.abs(d);
  if (a <= Math.max(PERFECT_FLOOR, half * PERFECT_FRACTION)) return "PERFECT";
  if (a <= half * GREAT_FRACTION) return "GREAT";
  return "GOOD";
}

export class CoachEngine {
  /**
   * @param {object} opts
   * @param {() => number} opts.now              Current simulated world time (seconds)
   * @param {() => boolean} opts.isPlaying       True when gameplay is actively running
   * @param {() => number} opts.playerHp         Current player HP
   * @param {() => number} [opts.targetHp]       Current boss/target HP (can be overridden by script.targetHp)
   * @param {(ctx) => object} [opts.createScript] Factory returning `{ update(dt), name?, targetHp?, reset? }`
   * @param {boolean} [opts.enabled=true]
   * @param {boolean} [opts.linkTime=true]
   * @param {Record<string,string>} [opts.aliases] Optional key code aliases (e.g. KeyW -> ArrowUp)
   * @param {Set<string>} [opts.actionKeys]      Keys penalized as wrong inputs when pressed out of turn
   * @param {Record<string,string>} [opts.glyphs]
   * @param {object} [opts.labels]               Localized text overrides
   * @param {boolean} [opts.countDamageAsAmount=false] When true, punish verdict shows damage dealt instead of hit count
   * @param {object} [opts.extraCtx]             Extra properties merged onto the script context (e.g. `{ api }`)
   */
  constructor(opts) {
    this.opts = opts;
    this.enabled = opts.enabled !== undefined ? !!opts.enabled : true;
    this.linkTimeEnabled = (opts.linkTime ?? opts.slowMo) !== false;
    this.aliases = opts.aliases || {};
    this.glyphs = { ...DEFAULT_GLYPHS, ...(opts.glyphs || {}) };
    this.labels = { ...DEFAULT_LABELS, ...(opts.labels || {}) };
    this.actionKeys = opts.actionKeys || DEFAULT_ACTION_KEYS;
    this.countDamageAsAmount = !!opts.countDamageAsAmount;

    this.held = new Set();
    this.announced = new Set();
    this.history = [];
    this.watching = [];
    this.clock = 0;
    this.simClock = 0;
    if (!opts.now) opts.now = () => this.simClock;
    if (!opts.isPlaying) opts.isPlaying = () => true;

    const self = this;
    this.ctx = {
      ...(opts.extraCtx || {}),
      get now() { return opts.now(); },
      get current() { return self.prompt; },
      show: (def) => this.show(def),
      end: (p) => { if (!p || p === this.prompt) this.finish(false, p || this.prompt); },
      announce: (move) => this.announce(move),
      glyph: (code) => this.glyph(code),
      isHeld: (code) => this.held.has(this.aliases[code] || code),
    };

    this.script = opts.createScript ? opts.createScript(this.ctx) || {} : {};
    this.targetName = this.script.name || this.labels.defaultTarget;
    this.reset();
  }

  get active() { return this.enabled; }
  set active(on) { this.setEnabled(on); }
  get linkTime() { return this.linkTimeEnabled; }
  set linkTime(on) {
    this.linkTimeEnabled = !!on;
    if (!this.linkTimeEnabled) { this.link = null; this.linkScale = 1; }
  }

  glyph(code) {
    return defaultGlyph(code, this.glyphs);
  }

  readTargetHp() {
    if (this.script.targetHp) return this.script.targetHp();
    return this.opts.targetHp?.() ?? 0;
  }

  reset() {
    this.stats = {
      PERFECT: 0, GREAT: 0, GOOD: 0, MISS: 0, wrong: 0,
      dodges: 0, dodged: 0, punishes: 0, punishHits: 0,
      hitsTaken: 0, unpromptedHits: 0, maxCombo: 0, kinds: {},
    };
    this.combo = 0;
    this.prompt = null;
    this.promptSerial = 0;
    this.watching = [];
    this.finished = null;
    this.pops = [];
    this.history = [];
    this.caption = null;
    this.link = null;
    this.linkScale = 1;
    this.announced.clear();
    this.lastPlayerHp = this.opts.playerHp?.() ?? 0;
    this.lastTargetHp = this.readTargetHp();
    this.script.reset?.();
  }

  /** Hot-swaps the active encounter coach script (`(ctx) => script` or `{ name?, script: (ctx) => script }`). */
  setEncounter(specOrFactory) {
    const createFn = typeof specOrFactory === "function" ? specOrFactory : specOrFactory?.script;
    const explicitName = typeof specOrFactory === "object" ? specOrFactory?.name : null;
    this.script = createFn ? createFn(this.ctx) || {} : {};
    this.targetName = explicitName || this.script.name || this.labels.defaultTarget;
    this.reset();
    return this;
  }

  loadEncounter(specOrFactory) {
    return this.setEncounter(specOrFactory);
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) {
      if (this.prompt) this.finish(true);
      this.watching = [];
      this.link = null;
      this.linkScale = 1;
      this.caption = null;
    }
    this.lastPlayerHp = this.opts.playerHp?.() ?? 0;
    this.lastTargetHp = this.readTargetHp();
    return this.enabled;
  }

  toggle() {
    return this.setEnabled(!this.enabled);
  }

  /** Advances the real-time animation clock (even while paused). */
  tick(rawDt) {
    this.clock += rawDt;
    this.pops = this.pops.filter((x) => this.clock - x.born < COACH_TIMING.POP_TIME);
    if (this.caption && this.clock - this.caption.born >= COACH_TIMING.CAPTION_TIME) this.caption = null;
    if (this.finished && this.clock - this.finished.endedClock >= COACH_TIMING.RESULT_TIME) this.finished = null;
  }

  kindStats(kind) {
    return (this.stats.kinds[kind] ||= { seen: 0, dodged: 0, hit: 0, punishHits: 0 });
  }

  pushPop(text, kind) {
    const color = DEFAULT_COACH_COLORS[kind] || DEFAULT_COACH_COLORS.gold;
    this.pops.push({ text, kind, color, born: this.clock });
    if (this.pops.length > 4) this.pops.shift();
  }

  breakCombo() { this.combo = 0; }

  addCombo(n = 1) {
    this.combo += n;
    if (this.combo > this.stats.maxCombo) this.stats.maxCombo = this.combo;
  }

  recordHistory(p, step, grade) {
    const key = Array.isArray(step.key) ? step.key[0] : step.key;
    this.history.push({
      t: +this.opts.now().toFixed(3),
      kind: p.kind,
      title: p.title,
      key,
      grade,
      delta: step.timed && step.pressAt >= 0 ? +(step.pressAt - step.at).toFixed(3) : null,
    });
    if (this.history.length > 200) this.history.shift();
  }

  judge(step, g, p = this.prompt) {
    step.grade = g;
    if (p) this.recordHistory(p, step, g);
    this.stats[g] = (this.stats[g] || 0) + 1;
    if (g === "MISS") this.breakCombo();
    else this.addCombo();
    this.pushPop(g, g);
  }

  announce(move) {
    if (!this.enabled || !move || this.announced.has(move.key)) return;
    this.announced.add(move.key);
    this.caption = { name: move.name, intro: move.intro || "", born: this.clock, lines: null };
    if (this.linkTimeEnabled && move.slow !== false) {
      this.link = { age: 0 };
    }
  }

  /**
   * Computes the slow-motion speed factor for the upcoming simulated frame.
   * Eases in and out over LINK.ease and always speeds back to 1.0x at least LINK.clear seconds
   * before the next decisive timing window opens.
   */
  timeScale(rawDt) {
    const { LINK } = COACH_TIMING;
    if (!this.enabled || !this.link || !this.opts.isPlaying()) return (this.linkScale = 1);
    const age = this.link.age;
    if (age >= LINK.real) {
      this.link = null;
      return (this.linkScale = 1);
    }
    this.link.age += rawDt;
    const ease = Math.max(0, Math.min(1, age / LINK.ease, (LINK.real - age) / LINK.ease));
    let scale = 1 - (1 - LINK.scale) * ease;
    const step = this.prompt?.steps.find((s, i) => i >= this.prompt.index && s.timed && s.status === "pending");
    if (step) {
      const room = step.early - LINK.clear - this.opts.now();
      if (room <= rawDt * scale) {
        this.link = null;
        return (this.linkScale = 1);
      }
      scale = Math.max(scale, 1 - room / LINK.clear);
    }
    return (this.linkScale = Math.max(0.15, Math.min(1, scale)));
  }

  show(def) {
    if (!this.enabled || !def) return null;
    if (this.prompt) {
      const prev = this.prompt;
      this.prompt = null;
      if (prev.index > 0 || !prev.steps.length || prev.damaged) this.watching.push(prev);
      else this.kindStats(prev.kind).seen--;
    }
    const now = this.opts.now();
    this.prompt = {
      type: "dodge",
      result: true,
      hint: "",
      kind: "move",
      title: "",
      ...def,
      id: ++this.promptSerial,
      shownAt: now,
      bornWorld: now,
      index: 0,
      damaged: false,
      hits: 0,
      dealtDamage: 0,
      steps: (def.steps || []).map((s) => ({
        ...s,
        timed: s.at !== undefined,
        status: "pending",
        grade: null,
        pressAt: -1,
        holding: false,
        release: false,
      })),
    };
    this.kindStats(this.prompt.kind).seen++;
    return this.prompt;
  }

  nextStep(p = this.prompt) {
    return p && p.index < p.steps.length ? p.steps[p.index] : null;
  }

  stepDeadline(step, p = this.prompt) {
    if (step.timed) return step.late;
    if (step.deadline !== undefined) return step.deadline;
    const timed = p.steps.find((s, i) => i > p.index && s.timed);
    return timed ? timed.late : Infinity;
  }

  isPromptOver(p, now) {
    if (p.isOver) return p.isOver();
    if (p.endsAt != null) return now >= p.endsAt;
    return p.index >= p.steps.length && now - Math.max(...p.steps.map((s) => s.pressAt), p.shownAt) > 0.35;
  }

  finish(replaced = false, p = this.prompt) {
    if (p === this.prompt) this.prompt = null;
    if (!p) return;
    const k = this.kindStats(p.kind);
    const now = this.opts.now();
    for (let i = p.index; i < p.steps.length && !replaced; i++) {
      const s = p.steps[i];
      if (s.status !== "pending") continue;
      if (now > this.stepDeadline(s, p) + COACH_TIMING.EDGE_SLACK) {
        s.status = "missed";
        if (s.timed) this.judge(s, "MISS", p);
        else { this.stats.MISS++; this.breakCombo(); this.recordHistory(p, s, "MISS"); }
      } else {
        s.status = "dropped";
      }
    }
    if (p.result !== false) {
      if (p.type === "dodge") {
        this.stats.dodges++;
        if (p.damaged) k.hit++;
        else { this.stats.dodged++; k.dodged++; }
        p.outcome = p.damaged ? this.labels.hitTaken : this.labels.dodged;
        if (p.counter) {
          k.punishHits += p.hits;
          if (p.hits) p.outcome += this.labels.counterHits(p.hits);
        }
      } else if (p.type === "punish") {
        this.stats.punishes++;
        k.punishHits += p.hits;
        if (this.countDamageAsAmount) {
          p.outcome = p.dealtDamage > 0 ? this.labels.punishDamage(p.dealtDamage) : this.labels.punishMissed;
        } else {
          p.outcome = p.hits ? this.labels.punishHits(p.hits) : this.labels.punishMissed;
        }
      }
    }
    p.endedAt = now;
    p.endedClock = this.clock;
    this.finished = p;
  }

  onKey(rawCode, down) {
    const code = this.aliases[rawCode] || rawCode;
    if (down) this.held.add(code);
    else this.held.delete(code);
    if (!this.enabled || !this.prompt || !this.opts.isPlaying()) return;
    const now = this.opts.now();
    if (!down) {
      for (const s of this.prompt.steps) {
        const expected = Array.isArray(s.key) ? s.key : [s.key];
        if (s.holding && expected.includes(code)) s.holding = false;
      }
      return;
    }
    const step = this.nextStep();
    const prev = this.prompt.index ? this.prompt.steps[this.prompt.index - 1] : null;
    const waiting = step && prev && (
      (step.gap && now - prev.pressAt < step.gap) ||
      (prev.hold === true && prev.holding && !prev.concurrent)
    );
    const matchesKey = (s, c) => (Array.isArray(s.key) ? s.key.includes(c) : s.key === c);
    if (step && !waiting && matchesKey(step, code) && (!step.mod || this.held.has(step.mod))) {
      if (step.timed && now < step.early - 0.15) return;
      step.pressAt = now;
      step.status = "done";
      if (step.hold) step.holding = true;
      if (step.timed) this.judge(step, gradeTiming(step, now));
      else if (step.gradeUntimed) this.judge(step, "GOOD");
      this.prompt.index++;
      return;
    }
    if (this.prompt.steps.some((s, i) => i < this.prompt.index && matchesKey(s, code))) return;
    const wrong =
      this.actionKeys.has(code) ||
      (step && !Array.isArray(step.key) && SIDE_ARROWS.has(step.key) && SIDE_ARROWS.has(code));
    if (step && wrong && step.strict !== false) {
      this.stats.wrong++;
      this.breakCombo();
      step.wrongAt = this.clock;
      this.history.push({ t: +now.toFixed(3), kind: this.prompt.kind, title: this.prompt.title, key: code, grade: "WRONG", delta: null });
      if (this.history.length > 200) this.history.shift();
      this.pushPop(this.labels.wrongKey, "WRONG");
    }
  }

  update(simDt, rawDt = null) {
    if (rawDt != null) this.tick(rawDt);
    if (typeof simDt === "number" && simDt > 0) this.simClock += simDt;
    if (!this.enabled || !this.opts.isPlaying()) return;
    const now = this.opts.now();
    const php = this.opts.playerHp?.() ?? this.lastPlayerHp;
    if (php < this.lastPlayerHp) {
      this.stats.hitsTaken++;
      if (this.prompt) this.prompt.damaged = true;
      for (const w of this.watching) w.damaged = true;
      if (!this.prompt && !this.watching.length) {
        if (this.finished && now - this.finished.endedAt < 0.05) this.finished.damaged = true;
        else this.stats.unpromptedHits++;
      }
      this.breakCombo();
    }
    this.lastPlayerHp = php;

    const thp = this.readTargetHp();
    if (thp < this.lastTargetHp) {
      const dealt = this.lastTargetHp - thp;
      const counts = (q) => q && (q.type === "punish" || q.counter);
      const punish = counts(this.prompt) ? this.prompt : this.watching.find(counts);
      if (punish) {
        punish.hits++;
        punish.dealtDamage += dealt;
        this.stats.punishHits++;
        this.addCombo();
      }
    }
    this.lastTargetHp = thp;

    this.script.update?.(simDt);

    for (const w of this.watching.slice()) {
      if (this.isPromptOver(w, now)) {
        this.watching.splice(this.watching.indexOf(w), 1);
        this.finish(true, w);
      }
    }
    if (!this.prompt) return;

    for (const s of this.prompt.steps) {
      if (!s.holding) continue;
      if (s.hold === true ? s.until?.() : now - s.pressAt >= s.hold) {
        s.holding = false;
        s.release = true;
      }
    }
    for (let step = this.nextStep(); step && now > this.stepDeadline(step) + COACH_TIMING.EDGE_SLACK; step = this.nextStep()) {
      step.status = "missed";
      if (step.timed) this.judge(step, "MISS");
      else {
        this.stats.MISS++;
        this.breakCombo();
        this.pushPop("MISS", "MISS");
        this.recordHistory(this.prompt, step, "MISS");
      }
      this.prompt.index++;
    }
    if (this.isPromptOver(this.prompt, now)) this.finish();
  }

  cueKeys() {
    const s = this.enabled && this.prompt ? this.prompt.steps[this.prompt.index] : null;
    if (!s) return NO_KEYS;
    if (!s.cue) {
      const k = Array.isArray(s.key) ? s.key[0] : s.key;
      s.cue = s.mod ? [s.mod, k] : [k];
    }
    return s.cue;
  }

  view() {
    const p = this.prompt;
    return {
      active: this.enabled,
      combo: this.combo,
      stats: JSON.parse(JSON.stringify(this.stats)),
      prompt: p && {
        id: p.id, kind: p.kind, title: p.title, type: p.type, index: p.index,
        damaged: p.damaged, hits: p.hits, leastDamage: !!p.leastDamage,
        steps: p.steps.map((s) => ({
          key: s.key, mod: s.mod || null, label: s.label, hold: s.hold || 0, gap: s.gap || 0,
          concurrent: !!s.concurrent, pressAt: s.pressAt, timed: s.timed, at: s.at, early: s.early,
          late: s.late, deadline: s.deadline, status: s.status, grade: s.grade, holding: s.holding, release: s.release,
        })),
      },
      finished: this.finished && {
        id: this.finished.id, kind: this.finished.kind, outcome: this.finished.outcome || null, endedAt: this.finished.endedAt,
      },
      history: this.history.slice(-40),
      caption: this.caption && { name: this.caption.name, intro: this.caption.intro },
      announced: [...this.announced],
      linkTime: this.linkTimeEnabled,
      timeScale: this.linkScale,
    };
  }

  summaryHtml() {
    const s = this.stats;
    const judged = s.PERFECT + s.GREAT + s.GOOD + s.MISS;
    if (!judged && !s.dodges && !s.punishes) return "";
    const rate = s.dodges ? Math.round((s.dodged / s.dodges) * 100) : 0;
    return (
      `<div class="coach-summary"><b>${this.labels.summaryTitle}</b><br/>` +
      `<span class="g-perfect">PERFECT ${s.PERFECT}</span> · <span class="g-great">GREAT ${s.GREAT}</span> · ` +
      `<span class="g-good">GOOD ${s.GOOD}</span> · <span class="g-miss">MISS ${s.MISS}</span>` +
      (s.wrong ? this.labels.summaryWrong(s.wrong) : "") + "<br/>" +
      this.labels.summaryBody({ rate, dodged: s.dodged, dodges: s.dodges, punishHits: s.punishHits, maxCombo: s.maxCombo }) +
      `</div>`
    );
  }

  snapshot() {
    return {
      enabled: this.enabled,
      targetName: this.targetName,
      combo: this.combo,
      slowScale: this.linkScale,
      caption: this.caption,
      prompt: this.prompt,
      finished: this.finished,
      pops: this.pops,
      stats: { ...this.stats },
      now: this.opts.now(),
      clock: this.clock,
    };
  }
}
