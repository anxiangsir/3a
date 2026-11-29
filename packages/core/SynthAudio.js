// Zero-asset procedural audio toolkit: seamless noise loops, modal (struck) and Karplus–Strong (plucked) voices,
// seeded stereo reverb impulse responses, ITU-R BS.1770-4 integrated loudness + normalisation, a zero-allocation
// TPT state-variable filter, a seekable look-ahead event scheduler and two small WebAudio helpers.
// Every render*/measure* function is pure (Float32Array in/out, no WebAudio), so it runs in Workers or Node.
//
// Portions ported from ChetasLua/the-last-good-pelican-fable-5.2 src/50-sound.js — MIT, Copyright (c) 2026 ChetasLua
// Portions ported from kevintngo/procedural-rpg src/audio/audio.js — MIT, Copyright (c) 2026 kevintngo
// Portions ported from 0xCodez/thousand-peaks src/85_audio.js — MIT, Copyright (c) 2026 Beyond Dev
// Technique inspired by ChetasLua/pelican-riding-a-bicycle (idea only; independent implementation)
// Technique inspired by emollick/ai-portals (idea only; independent implementation)

const TAU = Math.PI * 2;
const LN_1000 = Math.log(1000); // amplitude ratio of a 60 dB decay, in nepers

/**
 * Mulberry32 PRNG; the same stream as `createSeededRng(seed)` from action-3d/InstancedScatter.js,
 * duplicated here so core stays free of three.js and can be loaded inside Workers.
 * @param {number} seed
 * @returns {() => number} floats in [0, 1)
 */
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toChannelList(channels) {
  return ArrayBuffer.isView(channels) ? [channels] : channels;
}

function scaleToRms(data, rms) {
  let e = 0;
  for (let i = 0; i < data.length; i++) e += data[i] * data[i];
  if (e <= 0) return;
  const k = rms / Math.sqrt(e / data.length);
  for (let i = 0; i < data.length; i++) data[i] *= k;
}

// ---------------------------------------------------------------------------------------------------------------
// Noise loops
// ---------------------------------------------------------------------------------------------------------------

/**
 * Renders a seamlessly looping white / pink / brown noise buffer.
 * The generator runs `crossfade` seconds past the loop end and that overrun is equal-power cross-faded into the
 * head, so sample 0 is the exact continuation of the last sample (no click at the wrap, no level dip in the fade).
 * Pink uses Paul Kellet's refined filter (−3 dB/oct), brown a leaky integrator (−6 dB/oct above ~150 Hz).
 * @param {{ kind?: "white" | "pink" | "brown", seconds?: number, sampleRate?: number, seed?: number,
 *   crossfade?: number, rms?: number, out?: Float32Array }} [options]
 *   `crossfade` in seconds (clamped to half the loop); `rms` target RMS (0 disables normalisation);
 *   `out` reuses a buffer (its length overrides `seconds`).
 * @returns {Float32Array}
 */
export function renderNoiseLoop({ kind = "white", seconds = 2, sampleRate = 48000, seed = 1, crossfade = 0.15, rms = 0.25, out = null } = {}) {
  const n = out ? out.length : Math.max(2, Math.round(seconds * sampleRate));
  const data = out || new Float32Array(n);
  const x = Math.min(Math.floor(crossfade * sampleRate), n >> 1);
  const tail = new Float32Array(x);
  const rand = createRng(seed);
  const mode = kind === "pink" ? 1 : kind === "brown" ? 2 : 0;
  if (mode === 0 && kind !== "white") throw new RangeError(`renderNoiseLoop: unknown kind "${kind}"`);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, br = 0;
  const warm = mode === 0 ? 0 : 4096; // let the filter poles settle so the head is stationary
  for (let i = -warm; i < n + x; i++) {
    const w = rand() * 2 - 1;
    let v;
    if (mode === 0) v = w;
    else if (mode === 1) {
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    } else {
      br = (br + 0.02 * w) / 1.02;
      v = br;
    }
    if (i >= n) tail[i - n] = v;
    else if (i >= 0) data[i] = v;
  }
  for (let i = 0; i < x; i++) {
    const a = (0.5 * Math.PI * i) / x;
    data[i] = data[i] * Math.sin(a) + tail[i] * Math.cos(a);
  }
  if (rms > 0) scaleToRms(data, rms);
  return data;
}

// ---------------------------------------------------------------------------------------------------------------
// Modal synthesis (struck bars, bells, glass, wood)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Ready-made partial tables for {@link renderModal}: `ratio` × fundamental, `amp`, `t60` seconds,
 * optional `beatHz` (a detuned twin that beats slowly against the partial, as real bells do).
 * - `bell`: cold inharmonic church-bell spectrum (hum, prime, tierce, quint, nominal...).
 * - `bar`: free-free Euler–Bernoulli beam (marimba / glockenspiel blank) mode ratios.
 * @type {Readonly<Record<"bell" | "bar", ReadonlyArray<Readonly<{ ratio: number, amp: number, t60: number, beatHz?: number }>>>>}
 */
export const MODAL_PRESETS = Object.freeze({
  bell: Object.freeze(
    [
      [0.5, 0.4, 7.5], [1, 0.52, 5.2], [1.183, 0.4, 4.3], [1.497, 0.2, 3.2], [2.013, 0.46, 3],
      [2.53, 0.18, 2.1], [2.66, 0.15, 1.8], [3.24, 0.1, 1.3], [4.17, 0.06, 0.9], [5.43, 0.035, 0.55],
    ].map(([ratio, amp, dec]) => Object.freeze({ ratio, amp, t60: dec * 1.2, beatHz: 0.45 + ratio * 0.42 })),
  ),
  bar: Object.freeze(
    [
      [1, 1, 1.6], [2.756, 0.45, 0.8], [5.404, 0.22, 0.45], [8.933, 0.1, 0.25],
    ].map(([ratio, amp, t60]) => Object.freeze({ ratio, amp, t60 })),
  ),
});

/**
 * Renders a bank of exponentially damped sinusoids (modal synthesis). Each mode is generated by the exact
 * two-pole resonator recurrence y[n] = 2ρ·cos(ω)·y[n−1] − ρ²·y[n−2], which yields A·ρⁿ·sin(ωn) with no per-sample
 * trig, so frequencies are sample-exact and decays hit −60 dB at `t60`. Modes at or above 0.45·sampleRate are dropped.
 * @param {{ partials: ReadonlyArray<{ ratio: number, amp?: number, t60?: number, beatHz?: number }>,
 *   fundamental?: number, seconds?: number, sampleRate?: number, attack?: number, twinMix?: number,
 *   gain?: number, out?: Float32Array }} options
 *   Mode frequency = `fundamental × ratio` (with the default fundamental 1, `ratio` is in Hz).
 *   `attack` is a raised-cosine onset in seconds; `twinMix` is the amplitude share given to `beatHz` twins.
 *   `seconds` defaults to the longest `t60` (capped at 20 s). `out` is accumulated into (not cleared).
 * @returns {Float32Array}
 */
export function renderModal({ partials, fundamental = 1, seconds, sampleRate = 48000, attack = 0.001, twinMix = 0.42, gain = 1, out = null } = {}) {
  if (!partials || partials.length === 0) throw new RangeError("renderModal: partials required");
  let longest = 0;
  for (const p of partials) longest = Math.max(longest, p.t60 ?? 1);
  const n = out ? out.length : Math.max(2, Math.ceil((seconds ?? Math.min(20, longest * 1.05)) * sampleRate));
  // Render into a private buffer so the attack shapes only this voice even when accumulating into `out`.
  const voice = new Float32Array(n);
  const mix = Math.min(1, Math.max(0, twinMix));
  for (const p of partials) {
    const f = fundamental * p.ratio, a = (p.amp ?? 1) * gain, t60 = p.t60 ?? 1, beat = p.beatHz ?? 0;
    if (beat > 0) {
      addDampedSine(voice, f, a * (1 - mix), t60, sampleRate);
      addDampedSine(voice, f + beat, a * mix, t60, sampleRate);
    } else addDampedSine(voice, f, a, t60, sampleRate);
  }
  const na = Math.min(n, Math.round(attack * sampleRate));
  for (let i = 0; i < na; i++) voice[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / na);
  if (!out) return voice;
  for (let i = 0; i < n; i++) out[i] += voice[i];
  return out;
}

/** Adds amp·ρⁿ·sin(ωn) to `buf` via the two-pole resonator recurrence; ρ gives −60 dB after `t60` seconds. */
function addDampedSine(buf, freq, amp, t60, sampleRate) {
  if (!(freq > 0) || freq >= sampleRate * 0.45 || amp === 0 || buf.length < 2) return;
  const w = (TAU * freq) / sampleRate;
  const rho = Math.exp(-LN_1000 / (Math.max(1e-4, t60) * sampleRate));
  const c = 2 * rho * Math.cos(w), r2 = rho * rho;
  let y2 = 0, y1 = amp * rho * Math.sin(w);
  buf[1] += y1;
  for (let i = 2; i < buf.length; i++) {
    const y = c * y1 - r2 * y2;
    y2 = y1;
    y1 = y;
    buf[i] += y;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Karplus–Strong plucked string
// ---------------------------------------------------------------------------------------------------------------

/**
 * Renders an extended Karplus–Strong plucked string: a seeded, low-passed, DC-free noise burst shaped by a
 * pluck-position comb excites a fractional-delay loop with a one-zero damping filter. The loop delay compensates
 * the damping filter's group delay, so the pitch is `freq` to well under 1 %, and the loop gain is set so the
 * fundamental decays by 60 dB in `t60` seconds.
 * @param {{ freq?: number, seconds?: number, sampleRate?: number, t60?: number, brightness?: number,
 *   pluckPosition?: number, seed?: number, gain?: number, out?: Float32Array }} [options]
 *   `brightness` 0..1 (dark felt → bright pick); `pluckPosition` 0..0.5 along the string;
 *   `out` is accumulated into (its length overrides `seconds`).
 * @returns {Float32Array}
 */
export function renderKarplusStrong({ freq = 220, seconds = 2, sampleRate = 48000, t60 = 2, brightness = 0.6, pluckPosition = 0.13, seed = 1, gain = 1, out = null } = {}) {
  if (!(freq > 0) || freq >= sampleRate / 4) throw new RangeError("renderKarplusStrong: freq must be in (0, sampleRate/4)");
  const n = out ? out.length : Math.max(2, Math.ceil(seconds * sampleRate));
  const data = out || new Float32Array(n);
  const br = Math.min(1, Math.max(0, brightness));
  const d = 0.5 - 0.42 * br; // one-zero damping tap: 0.5 = darkest
  const loopDelay = sampleRate / freq - d;
  let size = 4;
  while (size < loopDelay + 4) size <<= 1;
  const mask = size - 1, line = new Float32Array(size);
  const loopGain = Math.pow(10, -3 / (t60 * freq));
  const exN = Math.max(2, Math.round(sampleRate / freq));
  const ex = new Float32Array(exN), shaped = new Float32Array(exN);
  const rand = createRng(seed), lpk = 0.15 + 0.8 * br;
  let s1 = 0, mean = 0;
  for (let i = 0; i < exN; i++) {
    s1 += lpk * (rand() * 2 - 1 - s1);
    ex[i] = s1;
    mean += s1;
  }
  mean /= exN;
  const pp = Math.max(1, Math.round(exN * Math.min(0.5, Math.max(0, pluckPosition))));
  for (let i = 0; i < exN; i++) shaped[i] = ex[i] - mean - (i >= pp ? ex[i - pp] - mean : 0);
  const fade = Math.min(n >> 2, Math.round(0.05 * sampleRate));
  let w = 0, zPrev = 0;
  for (let j = 0; j < n; j++) {
    const rp = w - loopDelay, i0 = Math.floor(rp), fr = rp - i0;
    const z = line[i0 & mask] * (1 - fr) + line[(i0 + 1) & mask] * fr;
    const v = (1 - d) * z + d * zPrev;
    zPrev = z;
    const y = (j < exN ? shaped[j] : 0) + loopGain * v;
    line[w & mask] = y;
    w++;
    let o = y * gain;
    if (n - j <= fade) o *= (n - j) / fade;
    data[j] += o;
  }
  return data;
}

// ---------------------------------------------------------------------------------------------------------------
// Reverb impulse response
// ---------------------------------------------------------------------------------------------------------------

/**
 * @typedef {{ sampleRate: number, channels: Float32Array[] }} SynthReverbIR
 */

/**
 * Generates a seeded, decorrelated multi-channel reverb impulse response: exponentially decaying noise whose
 * broadband energy falls 60 dB in `rt60` seconds after `preDelay`, progressively darkened by a one-pole low-pass
 * whose cutoff glides exponentially from ~20 kHz toward 300 Hz over one `rt60` (scaled by `damping`). The
 * low-pass variance is compensated, so darkening changes the tail's colour but not its measured RT60.
 * @param {{ sampleRate?: number, rt60?: number, preDelay?: number, seconds?: number, seed?: number,
 *   damping?: number, channels?: number, attack?: number }} [options]
 *   `damping` 0 (bright, white tail) .. 1 (cutoff reaches 300 Hz at `rt60`); `attack` raised-cosine onset in seconds;
 *   `seconds` defaults to `preDelay + rt60`. Output is peak-normalised to 1 across channels.
 * @returns {SynthReverbIR}
 */
export function generateReverbIR({ sampleRate = 48000, rt60 = 2, preDelay = 0.018, seconds, seed = 1, damping = 0.5, channels = 2, attack = 0.004 } = {}) {
  if (!(rt60 > 0)) throw new RangeError("generateReverbIR: rt60 must be > 0");
  const n = Math.max(2, Math.ceil((seconds ?? preDelay + rt60) * sampleRate));
  const pre = Math.min(n - 1, Math.max(0, Math.round(preDelay * sampleRate)));
  const decayPerSample = Math.exp(-LN_1000 / (rt60 * sampleRate));
  const na = Math.max(1, Math.round(attack * sampleRate));
  const damp = Math.min(1, Math.max(0, damping));
  const fStart = Math.min(20000, 0.45 * sampleRate);
  // per-sample cutoff ratio so that fc = fStart · (300 / fStart)^(damping · t / rt60)
  const fcStep = Math.pow(300 / fStart, damp / (rt60 * sampleRate));
  const wScale = (-2 * Math.PI) / sampleRate;
  const out = [];
  let peak = 0;
  for (let c = 0; c < channels; c++) {
    const data = new Float32Array(n);
    const rand = createRng((seed + Math.imul(c + 1, 0x9e3779b9)) >>> 0);
    let lp = 0, env = 1, fc = fStart;
    for (let i = pre; i < n; i++) {
      const a = 1 - Math.exp(wScale * Math.max(100, fc)); // one-pole smoothing coefficient: lower = darker
      fc *= fcStep;
      lp += a * (rand() * 2 - 1 - lp);
      let v = lp * Math.sqrt((2 - a) / a) * env;
      const k = i - pre;
      if (k < na) v *= 0.5 - 0.5 * Math.cos((Math.PI * k) / na);
      data[i] = v;
      env *= decayPerSample;
      const av = v < 0 ? -v : v;
      if (av > peak) peak = av;
    }
    out.push(data);
  }
  if (peak > 0) for (const data of out) for (let i = 0; i < n; i++) data[i] /= peak;
  return { sampleRate, channels: out };
}

// ---------------------------------------------------------------------------------------------------------------
// Loudness (ITU-R BS.1770-4 / EBU R128)
// ---------------------------------------------------------------------------------------------------------------

/** K-weighting biquads for any sample rate (stage 1 high shelf, stage 2 RLB high-pass), BS.1770-4 analogue prototype. */
function kWeighting(sampleRate) {
  let K = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
  const Q1 = 0.7071752369554196, Vh = Math.pow(10, 3.999843853973347 / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q1 + K * K;
  const s = [(Vh + (Vb * K) / Q1 + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q1 + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q1 + K * K) / a0];
  K = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
  const Q2 = 0.5003270373238773;
  a0 = 1 + K / Q2 + K * K;
  return { s, h1: (2 * (K * K - 1)) / a0, h2: (1 - K / Q2 + K * K) / a0 };
}

/**
 * Integrated loudness per ITU-R BS.1770-4: K-weighting, 400 ms blocks with 75 % overlap, channel-weighted power
 * sum, −70 LUFS absolute gate and −10 LU relative gate. A full-scale 997 Hz mono sine reads −3.01 LUFS.
 * @param {Float32Array | ReadonlyArray<ArrayLike<number>>} channels a mono buffer or one buffer per channel
 * @param {number} [sampleRate]
 * @param {{ channelWeights?: ReadonlyArray<number> }} [options] per-channel G weights (default 1; use 1.41 for surrounds)
 * @returns {number} LUFS, or −Infinity for silence / input shorter than one 400 ms block
 */
export function measureLufs(channels, sampleRate = 48000, { channelWeights = null } = {}) {
  const list = toChannelList(channels);
  if (list.length === 0) return -Infinity;
  const len = list[0].length;
  const hop = Math.round(0.1 * sampleRate);
  const nSeg = Math.floor(len / hop);
  if (nSeg < 4) return -Infinity;
  const seg = new Float64Array(nSeg);
  const { s, h1, h2 } = kWeighting(sampleRate);
  const [b0, b1, b2, a1, a2] = s;
  for (let c = 0; c < list.length; c++) {
    const x = list[c], G = channelWeights ? channelWeights[c] ?? 1 : 1;
    if (G === 0) continue;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0, u1 = 0, u2 = 0;
    for (let k = 0; k < nSeg; k++) {
      let acc = 0;
      for (let i = k * hop, end = i + hop; i < end; i++) {
        const v = x[i];
        const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = v; y2 = y1; y1 = y;
        const u = y - 2 * z1 + z2 - h1 * u1 - h2 * u2;
        z2 = z1; z1 = y; u2 = u1; u1 = u;
        acc += u * u;
      }
      seg[k] += G * acc;
    }
  }
  const nBlocks = nSeg - 3, blockLen = 4 * hop;
  const loud = (z) => -0.691 + 10 * Math.log10(z);
  const absThr = Math.pow(10, (-70 + 0.691) / 10);
  let sum = 0, count = 0;
  for (let j = 0; j < nBlocks; j++) {
    const z = (seg[j] + seg[j + 1] + seg[j + 2] + seg[j + 3]) / blockLen;
    if (z > absThr) { sum += z; count++; }
  }
  if (count === 0) return -Infinity;
  const relThr = (sum / count) * 0.1; // −10 LU
  let sum2 = 0, count2 = 0;
  for (let j = 0; j < nBlocks; j++) {
    const z = (seg[j] + seg[j + 1] + seg[j + 2] + seg[j + 3]) / blockLen;
    if (z > absThr && z > relThr) { sum2 += z; count2++; }
  }
  return count2 ? loud(sum2 / count2) : -Infinity;
}

/**
 * Look-ahead peak limiter: the gain reaches its minimum before the peak arrives (sliding-window minimum, then a
 * boxcar of the same length), releases exponentially, and a final clamp guarantees |y| ≤ ceiling.
 */
function limitInto(src, dst, gain, ceiling, windowLen, release) {
  const n = src[0].length, W = Math.max(1, windowLen);
  const need = new Float32Array(n), mn = new Float32Array(n), dq = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (let c = 0; c < src.length; c++) { const a = Math.abs(src[c][i]); if (a > p) p = a; }
    p *= gain;
    need[i] = p > ceiling ? ceiling / p : 1;
  }
  let head = 0, tailIdx = 0;
  for (let i = n - 1; i >= 0; i--) {
    const v = need[i];
    while (tailIdx > head && need[dq[tailIdx - 1]] >= v) tailIdx--;
    dq[tailIdx++] = i;
    while (dq[head] > i + W) head++;
    mn[i] = need[dq[head]];
  }
  let acc = W, g = 1;
  for (let i = 0; i < n; i++) {
    acc += mn[i] - (i >= W ? mn[i - W] : 1);
    const b = Math.min(1, acc / W);
    g = b < g ? b : g + (b - g) * release;
    const k = gain * g;
    for (let c = 0; c < src.length; c++) {
      let y = src[c][i] * k;
      if (y > ceiling) y = ceiling; else if (y < -ceiling) y = -ceiling;
      dst[c][i] = y;
    }
  }
}

/**
 * Scales buffers in place to an integrated loudness target. Without `ceilingDb` this is a pure gain (exact to
 * floating-point). With `ceilingDb` a look-ahead limiter holds sample peaks at the ceiling and the gain is
 * re-iterated until the limited result lands on the target (or `maxIterations` is reached).
 * @param {Float32Array | ReadonlyArray<Float32Array>} channels mono buffer or one buffer per channel (modified in place)
 * @param {number} [sampleRate]
 * @param {number} [targetLufs]
 * @param {{ ceilingDb?: number | null, lookahead?: number, release?: number, maxIterations?: number,
 *   tolerance?: number, channelWeights?: ReadonlyArray<number> }} [options]
 * @returns {{ gain: number, inputLufs: number, outputLufs: number, limited: boolean }}
 */
export function normalizeLufs(channels, sampleRate = 48000, targetLufs = -16, { ceilingDb = null, lookahead = 0.002, release = 0.12, maxIterations = 6, tolerance = 0.02, channelWeights = null } = {}) {
  const list = toChannelList(channels);
  const opts = { channelWeights };
  const inputLufs = measureLufs(list, sampleRate, opts);
  if (!Number.isFinite(inputLufs)) return { gain: 1, inputLufs, outputLufs: inputLufs, limited: false };
  let gain = Math.pow(10, (targetLufs - inputLufs) / 20);
  if (ceilingDb == null) {
    for (const x of list) for (let i = 0; i < x.length; i++) x[i] *= gain;
    return { gain, inputLufs, outputLufs: measureLufs(list, sampleRate, opts), limited: false };
  }
  const ceiling = Math.pow(10, ceilingDb / 20);
  let peak = 0;
  for (const x of list) for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
  if (peak * gain <= ceiling) {
    for (const x of list) for (let i = 0; i < x.length; i++) x[i] *= gain;
    return { gain, inputLufs, outputLufs: measureLufs(list, sampleRate, opts), limited: false };
  }
  const src = list.map((x) => Float32Array.from(x));
  const W = Math.round(lookahead * sampleRate), rel = 1 - Math.exp(-1 / (release * sampleRate));
  let outputLufs = inputLufs;
  for (let it = 0; it < maxIterations; it++) {
    limitInto(src, list, gain, ceiling, W, rel);
    outputLufs = measureLufs(list, sampleRate, opts);
    if (!Number.isFinite(outputLufs) || Math.abs(outputLufs - targetLufs) < tolerance) break;
    gain *= Math.pow(10, (targetLufs - outputLufs) / 20);
  }
  return { gain, inputLufs, outputLufs, limited: true };
}

// ---------------------------------------------------------------------------------------------------------------
// State-variable filter
// ---------------------------------------------------------------------------------------------------------------

/** Output taps for {@link SvfFilter#processBlock}. */
export const SVF_MODE = Object.freeze({ LOWPASS: 0, BANDPASS: 1, HIGHPASS: 2, NOTCH: 3 });

/**
 * Topology-preserving-transform state-variable filter (Zavalishin / Simper): trapezoidal integration with
 * pre-warped cutoff, stable under fast modulation, −3.01 dB at `cutoff` for q = 1/√2. `process()` exposes the
 * simultaneous low/band/high-pass outputs as `lp`/`bp`/`hp`. Coefficients and state live in a Float64Array:
 * V8 (Chrome's AudioWorklet engine) boxes every double stored into an object field, typed storage does not, so
 * `process`/`processBlock`/`setCutoff` allocate nothing. Self-contained (no module references) so it can be
 * serialised into an AudioWorklet.
 */
export class SvfFilter {
  /**
   * @param {number} [sampleRate]
   * @param {number} [cutoff] Hz
   * @param {number} [q] resonance (0.5 = critically damped, 0.7071 = Butterworth)
   */
  constructor(sampleRate = 48000, cutoff = 1000, q = Math.SQRT1_2) {
    this.sampleRate = sampleRate;
    // [0] k  [1] a1  [2] a2  [3] a3  [4] ic1  [5] ic2  [6] lp  [7] bp  [8] hp  [9] cutoff  [10] q
    this._s = new Float64Array(11);
    this.setCutoff(cutoff, q);
  }

  /** Current (clamped) cutoff in Hz. @returns {number} */
  get cutoff() {
    return this._s[9];
  }

  /** Current resonance. @returns {number} */
  get q() {
    return this._s[10];
  }

  /** Damping 1/q; `k * bp` is the unity-peak band-pass. @returns {number} */
  get k() {
    return this._s[0];
  }

  /** Last low-pass output. @returns {number} */
  get lp() {
    return this._s[6];
  }

  /** Last band-pass output (peak gain q). @returns {number} */
  get bp() {
    return this._s[7];
  }

  /** Last high-pass output. @returns {number} */
  get hp() {
    return this._s[8];
  }

  /**
   * Recomputes coefficients (one `Math.tan`); cutoff is clamped to [1 Hz, 0.49·sampleRate].
   * @param {number} cutoff
   * @param {number} [q] omitted keeps the current q
   * @returns {this}
   */
  setCutoff(cutoff, q) {
    const s = this._s;
    if (q !== undefined) s[10] = q;
    const fc = Math.min(this.sampleRate * 0.49, Math.max(1, cutoff));
    const g = Math.tan((Math.PI * fc) / this.sampleRate);
    const k = 1 / s[10];
    const a1 = 1 / (1 + g * (g + k));
    s[0] = k;
    s[1] = a1;
    s[2] = g * a1;
    s[3] = g * g * a1;
    s[9] = fc;
    return this;
  }

  /** Clears the integrator state. @returns {this} */
  reset() {
    this._s.fill(0, 4, 9);
    return this;
  }

  /**
   * Processes one sample; returns the low-pass output (band/high-pass are in `bp`/`hp`).
   * @param {number} x
   * @returns {number}
   */
  process(x) {
    const s = this._s;
    const ic1 = s[4], ic2 = s[5];
    const v3 = x - ic2;
    const v1 = s[1] * ic1 + s[2] * v3;
    const v2 = ic2 + s[2] * ic1 + s[3] * v3;
    s[4] = 2 * v1 - ic1;
    s[5] = 2 * v2 - ic2;
    s[6] = v2;
    s[7] = v1;
    s[8] = x - s[0] * v1 - v2;
    return v2;
  }

  /**
   * Filters `input[start..end)` into `output` (may alias `input`).
   * @param {ArrayLike<number>} input
   * @param {{ [index: number]: number, length: number }} [output]
   * @param {number} [mode] 0 low-pass, 1 unity-peak band-pass, 2 high-pass, 3 notch (see SVF_MODE)
   * @param {number} [start]
   * @param {number} [end]
   * @returns {typeof output}
   */
  processBlock(input, output = input, mode = 0, start = 0, end = input.length) {
    const s = this._s;
    const k = s[0], a1 = s[1], a2 = s[2], a3 = s[3];
    let ic1 = s[4], ic2 = s[5], v1 = s[7], v2 = s[6], hp = s[8];
    for (let i = start; i < end; i++) {
      const x = input[i];
      const v3 = x - ic2;
      v1 = a1 * ic1 + a2 * v3;
      v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      hp = x - k * v1 - v2;
      output[i] = mode === 0 ? v2 : mode === 1 ? k * v1 : mode === 2 ? hp : x - k * v1;
    }
    s[4] = ic1;
    s[5] = ic2;
    s[6] = v2;
    s[7] = v1;
    s[8] = hp;
    return output;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Seekable look-ahead event scheduling
// ---------------------------------------------------------------------------------------------------------------

/**
 * @typedef {{ time: number, duration: number, data: any, seq: number }} SynthScheduledEvent
 * @typedef {(event: SynthScheduledEvent, fromTime: number, offset: number, joined: boolean) => void} SynthEventCallback
 */

/**
 * Deterministic timeline → audio-clock scheduler for "render ahead" WebAudio playback (cutscenes, music, foley).
 * `schedule(t0, t1)` dispatches every event starting in [t0, t1) exactly once, in (time, insertion) order. When
 * the window is not contiguous with the previous one (or after `seek()`), events that started earlier but are
 * still sounding past `t0 + joinThreshold` are dispatched with `joined = true` and `fromTime = t0`, so voices can
 * resume mid-envelope (see {@link scheduleEnvelope}). Dispatch is independent of how the timeline is chunked.
 * Do not add/remove events from inside the callback.
 */
export class EventScheduler {
  /**
   * @param {{ lookahead?: number, joinThreshold?: number }} [options]
   *   `lookahead` seconds rendered ahead by `advance()`; events with less than `joinThreshold` seconds left are not joined.
   */
  constructor({ lookahead = 0.12, joinThreshold = 0.03 } = {}) {
    this.lookahead = lookahead;
    this.joinThreshold = joinThreshold;
    /** @type {SynthScheduledEvent[]} sorted by (time, seq) */
    this.events = [];
    this._seq = 0;
    this._maxDuration = 0;
    this._cursor = 0;
    this._lastEnd = new Float64Array(1); // typed: per-frame double stores into a field would allocate in V8
    this._dirty = true;
  }

  /** Timeline time up to which events have been dispatched. @returns {number} */
  get cursorTime() {
    return this._lastEnd[0];
  }

  /**
   * Inserts an event (kept sorted; equal times keep insertion order).
   * @param {number} time timeline seconds
   * @param {number} [duration] seconds the event keeps sounding (enables joining after a seek)
   * @param {any} [data]
   * @returns {SynthScheduledEvent}
   */
  add(time, duration = 0, data = null) {
    const ev = { time, duration: Math.max(0, duration), data, seq: this._seq++ };
    const list = this.events;
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    list.splice(lo, 0, ev);
    if (lo < this._cursor) this._cursor++;
    if (ev.duration > this._maxDuration) this._maxDuration = ev.duration;
    return ev;
  }

  /**
   * Removes an event previously returned by `add()`.
   * @param {SynthScheduledEvent} event
   * @returns {boolean}
   */
  remove(event) {
    const i = this.events.indexOf(event);
    if (i < 0) return false;
    this.events.splice(i, 1);
    if (i < this._cursor) this._cursor--;
    return true;
  }

  /** Removes all events and resets the cursor. */
  clear() {
    this.events.length = 0;
    this._maxDuration = 0;
    this._cursor = 0;
    this._lastEnd[0] = 0;
    this._dirty = true;
  }

  /**
   * Moves the cursor; the next `schedule`/`advance` joins events still sounding at `time`.
   * @param {number} time
   */
  seek(time) {
    this._lastEnd[0] = time;
    this._dirty = true;
  }

  _lowerBound(time) {
    const list = this.events;
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Dispatches events for the timeline window [t0, t1). Zero allocation.
   * @param {number} t0
   * @param {number} t1
   * @param {SynthEventCallback} onEvent
   * @param {number} [offset] added by the caller to timeline times to get audio-clock times (passed through)
   * @returns {number} number of dispatched events
   */
  schedule(t0, t1, onEvent, offset = 0) {
    if (!(t1 > t0)) return 0;
    const list = this.events;
    let count = 0, i;
    if (this._dirty || Math.abs(t0 - this._lastEnd[0]) > 1e-9) {
      i = this._lowerBound(t0);
      const limit = t0 + this.joinThreshold;
      let j = i;
      while (j > 0 && list[j - 1].time + this._maxDuration > limit) j--;
      for (; j < i; j++) {
        const e = list[j];
        if (e.time + e.duration > limit) {
          onEvent(e, t0, offset, true);
          count++;
        }
      }
    } else i = this._cursor;
    for (; i < list.length && list[i].time < t1; i++) {
      const e = list[i];
      onEvent(e, e.time, offset, false);
      count++;
    }
    this._cursor = i;
    this._lastEnd[0] = t1;
    this._dirty = false;
    return count;
  }

  /**
   * Schedules [cursorTime, now + lookahead); call once per frame with the current timeline time.
   * @param {number} now
   * @param {SynthEventCallback} onEvent
   * @param {number} [offset]
   * @returns {number}
   */
  advance(now, onEvent, offset = 0) {
    const end = now + this.lookahead;
    const from = this._lastEnd[0];
    if (end <= from) return 0;
    return this.schedule(from, end, onEvent, offset);
  }
}

/**
 * @typedef {ReadonlyArray<readonly [number, number] | readonly [number, number, "linear" | "exp" | "hold"]>} SynthEnvelopePoints
 * Breakpoints `[time, value, curve?]`; `curve` shapes the segment that ends at this point.
 */

/**
 * Evaluates a breakpoint envelope at `t` (clamped to the first/last value).
 * @param {SynthEnvelopePoints} points
 * @param {number} t
 * @returns {number}
 */
export function sampleEnvelope(points, t) {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const b = points[i];
    if (t < b[0]) {
      const a = points[i - 1], u = (t - a[0]) / (b[0] - a[0]);
      if (b[2] === "hold") return a[1];
      if (b[2] === "exp" && a[1] > 0 && b[1] > 0) return a[1] * Math.pow(b[1] / a[1], u);
      return a[1] + (b[1] - a[1]) * u;
    }
  }
  return points[points.length - 1][1];
}

/**
 * Writes a breakpoint envelope onto an AudioParam. If `fromTime` lies inside the envelope (a resumed / joined
 * voice) the param starts at the interpolated value and only the remaining breakpoints are scheduled.
 * @param {AudioParam} param
 * @param {SynthEnvelopePoints} points timeline times
 * @param {number} [fromTime] timeline time playback (re)starts at
 * @param {number} [offset] timeline → AudioContext time offset
 */
export function scheduleEnvelope(param, points, fromTime = -Infinity, offset = 0) {
  const ramp = (p) => {
    if (p[2] === "exp") param.exponentialRampToValueAtTime(Math.max(p[1], 1e-5), p[0] + offset);
    else if (p[2] === "hold") param.setValueAtTime(p[1], p[0] + offset);
    else param.linearRampToValueAtTime(p[1], p[0] + offset);
  };
  if (fromTime > points[0][0] + 1e-6) {
    let v = sampleEnvelope(points, fromTime);
    let next = 0;
    while (next < points.length && points[next][0] <= fromTime + 1e-6) next++;
    if (next < points.length && points[next][2] === "exp") v = Math.max(v, 1e-5);
    param.setValueAtTime(v, fromTime + offset);
    for (let i = next; i < points.length; i++) ramp(points[i]);
  } else {
    param.setValueAtTime(points[0][1], points[0][0] + offset);
    for (let i = 1; i < points.length; i++) ramp(points[i]);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// WebAudio helpers
// ---------------------------------------------------------------------------------------------------------------

/**
 * Wraps an IR from {@link generateReverbIR} in a ConvolverNode.
 * @param {BaseAudioContext} ctx
 * @param {SynthReverbIR} ir must be rendered at `ctx.sampleRate`
 * @param {{ normalize?: boolean }} [options]
 * @returns {ConvolverNode}
 */
export function createConvolverFromIR(ctx, ir, { normalize = true } = {}) {
  if (ir.sampleRate !== ctx.sampleRate) {
    throw new RangeError(`createConvolverFromIR: IR rendered at ${ir.sampleRate} Hz, context runs at ${ctx.sampleRate} Hz`);
  }
  const chans = ir.channels;
  const buffer = ctx.createBuffer(chans.length, chans[0].length, ir.sampleRate);
  for (let c = 0; c < chans.length; c++) buffer.getChannelData(c).set(chans[c]);
  const conv = ctx.createConvolver();
  conv.normalize = normalize;
  conv.buffer = buffer;
  return conv;
}

const _noiseBuffers = new WeakMap();
const _voiceRng = createRng(0x3a5eed);

function sharedNoiseBuffer(ctx) {
  let buf = _noiseBuffers.get(ctx);
  if (!buf) {
    const data = renderNoiseLoop({ kind: "white", seconds: 2, sampleRate: ctx.sampleRate, seed: 0x3a, rms: Math.SQRT1_2 * 0.8 });
    buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
    buf.getChannelData(0).set(data);
    _noiseBuffers.set(ctx, buf);
  }
  return buf;
}

/**
 * @typedef {{
 *   kind?: "tone" | "noise", type?: OscillatorType, periodicWave?: PeriodicWave, freq?: number, freqTo?: number,
 *   detune?: number, glide?: number, attack?: number, hold?: number, decay?: number, gain?: number,
 *   filter?: BiquadFilterType, cutoff?: number, cutoffTo?: number, q?: number, pan?: number,
 *   noise?: AudioBuffer, seed?: number, destination?: AudioNode
 * }} SynthVoiceSpec
 */

/**
 * Fires one self-cleaning synth voice: oscillator (`kind: "tone"`) or looped seeded noise (`kind: "noise"`),
 * optional pitch glide (`freqTo` over `glide` s), optional biquad sweep (`cutoff` → `cutoffTo`; noise defaults to
 * a band-pass around `freq`), attack/hold/exponential-decay envelope and optional stereo pan. Noise gain is
 * bandwidth-compensated so `gain` sounds similar across filter widths. All nodes disconnect when the voice ends.
 * @param {BaseAudioContext} ctx
 * @param {SynthVoiceSpec} spec
 * @param {number} [when] AudioContext time (defaults to `ctx.currentTime`)
 * @returns {{ source: AudioScheduledSourceNode, output: GainNode, endTime: number }}
 */
export function playSynthVoice(ctx, spec, when = ctx.currentTime) {
  const kind = spec.kind ?? "tone";
  const t0 = when;
  const attack = Math.max(0.002, spec.attack ?? 0.005), hold = Math.max(0, spec.hold ?? 0), decay = Math.max(0.01, spec.decay ?? 0.2);
  const top = t0 + attack, fall = top + hold, end = fall + decay;
  const glideEnd = t0 + (spec.glide ?? (end - t0) * (kind === "noise" ? 0.7 : 0.6));
  const freq = spec.freq ?? (kind === "noise" ? 1000 : 440);
  let peak = spec.gain ?? 0.1;
  const nodes = [];
  let source;
  if (kind === "noise") {
    const buffer = spec.noise ?? sharedNoiseBuffer(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    source = src;
    const type = spec.filter ?? "bandpass", q = spec.q ?? 0.8, nyquist = ctx.sampleRate / 2;
    const mid = spec.cutoffTo > 0 || spec.freqTo > 0 ? Math.sqrt(freq * (spec.cutoffTo || spec.freqTo)) : freq;
    const width = type === "lowpass" ? mid : type === "highpass" ? nyquist - mid : mid / q;
    peak /= Math.sqrt(Math.min(1, Math.max(0.01, width / nyquist)));
  } else {
    const osc = ctx.createOscillator();
    if (spec.periodicWave) osc.setPeriodicWave(spec.periodicWave);
    else osc.type = spec.type ?? "sine";
    osc.frequency.setValueAtTime(freq, t0);
    if (spec.freqTo > 0) osc.frequency.exponentialRampToValueAtTime(spec.freqTo, glideEnd);
    if (spec.detune) osc.detune.value = spec.detune;
    source = osc;
  }
  nodes.push(source);
  if (kind === "noise" || spec.cutoff > 0) {
    const f = ctx.createBiquadFilter();
    f.type = spec.filter ?? (kind === "noise" ? "bandpass" : "lowpass");
    f.Q.value = spec.q ?? (kind === "noise" ? 0.8 : 0.5);
    const fc = spec.cutoff ?? freq;
    f.frequency.setValueAtTime(fc, t0);
    const fcTo = spec.cutoffTo ?? (kind === "noise" ? spec.freqTo : 0);
    if (fcTo > 0) f.frequency.exponentialRampToValueAtTime(fcTo, glideEnd);
    nodes.push(f);
  }
  const amp = ctx.createGain();
  amp.gain.value = 0;
  amp.gain.setValueAtTime(0, t0);
  amp.gain.linearRampToValueAtTime(peak, top);
  if (hold > 0) amp.gain.setValueAtTime(peak, fall);
  amp.gain.exponentialRampToValueAtTime(peak * 0.001, end);
  amp.gain.linearRampToValueAtTime(0, end + 0.02);
  nodes.push(amp);
  if (spec.pan && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, spec.pan));
    nodes.push(p);
  }
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
  nodes[nodes.length - 1].connect(spec.destination ?? ctx.destination);
  const endTime = end + 0.03;
  source.onended = () => {
    for (const node of nodes) node.disconnect();
  };
  if (kind === "noise") {
    const r = spec.seed != null ? createRng(spec.seed)() : _voiceRng();
    source.start(t0, r * Math.max(0, source.buffer.duration - 0.05));
  } else source.start(t0);
  source.stop(endTime);
  return { source, output: amp, endTime };
}
