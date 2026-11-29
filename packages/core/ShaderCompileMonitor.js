// Portions ported from pixijs/open-games kuzushi/src/gpu/compiles.ts — MIT, Copyright 2025 PixiJS
// Portions ported from kevintngo/procedural-rpg src/gfx/renderer.js — MIT, Copyright (c) 2026 kevintngo
//
// Counts the WebGL2 shader compiles and program links a renderer performs, so a game can prove that loading compiled
// everything play draws and catch anything that compiles later (a first-draw hitch). three.js creates programs on the
// first draw that needs them, so a frame that leaves `total` unchanged drew only what was compiled before.
//
// Only the context *instance* is patched (own `compileShader` / `linkProgram` properties), never the prototype, so it
// composes with tools that wrap the prototype; `detach()` restores the previous own property unless something has
// replaced the wrapper since.
//
// `GpuTimerQuery` wraps EXT_disjoint_timer_query_webgl2 (TIME_ELAPSED_EXT) with a small preallocated query ring and
// degrades to a no-op when the extension is missing.

const QUERY_RESULT = 0x8866;
const QUERY_RESULT_AVAILABLE = 0x8867;
const SHADER_NAME_RE = /#define SHADER_NAME[ \t]*([^\r\n]*)/;
const SHADER_TYPE_RE = /#define SHADER_TYPE[ \t]*([^\r\n]*)/;

/** FNV-1a 32-bit hash, so the same source always yields the same label. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

function resolveContext(glOrRenderer) {
  if (!glOrRenderer) return null;
  if (typeof glOrRenderer.getContext === "function" && typeof glOrRenderer.compileShader !== "function") {
    return glOrRenderer.getContext() || null;
  }
  return glOrRenderer;
}

/** Sets `value` as `target[name]` (own property); returns a restore function that is a no-op if replaced since. */
function replaceOwn(target, name, value) {
  const own = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { value, configurable: true, writable: true, enumerable: own ? own.enumerable : false });
  return () => {
    if (target[name] !== value) return;
    if (own === undefined) delete target[name];
    else Object.defineProperty(target, name, own);
  };
}

/**
 * @typedef {object} CompileEvent
 * @property {"shader"|"program"} kind
 * @property {string} label Non-empty `SHADER_NAME` define (three.js: `material.name`), else `SHADER_TYPE`
 *   (three.js: `material.type`), else `glsl#<hash of the source>`; programs join
 *   their attached shaders' labels with ` + `.
 * @property {number} seq 1-based compile sequence number.
 * @property {number} frame `frame` counter (number of `markFrame()` calls) when it happened.
 * @property {number} at `performance.now()` when it was requested.
 */

/**
 * @typedef {object} CompileCheckpoint
 * @property {number} total
 * @property {number} frame
 */

/**
 * @typedef {object} CompileFrameRecord
 * @property {number} frames Frames marked while recording.
 * @property {number} compiles Compiles (shaders + programs) while recording.
 * @property {number} compileFrames Frames that compiled anything.
 * @property {number} maxCompilesPerFrame
 * @property {string[]} labels Distinct labels compiled while recording (only those still in the event log).
 */

/**
 * Counts shader compiles / program links on a WebGL2 context instance, with labels and per-frame bookkeeping.
 */
export class ShaderCompileMonitor {
  /**
   * @param {WebGL2RenderingContext|{ getContext(): WebGL2RenderingContext }|null} [glOrRenderer] Attaches at once when given.
   * @param {{ maxEvents?: number, labels?: boolean }} [options] `maxEvents` caps the event log (ring); `labels: false`
   *   skips reading shader sources (counts only).
   */
  constructor(glOrRenderer = null, { maxEvents = 256, labels = true } = {}) {
    this.maxEvents = Math.max(1, maxEvents | 0);
    this.captureLabels = !!labels;
    /** @type {WebGL2RenderingContext|null} */
    this.gl = null;
    this.shaders = 0;
    this.programs = 0;
    /** Compiles per label since construction / `reset()`. @type {Map<string, number>} */
    this.labelCounts = new Map();
    /** Most recent compile events, oldest first, at most `maxEvents`. @type {CompileEvent[]} */
    this.events = [];
    /** Number of `markFrame()` calls. */
    this.frame = 0;
    /** Frames marked since the last frame that compiled anything (or since attach). */
    this.framesSinceLastCompile = 0;
    /** Compiles since the last `markFrame()`. */
    this.compilesThisFrame = 0;
    this._undo = [];
    this._listeners = new Set();
    this._names = new WeakMap();
    this._rec = false;
    this._recFrames = 0;
    this._recCompiles = 0;
    this._recCompileFrames = 0;
    this._recMax = 0;
    this._recSeq = 0;
    if (glOrRenderer) this.attach(glOrRenderer);
  }

  /** Shader compiles + program links counted so far. */
  get total() { return this.shaders + this.programs; }

  /** Whether context methods are currently wrapped. */
  get attached() { return this._undo.length > 0; }

  /**
   * Wraps `compileShader` / `linkProgram` on the context instance (or `renderer.getContext()`).
   * @returns {boolean} `true` when at least one method was wrapped.
   */
  attach(glOrRenderer) {
    this.detach();
    const gl = resolveContext(glOrRenderer);
    if (!gl) return false;
    this.gl = gl;
    const compileShader = gl.compileShader;
    const linkProgram = gl.linkProgram;
    if (typeof compileShader === "function") {
      const self = this;
      this._undo.push(replaceOwn(gl, "compileShader", function compileShaderCounted(shader) {
        const at = nowMs();
        const result = compileShader.call(gl, shader);
        self._record("shader", self.captureLabels ? self._shaderLabel(shader) : "", at);
        return result;
      }));
    }
    if (typeof linkProgram === "function") {
      const self = this;
      this._undo.push(replaceOwn(gl, "linkProgram", function linkProgramCounted(program) {
        const at = nowMs();
        const result = linkProgram.call(gl, program);
        self._record("program", self.captureLabels ? self._programLabel(program) : "", at);
        return result;
      }));
    }
    return this._undo.length > 0;
  }

  /** Restores the wrapped methods (unless something re-wrapped them since) and stops counting. */
  detach() {
    for (let i = this._undo.length - 1; i >= 0; i--) this._undo[i]();
    this._undo.length = 0;
    this.gl = null;
  }

  /** Clears counts, labels, events, frame counters and any recording; stays attached. */
  reset() {
    this.shaders = 0;
    this.programs = 0;
    this.labelCounts.clear();
    this.events.length = 0;
    this.frame = 0;
    this.framesSinceLastCompile = 0;
    this.compilesThisFrame = 0;
    this._rec = false;
    return this;
  }

  /**
   * Calls `listener(event)` for every compile, inside the call that compiled (a stack trace there shows who drew it).
   * @param {(event: CompileEvent) => void} listener
   * @returns {() => void} Unsubscribe.
   */
  on(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _shaderLabel(shader) {
    if (shader && typeof shader === "object") {
      const cached = this._names.get(shader);
      if (cached !== undefined) return cached;
    }
    const src = this.gl?.getShaderSource?.(shader) ?? "";
    const name = SHADER_NAME_RE.exec(src)?.[1].trim() || SHADER_TYPE_RE.exec(src)?.[1].trim();
    const label = name || `glsl#${fnv1a(src)}`;
    if (shader && typeof shader === "object") this._names.set(shader, label);
    return label;
  }

  _programLabel(program) {
    const shaders = this.gl?.getAttachedShaders?.(program);
    if (!shaders || !shaders.length) return "program";
    let label = "";
    for (let i = 0; i < shaders.length; i++) label += (i ? " + " : "") + this._shaderLabel(shaders[i]);
    return label;
  }

  _record(kind, label, at) {
    if (kind === "shader") this.shaders++;
    else this.programs++;
    this.compilesThisFrame++;
    if (this._rec) this._recCompiles++;
    if (label) this.labelCounts.set(label, (this.labelCounts.get(label) || 0) + 1);
    const event = { kind, label, seq: this.total, frame: this.frame, at };
    if (this.events.length >= this.maxEvents) this.events.shift();
    this.events.push(event);
    for (const fn of this._listeners) fn(event);
  }

  /**
   * Closes the current frame: call once per displayed frame after rendering. Allocation-free.
   * @returns {number} Compiles that happened during the frame.
   */
  markFrame() {
    const n = this.compilesThisFrame;
    this.compilesThisFrame = 0;
    this.frame++;
    this.framesSinceLastCompile = n > 0 ? 0 : this.framesSinceLastCompile + 1;
    if (this._rec) {
      this._recFrames++;
      if (n > 0) this._recCompileFrames++;
      if (n > this._recMax) this._recMax = n;
    }
    return n;
  }

  /** Starts a frame recording (e.g. when gameplay begins). */
  startRecording() {
    this._rec = true;
    this._recFrames = 0;
    this._recCompiles = 0;
    this._recCompileFrames = 0;
    this._recMax = 0;
    this._recSeq = this.total;
    return this;
  }

  /** Stops the recording. @returns {CompileFrameRecord} */
  stopRecording() {
    const labels = [];
    for (let i = 0; i < this.events.length; i++) {
      const e = this.events[i];
      if (e.seq > this._recSeq && e.label && !labels.includes(e.label)) labels.push(e.label);
    }
    this._rec = false;
    return {
      frames: this._recFrames,
      compiles: this._recCompiles,
      compileFrames: this._recCompileFrames,
      maxCompilesPerFrame: this._recMax,
      labels,
    };
  }

  /** Snapshot to compare against later. @returns {CompileCheckpoint} */
  checkpoint() {
    return { total: this.total, frame: this.frame };
  }

  /** Compiles since `checkpoint`. @param {CompileCheckpoint} checkpoint */
  compilesSince(checkpoint) {
    return this.total - (checkpoint?.total ?? 0);
  }

  /** Logged events after `checkpoint` (bounded by `maxEvents`). @param {CompileCheckpoint} checkpoint @returns {CompileEvent[]} */
  eventsSince(checkpoint) {
    const from = checkpoint?.total ?? 0;
    const out = [];
    for (let i = 0; i < this.events.length; i++) if (this.events[i].seq > from) out.push(this.events[i]);
    return out;
  }

  /**
   * Throws if anything compiled since `checkpoint`, listing frames and labels — use after entering gameplay.
   * @param {CompileCheckpoint} checkpoint
   * @param {string} [context="gameplay"] Phrase used in the error message.
   */
  assertNoCompilesSince(checkpoint, context = "gameplay") {
    const n = this.compilesSince(checkpoint);
    if (n === 0) return;
    const events = this.eventsSince(checkpoint);
    const lines = events.map((e) => `  frame +${e.frame - (checkpoint?.frame ?? 0)} ${e.kind}: ${e.label || "(unlabelled)"}`);
    if (events.length < n) lines.push(`  ... ${n - events.length} earlier event(s) dropped from the log`);
    throw new Error(`ShaderCompileMonitor: ${n} shader compile(s)/link(s) during ${context}:\n${lines.join("\n")}`);
  }
}

/**
 * GPU frame timing through EXT_disjoint_timer_query_webgl2. Wrap the frame's draw calls in `begin()` / `end()` and
 * call `poll()` once per frame; results arrive a few frames late. Queries are preallocated in a ring
 * (allocation-free per frame); when the ring is full the frame is skipped instead of stalling. A disjoint event
 * (clock change, context switch) discards in-flight results. Without the extension every method is a cheap no-op.
 */
export class GpuTimerQuery {
  /**
   * @param {WebGL2RenderingContext|{ getContext(): WebGL2RenderingContext }|null} glOrRenderer
   * @param {{ poolSize?: number, smoothing?: number }} [options] `smoothing` is the EMA weight of new samples.
   */
  constructor(glOrRenderer, { poolSize = 4, smoothing = 0.15 } = {}) {
    const gl = resolveContext(glOrRenderer);
    this.gl = gl;
    this.ext = gl?.getExtension?.("EXT_disjoint_timer_query_webgl2") || null;
    /** Whether GPU timing is available. */
    this.supported = !!(this.ext && typeof gl.createQuery === "function" && typeof gl.beginQuery === "function");
    this.smoothing = smoothing;
    /** Latest GPU frame time in ms (-1 before the first result). */
    this.lastMs = -1;
    /** Exponentially smoothed GPU frame time in ms (-1 before the first result). */
    this.smoothedMs = -1;
    /** Results received. */
    this.samples = 0;
    /** Results discarded by disjoint events. */
    this.discarded = 0;
    this._queries = [];
    this._read = 0;
    this._write = 0;
    this._pending = 0;
    this._active = false;
    if (this.supported) {
      const n = Math.max(1, poolSize | 0);
      for (let i = 0; i < n; i++) {
        const q = gl.createQuery();
        if (!q) { this.supported = false; break; }
        this._queries.push(q);
      }
      if (!this.supported) this.dispose();
    }
  }

  /** Starts timing; returns `false` when unsupported, already active, or every query is still in flight. */
  begin() {
    if (!this.supported || this._active || this._pending >= this._queries.length) return false;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this._queries[this._write]);
    this._active = true;
    return true;
  }

  /** Ends the timing started by `begin()`. */
  end() {
    if (!this._active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this._active = false;
    this._write = (this._write + 1) % this._queries.length;
    this._pending++;
  }

  /**
   * Collects finished results. Allocation-free.
   * @returns {number} The newest GPU time (ms) obtained by this call, or -1 when none finished.
   */
  poll() {
    if (!this.supported) return -1;
    const gl = this.gl;
    let newest = -1;
    while (this._pending > 0) {
      const q = this._queries[this._read];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE ?? QUERY_RESULT_AVAILABLE)) break;
      if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
        this.discarded += this._pending;
        this._read = this._write;
        this._pending = 0;
        break;
      }
      const ms = gl.getQueryParameter(q, gl.QUERY_RESULT ?? QUERY_RESULT) / 1e6;
      this._read = (this._read + 1) % this._queries.length;
      this._pending--;
      this.lastMs = ms;
      this.smoothedMs = this.smoothedMs < 0 ? ms : this.smoothedMs + (ms - this.smoothedMs) * this.smoothing;
      this.samples++;
      newest = ms;
    }
    return newest;
  }

  /** Deletes the queries; the timer becomes a no-op. */
  dispose() {
    if (this._active) this.end();
    for (let i = 0; i < this._queries.length; i++) this.gl?.deleteQuery?.(this._queries[i]);
    this._queries.length = 0;
    this._pending = 0;
    this.supported = false;
  }
}
