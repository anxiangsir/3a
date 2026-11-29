// Verification suite for 3a/core SynthAudio + SynthWorklet: procedural noise / modal / plucked synthesis, reverb IR
// decay, BS.1770-4 loudness, TPT SVF response, seekable scheduling, WebAudio helpers and the engine worklet DSP.
import assert from "node:assert/strict";

import {
  renderNoiseLoop,
  renderModal,
  MODAL_PRESETS,
  renderKarplusStrong,
  generateReverbIR,
  measureLufs,
  normalizeLufs,
  SvfFilter,
  SVF_MODE,
  EventScheduler,
  sampleEnvelope,
  scheduleEnvelope,
  createConvolverFromIR,
  playSynthVoice,
} from "../packages/core/SynthAudio.js";
import {
  SynthEngineDsp,
  SYNTH_WORKLET_SOURCE,
  SYNTH_ENGINE_PROCESSOR_NAME,
  SYNTH_ENGINE_PARAMETERS,
  registerSynthWorklet,
} from "../packages/core/SynthWorklet.js";

const SR = 48000;

// ---------------------------------------------------------------------------------------------------------------
// Analysis helpers (independent reference implementations)
// ---------------------------------------------------------------------------------------------------------------

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Welch PSD (Hann, 50 % overlap), returns power per bin. */
function welchPsd(x, nfft) {
  const psd = new Float64Array(nfft / 2 + 1);
  const win = new Float64Array(nfft);
  for (let i = 0; i < nfft; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nfft);
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  let segs = 0;
  for (let s = 0; s + nfft <= x.length; s += nfft / 2) {
    for (let i = 0; i < nfft; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k <= nfft / 2; k++) psd[k] += re[k] * re[k] + im[k] * im[k];
    segs++;
  }
  for (let k = 0; k < psd.length; k++) psd[k] /= segs;
  return psd;
}

/** Spectral slope in dB/octave from octave-band mean PSD between fLo and fHi. */
function octaveSlope(x, fLo, fHi) {
  const nfft = 8192, psd = welchPsd(x, nfft), bin = SR / nfft;
  const xs = [], ys = [];
  for (let f = fLo; f * 2 <= fHi * 1.0001; f *= 2) {
    let s = 0, c = 0;
    for (let k = Math.ceil(f / bin); k < (2 * f) / bin; k++) { s += psd[k]; c++; }
    xs.push(Math.log2(f));
    ys.push(10 * Math.log10(s / c));
  }
  const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
  let num = 0, den = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return num / den;
}

/** Hann-windowed zero-padded FFT peak with parabolic interpolation (Hz). */
function peakFrequency(x, start, len, fLo, fHi, nfft = 1 << 17) {
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  for (let i = 0; i < len; i++) re[i] = x[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / len));
  fft(re, im);
  const mag = (k) => Math.log(re[k] * re[k] + im[k] * im[k] + 1e-30);
  const k0 = Math.ceil((fLo * nfft) / SR), k1 = Math.floor((fHi * nfft) / SR);
  let best = k0;
  for (let k = k0; k <= k1; k++) if (mag(k) > mag(best)) best = k;
  const a = mag(best - 1), b = mag(best), c = mag(best + 1);
  return ((best + (0.5 * (a - c)) / (a - 2 * b + c)) * SR) / nfft;
}

/** Hann-windowed single-frequency amplitude (Goertzel-equivalent DFT probe). */
function toneLevelDb(x, start, len, f) {
  let re = 0, im = 0;
  for (let i = 0; i < len; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / len), ph = (2 * Math.PI * f * i) / SR;
    re += x[start + i] * w * Math.cos(ph);
    im -= x[start + i] * w * Math.sin(ph);
  }
  return 20 * Math.log10(Math.hypot(re, im) + 1e-30);
}

/** Fundamental period (samples) from the first normalised-autocorrelation peak above 0.8 × global max. */
function acfPeriod(x, minLag, maxLag) {
  const n = x.length, r = new Float64Array(maxLag + 2);
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += x[i] * x[i];
  r0 /= n;
  for (let l = minLag - 1; l <= maxLag + 1; l++) {
    let s = 0;
    for (let i = 0; i + l < n; i++) s += x[i] * x[i + l];
    r[l] = s / (n - l) / r0;
  }
  let max = -Infinity;
  for (let l = minLag; l <= maxLag; l++) max = Math.max(max, r[l]);
  for (let l = minLag; l <= maxLag; l++) {
    if (r[l] >= 0.8 * max && r[l] >= r[l - 1] && r[l] >= r[l + 1]) {
      const a = r[l - 1], b = r[l], c = r[l + 1];
      return l + (0.5 * (a - c)) / (a - 2 * b + c);
    }
  }
  return NaN;
}

/** RT60 from Schroeder backward integration, linear fit over the −5 … −35 dB range (T30). */
function schroederRt60(ir, startIndex) {
  const n = ir.length, edc = new Float64Array(n);
  let acc = 0;
  for (let i = n - 1; i >= 0; i--) { acc += ir[i] * ir[i]; edc[i] = acc; }
  const ref = edc[startIndex];
  const ts = [], ds = [];
  for (let i = startIndex; i < n; i += 16) {
    const d = 10 * Math.log10(edc[i] / ref);
    if (d <= -5 && d >= -35) { ts.push(i / SR); ds.push(d); }
  }
  const mt = ts.reduce((a, b) => a + b) / ts.length, md = ds.reduce((a, b) => a + b) / ds.length;
  let num = 0, den = 0;
  for (let i = 0; i < ts.length; i++) { num += (ts[i] - mt) * (ds[i] - md); den += (ts[i] - mt) ** 2; }
  return -60 / (num / den);
}

function rms(x, start = 0, end = x.length) {
  let s = 0;
  for (let i = start; i < end; i++) s += x[i] * x[i];
  return Math.sqrt(s / (end - start));
}

function sine(freq, seconds, amp = 1, sr = SR) {
  const n = Math.round(seconds * sr), x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  return x;
}

const db = (x) => 20 * Math.log10(x);

// ---------------------------------------------------------------------------------------------------------------
// 1. Loudness
// ---------------------------------------------------------------------------------------------------------------

function testLoudness() {
  const ref = measureLufs(sine(997, 5), SR);
  assert.ok(Math.abs(ref - -3.01) <= 0.1, `997 Hz 0 dBFS mono sine must read −3.01 LUFS (got ${ref.toFixed(3)})`);
  const ref441 = measureLufs(sine(997, 5, 1, 44100), 44100);
  assert.ok(Math.abs(ref441 - -3.01) <= 0.1, `K-weighting must be sample-rate independent (44.1 kHz: ${ref441.toFixed(3)})`);

  const s = sine(997, 5);
  const stereo = measureLufs([s, s], SR);
  assert.ok(Math.abs(stereo - (ref + 10 * Math.log10(2))) < 0.01, `identical L/R must sum power (+3.01 LU), got ${stereo}`);
  assert.ok(Math.abs(measureLufs([s, s], SR, { channelWeights: [1, 0] }) - ref) < 1e-9, "a zero channel weight must drop the channel");

  // Absolute gate: silence must not drag loudness down.
  const tone = sine(997, 4, 0.1);
  const toneLufs = measureLufs(tone, SR);
  const gappy = new Float32Array(tone.length * 2);
  gappy.set(tone);
  const gated = measureLufs(gappy, SR);
  assert.ok(Math.abs(gated - toneLufs) < 0.25, `absolute gate must ignore silence (tone ${toneLufs.toFixed(2)}, gated ${gated.toFixed(2)})`);
  // Relative gate: a section 20 dB quieter is excluded.
  const mixed = new Float32Array(tone.length * 2);
  mixed.set(tone);
  for (let i = 0; i < tone.length; i++) mixed[tone.length + i] = tone[i] * 0.1;
  const rel = measureLufs(mixed, SR);
  assert.ok(Math.abs(rel - toneLufs) < 0.25, `relative gate (−10 LU) must drop the −20 dB section (${rel.toFixed(2)} vs ${toneLufs.toFixed(2)})`);

  assert.equal(measureLufs(new Float32Array(SR * 2), SR), -Infinity, "digital silence has no gated blocks");
  assert.equal(measureLufs(sine(997, 0.35), SR), -Infinity, "input shorter than one 400 ms block has no loudness");

  // Plain normalisation.
  const pink = renderNoiseLoop({ kind: "pink", seconds: 6, seed: 5, rms: 0.03 });
  const res = normalizeLufs(pink, SR, -23);
  assert.ok(Math.abs(res.outputLufs - -23) < 0.1, `normalizeLufs must hit −23 LUFS (got ${res.outputLufs})`);
  assert.ok(Math.abs(measureLufs(pink, SR) - -23) < 0.1, "buffer is normalised in place");
  assert.equal(res.limited, false);

  // Normalisation with a peak ceiling on a spiky signal.
  const spiky = renderNoiseLoop({ kind: "white", seconds: 6, seed: 6, rms: 0.02 });
  for (let i = 1000; i < spiky.length; i += 4800) spiky[i] = 0.9;
  const ceilingDb = -1;
  const lim = normalizeLufs([spiky], SR, -14, { ceilingDb });
  let peak = 0;
  for (const v of spiky) peak = Math.max(peak, Math.abs(v));
  assert.equal(lim.limited, true, "spikes above the ceiling must engage the limiter");
  assert.ok(peak <= 10 ** (ceilingDb / 20) + 1e-6, `limited peak ${db(peak).toFixed(2)} dBFS must respect the ${ceilingDb} dBFS ceiling`);
  assert.ok(Math.abs(lim.outputLufs - -14) < 0.1, `limited normalisation must still land on target (got ${lim.outputLufs})`);
  console.log(`PASS [1/9] BS.1770-4 loudness (997 Hz → ${ref.toFixed(3)} LUFS), gating, normalisation ± limiter`);
}

// ---------------------------------------------------------------------------------------------------------------
// 2. Noise loops
// ---------------------------------------------------------------------------------------------------------------

function wrapStepRatio(x) {
  let s = 0;
  for (let i = 1; i < x.length; i++) s += (x[i] - x[i - 1]) ** 2;
  const typical = Math.sqrt(s / (x.length - 1));
  return Math.abs(x[0] - x[x.length - 1]) / typical;
}

function testNoiseLoops() {
  for (const kind of ["white", "pink", "brown"]) {
    const x = renderNoiseLoop({ kind, seconds: 3, seed: 11 });
    assert.equal(x.length, 3 * SR);
    assert.ok(Math.abs(rms(x) - 0.25) < 1e-4, `${kind} loop must be RMS-normalised`);
    const z = wrapStepRatio(x);
    assert.ok(z < 3, `${kind} loop wrap step must look like a typical step (${z.toFixed(2)}× RMS step)`);
    assert.deepEqual(renderNoiseLoop({ kind, seconds: 0.5, seed: 4 }), renderNoiseLoop({ kind, seconds: 0.5, seed: 4 }), `${kind}: same seed must reproduce`);
    assert.notDeepEqual(renderNoiseLoop({ kind, seconds: 0.5, seed: 4 }), renderNoiseLoop({ kind, seconds: 0.5, seed: 5 }), `${kind}: seeds must differ`);
  }
  // Brown noise is strongly correlated: a naive loop jumps by many steps, the cross-faded loop does not.
  let seam = 0, naive = 0;
  for (let seed = 1; seed <= 16; seed++) {
    seam += wrapStepRatio(renderNoiseLoop({ kind: "brown", seconds: 1, seed }));
    naive += wrapStepRatio(renderNoiseLoop({ kind: "brown", seconds: 1, seed, crossfade: 0 }));
  }
  assert.ok(seam / 16 < 1.5 && naive / 16 > 4, `brown seam ${(seam / 16).toFixed(2)} vs naive ${(naive / 16).toFixed(2)} RMS steps`);

  // Equal-power cross-fade: no level dip in the faded head.
  const w = renderNoiseLoop({ kind: "white", seconds: 3, seed: 2 });
  const head = rms(w, 0, Math.floor(0.15 * SR)), body = rms(w, SR, 3 * SR);
  assert.ok(Math.abs(head / body - 1) < 0.05, `cross-fade region level ${(head / body).toFixed(3)} × body`);

  const slopes = {};
  for (const [kind, lo, hi] of [["white", 125, 8000], ["pink", 125, 8000], ["brown", 500, 4000]]) {
    slopes[kind] = octaveSlope(renderNoiseLoop({ kind, seconds: 10, seed: 3 }), lo, hi);
  }
  assert.ok(Math.abs(slopes.white) < 1, `white slope ${slopes.white.toFixed(2)} dB/oct`);
  assert.ok(Math.abs(slopes.pink + 3) < 1, `pink slope ${slopes.pink.toFixed(2)} dB/oct must be ≈ −3`);
  assert.ok(Math.abs(slopes.brown + 6) < 1, `brown slope ${slopes.brown.toFixed(2)} dB/oct must be ≈ −6`);

  const reuse = new Float32Array(1000);
  assert.equal(renderNoiseLoop({ kind: "pink", out: reuse }), reuse, "out buffer must be filled in place");
  assert.throws(() => renderNoiseLoop({ kind: "violet" }), RangeError);
  console.log(`PASS [2/9] Seamless noise loops (pink ${slopes.pink.toFixed(2)} dB/oct, brown ${slopes.brown.toFixed(2)} dB/oct)`);
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Modal + Karplus–Strong
// ---------------------------------------------------------------------------------------------------------------

function testModalAndPluck() {
  const f0 = 220, ratios = [1, 2.76, 5.404];
  const x = renderModal({ fundamental: f0, partials: ratios.map((ratio) => ({ ratio, amp: 1, t60: 3 })), seconds: 1.5 });
  let worst = 0;
  for (const r of ratios) {
    const f = f0 * r, got = peakFrequency(x, 0, 65536, f * 0.95, f * 1.05);
    worst = Math.max(worst, Math.abs(got - f) / f);
  }
  assert.ok(worst < 0.005, `modal partial frequency error ${(worst * 100).toFixed(4)} % must be < 0.5 %`);
  assert.equal(x[0], 0, "modes start from rest (no click)");

  // Decay rate: t60 = 1 s → 30 dB between windows 0.5 s apart.
  const single = renderModal({ fundamental: 500, partials: [{ ratio: 1, t60: 1 }], seconds: 1 });
  const drop = toneLevelDb(single, Math.round(0.1 * SR), 4800, 500) - toneLevelDb(single, Math.round(0.6 * SR), 4800, 500);
  assert.ok(Math.abs(drop - 30) < 0.5, `t60 decay: expected 30 dB over 0.5 s, got ${drop.toFixed(2)}`);

  // Twin beating: equal twins 2 Hz apart cancel at t = 0.25 s and reinforce at 0.5 s.
  const beat = renderModal({ fundamental: 300, partials: [{ ratio: 1, t60: 1000, beatHz: 2 }], twinMix: 0.5, seconds: 0.6 });
  const nullRms = rms(beat, Math.round(0.24 * SR), Math.round(0.26 * SR)), fullRms = rms(beat, Math.round(0.49 * SR), Math.round(0.51 * SR));
  assert.ok(nullRms < 0.05 * fullRms, `beating twin must null at 1/(2·beatHz): ${nullRms.toFixed(4)} vs ${fullRms.toFixed(4)}`);

  const bell = renderModal({ fundamental: 281.5, partials: MODAL_PRESETS.bell });
  assert.ok(bell.every(Number.isFinite) && rms(bell) > 0, "bell preset renders");
  const acc = new Float32Array(SR).fill(0.5);
  renderModal({ fundamental: 440, partials: MODAL_PRESETS.bar, out: acc });
  assert.ok(Math.abs(acc[0] - 0.5) < 1e-7 && acc.some((v) => Math.abs(v - 0.5) > 0.01), "renderModal accumulates into out");

  for (const freq of [110, 196, 440, 880]) {
    const s = renderKarplusStrong({ freq, seconds: 1.5, seed: 7, t60: 2 });
    const got = peakFrequency(s, Math.round(0.05 * SR), 32768, freq * 0.9, freq * 1.1);
    assert.ok(Math.abs(got - freq) / freq < 0.005, `Karplus–Strong pitch ${got.toFixed(2)} Hz vs ${freq} Hz`);
  }
  const ks = renderKarplusStrong({ freq: 196, seconds: 1, seed: 7, t60: 1 });
  const ksDrop = toneLevelDb(ks, Math.round(0.1 * SR), 9600, 196) - toneLevelDb(ks, Math.round(0.6 * SR), 9600, 196);
  assert.ok(Math.abs(ksDrop - 30) < 3, `KS fundamental must lose 30 dB in t60/2, got ${ksDrop.toFixed(2)} dB`);
  assert.deepEqual(renderKarplusStrong({ freq: 330, seconds: 0.3, seed: 3 }), renderKarplusStrong({ freq: 330, seconds: 0.3, seed: 3 }));
  assert.notDeepEqual(renderKarplusStrong({ freq: 330, seconds: 0.3, seed: 3 }), renderKarplusStrong({ freq: 330, seconds: 0.3, seed: 4 }));
  console.log(`PASS [3/9] Modal partials (max error ${(worst * 100).toFixed(4)} %), beating twins, Karplus–Strong pitch & decay`);
}

// ---------------------------------------------------------------------------------------------------------------
// 4. Reverb IR
// ---------------------------------------------------------------------------------------------------------------

function testReverbIR() {
  const measured = [];
  for (const [rt60, damping] of [[0.6, 0], [1.8, 0.6], [3, 1]]) {
    const preDelay = 0.025;
    const ir = generateReverbIR({ rt60, preDelay, damping, seed: 42 });
    const pre = Math.round(preDelay * SR);
    for (const ch of ir.channels) {
      const got = schroederRt60(ch, pre);
      assert.ok(Math.abs(got / rt60 - 1) < 0.1, `RT60 ${got.toFixed(3)} s must be within 10 % of ${rt60} s (damping ${damping})`);
      measured.push(got / rt60);
      let first = 0;
      while (ch[first] === 0) first++;
      assert.ok(first >= pre && first <= pre + 1, `pre-delay: first non-zero sample ${first}, expected ${pre}`);
    }
    const [L, R] = ir.channels;
    let lr = 0, ll = 0, rr = 0;
    for (let i = 0; i < L.length; i++) { lr += L[i] * R[i]; ll += L[i] * L[i]; rr += R[i] * R[i]; }
    assert.ok(Math.abs(lr / Math.sqrt(ll * rr)) < 0.1, "stereo channels must be decorrelated");
    const peak = Math.max(...ir.channels.map((c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
    assert.ok(Math.abs(peak - 1) < 1e-6, "IR is peak-normalised");
  }
  // Damping darkens the tail: high-band share of late energy falls.
  const hfShare = (damping) => {
    const ch = generateReverbIR({ rt60: 2, damping, seed: 1 }).channels[0];
    const late = ch.subarray(Math.round(1.2 * SR));
    const hp = new SvfFilter(SR, 6000).processBlock(late, new Float32Array(late.length), SVF_MODE.HIGHPASS);
    return rms(hp) / rms(late);
  };
  assert.ok(hfShare(1) < 0.6 * hfShare(0), "damping must darken the late tail");
  const a = generateReverbIR({ rt60: 0.5, seed: 9 }), b = generateReverbIR({ rt60: 0.5, seed: 9 }), c = generateReverbIR({ rt60: 0.5, seed: 10 });
  assert.deepEqual(a.channels, b.channels, "same seed → identical IR");
  assert.notDeepEqual(a.channels, c.channels, "different seed → different IR");
  console.log(`PASS [4/9] Reverb IR RT60 (ratios ${measured.map((r) => r.toFixed(3)).join(", ")}), pre-delay, decorrelation, damping`);
}

// ---------------------------------------------------------------------------------------------------------------
// 5. SVF
// ---------------------------------------------------------------------------------------------------------------

function svfGainDb(mode, fc, f, q = Math.SQRT1_2) {
  const x = sine(f, 0.5);
  const y = new SvfFilter(SR, fc, q).processBlock(x, new Float32Array(x.length), mode);
  return db(rms(y, SR * 0.25, x.length) / rms(x, SR * 0.25, x.length));
}

function testSvf() {
  const lp = svfGainDb(SVF_MODE.LOWPASS, 1000, 1000), hp = svfGainDb(SVF_MODE.HIGHPASS, 1000, 1000);
  const bp = svfGainDb(SVF_MODE.BANDPASS, 2000, 2000, 4), notch = svfGainDb(SVF_MODE.NOTCH, 2000, 2000, 4);
  assert.ok(Math.abs(lp + 3.0103) < 0.05, `LP at cutoff ${lp.toFixed(3)} dB`);
  assert.ok(Math.abs(hp + 3.0103) < 0.05, `HP at cutoff ${hp.toFixed(3)} dB`);
  assert.ok(Math.abs(bp) < 0.05, `unity-peak BP at centre ${bp.toFixed(3)} dB`);
  assert.ok(notch < -40, `notch at centre ${notch.toFixed(1)} dB`);
  const stop = svfGainDb(SVF_MODE.LOWPASS, 500, 5000);
  assert.ok(stop < -38 && stop > -44, `12 dB/oct roll-off: one decade above cutoff ${stop.toFixed(2)} dB`);
  const f = new SvfFilter(SR, 800);
  const buf = sine(300, 0.05);
  const copy = Float32Array.from(buf);
  const out = new SvfFilter(SR, 800).processBlock(copy, new Float32Array(copy.length), SVF_MODE.HIGHPASS);
  assert.equal(f.processBlock(buf, undefined, SVF_MODE.HIGHPASS), buf, "processBlock defaults to in-place");
  assert.deepEqual(buf, out, "in-place and out-of-place results match");
  f.reset();
  assert.equal(f.process(0), 0, "reset clears state");
  console.log(`PASS [5/9] TPT SVF response (LP ${lp.toFixed(3)} dB @fc, BP ${bp.toFixed(3)} dB, decade ${stop.toFixed(1)} dB)`);
}

// ---------------------------------------------------------------------------------------------------------------
// 6. Scheduler + envelopes
// ---------------------------------------------------------------------------------------------------------------

function makeTimeline() {
  const s = new EventScheduler({ lookahead: 0.1, joinThreshold: 0.03 });
  s.add(0, 0.5, "pad");
  s.add(0.25, 0, "tick");
  s.add(0.5, 2, "drone");
  s.add(1, 0, "hit");
  s.add(1, 0, "hit2");
  s.add(1.5, 0.1, "blip");
  return s;
}

function testScheduler() {
  const log = (arr) => (e, from, offset, joined) => arr.push(`${e.data}@${from.toFixed(3)}+${offset}${joined ? "J" : ""}`);
  const whole = [], chunked = [];
  makeTimeline().schedule(0, 2, log(whole));
  const s2 = makeTimeline();
  for (let t = 0; t < 2 - 1e-9; t += 0.05) s2.schedule(t, t + 0.05, log(chunked));
  assert.deepEqual(chunked, whole, "dispatch must not depend on window chunking");
  assert.deepEqual(whole, ["pad@0.000+0", "tick@0.250+0", "drone@0.500+0", "hit@1.000+0", "hit2@1.000+0", "blip@1.500+0"], "time + insertion order");

  // Seek into the middle: sounding events join at the seek time, finished / near-finished ones do not.
  const s3 = makeTimeline(), seek = [];
  s3.schedule(0, 0.3, () => {});
  s3.seek(1.2);
  s3.schedule(1.2, 1.6, log(seek), 5);
  assert.deepEqual(seek, ["drone@1.200+5J", "blip@1.500+5"]);
  // A non-contiguous window is an implicit seek; a tail with < joinThreshold left is skipped.
  const s4 = makeTimeline(), jump = [];
  s4.schedule(0, 0.1, () => {});
  s4.schedule(2.48, 2.6, log(jump));
  assert.deepEqual(jump, [], "drone ends at 2.5 s: only 20 ms left, below joinThreshold");

  // Live edits: future events are picked up, past ones are not replayed.
  const s5 = makeTimeline(), live = [];
  s5.schedule(0, 0.6, () => {});
  s5.add(0.2, 0, "late-past");
  const fut = s5.add(0.7, 0, "future");
  s5.add(0.8, 0, "removed");
  s5.remove(s5.events.find((e) => e.data === "removed"));
  s5.schedule(0.6, 1.0, log(live));
  assert.deepEqual(live, ["future@0.700+0"]);
  assert.equal(s5.remove(fut), true);

  // advance(): look-ahead windows, nothing dispatched twice.
  const s6 = makeTimeline(), adv = [];
  for (let frame = 0; frame <= 120; frame++) s6.advance(frame / 60, log(adv), 10);
  assert.deepEqual(adv.map((x) => x.split("@")[0]), ["pad", "tick", "drone", "hit", "hit2", "blip"]);
  assert.ok(Math.abs(s6.cursorTime - (2 + 0.1)) < 1e-9);

  // Envelopes.
  const pts = [[0, 0], [0.01, 1], [0.5, 0.01, "exp"], [0.6, 0.5, "hold"], [1, 0]];
  assert.equal(sampleEnvelope(pts, -1), 0);
  assert.ok(Math.abs(sampleEnvelope(pts, 0.005) - 0.5) < 1e-12, "linear segment");
  assert.ok(Math.abs(sampleEnvelope(pts, 0.255) - 0.1) < 1e-12, "exponential segment is geometric (midpoint = √(1·0.01))");
  assert.equal(sampleEnvelope(pts, 0.55), 0.01, "hold keeps the previous value until its breakpoint");
  assert.ok(Math.abs(sampleEnvelope(pts, 0.8) - 0.25) < 1e-12, "then steps and continues linearly");
  assert.equal(sampleEnvelope(pts, 3), 0);
  const calls = [];
  const param = {
    setValueAtTime: (v, t) => calls.push(["set", +v.toFixed(6), +t.toFixed(6)]),
    linearRampToValueAtTime: (v, t) => calls.push(["lin", v, +t.toFixed(6)]),
    exponentialRampToValueAtTime: (v, t) => calls.push(["exp", v, +t.toFixed(6)]),
  };
  scheduleEnvelope(param, pts, 0.255, 100);
  assert.deepEqual(calls, [["set", 0.1, 100.255], ["exp", 0.01, 100.5], ["set", 0.5, 100.6], ["lin", 0, 101]], "joined envelope resumes mid-segment");
  calls.length = 0;
  scheduleEnvelope(param, pts, -Infinity, 2);
  assert.deepEqual(calls[0], ["set", 0, 2]);
  assert.equal(calls.length, pts.length);
  console.log("PASS [6/9] EventScheduler chunk invariance, seek joins, live edits, envelopes");
}

// ---------------------------------------------------------------------------------------------------------------
// 7. WebAudio helpers (mock context)
// ---------------------------------------------------------------------------------------------------------------

function mockParam(initial = 0) {
  return {
    value: initial,
    events: [],
    setValueAtTime(v, t) { this.events.push(["set", v, t]); },
    linearRampToValueAtTime(v, t) { this.events.push(["lin", v, t]); },
    exponentialRampToValueAtTime(v, t) { this.events.push(["exp", v, t]); },
  };
}

function createMockContext(sampleRate = SR) {
  const made = [];
  const node = (kind, extra = {}) => {
    const n = { kind, out: [], disconnected: false, connect(to) { this.out.push(to); return to; }, disconnect() { this.disconnected = true; }, ...extra };
    made.push(n);
    return n;
  };
  const source = (kind, extra) =>
    node(kind, { ...extra, start(...a) { this.started = a; }, stop(t) { this.stopped = t; } });
  return {
    sampleRate,
    currentTime: 0.5,
    made,
    destination: node("destination"),
    createOscillator: () => source("osc", { type: "sine", frequency: mockParam(440), detune: mockParam(0) }),
    createBufferSource: () => source("bufsrc", { buffer: null, loop: false }),
    createBiquadFilter: () => node("biquad", { type: "lowpass", frequency: mockParam(350), Q: mockParam(1) }),
    createGain: () => node("gain", { gain: mockParam(1) }),
    createStereoPanner: () => node("pan", { pan: mockParam(0) }),
    createConvolver: () => node("convolver", { normalize: true, buffer: null }),
    createBuffer(channels, length, rate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { numberOfChannels: channels, length, sampleRate: rate, duration: length / rate, getChannelData: (c) => data[c] };
    },
  };
}

async function testWebAudioHelpers() {
  const ctx = createMockContext();
  const ir = generateReverbIR({ rt60: 0.4, seed: 3 });
  const conv = createConvolverFromIR(ctx, ir, { normalize: false });
  assert.equal(conv.normalize, false);
  assert.deepEqual(conv.buffer.getChannelData(1), ir.channels[1], "IR channels are copied into the AudioBuffer");
  assert.throws(() => createConvolverFromIR(createMockContext(44100), ir), RangeError, "sample-rate mismatch must be rejected");

  const v = playSynthVoice(ctx, { freq: 300, freqTo: 150, glide: 0.2, attack: 0.01, hold: 0.1, decay: 0.5, gain: 0.3, pan: 0.5 }, 2);
  assert.ok(Math.abs(v.endTime - 2.64) < 1e-9, `voice end ${v.endTime}`);
  const g = v.output.gain.events.map(([k, val, t]) => [k, +val.toFixed(6), +t.toFixed(6)]);
  assert.deepEqual(g, [["set", 0, 2], ["lin", 0.3, 2.01], ["set", 0.3, 2.11], ["exp", 0.0003, 2.61], ["lin", 0, 2.63]], "attack/hold/decay envelope");
  assert.deepEqual(v.source.frequency.events, [["set", 300, 2], ["exp", 150, 2.2]], "pitch glide");
  assert.equal(v.source.out[0], v.output, "oscillator → gain");
  assert.equal(v.output.out[0].kind, "pan");
  assert.equal(v.output.out[0].out[0], ctx.destination);
  assert.equal(v.source.stopped, v.endTime);
  v.source.onended();
  assert.ok([v.source, v.output, v.output.out[0]].every((n) => n.disconnected), "all voice nodes disconnect on end");

  const n1 = playSynthVoice(ctx, { kind: "noise", freq: 2000, q: 8, seed: 17 }, 1);
  const n2 = playSynthVoice(ctx, { kind: "noise", freq: 2000, q: 8, seed: 17 }, 1);
  const n3 = playSynthVoice(ctx, { kind: "noise", freq: 2000, q: 8, seed: 18 }, 1);
  assert.equal(n1.source.buffer, n2.source.buffer, "noise buffer is shared per context");
  assert.equal(n1.source.started[1], n2.source.started[1], "seeded noise voices start at the same loop offset");
  assert.notEqual(n1.source.started[1], n3.source.started[1]);
  assert.ok(n1.source.started[1] >= 0 && n1.source.started[1] <= n1.source.buffer.duration);
  const filter = n1.source.out[0];
  assert.equal(filter.type, "bandpass");
  const wide = playSynthVoice(ctx, { kind: "noise", filter: "lowpass", freq: 20000, gain: 0.1 }, 1);
  const narrow = playSynthVoice(ctx, { kind: "noise", freq: 2000, q: 8, gain: 0.1 }, 1);
  const peakOf = (voice) => voice.output.gain.events[1][1];
  assert.ok(peakOf(narrow) > 5 * peakOf(wide), "narrow-band noise gets bandwidth gain compensation");
  console.log("PASS [7/9] createConvolverFromIR + playSynthVoice graph, envelope, seeded noise, cleanup");
}

// ---------------------------------------------------------------------------------------------------------------
// 8. Engine worklet DSP
// ---------------------------------------------------------------------------------------------------------------

function renderEngine(params, seconds, block = 128, seed = 1) {
  const dsp = new SynthEngineDsp(SR, { seed, ...params });
  const n = Math.round(seconds * SR), L = new Float32Array(n), R = new Float32Array(n);
  for (let s = 0; s < n; s += block) dsp.process(L, R, s, Math.min(n, s + block));
  return { L, R };
}

async function testEngineDsp() {
  const results = [];
  for (const [rpm, cylinders] of [[2400, 4], [1800, 6], [3000, 8], [900, 3]]) {
    const expected = (rpm / 60) * (cylinders / 2);
    const { L } = renderEngine({ rpm, cylinders, load: 1, throttle: 0, airspeed: 0, cylinderImbalance: 0, jitter: 0 }, 1.5);
    const seg = L.subarray(Math.round(0.5 * SR));
    const period = acfPeriod(seg, Math.round(SR / 400), Math.round(SR / 15));
    const f = SR / period;
    assert.ok(Math.abs(f - expected) / expected < 0.02, `firing fundamental ${f.toFixed(2)} Hz vs rpm/60·cyl/2 = ${expected} Hz`);
    results.push(`${rpm}rpm×${cylinders}cyl→${f.toFixed(2)}Hz`);
  }
  // Default cylinder imbalance + jitter roughen the pulses but the perceived pitch stays the firing rate.
  {
    const { L } = renderEngine({ rpm: 2400, cylinders: 4, load: 0.8 }, 1.5);
    const f = SR / acfPeriod(L.subarray(SR / 2), Math.round(SR / 400), Math.round(SR / 15));
    assert.ok(Math.abs(f - 80) / 80 < 0.02, `default-voiced engine pitch ${f.toFixed(2)} Hz vs 80 Hz`);
  }
  // Wind level follows airspeed² (engine off).
  const windRms = (airspeed) => {
    const { L, R } = renderEngine({ rpm: 0, airspeed }, 1.5, 128, 5);
    return (rms(L, SR / 2) + rms(R, SR / 2)) / 2;
  };
  const ratio = windRms(40) / windRms(20);
  assert.ok(Math.abs(ratio / 4 - 1) < 0.1, `wind RMS ratio for 2× airspeed ${ratio.toFixed(3)} must be ≈ 4`);
  assert.ok(windRms(0) === 0, "no airspeed and no rpm → silence");
  // Propeller blade-pass tone.
  {
    const { L } = renderEngine({ rpm: 2100, cylinders: 4, blades: 3, load: 0.2, airspeed: 0 }, 1.5);
    const seg = L.subarray(SR / 2);
    const bladeHz = (2100 / 60) * 3;
    assert.ok(toneLevelDb(seg, 0, 48000, bladeHz) > toneLevelDb(seg, 0, 48000, bladeHz * 1.37) + 15, "blade-pass tone present");
  }
  // Determinism and frame-size independence of the mean level.
  const a = renderEngine({ rpm: 2500, airspeed: 30, throttle: 0.5 }, 0.3, 128, 9);
  const b = renderEngine({ rpm: 2500, airspeed: 30, throttle: 0.5 }, 0.3, 128, 9);
  const c = renderEngine({ rpm: 2500, airspeed: 30, throttle: 0.5 }, 0.3, 128, 10);
  assert.deepEqual(a.L, b.L);
  assert.notDeepEqual(a.L, c.L);
  const blk128 = renderEngine({ rpm: 2500, airspeed: 30, throttle: 0.5 }, 1, 128, 9);
  const blk441 = renderEngine({ rpm: 2500, airspeed: 30, throttle: 0.5 }, 1, 441, 9);
  assert.ok(Math.abs(db(rms(blk128.L, SR / 2) / rms(blk441.L, SR / 2))) < 0.5, "level must not depend on block size");
  const mono = new Float32Array(256);
  new SynthEngineDsp(SR, { seed: 2, airspeed: 30 }).process(mono, null);
  const st = renderEngine({ airspeed: 30 }, 256 / SR, 256, 2);
  for (let i = 0; i < 256; i++) assert.ok(Math.abs(mono[i] - 0.5 * (st.L[i] + st.R[i])) < 1e-7, "mono path is the L/R mix");

  // The worklet module source runs the same DSP bit-for-bit.
  let registered = null;
  class FakeAudioWorkletProcessor {
    constructor() { this.port = { onmessage: null, postMessage() {} }; }
  }
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", SYNTH_WORKLET_SOURCE)(
    FakeAudioWorkletProcessor,
    (name, cls) => { registered = { name, cls }; },
    SR,
  );
  assert.equal(registered.name, SYNTH_ENGINE_PROCESSOR_NAME);
  assert.deepEqual(registered.cls.parameterDescriptors.map((p) => p.name), ["rpm", "load", "throttle", "cylinders", "airspeed"]);
  const proc = new registered.cls({ processorOptions: { seed: 21, blades: 2 } });
  const ref = new SynthEngineDsp(SR, { seed: 21, blades: 2 });
  const params = Object.fromEntries(SYNTH_ENGINE_PARAMETERS.map((p) => [p.name, new Float32Array([p.defaultValue])]));
  const wl = [new Float32Array(128), new Float32Array(128)], rl = new Float32Array(128), rr = new Float32Array(128);
  for (let blk = 0; blk < 60; blk++) {
    params.rpm[0] = blk < 20 ? 1200 : 2800;
    params.airspeed[0] = blk * 0.8;
    params.throttle[0] = blk > 30 ? 1 : 0;
    params.cylinders[0] = blk > 40 ? 6 : 4;
    assert.equal(proc.process([], [wl], params), true);
    for (const p of SYNTH_ENGINE_PARAMETERS) ref[p.name] = params[p.name][0];
    ref.process(rl, rr);
    assert.deepEqual(wl[0], rl, `worklet L differs at block ${blk}`);
    assert.deepEqual(wl[1], rr, `worklet R differs at block ${blk}`);
  }
  proc.port.onmessage({ data: { type: "dispose" } });
  assert.equal(proc.process([], [wl], params), false, "dispose lets the processor be collected");

  // registerSynthWorklet: one addModule per context, Blob URL carries the module source.
  const loaded = [];
  const created = [];
  const ctx = { audioWorklet: { addModule: async (url) => { loaded.push(await (await fetch(url)).text()); } } };
  class FakeNode { constructor(...args) { created.push(args); } }
  const opts = { processorOptions: { seed: 3, blades: 2 }, parameterData: { rpm: 1500 }, AudioWorkletNodeClass: FakeNode };
  const n1 = await registerSynthWorklet(ctx, opts);
  const n2 = await registerSynthWorklet(ctx, opts);
  assert.ok(n1 instanceof FakeNode && n2 instanceof FakeNode && n1 !== n2);
  assert.equal(loaded.length, 1, "module added once per context");
  assert.equal(loaded[0], SYNTH_WORKLET_SOURCE);
  assert.equal(created[0][1], SYNTH_ENGINE_PROCESSOR_NAME);
  assert.deepEqual(created[0][2].outputChannelCount, [2]);
  assert.deepEqual(created[0][2].processorOptions, { seed: 3, blades: 2 });
  assert.deepEqual(created[0][2].parameterData, { rpm: 1500 });
  await assert.rejects(registerSynthWorklet({}, opts), /audioWorklet/);
  console.log(`PASS [8/9] Engine DSP firing rate (${results.join(", ")}), wind ∝ v² (×${ratio.toFixed(2)}), worklet parity`);
}

// ---------------------------------------------------------------------------------------------------------------
// 9. Zero-allocation hot paths (measured in V8 with --expose-gc, where young-gen garbage shows in heapUsed)
// ---------------------------------------------------------------------------------------------------------------

async function testZeroAllocation() {
  const node = Bun.which("node");
  assert.ok(node, "node is required for the V8 heap allocation probe");
  const audioUrl = new URL("../packages/core/SynthAudio.js", import.meta.url).href;
  const workletUrl = new URL("../packages/core/SynthWorklet.js", import.meta.url).href;
  const probe = `
    const { SvfFilter, EventScheduler } = await import(${JSON.stringify(audioUrl)});
    const { SynthEngineDsp } = await import(${JSON.stringify(workletUrl)});
    function measure(run, ops) {
      for (let r = 0; r < 40; r++) run();
      let best = Infinity;
      for (let k = 0; k < 4; k++) {
        globalThis.gc();
        const a = process.memoryUsage().heapUsed;
        for (let r = 0; r < 4; r++) run();
        best = Math.min(best, process.memoryUsage().heapUsed - a);
      }
      return { bytes: best, ops: ops * 4 };
    }
    const input = new Float32Array(48000), output = new Float32Array(48000);
    for (let i = 0; i < input.length; i++) input[i] = Math.sin(i * 0.05) + 0.3 * Math.sin(i * 0.71);
    const f = new SvfFilter(48000, 1200, 2);
    const sink = new Float64Array(1); // a typed sink: a captured \`let\` double would box on every store
    const svfBlock = measure(() => { f.processBlock(input, output, 1); }, input.length);
    const svfSample = measure(() => { for (let i = 0; i < input.length; i++) sink[0] += f.process(input[i]) + f.bp + f.hp; }, input.length);
    const dsp = new SynthEngineDsp(48000, { seed: 3, blades: 2, rpm: 2400, airspeed: 40, throttle: 0.6 });
    const L = new Float32Array(128), R = new Float32Array(128);
    const rpmTargets = new Float64Array(40);
    for (let b = 0; b < 40; b++) rpmTargets[b] = 2000.25 + b * 10.5;
    const engine = measure(() => {
      for (let b = 0; b < 40; b++) {
        dsp.targets[0] = rpmTargets[b];
        dsp.targets[4] = rpmTargets[b] * 0.01;
        dsp.process(L, R);
      }
    }, 40 * 128);
    const sched = new EventScheduler();
    for (let i = 0; i < 2000; i++) sched.add(i * 0.01, (i % 7) * 0.05, i);
    let hits = 0;
    const cb = () => { hits++; };
    // Window bounds come from a tagged (object-elements) array, as timeline times held by game state would be,
    // so the probe measures the scheduler rather than the caller boxing fresh doubles for each call.
    const bounds = [];
    for (let w = 0; w <= 400; w++) bounds.push(w * 0.05 + 1e-7);
    bounds.push({});
    const scheduler = measure(() => { sched.seek(0); for (let w = 0; w < 400; w++) sched.schedule(bounds[w], bounds[w + 1], cb); }, 2000);
    console.log(JSON.stringify({ svfBlock, svfSample, engine, scheduler, acc: Number.isFinite(sink[0]), hits }));
  `;
  // --single-threaded: optimizing compiles run synchronously, so JIT tier-up (and hence boxing) does not depend on
  // machine load; with background compilation a busy machine can leave the measured runs unoptimized.
  const proc = Bun.spawnSync({ cmd: [node, "--expose-gc", "--single-threaded", "--input-type=module", "-e", probe], stdout: "pipe", stderr: "pipe" });
  assert.equal(proc.exitCode, 0, proc.stderr.toString());
  const r = JSON.parse(proc.stdout.toString().trim().split("\n").pop());
  assert.ok(r.acc && r.hits > 0);
  const report = [];
  for (const key of ["svfBlock", "svfSample", "engine", "scheduler"]) {
    const perOp = r[key].bytes / r[key].ops;
    // A single object or boxed number per op would cost ≥ 12 bytes/op; allow only JIT bookkeeping noise.
    assert.ok(perOp < 0.25, `${key} allocates ${perOp.toFixed(3)} bytes/op (${r[key].bytes} bytes over ${r[key].ops} ops)`);
    report.push(`${key} ${perOp.toFixed(3)} B/op`);
  }
  console.log(`PASS [9/9] Zero-allocation hot paths (${report.join(", ")})`);
}

testLoudness();
testNoiseLoops();
testModalAndPluck();
testReverbIR();
testSvf();
testScheduler();
await testWebAudioHelpers();
await testEngineDsp();
await testZeroAllocation();
console.log("ALL 3A SYNTH AUDIO TESTS PASSED");
