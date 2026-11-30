// Scriptable debug bridge published as window.__3A_DEBUG__ (plus optional legacy aliases). `attach()` binds one
// runtime-control contract (ready / state / step / setKey / reset / pause / resume) shared by 3a/3d, 3a/vehicle and
// 3a/2d, so the browser console, the `3a qa` runner and the E2E suite drive every runtime the same way.
import { createDeterministicRng } from "./DeterministicRng.js";

const GLOBAL_NAME = "__3A_DEBUG__";
const DEFAULT_QA_SEED = 20260417;
const MAX_SEED = 0xffffffff;
const MAX_STEP_SECONDS = 1;
const MAX_STEP_FRAMES = 36000;
const HOOK_NAMES = ["isReady", "state", "step", "render", "setKey", "clearInput", "reset", "startLoop", "stopLoop", "stats", "sendAction", "runSelfTests"];

const isSeed = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_SEED;

function assertSeed(seed) {
  if (!isSeed(seed)) throw new RangeError(`[3a debug] seed must be an integer within [0, ${MAX_SEED}], got ${String(seed)}`);
}

/**
 * Parses the debug URL flags every runtime honours: `?qa=1` hands the simulation clock to the bridge (no realtime loop
 * until `resume()`), `?seed=<uint32>` makes `Math.random` deterministic. `qa=1` without a valid seed uses a fixed default.
 */
function readDebugQuery(search = globalThis.location?.search ?? "") {
  const params = new URLSearchParams(search);
  const qa = params.get("qa") === "1";
  const raw = params.get("seed");
  // Number("") is 0, so an empty value is rejected explicitly.
  const seed = raw === null || raw.trim() === "" ? NaN : Number(raw);
  if (raw !== null && !isSeed(seed)) console.warn(`[3a debug] ignoring ?seed=${raw}: expected an integer within [0, ${MAX_SEED}]`);
  return { qa, seed: isSeed(seed) ? seed : qa ? DEFAULT_QA_SEED : null };
}

export class DebugBridge {
  /** `qa` and `seed` default to the page URL flags (see `readDebugQuery`); pass them to force a mode without a URL. */
  constructor({ maxLog = 500, aliases = [], qa, seed } = {}) {
    if (!(maxLog >= 1)) throw new RangeError(`DebugBridge maxLog must be >= 1, got ${maxLog}`);
    if (!Array.isArray(aliases) || aliases.some((name) => typeof name !== "string" || !name)) {
      throw new TypeError("DebugBridge aliases must be an array of non-empty global names");
    }
    const flags = readDebugQuery();
    const initialSeed = seed !== undefined ? seed : flags.seed;
    if (initialSeed !== null) assertSeed(initialSeed);
    this.log = [];
    this.maxLog = maxLog;
    this.aliases = aliases;
    this.qa = !!(qa ?? flags.qa);
    /** True while the bridge holds the simulation clock: runtimes must not start their realtime loop. */
    this.paused = this.qa;
    /** Active `Math.random` seed, or null while `Math.random` is untouched. */
    this.seed = null;
    this.timeFn = () => 0;
    this.hooks = null;
    this._frameKeys = null;
    this._seededRandom = null;
    this._nativeRandom = null;
    this.api = {
      log: this.log,
      extend: (nameOrMembers, value) => this.extend(nameOrMembers, value),
    };
    if (initialSeed !== null) this._restartRandom(initialSeed);
  }

  setClock(fn) {
    if (typeof fn !== "function") throw new TypeError("DebugBridge.setClock expects a function returning seconds");
    this.timeFn = fn;
  }

  /** Appends a timestamped entry to the bounded event log. A clock that is not ticking yet stamps `t: 0`. */
  record(entry) {
    const t = Number(this.timeFn());
    this.log.push({ t: Number.isFinite(t) ? +t.toFixed(3) : 0, ...entry });
    if (this.log.length > this.maxLog) this.log.shift();
  }

  /** Adds game-specific members to the published API: `extend({ ...members })` (getters preserved) or `extend(name, value)`. */
  extend(nameOrMembers, value) {
    if (nameOrMembers !== null && typeof nameOrMembers === "object") {
      Object.defineProperties(this.api, Object.getOwnPropertyDescriptors(nameOrMembers));
    } else if (typeof nameOrMembers === "string" && nameOrMembers) {
      // defineProperty, not assignment: a game may replace a getter-only contract member.
      Object.defineProperty(this.api, nameOrMembers, { value, writable: true, enumerable: true, configurable: true });
    } else {
      throw new TypeError("DebugBridge.extend expects an object of members or a (name, value) pair");
    }
    return this;
  }

  /**
   * Binds the runtime-control contract to a simulation. Hooks merge across calls, so an engine attaches its loop and
   * the game adds `reset` later. Every hook is optional; calling a contract method without its hook throws.
   *   isReady()                 booted and steppable (default: true once attached)
   *   state()                   JSON-serializable snapshot of the live simulation
   *   step(dt)                  advances exactly one fixed frame: simulation first, then render
   *   render()                  presents the current state without advancing time
   *   setKey(code, isDown)      injects a scripted key / mouse-button edge
   *   clearInput()              releases every held input and drops pending edges
   *   reset()                   restores the initial simulation state
   *   startLoop() / stopLoop()  realtime loop control; `startLoop` must do nothing while `bridge.paused`
   *   stats()                   optional JSON-serializable runtime/kinematics stats snapshot
   *   sendAction(action)        optional state-driven action dispatcher for scripted QA
   *   runSelfTests()            optional project invariant self-tests returning pass/fail checks
   */
  attach(hooks) {
    if (hooks === null || typeof hooks !== "object") throw new TypeError("DebugBridge.attach expects an object of hooks");
    for (const [name, fn] of Object.entries(hooks)) {
      if (!HOOK_NAMES.includes(name)) {
        throw new TypeError(`DebugBridge.attach: unknown hook "${name}" (expected one of ${HOOK_NAMES.join(", ")})`);
      }
      if (typeof fn !== "function") throw new TypeError(`DebugBridge.attach: hook "${name}" must be a function`);
    }
    const first = !this.hooks;
    this.hooks = { ...this.hooks, ...hooks };
    if (first) {
      const bridge = this;
      this.extend({
        get ready() { return bridge.ready; },
        get qa() { return bridge.qa; },
        get paused() { return bridge.paused; },
        get seed() { return bridge.seed; },
        state: () => this.state(),
        step: (dt, frames) => this.step(dt, frames),
        setKey: (code, isDown) => this.setKey(code, isDown),
        reset: (seed) => this.reset(seed),
        pause: () => this.pause(),
        resume: () => this.resume(),
        hasHook: (name) => this.hasHook(name),
      });
    }
    // Publish optional QA hooks only once attached so runners can feature-detect them cleanly.
    if ("stats" in hooks) this.extend("stats", () => this.stats());
    if ("sendAction" in hooks) this.extend("sendAction", (action) => this.sendAction(action));
    if ("runSelfTests" in hooks) this.extend("runSelfTests", () => this.runSelfTests());
    return this;
  }

  get ready() {
    return !!this.hooks && (this.hooks.isReady ? !!this.hooks.isReady() : true);
  }

  state() {
    return this._hook("state")();
  }

  /** Takes the simulation clock, advances `frames` fixed steps of `dt` seconds and returns the published `state()`. */
  step(dt = 1 / 60, frames = 1) {
    const step = this._hook("step");
    if (typeof dt !== "number" || !(dt > 0 && dt <= MAX_STEP_SECONDS)) {
      throw new RangeError(`[3a debug] step(dt, frames): dt must be within (0, ${MAX_STEP_SECONDS}] seconds, got ${String(dt)}`);
    }
    if (!Number.isInteger(frames) || frames < 1 || frames > MAX_STEP_FRAMES) {
      throw new RangeError(`[3a debug] step(dt, frames): frames must be an integer within [1, ${MAX_STEP_FRAMES}], got ${String(frames)}`);
    }
    if (!this.ready) throw new Error("[3a debug] step() called before the runtime is ready; wait for ready === true");
    this.pause();
    for (let i = 0; i < frames; i++) {
      if (this._frameKeys) this._rekeyRandom();
      step(dt);
    }
    return this.api.state();
  }

  setKey(code, isDown) {
    const setKey = this._hook("setKey");
    if (typeof code !== "string" || !code) {
      throw new TypeError(`[3a debug] setKey(code, isDown): code must be a KeyboardEvent.code string, got ${String(code)}`);
    }
    setKey(code, !!isDown);
  }

  /**
   * Restores the initial simulation state and returns the published `state()`. With a seed (or one already active
   * from `?seed=` or an earlier reset) the `Math.random` stream restarts first, so the same inputs replay identically.
   * Games boot through this method too: a `?qa=1&seed=N` page load and a later `reset(N)` are then the same state.
   */
  reset(seed = this.seed) {
    const reset = this._hook("reset");
    if (seed !== null) assertSeed(seed);
    this.hooks.clearInput?.();
    this.log.length = 0;
    if (seed !== null) this._restartRandom(seed);
    reset();
    this.hooks.render?.();
    return this.api.state();
  }

  /** Takes the simulation clock: stops the realtime loop and keeps it stopped until `resume()`. */
  pause() {
    this.paused = true;
    this.hooks?.stopLoop?.();
  }

  resume() {
    this.paused = false;
    this.hooks?.startLoop?.();
  }

  /** Returns true when a runtime hook with `name` is attached. */
  hasHook(name) {
    return typeof this.hooks?.[name] === "function";
  }

  /** Returns runtime/kinematics stats from the attached `stats` hook. */
  stats() {
    return this._hook("stats")();
  }

  /** Dispatches a structured QA action object to the attached `sendAction` hook. */
  sendAction(action) {
    const sendAction = this._hook("sendAction");
    if (action === null || typeof action !== "object" || Array.isArray(action)) {
      throw new TypeError("[3a debug] sendAction(action): action must be a non-null plain object");
    }
    return sendAction(action);
  }

  /** Runs project-defined invariant checks via the attached `runSelfTests` hook. */
  runSelfTests() {
    return this._hook("runSelfTests")();
  }

  install() {
    if (typeof window === "undefined") return this;
    window[GLOBAL_NAME] = this.api;
    for (const alias of this.aliases) window[alias] = this.api;
    if (this.qa) {
      console.info(`[3a debug] ?qa=1 holds the realtime loop: drive it with ${GLOBAL_NAME}.step(dt, frames) and .reset(seed), or call .resume().`);
    }
    return this;
  }

  /** Removes the published globals that still point at this bridge and restores the `Math.random` it replaced. */
  uninstall() {
    if (typeof window !== "undefined") {
      for (const name of [GLOBAL_NAME, ...this.aliases]) {
        if (window[name] === this.api) delete window[name];
      }
    }
    if (this._seededRandom && Math.random === this._seededRandom) Math.random = this._nativeRandom;
    this._frameKeys = null;
    this._seededRandom = null;
    this._nativeRandom = null;
    this.seed = null;
    return this;
  }

  /**
   * Routes `Math.random` through Mulberry32 streams derived from `seed` until `uninstall()`. A fresh stream is keyed
   * here and again before every scripted frame, because the simulation shares `Math.random` with presentation code
   * whose draw count is not replay-stable: three.js takes object UUIDs from it, so the first render after boot
   * consumes values that a later `reset()` does not. On one continuous stream that offset would shift every
   * simulation draw after it; re-keying confines it to the frame it happens in.
   */
  _restartRandom(seed) {
    if (!this._seededRandom) this._nativeRandom = Math.random;
    this.seed = seed;
    this._frameKeys = createDeterministicRng(seed);
    this._rekeyRandom();
  }

  _rekeyRandom() {
    this._seededRandom = createDeterministicRng(this._frameKeys() * 0x100000000);
    Math.random = this._seededRandom;
  }

  _hook(name) {
    const fn = this.hooks?.[name];
    if (!fn) throw new Error(`[3a debug] ${name}() is unavailable: no "${name}" hook is attached (DebugBridge.attach({ ${name} }))`);
    return fn;
  }
}
