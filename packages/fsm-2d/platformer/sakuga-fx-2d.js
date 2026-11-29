// Sakuga-style (hand-drawn anime) 2D effects layer for Canvas2D: cel-shaded smoke puffs, impact stars, splash
// crowns, crescent slashes, baked onomatopoeia lettering, deterministic flame tips and a 4-frame film-grain overlay,
// plus the spring / ring / cel-shape / noodle-limb helpers they are built on.
// Coordinates follow the rest of fsm-2d: +x right, +y down, angles in radians (clockwise on screen). The caller
// applies its camera transform before draw(ctx), as with Particles2D.draw.
// Portions ported from finktheartist/sakuga-vfx core.js — MIT, Copyright (c) 2026 Justin Finkelman
// Portions ported from finktheartist/rubber-hose-ui core.js — MIT, Copyright (c) 2026 Justin Finkelman
// Portions ported from ChetasLua/godzilla-nights pieces/common.js — MIT, Copyright (c) 2026 ChetasLua

const TAU = Math.PI * 2;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOut = (t) => 1 - (1 - t) ** 3;
const easeIn = (t) => t * t * t;
const easeBack = (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2;

/**
 * Mulberry32 — the same stream as action-3d `createSeededRng(seed)`; repeated here so the 2D kit does not
 * pull `three` in through InstancedScatter.js.
 */
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 2D gradient noise in about [-1, 1] (flame flicker); permutation table fixed at load so every run matches.
const PERM = new Uint8Array(512);
{
  const r = mulberry32(1337);
  for (let i = 0; i < 256; i++) PERM[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = (r() * (i + 1)) | 0;
    const tmp = PERM[i];
    PERM[i] = PERM[j];
    PERM[j] = tmp;
  }
  for (let i = 256; i < 512; i++) PERM[i] = PERM[i - 256];
}
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
function grad(h, x, y) {
  const u = h & 1 ? x : -x;
  const v = h & 2 ? y : -y;
  return h & 4 ? u + v : (u + v) * 0.7071;
}
function noise2(x, y) {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const X = fx & 255;
  const Y = fy & 255;
  x -= fx;
  y -= fy;
  const u = fade(x);
  const v = fade(y);
  const a = PERM[X] + Y;
  const b = PERM[X + 1] + Y;
  const n0 = grad(PERM[a], x, y) + (grad(PERM[b], x - 1, y) - grad(PERM[a], x, y)) * u;
  const n1 = grad(PERM[a + 1], x, y - 1) + (grad(PERM[b + 1], x - 1, y - 1) - grad(PERM[a + 1], x, y - 1)) * u;
  return n0 + (n1 - n0) * v;
}

const DEFAULT_PALETTE = {
  fill: "#ffffff",
  shade: "#b8b3ff",
  line: "#5a4fd8",
  accent: "#ff5fa8",
  ink: "#1d1a4a",
  flameCore: "#fffae6",
  flameMid: "#ffaa3c",
  flameOuter: "#ff4614",
};
const LIMB_INK = "#251d16";

/**
 * Advances a damped spring `{ x, v, to }` in place by `dt` seconds with semi-implicit Euler in equal sub-steps no
 * longer than `maxStep` (8 ms), so the result barely depends on the frame rate. Returns the new `x`.
 * `k` is the stiffness, `d` the damping (per unit mass).
 * @param {{ x: number, v: number, to: number }} s
 * @param {number} dt
 * @param {number} [k=300]
 * @param {number} [d=20]
 * @param {number} [maxStep=0.008]
 * @returns {number}
 */
export function springStep(s, dt, k = 300, d = 20, maxStep = 0.008) {
  if (!(dt > 0)) return s.x;
  const n = Math.ceil(dt / maxStep);
  const h = dt / n;
  const to = s.to;
  let x = s.x;
  let v = s.v;
  for (let i = 0; i < n; i++) {
    v += (-k * (x - to) - d * v) * h;
    x += v * h;
  }
  s.x = x;
  s.v = v;
  return x;
}

/**
 * Rubber-hose bounce: goes 0 → 1 → 0 once per beat at `bps` beats per second; `phase` shifts it off the beat.
 * @param {number} t seconds
 * @param {number} [bps=2.1]
 * @param {number} [phase=0] in beats
 * @returns {number}
 */
export function beat(t, bps = 2.1, phase = 0) {
  return Math.abs(Math.sin(Math.PI * (t * bps + phase)));
}

/**
 * A spring that has just been let go: `exp(-k / d) * cos(k * w)` for `0 <= k <= life`, 0 outside. 1 at `k = 0`.
 * `k` counts drawings (frames at the animator's rate), not seconds.
 * @param {number} k
 * @param {number} [life=14]
 * @param {number} [w=0.95] angular frequency per drawing
 * @param {number} [d=3.4] decay constant in drawings
 * @returns {number}
 */
export function ring(k, life = 14, w = 0.95, d = 3.4) {
  return k < 0 || k > life ? 0 : Math.exp(-k / d) * Math.cos(k * w);
}

/**
 * @typedef {object} CelStyle2D
 * @property {number} [lineWidth=1.5] half the outline width (the outline is stroked at twice this, half hidden under the fill)
 * @property {string} [line] outline colour
 * @property {string} [shade] shadow-tone colour
 * @property {string} [fill] light-side colour
 * @property {number} [offX=-2.1] light-side offset (px); the shade shows through on the opposite side
 * @property {number} [offY=-3]
 */

/**
 * Draws one shape in three cel layers: outline → shadow tone clipped to the shape → light side slid by
 * `(offX, offY)` inside the clip. `shape` is either a Path2D or a trace function `(ctx, data) => void` that emits
 * path commands (no beginPath; it is called three times). `inner(ctx, data)`, if given, runs while the clip is
 * still active (e.g. interior hatching).
 * @param {CanvasRenderingContext2D} ctx
 * @param {Path2D | ((ctx: CanvasRenderingContext2D, data: any) => void)} shape
 * @param {CelStyle2D} [style]
 * @param {any} [data]
 * @param {(ctx: CanvasRenderingContext2D, data: any) => void} [inner]
 */
export function drawCelShape(ctx, shape, style, data, inner) {
  const lw = style?.lineWidth ?? 1.5;
  const line = style?.line ?? DEFAULT_PALETTE.line;
  const shade = style?.shade ?? DEFAULT_PALETTE.shade;
  const fill = style?.fill ?? DEFAULT_PALETTE.fill;
  const offX = style?.offX ?? -2.1;
  const offY = style?.offY ?? -3;
  const traced = typeof shape === "function";

  ctx.save();
  ctx.lineWidth = lw * 2;
  ctx.strokeStyle = line;
  if (traced) {
    ctx.beginPath();
    shape(ctx, data);
    ctx.stroke();
  } else ctx.stroke(shape);
  ctx.restore();

  ctx.save();
  ctx.fillStyle = shade;
  if (traced) {
    ctx.beginPath();
    shape(ctx, data);
    ctx.clip();
    ctx.fill();
  } else {
    ctx.clip(shape);
    ctx.fill(shape);
  }
  ctx.save();
  ctx.translate(offX, offY);
  ctx.fillStyle = fill;
  if (traced) {
    ctx.beginPath();
    shape(ctx, data);
    ctx.fill();
  } else ctx.fill(shape);
  ctx.restore();
  if (inner) inner(ctx, data);
  ctx.restore();
}

/**
 * Rubber-hose limb: one thick ink bezier from `(x0, y0)` to `(x1, y1)` with no elbow. Positive `sag` bows it toward
 * the clockwise normal of the travel direction (downward for a left→right limb). If `arriveAngle` is given the
 * curve arrives pointing that way (e.g. straight into a cuff). Returns the arrival angle.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @param {number} [sag=0]
 * @param {number} [width=7]
 * @param {number} [arriveAngle]
 * @param {string} [color="#251d16"]
 * @returns {number}
 */
export function drawNoodleLimb(ctx, x0, y0, x1, y1, sag = 0, width = 7, arriveAngle = undefined, color = LIMB_INK) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l = Math.hypot(dx, dy) || 1;
  const cx = (x0 + x1) / 2 - (dy / l) * sag;
  const cy = (y0 + y1) / 2 + (dx / l) * sag;
  const a = arriveAngle ?? Math.atan2(y1 - cy, x1 - cx);
  const k = Math.max(12, l) * 0.36;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.bezierCurveTo(x0 + (cx - x0) * 0.67, y0 + (cy - y0) * 0.67, x1 - Math.cos(a) * k, y1 - Math.sin(a) * k, x1, y1);
  ctx.stroke();
  return a;
}

/** Default offscreen-canvas factory: OffscreenCanvas, else a DOM canvas, else null (no baking). */
function defaultCreateCanvas(w, h) {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(w, h);
  if (typeof document !== "undefined" && document.createElement) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  return null;
}

// ---- path tracers (module-level so drawing allocates no closures) ----
function traceBlob(ctx, fx) {
  const c = fx.circ;
  for (let i = 0; i < fx.n; i++) {
    const x = c[i * 3];
    const y = c[i * 3 + 1];
    const r = c[i * 3 + 2];
    if (r > 0.3) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
  }
}
function blobArcs(ctx, fx) {
  const c = fx.circ;
  ctx.strokeStyle = fx.pal.line;
  ctx.lineWidth = 1.5 * 0.75;
  ctx.beginPath();
  for (let i = 0; i < fx.n; i++) {
    const x = c[i * 3];
    const y = c[i * 3 + 1];
    const r = c[i * 3 + 2];
    if (r > 3) {
      ctx.moveTo(x + Math.cos(-2.7) * r, y + Math.sin(-2.7) * r);
      ctx.arc(x, y, r, -2.7, -0.5);
    }
  }
  ctx.stroke();
}
function traceStar(ctx, fx) {
  const j = fx.j;
  const n = j.length;
  const R = fx.sR;
  for (let i = 0; i < n; i++) {
    const a = fx.rot + fx.sTurn + (i / n) * TAU;
    const rr = R * (i & 1 ? j[i] * fx.sInner : j[i]);
    const px = fx.x + Math.cos(a) * rr;
    const py = fx.y + Math.sin(a) * rr;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.closePath();
}
function traceCrown(ctx, fx) {
  const ts = fx.tongues;
  const tips = fx.tips;
  const n = fx.nt;
  const x = fx.x;
  const y = fx.y;
  const w = fx.w;
  const half = (w / n) * 0.62;
  ctx.moveTo(x - w * 0.62, y);
  for (let i = 0; i < n; i++) {
    const bx = x + ts[i * 4] * w;
    const up = tips[i * 3 + 2];
    ctx.quadraticCurveTo(bx - half, y - up * 0.25, tips[i * 3], tips[i * 3 + 1]);
    ctx.quadraticCurveTo(bx + half * 0.5, y - up * 0.3, bx + half, y);
  }
  ctx.lineTo(x + w * 0.62, y);
  ctx.closePath();
}
function traceDrop(ctx, fx) {
  const r = fx.dr;
  ctx.moveTo(-r * 2.6, 0);
  ctx.quadraticCurveTo(-r * 0.6, -r * 1.05, r * 0.5, -r * 0.9);
  ctx.arc(r * 0.4, 0, r * 0.95, -1.4, 1.4);
  ctx.quadraticCurveTo(-r * 0.6, r * 1.05, -r * 2.6, 0);
}
const CRESCENT_SEGMENTS = 26;
function traceCrescent(ctx, fx) {
  const N = CRESCENT_SEGMENTS;
  const { cx, cy, R, a0, sweep, head, tail, T } = fx;
  for (let i = 0; i <= N; i++) {
    const a = a0 + sweep * (tail + (head - tail) * (i / N));
    const px = cx + Math.cos(a) * R;
    const py = cy + Math.sin(a) * R;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  for (let i = N; i >= 0; i--) {
    const q = i / N;
    const a = a0 + sweep * (tail + (head - tail) * q);
    const rr = R - T * Math.sin(q * Math.PI) ** 0.7;
    ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  ctx.closePath();
}

const SMOKE = 0;
const IMPACT = 1;
const SPLASH = 2;
const SLASH = 3;
const ONOMATOPOEIA = 4;
const FLAME = 5;

/**
 * @typedef {object} SakugaFxHandle2D
 * @property {"smoke"|"impact"|"splash"|"slash"|"onomatopoeia"|"flame"} kind
 * @property {number} x anchor (mutable; e.g. move a flame with a mouth)
 * @property {number} y
 * @property {number} t age in seconds
 * @property {number} life seconds (Infinity for a persistent flame)
 * @property {boolean} dead set by `remove()` or on expiry
 */

/**
 * Sakuga-style one-shot effects on its own steppable clock. `spawn()` draws every random number up front from a
 * seeded Mulberry32 stream, `advance(dt)` ages effects (removing expired ones in place) and fires `later()` timers,
 * and `draw(ctx)` is a pure function of that state, so the same seed and the same calls give the same drawing.
 * `advance` and `draw` allocate nothing per frame.
 */
export class SakugaFx2D {
  /**
   * @param {object} [opts]
   * @param {number} [opts.seed=1] Mulberry32 seed (same stream as action-3d `createSeededRng`); also seeds the grain
   * @param {() => number} [opts.rng] custom [0, 1) generator for effect randomness; overrides `seed` for effects
   * @param {Partial<typeof DEFAULT_PALETTE>} [opts.palette] fill / shade / line / accent / ink / flameCore / flameMid / flameOuter
   * @param {((w: number, h: number) => any) | null} [opts.createCanvas] offscreen canvas factory for lettering and
   *   grain baking; `null` (or a factory returning null / a canvas without a 2D context) falls back to direct drawing
   * @param {number} [opts.grainSize=128] grain tile edge in px
   */
  constructor({ seed = 1, rng = null, palette = null, createCanvas = defaultCreateCanvas, grainSize = 128 } = {}) {
    this.seed = seed >>> 0;
    this._rng = rng || mulberry32(this.seed);
    this.palette = Object.assign({}, DEFAULT_PALETTE, palette || {});
    this._createCanvas = createCanvas;
    this.grainSize = grainSize;
    /** @type {SakugaFxHandle2D[]} live effects in spawn order (mutated in place) */
    this.active = [];
    /** clock time in seconds */
    this.time = 0;
    this._timers = [];
    this._baked = new Map();
    this._grainTiles = undefined;
    this._grainCtx = null;
    this._grainPat = [null, null, null, null];
    this._style = { lineWidth: 1.5, line: "", shade: "", fill: "", offX: 0, offY: 0 };
  }

  /** Number of live effects. */
  get count() {
    return this.active.length;
  }

  _rr(a, b) {
    return a + this._rng() * (b - a);
  }

  /**
   * Starts an effect at `(x, y)`; returns its handle.
   * - `smoke` `{ n=5, size=13, vx=0, vy=-18, life=0.8, spread=1 }`: lobes swell with overshoot, roll and shrink.
   * - `impact` `{ r=44, spikes=13, life=0.34 }`: accent needles, shade star, cel star; points thin away.
   * - `splash` `{ w=34, h=26, life=0.7, drops=7, gravity=1040 }`: crown of tongues with foam tips plus teardrops
   *   (`gravity` in px/s², +y down).
   * - `slash` `{ len=110, angle=-0.5, life=0.42, thick=15, color, flipX=false }`: crescent, head eases out, tail eases in.
   * - `onomatopoeia` `{ text="DON", size=48, rot=-0.14, life=0.95, color, edge, dots=false, font }`: lettering
   *   baked once (outline + fill or screentone) and landing on a spring a size too big.
   * - `flame` `{ dirX=0, dirY=-1, len=60, spread=0.35, tongues=7, embers=18, power=1, life=1.5, fadeIn=0.15,
   *   fadeOut=0.35, emberSize, core, mid, outer }`: flickering core glow, licking tongues, drifting embers
   *   (`life: Infinity` keeps it until `remove()`).
   * @param {"smoke"|"impact"|"splash"|"slash"|"onomatopoeia"|"flame"} kind
   * @param {number} x
   * @param {number} y
   * @param {object} [opts]
   * @returns {SakugaFxHandle2D}
   */
  spawn(kind, x, y, opts = {}) {
    const pal = this.palette;
    const fx = { kind, code: -1, x, y, t: 0, life: 1, dead: false, pal };
    switch (kind) {
      case "smoke": {
        const { n = 5, size = 13, vx = 0, vy = -18, life = 0.8, spread = 1 } = opts;
        const m = n + 1;
        const lobes = new Float64Array(m * 5);
        lobes[2] = size;
        lobes[4] = 1;
        for (let i = 1; i < m; i++) {
          const o = i * 5;
          lobes[o] = ((i - 1) / n) * TAU + this._rr(0, 0.6);
          lobes[o + 1] = this._rr(0.25, 0.9) * size * spread;
          lobes[o + 2] = this._rr(0.55, 1) * size;
          lobes[o + 3] = this._rr(0, TAU);
          lobes[o + 4] = this._rr(0.6, 1.3);
        }
        Object.assign(fx, { code: SMOKE, life, vx, vy, size, n: m, lobes, circ: new Float64Array(m * 3) });
        break;
      }
      case "impact": {
        const { r = 44, spikes = 13, life = 0.34 } = opts;
        const j = new Float64Array(spikes * 2);
        for (let i = 0; i < j.length; i++) j[i] = i & 1 ? this._rr(0.34, 0.5) : this._rr(0.75, 1.15);
        const rot = this._rr(0, TAU);
        const pins = new Float64Array(8 * 3);
        for (let i = 0; i < 8; i++) {
          pins[i * 3] = (i / 8) * TAU + this._rr(0, 0.5);
          pins[i * 3 + 1] = this._rr(1.25, 1.75);
          pins[i * 3 + 2] = this._rr(0.03, 0.055);
        }
        Object.assign(fx, { code: IMPACT, life, r, j, rot, pins, sR: 0, sTurn: 0, sInner: 1 });
        break;
      }
      case "splash": {
        const { w = 34, h = 26, life = 0.7, drops = 7, gravity = 1040 } = opts;
        const nt = 7;
        const tongues = new Float64Array(nt * 4);
        for (let i = 0; i < nt; i++) {
          const u = i / (nt - 1) - 0.5;
          tongues[i * 4] = u;
          tongues[i * 4 + 1] = h * this._rr(0.55, 1.1) * (1 - Math.abs(u) * 0.7);
          tongues[i * 4 + 2] = this._rr(-0.4, 0.4);
          tongues[i * 4 + 3] = this._rr(0, 0.14);
        }
        const dropData = new Float64Array(drops * 4);
        let total = life;
        for (let i = 0; i < drops; i++) {
          dropData[i * 4] = -Math.PI / 2 + this._rr(-1.1, 1.1);
          dropData[i * 4 + 1] = this._rr(100, 210);
          dropData[i * 4 + 2] = this._rr(2, 4);
          const dl = life * this._rr(0.8, 1.15);
          dropData[i * 4 + 3] = dl;
          if (dl > total) total = dl;
        }
        Object.assign(fx, {
          code: SPLASH, life: total, crownLife: life, w, nt, tongues, tips: new Float64Array(nt * 3),
          nd: drops, drops: dropData, gravity, dr: 0,
        });
        break;
      }
      case "slash": {
        const { len = 110, angle = -0.5, life = 0.42, thick = 15, color = pal.accent, flipX = false } = opts;
        const R = len * 0.9;
        Object.assign(fx, {
          code: SLASH, life, color, flipX, R, T: thick, thick,
          cx: x - Math.cos(angle - Math.PI / 2) * R * 0.86,
          cy: y - Math.sin(angle - Math.PI / 2) * R * 0.86,
          a0: angle - Math.PI / 2 - 0.62, sweep: 1.24, head: 0, tail: 0,
        });
        break;
      }
      case "onomatopoeia": {
        const {
          text = "DON", size = 48, rot = -0.14, life = 0.95, color = pal.ink, edge = pal.fill, dots = false,
          font = '"Arial Black", Impact, sans-serif',
        } = opts;
        const fontStr = `900 ${size}px ${font}`;
        const edgeW = size * 0.12;
        Object.assign(fx, {
          code: ONOMATOPOEIA, life, text, rot, color, edge, font: fontStr, edgeW, ph: this._rr(0, TAU),
          spring: { x: 0.2, v: 0, to: 1 },
          canvas: this._bakeWord(text, fontStr, size, edgeW, color, edge, !!dots),
        });
        break;
      }
      case "flame": {
        const {
          dirX = 0, dirY = -1, len = 60, spread = 0.35, tongues = 7, embers = 18, power = 1, life = 1.5,
          fadeIn = 0.15, fadeOut = 0.35, emberSize = len * 0.035,
          core = pal.flameCore, mid = pal.flameMid, outer = pal.flameOuter,
        } = opts;
        const emb = new Float64Array(embers * 2);
        for (let i = 0; i < emb.length; i++) emb[i] = this._rng();
        Object.assign(fx, {
          code: FLAME, life, dirX, dirY, len, spread, nTongues: tongues, nEmbers: embers, power, fadeIn, fadeOut,
          emberSize, core, mid, outer, emb, fseed: this._rr(0, 64),
        });
        break;
      }
      default:
        throw new Error(`SakugaFx2D.spawn: unknown kind '${kind}'`);
    }
    this.active.push(fx);
    return fx;
  }

  /**
   * Runs `fn` once the clock has advanced `delay` seconds (on this clock, not wall time; timers due in the same
   * advance fire in due order, after effects are aged, so an effect spawned from a timer starts at t = 0).
   * @param {number} delay
   * @param {() => void} fn
   */
  later(delay, fn) {
    const q = { at: this.time + delay, fn };
    const ts = this._timers;
    let i = ts.length;
    while (i > 0 && ts[i - 1].at > q.at) i--;
    ts.splice(i, 0, q);
  }

  /**
   * Steps the clock: ages every effect, steps lettering springs (≤ 8 ms sub-steps), drops expired or removed
   * effects in place, then fires due timers.
   * @param {number} dt seconds
   */
  advance(dt) {
    if (!(dt > 0)) return;
    this.time += dt;
    const a = this.active;
    let w = 0;
    for (let i = 0; i < a.length; i++) {
      const fx = a[i];
      if (fx.dead) continue;
      fx.t += dt;
      if (fx.code === ONOMATOPOEIA) springStep(fx.spring, dt, 520, 17);
      if (fx.t >= fx.life) {
        fx.dead = true;
        continue;
      }
      a[w++] = fx;
    }
    a.length = w;
    const ts = this._timers;
    while (ts.length && ts[0].at <= this.time) ts.shift().fn();
  }

  /** Marks an effect dead; it is skipped by draw and dropped on the next advance. */
  remove(fx) {
    if (fx) fx.dead = true;
  }

  /** Removes every effect and pending timer. */
  clear() {
    this.active.length = 0;
    this._timers.length = 0;
  }

  /**
   * Draws every live effect in spawn order. The caller has already applied its camera transform; the context state
   * is restored afterwards.
   * @param {CanvasRenderingContext2D} ctx
   */
  draw(ctx) {
    const a = this.active;
    if (!a.length) return;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (let i = 0; i < a.length; i++) {
      const fx = a[i];
      if (fx.dead) continue;
      ctx.save();
      switch (fx.code) {
        case SMOKE: this._drawSmoke(ctx, fx); break;
        case IMPACT: this._drawImpact(ctx, fx); break;
        case SPLASH: this._drawSplash(ctx, fx); break;
        case SLASH: this._drawSlash(ctx, fx); break;
        case ONOMATOPOEIA: this._drawWord(ctx, fx); break;
        case FLAME: this._drawFlame(ctx, fx); break;
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /**
   * Film-grain overlay over `(x, y, w, h)`: four noise tiles baked once from the seed and cycled at 12 fps of this
   * clock, composited with `overlay`. Without an offscreen canvas it falls back to deterministic 1.5 px specks.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} x
   * @param {number} y
   * @param {number} w
   * @param {number} h
   * @param {number} [amount=0.06] alpha
   */
  drawGrain(ctx, x, y, w, h, amount = 0.06) {
    const frame = Math.floor(this.time * 12) & 3;
    if (this._grainTiles === undefined) this._grainTiles = this._bakeGrain();
    const tiles = this._grainTiles;
    ctx.save();
    ctx.globalAlpha = amount;
    ctx.globalCompositeOperation = "overlay";
    if (tiles) {
      if (this._grainCtx !== ctx) {
        for (let k = 0; k < 4; k++) this._grainPat[k] = ctx.createPattern(tiles[k], "repeat");
        this._grainCtx = ctx;
      }
      ctx.fillStyle = this._grainPat[frame];
      ctx.fillRect(x, y, w, h);
    } else {
      const count = Math.min(4096, Math.ceil((w * h) / 256));
      let s = (Math.imul(this.seed ^ 0x5bd1e995, 0x27d4eb2d) + frame * 0x9e3779b1) >>> 0;
      for (let i = 0; i < count; i++) {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        t = (t ^ (t >>> 14)) >>> 0;
        ctx.fillStyle = t & 1 ? "#ffffff" : "#000000";
        ctx.fillRect(x + ((t >>> 1) & 0xffff) / 65536 * w, y + (t >>> 17) / 32768 * h, 1.5, 1.5);
      }
    }
    ctx.restore();
  }

  _bakeGrain() {
    const make = this._createCanvas;
    if (!make) return null;
    const size = this.grainSize;
    const tiles = [];
    for (let k = 0; k < 4; k++) {
      const c = make(size, size);
      const g = c?.getContext?.("2d");
      if (!g?.createImageData || !g.putImageData) return null;
      const d = g.createImageData(size, size);
      const r = mulberry32((Math.imul(this.seed, 4) + 99 + k) >>> 0);
      const px = d.data;
      for (let i = 0; i < px.length; i += 4) {
        const v = (r() * 255) | 0;
        px[i] = px[i + 1] = px[i + 2] = v;
        px[i + 3] = 255;
      }
      g.putImageData(d, 0, 0);
      tiles.push(c);
    }
    return tiles;
  }

  /** Bakes outline + fill (or screentone) of a word once per text/font/colours; null → draw text directly. */
  _bakeWord(text, font, size, edgeW, color, edge, dots) {
    const key = `${text}\u0000${font}\u0000${color}\u0000${edge}\u0000${dots ? 1 : 0}`;
    if (this._baked.has(key)) return this._baked.get(key);
    let c = null;
    const make = this._createCanvas;
    if (make) {
      c = make(1, 1);
      let x = c?.getContext?.("2d");
      if (x) {
        x.font = font;
        const measured = x.measureText ? x.measureText(text).width : NaN;
        const tw = Number.isFinite(measured) ? measured : text.length * size * 0.6;
        const pad = Math.ceil(edgeW + 2);
        c.width = Math.ceil(tw + pad * 2);
        c.height = Math.ceil(size * 1.25 + pad * 2);
        x = c.getContext("2d");
        const cx = c.width / 2;
        const cy = c.height / 2;
        x.font = font;
        x.textAlign = "center";
        x.textBaseline = "middle";
        x.lineJoin = "round";
        x.strokeStyle = edge;
        x.lineWidth = edgeW * 2;
        x.strokeText(text, cx, cy);
        let fillStyle = color;
        if (dots) {
          // screentone letters: dots in the outline colour on white
          const dr = Math.max(1.5, size * 0.08);
          const tw2 = Math.ceil(dr * 4.2);
          const th2 = tw2 * 2;
          const tc = make(tw2, th2);
          const y = tc?.getContext?.("2d");
          if (y && x.createPattern) {
            y.fillStyle = "#ffffff";
            y.fillRect(0, 0, tw2, th2);
            y.fillStyle = edge;
            y.beginPath();
            for (let p = 0; p < 5; p++) {
              const px = p === 4 ? tw2 / 2 : p & 1 ? tw2 : 0;
              const py = p === 4 ? th2 / 2 : p & 2 ? th2 : 0;
              y.moveTo(px + dr, py);
              y.arc(px, py, dr, 0, TAU);
            }
            y.fill();
            fillStyle = x.createPattern(tc, "repeat") || color;
          }
        }
        x.fillStyle = fillStyle;
        x.fillText(text, cx, cy);
      } else c = null;
    }
    this._baked.set(key, c);
    return c;
  }

  _drawSmoke(ctx, fx) {
    const t = fx.t;
    const life = fx.life;
    const k = t / life;
    const grow = easeBack(clamp01(t / 0.22));
    const die = 1 - easeIn(clamp01((k - 0.55) / 0.45));
    const ok = easeOut(k);
    const px = fx.x + fx.vx * ok * life;
    const py = fx.y + fx.vy * ok * life;
    const reach = 0.5 + ok * 0.9;
    const L = fx.lobes;
    const c = fx.circ;
    for (let i = 0; i < fx.n; i++) {
      const o = i * 5;
      const sp = L[o + 4];
      const a = L[o] + t * 0.9 * sp;
      c[i * 3] = px + Math.cos(a) * L[o + 1] * reach;
      c[i * 3 + 1] = py + Math.sin(a) * L[o + 1] * reach - ok * 5 * sp;
      c[i * 3 + 2] = L[o + 2] * grow * die * (1 + Math.sin(t * 9 + L[o + 3]) * 0.05);
    }
    const r0 = c[2];
    const deep = 1.5;
    const st = this._style;
    st.lineWidth = 1.5;
    st.line = fx.pal.line;
    st.shade = fx.pal.shade;
    st.fill = fx.pal.fill;
    st.offX = 0.5 * r0 * 0.2 * deep;
    st.offY = -r0 * 0.26 * deep;
    drawCelShape(ctx, traceBlob, st, fx, fx.size > 6.5 ? blobArcs : undefined);
  }

  _drawImpact(ctx, fx) {
    const k = fx.t / fx.life;
    const pal = fx.pal;
    const x = fx.x;
    const y = fx.y;
    const R = fx.r * easeOut(clamp01(k / 0.3));
    const hollow = 1 + easeIn(clamp01((k - 0.35) / 0.65)) * 1.3;
    const r0 = R * 0.6 * Math.min(1.9, hollow);
    const pins = fx.pins;
    ctx.save();
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = pins[i * 3];
      const l = R * pins[i * 3 + 1];
      const pw = pins[i * 3 + 2];
      if (l <= r0) continue;
      ctx.moveTo(x + Math.cos(a - pw) * r0, y + Math.sin(a - pw) * r0);
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.lineTo(x + Math.cos(a + pw) * r0, y + Math.sin(a + pw) * r0);
    }
    ctx.fill();
    ctx.restore();

    fx.sR = R * 1.16;
    fx.sTurn = 0.19;
    fx.sInner = hollow;
    ctx.save();
    ctx.beginPath();
    traceStar(ctx, fx);
    ctx.fillStyle = pal.shade;
    ctx.fill();
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    fx.sR = R * 0.84;
    fx.sTurn = 0;
    const st = this._style;
    st.lineWidth = 1.4;
    st.line = pal.line;
    st.shade = pal.shade;
    st.fill = pal.fill;
    st.offX = -3 * 0.7;
    st.offY = -3;
    drawCelShape(ctx, traceStar, st, fx);
  }

  _drawSplash(ctx, fx) {
    const t = fx.t;
    const pal = fx.pal;
    const x = fx.x;
    const y = fx.y;
    if (t < fx.crownLife) {
      const k = t / fx.crownLife;
      const ts = fx.tongues;
      const tips = fx.tips;
      for (let i = 0; i < fx.nt; i++) {
        const kk = clamp01((k - ts[i * 4 + 3]) / 0.8);
        const up = Math.sin(kk * Math.PI) * ts[i * 4 + 1] * (1 - kk * 0.25);
        const u = ts[i * 4];
        tips[i * 3] = x + u * fx.w + (u * 1.6 + ts[i * 4 + 2]) * up * 0.5;
        tips[i * 3 + 1] = y - up;
        tips[i * 3 + 2] = up;
      }
      ctx.save();
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = pal.line;
      ctx.beginPath();
      traceCrown(ctx, fx);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = pal.shade;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.fillStyle = pal.fill;
      for (let i = 0; i < fx.nt; i++) {
        const up = tips[i * 3 + 2];
        if (up <= 4) continue;
        ctx.beginPath();
        ctx.ellipse(tips[i * 3], tips[i * 3 + 1] + up * 0.2, up * 0.2 + 1.4, up * 0.34, 0, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
    // drops are teardrops, pointed the way they came from
    const d = fx.drops;
    const g = fx.gravity;
    const st = this._style;
    st.lineWidth = 1;
    st.line = pal.line;
    st.shade = pal.shade;
    st.fill = pal.fill;
    for (let i = 0; i < fx.nd; i++) {
      const dl = d[i * 4 + 3];
      if (t >= dl) continue;
      const a = d[i * 4];
      const v = d[i * 4 + 1];
      const r = d[i * 4 + 2] * (1 - easeIn(clamp01((t / dl - 0.6) / 0.4)));
      if (r <= 0.5) continue;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      fx.dr = r;
      st.offX = -r * 0.5 * 0.7;
      st.offY = -r * 0.5;
      ctx.save();
      ctx.translate(x + ca * v * t, y - 6 + sa * v * t + 0.5 * g * t * t);
      ctx.rotate(Math.atan2(sa * v + g * t, ca * v));
      drawCelShape(ctx, traceDrop, st, fx);
      ctx.restore();
    }
  }

  _drawSlash(ctx, fx) {
    const k = fx.t / fx.life;
    const head = easeOut(clamp01(k / 0.42));
    const tail = easeIn(clamp01((k - 0.22) / 0.78));
    if (head - tail < 0.01) return;
    fx.head = head;
    fx.tail = tail;
    const pal = fx.pal;
    if (fx.flipX) {
      ctx.translate(2 * fx.x, 0);
      ctx.scale(-1, 1);
    }
    fx.T = fx.thick;
    ctx.fillStyle = fx.color;
    ctx.beginPath();
    traceCrescent(ctx, fx);
    ctx.fill();
    fx.T = fx.thick * 0.42;
    ctx.fillStyle = pal.fill;
    ctx.beginPath();
    traceCrescent(ctx, fx);
    ctx.fill();
    fx.T = fx.thick;
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    traceCrescent(ctx, fx);
    ctx.stroke();
  }

  _drawWord(ctx, fx) {
    const t = fx.t;
    const k = t / fx.life;
    const sc = fx.spring.x * (1 - easeIn(clamp01((k - 0.86) / 0.14)));
    if (!(sc > 0)) return;
    ctx.translate(fx.x + Math.sin(t * 31 + fx.ph) * 0.8, fx.y + Math.cos(t * 27 + fx.ph) * 0.8);
    ctx.rotate(fx.rot + Math.sin(t * 6) * 0.03);
    const c = fx.canvas;
    if (c) {
      ctx.drawImage(c, (-c.width / 2) * sc, (-c.height / 2) * sc, c.width * sc, c.height * sc);
      return;
    }
    ctx.scale(sc, sc);
    ctx.font = fx.font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = fx.edge;
    ctx.lineWidth = fx.edgeW * 2;
    ctx.strokeText(fx.text, 0, 0);
    ctx.fillStyle = fx.color;
    ctx.fillText(fx.text, 0, 0);
  }

  _drawFlame(ctx, fx) {
    const t = fx.t;
    let pw = fx.power;
    if (fx.fadeIn > 0) pw *= clamp01(t / fx.fadeIn);
    if (fx.life !== Infinity && fx.fadeOut > 0) pw *= clamp01((fx.life - t) / fx.fadeOut);
    if (!(pw > 0)) return;
    const x = fx.x;
    const y = fx.y;
    const l = Math.hypot(fx.dirX, fx.dirY) || 1;
    const dx = fx.dirX / l;
    const dy = fx.dirY / l;
    const nx = -dy;
    const ny = dx;
    const s = fx.fseed;
    const len = fx.len;
    const spread = fx.spread;
    const flicker = noise2(t * 3.1 + s, s * 7) * 0.5 + noise2(t * 7.3 + s * 3, 1.7) * 0.25;
    ctx.globalCompositeOperation = "lighter";

    // breathing core glow at the source
    const cr = len * (0.42 + 0.08 * Math.sin(t * 2.2 + s) + 0.06 * flicker);
    if (cr > 0) {
      ctx.globalAlpha = 0.1 * pw;
      ctx.fillStyle = fx.outer;
      ctx.beginPath();
      ctx.arc(x, y, cr, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 0.18 * pw;
      ctx.fillStyle = fx.mid;
      ctx.beginPath();
      ctx.arc(x, y, cr * 0.62, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 0.4 * pw;
      ctx.fillStyle = fx.core;
      ctx.beginPath();
      ctx.arc(x, y, cr * 0.3, 0, TAU);
      ctx.fill();
    }

    // tongues: each grows then fades on its own staggered cycle
    const N = fx.nTongues;
    for (let i = 0; i < N; i++) {
      const ph = t * (1.6 + 0.37 * i) + i * 2.17 + s;
      const lf = ph - Math.floor(ph);
      const L = len * (0.55 + 0.45 * Math.sin(Math.PI * lf)) * (0.7 + 0.3 * noise2(i * 3.3, t * 1.3 + s));
      const ang = (N > 1 ? i / (N - 1) - 0.5 : 0) * spread + 0.18 * noise2(t * 2 + i, s);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const ux = dx * ca - dy * sa;
      const uy = dx * sa + dy * ca;
      const wob = L * 0.18 * Math.sin(t * 5.3 + i * 1.9);
      const w0 = len * 0.075 * (1 - 0.5 * lf);
      const a = Math.sin(Math.PI * lf) * 0.42 * pw;
      ctx.globalAlpha = a * 0.7;
      ctx.fillStyle = fx.outer;
      tongue(ctx, x, y, ux, uy, L, w0, wob);
      ctx.globalAlpha = a;
      ctx.fillStyle = fx.mid;
      tongue(ctx, x, y, ux, uy, L * 0.62, w0 * 0.7, wob * 0.6);
    }

    // embers drifting out and fading
    const E = fx.nEmbers;
    const emb = fx.emb;
    for (let i = 0; i < E; i++) {
      const r1 = emb[i * 2];
      const r2 = emb[i * 2 + 1];
      const q = t * (0.35 + 0.3 * r1) + r2;
      const lf = q - Math.floor(q);
      const d = len * (0.25 + 1.5 * lf);
      const side = (r1 - 0.5) * spread * 1.6 * d + Math.sin(t * 2 + i) * len * 0.05 * lf;
      const a = Math.sin(Math.PI * lf) * (0.35 + 0.4 * r2) * pw;
      if (!(a > 0)) continue;
      const rr = fx.emberSize * (1.2 - 0.6 * lf) * (0.7 + r1);
      ctx.globalAlpha = a;
      ctx.fillStyle = lf < 0.4 ? fx.core : fx.mid;
      ctx.beginPath();
      ctx.arc(x + dx * d + nx * side, y + dy * d + ny * side - lf * len * 0.15, Math.max(0.5, rr), 0, TAU);
      ctx.fill();
    }
  }
}

function tongue(ctx, x, y, ux, uy, L, w0, wob) {
  const vx = -uy;
  const vy = ux;
  const tx = x + ux * L + vx * wob * 0.6;
  const ty = y + uy * L + vy * wob * 0.6;
  const m = L * 0.45;
  ctx.beginPath();
  ctx.moveTo(x + vx * w0 * 0.6, y + vy * w0 * 0.6);
  ctx.quadraticCurveTo(x + ux * m + vx * (w0 + wob * 0.5), y + uy * m + vy * (w0 + wob * 0.5), tx, ty);
  ctx.quadraticCurveTo(x + ux * m - vx * (w0 - wob * 0.5), y + uy * m - vy * (w0 - wob * 0.5), x - vx * w0 * 0.6, y - vy * w0 * 0.6);
  ctx.closePath();
  ctx.fill();
}
