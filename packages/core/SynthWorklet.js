// Sample-accurate procedural engine + airflow synthesiser for AudioWorklet. The DSP core (`SynthEngineDsp`) is a
// plain class that also runs in Node / Workers for offline rendering and tests; the worklet module text is built
// from that same class's source, so what is tested is byte-for-byte what plays.
//   engine: a crank phase triggers one decaying combustion pulse per firing (cylinders/2 per revolution,
//           per-cylinder imbalance + seeded jitter), rung through three band-pass exhaust resonances;
//   propeller: blade-pass tone as phase-modulated sine whose FM index grows with rpm;
//   air: decorrelated L/R band-passed noise whose level follows airspeed² with slow gusts, plus low rumble.
//
// Portions ported from lauramionel/cayley-flight-simulator js/engine-worklet.js — MIT, Copyright (c) 2026 Lionel Mora
import { SvfFilter } from "./SynthAudio.js";

/** AudioWorklet processor name registered by {@link registerSynthWorklet}. */
export const SYNTH_ENGINE_PROCESSOR_NAME = "3a-synth-engine";

/**
 * AudioParam descriptors of the engine node (all k-rate; the DSP smooths them per sample internally).
 * `airspeed` is in m/s, `cylinders` is rounded to an integer in [1, 16].
 * @type {ReadonlyArray<Readonly<{ name: "rpm" | "load" | "throttle" | "cylinders" | "airspeed", defaultValue: number, minValue: number, maxValue: number, automationRate: "k-rate" }>>}
 */
export const SYNTH_ENGINE_PARAMETERS = Object.freeze([
  Object.freeze({ name: "rpm", defaultValue: 800, minValue: 0, maxValue: 20000, automationRate: "k-rate" }),
  Object.freeze({ name: "load", defaultValue: 0.3, minValue: 0, maxValue: 1, automationRate: "k-rate" }),
  Object.freeze({ name: "throttle", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" }),
  Object.freeze({ name: "cylinders", defaultValue: 4, minValue: 1, maxValue: 16, automationRate: "k-rate" }),
  Object.freeze({ name: "airspeed", defaultValue: 0, minValue: 0, maxValue: 400, automationRate: "k-rate" }),
]);

/**
 * @typedef {{
 *   rpm?: number, load?: number, throttle?: number, cylinders?: number, airspeed?: number,
 *   blades?: number, cylinderImbalance?: number, jitter?: number, smoothing?: number, gain?: number,
 *   exhaustTuning?: number, gustiness?: number, seed?: number
 * }} SynthEngineOptions
 * - `blades`: propeller blade count (0 = no propeller tone).
 * - `cylinderImbalance` 0..1: per-cylinder pulse-strength spread (seeded); `jitter` 0..1: per-firing random spread.
 * - `smoothing`: parameter smoothing time constant in seconds; `gain`: output gain.
 * - `exhaustTuning`: scales the 92 / 215 / 470 Hz exhaust resonances; `gustiness`: wind gust depth (1 = default).
 */

/**
 * Engine / propeller / wind synthesiser. Set `rpm`, `load`, `throttle`, `cylinders`, `airspeed` (or call
 * `setParams()`), then `process()` any range; work is done in ≤128-sample chunks and targets are approached with an
 * exact exponential smoother, so the sound does not depend on the caller's block size. Deterministic for a given seed
 * and call sequence. Automation targets, smoothed values, phases, noise state and scratch buffers live in typed
 * arrays, so `process()` and the parameter setters allocate nothing, even in V8 (which boxes doubles stored into
 * object fields). Self-contained apart from the injected filter class so it can be serialised into the worklet.
 */
export class SynthEngineDsp {
  /**
   * @param {number} [sampleRate]
   * @param {SynthEngineOptions} [options]
   * @param {typeof SvfFilter} [FilterClass] filter implementation (the worklet injects its serialised copy)
   */
  constructor(sampleRate = 48000, options = {}, FilterClass = SvfFilter) {
    const o = options || {};
    this.sampleRate = sampleRate;
    /**
     * Automation targets `[rpm, load, throttle, cylinders, airspeed]` (same order as SYNTH_ENGINE_PARAMETERS).
     * The named accessors write here; writing elements directly from another typed array avoids even the
     * caller-side boxing of a double argument.
     * @type {Float64Array}
     */
    this.targets = new Float64Array(5);
    this.targets[0] = 800;
    this.targets[1] = 0.3;
    this.targets[3] = 4;
    // [0] rpm [1] load [2] throttle [3] airspeed (smoothed) [4] firing phase [5] blade phase
    // [6] combustion excitation [7] gust low-pass [8] cylinder index
    this._st = new Float64Array(9);
    this._rng = new Uint32Array(1);
    this._cylRand = new Float64Array(16);
    const B = 128;
    this._noise = new Float64Array(3 * B);
    this._exc = new Float64Array(B);
    this._prop = new Float64Array(B);
    this._w1 = new Float64Array(B);
    this._w2 = new Float64Array(B);
    this._ws = new Float64Array(B);
    this._r1 = new Float64Array(B);
    this._r2 = new Float64Array(B);
    this._r3 = new Float64Array(B);
    this._m = new Float64Array(B);
    this._wl = new Float64Array(B);
    this._wr = new Float64Array(B);
    this._rb = new Float64Array(B);
    this.blades = 0;
    this.cylinderImbalance = 0.2;
    this.jitter = 0.1;
    this.smoothing = 0.03;
    this.gain = 1;
    this.exhaustTuning = 1;
    this.gustiness = 1;
    this.seed = 1;
    this.setParams(o);
    this._ex1 = new FilterClass(sampleRate, 92, 1 / 0.35);
    this._ex2 = new FilterClass(sampleRate, 215, 1 / 0.28);
    this._ex3 = new FilterClass(sampleRate, 470, 1 / 0.4);
    this._mech = new FilterClass(sampleRate, 1400, 1 / 0.9);
    this._windL = new FilterClass(sampleRate, 260, 1 / 1.3);
    this._windR = new FilterClass(sampleRate, 260, 1 / 1.3);
    this._rumble = new FilterClass(sampleRate, 110, 1 / 1.2);
    this.reset();
  }

  /** Target crank speed (rev/min). @returns {number} */
  get rpm() { return this.targets[0]; }
  set rpm(v) { this.targets[0] = v; }
  /** Engine load 0..1: combustion pulse strength and exhaust level. @returns {number} */
  get load() { return this.targets[1]; }
  set load(v) { this.targets[1] = v; }
  /** Throttle 0..1: intake/mechanical noise and exhaust drive. @returns {number} */
  get throttle() { return this.targets[2]; }
  set throttle(v) { this.targets[2] = v; }
  /** Cylinder count (4-stroke: cylinders/2 firings per revolution), rounded into [1, 16]. @returns {number} */
  get cylinders() { return this.targets[3]; }
  set cylinders(v) { this.targets[3] = v; }
  /** Airspeed in m/s: wind level ∝ airspeed². @returns {number} */
  get airspeed() { return this.targets[4]; }
  set airspeed(v) { this.targets[4] = v; }

  /**
   * Assigns any known parameter / option keys present on `p` (no allocation).
   * @param {SynthEngineOptions} p
   * @returns {this}
   */
  setParams(p) {
    if (p.rpm !== undefined) this.rpm = p.rpm;
    if (p.load !== undefined) this.load = p.load;
    if (p.throttle !== undefined) this.throttle = p.throttle;
    if (p.cylinders !== undefined) this.cylinders = p.cylinders;
    if (p.airspeed !== undefined) this.airspeed = p.airspeed;
    if (p.blades !== undefined) this.blades = p.blades;
    if (p.cylinderImbalance !== undefined) this.cylinderImbalance = p.cylinderImbalance;
    if (p.jitter !== undefined) this.jitter = p.jitter;
    if (p.smoothing !== undefined) this.smoothing = p.smoothing;
    if (p.gain !== undefined) this.gain = p.gain;
    if (p.exhaustTuning !== undefined) this.exhaustTuning = p.exhaustTuning;
    if (p.gustiness !== undefined) this.gustiness = p.gustiness;
    if (p.seed !== undefined) this.seed = p.seed;
    return this;
  }

  /**
   * Clears oscillator/filter state, re-seeds the noise stream and snaps smoothed values to the current targets.
   * @returns {this}
   */
  reset() {
    this._rng[0] = this.seed >>> 0;
    for (let c = 0; c < 16; c++) this._cylRand[c] = this._rand();
    const st = this._st, p = this.targets;
    st.fill(0);
    st[0] = Math.max(0, p[0]);
    st[1] = p[1];
    st[2] = p[2];
    st[3] = Math.max(0, p[4]);
    this._ex1.reset();
    this._ex2.reset();
    this._ex3.reset();
    this._mech.reset();
    this._windL.reset();
    this._windR.reset();
    this._rumble.reset();
    return this;
  }

  /** Mulberry32 step (same stream as action-3d `createSeededRng`). @returns {number} [0, 1) */
  _rand() {
    const s = (this._rng[0] + 0x6d2b79f5) >>> 0;
    this._rng[0] = s;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * Renders `[start, end)` into `left` / `right`; with `right` null a mono mix is written to `left`.
   * @param {Float32Array} left
   * @param {Float32Array | null} [right]
   * @param {number} [start]
   * @param {number} [end]
   */
  process(left, right = null, start = 0, end = left.length) {
    for (let s = start; s < end; s += 128) this._render(left, right, s, Math.min(end, s + 128));
  }

  _render(left, right, start, end) {
    const n = end - start;
    const sr = this.sampleRate, st = this._st, p = this.targets;
    const TWO_PI = Math.PI * 2;
    // exact exponential smoothing over n samples: identical result however the range is chunked
    const a = 1 - Math.exp(-n / (Math.max(1e-4, this.smoothing) * sr));
    const rpm0 = st[0];
    st[0] += (Math.max(0, p[0]) - st[0]) * a;
    st[1] += (p[1] - st[1]) * a;
    st[2] += (p[2] - st[2]) * a;
    st[3] += (Math.max(0, p[4]) - st[3]) * a;
    const rpm1 = st[0];
    const load = Math.min(1, Math.max(0, st[1]));
    const thr = Math.min(1, Math.max(0, st[2]));
    const V = st[3];
    const cyl = Math.max(1, Math.min(16, Math.round(p[3])));
    const firesPerRev = cyl * 0.5;
    const blades = Math.max(0, this.blades);
    const rpmMid = 0.5 * (rpm0 + rpm1);
    const rpmN = Math.min(1.2, rpmMid / 2700);
    const pulseDecay = Math.exp(-1 / (sr * 0.0035));
    const pulse = 0.35 + 0.65 * load;
    const engGain = (0.55 + 0.45 * load) * (0.5 + 0.5 * Math.min(1, rpmMid / 800));
    const propAmp = blades > 0 ? Math.pow(rpmN, 2.3) * 0.2 : 0;
    const beta = 0.3 + 1.9 * rpmN * rpmN;
    const mechGain = (0.02 + 0.05 * thr) * rpmN;
    const tune = this.exhaustTuning;
    const e1 = this._ex1, e2 = this._ex2, e3 = this._ex3, mech = this._mech, wl = this._windL, wr = this._windR;
    e1.setCutoff(92 * tune);
    e2.setCutoff(215 * tune);
    e3.setCutoff(470 * tune);
    wl.setCutoff(260 + 13 * V);
    wr.setCutoff(260 + 13 * V);
    const v62 = V / 62, v55 = V / 55;
    // level ∝ airspeed²; 1/√fc cancels the band-pass noise-bandwidth growth as the whistle rises with speed
    const windGain = Math.min(1.3, v62 * v62) * 0.2 * Math.sqrt(260 / wl.cutoff);
    const rumbleGain = 0.012 * Math.min(1.5, v55 * v55);
    const gustK = 1 - Math.exp(-1 / (0.026 * sr));
    const gustDepth = 22 * this.gustiness;
    const drive = 1.5 + thr;
    const outGain = 0.6 * this.gain;
    const imb = this.cylinderImbalance, jit = this.jitter;
    const revScale = 1 / (60 * sr);

    // 1. three uniform deviates per sample (Mulberry32, inlined to keep the state unboxed)
    const noise = this._noise;
    let rs = this._rng[0];
    for (let j = 0, m = 3 * n; j < m; j++) {
      rs = (rs + 0x6d2b79f5) >>> 0;
      let t = Math.imul(rs ^ (rs >>> 15), 1 | rs);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      noise[j] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    this._rng[0] = rs;

    // 2. crank: one decaying combustion pulse per firing; propeller blade-pass phase
    const exc = this._exc, prop = this._prop, w1a = this._w1, w2a = this._w2, ws = this._ws, cylRand = this._cylRand;
    let firePhase = st[4], bladePhase = st[5], e = st[6], cylIdx = st[8];
    for (let j = 0; j < n; j++) {
      const w1 = noise[3 * j] * 2 - 1, w2 = noise[3 * j + 1] * 2 - 1, wj = noise[3 * j + 2];
      w1a[j] = w1;
      w2a[j] = w2;
      ws[j] = w1 + w2;
      const rev = (rpm0 + (rpm1 - rpm0) * (j / n)) * revScale;
      firePhase += rev * firesPerRev;
      if (firePhase >= 1) {
        firePhase -= Math.floor(firePhase);
        cylIdx = cylIdx + 1 >= cyl ? 0 : cylIdx + 1;
        e += (1 - imb * cylRand[cylIdx]) * pulse * (1 - jit + 2 * jit * wj);
      }
      e *= pulseDecay;
      exc[j] = e;
      bladePhase += rev * blades;
      if (bladePhase >= 1) bladePhase -= Math.floor(bladePhase);
      const ph = bladePhase * TWO_PI;
      prop[j] = propAmp > 0 ? Math.sin(ph + beta * Math.sin(ph)) * propAmp : 0;
    }
    st[4] = firePhase;
    st[5] = bladePhase;
    st[6] = e;
    st[8] = cylIdx;

    // 3. resonators and noise shaping (unity-peak band-passes, rescaled by q to the raw band-pass gain)
    const r1 = e1.processBlock(exc, this._r1, 1, 0, n);
    const r2 = e2.processBlock(exc, this._r2, 1, 0, n);
    const r3 = e3.processBlock(exc, this._r3, 1, 0, n);
    const mo = mech.processBlock(w1a, this._m, 1, 0, n);
    const wlo = wl.processBlock(w1a, this._wl, 1, 0, n);
    const wro = wr.processBlock(w2a, this._wr, 1, 0, n);
    const rb = this._rumble.processBlock(ws, this._rb, 0, 0, n);

    // 4. mix, gusts, soft clip
    const g1 = 0.95 * e1.q * engGain * 0.42, g2 = 0.55 * e2.q * engGain * 0.42, g3 = 0.28 * e3.q * engGain * 0.42;
    const gm = mechGain * mech.q, gw = windGain * wl.q;
    let slow = st[7];
    for (let j = 0; j < n; j++) {
      const core = r1[j] * g1 + r2[j] * g2 + r3[j] * g3 + prop[j] + mo[j] * gm;
      slow += (w2a[j] - slow) * gustK;
      const gust = Math.max(0, 1 + gustDepth * slow) * gw;
      const low = rb[j] * rumbleGain;
      const l = Math.tanh((core + wlo[j] * gust + low) * drive) * outGain;
      const r = Math.tanh((core + wro[j] * gust + low) * drive) * outGain;
      const i = start + j;
      if (right) {
        left[i] = l;
        right[i] = r;
      } else left[i] = 0.5 * (l + r);
    }
    st[7] = slow;
  }
}

function buildProcessorSource(name) {
  const reads = SYNTH_ENGINE_PARAMETERS.map((p, i) => `    t[${i}] = parameters.${p.name}[0];`).join("\n");
  return `// 3a SynthWorklet processor (generated from packages/core/SynthWorklet.js)
const SvfFilter3a = (${SvfFilter.toString()});
const SynthEngineDsp3a = (${SynthEngineDsp.toString()});
const PARAMS3a = ${JSON.stringify(SYNTH_ENGINE_PARAMETERS)};
class SynthEngineProcessor3a extends AudioWorkletProcessor {
  static get parameterDescriptors() { return PARAMS3a; }
  constructor(options) {
    super();
    this.dsp = new SynthEngineDsp3a(sampleRate, (options && options.processorOptions) || {}, SvfFilter3a);
    this.alive = true;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === "dispose") this.alive = false;
      else if (m.type === "reset") this.dsp.reset();
      else if (m.type === "options" && m.options) this.dsp.setParams(m.options);
    };
  }
  process(inputs, outputs, parameters) {
    const out = outputs[0];
    if (!out || out.length === 0) return this.alive;
    const d = this.dsp, t = d.targets;
${reads}
    d.process(out[0], out.length > 1 ? out[1] : null);
    for (let c = 2; c < out.length; c++) out[c].set(out[0]);
    return this.alive;
  }
}
registerProcessor(${JSON.stringify(name)}, SynthEngineProcessor3a);
`;
}

/**
 * Complete AudioWorklet module source (self-contained, no imports): registers {@link SYNTH_ENGINE_PROCESSOR_NAME}.
 * Port messages: `{ type: "options", options: SynthEngineOptions }`, `{ type: "reset" }`, `{ type: "dispose" }`
 * (the processor returns false and is collected once disconnected).
 * @type {string}
 */
export const SYNTH_WORKLET_SOURCE = buildProcessorSource(SYNTH_ENGINE_PROCESSOR_NAME);

const _modules = new WeakMap();

/**
 * Loads the synth worklet module into `ctx` (once per context, via a Blob URL) and creates an engine node.
 * Drive it with `node.parameters.get("rpm").setTargetAtTime(...)` etc.
 * @param {BaseAudioContext} ctx context with `audioWorklet` (secure context required in browsers)
 * @param {{ processorOptions?: SynthEngineOptions, parameterData?: Partial<Record<"rpm" | "load" | "throttle" | "cylinders" | "airspeed", number>>,
 *   outputChannelCount?: number, AudioWorkletNodeClass?: typeof AudioWorkletNode }} [options]
 *   `AudioWorkletNodeClass` lets wrappers such as standardized-audio-context supply their node constructor.
 * @returns {Promise<AudioWorkletNode>}
 */
export async function registerSynthWorklet(ctx, { processorOptions = {}, parameterData = {}, outputChannelCount = 2, AudioWorkletNodeClass = globalThis.AudioWorkletNode } = {}) {
  if (!ctx || !ctx.audioWorklet) throw new Error("registerSynthWorklet: context has no audioWorklet (AudioWorklet needs a secure context)");
  if (typeof AudioWorkletNodeClass !== "function") throw new Error("registerSynthWorklet: AudioWorkletNode is unavailable");
  let pending = _modules.get(ctx);
  if (!pending) {
    const url = URL.createObjectURL(new Blob([SYNTH_WORKLET_SOURCE], { type: "text/javascript" }));
    pending = Promise.resolve(ctx.audioWorklet.addModule(url)).finally(() => URL.revokeObjectURL(url));
    pending.catch(() => _modules.delete(ctx));
    _modules.set(ctx, pending);
  }
  await pending;
  return new AudioWorkletNodeClass(ctx, SYNTH_ENGINE_PROCESSOR_NAME, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [outputChannelCount],
    processorOptions,
    parameterData,
  });
}
