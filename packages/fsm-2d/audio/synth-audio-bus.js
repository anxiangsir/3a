// WebAudio multi-bus mixer (master / sfx / bgm), Intro -> Loop seamless BGM player,
// concurrency voice limiter, and zero-asset procedural SFX synthesizer for 2D/3D action prototypes.
// Extracted from Hollow Knight: Silksong audio.js.

export class SynthAudioBus {
  constructor({ masterVolume = 0.85, sfxVolume = 0.9, bgmVolume = 0.55, maxVoicesPerCue = 4 } = {}) {
    this.masterVolume = masterVolume;
    this.sfxVolume = sfxVolume;
    this.bgmVolume = bgmVolume;
    this.maxVoicesPerCue = maxVoicesPerCue;
    this.muted = false;

    this.ctx = null;
    this.masterGain = null;
    this.sfxGain = null;
    this.bgmGain = null;
    this.buffers = new Map();
    this._activeCounts = new Map();
    this._bgmSources = [];
    this.currentTrack = null;
  }

  ensureContext() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume?.().catch(() => {});
      return this.ctx;
    }
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return null;
    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.sfxGain = this.ctx.createGain();
    this.bgmGain = this.ctx.createGain();
    this.sfxGain.connect(this.masterGain);
    this.bgmGain.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);
    this._applyGains();
    return this.ctx;
  }

  _applyGains() {
    if (!this.masterGain) return;
    const m = this.muted ? 0 : this.masterVolume;
    this.masterGain.gain.value = m;
    this.sfxGain.gain.value = this.sfxVolume;
    this.bgmGain.gain.value = this.bgmVolume;
  }

  setVolume({ master, sfx, bgm, muted } = {}) {
    if (master != null) this.masterVolume = Math.max(0, Math.min(1.5, master));
    if (sfx != null) this.sfxVolume = Math.max(0, Math.min(1.5, sfx));
    if (bgm != null) this.bgmVolume = Math.max(0, Math.min(1.5, bgm));
    if (muted != null) this.muted = !!muted;
    this._applyGains();
  }

  registerBuffer(name, audioBuffer) {
    this.buffers.set(name, audioBuffer);
  }

  async loadBuffer(name, url) {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Audio fetch ${res.status}: ${url}`);
    const ab = await res.arrayBuffer();
    const buf = await ctx.decodeAudioData(ab);
    this.buffers.set(name, buf);
    return buf;
  }

  playBuffer(name, { volume = 1, rate = 1, jitter = 0, pan = 0 } = {}) {
    const buf = this.buffers.get(name);
    const ctx = this.ensureContext();
    if (!buf || !ctx) return false;
    const active = this._activeCounts.get(name) || 0;
    if (active >= this.maxVoicesPerCue) return false;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * jitter);
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain);
    if (pan !== 0 && ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      gain.connect(panner);
      panner.connect(this.sfxGain);
    } else {
      gain.connect(this.sfxGain);
    }

    this._activeCounts.set(name, active + 1);
    src.onended = () => {
      const cur = this._activeCounts.get(name) || 1;
      if (cur <= 1) this._activeCounts.delete(name);
      else this._activeCounts.set(name, cur - 1);
    };
    src.start(0);
    return true;
  }

  /** Schedules an optional one-shot intro buffer seamlessly followed by a sample-accurate looping BGM buffer. */
  playBgm({ introName = null, loopName, fadeIn = 0.25 }) {
    this.stopBgm();
    const ctx = this.ensureContext();
    const loopBuf = this.buffers.get(loopName);
    if (!ctx || !loopBuf) {
      this.currentTrack = loopName || null;
      return false;
    }

    const now = ctx.currentTime + 0.02;
    const trackGain = ctx.createGain();
    trackGain.gain.setValueAtTime(fadeIn > 0 ? 0.0001 : 1, now);
    if (fadeIn > 0) trackGain.gain.linearRampToValueAtTime(1, now + fadeIn);
    trackGain.connect(this.bgmGain);

    let loopStart = now;
    const introBuf = introName ? this.buffers.get(introName) : null;
    if (introBuf) {
      const introSrc = ctx.createBufferSource();
      introSrc.buffer = introBuf;
      introSrc.connect(trackGain);
      introSrc.start(now);
      this._bgmSources.push(introSrc);
      loopStart = now + introBuf.duration;
    }

    const loopSrc = ctx.createBufferSource();
    loopSrc.buffer = loopBuf;
    loopSrc.loop = true;
    loopSrc.connect(trackGain);
    loopSrc.start(loopStart);
    this._bgmSources.push(loopSrc);
    this.currentTrack = loopName;
    return true;
  }

  stopBgm() {
    for (const s of this._bgmSources) {
      try { s.stop(); } catch {}
    }
    this._bgmSources.length = 0;
    this.currentTrack = null;
  }

  /**
   * Zero-asset procedural SFX synthesizer (`slash`, `hit`, `parry`, `jump`, `dash`, `land`, `ui`)
   * for instant combat feel or fallback when decoded audio clips are unavailable.
   */
  playSynth(kind = "hit", { volume = 0.45, pitch = 1 } = {}) {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    const profiles = {
      slash: { type: "sawtooth", f0: 540, f1: 140, dur: 0.09 },
      hit: { type: "triangle", f0: 190, f1: 52, dur: 0.11 },
      parry: { type: "sine", f0: 1480, f1: 920, dur: 0.18 },
      jump: { type: "sine", f0: 220, f1: 480, dur: 0.10 },
      dash: { type: "sawtooth", f0: 320, f1: 95, dur: 0.13 },
      land: { type: "triangle", f0: 120, f1: 45, dur: 0.07 },
      ui: { type: "sine", f0: 660, f1: 880, dur: 0.06 },
    };
    const p = profiles[kind] || profiles.hit;

    osc.type = p.type;
    osc.frequency.setValueAtTime(p.f0 * pitch, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, p.f1 * pitch), now + p.dur);

    gain.gain.setValueAtTime(Math.max(0.0001, volume), now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + p.dur);

    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + p.dur + 0.01);
    return true;
  }
}
