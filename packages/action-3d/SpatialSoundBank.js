// Manifest-driven spatial 3D Web Audio mixer for individual Ogg/WAV/MP3 samples with equal-power stereo panning,
// behind-listener lowpass occlusion, 2x-oversampled soft-knee WaveShaper limiter, non-repeating variant rotation,
// spatial rate-limiting, keyed BGM/voice crossfades, SubtitleTimeline, and automated master-mix probe capture.

const FADE_FROM = 100;
const SILENT_AT = 120;
const MAX_PAN = 0.8;
const MAX_VOICES = 48;
const MAX_COPIES = 8;
const MAX_PLAYS_PER_FRAME = 32;

/** Computes `[gain, pan, lowpassHz]` for a spatial sound at `at` heard by `(pos, forward, right)`. */
export function placeSpatialVoice(pos, forward, right, at, falloff = 14) {
  const f = Math.max(falloff, 0.05);
  const dx = at[0] - pos[0];
  const dy = at[1] - pos[1];
  const dz = at[2] - pos[2];
  const d = Math.hypot(dx, dy, dz);
  let gain = d <= f ? 1 : f / d;
  if (d > FADE_FROM) gain *= Math.min(1, Math.max(0, (SILENT_AT - d) / (SILENT_AT - FADE_FROM)));
  if (d < 1e-4) return [gain, 0, 18000];
  const nx = dx / d, ny = dy / d, nz = dz / d;
  const dotR = nx * right[0] + ny * right[1] + nz * right[2];
  const dotF = nx * forward[0] + ny * forward[1] + nz * forward[2];
  const pan = Math.min(1, Math.max(-1, dotR * Math.min(1, d / f))) * MAX_PAN;
  const behind = Math.max(0, -dotF);
  return [gain, pan, (18000 / (1 + d / 40)) * (1 - 0.5 * behind)];
}

/** Equal-power left/right gains for `pan` in `-1..1` (`1.0` on both channels at center `pan = 0`). */
export function panGains(pan) {
  const th = (Math.min(1, Math.max(-1, pan)) + 1) * (Math.PI / 4);
  return [Math.cos(th) * Math.SQRT2, Math.sin(th) * Math.SQRT2];
}

/** Builds the soft-knee WaveShaper limiter transfer curve over Web Audio's `[-1, +1]` domain. */
export function buildSoftKneeCurve(samples = 4097, knee = 0.8) {
  const curve = new Float32Array(samples);
  const tail = Math.max(1e-4, 1 - knee);
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    const a = Math.abs(x);
    curve[i] = a <= knee ? x : Math.sign(x) * (knee + tail * Math.tanh((a - knee) / tail));
  }
  return curve;
}

/** Lightweight timed subtitle cue tracker for multi-segment boss / NPC dialogue lines. */
export class SubtitleTimeline {
  constructor(tracks = {}) {
    this.tracks = tracks;
    this.active = null;
  }

  play(id) {
    if (!this.tracks[id]) return;
    this.active = { id, age: 0 };
  }

  update(dt) {
    if (!this.active) return;
    this.active.age += dt;
    const cues = this.tracks[this.active.id];
    if (!cues?.length || this.active.age > cues[cues.length - 1].to + 0.25) {
      this.active = null;
    }
  }

  current() {
    if (!this.active) return null;
    const cues = this.tracks[this.active.id];
    const hit = cues?.find((c) => this.active.age >= c.from && this.active.age <= c.to);
    return hit?.text ?? null;
  }

  reset() {
    this.active = null;
  }
}

export class SpatialSoundBank {
  /**
   * @param {Record<string, Array<{ file: string }>>} manifest  Role -> array of audio variants
   * @param {object} [opts]
   */
  constructor(manifest = {}, {
    baseUrl = "",
    aliases = {},
    levels = {},
    intervals = {},
    masterGain = 0.85,
    outputGain = 0.78,
    rng = Math.random,
  } = {}) {
    this.manifest = manifest;
    this.baseUrl = baseUrl;
    this.aliases = aliases;
    this.levels = levels;
    this.intervals = intervals;
    this.masterGainValue = masterGain;
    this.outputGainValue = outputGain;
    this.rng = rng;

    this.ctx = null;
    this.master = null;
    this.output = null;
    this.buffers = new Map();
    this.ready = new Map();
    this.voices = [];
    this.listener = { pos: [0, 0, 0], forward: [0, 0, -1], right: [1, 0, 0] };
    this.playsThisFrame = 0;
    this.voiceSerial = 0;
    this.clock = 0;
    this.muted = false;
    this.lastVariant = new Map();
    this.playedAt = new Map();
    this.dispatched = [];
    this.probe = null;
    this._off = [];

    if (typeof window !== "undefined") {
      const resume = () => {
        if (!this.muted) this.unlock();
      };
      for (const ev of ["keydown", "pointerdown"]) {
        window.addEventListener(ev, resume, { capture: true });
        this._off.push(() => window.removeEventListener(ev, resume, { capture: true }));
      }
    }
  }

  resolveRole(name) {
    return Object.prototype.hasOwnProperty.call(this.aliases, name) ? this.aliases[name] : name;
  }

  allFiles() {
    const set = new Set();
    for (const entries of Object.values(this.manifest)) {
      if (!Array.isArray(entries)) continue;
      for (const e of entries) if (e?.file) set.add(e.file);
    }
    return [...set];
  }

  soundFile(name) {
    const role = this.resolveRole(name);
    return this.manifest[role]?.[0]?.file ?? null;
  }

  /** Installs a diagnostic master-mix recording probe (`window.__audioProbe` compatible). */
  installProbe(targetGlobal = typeof globalThis !== "undefined" ? globalThis : null, prop = "__audioProbe") {
    const probe = {
      posts: [],
      started: [],
      decoded: [],
      state: () => this.ctx?.state ?? "suspended",
      record: () => {},
      finish: async () => ({ data: "", duration: 0, peak: 0, rms: 0, clipped: 0 }),
    };
    this.probe = probe;
    if (targetGlobal && prop) targetGlobal[prop] = probe;
    if (this.ctx && this.output) this._wireProbeRecorder();
    return probe;
  }

  _wireProbeRecorder() {
    const probe = this.probe;
    const ctx = this.ctx;
    if (!probe || !ctx || !this.output || typeof MediaRecorder === "undefined" || probe._wired) return;
    probe._wired = true;
    const destination = ctx.createMediaStreamDestination();
    this.output.connect(destination);
    probe.state = () => ctx.state;
    let recorder = null;
    let chunks = [];
    probe.record = () => {
      chunks = [];
      recorder = new MediaRecorder(destination.stream, { mimeType: "audio/webm;codecs=opus" });
      recorder.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
      recorder.start();
    };
    probe.finish = () => new Promise((resolve) => {
      if (!recorder) {
        resolve({ data: "", duration: 0, peak: 0, rms: 0, clipped: 0 });
        return;
      }
      recorder.onstop = async () => {
        const blob = new Blob(chunks, { type: "audio/webm" });
        const bytes = await blob.arrayBuffer();
        const buffer = await ctx.decodeAudioData(bytes.slice(0));
        let peak = 0, sum = 0, clipped = 0;
        for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
          const data = buffer.getChannelData(ch);
          for (let i = 0; i < data.length; i++) {
            const v = data[i];
            const av = Math.abs(v);
            if (av > peak) peak = av;
            sum += v * v;
            if (av >= 0.999) clipped++;
          }
        }
        const reader = new FileReader();
        reader.onload = () => resolve({
          data: String(reader.result).split(",")[1],
          duration: buffer.duration,
          peak,
          rms: Math.sqrt(sum / Math.max(1, buffer.length * buffer.numberOfChannels)),
          clipped,
        });
        reader.readAsDataURL(blob);
      };
      recorder.stop();
    });
  }

  _ensureContext() {
    if (this.ctx) return this.ctx;
    const C = typeof globalThis !== "undefined" ? (globalThis.AudioContext || globalThis.webkitAudioContext) : null;
    if (!C) return null;
    const ctx = (this.ctx = new C({ latencyHint: "interactive" }));
    const shaper = ctx.createWaveShaper();
    shaper.curve = buildSoftKneeCurve(4097, 0.8);
    shaper.oversample = "2x";

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.masterGainValue;

    this.output = ctx.createGain();
    this.output.gain.value = this.outputGainValue;

    this.master.connect(shaper);
    shaper.connect(this.output);
    this.output.connect(ctx.destination);

    if (this.probe) this._wireProbeRecorder();
    return ctx;
  }

  unlock() {
    const ctx = this._ensureContext();
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  preload(files = this.allFiles()) {
    this._recordDispatch({ t: "audio.preload", sounds: files });
    if (typeof fetch !== "function" || !this._ensureContext()) return Promise.resolve([]);
    return Promise.all(files.map((f) => this._loadBuffer(f)));
  }

  _loadBuffer(sound) {
    let p = this.buffers.get(sound);
    if (p) return p;
    const ctx = this._ensureContext();
    if (!ctx || typeof fetch !== "function" || !sound) {
      p = Promise.resolve(null);
      this.buffers.set(sound, p);
      return p;
    }
    const clean = sound.replace(/^\/+/, "");
    p = fetch(this.baseUrl + clean)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((b) => ctx.decodeAudioData(b))
      .catch((e) => {
        console.warn(`[3a SpatialSoundBank] ${sound}:`, e);
        return null;
      });
    p.then((buf) => {
      this.ready.set(sound, buf);
      if (this.probe) this.probe.decoded.push({ sound, ok: !!buf, duration: buf?.duration });
    });
    this.buffers.set(sound, p);
    return p;
  }

  _recordDispatch(msg) {
    this.dispatched.push(msg);
    if (this.dispatched.length > 500) this.dispatched.shift();
    if (this.probe) {
      const now = typeof performance !== "undefined" ? performance.now() : 0;
      this.probe.posts.push({ ...msg, wallTime: now });
    }
  }

  /** Plays a sound role at optional 3D `at` (`Vector3` or `[x, y, z]`) with variant rotation and rate-limiting. */
  playRole(name, { at = null, gain = 1, pitch = 1, yOffset = 1, falloff = null, loop = false, key = undefined } = {}) {
    if (this.muted) return false;
    const role = this.resolveRole(name);
    const choices = this.manifest[role];
    if (!choices?.length) return false;

    const ax = at ? (Array.isArray(at) ? at[0] : at.x) : 0;
    const ay = at ? (Array.isArray(at) ? at[1] : at.y) : 0;
    const az = at ? (Array.isArray(at) ? at[2] : at.z) : 0;

    if (!loop) {
      const cellKey = `${role}:${at ? Math.round(ax / 2) + "," + Math.round(az / 2) : "ui"}`;
      const minGap = this.intervals[role] ?? 0.025;
      if (this.clock - (this.playedAt.get(cellKey) ?? -Infinity) < minGap) return false;
      this.playedAt.set(cellKey, this.clock);
      if (this.playedAt.size > 200) {
        for (const [k, t] of this.playedAt) if (this.clock - t > 3) this.playedAt.delete(k);
      }
    }

    const last = this.lastVariant.get(role) ?? -1;
    let index = Math.floor(this.rng() * choices.length);
    if (choices.length > 1 && index === last) index = (index + 1) % choices.length;
    this.lastVariant.set(role, index);

    const isStep = role.startsWith("step") || role === "boss-step";
    const variation = isStep ? 0.985 + this.rng() * 0.03 : 1;
    const finalGain = Math.min(1.1, gain) * (this.levels[role] ?? 0.65);
    const finalPitch = Math.max(0.94, Math.min(1.06, pitch)) * variation;
    const finalFalloff = falloff ?? (role.startsWith("step") ? 5 : role === "boss-step" ? 10 : 14);

    return this.playFile(choices[index].file, {
      at: at ? [ax, ay + yOffset, az] : undefined,
      gain: finalGain,
      pitch: finalPitch,
      falloff: finalFalloff,
      loop,
      key,
    });
  }

  /** Plays a concrete audio file path directly (used for keyed BGM/ambience/voiceover or direct playback). */
  playFile(sound, { at = undefined, gain = 1, pitch = 1, falloff = 2, loop = false, key = undefined } = {}) {
    if (!sound || this.muted) return false;
    const msg = {
      t: "audio.play",
      sound,
      gain,
      pitch,
      falloff,
      loop: !!loop,
      ...(at ? { at } : {}),
      ...(key ? { key } : {}),
    };
    this._recordDispatch(msg);

    const ctx = this._ensureContext();
    if (!ctx) return true; // Offline Node environment: dispatch recorded

    if (!loop && ++this.playsThisFrame > MAX_PLAYS_PER_FRAME) return false;
    if (key) this.stop(key, 0.05);

    const copies = this.voices.filter((v) => v.sound === sound && !v.ended).length;
    if (copies >= MAX_COPIES) return false;

    const opts = {
      at: at ? [at[0], at[1], at[2]] : undefined,
      gain: Math.max(0, gain),
      pitch: Math.min(4, Math.max(0.25, pitch)),
      falloff,
      key,
      looped: !!loop,
    };

    const cached = this.ready.get(sound);
    if (cached) this._startBuffer(cached, sound, opts);
    else if (cached === undefined) {
      this._loadBuffer(sound).then((b) => { if (b && !this.muted) this._startBuffer(b, sound, opts); });
    }
    return true;
  }

  _startBuffer(buf, sound, o) {
    const ctx = this._ensureContext();
    if (!ctx || !this.master) return;
    if (o.key) this.stop(o.key, 0.05);

    const [distGain, pan, cutoff] = o.at
      ? placeSpatialVoice(this.listener.pos, this.listener.forward, this.listener.right, o.at, o.falloff)
      : [1, 0, 20000];
    const level = o.gain * distGain;
    if (!o.looped && level < 1e-4) return;

    if (this.voices.length >= MAX_VOICES) {
      let quietest = -1, quietLevel = Infinity;
      for (let i = 0; i < this.voices.length; i++) {
        const v = this.voices[i];
        if (!v.looped && v.level < quietLevel) { quietLevel = v.level; quietest = i; }
      }
      if (quietest < 0 || (!o.looped && quietLevel >= level)) return;
      try { this.voices[quietest].src.stop(); } catch { /* ended */ }
      this.voices.splice(quietest, 1);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = o.looped;
    src.playbackRate.value = o.pitch;

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = cutoff;

    const fade = ctx.createGain();
    const left = ctx.createGain();
    const right = ctx.createGain();
    const merge = ctx.createChannelMerger(2);
    const [lg, rg] = panGains(pan);
    left.gain.value = level * lg;
    right.gain.value = level * rg;

    src.connect(lp);
    lp.connect(fade);
    fade.connect(left);
    fade.connect(right);
    left.connect(merge, 0, 0);
    right.connect(merge, 0, 1);
    merge.connect(this.master);

    const voice = {
      sound, src, lp, left, right, fade,
      at: o.at, gain: o.gain, falloff: o.falloff, key: o.key,
      looped: o.looped, level, age: ++this.voiceSerial, ended: false,
    };
    src.addEventListener("ended", () => {
      voice.ended = true;
      merge.disconnect();
    });

    if (o.looped) {
      fade.gain.setValueAtTime(0, ctx.currentTime);
      fade.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.8);
    }
    if (this.probe) {
      this.probe.started.push({ sound, time: ctx.currentTime, gain: o.gain, pitch: o.pitch, loop: o.looped });
    }
    src.start();
    this.voices.push(voice);
  }

  /** Stops all voices (when `key` is undefined) or only voices matching `key`, ramping down over `fadeSec`. */
  stop(key = undefined, fadeSec = 0.05) {
    this._recordDispatch({ t: "audio.stop", ...(key ? { key } : {}), fade: fadeSec });
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const dur = Math.max(fadeSec, 0.005);
    for (const v of this.voices) {
      if (key !== undefined && v.key !== key) continue;
      if (v.ended) continue;
      v.key = undefined; // release key slot immediately so replacement BGM can claim it cleanly
      v.fade.gain.cancelScheduledValues(now);
      v.fade.gain.setValueAtTime(v.fade.gain.value, now);
      v.fade.gain.linearRampToValueAtTime(0, now + dur);
      try { v.src.stop(now + dur + 0.01); } catch { /* ended */ }
    }
  }

  setListener(pos, forward, right) {
    this.listener = { pos, forward, right };
    this.playsThisFrame = 0;
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.015;
    this.voices = this.voices.filter((v) => !v.ended);
    for (const v of this.voices) {
      if (!v.at) continue;
      const [distGain, pan, cutoff] = placeSpatialVoice(pos, forward, right, v.at, v.falloff);
      v.level = v.gain * distGain;
      const [lg, rg] = panGains(pan);
      v.left.gain.linearRampToValueAtTime(v.level * lg, t);
      v.right.gain.linearRampToValueAtTime(v.level * rg, t);
      v.lp.frequency.linearRampToValueAtTime(cutoff, t);
    }
  }

  /** Convenience helper updating listener orientation directly from a Three.js `Camera`. */
  setListenerFromCamera(camera) {
    if (!camera) return;
    const e = camera.matrixWorld.elements;
    const pos = [e[12], e[13], e[14]];
    const fl = Math.hypot(e[8], e[9], e[10]) || 1;
    const forward = [-e[8] / fl, -e[9] / fl, -e[10] / fl];
    const rl = Math.hypot(e[0], e[1], e[2]) || 1;
    const right = [e[0] / rl, e[1] / rl, e[2] / rl];
    this.setListener(pos, forward, right);
  }

  step(dt) {
    this.clock += dt;
    this.playsThisFrame = 0;
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.master) {
      this.master.gain.value = this.muted ? 0 : this.masterGainValue;
    }
    if (this.muted) {
      this.stop(undefined, 0.12);
    }
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }

  reset() {
    this.stop(undefined, 0.12);
    this.playedAt.clear();
  }

  dispose() {
    for (const off of this._off) off();
    this._off.length = 0;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
