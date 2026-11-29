// Portions ported from Leonxlnx/unsung-vale src/engine/governor.js — MIT, Copyright (c) 2026 The Unsung Vale contributors
// Portions ported from Leonxlnx/valle-morta src/engine/engine.js — MIT, Copyright (c) 2026 Valle Morta contributors
// Portions ported from kevintngo/procedural-rpg src/gfx/renderer.js — MIT, Copyright (c) 2026 kevintngo
// Technique inspired by emollick/ai-portals (idea only; independent implementation)
//
// Renderer-agnostic dynamic-resolution governor. Fed once per displayed frame with the frame interval (and, when
// available, a GPU timer-query duration), it holds a target frame rate by walking a ladder of render levels:
// optional MSAA sample-count drops at full scale first, then render-scale steps down to `minScale`.
// - Frames are counted over short windows; a stall (tab switch, load hitch) resets the window instead of counting.
// - Down when the windowed rate falls short of the target (immediately, two levels, when far short); up only while
//   there is room above the target (capped by the best rate seen, i.e. about the display refresh).
// - A level it had to back off from becomes a ceiling for `retrySeconds`; failing at the same level again doubles
//   that wait (up to `maxRetrySeconds`), so it does not keep probing a real limit.
// - A down step that did not make frames measurably faster (CPU-bound, refresh-capped, power saving) is undone and
//   further down steps are suspended for a while, doubling each time it happens again.
// All state is scalar or preallocated typed arrays: `update()` allocates nothing and is a pure function of its
// inputs, so the same frame-time sequence always yields the same scale sequence.

const EPS = 1e-6;

/**
 * @typedef {object} ResolutionGovernorOptions
 * @property {number} [targetFps=60] Frame rate to hold; 0 disables the governor.
 * @property {number} [minScale=0.5] Lowest render scale.
 * @property {number} [maxScale=1] Highest render scale.
 * @property {number} [initialScale=maxScale] Starting render scale (snapped to the ladder).
 * @property {number} [step=0.05] Render-scale step between levels.
 * @property {number[]|null} [msaaLevels=null] MSAA sample counts tried at `maxScale` before scaling, highest first
 *   (e.g. `[4, 0]`); the last entry is used for every scaled level. `null` reports `msaa = -1`.
 * @property {number} [windowSeconds=0.75] Length of a frame-counting window.
 * @property {number} [stallSeconds=0.25] Frames longer than this reset the window and are not counted.
 * @property {number} [downMarginFps=2] Rates below `targetFps - downMarginFps` count as too slow.
 * @property {number} [upHeadroom=1.1] Rates at or above `targetFps * upHeadroom` count as room to step up.
 * @property {number} [refreshMarginFps=1.5] Room is also granted within this margin of the best rate seen.
 * @property {number} [confirmWindows=2] Consecutive slow / roomy windows needed before a step.
 * @property {number} [severeRatio=0.75] Below `targetFps * severeRatio` the governor drops two levels at once.
 * @property {number} [cooldownSeconds=1.2] Settle time after any change before the next decision.
 * @property {number} [retrySeconds=30] Initial time a failed level stays a ceiling.
 * @property {number} [maxRetrySeconds=300] Cap on the doubled ceiling time.
 * @property {boolean} [revertIneffective=true] Undo down steps that did not speed frames up.
 * @property {number} [minGain=0.05] Relative rate gain a down step must achieve to count as effective.
 * @property {number} [ineffectiveSleepSeconds=20] Down-step suspension after the first ineffective step.
 * @property {number} [maxIneffectiveSleepSeconds=320] Cap on the doubled suspension.
 * @property {((scale: number, msaa: number, governor: ResolutionGovernor) => void)|null} [onChange=null]
 */

/**
 * Dynamic-resolution governor. Call `update(dtSeconds, gpuMs?)` once per displayed frame; read `scale` / `msaa`
 * or receive them through `onChange` / `attach()`.
 */
export class ResolutionGovernor {
  /** @param {ResolutionGovernorOptions} [options] */
  constructor({
    targetFps = 60,
    minScale = 0.5,
    maxScale = 1,
    initialScale = maxScale,
    step = 0.05,
    msaaLevels = null,
    windowSeconds = 0.75,
    stallSeconds = 0.25,
    downMarginFps = 2,
    upHeadroom = 1.1,
    refreshMarginFps = 1.5,
    confirmWindows = 2,
    severeRatio = 0.75,
    cooldownSeconds = 1.2,
    retrySeconds = 30,
    maxRetrySeconds = 300,
    revertIneffective = true,
    minGain = 0.05,
    ineffectiveSleepSeconds = 20,
    maxIneffectiveSleepSeconds = 320,
    onChange = null,
  } = {}) {
    if (!(maxScale > 0)) throw new RangeError("ResolutionGovernor: maxScale must be > 0");
    if (!(minScale > 0) || minScale > maxScale) throw new RangeError("ResolutionGovernor: need 0 < minScale <= maxScale");
    if (!(step > 0)) throw new RangeError("ResolutionGovernor: step must be > 0");
    this.targetFps = Math.max(0, targetFps);
    this.minScale = minScale;
    this.maxScale = maxScale;
    this.step = step;
    this.windowSeconds = windowSeconds;
    this.stallSeconds = stallSeconds;
    this.downMarginFps = downMarginFps;
    this.upHeadroom = upHeadroom;
    this.refreshMarginFps = refreshMarginFps;
    this.confirmWindows = Math.max(1, confirmWindows | 0);
    this.severeRatio = severeRatio;
    this.cooldownSeconds = cooldownSeconds;
    this.baseRetrySeconds = retrySeconds;
    this.maxRetrySeconds = maxRetrySeconds;
    this.revertIneffective = !!revertIneffective;
    this.minGain = minGain;
    this.baseIneffectiveSleepSeconds = ineffectiveSleepSeconds;
    this.maxIneffectiveSleepSeconds = maxIneffectiveSleepSeconds;
    this.onChange = typeof onChange === "function" ? onChange : null;

    // Level ladder: MSAA drops at maxScale first, then scale steps (last one snapped to minScale).
    const msaa = Array.isArray(msaaLevels) && msaaLevels.length ? msaaLevels : null;
    const msaaCount = msaa ? msaa.length : 1;
    const scaleSteps = Math.floor((maxScale - minScale) / step + EPS);
    const lastStepped = maxScale - scaleSteps * step;
    const snapExtra = lastStepped > minScale + EPS ? 1 : 0;
    const count = msaaCount + scaleSteps + snapExtra;
    /** @type {Float64Array} Render scale per level (index 0 = best quality). */
    this.levelScales = new Float64Array(count);
    /** @type {Int32Array} MSAA sample count per level (-1 when `msaaLevels` is not used). */
    this.levelMsaa = new Int32Array(count);
    const lastMsaa = msaa ? msaa[msaa.length - 1] | 0 : -1;
    for (let i = 0; i < msaaCount; i++) {
      this.levelScales[i] = maxScale;
      this.levelMsaa[i] = msaa ? msaa[i] | 0 : -1;
    }
    for (let i = 1; i <= scaleSteps; i++) {
      this.levelScales[msaaCount + i - 1] = Math.round((maxScale - i * step) * 1e6) / 1e6;
      this.levelMsaa[msaaCount + i - 1] = lastMsaa;
    }
    if (snapExtra) {
      this.levelScales[count - 1] = minScale;
      this.levelMsaa[count - 1] = lastMsaa;
    }
    this.levelCount = count;

    let initial = 0;
    while (initial < count - 1 && this.levelScales[initial] > initialScale + EPS) initial++;
    this._initialLevel = initial;

    /** @type {Array<{ fn: Function|null, renderer: any, base: number }>} */
    this._targets = [];
    this._resetState();
  }

  _resetState() {
    this.level = this._initialLevel;
    this.scale = this.levelScales[this.level];
    this.msaa = this.levelMsaa[this.level];
    /** Seconds of frames fed (stalls excluded). */
    this.time = 0;
    /** Rate measured over the last completed window (frames/s, or GPU-equivalent when timed). */
    this.fps = 0;
    /** Mean GPU milliseconds over the last completed window, -1 when no GPU samples arrived. */
    this.gpuMs = -1;
    /** Highest displayed rate seen (slowly decaying): about the display refresh. */
    this.bestFps = 0;
    /** Number of level changes applied. */
    this.changes = 0;
    this._winT = 0;
    this._winN = 0;
    this._gpuSum = 0;
    this._gpuN = 0;
    this._cool = 0;
    this._low = 0;
    this._high = 0;
    /** Lowest level index (best quality) currently allowed. */
    this.ceilingLevel = 0;
    this._ceilingT = 0;
    /** Current ceiling hold time in seconds (doubles on repeated failure at the same level). */
    this.retryDelay = this.baseRetrySeconds;
    this._failLevel = -1;
    this._downBlockT = 0;
    this.ineffectiveSleep = this.baseIneffectiveSleepSeconds;
    /** Number of down steps undone because they did not help. */
    this.ineffectiveReverts = 0;
    this._pending = false;
    this._pendingFrom = 0;
    this._pendingFps = 0;
    this._savedCeilingLevel = 0;
    this._savedCeilingT = 0;
    this._savedRetry = this.baseRetrySeconds;
    this._savedFailLevel = -1;
  }

  /** Remaining seconds of the current ceiling hold (0 when none). */
  get ceilingSeconds() { return this._ceilingT > 0 ? this._ceilingT : 0; }

  /** Remaining seconds during which down steps are suspended after an ineffective one. */
  get downBlockedSeconds() { return this._downBlockT > 0 ? this._downBlockT : 0; }

  /** Render scale of the ceiling level. */
  get ceilingScale() { return this.levelScales[this.ceilingLevel]; }

  /**
   * Sets the frame rate to hold (0 disables). Clears window counters and ceiling memory; keeps the current level.
   * @param {number} fps
   */
  setTargetFps(fps) {
    this.targetFps = Math.max(0, fps || 0);
    this._winT = 0; this._winN = 0; this._gpuSum = 0; this._gpuN = 0;
    this._low = 0; this._high = 0;
    this.ceilingLevel = 0; this._ceilingT = 0; this._pending = false;
    return this;
  }

  /** Restores the initial level and forgets all history; notifies listeners if the level changed. */
  reset() {
    const prev = this.level;
    this._resetState();
    if (prev !== this.level) this._notify();
    return this;
  }

  /**
   * Feeds one displayed frame. Allocation-free.
   * @param {number} dtSeconds Interval since the previous displayed frame.
   * @param {number} [gpuMs=-1] GPU time of a recent frame (e.g. `GpuTimerQuery.poll()`); negative/NaN = none.
   *   While a window has GPU samples, decisions use `1000 / meanGpuMs` instead of the displayed rate, so a
   *   CPU-bound or refresh-capped frame does not trigger resolution drops.
   * @returns {boolean} Whether the level changed.
   */
  update(dtSeconds, gpuMs = -1) {
    if (!(this.targetFps > 0) || !(dtSeconds > 0)) return false;
    if (dtSeconds > this.stallSeconds) {
      this._winT = 0; this._winN = 0; this._gpuSum = 0; this._gpuN = 0;
      return false;
    }
    this.time += dtSeconds;
    this._winT += dtSeconds;
    this._winN++;
    if (gpuMs > 0) { this._gpuSum += gpuMs; this._gpuN++; }
    this._cool -= dtSeconds;
    this._ceilingT -= dtSeconds;
    this._downBlockT -= dtSeconds;
    if (this._winT < this.windowSeconds) return false;

    const shown = this._winN / this._winT;
    const gpuTimed = this._gpuN > 0;
    this.gpuMs = gpuTimed ? this._gpuSum / this._gpuN : -1;
    const fps = gpuTimed ? 1000 / this.gpuMs : shown;
    this.fps = fps;
    this._winT = 0; this._winN = 0; this._gpuSum = 0; this._gpuN = 0;
    this.bestFps = Math.max(this.bestFps * 0.995, shown);
    if (this._cool > 0) return false;
    if (this._ceilingT <= 0) this.ceilingLevel = 0;

    const T = this.targetFps;
    const slow = fps < T - this.downMarginFps;

    if (this._pending) {
      this._pending = false;
      if (slow && fps < this._pendingFps * (1 + this.minGain)) {
        // The drop bought nothing: undo it, forget the ceiling it set, and stop dropping for a while.
        this.ceilingLevel = this._savedCeilingLevel;
        this._ceilingT = this._savedCeilingT;
        this.retryDelay = this._savedRetry;
        this._failLevel = this._savedFailLevel;
        this._downBlockT = this.ineffectiveSleep;
        this.ineffectiveSleep = Math.min(this.maxIneffectiveSleepSeconds, this.ineffectiveSleep * 2);
        this.ineffectiveReverts++;
        this._apply(this._pendingFrom);
        return true;
      }
      this.ineffectiveSleep = this.baseIneffectiveSleepSeconds;
    }

    const room = gpuTimed ? T * this.upHeadroom : Math.min(T * this.upHeadroom, this.bestFps - this.refreshMarginFps);
    let next = this.level;
    if (slow) {
      this._high = 0;
      if (this._downBlockT > 0) {
        this._low = 0;
      } else {
        const severe = fps < T * this.severeRatio;
        if (++this._low >= this.confirmWindows || severe) next = this.level + (severe ? 2 : 1);
      }
    } else if (fps >= room) {
      this._low = 0;
      if (++this._high >= this.confirmWindows) next = this.level - 1;
    } else {
      this._low = 0;
      this._high = 0;
    }
    const last = this.levelCount - 1;
    if (next > last) next = last;
    if (next < this.ceilingLevel) next = this.ceilingLevel;
    if (next === this.level) return false;

    if (next > this.level) {
      this._savedCeilingLevel = this.ceilingLevel;
      this._savedCeilingT = this._ceilingT;
      this._savedRetry = this.retryDelay;
      this._savedFailLevel = this._failLevel;
      this._pending = this.revertIneffective;
      this._pendingFrom = this.level;
      this._pendingFps = fps;
      // Backed off: hold at or below this level, longer each time the same level fails again.
      this.retryDelay = next === this._failLevel
        ? Math.min(this.maxRetrySeconds, this.retryDelay * 2)
        : this.baseRetrySeconds;
      this._failLevel = next;
      this.ceilingLevel = next;
      this._ceilingT = this.retryDelay;
    }
    this._apply(next);
    return true;
  }

  _apply(level) {
    this.level = level;
    this.scale = this.levelScales[level];
    this.msaa = this.levelMsaa[level];
    this._cool = this.cooldownSeconds;
    this._low = 0;
    this._high = 0;
    this._winT = 0; this._winN = 0; this._gpuSum = 0; this._gpuN = 0;
    this.changes++;
    this._notify();
  }

  _notify() {
    if (this.onChange) this.onChange(this.scale, this.msaa, this);
    const targets = this._targets;
    for (let i = 0; i < targets.length; i++) this._applyTarget(targets[i]);
  }

  _applyTarget(t) {
    if (t.fn) {
      t.fn(this.scale, this.msaa, this);
      return;
    }
    const pr = t.base * this.scale;
    if (t.renderer.getPixelRatio?.() === pr) return;
    t.renderer.setPixelRatio(pr);
  }

  /**
   * Applies the governed scale to a renderer (`setPixelRatio(basePixelRatio * scale)`) or a callback
   * `(scale, msaa, governor) => void`, now and on every change.
   * @param {((scale: number, msaa: number, governor: ResolutionGovernor) => void)|{ setPixelRatio(ratio: number): void, getPixelRatio?(): number }} target
   * @param {{ basePixelRatio?: number }} [options] Pixel ratio at scale 1 (default: the renderer's current ratio).
   * @returns {() => void} Detaches the target.
   */
  attach(target, { basePixelRatio } = {}) {
    let entry;
    if (typeof target === "function") {
      entry = { fn: target, renderer: null, base: 1 };
    } else if (target && typeof target.setPixelRatio === "function") {
      const base = basePixelRatio ?? target.getPixelRatio?.() ?? 1;
      entry = { fn: null, renderer: target, base };
    } else {
      throw new TypeError("ResolutionGovernor.attach: expected a function or an object with setPixelRatio()");
    }
    this._targets.push(entry);
    this._applyTarget(entry);
    return () => {
      const idx = this._targets.indexOf(entry);
      if (idx >= 0) this._targets.splice(idx, 1);
    };
  }
}
