// 3a.js — Coach ESM Bundle
// packages/coach/CoachEngine.js
var DEFAULT_GLYPHS = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  KeyW: "W",
  KeyA: "A",
  KeyS: "S",
  KeyD: "D",
  Space: "Space",
  Mouse0: "LMB",
  Mouse2: "RMB",
  Mouse1: "MMB",
  ShiftLeft: "Shift",
  KeyR: "R",
  KeyV: "V",
  KeyQ: "Q",
  KeyF: "F",
  KeyZ: "Z",
  KeyX: "X",
  KeyC: "C",
  KeyB: "B",
  KeyE: "E",
  KeyG: "G",
  KeyI: "I",
  KeyU: "U",
  Digit1: "1",
  Digit2: "2",
  Digit4: "4"
};
var DEFAULT_COACH_COLORS = {
  PERFECT: "#ffe08a",
  GREAT: "#9fe7ff",
  GOOD: "#b8f0a0",
  MISS: "#ff6b6b",
  WRONG: "#ff6b6b",
  gold: "#d4af6a",
  goldBright: "#ffd280",
  ink: "rgba(6, 6, 10, 0.84)",
  dim: "#8d8a80",
  text: "#f1ede2"
};
var COACH_TIMING = {
  PERFECT_FRACTION: 0.3,
  GREAT_FRACTION: 0.65,
  PERFECT_FLOOR: 0.034,
  EDGE_SLACK: 0.000001,
  RESULT_TIME: 1.1,
  POP_TIME: 0.75,
  CAPTION_TIME: 3.2,
  LINK: { scale: 0.25, real: 1.6, ease: 0.15, clear: 0.2 }
};
var DEFAULT_LABELS = {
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
  summaryBody: ({ rate, dodged, dodges, punishHits, maxCombo }) => `Dodge rate <b>${rate}%</b> (${dodged}/${dodges}) · Punish hits <b>${punishHits}</b> · Max combo <b>x${maxCombo}</b>`
};
var DEFAULT_ACTION_KEYS = new Set([
  "Space",
  "Mouse0",
  "Mouse2",
  "KeyV",
  "Digit1",
  "Digit2",
  "Digit4",
  "KeyF",
  "KeyR",
  "KeyZ",
  "KeyX",
  "KeyC",
  "KeyB",
  "KeyA",
  "KeyN",
  "KeyE",
  "KeyG",
  "KeyU"
]);
var SIDE_ARROWS = new Set(["ArrowLeft", "ArrowRight"]);
var NO_KEYS = [];
function defaultGlyph(code, glyphs = DEFAULT_GLYPHS) {
  return glyphs[code] || String(code || "").replace(/^Key|^Digit/, "");
}
function gradeTiming(step, t) {
  const { EDGE_SLACK, PERFECT_FLOOR, PERFECT_FRACTION, GREAT_FRACTION } = COACH_TIMING;
  if (t < step.early - EDGE_SLACK || t > step.late + EDGE_SLACK)
    return "MISS";
  const d = t - step.at;
  const half = d < 0 ? step.at - step.early : step.late - step.at;
  const a = Math.abs(d);
  if (a <= Math.max(PERFECT_FLOOR, half * PERFECT_FRACTION))
    return "PERFECT";
  if (a <= half * GREAT_FRACTION)
    return "GREAT";
  return "GOOD";
}

class CoachEngine {
  constructor(opts) {
    this.opts = opts;
    this.enabled = opts.enabled !== undefined ? !!opts.enabled : true;
    this.linkTimeEnabled = (opts.linkTime ?? opts.slowMo) !== false;
    this.aliases = opts.aliases || {};
    this.glyphs = { ...DEFAULT_GLYPHS, ...opts.glyphs || {} };
    this.labels = { ...DEFAULT_LABELS, ...opts.labels || {} };
    this.actionKeys = opts.actionKeys || DEFAULT_ACTION_KEYS;
    this.countDamageAsAmount = !!opts.countDamageAsAmount;
    this.held = new Set;
    this.announced = new Set;
    this.history = [];
    this.watching = [];
    this.clock = 0;
    this.simClock = 0;
    if (!opts.now)
      opts.now = () => this.simClock;
    if (!opts.isPlaying)
      opts.isPlaying = () => true;
    const self = this;
    this.ctx = {
      ...opts.extraCtx || {},
      get now() {
        return opts.now();
      },
      get current() {
        return self.prompt;
      },
      show: (def) => this.show(def),
      end: (p) => {
        if (!p || p === this.prompt)
          this.finish(false, p || this.prompt);
      },
      announce: (move) => this.announce(move),
      glyph: (code) => this.glyph(code),
      isHeld: (code) => this.held.has(this.aliases[code] || code)
    };
    this.script = opts.createScript ? opts.createScript(this.ctx) || {} : {};
    this.targetName = this.script.name || this.labels.defaultTarget;
    this.reset();
  }
  get active() {
    return this.enabled;
  }
  set active(on) {
    this.setEnabled(on);
  }
  get linkTime() {
    return this.linkTimeEnabled;
  }
  set linkTime(on) {
    this.linkTimeEnabled = !!on;
    if (!this.linkTimeEnabled) {
      this.link = null;
      this.linkScale = 1;
    }
  }
  glyph(code) {
    return defaultGlyph(code, this.glyphs);
  }
  readTargetHp() {
    if (this.script.targetHp)
      return this.script.targetHp();
    return this.opts.targetHp?.() ?? 0;
  }
  reset() {
    this.stats = {
      PERFECT: 0,
      GREAT: 0,
      GOOD: 0,
      MISS: 0,
      wrong: 0,
      dodges: 0,
      dodged: 0,
      punishes: 0,
      punishHits: 0,
      hitsTaken: 0,
      unpromptedHits: 0,
      maxCombo: 0,
      kinds: {}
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
      if (this.prompt)
        this.finish(true);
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
  tick(rawDt) {
    this.clock += rawDt;
    this.pops = this.pops.filter((x) => this.clock - x.born < COACH_TIMING.POP_TIME);
    if (this.caption && this.clock - this.caption.born >= COACH_TIMING.CAPTION_TIME)
      this.caption = null;
    if (this.finished && this.clock - this.finished.endedClock >= COACH_TIMING.RESULT_TIME)
      this.finished = null;
  }
  kindStats(kind) {
    return this.stats.kinds[kind] ||= { seen: 0, dodged: 0, hit: 0, punishHits: 0 };
  }
  pushPop(text, kind) {
    const color = DEFAULT_COACH_COLORS[kind] || DEFAULT_COACH_COLORS.gold;
    this.pops.push({ text, kind, color, born: this.clock });
    if (this.pops.length > 4)
      this.pops.shift();
  }
  breakCombo() {
    this.combo = 0;
  }
  addCombo(n = 1) {
    this.combo += n;
    if (this.combo > this.stats.maxCombo)
      this.stats.maxCombo = this.combo;
  }
  recordHistory(p, step, grade) {
    const key = Array.isArray(step.key) ? step.key[0] : step.key;
    this.history.push({
      t: +this.opts.now().toFixed(3),
      kind: p.kind,
      title: p.title,
      key,
      grade,
      delta: step.timed && step.pressAt >= 0 ? +(step.pressAt - step.at).toFixed(3) : null
    });
    if (this.history.length > 200)
      this.history.shift();
  }
  judge(step, g, p = this.prompt) {
    step.grade = g;
    if (p)
      this.recordHistory(p, step, g);
    this.stats[g] = (this.stats[g] || 0) + 1;
    if (g === "MISS")
      this.breakCombo();
    else
      this.addCombo();
    this.pushPop(g, g);
  }
  announce(move) {
    if (!this.enabled || !move || this.announced.has(move.key))
      return;
    this.announced.add(move.key);
    this.caption = { name: move.name, intro: move.intro || "", born: this.clock, lines: null };
    if (this.linkTimeEnabled && move.slow !== false) {
      this.link = { age: 0 };
    }
  }
  timeScale(rawDt) {
    const { LINK } = COACH_TIMING;
    if (!this.enabled || !this.link || !this.opts.isPlaying())
      return this.linkScale = 1;
    const age = this.link.age;
    if (age >= LINK.real) {
      this.link = null;
      return this.linkScale = 1;
    }
    this.link.age += rawDt;
    const ease = Math.max(0, Math.min(1, age / LINK.ease, (LINK.real - age) / LINK.ease));
    let scale = 1 - (1 - LINK.scale) * ease;
    const step = this.prompt?.steps.find((s, i) => i >= this.prompt.index && s.timed && s.status === "pending");
    if (step) {
      const room = step.early - LINK.clear - this.opts.now();
      if (room <= rawDt * scale) {
        this.link = null;
        return this.linkScale = 1;
      }
      scale = Math.max(scale, 1 - room / LINK.clear);
    }
    return this.linkScale = Math.max(0.15, Math.min(1, scale));
  }
  show(def) {
    if (!this.enabled || !def)
      return null;
    if (this.prompt) {
      const prev = this.prompt;
      this.prompt = null;
      if (prev.index > 0 || !prev.steps.length || prev.damaged)
        this.watching.push(prev);
      else
        this.kindStats(prev.kind).seen--;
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
        release: false
      }))
    };
    this.kindStats(this.prompt.kind).seen++;
    return this.prompt;
  }
  nextStep(p = this.prompt) {
    return p && p.index < p.steps.length ? p.steps[p.index] : null;
  }
  stepDeadline(step, p = this.prompt) {
    if (step.timed)
      return step.late;
    if (step.deadline !== undefined)
      return step.deadline;
    const timed = p.steps.find((s, i) => i > p.index && s.timed);
    return timed ? timed.late : Infinity;
  }
  isPromptOver(p, now) {
    if (p.isOver)
      return p.isOver();
    if (p.endsAt != null)
      return now >= p.endsAt;
    return p.index >= p.steps.length && now - Math.max(...p.steps.map((s) => s.pressAt), p.shownAt) > 0.35;
  }
  finish(replaced = false, p = this.prompt) {
    if (p === this.prompt)
      this.prompt = null;
    if (!p)
      return;
    const k = this.kindStats(p.kind);
    const now = this.opts.now();
    for (let i = p.index;i < p.steps.length && !replaced; i++) {
      const s = p.steps[i];
      if (s.status !== "pending")
        continue;
      if (now > this.stepDeadline(s, p) + COACH_TIMING.EDGE_SLACK) {
        s.status = "missed";
        if (s.timed)
          this.judge(s, "MISS", p);
        else {
          this.stats.MISS++;
          this.breakCombo();
          this.recordHistory(p, s, "MISS");
        }
      } else {
        s.status = "dropped";
      }
    }
    if (p.result !== false) {
      if (p.type === "dodge") {
        this.stats.dodges++;
        if (p.damaged)
          k.hit++;
        else {
          this.stats.dodged++;
          k.dodged++;
        }
        p.outcome = p.damaged ? this.labels.hitTaken : this.labels.dodged;
        if (p.counter) {
          k.punishHits += p.hits;
          if (p.hits)
            p.outcome += this.labels.counterHits(p.hits);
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
    if (down)
      this.held.add(code);
    else
      this.held.delete(code);
    if (!this.enabled || !this.prompt || !this.opts.isPlaying())
      return;
    const now = this.opts.now();
    if (!down) {
      for (const s of this.prompt.steps) {
        const expected = Array.isArray(s.key) ? s.key : [s.key];
        if (s.holding && expected.includes(code))
          s.holding = false;
      }
      return;
    }
    const step = this.nextStep();
    const prev = this.prompt.index ? this.prompt.steps[this.prompt.index - 1] : null;
    const waiting = step && prev && (step.gap && now - prev.pressAt < step.gap || prev.hold === true && prev.holding && !prev.concurrent);
    const matchesKey = (s, c) => Array.isArray(s.key) ? s.key.includes(c) : s.key === c;
    if (step && !waiting && matchesKey(step, code) && (!step.mod || this.held.has(step.mod))) {
      if (step.timed && now < step.early - 0.15)
        return;
      step.pressAt = now;
      step.status = "done";
      if (step.hold)
        step.holding = true;
      if (step.timed)
        this.judge(step, gradeTiming(step, now));
      else if (step.gradeUntimed)
        this.judge(step, "GOOD");
      this.prompt.index++;
      return;
    }
    if (this.prompt.steps.some((s, i) => i < this.prompt.index && matchesKey(s, code)))
      return;
    const wrong = this.actionKeys.has(code) || step && !Array.isArray(step.key) && SIDE_ARROWS.has(step.key) && SIDE_ARROWS.has(code);
    if (step && wrong && step.strict !== false) {
      this.stats.wrong++;
      this.breakCombo();
      step.wrongAt = this.clock;
      this.history.push({ t: +now.toFixed(3), kind: this.prompt.kind, title: this.prompt.title, key: code, grade: "WRONG", delta: null });
      if (this.history.length > 200)
        this.history.shift();
      this.pushPop(this.labels.wrongKey, "WRONG");
    }
  }
  update(simDt, rawDt = null) {
    if (rawDt != null)
      this.tick(rawDt);
    if (typeof simDt === "number" && simDt > 0)
      this.simClock += simDt;
    if (!this.enabled || !this.opts.isPlaying())
      return;
    const now = this.opts.now();
    const php = this.opts.playerHp?.() ?? this.lastPlayerHp;
    if (php < this.lastPlayerHp) {
      this.stats.hitsTaken++;
      if (this.prompt)
        this.prompt.damaged = true;
      for (const w of this.watching)
        w.damaged = true;
      if (!this.prompt && !this.watching.length) {
        if (this.finished && now - this.finished.endedAt < 0.05)
          this.finished.damaged = true;
        else
          this.stats.unpromptedHits++;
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
    if (!this.prompt)
      return;
    for (const s of this.prompt.steps) {
      if (!s.holding)
        continue;
      if (s.hold === true ? s.until?.() : now - s.pressAt >= s.hold) {
        s.holding = false;
        s.release = true;
      }
    }
    for (let step = this.nextStep();step && now > this.stepDeadline(step) + COACH_TIMING.EDGE_SLACK; step = this.nextStep()) {
      step.status = "missed";
      if (step.timed)
        this.judge(step, "MISS");
      else {
        this.stats.MISS++;
        this.breakCombo();
        this.pushPop("MISS", "MISS");
        this.recordHistory(this.prompt, step, "MISS");
      }
      this.prompt.index++;
    }
    if (this.isPromptOver(this.prompt, now))
      this.finish();
  }
  cueKeys() {
    const s = this.enabled && this.prompt ? this.prompt.steps[this.prompt.index] : null;
    if (!s)
      return NO_KEYS;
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
        id: p.id,
        kind: p.kind,
        title: p.title,
        type: p.type,
        index: p.index,
        damaged: p.damaged,
        hits: p.hits,
        leastDamage: !!p.leastDamage,
        steps: p.steps.map((s) => ({
          key: s.key,
          mod: s.mod || null,
          label: s.label,
          hold: s.hold || 0,
          gap: s.gap || 0,
          concurrent: !!s.concurrent,
          pressAt: s.pressAt,
          timed: s.timed,
          at: s.at,
          early: s.early,
          late: s.late,
          deadline: s.deadline,
          status: s.status,
          grade: s.grade,
          holding: s.holding,
          release: s.release
        }))
      },
      finished: this.finished && {
        id: this.finished.id,
        kind: this.finished.kind,
        outcome: this.finished.outcome || null,
        endedAt: this.finished.endedAt
      },
      history: this.history.slice(-40),
      caption: this.caption && { name: this.caption.name, intro: this.caption.intro },
      announced: [...this.announced],
      linkTime: this.linkTimeEnabled,
      timeScale: this.linkScale
    };
  }
  summaryHtml() {
    const s = this.stats;
    const judged = s.PERFECT + s.GREAT + s.GOOD + s.MISS;
    if (!judged && !s.dodges && !s.punishes)
      return "";
    const rate = s.dodges ? Math.round(s.dodged / s.dodges * 100) : 0;
    return `<div class="coach-summary"><b>${this.labels.summaryTitle}</b><br/>` + `<span class="g-perfect">PERFECT ${s.PERFECT}</span> · <span class="g-great">GREAT ${s.GREAT}</span> · ` + `<span class="g-good">GOOD ${s.GOOD}</span> · <span class="g-miss">MISS ${s.MISS}</span>` + (s.wrong ? this.labels.summaryWrong(s.wrong) : "") + "<br/>" + this.labels.summaryBody({ rate, dodged: s.dodged, dodges: s.dodges, punishHits: s.punishHits, maxCombo: s.maxCombo }) + `</div>`;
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
      clock: this.clock
    };
  }
}
// packages/coach/CoachOverlay.js
var DEFAULT_OVERLAY_LABELS = {
  captionTag: "MOVE BREAKDOWN",
  badge: "COACH [T]",
  idleTitle: (name) => `Watch ${name}'s telegraph...`,
  idleSlowHint: "Slow-motion active: read the startup animation",
  idleHint: "Waiting for the next move cue"
};

class CoachOverlay {
  constructor(coach, { container = document.body, labels = {} } = {}) {
    this.coach = coach;
    this.labels = { ...DEFAULT_OVERLAY_LABELS, ...labels };
    this.root = document.createElement("div");
    this.root.className = "coach-root hidden";
    this.root.innerHTML = `
      <div class="coach-caption hidden">
        <div class="coach-cap-tag"></div>
        <div class="coach-cap-name"></div>
        <div class="coach-cap-intro"></div>
      </div>
      <div class="coach-lane">
        <div class="coach-header">
          <span class="coach-badge"></span>
          <span class="coach-title"></span>
          <span class="coach-combo"></span>
        </div>
        <div class="coach-steps"></div>
        <div class="coach-track hidden">
          <div class="coach-zone"></div>
          <div class="coach-sweet"></div>
          <div class="coach-cursor"></div>
        </div>
        <div class="coach-hint"></div>
        <div class="coach-pop"></div>
      </div>
    `;
    this.injectStyle();
    container.appendChild(this.root);
    this.root.querySelector(".coach-cap-tag").textContent = this.labels.captionTag;
    this.root.querySelector(".coach-badge").textContent = this.labels.badge;
    this.elCap = this.root.querySelector(".coach-caption");
    this.elCapName = this.root.querySelector(".coach-cap-name");
    this.elCapIntro = this.root.querySelector(".coach-cap-intro");
    this.elTitle = this.root.querySelector(".coach-title");
    this.elCombo = this.root.querySelector(".coach-combo");
    this.elSteps = this.root.querySelector(".coach-steps");
    this.elTrack = this.root.querySelector(".coach-track");
    this.elZone = this.root.querySelector(".coach-zone");
    this.elSweet = this.root.querySelector(".coach-sweet");
    this.elCursor = this.root.querySelector(".coach-cursor");
    this.elHint = this.root.querySelector(".coach-hint");
    this.elPop = this.root.querySelector(".coach-pop");
  }
  injectStyle() {
    if (document.getElementById("coach-3a-style"))
      return;
    const style = document.createElement("style");
    style.id = "coach-3a-style";
    style.textContent = `
      .coach-root { position: fixed; inset: 0; pointer-events: none; z-index: 40; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #f4efe3; }
      .coach-root.hidden { display: none; }
      .coach-caption { position: fixed; top: 88px; left: 50%; transform: translateX(-50%); background: rgba(10, 9, 8, 0.78); border: 1px solid rgba(216, 180, 90, 0.55); border-radius: 6px; padding: 10px 20px; text-align: center; max-width: min(560px, 86vw); box-shadow: 0 8px 28px rgba(0,0,0,0.45); backdrop-filter: blur(4px); }
      .coach-caption.hidden { display: none; }
      .coach-cap-tag { font-size: 11px; letter-spacing: 0.16em; color: #d8b45a; margin-bottom: 4px; }
      .coach-cap-name { font-size: 20px; font-weight: 700; color: #ffe39a; }
      .coach-cap-intro { font-size: 13px; color: #e2dac8; margin-top: 4px; line-height: 1.5; }
      .coach-lane { position: fixed; left: 50%; bottom: 132px; transform: translateX(-50%); min-width: min(460px, 88vw); max-width: 92vw; background: rgba(9, 9, 12, 0.78); border: 1px solid rgba(216, 180, 90, 0.45); border-radius: 8px; padding: 10px 16px 12px; backdrop-filter: blur(4px); }
      .coach-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; font-size: 13px; }
      .coach-badge { color: #d8b45a; font-weight: 600; font-size: 12px; }
      .coach-title { font-weight: 700; color: #fff3d1; font-size: 15px; flex: 1; text-align: center; }
      .coach-combo { color: #9fe7ff; font-weight: 700; font-size: 13px; min-width: 72px; text-align: right; }
      .coach-steps { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; min-height: 36px; align-items: center; }
      .coach-step { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.06); font-size: 13px; transition: transform 0.1s; }
      .coach-step.active { border-color: #ffd280; background: rgba(216, 180, 90, 0.2); transform: scale(1.06); }
      .coach-step.done-ok { border-color: #7ee081; color: #b8f0a0; opacity: 0.72; }
      .coach-step.done-miss { border-color: #ff6b6b; color: #ff8e8e; opacity: 0.72; }
      .coach-kbd { display: inline-block; padding: 2px 7px; border-radius: 4px; background: rgba(216, 180, 90, 0.25); border: 1px solid rgba(255, 224, 138, 0.65); color: #ffe59e; font-weight: 700; font-size: 12px; }
      .coach-track { position: relative; height: 10px; background: rgba(255,255,255,0.12); border-radius: 999px; margin-top: 9px; overflow: hidden; }
      .coach-track.hidden { display: none; }
      .coach-zone { position: absolute; top: 0; bottom: 0; background: rgba(159, 231, 255, 0.32); border-radius: 999px; }
      .coach-sweet { position: absolute; top: 0; bottom: 0; width: 8px; transform: translateX(-50%); background: #ffe08a; box-shadow: 0 0 8px #ffe08a; }
      .coach-cursor { position: absolute; top: -2px; bottom: -2px; width: 4px; transform: translateX(-50%); background: #ffffff; box-shadow: 0 0 8px #ffffff; }
      .coach-hint { margin-top: 7px; font-size: 12px; color: #cfc7b4; text-align: center; min-height: 16px; }
      .coach-pop { position: absolute; right: 16px; top: -24px; font-weight: 800; font-size: 18px; letter-spacing: 0.08em; text-shadow: 0 2px 10px rgba(0,0,0,0.8); }
      .coach-pop.PERFECT { color: #ffe08a; }
      .coach-pop.GREAT { color: #9fe7ff; }
      .coach-pop.GOOD { color: #b8f0a0; }
      .coach-pop.MISS, .coach-pop.WRONG { color: #ff6b6b; }
      @media (max-width: 640px), (max-height: 440px) {
        .coach-caption { top: 38px; padding: 5px 10px; max-width: 92vw; }
        .coach-cap-tag { font-size: 9px; margin-bottom: 1px; }
        .coach-cap-name { font-size: 13px; }
        .coach-cap-intro { display: none; }
        .coach-lane { bottom: 6px; padding: 5px 10px 6px; min-width: min(280px, 94vw); max-width: 94vw; }
        .coach-header { margin-bottom: 2px; font-size: 11px; gap: 6px; }
        .coach-title { font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .coach-combo { font-size: 10.5px; min-width: 40px; }
        .coach-steps:empty { display: none; min-height: 0; }
        .coach-steps { min-height: 22px; gap: 5px; }
        .coach-step { padding: 2px 7px; font-size: 10.5px; }
        .coach-kbd { padding: 1px 5px; font-size: 10px; }
        .coach-track { height: 6px; margin-top: 4px; }
        .coach-hint { margin-top: 2px; font-size: 10px; min-height: 0; }
        .coach-pop { font-size: 13px; top: -16px; }
      }
    `;
    document.head.appendChild(style);
  }
  render() {
    const s = this.coach.snapshot();
    this.root.classList.toggle("hidden", !s.enabled);
    if (!s.enabled)
      return;
    if (s.caption) {
      this.elCap.classList.remove("hidden");
      this.elCapName.textContent = s.caption.name;
      this.elCapIntro.textContent = s.caption.intro;
    } else {
      this.elCap.classList.add("hidden");
    }
    this.elCombo.textContent = s.combo > 0 ? `${s.combo} COMBO` : "";
    const lastPop = s.pops[s.pops.length - 1];
    if (lastPop) {
      this.elPop.textContent = lastPop.text;
      this.elPop.className = `coach-pop ${lastPop.kind}`;
    } else {
      this.elPop.textContent = "";
      this.elPop.className = "coach-pop";
    }
    const p = s.prompt;
    if (p) {
      this.elTitle.textContent = p.title;
      this.elHint.textContent = p.hint;
      this.elSteps.innerHTML = p.steps.map((st, idx) => {
        const cls = st.status === "done" ? "done-ok" : st.status === "missed" ? "done-miss" : idx === p.index ? "active" : "";
        const keys = (Array.isArray(st.key) ? st.key : [st.key]).map((k) => this.coach.glyph(k)).join(" / ");
        return `<span class="coach-step ${cls}"><span class="coach-kbd">${keys}</span><span>${st.label || ""}</span></span>`;
      }).join("");
      const active = p.steps[p.index];
      if (active && active.timed) {
        const spanStart = Math.min(p.bornWorld, active.early - 0.6);
        const spanEnd = active.late + 0.12;
        const span = Math.max(0.25, spanEnd - spanStart);
        const pct = (t) => Math.max(0, Math.min(100, (t - spanStart) / span * 100));
        this.elTrack.classList.remove("hidden");
        const l = pct(active.early), r = pct(active.late);
        this.elZone.style.left = `${l}%`;
        this.elZone.style.width = `${Math.max(3, r - l)}%`;
        this.elSweet.style.left = `${pct(active.at)}%`;
        this.elCursor.style.left = `${pct(s.now)}%`;
      } else {
        this.elTrack.classList.add("hidden");
      }
      return;
    }
    this.elTrack.classList.add("hidden");
    if (s.finished) {
      this.elTitle.textContent = s.finished.title;
      const good = s.finished.type === "punish" ? s.finished.hits > 0 || s.finished.dealtDamage > 0 : !s.finished.damaged;
      this.elSteps.innerHTML = s.finished.outcome ? `<span class="coach-step ${good ? "done-ok" : "done-miss"}">${s.finished.outcome}</span>` : "";
      this.elHint.textContent = "";
    } else {
      this.elTitle.textContent = typeof this.labels.idleTitle === "function" ? this.labels.idleTitle(s.targetName) : this.labels.idleTitle;
      this.elSteps.innerHTML = "";
      this.elHint.textContent = s.slowScale < 0.99 ? this.labels.idleSlowHint : this.labels.idleHint;
    }
  }
  dispose() {
    this.root.remove();
  }
}
// packages/coach/CoachCanvas2D.js
var DEFAULT_CANVAS_LABELS = {
  panelTitle: "Move Hints",
  idleDesc: (name) => `Watch ${name}'s startup: press keys in order and time the final press on the line.`,
  waiting: (name) => `Waiting for ${name}...`,
  touchWaitingHint: "Tap lit buttons in order, time the final hit on the line",
  standStill: "Hold position · No input",
  holdSuffix: " · Hold",
  releaseCue: "Release",
  closeHint: "[T] Close",
  touchCloseHint: (toggle) => `Tap ${toggle} to close`
};
var FONT = '"Noto Serif SC", "Songti SC", "Microsoft YaHei", serif';
var TITLE_FONT = '"TrajanPro", "Noto Serif SC", "Songti SC", "Microsoft YaHei", serif';
var NO_LINE_START = "，。：；！？、）》」』…·,.;:!?)";
var PANEL = { x: 286, y: 707, w: 868, h: 100 };
var COL_LEFT = 204;
var COL_RIGHT = 184;
var KEY_DESK = { r: 8, inset: 4, glyph: (g) => g.length > 2 ? 24 : 32, glyphY: 0.58, label: 12, labelUp: 5, blur: 14, bar: 3, release: 11 };
var KEY_TOUCH = { r: 6, inset: 3, glyph: () => 13, glyphY: 0.55, label: 9, labelUp: 3, blur: 8, bar: 2, release: 9 };
var TRACK_DESK = { pps: 320, rail: 12, zone: 8, lineUp: 7, lineH: 26, mark: 7, markText: 10 };
var TRACK_TOUCH = { pps: 140, rail: 7, zone: 5, lineUp: 4, lineH: 15, mark: 4.5, markText: 0 };
var RIGHT_DESK = { outcome: 24, outcomeY: 46, pop: 28, grow: 6, popY: 48, rise: 6, blur: 16, combo: 18, comboIdle: 14, comboY: 84 };
var RIGHT_TOUCH = { outcome: 15, outcomeY: 31, pop: 17, grow: 4, popY: 32, rise: 4, blur: 10, combo: 11, comboIdle: 9, comboY: 51 };
var CAPTION_W = 720;
var TOUCH_W = 480;
var TOUCH_H = 58;

class CoachCanvas2D {
  constructor(coach, opts) {
    this.coach = coach;
    this.ctx = opts.ctx;
    this.worldWidth = opts.worldWidth;
    this.worldHeight = opts.worldHeight;
    this.touch = opts.touch || null;
    this.transformText = opts.transformText || null;
    this.labels = { ...DEFAULT_CANVAS_LABELS, ...opts.labels || {} };
    this.panel = opts.panel || PANEL;
    this.colors = { ...DEFAULT_COACH_COLORS, ...opts.colors || {} };
    this.said = new Map;
    this.touchBox = null;
    this.touchBoxAt = -Infinity;
  }
  keyName(code) {
    const k = Array.isArray(code) ? code[0] : code;
    return this.touch?.labels?.[k] || this.coach.glyph(k);
  }
  say(str) {
    if (!this.touch || !str)
      return str || "";
    if (!this.transformText)
      return str;
    let out = this.said.get(str);
    if (out === undefined) {
      out = this.transformText(str, this.touch);
      this.said.set(str, out);
    }
    return out;
  }
  stepGlyph(s) {
    return s.mod ? `${this.keyName(s.mod)}+${this.keyName(s.key)}` : this.keyName(s.key);
  }
  roundRect(x, y, w, h, r) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  text(str, x, y, size, color, align = "left", font = FONT, weight = "bold", maxW = 0) {
    const ctx = this.ctx;
    ctx.font = `${weight} ${size}px ${font}`;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    if (maxW)
      ctx.fillText(str, x, y, maxW);
    else
      ctx.fillText(str, x, y);
  }
  wrapText(str, x, y, maxW, size, color, lineH, maxLines) {
    const ctx = this.ctx;
    ctx.font = `${size}px ${FONT}`;
    let line = "";
    let lines = 0;
    for (const ch of str) {
      if (ctx.measureText(line + ch).width > maxW && line && !NO_LINE_START.includes(ch)) {
        this.text(line, x, y + lines * lineH, size, color, "left", FONT, "normal");
        line = ch;
        if (++lines >= maxLines)
          return;
      } else
        line += ch;
    }
    if (line)
      this.text(line, x, y + lines * lineH, size, color, "left", FONT, "normal");
  }
  textLines(str, maxW, font, max) {
    if (max <= 0)
      return [];
    const ctx = this.ctx;
    ctx.font = font;
    const out = [];
    let line = "";
    for (const ch of str) {
      if (ctx.measureText(line + ch).width > maxW && line && !NO_LINE_START.includes(ch)) {
        if (out.length === max - 1) {
          while (line && ctx.measureText(`${line}…`).width > maxW)
            line = line.slice(0, -1);
          out.push(`${line}…`);
          return out;
        }
        out.push(line);
        line = ch;
      } else
        line += ch;
    }
    if (line)
      out.push(line);
    return out;
  }
  drawKey(s, x, y, w, h, current, alpha, M = KEY_DESK) {
    const ctx = this.ctx;
    const clock = this.coach.clock;
    const COLORS = this.colors;
    const done = s.status === "done";
    const missed = s.status === "missed";
    const wrongFlash = s.wrongAt !== undefined && clock - s.wrongAt < 0.25;
    ctx.save();
    ctx.globalAlpha = alpha;
    if (current) {
      ctx.shadowColor = s.timed ? "#ffd280" : "#e8e2cf";
      ctx.shadowBlur = M.blur + 6 * Math.sin(clock * 9);
    }
    this.roundRect(x, y, w, h, M.r);
    const fill = ctx.createLinearGradient(0, y, 0, y + h);
    if (done) {
      fill.addColorStop(0, "#6d5526");
      fill.addColorStop(1, "#3b2d12");
    } else if (missed || wrongFlash) {
      fill.addColorStop(0, "#5a1f1f");
      fill.addColorStop(1, "#2b0f0f");
    } else {
      fill.addColorStop(0, current ? "#2d2c35" : "#1b1b22");
      fill.addColorStop(1, current ? "#15141b" : "#0e0e13");
    }
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = s.timed ? 2.5 : 1.5;
    ctx.strokeStyle = missed || wrongFlash ? "#ff6b6b" : done ? COLORS.goldBright : current ? "#f3e6c4" : "rgba(212, 175, 106, 0.55)";
    ctx.stroke();
    if (s.timed) {
      this.roundRect(x + M.inset, y + M.inset, w - 2 * M.inset, h - 2 * M.inset, M.r - 3);
      ctx.lineWidth = 1;
      ctx.strokeStyle = done ? "rgba(255, 224, 138, 0.8)" : "rgba(255, 210, 128, 0.45)";
      ctx.stroke();
    }
    const g = this.stepGlyph(s);
    this.text(g, x + w / 2, y + h * M.glyphY, M.glyph(g), missed ? "#ff9b9b" : done ? "#fff3cf" : COLORS.text, "center");
    const label = s.hold ? `${this.say(s.label)}${this.labels.holdSuffix}` : this.say(s.label);
    if (M !== KEY_TOUCH || label !== g) {
      this.text(label, x + w / 2, y + h - M.labelUp, M.label, done ? "#f5dfa8" : "#b9b3a3", "center", FONT, "normal");
    }
    if (s.hold && (s.holding || s.release)) {
      const frac = s.release ? 1 : s.hold === true ? 0.5 + 0.5 * Math.sin(clock * 6) * 0.3 : Math.min(1, (this.coach.opts.now() - s.pressAt) / s.hold);
      ctx.fillStyle = s.release ? "#9fe7ff" : COLORS.goldBright;
      ctx.fillRect(x + 6, y + h + 3, (w - 12) * frac, M.bar);
      if (s.release && s.hold === true)
        this.text(this.labels.releaseCue, x + w / 2, y - 5, M.release, "#9fe7ff", "center");
    }
    ctx.restore();
  }
  drawTrack(p, x0, y, w, alpha, M = TRACK_DESK) {
    const timed = p.steps.filter((s) => s.timed);
    if (!timed.length)
      return;
    const ctx = this.ctx;
    const COLORS = this.colors;
    const { GREAT_FRACTION, PERFECT_FLOOR, PERFECT_FRACTION } = COACH_TIMING;
    const lineX = x0 + w * 0.28;
    const now = p === this.coach.prompt ? this.coach.opts.now() : p.endedAt;
    ctx.save();
    ctx.globalAlpha = alpha;
    this.roundRect(x0, y, w, M.rail, M.rail / 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    ctx.fill();
    ctx.strokeStyle = "rgba(212, 175, 106, 0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
    const cur = timed.find((s) => s.status === "pending") || timed[timed.length - 1];
    const zone = (sE, sL, color) => {
      const l = Math.max(x0, lineX - sL * M.pps);
      ctx.fillStyle = color;
      ctx.fillRect(l, y + (M.rail - M.zone) / 2, Math.min(x0 + w, lineX + sE * M.pps) - l, M.zone);
    };
    const hE = cur.at - cur.early;
    const hL = cur.late - cur.at;
    zone(hE, hL, "rgba(184, 240, 160, 0.22)");
    zone(hE * GREAT_FRACTION, hL * GREAT_FRACTION, "rgba(159, 231, 255, 0.30)");
    zone(Math.max(PERFECT_FLOOR, hE * PERFECT_FRACTION), Math.max(PERFECT_FLOOR, hL * PERFECT_FRACTION), "rgba(255, 224, 138, 0.55)");
    ctx.fillStyle = COLORS.goldBright;
    ctx.shadowColor = COLORS.goldBright;
    ctx.shadowBlur = 8;
    ctx.fillRect(lineX - 1.5, y - M.lineUp, 3, M.lineH);
    ctx.shadowBlur = 0;
    for (const s of timed) {
      const t = s.status === "done" ? s.pressAt : now;
      const mx = lineX + (s.at - t) * M.pps;
      if (mx < x0 - 6 || mx > x0 + w + 6)
        continue;
      const isCur = s === cur && s.status === "pending";
      ctx.save();
      ctx.translate(mx, y + M.rail / 2);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = s.status === "done" ? COLORS[s.grade] || COLORS.gold : s.status === "missed" ? COLORS.MISS : isCur ? "#ffffff" : "#bfb8a6";
      ctx.fillRect(-M.mark, -M.mark, 2 * M.mark, 2 * M.mark);
      ctx.strokeStyle = "#1a1406";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-M.mark, -M.mark, 2 * M.mark, 2 * M.mark);
      ctx.restore();
      if (M.markText)
        this.text(this.stepGlyph(s), mx, y + 10, M.markText, "#1a1406", "center");
    }
    ctx.restore();
  }
  drawPrompt(p, alpha) {
    const { x, y, w } = this.panel;
    const ctx = this.ctx;
    const lx = x + 16;
    ctx.save();
    ctx.globalAlpha = alpha;
    this.text(p.title, lx, y + 28, 20, this.colors.goldBright, "left", TITLE_FONT);
    this.wrapText(p.hint || "", lx, y + 50, COL_LEFT - 26, 12, "#d9d3c3", 16, 3);
    ctx.restore();
    const cx0 = x + COL_LEFT;
    const cw = w - COL_LEFT - COL_RIGHT;
    const n = p.steps.length;
    if (n) {
      const kw = (s) => s.mod ? 80 : 66;
      const gap = n > 4 ? 14 : 22;
      const total = p.steps.reduce((a, s) => a + kw(s), 0) + gap * (n - 1);
      let kx = cx0 + (cw - total) / 2;
      p.steps.forEach((s, i) => {
        if (i)
          this.text("›", kx - gap / 2, y + 44, 18, "rgba(212, 175, 106, 0.7)", "center");
        this.drawKey(s, kx, y + 9, kw(s), 58, p === this.coach.prompt && i === p.index, alpha);
        kx += kw(s) + gap;
      });
    } else {
      ctx.save();
      ctx.globalAlpha = alpha;
      this.text(p.idleText || this.labels.standStill, cx0 + cw / 2, y + 46, 22, "#e8e2cf", "center");
      ctx.restore();
    }
    this.drawTrack(p, cx0 + 12, y + 80, cw - 24, alpha);
  }
  drawLinkTint() {
    const k = (1 - this.coach.linkScale) / (1 - COACH_TIMING.LINK.scale);
    if (k <= 0)
      return;
    const ctx = this.ctx;
    const W = this.worldWidth();
    const H = this.worldHeight();
    ctx.save();
    const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.32, W / 2, H / 2, H * 0.95);
    g.addColorStop(0, "rgba(40, 90, 140, 0)");
    g.addColorStop(1, `rgba(20, 50, 90, ${0.42 * k})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = `rgba(120, 190, 255, ${0.07 * k})`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  captionAge() {
    const cap = this.coach.caption;
    if (!cap)
      return -1;
    const age = this.coach.clock - cap.born;
    if (age < COACH_TIMING.CAPTION_TIME)
      return age;
    this.coach.caption = null;
    return -1;
  }
  drawCaption() {
    const age = this.captionAge();
    if (age < 0)
      return;
    const cap = this.coach.caption;
    const ctx = this.ctx;
    if (!cap.lines) {
      ctx.font = `normal 14px ${FONT}`;
      const lines = [];
      let line = "";
      for (const ch of cap.intro) {
        if (ctx.measureText(line + ch).width > CAPTION_W && line && !NO_LINE_START.includes(ch)) {
          lines.push(line);
          line = ch;
        } else
          line += ch;
      }
      if (line)
        lines.push(line);
      cap.lines = lines.slice(0, 2);
      cap.width = Math.max(0, ...cap.lines.map((l) => ctx.measureText(l).width));
    }
    const W = this.worldWidth();
    const y = 92;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, age / 0.12, (COACH_TIMING.CAPTION_TIME - age) / 0.5));
    ctx.font = `bold 26px ${TITLE_FONT}`;
    const w = Math.max(ctx.measureText(cap.name).width, cap.width) + 64;
    this.roundRect(W / 2 - w / 2, y, w, 48 + (cap.lines.length ? 6 + 20 * cap.lines.length : 0), 10);
    ctx.fillStyle = "rgba(8, 8, 12, 0.72)";
    ctx.fill();
    ctx.strokeStyle = "rgba(212, 175, 106, 0.6)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.shadowColor = "#ffd280";
    ctx.shadowBlur = 12;
    this.text(cap.name, W / 2, y + 34, 26, this.colors.goldBright, "center", TITLE_FONT);
    ctx.shadowBlur = 0;
    cap.lines.forEach((l, i) => this.text(l, W / 2, y + 66 + i * 20, 14, "#e8e2cf", "center", FONT, "normal"));
    ctx.restore();
  }
  drawPanel(x, y, w, h, r, colL, colR, ruleInset) {
    const ctx = this.ctx;
    this.roundRect(x, y, w, h, r);
    const bg = ctx.createLinearGradient(0, y, 0, y + h);
    bg.addColorStop(0, "rgba(14, 13, 19, 0.86)");
    bg.addColorStop(1, "rgba(4, 4, 7, 0.92)");
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "rgba(212, 175, 106, 0.55)";
    ctx.stroke();
    ctx.fillStyle = "rgba(212, 175, 106, 0.35)";
    ctx.fillRect(x + colL, y + ruleInset, 1, h - 2 * ruleInset);
    ctx.fillRect(x + w - colR, y + ruleInset, 1, h - 2 * ruleInset);
  }
  drawRight(rx, y, showFinished, R, fitW = 0) {
    const ctx = this.ctx;
    const { clock, pops, finished, combo } = this.coach;
    const { RESULT_TIME, POP_TIME } = COACH_TIMING;
    const last = pops[pops.length - 1];
    if (showFinished && finished.outcome && (!last || last.born < finished.endedClock)) {
      const good = finished.type === "punish" ? finished.hits > 0 : !finished.damaged;
      const a = 1 - Math.max(0, clock - finished.endedClock - RESULT_TIME * 0.6) / (RESULT_TIME * 0.4);
      ctx.globalAlpha = Math.max(0, a);
      this.text(finished.outcome, rx, y + R.outcomeY, R.outcome, good ? "#ffe08a" : "#ff6b6b", "center", TITLE_FONT, "bold", fitW);
      ctx.globalAlpha = 1;
    } else if (last && clock - last.born < POP_TIME) {
      const t = (clock - last.born) / POP_TIME;
      ctx.globalAlpha = 1 - t * t;
      ctx.shadowColor = last.color;
      ctx.shadowBlur = R.blur;
      this.text(last.text, rx, y + R.popY - R.rise * t, R.pop + R.grow * (1 - t) * (1 - t), last.color, "center", TITLE_FONT, "bold", fitW);
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }
    this.text(combo > 0 ? `COMBO ×${combo}` : "COMBO", rx, y + R.comboY, combo > 0 ? R.combo : R.comboIdle, combo > 0 ? this.colors.goldBright : "#5f5c55", "center", TITLE_FONT, "bold", fitW);
  }
  draw() {
    if (!this.coach.enabled)
      return;
    this.drawLinkTint();
    if (this.touch) {
      this.drawTouch();
      return;
    }
    this.drawCaption();
    const { x, y, w, h } = this.panel;
    const { clock, prompt, finished, targetName } = this.coach;
    const ctx = this.ctx;
    ctx.save();
    this.drawPanel(x, y, w, h, 12, COL_LEFT, COL_RIGHT, 12);
    const showFinished = finished && clock - finished.endedClock < COACH_TIMING.RESULT_TIME;
    if (prompt)
      this.drawPrompt(prompt, 1);
    else if (showFinished)
      this.drawPrompt(finished, Math.max(0.25, 1 - (clock - finished.endedClock) / COACH_TIMING.RESULT_TIME));
    else {
      this.text(this.labels.panelTitle, x + 16, y + 34, 20, "rgba(255, 210, 128, 0.75)", "left", TITLE_FONT);
      this.wrapText(this.labels.idleDesc(targetName), x + 16, y + 56, COL_LEFT - 22, 12, this.colors.dim, 16, 3);
      this.text(this.labels.waiting(targetName), x + COL_LEFT + (w - COL_LEFT - COL_RIGHT) / 2, y + 50, 16, this.colors.dim, "center", FONT, "normal");
    }
    this.drawRight(x + w - COL_RIGHT / 2, y, showFinished, RIGHT_DESK);
    this.text(this.labels.closeHint, x + w - 10, y + 16, 10, "#6c685f", "right", FONT, "normal");
    ctx.restore();
  }
  drawTouch() {
    const { clock, prompt, finished, targetName } = this.coach;
    if (clock - this.touchBoxAt > 0.5 || clock < this.touchBoxAt) {
      this.touchBox = this.touch.box();
      this.touchBoxAt = clock;
    }
    const B = this.touchBox;
    if (!B || !(B.s > 0))
      return;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1 / B.s, 0, 0, 1 / B.s, -B.ox / B.s, -B.oy / B.s);
    const w = Math.max(0, Math.min(TOUCH_W, B.right - B.left));
    const x = (B.left + B.right - w) / 2;
    const y = B.top;
    const colL = w < 400 ? 82 : 96;
    const colR = w < 400 ? 58 : 68;
    this.drawPanel(x, y, w, TOUCH_H, 10, colL, colR, 8);
    const showFinished = finished && clock - finished.endedClock < COACH_TIMING.RESULT_TIME;
    if (prompt)
      this.drawTouchPrompt(prompt, 1, x, y, w, colL, colR);
    else if (showFinished)
      this.drawTouchPrompt(finished, Math.max(0.25, 1 - (clock - finished.endedClock) / COACH_TIMING.RESULT_TIME), x, y, w, colL, colR);
    else {
      const cx = x + colL + (w - colL - colR) / 2;
      this.text(this.labels.panelTitle, x + 8, y + 33, 13, "rgba(255, 210, 128, 0.75)", "left", TITLE_FONT);
      this.text(this.labels.waiting(targetName), cx, y + 26, 12, this.colors.dim, "center", FONT, "normal");
      this.text(this.labels.touchWaitingHint, cx, y + 45, 9, this.colors.dim, "center", FONT, "normal");
    }
    this.drawRight(x + w - colR / 2, y, showFinished, RIGHT_TOUCH, colR - 8);
    this.text(this.labels.touchCloseHint(this.touch.toggle), x + w - 6, y + 11, 9, "#6c685f", "right", FONT, "normal");
    if (this.captionAge() >= 0)
      this.drawTouchCaption(x + w / 2, y + TOUCH_H + 4, B);
    ctx.restore();
  }
  drawTouchPrompt(p, alpha, x, y, w, colL, colR) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    const title = this.textLines(this.say(p.title), colL - 14, `bold 13px ${TITLE_FONT}`, 2);
    title.forEach((l, i) => this.text(l, x + 8, y + (title.length > 1 ? 24 : 33) + i * 17, 13, this.colors.goldBright, "left", TITLE_FONT));
    ctx.restore();
    const cx0 = x + colL;
    const cw = w - colL - colR;
    const n = p.steps.length;
    if (n) {
      const widths = p.steps.map((s) => {
        ctx.font = `bold 13px ${FONT}`;
        const g = ctx.measureText(this.stepGlyph(s)).width;
        ctx.font = `normal 9px ${FONT}`;
        const lbl = s.hold ? `${this.say(s.label)}${this.labels.holdSuffix}` : this.say(s.label);
        return Math.max(34, g + 14, ctx.measureText(lbl).width + 10);
      });
      const sum = widths.reduce((a, b) => a + b, 0);
      const gap = sum + 10 * (n - 1) <= cw - 8 ? 10 : 4;
      let kx = cx0 + (cw - sum - gap * (n - 1)) / 2;
      p.steps.forEach((s, i) => {
        if (i)
          this.text("›", kx - gap / 2, y + 25, 11, "rgba(212, 175, 106, 0.7)", "center");
        this.drawKey(s, kx, y + 6, widths[i], 31, p === this.coach.prompt && i === p.index, alpha, KEY_TOUCH);
        kx += widths[i] + gap;
      });
    } else {
      ctx.save();
      ctx.globalAlpha = alpha;
      this.text(this.say(p.idleText || this.labels.standStill), cx0 + cw / 2, y + 31, 13, "#e8e2cf", "center");
      ctx.restore();
    }
    this.drawTrack(p, cx0 + 8, y + 44, cw - 16, alpha, TRACK_TOUCH);
  }
  drawTouchCaption(cx, top, B) {
    const cap = this.coach.caption;
    const maxW = Math.min(520, B.capRight - B.capLeft);
    if (maxW < 120)
      return;
    const age = this.coach.clock - cap.born;
    const lines = this.textLines(this.say(cap.intro), maxW - 20, `normal 11px ${FONT}`, Math.min(3, Math.floor((B.bottom - top - 28) / 14)));
    const name = this.say(cap.name);
    const ctx = this.ctx;
    ctx.font = `bold 14px ${TITLE_FONT}`;
    let w = ctx.measureText(name).width;
    ctx.font = `normal 11px ${FONT}`;
    for (const l of lines)
      w = Math.max(w, ctx.measureText(l).width);
    w = Math.min(maxW, w + 24);
    const x = Math.min(Math.max(cx - w / 2, B.capLeft), B.capRight - w);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, age / 0.12, (COACH_TIMING.CAPTION_TIME - age) / 0.5));
    this.roundRect(x, top, w, 26 + 14 * lines.length, 8);
    ctx.fillStyle = "rgba(8, 8, 12, 0.78)";
    ctx.fill();
    ctx.strokeStyle = "rgba(212, 175, 106, 0.6)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.shadowColor = "#ffd280";
    ctx.shadowBlur = 8;
    this.text(name, x + w / 2, top + 18, 14, this.colors.goldBright, "center", TITLE_FONT);
    ctx.shadowBlur = 0;
    lines.forEach((l, i) => this.text(l, x + w / 2, top + 34 + i * 14, 11, "#e8e2cf", "center", FONT, "normal"));
    ctx.restore();
  }
}
// packages/coach/CoachPlanner.js
var DUE = 0.000001;
function scanTimingWindow(evaluateAt, from, to, { dt = 1 / 60, safetyFrames = 1, edgeRatio = 0.5 } = {}) {
  const safeFrom = from;
  const safeTo = Math.max(from, to);
  let bestStart = -1;
  let bestEnd = -1;
  let curStart = -1;
  let curEnd = -1;
  let latestFailure = null;
  const steps = Math.max(0, Math.floor((safeTo - safeFrom) / dt + DUE));
  for (let i = 0;i <= steps; i++) {
    const t = safeFrom + i * dt;
    const res = evaluateAt(t);
    if (res?.ok) {
      if (curStart < 0)
        curStart = i;
      curEnd = i;
      if (curEnd - curStart > bestEnd - bestStart) {
        bestStart = curStart;
        bestEnd = curEnd;
      }
    } else {
      curStart = -1;
      curEnd = -1;
      if (res && res.by?.kind !== "invalid" && Number.isFinite(res.t0)) {
        if (!latestFailure || res.t0 > latestFailure.t0 + 0.000000001) {
          latestFailure = { t, t0: res.t0 };
        }
      }
    }
  }
  if (bestStart < 0)
    return { window: null, latestFailure };
  const rawFrames = bestEnd - bestStart + 1;
  const trim = rawFrames > safetyFrames * 2 + 1 ? safetyFrames : 0;
  const sIdx = bestStart + trim;
  const eIdx = bestEnd - trim;
  const early = safeFrom + sIdx * dt;
  const late = safeFrom + eIdx * dt;
  const at = early + (late - early) * Math.max(0, Math.min(1, edgeRatio));
  return {
    window: { early, late, at, frames: eIdx - sIdx + 1 },
    latestFailure
  };
}
function searchMoveAnswer(spec) {
  const {
    simulate,
    now = 0,
    horizon = 1.4,
    scanSpan = 1.2,
    dt = 1 / 60,
    safetyFrames = 1,
    untimed = [],
    timed = [],
    fallbacks = [],
    prefer = [],
    scoreOption = null,
    then = null,
    thenTries = 4,
    simOpts = null
  } = spec;
  const to = now + scanSpan;
  const options = [];
  let worst = null;
  const noteFailure = (o, latest) => {
    if (latest && Number.isFinite(latest.t0) && (!worst || latest.t0 > worst.latest.t0 + 0.000000001)) {
      worst = { ...o, latest };
    }
  };
  for (const u of untimed) {
    const plan = typeof u.plan === "function" ? u.plan() : u.plan || [];
    const res = simulate(plan, horizon, simOpts);
    const ok = !res.hit && (!u.need || u.need(res));
    if (ok)
      options.push({ ...u, planResolved: plan, sim: res });
    else if (!u.need && res.by?.kind !== "invalid")
      noteFailure(u, { t: now, t0: res.t0 });
  }
  const tryTimed = (o) => {
    const from = typeof o.from === "function" ? o.from() : o.from ?? now;
    const runScan = () => scanTimingWindow((t) => {
      const plan = o.plan(t);
      const res = simulate(plan, horizon, simOpts);
      return {
        ok: !res.hit && (!o.need || o.need(res, t)),
        hit: res.hit,
        t0: res.t0,
        by: res.by
      };
    }, from, o.to ?? to, { dt, safetyFrames, edgeRatio: o.edgeRatio ?? 0.5 });
    const { window: w, latestFailure } = runScan();
    if (w) {
      options.push({ ...o, window: w, rescan: () => runScan().window });
    } else if (!o.need) {
      noteFailure(o, latestFailure);
    }
  };
  for (const tOpt of timed)
    tryTimed(tOpt);
  if (options.length === 0) {
    for (const fb of fallbacks)
      tryTimed(fb);
  }
  const defaultScore = (o) => {
    const keys = o.keys ?? 1;
    const frames = o.window ? o.window.frames : 99;
    const prefBonus = prefer.includes(o.family) ? 1.5 : 0;
    const goalBonus = o.need ? 1.5 : 0;
    const narrowPenalty = frames < 4 ? 1 : 0;
    const widthBonus = Math.min(frames, 40) / 400;
    const extra = scoreOption ? scoreOption(o) : 0;
    return keys - prefBonus - goalBonus + narrowPenalty - widthBonus + extra;
  };
  options.sort((a, b) => defaultScore(a) - defaultScore(b));
  let pick = options[0] || null;
  if (pick && then) {
    const planOf = (o) => o.window ? o.plan(o.window.at) : o.planResolved || [];
    pick = options.slice(0, thenTries).find((o) => then(planOf(o), o)) || pick;
  }
  if (!pick) {
    if (!worst)
      return null;
    const w = worst.plan ? { early: worst.latest.t, late: worst.latest.t, at: worst.latest.t, frames: 1 } : null;
    return {
      option: worst,
      family: worst.family,
      window: w,
      leastDamage: true,
      candidatesCount: 0
    };
  }
  return {
    option: pick,
    family: pick.family,
    window: pick.window || null,
    rescan: pick.rescan || null,
    leastDamage: false,
    candidatesCount: options.length
  };
}

class CoachPlanner {
  constructor({
    coach = null,
    getNow,
    getCandidates,
    onSwitch = null,
    handOver = null,
    cacheFrames = 3,
    refreshInterval = 0.08,
    dt = 1 / 60
  }) {
    this.coach = coach;
    this.getNow = getNow;
    this.getCandidates = getCandidates;
    this.onSwitch = onSwitch;
    this.handOver = handOver;
    this.cacheFrames = cacheFrames;
    this.refreshInterval = refreshInterval;
    this.dt = dt;
    this.current = null;
    this._refreshAt = 0;
    this._cache = new Map;
    this._frame = 0;
  }
  reset() {
    this.current = null;
    this._refreshAt = 0;
    this._cache.clear();
    this._frame = 0;
  }
  _isPromptBusy(p) {
    if (!p)
      return false;
    const steps = p.steps || [];
    if ((p.index ?? 0) < steps.length)
      return true;
    return steps.some((st) => st.hold === true && st.holding);
  }
  _hasPromptStarted(p, now) {
    if (!p)
      return false;
    const idx = p.index ?? 0;
    if (idx > 0)
      return true;
    const st = p.steps?.[0];
    return !!st && st.timed && now >= (st.early ?? st.at ?? Infinity) - 2 * this.dt;
  }
  _nextDueTime(p, now) {
    if (!p?.steps?.length)
      return Infinity;
    const st = p.steps[p.index ?? 0];
    if (!st)
      return Infinity;
    return st.timed ? st.at ?? now : now;
  }
  _resolveCandidate(cand) {
    const hit = this._cache.get(cand.key);
    if (hit && this._frame - hit.frame < this.cacheFrames)
      return hit.def;
    const def = cand.make();
    this._cache.set(cand.key, { frame: this._frame, def });
    return def;
  }
  update() {
    const now = this.getNow();
    this._frame++;
    for (const [k, v] of this._cache) {
      if (this._frame - v.frame >= this.cacheFrames * 2)
        this._cache.delete(k);
    }
    const candidates = (this.getCandidates(now, this.current) || []).slice().sort((a, b) => a.rank - b.rank || (a.deadline ?? Infinity) - (b.deadline ?? Infinity));
    const curPrompt = this.current?.prompt || this.coach?.activePrompt || null;
    const busy = this._isPromptBusy(curPrompt);
    const shouldHandOver = !!(this.current && this.handOver?.(curPrompt, busy, now));
    if (this.current && (!busy || shouldHandOver || curPrompt?.isOver?.(now))) {
      this.current = null;
    }
    if (this.current && curPrompt) {
      const curRank = this.current.cand.rank ?? 1;
      const curNextDue = this._nextDueTime(curPrompt, now);
      const started = this._hasPromptStarted(curPrompt, now);
      for (const cand of candidates) {
        if (cand.key === this.current.cand.key)
          break;
        const isUrgentThreat = (cand.rank ?? 1) < curRank && (cand.deadline ?? Infinity) < curNextDue;
        if (!started || isUrgentThreat) {
          const def = this._resolveCandidate(cand);
          if (def) {
            this._activate(cand, def, now);
            return this.current;
          }
        }
      }
      if (now >= this._refreshAt && typeof curPrompt.refresh === "function") {
        curPrompt.refresh(curPrompt, now);
        this._refreshAt = now + this.refreshInterval;
      }
      return this.current;
    }
    for (const cand of candidates) {
      const def = this._resolveCandidate(cand);
      if (def) {
        this._activate(cand, def, now);
        return this.current;
      }
    }
    return null;
  }
  _activate(cand, def, now) {
    const prompt = this.coach?.setPrompt ? this.coach.setPrompt(def) : def;
    this.current = { cand, prompt };
    this._refreshAt = now + this.refreshInterval;
    this.onSwitch?.(cand, prompt);
  }
}
function createFsmRuntimeProbe(getView, { pixelsPerUnit = 50, unitToPx = null } = {}) {
  const view = () => typeof getView === "function" ? getView() : getView;
  const rt = () => view()?.rt || null;
  const go = (path) => {
    if (!path)
      return null;
    if (typeof path !== "string")
      return path;
    return rt()?.byPath?.(path) || null;
  };
  const fsm = (target, name = "Control") => {
    const g = go(target);
    return g?.fsm?.(name) || null;
  };
  const state = (target, name = "Control") => {
    const f = fsm(target, name);
    if (!f?.activeState)
      return null;
    return { name: f.activeState.name, time: f.stateTime ?? 0, fsm: f };
  };
  const wait = (target, name = "Control") => {
    const f = fsm(target, name);
    const active = f?.activeState;
    if (!active?.actions)
      return null;
    for (const a of active.actions) {
      if (a && (a.type === "Wait" || a.type === "WaitRandom") && Number.isFinite(a._left)) {
        return { left: a._left, total: a._total ?? a._left };
      }
    }
    return null;
  };
  const variable = (target, varName, fsmName = "Control") => {
    const f = fsm(target, fsmName);
    if (f?.vars && varName in f.vars)
      return f.vars[varName];
    const gVars = rt()?.globals;
    return gVars && varName in gVars ? gVars[varName] : undefined;
  };
  const pos = (target) => {
    const g = go(target);
    if (!g)
      return [0, 0];
    if (typeof g.worldPos === "function")
      return g.worldPos();
    return [g.x ?? 0, g.y ?? 0];
  };
  const px = (target) => {
    const [ux, uy] = pos(target);
    if (unitToPx)
      return unitToPx(ux, uy);
    return { x: ux * pixelsPerUnit, y: -uy * pixelsPerUnit };
  };
  const velocity = (target) => {
    const g = go(target);
    const rb = g?.rigidbody2d || g?.rb;
    return rb ? [rb.vx ?? 0, rb.vy ?? 0] : [0, 0];
  };
  const facing = (target) => {
    const g = go(target);
    const sx = g?.scaleX ?? g?.transform?.sx ?? 1;
    return sx >= 0 ? -1 : 1;
  };
  const hp = (target) => {
    const g = go(target);
    const hm = g?.healthManager || g?.hm;
    return hm ? hm.hp : null;
  };
  const anim = (target) => {
    const g = go(target);
    const a = g?.animator;
    if (!a)
      return null;
    return {
      clip: a.clipName ?? a.clip?.name ?? null,
      frame: a.frame ?? 0,
      time: a.time ?? 0,
      fps: a.fps ?? a.clip?.fps ?? 12,
      frames: a.frames ?? a.clip?.frames?.length ?? 0,
      playing: !!a.playing
    };
  };
  return { rt, go, fsm, state, wait, variable, pos, px, velocity, facing, hp, anim };
}
// packages/coach/MontageCoachBuilder.js
function buildClipRealTimeMap(clipMeta, sampleStep = 1 / 120) {
  const dur = Math.max(0, clipMeta?.duration ?? 0);
  if (dur <= 0)
    return { dur: 0, step: sampleStep, realAt: new Float32Array([0]) };
  const events = clipMeta.events || [];
  const rateWindows = events.filter((e) => e.type === "playRate" || e.type === "speedRate");
  if (!rateWindows.length)
    return { dur, step: 0, realAt: null };
  const n = Math.max(2, Math.ceil(dur / sampleStep) + 1);
  const dtClip = dur / (n - 1);
  const realAt = new Float32Array(n);
  let acc = 0;
  for (let i = 1;i < n; i++) {
    const mid = (i - 0.5) * dtClip;
    let rate = 1;
    for (let j = 0;j < rateWindows.length; j++) {
      const w = rateWindows[j];
      if (mid >= w.start && mid < w.end) {
        if (w.keys?.length) {
          const keys = w.keys;
          if (mid <= keys[0][0])
            rate *= Math.max(0.05, keys[0][1]);
          else if (mid >= keys[keys.length - 1][0])
            rate *= Math.max(0.05, keys[keys.length - 1][1]);
          else {
            for (let k = 1;k < keys.length; k++) {
              if (mid <= keys[k][0]) {
                const [t0, v0] = keys[k - 1];
                const [t1, v1] = keys[k];
                const v = v0 + (v1 - v0) * (mid - t0) / Math.max(0.000001, t1 - t0);
                rate *= Math.max(0.05, v);
                break;
              }
            }
          }
        } else {
          rate *= Math.max(0.05, w.rate ?? 1);
        }
      }
    }
    acc += dtClip / Math.max(0.05, rate);
    realAt[i] = acc;
  }
  return { dur, step: dtClip, realAt };
}
function clipSpanToRealSeconds(map, fromClipTime, toClipTime) {
  if (toClipTime <= fromClipTime)
    return 0;
  if (!map?.realAt)
    return toClipTime - fromClipTime;
  const evalAt = (t) => {
    const clamped = Math.max(0, Math.min(map.dur, t));
    const idx = clamped / map.step;
    const i0 = Math.min(map.realAt.length - 1, idx | 0);
    const i1 = Math.min(map.realAt.length - 1, i0 + 1);
    const frac = idx - i0;
    return map.realAt[i0] + (map.realAt[i1] - map.realAt[i0]) * frac;
  };
  return Math.max(0, evalAt(toClipTime) - evalAt(fromClipTime));
}
function extractMontageThreats(clipMeta, { minClusterGap = 0.22 } = {}) {
  const events = clipMeta?.events || [];
  const raw = [];
  for (let i = 0;i < events.length; i++) {
    const e = events[i];
    if (e.type === "sweep" || e.type === "hit") {
      const s = e.start ?? e.time ?? 0;
      raw.push({ clipAt: s, clipEnd: e.end ?? s + 0.12, kind: "sweep" });
    } else if (e.type === "groundSmash") {
      const s = e.time ?? e.start ?? 0;
      raw.push({ clipAt: s, clipEnd: e.end ?? s + 0.14, kind: "groundSmash" });
    } else if (e.type === "bullet" || e.type === "projectile") {
      const s = e.start ?? e.time ?? 0;
      raw.push({ clipAt: s, clipEnd: e.end ?? s + 0.15, kind: "bullet" });
    }
  }
  raw.sort((a, b) => a.clipAt - b.clipAt);
  const merged = [];
  for (const item of raw) {
    const prev = merged[merged.length - 1];
    if (prev && item.clipAt - prev.clipAt < minClusterGap) {
      if (item.kind === "groundSmash")
        prev.kind = "groundSmash";
      prev.clipEnd = Math.max(prev.clipEnd, item.clipEnd);
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}
function createMontageCoachScript(world, {
  moveCatalog = {},
  blockBuffIds = [],
  dodgeKey = "Space",
  jumpKey = null,
  lightKey = "Mouse0",
  heavyKey = "Mouse2",
  earlyWindow = 0.22,
  lateWindow = 0.08,
  maxLeadSec = 1.65,
  punishMaxDist = 7.5,
  labels = {}
} = {}) {
  const L = {
    defaultTarget: "Boss",
    dodgeLabel: "Dodge",
    jumpLabel: "Jump / Dodge",
    lightComboLabel: "Light Combo",
    heavyFinisherLabel: "Heavy Finisher",
    punishStrikeLabel: "Punish",
    blockWarnTitle: "Guard Stance — Hold Attack!",
    blockWarnHint: "Front light attacks will rebound and charge a counter; wait or break guard with a heavy skill",
    immoTitle: "Target Stunned — Punish Now!",
    immoHint: "Chain light attacks into a heavy finisher before recovery",
    punishTitle: "Recovery Opening — Counter!",
    punishHint: "Land 2–3 quick hits during recovery, then watch the next startup",
    defaultIntro: "Read the startup cadence and press Dodge as the cursor enters the highlighted sweetspot",
    defaultHint: "Press Dodge inside the highlighted timing window",
    moveFallbackName: (bossName, skillId, threatsCount) => `${bossName}${threatsCount >= 3 ? ` · ${threatsCount}-Hit Combo` : " · Heavy Attack"} (${skillId})`,
    ...labels
  };
  const mapCache = new WeakMap;
  const threatsCache = new WeakMap;
  const blockSet = new Set(blockBuffIds.map(String));
  const getMap = (meta) => {
    let m = mapCache.get(meta);
    if (!m)
      mapCache.set(meta, m = buildClipRealTimeMap(meta));
    return m;
  };
  const getThreats = (meta) => {
    let t = threatsCache.get(meta);
    if (!t)
      threatsCache.set(meta, t = extractMontageThreats(meta));
    return t;
  };
  return (ctx) => {
    let lastSkillToken = null;
    let lastThreatIdx = -1;
    let lastPunishToken = null;
    const pickActiveBoss = () => {
      const list = world.bosses?.length ? world.bosses : world.boss ? [world.boss] : [];
      let best = null;
      let bestDist = Infinity;
      const p = world.player?.ch?.position;
      for (const b of list) {
        if (!b?.alive)
          continue;
        const d = p ? Math.hypot(b.ch.position.x - p.x, b.ch.position.z - p.z) : 0;
        const attackingBonus = b.state === "skill" && !b.brain?.skill?.reaction ? -100 : 0;
        if (d + attackingBonus < bestDist) {
          bestDist = d + attackingBonus;
          best = b;
        }
      }
      return best;
    };
    return {
      get name() {
        const b = pickActiveBoss();
        return b?.d?.name || b?.id || L.defaultTarget;
      },
      reset() {
        lastSkillToken = null;
        lastThreatIdx = -1;
        lastPunishToken = null;
      },
      update() {
        const boss = pickActiveBoss();
        const player = world.player;
        if (!boss?.alive || !player?.alive)
          return;
        if (boss.hasState?.("immobilized")) {
          if (ctx.current?.kind !== "punish:immo") {
            ctx.show({
              kind: "punish:immo",
              title: L.immoTitle,
              hint: L.immoHint,
              type: "punish",
              steps: [
                { key: lightKey, label: L.lightComboLabel },
                { key: heavyKey, label: L.heavyFinisherLabel }
              ],
              endsAt: ctx.now + 2.8
            });
          }
          return;
        }
        for (const bid of blockSet) {
          if (boss.hasBuff?.(bid)) {
            if (ctx.current?.kind !== `block:${bid}`) {
              ctx.announce({ key: `block:${bid}`, name: L.blockWarnTitle, intro: L.blockWarnHint, slow: false });
            }
            return;
          }
        }
        const cur = boss.ch?.cur;
        const skillObj = boss.brain?.skill;
        if (boss.state !== "skill" || !cur?.meta || !skillObj || skillObj.reaction) {
          if (lastSkillToken && lastPunishToken !== lastSkillToken && boss.brain?.aware && !ctx.current) {
            const dist = Math.hypot(boss.ch.position.x - player.ch.position.x, boss.ch.position.z - player.ch.position.z);
            lastPunishToken = lastSkillToken;
            if (dist <= punishMaxDist) {
              ctx.show({
                kind: `punish:${lastSkillToken}`,
                title: L.punishTitle,
                hint: L.punishHint,
                type: "punish",
                steps: [{ key: lightKey, label: L.punishStrikeLabel }],
                endsAt: ctx.now + 1.15
              });
            }
          }
          return;
        }
        const skillId = String(skillObj.id);
        const clipName = cur.name || skillObj.clip || "";
        const token = `${boss.id}:${skillId}:${cur.playId ?? clipName}`;
        if (token !== lastSkillToken) {
          lastSkillToken = token;
          lastThreatIdx = -1;
        }
        const threats = getThreats(cur.meta);
        if (!threats.length)
          return;
        const bossTitle = boss.d?.name || boss.id || L.defaultTarget;
        const catEntry = moveCatalog[skillId] || moveCatalog[clipName] || null;
        const moveName = catEntry?.name || L.moveFallbackName(bossTitle, skillId, threats.length);
        const moveIntro = catEntry?.intro || L.defaultIntro;
        ctx.announce({
          key: `${boss.id}:${skillId}`,
          name: moveName,
          intro: moveIntro,
          slow: catEntry?.slow !== false
        });
        const clipTime = cur.time ?? 0;
        let nextIdx = -1;
        for (let i = 0;i < threats.length; i++) {
          if (threats[i].clipEnd >= clipTime - 0.02 && i > lastThreatIdx) {
            nextIdx = i;
            break;
          }
        }
        if (nextIdx < 0 || ctx.current?.kind === `dodge:${token}:${nextIdx}`)
          return;
        const threat = threats[nextIdx];
        const rtMap = getMap(cur.meta);
        const leadSec = clipSpanToRealSeconds(rtMap, clipTime, threat.clipAt);
        if (leadSec > maxLeadSec || leadSec < -lateWindow)
          return;
        lastThreatIdx = nextIdx;
        const impactAt = ctx.now + Math.max(0.02, leadSec);
        const isJump = threat.kind === "groundSmash" && !!jumpKey;
        const stepKey = isJump ? [dodgeKey, jumpKey] : dodgeKey;
        const stepLabel = isJump ? L.jumpLabel : threats.length > 1 ? `${L.dodgeLabel} (${nextIdx + 1}/${threats.length})` : L.dodgeLabel;
        ctx.show({
          kind: `dodge:${token}:${nextIdx}`,
          title: moveName,
          hint: catEntry?.hint || L.defaultHint,
          type: "dodge",
          steps: [
            {
              key: stepKey,
              label: stepLabel,
              at: impactAt,
              early: Math.min(earlyWindow, Math.max(0.08, leadSec * 0.85)),
              late: lateWindow
            }
          ],
          endsAt: impactAt + lateWindow + 0.14
        });
      }
    };
  };
}
export {
  searchMoveAnswer,
  scanTimingWindow,
  gradeTiming,
  extractMontageThreats,
  defaultGlyph,
  createMontageCoachScript,
  createFsmRuntimeProbe,
  clipSpanToRealSeconds,
  buildClipRealTimeMap,
  DEFAULT_GLYPHS,
  DEFAULT_COACH_COLORS,
  CoachPlanner,
  CoachOverlay,
  CoachEngine,
  CoachCanvas2D,
  COACH_TIMING
};
