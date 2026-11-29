// 2D Canvas rhythm-lane renderer for CoachEngine (desktop bottom panel + mobile top CSS-px band,
// Link-Time edge vignette, and move-breakdown captions). Zero game-specific text or globals.
import { COACH_TIMING, DEFAULT_COACH_COLORS } from "./CoachEngine.js";

const DEFAULT_CANVAS_LABELS = {
  panelTitle: "Move Hints",
  idleDesc: (name) => `Watch ${name}'s startup: press keys in order and time the final press on the line.`,
  waiting: (name) => `Waiting for ${name}...`,
  touchWaitingHint: "Tap lit buttons in order, time the final hit on the line",
  standStill: "Hold position · No input",
  holdSuffix: " · Hold",
  releaseCue: "Release",
  closeHint: "[T] Close",
  touchCloseHint: (toggle) => `Tap ${toggle} to close`,
};

const FONT = '"Noto Serif SC", "Songti SC", "Microsoft YaHei", serif';
const TITLE_FONT = '"TrajanPro", "Noto Serif SC", "Songti SC", "Microsoft YaHei", serif';
const NO_LINE_START = "\uff0c\u3002\uff1a\uff1b\uff01\uff1f\u3001\uff09\u300b\u300d\u300f\u2026\u00b7,.;:!?)";

const PANEL = { x: 286, y: 707, w: 868, h: 100 };
const COL_LEFT = 204;
const COL_RIGHT = 184;
const KEY_DESK = { r: 8, inset: 4, glyph: (g) => (g.length > 2 ? 24 : 32), glyphY: 0.58, label: 12, labelUp: 5, blur: 14, bar: 3, release: 11 };
const KEY_TOUCH = { r: 6, inset: 3, glyph: () => 13, glyphY: 0.55, label: 9, labelUp: 3, blur: 8, bar: 2, release: 9 };
const TRACK_DESK = { pps: 320, rail: 12, zone: 8, lineUp: 7, lineH: 26, mark: 7, markText: 10 };
const TRACK_TOUCH = { pps: 140, rail: 7, zone: 5, lineUp: 4, lineH: 15, mark: 4.5, markText: 0 };
const RIGHT_DESK = { outcome: 24, outcomeY: 46, pop: 28, grow: 6, popY: 48, rise: 6, blur: 16, combo: 18, comboIdle: 14, comboY: 84 };
const RIGHT_TOUCH = { outcome: 15, outcomeY: 31, pop: 17, grow: 4, popY: 32, rise: 4, blur: 10, combo: 11, comboIdle: 9, comboY: 51 };
const CAPTION_W = 720;
const TOUCH_W = 480;
const TOUCH_H = 58;

export class CoachCanvas2D {
  /**
   * @param {import('./CoachEngine.js').CoachEngine} coach
   * @param {object} opts
   * @param {CanvasRenderingContext2D} opts.ctx
   * @param {() => number} opts.worldWidth
   * @param {() => number} opts.worldHeight
   * @param {object|null} [opts.touch]      Optional touch layout adapter `{ labels, toggle, box() }`
   * @param {(str: string) => string} [opts.transformText] Optional text rewriter for touch buttons
   * @param {object} [opts.labels]          Localized canvas labels
   * @param {object} [opts.panel]           Optional `{ x, y, w, h }` override
   */
  constructor(coach, opts) {
    this.coach = coach;
    this.ctx = opts.ctx;
    this.worldWidth = opts.worldWidth;
    this.worldHeight = opts.worldHeight;
    this.touch = opts.touch || null;
    this.transformText = opts.transformText || null;
    this.labels = { ...DEFAULT_CANVAS_LABELS, ...(opts.labels || {}) };
    this.panel = opts.panel || PANEL;
    this.colors = { ...DEFAULT_COACH_COLORS, ...(opts.colors || {}) };
    this.said = new Map();
    this.touchBox = null;
    this.touchBoxAt = -Infinity;
  }

  keyName(code) {
    const k = Array.isArray(code) ? code[0] : code;
    return this.touch?.labels?.[k] || this.coach.glyph(k);
  }

  say(str) {
    if (!this.touch || !str) return str || "";
    if (!this.transformText) return str;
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
    if (maxW) ctx.fillText(str, x, y, maxW);
    else ctx.fillText(str, x, y);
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
        if (++lines >= maxLines) return;
      } else line += ch;
    }
    if (line) this.text(line, x, y + lines * lineH, size, color, "left", FONT, "normal");
  }

  textLines(str, maxW, font, max) {
    if (max <= 0) return [];
    const ctx = this.ctx;
    ctx.font = font;
    const out = [];
    let line = "";
    for (const ch of str) {
      if (ctx.measureText(line + ch).width > maxW && line && !NO_LINE_START.includes(ch)) {
        if (out.length === max - 1) {
          while (line && ctx.measureText(`${line}…`).width > maxW) line = line.slice(0, -1);
          out.push(`${line}…`);
          return out;
        }
        out.push(line);
        line = ch;
      } else line += ch;
    }
    if (line) out.push(line);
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
      const frac = s.release
        ? 1
        : s.hold === true
          ? 0.5 + 0.5 * Math.sin(clock * 6) * 0.3
          : Math.min(1, (this.coach.opts.now() - s.pressAt) / s.hold);
      ctx.fillStyle = s.release ? "#9fe7ff" : COLORS.goldBright;
      ctx.fillRect(x + 6, y + h + 3, (w - 12) * frac, M.bar);
      if (s.release && s.hold === true) this.text(this.labels.releaseCue, x + w / 2, y - 5, M.release, "#9fe7ff", "center");
    }
    ctx.restore();
  }

  drawTrack(p, x0, y, w, alpha, M = TRACK_DESK) {
    const timed = p.steps.filter((s) => s.timed);
    if (!timed.length) return;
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
      if (mx < x0 - 6 || mx > x0 + w + 6) continue;
      const isCur = s === cur && s.status === "pending";
      ctx.save();
      ctx.translate(mx, y + M.rail / 2);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = s.status === "done" ? (COLORS[s.grade] || COLORS.gold) : s.status === "missed" ? COLORS.MISS : isCur ? "#ffffff" : "#bfb8a6";
      ctx.fillRect(-M.mark, -M.mark, 2 * M.mark, 2 * M.mark);
      ctx.strokeStyle = "#1a1406";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-M.mark, -M.mark, 2 * M.mark, 2 * M.mark);
      ctx.restore();
      if (M.markText) this.text(this.stepGlyph(s), mx, y + 10, M.markText, "#1a1406", "center");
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
      const kw = (s) => (s.mod ? 80 : 66);
      const gap = n > 4 ? 14 : 22;
      const total = p.steps.reduce((a, s) => a + kw(s), 0) + gap * (n - 1);
      let kx = cx0 + (cw - total) / 2;
      p.steps.forEach((s, i) => {
        if (i) this.text("›", kx - gap / 2, y + 44, 18, "rgba(212, 175, 106, 0.7)", "center");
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
    if (k <= 0) return;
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
    if (!cap) return -1;
    const age = this.coach.clock - cap.born;
    if (age < COACH_TIMING.CAPTION_TIME) return age;
    this.coach.caption = null;
    return -1;
  }

  drawCaption() {
    const age = this.captionAge();
    if (age < 0) return;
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
        } else line += ch;
      }
      if (line) lines.push(line);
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
    this.text(
      combo > 0 ? `COMBO ×${combo}` : "COMBO",
      rx,
      y + R.comboY,
      combo > 0 ? R.combo : R.comboIdle,
      combo > 0 ? this.colors.goldBright : "#5f5c55",
      "center",
      TITLE_FONT,
      "bold",
      fitW,
    );
  }

  draw() {
    if (!this.coach.enabled) return;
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
    if (prompt) this.drawPrompt(prompt, 1);
    else if (showFinished) this.drawPrompt(finished, Math.max(0.25, 1 - (clock - finished.endedClock) / COACH_TIMING.RESULT_TIME));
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
    if (!B || !(B.s > 0)) return;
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
    if (prompt) this.drawTouchPrompt(prompt, 1, x, y, w, colL, colR);
    else if (showFinished) this.drawTouchPrompt(finished, Math.max(0.25, 1 - (clock - finished.endedClock) / COACH_TIMING.RESULT_TIME), x, y, w, colL, colR);
    else {
      const cx = x + colL + (w - colL - colR) / 2;
      this.text(this.labels.panelTitle, x + 8, y + 33, 13, "rgba(255, 210, 128, 0.75)", "left", TITLE_FONT);
      this.text(this.labels.waiting(targetName), cx, y + 26, 12, this.colors.dim, "center", FONT, "normal");
      this.text(this.labels.touchWaitingHint, cx, y + 45, 9, this.colors.dim, "center", FONT, "normal");
    }
    this.drawRight(x + w - colR / 2, y, showFinished, RIGHT_TOUCH, colR - 8);
    this.text(this.labels.touchCloseHint(this.touch.toggle), x + w - 6, y + 11, 9, "#6c685f", "right", FONT, "normal");
    if (this.captionAge() >= 0) this.drawTouchCaption(x + w / 2, y + TOUCH_H + 4, B);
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
        if (i) this.text("›", kx - gap / 2, y + 25, 11, "rgba(212, 175, 106, 0.7)", "center");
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
    if (maxW < 120) return;
    const age = this.coach.clock - cap.born;
    const lines = this.textLines(this.say(cap.intro), maxW - 20, `normal 11px ${FONT}`, Math.min(3, Math.floor((B.bottom - top - 28) / 14)));
    const name = this.say(cap.name);
    const ctx = this.ctx;
    ctx.font = `bold 14px ${TITLE_FONT}`;
    let w = ctx.measureText(name).width;
    ctx.font = `normal 11px ${FONT}`;
    for (const l of lines) w = Math.max(w, ctx.measureText(l).width);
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
